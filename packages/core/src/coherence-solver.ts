/**
 * Multi-Outcome pm-AMM Coherence Detector & Newton-Raphson Arbitrage Solver.
 *
 * Solves $PREDICT §7 Open Problem ("Multi-outcome probability drift"):
 * Because each leg of a categorical group is an independent binary pm-AMM pool,
 * directional flow causes sum(P_i) != 1. This module:
 *  1. Measures exact coherence drift |sum(P_i) - 1|.
 *  2. Solves risk-free basket arbitrage net of the 2% USDC-leg swap fee when
 *     sum(P_i) < 1 - fee (buy YES across all legs -> guaranteed $1 payout) or
 *     sum(P_i) > 1 + fee*(n - 1) (buy NO across all legs -> guaranteed $(n-1) payout).
 *  3. Solves exact Gaussian score-shift rebalancing (sum Phi(u_i + lambda) = 1)
 *     via Newton-Raphson to restore exact unity sum(P_i) = 1.0000 for keeper bots
 *     and 1-click UI rebalancing.
 */
import { PM_AMM_FEE_BPS, USDC_SCALE } from "./constants";
import { capitalPhi, phi, pmAmmBase } from "./gaussian-math";
import { type MarketState, quoteSwapFromState, type SwapDirection } from "./pm-amm-helpers";

export interface CoherenceLegInput {
  legIndex: number;
  label?: string;
  marketPda?: string;
  state: MarketState;
}

export type CoherenceRegime = "coherent" | "underpriced_yes" | "overpriced_yes";

export interface CoherenceTradeLeg {
  legIndex: number;
  label?: string;
  marketPda?: string;
  direction: Extract<SwapDirection, "usdcToYes" | "usdcToNo">;
  /** Exact mUSDC input in raw 6-dp micro-units. */
  amountInMicro: number;
  /** Expected output outcome tokens in raw 6-dp micro-units (net of 2% fee). */
  expectedOutMicro: number;
  /** Fee charged in raw 6-dp micro-units. */
  feeMicro: number;
  priceBefore: number;
  priceAfter: number;
}

export interface CoherencePlan {
  mode: "risk_free_arb" | "restore_unity";
  regime: CoherenceRegime;
  legCount: number;
  sumProbBefore: number;
  sumProbAfter: number;
  driftBefore: number;
  driftAfter: number;
  /** Total mUSDC spent across all legs (raw 6-dp micro-units). */
  totalCostMicro: number;
  /** Guaranteed minimum settlement payout if buying equal basket Q (raw 6-dp micro-units). */
  guaranteedPayoutMicro: number;
  /** Guaranteed risk-free profit (positive only for profitable arb baskets, raw 6-dp micro-units). */
  guaranteedProfitMicro: number;
  /** Guaranteed ROI in basis points (for arb basket) or 0 if not strictly risk-free. */
  guaranteedRoiBps: number;
  /** True when trades should be executed. */
  actionable: boolean;
  reason: string;
  trades: CoherenceTradeLeg[];
}

export interface CoherenceSolverOptions {
  /** Minimum |sum(P_i) - 1| drift before flagging non-coherent (default 0.005 = 0.5%). */
  minDrift?: number;
  /** Strategy: "risk_free_arb" only trades when profit > 0 after 2% fee; "restore_unity" always restores sum(P_i)=1.0. */
  mode?: "risk_free_arb" | "restore_unity";
  /** Optional cap on total USDC budget across all legs (raw 6-dp micro-units). */
  maxTotalBudgetMicro?: number;
  /** Minimum per-leg swap size in micro-USDC (default 100_000 = 0.10 mUSDC). */
  minLegTradeMicro?: number;
}

/**
 * Invert `quoteSwapFromState(state, dir, u).out >= targetOutMicro` to find exact mUSDC input
 * (including 2% fee and exact Gaussian curve impact) to buy `targetOutMicro` tokens.
 */
function usdcInputForTokens(
  state: MarketState,
  direction: Extract<SwapDirection, "usdcToYes" | "usdcToNo">,
  targetOutMicro: number,
): { inputMicro: number; outMicro: number; feeMicro: number; priceAfter: number } {
  if (targetOutMicro <= 0) {
    return { inputMicro: 0, outMicro: 0, feeMicro: 0, priceAfter: state.price };
  }
  const feeMult = 1 - PM_AMM_FEE_BPS / 10_000;
  const pSide = direction === "usdcToYes" ? state.price : 1 - state.price;
  let hi = Math.max(Math.ceil((targetOutMicro * Math.max(pSide, 0.01)) / feeMult), 1000);
  let guard = 0;
  while (quoteSwapFromState(state, direction, hi).out < targetOutMicro && guard < 45) {
    hi *= 2;
    guard++;
  }
  let lo = 0;
  for (let i = 0; i < 60; i++) {
    const mid = Math.floor(0.5 * (lo + hi));
    if (quoteSwapFromState(state, direction, mid).out < targetOutMicro) lo = mid + 1;
    else hi = mid;
  }
  const q = quoteSwapFromState(state, direction, hi);
  return { inputMicro: hi, outMicro: q.out, feeMicro: q.fee, priceAfter: q.priceAfter };
}

/**
 * Exact mUSDC input required on a single binary pm-AMM pool to move its YES probability
 * from current `u0 = (y - x)/L` to target `u1 = u0 + deltaU`:
 * - If deltaU > 0 (buy YES via usdcToYes): y_after = L * g(u1), net curve input dIn = y_after - y,
 *   gross USDC input = dIn / (1 - fee).
 * - If deltaU < 0 (buy NO via usdcToNo): x_after = L * g(-u1), net curve input dIn = x_after - x,
 *   gross USDC input = dIn / (1 - fee).
 */
function usdcInputForScoreShift(
  state: MarketState,
  targetU: number,
): { direction: Extract<SwapDirection, "usdcToYes" | "usdcToNo">; inputMicro: number } | null {
  const { x, y, lEff: L } = state;
  const u0 = (y - x) / L;
  const deltaU = targetU - u0;
  if (Math.abs(deltaU) < 1e-9) return null;

  const feeMult = 1 - PM_AMM_FEE_BPS / 10_000;
  if (deltaU > 0) {
    const yTarget = L * pmAmmBase(targetU);
    const dIn = Math.max(yTarget - y, 0);
    return { direction: "usdcToYes", inputMicro: Math.round(dIn / feeMult) };
  } else {
    const xTarget = L * pmAmmBase(-targetU);
    const dIn = Math.max(xTarget - x, 0);
    return { direction: "usdcToNo", inputMicro: Math.round(dIn / feeMult) };
  }
}

/**
 * Solve 1D Newton-Raphson for uniform Gaussian score shift `lambda` such that:
 *   sum_i Phi(u_i + lambda) = 1.0
 * Derivative is strictly positive: f'(lambda) = sum_i phi(u_i + lambda) > 0,
 * guaranteeing quadratic global convergence in ~6 iterations!
 */
export function solveUnityScoreShift(uValues: number[]): number {
  let lambda = 0;
  for (let iter = 0; iter < 30; iter++) {
    let f = -1;
    let df = 0;
    for (const u of uValues) {
      const z = u + lambda;
      f += capitalPhi(z);
      df += phi(z);
    }
    if (Math.abs(f) < 1e-12 || df < 1e-18) break;
    const step = Math.max(-2.0, Math.min(2.0, f / df));
    lambda -= step;
  }
  return lambda;
}

/**
 * Solve optimal multi-outcome coherence arbitrage or unity-rebalance plan.
 */
export function solveCoherencePlan(
  legs: CoherenceLegInput[],
  opts: CoherenceSolverOptions = {},
): CoherencePlan {
  if (legs.length < 2) {
    throw new RangeError("Coherence solver requires at least 2 outcome legs");
  }

  const mode = opts.mode ?? "risk_free_arb";
  const minDrift = opts.minDrift ?? 0.005;
  const minLegTradeMicro = opts.minLegTradeMicro ?? 100_000;
  const feeRate = PM_AMM_FEE_BPS / 10_000; // 0.02
  const feeMult = 1 - feeRate; // 0.98

  const activeLegs = legs.filter((l) => !l.state.expired && !l.state.resolved);
  const sumProbBefore = legs.reduce((acc, l) => acc + l.state.price, 0);
  const driftBefore = sumProbBefore - 1;
  const regime: CoherenceRegime =
    Math.abs(driftBefore) < minDrift
      ? "coherent"
      : driftBefore < 0
        ? "underpriced_yes"
        : "overpriced_yes";

  const noop = (reason: string): CoherencePlan => ({
    mode,
    regime,
    legCount: legs.length,
    sumProbBefore,
    sumProbAfter: sumProbBefore,
    driftBefore,
    driftAfter: driftBefore,
    totalCostMicro: 0,
    guaranteedPayoutMicro: 0,
    guaranteedProfitMicro: 0,
    guaranteedRoiBps: 0,
    actionable: false,
    reason,
    trades: [],
  });

  if (activeLegs.length !== legs.length) {
    return noop("One or more group legs are expired or resolved");
  }
  if (regime === "coherent") {
    return noop(`Group coherent within ${(minDrift * 100).toFixed(2)}% threshold`);
  }

  if (mode === "restore_unity") {
    // Exact Lagrange score-shift rebalance: sum_i Phi(u_i + lambda) = 1.0
    const u0 = legs.map((l) => (l.state.y - l.state.x) / l.state.lEff);
    const lambda = solveUnityScoreShift(u0);

    let rawTrades = legs.map((l, idx) => {
      const shift = usdcInputForScoreShift(l.state, u0[idx] + lambda);
      return { leg: l, shift };
    });

    // Respect optional maxTotalBudgetMicro by proportionally scaling inputs
    const totalRaw = rawTrades.reduce((acc, t) => acc + (t.shift?.inputMicro ?? 0), 0);
    const scale =
      opts.maxTotalBudgetMicro && totalRaw > opts.maxTotalBudgetMicro && totalRaw > 0
        ? opts.maxTotalBudgetMicro / totalRaw
        : 1;

    const trades: CoherenceTradeLeg[] = [];
    let sumProbAfter = 0;
    let totalCostMicro = 0;
    let minOutMicro = Infinity;

    for (const { leg, shift } of rawTrades) {
      if (!shift) {
        sumProbAfter += leg.state.price;
        continue;
      }
      const amt = Math.floor(shift.inputMicro * scale);
      if (amt < minLegTradeMicro) {
        sumProbAfter += leg.state.price;
        continue;
      }
      const q = quoteSwapFromState(leg.state, shift.direction, amt);
      trades.push({
        legIndex: leg.legIndex,
        label: leg.label,
        marketPda: leg.marketPda,
        direction: shift.direction,
        amountInMicro: amt,
        expectedOutMicro: q.out,
        feeMicro: q.fee,
        priceBefore: q.priceBefore,
        priceAfter: q.priceAfter,
      });
      sumProbAfter += q.priceAfter;
      totalCostMicro += amt;
      minOutMicro = Math.min(minOutMicro, q.out);
    }

    const guaranteedPayoutMicro =
      trades.length === legs.length && Number.isFinite(minOutMicro)
        ? regime === "underpriced_yes"
          ? minOutMicro
          : minOutMicro * (legs.length - 1)
        : 0;
    const guaranteedProfitMicro = guaranteedPayoutMicro - totalCostMicro;
    const guaranteedRoiBps =
      totalCostMicro > 0 ? (guaranteedProfitMicro / totalCostMicro) * 10_000 : 0;

    return {
      mode,
      regime,
      legCount: legs.length,
      sumProbBefore,
      sumProbAfter,
      driftBefore,
      driftAfter: sumProbAfter - 1,
      totalCostMicro,
      guaranteedPayoutMicro,
      guaranteedProfitMicro,
      guaranteedRoiBps,
      actionable: trades.length > 0,
      reason:
        trades.length > 0
          ? `Gaussian score shift lambda=${lambda.toFixed(4)} restores sum(P) from ${sumProbBefore.toFixed(4)} to ${sumProbAfter.toFixed(4)}`
          : "Required per-leg trade size below minimum dust threshold",
      trades,
    };
  }

  // ---- Mode: "risk_free_arb" (strictly positive guaranteed profit net of 2% swap fee) ----
  const n = legs.length;
  const direction: Extract<SwapDirection, "usdcToYes" | "usdcToNo"> =
    regime === "underpriced_yes" ? "usdcToYes" : "usdcToNo";
  const payoutPerUnit = regime === "underpriced_yes" ? 1 : n - 1;

  // Threshold check: marginal basket cost at Q = 0 must be strictly less than guaranteed payout per unit
  const marginalCostAtZero = legs.reduce((acc, l) => {
    const pSide = direction === "usdcToYes" ? l.state.price : 1 - l.state.price;
    return acc + pSide / feeMult;
  }, 0);

  if (marginalCostAtZero >= payoutPerUnit - 1e-6) {
    const needed =
      regime === "underpriced_yes"
        ? `sum(P) < ${feeMult.toFixed(2)}`
        : `sum(P) > ${(1 + feeRate * (n - 1)).toFixed(2)}`;
    return noop(
      `Inside 2% swap-fee deadband (marginal basket cost ${marginalCostAtZero.toFixed(4)} >= payout ${payoutPerUnit}; need ${needed} for risk-free arb)`,
    );
  }

  // Evaluate profit(Q) = payoutPerUnit * Q - sum_i C_i(Q), strictly concave in Q.
  // Maximize profit(Q) by finding root of marginal profit:
  //   dProfit/dQ = payoutPerUnit - (1 / feeMult) * sum_i P_side_i(Q) = 0
  // Note: sum_i P_side_i(Q) is strictly increasing in Q -> bracket & bisect/Newton to exact Q*!
  const evalBasket = (qMicro: number) => {
    let totalCost = 0;
    let sumSidePriceAfter = 0;
    const perLeg = legs.map((l) => {
      const res = usdcInputForTokens(l.state, direction, qMicro);
      totalCost += res.inputMicro;
      const sideAfter = direction === "usdcToYes" ? res.priceAfter : 1 - res.priceAfter;
      sumSidePriceAfter += sideAfter;
      return { leg: l, ...res };
    });
    const payout = Math.floor(qMicro * payoutPerUnit);
    const profit = payout - totalCost;
    const marginalCost = sumSidePriceAfter / feeMult;
    return { totalCost, payout, profit, marginalCost, perLeg };
  };

  // Find upper bracket where marginalCost(Q_hi) >= payoutPerUnit
  let qLo = 0;
  let qHi = Math.max(Math.round(legs[0].state.lEff * 0.05), USDC_SCALE);
  let guard = 0;
  while (evalBasket(qHi).marginalCost < payoutPerUnit && guard < 30) {
    qHi *= 2;
    guard++;
  }

  // Bisect on exact marginal condition marginalCost(Q*) = payoutPerUnit
  for (let i = 0; i < 45; i++) {
    const mid = Math.floor(0.5 * (qLo + qHi));
    if (mid === qLo || mid === qHi) break;
    if (evalBasket(mid).marginalCost < payoutPerUnit) qLo = mid;
    else qHi = mid;
  }

  let qStar = qLo;
  let best = evalBasket(qStar);

  // Enforce optional maxTotalBudgetMicro cap
  if (opts.maxTotalBudgetMicro && best.totalCost > opts.maxTotalBudgetMicro) {
    let lo = 0;
    let hi = qStar;
    for (let i = 0; i < 40; i++) {
      const mid = Math.floor(0.5 * (lo + hi));
      if (evalBasket(mid).totalCost <= opts.maxTotalBudgetMicro) lo = mid;
      else hi = mid;
    }
    qStar = lo;
    best = evalBasket(qStar);
  }

  if (best.profit <= 0 || qStar < minLegTradeMicro) {
    return noop("Optimal risk-free arb size is below minimum threshold after fee rounding");
  }

  const trades: CoherenceTradeLeg[] = best.perLeg.map((item) => ({
    legIndex: item.leg.legIndex,
    label: item.leg.label,
    marketPda: item.leg.marketPda,
    direction,
    amountInMicro: item.inputMicro,
    expectedOutMicro: item.outMicro,
    feeMicro: item.feeMicro,
    priceBefore: item.leg.state.price,
    priceAfter: item.priceAfter,
  }));

  const sumProbAfter = trades.reduce((acc, t) => acc + t.priceAfter, 0);
  const guaranteedRoiBps =
    best.totalCost > 0 ? (best.profit / best.totalCost) * 10_000 : 0;

  return {
    mode,
    regime,
    legCount: n,
    sumProbBefore,
    sumProbAfter,
    driftBefore,
    driftAfter: sumProbAfter - 1,
    totalCostMicro: best.totalCost,
    guaranteedPayoutMicro: best.payout,
    guaranteedProfitMicro: best.profit,
    guaranteedRoiBps,
    actionable: true,
    reason: `Risk-free ${direction} basket of ${(qStar / USDC_SCALE).toFixed(2)} units locks +$${(best.profit / USDC_SCALE).toFixed(2)} (${(guaranteedRoiBps / 100).toFixed(2)}% ROI) net of 2% fee`,
    trades,
  };
}
