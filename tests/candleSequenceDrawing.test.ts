import { describe, expect, it } from "vitest";
import { buildCandleSequenceConditions } from "../src/lib/rextora/strategy/conditions/candleSequenceDrawing";
import { evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import { runConditionBuilderBacktest } from "../src/lib/rextora/strategy/conditionBacktest";
import { defaultDefinition, validateCanonicalDefinition } from "../src/lib/rextora/strategy/definition/validator";
import type { CandlePoint } from "../src/lib/rextora/charts/types";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";

const candles: CandlePoint[] = [
  { time: 1, open: 10, high: 12, low: 9, close: 11, volume: 1 },
  { time: 2, open: 11, high: 12, low: 8, close: 9, volume: 1 },
  { time: 3, open: 9, high: 11, low: 8, close: 10, volume: 1 },
  { time: 4, open: 10, high: 13, low: 9, close: 12, volume: 1 },
  { time: 5, open: 12, high: 13, low: 10, close: 11, volume: 1 },
  { time: 6, open: 11, high: 14, low: 10, close: 13, volume: 1 },
];
function createIdFactory() {
  let id = 0;
  return () => `rule-${++id}`;
}

describe("drawn candle-sequence conditions", () => {
  it("compiles one selected candle into a body-and-wick shape rule without a relative-size peer", () => {
    const result = buildCandleSequenceConditions(candles, [3], 0, createIdFactory());
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.group).toMatchObject({ operator: "AND", children: [{
      type: "candle_body_ratio",
      description: "차트 캔들 모양 · 0% 허용 오차",
      parameters: {
        offset_bars: 0,
        direction: "bullish",
        max_upper_wick_ratio: 0.25,
        max_lower_wick_ratio: 0.25,
      },
      value: [0.5, 0.5],
    }] });
    expect(result.group.children[0]?.parameters.relative_size_reference_offset_bars).toBeUndefined();
    expect(evaluateConditionNode(result.group, { candles, bar: 3 })).toBe(true);
  });

  it("anchors the last selected bar at offset zero and keeps every other rule in the past", () => {
    const result = buildCandleSequenceConditions(candles, [1, 3, 5], 0, createIdFactory());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.group.operator).toBe("AND");
    expect(result.group.children.map((condition) => condition.parameters.offset_bars)).toEqual([4, 2, 0]);
    expect(result.group.children.every((condition) => Number(condition.parameters.offset_bars) >= 0)).toBe(true);
    expect(result.group.children.map((condition) => condition.parameters.direction)).toEqual(["bearish", "bullish", "bullish"]);
    expect(result.group.children.map((condition) => condition.value)).toEqual([[0.5, 0.5], [0.5, 0.5], [0.5, 0.5]]);
    expect(result.group.children[0]?.parameters.relative_size_reference_offset_bars).toBeUndefined();
    expect(result.group.children[1]?.parameters).toMatchObject({
      relative_size_reference_offset_bars: 4,
      relative_size_min_ratio: 1,
      relative_size_max_ratio: 1,
    });
    expect(result.group.children[2]?.parameters).toMatchObject({
      relative_size_reference_offset_bars: 2,
      relative_size_min_ratio: 1,
      relative_size_max_ratio: 1,
    });
  });

  it("applies the stated tolerance to body and wick bounds without exceeding valid ratios", () => {
    const result = buildCandleSequenceConditions(candles, [0, 3], 5, createIdFactory());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Array.isArray(result.group.children[0]?.value)).toBe(true);
    if (!Array.isArray(result.group.children[0]?.value)) return;
    expect(result.group.children[0]?.value[0]).toBeCloseTo(0.2833333333);
    expect(result.group.children[0]?.value[1]).toBeCloseTo(0.3833333333);
    expect(result.group.children[0]?.parameters.max_upper_wick_ratio).toBeCloseTo(0.3833333333);
    expect(result.group.children[0]?.parameters.max_lower_wick_ratio).toBeCloseTo(0.3833333333);
    expect(result.group.children[1]?.parameters).toMatchObject({
      relative_size_reference_offset_bars: 3,
      relative_size_min_ratio: 1.9,
      relative_size_max_ratio: 2.1,
    });
  });

  it("rejects a drawn candle whose body ratio exceeds the selected shape plus tolerance", () => {
    const result = buildCandleSequenceConditions(candles, [0, 3], 5, createIdFactory());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const changedTarget = candles.map((candle) => ({ ...candle }));
    changedTarget[3] = {
      ...changedTarget[3]!,
      // Preserve the absolute body size (and therefore the separate relative-size rule),
      // but compress the range so body/range rises from 0.5 to about 0.82.
      high: 12.22,
      low: 9.78,
    };

    expect(evaluateConditionNode(result.group, { candles: changedTarget, bar: 3 })).toBe(false);
  });

  it("requires the complete drawn sequence at its anchor bar", () => {
    const result = buildCandleSequenceConditions(candles, [1, 3, 5], 0, createIdFactory());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(evaluateConditionNode(result.group, { candles, bar: 5 })).toBe(true);
    const changedMiddleBar = candles.map((candle) => ({ ...candle }));
    changedMiddleBar[3] = { ...changedMiddleBar[3]!, close: changedMiddleBar[3]!.open - 1 };
    expect(evaluateConditionNode(result.group, { candles: changedMiddleBar, bar: 5 })).toBe(false);
  });

  it("enforces drawn relative body sizes using only the target and older reference candles", () => {
    const result = buildCandleSequenceConditions(candles, [1, 3, 5], 0, createIdFactory());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(evaluateConditionNode(result.group, { candles, bar: 5 })).toBe(true);

    const changedTargetSize = candles.map((candle) => ({ ...candle }));
    changedTargetSize[5] = {
      ...changedTargetSize[5]!,
      high: 17,
      low: 9,
      close: 15,
    };
    // Preserve direction, body-to-range, and wick ratios; only the target body
    // is now twice the reference body instead of equal-sized.
    expect(evaluateConditionNode(result.group, { candles: changedTargetSize, bar: 5 })).toBe(false);

    const appendedFuture = [...candles, {
      time: 7,
      open: 10,
      high: 100,
      low: 1,
      close: 90,
      volume: 1,
    }];
    expect(evaluateConditionNode(result.group, { candles: appendedFuture, bar: 5 })).toBe(true);
  });

  it("keeps legacy body-shape leaves unchanged when relative-size comparison is disabled", () => {
    const legacyLeaf = {
      id: "legacy-candle-shape",
      type: "candle_body_ratio" as const,
      category: "indicator" as const,
      enabled: true,
      parameters: { offset_bars: 0, direction: "bullish" },
      comparison: "between" as const,
      value: [0.5, 1] as [number, number],
      validationStatus: "ok" as const,
    };
    expect(evaluateConditionNode(legacyLeaf, { candles, bar: 5 })).toBe(true);
  });

  it("validates relative-size offsets and bands before a canonical strategy can be saved", () => {
    const result = buildCandleSequenceConditions(candles, [1, 3], 5, createIdFactory());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const definition = defaultDefinition({
      strategyId: "relative-size-fixture",
      strategyName: "Relative-size fixture",
      timeframe: "15m",
    });
    definition.entryConditions.long.children.push(result.group);
    expect(validateCanonicalDefinition(definition)).toEqual({ ok: true });

    const invalidOffset = structuredClone(definition);
    const generatedLeaf = invalidOffset.entryConditions.long.children[0];
    if (generatedLeaf?.type === "group" && generatedLeaf.children[1]?.type !== "group") {
      generatedLeaf.children[1]!.parameters.relative_size_reference_offset_bars = -1;
    }
    expect(validateCanonicalDefinition(invalidOffset).ok).toBe(false);

    const invalidBand = structuredClone(definition);
    const bandGroup = invalidBand.entryConditions.long.children[0];
    if (bandGroup?.type === "group" && bandGroup.children[1]?.type !== "group") {
      bandGroup.children[1]!.parameters.relative_size_min_ratio = 2;
      bandGroup.children[1]!.parameters.relative_size_max_ratio = 1;
    }
    expect(validateCanonicalDefinition(invalidBand).ok).toBe(false);
  });

  it("rejects malformed canonical candle-body rules before persistence", () => {
    const definition = defaultDefinition({
      strategyId: "invalid-candle-rule-fixture",
      strategyName: "Invalid candle rule fixture",
      timeframe: "15m",
    });
    const validLeaf = {
      id: "body-shape",
      type: "candle_body_ratio" as const,
      category: "indicator" as const,
      enabled: true,
      parameters: { offset_bars: 0, direction: "bullish", max_upper_wick_ratio: 0.5 },
      comparison: "between" as const,
      value: [0.2, 0.8] as [number, number],
      validationStatus: "ok" as const,
    };
    definition.entryConditions.long.children = [validLeaf];
    expect(validateCanonicalDefinition(definition).ok).toBe(true);

    const invalidOffset = structuredClone(definition);
    (invalidOffset.entryConditions.long.children[0] as typeof validLeaf).parameters.offset_bars = -1;
    expect(validateCanonicalDefinition(invalidOffset).ok).toBe(false);

    const invalidDirection = structuredClone(definition);
    (invalidDirection.entryConditions.long.children[0] as typeof validLeaf).parameters.direction = "sideways";
    expect(validateCanonicalDefinition(invalidDirection).ok).toBe(false);

    const invalidWick = structuredClone(definition);
    (invalidWick.entryConditions.long.children[0] as typeof validLeaf).parameters.max_upper_wick_ratio = 1.1;
    expect(validateCanonicalDefinition(invalidWick).ok).toBe(false);

    const invalidBodyRange = structuredClone(definition);
    (invalidBodyRange.entryConditions.long.children[0] as typeof validLeaf).value = [0.8, 0.2];
    expect(validateCanonicalDefinition(invalidBodyRange).ok).toBe(false);
  });

  it("rejects insufficient selections, future/invalid indices, dojis, and invalid tolerance", () => {
    expect(buildCandleSequenceConditions(candles, [], 5)).toMatchObject({
      ok: false,
      error: expect.stringContaining("하나 이상"),
    });
    expect(buildCandleSequenceConditions(candles, [1, 6], 5).ok).toBe(false);
    expect(buildCandleSequenceConditions(candles, [1, 3], 51).ok).toBe(false);
    const doji = [...candles];
    doji[1] = { ...doji[1]!, close: doji[1]!.open };
    expect(buildCandleSequenceConditions(doji, [1, 3], 5).ok).toBe(false);
  });

  it("rejects selected candles whose high/low do not enclose the open and close", () => {
    const malformed = [...candles];
    malformed[1] = { ...malformed[1]!, high: 10.5 };

    expect(buildCandleSequenceConditions(malformed, [1, 3], 5)).toMatchObject({
      ok: false,
      error: expect.stringContaining("고가·저가"),
    });
  });

  it("executes a chart-drawn candle sequence through the canonical Backtest engine", () => {
    const candles: OhlcvCandle[] = Array.from({ length: 34 }, (_, index) => {
      const bullish = index === 30 || index === 32;
      const open = 100;
      const close = bullish ? 100.6 : 99.4;
      return {
        openTime: index * 900_000,
        closeTime: (index + 1) * 900_000 - 1,
        open,
        high: Math.max(open, close) + 0.1,
        low: Math.min(open, close) - 0.1,
        close,
        volume: 1_000,
      };
    });
    const drawing = buildCandleSequenceConditions(
      candles.map((candle) => ({
        time: candle.openTime,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        volume: candle.volume,
      })),
      [30, 32],
      0,
      createIdFactory(),
    );
    expect(drawing.ok).toBe(true);
    if (!drawing.ok) return;

    const def = defaultDefinition({
      strategyId: "drawn-candle-sequence-backtest-fixture",
      strategyName: "Drawn candle-sequence Backtest fixture",
      timeframe: "15m",
    });
    def.entryConditions.long = drawing.group;
    def.shortEnabled = false;
    def.execution.shortEnabled = false;
    expect(validateCanonicalDefinition(def).ok).toBe(true);

    const result = runConditionBuilderBacktest({
      def,
      symbol: "BTCUSDT",
      candles,
      balance: 1_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
    });

    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({
      signalType: "CONDITION_BUILDER",
      side: "LONG",
      entryBar: 32,
      exitReason: "end",
    });
    expect(result.endingBalance).toBeCloseTo(
      1_000 + result.trades[0]!.netPnlUsdt!,
      12,
    );
  });
});
