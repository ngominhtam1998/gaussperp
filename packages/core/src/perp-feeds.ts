/**
 * Live Perpetual Futures Market-Data Client (Hyperliquid + Binance Futures)
 * with zero API keys, graceful single-venue fallback, and pure deterministic parsers.
 */
import {
  BINANCE_FUTURES_BASE_URL,
  HYPERLIQUID_INFO_URL,
  type SupportedAsset,
} from "./constants";

export interface VenuePerpQuote {
  venue: "hyperliquid" | "binance";
  asset: SupportedAsset;
  markPrice: number;
  indexPrice: number;
  /** Per-8h equivalent funding rate as decimal (0.0001 = 0.01% per 8h). */
  fundingRate8h: number;
  /** Annualized funding rate as decimal (0.1095 = 10.95% APR). */
  fundingRateApr: number;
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
  source: "hyperliquid+binance" | "hyperliquid" | "binance";
  venues: {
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

const ASSETS: SupportedAsset[] = ["SOL", "BTC", "ETH"];
const BINANCE_SYMBOLS: Record<SupportedAsset, string> = {
  SOL: "SOLUSDT",
  BTC: "BTCUSDT",
  ETH: "ETHUSDT",
};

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

/** Merge Hyperliquid and Binance quotes with graceful fallback when one venue is unavailable. */
export function mergePerpVenueQuotes(
  hl: Partial<Record<SupportedAsset, VenuePerpQuote>>,
  bn: Partial<Record<SupportedAsset, VenuePerpQuote>>,
  nowMs = Date.now(),
): Record<SupportedAsset, PerpMarketSnapshot> {
  const result = {} as Record<SupportedAsset, PerpMarketSnapshot>;
  for (const asset of ASSETS) {
    const h = hl[asset];
    const b = bn[asset];
    if (!h && !b) {
      throw new Error(`No live perp market data available for ${asset} from Hyperliquid or Binance`);
    }
    if (h && b) {
      const markPrice = 0.5 * (h.markPrice + b.markPrice);
      const indexPrice = 0.5 * (h.indexPrice + b.indexPrice);
      const fundingRate8h = 0.5 * (h.fundingRate8h + b.fundingRate8h);
      const fundingRateApr = 0.5 * (h.fundingRateApr + b.fundingRateApr);
      const premiumBps =
        indexPrice > 0 ? ((markPrice - indexPrice) / indexPrice) * 10_000 : 0;
      result[asset] = {
        asset,
        markPrice,
        indexPrice,
        fundingRate8h,
        fundingRateApr,
        openInterestUsd: h.openInterestUsd,
        volume24hUsd: h.volume24hUsd,
        premiumBps,
        source: "hyperliquid+binance",
        venues: { hyperliquid: h, binance: b },
        fetchedAt: nowMs,
      };
    } else {
      const only = (h ?? b)!;
      result[asset] = {
        asset,
        markPrice: only.markPrice,
        indexPrice: only.indexPrice,
        fundingRate8h: only.fundingRate8h,
        fundingRateApr: only.fundingRateApr,
        openInterestUsd: only.openInterestUsd,
        volume24hUsd: only.volume24hUsd,
        premiumBps: only.premiumBps,
        source: only.venue,
        venues: h ? { hyperliquid: h } : { binance: b },
        fetchedAt: nowMs,
      };
    }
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

/**
 * Fetch live SOL/BTC/ETH perpetual snapshots concurrently from Hyperliquid + Binance Futures.
 * Automatically falls back to whichever venue responds if the other fails or times out.
 */
export async function fetchLivePerpFeeds(opts?: {
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}): Promise<Record<SupportedAsset, PerpMarketSnapshot>> {
  const timeoutMs = opts?.timeoutMs ?? 6_000;
  const fetchFn = opts?.fetchFn ?? fetch;

  const [hlSettled, bnSettled] = await Promise.allSettled([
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
  ]);

  const hl = hlSettled.status === "fulfilled" ? hlSettled.value : {};
  const bn = bnSettled.status === "fulfilled" ? bnSettled.value : {};
  return mergePerpVenueQuotes(hl, bn);
}
