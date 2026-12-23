// Small DOM helpers: create elements with props and children, no framework.

export type Child = Node | string | number | bigint | null | undefined | false | Child[];

type Props = {
  class?: string;
  style?: string;
  [key: string]: unknown;
};

function append(el: Element, child: Child): void {
  if (child === null || child === undefined || child === false) return;
  if (Array.isArray(child)) {
    child.forEach((c) => append(el, c));
    return;
  }
  el.append(child instanceof Node ? child : String(child));
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props | null = null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") el.className = String(value);
      else if (key === "style") el.setAttribute("style", String(value));
      else if (key.startsWith("on") && typeof value === "function") {
        el.addEventListener(key.slice(2), value as EventListener);
      } else if (key in el && typeof value !== "string") {
        (el as unknown as Record<string, unknown>)[key] = value;
      } else {
        el.setAttribute(key, value === true ? "" : String(value));
      }
    }
  }
  children.forEach((c) => append(el, c));
  return el;
}

export function clear(el: Element, ...children: Child[]): void {
  el.replaceChildren();
  children.forEach((c) => append(el, c));
}

export function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

export type Tone = "info" | "ok" | "error" | "warn";

/** A message line under a form: plain text and an optional link. */
export function message(el: HTMLElement, tone: Tone, text: string, link?: { href: string; label: string }): void {
  el.className = `msg msg-${tone}`;
  clear(el, text, link ? [" ", h("a", { href: link.href, target: "_blank", rel: "noreferrer" }, link.label)] : null);
}

export function clearMessage(el: HTMLElement): void {
  el.className = "msg";
  el.replaceChildren();
}

/** A labelled field wrapper. */
export function field(label: string, input: HTMLElement, hint?: string): HTMLLabelElement {
  return h("label", { class: "field" }, h("span", { class: "field-label" }, label), input, hint ? h("span", { class: "field-hint" }, hint) : null);
}

/** Label/value row in a definition list; returns the value element for later updates. */
export function kv(list: HTMLElement, label: string, mono = true): HTMLElement {
  const value = h("dd", { class: mono ? "num" : "" }, "-");
  list.append(h("div", { class: "kv" }, h("dt", null, label), value));
  return value;
}
