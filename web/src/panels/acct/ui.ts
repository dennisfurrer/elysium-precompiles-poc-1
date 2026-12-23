// Small pieces shared by the account, bottom, feed and firm panels: status pills, address links,
// role checks, the replay note, empty states and time formatting.

import "./common.css";
import { isAddressEqual, type Address } from "viem";
import { addressUrl, txUrl } from "../../chain";
import { h, type Child } from "../../dom";
import type { ErrorContext } from "../../errors";
import { CLOSE_REASONS, shortAddr, statusName } from "../../format";
import { HL_APP_URL } from "../../hl";
import type { AccountData } from "../../reads";
import { assetName, isReplay, store } from "../../store";

export const REPLAY_NOTE = "Replay: read only";

/** Pill class for an account status: Pending info, Active ok, Closing warn, Closed crit or plain. */
export function statusTone(status: number, closeReason: number): string {
  if (status === 0) return "info";
  if (status === 1) return "ok";
  if (status === 2) return "warn";
  if (status === 3) return closeReason === 1 || closeReason === 2 ? "crit" : "";
  return "";
}

/** "Closed: drawdown floor broken", "Closing: halted by the firm", "Active". */
export function statusText(status: number, closeReason: number): string {
  const name = statusName(status);
  if ((status === 2 || status === 3) && closeReason) {
    const r = CLOSE_REASONS[closeReason] ?? `reason ${closeReason}`;
    return closeReason === 1 || closeReason === 2 ? `${name}: ${r} broken` : `${name}: ${r}`;
  }
  return name;
}

export function statusPill(status: number, closeReason: number): HTMLElement {
  return h("span", { class: `pill ${statusTone(status, closeReason)}` }, statusText(status, closeReason));
}

/** An Elysium explorer link to an address, shortened, full address on hover. */
export function addrLink(a: string, short = true): HTMLElement {
  return h("a", { class: "link num", href: addressUrl(a), target: "_blank", rel: "noreferrer", title: a }, short ? shortAddr(a) : a);
}

export function txLink(hash: string): HTMLElement {
  return h("a", { class: "link num", href: txUrl(hash), target: "_blank", rel: "noreferrer", title: hash }, shortAddr(hash));
}

/** The core account: a Hyperliquid explorer link on the HyperCore desk, plain text on paper. */
export function coreLink(a: string, short = true): HTMLElement {
  if (store.desk.venue !== "hypercore") {
    return h("span", { class: "num", title: `${a} (simulated by the paper venue)` }, short ? shortAddr(a) : a);
  }
  return h(
    "a",
    { class: "link num", href: `${HL_APP_URL[store.desk.hl]}/explorer/address/${a}`, target: "_blank", rel: "noreferrer", title: a },
    short ? shortAddr(a) : a,
  );
}

export function same(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  try {
    return isAddressEqual(a as Address, b as Address);
  } catch {
    return false;
  }
}

/** Whether the connected wallet is `a`. */
export function isMe(a: string | null | undefined): boolean {
  return same(store.conn?.address, a);
}

export function canWrite(): boolean {
  return !isReplay();
}

/** A plain empty state inside a panel body. */
export function empty(text: string, ...more: Child[]): HTMLElement {
  return h("div", { class: "empty" }, text, more);
}

export const NO_ACCOUNT = "No account selected. Pick one in the top bar, or open one from the Firm page.";

export function errCtx(d: AccountData | null): ErrorContext {
  return {
    maxCoreAgeMs: d ? BigInt(d.rules.maxCoreAgeMs) : undefined,
    maxStateAgeMs: d ? BigInt(d.rules.maxStateAgeMs) : undefined,
    maxLeverageX100: d ? BigInt(d.rules.maxLeverageX100) : undefined,
    assetName,
  };
}

const pad = (n: number): string => String(n).padStart(2, "0");

/** Unix ms to "2026-12-21 10:04:05 UTC". */
export function utcFull(ms: number): string {
  return new Date(ms).toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

/** Unix ms to "12-21 10:04:05" (UTC). */
export function utcShort(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

/** A label and value row for a `.kvg` grid. */
export function kvRow(label: string, value: Child, title?: string): HTMLElement {
  return h("div", { class: "kvg-row", title }, h("span", { class: "kvg-k" }, label), h("span", { class: "kvg-v" }, value));
}

/** Runs `fn` over `items` with at most `limit` running at once. */
export async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  const worker = async (): Promise<void> => {
    while (i < items.length) {
      const item = items[i++]!;
      try {
        await fn(item);
      } catch {
        // a failed item is left out; the caller retries on its next poll
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** Signed micro-USD with a leading "+" for gains. */
export function signedUsd(v: bigint, fmt: (m: bigint) => string): string {
  return v > 0n ? `+${fmt(v)}` : fmt(v);
}

/** Class for the sign of a value: up, down or none. */
export function signClass(v: bigint): string {
  return v > 0n ? "up" : v < 0n ? "down" : "";
}
