"use strict";

/**
 * Seed the live GaussPerp Devnet Market Suite across ALL 6 @pm-amm/sdk primitives:
 *   1. 3 Binary Perp-Catalyst Markets (SOL, BTC, ETH — anchored to live Pyth/Perp marks)
 *   2. 1 Multi-Outcome 4-Bucket SOL-PERP Range Ladder (`flows.createGroup`)
 *   3. 1 Crowd-Bootstrapped Commitment Vault (`createVault` + `vaultCommit`)
 *   4. 1 1v1 Perp Directional Duel Bet Vault v2 (`createBetVault` + `betCommit`)
 *
 * Persists all deployed PDAs, numeric IDs, settlement specs, and Solscan links to
 * `packages/bots/config/markets.json`.
 *
 * Usage:
 *   node seed-markets.cjs            # Deploy full live Devnet suite
 *   node seed-markets.cjs --dry-run  # Preview strikes & transactions without sending
 */
const { PublicKey } = require("@solana/web3.js");
const core = require("@gaussperp/core");
const {
  MARKETS_CONFIG_PATH,
  createDevnetContext,
  ensureBuilderFunded,
  sendAtomicSwapWithMemo,
  sleep,
  withRetry,
  writeJsonPretty,
} = require("./lib/devnet.cjs");

function roundNice(price, step) {
  return Math.round(price / step) * step;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const durationSecs = Number(process.env.MARKET_DURATION_SECS || 48 * 3600); // default 48h
  console.log(`=== GaussPerp Devnet Suite Seeder (dryRun=${dryRun}, duration=${durationSecs}s) ===`);

  const { connection, keypair, provider, client } = createDevnetContext();
  console.log(`[env] Builder=${keypair.publicKey.toBase58()}`);

  // Fetch live perp marks + Pyth Devnet SOL price to calibrate realistic strikes
  const [perpFeeds, pythSol] = await Promise.all([
    core.fetchLivePerpFeeds().catch(() => null),
    core.fetchPythDevnetPrice(connection, "SOL"),
  ]);

  const solSpot = pythSol.price;
  const btcSpot = perpFeeds?.BTC?.markPrice ?? 61_500;
  const ethSpot = perpFeeds?.ETH?.markPrice ?? 1_820;

  const solStrike = roundNice(solSpot * 1.03, 1);
  const btcStrike = roundNice(btcSpot * 1.03, 500);
  const ethStrike = roundNice(ethSpot * 1.03, 25);

  const solK1 = roundNice(solSpot * 0.96, 1);
  const solK2 = roundNice(solSpot, 1);
  const solK3 = roundNice(solSpot * 1.04, 1);

  const binarySpecs = [
    {
      asset: "SOL",
      strike: solStrike,
      direction: "above",
      name: `[GP] SOL > $${solStrike} 48h [PYTH:SOL]`,
      initialPriceBps: 4500,
      depositUsdc: 60,
    },
    {
      asset: "BTC",
      strike: btcStrike,
      direction: "above",
      name: `[GP] BTC > $${btcStrike} 48h [PYTH:BTC]`,
      initialPriceBps: 4600,
      depositUsdc: 60,
    },
    {
      asset: "ETH",
      strike: ethStrike,
      direction: "above",
      name: `[GP] ETH > $${ethStrike} 48h [PYTH:ETH]`,
      initialPriceBps: 4400,
      depositUsdc: 50,
    },
  ];

  const ladderSpec = {
    asset: "SOL",
    name: `[GP] SOL 48h Range [PYTH:SOL]`,
    thresholds: [solK1, solK2, solK3],
    legNames: [
      `SOL < $${solK1}`,
      `SOL $${solK1}-$${solK2}`,
      `SOL $${solK2}-$${solK3}`,
      `SOL > $${solK3}`,
    ],
    budgetPerLegUsdc: 35,
  };

  console.log("[plan] Spot anchors:", { solSpot: solSpot.toFixed(2), btcSpot: btcSpot.toFixed(2), ethSpot: ethSpot.toFixed(2) });
  console.log("[plan] Binary markets:", binarySpecs.map((b) => b.name));
  console.log("[plan] 4-Bucket Ladder:", ladderSpec.name, ladderSpec.legNames);

  if (dryRun) {
    console.log("[dry-run] Validation complete. Re-run without --dry-run to deploy on Solana Devnet.");
    return;
  }

  await ensureBuilderFunded(connection, keypair.publicKey, { minSol: 0.25, minUsdc: 450 });

  const deployed = {
    protocol: "GaussPerp",
    cluster: "devnet",
    programId: core.PM_AMM_PROGRAM_ID_STR,
    collateralMint: core.DEVNET_USDC_MINT_STR,
    authority: keypair.publicKey.toBase58(),
    seededAt: new Date().toISOString(),
    binaryMarkets: [],
    groups: [],
    commitmentVaults: [],
    betVaults: [],
  };

  // 1. Deploy binary perp-catalyst markets + initial seed hedge swaps
  for (const spec of binarySpecs) {
    console.log(`[binary] Creating "${spec.name}" (${spec.depositUsdc} mUSDC)...`);
    const res = await withRetry(
      () =>
        client.send.createMarket({
          name: spec.name,
          durationSecs,
          initialPriceBps: spec.initialPriceBps,
          depositUsdc: spec.depositUsdc,
        }),
      `createMarket(${spec.asset})`,
    );
    const pda = new PublicKey(res.marketPda);
    await sleep(1200);
    const acct = await withRetry(() => client.fetchMarket(pda), `fetchMarket(${spec.asset})`);
    const q = core.quoteSwap(acct, "usdcToYes", 5_000_000);
    const swapSig = await sendAtomicSwapWithMemo({
      client,
      provider,
      payer: keypair,
      market: pda,
      direction: "usdcToYes",
      amountInMicro: 5_000_000,
      minOutputMicro: core.minOutput(q, 150),
      memoText: `GAUSSPERP_SEED|${spec.asset}|strike=${spec.strike}|side=YES`,
      creatorAuthority: acct.authority,
    });
    deployed.binaryMarkets.push({
      ...spec,
      marketId: res.marketId,
      marketPda: res.marketPda,
      endTs: acct.endTs.toNumber(),
      pythAccount: core.PYTH_DEVNET_FEEDS[spec.asset].account,
      createSig: res.signature,
      seedSwapSig: swapSig,
      solscanUrl: core.solscanDevnetAccountUrl(res.marketPda),
      resolved: false,
    });
    console.log(`[binary] Deployed ${spec.asset}: pda=${res.marketPda} | swap=${swapSig}`);
    await sleep(1000);
  }

  // 2. Deploy 4-bucket SOL-PERP multi-outcome range ladder
  console.log(`[group] Creating 4-bucket ladder "${ladderSpec.name}"...`);
  const groupRes = await withRetry(
    () =>
      client.flows.createGroup(
        {
          name: ladderSpec.name,
          legNames: ladderSpec.legNames,
          durationSecs,
          budgetPerLegUsdc: ladderSpec.budgetPerLegUsdc,
        },
        (label, step) => console.log(`  [group step ${step}] ${label}`),
      ),
    "flows.createGroup",
  );
  const legPdas = groupRes.legMarketIds.map((id) => client.marketPda(id).toBase58());
  const groupAcct = await withRetry(
    () => client.fetchGroup(new PublicKey(groupRes.groupPda)),
    "fetchGroup",
  );
  deployed.groups.push({
    ...ladderSpec,
    groupId: groupRes.groupId,
    groupPda: groupRes.groupPda,
    endTs: groupAcct.endTs.toNumber(),
    pythAccount: core.PYTH_DEVNET_FEEDS.SOL.account,
    legs: ladderSpec.legNames.map((label, idx) => ({
      legIndex: idx,
      label,
      marketId: groupRes.legMarketIds[idx],
      marketPda: legPdas[idx],
    })),
    solscanUrl: core.solscanDevnetAccountUrl(groupRes.groupPda),
    resolved: false,
  });
  console.log(`[group] Deployed groupPda=${groupRes.groupPda} with ${legPdas.length} legs`);

  // 3. Deploy Crowd-Bootstrapped Commitment Vault + initial commit
  const vaultName = `[GP] SOL > $${roundNice(solSpot * 1.06, 1)} Catalyst Vault`;
  console.log(`[vault] Creating Commitment Vault "${vaultName}"...`);
  const vaultRes = await withRetry(
    () =>
      client.send.createVault({
        name: vaultName,
        commitDurationSecs: 3600 * 6,
        marketDurationSecs: durationSecs,
        minTotalUsdc: 25,
      }),
    "createVault",
  );
  const vaultCommitSig = await withRetry(
    () => client.send.vaultCommit(new PublicKey(vaultRes.vaultPda), "yes", 15),
    "vaultCommit",
  );
  deployed.commitmentVaults.push({
    name: vaultName,
    asset: "SOL",
    strike: roundNice(solSpot * 1.06, 1),
    vaultId: vaultRes.vaultId,
    vaultPda: vaultRes.vaultPda,
    createSig: vaultRes.signature,
    seedCommitSig: vaultCommitSig,
    solscanUrl: core.solscanDevnetAccountUrl(vaultRes.vaultPda),
  });
  console.log(`[vault] Deployed vaultPda=${vaultRes.vaultPda}`);

  // 4. Deploy 1v1 Perp Directional Duel (Bet Vault v2) + initial YES commit
  const duelName = `[GP] SOL Duel > $${solStrike} 24h`;
  console.log(`[betVault] Creating 1v1 Perp Duel "${duelName}"...`);
  const betRes = await withRetry(
    () =>
      client.send.createBetVault({
        name: duelName,
        commitDurationSecs: 3600 * 4,
        marketDurationSecs: 24 * 3600,
        minTotal: 20,
        lpBps: 5000,
      }),
    "createBetVault",
  );
  const betCommitSig = await withRetry(
    () => client.send.betCommit(new PublicKey(betRes.betVaultPda), "yes", 12),
    "betCommit",
  );
  deployed.betVaults.push({
    name: duelName,
    asset: "SOL",
    strike: solStrike,
    vaultId: betRes.vaultId,
    betVaultPda: betRes.betVaultPda,
    createSig: betRes.signature,
    seedCommitSig: betCommitSig,
    solscanUrl: core.solscanDevnetAccountUrl(betRes.betVaultPda),
  });
  console.log(`[betVault] Deployed betVaultPda=${betRes.betVaultPda}`);

  writeJsonPretty(MARKETS_CONFIG_PATH, deployed);
  console.log(`\n=== Seeding complete! Saved registry to ${MARKETS_CONFIG_PATH} ===`);
}

main().catch((err) => {
  console.error("[seed-markets FAILED]", err);
  process.exit(1);
});
