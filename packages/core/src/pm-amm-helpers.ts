/**
 * Exact accrued-reserve pm-AMM market state & 6-direction swap quoting.
 *
 * Faithful to official $PREDICT helpers (`predict-pm-amm.dev/helpers/pm-amm-helpers.ts`)
 * with extended analytics (price impact, post-swap reserves, and pure-state quoting for
 * off-chain quant models & coherence solvers).
 */
import type { PublicKey } from "@solana/web3.js";
import type { MarketAccount, PmAmmClient, SwapDirection } from "@pm-amm/sdk";
import { PM_AMM_FEE_BPS, PM_AMM_MARKET_ACCOUNT_SIZE, PM_AMM_Z_CLAMP } from "./constants";
import {
  capitalPhi,
  dynamicLiquidity,
  impliedProbability,
  pmAmmBase,
  solveXFromY,
  solveYFromX,
} from "./gaussian-math";

export type { SwapDirection };

/**
 * Convert an Anchor-deserialized I80F48 / Q64.48 fixed-point value (BN or bigint)
 * to a JS float64 without losing mantissa precision for values > 2^53.
 */
export function i80f48ToNumber(raw: { toString(): string } | bigint | number): number {
  if (typeof raw === "number") return raw;
  const bn = typeof raw === "bigint" ? raw : BigInt(raw.toString());
  const SCALE = 1n << 48n;
  const intPart = bn / SCALE;
  const fracPart = bn % SCALE;
  return Number(intPart) + Number(fracPart) / 2 ** 48;
}

/** Decode fixed-length UTF-8 byte array (`number[]` or `Uint8Array`) from Anchor accounts. */
export function decodeMarketName(name: number[] | Uint8Array | string): string {
  if (typeof name === "string") return name.replace(/\0+$/g, "").trim();
  const bytes = name instanceof Uint8Array ? name : Uint8Array.from(name);
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  return new TextDecoder().decode(bytes.subarray(0, end)).trim();
}

export interface MarketState {
  /** YES reserve rescaled to `now` (raw 6-dp micro-units). */
  x: number;
  /** NO reserve rescaled to `now` (raw 6-dp micro-units). */
  y: number;
  /** Effective liquidity L_eff(now) = L_0 * sqrt(max(endTs - now, 1)) (raw 6-dp units). */
  lEff: number;
  /** Underlying L_0 parameter (raw 6-dp units / sqrt(sec)). */
  lZero: number;
  /** YES implied probability in [0, 1] (or 1/0 once resolved). */
  price: number;
  secondsLeft: number;
  expired: boolean;
  resolved: boolean;
  /** Market.winningSide: 0 = unresolved, 1 = YES, 2 = NO. */
  winner: "yes" | "no" | null;
}

const nowSecs = () => Math.floor(Date.now() / 1000);

function bnToNumberSafe(
  v: { toNumber?: () => number; toString(): string } | number | bigint,
): number {
  if (typeof v === "number") return v;
  if (typeof v === "bigint") return Number(v);
  if (typeof v.toNumber === "function") {
    try {
      return v.toNumber();
    } catch {
      return Number(v.toString());
    }
  }
  return Number(v.toString());
}

/** Compute accrued market state as the on-chain program sees it at `now`. */
export function marketState(m: MarketAccount, now = nowSecs()): MarketState {
  const endTs = bnToNumberSafe(m.endTs);
  const lastAccrualTs = bnToNumberSafe(m.lastAccrualTs);
  const lZero = i80f48ToNumber(m.lZero);
  const secondsLeft = Math.max(endTs - now, 0);
  const lEff = dynamicLiquidity(lZero, endTs, now);
  const lLast = dynamicLiquidity(lZero, endTs, lastAccrualTs);
  const scale = lLast > 0 ? lEff / lLast : 0;
  const x = i80f48ToNumber(m.reserveYes) * scale;
  const y = i80f48ToNumber(m.reserveNo) * scale;
  const winner = m.winningSide === 1 ? "yes" : m.winningSide === 2 ? "no" : null;
  const price = winner ? (winner === "yes" ? 1 : 0) : impliedProbability(x, y, lEff);
  return {
    x,
    y,
    lEff,
    lZero,
    price,
    secondsLeft,
    expired: secondsLeft === 0,
    resolved: m.resolved,
    winner,
  };
}

/** Construct a synthetic MarketState directly from price + L_eff (for modeling & tests). */
export function syntheticMarketState(
  price: number,
  lEff: number,
  secondsLeft = 86_400,
): MarketState {
  const clampedP = Math.min(Math.max(price, 1e-4), 1 - 1e-4);
  const z = ((): number => {
    // Use inverse CDF from reserves
    let lo = -10;
    let hi = 10;
    for (let i = 0; i < 80; i++) {
      const mid = 0.5 * (lo + hi);
      if (capitalPhi(mid) < clampedP) lo = mid;
      else hi = mid;
    }
    return 0.5 * (lo + hi);
  })();
  const x = lEff * pmAmmBase(-z);
  const y = lEff * pmAmmBase(z);
  const lZero = lEff / Math.sqrt(Math.max(secondsLeft, 1));
  return {
    x,
    y,
    lEff,
    lZero,
    price: impliedProbability(x, y, lEff),
    secondsLeft,
    expired: secondsLeft <= 0,
    resolved: false,
    winner: null,
  };
}

export interface SwapQuote {
  /** What the user receives, raw 6-dp micro-units (net of 2% USDC-leg fee). */
  out: number;
  /** Fee charged on the USDC leg, raw 6-dp micro-units (0 for YES<->NO). */
  fee: number;
  /** Effective execution ratio: out / amountIn. */
  avgPrice: number;
  /** YES price before swap. */
  priceBefore: number;
  /** YES price after swap. */
  priceAfter: number;
  /** Signed YES price shift in basis points: (priceAfter - priceBefore) * 10_000. */
  priceImpactBps: number;
  /** Post-swap YES reserve (raw 6-dp). */
  xAfter: number;
  /** Post-swap NO reserve (raw 6-dp). */
  yAfter: number;
}

interface CurveTransition {
  grossOut: number;
  xAfter: number;
  yAfter: number;
}

/** Gross curve transition for net curve input `dIn` (raw micro-units, after any input fee). */
function computeCurveTransition(
  s: Pick<MarketState, "x" | "y" | "lEff">,
  dir: SwapDirection,
  dIn: number,
): CurveTransition {
  const { x, y, lEff: L } = s;
  const clampZ = (z: number) => Math.max(-PM_AMM_Z_CLAMP, Math.min(PM_AMM_Z_CLAMP, z));
  switch (dir) {
    case "usdcToYes": {
      const yAfter = y + dIn;
      const xAfter = solveXFromY(yAfter, L);
      return { grossOut: dIn + (x - xAfter), xAfter, yAfter };
    }
    case "usdcToNo": {
      const xAfter = x + dIn;
      const yAfter = solveYFromX(xAfter, L);
      return { grossOut: dIn + (y - yAfter), xAfter, yAfter };
    }
    case "yesToUsdc": {
      const z = clampZ((y - x - dIn) / L);
      const yAfter = L * pmAmmBase(z);
      const grossOut = y - yAfter;
      const xAfter = x + dIn - grossOut;
      return { grossOut, xAfter, yAfter };
    }
    case "noToUsdc": {
      const z = clampZ((y - x + dIn) / L);
      const xAfter = L * pmAmmBase(-z);
      const grossOut = x - xAfter;
      const yAfter = y + dIn - grossOut;
      return { grossOut, xAfter, yAfter };
    }
    case "yesToNo": {
      const xAfter = x + dIn;
      const yAfter = solveYFromX(xAfter, L);
      return { grossOut: y - yAfter, xAfter, yAfter };
    }
    case "noToYes": {
      const yAfter = y + dIn;
      const xAfter = solveXFromY(yAfter, L);
      return { grossOut: x - xAfter, xAfter, yAfter };
    }
  }
}

/**
 * Exact swap quote from an already-accrued MarketState (all 6 directions, 2% USDC-leg fee).
 * `amountIn` is in raw 6-dp micro-units (e.g., 5_000_000 = 5 mUSDC or 5 outcome tokens).
 */
export function quoteSwapFromState(
  s: MarketState,
  direction: SwapDirection,
  amountIn: number,
): SwapQuote {
  if (s.resolved || s.expired) {
    throw new Error("market is resolved or expired: no swaps");
  }
  if (!Number.isFinite(amountIn) || amountIn < 0) {
    throw new RangeError(`amountIn must be a finite non-negative number, got ${amountIn}`);
  }
  if (amountIn === 0) {
    return {
      out: 0,
      fee: 0,
      avgPrice: 0,
      priceBefore: s.price,
      priceAfter: s.price,
      priceImpactBps: 0,
      xAfter: s.x,
      yAfter: s.y,
    };
  }

  const usdcIn = direction === "usdcToYes" || direction === "usdcToNo";
  const usdcOut = direction === "yesToUsdc" || direction === "noToUsdc";
  const feeIn = usdcIn ? Math.floor((amountIn * PM_AMM_FEE_BPS) / 10_000) : 0;
  const netIn = amountIn - feeIn;
  const { grossOut, xAfter, yAfter } = computeCurveTransition(s, direction, netIn);
  const gross = Math.max(Math.floor(grossOut), 0);
  const feeOut = usdcOut ? Math.floor((gross * PM_AMM_FEE_BPS) / 10_000) : 0;
  const out = Math.max(gross - feeOut, 0);
  const priceBefore = s.price;
  const priceAfter = impliedProbability(xAfter, yAfter, s.lEff);

  return {
    out,
    fee: feeIn + feeOut,
    avgPrice: amountIn > 0 ? out / amountIn : 0,
    priceBefore,
    priceAfter,
    priceImpactBps: (priceAfter - priceBefore) * 10_000,
    xAfter,
    yAfter,
  };
}

/**
 * Exact quote for `client.send.swap(market, direction, amountIn, minOutput)`.
 * Rescales stored reserves from `lastAccrualTs` to `now` before computing curve output.
 */
export function quoteSwap(
  m: MarketAccount,
  direction: SwapDirection,
  amountIn: number,
  now = nowSecs(),
): SwapQuote {
  return quoteSwapFromState(marketState(m, now), direction, amountIn);
}

/** Compute slippage-protected `minOutput` (default 100 bps = 1%). */
export function minOutput(q: Pick<SwapQuote, "out">, slippageBps = 100): number {
  return Math.floor((q.out * (10_000 - slippageBps)) / 10_000);
}

/**
 * Batch-read multiple markets in ONE RPC call per 100 PDAs (prevents public Devnet 429 limits).
 * Decodes each account defensively so one legacy/corrupt discriminator never breaks the batch.
 */
export async function fetchMarkets(
  client: PmAmmClient,
  pdas: PublicKey[],
): Promise<(MarketAccount | null)[]> {
  if (pdas.length === 0) return [];
  const conn = client.program.provider.connection;
  const coder = client.program.coder.accounts;
  const out: (MarketAccount | null)[] = [];
  for (let i = 0; i < pdas.length; i += 100) {
    const chunk = pdas.slice(i, i + 100);
    const infos = await conn.getMultipleAccountsInfo(chunk, "confirmed");
    for (const info of infos) {
      if (!info || info.data.length !== PM_AMM_MARKET_ACCOUNT_SIZE) {
        out.push(null);
        continue;
      }
      try {
        out.push(coder.decode("market", info.data) as MarketAccount);
      } catch {
        out.push(null);
      }
    }
  }
  return out;
}
