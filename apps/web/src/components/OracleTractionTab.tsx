import { useMemo, useState } from "react";
import {
  Activity,
  CheckCircle2,
  ExternalLink,
  FileCode2,
  Radio,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import {
  PM_AMM_PROGRAM_ID_STR,
  PYTH_DEVNET_FEEDS,
  PYTH_MAX_CONF_RATIO,
  PYTH_RECEIVER_PROGRAM_ID_STR,
  type PythPriceReading,
  type SupportedAsset,
  formatPythResolveMemo,
  solscanDevnetAccountUrl,
  solscanDevnetTxUrl,
  validatePythForResolution,
} from "@gaussperp/core";
import { fmtPct, fmtPrice, fmtTimeLeft, fmtUsd, shortAddr } from "../lib/format";
import type {
  LiveBetVaultItem,
  LiveGroupItem,
  LiveMarketItem,
  LiveVaultItem,
  TxReceipt,
} from "../lib/types";

interface OracleTractionTabProps {
  pythPrices: Partial<Record<SupportedAsset, PythPriceReading>>;
  totalProgramMarkets: number;
  mUsdcTotalCount: number;
  activeMarkets: LiveMarketItem[];
  gaussPerpMarkets: LiveMarketItem[];
  groups: LiveGroupItem[];
  vaults: LiveVaultItem[];
  betVaults: LiveBetVaultItem[];
  receipts: TxReceipt[];
  loading: boolean;
  onRefreshAll: () => Promise<void>;
}

const VERIFIED_PROTOCOL_PROOFS: Array<{
  action: string;
  summary: string;
  signature: string;
  kind?: "tx" | "account";
}> = [
  {
    action: "1 · BINARY HEDGE SWAP",
    summary: "Atomic [CU 1.4M + Dual ATAs + SPL Memo + pm-AMM Swap] on [GP] SOL > $75 48h",
    signature: "4GaANE3NobzuskSo4HMoHkMdAVnHsW5UySadoXCQqLT535DUapvpWQeLhabBXpVnwyKYWBmfmC2dNoJevmbnSoqr",
  },
  {
    action: "2 · PYTH RESOLVE (ATOMIC)",
    summary: "Pyth Devnet SOL=$73.0038 PriceUpdateV2 + SPL Memo + resolveMarket (YES)",
    signature: "5hqYxe8RPrHiJ6M4iDcpKJPFGEBH4maFsF68K2Gxhxo4AQkfooWCrjWeCe5gKWtLiJVHCZ388tTYCKvV7QmHrgaq",
  },
  {
    action: "2B · 1:1 WINNINGS CLAIM",
    summary: "Burned 11.393950 YES → claimed 11.393950 mUSDC (exact 1.000000 parity)",
    signature: "2XJGKb6d8EeotYF8nfRS2d2fDUq2Wte9366t8P4UjJmdJ1modbv8KGSuosVGsoTt2SPPRxKm1VhH6YQP6o6wewmn",
  },
  {
    action: "3 · 4-LEG COHERENCE ARB",
    summary: "Newton-Raphson GroupMarket rebalance sum(P_i) 1.1967 → 1.0000 on G1fcTecC…YL9n",
    signature: "5Vi1M5oeTbX4Rk2UTJe86LHbcj5fjRtpGSpVoEG834ABMCFFfkFi36LPzSvYBTq2hYQEQ4miv9VjY4JPM87BkhCN",
  },
  {
    action: "4 · COMMITMENT VAULT LAUNCH",
    summary: "launchVaultMarket + claimCommitter + post-launch swap ([GP] E2E SOL > $74 Vault)",
    signature: "4DhC8L348hYFtoNPcbispsUJZtpYc4TnjF1EkqmJrQNSfLuemBthAwRWqa4xRf4o6modkmW7mfH1KTR7nRYMdKWt",
  },
  {
    action: "4B · VAULT COMMITTER CLAIM",
    summary: "claimCommitter minted LP position shares from launched Commitment Vault",
    signature: "3vvVCurGnEuZCRqP3nWWKCdPA7tcenJqpuWbJVHgkjfESyse5q9yeT56TYHMEzUAMiWBqcMVZFooHbkDpomYgmwR",
  },
  {
    action: "5 · 1V1 DUEL BET VAULT LAUNCH",
    summary: "2-wallet 1v1 SOL Duel (8v8 mUSDC, 50% LP) → launchBetVault live AMM tail",
    signature: "oKiaCr9rfhs48hXx1KRdfBv3zY4Hj7bpxWkGC7auzD8k5vJ1VRRgt33qkbET2ipSuAGoPvd9hDZxMyuRXSNtQG3",
  },
  {
    action: "6 · LP dC_t RESIDUAL CLAIM",
    summary: "Dynamic L_eff(t) decay accrue() + claimLpResiduals (+2.2581 YES, +1.1918 NO)",
    signature: "62kJWnqga59uksyHMvn3jCL6ZF8MW9gBj9abuhxBvPFz6fpPEPX4NXLWNWMFoniNiH3CkE39jcXiqYq2HHr6Aunp",
  },
];

export function OracleTractionTab({
  pythPrices,
  totalProgramMarkets,
  mUsdcTotalCount,
  activeMarkets,
  gaussPerpMarkets,
  groups,
  vaults,
  betVaults,
  receipts,
  loading,
  onRefreshAll,
}: OracleTractionTabProps) {
  const [inspectAsset, setInspectAsset] = useState<SupportedAsset>("SOL");
  const [testStrike, setTestStrike] = useState<number>(70);
  const [onlyGp, setOnlyGp] = useState<boolean>(false);

  const reading = pythPrices[inspectAsset] ?? null;
  const feedCfg = PYTH_DEVNET_FEEDS[inspectAsset];

  const guardCheck = useMemo(() => {
    if (!reading) return null;
    const nowTs = Math.floor(Date.now() / 1000);
    // Simulate checking an expired market (endTs = nowTs - 60) to display live oracle guard status
    return validatePythForResolution(reading, nowTs - 60, {
      nowTs,
      maxConfRatio: PYTH_MAX_CONF_RATIO,
      maxStalenessSecs: 600,
    });
  }, [reading]);

  const sampleMemo = useMemo(() => {
    if (!reading) return "Waiting for live Solana Devnet Pyth account read…";
    const outcome = reading.price > testStrike ? "YES" : "NO";
    const matchedMarket =
      gaussPerpMarkets.find((m) => m.assetGuess === inspectAsset) ??
      activeMarkets.find((m) => m.assetGuess === inspectAsset) ??
      gaussPerpMarkets[0] ??
      activeMarkets[0];
    return formatPythResolveMemo({
      marketPda: matchedMarket?.pda ?? PM_AMM_PROGRAM_ID_STR,
      reading,
      strikePrice: testStrike,
      outcome,
    });
  }, [reading, testStrike, inspectAsset, gaussPerpMarkets, activeMarkets]);

  const totalActiveTvl = useMemo(
    () => activeMarkets.reduce((sum, m) => sum + m.poolValueUsdc, 0),
    [activeMarkets],
  );

  const filteredDirectory = useMemo(
    () => (onlyGp ? gaussPerpMarkets : activeMarkets).slice(0, 30),
    [onlyGp, gaussPerpMarkets, activeMarkets],
  );

  return (
    <div className="space-y-4">
      {/* TOP HALF: Live Binary Pyth Devnet PriceUpdateV2 Inspector */}
      <section className="rounded-md border border-slate-800/90 bg-[#0D1117] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-3">
          <div className="flex items-center gap-2.5">
            <Radio className="h-4 w-4 text-cyan-400" />
            <div>
              <div className="flex items-center gap-2">
                <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-100">
                  Live Pyth Devnet Binary Verifier (134-Byte PriceUpdateV2)
                </h2>
                <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                  PILLAR 3
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                Zero-API-key direct RPC binary unpacker + atomic SPL Memo proof builder for
                verifiable market resolution
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {(["SOL", "BTC", "ETH"] as SupportedAsset[]).map((a) => (
              <button
                key={a}
                type="button"
                onClick={() => {
                  setInspectAsset(a);
                  const px = pythPrices[a]?.price;
                  if (px) setTestStrike(px >= 1000 ? Math.round(px / 100) * 100 : Math.round(px));
                }}
                className={`rounded border px-2.5 py-1 font-mono text-xs font-semibold ${
                  inspectAsset === a
                    ? "border-cyan-500/60 bg-cyan-500/15 text-cyan-200"
                    : "border-slate-800 bg-[#07090D] text-slate-400 hover:text-slate-200"
                }`}
              >
                {a}/USD
              </button>
            ))}
            <button
              type="button"
              onClick={() => void onRefreshAll()}
              disabled={loading}
              className="rounded border border-slate-800 bg-[#07090D] p-1.5 text-slate-400 hover:text-cyan-300"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Decoded Binary Fields */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:col-span-7 font-mono text-xs tabular-nums">
            <div className="rounded border border-slate-800 bg-[#07090D] p-2.5">
              <div className="text-[10px] text-slate-500">DECODED PRICE</div>
              <div className="mt-0.5 text-base font-bold text-cyan-300">
                {reading ? fmtPrice(reading.price) : "Loading…"}
              </div>
              <div className="text-[10px] text-slate-500">
                ± {reading ? fmtPrice(reading.conf) : "—"} (exp {reading?.exponent ?? "—"})
              </div>
            </div>

            <div className="rounded border border-slate-800 bg-[#07090D] p-2.5">
              <div className="text-[10px] text-slate-500">CONF RATIO GUARD</div>
              <div
                className={`mt-0.5 text-base font-bold ${
                  reading && reading.confRatio <= PYTH_MAX_CONF_RATIO
                    ? "text-emerald-400"
                    : "text-rose-400"
                }`}
              >
                {reading ? `${(reading.confRatio * 100).toFixed(4)}%` : "—"}
              </div>
              <div className="text-[10px] text-slate-500">Max allowed: 1.5000%</div>
            </div>

            <div className="rounded border border-slate-800 bg-[#07090D] p-2.5">
              <div className="text-[10px] text-slate-500">POSTED SLOT / AGE</div>
              <div className="mt-0.5 text-base font-bold text-slate-100">
                {reading ? reading.postedSlot.toLocaleString() : "—"}
              </div>
              <div className="text-[10px] text-emerald-400">
                {guardCheck ? `${Math.max(0, guardCheck.ageSecs)}s old · ${reading?.verificationLevel.toUpperCase()}` : "—"}
              </div>
            </div>

            <div className="col-span-2 sm:col-span-3 rounded border border-slate-800 bg-[#07090D] p-2.5 text-[11px] space-y-1">
              <div className="flex flex-wrap justify-between gap-1">
                <span className="text-slate-500">Account PDA:</span>
                <a
                  href={solscanDevnetAccountUrl(feedCfg.account)}
                  target="_blank"
                  rel="noreferrer"
                  className="text-cyan-300 hover:underline"
                >
                  {feedCfg.account} ↗
                </a>
              </div>
              <div className="flex flex-wrap justify-between gap-1">
                <span className="text-slate-500">Program Owner:</span>
                <span className="text-emerald-400">{PYTH_RECEIVER_PROGRAM_ID_STR}</span>
              </div>
              <div className="flex flex-wrap justify-between gap-1">
                <span className="text-slate-500">Discriminator / Feed ID:</span>
                <span className="truncate text-slate-300">
                  0x22f123639d7ef4cd · {feedCfg.feedIdHex.slice(0, 24)}…
                </span>
              </div>
            </div>
          </div>

          {/* Atomic SPL Memo Proof Preview */}
          <div className="flex flex-col justify-between rounded border border-slate-800 bg-[#07090D] p-3 font-mono text-xs lg:col-span-5">
            <div>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase text-cyan-300">
                  <FileCode2 className="h-3.5 w-3.5" />
                  Atomic SPL Memo Proof Payload
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] text-slate-400">Strike $</span>
                  <input
                    type="number"
                    value={testStrike}
                    onChange={(e) => setTestStrike(Number(e.target.value) || 0)}
                    className="w-20 rounded border border-slate-700 bg-[#0D1117] px-1.5 py-0.5 text-xs text-slate-100"
                  />
                </div>
              </div>
              <div className="mt-2 break-all rounded border border-slate-800/90 bg-[#0A0E14] p-2.5 text-[11px] leading-relaxed text-emerald-300">
                {sampleMemo}
              </div>
            </div>

            <div className="mt-2.5 flex items-center justify-between border-t border-slate-800 pt-2 text-[11px]">
              <span className="flex items-center gap-1.5 text-slate-300">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                Safety Guard:{" "}
                <strong className={guardCheck?.ok ? "text-emerald-400" : "text-amber-400"}>
                  {guardCheck?.ok ? "PASS — READY TO RESOLVE" : guardCheck?.reasons[0] ?? "WAITING"}
                </strong>
              </span>
              {reading && (
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                    reading.price > testStrike
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "bg-rose-500/20 text-rose-300"
                  }`}
                >
                  SETTLES {reading.price > testStrike ? "YES" : "NO"}
                </span>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* BOTTOM HALF: On-Chain Devnet Traction Telemetry & Session Receipts */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* KPI Cards */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5 lg:col-span-12 font-mono tabular-nums">
          <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-3">
            <div className="text-[10px] uppercase text-slate-400">Program Markets</div>
            <div className="mt-1 text-xl font-bold text-slate-100">
              {totalProgramMarkets.toLocaleString()}
            </div>
            <div className="text-[10px] text-slate-500">{mUsdcTotalCount} mUSDC pools</div>
          </div>
          <div className="rounded-md border border-emerald-500/30 bg-[#0D1415] p-3">
            <div className="text-[10px] uppercase text-emerald-300/80">[GP] GaussPerp Pools</div>
            <div className="mt-1 text-xl font-bold text-emerald-400">
              {gaussPerpMarkets.length}
            </div>
            <div className="text-[10px] text-slate-500">Live on GV1FMG…N16y</div>
          </div>
          <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-3">
            <div className="text-[10px] uppercase text-slate-400">Active Range Groups</div>
            <div className="mt-1 text-xl font-bold text-cyan-300">{groups.length}</div>
            <div className="text-[10px] text-slate-500">Multi-outcome ladders</div>
          </div>
          <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-3">
            <div className="text-[10px] uppercase text-slate-400">Vaults & 1v1 Duels</div>
            <div className="mt-1 text-xl font-bold text-amber-300">
              {vaults.length + betVaults.length}
            </div>
            <div className="text-[10px] text-slate-500">
              {vaults.length} Vaults · {betVaults.length} Duels
            </div>
          </div>
          <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-3">
            <div className="text-[10px] uppercase text-slate-400">Sampled Pool TVL</div>
            <div className="mt-1 text-xl font-bold text-slate-100">
              {fmtUsd(totalActiveTvl, 0)}
            </div>
            <div className="text-[10px] text-slate-500">
              {receipts.length} session TXs signed
            </div>
          </div>
        </div>

        {/* Live Devnet mUSDC Directory Table */}
        <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-4 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-emerald-400" />
              <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-100">
                Live Devnet On-Chain Market Directory
              </h3>
            </div>
            <div className="flex items-center gap-2 font-mono text-[10px]">
              <button
                type="button"
                onClick={() => setOnlyGp(!onlyGp)}
                className={`rounded border px-2 py-0.5 ${
                  onlyGp
                    ? "border-emerald-500/50 bg-emerald-500/20 text-emerald-200"
                    : "border-slate-700 bg-[#07090D] text-slate-400"
                }`}
              >
                {onlyGp ? "Showing [GP] Only" : "All Active mUSDC"}
              </button>
              <a
                href={solscanDevnetAccountUrl(PM_AMM_PROGRAM_ID_STR)}
                target="_blank"
                rel="noreferrer"
                className="text-cyan-400 hover:underline"
              >
                Program Solscan ↗
              </a>
            </div>
          </div>

          <div className="mt-2 max-h-[320px] overflow-auto">
            <table className="w-full text-left font-mono text-[11px] tabular-nums">
              <thead className="sticky top-0 bg-[#0D1117] text-[10px] uppercase text-slate-500">
                <tr className="border-b border-slate-800">
                  <th className="py-1.5 pr-2">Market</th>
                  <th className="py-1.5 px-2 text-right">YES P</th>
                  <th className="py-1.5 px-2 text-right">Pool TVL</th>
                  <th className="py-1.5 px-2 text-right">Expiry</th>
                  <th className="py-1.5 pl-2 text-right">Account</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {filteredDirectory.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-slate-500">
                      No markets match current filter.
                    </td>
                  </tr>
                ) : (
                  filteredDirectory.map((m) => (
                    <tr key={m.pda} className="hover:bg-slate-800/30">
                      <td className="max-w-[240px] truncate py-2 pr-2 text-slate-200">
                        {m.isGaussPerp && (
                          <span className="mr-1 rounded bg-emerald-500/20 px-1 py-0.5 text-[9px] text-emerald-300">
                            GP
                          </span>
                        )}
                        {m.name}
                      </td>
                      <td className="px-2 py-2 text-right font-semibold text-cyan-300">
                        {fmtPct(m.state.price, 1)}
                      </td>
                      <td className="px-2 py-2 text-right text-slate-300">
                        {fmtUsd(m.poolValueUsdc, 1)}
                      </td>
                      <td className="px-2 py-2 text-right text-slate-400">
                        {fmtTimeLeft(m.state.secondsLeft)}
                      </td>
                      <td className="py-2 pl-2 text-right">
                        <a
                          href={solscanDevnetAccountUrl(m.pda)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-0.5 text-cyan-400 hover:underline"
                        >
                          <span>{shortAddr(m.pda)}</span>
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Live Session & Protocol Verified TX Audit Log */}
        <div className="rounded-md border border-slate-800/90 bg-[#0D1117] p-4 lg:col-span-5">
          <div className="flex items-center justify-between border-b border-slate-800/80 pb-2.5">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-100">
                Verified Devnet Solscan Proof Ledger
              </h3>
            </div>
            <span className="font-mono text-[10px] text-emerald-300">
              {receipts.length} session · {VERIFIED_PROTOCOL_PROOFS.length} protocol proofs
            </span>
          </div>

          <div className="mt-2.5 max-h-[320px] space-y-2 overflow-y-auto pr-1">
            {receipts.map((r) => (
              <div
                key={r.id}
                className="rounded border border-emerald-500/30 bg-[#07090D] p-2.5 font-mono text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                    SESSION · {r.action}
                  </span>
                  <span className="text-[10px] text-slate-500">
                    {new Date(r.timestamp).toLocaleTimeString([], { hour12: false })}
                  </span>
                </div>
                <div className="mt-1 text-slate-200">{r.summary}</div>
                {r.memo && (
                  <div className="mt-1 break-all text-[10px] text-cyan-300/80">
                    MEMO: {r.memo}
                  </div>
                )}
                <div className="mt-1.5 flex items-center justify-between text-[10px]">
                  <span className="text-slate-500">{shortAddr(r.signature, 8, 8)}</span>
                  <a
                    href={
                      r.kind === "account"
                        ? solscanDevnetAccountUrl(r.signature)
                        : solscanDevnetTxUrl(r.signature)
                    }
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-cyan-400 hover:underline"
                  >
                    <span>{r.kind === "account" ? "View Account" : "View on Solscan"}</span>
                    <ExternalLink className="h-2.5 w-2.5" />
                  </a>
                </div>
              </div>
            ))}
            {VERIFIED_PROTOCOL_PROOFS.map((p) => (
              <div
                key={p.signature}
                className="rounded border border-slate-800 bg-[#07090D] p-2.5 font-mono text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-bold text-cyan-300">
                    {p.action}
                  </span>
                  <span className="text-[10px] text-slate-500">DEVNET VERIFIED</span>
                </div>
                <div className="mt-1 text-slate-200">{p.summary}</div>
                <div className="mt-1.5 flex items-center justify-between text-[10px]">
                  <span className="text-slate-500">{shortAddr(p.signature, 8, 8)}</span>
                  <a
                    href={
                      p.kind === "account"
                        ? solscanDevnetAccountUrl(p.signature)
                        : solscanDevnetTxUrl(p.signature)
                    }
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-cyan-400 hover:underline"
                  >
                    <span>{p.kind === "account" ? "View Account" : "View on Solscan"}</span>
                    <ExternalLink className="h-2.5 w-2.5" />
                  </a>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
