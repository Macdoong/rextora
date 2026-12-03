import { expect, test } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import type { LeafCondition } from "../src/lib/rextora/strategy/definition/types";

function vwapCondition(comparison: LeafCondition["comparison"]): LeafCondition {
  return {
    id: `vwap-${comparison}`,
    type: "vwap",
    category: "indicator",
    enabled: true,
    parameters: { compare_to_price: true },
    comparison,
    value: 0,
    validationStatus: "ok",
  };
}

function candle(overrides: Partial<OhlcvCandle> = {}): OhlcvCandle {
  return {
    openTime: 0,
    closeTime: 59_999,
    open: 100,
    high: 110,
    low: 90,
    close: 110,
    volume: 0,
    ...overrides,
  };
}

test("VWAP conditions fail closed when the accumulated volume is zero", () => {
  expect(evaluateConditionNode(vwapCondition("above"), {
    candles: [candle()],
    bar: 0,
  })).toBe(false);

  const firstValidVolume = candle({
    openTime: 60_000,
    closeTime: 119_999,
    close: 90,
    volume: 2,
  });
  expect(evaluateConditionNode(vwapCondition("below"), {
    candles: [candle(), firstValidVolume],
    bar: 1,
  })).toBe(true);
  expect(evaluateConditionNode(vwapCondition("cross_below"), {
    candles: [candle(), firstValidVolume],
    bar: 1,
  })).toBe(false);
});
