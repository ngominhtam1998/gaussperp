import { RefreshCw } from "lucide-react";
import type { PerpMarketSnapshot, PythPriceReading, SupportedAsset } from "@gaussperp/core";
import { fmtBps, fmtPrice, fmtUsd } from "../lib/format";

interface PerpTickerProps {
  pythPrices: Partial<Record<SupportedAsset, PythPriceReading>>;
  perpFeeds: Partial<Record<SupportedAsset, PerpMarketSnapshot>>;
  selectedAsset: SupportedAsset;
  onSelectAsset: (asset: SupportedAsset) => void;
  loading: boolean;
  lastUpdated: number | null;
  onRefresh: () => void;
}

const ASSETS: SupportedAsset[] = ["SOL", "BTC", "ETH"];

function fmtApr(apr: number | null | undefined): string {
  if (apr === null || apr === undefined || !Number.isFinite(apr)) return "—";
  return `${apr >= 0 ? "+" : ""}${(apr * 100).toFixed(2)}%`;
}

export function PerpTicker({
  pythPrices,
  perpFeeds,
  selectedAsset,
  onSelectAsset,
  loading,
  lastUpdated,
  onRefresh,
}: PerpTickerProps) {
  const activePerp = perpFeeds[selectedAsset];
  const activePyth = pythPrices[selectedAsset];
  const activeJup = activePerp?.venues.jupiter;
  const activeHl = activePerp?.venues.hyperliquid;
  const activeBn = activePerp?.venues.binance;

  return (
    <div className="border-b border-slate-800/80 bg-[#0A0E14]">
      <div className="mx-auto flex max-w-[1640px] flex-wrap items-center justify-between gap-2 px-3 py-1.5 2xl:flex-nowrap">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          {ASSETS.map((asset) => {
            const pyth = pythPrices[asset];
            const perp = perpFeeds[asset];
            const jup = perp?.venues.jupiter;
            const mark = perp?.markPrice ?? pyth?.price ?? null;
            const oracle = pyth?.price ?? null;
            const basisBps =
              mark !== null && oracle !== null && oracle > 0
                ? ((mark - oracle) / oracle) * 10_000
                : null;
            const fundingApr = perp?.fundingRateApr ?? null;
            const active = selectedAsset === asset;

            return (
              <button
                key={asset}
                type="button"
                onClick={() => onSelectAsset(asset)}
                className={`flex shrink-0 items-center gap-2.5 rounded border px-2.5 py-1 text-left font-mono text-[11px] tabular-nums transition-colors ${
                  active
                    ? "border-cyan-500/50 bg-[#111926]"
                    : "border-slate-800/80 bg-[#0D1117] hover:border-slate-700"
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      pyth ? "bg-emerald-400" : "bg-amber-400"
                    }`}
                  />
                  <span className="font-bold text-slate-100">{asset}-PERP</span>
                </div>

                <div>
                  <div className="text-[9px] text-slate-500">PYTH DEVNET</div>
                  <div className="font-semibold text-cyan-300">
                    {oracle !== null ? fmtPrice(oracle) : "—"}
                  </div>
                </div>

                <div className="hidden sm:block">
                  <div className="text-[9px] text-emerald-400/80">JUP PERPS (SOL)</div>
                  <div className="font-semibold text-emerald-300">
                    {jup ? fmtPrice(jup.markPrice) : "—"}
                  </div>
                </div>

                <div className="hidden md:block">
                  <div className="text-[9px] text-slate-500">
                    {jup ? "JUP BORROW / UTIL" : "FUNDING APR"}
                  </div>
                  <div
                    className={
                      jup
                        ? "text-amber-300"
                        : fundingApr === null
                          ? "text-slate-400"
                          : fundingApr >= 0
                            ? "text-emerald-400"
                            : "text-rose-400"
                    }
                  >
                    {jup
                      ? `${(jup.fundingRateApr * 100).toFixed(1)}% · ${
                          jup.longUtilizationPct !== null && jup.longUtilizationPct !== undefined
                            ? `${jup.longUtilizationPct.toFixed(0)}%`
                            : "—"
                        }`
                      : fmtApr(fundingApr)}
                  </div>
                </div>

                <div className="hidden xl:block">
                  <div className="text-[9px] text-slate-500">BLENDED MARK</div>
                  <div className="text-slate-200">{mark !== null ? fmtPrice(mark) : "—"}</div>
                </div>

                {basisBps !== null && (
                  <div className="hidden 2xl:block">
                    <div className="text-[9px] text-slate-500">BASIS</div>
                    <div className="text-slate-300">{fmtBps(basisBps)}</div>
                  </div>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-2 whitespace-nowrap font-mono text-[10px] text-slate-400">
          <span>
            {pythPrices.SOL ? `SLOT ${pythPrices.SOL.postedSlot.toLocaleString()}` : "SYNCING PYTH…"}
          </span>
          <span className="text-slate-700">·</span>
          <span>
            {lastUpdated ? new Date(lastUpdated).toLocaleTimeString([], { hour12: false }) : "—"}
          </span>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="rounded border border-slate-800 bg-[#0D1117] p-1 text-slate-400 hover:text-cyan-300 disabled:opacity-50"
            title="Refresh Pyth Devnet, Jupiter Perps (Solana), Hyperliquid & Binance feeds"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Active Asset Multi-Venue Live Matrix Strip (Jupiter Perps Solana + Hyperliquid + Binance + Pyth) */}
      <div className="border-t border-slate-800/60 bg-[#080B10]">
        <div className="mx-auto flex max-w-[1640px] flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-1 font-mono text-[10px] tabular-nums">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
            <span className="font-bold text-slate-400">{selectedAsset} LIVE VENUES:</span>

            <span className="inline-flex items-center gap-1.5">
              <span className="rounded bg-emerald-500/15 px-1 py-0.5 text-[9px] font-bold text-emerald-300">
                JUPITER PERPS · SOLANA
              </span>
              <span className="font-semibold text-slate-200">
                {activeJup ? fmtPrice(activeJup.markPrice) : "—"}
              </span>
              {activeJup && (
                <>
                  <span className="text-slate-500">
                    Borrow L/S{" "}
                    <span className="text-amber-300">
                      {(activeJup.fundingRateApr * 100).toFixed(2)}%
                    </span>
                    /
                    <span className="text-cyan-300">
                      {activeJup.shortBorrowApr != null
                        ? `${(activeJup.shortBorrowApr * 100).toFixed(2)}%`
                        : "—"}
                    </span>
                  </span>
                  <span className="text-slate-500">
                    Util L/S{" "}
                    <span className="text-slate-300">
                      {activeJup.longUtilizationPct != null
                        ? `${activeJup.longUtilizationPct.toFixed(1)}%`
                        : "—"}
                      /
                      {activeJup.shortUtilizationPct != null
                        ? `${activeJup.shortUtilizationPct.toFixed(1)}%`
                        : "—"}
                    </span>
                  </span>
                  {activeJup.volume24hUsd != null && (
                    <span className="text-slate-500">
                      24h Vol <span className="text-slate-200">{fmtUsd(activeJup.volume24hUsd, 1)}</span>
                    </span>
                  )}
                </>
              )}
            </span>

            <span className="hidden text-slate-700 sm:inline">|</span>

            <span className="inline-flex items-center gap-1.5">
              <span className="rounded bg-cyan-500/15 px-1 py-0.5 text-[9px] font-bold text-cyan-300">
                HYPERLIQUID
              </span>
              <span className="text-slate-200">
                {activeHl ? fmtPrice(activeHl.markPrice) : "—"}
              </span>
              {activeHl && (
                <span className="text-slate-500">
                  APR{" "}
                  <span className={activeHl.fundingRateApr >= 0 ? "text-emerald-400" : "text-rose-400"}>
                    {fmtApr(activeHl.fundingRateApr)}
                  </span>
                  {activeHl.openInterestUsd != null && (
                    <>
                      {" "}· OI <span className="text-slate-300">{fmtUsd(activeHl.openInterestUsd, 1)}</span>
                    </>
                  )}
                </span>
              )}
            </span>

            <span className="hidden text-slate-700 md:inline">|</span>

            <span className="inline-flex items-center gap-1.5">
              <span className="rounded bg-amber-500/15 px-1 py-0.5 text-[9px] font-bold text-amber-300">
                BINANCE
              </span>
              <span className="text-slate-200">
                {activeBn ? fmtPrice(activeBn.markPrice) : "—"}
              </span>
              {activeBn && (
                <span className="text-slate-500">
                  APR{" "}
                  <span className={activeBn.fundingRateApr >= 0 ? "text-emerald-400" : "text-rose-400"}>
                    {fmtApr(activeBn.fundingRateApr)}
                  </span>
                </span>
              )}
            </span>
          </div>

          {activePyth && (
            <span className="hidden text-slate-500 xl:inline">
              PYTH ±{fmtPrice(activePyth.conf)} ({(activePyth.confRatio * 100).toFixed(3)}%)
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
