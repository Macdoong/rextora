import { expect, test } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import {
  evaluateBuilderSignal,
  evaluateConditionNode,
} from "../src/lib/rextora/strategy/conditions/evaluator";
import { defaultDefinition } from "../src/lib/rextora/strategy/definition/validator";
import type { LeafCondition } from "../src/lib/rextora/strategy/definition/types";

const RSI_PERIOD = 100;

function descendingCandles(count: number): OhlcvCandle[] {
  return Array.from({ length: count }, (_, index) => ({
    openTime: index * 60_000,
    closeTime: (index + 1) * 60_000 - 1,
    open: 200 - index,
    high: 201 - index,
    low: 199 - index,
    close: 200 - index,
    volume: 1_000,
  }));
}

function rsiAboveForty(): LeafCondition {
  return {
    id: "rsi-long-warmup",
    type: "rsi",
    category: "indicator",
    enabled: true,
    parameters: { period: RSI_PERIOD },
    comparison: "above",
    value: 40,
    validationStatus: "ok",
  };
}

test("does not evaluate a synthetic RSI value before its configured warm-up completes", () => {
  const candles = descendingCandles(101);
  const definition = defaultDefinition({
    strategyId: "rsi-warmup-no-false-signal",
    strategyName: "RSI warm-up must not signal",
    timeframe: "1m",
  });
  definition.entryConditions.long.children = [rsiAboveForty()];

  // At bar 30 the Backtest execution loop may begin, but a 100-period RSI has
  // no valid value yet. The computed RSI at bar 100 is valid and equals zero.
  expect(evaluateConditionNode(rsiAboveForty(), { candles, bar: 30 })).toBe(false);
  expect(evaluateConditionNode(rsiAboveForty(), { candles, bar: RSI_PERIOD })).toBe(false);
  expect(evaluateBuilderSignal(definition, { candles, bar: 30 })).toBe("FLAT");
  expect(evaluateConditionNode({ ...rsiAboveForty(), comparison: "cross_below" }, {
    candles,
    bar: RSI_PERIOD,
  })).toBe(false);
});
