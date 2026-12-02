import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  computeTerminalPayoffCurve,
  fetchBinancePerpKlines,
  parseBinanceKlines,
  simulateWickOutBacktest,
  type OhlcvCandle,
} from "../src";

function makeCandles(rows: Array<[number, number, number, number]>): OhlcvCandle[] {
  const start = 1_796_000_000_000;
  return rows.map(([o, h, l, c], idx) => ({
    openTimeMs: start + idx * 3_600_000,
    closeTimeMs: start + (idx + 1) * 3_600_000 - 1,
    open: o,
    high: h,
    low: l,
    close: c,
    volume: 100_000,
  }));
}

describe("72h wick-out backtester & terminal payoff stress-test", () => {
  it("parses valid Binance Futures 1h klines and rejects malformed payloads", () => {
    const raw = [
      [1796169600000, "72.43", "72.62", "72.27", "72.55", "519433.60", 1796173199999, "37624496", 51031],
      [1796173200000, "72.56", "72.58", "72.19", "72.30", "196832.06", 1796176799999, "14243828", 25710],
    ];
    const parsed = parseBinanceKlines(raw);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].open, 72.43);
    assert.equal(parsed[0].high, 72.62);
    assert.equal(parsed[0].low, 72.27);
    assert.equal(parsed[1].close, 72.3);

    assert.throws(() => parseBinanceKlines([]), /non-empty/);
    assert.throws(() => parseBinanceKlines("bad"), /non-empty/);
    assert.throws(() => parseBinanceKlines([[1, "70", "68"]]), /Malformed/);
    // High < Low must be rejected
    assert.throws(
      () => parseBinanceKlines([[1796169600000, "72", "70", "73", "71", "100", 1796173199999]]),
      /Invalid OHLCV/,
    );
    // Negative / zero price must be rejected
    assert.throws(
      () => parseBinanceKlines([[1796169600000, "0", "72", "70", "71", "100", 1796173199999]]),
      /Invalid OHLCV/,
    );
  });

  it("computes 41-point terminal payoff curve showing unhedged cliff vs binary hedge cushion", () => {
    // 10x LONG $10k at $100 -> IM = $1,000, liq = $90.50
    // Binary market "SOL > $92" (NO protects downside): cost $220, payout $1,000
    const curve = computeTerminalPayoffCurve({
      side: "long",
      entryPrice: 100,
      notionalUsd: 10_000,
      leverage: 10,
      maintenanceMarginRate: 0.005,
      strikePrice: 92,
      marketDirection: "above",
      hedgeSide: "no",
      hedgeCostUsdc: 220,
      payoutTokens: 1_000,
    });

    assert.equal(curve.points.length, 41);
    assert.ok(Math.abs(curve.liquidationPrice - 90.5) < 1e-9);
    assert.equal(curve.initialMarginUsd, 1_000);
    // First point (-25% -> $75): liquidated, unhedged = -$1,000, hedged = -$1,000 - $220 + $1,000 = -$220
    const crashPt = curve.points[0];
    assert.ok(Math.abs(crashPt.spot - 75) < 1e-9);
    assert.equal(crashPt.isLiquidated, true);
    assert.equal(crashPt.binaryTriggers, true);
    assert.equal(crashPt.unhedgedPnlUsd, -1_000);
    assert.equal(crashPt.hedgedPnlUsd, -220);

    // Midpoint (0% -> $100): not liquidated, unhedged = $0, hedged = -$220
    const flatPt = curve.points[20];
    assert.ok(Math.abs(flatPt.spot - 100) < 1e-9);
    assert.equal(flatPt.isLiquidated, false);
    assert.equal(flatPt.binaryTriggers, false);
    assert.equal(flatPt.unhedgedPnlUsd, 0);
    assert.equal(flatPt.hedgedPnlUsd, -220);

    // Rally (+25% -> $125): unhedged = +$2,500, hedged = +$2,280
    const rallyPt = curve.points[40];
    assert.ok(Math.abs(rallyPt.spot - 125) < 1e-9);
    assert.equal(rallyPt.unhedgedPnlUsd, 2_500);
    assert.equal(rallyPt.hedgedPnlUsd, 2_280);
  });

  it("detects intraday wick-out liquidation and quantifies exact hedge drawdown saved", () => {
    // 20x LONG $10k at $100 -> IM = $500, MMR = 0.5% -> liqPrice = $95.50
    // Candle 1 dips wick to $95.20 (liquidates unhedged LONG!), closes at $94.00 below strike $96
    const candles = makeCandles([
      [100.0, 101.0, 99.2, 99.5],
      [99.5, 99.8, 95.2, 96.4], // wick hits 95.2 <= 95.50 -> LIQUIDATED
      [96.4, 96.8, 93.8, 94.0], // settles below $96 strike -> hedge pays out
    ]);

    const res = simulateWickOutBacktest(candles, {
      side: "long",
      notionalUsd: 10_000,
      leverage: 20,
      maintenanceMarginRate: 0.005,
      fundingRateApr: 0,
      strikePrice: 96,
      marketDirection: "above",
      hedgeSide: "no",
      hedgeCostUsdc: 120,
      payoutTokens: 500,
    });

    assert.equal(res.unhedgedLiquidated, true);
    assert.equal(res.liquidationCandleIndex, 1);
    assert.equal(res.liquidationTimeMs, candles[1].openTimeMs);
    assert.equal(res.worstWickPrice, 95.2 > 93.8 ? 93.8 : 95.2);
    assert.equal(res.hedgePaidOut, true);
    assert.equal(res.unhedgedFinalPnlUsd, -500);
    // Hedged recovers +$500 payout - $120 cost -> final -$120, saving $380 drawdown!
    assert.equal(res.hedgedFinalPnlUsd, -120);
    assert.equal(res.drawdownSavedUsd, 380);
    assert.equal(res.points.length, 3);
    assert.equal(res.points[0].isLiquidated, false);
    assert.equal(res.points[1].liquidatedAtCandle, true);
    assert.equal(res.points[2].isLiquidated, true);
  });

  it("accounts for short wick-outs, funding/borrow drag, and anchorToEntry scaling", () => {
    // Short 20x $10k at $100 -> IM = $500, base liq = $104.50
    // High wick of 104.45 survives at 0% borrow, but with heavy borrow drag gets liquidated
    const candles = makeCandles([
      [50.0, 50.5, 49.8, 50.2],
      [50.2, 52.225, 50.1, 52.0], // scaled x2 -> high = 104.45, close = 104.0
    ]);

    const noDrag = simulateWickOutBacktest(candles, {
      side: "short",
      notionalUsd: 10_000,
      leverage: 20,
      entryPrice: 100,
      anchorToEntry: true,
      maintenanceMarginRate: 0.005,
      fundingRateApr: 0,
      strikePrice: 103,
      marketDirection: "above",
      hedgeSide: "yes",
      hedgeCostUsdc: 100,
      payoutTokens: 500,
    });
    assert.equal(noDrag.unhedgedLiquidated, false);
    assert.equal(noDrag.hedgePaidOut, true);
    assert.ok(Math.abs(noDrag.drawdownSavedUsd - 400) < 1e-6);

    // High borrow drag (~1000% APR over 2 hours ~ $22.83 drag) pushes effective liq below 104.45
    const withDrag = simulateWickOutBacktest(candles, {
      side: "short",
      notionalUsd: 10_000,
      leverage: 20,
      entryPrice: 100,
      anchorToEntry: true,
      maintenanceMarginRate: 0.005,
      fundingRateApr: 10.0,
      fundingIsBorrowCost: true,
      strikePrice: 103,
      marketDirection: "above",
      hedgeSide: "yes",
      hedgeCostUsdc: 100,
      payoutTokens: 500,
    });
    assert.equal(withDrag.unhedgedLiquidated, true);
    assert.equal(withDrag.liquidationCandleIndex, 1);
  });

  it("fetchBinancePerpKlines fetches and parses live-shaped klines cleanly", async () => {
    let seenUrl = "";
    const mockFetch: typeof fetch = async (input) => {
      seenUrl = String(input);
      return new Response(
        JSON.stringify([
          [1796169600000, "72.43", "72.62", "72.27", "72.55", "519433.60", 1796173199999],
          [1796173200000, "72.56", "72.58", "72.19", "72.30", "196832.06", 1796176799999],
        ]),
        { status: 200 },
      );
    };

    const klines = await fetchBinancePerpKlines("SOL", 72, { fetchFn: mockFetch });
    assert.ok(seenUrl.includes("symbol=SOLUSDT"));
    assert.ok(seenUrl.includes("interval=1h"));
    assert.ok(seenUrl.includes("limit=72"));
    assert.equal(klines.length, 2);
  });
});
