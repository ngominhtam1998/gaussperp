"use strict";

/**
 * Shared Solana Devnet helper library for @gaussperp/bots (Node CJS).
 *
 * Security invariants:
 * - Builder keypair lives strictly outside the git repo at:
 *     C:\Users\DELL\.gemini\antigravity\scratch\survival-30d\.private\solana_devnet_builder.json
 * - Never logs or exports secret key bytes.
 * - Strictly targets Solana Devnet mUSDC (3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ).
 */
const fs = require("fs");
const path = require("path");
const {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  TransactionInstruction,
} = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} = require("@solana/spl-token");
const { PmAmmClient, mapAnchorError } = require("@pm-amm/sdk");
const core = require("@gaussperp/core");

const DEFAULT_KEYPAIR_PATH =
  "C:\\Users\\DELL\\.gemini\\antigravity\\scratch\\survival-30d\\.private\\solana_devnet_builder.json";
const CONFIG_DIR = path.resolve(__dirname, "..", "config");
const MARKETS_CONFIG_PATH = path.join(CONFIG_DIR, "markets.json");
const E2E_PROOF_PATH = path.join(CONFIG_DIR, "e2e_proof.json");
const LIFECYCLE_PROOFS_PATH = path.join(CONFIG_DIR, "lifecycle_proofs.json");
const TRACTION_SNAPSHOT_PATH = path.join(CONFIG_DIR, "traction_snapshot.json");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getRpcUrl() {
  return process.env.SOLANA_RPC_URL || process.env.RPC_URL || core.DEVNET_RPC_URL;
}

function getKeypairPath() {
  return process.env.GAUSSPERP_WALLET || DEFAULT_KEYPAIR_PATH;
}

/** Load existing Devnet builder keypair or generate a brand-new one at the private path. */
function loadOrCreateBuilderKeypair() {
  const keyPath = getKeypairPath();
  if (fs.existsSync(keyPath)) {
    const raw = JSON.parse(fs.readFileSync(keyPath, "utf8"));
    return Keypair.fromSecretKey(Uint8Array.from(raw));
  }
  fs.mkdirSync(path.dirname(keyPath), { recursive: true });
  const kp = Keypair.generate();
  fs.writeFileSync(keyPath, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  console.log(`[wallet] Generated fresh Devnet builder keypair at ${keyPath}`);
  console.log(`[wallet] Public key: ${kp.publicKey.toBase58()} (secret bytes NEVER printed)`);
  return kp;
}

/** Create Connection + AnchorProvider + PmAmmClient bound strictly to Devnet mUSDC. */
function createDevnetContext() {
  const rpc = getRpcUrl();
  const connection = new Connection(rpc, { commitment: "confirmed", confirmTransactionInitialTimeout: 60_000 });
  const keypair = loadOrCreateBuilderKeypair();
  const provider = new AnchorProvider(connection, new Wallet(keypair), {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  });
  const client = PmAmmClient.fromProvider(
    provider,
    core.PM_AMM_PROGRAM_ID,
    core.DEVNET_USDC_MINT,
  );
  return { rpc, connection, keypair, provider, client };
}

/** Read raw 6-dp token balance (0 if ATA doesn't exist yet). */
async function getRawTokenBalance(connection, mint, owner) {
  const ata = getAssociatedTokenAddressSync(mint, owner);
  try {
    const bal = await connection.getTokenAccountBalance(ata, "confirmed");
    return Number(bal.value.amount);
  } catch {
    return 0;
  }
}

async function getWalletBalances(connection, owner) {
  const [lamports, usdcMicro] = await Promise.all([
    connection.getBalance(owner, "confirmed"),
    getRawTokenBalance(connection, core.DEVNET_USDC_MINT, owner),
  ]);
  return {
    sol: lamports / LAMPORTS_PER_SOL,
    usdc: usdcMicro / core.USDC_SCALE,
    usdcMicro,
  };
}

/**
 * Ensure builder wallet has enough Devnet SOL and mUSDC via official free faucet:
 *   POST https://pm-amm-devnet.vercel.app/api/faucet {"wallet":"<PUBKEY>"}
 *   -> 1,000 mUSDC + 0.2 SOL (no "role":"player", full builder drip)
 */
async function ensureBuilderFunded(connection, pubkey, opts = {}) {
  const minSol = opts.minSol ?? 0.08;
  const minUsdc = opts.minUsdc ?? 60;
  let bal = await getWalletBalances(connection, pubkey);
  console.log(
    `[fund] Initial balances for ${pubkey.toBase58()}: ${bal.sol.toFixed(4)} SOL · ${bal.usdc.toFixed(2)} mUSDC`,
  );

  let faucetSig = null;
  if (bal.sol < minSol || bal.usdc < minUsdc) {
    console.log(`[fund] Calling official Devnet faucet (${core.DEVNET_FAUCET_URL})...`);
    const res = await fetch(core.DEVNET_FAUCET_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet: pubkey.toBase58() }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && body.ok) {
      faucetSig = body.signature;
      console.log(
        `[fund] Faucet drip OK: +${body.amount} mUSDC, +${body.sol ?? 0} SOL | tx=${faucetSig}`,
      );
      await connection.confirmTransaction(faucetSig, "confirmed");
      await sleep(1500);
      bal = await getWalletBalances(connection, pubkey);
    } else if (res.status === 429) {
      console.warn(
        `[fund] Faucet rate-limited (429: ${body.error || "1/hr limit"}). Proceeding with existing balance.`,
      );
    } else {
      throw new Error(`Faucet request failed (${res.status}): ${JSON.stringify(body)}`);
    }
  }

  if (bal.sol < 0.02) {
    console.log("[fund] SOL still low; attempting Devnet SOL airdrop fallback (0.5 SOL)...");
    try {
      const sig = await connection.requestAirdrop(pubkey, 0.5 * LAMPORTS_PER_SOL);
      await connection.confirmTransaction(sig, "confirmed");
      bal = await getWalletBalances(connection, pubkey);
    } catch (err) {
      console.warn(`[fund] Airdrop fallback failed: ${err.message}`);
    }
  }

  console.log(
    `[fund] Ready balances: ${bal.sol.toFixed(4)} SOL · ${bal.usdc.toFixed(2)} mUSDC`,
  );
  if (bal.sol < 0.01) {
    throw new Error(
      `Insufficient Devnet SOL (${bal.sol} SOL, ${bal.usdc.toFixed(2)} mUSDC).\n` +
        `The PREDICT faucet currently dripped 0 SOL and public api.devnet.solana.com requestAirdrop returns 410 Gone.\n` +
        `Fund this Devnet builder address with 0.5-2 Devnet SOL at https://faucet.solana.com:\n` +
        `  ${pubkey.toBase58()}\n` +
        `Then re-run: pnpm run verify-e2e`,
    );
  }
  return { balances: bal, faucetSig };
}

/** Build standard SPL Memo v2 instruction (utf-8 payload signed by authority). */
function buildMemoIx(memoText, signerPubkey) {
  return new TransactionInstruction({
    programId: core.SPL_MEMO_PROGRAM_ID,
    keys: [{ pubkey: signerPubkey, isSigner: true, isWritable: false }],
    data: Buffer.from(memoText, "utf8"),
  });
}

/** Retry helper for transient Solana Devnet RPC 429 or blockhash congestion. */
async function withRetry(fn, label, maxAttempts = 4) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const mapped = mapAnchorError(err);
      const msg = mapped ? `Anchor ${mapped.code} (${mapped.name}): ${mapped.msg || ""}` : err.message;
      const isTransient =
        /429|Too Many Requests|blockhash|Blockhash|timeout|ETIMEDOUT|fetch failed|Node is behind|Transaction was not confirmed/i.test(
          msg,
        );
      if (!isTransient || attempt === maxAttempts) {
        throw new Error(`${label} failed (attempt ${attempt}/${maxAttempts}): ${msg}`);
      }
      const backoffMs = 2000 * attempt;
      console.warn(`[retry] ${label} attempt ${attempt} hit transient error (${msg}). Sleeping ${backoffMs}ms...`);
      await sleep(backoffMs);
    }
  }
  throw lastErr;
}

/**
 * Execute an atomic swap transaction combining:
 *   1. ComputeBudgetProgram.setComputeUnitLimit(1_400_000)
 *   2. Idempotent ATAs for BOTH YES and NO mints (+ USDC ATA) [SDK Gotcha #5]
 *   3. SPL Memo proof tag
 *   4. client.ix.swap(...)
 */
async function sendAtomicSwapWithMemo({
  client,
  provider,
  payer,
  market,
  direction,
  amountInMicro,
  minOutputMicro,
  memoText,
  creatorAuthority,
}) {
  const yesMint = client.yesMint(market);
  const noMint = client.noMint(market);
  const yesAta = getAssociatedTokenAddressSync(yesMint, payer.publicKey);
  const noAta = getAssociatedTokenAddressSync(noMint, payer.publicKey);
  const usdcAta = getAssociatedTokenAddressSync(core.DEVNET_USDC_MINT, payer.publicKey);

  const ixs = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: core.PM_AMM_COMPUTE_UNITS_HEAVY }),
    createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, yesAta, payer.publicKey, yesMint),
    createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, noAta, payer.publicKey, noMint),
    createAssociatedTokenAccountIdempotentInstruction(
      payer.publicKey,
      usdcAta,
      payer.publicKey,
      core.DEVNET_USDC_MINT,
    ),
  ];

  // Ensure creator's USDC fee ATA exists if creator differs from signer (allowOwnerOffCurve=true for vault PDAs)
  if (creatorAuthority && !creatorAuthority.equals(payer.publicKey)) {
    const creatorUsdcAta = getAssociatedTokenAddressSync(
      core.DEVNET_USDC_MINT,
      creatorAuthority,
      true,
    );
    ixs.push(
      createAssociatedTokenAccountIdempotentInstruction(
        payer.publicKey,
        creatorUsdcAta,
        creatorAuthority,
        core.DEVNET_USDC_MINT,
      ),
    );
  }

  if (memoText) {
    ixs.push(buildMemoIx(memoText, payer.publicKey));
  }

  const swapIx = await client.ix.swap({
    signer: payer.publicKey,
    market,
    direction,
    amountIn: Math.floor(amountInMicro),
    minOutput: Math.floor(minOutputMicro),
    creatorAuthority,
  });
  ixs.push(swapIx);

  const tx = new Transaction().add(...ixs);
  return withRetry(
    () => provider.sendAndConfirm(tx, [], { commitment: "confirmed" }),
    `atomicSwap(${direction})`,
  );
}

/**
 * Execute an atomic verifiable oracle resolution transaction combining:
 *   1. ComputeBudgetProgram.setComputeUnitLimit(400_000)
 *   2. SPL Memo Pyth Devnet Proof (slot, price, conf, pubTs, strike, outcome)
 *   3. client.ix.resolveMarket({ signer, market, side })
 */
async function sendAtomicResolveWithPythMemo({ client, provider, payer, market, side, memoText }) {
  const resolveIx = await client.ix.resolveMarket({
    signer: payer.publicKey,
    market,
    side,
  });
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: core.PM_AMM_COMPUTE_UNITS_DEFAULT }),
    buildMemoIx(memoText, payer.publicKey),
    resolveIx,
  );
  return withRetry(
    () => provider.sendAndConfirm(tx, [], { commitment: "confirmed" }),
    `atomicResolve(${side})`,
  );
}

/** Fetch current on-chain Solana Devnet block time (falls back to wall clock). */
async function getChainUnixTime(connection) {
  try {
    const slot = await connection.getSlot("confirmed");
    const bt = await connection.getBlockTime(slot);
    if (typeof bt === "number" && bt > 0) return bt;
  } catch {
    // ignore transient error
  }
  return Math.floor(Date.now() / 1000);
}

function readJsonSafe(filePath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJsonPretty(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
}

module.exports = {
  CONFIG_DIR,
  MARKETS_CONFIG_PATH,
  E2E_PROOF_PATH,
  LIFECYCLE_PROOFS_PATH,
  TRACTION_SNAPSHOT_PATH,
  sleep,
  getRpcUrl,
  loadOrCreateBuilderKeypair,
  createDevnetContext,
  getRawTokenBalance,
  getWalletBalances,
  ensureBuilderFunded,
  buildMemoIx,
  withRetry,
  sendAtomicSwapWithMemo,
  sendAtomicResolveWithPythMemo,
  getChainUnixTime,
  readJsonSafe,
  writeJsonPretty,
};
