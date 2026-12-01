/**
 * High-precision Gaussian & Paradigm Dynamic pm-AMM mathematics
 * (Moallemi & Robinson, 2024: "pm-AMM: A Uniform AMM for Prediction Markets").
 *
 * Zero DOM or chain dependencies; IEEE-754 float64 accuracy (< 1e-13 on curve).
 */

export const SQRT_2 = Math.SQRT2;
export const SQRT_2PI = Math.sqrt(2 * Math.PI);
export const INV_SQRT_2PI = 1 / SQRT_2PI;
export const SECONDS_PER_DAY = 86_400;

/**
 * Complementary error function erfc(x) via Cody's rational Chebyshev approximation
 * (accuracy ~1e-15 across all real x, free of catastrophic cancellation in tails).
 */
export function erfc(x: number): number {
  if (Number.isNaN(x)) return Number.NaN;
  if (x === Infinity) return 0;
  if (x === -Infinity) return 2;

  const ax = Math.abs(x);
  if (ax > 27) return x >= 0 ? 0 : 2;

  let res: number;
  if (ax <= 0.46875) {
    res = 1 - erfCodySmall(ax);
  } else if (ax <= 4.0) {
    res = erfcCodyMid(ax);
  } else {
    res = erfcCodyLarge(ax);
  }

  return x >= 0 ? res : 2 - res;
}

// Exact Cody (1969) rational Chebyshev coefficients for erf / erfc (ACM TOMS / Netlib specfun)
function erfCodySmall(x: number): number {
  const y = x * x;
  const num =
    (((1.85777706184603152673e-1 * y + 3.16112374387056560e0) * y + 1.13864154151050156e2) * y +
      3.77485237685302021e2) *
      y +
    3.20937758913846947e3;
  const den =
    (((1.0 * y + 2.36012909523441209e1) * y + 2.44024637934444173e2) * y +
      1.28261652607737228e3) *
      y +
    2.84423683343917062e3;
  return (x * num) / den;
}

function erfcCodyMid(x: number): number {
  const num =
    (((((((2.15311535474403846e-8 * x + 5.64188496988670089e-1) * x + 8.88314979438837594e0) * x +
      6.61191906371416295e1) *
      x +
      2.98635138197400131e2) *
      x +
      8.81952221241769090e2) *
      x +
      1.71204761263407058e3) *
      x +
      2.05107837782607147e3) *
      x +
    1.23033935479799725e3;
  const den =
    (((((((1.0 * x + 1.57449261107098347e1) * x + 1.17693950891312499e2) * x +
      5.37181101862009858e2) *
      x +
      1.62138957456669019e3) *
      x +
      3.29079923573345963e3) *
      x +
      4.36261909014324716e3) *
      x +
      3.43936767414372164e3) *
      x +
    1.23033935480374942e3;
  return Math.exp(-x * x) * (num / den);
}

function erfcCodyLarge(x: number): number {
  const invX2 = 1 / (x * x);
  const num =
    ((((1.63153871373020978e-2 * invX2 + 3.05326634961232344e-1) * invX2 +
      3.60344899949804439e-1) *
      invX2 +
      1.25781726111229246e-1) *
      invX2 +
      1.60837851487422766e-2) *
      invX2 +
    6.58749161529837803e-4;
  const den =
    ((((1.0 * invX2 + 2.56852019228982242e0) * invX2 + 1.87295284992346047e0) * invX2 +
      5.27905102951428412e-1) *
      invX2 +
      6.05183413124413191e-2) *
      invX2 +
    2.33520497626869185e-3;
  const r = (invX2 * num) / den;
  return (Math.exp(-x * x) / x) * (1 / Math.sqrt(Math.PI) - r);
}

/** Standard normal probability density function: phi(z) = exp(-z^2 / 2) / sqrt(2*pi). */
export function phi(z: number): number {
  return INV_SQRT_2PI * Math.exp(-0.5 * z * z);
}

/** Standard normal cumulative distribution function: Phi(z) = P(Z <= z). */
export function capitalPhi(z: number): number {
  return 0.5 * erfc(-z / SQRT_2);
}

/**
 * Inverse standard normal CDF Phi^-1(p) via Acklam's rational approximation
 * followed by one Halley refinement step (accuracy ~1e-15 on (0, 1)).
 */
export function phiInv(p: number): number {
  if (Number.isNaN(p)) return Number.NaN;
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;

  const a1 = -3.969683028665376e1;
  const a2 = 2.209460984245205e2;
  const a3 = -2.759285104469687e2;
  const a4 = 1.383577518672690e2;
  const a5 = -3.066479806614716e1;
  const a6 = 2.506628277459239e0;

  const b1 = -5.447609879822406e1;
  const b2 = 1.615858368580409e2;
  const b3 = -1.556989798598866e2;
  const b4 = 6.680131188771972e1;
  const b5 = -1.328068155288572e1;

  const c1 = -7.784894002430293e-3;
  const c2 = -3.223964580411365e-1;
  const c3 = -2.400758277161838e0;
  const c4 = -2.549732539343734e0;
  const c5 = 4.374664141464968e0;
  const c6 = 2.938163982698783e0;

  const d1 = 7.784695709041462e-3;
  const d2 = 3.224671290700398e-1;
  const d3 = 2.445134137142996e0;
  const d4 = 3.754408661907416e0;

  const pLow = 0.02425;
  const pHigh = 1 - pLow;

  let z: number;
  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    z =
      (((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
      ((((d1 * q + d2) * q + d3) * q + d4) * q + 1);
  } else if (p <= pHigh) {
    const q = p - 0.5;
    const r = q * q;
    z =
      ((((((a1 * r + a2) * r + a3) * r + a4) * r + a5) * r + a6) * q) /
      (((((b1 * r + b2) * r + b3) * r + b4) * r + b5) * r + 1);
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    z =
      -(((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
      ((((d1 * q + d2) * q + d3) * q + d4) * q + 1);
  }

  // One Halley refinement step for full IEEE-754 double precision
  const err = capitalPhi(z) - p;
  const pdf = phi(z);
  if (pdf > 1e-300) {
    const u = err / pdf;
    z -= u / (1 + 0.5 * z * u);
  }
  return z;
}

/**
 * Core Gaussian pm-AMM base function: g(u) = u * Phi(u) + phi(u).
 * Strictly positive, strictly increasing, g'(u) = Phi(u), and g(u) - u = g(-u).
 */
export function pmAmmBase(u: number): number {
  return u * capitalPhi(u) + phi(u);
}

/** Dynamic liquidity parameter: L_eff(t) = L_0 * sqrt(max(T - t, 1)). */
export function dynamicLiquidity(lZero: number, endTs: number, nowTs: number): number {
  return lZero * Math.sqrt(Math.max(endTs - nowTs, 1));
}

/**
 * Static/Dynamic pm-AMM invariant residual:
 *   F(x, y, L) = (y - x) * Phi((y - x)/L) + L * phi((y - x)/L) - y
 * Equals 0 identically on the pm-AMM curve.
 */
export function pmAmmInvariantResidual(x: number, y: number, lEff: number): number {
  if (lEff <= 0) throw new RangeError("lEff must be positive");
  const u = (y - x) / lEff;
  return (y - x) * capitalPhi(u) + lEff * phi(u) - y;
}

/** Implied YES probability from accrued reserves and effective liquidity: P = Phi((y - x) / L). */
export function impliedProbability(x: number, y: number, lEff: number): number {
  if (lEff <= 0) return 0.5;
  return capitalPhi((y - x) / lEff);
}

/** Exact curve reserves (x = YES, y = NO) for a target YES probability P and liquidity L. */
export function reservesFromPrice(price: number, lEff: number): { x: number; y: number } {
  if (price <= 0 || price >= 1) {
    throw new RangeError(`price must be strictly inside (0, 1), got ${price}`);
  }
  if (lEff <= 0) throw new RangeError("lEff must be positive");
  const u = phiInv(price);
  return {
    x: lEff * pmAmmBase(-u),
    y: lEff * pmAmmBase(u),
  };
}

/**
 * Solve g(u) = target (where g(u) = u*Phi(u) + phi(u) > 0 is strictly increasing)
 * via bracketed bisection + Newton polish to machine precision (< 1e-13).
 */
export function solveBaseInverse(target: number): number {
  if (target <= 0) throw new RangeError(`target must be positive, got ${target}`);
  let lo = -40;
  let hi = Math.max(40, target + 5);
  while (pmAmmBase(hi) < target) hi *= 2;

  for (let i = 0; i < 80; i++) {
    const mid = 0.5 * (lo + hi);
    if (pmAmmBase(mid) < target) lo = mid;
    else hi = mid;
  }
  let u = 0.5 * (lo + hi);
  // Newton polish using exact derivative g'(u) = Phi(u)
  for (let i = 0; i < 8; i++) {
    const f = pmAmmBase(u) - target;
    const df = capitalPhi(u);
    if (df <= 1e-300 || Math.abs(f) < 1e-14) break;
    const next = u - f / df;
    if (next <= lo || next >= hi) break;
    u = next;
  }
  return u;
}

/** Solve YES reserve x on the pm-AMM curve given NO reserve y and liquidity L. */
export function solveXFromY(y: number, lEff: number): number {
  const u = solveBaseInverse(y / lEff);
  return y - lEff * u;
}

/** Solve NO reserve y on the pm-AMM curve given YES reserve x and liquidity L. */
export function solveYFromX(x: number, lEff: number): number {
  // Since x/L = g(u) - u = g(-u), let v = -u => g(v) = x/L => u = -v => y = x - L*v
  const v = solveBaseInverse(x / lEff);
  return x - lEff * v;
}

/**
 * Mark-to-market pm-AMM pool value: V(P, t) = L_eff(t) * phi(Phi^-1(P)).
 * Peaks at P = 0.5 with V(0.5) = L_eff / sqrt(2*pi) and vanishes at P -> 0 or 1.
 */
export function pmAmmPoolValue(price: number, lEff: number): number {
  if (price <= 0 || price >= 1 || lEff <= 0) return 0;
  return lEff * phi(phiInv(price));
}

/**
 * Initial L_0 required to achieve a target initial pool value V_0 at initial price P_0
 * and market duration T_secs: V_0 = L_0 * sqrt(T) * phi(Phi^-1(P_0)).
 */
export function lZeroForPoolValue(
  initialPoolValue: number,
  initialPrice: number,
  durationSecs: number,
): number {
  const denom = Math.sqrt(Math.max(durationSecs, 1)) * phi(phiInv(initialPrice));
  if (denom <= 0) throw new RangeError("invalid initialPrice or durationSecs");
  return initialPoolValue / denom;
}

export interface AmmLvrPoint {
  price: number;
  /** Pool value normalized to matched initial deposit V_0 at P = 0.5. */
  pmAmmValue: number;
  cpmmValue: number;
  lmsrValue: number;
  /** Fractional LVR rate (% of current pool value lost per day, BEFORE trading fees). */
  pmAmmLvrPctPerDay: number;
  cpmmLvrPctPerDay: number;
  lmsrLvrPctPerDay: number;
  /** Dollar LVR per day at matched V_0. */
  pmAmmDollarLvrPerDay: number;
  cpmmDollarLvrPerDay: number;
  lmsrDollarLvrPerDay: number;
  /** Ratio cpmmLvrPctPerDay / pmAmmLvrPctPerDay (shows wing explosion). */
  cpmmToPmAmmRatio: number;
}

/**
 * Compute matched-capital LVR comparison between Dynamic pm-AMM, CPMM (x*y=k), and LMSR
 * under Paradigm's Gaussian binary outcome dynamics at probability `price` and `remainingSecs`.
 *
 * All 3 pools are normalized to identical mark-to-market value `poolValueAtHalf` at P = 0.5:
 * - pm-AMM: V(P) = V_0 * sqrt(2*pi) * phi(Phi^-1(P))   => fractional LVR = 1 / (2*(T-t))  [UNIFORM!]
 * - CPMM:   V(P) = V_0 * 2 * sqrt(P*(1-P))             => fractional LVR = phi(z)^2 / (8*(P(1-P))^2*(T-t))
 * - LMSR:   V(P) = V_0 * H(P) / ln(2)                  => fractional LVR = phi(z)^2 / (2*P*(1-P)*H(P)*(T-t))
 */
export function compareAmmLvr(
  price: number,
  remainingSecs: number,
  poolValueAtHalf = 1000,
): AmmLvrPoint {
  const p = Math.min(Math.max(price, 1e-4), 1 - 1e-4);
  const tau = Math.max(remainingSecs, 1);
  const z = phiInv(p);
  const pdf = phi(z);
  const pdfSq = pdf * pdf;
  const pq = p * (1 - p);
  const entropy = -(p * Math.log(p) + (1 - p) * Math.log(1 - p));

  const pmAmmValue = poolValueAtHalf * SQRT_2PI * pdf;
  const cpmmValue = poolValueAtHalf * 2 * Math.sqrt(pq);
  const lmsrValue = poolValueAtHalf * (entropy / Math.LN2);

  // Fractional instantaneous LVR per second -> convert to % of pool value per day
  const pmRatePerSec = 1 / (2 * tau);
  const cpmmRatePerSec = pdfSq / (8 * pq * pq * tau);
  const lmsrRatePerSec = pdfSq / (2 * pq * entropy * tau);

  const toPctPerDay = (r: number) => r * SECONDS_PER_DAY * 100;
  const pmAmmLvrPctPerDay = toPctPerDay(pmRatePerSec);
  const cpmmLvrPctPerDay = toPctPerDay(cpmmRatePerSec);
  const lmsrLvrPctPerDay = toPctPerDay(lmsrRatePerSec);

  return {
    price: p,
    pmAmmValue,
    cpmmValue,
    lmsrValue,
    pmAmmLvrPctPerDay,
    cpmmLvrPctPerDay,
    lmsrLvrPctPerDay,
    pmAmmDollarLvrPerDay: pmAmmValue * pmRatePerSec * SECONDS_PER_DAY,
    cpmmDollarLvrPerDay: cpmmValue * cpmmRatePerSec * SECONDS_PER_DAY,
    lmsrDollarLvrPerDay: lmsrValue * lmsrRatePerSec * SECONDS_PER_DAY,
    cpmmToPmAmmRatio: cpmmLvrPctPerDay / pmAmmLvrPctPerDay,
  };
}

/** Generate a full comparison curve across P in [minP, maxP] for LVR Quant Lab visualization. */
export function generateLvrComparisonCurve(
  remainingSecs: number,
  poolValueAtHalf = 1000,
  steps = 37,
  minP = 0.05,
  maxP = 0.95,
): AmmLvrPoint[] {
  const out: AmmLvrPoint[] = [];
  for (let i = 0; i < steps; i++) {
    const p = steps === 1 ? 0.5 : minP + ((maxP - minP) * i) / (steps - 1);
    out.push(compareAmmLvr(p, remainingSecs, poolValueAtHalf));
  }
  return out;
}

export interface ResidualSchedulePoint {
  elapsedFraction: number;
  elapsedSecs: number;
  remainingSecs: number;
  lEffFraction: number;
  /** Expected remaining active AMM pool value: V_0 * (1 - t/T). */
  expectedActivePoolValue: number;
  /** Expected cumulative withdrawn dC_t LP residuals: 0.5 * V_0 * (t/T). */
  expectedWithdrawnResiduals: number;
  /** Expected cumulative LVR bleed (before trading fees): 0.5 * V_0 * (t/T). */
  expectedCumulativeLvr: number;
  /** Total expected Dynamic pm-AMM LP wealth (active + withdrawn dC_t): V_0 * (1 - 0.5 * t/T). */
  expectedDynamicTotalWealth: number;
  /** Static AMM (CPMM/static pm-AMM) expected remaining LP wealth without dC_t withdrawal: V_0 * sqrt(1 - t/T) -> 0 at T. */
  expectedStaticPoolWealth: number;
}

/**
 * Paradigm Dynamic pm-AMM continuous dC_t LP residual wealth schedule over [0, T].
 * Under L_eff(t) = L_0 * sqrt(T - t), continuous withdrawal dC_t = V_t / (2*(T-t)) dt
 * guarantees E[C_T] = 50% of initial deposit V_0 (before fee income), whereas static AMMs
 * lose 100% of principal to expiry LVR (E[V_T] = 0).
 */
export function dynamicLpResidualSchedule(
  initialDeposit: number,
  durationSecs: number,
  steps = 20,
): ResidualSchedulePoint[] {
  const pts: ResidualSchedulePoint[] = [];
  const T = Math.max(durationSecs, 1);
  for (let i = 0; i <= steps; i++) {
    const frac = i / steps;
    const elapsedSecs = frac * T;
    const remainingSecs = Math.max(T - elapsedSecs, 0);
    const lEffFraction = Math.sqrt(Math.max(1 - frac, 0));
    const expectedActivePoolValue = initialDeposit * (1 - frac);
    const expectedWithdrawnResiduals = 0.5 * initialDeposit * frac;
    const expectedCumulativeLvr = 0.5 * initialDeposit * frac;
    const expectedDynamicTotalWealth = expectedActivePoolValue + expectedWithdrawnResiduals;
    // Static pm-AMM (constant L): dE[V]/dt = -E[V]/(2(T-t)) => E[V_t] = V_0 * sqrt(1 - t/T) -> 0 at T
    const expectedStaticPoolWealth = initialDeposit * lEffFraction;
    pts.push({
      elapsedFraction: frac,
      elapsedSecs,
      remainingSecs,
      lEffFraction,
      expectedActivePoolValue,
      expectedWithdrawnResiduals,
      expectedCumulativeLvr,
      expectedDynamicTotalWealth,
      expectedStaticPoolWealth,
    });
  }
  return pts;
}
