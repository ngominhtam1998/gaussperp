/**
 * Zero-API-key Direct Solana Devnet Pyth `PriceUpdateV2` Binary Decoder & Resolution Guard.
 *
 * Parses raw 133/134-byte on-chain accounts owned by `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`
 * using browser- and Node-native `DataView` (no Buffer dependency required).
 *
 * Verified live byte layout (Anchor `PriceUpdateV2`):
 *   [0..8)    Anchor discriminator = 22f123639d7ef4cd
 *   [8..40)   write_authority (32-byte Pubkey)
 *   [40]      verification_level enum discriminant:
 *               0 = Partial { num_signatures: u8 } => message starts at offset 42 (total 134 B)
 *               1 = Full                           => message starts at offset 41 (total 133 B in 134 B account)
 *   [off+0..32)  feed_id ([u8; 32])
 *   [off+32..40) price (i64 LE)
 *   [off+40..48) conf (u64 LE)
 *   [off+48..52) exponent (i32 LE)
 *   [off+52..60) publish_time (i64 LE, Unix seconds)
 *   [off+60..68) prev_publish_time (i64 LE)
 *   [off+68..76) ema_price (i64 LE)
 *   [off+76..84) ema_conf (u64 LE)
 *   [off+84..92) posted_slot (u64 LE)
 */
import { type Connection, PublicKey } from "@solana/web3.js";
import {
  PYTH_DEFAULT_MAX_STALENESS_SECS,
  PYTH_DEVNET_FEEDS,
  PYTH_MAX_CONF_RATIO,
  PYTH_PRICE_UPDATE_V2_DISCRIMINATOR,
  PYTH_RECEIVER_PROGRAM_ID_STR,
  type SupportedAsset,
} from "./constants";

export interface PythPriceReading {
  /** Base58 Solana account address if supplied. */
  account?: string;
  /** Owner program Base58 address if supplied. */
  owner?: string;
  /** Pyth write_authority Pubkey (Base58). */
  writeAuthority: string;
  verificationLevel: "full" | "partial";
  numSignatures: number | null;
  /** Lowercase 64-char hex Pyth feed ID (without 0x). */
  feedIdHex: string;
  rawPrice: bigint;
  rawConf: bigint;
  exponent: number;
  /** Scaled floating-point USD price: rawPrice * 10^exponent. */
  price: number;
  /** Scaled floating-point confidence interval: rawConf * 10^exponent. */
  conf: number;
  /** Relative uncertainty: conf / |price|. */
  confRatio: number;
  publishTime: number;
  prevPublishTime: number;
  emaPrice: number;
  emaConf: number;
  postedSlot: number;
  /** RPC context slot when fetched on-chain (optional). */
  rpcSlot?: number;
}

export interface ParsePythOptions {
  account?: string;
  owner?: string;
  rpcSlot?: number;
  expectedFeedIdHex?: string;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

/**
 * Decode a raw Solana `PriceUpdateV2` account byte buffer with strict discriminator,
 * owner, verification-level, and feed-ID validation.
 */
export function parsePythPriceUpdateV2(
  data: Uint8Array,
  opts: ParsePythOptions = {},
): PythPriceReading {
  if (opts.owner && opts.owner !== PYTH_RECEIVER_PROGRAM_ID_STR) {
    throw new Error(
      `Invalid Pyth account owner: expected ${PYTH_RECEIVER_PROGRAM_ID_STR}, got ${opts.owner}`,
    );
  }
  if (data.byteLength < 133) {
    throw new Error(`PriceUpdateV2 buffer too short: expected >= 133 bytes, got ${data.byteLength}`);
  }
  for (let i = 0; i < 8; i++) {
    if (data[i] !== PYTH_PRICE_UPDATE_V2_DISCRIMINATOR[i]) {
      throw new Error(
        `Invalid PriceUpdateV2 discriminator: ${bytesToHex(data.subarray(0, 8))}`,
      );
    }
  }

  const writeAuthority = new PublicKey(data.subarray(8, 40)).toBase58();
  const verTag = data[40];
  let verificationLevel: "full" | "partial";
  let numSignatures: number | null = null;
  let off: number;

  if (verTag === 1) {
    verificationLevel = "full";
    off = 41;
  } else if (verTag === 0) {
    if (data.byteLength < 134) {
      throw new Error(`Partial PriceUpdateV2 buffer too short: got ${data.byteLength}`);
    }
    verificationLevel = "partial";
    numSignatures = data[41];
    off = 42;
  } else {
    throw new Error(`Unknown Pyth VerificationLevel tag: ${verTag}`);
  }

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const feedIdHex = bytesToHex(data.subarray(off, off + 32));
  if (opts.expectedFeedIdHex && feedIdHex !== opts.expectedFeedIdHex.toLowerCase()) {
    throw new Error(
      `Pyth feedId mismatch: expected ${opts.expectedFeedIdHex}, got ${feedIdHex}`,
    );
  }

  const rawPrice = view.getBigInt64(off + 32, true);
  const rawConf = view.getBigUint64(off + 40, true);
  const exponent = view.getInt32(off + 48, true);
  const publishTime = Number(view.getBigInt64(off + 52, true));
  const prevPublishTime = Number(view.getBigInt64(off + 60, true));
  const rawEmaPrice = view.getBigInt64(off + 68, true);
  const rawEmaConf = view.getBigUint64(off + 76, true);
  const postedSlot = Number(view.getBigUint64(off + 84, true));

  const scale = 10 ** exponent;
  const price = Number(rawPrice) * scale;
  const conf = Number(rawConf) * scale;
  const emaPrice = Number(rawEmaPrice) * scale;
  const emaConf = Number(rawEmaConf) * scale;
  const confRatio = Math.abs(price) > 0 ? conf / Math.abs(price) : Infinity;

  return {
    account: opts.account,
    owner: opts.owner,
    writeAuthority,
    verificationLevel,
    numSignatures,
    feedIdHex,
    rawPrice,
    rawConf,
    exponent,
    price,
    conf,
    confRatio,
    publishTime,
    prevPublishTime,
    emaPrice,
    emaConf,
    postedSlot,
    rpcSlot: opts.rpcSlot,
  };
}

export interface ResolutionGuardOptions {
  nowTs?: number;
  maxConfRatio?: number;
  maxStalenessSecs?: number;
  requireFullVerification?: boolean;
}

export interface ResolutionGuardResult {
  ok: boolean;
  reasons: string[];
  warnings: string[];
  ageSecs: number;
  deltaFromEndSecs: number;
}

/**
 * Enforce GaussPerp oracle safety guards prior to executing on-chain `resolveMarket`:
 *  1. `nowTs >= marketEndTs`
 *  2. `price > 0`
 *  3. `conf / |price| <= maxConfRatio` (default 1.5%)
 *  4. Freshness guard on `publishTime` relative to `nowTs` and `marketEndTs`
 */
export function validatePythForResolution(
  reading: PythPriceReading,
  marketEndTs: number,
  opts: ResolutionGuardOptions = {},
): ResolutionGuardResult {
  const nowTs = opts.nowTs ?? Math.floor(Date.now() / 1000);
  const maxConfRatio = opts.maxConfRatio ?? PYTH_MAX_CONF_RATIO;
  const maxStalenessSecs = opts.maxStalenessSecs ?? PYTH_DEFAULT_MAX_STALENESS_SECS;
  const requireFull = opts.requireFullVerification ?? true;

  const reasons: string[] = [];
  const warnings: string[] = [];

  if (nowTs < marketEndTs) {
    reasons.push(`Market has not expired yet (${marketEndTs - nowTs}s remaining)`);
  }
  if (!Number.isFinite(reading.price) || reading.price <= 0) {
    reasons.push(`Invalid non-positive oracle price: ${reading.price}`);
  }
  if (reading.confRatio > maxConfRatio) {
    reasons.push(
      `Oracle confidence spread ${(reading.confRatio * 100).toFixed(3)}% exceeds max ${(maxConfRatio * 100).toFixed(2)}%`,
    );
  }
  if (requireFull && reading.verificationLevel !== "full") {
    reasons.push(`Pyth verification level is "${reading.verificationLevel}", expected "full"`);
  }

  const ageSecs = nowTs - reading.publishTime;
  const deltaFromEndSecs = Math.abs(reading.publishTime - marketEndTs);

  if (ageSecs > maxStalenessSecs) {
    reasons.push(`Oracle price is stale (${ageSecs}s old > max ${maxStalenessSecs}s)`);
  } else if (deltaFromEndSecs > maxStalenessSecs) {
    warnings.push(`Oracle publish_time differs from market endTs by ${deltaFromEndSecs}s`);
  }

  return {
    ok: reasons.length === 0,
    reasons,
    warnings,
    ageSecs,
    deltaFromEndSecs,
  };
}

/** Fetch and decode a single live Pyth Devnet `PriceUpdateV2` account via Solana RPC. */
export async function fetchPythDevnetPrice(
  connection: Connection,
  assetOrAccount: SupportedAsset | PublicKey | string,
  expectedFeedIdHex?: string,
): Promise<PythPriceReading> {
  let pubkey: PublicKey;
  let feedHex = expectedFeedIdHex;
  if (typeof assetOrAccount === "string" && assetOrAccount in PYTH_DEVNET_FEEDS) {
    const cfg = PYTH_DEVNET_FEEDS[assetOrAccount as SupportedAsset];
    pubkey = cfg.publicKey;
    feedHex = feedHex ?? cfg.feedIdHex;
  } else {
    pubkey = typeof assetOrAccount === "string" ? new PublicKey(assetOrAccount) : assetOrAccount;
  }

  const res = await connection.getAccountInfoAndContext(pubkey, "confirmed");
  if (!res.value) {
    throw new Error(`Pyth Devnet account not found: ${pubkey.toBase58()}`);
  }
  return parsePythPriceUpdateV2(res.value.data, {
    account: pubkey.toBase58(),
    owner: res.value.owner.toBase58(),
    rpcSlot: res.context.slot,
    expectedFeedIdHex: feedHex,
  });
}

/** Fetch SOL/BTC/ETH Pyth Devnet feeds in ONE batched RPC call. */
export async function fetchAllPythDevnetPrices(
  connection: Connection,
): Promise<Record<SupportedAsset, PythPriceReading>> {
  const assets: SupportedAsset[] = ["SOL", "BTC", "ETH"];
  const keys = assets.map((a) => PYTH_DEVNET_FEEDS[a].publicKey);
  const res = await connection.getMultipleAccountsInfoAndContext(keys, "confirmed");
  const out = {} as Record<SupportedAsset, PythPriceReading>;
  assets.forEach((asset, i) => {
    const info = res.value[i];
    const cfg = PYTH_DEVNET_FEEDS[asset];
    if (!info) {
      throw new Error(`Missing Pyth Devnet account for ${asset}: ${cfg.account}`);
    }
    out[asset] = parsePythPriceUpdateV2(info.data, {
      account: cfg.account,
      owner: info.owner.toBase58(),
      rpcSlot: res.context.slot,
      expectedFeedIdHex: cfg.feedIdHex,
    });
  });
  return out;
}

/**
 * Format deterministic SPL Memo payload attached atomically to `resolveMarket` / `resolveGroup`.
 * Any judge or indexer can cross-verify the Pyth Devnet slot, price, and outcome on Solscan.
 */
export function formatPythResolveMemo(args: {
  marketPda: string;
  reading: PythPriceReading;
  strikePrice: number | string;
  outcome: "YES" | "NO" | string;
}): string {
  const { marketPda, reading, strikePrice, outcome } = args;
  return [
    "GAUSSPERP_PYTH_RESOLVE",
    "v1",
    `market=${marketPda}`,
    `feed=${reading.account ?? reading.feedIdHex.slice(0, 16)}`,
    `slot=${reading.postedSlot}`,
    `price=${reading.price.toFixed(4)}`,
    `conf=${reading.conf.toFixed(4)}`,
    `pubTs=${reading.publishTime}`,
    `strike=${typeof strikePrice === "number" ? strikePrice.toFixed(2) : strikePrice}`,
    `outcome=${outcome}`,
  ].join("|");
}
