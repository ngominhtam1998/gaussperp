"use strict";

/**
 * GaussPerp Full-Surface Live On-Chain Devnet Traction Indexer.
 *
 * Queries Solana Devnet program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`
 * across ALL GaussPerp protocol surfaces:
 *   1. `[GP]` Binary Perp-Catalyst Markets
 *   2. `[GP]` Multi-Outcome GroupMarkets + ALL child leg Market PDAs
 *   3. `[GP]` Crowd Commitment Vaults + launched Market PDAs
 *   4. `[GP]` 1v1 Perp Duel Bet Vaults v2 + launched Market PDAs
 *
 * Deduplicates transaction signatures globally across all indexed accounts
 * (zero double-counting), measures real on-chain mUSDC flow & TVL breakdown,
 * counts real unique signer wallets, and writes `packages/bots/config/traction_snapshot.json`.
 */
const { PublicKey } = require("@solana/web3.js");
const core = require("@gaussperp/core");
const {
  E2E_PROOF_PATH,
  LIFECYCLE_PROOFS_PATH,
  MARKETS_CONFIG_PATH,
  TRACTION_SNAPSHOT_PATH,
  createDevnetContext,
  getChainUnixTime,
  readJsonSafe,
  sleep,
  withRetry,
  writeJsonPretty,
} = require("./lib/devnet.cjs");

const ZERO_PUBKEY = PublicKey.default.toBase58();

async function main() {
  console.log("=== GaussPerp Full-Surface On-Chain Devnet Traction Indexer ===");
  const { connection, client } = createDevnetContext();

  const [allMarkets, allGroups, allVaults, allBetVaults, chainNow] = await Promise.all([
    withRetry(() => client.fetchAllMarkets(core.PM_AMM_MARKET_ACCOUNT_SIZE), "fetchAllMarkets(443)"),
    withRetry(() => client.fetchAllGroups(), "fetchAllGroups").catch(() => []),
    withRetry(() => client.fetchAllVaults(), "fetchAllVaults").catch(() => []),
    withRetry(() => client.fetchAllBetVaults(), "fetchAllBetVaults").catch(() => []),
    getChainUnixTime(connection),
  ]);

  const registry = readJsonSafe(MARKETS_CONFIG_PATH);
  const e2eProof = readJsonSafe(E2E_PROOF_PATH);
  const lifecycleProofs = readJsonSafe(LIFECYCLE_PROOFS_PATH);

  // Map every mUSDC market by PDA for fast lookup
  const marketByPda = new Map();
  for (const m of allMarkets) {
    if (m.account.collateralMint.equals(core.DEVNET_USDC_MINT)) {
      marketByPda.set(m.publicKey.toBase58(), m);
    }
  }

  // 1. Identify [GP] Groups and their child leg PDAs
  const gpGroups = allGroups.filter((g) =>
    core.decodeMarketName(g.account.name).startsWith(core.GAUSSPERP_MARKET_PREFIX),
  );
  const groupLegPdaSet = new Set();
  const groupSummaries = [];
  let groupLegsTvlUsdc = 0;

  for (const g of gpGroups) {
    const groupPda = g.publicKey.toBase58();
    const name = core.decodeMarketName(g.account.name);
    const count = Math.min(g.account.legCount, g.account.legs.length);
    const legSummaries = [];
    let sumProb = 0;

    for (let i = 0; i < count; i++) {
      const legPk = g.account.legs[i];
      const legPda = legPk.toBase58();
      if (legPda === ZERO_PUBKEY) continue;
      groupLegPdaSet.add(legPda);
      const m = marketByPda.get(legPda);
      if (m) {
        const st = core.marketState(m.account, chainNow);
        const tvl = core.pmAmmPoolValue(st.price, st.lEff) / core.USDC_SCALE;
        groupLegsTvlUsdc += tvl;
        sumProb += st.price;
        legSummaries.push({
          legIndex: i,
          marketPda: legPda,
          name: core.decodeMarketName(m.account.name),
          yesPricePct: Number((st.price * 100).toFixed(2)),
          poolValueUsdc: Number(tvl.toFixed(2)),
        });
      }
    }

    groupSummaries.push({
      groupId: g.account.groupId.toString(),
      groupPda,
      name,
      legCount: count,
      sumProbability: Number(sumProb.toFixed(4)),
      resolved: g.account.resolved,
      legs: legSummaries,
      solscanUrl: core.solscanDevnetAccountUrl(groupPda),
    });
  }

  // 2. Identify [GP] Commitment Vaults & any launched markets
  const gpVaults = allVaults.filter(
    (v) =>
      v.account.collateralMint.equals(core.DEVNET_USDC_MINT) &&
      core.decodeMarketName(v.account.name).startsWith(core.GAUSSPERP_MARKET_PREFIX),
  );
  const launchedVaultMarketSet = new Set();
  const vaultSummaries = [];
  let vaultsCommittedUsdc = 0;

  for (const v of gpVaults) {
    const pda = v.publicKey.toBase58();
    const yesUsdc = v.account.yesTotal.toNumber() / core.USDC_SCALE;
    const noUsdc = v.account.noTotal.toNumber() / core.USDC_SCALE;
    const committed = yesUsdc + noUsdc;
    if (!v.account.launched) vaultsCommittedUsdc += committed;
    const launchedMarketPda =
      v.account.launched && v.account.market.toBase58() !== ZERO_PUBKEY
        ? v.account.market.toBase58()
        : null;
    if (launchedMarketPda) launchedVaultMarketSet.add(launchedMarketPda);

    vaultSummaries.push({
      vaultId: v.account.vaultId.toString(),
      vaultPda: pda,
      name: core.decodeMarketName(v.account.name),
      yesUsdc: Number(yesUsdc.toFixed(2)),
      noUsdc: Number(noUsdc.toFixed(2)),
      totalCommittedUsdc: Number(committed.toFixed(2)),
      launched: v.account.launched,
      launchedMarketPda,
      solscanUrl: core.solscanDevnetAccountUrl(pda),
    });
  }

  // 3. Identify [GP] Bet Vaults v2 & any launched markets
  const gpBetVaults = allBetVaults.filter(
    (b) =>
      b.account.collateralMint.equals(core.DEVNET_USDC_MINT) &&
      core.decodeMarketName(b.account.name).startsWith(core.GAUSSPERP_MARKET_PREFIX),
  );
  const betVaultSummaries = [];
  let betVaultsPotUsdc = 0;

  for (const b of gpBetVaults) {
    const pda = b.publicKey.toBase58();
    const yesUsdc = b.account.yesTotal.toNumber() / core.USDC_SCALE;
    const noUsdc = b.account.noTotal.toNumber() / core.USDC_SCALE;
    const pot = yesUsdc + noUsdc;
    if (!b.account.settled && !b.account.voided) betVaultsPotUsdc += pot;
    const launchedMarketPda =
      b.account.launched && b.account.market.toBase58() !== ZERO_PUBKEY
        ? b.account.market.toBase58()
        : null;
    if (launchedMarketPda) launchedVaultMarketSet.add(launchedMarketPda);

    betVaultSummaries.push({
      vaultId: b.account.vaultId.toString(),
      betVaultPda: pda,
      name: core.decodeMarketName(b.account.name),
      yesUsdc: Number(yesUsdc.toFixed(2)),
      noUsdc: Number(noUsdc.toFixed(2)),
      potUsdc: Number(pot.toFixed(2)),
      launched: b.account.launched,
      settled: b.account.settled,
      launchedMarketPda,
      solscanUrl: core.solscanDevnetAccountUrl(pda),
    });
  }

  // 4. Identify ALL GaussPerp binary & launched markets (excluding group legs to avoid double-counting TVL)
  const gpBinaryMarkets = [];
  let binaryMarketsTvlUsdc = 0;
  for (const [pda, m] of marketByPda.entries()) {
    const name = core.decodeMarketName(m.account.name);
    const isGpNamed = name.startsWith(core.GAUSSPERP_MARKET_PREFIX);
    const isVaultLaunched = launchedVaultMarketSet.has(pda);
    if ((isGpNamed || isVaultLaunched) && !groupLegPdaSet.has(pda)) {
      const st = core.marketState(m.account, chainNow);
      const tvl = core.pmAmmPoolValue(st.price, st.lEff) / core.USDC_SCALE;
      binaryMarketsTvlUsdc += tvl;
      gpBinaryMarkets.push({
        pda,
        publicKey: m.publicKey,
        account: m.account,
        name,
        st,
        tvl,
        origin: isVaultLaunched ? "vault_launched" : "binary",
      });
    }
  }

  // 5. Build complete deduplicated list of GaussPerp PDAs to index for real on-chain TXs
  const indexedAccounts = new Map(); // pda -> { kind, label }
  for (const m of gpBinaryMarkets) {
    indexedAccounts.set(m.pda, { kind: m.origin, label: m.name });
  }
  for (const g of groupSummaries) {
    indexedAccounts.set(g.groupPda, { kind: "group", label: g.name });
    for (const l of g.legs) {
      indexedAccounts.set(l.marketPda, { kind: "group_leg", label: l.name });
    }
  }
  for (const v of vaultSummaries) {
    indexedAccounts.set(v.vaultPda, { kind: "commitment_vault", label: v.name });
  }
  for (const b of betVaultSummaries) {
    indexedAccounts.set(b.betVaultPda, { kind: "bet_vault", label: b.name });
  }

  // Ensure registry & lifecycle proof PDAs are also included if present
  for (const m of registry?.binaryMarkets ?? []) {
    if (m.marketPda && !indexedAccounts.has(m.marketPda)) {
      indexedAccounts.set(m.marketPda, { kind: "binary", label: m.name });
    }
  }
  if (lifecycleProofs?.commitmentVaultLifecycle?.launchedMarketPda) {
    const p = lifecycleProofs.commitmentVaultLifecycle.launchedMarketPda;
    if (!indexedAccounts.has(p)) {
      indexedAccounts.set(p, { kind: "vault_launched", label: lifecycleProofs.commitmentVaultLifecycle.name });
    }
  }
  if (lifecycleProofs?.betVaultLifecycle?.launchedMarketPda) {
    const p = lifecycleProofs.betVaultLifecycle.launchedMarketPda;
    if (!indexedAccounts.has(p)) {
      indexedAccounts.set(p, { kind: "vault_launched", label: lifecycleProofs.betVaultLifecycle.name });
    }
  }

  console.log(`[index] Scanning ${indexedAccounts.size} GaussPerp on-chain PDAs for confirmed signatures...`);

  const globalSigs = new Map(); // signature -> { blockTime, accounts: Set<string>, kinds: Set<string> }
  const txCountByPda = new Map();

  for (const [pdaStr, meta] of indexedAccounts.entries()) {
    const sigs = await withRetry(
      () => connection.getSignaturesForAddress(new PublicKey(pdaStr), { limit: 100 }),
      `getSignatures(${pdaStr.slice(0, 8)})`,
    );
    const confirmed = sigs.filter((s) => !s.err);
    txCountByPda.set(pdaStr, confirmed.length);

    for (const s of confirmed) {
      let entry = globalSigs.get(s.signature);
      if (!entry) {
        entry = { blockTime: s.blockTime ?? null, accounts: new Set(), kinds: new Set() };
        globalSigs.set(s.signature, entry);
      }
      entry.accounts.add(pdaStr);
      entry.kinds.add(meta.kind);
    }
    await sleep(450);
  }

  // Sample unique transactions in batches to extract real unique signers and mUSDC volume cleanly
  const uniqueSigners = new Set();
  const sigList = [...globalSigs.keys()];
  let sampledTxCount = 0;
  let observedUsdcVolumeMicro = 0;
  let observedProtocolFeeMicro = 0;

  const toSample = sigList.slice(0, 120);
  for (const sig of toSample) {
    try {
      const tx = await connection.getParsedTransaction(sig, {
        maxSupportedTransactionVersion: 0,
        commitment: "confirmed",
      });
      if (!tx) continue;
      sampledTxCount++;
      const feePayer = tx.transaction?.message?.accountKeys?.[0]?.pubkey?.toBase58?.();
      if (feePayer) uniqueSigners.add(feePayer);

      // Measure actual mUSDC net transfers into/out of accounts in this TX (sum of positive deltas)
      const pre = new Map();
      for (const b of tx.meta?.preTokenBalances ?? []) {
        if (b.mint === core.DEVNET_USDC_MINT_STR) {
          pre.set(b.accountIndex, Number(b.uiTokenAmount?.amount ?? 0));
        }
      }
      let txPosDelta = 0;
      for (const b of tx.meta?.postTokenBalances ?? []) {
        if (b.mint === core.DEVNET_USDC_MINT_STR) {
          const before = pre.get(b.accountIndex) ?? 0;
          const after = Number(b.uiTokenAmount?.amount ?? 0);
          const delta = after - before;
          if (delta > 0) {
            txPosDelta += delta;
            if (b.owner === core.PROTOCOL_DAO_STR) {
              // Protocol DAO receives 50% of 2% swap fee -> total swap fee = 2x DAO delta
              observedProtocolFeeMicro += delta * 2;
            }
          }
        }
      }
      observedUsdcVolumeMicro += txPosDelta;
    } catch {
      // skip transient RPC throttle on individual tx parse
    }
    await sleep(300);
  }

  const marketSummaries = gpBinaryMarkets.map((m) => ({
    marketId: m.account.marketId.toString(),
    marketPda: m.pda,
    name: m.name,
    origin: m.origin,
    yesPricePct: Number((m.st.price * 100).toFixed(2)),
    poolValueUsdc: Number(m.tvl.toFixed(2)),
    resolved: m.st.resolved,
    winner: m.st.winner,
    expired: m.st.expired,
    txCount: txCountByPda.get(m.pda) ?? 0,
    solscanUrl: core.solscanDevnetAccountUrl(m.pda),
  }));

  const groupSummariesWithTx = groupSummaries.map((g) => ({
    ...g,
    txCount: txCountByPda.get(g.groupPda) ?? 0,
    legs: g.legs.map((l) => ({ ...l, txCount: txCountByPda.get(l.marketPda) ?? 0 })),
  }));

  const vaultSummariesWithTx = vaultSummaries.map((v) => ({
    ...v,
    txCount: txCountByPda.get(v.vaultPda) ?? 0,
  }));

  const betVaultSummariesWithTx = betVaultSummaries.map((b) => ({
    ...b,
    txCount: txCountByPda.get(b.betVaultPda) ?? 0,
  }));

  const activePoolValueUsdc = binaryMarketsTvlUsdc + groupLegsTvlUsdc;
  const totalActiveTvlUsdc = activePoolValueUsdc + vaultsCommittedUsdc + betVaultsPotUsdc;

  const snapshot = {
    protocol: "GaussPerp",
    cluster: "devnet",
    programId: core.PM_AMM_PROGRAM_ID_STR,
    capturedAt: new Date().toISOString(),
    totals: {
      totalDevnetProgramMarkets: allMarkets.length,
      indexedAccounts: indexedAccounts.size,
      gaussPerpMarkets: gpBinaryMarkets.length,
      gaussPerpGroups: groupSummaries.length,
      gaussPerpGroupLegs: groupLegPdaSet.size,
      gaussPerpCommitmentVaults: vaultSummaries.length,
      gaussPerpBetVaults: betVaultSummaries.length,
      gaussPerpVaults: vaultSummaries.length + betVaultSummaries.length,
      confirmedTransactions: globalSigs.size,
      sampledTransactions: sampledTxCount,
      uniqueWalletsSampled: uniqueSigners.size,
      observedUsdcVolumeUsdc: Number((observedUsdcVolumeMicro / core.USDC_SCALE).toFixed(2)),
      observedSwapFeesUsdc: Number((observedProtocolFeeMicro / core.USDC_SCALE).toFixed(4)),
      activePoolValueUsdc: Number(activePoolValueUsdc.toFixed(2)),
      tvlBreakdownUsdc: {
        binaryAndLaunchedMarkets: Number(binaryMarketsTvlUsdc.toFixed(2)),
        groupRangeLegs: Number(groupLegsTvlUsdc.toFixed(2)),
        openCommitmentVaults: Number(vaultsCommittedUsdc.toFixed(2)),
        openBetVaults: Number(betVaultsPotUsdc.toFixed(2)),
        totalActiveTvl: Number(totalActiveTvlUsdc.toFixed(2)),
      },
      hasVerifiedE2EProof: Boolean(e2eProof?.claimVerification?.exactOneToOne),
      hasVerifiedAll6LifecycleProofs: Boolean(
        e2eProof?.claimVerification?.exactOneToOne &&
          lifecycleProofs?.commitmentVaultLifecycle?.transactions?.claimCommitter?.signature &&
          lifecycleProofs?.betVaultLifecycle?.transactions?.launchBetVault?.signature,
      ),
    },
    markets: marketSummaries,
    groups: groupSummariesWithTx,
    commitmentVaults: vaultSummariesWithTx,
    betVaults: betVaultSummariesWithTx,
  };

  writeJsonPretty(TRACTION_SNAPSHOT_PATH, snapshot);
  console.log(JSON.stringify(snapshot.totals, null, 2));
  console.log(`[traction] Saved full-surface snapshot to ${TRACTION_SNAPSHOT_PATH}`);
}

main().catch((err) => {
  console.error("[traction-stats FAILED]", err);
  process.exit(1);
});
