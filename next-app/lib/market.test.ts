import test from "node:test";
import assert from "node:assert/strict";
import { selectStructuralTradeLevels, type Level } from "./market";

const level = (price: number, side: "support" | "resistance", strength: Level["strength"]): Level => ({
  price, side, touches: strength === "قوية" ? 8 : strength === "متوسطة" ? 3 : 1,
  timeframes: ["15m"], strength, flipped: false, score: strength === "قوية" ? 12 : strength === "متوسطة" ? 6 : 2,
});

test("trade geometry skips nearer watch-only pivots and selects nearest structural levels", () => {
  const selected = selectStructuralTradeLevels([
    level(99_900, "support", "مراقبة"),
    level(99_700, "support", "متوسطة"),
    level(100_100, "resistance", "مراقبة"),
    level(100_400, "resistance", "قوية"),
  ], 100_000);

  assert.deepEqual(selected, { support: 99_700, resistance: 100_400 });
});

test("trade geometry accepts flipped levels by their actual position around entry", () => {
  const flippedSupport = { ...level(99_800, "resistance", "قوية"), flipped: true };
  const flippedResistance = { ...level(100_200, "support", "متوسطة"), flipped: true };
  const selected = selectStructuralTradeLevels([flippedSupport, flippedResistance], 100_000);

  assert.deepEqual(selected, { support: 99_800, resistance: 100_200 });
});

test("trade geometry returns null when no structural level exists on a side", () => {
  const selected = selectStructuralTradeLevels([
    level(99_900, "support", "مراقبة"),
    level(100_100, "resistance", "مراقبة"),
  ], 100_000);

  assert.deepEqual(selected, { support: null, resistance: null });
  assert.deepEqual(selectStructuralTradeLevels([level(99_000, "support", "قوية")], 0), { support: null, resistance: null });
});
