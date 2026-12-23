// Panel "chart": a candlestick chart drawn on a canvas. Price axis on the right, time axis at the
// bottom, volume bars along the bottom, a crosshair with an OHLC readout. Overlays from the
// account's orders: dashed lines at resting limit prices, triangles at fills, a line at the
// position's entry price. Drag to pan, wheel to zoom, double click to reset.
//
// Times are shown in UTC.
//
// Live: about 200 candles of the chosen interval, reloaded every 5 s; the last candle's close
// follows the mid. Replay: 1m candles from 90 minutes before the replayed block to 10 minutes
// after, a cyan line at the block's time, and only orders up to that block.

import "./chart.css";
import { E8 } from "../decimal";
import { h, setText } from "../dom";
import { loadCandles, type Candle, type Interval } from "../hl";
import type { Order } from "../reads";
import type { PanelHandle } from "../shell/panel";
import { assetInfo, on, store } from "../store";
import { blockTimeMs, knownBlockTime } from "./market/blocktime";
import { fmtNum, networkLabel, pxDecimals, signedPct } from "./market/fmt";
import { netPosition } from "./market/position";

const INTERVALS: Interval[] = ["1m", "5m", "15m", "1h"];
const INTERVAL_MS: Record<string, number> = { "1m": 60_000, "5m": 300_000, "15m": 900_000, "1h": 3_600_000 };
const LIVE_BARS = 200;
const REFRESH_MS = 5_000;
const RIGHT_BARS = 4; // empty slots right of the last candle
const DEFAULT_BAR_W = 8;
const TIME_H = 22;
const TOP_PAD = 30; // room for the readout
const FONT = '11px "IBM Plex Mono", ui-monospace, Menlo, monospace';
const TIME_STEPS = [60_000, 300_000, 900_000, 1_800_000, 3_600_000, 7_200_000, 14_400_000, 21_600_000, 43_200_000, 86_400_000, 172_800_000];

type Bar = { t: number; o: number; h: number; l: number; c: number; v: number };

type Colors = {
  text: string;
  text2: string;
  text3: string;
  line: string;
  lineSubtle: string;
  lineStrong: string;
  ok: string;
  crit: string;
  cyan: string;
  panel: string;
  raised: string;
  inverse: string;
};

function readColors(): Colors {
  const s = getComputedStyle(document.documentElement);
  const v = (n: string) => s.getPropertyValue(n).trim();
  return {
    text: v("--text"),
    text2: v("--text-2"),
    text3: v("--text-3"),
    line: v("--line"),
    lineSubtle: v("--line-subtle"),
    lineStrong: v("--line-strong"),
    ok: v("--ok"),
    crit: v("--crit"),
    cyan: v("--cyan"),
    panel: v("--panel"),
    raised: v("--raised"),
    inverse: v("--text-inverse"),
  };
}

const toBar = (c: Candle): Bar => ({ t: c.t, o: Number(c.o), h: Number(c.h), l: Number(c.l), c: Number(c.c), v: Number(c.v) });

/** A step of 1, 2, 2.5 or 5 times a power of ten near `raw`. */
function niceStep(raw: number): number {
  if (!(raw > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / p;
  const m = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return m * p;
}

function stepDecimals(step: number): number {
  if (step >= 1) return 0;
  return Math.min(8, Math.ceil(-Math.log10(step) - 1e-9) + (String(step).includes("25") ? 1 : 0));
}

const pad2 = (n: number) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function timeLabel(ms: number, withDay: boolean): string {
  const d = new Date(ms);
  if (withDay && d.getUTCHours() === 0 && d.getUTCMinutes() === 0) return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

function fullTime(ms: number): string {
  const d = new Date(ms);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())} UTC`;
}

export function mount(p: PanelHandle): void {
  // --- head actions
  let interval: Interval = "5m";
  const seg = h("div", { class: "seg small", role: "group", "aria-label": "Candle interval" });
  const segButtons = INTERVALS.map((iv) =>
    h(
      "button",
      {
        type: "button",
        "aria-pressed": String(iv === interval),
        onclick: () => {
          if (store.mode.kind === "replay" || interval === iv) return;
          interval = iv;
          resetView();
          void load(true);
        },
      },
      iv,
    ),
  );
  seg.append(...segButtons);
  p.actions.append(seg);

  // --- body
  const canvas = h("canvas", { class: "ch-canvas" });
  const legend = h("div", { class: "ch-legend" });
  const note = h("div", { class: "ch-note", hidden: true });
  const wrap = h("div", { class: "ch" }, canvas, legend, note);
  p.body.append(wrap);
  const ctx2 = canvas.getContext("2d");
  if (!ctx2) {
    note.hidden = false;
    setText(note, "This browser cannot draw the chart.");
    return;
  }
  const ctx: CanvasRenderingContext2D = ctx2;

  let colors = readColors();
  let bars: Bar[] = [];
  let barsKey = "";
  let loading = false;
  let loadError = "";
  let gen = 0;
  let barW = DEFAULT_BAR_W;
  let offset = 0; // candles scrolled back from the right edge
  let fitAll = false; // replay: fit every candle into the width
  let hover: { x: number; y: number } | null = null;
  const pendingBlocks = new Set<string>();
  let cssW = 0;
  let cssH = 0;
  let dpr = 1;

  const coin = (): string | undefined => (store.asset === null ? undefined : assetInfo(store.asset)?.name);
  const ivMs = (): number => INTERVAL_MS[store.mode.kind === "replay" ? "1m" : interval] ?? 60_000;

  const resetView = () => {
    barW = DEFAULT_BAR_W;
    offset = 0;
    fitAll = store.mode.kind === "replay";
  };

  // --- data

  async function load(clear: boolean): Promise<void> {
    const c = coin();
    const mode = store.mode;
    const g = ++gen;
    if (!c) {
      bars = [];
      barsKey = "";
      schedule();
      return;
    }
    const key = `${store.desk.id}:${c}:${mode.kind === "replay" ? `r${mode.block}` : interval}`;
    if (clear || key !== barsKey) {
      if (key !== barsKey) bars = [];
      loading = true;
      loadError = "";
      schedule();
    }
    let start: number;
    let end: number;
    let iv: Interval;
    if (mode.kind === "replay") {
      iv = "1m";
      start = mode.timeMs - 90 * 60_000;
      end = mode.timeMs + 10 * 60_000;
    } else {
      iv = interval;
      end = Date.now();
      start = end - LIVE_BARS * (INTERVAL_MS[iv] ?? 60_000);
    }
    try {
      const list = await loadCandles(store.desk.hl, c, iv, start, end);
      if (g !== gen) return;
      bars = list.map(toBar).sort((a, b) => a.t - b.t);
      barsKey = key;
      loadError = "";
      if (mode.kind === "live") applyMid();
    } catch (e) {
      if (g !== gen) return;
      loadError = e instanceof Error ? e.message : String(e);
    } finally {
      if (g === gen) loading = false;
    }
    schedule();
  }

  /** Moves the last candle's close to the mid; opens a new candle when its period is over. */
  function applyMid(): void {
    const c = coin();
    const m = c ? store.mids[c] : undefined;
    const last = bars[bars.length - 1];
    if (!m || !last) return;
    const px = Number(m);
    if (!Number.isFinite(px) || px <= 0) return;
    const step = ivMs();
    const now = Date.now();
    if (now >= last.t + step) {
      const t = last.t + Math.floor((now - last.t) / step) * step;
      bars.push({ t, o: last.c, h: Math.max(last.c, px), l: Math.min(last.c, px), c: px, v: 0 });
    } else {
      last.c = px;
      if (px > last.h) last.h = px;
      if (px < last.l) last.l = px;
    }
  }

  // --- overlays from the account's orders

  type Overlay = {
    resting: { px: number; isBuy: boolean; sz: bigint; nonce: bigint }[];
    fills: { px: number; isBuy: boolean; timeMs: number; sz: bigint }[];
    entry: { px: number; szE8: bigint } | null;
  };

  function orders(): Order[] {
    if (store.asset === null) return [];
    const m = store.mode;
    return m.kind === "replay" ? store.orders.filter((o) => o.elysiumBlock <= m.block) : store.orders;
  }

  function overlay(): Overlay {
    const out: Overlay = { resting: [], fills: [], entry: null };
    const asset = store.asset;
    if (asset === null) return out;
    const list = orders();
    for (const o of list) {
      if (o.kind !== 1 || o.asset !== asset) continue;
      if (o.result === 1 && o.limitPx > 0n) out.resting.push({ px: Number(o.limitPx) / 1e8, isBuy: o.isBuy, sz: o.sz - o.filledSz, nonce: o.nonce });
      if (o.filledSz > 0n && o.avgPx > 0n) {
        const tm = knownBlockTime(o.elysiumBlock);
        if (tm === undefined) {
          const k = o.elysiumBlock.toString();
          if (!pendingBlocks.has(k)) {
            pendingBlocks.add(k);
            blockTimeMs(o.elysiumBlock)
              .then(schedule, () => undefined)
              .finally(() => pendingBlocks.delete(k));
          }
          continue;
        }
        out.fills.push({ px: Number(o.avgPx) / 1e8, isBuy: o.isBuy, timeMs: tm, sz: o.filledSz });
      }
    }
    const pos = netPosition(list, asset);
    if (pos) out.entry = { px: Number(pos.entryE8) / 1e8, szE8: pos.szE8 };
    return out;
  }

  // --- geometry

  type Geo = {
    plotR: number; // right edge of the plot, left edge of the price axis
    top: number;
    candleB: number; // bottom of the candle area
    plotB: number; // bottom of the plot, top of the time axis
    volH: number;
    lo: number;
    hi: number;
    first: number; // first visible bar index
    last: number; // last visible bar index
  };

  const xOf = (i: number, g: Geo): number => g.plotR - (bars.length - 1 - i + RIGHT_BARS - offset) * barW - barW / 2;
  const yOf = (px: number, g: Geo): number => g.top + ((g.hi - px) / (g.hi - g.lo)) * (g.candleB - g.top);
  const pxAt = (y: number, g: Geo): number => g.hi - ((y - g.top) / (g.candleB - g.top)) * (g.hi - g.lo);

  /** x of a time: inside the candle that holds it, or between candles. */
  function xOfTime(ms: number, g: Geo): number | null {
    if (bars.length === 0) return null;
    const step = ivMs();
    let lo = 0;
    let hi = bars.length - 1;
    if (ms < bars[0]!.t) return xOf(0, g) - barW / 2 - ((bars[0]!.t - ms) / step) * barW;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (bars[mid]!.t <= ms) lo = mid;
      else hi = mid - 1;
    }
    const b = bars[lo]!;
    const frac = (ms - b.t) / step;
    if (lo === bars.length - 1 || frac <= 1) return xOf(lo, g) - barW / 2 + Math.min(frac, 1) * barW;
    return xOf(lo, g) + barW / 2;
  }

  function geometry(ov: Overlay, axisW: number): Geo {
    const plotR = Math.max(40, cssW - axisW);
    const plotB = cssH - TIME_H;
    const top = TOP_PAD;
    const volH = Math.max(24, Math.round((plotB - top) * 0.16));
    const candleB = plotB - Math.round(volH * 0.55);
    const g: Geo = { plotR, top, candleB, plotB, volH, lo: 0, hi: 1, first: 0, last: -1 };
    if (fitAll && bars.length > 0) {
      barW = Math.max(2, Math.min(40, plotR / (bars.length + RIGHT_BARS)));
      offset = 0;
    }
    let first = bars.length;
    let last = -1;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = bars.length - 1; i >= 0; i--) {
      const x = xOf(i, g);
      if (x < -barW) break;
      if (x > plotR + barW) continue;
      const b = bars[i]!;
      first = i;
      if (last < 0) last = i;
      if (b.l < lo) lo = b.l;
      if (b.h > hi) hi = b.h;
    }
    if (!Number.isFinite(lo)) {
      lo = 0;
      hi = 1;
    }
    // include overlay prices that are near the visible range
    const span = Math.max(hi - lo, hi * 0.002);
    const near = (px: number) => px > lo - span * 1.5 && px < hi + span * 1.5;
    const extra = [...ov.resting.map((r) => r.px), ...(ov.entry ? [ov.entry.px] : [])].filter(near);
    for (const px of extra) {
      if (px < lo) lo = px;
      if (px > hi) hi = px;
    }
    const padY = Math.max(hi - lo, hi * 0.001) * 0.08;
    g.lo = lo - padY;
    g.hi = hi + padY;
    g.first = first;
    g.last = last;
    return g;
  }

  // --- drawing

  let raf = 0;
  function schedule(): void {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      draw();
    });
  }

  const crisp = (v: number): number => (Math.round(v * dpr) + (Math.round(dpr) % 2 ? 0.5 : 0)) / dpr;

  function labelBox(text: string, x: number, y: number, bg: string, fg: string, align: "left" | "right" = "left"): void {
    const w = ctx.measureText(text).width + 10;
    const bx = align === "left" ? x : x - w;
    ctx.fillStyle = bg;
    ctx.fillRect(Math.round(bx), Math.round(y - 8), Math.round(w), 16);
    ctx.fillStyle = fg;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillText(text, bx + 5, y + 0.5);
  }

  function draw(): void {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.font = FONT;
    updateNote();
    if (cssW < 10 || cssH < 10 || bars.length === 0) {
      updateLegend(null);
      return;
    }

    const info = store.asset === null ? undefined : assetInfo(store.asset);
    const szDec = info?.szDecimals ?? 2;
    const lastBar = bars[bars.length - 1]!;
    const ov = overlay();

    // axis width from the widest price label
    const pDec = pxDecimals(String(lastBar.c), szDec);
    const axisW = Math.max(56, Math.ceil(ctx.measureText(fmtNum(lastBar.h * 1.1, pDec)).width) + 18);
    const g = geometry(ov, axisW);
    const C = colors;

    // grid and price axis
    const rows = Math.max(2, Math.floor((g.candleB - g.top) / 44));
    const step = niceStep((g.hi - g.lo) / rows);
    const dec = Math.max(stepDecimals(step), 0);
    ctx.strokeStyle = C.lineSubtle;
    ctx.lineWidth = 1;
    ctx.fillStyle = C.text3;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.beginPath();
    for (let v = Math.ceil(g.lo / step) * step; v <= g.hi; v += step) {
      const y = crisp(yOf(v, g));
      if (y < g.top - 4 || y > g.candleB + 4) continue;
      ctx.moveTo(0, y);
      ctx.lineTo(g.plotR, y);
      ctx.fillText(fmtNum(v, dec), g.plotR + 8, y);
    }
    ctx.stroke();

    // time axis
    const stepMs = TIME_STEPS.find((s) => (s / ivMs()) * barW >= 84) ?? TIME_STEPS[TIME_STEPS.length - 1]!;
    ctx.beginPath();
    ctx.textAlign = "center";
    ctx.fillStyle = C.text3;
    for (let i = Math.max(0, g.first); i <= g.last; i++) {
      const b = bars[i]!;
      if (b.t % stepMs !== 0) continue; // times are UTC, as everywhere on the page
      const x = crisp(xOf(i, g) - barW / 2);
      ctx.moveTo(x, g.top - 6);
      ctx.lineTo(x, g.plotB);
      ctx.fillText(timeLabel(b.t, stepMs >= 3_600_000), x, g.plotB + TIME_H / 2 + 1);
    }
    ctx.strokeStyle = C.lineSubtle;
    ctx.stroke();

    // axis edges
    ctx.strokeStyle = C.line;
    ctx.beginPath();
    ctx.moveTo(crisp(g.plotR), 0);
    ctx.lineTo(crisp(g.plotR), g.plotB);
    ctx.moveTo(0, crisp(g.plotB));
    ctx.lineTo(cssW, crisp(g.plotB));
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, g.plotR, g.plotB);
    ctx.clip();

    const replay = store.mode.kind === "replay" ? store.mode : null;
    const isFuture = (b: Bar) => replay !== null && b.t > replay.timeMs;

    // volume
    let vMax = 0;
    for (let i = Math.max(0, g.first); i <= g.last; i++) vMax = Math.max(vMax, bars[i]!.v);
    const bodyW = Math.max(1, Math.floor(barW * 0.7));
    if (vMax > 0) {
      for (let i = Math.max(0, g.first); i <= g.last; i++) {
        const b = bars[i]!;
        const hgt = (b.v / vMax) * g.volH;
        if (hgt < 0.5) continue;
        ctx.globalAlpha = isFuture(b) ? 0.1 : 0.28;
        ctx.fillStyle = b.c >= b.o ? C.ok : C.crit;
        const x = xOf(i, g);
        ctx.fillRect(Math.round(x - bodyW / 2), g.plotB - hgt, bodyW, hgt);
      }
      ctx.globalAlpha = 1;
    }

    // candles
    for (let i = Math.max(0, g.first); i <= g.last; i++) {
      const b = bars[i]!;
      const x = xOf(i, g);
      const color = b.c >= b.o ? C.ok : C.crit;
      ctx.globalAlpha = isFuture(b) ? 0.3 : 1;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      const cx = crisp(x);
      ctx.beginPath();
      ctx.moveTo(cx, yOf(b.h, g));
      ctx.lineTo(cx, yOf(b.l, g));
      ctx.stroke();
      if (barW >= 3) {
        const y1 = yOf(Math.max(b.o, b.c), g);
        const y2 = yOf(Math.min(b.o, b.c), g);
        ctx.fillRect(Math.round(x - bodyW / 2), Math.round(y1), bodyW, Math.max(1, Math.round(y2 - y1)));
      }
    }
    ctx.globalAlpha = 1;

    // resting orders: dashed lines at the limit price
    const axisLabels: { y: number; text: string; bg: string; fg: string }[] = [];
    ctx.setLineDash([4, 4]);
    for (const r of ov.resting) {
      const y = crisp(yOf(r.px, g));
      if (y < g.top - 20 || y > g.candleB + 20) continue;
      const color = r.isBuy ? C.ok : C.crit;
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(g.plotR, y);
      ctx.stroke();
      ctx.setLineDash([]);
      const text = `${r.isBuy ? "Buy" : "Sell"} ${fmtE8(r.sz, szDec)}  #${r.nonce}`;
      const w = ctx.measureText(text).width + 10;
      ctx.fillStyle = C.panel;
      ctx.fillRect(g.plotR - w - 8, y - 8, w, 16);
      ctx.strokeStyle = color;
      ctx.strokeRect(crisp(g.plotR - w - 8), crisp(y - 8), Math.round(w), 16);
      ctx.fillStyle = color;
      ctx.textAlign = "left";
      ctx.fillText(text, g.plotR - w - 3, y + 0.5);
      ctx.setLineDash([4, 4]);
      axisLabels.push({ y, text: fmtNum(r.px, pDec), bg: color, fg: C.inverse });
    }
    ctx.setLineDash([]);

    // position entry
    if (ov.entry) {
      const y = crisp(yOf(ov.entry.px, g));
      if (y >= g.top - 20 && y <= g.candleB + 20) {
        ctx.strokeStyle = C.text2;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(g.plotR, y);
        ctx.stroke();
        const long = ov.entry.szE8 > 0n;
        const sz = long ? ov.entry.szE8 : -ov.entry.szE8;
        const text = `Entry ${long ? "long" : "short"} ${fmtE8(sz, szDec)}`;
        labelBox(text, 8, y, C.raised, C.text);
        axisLabels.push({ y, text: fmtNum(ov.entry.px, pDec), bg: C.text2, fg: C.inverse });
      }
    }

    // fills: buy green triangle pointing up under the price, sell red triangle pointing down above
    for (const f of ov.fills) {
      if (replay && f.timeMs > replay.timeMs + 60_000) continue;
      const x = xOfTime(f.timeMs, g);
      if (x === null || x < -10 || x > g.plotR + 10) continue;
      const y = yOf(f.px, g);
      const s = 6;
      ctx.fillStyle = f.isBuy ? C.ok : C.crit;
      ctx.strokeStyle = C.panel;
      ctx.beginPath();
      if (f.isBuy) {
        ctx.moveTo(x, y + 2);
        ctx.lineTo(x - s, y + 2 + s * 1.6);
        ctx.lineTo(x + s, y + 2 + s * 1.6);
      } else {
        ctx.moveTo(x, y - 2);
        ctx.lineTo(x - s, y - 2 - s * 1.6);
        ctx.lineTo(x + s, y - 2 - s * 1.6);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // replay line
    if (replay) {
      const x = xOfTime(replay.timeMs, g);
      if (x !== null) {
        const cx = crisp(x);
        ctx.strokeStyle = C.cyan;
        ctx.beginPath();
        ctx.moveTo(cx, 0);
        ctx.lineTo(cx, g.plotB);
        ctx.stroke();
        const text = `Block ${replay.block.toLocaleString("en-US")}`;
        const w = ctx.measureText(text).width + 10;
        const bx = Math.min(Math.max(2, cx - w / 2), g.plotR - w - 2);
        labelBox(text, bx, g.plotB - 12, C.cyan, C.inverse);
      }
    }

    // crosshair lines
    if (hover && hover.x < g.plotR && hover.y < g.plotB) {
      ctx.strokeStyle = C.text3;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      const hx = crisp(hoverX(g));
      ctx.moveTo(hx, 0);
      ctx.lineTo(hx, g.plotB);
      const hy = crisp(hover.y);
      ctx.moveTo(0, hy);
      ctx.lineTo(g.plotR, hy);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();

    // last price line and label
    const lastY = crisp(yOf(lastBar.c, g));
    const lastColor = lastBar.c >= lastBar.o ? C.ok : C.crit;
    if (lastY >= g.top - 10 && lastY <= g.candleB + 10 && !replay) {
      ctx.strokeStyle = lastColor;
      ctx.setLineDash([1, 3]);
      ctx.beginPath();
      ctx.moveTo(0, lastY);
      ctx.lineTo(g.plotR, lastY);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    for (const a of axisLabels) labelBox(a.text, g.plotR + 2, a.y, a.bg, a.fg);
    if (!replay) labelBox(fmtNum(lastBar.c, pDec), g.plotR + 2, Math.min(Math.max(lastY, 8), g.plotB - 8), lastColor, C.inverse);

    // crosshair labels
    let hovered: Bar | null = null;
    if (hover && hover.x < g.plotR && hover.y < g.plotB) {
      const i = hoverIndex(g);
      hovered = i >= 0 ? bars[i]! : null;
      if (hover.y <= g.candleB) labelBox(fmtNum(pxAt(hover.y, g), pDec), g.plotR + 2, hover.y, C.lineStrong, C.text);
      if (hovered) {
        const text = fullTime(hovered.t);
        const w = ctx.measureText(text).width + 10;
        const x = Math.min(Math.max(0, hoverX(g) - w / 2), g.plotR - w);
        labelBox(text, x, g.plotB + TIME_H / 2, C.lineStrong, C.text);
      }
    }
    updateLegend(hovered ?? lastBar, pDec);
  }

  const hoverIndex = (g: Geo): number => {
    if (!hover || bars.length === 0) return -1;
    const i = Math.round(bars.length - 1 + RIGHT_BARS - offset - (g.plotR - barW / 2 - hover.x) / barW);
    return Math.max(0, Math.min(bars.length - 1, i));
  };
  const hoverX = (g: Geo): number => {
    const i = hoverIndex(g);
    return i >= 0 ? xOf(i, g) : (hover?.x ?? 0);
  };

  function fmtE8(v: bigint, szDec: number): string {
    const neg = v < 0n;
    const a = neg ? -v : v;
    const unit = 10n ** BigInt(8 - Math.min(8, szDec));
    const whole = a / E8;
    const frac = ((a % E8) / unit).toString().padStart(szDec, "0");
    return `${neg ? "-" : ""}${whole.toLocaleString("en-US")}${szDec > 0 ? "." + frac : ""}`;
  }

  // --- readout and notes

  function updateLegend(b: Bar | null, dec = 2): void {
    const c = coin();
    if (!b || !c) {
      legend.replaceChildren(c ? h("b", null, `${c} ${store.mode.kind === "replay" ? "1m" : interval}`) : "");
      return;
    }
    const up = b.c >= b.o;
    const cls = up ? "up" : "down";
    const chg = b.o > 0 ? ((b.c - b.o) / b.o) * 100 : 0;
    const item = (k: string, v: string, tone = cls) => h("span", { class: "ch-kv" }, h("i", null, k), h("span", { class: `num ${tone}` }, v));
    legend.replaceChildren(
      h("b", null, `${c} ${store.mode.kind === "replay" ? "1m" : interval}`),
      item("O", fmtNum(b.o, dec)),
      item("H", fmtNum(b.h, dec)),
      item("L", fmtNum(b.l, dec)),
      item("C", fmtNum(b.c, dec)),
      h("span", { class: `num ${cls}` }, signedPct(chg)),
      item("V", fmtNum(b.v, b.v >= 1000 ? 0 : 2), "dim"),
    );
  }

  function updateNote(): void {
    let text = "";
    if (store.asset === null) text = "Select a market.";
    else if (!coin()) text = "Loading market data.";
    else if (loadError && bars.length === 0) text = `Could not load candles: ${loadError}`;
    else if (loading && bars.length === 0) text = "Loading candles.";
    else if (bars.length === 0) text = "No candles for this period.";
    note.hidden = text === "";
    setText(note, text);
  }

  // --- size, input

  const ro = new ResizeObserver(() => {
    const r = wrap.getBoundingClientRect();
    dpr = window.devicePixelRatio || 1;
    cssW = Math.max(0, Math.floor(r.width));
    cssH = Math.max(0, Math.floor(r.height));
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    draw();
  });
  ro.observe(wrap);

  let drag: { x: number; offset: number; id: number } | null = null;
  const local = (e: PointerEvent | WheelEvent) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const clampOffset = () => {
    offset = Math.max(0, Math.min(Math.max(0, bars.length - 5), offset));
  };
  canvas.addEventListener("pointerdown", (e) => {
    drag = { x: e.clientX, offset, id: e.pointerId };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    hover = local(e);
    if (drag && drag.id === e.pointerId) {
      fitAll = false;
      offset = drag.offset + (e.clientX - drag.x) / barW;
      clampOffset();
      canvas.classList.add("dragging");
    }
    schedule();
  });
  const endDrag = (e: PointerEvent) => {
    if (drag && drag.id === e.pointerId) drag = null;
    canvas.classList.remove("dragging");
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("pointerleave", (e) => {
    if (e.pointerType === "mouse") hover = null;
    schedule();
  });
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      fitAll = false;
      const factor = Math.exp(-e.deltaY * 0.0015);
      barW = Math.max(2, Math.min(40, barW * factor));
      clampOffset();
      schedule();
    },
    { passive: false },
  );
  canvas.addEventListener("dblclick", () => {
    resetView();
    schedule();
  });

  // --- store

  const syncHead = () => {
    const c = coin();
    const replay = store.mode.kind === "replay";
    p.setSub(c ? `${c}, ${networkLabel(store.desk)}${replay ? ", replay" : ""}` : networkLabel(store.desk));
    segButtons.forEach((b, i) => {
      const iv = INTERVALS[i]!;
      b.setAttribute("aria-pressed", String(replay ? iv === "1m" : iv === interval));
      b.disabled = replay && iv !== "1m";
    });
  };

  on(["desk", "asset", "mode"], () => {
    resetView();
    syncHead();
    void load(true);
  });
  on("account", schedule);
  on("meta", () => {
    syncHead();
    if (bars.length === 0) void load(true);
  });
  on("data", schedule);
  on("mids", () => {
    if (store.mode.kind !== "live") return;
    applyMid();
    schedule();
  });

  setInterval(() => {
    if (store.mode.kind !== "live" || document.hidden || !coin()) return;
    void load(false);
  }, REFRESH_MS);

  // colours can change if the token sheet loads late
  window.addEventListener("load", () => {
    colors = readColors();
    schedule();
  });

  syncHead();
  void load(true);
}
