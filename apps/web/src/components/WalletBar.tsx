import { useState } from "react";
import {
  Activity,
  Check,
  Copy,
  Droplets,
  ExternalLink,
  KeyRound,
  Layers,
  LineChart,
  RefreshCw,
  Settings2,
  Shield,
  Swords,
  Wallet,
  X,
} from "lucide-react";
import { DEVNET_RPC_URL, solscanDevnetAccountUrl } from "@gaussperp/core";
import type { UseBurnerWalletReturn } from "../lib/useBurnerWallet";
import { shortAddr } from "../lib/format";
import type { TabId } from "../lib/types";

interface WalletBarProps {
  activeTab: TabId;
  onSelectTab: (tab: TabId) => void;
  wallet: UseBurnerWalletReturn;
  onFaucetReceipt: (sig: string, usdc: number, sol: number) => void;
  txCount: number;
}

const TABS: Array<{ id: TabId; code: string; label: string; icon: typeof Shield }> = [
  { id: "hedge", code: "01", label: "Hedge Terminal", icon: Shield },
  { id: "ladders", code: "02", label: "Range Ladders", icon: Layers },
  { id: "lvr", code: "03", label: "LVR Quant Lab", icon: LineChart },
  { id: "vaults", code: "04", label: "Vaults & Duels", icon: Swords },
  { id: "oracle", code: "05", label: "Pyth & Traction", icon: Activity },
];

export function WalletBar({
  activeTab,
  onSelectTab,
  wallet,
  onFaucetReceipt,
  txCount,
}: WalletBarProps) {
  const [copied, setCopied] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [drawer, setDrawer] = useState<"none" | "rpc" | "key">("none");
  const [rpcDraft, setRpcDraft] = useState(wallet.rpcUrl);
  const [importSecret, setImportSecret] = useState("");
  const [importErr, setImportErr] = useState<string | null>(null);
  const [dripping, setDripping] = useState(false);

  const pubkeyStr = wallet.publicKey?.toBase58() ?? "";
  const isCustomRpc = wallet.rpcUrl !== DEVNET_RPC_URL;

  const copyPubkey = async () => {
    if (!pubkeyStr) return;
    await navigator.clipboard.writeText(pubkeyStr).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleDrip = async () => {
    setDripping(true);
    try {
      const res = await wallet.dripFaucet();
      if (res?.funded) {
        onFaucetReceipt(res.signature, res.usdc, res.sol);
      }
    } finally {
      setDripping(false);
    }
  };

  const handleExportCopy = async () => {
    const key = wallet.exportKey();
    if (!key) return;
    await navigator.clipboard.writeText(key).catch(() => {});
    setCopiedKey(true);
    setTimeout(() => setCopiedKey(false), 2000);
  };

  const handleImport = () => {
    try {
      setImportErr(null);
      wallet.importKey(importSecret);
      setImportSecret("");
      setDrawer("none");
    } catch (e) {
      setImportErr(e instanceof Error ? e.message : "Invalid base58 secret key");
    }
  };

  return (
    <header className="sticky top-0 z-40 border-b border-slate-800/90 bg-[#07090D]/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1640px] flex-wrap items-center justify-between gap-2 px-3 py-2 2xl:flex-nowrap">
        {/* Brand Identity */}
        <div className="flex shrink-0 items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded border border-cyan-500/40 bg-cyan-500/10">
            <svg viewBox="0 0 28 28" className="h-5 w-5" aria-hidden="true">
              <path
                d="M2 22 C7 22, 9 6, 14 6 C19 6, 21 22, 26 22"
                fill="none"
                stroke="#22d3ee"
                strokeWidth="2.2"
                strokeLinecap="round"
              />
              <line
                x1="14"
                y1="4"
                x2="14"
                y2="24"
                stroke="#10b981"
                strokeWidth="1.2"
                strokeDasharray="2 2"
              />
            </svg>
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-sm font-bold tracking-wider text-slate-100">
                GAUSS<span className="text-cyan-400">PERP</span>
              </span>
              <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-400">
                SOLANA DEVNET
              </span>
              {isCustomRpc && (
                <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-cyan-300">
                  CUSTOM RPC
                </span>
              )}
            </div>
            <p className="font-mono text-[10px] text-slate-400">
              Dynamic Gaussian pm-AMM
            </p>
          </div>
        </div>

        {/* Navigation Tabs */}
        <nav
          aria-label="Terminal Modules"
          className="flex shrink-0 flex-wrap items-center gap-0.5 rounded-md border border-slate-800/90 bg-[#0D1117] p-0.5"
        >
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onSelectTab(t.id)}
                className={`flex items-center gap-1 whitespace-nowrap rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                  active
                    ? "border border-cyan-500/40 bg-cyan-500/15 text-cyan-200"
                    : "border border-transparent text-slate-400 hover:bg-slate-800/70 hover:text-slate-200"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{t.label}</span>
                {t.id === "oracle" && txCount > 0 && (
                  <span className="rounded bg-emerald-500/20 px-1 font-mono text-[10px] text-emerald-300">
                    {txCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Wallet & RPC Controls */}
        <div className="flex shrink-0 items-center gap-1.5">
          {/* Wallet Mode Pill */}
          <div className="flex items-center rounded border border-slate-800 bg-[#0D1117] p-0.5 font-mono text-[11px]">
            <button
              type="button"
              onClick={() => wallet.setMode("burner")}
              className={`rounded px-2 py-1 transition-colors ${
                wallet.mode === "burner"
                  ? "bg-amber-500/20 text-amber-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
              title="Zero-popup auto-funded Solana Devnet Burner Wallet"
            >
              BURNER
            </button>
            <button
              type="button"
              onClick={() => wallet.setMode("browser")}
              className={`rounded px-2 py-1 transition-colors ${
                wallet.mode === "browser"
                  ? "bg-cyan-500/20 text-cyan-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
              title={
                wallet.browserWalletAvailable
                  ? `Connect ${wallet.browserWalletName}`
                  : "Connect Phantom / Solflare (if installed)"
              }
            >
              {wallet.browserWalletName ?? "PHANTOM"}
            </button>
          </div>

          {/* Live Balances & Address */}
          <div className="flex items-center gap-1.5 rounded border border-slate-800 bg-[#0D1117] px-2 py-1 font-mono text-[11px] tabular-nums">
            <Wallet className="h-3.5 w-3.5 text-cyan-400" />
            <span className="font-semibold text-emerald-400">
              {wallet.balances ? `${wallet.balances.usdc.toLocaleString("en-US", { maximumFractionDigits: 2 })} mUSDC` : "…"}
            </span>
            <span className="text-slate-700">|</span>
            <span className={wallet.needsSolFaucet ? "font-semibold text-amber-400" : "text-slate-300"}>
              {wallet.balances ? `${wallet.balances.sol.toFixed(3)} SOL` : "…"}
            </span>
            {pubkeyStr && (
              <>
                <span className="text-slate-700">|</span>
                <button
                  type="button"
                  onClick={copyPubkey}
                  className="flex items-center gap-1 text-slate-300 hover:text-cyan-300"
                  title={`Copy address: ${pubkeyStr}`}
                >
                  <span>{shortAddr(pubkeyStr)}</span>
                  {copied ? (
                    <Check className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3 text-slate-500" />
                  )}
                </button>
                <a
                  href={solscanDevnetAccountUrl(pubkeyStr)}
                  target="_blank"
                  rel="noreferrer"
                  className="text-slate-500 hover:text-cyan-300"
                  title="Inspect wallet on Solscan Devnet"
                >
                  <ExternalLink className="h-3 w-3" />
                </a>
              </>
            )}
          </div>

          {/* 1-Click Faucet Drip */}
          <button
            type="button"
            onClick={handleDrip}
            disabled={dripping || wallet.status === "funding"}
            className="flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 font-mono text-[11px] font-medium text-emerald-300 transition-colors hover:bg-emerald-500/20 disabled:opacity-50"
            title="Request +1,000 mUSDC from official PREDICT Devnet Faucet"
          >
            <Droplets className={`h-3.5 w-3.5 ${dripping || wallet.status === "funding" ? "animate-pulse" : ""}`} />
            <span>{wallet.status === "funding" || dripping ? "Funding…" : "Faucet"}</span>
          </button>

          {/* Burner Key & RPC Settings */}
          <button
            type="button"
            onClick={() => setDrawer(drawer === "key" ? "none" : "key")}
            className={`rounded border p-1.5 transition-colors ${
              drawer === "key"
                ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                : "border-slate-800 bg-[#0D1117] text-slate-400 hover:text-slate-200"
            }`}
            title="Burner Key Backup / Import / Reset"
          >
            <KeyRound className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => {
              setRpcDraft(wallet.rpcUrl);
              setDrawer(drawer === "rpc" ? "none" : "rpc");
            }}
            className={`rounded border p-1.5 transition-colors ${
              drawer === "rpc"
                ? "border-cyan-500/50 bg-cyan-500/15 text-cyan-300"
                : "border-slate-800 bg-[#0D1117] text-slate-400 hover:text-slate-200"
            }`}
            title="Configure Solana Devnet / OrbitFlare RPC Endpoint"
          >
            <Settings2 className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => void wallet.refresh()}
            className="rounded border border-slate-800 bg-[#0D1117] p-1.5 text-slate-400 hover:text-slate-200"
            title="Refresh wallet balances"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Contextual Notice Strip: SOL Faucet Helper or Faucet Status */}
      {(wallet.needsSolFaucet || wallet.fundMessage || wallet.error) && (
        <div className="border-t border-slate-800/80 bg-[#0B0F16] px-4 py-1">
          <div className="mx-auto flex max-w-[1640px] flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
            <div className="flex flex-wrap items-center gap-2">
              {wallet.error ? (
                <span className="text-rose-400">WARN: {wallet.error}</span>
              ) : wallet.fundMessage ? (
                <span className="text-emerald-400">{wallet.fundMessage}</span>
              ) : null}
              {wallet.needsSolFaucet && (
                <span className="text-amber-300">
                  Low Devnet SOL gas ({wallet.balances?.sol.toFixed(4)} SOL). If PREDICT faucet
                  dripped 0 SOL, paste your address at{" "}
                  <a
                    href="https://faucet.solana.com"
                    target="_blank"
                    rel="noreferrer"
                    className="underline decoration-amber-400/60 underline-offset-2 hover:text-amber-200"
                  >
                    faucet.solana.com ↗
                  </a>
                </span>
              )}
            </div>
            {wallet.needsSolFaucet && pubkeyStr && (
              <button
                type="button"
                onClick={copyPubkey}
                className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-300 hover:bg-amber-500/20"
              >
                {copied ? "Address Copied" : `Copy ${shortAddr(pubkeyStr, 6, 4)}`}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Expandable RPC Settings Drawer */}
      {drawer === "rpc" && (
        <div className="border-t border-cyan-500/30 bg-[#0D1117] px-4 py-3">
          <div className="mx-auto flex max-w-[1480px] flex-wrap items-end justify-between gap-3">
            <div className="min-w-[280px] flex-1">
              <label className="block font-mono text-[11px] uppercase tracking-wider text-cyan-300">
                Solana Devnet RPC Endpoint (OrbitFlare Pro / Helius / Public Devnet)
              </label>
              <div className="mt-1.5 flex gap-2">
                <input
                  type="url"
                  value={rpcDraft}
                  onChange={(e) => setRpcDraft(e.target.value)}
                  placeholder="https://api.devnet.solana.com"
                  className="w-full rounded border border-slate-700 bg-[#07090D] px-3 py-1.5 font-mono text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    wallet.setRpcUrl(rpcDraft);
                    setDrawer("none");
                  }}
                  className="rounded border border-cyan-500/50 bg-cyan-500/20 px-3 py-1.5 font-mono text-xs font-semibold text-cyan-200 hover:bg-cyan-500/30"
                >
                  Apply RPC
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRpcDraft(DEVNET_RPC_URL);
                    wallet.setRpcUrl(DEVNET_RPC_URL);
                    setDrawer("none");
                  }}
                  className="rounded border border-slate-700 bg-slate-800/70 px-3 py-1.5 font-mono text-xs text-slate-300 hover:bg-slate-700"
                >
                  Reset Default
                </button>
              </div>
              <p className="mt-1 font-mono text-[10px] text-slate-400">
                Tip: Append <code className="text-cyan-300">?rpc=https://your-orbitflare-devnet-rpc</code> to
                the URL to pre-configure OrbitFlare zero-429 RPC for judging sessions.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setDrawer("none")}
              className="rounded border border-slate-700 p-1.5 text-slate-400 hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Expandable Burner Wallet Key Manager Drawer */}
      {drawer === "key" && (
        <div className="border-t border-amber-500/30 bg-[#0D1117] px-4 py-3">
          <div className="mx-auto flex max-w-[1480px] flex-wrap items-end justify-between gap-4">
            <div className="space-y-1.5">
              <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                Devnet Burner Key Management (localStorage · Devnet Only)
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportCopy}
                  className="rounded border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 font-mono text-xs text-slate-200 hover:bg-slate-700"
                >
                  {copiedKey ? "Base58 Secret Copied!" : "Copy Secret Key (Export)"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    wallet.reset();
                    setDrawer("none");
                  }}
                  className="rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 font-mono text-xs text-rose-300 hover:bg-rose-500/20"
                >
                  Generate Fresh Burner
                </button>
              </div>
            </div>

            <div className="min-w-[280px] flex-1">
              <label className="block font-mono text-[10px] uppercase text-slate-400">
                Import Base58 Devnet Keypair
              </label>
              <div className="mt-1 flex gap-2">
                <input
                  type="password"
                  value={importSecret}
                  onChange={(e) => setImportSecret(e.target.value)}
                  placeholder="Paste base58 secret key…"
                  className="w-full rounded border border-slate-700 bg-[#07090D] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-amber-400 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleImport}
                  disabled={!importSecret.trim()}
                  className="rounded border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 font-mono text-xs text-amber-200 hover:bg-amber-500/25 disabled:opacity-40"
                >
                  Import
                </button>
              </div>
              {importErr && <p className="mt-1 font-mono text-[10px] text-rose-400">{importErr}</p>}
            </div>

            <button
              type="button"
              onClick={() => setDrawer("none")}
              className="rounded border border-slate-700 p-1.5 text-slate-400 hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
