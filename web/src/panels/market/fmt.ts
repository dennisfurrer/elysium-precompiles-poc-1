// Display helpers shared by the markets, chart, book and ticket panels. Order paths use exact
// decimal strings and bigints; the Number conversions here are for display and pixels only.

import { formatDecimal, parseDecimal } from "../../decimal";
import type { Desk } from "../../chain";

/** "Hyperliquid testnet" or "Hyperliquid mainnet" for a desk's price source. */
export function networkLabel(desk: Desk): string {
  return desk.hl === "testnet" ? "Hyperliquid testnet" : "Hyperliquid mainnet";
}

/**
 * Number of decimals HyperCore prices of this asset use near `px`: at most 5 significant figures
 * and at most (6 - szDecimals) decimals.
 */
export function pxDecimals(px: string | undefined, szDecimals: number): number {
  const maxDec = Math.max(0, 6 - szDecimals);
  if (!px) return Math.min(2, maxDec);
  const [int = "0", frac = ""] = px.split(".");
  const intDigits = int.replace(/^0+/, "").length;
  if (intDigits > 0) return Math.max(0, Math.min(maxDec, 5 - intDigits));
  const zeros = /^0*/.exec(frac)?.[0].length ?? 0;
  return Math.min(maxDec, zeros + 5);
}

/** A decimal string printed with exactly `dec` decimals (extra digits dropped), grouped. */
export function fmtFixed(s: string, dec: number, group = true): string {
  try {
    return formatDecimal(parseDecimal(s, dec, "down"), dec, { group, minDecimals: dec });
  } catch {
    return s;
  }
}

/** A decimal string printed with at least `minDec` decimals and no digits dropped, grouped. */
export function fmtPx(s: string, minDec: number): string {
  try {
    return formatDecimal(parseDecimal(s, 8, "down"), 8, { group: true, minDecimals: minDec });
  } catch {
    return s;
  }
}

/** A number printed with `dec` decimals and thousands separators (display only). */
export function fmtNum(v: number, dec: number): string {
  if (!Number.isFinite(v)) return "-";
  return v.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

/** "$3.21B", "$412.5M", "$9.8K" from a USD decimal string (display only). */
export function compactUsd(s: string | undefined): string {
  const v = Number(s);
  if (!s || !Number.isFinite(v)) return "-";
  const abs = Math.abs(v);
  if (abs >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  return `$${v.toFixed(0)}`;
}

/** Signed percent with two decimals, "+1.23%" (display only). */
export function signedPct(v: number, dec = 2): string {
  if (!Number.isFinite(v)) return "-";
  return `${v > 0 ? "+" : ""}${v.toFixed(dec)}%`;
}
