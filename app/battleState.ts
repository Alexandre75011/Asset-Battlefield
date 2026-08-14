export type BattleWinner = "bull" | "bear";

export type BattlePriceState = {
  price: number;
  priceVerified: boolean;
  lowerBound: number;
  upperBound: number;
  winner: BattleWinner | null;
};

export const BATTLE_BOUND_PERCENT = 0.35;
export const BATTLE_MAX_FRONT_OFFSET = 6.4;
export const AUTO_BATTLE_RESTART_DELAY_MS = 5_000;

export function autoBattleRestartCountdown(remainingMs: number) {
  if (!Number.isFinite(remainingMs)) {
    return Math.ceil(AUTO_BATTLE_RESTART_DELAY_MS / 1_000);
  }
  return Math.max(0, Math.ceil(remainingMs / 1_000));
}

export function resolveBattleBounds(
  referencePrice: number,
  distancePercent = BATTLE_BOUND_PERCENT,
) {
  const safePrice = Number.isFinite(referencePrice) && referencePrice > 0 ? referencePrice : 1;
  const safeDistance = Number.isFinite(distancePercent) && distancePercent > 0
    ? distancePercent
    : BATTLE_BOUND_PERCENT;
  const distanceRatio = safeDistance / 100;
  const distance = safePrice * distanceRatio;
  return {
    lower: safePrice - distance,
    upper: safePrice + distance,
    distancePercent: safeDistance,
  };
}

export function determineBattleWinner(
  price: number,
  lowerBound: number,
  upperBound: number,
): BattleWinner | null {
  if (price >= upperBound) return "bull";
  if (price <= lowerBound) return "bear";
  return null;
}

export function battleProgressFromOpening(
  price: number,
  lowerBound: number,
  upperBound: number,
) {
  if (
    !Number.isFinite(price) ||
    !Number.isFinite(lowerBound) ||
    !Number.isFinite(upperBound) ||
    upperBound <= lowerBound
  ) return 0;
  const openingPrice = (lowerBound + upperBound) / 2;
  const halfRange = (upperBound - lowerBound) / 2;
  return Math.min(1, Math.max(-1, (price - openingPrice) / halfRange));
}

export function battleChangePercentFromOpening(
  price: number,
  lowerBound: number,
  upperBound: number,
) {
  if (
    !Number.isFinite(lowerBound) ||
    !Number.isFinite(upperBound) ||
    upperBound <= lowerBound
  ) return 0;
  const openingPrice = (lowerBound + upperBound) / 2;
  if (!Number.isFinite(openingPrice) || openingPrice <= 0 || !Number.isFinite(price)) return 0;
  return ((price - openingPrice) / openingPrice) * 100;
}

export function battleFrontOffsetFromPrice(
  price: number,
  lowerBound: number,
  upperBound: number,
) {
  const progress = battleProgressFromOpening(price, lowerBound, upperBound);
  return progress === 0 ? 0 : -progress * BATTLE_MAX_FRONT_OFFSET;
}

export function newlyResolvedBattleWinner(
  previousWinner: BattleWinner | null,
  nextWinner: BattleWinner | null,
): BattleWinner | null {
  return previousWinner === null ? nextWinner : null;
}

export function resetBattleAtPrice<T extends BattlePriceState>(
  previous: T,
  openingPrice: number,
): T {
  const fallbackPrice = Number.isFinite(previous.price) && previous.price > 0
    ? previous.price
    : 1;
  const safeOpeningPrice = Number.isFinite(openingPrice) && openingPrice > 0
    ? openingPrice
    : fallbackPrice;
  const bounds = resolveBattleBounds(safeOpeningPrice);
  return {
    ...previous,
    price: safeOpeningPrice,
    priceVerified: true,
    lowerBound: bounds.lower,
    upperBound: bounds.upper,
    winner: null,
  };
}

export function applyBattlePriceSample<T extends BattlePriceState>(
  previous: T,
  nextPrice: number,
): T {
  if (!Number.isFinite(nextPrice) || nextPrice <= 0) return previous;
  const bounds = previous.priceVerified
    ? { lower: previous.lowerBound, upper: previous.upperBound }
    : resolveBattleBounds(nextPrice);
  return {
    ...previous,
    price: nextPrice,
    priceVerified: true,
    lowerBound: bounds.lower,
    upperBound: bounds.upper,
    winner: previous.winner ?? determineBattleWinner(nextPrice, bounds.lower, bounds.upper),
  };
}
