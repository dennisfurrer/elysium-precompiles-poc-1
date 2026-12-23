// Panel "feed": how fresh the HyperCore data is. EL1Read's status() (state, halted, HyperCore
// height and time, age, blocks since update) with a sparkline of the last 120 ages in live mode,
// and the account's last reported snapshot with the two age checks orders that add risk need.

import "./feed.css";
import { blockUrl, publicClient } from "../chain";
import { formatInt, formatUsd } from "../decimal";
import { clear, h, setText } from "../dom";
import { el1StateName } from "../format";
import type { PanelHandle } from "../shell/panel";
import { isReplay, on, store } from "../store";
import { NO_ACCOUNT, kvRow, utcFull } from "./acct/ui";

const SAMPLES = 120;
const SVG_NS = "http://www.w3.org/2000/svg";

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function stateTone(state: bigint): string {
  return state === 0n ? "ok" : state === 1n ? "warn" : "crit";
}

type Check = { row: HTMLElement; value: HTMLElement; tag: HTMLElement };

function check(label: string, title: string): Check {
  const value = h("span", { class: "num" }, "-");
  const tag = h("span", { class: "feed-tag" }, "-");
  const row = h("div", { class: "feed-check", title }, h("span", { class: "feed-check-k" }, label), value, tag);
  return { row, value, tag };
}

function setCheck(c: Check, value: string, ok: boolean | null): void {
  setText(c.value, value);
  setText(c.tag, ok === null ? "-" : ok ? "pass" : "fail");
  c.tag.className = `feed-tag ${ok === null ? "" : ok ? "ok" : "crit"}`;
}

export function mount(p: PanelHandle): void {
  // --- EL1Read
  const pill = h("span", { class: "pill" }, "-");
  const age = h("span", { class: "feed-age num" }, "-");
  const line = svg("polyline", { class: "feed-line", fill: "none", points: "", "vector-effect": "non-scaling-stroke" });
  const limitLine = svg("line", { class: "feed-limit", x1: "0", x2: String(SAMPLES - 1), y1: "0", y2: "0", "vector-effect": "non-scaling-stroke" });
  const spark = svg("svg", { class: "feed-spark", viewBox: `0 0 ${SAMPLES - 1} 40`, preserveAspectRatio: "none", "aria-hidden": "true" });
  spark.append(limitLine, line);
  const sparkWrap = h("div", { class: "feed-spark-wrap", title: "EL1Read data age over the last 120 reads, one a second. A dashed line marks this account's age limit when the ages come near it." }, spark as unknown as HTMLElement);
  const sparkScale = h("div", { class: "feed-spark-scale num" }, "");

  const state = h("span", null, "-");
  const halted = h("span", null, "-");
  const height = h("span", null, "-");
  const time = h("span", null, "-");
  const since = h("span", null, "-");
  const block = h("span", null, "-");
  const el1Error = h("p", { class: "note warn" });

  const el1El = h(
    "section",
    { class: "feed-sec", "data-walk": "el1" },
    h("div", { class: "feed-head" }, h("span", { class: "sec-label" }, "EL1Read status"), pill),
    h("div", { class: "feed-age-row" }, age, h("span", { class: "feed-age-k" }, "HyperCore data age")),
    sparkWrap,
    sparkScale,
    h(
      "div",
      { class: "kvg" },
      kvRow("State", state, "0 Fresh: data is current. 1 Lagging: more than about 2 s old. 3 Stale: the sequencer stopped adding HyperCore data."),
      kvRow("Halted", halted),
      kvRow("HyperCore height", height, "The HyperCore block of the newest data Elysium has."),
      kvRow("HyperCore time", time),
      kvRow("Blocks since update", since, "Elysium blocks since the HyperCore height last moved on. 0 while it moves every block."),
      kvRow("Elysium block", block),
    ),
    el1Error,
  );

  // --- snapshot
  const verdict = h("span", { class: "pill" }, "-");
  const cState = check("EL1Read state", "Orders that add risk need state 0 (Fresh).");
  const cHalted = check("EL1Read halted", "Orders that add risk need halted to be 0.");
  const cCore = check("EL1Read age", "EL1Read's data age against this account's max EL1Read age.");
  const cSnap = check("Snapshot age", "EL1Read's HyperCore time minus the snapshot's time, against this account's max state age.");
  const sEquity = h("span", null, "-");
  const sNotional = h("span", null, "-");
  const sPositions = h("span", null, "-");
  const sAsOf = h("span", null, "-");
  const sHeight = h("span", null, "-");
  const sBlock = h("span", null, "-");
  const snapBody = h(
    "div",
    { class: "feed-snap" },
    h("div", { class: "feed-checks" }, cState.row, cHalted.row, cCore.row, cSnap.row),
    h(
      "div",
      { class: "kvg" },
      kvRow("Equity", sEquity),
      kvRow("Open notional", sNotional),
      kvRow("Positions", sPositions),
      kvRow("As of", sAsOf, "HyperCore time the keeper read the account at."),
      kvRow("HyperCore height", sHeight, "EL1Read height when the snapshot was stored."),
      kvRow("Elysium block", sBlock, "Block the snapshot was stored in."),
    ),
  );
  const snapEmpty = h("div", { class: "empty" }, NO_ACCOUNT);
  const snapEl = h(
    "section",
    { class: "feed-sec", "data-walk": "snapshot" },
    h("div", { class: "feed-head" }, h("span", { class: "sec-label" }, "Account snapshot"), verdict),
    h("p", { class: "note" }, "The keeper reads the HyperCore account and stores its equity, notional and positions in ReportedState. Orders that add risk need every check to pass; reduce-only orders skip them."),
    snapEmpty,
    snapBody,
  );

  p.body.append(
    h(
      "div",
      { class: "feed" },
      el1El,
      snapEl,
      h(
        "p",
        { class: "note feed-foot" },
        "EL1Read is an undocumented Elysium precompile at 0x0000000000000000000000000000000000000e15 that returns HyperCore data. Its behaviour may change.",
      ),
    ),
  );

  // --- samples and head block
  let samples: number[] = [];
  let head: bigint | null = null;
  let headBusy = false;

  let headAt = 0;
  // at most every 3 s: the public RPC rate-limits
  const readHead = async () => {
    if (headBusy || isReplay() || Date.now() - headAt < 3000) return;
    headBusy = true;
    headAt = Date.now();
    // main.ts reads the head block with EL1Read every second
    if (store.head !== null) head = store.head;
    headBusy = false;
  };

  const drawSpark = () => {
    const live = !isReplay();
    sparkWrap.hidden = !live;
    sparkScale.hidden = !live;
    if (!live) return;
    const limit = store.data ? store.data.rules.maxCoreAgeMs : 0;
    // scaled to the samples so their changes show; the limit line is drawn when it is in range
    const top = Math.max(...samples, 1) * 1.3;
    // floats only to place pixels
    const y = (v: number) => 40 - (v / top) * 38 - 1;
    const offset = SAMPLES - samples.length;
    line.setAttribute("points", samples.map((v, i) => `${offset + i},${y(v).toFixed(2)}`).join(" "));
    limitLine.style.display = limit && limit <= top ? "" : "none";
    if (limit && limit <= top) {
      limitLine.setAttribute("y1", y(limit).toFixed(2));
      limitLine.setAttribute("y2", y(limit).toFixed(2));
    }
    const max = samples.length ? Math.max(...samples) : 0;
    const min = samples.length ? Math.min(...samples) : 0;
    setText(sparkScale, samples.length ? `min ${formatInt(min)} ms  max ${formatInt(max)} ms${limit ? `  limit ${formatInt(limit)} ms` : ""}` : "");
  };

  const renderEl1 = () => {
    const s = store.el1;
    setText(el1Error, store.el1Error ? `Could not read EL1Read: ${store.el1Error}` : "");
    el1Error.hidden = !store.el1Error;
    if (!s) {
      setText(pill, "-");
      return;
    }
    pill.className = `pill ${stateTone(s.state)}`;
    setText(pill, el1StateName(s.state));
    setText(age, `${formatInt(s.ageMs)} ms`);
    const limit = store.data ? BigInt(store.data.rules.maxCoreAgeMs) : null;
    age.className = `feed-age num ${limit !== null && s.ageMs > limit ? "down" : ""}`;
    setText(state, `${el1StateName(s.state)} (${s.state.toString()})`);
    state.className = s.state === 0n ? "" : stateTone(s.state) === "warn" ? "warn" : "down";
    setText(halted, s.halted === 0n ? "no" : `yes (${s.halted.toString()})`);
    halted.className = s.halted === 0n ? "" : "down";
    setText(height, formatInt(s.height));
    setText(time, s.timeMs ? utcFull(Number(s.timeMs)) : "-");
    setText(since, formatInt(s.blocksSinceUpdate));
    const b = store.mode.kind === "replay" ? store.mode.block : head;
    clear(block, b !== null ? h("a", { class: "link num", href: blockUrl(b), target: "_blank", rel: "noreferrer" }, formatInt(b)) : "-");
    drawSpark();
  };

  const renderSnap = () => {
    const d = store.data;
    if (!store.account || !d) {
      snapEmpty.hidden = false;
      snapBody.hidden = true;
      setText(snapEmpty, !store.account ? NO_ACCOUNT : store.dataError ? `Could not read the account: ${store.dataError}` : "Reading the account.");
      verdict.className = "pill";
      setText(verdict, "-");
      return;
    }
    snapEmpty.hidden = true;
    snapBody.hidden = false;
    const f = d.freshness;
    const snap = f.snap;
    const has = snap.asOfMs !== 0n;
    verdict.className = `pill ${f.fresh ? "ok" : "crit"}`;
    setText(verdict, f.fresh ? "Fresh" : "Not fresh");
    verdict.title = f.fresh ? "Orders that add risk are allowed now." : "Orders that add risk are refused now.";
    const maxCore = BigInt(d.rules.maxCoreAgeMs);
    const maxState = BigInt(d.rules.maxStateAgeMs);
    setCheck(cState, `${el1StateName(f.coreState)} (${f.coreState.toString()})`, f.coreState === 0n);
    setCheck(cHalted, f.halted === 0n ? "no" : `yes (${f.halted.toString()})`, f.halted === 0n);
    setCheck(cCore, `${formatInt(f.coreAgeMs)} / ${formatInt(maxCore)} ms`, f.coreAgeMs <= maxCore);
    setCheck(cSnap, has ? `${formatInt(f.stateAgeMs)} / ${formatInt(maxState)} ms` : "never reported", has && f.stateAgeMs <= maxState);
    setText(sEquity, has ? formatUsd(snap.equity) : "-");
    setText(sNotional, has ? formatUsd(snap.notional) : "-");
    setText(sPositions, has ? formatInt(snap.positions) : "-");
    setText(sAsOf, has ? utcFull(Number(snap.asOfMs)) : "-");
    setText(sHeight, has ? formatInt(snap.coreHeight) : "-");
    clear(sBlock, has ? h("a", { class: "link num", href: blockUrl(snap.elysiumBlock), target: "_blank", rel: "noreferrer" }, formatInt(snap.elysiumBlock)) : "-");
  };

  const render = () => {
    p.setSub(isReplay() ? "At the replay block" : "Read every second");
    renderEl1();
    renderSnap();
  };

  on("el1", () => {
    if (!isReplay() && store.el1) {
      samples.push(Number(store.el1.ageMs));
      if (samples.length > SAMPLES) samples = samples.slice(-SAMPLES);
      void readHead();
    }
    renderEl1();
  });
  on(["desk", "account", "mode"], () => {
    if (isReplay()) samples = [];
    head = isReplay() ? null : head;
    render();
  });
  on("data", () => {
    renderSnap();
    drawSpark();
  });
  render();
}
