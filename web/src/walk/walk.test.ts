import { describe, expect, it } from "vitest";
import txs from "../../scripts/out/txs.json";
import { arrowPaths, box, cutouts, fits, freeSpot, overlaps } from "./geometry";
import { SCENARIOS, stateTx } from "./scenarios";

const PANELS = new Set(["markets", "chart", "book", "ticket", "account", "bottom", "feed", "firm-facts", "firm-create", "firm-accounts"]);
const PARTS = /^(ticket-form|ticket-checks|ticket-call|ticket-submit|status|equity|floor|daily|target|payout|el1|snapshot|order-\d+|account-0x[0-9a-f]{40})$/;
// keeper reports found with eth_getLogs on ReportedState's Reported event
const REPORTS = new Set([
  "0x521dfb704d32b6084afe32c9d26e6d4d763781f66808c9c2de818dc3a74b99d1",
  "0xa8e9393c15d0be428969d311a04f07d1d89a640fbb296fa772f0a5c435c4b9db",
  "0xa99658e93a476ef72b4f8658b91dee034378e88669a467880cedd8de232479a3",
  "0xe276d80874430773c467c219454d5d9dd197efd2f958c2d9afe27e544b9ba175",
  "0xaab781cfc9a378ed8e2f906a2b1afe53178ed7ba4f6ae884ca8251d7cc41ed4d",
]);

describe("scenarios", () => {
  const known = new Map((txs as { hash: string; fn: string; to: string; block: string }[]).map((t) => [t.hash, t]));

  it("has the screen tour and three scenarios in the agreed order", () => {
    expect(SCENARIOS.map((s) => s.title)).toEqual(["The screen", "A real HyperCore account", "A rule closes an account", "One trade"]);
  });

  for (const sc of SCENARIOS) {
    describe(sc.title, () => {
      it("uses known transactions, in block order", () => {
        let last = 0n;
        for (const s of sc.steps) {
          if (!s.tx) continue;
          const t = known.get(s.tx);
          if (t) {
            expect(t.fn).toBe(s.fn);
            expect(t.to.toLowerCase()).toBe(s.fn === "createAccount" ? sc.desk === "hypercore" ? "0xfcbc7c538ffce7b65e89fb0b1be4b6c6beb28bdc" : "0xc77c4c5d33c02279c5dc4259332dda4705f62c9b" : sc.account.toLowerCase());
            expect(BigInt(t.block) >= last).toBe(true);
            last = BigInt(t.block);
          } else {
            expect(REPORTS.has(s.tx)).toBe(true);
            expect(s.fn).toBe("report");
          }
        }
      });

      it("ends with a summary and every step targets known panels and parts", () => {
        expect(sc.steps.at(-1)?.tx).toBeUndefined();
        expect(sc.steps.at(-1)?.end).toBe(true);
        expect(sc.steps.slice(0, -1).some((s) => s.end)).toBe(false);
        for (const s of sc.steps) {
          expect(s.panels.length).toBeGreaterThan(0);
          expect(s.panels.length).toBeLessThanOrEqual(3);
          for (const p of s.panels) expect(PANELS.has(p)).toBe(true);
          if (s.part) expect(s.part).toMatch(PARTS);
          // tabs belong to the bottom panel
          if (s.tab) expect(s.panels).toContain("bottom");
          if (s.part?.startsWith("order-")) expect(s.panels[0]).toBe("bottom");
        }
      });

      it("writes plain ASCII", () => {
        const all = [sc.title, sc.blurb, ...sc.steps.flatMap((s) => [s.title, s.say, s.text ?? "", s.action?.label ?? "", s.action?.note ?? ""])].join("\n");
        expect(all).toMatch(/^[\x20-\x7e\n]*$/);
      });

      it("keeps each step's sentence short", () => {
        for (const s of sc.steps) expect(s.say.length, s.say).toBeLessThanOrEqual(120);
      });

      it("shows the last transaction's block on the summary", () => {
        const last = sc.steps.length - 1;
        expect(stateTx(sc, last)).toBe(sc.steps[last - 1]?.tx);
      });
    });
  }
});

describe("geometry", () => {
  it("merges overlapping cut-outs and trims grazing ones", () => {
    const merged = cutouts([box(10, 10, 110, 110), box(50, 50, 150, 150)], 1000, 800);
    expect(merged).toHaveLength(1);
    const apart = cutouts([box(10, 10, 110, 110), box(112, 10, 212, 110)], 1000, 800);
    expect(apart).toHaveLength(2);
    expect(overlaps(apart[0]!, apart[1]!)).toBe(false);
  });

  it("drops boxes off screen and keeps at most three", () => {
    expect(cutouts([box(10, 2000, 100, 2100)], 1000, 800)).toHaveLength(0);
    const four = [0, 1, 2, 3].map((i) => box(10 + i * 200, 10, 150 + i * 200, 100));
    expect(cutouts(four, 1000, 800)).toHaveLength(3);
  });

  it("puts the card in the largest free area, clear of the holes", () => {
    const holes = [box(0, 0, 500, 800)];
    const spot = freeSpot(holes, 1400, 800, 440, 500);
    expect(spot).not.toBeNull();
    expect(spot!.x).toBeGreaterThan(500);
    expect(fits(holes, 1400, 800, spot!.x, spot!.y, 440, 500)).toBe(true);
    expect(freeSpot([box(0, 0, 1400, 800)], 1400, 800, 440, 500)).toBeNull();
  });

  it("draws an arrow between boxes far enough apart", () => {
    expect(arrowPaths(box(0, 0, 100, 100), box(400, 0, 500, 100), 1)?.line).toMatch(/^M/);
    expect(arrowPaths(box(0, 0, 100, 100), box(110, 0, 200, 100), 1)).toBeNull();
  });
});
