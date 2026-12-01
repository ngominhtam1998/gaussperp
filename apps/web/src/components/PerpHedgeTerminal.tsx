import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  ExternalLink,
  Plus,
  RefreshCw,
  ShieldCheck,
  Zap,
} from "lucide-react";
import type { SwapDirection } from "@pm-amm/sdk";
import {
  type PerpMarketSnapshot,
  type PythPriceReading,
  type SupportedAsset,
  USDC_SCALE,
  analyzePerpHedge,
  minOutput,
  quoteSwap,
  solscanDevnetAccountUrl,
  solscanDevnetTxUrl,
} from "@gaussperp/core";
import type { UseBurnerWalletReturn } from "../lib/useBurnerWallet";
import { sendAtomicSwapWithMemo } from "../lib/solanaClient";
import {
  extractErrorMessage,
  fmtBps,
  fmtPct,
  fmtPrice,
  fmtTimeLeft,
  fmtUsd,
  shortAddr,
} from "../lib/format";
import type { LiveMarketItem, TxReceipt } from "../lib/types";

interface PerpHedgeTerminalProps {
  wallet: UseBurnerWalletReturn;
  selectedAsset: SupportedAsset;
  onSelectAsset: (asset: SupportedAsset) => void;
  pythPrices: Partial<Record<SupportedAsset, PythPriceReading>>;
  perpFeeds: Partial<Record<SupportedAsset, PerpMarketSnapshot>>;
  markets: LiveMarketItem[];
  selectedMarketPda: string;
  onSelectMarketPda: (pda: string) => void;
  loadingMarkets: boolean;
  onRefreshMarkets: () => Promise<void>;
  onReceipt: (receipt: Omit<TxReceipt, "id" | "timestamp">) => void;
}

const DEFAULT_SPOT: Record<SupportedAsset, number> = {
  SOL: 72.5,
  BTC: 61600,
  ETH: 1820,
};

const DEFAULT_VOL: Record<SupportedAsset, number> = {
  SOL: 0.85,
  BTC: 0.58,
  ETH: 0.72,
};

export function PerpHedgeTerminal({
  wallet,
  selectedAsset,
  onSelectAsset,
  pythPrices,
  perpFeeds,
  markets,
  selectedMarketPda,
  onSelectMarketPda,
  loadingMarkets,
  onRefreshMarkets,
  onReceipt,
}: PerpHedgeTerminalProps) {
  const liveSpot =
    perpFeeds[selectedAsset]?.markPrice ??
    pythPrices[selectedAsset]?.price ??
    DEFAULT_SPOT[selectedAsset];
  const liveFundingApr = perpFeeds[selectedAsset]?.fundingRateApr ?? 0.1;

  // Perp position parameters
  const [side, setSide] = useState<"long" | "short">("long");
  const [notionalUsd, setNotionalUsd] = useState<number>(10_000);
  const [leverage, setLeverage] = useState<number>(10);
  const [entryPrice, setEntryPrice] = useState<number>(liveSpot);
  const [entryLocked, setEntryLocked] = useState(false);
  const [mmrPct, setMmrPct] = useState<number>(0.5);
  const [annualVolPct, setAnnualVolPct] = useState<number>(DEFAULT_VOL[selectedAsset] * 100);
  const [strikePrice, setStrikePrice] = useState<number>(() => Math.round(liveSpot * 0.94));
  const [marketDirection, setMarketDirection] = useState<"above" | "below">("above");
  const [horizonHours, setHorizonHours] = useState<number>(24);

  // Execution ticket state
  const [tradeAmountUsdc, setTradeAmountUsdc] = useState<number>(5);
  const [overrideDir, setOverrideDir] = useState<"auto" | "usdcToYes" | "usdcToNo">("auto");
  const [slippageBps, setSlippageBps] = useState<number>(100);
  const [submitting, setSubmitting] = useState(false);
  const [txError, setTxError] = useState<string | null>(null);
  const [lastTx, setLastTx] = useState<{ sig: string; memo: string; outTokens: number; side: string } | null>(null);

  // Quick Deploy Market inline form
  const [showCreate, setShowCreate] = useState(false);
  const [createDeposit, setCreateDeposit] = useState(25);
  const [createPricePct, setCreatePricePct] = useState(45);
  const [createDurationHrs, setCreateDurationHrs] = useState(24);
  const [creatingMarket, setCreatingMarket] = useState(false);

  const selectedMarket = useMemo(
    () => markets.find((m) => m.pda === selectedMarketPda) ?? markets[0] ?? null,
    [markets, selectedMarketPda],
  );

  // Sync entry price & vol when switching asset (unless manually locked)
  useEffect(() => {
    setAnnualVolPct(Math.round(DEFAULT_VOL[selectedAsset] * 100));
    if (!entryLocked) {
      const s =
        perpFeeds[selectedAsset]?.markPrice ??
        pythPrices[selectedAsset]?.price ??
        DEFAULT_SPOT[selectedAsset];
      setEntryPrice(Number(s.toFixed(s >= 1000 ? 2 : 4)));
      setStrikePrice(
        s >= 1000 ? Math.round((s * 0.95) / 100) * 100 : Math.round(s * 0.95),
      );
    }
  }, [selectedAsset, entryLocked, perpFeeds, pythPrices]);

  // Sync strike/horizon/direction only when selected market matches the active perp asset
  useEffect(() => {
    if (!selectedMarket) return;
    if (
      selectedMarket.strikeGuess !== null &&
      selectedMarket.assetGuess === selectedAsset &&
      selectedMarket.strikeGuess > liveSpot * 0.35 &&
      selectedMarket.strikeGuess < liveSpot * 2.5
    ) {
      setStrikePrice(selectedMarket.strikeGuess);
      setMarketDirection(selectedMarket.directionGuess);
    }
    if (selectedMarket.state.secondsLeft > 0) {
      setHorizonHours(Math.max(1, Math.round(selectedMarket.state.secondsLeft / 3600)));
    }
  }, [selectedMarket?.pda, selectedAsset]);

  const effectiveMmr = Math.min(mmrPct / 100, Math.max(0.001, 1 / leverage - 0.002));
  const safeEntry = entryPrice > 0 ? entryPrice : liveSpot;
  const safeStrike = strikePrice > 0 ? strikePrice : safeEntry * 0.95;
  const horizonSecs = selectedMarket?.state.secondsLeft
    ? selectedMarket.state.secondsLeft
    : Math.max(300, horizonHours * 3600);

  const analysis = useMemo(() => {
    try {
      return analyzePerpHedge(
        {
          asset: selectedAsset,
          side,
          notionalUsd: Math.max(100, notionalUsd),
          leverage: Math.max(1, Math.min(50, leverage)),
          entryPrice: safeEntry,
          spotPrice: liveSpot,
          maintenanceMarginRate: effectiveMmr,
          fundingRateApr: liveFundingApr,
          annualVol: Math.max(0.05, annualVolPct / 100),
        },
        {
          strikePrice: safeStrike,
          horizonSecs,
          marketDirection,
          ammYesPrice: selectedMarket?.state.price ?? 0.45,
          marketState:
            selectedMarket && !selectedMarket.state.expired && !selectedMarket.state.resolved
              ? selectedMarket.state
              : undefined,
        },
      );
    } catch {
      return null;
    }
  }, [
    selectedAsset,
    side,
    notionalUsd,
    leverage,
    safeEntry,
    liveSpot,
    effectiveMmr,
    liveFundingApr,
    annualVolPct,
    safeStrike,
    horizonSecs,
    marketDirection,
    selectedMarket,
  ]);

  const execDirection: Extract<SwapDirection, "usdcToYes" | "usdcToNo"> =
    overrideDir === "auto"
      ? (analysis?.hedgeSwapDirection ?? "usdcToNo")
      : overrideDir;

  const liveSwapQuote = useMemo(() => {
    if (!selectedMarket || selectedMarket.state.expired || selectedMarket.state.resolved) {
      return null;
    }
    const amtMicro = Math.floor(Math.max(0.1, tradeAmountUsdc) * USDC_SCALE);
    try {
      return quoteSwap(selectedMarket.account, execDirection, amtMicro);
    } catch {
      return null;
    }
  }, [selectedMarket, execDirection, tradeAmountUsdc]);

  const handleExecuteSwap = async () => {
    if (!wallet.client || !wallet.provider || !wallet.publicKey || !selectedMarket) {
      setTxError("Wallet or live Devnet market not ready.");
      return;
    }
    if (wallet.balances && wallet.balances.sol < 0.002) {
      setTxError(
        `Your Devnet burner already has ${wallet.balances.usdc.toFixed(0)} mUSDC but needs ~0.002 Devnet SOL for gas. Copy your address in the top bar and drip 0.1 SOL at faucet.solana.com, or switch to Phantom Devnet.`,
      );
      return;
    }
    setSubmitting(true);
    setTxError(null);
    setLastTx(null);

    try {
      const amountInMicro = Math.floor(Math.max(0.1, tradeAmountUsdc) * USDC_SCALE);
      // Re-fetch market account fresh right before quoting to avoid stale reserve drift
      const freshAcct = (await wallet.client.fetchMarket(selectedMarket.publicKey)) ?? selectedMarket.account;
      const freshQuote = quoteSwap(freshAcct, execDirection, amountInMicro);
      const minOutMicro = minOutput(freshQuote, slippageBps);
      const memoText =
        analysis?.memoPayload ??
        `GAUSSPERP_HEDGE|${selectedAsset}|${side.toUpperCase()}|${leverage}x|dir=${execDirection}`;

      const sig = await sendAtomicSwapWithMemo({
        client: wallet.client,
        provider: wallet.provider,
        payer: wallet.publicKey,
        marketPda: selectedMarket.publicKey,
        creatorAuthority: freshAcct.authority,
        direction: execDirection,
        amountInMicro,
        minOutputMicro: minOutMicro,
        memoText,
      });

      const outHuman = freshQuote.out / USDC_SCALE;
      const sideLabel = execDirection === "usdcToYes" ? "YES" : "NO";
      setLastTx({ sig, memo: memoText, outTokens: outHuman, side: sideLabel });
      onReceipt({
        action: `HEDGE ${sideLabel}`,
        summary: `${tradeAmountUsdc.toFixed(2)} mUSDC → ~${outHuman.toFixed(2)} ${sideLabel} on ${selectedMarket.name.slice(0, 32)}`,
        signature: sig,
        memo: memoText,
      });
      await Promise.all([wallet.refresh(), onRefreshMarkets()]);
    } catch (err) {
      setTxError(extractErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeployNewMarket = async () => {
    if (!wallet.client || !wallet.publicKey) return;
    setCreatingMarket(true);
    setTxError(null);
    try {
      const dirSym = marketDirection === "above" ? ">" : "<";
      const name = `[GP] ${selectedAsset} ${dirSym} $${safeStrike} ${createDurationHrs}h [PYTH:${selectedAsset}]`.slice(
        0,
        64,
      );
      const res = await wallet.client.send.createMarket({
        name,
        durationSecs: Math.max(300, Math.round(createDurationHrs * 3600)),
        initialPriceBps: Math.max(100, Math.min(9900, Math.round(createPricePct * 100))),
        depositUsdc: Math.max(5, createDeposit),
      });
      onReceipt({
        action: "CREATE MARKET",
        summary: `${name} (${createDeposit} mUSDC seed)`,
        signature: res.signature,
      });
      setShowCreate(false);
      await Promise.all([wallet.refresh(), onRefreshMarkets()]);
      onSelectMarketPda(res.marketPda);
    } catch (err) {
      setTxError(extractErrorMessage(err));
    } finally {
      setCreatingMarket(false);
    }
  };

  // Interactive SVG Payoff Curves: Unhedged Perp PnL vs GaussPerp Hedged PnL across S_T
  const payoffSvg = useMemo(() => {
    if (!analysis) return null;
    const minP = safeEntry * 0.72;
    const maxP = safeEntry * 1.28;
    const steps = 64;
    const qty = notionalUsd / safeEntry;
    const liq = analysis.liquidation.liquidationPrice;
    const maxLoss = -analysis.liquidation.initialMarginUsd;
    const hedgeCost = Math.min(analysis.optimalHedgeUsdc, analysis.liquidation.initialMarginUsd * 0.85);
    const hedgePayout = analysis.expectedHedgePayoutUsd;

    const ptsUnhedged: Array<{ s: number; pnl: number }> = [];
    const ptsHedged: Array<{ s: number; pnl: number }> = [];
    let minY = maxLoss * 1.15;
    let maxY = analysis.liquidation.initialMarginUsd * 1.5;

    for (let i = 0; i <= steps; i++) {
      const s = minP + ((maxP - minP) * i) / steps;
      const rawPerp = side === "long" ? qty * (s - safeEntry) : qty * (safeEntry - s);
      const isLiq = side === "long" ? s <= liq : s >= liq;
      const unhedged = isLiq ? maxLoss : Math.max(maxLoss, rawPerp);

      const yesWins = marketDirection === "above" ? s > safeStrike : s < safeStrike;
      const hedgeWins = analysis.hedgeSide === "yes" ? yesWins : !yesWins;
      const hedgeNet = (hedgeWins ? hedgePayout : 0) - hedgeCost;
      const hedged = unhedged + hedgeNet;

      ptsUnhedged.push({ s, pnl: unhedged });
      ptsHedged.push({ s, pnl: hedged });
      if (unhedged < minY) minY = unhedged;
      if (hedged < minY) minY = hedged;
      if (unhedged > maxY) maxY = unhedged;
      if (hedged > maxY) maxY = hedged;
    }

    const W = 560;
    const H = 195;
    const padL = 56;
    const padR = 16;
    const padT = 16;
    const padB = 28;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const sx = (s: number) => padL + ((s - minP) / (maxP - minP)) * plotW;
    const sy = (y: number) => padT + ((maxY - y) / Math.max(maxY - minY, 1)) * plotH;

    const toPath = (arr: Array<{ s: number; pnl: number }>) =>
      arr
        .map((pt, i) => `${i === 0 ? "M" : "L"}${sx(pt.s).toFixed(1)},${sy(pt.pnl).toFixed(1)}`)
        .join(" ");

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      zeroY: sy(0),
      liqX: sx(Math.min(Math.max(liq, minP), maxP)),
      strikeX: sx(Math.min(Math.max(safeStrike, minP), maxP)),
      spotX: sx(Math.min(Math.max(liveSpot, minP), maxP)),
      unhedgedPath: toPath(ptsUnhedged),
      hedgedPath: toPath(ptsHedged),
      minP,
      maxP,
      minY,
      maxY,
    };
  }, [analysis, safeEntry, notionalUsd, side, marketDirection, safeStrike, liveSpot]);

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      {/* LEFT 4 COLS: Perp Position Builder & Live Market Selector */}
      <section className="space-y-4 lg:col-span-4">
        <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-4">
          <div className="flex items-center justify-between border-b border-slate-800/80 pb-2.5">
            <div>
              <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-100">
                Perp Position Parameters
              </h2>
              <p className="text-[11px] text-slate-400">
                Model an active perp to hedge liquidation wicks via pm-AMM
              </p>
            </div>
            <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
              PILLAR 1
            </span>
          </div>

          {/* Asset & Side */}
          <div className="mt-3 grid grid-cols-2 gap-2">
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-400">Asset</label>
              <div className="mt-1 grid grid-cols-3 gap-1">
                {(["SOL", "BTC", "ETH"] as SupportedAsset[]).map((a) => (
                  <button
                    key={a}
                    type="button"
                    onClick={() => {
                      setEntryLocked(false);
                      onSelectAsset(a);
                    }}
                    className={`rounded border py-1.5 font-mono text-xs font-semibold transition-colors ${
                      selectedAsset === a
                        ? "border-cyan-500/60 bg-cyan-500/15 text-cyan-200"
                        : "border-slate-800 bg-[#07090D] text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {a}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-400">Side</label>
              <div className="mt-1 grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() => setSide("long")}
                  className={`rounded border py-1.5 font-mono text-xs font-bold transition-colors ${
                    side === "long"
                      ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-300"
                      : "border-slate-800 bg-[#07090D] text-slate-400 hover:text-slate-200"
                  }`}
                >
                  LONG
                </button>
                <button
                  type="button"
                  onClick={() => setSide("short")}
                  className={`rounded border py-1.5 font-mono text-xs font-bold transition-colors ${
                    side === "short"
                      ? "border-rose-500/60 bg-rose-500/15 text-rose-300"
                      : "border-slate-800 bg-[#07090D] text-slate-400 hover:text-slate-200"
                  }`}
                >
                  SHORT
                </button>
              </div>
            </div>
          </div>

          {/* Notional & Presets */}
          <div className="mt-3">
            <div className="flex items-center justify-between">
              <label className="font-mono text-[10px] uppercase text-slate-400">
                Position Notional (USD)
              </label>
              <div className="flex gap-1">
                {[5000, 10000, 25000, 50000].map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setNotionalUsd(v)}
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                      notionalUsd === v
                        ? "bg-cyan-500/20 text-cyan-300"
                        : "bg-slate-800/80 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    ${v / 1000}k
                  </button>
                ))}
              </div>
            </div>
            <input
              type="number"
              min={100}
              step={500}
              value={notionalUsd}
              onChange={(e) => setNotionalUsd(Number(e.target.value) || 0)}
              className="mt-1 w-full rounded border border-slate-800 bg-[#07090D] px-3 py-1.5 font-mono text-xs tabular-nums text-slate-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>

          {/* Leverage Slider */}
          <div className="mt-3">
            <div className="flex items-center justify-between font-mono text-xs">
              <span className="text-[10px] uppercase text-slate-400">Leverage</span>
              <span
                className={`font-bold tabular-nums ${
                  leverage >= 20
                    ? "text-rose-400"
                    : leverage >= 10
                      ? "text-amber-400"
                      : "text-emerald-400"
                }`}
              >
                {leverage}×{" "}
                <span className="font-normal text-slate-400">
                  (IM: {fmtUsd(notionalUsd / leverage, 0)})
                </span>
              </span>
            </div>
            <input
              type="range"
              min={2}
              max={50}
              step={1}
              value={leverage}
              onChange={(e) => setLeverage(Number(e.target.value))}
              className="mt-1.5 w-full"
            />
            <div className="flex justify-between font-mono text-[10px] text-slate-500">
              <span>2×</span>
              <span>10×</span>
              <span>20×</span>
              <span>35×</span>
              <span>50×</span>
            </div>
          </div>

          {/* Entry, Maint Margin, Vol */}
          <div className="mt-3 grid grid-cols-3 gap-2">
            <div>
              <div className="flex items-center justify-between">
                <label className="font-mono text-[10px] uppercase text-slate-400">Entry ($)</label>
                <button
                  type="button"
                  onClick={() => {
                    setEntryLocked(false);
                    setEntryPrice(Number(liveSpot.toFixed(liveSpot >= 1000 ? 2 : 4)));
                  }}
                  className="font-mono text-[9px] text-cyan-400 hover:underline"
                >
                  SYNC
                </button>
              </div>
              <input
                type="number"
                step="any"
                value={entryPrice}
                onChange={(e) => {
                  setEntryLocked(true);
                  setEntryPrice(Number(e.target.value) || 0);
                }}
                className="mt-1 w-full rounded border border-slate-800 bg-[#07090D] px-2 py-1.5 font-mono text-xs tabular-nums text-slate-100 focus:border-cyan-400 focus:outline-none"
              />
            </div>

            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-400">
                Maint (%)
              </label>
              <input
                type="number"
                min={0.1}
                max={2.5}
                step={0.1}
                value={mmrPct}
                onChange={(e) => setMmrPct(Number(e.target.value) || 0.5)}
                className="mt-1 w-full rounded border border-slate-800 bg-[#07090D] px-2 py-1.5 font-mono text-xs tabular-nums text-slate-100 focus:border-cyan-400 focus:outline-none"
              />
            </div>

            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-400">
                Vol (<span className="normal-case">σ</span> %)
              </label>
              <input
                type="number"
                min={10}
                max={250}
                step={5}
                value={annualVolPct}
                onChange={(e) => setAnnualVolPct(Number(e.target.value) || 60)}
                className="mt-1 w-full rounded border border-slate-800 bg-[#07090D] px-2 py-1.5 font-mono text-xs tabular-nums text-slate-100 focus:border-cyan-400 focus:outline-none"
              />
            </div>
          </div>

          {/* Catalyst Strike Override */}
          <div className="mt-3 grid grid-cols-2 gap-2 border-t border-slate-800/70 pt-3">
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-400">
                Event Strike K ($)
              </label>
              <input
                type="number"
                step="any"
                value={strikePrice}
                onChange={(e) => setStrikePrice(Number(e.target.value) || 0)}
                className="mt-1 w-full rounded border border-slate-800 bg-[#07090D] px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-100 focus:border-cyan-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-400">
                YES Condition
              </label>
              <div className="mt-1 grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() => setMarketDirection("above")}
                  className={`rounded border py-1.5 font-mono text-[11px] ${
                    marketDirection === "above"
                      ? "border-cyan-500/50 bg-cyan-500/15 text-cyan-200"
                      : "border-slate-800 bg-[#07090D] text-slate-400"
                  }`}
                >
                  S &gt; K
                </button>
                <button
                  type="button"
                  onClick={() => setMarketDirection("below")}
                  className={`rounded border py-1.5 font-mono text-[11px] ${
                    marketDirection === "below"
                      ? "border-cyan-500/50 bg-cyan-500/15 text-cyan-200"
                      : "border-slate-800 bg-[#07090D] text-slate-400"
                  }`}
                >
                  S &lt; K
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Live Devnet pm-AMM Market Selector */}
        <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-100">
                Live Devnet mUSDC Pool
              </h3>
              <p className="font-mono text-[10px] text-slate-400">
                {markets.length} active pools on GV1FMG…N16y
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setShowCreate(!showCreate)}
                className="flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-1 font-mono text-[10px] font-semibold text-cyan-300 hover:bg-cyan-500/20"
              >
                <Plus className="h-3 w-3" />
                <span>Deploy [GP]</span>
              </button>
              <button
                type="button"
                onClick={() => void onRefreshMarkets()}
                disabled={loadingMarkets}
                className="rounded border border-slate-800 bg-[#07090D] p-1 text-slate-400 hover:text-cyan-300"
                title="Refresh live Devnet markets"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingMarkets ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          {showCreate && (
            <div className="mt-3 space-y-2 rounded border border-cyan-500/30 bg-[#0A0F18] p-3">
              <div className="font-mono text-[10px] font-semibold uppercase text-cyan-300">
                Deploy Live [GP] Perp-Strike Market on Devnet
              </div>
              <div className="font-mono text-[11px] text-slate-300">
                [GP] {selectedAsset} {marketDirection === "above" ? ">" : "<"} ${safeStrike}{" "}
                {createDurationHrs}h [PYTH:{selectedAsset}]
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block font-mono text-[9px] text-slate-400">Seed mUSDC</label>
                  <input
                    type="number"
                    min={5}
                    value={createDeposit}
                    onChange={(e) => setCreateDeposit(Number(e.target.value) || 20)}
                    className="mt-0.5 w-full rounded border border-slate-700 bg-[#07090D] px-2 py-1 font-mono text-xs text-slate-100"
                  />
                </div>
                <div>
                  <label className="block font-mono text-[9px] text-slate-400">Init YES %</label>
                  <input
                    type="number"
                    min={5}
                    max={95}
                    value={createPricePct}
                    onChange={(e) => setCreatePricePct(Number(e.target.value) || 50)}
                    className="mt-0.5 w-full rounded border border-slate-700 bg-[#07090D] px-2 py-1 font-mono text-xs text-slate-100"
                  />
                </div>
                <div>
                  <label className="block font-mono text-[9px] text-slate-400">Duration (h)</label>
                  <input
                    type="number"
                    min={1}
                    max={168}
                    value={createDurationHrs}
                    onChange={(e) => setCreateDurationHrs(Number(e.target.value) || 24)}
                    className="mt-0.5 w-full rounded border border-slate-700 bg-[#07090D] px-2 py-1 font-mono text-xs text-slate-100"
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={handleDeployNewMarket}
                disabled={creatingMarket || !wallet.client}
                className="w-full rounded border border-cyan-500/50 bg-cyan-500/20 py-1.5 font-mono text-xs font-semibold text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-50"
              >
                {creatingMarket ? "Deploying on Solana Devnet…" : "Deploy Market + Seed LP"}
              </button>
            </div>
          )}

          <div className="mt-3 max-h-[260px] space-y-1.5 overflow-y-auto pr-1">
            {markets.length === 0 ? (
              <div className="rounded border border-slate-800/80 bg-[#07090D] p-3 font-mono text-xs text-slate-400">
                {loadingMarkets
                  ? "Fetching active mUSDC pools from Solana Devnet…"
                  : "No active mUSDC pools loaded yet. Click Refresh or Deploy [GP] above."}
              </div>
            ) : (
              markets.slice(0, 20).map((m) => {
                const active = selectedMarket?.pda === m.pda;
                return (
                  <button
                    key={m.pda}
                    type="button"
                    onClick={() => onSelectMarketPda(m.pda)}
                    className={`w-full rounded border px-2.5 py-2 text-left transition-colors ${
                      active
                        ? "border-cyan-500/60 bg-cyan-500/10"
                        : "border-slate-800/80 bg-[#07090D] hover:border-slate-700"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="line-clamp-1 font-mono text-[11px] font-medium text-slate-200">
                        {m.isGaussPerp && (
                          <span className="mr-1 rounded bg-emerald-500/20 px-1 py-0.5 text-[9px] font-bold text-emerald-300">
                            GP
                          </span>
                        )}
                        {m.name}
                      </span>
                      <span className="shrink-0 font-mono text-xs font-bold tabular-nums text-cyan-300">
                        {fmtPct(m.state.price, 1)}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-slate-500 tabular-nums">
                      <span>TVL {fmtUsd(m.poolValueUsdc, 1)}</span>
                      <span>T-{fmtTimeLeft(m.state.secondsLeft)}</span>
                      <span>{shortAddr(m.pda)}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </section>

      {/* RIGHT 8 COLS: Quantitative Risk Engine + Payoff Chart + Atomic Execution Ticket */}
      <section className="space-y-4 lg:col-span-8">
        {/* Top Quantitative Telemetry Strip */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-3">
            <div className="font-mono text-[10px] uppercase text-slate-400">Liquidation Price</div>
            <div className="mt-1 font-mono text-lg font-bold tabular-nums text-rose-400">
              {analysis ? fmtPrice(analysis.liquidation.liquidationPrice) : "—"}
            </div>
            <div className="mt-0.5 font-mono text-[10px] tabular-nums text-slate-400">
              {analysis
                ? `${(analysis.liquidation.distanceToLiqPct * 100).toFixed(2)}% away · Wick P=${fmtPct(analysis.intradayLiqTouchProb, 1)}`
                : "—"}
            </div>
          </div>

          <div className="rounded-md border border-emerald-500/30 bg-[#0D1415] p-3">
            <div className="font-mono text-[10px] uppercase text-emerald-300/80">
              Liq-Free Eff. Leverage
            </div>
            <div className="mt-1 font-mono text-lg font-bold tabular-nums text-emerald-400">
              {analysis ? `${analysis.effectiveLeverage.toFixed(2)}×` : "—"}
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-slate-400">
              1 / P_amm ({analysis ? fmtPct(analysis.ammHedgePrice, 1) : "—"}) · 0% funding
            </div>
          </div>

          <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-3">
            <div className="font-mono text-[10px] uppercase text-slate-400">
              Gaussian Fair vs pm-AMM
            </div>
            <div className="mt-1 flex items-baseline gap-1.5 font-mono text-lg font-bold tabular-nums">
              <span className="text-slate-100">
                {analysis ? fmtPct(analysis.fairHedgeProb, 1) : "—"}
              </span>
              <span className="text-xs font-normal text-slate-500">vs</span>
              <span className="text-cyan-300">
                {analysis ? fmtPct(analysis.ammHedgePrice, 1) : "—"}
              </span>
            </div>
            <div
              className={`mt-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                (analysis?.skewEdgeBps ?? 0) >= 0 ? "text-emerald-400" : "text-amber-400"
              }`}
            >
              Edge: {analysis ? fmtBps(analysis.skewEdgeBps) : "—"} (
              {analysis?.hedgeSide.toUpperCase()} leg)
            </div>
          </div>

          <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-3">
            <div className="font-mono text-[10px] uppercase text-slate-400">
              Optimal Hedge Size
            </div>
            <div className="mt-1 font-mono text-lg font-bold tabular-nums text-amber-300">
              {analysis ? fmtUsd(analysis.optimalHedgeUsdc, 2) : "—"}
            </div>
            <div className="mt-0.5 font-mono text-[10px] tabular-nums text-slate-400">
              Payout {analysis ? fmtUsd(analysis.expectedHedgePayoutUsd, 0) : "—"} · Net 2% fee
            </div>
          </div>
        </div>

        {/* Convex Payoff Diagram (SVG) */}
        <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-100">
                Liquidation Cliff vs GaussPerp Convex Hedge Payoff
              </h3>
              <p className="text-[11px] text-slate-400">
                Binary outcome tokens pay 1.00 mUSDC on adverse settlement with ZERO liquidation
                price and ZERO funding carry
              </p>
            </div>
            <div className="flex items-center gap-3 font-mono text-[10px]">
              <span className="flex items-center gap-1.5 text-rose-400">
                <span className="h-0.5 w-3 bg-rose-400" /> Unhedged Perp
              </span>
              <span className="flex items-center gap-1.5 text-emerald-400">
                <span className="h-0.5 w-3 bg-emerald-400" /> GaussPerp Hedged
              </span>
              <span className="flex items-center gap-1.5 text-amber-400">
                <span className="h-2.5 w-0.5 bg-amber-400" /> P_liq
              </span>
              <span className="flex items-center gap-1.5 text-cyan-400">
                <span className="h-2.5 w-0.5 bg-cyan-400" /> Strike K
              </span>
            </div>
          </div>

          {payoffSvg && (
            <div className="mt-3 overflow-x-auto">
              <svg
                viewBox={`0 0 ${payoffSvg.W} ${payoffSvg.H}`}
                className="h-[195px] w-full min-w-[460px]"
                role="img"
                aria-label="Perp unhedged versus GaussPerp hedged payoff curve"
              >
                {/* Gridlines */}
                <line
                  x1={payoffSvg.padL}
                  y1={payoffSvg.zeroY}
                  x2={payoffSvg.W - payoffSvg.padR}
                  y2={payoffSvg.zeroY}
                  stroke="#334155"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
                {/* Spot vertical */}
                <line
                  x1={payoffSvg.spotX}
                  y1={payoffSvg.padT}
                  x2={payoffSvg.spotX}
                  y2={payoffSvg.H - payoffSvg.padB}
                  stroke="#94a3b8"
                  strokeOpacity="0.4"
                  strokeDasharray="2 3"
                />
                {/* Strike K vertical */}
                <line
                  x1={payoffSvg.strikeX}
                  y1={payoffSvg.padT}
                  x2={payoffSvg.strikeX}
                  y2={payoffSvg.H - payoffSvg.padB}
                  stroke="#22d3ee"
                  strokeWidth="1"
                  strokeOpacity="0.65"
                  strokeDasharray="3 2"
                />
                {/* Liquidation vertical */}
                <line
                  x1={payoffSvg.liqX}
                  y1={payoffSvg.padT}
                  x2={payoffSvg.liqX}
                  y2={payoffSvg.H - payoffSvg.padB}
                  stroke="#f59e0b"
                  strokeWidth="1.2"
                  strokeDasharray="4 2"
                />
                {/* Unhedged Perp Curve */}
                <path
                  d={payoffSvg.unhedgedPath}
                  fill="none"
                  stroke="#f43f5e"
                  strokeWidth="1.8"
                  strokeOpacity="0.85"
                />
                {/* Hedged Curve */}
                <path
                  d={payoffSvg.hedgedPath}
                  fill="none"
                  stroke="#10b981"
                  strokeWidth="2.4"
                />

                {/* Axis labels */}
                <text
                  x={payoffSvg.padL - 6}
                  y={payoffSvg.zeroY + 3}
                  textAnchor="end"
                  fill="#94a3b8"
                  fontSize="9"
                  fontFamily="JetBrains Mono, monospace"
                >
                  $0
                </text>
                <text
                  x={payoffSvg.padL - 6}
                  y={payoffSvg.padT + 8}
                  textAnchor="end"
                  fill="#10b981"
                  fontSize="9"
                  fontFamily="JetBrains Mono, monospace"
                >
                  +{fmtUsd(payoffSvg.maxY, 0)}
                </text>
                <text
                  x={payoffSvg.padL - 6}
                  y={payoffSvg.H - payoffSvg.padB}
                  textAnchor="end"
                  fill="#f43f5e"
                  fontSize="9"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {fmtUsd(payoffSvg.minY, 0)}
                </text>

                <text
                  x={payoffSvg.liqX}
                  y={payoffSvg.padT + 10}
                  textAnchor="middle"
                  fill="#fbbf24"
                  fontSize="9"
                  fontFamily="JetBrains Mono, monospace"
                >
                  LIQ {fmtPrice(analysis!.liquidation.liquidationPrice)}
                </text>
                <text
                  x={payoffSvg.spotX}
                  y={payoffSvg.H - 8}
                  textAnchor="middle"
                  fill="#22d3ee"
                  fontSize="9"
                  fontFamily="JetBrains Mono, monospace"
                >
                  SPOT {fmtPrice(liveSpot)}
                </text>
                <text
                  x={payoffSvg.padL}
                  y={payoffSvg.H - 8}
                  textAnchor="start"
                  fill="#64748b"
                  fontSize="9"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {fmtPrice(payoffSvg.minP)}
                </text>
                <text
                  x={payoffSvg.W - payoffSvg.padR}
                  y={payoffSvg.H - 8}
                  textAnchor="end"
                  fill="#64748b"
                  fontSize="9"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {fmtPrice(payoffSvg.maxP)}
                </text>
              </svg>
            </div>
          )}
        </div>

        {/* 1-Click Atomic On-Chain Hedge Execution Ticket */}
        <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
            <div className="flex items-center gap-2">
              <Zap className="h-4 w-4 text-cyan-400" />
              <div>
                <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-100">
                  Atomic Devnet Execution Ticket · [SPL Memo + pm-AMM Swap]
                </h3>
                <p className="font-mono text-[10px] text-slate-400">
                  {selectedMarket ? (
                    <>
                      Pool: <span className="text-slate-200">{selectedMarket.name}</span>{" "}
                      <a
                        href={solscanDevnetAccountUrl(selectedMarket.pda)}
                        target="_blank"
                        rel="noreferrer"
                        className="text-cyan-400 hover:underline"
                      >
                        ({shortAddr(selectedMarket.pda)} ↗)
                      </a>
                    </>
                  ) : (
                    "Select an active Devnet market from the pool directory"
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 rounded border border-slate-800 bg-[#07090D] p-0.5 font-mono text-[10px]">
              {(
                [
                  { id: "auto", label: `AUTO (${analysis?.hedgeSide.toUpperCase() ?? "NO"})` },
                  { id: "usdcToYes", label: "BUY YES" },
                  { id: "usdcToNo", label: "BUY NO" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setOverrideDir(opt.id)}
                  className={`rounded px-2 py-1 transition-colors ${
                    overrideDir === opt.id
                      ? opt.id === "usdcToYes"
                        ? "bg-emerald-500/20 text-emerald-300"
                        : opt.id === "usdcToNo"
                          ? "bg-rose-500/20 text-rose-300"
                          : "bg-cyan-500/20 text-cyan-200"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-12">
            {/* Input Amount & Slippage */}
            <div className="space-y-3 md:col-span-5">
              <div>
                <div className="flex items-center justify-between">
                  <label className="font-mono text-[10px] uppercase text-slate-400">
                    Spend (mUSDC)
                  </label>
                  <div className="flex gap-1">
                    {[2, 5, 10, 25].map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => setTradeAmountUsdc(amt)}
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                          tradeAmountUsdc === amt
                            ? "bg-cyan-500/20 text-cyan-300"
                            : "bg-slate-800 text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        ${amt}
                      </button>
                    ))}
                  </div>
                </div>
                <input
                  type="number"
                  min={0.5}
                  step={0.5}
                  value={tradeAmountUsdc}
                  onChange={(e) => setTradeAmountUsdc(Number(e.target.value) || 0)}
                  className="mt-1 w-full rounded border border-slate-700 bg-[#07090D] px-3 py-2 font-mono text-sm font-semibold tabular-nums text-slate-100 focus:border-cyan-400 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-between font-mono text-[11px]">
                <span className="text-slate-400">Slippage Guard</span>
                <div className="flex gap-1">
                  {[50, 100, 200].map((bps) => (
                    <button
                      key={bps}
                      type="button"
                      onClick={() => setSlippageBps(bps)}
                      className={`rounded px-1.5 py-0.5 text-[10px] ${
                        slippageBps === bps
                          ? "bg-slate-700 text-slate-100"
                          : "bg-slate-900 text-slate-400"
                      }`}
                    >
                      {(bps / 100).toFixed(1)}%
                    </button>
                  ))}
                </div>
              </div>

              <div className="min-w-0 overflow-hidden rounded border border-slate-800 bg-[#07090D] p-2 font-mono text-[10px]">
                <div className="text-slate-500">SPL MEMO PROOF TAG</div>
                <div className="mt-0.5 break-all [overflow-wrap:anywhere] text-cyan-300/90">
                  {analysis?.memoPayload ?? "GAUSSPERP_HEDGE"}
                </div>
              </div>
            </div>

            {/* Accrued-Reserve Quote Preview & Execute CTA */}
            <div className="flex flex-col justify-between space-y-3 md:col-span-7">
              <div className="grid grid-cols-2 gap-2 rounded border border-slate-800/90 bg-[#07090D] p-3 font-mono text-xs tabular-nums">
                <div>
                  <div className="text-[10px] text-slate-500">EST. OUTPUT (NET 2% FEE)</div>
                  <div
                    className={`mt-0.5 text-base font-bold ${
                      execDirection === "usdcToYes" ? "text-emerald-400" : "text-rose-400"
                    }`}
                  >
                    {liveSwapQuote
                      ? `${(liveSwapQuote.out / USDC_SCALE).toFixed(4)} ${execDirection === "usdcToYes" ? "YES" : "NO"}`
                      : "—"}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">MIN OUTPUT ({slippageBps} BPS)</div>
                  <div className="mt-0.5 text-base font-semibold text-slate-200">
                    {liveSwapQuote
                      ? `${(minOutput(liveSwapQuote, slippageBps) / USDC_SCALE).toFixed(4)}`
                      : "—"}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">2% USDC-LEG FEE</div>
                  <div className="text-amber-300">
                    {liveSwapQuote ? `${(liveSwapQuote.fee / USDC_SCALE).toFixed(4)} mUSDC` : "—"}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">YES PRICE IMPACT</div>
                  <div className="text-slate-300">
                    {liveSwapQuote
                      ? `${fmtPct(liveSwapQuote.priceBefore, 2)} → ${fmtPct(liveSwapQuote.priceAfter, 2)} (${fmtBps(liveSwapQuote.priceImpactBps)})`
                      : "—"}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={handleExecuteSwap}
                disabled={submitting || !wallet.client || !selectedMarket || !liveSwapQuote}
                className={`flex w-full items-center justify-center gap-2 rounded border py-2.5 font-mono text-xs font-bold uppercase tracking-wider transition-all disabled:cursor-not-allowed disabled:opacity-45 ${
                  execDirection === "usdcToYes"
                    ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30"
                    : "border-rose-400/60 bg-rose-500/20 text-rose-200 hover:bg-rose-500/30"
                }`}
              >
                <ArrowRightLeft className="h-4 w-4" />
                <span>
                  {submitting
                    ? "Signing & Confirming on Solana Devnet…"
                    : `Execute Atomic Hedge (${execDirection === "usdcToYes" ? "Buy YES" : "Buy NO"} · $${tradeAmountUsdc.toFixed(2)} mUSDC)`}
                </span>
              </button>
            </div>
          </div>

          {/* Live Error or Confirmed Solscan Receipt */}
          {txError && (
            <div className="mt-3 flex items-start gap-2 rounded border border-rose-500/40 bg-rose-500/10 p-2.5 font-mono text-xs text-rose-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{txError}</span>
            </div>
          )}

          {lastTx && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded border border-emerald-500/40 bg-emerald-500/10 p-2.5 font-mono text-xs text-emerald-200">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>
                  Confirmed! Received ~{lastTx.outTokens.toFixed(4)} {lastTx.side} tokens with
                  atomic SPL Memo proof.
                </span>
              </div>
              <a
                href={solscanDevnetTxUrl(lastTx.sig)}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1 rounded border border-emerald-400/40 bg-emerald-500/20 px-2 py-1 text-[11px] font-semibold text-emerald-100 hover:bg-emerald-500/30"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>Solscan Devnet</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
