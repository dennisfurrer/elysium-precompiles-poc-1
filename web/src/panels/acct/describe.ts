// Plain words for a PropAccount event and its decoded values.

import { formatInt, formatUsd, fromE8 } from "../../decimal";
import { CLOSE_REASONS, TIF_NAMES, resultName } from "../../format";
import { assetName } from "../../store";
import type { AcctEvent } from "./events";

const big = (v: unknown): bigint => (typeof v === "bigint" ? v : typeof v === "number" ? BigInt(v) : 0n);
const num = (v: unknown): number => Number(big(v));

export type Described = { title: string; detail: string; tone: "" | "ok" | "warn" | "crit" | "info" };

export function describeEvent(e: AcctEvent): Described {
  const a = e.args;
  switch (e.name) {
    case "OrderIntent": {
      const side = a.isBuy ? "Buy" : "Sell";
      const tif = TIF_NAMES[num(a.tif)] ?? String(a.tif);
      return {
        title: `Order intent #${big(a.nonce).toString()}`,
        detail: `${side} ${fromE8(big(a.sz), true)} ${assetName(num(a.asset))} at limit ${fromE8(big(a.limitPx), true)}, ${tif}${a.reduceOnly ? ", reduce only" : ""}. EL1Read height ${formatInt(big(a.coreHeight))}.`,
        tone: "",
      };
    }
    case "CancelIntent":
      return {
        title: `Cancel intent #${big(a.nonce).toString()}`,
        detail: `Cancel HyperCore order ${big(a.oid).toString()} on ${assetName(num(a.asset))}.`,
        tone: "",
      };
    case "CloseAll":
      return {
        title: `Close all #${big(a.nonce).toString()}`,
        detail: `Reason: ${CLOSE_REASONS[num(a.reason)] ?? String(a.reason)}. Equity ${formatUsd(big(a.equity))}. EL1Read height ${formatInt(big(a.coreHeight))}.`,
        tone: "crit",
      };
    case "OrderResult": {
      const r = num(a.result);
      const filled = big(a.filledSz);
      const parts = [`Result ${resultName(r)}`];
      if (filled > 0n) parts.push(`filled ${fromE8(filled, true)} at ${fromE8(big(a.avgPx), true)}`);
      if (big(a.oid) > 0n) parts.push(`HyperCore order ${big(a.oid).toString()}`);
      const note = typeof a.note === "string" && a.note ? ` Note: ${a.note}` : "";
      return {
        title: `Result for #${big(a.nonce).toString()}`,
        detail: `${parts.join(", ")}.${note}`,
        tone: r === 2 ? "ok" : r === 3 ? "crit" : r === 1 ? "info" : "",
      };
    }
    case "Activated":
      return {
        title: "Account activated",
        detail: `Start equity ${formatUsd(big(a.startEquity))}. EL1Read height ${formatInt(big(a.coreHeight))}.`,
        tone: "ok",
      };
    case "DayRolled":
      return { title: "New trading day", detail: `Day ${big(a.day).toString()}, day start equity ${formatUsd(big(a.dayStartEquity))}.`, tone: "" };
    case "Passed":
      return { title: "Evaluation passed", detail: `Equity ${formatUsd(big(a.equity))} reached the profit target.`, tone: "ok" };
    case "Closed":
      return { title: "Account closed", detail: `Flat at equity ${formatUsd(big(a.equity))}.`, tone: "crit" };
    case "PaidOut":
      return { title: "Payout", detail: `${formatUsd(big(a.amount))} paid to the trader at equity ${formatUsd(big(a.equity))}.`, tone: "ok" };
    case "EscrowWithdrawn":
      return { title: "Escrow withdrawn", detail: `The firm took back ${formatUsd(big(a.amount))} of escrow.`, tone: "" };
    default:
      return { title: e.name, detail: "", tone: "" };
  }
}
