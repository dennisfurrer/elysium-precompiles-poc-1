// The walkthrough: on a first visit an introduction, then a menu of walkthroughs: a tour of the
// screen and three step by step replays of real transactions. Each step puts the page in replay mode at the transaction's block, so every
// panel shows the contracts as they were right after it, then veils the page but for up to three
// panels and draws an arrow from the card to the part that matters. The card says what happened in
// one sentence; the explanation and the transaction as read from the chain are folded under it. The design follows Atlas's walkthrough (apps/web/src/walk.rs and the
// .gl-walk rules in apps/web/styles/app.css).

import "./walk.css";
import type { Address, Hex } from "viem";
import { addressUrl, blockUrl, deployed, txUrl } from "../chain";
import { formatDecimal, formatInt, fromE8 } from "../decimal";
import { clear, h } from "../dom";
import { shortAddr } from "../format";
import { currentPage, setPage, type Page } from "../shell/layout";
import { assetName, focusPanel, on, setAccount, setAsset, setDesk, setMode, store, type Topic } from "../store";
import { loadTx, type TxInfo } from "./decode";
import { createFlow, type Flow } from "./flow";
import { INTRO_PAGES, introSeen, markIntroSeen, renderIntro, renderMenu } from "./intro";
import { arrowPaths, box, centre, cutouts, fits, freeSpot, grow, leastCovering, PAD, type Box } from "./geometry";
import { SCENARIOS, stateTx, type Scenario, type Step } from "./scenarios";

const SVG = "http://www.w3.org/2000/svg";
const PLAY_MS = 7000;
const HOLES = 3;
const CARD_WIDTHS = [420, 380, 340, 320];
/** Heights the card may be capped at (its text then scrolls) to fit beside the cut-outs. */
const CARD_CAPS = [Infinity, 560, 440];

/** Where the card stands, its width and height cap, how many cut-outs it leaves clear, for which step. */
type CardAt = { x: number; y: number; w: number; cap: number | null; n: number; ver: number };

type Saved = { desk: string; account: Address | null; asset: number | null; page: Page };

type Run = {
  sc: Scenario;
  at: number;
  /** Bumped on every step change: work started for an older step stops. */
  turn: number;
  playing: boolean;
  timer: number;
  /** What the veil shows, set once the step's data is on the page. */
  panels: string[];
  part: string | null;
  /** Card place: kept while it stays clear of what is in focus. */
  cardAt: CardAt | null;
  sig: string;
  arrowVer: number;
  drawnArrow: number;
  last: Box[];
};

type Ui = {
  root: HTMLElement;
  frames: HTMLElement[];
  arrow: SVGSVGElement;
  arrowPaths: SVGPathElement[];
  pick: HTMLElement;
  card: HTMLElement;
  flow: Flow;
  meta: HTMLElement;
  bar: HTMLElement;
  copy: HTMLElement;
  say: HTMLElement;
  more: HTMLDetailsElement;
  text: HTMLElement;
  extra: HTMLElement;
  back: HTMLButtonElement;
  play: HTMLButtonElement;
  next: HTMLButtonElement;
};

let ui: Ui | null = null;
let run: Run | null = null;
let saved: Saved | null = null;
/** Whether a scenario changed the store, so closing has something to restore. */
let touched = false;
let raf = 0;
let offKeys: (() => void) | null = null;
/** The intro page shown, or null when the intro is not on screen. */
let introPage: number | null = null;
/** Whether the user opened the explanation and the transaction; kept from step to step. */
const folds = { more: false, tx: false };
const cache = new Map<string, Promise<TxInfo>>();

const mobileQuery = (): boolean => window.matchMedia("(max-width: 759px)").matches;
const reducedMotion = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

/** Opens the introduction (on a first visit, or when asked) or the menu of walkthroughs. */
export function openWalkthrough(view: "intro" | "menu" = introSeen() ? "menu" : "intro"): void {
  const show = () => (view === "intro" ? showIntro(0) : showMenu());
  if (ui) {
    show();
    return;
  }
  saved = { desk: store.desk.id, account: store.account, asset: store.asset, page: currentPage() };
  touched = false;
  ui = build();
  document.body.append(ui.root);
  document.documentElement.classList.add("wk-open");
  offKeys = bindKeys();
  show();
  raf = requestAnimationFrame(tick);
}

// --- building

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

function build(): Ui {
  const frames: HTMLElement[] = [];
  for (let i = 0; i < HOLES; i++) frames.push(h("div", { class: "wk-frame", "data-i": String(i), "aria-hidden": "true" }));

  // the arrow, its line roughened a little by a turbulence filter so it looks drawn by hand
  const arrow = svgEl("svg", { class: "wk-arrow", "aria-hidden": "true", "data-off": "" });
  const filter = svgEl("filter", { id: "wk-pen", x: "-5%", y: "-5%", width: "110%", height: "110%" });
  filter.append(
    svgEl("feTurbulence", { type: "fractalNoise", baseFrequency: "0.04", numOctaves: "2", seed: "3", result: "n" }),
    svgEl("feDisplacementMap", { in: "SourceGraphic", in2: "n", scale: "2.2", xChannelSelector: "R", yChannelSelector: "G" }),
  );
  const defs = svgEl("defs", {});
  defs.append(filter);
  arrow.append(defs);
  const paths = [
    svgEl("path", { class: "wk-arrow-glow", pathLength: "1" }),
    svgEl("path", { class: "wk-arrow-line", pathLength: "1", filter: "url(#wk-pen)" }),
    svgEl("path", { class: "wk-arrow-head", pathLength: "1" }),
  ];
  arrow.append(...paths);

  const flow = createFlow();
  const meta = h("div", { class: "wk-meta" });
  const bar = h("div", { class: "wk-bar", role: "tablist", "aria-label": "Steps" });
  const say = h("h2", { class: "wk-say", "aria-live": "polite" });
  const text = h("p", { class: "wk-text" });
  const more = h(
    "details",
    { class: "wk-fold wk-more" },
    h(
      "summary",
      {
        onclick: (e: Event) => {
          const d = (e.currentTarget as HTMLElement).parentElement as HTMLDetailsElement;
          folds.more = !d.open;
        },
      },
      h("span", { class: "wk-fold-h" }, "Explain this step"),
    ),
    text,
  );
  const copy = h("div", { class: "wk-copy" }, say);
  const extra = h("div", { class: "wk-extra" });
  const back = h("button", { class: "wk-ghost", type: "button", onclick: () => step(-1) }, "Back");
  const play = h("button", { class: "wk-ghost wk-play", type: "button", onclick: () => togglePlay() }, "Play");
  const close = h("button", { class: "wk-x", type: "button", "aria-label": "Close the walkthrough", title: "Close", onclick: () => closeWalkthrough(true) });
  const next = h("button", { class: "wk-next", type: "button", onclick: () => step(1) }, "Next");
  const card = h(
    "div",
    { class: "wk-card", hidden: true, role: "dialog", "aria-label": "Walkthrough step" },
    h("div", { class: "wk-head" }, meta, close),
    bar,
    h("div", { class: "wk-scroll" }, copy, flow.el, more, extra),
    h("div", { class: "wk-foot" }, back, play, h("span", { class: "wk-fill" }), next),
  );

  const pick = h("div", { class: "wk-pick-wrap", hidden: true });
  // the half veil sits under the frames, so a frame's border is not dimmed with it
  const root = h("div", { class: "wk" }, h("div", { class: "wk-veil" }), h("div", { class: "wk-half", "aria-hidden": "true" }), frames);
  root.append(arrow, pick, card);
  return { root, frames, arrow, arrowPaths: paths, pick, card, flow, meta, bar, copy, say, more, text, extra, back, play, next };
}

/** Clears the step card and the veil's cut-outs, for the intro and the menu. */
function toCentre(u: Ui): void {
  stopRun();
  u.card.hidden = true;
  u.root.classList.remove("wk-half-on");
  u.root.classList.add("wk-centre");
  u.arrow.setAttribute("data-off", "");
  for (let i = 0; i < HOLES; i++) {
    setVars(u.root, `h${i}`, box(0, 0, 0, 0));
    u.frames[i]!.classList.remove("on");
  }
  u.pick.hidden = false;
  u.pick.scrollTop = 0;
}

function showIntro(page: number): void {
  const u = ui;
  if (!u) return;
  toCentre(u);
  introPage = Math.max(0, Math.min(INTRO_PAGES - 1, page));
  renderIntro(u.pick, introPage, { go: showIntro, menu: showMenu, close: () => closeWalkthrough(true) });
}

function showMenu(): void {
  const u = ui;
  if (!u) return;
  markIntroSeen();
  toCentre(u);
  introPage = null;
  renderMenu(u.pick, SCENARIOS, { start, intro: () => showIntro(0), close: () => closeWalkthrough(true) });
}

function start(sc: Scenario): void {
  const u = ui;
  if (!u) return;
  introPage = null;
  u.pick.hidden = true;
  u.root.classList.remove("wk-centre");
  u.card.hidden = false;
  u.card.classList.add("wk-jump");
  run = {
    sc,
    at: 0,
    turn: 0,
    playing: false,
    timer: 0,
    panels: [],
    part: null,
    cardAt: null,
    sig: "",
    arrowVer: 0,
    drawnArrow: 0,
    last: [],
  };
  clear(
    u.bar,
    sc.steps.map((s, i) =>
      h(
        "button",
        {
          class: "wk-seg",
          type: "button",
          role: "tab",
          title: `${i + 1}. ${s.title}`,
          "aria-label": `Step ${i + 1}: ${s.title}`,
          onclick: () => void go(i),
        },
        h("span", { class: "wk-seg-fill" }),
      ),
    ),
  );
  void go(0);
  u.next.focus({ preventScroll: true });
}

function stopRun(): void {
  if (run) {
    clearTimeout(run.timer);
    run.turn++;
  }
  ui?.flow.stop();
  run = null;
}

// --- stepping

function step(d: number): void {
  if (!run) return;
  const i = run.at + d;
  if (i < 0) return;
  if (i >= run.sc.steps.length) {
    closeWalkthrough(true);
    return;
  }
  void go(i);
}

function togglePlay(): void {
  const r = run;
  if (!r) return;
  r.playing = !r.playing;
  if (r.playing && r.at >= r.sc.steps.length - 1) r.playing = false;
  renderControls();
  clearTimeout(r.timer);
  if (r.playing) schedule();
}

function schedule(): void {
  const r = run;
  const u = ui;
  if (!r || !u || !r.playing) return;
  clearTimeout(r.timer);
  const seg = u.bar.children[r.at];
  if (seg) replay(seg, "run");
  const turn = r.turn;
  r.timer = window.setTimeout(() => {
    if (!run || run.turn !== turn) return;
    if (run.at >= run.sc.steps.length - 1) {
      run.playing = false;
      renderControls();
      return;
    }
    void go(run.at + 1);
  }, PLAY_MS);
}

function txContext(sc: Scenario) {
  const desk = store.desks.find((d) => d.id === sc.desk);
  return {
    propFirm: desk?.propFirm ?? deployed.propFirm,
    account: sc.account,
    assetName: (id: number) => sc.assetNames[id] ?? (store.desk.id === sc.desk ? assetName(id) : `#${id}`),
  };
}

function info(sc: Scenario, hash: Hex): Promise<TxInfo> {
  const key = `${sc.id}:${hash}`;
  let p = cache.get(key);
  if (!p) {
    p = loadTx(hash, txContext(sc));
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}

/** Resolves once every topic has fired after this call, or after `ms`. */
function waitTopics(topics: Topic[], ms: number): Promise<void> {
  return new Promise((resolve) => {
    const left = new Set(topics);
    const offs: (() => void)[] = [];
    let t = 0;
    const done = () => {
      offs.forEach((f) => f());
      clearTimeout(t);
      resolve();
    };
    for (const topic of topics) {
      offs.push(
        on(topic, () => {
          if (topic === "data" && !store.data && !store.dataError) return;
          left.delete(topic);
          if (left.size === 0) done();
        }),
      );
    }
    t = window.setTimeout(done, ms);
  });
}

async function go(i: number): Promise<void> {
  const r = run;
  const u = ui;
  if (!r || !u) return;
  const s = r.sc.steps[i];
  if (!s) return;
  clearTimeout(r.timer);
  r.at = i;
  const turn = ++r.turn;
  touched = true;

  renderCopy(s);
  renderControls();
  u.flow.show(s.hops);
  clear(u.extra, s.tx ? h("div", { class: "wk-loading" }, "Reading the transaction from Elysium testnet.") : null);

  const hash = stateTx(r.sc, i);
  let tx: TxInfo | null = null;
  let error: string | null = null;
  try {
    tx = hash ? await info(r.sc, hash) : null;
  } catch (e) {
    error = e instanceof Error ? (e.message.split("\n")[0] ?? "error") : String(e);
  }
  if (!run || run.turn !== turn) return;
  if (tx && s.tx && (tx.role !== s.who || tx.fn !== s.fn)) {
    console.warn(`walkthrough step ${i + 1}: the chain says ${tx.role} called ${tx.fn}, the step says ${s.who} called ${s.fn}`);
  }

  // the page as it was right after the transaction
  setDesk(r.sc.desk);
  setAccount(r.sc.account);
  setAsset(tx?.order?.asset ?? r.sc.asset);
  if (s.tab) focusPanel(`bottom:${s.tab}`);
  if (s.panels[0]) focusPanel(s.panels[0]);
  if (!hash && store.mode.kind === "replay") {
    // a step without a transaction (the screen tour) shows the page live
    const wait = waitTopics(["data"], 6000);
    setMode({ kind: "live" });
    await wait;
    if (!run || run.turn !== turn) return;
  }
  if (tx) {
    const m = store.mode;
    const same = m.kind === "replay" && m.block === tx.block && store.data?.address === r.sc.account;
    if (!same) {
      const topics: Topic[] = s.panels.some((p) => p.startsWith("firm-")) ? ["data", "accounts"] : ["data"];
      const wait = waitTopics(topics, 6000);
      setMode({ kind: "replay", block: tx.block, timeMs: tx.timeMs });
      await wait;
      if (!run || run.turn !== turn) return;
    }
  }
  if (s.tx && tx?.order) {
    const o = tx.order;
    window.dispatchEvent(
      new CustomEvent("ticket:fill", {
        detail: { asset: o.asset, isBuy: o.isBuy, sz: fromE8(o.sz), px: fromE8(o.limitPx), tif: o.tif, reduceOnly: o.reduceOnly },
      }),
    );
  }
  // the panels render on the data topic; give them two frames
  await frame();
  await frame();
  await sleep(120);
  if (!run || run.turn !== turn) return;

  renderExtra(s, s.tx ? tx : null, s.tx ? error : null);
  r.panels = s.panels.slice(0, HOLES);
  r.part = s.part ?? null;
  r.arrowVer++;
  r.sig = "";
  if (s.tab) focusPanel(`bottom:${s.tab}`);
  await frame();
  if (!run || run.turn !== turn) return;
  revealPart(r);
  scrollToTarget();
  if (r.playing) schedule();
}

// --- the card

function replay(el: Element, cls: string): void {
  el.classList.remove(cls);
  void (el as HTMLElement).getBoundingClientRect();
  el.classList.add(cls);
}

function renderCopy(s: Step): void {
  const u = ui;
  if (!u) return;
  u.say.textContent = s.say;
  u.text.textContent = s.text ?? "";
  u.more.hidden = !s.text;
  u.more.open = folds.more;
  u.flow.el.style.display = s.hops.length ? "" : "none";
  replay(u.copy, "wk-write");
}

function renderControls(): void {
  const u = ui;
  const r = run;
  if (!u || !r) return;
  const n = r.sc.steps.length;
  clear(u.meta, h("span", { class: "wk-count" }, `Step ${r.at + 1} of ${n}`), h("span", { class: "wk-sc" }, r.sc.title));
  Array.from(u.bar.children).forEach((seg, i) => {
    seg.classList.toggle("on", i === r.at);
    seg.classList.toggle("done", i < r.at);
    seg.classList.remove("run");
    seg.setAttribute("aria-selected", String(i === r.at));
  });
  u.back.disabled = r.at === 0;
  const last = r.at >= n - 1;
  u.next.textContent = last ? "Finish" : "Next";
  u.play.textContent = r.playing ? "Pause" : "Play";
  u.play.disabled = last;
  u.play.setAttribute("aria-pressed", String(r.playing));
}

const ADDR = /^0x[0-9a-fA-F]{40}$/;

function addrLink(a: string): HTMLElement {
  return h("a", { class: "link", href: addressUrl(a), target: "_blank", rel: "noreferrer", title: a }, shortAddr(a));
}

function txBlock(tx: TxInfo): HTMLElement {
  const row = (label: string, ...children: (Node | string | null)[]) => h("div", { class: "wk-row" }, h("dt", null, label), h("dd", null, children));
  const args = tx.args.length
    ? h(
        "dl",
        { class: "wk-args" },
        tx.args.map((a) => h("div", null, h("dt", null, a.label), h("dd", null, ADDR.test(a.value) ? addrLink(a.value) : a.value))),
      )
    : h("span", { class: "faint" }, "none");
  const events = tx.events.length
    ? h(
        "ul",
        { class: "wk-events" },
        tx.events.map((e) => h("li", null, h("b", null, e.name), " ", h("span", null, e.text))),
      )
    : h("span", { class: "faint" }, "none");
  const short = `${tx.hash.slice(0, 10)}...${tx.hash.slice(-8)}`;
  return h(
    "details",
    { class: "wk-fold wk-tx", open: folds.tx },
    h(
      "summary",
      {
        onclick: (e: Event) => {
          const d = (e.currentTarget as HTMLElement).parentElement as HTMLDetailsElement;
          folds.tx = !d.open;
        },
      },
      h("span", { class: "wk-fold-h" }, "Transaction"),
      h("span", { class: "wk-tx-sum" }, `${tx.role} called ${tx.fn}`),
    ),
    h(
      "dl",
      { class: "wk-rows" },
      row("From", h("b", { class: "wk-role" }, tx.role), " ", addrLink(tx.from)),
      row(
        "Call",
        `${tx.contract}.${tx.fn}`,
        tx.to ? " on " : null,
        tx.to ? addrLink(tx.to) : null,
        tx.status === "reverted" ? h("span", { class: "down" }, " reverted") : null,
      ),
      row("Args", args),
      row("Events", events),
      row("Gas", `${formatInt(tx.gasUsed)} at ${formatDecimal(tx.gasPrice, 9)} gwei`),
      row("Fee", `${tx.fee} HYPE`),
      row(
        "Block",
        h("a", { class: "link", href: blockUrl(tx.block), target: "_blank", rel: "noreferrer" }, formatInt(tx.block)),
        " ",
        h("span", { class: "dim" }, tx.time),
      ),
      row("Hash", h("a", { class: "link", href: txUrl(tx.hash), target: "_blank", rel: "noreferrer", title: tx.hash }, short)),
    ),
  );
}

function renderExtra(s: Step, tx: TxInfo | null, error: string | null): void {
  const u = ui;
  const r = run;
  if (!u || !r) return;
  if (s.tx) {
    if (tx) clear(u.extra, txBlock(tx));
    else
      clear(
        u.extra,
        h(
          "div",
          { class: "wk-error" },
          h("span", null, `Could not read the transaction: ${error ?? "no answer"}.`),
          h("button", { class: "btn small", type: "button", onclick: () => void go(r.at) }, "Retry"),
        ),
      );
    return;
  }
  if (!s.end) {
    clear(u.extra);
    return;
  }
  const action = s.action;
  const tour = !r.sc.steps.some((x) => x.tx);
  clear(
    u.extra,
    h(
      "div",
      { class: "wk-end" },
      action ? h("p", { class: "wk-end-note" }, action.note) : null,
      h(
        "div",
        { class: "wk-end-buttons" },
        action
          ? h(
              "button",
              {
                class: "btn primary",
                type: "button",
                onclick: () => {
                  closeWalkthrough(false);
                  setDesk(action.desk);
                  setAccount(action.account);
                  setPage("trade");
                  setMode({ kind: "live" });
                  focusPanel("ticket");
                },
              },
              action.label,
            )
          : null,
        h("button", { class: tour ? "btn primary" : "btn", type: "button", onclick: () => showMenu() }, tour ? "Watch a scenario" : "Back to the walkthroughs"),
        h("button", { class: "btn", type: "button", onclick: () => closeWalkthrough(true) }, "Go to the terminal"),
      ),
    ),
  );
}

// --- painting the veil, the card and the arrow

function setVars(el: HTMLElement, name: string, b: Box): void {
  el.style.setProperty(`--${name}x`, `${b.x0.toFixed(1)}px`);
  el.style.setProperty(`--${name}y`, `${b.y0.toFixed(1)}px`);
  el.style.setProperty(`--${name}w`, `${Math.max(0, b.x1 - b.x0).toFixed(1)}px`);
  el.style.setProperty(`--${name}h`, `${Math.max(0, b.y1 - b.y0).toFixed(1)}px`);
}

function rectOf(el: Element | null): Box | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 ? box(r.left, r.top, r.right, r.bottom) : null;
}

const panelEl = (id: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-panel="${id}"]`);

/** The part inside the step's first panel, if the page has it. */
function partEl(r: Run): HTMLElement | null {
  if (!r.part || !r.panels[0]) return null;
  return panelEl(r.panels[0])?.querySelector<HTMLElement>(`[data-walk="${r.part}"]`) ?? null;
}

/** The part's box cut to its panel's (the panel body may scroll), or null when little of it shows. */
function partBoxOf(r: Run): Box | null {
  const el = partEl(r);
  const b = rectOf(el);
  const p = rectOf(r.panels[0] ? panelEl(r.panels[0]) : null);
  if (!b || !p) return null;
  const c = box(Math.max(b.x0, p.x0), Math.max(b.y0, p.y0), Math.min(b.x1, p.x1), Math.min(b.y1, p.y1));
  const shown = Math.max(0, c.x1 - c.x0) * Math.max(0, c.y1 - c.y0);
  return shown >= 0.3 * (b.x1 - b.x0) * (b.y1 - b.y0) && shown > 0 ? c : null;
}

/** Scrolls the part into view inside its panel when the panel body has scrolled it away. */
function revealPart(r: Run): void {
  const el = partEl(r);
  if (el && rectOf(el) && !partBoxOf(r)) el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "auto" });
}

/** Brings the step's main target into view on screens where the page scrolls. */
function scrollToTarget(): void {
  const r = run;
  const u = ui;
  if (!r || !u || !r.panels[0]) return;
  const t = partBoxOf(r) ?? rectOf(panelEl(r.panels[0]));
  if (!t) return;
  const top = (document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0) + 8;
  const bottom = window.innerHeight - (mobileQuery() ? u.card.getBoundingClientRect().height : 0) - 8;
  if (t.y0 >= top && t.y1 <= bottom) return;
  const room = bottom - top;
  const dy = t.y1 - t.y0 > room ? t.y0 - top : t.y0 - top - (room - (t.y1 - t.y0)) / 2;
  window.scrollBy({ top: dy, behavior: reducedMotion() ? "auto" : "smooth" });
}

function tick(): void {
  raf = requestAnimationFrame(tick);
  const u = ui;
  const r = run;
  if (!u || !r || u.card.hidden) return;
  paint(u, r);
}

function paint(u: Ui, r: Run): void {
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  const mobile = mobileQuery();
  const usableH = mobile ? vh - u.card.getBoundingClientRect().height : vh;

  const partBox = partBoxOf(r);
  const raw: Box[] = [];
  if (mobile) {
    const main = partBox ?? rectOf(r.panels[0] ? panelEl(r.panels[0]) : null);
    if (main) raw.push(main);
  } else {
    for (const id of r.panels) {
      const b = rectOf(panelEl(id));
      if (b) raw.push(b);
    }
  }
  let holes = cutouts(raw, vw, usableH);
  const target = mobile ? null : partBox ? grow(partBox, PAD) : (holes[0] ?? null);

  // the card: kept where it is while it stays clear, else in the largest free area; when it
  // fits nowhere, its height is capped (its text scrolls), then the last cut-outs are dropped
  let place: CardAt | null = null;
  if (!mobile) {
    const size = (w: number, cap: number | null): number => {
      const pw = `${w}px`;
      const ph = cap === null ? "" : `${cap}px`;
      if (u.card.style.width !== pw) u.card.style.width = pw;
      if (u.card.style.maxHeight !== ph) u.card.style.maxHeight = ph;
      return Math.min(u.card.offsetHeight, vh - 32);
    };
    const focusOf = (n: number): Box[] => (target ? [...holes.slice(0, n), target] : holes.slice(0, n));
    const kept = r.cardAt;
    if (kept) {
      const n = kept.ver === r.arrowVer ? kept.n : holes.length;
      const cap = kept.ver === r.arrowVer ? kept.cap : null;
      const hh = size(kept.w, cap);
      if (fits(focusOf(n), vw, vh, kept.x, kept.y, kept.w, hh)) place = { ...kept, cap, n, ver: r.arrowVer };
    }
    const tries: { cap: number }[] = [{ cap: Infinity }, { cap: CARD_CAPS[1]! }];
    search: for (let n = holes.length; !place && n >= Math.min(1, holes.length); n--) {
      for (const t of tries) {
        for (const w0 of CARD_WIDTHS) {
          const w = Math.min(w0, vw - 32);
          const natural = size(w, null);
          const cap = natural > t.cap ? t.cap : null;
          const hh = cap === null ? natural : size(w, cap);
          const spot = freeSpot(focusOf(n), vw, vh, w, hh);
          if (spot) {
            place = { x: spot.x, y: spot.y, w, cap, n, ver: r.arrowVer };
            break search;
          }
        }
      }
    }
    if (!place) {
      const w = Math.min(CARD_WIDTHS[1]!, vw - 32);
      const cap = CARD_CAPS[CARD_CAPS.length - 1]!;
      const hh = size(w, cap);
      const p = leastCovering(focusOf(1), vw, vh, w, hh);
      place = { x: p.x, y: p.y, w, cap, n: Math.min(1, holes.length), ver: r.arrowVer };
    }
    size(place.w, place.cap);
    r.cardAt = place;
    holes = holes.slice(0, place.n);
  }
  const inner = !mobile && partBox && holes.length ? grow(partBox, 4) : null;
  const cx = place?.x ?? 0;
  const cy = place?.y ?? 0;
  const cw = place?.w ?? 0;
  const ch = place ? u.card.offsetHeight : 0;

  let sig = `${vw}x${vh}/${mobile}/${r.arrowVer}/${cx},${cy},${cw},${ch}/`;
  for (const b of [...holes, ...(inner ? [inner] : []), ...(target ? [target] : [])]) {
    sig += `${b.x0.toFixed(0)},${b.y0.toFixed(0)},${b.x1.toFixed(0)},${b.y1.toFixed(0)};`;
  }
  if (sig === r.sig) return;
  r.sig = sig;

  // the cut-outs; one that goes shrinks into its own middle
  for (let i = 0; i < HOLES; i++) {
    const b = holes[i];
    if (b) r.last[i] = b;
    const prev = r.last[i];
    const [mx, my] = prev ? centre(prev) : [vw / 2, vh / 2];
    setVars(u.root, `h${i}`, b ?? box(mx, my, mx, my));
    u.frames[i]!.classList.toggle("on", !!b);
  }
  u.root.classList.toggle("wk-half-on", !!inner);
  if (inner) setVars(u.root, "i", inner);

  if (mobile) {
    u.card.style.removeProperty("left");
    u.card.style.removeProperty("top");
    u.card.style.removeProperty("width");
    u.card.style.removeProperty("max-height");
    r.cardAt = null;
    u.arrow.setAttribute("data-off", "");
    return;
  }

  u.card.style.left = `${cx}px`;
  u.card.style.top = `${cy}px`;
  if (u.card.classList.contains("wk-jump")) {
    void u.card.offsetWidth;
    u.card.classList.remove("wk-jump");
  }

  const card = box(cx, cy, cx + cw, cy + ch);
  const bow = r.arrowVer % 2 === 0 ? 1 : -1;
  const paths = target && r.panels.length ? arrowPaths(card, target, bow) : null;
  if (paths) {
    const [glow, line, head] = u.arrowPaths;
    glow!.setAttribute("d", paths.line);
    line!.setAttribute("d", paths.line);
    head!.setAttribute("d", paths.head);
    u.arrow.removeAttribute("data-off");
    if (r.drawnArrow !== r.arrowVer) {
      r.drawnArrow = r.arrowVer;
      replay(u.arrow, "wk-draw");
    }
  } else {
    u.arrow.setAttribute("data-off", "");
  }
}

// --- keys and closing

function bindKeys(): () => void {
  const down = (e: KeyboardEvent) => {
    if (!ui) return;
    if (e.key === "Escape") {
      e.preventDefault();
      closeWalkthrough(true);
      return;
    }
    if (introPage !== null && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      e.preventDefault();
      const p = introPage + (e.key === "ArrowRight" ? 1 : -1);
      if (p >= INTRO_PAGES) showMenu();
      else if (p >= 0) showIntro(p);
      return;
    }
    if (!run || ui.card.hidden) return;
    if (e.key === "ArrowRight") {
      e.preventDefault();
      step(1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      step(-1);
    } else if (e.key === " ") {
      e.preventDefault();
      togglePlay();
    }
  };
  // a focused button would also take the space on key up
  const up = (e: KeyboardEvent) => {
    if (ui && run && !ui.card.hidden && e.key === " ") e.preventDefault();
  };
  window.addEventListener("keydown", down, true);
  window.addEventListener("keyup", up, true);
  return () => {
    window.removeEventListener("keydown", down, true);
    window.removeEventListener("keyup", up, true);
  };
}

/** Closes the walkthrough; with `restore`, puts back the desk, account, market and page the user had, live. */
export function closeWalkthrough(restore: boolean): void {
  stopRun();
  cancelAnimationFrame(raf);
  raf = 0;
  offKeys?.();
  offKeys = null;
  ui?.root.remove();
  ui = null;
  introPage = null;
  markIntroSeen();
  document.documentElement.classList.remove("wk-open");
  const s = saved;
  saved = null;
  if (restore && s && touched) {
    setDesk(s.desk);
    setAccount(s.account);
    setAsset(s.asset);
    setPage(s.page);
    setMode({ kind: "live" });
  } else if (restore && store.mode.kind === "replay") {
    setMode({ kind: "live" });
  }
  touched = false;
  document.querySelector<HTMLElement>('[data-walk="walk-button"]')?.focus({ preventScroll: true });
}
