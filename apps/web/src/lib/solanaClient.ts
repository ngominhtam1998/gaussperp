/**
 * Batched Solana Devnet RPC readers & atomic Transaction builders for GaussPerp.
 *
 * Enforces SPEC §4 guardrails:
 *  - Batched `fetchMarkets(client, pdas)` reads (prevents public Devnet 429s)
 *  - Visibility-aware polling (>= 15s, automatically paused when `document.hidden`)
 *  - Atomic `[ComputeBudget 1.4M + Dual YES/NO ATAs + USDC ATA + Creator ATA (allowOwnerOffCurve=true) + SPL Memo + ix.swap]`
 */
import { useEffect, useRef } from "react";
import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import type { AnchorProvider } from "@anchor-lang/core";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import type { LpPositionAccount, MarketAccount, PmAmmClient, SwapDirection } from "@pm-amm/sdk";
import {
  DEVNET_USDC_MINT,
  GAUSSPERP_MARKET_PREFIX,
  PM_AMM_COMPUTE_UNITS_HEAVY,
  PM_AMM_MARKET_ACCOUNT_SIZE,
  SPL_MEMO_PROGRAM_ID,
  decodeMarketName,
  fetchMarkets,
  marketState,
  pmAmmPoolValue,
  USDC_SCALE,
} from "@gaussperp/core";
import { parseMarketMeta } from "./format";
import type {
  LiveBetVaultItem,
  LiveGroupItem,
  LiveMarketItem,
  LiveVaultItem,
} from "./types";

/** Build standard Solana SPL Memo v2 instruction signed by payer. */
export function buildMemoIx(memoText: string, signer: PublicKey): TransactionInstruction {
  const bytes = new TextEncoder().encode(memoText);
  return new TransactionInstruction({
    programId: SPL_MEMO_PROGRAM_ID,
    keys: [{ pubkey: signer, isSigner: true, isWritable: false }],
    data: Buffer.from(bytes),
  });
}

/**
 * Atomic [ComputeBudget 1.4M + Dual YES/NO ATAs + USDC ATA + Creator ATA + SPL Memo + pm-AMM swap].
 */
export async function sendAtomicSwapWithMemo(args: {
  client: PmAmmClient;
  provider: AnchorProvider;
  payer: PublicKey;
  marketPda: PublicKey;
  creatorAuthority: PublicKey;
  direction: SwapDirection;
  amountInMicro: number;
  minOutputMicro: number;
  memoText?: string;
}): Promise<string> {
  const {
    client,
    provider,
    payer,
    marketPda,
    creatorAuthority,
    direction,
    amountInMicro,
    minOutputMicro,
    memoText,
  } = args;

  const yesMint = client.yesMint(marketPda);
  const noMint = client.noMint(marketPda);
  const yesAta = getAssociatedTokenAddressSync(yesMint, payer);
  const noAta = getAssociatedTokenAddressSync(noMint, payer);
  const usdcAta = getAssociatedTokenAddressSync(DEVNET_USDC_MINT, payer);

  const ixs: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: PM_AMM_COMPUTE_UNITS_HEAVY }),
    createAssociatedTokenAccountIdempotentInstruction(payer, yesAta, payer, yesMint),
    createAssociatedTokenAccountIdempotentInstruction(payer, noAta, payer, noMint),
    createAssociatedTokenAccountIdempotentInstruction(payer, usdcAta, payer, DEVNET_USDC_MINT),
  ];

  // Ensure creator's USDC fee ATA exists (allowOwnerOffCurve=true supports Vault PDA creators!)
  if (!creatorAuthority.equals(payer)) {
    const creatorUsdcAta = getAssociatedTokenAddressSync(
      DEVNET_USDC_MINT,
      creatorAuthority,
      true,
    );
    ixs.push(
      createAssociatedTokenAccountIdempotentInstruction(
        payer,
        creatorUsdcAta,
        creatorAuthority,
        DEVNET_USDC_MINT,
      ),
    );
  }

  if (memoText) {
    ixs.push(buildMemoIx(memoText, payer));
  }

  const swapIx = await client.ix.swap({
    signer: payer,
    market: marketPda,
    direction,
    amountIn: Math.floor(amountInMicro),
    minOutput: Math.floor(minOutputMicro),
    creatorAuthority,
  });
  ixs.push(swapIx);

  const tx = new Transaction().add(...ixs);
  return provider.sendAndConfirm(tx, [], { commitment: "confirmed" });
}

function bnNum(v: { toString(): string }): number {
  return Number(v.toString());
}

function toLiveMarketItem(
  publicKey: PublicKey,
  account: MarketAccount,
  nowSecs: number,
): LiveMarketItem {
  const name = decodeMarketName(account.name) || `Market #${account.marketId.toString()}`;
  const state = marketState(account, nowSecs);
  const poolValueUsdc = pmAmmPoolValue(state.price, state.lEff) / USDC_SCALE;
  const meta = parseMarketMeta(name);
  return {
    pda: publicKey.toBase58(),
    publicKey,
    marketId: account.marketId.toString(),
    name,
    isGaussPerp: name.startsWith(GAUSSPERP_MARKET_PREFIX),
    assetGuess: meta.assetGuess,
    strikeGuess: meta.strikeGuess,
    directionGuess: meta.directionGuess,
    account,
    state,
    poolValueUsdc,
  };
}

export interface DevnetMarketDirectory {
  totalProgramMarkets: number;
  mUsdcTotalCount: number;
  activeMarkets: LiveMarketItem[];
  gaussPerpMarkets: LiveMarketItem[];
  fetchedAt: number;
}

/** Seeded live GaussPerp Devnet binary markets for instant <200ms 1-RPC fast-path hydration. */
export const SEEDED_GP_BINARY_PDAS: string[] = [
  "434hfbuigvE6dhytAa5E2op6rc3v2hPKRJLkHby9AgkK", // [GP] SOL > $69 48h Shield (4.6x OTM crash hedge)
  "3XEVzBPdxcDMa7uwW9BoB6y5h3q1FLZqa2GE43ZfGh3d", // [GP] SOL > $75 48h
  "7SiErhK3xm2rNJcXtPJcfos84nXPxb4RkxByjdRmmZ6x", // [GP] BTC > $62500 48h
  "2G4Yd8UbUfFeBggjgn3c5GJGizMuAwDkeBFG8DKde94f", // [GP] ETH > $1750 48h
];

/**
 * Lightweight 1-call `getMultipleAccountsInfo` fast-path for seeded `[GP]` markets.
 * Guarantees instant UI hydration even when public Devnet `getProgramAccounts` rate-limits.
 */
export async function loadGaussPerpFastPath(client: PmAmmClient): Promise<LiveMarketItem[]> {
  const pdas = SEEDED_GP_BINARY_PDAS.map((s) => new PublicKey(s));
  const items = await refreshMarketsBatched(client, pdas);
  return items.filter((m) => !m.state.expired && !m.state.resolved && m.state.lEff > 0);
}

/**
 * Load active mUSDC markets from GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y.
 * Prioritizes `[GP]` GaussPerp markets, then highest active pool value.
 */
export async function loadDevnetMarkets(client: PmAmmClient): Promise<DevnetMarketDirectory> {
  const all = await client.fetchAllMarkets(PM_AMM_MARKET_ACCOUNT_SIZE);
  const nowSecs = Math.floor(Date.now() / 1000);

  const mUsdcItems: LiveMarketItem[] = [];
  for (const m of all) {
    if (!m.account.collateralMint.equals(DEVNET_USDC_MINT)) continue;
    try {
      mUsdcItems.push(toLiveMarketItem(m.publicKey, m.account, nowSecs));
    } catch {
      // skip malformed third-party Devnet account
    }
  }

  const gaussPerpMarkets = mUsdcItems
    .filter((m) => m.isGaussPerp)
    .sort((a, b) => Number(a.state.expired) - Number(b.state.expired) || b.poolValueUsdc - a.poolValueUsdc);

  const activeMarkets = mUsdcItems
    .filter((m) => !m.state.expired && !m.state.resolved && m.state.lEff > 0)
    .sort((a, b) => {
      if (a.isGaussPerp !== b.isGaussPerp) return a.isGaussPerp ? -1 : 1;
      return b.poolValueUsdc - a.poolValueUsdc;
    })
    .slice(0, 60);

  return {
    totalProgramMarkets: all.length,
    mUsdcTotalCount: mUsdcItems.length,
    activeMarkets,
    gaussPerpMarkets,
    fetchedAt: Date.now(),
  };
}

/** Re-fetch a targeted set of market PDAs in ONE single RPC call (`fetchMarkets`). */
export async function refreshMarketsBatched(
  client: PmAmmClient,
  pdas: PublicKey[],
): Promise<LiveMarketItem[]> {
  if (pdas.length === 0) return [];
  const accounts = await fetchMarkets(client, pdas);
  const nowSecs = Math.floor(Date.now() / 1000);
  const items: LiveMarketItem[] = [];
  accounts.forEach((acct, idx) => {
    if (acct) items.push(toLiveMarketItem(pdas[idx], acct, nowSecs));
  });
  return items;
}

/** Load live multi-outcome groups and batch-fetch all legs in ONE RPC call. */
export async function loadDevnetGroups(client: PmAmmClient): Promise<LiveGroupItem[]> {
  const rawGroups = await client.fetchAllGroups();
  const nowSecs = Math.floor(Date.now() / 1000);

  const sorted = rawGroups
    .map((g) => {
      const name = decodeMarketName(g.account.name) || `Group #${g.account.groupId.toString()}`;
      const isGaussPerp = name.startsWith(GAUSSPERP_MARKET_PREFIX);
      const endTs = bnNum(g.account.endTs);
      const active = !g.account.resolved && endTs > nowSecs;
      return { ...g, name, isGaussPerp, active, endTs };
    })
    .filter((g) => g.account.legCount >= 2)
    .sort((a, b) => {
      if (a.isGaussPerp !== b.isGaussPerp) return a.isGaussPerp ? -1 : 1;
      if (a.active !== b.active) return a.active ? -1 : 1;
      return b.endTs - a.endTs;
    })
    .slice(0, 12);

  // Batch all leg PDAs across selected groups into ONE `fetchMarkets` RPC call
  const allLegPdas: PublicKey[] = [];
  const slices: Array<{ start: number; count: number }> = [];
  for (const g of sorted) {
    const start = allLegPdas.length;
    const count = Math.min(g.account.legCount, g.account.legs.length);
    for (let i = 0; i < count; i++) {
      allLegPdas.push(g.account.legs[i]);
    }
    slices.push({ start, count });
  }

  const fetchedLegs = allLegPdas.length > 0 ? await fetchMarkets(client, allLegPdas) : [];

  return sorted
    .map((g, gi) => {
      const { start, count } = slices[gi];
      const legs = Array.from({ length: count }, (_, idx) => {
        const pk = allLegPdas[start + idx];
        const acct = fetchedLegs[start + idx] ?? null;
        return {
          legIndex: idx,
          pda: pk.toBase58(),
          publicKey: pk,
          label: acct ? decodeMarketName(acct.name) || `Leg ${idx + 1}` : `Leg ${idx + 1}`,
          account: acct,
          state: acct ? marketState(acct, nowSecs) : null,
        };
      });
      return {
        pda: g.publicKey.toBase58(),
        publicKey: g.publicKey,
        groupId: g.account.groupId.toString(),
        name: g.name,
        isGaussPerp: g.isGaussPerp,
        account: g.account,
        legs,
      };
    })
    // Keep only mUSDC groups with at least 2 decoded valid market legs
    .filter((g) => {
      const validLegs = g.legs.filter((l) => l.account !== null);
      if (validLegs.length < 2) return false;
      return validLegs[0].account!.collateralMint.equals(DEVNET_USDC_MINT);
    });
}

/** Load active Commitment Vaults and 1v1 Bet Vaults v2 on Devnet mUSDC. */
export async function loadDevnetVaultsAndDuels(client: PmAmmClient): Promise<{
  vaults: LiveVaultItem[];
  betVaults: LiveBetVaultItem[];
}> {
  const [rawVaults, rawBets] = await Promise.all([
    client.fetchAllVaults().catch(() => []),
    client.fetchAllBetVaults().catch(() => []),
  ]);

  const vaults: LiveVaultItem[] = rawVaults
    .filter((v) => v.account.collateralMint.equals(DEVNET_USDC_MINT))
    .map((v) => {
      const name = decodeMarketName(v.account.name) || `Vault #${v.account.vaultId.toString()}`;
      return {
        pda: v.publicKey.toBase58(),
        publicKey: v.publicKey,
        vaultId: v.account.vaultId.toString(),
        name,
        isGaussPerp: name.startsWith(GAUSSPERP_MARKET_PREFIX),
        account: v.account,
      };
    })
    .sort((a, b) => {
      if (a.isGaussPerp !== b.isGaussPerp) return a.isGaussPerp ? -1 : 1;
      if (a.account.launched !== b.account.launched) return a.account.launched ? 1 : -1;
      return bnNum(b.account.commitEndTs) - bnNum(a.account.commitEndTs);
    })
    .slice(0, 20);

  const betVaults: LiveBetVaultItem[] = rawBets
    .filter((b) => b.account.collateralMint.equals(DEVNET_USDC_MINT))
    .map((b) => {
      const name = decodeMarketName(b.account.name) || `Duel #${b.account.vaultId.toString()}`;
      return {
        pda: b.publicKey.toBase58(),
        publicKey: b.publicKey,
        vaultId: b.account.vaultId.toString(),
        name,
        isGaussPerp: name.startsWith(GAUSSPERP_MARKET_PREFIX),
        account: b.account,
      };
    })
    .sort((a, b) => {
      if (a.isGaussPerp !== b.isGaussPerp) return a.isGaussPerp ? -1 : 1;
      if (a.account.settled !== b.account.settled) return a.account.settled ? 1 : -1;
      return bnNum(b.account.commitEndTs) - bnNum(a.account.commitEndTs);
    })
    .slice(0, 20);

  return { vaults, betVaults };
}

export interface WalletMarketPosition {
  yesBalance: number;
  noBalance: number;
  lpPosition: LpPositionAccount | null;
}

/** Fetch connected wallet's YES/NO token balances + LP position on a market in parallel. */
export async function fetchWalletMarketPosition(
  connection: Connection,
  client: PmAmmClient,
  marketPda: PublicKey,
  owner: PublicKey,
): Promise<WalletMarketPosition> {
  const yesMint = client.yesMint(marketPda);
  const noMint = client.noMint(marketPda);
  const yesAta = getAssociatedTokenAddressSync(yesMint, owner);
  const noAta = getAssociatedTokenAddressSync(noMint, owner);

  const [yesBal, noBal, lpPosition] = await Promise.all([
    connection
      .getTokenAccountBalance(yesAta, "confirmed")
      .then((b) => Number(b.value.uiAmount ?? 0))
      .catch(() => 0),
    connection
      .getTokenAccountBalance(noAta, "confirmed")
      .then((b) => Number(b.value.uiAmount ?? 0))
      .catch(() => 0),
    client.fetchLpPosition(marketPda, owner).catch(() => null),
  ]);

  return { yesBalance: yesBal, noBalance: noBal, lpPosition };
}

/**
 * Visibility-aware polling hook.
 * Enforces minimum 15,000ms cadence and pauses automatically when `document.hidden === true`.
 */
export function useVisibilityInterval(callback: () => void | Promise<void>, intervalMs: number) {
  const savedCb = useRef(callback);
  savedCb.current = callback;

  useEffect(() => {
    const safeMs = Math.max(intervalMs, 15_000);
    let timerId: number | null = null;

    const tick = () => {
      if (!document.hidden) {
        void savedCb.current();
      }
    };

    const start = () => {
      if (timerId !== null) window.clearInterval(timerId);
      timerId = window.setInterval(tick, safeMs);
    };

    const onVisibilityChange = () => {
      if (!document.hidden) {
        void savedCb.current();
        start();
      } else if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
    };

    start();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      if (timerId !== null) window.clearInterval(timerId);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [intervalMs]);
}
