/**
 * Official $PREDICT Auto-Funded Devnet Burner Wallet Kit — adapted for GaussPerp.
 * Source reference: https://predict-pm-amm.dev/burner/burner.ts
 *
 * DEVNET ONLY: secret key lives in localStorage so judges can execute real signed
 * Solana Devnet transactions in one click with zero wallet extension setup.
 */
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";
import { AnchorProvider } from "@anchor-lang/core";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PmAmmClient } from "@pm-amm/sdk";
import {
  DEVNET_FAUCET_URL,
  DEVNET_RPC_URL,
  DEVNET_USDC_MINT,
  PM_AMM_PROGRAM_ID,
} from "@gaussperp/core";
import bs58 from "bs58";

export const DEVNET = {
  rpc: DEVNET_RPC_URL,
  programId: PM_AMM_PROGRAM_ID,
  usdcMint: DEVNET_USDC_MINT,
  faucetUrl: DEVNET_FAUCET_URL,
};

export const DEFAULT_BURNER_KEY = "gaussperp-devnet-burner-v1";
export const RPC_STORAGE_KEY = "gaussperp-devnet-rpc-v1";

/** Below these thresholds, ensureFunded asks the Devnet faucet for a top-up. */
export const LOW = { sol: 0.003, usdc: 10 };

export interface Balances {
  sol: number;
  usdc: number;
}

export type FundResult =
  | { funded: true; signature: string; usdc: number; sol: number }
  | { funded: false; reason: string; retryAfterSecs?: number };

export interface BrowserSolanaProvider {
  isPhantom?: boolean;
  isSolflare?: boolean;
  publicKey?: PublicKey | null;
  connect(opts?: { onlyIfTrusted?: boolean }): Promise<{ publicKey: PublicKey }>;
  disconnect(): Promise<void>;
  signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T>;
  signAllTransactions<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]>;
}

declare global {
  interface Window {
    solana?: BrowserSolanaProvider;
    phantom?: { solana?: BrowserSolanaProvider };
    solflare?: BrowserSolanaProvider;
  }
}

export function detectBrowserWallet(): {
  provider: BrowserSolanaProvider | null;
  name: string | null;
} {
  if (typeof window === "undefined") return { provider: null, name: null };
  const phantom = window.phantom?.solana ?? (window.solana?.isPhantom ? window.solana : null);
  if (phantom) return { provider: phantom, name: "Phantom" };
  if (window.solflare) return { provider: window.solflare, name: "Solflare" };
  if (window.solana) return { provider: window.solana, name: "Solana Wallet" };
  return { provider: null, name: null };
}

// ---- Burner storage ------------------------------------------------------

export function loadOrCreateBurner(storageKey = DEFAULT_BURNER_KEY): Keypair {
  const saved = localStorage.getItem(storageKey);
  if (saved) {
    try {
      return Keypair.fromSecretKey(bs58.decode(saved));
    } catch {
      // corrupted entry: fall through and regenerate cleanly
    }
  }
  const kp = Keypair.generate();
  localStorage.setItem(storageKey, bs58.encode(kp.secretKey));
  return kp;
}

export function exportBurner(storageKey = DEFAULT_BURNER_KEY): string | null {
  return localStorage.getItem(storageKey);
}

export function importBurner(secretBase58: string, storageKey = DEFAULT_BURNER_KEY): Keypair {
  const kp = Keypair.fromSecretKey(bs58.decode(secretBase58.trim()));
  localStorage.setItem(storageKey, bs58.encode(kp.secretKey));
  return kp;
}

export function resetBurner(storageKey = DEFAULT_BURNER_KEY): void {
  localStorage.removeItem(storageKey);
}

// ---- Balances & Faucet ---------------------------------------------------

export async function getBalances(connection: Connection, owner: PublicKey): Promise<Balances> {
  const ata = getAssociatedTokenAddressSync(DEVNET.usdcMint, owner);
  const [lamports, usdc] = await Promise.all([
    connection.getBalance(owner, "confirmed").catch(() => 0),
    connection
      .getTokenAccountBalance(ata, "confirmed")
      .then((b) => Number(b.value.uiAmount ?? 0))
      .catch(() => 0),
  ]);
  return { sol: lamports / LAMPORTS_PER_SOL, usdc };
}

/**
 * Ask the official $PREDICT Devnet faucet for 1,000 mUSDC (+ Devnet SOL when pool is stocked).
 * Never throws; returns structured FundResult.
 */
export async function fundBurner(connection: Connection, owner: PublicKey): Promise<FundResult> {
  try {
    const res = await fetch(DEVNET.faucetUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet: owner.toBase58(), role: "player" }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      signature?: string;
      amount?: number;
      sol?: number;
      error?: string;
    };
    if (!res.ok || !body.signature) {
      const retry = Number(res.headers.get("Retry-After")) || undefined;
      return {
        funded: false,
        reason: body.error ?? `Faucet HTTP ${res.status}`,
        retryAfterSecs: retry,
      };
    }
    await connection.confirmTransaction(body.signature, "confirmed");
    let solDripped = Number(body.sol ?? 0);
    // Fallback: if PREDICT faucet only dripped mUSDC (0 SOL), quietly request 0.05 Devnet SOL
    if (solDripped === 0) {
      try {
        const airSig = await connection.requestAirdrop(owner, Math.round(0.05 * LAMPORTS_PER_SOL));
        await connection.confirmTransaction(airSig, "confirmed");
        solDripped = 0.05;
      } catch {
        // Public Devnet airdrop rate-limited; UI banner shows faucet.solana.com fallback
      }
    }
    return {
      funded: true,
      signature: body.signature,
      usdc: Number(body.amount ?? 1000),
      sol: solDripped,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { funded: false, reason: `Faucet unreachable (${msg})` };
  }
}

export async function ensureFunded(connection: Connection, owner: PublicKey) {
  const before = await getBalances(connection, owner);
  if (before.sol >= LOW.sol && before.usdc >= LOW.usdc) {
    return { balances: before, fund: null };
  }
  const fund = await fundBurner(connection, owner);
  const after = fund.funded ? await getBalances(connection, owner) : before;
  return { balances: after, fund };
}

// ---- Signing clients -----------------------------------------------------

export function keypairWallet(kp: Keypair) {
  const sign = <T extends Transaction | VersionedTransaction>(tx: T): T => {
    if (tx instanceof VersionedTransaction) tx.sign([kp]);
    else tx.partialSign(kp);
    return tx;
  };
  return {
    publicKey: kp.publicKey,
    payer: kp,
    signTransaction: async <T extends Transaction | VersionedTransaction>(tx: T) => sign(tx),
    signAllTransactions: async <T extends Transaction | VersionedTransaction>(txs: T[]) =>
      txs.map(sign),
  };
}

export function createBurnerProvider(connection: Connection, kp: Keypair): AnchorProvider {
  return new AnchorProvider(connection, keypairWallet(kp), {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  });
}

export function createBurnerClient(connection: Connection, kp: Keypair): PmAmmClient {
  return PmAmmClient.fromProvider(
    createBurnerProvider(connection, kp),
    DEVNET.programId,
    DEVNET.usdcMint,
  );
}

export function createBrowserProvider(
  connection: Connection,
  walletProvider: BrowserSolanaProvider,
  publicKey: PublicKey,
): AnchorProvider {
  const anchorWallet = {
    publicKey,
    signTransaction: <T extends Transaction | VersionedTransaction>(tx: T) =>
      walletProvider.signTransaction(tx),
    signAllTransactions: <T extends Transaction | VersionedTransaction>(txs: T[]) =>
      walletProvider.signAllTransactions(txs),
  };
  return new AnchorProvider(connection, anchorWallet as never, {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  });
}

export function createReadOnlyClient(connection: Connection): PmAmmClient {
  return PmAmmClient.readOnly(connection, DEVNET.programId, DEVNET.usdcMint, {
    commitment: "confirmed",
  });
}
