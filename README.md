# Prop accounts

A prop firm funds a HyperCore account that only a contract on Elysium can trade. The trader trades through the contract, which checks the firm's rules before it emits each order intent: allowed assets, order size, leverage, drawdown floor, daily loss floor, and that the HyperCore data is fresh. When a floor is broken, anyone can call `sync()`: the account stops taking orders and its positions are closed. The trader's profit share is paid from an escrow on Elysium, at an amount the contract computes.

Freshness uses EL1Read's `status()` at `0x...0e15`. EL1Read is undocumented: it was found on Elysium testnet and decoded from the chain (df-elysium-core 1.3). Its price and account reads are switched off (as of 2026-12-23 only the HyperCore block height at `0x809` answers), so account state comes from `ReportedState`, posted by the keeper. When Kinetiq switches the reads on, an `IAccountState` that reads the account from the precompile replaces it, with no change to `PropAccount`.

## Parts

| Part | Where | What |
|---|---|---|
| Contracts | `contracts/` | `PropFirm`, `PropAccount`, `ReportedState`, `TestUSDC`; 105 forge tests |
| Keeper | `keeper/` | Rust, on df-elysium-core and df-hyperliquid-core; executes intents, reports results and account state; 44 tests |
| Web | `web/` | Vite, TypeScript, viem; firm view and trader view; 21 tests |
| Specification | `SPEC.md` | behaviour of every part; the interfaces in `contracts/src/interfaces/` are the ABI |

```mermaid
flowchart LR
    trader["trader"] -->|placeOrder| acct["PropAccount<br/>Elysium"]
    acct -->|status| el1["EL1Read status()<br/>0xe15"]
    acct -->|snapshot| rs["ReportedState"]
    acct -->|order intent| keeper["keeper<br/>Rust"]
    keeper -->|order as agent| core["HyperCore account"]
    keeper -->|reportResult| acct
    keeper -->|report equity| rs
```

## Elysium testnet deployment

| Contract | Address |
|---|---|
| PropFirm | `0xc77c4c5D33c02279c5dC4259332DdA4705F62c9B` |
| ReportedState | `0xEaB63D461856fA2c8F0aDc85686b4377bca4B57f` |
| TestUSDC | `0xe81659B49D025896E8b90776f14063A2B4817FBc` |
| Account 1 (Active, 20,000 tUSDC escrow) | `0x7C4572c0C90d9a8513856687D4cf64F9c25F121F` |
| Account 2 (Closed by its drawdown floor) | `0xb8a46451fb4089ba1d71f7b3f23e1215CA688Cd3` |
| PropFirm 2 (real HyperCore accounts) | `0xFCBC7C538ffcE7b65e89fb0B1BE4B6C6BEB28BDc` |
| Account 3 (real HyperCore testnet account, Closed by a firm halt) | `0xf29f2949d629F37581710634Df81Fa068ECd66b2` |
| Account 4 (real HyperCore testnet account, Active) | `0xf14111A2209238d43f12608f6101113A99154814` |

All PropFirm, ReportedState and TestUSDC contracts are verified (exact match) on Conduit's Sourcify. Firm `0x5825...885d`, keeper `0xE5aF...5451`, trader `0xdBb5...1F1d`.

## Run on testnet

The keeper used the paper venue: a simulated HyperCore account per core account that fills against Hyperliquid mainnet's live L2 book.

Account 1:

| Step | Result |
|---|---|
| Keeper reports the first snapshot, calls `sync()` | Pending to Active, start equity 100,000 |
| Market buy 0.2 BTC (FrontendMarket, bound 45,193) | filled 0.2 at 44,735; EL1Read height 822,794,537 recorded with the intent |
| Market buy 2 BTC | refused before any intent: `OrderTooLarge(90,386 USD, 50,000 USD)` |
| Buy on asset 3 | refused: `AssetNotAllowed(3)` |
| Limit buy 0.1 BTC at 40,000 (Gtc) | resting (result 1), then cancelled by the trader (result 4) |
| Reduce-only market sell 0.2 BTC | filled at 44,762; equity 99,997.35 after fees |

Account 2, created with a drawdown floor of 0.01% (99,990) so the entry fee alone breaks it:

| Step | Transaction |
|---|---|
| Market buy 0.9 BTC filled; equity 99,986.23 | `0x86b6cbfe39c546ad080a365ad529f3c001a0a7cdee7f361a4205ad0df759e32f` |
| Keeper calls `sync()`: Active to Closing, CloseAll | `0x05bf2f8786212e4683ecdc1e68058db1687fdf8d3d75e186db8f16158b9c1458` |
| Keeper closes the position, reports CloseAll done | `0x7809c8db3236a270d29fa2da670d79f02bb8265abe017f2ac1b33475c0984566` |
| Keeper calls `confirmClosed()`: Closed | `0x4b13d651d7d8eecf898c23347fa112de1acff3992e4b29401498b861f1ce8f52` |

From the block of the reported fill to the block of Closed took 24 seconds (block timestamps).

### Real HyperCore testnet account

Account 3 trades a real HyperCore testnet account, `0x6610...F529`, funded with 1,985 USDC in perp. The account approved the keeper's agent key `0xa708...B333` (trade only); the keeper ran with `--venue hypercore --hl-network testnet`. `keeper/src/bin/hl_setup.rs` did the setup: a spot send to the account, a spot-to-perp transfer and `approveAgent`, each signed by the account's own key.

| Step | Result |
|---|---|
| First snapshot from `clearinghouseState`, `sync()` | Pending to Active, start equity 1,985 |
| Market buy 0.1 ETH (asset 4 on testnet, FrontendMarket, bound 1,482.2) | filled on HyperCore at 1,468.99, oid 67579275825; reported in `0x45a81eeacf70a5107eb5e8d486741a853b6320af9649cd918765fa59a2977aab` |
| Limit buy 0.01 ETH at 1,400 (Gtc) | resting on HyperCore (result 1), cancelled by the trader (result 4) |
| Another resting limit order, then `halt()` by the firm | Closing, reason 3: `0x10e08ae8d8d907cd4918ee1b682325061685454b62c7a30a086533df8b0cfa3c` |
| Keeper cancels the resting order and closes the 0.1 ETH long on HyperCore | CloseAll done: `0xb1d4042617580d91f67407b5bb51e7530ccb415c07861540973a0b34615814c6` |
| Keeper calls `confirmClosed()` | Closed: `0xb5a26b2ea55518278e6c0c5e981181f4156a7b9e307f2c0407c56d67440d6308` |

From the halt block to the Closed block took 18 seconds (block timestamps). The HyperCore account ended flat with 1,984.89 USDC.

Account 4 runs on a second HyperCore testnet account, `0xFC1e...01d2`, funded with account 3's USDC (perp to spot on account 3, a spot send, spot to perp on the new account; `hl_setup to-spot` was added for the first step) and trading through a new agent `0x8E9e...0740`. It allows assets 3, 4, 0 and 135 (BTC, ETH, SOL, HYPE on testnet), at most 1,000 USD an order, and a state age limit of 30 s, so its keeper reports every 10 s and spends less gas.

A keeper with the hypercore venue serves one HyperCore account, the one its agent key is approved for. Each new real account needs its own HyperCore account and agent key, because a HyperCore account backs at most one PropAccount.

Explorer: `https://testnet.elysium.kinetiq.xyz/tx/<hash>`. Page: https://elysium-prec.builder.markets. Screenshots of the page against these contracts: `web/screenshots/testnet-*.png`.

## How to run

Keys for testnet are in `.env` (not committed): `FIRM_PK`, `KEEPER_PK`, `TRADER_PK`, `CORE_PK`, `CORE2_PK`, `CORE3_PK` (HyperCore account of account 3), `AGENT_PK` (its trade-only agent), `CORE4_PK` and `AGENT2_PK` (account 4's HyperCore account and agent).

```sh
# keeper, paper venue
cd keeper && set -a && . ../.env && set +a
cargo run --release -- --firm 0xc77c4c5D33c02279c5dC4259332DdA4705F62c9B --state 0xEaB63D461856fA2c8F0aDc85686b4377bca4B57f --report-ms 3000 --state-file ./keeper-state-testnet.json

# keeper, real HyperCore testnet account 4 (its agent key passed as AGENT_PK)
AGENT_PK=$AGENT2_PK cargo run --release --bin prop-keeper -- --firm 0xFCBC7C538ffcE7b65e89fb0B1BE4B6C6BEB28BDc --state 0xEaB63D461856fA2c8F0aDc85686b4377bca4B57f --venue hypercore --hl-network testnet --report-ms 10000 --state-file ./keeper-state-hypercore4.json

# keeper, real HyperCore testnet account 3 (closed; AGENT_PK from .env)
cargo run --release --bin prop-keeper -- --firm 0xFCBC7C538ffcE7b65e89fb0B1BE4B6C6BEB28BDc --state 0xEaB63D461856fA2c8F0aDc85686b4377bca4B57f --venue hypercore --hl-network testnet --report-ms 3000 --state-file ./keeper-state-hypercore.json

# page
cd web && pnpm install && pnpm dev
```

Each report costs about 47,000 gas, 0.0000047 HYPE at 0.1 gwei. With one Active account and a 3 s interval that is about 0.0056 HYPE an hour. While the keeper is stopped, snapshots go stale and the account refuses every order that adds risk (`NotFresh`); reduce-only orders are still accepted.

## Who is trusted

- **Keeper.** Trusted to submit the intents the contract emits and, until EL1Read account reads are on, to report account state honestly. Its HyperCore agent key is trade-only: it cannot withdraw from the HyperCore account.
- **Firm.** Holds the HyperCore account's master key, so it can withdraw or trade the account directly. The contract protects the firm's rules; it does not protect the trader from the firm. The trader's payout is protected only as far as the escrow on Elysium holds funds.
- **EL1Read.** Sequencer-attested and undocumented; every limit derived from it is a rule the firm sets, not a constant in the code.

## Not done

- Account state from EL1Read itself: waits for Kinetiq to switch the reads on and publish the interface.
- Payout was tested in forge (`test/PropAccountPayout.t.sol`), not run on testnet: it needs a passed evaluation (8% profit) on a flat account.
