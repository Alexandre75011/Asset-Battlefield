import assert from "node:assert/strict";
import test from "node:test";

import {
  isOppositeCampCorner,
  resolveTreeCandidateCount,
  resolvePreviousTreeTargetCount,
  resolveTreeTargetCount,
  selectClusteredTreeIndices,
  selectOppositeCornerExpandedTreeIndices,
  TREE_CLUSTER_LAYOUT,
  TREE_EXISTING_LAYOUT_MULTIPLIER,
  TREE_LAYOUT_SEEDS,
  TREE_PREVIOUS_QUANTITY_MULTIPLIER,
  TREE_QUANTITY_INCREASE,
  TREE_QUANTITY_MULTIPLIER,
} from "../app/treeLayout.ts";

test("increases the current tree quantity by twenty percent", () => {
  const baseCount = 1_000;
  const previousTarget = Math.round(baseCount * 2.88);
  const currentTarget = Math.round(previousTarget * TREE_EXISTING_LAYOUT_MULTIPLIER);
  const previousTreeCount = resolvePreviousTreeTargetCount(currentTarget);
  assert.equal(TREE_PREVIOUS_QUANTITY_MULTIPLIER, 0.6);
  assert.equal(TREE_QUANTITY_INCREASE, 1.2);
  assert.ok(Math.abs(TREE_QUANTITY_MULTIPLIER - 0.72) < Number.EPSILON);
  assert.equal(resolveTreeCandidateCount(baseCount), currentTarget);
  assert.equal(
    resolveTreeTargetCount(currentTarget),
    Math.round(previousTreeCount * TREE_QUANTITY_INCREASE),
  );
});

test("removes isolated trees before compact forest trees", () => {
  const points = [
    { x: 0, z: 0 },
    { x: 0.25, z: 0 },
    { x: 0, z: 0.25 },
    { x: 0.25, z: 0.25 },
    { x: 5, z: 5 },
    { x: -5, z: -5 },
  ];
  assert.deepEqual(selectClusteredTreeIndices(points, 4, 0.6), [0, 1, 2, 3]);
});

test("adds the extra trees in the two corners opposite the camps", () => {
  const points = [
    { x: 0, z: 0 },
    { x: 0.2, z: 0 },
    { x: 0, z: 0.2 },
    { x: 0.2, z: 0.2 },
    { x: -10, z: 5 },
    { x: -10.2, z: 5 },
    { x: 10, z: -5 },
    { x: 10.2, z: -5 },
  ];
  const retained = selectOppositeCornerExpandedTreeIndices(
    points,
    4,
    6,
    45,
    26,
  );
  assert.deepEqual(retained.slice(0, 4), [0, 1, 2, 3]);
  retained.slice(4).forEach((index) => {
    assert.equal(isOppositeCampCorner(points[index], 45, 26), true);
  });
  assert.equal(isOppositeCampCorner({ x: -10, z: -5 }, 45, 26), false);
  assert.equal(isOppositeCampCorner({ x: 10, z: 5 }, 45, 26), false);
});

test("uses independent, non-mirrored forest layouts for both camps", () => {
  assert.notEqual(TREE_LAYOUT_SEEDS.cluster.bear, TREE_LAYOUT_SEEDS.cluster.bull);
  assert.notEqual(TREE_LAYOUT_SEEDS.extra.bear, TREE_LAYOUT_SEEDS.extra.bull);
  assert.notEqual(TREE_LAYOUT_SEEDS.noise.bear, TREE_LAYOUT_SEEDS.noise.bull);

  const bearClusters = TREE_CLUSTER_LAYOUT.filter((cluster) => cluster.side === "bear");
  const bullClusters = TREE_CLUSTER_LAYOUT.filter((cluster) => cluster.side === "bull");
  assert.ok(bearClusters.length > 0);
  assert.ok(bullClusters.length > 0);

  bearClusters.forEach((bearCluster) => {
    const nearestMirroredBull = Math.min(
      ...bullClusters.map((bullCluster) => Math.hypot(
        bearCluster.x + bullCluster.x,
        bearCluster.z + bullCluster.z,
      )),
    );
    assert.ok(nearestMirroredBull > 1);
  });
});
