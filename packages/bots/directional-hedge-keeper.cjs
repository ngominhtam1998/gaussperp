"use strict";

/**
 * GaussPerp Live-Spot Directional Hedge Keeper.
 * Reads live Pyth Devnet spot prices for active binary [GP] markets and executes
 * realistic directional hedge swaps (with atomic SPL Memo proof) so Devnet pools
 * stay actively priced across the 7-day buildathon window.
 */
const { PublicKey } = require("@solana/web3.js");
const core = require("@gaussperp/core");
const {
  MARKETS_CONFIG_PATH,
  createDevnetContext,
  readJsonSafe,
  sendAtomicSwapWithMemo,
  sleep,
  withRetry,
} = require("./lib/devnet.cjs");

async function main() {
  const { connection, provider, client, keypair } = createDevnetContext();
  const reg = readJsonSafe(MARKETS_CONFIG_PATH);
  const assets = process.argv.slice(2);
  const wanted = assets.length > 0 ? new Set(assets) : new Set(["SOL", "BTC"]);
  const targets = (reg?.binaryMarkets || []).filter(
    (m) => !m.resolved && wanted.has(m.asset),
  );

  for (const m of targets) {
    const pda = new PublicKey(m.marketPda);
    const acct = await withRetry(() => client.fetchMarket(pda), `fetchMarket(${m.asset})`);
    const pyth = await withRetry(
      () => core.fetchPythDevnetPrice(connection, m.asset),
      `fetchPyth(${m.asset})`,
    );
    const spot = pyth ? pyth.price : m.strike;
    const action = spot >= m.strike ? "usdcToYes" : "usdcToNo";
    const amountIn = 3_000_000;
    const memo = `GP|12H_HEDGE|${m.asset}|spot=${spot.toFixed(2)}|strike=${m.strike}|${action}|3USDC`;
    const sig = await sendAtomicSwapWithMemo({
      client,
      provider,
      payer: keypair,
      market: pda,
      direction: action,
      amountInMicro: amountIn,
      minOutputMicro: 1,
      memoText: memo,
      creatorAuthority: acct.creatorAuthority,
    });
    console.log(`[hedge] ${m.asset} ${action} spot=$${spot.toFixed(2)} strike=$${m.strike} sig=${sig}`);
    await sleep(1500);
  }
}

main().catch((err) => {
  console.error("[directional-hedge-keeper FAILED]", err);
  process.exit(1);
});
