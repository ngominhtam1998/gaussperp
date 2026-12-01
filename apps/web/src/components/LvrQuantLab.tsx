import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Coins,
  ExternalLink,
  LineChart,
  RefreshCw,
} from "lucide-react";
import {
  USDC_SCALE,
  dynamicLpResidualSchedule,
  generateLvrComparisonCurve,
  pmAmmPoolValue,
  solscanDevnetTxUrl,
} from "@gaussperp/core";
import type { UseBurnerWalletReturn } from "../lib/useBurnerWallet";
import {
  type WalletMarketPosition,
  fetchWalletMarketPosition,
} from "../lib/solanaClient";
import { extractErrorMessage, fmtPct, fmtTimeLeft, fmtUsd, shortAddr } from "../lib/format";
import type { LiveMarketItem, TxReceipt } from "../lib/types";

interface LvrQuantLabProps {
  wallet: UseBurnerWalletReturn;
  markets: LiveMarketItem[];
  selectedMarketPda: string;
  onSelectMarketPda: (pda: string) => void;
  onRefreshMarkets: () => Promise<void>;
  onReceipt: (receipt: Omit<TxReceipt, "id" | "timestamp">) => void;
}

export function LvrQuantLab({
  wallet,
  markets,
  selectedMarketPda,
  onSelectMarketPda,
  onRefreshMarkets,
  onReceipt,
}: LvrQuantLabProps) {
  const selectedMarket = useMemo(
    () => markets.find((m) => m.pda === selectedMarketPda) ?? markets[0] ?? null,
    [markets, selectedMarketPda],
  );

  const [lpPos, setLpPos] = useState<WalletMarketPosition | null>(null);
  const [loadingPos, setLoadingPos] = useState(false);
  const [depositUsdc, setDepositUsdc] = useState<number>(10);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [lastLpTx, setLastLpTx] = useState<{ label: string; sig: string } | null>(null);

  const loadPosition = async () => {
    if (!wallet.publicKey || !selectedMarket) {
      setLpPos(null);
      return;
    }
    setLoadingPos(true);
    try {
      const pos = await fetchWalletMarketPosition(
        wallet.connection,
        wallet.readOnlyClient,
        selectedMarket.publicKey,
        wallet.publicKey,
      );
      setLpPos(pos);
    } finally {
      setLoadingPos(false);
    }
  };

  useEffect(() => {
    void loadPosition();
  }, [wallet.publicKey, selectedMarket?.pda]);

  // Live parameters from selected Devnet market (fallback to realistic 24h $1,000 pool)
  const remainingSecs = selectedMarket?.state.secondsLeft || 86_400;
  const totalDurationSecs = selectedMarket
    ? Math.max(
        selectedMarket.account.endTs.toNumber() - selectedMarket.account.startTs.toNumber(),
        remainingSecs,
      )
    : 86_400;
  const livePrice = selectedMarket?.state.price ?? 0.5;
  const livePoolValueAtHalf = selectedMarket
    ? Math.max(pmAmmPoolValue(0.5, selectedMarket.state.lEff) / USDC_SCALE, 10)
    : 1000;
  const elapsedFrac = Math.min(
    1,
    Math.max(0, (totalDurationSecs - remainingSecs) / Math.max(totalDurationSecs, 1)),
  );

  const lvrCurve = useMemo(
    () => generateLvrComparisonCurve(remainingSecs, livePoolValueAtHalf, 99, 0.01, 0.99),
    [remainingSecs, livePoolValueAtHalf],
  );
  const residualCurve = useMemo(
    () => dynamicLpResidualSchedule(livePoolValueAtHalf, totalDurationSecs, 24),
    [livePoolValueAtHalf, totalDurationSecs],
  );

  // Extreme-wing LVR blowup at P=0.01 vs pm-AMM's strictly 0.00% uniform LVR variance
  const wingPoint = lvrCurve[0];
  const midPoint = lvrCurve[Math.floor(lvrCurve.length / 2)];
  const lmsrWingRatio = wingPoint.lmsrLvrPctPerDay / Math.max(wingPoint.pmAmmLvrPctPerDay, 1e-9);
  const cpmmWingSwing = wingPoint.cpmmLvrPctPerDay / Math.max(midPoint.cpmmLvrPctPerDay, 1e-9);

  // ---- SVG 1: Pool Value V(P, t) ----
  const valueChart = useMemo(() => {
    const W = 440;
    const H = 175;
    const padL = 48;
    const padR = 14;
    const padT = 14;
    const padB = 26;
    const maxV = Math.max(...lvrCurve.map((d) => Math.max(d.pmAmmValue, d.cpmmValue, d.lmsrValue)), 1);
    const sx = (p: number) => padL + ((p - 0.01) / 0.98) * (W - padL - padR);
    const sy = (v: number) => padT + ((maxV - v) / maxV) * (H - padT - padB);
    const makePath = (fn: (d: (typeof lvrCurve)[number]) => number) =>
      lvrCurve.map((d, i) => `${i === 0 ? "M" : "L"}${sx(d.price).toFixed(1)},${sy(fn(d)).toFixed(1)}`).join(" ");
    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      maxV,
      pmPath: makePath((d) => d.pmAmmValue),
      cpmmPath: makePath((d) => d.cpmmValue),
      lmsrPath: makePath((d) => d.lmsrValue),
      liveX: sx(Math.min(0.99, Math.max(0.01, livePrice))),
    };
  }, [lvrCurve, livePrice]);

  // ---- SVG 2: Uniform LVR %/Day Proof (auto-scaled to wing blowup across P in [0.01, 0.99]) ----
  const lvrChart = useMemo(() => {
    const W = 440;
    const H = 175;
    const padL = 48;
    const padR = 14;
    const padT = 14;
    const padB = 26;
    const pmFlat = midPoint.pmAmmLvrPctPerDay;
    const maxObserved = Math.max(
      ...lvrCurve.map((d) => Math.max(d.pmAmmLvrPctPerDay, d.cpmmLvrPctPerDay, d.lmsrLvrPctPerDay)),
      pmFlat * 2.5,
    );
    const capY = maxObserved * 1.1;
    const sx = (p: number) => padL + ((p - 0.01) / 0.98) * (W - padL - padR);
    const sy = (v: number) => padT + ((capY - Math.min(v, capY)) / Math.max(capY, 1e-6)) * (H - padT - padB);
    const makePath = (fn: (d: (typeof lvrCurve)[number]) => number) =>
      lvrCurve.map((d, i) => `${i === 0 ? "M" : "L"}${sx(d.price).toFixed(1)},${sy(fn(d)).toFixed(1)}`).join(" ");
    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      pmFlat,
      pmY: sy(pmFlat),
      capY,
      pmPath: makePath((d) => d.pmAmmLvrPctPerDay),
      cpmmPath: makePath((d) => d.cpmmLvrPctPerDay),
      lmsrPath: makePath((d) => d.lmsrLvrPctPerDay),
      liveX: sx(Math.min(0.99, Math.max(0.01, livePrice))),
    };
  }, [lvrCurve, midPoint, livePrice]);

  // ---- SVG 3: Continuous dC_t Withdrawn LP Wealth Curve ----
  const wealthChart = useMemo(() => {
    const W = 880;
    const H = 165;
    const padL = 48;
    const padR = 20;
    const padT = 14;
    const padB = 26;
    const maxV = livePoolValueAtHalf;
    const sx = (f: number) => padL + f * (W - padL - padR);
    const sy = (v: number) => padT + ((maxV - v) / Math.max(maxV, 1e-6)) * (H - padT - padB);
    const makePath = (fn: (d: (typeof residualCurve)[number]) => number) =>
      residualCurve
        .map((d, i) => `${i === 0 ? "M" : "L"}${sx(d.elapsedFraction).toFixed(1)},${sy(fn(d)).toFixed(1)}`)
        .join(" ");
    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      maxV,
      dynamicTotalPath: makePath((d) => d.expectedDynamicTotalWealth),
      withdrawnPath: makePath((d) => d.expectedWithdrawnResiduals),
      staticPath: makePath((d) => d.expectedStaticPoolWealth),
      nowX: sx(elapsedFrac),
      halfY: sy(maxV * 0.5),
    };
  }, [residualCurve, livePoolValueAtHalf, elapsedFrac]);

  // Real Devnet LP Actions
  const runLpAction = async (label: string, fn: () => Promise<string>) => {
    setBusyAction(label);
    setActionErr(null);
    setLastLpTx(null);
    try {
      const sig = await fn();
      setLastLpTx({ label, sig });
      onReceipt({
        action: label.toUpperCase(),
        summary: `${label} on ${selectedMarket?.name.slice(0, 32) ?? "market"}`,
        signature: sig,
      });
      await Promise.all([wallet.refresh(), onRefreshMarkets(), loadPosition()]);
    } catch (err) {
      setActionErr(extractErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const lpShares = lpPos?.lpPosition?.shares.toNumber() ?? 0;

  return (
    <div className="space-y-4">
      {/* Header & Market Selector Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-800/90 bg-[#0D1117] p-4">
        <div className="flex items-center gap-2.5">
          <LineChart className="h-5 w-5 text-cyan-400" />
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-100">
                Dynamic pm-AMM Mathematical Proof & LP Yield Lab
              </h2>
              <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                PILLAR 4
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Live invariant <code className="text-cyan-300">(y−x)Φ((y−x)/L) + Lφ((y−x)/L) = y</code>{" "}
              computed from real Solana Devnet reserves
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedMarket?.pda ?? ""}
            onChange={(e) => onSelectMarketPda(e.target.value)}
            className="max-w-[340px] rounded border border-slate-700 bg-[#07090D] px-2.5 py-1.5 font-mono text-xs text-slate-200 focus:border-cyan-400 focus:outline-none"
          >
            {markets.length === 0 ? (
              <option value="">Reference 24h Pool ($1,000 V₀)</option>
            ) : (
              markets.map((m) => (
                <option key={m.pda} value={m.pda}>
                  {m.isGaussPerp ? "[GP] " : ""}
                  {m.name} ({fmtPct(m.state.price, 1)} · TVL {fmtUsd(m.poolValueUsdc, 0)})
                </option>
              ))
            )}
          </select>
          <div className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 font-mono text-[11px] font-semibold text-emerald-300">
            0% pm-AMM Variance · CPMM {cpmmWingSwing.toFixed(1)}× / LMSR {lmsrWingRatio.toFixed(1)}× Wing Spike @ P=1%
          </div>
        </div>
      </div>

      {/* Top Row: Two Side-by-Side Proof Charts */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Chart 1: Pool Value V(P, t) */}
        <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-mono text-xs font-bold uppercase text-slate-100">
                1. Pool Value V(P, t) vs CPMM & LMSR
              </h3>
              <p className="font-mono text-[10px] text-slate-400">
                Normalized to V(0.5) = {fmtUsd(livePoolValueAtHalf, 1)} · Live P = {fmtPct(livePrice, 1)}
              </p>
            </div>
            <div className="flex gap-2.5 font-mono text-[10px]">
              <span className="text-cyan-400">━ pm-AMM</span>
              <span className="text-rose-400">━ CPMM</span>
              <span className="text-amber-400">━ LMSR</span>
            </div>
          </div>
          <svg viewBox={`0 0 ${valueChart.W} ${valueChart.H}`} className="mt-2 h-[175px] w-full">
            <line
              x1={valueChart.liveX}
              y1={valueChart.padT}
              x2={valueChart.liveX}
              y2={valueChart.H - valueChart.padB}
              stroke="#10b981"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
            <path d={valueChart.cpmmPath} fill="none" stroke="#f43f5e" strokeWidth="1.6" strokeDasharray="4 2" />
            <path d={valueChart.lmsrPath} fill="none" stroke="#f59e0b" strokeWidth="1.6" />
            <path d={valueChart.pmPath} fill="none" stroke="#22d3ee" strokeWidth="2.4" />
            <text x={valueChart.padL - 5} y={valueChart.padT + 6} textAnchor="end" fill="#94a3b8" fontSize="9" fontFamily="JetBrains Mono">
              {fmtUsd(valueChart.maxV, 0)}
            </text>
            <text x={valueChart.padL - 5} y={valueChart.H - valueChart.padB} textAnchor="end" fill="#64748b" fontSize="9" fontFamily="JetBrains Mono">
              $0
            </text>
            <text x={valueChart.padL} y={valueChart.H - 7} fill="#64748b" fontSize="9" fontFamily="JetBrains Mono">
              P=0.01
            </text>
            <text x={valueChart.W / 2} y={valueChart.H - 7} textAnchor="middle" fill="#94a3b8" fontSize="9" fontFamily="JetBrains Mono">
              P=0.50
            </text>
            <text x={valueChart.W - valueChart.padR} y={valueChart.H - 7} textAnchor="end" fill="#64748b" fontSize="9" fontFamily="JetBrains Mono">
              P=0.99
            </text>
          </svg>
        </div>

        {/* Chart 2: Uniform LVR % / Day */}
        <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-mono text-xs font-bold uppercase text-slate-100">
                2. Uniform LVR %/Day Proof (Why pm-AMM Wins)
              </h3>
              <p className="font-mono text-[10px] text-slate-400">
                pm-AMM flat = {midPoint.pmAmmLvrPctPerDay.toFixed(2)}%/day across ALL P · T-{fmtTimeLeft(remainingSecs)}
              </p>
            </div>
            <div className="flex gap-2.5 font-mono text-[10px]">
              <span className="text-cyan-400">━ pm-AMM</span>
              <span className="text-rose-400">━ CPMM</span>
              <span className="text-amber-400">┄ LMSR</span>
            </div>
          </div>
          <svg viewBox={`0 0 ${lvrChart.W} ${lvrChart.H}`} className="mt-2 h-[175px] w-full">
            <line
              x1={lvrChart.liveX}
              y1={lvrChart.padT}
              x2={lvrChart.liveX}
              y2={lvrChart.H - lvrChart.padB}
              stroke="#10b981"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
            <path d={lvrChart.lmsrPath} fill="none" stroke="#f59e0b" strokeWidth="1.5" strokeDasharray="3 2" />
            <path d={lvrChart.cpmmPath} fill="none" stroke="#f43f5e" strokeWidth="1.9" />
            <path d={lvrChart.pmPath} fill="none" stroke="#22d3ee" strokeWidth="2.6" />
            <text x={lvrChart.padL - 5} y={lvrChart.padT + 8} textAnchor="end" fill="#f59e0b" fontSize="9" fontFamily="JetBrains Mono">
              {lvrChart.capY.toFixed(0)}%
            </text>
            <text x={lvrChart.padL - 5} y={lvrChart.pmY + 3} textAnchor="end" fill="#22d3ee" fontSize="9" fontFamily="JetBrains Mono">
              {lvrChart.pmFlat.toFixed(0)}%
            </text>
            <text x={lvrChart.padL - 5} y={lvrChart.H - lvrChart.padB} textAnchor="end" fill="#64748b" fontSize="9" fontFamily="JetBrains Mono">
              0%
            </text>
            <text x={lvrChart.padL} y={lvrChart.H - 7} fill="#64748b" fontSize="9" fontFamily="JetBrains Mono">
              P=0.01
            </text>
            <text x={lvrChart.W / 2} y={lvrChart.H - 7} textAnchor="middle" fill="#22d3ee" fontSize="9" fontFamily="JetBrains Mono">
              UNIFORM = 1/(2(T−t))
            </text>
            <text x={lvrChart.W - lvrChart.padR} y={lvrChart.H - 7} textAnchor="end" fill="#64748b" fontSize="9" fontFamily="JetBrains Mono">
              P=0.99
            </text>
          </svg>
        </div>
      </div>

      {/* Chart 3: Continuous dC_t LP Residual Wealth Preservation */}
      <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-mono text-xs font-bold uppercase text-slate-100">
              3. Continuous <span className="normal-case text-cyan-300">dCₜ</span> LP Residual Schedule (50% Expected Terminal Wealth vs 0% Static)
            </h3>
            <p className="font-mono text-[10px] text-slate-400">
              Dynamic decay L_eff(t) = L_0√(T−t) continuously streams withdrawn collateral back to
              LPs before expiry LVR bleeds the pool to zero
            </p>
          </div>
          <div className="flex flex-wrap gap-3 font-mono text-[10px]">
            <span className="text-emerald-400">━ Dynamic Total Wealth (→ 50%)</span>
            <span className="text-cyan-400">━ Cumulative dCₜ Withdrawn</span>
            <span className="text-rose-400">┄ Static AMM Wealth (→ 0%)</span>
          </div>
        </div>

        <svg viewBox={`0 0 ${wealthChart.W} ${wealthChart.H}`} className="mt-2 h-[155px] w-full">
          <line
            x1={wealthChart.padL}
            y1={wealthChart.halfY}
            x2={wealthChart.W - wealthChart.padR}
            y2={wealthChart.halfY}
            stroke="#10b981"
            strokeOpacity="0.3"
            strokeDasharray="3 3"
          />
          <line
            x1={wealthChart.nowX}
            y1={wealthChart.padT}
            x2={wealthChart.nowX}
            y2={wealthChart.H - wealthChart.padB}
            stroke="#fbbf24"
            strokeWidth="1.2"
            strokeDasharray="3 3"
          />
          <path d={wealthChart.staticPath} fill="none" stroke="#f43f5e" strokeWidth="1.8" strokeDasharray="5 3" />
          <path d={wealthChart.withdrawnPath} fill="none" stroke="#22d3ee" strokeWidth="1.8" />
          <path d={wealthChart.dynamicTotalPath} fill="none" stroke="#10b981" strokeWidth="2.5" />
          <text x={wealthChart.padL - 6} y={wealthChart.padT + 8} textAnchor="end" fill="#94a3b8" fontSize="9" fontFamily="JetBrains Mono">
            100%
          </text>
          <text x={wealthChart.padL - 6} y={wealthChart.halfY + 3} textAnchor="end" fill="#10b981" fontSize="9" fontFamily="JetBrains Mono">
            50%
          </text>
          <text x={wealthChart.padL - 6} y={wealthChart.H - wealthChart.padB} textAnchor="end" fill="#f43f5e" fontSize="9" fontFamily="JetBrains Mono">
            0%
          </text>
          <text
            x={
              elapsedFrac < 0.12
                ? wealthChart.nowX + 7
                : elapsedFrac > 0.88
                  ? wealthChart.nowX - 7
                  : wealthChart.nowX
            }
            y={wealthChart.padT + 14}
            textAnchor={elapsedFrac < 0.12 ? "start" : elapsedFrac > 0.88 ? "end" : "middle"}
            fill="#fbbf24"
            fontSize="9"
            fontFamily="JetBrains Mono"
          >
            NOW ({(elapsedFrac * 100).toFixed(0)}%)
          </text>
          <text x={wealthChart.padL} y={wealthChart.H - 7} fill="#64748b" fontSize="9" fontFamily="JetBrains Mono">
            t = 0 (Launch)
          </text>
          <text x={wealthChart.W - wealthChart.padR} y={wealthChart.H - 7} textAnchor="end" fill="#64748b" fontSize="9" fontFamily="JetBrains Mono">
            t = T (Expiry)
          </text>
        </svg>
      </div>

      {/* Live Devnet LP Operations Desk */}
      <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
          <div className="flex items-center gap-2">
            <Coins className="h-4 w-4 text-emerald-400" />
            <div>
              <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-100">
                Real Solana Devnet LP Operations Desk
              </h3>
              <p className="font-mono text-[10px] text-slate-400">
                Active Pool: {selectedMarket?.name ?? "None"} ({shortAddr(selectedMarket?.pda ?? "")})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadPosition()}
            disabled={loadingPos}
            className="flex items-center gap-1 rounded border border-slate-800 bg-[#07090D] px-2 py-1 font-mono text-[10px] text-slate-400 hover:text-cyan-300"
          >
            <RefreshCw className={`h-3 w-3 ${loadingPos ? "animate-spin" : ""}`} />
            <span>Refresh Position</span>
          </button>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Live LP Position Metrics */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:col-span-6 font-mono text-xs tabular-nums">
            <div className="rounded border border-slate-800 bg-[#07090D] p-2.5">
              <div className="text-[10px] text-slate-500">YOUR LP SHARES</div>
              <div className="mt-0.5 text-sm font-bold text-cyan-300">
                {(lpShares / USDC_SCALE).toFixed(4)}
              </div>
            </div>
            <div className="rounded border border-slate-800 bg-[#07090D] p-2.5">
              <div className="text-[10px] text-slate-500">DEPOSITED</div>
              <div className="mt-0.5 text-sm font-bold text-slate-100">
                {lpPos?.lpPosition
                  ? fmtUsd(lpPos.lpPosition.collateralDeposited.toNumber() / USDC_SCALE, 2)
                  : "$0.00"}
              </div>
            </div>
            <div className="rounded border border-slate-800 bg-[#07090D] p-2.5">
              <div className="text-[10px] text-slate-500">WALLET YES</div>
              <div className="mt-0.5 text-sm font-bold text-emerald-400">
                {(lpPos?.yesBalance ?? 0).toFixed(3)}
              </div>
            </div>
            <div className="rounded border border-slate-800 bg-[#07090D] p-2.5">
              <div className="text-[10px] text-slate-500">WALLET NO</div>
              <div className="mt-0.5 text-sm font-bold text-rose-400">
                {(lpPos?.noBalance ?? 0).toFixed(3)}
              </div>
            </div>
          </div>

          {/* 4 On-Chain LP Instruction Triggers */}
          <div className="flex flex-wrap items-center gap-2 lg:col-span-6">
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                min={1}
                step={5}
                value={depositUsdc}
                onChange={(e) => setDepositUsdc(Number(e.target.value) || 5)}
                className="w-20 rounded border border-slate-700 bg-[#07090D] px-2 py-2 font-mono text-xs text-slate-100"
              />
              <button
                type="button"
                disabled={busyAction !== null || !wallet.client || !selectedMarket}
                onClick={() =>
                  void runLpAction("Deposit Liquidity", () =>
                    wallet.client!.send.depositLiquidity(selectedMarket!.publicKey, depositUsdc),
                  )
                }
                className="rounded border border-emerald-500/50 bg-emerald-500/15 px-3 py-2 font-mono text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-45"
              >
                {busyAction === "Deposit Liquidity" ? "Depositing…" : "Deposit LP"}
              </button>
            </div>

            <button
              type="button"
              disabled={busyAction !== null || !wallet.client || !selectedMarket}
              onClick={() =>
                void runLpAction("Accrue Decay", () =>
                  wallet.client!.send.accrue(selectedMarket!.publicKey),
                )
              }
              className="rounded border border-cyan-500/40 bg-cyan-500/10 px-3 py-2 font-mono text-xs font-semibold text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-45"
            >
              {busyAction === "Accrue Decay" ? "Accruing…" : "Accrue"}
            </button>

            <button
              type="button"
              disabled={busyAction !== null || !wallet.client || !selectedMarket || lpShares <= 0}
              onClick={() =>
                void runLpAction("Claim dC_t Residuals", () =>
                  wallet.client!.send.claimLpResiduals(selectedMarket!.publicKey),
                )
              }
              className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 font-mono text-xs font-semibold text-amber-200 hover:bg-amber-500/20 disabled:opacity-45"
            >
              {busyAction === "Claim dC_t Residuals" ? "Claiming…" : "Claim dC_t"}
            </button>

            <button
              type="button"
              disabled={busyAction !== null || !wallet.client || !selectedMarket || lpShares <= 0}
              onClick={() =>
                void runLpAction("Withdraw Liquidity", () =>
                  wallet.client!.send.withdrawLiquidity(selectedMarket!.publicKey, lpShares),
                )
              }
              className="rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 font-mono text-xs font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-45"
            >
              {busyAction === "Withdraw Liquidity" ? "Withdrawing…" : "Withdraw LP"}
            </button>
          </div>
        </div>

        {actionErr && (
          <div className="mt-3 flex items-start gap-2 rounded border border-rose-500/40 bg-rose-500/10 p-2.5 font-mono text-xs text-rose-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{actionErr}</span>
          </div>
        )}

        {lastLpTx && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded border border-emerald-500/40 bg-emerald-500/10 p-2.5 font-mono text-xs text-emerald-200">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              <span>{lastLpTx.label} confirmed on Solana Devnet.</span>
            </div>
            <a
              href={solscanDevnetTxUrl(lastLpTx.sig)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded border border-emerald-400/40 bg-emerald-500/20 px-2 py-0.5 text-[11px] hover:bg-emerald-500/30"
            >
              <span>Solscan TX</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
