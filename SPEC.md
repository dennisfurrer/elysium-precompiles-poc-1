# Prop accounts: specification

A prop firm funds a HyperCore account. Only a contract on Elysium can trade it. A trader trades through the contract, which checks the firm's rules before each order. When a rule is broken the account is closed out. The trader's profit share is paid from an escrow on Elysium.

The interfaces in `contracts/src/interfaces/` are the single source of truth for every ABI. Do not change them without updating this file and every consumer.

## Parts

| Part | Where | What |
|---|---|---|
| Contracts | `contracts/` (Foundry, solc 0.8.37, via_ir) | `PropFirm`, `PropAccount`, `ReportedState`, `TestUSDC` |
| Keeper | `keeper/` (Rust, edition 2024) | executes intents on a venue, reports results and account state |
| Web | `web/` (Vite, TypeScript, viem, pnpm) | firm and trader views |

## Chain facts

- Elysium testnet: chain id 99801, RPC `https://testnet-rpc.elysium.kinetiq.xyz`, explorer `https://testnet.elysium.kinetiq.xyz`, gas token HYPE, min base fee 0.1 gwei.
- `block.number` on Nitro is the parent chain's block. Use `ArbSys(0x64).arbBlockNumber()` for Elysium's block.
- EL1Read `status()` at `0x...0e15` (`IEL1Status`). Undocumented, read from the chain. Fresh data: `state == 0`, `halted == 0`, `ageMs` about 200-400. Do not hardcode any observed threshold: every limit is a rule.
- EL1Read price and account reads are switched off. As of 2026-12-23, of the addresses `0x800`-`0x8ff` only `0x809` answers, with the HyperCore block height; the other 255 revert with `EL1ReadUnavailable(2)`. The contracts take the height from `status()`. Until account reads are on, account state comes from `ReportedState`.
- Public RPC: `eth_getLogs` is capped at 2,000 blocks. Contracts keep orders in storage so the keeper and the page poll storage, not logs.

## Units

- Money: micro-USD, `int64` or `uint64` (1 USD = 1,000,000).
- Prices and sizes: `uint64` times 1e8, as HyperEVM's CoreWriter.
- Notional of an order in micro-USD = `limitPx * sz / 1e10` (uint256 math).
- Assets: HyperCore asset ids (`uint32`). Perps: index in `meta.universe`.
- TIF: 1 Alo, 2 Gtc, 3 Ioc, 4 FrontendMarket. Market orders use FrontendMarket with `limitPx` as the slippage bound.
- Payout token: 6 decimals, so 1 token unit = 1 micro-USD.

## ReportedState

- `owner` sets reporters. `report(coreAccount, equity, notional, positions, asOfMs)` by a reporter.
- Stores the snapshot with `status()` height and timeMs and `arbBlockNumber()` of this block.
- Refuses `asOfMs > block.timestamp * 1000 + 5000` (`FromTheFuture`) and `asOfMs < last asOfMs` for that account (`Older`). Equal is allowed.
- `snapshot(coreAccount)` returns the stored snapshot (all zero if never reported).

## PropAccount

Constructor: `(address firm, address trader, address keeper, address coreAccount, IAccountState state, address payoutToken, Rules rules, uint32[] assets)`. Created by `PropFirm`. Status starts `Pending`.

### Freshness

`freshness()`:
- reads `status()` and `state.snapshot(coreAccount)`
- `stateAgeMs = status.timeMs > snap.asOfMs ? status.timeMs - snap.asOfMs : 0`
- `fresh = coreState == 0 && halted == 0 && coreAgeMs <= rules.maxCoreAgeMs && snap.asOfMs != 0 && stateAgeMs <= rules.maxStateAgeMs`

### sync() (anyone)

Does nothing (returns status) unless fresh. When fresh:
1. Pending: `startEquity = dayStartEquity = equity`, `day = asOfMs / 86_400_000`, status Active, `Activated`. Requires equity > 0, else stays Pending.
2. Active, `asOfMs / 86_400_000 > day`: roll the day, `dayStartEquity = equity`, `DayRolled`.
3. Active, profitTargetBps > 0, not passed, `equity >= target()`: `passed = true`, `Passed`.
4. Active, `equity <= floor()` (reason 1) or `equity <= dailyFloor()` (reason 2): status Closing, `closeReason`, store a CloseAll order, emit `CloseAll`.

### placeOrder (trader)

- status must be Active (`WrongStatus`), tif 1..4 (`BadTif`), `sz > 0 && limitPx > 0` (`BadOrder`).
- If not reduceOnly (adds risk):
  - asset allowed (`AssetNotAllowed`)
  - fresh (`NotFresh` with the checked values)
  - `equity > floor()` and `equity > dailyFloor()` (`Breached`; anyone can then call `sync()`)
  - notional `<= maxOrderNotional` (`OrderTooLarge`)
  - `(snap.notional + notional) * 100 <= equity * maxLeverageX100` with equity > 0 (`LeverageTooHigh`)
- reduceOnly orders skip asset, freshness and risk checks: exits never depend on the price feed.
- Stores the Order (coreHeight from `status()`, elysiumBlock from ArbSys), emits `OrderIntent`, returns the nonce. Nonces start at 1.

### cancelOrder (trader)

Active only. Stores a Cancel order, emits `CancelIntent`. No freshness check.

### reportResult (keeper)

- nonce must exist (`UnknownNonce`), result 1..5 (`BadResult`).
- An order may be reported more than once while its result is 1 (resting), then once with a final result (2, 3, 4). Final results are final (`AlreadyReported`). Cancel and CloseAll take 5 (done) or 3 (rejected).
- Stores oid, filledSz, avgPx, emits `OrderResult`. Advances `nextUnreported` past every nonce whose result is non-zero.

### confirmClosed (keeper)

Closing only. Requires fresh, `snap.positions == 0` and `snap.notional == 0` (`NotFlat`). Status Closed, `Closed`.

### halt (firm)

Active or Pending: status Closing, reason 3, CloseAll stored and emitted.

### Payout

- `owed()`: 0 unless Active and (profitTargetBps == 0 or passed). Otherwise `max(0, (equity - start) * profitShareBps / 10000 - paidOut)`, capped at the token balance. Uses the latest snapshot.
- `requestPayout()` (trader): Active, fresh, flat (`positions == 0`, `NotFlat`), passed if there is a target (`NotPassed`), owed > 0 (`NothingOwed`). Transfers, adds to `paidOut`, `PaidOut`.
- `withdrawEscrow(amount)` (firm): Closed only. Transfers to firm.

## PropFirm

Constructor `(address firm, address keeper, IAccountState state, address payoutToken)`. `createAccount` by the firm: refuses a core account already used (`CoreAccountTaken`), deploys a PropAccount, lists it. Views as in `IPropFirm`.

## TestUSDC

ERC-20, 6 decimals, name "Test USDC", symbol "tUSDC". `owner` mints.

## Keeper

One binary, `prop-keeper`, built on `df-elysium-core` (Elysium client, signing, sends) and `df-hyperliquid-core` (HyperCore info and exchange), both from crates.io.

Loops:
1. **Accounts.** Reads `PropFirm.allAccounts()` and each account's `coreAccount`, `status` every few seconds.
2. **Intents.** For each account, reads `orders(nextUnreported, nextNonce)`. Executes each on the venue: Order, Cancel, CloseAll (cancel every open order, then a reduce-only FrontendMarket close of every position). Reports with `reportResult`. A resting order is reported 1, then its final result when it fills or is cancelled. Idempotent across restarts: what was already sent to the venue is kept in a local state file keyed by (account, nonce).
3. **State.** Every `--report-ms` (default 2000) reads each account's equity, notional and positions from the venue and calls `ReportedState.report`. Then calls `sync()` on the account if a floor is broken or the account is Pending (simulate first, send only if it changes status). When Closing and flat, calls `confirmClosed()`.

Venues (`--venue`):
- `paper` (default): a simulated HyperCore account per core account, starting equity `--paper-equity` (default 100,000 USD). Market and IOC orders fill against the live L2 book from Hyperliquid's info API (`--hl-network mainnet|testnet`, default mainnet for prices); resting orders fill when the book crosses them; taker fee 4.5 bps, maker 1.5 bps; mark from `allMids` or the asset's markPx. State persisted to a JSON file. Exact integer math, no floats.
- `hypercore`: the real HyperCore account. The keeper holds an agent key the core account approved (`approveAgent`). Orders signed as the agent with df-hyperliquid-core, posted to `/exchange`. Account state from `clearinghouseState`. Network from `--hl-network` (testnet unless `--allow-mainnet`).

Keys from env: `KEEPER_PK` (Elysium sender, keeper and reporter role), `AGENT_PK` (hypercore venue only). Never log a key.

Logging: every intent read, every venue request (full payload before signing for hypercore), every result and report tx hash.

## Web

`web/`: Vite, TypeScript, viem, pnpm. No framework is required; keep it small.

- Network: Elysium testnet. Contract addresses from `web/src/deployments.json` (written by the deploy script).
- Wallet: injected EIP-1193 wallet (EIP-6963 discovery), or a burner key kept in localStorage for demos.
- **Firm view:** create an account (trader, core account, rules with sensible defaults, assets picked from Hyperliquid's `meta`), list accounts with status and equity, fund the payout escrow (mint tUSDC if owner, transfer), halt, withdraw escrow when Closed.
- **Trader view:** pick an account. Card: status, equity, start, floor, daily floor, target and progress, paid out, owed. Freshness: EL1Read state, height, age, snapshot age, fresh or not, refreshed every second. Order ticket: asset, side, size, market (FrontendMarket with slippage bound from Hyperliquid's mid) or limit, reduce-only. Orders table from `orders()`: kind, asset, side, size, price, result, fill. Payout button.
- Prices and sizes are converted with string decimal math to 1e8 integers, never floats.
- Design: dark, Inter for text, system monospace for numbers, spacing scale 4, 8, 12, 16, 24, 32, 48; radius 8 containers, 6 buttons, 4 inputs; colors as CSS custom properties. Layout starts at 375 px wide.
- All copy plain and literal.
