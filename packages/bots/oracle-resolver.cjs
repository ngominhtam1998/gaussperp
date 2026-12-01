"use strict";

/**
 * GaussPerp On-Chain Pyth `PriceUpdateV2` Auto-Resolver with Atomic SPL Memo Proofs.
 *
 * Solves $PREDICT §5/§7 Open Problem ("Centralized manual resolution — no oracle yet"):
 *  - Reads raw 134-byte Pyth Devnet PriceUpdateV2 accounts directly via Solana RPC
 *  - Validates owner == rec5EKMG..., discriminator, confidence <= 1.5%, freshness, expiry
 *  - Composes atomic [SPL Memo Pyth Proof + resolveMarket] for binary markets
 *    and [SPL Memo Pyth Proof + resolveGroup] + permissionless resolveGroupLeg cascade for groups
 *
 * Usage:
 *   node oracle-resolver.cjs [--dry-run] [--max-staleness 600]
 *   node oracle-resolver.cjs --market <PDA> --asset SOL --strike 70 --dir above [--dry-run]
 */
const { ComputeBudgetProgram, PublicKey, Transaction } = require("@solana/web3.js");
const core = require("@gaussperp/core");
const {
  MARKETS_CONFIG_PATH,
  buildMemoIx,
  createDevnetContext,
  getChainUnixTime,
  readJsonSafe,
  sendAtomicResolveWithPythMemo,
  withRetry,
  writeJsonPretty,
} = require("./lib/devnet.cjs");

function getArg(flag, fallback = null) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function determineWinningBucket(price, thresholds) {
  // thresholds = [k1, k2, k3] -> 4 buckets: <k1 (0), [k1,k2) (1), [k2,k3) (2), >=k3 (3)
  for (let i = 0; i < thresholds.length; i++) {
    if (price < thresholds[i]) return i;
  }
  return thresholds.length;
}

async function resolveSingleBinary({ client, connection, provider, keypair, marketPda, asset, strike, direction, maxStalenessSecs, dryRun }) {
  const pubkey = new PublicKey(marketPda);
  const mAcct = await withRetry(() => client.fetchMarket(pubkey), `fetchMarket(${marketPda})`);
  if (!mAcct) {
    console.warn(`[resolver] Market not found: ${marketPda}`);
    return null;
  }
  if (mAcct.resolved) {
    console.log(`[resolver] Already resolved: ${marketPda} (winningSide=${mAcct.winningSide})`);
    return { alreadyResolved: true, winningSide: mAcct.winningSide === 1 ? "yes" : "no" };
  }

  const endTs = mAcct.endTs.toNumber();
  const chainNow = await getChainUnixTime(connection);
  if (chainNow < endTs) {
    console.log(`[resolver] Not yet expired: ${marketPda} (${endTs - chainNow}s remaining)`);
    return null;
  }

  const reading = await withRetry(
    () => core.fetchPythDevnetPrice(connection, asset),
    `fetchPyth(${asset})`,
  );
  const guard = core.validatePythForResolution(reading, endTs, {
    nowTs: chainNow,
    maxConfRatio: core.PYTH_MAX_CONF_RATIO,
    maxStalenessSecs,
  });
  if (!guard.ok) {
    console.warn(`[resolver] Guard BLOCKED ${marketPda}: ${guard.reasons.join("; ")}`);
    return null;
  }
  if (guard.warnings.length > 0) {
    console.warn(`[resolver] Guard warnings for ${marketPda}: ${guard.warnings.join("; ")}`);
  }

  const side =
    direction === "below"
      ? reading.price < strike
        ? "yes"
        : "no"
      : reading.price > strike
        ? "yes"
        : "no";

  const memoText = core.formatPythResolveMemo({
    marketPda,
    reading,
    strikePrice: strike,
    outcome: side.toUpperCase(),
  });

  console.log(
    `[resolver] Binary ${marketPda}: ${asset}=$${reading.price.toFixed(4)} (${direction} $${strike}) => ${side.toUpperCase()}`,
  );
  console.log(`[resolver] Memo: ${memoText}`);

  if (dryRun) {
    console.log("[resolver] --dry-run enabled; skipping TX broadcast.");
    return { dryRun: true, side, memoText, price: reading.price, slot: reading.postedSlot };
  }

  const sig = await sendAtomicResolveWithPythMemo({
    client,
    provider,
    payer: keypair,
    market: pubkey,
    side,
    memoText,
  });
  console.log(`[resolver] RESOLVED ${marketPda} => ${side.toUpperCase()} | ${core.solscanDevnetTxUrl(sig)}`);
  return { signature: sig, side, memoText, price: reading.price, slot: reading.postedSlot };
}

async function resolveMultiOutcomeGroup({ client, connection, provider, keypair, groupEntry, maxStalenessSecs, dryRun }) {
  const groupPk = new PublicKey(groupEntry.groupPda);
  const gAcct = await withRetry(() => client.fetchGroup(groupPk), `fetchGroup(${groupEntry.groupPda})`);
  if (!gAcct) return null;
  if (gAcct.resolved) {
    console.log(`[resolver] Group already resolved: ${groupEntry.groupPda} (winningLeg=${gAcct.winningLeg})`);
    return { alreadyResolved: true, winningLeg: gAcct.winningLeg };
  }

  const endTs = gAcct.endTs.toNumber();
  const chainNow = await getChainUnixTime(connection);
  if (chainNow < endTs) {
    console.log(`[resolver] Group not yet expired: ${groupEntry.groupPda} (${endTs - chainNow}s remaining)`);
    return null;
  }

  const reading = await withRetry(
    () => core.fetchPythDevnetPrice(connection, groupEntry.asset),
    `fetchPyth(${groupEntry.asset})`,
  );
  const guard = core.validatePythForResolution(reading, endTs, {
    nowTs: chainNow,
    maxConfRatio: core.PYTH_MAX_CONF_RATIO,
    maxStalenessSecs,
  });
  if (!guard.ok) {
    console.warn(`[resolver] Group guard BLOCKED ${groupEntry.groupPda}: ${guard.reasons.join("; ")}`);
    return null;
  }

  const winningLeg = determineWinningBucket(reading.price, groupEntry.thresholds);
  const memoText = core.formatPythResolveMemo({
    marketPda: groupEntry.groupPda,
    reading,
    strikePrice: groupEntry.thresholds.join("|"),
    outcome: `LEG_${winningLeg}`,
  });

  console.log(
    `[resolver] Group ${groupEntry.groupPda}: ${groupEntry.asset}=$${reading.price.toFixed(4)} => winningLeg=${winningLeg} (${groupEntry.legs[winningLeg]?.label})`,
  );
  if (dryRun) {
    console.log("[resolver] --dry-run enabled; skipping group resolution.");
    return { dryRun: true, winningLeg, memoText };
  }

  // Atomic [SPL Memo Pyth Proof + resolveGroup]
  const resolveGroupIx = await client.ix.resolveGroup({
    authority: keypair.publicKey,
    group: groupPk,
    winningLeg,
  });
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: core.PM_AMM_COMPUTE_UNITS_DEFAULT }),
    buildMemoIx(memoText, keypair.publicKey),
    resolveGroupIx,
  );
  const groupSig = await withRetry(
    () => provider.sendAndConfirm(tx, [], { commitment: "confirmed" }),
    "atomicResolveGroup",
  );
  console.log(`[resolver] Group header RESOLVED | ${core.solscanDevnetTxUrl(groupSig)}`);

  // Cascade permissionless resolveGroupLeg for every leg
  const legSigs = [];
  for (const leg of groupEntry.legs) {
    const legIx = await client.ix.resolveGroupLeg({
      group: groupPk,
      market: new PublicKey(leg.marketPda),
      legIndex: leg.legIndex,
    });
    const legTx = new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: core.PM_AMM_COMPUTE_UNITS_DEFAULT }),
      legIx,
    );
    const sig = await withRetry(
      () => provider.sendAndConfirm(legTx, [], { commitment: "confirmed" }),
      `resolveGroupLeg(${leg.legIndex})`,
    );
    legSigs.push({ legIndex: leg.legIndex, signature: sig });
  }
  return { signature: groupSig, winningLeg, memoText, legSigs };
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const maxStalenessSecs = Number(getArg("--max-staleness", String(core.PYTH_DEFAULT_MAX_STALENESS_SECS)));
  const singleMarket = getArg("--market");

  const { connection, keypair, provider, client } = createDevnetContext();
  console.log(`=== GaussPerp Pyth Devnet Oracle Resolver (dryRun=${dryRun}) ===`);

  if (singleMarket) {
    const asset = getArg("--asset", "SOL");
    const strike = Number(getArg("--strike", "70"));
    const direction = getArg("--dir", "above");
    await resolveSingleBinary({
      client,
      connection,
      provider,
      keypair,
      marketPda: singleMarket,
      asset,
      strike,
      direction,
      maxStalenessSecs,
      dryRun,
    });
    return;
  }

  const registry = readJsonSafe(MARKETS_CONFIG_PATH);
  if (!registry) {
    console.log(`[resolver] No registry found at ${MARKETS_CONFIG_PATH}. Run seed-markets.cjs first or pass --market <PDA>.`);
    return;
  }

  let updated = false;
  for (const m of registry.binaryMarkets || []) {
    if (m.resolved) continue;
    const res = await resolveSingleBinary({
      client,
      connection,
      provider,
      keypair,
      marketPda: m.marketPda,
      asset: m.asset,
      strike: m.strike,
      direction: m.direction,
      maxStalenessSecs,
      dryRun,
    });
    if (res && res.signature) {
      m.resolved = true;
      m.winningSide = res.side;
      m.resolveSig = res.signature;
      m.resolveMemo = res.memoText;
      updated = true;
    }
  }

  for (const g of registry.groups || []) {
    if (g.resolved) continue;
    const res = await resolveMultiOutcomeGroup({
      client,
      connection,
      provider,
      keypair,
      groupEntry: g,
      maxStalenessSecs,
      dryRun,
    });
    if (res && res.signature) {
      g.resolved = true;
      g.winningLeg = res.winningLeg;
      g.resolveSig = res.signature;
      g.legResolveSigs = res.legSigs;
      updated = true;
    }
  }

  if (updated && !dryRun) {
    writeJsonPretty(MARKETS_CONFIG_PATH, registry);
    console.log(`[resolver] Updated ${MARKETS_CONFIG_PATH}`);
  }
}

main().catch((err) => {
  console.error("[oracle-resolver FAILED]", err);
  process.exit(1);
});
