// Boxes on screen for the walkthrough: the cut-outs, where the card goes, and the arrow from the
// card to its target. Pure functions on numbers, so they can be tested without a page.

/** A box in viewport pixels: left, top, right, bottom. */
export type Box = { x0: number; y0: number; x1: number; y1: number };

export const box = (x0: number, y0: number, x1: number, y1: number): Box => ({ x0, y0, x1, y1 });
export const width = (b: Box): number => b.x1 - b.x0;
export const height = (b: Box): number => b.y1 - b.y0;
export const area = (b: Box): number => Math.max(0, width(b)) * Math.max(0, height(b));
export const grow = (b: Box, by: number): Box => box(b.x0 - by, b.y0 - by, b.x1 + by, b.y1 + by);
export const union = (a: Box, b: Box): Box => box(Math.min(a.x0, b.x0), Math.min(a.y0, b.y0), Math.max(a.x1, b.x1), Math.max(a.y1, b.y1));
export const overlaps = (a: Box, b: Box): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
export const centre = (b: Box): [number, number] => [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];

function intersection(a: Box, b: Box): Box {
  return box(Math.max(a.x0, b.x0), Math.max(a.y0, b.y0), Math.min(a.x1, b.x1), Math.min(a.y1, b.y1));
}

/** Room round what a cut-out shows, px. */
export const PAD = 3;
/** The card's distance from the screen's edge, px. */
export const EDGE = 16;
/** The card's distance from a cut-out, px. */
export const CLEAR = 24;
export const MAX_HOLES = 3;

/**
 * The cut-outs for a list of boxes: each grown by PAD and clipped to the screen. One that only
 * grazes an earlier one is trimmed back so the dark line between them stays; one that truly
 * overlaps is merged into it. Boxes off screen are dropped. At most MAX_HOLES are kept.
 */
export function cutouts(boxes: Box[], vw: number, vh: number): Box[] {
  const screen = box(2, 2, vw - 2, vh - 2);
  const out: Box[] = [];
  for (const raw of boxes) {
    let b = intersection(grow(raw, PAD), screen);
    if (width(b) <= 4 || height(b) <= 4) continue;
    for (;;) {
      const i = out.findIndex((o) => overlaps(o, b));
      if (i < 0) break;
      const a = out[i]!;
      const cut = intersection(a, b);
      if (area(cut) < 0.2 * Math.min(area(a), area(b))) {
        if (width(cut) < height(cut)) {
          if (b.x0 >= a.x0) b = { ...b, x0: a.x1 + 2 };
          else b = { ...b, x1: a.x0 - 2 };
        } else if (b.y0 >= a.y0) b = { ...b, y0: a.y1 + 2 };
        else b = { ...b, y1: a.y0 - 2 };
        if (width(b) <= 4 || height(b) <= 4) break;
      } else {
        b = union(b, a);
        out.splice(i, 1);
      }
    }
    if (width(b) > 4 && height(b) > 4) out.push(b);
  }
  while (out.length > MAX_HOLES) {
    const last = out.pop()!;
    out[out.length - 1] = union(out[out.length - 1]!, last);
  }
  return out;
}

/**
 * The largest empty rectangle of the screen that a card of `cw` by `ch` fits in, keeping CLEAR
 * from every hole and EDGE from the screen's edge; the card is centred in it. Candidate edges are
 * the screen's edges and the holes' edges, so every maximal empty rectangle is among them.
 * Returns null when the card fits nowhere.
 */
export function freeSpot(holes: Box[], vw: number, vh: number, cw: number, ch: number): { x: number; y: number; room: Box } | null {
  const avoid = holes.map((h) => grow(h, CLEAR));
  const xs = new Set<number>([EDGE, vw - EDGE]);
  const ys = new Set<number>([EDGE, vh - EDGE]);
  for (const a of avoid) {
    for (const x of [a.x0, a.x1]) if (x > EDGE && x < vw - EDGE) xs.add(x);
    for (const y of [a.y0, a.y1]) if (y > EDGE && y < vh - EDGE) ys.add(y);
  }
  const xl = [...xs].sort((p, q) => p - q);
  const yl = [...ys].sort((p, q) => p - q);
  let best: Box | null = null;
  for (let i = 0; i < xl.length; i++) {
    for (let j = i + 1; j < xl.length; j++) {
      const x0 = xl[i]!;
      const x1 = xl[j]!;
      if (x1 - x0 < cw) continue;
      for (let k = 0; k < yl.length; k++) {
        for (let l = k + 1; l < yl.length; l++) {
          const y0 = yl[k]!;
          const y1 = yl[l]!;
          if (y1 - y0 < ch) continue;
          const r = box(x0, y0, x1, y1);
          if (avoid.some((a) => overlaps(a, r))) continue;
          if (!best || area(r) > area(best)) best = r;
        }
      }
    }
  }
  if (!best) return null;
  const [cx, cy] = centre(best);
  return { x: Math.round(cx - cw / 2), y: Math.round(cy - ch / 2), room: best };
}

/**
 * Where a card that fits nowhere free goes: the place on a grid that covers the least of the
 * holes.
 */
export function leastCovering(holes: Box[], vw: number, vh: number, cw: number, ch: number): { x: number; y: number } {
  const spanX = Math.max(0, vw - 2 * EDGE - cw);
  const spanY = Math.max(0, vh - 2 * EDGE - ch);
  let best = { x: EDGE, y: EDGE, cost: Infinity };
  for (let gx = 0; gx <= 8; gx++) {
    for (let gy = 0; gy <= 8; gy++) {
      const x = EDGE + (spanX * gx) / 8;
      const y = EDGE + (spanY * gy) / 8;
      const b = box(x, y, x + cw, y + ch);
      const cost = holes.reduce((s, h) => s + area(intersection(b, h)), 0);
      if (cost < best.cost) best = { x, y, cost };
    }
  }
  return { x: Math.round(best.x), y: Math.round(best.y) };
}

/** Whether a card at x, y of cw by ch stays on screen and clear of every hole. */
export function fits(holes: Box[], vw: number, vh: number, x: number, y: number, cw: number, ch: number): boolean {
  const b = box(x, y, x + cw, y + ch);
  if (b.x0 < EDGE / 2 || b.y0 < EDGE / 2 || b.x1 > vw - EDGE / 2 || b.y1 > vh - EDGE / 2) return false;
  return !holes.some((h) => overlaps(b, grow(h, CLEAR / 2)));
}

/** Where the ray from a box's middle towards `to` leaves the box, and the outward normal there. */
function exit(b: Box, to: [number, number]): { p: [number, number]; n: [number, number] } {
  const [cx, cy] = centre(b);
  const dx = to[0] - cx;
  const dy = to[1] - cy;
  const len = Math.max(Math.hypot(dx, dy), 0.001);
  const ux = dx / len;
  const uy = dy / len;
  const tx = width(b) / 2 / Math.max(Math.abs(ux), 1e-6);
  const ty = height(b) / 2 / Math.max(Math.abs(uy), 1e-6);
  if (tx < ty) return { p: [cx + ux * tx, cy + uy * tx], n: [Math.sign(ux), 0] };
  return { p: [cx + ux * ty, cy + uy * ty], n: [0, Math.sign(uy)] };
}

const f1 = (v: number): string => v.toFixed(1);

/**
 * The arrow from the card to its target: it leaves the card towards the target, bows to one
 * side, and comes in square to the side of the target it points at. Returns the line and the
 * head as SVG path data, or null when the two are too close for an arrow.
 */
export function arrowPaths(from: Box, to: Box, bow: number): { line: string; head: string } | null {
  const s0 = exit(from, centre(to));
  const e0 = exit(to, centre(from));
  const s: [number, number] = [s0.p[0] + s0.n[0] * 14, s0.p[1] + s0.n[1] * 14];
  const e: [number, number] = [e0.p[0] + e0.n[0] * 12, e0.p[1] + e0.n[1] * 12];
  const len = Math.hypot(e[0] - s[0], e[1] - s[1]);
  if (len < 48) return null;
  const reach = Math.min(180, Math.max(30, len * 0.42));
  const nx = -(e[1] - s[1]) / len;
  const ny = (e[0] - s[0]) / len;
  const p1 = [s[0] + s0.n[0] * reach + nx * reach * 0.4 * bow, s[1] + s0.n[1] * reach + ny * reach * 0.4 * bow];
  const p2 = [e[0] + e0.n[0] * reach, e[1] + e0.n[1] * reach];
  const line = `M${f1(s[0])} ${f1(s[1])} C${f1(p1[0]!)} ${f1(p1[1]!)} ${f1(p2[0]!)} ${f1(p2[1]!)} ${f1(e[0])} ${f1(e[1])}`;
  const ux = -e0.n[0];
  const uy = -e0.n[1];
  const wing = (a: number, l: number): [number, number] => {
    const c = Math.cos(a);
    const si = Math.sin(a);
    return [e[0] - (ux * c - uy * si) * l, e[1] - (ux * si + uy * c) * l];
  };
  const a = wing(0.5, 15);
  const b = wing(-0.46, 14);
  const head = `M${f1(a[0])} ${f1(a[1])} L${f1(e[0])} ${f1(e[1])} L${f1(b[0])} ${f1(b[1])}`;
  return { line, head };
}
