export type Venue = "Binance" | "Coinbase" | "Kraken";

export type VenueTicker = {
  lastPrice: number;
  change: number;
  quoteVolume: number;
  updatedAt: number;
};

export type ConsolidatedTicker = {
  lastPrice: number;
  change: number;
  quoteVolume: number;
  venues: Venue[];
  signature: string;
};

export const VENUES: Venue[] = ["Binance", "Coinbase", "Kraken"];
export const TICKER_STALE_MS = 20_000;
export const MAX_PRICE_DEVIATION = 0.05;
export const TICK_DEADZONE_PERCENT = 0.00005;

const TRUST_ORDER: Venue[] = ["Binance", "Kraken", "Coinbase"];

function median(values: number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function relativeDistance(value: number, reference: number) {
  return Math.abs(value - reference) / Math.max(Math.abs(reference), Number.EPSILON);
}

function isFreshTicker(ticker: VenueTicker | undefined, now: number): ticker is VenueTicker {
  return Boolean(
    ticker &&
      Number.isFinite(ticker.lastPrice) &&
      ticker.lastPrice > 0 &&
      Number.isFinite(ticker.updatedAt) &&
      now - ticker.updatedAt >= 0 &&
      now - ticker.updatedAt <= TICKER_STALE_MS,
  );
}

export function consolidateVenueTickers(
  tickers: Partial<Record<Venue, VenueTicker>>,
  previousPrice: number,
  now = Date.now(),
): ConsolidatedTicker | undefined {
  const candidates = VENUES.flatMap((venue) => {
    const ticker = tickers[venue];
    return isFreshTicker(ticker, now) ? [{ venue, ticker }] : [];
  });

  if (!candidates.length) return undefined;

  let anchorPrice: number;
  if (candidates.length >= 3) {
    anchorPrice = median(candidates.map(({ ticker }) => ticker.lastPrice));
  } else if (candidates.length === 2) {
    const [first, second] = candidates;
    const pairMidpoint = median([first.ticker.lastPrice, second.ticker.lastPrice]);
    const pairDeviation = relativeDistance(first.ticker.lastPrice, second.ticker.lastPrice);

    if (pairDeviation <= MAX_PRICE_DEVIATION) {
      anchorPrice = pairMidpoint;
    } else {
      const closestToPrevious = previousPrice > 0
        ? [...candidates].sort(
            (left, right) =>
              relativeDistance(left.ticker.lastPrice, previousPrice) -
              relativeDistance(right.ticker.lastPrice, previousPrice),
          )[0]
        : undefined;
      const trusted = TRUST_ORDER
        .map((venue) => candidates.find((candidate) => candidate.venue === venue))
        .find(Boolean);
      anchorPrice = (closestToPrevious ?? trusted ?? first).ticker.lastPrice;
    }
  } else {
    const [{ venue, ticker }] = candidates;
    if (
      venue === "Coinbase" &&
      previousPrice > 0 &&
      relativeDistance(ticker.lastPrice, previousPrice) > MAX_PRICE_DEVIATION
    ) {
      return undefined;
    }
    anchorPrice = ticker.lastPrice;
  }

  const accepted = candidates.filter(
    ({ ticker }) => relativeDistance(ticker.lastPrice, anchorPrice) <= MAX_PRICE_DEVIATION,
  );
  if (!accepted.length) return undefined;

  const validChanges = accepted
    .map(({ ticker }) => ticker.change)
    .filter((change) => Number.isFinite(change) && Math.abs(change) <= 1_000);
  const venues = accepted.map(({ venue }) => venue).sort(
    (left, right) => VENUES.indexOf(left) - VENUES.indexOf(right),
  );

  return {
    lastPrice: median(accepted.map(({ ticker }) => ticker.lastPrice)),
    change: validChanges.length ? median(validChanges) : 0,
    quoteVolume: accepted.reduce(
      (total, { ticker }) =>
        total + (Number.isFinite(ticker.quoteVolume) && ticker.quoteVolume > 0 ? ticker.quoteVolume : 0),
      0,
    ),
    venues,
    signature: venues.join("|"),
  };
}

export function calculateTickChange(previousPrice: number, currentPrice: number) {
  if (
    !Number.isFinite(previousPrice) ||
    !Number.isFinite(currentPrice) ||
    previousPrice <= 0 ||
    currentPrice <= 0
  ) {
    return 0;
  }

  const change = ((currentPrice - previousPrice) / previousPrice) * 100;
  return Math.abs(change) < TICK_DEADZONE_PERCENT ? 0 : change;
}
