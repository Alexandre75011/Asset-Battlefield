"use client";

import {
  type CSSProperties,
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import BattlefieldScene, { type BattlefieldSceneHandle } from "./BattlefieldScene";
import {
  applyBattlePriceSample,
  AUTO_BATTLE_RESTART_DELAY_MS,
  BATTLE_BOUND_PERCENT,
  BATTLE_MAX_FRONT_OFFSET,
  autoBattleRestartCountdown,
  battleChangePercentFromOpening,
  battleFrontOffsetFromPrice,
  newlyResolvedBattleWinner,
  resetBattleAtPrice,
  resolveBattleBounds,
  type BattleWinner,
} from "./battleState";
import {
  createTrackedAsset,
  DEFAULT_ASSET_IDS,
  getTrackedAsset,
  QUICK_PICK_PAGE_COUNT,
  QUICK_PICK_PAGE_SIZE,
  TRACKABLE_ASSETS,
  type AssetCandidate,
  type AssetId,
  type TrackedAsset,
} from "./assets";
import type { DepthLevel, LiveMarketPrice, MarketDiscovery, VenueMarket } from "./marketAggregator";
import { calculateTickChange } from "./marketData";

type ConnectionStatus = "connecting" | "live" | "reconnecting" | "fallback";
type FeedKind = "trade" | "wall" | "system";

type MarketState = {
  price: number;
  priceVerified: boolean;
  tickChange: number;
  frontOffset: number;
  pressure: number;
  buyWall: number;
  buyWallPrice: number;
  sellWall: number;
  sellWallPrice: number;
  volume: number;
  latency: number;
  change: number;
  lowerBound: number;
  upperBound: number;
  winner: BattleWinner | null;
};

type BookState = {
  bids: DepthLevel[];
  asks: DepthLevel[];
};

type FeedEvent = {
  id: number;
  time: string;
  kind: FeedKind;
  title: string;
  detail: string;
  side: "bull" | "bear" | "neutral";
};

type AssetSearchResponse = { results?: AssetCandidate[]; error?: string };
type MarketResponse = MarketDiscovery & { error?: string };
type MarketPriceResponse = LiveMarketPrice & { error?: string };

const DEPTH_POLL_INTERVAL_MS = 12_000;
const PRICE_POLL_INTERVAL_MS = 2_000;
const PRICE_REQUEST_TIMEOUT_MS = 13_000;
const NUKE_SEQUENCE_MS = 5_600;
const MAX_SELECTED_ASSETS = 1;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function formatPrice(value: number, digits = 6) {
  return `$${value.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

function formatCompactUsd(value: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
}

function utcTime() {
  return new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }).format(new Date());
}

function createInitialFeed(asset: TrackedAsset): FeedEvent[] {
  const bitcoinMode = asset.symbol.toUpperCase() === "BTC";
  return [
    {
      id: 1,
      time: "--:--:--",
      kind: "system",
      title: `Locating ${asset.symbol} liquidity`,
      detail: bitcoinMode
        ? "Newhedge-style BTC mode: Binance BTCUSDT, Coinbase BTC-USD and Kraken XBT/USD"
        : "Scanning eight public spot exchanges and ranking USD markets by volume",
      side: "neutral",
    },
    {
      id: 2,
      time: "--:--:--",
      kind: "system",
      title: "Waiting for market depth",
      detail: bitcoinMode
        ? "Aggregating deep spot books into adaptive 0.05% liquidity zones"
        : "Aggregating the largest compatible books into adaptive 0.05% liquidity zones",
      side: "neutral",
    },
  ];
}

function createSyntheticBook(price: number): BookState {
  const step = Math.max(price * 0.00045, Number.EPSILON);
  const createSide = (direction: -1 | 1): DepthLevel[] =>
    Array.from({ length: 20 }, (_, index) => {
      const levelPrice = price + direction * (index + 1) * step;
      const quoteNotional = 6_000 + Math.abs(Math.sin(index * 1.73)) * 24_000;
      const wall = index === (direction === -1 ? 7 : 11) ? 48_000 : 0;
      return [levelPrice, (quoteNotional + wall) / Math.max(levelPrice, Number.EPSILON)];
    });
  return { bids: createSide(-1), asks: createSide(1) };
}

function buildDepthPaths(book: BookState, fallbackPrice: number) {
  const fallback = createSyntheticBook(fallbackPrice);
  const bids = book.bids.length ? book.bids : fallback.bids;
  const asks = book.asks.length ? book.asks : fallback.asks;
  const cumulative = (levels: DepthLevel[]) => {
    let running = 0;
    return levels.map(([price, quantity]) => (running += price * quantity));
  };
  const bidCumulative = cumulative(bids);
  const askCumulative = cumulative(asks);
  const maximum = Math.max(bidCumulative.at(-1) ?? 1, askCumulative.at(-1) ?? 1, 1);
  const makePoints = (values: number[], side: "bid" | "ask") => {
    const denominator = Math.max(values.length - 1, 1);
    const points = values.map((value, index) => {
      const x = side === "bid" ? 292 - (index / denominator) * 292 : 308 + (index / denominator) * 292;
      const y = 112 - (value / maximum) * 87;
      return [x, y] as const;
    });
    return side === "bid" ? points.reverse() : points;
  };
  const bidPoints = makePoints(bidCumulative, "bid");
  const askPoints = makePoints(askCumulative, "ask");
  const path = (points: ReadonlyArray<readonly [number, number]>) =>
    points.map(([x, y], index) => `${index === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  return {
    bidLine: path(bidPoints),
    askLine: path(askPoints),
    bidArea: `M0 112 ${path(bidPoints).replace(/^M/, "L")} L300 112 Z`,
    askArea: `M300 112 ${path(askPoints).replace(/^M/, "L")} L600 112 Z`,
    low: bids.at(-1)?.[0] ?? fallbackPrice * 0.98,
    high: asks.at(-1)?.[0] ?? fallbackPrice * 1.02,
  };
}

function calculateDepthPressure(book: BookState, midpoint: number) {
  const weighted = (levels: DepthLevel[]) =>
    levels.reduce((total, [price, quantity]) => {
      const distance = Math.abs(price - midpoint) / Math.max(midpoint, Number.EPSILON);
      return total + price * quantity * Math.exp(-distance / 0.01);
    }, 0);
  const bids = weighted(book.bids);
  const asks = weighted(book.asks);
  return bids + asks ? ((bids - asks) / (bids + asks)) * 100 : 0;
}

function applyLivePriceToMarket(
  previous: MarketState,
  nextPrice: number,
  change24h: number,
) {
  const tickChange = previous.priceVerified
    ? calculateTickChange(previous.price, nextPrice)
    : 0;
  const sampled = applyBattlePriceSample(previous, nextPrice);
  return {
    ...sampled,
    tickChange,
    frontOffset: sampled.winner
      ? sampled.winner === "bull" ? -BATTLE_MAX_FRONT_OFFSET : BATTLE_MAX_FRONT_OFFSET
      : battleFrontOffsetFromPrice(
          sampled.price,
          sampled.lowerBound,
          sampled.upperBound,
        ),
    change: change24h,
  };
}

const assetMetadataCache = new Map<string, Promise<AssetCandidate>>();
const assetSearchCache = new Map<string, AssetCandidate[]>();
const ASSET_SEARCH_SESSION_PREFIX = "market-battlefield:asset-search:v2:";
const ASSET_SEARCH_SESSION_TTL_MS = 24 * 60 * 60 * 1_000;

function normalizedAssetSearchKey(query: string) {
  return query.trim().toLowerCase();
}

function readCachedAssetSearch(query: string) {
  const key = normalizedAssetSearchKey(query);
  if (!key) return undefined;
  const memory = assetSearchCache.get(key);
  if (memory) return memory;
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.sessionStorage.getItem(`${ASSET_SEARCH_SESSION_PREFIX}${key}`);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as { expiresAt?: number; results?: AssetCandidate[] };
    if (!parsed.expiresAt || parsed.expiresAt <= Date.now() || !Array.isArray(parsed.results)) {
      window.sessionStorage.removeItem(`${ASSET_SEARCH_SESSION_PREFIX}${key}`);
      return undefined;
    }
    assetSearchCache.set(key, parsed.results);
    return parsed.results;
  } catch {
    return undefined;
  }
}

function cacheAssetSearch(query: string, results: AssetCandidate[]) {
  const key = normalizedAssetSearchKey(query);
  if (!key) return;
  assetSearchCache.set(key, results);
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      `${ASSET_SEARCH_SESSION_PREFIX}${key}`,
      JSON.stringify({ expiresAt: Date.now() + ASSET_SEARCH_SESSION_TTL_MS, results }),
    );
  } catch {
    // In-memory caching still works if session storage is unavailable.
  }
}

async function searchAssets(query: string, signal?: AbortSignal) {
  const cached = readCachedAssetSearch(query);
  if (cached) return cached;
  const response = await fetch(`/api/assets/search?q=${encodeURIComponent(query.trim())}`, {
    cache: "no-store",
    signal,
  });
  if (!response.ok) return [];
  const payload = (await response.json()) as AssetSearchResponse;
  const results = payload.results ?? [];
  if (results.some((result) => Boolean(result.logoUrl))) {
    cacheAssetSearch(query, results);
  }
  return results;
}

async function resolveAssetMetadata(candidate: AssetCandidate) {
  if (candidate.logoUrl) return candidate;
  const key = `${candidate.coinId}:${candidate.symbol}`.toLowerCase();
  const cached = assetMetadataCache.get(key);
  if (cached) return cached;

  const request = (async () => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 4_500);
    try {
      const lookup = candidate.name && candidate.name !== candidate.symbol
        ? candidate.name
        : candidate.symbol || candidate.coinId;
      const results = await searchAssets(lookup, controller.signal);
      const normalizedName = candidate.name.toLowerCase();
      const match =
        results.find((result) => result.coinId === candidate.coinId) ??
        results.find((result) => result.symbol === candidate.symbol && result.name.toLowerCase() === normalizedName) ??
        results.find((result) => result.symbol === candidate.symbol) ??
        results[0];
      return match ? { ...candidate, ...match } : candidate;
    } catch {
      return candidate;
    } finally {
      window.clearTimeout(timeout);
    }
  })();

  assetMetadataCache.set(key, request);
  void request.then((resolved) => {
    if (!resolved.logoUrl) assetMetadataCache.delete(key);
  });
  return request;
}

async function fetchMarketDiscovery(symbol: string, signal?: AbortSignal) {
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  signal?.addEventListener("abort", forwardAbort, { once: true });
  const timeout = window.setTimeout(() => controller.abort(), 16_000);
  try {
    const response = await fetch(`/api/markets?symbol=${encodeURIComponent(symbol)}`, {
      cache: "no-store",
      signal: controller.signal,
    });
    const payload = (await response.json()) as MarketResponse;
    if (!response.ok) throw new Error(payload.error || "Market discovery failed");
    return payload;
  } catch (error) {
    if (controller.signal.aborted && !signal?.aborted) {
      throw new Error(`The ${symbol} market scan took too long. Please try again.`);
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
    signal?.removeEventListener("abort", forwardAbort);
  }
}

async function fetchLiveMarketPrice(symbol: string, signal?: AbortSignal) {
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  signal?.addEventListener("abort", forwardAbort, { once: true });
  const timeout = window.setTimeout(() => controller.abort(), PRICE_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(
      `/api/markets/price?symbol=${encodeURIComponent(symbol)}&sample=${Date.now()}`,
      { cache: "no-store", signal: controller.signal },
    );
    const payload = (await response.json()) as MarketPriceResponse;
    if (!response.ok) throw new Error(payload.error || "Live price refresh failed");
    if (!Number.isFinite(payload.price) || payload.price <= 0) {
      throw new Error(`No valid live price was returned for ${symbol}.`);
    }
    return payload;
  } catch (error) {
    if (controller.signal.aborted && !signal?.aborted) {
      throw new Error(`The ${symbol} live price refresh took too long.`);
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
    signal?.removeEventListener("abort", forwardAbort);
  }
}

type AssetThemeStyle = CSSProperties & {
  "--asset-accent": string;
  "--asset-rgb": string;
};

function assetTheme(asset: TrackedAsset): AssetThemeStyle {
  return { "--asset-accent": asset.accent, "--asset-rgb": asset.accentRgb };
}

function logoProxyFallback(source?: string) {
  if (!source || source.startsWith("/")) return undefined;
  try {
    const url = new URL(source);
    if (url.protocol !== "https:") return undefined;
    return `/api/assets/logo?src=${encodeURIComponent(url.toString())}`;
  } catch {
    return undefined;
  }
}

function AssetMark({ asset, compact = false }: { asset: TrackedAsset; compact?: boolean }) {
  const logoSources = useMemo(() => {
    const sources = [asset.logoUrl, logoProxyFallback(asset.logoUrl)].filter((source): source is string => Boolean(source));
    return [...new Set(sources)];
  }, [asset.logoUrl]);
  const [logoSourceIndex, setLogoSourceIndex] = useState(0);

  useEffect(() => {
    setLogoSourceIndex(0);
  }, [asset.logoUrl]);

  const resolvedLogoUrl = logoSources[logoSourceIndex];
  const showLogo = Boolean(resolvedLogoUrl);

  return (
    <span
      className={`asset-mark ${!showLogo && asset.symbol === "IOTX" ? "iotx" : ""} ${showLogo ? "has-logo" : ""} ${compact ? "compact" : ""}`}
      style={assetTheme(asset)}
      aria-hidden="true"
    >
      {showLogo ? (
        <img
          src={resolvedLogoUrl}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setLogoSourceIndex((current) => current + 1)}
        />
      ) : asset.symbol !== "IOTX" ? asset.glyph : null}
    </span>
  );
}

function VenueList({ discovery }: { discovery: MarketDiscovery }) {
  return (
    <section className="venue-discovery" aria-label={`Trading venues found for ${discovery.symbol}`}>
      <div className="venue-discovery-head">
        <div>
          <span>MARKETS FOUND</span>
          <strong>{discovery.symbol} IS TRADED ON {discovery.venues.length} SUPPORTED PLATFORM{discovery.venues.length === 1 ? "" : "S"}</strong>
        </div>
        <small>TOP {Math.min(5, discovery.venues.length)} BOOKS SELECTED BY 24H PAIR VOLUME</small>
      </div>
      <div className="venue-result-list">
        {discovery.venues.map((venue, index) => (
          <article className={venue.selected ? "selected" : ""} key={venue.id}>
            <span className="venue-rank">{String(index + 1).padStart(2, "0")}</span>
            <div>
              <strong>{venue.name}</strong>
              <small>{venue.pair}</small>
            </div>
            <b>{formatCompactUsd(venue.volume24hUsd)}</b>
            <em>{venue.selected ? "TOP 5" : "AVAILABLE"}</em>
          </article>
        ))}
      </div>
      <p>Ranking is based on each compatible USD/USDT/USDC pair&apos;s reported 24-hour volume. Duplicate ticker symbols can refer to different tokens and should be verified.</p>
    </section>
  );
}

function AssetLobby({
  initialAssets,
  onLaunch,
}: {
  initialAssets: TrackedAsset[];
  onLaunch: (assets: TrackedAsset[]) => void;
}) {
  const [selectedAssets, setSelectedAssets] = useState<TrackedAsset[]>(initialAssets.slice(0, MAX_SELECTED_ASSETS));
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<AssetCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const [checkingSymbol, setCheckingSymbol] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState("");
  const [discoveries, setDiscoveries] = useState<Record<string, MarketDiscovery>>({});
  const [lastDiscovery, setLastDiscovery] = useState<MarketDiscovery | null>(null);
  const [quickPickPage, setQuickPickPage] = useState(0);

  const visibleQuickPicks = TRACKABLE_ASSETS.slice(
    quickPickPage * QUICK_PICK_PAGE_SIZE,
    (quickPickPage + 1) * QUICK_PICK_PAGE_SIZE,
  );

  useEffect(() => {
    const trimmedQuery = query.trim();
    if (trimmedQuery.length < 2) {
      setSearching(false);
      return;
    }

    const cachedResults = readCachedAssetSearch(trimmedQuery);
    if (cachedResults) {
      setResults(cachedResults);
      setSearching(false);
      return;
    }

    const controller = new AbortController();
    let disposed = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      const requestDeadline = window.setTimeout(() => controller.abort(), 5_000);
      try {
        const nextResults = await searchAssets(trimmedQuery, controller.signal);
        if (!disposed) setResults(nextResults);
      } catch (searchError) {
        if (!disposed && !(searchError instanceof DOMException && searchError.name === "AbortError")) {
          setResults([]);
        }
      } finally {
        window.clearTimeout(requestDeadline);
        if (!disposed) setSearching(false);
      }
    }, 220);
    return () => {
      disposed = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query]);

  const validateCandidate = useCallback(async (candidate: AssetCandidate) => {
    const [discovery, resolvedCandidate] = await Promise.all([
      fetchMarketDiscovery(candidate.symbol),
      resolveAssetMetadata(candidate),
    ]);
    if (!discovery.venues.length || !discovery.aggregate) {
      throw new Error(`No compatible public USD order book was found for ${candidate.symbol}.`);
    }
    const asset = createTrackedAsset(resolvedCandidate, {
      price: discovery.aggregate.price,
      venueNames: discovery.venues.map((venue) => venue.name),
      topVenueNames: discovery.selectedVenues.map((venue) => venue.name),
    });
    return { asset, discovery };
  }, []);

  const addCandidate = useCallback(async (candidate: AssetCandidate) => {
    if (selectedAssets.some((asset) => asset.symbol === candidate.symbol)) {
      const enrichedCandidate = await resolveAssetMetadata(candidate);
      const enrichedAsset = createTrackedAsset(enrichedCandidate);
      setSelectedAssets((current) => current.map((asset) =>
        asset.symbol === candidate.symbol
          ? {
              ...asset,
              coinId: enrichedAsset.coinId || asset.coinId,
              logoUrl: enrichedAsset.logoUrl ?? asset.logoUrl,
              name: enrichedAsset.name || asset.name,
            }
          : asset,
      ));
      setError("");
      setQuery("");
      setResults([]);
      return;
    }
    setCheckingSymbol(candidate.symbol);
    setError("");
    try {
      const { asset, discovery } = await validateCandidate(candidate);
      setSelectedAssets([asset]);
      setDiscoveries((current) => ({ ...current, [asset.id]: discovery }));
      setLastDiscovery(discovery);
      setQuery("");
      setResults([]);
    } catch (candidateError) {
      setError(candidateError instanceof Error ? candidateError.message : "This market could not be verified.");
    } finally {
      setCheckingSymbol(null);
    }
  }, [selectedAssets, validateCandidate]);

  const toggleFeatured = (asset: TrackedAsset) => {
    if (selectedAssets.some((selected) => selected.symbol === asset.symbol)) {
      setError("");
      return;
    }
    void addCandidate({
      coinId: asset.coinId,
      logoUrl: asset.logoUrl,
      marketCapRank: null,
      name: asset.name,
      symbol: asset.symbol,
    });
  };

  const submitSearch = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedQuery = query.trim();
    const normalized = trimmedQuery.toUpperCase();
    if (!trimmedQuery) return;

    let availableResults = results;
    if (!availableResults.length && trimmedQuery.length >= 2) {
      setSearching(true);
      try {
        availableResults = await searchAssets(trimmedQuery);
        setResults(availableResults);
      } catch {
        availableResults = [];
      } finally {
        setSearching(false);
      }
    }

    const exact = availableResults.find(
      (candidate) => candidate.symbol === normalized || candidate.name.toUpperCase() === normalized,
    );
    const candidate = exact ?? availableResults[0] ?? (normalized
      ? { coinId: normalized.toLowerCase(), name: normalized, symbol: normalized, marketCapRank: null }
      : undefined);
    if (candidate) void addCandidate(candidate);
  };

  const launch = async () => {
    const selectedAsset = selectedAssets[0];
    if (!selectedAsset) return;
    setLaunching(true);
    setError("");
    try {
      const cached = discoveries[selectedAsset.id];
      const verifiedAsset = cached?.aggregate
        ? selectedAsset
        : (await validateCandidate({
            coinId: selectedAsset.coinId,
            marketCapRank: null,
            name: selectedAsset.name,
            symbol: selectedAsset.symbol,
          })).asset;
      onLaunch([verifiedAsset]);
    } catch (launchError) {
      setError(launchError instanceof Error ? launchError.message : "The selected asset could not be launched.");
    } finally {
      setLaunching(false);
    }
  };

  return (
    <main className="asset-lobby">
      <div className="lobby-grid" aria-hidden="true" />
      <div className="lobby-radar radar-one" aria-hidden="true" />
      <div className="lobby-radar radar-two" aria-hidden="true" />

      <header className="lobby-nav">
        <div className="lobby-brand">
          <span className="lobby-brand-mark" aria-hidden="true">
            <img src="/market-battlefield-logo-green-cutout-v2.png" alt="" loading="eager" />
          </span>
          <div><strong>MARKET BATTLEFIELD</strong><small>LIVE ORDER-FLOW INTELLIGENCE</small></div>
        </div>
        <div className="lobby-venues" aria-label="Supported exchange scan">
          <span><i /> 8 EXCHANGES SCANNED</span>
          <span><i /> TOP 5 BOOKS</span>
          <span><i /> LIVE DEPTH</span>
        </div>
      </header>

      <section className="lobby-content" aria-labelledby="lobby-title">
        <div className="lobby-kicker"><span>01</span> CHOOSE ONE ASSET</div>
        <h1 id="lobby-title">Choose one<br /><em>crypto asset.</em></h1>
        <p className="lobby-intro">
          Enter a name or ticker. One battlefield uses one asset only: we identify where it trades, rank compatible spot markets by 24-hour pair volume, and aggregate its largest public order books.
        </p>

        <form className="asset-search" onSubmit={submitSearch} role="search">
          <span aria-hidden="true">⌕</span>
          <input
            value={query}
            onChange={(event) => {
              const nextQuery = event.target.value;
              setQuery(nextQuery);
              const trimmedQuery = nextQuery.trim();
              if (trimmedQuery.length < 2) {
                setResults([]);
                setSearching(false);
                return;
              }
              const cachedResults = readCachedAssetSearch(trimmedQuery);
              setResults(cachedResults ?? []);
              setSearching(!cachedResults);
            }}
            placeholder="Search Bitcoin, IoTeX, LINK, AVAX…"
            aria-label="Search any crypto asset by name or symbol"
            autoComplete="off"
          />
          <small>{searching ? "SEARCHING…" : "NAME OR TICKER"}</small>
          <button type="submit" disabled={!query.trim() || Boolean(checkingSymbol)}>
            {checkingSymbol ? `CHECKING ${checkingSymbol}…` : "FIND MARKETS"}
          </button>
          {results.length > 0 && query.trim() && (
            <div className="asset-search-results">
              {results.map((candidate) => (
                <button
                  type="button"
                  key={`${candidate.coinId}-${candidate.symbol}`}
                  onClick={() => void addCandidate(candidate)}
                >
                  <AssetMark asset={createTrackedAsset(candidate)} compact />
                  <div><strong>{candidate.name}</strong><small>{candidate.symbol}</small></div>
                  <em>{candidate.marketCapRank ? `RANK #${candidate.marketCapRank}` : "CHECK MARKETS"}</em>
                </button>
              ))}
            </div>
          )}
        </form>
        {error && <p className="asset-search-error" role="alert">{error}</p>}

        <div className="popular-assets-head">
          <div className="quick-pick-heading">
            <span>QUICK PICKS</span>
            <small>Choose the asset that will drive the battle</small>
          </div>
          <div className="quick-pick-controls">
            <span className="quick-pick-page" aria-live="polite" aria-atomic="true">
              {String(quickPickPage + 1).padStart(2, "0")} / {String(QUICK_PICK_PAGE_COUNT).padStart(2, "0")}
            </span>
            <button
              className="quick-pick-refresh"
              type="button"
              onClick={() => setQuickPickPage((current) => (current + 1) % QUICK_PICK_PAGE_COUNT)}
              aria-label={`Show quick picks group ${(quickPickPage + 1) % QUICK_PICK_PAGE_COUNT + 1} of ${QUICK_PICK_PAGE_COUNT}`}
              title="Show another group of quick picks"
            >
              <svg key={quickPickPage} viewBox="0 0 24 24" aria-hidden="true">
                <path d="M20.6 9.6A9 9 0 1 0 18.2 18" />
                <path d="M20.7 4.1v5.7H15" />
              </svg>
            </button>
          </div>
        </div>
        <div className="asset-grid" key={quickPickPage} role="group" aria-label={`Quick picks group ${quickPickPage + 1} of ${QUICK_PICK_PAGE_COUNT}`}>
          {visibleQuickPicks.map((asset, index) => {
            const selected = selectedAssets.some((selectedAsset) => selectedAsset.symbol === asset.symbol);
            const checking = checkingSymbol === asset.symbol;
            const selectedAsset = selectedAssets.find((item) => item.symbol === asset.symbol);
            return (
              <button
                className={`asset-card ${selected ? "selected" : ""}`}
                style={assetTheme(asset)}
                type="button"
                key={asset.id}
                onClick={() => toggleFeatured(asset)}
                aria-pressed={selected}
                disabled={checking}
              >
                <span className="asset-card-index">
                  {String(quickPickPage * QUICK_PICK_PAGE_SIZE + index + 1).padStart(2, "0")}
                </span>
                <span className="asset-card-check" aria-hidden="true">{checking ? "…" : selected ? "✓" : "+"}</span>
                <AssetMark asset={selectedAsset ?? asset} />
                <span className="asset-card-copy">
                  <strong>{asset.symbol}</strong><b>{asset.name}</b><small>{asset.tagline}</small>
                </span>
                <span className="asset-card-sources">
                  {selectedAsset?.venueCount ? `${selectedAsset.venueCount} MARKETS` : "AUTO-DISCOVER"} <i />
                </span>
              </button>
            );
          })}
        </div>

        {selectedAssets.some((asset) => !TRACKABLE_ASSETS.some((featured) => featured.symbol === asset.symbol)) && (
          <div className="custom-watchlist" aria-label="Selected custom asset">
            {selectedAssets
              .filter((asset) => !TRACKABLE_ASSETS.some((featured) => featured.symbol === asset.symbol))
              .map((asset) => (
                <button type="button" style={assetTheme(asset)} key={asset.id} onClick={() => setSelectedAssets((current) => current.filter((item) => item.id !== asset.id))}>
                  <AssetMark asset={asset} compact />
                  <span><strong>{asset.name}</strong><small>{asset.symbol} · {asset.venueCount} markets found</small></span>
                  <b aria-label={`Remove ${asset.name}`}>×</b>
                </button>
              ))}
          </div>
        )}

        {lastDiscovery && <VenueList discovery={lastDiscovery} />}

        <div className="launch-dock">
          <div className="launch-selection">
            <span>SELECTED ASSET</span>
            <div>
              {selectedAssets.length ? selectedAssets.map((asset) => <AssetMark key={asset.id} asset={asset} compact />) : <small>Choose one asset</small>}
            </div>
          </div>
          <div className="launch-source-copy">
            <span>DATA PIPELINE</span>
            <strong><i /> AUTO-RANKED ORDER BOOKS</strong>
          </div>
          <button className="launch-button" type="button" disabled={!selectedAssets.length || launching} onClick={() => void launch()}>
            <span>{launching ? "VERIFYING MARKETS…" : "GENERATE BATTLEFIELD"}</span><b>→</b>
          </button>
        </div>
        <p className="lobby-disclaimer">Live visualization only · No orders are placed · Not financial advice</p>
      </section>
    </main>
  );
}

function FeedIcon({ kind }: { kind: FeedKind }) {
  return <span className={`feed-icon ${kind}`}>{kind === "wall" ? "▰" : kind === "trade" ? "↗" : "•"}</span>;
}

type BattlefieldDashboardProps = {
  asset: TrackedAsset;
  trackedAssets: TrackedAsset[];
  onChangeAsset: (assetId: AssetId) => void;
  onEditWatchlist: () => void;
};

function BattlefieldDashboard({ asset, trackedAssets, onChangeAsset, onEditWatchlist }: BattlefieldDashboardProps) {
  const startPrice = asset.startPrice;
  const bitcoinMode = asset.symbol.toUpperCase() === "BTC";
  const formatAssetPrice = useCallback((value: number) => formatPrice(value, asset.priceDecimals), [asset.priceDecimals]);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>("connecting");
  const [liveVenueCount, setLiveVenueCount] = useState(0);
  const [selectedVenues, setSelectedVenues] = useState<VenueMarket[]>([]);
  const [favorite, setFavorite] = useState(false);
  const [depthOpen, setDepthOpen] = useState(false);
  const [feedOpen, setFeedOpen] = useState(false);
  const [performanceWindow, setPerformanceWindow] = useState<"tick" | "24h">("24h");
  const [clock, setClock] = useState("--:--:--");
  const [feed, setFeed] = useState<FeedEvent[]>(() => createInitialFeed(asset));
  const [book, setBook] = useState<BookState>(() => createSyntheticBook(startPrice));
  const initialBounds = resolveBattleBounds(startPrice);
  const [market, setMarket] = useState<MarketState>({
    price: startPrice,
    priceVerified: false,
    tickChange: 0,
    frontOffset: 0,
    pressure: 0,
    buyWall: 0,
    buyWallPrice: startPrice * 0.99,
    sellWall: 0,
    sellWallPrice: startPrice * 1.01,
    volume: 0,
    latency: 0,
    change: 0,
    lowerBound: initialBounds.lower,
    upperBound: initialBounds.upper,
    winner: null,
  });
  const marketRef = useRef(market);
  const sceneRef = useRef<BattlefieldSceneHandle>(null);
  const lastFeedRef = useRef(0);
  const [battleOutcomeVersion, setBattleOutcomeVersion] = useState(0);
  const [nuclearImpactVersion, setNuclearImpactVersion] = useState(0);
  const [battleRound, setBattleRound] = useState(0);
  const [newBattleReady, setNewBattleReady] = useState(false);
  const [newBattleLoading, setNewBattleLoading] = useState(false);
  const [autoRestartSeconds, setAutoRestartSeconds] = useState(() =>
    autoBattleRestartCountdown(AUTO_BATTLE_RESTART_DELAY_MS)
  );
  const newBattleStartingRef = useRef(false);

  const addFeedEvent = useCallback((event: Omit<FeedEvent, "id">) => {
    setFeed((current) => [{ ...event, id: Date.now() + Math.random() }, ...current].slice(0, 7));
  }, []);

  const commitMarket = useCallback((updater: (current: MarketState) => MarketState) => {
    const current = marketRef.current;
    const next = updater(current);
    const resolvedWinner = newlyResolvedBattleWinner(current.winner, next.winner);
    marketRef.current = next;
    setMarket(next);
    if (resolvedWinner) {
      setNewBattleReady(false);
      setBattleOutcomeVersion((version) => version + 1);
      addFeedEvent({
        time: utcTime(),
        kind: "system",
        title: resolvedWinner === "bull"
          ? `${asset.symbol} broke the upper bound`
          : `${asset.symbol} broke the lower bound`,
        detail: resolvedWinner === "bull"
          ? `Bulls win the battlefield · ${formatAssetPrice(next.price)} ≥ ${formatAssetPrice(next.upperBound)}`
          : `Bears win the battlefield · ${formatAssetPrice(next.price)} ≤ ${formatAssetPrice(next.lowerBound)}`,
        side: resolvedWinner,
      });
    }
    return next;
  }, [addFeedEvent, asset.symbol, formatAssetPrice]);

  useEffect(() => {
    if (!market.winner) return;
    const timer = window.setTimeout(() => setNewBattleReady(true), NUKE_SEQUENCE_MS);
    return () => window.clearTimeout(timer);
  }, [battleOutcomeVersion, market.winner]);

  useEffect(() => {
    let stopped = false;
    let controller: AbortController | undefined;
    let timer: number | undefined;
    let initial = battleRound === 0;

    const refresh = async () => {
      controller = new AbortController();
      if (!initial) setConnectionStatus((current) => current === "live" ? "live" : "reconnecting");
      try {
        const discovery = await fetchMarketDiscovery(asset.symbol, controller.signal);
        if (stopped || !discovery.aggregate) throw new Error("No live aggregate");
        const aggregate = discovery.aggregate;
        const nextBook = { bids: aggregate.bids, asks: aggregate.asks };
        const buyWall = aggregate.buyWall;
        const sellWall = aggregate.sellWall;
        const pressure = calculateDepthPressure(nextBook, aggregate.price);

        setBook(nextBook);
        setLiveVenueCount(discovery.liveVenueCount);
        setSelectedVenues(discovery.selectedVenues);
        setConnectionStatus("live");
        commitMarket((current) => ({
          ...applyLivePriceToMarket(current, aggregate.price, aggregate.change24h),
          pressure: clamp(current.pressure * 0.5 + pressure * 0.5, -92, 92),
          buyWall: buyWall?.notional ?? 0,
          buyWallPrice: buyWall?.price ?? aggregate.price,
          sellWall: sellWall?.notional ?? 0,
          sellWallPrice: sellWall?.price ?? aggregate.price,
          volume: aggregate.volume24hUsd,
          latency: discovery.latencyMs,
        }));

        if (initial) {
          setFeed([{
            id: Date.now(),
            time: utcTime(),
            kind: "system",
            title: `${discovery.liveVenueCount} order books connected`,
            detail: discovery.selectedVenues.map((venue) => `${venue.name} ${venue.pair}`).join(" · "),
            side: "neutral",
          }]);
        }
        initial = false;
      } catch (refreshError) {
        if (stopped || (refreshError instanceof DOMException && refreshError.name === "AbortError")) return;
        setConnectionStatus((current) => current === "live" ? "reconnecting" : "fallback");
      } finally {
        if (!stopped && !marketRef.current.winner) {
          timer = window.setTimeout(() => void refresh(), DEPTH_POLL_INTERVAL_MS);
        }
      }
    };

    void refresh();
    return () => {
      stopped = true;
      controller?.abort();
      if (timer) window.clearTimeout(timer);
    };
  }, [asset.symbol, battleRound, commitMarket]);

  useEffect(() => {
    let stopped = false;
    let controller: AbortController | undefined;
    let timer: number | undefined;

    const refreshPrice = async () => {
      controller = new AbortController();
      try {
        const sample = await fetchLiveMarketPrice(asset.symbol, controller.signal);
        if (stopped) return;
        const next = commitMarket((current) => ({
          ...applyLivePriceToMarket(current, sample.price, sample.change24h),
          latency: sample.latencyMs,
        }));
        const tickChange = next.tickChange;
        const battleChange = battleChangePercentFromOpening(
          next.price,
          next.lowerBound,
          next.upperBound,
        );
        const leadingSide = battleChange > 0 ? "bull" : battleChange < 0 ? "bear" : "neutral";
        setLiveVenueCount(sample.sourceCount);
        setConnectionStatus("live");

        if (!next.winner && tickChange !== 0 && Date.now() - lastFeedRef.current > 2_500) {
          addFeedEvent({
            time: utcTime(),
            kind: "trade",
            title: leadingSide === "bull"
              ? `${asset.symbol} bulls lead the battle`
              : leadingSide === "bear"
                ? `${asset.symbol} bears lead the battle`
                : `${asset.symbol} returns to the opening line`,
            detail: `${battleChange >= 0 ? "+" : ""}${battleChange.toFixed(4)}% from opening · ${tickChange >= 0 ? "+" : ""}${tickChange.toFixed(4)}% tick · ${formatAssetPrice(sample.price)}`,
            side: leadingSide,
          });
          lastFeedRef.current = Date.now();
        }
      } catch (priceError) {
        if (stopped || (priceError instanceof DOMException && priceError.name === "AbortError")) return;
        setConnectionStatus((current) => current === "live" ? "reconnecting" : "fallback");
      } finally {
        if (!stopped && !marketRef.current.winner) {
          timer = window.setTimeout(() => void refreshPrice(), PRICE_POLL_INTERVAL_MS);
        }
      }
    };

    void refreshPrice();
    return () => {
      stopped = true;
      controller?.abort();
      if (timer) window.clearTimeout(timer);
    };
  }, [addFeedEvent, asset.symbol, battleRound, commitMarket, formatAssetPrice]);

  useEffect(() => {
    const timer = window.setInterval(() => setPerformanceWindow((current) => current === "tick" ? "24h" : "tick"), 3_200);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const initialTimer = window.setTimeout(() => setClock(utcTime()), 0);
    const timer = window.setInterval(() => setClock(utcTime()), 1_000);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setFavorite(window.localStorage.getItem(`${asset.symbol.toLowerCase()}-battlefield-favorite`) === "true");
    }, 0);
    return () => window.clearTimeout(timer);
  }, [asset.symbol]);

  const toggleFavorite = () => {
    setFavorite((current) => {
      const next = !current;
      window.localStorage.setItem(`${asset.symbol.toLowerCase()}-battlefield-favorite`, String(next));
      return next;
    });
  };

  const startNewBattle = useCallback(async () => {
    if (newBattleStartingRef.current || !marketRef.current.winner) return;
    newBattleStartingRef.current = true;
    setNewBattleLoading(true);
    setConnectionStatus("reconnecting");

    try {
      let openingPrice = marketRef.current.price;
      let freshSample: LiveMarketPrice | undefined;
      try {
        freshSample = await fetchLiveMarketPrice(asset.symbol);
        openingPrice = freshSample.price;
        setLiveVenueCount(freshSample.sourceCount);
        setConnectionStatus("live");
      } catch {
        setConnectionStatus("fallback");
      }

      const current = marketRef.current;
      const restarted = resetBattleAtPrice(current, openingPrice);
      const next: MarketState = {
        ...restarted,
        tickChange: 0,
        frontOffset: 0,
        pressure: 0,
        change: freshSample?.change24h ?? current.change,
        latency: freshSample?.latencyMs ?? current.latency,
      };
      marketRef.current = next;
      setMarket(next);
      setBattleRound((round) => round + 1);
      setNewBattleReady(false);
      addFeedEvent({
        time: utcTime(),
        kind: "system",
        title: `New ${asset.symbol} battle launched`,
        detail: `${freshSample ? "Fresh live" : "Last verified"} opening ${formatAssetPrice(next.price)} · ${formatAssetPrice(next.lowerBound)} to ${formatAssetPrice(next.upperBound)}`,
        side: "neutral",
      });
    } finally {
      newBattleStartingRef.current = false;
      setNewBattleLoading(false);
    }
  }, [addFeedEvent, asset.symbol, formatAssetPrice]);

  useEffect(() => {
    if (!newBattleReady || newBattleLoading || !market.winner) return;

    const restartAt = Date.now() + AUTO_BATTLE_RESTART_DELAY_MS;
    const updateCountdown = () => {
      setAutoRestartSeconds(autoBattleRestartCountdown(restartAt - Date.now()));
    };
    updateCountdown();
    const countdownTimer = window.setInterval(updateCountdown, 250);
    const restartTimer = window.setTimeout(
      () => void startNewBattle(),
      AUTO_BATTLE_RESTART_DELAY_MS,
    );

    return () => {
      window.clearInterval(countdownTimer);
      window.clearTimeout(restartTimer);
    };
  }, [battleOutcomeVersion, market.winner, newBattleLoading, newBattleReady, startNewBattle]);

  const resetView = useCallback(() => sceneRef.current?.resetView(), []);
  const handleNukeImpact = useCallback((outcomeVersion: number) => {
    setNuclearImpactVersion((current) => Math.max(current, outcomeVersion));
  }, []);
  const rotateBattlefield = () => sceneRef.current?.rotateStep();
  const displayedPerformance = performanceWindow === "tick" ? market.tickChange : market.change;
  const performanceDigits = performanceWindow === "tick" ? 4 : 2;
  const performanceLabel = performanceWindow === "tick" ? "TICK" : "24H";
  const depthPaths = useMemo(() => buildDepthPaths(book, startPrice), [book, startPrice]);
  const sourceNames = selectedVenues.map((venue) => venue.name).join(" · ") || "DISCOVERING MARKETS";
  const battlefieldBanner = connectionStatus === "live"
    ? bitcoinMode
      ? `${liveVenueCount}/3 BTC SPOT BOOKS LIVE · $50 WALL BUCKETS · OUTLIER FILTER ACTIVE`
      : `${liveVenueCount}/${Math.max(1, selectedVenues.length)} TOP ORDER BOOKS LIVE · OUTLIER FILTER ACTIVE`
    : connectionStatus === "reconnecting"
      ? "LAST VERIFIED PRICE · ORDER BOOKS RECONNECTING"
      : connectionStatus === "fallback"
        ? "LIVE MARKET DATA TEMPORARILY UNAVAILABLE · BATTLE CONTINUES"
        : bitcoinMode
          ? "SCANNING BINANCE · COINBASE · KRAKEN BTC SPOT BOOKS"
          : "SCANNING 8 EXCHANGES · RANKING MARKETS BY 24H VOLUME";
  const battleChange = market.priceVerified
    ? battleChangePercentFromOpening(market.price, market.lowerBound, market.upperBound)
    : 0;
  const leadingSide = market.winner ?? (battleChange > 0 ? "bull" : battleChange < 0 ? "bear" : "neutral");
  const pressureLabel = market.winner
    ? market.winner === "bull" ? "Bulls win the battlefield" : "Bears win the battlefield"
    : leadingSide === "neutral"
      ? "Front line locked at opening"
      : leadingSide === "bull"
        ? `Bulls lead · +${battleChange.toFixed(4)}% from opening`
        : `Bears lead · ${battleChange.toFixed(4)}% from opening`;
  const boundDistancePercent = BATTLE_BOUND_PERCENT;
  const nextBattlePreview = resolveBattleBounds(market.price);

  return (
    <main className="battlefield-page" style={assetTheme(asset)}>
      <header className="battlefield-header">
        <button className="header-home-button" type="button" onClick={onEditWatchlist} aria-label="Accueil" title="Accueil">
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d="M12 4.35 4.5 10.4v8.1c0 .55.45 1 1 1h4.25v-5.2c0-.55.45-1 1-1h2.5c.55 0 1 .45 1 1v5.2h4.25c.55 0 1-.45 1-1v-8.1L12 4.35Z" />
          </svg>
        </button>
        <div className="battlefield-heading">
          <div className="battlefield-copy">
            <div className="battlefield-title-row"><h1>Market Battlefield</h1></div>
            <p>Live liquidity aggregated from up to five of the largest compatible spot order books.</p>
          </div>
          <div className={`victory-bounds-inline ${market.winner ? `resolved ${market.winner}` : ""}`}>
            <span>VICTORY BOUNDS</span>
            <strong>Upper: {formatAssetPrice(market.upperBound)} · Lower: {formatAssetPrice(market.lowerBound)}</strong>
            <p>
              {market.winner
                ? market.winner === "bull"
                  ? `BULL VICTORY — upper bound broken.`
                  : `BEAR VICTORY — lower bound broken.`
                : `BATTLE LIVE · ±${boundDistancePercent.toFixed(2)}% around the opening live price`}
            </p>
          </div>
        </div>
        <div className="header-asset-identity" aria-label={`Selected asset: ${asset.name} (${asset.symbol})`}>
          <AssetMark asset={asset} />
          <div>
            <strong>{asset.name}</strong>
            <span>{asset.symbol}</span>
          </div>
        </div>
        <div className="header-actions">
          <button className={`header-chip favorite-chip ${favorite ? "selected" : ""}`} type="button" onClick={toggleFavorite} aria-pressed={favorite}>
            <span>{favorite ? "★" : "☆"}</span> Favorite
          </button>
        </div>
      </header>

      <section className="market-battlefield source-aggregate" aria-label={`Interactive ${asset.name} market battlefield`}>
        <BattlefieldScene
          key={`${asset.id}-round-${battleRound}`}
          ref={sceneRef}
          frontOffset={market.frontOffset}
          assetName={asset.name}
          assetSymbol={asset.symbol}
          battleWinner={market.winner}
          battleOutcomeVersion={battleOutcomeVersion}
          onNukeImpact={handleNukeImpact}
        />
        <div className="stage-vignette" /><div className="stage-grain" />
        {market.winner && nuclearImpactVersion === battleOutcomeVersion && (
          <div
            key={`nuclear-flash-${nuclearImpactVersion}`}
            className={`nuclear-screen-flash ${market.winner}`}
            aria-hidden="true"
          />
        )}
        {market.winner && newBattleReady && (
          <aside className={`battle-outcome-panel ${market.winner}`} aria-label="Battle result and automatic next battle">
            <span>CAMP DESTROYED · ROUND {battleRound + 1} COMPLETE</span>
            <strong>{market.winner === "bull" ? "BULLS WIN" : "BEARS WIN"}</strong>
            <p>
              Next range preview: {formatAssetPrice(nextBattlePreview.lower)} — {formatAssetPrice(nextBattlePreview.upper)}
            </p>
            <button type="button" onClick={() => void startNewBattle()} disabled={newBattleLoading}>
              <small>
                {newBattleLoading
                  ? "FETCHING LATEST LIVE PRICE"
                  : `AUTO-START IN ${autoRestartSeconds}S · NEW ±${boundDistancePercent.toFixed(2)}% RANGE`}
              </small>
              <b>{newBattleLoading ? "SYNCING…" : "START NOW"}</b>
            </button>
          </aside>
        )}
        <div className="stage-clock"><span>UTC</span><strong>{clock}</strong></div>

        <div className="quote-cluster">
          <div className="hero-quote">
            <span>TOP MARKET AGGREGATE</span>
            <strong>{market.priceVerified ? formatAssetPrice(market.price) : "$—"}</strong>
            <b key={performanceWindow} className={`${displayedPerformance > 0 ? "positive" : displayedPerformance < 0 ? "negative" : ""} performance-swap`}>
              {market.priceVerified
                ? performanceWindow === "tick" && displayedPerformance === 0
                  ? "FLAT TICK"
                  : `${displayedPerformance > 0 ? "+" : ""}${displayedPerformance.toFixed(performanceDigits)}% ${performanceLabel}`
                : `— ${performanceLabel}`}
            </b>
          </div>
          <div className="pressure-readout">
            <span>MARKET PRESSURE</span>
            <strong className={leadingSide === "neutral" ? undefined : leadingSide === "bull" ? "positive" : "negative"}>{pressureLabel}</strong>
            <p>{market.priceVerified ? `${liveVenueCount} books · ${formatCompactUsd(market.volume)} combined 24h volume` : battlefieldBanner}</p>
          </div>
        </div>

        <div className="wall-readout sell-wall-readout"><span>SELL WALL</span><strong>{formatCompactUsd(market.sellWall)}</strong><small>@ {formatAssetPrice(market.sellWallPrice)}</small></div>
        <div className="wall-readout buy-wall-readout"><span>BUY WALL</span><strong>{formatCompactUsd(market.buyWall)}</strong><small>@ {formatAssetPrice(market.buyWallPrice)}</small></div>

        <div className="stage-tools" aria-label="Battlefield controls">
          <button type="button" onClick={resetView} aria-label="Reset 3D battlefield view" title="Reset view">⌖</button>
          <button type="button" onClick={rotateBattlefield} aria-label="Rotate battlefield in 3D" title="Rotate battlefield">↻</button>
        </div>
        <div className="orbit-hint" aria-hidden="true"><span>✥</span> Left drag: orbit · right drag: move · scroll: zoom</div>

        {depthOpen && (
          <aside className="glass-panel depth-panel" aria-label={`${asset.symbol} order book depth`}>
            <div className="panel-kicker">
              <div><span>ORDER BOOK DEPTH</span><strong>TOP-VOLUME MULTI-EXCHANGE DEPTH</strong><small className="source-note">{sourceNames}</small></div>
              <strong className="venue-count">{liveVenueCount}/{Math.max(1, selectedVenues.length)} LIVE</strong>
            </div>
            <div className="depth-chart-wrap">
              <div className="chart-side-labels"><span>BID WALL</span><span>ASK WALL</span></div>
              <svg className="depth-chart" viewBox="0 0 600 128" role="img" aria-label={`Aggregated ${asset.symbol} order book depth chart`}>
                <defs>
                  <linearGradient id="battle-bid-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#5bf3a7" stopOpacity=".38"/><stop offset="1" stopColor="#5bf3a7" stopOpacity=".04"/></linearGradient>
                  <linearGradient id="battle-ask-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ff6e86" stopOpacity=".4"/><stop offset="1" stopColor="#ff6e86" stopOpacity=".04"/></linearGradient>
                </defs>
                <path className="chart-grid-line" d="M0 30H600M0 64H600M0 98H600" /><path className="bid-area" d={depthPaths.bidArea} /><path className="ask-area" d={depthPaths.askArea} /><path className="bid-line" d={depthPaths.bidLine} /><path className="ask-line" d={depthPaths.askLine} /><line className="mid-line" x1="300" x2="300" y1="8" y2="118" />
              </svg>
              <div className="depth-axis"><span>{formatAssetPrice(depthPaths.low)}</span><strong>{formatAssetPrice(market.price)}</strong><span>{formatAssetPrice(depthPaths.high)}</span></div>
            </div>
            <div className="map-controls"><span><kbd>SCROLL</kbd> ZOOM</span><span><kbd>DRAG</kbd> ORBIT</span><span className="pointer-pan-control"><kbd>RIGHT DRAG</kbd> MOVE</span><span className="touch-pan-control"><kbd>1 FINGER</kbd> ORBIT · <kbd>2 FINGERS</kbd> MOVE / ZOOM</span><button type="button" onClick={resetView}>RESET</button></div>
          </aside>
        )}
        <button className={`depth-toggle ${depthOpen ? "open" : ""}`} type="button" onClick={() => setDepthOpen((current) => !current)} aria-expanded={depthOpen}><span>⌁</span> Order book depth <i>{depthOpen ? "⌄" : "⌃"}</i></button>

        {feedOpen && (
          <aside className="glass-panel market-feed-panel" aria-label={`Live ${asset.symbol} market feed`}>
            <div className="feed-header"><span>MARKET FEED</span><strong><i /> {connectionStatus === "live" ? "LIVE" : connectionStatus.toUpperCase()}</strong></div>
            <div className="market-feed-list">
              {feed.slice(0, 6).map((event, index) => (
                <article className={`market-feed-row ${event.side}`} key={event.id}>
                  <FeedIcon kind={event.kind} /><div><strong>{event.title}</strong><span>{event.detail}</span></div><b>{event.side === "neutral" ? event.time : `${event.side === "bull" ? "Bulls" : "Bears"} −${Math.max(5, Math.round(Math.abs(market.pressure) * 0.18) + 6 + index)} units`}</b>
                </article>
              ))}
            </div>
            <div className="feed-status"><span>{liveVenueCount} LIVE BOOKS</span><strong>{sourceNames}</strong></div>
          </aside>
        )}
        <button className={`battle-log-toggle ${feedOpen ? "open" : ""}`} type="button" onClick={() => setFeedOpen((current) => !current)} aria-expanded={feedOpen}><span>◩</span> Battle log <i>{feedOpen ? "⌄" : "⌃"}</i></button>
        <div className="stage-footnote"><span>{battlefieldBanner}</span><span>{market.latency} ms</span><span>Visualization only · not financial advice</span></div>
      </section>
    </main>
  );
}

export default function Home() {
  const initialAssets = DEFAULT_ASSET_IDS.map((id) => getTrackedAsset(id));
  const [trackedAssets, setTrackedAssets] = useState<TrackedAsset[]>(initialAssets);
  const [activeAssetId, setActiveAssetId] = useState<AssetId>(initialAssets[0].id);
  const [battlefieldActive, setBattlefieldActive] = useState(false);

  if (!battlefieldActive) {
    return <AssetLobby initialAssets={trackedAssets.slice(0, MAX_SELECTED_ASSETS)} onLaunch={(assets) => {
      const [asset] = assets;
      if (!asset) return;
      setTrackedAssets([asset]);
      setActiveAssetId(asset.id);
      setBattlefieldActive(true);
    }} />;
  }

  const activeAsset = getTrackedAsset(activeAssetId, trackedAssets);
  return (
    <BattlefieldDashboard
      key={activeAsset.id}
      asset={activeAsset}
      trackedAssets={trackedAssets}
      onChangeAsset={setActiveAssetId}
      onEditWatchlist={() => setBattlefieldActive(false)}
    />
  );
}
