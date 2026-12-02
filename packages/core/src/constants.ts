import { PublicKey } from "@solana/web3.js";

/** Official $PREDICT pm-AMM Anchor Program ID (identical on Devnet & Mainnet). */
export const PM_AMM_PROGRAM_ID_STR = "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y";
export const PM_AMM_PROGRAM_ID = new PublicKey(PM_AMM_PROGRAM_ID_STR);

/** Devnet Mock USDC collateral mint (6 decimals). */
export const DEVNET_USDC_MINT_STR = "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ";
export const DEVNET_USDC_MINT = new PublicKey(DEVNET_USDC_MINT_STR);

/** Mainnet Circle USDC mint (reference only — GaussPerp targets Devnet). */
export const MAINNET_USDC_MINT_STR = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/** Protocol DAO fee recipient (receives 50% of the 2% USDC-leg swap fee). */
export const PROTOCOL_DAO_STR = "4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph";
export const PROTOCOL_DAO = new PublicKey(PROTOCOL_DAO_STR);

/** Standard Solana SPL Memo Program (v2) for atomic on-chain oracle & hedge proofs. */
export const SPL_MEMO_PROGRAM_ID_STR = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const SPL_MEMO_PROGRAM_ID = new PublicKey(SPL_MEMO_PROGRAM_ID_STR);

/** Official Pyth Solana Receiver Program ID (owns PriceUpdateV2 accounts). */
export const PYTH_RECEIVER_PROGRAM_ID_STR = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ";
export const PYTH_RECEIVER_PROGRAM_ID = new PublicKey(PYTH_RECEIVER_PROGRAM_ID_STR);

/** Anchor 8-byte account discriminator for Pyth PriceUpdateV2 (`sha256("account:PriceUpdateV2")[..8]`). */
export const PYTH_PRICE_UPDATE_V2_DISCRIMINATOR = Uint8Array.from([
  0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd,
]);

export type SupportedAsset = "SOL" | "BTC" | "ETH";

export interface PythFeedConfig {
  symbol: SupportedAsset;
  pair: string;
  account: string;
  publicKey: PublicKey;
  /** 32-byte lowercase hex Pyth feed ID (without 0x prefix). */
  feedIdHex: string;
}

/** Verified live Solana Devnet Pyth PriceUpdateV2 accounts. */
export const PYTH_DEVNET_FEEDS: Record<SupportedAsset, PythFeedConfig> = {
  SOL: {
    symbol: "SOL",
    pair: "SOL/USD",
    account: "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE",
    publicKey: new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
    feedIdHex: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
  },
  BTC: {
    symbol: "BTC",
    pair: "BTC/USD",
    account: "4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo",
    publicKey: new PublicKey("4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo"),
    feedIdHex: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
  },
  ETH: {
    symbol: "ETH",
    pair: "ETH/USD",
    account: "42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC",
    publicKey: new PublicKey("42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC"),
    feedIdHex: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
  },
};

export const DEVNET_RPC_URL = "https://api.devnet.solana.com";
export const DEVNET_FAUCET_URL = "https://pm-amm-devnet.vercel.app/api/faucet";
export const PM_AMM_REFERENCE_APP_URL = "https://pm-amm-devnet.vercel.app";

export const HYPERLIQUID_INFO_URL = "https://api.hyperliquid.xyz/info";
export const BINANCE_FUTURES_BASE_URL = "https://fapi.binance.com";
export const JUPITER_PERPS_BASE_URL = "https://perps-api.jup.ag";

/** Verified Solana Mainnet custody mints for live zero-key Jupiter Perps API. */
export const JUPITER_PERPS_MINTS: Record<SupportedAsset, string> = {
  SOL: "So11111111111111111111111111111111111111112",
  BTC: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh",
  ETH: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
};

/** pm-AMM protocol constants matching on-chain program GV1FMGHR... */
export const PM_AMM_FEE_BPS = 200; // 2% on the USDC leg; YES<->NO is 0%
export const PM_AMM_Z_CLAMP = 5.9; // sell-side z clamp in on-chain program
export const PM_AMM_MARKET_ACCOUNT_SIZE = 443; // current v2 Market account byte size
export const PM_AMM_COMPUTE_UNITS_HEAVY = 1_400_000;
export const PM_AMM_COMPUTE_UNITS_DEFAULT = 400_000;
export const PM_AMM_MIN_DURATION_SECS = 300;
export const PM_AMM_MIN_COMMIT_DURATION_SECS = 60;
export const PM_AMM_MAX_NAME_BYTES = 64;

export const USDC_DECIMALS = 6;
export const USDC_SCALE = 1_000_000;

/** Pyth oracle safety thresholds for automated resolution. */
export const PYTH_MAX_CONF_RATIO = 0.015; // 1.5% max confidence / |price|
export const PYTH_DEFAULT_MAX_STALENESS_SECS = 600; // 10 minutes default freshness window

export const GAUSSPERP_MARKET_PREFIX = "[GP]";
export const GAUSSPERP_MEMO_PREFIX = "GAUSSPERP";

export function solscanDevnetTxUrl(signature: string): string {
  return `https://solscan.io/tx/${signature}?cluster=devnet`;
}

export function solscanDevnetAccountUrl(address: string): string {
  return `https://solscan.io/account/${address}?cluster=devnet`;
}
