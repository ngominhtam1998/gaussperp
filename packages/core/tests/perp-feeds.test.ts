import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  fetchLivePerpFeeds,
  mergePerpVenueQuotes,
  parseBinancePremiumIndex,
  parseHyperliquidMetaAndCtxs,
  parseJupiterPerpsQuote,
} from "../src";

const SAMPLE_JUP_SOL_STATS = {
  price: "72.2403616",
  priceChange24H: "0.3116062389018289",
  priceHigh24H: "74.15402054",
  priceLow24H: "71.95066819",
  volume: "81933173.13",
};

const SAMPLE_JUP_SOL_POOL = {
  longAvailableLiquidity: "10000000.00",
  longBorrowRatePercent: "0.0015",
  longUtilizationPercent: "9.44",
  shortAvailableLiquidity: "10000000.00",
  shortBorrowRatePercent: "0.0007",
  shortUtilizationPercent: "60.65",
  openFeePercent: "0.06",
};

const SAMPLE_HL = [
  { universe: [{ name: "BTC" }, { name: "ETH" }, { name: "SOL" }] },
  [
    { markPx: "60000", oraclePx: "59990", funding: "0.0000125", openInterest: "1000", dayNtlVlm: "100000000" },
    { markPx: "1800", oraclePx: "1801", funding: "0.0000125", openInterest: "50000", dayNtlVlm: "50000000" },
    { markPx: "72.60", oraclePx: "72.62", funding: "0.0000125", openInterest: "3000000", dayNtlVlm: "120000000" },
  ],
];

const SAMPLE_BN = [
  { symbol: "BTCUSDT", markPrice: "60020", indexPrice: "60010", lastFundingRate: "0.0001" },
  { symbol: "ETHUSDT", markPrice: "1802", indexPrice: "1801", lastFundingRate: "0.0001" },
  { symbol: "SOLUSDT", markPrice: "72.64", indexPrice: "72.66", lastFundingRate: "0.0001" },
];

describe("Jupiter Perps Solana parser & 3-venue perp feed merger", () => {
  it("parses real Jupiter Perps market-stats & pool-info payloads accurately", () => {
    const q = parseJupiterPerpsQuote("SOL", SAMPLE_JUP_SOL_STATS, SAMPLE_JUP_SOL_POOL);

    assert.equal(q.venue, "jupiter");
    assert.equal(q.asset, "SOL");
    assert.ok(Math.abs(q.markPrice - 72.2403616) < 1e-9);
    // 0.0015% / hr = 0.000015 decimal/hr -> 8h = 0.00012, APR = 0.1314 (13.14%)
    assert.ok(Math.abs(q.fundingRate8h - 0.00012) < 1e-12);
    assert.ok(Math.abs(q.fundingRateApr - 0.1314) < 1e-10);
    // Short borrow: 0.0007% / hr = 0.000007 -> APR = 0.06132 (6.132%)
    assert.ok(q.shortBorrowApr !== null && q.shortBorrowApr !== undefined);
    assert.ok(Math.abs(q.shortBorrowApr! - 0.06132) < 1e-10);
    assert.equal(q.longUtilizationPct, 9.44);
    assert.equal(q.shortUtilizationPct, 60.65);
    assert.ok(Math.abs((q.openFeeBps ?? 0) - 6) < 1e-9);
    assert.ok(Math.abs((q.volume24hUsd ?? 0) - 81933173.13) < 1e-6);
    assert.ok(Math.abs((q.high24h ?? 0) - 74.15402054) < 1e-8);
    assert.ok(Math.abs((q.low24h ?? 0) - 71.95066819) < 1e-8);
    assert.equal(q.longAvailableLiquidityUsd, 10_000_000);
    assert.equal(q.shortAvailableLiquidityUsd, 10_000_000);
  });

  it("handles missing pool-info gracefully and rejects malformed market-stats", () => {
    const partial = parseJupiterPerpsQuote("ETH", { price: "1661.07", volume: "21595851.74" }, null);
    assert.equal(partial.markPrice, 1661.07);
    assert.equal(partial.fundingRateApr, 0);
    assert.equal(partial.shortBorrowApr, null);
    assert.equal(partial.openFeeBps, null);

    assert.throws(() => parseJupiterPerpsQuote("SOL", null, SAMPLE_JUP_SOL_POOL), /Invalid Jupiter/);
    assert.throws(
      () => parseJupiterPerpsQuote("SOL", { price: "0" }, SAMPLE_JUP_SOL_POOL),
      /Invalid Jupiter Perps price/,
    );
  });

  it("merges Jupiter Perps + Hyperliquid + Binance quotes and supports Jupiter-only fallback", () => {
    const hl = parseHyperliquidMetaAndCtxs(SAMPLE_HL);
    const bn = parseBinancePremiumIndex(SAMPLE_BN);
    const jup = {
      SOL: parseJupiterPerpsQuote("SOL", SAMPLE_JUP_SOL_STATS, SAMPLE_JUP_SOL_POOL),
      BTC: parseJupiterPerpsQuote("BTC", { price: "59980", volume: "39000000" }, SAMPLE_JUP_SOL_POOL),
      ETH: parseJupiterPerpsQuote("ETH", { price: "1798", volume: "21000000" }, SAMPLE_JUP_SOL_POOL),
    };

    const merged3 = mergePerpVenueQuotes(hl, bn, jup, 999_000);
    assert.equal(merged3.SOL.source, "jupiter+hyperliquid+binance");
    assert.equal(merged3.SOL.fetchedAt, 999_000);
    assert.ok(merged3.SOL.venues.jupiter);
    assert.ok(merged3.SOL.venues.hyperliquid);
    assert.ok(merged3.SOL.venues.binance);
    const expectedSolMark = (72.2403616 + 72.6 + 72.64) / 3;
    assert.ok(Math.abs(merged3.SOL.markPrice - expectedSolMark) < 1e-9);
    // Volume sums available venues (HL + Jup)
    assert.ok(Math.abs((merged3.SOL.volume24hUsd ?? 0) - (120_000_000 + 81_933_173.13)) < 1e-3);

    // Jupiter-only graceful fallback
    const jupOnly = mergePerpVenueQuotes({}, {}, jup, 999_000);
    assert.equal(jupOnly.SOL.source, "jupiter");
    assert.equal(jupOnly.BTC.markPrice, 59980);
    assert.equal(jupOnly.ETH.venues.jupiter?.markPrice, 1798);
  });

  it("fetchLivePerpFeeds gracefully degrades when Binance fails while Jupiter + Hyperliquid succeed", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("fapi.binance.com")) {
        return new Response("Service Unavailable", { status: 503 });
      }
      if (url.includes("api.hyperliquid.xyz")) {
        return new Response(JSON.stringify(SAMPLE_HL), { status: 200 });
      }
      if (url.includes("market-stats")) {
        const price = url.includes("So11111111111111111111111111111111111111112")
          ? "72.30"
          : url.includes("3NZ9JMVB")
            ? "59990"
            : "1799";
        return new Response(JSON.stringify({ price, volume: "50000000" }), { status: 200 });
      }
      if (url.includes("pool-info")) {
        return new Response(JSON.stringify(SAMPLE_JUP_SOL_POOL), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    };

    const feeds = await fetchLivePerpFeeds({ timeoutMs: 2_000, fetchFn: mockFetch });
    assert.equal(feeds.SOL.source, "jupiter+hyperliquid");
    assert.ok(feeds.SOL.venues.jupiter);
    assert.ok(feeds.SOL.venues.hyperliquid);
    assert.equal(feeds.SOL.venues.binance, undefined);
    assert.ok(Math.abs(feeds.SOL.markPrice - (72.3 + 72.6) / 2) < 1e-9);
  });
});
