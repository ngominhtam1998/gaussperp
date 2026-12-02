/**
 * Real Live 72-Hour Wick-Out Survival Backtester & Terminal Payoff Curve Engine.
 *
 * Uses zero-API-key Binance Futures 1h OHLCV klines (`CORS: *`) to replay real
 * intraday high/low wicks against perpetual liquidation thresholds and hourly
 * funding/borrow drag, comparing unhedged perp cliff-loss vs GaussPerp binary hedges.
 */
import { BINANCE_FUTURES_BASE_URL, type SupportedAsset } from "./constants";
import {
  type BinaryDirection,
  type PerpSide,
  computeLiquidationMetrics,
} from "./perp-hedge";

const BINANCE_SYMBOLS: Record<SupportedAsset, string> = {
  SOL: "SOLUSDT",
  BTC: "BTCUSDT",
  ETH: "ETHUSDT",
};

const HOURS_PER_YEAR = 365 * 24;

export interface OhlcvCandle {
  openTimeMs: number;
  closeTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface TerminalPayoffParams {
  side: PerpSide;
  entryPrice: number;
  notionalUsd: number;
  leverage: number;
  maintenanceMarginRate?: number;
  strikePrice: number;
  marketDirection: BinaryDirection;
  hedgeSide: "yes" | "no";
  hedgeCostUsdc: number;
  payoutTokens: number;
  /** Number of terminal spot grid points (default 41: -25% .. +25%). */
  steps?: number;
  /** Symmetric spot range around entry as fraction (default 0.25 = ±25%). */
  rangePct?: number;
}

export interface TerminalPayoffPoint {
  spot: number;
  pctMove: number;
  isLiquidated: boolean;
  binaryTriggers: boolean;
  unhedgedPnlUsd: number;
  hedgedPnlUsd: number;
}

export interface TerminalPayoffCurve {
  liquidationPrice: number;
  initialMarginUsd: number;
  minSpot: number;
  maxSpot: number;
  minPnlUsd: number;
  maxPnlUsd: number;
  points: TerminalPayoffPoint[];
}

export interface WickOutBacktestParams {
  side: PerpSide;
  notionalUsd: number;
  leverage: number;
  /** Optional entry price; defaults to candles[0].open. */
  entryPrice?: number;
  /** If true and entryPrice is provided, proportionally scales candle OHLC so candle[0].open == entryPrice. */
  anchorToEntry?: boolean;
  maintenanceMarginRate?: number;
  /** Annualized funding or borrow rate as decimal (e.g., 0.12 = 12% APR). */
  fundingRateApr?: number;
  /** If true (e.g., Jupiter Perps borrow fee), both long & short pay positive carry. Default false (CEX funding). */
  fundingIsBorrowCost?: boolean;
  strikePrice: number;
  marketDirection: BinaryDirection;
  hedgeSide: "yes" | "no";
  hedgeCostUsdc: number;
  payoutTokens: number;
}

export interface BacktestEquityPoint {
  index: number;
  openTimeMs: number;
  closeTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  effectiveLiqPrice: number;
  cumulativeCarryUsd: number;
  liquidatedAtCandle: boolean;
  isLiquidated: boolean;
  unhedgedPnlUsd: number;
  hedgedPnlUsd: number;
}

export interface WickOutBacktestResult {
  entryPrice: number;
  liquidationPrice: number;
  strikePrice: number;
  initialMarginUsd: number;
  totalFundingCostUsd: number;
  unhedgedLiquidated: boolean;
  liquidationCandleIndex: number | null;
  liquidationTimeMs: number | null;
  worstWickPrice: number;
  worstWickPct: number;
  terminalClosePrice: number;
  unhedgedFinalPnlUsd: number;
  hedgedFinalPnlUsd: number;
  netHedgeBenefitUsd: number;
  drawdownSavedUsd: number;
  hedgePaidOut: boolean;
  hedgeCostUsdc: number;
  payoutTokens: number;
  points: BacktestEquityPoint[];
}

/** Pure parser for Binance Futures `/fapi/v1/klines` JSON payload. */
export function parseBinanceKlines(payload: unknown): OhlcvCandle[] {
  if (!Array.isArray(payload) || payload.length === 0) {
    throw new Error("Invalid Binance klines payload: expected non-empty array");
  }

  const candles: OhlcvCandle[] = [];
  for (let i = 0; i < payload.length; i++) {
    const row = payload[i];
    if (!Array.isArray(row) || row.length < 7) {
      throw new Error(`Malformed Binance kline at index ${i}`);
    }
    const openTimeMs = Number(row[0]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number(row[5]);
    const closeTimeMs = Number(row[6]);

    if (
      !Number.isFinite(openTimeMs) ||
      openTimeMs <= 0 ||
      !Number.isFinite(closeTimeMs) ||
      !Number.isFinite(open) ||
      open <= 0 ||
      !Number.isFinite(high) ||
      high <= 0 ||
      !Number.isFinite(low) ||
      low <= 0 ||
      !Number.isFinite(close) ||
      close <= 0 ||
      !Number.isFinite(volume) ||
      volume < 0 ||
      high < low
    ) {
      throw new Error(`Invalid OHLCV values in Binance kline at index ${i}`);
    }

    candles.push({ openTimeMs, closeTimeMs, open, high, low, close, volume });
  }
  return candles;
}

/**
 * Fetch real live hourly OHLCV candles from Binance Futures (CORS: *, zero API key).
 */
export async function fetchBinancePerpKlines(
  asset: SupportedAsset,
  limit = 72,
  opts?: { timeoutMs?: number; fetchFn?: typeof fetch },
): Promise<OhlcvCandle[]> {
  const safeLimit = Math.max(2, Math.min(500, Math.floor(limit)));
  const timeoutMs = opts?.timeoutMs ?? 6_000;
  const fetchFn = opts?.fetchFn ?? fetch;
  const symbol = BINANCE_SYMBOLS[asset];
  const url = `${BINANCE_FUTURES_BASE_URL}/fapi/v1/klines?symbol=${symbol}&interval=1h&limit=${safeLimit}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { method: "GET", signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
    const payload = await res.json();
    return parseBinanceKlines(payload);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Deterministic terminal payoff curve across 41 spot prices (-25% .. +25% around entry)
 * comparing unhedged perpetual liquidation cliff vs GaussPerp binary hedge cushion.
 */
export function computeTerminalPayoffCurve(params: TerminalPayoffParams): TerminalPayoffCurve {
  const steps = Math.max(3, Math.floor(params.steps ?? 41));
  const rangePct = Math.max(0.05, Math.min(0.9, params.rangePct ?? 0.25));
  const mmr = params.maintenanceMarginRate ?? 0.005;

  const liq = computeLiquidationMetrics({
    asset: "SOL",
    side: params.side,
    notionalUsd: params.notionalUsd,
    leverage: params.leverage,
    entryPrice: params.entryPrice,
    maintenanceMarginRate: mmr,
    annualVol: 0.7,
  });

  const qty = params.notionalUsd / params.entryPrice;
  const maxLoss = -liq.initialMarginUsd;
  const hedgeCost = Math.max(0, params.hedgeCostUsdc);
  const payout = Math.max(0, params.payoutTokens);

  const points: TerminalPayoffPoint[] = [];
  let minPnlUsd = maxLoss;
  let maxPnlUsd = liq.initialMarginUsd;

  for (let i = 0; i < steps; i++) {
    const frac = steps === 1 ? 0 : i / (steps - 1);
    const pctMove = -rangePct + 2 * rangePct * frac;
    const spot = params.entryPrice * (1 + pctMove);

    const rawPerp =
      params.side === "long"
        ? qty * (spot - params.entryPrice)
        : qty * (params.entryPrice - spot);
    const isLiquidated =
      params.side === "long" ? spot <= liq.liquidationPrice : spot >= liq.liquidationPrice;
    const unhedgedPnlUsd = isLiquidated ? maxLoss : Math.max(maxLoss, rawPerp);

    const yesTriggers =
      params.marketDirection === "above"
        ? spot > params.strikePrice
        : spot < params.strikePrice;
    const binaryTriggers = params.hedgeSide === "yes" ? yesTriggers : !yesTriggers;
    const hedgedPnlUsd = unhedgedPnlUsd - hedgeCost + (binaryTriggers ? payout : 0);

    if (unhedgedPnlUsd < minPnlUsd) minPnlUsd = unhedgedPnlUsd;
    if (hedgedPnlUsd < minPnlUsd) minPnlUsd = hedgedPnlUsd;
    if (unhedgedPnlUsd > maxPnlUsd) maxPnlUsd = unhedgedPnlUsd;
    if (hedgedPnlUsd > maxPnlUsd) maxPnlUsd = hedgedPnlUsd;

    points.push({
      spot,
      pctMove,
      isLiquidated,
      binaryTriggers,
      unhedgedPnlUsd,
      hedgedPnlUsd,
    });
  }

  return {
    liquidationPrice: liq.liquidationPrice,
    initialMarginUsd: liq.initialMarginUsd,
    minSpot: points[0].spot,
    maxSpot: points[points.length - 1].spot,
    minPnlUsd,
    maxPnlUsd,
    points,
  };
}

/**
 * Deterministic 1h OHLCV wick-out replay comparing an unhedged perpetual position
 * against a GaussPerp binary hedge, checking intraday high/low wicks + hourly funding/borrow drag.
 */
export function simulateWickOutBacktest(
  candles: OhlcvCandle[],
  params: WickOutBacktestParams,
): WickOutBacktestResult {
  if (!Array.isArray(candles) || candles.length === 0) {
    throw new Error("simulateWickOutBacktest requires at least one OHLCV candle");
  }

  const scale =
    params.anchorToEntry && params.entryPrice && params.entryPrice > 0
      ? params.entryPrice / candles[0].open
      : 1;
  const entryPrice =
    params.anchorToEntry && params.entryPrice && params.entryPrice > 0
      ? params.entryPrice
      : (params.entryPrice && params.entryPrice > 0 ? params.entryPrice : candles[0].open);

  const mmr = params.maintenanceMarginRate ?? 0.005;
  const liq = computeLiquidationMetrics({
    asset: "SOL",
    side: params.side,
    notionalUsd: params.notionalUsd,
    leverage: params.leverage,
    entryPrice,
    maintenanceMarginRate: mmr,
    annualVol: 0.7,
  });

  const qty = params.notionalUsd / entryPrice;
  const initialMarginUsd = liq.initialMarginUsd;
  const maintenanceMarginUsd = liq.maintenanceMarginUsd;
  const fundingApr = params.fundingRateApr ?? 0;
  const hourlyCarryCostUsd = params.fundingIsBorrowCost
    ? (params.notionalUsd * Math.max(0, fundingApr)) / HOURS_PER_YEAR
    : ((params.side === "long" ? 1 : -1) * params.notionalUsd * fundingApr) / HOURS_PER_YEAR;

  const hedgeCostUsdc = Math.max(0, params.hedgeCostUsdc);
  const payoutTokens = Math.max(0, params.payoutTokens);

  let unhedgedLiquidated = false;
  let liquidationCandleIndex: number | null = null;
  let liquidationTimeMs: number | null = null;
  let worstWickPrice = params.side === "long" ? Number.POSITIVE_INFINITY : 0;

  const points: BacktestEquityPoint[] = [];
  const lastIdx = candles.length - 1;
  let hedgePaidOut = false;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const open = c.open * scale;
    const high = c.high * scale;
    const low = c.low * scale;
    const close = c.close * scale;
    const cumulativeCarryUsd = hourlyCarryCostUsd * (i + 1);

    if (params.side === "long") {
      if (low < worstWickPrice) worstWickPrice = low;
    } else if (high > worstWickPrice) {
      worstWickPrice = high;
    }

    const effectiveLiqPrice =
      params.side === "long"
        ? Math.max(0, liq.liquidationPrice + cumulativeCarryUsd / qty)
        : Math.max(0, liq.liquidationPrice - cumulativeCarryUsd / qty);

    let liquidatedAtCandle = false;
    if (!unhedgedLiquidated) {
      const adverseWick = params.side === "long" ? low : high;
      const wickPnl =
        params.side === "long"
          ? qty * (adverseWick - entryPrice) - cumulativeCarryUsd
          : qty * (entryPrice - adverseWick) - cumulativeCarryUsd;
      if (initialMarginUsd + wickPnl <= maintenanceMarginUsd + 1e-9) {
        unhedgedLiquidated = true;
        liquidatedAtCandle = true;
        liquidationCandleIndex = i;
        liquidationTimeMs = c.openTimeMs;
      }
    }

    const closePerpPnl =
      params.side === "long"
        ? qty * (close - entryPrice) - cumulativeCarryUsd
        : qty * (entryPrice - close) - cumulativeCarryUsd;
    const unhedgedPnlUsd = unhedgedLiquidated
      ? -initialMarginUsd
      : Math.max(-initialMarginUsd, closePerpPnl);

    let binaryBonus = 0;
    if (i === lastIdx) {
      const yesWins =
        params.marketDirection === "above"
          ? close > params.strikePrice
          : close < params.strikePrice;
      hedgePaidOut = params.hedgeSide === "yes" ? yesWins : !yesWins;
      if (hedgePaidOut) binaryBonus = payoutTokens;
    }

    const hedgedPnlUsd = unhedgedPnlUsd - hedgeCostUsdc + binaryBonus;

    points.push({
      index: i,
      openTimeMs: c.openTimeMs,
      closeTimeMs: c.closeTimeMs,
      open,
      high,
      low,
      close,
      effectiveLiqPrice,
      cumulativeCarryUsd,
      liquidatedAtCandle,
      isLiquidated: unhedgedLiquidated,
      unhedgedPnlUsd,
      hedgedPnlUsd,
    });
  }

  const last = points[lastIdx];
  const unhedgedFinalPnlUsd = last.unhedgedPnlUsd;
  const hedgedFinalPnlUsd = last.hedgedPnlUsd;
  const netHedgeBenefitUsd = hedgedFinalPnlUsd - unhedgedFinalPnlUsd;
  const drawdownSavedUsd = Math.max(0, netHedgeBenefitUsd);
  const worstWickPct = ((worstWickPrice - entryPrice) / entryPrice) * 100;

  return {
    entryPrice,
    liquidationPrice: liq.liquidationPrice,
    strikePrice: params.strikePrice,
    initialMarginUsd,
    totalFundingCostUsd: hourlyCarryCostUsd * candles.length,
    unhedgedLiquidated,
    liquidationCandleIndex,
    liquidationTimeMs,
    worstWickPrice,
    worstWickPct,
    terminalClosePrice: last.close,
    unhedgedFinalPnlUsd,
    hedgedFinalPnlUsd,
    netHedgeBenefitUsd,
    drawdownSavedUsd,
    hedgePaidOut,
    hedgeCostUsdc,
    payoutTokens,
    points,
  };
}
