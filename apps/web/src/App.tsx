import { useCallback, useEffect, useState } from "react";
import {
  DEVNET_USDC_MINT_STR,
  PM_AMM_PROGRAM_ID_STR,
  type PerpMarketSnapshot,
  type PythPriceReading,
  type SupportedAsset,
  fetchAllPythDevnetPrices,
  fetchLivePerpFeeds,
  solscanDevnetAccountUrl,
} from "@gaussperp/core";
import { useBurnerWallet } from "./lib/useBurnerWallet";
import {
  type DevnetMarketDirectory,
  loadDevnetGroups,
  loadDevnetMarkets,
  loadDevnetVaultsAndDuels,
  loadGaussPerpFastPath,
  useVisibilityInterval,
} from "./lib/solanaClient";
import type {
  LiveBetVaultItem,
  LiveGroupItem,
  LiveMarketItem,
  LiveVaultItem,
  TabId,
  TxReceipt,
} from "./lib/types";
import { WalletBar } from "./components/WalletBar";
import { PerpTicker } from "./components/PerpTicker";
import { PerpHedgeTerminal } from "./components/PerpHedgeTerminal";
import { RangeLadderPanel } from "./components/RangeLadderPanel";
import { LvrQuantLab } from "./components/LvrQuantLab";
import { VaultsAndDuels } from "./components/VaultsAndDuels";
import { OracleTractionTab } from "./components/OracleTractionTab";

const RECEIPTS_STORAGE_KEY = "gaussperp-session-receipts-v1";

interface InitialUrlParams {
  tab: TabId;
  asset: SupportedAsset;
  side: "long" | "short";
  leverage: number;
  notionalUsd: number;
  marketPda: string;
}

function parseInitialUrlParams(): InitialUrlParams {
  const defaults: InitialUrlParams = {
    tab: "hedge",
    asset: "SOL",
    side: "long",
    leverage: 10,
    notionalUsd: 10_000,
    marketPda: "",
  };
  if (typeof window === "undefined") return defaults;
  const params = new URLSearchParams(window.location.search);

  const rawTab = params.get("tab")?.trim().toLowerCase();
  if (rawTab === "hedge" || rawTab === "ladders" || rawTab === "lvr" || rawTab === "vaults" || rawTab === "oracle") {
    defaults.tab = rawTab;
  } else if (rawTab === "quant") {
    defaults.tab = "lvr";
  }

  const rawAsset = params.get("asset")?.trim().toUpperCase();
  if (rawAsset === "SOL" || rawAsset === "BTC" || rawAsset === "ETH") {
    defaults.asset = rawAsset;
  }

  const rawSide = params.get("side")?.trim().toLowerCase();
  if (rawSide === "long" || rawSide === "short") {
    defaults.side = rawSide;
  }

  const rawLev = Number(params.get("lev"));
  if (Number.isFinite(rawLev) && rawLev >= 2 && rawLev <= 50) {
    defaults.leverage = Math.round(rawLev);
  }

  const rawNotional = Number(params.get("notional"));
  if (Number.isFinite(rawNotional) && rawNotional >= 100 && rawNotional <= 10_000_000) {
    defaults.notionalUsd = Math.round(rawNotional);
  }

  const rawMarket = params.get("market")?.trim();
  if (rawMarket && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(rawMarket)) {
    defaults.marketPda = rawMarket;
  }

  return defaults;
}

function loadSessionReceipts(): TxReceipt[] {
  try {
    const raw = sessionStorage.getItem(RECEIPTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TxReceipt[]).slice(0, 40) : [];
  } catch {
    return [];
  }
}

export default function App() {
  const wallet = useBurnerWallet();
  const [urlDefaults] = useState<InitialUrlParams>(parseInitialUrlParams);
  const [activeTab, setActiveTab] = useState<TabId>(urlDefaults.tab);
  const [selectedAsset, setSelectedAsset] = useState<SupportedAsset>(urlDefaults.asset);
  const [selectedMarketPda, setSelectedMarketPda] = useState<string>(urlDefaults.marketPda);

  // Live Pyth Devnet + Jupiter Perps (Solana) + Hyperliquid + Binance feeds
  const [pythPrices, setPythPrices] = useState<Partial<Record<SupportedAsset, PythPriceReading>>>({});
  const [perpFeeds, setPerpFeeds] = useState<Partial<Record<SupportedAsset, PerpMarketSnapshot>>>({});
  const [loadingFeeds, setLoadingFeeds] = useState(false);
  const [feedsUpdatedAt, setFeedsUpdatedAt] = useState<number | null>(null);

  // Live Devnet pm-AMM directory state
  const [directory, setDirectory] = useState<DevnetMarketDirectory>({
    totalProgramMarkets: 0,
    mUsdcTotalCount: 0,
    activeMarkets: [],
    gaussPerpMarkets: [],
    fetchedAt: 0,
  });
  const [loadingMarkets, setLoadingMarkets] = useState(false);

  const [groups, setGroups] = useState<LiveGroupItem[]>([]);
  const [loadingGroups, setLoadingGroups] = useState(false);

  const [vaults, setVaults] = useState<LiveVaultItem[]>([]);
  const [betVaults, setBetVaults] = useState<LiveBetVaultItem[]>([]);
  const [loadingVaults, setLoadingVaults] = useState(false);

  const [receipts, setReceipts] = useState<TxReceipt[]>(loadSessionReceipts);

  const addReceipt = useCallback((r: Omit<TxReceipt, "id" | "timestamp">) => {
    setReceipts((prev) => {
      const next: TxReceipt[] = [
        {
          ...r,
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          timestamp: Date.now(),
        },
        ...prev,
      ].slice(0, 40);
      try {
        sessionStorage.setItem(RECEIPTS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage quota
      }
      return next;
    });
  }, []);

  // Record auto-funded faucet TX signature once when available
  useEffect(() => {
    if (!wallet.lastFundSig) return;
    setReceipts((prev) => {
      if (prev.some((r) => r.signature === wallet.lastFundSig)) return prev;
      const next: TxReceipt[] = [
        {
          id: `faucet-${wallet.lastFundSig}`,
          timestamp: Date.now(),
          action: "FAUCET DRIP",
          summary: wallet.fundMessage ?? "Auto-funded Devnet burner via PREDICT Faucet",
          signature: wallet.lastFundSig!,
        },
        ...prev,
      ].slice(0, 40);
      try {
        sessionStorage.setItem(RECEIPTS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, [wallet.lastFundSig, wallet.fundMessage]);

  const refreshFeeds = useCallback(async () => {
    setLoadingFeeds(true);
    try {
      const [pythRes, perpRes] = await Promise.allSettled([
        fetchAllPythDevnetPrices(wallet.connection),
        fetchLivePerpFeeds({ timeoutMs: 6_000 }),
      ]);
      if (pythRes.status === "fulfilled") setPythPrices(pythRes.value);
      if (perpRes.status === "fulfilled") setPerpFeeds(perpRes.value);
      setFeedsUpdatedAt(Date.now());
    } finally {
      setLoadingFeeds(false);
    }
  }, [wallet.connection]);

  const pickMarketForAsset = useCallback(
    (markets: LiveMarketItem[], asset: SupportedAsset): string => {
      const gpMatch = markets.find((m) => m.isGaussPerp && m.assetGuess === asset);
      if (gpMatch) return gpMatch.pda;
      const anyMatch = markets.find((m) => m.assetGuess === asset);
      if (anyMatch) return anyMatch.pda;
      return markets[0]?.pda ?? "";
    },
    [],
  );

  const handleSelectAsset = useCallback(
    (asset: SupportedAsset) => {
      setSelectedAsset(asset);
      if (directory.activeMarkets.length > 0) {
        const matched = pickMarketForAsset(directory.activeMarkets, asset);
        if (matched) setSelectedMarketPda(matched);
      }
    },
    [directory.activeMarkets, pickMarketForAsset],
  );

  const refreshMarkets = useCallback(async () => {
    setLoadingMarkets(true);
    try {
      // Fast-path: hydrate seeded [GP] markets in 1 lightweight RPC call first
      if (directory.activeMarkets.length === 0) {
        const fast = await loadGaussPerpFastPath(wallet.readOnlyClient).catch(() => []);
        if (fast.length > 0) {
          setDirectory((prev) =>
            prev.activeMarkets.length > 0
              ? prev
              : {
                  totalProgramMarkets: Math.max(prev.totalProgramMarkets, fast.length),
                  mUsdcTotalCount: Math.max(prev.mUsdcTotalCount, fast.length),
                  activeMarkets: fast,
                  gaussPerpMarkets: fast,
                  fetchedAt: Date.now(),
                },
          );
          setSelectedMarketPda((curr) => curr || pickMarketForAsset(fast, selectedAsset));
        }
      }
      const dir = await loadDevnetMarkets(wallet.readOnlyClient);
      setDirectory(dir);
      setSelectedMarketPda((curr) => {
        if (curr && dir.activeMarkets.some((m) => m.pda === curr)) return curr;
        return pickMarketForAsset(dir.activeMarkets, selectedAsset);
      });
    } catch {
      // keep fast-path / existing markets visible if public Devnet transiently throttles
    } finally {
      setLoadingMarkets(false);
    }
  }, [wallet.readOnlyClient, directory.activeMarkets.length, pickMarketForAsset, selectedAsset]);

  const refreshGroups = useCallback(async () => {
    setLoadingGroups(true);
    try {
      const g = await loadDevnetGroups(wallet.readOnlyClient);
      setGroups(g);
    } catch {
      // preserve prior state on transient RPC error
    } finally {
      setLoadingGroups(false);
    }
  }, [wallet.readOnlyClient]);

  const refreshVaults = useCallback(async () => {
    setLoadingVaults(true);
    try {
      const res = await loadDevnetVaultsAndDuels(wallet.readOnlyClient);
      setVaults(res.vaults);
      setBetVaults(res.betVaults);
    } catch {
      // preserve prior state
    } finally {
      setLoadingVaults(false);
    }
  }, [wallet.readOnlyClient]);

  // Initial batched load on mount / RPC switch
  useEffect(() => {
    void refreshFeeds();
    void refreshMarkets();
  }, [refreshFeeds, refreshMarkets]);

  // Lazy-load secondary directories when switching to Ladders, Vaults, or Traction tab
  useEffect(() => {
    if ((activeTab === "ladders" || activeTab === "oracle") && groups.length === 0) {
      void refreshGroups();
    }
    if ((activeTab === "vaults" || activeTab === "oracle") && vaults.length === 0 && betVaults.length === 0) {
      void refreshVaults();
    }
  }, [activeTab, groups.length, vaults.length, betVaults.length, refreshGroups, refreshVaults]);

  // Visibility-aware polling (>= 15s, paused when document.hidden)
  useVisibilityInterval(refreshFeeds, 20_000);
  useVisibilityInterval(refreshMarkets, 35_000);

  const solSpot = perpFeeds.SOL?.markPrice ?? pythPrices.SOL?.price ?? 72.5;

  return (
    <div className="flex min-h-screen flex-col bg-[#07090D] text-slate-100">
      <WalletBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        wallet={wallet}
        txCount={receipts.length}
        onFaucetReceipt={(sig, usdc, sol) =>
          addReceipt({
            action: "FAUCET DRIP",
            summary: `+${usdc.toLocaleString()} mUSDC${sol > 0 ? ` & +${sol} SOL` : ""}`,
            signature: sig,
          })
        }
      />

      <PerpTicker
        pythPrices={pythPrices}
        perpFeeds={perpFeeds}
        selectedAsset={selectedAsset}
        onSelectAsset={handleSelectAsset}
        loading={loadingFeeds}
        lastUpdated={feedsUpdatedAt}
        onRefresh={() => void refreshFeeds()}
      />

      <main className="mx-auto w-full max-w-[1640px] flex-1 px-4 py-3.5">
        {activeTab === "hedge" && (
          <PerpHedgeTerminal
            wallet={wallet}
            selectedAsset={selectedAsset}
            onSelectAsset={handleSelectAsset}
            pythPrices={pythPrices}
            perpFeeds={perpFeeds}
            markets={directory.activeMarkets}
            selectedMarketPda={selectedMarketPda}
            onSelectMarketPda={setSelectedMarketPda}
            loadingMarkets={loadingMarkets}
            onRefreshMarkets={refreshMarkets}
            onReceipt={addReceipt}
            initialSide={urlDefaults.side}
            initialLeverage={urlDefaults.leverage}
            initialNotionalUsd={urlDefaults.notionalUsd}
          />
        )}

        {activeTab === "ladders" && (
          <RangeLadderPanel
            wallet={wallet}
            solSpot={solSpot}
            groups={groups}
            loadingGroups={loadingGroups}
            onRefreshGroups={refreshGroups}
            onReceipt={addReceipt}
          />
        )}

        {activeTab === "lvr" && (
          <LvrQuantLab
            wallet={wallet}
            markets={directory.activeMarkets}
            selectedMarketPda={selectedMarketPda}
            onSelectMarketPda={setSelectedMarketPda}
            onRefreshMarkets={refreshMarkets}
            onReceipt={addReceipt}
          />
        )}

        {activeTab === "vaults" && (
          <VaultsAndDuels
            wallet={wallet}
            solSpot={solSpot}
            vaults={vaults}
            betVaults={betVaults}
            loading={loadingVaults}
            onRefresh={refreshVaults}
            onReceipt={addReceipt}
            highlightPda={urlDefaults.marketPda}
          />
        )}

        {activeTab === "oracle" && (
          <OracleTractionTab
            pythPrices={pythPrices}
            totalProgramMarkets={directory.totalProgramMarkets}
            mUsdcTotalCount={directory.mUsdcTotalCount}
            activeMarkets={directory.activeMarkets}
            gaussPerpMarkets={directory.gaussPerpMarkets}
            groups={groups}
            vaults={vaults}
            betVaults={betVaults}
            receipts={receipts}
            loading={loadingFeeds || loadingMarkets || loadingGroups || loadingVaults}
            onRefreshAll={async () => {
              await Promise.all([refreshFeeds(), refreshMarkets(), refreshGroups(), refreshVaults()]);
            }}
          />
        )}
      </main>

      <footer className="mt-4 border-t border-slate-800/80 bg-[#0A0E14] px-4 py-2.5 font-mono text-[11px] text-slate-500">
        <div className="mx-auto flex max-w-[1640px] flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-semibold text-slate-300">GaussPerp</span>
            <span>·</span>
            <a
              href={solscanDevnetAccountUrl(PM_AMM_PROGRAM_ID_STR)}
              target="_blank"
              rel="noreferrer"
              className="hover:text-cyan-300"
            >
              pm-AMM Program: {PM_AMM_PROGRAM_ID_STR.slice(0, 8)}…{PM_AMM_PROGRAM_ID_STR.slice(-6)}
            </a>
            <span>·</span>
            <a
              href={solscanDevnetAccountUrl(DEVNET_USDC_MINT_STR)}
              target="_blank"
              rel="noreferrer"
              className="hover:text-cyan-300"
            >
              mUSDC: {DEVNET_USDC_MINT_STR.slice(0, 6)}…{DEVNET_USDC_MINT_STR.slice(-4)}
            </a>
          </div>
          <div>
            Powered by Paradigm Dynamic pm-AMM ($PREDICT) · Jupiter Perps (Solana) · Pyth Network
            PriceUpdateV2 · OrbitFlare-Ready Devnet RPC
          </div>
        </div>
      </footer>
    </div>
  );
}
