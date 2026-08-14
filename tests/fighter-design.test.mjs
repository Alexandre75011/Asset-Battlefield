import assert from "node:assert/strict";
import test from "node:test";

import {
  STEALTH_FIGHTER_AIRFRAME,
  STEALTH_FIGHTER_ENGINE_OFFSETS,
  STEALTH_FIGHTER_FIN_CANT_RADIANS,
  STEALTH_FIGHTER_FIN_PROFILE,
  STEALTH_FIGHTER_TAILPLANE,
} from "../app/fighterDesign.ts";

test("uses a long-nosed wide stealth fighter planform", () => {
  const longitudinal = STEALTH_FIGHTER_AIRFRAME.map(([x]) => x);
  const lateral = STEALTH_FIGHTER_AIRFRAME.map(([, z]) => z);
  assert.ok(Math.max(...longitudinal) >= 1.75);
  assert.ok(Math.min(...longitudinal) <= -1.6);
  assert.ok(Math.max(...lateral) - Math.min(...lateral) >= 2.6);
  assert.ok(STEALTH_FIGHTER_AIRFRAME.length >= 16);
});

test("uses twin engines, canted fins, and separate rear stabilizers", () => {
  assert.deepEqual(STEALTH_FIGHTER_ENGINE_OFFSETS, [-0.19, 0.19]);
  assert.ok(STEALTH_FIGHTER_FIN_CANT_RADIANS > 0.25);
  assert.ok(STEALTH_FIGHTER_FIN_PROFILE.length >= 4);
  assert.ok(STEALTH_FIGHTER_TAILPLANE.some(([, z]) => z >= 0.85));
});
