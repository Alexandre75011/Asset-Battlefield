import assert from "node:assert/strict";
import test from "node:test";

import { GET as searchAssets } from "../app/api/assets/search/route.ts";
import { GET as proxyLogo } from "../app/api/assets/logo/route.ts";

test("falls back to CoinPaprika metadata when CoinGecko is unavailable", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("api.coingecko.com")) {
      return new Response(null, { status: 429 });
    }
    if (url.includes("api.coinpaprika.com")) {
      return Response.json({
        currencies: [{ id: "link-chainlink", is_active: true, name: "Chainlink", rank: 14, symbol: "LINK" }],
      });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const response = await searchAssets(new Request("https://example.test/api/assets/search?q=chainlink"));
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.results[0].symbol, "LINK");
  assert.equal(payload.results[0].logoUrl, "https://static.coinpaprika.com/coin/link-chainlink/logo.png");
});

test("deduplicates providers while keeping the fallback logo", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("api.coingecko.com")) {
      return Response.json({
        coins: [{ id: "chainlink", market_cap_rank: 14, name: "Chainlink", symbol: "link" }],
      });
    }
    if (url.includes("api.coinpaprika.com")) {
      return Response.json({
        currencies: [{ id: "link-chainlink", is_active: true, name: "Chainlink", rank: 14, symbol: "LINK" }],
      });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const response = await searchAssets(new Request("https://example.test/api/assets/search?q=chainlink-dedupe"));
  const payload = await response.json();
  const chainlinkResults = payload.results.filter((result) => result.symbol === "LINK" && result.name === "Chainlink");

  assert.equal(chainlinkResults.length, 1);
  assert.equal(chainlinkResults[0].coinId, "chainlink");
  assert.equal(chainlinkResults[0].logoUrl, "https://static.coinpaprika.com/coin/link-chainlink/logo.png");
});

test("the logo proxy accepts CoinPaprika images", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  globalThis.fetch = async (input) => {
    assert.equal(String(input), "https://static.coinpaprika.com/coin/link-chainlink/logo.png");
    return new Response(new Uint8Array([137, 80, 78, 71]), {
      headers: { "Content-Type": "image/png" },
    });
  };

  const source = encodeURIComponent("https://static.coinpaprika.com/coin/link-chainlink/logo.png");
  const response = await proxyLogo(new Request(`https://example.test/api/assets/logo?src=${source}`));

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
});
