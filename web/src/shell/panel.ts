// A panel: a slab with a head (title, a muted subtitle, actions on the right) and a body.
// `data-panel` carries the panel's id: the grid places panels by it and the walkthrough finds
// them by it.

import { h, setText } from "../dom";

export type PanelHandle = {
  id: string;
  el: HTMLElement;
  head: HTMLElement;
  title: HTMLElement;
  sub: HTMLElement;
  actions: HTMLElement;
  body: HTMLElement;
  setTitle: (text: string) => void;
  setSub: (text: string) => void;
};

export function createPanel(id: string, title: string, opts: { pad?: boolean } = {}): PanelHandle {
  const t = h("div", { class: "slab-title" }, title);
  const sub = h("div", { class: "slab-sub" });
  const actions = h("div", { class: "slab-actions" });
  const head = h("div", { class: "slab-head" }, t, sub, actions);
  const body = h("div", { class: opts.pad ? "slab-body pad" : "slab-body" });
  const el = h("section", { class: "slab", "data-panel": id, "aria-label": title }, head, body);
  return {
    id,
    el,
    head,
    title: t,
    sub,
    actions,
    body,
    setTitle: (text) => setText(t, text),
    setSub: (text) => setText(sub, text),
  };
}

/** Each panel module exports one of these. */
export type PanelModule = { mount: (p: PanelHandle) => void };
