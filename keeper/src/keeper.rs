//! The keeper's loops: accounts, intents and state.
//!
//! 1. Accounts: `PropFirm.allAccounts()`, each account's `coreAccount` and `status`.
//! 2. Intents: `orders(nextUnreported, nextNonce)` for each account not Closed, each executed on the
//!    venue once (kept in the state file) and reported with `reportResult`. Resting orders are
//!    reported 1, then polled until they end.
//! 3. State: every `--report-ms`, each account's snapshot goes to `ReportedState.report`; then
//!    `sync()` when the account is Pending or a floor is broken (simulated first, sent only if it
//!    changes the status), and `confirmClosed()` when Closing and flat.

use std::collections::HashMap;
use std::time::Duration;

use anyhow::Result;
use df_elysium_core::Address;
use df_hyperliquid_core::client::native::clock;
use df_hyperliquid_core::utils::sign::keccak256;

use crate::chain::{
    self, Chain, ChainOrder, Failure, KIND_CANCEL, KIND_CLOSE_ALL, KIND_ORDER, RESULT_CANCELLED, RESULT_DONE,
    RESULT_FILLED, RESULT_REJECTED, RESULT_RESTING, Sent, Status,
};
use crate::state_file::{IntentRecord, Stage, StateFile, ToReport};
use crate::units;
use crate::venue::{Cancelled, OrderRequest, OrderState, Placed, Tif, Venue};

/// Close-all orders are bounded this far from the mid: 5%.
pub const CLOSE_SLIPPAGE_BPS: u32 = 500;
/// While Closing and not flat, close again at most this often.
const RECLOSE_EVERY_MS: u64 = 10_000;
/// Notes sent on chain are cut to this many characters.
const NOTE_CHARS: usize = 120;

pub struct Config {
    pub firm: Address,
    pub state: Address,
    pub report_ms: u64,
    pub poll_ms: u64,
    pub once: bool,
    pub dry_run: bool,
}

/// One HyperCore day in milliseconds, as PropAccount counts days.
const DAY_MS: u64 = 86_400_000;

pub struct Keeper<V: Venue> {
    chain: Chain,
    venue: V,
    store: StateFile,
    config: Config,
    cores: HashMap<Address, Address>,
    last_report_ms: u64,
    last_as_of: HashMap<Address, u64>,
    last_reclose_ms: HashMap<Address, u64>,
}

/// The client order id for (account, nonce): the first 16 bytes of
/// `keccak256("prop-keeper" ++ account ++ nonce)`, never 0.
pub fn cloid_for(account: Address, nonce: u64) -> u128 {
    let mut data = b"prop-keeper".to_vec();
    data.extend_from_slice(account.bytes());
    data.extend_from_slice(&nonce.to_be_bytes());
    let hash = keccak256(&data);
    let mut high = [0u8; 16];
    high.copy_from_slice(&hash[..16]);
    u128::from_be_bytes(high).max(1)
}

/// What to report for an order the venue just answered.
pub fn report_of_placed(placed: &Placed) -> ToReport {
    match placed {
        Placed::Resting { oid, filled_sz, avg_px } => {
            ToReport { result: RESULT_RESTING, oid: *oid, filled_sz: *filled_sz, avg_px: *avg_px, note: String::new() }
        }
        Placed::Filled { oid, filled_sz, avg_px } => {
            ToReport { result: RESULT_FILLED, oid: *oid, filled_sz: *filled_sz, avg_px: *avg_px, note: String::new() }
        }
        Placed::Rejected { reason } => rejected(reason),
    }
}

/// What to report for an order's state on the venue. `None` while it is open and nothing changed.
pub fn report_of_state(oid: u64, state: &OrderState, resting_reported: bool) -> Option<ToReport> {
    match state {
        OrderState::Open { filled_sz, avg_px } => (!resting_reported).then(|| ToReport {
            result: RESULT_RESTING,
            oid,
            filled_sz: *filled_sz,
            avg_px: *avg_px,
            note: String::new(),
        }),
        OrderState::Filled { filled_sz, avg_px } => {
            Some(ToReport { result: RESULT_FILLED, oid, filled_sz: *filled_sz, avg_px: *avg_px, note: String::new() })
        }
        OrderState::Cancelled { filled_sz, avg_px, reason } => Some(ToReport {
            result: RESULT_CANCELLED,
            oid,
            filled_sz: *filled_sz,
            avg_px: *avg_px,
            note: cut(reason),
        }),
        OrderState::Rejected { reason } => Some(ToReport { oid, ..rejected(reason) }),
        OrderState::Unknown => Some(ToReport {
            result: RESULT_CANCELLED,
            oid,
            filled_sz: 0,
            avg_px: 0,
            note: "the venue does not know the order".to_owned(),
        }),
    }
}

fn rejected(reason: &str) -> ToReport {
    ToReport { result: RESULT_REJECTED, oid: 0, filled_sz: 0, avg_px: 0, note: cut(reason) }
}

fn done(note: &str) -> ToReport {
    ToReport { result: RESULT_DONE, oid: 0, filled_sz: 0, avg_px: 0, note: cut(note) }
}

fn cut(text: &str) -> String {
    text.chars().filter(char::is_ascii).take(NOTE_CHARS).collect()
}

fn kind_name(kind: u8) -> &'static str {
    match kind {
        KIND_ORDER => "Order",
        KIND_CANCEL => "Cancel",
        KIND_CLOSE_ALL => "CloseAll",
        _ => "None",
    }
}

pub fn describe(order: &ChainOrder) -> String {
    match order.kind {
        KIND_ORDER => format!(
            "Order asset {} {} sz {} px {} tif {} reduceOnly {} coreHeight {}",
            order.asset,
            if order.is_buy { "buy" } else { "sell" },
            units::e8_to_string(i128::from(order.sz)),
            units::e8_to_string(i128::from(order.limit_px)),
            order.tif,
            order.reduce_only,
            order.core_height
        ),
        KIND_CANCEL => format!("Cancel asset {} oid {}", order.asset, order.oid),
        KIND_CLOSE_ALL => format!("CloseAll coreHeight {}", order.core_height),
        other => format!("kind {other}"),
    }
}

fn lower(address: Address) -> String {
    address.to_hex().to_ascii_lowercase()
}

impl<V: Venue> Keeper<V> {
    pub fn new(chain: Chain, venue: V, store: StateFile, config: Config) -> Keeper<V> {
        Keeper {
            chain,
            venue,
            store,
            config,
            cores: HashMap::new(),
            last_report_ms: 0,
            last_as_of: HashMap::new(),
            last_reclose_ms: HashMap::new(),
        }
    }

    /// Writes the state file (not in a dry run).
    fn save(&mut self) -> Result<()> {
        if self.config.dry_run {
            return Ok(());
        }
        if let Some(paper) = self.venue.export() {
            self.store.paper = Some(paper);
        }
        self.store.save()
    }

    pub async fn run(&mut self) -> Result<()> {
        loop {
            let started = clock();
            if let Err(error) = self.pass().await {
                log!("[keeper] pass failed: {error:#}");
            }
            if self.config.once {
                return Ok(());
            }
            let wait = (started + self.config.poll_ms).saturating_sub(clock()).max(50);
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(wait)) => {}
                _ = tokio::signal::ctrl_c() => {
                    log!("[keeper] stopping");
                    self.save()?;
                    return Ok(());
                }
            }
        }
    }

    async fn pass(&mut self) -> Result<()> {
        if let Err(error) = self.venue.refresh().await {
            log!("[venue] refresh failed: {error:#}");
        }
        self.save()?;
        let accounts = self.accounts().await?;
        for (account, core, status) in &accounts {
            if *status == Status::Closed {
                continue;
            }
            if let Err(error) = self.intents(*account, *core).await {
                log!("[intent] {account}: {error:#}");
            }
            if let Err(error) = self.poll_open(*account, *core).await {
                log!("[poll] {account}: {error:#}");
            }
        }
        let now = clock();
        if self.config.once || now.saturating_sub(self.last_report_ms) >= self.config.report_ms {
            self.last_report_ms = now;
            for (account, core, status) in &accounts {
                if *status == Status::Closed {
                    continue;
                }
                if let Err(error) = self.state(*account, *core, *status).await {
                    log!("[state] {account}: {error:#}");
                }
            }
        }
        self.save()
    }

    /// Every account of the firm with its core account and status.
    async fn accounts(&mut self) -> Result<Vec<(Address, Address, Status)>> {
        let list = self.chain.all_accounts(self.config.firm).await?;
        let mut out = Vec::with_capacity(list.len());
        for account in list {
            let core = match self.cores.get(&account) {
                Some(core) => *core,
                None => {
                    let core = self.chain.core_account(account).await?;
                    log!("[accounts] {account} trades core account {core}");
                    self.cores.insert(account, core);
                    core
                }
            };
            let status = self.chain.status(account).await?;
            out.push((account, core, status));
        }
        Ok(out)
    }

    async fn intents(&mut self, account: Address, core: Address) -> Result<()> {
        let from = self.chain.next_unreported(account).await?;
        let to = self.chain.next_nonce(account).await?;
        if from >= to {
            return Ok(());
        }
        let orders = self.chain.orders(account, from, to).await?;
        for (nonce, order) in orders {
            if order.result != 0 {
                self.adopt_reported(account, core, nonce, &order)?;
                continue;
            }
            log!("[intent] {account} nonce {nonce}: {}", describe(&order));
            // Intents run in nonce order: a failure stops this account's pass so a later cancel
            // never runs before the order it cancels.
            self.execute(account, core, nonce, &order).await?;
        }
        Ok(())
    }

    /// A nonce the chain already has a result for: final ones are done; a resting one with no
    /// local record (a lost state file) is tracked from the chain so it is polled to its end.
    fn adopt_reported(&mut self, account: Address, core: Address, nonce: u64, order: &ChainOrder) -> Result<()> {
        match self.store.get(account, nonce).cloned() {
            Some(mut record) if record.reported != order.result && chain::is_final(order.result) => {
                record.reported = order.result;
                record.pending = None;
                self.store.put(record);
                self.save()?;
            }
            None if order.result == RESULT_RESTING && order.kind == KIND_ORDER => {
                log!("[intent] {account} nonce {nonce}: resting on chain with oid {}, tracking it", order.oid);
                self.store.put(IntentRecord {
                    account: lower(account),
                    core: lower(core),
                    nonce,
                    kind: order.kind,
                    asset: order.asset,
                    cloid: format!("{:#034x}", cloid_for(account, nonce)),
                    stage: Stage::Sent,
                    oid: order.oid,
                    pending: None,
                    reported: RESULT_RESTING,
                    reported_filled: order.filled_sz,
                });
                self.save()?;
            }
            _ => {}
        }
        Ok(())
    }

    fn record(&self, account: Address, core: Address, nonce: u64, order: &ChainOrder) -> IntentRecord {
        self.store.get(account, nonce).cloned().unwrap_or_else(|| IntentRecord {
            account: lower(account),
            core: lower(core),
            nonce,
            kind: order.kind,
            asset: order.asset,
            cloid: format!("{:#034x}", cloid_for(account, nonce)),
            stage: Stage::Sending,
            oid: 0,
            pending: None,
            reported: 0,
            reported_filled: 0,
        })
    }

    /// Stores `report` as the next result for the record and sends it.
    async fn settle(&mut self, mut record: IntentRecord, report: ToReport, account: Address) -> Result<()> {
        record.stage = Stage::Sent;
        if report.oid != 0 {
            record.oid = report.oid;
        }
        log!(
            "[result] {account} nonce {}: result {} oid {} filled {} avg {} {}",
            record.nonce,
            report.result,
            report.oid,
            units::e8_to_string(i128::from(report.filled_sz)),
            units::e8_to_string(i128::from(report.avg_px)),
            report.note
        );
        let nonce = record.nonce;
        record.pending = Some(report);
        self.store.put(record);
        self.save()?;
        self.report_pending(account, nonce).await
    }

    async fn execute(&mut self, account: Address, core: Address, nonce: u64, order: &ChainOrder) -> Result<()> {
        let record = self.record(account, core, nonce, order);
        if record.pending.is_some() {
            return self.report_pending(account, nonce).await;
        }
        if record.stage == Stage::Sent && record.reported != 0 {
            return Ok(());
        }
        if self.config.dry_run {
            log!("[intent] dry run: would execute nonce {nonce} on the {} venue", self.venue.name());
            return Ok(());
        }
        if !self.venue.can_trade(core).await? {
            return self.settle(record, rejected("the keeper cannot trade this core account"), account).await;
        }
        match order.kind {
            KIND_ORDER => {
                let Some(tif) = Tif::from_code(order.tif) else {
                    return self.settle(record, rejected("bad tif"), account).await;
                };
                let cloid = cloid_for(account, nonce);
                let request = OrderRequest {
                    asset: order.asset,
                    is_buy: order.is_buy,
                    reduce_only: order.reduce_only,
                    tif,
                    limit_px: order.limit_px,
                    sz: order.sz,
                    cloid,
                };
                // Already on the venue (sent before a restart)? Then report what it became.
                if let Some((oid, state)) = self.venue.lookup(core, order.asset, cloid).await? {
                    log!("[intent] {account} nonce {nonce}: found on the venue as oid {oid}: {state:?}");
                    let report = report_of_state(oid, &state, false)
                        .unwrap_or(ToReport { result: RESULT_RESTING, oid, filled_sz: 0, avg_px: 0, note: String::new() });
                    return self.settle(record, report, account).await;
                }
                let mut sending = record.clone();
                sending.stage = Stage::Sending;
                self.store.put(sending);
                self.save()?;
                let placed = self.venue.place(core, &request).await?;
                self.settle(record, report_of_placed(&placed), account).await
            }
            KIND_CANCEL => {
                let mut sending = record.clone();
                sending.stage = Stage::Sending;
                self.store.put(sending);
                self.save()?;
                let report = match self.venue.cancel(core, order.asset, order.oid).await? {
                    Cancelled::Done => done("cancelled"),
                    Cancelled::Refused(reason) => {
                        match self.venue.order_state(core, order.asset, order.oid).await? {
                            OrderState::Cancelled { .. } => done("already cancelled"),
                            _ => rejected(&reason),
                        }
                    }
                };
                self.settle(record, report, account).await
            }
            KIND_CLOSE_ALL => {
                let mut sending = record.clone();
                sending.stage = Stage::Sending;
                self.store.put(sending);
                self.save()?;
                let report = self.venue.close_all(core, CLOSE_SLIPPAGE_BPS).await?;
                log!("[closeall] {account}: {}", report.note());
                self.last_reclose_ms.insert(account, clock());
                self.settle(record, done(&report.note()), account).await
            }
            other => {
                log!("[intent] {account} nonce {nonce}: kind {other} ({}) skipped", kind_name(other));
                Ok(())
            }
        }
    }

    /// Sends the record's pending result with `reportResult`.
    async fn report_pending(&mut self, account: Address, nonce: u64) -> Result<()> {
        let Some(mut record) = self.store.get(account, nonce).cloned() else { return Ok(()) };
        let Some(report) = record.pending.clone() else { return Ok(()) };
        let data = Chain::report_result_calldata(nonce, report.result, report.oid, report.filled_sz, report.avg_px, &report.note)?;
        let label = format!("reportResult {account} nonce {nonce} result {}", report.result);
        match self.chain.send(account, data, &label).await {
            Ok(Sent::Ok(_)) => {
                record.reported = report.result;
                record.reported_filled = report.filled_sz;
                record.pending = None;
                self.store.put(record);
                self.save()?;
            }
            Ok(Sent::DryRun) => {}
            Ok(Sent::Reverted(hash)) => log!("[result] {label}: reverted in {hash}, will retry"),
            Err(failure) if failure.is_revert_named("AlreadyReported") => {
                let on_chain = self.chain.orders(account, nonce, nonce + 1).await?;
                let result = on_chain.first().map_or(report.result, |(_, order)| order.result);
                log!("[result] {label}: already reported on chain as {result}");
                record.reported = result;
                record.pending = None;
                self.store.put(record);
                self.save()?;
            }
            Err(failure) => log!("[result] {label}: {failure}, will retry"),
        }
        Ok(())
    }

    /// Records that still need work: unreported results, and resting orders polled on the venue.
    async fn poll_open(&mut self, account: Address, core: Address) -> Result<()> {
        for record in self.store.open_records(account) {
            if record.pending.is_some() {
                // Results for nonces at or past nextUnreported are sent by the intents loop.
                if record.reported == RESULT_RESTING {
                    self.report_pending(account, record.nonce).await?;
                }
                continue;
            }
            if record.kind != KIND_ORDER || record.reported != RESULT_RESTING || record.oid == 0 {
                continue;
            }
            let state = self.venue.order_state(core, record.asset, record.oid).await?;
            if let Some(report) = report_of_state(record.oid, &state, true) {
                if self.config.dry_run {
                    log!("[poll] dry run: nonce {} would report {}", record.nonce, report.result);
                    continue;
                }
                self.settle(record, report, account).await?;
            }
        }
        Ok(())
    }

    /// Reports the account's snapshot, then syncs or confirms closing as needed.
    async fn state(&mut self, account: Address, core: Address, status: Status) -> Result<()> {
        let snap = self.venue.snapshot(core).await?;
        log!(
            "[state] {account} ({status:?}) core {core}: equity {} notional {} positions {} asOf {}",
            micros_text(i128::from(snap.equity)),
            micros_text(i128::from(snap.notional)),
            snap.positions,
            snap.as_of_ms
        );
        if !self.last_as_of.contains_key(&core) {
            // After a restart: start from what ReportedState holds, which refuses older reports.
            let held = self.chain.snapshot(self.config.state, core).await?;
            self.last_as_of.insert(core, held.as_of_ms);
        }
        let last = self.last_as_of.get(&core).copied().unwrap_or(0);
        if snap.as_of_ms <= last {
            log!("[state] {core}: asOf {} is not newer than the last report ({last}), not reported", snap.as_of_ms);
        } else {
            let data = Chain::report_calldata(core, snap.equity, snap.notional, snap.positions, snap.as_of_ms)?;
            match self.chain.send(self.config.state, data, &format!("report {core}")).await {
                Ok(Sent::Ok(_) | Sent::DryRun) => {
                    self.last_as_of.insert(core, snap.as_of_ms);
                }
                Ok(Sent::Reverted(hash)) => log!("[state] report {core} reverted in {hash}"),
                Err(failure) => log!("[state] report {core}: {failure}"),
            }
        }
        match status {
            Status::Pending => self.maybe_sync(account, status).await,
            Status::Active => {
                let floor = self.chain.floor(account).await?;
                let daily = self.chain.daily_floor(account).await?;
                if snap.equity <= floor || snap.equity <= daily {
                    log!(
                        "[state] {account}: equity {} at or under floor {} or daily floor {}",
                        micros_text(i128::from(snap.equity)),
                        micros_text(i128::from(floor)),
                        micros_text(i128::from(daily))
                    );
                    return self.maybe_sync(account, status).await;
                }
                // A new HyperCore day or a reached profit target: sync() records them without a
                // status change, so it is sent when the simulation succeeds.
                let target = self.chain.target(account).await?;
                let reached = target != 0 && snap.equity >= target && !self.chain.passed(account).await?;
                let new_day = snap.as_of_ms / DAY_MS > self.chain.day(account).await?;
                if reached || new_day {
                    log!("[state] {account}: target reached {reached}, new day {new_day}, sending sync()");
                    return self.force_sync(account).await;
                }
                Ok(())
            }
            Status::Closing => self.closing(account, core, snap.positions, snap.notional).await,
            Status::Closed | Status::Other(_) => Ok(()),
        }
    }

    /// Simulates `sync()` and sends it when the simulation succeeds, whatever the status after.
    async fn force_sync(&mut self, account: Address) -> Result<()> {
        if let Err(failure) = self.chain.simulate_sync(account).await {
            log!("[sync] {account}: simulation failed: {failure}");
            return Ok(());
        }
        match self.chain.send(account, Chain::sync_calldata()?, &format!("sync {account}")).await {
            Ok(_) => {}
            Err(failure) => log!("[sync] {account}: {failure}"),
        }
        Ok(())
    }

    /// Simulates `sync()` and sends it only when it would change the status.
    async fn maybe_sync(&mut self, account: Address, status: Status) -> Result<()> {
        match self.chain.simulate_sync(account).await {
            Ok(after) if after != status => {
                log!("[sync] {account}: {status:?} would become {after:?}, sending sync()");
                match self.chain.send(account, Chain::sync_calldata()?, &format!("sync {account}")).await {
                    Ok(_) => Ok(()),
                    Err(failure) => {
                        log!("[sync] {account}: {failure}");
                        Ok(())
                    }
                }
            }
            Ok(after) => {
                let fresh = self.chain.freshness(account).await.map(|f| {
                    format!(
                        "fresh {} coreState {} halted {} coreAge {} ms stateAge {} ms",
                        f.fresh, f.core_state, f.halted, f.core_age_ms, f.state_age_ms
                    )
                });
                log!("[sync] {account}: would stay {after:?}, not sent ({})", fresh.unwrap_or_else(|e| e.to_string()));
                Ok(())
            }
            Err(failure) => {
                log!("[sync] {account}: simulation failed: {failure}");
                Ok(())
            }
        }
    }

    async fn closing(&mut self, account: Address, core: Address, positions: u32, notional: u64) -> Result<()> {
        if positions == 0 && notional == 0 {
            log!("[closing] {account}: flat on the venue, confirming closed");
            match self.chain.send(account, Chain::confirm_closed_calldata()?, &format!("confirmClosed {account}")).await {
                Ok(_) => {}
                Err(Failure::Reverted(why)) => log!("[closing] {account}: confirmClosed would revert: {why}; will retry"),
                Err(failure) => log!("[closing] {account}: {failure}"),
            }
            return Ok(());
        }
        let busy = self.store.open_records(account).iter().any(|record| record.kind == KIND_CLOSE_ALL);
        let last = self.last_reclose_ms.get(&account).copied().unwrap_or(0);
        if busy || clock().saturating_sub(last) < RECLOSE_EVERY_MS {
            return Ok(());
        }
        let open = self.venue.open_order_count(core).await?;
        if self.config.dry_run {
            log!("[closing] dry run: {account} has {positions} positions and {open} open orders; would close them");
            return Ok(());
        }
        log!("[closing] {account}: {positions} positions and {open} open orders left while Closing, closing again");
        self.last_reclose_ms.insert(account, clock());
        let report = self.venue.close_all(core, CLOSE_SLIPPAGE_BPS).await?;
        log!("[closing] {account}: {}", report.note());
        self.save()
    }
}

/// Micro-USD as a USD decimal string.
pub fn micros_text(value: i128) -> String {
    df_hyperliquid_core::utils::Dec::new(value, units::MICRO_PLACES).map_or_else(|| value.to_string(), |dec| dec.to_wire())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cloids_are_stable_and_distinct() {
        let a: Address = "0x00000000000000000000000000000000000000a1".parse().unwrap_or_default();
        let b: Address = "0x00000000000000000000000000000000000000b2".parse().unwrap_or_default();
        assert_eq!(cloid_for(a, 1), cloid_for(a, 1));
        assert_ne!(cloid_for(a, 1), cloid_for(a, 2));
        assert_ne!(cloid_for(a, 1), cloid_for(b, 1));
        assert_ne!(cloid_for(a, 1), 0);
        assert_eq!(crate::state_file::intent_key(a, 3), "0x00000000000000000000000000000000000000a1:3");
    }

    #[test]
    fn results_from_venue_answers() {
        let resting = report_of_placed(&Placed::Resting { oid: 5, filled_sz: 0, avg_px: 0 });
        assert_eq!((resting.result, resting.oid), (RESULT_RESTING, 5));
        let filled = report_of_placed(&Placed::Filled { oid: 6, filled_sz: 10, avg_px: 20 });
        assert_eq!((filled.result, filled.filled_sz, filled.avg_px), (RESULT_FILLED, 10, 20));
        let refused = report_of_placed(&Placed::Rejected { reason: "Order must have minimum value of $10.".to_owned() });
        assert_eq!(refused.result, RESULT_REJECTED);
        assert_eq!(refused.note, "Order must have minimum value of $10.");
        assert_eq!(report_of_state(5, &OrderState::Open { filled_sz: 0, avg_px: 0 }, true), None);
        let cancelled =
            report_of_state(5, &OrderState::Cancelled { filled_sz: 3, avg_px: 4, reason: "canceled".to_owned() }, true);
        assert_eq!(cancelled.map(|report| (report.result, report.filled_sz)), Some((RESULT_CANCELLED, 3)));
    }

    #[test]
    fn notes_are_ascii_and_short() {
        let long = "x".repeat(500);
        assert_eq!(cut(&long).len(), NOTE_CHARS);
        assert_eq!(cut("caf\u{e9} ok"), "caf ok");
    }

    #[test]
    fn micros_as_text() {
        assert_eq!(micros_text(100_000_000_000), "100000");
        assert_eq!(micros_text(-1_500_000), "-1.5");
    }

    #[test]
    fn describes_orders() {
        let order = ChainOrder { kind: KIND_ORDER, asset: 0, is_buy: true, tif: 4, limit_px: 150_000_000, sz: 1, ..ChainOrder::default() };
        assert!(describe(&order).contains("px 1.5"));
    }
}
