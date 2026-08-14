import assert from "node:assert/strict";
import test from "node:test";

import {
  createTrackedAsset,
  DEFAULT_ASSET_IDS,
  getTrackedAsset,
  QUICK_PICK_PAGE_COUNT,
  QUICK_PICK_PAGE_SIZE,
  TRACKABLE_ASSETS,
} from "../app/assets.ts";

test("offers complete and unique featured battlefields", () => {
  assert.ok(TRACKABLE_ASSETS.length >= QUICK_PICK_PAGE_SIZE * 3);
  assert.equal(QUICK_PICK_PAGE_COUNT, Math.ceil(TRACKABLE_ASSETS.length / QUICK_PICK_PAGE_SIZE));
  assert.equal(new Set(TRACKABLE_ASSETS.map((asset) => asset.id)).size, TRACKABLE_ASSETS.length);
  assert.equal(new Set(TRACKABLE_ASSETS.map((asset) => asset.symbol)).size, TRACKABLE_ASSETS.length);

  TRACKABLE_ASSETS.forEach((asset) => {
    assert.ok(asset.startPrice > 0);
    assert.ok(asset.priceDecimals >= 2);
    assert.match(asset.symbol, /^[A-Z0-9]+$/);
    assert.ok(asset.accent.startsWith("#"));
    assert.ok(asset.logoUrl);
  });
});

test("keeps IoTeX as the initial battlefield", () => {
  assert.deepEqual(DEFAULT_ASSET_IDS, ["iotex"]);
  assert.equal(getTrackedAsset(DEFAULT_ASSET_IDS[0]).name, "IoTeX");
});

test("can create a battlefield for a dynamically discovered asset", () => {
  const asset = createTrackedAsset(
    {
      coinId: "chainlink",
      logoUrl: "https://static.coinpaprika.com/coin/link-chainlink/logo.png",
      name: "Chainlink",
      symbol: "LINK",
      marketCapRank: 14,
    },
    { price: 18.42, venueNames: ["Binance", "Coinbase"], topVenueNames: ["Binance", "Coinbase"] },
  );
  assert.equal(asset.id, "chainlink");
  assert.equal(asset.symbol, "LINK");
  assert.equal(asset.startPrice, 18.42);
  assert.equal(asset.venueCount, 2);
  assert.equal(asset.logoUrl, "https://static.coinpaprika.com/coin/link-chainlink/logo.png");
});
