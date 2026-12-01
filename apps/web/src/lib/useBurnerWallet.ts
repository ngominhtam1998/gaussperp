import { useCallback, useEffect, useMemo, useState } from "react";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import type { AnchorProvider } from "@anchor-lang/core";
import { PmAmmClient } from "@pm-amm/sdk";
import {
  type Balances,
  type BrowserSolanaProvider,
  DEFAULT_BURNER_KEY,
  DEVNET,
  type FundResult,
  LOW,
  RPC_STORAGE_KEY,
  createBrowserProvider,
  createBurnerProvider,
  createReadOnlyClient,
  detectBrowserWallet,
  ensureFunded,
  exportBurner,
  fundBurner,
  getBalances,
  importBurner,
  loadOrCreateBurner,
  resetBurner,
} from "./burner";

export type WalletMode = "burner" | "browser";
export type BurnerStatus = "loading" | "funding" | "ready" | "error";

function resolveInitialRpc(): string {
  if (typeof window === "undefined") return DEVNET.rpc;
  const params = new URLSearchParams(window.location.search);
  const queryRpc = params.get("rpc")?.trim();
  if (queryRpc && /^https?:\/\//i.test(queryRpc)) {
    localStorage.setItem(RPC_STORAGE_KEY, queryRpc);
    return queryRpc;
  }
  const saved = localStorage.getItem(RPC_STORAGE_KEY)?.trim();
  if (saved && /^https?:\/\//i.test(saved)) return saved;
  return DEVNET.rpc;
}

export interface UseBurnerWalletReturn {
  mode: WalletMode;
  setMode: (mode: WalletMode) => void;
  browserWalletName: string | null;
  browserWalletAvailable: boolean;
  connectBrowserWallet: () => Promise<void>;
  disconnectBrowserWallet: () => Promise<void>;
  publicKey: PublicKey | null;
  client: PmAmmClient | null;
  readOnlyClient: PmAmmClient;
  provider: AnchorProvider | null;
  connection: Connection;
  rpcUrl: string;
  setRpcUrl: (url: string) => void;
  balances: Balances | null;
  status: BurnerStatus;
  fundMessage: string | null;
  lastFundSig: string | null;
  needsSolFaucet: boolean;
  error: string | null;
  refresh: () => Promise<Balances | null>;
  dripFaucet: () => Promise<FundResult | null>;
  exportKey: () => string | null;
  importKey: (secret: string) => void;
  reset: () => void;
}

export function useBurnerWallet(opts: { storageKey?: string } = {}): UseBurnerWalletReturn {
  const storageKey = opts.storageKey ?? DEFAULT_BURNER_KEY;
  const [rpcUrl, setRpcUrlState] = useState<string>(resolveInitialRpc);
  const [mode, setModeState] = useState<WalletMode>("burner");

  const [keypair, setKeypair] = useState<Keypair | null>(null);
  const [browserProvider, setBrowserProvider] = useState<BrowserSolanaProvider | null>(null);
  const [browserWalletName, setBrowserWalletName] = useState<string | null>(null);
  const [browserPubkey, setBrowserPubkey] = useState<PublicKey | null>(null);

  const [balances, setBalances] = useState<Balances | null>(null);
  const [status, setStatus] = useState<BurnerStatus>("loading");
  const [fundMessage, setFundMessage] = useState<string | null>(null);
  const [lastFundSig, setLastFundSig] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const connection = useMemo(
    () => new Connection(rpcUrl, { commitment: "confirmed" }),
    [rpcUrl],
  );
  const readOnlyClient = useMemo(() => createReadOnlyClient(connection), [connection]);

  // Mount-only burner load + browser wallet detection
  useEffect(() => {
    setKeypair(loadOrCreateBurner(storageKey));
    const detected = detectBrowserWallet();
    setBrowserProvider(detected.provider);
    setBrowserWalletName(detected.name);
  }, [storageKey]);

  // Memoize burner publicKey on keypair so effects never loop (Keypair.publicKey getter allocates fresh objects)
  const burnerPubkey = useMemo(() => keypair?.publicKey ?? null, [keypair]);
  const publicKey = useMemo(
    () => (mode === "browser" && browserPubkey ? browserPubkey : burnerPubkey),
    [mode, browserPubkey, burnerPubkey],
  );

  const provider = useMemo<AnchorProvider | null>(() => {
    if (mode === "browser" && browserProvider && browserPubkey) {
      return createBrowserProvider(connection, browserProvider, browserPubkey);
    }
    if (keypair) {
      return createBurnerProvider(connection, keypair);
    }
    return null;
  }, [mode, browserProvider, browserPubkey, connection, keypair]);

  const client = useMemo<PmAmmClient | null>(() => {
    if (!provider) return null;
    return PmAmmClient.fromProvider(provider, DEVNET.programId, DEVNET.usdcMint);
  }, [provider]);

  // Auto-fund burner on first load or when wallet/RPC changes
  useEffect(() => {
    if (!publicKey) return;
    let cancelled = false;

    if (mode === "browser") {
      setStatus("loading");
      getBalances(connection, publicKey)
        .then((b) => {
          if (cancelled) return;
          setBalances(b);
          setStatus("ready");
          setError(null);
        })
        .catch((e) => {
          if (cancelled) return;
          setError(e instanceof Error ? e.message : String(e));
          setStatus("error");
        });
      return () => {
        cancelled = true;
      };
    }

    setStatus("funding");
    setError(null);
    ensureFunded(connection, publicKey)
      .then(({ balances: bal, fund }) => {
        if (cancelled) return;
        setBalances(bal);
        if (fund?.funded) {
          setLastFundSig(fund.signature);
          setFundMessage(
            fund.sol > 0
              ? `Auto-funded +${fund.usdc.toLocaleString()} mUSDC & +${fund.sol} SOL`
              : `Auto-funded +${fund.usdc.toLocaleString()} mUSDC (faucet SOL pool returned 0 SOL)`,
          );
          setError(null);
          setStatus("ready");
        } else if (fund && !fund.funded) {
          const empty = bal.sol === 0 && bal.usdc === 0;
          setFundMessage(fund.reason);
          if (empty) {
            setError(fund.reason);
            setStatus("error");
          } else {
            setError(null);
            setStatus("ready");
          }
        } else {
          setFundMessage(null);
          setError(null);
          setStatus("ready");
        }
      })
      .catch((e) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
        setStatus("error");
      });

    return () => {
      cancelled = true;
    };
  }, [connection, publicKey, mode]);

  const refresh = useCallback(async () => {
    if (!publicKey) return null;
    const b = await getBalances(connection, publicKey);
    setBalances(b);
    return b;
  }, [connection, publicKey]);

  const dripFaucet = useCallback(async (): Promise<FundResult | null> => {
    if (!publicKey) return null;
    setStatus("funding");
    setError(null);
    const res = await fundBurner(connection, publicKey);
    const bal = await getBalances(connection, publicKey);
    setBalances(bal);
    if (res.funded) {
      setLastFundSig(res.signature);
      setFundMessage(
        res.sol > 0
          ? `Dripped +${res.usdc.toLocaleString()} mUSDC & +${res.sol} SOL`
          : `Dripped +${res.usdc.toLocaleString()} mUSDC (0 SOL from faucet — top up SOL via faucet.solana.com if needed)`,
      );
      setStatus("ready");
    } else {
      setFundMessage(res.reason);
      setStatus("ready");
    }
    return res;
  }, [connection, publicKey]);

  const connectBrowserWallet = useCallback(async () => {
    const detected = detectBrowserWallet();
    if (!detected.provider) {
      setError("No Phantom or Solflare browser wallet detected. Using instant Devnet Burner.");
      return;
    }
    try {
      const resp = await detected.provider.connect();
      const pk = new PublicKey(resp.publicKey.toBase58());
      setBrowserProvider(detected.provider);
      setBrowserWalletName(detected.name);
      setBrowserPubkey(pk);
      setModeState("browser");
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Browser wallet connection rejected");
    }
  }, []);

  const disconnectBrowserWallet = useCallback(async () => {
    try {
      await browserProvider?.disconnect();
    } catch {
      // ignore provider disconnect quirks
    }
    setBrowserPubkey(null);
    setModeState("burner");
  }, [browserProvider]);

  const setMode = useCallback(
    (next: WalletMode) => {
      if (next === "browser" && !browserPubkey) {
        void connectBrowserWallet();
      } else {
        setModeState(next);
      }
    },
    [browserPubkey, connectBrowserWallet],
  );

  const setRpcUrl = useCallback((url: string) => {
    const clean = url.trim() || DEVNET.rpc;
    localStorage.setItem(RPC_STORAGE_KEY, clean);
    setRpcUrlState(clean);
  }, []);

  const needsSolFaucet = balances !== null && balances.sol < LOW.sol;

  return {
    mode,
    setMode,
    browserWalletName,
    browserWalletAvailable: Boolean(browserProvider),
    connectBrowserWallet,
    disconnectBrowserWallet,
    publicKey,
    client,
    readOnlyClient,
    provider,
    connection,
    rpcUrl,
    setRpcUrl,
    balances,
    status,
    fundMessage,
    lastFundSig,
    needsSolFaucet,
    error,
    refresh,
    dripFaucet,
    exportKey: () => exportBurner(storageKey),
    importKey: (secret: string) => {
      const kp = importBurner(secret, storageKey);
      setModeState("burner");
      setKeypair(kp);
    },
    reset: () => {
      resetBurner(storageKey);
      setModeState("burner");
      setKeypair(loadOrCreateBurner(storageKey));
    },
  };
}
