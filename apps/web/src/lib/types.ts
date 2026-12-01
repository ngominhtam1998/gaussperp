import type { PublicKey } from "@solana/web3.js";
import type {
  BetVaultAccount,
  CommitmentVaultAccount,
  GroupMarketAccount,
  MarketAccount,
} from "@pm-amm/sdk";
import type { MarketState, SupportedAsset } from "@gaussperp/core";

export type TabId = "hedge" | "ladders" | "lvr" | "vaults" | "oracle";

export interface TxReceipt {
  id: string;
  timestamp: number;
  action: string;
  summary: string;
  signature: string;
  kind?: "tx" | "account";
  memo?: string;
}

export interface LiveMarketItem {
  pda: string;
  publicKey: PublicKey;
  marketId: string;
  name: string;
  isGaussPerp: boolean;
  assetGuess: SupportedAsset | null;
  strikeGuess: number | null;
  directionGuess: "above" | "below";
  account: MarketAccount;
  state: MarketState;
  poolValueUsdc: number;
}

export interface LiveGroupLegItem {
  legIndex: number;
  pda: string;
  publicKey: PublicKey;
  label: string;
  account: MarketAccount | null;
  state: MarketState | null;
}

export interface LiveGroupItem {
  pda: string;
  publicKey: PublicKey;
  groupId: string;
  name: string;
  isGaussPerp: boolean;
  account: GroupMarketAccount;
  legs: LiveGroupLegItem[];
}

export interface LiveVaultItem {
  pda: string;
  publicKey: PublicKey;
  vaultId: string;
  name: string;
  isGaussPerp: boolean;
  account: CommitmentVaultAccount;
}

export interface LiveBetVaultItem {
  pda: string;
  publicKey: PublicKey;
  vaultId: string;
  name: string;
  isGaussPerp: boolean;
  account: BetVaultAccount;
}
