import assert from "node:assert/strict";
import test from "node:test";
import {
  battleUnitResolution,
  followFrontOffset,
  frontHasReachedVictoryImpact,
  formationXAtFront,
  HELICOPTER_INITIAL_FIRE_DELAY,
  HELICOPTER_RELOAD_TIME_MULTIPLIER,
  helicopterFireDelay,
  victoryFrontOffsetAtCamp,
  victoryFrontOffsetBeyondMap,
} from "../app/battlefieldMotion.ts";

const developmentPreviewMeta =
  /<meta(?=[^>]*\bname=["']codex-preview["'])(?=[^>]*\bcontent=["']development["'])[^>]*>/i;

test("renders development preview metadata", async () => {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  const response = await worker.fetch(
    new Request("http://localhost/", {
      headers: { accept: "text/html" },
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );

  assert.equal(response.status, 200);
  assert.match(
    response.headers.get("content-type") ?? "",
    /^text\/html\b/i,
  );
  assert.match(await response.text(), developmentPreviewMeta);
});

test("keeps both armies at a stable depth from the moving front", () => {
  const depths = [2.18, 3.65, 7.55];
  const frontPositions = [-9.5, -5.3, -1.1];

  frontPositions.forEach((frontX) => {
    depths.forEach((depth) => {
      const redX = formationXAtFront(frontX, "bear", depth);
      const greenX = formationXAtFront(frontX, "bull", depth);
      assert.ok(Math.abs(frontX - redX - depth) < 1e-10);
      assert.ok(Math.abs(greenX - frontX - depth) < 1e-10);
    });
  });
});

test("front following converges smoothly without overshooting", () => {
  [-4.2, 4.2].forEach((targetOffset) => {
    [1.3, 1.7, 2.4].forEach((responseRate) => {
      let offset = 0;
      for (let frame = 0; frame < 480; frame += 1) {
        const nextOffset = followFrontOffset(offset, targetOffset, 1 / 60, responseRate);
        assert.ok(Math.abs(targetOffset - nextOffset) <= Math.abs(targetOffset - offset));
        assert.ok(nextOffset >= Math.min(0, targetOffset));
        assert.ok(nextOffset <= Math.max(0, targetOffset));
        offset = nextOffset;
      }
      assert.ok(Math.abs(targetOffset - offset) < 0.001);
    });
  });
});

test("delays impact until the front reaches the camp, then conquers the full map", () => {
  const unshiftedFrontX = -5.3;
  const bearCampX = -18.15;
  const bullCampX = 18.15;
  const campHalfWidth = 3.75;
  const mapHalfWidth = 22.5;
  const mapClearance = 0.9;

  const bullImpactOffset = victoryFrontOffsetAtCamp(
    "bull",
    unshiftedFrontX,
    bearCampX,
    campHalfWidth,
  );
  const bearImpactOffset = victoryFrontOffsetAtCamp(
    "bear",
    unshiftedFrontX,
    bullCampX,
    campHalfWidth,
  );
  const bullVictoryOffset = victoryFrontOffsetBeyondMap(
    "bull",
    unshiftedFrontX,
    mapHalfWidth,
    mapClearance,
  );
  const bearVictoryOffset = victoryFrontOffsetBeyondMap(
    "bear",
    unshiftedFrontX,
    mapHalfWidth,
    mapClearance,
  );

  assert.equal(unshiftedFrontX + bullImpactOffset, bearCampX + campHalfWidth);
  assert.equal(unshiftedFrontX + bearImpactOffset, bullCampX - campHalfWidth);
  assert.ok(unshiftedFrontX + bullVictoryOffset < -mapHalfWidth);
  assert.ok(unshiftedFrontX + bearVictoryOffset > mapHalfWidth);
  assert.ok(bullVictoryOffset < bullImpactOffset);
  assert.ok(bearVictoryOffset > bearImpactOffset);

  assert.equal(frontHasReachedVictoryImpact("bull", bullImpactOffset + 0.01, bullImpactOffset), false);
  assert.equal(frontHasReachedVictoryImpact("bull", bullImpactOffset, bullImpactOffset), true);
  assert.equal(frontHasReachedVictoryImpact("bear", bearImpactOffset - 0.01, bearImpactOffset), false);
  assert.equal(frontHasReachedVictoryImpact("bear", bearImpactOffset, bearImpactOffset), true);
});

test("removes the defeated army and stops combat after nuclear impact", () => {
  assert.deepEqual(battleUnitResolution("bear", "bull"), {
    visible: false,
    canFight: false,
    canRespawn: false,
  });
  assert.deepEqual(battleUnitResolution("bull", "bear"), {
    visible: false,
    canFight: false,
    canRespawn: false,
  });
  assert.deepEqual(battleUnitResolution("bull", "bull"), {
    visible: true,
    canFight: false,
    canRespawn: false,
  });
});

test("uses a four-times longer helicopter reload time", () => {
  assert.equal(HELICOPTER_RELOAD_TIME_MULTIPLIER, 4);
  assert.equal(HELICOPTER_INITIAL_FIRE_DELAY, (0.8 / 3) * 4);
  assert.equal(helicopterFireDelay(0), (0.875 / 3) * 4);
  assert.equal(helicopterFireDelay(1), ((0.875 + 0.65) / 3) * 4);
  assert.equal(helicopterFireDelay(-1), (0.875 / 3) * 4);
  assert.equal(helicopterFireDelay(2), ((0.875 + 0.65) / 3) * 4);
});
