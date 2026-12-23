import { describe, expect, it } from "vitest";
import {
  formatBps,
  formatDecimal,
  formatInt,
  formatUsd,
  fromE8,
  marketLimitPx,
  notionalMicro,
  parseDecimal,
  parseDecimalExact,
  roundPerpPx,
  roundSizeDown,
  toE8,
} from "./decimal";

describe("parse and format", () => {
  it("parses to 1e8", () => {
    expect(toE8("1")).toBe(100_000_000n);
    expect(toE8("0.00000001")).toBe(1n);
    expect(toE8("87234.5")).toBe(8_723_450_000_000n);
    expect(toE8(".5")).toBe(50_000_000n);
    expect(toE8("5.")).toBe(500_000_000n);
    expect(toE8("1,234.5")).toBe(123_450_000_000n);
  });

  it("rounds extra decimals in the given direction", () => {
    expect(toE8("0.123456789")).toBe(12_345_678n);
    expect(toE8("0.123456789", "up")).toBe(12_345_679n);
    expect(toE8("0.123456780", "up")).toBe(12_345_678n);
  });

  it("refuses bad input", () => {
    expect(() => toE8("")).toThrow();
    expect(() => toE8(".")).toThrow();
    expect(() => toE8("-1")).toThrow();
    expect(() => toE8("1e5")).toThrow();
    expect(() => toE8("abc")).toThrow();
    expect(() => parseDecimalExact("1.234", 2)).toThrow();
    expect(parseDecimalExact("1.230", 2)).toBe(123n);
  });

  it("formats 1e8 values", () => {
    expect(fromE8(100_000_000n)).toBe("1");
    expect(fromE8(1n)).toBe("0.00000001");
    expect(fromE8(123_456_789_000_000n, true)).toBe("1,234,567.89");
    expect(fromE8(0n)).toBe("0");
    expect(formatDecimal(-150n, 2)).toBe("-1.5");
    expect(formatDecimal(100n, 2, { minDecimals: 2 })).toBe("1.00");
  });

  it("round trips", () => {
    for (const s of ["0", "1", "0.1", "123.45678901", "99999.99999999"]) {
      expect(fromE8(toE8(s))).toBe(s.replace(/\.?0+$/, "") || "0");
    }
  });

  it("formats micro-USD", () => {
    expect(formatUsd(1_234_560_000n)).toBe("$1,234.56");
    expect(formatUsd(0n)).toBe("$0.00");
    expect(formatUsd(5_000n)).toBe("$0.01");
    expect(formatUsd(4_999n)).toBe("$0.00");
    expect(formatUsd(-2_500_000n)).toBe("-$2.50");
    expect(formatUsd(-1n)).toBe("$0.00");
    expect(formatUsd(100_000_000_000n)).toBe("$100,000.00");
  });

  it("formats bps and integers", () => {
    expect(formatBps(1000)).toBe("10%");
    expect(formatBps(25n)).toBe("0.25%");
    expect(formatInt(2431)).toBe("2,431");
    expect(formatInt(-1234567n)).toBe("-1,234,567");
  });

  it("parses rule inputs", () => {
    expect(parseDecimalExact("5", 2)).toBe(500n); // leverage x100
    expect(parseDecimalExact("10", 2)).toBe(1000n); // percent to bps
    expect(parseDecimalExact("50000", 6)).toBe(50_000_000_000n); // USD to micro
    expect(parseDecimal("2.5", 2)).toBe(250n);
  });
});

describe("HyperCore price rounding", () => {
  it("keeps valid prices unchanged", () => {
    expect(roundPerpPx(toE8("87234"), 5, "up")).toBe(toE8("87234"));
    expect(roundPerpPx(toE8("3456.7"), 4, "down")).toBe(toE8("3456.7"));
    expect(roundPerpPx(toE8("0.12345"), 0, "down")).toBe(toE8("0.12345"));
  });

  it("limits to 5 significant figures", () => {
    expect(roundPerpPx(toE8("3456.78"), 4, "down")).toBe(toE8("3456.7"));
    expect(roundPerpPx(toE8("3456.71"), 4, "up")).toBe(toE8("3456.8"));
    expect(roundPerpPx(toE8("1.234567"), 0, "down")).toBe(toE8("1.2345"));
    expect(roundPerpPx(toE8("1.234567"), 0, "up")).toBe(toE8("1.2346"));
    expect(roundPerpPx(toE8("0.001234567"), 0, "down")).toBe(toE8("0.001234"));
  });

  it("allows integer prices with more than 5 significant figures", () => {
    expect(roundPerpPx(toE8("123456.7"), 5, "down")).toBe(toE8("123456"));
    expect(roundPerpPx(toE8("123456.2"), 5, "up")).toBe(toE8("123457"));
    expect(roundPerpPx(toE8("1234567"), 5, "up")).toBe(toE8("1234567"));
  });

  it("limits decimals to 6 - szDecimals", () => {
    // szDecimals 5 (BTC): at most 1 decimal
    expect(roundPerpPx(toE8("9.87654"), 5, "down")).toBe(toE8("9.8"));
    expect(roundPerpPx(toE8("9.87654"), 5, "up")).toBe(toE8("9.9"));
    // szDecimals 2: at most 4 decimals, fewer than 5 sig figs here
    expect(roundPerpPx(toE8("0.0123456"), 2, "down")).toBe(toE8("0.0123"));
    expect(roundPerpPx(toE8("0.0123456"), 2, "up")).toBe(toE8("0.0124"));
    // szDecimals 6: integers only
    expect(roundPerpPx(toE8("12.5"), 6, "down")).toBe(toE8("12"));
    expect(roundPerpPx(toE8("12.5"), 6, "up")).toBe(toE8("13"));
  });

  it("carries over a digit when rounding up", () => {
    expect(roundPerpPx(toE8("99999.5"), 5, "up")).toBe(toE8("100000"));
    expect(roundPerpPx(toE8("9.99999"), 0, "up")).toBe(toE8("10"));
  });

  it("refuses a price that rounds to zero", () => {
    expect(() => roundPerpPx(toE8("0.0001"), 5, "down")).toThrow();
    expect(() => roundPerpPx(0n, 0, "up")).toThrow();
  });
});

describe("market order slippage bound", () => {
  it("buys round up and never tighten the bound", () => {
    // BTC mid 87234.5, 1%: 88106.845 -> integer allowed -> 88107
    expect(marketLimitPx(toE8("87234.5"), "1", true, 5)).toBe(toE8("88107"));
    // ETH mid 3456.78, 1%: 3491.3478 -> 5 sig figs up -> 3491.4
    expect(marketLimitPx(toE8("3456.78"), "1", true, 4)).toBe(toE8("3491.4"));
  });

  it("sells round down", () => {
    // BTC mid 87234.5, 1%: 86362.155 -> 86362
    expect(marketLimitPx(toE8("87234.5"), "1", false, 5)).toBe(toE8("86362"));
    // ETH 3456.78 * 0.99 = 3422.2122 -> 3422.2
    expect(marketLimitPx(toE8("3456.78"), "1", false, 4)).toBe(toE8("3422.2"));
  });

  it("supports fractional slippage", () => {
    // 2.0 * 1.005 = 2.01
    expect(marketLimitPx(toE8("2"), "0.5", true, 0)).toBe(toE8("2.01"));
    expect(marketLimitPx(toE8("2"), "0.5", false, 0)).toBe(toE8("1.99"));
  });

  it("checks the bound against mid", () => {
    const mid = toE8("0.123456");
    const buy = marketLimitPx(mid, "1", true, 0);
    const sell = marketLimitPx(mid, "1", false, 0);
    expect(buy * 100n >= mid * 101n).toBe(true);
    expect(sell * 100n <= mid * 99n).toBe(true);
  });

  it("refuses a sell slippage of 100% or more", () => {
    expect(() => marketLimitPx(toE8("10"), "100", false, 0)).toThrow();
  });
});

describe("sizes and notional", () => {
  it("rounds sizes down to szDecimals", () => {
    expect(roundSizeDown(toE8("0.123456"), 5)).toBe(toE8("0.12345"));
    expect(roundSizeDown(toE8("1.99"), 0)).toBe(toE8("1"));
    expect(roundSizeDown(toE8("0.00000001"), 8)).toBe(1n);
  });

  it("computes notional in micro-USD", () => {
    // 0.5 BTC at 88107 = $44,053.50
    expect(notionalMicro(toE8("88107"), toE8("0.5"))).toBe(44_053_500_000n);
  });
});
