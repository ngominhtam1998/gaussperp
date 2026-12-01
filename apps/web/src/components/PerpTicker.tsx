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

export function PerpTicker({
  pythPrices,
  perpFeeds,
  selectedAsset,
  onSelectAsset,
  loading,
  lastUpdated,
  onRefresh,
}: PerpTickerProps) {
  return (
    <div className="border-b border-slate-800/80 bg-[#0A0E14]">
      <div className="mx-auto flex max-w-[1640px] flex-wrap items-center justify-between gap-2 px-3 py-1.5 2xl:flex-nowrap">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          {ASSETS.map((asset) => {
            const pyth = pythPrices[asset];
            const perp = perpFeeds[asset];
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
                  <div className="text-[10px] text-slate-500">PYTH DEVNET</div>
                  <div className="font-semibold text-cyan-300">
                    {oracle !== null ? fmtPrice(oracle) : "—"}
                  </div>
                </div>

                <div className="hidden sm:block">
                  <div className="text-[10px] text-slate-500">
                    {perp?.source === "hyperliquid+binance"
                      ? "HL+BN MARK"
                      : perp?.source
                        ? perp.source.toUpperCase()
                        : "PERP MARK"}
                  </div>
                  <div className="font-semibold text-slate-200">
                    {mark !== null ? fmtPrice(mark) : "—"}
                  </div>
                </div>

                <div className="hidden md:block">
                  <div className="text-[10px] text-slate-500">FUNDING APR</div>
                  <div
                    className={
                      fundingApr === null
                        ? "text-slate-400"
                        : fundingApr >= 0
                          ? "text-emerald-400"
                          : "text-rose-400"
                    }
                  >
                    {fundingApr !== null
                      ? `${fundingApr >= 0 ? "+" : ""}${(fundingApr * 100).toFixed(2)}%`
                      : "—"}
                  </div>
                </div>

                <div className="hidden lg:block">
                  <div className="text-[10px] text-slate-500">HL OPEN INT</div>
                  <div className="text-slate-300">
                    {perp?.openInterestUsd ? fmtUsd(perp.openInterestUsd, 1) : "—"}
                  </div>
                </div>

                {basisBps !== null && (
                  <div className="hidden 2xl:block">
                    <div className="text-[10px] text-slate-500">BASIS</div>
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
            title="Refresh Pyth Devnet & Hyperliquid/Binance feeds"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>
    </div>
  );
}
