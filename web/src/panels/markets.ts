// Panel "markets": the selected account's allowed assets with mid, 24 h change, funding and 24 h
// volume. Clicking a row selects the market for the chart, book and ticket. Without an account
// it lists a few major assets of the desk's network, read only.

import "./markets.css";
import { h, setText } from "../dom";
import type { PerpAsset } from "../hl";
import type { PanelHandle } from "../shell/panel";
import { on, setAsset, store } from "../store";
import { compactUsd, fmtPx, networkLabel, pxDecimals, signedPct } from "./market/fmt";

const MAJORS = ["BTC", "ETH", "SOL", "HYPE", "ARB", "DOGE", "AVAX", "LINK"];

type Row = {
  id: number;
  el: HTMLElement;
  mid: HTMLElement;
  chg: HTMLElement;
  fund: HTMLElement;
  vol: HTMLElement;
  lastMid?: string;
};

export function mount(p: PanelHandle): void {
  const note = h("div", { class: "mk-note", hidden: true });
  const head = h(
    "div",
    { class: "mk-row mk-head" },
    h("span", { class: "mk-name" }, "Market"),
    h("span", { class: "mk-mid" }, "Mid"),
    h("span", { class: "mk-chg" }, "24h"),
    h("span", { class: "mk-sub" }, h("span", { class: "mk-vol" }, "Volume"), h("span", { class: "mk-fund" }, "Funding 1h")),
  );
  const list = h("div", { class: "mk-list", role: "listbox", "aria-label": "Markets" });
  const empty = h("div", { class: "empty" }, "Loading markets.");
  p.body.append(h("div", { class: "mk" }, note, head, list, empty));

  let rows: Row[] = [];
  let key = "";

  /** Asset ids to list and whether they are the account's allowed list. */
  const listed = (): { ids: number[]; allowed: boolean } | null => {
    const meta = store.meta;
    if (!meta) return null;
    if (store.account) {
      if (!store.data) return null;
      return { ids: store.data.allowedAssets.filter((id) => meta[id]), allowed: true };
    }
    const byName = new Map(meta.map((a) => [a.name, a] as const));
    let ids = MAJORS.map((n) => byName.get(n))
      .filter((a): a is PerpAsset => !!a && !a.isDelisted)
      .map((a) => a.id);
    if (ids.length === 0) ids = meta.filter((a) => !a.isDelisted).slice(0, 6).map((a) => a.id);
    return { ids, allowed: false };
  };

  const build = (ids: number[]) => {
    rows = ids.map((id) => {
      const info = store.meta?.[id];
      const mid = h("span", { class: "mk-mid num" }, "-");
      const chg = h("span", { class: "mk-chg num" }, "-");
      const fund = h("span", { class: "mk-fund num" }, "-");
      const vol = h("span", { class: "mk-vol num" }, "-");
      const el = h(
        "button",
        { class: "mk-row mk-item", type: "button", role: "option", onclick: () => setAsset(id) },
        h("span", { class: "mk-name" }, h("b", null, info?.name ?? `#${id}`), info ? h("span", { class: "mk-lev num" }, `${info.maxLeverage}x`) : null),
        mid,
        chg,
        h("span", { class: "mk-sub" }, vol, fund),
      );
      return { id, el, mid, chg, fund, vol };
    });
    list.replaceChildren(...rows.map((r) => r.el));
  };

  const flash = (el: HTMLElement, cls: "flash-up" | "flash-down") => {
    el.classList.remove("flash-up", "flash-down");
    void el.offsetWidth; // restart the animation
    el.classList.add(cls);
  };

  const paint = () => {
    for (const r of rows) {
      const info = store.meta?.[r.id];
      const name = info?.name;
      const m = name ? store.mids[name] : undefined;
      const ctx = store.ctxs[r.id];
      const dec = pxDecimals(m ?? ctx?.markPx, info?.szDecimals ?? 0);
      if (m) {
        setText(r.mid, fmtPx(m, dec));
        if (r.lastMid !== undefined && r.lastMid !== m) {
          flash(r.mid, Number(m) > Number(r.lastMid) ? "flash-up" : "flash-down");
        }
        r.lastMid = m;
      } else {
        setText(r.mid, store.mode.kind === "replay" ? "live only" : "-");
      }
      const prev = ctx ? Number(ctx.prevDayPx) : NaN;
      const now = m ? Number(m) : NaN;
      const pct = prev > 0 ? ((now - prev) / prev) * 100 : NaN;
      setText(r.chg, Number.isFinite(pct) ? signedPct(pct) : "-");
      r.chg.classList.toggle("up", pct > 0);
      r.chg.classList.toggle("down", pct < 0);
      const f = ctx ? Number(ctx.funding) * 100 : NaN;
      setText(r.fund, Number.isFinite(f) ? signedPct(f, 4) : "-");
      setText(r.vol, ctx ? compactUsd(ctx.dayNtlVlm) : "-");
      r.el.setAttribute("aria-selected", String(r.id === store.asset));
    }
  };

  const render = () => {
    p.setSub(networkLabel(store.desk));
    const l = listed();
    if (!l) {
      rows = [];
      key = "";
      list.replaceChildren();
      empty.hidden = false;
      setText(empty, store.dataError && store.account ? "Could not read the account's markets." : "Loading markets.");
      note.hidden = true;
      return;
    }
    const k = `${store.desk.id}:${l.allowed}:${l.ids.join(",")}`;
    if (k !== key) {
      key = k;
      build(l.ids);
    }
    empty.hidden = l.ids.length > 0;
    if (l.ids.length === 0) setText(empty, "This account has no allowed assets.");
    note.hidden = l.allowed;
    setText(note, "No account selected. Major markets of this network, read only.");

    // keep a valid selection: the first allowed asset, or the first major without an account
    if (l.ids.length > 0 && (store.asset === null || (l.allowed && !l.ids.includes(store.asset)))) {
      setAsset(l.ids[0]!);
      return; // setAsset re-renders through the asset topic
    }
    paint();
  };

  on(["desk", "account", "asset", "mode", "meta", "data"], render);
  on("mids", paint);
  render();
}
