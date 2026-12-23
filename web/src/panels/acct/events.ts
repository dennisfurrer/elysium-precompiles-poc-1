// A PropAccount's contract events, read with eth_getLogs. The public RPC caps a getLogs range at
// 2,000 blocks, so the scan runs in windows of 2,000 blocks. It starts at the block the account
// was deployed in (found by a binary search on eth_getCode) and is kept per account, so a later
// call only scans blocks it has not seen. Sender and block time of each event are read once and
// kept as well.

import type { Address, Hex } from "viem";
import { propAccountAbi } from "../../abi/IPropAccount";
import { publicClient } from "../../chain";
import { pool } from "./ui";

type EventAbi = Extract<(typeof propAccountAbi)[number], { type: "event" }>;
const EVENTS = propAccountAbi.filter((x): x is EventAbi => x.type === "event");

export const WINDOW = 2_000n;

export type AcctEvent = {
  name: string;
  args: Record<string, unknown>;
  block: bigint;
  logIndex: number;
  tx: Hex;
};

type Cache = {
  /** First block to scan: the deploy block once found. */
  start: bigint | null;
  /** Last block scanned, inclusive; start - 1 before the first scan. */
  to: bigint;
  events: AcctEvent[];
  /** Calls for one account run one after another. */
  queue: Promise<unknown>;
};

const caches = new Map<string, Cache>();
const senders = new Map<string, Address>();
const times = new Map<bigint, number>();

/**
 * A block at most one window before the block `account` got its code, between `lo` and `hi`;
 * null if it has no code at `hi`. The search stops at window precision to save calls.
 */
async function deployBlock(account: Address, lo: bigint, hi: bigint): Promise<bigint | null> {
  const has = async (b: bigint) => (await publicClient.getCode({ address: account, blockNumber: b })) !== undefined;
  if (!(await has(hi))) return null;
  if (hi - lo <= WINDOW) return lo;
  if (await has(lo)) return lo;
  // invariant: no code at lo, code at hi
  while (hi - lo > WINDOW) {
    const mid = (lo + hi) / 2n;
    if (await has(mid)) hi = mid;
    else lo = mid;
  }
  return lo + 1n;
}

/**
 * Events of `account` up to block `until` (inclusive), newest first. `hint` is a block at or
 * before the deploy block (the desk's deploy block).
 */
export function loadEvents(account: Address, until: bigint, hint: bigint): Promise<AcctEvent[]> {
  const key = account.toLowerCase();
  let c = caches.get(key);
  if (!c) {
    c = { start: null, to: -1n, events: [], queue: Promise.resolve() };
    caches.set(key, c);
  }
  const cache = c;
  const run = async (): Promise<AcctEvent[]> => {
    if (cache.start === null) {
      const start = await deployBlock(account, hint, until).catch(() => hint);
      if (start === null) return [];
      cache.start = start;
      cache.to = start - 1n;
    }
    if (until > cache.to) {
      const windows: [bigint, bigint][] = [];
      for (let from = cache.to + 1n; from <= until; from += WINDOW) {
        const to = from + WINDOW - 1n < until ? from + WINDOW - 1n : until;
        windows.push([from, to]);
      }
      const found: AcctEvent[] = [];
      // Windows run one at a time (the public RPC rate-limits). If one fails, nothing from it on
      // is kept and the next call scans again from there.
      const results = new Map<number, AcctEvent[]>();
      await pool(
        windows.map((w, i) => [w, i] as const),
        1,
        async ([[from, to], i]) => {
          try {
            const logs = await publicClient.getLogs({ address: account, events: EVENTS, fromBlock: from, toBlock: to });
            results.set(
              i,
              logs.map((l) => ({
                name: l.eventName,
                args: (l.args ?? {}) as Record<string, unknown>,
                block: l.blockNumber,
                logIndex: l.logIndex,
                tx: l.transactionHash,
              })),
            );
          } catch {
            // left out of results
          }
        },
      );
      let scannedTo = cache.to;
      for (let i = 0; i < windows.length; i++) {
        const r = results.get(i);
        if (!r) break;
        found.push(...r);
        scannedTo = windows[i]![1];
      }
      if (found.length) {
        cache.events = [...cache.events, ...found].sort((a, b) =>
          a.block !== b.block ? (a.block > b.block ? -1 : 1) : b.logIndex - a.logIndex,
        );
      }
      cache.to = scannedTo;
    }
    return cache.events.filter((e) => e.block <= until);
  };
  const p = cache.queue.then(run, run);
  cache.queue = p.catch(() => undefined);
  return p;
}

export function senderOf(tx: Hex): Address | undefined {
  return senders.get(tx);
}

export function timeOf(block: bigint): number | undefined {
  return times.get(block);
}

/**
 * Reads the block time and the senders of each event's block that has not been read yet: one
 * eth_getBlockByNumber with transactions per block, two at a time.
 */
export async function loadDetails(list: AcctEvent[]): Promise<boolean> {
  const blocks = [...new Set(list.filter((e) => !times.has(e.block)).map((e) => e.block))];
  if (blocks.length === 0) return false;
  await pool(blocks, 2, async (n) => {
    const b = await publicClient.getBlock({ blockNumber: n, includeTransactions: true });
    times.set(n, Number(b.timestamp) * 1000);
    for (const tx of b.transactions) senders.set(tx.hash, tx.from);
  });
  return true;
}
