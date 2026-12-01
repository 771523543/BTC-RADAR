import test from "node:test";
import assert from "node:assert/strict";
import { buildSharedTradeLevels } from "./trade-engine";

test("uses mirrored LONG and SHORT stop/target geometry", () => {
  const long = buildSharedTradeLevels({
    direction: "LONG", entry: 1_000, atr: 10, support: 980, resistance: 1_040,
  });
  const short = buildSharedTradeLevels({
    direction: "SHORT", entry: 1_000, atr: 10, support: 960, resistance: 1_020,
  });

  assert.equal(long.valid, true);
  assert.equal(short.valid, true);
  assert.equal(long.riskDistance, short.riskDistance);
  assert.equal(long.availableReward, short.availableReward);
  assert.equal(long.rewardRiskRatio, short.rewardRiskRatio);
  assert.equal(long.stopLoss, 977.5);
  assert.equal(short.stopLoss, 1_022.5);
  assert.equal(long.takeProfit1, 1_033.75);
  assert.equal(short.takeProfit1, 966.25);
});

test("rejects insufficient opposing-level room symmetrically", () => {
  const long = buildSharedTradeLevels({
    direction: "LONG", entry: 1_000, atr: 10, support: 980, resistance: 1_015,
  });
  const short = buildSharedTradeLevels({
    direction: "SHORT", entry: 1_000, support: 985, resistance: 1_020, atr: 10,
  });

  assert.equal(long.valid, false);
  assert.equal(short.valid, false);
  assert.equal(long.riskDistance, 22.5);
  assert.equal(short.riskDistance, 22.5);
  assert.equal(long.availableReward, 15);
  assert.equal(short.availableReward, 15);
  assert.equal(long.rewardRiskRatio, 14.25 / 22.5);
  assert.equal(short.rewardRiskRatio, 14.25 / 22.5);
  assert.match(long.reason, /1\.5R/);
  assert.match(short.reason, /1\.5R/);
});

test("does not use an invalidation level located on the wrong side of entry", () => {
  const long = buildSharedTradeLevels({
    direction: "LONG", entry: 1_000, atr: 10, support: 1_010, resistance: 1_050,
  });
  const short = buildSharedTradeLevels({
    direction: "SHORT", entry: 1_000, atr: 10, support: 950, resistance: 990,
  });

  assert.equal(long.valid, true);
  assert.equal(short.valid, true);
  assert.equal(long.riskDistance, 12);
  assert.equal(short.riskDistance, 12);
});
