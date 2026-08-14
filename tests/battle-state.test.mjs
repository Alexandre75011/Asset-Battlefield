import assert from "node:assert/strict";
import test from "node:test";

import {
  applyBattlePriceSample,
  AUTO_BATTLE_RESTART_DELAY_MS,
  BATTLE_BOUND_PERCENT,
  BATTLE_MAX_FRONT_OFFSET,
  autoBattleRestartCountdown,
  battleChangePercentFromOpening,
  battleFrontOffsetFromPrice,
  battleProgressFromOpening,
  determineBattleWinner,
  newlyResolvedBattleWinner,
  resetBattleAtPrice,
  resolveBattleBounds,
} from "../app/battleState.ts";

function battleState() {
  return {
    price: 100,
    priceVerified: false,
    lowerBound: 0,
    upperBound: 0,
    winner: null,
  };
}

test("anchors ±0.35% victory bounds to the first verified live price", () => {
  assert.equal(BATTLE_BOUND_PERCENT, 0.35);
  const opened = applyBattlePriceSample(battleState(), 100);
  assert.equal(opened.priceVerified, true);
  assert.ok(Math.abs(opened.lowerBound - 99.65) < 1e-12);
  assert.ok(Math.abs(opened.upperBound - 100.35) < 1e-12);

  const refreshed = applyBattlePriceSample(opened, 100.2);
  assert.equal(refreshed.price, 100.2);
  assert.equal(refreshed.lowerBound, opened.lowerBound);
  assert.equal(refreshed.upperBound, opened.upperBound);
});

test("declares bulls or bears at the fixed victory boundaries", () => {
  const bounds = resolveBattleBounds(100);
  assert.equal(determineBattleWinner(100.3499, bounds.lower, bounds.upper), null);
  assert.equal(determineBattleWinner(100.35, bounds.lower, bounds.upper), "bull");
  assert.equal(determineBattleWinner(99.6501, bounds.lower, bounds.upper), null);
  assert.equal(determineBattleWinner(99.65, bounds.lower, bounds.upper), "bear");
});

test("keeps bulls ahead after a micro-drop that remains above the opening price", () => {
  const bounds = resolveBattleBounds(100);
  const afterRise = battleFrontOffsetFromPrice(100.075, bounds.lower, bounds.upper);
  const afterMicroDrop = battleFrontOffsetFromPrice(100.05, bounds.lower, bounds.upper);

  assert.ok(afterRise < 0, "bulls should lead after the price rises above opening");
  assert.ok(afterMicroDrop < 0, "bulls should still lead while price remains above opening");
  assert.ok(Math.abs(afterMicroDrop) < Math.abs(afterRise), "the micro-drop should reduce, not erase, the lead");
  assert.ok(Math.abs(afterMicroDrop + BATTLE_MAX_FRONT_OFFSET / 7) < 1e-10);
  assert.ok(Math.abs(battleProgressFromOpening(100.05, bounds.lower, bounds.upper) - 1 / 7) < 1e-10);
  assert.ok(Math.abs(battleChangePercentFromOpening(100.05, bounds.lower, bounds.upper) - 0.05) < 1e-10);
});

test("maps the opening price to equality and both bounds to complete victory", () => {
  const bounds = resolveBattleBounds(100);
  assert.equal(battleFrontOffsetFromPrice(100, bounds.lower, bounds.upper), 0);
  assert.equal(battleFrontOffsetFromPrice(bounds.upper, bounds.lower, bounds.upper), -BATTLE_MAX_FRONT_OFFSET);
  assert.equal(battleFrontOffsetFromPrice(bounds.lower, bounds.lower, bounds.upper), BATTLE_MAX_FRONT_OFFSET);
});

test("keeps the first winner locked after later price samples", () => {
  const opened = applyBattlePriceSample(battleState(), 100);
  const bullVictory = applyBattlePriceSample(opened, 100.7);
  assert.equal(bullVictory.winner, "bull");
  assert.equal(applyBattlePriceSample(bullVictory, 99).winner, "bull");
});

test("announces a winner exactly once regardless of which live stream resolves it", () => {
  assert.equal(newlyResolvedBattleWinner(null, null), null);
  assert.equal(newlyResolvedBattleWinner(null, "bull"), "bull");
  assert.equal(newlyResolvedBattleWinner(null, "bear"), "bear");
  assert.equal(newlyResolvedBattleWinner("bull", "bull"), null);
  assert.equal(newlyResolvedBattleWinner("bear", "bear"), null);
});

test("starts a new battle around a fresh live price", () => {
  const opened = applyBattlePriceSample(battleState(), 100);
  const completed = applyBattlePriceSample(opened, 100.5);
  assert.equal(completed.winner, "bull");

  const restarted = resetBattleAtPrice(completed, 101.25);
  assert.equal(restarted.price, 101.25);
  assert.equal(restarted.priceVerified, true);
  assert.equal(restarted.winner, null);
  assert.ok(Math.abs(restarted.lowerBound - 100.895625) < 1e-12);
  assert.ok(Math.abs(restarted.upperBound - 101.604375) < 1e-12);

  const nextTick = applyBattlePriceSample(restarted, 101.3);
  assert.equal(nextTick.winner, null);
  assert.equal(nextTick.lowerBound, restarted.lowerBound);
  assert.equal(nextTick.upperBound, restarted.upperBound);
});

test("counts down to the automatic next battle", () => {
  assert.equal(AUTO_BATTLE_RESTART_DELAY_MS, 5_000);
  assert.equal(autoBattleRestartCountdown(5_000), 5);
  assert.equal(autoBattleRestartCountdown(4_001), 5);
  assert.equal(autoBattleRestartCountdown(4_000), 4);
  assert.equal(autoBattleRestartCountdown(1), 1);
  assert.equal(autoBattleRestartCountdown(0), 0);
  assert.equal(autoBattleRestartCountdown(-250), 0);
});

test("ignores invalid live prices without moving the battle", () => {
  const opened = applyBattlePriceSample(battleState(), 100);
  assert.equal(applyBattlePriceSample(opened, Number.NaN), opened);
  assert.equal(applyBattlePriceSample(opened, 0), opened);
});
