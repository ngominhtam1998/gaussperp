import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Plus,
  RefreshCw,
  Share2,
  ShieldCheck,
  Zap,
} from "lucide-react";
import type { SwapDirection } from "@pm-amm/sdk";
import {
  type OhlcvCandle,
  type PerpMarketSnapshot,
  type PythPriceReading,
  type SupportedAsset,
  USDC_SCALE,
  analyzePerpHedge,
  computeTerminalPayoffCurve,
  fetchBinancePerpKlines,
  minOutput,
  quoteSwap,
  simulateWickOutBacktest,
  solscanDevnetAccountUrl,
  solscanDevnetTxUrl,
} from "@gaussperp/core";
import type { UseBurnerWalletReturn } from "../lib/useBurnerWallet";
import { sendAtomicSwapWithMemo } from "../lib/solanaClient";
import {
  buildShareUrl,
  buildXIntentUrl,
  extractErrorMessage,
  fmtBps,
  fmtPct,
  fmtPrice,
  fmtTimeLeft,
  fmtUsd,
  shortAddr,
} from "../lib/format";
import type { LiveMarketItem, TxReceipt } from "../lib/types";

type VenueSelection = "blended" | "jupiter" | "hyperliquid" | "binance";
type ChartMode = "payoff" | "replay";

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
  initialSide?: "long" | "short";
  initialLeverage?: number;
  initialNotionalUsd?: number;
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
  initialSide = "long",
  initialLeverage = 10,
  initialNotionalUsd = 10_000,
}: PerpHedgeTerminalProps) {
  const [selectedVenue, setSelectedVenue] = useState<VenueSelection>("blended");
  const [side, setSide] = useState<"long" | "short">(initialSide);
  const [notionalUsd, setNotionalUsd] = useState<number>(initialNotionalUsd);
  const [leverage, setLeverage] = useState<number>(initialLeverage);

  const assetFeed = perpFeeds[selectedAsset];
  const venueQuote =
    selectedVenue === "jupiter"
      ? assetFeed?.venues.jupiter
      : selectedVenue === "hyperliquid"
        ? assetFeed?.venues.hyperliquid
        : selectedVenue === "binance"
          ? assetFeed?.venues.binance
          : undefined;

  const liveSpot =
    venueQuote?.markPrice ??
    assetFeed?.markPrice ??
    pythPrices[selectedAsset]?.price ??
    DEFAULT_SPOT[selectedAsset];

  const liveFundingApr =
    selectedVenue === "jupiter" && venueQuote
      ? side === "short" && venueQuote.shortBorrowApr != null
        ? venueQuote.shortBorrowApr
        : venueQuote.fundingRateApr
      : (venueQuote?.fundingRateApr ?? assetFeed?.fundingRateApr ?? 0.1);

  const fundingIsBorrowCost = selectedVenue === "jupiter" && Boolean(venueQuote);

  const [entryPrice, setEntryPrice] = useState<number>(liveSpot);
  const [entryLocked, setEntryLocked] = useState(false);
  const [mmrPct, setMmrPct] = useState<number>(0.5);
  const [annualVolPct, setAnnualVolPct] = useState<number>(DEFAULT_VOL[selectedAsset] * 100);
  const [strikePrice, setStrikePrice] = useState<number>(() => Math.round(liveSpot * 0.94));
  const [marketDirection, setMarketDirection] = useState<"above" | "below">("above");
  const [horizonHours, setHorizonHours] = useState<number>(24);

  // Payoff / Live 72h Candle Replay state
  const [chartMode, setChartMode] = useState<ChartMode>("payoff");
  const [klinesByAsset, setKlinesByAsset] = useState<Partial<Record<SupportedAsset, OhlcvCandle[]>>>({});
  const [loadingKlines, setLoadingKlines] = useState(false);
  const [klinesError, setKlinesError] = useState<string | null>(null);

  // Share button feedback
  const [copiedShare, setCopiedShare] = useState(false);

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

  // Fetch & cache real 72h Binance Futures 1h OHLCV candles for the active asset
  useEffect(() => {
    if (klinesByAsset[selectedAsset]) return;
    let cancelled = false;
    setLoadingKlines(true);
    setKlinesError(null);
    fetchBinancePerpKlines(selectedAsset, 72, { timeoutMs: 6_000 })
      .then((candles) => {
        if (cancelled) return;
        setKlinesByAsset((prev) => ({ ...prev, [selectedAsset]: candles }));
      })
      .catch((err) => {
        if (cancelled) return;
        setKlinesError(err instanceof Error ? err.message : "Failed to load 72h candles");
      })
      .finally(() => {
        if (!cancelled) setLoadingKlines(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedAsset, klinesByAsset]);

  // Sync entry price & vol when switching asset or venue (unless manually locked)
  useEffect(() => {
    setAnnualVolPct(Math.round(DEFAULT_VOL[selectedAsset] * 100));
    if (!entryLocked) {
      setEntryPrice(Number(liveSpot.toFixed(liveSpot >= 1000 ? 2 : 4)));
      setStrikePrice(
        liveSpot >= 1000 ? Math.round((liveSpot * 0.95) / 100) * 100 : Math.round(liveSpot * 0.95),
      );
    }
  }, [selectedAsset, selectedVenue, entryLocked, liveSpot]);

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

  const shareUrl = useMemo(
    () =>
      buildShareUrl({
        tab: "hedge",
        asset: selectedAsset,
        side,
        lev: leverage,
        notional: Math.round(notionalUsd),
        market: selectedMarket?.pda,
      }),
    [selectedAsset, side, leverage, notionalUsd, selectedMarket?.pda],
  );

  const xShareUrl = useMemo(() => {
    const liqStr = analysis ? fmtPrice(analysis.liquidation.liquidationPrice) : "—";
    const effLevStr = analysis ? `${analysis.effectiveLeverage.toFixed(1)}x` : "";
    const text = `Hedging my ${leverage}x ${selectedAsset} ${side.toUpperCase()} perp (liq ${liqStr}) with ${effLevStr} liquidation-free binary leverage on @GaussPerp (Solana pm-AMM):`;
    return buildXIntentUrl(text, shareUrl);
  }, [analysis, leverage, selectedAsset, side, shareUrl]);

  const handleCopyShareLink = async () => {
    await navigator.clipboard.writeText(shareUrl).catch(() => {});
    setCopiedShare(true);
    setTimeout(() => setCopiedShare(false), 1800);
  };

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

  // Terminal Payoff Curve powered directly by @gaussperp/core computeTerminalPayoffCurve (41 pts)
  const payoffSvg = useMemo(() => {
    if (!analysis) return null;
    const hedgeCost = Math.min(analysis.optimalHedgeUsdc, analysis.liquidation.initialMarginUsd * 0.85);
    const curve = computeTerminalPayoffCurve({
      side,
      entryPrice: safeEntry,
      notionalUsd: Math.max(100, notionalUsd),
      leverage: Math.max(1, Math.min(50, leverage)),
      maintenanceMarginRate: effectiveMmr,
      strikePrice: safeStrike,
      marketDirection,
      hedgeSide: analysis.hedgeSide,
      hedgeCostUsdc: hedgeCost,
      payoutTokens: analysis.expectedHedgePayoutUsd,
      steps: 41,
      rangePct: 0.25,
    });

    const W = 560;
    const H = 195;
    const padL = 58;
    const padR = 16;
    const padT = 16;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const minY = curve.minPnlUsd * 1.08;
    const maxY = Math.max(curve.maxPnlUsd * 1.05, analysis.liquidation.initialMarginUsd * 0.5);

    const sx = (s: number) =>
      padL + ((s - curve.minSpot) / Math.max(curve.maxSpot - curve.minSpot, 1e-6)) * plotW;
    const sy = (y: number) => padT + ((maxY - y) / Math.max(maxY - minY, 1)) * plotH;

    const unhedgedPath = curve.points
      .map((pt, i) => `${i === 0 ? "M" : "L"}${sx(pt.spot).toFixed(1)},${sy(pt.unhedgedPnlUsd).toFixed(1)}`)
      .join(" ");
    const hedgedPath = curve.points
      .map((pt, i) => `${i === 0 ? "M" : "L"}${sx(pt.spot).toFixed(1)},${sy(pt.hedgedPnlUsd).toFixed(1)}`)
      .join(" ");

    const clampSpot = (p: number) => Math.min(Math.max(p, curve.minSpot), curve.maxSpot);

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      zeroY: sy(0),
      liqX: sx(clampSpot(curve.liquidationPrice)),
      strikeX: sx(clampSpot(safeStrike)),
      spotX: sx(clampSpot(liveSpot)),
      unhedgedPath,
      hedgedPath,
      minP: curve.minSpot,
      maxP: curve.maxSpot,
      minY,
      maxY,
    };
  }, [analysis, safeEntry, notionalUsd, leverage, effectiveMmr, side, marketDirection, safeStrike, liveSpot]);

  // Real Live 72-Hour Wick-Out Backtest powered by @gaussperp/core simulateWickOutBacktest
  const backtest = useMemo(() => {
    const candles = klinesByAsset[selectedAsset];
    if (!analysis || !candles || candles.length === 0) return null;
    const hedgeCost = Math.min(analysis.optimalHedgeUsdc, analysis.liquidation.initialMarginUsd * 0.85);
    try {
      return simulateWickOutBacktest(candles, {
        side,
        notionalUsd: Math.max(100, notionalUsd),
        leverage: Math.max(1, Math.min(50, leverage)),
        entryPrice: safeEntry,
        anchorToEntry: true,
        maintenanceMarginRate: effectiveMmr,
        fundingRateApr: liveFundingApr,
        fundingIsBorrowCost,
        strikePrice: safeStrike,
        marketDirection,
        hedgeSide: analysis.hedgeSide,
        hedgeCostUsdc: hedgeCost,
        payoutTokens: analysis.expectedHedgePayoutUsd,
      });
    } catch {
      return null;
    }
  }, [
    klinesByAsset,
    selectedAsset,
    analysis,
    side,
    notionalUsd,
    leverage,
    safeEntry,
    effectiveMmr,
    liveFundingApr,
    fundingIsBorrowCost,
    safeStrike,
    marketDirection,
  ]);

  const replaySvg = useMemo(() => {
    if (!backtest || backtest.points.length === 0) return null;
    const pts = backtest.points;
    let minP = Math.min(backtest.liquidationPrice, backtest.entryPrice);
    let maxP = Math.max(backtest.liquidationPrice, backtest.entryPrice);
    for (const p of pts) {
      if (p.low < minP) minP = p.low;
      if (p.high > maxP) maxP = p.high;
    }
    if (safeStrike >= minP * 0.85 && safeStrike <= maxP * 1.15) {
      minP = Math.min(minP, safeStrike);
      maxP = Math.max(maxP, safeStrike);
    }
    const span = Math.max(maxP - minP, backtest.entryPrice * 0.02);
    minP -= span * 0.08;
    maxP += span * 0.08;

    const W = 560;
    const H = 195;
    const padL = 58;
    const padR = 16;
    const padT = 16;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const sx = (idx: number) =>
      padL + (pts.length <= 1 ? 0.5 : idx / (pts.length - 1)) * plotW;
    const sy = (price: number) => padT + ((maxP - price) / Math.max(maxP - minP, 1e-6)) * plotH;

    const closePath = pts
      .map((p, i) => `${i === 0 ? "M" : "L"}${sx(i).toFixed(1)},${sy(p.close).toFixed(1)}`)
      .join(" ");

    const liqIdx = backtest.liquidationCandleIndex;
    const liqPoint = liqIdx !== null ? pts[liqIdx] : null;
    const liqMarkX = liqIdx !== null ? sx(liqIdx) : null;
    const liqMarkY = liqPoint ? sy(side === "long" ? liqPoint.low : liqPoint.high) : null;

    const strikeInView = safeStrike >= minP && safeStrike <= maxP;
    const firstTime = new Date(pts[0].openTimeMs).toLocaleDateString([], {
      month: "short",
      day: "numeric",
    });
    const lastTime = new Date(pts[pts.length - 1].closeTimeMs).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      minP,
      maxP,
      entryY: sy(backtest.entryPrice),
      liqY: sy(backtest.liquidationPrice),
      strikeY: strikeInView ? sy(safeStrike) : null,
      closePath,
      candles: pts.map((p, i) => ({
        x: sx(i),
        yHigh: sy(p.high),
        yLow: sy(p.low),
        bull: p.close >= p.open,
        liq: p.isLiquidated,
      })),
      liqMarkX,
      liqMarkY,
      firstTime,
      lastTime,
    };
  }, [backtest, safeStrike, side]);

  const jupQuote = assetFeed?.venues.jupiter;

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

          {/* Perp Venue Selector (Solana-native Jupiter Perps + Hyperliquid + Binance + Blended) */}
          <div className="mt-3">
            <div className="flex items-center justify-between">
              <label className="font-mono text-[10px] uppercase text-slate-400">
                Perp Venue Feed
              </label>
              <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                {selectedVenue === "jupiter" && jupQuote
                  ? `${side === "short" ? "Short" : "Long"} Borrow ${(liveFundingApr * 100).toFixed(2)}% APR`
                  : `Funding ${liveFundingApr >= 0 ? "+" : ""}${(liveFundingApr * 100).toFixed(2)}% APR`}
              </span>
            </div>
            <div className="mt-1 grid grid-cols-4 gap-1">
              {(
                [
                  { id: "blended", label: "Blended" },
                  { id: "jupiter", label: "Jup (SOL)" },
                  { id: "hyperliquid", label: "Hyperliq" },
                  { id: "binance", label: "Binance" },
                ] as const
              ).map((v) => {
                const available =
                  v.id === "blended" || Boolean(assetFeed?.venues[v.id]);
                const active = selectedVenue === v.id;
                return (
                  <button
                    key={v.id}
                    type="button"
                    disabled={!available}
                    onClick={() => {
                      setEntryLocked(false);
                      setSelectedVenue(v.id);
                    }}
                    className={`rounded border py-1 font-mono text-[10px] font-semibold transition-colors disabled:opacity-40 ${
                      active
                        ? v.id === "jupiter"
                          ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-200"
                          : "border-cyan-500/60 bg-cyan-500/15 text-cyan-200"
                        : "border-slate-800 bg-[#07090D] text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {v.label}
                  </button>
                );
              })}
            </div>
            {selectedVenue === "jupiter" && jupQuote && (
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 rounded border border-emerald-500/25 bg-emerald-500/5 px-2 py-1 font-mono text-[10px] tabular-nums text-emerald-300/90">
                <span>
                  JUP {selectedAsset} {fmtPrice(jupQuote.markPrice)}
                </span>
                <span>
                  Util {jupQuote.longUtilizationPct?.toFixed(1) ?? "—"}%L /{" "}
                  {jupQuote.shortUtilizationPct?.toFixed(1) ?? "—"}%S
                </span>
                <span>
                  {jupQuote.openFeeBps != null ? `${jupQuote.openFeeBps.toFixed(0)}bps` : "6bps"} ·{" "}
                  {jupQuote.volume24hUsd != null ? fmtUsd(jupQuote.volume24hUsd, 1) : "—"}
                </span>
              </div>
            )}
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

          {/* 1-Click Shareable Deep-Link Strip */}
          <div className="mt-3 flex items-center gap-2 border-t border-slate-800/70 pt-3">
            <button
              type="button"
              onClick={handleCopyShareLink}
              className="flex flex-1 items-center justify-center gap-1.5 rounded border border-slate-700 bg-[#07090D] py-1.5 font-mono text-[10px] font-semibold text-slate-200 transition-colors hover:border-cyan-500/50 hover:text-cyan-200"
              title="Copy pre-configured deep link to this hedge setup"
            >
              {copiedShare ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" />
                  <span className="text-emerald-300">Share Link Copied!</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3 text-cyan-400" />
                  <span>Copy Share Link</span>
                </>
              )}
            </button>
            <a
              href={xShareUrl}
              target="_blank"
              rel="noreferrer"
              className="flex items-center justify-center gap-1.5 rounded border border-slate-700 bg-[#07090D] px-3 py-1.5 font-mono text-[10px] font-semibold text-slate-200 transition-colors hover:border-cyan-500/50 hover:text-cyan-200"
              title="Share pre-configured hedge link on X"
            >
              <Share2 className="h-3 w-3 text-cyan-400" />
              <span>Share on X</span>
            </a>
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

          <div className="mt-3 max-h-[250px] space-y-1.5 overflow-y-auto pr-1">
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

      {/* RIGHT 8 COLS: Quantitative Risk Engine + Payoff/72h Replay Card + Atomic Execution Ticket */}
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

        {/* Payoff Cliff & Live 72h Wick-Out Replay Card */}
        <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-100">
                  {chartMode === "payoff"
                    ? "Liquidation Cliff vs GaussPerp Convex Hedge Payoff"
                    : `Live 72h ${selectedAsset}-PERP Wick-Out Stress Test`}
                </h3>
                {backtest && (
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                      backtest.unhedgedLiquidated
                        ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
                        : "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                    }`}
                  >
                    {backtest.unhedgedLiquidated
                      ? backtest.hedgePaidOut
                        ? "72H WICK: LIQUIDATED → HEDGED"
                        : "72H WICK: UNHEDGED LIQUIDATED"
                      : "72H WICK: SURVIVED"}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400">
                {chartMode === "payoff"
                  ? "Binary outcome tokens pay 1.00 mUSDC on adverse settlement with ZERO liquidation price and ZERO funding carry"
                  : `Real Binance 1h OHLCV wicks (${klinesByAsset[selectedAsset]?.length ?? 72}h, anchored to entry ${fmtPrice(safeEntry)}) · Drag leverage slider to stress-test`}
              </p>
            </div>

            <div className="flex items-center gap-1 rounded border border-slate-800 bg-[#07090D] p-0.5 font-mono text-[10px]">
              <button
                type="button"
                onClick={() => setChartMode("payoff")}
                className={`rounded px-2 py-1 font-semibold transition-colors ${
                  chartMode === "payoff"
                    ? "bg-cyan-500/20 text-cyan-200"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Terminal Payoff Curve
              </button>
              <button
                type="button"
                onClick={() => setChartMode("replay")}
                className={`flex items-center gap-1 rounded px-2 py-1 font-semibold transition-colors ${
                  chartMode === "replay"
                    ? "bg-emerald-500/20 text-emerald-200"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Activity className="h-3 w-3" />
                <span>Live 72h Candle Replay</span>
              </button>
            </div>
          </div>

          {chartMode === "payoff" && payoffSvg && (
            <>
              <div className="mt-2 flex flex-wrap items-center gap-3 font-mono text-[10px]">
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

              <div className="mt-2 overflow-x-auto">
                <svg
                  viewBox={`0 0 ${payoffSvg.W} ${payoffSvg.H}`}
                  className="h-[195px] w-full min-w-[460px]"
                  role="img"
                  aria-label="Perp unhedged versus GaussPerp hedged payoff curve"
                >
                  <line
                    x1={payoffSvg.padL}
                    y1={payoffSvg.zeroY}
                    x2={payoffSvg.W - payoffSvg.padR}
                    y2={payoffSvg.zeroY}
                    stroke="#334155"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                  />
                  <line
                    x1={payoffSvg.spotX}
                    y1={payoffSvg.padT}
                    x2={payoffSvg.spotX}
                    y2={payoffSvg.H - payoffSvg.padB}
                    stroke="#94a3b8"
                    strokeOpacity="0.4"
                    strokeDasharray="2 3"
                  />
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
                  <line
                    x1={payoffSvg.liqX}
                    y1={payoffSvg.padT}
                    x2={payoffSvg.liqX}
                    y2={payoffSvg.H - payoffSvg.padB}
                    stroke="#f59e0b"
                    strokeWidth="1.2"
                    strokeDasharray="4 2"
                  />
                  <path
                    d={payoffSvg.unhedgedPath}
                    fill="none"
                    stroke="#f43f5e"
                    strokeWidth="1.8"
                    strokeOpacity="0.85"
                  />
                  <path
                    d={payoffSvg.hedgedPath}
                    fill="none"
                    stroke="#10b981"
                    strokeWidth="2.4"
                  />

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
                    x={Math.max(payoffSvg.padL + 38, Math.min(payoffSvg.W - payoffSvg.padR - 38, payoffSvg.liqX))}
                    y={payoffSvg.padT + 10}
                    textAnchor="middle"
                    fill="#fbbf24"
                    fontSize="9"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    LIQ {fmtPrice(analysis!.liquidation.liquidationPrice)}
                  </text>
                  <text
                    x={Math.max(payoffSvg.padL + 34, Math.min(payoffSvg.W - payoffSvg.padR - 34, payoffSvg.strikeX))}
                    y={Math.abs(payoffSvg.strikeX - payoffSvg.liqX) < 64 ? payoffSvg.padT + 22 : payoffSvg.padT + 10}
                    textAnchor="middle"
                    fill="#22d3ee"
                    fontSize="9"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    K {fmtPrice(safeStrike)}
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
            </>
          )}

          {chartMode === "replay" && (
            <div className="mt-2">
              {loadingKlines && !replaySvg ? (
                <div className="flex h-[195px] items-center justify-center rounded border border-slate-800 bg-[#07090D] font-mono text-xs text-slate-400">
                  Loading real 72h {selectedAsset}-PERP 1h OHLCV candles from Binance Futures…
                </div>
              ) : klinesError && !replaySvg ? (
                <div className="flex h-[195px] items-center justify-center rounded border border-rose-500/30 bg-rose-500/5 font-mono text-xs text-rose-300">
                  Unable to fetch 72h candles: {klinesError}
                </div>
              ) : replaySvg && backtest ? (
                <>
                  <div className="flex flex-wrap items-center gap-3 font-mono text-[10px]">
                    <span className="flex items-center gap-1.5 text-cyan-300">
                      <span className="h-0.5 w-3 bg-cyan-300" /> 1h Close + High/Low Wicks
                    </span>
                    <span className="flex items-center gap-1.5 text-amber-400">
                      <span className="h-0.5 w-3 bg-amber-400" /> P_liq ({fmtPrice(backtest.liquidationPrice)})
                    </span>
                    <span className="flex items-center gap-1.5 text-emerald-400">
                      <span className="h-0.5 w-3 bg-emerald-400" /> Strike K ({fmtPrice(safeStrike)})
                    </span>
                    {backtest.unhedgedLiquidated && (
                      <span className="flex items-center gap-1.5 text-rose-400">
                        <span className="h-2 w-2 rounded-full bg-rose-500" /> Wick-Out Breach
                      </span>
                    )}
                  </div>

                  <div className="mt-2 overflow-x-auto">
                    <svg
                      viewBox={`0 0 ${replaySvg.W} ${replaySvg.H}`}
                      className="h-[195px] w-full min-w-[460px]"
                      role="img"
                      aria-label="Live 72 hour OHLCV candle wick-out replay"
                    >
                      {/* Entry horizontal */}
                      <line
                        x1={replaySvg.padL}
                        y1={replaySvg.entryY}
                        x2={replaySvg.W - replaySvg.padR}
                        y2={replaySvg.entryY}
                        stroke="#475569"
                        strokeWidth="1"
                        strokeDasharray="2 3"
                      />
                      {/* Strike K horizontal */}
                      {replaySvg.strikeY !== null && (
                        <line
                          x1={replaySvg.padL}
                          y1={replaySvg.strikeY}
                          x2={replaySvg.W - replaySvg.padR}
                          y2={replaySvg.strikeY}
                          stroke="#10b981"
                          strokeWidth="1"
                          strokeOpacity="0.65"
                          strokeDasharray="3 2"
                        />
                      )}
                      {/* Liquidation horizontal */}
                      <line
                        x1={replaySvg.padL}
                        y1={replaySvg.liqY}
                        x2={replaySvg.W - replaySvg.padR}
                        y2={replaySvg.liqY}
                        stroke="#f59e0b"
                        strokeWidth="1.3"
                        strokeDasharray="4 2"
                      />

                      {/* 72h Intraday High-Low Wicks */}
                      {replaySvg.candles.map((c, idx) => (
                        <line
                          key={idx}
                          x1={c.x}
                          y1={c.yHigh}
                          x2={c.x}
                          y2={c.yLow}
                          stroke={c.liq ? "#f43f5e" : c.bull ? "#10b981" : "#64748b"}
                          strokeWidth="2.2"
                          strokeOpacity={c.liq ? "0.75" : "0.6"}
                        />
                      ))}

                      {/* Close Price Trajectory */}
                      <path
                        d={replaySvg.closePath}
                        fill="none"
                        stroke="#22d3ee"
                        strokeWidth="1.6"
                      />

                      {/* Liquidation Impact Ring */}
                      {replaySvg.liqMarkX !== null && replaySvg.liqMarkY !== null && (
                        <g>
                          <circle
                            cx={replaySvg.liqMarkX}
                            cy={replaySvg.liqMarkY}
                            r="6.5"
                            fill="#f43f5e"
                            fillOpacity="0.25"
                            stroke="#f43f5e"
                            strokeWidth="1.6"
                          />
                          <circle
                            cx={replaySvg.liqMarkX}
                            cy={replaySvg.liqMarkY}
                            r="2.4"
                            fill="#fb7185"
                          />
                        </g>
                      )}

                      {/* Y-axis labels */}
                      <text
                        x={replaySvg.padL - 6}
                        y={replaySvg.padT + 8}
                        textAnchor="end"
                        fill="#94a3b8"
                        fontSize="9"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {fmtPrice(replaySvg.maxP)}
                      </text>
                      <text
                        x={replaySvg.padL - 6}
                        y={replaySvg.liqY + 3}
                        textAnchor="end"
                        fill="#fbbf24"
                        fontSize="9"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {fmtPrice(backtest.liquidationPrice)}
                      </text>
                      <text
                        x={replaySvg.padL - 6}
                        y={replaySvg.H - replaySvg.padB}
                        textAnchor="end"
                        fill="#94a3b8"
                        fontSize="9"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {fmtPrice(replaySvg.minP)}
                      </text>

                      {/* X-axis labels */}
                      <text
                        x={replaySvg.padL}
                        y={replaySvg.H - 8}
                        textAnchor="start"
                        fill="#64748b"
                        fontSize="9"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        -72h ({replaySvg.firstTime})
                      </text>
                      <text
                        x={replaySvg.W - replaySvg.padR}
                        y={replaySvg.H - 8}
                        textAnchor="end"
                        fill="#22d3ee"
                        fontSize="9"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        NOW ({replaySvg.lastTime}) · {fmtPrice(backtest.terminalClosePrice)}
                      </text>
                    </svg>
                  </div>
                </>
              ) : null}
            </div>
          )}

          {/* Compact 72h Backtest Telemetry Footer (visible in both modes for instant leverage feedback) */}
          {backtest && (
            <div className="mt-2.5 grid grid-cols-2 gap-2 border-t border-slate-800/80 pt-2.5 font-mono text-[10px] tabular-nums sm:grid-cols-4">
              <div className="rounded border border-slate-800/80 bg-[#07090D] px-2.5 py-1.5">
                <div className="text-[9px] text-slate-500">WORST 72H WICK</div>
                <div
                  className={`font-semibold ${
                    backtest.unhedgedLiquidated ? "text-rose-400" : "text-slate-200"
                  }`}
                >
                  {fmtPrice(backtest.worstWickPrice)} ({backtest.worstWickPct >= 0 ? "+" : ""}
                  {backtest.worstWickPct.toFixed(2)}%)
                </div>
              </div>
              <div className="rounded border border-slate-800/80 bg-[#07090D] px-2.5 py-1.5">
                <div className="text-[9px] text-slate-500">UNHEDGED 72H PNL</div>
                <div
                  className={`font-semibold ${
                    backtest.unhedgedFinalPnlUsd >= 0 ? "text-emerald-400" : "text-rose-400"
                  }`}
                >
                  {fmtUsd(backtest.unhedgedFinalPnlUsd, 0)}
                  {backtest.liquidationCandleIndex !== null
                    ? ` (Hr ${backtest.liquidationCandleIndex + 1})`
                    : ""}
                </div>
              </div>
              <div className="rounded border border-slate-800/80 bg-[#07090D] px-2.5 py-1.5">
                <div className="text-[9px] text-slate-500">HEDGED 72H PNL</div>
                <div
                  className={`font-semibold ${
                    backtest.hedgedFinalPnlUsd >= 0 ? "text-emerald-400" : "text-amber-300"
                  }`}
                >
                  {fmtUsd(backtest.hedgedFinalPnlUsd, 0)}{" "}
                  <span className="font-normal text-slate-500">
                    ({backtest.hedgePaidOut ? "ITM" : "OTM"})
                  </span>
                </div>
              </div>
              <div className="rounded border border-slate-800/80 bg-[#07090D] px-2.5 py-1.5">
                <div className="text-[9px] text-slate-500">DRAWDOWN SAVED</div>
                <div
                  className={`font-semibold ${
                    backtest.drawdownSavedUsd > 0 ? "text-emerald-400" : "text-slate-300"
                  }`}
                >
                  {backtest.drawdownSavedUsd > 0
                    ? `+${fmtUsd(backtest.drawdownSavedUsd, 0)}`
                    : fmtUsd(backtest.netHedgeBenefitUsd, 0)}{" "}
                  <span className="font-normal text-slate-500">
                    · Carry {fmtUsd(backtest.totalFundingCostUsd, 1)}
                  </span>
                </div>
              </div>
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
