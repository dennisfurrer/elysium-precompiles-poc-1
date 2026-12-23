// The Rules tab of the bottom panel: the account's rules in plain words with their values, the
// allowed assets, and the addresses involved.

import { h } from "../../dom";
import { formatBps, formatDecimal, formatInt, formatUsd } from "../../decimal";
import type { AccountData } from "../../reads";
import { assetName } from "../../store";
import { addrLink, coreLink, kvRow } from "./ui";

export function rulesView(d: AccountData, keeper: string | null): HTMLElement {
  const r = d.rules;
  const active = d.status !== 0 && d.startEquity !== 0n;
  const lev = `${formatDecimal(BigInt(r.maxLeverageX100), 2)}x`;
  const rules = h(
    "div",
    { class: "kvg" },
    kvRow("Max leverage", lev, `Open notional plus a new order's notional may be at most ${lev} the equity.`),
    kvRow(
      "Max drawdown",
      active ? `${formatBps(r.maxDrawdownBps)}, floor ${formatUsd(d.floor)}` : formatBps(r.maxDrawdownBps),
      "The account starts closing when equity falls to the start equity minus this share.",
    ),
    kvRow(
      "Daily loss",
      active ? `${formatBps(r.dailyLossBps)}, today ${formatUsd(d.dailyFloor)}` : formatBps(r.dailyLossBps),
      "The account starts closing when equity falls this far below the equity at the start of the day (UTC).",
    ),
    kvRow(
      "Profit target",
      r.profitTargetBps === 0 ? "none" : active ? `${formatBps(r.profitTargetBps)}, at ${formatUsd(d.target)}` : formatBps(r.profitTargetBps),
      "The evaluation passes when equity reaches the start equity plus this share. Payouts need a passed evaluation.",
    ),
    kvRow("Profit share", formatBps(r.profitShareBps), "The trader's share of profit above the start equity."),
    kvRow("Max order notional", formatUsd(r.maxOrderNotional), "Largest notional (limit price times size) of one order that adds risk."),
    kvRow("Max EL1Read age", `${formatInt(r.maxCoreAgeMs)} ms`, "Orders that add risk need EL1Read's HyperCore data to be at most this old."),
    kvRow("Max state age", `${formatInt(r.maxStateAgeMs)} ms`, "Orders that add risk need the account snapshot to be at most this much older than EL1Read's HyperCore time."),
  );
  const assets = h(
    "div",
    { class: "rules-assets" },
    d.allowedAssets.length
      ? d.allowedAssets.map((id) => h("span", { class: "rules-asset" }, h("b", null, assetName(id)), h("span", { class: "num faint" }, String(id))))
      : h("span", { class: "faint" }, "No assets"),
  );
  const roles = h(
    "div",
    { class: "kvg" },
    kvRow("PropAccount", addrLink(d.address)),
    kvRow("Trader", addrLink(d.trader)),
    kvRow("Firm", addrLink(d.firm)),
    kvRow("Keeper", keeper ? addrLink(keeper) : "-"),
    kvRow("Core account", coreLink(d.coreAccount)),
    kvRow("Payout token", addrLink(d.payoutToken)),
  );
  return h(
    "div",
    { class: "rules" },
    h("div", { class: "rules-col" }, h("div", { class: "sec-label" }, "Rules"), rules),
    h(
      "div",
      { class: "rules-col" },
      h("div", { class: "sec-label" }, "Allowed assets"),
      assets,
      h("p", { class: "note" }, "Reduce-only orders may close any asset and skip the freshness and risk checks."),
      h("div", { class: "sec-label rules-gap" }, "Addresses"),
      roles,
    ),
  );
}
