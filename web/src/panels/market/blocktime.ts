// Unix ms of an Elysium block, cached by block number. Orders store the Elysium block they were
// placed in; the chart places fill markers at that block's time.

import { publicClient } from "../../chain";

const cache = new Map<string, Promise<number>>();
const done = new Map<string, number>();

/** The block's time if it is already known. */
export function knownBlockTime(block: bigint): number | undefined {
  return done.get(block.toString());
}

export function blockTimeMs(block: bigint): Promise<number> {
  const key = block.toString();
  let p = cache.get(key);
  if (!p) {
    p = publicClient
      .getBlock({ blockNumber: block })
      .then((b) => {
        const ms = Number(b.timestamp) * 1000;
        done.set(key, ms);
        return ms;
      })
      .catch((e: unknown) => {
        // try again after a while, not on every frame
        setTimeout(() => cache.delete(key), 30_000);
        throw e;
      });
    cache.set(key, p);
  }
  return p;
}
