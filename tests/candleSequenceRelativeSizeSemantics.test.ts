import { expect, test } from "vitest";
import type { CandlePoint } from "../src/lib/rextora/charts/types";
import { buildCandleSequenceConditions } from "../src/lib/rextora/strategy/conditions/candleSequenceDrawing";
import { evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";

const candle = (
  time: number,
  open: number,
  high: number,
  low: number,
  close: number,
): CandlePoint => ({ time, open, high, low, close });

test("drawn candle sequence relative body-size bounds are inclusive and fail closed outside the range", () => {
  const candles = [
    candle(0, 100, 103, 99, 102), // body = 2
    candle(1, 102, 107, 101, 106), // body = 4
  ];
  const condition = {
    id: "relative-size-boundary",
    type: "candle_body_ratio" as const,
    category: "indicator" as const,
    enabled: true,
    parameters: {
      offset_bars: 0,
      direction: "bullish",
      max_upper_wick_ratio: 1,
      max_lower_wick_ratio: 1,
      relative_size_reference_offset_bars: 1,
      relative_size_min_ratio: 2,
      relative_size_max_ratio: 2,
    },
    comparison: "between" as const,
    value: [0, 1] as [number, number],
    validationStatus: "ok" as const,
  };

  expect(evaluateConditionNode(condition, { candles, bar: 1 })).toBe(true);
  expect(evaluateConditionNode({
    ...condition,
    parameters: { ...condition.parameters, relative_size_min_ratio: 2.01 },
  }, { candles, bar: 1 })).toBe(false);
  expect(evaluateConditionNode({
    ...condition,
    parameters: { ...condition.parameters, relative_size_max_ratio: 1.99 },
  }, { candles, bar: 1 })).toBe(false);
});

test("drawn candle sequence compiler emits explicit past-only relative-size rules that evaluate deterministically", () => {
  const candles = [
    candle(0, 100, 103, 99, 102),
    candle(1, 102, 107, 101, 106),
  ];
  const built = buildCandleSequenceConditions(candles, [0, 1], 10, (() => {
    let next = 0;
    return () => `sequence-${next++}`;
  })());
  expect(built.ok).toBe(true);
  if (!built.ok) return;

  const [first, second] = built.group.children;
  expect(first).toMatchObject({
    type: "candle_body_ratio",
    parameters: { offset_bars: 1 },
  });
  expect(second).toMatchObject({
    type: "candle_body_ratio",
    parameters: {
      offset_bars: 0,
      relative_size_reference_offset_bars: 1,
      relative_size_min_ratio: 1.8,
      relative_size_max_ratio: 2.2,
    },
  });
  expect(evaluateConditionNode(built.group, { candles, bar: 1 })).toBe(true);
  expect(evaluateConditionNode(built.group, {
    candles: [...candles, candle(2, 900, 1_000, 800, 950)],
    bar: 1,
  })).toBe(true);
});

test("relative-size matching rejects missing, invalid, or nonhistorical reference candles", () => {
  const candles = [
    candle(0, 100, 103, 99, 102),
    candle(1, 102, 107, 101, 106),
  ];
  const condition = {
    id: "relative-size-invalid-reference",
    type: "candle_body_ratio" as const,
    category: "indicator" as const,
    enabled: true,
    parameters: {
      offset_bars: 0,
      relative_size_reference_offset_bars: 1,
      relative_size_min_ratio: 0.5,
      relative_size_max_ratio: 3,
    },
    comparison: "between" as const,
    value: [0, 1] as [number, number],
    validationStatus: "ok" as const,
  };

  expect(evaluateConditionNode(condition, { candles, bar: 0 })).toBe(false);
  expect(evaluateConditionNode({
    ...condition,
    parameters: { ...condition.parameters, relative_size_reference_offset_bars: 0 },
  }, { candles, bar: 1 })).toBe(true);
  expect(evaluateConditionNode({
    ...condition,
    parameters: { ...condition.parameters, relative_size_reference_offset_bars: 1, offset_bars: 1 },
  }, { candles, bar: 1 })).toBe(false);
  expect(evaluateConditionNode(condition, {
    candles: [candle(0, 100, 101, 99, 100), candles[1]!],
    bar: 1,
  })).toBe(false);
});
