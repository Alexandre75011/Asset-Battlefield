export type DepthLevel = [number, number];

export type VenueId =
  | "binance"
  | "coinbase"
  | "kraken"
  | "okx"
  | "bybit"
  | "kucoin"
  | "gate"
  | "mexc";

export type VenueMarket = {
  id: VenueId;
  name: string;
  pair: string;
  quote: string;
  volume24hUsd: number;
  lastPrice: number;
  change24h: number;
  selected: boolean;
  live: boolean;
};

export type VenueSnapshot = VenueMarket & {
  bids: DepthLevel[];
  asks: DepthLevel[];
};

export type WallMetric = {
  price: number;
  notional: number;
  strength: number;
  score: number;
  venueCount: number;
  persistenceSeconds: number;
  distancePercent: number;
};

export type AggregatedMarket = {
  price: number;
  change24h: number;
  volume24hUsd: number;
  bids: DepthLevel[];
  asks: DepthLevel[];
  buyWall: WallMetric | null;
  sellWall: WallMetric | null;
  acceptedVenueIds: VenueId[];
};

export type MarketDiscovery = {
  symbol: string;
  venues: VenueMarket[];
  selectedVenues: VenueMarket[];
  aggregate: AggregatedMarket | null;
  liveVenueCount: number;
  scannedVenueCount: number;
  latencyMs: number;
  updatedAt: number;
};

export type LiveMarketPrice = {
  symbol: string;
  price: number;
  change24h: number;
  sourceCount: number;
  sourceIds: VenueId[];
  sourceNames: string[];
  latencyMs: number;
  updatedAt: number;
};

type DiscoveredVenue = Omit<VenueMarket, "selected" | "live">;

const QUOTES = ["USDT", "USD", "USDC"] as const;
const TOP_BOOK_COUNT = 5;
const BITCOIN_SPOT_BOOK_COUNT = 3;
const DEFAULT_BOOK_LIMIT = 60;
const BITCOIN_BOOK_LIMIT = 500;
const DEFAULT_AGGREGATED_LEVEL_LIMIT = 80;
const BITCOIN_AGGREGATED_LEVEL_LIMIT = 160;
const BITCOIN_WALL_BUCKET_USD = 50;
const WALL_BUCKET_RATIO = 0.0005;
const WALL_MAX_DISTANCE_RATIO = 0.025;
const WALL_PROXIMITY_DECAY_RATIO = 0.01;
const WALL_PERSISTENCE_TARGET_MS = 24_000;
const WALL_PERSISTENCE_GAP_MS = 12_000;
const WALL_HISTORY_TTL_MS = 90_000;
const OUTLIER_LIMIT = 0.06;
const REQUEST_TIMEOUT_MS = 5_500;
const VENUE_DISCOVERY_DEADLINE_MS = 6_500;
const BOOK_DEADLINE_MS = 6_000;
const DISCOVERY_CACHE_MS = 90_000;
const LIVE_PRICE_DEADLINE_MS = 4_500;
const LIVE_PRICE_SETTLE_AFTER_FIRST_MS = 450;
const LIVE_PRICE_MAX_STEP_RATIO = 0.03;
const LIVE_PRICE_CONTINUITY_TTL_MS = 30_000;
const LIVE_PRICE_CACHE_MS = 750;

const VENUE_NAMES: Record<VenueId, string> = {
  binance: "Binance",
  coinbase: "Coinbase",
  kraken: "Kraken",
  okx: "OKX",
  bybit: "Bybit",
  kucoin: "KuCoin",
  gate: "Gate.io",
  mexc: "MEXC",
};

const VENUE_TIE_BREAK: VenueId[] = [
  "binance",
  "coinbase",
  "kraken",
  "okx",
  "bybit",
  "kucoin",
  "gate",
  "mexc",
];

const LIVE_PRICE_FALLBACK_ORDER: VenueId[] = [
  "binance",
  "kraken",
  "coinbase",
  "okx",
  "bybit",
  "kucoin",
  "gate",
  "mexc",
];

const discoveryCache = new Map<string, { expiresAt: number; venues: DiscoveredVenue[] }>();
const discoveryInFlight = new Map<string, Promise<DiscoveredVenue[]>>();
const marketCache = new Map<string, { expiresAt: number; value: MarketDiscovery }>();
const livePriceCache = new Map<string, { expiresAt: number; value: LiveMarketPrice }>();
const livePriceContinuity = new Map<string, {
  price: number;
  sourceIds: VenueId[];
  updatedAt: number;
}>();
const wallHistory = new Map<string, { firstSeenAt: number; lastSeenAt: number }>();
let krakenPairsCache: { expiresAt: number; pairs: KrakenPair[] } | undefined;

type KrakenPair = {
  base: string;
  quote: string;
  pair: string;
  status: string;
};

function finiteNumber(value: unknown, fallback = 0) {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function isBitcoinSymbol(symbol: string) {
  return symbol.trim().toUpperCase() === "BTC";
}

function isBitcoinSpotVenue(venue: Pick<DiscoveredVenue, "id" | "pair">) {
  const pair = venue.pair.toUpperCase();
  return (
    (venue.id === "binance" && pair === "BTCUSDT") ||
    (venue.id === "coinbase" && pair === "BTC-USD") ||
    (venue.id === "kraken" && (pair === "XBT/USD" || pair === "BTC/USD" || pair.includes("XBTUSD")))
  );
}

function bookLimitForVenue(venue: DiscoveredVenue) {
  return isBitcoinSpotVenue(venue) ? BITCOIN_BOOK_LIMIT : DEFAULT_BOOK_LIMIT;
}

function aggregateLimitForSnapshots(snapshots: VenueSnapshot[]) {
  return snapshots.some(isBitcoinSpotVenue)
    ? BITCOIN_AGGREGATED_LEVEL_LIMIT
    : DEFAULT_AGGREGATED_LEVEL_LIMIT;
}

function wallBucketSizeForSnapshots(snapshots: VenueSnapshot[]) {
  return snapshots.some(isBitcoinSpotVenue) ? BITCOIN_WALL_BUCKET_USD : 0;
}

function median(values: number[]) {
  if (!values.length) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function normalizeLevels(levels: unknown, limit = 20): DepthLevel[] {
  if (!Array.isArray(levels)) return [];
  return levels
    .flatMap((level) => {
      if (!Array.isArray(level) || level.length < 2) return [];
      const price = finiteNumber(level[0]);
      const quantity = finiteNumber(level[1]);
      return price > 0 && quantity > 0 ? [[price, quantity] as DepthLevel] : [];
    })
    .slice(0, limit);
}

async function fetchJson<T>(url: string): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      cache: "no-store",
      headers: { Accept: "application/json", "User-Agent": "MarketBattlefield/1.0" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Market request failed (${response.status})`);
    return (await response.json()) as T;
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveWithin<T>(promise: Promise<T>, deadlineMs: number): Promise<T | undefined> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>((resolve) => {
        timeout = setTimeout(() => resolve(undefined), deadlineMs);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function createVenue(
  id: VenueId,
  pair: string,
  quote: string,
  lastPrice: unknown,
  volume24hUsd: unknown,
  change24h: unknown,
): DiscoveredVenue | undefined {
  const price = finiteNumber(lastPrice);
  if (price <= 0) return undefined;
  return {
    id,
    name: VENUE_NAMES[id],
    pair,
    quote,
    lastPrice: price,
    volume24hUsd: Math.max(0, finiteNumber(volume24hUsd)),
    change24h: finiteNumber(change24h),
  };
}

function lastTradeOrMidpoint(lastValue: unknown, bidValue: unknown, askValue: unknown) {
  const last = finiteNumber(lastValue);
  if (last > 0) return last;
  const bid = finiteNumber(bidValue);
  const ask = finiteNumber(askValue);
  if (bid > 0 && ask > 0 && ask >= bid) return (bid + ask) / 2;
  return bid > 0 ? bid : ask;
}

export function consolidateLivePriceSamples(
  samples: Array<{ price: number; venue: Pick<DiscoveredVenue, "id" | "name" | "change24h"> }>,
  previous?: { price: number; sourceIds?: VenueId[] },
) {
  const live = samples.filter((sample) => Number.isFinite(sample.price) && sample.price > 0);
  if (!live.length) return undefined;
  const continuous = previous?.price && previous.price > 0
    ? live.filter(
        (sample) =>
          Math.abs(sample.price - previous.price) / previous.price <= LIVE_PRICE_MAX_STEP_RATIO,
      )
    : live;
  if (!continuous.length) return undefined;
  const anchor = median(continuous.map((sample) => sample.price));
  const accepted = continuous.filter(
    (sample) => Math.abs(sample.price - anchor) / Math.max(anchor, Number.EPSILON) <= OUTLIER_LIMIT,
  );
  const aligned = accepted.length
    ? accepted
    : [...continuous]
        .sort(
          (left, right) =>
            LIVE_PRICE_FALLBACK_ORDER.indexOf(left.venue.id) -
            LIVE_PRICE_FALLBACK_ORDER.indexOf(right.venue.id),
        )
        .slice(0, 1);
  const previousSources = new Set(previous?.sourceIds ?? []);
  const stableSources = aligned.filter((sample) => previousSources.has(sample.venue.id));
  const usable = [...(stableSources.length ? stableSources : aligned)].sort(
    (left, right) =>
      VENUE_TIE_BREAK.indexOf(left.venue.id) - VENUE_TIE_BREAK.indexOf(right.venue.id),
  );
  const changes = usable.map((sample) => sample.venue.change24h).filter(Number.isFinite);
  return {
    price: median(usable.map((sample) => sample.price)),
    change24h: changes.length ? median(changes) : 0,
    sourceCount: usable.length,
    sourceIds: usable.map((sample) => sample.venue.id),
    sourceNames: usable.map((sample) => sample.venue.name),
  };
}

async function refreshVenuePrice(venue: DiscoveredVenue) {
  let price = 0;
  switch (venue.id) {
    case "binance": {
      const ticker = await fetchJson<{ price?: string }>(
        `https://api.binance.com/api/v3/ticker/price?symbol=${venue.pair}`,
      );
      price = finiteNumber(ticker.price);
      break;
    }
    case "coinbase": {
      const ticker = await fetchJson<{ price?: string; bid?: string; ask?: string }>(
        `https://api.exchange.coinbase.com/products/${venue.pair}/ticker`,
      );
      price = lastTradeOrMidpoint(ticker.price, ticker.bid, ticker.ask);
      break;
    }
    case "kraken": {
      const payload = await fetchJson<{
        result?: Record<string, { c?: string[]; b?: string[]; a?: string[] }>;
      }>(`https://api.kraken.com/0/public/Ticker?pair=${encodeURIComponent(venue.pair)}&assetVersion=1`);
      const ticker = Object.values(payload.result ?? {})[0];
      price = lastTradeOrMidpoint(ticker?.c?.[0], ticker?.b?.[0], ticker?.a?.[0]);
      break;
    }
    case "okx": {
      const payload = await fetchJson<{
        data?: Array<{ last?: string; bidPx?: string; askPx?: string }>;
      }>(`https://www.okx.com/api/v5/market/ticker?instId=${venue.pair}`);
      const ticker = payload.data?.[0];
      price = lastTradeOrMidpoint(ticker?.last, ticker?.bidPx, ticker?.askPx);
      break;
    }
    case "bybit": {
      const payload = await fetchJson<{
        result?: { list?: Array<{ lastPrice?: string; bid1Price?: string; ask1Price?: string }> };
      }>(`https://api.bybit.com/v5/market/tickers?category=spot&symbol=${venue.pair}`);
      const ticker = payload.result?.list?.[0];
      price = lastTradeOrMidpoint(ticker?.lastPrice, ticker?.bid1Price, ticker?.ask1Price);
      break;
    }
    case "kucoin": {
      const payload = await fetchJson<{
        data?: { price?: string; bestBid?: string; bestAsk?: string };
      }>(`https://api.kucoin.com/api/v1/market/orderbook/level1?symbol=${venue.pair}`);
      price = lastTradeOrMidpoint(payload.data?.price, payload.data?.bestBid, payload.data?.bestAsk);
      break;
    }
    case "gate": {
      const payload = await fetchJson<Array<{
        last?: string;
        highest_bid?: string;
        lowest_ask?: string;
      }>>(`https://api.gateio.ws/api/v4/spot/tickers?currency_pair=${venue.pair}`);
      const ticker = payload[0];
      price = lastTradeOrMidpoint(ticker?.last, ticker?.highest_bid, ticker?.lowest_ask);
      break;
    }
    case "mexc": {
      const ticker = await fetchJson<{ price?: string }>(
        `https://api.mexc.com/api/v3/ticker/price?symbol=${venue.pair}`,
      );
      price = finiteNumber(ticker.price);
      break;
    }
  }
  return price > 0 && Number.isFinite(price) ? { venue, price } : undefined;
}

async function discoverBinance(symbol: string) {
  for (const quote of QUOTES) {
    const pair = `${symbol}${quote}`;
    try {
      const ticker = await fetchJson<{
        lastPrice?: string;
        priceChangePercent?: string;
        quoteVolume?: string;
      }>(`https://api.binance.com/api/v3/ticker/24hr?symbol=${pair}`);
      const venue = createVenue(
        "binance",
        pair,
        quote,
        ticker.lastPrice,
        ticker.quoteVolume,
        ticker.priceChangePercent,
      );
      if (venue) return venue;
    } catch {
      // Try the next USD-like quote.
    }
  }
}

async function discoverCoinbase(symbol: string) {
  for (const quote of ["USD", "USDC", "USDT"] as const) {
    const pair = `${symbol}-${quote}`;
    try {
      const stats = await fetchJson<{ last?: string; open?: string; volume?: string }>(
        `https://api.exchange.coinbase.com/products/${pair}/stats`,
      );
      const price = finiteNumber(stats.last);
      const open = finiteNumber(stats.open);
      const venue = createVenue(
        "coinbase",
        pair,
        quote,
        price,
        finiteNumber(stats.volume) * price,
        open > 0 ? ((price - open) / open) * 100 : 0,
      );
      if (venue) return venue;
    } catch {
      // Try the next USD-like quote.
    }
  }
}

async function getKrakenPairs() {
  if (krakenPairsCache && krakenPairsCache.expiresAt > Date.now()) {
    return krakenPairsCache.pairs;
  }
  const payload = await fetchJson<{
    result?: Record<string, { base?: string; quote?: string; status?: string; wsname?: string }>;
  }>("https://api.kraken.com/0/public/AssetPairs?assetVersion=1");
  const pairs = Object.entries(payload.result ?? {}).flatMap(([key, value]) => {
    const pair = value.wsname || key;
    const [pairBase, pairQuote] = pair.split("/");
    const base = String(value.base || pairBase || "").toUpperCase();
    const quote = String(value.quote || pairQuote || "").toUpperCase();
    return base && quote ? [{ base, quote, pair, status: value.status || "online" }] : [];
  });
  krakenPairsCache = { expiresAt: Date.now() + 10 * 60_000, pairs };
  return pairs;
}

async function discoverKraken(symbol: string) {
  try {
    const canonicalSymbol = symbol === "BTC" ? "BTC" : symbol;
    const pairs = await getKrakenPairs();
    const market = pairs
      .filter(
        (pair) =>
          (pair.base === canonicalSymbol || (canonicalSymbol === "BTC" && pair.base === "XBT")) &&
          QUOTES.includes(pair.quote as (typeof QUOTES)[number]) &&
          pair.status !== "cancel_only" &&
          pair.status !== "post_only",
      )
      .sort((left, right) => QUOTES.indexOf(left.quote as (typeof QUOTES)[number]) - QUOTES.indexOf(right.quote as (typeof QUOTES)[number]))[0];
    if (!market) return undefined;
    const tickerPayload = await fetchJson<{
      result?: Record<string, { c?: string[]; o?: string; v?: string[] }>;
    }>(`https://api.kraken.com/0/public/Ticker?pair=${encodeURIComponent(market.pair)}&assetVersion=1`);
    const ticker = Object.values(tickerPayload.result ?? {})[0];
    const price = finiteNumber(ticker?.c?.[0]);
    const open = finiteNumber(ticker?.o);
    return createVenue(
      "kraken",
      market.pair,
      market.quote,
      price,
      finiteNumber(ticker?.v?.[1]) * price,
      open > 0 ? ((price - open) / open) * 100 : 0,
    );
  } catch {
    return undefined;
  }
}

async function discoverOkx(symbol: string) {
  for (const quote of ["USDT", "USDC", "USD"] as const) {
    const pair = `${symbol}-${quote}`;
    try {
      const payload = await fetchJson<{
        code?: string;
        data?: Array<{ last?: string; open24h?: string; volCcy24h?: string }>;
      }>(`https://www.okx.com/api/v5/market/ticker?instId=${pair}`);
      const ticker = payload.data?.[0];
      const price = finiteNumber(ticker?.last);
      const open = finiteNumber(ticker?.open24h);
      const venue = createVenue(
        "okx",
        pair,
        quote,
        price,
        ticker?.volCcy24h,
        open > 0 ? ((price - open) / open) * 100 : 0,
      );
      if (venue) return venue;
    } catch {
      // Try the next USD-like quote.
    }
  }
}

async function discoverBybit(symbol: string) {
  for (const quote of ["USDT", "USDC"] as const) {
    const pair = `${symbol}${quote}`;
    try {
      const payload = await fetchJson<{
        retCode?: number;
        result?: { list?: Array<{ lastPrice?: string; turnover24h?: string; price24hPcnt?: string }> };
      }>(`https://api.bybit.com/v5/market/tickers?category=spot&symbol=${pair}`);
      const ticker = payload.result?.list?.[0];
      const venue = createVenue(
        "bybit",
        pair,
        quote,
        ticker?.lastPrice,
        ticker?.turnover24h,
        finiteNumber(ticker?.price24hPcnt) * 100,
      );
      if (venue) return venue;
    } catch {
      // Try the next USD-like quote.
    }
  }
}

async function discoverKucoin(symbol: string) {
  for (const quote of ["USDT", "USDC"] as const) {
    const pair = `${symbol}-${quote}`;
    try {
      const payload = await fetchJson<{
        code?: string;
        data?: { last?: string; changeRate?: string; volValue?: string };
      }>(`https://api.kucoin.com/api/v1/market/stats?symbol=${pair}`);
      const venue = createVenue(
        "kucoin",
        pair,
        quote,
        payload.data?.last,
        payload.data?.volValue,
        finiteNumber(payload.data?.changeRate) * 100,
      );
      if (venue) return venue;
    } catch {
      // Try the next USD-like quote.
    }
  }
}

async function discoverGate(symbol: string) {
  for (const quote of ["USDT", "USDC"] as const) {
    const pair = `${symbol}_${quote}`;
    try {
      const payload = await fetchJson<Array<{
        last?: string;
        quote_volume?: string;
        change_percentage?: string;
      }>>(`https://api.gateio.ws/api/v4/spot/tickers?currency_pair=${pair}`);
      const ticker = payload[0];
      const venue = createVenue(
        "gate",
        pair,
        quote,
        ticker?.last,
        ticker?.quote_volume,
        ticker?.change_percentage,
      );
      if (venue) return venue;
    } catch {
      // Try the next USD-like quote.
    }
  }
}

async function discoverMexc(symbol: string) {
  for (const quote of ["USDT", "USDC"] as const) {
    const pair = `${symbol}${quote}`;
    try {
      const ticker = await fetchJson<{
        lastPrice?: string;
        priceChangePercent?: string;
        quoteVolume?: string;
      }>(`https://api.mexc.com/api/v3/ticker/24hr?symbol=${pair}`);
      const venue = createVenue(
        "mexc",
        pair,
        quote,
        ticker.lastPrice,
        ticker.quoteVolume,
        ticker.priceChangePercent,
      );
      if (venue) return venue;
    } catch {
      // Try the next USD-like quote.
    }
  }
}

const DISCOVERERS = [
  discoverBinance,
  discoverCoinbase,
  discoverKraken,
  discoverOkx,
  discoverBybit,
  discoverKucoin,
  discoverGate,
  discoverMexc,
] as const;

export function rankVenues(venues: DiscoveredVenue[]) {
  return [...venues].sort(
    (left, right) =>
      right.volume24hUsd - left.volume24hUsd ||
      VENUE_TIE_BREAK.indexOf(left.id) - VENUE_TIE_BREAK.indexOf(right.id),
  );
}

async function discoverBitcoinSpotVenues() {
  const cacheKey = "BTC:NEWHEDGE_SPOT";
  const cached = discoveryCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.venues;
  const pending = discoveryInFlight.get(cacheKey);
  if (pending) return pending;

  const request = (async () => {
    const settled = await Promise.all([
      resolveWithin(discoverBinance("BTC"), VENUE_DISCOVERY_DEADLINE_MS),
      resolveWithin(discoverCoinbase("BTC"), VENUE_DISCOVERY_DEADLINE_MS),
      resolveWithin(discoverKraken("BTC"), VENUE_DISCOVERY_DEADLINE_MS),
    ]);

    const venues = settled.flatMap((venue) => (venue ? [venue] : []));
    const ordered = ["binance", "coinbase", "kraken"].flatMap((id) =>
      venues.filter((venue) => venue.id === id),
    );
    discoveryCache.set(cacheKey, { expiresAt: Date.now() + DISCOVERY_CACHE_MS, venues: ordered });
    return ordered;
  })();
  discoveryInFlight.set(cacheKey, request);
  try {
    return await request;
  } finally {
    if (discoveryInFlight.get(cacheKey) === request) discoveryInFlight.delete(cacheKey);
  }
}

async function discoverVenues(symbol: string) {
  if (isBitcoinSymbol(symbol)) return discoverBitcoinSpotVenues();

  const cached = discoveryCache.get(symbol);
  if (cached && cached.expiresAt > Date.now()) return cached.venues;
  const pending = discoveryInFlight.get(symbol);
  if (pending) return pending;
  const request = (async () => {
    const settled = await Promise.all(
      DISCOVERERS.map((discover) =>
        resolveWithin(discover(symbol), VENUE_DISCOVERY_DEADLINE_MS),
      ),
    );
    const venues = rankVenues(
      settled.flatMap((venue) => (venue ? [venue] : [])),
    );
    discoveryCache.set(symbol, { expiresAt: Date.now() + DISCOVERY_CACHE_MS, venues });
    return venues;
  })();
  discoveryInFlight.set(symbol, request);
  try {
    return await request;
  } finally {
    if (discoveryInFlight.get(symbol) === request) discoveryInFlight.delete(symbol);
  }
}

async function collectLivePriceSamples(selected: DiscoveredVenue[]) {
  const samples: Array<{ venue: DiscoveredVenue; price: number }> = [];
  let resolveFirst: (() => void) | undefined;
  const firstSample = new Promise<void>((resolve) => {
    resolveFirst = resolve;
  });
  const requests = selected.map(async (venue) => {
    const sample = await resolveWithin(refreshVenuePrice(venue), LIVE_PRICE_DEADLINE_MS);
    if (sample) {
      samples.push(sample);
      resolveFirst?.();
    }
  });
  const allSettled = Promise.all(requests);
  await Promise.race([
    allSettled,
    firstSample.then(
      () => new Promise<void>((resolve) => setTimeout(resolve, LIVE_PRICE_SETTLE_AFTER_FIRST_MS)),
    ),
  ]);
  return [...samples];
}

async function fetchBook(venue: DiscoveredVenue): Promise<DepthLevel[][]> {
  const limit = bookLimitForVenue(venue);
  switch (venue.id) {
    case "binance": {
      const payload = await fetchJson<{ bids?: unknown; asks?: unknown }>(
        `https://api.binance.com/api/v3/depth?symbol=${venue.pair}&limit=${limit}`,
      );
      return [normalizeLevels(payload.bids, limit), normalizeLevels(payload.asks, limit)];
    }
    case "coinbase": {
      const payload = await fetchJson<{ bids?: unknown; asks?: unknown }>(
        `https://api.exchange.coinbase.com/products/${venue.pair}/book?level=2`,
      );
      return [normalizeLevels(payload.bids, limit), normalizeLevels(payload.asks, limit)];
    }
    case "kraken": {
      const payload = await fetchJson<{ result?: Record<string, { bids?: unknown; asks?: unknown }> }>(
        `https://api.kraken.com/0/public/Depth?pair=${encodeURIComponent(venue.pair)}&count=${limit}&assetVersion=1`,
      );
      const book = Object.values(payload.result ?? {})[0];
      return [normalizeLevels(book?.bids, limit), normalizeLevels(book?.asks, limit)];
    }
    case "okx": {
      const payload = await fetchJson<{ data?: Array<{ bids?: unknown; asks?: unknown }> }>(
        `https://www.okx.com/api/v5/market/books?instId=${venue.pair}&sz=${Math.min(limit, 400)}`,
      );
      return [normalizeLevels(payload.data?.[0]?.bids, limit), normalizeLevels(payload.data?.[0]?.asks, limit)];
    }
    case "bybit": {
      const payload = await fetchJson<{ result?: { b?: unknown; a?: unknown } }>(
        `https://api.bybit.com/v5/market/orderbook?category=spot&symbol=${venue.pair}&limit=${Math.min(limit, 200)}`,
      );
      return [normalizeLevels(payload.result?.b, limit), normalizeLevels(payload.result?.a, limit)];
    }
    case "kucoin": {
      const endpoint = limit <= 20
        ? `https://api.kucoin.com/api/v1/market/orderbook/level2_20?symbol=${venue.pair}`
        : `https://api.kucoin.com/api/v1/market/orderbook/level2_100?symbol=${venue.pair}`;
      const payload = await fetchJson<{ data?: { bids?: unknown; asks?: unknown } }>(endpoint);
      return [normalizeLevels(payload.data?.bids, limit), normalizeLevels(payload.data?.asks, limit)];
    }
    case "gate": {
      const payload = await fetchJson<{ bids?: unknown; asks?: unknown }>(
        `https://api.gateio.ws/api/v4/spot/order_book?currency_pair=${venue.pair}&limit=${Math.min(limit, 100)}`,
      );
      return [normalizeLevels(payload.bids, limit), normalizeLevels(payload.asks, limit)];
    }
    case "mexc": {
      const payload = await fetchJson<{ bids?: unknown; asks?: unknown }>(
        `https://api.mexc.com/api/v3/depth?symbol=${venue.pair}&limit=${Math.min(limit, 100)}`,
      );
      return [normalizeLevels(payload.bids, limit), normalizeLevels(payload.asks, limit)];
    }
  }
}

async function refreshVenue(venue: DiscoveredVenue): Promise<VenueSnapshot> {
  const book = await fetchBook(venue);
  const bestBid = finiteNumber(book[0][0]?.[0]);
  const bestAsk = finiteNumber(book[1][0]?.[0]);
  const midpoint = bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : venue.lastPrice;
  return {
    ...venue,
    lastPrice: midpoint,
    selected: true,
    live: book[0].length > 0 && book[1].length > 0,
    bids: book[0],
    asks: book[1],
  };
}

type LiquidityBucket = {
  index: number;
  price: number;
  notional: number;
  venueIds: Set<VenueId>;
};

const WALL_LOG_STEP = Math.log1p(WALL_BUCKET_RATIO);

function wallBucketIndex(price: number, side: "bids" | "asks") {
  const rawIndex = Math.log(Math.max(price, Number.EPSILON)) / WALL_LOG_STEP;
  return side === "bids" ? Math.floor(rawIndex) : Math.ceil(rawIndex);
}

function wallBucketPrice(index: number) {
  return Math.exp(index * WALL_LOG_STEP);
}

function buildLiquidityBuckets(snapshots: VenueSnapshot[], side: "bids" | "asks") {
  const buckets = new Map<number, LiquidityBucket>();
  snapshots.forEach((snapshot) => {
    snapshot[side].forEach(([price, quantity]) => {
      if (!(price > 0) || !(quantity > 0)) return;
      const index = wallBucketIndex(price, side);
      const normalizedPrice = wallBucketPrice(index);
      if (!(normalizedPrice > 0) || !Number.isFinite(normalizedPrice)) return;
      const current = buckets.get(index) ?? {
        index,
        price: normalizedPrice,
        notional: 0,
        venueIds: new Set<VenueId>(),
      };
      current.notional += price * quantity;
      current.venueIds.add(snapshot.id);
      buckets.set(index, current);
    });
  });
  return [...buckets.values()];
}

function aggregateLevels(snapshots: VenueSnapshot[], side: "bids" | "asks") {
  const bucketSize = wallBucketSizeForSnapshots(snapshots);
  const levelLimit = aggregateLimitForSnapshots(snapshots);
  const levels = new Map<number, number>();
  snapshots.forEach((snapshot) => {
    snapshot[side].forEach(([price, quantity]) => {
      const normalizedPrice = bucketSize > 0
        ? side === "bids"
          ? Math.floor(price / bucketSize) * bucketSize
          : Math.ceil(price / bucketSize) * bucketSize
        : Number(price.toFixed(price >= 1_000 ? 2 : price >= 1 ? 6 : 10));
      if (normalizedPrice <= 0) return;
      const quoteNotional = price * quantity;
      levels.set(normalizedPrice, (levels.get(normalizedPrice) ?? 0) + quoteNotional);
    });
  });
  return [...levels.entries()]
    .map(([price, quoteNotional]) => [price, quoteNotional / Math.max(price, Number.EPSILON)] as DepthLevel)
    .sort((left, right) => (side === "bids" ? right[0] - left[0] : left[0] - right[0]))
    .slice(0, levelLimit);
}

function wallPersistence(
  symbol: string,
  side: "bids" | "asks",
  bucketIndex: number,
  now: number,
) {
  if (!symbol) return { multiplier: 1, seconds: 0 };
  const key = `${symbol}:${side}:${bucketIndex}`;
  const previous = wallHistory.get(key);
  const firstSeenAt = previous && now - previous.lastSeenAt <= WALL_PERSISTENCE_GAP_MS
    ? previous.firstSeenAt
    : now;
  wallHistory.set(key, { firstSeenAt, lastSeenAt: now });
  const ageMs = Math.max(0, now - firstSeenAt);
  return {
    multiplier: 1 + Math.min(ageMs / WALL_PERSISTENCE_TARGET_MS, 1) * 0.35,
    seconds: ageMs / 1_000,
  };
}

function cleanupWallHistory(now: number) {
  wallHistory.forEach((entry, key) => {
    if (now - entry.lastSeenAt > WALL_HISTORY_TTL_MS) wallHistory.delete(key);
  });
}

function calculateWallMetric(
  buckets: LiquidityBucket[],
  side: "bids" | "asks",
  referencePrice: number,
  totalVenueCount: number,
  symbol: string,
  now: number,
): WallMetric | null {
  if (!(referencePrice > 0) || !buckets.length) return null;
  const eligible = buckets.filter((bucket) => {
    const onCorrectSide = side === "bids"
      ? bucket.price <= referencePrice
      : bucket.price >= referencePrice;
    const distance = Math.abs(bucket.price - referencePrice) / referencePrice;
    return onCorrectSide && distance <= WALL_MAX_DISTANCE_RATIO;
  });
  if (!eligible.length) return null;

  const baselineNotional = Math.max(
    median(eligible.map((bucket) => bucket.notional)),
    Number.EPSILON,
  );
  const venueDenominator = Math.max(totalVenueCount, 1);

  let best: WallMetric | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  eligible.forEach((bucket) => {
    const distance = Math.abs(bucket.price - referencePrice) / referencePrice;
    const strength = bucket.notional / baselineNotional;
    const proximity = Math.exp(-distance / WALL_PROXIMITY_DECAY_RATIO);
    const exchangeRatio = bucket.venueIds.size / venueDenominator;
    const exchangeConfirmation = 0.8 + exchangeRatio * 0.4;
    const persistence = wallPersistence(symbol, side, bucket.index, now);
    const score = Math.min(strength, 50) * proximity * exchangeConfirmation * persistence.multiplier;
    if (!best || score > best.score || (score === best.score && distance < bestDistance)) {
      bestDistance = distance;
      best = {
        price: bucket.price,
        notional: bucket.notional,
        strength,
        score,
        venueCount: bucket.venueIds.size,
        persistenceSeconds: persistence.seconds,
        distancePercent: distance * 100,
      };
    }
  });
  return best;
}

export function aggregateVenueSnapshots(
  snapshots: VenueSnapshot[],
  symbol = "",
): AggregatedMarket | null {
  const live = snapshots.filter(
    (snapshot) => snapshot.live && snapshot.lastPrice > 0 && snapshot.bids.length && snapshot.asks.length,
  );
  if (!live.length) return null;
  const anchor = median(live.map((snapshot) => snapshot.lastPrice));
  const accepted = live.filter(
    (snapshot) => Math.abs(snapshot.lastPrice - anchor) / Math.max(anchor, Number.EPSILON) <= OUTLIER_LIMIT,
  );
  const usable = accepted.length ? accepted : live.slice(0, 1);
  const price = median(usable.map((snapshot) => snapshot.lastPrice));
  const bidBuckets = buildLiquidityBuckets(usable, "bids");
  const askBuckets = buildLiquidityBuckets(usable, "asks");
  const bids = aggregateLevels(usable, "bids");
  const asks = aggregateLevels(usable, "asks");
  if (!bids.length || !asks.length) return null;
  const now = Date.now();
  cleanupWallHistory(now);
  const changes = usable.map((snapshot) => snapshot.change24h).filter(Number.isFinite);
  return {
    price,
    change24h: changes.length ? median(changes) : 0,
    volume24hUsd: usable.reduce((sum, snapshot) => sum + snapshot.volume24hUsd, 0),
    bids,
    asks,
    buyWall: calculateWallMetric(bidBuckets, "bids", price, usable.length, symbol, now),
    sellWall: calculateWallMetric(askBuckets, "asks", price, usable.length, symbol, now),
    acceptedVenueIds: usable.map((snapshot) => snapshot.id),
  };
}

export async function getLiveMarketPrice(rawSymbol: string): Promise<LiveMarketPrice> {
  const startedAt = Date.now();
  const symbol = rawSymbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
  if (!symbol) throw new Error("A valid asset symbol is required");
  const cached = livePriceCache.get(symbol);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const bitcoinMode = isBitcoinSymbol(symbol);
  const discovered = await discoverVenues(symbol);
  const selected = bitcoinMode
    ? discovered.slice(0, BITCOIN_SPOT_BOOK_COUNT)
    : rankVenues(discovered).slice(0, TOP_BOOK_COUNT);
  const live = await collectLivePriceSamples(selected);
  const continuity = livePriceContinuity.get(symbol);
  const previous = continuity && startedAt - continuity.updatedAt <= LIVE_PRICE_CONTINUITY_TTL_MS
    ? continuity
    : undefined;
  const aggregate = consolidateLivePriceSamples(live, previous);
  if (!aggregate) throw new Error(`No live spot price is available for ${symbol}`);
  const result: LiveMarketPrice = {
    symbol,
    ...aggregate,
    latencyMs: Date.now() - startedAt,
    updatedAt: Date.now(),
  };
  livePriceContinuity.set(symbol, {
    price: result.price,
    sourceIds: result.sourceIds,
    updatedAt: result.updatedAt,
  });
  livePriceCache.set(symbol, { expiresAt: Date.now() + LIVE_PRICE_CACHE_MS, value: result });
  return result;
}

export async function getMarketDiscovery(rawSymbol: string): Promise<MarketDiscovery> {
  const startedAt = Date.now();
  const symbol = rawSymbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
  if (!symbol) throw new Error("A valid asset symbol is required");
  const cachedMarket = marketCache.get(symbol);
  if (cachedMarket && cachedMarket.expiresAt > Date.now()) return cachedMarket.value;
  const bitcoinMode = isBitcoinSymbol(symbol);
  const discovered = await discoverVenues(symbol);
  const topVenues = bitcoinMode
    ? discovered.slice(0, BITCOIN_SPOT_BOOK_COUNT)
    : rankVenues(discovered).slice(0, TOP_BOOK_COUNT);
  const refreshed = await Promise.all(
    topVenues.map((venue) => resolveWithin(refreshVenue(venue), BOOK_DEADLINE_MS)),
  );
  const snapshots = refreshed.flatMap((snapshot) => (snapshot ? [snapshot] : []));
  const aggregate = aggregateVenueSnapshots(snapshots, symbol);
  const acceptedIds = new Set(aggregate?.acceptedVenueIds ?? []);
  const venues = (bitcoinMode ? discovered : rankVenues(discovered)).map((venue) => ({
    ...venue,
    selected: topVenues.some((selected) => selected.id === venue.id),
    live: acceptedIds.has(venue.id),
  }));
  const result = {
    symbol,
    venues,
    selectedVenues: venues.filter((venue) => venue.selected),
    aggregate,
    liveVenueCount: acceptedIds.size,
    scannedVenueCount: bitcoinMode ? BITCOIN_SPOT_BOOK_COUNT : DISCOVERERS.length,
    latencyMs: Date.now() - startedAt,
    updatedAt: Date.now(),
  };
  marketCache.set(symbol, { expiresAt: Date.now() + 2_500, value: result });
  return result;
}

export const MARKET_AGGREGATOR_CONSTANTS = {
  supportedVenues: VENUE_TIE_BREAK,
  topBookCount: TOP_BOOK_COUNT,
  bitcoinSpotBookCount: BITCOIN_SPOT_BOOK_COUNT,
  defaultBookLimit: DEFAULT_BOOK_LIMIT,
  bitcoinBookLimit: BITCOIN_BOOK_LIMIT,
  bitcoinWallBucketUsd: BITCOIN_WALL_BUCKET_USD,
  wallBucketRatio: WALL_BUCKET_RATIO,
  wallMaxDistanceRatio: WALL_MAX_DISTANCE_RATIO,
  wallProximityDecayRatio: WALL_PROXIMITY_DECAY_RATIO,
  outlierLimit: OUTLIER_LIMIT,
  venueDiscoveryDeadlineMs: VENUE_DISCOVERY_DEADLINE_MS,
  bookDeadlineMs: BOOK_DEADLINE_MS,
  livePriceDeadlineMs: LIVE_PRICE_DEADLINE_MS,
  livePriceSettleAfterFirstMs: LIVE_PRICE_SETTLE_AFTER_FIRST_MS,
  livePriceMaxStepRatio: LIVE_PRICE_MAX_STEP_RATIO,
  livePriceCacheMs: LIVE_PRICE_CACHE_MS,
} as const;
