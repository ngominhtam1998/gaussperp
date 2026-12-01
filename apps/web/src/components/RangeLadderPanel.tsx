import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Layers,
  Plus,
  RefreshCw,
  Scale,
  Sliders,
} from "lucide-react";
import {
  type CoherenceLegInput,
  USDC_SCALE,
  minOutput,
  quoteSwap,
  solscanDevnetAccountUrl,
  solscanDevnetTxUrl,
  solveCoherencePlan,
  syntheticMarketState,
} from "@gaussperp/core";
import type { UseBurnerWalletReturn } from "../lib/useBurnerWallet";
import { sendAtomicSwapWithMemo } from "../lib/solanaClient";
import { extractErrorMessage, fmtPct, fmtPrice, fmtTimeLeft, fmtUsd, shortAddr } from "../lib/format";
import type { LiveGroupItem, TxReceipt } from "../lib/types";

interface RangeLadderPanelProps {
  wallet: UseBurnerWalletReturn;
  solSpot: number;
  groups: LiveGroupItem[];
  loadingGroups: boolean;
  onRefreshGroups: () => Promise<void>;
  onReceipt: (receipt: Omit<TxReceipt, "id" | "timestamp">) => void;
}

export function RangeLadderPanel({
  wallet,
  solSpot,
  groups,
  loadingGroups,
  onRefreshGroups,
  onReceipt,
}: RangeLadderPanelProps) {
  const [source, setSource] = useState<"live" | "sim">(groups.length > 0 ? "live" : "sim");
  const [selectedGroupPda, setSelectedGroupPda] = useState<string>("");
  const [solverMode, setSolverMode] = useState<"restore_unity" | "risk_free_arb">("restore_unity");
  const [maxBudgetUsdc, setMaxBudgetUsdc] = useState<number>(25);

  // Interactive 4-bucket simulator probabilities (start with realistic overpriced drift for immediate visual clarity)
  const [simPrices, setSimPrices] = useState<number[]>([0.22, 0.34, 0.31, 0.25]);
  const [simPoolTvl, setSimPoolTvl] = useState<number>(80);

  // Live execution state
  const [executing, setExecuting] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [deployProgress, setDeployProgress] = useState<string | null>(null);
  const [execError, setExecError] = useState<string | null>(null);
  const [rebalanceResult, setRebalanceResult] = useState<{
    sumBefore: number;
    sumAfter: number;
    sigs: string[];
  } | null>(null);

  const selectedGroup = useMemo(() => {
    if (groups.length === 0) return null;
    return groups.find((g) => g.pda === selectedGroupPda) ?? groups[0];
  }, [groups, selectedGroupPda]);

  const effectiveSource: "live" | "sim" =
    source === "live" && selectedGroup ? "live" : "sim";

  const k1 = Math.round(solSpot * 0.96);
  const k2 = Math.round(solSpot);
  const k3 = Math.round(solSpot * 1.04);
  const simLabels = [
    `SOL < $${k1}`,
    `SOL $${k1}–$${k2}`,
    `SOL $${k2}–$${k3}`,
    `SOL > $${k3}`,
  ];

  // Build CoherenceLegInput[] from either live Devnet group or interactive simulator
  const solverLegs = useMemo<CoherenceLegInput[]>(() => {
    if (effectiveSource === "live" && selectedGroup) {
      return selectedGroup.legs
        .filter((l) => l.state !== null)
        .map((l) => ({
          legIndex: l.legIndex,
          label: l.label,
          marketPda: l.pda,
          state: l.state!,
        }));
    }
    const lEffMicro = simPoolTvl * USDC_SCALE * Math.sqrt(2 * Math.PI);
    return simPrices.map((p, idx) => ({
      legIndex: idx,
      label: simLabels[idx],
      state: syntheticMarketState(p, lEffMicro, 86_400),
    }));
  }, [effectiveSource, selectedGroup, simPrices, simPoolTvl, k1, k2, k3]);

  const plan = useMemo(() => {
    if (solverLegs.length < 2) return null;
    try {
      return solveCoherencePlan(solverLegs, {
        mode: solverMode,
        minDrift: 0.005,
        maxTotalBudgetMicro: Math.floor(Math.max(1, maxBudgetUsdc) * USDC_SCALE),
      });
    } catch {
      return null;
    }
  }, [solverLegs, solverMode, maxBudgetUsdc]);

  const perturbSim = (idx: number, delta: number) => {
    setSimPrices((prev) =>
      prev.map((p, i) => (i === idx ? Math.min(0.92, Math.max(0.05, Number((p + delta).toFixed(3)))) : p)),
    );
  };

  const applySimRebalance = () => {
    if (!plan || !plan.actionable) return;
    setSimPrices((prev) =>
      prev.map((p, idx) => {
        const t = plan.trades.find((tr) => tr.legIndex === idx);
        return t ? Number(t.priceAfter.toFixed(4)) : p;
      }),
    );
  };

  const handleDeployLiveLadder = async () => {
    if (!wallet.client) return;
    setDeploying(true);
    setExecError(null);
    setDeployProgress("Initializing 4-bucket SOL-PERP GroupMarket on Devnet…");
    try {
      const name = `[GP] SOL 24h Range [PYTH:SOL]`;
      const res = await wallet.client.flows.createGroup(
        {
          name,
          legNames: simLabels,
          durationSecs: 24 * 3600,
          budgetPerLegUsdc: 15,
        },
        (label, step) => setDeployProgress(`Step ${step}: ${label}`),
      );
      onReceipt({
        action: "DEPLOY 4-BUCKET LADDER",
        summary: `${name} (${res.legMarketIds.length} legs, group #${res.groupId})`,
        signature: res.groupPda,
        kind: "account",
      });
      await Promise.all([wallet.refresh(), onRefreshGroups()]);
      setSelectedGroupPda(res.groupPda);
      setSource("live");
    } catch (err) {
      setExecError(extractErrorMessage(err));
    } finally {
      setDeploying(false);
      setDeployProgress(null);
    }
  };

  const handleExecuteLiveRebalance = async () => {
    if (!wallet.client || !wallet.provider || !wallet.publicKey || !selectedGroup || !plan?.actionable) {
      return;
    }
    setExecuting(true);
    setExecError(null);
    setRebalanceResult(null);

    try {
      const sigs: string[] = [];
      for (const trade of plan.trades) {
        const leg = selectedGroup.legs.find((l) => l.legIndex === trade.legIndex);
        if (!leg) continue;
        const freshAcct = await wallet.client.fetchMarket(leg.publicKey);
        if (!freshAcct) continue;
        const freshQuote = quoteSwap(freshAcct, trade.direction, trade.amountInMicro);
        const minOut = minOutput(freshQuote, 150);
        const memoText = `GAUSSPERP_COHERENCE|group=${selectedGroup.pda.slice(0, 12)}|leg=${trade.legIndex}|mode=${solverMode}|sumBefore=${plan.sumProbBefore.toFixed(4)}`;

        const sig = await sendAtomicSwapWithMemo({
          client: wallet.client,
          provider: wallet.provider,
          payer: wallet.publicKey,
          marketPda: leg.publicKey,
          creatorAuthority: freshAcct.authority,
          direction: trade.direction,
          amountInMicro: trade.amountInMicro,
          minOutputMicro: minOut,
          memoText,
        });
        sigs.push(sig);
        onReceipt({
          action: `ARB LEG ${trade.legIndex}`,
          summary: `${trade.direction} ${(trade.amountInMicro / USDC_SCALE).toFixed(2)} mUSDC on ${leg.label}`,
          signature: sig,
          memo: memoText,
        });
      }

      setRebalanceResult({
        sumBefore: plan.sumProbBefore,
        sumAfter: plan.sumProbAfter,
        sigs,
      });
      await Promise.all([wallet.refresh(), onRefreshGroups()]);
    } catch (err) {
      setExecError(extractErrorMessage(err));
    } finally {
      setExecuting(false);
    }
  };

  const sumP = plan?.sumProbBefore ?? solverLegs.reduce((a, l) => a + l.state.price, 0);
  const driftPct = Math.abs(sumP - 1) * 100;
  const gaugePosPct = Math.min(100, Math.max(0, ((sumP - 0.6) / 0.8) * 100));

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      {/* LEFT 4 COLS: Group Selector & Controls */}
      <section className="space-y-4 lg:col-span-4">
        <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-4">
          <div className="flex items-center justify-between border-b border-slate-800/80 pb-2.5">
            <div>
              <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-100">
                Multi-Outcome Coherence Lab
              </h2>
              <p className="text-[11px] text-slate-400">
                Solves PREDICT §7 drift: restores ΣP_i = 1.0000 via Newton-Raphson
              </p>
            </div>
            <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
              PILLAR 2
            </span>
          </div>

          {/* Live vs Interactive Simulator Switch */}
          <div className="mt-3 grid grid-cols-2 gap-1 rounded border border-slate-800 bg-[#07090D] p-1 font-mono text-xs">
            <button
              type="button"
              onClick={() => setSource("live")}
              className={`rounded py-1.5 transition-colors ${
                effectiveSource === "live"
                  ? "bg-cyan-500/20 font-semibold text-cyan-200"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Live Devnet ({groups.length})
            </button>
            <button
              type="button"
              onClick={() => setSource("sim")}
              className={`rounded py-1.5 transition-colors ${
                effectiveSource === "sim"
                  ? "bg-amber-500/20 font-semibold text-amber-200"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              4-Bucket Simulator
            </button>
          </div>

          {/* Solver Mode & Budget */}
          <div className="mt-3 space-y-3 border-t border-slate-800/70 pt-3">
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-400">
                Coherence Solver Mode
              </label>
              <div className="mt-1 grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() => setSolverMode("restore_unity")}
                  className={`rounded border px-2 py-1.5 font-mono text-[11px] ${
                    solverMode === "restore_unity"
                      ? "border-cyan-500/50 bg-cyan-500/15 text-cyan-200"
                      : "border-slate-800 bg-[#07090D] text-slate-400"
                  }`}
                >
                  Restore ΣP = 1.0
                </button>
                <button
                  type="button"
                  onClick={() => setSolverMode("risk_free_arb")}
                  className={`rounded border px-2 py-1.5 font-mono text-[11px] ${
                    solverMode === "risk_free_arb"
                      ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200"
                      : "border-slate-800 bg-[#07090D] text-slate-400"
                  }`}
                >
                  Risk-Free Arb
                </button>
              </div>
              <p className="mt-1 font-mono text-[10px] text-slate-500">
                {solverMode === "restore_unity"
                  ? "Lagrange uniform Gaussian score shift: solves ΣΦ(u_i + λ) = 1."
                  : "Executes only when guaranteed payout > basket cost net of 2% swap fee."}
              </p>
            </div>

            <div>
              <div className="flex justify-between font-mono text-[10px] uppercase text-slate-400">
                <span>Max Rebalance Budget</span>
                <span className="text-slate-200">{fmtUsd(maxBudgetUsdc, 0)} mUSDC</span>
              </div>
              <input
                type="range"
                min={5}
                max={200}
                step={5}
                value={maxBudgetUsdc}
                onChange={(e) => setMaxBudgetUsdc(Number(e.target.value))}
                className="mt-1 w-full"
              />
            </div>
          </div>
        </div>

        {/* Live Devnet Groups List + 1-Click Deploy */}
        <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-4">
          <div className="flex items-center justify-between">
            <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-100">
              Devnet GroupMarkets
            </h3>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleDeployLiveLadder}
                disabled={deploying || !wallet.client}
                className="flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-1 font-mono text-[10px] font-semibold text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-50"
              >
                <Plus className="h-3 w-3" />
                <span>Deploy 4-Bucket</span>
              </button>
              <button
                type="button"
                onClick={() => void onRefreshGroups()}
                disabled={loadingGroups}
                className="rounded border border-slate-800 bg-[#07090D] p-1 text-slate-400 hover:text-cyan-300"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingGroups ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          {deployProgress && (
            <div className="mt-2 rounded border border-cyan-500/30 bg-cyan-500/10 p-2 font-mono text-[10px] text-cyan-200">
              {deployProgress}
            </div>
          )}

          <div className="mt-3 max-h-[260px] space-y-1.5 overflow-y-auto pr-1">
            {groups.length === 0 ? (
              <div className="rounded border border-slate-800 bg-[#07090D] p-3 font-mono text-xs text-slate-400">
                {loadingGroups
                  ? "Batch-loading multi-outcome groups from Devnet…"
                  : "No live mUSDC groups found yet. Use the 4-Bucket Simulator or click Deploy 4-Bucket above!"}
              </div>
            ) : (
              groups.map((g) => {
                const gSum = g.legs.reduce((a, l) => a + (l.state?.price ?? 0), 0);
                const active = selectedGroup?.pda === g.pda && effectiveSource === "live";
                return (
                  <button
                    key={g.pda}
                    type="button"
                    onClick={() => {
                      setSelectedGroupPda(g.pda);
                      setSource("live");
                    }}
                    className={`w-full rounded border px-2.5 py-2 text-left transition-colors ${
                      active
                        ? "border-cyan-500/60 bg-cyan-500/10"
                        : "border-slate-800 bg-[#07090D] hover:border-slate-700"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                      <span className="truncate font-semibold text-slate-200">
                        {g.isGaussPerp && (
                          <span className="mr-1 rounded bg-emerald-500/20 px-1 py-0.5 text-[9px] text-emerald-300">
                            GP
                          </span>
                        )}
                        {g.name}
                      </span>
                      <span
                        className={`shrink-0 font-bold tabular-nums ${
                          Math.abs(gSum - 1) > 0.02 ? "text-rose-400" : "text-emerald-400"
                        }`}
                      >
                        Σ={gSum.toFixed(3)}
                      </span>
                    </div>
                    <div className="mt-1 flex justify-between font-mono text-[10px] text-slate-500">
                      <span>{g.legs.length} legs</span>
                      <span>
                        T-{fmtTimeLeft(g.account.endTs.toNumber() - Math.floor(Date.now() / 1000))}
                      </span>
                      <span>{shortAddr(g.pda)}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </section>

      {/* RIGHT 8 COLS: Drift Gauge + 4-Bucket Ladder Visualization + Arb Trade Vector */}
      <section className="space-y-4 lg:col-span-8">
        {/* Live Coherence Drift Gauge */}
        <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Scale className="h-4 w-4 text-cyan-400" />
              <div>
                <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-100">
                  {effectiveSource === "live" && selectedGroup
                    ? selectedGroup.name
                    : `Interactive SOL-PERP 4-Bucket Range Ladder (Spot ${fmtPrice(solSpot)})`}
                </h3>
                <p className="font-mono text-[10px] text-slate-400">
                  {effectiveSource === "live" && selectedGroup ? (
                    <a
                      href={solscanDevnetAccountUrl(selectedGroup.pda)}
                      target="_blank"
                      rel="noreferrer"
                      className="text-cyan-400 hover:underline"
                    >
                      Group PDA {selectedGroup.pda} ↗
                    </a>
                  ) : (
                    "Perturb any leg probability to stress-test Newton-Raphson coherence restoration"
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-4 font-mono tabular-nums">
              <div className="text-right">
                <div className="text-[10px] uppercase text-slate-500">
                  Current <span className="normal-case">ΣPᵢ</span>
                </div>
                <div
                  className={`text-xl font-bold ${
                    driftPct < 0.5
                      ? "text-emerald-400"
                      : driftPct > 3
                        ? "text-rose-400"
                        : "text-amber-400"
                  }`}
                >
                  {sumP.toFixed(4)}
                </div>
              </div>
              <div className="text-right">
                <div className="text-[10px] uppercase text-slate-500">
                  Post-Arb <span className="normal-case">ΣPᵢ</span>
                </div>
                <div className="text-xl font-bold text-cyan-300">
                  {plan ? plan.sumProbAfter.toFixed(4) : "—"}
                </div>
              </div>
            </div>
          </div>

          {/* Gauge Bar [0.60 .. 1.00 .. 1.40] */}
          <div className="mt-4">
            <div className="relative h-3 w-full overflow-hidden rounded-full border border-slate-800 bg-[#07090D]">
              {/* Coherent target center band around 1.00 */}
              <div
                className="absolute inset-y-0 bg-emerald-500/25"
                style={{ left: "47.5%", width: "5%" }}
              />
              {/* Unity line */}
              <div
                className="absolute inset-y-0 w-0.5 bg-emerald-400"
                style={{ left: "50%" }}
              />
              {/* Live marker */}
              <div
                className={`absolute top-0 h-full w-2 -translate-x-1/2 rounded-full transition-all ${
                  driftPct < 0.5
                    ? "bg-emerald-400"
                    : sumP > 1
                      ? "bg-rose-400"
                      : "bg-amber-400"
                }`}
                style={{ left: `${gaugePosPct}%` }}
              />
            </div>
            <div className="mt-1 flex justify-between font-mono text-[10px] text-slate-500">
              <span>0.60 (Underpriced YES)</span>
              <span className="text-emerald-400">1.0000 UNITY</span>
              <span>1.40 (Overpriced YES)</span>
            </div>
          </div>

          {/* Per-Leg Probability Bars (+ Simulator Shock Buttons) */}
          <div className="mt-4 space-y-2.5">
            {solverLegs.map((leg, i) => {
              const trade = plan?.trades.find((t) => t.legIndex === leg.legIndex);
              const pBefore = leg.state.price;
              const pAfter = trade ? trade.priceAfter : pBefore;

              return (
                <div
                  key={leg.marketPda ?? leg.legIndex}
                  className="rounded border border-slate-800/80 bg-[#07090D] p-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                        L{leg.legIndex}
                      </span>
                      <span className="font-semibold text-slate-200">{leg.label}</span>
                    </div>

                    <div className="flex items-center gap-3 tabular-nums">
                      <span className="text-slate-300">{fmtPct(pBefore, 2)}</span>
                      {trade && (
                        <>
                          <span className="text-slate-600">→</span>
                          <span className="font-semibold text-cyan-300">
                            {fmtPct(pAfter, 2)}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              trade.direction === "usdcToYes"
                                ? "bg-emerald-500/20 text-emerald-300"
                                : "bg-rose-500/20 text-rose-300"
                            }`}
                          >
                            {trade.direction === "usdcToYes" ? "BUY YES" : "BUY NO"}{" "}
                            ${(trade.amountInMicro / USDC_SCALE).toFixed(2)}
                          </span>
                        </>
                      )}

                      {effectiveSource === "sim" && (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => perturbSim(i, -0.08)}
                            className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/20"
                          >
                            -8%
                          </button>
                          <button
                            type="button"
                            onClick={() => perturbSim(i, 0.08)}
                            className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/20"
                          >
                            +8%
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Dual Before/After Horizontal Probability Bar */}
                  <div className="mt-2 h-2 w-full overflow-hidden rounded bg-slate-900">
                    <div
                      className="h-full rounded bg-gradient-to-r from-cyan-500/80 to-emerald-400/80 transition-all"
                      style={{ width: `${Math.min(100, pBefore * 100)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {effectiveSource === "sim" && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/70 pt-3 font-mono text-[11px]">
              <div className="flex items-center gap-2">
                <Sliders className="h-3.5 w-3.5 text-amber-400" />
                <span className="text-slate-400">Sim Presets:</span>
                <button
                  type="button"
                  onClick={() => setSimPrices([0.22, 0.34, 0.31, 0.25])}
                  className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-rose-300 hover:bg-rose-500/20"
                >
                  Overpriced (Σ=1.12)
                </button>
                <button
                  type="button"
                  onClick={() => setSimPrices([0.14, 0.24, 0.26, 0.18])}
                  className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-amber-300 hover:bg-amber-500/20"
                >
                  Underpriced Arb (Σ=0.82)
                </button>
                <button
                  type="button"
                  onClick={() => setSimPrices([0.25, 0.25, 0.25, 0.25])}
                  className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-emerald-300 hover:bg-emerald-500/20"
                >
                  Coherent (Σ=1.00)
                </button>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-slate-400">Pool TVL/leg:</span>
                <input
                  type="number"
                  min={20}
                  max={1000}
                  step={20}
                  value={simPoolTvl}
                  onChange={(e) => setSimPoolTvl(Number(e.target.value) || 80)}
                  className="w-20 rounded border border-slate-700 bg-[#07090D] px-2 py-0.5 text-xs text-slate-200"
                />
              </div>
            </div>
          )}
        </div>

        {/* Exact Newton-Raphson Coherence Execution Desk */}
        <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-cyan-400" />
              <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-100">
                Newton-Raphson Coherence Trade Vector
              </h3>
            </div>
            <span
              className={`rounded px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${
                plan?.actionable
                  ? "bg-emerald-500/20 text-emerald-300"
                  : "bg-slate-800 text-slate-400"
              }`}
            >
              {plan?.regime ?? "IDLE"}
            </span>
          </div>

          <p className="mt-2 font-mono text-xs text-slate-300">{plan?.reason ?? "—"}</p>

          {plan && (
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 font-mono text-xs tabular-nums">
              <div className="rounded border border-slate-800 bg-[#07090D] p-2.5">
                <div className="text-[10px] text-slate-500">TOTAL COST</div>
                <div className="mt-0.5 font-bold text-slate-100">
                  {fmtUsd(plan.totalCostMicro / USDC_SCALE, 2)}
                </div>
              </div>
              <div className="rounded border border-slate-800 bg-[#07090D] p-2.5">
                <div className="text-[10px] text-slate-500">GUARANTEED PAYOUT</div>
                <div className="mt-0.5 font-bold text-cyan-300">
                  {fmtUsd(plan.guaranteedPayoutMicro / USDC_SCALE, 2)}
                </div>
              </div>
              <div className="rounded border border-slate-800 bg-[#07090D] p-2.5">
                <div className="text-[10px] text-slate-500">LOCKED PROFIT</div>
                <div
                  className={`mt-0.5 font-bold ${
                    plan.guaranteedProfitMicro > 0 ? "text-emerald-400" : "text-slate-400"
                  }`}
                >
                  {fmtUsd(plan.guaranteedProfitMicro / USDC_SCALE, 2)}
                </div>
              </div>
              <div className="rounded border border-slate-800 bg-[#07090D] p-2.5">
                <div className="text-[10px] text-slate-500">GUARANTEED ROI</div>
                <div
                  className={`mt-0.5 font-bold ${
                    plan.guaranteedRoiBps > 0 ? "text-emerald-400" : "text-slate-400"
                  }`}
                >
                  {(plan.guaranteedRoiBps / 100).toFixed(2)}%
                </div>
              </div>
            </div>
          )}

          <div className="mt-3 flex flex-wrap gap-2">
            {effectiveSource === "live" ? (
              <button
                type="button"
                onClick={handleExecuteLiveRebalance}
                disabled={executing || !wallet.client || !plan?.actionable}
                className="flex flex-1 items-center justify-center gap-2 rounded border border-cyan-400/60 bg-cyan-500/20 py-2.5 font-mono text-xs font-bold uppercase tracking-wider text-cyan-100 hover:bg-cyan-500/30 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <span>
                  {executing
                    ? "Executing Coherence Swaps on Solana Devnet…"
                    : `Execute Coherence Rebalance on Devnet (${plan?.trades.length ?? 0} Atomic Legs)`}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={applySimRebalance}
                disabled={!plan?.actionable}
                className="flex flex-1 items-center justify-center gap-2 rounded border border-amber-400/50 bg-amber-500/15 py-2.5 font-mono text-xs font-bold uppercase tracking-wider text-amber-200 hover:bg-amber-500/25 disabled:opacity-40"
              >
                Simulate Newton-Raphson Execution (Restore ΣP → 1.0000)
              </button>
            )}
          </div>

          {execError && (
            <div className="mt-3 flex items-start gap-2 rounded border border-rose-500/40 bg-rose-500/10 p-2.5 font-mono text-xs text-rose-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{execError}</span>
            </div>
          )}

          {rebalanceResult && (
            <div className="mt-3 space-y-1.5 rounded border border-emerald-500/40 bg-emerald-500/10 p-3 font-mono text-xs text-emerald-200">
              <div className="flex items-center gap-2 font-semibold">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                <span>
                  On-chain Coherence Restored: ΣP {rebalanceResult.sumBefore.toFixed(4)} →{" "}
                  {rebalanceResult.sumAfter.toFixed(4)} ({rebalanceResult.sigs.length} TXs)
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {rebalanceResult.sigs.map((sig, i) => (
                  <a
                    key={sig}
                    href={solscanDevnetTxUrl(sig)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] hover:bg-emerald-500/25"
                  >
                    <span>Leg TX #{i + 1}</span>
                    <ExternalLink className="h-2.5 w-2.5" />
                  </a>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
