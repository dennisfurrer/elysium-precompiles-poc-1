// The flow strip at the top of the walkthrough card: the trader, the firm, the PropAccount with
// EL1Read and ReportedState on Elysium, the keeper and HyperCore as small boxes joined by
// hairlines. A step lights the edges it uses and sends a dot along them once, in order.

import type { Hop, Node } from "./scenarios";

const SVG = "http://www.w3.org/2000/svg";

type Rect = { x: number; y: number; w: number; h: number; label: string; title?: string };

const W = 376;
const H = 108;

const NODES: Record<Node, Rect> = {
  trader: { x: 2, y: 22, w: 60, h: 24, label: "Trader" },
  firm: { x: 2, y: 76, w: 60, h: 24, label: "Firm" },
  account: { x: 124, y: 22, w: 100, h: 24, label: "PropAccount" },
  el1: {
    x: 84,
    y: 76,
    w: 72,
    h: 24,
    label: "EL1Read",
    title: "EL1Read: an undocumented Elysium precompile that returns HyperCore data. Its behaviour may change.",
  },
  state: { x: 164, y: 76, w: 100, h: 24, label: "ReportedState" },
  keeper: { x: 302, y: 22, w: 72, h: 24, label: "Keeper" },
  core: { x: 302, y: 76, w: 72, h: 24, label: "HyperCore" },
};

type Edge = { a: Node; b: Node; from: [number, number]; to: [number, number] };

/** Each edge once, drawn from `a` to `b`. */
const EDGES: Edge[] = [
  { a: "trader", b: "account", from: [62, 34], to: [124, 34] },
  { a: "firm", b: "account", from: [62, 84], to: [136, 46] },
  { a: "account", b: "el1", from: [156, 46], to: [128, 76] },
  { a: "account", b: "state", from: [194, 46], to: [206, 76] },
  { a: "account", b: "keeper", from: [224, 34], to: [302, 34] },
  { a: "keeper", b: "core", from: [338, 46], to: [338, 76] },
  { a: "keeper", b: "state", from: [302, 46], to: [264, 84] },
];

const edgeKey = (e: Edge): string => `${e.a}-${e.b}`;

function findEdge(hop: Hop): { edge: Edge; reverse: boolean } | null {
  const [x, y] = hop.split(">") as [Node, Node];
  for (const edge of EDGES) {
    if (edge.a === x && edge.b === y) return { edge, reverse: false };
    if (edge.a === y && edge.b === x) return { edge, reverse: true };
  }
  return null;
}

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

export type Flow = {
  el: SVGSVGElement;
  /** Lights the hops' edges and boxes and runs the dot along them once. */
  show: (hops: Hop[]) => void;
  stop: () => void;
};

export function createFlow(): Flow {
  const svg = el("svg", { class: "wk-flow", viewBox: `0 0 ${W} ${H}`, role: "img" });
  svg.setAttribute("aria-label", "Trader, firm, PropAccount, EL1Read, ReportedState, keeper and HyperCore, and the calls between them");

  const group = el("rect", { class: "wk-flow-zone", x: 76, y: 4, width: 196, height: 102, rx: 6 });
  const zoneLabel = el("text", { class: "wk-flow-zone-label", x: 82, y: 15 });
  zoneLabel.textContent = "Elysium";
  svg.append(group, zoneLabel);

  const lines = new Map<string, SVGLineElement>();
  for (const e of EDGES) {
    const line = el("line", { class: "wk-flow-edge", x1: e.from[0], y1: e.from[1], x2: e.to[0], y2: e.to[1] });
    lines.set(edgeKey(e), line);
    svg.append(line);
  }

  const boxes = new Map<Node, SVGGElement>();
  for (const [id, r] of Object.entries(NODES) as [Node, Rect][]) {
    const g = el("g", { class: "wk-flow-node" });
    g.append(el("rect", { x: r.x, y: r.y, width: r.w, height: r.h, rx: 4 }));
    const t = el("text", { x: r.x + r.w / 2, y: r.y + r.h / 2 + 3.5, "text-anchor": "middle" });
    t.textContent = r.label;
    g.append(t);
    if (r.title) {
      const title = el("title", {});
      title.textContent = r.title;
      g.append(title);
    }
    boxes.set(id, g);
    svg.append(g);
  }

  const dot = el("circle", { class: "wk-flow-dot", r: 3.5, cx: -10, cy: -10, visibility: "hidden" });
  svg.append(dot);

  let raf = 0;
  const stop = () => {
    cancelAnimationFrame(raf);
    raf = 0;
    dot.setAttribute("cx", "-10");
    dot.setAttribute("cy", "-10");
    dot.setAttribute("visibility", "hidden");
  };

  const show = (hops: Hop[]) => {
    stop();
    lines.forEach((l) => l.classList.remove("on"));
    boxes.forEach((b) => b.classList.remove("on"));
    const path: { from: [number, number]; to: [number, number] }[] = [];
    for (const hop of hops) {
      const f = findEdge(hop);
      if (!f) continue;
      lines.get(edgeKey(f.edge))?.classList.add("on");
      const [x, y] = hop.split(">") as [Node, Node];
      boxes.get(x)?.classList.add("on");
      boxes.get(y)?.classList.add("on");
      path.push(f.reverse ? { from: f.edge.to, to: f.edge.from } : { from: f.edge.from, to: f.edge.to });
    }
    if (!path.length || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const HOP_MS = 520;
    const PAUSE_MS = 120;
    const start = performance.now() + 350;
    const total = path.length * (HOP_MS + PAUSE_MS);
    const frame = (now: number) => {
      const t = now - start;
      if (t < 0) {
        raf = requestAnimationFrame(frame);
        return;
      }
      if (t >= total) {
        stop();
        return;
      }
      dot.setAttribute("visibility", "visible");
      const i = Math.floor(t / (HOP_MS + PAUSE_MS));
      const seg = path[i]!;
      const local = Math.min(1, (t - i * (HOP_MS + PAUSE_MS)) / HOP_MS);
      const k = local < 0.5 ? 2 * local * local : 1 - (-2 * local + 2) ** 2 / 2;
      dot.setAttribute("cx", (seg.from[0] + (seg.to[0] - seg.from[0]) * k).toFixed(1));
      dot.setAttribute("cy", (seg.from[1] + (seg.to[1] - seg.from[1]) * k).toFixed(1));
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
  };

  return { el: svg, show, stop };
}
