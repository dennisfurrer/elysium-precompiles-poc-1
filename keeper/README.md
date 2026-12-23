# prop-keeper

The keeper for prop accounts. It reads the intents traders make through `PropAccount` contracts on
Elysium, carries them out on a venue, reports each result back with `reportResult`, and reports
each account's equity, notional and open positions to `ReportedState`.

## What it does

Each pass (every `--poll-ms`, default 1000 ms):

1. Reads `PropFirm.allAccounts()`, and each account's `coreAccount` and `status`.
2. For every account that is not Closed, reads `orders(nextUnreported, nextNonce)` and carries out
   each intent on the venue:
   - Order: placed as given (Alo, Gtc, Ioc or FrontendMarket), with the price and size put on the
     asset's HyperCore grid. A resting order is reported with result 1, then polled and reported
     again when it fills (2), is cancelled (4) or is rejected (3).
   - Cancel: cancels the order and reports 5, or 3 when the venue refuses.
   - CloseAll: cancels every open order, then closes every position with reduce-only
     FrontendMarket orders bounded 5% from the mid, and reports 5.
3. Every `--report-ms` (default 2000 ms), reads each account's state from the venue and calls
   `ReportedState.report`. Then it calls `sync()` when the account is Pending or its equity is at
   or under `floor()` or `dailyFloor()`; `sync()` is simulated first and sent only if it would
   change the status. It also sends `sync()` when a new HyperCore day starts or equity reaches
   `target()` before `passed()` is set, so the day roll and the evaluation are recorded. When an account is Closing and the venue shows it flat, it calls
   `confirmClosed()`. When an account is Closing and positions are still open, it closes them
   again (at most every 10 s).

Every transaction is simulated with `eth_call` from the keeper first; a revert is logged with the
contract error's name and nothing is sent.

### Restarts

The state file (`--state-file`, default `./keeper-state.json`) records, per (account, nonce), what
was sent to the venue, the venue's order id and what was reported. Each order carries a client
order id derived from (account, nonce), and the keeper looks the order up on the venue by that id
before placing it, so an intent is never placed twice, even if the keeper stopped between placing
and recording. The paper venue's accounts are kept in the same file.

## Venues

- `paper` (default): a simulated HyperCore account per core account, starting with
  `--paper-equity` USD (default 100,000). Ioc and FrontendMarket orders fill at once against the
  live L2 book from Hyperliquid's info API (partial fills allowed, the rest cancelled). Gtc fills
  what crosses and rests the rest; Alo rests, or is rejected if it would cross. Resting orders fill
  at their own price when a later book has traded through them. A reduce-only order is cut to the
  position and can never increase or flip it. Fees: taker 4.5 bps, maker 1.5 bps. Equity is cash
  plus unrealized PnL at the mark (`markPx` from `metaAndAssetCtxs`, else `allMids`); notional is
  the sum of |size| times mark. All money is exact integer math. Prices come from Hyperliquid
  mainnet unless `--hl-network testnet`.
- `hypercore`: the real HyperCore account. The keeper holds an agent key (`AGENT_PK`) that the core
  account approved with `approveAgent`. Orders and cancels are signed as the agent and posted to
  `/exchange`; the full action is logged before signing and the signed body before posting.
  Account state comes from `clearinghouseState` (`accountValue`, `totalNtlPos`, open positions,
  `time`). The keeper reads which account the agent signs for (`userRole`) and only trades that
  core account; intents for any other account are reported as rejected. Hyperliquid testnet by
  default; mainnet only with `--hl-network mainnet --allow-mainnet`.

## Environment

| Variable | Needed for | What it is |
|---|---|---|
| `KEEPER_PK` | every run except `--dry-run` | Private key of the Elysium sender. Its address must be the firm's keeper (for `reportResult`, `confirmClosed`) and a reporter on `ReportedState`. It needs testnet HYPE for gas. |
| `AGENT_PK` | `--venue hypercore` | Private key of the agent the core account approved. |

Both are read from the environment, or from a `.env` file in the working directory. Keys are never
printed; only addresses are.

## Run against Elysium testnet with the paper venue

Addresses from `../contracts/deployments/elysium-testnet.json`:

```sh
cd keeper
cargo build --release
echo 'KEEPER_PK=0x...' > .env
./target/release/prop-keeper \
  --firm 0xc77c4c5D33c02279c5dC4259332DdA4705F62c9B \
  --state 0xEaB63D461856fA2c8F0aDc85686b4377bca4B57f
```

A read-only check that sends nothing, places nothing and writes no state file, simulating every
call as the keeper's address:

```sh
./target/release/prop-keeper \
  --firm 0xc77c4c5D33c02279c5dC4259332DdA4705F62c9B \
  --state 0xEaB63D461856fA2c8F0aDc85686b4377bca4B57f \
  --dry-run --once --simulate-from 0xE5aF2D06f514ae895f35a44d1ceBb46116fE5451
```

## Flags

| Flag | Default | What it does |
|---|---|---|
| `--rpc` | `https://testnet-rpc.elysium.kinetiq.xyz` | Elysium JSON-RPC. The chain id picks testnet or mainnet settings (minimum base fee, explorer). |
| `--firm` | | PropFirm address |
| `--state` | | ReportedState address |
| `--venue` | `paper` | `paper` or `hypercore` |
| `--hl-network` | mainnet for paper, testnet for hypercore | Hyperliquid network |
| `--allow-mainnet` | off | Allows `--venue hypercore` on Hyperliquid mainnet |
| `--paper-equity` | `100000` | Starting equity of each paper account, USD |
| `--report-ms` | `2000` | How often account state is reported |
| `--poll-ms` | `1000` | How often intents and resting orders are polled |
| `--state-file` | `./keeper-state.json` | Idempotency records and paper accounts |
| `--once` | off | One pass (including one state report), then exit |
| `--dry-run` | off | Read and log only |
| `--simulate-from` | none | With `--dry-run` and no `KEEPER_PK`: the address calls are simulated from |

Gas: fees are the SDK's (`gas::fees`: no tip, a cap of twice the base fee) over the node's base fee,
never under Elysium testnet's minimum of 0.1 gwei.

## Trust

Until EL1Read's account reads are switched on, the keeper is trusted for two things: to submit the
intents the contracts emit, and to report each account's state truthfully, since `ReportedState`
records what the reporter posts. The contracts check every rule against that reported state, and
once EL1Read's reads are on, an `IAccountState` that reads the account from the precompile replaces
`ReportedState` with no change to the other contracts.

The keeper cannot withdraw from the HyperCore account. Its agent key is trade-only in the sense
that matters: withdrawals and transfers to other accounts (`withdraw3`, `usdSend`, `spotSend`,
`sendAsset`), moves between the account's spot and perp balances (`usdClassTransfer`) and
approving agents are user-signed actions that need the account's own key. Hyperliquid lets an
agent sign actions that stay inside the account (orders, cancels, leverage and a few others); the
keeper only sends orders and cancels.

## Tests

```sh
cargo test
cargo clippy --all-targets
```

The tests are offline: unit conversions and HyperCore rounding, the `Order[]` ABI decoding against
a vector made with `cast abi-encode`, the selectors against `forge inspect`, and the paper engine
(full and partial fills, reduce-only clamping, no flips, resting fills on a cross, Alo rejection,
fees, PnL and negative equity) on books built in the tests.
