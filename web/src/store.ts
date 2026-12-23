// The page's one store: which desk, account and market are selected, whether the page shows the
// chain now (live) or as it was at a past block (replay, used by the walkthrough), and the data
// the poller last read. Panels read from here and subscribe to topics; only main.ts's poller and
// the setters below write.

import type { Address } from "viem";
import { deployed, type Desk } from "./chain";
import type { AssetCtx, PerpAsset } from "./hl";
import type { AccountData, AccountSummary, El1Status, Order } from "./reads";
import type { Connection } from "./wallet";

/** Live: read the latest block and poll. Replay: read everything at `block`, do not poll. */
export type Mode =
  | { kind: "live" }
  | {
      kind: "replay";
      /** Elysium block the contracts are read at. */
      block: bigint;
      /** Unix ms of that block: the chart centres on it. */
      timeMs: number;
    };

export type Topic =
  | "conn" // wallet connected or disconnected
  | "desk" // desk changed (also resets account and asset)
  | "account" // selected account changed
  | "asset" // selected market changed
  | "mode" // live or replay changed
  | "el1" // EL1Read status read
  | "data" // selected account's data and orders read
  | "accounts" // the desk's account list read
  | "meta" // the desk's Hyperliquid metadata loaded
  | "mids" // mids and asset contexts read
  | "focus"; // a panel asked to be shown (mobile tabs, walkthrough)

export type Store = {
  desks: Desk[];
  desk: Desk;
  account: Address | null;
  /** HyperCore asset id of the selected market. */
  asset: number | null;
  mode: Mode;
  conn: Connection | null;
  el1: El1Status | null;
  el1Error: string | null;
  /** Unix ms when `el1` was read. */
  el1ReadAt: number;
  /** Latest Elysium block number, read with `el1`. */
  head: bigint | null;
  data: AccountData | null;
  dataError: string | null;
  orders: Order[];
  accounts: AccountSummary[];
  meta: PerpAsset[] | null;
  mids: Record<string, string>;
  ctxs: AssetCtx[];
  /** Id of the panel last asked to be shown. */
  focus: string | null;
};

const desks = deployed.desks;

export const store: Store = {
  desks,
  desk: desks[0]!,
  account: null,
  asset: null,
  mode: { kind: "live" },
  conn: null,
  el1: null,
  el1Error: null,
  el1ReadAt: 0,
  head: null,
  data: null,
  dataError: null,
  orders: [],
  accounts: [],
  meta: null,
  mids: {},
  ctxs: [],
  focus: null,
};

const listeners = new Map<Topic, Set<() => void>>();

/** Subscribes to a topic; returns the unsubscribe function. */
export function on(topic: Topic | Topic[], fn: () => void): () => void {
  const topics = Array.isArray(topic) ? topic : [topic];
  for (const t of topics) {
    let set = listeners.get(t);
    if (!set) listeners.set(t, (set = new Set()));
    set.add(fn);
  }
  return () => topics.forEach((t) => listeners.get(t)?.delete(fn));
}

export function emit(topic: Topic): void {
  listeners.get(topic)?.forEach((fn) => {
    try {
      fn();
    } catch (e) {
      console.error(`listener for ${topic}`, e);
    }
  });
}

/** The block reads should use: undefined in live mode. */
export function at(): bigint | undefined {
  return store.mode.kind === "replay" ? store.mode.block : undefined;
}

export function isReplay(): boolean {
  return store.mode.kind === "replay";
}

export function setDesk(id: string): void {
  const d = store.desks.find((x) => x.id === id);
  if (!d || d === store.desk) return;
  store.desk = d;
  store.account = null;
  store.asset = null;
  store.data = null;
  store.orders = [];
  store.accounts = [];
  store.meta = null;
  store.mids = {};
  store.ctxs = [];
  emit("desk");
  writeHash();
}

export function setAccount(a: Address | null): void {
  if (a === store.account) return;
  store.account = a;
  store.data = null;
  store.dataError = null;
  store.orders = [];
  emit("account");
  emit("data");
  writeHash();
}

export function setAsset(id: number | null): void {
  if (id === store.asset) return;
  store.asset = id;
  emit("asset");
}

export function setMode(m: Mode): void {
  store.mode = m;
  emit("mode");
}

/** Asks the layout to show a panel: switches the mobile tab, scrolls it into view. */
export function focusPanel(id: string): void {
  store.focus = id;
  emit("focus");
}

export function assetName(id: number): string {
  return store.meta?.[id]?.name ?? `#${id}`;
}

export function assetInfo(id: number): PerpAsset | undefined {
  return store.meta?.[id];
}

/** Mid of a HyperCore asset id as a decimal string, if known. */
export function midOf(id: number): string | undefined {
  const name = store.meta?.[id]?.name;
  return name ? store.mids[name] : undefined;
}

/** #desk/account in the URL so a link opens the same account. */
function writeHash(): void {
  const parts = [store.desk.id];
  if (store.account) parts.push(store.account);
  const next = `#${parts.join("/")}`;
  if (location.hash !== next) history.replaceState(null, "", next);
}

export function readHash(): { desk?: string; account?: string } {
  const [desk, account] = location.hash.replace(/^#/, "").split("/");
  return { desk: desk || undefined, account: account || undefined };
}
