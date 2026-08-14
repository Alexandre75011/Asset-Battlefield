import assert from "node:assert/strict";
import test from "node:test";

import {
  aggregateVenueSnapshots,
  consolidateLivePriceSamples,
  getLiveMarketPrice,
  getMarketDiscovery,
  MARKET_AGGREGATOR_CONSTANTS,
  rankVenues,
} from "../app/marketAggregator.ts";

function venue(id, volume24hUsd, lastPrice = 10) {
  return {
    id,
    name: id,
    pair: `${id.toUpperCase()}-USD`,
    quote: "USD",
    volume24hUsd,
    lastPrice,
    change24h: 1,
  };
}

function snapshot(id, volume24hUsd, lastPrice, bid, ask) {
  return {
    ...venue(id, volume24hUsd, lastPrice),
    selected: true,
    live: true,
    bids: [[bid, 2]],
    asks: [[ask, 3]],
  };
}

test("ranks compatible spot venues by reported 24h quote volume", () => {
  const ranked = rankVenues([
    venue("kraken", 8_000_000),
    venue("binance", 21_000_000),
    venue("coinbase", 13_000_000),
  ]);

  assert.deepEqual(ranked.map((item) => item.id), ["binance", "coinbase", "kraken"]);
  assert.equal(MARKET_AGGREGATOR_CONSTANTS.topBookCount, 5);
});

test("aggregates aligned books and rejects a disconnected price market", () => {
  const aggregate = aggregateVenueSnapshots([
    snapshot("binance", 30_000_000, 10, 9.99, 10.01),
    snapshot("coinbase", 20_000_000, 10.02, 10.01, 10.03),
    snapshot("kraken", 15_000_000, 10.01, 10, 10.02),
    snapshot("mexc", 90_000_000, 15, 14.9, 15.1),
  ]);

  assert.ok(aggregate);
  assert.deepEqual(aggregate.acceptedVenueIds, ["binance", "coinbase", "kraken"]);
  assert.equal(aggregate.price, 10.01);
  assert.equal(aggregate.volume24hUsd, 65_000_000);
  assert.equal(aggregate.bids[0][0], 10.01);
  assert.equal(aggregate.asks[0][0], 10.01);
});

test("ignores unavailable books instead of inventing depth", () => {
  const unavailable = {
    ...snapshot("binance", 30_000_000, 10, 9.99, 10.01),
    live: false,
  };

  assert.equal(aggregateVenueSnapshots([unavailable]), null);
});

test("discovers eight compatible venues and reads the five largest books", async () => {
  const originalFetch = globalThis.fetch;
  const requestedBooks = [];
  const json = (value, status = 200) => new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });

  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("api.binance.com/api/v3/ticker")) return json({ lastPrice: "10", quoteVolume: "80000000", priceChangePercent: "1.2" });
    if (url.includes("coinbase.com/products/TST-USD/stats")) return json({ last: "10.01", open: "9.9", volume: "6993006.993" });
    if (url.includes("kraken.com/0/public/AssetPairs")) return json({ result: { TSTUSD: { base: "TST", quote: "USD", wsname: "TST/USD", status: "online" } } });
    if (url.includes("kraken.com/0/public/Ticker")) return json({ result: { TSTUSD: { c: ["10.02"], o: "9.95", v: ["1", "6487025.95"] } } });
    if (url.includes("okx.com/api/v5/market/ticker")) return json({ data: [{ last: "10.03", open24h: "9.98", volCcy24h: "60000000" }] });
    if (url.includes("bybit.com/v5/market/tickers")) return json({ result: { list: [{ lastPrice: "10.04", turnover24h: "50000000", price24hPcnt: "0.007" }] } });
    if (url.includes("kucoin.com/api/v1/market/stats")) return json({ data: { last: "10.05", changeRate: "0.006", volValue: "40000000" } });
    if (url.includes("gateio.ws/api/v4/spot/tickers")) return json([{ last: "10.06", quote_volume: "30000000", change_percentage: "0.5" }]);
    if (url.includes("mexc.com/api/v3/ticker")) return json({ lastPrice: "10.07", quoteVolume: "20000000", priceChangePercent: "0.4" });

    if (/depth|book|orderbook|order_book/i.test(url)) {
      requestedBooks.push(url);
      if (url.includes("coinbase.com")) return json({ bids: [["10.00", "10"]], asks: [["10.02", "12"]] });
      if (url.includes("kraken.com")) return json({ result: { TSTUSD: { bids: [["10.01", "10"]], asks: [["10.03", "12"]] } } });
      if (url.includes("okx.com")) return json({ data: [{ bids: [["10.02", "10"]], asks: [["10.04", "12"]] }] });
      if (url.includes("bybit.com")) return json({ result: { b: [["10.03", "10"]], a: [["10.05", "12"]] } });
      return json({ bids: [["9.99", "10"]], asks: [["10.01", "12"]] });
    }

    return json({ error: "not found" }, 404);
  };

  try {
    const discovery = await getMarketDiscovery("TST");
    assert.equal(discovery.venues.length, 8);
    assert.deepEqual(discovery.selectedVenues.map((item) => item.id), [
      "binance",
      "coinbase",
      "kraken",
      "okx",
      "bybit",
    ]);
    assert.equal(requestedBooks.length, 5);
    assert.equal(discovery.liveVenueCount, 5);
    assert.deepEqual(discovery.aggregate?.acceptedVenueIds, [
      "binance",
      "coinbase",
      "kraken",
      "okx",
      "bybit",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("refreshes a lightweight live price from the selected spot venues", async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls = [];
  let movingPrice = 10;
  const json = (value, status = 200) => new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });

  globalThis.fetch = async (input) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.includes("api.binance.com/api/v3/ticker/price")) {
      return json({ price: String(movingPrice) });
    }
    if (url.includes("coinbase.com/products/PRC-USD/ticker")) {
      return json({ price: String(movingPrice + 0.01), bid: String(movingPrice), ask: String(movingPrice + 0.02) });
    }
    if (url.includes("kraken.com/0/public/Ticker")) {
      return json({ result: { PRCUSD: { c: [String(movingPrice + 0.02)], b: [String(movingPrice + 0.01)], a: [String(movingPrice + 0.03)], o: "9.95", v: ["1", "6487025.95"] } } });
    }
    if (url.includes("okx.com/api/v5/market/ticker")) {
      return json({ data: [{ last: String(movingPrice + 0.03), bidPx: String(movingPrice + 0.02), askPx: String(movingPrice + 0.04), open24h: "9.98", volCcy24h: "60000000" }] });
    }
    if (url.includes("bybit.com/v5/market/tickers")) {
      return json({ result: { list: [{ lastPrice: String(movingPrice + 0.04), bid1Price: String(movingPrice + 0.03), ask1Price: String(movingPrice + 0.05), turnover24h: "50000000", price24hPcnt: "0.007" }] } });
    }
    if (url.includes("api.binance.com/api/v3/ticker/24hr")) return json({ lastPrice: "10", quoteVolume: "80000000", priceChangePercent: "1.2" });
    if (url.includes("coinbase.com/products/PRC-USD/stats")) return json({ last: "10.01", open: "9.9", volume: "6993006.993" });
    if (url.includes("kraken.com/0/public/AssetPairs")) return json({ result: { PRCUSD: { base: "PRC", quote: "USD", wsname: "PRC/USD", status: "online" } } });
    if (url.includes("kucoin.com/api/v1/market/stats")) return json({ data: { last: "10.05", changeRate: "0.006", volValue: "40000000" } });
    if (url.includes("gateio.ws/api/v4/spot/tickers")) return json([{ last: "10.06", quote_volume: "30000000", change_percentage: "0.5" }]);
    if (url.includes("mexc.com/api/v3/ticker/price")) return json({ price: String(movingPrice + 0.05) });
    if (url.includes("mexc.com/api/v3/ticker/24hr")) return json({ lastPrice: "10.07", quoteVolume: "20000000", priceChangePercent: "0.4" });
    return json({ error: "not found" }, 404);
  };

  try {
    const first = await getLiveMarketPrice("PRC");
    assert.ok(first.price > 10 && first.price < 10.05);
    assert.ok(first.sourceCount >= 3);
    assert.ok(requestedUrls.some((url) => url.includes("/ticker/price")));
    assert.ok(requestedUrls.every((url) => !url.includes("bookTicker")));
    assert.ok(requestedUrls.every((url) => !/\/depth\?|\/book\?|orderbook\/level2|order_book/.test(url)));

    await new Promise((resolve) => setTimeout(resolve, MARKET_AGGREGATOR_CONSTANTS.livePriceCacheMs + 20));
    movingPrice = 10.25;
    const second = await getLiveMarketPrice("PRC");
    assert.ok(second.price > first.price + 0.2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("uses the latest trade instead of the bid-ask midpoint", async () => {
  const originalFetch = globalThis.fetch;
  const json = (value, status = 200) => new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });

  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("coinbase.com/products/LAST-USD/stats")) {
      return json({ last: "10", open: "9.8", volume: "1000000" });
    }
    if (url.includes("coinbase.com/products/LAST-USD/ticker")) {
      return json({ price: "11", bid: "9", ask: "12" });
    }
    return json({ error: "not found" }, 404);
  };

  try {
    const result = await getLiveMarketPrice("LAST");
    assert.equal(result.price, 11);
    assert.deepEqual(result.sourceIds, ["coinbase"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rejects a disconnected exchange from the continuous live price", () => {
  const consolidated = consolidateLivePriceSamples([
    { price: 100, venue: venue("binance", 1) },
    { price: 100.02, venue: venue("coinbase", 1) },
    { price: 100.01, venue: venue("kraken", 1) },
    { price: 150, venue: venue("mexc", 1) },
  ]);

  assert.ok(consolidated);
  assert.equal(consolidated.price, 100.01);
  assert.equal(consolidated.sourceCount, 3);
  assert.deepEqual(consolidated.sourceNames, ["binance", "coinbase", "kraken"]);
});

test("uses the trusted venue when the first two live prices are disconnected", () => {
  const consolidated = consolidateLivePriceSamples([
    { price: 150, venue: venue("coinbase", 1) },
    { price: 100, venue: venue("binance", 1) },
  ]);

  assert.equal(consolidated?.price, 100);
  assert.deepEqual(consolidated?.sourceIds, ["binance"]);
});

test("keeps the previously verified venue set while it remains available", () => {
  const consolidated = consolidateLivePriceSamples([
    { price: 100.1, venue: venue("binance", 1) },
    { price: 100.2, venue: venue("kraken", 1) },
    { price: 100.8, venue: venue("coinbase", 1) },
  ], { price: 100, sourceIds: ["binance", "kraken"] });

  assert.ok(consolidated);
  assert.equal(consolidated.price, 100.15);
  assert.deepEqual(consolidated.sourceIds, ["binance", "kraken"]);
});

test("rejects an abrupt source-switch jump but accepts a victory-sized move", () => {
  assert.equal(consolidateLivePriceSamples([
    { price: 104, venue: venue("gate", 1) },
  ], { price: 100, sourceIds: ["binance"] }), undefined);

  const valid = consolidateLivePriceSamples([
    { price: 100.4, venue: venue("gate", 1) },
  ], { price: 100, sourceIds: ["binance"] });
  assert.equal(valid?.price, 100.4);
});

test("detects adaptive multi-exchange walls and ignores distant liquidity", () => {
  const makeWallSnapshot = (id, wallBidQuantity, wallAskQuantity) => ({
    ...venue(id, 20_000_000, 100),
    selected: true,
    live: true,
    bids: [
      [99.95, 10],
      [99.9, 10],
      [99.85, 10],
      [99.8, 10],
      [99.5, wallBidQuantity],
      ...(id === "binance" ? [[99.7, 300], [96.5, 100_000]] : []),
    ],
    asks: [
      [100.05, 10],
      [100.1, 10],
      [100.15, 10],
      [100.2, 10],
      [100.5, wallAskQuantity],
      ...(id === "binance" ? [[100.3, 300], [103.5, 100_000]] : []),
    ],
  });

  const aggregate = aggregateVenueSnapshots([
    makeWallSnapshot("binance", 200, 180),
    makeWallSnapshot("coinbase", 150, 140),
    makeWallSnapshot("kraken", 100, 90),
  ]);

  assert.ok(aggregate?.buyWall);
  assert.ok(aggregate?.sellWall);
  assert.ok(Math.abs(aggregate.buyWall.price - 99.5) < 0.06);
  assert.ok(Math.abs(aggregate.sellWall.price - 100.5) < 0.06);
  assert.equal(aggregate.buyWall.venueCount, 3);
  assert.equal(aggregate.sellWall.venueCount, 3);
  assert.ok(aggregate.buyWall.strength > 5);
  assert.ok(aggregate.sellWall.strength > 5);
  assert.ok(aggregate.buyWall.distancePercent < 2.5);
  assert.ok(aggregate.sellWall.distancePercent < 2.5);
});

test("rewards walls that persist across refreshes", () => {
  const originalNow = Date.now;
  let now = 2_000_000_000_000;
  Date.now = () => now;
  const snapshots = [
    {
      ...venue("binance", 30_000_000, 100),
      selected: true,
      live: true,
      bids: [[99.95, 10], [99.9, 10], [99.5, 250]],
      asks: [[100.05, 10], [100.1, 10], [100.5, 250]],
    },
    {
      ...venue("coinbase", 20_000_000, 100),
      selected: true,
      live: true,
      bids: [[99.95, 10], [99.9, 10], [99.5, 200]],
      asks: [[100.05, 10], [100.1, 10], [100.5, 200]],
    },
  ];

  try {
    const first = aggregateVenueSnapshots(snapshots, "PERSISTTEST");
    now += 12_000;
    const second = aggregateVenueSnapshots(snapshots, "PERSISTTEST");
    assert.ok(first?.buyWall && second?.buyWall);
    assert.ok(second.buyWall.persistenceSeconds >= 12);
    assert.ok(second.buyWall.score > first.buyWall.score);
  } finally {
    Date.now = originalNow;
  }
});
