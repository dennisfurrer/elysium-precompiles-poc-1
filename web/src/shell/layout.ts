// The two pages, Trade and Firm, as grids of panels. Each panel is created here and handed to
// its module. Panel ids are fixed: the walkthrough targets them.

import { h } from "../dom";
import * as account from "../panels/account";
import * as book from "../panels/book";
import * as bottom from "../panels/bottom";
import * as chart from "../panels/chart";
import * as feed from "../panels/feed";
import * as firmAccounts from "../panels/firm/accounts";
import * as firmCreate from "../panels/firm/create";
import * as firmFacts from "../panels/firm/facts";
import * as markets from "../panels/markets";
import * as ticket from "../panels/ticket";
import { on, store } from "../store";
import { createPanel, type PanelModule } from "./panel";

export type Page = "trade" | "firm";

export const PANELS = {
  trade: [
    ["markets", "Markets", markets],
    ["chart", "Chart", chart],
    ["book", "Order book", book],
    ["ticket", "Order ticket", ticket],
    ["account", "Account", account],
    ["bottom", "Positions", bottom],
    ["feed", "Freshness", feed],
  ],
  firm: [
    ["firm-facts", "Firm", firmFacts],
    ["firm-create", "Create account", firmCreate],
    ["firm-accounts", "Accounts", firmAccounts],
  ],
} as const satisfies Record<Page, readonly (readonly [string, string, PanelModule])[]>;

/** Panel id to page, for focusPanel. */
const pageOf = new Map<string, Page>();
for (const page of ["trade", "firm"] as const) for (const [id] of PANELS[page]) pageOf.set(id, page);

let current: Page = "trade";
const pageEls = new Map<Page, HTMLElement>();
const pageListeners = new Set<() => void>();

export function currentPage(): Page {
  return current;
}

export function onPage(fn: () => void): void {
  pageListeners.add(fn);
}

export function setPage(p: Page): void {
  if (p === current) return;
  current = p;
  pageEls.forEach((el, key) => (el.hidden = key !== p));
  pageListeners.forEach((fn) => fn());
}

export function buildPages(): HTMLElement {
  const wrap = h("div", { class: "page" });
  for (const page of ["trade", "firm"] as const) {
    const grid = h("div", { class: `grid grid-${page}`, hidden: page !== current });
    for (const [id, title, mod] of PANELS[page]) {
      const p = createPanel(id, title, { pad: id.startsWith("firm-") });
      grid.append(p.el);
      try {
        mod.mount(p);
      } catch (e) {
        console.error(`mount ${id}`, e);
      }
    }
    pageEls.set(page, grid);
    wrap.append(grid);
  }

  // focusPanel("bottom:activity") shows the page that holds "bottom" and scrolls to it
  on("focus", () => {
    const id = store.focus?.split(":")[0];
    if (!id) return;
    const page = pageOf.get(id);
    if (page && page !== current) setPage(page);
    const el = document.querySelector<HTMLElement>(`[data-panel="${id}"]`);
    if (el && window.matchMedia("(max-width: 1279px)").matches) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  });
  return wrap;
}
