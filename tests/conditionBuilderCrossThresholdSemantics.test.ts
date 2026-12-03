import { expect, test } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import type { LeafCondition } from "../src/lib/rextora/strategy/definition/types";

function candlesFromCloses(closes: number[]): OhlcvCandle[] {
  return closes.map((close, index) => ({
    openTime: index * 60_000,
    closeTime: (index + 1) * 60_000 - 1,
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    volume: 1_000,
  }));
}

function rocCondition(comparison: "cross_above" | "cross_below", threshold: number): LeafCondition {
  return {
    id: `roc-${comparison}-${threshold}`,
    type: "roc",
    category: "indicator",
    enabled: true,
    parameters: { period: 1 },
    comparison,
    value: threshold,
    validationStatus: "ok",
  };
}

test("ROC cross operators compare both samples to the configured threshold", () => {
  const neverCrossedAbove = candlesFromCloses([100, 102, 103]);
  const crossedAbove = candlesFromCloses([100, 100, 106]);
  const neverCrossedBelow = candlesFromCloses([100, 98, 97]);
  const crossedBelow = candlesFromCloses([100, 100, 98]);

  expect(evaluateConditionNode(rocCondition("cross_above", 10), {
    candles: neverCrossedAbove,
    bar: 2,
  })).toBe(false);
  expect(evaluateConditionNode(rocCondition("cross_above", 5), {
    candles: crossedAbove,
    bar: 2,
  })).toBe(true);
  expect(evaluateConditionNode(rocCondition("cross_below", -10), {
    candles: neverCrossedBelow,
    bar: 2,
  })).toBe(false);
  expect(evaluateConditionNode(rocCondition("cross_below", -1), {
    candles: crossedBelow,
    bar: 2,
  })).toBe(true);
});
