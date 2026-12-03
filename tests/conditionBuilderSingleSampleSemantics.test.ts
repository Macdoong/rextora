import { expect, test } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import { defaultDefinition, validateCanonicalDefinition } from "../src/lib/rextora/strategy/definition/validator";

test("single-sample threshold conditions evaluate without requiring prior-bar history", () => {
  const candle: OhlcvCandle = {
    openTime: 0,
    closeTime: 59_999,
    open: 100,
    high: 101,
    low: 99,
    close: 100.5,
    volume: 10,
  };
  const volumeCondition = {
    id: "current-volume-threshold",
    type: "volume" as const,
    category: "indicator" as const,
    enabled: true,
    parameters: {},
    comparison: "above" as const,
    value: 5,
    validationStatus: "ok" as const,
  };
  const definition = defaultDefinition({
    strategyId: "single-sample-volume-threshold",
    strategyName: "Single sample volume threshold",
  });
  definition.entryConditions.long.children = [volumeCondition];
  expect(validateCanonicalDefinition(definition)).toEqual({ ok: true });

  expect(evaluateConditionNode(volumeCondition, { candles: [candle], bar: 0 })).toBe(true);
  expect(evaluateConditionNode({ ...volumeCondition, comparison: "cross_above" }, {
    candles: [candle],
    bar: 0,
  })).toBe(false);
});
