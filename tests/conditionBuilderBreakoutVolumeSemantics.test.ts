import { expect, test } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import { defaultDefinition, validateCanonicalDefinition } from "../src/lib/rextora/strategy/definition/validator";
import type { LeafCondition } from "../src/lib/rextora/strategy/definition/types";

function candle(index: number, volume: number): OhlcvCandle {
  return {
    openTime: index * 60_000,
    closeTime: (index + 1) * 60_000 - 1,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume,
  };
}

function condition(lookbackBars = 20): LeafCondition {
  return {
    id: `breakout-volume-${lookbackBars}`,
    type: "breakout_volume_multiplier",
    category: "filter",
    enabled: true,
    parameters: { mult: 2, lookback_bars: lookbackBars },
    comparison: "true",
    value: null,
    validationStatus: "ok",
  };
}

test("breakout volume uses its configured complete prior-bar window and fails closed before warm-up", () => {
  const defaultWindow = condition();
  const nineteenPriorBars = Array.from({ length: 19 }, (_, index) => candle(index, 10));
  expect(evaluateConditionNode(defaultWindow, {
    candles: [...nineteenPriorBars, candle(19, 100)],
    bar: 19,
  })).toBe(false);

  const twentyPriorBars = Array.from({ length: 20 }, (_, index) => candle(index, 10));
  expect(evaluateConditionNode(defaultWindow, {
    candles: [...twentyPriorBars, candle(20, 20)],
    bar: 20,
  })).toBe(true);
});

test("a shorter configured breakout-volume window is evaluated at its inclusive threshold", () => {
  const candles = [candle(0, 10), candle(1, 20), candle(2, 30)];
  expect(evaluateConditionNode(condition(2), { candles, bar: 1 })).toBe(false);
  expect(evaluateConditionNode(condition(2), { candles, bar: 2 })).toBe(true);
});

test("canonical validation accepts legacy omission with the existing 20-bar default and validates configured windows", () => {
  const definition = defaultDefinition({ strategyId: "breakout-volume-window-validation", strategyName: "Breakout volume window" });
  const leaf = condition();
  leaf.parameters = { mult: 2 };
  definition.entryConditions.long.children = [leaf];
  expect(validateCanonicalDefinition(definition).ok).toBe(true);

  for (const lookbackBars of [1, 20, 500]) {
    const configured = structuredClone(definition);
    const stored = configured.entryConditions.long.children[0];
    if (stored.type === "group") throw new Error("isolated volume fixture has an unexpected group");
    stored.parameters.lookback_bars = lookbackBars;
    expect(validateCanonicalDefinition(configured).ok, `lookback_bars=${lookbackBars}`).toBe(true);
  }
});
