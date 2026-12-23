// The walkthrough's scenarios: real transactions of the demo accounts on Elysium testnet, in the
// order they happened. Hashes come from scripts/out/txs.json; the keeper's ReportedState.report
// transactions were found with eth_getLogs on the Reported event of each HyperCore account.
// Everything the card shows about a transaction (sender, arguments, events, gas, block) is read
// from the chain when the step opens; the text here says what happened and why, and
// src/walk/chain.test.ts checks it against the chain.

import type { Address, Hex } from "viem";
import type { Role } from "./decode";

/** Boxes of the flow strip. */
export type Node = "trader" | "firm" | "account" | "el1" | "state" | "keeper" | "core";

/** One directed move along an edge of the flow strip, as "from>to". */
export type Hop =
  | "trader>account"
  | "firm>account"
  | "account>el1"
  | "account>state"
  | "account>keeper"
  | "keeper>account"
  | "keeper>core"
  | "core>keeper"
  | "keeper>state";

export type PanelId =
  | "markets"
  | "chart"
  | "book"
  | "ticket"
  | "account"
  | "bottom"
  | "feed"
  | "firm-facts"
  | "firm-create"
  | "firm-accounts";

export type Tab = "positions" | "orders" | "history" | "activity" | "rules";

export type Step = {
  /** The transaction this step shows. A step without one is a summary. */
  tx?: Hex;
  /** Who sent it and which function it called, as checked against the chain. */
  who?: Role;
  fn?: string;
  /** A short label, used in the step bar's tooltips. */
  title: string;
  /** The one sentence the card shows in large type. */
  say: string;
  /** The longer explanation, folded under the sentence. */
  text?: string;
  /** The last step of a scenario: the card shows what to do next. */
  end?: boolean;
  /** Up to three panels shown through the veil; the first is the main one. */
  panels: PanelId[];
  /** A `data-walk` part inside the first panel: the arrow points at it, the rest of the panel is dimmed. */
  part?: string;
  /** The bottom panel's tab to show. */
  tab?: Tab;
  /** Moves lit in the flow strip, in order. */
  hops: Hop[];
  /** A button on a summary step. */
  action?: { label: string; note: string; desk: string; account: Address };
};

export type Scenario = {
  id: string;
  title: string;
  /** One line on the picker card. */
  blurb: string;
  desk: string;
  account: Address;
  asset: number;
  /** Names of the desk's asset ids, used until the desk's Hyperliquid metadata has loaded. */
  assetNames: Record<number, string>;
  steps: Step[];
};

const PLACE: Hop[] = ["trader>account", "account>el1", "account>state", "account>keeper"];
const CANCEL: Hop[] = ["trader>account", "account>el1", "account>keeper"];
const RESULT: Hop[] = ["keeper>core", "keeper>account"];
const REPORT: Hop[] = ["core>keeper", "keeper>state"];
const SYNC: Hop[] = ["keeper>account", "account>el1", "account>state"];
const CREATE: Hop[] = ["firm>account"];
const HALT: Hop[] = ["firm>account", "account>el1", "account>state", "account>keeper"];

const EL1_NOTE = "EL1Read is an undocumented Elysium precompile that returns HyperCore data; its behaviour may change.";

/** Account 4 on the HyperCore desk runs with a live keeper. */
export const LIVE_ACCOUNT: Address = "0xf14111A2209238d43f12608f6101113A99154814";

const hypercoreNames: Record<number, string> = { 0: "SOL", 3: "BTC", 4: "ETH", 135: "HYPE" };
const paperNames: Record<number, string> = { 0: "BTC", 1: "ETH", 5: "SOL" };

const realAccount: Scenario = {
  id: "hypercore",
  title: "A real HyperCore account",
  blurb: "A buy, a limit order and a cancel on a real HyperCore account, then the firm stops the account.",
  desk: "hypercore",
  account: "0xf29f2949d629F37581710634Df81Fa068ECd66b2",
  asset: 4,
  assetNames: hypercoreNames,
  steps: [
    {
      tx: "0xb89e7df5e27d3cdd6160e6f8e4b9459befb558f758a1ec9758134b0b19a081c4",
      say: "The firm opens an account for the trader, funded with 1,985 USDC on HyperCore.",
      who: "Firm",
      fn: "createAccount",
      title: "The firm creates the account",
      text: "The firm calls PropFirm.createAccount with the trader, the HyperCore testnet account it funded with 1,985 USDC, and the rules: a 10% drawdown floor, a 5% daily loss floor, at most 1,000 USD an order and 5x leverage. The new PropAccount starts Pending and takes no orders until the keeper has reported the HyperCore account.",
      panels: ["firm-accounts", "firm-create"],
      part: "account-0xf29f2949d629f37581710634df81fa068ecd66b2",
      hops: CREATE,
    },
    {
      tx: "0x521dfb704d32b6084afe32c9d26e6d4d763781f66808c9c2de818dc3a74b99d1",
      say: "The keeper tells the contract how much the HyperCore account holds.",
      who: "Keeper",
      fn: "report",
      title: "The keeper reports the HyperCore account",
      text: `The keeper reads the account's clearinghouse state from Hyperliquid testnet and posts it to ReportedState: equity 1,985 USD, no positions. ReportedState stamps the snapshot with the HyperCore height and time from EL1Read. ${EL1_NOTE}`,
      panels: ["feed", "account"],
      part: "snapshot",
      hops: REPORT,
    },
    {
      tx: "0x672fb229e111ddfaa2e4a49f9bde8f8b8c08934339e7bbb5218f00dbff10a921",
      say: "The data is fresh, so the contract opens the account for trading.",
      who: "Keeper",
      fn: "sync",
      title: "sync() turns the account Active",
      text: "sync() reads the latest snapshot from ReportedState and checks that it and EL1Read are fresh. The account was Pending, so it becomes Active with a start equity of 1,985 USD, and the drawdown floor and daily loss floor are set from that number.",
      panels: ["account", "feed"],
      part: "status",
      hops: SYNC,
    },
    {
      tx: "0xf2dc3804ed0e977ef16d7f98b6fd8c9bef79c82f7cbf00d8c30b3fab097d1121",
      say: "The trader buys 0.1 ETH. The contract checks every rule before it lets the order out.",
      who: "Trader",
      fn: "placeOrder",
      title: "The trader places an order",
      text: "A market buy of 0.1 ETH with a slippage bound of 1,482.2. Before it emits anything, the contract checks the firm's rules: ETH is allowed, the order is under 1,000 USD, leverage stays under 5x, EL1Read is fresh and the snapshot is under 10 s old. Then it emits an OrderIntent that carries the HyperCore height from EL1Read.",
      panels: ["ticket", "account", "feed"],
      part: "ticket-checks",
      hops: PLACE,
    },
    {
      tx: "0x45a81eeacf70a5107eb5e8d486741a853b6320af9649cd918765fa59a2977aab",
      say: "The order fills on HyperCore at 1,468.99.",
      who: "Keeper",
      fn: "reportResult",
      title: "HyperCore fills the order",
      text: "The keeper saw the OrderIntent and sent the order to HyperCore with its trade-only agent key, which can trade the account but cannot withdraw from it. HyperCore filled 0.1 ETH at 1,468.99 as order 67579275825, and the keeper writes that result back with reportResult.",
      panels: ["bottom", "account", "chart"],
      part: "order-1",
      tab: "history",
      hops: RESULT,
    },
    {
      tx: "0x1d9f63210d1ad148ad3d5fda49c39513f0bcde10409fb6c61b2b7ad9ac4d3b34",
      say: "The trader places a limit buy at 1,400, under the market.",
      who: "Trader",
      fn: "placeOrder",
      title: "A limit order under the market",
      text: "A limit buy of 0.01 ETH at 1,400, good till cancelled (Gtc). The same checks run, and the contract emits OrderIntent 2.",
      panels: ["ticket", "book", "chart"],
      part: "ticket-form",
      hops: PLACE,
    },
    {
      tx: "0x45116670cfc80334bc2d70ce81e0f2f9c5c27c50514be30699be1037d216311d",
      say: "The limit order waits on the HyperCore order book.",
      who: "Keeper",
      fn: "reportResult",
      title: "The order rests on HyperCore",
      text: "HyperCore accepted the order and it rests on the book as order 67579293403. The keeper reports result 1, resting.",
      panels: ["bottom", "book"],
      part: "order-2",
      tab: "orders",
      hops: RESULT,
    },
    {
      tx: "0xb83c216afde15cbfbf727090acb3db6adb30ad8c2c99f04f65e229e52fce0521",
      say: "The trader cancels it. Cancels need no checks because they remove risk.",
      who: "Trader",
      fn: "cancelOrder",
      title: "The trader cancels it",
      text: "cancelOrder accepts only the trader and only while the account is Active. It runs no freshness or risk checks, because a cancel removes risk, and emits a CancelIntent for HyperCore order 67579293403.",
      panels: ["bottom", "ticket"],
      part: "order-2",
      tab: "orders",
      hops: CANCEL,
    },
    {
      tx: "0xcaf6ccf027f52ebc3b15e68477adcb368b90dabe4e309f157ebe730d3fc143ac",
      say: "The keeper removes the order from HyperCore.",
      who: "Keeper",
      fn: "reportResult",
      title: "The keeper cancels it on HyperCore",
      text: "The keeper sent the cancel to HyperCore and reports the cancel intent, nonce 3, as done.",
      panels: ["bottom"],
      part: "order-3",
      tab: "history",
      hops: RESULT,
    },
    {
      tx: "0x4abf497b0b446ae35a8f3f0c4d3be5f1046c509c54fddc043dd98394b536a5aa",
      say: "The contract records the order as cancelled.",
      who: "Keeper",
      fn: "reportResult",
      title: "The limit order is marked cancelled",
      text: "Then it reports the limit order itself, nonce 2, as cancelled (result 4). No order is open now, and the 0.1 ETH long is still held.",
      panels: ["bottom", "account"],
      part: "order-2",
      tab: "history",
      hops: RESULT,
    },
    {
      tx: "0x38d67ed98ffac4a9df613cc914e7f7b7acb4f162e91655636c0f57a4198f8401",
      say: "The trader places the same limit order again.",
      who: "Trader",
      fn: "placeOrder",
      title: "Another resting order",
      text: "The trader places the same limit buy again: 0.01 ETH at 1,400, Gtc. It passes the checks and becomes OrderIntent 4.",
      panels: ["ticket", "book"],
      part: "ticket-form",
      hops: PLACE,
    },
    {
      tx: "0x42bb03db3f8117c12a8b70f445ccdea22d3dd9c94649c0120894f5404301230a",
      say: "It waits on the book. The account also holds the 0.1 ETH it bought.",
      who: "Keeper",
      fn: "reportResult",
      title: "It rests on HyperCore",
      text: "HyperCore accepted it as order 67579317547. The account now holds a 0.1 ETH long and one resting order.",
      panels: ["bottom", "book"],
      part: "order-4",
      tab: "orders",
      hops: RESULT,
    },
    {
      tx: "0x10e08ae8d8d907cd4918ee1b682325061685454b62c7a30a086533df8b0cfa3c",
      say: "The firm stops the account. The contract accepts no more orders.",
      who: "Firm",
      fn: "halt",
      title: "The firm halts the account",
      text: "The firm can stop an account at any time with halt(). The account moves to Closing and emits CloseAll with reason 3, halted by the firm. From now on it takes no orders, and the keeper has to cancel every order and close every position on HyperCore.",
      panels: ["account", "bottom", "feed"],
      part: "status",
      tab: "orders",
      hops: HALT,
    },
    {
      tx: "0xb1d4042617580d91f67407b5bb51e7530ccb415c07861540973a0b34615814c6",
      say: "The keeper cancels the open order and sells the ETH on HyperCore.",
      who: "Keeper",
      fn: "reportResult",
      title: "The keeper flattens the HyperCore account",
      text: "The keeper cancelled the resting order and sent a close order that sold the 0.1 ETH long on HyperCore. It reports the close-all intent, nonce 5, as done: 1 order cancelled, 1 close order sent, 0 positions left.",
      panels: ["bottom", "account"],
      part: "order-5",
      tab: "history",
      hops: RESULT,
    },
    {
      tx: "0x6495ebafeabaeb93b24cbe6a473758bb659026acfaa0107aec08efd2a9d27b04",
      say: "The contract records the open order as cancelled.",
      who: "Keeper",
      fn: "reportResult",
      title: "The resting order is marked cancelled",
      text: "The limit order the keeper cancelled, nonce 4, is reported as cancelled (result 4).",
      panels: ["bottom"],
      part: "order-4",
      tab: "history",
      hops: RESULT,
    },
    {
      tx: "0xb5a26b2ea55518278e6c0c5e981181f4156a7b9e307f2c0407c56d67440d6308",
      say: "The account holds nothing, so the contract marks it Closed.",
      who: "Keeper",
      fn: "confirmClosed",
      title: "The account is Closed",
      text: "confirmClosed() accepts only the keeper. It checks that the latest snapshot is fresh and shows no positions and no notional, then sets the account Closed. Final equity is 1,984.89 USD, which is what the HyperCore account holds.",
      panels: ["account", "feed"],
      part: "status",
      hops: SYNC,
    },
    {
      title: "What account 3 did",
      say: "From the firm's halt to Closed took 18 seconds. The HyperCore account ended with 1,984.89 USDC.",
      end: true,
      text: "Account 3 traded a real HyperCore testnet account only through its contract: one market buy filled on HyperCore, two limit orders rested, and the firm's halt closed it. From the halt to Closed took 18 seconds by block time, and the HyperCore account ended flat with 1,984.89 USDC.",
      panels: ["account", "bottom", "feed"],
      tab: "history",
      hops: [],
      action: {
        label: "Open account 4 live",
        note: "Account 4 runs live on a real HyperCore testnet account now.",
        desk: "hypercore",
        account: LIVE_ACCOUNT,
      },
    },
  ],
};

const drawdown: Scenario = {
  id: "drawdown",
  title: "A rule closes an account",
  blurb: "The fee on the first trade breaks the loss limit, and the contract closes the account.",
  desk: "paper",
  account: "0xb8a46451fb4089ba1d71f7b3f23e1215CA688Cd3",
  asset: 0,
  assetNames: paperNames,
  steps: [
    {
      tx: "0xef9e00115b987e46f7ab314266785f23a1fa3292859149a7f875efac9e6b2f0c",
      say: "The firm opens a test account with a very tight loss limit of 0.01%.",
      who: "Firm",
      fn: "createAccount",
      title: "The firm creates a strict account",
      text: "The firm creates account 2 on the paper desk with a drawdown floor of 0.01%. With a start equity of 100,000 USD the floor will be 99,990, so the fee on one trade is enough to break it.",
      panels: ["firm-accounts", "firm-create"],
      part: "account-0xb8a46451fb4089ba1d71f7b3f23e1215ca688cd3",
      hops: CREATE,
    },
    {
      tx: "0xa8e9393c15d0be428969d311a04f07d1d89a640fbb296fa772f0a5c435c4b9db",
      say: "The keeper reports 100,000 USD on the simulated account.",
      who: "Keeper",
      fn: "report",
      title: "The keeper reports the account",
      text: `On the paper desk the keeper runs a simulated HyperCore account that fills against Hyperliquid mainnet's live order book. It posts that account's state to ReportedState: equity 100,000 USD, no positions, stamped with the HyperCore height from EL1Read. ${EL1_NOTE}`,
      panels: ["feed", "account"],
      part: "snapshot",
      hops: REPORT,
    },
    {
      tx: "0x94b2647d2fcdf6a254c33cd0e03bd1a0a2c6e464b860eab84686e0397ebe0e25",
      say: "The account opens. It will close if equity falls under 99,990 USD.",
      who: "Keeper",
      fn: "sync",
      title: "sync() turns the account Active",
      text: "The account becomes Active with a start equity of 100,000 USD. Its drawdown floor is now 99,990 USD.",
      panels: ["account", "feed"],
      part: "floor",
      hops: SYNC,
    },
    {
      tx: "0xed25885376ab2730cd0fa8f8e370cc30be06fb5e3bcaa9e3aa72255b2fe8e496",
      say: "The trader buys 0.9 BTC. Every check passes.",
      who: "Trader",
      fn: "placeOrder",
      title: "The trader buys 0.9 BTC",
      text: "A market buy of 0.9 BTC with a slippage bound of 45,218. It is under the 50,000 USD order limit and under 5x leverage, equity is above both floors, and EL1Read and the snapshot are fresh, so the contract emits OrderIntent 1.",
      panels: ["ticket", "account", "feed"],
      part: "ticket-checks",
      hops: PLACE,
    },
    {
      tx: "0x86b6cbfe39c546ad080a365ad529f3c001a0a7cdee7f361a4205ad0df759e32f",
      say: "The order fills at 44,757.16.",
      who: "Keeper",
      fn: "reportResult",
      title: "The order fills",
      text: "The paper venue filled 0.9 BTC at an average price of 44,757.16 against Hyperliquid mainnet's book. The keeper reports the fill with reportResult.",
      panels: ["bottom", "account"],
      part: "order-1",
      tab: "history",
      hops: RESULT,
    },
    {
      tx: "0xa99658e93a476ef72b4f8658b91dee034378e88669a467880cedd8de232479a3",
      say: "The trading fee alone takes equity to 99,986.23, under the limit.",
      who: "Keeper",
      fn: "report",
      title: "Equity is reported under the floor",
      text: "The keeper's next report shows equity of 99,986.23 USD with one position of 40,285.80 USD notional. The taker fee alone has taken equity under the 99,990 floor.",
      panels: ["account", "feed"],
      part: "equity",
      hops: REPORT,
    },
    {
      tx: "0x05bf2f8786212e4683ecdc1e68058db1687fdf8d3d75e186db8f16158b9c1458",
      say: "The contract sees the broken limit and starts closing the account.",
      who: "Keeper",
      fn: "sync",
      title: "sync() starts the close",
      text: "Anyone can call sync(); the keeper did here. It compares the reported equity, 99,986.23, with the floor of 99,990, moves the account to Closing and emits CloseAll with reason 1, drawdown floor.",
      panels: ["account", "bottom"],
      part: "floor",
      tab: "history",
      hops: SYNC,
    },
    {
      tx: "0x7809c8db3236a270d29fa2da670d79f02bb8265abe017f2ac1b33475c0984566",
      say: "The keeper sells the BTC.",
      who: "Keeper",
      fn: "reportResult",
      title: "The keeper closes the position",
      text: "The keeper sent a close order for the 0.9 BTC long and reports the close-all intent, nonce 2, as done: 0 orders cancelled, 1 close order sent, 0 positions left.",
      panels: ["bottom", "account"],
      part: "order-2",
      tab: "history",
      hops: RESULT,
    },
    {
      tx: "0x4b13d651d7d8eecf898c23347fa112de1acff3992e4b29401498b861f1ce8f52",
      say: "The account holds nothing, so the contract marks it Closed.",
      who: "Keeper",
      fn: "confirmClosed",
      title: "The account is Closed",
      text: "confirmClosed() checks that the latest snapshot is fresh and flat, then sets the account Closed. Final equity is 99,971.70 USD, after two taker fees and the price move between the buy and the close.",
      panels: ["account", "feed"],
      part: "status",
      hops: SYNC,
    },
    {
      title: "What the floor did",
      say: "A broken rule closed the account in 24 seconds. The firm did not have to act.",
      end: true,
      text: "The floor was 99,990 USD, 0.01% under the start equity. One buy and its fee took equity to 99,986.23; the keeper reported it, sync() started the close, and the keeper flattened the account and confirmed it. From the reported fill to Closed took 24 seconds by block time.",
      panels: ["account", "bottom"],
      tab: "history",
      hops: [],
    },
  ],
};

const oneTrade: Scenario = {
  id: "trade",
  title: "One trade",
  blurb: "A buy, a limit order, a cancel and a sell, each checked by the contract.",
  desk: "paper",
  account: "0x7C4572c0C90d9a8513856687D4cf64F9c25F121F",
  asset: 0,
  assetNames: paperNames,
  steps: [
    {
      tx: "0x8ea370a30940d48f277cab869633eea2174ae4ec84d83316f19433f04edc617c",
      say: "The firm opens an account with 100,000 USD on the simulated venue.",
      who: "Firm",
      fn: "createAccount",
      title: "The firm creates the account",
      text: "The firm creates account 1 for the trader over a paper HyperCore account. The rules: a 10% drawdown floor, a 5% daily loss floor, at most 50,000 USD an order, 5x leverage, an 8% profit target and an 80% profit share. BTC, ETH and SOL are allowed.",
      panels: ["firm-accounts", "firm-create"],
      part: "account-0x7c4572c0c90d9a8513856687d4cf64f9c25f121f",
      hops: CREATE,
    },
    {
      tx: "0x6866bcae807550d4ef4d967acbd3c38cac16383e9d40012db79379de67469562",
      say: "The data is fresh, so the contract opens the account for trading.",
      who: "Keeper",
      fn: "sync",
      title: "sync() turns the account Active",
      text: `The keeper has reported the paper account's equity to ReportedState, and sync() reads it. The snapshot and EL1Read are fresh, so the account becomes Active with a start equity of 100,000 USD. ${EL1_NOTE}`,
      panels: ["account", "feed"],
      part: "status",
      hops: SYNC,
    },
    {
      tx: "0xdfe20b937dfe09f08d99b177eec9e1a82b0415343fef066f31a1c90a222d9a1d",
      say: "The trader buys 0.2 BTC. The contract checks every rule first.",
      who: "Trader",
      fn: "placeOrder",
      title: "The trader places an order",
      text: "A market buy of 0.2 BTC with a slippage bound of 45,193 (FrontendMarket). The contract checks the asset, the order size, leverage, both floors and freshness, then emits OrderIntent 1 with the HyperCore height from EL1Read.",
      panels: ["ticket", "account", "feed"],
      part: "ticket-checks",
      hops: PLACE,
    },
    {
      tx: "0xbe789fe85894dcb326456406a6ecaf45327e0b61f41fda824748f35628acac38",
      say: "The order fills at 44,735.",
      who: "Keeper",
      fn: "reportResult",
      title: "The order fills",
      text: "The keeper sent the order to the paper venue, which filled 0.2 BTC at 44,735 against Hyperliquid mainnet's book. The keeper reports the fill with reportResult.",
      panels: ["bottom", "account"],
      part: "order-1",
      tab: "history",
      hops: RESULT,
    },
    {
      tx: "0xe276d80874430773c467c219454d5d9dd197efd2f958c2d9afe27e544b9ba175",
      say: "The keeper reports the new equity: 99,996.17 USD.",
      who: "Keeper",
      fn: "report",
      title: "The keeper reports the new equity",
      text: "Two seconds later the keeper posts a new snapshot: equity 99,996.17 USD with one position of 8,947.20 USD notional. Every risk check reads this snapshot, so the keeper keeps posting one every few seconds.",
      panels: ["feed", "account"],
      part: "snapshot",
      hops: REPORT,
    },
    {
      tx: "0x3003428795e1242a12996d2fc1822651034ec00cb27cbb6127fa889450738e5b",
      say: "The trader places a limit buy at 40,000, under the market.",
      who: "Trader",
      fn: "placeOrder",
      title: "A limit order under the market",
      text: "A limit buy of 0.1 BTC at 40,000, good till cancelled (Gtc). It passes the same checks and becomes OrderIntent 2.",
      panels: ["ticket", "book"],
      part: "ticket-form",
      hops: PLACE,
    },
    {
      tx: "0x2ef355019eb587351adf0edb9431edf551083232a3d020e630b8ef0ae5d57f10",
      say: "The order waits on the book.",
      who: "Keeper",
      fn: "reportResult",
      title: "The order rests",
      text: "40,000 is under the market, so the order rests on the book. The keeper reports result 1, resting.",
      panels: ["bottom", "book"],
      part: "order-2",
      tab: "orders",
      hops: RESULT,
    },
    {
      tx: "0xcadc6cb65f92343259bf0ab58aea79712631f4cb9a2b3f8545db2051e314afc7",
      say: "The trader cancels it.",
      who: "Trader",
      fn: "cancelOrder",
      title: "The trader cancels it",
      text: "cancelOrder runs no freshness or risk checks, because a cancel removes risk. It emits CancelIntent 3 for order 2.",
      panels: ["bottom", "ticket"],
      part: "order-2",
      tab: "orders",
      hops: CANCEL,
    },
    {
      tx: "0x34e4d194838d485d7b6459f930eaf8695e65aee31c2e11d3bdb33baef8a7038a",
      say: "The keeper removes it from the book.",
      who: "Keeper",
      fn: "reportResult",
      title: "The cancel is done",
      text: "The keeper cancelled the order on the venue and reports the cancel intent, nonce 3, as done.",
      panels: ["bottom"],
      part: "order-3",
      tab: "history",
      hops: RESULT,
    },
    {
      tx: "0x0dfda5ab49bb43ba04d97b3ff2de24585ae8b19bcfdcc98ffe81a028d613798b",
      say: "The contract records it as cancelled.",
      who: "Keeper",
      fn: "reportResult",
      title: "The limit order is marked cancelled",
      text: "Then it reports the limit order, nonce 2, as cancelled (result 4).",
      panels: ["bottom"],
      part: "order-2",
      tab: "history",
      hops: RESULT,
    },
    {
      tx: "0xc9d96ef58c8b7e655eedffaa264f661d0769b60b366d06d3a550d767eac5012c",
      say: "The trader sells the 0.2 BTC. Orders that only reduce a position skip the checks, so a trader can always get out.",
      who: "Trader",
      fn: "placeOrder",
      title: "The trader sells the position",
      text: "A reduce-only market sell of 0.2 BTC with a slippage bound of 44,309. Reduce-only orders skip the asset, freshness and risk checks, so a trader can always exit, even when the keeper's snapshot is stale.",
      panels: ["ticket", "bottom"],
      part: "ticket-checks",
      tab: "positions",
      hops: PLACE,
    },
    {
      tx: "0x144b69e54f69a16f3700994dad306dac8cf9da35276da1b1346baca91666ab7a",
      say: "The sell fills at 44,762.",
      who: "Keeper",
      fn: "reportResult",
      title: "The sell fills",
      text: "The paper venue filled the 0.2 BTC sell at 44,762. The position is closed.",
      panels: ["bottom", "account"],
      part: "order-4",
      tab: "history",
      hops: RESULT,
    },
    {
      tx: "0xaab781cfc9a378ed8e2f906a2b1afe53178ed7ba4f6ae884ca8251d7cc41ed4d",
      say: "The account holds no position and has 99,997.35 USD.",
      who: "Keeper",
      fn: "report",
      title: "The keeper reports the account flat",
      text: "The next snapshot shows no positions and equity of 99,997.35 USD after fees.",
      panels: ["account", "feed"],
      part: "equity",
      hops: REPORT,
    },
    {
      title: "What the trade did",
      say: "A 5.40 USD price gain and 8.05 USD in fees. Every order went through the contract.",
      end: true,
      text: "The trader bought 0.2 BTC at 44,735 and sold it at 44,762. The price gain was 5.40 USD and the fees were about 8.05 USD, so equity ended at 99,997.35 from 100,000. Every order passed the contract's checks before the keeper sent it.",
      panels: ["account", "bottom"],
      tab: "history",
      hops: [],
    },
  ],
};

/** A tour of the screen on account 4, live: no transactions. */
const screen: Scenario = {
  id: "screen",
  title: "The screen",
  blurb: "What each panel shows, on account 4, which trades a real HyperCore testnet account now.",
  desk: "hypercore",
  account: LIVE_ACCOUNT,
  asset: 3,
  assetNames: hypercoreNames,
  steps: [
    {
      title: "Markets",
      say: "These are the markets this account is allowed to trade, with live HyperCore prices.",
      text: "The firm picks the allowed assets when it opens the account. The contract refuses an order on any other asset, unless the order only reduces a position.",
      panels: ["markets"],
      hops: [],
    },
    {
      title: "Chart and order book",
      say: "The price chart and the order book come straight from Hyperliquid.",
      text: "The chart also draws this account's fills and resting orders. Click a price in the book to put it in the order ticket.",
      panels: ["chart", "book"],
      hops: [],
    },
    {
      title: "Order ticket",
      say: "Before you send an order, the ticket shows each rule the contract will check, and whether it passes.",
      text: "The checks run in the same order as in the contract: the sender is the trader, the account is Active, the asset is allowed, the data is fresh, equity is above both loss limits, the order is under the size limit and leverage stays under the limit. Only the trader's wallet can send.",
      panels: ["ticket"],
      part: "ticket-checks",
      hops: PLACE,
    },
    {
      title: "Account",
      say: "The account's equity, and how far it is from each loss limit.",
      text: "Equity under the drawdown floor or the daily loss floor closes the account. Reaching the profit target makes the trader's share payable.",
      panels: ["account"],
      part: "floor",
      hops: [],
    },
    {
      title: "Rules",
      say: "The rules were fixed when the firm opened the account. Nobody can change them later.",
      text: "Positions come from the HyperCore account. Orders, history and activity come from the contract on Elysium.",
      panels: ["bottom"],
      tab: "rules",
      hops: [],
    },
    {
      title: "Freshness",
      say: "The contract refuses new orders when the HyperCore data is too old.",
      text: `It reads HyperCore's height and data age from EL1Read, and the account's equity from the keeper's last report. ${EL1_NOTE}`,
      panels: ["feed"],
      part: "el1",
      hops: SYNC,
    },
    {
      title: "Firm page",
      say: "On the Firm page the firm opens accounts, sees all of them and can stop one.",
      panels: ["firm-accounts", "firm-create"],
      hops: CREATE,
    },
    {
      title: "Next",
      say: "That is the screen. Watch a scenario to see real transactions step by step.",
      end: true,
      panels: ["account", "ticket"],
      hops: [],
    },
  ],
};

export const SCENARIOS: Scenario[] = [screen, realAccount, drawdown, oneTrade];

/** The transaction whose block a step shows: its own, or the last one before it. */
export function stateTx(sc: Scenario, i: number): Hex | undefined {
  for (let j = Math.min(i, sc.steps.length - 1); j >= 0; j--) {
    const t = sc.steps[j]?.tx;
    if (t) return t;
  }
  return undefined;
}
