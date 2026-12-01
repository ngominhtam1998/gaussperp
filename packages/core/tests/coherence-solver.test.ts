import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  capitalPhi,
  solveCoherencePlan,
  solveUnityScoreShift,
  syntheticMarketState,
  USDC_SCALE,
} from "../src";

function makeLadder(prices: number[], lEff = 500_000_000) {
  return prices.map((p, idx) => ({
    legIndex: idx,
    label: `Bucket ${idx}`,
    state: syntheticMarketState(p, lEff, 86_400),
  }));
}

describe("coherence-solver multi-outcome arbitrage & rebalancing", () => {
  it("reports coherent when sum(P_i) is within threshold of 1.0", () => {
    const legs = makeLadder([0.22, 0.28, 0.30, 0.20]);
    const plan = solveCoherencePlan(legs, { mode: "risk_free_arb" });
    assert.equal(plan.regime, "coherent");
    assert.equal(plan.actionable, false);
    assert.equal(plan.trades.length, 0);
    assert.ok(Math.abs(plan.sumProbBefore - 1.0) < 1e-6);
  });

  it("solves strictly profitable risk-free YES basket arb when sum(P_i) < 0.98", () => {
    // sum(P) = 0.82 -> buying 1 YES on every leg costs ~0.82/0.98 = 0.8367 for guaranteed $1.00!
    const legs = makeLadder([0.15, 0.22, 0.25, 0.20], 500_000_000);
    const plan = solveCoherencePlan(legs, { mode: "risk_free_arb" });
    assert.equal(plan.regime, "underpriced_yes");
    assert.equal(plan.actionable, true);
    assert.equal(plan.trades.length, 4);
    assert.ok(plan.trades.every((t) => t.direction === "usdcToYes"));
    assert.ok(plan.guaranteedProfitMicro > 0, `expected profit > 0, got ${plan.guaranteedProfitMicro}`);
    assert.ok(plan.guaranteedPayoutMicro > plan.totalCostMicro);
    assert.ok(plan.guaranteedRoiBps > 100);
    // At optimum, sum(P_after) converges right to 1 - 0.02 = 0.98!
    assert.ok(Math.abs(plan.sumProbAfter - 0.98) < 0.005, `sumProbAfter=${plan.sumProbAfter}`);
  });

  it("solves strictly profitable risk-free NO basket arb when sum(P_i) > 1 + 0.02*(n-1)", () => {
    // 4 legs: need sum(P) > 1.06 for guaranteed (3*Q - cost) > 0
    const legs = makeLadder([0.32, 0.35, 0.33, 0.24], 500_000_000); // sum = 1.24
    const plan = solveCoherencePlan(legs, { mode: "risk_free_arb" });
    assert.equal(plan.regime, "overpriced_yes");
    assert.equal(plan.actionable, true);
    assert.equal(plan.trades.length, 4);
    assert.ok(plan.trades.every((t) => t.direction === "usdcToNo"));
    assert.ok(plan.guaranteedProfitMicro > 0, `expected profit > 0, got ${plan.guaranteedProfitMicro}`);
    // At optimum for n=4 NO basket, sum(P_after) converges to 1 + 0.02*3 = 1.06!
    assert.ok(Math.abs(plan.sumProbAfter - 1.06) < 0.01, `sumProbAfter=${plan.sumProbAfter}`);
  });

  it("refuses unprofitable trades inside the 2% swap-fee deadband in risk_free_arb mode", () => {
    const slightlyUnder = makeLadder([0.245, 0.245, 0.25, 0.25]); // sum = 0.99 (inside 0.98..1.00)
    const p1 = solveCoherencePlan(slightlyUnder, { mode: "risk_free_arb" });
    assert.equal(p1.actionable, false);
    assert.match(p1.reason, /deadband/i);

    const slightlyOver = makeLadder([0.26, 0.26, 0.26, 0.25]); // sum = 1.03 (inside 1.00..1.06)
    const p2 = solveCoherencePlan(slightlyOver, { mode: "risk_free_arb" });
    assert.equal(p2.actionable, false);
    assert.match(p2.reason, /deadband/i);
  });

  it("restores exact sum(P_i) = 1.0000 in restore_unity mode for both overpriced and underpriced ladders", () => {
    const over = makeLadder([0.35, 0.32, 0.28, 0.23], 300_000_000); // sum = 1.18
    const pOver = solveCoherencePlan(over, { mode: "restore_unity" });
    assert.equal(pOver.actionable, true);
    assert.ok(pOver.trades.every((t) => t.direction === "usdcToNo"));
    assert.ok(Math.abs(pOver.sumProbAfter - 1.0) < 1e-4, `sumProbAfter=${pOver.sumProbAfter}`);

    const under = makeLadder([0.16, 0.21, 0.24, 0.19], 300_000_000); // sum = 0.80
    const pUnder = solveCoherencePlan(under, { mode: "restore_unity" });
    assert.equal(pUnder.actionable, true);
    assert.ok(pUnder.trades.every((t) => t.direction === "usdcToYes"));
    assert.ok(Math.abs(pUnder.sumProbAfter - 1.0) < 1e-4, `sumProbAfter=${pUnder.sumProbAfter}`);
  });

  it("100-run fuzz: Newton-Raphson solveUnityScoreShift converges to |sum(Phi(u+lambda)) - 1| < 1e-10", () => {
    let seed = 42;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let run = 0; run < 100; run++) {
      const n = 2 + (run % 11); // 2..12 legs
      const u = Array.from({ length: n }, () => -2.2 + rand() * 4.4);
      const lambda = solveUnityScoreShift(u);
      const sum = u.reduce((acc, ui) => acc + capitalPhi(ui + lambda), 0);
      assert.ok(Math.abs(sum - 1.0) < 1e-10, `run=${run} n=${n} sum=${sum}`);
    }
  });

  it("respects maxTotalBudgetMicro cap strictly in both modes", () => {
    const cap = 15 * USDC_SCALE;
    const legs = makeLadder([0.12, 0.18, 0.20, 0.16], 500_000_000); // sum = 0.66
    const pArb = solveCoherencePlan(legs, { mode: "risk_free_arb", maxTotalBudgetMicro: cap });
    assert.equal(pArb.actionable, true);
    assert.ok(pArb.totalCostMicro <= cap, `cost ${pArb.totalCostMicro} > cap ${cap}`);

    const pUnity = solveCoherencePlan(legs, { mode: "restore_unity", maxTotalBudgetMicro: cap });
    assert.equal(pUnity.actionable, true);
    assert.ok(pUnity.totalCostMicro <= cap, `cost ${pUnity.totalCostMicro} > cap ${cap}`);
  });

  it("blocks execution if any leg in the group is expired or resolved", () => {
    const legs = makeLadder([0.15, 0.20, 0.20, 0.20]);
    legs[2].state = { ...legs[2].state, expired: true, secondsLeft: 0 };
    const plan = solveCoherencePlan(legs, { mode: "restore_unity" });
    assert.equal(plan.actionable, false);
    assert.match(plan.reason, /expired|resolved/i);
  });

  it("throws on fewer than 2 legs", () => {
    assert.throws(() => solveCoherencePlan(makeLadder([0.5])), /at least 2/);
  });
});
