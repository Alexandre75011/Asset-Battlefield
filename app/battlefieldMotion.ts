export type BattlefieldSide = "bull" | "bear";

export const HELICOPTER_RELOAD_TIME_MULTIPLIER = 4;
export const HELICOPTER_INITIAL_FIRE_DELAY = (0.8 / 3) * HELICOPTER_RELOAD_TIME_MULTIPLIER;

export function helicopterFireDelay(randomValue: number) {
  const normalizedRandom = Math.min(1, Math.max(0, randomValue));
  return ((0.875 + normalizedRandom * 0.65) / 3) * HELICOPTER_RELOAD_TIME_MULTIPLIER;
}

export function formationXAtFront(
  frontX: number,
  side: BattlefieldSide,
  territoryDepth: number,
  advance = 0,
) {
  const territoryDirection = side === "bull" ? 1 : -1;
  return frontX + territoryDirection * (territoryDepth - advance);
}

export function followFrontOffset(
  currentOffset: number,
  targetOffset: number,
  delta: number,
  responseRate: number,
) {
  const blend = 1 - Math.exp(-Math.max(0, delta) * Math.max(0, responseRate));
  return currentOffset + (targetOffset - currentOffset) * blend;
}

export function victoryFrontOffsetAtCamp(
  winner: BattlefieldSide,
  unshiftedFrontXAtLosingCamp: number,
  losingCampX: number,
  campHalfWidth: number,
) {
  const innerEdgeDirection = winner === "bull" ? 1 : -1;
  return (
    losingCampX +
    innerEdgeDirection * Math.abs(campHalfWidth) -
    unshiftedFrontXAtLosingCamp
  );
}

export function victoryFrontOffsetBeyondMap(
  winner: BattlefieldSide,
  unshiftedFrontOriginX: number,
  mapHalfWidth: number,
  clearance: number,
) {
  const conquestDirection = winner === "bull" ? -1 : 1;
  const targetFrontX = conquestDirection * (
    Math.abs(mapHalfWidth) + Math.abs(clearance)
  );
  return targetFrontX - unshiftedFrontOriginX;
}

export function frontHasReachedVictoryImpact(
  winner: BattlefieldSide,
  currentOffset: number,
  impactOffset: number,
) {
  return winner === "bull"
    ? currentOffset <= impactOffset
    : currentOffset >= impactOffset;
}

export function battleUnitResolution(
  side: BattlefieldSide,
  winner: BattlefieldSide,
) {
  return {
    visible: side === winner,
    canFight: false,
    canRespawn: false,
  } as const;
}
