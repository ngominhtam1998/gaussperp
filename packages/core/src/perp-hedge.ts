/**
 * Liquidation-Free Event Perps & Perpetual Risk-Hedge Quantitative Engine.
 *
 * Unifies perpetual futures risk metrics (liquidation price, maintenance margin,
 * funding carry, barrier-touch probability) with live Paradigm dynamic pm-AMM
 * pricing, effective liquidation-free leverage, skew edge, and fee-aware optimal
 * hedge sizing.
 */
import { PM_AMM_FEE_BPS, type SupportedAsset, USDC_SCALE } from "./constants";
import { capitalPhi } from "./gaussian-math";
import { type MarketState, quoteSwapFromState, type SwapDirection } from "./pm-amm-helpers";

const SECONDS_PER_YEAR = 365.25 * 86_400;

export type PerpSide = "long" | "short";
export type BinaryDirection = "above" | "below";

export interface PerpPositionInput {
  asset: SupportedAsset;
  side: PerpSide;
  /** Position notional size in USD (e.g. 10_000). */
  notionalUsd: number;
  /** Account leverage (e.g. 10 for 10x). */
  leverage: number;
  /** Entry price in USD (also used as spotPrice if spotPrice is omitted). */
  entryPrice: number;
  /** Current spot/mark price in USD (defaults to entryPrice). */
  spotPrice?: number;
  /** Maintenance margin rate as decimal (default 0.005 = 0.5%). */
  maintenanceMarginRate?: number;
  /** Annualized perp funding / drift rate as decimal (e.g. 0.10 = 10% APR, default 0). */
  fundingRateApr?: number;
  /** Implied / realized annualized volatility as decimal (e.g. 0.75 = 75% vol). */
  annualVol: number;
}

export interface HedgeMarketInput {
  /** Binary event strike price K in USD. */
  strikePrice: number;
  /** Seconds remaining until binary market expiry T. */
  horizonSecs: number;
  /** Whether the binary market's YES outcome pays when S_T > strikePrice ("above") or S_T < strikePrice ("below"). */
  marketDirection: BinaryDirection;
  /** Live pm-AMM YES implied probability in (0, 1). */
  ammYesPrice: number;
  /** Optional full accrued MarketState to compute exact curve-impacted hedge notional. */
  marketState?: MarketState;
  /** Custom target payout to protect in USD (defaults to initialMarginUsd = notional / leverage). */
  targetProtectionUsd?: number;
}

export interface PerpLiquidationMetrics {
  liquidationPrice: number;
  initialMarginUsd: number;
  maintenanceMarginUsd: number;
  /** Loss incurred if position hits liquidation price (excluding extra exchange penalty). */
  lossAtLiquidationUsd: number;
  /** Unsigned percentage distance from current spot to liquidation price (0.095 = 9.5%). */
  distanceToLiqPct: number;
  /** True if current spot has already breached liquidation price. */
  isLiquidated: boolean;
}

export interface PerpHedgeAnalysis {
  liquidation: PerpLiquidationMetrics;
  /** Protective swap direction on the pm-AMM ("usdcToYes" or "usdcToNo"). */
  hedgeSwapDirection: Extract<SwapDirection, "usdcToYes" | "usdcToNo">;
  /** Protective token side ("yes" or "no"). */
  hedgeSide: "yes" | "no";
  /** Black-Scholes / Gaussian risk-neutral probability of YES settling in-the-money. */
  fairYesProb: number;
  /** Fair probability of the chosen protective hedge side winning. */
  fairHedgeProb: number;
  /** Live pm-AMM price of the chosen protective hedge side. */
  ammHedgePrice: number;
  /** Probability of touching liquidation price at ANY time before horizonSecs (GBM reflection principle). */
  intradayLiqTouchProb: number;
  /** Liquidation-free effective leverage on the hedge leg: M_eff = 1 / P_amm_side. */
  effectiveLeverage: number;
  /** Signed mispricing edge on the hedge leg in bps: (fairHedgeProb - ammHedgePrice) * 10_000. */
  skewEdgeBps: number;
  /** Signed mispricing edge on YES leg in bps: (fairYesProb - ammYesPrice) * 10_000. */
  yesSkewEdgeBps: number;
  /** Expected value per $1 spent on the hedge leg (net of 2% swap fee & slippage). */
  expectedRoiPct: number;
  /** Recommended mUSDC input to generate gross payout >= targetProtectionUsd (fee + curve aware). */
  optimalHedgeUsdc: number;
  /** Recommended mUSDC input to generate NET profit >= targetProtectionUsd (covers premium too), or null if unattainable. */
  netFullCoverHedgeUsdc: number | null;
  /** Estimated winning outcome tokens received for `optimalHedgeUsdc` (human tokens = mUSDC payout if won). */
  expectedHedgePayoutUsd: number;
  /** Swap fee paid on `optimalHedgeUsdc` in mUSDC. */
  estimatedFeeUsdc: number;
  /** Post-hedge YES price if MarketState was supplied (else ammYesPrice). */
  postHedgeYesPrice: number;
  /** Deterministic SPL Memo tag for atomic on-chain hedge proof. */
  memoPayload: string;
}

/**
 * Exact perpetual futures liquidation price & margin breakdown.
 * - Long:  P_liq = P_entry * max(0, 1 - 1/L + mmr)
 * - Short: P_liq = P_entry * (1 + 1/L - mmr)
 */
export function computeLiquidationMetrics(pos: PerpPositionInput): PerpLiquidationMetrics {
  if (pos.notionalUsd <= 0) throw new RangeError("notionalUsd must be positive");
  if (pos.leverage < 1) throw new RangeError("leverage must be >= 1");
  if (pos.entryPrice <= 0) throw new RangeError("entryPrice must be positive");

  const mmr = pos.maintenanceMarginRate ?? 0.005;
  if (mmr < 0 || mmr >= 1 / pos.leverage) {
    throw new RangeError(
      `maintenanceMarginRate (${mmr}) must be in [0, 1/leverage = ${(1 / pos.leverage).toFixed(4)})`,
    );
  }

  const spot = pos.spotPrice ?? pos.entryPrice;
  const invLev = 1 / pos.leverage;
  const liquidationPrice =
    pos.side === "long"
      ? pos.entryPrice * Math.max(0, 1 - invLev + mmr)
      : pos.entryPrice * (1 + invLev - mmr);

  const initialMarginUsd = pos.notionalUsd * invLev;
  const maintenanceMarginUsd = pos.notionalUsd * mmr;
  const lossAtLiquidationUsd = initialMarginUsd - maintenanceMarginUsd;

  const isLiquidated =
    pos.side === "long" ? spot <= liquidationPrice : spot >= liquidationPrice;
  const distanceToLiqPct = isLiquidated
    ? 0
    : Math.abs(spot - liquidationPrice) / spot;

  return {
    liquidationPrice,
    initialMarginUsd,
    maintenanceMarginUsd,
    lossAtLiquidationUsd,
    distanceToLiqPct,
    isLiquidated,
  };
}

/**
 * Risk-neutral Black-Scholes / Gaussian digital option probability:
 *   d2 = (ln(S0 / K) + (r - 0.5 * sigma^2) * tau) / (sigma * sqrt(tau))
 *   P(S_T > K) = Phi(d2),  P(S_T < K) = Phi(-d2)
 */
export function gaussianDigitalProbability(
  spotPrice: number,
  strikePrice: number,
  horizonSecs: number,
  annualVol: number,
  direction: BinaryDirection = "above",
  driftRateApr = 0,
): number {
  if (spotPrice <= 0 || strikePrice <= 0) {
    throw new RangeError("spotPrice and strikePrice must be positive");
  }
  if (annualVol <= 0) throw new RangeError("annualVol must be positive");
  if (horizonSecs <= 0) {
    return direction === "above"
      ? spotPrice > strikePrice
        ? 1
        : 0
      : spotPrice < strikePrice
        ? 1
        : 0;
  }

  const tau = horizonSecs / SECONDS_PER_YEAR;
  const sigmaSqrtT = annualVol * Math.sqrt(tau);
  const d2 = (Math.log(spotPrice / strikePrice) + (driftRateApr - 0.5 * annualVol * annualVol) * tau) / sigmaSqrtT;
  const pAbove = capitalPhi(d2);
  return direction === "above" ? pAbove : 1 - pAbove;
}

/**
 * Exact first-passage (barrier touch) probability before expiry tau for geometric Brownian motion.
 * Answers: "What is the probability a perp wick touches P_liq at ANY moment before T?"
 */
export function barrierTouchProbability(
  spotPrice: number,
  barrierPrice: number,
  horizonSecs: number,
  annualVol: number,
  barrierSide: "below" | "above",
  driftRateApr = 0,
): number {
  if (spotPrice <= 0 || barrierPrice <= 0) return 0;
  if (barrierSide === "below" && spotPrice <= barrierPrice) return 1;
  if (barrierSide === "above" && spotPrice >= barrierPrice) return 1;
  if (horizonSecs <= 0 || annualVol <= 0) return 0;

  const tau = horizonSecs / SECONDS_PER_YEAR;
  const sigma = annualVol;
  const mu = driftRateApr - 0.5 * sigma * sigma;
  const sigmaSqrtT = sigma * Math.sqrt(tau);
  const b = Math.log(barrierPrice / spotPrice);

  let prob: number;
  if (barrierSide === "below") {
    // b < 0
    const term1 = capitalPhi((b - mu * tau) / sigmaSqrtT);
    const expArg = Math.min((2 * mu * b) / (sigma * sigma), 700);
    const term2 = Math.exp(expArg) * capitalPhi((b + mu * tau) / sigmaSqrtT);
    prob = term1 + term2;
  } else {
    // b > 0
    const term1 = capitalPhi((-b + mu * tau) / sigmaSqrtT);
    const expArg = Math.min((2 * mu * b) / (sigma * sigma), 700);
    const term2 = Math.exp(expArg) * capitalPhi((-b - mu * tau) / sigmaSqrtT);
    prob = term1 + term2;
  }
  return Math.min(Math.max(prob, 0), 1);
}

/**
 * Solve exact mUSDC input required on an accrued pm-AMM pool to receive `targetTokens`
 * (or net profit `out - input >= targetNetProfit`), accounting for the 2% USDC-leg fee
 * and exact Gaussian curve slippage.
 */
function solveUsdcForTargetOutput(
  state: MarketState,
  direction: Extract<SwapDirection, "usdcToYes" | "usdcToNo">,
  targetOutMicro: number,
): { inputMicro: number; outMicro: number; feeMicro: number; priceAfter: number } {
  if (targetOutMicro <= 0) {
    return { inputMicro: 0, outMicro: 0, feeMicro: 0, priceAfter: state.price };
  }
  let lo = 0;
  let hi = Math.max(targetOutMicro * 2, USDC_SCALE);
  let guard = 0;
  while (quoteSwapFromState(state, direction, hi).out < targetOutMicro && guard < 40) {
    hi *= 2;
    guard++;
  }
  for (let i = 0; i < 60; i++) {
    const mid = Math.floor(0.5 * (lo + hi));
    const q = quoteSwapFromState(state, direction, mid);
    if (q.out < targetOutMicro) lo = mid + 1;
    else hi = mid;
  }
  const finalQuote = quoteSwapFromState(state, direction, hi);
  return {
    inputMicro: hi,
    outMicro: finalQuote.out,
    feeMicro: finalQuote.fee,
    priceAfter: finalQuote.priceAfter,
  };
}

/**
 * Solve exact mUSDC input where net profit `(out - input) >= targetNetMicro` on a pm-AMM pool.
 * Note: because price impact rises with trade size, net profit is concave and achieves a finite
 * maximum when marginal execution price hits 1 - fee (0.98). Returns null if unattainable.
 */
function solveUsdcForNetProfit(
  state: MarketState,
  direction: Extract<SwapDirection, "usdcToYes" | "usdcToNo">,
  targetNetMicro: number,
): number | null {
  if (targetNetMicro <= 0) return 0;
  // Find approximate peak of netProfit(u) = out(u) - u via golden-section / unimodal expansion
  const netProfit = (u: number) => quoteSwapFromState(state, direction, Math.floor(u)).out - Math.floor(u);

  let step = Math.max(targetNetMicro, USDC_SCALE);
  let peakU = 0;
  let peakVal = 0;
  let u = step;
  for (let i = 0; i < 40; i++) {
    const v = netProfit(u);
    if (v >= targetNetMicro) {
      // Bracketed on ascending side [peakU, u]
      let lo = peakU;
      let hi = u;
      for (let j = 0; j < 50; j++) {
        const mid = Math.floor(0.5 * (lo + hi));
        if (netProfit(mid) < targetNetMicro) lo = mid + 1;
        else hi = mid;
      }
      return hi;
    }
    if (v > peakVal) {
      peakVal = v;
      peakU = u;
      u *= 2;
    } else {
      // Passed peak before hitting targetNetMicro — refine peak in [peakU/2, u]
      let a = Math.floor(peakU / 2);
      let b = u;
      for (let j = 0; j < 40; j++) {
        const m1 = Math.floor(a + (b - a) / 3);
        const m2 = Math.floor(b - (b - a) / 3);
        if (netProfit(m1) < netProfit(m2)) a = m1;
        else b = m2;
      }
      const best = Math.floor(0.5 * (a + b));
      if (netProfit(best) < targetNetMicro) return null;
      let lo = 0;
      let hi = best;
      for (let j = 0; j < 50; j++) {
        const mid = Math.floor(0.5 * (lo + hi));
        if (netProfit(mid) < targetNetMicro) lo = mid + 1;
        else hi = mid;
      }
      return hi;
    }
  }
  return null;
}

/**
 * Full Perpetual Risk-Hedge Analysis against a live dynamic pm-AMM binary market.
 */
export function analyzePerpHedge(
  pos: PerpPositionInput,
  market: HedgeMarketInput,
): PerpHedgeAnalysis {
  const liquidation = computeLiquidationMetrics(pos);
  const spot = pos.spotPrice ?? pos.entryPrice;
  const drift = pos.fundingRateApr ?? 0;

  const fairYesProb = gaussianDigitalProbability(
    spot,
    market.strikePrice,
    market.horizonSecs,
    pos.annualVol,
    market.marketDirection,
    drift,
  );

  // Choose the outcome token that pays off when the perp position moves adversely:
  // Long hurts on downside -> hedge pays if S_T < K (NO if market is "above", YES if market is "below").
  // Short hurts on upside  -> hedge pays if S_T > K (YES if market is "above", NO if market is "below").
  const hedgeSide: "yes" | "no" =
    (pos.side === "long" && market.marketDirection === "below") ||
    (pos.side === "short" && market.marketDirection === "above")
      ? "yes"
      : "no";
  const hedgeSwapDirection: Extract<SwapDirection, "usdcToYes" | "usdcToNo"> =
    hedgeSide === "yes" ? "usdcToYes" : "usdcToNo";

  const ammYesPrice = market.marketState ? market.marketState.price : market.ammYesPrice;
  const ammHedgePrice = Math.min(
    Math.max(hedgeSide === "yes" ? ammYesPrice : 1 - ammYesPrice, 1e-4),
    1 - 1e-4,
  );
  const fairHedgeProb = hedgeSide === "yes" ? fairYesProb : 1 - fairYesProb;

  const intradayLiqTouchProb = barrierTouchProbability(
    spot,
    liquidation.liquidationPrice,
    market.horizonSecs,
    pos.annualVol,
    pos.side === "long" ? "below" : "above",
    drift,
  );

  const effectiveLeverage = 1 / ammHedgePrice;
  const skewEdgeBps = (fairHedgeProb - ammHedgePrice) * 10_000;
  const yesSkewEdgeBps = (fairYesProb - ammYesPrice) * 10_000;

  const targetProtectionUsd = market.targetProtectionUsd ?? liquidation.initialMarginUsd;
  const feeMult = 1 - PM_AMM_FEE_BPS / 10_000; // 0.98

  let optimalHedgeUsdc: number;
  let netFullCoverHedgeUsdc: number | null;
  let expectedHedgePayoutUsd: number;
  let estimatedFeeUsdc: number;
  let postHedgeYesPrice: number;

  if (market.marketState && !market.marketState.expired && !market.marketState.resolved) {
    const targetMicro = Math.round(targetProtectionUsd * USDC_SCALE);
    const solved = solveUsdcForTargetOutput(market.marketState, hedgeSwapDirection, targetMicro);
    optimalHedgeUsdc = solved.inputMicro / USDC_SCALE;
    expectedHedgePayoutUsd = solved.outMicro / USDC_SCALE;
    estimatedFeeUsdc = solved.feeMicro / USDC_SCALE;
    postHedgeYesPrice = solved.priceAfter;
    const netMicro = solveUsdcForNetProfit(market.marketState, hedgeSwapDirection, targetMicro);
    netFullCoverHedgeUsdc = netMicro !== null ? netMicro / USDC_SCALE : null;
  } else {
    // Analytic marginal pricing with 2% USDC-leg fee
    optimalHedgeUsdc = (targetProtectionUsd * ammHedgePrice) / feeMult;
    expectedHedgePayoutUsd = (optimalHedgeUsdc * feeMult) / ammHedgePrice;
    estimatedFeeUsdc = optimalHedgeUsdc * (PM_AMM_FEE_BPS / 10_000);
    postHedgeYesPrice = ammYesPrice;
    netFullCoverHedgeUsdc =
      ammHedgePrice < feeMult
        ? (targetProtectionUsd * ammHedgePrice) / (feeMult - ammHedgePrice)
        : null;
  }

  const expectedRoiPct =
    optimalHedgeUsdc > 0
      ? ((fairHedgeProb * expectedHedgePayoutUsd - optimalHedgeUsdc) / optimalHedgeUsdc) * 100
      : 0;

  const memoPayload = [
    "GAUSSPERP_HEDGE",
    pos.asset,
    pos.side.toUpperCase(),
    `${pos.leverage.toFixed(1)}x`,
    `liq=${liquidation.liquidationPrice.toFixed(2)}`,
    `side=${hedgeSide.toUpperCase()}`,
    `edge=${Math.round(skewEdgeBps)}bps`,
  ].join("|");

  return {
    liquidation,
    hedgeSwapDirection,
    hedgeSide,
    fairYesProb,
    fairHedgeProb,
    ammHedgePrice,
    intradayLiqTouchProb,
    effectiveLeverage,
    skewEdgeBps,
    yesSkewEdgeBps,
    expectedRoiPct,
    optimalHedgeUsdc,
    netFullCoverHedgeUsdc,
    expectedHedgePayoutUsd,
    estimatedFeeUsdc,
    postHedgeYesPrice,
    memoPayload,
  };
}
