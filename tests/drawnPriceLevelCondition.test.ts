import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { buildDrawnPriceLevelCondition } from "../src/lib/rextora/strategy/conditions/drawnPriceLevel";
import { evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import { runConditionBuilderBacktest } from "../src/lib/rextora/strategy/conditionBacktest";
import { defaultDefinition, validateCanonicalDefinition } from "../src/lib/rextora/strategy/definition/validator";

function candle(openTime: number, open: number, high: number, low: number, close: number): OhlcvCandle {
  return { openTime, closeTime: openTime + 59_999, open, high, low, close, volume: 1 };
}

describe("chart-drawn relative horizontal price level", () => {
  it("compiles the first clicked price relative to its anchor close and signal offset", () => {
    const result = buildDrawnPriceLevelCondition({
      candles: [candle(0, 100, 105, 95, 100), candle(60_000, 100, 105, 95, 100)],
      anchorIndex: 0,
      signalIndex: 1,
      price: 95,
      trigger: "cross_above",
      createId: () => "drawn-level-test",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.condition).toMatchObject({
      id: "drawn-level-test",
      type: "drawn_price_level",
      category: "visual_pattern",
      parameters: {
        anchor_offset_bars: 1,
        level_close_ratio: 0.95,
        trigger: "cross_above",
      },
    });
  });

  it("evaluates touch and close-cross rules with only the current and past candles", () => {
    const input = [
      candle(0, 100, 101, 99, 100),
      candle(60_000, 99, 100, 98, 99),
    ];
    const result = buildDrawnPriceLevelCondition({
      candles: input,
      anchorIndex: 0,
      signalIndex: 1,
      price: 99.5,
      trigger: "cross_below",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(evaluateConditionNode(result.condition, { candles: input, bar: 1 })).toBe(true);
    expect(evaluateConditionNode(result.condition, {
      candles: [...input, candle(120_000, 99, 1_000, 1, 900)],
      bar: 1,
    })).toBe(true);
  });

  it("requires a real prior-close crossing for cross_above", () => {
    const candles = [
      candle(0, 100, 101, 99, 100),
      candle(60_000, 100, 101, 99, 100),
      candle(120_000, 100.2, 101, 100, 100.8),
    ];
    const result = buildDrawnPriceLevelCondition({
      candles,
      anchorIndex: 0,
      signalIndex: 2,
      price: 100.5,
      trigger: "cross_above",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(evaluateConditionNode(result.condition, { candles, bar: 2 })).toBe(true);
    expect(evaluateConditionNode(result.condition, {
      candles: [
        candles[0]!,
        candle(60_000, 100.7, 101, 100.6, 100.7),
        candle(120_000, 100.8, 101, 100.7, 100.8),
      ],
      bar: 2,
    })).toBe(false);
    const alreadyAboveCloseRule = buildDrawnPriceLevelCondition({
      candles,
      anchorIndex: 0,
      signalIndex: 2,
      price: 100.5,
      trigger: "close_above",
    });
    expect(alreadyAboveCloseRule.ok).toBe(true);
    if (!alreadyAboveCloseRule.ok) return;
    expect(evaluateConditionNode(alreadyAboveCloseRule.condition, {
      candles: [
        candles[0]!,
        candle(60_000, 100.7, 101, 100.6, 100.7),
        candle(120_000, 100.8, 101, 100.7, 100.8),
      ],
      bar: 2,
    })).toBe(true);
    expect(evaluateConditionNode(result.condition, {
      candles: [candles[0]!, candles[1]!],
      bar: 2,
    })).toBe(false);
  });

  it.each([
    { trigger: "close_above" as const, close: 100.01, expected: true, equalExpected: false },
    { trigger: "close_below" as const, close: 99.99, expected: true, equalExpected: false },
  ])("uses a strict close boundary for $trigger", ({ trigger, close, expected, equalExpected }) => {
    const candles = [
      candle(0, 100, 101, 99, 100),
      candle(60_000, 100, 101, 99, close),
    ];
    const result = buildDrawnPriceLevelCondition({
      candles,
      anchorIndex: 0,
      signalIndex: 1,
      price: 100,
      trigger,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(evaluateConditionNode(result.condition, { candles, bar: 1 })).toBe(expected);
    expect(evaluateConditionNode(result.condition, {
      candles: [candles[0]!, candle(60_000, 100, 101, 99, 100)],
      bar: 1,
    })).toBe(equalExpected);
  });

  it("uses an optional touch-only tolerance while keeping legacy level matching exact", () => {
    const candles = [
      candle(0, 100, 101, 99, 100),
      candle(60_000, 97, 97, 95.8, 96.5),
    ];
    const result = buildDrawnPriceLevelCondition({
      candles,
      anchorIndex: 0,
      signalIndex: 1,
      price: 95,
      trigger: "touch",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(evaluateConditionNode(result.condition, { candles, bar: 1 })).toBe(false);

    const tolerant = buildDrawnPriceLevelCondition({
      candles,
      anchorIndex: 0,
      signalIndex: 1,
      price: 95,
      trigger: "touch",
      touchTolerancePct: 1,
    });
    expect(tolerant.ok).toBe(true);
    if (!tolerant.ok) return;
    expect(tolerant.condition.parameters.touch_tolerance_pct).toBe(1);
    expect(evaluateConditionNode(tolerant.condition, { candles, bar: 1 })).toBe(true);
  });

  it("rejects an out-of-range touch tolerance in canonical definitions", () => {
    const result = buildDrawnPriceLevelCondition({
      candles: [candle(0, 100, 101, 99, 100), candle(60_000, 100, 101, 99, 100)],
      anchorIndex: 0,
      signalIndex: 1,
      price: 95,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    result.condition.parameters.touch_tolerance_pct = 10.1;
    const definition = defaultDefinition({ strategyId: "drawn_level_bad_tolerance", strategyName: "Drawn level" });
    definition.entryConditions.long.children = [result.condition];
    expect(validateCanonicalDefinition(definition).ok).toBe(false);
    expect(buildDrawnPriceLevelCondition({
      candles: [candle(0, 100, 101, 99, 100), candle(60_000, 100, 101, 99, 100)],
      anchorIndex: 0,
      signalIndex: 1,
      price: 95,
      touchTolerancePct: 10.1,
    }).ok).toBe(false);

    const nonPositiveBand = buildDrawnPriceLevelCondition({
      candles: [candle(0, 100, 101, 99, 100), candle(60_000, 100, 101, 99, 100)],
      anchorIndex: 0,
      signalIndex: 1,
      price: 5,
      touchTolerancePct: 10,
    });
    expect(nonPositiveBand.ok).toBe(false);

    const nonPositiveDefinition = defaultDefinition({ strategyId: "drawn_level_nonpositive_tolerance", strategyName: "Drawn level" });
    const veryLowLevel = structuredClone(result.condition);
    veryLowLevel.parameters.level_close_ratio = 0.05;
    veryLowLevel.parameters.touch_tolerance_pct = 10;
    nonPositiveDefinition.entryConditions.long.children = [veryLowLevel];
    expect(validateCanonicalDefinition(nonPositiveDefinition).ok).toBe(false);
  });

  it("executes the drawn horizontal level through the canonical condition Backtest engine", () => {
    const candles = Array.from({ length: 40 }, (_, index) =>
      candle(index * 60_000, 100, 100.3, 99.7, 100),
    );
    const condition = buildDrawnPriceLevelCondition({
      candles,
      anchorIndex: 29,
      signalIndex: 30,
      price: 100.1,
      trigger: "touch",
    });
    expect(condition.ok).toBe(true);
    if (!condition.ok) return;

    const definition = defaultDefinition({
      strategyId: "drawn_level_backtest",
      strategyName: "Drawn level Backtest",
    });
    definition.entryConditions.long.children = [condition.condition];
    definition.risk.maxHoldBars = 1;
    const result = runConditionBuilderBacktest({
      def: definition,
      symbol: "BTCUSDT",
      candles,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      applyFunding: false,
      applySpread: false,
    });

    expect(result.trades.length).toBeGreaterThan(0);
    expect(result.trades.every((trade) => trade.signalType === "CONDITION_BUILDER")).toBe(true);
  });

  it("rejects invalid anchors and preserves the rule through canonical validation", () => {
    const candles = [candle(0, 100, 101, 99, 100), candle(60_000, 100, 101, 99, 100)];
    expect(buildDrawnPriceLevelCondition({ candles, anchorIndex: 0, signalIndex: 0, price: 99 }).ok).toBe(false);
    expect(buildDrawnPriceLevelCondition({ candles, anchorIndex: -1, signalIndex: 1, price: 99 }).ok).toBe(false);
    expect(buildDrawnPriceLevelCondition({ candles, anchorIndex: 0, signalIndex: 1, price: Number.NaN }).ok).toBe(false);

    const result = buildDrawnPriceLevelCondition({
      candles,
      anchorIndex: 0,
      signalIndex: 1,
      price: 99,
      createId: () => "canonical-level",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const definition = defaultDefinition({ strategyId: "drawn_level_strategy", strategyName: "Drawn level" });
    definition.entryConditions.long.children = [result.condition];
    expect(validateCanonicalDefinition(definition)).toEqual({ ok: true });
    expect(definition.entryConditions.long.children[0]).toEqual(result.condition);
  });

  it.each([
    { offset: 180, expected: true },
    { offset: 181, expected: false },
  ])("keeps the evaluator aligned with the canonical $offset-bar anchor boundary", ({ offset, expected }) => {
    const candles = Array.from({ length: offset + 1 }, (_, index) =>
      candle(index * 60_000, 100, 101, 99, index === offset ? 101 : 100),
    );
    const built = buildDrawnPriceLevelCondition({
      candles,
      anchorIndex: 0,
      signalIndex: offset,
      price: 100,
      trigger: "close_above",
    });
    expect(built.ok).toBe(expected);

    const definition = defaultDefinition({
      strategyId: `drawn_level_offset_${offset}`,
      strategyName: `Drawn level offset ${offset}`,
    });
    const condition = built.ok
      ? built.condition
      : {
          id: `drawn-level-offset-${offset}`,
          type: "drawn_price_level" as const,
          category: "visual_pattern" as const,
          enabled: true,
          parameters: {
            anchor_offset_bars: offset,
            level_close_ratio: 1,
            trigger: "close_above",
          },
          comparison: "true" as const,
          value: true,
          validationStatus: "ok" as const,
          description: "수평 가격선",
        };
    definition.entryConditions.long.children = [condition];

    expect(validateCanonicalDefinition(definition).ok).toBe(expected);
    expect(evaluateConditionNode(condition, { candles, bar: offset })).toBe(expected);
  });
});
