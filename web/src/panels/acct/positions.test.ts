import { describe, expect, it } from "vitest";
import type { Order } from "../../reads";
import { derivePositions, unrealized } from "./positions";

const E8 = 100_000_000n;

let nonce = 0n;
function order(p: Partial<Order>): Order {
  nonce += 1n;
  return {
    nonce,
    kind: 1,
    asset: 0,
    isBuy: true,
    reduceOnly: false,
    tif: 4,
    result: 2,
    limitPx: 0n,
    sz: 0n,
    oid: 0n,
    filledSz: 0n,
    avgPx: 0n,
    coreHeight: 0n,
    elysiumBlock: 0n,
    ...p,
  };
}

describe("derivePositions", () => {
  it("averages the entry over fills that add to a position", () => {
    const list = [
      order({ filledSz: 1n * E8, avgPx: 100n * E8 }),
      order({ filledSz: 3n * E8, avgPx: 200n * E8 }),
    ];
    const [p] = derivePositions(list);
    expect(p?.szi).toBe(4n * E8);
    expect(p?.entryPx).toBe(175n * E8);
  });

  it("keeps the entry and books realized PnL on a reducing fill", () => {
    const list = [
      order({ filledSz: 2n * E8, avgPx: 100n * E8 }),
      order({ isBuy: false, filledSz: 1n * E8, avgPx: 110n * E8 }),
    ];
    const [p] = derivePositions(list);
    expect(p?.szi).toBe(1n * E8);
    expect(p?.entryPx).toBe(100n * E8);
    expect(p?.realized).toBe(10_000_000n); // $10
  });

  it("opens at the fill price when a fill flips the side", () => {
    const list = [
      order({ filledSz: 1n * E8, avgPx: 100n * E8 }),
      order({ isBuy: false, filledSz: 3n * E8, avgPx: 90n * E8 }),
    ];
    const [p] = derivePositions(list);
    expect(p?.szi).toBe(-2n * E8);
    expect(p?.entryPx).toBe(90n * E8);
  });

  it("ignores rejected and unfilled orders and goes flat after a close-all", () => {
    const list = [
      order({ filledSz: 1n * E8, avgPx: 100n * E8 }),
      order({ result: 3, filledSz: 0n }),
      order({ asset: 1, filledSz: 5n * E8, avgPx: 10n * E8 }),
    ];
    expect(derivePositions(list)).toHaveLength(2);
    list.push(order({ kind: 3, result: 5 }));
    expect(derivePositions(list)).toHaveLength(0);
  });

  it("takes newest-first input", () => {
    const list = [order({ filledSz: 1n * E8, avgPx: 100n * E8 }), order({ isBuy: false, filledSz: 1n * E8, avgPx: 120n * E8 })].reverse();
    expect(derivePositions(list)).toHaveLength(0);
  });
});

describe("unrealized", () => {
  it("is positive for a long when the mark is above the entry and negative for a short", () => {
    expect(unrealized(2n * E8, 100n * E8, 105n * E8)).toBe(10_000_000n);
    expect(unrealized(-2n * E8, 100n * E8, 105n * E8)).toBe(-10_000_000n);
  });
});
