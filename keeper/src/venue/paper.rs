//! The paper venue: a simulated HyperCore account per core account. Ioc and FrontendMarket orders
//! fill against the live L2 book from Hyperliquid's info API; Gtc fills what crosses and rests the
//! rest; Alo rests or is rejected when it would cross. Resting orders fill when a later book shows
//! the price crossed through them. Taker fee 4.5 bps, maker 1.5 bps. All money is exact integers:
//! cash and cost basis are kept in USD times 1e16 (price e8 times size e8).

use std::collections::BTreeMap;

use anyhow::{Context, Result, anyhow};
use df_elysium_core::Address;
use df_hyperliquid_core::client::native::{Native, clock};
use df_hyperliquid_core::markets::book::{self, Precision};
use df_hyperliquid_core::markets::{Dex, mids, perps};
use df_hyperliquid_core::utils::Round;
use df_hyperliquid_core::{Client, Network};
use serde::{Deserialize, Serialize};

use crate::units;
use crate::venue::{AccountSnapshot, Cancelled, CloseAllReport, OrderRequest, OrderState, Placed, Tif, Venue};

/// Taker fee: 4.5 bps = 45 / 100,000.
pub const TAKER_FEE: i128 = 45;
/// Maker fee: 1.5 bps = 15 / 100,000.
pub const MAKER_FEE: i128 = 15;
const FEE_DEN: i128 = 100_000;
/// HyperCore refuses an order worth less than 10 USD, in micro-USD.
pub const MIN_ORDER_MICROS: u128 = 10_000_000;

/// One price level, e8.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Level {
    pub px: u64,
    pub sz: u64,
}

/// A book: bids highest first, asks lowest first.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Book {
    pub bids: Vec<Level>,
    pub asks: Vec<Level>,
}

impl Book {
    pub fn best_bid(&self) -> Option<u64> {
        self.bids.first().map(|level| level.px)
    }

    pub fn best_ask(&self) -> Option<u64> {
        self.asks.first().map(|level| level.px)
    }

    /// Halfway between the best bid and ask, e8, rounded down.
    pub fn mid(&self) -> Option<u64> {
        let (bid, ask) = (self.best_bid()?, self.best_ask()?);
        Some(((u128::from(bid) + u128::from(ask)) / 2) as u64)
    }

    /// From the SDK's book. Levels whose price or size do not fit e8 are left out.
    pub fn from_sdk(book: &book::Book) -> Book {
        let convert = |levels: &[book::Level]| -> Vec<Level> {
            levels
                .iter()
                .filter_map(|level| {
                    Some(Level {
                        px: units::dec_to_e8_u64(level.px, Round::Down)?,
                        sz: units::dec_to_e8_u64(level.sz, Round::Down)?,
                    })
                })
                .collect()
        };
        Book { bids: convert(&book.bids), asks: convert(&book.asks) }
    }
}

/// What the engine needs to know of an asset.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssetInfo {
    pub coin: String,
    pub sz_decimals: u32,
}

/// i128 kept as a decimal string in JSON.
mod i128_text {
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(value: &i128, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(value)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<i128, D::Error> {
        let text = String::deserialize(deserializer)?;
        text.parse().map_err(serde::de::Error::custom)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct Position {
    /// Signed size, e8: negative is short.
    pub szi: i64,
    /// Signed cost of the position, USD times 1e16: sum of size times entry price.
    #[serde(with = "i128_text")]
    pub basis: i128,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum PaperOrderStatus {
    Open,
    Filled,
    Cancelled(String),
    Rejected(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PaperOrder {
    pub asset: u32,
    pub is_buy: bool,
    pub reduce_only: bool,
    pub tif: Tif,
    pub limit_px: u64,
    pub sz: u64,
    /// Client order id as hex.
    pub cloid: String,
    pub filled_sz: u64,
    /// Sum of fill price times fill size, USD times 1e16.
    #[serde(with = "i128_text")]
    pub fill_value: i128,
    pub status: PaperOrderStatus,
}

impl PaperOrder {
    pub fn avg_px(&self) -> u64 {
        avg_px(self.fill_value, self.filled_sz)
    }

    pub fn state(&self) -> OrderState {
        let (filled_sz, avg_px) = (self.filled_sz, self.avg_px());
        match &self.status {
            PaperOrderStatus::Open => OrderState::Open { filled_sz, avg_px },
            PaperOrderStatus::Filled => OrderState::Filled { filled_sz, avg_px },
            PaperOrderStatus::Cancelled(reason) => OrderState::Cancelled { filled_sz, avg_px, reason: reason.clone() },
            PaperOrderStatus::Rejected(reason) => OrderState::Rejected { reason: reason.clone() },
        }
    }
}

/// Average price e8 of fills worth `value` (USD times 1e16) for `size` (e8), rounded to nearest.
pub fn avg_px(value: i128, size: u64) -> u64 {
    if size == 0 {
        return 0;
    }
    let size = i128::from(size);
    units::clamp_u64((value + size / 2) / size)
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct PaperAccount {
    /// Cash: starting equity, plus realized PnL, less fees. USD times 1e16.
    #[serde(with = "i128_text")]
    pub cash: i128,
    #[serde(with = "i128_text")]
    pub fees: i128,
    pub positions: BTreeMap<u32, Position>,
    /// Every order by oid, open and final.
    pub orders: BTreeMap<u64, PaperOrder>,
}

/// Every paper account, persisted in the keeper's state file.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct PaperState {
    /// By lowercase core account address.
    pub accounts: BTreeMap<String, PaperAccount>,
    pub next_oid: u64,
}

fn key(account: Address) -> String {
    account.to_hex().to_ascii_lowercase()
}

/// A fill against a level: price and size, e8.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Fill {
    px: u64,
    sz: u64,
}

impl PaperState {
    /// The account, made with `starting_micros` of cash on first sight.
    pub fn ensure(&mut self, account: Address, starting_micros: i128) -> &mut PaperAccount {
        self.accounts
            .entry(key(account))
            .or_insert_with(|| PaperAccount { cash: starting_micros * units::E16_PER_MICRO, ..PaperAccount::default() })
    }

    pub fn account(&self, account: Address) -> Option<&PaperAccount> {
        self.accounts.get(&key(account))
    }

    fn next_oid(&mut self) -> u64 {
        self.next_oid = self.next_oid.max(1);
        let oid = self.next_oid;
        self.next_oid += 1;
        oid
    }

    /// Places an order for `account` against `book`.
    pub fn place(
        &mut self,
        account: Address,
        starting_micros: i128,
        request: &OrderRequest,
        info: &AssetInfo,
        book: &Book,
    ) -> Placed {
        let reject = |reason: &str| Placed::Rejected { reason: reason.to_owned() };
        let Some(mut sz) = units::round_sz_e8(request.sz, info.sz_decimals) else {
            return reject("size is zero on the asset's size grid");
        };
        let Some(limit_px) = units::round_px_e8(request.limit_px, info.sz_decimals, request.is_buy) else {
            return reject("price is zero on the asset's price grid");
        };
        let held = self.ensure(account, starting_micros).positions.get(&request.asset).map_or(0, |position| position.szi);
        if request.reduce_only {
            match reduce_room(held, request.is_buy) {
                0 => return reject("Reduce only order would increase position."),
                room => sz = sz.min(room),
            }
        } else if units::notional_micros(limit_px, sz) < MIN_ORDER_MICROS {
            return reject("Order must have minimum value of $10.");
        }
        let crosses = match request.is_buy {
            true => book.best_ask().is_some_and(|ask| ask <= limit_px),
            false => book.best_bid().is_some_and(|bid| bid >= limit_px),
        };
        if request.tif == Tif::Alo && crosses {
            return reject("Post only order would have immediately matched.");
        }
        let fills = match request.tif {
            Tif::Alo => Vec::new(),
            Tif::Gtc | Tif::Ioc | Tif::FrontendMarket => take(book, request.is_buy, limit_px, sz),
        };
        let filled_sz: u64 = fills.iter().map(|fill| fill.sz).sum();
        if filled_sz == 0 && matches!(request.tif, Tif::Ioc | Tif::FrontendMarket) {
            return reject("Order could not immediately match against any resting orders.");
        }
        let oid = self.next_oid();
        let acct = self.ensure(account, starting_micros);
        let mut fill_value = 0i128;
        for fill in &fills {
            fill_value += i128::from(fill.px) * i128::from(fill.sz);
            apply_fill(acct, request.asset, request.is_buy, fill.px, fill.sz, TAKER_FEE);
        }
        let status = match (request.tif, filled_sz == sz) {
            (_, true) | (Tif::Ioc | Tif::FrontendMarket, false) => PaperOrderStatus::Filled,
            (Tif::Gtc | Tif::Alo, false) => PaperOrderStatus::Open,
        };
        let order = PaperOrder {
            asset: request.asset,
            is_buy: request.is_buy,
            reduce_only: request.reduce_only,
            tif: request.tif,
            limit_px,
            sz,
            cloid: format!("{:#034x}", request.cloid),
            filled_sz,
            fill_value,
            status: status.clone(),
        };
        let avg = order.avg_px();
        acct.orders.insert(oid, order);
        match status {
            PaperOrderStatus::Open => Placed::Resting { oid, filled_sz, avg_px: avg },
            _ => Placed::Filled { oid, filled_sz, avg_px: avg },
        }
    }

    /// Fills resting orders on `asset` that `book` has crossed through: a buy fills against asks
    /// priced below it, a sell against bids priced above it, at the order's own price, as maker.
    pub fn match_resting(&mut self, asset: u32, book: &Book) -> u32 {
        let mut fills = 0;
        for acct in self.accounts.values_mut() {
            let oids: Vec<u64> = acct
                .orders
                .iter()
                .filter(|(_, order)| order.asset == asset && order.status == PaperOrderStatus::Open)
                .map(|(oid, _)| *oid)
                .collect();
            for oid in oids {
                let Some(order) = acct.orders.get(&oid).cloned() else { continue };
                let through: u64 = match order.is_buy {
                    true => book.asks.iter().filter(|level| level.px < order.limit_px).map(|level| level.sz).sum(),
                    false => book.bids.iter().filter(|level| level.px > order.limit_px).map(|level| level.sz).sum(),
                };
                if through == 0 {
                    continue;
                }
                let mut size = (order.sz - order.filled_sz).min(through);
                if order.reduce_only {
                    let held = acct.positions.get(&asset).map_or(0, |position| position.szi);
                    match reduce_room(held, order.is_buy) {
                        0 => {
                            if let Some(order) = acct.orders.get_mut(&oid) {
                                order.status = PaperOrderStatus::Cancelled("reduceOnlyCanceled".to_owned());
                            }
                            continue;
                        }
                        room => size = size.min(room),
                    }
                }
                apply_fill(acct, asset, order.is_buy, order.limit_px, size, MAKER_FEE);
                if let Some(order) = acct.orders.get_mut(&oid) {
                    order.filled_sz += size;
                    order.fill_value += i128::from(order.limit_px) * i128::from(size);
                    if order.filled_sz >= order.sz {
                        order.status = PaperOrderStatus::Filled;
                    }
                }
                fills += 1;
            }
        }
        fills
    }

    pub fn cancel(&mut self, account: Address, oid: u64) -> Cancelled {
        let Some(acct) = self.accounts.get_mut(&key(account)) else {
            return Cancelled::Refused("Order was never placed, already canceled, or filled.".to_owned());
        };
        match acct.orders.get_mut(&oid) {
            Some(order) if order.status == PaperOrderStatus::Open => {
                order.status = PaperOrderStatus::Cancelled("canceled".to_owned());
                Cancelled::Done
            }
            _ => Cancelled::Refused("Order was never placed, already canceled, or filled.".to_owned()),
        }
    }

    pub fn order_state(&self, account: Address, oid: u64) -> OrderState {
        self.account(account).and_then(|acct| acct.orders.get(&oid)).map_or(OrderState::Unknown, PaperOrder::state)
    }

    pub fn lookup(&self, account: Address, cloid: u128) -> Option<(u64, OrderState)> {
        let text = format!("{cloid:#034x}");
        let acct = self.account(account)?;
        acct.orders.iter().find(|(_, order)| order.cloid == text).map(|(oid, order)| (*oid, order.state()))
    }

    pub fn open_orders(&self, account: Address) -> Vec<(u64, u32)> {
        self.account(account).map_or_else(Vec::new, |acct| {
            acct.orders
                .iter()
                .filter(|(_, order)| order.status == PaperOrderStatus::Open)
                .map(|(oid, order)| (*oid, order.asset))
                .collect()
        })
    }

    /// Assets with an open order on any account.
    pub fn resting_assets(&self) -> Vec<u32> {
        let mut assets: Vec<u32> = self
            .accounts
            .values()
            .flat_map(|acct| acct.orders.values())
            .filter(|order| order.status == PaperOrderStatus::Open)
            .map(|order| order.asset)
            .collect();
        assets.sort_unstable();
        assets.dedup();
        assets
    }

    /// Equity, notional and positions at `marks` (e8 by asset).
    pub fn snapshot(&self, account: Address, starting_micros: i128, marks: &BTreeMap<u32, u64>, as_of_ms: u64) -> Result<AccountSnapshot> {
        let fresh = PaperAccount { cash: starting_micros * units::E16_PER_MICRO, ..PaperAccount::default() };
        let acct = self.account(account).unwrap_or(&fresh);
        let mut equity = acct.cash;
        let mut notional = 0i128;
        let mut positions = 0u32;
        for (asset, position) in &acct.positions {
            if position.szi == 0 {
                continue;
            }
            let mark = i128::from(*marks.get(asset).ok_or_else(|| anyhow!("no mark for asset {asset}"))?);
            let value = i128::from(position.szi) * mark;
            equity += value - position.basis;
            notional += value.abs();
            positions += 1;
        }
        Ok(AccountSnapshot {
            equity: units::clamp_i64(units::e16_to_micros_floor(equity)),
            notional: units::clamp_u64(units::e16_to_micros_floor(notional)),
            positions,
            as_of_ms,
        })
    }
}

/// How much a reduce-only order on `is_buy` may trade against a position of `held`: the position's
/// size when the order is on the closing side, else 0.
fn reduce_room(held: i64, is_buy: bool) -> u64 {
    match (held, is_buy) {
        (held, true) if held < 0 => held.unsigned_abs(),
        (held, false) if held > 0 => held.unsigned_abs(),
        _ => 0,
    }
}

/// Walks the opposite side up to `limit_px` for `sz`: partial fills allowed.
fn take(book: &Book, is_buy: bool, limit_px: u64, sz: u64) -> Vec<Fill> {
    let levels = if is_buy { &book.asks } else { &book.bids };
    let mut left = sz;
    let mut fills = Vec::new();
    for level in levels {
        let reachable = if is_buy { level.px <= limit_px } else { level.px >= limit_px };
        if !reachable || left == 0 {
            break;
        }
        let size = left.min(level.sz);
        if size > 0 {
            fills.push(Fill { px: level.px, sz: size });
            left -= size;
        }
    }
    fills
}

/// Books one fill: realized PnL on the closing part into cash, the opening part into the basis,
/// and the fee out of cash.
fn apply_fill(acct: &mut PaperAccount, asset: u32, is_buy: bool, px: u64, sz: u64, fee_rate: i128) {
    let position = acct.positions.entry(asset).or_default();
    let px = i128::from(px);
    let delta = if is_buy { i128::from(sz) } else { -i128::from(sz) };
    let held = i128::from(position.szi);
    let mut szi = held;
    let mut basis = position.basis;
    if held == 0 || held.signum() == delta.signum() {
        szi += delta;
        basis += delta * px;
    } else {
        let close = delta.abs().min(held.abs());
        let closing = close * delta.signum();
        let removed = basis * close / held.abs();
        acct.cash += -(closing * px) - removed;
        basis -= removed;
        szi += closing;
        let rest = delta.abs() - close;
        if szi == 0 {
            basis = 0;
        }
        if rest > 0 {
            szi = rest * delta.signum();
            basis = szi * px;
        }
    }
    position.szi = units::clamp_i64(szi);
    position.basis = basis;
    if position.szi == 0 {
        acct.positions.remove(&asset);
    }
    let fee = units::mul_div_ceil(i128::from(sz) * px, fee_rate, FEE_DEN).unwrap_or(0);
    acct.cash -= fee;
    acct.fees += fee;
}

/// The paper venue: the engine above, fed by Hyperliquid's info API.
pub struct PaperVenue {
    hl: Client<Native>,
    pub state: PaperState,
    starting_micros: i128,
    assets: Vec<AssetInfo>,
    marks: BTreeMap<u32, u64>,
    marks_at_ms: u64,
    mark_every_ms: u64,
}

impl PaperVenue {
    pub fn new(network: Network, starting_usd: u64, mark_every_ms: u64, state: PaperState) -> PaperVenue {
        PaperVenue {
            hl: Client::reader(Native::new(), network, clock),
            state,
            starting_micros: i128::from(starting_usd) * 1_000_000,
            assets: Vec::new(),
            marks: BTreeMap::new(),
            marks_at_ms: 0,
            mark_every_ms,
        }
    }

    fn info(&self, asset: u32) -> Result<AssetInfo> {
        self.assets.get(asset as usize).cloned().ok_or_else(|| anyhow!("asset {asset} is not a main-dex perp in meta"))
    }

    /// Marks from `metaAndAssetCtxs` (markPx), else `allMids`; the universe for coin names.
    async fn load_marks(&mut self) -> Result<()> {
        let now = clock();
        let both = perps::meta_and_asset_ctxs(&self.hl, Dex::Main).await?.ok_or_else(|| anyhow!("no main dex"))?;
        self.assets = both
            .meta
            .universe
            .iter()
            .map(|perp| AssetInfo { coin: perp.name.clone(), sz_decimals: perp.sz_decimals })
            .collect();
        let mut marks = BTreeMap::new();
        let mut missing = Vec::new();
        for (index, ctx) in both.ctxs.iter().enumerate() {
            match units::dec_to_e8_u64(ctx.mark_px, Round::Nearest).filter(|mark| *mark > 0) {
                Some(mark) => {
                    marks.insert(index as u32, mark);
                }
                None => missing.push(index as u32),
            }
        }
        if !missing.is_empty() {
            let all = mids::all_mids(&self.hl, Dex::Main).await?;
            for index in missing {
                let mid = self.assets.get(index as usize).and_then(|info| all.get(&info.coin));
                if let Some(mark) = mid.and_then(|mid| units::dec_to_e8_u64(mid, Round::Nearest)) {
                    marks.insert(index, mark);
                }
            }
        }
        self.marks = marks;
        self.marks_at_ms = now;
        Ok(())
    }

    async fn book(&self, coin: &str) -> Result<Book> {
        let book = book::l2_book(&self.hl, coin, Precision::FULL).await.with_context(|| format!("l2Book {coin}"))?;
        Ok(Book::from_sdk(&book))
    }

    async fn ensure_marks(&mut self) -> Result<()> {
        if self.assets.is_empty() || clock().saturating_sub(self.marks_at_ms) >= self.mark_every_ms {
            self.load_marks().await?;
        }
        Ok(())
    }
}

impl Venue for PaperVenue {
    fn name(&self) -> &'static str {
        "paper"
    }

    async fn refresh(&mut self) -> Result<()> {
        self.ensure_marks().await?;
        for asset in self.state.resting_assets() {
            let info = self.info(asset)?;
            let book = self.book(&info.coin).await?;
            let fills = self.state.match_resting(asset, &book);
            if fills > 0 {
                log!("[paper] {} resting fills on {}", fills, info.coin);
            }
        }
        Ok(())
    }

    async fn can_trade(&mut self, _account: Address) -> Result<bool> {
        Ok(true)
    }

    async fn place(&mut self, account: Address, order: &OrderRequest) -> Result<Placed> {
        self.ensure_marks().await?;
        let info = match self.info(order.asset) {
            Ok(info) => info,
            Err(error) => return Ok(Placed::Rejected { reason: error.to_string() }),
        };
        let book = self.book(&info.coin).await?;
        log!(
            "[paper] place {} {} {} sz {} px {} tif {:?} reduceOnly {} best bid {} ask {}",
            key(account),
            info.coin,
            if order.is_buy { "buy" } else { "sell" },
            units::e8_to_string(i128::from(order.sz)),
            units::e8_to_string(i128::from(order.limit_px)),
            order.tif,
            order.reduce_only,
            book.best_bid().map_or_else(|| "none".to_owned(), |px| units::e8_to_string(i128::from(px))),
            book.best_ask().map_or_else(|| "none".to_owned(), |px| units::e8_to_string(i128::from(px))),
        );
        Ok(self.state.place(account, self.starting_micros, order, &info, &book))
    }

    async fn lookup(&mut self, account: Address, _asset: u32, cloid: u128) -> Result<Option<(u64, OrderState)>> {
        Ok(self.state.lookup(account, cloid))
    }

    async fn order_state(&mut self, account: Address, _asset: u32, oid: u64) -> Result<OrderState> {
        Ok(self.state.order_state(account, oid))
    }

    async fn cancel(&mut self, account: Address, _asset: u32, oid: u64) -> Result<Cancelled> {
        Ok(self.state.cancel(account, oid))
    }

    async fn close_all(&mut self, account: Address, slippage_bps: u32) -> Result<CloseAllReport> {
        let mut report = CloseAllReport::default();
        for (oid, _) in self.state.open_orders(account) {
            if self.state.cancel(account, oid) == Cancelled::Done {
                report.cancelled += 1;
            }
        }
        let positions: Vec<(u32, i64)> = self
            .state
            .account(account)
            .map(|acct| acct.positions.iter().map(|(asset, position)| (*asset, position.szi)).collect())
            .unwrap_or_default();
        for (asset, szi) in positions {
            let info = self.info(asset)?;
            let book = self.book(&info.coin).await?;
            let is_buy = szi < 0;
            let Some(reference) = book.mid().or_else(|| self.marks.get(&asset).copied()) else {
                report.errors.push(format!("{}: no mid or mark", info.coin));
                continue;
            };
            let reference = units::e8_to_dec(i128::from(reference)).ok_or_else(|| anyhow!("bad reference"))?;
            let Some(bound) = units::market_bound_e8(reference, slippage_bps, info.sz_decimals, is_buy) else {
                report.errors.push(format!("{}: no bound", info.coin));
                continue;
            };
            let request = OrderRequest {
                asset,
                is_buy,
                reduce_only: true,
                tif: Tif::FrontendMarket,
                limit_px: bound,
                sz: szi.unsigned_abs(),
                cloid: 0,
            };
            report.close_orders += 1;
            match self.state.place(account, self.starting_micros, &request, &info, &book) {
                Placed::Rejected { reason } => report.errors.push(format!("{}: {reason}", info.coin)),
                placed => log!("[paper] close {} {}: {placed:?}", key(account), info.coin),
            }
        }
        report.positions_left =
            self.state.account(account).map_or(0, |acct| acct.positions.values().filter(|p| p.szi != 0).count() as u32);
        Ok(report)
    }

    async fn snapshot(&mut self, account: Address) -> Result<AccountSnapshot> {
        self.ensure_marks().await?;
        self.state.ensure(account, self.starting_micros);
        self.state.snapshot(account, self.starting_micros, &self.marks, self.marks_at_ms)
    }

    async fn open_order_count(&mut self, account: Address) -> Result<u32> {
        Ok(self.state.open_orders(account).len() as u32)
    }

    fn export(&self) -> Option<PaperState> {
        Some(self.state.clone())
    }
}

/// Whole USD as e8: `usd_e8(95_000)` is 95,000 USD.
#[cfg(test)]
pub const fn usd_e8(whole: u64) -> u64 {
    whole * 100_000_000
}

/// Checks the engine's invariants for a test: no position at size zero, basis on the side of the size.
#[cfg(test)]
pub fn check_account(acct: &PaperAccount) -> Result<()> {
    for (asset, position) in &acct.positions {
        if position.szi == 0 {
            anyhow::bail!("asset {asset} listed at size zero");
        }
        if i128::from(position.szi.signum()) != position.basis.signum() {
            anyhow::bail!("asset {asset}: basis sign differs from size");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const START: i128 = 100_000 * 1_000_000;

    fn who() -> Address {
        "0x00000000000000000000000000000000000000a1".parse().unwrap_or_default()
    }

    fn btc() -> AssetInfo {
        AssetInfo { coin: "BTC".to_owned(), sz_decimals: 5 }
    }

    /// Bids 99,990 / 99,980; asks 100,000 (0.5) / 100,010 (0.5) / 100,020 (1).
    fn book() -> Book {
        Book {
            bids: vec![Level { px: usd_e8(99_990), sz: 50_000_000 }, Level { px: usd_e8(99_980), sz: 100_000_000 }],
            asks: vec![
                Level { px: usd_e8(100_000), sz: 50_000_000 },
                Level { px: usd_e8(100_010), sz: 50_000_000 },
                Level { px: usd_e8(100_020), sz: 100_000_000 },
            ],
        }
    }

    fn order(is_buy: bool, tif: Tif, px: u64, sz: u64, reduce_only: bool) -> OrderRequest {
        OrderRequest { asset: 0, is_buy, reduce_only, tif, limit_px: px, sz, cloid: 7 }
    }

    fn szi(state: &PaperState) -> i64 {
        state.account(who()).and_then(|acct| acct.positions.get(&0)).map_or(0, |position| position.szi)
    }

    fn cash(state: &PaperState) -> i128 {
        state.account(who()).map_or(0, |acct| acct.cash)
    }

    #[test]
    fn market_buy_fills_in_full_across_levels() {
        let mut state = PaperState::default();
        let placed = state.place(who(), START, &order(true, Tif::FrontendMarket, usd_e8(105_000), 80_000_000, false), &btc(), &book());
        // 0.5 at 100,000 and 0.3 at 100,010: avg = (50,000 + 30,003) / 0.8 = 100,003.75.
        assert_eq!(placed, Placed::Filled { oid: 1, filled_sz: 80_000_000, avg_px: 10_000_375_000_000 });
        assert_eq!(szi(&state), 80_000_000);
        // Taker fee 4.5 bps of 80,003 USD = 36.00135 USD.
        let fees = state.account(who()).map_or(0, |acct| acct.fees);
        assert_eq!(fees, 360_013_500_000_000_000);
        assert_eq!(cash(&state), START * units::E16_PER_MICRO - fees);
    }

    #[test]
    fn ioc_fills_partially_up_to_its_limit() {
        let mut state = PaperState::default();
        let placed = state.place(who(), START, &order(true, Tif::Ioc, usd_e8(100_010), 200_000_000, false), &btc(), &book());
        assert_eq!(placed, Placed::Filled { oid: 1, filled_sz: 100_000_000, avg_px: 10_000_500_000_000 });
        assert_eq!(szi(&state), 100_000_000);
    }

    #[test]
    fn ioc_that_cannot_match_is_rejected() {
        let mut state = PaperState::default();
        let placed = state.place(who(), START, &order(true, Tif::Ioc, usd_e8(99_000), 100_000_000, false), &btc(), &book());
        assert!(matches!(placed, Placed::Rejected { .. }));
        assert_eq!(szi(&state), 0);
    }

    #[test]
    fn reduce_only_is_clamped_to_the_position() {
        let mut state = PaperState::default();
        state.place(who(), START, &order(true, Tif::FrontendMarket, usd_e8(105_000), 30_000_000, false), &btc(), &book());
        let placed = state.place(who(), START, &order(false, Tif::FrontendMarket, usd_e8(95_000), 100_000_000, true), &btc(), &book());
        assert_eq!(placed, Placed::Filled { oid: 2, filled_sz: 30_000_000, avg_px: usd_e8(99_990) });
        assert_eq!(szi(&state), 0);
        assert!(state.account(who()).is_some_and(|acct| acct.positions.is_empty()));
    }

    #[test]
    fn reduce_only_cannot_open_or_increase() {
        let mut state = PaperState::default();
        let flat = state.place(who(), START, &order(true, Tif::FrontendMarket, usd_e8(105_000), 10_000_000, true), &btc(), &book());
        assert!(matches!(flat, Placed::Rejected { .. }));
        state.place(who(), START, &order(true, Tif::FrontendMarket, usd_e8(105_000), 10_000_000, false), &btc(), &book());
        let more = state.place(who(), START, &order(true, Tif::FrontendMarket, usd_e8(105_000), 10_000_000, true), &btc(), &book());
        assert!(matches!(more, Placed::Rejected { .. }));
        assert_eq!(szi(&state), 10_000_000);
    }

    #[test]
    fn reduce_only_never_flips() {
        let mut state = PaperState::default();
        state.place(who(), START, &order(false, Tif::FrontendMarket, usd_e8(95_000), 20_000_000, false), &btc(), &book());
        assert_eq!(szi(&state), -20_000_000);
        state.place(who(), START, &order(true, Tif::FrontendMarket, usd_e8(105_000), 90_000_000, true), &btc(), &book());
        assert_eq!(szi(&state), 0);
    }

    #[test]
    fn plain_order_can_flip() {
        let mut state = PaperState::default();
        state.place(who(), START, &order(false, Tif::FrontendMarket, usd_e8(95_000), 20_000_000, false), &btc(), &book());
        state.place(who(), START, &order(true, Tif::FrontendMarket, usd_e8(105_000), 50_000_000, false), &btc(), &book());
        assert_eq!(szi(&state), 30_000_000);
        let position = state.account(who()).and_then(|acct| acct.positions.get(&0).copied()).unwrap_or_default();
        // The new long's basis is 0.3 at 100,000.
        assert_eq!(position.basis, 30_000_000 * i128::from(usd_e8(100_000)));
    }

    #[test]
    fn gtc_rests_and_fills_when_crossed_through() {
        let mut state = PaperState::default();
        let placed = state.place(who(), START, &order(true, Tif::Gtc, usd_e8(99_500), 40_000_000, false), &btc(), &book());
        assert_eq!(placed, Placed::Resting { oid: 1, filled_sz: 0, avg_px: 0 });
        // A book touching the price does not fill it.
        let touch = Book { bids: vec![], asks: vec![Level { px: usd_e8(99_500), sz: 100_000_000 }] };
        assert_eq!(state.match_resting(0, &touch), 0);
        // A book through it fills 0.25 of 0.4 at the order's price.
        let through = Book { bids: vec![], asks: vec![Level { px: usd_e8(99_400), sz: 25_000_000 }] };
        assert_eq!(state.match_resting(0, &through), 1);
        assert_eq!(state.order_state(who(), 1), OrderState::Open { filled_sz: 25_000_000, avg_px: usd_e8(99_500) });
        assert_eq!(state.match_resting(0, &through), 1);
        assert_eq!(state.order_state(who(), 1), OrderState::Filled { filled_sz: 40_000_000, avg_px: usd_e8(99_500) });
        // Maker fee 1.5 bps of 0.4 * 99,500 = 39,800 USD: 5.97 USD.
        let fees = state.account(who()).map_or(0, |acct| acct.fees);
        assert_eq!(fees, 59_700_000_000_000_000);
    }

    #[test]
    fn gtc_through_the_book_fills_what_crosses_and_rests_the_rest() {
        let mut state = PaperState::default();
        let placed = state.place(who(), START, &order(true, Tif::Gtc, usd_e8(100_000), 80_000_000, false), &btc(), &book());
        assert_eq!(placed, Placed::Resting { oid: 1, filled_sz: 50_000_000, avg_px: usd_e8(100_000) });
        assert_eq!(state.open_orders(who()), vec![(1, 0)]);
    }

    #[test]
    fn alo_that_would_cross_is_rejected() {
        let mut state = PaperState::default();
        let placed = state.place(who(), START, &order(true, Tif::Alo, usd_e8(100_000), 10_000_000, false), &btc(), &book());
        assert!(matches!(placed, Placed::Rejected { .. }));
        let rests = state.place(who(), START, &order(true, Tif::Alo, usd_e8(99_995), 10_000_000, false), &btc(), &book());
        assert_eq!(rests, Placed::Resting { oid: 1, filled_sz: 0, avg_px: 0 });
    }

    #[test]
    fn under_minimum_value_is_rejected() {
        let mut state = PaperState::default();
        // 0.00009 BTC at 100,000 = 9 USD.
        let placed = state.place(who(), START, &order(true, Tif::FrontendMarket, usd_e8(100_000), 9_000, false), &btc(), &book());
        assert!(matches!(placed, Placed::Rejected { .. }));
    }

    #[test]
    fn cancel_then_state() {
        let mut state = PaperState::default();
        state.place(who(), START, &order(true, Tif::Gtc, usd_e8(99_000), 10_000_000, false), &btc(), &book());
        assert_eq!(state.cancel(who(), 1), Cancelled::Done);
        assert!(matches!(state.order_state(who(), 1), OrderState::Cancelled { .. }));
        assert!(matches!(state.cancel(who(), 1), Cancelled::Refused(_)));
        assert_eq!(state.lookup(who(), 7).map(|(oid, _)| oid), Some(1));
        assert_eq!(state.lookup(who(), 8), None);
    }

    #[test]
    fn pnl_and_equity_long_and_short() {
        let mut state = PaperState::default();
        // Long 1 BTC: 0.5 at 100,000 and 0.5 at 100,010; avg 100,005.
        state.place(who(), START, &order(true, Tif::FrontendMarket, usd_e8(105_000), 100_000_000, false), &btc(), &book());
        let fee_open = state.account(who()).map_or(0, |acct| acct.fees);
        let mut marks = BTreeMap::new();
        marks.insert(0u32, usd_e8(101_005));
        let snap = state.snapshot(who(), START, &marks, 5).unwrap_or_default();
        // Equity = 100,000 + 1,000 open PnL - fee.
        let expected = START + 1_000_000_000 - fee_open / units::E16_PER_MICRO;
        assert_eq!(snap.equity, expected as i64);
        assert_eq!(snap.notional, 101_005_000_000);
        assert_eq!(snap.positions, 1);
        assert_eq!(snap.as_of_ms, 5);
        // Sell 0.5 at 99,990: realized (99,990 - 100,005) * 0.5 = -7.5 USD.
        let cash_before = cash(&state);
        state.place(who(), START, &order(false, Tif::FrontendMarket, usd_e8(95_000), 50_000_000, false), &btc(), &book());
        let fee_close = state.account(who()).map_or(0, |acct| acct.fees) - fee_open;
        assert_eq!(cash(&state) - cash_before, -75_000_000_000_000_000 - fee_close);
        // Short side: flip to -0.5, then the mark falls and the short gains.
        state.place(who(), START, &order(false, Tif::FrontendMarket, usd_e8(95_000), 100_000_000, false), &btc(), &book());
        assert_eq!(szi(&state), -50_000_000);
        let position = state.account(who()).and_then(|acct| acct.positions.get(&0).copied()).unwrap_or_default();
        assert!(check_account(state.account(who()).unwrap_or(&PaperAccount::default())).is_ok());
        marks.insert(0, usd_e8(90_000));
        let snap = state.snapshot(who(), START, &marks, 6).unwrap_or_default();
        let open = -50_000_000i128 * i128::from(usd_e8(90_000)) - position.basis;
        assert_eq!(i128::from(snap.equity), units::e16_to_micros_floor(cash(&state) + open));
        assert!(open > 0);
        assert_eq!(snap.notional, 45_000_000_000);
    }

    #[test]
    fn negative_equity_is_reported_negative() {
        let mut state = PaperState::default();
        // 1,000 USD account, long 1 BTC at about 100,000 (no margin check in paper).
        let small = 1_000 * 1_000_000;
        state.place(who(), small, &order(true, Tif::FrontendMarket, usd_e8(105_000), 100_000_000, false), &btc(), &book());
        let mut marks = BTreeMap::new();
        marks.insert(0u32, usd_e8(90_000));
        let snap = state.snapshot(who(), small, &marks, 1).unwrap_or_default();
        assert!(snap.equity < -8_000_000_000);
    }

    #[test]
    fn missing_mark_is_an_error() {
        let mut state = PaperState::default();
        state.place(who(), START, &order(true, Tif::FrontendMarket, usd_e8(105_000), 10_000_000, false), &btc(), &book());
        assert!(state.snapshot(who(), START, &BTreeMap::new(), 1).is_err());
    }

    #[test]
    fn state_round_trips_through_json() {
        let mut state = PaperState::default();
        state.place(who(), START, &order(true, Tif::Gtc, usd_e8(99_000), 10_000_000, false), &btc(), &book());
        state.place(who(), START, &order(true, Tif::FrontendMarket, usd_e8(105_000), 10_000_000, false), &btc(), &book());
        let text = serde_json::to_string(&state).unwrap_or_default();
        let back: PaperState = serde_json::from_str(&text).unwrap_or_default();
        assert_eq!(back, state);
    }

    #[test]
    fn mid_of_book() {
        assert_eq!(book().mid(), Some(usd_e8(99_995)));
        assert_eq!(Book::default().mid(), None);
    }
}
