type AssetSearchResult = {
  coinId: string;
  logoUrl?: string;
  marketCapRank: number | null;
  name: string;
  symbol: string;
};

const KNOWN_LOGO_URLS: Record<string, string> = {
  BTC: "https://coin-images.coingecko.com/coins/images/1/large/bitcoin.png",
  DOGE: "https://coin-images.coingecko.com/coins/images/5/large/dogecoin.png",
  ETH: "https://coin-images.coingecko.com/coins/images/279/large/ethereum.png",
  IOTX: "/iotex-logo.png",
  SOL: "https://coin-images.coingecko.com/coins/images/4128/large/solana.png",
  XRP: "https://coin-images.coingecko.com/coins/images/44/large/xrp-symbol-white-128.png",
};

const POPULAR_ASSETS: AssetSearchResult[] = [
  { coinId: "iotex", logoUrl: KNOWN_LOGO_URLS.IOTX, name: "IoTeX", symbol: "IOTX", marketCapRank: null },
  { coinId: "bitcoin", logoUrl: KNOWN_LOGO_URLS.BTC, name: "Bitcoin", symbol: "BTC", marketCapRank: 1 },
  { coinId: "ethereum", logoUrl: KNOWN_LOGO_URLS.ETH, name: "Ethereum", symbol: "ETH", marketCapRank: 2 },
  { coinId: "solana", logoUrl: KNOWN_LOGO_URLS.SOL, name: "Solana", symbol: "SOL", marketCapRank: 5 },
  { coinId: "ripple", logoUrl: KNOWN_LOGO_URLS.XRP, name: "XRP", symbol: "XRP", marketCapRank: 4 },
  { coinId: "dogecoin", logoUrl: KNOWN_LOGO_URLS.DOGE, name: "Dogecoin", symbol: "DOGE", marketCapRank: 9 },
  { coinId: "chainlink", name: "Chainlink", symbol: "LINK", marketCapRank: 14 },
  { coinId: "avalanche-2", name: "Avalanche", symbol: "AVAX", marketCapRank: 18 },
  { coinId: "cardano", name: "Cardano", symbol: "ADA", marketCapRank: 12 },
  { coinId: "sui", name: "Sui", symbol: "SUI", marketCapRank: 21 },
];

const ALLOWED_LOGO_HOSTS = new Set([
  "assets.coingecko.com",
  "coin-images.coingecko.com",
  "static.coinpaprika.com",
  "static.coingecko.com",
]);

const SEARCH_CACHE_TTL_MS = 30 * 60 * 1_000;
const searchCache = new Map<string, { expiresAt: number; results: AssetSearchResult[] }>();

function directSymbolResult(query: string): AssetSearchResult | undefined {
  const symbol = query.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!symbol || symbol.length > 16 || query.includes(" ")) return undefined;
  return {
    coinId: symbol.toLowerCase(),
    logoUrl: KNOWN_LOGO_URLS[symbol],
    name: symbol,
    symbol,
    marketCapRank: null,
  };
}

function uniqueResults(results: AssetSearchResult[]) {
  const merged = new Map<string, AssetSearchResult>();
  results.forEach((result) => {
    const key = `${result.symbol}:${result.name}`.toLowerCase();
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, result);
      return;
    }
    merged.set(key, {
      ...existing,
      logoUrl: result.logoUrl || existing.logoUrl,
      marketCapRank: result.marketCapRank ?? existing.marketCapRank,
    });
  });
  return [...merged.values()];
}

function safeExternalLogoUrl(value: unknown) {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return undefined;
    if (!ALLOWED_LOGO_HOSTS.has(url.hostname)) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

function coinGeckoHeaders(): Record<string, string> {
  const runtimeProcess = (globalThis as typeof globalThis & {
    process?: { env?: Record<string, string | undefined> };
  }).process;
  const apiKey = runtimeProcess?.env?.COINGECKO_DEMO_API_KEY?.trim();
  const headers: Record<string, string> = { Accept: "application/json" };
  if (apiKey) headers["x-cg-demo-api-key"] = apiKey;
  return headers;
}

async function searchCoinGecko(query: string): Promise<AssetSearchResult[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4_500);
  try {
    const response = await fetch(
      `https://api.coingecko.com/api/v3/search?query=${encodeURIComponent(query)}`,
      {
        headers: coinGeckoHeaders(),
        signal: controller.signal,
      },
    );
    if (!response.ok) return [];
    const payload = (await response.json()) as {
      coins?: Array<{
        id?: string;
        large?: string;
        market_cap_rank?: number | null;
        name?: string;
        symbol?: string;
        thumb?: string;
      }>;
    };
    return (payload.coins ?? []).flatMap((coin) => {
      const symbol = String(coin.symbol ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      const name = String(coin.name ?? "").trim();
      const coinId = String(coin.id ?? "").trim();
      return symbol && name && coinId
        ? [{
            coinId,
            logoUrl: safeExternalLogoUrl(coin.large) ?? safeExternalLogoUrl(coin.thumb),
            name,
            symbol,
            marketCapRank: coin.market_cap_rank ?? null,
          }]
        : [];
    });
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

async function searchCoinPaprika(query: string): Promise<AssetSearchResult[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4_500);
  try {
    const response = await fetch(
      `https://api.coinpaprika.com/v1/search?q=${encodeURIComponent(query)}&c=currencies&limit=12`,
      {
        headers: { Accept: "application/json" },
        signal: controller.signal,
      },
    );
    if (!response.ok) return [];
    const payload = (await response.json()) as {
      currencies?: Array<{
        id?: string;
        is_active?: boolean;
        name?: string;
        rank?: number | null;
        symbol?: string;
      }>;
    };
    return (payload.currencies ?? []).flatMap((coin) => {
      const symbol = String(coin.symbol ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      const name = String(coin.name ?? "").trim();
      const coinId = String(coin.id ?? "").trim().toLowerCase();
      const validCoinId = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(coinId);
      return symbol && name && validCoinId && coin.is_active !== false
        ? [{
            coinId,
            logoUrl: safeExternalLogoUrl(`https://static.coinpaprika.com/coin/${coinId}/logo.png`),
            name,
            symbol,
            marketCapRank: typeof coin.rank === "number" && coin.rank > 0 ? coin.rank : null,
          }]
        : [];
    });
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

function rankResults(results: AssetSearchResult[], query: string) {
  const normalized = query.trim().toLowerCase();
  const symbol = query.trim().toUpperCase();
  return [...results].sort((left, right) => {
    const leftExactSymbol = left.symbol === symbol ? 1 : 0;
    const rightExactSymbol = right.symbol === symbol ? 1 : 0;
    if (leftExactSymbol !== rightExactSymbol) return rightExactSymbol - leftExactSymbol;

    const leftExactName = left.name.toLowerCase() === normalized ? 1 : 0;
    const rightExactName = right.name.toLowerCase() === normalized ? 1 : 0;
    if (leftExactName !== rightExactName) return rightExactName - leftExactName;

    const leftRank = left.marketCapRank ?? Number.MAX_SAFE_INTEGER;
    const rightRank = right.marketCapRank ?? Number.MAX_SAFE_INTEGER;
    return leftRank - rightRank;
  });
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, 60);
  if (query.length < 2) return Response.json({ results: [] });

  const cacheKey = query.toLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return Response.json(
      { results: cached.results },
      { headers: { "Cache-Control": "public, max-age=300, stale-while-revalidate=1800", "X-Asset-Search-Cache": "HIT" } },
    );
  }

  const normalizedQuery = query.toLowerCase();
  const localMatches = POPULAR_ASSETS.filter(
    (asset) =>
      asset.symbol.toLowerCase().includes(normalizedQuery) ||
      asset.name.toLowerCase().includes(normalizedQuery),
  );

  const [coinGeckoMatches, coinPaprikaMatches] = await Promise.all([
    searchCoinGecko(query),
    searchCoinPaprika(query),
  ]);
  const remoteMatches = [...coinGeckoMatches, ...coinPaprikaMatches];
  const direct = directSymbolResult(query);
  const discoveredResults = [...localMatches, ...remoteMatches];
  const results = rankResults(uniqueResults([
    ...discoveredResults,
    ...(direct && discoveredResults.length === 0 ? [direct] : []),
  ]), query).slice(0, 8);

  const cacheable = remoteMatches.length > 0 || results.every((result) => Boolean(result.logoUrl));
  if (cacheable) {
    searchCache.set(cacheKey, {
      expiresAt: Date.now() + SEARCH_CACHE_TTL_MS,
      results,
    });
  }

  return Response.json(
    { results },
    {
      headers: {
        "Cache-Control": cacheable
          ? "public, max-age=300, stale-while-revalidate=1800"
          : "no-store",
        "X-Asset-Search-Cache": "MISS",
      },
    },
  );
}
