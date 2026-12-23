//! Sets up a HyperCore account for a PropAccount: sends spot USDC to it, moves USDC from spot to
//! perp, and approves the keeper's trade-only agent key. Each step is a user-signed action, so it
//! is signed with the account's own key, named by an environment variable (never printed).
//!
//!   hl-setup send --key-env KEEPER_PK --to 0x.. --amount 1990
//!   hl-setup to-perp --key-env CORE3_PK --amount 1980
//!   hl-setup approve-agent --key-env CORE3_PK --agent 0x.. --name prop-keeper
//!
//! Testnet unless `--network mainnet` and `--allow-mainnet` are both given.

use anyhow::{Context, Result, anyhow, bail};
use clap::{Parser, Subcommand};
use df_hyperliquid_core::account::LocalKey;
use df_hyperliquid_core::account::keys::ApproveAgent;
use df_hyperliquid_core::client::native::{Native, clock};
use df_hyperliquid_core::client::{TESTNET_USDC, MAINNET_USDC, exchange};
use df_hyperliquid_core::transfer::UserAction;
use df_hyperliquid_core::transfer::send::{Amount, SpotSend, UsdClassTransfer};
use df_hyperliquid_core::{Client, Network};
use df_elysium_core::Address;

#[derive(Parser)]
#[command(name = "hl-setup", about = "Set up a HyperCore account for a PropAccount")]
struct Cli {
    /// mainnet or testnet.
    #[arg(long, default_value = "testnet")]
    network: String,
    /// Required with --network mainnet.
    #[arg(long)]
    allow_mainnet: bool,
    /// Name of the environment variable that holds the signing key.
    #[arg(long)]
    key_env: String,
    #[command(subcommand)]
    step: Step,
}

#[derive(Subcommand)]
enum Step {
    /// Spot USDC from the key's account to another account.
    Send {
        #[arg(long)]
        to: String,
        #[arg(long)]
        amount: String,
    },
    /// USDC from the key's spot balance to its perp balance.
    ToPerp {
        #[arg(long)]
        amount: String,
    },
    /// USDC from the key's perp balance to its spot balance.
    ToSpot {
        #[arg(long)]
        amount: String,
    },
    /// Approves `agent` to trade the key's account (trade only: it cannot move money out).
    ApproveAgent {
        #[arg(long)]
        agent: String,
        #[arg(long, default_value = "prop-keeper")]
        name: String,
    },
}

/// The value of `name` from the environment, else from `./.env`.
fn env_value(name: &str) -> Option<String> {
    if let Ok(value) = std::env::var(name) {
        return Some(value);
    }
    let text = std::fs::read_to_string(".env").ok()?;
    text.lines().filter_map(|line| line.trim().split_once('=')).find(|(k, _)| k.trim() == name).map(|(_, v)| v.trim().to_owned())
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    let network: Network = cli.network.parse().map_err(|e| anyhow!("{e}"))?;
    if network == Network::Mainnet && !cli.allow_mainnet {
        bail!("refusing mainnet without --allow-mainnet");
    }
    let secret = env_value(&cli.key_env).with_context(|| format!("{} is not set", cli.key_env))?;
    let key = LocalKey::from_hex(&secret).map_err(|e| anyhow!("{}: {e}", cli.key_env))?;
    let from = key.address();
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    let client_key = LocalKey::from_hex(&secret).map_err(|e| anyhow!("{}: {e}", cli.key_env))?;
    runtime.block_on(run(cli.step, network, key, client_key, from))
}

async fn post(client: &Client<Native, LocalKey>, key: &LocalKey, network: Network, action: &impl UserAction) -> Result<()> {
    println!("action (before signing): {}", action.wire(network));
    let digest = action.digest(network);
    let signature = key.sign_digest(&digest).map_err(|e| anyhow!("sign: {e}"))?;
    let body = action.body(&signature, network);
    println!("body (signed): {body}");
    let answer = exchange(client, body).await.map_err(|e| anyhow!("exchange: {e}"))?;
    println!("answer: {answer:?}");
    Ok(())
}

async fn run(step: Step, network: Network, key: LocalKey, client_key: LocalKey, from: Address) -> Result<()> {
    let client = Client::new(Native::new(), network, clock, client_key);
    let now = clock();
    println!("network {network:?}, signer {from}");
    match step {
        Step::Send { to, amount } => {
            let to: Address = to.parse().map_err(|e| anyhow!("--to: {e:?}"))?;
            let amount = Amount::parse(&amount).map_err(|e| anyhow!("--amount: {e}"))?;
            let usdc = if network == Network::Mainnet { MAINNET_USDC } else { TESTNET_USDC };
            post(&client, &key, network, &SpotSend::new(to, usdc.wire, amount, now)).await
        }
        Step::ToPerp { amount } => {
            let amount = Amount::parse(&amount).map_err(|e| anyhow!("--amount: {e}"))?;
            post(&client, &key, network, &UsdClassTransfer::new(amount, true, now)).await
        }
        Step::ToSpot { amount } => {
            let amount = Amount::parse(&amount).map_err(|e| anyhow!("--amount: {e}"))?;
            post(&client, &key, network, &UsdClassTransfer::new(amount, false, now)).await
        }
        Step::ApproveAgent { agent, name } => {
            let agent: Address = agent.parse().map_err(|e| anyhow!("--agent: {e:?}"))?;
            post(&client, &key, network, &ApproveAgent::new(agent, &name, now)).await
        }
    }
}
