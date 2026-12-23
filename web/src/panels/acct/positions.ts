// Positions derived from the account's orders, for the paper desk and for replay: the sum of
// signed filled sizes per asset, the entry price as the fill-weighted average of the fills that
// opened the position, and the realized PnL of the fills that reduced it. A carried-out close-all
// order (kind 3, result 5) makes every position flat. Exact integer math only.

import type { Order } from "../../reads";

export type DerivedPosition = {
  asset: number;
  /** Signed size, 1e8: positive long, negative short. */
  szi: bigint;
  /** Average entry price, 1e8. */
  entryPx: bigint;
  /** Realized PnL of reducing fills since the position was last flat, micro-USD. */
  realized: bigint;
};

const ORDER = 1;
const CLOSE_ALL = 3;
const RESTING = 1;
const FILLED = 2;
const CANCELLED = 4;
const DONE = 5;

const abs = (v: bigint): bigint => (v < 0n ? -v : v);

/** px (1e8) times size (1e8) to micro-USD. */
const micro = (pxE8: bigint, szE8: bigint): bigint => (pxE8 * szE8) / 10_000_000_000n;

/**
 * Orders in any order. Fills are taken from orders with a filled size: filled (2), and also
 * resting (1) or cancelled (4) orders that were partly filled, since the keeper reports the
 * cumulative filled size on each report.
 */
export function derivePositions(orders: readonly Order[]): DerivedPosition[] {
  const sorted = [...orders].sort((a, b) => (a.nonce < b.nonce ? -1 : a.nonce > b.nonce ? 1 : 0));
  const book = new Map<number, DerivedPosition>();
  for (const o of sorted) {
    if (o.kind === CLOSE_ALL && o.result === DONE) {
      book.clear();
      continue;
    }
    if (o.kind !== ORDER || o.filledSz === 0n) continue;
    if (o.result !== FILLED && o.result !== RESTING && o.result !== CANCELLED) continue;
    const px = o.avgPx !== 0n ? o.avgPx : o.limitPx;
    const fill = o.isBuy ? o.filledSz : -o.filledSz;
    const p = book.get(o.asset) ?? { asset: o.asset, szi: 0n, entryPx: 0n, realized: 0n };
    apply(p, fill, px);
    book.set(o.asset, p);
  }
  return [...book.values()].filter((p) => p.szi !== 0n).sort((a, b) => a.asset - b.asset);
}

function apply(p: DerivedPosition, fill: bigint, px: bigint): void {
  const pos = p.szi;
  if (pos === 0n || pos > 0n === fill > 0n) {
    const size = abs(pos) + abs(fill);
    p.entryPx = (p.entryPx * abs(pos) + px * abs(fill)) / size;
    p.szi = pos + fill;
    if (pos === 0n) p.realized = 0n;
    return;
  }
  const closed = abs(fill) < abs(pos) ? abs(fill) : abs(pos);
  const pnl = micro(px - p.entryPx, closed);
  p.realized += pos > 0n ? pnl : -pnl;
  const next = pos + fill;
  if (next === 0n) {
    p.szi = 0n;
    p.entryPx = 0n;
  } else if (next > 0n !== pos > 0n) {
    // flipped: the rest opens a new position at this fill's price
    p.szi = next;
    p.entryPx = px;
  } else {
    p.szi = next;
  }
}

/** Unrealized PnL in micro-USD of a signed 1e8 size at a 1e8 mark. */
export function unrealized(szi: bigint, entryPx: bigint, markE8: bigint): bigint {
  return micro(markE8 - entryPx, szi);
}

/** Value of a position in micro-USD at a 1e8 mark. */
export function positionValue(szi: bigint, markE8: bigint): bigint {
  return micro(markE8, abs(szi));
}
