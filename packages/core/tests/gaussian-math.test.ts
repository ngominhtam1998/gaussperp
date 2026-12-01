import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { estimateSwapOutput } from "@pm-amm/sdk";
import {
  capitalPhi,
  compareAmmLvr,
  decodeMarketName,
  dynamicLiquidity,
  dynamicLpResidualSchedule,
  generateLvrComparisonCurve,
  i80f48ToNumber,
  impliedProbability,
  lZeroForPoolValue,
  marketState,
  minOutput,
  phi,
  phiInv,
  pmAmmInvariantResidual,
  pmAmmPoolValue,
  quoteSwapFromState,
  reservesFromPrice,
  solveXFromY,
  solveYFromX,
  syntheticMarketState,
  type SwapDirection,
} from "../src";

/** Deterministic Mulberry32 PRNG for reproducible fuzzing. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("gaussian-math & pm-amm-helpers", () => {
  it("computes phi(z) and capitalPhi(z) to high precision with exact symmetry", () => {
    assert.ok(Math.abs(phi(0) - 1 / Math.sqrt(2 * Math.PI)) < 1e-15);
    assert.ok(Math.abs(capitalPhi(0) - 0.5) < 1e-15);
    assert.ok(Math.abs(capitalPhi(1.959963984540054) - 0.975) < 1e-12);
    assert.ok(Math.abs(capitalPhi(-1.6448536269514722) - 0.05) < 1e-12);

    for (const z of [-6, -3.5, -1.25, -0.3, 0.3, 1.25, 3.5, 6]) {
      assert.ok(Math.abs(capitalPhi(z) + capitalPhi(-z) - 1) < 1e-14, `symmetry failed at z=${z}`);
      assert.ok(Math.abs(phi(z) - phi(-z)) < 1e-15);
    }
  });

  it("round-trips Phi(Phi^-1(p)) = p across (1e-8, 1 - 1e-8) to < 1e-12", () => {
    const probs = [1e-8, 1e-5, 0.001, 0.01, 0.02425, 0.1, 0.25, 0.5, 0.75, 0.9, 0.97575, 0.99, 0.999, 1 - 1e-5, 1 - 1e-8];
    for (const p of probs) {
      const z = phiInv(p);
      const back = capitalPhi(z);
      assert.ok(Math.abs(back - p) < 1e-12, `round-trip error ${Math.abs(back - p)} at p=${p}`);
    }
  });

  it("satisfies pm-AMM invariant F(x, y, L) = 0 and solveXFromY/solveYFromX inverse identity", () => {
    const L = 250_000_000;
    for (const p of [0.02, 0.1, 0.25, 0.5, 0.75, 0.9, 0.98]) {
      const { x, y } = reservesFromPrice(p, L);
      const residual = Math.abs(pmAmmInvariantResidual(x, y, L)) / L;
      assert.ok(residual < 1e-12, `residual=${residual} at p=${p}`);
      assert.ok(Math.abs(impliedProbability(x, y, L) - p) < 1e-12);
      assert.ok(Math.abs(solveXFromY(y, L) - x) / L < 1e-12);
      assert.ok(Math.abs(solveYFromX(x, L) - y) / L < 1e-12);
    }
  });

  it("1,000-run fuzz: preserves Gaussian pm-AMM invariant (< 1e-7) across all 6 swap directions", () => {
    const rand = mulberry32(20261201);
    const dirs: SwapDirection[] = [
      "usdcToYes",
      "usdcToNo",
      "yesToUsdc",
      "noToUsdc",
      "yesToNo",
      "noToYes",
    ];
    let maxRelResidual = 0;

    for (let i = 0; i < 1_000; i++) {
      const price = 0.05 + rand() * 0.90;
      const lEff = 5_000_000 + rand() * 500_000_000;
      const secs = 300 + Math.floor(rand() * 86_400 * 14);
      const state = syntheticMarketState(price, lEff, secs);
      const dir = dirs[i % dirs.length];
      // Choose realistic trade size (0.1% .. 35% of pool liquidity)
      const amountIn = Math.max(10_000, Math.floor(lEff * (0.001 + rand() * 0.35)));

      const q = quoteSwapFromState(state, dir, amountIn);
      assert.ok(q.out >= 0, `negative out at iter ${i}`);
      assert.ok(q.xAfter >= -1e-3 && q.yAfter >= -1e-3, `negative reserve at iter ${i}`);

      // Note: sells clamped at |z| = 5.9 intentionally deviate only if extreme; skip clamp-saturated points for invariant check
      const zAfter = (q.yAfter - q.xAfter) / lEff;
      if (Math.abs(zAfter) < 5.85) {
        const relRes = Math.abs(pmAmmInvariantResidual(q.xAfter, q.yAfter, lEff)) / lEff;
        if (relRes > maxRelResidual) maxRelResidual = relRes;
        assert.ok(relRes < 1e-7, `invariant drift ${relRes} at iter ${i} dir=${dir}`);
      }

      // Directionality checks
      if (dir === "usdcToYes" || dir === "noToYes") {
        assert.ok(q.priceAfter >= q.priceBefore - 1e-12, `YES buy should not lower YES price`);
      } else if (dir === "usdcToNo" || dir === "yesToNo") {
        assert.ok(q.priceAfter <= q.priceBefore + 1e-12, `NO buy should not raise YES price`);
      }
    }
    assert.ok(maxRelResidual < 1e-9, `max relative residual was ${maxRelResidual}`);
  });

  it("matches @pm-amm/sdk/math estimateSwapOutput within < 0.01% on fee-adjusted buys", () => {
    const state = syntheticMarketState(0.42, 120_000_000, 86_400);
    for (const [dir, side] of [
      ["usdcToYes", "yes"],
      ["usdcToNo", "no"],
    ] as const) {
      for (const amountIn of [1_000_000, 5_000_000, 25_000_000]) {
        const ourQuote = quoteSwapFromState(state, dir, amountIn);
        const feeIn = Math.floor((amountIn * 200) / 10_000);
        const sdkQuote = estimateSwapOutput(state.x, state.y, state.lEff, amountIn - feeIn, side);
        const relDiff = Math.abs(ourQuote.out - Math.floor(sdkQuote.output)) / sdkQuote.output;
        assert.ok(relDiff < 1e-4, `parity diff ${relDiff} > 0.01% for ${dir} amt=${amountIn}`);
      }
    }
  });

  it("enforces exact 2% fee on USDC legs and 0% fee on YES<->NO swaps", () => {
    const state = syntheticMarketState(0.5, 100_000_000, 3600);
    const buyYes = quoteSwapFromState(state, "usdcToYes", 10_000_000);
    assert.equal(buyYes.fee, 200_000);

    const buyNo = quoteSwapFromState(state, "usdcToNo", 10_000_000);
    assert.equal(buyNo.fee, 200_000);

    const sellYes = quoteSwapFromState(state, "yesToUsdc", 10_000_000);
    assert.ok(sellYes.fee > 0);
    assert.ok(Math.abs(sellYes.fee / (sellYes.out + sellYes.fee) - 0.02) < 0.001);

    const y2n = quoteSwapFromState(state, "yesToNo", 10_000_000);
    assert.equal(y2n.fee, 0);

    const n2y = quoteSwapFromState(state, "noToYes", 10_000_000);
    assert.equal(n2y.fee, 0);

    assert.equal(minOutput(buyYes, 100), Math.floor((buyYes.out * 9900) / 10_000));
  });

  it("rescales stale lastAccrualTs reserves properly in marketState()", () => {
    const endTs = 1_800_086_400;
    const lastAccrualTs = endTs - 86_400; // 24h left at last accrual
    const now = endTs - 21_600; // 6h left now => L_eff halves (sqrt(6/24) = 0.5)
    const lZero = 1_000_000; // raw units / sqrt(s)
    const lLast = dynamicLiquidity(lZero, endTs, lastAccrualTs);
    const { x: xLast, y: yLast } = reservesFromPrice(0.6, lLast);

    const toQ48 = (v: number) => BigInt(Math.round(v)) * (1n << 48n);
    const mockAccount = {
      endTs: { toNumber: () => endTs },
      lastAccrualTs: { toNumber: () => lastAccrualTs },
      lZero: toQ48(lZero),
      reserveYes: toQ48(xLast),
      reserveNo: toQ48(yLast),
      resolved: false,
      winningSide: 0,
    } as unknown as Parameters<typeof marketState>[0];

    const s = marketState(mockAccount, now);
    // Reserves must be scaled by exact 0.5 while price remains invariant at 0.60!
    assert.ok(Math.abs(s.x / xLast - 0.5) < 1e-4);
    assert.ok(Math.abs(s.y / yLast - 0.5) < 1e-4);
    assert.ok(Math.abs(s.price - 0.6) < 1e-6);
    assert.equal(s.secondsLeft, 21_600);
  });

  it("proves Dynamic pm-AMM has strictly UNIFORM fractional LVR across P in [0.05, 0.95] while CPMM explodes at wings", () => {
    const curve = generateLvrComparisonCurve(86_400 * 7, 1000, 37, 0.05, 0.95);
    const pmLvrs = curve.map((c) => c.pmAmmLvrPctPerDay);
    const pmSpread = Math.max(...pmLvrs) - Math.min(...pmLvrs);
    assert.ok(pmSpread < 1e-10, `pm-AMM LVR should be uniform, spread=${pmSpread}`);

    const center = compareAmmLvr(0.5, 86_400 * 7, 1000);
    const wing = compareAmmLvr(0.05, 86_400 * 7, 1000);
    const extremeWing = compareAmmLvr(0.01, 86_400 * 7, 1000);

    // CPMM LVR rises drastically toward wings compared to center and exceeds pm-AMM
    assert.ok(wing.cpmmLvrPctPerDay > center.cpmmLvrPctPerDay * 1.8);
    assert.ok(wing.cpmmLvrPctPerDay > wing.pmAmmLvrPctPerDay);
    assert.ok(extremeWing.cpmmToPmAmmRatio > 1.8);

    // LMSR is also non-uniform between 0.50 and 0.05
    assert.ok(Math.abs(wing.lmsrLvrPctPerDay - center.lmsrLvrPctPerDay) > 1.0);
  });

  it("proves continuous dC_t LP withdrawal preserves exactly 50% expected terminal wealth vs 0% static", () => {
    const sched = dynamicLpResidualSchedule(1000, 86_400, 20);
    const start = sched[0];
    const mid = sched[10];
    const end = sched[sched.length - 1];

    assert.equal(start.expectedDynamicTotalWealth, 1000);
    assert.equal(start.expectedWithdrawnResiduals, 0);

    // Halfway: active = 500, withdrawn = 250, total = 750
    assert.ok(Math.abs(mid.expectedActivePoolValue - 500) < 1e-9);
    assert.ok(Math.abs(mid.expectedWithdrawnResiduals - 250) < 1e-9);
    assert.ok(Math.abs(mid.expectedDynamicTotalWealth - 750) < 1e-9);

    // Expiry: active = 0, withdrawn = 500 (50%!), static = 0 (100% LVR loss)
    assert.ok(Math.abs(end.expectedActivePoolValue) < 1e-9);
    assert.ok(Math.abs(end.expectedWithdrawnResiduals - 500) < 1e-9);
    assert.ok(Math.abs(end.expectedDynamicTotalWealth - 500) < 1e-9);
    assert.ok(Math.abs(end.expectedStaticPoolWealth) < 1e-9);
  });

  it("round-trips lZeroForPoolValue and pmAmmPoolValue accurately", () => {
    const l0 = lZeroForPoolValue(500, 0.35, 86_400);
    const lEff = dynamicLiquidity(l0, 86_400, 0);
    const v = pmAmmPoolValue(0.35, lEff);
    assert.ok(Math.abs(v - 500) < 1e-9);
  });

  it("preserves precision in i80f48ToNumber for values exceeding 2^53 and decodes fixed UTF-8 names", () => {
    const raw = (1_500_000_000n << 48n) + (1n << 47n); // 1.5e9 + 0.5 (raw > 4.2e23 >> 2^53)
    const decoded = i80f48ToNumber(raw);
    assert.ok(Math.abs(decoded - 1_500_000_000.5) < 1e-4);

    const nameBytes = Array.from(Buffer.from("[GP] SOL > $75\0\0\0\0"));
    assert.equal(decodeMarketName(nameBytes), "[GP] SOL > $75");
  });

  it("rejects swaps on expired or resolved markets and enforces Z_CLAMP safely on massive sells", () => {
    const expired = { ...syntheticMarketState(0.5, 50_000_000, 100), expired: true, secondsLeft: 0 };
    assert.throws(() => quoteSwapFromState(expired, "usdcToYes", 1_000_000), /resolved or expired/);

    const resolved = { ...syntheticMarketState(0.5, 50_000_000, 100), resolved: true, winner: "yes" as const };
    assert.throws(() => quoteSwapFromState(resolved, "yesToUsdc", 1_000_000), /resolved or expired/);

    // Massive sell beyond z = -5.9 clamp should return finite non-negative output without NaN
    const live = syntheticMarketState(0.5, 10_000_000, 3600);
    const hugeYesSell = quoteSwapFromState(live, "yesToUsdc", 1_000_000_000);
    assert.ok(Number.isFinite(hugeYesSell.out) && hugeYesSell.out > 0 && hugeYesSell.out < live.y);
    const hugeNoSell = quoteSwapFromState(live, "noToUsdc", 1_000_000_000);
    assert.ok(Number.isFinite(hugeNoSell.out) && hugeNoSell.out > 0 && hugeNoSell.out < live.x);
  });

  it("clamps dynamicLiquidity cleanly at t >= endTs so L_eff never collapses to 0 or NaN", () => {
    assert.equal(dynamicLiquidity(123.45, 1000, 1000), 123.45);
    assert.equal(dynamicLiquidity(123.45, 1000, 2000), 123.45);
  });
});
