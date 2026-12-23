// Names and short forms for values shown on the page.

export const STATUS_NAMES = ["Pending", "Active", "Closing", "Closed"] as const;
export const KIND_NAMES = ["None", "Order", "Cancel", "Close all"] as const;
export const RESULT_NAMES = ["pending", "resting", "filled", "rejected", "cancelled", "done"] as const;
export const TIF_NAMES: Record<number, string> = { 1: "Alo", 2: "Gtc", 3: "Ioc", 4: "FrontendMarket" };
export const CLOSE_REASONS: Record<number, string> = {
  1: "drawdown floor",
  2: "daily loss floor",
  3: "halted by the firm",
};

export function statusName(s: number): string {
  return STATUS_NAMES[s] ?? String(s);
}

export function resultName(r: number): string {
  return RESULT_NAMES[r] ?? String(r);
}

/** EL1Read state word: 0 Fresh, 1 Lagging, 3 Stale; any other number is shown as is. */
export function el1StateName(state: bigint | number): string {
  const n = BigInt(state);
  if (n === 0n) return "Fresh";
  if (n === 1n) return "Lagging";
  if (n === 3n) return "Stale";
  return n.toString();
}

export function shortAddr(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}...${a.slice(-4)}` : a;
}
