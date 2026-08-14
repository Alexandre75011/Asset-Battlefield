import assert from "node:assert/strict";
import test from "node:test";

import {
  resolveRockTargetCount,
  ROCK_PREVIOUS_QUANTITY_MULTIPLIER,
  ROCK_QUANTITY_MULTIPLIER,
  ROCK_QUANTITY_REDUCTION,
  selectRetainedRockIndices,
} from "../app/terrainLayout.ts";

test("halves the already reduced rock quantity", () => {
  assert.equal(ROCK_PREVIOUS_QUANTITY_MULTIPLIER, 0.5);
  assert.equal(ROCK_QUANTITY_REDUCTION, 0.5);
  assert.equal(ROCK_QUANTITY_MULTIPLIER, 0.25);
  assert.equal(resolveRockTargetCount(120), 30);
  assert.equal(resolveRockTargetCount(7), 2);
});

test("retains rocks evenly across the existing layout", () => {
  assert.deepEqual(selectRetainedRockIndices(10), [1, 5, 8]);
  assert.deepEqual(selectRetainedRockIndices(7), [1, 5]);
  assert.deepEqual(selectRetainedRockIndices(0), []);
});
