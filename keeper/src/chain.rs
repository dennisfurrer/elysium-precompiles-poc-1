//! Typed calls to PropFirm, PropAccount and ReportedState on Elysium, from the interfaces in
//! `contracts/src/interfaces/`. Calldata is encoded and answers decoded with df-hyperliquid-core's
//! ABI module (it handles `int64`, tuples and `string`); calls go through df-elysium-core's client.

use std::sync::LazyLock;
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use df_elysium_core::account::LocalKey;
use df_elysium_core::client::native::Native;
use df_elysium_core::client::rpc::{BlockTag, CallRequest, RpcError};
use df_elysium_core::client::{Call, Client, with_headroom};
use df_elysium_core::gas;
use df_elysium_core::{Address, B256, Network, U256};
use df_hyperliquid_core::client::evm::abi::{Function, Token};
use df_hyperliquid_core::utils::sign::keccak256;

/// `IPropAccount.Status`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Pending,
    Active,
    Closing,
    Closed,
    Other(u8),
}

impl Status {
    pub fn from_code(code: u8) -> Status {
        match code {
            0 => Status::Pending,
            1 => Status::Active,
            2 => Status::Closing,
            3 => Status::Closed,
            other => Status::Other(other),
        }
    }
}

/// `IPropAccount.Kind`.
pub const KIND_ORDER: u8 = 1;
pub const KIND_CANCEL: u8 = 2;
pub const KIND_CLOSE_ALL: u8 = 3;

/// Results the keeper reports.
pub const RESULT_RESTING: u8 = 1;
pub const RESULT_FILLED: u8 = 2;
pub const RESULT_REJECTED: u8 = 3;
pub const RESULT_CANCELLED: u8 = 4;
pub const RESULT_DONE: u8 = 5;

/// Whether a result is final (nothing more is reported for the nonce).
pub fn is_final(result: u8) -> bool {
    matches!(result, RESULT_FILLED | RESULT_REJECTED | RESULT_CANCELLED | RESULT_DONE)
}

/// `IPropAccount.Order`, field for field.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ChainOrder {
    pub kind: u8,
    pub asset: u32,
    pub is_buy: bool,
    pub reduce_only: bool,
    pub tif: u8,
    pub result: u8,
    pub limit_px: u64,
    pub sz: u64,
    pub oid: u64,
    pub filled_sz: u64,
    pub avg_px: u64,
    pub core_height: u64,
    pub elysium_block: u64,
}

/// `IAccountState.Snapshot`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ChainSnapshot {
    pub equity: i64,
    pub notional: u64,
    pub positions: u32,
    pub as_of_ms: u64,
    pub core_height: u64,
    pub core_time_ms: u64,
    pub elysium_block: u64,
}

/// What `freshness()` answers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Freshness {
    pub fresh: bool,
    pub core_state: u64,
    pub halted: u64,
    pub core_age_ms: u64,
    pub state_age_ms: u64,
    pub snap: ChainSnapshot,
}

const ORDER_TUPLE: &str = "(uint8,uint32,bool,bool,uint8,uint8,uint64,uint64,uint64,uint64,uint64,uint64,uint64)";
const SNAPSHOT_TUPLE: &str = "(int64,uint64,uint32,uint64,uint64,uint64,uint64)";

fn function(text: &str) -> Function {
    match Function::parse(text) {
        Ok(function) => function,
        // The signatures below are constants checked by the tests; a parse failure is a bug here.
        Err(error) => unreachable_signature(text, &error.to_string()),
    }
}

#[allow(clippy::panic)]
fn unreachable_signature(text: &str, error: &str) -> ! {
    panic!("bad ABI signature {text}: {error}")
}

pub static ALL_ACCOUNTS: LazyLock<Function> =
    LazyLock::new(|| function("function allAccounts() returns (address[])"));
pub static CORE_ACCOUNT: LazyLock<Function> = LazyLock::new(|| function("function coreAccount() returns (address)"));
pub static STATUS: LazyLock<Function> = LazyLock::new(|| function("function status() returns (uint8)"));
pub static NEXT_UNREPORTED: LazyLock<Function> =
    LazyLock::new(|| function("function nextUnreported() returns (uint64)"));
pub static NEXT_NONCE: LazyLock<Function> = LazyLock::new(|| function("function nextNonce() returns (uint64)"));
pub static ORDERS: LazyLock<Function> =
    LazyLock::new(|| function(&format!("function orders(uint64 from, uint64 to) returns ({ORDER_TUPLE}[])")));
pub static FLOOR: LazyLock<Function> = LazyLock::new(|| function("function floor() returns (int64)"));
pub static DAILY_FLOOR: LazyLock<Function> = LazyLock::new(|| function("function dailyFloor() returns (int64)"));
pub static TARGET: LazyLock<Function> = LazyLock::new(|| function("function target() returns (int64)"));
pub static PASSED: LazyLock<Function> = LazyLock::new(|| function("function passed() returns (bool)"));
pub static DAY: LazyLock<Function> = LazyLock::new(|| function("function day() returns (uint64)"));
pub static FRESHNESS: LazyLock<Function> = LazyLock::new(|| {
    function(&format!("function freshness() returns (bool, uint256, uint256, uint256, uint256, {SNAPSHOT_TUPLE})"))
});
pub static SNAPSHOT: LazyLock<Function> =
    LazyLock::new(|| function(&format!("function snapshot(address coreAccount) returns ({SNAPSHOT_TUPLE})")));
pub static SYNC: LazyLock<Function> = LazyLock::new(|| function("function sync() returns (uint8)"));
pub static CONFIRM_CLOSED: LazyLock<Function> = LazyLock::new(|| function("function confirmClosed()"));
pub static REPORT_RESULT: LazyLock<Function> = LazyLock::new(|| {
    function(
        "function reportResult(uint64 nonce, uint8 result, uint64 oid, uint64 filledSz, uint64 avgPx, string note)",
    )
});
pub static REPORT: LazyLock<Function> = LazyLock::new(|| {
    function("function report(address coreAccount, int64 equity, uint64 notional, uint32 positions, uint64 asOfMs)")
});

/// Custom errors in the interfaces, for readable logs.
const ERRORS: &[&str] = &[
    "NotTrader()",
    "NotKeeper()",
    "NotFirm()",
    "WrongStatus(uint8)",
    "AssetNotAllowed(uint32)",
    "BadTif(uint8)",
    "BadOrder()",
    "NotFresh(uint256,uint256,uint256,uint256)",
    "Breached(int64,int64)",
    "OrderTooLarge(uint256,uint256)",
    "LeverageTooHigh(uint256,int64)",
    "UnknownNonce(uint64)",
    "AlreadyReported(uint64)",
    "BadResult(uint8)",
    "NotFlat(uint64,uint32)",
    "NothingOwed()",
    "NotPassed()",
    "NotReporter()",
    "NotOwner()",
    "FromTheFuture(uint64,uint256)",
    "Older(uint64,uint64)",
    "CoreAccountTaken(address,address)",
];

/// The name and arguments of a revert, as far as they can be read.
pub fn describe_revert(data: &[u8]) -> String {
    let Some(selector) = data.get(..4) else {
        return "reverted with no data".to_owned();
    };
    let args = data.get(4..).unwrap_or_default();
    for signature in ERRORS {
        let hash = keccak256(signature.as_bytes());
        if hash.get(..4) == Some(selector) {
            let words: Vec<String> = args.chunks(32).map(word_text).collect();
            let name = signature.split('(').next().unwrap_or(signature);
            return format!("{name}({})", words.join(", "));
        }
    }
    match df_elysium_core::client::rpc::read_revert(data) {
        df_hyperliquid_core::client::evm::rpc::Revert::Message(text) => format!("Error({text})"),
        df_hyperliquid_core::client::evm::rpc::Revert::Panic(code) => format!("Panic({code})"),
        _ => format!("custom error 0x{}", hex(data)),
    }
}

/// A 32-byte word as a decimal number when it fits u128, else hex. Negative int64 words show as
/// two's complement u128 values; good enough for logs.
fn word_text(word: &[u8]) -> String {
    if word.len() == 32 && word.get(..16).is_some_and(|high| high.iter().all(|byte| *byte == 0)) {
        let mut low = [0u8; 16];
        low.copy_from_slice(&word[16..]);
        return u128::from_be_bytes(low).to_string();
    }
    if word.len() == 32 && word.get(..24).is_some_and(|high| high.iter().all(|byte| *byte == 0xff)) {
        let mut low = [0u8; 8];
        low.copy_from_slice(&word[24..]);
        return i64::from_be_bytes(low).to_string();
    }
    format!("0x{}", hex(word))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The revert data in an RPC error, if the node sent any.
pub fn revert_data(error: &RpcError) -> Option<Vec<u8>> {
    let RpcError::Node { error, .. } = error else { return None };
    let data = error.data.as_deref()?;
    let text = data.strip_prefix("0x").unwrap_or(data);
    decode_hex(text)
}

fn decode_hex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) {
        return None;
    }
    (0..text.len()).step_by(2).map(|at| u8::from_str_radix(text.get(at..at + 2)?, 16).ok()).collect()
}

/// Why a call or send did not go through.
#[derive(Debug)]
pub enum Failure {
    /// The contract reverted: the error's name and arguments.
    Reverted(String),
    /// Anything else: the node, the wire, a timeout.
    Other(anyhow::Error),
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Failure::Reverted(why) => write!(f, "reverted: {why}"),
            Failure::Other(error) => write!(f, "{error:#}"),
        }
    }
}

impl Failure {
    fn of(error: RpcError) -> Failure {
        match revert_data(&error) {
            Some(data) => Failure::Reverted(describe_revert(&data)),
            None => Failure::Other(anyhow!(error)),
        }
    }

    pub fn is_revert_named(&self, name: &str) -> bool {
        matches!(self, Failure::Reverted(why) if why.starts_with(name))
    }
}

/// What a send ended in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sent {
    /// Mined and succeeded.
    Ok(B256),
    /// Mined and reverted.
    Reverted(B256),
    /// Not sent: a dry run.
    DryRun,
}

/// Elysium, read and (with a key) written.
pub struct Chain {
    network: Network,
    reader: Client<Native>,
    sender: Option<Client<Native, LocalKey>>,
    /// Without a key: the address calls are simulated from (a dry run as the keeper).
    simulate_from: Option<Address>,
    dry_run: bool,
}

impl Chain {
    pub fn new(rpc: &str, network: Network, key: Option<LocalKey>, simulate_from: Option<Address>, dry_run: bool) -> Chain {
        let reader = Client::at(Native::new(), rpc.to_owned(), network, ());
        let sender = key.map(|key| Client::at(Native::new(), rpc.to_owned(), network, key));
        Chain { network, reader, sender, simulate_from, dry_run }
    }

    pub fn network(&self) -> Network {
        self.network
    }

    /// The keeper's address, when it has a key.
    pub fn address(&self) -> Option<Address> {
        self.sender.as_ref().map(Client::address)
    }

    /// `eth_call` from the keeper (its key, else `simulate_from`) at the latest block.
    pub async fn call_raw(&self, to: Address, data: Vec<u8>) -> std::result::Result<Vec<u8>, Failure> {
        let from = self.address().or(self.simulate_from);
        let request = CallRequest { from, to: Some(to), data, ..CallRequest::default() };
        self.reader.rpc().call(&request, BlockTag::Latest).await.map_err(Failure::of)
    }

    async fn call(&self, to: Address, function: &Function, args: &[Token]) -> Result<Vec<Token>> {
        let data = function.encode(args).with_context(|| format!("encoding {}", function.name))?;
        let answer = self.call_raw(to, data).await.map_err(|failure| anyhow!("{} at {to}: {failure}", function.name))?;
        function.decode_output(&answer).with_context(|| format!("decoding {} from {to}", function.name))
    }

    pub async fn all_accounts(&self, firm: Address) -> Result<Vec<Address>> {
        let tokens = self.call(firm, &ALL_ACCOUNTS, &[]).await?;
        let items = tokens.first().and_then(Token::as_items).ok_or_else(|| anyhow!("allAccounts: not a list"))?;
        items.iter().map(|item| item.as_address().ok_or_else(|| anyhow!("allAccounts: not an address"))).collect()
    }

    pub async fn core_account(&self, account: Address) -> Result<Address> {
        let tokens = self.call(account, &CORE_ACCOUNT, &[]).await?;
        tokens.first().and_then(Token::as_address).ok_or_else(|| anyhow!("coreAccount: not an address"))
    }

    pub async fn status(&self, account: Address) -> Result<Status> {
        let tokens = self.call(account, &STATUS, &[]).await?;
        let code = tokens.first().and_then(Token::as_u8).ok_or_else(|| anyhow!("status: not a uint8"))?;
        Ok(Status::from_code(code))
    }

    pub async fn next_unreported(&self, account: Address) -> Result<u64> {
        let tokens = self.call(account, &NEXT_UNREPORTED, &[]).await?;
        tokens.first().and_then(Token::as_u64).ok_or_else(|| anyhow!("nextUnreported: not a uint64"))
    }

    pub async fn next_nonce(&self, account: Address) -> Result<u64> {
        let tokens = self.call(account, &NEXT_NONCE, &[]).await?;
        tokens.first().and_then(Token::as_u64).ok_or_else(|| anyhow!("nextNonce: not a uint64"))
    }

    /// Orders `[from, to)`, each with its nonce.
    pub async fn orders(&self, account: Address, from: u64, to: u64) -> Result<Vec<(u64, ChainOrder)>> {
        if from >= to {
            return Ok(Vec::new());
        }
        let data = ORDERS.encode(&[Token::uint(from), Token::uint(to)])?;
        let answer = self.call_raw(account, data).await.map_err(|failure| anyhow!("orders at {account}: {failure}"))?;
        let orders = decode_orders(&answer)?;
        Ok((from..).zip(orders).collect())
    }

    pub async fn floor(&self, account: Address) -> Result<i64> {
        let tokens = self.call(account, &FLOOR, &[]).await?;
        tokens.first().and_then(Token::as_i64).ok_or_else(|| anyhow!("floor: not an int64"))
    }

    pub async fn daily_floor(&self, account: Address) -> Result<i64> {
        let tokens = self.call(account, &DAILY_FLOOR, &[]).await?;
        tokens.first().and_then(Token::as_i64).ok_or_else(|| anyhow!("dailyFloor: not an int64"))
    }

    pub async fn target(&self, account: Address) -> Result<i64> {
        let tokens = self.call(account, &TARGET, &[]).await?;
        tokens.first().and_then(Token::as_i64).ok_or_else(|| anyhow!("target: not an int64"))
    }

    pub async fn passed(&self, account: Address) -> Result<bool> {
        let tokens = self.call(account, &PASSED, &[]).await?;
        tokens.first().and_then(Token::as_bool).ok_or_else(|| anyhow!("passed: not a bool"))
    }

    pub async fn day(&self, account: Address) -> Result<u64> {
        let tokens = self.call(account, &DAY, &[]).await?;
        tokens.first().and_then(Token::as_u64).ok_or_else(|| anyhow!("day: not a uint64"))
    }

    pub async fn freshness(&self, account: Address) -> Result<Freshness> {
        let tokens = self.call(account, &FRESHNESS, &[]).await?;
        decode_freshness(&tokens)
    }

    pub async fn snapshot(&self, state: Address, core: Address) -> Result<ChainSnapshot> {
        let tokens = self.call(state, &SNAPSHOT, &[Token::address(core)]).await?;
        decode_snapshot(tokens.first().ok_or_else(|| anyhow!("snapshot: empty"))?)
    }

    /// What `sync()` would return now, simulated with `eth_call`.
    pub async fn simulate_sync(&self, account: Address) -> std::result::Result<Status, Failure> {
        let data = SYNC.encode(&[]).map_err(|error| Failure::Other(anyhow!(error)))?;
        let answer = self.call_raw(account, data).await?;
        let tokens = SYNC.decode_output(&answer).map_err(|error| Failure::Other(anyhow!(error)))?;
        let code = tokens.first().and_then(Token::as_u8).ok_or_else(|| Failure::Other(anyhow!("sync: not a uint8")))?;
        Ok(Status::from_code(code))
    }

    pub fn sync_calldata() -> Result<Vec<u8>> {
        Ok(SYNC.encode(&[])?)
    }

    pub fn confirm_closed_calldata() -> Result<Vec<u8>> {
        Ok(CONFIRM_CLOSED.encode(&[])?)
    }

    pub fn report_calldata(core: Address, equity: i64, notional: u64, positions: u32, as_of_ms: u64) -> Result<Vec<u8>> {
        Ok(REPORT.encode(&[
            Token::address(core),
            Token::int(i128::from(equity)),
            Token::uint(notional),
            Token::uint(u64::from(positions)),
            Token::uint(as_of_ms),
        ])?)
    }

    pub fn report_result_calldata(
        nonce: u64,
        result: u8,
        oid: u64,
        filled_sz: u64,
        avg_px: u64,
        note: &str,
    ) -> Result<Vec<u8>> {
        Ok(REPORT_RESULT.encode(&[
            Token::uint(nonce),
            Token::uint(u64::from(result)),
            Token::uint(oid),
            Token::uint(filled_sz),
            Token::uint(avg_px),
            Token::String(note.to_owned()),
        ])?)
    }

    /// Simulates `data` to `to` from the keeper, then sends it and waits for the receipt. A revert
    /// in the simulation or the gas estimate sends nothing.
    pub async fn send(&self, to: Address, data: Vec<u8>, label: &str) -> std::result::Result<Sent, Failure> {
        self.call_raw(to, data.clone()).await?;
        if self.dry_run {
            log!("[tx] dry run: {label} to {to} simulated ok, not sent");
            return Ok(Sent::DryRun);
        }
        let Some(client) = self.sender.as_ref() else {
            return Err(Failure::Other(anyhow!("no KEEPER_PK: cannot send {label}")));
        };
        let call = Call { to: Some(to), value: U256::ZERO, data };
        let from = client.address();
        let gas = client.rpc().estimate_gas(&CallRequest::of(Some(from), &call)).await.map_err(Failure::of)?;
        let base = client.gas_price().await.map_err(Failure::of)?.max(U256::from_u64(self.network.min_base_fee()));
        let nonce = match client.nonces().kept() {
            Some(nonce) => nonce,
            None => client.nonces().read(client.nonce(from).await.map_err(Failure::of)?),
        };
        let tx = call.transaction(client.chain(), nonce, with_headroom(gas), gas::fees(base));
        let hash = client.send_prepared(&tx).await.map_err(|error| match error {
            df_elysium_core::client::SendError::Rpc(rpc) => Failure::of(rpc),
            other => Failure::Other(anyhow!(other)),
        })?;
        log!("[tx] {label}: sent {hash} nonce {nonce} ({})", self.network.tx_url(hash));
        match self.wait(client, hash).await {
            Ok(true) => {
                log!("[tx] {label}: ok {hash}");
                Ok(Sent::Ok(hash))
            }
            Ok(false) => {
                log!("[tx] {label}: REVERTED on chain {hash}");
                Ok(Sent::Reverted(hash))
            }
            Err(error) => {
                client.nonces().forget();
                Err(Failure::Other(error))
            }
        }
    }

    /// Waits for a receipt, polling every 250 ms for up to 30 s. `true` when it succeeded.
    async fn wait(&self, client: &Client<Native, LocalKey>, hash: B256) -> Result<bool> {
        for _ in 0..120 {
            if let Some(receipt) = client.receipt(hash).await? {
                return Ok(receipt.succeeded());
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        bail!("{hash} is not in a block after 30 s")
    }
}

/// `abi.decode(data, (Order[]))`.
pub fn decode_orders(data: &[u8]) -> Result<Vec<ChainOrder>> {
    let tokens = ORDERS.decode_output(data).context("decoding orders")?;
    let items = tokens.first().and_then(Token::as_items).ok_or_else(|| anyhow!("orders: not a list"))?;
    items.iter().map(decode_order).collect()
}

fn decode_order(token: &Token) -> Result<ChainOrder> {
    let fields = token.as_items().ok_or_else(|| anyhow!("order: not a tuple"))?;
    let [kind, asset, is_buy, reduce_only, tif, result, limit_px, sz, oid, filled_sz, avg_px, core_height, elysium_block] =
        fields
    else {
        bail!("order: {} fields, not 13", fields.len());
    };
    let u8_of = |token: &Token, name: &str| token.as_u8().ok_or_else(|| anyhow!("order.{name}"));
    let u64_of = |token: &Token, name: &str| token.as_u64().ok_or_else(|| anyhow!("order.{name}"));
    let bool_of = |token: &Token, name: &str| token.as_bool().ok_or_else(|| anyhow!("order.{name}"));
    Ok(ChainOrder {
        kind: u8_of(kind, "kind")?,
        asset: asset.as_u32().ok_or_else(|| anyhow!("order.asset"))?,
        is_buy: bool_of(is_buy, "isBuy")?,
        reduce_only: bool_of(reduce_only, "reduceOnly")?,
        tif: u8_of(tif, "tif")?,
        result: u8_of(result, "result")?,
        limit_px: u64_of(limit_px, "limitPx")?,
        sz: u64_of(sz, "sz")?,
        oid: u64_of(oid, "oid")?,
        filled_sz: u64_of(filled_sz, "filledSz")?,
        avg_px: u64_of(avg_px, "avgPx")?,
        core_height: u64_of(core_height, "coreHeight")?,
        elysium_block: u64_of(elysium_block, "elysiumBlock")?,
    })
}

pub fn decode_snapshot(token: &Token) -> Result<ChainSnapshot> {
    let fields = token.as_items().ok_or_else(|| anyhow!("snapshot: not a tuple"))?;
    let [equity, notional, positions, as_of_ms, core_height, core_time_ms, elysium_block] = fields else {
        bail!("snapshot: {} fields, not 7", fields.len());
    };
    let u64_of = |token: &Token, name: &str| token.as_u64().ok_or_else(|| anyhow!("snapshot.{name}"));
    Ok(ChainSnapshot {
        equity: equity.as_i64().ok_or_else(|| anyhow!("snapshot.equity"))?,
        notional: u64_of(notional, "notional")?,
        positions: positions.as_u32().ok_or_else(|| anyhow!("snapshot.positions"))?,
        as_of_ms: u64_of(as_of_ms, "asOfMs")?,
        core_height: u64_of(core_height, "coreHeight")?,
        core_time_ms: u64_of(core_time_ms, "coreTimeMs")?,
        elysium_block: u64_of(elysium_block, "elysiumBlock")?,
    })
}

fn decode_freshness(tokens: &[Token]) -> Result<Freshness> {
    let [fresh, core_state, halted, core_age_ms, state_age_ms, snap] = tokens else {
        bail!("freshness: {} values, not 6", tokens.len());
    };
    // uint256 values that do not fit u64 are shown as u64::MAX: they only feed logs and checks.
    let wide = |token: &Token| token.as_u256().map_or(u64::MAX, |value| value.to_u64().unwrap_or(u64::MAX));
    Ok(Freshness {
        fresh: fresh.as_bool().ok_or_else(|| anyhow!("freshness.fresh"))?,
        core_state: wide(core_state),
        halted: wide(halted),
        core_age_ms: wide(core_age_ms),
        state_age_ms: wide(state_age_ms),
        snap: decode_snapshot(snap)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn word_u(value: u128) -> [u8; 32] {
        let mut word = [0u8; 32];
        word[16..].copy_from_slice(&value.to_be_bytes());
        word
    }

    fn word_i(value: i64) -> [u8; 32] {
        let fill = if value < 0 { 0xff } else { 0x00 };
        let mut word = [fill; 32];
        word[24..].copy_from_slice(&value.to_be_bytes());
        word
    }

    fn order_words(order: &ChainOrder) -> Vec<[u8; 32]> {
        vec![
            word_u(u128::from(order.kind)),
            word_u(u128::from(order.asset)),
            word_u(u128::from(order.is_buy)),
            word_u(u128::from(order.reduce_only)),
            word_u(u128::from(order.tif)),
            word_u(u128::from(order.result)),
            word_u(u128::from(order.limit_px)),
            word_u(u128::from(order.sz)),
            word_u(u128::from(order.oid)),
            word_u(u128::from(order.filled_sz)),
            word_u(u128::from(order.avg_px)),
            word_u(u128::from(order.core_height)),
            word_u(u128::from(order.elysium_block)),
        ]
    }

    fn sample() -> [ChainOrder; 2] {
        [
            ChainOrder {
                kind: KIND_ORDER,
                asset: 3,
                is_buy: true,
                reduce_only: false,
                tif: 4,
                result: 2,
                limit_px: 9_512_345_000_000,
                sz: 150_000_000,
                oid: 77,
                filled_sz: 150_000_000,
                avg_px: 9_500_000_000_000,
                core_height: 123_456_789,
                elysium_block: 36_723_025,
            },
            ChainOrder {
                kind: KIND_CLOSE_ALL,
                asset: 0,
                is_buy: false,
                reduce_only: true,
                tif: 4,
                result: 5,
                core_height: 1,
                elysium_block: 2,
                ..ChainOrder::default()
            },
        ]
    }

    /// `cast abi-encode "f((uint8,uint32,bool,bool,uint8,uint8,uint64,uint64,uint64,uint64,uint64,uint64,uint64)[])"
    /// "[(1,3,true,false,4,2,9512345000000,150000000,77,150000000,9500000000000,123456789,36723025),
    /// (3,0,false,true,4,5,0,0,0,0,0,1,2)]"`
    const CAST_VECTOR: &str = concat!(
        "0000000000000000000000000000000000000000000000000000000000000020",
        "0000000000000000000000000000000000000000000000000000000000000002",
        "0000000000000000000000000000000000000000000000000000000000000001",
        "0000000000000000000000000000000000000000000000000000000000000003",
        "0000000000000000000000000000000000000000000000000000000000000001",
        "0000000000000000000000000000000000000000000000000000000000000000",
        "0000000000000000000000000000000000000000000000000000000000000004",
        "0000000000000000000000000000000000000000000000000000000000000002",
        "000000000000000000000000000000000000000000000000000008a6c3f1d840",
        "0000000000000000000000000000000000000000000000000000000008f0d180",
        "000000000000000000000000000000000000000000000000000000000000004d",
        "0000000000000000000000000000000000000000000000000000000008f0d180",
        "000000000000000000000000000000000000000000000000000008a3e4201800",
        "00000000000000000000000000000000000000000000000000000000075bcd15",
        "0000000000000000000000000000000000000000000000000000000002305951",
        "0000000000000000000000000000000000000000000000000000000000000003",
        "0000000000000000000000000000000000000000000000000000000000000000",
        "0000000000000000000000000000000000000000000000000000000000000000",
        "0000000000000000000000000000000000000000000000000000000000000001",
        "0000000000000000000000000000000000000000000000000000000000000004",
        "0000000000000000000000000000000000000000000000000000000000000005",
        "0000000000000000000000000000000000000000000000000000000000000000",
        "0000000000000000000000000000000000000000000000000000000000000000",
        "0000000000000000000000000000000000000000000000000000000000000000",
        "0000000000000000000000000000000000000000000000000000000000000000",
        "0000000000000000000000000000000000000000000000000000000000000000",
        "0000000000000000000000000000000000000000000000000000000000000001",
        "0000000000000000000000000000000000000000000000000000000000000002",
    );

    #[test]
    fn decodes_hand_encoded_orders() {
        let orders = sample();
        let mut data = Vec::new();
        data.extend_from_slice(&word_u(32)); // offset of the array
        data.extend_from_slice(&word_u(2)); // length
        for order in &orders {
            for word in order_words(order) {
                data.extend_from_slice(&word);
            }
        }
        assert_eq!(hex(&data), CAST_VECTOR);
        let decoded = decode_orders(&data).unwrap_or_default();
        assert_eq!(decoded, orders.to_vec());
    }

    #[test]
    fn decodes_empty_orders() {
        let mut data = Vec::new();
        data.extend_from_slice(&word_u(32));
        data.extend_from_slice(&word_u(0));
        assert_eq!(decode_orders(&data).ok(), Some(Vec::new()));
    }

    #[test]
    fn refuses_truncated_orders() {
        let mut data = Vec::new();
        data.extend_from_slice(&word_u(32));
        data.extend_from_slice(&word_u(1));
        data.extend_from_slice(&word_u(1));
        assert!(decode_orders(&data).is_err());
    }

    #[test]
    fn decodes_snapshot_with_negative_equity() {
        let mut data = Vec::new();
        for word in [
            word_i(-1_234_567),
            word_u(5_000_000),
            word_u(2),
            word_u(1_797_523_200_123),
            word_u(900),
            word_u(1_797_523_200_000),
            word_u(36_723_025),
        ] {
            data.extend_from_slice(&word);
        }
        let tokens = SNAPSHOT.decode_output(&data).unwrap_or_default();
        let snap = tokens.first().map(decode_snapshot).and_then(Result::ok).unwrap_or_default();
        assert_eq!(snap.equity, -1_234_567);
        assert_eq!(snap.notional, 5_000_000);
        assert_eq!(snap.positions, 2);
        assert_eq!(snap.as_of_ms, 1_797_523_200_123);
        assert_eq!(snap.elysium_block, 36_723_025);
    }

    #[test]
    fn selectors_match_forge() {
        // From `forge inspect ... methodIdentifiers` on the interfaces.
        assert_eq!(hex(&ALL_ACCOUNTS.selector()), "cf783d8a");
        assert_eq!(hex(&CORE_ACCOUNT.selector()), "3cd26b59");
        assert_eq!(hex(&STATUS.selector()), "200d2ed2");
        assert_eq!(hex(&NEXT_UNREPORTED.selector()), "ad03fe0d");
        assert_eq!(hex(&NEXT_NONCE.selector()), "d69c3d30");
        assert_eq!(hex(&ORDERS.selector()), "befc7e18");
        assert_eq!(hex(&FLOOR.selector()), "40695363");
        assert_eq!(hex(&DAILY_FLOOR.selector()), "81358d48");
        assert_eq!(hex(&FRESHNESS.selector()), "cc60fff5");
        assert_eq!(hex(&SYNC.selector()), "fff6cae9");
        assert_eq!(hex(&CONFIRM_CLOSED.selector()), "0078f407");
        assert_eq!(hex(&REPORT_RESULT.selector()), "0a0f774c");
        assert_eq!(hex(&REPORT.selector()), "5bf633ea");
        assert_eq!(hex(&SNAPSHOT.selector()), "26512160");
    }

    #[test]
    fn report_encodes_negative_equity() {
        let core: Address = "0x00000000000000000000000000000000000000aa".parse().unwrap_or_default();
        let data = Chain::report_calldata(core, -5, 7, 1, 9).unwrap_or_default();
        assert_eq!(hex(&data[..4]), "5bf633ea");
        assert_eq!(&data[4 + 32..4 + 64], &word_i(-5));
        assert_eq!(&data[4 + 64..4 + 96], &word_u(7));
    }

    #[test]
    fn report_result_encodes_note() {
        let data = Chain::report_result_calldata(3, RESULT_REJECTED, 0, 0, 0, "too small").unwrap_or_default();
        assert_eq!(hex(&data[..4]), "0a0f774c");
        let tokens = REPORT_RESULT.decode_input(&data).unwrap_or_default();
        assert_eq!(tokens.last().and_then(Token::as_str), Some("too small"));
    }

    #[test]
    fn names_reverts() {
        let mut data = keccak256(b"AlreadyReported(uint64)")[..4].to_vec();
        data.extend_from_slice(&word_u(12));
        assert_eq!(describe_revert(&data), "AlreadyReported(12)");
        let mut data = keccak256(b"Breached(int64,int64)")[..4].to_vec();
        data.extend_from_slice(&word_i(-3));
        data.extend_from_slice(&word_i(90));
        assert_eq!(describe_revert(&data), "Breached(-3, 90)");
    }
}
