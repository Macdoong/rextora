import { expect, test } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import { defaultDefinition, validateCanonicalDefinition } from "../src/lib/rextora/strategy/definition/validator";
import type { ConditionCategory, LeafConditionType } from "../src/lib/rextora/strategy/definition/types";

const BOOLEAN_ONLY_TYPES: Array<{ type: LeafConditionType; category: Exclude<ConditionCategory, "group"> }> = [
  ...([
    "higher_high", "higher_low", "lower_high", "lower_low",
    "bullish_structure", "bearish_structure", "break_of_structure", "change_of_character",
  ] as const).map((type) => ({ type, category: "structure" as const })),
  ...(["bullish_order_block", "bearish_order_block"] as const).map((type) => ({ type, category: "order_block" as const })),
  ...(["bullish_fvg", "bearish_fvg"] as const).map((type) => ({ type, category: "fvg" as const })),
  ...(["ascending_trend_line", "descending_trend_line", "support_trend_line", "resistance_trend_line"] as const)
    .map((type) => ({ type, category: "trend_line" as const })),
  ...(["support_zone", "resistance_zone", "previous_high", "previous_low", "repeated_touch_zone", "sr_flip"] as const)
    .map((type) => ({ type, category: "support_resistance" as const })),
  ...(["demand_zone", "supply_zone"] as const).map((type) => ({ type, category: "supply_demand" as const })),
  ...(["drawn_price_zone", "drawn_price_level", "drawn_price_trendline"] as const)
    .map((type) => ({ type, category: "visual_pattern" as const })),
  ...([
    "min_quote_volume", "quote_volume_rank", "min_volatility", "max_volatility",
    "spread_limit", "cost_guard", "breakout_volume_multiplier",
  ] as const).map((type) => ({ type, category: "filter" as const })),
];

test("rejects a numeric comparator that the minimum quote-volume condition does not execute", () => {
  const definition = defaultDefinition({
    strategyId: "minimum-quote-volume-operator-contract",
    strategyName: "Minimum quote volume operator contract",
  });
  definition.entryConditions.long.children = [{
    id: "minimum-quote-volume-with-hidden-operator",
    type: "min_quote_volume",
    category: "filter",
    enabled: true,
    parameters: {},
    comparison: "above",
    value: 100,
    validationStatus: "ok",
  }];

  expect(validateCanonicalDefinition(definition).ok).toBe(false);

  const candle: OhlcvCandle = {
    openTime: 0,
    closeTime: 59_999,
    open: 99,
    high: 101,
    low: 98,
    close: 100,
    volume: 1,
    quoteVolume: 100,
  };
  const condition = definition.entryConditions.long.children[0];
  if (condition.type === "group") throw new Error("isolated condition fixture has an unexpected group");
  expect(evaluateConditionNode(condition, { candles: [candle], bar: 0 })).toBe(true);
  expect(evaluateConditionNode({ ...condition, comparison: "true" }, { candles: [candle], bar: 0 })).toBe(true);
});

test("rejects numeric operators for every boolean-only canonical condition type", () => {
  expect(BOOLEAN_ONLY_TYPES).toHaveLength(34);

  for (const { type, category } of BOOLEAN_ONLY_TYPES) {
    const definition = defaultDefinition({
      strategyId: `boolean-only-${type}`,
      strategyName: `Boolean-only ${type}`,
    });
    definition.entryConditions.long.children = [{
      id: `invalid-numeric-operator-${type}`,
      type,
      category,
      enabled: true,
      parameters: {},
      comparison: "above",
      value: 1,
      validationStatus: "ok",
    }];

    const result = validateCanonicalDefinition(definition);
    expect(result.ok, type).toBe(false);
    if (!result.ok) {
      expect(
        result.errors.some((error) => error.includes("수치 비교 연산자")),
        `${type} must reject numeric operators it does not execute`,
      ).toBe(true);
    }
  }
});
