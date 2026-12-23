// Net position of an account in one asset, worked out from its orders as the contract stores
// them: every Order with a filled size counts at its average price, and a Close all that the
// keeper reported done (result 5) leaves the account flat. Exact bigint math, 1e8 units.

import type { Order } from "../../reads";

export type Position = {
  /** Signed size, 1e8: positive long, negative short. */
  szE8: bigint;
  /** Average entry price, 1e8. */
  entryE8: bigint;
};

const KIND_ORDER = 1;
const KIND_CLOSE_ALL = 3;
const RESULT_DONE = 5;

/** `orders` newest first, as store.orders holds them. Returns null when flat. */
export function netPosition(orders: readonly Order[], asset: number): Position | null {
  let sz = 0n;
  let entry = 0n;
  for (let i = orders.length - 1; i >= 0; i--) {
    const o = orders[i]!;
    if (o.kind === KIND_CLOSE_ALL && o.result === RESULT_DONE) {
      sz = 0n;
      entry = 0n;
      continue;
    }
    if (o.kind !== KIND_ORDER || o.asset !== asset || o.filledSz === 0n || o.avgPx === 0n) continue;
    const delta = o.isBuy ? o.filledSz : -o.filledSz;
    const next = sz + delta;
    if (sz === 0n || (sz > 0n) === (delta > 0n)) {
      // opening or adding: weighted average entry
      const absSz = sz < 0n ? -sz : sz;
      entry = (entry * absSz + o.avgPx * o.filledSz) / (absSz + o.filledSz);
    } else if (next !== 0n && (next > 0n) !== (sz > 0n)) {
      // flipped through zero: the rest opens at this fill's price
      entry = o.avgPx;
    }
    sz = next;
    if (sz === 0n) entry = 0n;
  }
  return sz === 0n ? null : { szE8: sz, entryE8: entry };
}
