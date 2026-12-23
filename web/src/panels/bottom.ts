// Panel "bottom": tabs for Positions, Open orders, Order history, Activity and Rules of the
// selected account. Positions come from the real HyperCore account on the HyperCore desk in live
// mode, and are derived from the account's filled orders on the paper desk and in replay.
// Activity lists the account's contract events read with eth_getLogs.

import "./bottom.css";
import type { Address } from "viem";
import { propAccountAbi } from "../abi/IPropAccount";
import { blockUrl, publicClient } from "../chain";
import { formatInt, formatUsd, fromE8, parseDecimal, toE8, formatDecimal } from "../decimal";
import { clear, clearMessage, h, setText } from "../dom";
import { KIND_NAMES, TIF_NAMES, resultName, shortAddr } from "../format";
import { HL_APP_URL, loadClearinghouse, type ClearinghouseState } from "../hl";
import type { Order } from "../reads";
import type { PanelHandle } from "../shell/panel";
import { assetName, focusPanel, isReplay, midOf, on, setAsset, store } from "../store";
import { runTx } from "../tx";
import { describeEvent } from "./acct/describe";
import { loadDetails, loadEvents, senderOf, timeOf, type AcctEvent } from "./acct/events";
import { derivePositions, positionValue, unrealized } from "./acct/positions";
import { accountKeeper } from "./acct/roles";
import { rulesView } from "./acct/rules";
import { NO_ACCOUNT, REPLAY_NOTE, empty, errCtx, isMe, same, signClass, signedUsd, txLink, utcFull, utcShort } from "./acct/ui";

type TabId = "positions" | "orders" | "history" | "activity" | "rules";
const TABS: [TabId, string][] = [
  ["positions", "Positions"],
  ["orders", "Open orders"],
  ["history", "Order history"],
  ["activity", "Activity"],
  ["rules", "Rules"],
];
const MAX_ROWS = 200;

// --- value formatting

/** A decimal string (maybe negative) with thousands separators. */
function dec(s: string): string {
  const neg = s.startsWith("-");
  const v = toE8(neg ? s.slice(1) : s);
  return (neg && v !== 0n ? "-" : "") + formatDecimal(v, 8, { group: true });
}

/** A USD decimal string (maybe negative) to micro-USD. */
function usdMicro(s: string): bigint {
  const neg = s.startsWith("-");
  const v = parseDecimal(neg ? s.slice(1) : s, 6);
  return neg ? -v : v;
}

const assetIdByName = (name: string): number | undefined => store.meta?.find((a) => a.name === name)?.id;

// --- row models: plain values, so a re-render can be skipped when nothing changed

type PosRow = {
  asset: number | null;
  name: string;
  long: boolean;
  size: string;
  sizeAbs: string;
  entry: string;
  mark: string;
  value: string;
  upnl: string;
  upnlSign: string;
  extra: string;
  extraSign: string;
  liq: string;
};

type View = { sig: string; build: () => HTMLElement };

export function mount(p: PanelHandle): void {
  let tab: TabId = "positions";

  // head: tabs between the title and the subtitle; the title names the active tab
  const tabButtons = new Map<TabId, { btn: HTMLButtonElement; count: HTMLElement }>();
  const tabsEl = h("div", { class: "tabs btm-tabs", role: "tablist" });
  for (const [id, label] of TABS) {
    const count = h("span", { class: "count" });
    const btn = h("button", { type: "button", role: "tab", onclick: () => setTab(id) }, label, count);
    tabButtons.set(id, { btn, count });
    tabsEl.append(btn);
  }
  p.head.classList.add("btm-head");
  p.head.insertBefore(tabsEl, p.sub);

  const out = h("div", { class: "msg btm-msg" });
  const view = h("div", { class: "btm-view" });
  p.body.append(out, view);

  // --- HyperCore account state (HyperCore desk, live mode)
  let ch: { core: string; state: ClearinghouseState } | null = null;
  let chError: string | null = null;
  const usesCore = () => store.desk.venue === "hypercore" && !isReplay();

  const pollCore = async () => {
    const d = store.data;
    if (!usesCore() || !d || document.hidden) return;
    const core = d.coreAccount;
    const desk = store.desk;
    try {
      const state = await loadClearinghouse(desk.hl, core);
      if (store.data?.coreAccount !== core || store.desk !== desk) return;
      ch = { core, state };
      chError = null;
    } catch (e) {
      chError = e instanceof Error ? e.message : String(e);
    }
    render();
  };
  setInterval(() => void pollCore(), 3000);

  // --- events
  let events: AcctEvent[] = [];
  let eventsFor: string | null = null;
  let eventsState: "idle" | "loading" | "ready" | "error" = "idle";
  let eventsError = "";
  let keeper: Address | null = null;
  let evBusy = false;
  let evAgain = false;

  const refreshEvents = async (): Promise<void> => {
    const account = store.account;
    if (!account) return;
    if (evBusy) {
      evAgain = true;
      return;
    }
    evBusy = true;
    const key = `${store.desk.id}:${account}:${store.mode.kind === "replay" ? store.mode.block : "live"}`;
    if (eventsFor !== key) {
      eventsState = "loading";
      events = [];
      eventsFor = key;
      render();
    }
    try {
      if (!keeper) keeper = await accountKeeper(account).catch(() => null);
      const until = store.mode.kind === "replay" ? store.mode.block : (store.head ?? (await publicClient.getBlockNumber()));
      const list = await loadEvents(account, until, BigInt(store.desk.block));
      if (eventsFor !== key) return;
      events = list;
      eventsState = "ready";
      render();
      const rows = groupByTx(list).slice(0, MAX_ROWS);
      const added = await loadDetails(rows.flatMap((r) => r.events));
      if (added && eventsFor === key) render();
    } catch (e) {
      if (eventsFor !== key) return;
      eventsState = "error";
      eventsError = e instanceof Error ? (e.message.split("\n")[0] ?? "error") : String(e);
      render();
    } finally {
      evBusy = false;
      if (evAgain) {
        evAgain = false;
        void refreshEvents();
      }
    }
  };
  // every 5 s while the Activity tab is shown, every 20 s otherwise (for its count)
  let evTick = 0;
  setInterval(() => {
    evTick++;
    if (store.mode.kind !== "live" || document.hidden) return;
    if (tab === "activity" || evTick % 4 === 0) void refreshEvents();
  }, 5000);

  // --- tabs

  function setTab(id: TabId): void {
    if (tab === id && view.childElementCount) return;
    tab = id;
    lastSig = "";
    render();
    if (id === "activity") void refreshEvents();
  }

  on("focus", () => {
    const f = store.focus;
    if (!f?.startsWith("bottom:")) return;
    const part = f.slice("bottom:".length) as TabId;
    if (TABS.some(([id]) => id === part)) setTab(part);
  });

  // --- cancel

  const cancel = (o: Order, btn: HTMLButtonElement) => {
    const d = store.data;
    if (!d || isReplay()) return;
    const account = d.address;
    const asset = o.asset;
    const oid = o.oid;
    btn.disabled = true;
    console.log("cancelOrder", { account, asset, oid: oid.toString(), nonce: o.nonce.toString() });
    void runTx({
      out,
      ctx: errCtx(d),
      simulate: async (from) =>
        (await publicClient.simulateContract({ account: from, address: account, abi: propAccountAbi, functionName: "cancelOrder", args: [asset, oid] })).request,
      send: (req, conn) => conn.client.writeContract(req),
    }).finally(() => (btn.disabled = false));
  };

  /** Sends a reduce-only market order for the whole position to the ticket. */
  const closePosition = (asset: number, long: boolean, sizeAbs: string) => {
    setAsset(asset);
    window.dispatchEvent(new CustomEvent("ticket:fill", { detail: { asset, isBuy: !long, sz: sizeAbs, tif: 4, reduceOnly: true } }));
    focusPanel("ticket");
  };

  // --- models per tab

  const positionRows = (): { rows: PosRow[]; sub: string; summary: string[] | null; waiting: string | null } => {
    const d = store.data;
    if (!d) return { rows: [], sub: "", summary: null, waiting: null };
    if (usesCore()) {
      if (!ch || ch.core !== d.coreAccount) {
        return { rows: [], sub: "HyperCore account", summary: null, waiting: chError ? `Could not read the HyperCore account: ${chError}` : "Reading the HyperCore account." };
      }
      const s = ch.state;
      const rows = s.assetPositions.map(({ position: q }) => {
        const long = !q.szi.startsWith("-");
        const markStr = store.mids[q.coin];
        const upnl = usdMicro(q.unrealizedPnl);
        const absSz = long ? q.szi : q.szi.slice(1);
        return {
          asset: assetIdByName(q.coin) ?? null,
          name: q.coin,
          long,
          size: dec(q.szi),
          sizeAbs: absSz,
          entry: dec(q.entryPx),
          mark: markStr ? dec(markStr) : "-",
          value: formatUsd(usdMicro(q.positionValue)),
          upnl: signedUsd(upnl, formatUsd),
          upnlSign: signClass(upnl),
          extra: `${q.leverage.value}x ${q.leverage.type}`,
          extraSign: "",
          liq: q.liquidationPx ? dec(q.liquidationPx) : "-",
        };
      });
      return {
        rows,
        sub: "HyperCore account, read every 3 s",
        summary: [
          formatUsd(usdMicro(s.marginSummary.accountValue)),
          formatUsd(usdMicro(s.marginSummary.totalNtlPos)),
          formatUsd(usdMicro(s.marginSummary.totalMarginUsed)),
          formatUsd(usdMicro(s.withdrawable)),
        ],
        waiting: null,
      };
    }
    const live = !isReplay();
    const rows = derivePositions(store.orders).map((q) => {
      const mid = live ? midOf(q.asset) : undefined;
      const markE8 = mid ? toE8(mid) : null;
      const upnl = markE8 !== null ? unrealized(q.szi, q.entryPx, markE8) : null;
      const abs = q.szi < 0n ? -q.szi : q.szi;
      return {
        asset: q.asset,
        name: assetName(q.asset),
        long: q.szi > 0n,
        size: fromE8(q.szi, true),
        sizeAbs: fromE8(abs),
        entry: fromE8(q.entryPx, true),
        mark: markE8 !== null ? fromE8(markE8, true) : "-",
        value: markE8 !== null ? formatUsd(positionValue(q.szi, markE8)) : formatUsd(positionValue(q.szi, q.entryPx)),
        upnl: upnl !== null ? signedUsd(upnl, formatUsd) : "-",
        upnlSign: upnl !== null ? signClass(upnl) : "",
        extra: signedUsd(q.realized, formatUsd),
        extraSign: signClass(q.realized),
        liq: "-",
      };
    });
    const capped = d.nextNonce - 1n > 200n ? " (last 200 orders)" : "";
    const sub = isReplay() ? `Derived from filled orders${capped}; no mark price in replay` : `Derived from filled orders${capped}`;
    return { rows, sub, summary: null, waiting: null };
  };

  const openOrders = (): Order[] => store.orders.filter((o) => o.result === 0 || o.result === 1);

  // --- views

  const positionsView = (): View => {
    const m = positionRows();
    const core = usesCore();
    const replay = isReplay();
    const d = store.data;
    const sig = JSON.stringify(["pos", m, core, replay, d?.coreAccount, store.desk.id]);
    return {
      sig,
      build: () => {
        p.setSub(m.sub);
        if (m.waiting) return empty(m.waiting);
        const parts: HTMLElement[] = [];
        if (core && m.summary && d) {
          const [value, ntl, margin, wd] = m.summary;
          parts.push(
            h(
              "div",
              { class: "btm-summary" },
              stat("Account value", value!),
              stat("Open notional", ntl!),
              stat("Margin used", margin!),
              stat("Withdrawable", wd!),
              h(
                "a",
                { class: "link btm-hl", href: `${HL_APP_URL[store.desk.hl]}/explorer/address/${d.coreAccount}`, target: "_blank", rel: "noreferrer" },
                `HyperCore account ${shortAddr(d.coreAccount)}`,
              ),
            ),
          );
        }
        if (m.rows.length === 0) {
          parts.push(empty(core ? "No open positions on the HyperCore account." : "No open positions."));
          return h("div", null, parts);
        }
        const head = ["Asset", "Size", "Entry", "Mark", "Value", "Unrealized PnL", core ? "Leverage" : "Realized PnL", "Liq. price", ""];
        parts.push(
          table(
            head,
            [1, 2, 3, 4, 5, 6, 7],
            m.rows.map((r) => {
              const closeBtn = h(
                "button",
                {
                  class: "btn small",
                  type: "button",
                  disabled: replay || r.asset === null,
                  title: replay ? REPLAY_NOTE : "Fill the ticket with a reduce-only market order for the whole position",
                },
                "Close",
              );
              closeBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                if (r.asset !== null) closePosition(r.asset, r.long, r.sizeAbs);
              });
              const tr = h(
                "tr",
                { class: r.asset !== null ? "click" : "" },
                h("td", null, h("b", null, r.name), " ", h("span", { class: r.long ? "up" : "down" }, r.long ? "Long" : "Short")),
                h("td", { class: `r num ${r.long ? "up" : "down"}` }, r.size),
                h("td", { class: "r num" }, r.entry),
                h("td", { class: "r num" }, r.mark),
                h("td", { class: "r num" }, r.value),
                h("td", { class: `r num ${r.upnlSign}` }, r.upnl),
                h("td", { class: `r num ${r.extraSign}` }, r.extra),
                h("td", { class: "r num" }, r.liq),
                h("td", { class: "r" }, closeBtn),
              );
              if (r.asset !== null) {
                const id = r.asset;
                tr.addEventListener("click", () => setAsset(id));
              }
              return tr;
            }),
          ),
        );
        return h("div", null, parts);
      },
    };
  };

  const ordersView = (kind: "orders" | "history"): View => {
    const list = kind === "orders" ? openOrders() : store.orders;
    const d = store.data;
    const replay = isReplay();
    const trader = !!d && isMe(d.trader);
    const active = d?.status === 1;
    const sig = JSON.stringify([kind, list.map(orderKey), replay, trader, active, !!store.meta]);
    return {
      sig,
      build: () => {
        p.setSub(
          kind === "orders"
            ? replay
              ? REPLAY_NOTE
              : !trader
                ? "Only the trader can cancel"
                : "Resting on HyperCore or waiting for the keeper"
            : list.length >= MAX_ROWS
              ? "Newest 200 orders"
              : "Every intent of this account",
        );
        if (list.length === 0) return empty(kind === "orders" ? "No open orders." : "No orders yet.");
        const head =
          kind === "orders"
            ? ["Nonce", "Kind", "Asset", "Side", "Size", "Limit price", "TIF", "Reduce only", "State", "Order id", "Elysium block", ""]
            : ["Nonce", "Kind", "Asset", "Side", "Size", "Limit price", "TIF", "Reduce only", "Result", "Filled", "Avg price", "Order id", "EL1Read height", "Elysium block"];
        const right = kind === "orders" ? [4, 5, 9, 10, 11] : [4, 5, 9, 10, 11, 12, 13];
        return table(
          head,
          right,
          list.map((o) => {
            const isOrder = o.kind === 1;
            const cells: HTMLElement[] = [
              h("td", { class: "num" }, o.nonce.toString()),
              h("td", null, KIND_NAMES[o.kind] ?? String(o.kind)),
              h("td", null, o.kind === 3 ? "all" : assetName(o.asset)),
              h("td", { class: isOrder ? (o.isBuy ? "side-buy" : "side-sell") : "" }, isOrder ? (o.isBuy ? "Buy" : "Sell") : "-"),
              h("td", { class: "r num" }, isOrder ? fromE8(o.sz, true) : "-"),
              h("td", { class: "r num" }, isOrder ? fromE8(o.limitPx, true) : "-"),
              h("td", null, isOrder ? (TIF_NAMES[o.tif] ?? String(o.tif)) : "-"),
              h("td", null, isOrder ? (o.reduceOnly ? "yes" : "no") : "-"),
              h("td", null, resultPill(o.result)),
            ];
            if (kind === "history") {
              cells.push(
                h("td", { class: "r num" }, o.filledSz ? fromE8(o.filledSz, true) : "-"),
                h("td", { class: "r num" }, o.avgPx ? fromE8(o.avgPx, true) : "-"),
                h("td", { class: "r num" }, o.oid ? o.oid.toString() : "-"),
                h("td", { class: "r num" }, o.coreHeight ? formatInt(o.coreHeight) : "-"),
                h("td", { class: "r" }, blockLink(o.elysiumBlock)),
              );
            } else {
              cells.push(h("td", { class: "r num" }, o.oid ? o.oid.toString() : "-"), h("td", { class: "r" }, blockLink(o.elysiumBlock)));
              const canCancel = isOrder && o.result === 1 && o.oid !== 0n;
              let action: HTMLElement | string = "";
              if (canCancel) {
                const btn = h(
                  "button",
                  {
                    class: "btn small danger",
                    type: "button",
                    disabled: replay || !trader || !active,
                    title: replay ? REPLAY_NOTE : !trader ? "Only the trader can cancel" : !active ? "The account is not Active" : "Cancel this order on HyperCore",
                  },
                  "Cancel",
                );
                btn.addEventListener("click", (e) => {
                  e.stopPropagation();
                  cancel(o, btn);
                });
                action = btn;
              } else if (o.result === 0) {
                action = h("span", { class: "faint" }, "waiting for keeper");
              }
              cells.push(h("td", { class: "r" }, action));
            }
            const tr = h("tr", { "data-walk": `order-${o.nonce.toString()}`, class: isOrder ? "click" : "" }, cells);
            if (isOrder) tr.addEventListener("click", () => setAsset(o.asset));
            return tr;
          }),
        );
      },
    };
  };

  const activityView = (): View => {
    const d = store.data;
    const rows = groupByTx(events);
    const shown = rows.slice(0, MAX_ROWS);
    const detailKey = shown.map((r) => `${r.tx}:${senderOf(r.tx) ?? ""}:${timeOf(r.block) ?? ""}`).join(",");
    const sig = JSON.stringify(["act", eventsState, eventsError, events.length, detailKey, d?.trader, d?.firm, keeper, !!store.meta]);
    return {
      sig,
      build: () => {
        p.setSub(
          eventsState === "ready"
            ? rows.length > MAX_ROWS
              ? `Newest ${MAX_ROWS} of ${rows.length} transactions`
              : "Contract events, newest first"
            : "",
        );
        if (eventsState === "loading" || eventsState === "idle") return empty("Reading the account's events in windows of 2,000 blocks.");
        if (eventsState === "error") return empty(`Could not read events: ${eventsError}`);
        if (rows.length === 0) return empty("No events yet.");
        const who = (tx: `0x${string}`): HTMLElement => {
          const from = senderOf(tx);
          if (!from) return h("span", { class: "role faint" }, "-");
          if (d && same(from, d.trader)) return h("span", { class: "role trader", title: from }, "Trader");
          if (keeper && same(from, keeper)) return h("span", { class: "role", title: from }, "Keeper");
          if (d && same(from, d.firm)) return h("span", { class: "role", title: from }, "Firm");
          return h("span", { class: "role faint", title: from }, shortAddr(from));
        };
        return table(
          ["Time (UTC)", "Event", "Sent by", "Elysium block", "Transaction"],
          [3, 4],
          shown.map((r) => {
            const t = timeOf(r.block);
            return h(
              "tr",
              { "data-walk": `event-${r.tx}` },
              h("td", { class: "num dim", title: t !== undefined ? utcFull(t) : "" }, t !== undefined ? utcShort(t) : "-"),
              h(
                "td",
                { class: "btm-ev" },
                r.events.map((e) => {
                  const x = describeEvent(e);
                  return h("div", { class: "btm-ev-line" }, h("span", { class: `btm-ev-title ${x.tone}` }, x.title), h("span", { class: "btm-ev-detail" }, x.detail));
                }),
              ),
              h("td", null, who(r.tx)),
              h("td", { class: "r" }, blockLink(r.block)),
              h("td", { class: "r" }, txLink(r.tx)),
            );
          }),
        );
      },
    };
  };

  const rulesTab = (): View => {
    const d = store.data;
    const sig = JSON.stringify(["rules", d?.address, d?.status, d ? [d.floor, d.dailyFloor, d.target] : null, keeper, !!store.meta, store.desk.id], (_k, v: unknown) =>
      typeof v === "bigint" ? v.toString() : v,
    );
    return {
      sig,
      build: () => {
        p.setSub("Fixed when the account was created");
        if (!d) return empty("Reading the account.");
        return rulesView(d, keeper);
      },
    };
  };

  // --- render

  let lastSig = "";

  const updateCounts = () => {
    const counts: Record<TabId, string> = {
      positions: store.data ? String(positionRows().rows.length) : "",
      orders: store.data ? String(openOrders().length) : "",
      history: store.data ? String(store.orders.length) : "",
      activity: eventsState === "ready" ? String(groupByTx(events).length) : "",
      rules: "",
    };
    for (const [id, label] of TABS) {
      const t = tabButtons.get(id)!;
      t.btn.setAttribute("aria-selected", String(id === tab));
      setText(t.count, counts[id]);
      if (id === tab) {
        p.setTitle(label);
        p.el.setAttribute("aria-label", label);
      }
    }
  };

  function render(): void {
    updateCounts();
    if (!store.account) {
      p.setSub("");
      if (lastSig !== "none") {
        lastSig = "none";
        clear(view, empty(NO_ACCOUNT));
      }
      return;
    }
    if (!store.data) {
      p.setSub("");
      const text = store.dataError ? `Could not read the account: ${store.dataError}` : "Reading the account.";
      if (lastSig !== `wait:${text}`) {
        lastSig = `wait:${text}`;
        clear(view, empty(text));
      }
      return;
    }
    const v =
      tab === "positions" ? positionsView() : tab === "orders" ? ordersView("orders") : tab === "history" ? ordersView("history") : tab === "activity" ? activityView() : rulesTab();
    const sig = `${tab}:${v.sig}`;
    if (sig === lastSig) return;
    lastSig = sig;
    clear(view, v.build());
  }

  on(["desk", "account", "mode"], () => {
    clearMessage(out);
    ch = null;
    chError = null;
    keeper = null;
    events = [];
    eventsFor = null;
    eventsState = "idle";
    lastSig = "";
    render();
    void refreshEvents();
    void pollCore();
  });
  on("data", () => {
    render();
    if (usesCore() && store.data && (!ch || ch.core !== store.data.coreAccount)) void pollCore();
  });
  on(["mids", "meta", "conn"], render);
  render();
  void refreshEvents();
}

// --- helpers

function orderKey(o: Order): string {
  return [o.nonce, o.kind, o.asset, o.isBuy, o.reduceOnly, o.tif, o.result, o.limitPx, o.sz, o.oid, o.filledSz, o.avgPx, o.coreHeight, o.elysiumBlock].join("|");
}

function stat(label: string, value: string): HTMLElement {
  return h("div", { class: "btm-stat" }, h("span", { class: "btm-stat-k" }, label), h("span", { class: "num" }, value));
}

function blockLink(b: bigint): HTMLElement | string {
  if (!b) return "-";
  return h("a", { class: "link num", href: blockUrl(b), target: "_blank", rel: "noreferrer" }, formatInt(b));
}

function resultPill(r: number): HTMLElement {
  const tone = r === 2 ? "ok" : r === 3 ? "crit" : r === 1 ? "info" : r === 0 ? "warn" : "";
  return h("span", { class: `pill ${tone}` }, resultName(r));
}

/** A table with a sticky head; `right` lists column indexes aligned right. */
function table(head: string[], right: number[], rows: HTMLElement[]): HTMLElement {
  return h(
    "table",
    { class: "table btm-table" },
    h("thead", null, h("tr", null, head.map((t, i) => h("th", { class: right.includes(i) ? "r" : "" }, t)))),
    h("tbody", null, rows),
  );
}

type TxRow = { tx: `0x${string}`; block: bigint; events: AcctEvent[] };

/** Events grouped by transaction, newest first; events inside a transaction in log order. */
function groupByTx(list: AcctEvent[]): TxRow[] {
  const rows: TxRow[] = [];
  const byTx = new Map<string, TxRow>();
  for (const e of list) {
    let r = byTx.get(e.tx);
    if (!r) {
      r = { tx: e.tx, block: e.block, events: [] };
      byTx.set(e.tx, r);
      rows.push(r);
    }
    r.events.unshift(e);
  }
  return rows;
}
