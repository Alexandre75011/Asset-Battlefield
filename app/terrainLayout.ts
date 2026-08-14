export const ROCK_PREVIOUS_QUANTITY_MULTIPLIER = 0.5;
export const ROCK_QUANTITY_REDUCTION = 0.5;
export const ROCK_QUANTITY_MULTIPLIER =
  ROCK_PREVIOUS_QUANTITY_MULTIPLIER * ROCK_QUANTITY_REDUCTION;

function safeCount(count: number) {
  return Number.isFinite(count) ? Math.max(0, Math.round(count)) : 0;
}

export function resolveRockTargetCount(currentRockCount: number) {
  return Math.round(safeCount(currentRockCount) * ROCK_QUANTITY_MULTIPLIER);
}

export function selectRetainedRockIndices(currentRockCount: number) {
  const safeCurrentCount = safeCount(currentRockCount);
  const targetCount = resolveRockTargetCount(safeCurrentCount);
  if (targetCount === 0) return [];

  return Array.from({ length: targetCount }, (_, index) =>
    Math.min(
      safeCurrentCount - 1,
      Math.floor(((index + 0.5) * safeCurrentCount) / targetCount),
    )
  );
}
