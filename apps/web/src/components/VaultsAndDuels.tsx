import { useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Plus,
  RefreshCw,
  Share2,
  Swords,
  Users,
} from "lucide-react";
import { betEffectiveLpBps, betKeptCollateral, betOddsBps } from "@pm-amm/sdk";
import { USDC_SCALE, solscanDevnetAccountUrl, solscanDevnetTxUrl } from "@gaussperp/core";
import type { UseBurnerWalletReturn } from "../lib/useBurnerWallet";
import {
  buildShareUrl,
  buildXIntentUrl,
  extractErrorMessage,
  fmtTimeLeft,
  fmtUsd,
  shortAddr,
} from "../lib/format";
import type { LiveBetVaultItem, LiveVaultItem, TxReceipt } from "../lib/types";

interface VaultsAndDuelsProps {
  wallet: UseBurnerWalletReturn;
  solSpot: number;
  vaults: LiveVaultItem[];
  betVaults: LiveBetVaultItem[];
  loading: boolean;
  onRefresh: () => Promise<void>;
  onReceipt: (receipt: Omit<TxReceipt, "id" | "timestamp">) => void;
  highlightPda?: string;
}

export function VaultsAndDuels({
  wallet,
  solSpot,
  vaults,
  betVaults,
  loading,
  onRefresh,
  onReceipt,
  highlightPda,
}: VaultsAndDuelsProps) {
  // Commitment Vault creation form
  const [vaultName, setVaultName] = useState(
    `[GP] SOL > $${Math.round(solSpot * 1.05)} Catalyst Vault`,
  );
  const [vaultCommitMins, setVaultCommitMins] = useState(30);
  const [vaultDurationHrs, setVaultDurationHrs] = useState(24);
  const [vaultMinTotal, setVaultMinTotal] = useState(20);
  const [vaultCommitAmt, setVaultCommitAmt] = useState(10);

  // 1v1 Perp Duel (Bet Vault v2) creation form
  const [duelName, setDuelName] = useState(
    `[GP] SOL Duel > $${Math.round(solSpot * 1.02)} 24h`,
  );
  const [duelCommitMins, setDuelCommitMins] = useState(20);
  const [duelDurationHrs, setDuelDurationHrs] = useState(12);
  const [duelMinTotal, setDuelMinTotal] = useState(10);
  const [duelLpPct, setDuelLpPct] = useState(50);
  const [duelCommitAmt, setDuelCommitAmt] = useState(10);

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<{ label: string; sig: string } | null>(null);
  const [copiedPda, setCopiedPda] = useState<string | null>(null);

  const nowSecs = Math.floor(Date.now() / 1000);

  const copyShare = async (pda: string) => {
    const url = buildShareUrl({ tab: "vaults", market: pda });
    await navigator.clipboard.writeText(url).catch(() => {});
    setCopiedPda(pda);
    setTimeout(() => setCopiedPda((cur) => (cur === pda ? null : cur)), 1600);
  };

  const runAction = async (key: string, label: string, fn: () => Promise<string>) => {
    setBusyKey(key);
    setError(null);
    setSuccess(null);
    try {
      const sig = await fn();
      setSuccess({ label, sig });
      onReceipt({ action: label.toUpperCase(), summary: label, signature: sig });
      await Promise.all([wallet.refresh(), onRefresh()]);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Status Banner */}
      {error && (
        <div className="flex items-start gap-2 rounded-md border border-rose-500/40 bg-rose-500/10 p-3 font-mono text-xs text-rose-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {success && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 p-3 font-mono text-xs text-emerald-200">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            <span>{success.label} confirmed on Solana Devnet.</span>
          </div>
          <a
            href={solscanDevnetTxUrl(success.sig)}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded border border-emerald-400/40 bg-emerald-500/20 px-2 py-0.5 hover:bg-emerald-500/30"
          >
            <span>Solscan TX</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* LEFT COLUMN: Crowd Commitment Vaults */}
        <section className="space-y-4 rounded-md border border-slate-800/90 bg-[#0D1117] p-4">
          <div className="flex items-center justify-between border-b border-slate-800/80 pb-2.5">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-cyan-400" />
              <div>
                <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-100">
                  Crowd Commitment Vaults
                </h2>
                <p className="text-[11px] text-slate-400">
                  Crowdfund initial pm-AMM liquidity & seed price before catalyst launch
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void onRefresh()}
              disabled={loading}
              className="rounded border border-slate-800 bg-[#07090D] p-1 text-slate-400 hover:text-cyan-300"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>

          {/* Create Vault Form */}
          <div className="space-y-2.5 rounded border border-slate-800 bg-[#07090D] p-3">
            <div className="font-mono text-[10px] font-bold uppercase text-cyan-300">
              Create Catalyst Commitment Vault
            </div>
            <input
              type="text"
              maxLength={64}
              value={vaultName}
              onChange={(e) => setVaultName(e.target.value)}
              className="w-full rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
            />
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block font-mono text-[9px] text-slate-400">Commit (min)</label>
                <input
                  type="number"
                  min={2}
                  value={vaultCommitMins}
                  onChange={(e) => setVaultCommitMins(Number(e.target.value) || 5)}
                  className="mt-0.5 w-full rounded border border-slate-700 bg-[#0D1117] px-2 py-1 font-mono text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="block font-mono text-[9px] text-slate-400">Market (hrs)</label>
                <input
                  type="number"
                  min={1}
                  value={vaultDurationHrs}
                  onChange={(e) => setVaultDurationHrs(Number(e.target.value) || 24)}
                  className="mt-0.5 w-full rounded border border-slate-700 bg-[#0D1117] px-2 py-1 font-mono text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="block font-mono text-[9px] text-slate-400">Min Pool ($)</label>
                <input
                  type="number"
                  min={1}
                  value={vaultMinTotal}
                  onChange={(e) => setVaultMinTotal(Number(e.target.value) || 10)}
                  className="mt-0.5 w-full rounded border border-slate-700 bg-[#0D1117] px-2 py-1 font-mono text-xs text-slate-100"
                />
              </div>
            </div>
            <button
              type="button"
              disabled={busyKey !== null || !wallet.client}
              onClick={() =>
                void runAction("create-vault", `Create Vault "${vaultName.slice(0, 28)}"`, async () => {
                  const res = await wallet.client!.send.createVault({
                    name: vaultName.slice(0, 64),
                    commitDurationSecs: Math.max(60, vaultCommitMins * 60),
                    marketDurationSecs: Math.max(300, vaultDurationHrs * 3600),
                    minTotalUsdc: Math.max(1, vaultMinTotal),
                  });
                  return res.signature;
                })
              }
              className="flex w-full items-center justify-center gap-1.5 rounded border border-cyan-500/50 bg-cyan-500/15 py-1.5 font-mono text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-45"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>
                {busyKey === "create-vault" ? "Deploying Vault…" : "Deploy Commitment Vault"}
              </span>
            </button>
          </div>

          {/* Commit Size Control */}
          <div className="flex items-center justify-between font-mono text-xs">
            <span className="text-slate-400">Live Vaults ({vaults.length})</span>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] text-slate-400">Commit size:</span>
              <input
                type="number"
                min={1}
                value={vaultCommitAmt}
                onChange={(e) => setVaultCommitAmt(Number(e.target.value) || 5)}
                className="w-16 rounded border border-slate-700 bg-[#07090D] px-2 py-0.5 text-xs text-slate-100"
              />
              <span className="text-[10px] text-slate-400">mUSDC</span>
            </div>
          </div>

          {/* Vault List */}
          <div className="max-h-[420px] space-y-2.5 overflow-y-auto pr-1">
            {vaults.length === 0 ? (
              <div className="rounded border border-slate-800 bg-[#07090D] p-3 font-mono text-xs text-slate-400">
                No active mUSDC Commitment Vaults found. Deploy one above in 1 click!
              </div>
            ) : (
              vaults.map((v) => {
                const yes = v.account.yesTotal.toNumber() / USDC_SCALE;
                const no = v.account.noTotal.toNumber() / USDC_SCALE;
                const total = yes + no;
                const minT = v.account.minTotal.toNumber() / USDC_SCALE;
                const pctYes = total > 0 ? (yes / total) * 100 : 50;
                const commitLeft = v.account.commitEndTs.toNumber() - nowSecs;
                const canCommit = !v.account.launched && commitLeft > 0;
                const canLaunch = !v.account.launched && commitLeft <= 0 && total >= minT;

                const highlighted = highlightPda === v.pda;
                const vaultShareUrl = buildShareUrl({ tab: "vaults", market: v.pda });
                const vaultXUrl = buildXIntentUrl(
                  `Join this crowd-bootstrapped Solana pm-AMM Commitment Vault on @GaussPerp: ${v.name}`,
                  vaultShareUrl,
                );

                return (
                  <div
                    key={v.pda}
                    className={`rounded border bg-[#07090D] p-3 font-mono text-xs ${
                      highlighted ? "border-cyan-400/80 ring-1 ring-cyan-400/40" : "border-slate-800"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-semibold text-slate-100">
                          {v.isGaussPerp && (
                            <span className="mr-1 rounded bg-emerald-500/20 px-1 py-0.5 text-[9px] text-emerald-300">
                              GP
                            </span>
                          )}
                          {v.name}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10px]">
                          <a
                            href={solscanDevnetAccountUrl(v.pda)}
                            target="_blank"
                            rel="noreferrer"
                            className="text-slate-500 hover:text-cyan-300"
                          >
                            {shortAddr(v.pda, 6, 6)} ↗
                          </a>
                          <button
                            type="button"
                            onClick={() => void copyShare(v.pda)}
                            className="inline-flex items-center gap-0.5 text-slate-400 hover:text-cyan-300"
                            title="Copy shareable link to this Commitment Vault"
                          >
                            {copiedPda === v.pda ? (
                              <>
                                <Check className="h-2.5 w-2.5 text-emerald-400" />
                                <span className="text-emerald-300">Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-2.5 w-2.5" />
                                <span>Copy Link</span>
                              </>
                            )}
                          </button>
                          <a
                            href={vaultXUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 text-slate-400 hover:text-cyan-300"
                            title="Share this Commitment Vault on X"
                          >
                            <Share2 className="h-2.5 w-2.5" />
                            <span>Share on X</span>
                          </a>
                        </div>
                      </div>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          v.account.launched
                            ? "bg-emerald-500/20 text-emerald-300"
                            : canCommit
                              ? "bg-cyan-500/20 text-cyan-300"
                              : "bg-amber-500/20 text-amber-300"
                        }`}
                      >
                        {v.account.launched
                          ? "LAUNCHED"
                          : canCommit
                            ? `COMMIT ${fmtTimeLeft(commitLeft)}`
                            : "READY"}
                      </span>
                    </div>

                    <div className="mt-2 flex justify-between text-[11px] tabular-nums text-slate-400">
                      <span>
                        YES <strong className="text-emerald-400">{fmtUsd(yes, 1)}</strong> · NO{" "}
                        <strong className="text-rose-400">{fmtUsd(no, 1)}</strong>
                      </span>
                      <span>
                        Goal {fmtUsd(total, 1)} / {fmtUsd(minT, 0)}
                      </span>
                    </div>

                    <div className="mt-1.5 flex h-1.5 overflow-hidden rounded bg-slate-800">
                      <div className="bg-emerald-500" style={{ width: `${pctYes}%` }} />
                      <div className="bg-rose-500" style={{ width: `${100 - pctYes}%` }} />
                    </div>

                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {canCommit && (
                        <>
                          <button
                            type="button"
                            disabled={busyKey !== null || !wallet.client}
                            onClick={() =>
                              void runAction(
                                `vc-y-${v.pda}`,
                                `Vault Commit YES $${vaultCommitAmt}`,
                                () => wallet.client!.send.vaultCommit(v.publicKey, "yes", vaultCommitAmt),
                              )
                            }
                            className="flex-1 rounded border border-emerald-500/40 bg-emerald-500/15 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-45"
                          >
                            Commit YES (${vaultCommitAmt})
                          </button>
                          <button
                            type="button"
                            disabled={busyKey !== null || !wallet.client}
                            onClick={() =>
                              void runAction(
                                `vc-n-${v.pda}`,
                                `Vault Commit NO $${vaultCommitAmt}`,
                                () => wallet.client!.send.vaultCommit(v.publicKey, "no", vaultCommitAmt),
                              )
                            }
                            className="flex-1 rounded border border-rose-500/40 bg-rose-500/15 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-45"
                          >
                            Commit NO (${vaultCommitAmt})
                          </button>
                        </>
                      )}
                      {canLaunch && (
                        <button
                          type="button"
                          disabled={busyKey !== null || !wallet.client}
                          onClick={() =>
                            void runAction(`vl-${v.pda}`, `Launch Vault Market`, async () => {
                              const r = await wallet.client!.send.launchVaultMarket(v.publicKey);
                              return r.signature;
                            })
                          }
                          className="w-full rounded border border-cyan-500/50 bg-cyan-500/20 py-1 text-[11px] font-semibold text-cyan-100 hover:bg-cyan-500/30"
                        >
                          Launch pm-AMM Market
                        </button>
                      )}
                      {v.account.launched && (
                        <button
                          type="button"
                          disabled={busyKey !== null || !wallet.client}
                          onClick={() =>
                            void runAction(`vclaim-${v.pda}`, `Claim Vault Committer`, () =>
                              wallet.client!.send.claimCommitter(v.publicKey, v.account.market),
                            )
                          }
                          className="w-full rounded border border-amber-500/40 bg-amber-500/15 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25"
                        >
                          Claim Committer Outcome Tokens
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* RIGHT COLUMN: 1v1 Perp Directional Duels (Bet Vault v2) */}
        <section className="space-y-4 rounded-md border border-slate-800/90 bg-[#0D1117] p-4">
          <div className="flex items-center justify-between border-b border-slate-800/80 pb-2.5">
            <div className="flex items-center gap-2">
              <Swords className="h-4 w-4 text-amber-400" />
              <div>
                <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-100">
                  1v1 Perp Directional Duels (Bet Vault v2)
                </h2>
                <p className="text-[11px] text-slate-400">
                  Winner takes pot + capped LP split spawns a live tradeable pm-AMM tail
                </p>
              </div>
            </div>
            <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
              BET VAULT V2
            </span>
          </div>

          {/* Create Duel Form */}
          <div className="space-y-2.5 rounded border border-slate-800 bg-[#07090D] p-3">
            <div className="font-mono text-[10px] font-bold uppercase text-amber-300">
              Create 1v1 Perp Directional Duel
            </div>
            <input
              type="text"
              maxLength={64}
              value={duelName}
              onChange={(e) => setDuelName(e.target.value)}
              className="w-full rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-amber-400 focus:outline-none"
            />
            <div className="grid grid-cols-4 gap-2">
              <div>
                <label className="block font-mono text-[9px] text-slate-400">Commit (m)</label>
                <input
                  type="number"
                  min={2}
                  value={duelCommitMins}
                  onChange={(e) => setDuelCommitMins(Number(e.target.value) || 5)}
                  className="mt-0.5 w-full rounded border border-slate-700 bg-[#0D1117] px-2 py-1 font-mono text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="block font-mono text-[9px] text-slate-400">Duel (h)</label>
                <input
                  type="number"
                  min={1}
                  value={duelDurationHrs}
                  onChange={(e) => setDuelDurationHrs(Number(e.target.value) || 12)}
                  className="mt-0.5 w-full rounded border border-slate-700 bg-[#0D1117] px-2 py-1 font-mono text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="block font-mono text-[9px] text-slate-400">Min Pot ($)</label>
                <input
                  type="number"
                  min={1}
                  value={duelMinTotal}
                  onChange={(e) => setDuelMinTotal(Number(e.target.value) || 10)}
                  className="mt-0.5 w-full rounded border border-slate-700 bg-[#0D1117] px-2 py-1 font-mono text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="block font-mono text-[9px] text-slate-400">LP Split %</label>
                <input
                  type="number"
                  min={10}
                  max={80}
                  step={5}
                  value={duelLpPct}
                  onChange={(e) => setDuelLpPct(Number(e.target.value) || 50)}
                  className="mt-0.5 w-full rounded border border-slate-700 bg-[#0D1117] px-2 py-1 font-mono text-xs text-slate-100"
                />
              </div>
            </div>
            <button
              type="button"
              disabled={busyKey !== null || !wallet.client}
              onClick={() =>
                void runAction("create-duel", `Create Duel "${duelName.slice(0, 28)}"`, async () => {
                  const res = await wallet.client!.send.createBetVault({
                    name: duelName.slice(0, 64),
                    commitDurationSecs: Math.max(60, duelCommitMins * 60),
                    marketDurationSecs: Math.max(300, duelDurationHrs * 3600),
                    minTotal: Math.max(1, duelMinTotal),
                    lpBps: Math.max(1000, Math.min(8000, duelLpPct * 100)),
                  });
                  return res.signature;
                })
              }
              className="flex w-full items-center justify-center gap-1.5 rounded border border-amber-500/50 bg-amber-500/15 py-1.5 font-mono text-xs font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-45"
            >
              <Swords className="h-3.5 w-3.5" />
              <span>
                {busyKey === "create-duel" ? "Deploying Duel…" : "Deploy 1v1 Perp Duel"}
              </span>
            </button>
          </div>

          {/* Stake Size Control */}
          <div className="flex items-center justify-between font-mono text-xs">
            <span className="text-slate-400">Live Duels ({betVaults.length})</span>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] text-slate-400">Stake:</span>
              <input
                type="number"
                min={1}
                value={duelCommitAmt}
                onChange={(e) => setDuelCommitAmt(Number(e.target.value) || 5)}
                className="w-16 rounded border border-slate-700 bg-[#07090D] px-2 py-0.5 text-xs text-slate-100"
              />
              <span className="text-[10px] text-slate-400">mUSDC</span>
            </div>
          </div>

          {/* Bet Vaults List */}
          <div className="max-h-[420px] space-y-2.5 overflow-y-auto pr-1">
            {betVaults.length === 0 ? (
              <div className="rounded border border-slate-800 bg-[#07090D] p-3 font-mono text-xs text-slate-400">
                No active mUSDC Perp Duels found. Launch a 1v1 challenge above!
              </div>
            ) : (
              betVaults.map((b) => {
                const yes = b.account.yesTotal.toNumber() / USDC_SCALE;
                const no = b.account.noTotal.toNumber() / USDC_SCALE;
                const pot = yes + no;
                const minT = b.account.minTotal.toNumber() / USDC_SCALE;
                const oddsBps = pot > 0 ? betOddsBps(yes, no) : 5000;
                const effLpBps = pot > 0 ? betEffectiveLpBps(yes, no, b.account.lpBps) : b.account.lpBps;
                const floorUsdc = pot > 0 ? betKeptCollateral(yes, no, b.account.lpBps) : 0;
                const commitLeft = b.account.commitEndTs.toNumber() - nowSecs;
                const canCommit = !b.account.launched && !b.account.refunding && commitLeft > 0;
                const canLaunch =
                  !b.account.launched &&
                  !b.account.refunding &&
                  commitLeft <= 0 &&
                  pot >= minT &&
                  yes > 0 &&
                  no > 0;

                const highlighted = highlightPda === b.pda;
                const duelShareUrl = buildShareUrl({ tab: "vaults", market: b.pda });
                const duelXUrl = buildXIntentUrl(
                  `Take the other side of my 1v1 Perp Directional Duel on @GaussPerp (Solana pm-AMM Bet Vault v2): ${b.name}`,
                  duelShareUrl,
                );

                return (
                  <div
                    key={b.pda}
                    className={`rounded border bg-[#07090D] p-3 font-mono text-xs ${
                      highlighted ? "border-amber-400/80 ring-1 ring-amber-400/40" : "border-slate-800"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-semibold text-slate-100">
                          {b.isGaussPerp && (
                            <span className="mr-1 rounded bg-emerald-500/20 px-1 py-0.5 text-[9px] text-emerald-300">
                              GP
                            </span>
                          )}
                          {b.name}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10px]">
                          <a
                            href={solscanDevnetAccountUrl(b.pda)}
                            target="_blank"
                            rel="noreferrer"
                            className="text-slate-500 hover:text-amber-300"
                          >
                            {shortAddr(b.pda, 6, 6)} ↗
                          </a>
                          <button
                            type="button"
                            onClick={() => void copyShare(b.pda)}
                            className="inline-flex items-center gap-0.5 text-slate-400 hover:text-amber-300"
                            title="Copy 1-click challenge link for this 1v1 Perp Duel"
                          >
                            {copiedPda === b.pda ? (
                              <>
                                <Check className="h-2.5 w-2.5 text-emerald-400" />
                                <span className="text-emerald-300">Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-2.5 w-2.5" />
                                <span>Copy Link</span>
                              </>
                            )}
                          </button>
                          <a
                            href={duelXUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 text-slate-400 hover:text-amber-300"
                            title="Challenge counterparty on X"
                          >
                            <Share2 className="h-2.5 w-2.5" />
                            <span>Share on X</span>
                          </a>
                        </div>
                      </div>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          b.account.settled
                            ? "bg-emerald-500/20 text-emerald-300"
                            : b.account.launched
                              ? "bg-cyan-500/20 text-cyan-300"
                              : "bg-amber-500/20 text-amber-300"
                        }`}
                      >
                        {b.account.settled
                          ? "SETTLED"
                          : b.account.launched
                            ? "LIVE AMM"
                            : canCommit
                              ? `OPEN ${fmtTimeLeft(commitLeft)}`
                              : "CLOSED"}
                      </span>
                    </div>

                    <div className="mt-2 grid grid-cols-3 gap-1.5 text-[10px] tabular-nums text-slate-400">
                      <div>
                        POT <span className="font-bold text-slate-100">{fmtUsd(pot, 1)}</span>
                      </div>
                      <div>
                        ODDS <span className="text-cyan-300">{(oddsBps / 100).toFixed(1)}% YES</span>
                      </div>
                      <div>
                        FLOOR <span className="text-emerald-400">{fmtUsd(floorUsdc, 1)}</span> (
                        {(effLpBps / 100).toFixed(0)}% LP)
                      </div>
                    </div>

                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {canCommit && (
                        <>
                          <button
                            type="button"
                            disabled={busyKey !== null || !wallet.client}
                            onClick={() =>
                              void runAction(
                                `bc-y-${b.pda}`,
                                `Duel Back YES $${duelCommitAmt}`,
                                () => wallet.client!.send.betCommit(b.publicKey, "yes", duelCommitAmt),
                              )
                            }
                            className="flex-1 rounded border border-emerald-500/40 bg-emerald-500/15 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-45"
                          >
                            Back YES (${duelCommitAmt})
                          </button>
                          <button
                            type="button"
                            disabled={busyKey !== null || !wallet.client}
                            onClick={() =>
                              void runAction(
                                `bc-n-${b.pda}`,
                                `Duel Back NO $${duelCommitAmt}`,
                                () => wallet.client!.send.betCommit(b.publicKey, "no", duelCommitAmt),
                              )
                            }
                            className="flex-1 rounded border border-rose-500/40 bg-rose-500/15 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-45"
                          >
                            Back NO (${duelCommitAmt})
                          </button>
                        </>
                      )}
                      {canLaunch && (
                        <button
                          type="button"
                          disabled={busyKey !== null || !wallet.client}
                          onClick={() =>
                            void runAction(`bl-${b.pda}`, `Launch Duel AMM`, async () => {
                              const r = await wallet.client!.send.launchBetVault(b.publicKey);
                              return r.signature;
                            })
                          }
                          className="w-full rounded border border-cyan-500/50 bg-cyan-500/20 py-1 text-[11px] font-semibold text-cyan-100 hover:bg-cyan-500/30"
                        >
                          Launch Live Duel AMM
                        </button>
                      )}
                      {(b.account.settled || b.account.voided) && (
                        <button
                          type="button"
                          disabled={busyKey !== null || !wallet.client}
                          onClick={() =>
                            void runAction(`bclaim-${b.pda}`, `Claim Duel Payout`, () =>
                              wallet.client!.send.claimBet(b.publicKey),
                            )
                          }
                          className="w-full rounded border border-emerald-500/40 bg-emerald-500/15 py-1 text-[11px] font-semibold text-emerald-200"
                        >
                          Claim Settled Payout
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
