"use strict";

/**
 * GaussPerp Autonomous Multi-Outcome Coherence Arbitrage & Rebalance Keeper.
 *
 * Solves $PREDICT §7 Open Problem ("Multi-outcome probability drift sum(P_i) != 1"):
 *  - Batch-reads all leg markets of each multi-outcome group in ONE RPC call
 *  - Runs `@gaussperp/core` Newton-Raphson `solveCoherencePlan()`
 *  - Executes real atomic [ComputeBudget + Dual ATAs + SPL Memo + swap] trades on Devnet
 *  - Verifies post-rebalance `sumP_before -> sumP_after` convergence on-chain
 *
 * Usage:
 *   node coherence-keeper.cjs [--mode restore_unity|risk_free_arb] [--max-budget 25] [--dry-run]
 *   node coherence-keeper.cjs --group <GROUP_PDA> [--mode restore_unity] [--dry-run]
 */
const { PublicKey } = require("@solana/web3.js");
const core = require("@gaussperp/core");
const {
  MARKETS_CONFIG_PATH,
  createDevnetContext,
  getChainUnixTime,
  readJsonSafe,
  sendAtomicSwapWithMemo,
  sleep,
  withRetry,
} = require("./lib/devnet.cjs");

function getArg(flag, fallback = null) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function rebalanceGroup({ client, connection, provider, keypair, groupPda, legEntries, mode, maxBudgetUsdc, dryRun }) {
  const pdas = legEntries.map((l) => new PublicKey(l.marketPda));
  const accounts = await withRetry(() => core.fetchMarkets(client, pdas), `fetchMarkets(${groupPda})`);
  const chainNow = await getChainUnixTime(connection);

  const solverLegs = [];
  for (let i = 0; i < legEntries.length; i++) {
    const acct = accounts[i];
    if (!acct) throw new Error(`Leg market missing on-chain: ${legEntries[i].marketPda}`);
    solverLegs.push({
      legIndex: legEntries[i].legIndex,
      label: legEntries[i].label,
      marketPda: legEntries[i].marketPda,
      state: core.marketState(acct, chainNow),
      account: acct,
    });
  }

  const plan = core.solveCoherencePlan(solverLegs, {
    mode,
    minDrift: 0.005,
    maxTotalBudgetMicro: Math.floor(maxBudgetUsdc * core.USDC_SCALE),
  });

  console.log(`\n[keeper] Group ${groupPda} (${solverLegs.length} legs, mode=${mode}):`);
  for (const l of solverLegs) {
    console.log(`  leg ${l.legIndex} (${l.label}): P=${(l.state.price * 100).toFixed(2)}%`);
  }
  console.log(
    `  sum(P) before = ${plan.sumProbBefore.toFixed(4)} (drift ${(plan.driftBefore * 100).toFixed(2)}%) | regime=${plan.regime}`,
  );
  console.log(`  solver: ${plan.reason}`);

  if (!plan.actionable) return { groupPda, executed: false, plan };

  console.log(
    `  planned sum(P) after = ${plan.sumProbAfter.toFixed(4)} | totalCost=$${(plan.totalCostMicro / 1e6).toFixed(2)} mUSDC | trades=${plan.trades.length}`,
  );
  if (dryRun) {
    console.log("  [dry-run] Skipping on-chain swap execution.");
    return { groupPda, executed: false, dryRun: true, plan };
  }

  const txReceipts = [];
  for (const trade of plan.trades) {
    const legObj = solverLegs.find((s) => s.legIndex === trade.legIndex);
    const marketPk = new PublicKey(trade.marketPda);
    const freshAcct = await withRetry(() => client.fetchMarket(marketPk), `fetchMarket(leg ${trade.legIndex})`);
    const freshQuote = core.quoteSwap(freshAcct, trade.direction, trade.amountInMicro, await getChainUnixTime(connection));
    const minOut = core.minOutput(freshQuote, 150);
    const memoText = `GAUSSPERP_COHERENCE|group=${groupPda.slice(0, 12)}|leg=${trade.legIndex}|mode=${mode}|sumBefore=${plan.sumProbBefore.toFixed(4)}`;

    const sig = await sendAtomicSwapWithMemo({
      client,
      provider,
      payer: keypair,
      market: marketPk,
      direction: trade.direction,
      amountInMicro: trade.amountInMicro,
      minOutputMicro: minOut,
      memoText,
      creatorAuthority: legObj.account.authority,
    });
    console.log(
      `  [exec] leg ${trade.legIndex} ${trade.direction} $${(trade.amountInMicro / 1e6).toFixed(2)} -> ${core.solscanDevnetTxUrl(sig)}`,
    );
    txReceipts.push({ legIndex: trade.legIndex, direction: trade.direction, amountInMicro: trade.amountInMicro, signature: sig });
    await sleep(800);
  }

  // Re-fetch all legs in ONE RPC call to confirm live on-chain sum(P_after)
  await sleep(1500);
  const afterAccounts = await withRetry(() => core.fetchMarkets(client, pdas), "fetchMarkets(post-arb)");
  const afterNow = await getChainUnixTime(connection);
  const afterPrices = afterAccounts.map((a) => core.marketState(a, afterNow).price);
  const actualSumAfter = afterPrices.reduce((s, p) => s + p, 0);
  console.log(
    `  [verified on-chain] sum(P): ${plan.sumProbBefore.toFixed(4)} -> ${actualSumAfter.toFixed(4)} (drift ${(Math.abs(actualSumAfter - 1) * 100).toFixed(2)}%)`,
  );
  return {
    groupPda,
    executed: true,
    sumProbBefore: plan.sumProbBefore,
    sumProbAfter: actualSumAfter,
    txReceipts,
  };
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const mode = getArg("--mode", "restore_unity");
  const maxBudgetUsdc = Number(getArg("--max-budget", "25"));
  const singleGroup = getArg("--group");

  const { connection, keypair, provider, client } = createDevnetContext();
  console.log(`=== GaussPerp Multi-Outcome Coherence Keeper (mode=${mode}, maxBudget=$${maxBudgetUsdc}, dryRun=${dryRun}) ===`);

  if (singleGroup) {
    const groupPk = new PublicKey(singleGroup);
    const gAcct = await withRetry(() => client.fetchGroup(groupPk), "fetchGroup");
    if (!gAcct) throw new Error(`Group not found: ${singleGroup}`);
    const legEntries = gAcct.legs.slice(0, gAcct.legCount).map((pk, idx) => ({
      legIndex: idx,
      label: `Leg ${idx}`,
      marketPda: pk.toBase58(),
    }));
    await rebalanceGroup({
      client,
      connection,
      provider,
      keypair,
      groupPda: singleGroup,
      legEntries,
      mode,
      maxBudgetUsdc,
      dryRun,
    });
    return;
  }

  const registry = readJsonSafe(MARKETS_CONFIG_PATH);
  if (!registry || !registry.groups || registry.groups.length === 0) {
    console.log(`[keeper] No groups found in ${MARKETS_CONFIG_PATH}. Run seed-markets.cjs first or pass --group <PDA>.`);
    return;
  }

  for (const g of registry.groups) {
    if (g.resolved) continue;
    await rebalanceGroup({
      client,
      connection,
      provider,
      keypair,
      groupPda: g.groupPda,
      legEntries: g.legs,
      mode,
      maxBudgetUsdc,
      dryRun,
    });
  }
}

main().catch((err) => {
  console.error("[coherence-keeper FAILED]", err);
  process.exit(1);
});
