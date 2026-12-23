//! The real HyperCore account, traded by an agent key the core account approved. Orders and
//! cancels are signed as the agent and posted to `/exchange` once each. The full action is logged
//! before signing and the signed body before it is posted.

use anyhow::{Context, Result, anyhow, bail};
use df_elysium_core::Address;
use df_hyperliquid_core::account::history::fills::user_fills;
use df_hyperliquid_core::account::history::orders::{self as hl_orders, OrderLookup, OrderRecord};
use df_hyperliquid_core::account::holdings::perps::clearinghouse_state;
use df_hyperliquid_core::account::{LocalKey, Role, role};
use df_hyperliquid_core::client::native::{Native, clock};
use df_hyperliquid_core::client::{ApiError, exchange};
use df_hyperliquid_core::markets::book::{self, Precision};
use df_hyperliquid_core::markets::{Dex, mids, perps};
use df_hyperliquid_core::trade::answer::{CancelAnswer, OrderAnswer, cancels, orders};
use df_hyperliquid_core::trade::manage::OrderRef;
use df_hyperliquid_core::trade::{self, Cancel, Cloid, L1Action, Order, PlaceOrder};
use df_hyperliquid_core::utils::{Asset, Round};
use df_hyperliquid_core::{Client, Network};

use crate::units;
use crate::venue::{AccountSnapshot, Cancelled, CloseAllReport, OrderRequest, OrderState, Placed, Tif, Venue};

struct PerpInfo {
    coin: String,
    sz_decimals: u32,
}

pub struct HyperVenue {
    client: Client<Native, LocalKey>,
    network: Network,
    agent: Address,
    /// The account the agent signs for, from `userRole`.
    master: Option<Address>,
    perps: Vec<PerpInfo>,
}

impl HyperVenue {
    pub fn new(network: Network, agent: LocalKey) -> HyperVenue {
        let address = agent.address();
        HyperVenue { client: Client::new(Native::new(), network, clock, agent), network, agent: address, master: None, perps: Vec::new() }
    }

    async fn load(&mut self) -> Result<()> {
        if self.master.is_none() {
            match role(&self.client, self.agent).await.context("userRole of the agent")? {
                Role::Agent { user } => {
                    log!("[hypercore] agent {} signs for {}", self.agent, user);
                    self.master = Some(user);
                }
                other => bail!("the agent {} is not an approved agent on {:?}: userRole is {other:?}", self.agent, self.network),
            }
        }
        if self.perps.is_empty() {
            let meta = perps::meta(&self.client, Dex::Main).await?.ok_or_else(|| anyhow!("no main dex"))?;
            self.perps =
                meta.universe.iter().map(|perp| PerpInfo { coin: perp.name.clone(), sz_decimals: perp.sz_decimals }).collect();
        }
        Ok(())
    }

    fn perp(&self, asset: u32) -> Option<&PerpInfo> {
        self.perps.get(asset as usize)
    }

    fn check_account(&self, account: Address) -> Result<()> {
        match self.master {
            Some(master) if master == account => Ok(()),
            Some(master) => bail!("the agent signs for {master}, not for {account}"),
            None => bail!("the agent's account is not known yet"),
        }
    }

    /// Signs `action` as the agent and posts it once. Logs the action before signing and the
    /// signed body before posting.
    async fn post(&self, action: &impl L1Action, label: &str) -> Result<df_hyperliquid_core::client::Accepted, ApiError> {
        log!("[hypercore] {label} action (before signing): {}", action.wire());
        let nonce = self.client.next_nonce();
        let digest = action.digest(nonce, None, self.network);
        let signature = self
            .client
            .signer()
            .sign_digest(&digest)
            .map_err(|error| ApiError::Refused(format!("signing failed: {error}")))?;
        let body = action.body(nonce, &signature, None);
        log!("[hypercore] {label} signed body (before posting): {body}");
        let answer = exchange(&self.client, body).await;
        log!("[hypercore] {label} answer: {answer:?}");
        answer
    }

    /// Average fill price of `oid`, e8, from the account's recent fills. 0 when none are listed.
    async fn fill_avg(&self, account: Address, oid: u64) -> Result<u64> {
        let fills = user_fills(&self.client, account, false).await?;
        let mut size = 0i128;
        let mut value = 0i128;
        for fill in fills.iter().filter(|fill| fill.oid == oid) {
            let sz = units::dec_to_e8(fill.sz, Round::Down).unwrap_or(0);
            let px = units::dec_to_e8(fill.px, Round::Nearest).unwrap_or(0);
            size += sz;
            value += sz * px;
        }
        Ok(if size == 0 { 0 } else { units::clamp_u64((value + size / 2) / size) })
    }

    async fn state_of(&self, account: Address, record: &OrderRecord) -> Result<OrderState> {
        let orig = units::dec_to_e8(record.order.orig_sz, Round::Down).unwrap_or(0);
        let left = units::dec_to_e8(record.order.sz, Round::Down).unwrap_or(0);
        let filled_sz = units::clamp_u64(orig - left);
        Ok(match &record.status {
            hl_orders::OrderState::Open | hl_orders::OrderState::Triggered => {
                OrderState::Open { filled_sz, avg_px: 0 }
            }
            hl_orders::OrderState::Filled => {
                let avg_px = self.fill_avg(account, record.order.oid).await?;
                OrderState::Filled { filled_sz: units::clamp_u64(orig), avg_px }
            }
            hl_orders::OrderState::Canceled(word) => {
                let avg_px = if filled_sz > 0 { self.fill_avg(account, record.order.oid).await? } else { 0 };
                OrderState::Cancelled { filled_sz, avg_px, reason: word.clone() }
            }
            hl_orders::OrderState::Rejected(word) => OrderState::Rejected { reason: word.clone() },
            // `Other`: a word this build does not know; treated as still open and polled again.
            _ => OrderState::Open { filled_sz, avg_px: 0 },
        })
    }

    fn build(&self, request: &OrderRequest) -> Result<Order, String> {
        let perp = self.perp(request.asset).ok_or_else(|| format!("asset {} is not a main-dex perp", request.asset))?;
        let asset = Asset::perp(request.asset).ok_or_else(|| format!("asset {} is not a perp id", request.asset))?;
        let px = units::round_px_e8(request.limit_px, perp.sz_decimals, request.is_buy)
            .and_then(|px| units::e8_to_dec(i128::from(px)))
            .ok_or_else(|| "price is zero on the asset's price grid".to_owned())?;
        let sz = units::round_sz_e8(request.sz, perp.sz_decimals)
            .and_then(|sz| units::e8_to_dec(i128::from(sz)))
            .ok_or_else(|| "size is zero on the asset's size grid".to_owned())?;
        let side = units::side(request.is_buy);
        let order = match request.tif {
            Tif::FrontendMarket => Order::market(asset, side, px, sz),
            Tif::Alo => Order::limit(asset, side, px, sz, trade::Tif::Alo),
            Tif::Gtc => Order::limit(asset, side, px, sz, trade::Tif::Gtc),
            Tif::Ioc => Order::limit(asset, side, px, sz, trade::Tif::Ioc),
        };
        let order = if request.reduce_only { order.reduce_only() } else { order };
        Ok(if request.cloid == 0 { order } else { order.with_cloid(Cloid::from_u128(request.cloid)) })
    }
}

fn placed_of(answer: &OrderAnswer) -> Placed {
    match answer {
        OrderAnswer::Resting { oid, .. } => Placed::Resting { oid: *oid, filled_sz: 0, avg_px: 0 },
        OrderAnswer::Filled { oid, total_sz, avg_px, .. } => Placed::Filled {
            oid: *oid,
            filled_sz: units::dec_to_e8_u64(*total_sz, Round::Down).unwrap_or(0),
            avg_px: units::dec_to_e8_u64(*avg_px, Round::Nearest).unwrap_or(0),
        },
        OrderAnswer::Refused(reason) => Placed::Rejected { reason: reason.clone() },
        other => Placed::Rejected { reason: format!("unexpected answer: {other:?}") },
    }
}

impl Venue for HyperVenue {
    fn name(&self) -> &'static str {
        "hypercore"
    }

    async fn refresh(&mut self) -> Result<()> {
        self.load().await
    }

    async fn can_trade(&mut self, account: Address) -> Result<bool> {
        self.load().await?;
        Ok(self.master == Some(account))
    }

    async fn place(&mut self, account: Address, request: &OrderRequest) -> Result<Placed> {
        self.load().await?;
        if let Err(error) = self.check_account(account) {
            return Ok(Placed::Rejected { reason: error.to_string() });
        }
        let order = match self.build(request) {
            Ok(order) => order,
            Err(reason) => return Ok(Placed::Rejected { reason }),
        };
        let action = PlaceOrder::one(order);
        match self.post(&action, "order").await {
            Ok(accepted) => {
                let answers = orders(&accepted, 1)?;
                Ok(answers.first().map_or_else(|| Placed::Rejected { reason: "no answer".to_owned() }, placed_of))
            }
            Err(ApiError::Refused(reason)) => Ok(Placed::Rejected { reason }),
            // No answer: the order may have landed. The keeper looks it up by cloid next pass.
            Err(error) => Err(anyhow!(error)),
        }
    }

    async fn lookup(&mut self, account: Address, _asset: u32, cloid: u128) -> Result<Option<(u64, OrderState)>> {
        match hl_orders::order_status(&self.client, account, OrderRef::Cloid(Cloid::from_u128(cloid))).await? {
            OrderLookup::Found(record) => Ok(Some((record.order.oid, self.state_of(account, &record).await?))),
            OrderLookup::Unknown => Ok(None),
        }
    }

    async fn order_state(&mut self, account: Address, _asset: u32, oid: u64) -> Result<OrderState> {
        match hl_orders::order_status(&self.client, account, OrderRef::Oid(oid)).await? {
            OrderLookup::Found(record) => self.state_of(account, &record).await,
            OrderLookup::Unknown => Ok(OrderState::Unknown),
        }
    }

    async fn cancel(&mut self, account: Address, asset: u32, oid: u64) -> Result<Cancelled> {
        self.load().await?;
        if let Err(error) = self.check_account(account) {
            return Ok(Cancelled::Refused(error.to_string()));
        }
        let action = Cancel::one(Asset::from_id(asset), oid);
        match self.post(&action, "cancel").await {
            Ok(accepted) => Ok(match cancels(&accepted, 1)?.first() {
                Some(CancelAnswer::Cancelled) => Cancelled::Done,
                Some(CancelAnswer::Refused(reason)) => Cancelled::Refused(reason.clone()),
                _ => Cancelled::Refused("no answer".to_owned()),
            }),
            Err(ApiError::Refused(reason)) => Ok(Cancelled::Refused(reason)),
            Err(error) => Err(anyhow!(error)),
        }
    }

    async fn close_all(&mut self, account: Address, slippage_bps: u32) -> Result<CloseAllReport> {
        self.load().await?;
        self.check_account(account)?;
        let mut report = CloseAllReport::default();
        let open = hl_orders::open_orders(&self.client, account, Dex::Main).await?;
        let mut targets = Vec::new();
        for order in &open {
            match self.perps.iter().position(|perp| perp.coin == order.coin) {
                Some(index) => targets.push((Asset::from_id(index as u32), order.oid)),
                None => report.errors.push(format!("open order {} on {} is not a main-dex perp", order.oid, order.coin)),
            }
        }
        if !targets.is_empty() {
            let sent = targets.len();
            match self.post(&Cancel::new(targets), "cancel all").await {
                Ok(accepted) => {
                    for answer in cancels(&accepted, sent)? {
                        match answer {
                            CancelAnswer::Cancelled => report.cancelled += 1,
                            CancelAnswer::Refused(reason) => report.errors.push(reason),
                            other => report.errors.push(format!("{other:?}")),
                        }
                    }
                }
                Err(error) => report.errors.push(error.to_string()),
            }
        }
        let state = clearinghouse_state(&self.client, account, Dex::Main).await?;
        let all_mids = mids::all_mids(&self.client, Dex::Main).await?;
        let mut closes = Vec::new();
        for position in state.positions() {
            let Some(index) = self.perps.iter().position(|perp| perp.coin == position.coin) else {
                report.errors.push(format!("position on {} is not a main-dex perp", position.coin));
                continue;
            };
            let perp = &self.perps[index];
            let Some(side) = position.closing_side() else { continue };
            let reference = match all_mids.get(&position.coin) {
                Some(mid) => mid,
                None => {
                    let book = book::l2_book(&self.client, &position.coin, Precision::FULL).await?;
                    match book.mid() {
                        Some(mid) => mid,
                        None => {
                            report.errors.push(format!("{}: no mid", position.coin));
                            continue;
                        }
                    }
                }
            };
            let bound = units::market_bound_e8(reference, slippage_bps, perp.sz_decimals, side.is_buy())
                .and_then(|bound| units::e8_to_dec(i128::from(bound)));
            let Some(bound) = bound else {
                report.errors.push(format!("{}: no bound", position.coin));
                continue;
            };
            let Some(asset) = Asset::perp(index as u32) else { continue };
            closes.push(Order::market(asset, side, bound, position.size()).reduce_only());
        }
        if !closes.is_empty() {
            let sent = closes.len();
            report.close_orders = sent as u32;
            match self.post(&PlaceOrder::new(closes), "close all").await {
                Ok(accepted) => {
                    for answer in orders(&accepted, sent)? {
                        if let Some(reason) = answer.refusal() {
                            report.errors.push(reason.to_owned());
                        }
                    }
                }
                Err(error) => report.errors.push(error.to_string()),
            }
        }
        let after = clearinghouse_state(&self.client, account, Dex::Main).await?;
        report.positions_left = after.positions().count() as u32;
        Ok(report)
    }

    async fn snapshot(&mut self, account: Address) -> Result<AccountSnapshot> {
        let state = clearinghouse_state(&self.client, account, Dex::Main).await?;
        let equity = units::dec_to_micros_floor(state.margin_summary.account_value)
            .ok_or_else(|| anyhow!("accountValue does not fit"))?;
        let notional = units::dec_to_micros(state.margin_summary.total_ntl_pos, Round::Down)
            .ok_or_else(|| anyhow!("totalNtlPos does not fit"))?;
        Ok(AccountSnapshot {
            equity: units::clamp_i64(equity),
            notional: units::clamp_u64(notional),
            positions: state.positions().count() as u32,
            as_of_ms: state.time.unwrap_or_else(clock),
        })
    }

    async fn open_order_count(&mut self, account: Address) -> Result<u32> {
        Ok(hl_orders::open_orders(&self.client, account, Dex::Main).await?.len() as u32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn venue() -> Option<HyperVenue> {
        let key = LocalKey::from_hex("0x0101010101010101010101010101010101010101010101010101010101010101").ok()?;
        let mut venue = HyperVenue::new(Network::Testnet, key);
        venue.perps = vec![PerpInfo { coin: "BTC".to_owned(), sz_decimals: 5 }];
        Some(venue)
    }

    #[test]
    fn builds_a_reduce_only_market_order_on_the_grid() {
        let Some(venue) = venue() else { return };
        let request = OrderRequest {
            asset: 0,
            is_buy: false,
            reduce_only: true,
            tif: Tif::FrontendMarket,
            // 95,123.456 sells round up to 95,124; 0.123456789 cuts to 0.12345.
            limit_px: 9_512_345_600_000,
            sz: 12_345_678,
            cloid: 0x2a,
        };
        let wire = venue.build(&request).map(|order| PlaceOrder::one(order).wire()).unwrap_or_default();
        assert!(wire.contains(r#""a":0"#), "{wire}");
        assert!(wire.contains(r#""b":false"#), "{wire}");
        assert!(wire.contains(r#""p":"95124""#), "{wire}");
        assert!(wire.contains(r#""s":"0.12345""#), "{wire}");
        assert!(wire.contains(r#""r":true"#), "{wire}");
        assert!(wire.contains("FrontendMarket"), "{wire}");
        assert!(wire.contains("0x0000000000000000000000000000002a"), "{wire}");
    }

    #[test]
    fn builds_limits_with_their_tif_and_refuses_unknown_assets() {
        let Some(venue) = venue() else { return };
        let mut request = OrderRequest {
            asset: 0,
            is_buy: true,
            reduce_only: false,
            tif: Tif::Alo,
            limit_px: 9_000_000_000_000,
            sz: 100_000,
            cloid: 0,
        };
        let wire = venue.build(&request).map(|order| PlaceOrder::one(order).wire()).unwrap_or_default();
        assert!(wire.contains("Alo") && !wire.contains(r#""c""#), "{wire}");
        request.asset = 5;
        assert!(venue.build(&request).is_err());
    }

    #[test]
    fn answers_become_results() {
        assert_eq!(
            placed_of(&OrderAnswer::Resting { oid: 3, cloid: None }),
            Placed::Resting { oid: 3, filled_sz: 0, avg_px: 0 }
        );
        assert!(matches!(placed_of(&OrderAnswer::Refused("no".to_owned())), Placed::Rejected { .. }));
    }
}
