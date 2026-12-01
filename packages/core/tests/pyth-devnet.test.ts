import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  formatPythResolveMemo,
  mergePerpVenueQuotes,
  parseBinancePremiumIndex,
  parseHyperliquidMetaAndCtxs,
  parsePythPriceUpdateV2,
  PYTH_DEVNET_FEEDS,
  PYTH_PRICE_UPDATE_V2_DISCRIMINATOR,
  PYTH_RECEIVER_PROGRAM_ID_STR,
  validatePythForResolution,
} from "../src";

// Exact 134-byte raw Solana Devnet PriceUpdateV2 account snapshot for SOL/USD
// Account: 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE, Slot: 528113583
const LIVE_DEVNET_SOL_PYTH_B64 =
  "IvEjY51+9M1gMUcENA3t3zcf1CRyFI8kjp0abRpesqw6zYt/1dayQwHvDYtv2izrpB2hXUCV0do5Kg0vjtDGx7wPTPrIwoC1bdJyv7ABAAAAa6ghAAAAAAD4////FAkOawAAAAATCQ5rAAAAAJjeJqwBAAAAwRQkAAAAAABHX3ofAAAAAAA=";

function buildSyntheticPartialPriceUpdate(args: {
  numSignatures: number;
  priceRaw: bigint;
  confRaw: bigint;
  expo: number;
  publishTime: number;
  postedSlot: number;
}): Uint8Array {
  const buf = new Uint8Array(134);
  buf.set(PYTH_PRICE_UPDATE_V2_DISCRIMINATOR, 0);
  buf[40] = 0; // Partial
  buf[41] = args.numSignatures;
  const off = 42;
  // Write SOL feedId bytes
  const feedHex = PYTH_DEVNET_FEEDS.SOL.feedIdHex;
  for (let i = 0; i < 32; i++) {
    buf[off + i] = parseInt(feedHex.slice(i * 2, i * 2 + 2), 16);
  }
  const view = new DataView(buf.buffer);
  view.setBigInt64(off + 32, args.priceRaw, true);
  view.setBigUint64(off + 40, args.confRaw, true);
  view.setInt32(off + 48, args.expo, true);
  view.setBigInt64(off + 52, BigInt(args.publishTime), true);
  view.setBigInt64(off + 60, BigInt(args.publishTime - 1), true);
  view.setBigInt64(off + 68, args.priceRaw, true);
  view.setBigUint64(off + 76, args.confRaw, true);
  view.setBigUint64(off + 84, BigInt(args.postedSlot), true);
  return buf;
}

describe("pyth-devnet binary decoder & perp-feeds parsers", () => {
  it("decodes live Solana Devnet SOL/USD PriceUpdateV2 Full binary snapshot accurately", () => {
    const raw = Uint8Array.from(Buffer.from(LIVE_DEVNET_SOL_PYTH_B64, "base64"));
    const reading = parsePythPriceUpdateV2(raw, {
      account: PYTH_DEVNET_FEEDS.SOL.account,
      owner: PYTH_RECEIVER_PROGRAM_ID_STR,
      rpcSlot: 528113583,
      expectedFeedIdHex: PYTH_DEVNET_FEEDS.SOL.feedIdHex,
    });

    assert.equal(reading.verificationLevel, "full");
    assert.equal(reading.numSignatures, null);
    assert.equal(reading.feedIdHex, PYTH_DEVNET_FEEDS.SOL.feedIdHex);
    assert.equal(reading.exponent, -8);
    assert.ok(Math.abs(reading.price - 72.60304082) < 1e-8);
    assert.ok(Math.abs(reading.conf - 0.02205803) < 1e-8);
    assert.ok(reading.confRatio < 0.001);
    assert.equal(reading.publishTime, 1796081940);
    assert.equal(reading.postedSlot, 528113479);
    assert.equal(reading.rpcSlot, 528113583);
  });

  it("decodes Partial verification PriceUpdateV2 layout (offset 42) accurately", () => {
    const raw = buildSyntheticPartialPriceUpdate({
      numSignatures: 13,
      priceRaw: 7_500_000_000n,
      confRaw: 5_000_000n,
      expo: -8,
      publishTime: 1_800_000_000,
      postedSlot: 530_000_000,
    });
    const reading = parsePythPriceUpdateV2(raw, {
      owner: PYTH_RECEIVER_PROGRAM_ID_STR,
      expectedFeedIdHex: PYTH_DEVNET_FEEDS.SOL.feedIdHex,
    });
    assert.equal(reading.verificationLevel, "partial");
    assert.equal(reading.numSignatures, 13);
    assert.ok(Math.abs(reading.price - 75.0) < 1e-9);
    assert.ok(Math.abs(reading.conf - 0.05) < 1e-9);
    assert.equal(reading.postedSlot, 530_000_000);
  });

  it("rejects tampered owner, bad discriminator, short buffer, unknown verification tag, and feedId mismatch", () => {
    const raw = Uint8Array.from(Buffer.from(LIVE_DEVNET_SOL_PYTH_B64, "base64"));

    assert.throws(
      () => parsePythPriceUpdateV2(raw, { owner: "11111111111111111111111111111111" }),
      /Invalid Pyth account owner/,
    );
    assert.throws(
      () => parsePythPriceUpdateV2(raw.subarray(0, 100)),
      /too short/,
    );
    assert.throws(
      () => parsePythPriceUpdateV2(raw, { expectedFeedIdHex: PYTH_DEVNET_FEEDS.BTC.feedIdHex }),
      /feedId mismatch/,
    );

    const badDisc = raw.slice();
    badDisc[0] ^= 0xff;
    assert.throws(() => parsePythPriceUpdateV2(badDisc), /discriminator/);

    const badTag = raw.slice();
    badTag[40] = 7;
    assert.throws(() => parsePythPriceUpdateV2(badTag), /VerificationLevel/);
  });

  it("enforces resolution safety guards (expiry, <= 1.5% conf ratio, freshness, full verification)", () => {
    const raw = Uint8Array.from(Buffer.from(LIVE_DEVNET_SOL_PYTH_B64, "base64"));
    const reading = parsePythPriceUpdateV2(raw, {
      account: PYTH_DEVNET_FEEDS.SOL.account,
      owner: PYTH_RECEIVER_PROGRAM_ID_STR,
    });

    // Valid: nowTs >= endTs, fresh publishTime, tight conf
    const ok = validatePythForResolution(reading, 1796081930, { nowTs: 1796081960 });
    assert.equal(ok.ok, true);
    assert.equal(ok.reasons.length, 0);

    // Reject unexpired market
    const unexpired = validatePythForResolution(reading, 1796082500, { nowTs: 1796081960 });
    assert.equal(unexpired.ok, false);
    assert.ok(unexpired.reasons.some((r) => /not expired/i.test(r)));

    // Reject wide confidence (> 1.5%)
    const wide = validatePythForResolution(
      { ...reading, conf: 2.0, confRatio: 2.0 / reading.price },
      1796081930,
      { nowTs: 1796081960 },
    );
    assert.equal(wide.ok, false);
    assert.ok(wide.reasons.some((r) => /confidence/i.test(r)));

    // Reject stale feed (> 600s old)
    const stale = validatePythForResolution(reading, 1796081930, { nowTs: 1796083000 });
    assert.equal(stale.ok, false);
    assert.ok(stale.reasons.some((r) => /stale/i.test(r)));
  });

  it("formats deterministic atomic SPL Memo proof payload for resolution", () => {
    const raw = Uint8Array.from(Buffer.from(LIVE_DEVNET_SOL_PYTH_B64, "base64"));
    const reading = parsePythPriceUpdateV2(raw, { account: PYTH_DEVNET_FEEDS.SOL.account });
    const memo = formatPythResolveMemo({
      marketPda: "MockMarketPDA111111111111111111111111111111",
      reading,
      strikePrice: 70.0,
      outcome: "YES",
    });
    assert.ok(memo.startsWith("GAUSSPERP_PYTH_RESOLVE|v1|market=MockMarketPDA"));
    assert.ok(memo.includes("slot=528113479"));
    assert.ok(memo.includes("price=72.6030"));
    assert.ok(memo.includes("strike=70.00|outcome=YES"));
  });

  it("parses Hyperliquid + Binance perp payloads and merges cleanly with single-venue fallback", () => {
    const hlPayload = [
      { universe: [{ name: "BTC" }, { name: "ETH" }, { name: "SOL" }] },
      [
        { markPx: "60000", oraclePx: "59990", funding: "0.0000125", openInterest: "1000", dayNtlVlm: "100000000" },
        { markPx: "1800", oraclePx: "1801", funding: "0.0000125", openInterest: "50000", dayNtlVlm: "50000000" },
        { markPx: "72.60", oraclePx: "72.62", funding: "0.0000125", openInterest: "3000000", dayNtlVlm: "120000000" },
      ],
    ];
    const bnPayload = [
      { symbol: "BTCUSDT", markPrice: "60020", indexPrice: "60010", lastFundingRate: "0.0001" },
      { symbol: "ETHUSDT", markPrice: "1802", indexPrice: "1801", lastFundingRate: "0.0001" },
      { symbol: "SOLUSDT", markPrice: "72.64", indexPrice: "72.66", lastFundingRate: "0.0001" },
    ];

    const hl = parseHyperliquidMetaAndCtxs(hlPayload);
    const bn = parseBinancePremiumIndex(bnPayload);

    const merged = mergePerpVenueQuotes(hl, bn, 123456);
    assert.equal(merged.SOL.source, "hyperliquid+binance");
    assert.ok(Math.abs(merged.SOL.markPrice - 72.62) < 1e-9);
    assert.ok(Math.abs(merged.SOL.fundingRate8h - 0.0001) < 1e-9);
    assert.ok(merged.SOL.openInterestUsd! > 200_000_000);

    // Graceful fallback when Binance is unavailable
    const hlOnly = mergePerpVenueQuotes(hl, {}, 123456);
    assert.equal(hlOnly.SOL.source, "hyperliquid");
    assert.equal(hlOnly.BTC.markPrice, 60000);

    // Graceful fallback when Hyperliquid is unavailable
    const bnOnly = mergePerpVenueQuotes({}, bn, 123456);
    assert.equal(bnOnly.ETH.source, "binance");
    assert.equal(bnOnly.ETH.markPrice, 1802);
  });

  it("rejects partial-verification Pyth reading when requireFullVerification is enabled", () => {
    const raw = buildSyntheticPartialPriceUpdate({
      numSignatures: 10,
      priceRaw: 7_300_000_000n,
      confRaw: 1_000_000n,
      expo: -8,
      publishTime: 1_800_000_010,
      postedSlot: 530_000_100,
    });
    const reading = parsePythPriceUpdateV2(raw, { owner: PYTH_RECEIVER_PROGRAM_ID_STR });
    const strict = validatePythForResolution(reading, 1_800_000_000, {
      nowTs: 1_800_000_020,
      requireFullVerification: true,
    });
    assert.equal(strict.ok, false);
    assert.ok(strict.reasons.some((r) => /verification level/i.test(r)));

    const relaxed = validatePythForResolution(reading, 1_800_000_000, {
      nowTs: 1_800_000_020,
      requireFullVerification: false,
    });
    assert.equal(relaxed.ok, true);
  });
});
