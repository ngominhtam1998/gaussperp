"use strict";

/**
 * GaussPerp Live On-Chain Devnet Traction Telemetry Collector.
 *
 * Queries Solana Devnet program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`
 * for all `[GP]` GaussPerp markets, counts confirmed transactions, unique signer wallets,
 * total collateral locked / volume, and writes `packages/bots/config/traction_snapshot.json`.
 */
const { PublicKey } = require("@solana/web3.js");
const core = require("@gaussperp/core");
const {
  E2E_PROOF_PATH,
  MARKETS_CONFIG_PATH,
  TRACTION_SNAPSHOT_PATH,
  createDevnetContext,
  getChainUnixTime,
  readJsonSafe,
  sleep,
  withRetry,
  writeJsonPretty,
} = require("./lib/devnet.cjs");

async function main() {
  console.log("=== GaussPerp On-Chain Devnet Traction Telemetry ===");
  const { connection, client } = createDevnetContext();

  const allMarkets = await withRetry(
    () => client.fetchAllMarkets(core.PM_AMM_MARKET_ACCOUNT_SIZE),
    "fetchAllMarkets(443)",
  );
  const chainNow = await getChainUnixTime(connection);

  // Collect mUSDC markets with `[GP]` prefix
  const mUsdcMarkets = allMarkets.filter((m) =>
    m.account.collateralMint.equals(core.DEVNET_USDC_MINT),
  );
  const gpMarkets = mUsdcMarkets.filter((m) =>
    core.decodeMarketName(m.account.name).startsWith(core.GAUSSPERP_MARKET_PREFIX),
  );

  const uniqueSigners = new Set();
  let totalTxCount = 0;
  let totalPoolValueUsdc = 0;
  const marketSummaries = [];

  for (const item of gpMarkets) {
    const pdaStr = item.publicKey.toBase58();
    const name = core.decodeMarketName(item.account.name);
    const st = core.marketState(item.account, chainNow);
    const poolValUsdc = core.pmAmmPoolValue(st.price, st.lEff) / core.USDC_SCALE;
    totalPoolValueUsdc += poolValUsdc;

    const sigs = await withRetry(
      () => connection.getSignaturesForAddress(item.publicKey, { limit: 100 }),
      `getSignatures(${pdaStr.slice(0, 8)})`,
    );
    const confirmedSigs = sigs.filter((s) => !s.err);
    totalTxCount += confirmedSigs.length;

    // Sample up to 25 recent transactions per market to count unique signers without hitting 429s
    for (const s of confirmedSigs.slice(0, 25)) {
      try {
        const tx = await connection.getParsedTransaction(s.signature, {
          maxSupportedTransactionVersion: 0,
          commitment: "confirmed",
        });
        const feePayer = tx?.transaction?.message?.accountKeys?.[0]?.pubkey?.toBase58?.();
        if (feePayer) uniqueSigners.add(feePayer);
      } catch {
        // skip rate-limited individual tx detail
      }
      await sleep(120);
    }

    marketSummaries.push({
      marketId: item.account.marketId.toString(),
      marketPda: pdaStr,
      name,
      yesPricePct: Number((st.price * 100).toFixed(2)),
      poolValueUsdc: Number(poolValUsdc.toFixed(2)),
      resolved: st.resolved,
      winner: st.winner,
      expired: st.expired,
      txCount: confirmedSigs.length,
      solscanUrl: core.solscanDevnetAccountUrl(pdaStr),
    });
  }

  const registry = readJsonSafe(MARKETS_CONFIG_PATH);
  const e2eProof = readJsonSafe(E2E_PROOF_PATH);

  const snapshot = {
    protocol: "GaussPerp",
    cluster: "devnet",
    programId: core.PM_AMM_PROGRAM_ID_STR,
    capturedAt: new Date().toISOString(),
    totals: {
      totalDevnetProgramMarkets: allMarkets.length,
      gaussPerpMarkets: gpMarkets.length,
      gaussPerpGroups: registry?.groups?.length ?? 0,
      gaussPerpVaults: (registry?.commitmentVaults?.length ?? 0) + (registry?.betVaults?.length ?? 0),
      confirmedTransactions: totalTxCount,
      uniqueWalletsSampled: uniqueSigners.size,
      activePoolValueUsdc: Number(totalPoolValueUsdc.toFixed(2)),
      hasVerifiedE2EProof: Boolean(e2eProof?.claimVerification?.exactOneToOne),
    },
    markets: marketSummaries,
  };

  writeJsonPretty(TRACTION_SNAPSHOT_PATH, snapshot);
  console.log(JSON.stringify(snapshot.totals, null, 2));
  console.log(`[traction] Saved snapshot to ${TRACTION_SNAPSHOT_PATH}`);
}

main().catch((err) => {
  console.error("[traction-stats FAILED]", err);
  process.exit(1);
});
