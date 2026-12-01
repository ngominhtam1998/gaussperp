import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  analyzePerpHedge,
  barrierTouchProbability,
  computeLiquidationMetrics,
  gaussianDigitalProbability,
  quoteSwapFromState,
  syntheticMarketState,
  USDC_SCALE,
} from "../src";

describe("perp-hedge quantitative engine", () => {
  it("computes exact LONG and SHORT perpetual liquidation prices and margins", () => {
    const longPos = computeLiquidationMetrics({
      asset: "SOL",
      side: "long",
      notionalUsd: 10_000,
      leverage: 10,
      entryPrice: 100,
      maintenanceMarginRate: 0.005,
      annualVol: 0.8,
    });
    // Long 10x, 0.5% mmr => P_liq = 100 * (1 - 0.10 + 0.005) = 90.50
    assert.ok(Math.abs(longPos.liquidationPrice - 90.5) < 1e-9);
    assert.equal(longPos.initialMarginUsd, 1000);
    assert.equal(longPos.maintenanceMarginUsd, 50);
    assert.equal(longPos.lossAtLiquidationUsd, 950);
    assert.ok(Math.abs(longPos.distanceToLiqPct - 0.095) < 1e-9);
    assert.equal(longPos.isLiquidated, false);

    const shortPos = computeLiquidationMetrics({
      asset: "BTC",
      side: "short",
      notionalUsd: 20_000,
      leverage: 20,
      entryPrice: 60_000,
      maintenanceMarginRate: 0.005,
      annualVol: 0.6,
    });
    // Short 20x, 0.5% mmr => P_liq = 60_000 * (1 + 0.05 - 0.005) = 62_700
    assert.ok(Math.abs(shortPos.liquidationPrice - 62_700) < 1e-6);
    assert.equal(shortPos.initialMarginUsd, 1000);
    assert.equal(shortPos.isLiquidated, false);
  });

  it("flags already-liquidated positions and validates invalid leverage/margin inputs", () => {
    const liq = computeLiquidationMetrics({
      asset: "SOL",
      side: "long",
      notionalUsd: 5_000,
      leverage: 10,
      entryPrice: 100,
      spotPrice: 89,
      annualVol: 0.8,
    });
    assert.equal(liq.isLiquidated, true);
    assert.equal(liq.distanceToLiqPct, 0);

    assert.throws(() =>
      computeLiquidationMetrics({
        asset: "SOL",
        side: "long",
        notionalUsd: 1000,
        leverage: 0.5,
        entryPrice: 100,
        annualVol: 0.8,
      }),
    );
    assert.throws(() =>
      computeLiquidationMetrics({
        asset: "SOL",
        side: "long",
        notionalUsd: 1000,
        leverage: 50,
        entryPrice: 100,
        maintenanceMarginRate: 0.025, // >= 1/50 = 0.02
        annualVol: 0.8,
      }),
    );
  });

  it("computes Black-Scholes/Gaussian digital probabilities with complementarity and horizon limits", () => {
    const pAbove = gaussianDigitalProbability(75, 80, 86_400, 0.85, "above", 0.1);
    const pBelow = gaussianDigitalProbability(75, 80, 86_400, 0.85, "below", 0.1);
    assert.ok(Math.abs(pAbove + pBelow - 1) < 1e-14);
    assert.ok(pAbove > 0 && pAbove < 0.5);

    // At expiry, digital settles strictly 1 or 0
    assert.equal(gaussianDigitalProbability(75, 70, 0, 0.8, "above"), 1);
    assert.equal(gaussianDigitalProbability(75, 80, 0, 0.8, "above"), 0);
    assert.equal(gaussianDigitalProbability(75, 80, 0, 0.8, "below"), 1);
  });

  it("satisfies GBM reflection principle: intraday barrier-touch probability exceeds terminal probability", () => {
    const spot = 75;
    const liq = 68;
    const horizon = 86_400 * 3;
    const vol = 0.85;
    const pTerminal = gaussianDigitalProbability(spot, liq, horizon, vol, "below", 0);
    const pTouch = barrierTouchProbability(spot, liq, horizon, vol, "below", 0);
    // By reflection principle, touching before T is roughly ~2x finishing below barrier at T
    assert.ok(pTouch > pTerminal * 1.7, `expected pTouch (${pTouch}) >> pTerminal (${pTerminal})`);
    assert.ok(pTouch < 1);
    // Already breached => 1
    assert.equal(barrierTouchProbability(65, 68, horizon, vol, "below", 0), 1);
    assert.equal(barrierTouchProbability(85, 80, horizon, vol, "above", 0), 1);
  });

  it("maps protective hedge direction cleanly across all 4 (side x marketDirection) combinations", () => {
    const basePos = {
      asset: "SOL" as const,
      notionalUsd: 10_000,
      leverage: 10,
      entryPrice: 75,
      annualVol: 0.8,
    };
    assert.equal(
      analyzePerpHedge({ ...basePos, side: "long" }, { strikePrice: 70, horizonSecs: 86_400, marketDirection: "above", ammYesPrice: 0.8 }).hedgeSwapDirection,
      "usdcToNo",
    );
    assert.equal(
      analyzePerpHedge({ ...basePos, side: "long" }, { strikePrice: 70, horizonSecs: 86_400, marketDirection: "below", ammYesPrice: 0.2 }).hedgeSwapDirection,
      "usdcToYes",
    );
    assert.equal(
      analyzePerpHedge({ ...basePos, side: "short" }, { strikePrice: 80, horizonSecs: 86_400, marketDirection: "above", ammYesPrice: 0.2 }).hedgeSwapDirection,
      "usdcToYes",
    );
    assert.equal(
      analyzePerpHedge({ ...basePos, side: "short" }, { strikePrice: 80, horizonSecs: 86_400, marketDirection: "below", ammYesPrice: 0.8 }).hedgeSwapDirection,
      "usdcToNo",
    );
  });

  it("computes liquidation-free effective leverage M_eff = 1/P_amm and skew edge bps", () => {
    const res = analyzePerpHedge(
      {
        asset: "SOL",
        side: "short",
        notionalUsd: 10_000,
        leverage: 10,
        entryPrice: 72,
        annualVol: 0.9,
      },
      {
        strikePrice: 78,
        horizonSecs: 86_400 * 2,
        marketDirection: "above",
        ammYesPrice: 0.125,
      },
    );
    assert.ok(Math.abs(res.effectiveLeverage - 8.0) < 1e-9);
    assert.ok(Math.abs(res.skewEdgeBps - (res.fairHedgeProb - 0.125) * 10_000) < 1e-6);
    assert.ok(res.memoPayload.startsWith("GAUSSPERP_HEDGE|SOL|SHORT|10.0x|"));
  });

  it("solves fee-aware analytic hedge sizing accurately when no pool state is provided", () => {
    const res = analyzePerpHedge(
      {
        asset: "ETH",
        side: "long",
        notionalUsd: 5_000,
        leverage: 5, // initial margin = $1,000
        entryPrice: 1800,
        annualVol: 0.7,
      },
      {
        strikePrice: 1650,
        horizonSecs: 86_400,
        marketDirection: "above",
        ammYesPrice: 0.8, // NO price = 0.20
      },
    );
    // Gross cover: 1000 * 0.20 / 0.98 = 204.081633 mUSDC -> payout = 1000 mUSDC
    assert.ok(Math.abs(res.optimalHedgeUsdc - 1000 * 0.2 / 0.98) < 1e-6);
    assert.ok(Math.abs(res.expectedHedgePayoutUsd - 1000) < 1e-6);
    // Net full cover: 1000 * 0.20 / (0.98 - 0.20) = 256.410256 mUSDC
    assert.ok(res.netFullCoverHedgeUsdc !== null);
    assert.ok(Math.abs(res.netFullCoverHedgeUsdc! - (1000 * 0.2) / 0.78) < 1e-6);
  });

  it("solves exact curve-impacted hedge notional against accrued pm-AMM MarketState", () => {
    const state = syntheticMarketState(0.78, 80_000_000, 86_400); // ~$32M micro = $32k pool depth? Actually L=80 USDC -> $8000 if 8e9
    const deepState = syntheticMarketState(0.78, 8_000_000_000, 86_400); // 8,000 USDC L_eff
    const res = analyzePerpHedge(
      {
        asset: "SOL",
        side: "long",
        notionalUsd: 5_000,
        leverage: 10, // $500 margin to hedge
        entryPrice: 73,
        annualVol: 0.85,
      },
      {
        strikePrice: 68,
        horizonSecs: 86_400,
        marketDirection: "above",
        ammYesPrice: deepState.price,
        marketState: deepState,
      },
    );
    // Verify executing `optimalHedgeUsdc` on the real curve produces >= $500 payout!
    const exec = quoteSwapFromState(
      deepState,
      res.hedgeSwapDirection,
      Math.round(res.optimalHedgeUsdc * USDC_SCALE),
    );
    assert.ok(exec.out >= 500 * USDC_SCALE - 5, `payout ${exec.out} < target 500 USDC`);
    assert.ok(res.postHedgeYesPrice < deepState.price, "buying NO must push YES price down");

    // Verify netFullCoverHedgeUsdc yields net profit >= $500 when attainable
    assert.ok(res.netFullCoverHedgeUsdc !== null);
    const netIn = Math.round(res.netFullCoverHedgeUsdc! * USDC_SCALE);
    const netExec = quoteSwapFromState(deepState, res.hedgeSwapDirection, netIn);
    assert.ok(netExec.out - netIn >= 500 * USDC_SCALE - 5);

    // Ensure shallow state still computes valid optimalHedgeUsdc cleanly
    const shallowRes = analyzePerpHedge(
      {
        asset: "SOL",
        side: "long",
        notionalUsd: 500,
        leverage: 10,
        entryPrice: 73,
        annualVol: 0.85,
      },
      {
        strikePrice: 68,
        horizonSecs: 86_400,
        marketDirection: "above",
        ammYesPrice: state.price,
        marketState: state,
      },
    );
    assert.ok(shallowRes.optimalHedgeUsdc > 0);
  });
});
