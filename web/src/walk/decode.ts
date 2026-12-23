// Loads one transaction of the walkthrough from the chain and turns it into plain lines: who
// sent it, the function and its arguments with units, each event, gas and fee, block and time.
// Nothing here is hardcoded per transaction: everything comes from the transaction, its receipt,
// its block and contract reads at that block. No DOM and no store, so a test can run it.

import { decodeEventLog, decodeFunctionData, type Abi, type Address, type Hex, type Log } from "viem";
import { erc20Abi } from "../abi/erc20";
import { propAccountAbi } from "../abi/IPropAccount";
import { propFirmAbi } from "../abi/IPropFirm";
import { reportedStateAbi } from "../abi/IReportedState";
import { publicClient } from "../chain";
import { formatBps, formatDecimal, formatInt, formatUsd, fromE8 } from "../decimal";
import { CLOSE_REASONS, resultName, shortAddr, TIF_NAMES } from "../format";

export type Role = "Trader" | "Keeper" | "Firm" | "Other";

export type Field = { label: string; value: string };

export type EventLine = {
  name: string;
  /** One plain sentence on what the event says. */
  text: string;
};

/** The order a placeOrder call asked for, as the ticket shows it. */
export type PlacedOrder = {
  asset: number;
  isBuy: boolean;
  limitPx: bigint;
  sz: bigint;
  reduceOnly: boolean;
  tif: number;
};

export type TxInfo = {
  hash: Hex;
  from: Address;
  to: Address | null;
  role: Role;
  contract: "PropFirm" | "PropAccount" | "ReportedState" | "contract";
  fn: string;
  args: Field[];
  events: EventLine[];
  status: "success" | "reverted";
  gasUsed: bigint;
  gasPrice: bigint;
  feeWei: bigint;
  /** Fee in HYPE as an exact decimal string. */
  fee: string;
  block: bigint;
  /** Unix ms of the block. */
  timeMs: number;
  /** "2026-12-20 14:03:22 UTC". */
  time: string;
  order?: PlacedOrder;
};

export type TxContext = {
  propFirm: Address;
  account: Address;
  assetName: (id: number) => string;
};

const lower = (a: string | null | undefined): string => (a ?? "").toLowerCase();

export function utcTime(ms: number): string {
  return new Date(ms).toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

/** Wei to HYPE, exact. */
export function formatHype(wei: bigint): string {
  return formatDecimal(wei, 18);
}

const px = (v: bigint): string => fromE8(v, true);
const sz = (v: bigint): string => fromE8(v);
const yesNo = (b: boolean): string => (b ? "yes" : "no");
const tifName = (t: number): string => TIF_NAMES[t] ?? String(t);
const asset = (id: number, ctx: TxContext): string => `${ctx.assetName(id)} (asset ${id})`;

function argFields(fn: string, args: readonly unknown[], ctx: TxContext): Field[] {
  const a = args as readonly never[];
  switch (fn) {
    case "createAccount": {
      const [trader, core, rules, assets] = a as unknown as [
        Address,
        Address,
        {
          maxLeverageX100: number;
          maxDrawdownBps: number;
          dailyLossBps: number;
          profitTargetBps: number;
          profitShareBps: number;
          maxOrderNotional: bigint;
          maxCoreAgeMs: number;
          maxStateAgeMs: number;
        },
        readonly number[],
      ];
      return [
        { label: "trader", value: trader },
        { label: "coreAccount", value: core },
        { label: "maxLeverage", value: `${formatDecimal(BigInt(rules.maxLeverageX100), 2)}x` },
        { label: "maxDrawdown", value: formatBps(rules.maxDrawdownBps) },
        { label: "dailyLoss", value: formatBps(rules.dailyLossBps) },
        { label: "profitTarget", value: formatBps(rules.profitTargetBps) },
        { label: "profitShare", value: formatBps(rules.profitShareBps) },
        { label: "maxOrderNotional", value: formatUsd(rules.maxOrderNotional) },
        { label: "maxCoreAge", value: `${formatInt(rules.maxCoreAgeMs)} ms` },
        { label: "maxStateAge", value: `${formatInt(rules.maxStateAgeMs)} ms` },
        { label: "assets", value: assets.map((id) => asset(id, ctx)).join(", ") },
      ];
    }
    case "placeOrder": {
      const [id, isBuy, limitPx, size, reduceOnly, tif] = a as unknown as [number, boolean, bigint, bigint, boolean, number];
      return [
        { label: "asset", value: asset(id, ctx) },
        { label: "side", value: isBuy ? "buy" : "sell" },
        { label: "limitPx", value: tif === 4 ? `${px(limitPx)} (slippage bound)` : px(limitPx) },
        { label: "sz", value: `${sz(size)} ${ctx.assetName(id)}` },
        { label: "reduceOnly", value: yesNo(reduceOnly) },
        { label: "tif", value: `${tifName(tif)} (${tif})` },
      ];
    }
    case "cancelOrder": {
      const [id, oid] = a as unknown as [number, bigint];
      return [
        { label: "asset", value: asset(id, ctx) },
        { label: "oid", value: oid.toString() },
      ];
    }
    case "reportResult": {
      const [nonce, result, oid, filledSz, avgPx, note] = a as unknown as [bigint, number, bigint, bigint, bigint, string];
      return [
        { label: "nonce", value: nonce.toString() },
        { label: "result", value: `${resultName(result)} (${result})` },
        { label: "oid", value: oid.toString() },
        { label: "filledSz", value: sz(filledSz) },
        { label: "avgPx", value: px(avgPx) },
        { label: "note", value: note === "" ? "(empty)" : `"${note}"` },
      ];
    }
    case "report": {
      const [core, equity, notional, positions, asOfMs] = a as unknown as [Address, bigint, bigint, number, bigint];
      return [
        { label: "coreAccount", value: core },
        { label: "equity", value: formatUsd(equity) },
        { label: "notional", value: formatUsd(notional) },
        { label: "positions", value: String(positions) },
        { label: "asOfMs", value: `${asOfMs.toString()} (${utcTime(Number(asOfMs))})` },
      ];
    }
    default:
      return args.map((v, i) => ({ label: `arg ${i}`, value: typeof v === "bigint" ? v.toString() : String(v) }));
  }
}

function eventText(name: string, args: Record<string, unknown>, ctx: TxContext): string {
  const b = (k: string): bigint => args[k] as bigint;
  const n = (k: string): number => Number(args[k]);
  const s = (k: string): string => String(args[k]);
  switch (name) {
    case "AccountCreated":
      return `PropFirm created account ${shortAddr(s("account"))} for trader ${shortAddr(s("trader"))} over HyperCore account ${shortAddr(s("coreAccount"))}.`;
    case "Activated":
      return `The account is Active. Start equity ${formatUsd(b("startEquity"))}, HyperCore height ${formatInt(b("coreHeight"))}.`;
    case "OrderIntent": {
      const side = args.isBuy ? "buy" : "sell";
      const kind = n("tif") === 4 ? `market, slippage bound ${px(b("limitPx"))}` : `limit ${px(b("limitPx"))}, ${tifName(n("tif"))}`;
      const ro = args.reduceOnly ? ", reduce only" : "";
      return `Order intent ${b("nonce").toString()}: ${side} ${sz(b("sz"))} ${ctx.assetName(n("asset"))}, ${kind}${ro}. EL1Read HyperCore height ${formatInt(b("coreHeight"))}.`;
    }
    case "OrderResult": {
      const r = n("result");
      const note = s("note") ? ` Note: "${s("note")}".` : "";
      const oid = b("oid") > 0n ? `, HyperCore oid ${b("oid").toString()}` : "";
      if (r === 2) return `Intent ${b("nonce").toString()} filled: ${sz(b("filledSz"))} at ${px(b("avgPx"))}${oid}.${note}`;
      return `Intent ${b("nonce").toString()} is ${resultName(r)} (${r})${oid}.${note}`;
    }
    case "CancelIntent":
      return `Cancel intent ${b("nonce").toString()}: cancel HyperCore order ${b("oid").toString()} on ${ctx.assetName(n("asset"))}.`;
    case "CloseAll": {
      const reason = CLOSE_REASONS[n("reason")] ?? `reason ${n("reason")}`;
      return `Close-all intent ${b("nonce").toString()}, reason ${n("reason")} (${reason}). Equity ${formatUsd(b("equity"))}, HyperCore height ${formatInt(b("coreHeight"))}.`;
    }
    case "Closed":
      return `The account is Closed. Final equity ${formatUsd(b("equity"))}, HyperCore height ${formatInt(b("coreHeight"))}.`;
    case "Reported":
      return `Snapshot of HyperCore account ${shortAddr(s("coreAccount"))}: equity ${formatUsd(b("equity"))}, notional ${formatUsd(b("notional"))}, ${n("positions")} position${n("positions") === 1 ? "" : "s"}, as of ${utcTime(Number(b("asOfMs")))}. EL1Read HyperCore height ${formatInt(b("coreHeight"))}.`;
    case "DayRolled":
      return `A new day ${b("day").toString()} started. Day start equity ${formatUsd(b("dayStartEquity"))}.`;
    case "Passed":
      return `The evaluation is passed at equity ${formatUsd(b("equity"))}.`;
    case "PaidOut":
      return `Paid ${formatUsd(b("amount"))} to trader ${shortAddr(s("trader"))}.`;
    case "EscrowWithdrawn":
      return `The firm withdrew ${formatUsd(b("amount"))} from the escrow.`;
    case "Transfer":
      return `Token transfer of ${formatUsd(b("value"))} from ${shortAddr(s("from"))} to ${shortAddr(s("to"))}.`;
    default:
      return Object.entries(args)
        .map(([k, v]) => `${k} ${typeof v === "bigint" ? v.toString() : String(v)}`)
        .join(", ");
  }
}

const transferAbi = [
  {
    type: "event",
    name: "Transfer",
    inputs: [
      { name: "from", type: "address", indexed: true },
      { name: "to", type: "address", indexed: true },
      { name: "value", type: "uint256", indexed: false },
    ],
  },
] as const;

const eventAbis: readonly Abi[] = [propAccountAbi, propFirmAbi, reportedStateAbi, transferAbi];

export function decodeLog(log: Log, ctx: TxContext): EventLine {
  for (const abi of eventAbis) {
    try {
      const d = decodeEventLog({ abi, data: log.data, topics: log.topics });
      const args = (d.args ?? {}) as Record<string, unknown>;
      const name = d.eventName ?? "event";
      return { name, text: eventText(name, args, ctx) };
    } catch {
      // try the next ABI
    }
  }
  return { name: "Log", text: `Log from ${shortAddr(log.address)} that this page does not decode.` };
}

const callAbis: readonly [TxInfo["contract"], Abi][] = [
  ["PropAccount", propAccountAbi],
  ["PropFirm", propFirmAbi],
  ["ReportedState", reportedStateAbi],
  ["contract", erc20Abi],
];

/** The roles at a block: the account's trader, the firm's owner and its keeper. */
async function rolesAt(ctx: TxContext, block: bigint): Promise<{ trader: Address | null; firm: Address; keeper: Address }> {
  const [trader, firm, keeper] = await Promise.all([
    publicClient
      .readContract({ address: ctx.account, abi: propAccountAbi, functionName: "trader", blockNumber: block })
      .catch(() => null),
    publicClient.readContract({ address: ctx.propFirm, abi: propFirmAbi, functionName: "firm", blockNumber: block }),
    publicClient.readContract({ address: ctx.propFirm, abi: propFirmAbi, functionName: "keeper", blockNumber: block }),
  ]);
  return { trader, firm, keeper };
}

export async function loadTx(hash: Hex, ctx: TxContext): Promise<TxInfo> {
  const [tx, receipt] = await Promise.all([publicClient.getTransaction({ hash }), publicClient.getTransactionReceipt({ hash })]);
  const [block, roles] = await Promise.all([
    publicClient.getBlock({ blockNumber: receipt.blockNumber }),
    rolesAt(ctx, receipt.blockNumber),
  ]);

  const from = tx.from;
  const role: Role =
    lower(from) === lower(roles.trader)
      ? "Trader"
      : lower(from) === lower(roles.keeper)
        ? "Keeper"
        : lower(from) === lower(roles.firm)
          ? "Firm"
          : "Other";

  let contract: TxInfo["contract"] = "contract";
  let fn = tx.input.slice(0, 10);
  let args: Field[] = [];
  let order: PlacedOrder | undefined;
  for (const [name, abi] of callAbis) {
    try {
      const d = decodeFunctionData({ abi, data: tx.input });
      contract = name;
      fn = d.functionName;
      const list = (d.args ?? []) as readonly unknown[];
      args = argFields(fn, list, ctx);
      if (fn === "placeOrder") {
        const [a, isBuy, limitPx, size, reduceOnly, tif] = list as [number, boolean, bigint, bigint, boolean, number];
        order = { asset: a, isBuy, limitPx, sz: size, reduceOnly, tif };
      }
      break;
    } catch {
      // try the next ABI
    }
  }

  const gasPrice = receipt.effectiveGasPrice;
  const feeWei = receipt.gasUsed * gasPrice;
  const timeMs = Number(block.timestamp) * 1000;
  return {
    hash,
    from,
    to: tx.to ?? null,
    role,
    contract,
    fn,
    args,
    events: receipt.logs.map((l) => decodeLog(l, ctx)),
    status: receipt.status,
    gasUsed: receipt.gasUsed,
    gasPrice,
    feeWei,
    fee: formatHype(feeWei),
    block: receipt.blockNumber,
    timeMs,
    time: utcTime(timeMs),
    ...(order ? { order } : {}),
  };
}
