//! prop-keeper: executes PropAccount intents on a venue (paper or HyperCore), reports results and
//! account state to Elysium. See README.md.

/// A log line with the UTC time of day: `12:34:56.789 [tag] text`.
macro_rules! log {
    ($($arg:tt)*) => {
        println!("{} {}", $crate::time_of_day(), format_args!($($arg)*))
    };
}

mod chain;
mod keeper;
mod state_file;
mod units;
mod venue;

use std::collections::HashMap;
use std::path::PathBuf;

use anyhow::{Context, Result, anyhow, bail};
use clap::{Parser, ValueEnum};
use df_elysium_core::account::LocalKey;
use df_elysium_core::client::Client;
use df_elysium_core::client::native::Native;
use df_elysium_core::{Address, Network};
use df_hyperliquid_core::client::native::clock;

use crate::chain::Chain;
use crate::keeper::{Config, Keeper};
use crate::state_file::StateFile;
use crate::venue::hypercore::HyperVenue;
use crate::venue::paper::PaperVenue;

const ELYSIUM_TESTNET_RPC: &str = "https://testnet-rpc.elysium.kinetiq.xyz";

#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
enum VenueKind {
    Paper,
    Hypercore,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
enum HlNetwork {
    Mainnet,
    Testnet,
}

/// Executes PropAccount intents on a venue and reports results and account state to Elysium.
#[derive(Debug, Parser)]
#[command(name = "prop-keeper", version)]
struct Args {
    /// Elysium JSON-RPC URL.
    #[arg(long, default_value = ELYSIUM_TESTNET_RPC)]
    rpc: String,
    /// PropFirm contract address.
    #[arg(long)]
    firm: Address,
    /// ReportedState contract address.
    #[arg(long)]
    state: Address,
    /// Where intents are executed.
    #[arg(long, value_enum, default_value = "paper")]
    venue: VenueKind,
    /// Hyperliquid network: mainnet by default for paper prices, testnet by default for hypercore.
    #[arg(long, value_enum)]
    hl_network: Option<HlNetwork>,
    /// Allow the hypercore venue on Hyperliquid mainnet.
    #[arg(long)]
    allow_mainnet: bool,
    /// Starting equity of each paper account, whole USD.
    #[arg(long, default_value_t = 100_000)]
    paper_equity: u64,
    /// How often account state is reported, ms.
    #[arg(long, default_value_t = 2_000)]
    report_ms: u64,
    /// How often intents and resting orders are polled, ms.
    #[arg(long, default_value_t = 1_000)]
    poll_ms: u64,
    /// The keeper's state file (idempotency records and paper accounts).
    #[arg(long, default_value = "./keeper-state.json")]
    state_file: PathBuf,
    /// One pass, then exit.
    #[arg(long)]
    once: bool,
    /// Read and log; send no transaction, place no order, write no state file.
    #[arg(long)]
    dry_run: bool,
    /// Dry run without KEEPER_PK: simulate calls from this address (the keeper's).
    #[arg(long)]
    simulate_from: Option<Address>,
}

/// `HH:MM:SS.mmm` in UTC.
pub fn time_of_day() -> String {
    let ms = clock();
    let day_ms = ms % 86_400_000;
    let (h, m, s, milli) = (day_ms / 3_600_000, day_ms / 60_000 % 60, day_ms / 1_000 % 60, day_ms % 1_000);
    format!("{h:02}:{m:02}:{s:02}.{milli:03}")
}

/// `KEY=VALUE` lines of `./.env`, if it exists. Values may be quoted; `#` starts a comment line.
fn dot_env() -> HashMap<String, String> {
    let Ok(text) = std::fs::read_to_string(".env") else { return HashMap::new() };
    text.lines()
        .filter_map(|line| {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                return None;
            }
            let line = line.strip_prefix("export ").unwrap_or(line);
            let (key, value) = line.split_once('=')?;
            let value = value.trim().trim_matches('"').trim_matches('\'');
            Some((key.trim().to_owned(), value.to_owned()))
        })
        .collect()
}

/// A variable from the environment, else from `./.env`.
fn env_value(name: &str, file: &HashMap<String, String>) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.is_empty()).or_else(|| file.get(name).cloned())
}

fn key_from(name: &str, file: &HashMap<String, String>) -> Result<Option<LocalKey>> {
    match env_value(name, file) {
        // The error never carries the key.
        Some(secret) => Ok(Some(LocalKey::from_hex(secret.trim()).map_err(|_| anyhow!("{name} is not a valid private key"))?)),
        None => Ok(None),
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let args = Args::parse();
    let file = dot_env();

    let hl_network = match (args.venue, args.hl_network) {
        (_, Some(HlNetwork::Mainnet)) => df_hyperliquid_core::Network::Mainnet,
        (_, Some(HlNetwork::Testnet)) => df_hyperliquid_core::Network::Testnet,
        (VenueKind::Paper, None) => df_hyperliquid_core::Network::Mainnet,
        (VenueKind::Hypercore, None) => df_hyperliquid_core::Network::Testnet,
    };
    if args.venue == VenueKind::Hypercore && hl_network == df_hyperliquid_core::Network::Mainnet && !args.allow_mainnet {
        bail!("the hypercore venue on Hyperliquid mainnet trades real money: pass --allow-mainnet to allow it");
    }

    // The Elysium network from the node's chain id: its minimum base fee and explorer.
    let probe = Client::at(Native::new(), args.rpc.clone(), Network::Testnet, ());
    let chain_id = probe.chain_id().await.with_context(|| format!("eth_chainId at {}", args.rpc))?;
    let network = match chain_id {
        df_elysium_core::client::TESTNET_CHAIN_ID => Network::Testnet,
        df_elysium_core::client::MAINNET_CHAIN_ID => Network::Mainnet,
        other => bail!("chain {other} is not Elysium mainnet or testnet"),
    };

    let keeper_key = key_from("KEEPER_PK", &file)?;
    if keeper_key.is_none() && !args.dry_run {
        bail!("set KEEPER_PK (in the environment or ./.env), or run with --dry-run");
    }
    let chain = Chain::new(&args.rpc, network, keeper_key, args.simulate_from, args.dry_run);
    log!(
        "[keeper] Elysium chain {chain_id} ({:?}) via {}, keeper {}, firm {}, state {}",
        chain.network(),
        args.rpc,
        chain.address().map_or_else(|| "none (dry run)".to_owned(), |address| address.to_string()),
        args.firm,
        args.state
    );
    log!(
        "[keeper] venue {:?}, Hyperliquid {:?}, report every {} ms, poll every {} ms, state file {}{}{}",
        args.venue,
        hl_network,
        args.report_ms,
        args.poll_ms,
        args.state_file.display(),
        if args.once { ", once" } else { "" },
        if args.dry_run { ", dry run" } else { "" }
    );

    let mut store = StateFile::load(&args.state_file)?;
    let config = Config {
        firm: args.firm,
        state: args.state,
        report_ms: args.report_ms,
        poll_ms: args.poll_ms,
        once: args.once,
        dry_run: args.dry_run,
    };
    match args.venue {
        VenueKind::Paper => {
            let paper = store.paper.take().unwrap_or_default();
            log!("[paper] {} accounts loaded, starting equity {} USD", paper.accounts.len(), args.paper_equity);
            let venue = PaperVenue::new(hl_network, args.paper_equity, args.report_ms.max(2_000), paper);
            Keeper::new(chain, venue, store, config).run().await
        }
        VenueKind::Hypercore => {
            let agent = key_from("AGENT_PK", &file)?.ok_or_else(|| anyhow!("set AGENT_PK for the hypercore venue"))?;
            log!("[hypercore] agent {} on {:?}", agent.address(), hl_network);
            let venue = HyperVenue::new(hl_network, agent);
            Keeper::new(chain, venue, store, config).run().await
        }
    }
}
