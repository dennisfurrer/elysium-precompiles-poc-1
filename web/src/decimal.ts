// Exact decimal helpers. Amounts are bigints with a fixed number of decimals; strings are
// parsed and printed digit by digit. No floating point is used for any amount.

export const E8 = 100_000_000n;

export type Rounding = "down" | "up";

const DECIMAL_RE = /^(\d*)(?:\.(\d*))?$/;

function pow10(n: number): bigint {
  return 10n ** BigInt(n);
}

/** Splits a non-negative decimal string into integer and fraction digits. Throws on bad input. */
function split(input: string): { int: string; frac: string } {
  const s = input.trim().replace(/,/g, "");
  const m = DECIMAL_RE.exec(s);
  if (!m || s === "" || s === ".") throw new Error(`Not a number: "${input}"`);
  return { int: m[1] || "0", frac: m[2] ?? "" };
}

/**
 * Parses a non-negative decimal string into an integer with `decimals` decimals.
 * Digits beyond `decimals` are rounded in the given direction ("down" truncates, "up" rounds
 * away from zero when any dropped digit is non-zero).
 */
export function parseDecimal(input: string, decimals: number, rounding: Rounding = "down"): bigint {
  const { int, frac } = split(input);
  const kept = frac.slice(0, decimals).padEnd(decimals, "0");
  const dropped = frac.slice(decimals);
  let v = BigInt(int) * pow10(decimals) + BigInt(kept === "" ? "0" : kept);
  if (rounding === "up" && /[1-9]/.test(dropped)) v += 1n;
  return v;
}

/** Like parseDecimal but refuses input with more than `decimals` decimals. */
export function parseDecimalExact(input: string, decimals: number): bigint {
  const { frac } = split(input);
  if (frac.length > decimals && /[1-9]/.test(frac.slice(decimals))) {
    throw new Error(`At most ${decimals} decimals: "${input}"`);
  }
  return parseDecimal(input, decimals, "down");
}

/** Prints an integer with `decimals` decimals as a plain decimal string, trailing zeros removed. */
export function formatDecimal(v: bigint, decimals: number, opts: { group?: boolean; minDecimals?: number } = {}): string {
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const base = pow10(decimals);
  const int = (abs / base).toString();
  let frac = decimals > 0 ? (abs % base).toString().padStart(decimals, "0") : "";
  frac = frac.replace(/0+$/, "");
  const min = opts.minDecimals ?? 0;
  if (frac.length < min) frac = frac.padEnd(min, "0");
  const intOut = opts.group ? groupThousands(int) : int;
  return (neg ? "-" : "") + intOut + (frac ? "." + frac : "");
}

export function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Decimal string to a 1e8 integer (CoreWriter prices and sizes). */
export function toE8(input: string, rounding: Rounding = "down"): bigint {
  return parseDecimal(input, 8, rounding);
}

/** 1e8 integer to a decimal string. */
export function fromE8(v: bigint, group = false): string {
  return formatDecimal(v, 8, { group });
}

/** Micro-USD (1 USD = 1,000,000) to "$1,234.56", rounded half away from zero to cents. */
export function formatUsd(micro: bigint): string {
  const neg = micro < 0n;
  const abs = neg ? -micro : micro;
  const cents = (abs + 5_000n) / 10_000n;
  const int = groupThousands((cents / 100n).toString());
  const frac = (cents % 100n).toString().padStart(2, "0");
  return `${neg && cents !== 0n ? "-" : ""}$${int}.${frac}`;
}

/** Basis points to a percent string: 1000 -> "10%", 25 -> "0.25%". */
export function formatBps(bps: bigint | number): string {
  return formatDecimal(BigInt(bps), 2) + "%";
}

/** Integer with thousands separators: 2431 -> "2,431". */
export function formatInt(v: bigint | number): string {
  const b = BigInt(v);
  return (b < 0n ? "-" : "") + groupThousands((b < 0n ? -b : b).toString());
}

function divRound(n: bigint, d: bigint, rounding: Rounding): bigint {
  const q = n / d;
  return rounding === "up" && q * d !== n ? q + 1n : q;
}

function roundToStep(v: bigint, step: bigint, rounding: Rounding): bigint {
  return divRound(v, step, rounding) * step;
}

/**
 * Rounds a 1e8 perp price to what HyperCore accepts: at most 5 significant figures and at most
 * (6 - szDecimals) decimals. Integer prices are always accepted, whatever their number of
 * significant figures. `rounding` picks the direction: "up" for buys and "down" for sells, so a
 * slippage bound never gets tighter than asked.
 */
export function roundPerpPx(pxE8: bigint, szDecimals: number, rounding: Rounding): bigint {
  if (pxE8 <= 0n) throw new Error("Price must be positive");
  const maxDecimals = Math.max(0, 6 - szDecimals);
  const decStep = pow10(8 - maxDecimals);
  const digits = pxE8.toString().length;
  let sigStep = pow10(Math.max(0, digits - 5));
  if (sigStep > E8) sigStep = E8; // integer prices are always allowed
  const step = sigStep > decStep ? sigStep : decStep;
  const out = roundToStep(pxE8, step, rounding);
  if (out <= 0n) throw new Error("Price rounds to zero");
  return out;
}

/** Rounds a 1e8 size down to `szDecimals` decimals. */
export function roundSizeDown(szE8: bigint, szDecimals: number): bigint {
  const step = pow10(8 - Math.min(8, Math.max(0, szDecimals)));
  return (szE8 / step) * step;
}

/**
 * Slippage bound for a market order: mid * (1 +/- slippage), rounded to a valid HyperCore price
 * in the direction that keeps the bound at least as wide as asked (up for buys, down for sells).
 * `slippagePct` is a percent string, e.g. "1" for 1%.
 */
export function marketLimitPx(midE8: bigint, slippagePct: string, isBuy: boolean, szDecimals: number): bigint {
  const slip = parseDecimalExact(slippagePct, 6); // percent with 6 decimals
  const hundred = 100n * 1_000_000n;
  if (!isBuy && slip >= hundred) throw new Error("Slippage must be under 100% for a sell");
  const factor = isBuy ? hundred + slip : hundred - slip;
  const rounding: Rounding = isBuy ? "up" : "down";
  const raw = divRound(midE8 * factor, hundred, rounding);
  return roundPerpPx(raw, szDecimals, rounding);
}

/** Notional in micro-USD of a 1e8 price and size: px * sz / 1e10. */
export function notionalMicro(pxE8: bigint, szE8: bigint): bigint {
  return (pxE8 * szE8) / 10_000_000_000n;
}
