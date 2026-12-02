"use strict";

/**
 * GaussPerp Complete ALL-6 @pm-amm/sdk On-Chain Devnet Lifecycle Proofs
 *
 * Executes real signed Solana Devnet transactions completing the remaining two
 * @pm-amm/sdk protocol primitives end-to-end:
 *
 *   A. Crowd Commitment Vault Lifecycle:
 *      createVault (65s commit, min 10 mUSDC) -> vaultCommit YES + NO
 *      -> wait commitEndTs -> launchVaultMarket -> claimCommitter
 *      -> atomic [SPL Memo + pm-AMM swap] on the launched market
 *
 *   B. 1v1 Perp Directional Duel (Bet Vault v2) Lifecycle:
 *      createBetVault (65s commit, min 10 mUSDC, 50% LP split)
 *      -> builder betCommit YES (8 mUSDC)
 *      -> ephemeral in-memory E2E test counterparty betCommit NO (8 mUSDC)
 *         (strictly labeled as documented single protocol E2E verification)
 *      -> wait commitEndTs -> launchBetVault
 *      -> atomic [SPL Memo + pm-AMM swap] on the launched duel AMM tail
 *
 * Persists all confirmed Solscan Devnet signatures & PDAs to:
 *   packages/bots/config/lifecycle_proofs.json
 */
const {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
} = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferInstruction,
  getAssociatedTokenAddressSync,
} = require("@solana/spl-token");
const { PmAmmClient } = require("@pm-amm/sdk");
const core = require("@gaussperp/core");
const {
  LIFECYCLE_PROOFS_PATH,
  createDevnetContext,
  getChainUnixTime,
  getWalletBalances,
  sendAtomicSwapWithMemo,
  sleep,
  withRetry,
  writeJsonPretty,
} = require("./lib/devnet.cjs");

async function main() {
  const startedAt = new Date().toISOString();
  console.log("=== GaussPerp Commitment Vault & 1v1 Bet Vault v2 Devnet Lifecycle Proofs ===");

  const { rpc, connection, keypair, provider, client } = createDevnetContext();
  console.log(`[env] RPC=${rpc}`);
  console.log(`[env] Program=${core.PM_AMM_PROGRAM_ID_STR}`);
  console.log(`[env] Builder=${keypair.publicKey.toBase58()}`);

  const initialBal = await getWalletBalances(connection, keypair.publicKey);
  console.log(`[env] Balances: ${initialBal.sol.toFixed(4)} SOL · ${initialBal.usdc.toFixed(2)} mUSDC`);
  if (initialBal.sol < 0.15 || initialBal.usdc < 40) {
    throw new Error(
      `Insufficient builder Devnet balances (${initialBal.sol.toFixed(4)} SOL, ${initialBal.usdc.toFixed(2)} mUSDC). Need >= 0.15 SOL and >= 40 mUSDC.`,
    );
  }

  // Anchor strike prices to live Solana Devnet Pyth SOL/USD
  const pythSol = await withRetry(
    () => core.fetchPythDevnetPrice(connection, "SOL"),
    "fetchPythDevnetPrice(SOL)",
  ).catch(() => null);
  const solSpot = pythSol?.price ?? 72.5;
  const vaultStrike = Math.round(solSpot * 1.03);
  const duelStrike = Math.round(solSpot * 1.01);
  console.log(`[pyth] SOL/USD=$${solSpot.toFixed(4)} -> vaultStrike=$${vaultStrike}, duelStrike=$${duelStrike}`);

  // ---------------------------------------------------------------------------
  // PHASE 1: Create & fund Commitment Vault + Bet Vault v2 concurrently
  //          so both 65s commit windows tick down in parallel!
  // ---------------------------------------------------------------------------
  const vaultName = `[GP] E2E SOL > $${vaultStrike} Vault`.slice(0, 64);
  console.log(`\n[vault 1/5] Creating Commitment Vault "${vaultName}" (commit=65s, min=10 mUSDC)...`);
  const createdVault = await withRetry(
    () =>
      client.send.createVault({
        name: vaultName,
        commitDurationSecs: 65,
        marketDurationSecs: 3600,
        minTotalUsdc: 10,
      }),
    "createVault",
  );
  const vaultPk = new PublicKey(createdVault.vaultPda);
  console.log(`[vault 1/5] Created vaultPda=${createdVault.vaultPda} | ${core.solscanDevnetTxUrl(createdVault.signature)}`);

  console.log("[vault 2/5] Committing 7 mUSDC YES + 5 mUSDC NO (total 12 mUSDC >= 10 min, 58.3% YES seed)...");
  const vaultCommitYesSig = await withRetry(
    () => client.send.vaultCommit(vaultPk, "yes", 7),
    "vaultCommit(yes)",
  );
  await sleep(1000);
  const vaultCommitNoSig = await withRetry(
    () => client.send.vaultCommit(vaultPk, "no", 5),
    "vaultCommit(no)",
  );
  console.log(`[vault 2/5] Commits OK | YES=${vaultCommitYesSig} | NO=${vaultCommitNoSig}`);

  // Ephemeral in-memory E2E counterparty for documented 1v1 Bet Vault v2 lifecycle verification
  const counterparty = Keypair.generate();
  const cpSolLamports = Math.round(0.025 * LAMPORTS_PER_SOL);
  const cpUsdcAmount = 8;
  const cpUsdcMicro = cpUsdcAmount * core.USDC_SCALE;

  console.log(
    `\n[bet 1/4] Funding ephemeral E2E test counterparty ${counterparty.publicKey.toBase58()} (0.025 SOL + ${cpUsdcAmount} mUSDC)...`,
  );
  const builderUsdcAta = getAssociatedTokenAddressSync(core.DEVNET_USDC_MINT, keypair.publicKey);
  const cpUsdcAta = getAssociatedTokenAddressSync(core.DEVNET_USDC_MINT, counterparty.publicKey);
  const fundCpTx = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: keypair.publicKey,
      toPubkey: counterparty.publicKey,
      lamports: cpSolLamports,
    }),
    createAssociatedTokenAccountIdempotentInstruction(
      keypair.publicKey,
      cpUsdcAta,
      counterparty.publicKey,
      core.DEVNET_USDC_MINT,
    ),
    createTransferInstruction(builderUsdcAta, cpUsdcAta, keypair.publicKey, cpUsdcMicro),
  );
  const fundCpSig = await withRetry(
    () => provider.sendAndConfirm(fundCpTx, [], { commitment: "confirmed" }),
    "fundCounterparty",
  );
  console.log(`[bet 1/4] Counterparty funded | ${core.solscanDevnetTxUrl(fundCpSig)}`);

  const duelName = `[GP] E2E SOL Duel > $${duelStrike}`.slice(0, 64);
  console.log(`[bet 2/4] Creating 1v1 Bet Vault v2 "${duelName}" (commit=65s, min=10 mUSDC, 50% LP)...`);
  const createdBet = await withRetry(
    () =>
      client.send.createBetVault({
        name: duelName,
        commitDurationSecs: 65,
        marketDurationSecs: 3600,
        minTotal: 10,
        lpBps: 5000,
      }),
    "createBetVault",
  );
  const betVaultPk = new PublicKey(createdBet.betVaultPda);
  console.log(`[bet 2/4] Created betVaultPda=${createdBet.betVaultPda} | ${core.solscanDevnetTxUrl(createdBet.signature)}`);

  console.log("[bet 3/4] Executing 2-wallet 1v1 stakes: Builder 8 mUSDC YES vs Counterparty 8 mUSDC NO...");
  const betCommitYesSig = await withRetry(
    () => client.send.betCommit(betVaultPk, "yes", 8),
    "betCommit(yes)",
  );

  const cpProvider = new AnchorProvider(connection, new Wallet(counterparty), {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  });
  const cpClient = PmAmmClient.fromProvider(
    cpProvider,
    core.PM_AMM_PROGRAM_ID,
    core.DEVNET_USDC_MINT,
  );
  const betCommitNoSig = await withRetry(
    () => cpClient.send.betCommit(betVaultPk, "no", cpUsdcAmount),
    "betCommit(no, counterparty)",
  );
  console.log(`[bet 3/4] 1v1 stakes confirmed | YES=${betCommitYesSig} | NO=${betCommitNoSig}`);

  // ---------------------------------------------------------------------------
  // PHASE 2: Wait for Solana chain clock to pass BOTH commitEndTs windows
  // ---------------------------------------------------------------------------
  await sleep(1500);
  const vaultAcct = await withRetry(() => client.fetchVault(vaultPk), "fetchVault");
  const betAcct = await withRetry(() => client.fetchBetVault(betVaultPk), "fetchBetVault");
  const vaultCommitEndTs = vaultAcct.commitEndTs.toNumber();
  const betCommitEndTs = betAcct.commitEndTs.toNumber();
  const targetTs = Math.max(vaultCommitEndTs, betCommitEndTs);

  while (true) {
    const chainNow = await getChainUnixTime(connection);
    const remaining = targetTs - chainNow;
    if (remaining <= -3) break;
    const waitSecs = Math.min(Math.max(remaining + 4, 5), 20);
    console.log(`[wait] Waiting for commit windows to close (remaining=${remaining}s, sleeping ${waitSecs}s)...`);
    await sleep(waitSecs * 1000);
  }

  // ---------------------------------------------------------------------------
  // PHASE 3: Launch Commitment Vault -> claimCommitter -> 1 swap on launched market
  // ---------------------------------------------------------------------------
  console.log("\n[vault 3/5] Launching Commitment Vault pm-AMM market...");
  const launchedVault = await withRetry(
    () => client.send.launchVaultMarket(vaultPk),
    "launchVaultMarket",
  );
  const launchedVaultMarketPk = new PublicKey(launchedVault.marketPda);
  console.log(
    `[vault 3/5] Launched marketId=${launchedVault.marketId} pda=${launchedVault.marketPda} | ${core.solscanDevnetTxUrl(launchedVault.signature)}`,
  );

  await sleep(1500);
  console.log("[vault 4/5] Claiming committer LP position (claimCommitter)...");
  const claimCommitterSig = await withRetry(
    () => client.send.claimCommitter(vaultPk, launchedVaultMarketPk),
    "claimCommitter",
  );
  await sleep(1200);
  const claimedLpPos = await withRetry(
    () => client.fetchLpPosition(launchedVaultMarketPk, keypair.publicKey),
    "fetchLpPosition(vault-launched)",
  );
  console.log(
    `[vault 4/5] claimCommitter OK | LP shares=${claimedLpPos?.shares?.toString() ?? "0"} | ${core.solscanDevnetTxUrl(claimCommitterSig)}`,
  );

  console.log("[vault 5/5] Executing 1 atomic swap (2 mUSDC -> YES) on the launched Commitment Vault market...");
  const launchedVaultMarketAcct = await withRetry(
    () => client.fetchMarket(launchedVaultMarketPk),
    "fetchMarket(vault-launched)",
  );
  const vaultSwapQuote = core.quoteSwap(
    launchedVaultMarketAcct,
    "usdcToYes",
    2_000_000,
    await getChainUnixTime(connection),
  );
  const vaultLaunchedSwapSig = await sendAtomicSwapWithMemo({
    client,
    provider,
    payer: keypair,
    market: launchedVaultMarketPk,
    direction: "usdcToYes",
    amountInMicro: 2_000_000,
    minOutputMicro: core.minOutput(vaultSwapQuote, 150),
    memoText: `GAUSSPERP_VAULT_LAUNCH_SWAP|vault=${createdVault.vaultPda.slice(0, 12)}|2USDC`,
    creatorAuthority: launchedVaultMarketAcct.authority,
  });
  console.log(`[vault 5/5] Launched vault market swap OK | ${core.solscanDevnetTxUrl(vaultLaunchedSwapSig)}`);

  // ---------------------------------------------------------------------------
  // PHASE 4: Launch 1v1 Perp Duel Bet Vault v2 + verify spawned AMM tail
  // ---------------------------------------------------------------------------
  console.log("\n[bet 4/4] Launching 1v1 Perp Duel Bet Vault v2 live AMM...");
  const launchedBet = await withRetry(
    () => client.send.launchBetVault(betVaultPk),
    "launchBetVault",
  );
  const launchedBetMarketPk = new PublicKey(launchedBet.marketPda);
  console.log(
    `[bet 4/4] Launched Bet Vault AMM marketId=${launchedBet.marketId} pda=${launchedBet.marketPda} | ${core.solscanDevnetTxUrl(launchedBet.signature)}`,
  );

  await sleep(1500);
  const launchedBetMarketAcct = await withRetry(
    () => client.fetchMarket(launchedBetMarketPk),
    "fetchMarket(bet-launched)",
  );
  const betSwapQuote = core.quoteSwap(
    launchedBetMarketAcct,
    "usdcToYes",
    2_000_000,
    await getChainUnixTime(connection),
  );
  const betLaunchedSwapSig = await sendAtomicSwapWithMemo({
    client,
    provider,
    payer: keypair,
    market: launchedBetMarketPk,
    direction: "usdcToYes",
    amountInMicro: 2_000_000,
    minOutputMicro: core.minOutput(betSwapQuote, 150),
    memoText: `GAUSSPERP_DUEL_LAUNCH_SWAP|bet=${createdBet.betVaultPda.slice(0, 12)}|2USDC`,
    creatorAuthority: launchedBetMarketAcct.authority,
  });
  console.log(`[bet 4/4] Launched Duel AMM swap OK | ${core.solscanDevnetTxUrl(betLaunchedSwapSig)}`);

  const finalBal = await getWalletBalances(connection, keypair.publicKey);
  const proofs = {
    protocol: "GaussPerp",
    cluster: "devnet",
    programId: core.PM_AMM_PROGRAM_ID_STR,
    collateralMint: core.DEVNET_USDC_MINT_STR,
    builderPubkey: keypair.publicKey.toBase58(),
    startedAt,
    completedAt: new Date().toISOString(),
    note: "Single documented protocol E2E lifecycle verification for Commitment Vault & 1v1 Bet Vault v2.",
    commitmentVaultLifecycle: {
      name: vaultName,
      vaultId: createdVault.vaultId,
      vaultPda: createdVault.vaultPda,
      vaultSolscanUrl: core.solscanDevnetAccountUrl(createdVault.vaultPda),
      launchedMarketId: launchedVault.marketId,
      launchedMarketPda: launchedVault.marketPda,
      launchedMarketSolscanUrl: core.solscanDevnetAccountUrl(launchedVault.marketPda),
      claimedLpSharesRaw: claimedLpPos?.shares?.toString() ?? "0",
      transactions: {
        createVault: {
          signature: createdVault.signature,
          url: core.solscanDevnetTxUrl(createdVault.signature),
        },
        vaultCommitYes: {
          amountUsdc: 7,
          signature: vaultCommitYesSig,
          url: core.solscanDevnetTxUrl(vaultCommitYesSig),
        },
        vaultCommitNo: {
          amountUsdc: 5,
          signature: vaultCommitNoSig,
          url: core.solscanDevnetTxUrl(vaultCommitNoSig),
        },
        launchVaultMarket: {
          signature: launchedVault.signature,
          url: core.solscanDevnetTxUrl(launchedVault.signature),
        },
        claimCommitter: {
          signature: claimCommitterSig,
          url: core.solscanDevnetTxUrl(claimCommitterSig),
        },
        postLaunchSwap: {
          amountUsdc: 2,
          direction: "usdcToYes",
          signature: vaultLaunchedSwapSig,
          url: core.solscanDevnetTxUrl(vaultLaunchedSwapSig),
        },
      },
    },
    betVaultLifecycle: {
      name: duelName,
      vaultId: createdBet.vaultId,
      betVaultPda: createdBet.betVaultPda,
      betVaultSolscanUrl: core.solscanDevnetAccountUrl(createdBet.betVaultPda),
      e2eTestCounterpartyPubkey: counterparty.publicKey.toBase58(),
      launchedMarketId: launchedBet.marketId,
      launchedMarketPda: launchedBet.marketPda,
      launchedMarketSolscanUrl: core.solscanDevnetAccountUrl(launchedBet.marketPda),
      transactions: {
        fundE2eCounterparty: {
          sol: 0.025,
          usdc: cpUsdcAmount,
          signature: fundCpSig,
          url: core.solscanDevnetTxUrl(fundCpSig),
        },
        createBetVault: {
          signature: createdBet.signature,
          url: core.solscanDevnetTxUrl(createdBet.signature),
        },
        betCommitYes: {
          amountUsdc: 8,
          wallet: keypair.publicKey.toBase58(),
          signature: betCommitYesSig,
          url: core.solscanDevnetTxUrl(betCommitYesSig),
        },
        betCommitNo: {
          amountUsdc: cpUsdcAmount,
          wallet: counterparty.publicKey.toBase58(),
          role: "ephemeral_e2e_test_counterparty",
          signature: betCommitNoSig,
          url: core.solscanDevnetTxUrl(betCommitNoSig),
        },
        launchBetVault: {
          signature: launchedBet.signature,
          url: core.solscanDevnetTxUrl(launchedBet.signature),
        },
        postLaunchSwap: {
          amountUsdc: 2,
          direction: "usdcToYes",
          signature: betLaunchedSwapSig,
          url: core.solscanDevnetTxUrl(betLaunchedSwapSig),
        },
      },
    },
    balances: {
      initial: initialBal,
      final: finalBal,
    },
  };

  writeJsonPretty(LIFECYCLE_PROOFS_PATH, proofs);
  console.log(`\n=== ALL LIFECYCLE PROOFS CONFIRMED ON SOLANA DEVNET! Saved to ${LIFECYCLE_PROOFS_PATH} ===`);
}

main().catch((err) => {
  console.error("\n[complete-lifecycle FAILED]", err);
  process.exit(1);
});
