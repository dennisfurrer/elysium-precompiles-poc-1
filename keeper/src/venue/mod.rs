//! Where intents are carried out: the paper venue (simulated accounts against live books) or the
//! real HyperCore account, signed as an agent.

pub mod hypercore;
pub mod paper;

use anyhow::Result;
use df_elysium_core::Address;
use serde::{Deserialize, Serialize};

/// Time in force, as `IPropAccount.Order.tif` numbers it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Tif {
    Alo,
    Gtc,
    Ioc,
    FrontendMarket,
}

impl Tif {
    /// 1 Alo, 2 Gtc, 3 Ioc, 4 FrontendMarket.
    pub fn from_code(code: u8) -> Option<Tif> {
        match code {
            1 => Some(Tif::Alo),
            2 => Some(Tif::Gtc),
            3 => Some(Tif::Ioc),
            4 => Some(Tif::FrontendMarket),
            _ => None,
        }
    }
}

/// An order to place, in Elysium's units (prices and sizes times 1e8).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OrderRequest {
    pub asset: u32,
    pub is_buy: bool,
    pub reduce_only: bool,
    pub tif: Tif,
    pub limit_px: u64,
    pub sz: u64,
    /// The client order id the keeper derives from (account, nonce), so a restart can find it.
    pub cloid: u128,
}

/// What the venue said when the order was placed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Placed {
    /// On the book; `filled_sz` may be above zero when part crossed first.
    Resting { oid: u64, filled_sz: u64, avg_px: u64 },
    /// Filled in full, or as much as crossed for Ioc and FrontendMarket.
    Filled { oid: u64, filled_sz: u64, avg_px: u64 },
    /// Refused, in the venue's words.
    Rejected { reason: String },
}

/// Where a placed order stands now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum OrderState {
    Open { filled_sz: u64, avg_px: u64 },
    Filled { filled_sz: u64, avg_px: u64 },
    Cancelled { filled_sz: u64, avg_px: u64, reason: String },
    Rejected { reason: String },
    /// The venue does not know the order.
    Unknown,
}

/// What a cancel ended in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Cancelled {
    Done,
    Refused(String),
}

/// What a close-all did.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CloseAllReport {
    pub cancelled: u32,
    pub close_orders: u32,
    pub errors: Vec<String>,
    /// Positions still open after the close orders.
    pub positions_left: u32,
}

impl CloseAllReport {
    pub fn note(&self) -> String {
        let mut note =
            format!("cancelled {} orders, sent {} close orders, {} positions left", self.cancelled, self.close_orders, self.positions_left);
        if !self.errors.is_empty() {
            note.push_str("; errors: ");
            note.push_str(&self.errors.join("; "));
        }
        note.chars().take(240).collect()
    }
}

/// An account's state as `ReportedState.report` takes it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct AccountSnapshot {
    /// Collateral plus unrealized PnL, micro-USD. Can be negative.
    pub equity: i64,
    /// Sum of |size| * mark, micro-USD.
    pub notional: u64,
    pub positions: u32,
    /// HyperCore time the account was read at, unix ms.
    pub as_of_ms: u64,
}

/// A venue the keeper can trade on. `account` is the HyperCore account an intent is for.
#[allow(async_fn_in_trait)]
pub trait Venue {
    fn name(&self) -> &'static str;

    /// Called once per keeper pass before anything else: refresh prices, fill resting orders.
    async fn refresh(&mut self) -> Result<()>;

    /// Whether this venue can act for `account` (hypercore: the agent is approved by it).
    async fn can_trade(&mut self, account: Address) -> Result<bool>;

    async fn place(&mut self, account: Address, order: &OrderRequest) -> Result<Placed>;

    /// An order placed before a restart, by its client order id. `None` when the venue never took
    /// it, so it is safe to place.
    async fn lookup(&mut self, account: Address, asset: u32, cloid: u128) -> Result<Option<(u64, OrderState)>>;

    async fn order_state(&mut self, account: Address, asset: u32, oid: u64) -> Result<OrderState>;

    async fn cancel(&mut self, account: Address, asset: u32, oid: u64) -> Result<Cancelled>;

    /// Cancels every open order, then closes every position with reduce-only FrontendMarket
    /// orders bounded `slippage_bps` from the mid.
    async fn close_all(&mut self, account: Address, slippage_bps: u32) -> Result<CloseAllReport>;

    async fn snapshot(&mut self, account: Address) -> Result<AccountSnapshot>;

    /// Number of open orders on the account.
    async fn open_order_count(&mut self, account: Address) -> Result<u32>;

    /// The paper venue's accounts, to keep in the state file; `None` for a real venue.
    fn export(&self) -> Option<paper::PaperState> {
        None
    }
}
