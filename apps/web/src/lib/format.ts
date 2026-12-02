import { mapAnchorError } from "@pm-amm/sdk";
import type { SupportedAsset } from "@gaussperp/core";

export function fmtUsd(n: number, decimals = 2): string {
  if (!Number.isFinite(n)) return "—";
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  return `${sign}$${abs.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

export function fmtPrice(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n >= 1000) {
    return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
}

export function fmtPct(prob01: number, decimals = 2): string {
  if (!Number.isFinite(prob01)) return "—";
  return `${(prob01 * 100).toFixed(decimals)}%`;
}

export function fmtBps(bps: number): string {
  if (!Number.isFinite(bps)) return "—";
  const sign = bps > 0 ? "+" : "";
  return `${sign}${bps.toFixed(0)} bps`;
}

export function fmtTimeLeft(secs: number): string {
  if (!Number.isFinite(secs) || secs <= 0) return "EXPIRED";
  const d = Math.floor(secs / 86_400);
  const h = Math.floor((secs % 86_400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = Math.floor(secs % 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function shortAddr(addr: string, head = 4, tail = 4): string {
  if (!addr || addr.length <= head + tail + 3) return addr;
  return `${addr.slice(0, head)}…${addr.slice(-tail)}`;
}

export function extractErrorMessage(err: unknown): string {
  const mapped = mapAnchorError(err);
  if (mapped) {
    return `pm-AMM Error ${mapped.code} (${mapped.name})${mapped.msg ? `: ${mapped.msg}` : ""}`;
  }
  if (err instanceof Error) {
    const msg = err.message;
    if (/Attempt to debit an account|insufficient lamports|0x1/i.test(msg)) {
      return "Insufficient Devnet SOL or mUSDC balance for this transaction. Use Faucet Drip or faucet.solana.com.";
    }
    if (/429|Too Many Requests/i.test(msg)) {
      return "Public Devnet RPC rate-limited (429). Retry in a few seconds or switch to an OrbitFlare RPC URL in Settings.";
    }
    return msg;
  }
  return String(err);
}

/**
 * Heuristically parse asset, strike, and direction from a Devnet market title
 * (e.g., "[GP] SOL > $75 48h [PYTH:SOL]", "BTC below $60,000", "ETH > $1850").
 */
export function parseMarketMeta(name: string): {
  assetGuess: SupportedAsset | null;
  strikeGuess: number | null;
  directionGuess: "above" | "below";
} {
  const upper = name.toUpperCase();
  let assetGuess: SupportedAsset | null = null;
  if (/\bSOL\b|SOLANA|PYTH:SOL/.test(upper)) assetGuess = "SOL";
  else if (/\bBTC\b|BITCOIN|PYTH:BTC/.test(upper)) assetGuess = "BTC";
  else if (/\bETH\b|ETHEREUM|PYTH:ETH/.test(upper)) assetGuess = "ETH";

  const directionGuess: "above" | "below" =
    /<|BELOW|UNDER|DROP|LESS THAN|<=/.test(upper) ? "below" : "above";

  // Match dollar numbers like $75, $61,500, $1820.50, or $75k
  const match = name.match(/\$\s*([\d,]+(?:\.\d+)?)([kK])?/);
  let strikeGuess: number | null = null;
  if (match) {
    const raw = Number(match[1].replace(/,/g, ""));
    if (Number.isFinite(raw) && raw > 0) {
      strikeGuess = match[2] ? raw * 1000 : raw;
    }
  }
  return { assetGuess, strikeGuess, directionGuess };
}

export const PUBLIC_TERMINAL_URL = "https://ngominhtam1998.github.io/gaussperp/";

/** Build a shareable deep-link URL to the live GaussPerp terminal (never leaks private ?rpc=). */
export function buildShareUrl(
  params: Record<string, string | number | undefined | null>,
): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v).trim() !== "") {
      qs.set(k, String(v));
    }
  }
  const query = qs.toString();
  return query ? `${PUBLIC_TERMINAL_URL}?${query}` : PUBLIC_TERMINAL_URL;
}

/** Build an X (Twitter) share intent URL for a pre-configured hedge or duel setup. */
export function buildXIntentUrl(text: string, url: string): string {
  const qs = new URLSearchParams({ text, url });
  return `https://x.com/intent/tweet?${qs.toString()}`;
}
