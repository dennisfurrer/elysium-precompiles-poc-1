// Panel "account": the selected account's status, equity and PnL against the start, three risk
// meters (room to the drawdown floor, room to the daily loss floor, progress to the profit
// target) and the payout figures with the trader's "Request payout" button.

import "./account.css";
import { propAccountAbi } from "../abi/IPropAccount";
import { publicClient } from "../chain";
import { formatBps, formatDecimal, formatUsd } from "../decimal";
import { clear, clearMessage, h, setText } from "../dom";
import { shortAddr } from "../format";
import type { AccountData } from "../reads";
import type { PanelHandle } from "../shell/panel";
import { isReplay, on, store } from "../store";
import { runTx } from "../tx";
import { NO_ACCOUNT, REPLAY_NOTE, empty, errCtx, isMe, kvRow, signClass, signedUsd, statusText, statusTone } from "./acct/ui";

const TITLES = {
  floor:
    "Room left between equity and the drawdown floor (start equity minus the max drawdown). The account starts closing when equity reaches the floor.",
  daily:
    "Room left between equity and today's loss floor (equity at the start of the day minus the daily loss limit). The account starts closing when equity reaches it.",
  target:
    "Progress of equity from the start equity to the profit target. When equity reaches the target the evaluation passes and payouts are allowed.",
};

type Tone = "" | "ok" | "warn" | "crit";

type Meter = {
  el: HTMLElement;
  left: HTMLElement;
  fill: HTMLElement;
  foot: HTMLElement;
  pct: HTMLElement;
};

function meter(walk: string, label: string, title: string): Meter {
  const left = h("span", { class: "meter-left num" }, "-");
  const fill = h("div", { class: "meter-fill" });
  const foot = h("span", { class: "num" }, "-");
  const pct = h("span", { class: "num" }, "");
  const el = h(
    "div",
    { class: "meter", "data-walk": walk, title },
    h("div", { class: "meter-head" }, h("span", { class: "meter-label" }, label), left),
    h("div", { class: "meter-bar" }, fill),
    h("div", { class: "meter-foot" }, foot, pct),
  );
  return { el, left, fill, foot, pct };
}

/** `part` over `whole` in basis points; 0 when `whole` is not positive. */
function bps(part: bigint, whole: bigint): bigint {
  if (whole <= 0n) return 0n;
  return (part * 10_000n) / whole;
}

const clamp = (v: bigint): bigint => (v < 0n ? 0n : v > 10_000n ? 10_000n : v);

function setFill(m: Meter, frac: bigint, tone: Tone): void {
  // a float only to size the bar in pixels
  m.fill.style.width = `${Number(clamp(frac)) / 100}%`;
  m.el.dataset.tone = tone;
}

/** Room meter: how much of (ref - floor) is still between equity and the floor. */
function room(m: Meter, equity: bigint, ref: bigint, floor: bigint, floorLabel: string): void {
  const left = equity - floor;
  const frac = bps(left, ref - floor);
  const broken = equity <= floor;
  const tone: Tone = broken ? "crit" : frac < 2_500n ? "warn" : "";
  setFill(m, frac, tone);
  setText(m.left, broken ? `broken by ${formatUsd(floor - equity)}` : `${formatUsd(left)} left`);
  m.left.className = `meter-left num ${broken ? "down" : tone === "warn" ? "warn" : ""}`;
  setText(m.foot, `${floorLabel} ${formatUsd(floor)}`);
  setText(m.pct, `${formatBps(clamp(frac))} left`);
}

function idle(m: Meter, text: string, left = "-"): void {
  setFill(m, 0n, "");
  setText(m.left, left);
  m.left.className = "meter-left num";
  setText(m.foot, text);
  setText(m.pct, "");
}

export function mount(p: PanelHandle): void {
  const status = h("span", { class: "pill" }, "-");
  const statusNote = h("p", { class: "note" });
  const statusEl = h("div", { class: "acct-status", "data-walk": "status" }, status, statusNote);

  const big = h("div", { class: "acct-big num" }, "-");
  const pnl = h("div", { class: "acct-pnl num" }, "");
  const start = h("p", { class: "note" }, "");
  const equityEl = h("div", { class: "acct-equity", "data-walk": "equity" }, h("div", { class: "sec-label" }, "Equity"), big, pnl, start);

  const floor = meter("floor", "Drawdown floor", TITLES.floor);
  const daily = meter("daily", "Daily loss floor", TITLES.daily);
  const target = meter("target", "Profit target", TITLES.target);

  const escrow = h("span", null, "-");
  const owed = h("span", null, "-");
  const paid = h("span", null, "-");
  const button = h("button", { class: "btn primary acct-pay", type: "button" }, "Request payout");
  const hint = h("p", { class: "note" });
  const out = h("div", { class: "msg" });
  const payoutEl = h(
    "div",
    { class: "acct-payout", "data-walk": "payout" },
    h(
      "div",
      { class: "kvg" },
      kvRow("Escrow", escrow, "Payout token held by this account. Payouts are paid from it."),
      kvRow("Owed now", owed, "What the trader could take now: the profit share of equity above the start, minus what was paid, capped at the escrow."),
      kvRow("Paid out", paid, "Total paid to the trader so far."),
    ),
    button,
    hint,
    out,
  );

  const content = h("div", { class: "acct" }, statusEl, equityEl, h("div", { class: "acct-meters" }, floor.el, daily.el, target.el), payoutEl);
  const none = empty(NO_ACCOUNT);
  p.body.append(none, content);

  let lastEquity: bigint | null = null;
  let lastAccount: string | null = null;

  const renderStatus = (d: AccountData) => {
    status.className = `pill ${statusTone(d.status, d.closeReason)}`;
    setText(status, statusText(d.status, d.closeReason));
    const notes: Record<number, string> = {
      0: "Waiting for the first fresh snapshot of the HyperCore account. It sets the start equity and activates the account.",
      1: d.passed ? "Trading is open. The evaluation has passed." : "Trading is open.",
      2: "A rule was broken or the firm halted the account. The keeper is closing every position; then the account closes.",
      3: "The account is flat and closed. Nothing more happens on it.",
    };
    setText(statusNote, notes[d.status] ?? "");
  };

  const renderEquity = (d: AccountData) => {
    const snap = d.freshness.snap;
    if (snap.asOfMs === 0n) {
      setText(big, "No snapshot");
      setText(pnl, "");
      setText(start, "The keeper has not reported this HyperCore account yet.");
      lastEquity = null;
      return;
    }
    const eq = snap.equity;
    setText(big, formatUsd(eq));
    if (lastEquity !== null && lastAccount === d.address && eq !== lastEquity) {
      big.classList.remove("flash-up", "flash-down");
      void big.offsetWidth;
      big.classList.add(eq > lastEquity ? "flash-up" : "flash-down");
    }
    lastEquity = eq;
    lastAccount = d.address;
    if (d.status === 0 || d.startEquity === 0n) {
      setText(pnl, "");
      pnl.className = "acct-pnl num";
      setText(start, "Start equity is set when the account activates.");
      return;
    }
    const diff = eq - d.startEquity;
    // percent with two decimals, signed by the PnL so a small loss reads -0.00%
    const pct = (diff * 10_000n) / d.startEquity;
    const pctText = `${diff > 0n ? "+" : diff < 0n ? "-" : ""}${formatDecimal(pct < 0n ? -pct : pct, 2, { minDecimals: 2 })}%`;
    setText(pnl, `${signedUsd(diff, formatUsd)}  ${pctText}`);
    pnl.className = `acct-pnl num ${signClass(diff)}`;
    setText(start, `PnL against the start equity of ${formatUsd(d.startEquity)}`);
  };

  const renderMeters = (d: AccountData) => {
    const snap = d.freshness.snap;
    const active = d.status !== 0 && d.startEquity !== 0n && snap.asOfMs !== 0n;
    const eq = snap.equity;
    if (!active) {
      idle(floor, "Set when the account activates");
      idle(daily, "Set when the account activates");
    } else {
      room(floor, eq, d.startEquity, d.floor, "Floor");
      room(daily, eq, d.dayStartEquity, d.dailyFloor, "Floor");
    }
    if (d.rules.profitTargetBps === 0) {
      idle(target, "No evaluation on this account", "none");
      return;
    }
    if (!active) {
      idle(target, `Target is ${formatBps(d.rules.profitTargetBps)} above the start equity`);
      return;
    }
    const frac = d.passed ? 10_000n : bps(eq - d.startEquity, d.target - d.startEquity);
    const passed = d.passed || eq >= d.target;
    setFill(target, frac, passed ? "ok" : "");
    setText(target.left, passed ? "passed" : `${formatUsd(d.target - eq)} to go`);
    target.left.className = `meter-left num ${passed ? "up" : ""}`;
    setText(target.foot, `Target ${formatUsd(d.target)}`);
    setText(target.pct, `${formatBps(clamp(frac))} done`);
  };

  const renderPayout = (d: AccountData) => {
    setText(escrow, formatUsd(d.escrow));
    setText(owed, formatUsd(d.owed));
    owed.className = d.owed > 0n ? "up" : "";
    setText(paid, formatUsd(d.paidOut));
    const replay = isReplay();
    const trader = isMe(d.trader);
    button.disabled = replay || !trader || d.status !== 1;
    const needs = `Needs an Active account, fresh data, no open positions${d.rules.profitTargetBps > 0 ? " and a passed evaluation" : ""}.`;
    hint.className = replay ? "note ro-note" : "note";
    if (replay) setText(hint, REPLAY_NOTE);
    else if (!store.conn) setText(hint, `Connect the trader's wallet to request a payout. ${needs}`);
    else if (!trader) setText(hint, `The connected wallet is not this account's trader (${shortAddr(d.trader)}).`);
    else setText(hint, `The trader gets ${formatBps(d.rules.profitShareBps)} of the profit above the start. ${needs}`);
  };

  const render = () => {
    const d = store.data;
    const account = store.account;
    if (!account) {
      none.hidden = false;
      content.hidden = true;
      p.setSub("");
      clear(none, NO_ACCOUNT);
      return;
    }
    p.setSub(shortAddr(account));
    if (!d) {
      none.hidden = false;
      content.hidden = true;
      clear(none, store.dataError ? `Could not read the account: ${store.dataError}` : "Reading the account.");
      return;
    }
    none.hidden = true;
    content.hidden = false;
    renderStatus(d);
    renderEquity(d);
    renderMeters(d);
    renderPayout(d);
  };

  button.addEventListener("click", () => {
    const d = store.data;
    if (!d || isReplay()) return;
    const account = d.address;
    button.disabled = true;
    console.log("requestPayout", { account });
    void runTx({
      out,
      ctx: errCtx(d),
      simulate: async (from) =>
        (await publicClient.simulateContract({ account: from, address: account, abi: propAccountAbi, functionName: "requestPayout" })).request,
      send: (req, conn) => conn.client.writeContract(req),
    }).finally(render);
  });

  on(["desk", "account", "mode"], () => {
    clearMessage(out);
    lastEquity = null;
    render();
  });
  on(["data", "conn"], render);
  render();
}
