"use strict";

/**
 * GaussPerp Full-Lifecycle Solana Devnet E2E Verification Proof
 *
 * Executes ZERO-MOCK real signed Solana Devnet transactions on program
 * `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`:
 *   1. Auto-fund Devnet builder wallet via free faucet (1,000 mUSDC + 0.2 SOL)
 *   2. Read live Solana Devnet Pyth SOL/USD PriceUpdateV2 to pick realistic strike
 *   3. Create live 300s test market (seeded with 20 mUSDC)
 *   4. Atomic [ComputeBudget + Dual ATAs + SPL Memo + usdcToYes] swap (5 mUSDC)
 *      -> Verify quoteSwap() vs actual on-chain YES ATA delta < 0.5%
 *   5. Atomic [ComputeBudget + Dual ATAs + SPL Memo + usdcToNo] swap (3 mUSDC)
 *      -> Verify quoteSwap() vs actual on-chain NO ATA delta < 0.5%
 *   6. Deposit LP (+10 mUSDC), wait 20s for real L_eff(t) decay, call accrue() + claimLpResiduals()
 *   7. Wait until Solana chainTime >= endTs + 3
 *   8. Re-read live Pyth Devnet SOL/USD PriceUpdateV2, validate safety guards,
 *      execute atomic [SPL Memo Pyth Proof + resolveMarket]
 *   9. Execute claimWinnings() and verify 1:1 mUSDC payout
 *  10. Persist full Solscan-verifiable TX audit log into `config/e2e_proof.json`
 */
const { PublicKey } = require("@solana/web3.js");
const core = require("@gaussperp/core");
const {
  E2E_PROOF_PATH,
  createDevnetContext,
  ensureBuilderFunded,
  getChainUnixTime,
  getRawTokenBalance,
  getWalletBalances,
  sendAtomicResolveWithPythMemo,
  sendAtomicSwapWithMemo,
  sleep,
  withRetry,
  writeJsonPretty,
} = require("./lib/devnet.cjs");

async function main() {
  const startedAt = new Date().toISOString();
  console.log("=== GaussPerp Live Solana Devnet E2E Proof ===");
  const { rpc, connection, keypair, provider, client } = createDevnetContext();
  console.log(`[env] RPC=${rpc}`);
  console.log(`[env] Program=${core.PM_AMM_PROGRAM_ID_STR}`);
  console.log(`[env] Builder=${keypair.publicKey.toBase58()}`);

  const { faucetSig, balances: initialBal } = await ensureBuilderFunded(
    connection,
    keypair.publicKey,
    { minSol: 0.08, minUsdc: 60 },
  );

  // 1. Live Pyth Devnet SOL/USD price read
  const initialPyth = await withRetry(
    () => core.fetchPythDevnetPrice(connection, "SOL"),
    "fetchPythDevnetPrice(SOL)",
  );
  // Set strike $4 below live SOL price so YES settles decisively in-the-money while realistic
  const strikePrice = Math.max(1, Math.floor(initialPyth.price - 4));
  const marketName = `[GP] E2E SOL > $${strikePrice} [PYTH:SOL]`;
  console.log(
    `[pyth] Initial SOL/USD = $${initialPyth.price.toFixed(4)} ± $${initialPyth.conf.toFixed(4)} (slot=${initialPyth.postedSlot}) -> strike=$${strikePrice}`,
  );

  // 2. Create 360s test market (buffer over on-chain 300s min to absorb RPC/local clock skew)
  console.log(`[step 1/7] Creating 360s Devnet market: "${marketName}" (20 mUSDC seed)...`);
  const created = await withRetry(
    () =>
      client.send.createMarket({
        name: marketName,
        durationSecs: 360,
        initialPriceBps: 5000,
        depositUsdc: 20,
      }),
    "createMarket",
  );
  const market = new PublicKey(created.marketPda);
  const yesMint = client.yesMint(market);
  const noMint = client.noMint(market);
  console.log(
    `[step 1/7] Created marketId=${created.marketId} pda=${created.marketPda} | ${core.solscanDevnetTxUrl(created.signature)}`,
  );

  await sleep(1500);
  let mAcct = await withRetry(() => client.fetchMarket(market), "fetchMarket(post-create)");
  const endTs = mAcct.endTs.toNumber();
  const state0 = core.marketState(mAcct, await getChainUnixTime(connection));
  console.log(
    `[state] initial price=${(state0.price * 100).toFixed(2)}% endTs=${endTs} (${state0.secondsLeft}s left)`,
  );

  // 3. Atomic usdcToYes swap (5 mUSDC) + quote accuracy check
  const yesSwapIn = 5_000_000;
  const now1 = await getChainUnixTime(connection);
  const yesQuote = core.quoteSwap(mAcct, "usdcToYes", yesSwapIn, now1);
  const yesMinOut = core.minOutput(yesQuote, 100); // 1% slippage tolerance
  const yesBefore = await getRawTokenBalance(connection, yesMint, keypair.publicKey);
  const yesMemo = `GAUSSPERP_HEDGE|SOL|SHORT|10.0x|strike=${strikePrice}|side=YES|e2e=1`;

  console.log(
    `[step 2/7] Atomic usdcToYes (5 mUSDC) | quoted=${(yesQuote.out / 1e6).toFixed(6)} YES (fee=${(yesQuote.fee / 1e6).toFixed(4)})...`,
  );
  const yesSwapSig = await sendAtomicSwapWithMemo({
    client,
    provider,
    payer: keypair,
    market,
    direction: "usdcToYes",
    amountInMicro: yesSwapIn,
    minOutputMicro: yesMinOut,
    memoText: yesMemo,
    creatorAuthority: mAcct.authority,
  });
  await sleep(1500);
  const yesAfter = await getRawTokenBalance(connection, yesMint, keypair.publicKey);
  const yesActualOut = yesAfter - yesBefore;
  const yesQuoteErrPct =
    yesQuote.out > 0 ? (Math.abs(yesActualOut - yesQuote.out) / yesQuote.out) * 100 : 0;
  console.log(
    `[step 2/7] usdcToYes OK | actual=${(yesActualOut / 1e6).toFixed(6)} YES | quoteErr=${yesQuoteErrPct.toFixed(4)}% | ${core.solscanDevnetTxUrl(yesSwapSig)}`,
  );
  if (yesQuoteErrPct >= 0.5) {
    throw new Error(`usdcToYes quote divergence ${yesQuoteErrPct.toFixed(4)}% >= 0.5%`);
  }

  // 4. Atomic usdcToNo swap (3 mUSDC) + quote accuracy check
  mAcct = await withRetry(() => client.fetchMarket(market), "fetchMarket(pre-no-swap)");
  const noSwapIn = 3_000_000;
  const now2 = await getChainUnixTime(connection);
  const noQuote = core.quoteSwap(mAcct, "usdcToNo", noSwapIn, now2);
  const noMinOut = core.minOutput(noQuote, 100);
  const noBefore = await getRawTokenBalance(connection, noMint, keypair.publicKey);
  const noMemo = `GAUSSPERP_HEDGE|SOL|LONG|10.0x|strike=${strikePrice}|side=NO|e2e=1`;

  console.log(
    `[step 3/7] Atomic usdcToNo (3 mUSDC) | quoted=${(noQuote.out / 1e6).toFixed(6)} NO (fee=${(noQuote.fee / 1e6).toFixed(4)})...`,
  );
  const noSwapSig = await sendAtomicSwapWithMemo({
    client,
    provider,
    payer: keypair,
    market,
    direction: "usdcToNo",
    amountInMicro: noSwapIn,
    minOutputMicro: noMinOut,
    memoText: noMemo,
    creatorAuthority: mAcct.authority,
  });
  await sleep(1500);
  const noAfter = await getRawTokenBalance(connection, noMint, keypair.publicKey);
  const noActualOut = noAfter - noBefore;
  const noQuoteErrPct =
    noQuote.out > 0 ? (Math.abs(noActualOut - noQuote.out) / noQuote.out) * 100 : 0;
  console.log(
    `[step 3/7] usdcToNo OK | actual=${(noActualOut / 1e6).toFixed(6)} NO | quoteErr=${noQuoteErrPct.toFixed(4)}% | ${core.solscanDevnetTxUrl(noSwapSig)}`,
  );
  if (noQuoteErrPct >= 0.5) {
    throw new Error(`usdcToNo quote divergence ${noQuoteErrPct.toFixed(4)}% >= 0.5%`);
  }

  // 5. Deposit LP (+10 mUSDC) -> wait 20s for dynamic L_eff decay -> accrue -> claimLpResiduals
  console.log("[step 4/7] Depositing 10 mUSDC LP liquidity...");
  const depositLpSig = await withRetry(
    () => client.send.depositLiquidity(market, 10),
    "depositLiquidity",
  );
  console.log(`[step 4/7] depositLiquidity OK | ${core.solscanDevnetTxUrl(depositLpSig)}`);

  console.log("[step 5/7] Waiting 20s for real dynamic L_eff(t) decay before accrue + claimLpResiduals...");
  await sleep(20_000);

  const accrueSig = await withRetry(() => client.send.accrue(market), "accrue");
  console.log(`[step 5/7] accrue OK | ${core.solscanDevnetTxUrl(accrueSig)}`);

  const yesPreResidual = await getRawTokenBalance(connection, yesMint, keypair.publicKey);
  const noPreResidual = await getRawTokenBalance(connection, noMint, keypair.publicKey);
  const claimResidualsSig = await withRetry(
    () => client.send.claimLpResiduals(market),
    "claimLpResiduals",
  );
  await sleep(1500);
  const yesPostResidual = await getRawTokenBalance(connection, yesMint, keypair.publicKey);
  const noPostResidual = await getRawTokenBalance(connection, noMint, keypair.publicKey);
  const residualYesClaimed = yesPostResidual - yesPreResidual;
  const residualNoClaimed = noPostResidual - noPreResidual;
  console.log(
    `[step 5/7] claimLpResiduals OK | +${(residualYesClaimed / 1e6).toFixed(6)} YES, +${(residualNoClaimed / 1e6).toFixed(6)} NO | ${core.solscanDevnetTxUrl(claimResidualsSig)}`,
  );

  // 6. Wait for market expiry on Solana chain clock
  while (true) {
    const chainNow = await getChainUnixTime(connection);
    const remaining = endTs - chainNow;
    if (remaining <= -3) break;
    const waitSecs = Math.min(Math.max(remaining + 4, 5), 25);
    console.log(`[step 6/7] Waiting for market expiry (chainRemaining=${remaining}s, sleeping ${waitSecs}s)...`);
    await sleep(waitSecs * 1000);
  }

  // 7. Fetch live Pyth Devnet SOL/USD PriceUpdateV2 + safety check + atomic [Memo + resolveMarket]
  const resolvePyth = await withRetry(
    () => core.fetchPythDevnetPrice(connection, "SOL"),
    "fetchPythDevnetPrice(resolve)",
  );
  const chainNowResolve = await getChainUnixTime(connection);
  const guard = core.validatePythForResolution(resolvePyth, endTs, {
    nowTs: chainNowResolve,
    maxConfRatio: core.PYTH_MAX_CONF_RATIO,
    maxStalenessSecs: core.PYTH_DEFAULT_MAX_STALENESS_SECS,
  });
  if (!guard.ok) {
    throw new Error(`Pyth resolution guard failed: ${guard.reasons.join("; ")}`);
  }

  const winningSide = resolvePyth.price > strikePrice ? "yes" : "no";
  const resolveMemo = core.formatPythResolveMemo({
    marketPda: created.marketPda,
    reading: resolvePyth,
    strikePrice,
    outcome: winningSide.toUpperCase(),
  });
  console.log(
    `[step 6/7] Atomic Pyth Resolution: SOL=$${resolvePyth.price.toFixed(4)} vs strike=$${strikePrice} => ${winningSide.toUpperCase()}`,
  );
  console.log(`[step 6/7] Memo: ${resolveMemo}`);

  const resolveSig = await sendAtomicResolveWithPythMemo({
    client,
    provider,
    payer: keypair,
    market,
    side: winningSide,
    memoText: resolveMemo,
  });
  console.log(`[step 6/7] Atomic [Pyth Memo + resolveMarket] OK | ${core.solscanDevnetTxUrl(resolveSig)}`);

  // 8. Claim winnings 1:1 mUSDC & verify payout
  await sleep(1500);
  const winningMint = winningSide === "yes" ? yesMint : noMint;
  const winningTokensBefore = await getRawTokenBalance(connection, winningMint, keypair.publicKey);
  const usdcBeforeClaim = await getRawTokenBalance(connection, core.DEVNET_USDC_MINT, keypair.publicKey);

  console.log(
    `[step 7/7] Claiming winnings for ${(winningTokensBefore / 1e6).toFixed(6)} winning ${winningSide.toUpperCase()} tokens...`,
  );
  const claimWinningsSig = await withRetry(
    () => client.send.claimWinnings(market),
    "claimWinnings",
  );
  await sleep(1500);
  const usdcAfterClaim = await getRawTokenBalance(connection, core.DEVNET_USDC_MINT, keypair.publicKey);
  const usdcClaimedMicro = usdcAfterClaim - usdcBeforeClaim;
  const payoutRatio = winningTokensBefore > 0 ? usdcClaimedMicro / winningTokensBefore : 0;
  console.log(
    `[step 7/7] claimWinnings OK | +${(usdcClaimedMicro / 1e6).toFixed(6)} mUSDC (ratio=${payoutRatio.toFixed(6)}) | ${core.solscanDevnetTxUrl(claimWinningsSig)}`,
  );
  if (winningTokensBefore > 0 && Math.abs(usdcClaimedMicro - winningTokensBefore) > 5) {
    throw new Error(
      `Expected 1:1 mUSDC claim payout: tokens=${winningTokensBefore}, claimed=${usdcClaimedMicro}`,
    );
  }

  const finalBal = await getWalletBalances(connection, keypair.publicKey);
  const proof = {
    protocol: "GaussPerp",
    cluster: "devnet",
    programId: core.PM_AMM_PROGRAM_ID_STR,
    collateralMint: core.DEVNET_USDC_MINT_STR,
    builderPubkey: keypair.publicKey.toBase58(),
    startedAt,
    completedAt: new Date().toISOString(),
    market: {
      marketId: created.marketId,
      marketPda: created.marketPda,
      name: marketName,
      strikePrice,
      endTs,
      winningSide,
      referenceAppUrl: `${core.PM_AMM_REFERENCE_APP_URL}/market/${created.marketId}`,
      solscanAccountUrl: core.solscanDevnetAccountUrl(created.marketPda),
    },
    pythProof: {
      account: core.PYTH_DEVNET_FEEDS.SOL.account,
      owner: core.PYTH_RECEIVER_PROGRAM_ID_STR,
      feedIdHex: resolvePyth.feedIdHex,
      postedSlot: resolvePyth.postedSlot,
      rpcSlot: resolvePyth.rpcSlot,
      price: resolvePyth.price,
      conf: resolvePyth.conf,
      confRatio: resolvePyth.confRatio,
      publishTime: resolvePyth.publishTime,
      memoPayload: resolveMemo,
    },
    quoteVerification: {
      usdcToYes: {
        amountInMicro: yesSwapIn,
        quotedOutMicro: yesQuote.out,
        actualOutMicro: yesActualOut,
        errorPct: Number(yesQuoteErrPct.toFixed(4)),
        pass: yesQuoteErrPct < 0.5,
      },
      usdcToNo: {
        amountInMicro: noSwapIn,
        quotedOutMicro: noQuote.out,
        actualOutMicro: noActualOut,
        errorPct: Number(noQuoteErrPct.toFixed(4)),
        pass: noQuoteErrPct < 0.5,
      },
    },
    lpResiduals: {
      depositUsdc: 10,
      residualYesClaimedMicro: residualYesClaimed,
      residualNoClaimedMicro: residualNoClaimed,
    },
    claimVerification: {
      winningSide,
      winningTokensBurnedMicro: winningTokensBefore,
      usdcReceivedMicro: usdcClaimedMicro,
      exactOneToOne: Math.abs(usdcClaimedMicro - winningTokensBefore) <= 5,
    },
    transactions: {
      faucet: faucetSig ? { signature: faucetSig, url: core.solscanDevnetTxUrl(faucetSig) } : null,
      createMarket: { signature: created.signature, url: core.solscanDevnetTxUrl(created.signature) },
      atomicSwapUsdcToYes: { signature: yesSwapSig, url: core.solscanDevnetTxUrl(yesSwapSig) },
      atomicSwapUsdcToNo: { signature: noSwapSig, url: core.solscanDevnetTxUrl(noSwapSig) },
      depositLiquidity: { signature: depositLpSig, url: core.solscanDevnetTxUrl(depositLpSig) },
      accrue: { signature: accrueSig, url: core.solscanDevnetTxUrl(accrueSig) },
      claimLpResiduals: { signature: claimResidualsSig, url: core.solscanDevnetTxUrl(claimResidualsSig) },
      atomicPythResolve: { signature: resolveSig, url: core.solscanDevnetTxUrl(resolveSig) },
      claimWinnings: { signature: claimWinningsSig, url: core.solscanDevnetTxUrl(claimWinningsSig) },
    },
    balances: {
      initial: initialBal,
      final: finalBal,
    },
  };

  writeJsonPretty(E2E_PROOF_PATH, proof);
  console.log(`\n=== E2E VERIFICATION PASSED 100%! Saved proof to ${E2E_PROOF_PATH} ===`);
}

main().catch((err) => {
  console.error("\n[E2E FAILED]", err);
  process.exit(1);
});
