// The welcome screen shown on a first visit, then the menu of walkthroughs. Both render into the
// walkthrough's centred layer (walk.ts) and use Atlas's box style: a panel with a 40 px head.
// The welcome explains, on one screen: what the tool is, how the money works (drawn from account
// 4's rules), who does what, what differs from a usual prop firm, and the freshness check.

import { formatInt } from "../decimal";
import { clear, h, type Child } from "../dom";
import { on, store } from "../store";
import type { Scenario } from "./scenarios";

const SEEN_KEY = "pa.intro.seen";

export function introSeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function markIntroSeen(): void {
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    // private mode: the welcome shows again next time
  }
}

function box(title: string, side: Child, ...body: Child[]): HTMLElement {
  return h("section", { class: "wl-box" }, h("div", { class: "wl-box-head" }, h("h2", null, title), side), h("div", { class: "wl-box-body" }, body));
}

// --- how the money works: account 4's levels, in percent of its start equity

const TOP = 12;
const SPAN = 24;
const topPct = (p: number): number => ((TOP - p) / SPAN) * 100;
/** A made-up equity path that ends just above the target. */
const PATH = [0, 1.5, -1, 2.5, 1, -2.5, 0.5, 3.5, 2, 5.5, 4.5, 7, 8.6];

type Level = { pct: number; value: string; name: string; tone: "ok" | "base" | "warn" | "crit" };

const LEVELS: Level[] = [
  { pct: 8, value: "2,138.40", name: "Profit target, +8%", tone: "ok" },
  { pct: 0, value: "1,980.00", name: "Start", tone: "base" },
  { pct: -5, value: "1,881.00", name: "Daily loss floor, -5% in a day", tone: "warn" },
  { pct: -10, value: "1,782.00", name: "Drawdown floor, -10%", tone: "crit" },
];

function moneyChart(): HTMLElement {
  const svgNs = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNs, "svg");
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", "wl-path");
  svg.setAttribute("aria-hidden", "true");
  const d = PATH.map((p, i) => `${i === 0 ? "M" : "L"}${((i / (PATH.length - 1)) * 100).toFixed(2)} ${topPct(p).toFixed(2)}`).join(" ");
  const path = document.createElementNS(svgNs, "path");
  path.setAttribute("d", d);
  path.setAttribute("vector-effect", "non-scaling-stroke");
  svg.append(path);
  const end = PATH[PATH.length - 1]!;

  const plot = h(
    "div",
    { class: "wl-plot" },
    h("div", { class: "wl-zone ok", style: `top:0;height:${topPct(8)}%` }, h("span", null, "The trader takes 80% of the profit")),
    h("div", { class: "wl-zone crit", style: `top:${topPct(-5)}%;bottom:0` }, h("span", null, "The account closes")),
    LEVELS.map((l) => h("div", { class: `wl-level ${l.tone}`, style: `top:${topPct(l.pct)}%` })),
    svg,
    h("div", { class: "wl-dot", style: `top:${topPct(end)}%` }),
  );
  const labels = h(
    "div",
    { class: "wl-labels" },
    LEVELS.map((l) =>
      h("div", { class: `wl-label ${l.tone}`, style: `top:${topPct(l.pct)}%` }, h("b", null, l.value), h("span", null, l.name)),
    ),
  );
  return h("div", { class: "wl-chart", role: "img", "aria-label": "Account 4 starts at 1,980 USDC. At 2,138.40 the profit target is reached and the trader's 80% share can be paid. At 1,881 in a day or 1,782 overall the account closes." }, plot, labels);
}

function roles(): HTMLElement {
  const row = (name: string, what: string, share: string) =>
    h("div", { class: "wl-role" }, h("b", null, name), h("span", null, what), h("em", null, share));
  return h(
    "div",
    { class: "wl-roles" },
    row("Firm", "Funds the HyperCore account and sets the rules. Can stop the account.", "20% of profit"),
    row("Trader", "Trades the account through the contract. Brings no money.", "80% of profit"),
    row("Keeper", "Sends checked orders to HyperCore and reports equity. Its key cannot withdraw.", "no share"),
  );
}

function compare(): HTMLElement {
  const cell = (usual: string, here: string) => h("div", { class: "wl-cmp" }, h("span", null, usual), h("b", null, here));
  return h(
    "div",
    { class: "wl-cmps" },
    cell("Usually a challenge fee", "No fee to start"),
    cell("Usually checked on the firm's servers", "Rules in a contract"),
    cell("Usually a simulated account", "A real HyperCore account"),
    cell("Usually the firm decides payouts", "The contract pays out"),
  );
}

/** The live EL1Read age, kept up to date while the welcome is open. */
function liveAge(): HTMLElement {
  const dot = h("i", { class: "wl-live-dot" });
  const text = h("span", null, "Reading EL1Read");
  const el = h("span", { class: "wl-live" }, dot, text);
  const paint = () => {
    const s = store.el1;
    if (!s) return;
    const fresh = s.state === 0n && s.halted === 0n;
    el.classList.toggle("stale", !fresh);
    text.textContent = `Now ${formatInt(s.ageMs)} ms old`;
  };
  paint();
  const off = on("el1", () => {
    if (!el.isConnected) {
      off();
      return;
    }
    paint();
  });
  return el;
}

export const INTRO_PAGES = 1;

export type IntroActions = {
  go: (page: number) => void;
  menu: () => void;
  close: () => void;
};

/** The welcome screen. */
export function renderIntro(into: HTMLElement, _page: number, act: IntroActions): void {
  const next = h("button", { class: "wl-cta", type: "button", onclick: () => act.menu() }, "Show me around");
  clear(
    into,
    h(
      "div",
      { class: "wl", role: "dialog", "aria-label": "Welcome" },
      h(
        "header",
        { class: "wl-head" },
        h("p", { class: "wl-where" }, "Elysium testnet and HyperCore testnet"),
        h("h1", null, "Trade a prop firm's money on HyperCore"),
        h(
          "p",
          { class: "wl-lead" },
          "A firm funds a HyperCore account and a trader trades it. A contract on Elysium checks the firm's rules before every order, closes the account when a loss limit is broken, and pays the trader's share of the profit.",
        ),
      ),
      h(
        "div",
        { class: "wl-grid" },
        box("How the money works", h("span", { class: "wl-side" }, "Account 4, USDC"), moneyChart()),
        box("Who does what", null, roles()),
        box("Compared with a usual prop firm", null, compare()),
        box(
          "Orders need fresh data",
          liveAge(),
          h(
            "p",
            { class: "wl-text" },
            "Before it accepts an order, the contract reads how old HyperCore's data is from EL1Read, an Elysium precompile, and refuses the order when the data is older than the firm allows. Orders that only reduce a position skip this check.",
          ),
          h("p", { class: "wl-fine" }, "EL1Read is undocumented. It was found on testnet and its behaviour may change."),
        ),
      ),
      h(
        "footer",
        { class: "wl-foot" },
        h("button", { class: "wl-link", type: "button", onclick: () => act.close() }, "Skip to the terminal"),
        h("span", { class: "wk-fill" }),
        next,
      ),
    ),
  );
  next.focus({ preventScroll: true });
}

export type MenuActions = {
  start: (sc: Scenario) => void;
  intro: () => void;
  close: () => void;
};

function countLabel(sc: Scenario): string {
  const n = sc.steps.filter((s) => s.tx).length;
  return n ? `${n} transactions` : `${sc.steps.length} steps`;
}

/** The menu of walkthroughs. */
export function renderMenu(into: HTMLElement, scenarios: Scenario[], act: MenuActions): void {
  clear(
    into,
    h(
      "div",
      { class: "wl wl-menu", role: "dialog", "aria-label": "Walkthroughs" },
      h(
        "header",
        { class: "wl-head" },
        h("h1", null, "Let me show you around"),
        h("p", { class: "wl-lead" }, "Each walkthrough moves through the real screen one step at a time. The scenarios replay real transactions on Elysium testnet."),
      ),
      h(
        "div",
        { class: "wl-cards" },
        scenarios.map((sc, i) =>
          h(
            "button",
            { class: `wl-card${i === 0 ? " first" : ""}`, type: "button", onclick: () => act.start(sc) },
            h("span", { class: "wl-card-head" }, h("b", null, sc.title), h("span", null, countLabel(sc))),
            h("span", { class: "wl-card-body" }, sc.blurb),
            h("span", { class: "wl-card-go" }, i === 0 ? "Start here" : "Start"),
          ),
        ),
      ),
      h(
        "footer",
        { class: "wl-foot" },
        h("button", { class: "wl-link", type: "button", onclick: () => act.intro() }, "Back to the welcome"),
        h("span", { class: "wk-fill" }),
        h("button", { class: "wl-link", type: "button", onclick: () => act.close() }, "Go to the terminal"),
      ),
    ),
  );
  into.querySelector<HTMLButtonElement>(".wl-card")?.focus({ preventScroll: true });
}
