export type TreeCampSide = "bear" | "bull";

export type TreeClusterDefinition = {
  side: TreeCampSide;
  x: number;
  z: number;
  radiusX: number;
  radiusZ: number;
  count: number;
  spread: number;
};

export const TREE_PREVIOUS_QUANTITY_MULTIPLIER = 0.6;
export const TREE_QUANTITY_INCREASE = 1.2;
export const TREE_QUANTITY_MULTIPLIER =
  TREE_PREVIOUS_QUANTITY_MULTIPLIER * TREE_QUANTITY_INCREASE;
export const TREE_BASE_TARGET_MULTIPLIER = 2.88;
export const TREE_EXISTING_LAYOUT_MULTIPLIER = 0.9;
export const TREE_CLUSTER_NEIGHBOR_RADIUS = 0.9;
export const TREE_OPPOSITE_CORNER_X_RATIO = 0.18;
export const TREE_OPPOSITE_CORNER_Z_RATIO = 0.12;

export const TREE_LAYOUT_SEEDS = {
  cluster: {
    bear: 0x10a7e5,
    bull: 0xb7134d,
  },
  extra: {
    bear: 0x51d63e,
    bull: 0xc4927b,
  },
  noise: {
    bear: 17,
    bull: 83,
  },
  scattered: 0x73b2a1,
} as const;

// Deliberately different silhouettes on each side: the bull forest is not a
// reflected copy of the bear forest, and each camp also uses its own RNG seed.
export const TREE_CLUSTER_LAYOUT: readonly TreeClusterDefinition[] = [
  { side: "bear", x: -15.3, z: 4.65, radiusX: 5.9, radiusZ: 3.85, count: 114, spread: 1.75 },
  { side: "bear", x: -18.2, z: -4.2, radiusX: 4.6, radiusZ: 3.2, count: 82, spread: 1.82 },
  { side: "bear", x: -20.15, z: 1.05, radiusX: 3.85, radiusZ: 2.75, count: 58, spread: 1.68 },
  { side: "bear", x: -10.4, z: -6.45, radiusX: 4.85, radiusZ: 3.4, count: 78, spread: 1.7 },
  { side: "bear", x: -8.8, z: 5.9, radiusX: 4.15, radiusZ: 3.05, count: 56, spread: 1.76 },
  { side: "bull", x: 15.1, z: -3.45, radiusX: 5.45, radiusZ: 4.2, count: 108, spread: 1.78 },
  { side: "bull", x: 19, z: 5.25, radiusX: 4.2, radiusZ: 3.85, count: 94, spread: 1.7 },
  { side: "bull", x: 20.4, z: 0.45, radiusX: 3.45, radiusZ: 3.05, count: 52, spread: 1.64 },
  { side: "bull", x: 10.7, z: 3.7, radiusX: 5.4, radiusZ: 3.25, count: 91, spread: 1.76 },
  { side: "bull", x: 3.6, z: 7.05, radiusX: 4.8, radiusZ: 2.55, count: 63, spread: 1.69 },
  { side: "bull", x: 7.1, z: -6.7, radiusX: 3.6, radiusZ: 3.25, count: 60, spread: 1.73 },
];

function safeTreeCount(treeCount: number) {
  return Number.isFinite(treeCount)
    ? Math.max(0, Math.round(treeCount))
    : 0;
}

export function resolveTreeCandidateCount(baseTreeCount: number) {
  const safeBaseCount = safeTreeCount(baseTreeCount);
  const previousTarget = Math.round(safeBaseCount * TREE_BASE_TARGET_MULTIPLIER);
  return Math.round(previousTarget * TREE_EXISTING_LAYOUT_MULTIPLIER);
}

export function resolveTreeTargetCount(currentTreeCount: number) {
  return Math.round(safeTreeCount(currentTreeCount) * TREE_QUANTITY_MULTIPLIER);
}

export function resolvePreviousTreeTargetCount(currentTreeCount: number) {
  return Math.round(
    safeTreeCount(currentTreeCount) * TREE_PREVIOUS_QUANTITY_MULTIPLIER,
  );
}

export function isOppositeCampCorner(
  point: { x: number; z: number },
  mapWidth: number,
  mapDepth: number,
) {
  const minimumX = Math.abs(mapWidth) * TREE_OPPOSITE_CORNER_X_RATIO;
  const minimumZ = Math.abs(mapDepth) * TREE_OPPOSITE_CORNER_Z_RATIO;
  return (
    (point.x <= -minimumX && point.z >= minimumZ) ||
    (point.x >= minimumX && point.z <= -minimumZ)
  );
}

export function selectClusteredTreeIndices(
  points: readonly { x: number; z: number }[],
  targetCount: number,
  neighborRadius = TREE_CLUSTER_NEIGHBOR_RADIUS,
) {
  const safeTargetCount = Math.min(points.length, safeTreeCount(targetCount));
  if (safeTargetCount === 0) return [];
  if (safeTargetCount === points.length) return points.map((_, index) => index);

  const safeNeighborRadius = Number.isFinite(neighborRadius) && neighborRadius > 0
    ? neighborRadius
    : TREE_CLUSTER_NEIGHBOR_RADIUS;
  const neighborRadiusSquared = safeNeighborRadius ** 2;
  const scored = points.map((point, index) => {
    let neighborCount = 0;
    let nearestNeighborSquared = Number.POSITIVE_INFINITY;

    points.forEach((candidate, candidateIndex) => {
      if (candidateIndex === index) return;
      const distanceSquared = (candidate.x - point.x) ** 2 + (candidate.z - point.z) ** 2;
      nearestNeighborSquared = Math.min(nearestNeighborSquared, distanceSquared);
      if (distanceSquared <= neighborRadiusSquared) neighborCount += 1;
    });

    return { index, neighborCount, nearestNeighborSquared };
  });

  scored.sort((left, right) =>
    right.neighborCount - left.neighborCount ||
    left.nearestNeighborSquared - right.nearestNeighborSquared ||
    left.index - right.index
  );
  const retained = new Set(scored.slice(0, safeTargetCount).map(({ index }) => index));
  return points.flatMap((_, index) => retained.has(index) ? [index] : []);
}

export function selectOppositeCornerExpandedTreeIndices(
  points: readonly { x: number; z: number }[],
  previousTargetCount: number,
  targetCount: number,
  mapWidth: number,
  mapDepth: number,
) {
  const safeTargetCount = Math.min(points.length, safeTreeCount(targetCount));
  const safePreviousTargetCount = Math.min(
    safeTargetCount,
    safeTreeCount(previousTargetCount),
  );
  const retained = new Set(
    selectClusteredTreeIndices(points, safePreviousTargetCount),
  );

  const addDensestCandidates = (
    candidates: readonly { point: { x: number; z: number }; index: number }[],
    requestedCount: number,
  ) => {
    const localIndices = selectClusteredTreeIndices(
      candidates.map(({ point }) => point),
      Math.min(requestedCount, candidates.length),
    );
    localIndices.forEach((localIndex) => retained.add(candidates[localIndex].index));
  };

  let remainingCount = safeTargetCount - retained.size;
  if (remainingCount <= 0) {
    return points.flatMap((_, index) => retained.has(index) ? [index] : []);
  }

  const available = points.flatMap((point, index) =>
    retained.has(index) ? [] : [{ point, index }],
  );
  const cornerCandidates = available.filter(({ point }) =>
    isOppositeCampCorner(point, mapWidth, mapDepth),
  );
  addDensestCandidates(cornerCandidates, remainingCount);

  remainingCount = safeTargetCount - retained.size;
  if (remainingCount > 0) {
    const fallbackCandidates = available.filter(({ index }) => !retained.has(index));
    addDensestCandidates(fallbackCandidates, remainingCount);
  }

  return points.flatMap((_, index) => retained.has(index) ? [index] : []);
}
