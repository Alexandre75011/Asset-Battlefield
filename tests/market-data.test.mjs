import assert from "node:assert/strict";
import test from "node:test";

import {
  calculateTickChange,
  consolidateVenueTickers,
  TICKER_STALE_MS,
} from "../app/marketData.ts";

const NOW = 1_800_000_000_000;

function ticker(lastPrice, change = -5, quoteVolume = 1_000_000, updatedAt = NOW) {
  return { lastPrice, change, quoteVolume, updatedAt };
}

test("excludes a Coinbase outlier from the consolidated IOTX price", () => {
  const result = consolidateVenueTickers(
    {
      Binance: ticker(0.002542, -5.03),
      Coinbase: ticker(0.00653, 0.54),
      Kraken: ticker(0.00255, -4.9),
    },
    0.002547,
    NOW,
  );

  assert.ok(result);
  assert.deepEqual(result.venues, ["Binance", "Kraken"]);
  assert.equal(result.signature, "Binance|Kraken");
  assert.ok(Math.abs(result.lastPrice - 0.002546) < 1e-12);
  assert.ok(Math.abs(result.change - -4.965) < 1e-12);
});

test("does not let an isolated Coinbase outlier replace the last verified price", () => {
  const result = consolidateVenueTickers(
    { Coinbase: ticker(0.00653, 0.54) },
    0.002547,
    NOW,
  );

  assert.equal(result, undefined);
});

test("keeps the source closest to the previous price when two venues diverge", () => {
  const result = consolidateVenueTickers(
    {
      Coinbase: ticker(0.00653, 0.54),
      Kraken: ticker(0.00255, -4.9),
    },
    0.002547,
    NOW,
  );

  assert.ok(result);
  assert.deepEqual(result.venues, ["Kraken"]);
  assert.equal(result.lastPrice, 0.00255);
});

test("ignores stale venue tickers", () => {
  const result = consolidateVenueTickers(
    {
      Binance: ticker(0.002542, -5.03),
      Kraken: ticker(0.0039, 20, 1_000_000, NOW - TICKER_STALE_MS - 1),
    },
    0.002547,
    NOW,
  );

  assert.ok(result);
  assert.deepEqual(result.venues, ["Binance"]);
  assert.equal(result.lastPrice, 0.002542);
});

test("calculates a sampled tick and suppresses visually meaningless micro-moves", () => {
  assert.equal(calculateTickChange(0.0025, 0.0025), 0);
  assert.equal(calculateTickChange(100, 100.00004), 0);
  assert.ok(Math.abs(calculateTickChange(0.0025, 0.002525) - 1) < 1e-12);
});
