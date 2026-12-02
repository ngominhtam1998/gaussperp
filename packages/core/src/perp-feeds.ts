/**
 * Live Perpetual Futures Market-Data Client (Jupiter Perps Solana + Hyperliquid + Binance Futures)
 * with zero API keys, graceful single/multi-venue fallback, and pure deterministic parsers.
 */
import {
  BINANCE_FUTURES_BASE_URL,
  HYPERLIQUID_INFO_URL,
  JUPITER_PERPS_BASE_URL,
  JUPITER_PERPS_MINTS,
  type SupportedAsset,
} from "./constants";

export type PerpVenue = "jupiter" | "hyperliquid" | "binance";

export type PerpFeedSource =
  | "jupiter+hyperliquid+binance"
  | "jupiter+hyperliquid"
  | "jupiter+binance"
  | "hyperliquid+binance"
  | "jupiter"
  | "hyperliquid"
  | "binance";

export interface VenuePerpQuote {
  venue: PerpVenue;
  asset: SupportedAsset;
  markPrice: number;
  indexPrice: number;
  /** Per-8h equivalent funding / borrow rate as decimal (0.0001 = 0.01% per 8h). */
  fundingRate8h: number;
  /** Annualized funding / long borrow rate as decimal (0.1095 = 10.95% APR). */
  fundingRateApr: number;
  /** Short-side annualized borrow rate as decimal (Jupiter Perps). */
  shortBorrowApr?: number | null;
  /** Long pool utilization percentage 0..100 (Jupiter Perps). */
  longUtilizationPct?: number | null;
  /** Short pool utilization percentage 0..100 (Jupiter Perps). */
  shortUtilizationPct?: number | null;
  /** Position open fee in bps (e.g., 6 bps = 0.06% on Jupiter Perps). */
  openFeeBps?: number | null;
  /** 24h high price in USD (Jupiter Perps). */
  high24h?: number | null;
  /** 24h low price in USD (Jupiter Perps). */
  low24h?: number | null;
  /** Long available liquidity in USD (Jupiter Perps). */
  longAvailableLiquidityUsd?: number | null;
  /** Short available liquidity in USD (Jupiter Perps). */
  shortAvailableLiquidityUsd?: number | null;
  openInterestUsd: number | null;
  volume24hUsd: number | null;
  premiumBps: number;
}

export interface PerpMarketSnapshot {
  asset: SupportedAsset;
  markPrice: number;
  indexPrice: number;
  fundingRate8h: number;
  fundingRateApr: number;
  openInterestUsd: number | null;
  volume24hUsd: number | null;
  premiumBps: number;
  source: PerpFeedSource;
  venues: {
    jupiter?: VenuePerpQuote;
    hyperliquid?: VenuePerpQuote;
    binance?: VenuePerpQuote;
  };
  fetchedAt: number;
}

interface HyperliquidMetaAsset {
  name: string;
}

interface HyperliquidAssetCtx {
  funding: string;
  openInterest: string;
  dayNtlVlm?: string;
  premium?: string;
  oraclePx: string;
  markPx: string;
}

interface BinancePremiumIndex {
  symbol: string;
  markPrice: string;
  indexPrice: string;
  lastFundingRate: string;
}

interface JupiterMarketStats {
  price?: string | number;
  priceChange24H?: string | number;
  priceHigh24H?: string | number;
  priceLow24H?: string | number;
  volume?: string | number;
}

interface JupiterPoolInfo {
  longAvailableLiquidity?: string | number;
  longBorrowRatePercent?: string | number;
  longUtilizationPercent?: string | number;
  shortAvailableLiquidity?: string | number;
  shortBorrowRatePercent?: string | number;
  shortUtilizationPercent?: string | number;
  openFeePercent?: string | number;
}

const ASSETS: SupportedAsset[] = ["SOL", "BTC", "ETH"];
const BINANCE_SYMBOLS: Record<SupportedAsset, string> = {
  SOL: "SOLUSDT",
  BTC: "BTCUSDT",
  ETH: "ETHUSDT",
};

function finiteOrNull(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Pure parser for Solana-native Jupiter Perps `/v1/market-stats` + `/v1/pool-info` responses.
 * Note: Jupiter Perps `longBorrowRatePercent` / `shortBorrowRatePercent` are hourly percentages
 * (e.g., `"0.0015"` = `0.0015% / hr` = `0.000015` decimal/hr -> `13.14% APR`).
 */
export function parseJupiterPerpsQuote(
  asset: SupportedAsset,
  marketStatsPayload: unknown,
  poolInfoPayload?: unknown,
): VenuePerpQuote {
  if (!marketStatsPayload || typeof marketStatsPayload !== "object") {
    throw new Error(`Invalid Jupiter Perps market-stats payload for ${asset}`);
  }
  const stats = marketStatsPayload as JupiterMarketStats;
  const markPrice = Number(stats.price);
  if (!Number.isFinite(markPrice) || markPrice <= 0) {
    throw new Error(`Invalid Jupiter Perps price for ${asset}`);
  }

  const pool =
    poolInfoPayload && typeof poolInfoPayload === "object"
      ? (poolInfoPayload as JupiterPoolInfo)
      : {};

  const longBorrowPctHr = finiteOrNull(pool.longBorrowRatePercent);
  const shortBorrowPctHr = finiteOrNull(pool.shortBorrowRatePercent);
  const hourlyLongRate = longBorrowPctHr !== null ? longBorrowPctHr / 100 : 0;
  const hourlyShortRate = shortBorrowPctHr !== null ? shortBorrowPctHr / 100 : null;

  const fundingRate8h = hourlyLongRate * 8;
  const fundingRateApr = hourlyLongRate * 24 * 365;
  const shortBorrowApr = hourlyShortRate !== null ? hourlyShortRate * 24 * 365 : null;

  const openFeePct = finiteOrNull(pool.openFeePercent);

  return {
    venue: "jupiter",
    asset,
    markPrice,
    indexPrice: markPrice,
    fundingRate8h,
    fundingRateApr,
    shortBorrowApr,
    longUtilizationPct: finiteOrNull(pool.longUtilizationPercent),
    shortUtilizationPct: finiteOrNull(pool.shortUtilizationPercent),
    openFeeBps: openFeePct !== null ? openFeePct * 100 : null,
    high24h: finiteOrNull(stats.priceHigh24H),
    low24h: finiteOrNull(stats.priceLow24H),
    longAvailableLiquidityUsd: finiteOrNull(pool.longAvailableLiquidity),
    shortAvailableLiquidityUsd: finiteOrNull(pool.shortAvailableLiquidity),
    openInterestUsd: null,
    volume24hUsd: finiteOrNull(stats.volume),
    premiumBps: 0,
  };
}

/** Pure parser for Hyperliquid `metaAndAssetCtxs` JSON response. */
export function parseHyperliquidMetaAndCtxs(
  payload: unknown,
): Partial<Record<SupportedAsset, VenuePerpQuote>> {
  if (!Array.isArray(payload) || payload.length < 2) {
    throw new Error("Invalid Hyperliquid metaAndAssetCtxs payload");
  }
  const meta = payload[0] as { universe?: HyperliquidMetaAsset[] };
  const ctxs = payload[1] as HyperliquidAssetCtx[];
  if (!Array.isArray(meta?.universe) || !Array.isArray(ctxs)) {
    throw new Error("Malformed Hyperliquid universe/ctxs");
  }

  const out: Partial<Record<SupportedAsset, VenuePerpQuote>> = {};
  for (const asset of ASSETS) {
    const idx = meta.universe.findIndex((u) => u.name === asset);
    if (idx < 0 || !ctxs[idx]) continue;
    const c = ctxs[idx];
    const markPrice = Number(c.markPx);
    const indexPrice = Number(c.oraclePx);
    // Hyperliquid funding is hourly -> multiply by 8 for 8h equivalent, * 24 * 365 for APR
    const hourlyFunding = Number(c.funding);
    const fundingRate8h = hourlyFunding * 8;
    const fundingRateApr = hourlyFunding * 24 * 365;
    const oiContracts = Number(c.openInterest);
    const openInterestUsd = Number.isFinite(oiContracts * markPrice)
      ? oiContracts * markPrice
      : null;
    const volume24hUsd = c.dayNtlVlm !== undefined ? Number(c.dayNtlVlm) : null;
    const premiumBps =
      indexPrice > 0 ? ((markPrice - indexPrice) / indexPrice) * 10_000 : 0;

    if (Number.isFinite(markPrice) && markPrice > 0) {
      out[asset] = {
        venue: "hyperliquid",
        asset,
        markPrice,
        indexPrice: Number.isFinite(indexPrice) && indexPrice > 0 ? indexPrice : markPrice,
        fundingRate8h,
        fundingRateApr,
        openInterestUsd,
        volume24hUsd: volume24hUsd !== null && Number.isFinite(volume24hUsd) ? volume24hUsd : null,
        premiumBps,
      };
    }
  }
  return out;
}

/** Pure parser for Binance Futures `/fapi/v1/premiumIndex` item or array. */
export function parseBinancePremiumIndex(
  payload: unknown,
): Partial<Record<SupportedAsset, VenuePerpQuote>> {
  const items: BinancePremiumIndex[] = Array.isArray(payload)
    ? (payload as BinancePremiumIndex[])
    : payload && typeof payload === "object"
      ? [payload as BinancePremiumIndex]
      : [];

  const out: Partial<Record<SupportedAsset, VenuePerpQuote>> = {};
  for (const asset of ASSETS) {
    const sym = BINANCE_SYMBOLS[asset];
    const row = items.find((r) => r.symbol === sym);
    if (!row) continue;
    const markPrice = Number(row.markPrice);
    const indexPrice = Number(row.indexPrice);
    const fundingRate8h = Number(row.lastFundingRate);
    const fundingRateApr = fundingRate8h * 3 * 365;
    const premiumBps =
      indexPrice > 0 ? ((markPrice - indexPrice) / indexPrice) * 10_000 : 0;

    if (Number.isFinite(markPrice) && markPrice > 0) {
      out[asset] = {
        venue: "binance",
        asset,
        markPrice,
        indexPrice: Number.isFinite(indexPrice) && indexPrice > 0 ? indexPrice : markPrice,
        fundingRate8h,
        fundingRateApr,
        openInterestUsd: null,
        volume24hUsd: null,
        premiumBps,
      };
    }
  }
  return out;
}

/**
 * Merge Hyperliquid, Binance, and optional Solana-native Jupiter Perps quotes
 * with graceful fallback whenever one or more venues are unavailable.
 *
 * Backwards-compatible overloads:
 *   mergePerpVenueQuotes(hl, bn, nowMs)
 *   mergePerpVenueQuotes(hl, bn, jup, nowMs)
 */
export function mergePerpVenueQuotes(
  hl: Partial<Record<SupportedAsset, VenuePerpQuote>>,
  bn: Partial<Record<SupportedAsset, VenuePerpQuote>>,
  jupOrNowMs?: Partial<Record<SupportedAsset, VenuePerpQuote>> | number,
  nowMsArg?: number,
): Record<SupportedAsset, PerpMarketSnapshot> {
  const jup: Partial<Record<SupportedAsset, VenuePerpQuote>> =
    typeof jupOrNowMs === "object" && jupOrNowMs !== null ? jupOrNowMs : {};
  const nowMs =
    typeof jupOrNowMs === "number" ? jupOrNowMs : (nowMsArg ?? Date.now());

  const result = {} as Record<SupportedAsset, PerpMarketSnapshot>;
  for (const asset of ASSETS) {
    const j = jup[asset];
    const h = hl[asset];
    const b = bn[asset];
    const available: VenuePerpQuote[] = [];
    if (j) available.push(j);
    if (h) available.push(h);
    if (b) available.push(b);

    if (available.length === 0) {
      throw new Error(
        `No live perp market data available for ${asset} from Jupiter Perps, Hyperliquid, or Binance`,
      );
    }

    const n = available.length;
    const markPrice = available.reduce((s, q) => s + q.markPrice, 0) / n;
    const indexPrice = available.reduce((s, q) => s + q.indexPrice, 0) / n;
    const fundingRate8h = available.reduce((s, q) => s + q.fundingRate8h, 0) / n;
    const fundingRateApr = available.reduce((s, q) => s + q.fundingRateApr, 0) / n;
    const premiumBps =
      indexPrice > 0 ? ((markPrice - indexPrice) / indexPrice) * 10_000 : 0;

    const volumes = available
      .map((q) => q.volume24hUsd)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    const volume24hUsd = volumes.length > 0 ? volumes.reduce((s, v) => s + v, 0) : null;

    const source = available.map((q) => q.venue).join("+") as PerpFeedSource;
    const venues: PerpMarketSnapshot["venues"] = {};
    if (j) venues.jupiter = j;
    if (h) venues.hyperliquid = h;
    if (b) venues.binance = b;

    result[asset] = {
      asset,
      markPrice,
      indexPrice,
      fundingRate8h,
      fundingRateApr,
      openInterestUsd: h?.openInterestUsd ?? null,
      volume24hUsd,
      premiumBps,
      source,
      venues,
      fetchedAt: nowMs,
    };
  }
  return result;
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchFn: typeof fetch,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { ...init, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJupiterPerpsAll(
  timeoutMs: number,
  fetchFn: typeof fetch,
): Promise<Partial<Record<SupportedAsset, VenuePerpQuote>>> {
  const settled = await Promise.allSettled(
    ASSETS.map(async (asset) => {
      const mint = JUPITER_PERPS_MINTS[asset];
      const [stats, pool] = await Promise.all([
        fetchJsonWithTimeout(
          `${JUPITER_PERPS_BASE_URL}/v1/market-stats?mint=${mint}`,
          { method: "GET" },
          timeoutMs,
          fetchFn,
        ),
        fetchJsonWithTimeout(
          `${JUPITER_PERPS_BASE_URL}/v1/pool-info?mint=${mint}`,
          { method: "GET" },
          timeoutMs,
          fetchFn,
        ).catch(() => null),
      ]);
      return parseJupiterPerpsQuote(asset, stats, pool);
    }),
  );

  const out: Partial<Record<SupportedAsset, VenuePerpQuote>> = {};
  for (let i = 0; i < ASSETS.length; i++) {
    const r = settled[i];
    if (r.status === "fulfilled") {
      out[ASSETS[i]] = r.value;
    }
  }
  return out;
}

/**
 * Fetch live SOL/BTC/ETH perpetual snapshots concurrently from:
 *   - Jupiter Perps (Solana-native borrow APR, pool utilization, 24h volume)
 *   - Hyperliquid (mark, index, funding APR, OI, 24h volume)
 *   - Binance Futures (mark, index, 8h funding)
 * Automatically falls back to whichever venues respond if any fail or time out.
 */
export async function fetchLivePerpFeeds(opts?: {
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}): Promise<Record<SupportedAsset, PerpMarketSnapshot>> {
  const timeoutMs = opts?.timeoutMs ?? 6_000;
  const fetchFn = opts?.fetchFn ?? fetch;

  const [hlSettled, bnSettled, jupSettled] = await Promise.allSettled([
    fetchJsonWithTimeout(
      HYPERLIQUID_INFO_URL,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "metaAndAssetCtxs" }),
      },
      timeoutMs,
      fetchFn,
    ).then(parseHyperliquidMetaAndCtxs),
    fetchJsonWithTimeout(
      `${BINANCE_FUTURES_BASE_URL}/fapi/v1/premiumIndex`,
      { method: "GET" },
      timeoutMs,
      fetchFn,
    ).then(parseBinancePremiumIndex),
    fetchJupiterPerpsAll(timeoutMs, fetchFn),
  ]);

  const hl = hlSettled.status === "fulfilled" ? hlSettled.value : {};
  const bn = bnSettled.status === "fulfilled" ? bnSettled.value : {};
  const jup = jupSettled.status === "fulfilled" ? jupSettled.value : {};
  return mergePerpVenueQuotes(hl, bn, jup);
}
