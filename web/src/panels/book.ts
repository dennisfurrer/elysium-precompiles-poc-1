// Panel "book": the L2 order book of the selected market from the Hyperliquid info API, read every
// 1.5 s in live mode. Asks above, bids below, the spread in the middle, cumulative depth behind
// the rows. Clicking a level fills the ticket: an ask fills a buy at that price, a bid a sell.
// The book is not stored on chain, so replay shows a note instead.

import "./book.css";
import { formatDecimal, parseDecimal, toE8 } from "../decimal";
import { h, setText } from "../dom";
import { loadBook, type Book, type BookLevel } from "../hl";
import type { PanelHandle } from "../shell/panel";
import { assetInfo, on, setMode, store } from "../store";
import { fmtFixed, networkLabel, pxDecimals } from "./market/fmt";

const REFRESH_MS = 1_500;
const ROW_H = 20;
const MAX_LEVELS = 16;

export function mount(p: PanelHandle): void {
  const unit = h("span", null, "Size");
  const head = h("div", { class: "bk-row bk-head" }, h("span", null, "Price"), unit, h("span", null, "Total"));
  const asks = h("div", { class: "bk-side bk-asks" });
  const bids = h("div", { class: "bk-side bk-bids" });
  const spreadAbs = h("span", { class: "num" }, "-");
  const spreadBps = h("span", { class: "num dim" }, "");
  const midEl = h("span", { class: "num bk-mid" }, "-");
  const spread = h("div", { class: "bk-spread" }, midEl, h("span", { class: "bk-spread-k" }, "Spread"), spreadAbs, spreadBps);
  const status = h("div", { class: "bk-status", hidden: true });
  const live = h("div", { class: "bk" }, head, asks, spread, bids, status);

  const replay = h(
    "div",
    { class: "bk-replay", hidden: true },
    h("p", null, "The order book is not stored on chain. It is only shown live."),
    h("button", { class: "btn small", type: "button", onclick: () => setMode({ kind: "live" }) }, "Back to live"),
  );
  p.body.append(live, replay);

  let book: Book | null = null;
  let bookKey = "";
  let error = "";
  let gen = 0;
  let levels = 10;

  const coin = (): string | undefined => (store.asset === null ? undefined : assetInfo(store.asset)?.name);
  const key = () => `${store.desk.id}:${coin() ?? ""}`;

  async function load(): Promise<void> {
    const c = coin();
    if (!c || store.mode.kind !== "live") return;
    const g = ++gen;
    const k = key();
    try {
      const b = await loadBook(store.desk.hl, c);
      if (g !== gen || k !== key()) return;
      book = b;
      bookKey = k;
      error = "";
    } catch (e) {
      if (g !== gen) return;
      error = e instanceof Error ? e.message : String(e);
    }
    render();
  }

  /** Resting order prices of the account on this asset, as 1e8 strings. */
  const ownPrices = (): Set<string> => {
    const out = new Set<string>();
    if (store.asset === null) return out;
    for (const o of store.orders) if (o.kind === 1 && o.result === 1 && o.asset === store.asset) out.add(o.limitPx.toString());
    return out;
  };

  const fit = () => {
    const avail = live.clientHeight - head.offsetHeight - spread.offsetHeight;
    const n = Math.floor(avail / 2 / ROW_H);
    const next = Math.max(3, Math.min(MAX_LEVELS, n));
    if (next !== levels) {
      levels = next;
      render();
    }
  };

  const rowsFor = (list: BookLevel[], isAsk: boolean, szDec: number, pDec: number, max: bigint, cum: bigint[], own: Set<string>, asset: number): HTMLElement[] =>
    list.map((lv, i) => {
      const total = cum[i] ?? 0n;
      const pct = max > 0n ? Number((total * 10_000n) / max) / 100 : 0;
      let mine = false;
      try {
        mine = own.has(toE8(lv.px).toString());
      } catch {
        mine = false;
      }
      return h(
        "button",
        {
          class: `bk-row bk-level ${isAsk ? "ask" : "bid"}${mine ? " mine" : ""}`,
          type: "button",
          title: `${isAsk ? "Buy" : "Sell"} at ${lv.px}`,
          onclick: () => window.dispatchEvent(new CustomEvent("ticket:fill", { detail: { asset, isBuy: isAsk, px: lv.px } })),
        },
        h("span", { class: "bk-depth", style: `width:${pct}%` }),
        h("span", { class: "num bk-px" }, fmtFixed(lv.px, pDec)),
        h("span", { class: "num" }, fmtFixed(lv.sz, szDec)),
        h("span", { class: "num dim" }, formatDecimal(total, szDec, { group: true, minDecimals: szDec })),
      );
    });

  function render(): void {
    const c = coin();
    const isReplay = store.mode.kind === "replay";
    live.hidden = isReplay;
    replay.hidden = !isReplay;
    p.setSub(c ? `${c}, ${networkLabel(store.desk)}` : networkLabel(store.desk));
    setText(unit, c ? `Size (${c})` : "Size");
    if (isReplay) return;

    const asset = store.asset;
    const info = asset === null ? undefined : assetInfo(asset);
    const b = book && bookKey === key() ? book : null;
    if (!c || !info || asset === null || !b) {
      asks.replaceChildren();
      bids.replaceChildren();
      setText(midEl, "-");
      setText(spreadAbs, "-");
      setText(spreadBps, "");
      status.hidden = false;
      setText(status, !c ? "Select a market." : error ? `Could not load the book: ${error}` : "Loading the book.");
      return;
    }
    status.hidden = !error;
    if (error) setText(status, `Last update failed: ${error}`);

    const szDec = info.szDecimals;
    const askList = b.asks.slice(0, levels);
    const bidList = b.bids.slice(0, levels);
    const topAsk = askList[0];
    const topBid = bidList[0];
    const pDec = pxDecimals(topAsk?.px ?? topBid?.px, szDec);

    const cumOf = (list: BookLevel[]) => {
      let run = 0n;
      return list.map((lv) => {
        try {
          run += parseDecimal(lv.sz, szDec);
        } catch {
          // a size that does not parse adds nothing
        }
        return run;
      });
    };
    const askCum = cumOf(askList);
    const bidCum = cumOf(bidList);
    const a = askCum[askCum.length - 1] ?? 0n;
    const bb = bidCum[bidCum.length - 1] ?? 0n;
    const max = a > bb ? a : bb;
    const own = ownPrices();

    // asks: best ask at the bottom, next to the spread
    asks.replaceChildren(...rowsFor(askList, true, szDec, pDec, max, askCum, own, asset).reverse());
    bids.replaceChildren(...rowsFor(bidList, false, szDec, pDec, max, bidCum, own, asset));

    if (topAsk && topBid) {
      const askE8 = toE8(topAsk.px);
      const bidE8 = toE8(topBid.px);
      const spr = askE8 - bidE8;
      const midE8 = (askE8 + bidE8) / 2n;
      setText(midEl, formatDecimal(midE8, 8, { group: true, minDecimals: pDec }));
      setText(spreadAbs, formatDecimal(spr, 8, { group: true, minDecimals: pDec }));
      const bps100 = midE8 > 0n ? (spr * 1_000_000n) / midE8 : 0n; // hundredths of a bp
      setText(spreadBps, `${formatDecimal(bps100, 2, { minDecimals: 2 })} bps`);
    } else {
      setText(midEl, "-");
      setText(spreadAbs, "-");
      setText(spreadBps, "");
    }
  }

  new ResizeObserver(fit).observe(live);

  on(["desk", "asset", "mode"], () => {
    book = null;
    error = "";
    gen++;
    render();
    void load();
  });
  on(["account", "data"], render);
  on("meta", () => {
    render();
    if (!book) void load();
  });

  let busy = false;
  setInterval(() => {
    if (busy || store.mode.kind !== "live" || document.hidden) return;
    busy = true;
    void load().finally(() => (busy = false));
  }, REFRESH_MS);

  render();
  void load();
}
