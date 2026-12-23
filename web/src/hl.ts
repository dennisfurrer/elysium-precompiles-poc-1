// Hyperliquid info API, per network: perp metadata, mids, L2 book, candles, and a HyperCore
// account's positions, open orders and fills. Read only; nothing here signs.

import type { HlNetwork } from "./chain";

const INFO_URL: Record<HlNetwork, string> = {
  mainnet: "https://api.hyperliquid.xyz/info",
  testnet: "https://api.hyperliquid-testnet.xyz/info",
};

export const HL_APP_URL: Record<HlNetwork, string> = {
  mainnet: "https://app.hyperliquid.xyz",
  testnet: "https://app.hyperliquid-testnet.xyz",
};

export type PerpAsset = {
  id: number; // index in meta.universe = HyperCore perp asset id
  name: string;
  szDecimals: number;
  maxLeverage: number;
  isDelisted: boolean;
};

export async function info<T>(network: HlNetwork, body: unknown): Promise<T> {
  const res = await fetch(INFO_URL[network], {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Hyperliquid info ${res.status}`);
  return (await res.json()) as T;
}

type MetaResponse = {
  universe: { name: string; szDecimals: number; maxLeverage: number; isDelisted?: boolean }[];
};

const metaCache = new Map<HlNetwork, Promise<PerpAsset[]>>();

export function loadMeta(network: HlNetwork): Promise<PerpAsset[]> {
  let p = metaCache.get(network);
  if (!p) {
    p = info<MetaResponse>(network, { type: "meta" })
      .then((m) =>
        m.universe.map((u, i) => ({
          id: i,
          name: u.name,
          szDecimals: u.szDecimals,
          maxLeverage: u.maxLeverage,
          isDelisted: u.isDelisted === true,
        })),
      )
      .catch((e: unknown) => {
        metaCache.delete(network);
        throw e;
      });
    metaCache.set(network, p);
  }
  return p;
}

/** Mid prices keyed by coin name, as decimal strings. */
export function loadMids(network: HlNetwork): Promise<Record<string, string>> {
  return info<Record<string, string>>(network, { type: "allMids" });
}

/** One side's level: price and size as decimal strings, n orders. */
export type BookLevel = { px: string; sz: string; n: number };
export type Book = { coin: string; time: number; bids: BookLevel[]; asks: BookLevel[] };

export async function loadBook(network: HlNetwork, coin: string): Promise<Book> {
  const r = await info<{ coin: string; time: number; levels: [BookLevel[], BookLevel[]] }>(network, { type: "l2Book", coin });
  return { coin: r.coin, time: r.time, bids: r.levels[0], asks: r.levels[1] };
}

/** A candle: open time and close time in ms, OHLC and volume as decimal strings. */
export type Candle = { t: number; T: number; o: string; h: string; l: string; c: string; v: string; n: number };
export type Interval = "1m" | "5m" | "15m" | "1h" | "4h" | "1d";

export function loadCandles(network: HlNetwork, coin: string, interval: Interval, startTime: number, endTime: number): Promise<Candle[]> {
  return info<Candle[]>(network, { type: "candleSnapshot", req: { coin, interval, startTime, endTime } });
}

/** 24 h context per asset: previous day price, funding, open interest, volume. */
export type AssetCtx = { prevDayPx: string; markPx: string; midPx: string | null; funding: string; openInterest: string; dayNtlVlm: string; oraclePx: string };

export async function loadAssetCtxs(network: HlNetwork): Promise<AssetCtx[]> {
  const r = await info<[unknown, AssetCtx[]]>(network, { type: "metaAndAssetCtxs" });
  return r[1];
}

export type HlPosition = {
  coin: string;
  szi: string;
  entryPx: string;
  positionValue: string;
  unrealizedPnl: string;
  liquidationPx: string | null;
  leverage: { type: string; value: number };
  marginUsed: string;
};
export type ClearinghouseState = {
  marginSummary: { accountValue: string; totalNtlPos: string; totalMarginUsed: string };
  withdrawable: string;
  assetPositions: { position: HlPosition }[];
  time: number;
};

export function loadClearinghouse(network: HlNetwork, user: string): Promise<ClearinghouseState> {
  return info<ClearinghouseState>(network, { type: "clearinghouseState", user });
}

export type HlOpenOrder = { coin: string; side: "B" | "A"; limitPx: string; sz: string; oid: number; timestamp: number; origSz: string };

export function loadOpenOrders(network: HlNetwork, user: string): Promise<HlOpenOrder[]> {
  return info<HlOpenOrder[]>(network, { type: "openOrders", user });
}

export type HlFill = { coin: string; px: string; sz: string; side: "B" | "A"; time: number; dir: string; closedPnl: string; fee: string; oid: number; hash: string };

export function loadUserFills(network: HlNetwork, user: string): Promise<HlFill[]> {
  return info<HlFill[]>(network, { type: "userFills", user });
}
