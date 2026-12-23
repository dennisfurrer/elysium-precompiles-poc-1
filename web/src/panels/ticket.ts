// Panel "ticket": the order ticket. Buy or sell, market or limit, size with quick percentages of
// the largest allowed size, limit price, slippage, TIF, reduce only. Shows the order's notional,
// the resulting leverage, a live list of every check PropAccount.placeOrder makes before it emits
// an intent (in the contract's order), and the exact contract call. "Check" simulates; the submit
// button simulates and sends, both through runTx.
//
// placeOrder checks, in order (contracts/src/PropAccount.sol):
//   onlyTrader; status Active; 1 <= tif <= 4; sz > 0 and limitPx > 0;
//   then, unless reduce only: asset allowed; fresh (EL1Read state Fresh, not halted,
//   EL1Read age <= maxCoreAgeMs, a snapshot exists, snapshot age <= maxStateAgeMs);
//   equity > floor; equity > daily floor; notional <= maxOrderNotional;
//   (open notional + notional) * 100 <= equity * maxLeverageX100.

import "./ticket.css";
import { isAddressEqual } from "viem";
import { propAccountAbi } from "../abi/IPropAccount";
import { publicClient } from "../chain";
import { formatDecimal, formatInt, formatUsd, fromE8, marketLimitPx, notionalMicro, roundPerpPx, roundSizeDown, toE8 } from "../decimal";
import { clear, clearMessage, h, message, setText } from "../dom";
import type { ErrorContext } from "../errors";
import { TIF_NAMES, el1StateName, shortAddr, statusName } from "../format";
import type { PerpAsset } from "../hl";
import type { PanelHandle } from "../shell/panel";
import { assetInfo, assetName, isReplay, midOf, on, setAsset, store } from "../store";
import { runTx } from "../tx";
import { networkLabel } from "./market/fmt";
import { netPosition } from "./market/position";

type Side = "buy" | "sell";
type Kind = "market" | "limit";

export type TicketFill = { asset: number; isBuy: boolean; sz?: string; px?: string; tif?: number; reduceOnly?: boolean };

/** What the form describes, worked out without floats. */
type Calc = {
  info?: PerpAsset;
  midE8?: bigint;
  isBuy: boolean;
  tif: number;
  reduceOnly: boolean;
  limitPx?: bigint;
  sz?: bigint;
  notional?: bigint;
  /** Why the order cannot be built yet. */
  problem?: string;
  /** Notes about rounding. */
  notes: string[];
};

type Check = { name: string; state: "ok" | "fail" | "skip" | "unknown"; value: string; limit: string };

const ICON_OK = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.2l2.3 2.3 4.7-4.9" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
const ICON_FAIL = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
const ICON_SKIP = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 6h6" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';

const lev = (x100: bigint): string => `${formatDecimal(x100, 2, { minDecimals: 2 })}x`;

export function mount(p: PanelHandle): void {
  let side: Side = "buy";
  let kind: Kind = "market";
  let limitTif = 2; // Gtc
  let pxTouched = false;
  let pxAsset: number | null = null;
  let sending = false;

  // --- controls

  const buyBtn = h("button", { class: "tk-side-btn buy", type: "button", "aria-pressed": "true" }, "Buy");
  const sellBtn = h("button", { class: "tk-side-btn sell", type: "button", "aria-pressed": "false" }, "Sell");
  const sideSeg = h("div", { class: "tk-side", role: "group", "aria-label": "Side" }, buyBtn, sellBtn);

  const marketBtn = h("button", { type: "button", "aria-pressed": "true" }, "Market");
  const limitBtn = h("button", { type: "button", "aria-pressed": "false" }, "Limit");
  const kindSeg = h("div", { class: "tk-kind", role: "group", "aria-label": "Order type" }, marketBtn, limitBtn);

  const midVal = h("span", { class: "num" }, "-");
  const maxVal = h("span", { class: "num" }, "-");
  const info = h("div", { class: "tk-info" }, h("span", null, h("i", null, "Mid "), midVal), h("span", null, h("i", null, "Max size "), maxVal));

  const pxIn = h("input", { class: "num", inputmode: "decimal", autocomplete: "off", placeholder: "0.0", "aria-label": "Limit price" });
  const midBtn = h("button", { class: "tk-suffix-btn", type: "button", title: "Set to the mid" }, "Mid");
  const pxField = h("div", { class: "tk-field" }, h("label", { class: "tk-label" }, "Limit price (USD)"), h("div", { class: "tk-input" }, pxIn, midBtn));

  const szIn = h("input", { class: "num", inputmode: "decimal", autocomplete: "off", placeholder: "0.0", "aria-label": "Size" });
  const szUnit = h("span", { class: "tk-unit" }, "");
  const pctBtns = [25, 50, 75, 100].map((pct) => h("button", { class: "tk-pct", type: "button", "data-pct": String(pct) }, `${pct}%`));
  const szHint = h("div", { class: "tk-hint" });
  const szField = h(
    "div",
    { class: "tk-field" },
    h("label", { class: "tk-label" }, "Size"),
    h("div", { class: "tk-input" }, szIn, szUnit),
    h("div", { class: "tk-pcts" }, pctBtns),
    szHint,
  );

  const slipIn = h("input", { class: "num", inputmode: "decimal", autocomplete: "off", value: "1", "aria-label": "Slippage" });
  const slipHint = h("div", { class: "tk-hint" });
  const slipField = h(
    "div",
    { class: "tk-field" },
    h("label", { class: "tk-label" }, "Slippage"),
    h("div", { class: "tk-input" }, slipIn, h("span", { class: "tk-unit" }, "%")),
    slipHint,
  );

  const tifBtns: [number, HTMLButtonElement][] = [
    [2, h("button", { type: "button", title: "Good til cancelled" }, "Gtc")],
    [1, h("button", { type: "button", title: "Add liquidity only (post only)" }, "Alo")],
    [3, h("button", { type: "button", title: "Immediate or cancel" }, "Ioc")],
  ];
  const tifField = h(
    "div",
    { class: "tk-field" },
    h("span", { class: "tk-label" }, "Time in force"),
    h("div", { class: "seg small tk-tif" }, tifBtns.map(([, b]) => b)),
  );

  const roIn = h("input", { type: "checkbox" });
  const roField = h("label", { class: "tk-check" }, roIn, h("span", null, "Reduce only"));

  const sumNotional = h("span", { class: "num" }, "-");
  const sumPx = h("span", { class: "num" }, "-");
  const sumLevNow = h("span", { class: "num" }, "-");
  const sumLev = h("span", { class: "num" }, "-");
  const sumPos = h("span", { class: "num" }, "-");
  const sumRow = (k: string, v: HTMLElement) => h("div", { class: "tk-sum-row" }, h("span", null, k), v);
  const summary = h(
    "div",
    { class: "tk-sum" },
    sumRow("Order price", sumPx),
    sumRow("Notional", sumNotional),
    sumRow("Position", sumPos),
    sumRow("Leverage now", sumLevNow),
    sumRow("Leverage after", sumLev),
  );

  const checksVerdict = h("span", { class: "tk-verdict" });
  const checksList = h("ol", { class: "tk-checks-list" });
  const checks = h(
    "div",
    { class: "tk-checks", "data-walk": "ticket-checks" },
    h("div", { class: "tk-block-head" }, h("span", null, "Contract checks"), checksVerdict),
    checksList,
  );

  const callPre = h("pre", { class: "tk-call-code" });
  const call = h("details", { class: "tk-call", "data-walk": "ticket-call" }, h("summary", null, "Contract call"), callPre);

  const checkBtn = h("button", { class: "btn", type: "button" }, "Check");
  const submitBtn = h("button", { class: "btn buy tk-submit", type: "submit", "data-walk": "ticket-submit" }, "Buy");
  const out = h("div", { class: "msg" });

  const form = h(
    "form",
    { class: "tk", "data-walk": "ticket-form", novalidate: true },
    sideSeg,
    kindSeg,
    info,
    pxField,
    szField,
    slipField,
    tifField,
    roField,
    summary,
    h("div", { class: "tk-actions" }, checkBtn, submitBtn),
    out,
    checks,
    call,
  );
  p.body.append(form);

  // --- working out the order

  const position = () => (store.asset === null ? null : netPosition(store.orders, store.asset));

  /** In replay there is no live mid: a market order shown by the walkthrough carries its bound from the chain. */
  let replayBound: { asset: number; px: string } | null = null;

  function orderPx(c: { info?: PerpAsset; midE8?: bigint; isBuy: boolean }): { px?: bigint; problem?: string; note?: string } {
    if (!c.info) return { problem: "Select a market." };
    if (kind === "market") {
      if (c.midE8 === undefined && isReplay() && replayBound && replayBound.asset === store.asset) {
        return { px: toE8(replayBound.px), note: "Price bound as sent on chain." };
      }
      if (c.midE8 === undefined) return { problem: isReplay() ? "No live mid in replay." : `No mid for ${c.info.name} yet.` };
      try {
        const px = marketLimitPx(c.midE8, slipIn.value.trim() || "0", c.isBuy, c.info.szDecimals);
        return { px };
      } catch (e) {
        return { problem: e instanceof Error ? e.message : String(e) };
      }
    }
    const s = pxIn.value.trim();
    if (s === "") return { problem: "Enter a limit price." };
    try {
      // a limit price is rounded away from the market: down for buys, up for sells
      const raw = toE8(s, c.isBuy ? "down" : "up");
      const px = roundPerpPx(raw, c.info.szDecimals, c.isBuy ? "down" : "up");
      return { px, note: px !== raw ? `Price rounded to ${fromE8(px, true)} (HyperCore price rules).` : undefined };
    } catch (e) {
      return { problem: e instanceof Error ? e.message : String(e) };
    }
  }

  function calc(): Calc {
    const asset = store.asset;
    const i = asset === null ? undefined : assetInfo(asset);
    const m = asset === null ? undefined : midOf(asset);
    let midE8: bigint | undefined;
    try {
      midE8 = m ? toE8(m) : undefined;
    } catch {
      midE8 = undefined;
    }
    const isBuy = side === "buy";
    const c: Calc = { info: i, midE8, isBuy, tif: kind === "market" ? 4 : limitTif, reduceOnly: roIn.checked, notes: [] };
    const px = orderPx(c);
    if (px.note) c.notes.push(px.note);
    if (px.px !== undefined) c.limitPx = px.px;
    else c.problem = px.problem;
    if (i) {
      const s = szIn.value.trim();
      if (s === "") c.problem ??= "Enter a size.";
      else {
        try {
          const raw = toE8(s);
          const sz = roundSizeDown(raw, i.szDecimals);
          if (sz !== raw) c.notes.push(`Size rounded down to ${fromE8(sz, true)} (${i.szDecimals} decimals).`);
          if (sz === 0n) c.problem ??= `Size rounds to zero at ${i.szDecimals} decimals.`;
          else c.sz = sz;
        } catch (e) {
          c.problem ??= e instanceof Error ? e.message : String(e);
        }
      }
    }
    if (c.limitPx !== undefined && c.sz !== undefined) c.notional = notionalMicro(c.limitPx, c.sz);
    return c;
  }

  /** Largest size the order notional limit and the leverage limit allow at `px`, 1e8. */
  function maxSize(c: Calc, px: bigint | undefined): bigint | null {
    const d = store.data;
    if (!d || !c.info || px === undefined || px <= 0n) return null;
    if (c.reduceOnly) {
      const pos = position();
      if (!pos || (pos.szE8 > 0n) === c.isBuy) return 0n;
      return roundSizeDown(pos.szE8 < 0n ? -pos.szE8 : pos.szE8, c.info.szDecimals);
    }
    const snap = d.freshness.snap;
    const byLev = snap.equity > 0n ? (snap.equity * BigInt(d.rules.maxLeverageX100)) / 100n - snap.notional : 0n;
    let room = d.rules.maxOrderNotional < byLev ? d.rules.maxOrderNotional : byLev;
    if (room < 0n) room = 0n;
    return roundSizeDown((room * 10_000_000_000n) / px, c.info.szDecimals);
  }

  function checklist(c: Calc): Check[] {
    const d = store.data;
    const list: Check[] = [];
    const unknown = (name: string, value = "no account data"): Check => ({ name, state: "unknown", value, limit: "" });
    const conn = store.conn;

    // onlyTrader
    if (!d) list.push(unknown("Wallet is the trader", store.account ? "loading" : "no account selected"));
    else {
      const ok = !!conn && isAddressEqual(conn.address, d.trader);
      list.push({ name: "Wallet is the trader", state: ok ? "ok" : "fail", value: conn ? shortAddr(conn.address) : "no wallet", limit: shortAddr(d.trader) });
    }
    // status
    if (!d) list.push(unknown("Account is Active"));
    else list.push({ name: "Account is Active", state: d.status === 1 ? "ok" : "fail", value: statusName(d.status), limit: "Active" });
    // tif, size, price
    {
      const ok = c.sz !== undefined && c.sz > 0n && c.limitPx !== undefined && c.limitPx > 0n && c.tif >= 1 && c.tif <= 4;
      const v = ok ? `${TIF_NAMES[c.tif] ?? c.tif}, size and price set` : (c.problem ?? "incomplete");
      list.push({ name: "Order fields valid", state: ok ? "ok" : "fail", value: v, limit: "size > 0, price > 0" });
    }

    const skipNames = ["Asset allowed", "EL1Read fresh", "Account state fresh", "Equity above floor", "Equity above daily floor", "Order notional", "Leverage after order"];
    if (c.reduceOnly) {
      for (const name of skipNames) list.push({ name, state: "skip", value: "skipped for reduce only", limit: "" });
      return list;
    }
    if (!d) {
      for (const name of skipNames) list.push(unknown(name));
      return list;
    }
    const r = d.rules;
    const snap = d.freshness.snap;

    // asset allowed
    if (store.asset === null) list.push(unknown("Asset allowed", "no market selected"));
    else {
      const ok = d.allowedAssets.includes(store.asset);
      list.push({ name: "Asset allowed", state: ok ? "ok" : "fail", value: `${assetName(store.asset)} (${store.asset})`, limit: d.allowedAssets.map(assetName).join(", ") || "none" });
    }
    // EL1Read
    {
      const e = store.el1;
      const state = e ? e.state : d.freshness.coreState;
      const halted = e ? e.halted : d.freshness.halted;
      const age = e ? e.ageMs : d.freshness.coreAgeMs;
      const ok = state === 0n && halted === 0n && age <= BigInt(r.maxCoreAgeMs);
      list.push({
        name: "EL1Read fresh",
        state: ok ? "ok" : "fail",
        value: `${el1StateName(state)}${halted !== 0n ? ", halted" : ""}, ${formatInt(age)} ms`,
        limit: `Fresh, ${formatInt(r.maxCoreAgeMs)} ms`,
      });
    }
    // account state
    {
      const has = snap.asOfMs !== 0n;
      const age = d.freshness.stateAgeMs;
      const ok = has && age <= BigInt(r.maxStateAgeMs);
      list.push({ name: "Account state fresh", state: ok ? "ok" : "fail", value: has ? `${formatInt(age)} ms` : "never reported", limit: `${formatInt(r.maxStateAgeMs)} ms` });
    }
    // floors
    list.push({ name: "Equity above floor", state: snap.equity > d.floor ? "ok" : "fail", value: formatUsd(snap.equity), limit: `> ${formatUsd(d.floor)}` });
    list.push({ name: "Equity above daily floor", state: snap.equity > d.dailyFloor ? "ok" : "fail", value: formatUsd(snap.equity), limit: `> ${formatUsd(d.dailyFloor)}` });
    // notional
    if (c.notional === undefined) list.push({ name: "Order notional", state: "unknown", value: "-", limit: `<= ${formatUsd(r.maxOrderNotional)}` });
    else list.push({ name: "Order notional", state: c.notional <= r.maxOrderNotional ? "ok" : "fail", value: formatUsd(c.notional), limit: `<= ${formatUsd(r.maxOrderNotional)}` });
    // leverage
    {
      const limit = `<= ${lev(BigInt(r.maxLeverageX100))}`;
      if (c.notional === undefined) list.push({ name: "Leverage after order", state: "unknown", value: "-", limit });
      else {
        const total = snap.notional + c.notional;
        const ok = snap.equity > 0n && total * 100n <= snap.equity * BigInt(r.maxLeverageX100);
        const v = snap.equity > 0n ? lev((total * 100n) / snap.equity) : "no equity";
        list.push({ name: "Leverage after order", state: ok ? "ok" : "fail", value: v, limit });
      }
    }
    return list;
  }

  // --- rendering

  function fmtSz(v: bigint, i: PerpAsset): string {
    return formatDecimal(v, 8, { group: true, minDecimals: Math.min(i.szDecimals, 8) });
  }

  function prefillPx(force: boolean): void {
    if (kind !== "limit") return;
    if (!force && pxTouched && pxAsset === store.asset) return;
    const asset = store.asset;
    const i = asset === null ? undefined : assetInfo(asset);
    const m = asset === null ? undefined : midOf(asset);
    if (!i || !m) return;
    try {
      const px = roundPerpPx(toE8(m), i.szDecimals, side === "buy" ? "down" : "up");
      pxIn.value = fromE8(px);
      pxAsset = asset;
    } catch {
      // leave the field as it is
    }
  }

  function sendBlock(): string | null {
    if (isReplay()) return "Replay: read only";
    if (!store.account) return "Select an account";
    if (!store.data) return "Loading account";
    if (store.asset === null) return "Select a market";
    if (!store.conn) return "Connect a wallet to trade";
    if (!isAddressEqual(store.conn.address, store.data.trader)) return "Wallet is not the trader";
    return null;
  }

  function render(): void {
    const asset = store.asset;
    const i = asset === null ? undefined : assetInfo(asset);
    const name = i?.name ?? "";
    p.setSub(name ? `${name}, ${networkLabel(store.desk)}` : networkLabel(store.desk));

    buyBtn.setAttribute("aria-pressed", String(side === "buy"));
    sellBtn.setAttribute("aria-pressed", String(side === "sell"));
    marketBtn.setAttribute("aria-pressed", String(kind === "market"));
    limitBtn.setAttribute("aria-pressed", String(kind === "limit"));
    tifBtns.forEach(([t, b]) => b.setAttribute("aria-pressed", String(t === limitTif)));
    pxField.hidden = kind !== "limit";
    tifField.hidden = kind !== "limit";
    slipField.hidden = kind !== "market";
    setText(szUnit, name);
    form.classList.toggle("is-sell", side === "sell");

    const c = calc();
    setText(midVal, c.midE8 !== undefined ? fromE8(c.midE8, true) : isReplay() ? "live only" : "-");

    const pxForMax = c.limitPx ?? c.midE8;
    const mx = maxSize(c, pxForMax);
    setText(maxVal, mx !== null && i ? `${fmtSz(mx, i)} ${name}` : "-");
    pctBtns.forEach((b) => (b.disabled = mx === null || mx === 0n));

    setText(szHint, c.notes.join(" "));
    setText(
      slipHint,
      kind === "market" && c.limitPx !== undefined && c.midE8 !== undefined
        ? `Sent as FrontendMarket with limit ${fromE8(c.limitPx, true)}, mid ${side === "buy" ? "+" : "-"} ${slipIn.value.trim() || "0"}%.`
        : "",
    );

    // summary
    const d = store.data;
    setText(sumPx, c.limitPx !== undefined ? `${fromE8(c.limitPx, true)}${kind === "market" ? " (bound)" : ""}` : "-");
    setText(sumNotional, c.notional !== undefined ? formatUsd(c.notional) : "-");
    const pos = position();
    setText(sumPos, pos && i ? `${pos.szE8 > 0n ? "Long" : "Short"} ${fmtSz(pos.szE8 < 0n ? -pos.szE8 : pos.szE8, i)} at ${fromE8(pos.entryE8, true)}` : "None");
    if (d && d.freshness.snap.equity > 0n) {
      const snap = d.freshness.snap;
      setText(sumLevNow, lev((snap.notional * 100n) / snap.equity));
      if (c.notional !== undefined && !c.reduceOnly) {
        const after = ((snap.notional + c.notional) * 100n) / snap.equity;
        setText(sumLev, `${lev(after)} of ${lev(BigInt(d.rules.maxLeverageX100))}`);
        sumLev.className = `num ${after <= BigInt(d.rules.maxLeverageX100) ? "" : "down"}`;
      } else {
        setText(sumLev, c.reduceOnly ? "not checked" : "-");
        sumLev.className = "num";
      }
    } else {
      setText(sumLevNow, "-");
      setText(sumLev, "-");
      sumLev.className = "num";
    }

    // checks
    const list = checklist(c);
    const fails = list.filter((x) => x.state === "fail").length;
    const unknowns = list.filter((x) => x.state === "unknown").length;
    if (fails > 0) {
      setText(checksVerdict, `${fails} ${fails === 1 ? "check fails" : "checks fail"}`);
      checksVerdict.className = "tk-verdict down";
    } else if (unknowns > 0) {
      setText(checksVerdict, "Incomplete");
      checksVerdict.className = "tk-verdict dim";
    } else {
      setText(checksVerdict, "All checks pass");
      checksVerdict.className = "tk-verdict up";
    }
    clear(
      checksList,
      list.map((x) => {
        const mark = h("span", { class: `tk-mark ${x.state}` });
        mark.innerHTML = x.state === "ok" ? ICON_OK : x.state === "fail" ? ICON_FAIL : ICON_SKIP;
        return h(
          "li",
          { class: `tk-check-row ${x.state}` },
          mark,
          h("span", { class: "tk-check-name" }, x.name),
          h("span", { class: "tk-check-val num" }, x.value, x.limit ? h("i", null, ` / ${x.limit}`) : null),
        );
      }),
    );

    // contract call
    const target = store.account ? shortAddr(store.account) : "account";
    const line = (k: string, v: string, note?: string) => `  ${k.padEnd(11)}${v}${note ? `  // ${note}` : ""}`;
    setText(
      callPre,
      [
        `PropAccount(${target}).placeOrder(`,
        line("asset", asset !== null ? String(asset) : "-", asset !== null ? assetName(asset) : undefined),
        line("isBuy", String(c.isBuy)),
        line("limitPx", c.limitPx !== undefined ? c.limitPx.toString() : "-", c.limitPx !== undefined ? `${fromE8(c.limitPx, true)} x 1e8` : undefined),
        line("sz", c.sz !== undefined ? c.sz.toString() : "-", c.sz !== undefined ? `${fromE8(c.sz, true)} x 1e8` : undefined),
        line("reduceOnly", String(c.reduceOnly)),
        line("tif", String(c.tif), TIF_NAMES[c.tif]),
        ")",
      ].join("\n"),
    );

    // buttons
    const block = sendBlock();
    submitBtn.className = `btn tk-submit ${side === "buy" ? "buy" : "sell"}`;
    submitBtn.disabled = sending || block !== null;
    setText(submitBtn, block ?? `${side === "buy" ? "Buy" : "Sell"} ${name}`);
    checkBtn.disabled = sending || isReplay() || !store.account || !store.data;
    form.classList.toggle("is-replay", isReplay());
  }

  function callArgs(c: Calc): readonly [number, boolean, bigint, bigint, boolean, number] | null {
    if (store.asset === null || c.limitPx === undefined || c.sz === undefined) return null;
    return [store.asset, c.isBuy, c.limitPx, c.sz, c.reduceOnly, c.tif] as const;
  }

  const ctx = (): ErrorContext => {
    const d = store.data;
    return {
      maxCoreAgeMs: d ? BigInt(d.rules.maxCoreAgeMs) : undefined,
      maxStateAgeMs: d ? BigInt(d.rules.maxStateAgeMs) : undefined,
      maxLeverageX100: d ? BigInt(d.rules.maxLeverageX100) : undefined,
      assetName,
    };
  };

  function submit(checkOnly: boolean): void {
    if (isReplay()) {
      message(out, "info", "Replay: read only. Go back to live to send orders.");
      return;
    }
    const c = calc();
    const args = callArgs(c);
    const account = store.account;
    if (!args || !account) {
      message(out, "error", c.problem ?? "Select an account and a market.");
      return;
    }
    const callInfo = {
      address: account,
      functionName: "placeOrder",
      args: { asset: args[0], isBuy: args[1], limitPx: args[2].toString(), sz: args[3].toString(), reduceOnly: args[4], tif: args[5] },
      tifName: TIF_NAMES[args[5]],
      from: store.conn?.address ?? null,
      checkOnly,
    };
    console.log("placeOrder call", callInfo);
    sending = true;
    render();
    void runTx({
      out,
      ctx: ctx(),
      checkOnly,
      simulate: async (from) =>
        (
          await publicClient.simulateContract({
            account: from,
            address: account,
            abi: propAccountAbi,
            functionName: "placeOrder",
            args,
          })
        ).request,
      okText: () => "Simulation passed: the contract accepts this order now.",
      send: (req, conn) => {
        console.log("placeOrder request", req);
        return conn.client.writeContract(req);
      },
    }).finally(() => {
      sending = false;
      render();
    });
  }

  // --- events

  const setSide = (s: Side) => {
    if (side === s) return;
    side = s;
    if (!pxTouched) prefillPx(true);
    render();
  };
  buyBtn.addEventListener("click", () => setSide("buy"));
  sellBtn.addEventListener("click", () => setSide("sell"));
  const setKind = (k: Kind) => {
    if (kind === k) return;
    kind = k;
    if (k === "limit" && (pxIn.value.trim() === "" || pxAsset !== store.asset)) prefillPx(true);
    render();
  };
  marketBtn.addEventListener("click", () => setKind("market"));
  limitBtn.addEventListener("click", () => setKind("limit"));
  tifBtns.forEach(([t, b]) =>
    b.addEventListener("click", () => {
      limitTif = t;
      render();
    }),
  );
  midBtn.addEventListener("click", () => {
    pxTouched = false;
    prefillPx(true);
    render();
  });
  pxIn.addEventListener("input", () => {
    pxTouched = true;
    pxAsset = store.asset;
    clearMessage(out);
    render();
  });
  [szIn, slipIn].forEach((el) =>
    el.addEventListener("input", () => {
      clearMessage(out);
      render();
    }),
  );
  roIn.addEventListener("change", render);
  pctBtns.forEach((b) =>
    b.addEventListener("click", () => {
      const c = calc();
      const i = c.info;
      const mx = maxSize(c, c.limitPx ?? c.midE8);
      if (!i || mx === null) return;
      const pct = BigInt(b.dataset.pct ?? "100");
      const sz = roundSizeDown((mx * pct) / 100n, i.szDecimals);
      szIn.value = sz > 0n ? fromE8(sz) : "";
      render();
    }),
  );
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    submit(false);
  });
  checkBtn.addEventListener("click", () => submit(true));

  // book clicks and the walkthrough fill the form
  window.addEventListener("ticket:fill", (e) => {
    const d = (e as CustomEvent<TicketFill>).detail;
    if (!d || typeof d.asset !== "number") return;
    if (d.asset !== store.asset) setAsset(d.asset);
    side = d.isBuy ? "buy" : "sell";
    if (d.tif === 4) kind = "market";
    else if (d.tif === 1 || d.tif === 2 || d.tif === 3) {
      kind = "limit";
      limitTif = d.tif;
    } else if (d.px !== undefined) kind = "limit";
    replayBound = kind === "market" && d.px !== undefined && isReplay() ? { asset: d.asset, px: d.px } : null;
    if (d.px !== undefined && kind === "limit") {
      pxIn.value = d.px;
      pxTouched = true;
      pxAsset = d.asset;
    }
    if (d.sz !== undefined) szIn.value = d.sz;
    if (d.reduceOnly !== undefined) roIn.checked = d.reduceOnly;
    clearMessage(out);
    render();
    if (d.px !== undefined && d.sz === undefined) szIn.focus({ preventScroll: true });
  });

  on(["desk", "asset"], () => {
    pxTouched = false;
    pxIn.value = "";
    pxAsset = null;
    prefillPx(true);
    clearMessage(out);
    render();
  });
  on(["account", "mode"], () => {
    if (!isReplay()) replayBound = null;
    clearMessage(out);
    render();
  });
  on(["data", "el1", "conn", "meta"], render);
  on("mids", () => {
    if (kind === "limit" && pxIn.value.trim() === "") prefillPx(true);
    render();
  });

  render();
}
