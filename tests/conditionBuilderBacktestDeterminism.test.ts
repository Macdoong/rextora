import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { runConditionBuilderBacktest } from "../src/lib/rextora/strategy/conditionBacktest";
import {
  evaluateBuilderSignal,
  evaluateConditionNode,
  getUnavailableBuilderContextReasons,
} from "../src/lib/rextora/strategy/conditions/evaluator";
import { defaultDefinition, validateCanonicalDefinition } from "../src/lib/rextora/strategy/definition/validator";
import { buildConditionTimeframeSeries } from "../src/lib/rextora/strategy/conditions/multiTimeframe";
import type { ConditionGroup, LeafCondition } from "../src/lib/rextora/strategy/definition/types";

const INTERVAL_MS = 15 * 60_000;

function fixtureCandles(count: number): OhlcvCandle[] {
  return Array.from({ length: count }, (_, index) => {
    const open = 100 + index * 0.02;
    const bullish = index % 2 === 0;
    const close = open + (bullish ? 0.6 : -0.6);
    return {
      openTime: index * INTERVAL_MS,
      closeTime: (index + 1) * INTERVAL_MS - 1,
      open,
      high: Math.max(open, close) + 0.1,
      low: Math.min(open, close) - 0.1,
      close,
      volume: 1_000 + index,
    };
  });
}

function fixtureDefinition() {
  const def = defaultDefinition({
    strategyId: "condition-builder-determinism-fixture",
    strategyName: "Condition-builder determinism fixture",
    timeframe: "15m",
  });
  def.entryConditions.long.children = [{
    id: "bullish-current-candle",
    type: "candle_body_ratio",
    category: "visual_pattern",
    enabled: true,
    parameters: { offset_bars: 0, direction: "bullish" },
    comparison: "between",
    value: [0.5, 1],
    validationStatus: "ok",
    description: "fixture condition",
  }];
  def.risk.stopLossAtrMult = 0.2;
  def.risk.takeProfitAtrMult = 0.25;
  def.risk.maxHoldBars = 3;
  def.risk.useTrailing = false;
  def.positionSizing.baseBalancePct = 0.25;
  return def;
}

function candleDirectionLeaf(id: string, direction: "bullish" | "bearish"): LeafCondition {
  return {
    id,
    type: "candle_body_ratio",
    category: "visual_pattern",
    enabled: true,
    parameters: { offset_bars: 0, direction },
    comparison: "between",
    value: [0, 1],
    validationStatus: "ok",
  };
}

function group(
  id: string,
  operator: "AND" | "OR",
  children: Array<ConditionGroup | LeafCondition>,
): ConditionGroup {
  return {
    id,
    type: "group",
    category: "group",
    enabled: true,
    validationStatus: "ok",
    operator,
    children,
  };
}

describe("condition-builder Backtest determinism and time boundary", () => {
  it.each([
    { comparison: "cross_above" as const, ratios: [0.5, 0.8, 0.9], offsetBars: 0, expected: false },
    { comparison: "cross_below" as const, ratios: [0.5, 0.8, 0.6], offsetBars: 0, expected: true },
    { comparison: "cross_above" as const, ratios: [0.8, 0.8, 0.9], offsetBars: 1, expected: false },
    { comparison: "increasing" as const, ratios: [0.5, 0.8, 0.9], offsetBars: 0, expected: true },
    { comparison: "decreasing" as const, ratios: [0.5, 0.8, 0.9], offsetBars: 0, expected: false },
    { comparison: "decreasing" as const, ratios: [0.5, 0.8, 0.6], offsetBars: 0, expected: true },
  ])("uses the previous candle body ratio for $comparison at offset $offsetBars", ({ comparison, ratios, offsetBars, expected }) => {
    const candleWithBodyRatio = (index: number, ratio: number): OhlcvCandle => {
      const open = 100;
      const close = open + 2 * ratio;
      const low = open - 2 * (1 - ratio);
      return {
        openTime: index * INTERVAL_MS,
        closeTime: (index + 1) * INTERVAL_MS - 1,
        open,
        high: close,
        low,
        close,
        volume: 1_000,
      };
    };
    const leaf: LeafCondition = {
      id: `body-ratio-${comparison}`,
      type: "candle_body_ratio",
      category: "visual_pattern",
      enabled: true,
      parameters: { offset_bars: offsetBars, direction: "any" },
      comparison,
      value: 0.7,
      validationStatus: "ok",
    };
    const candles = ratios.map((ratio, index) => candleWithBodyRatio(index, ratio));

    expect(evaluateConditionNode(leaf, { candles, bar: 2 })).toBe(expected);
  });

  it("evaluates an explicit higher-timeframe candle only after its full base-bar window closes", () => {
    const def = defaultDefinition({
      strategyId: "multi-timeframe-condition-fixture",
      strategyName: "Multi-timeframe condition fixture",
      timeframe: "15m",
    });
    const candles: OhlcvCandle[] = [
      { openTime: 0, closeTime: INTERVAL_MS - 1, open: 100, high: 102, low: 99, close: 101, volume: 1 },
      { openTime: INTERVAL_MS, closeTime: INTERVAL_MS * 2 - 1, open: 101, high: 104, low: 100, close: 103, volume: 2 },
      { openTime: INTERVAL_MS * 2, closeTime: INTERVAL_MS * 3 - 1, open: 103, high: 106, low: 102, close: 105, volume: 3 },
      { openTime: INTERVAL_MS * 3, closeTime: INTERVAL_MS * 4 - 1, open: 105, high: 106, low: 100, close: 101, volume: 4 },
    ];
    const condition: LeafCondition = {
      id: "hourly-bullish-candle",
      type: "candle_body_ratio",
      category: "visual_pattern",
      enabled: true,
      timeframeOverride: "1h",
      parameters: {
        offset_bars: 0,
        direction: "bullish",
        max_upper_wick_ratio: 1,
        max_lower_wick_ratio: 1,
      },
      comparison: "above",
      value: 0.1,
      validationStatus: "ok",
    };
    def.entryConditions.long.children = [condition];
    const conditionTimeframeSeries = buildConditionTimeframeSeries(candles, "15m");

    expect(evaluateConditionNode(def.entryConditions.long, {
      candles: candles.slice(0, 3),
      bar: 2,
      timeframe: "15m",
      baseTimeframe: "15m",
      baseBarIndex: 2,
      conditionTimeframeSeries,
    }, def)).toBe(false);
    expect(evaluateConditionNode(def.entryConditions.long, {
      candles,
      bar: 3,
      timeframe: "15m",
      baseTimeframe: "15m",
      baseBarIndex: 3,
      conditionTimeframeSeries,
    }, def)).toBe(true);

    const gapCandles = [candles[0]!, candles[2]!, candles[3]!];
    const gapTimeframeSeries = buildConditionTimeframeSeries(gapCandles, "15m");
    expect(evaluateConditionNode(def.entryConditions.long, {
      candles: gapCandles,
      bar: 2,
      timeframe: "15m",
      baseTimeframe: "15m",
      baseBarIndex: 2,
      conditionTimeframeSeries: gapTimeframeSeries,
    }, def)).toBe(false);
  });

  it("does not let an untrusted base closeTime expose a completed higher-timeframe candle early", () => {
    const def = defaultDefinition({
      strategyId: "forged-base-close-time-fixture",
      strategyName: "Forged base close-time fixture",
      timeframe: "15m",
    });
    def.entryConditions.long.children = [{
      id: "hourly-bullish-candle",
      type: "candle_body_ratio",
      category: "visual_pattern",
      enabled: true,
      timeframeOverride: "1h",
      parameters: {
        offset_bars: 0,
        direction: "bullish",
        max_upper_wick_ratio: 1,
        max_lower_wick_ratio: 1,
      },
      comparison: "above",
      value: 0,
      validationStatus: "ok",
    }];
    const candles = [
      { openTime: 0, closeTime: INTERVAL_MS * 4 - 1, open: 100, high: 102, low: 99, close: 101, volume: 1 },
      { openTime: INTERVAL_MS, closeTime: INTERVAL_MS * 2 - 1, open: 101, high: 104, low: 100, close: 103, volume: 2 },
      { openTime: INTERVAL_MS * 2, closeTime: INTERVAL_MS * 3 - 1, open: 103, high: 106, low: 102, close: 105, volume: 3 },
      { openTime: INTERVAL_MS * 3, closeTime: INTERVAL_MS * 4 - 1, open: 105, high: 106, low: 100, close: 101, volume: 4 },
    ];
    const series = buildConditionTimeframeSeries(candles, "15m");
    const earlyContext = {
      candles: candles.slice(0, 1),
      bar: 0,
      timeframe: "15m",
      baseTimeframe: "15m",
      baseBarIndex: 0,
      conditionTimeframeSeries: series,
    };

    expect(evaluateBuilderSignal(def, earlyContext)).toBe("FLAT");
    expect(evaluateBuilderSignal(def, {
      ...earlyContext,
      candles,
      bar: 3,
      baseBarIndex: 3,
    })).toBe("LONG");
  });

  it("does not reuse a base-timeframe quote-volume rank for a higher-timeframe condition", () => {
    const def = defaultDefinition({
      strategyId: "timeframe-aligned-quote-rank-fixture",
      strategyName: "Timeframe-aligned quote-rank fixture",
      timeframe: "15m",
    });
    const rankCondition: LeafCondition = {
      id: "hourly-rank-condition",
      type: "quote_volume_rank",
      category: "filter",
      enabled: true,
      timeframeOverride: "1h",
      parameters: {},
      comparison: "true",
      value: 10,
      validationStatus: "ok",
    };
    def.entryConditions.long.children = [rankCondition];
    const candles = fixtureCandles(4);
    const context = {
      candles,
      bar: 3,
      quoteVolumeRank: 5,
      timeframe: "15m",
      baseTimeframe: "15m",
      baseBarIndex: 3,
      conditionTimeframeSeries: buildConditionTimeframeSeries(candles, "15m"),
    };

    expect(getUnavailableBuilderContextReasons(def, context)).toContain(
      "거래대금 순위 조건에 필요한 동일 시점의 종목별 거래대금 순위 데이터가 없습니다.",
    );
    expect(evaluateConditionNode(rankCondition, context)).toBe(false);

    const baseTimeframeRank = { ...rankCondition, timeframeOverride: undefined };
    def.entryConditions.long.children = [baseTimeframeRank];
    expect(getUnavailableBuilderContextReasons(def, context)).toEqual([]);
    expect(evaluateConditionNode(baseTimeframeRank, context)).toBe(true);

    const explicitBaseTimeframeRank = { ...rankCondition, timeframeOverride: "15m" };
    const implicitBaseContext = { ...context, timeframe: undefined };
    def.entryConditions.long.children = [explicitBaseTimeframeRank];
    expect(getUnavailableBuilderContextReasons(def, implicitBaseContext)).toEqual([]);
    expect(evaluateConditionNode(explicitBaseTimeframeRank, implicitBaseContext)).toBe(true);
  });

  it("rejects condition timeframes that cannot be exactly aggregated from the strategy timeframe", () => {
    const def = defaultDefinition({
      strategyId: "invalid-multi-timeframe-condition-fixture",
      strategyName: "Invalid multi-timeframe condition fixture",
      timeframe: "3m",
    });
    def.entryConditions.long.children = [{
      id: "unaligned-timeframe-condition",
      type: "rsi",
      category: "indicator",
      enabled: true,
      timeframeOverride: "5m",
      parameters: { period: 14 },
      comparison: "below",
      value: 30,
      validationStatus: "ok",
    }];
    const validation = validateCanonicalDefinition(def);
    expect(validation.ok).toBe(false);
    if (validation.ok) throw new Error("unaligned timeframe should fail validation");
    expect(validation.errors.join(" ")).toContain("정확히 집계할 수 없습니다");
  });

  it("produces identical trade and equity results for identical inputs", () => {
    const def = fixtureDefinition();
    const candles = fixtureCandles(96);
    const before = structuredClone(def);
    const input = {
      def,
      symbol: "BTCUSDT",
      candles,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      applyFunding: false,
      applySpread: false,
    };

    const first = runConditionBuilderBacktest(input);
    const second = runConditionBuilderBacktest(input);

    expect(first).toEqual(second);
    expect(first.trades.length).toBeGreaterThan(0);
    expect(def).toEqual(before);
  });

  it("evaluates nested AND/OR groups and long/short entry branches independently", () => {
    const def = fixtureDefinition();
    def.entryConditions.long = group("long-root", "AND", [
      group("long-alternative-shapes", "OR", [
        candleDirectionLeaf("long-bullish-or", "bullish"),
        candleDirectionLeaf("long-bearish-or", "bearish"),
      ]),
      candleDirectionLeaf("long-required-bullish", "bullish"),
    ]);
    def.entryConditions.short = group("short-root", "OR", [
      candleDirectionLeaf("short-bearish", "bearish"),
    ]);
    const candles = fixtureCandles(40);

    expect(evaluateConditionNode(def.entryConditions.long, { candles, bar: 32 })).toBe(true);
    expect(evaluateConditionNode(def.entryConditions.long, { candles, bar: 31 })).toBe(false);
    expect(evaluateBuilderSignal(def, { candles, bar: 32 })).toBe("LONG");
    expect(evaluateBuilderSignal(def, { candles, bar: 31 })).toBe("SHORT");
  });

  it("evaluates indicator ranges, direction, and threshold crossings with their configured operator semantics", () => {
    const risingCandles: OhlcvCandle[] = Array.from({ length: 16 }, (_, index) => ({
      openTime: index * INTERVAL_MS,
      closeTime: (index + 1) * INTERVAL_MS - 1,
      open: 100 + index,
      high: 101 + index,
      low: 99 + index,
      close: 100 + index,
      volume: [10, 20, 10][index] ?? 10,
    }));
    const condition = (
      type: LeafCondition["type"],
      comparison: LeafCondition["comparison"],
      value: LeafCondition["value"],
      parameters: LeafCondition["parameters"] = {},
    ): LeafCondition => ({
      id: `${type}-${comparison}`,
      type,
      category: "indicator",
      enabled: true,
      parameters,
      comparison,
      value,
      validationStatus: "ok",
    });

    const rsiRange = condition("rsi", "between", [99, 100], { period: 14 });
    const rsiOutsideRange = condition("rsi", "between", [0, 99], { period: 14 });
    expect(evaluateConditionNode(rsiRange, { candles: risingCandles, bar: 15 })).toBe(true);
    expect(evaluateConditionNode(rsiOutsideRange, { candles: risingCandles, bar: 15 })).toBe(false);
    const closeInsideRange = condition("sma", "between", [114.75, 115.25], { period: 2, compare_to_price: true });
    const indicatorInsideRange = condition("sma", "between", [114.75, 115.25], { period: 2, compare_to_price: false });
    expect(evaluateConditionNode(closeInsideRange, { candles: risingCandles, bar: 15 })).toBe(true);
    expect(evaluateConditionNode(indicatorInsideRange, { candles: risingCandles, bar: 15 })).toBe(false);
    expect(evaluateConditionNode(condition("rsi", "gt", 99, { period: 14 }), { candles: risingCandles, bar: 15 })).toBe(true);
    expect(evaluateConditionNode(condition("rsi", "lt", 101, { period: 14 }), { candles: risingCandles, bar: 15 })).toBe(true);
    // `gt` and `lt` are strict aliases: equality must not pass either gate.
    expect(evaluateConditionNode(condition("rsi", "gt", 100, { period: 14 }), { candles: risingCandles, bar: 15 })).toBe(false);
    expect(evaluateConditionNode(condition("rsi", "lt", 100, { period: 14 }), { candles: risingCandles, bar: 15 })).toBe(false);
    expect(evaluateConditionNode(condition("rsi", "equals", 100, { period: 14 }), { candles: risingCandles, bar: 15 })).toBe(true);

    const emaIncreasing = condition("ema", "increasing", null, { period: 2, compare_to_price: false });
    const emaDecreasing = condition("ema", "decreasing", null, { period: 2, compare_to_price: false });
    expect(evaluateConditionNode(emaIncreasing, { candles: risingCandles, bar: 15 })).toBe(true);
    expect(evaluateConditionNode(emaDecreasing, { candles: risingCandles, bar: 15 })).toBe(false);

    const volumeCrossAbove = condition("volume", "cross_above", 15, { period: 2 });
    const volumeCrossBelow = condition("volume", "cross_below", 15, { period: 2 });
    expect(evaluateConditionNode(volumeCrossAbove, { candles: risingCandles, bar: 1 })).toBe(true);
    expect(evaluateConditionNode(volumeCrossBelow, { candles: risingCandles, bar: 2 })).toBe(true);

    const volumeBelowThresholdWithoutCross = risingCandles.map((candle, index) => ({
      ...candle,
      volume: index === 0 ? 10 : index === 1 ? 12 : 12,
    }));
    const volumeAboveThresholdWithoutCross = risingCandles.map((candle, index) => ({
      ...candle,
      volume: index === 0 ? 20 : index === 1 ? 18 : 18,
    }));
    expect(evaluateConditionNode(volumeCrossAbove, { candles: volumeBelowThresholdWithoutCross, bar: 1 })).toBe(false);
    expect(evaluateConditionNode(volumeCrossBelow, { candles: volumeAboveThresholdWithoutCross, bar: 1 })).toBe(false);
  });

  it("requires an actual prior-to-current price crossing for SMA, EMA, and VWAP", () => {
    const candlesFor = (closes: number[]): OhlcvCandle[] => closes.map((close, index) => ({
      openTime: index * INTERVAL_MS,
      closeTime: (index + 1) * INTERVAL_MS - 1,
      open: close,
      high: close + 1,
      low: close - 1,
      close,
      volume: 10,
    }));
    const priceCross = (
      type: "sma" | "ema" | "vwap",
      comparison: "cross_above" | "cross_below",
    ): LeafCondition => ({
      id: `${type}-${comparison}-price-cross`,
      type,
      category: "indicator",
      enabled: true,
      parameters: { period: 2, compare_to_price: true },
      comparison,
      value: null,
      validationStatus: "ok",
    });

    for (const type of ["sma", "ema", "vwap"] as const) {
      const above = priceCross(type, "cross_above");
      const upwardCross = candlesFor([100, 99, 102]);
      expect(evaluateConditionNode(above, { candles: upwardCross, bar: 2 }), `${type} true cross above`)
        .toBe(true);
      expect(evaluateConditionNode(above, {
        candles: [...upwardCross, ...candlesFor([500]).map((future, index) => ({
          ...future,
          openTime: (index + upwardCross.length) * INTERVAL_MS,
          closeTime: (index + upwardCross.length + 1) * INTERVAL_MS - 1,
        }))],
        bar: 2,
      }), `${type} crossing is invariant to a future candle`).toBe(true);
      expect(evaluateConditionNode(above, { candles: candlesFor([100, 100, 102]), bar: 2 }), `${type} equality then cross above`)
        .toBe(true);
      expect(evaluateConditionNode(above, { candles: candlesFor([99, 100, 101]), bar: 2 }), `${type} already above`)
        .toBe(false);

      const below = priceCross(type, "cross_below");
      const downwardCross = candlesFor([100, 101, 98]);
      expect(evaluateConditionNode(below, { candles: downwardCross, bar: 2 }), `${type} true cross below`)
        .toBe(true);
      expect(evaluateConditionNode(below, {
        candles: [...downwardCross, ...candlesFor([1]).map((future, index) => ({
          ...future,
          openTime: (index + downwardCross.length) * INTERVAL_MS,
          closeTime: (index + downwardCross.length + 1) * INTERVAL_MS - 1,
        }))],
        bar: 2,
      }), `${type} crossing remains invariant to a future candle`).toBe(true);
      expect(evaluateConditionNode(below, { candles: candlesFor([100, 100, 98]), bar: 2 }), `${type} equality then cross below`)
        .toBe(true);
      expect(evaluateConditionNode(below, { candles: candlesFor([101, 100, 99]), bar: 2 }), `${type} already below`)
        .toBe(false);
    }
  });

  it("requires an actual indicator-to-threshold crossing when price comparison is disabled", () => {
    const candlesFor = (closes: number[]): OhlcvCandle[] => closes.map((close, index) => ({
      openTime: index * INTERVAL_MS,
      closeTime: (index + 1) * INTERVAL_MS - 1,
      open: close,
      high: close + 1,
      low: close - 1,
      close,
      volume: 10,
    }));

    for (const type of ["sma", "ema", "vwap"] as const) {
      const above: LeafCondition = {
        id: `${type}-indicator-cross-above-threshold`,
        type,
        category: "indicator",
        enabled: true,
        parameters: { period: 2, compare_to_price: false },
        comparison: "cross_above",
        value: 100,
        validationStatus: "ok",
      };
      expect(evaluateConditionNode(above, { candles: candlesFor([99, 99, 105]), bar: 2 }), `${type} crosses above threshold`)
        .toBe(true);
      expect(evaluateConditionNode(above, { candles: candlesFor([101, 103, 105]), bar: 2 }), `${type} already above threshold`)
        .toBe(false);

      const below: LeafCondition = {
        ...above,
        id: `${type}-indicator-cross-below-threshold`,
        comparison: "cross_below",
      };
      expect(evaluateConditionNode(below, { candles: candlesFor([101, 101, 95]), bar: 2 }), `${type} crosses below threshold`)
        .toBe(true);
      expect(evaluateConditionNode(below, { candles: candlesFor([99, 97, 95]), bar: 2 }), `${type} already below threshold`)
        .toBe(false);
    }
  });

  it("routes valid SMA, EMA, and VWAP price crossings into canonical Backtest trades", () => {
    const closes = [...Array.from({ length: 30 }, () => 100), 102, 103, 104, 105, 104, 103, 102, 101, 100, 99];
    const candles: OhlcvCandle[] = closes.map((close, index) => ({
      openTime: index * INTERVAL_MS,
      closeTime: (index + 1) * INTERVAL_MS - 1,
      open: close,
      high: close + 1,
      low: close - 1,
      close,
      volume: 10,
    }));

    for (const type of ["sma", "ema", "vwap"] as const) {
      const def = fixtureDefinition();
      def.entryConditions.long.children = [{
        id: `${type}-price-cross-backtest`,
        type,
        category: "indicator",
        enabled: true,
        parameters: { period: 2, compare_to_price: true },
        comparison: "cross_above",
        value: null,
        validationStatus: "ok",
      }];
      def.entryConditions.short = group("disabled-short-root", "AND", []);
      def.longEnabled = true;
      def.shortEnabled = false;
      def.execution.longEnabled = true;
      def.execution.shortEnabled = false;

      const result = runConditionBuilderBacktest({
        def,
        symbol: "BTCUSDT",
        candles,
        balance: 10_000,
        feeRate: 0.0004,
        slippageRate: 0.0002,
        applyFunding: false,
        applySpread: false,
      });

      expect(result.trades.some((trade) => trade.side === "LONG" && trade.entryBar === 30), type)
        .toBe(true);
      expect(result.executionLimitations).toEqual([]);
    }
  });

  it("routes bullish and bearish structure conditions through the canonical evaluator", () => {
    const bullishValues: Array<[number, number, number]> = [
      [103, 98, 100], [101, 95, 97], [102, 98, 100], [108, 99, 105], [104, 101, 102],
      [103, 100, 101], [106, 102, 104], [110, 103, 108], [107, 97, 100],
    ];
    const bearishValues: Array<[number, number, number]> = [
      [107, 103, 105], [110, 100, 108], [105, 100, 103], [101, 95, 100], [103, 97, 99],
      [105, 97, 102], [100, 95, 97], [97, 90, 93], [98, 93, 95],
    ];
    const candlesFromValues = (values: Array<[number, number, number]>): OhlcvCandle[] =>
      values.map(([high, low, close], index) => ({
        openTime: index * INTERVAL_MS,
        closeTime: (index + 1) * INTERVAL_MS - 1,
        open: close - 0.1,
        high,
        low,
        close,
        volume: 100,
      }));
    const structure = (
      type: "bullish_structure" | "bearish_structure",
      confirmationCandles = 0,
    ): LeafCondition => ({
      id: type,
      type,
      category: "structure",
      enabled: true,
      parameters: {
        pivot_lookback: 1,
        min_swing_distance_pct: 0,
        confirmation_candles: confirmationCandles,
        close_confirmation: true,
        wick_inclusion: false,
        atr_threshold_mult: 0,
        atr_period: 2,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    });

    const bullishCandles = candlesFromValues(bullishValues);
    const bearishCandles = candlesFromValues(bearishValues);
    expect(evaluateConditionNode(structure("bullish_structure"), { candles: bullishCandles, bar: 8 })).toBe(true);
    expect(evaluateConditionNode(structure("bearish_structure"), { candles: bullishCandles, bar: 8 })).toBe(false);
    expect(evaluateConditionNode(structure("bearish_structure"), { candles: bearishCandles, bar: 8 })).toBe(true);
    expect(evaluateConditionNode(structure("bullish_structure"), { candles: bearishCandles, bar: 8 })).toBe(false);
    expect(evaluateConditionNode(structure("bullish_structure", 1), { candles: bullishCandles, bar: 8 })).toBe(false);
  });

  it.each([
    ["ascending_trend_line", "ascending", "descending_trend_line"],
    ["support_trend_line", "ascending", "resistance_trend_line"],
    ["descending_trend_line", "descending", "ascending_trend_line"],
    ["resistance_trend_line", "descending", "support_trend_line"],
  ] as const)("routes %s through canonical evaluation with the expected direction", (type, direction, oppositeType) => {
    const base = direction === "ascending"
      ? { open: 102, high: 105, low: 100, close: 103 }
      : { open: 97, high: 104, low: 95, close: 98 };
    const candles: OhlcvCandle[] = Array.from({ length: 24 }, (_, index) => ({
      openTime: index * INTERVAL_MS,
      closeTime: (index + 1) * INTERVAL_MS - 1,
      ...base,
      volume: 1_000,
    }));
    if (direction === "ascending") {
      candles[5] = { ...candles[5]!, low: 90 };
      candles[12] = { ...candles[12]!, low: 95 };
      candles[19] = { ...candles[19]!, low: 100 };
    } else {
      candles[5] = { ...candles[5]!, high: 110 };
      candles[12] = { ...candles[12]!, high: 105 };
      candles[19] = { ...candles[19]!, high: 100 };
    }
    const makeCondition = (leafType: typeof type | typeof oppositeType): LeafCondition => ({
      id: leafType,
      type: leafType,
      category: "trend_line",
      enabled: true,
      parameters: {
        min_pivot_count: 2,
        min_touch_count: 3,
        slope_min: 0.5,
        slope_max: 1,
        tolerance_pct: 0.01,
        breakout_by_close: false,
        breakout_by_wick: false,
        confirmation_candles: 0,
        retest_required: false,
        max_age_bars: 30,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    });

    expect(evaluateConditionNode(makeCondition(type), { candles, bar: 19 })).toBe(true);
    expect(evaluateConditionNode(makeCondition(oppositeType), { candles, bar: 19 })).toBe(false);
  });

  it("keeps the signal at a historical bar unchanged when only future candles change", () => {
    const def = fixtureDefinition();
    const candles = fixtureCandles(64);
    const bar = 42;
    const prefix = candles.slice(0, bar + 1);
    const futurePoison = [
      {
        ...fixtureCandles(1)[0]!,
        openTime: (bar + 1) * INTERVAL_MS,
        closeTime: (bar + 2) * INTERVAL_MS - 1,
        open: 100_000,
        high: 200_000,
        low: 1,
        close: 150_000,
      },
      {
        ...fixtureCandles(1)[0]!,
        openTime: (bar + 2) * INTERVAL_MS,
        closeTime: (bar + 3) * INTERVAL_MS - 1,
        open: 150_000,
        high: 250_000,
        low: 10,
        close: 20,
      },
    ];

    expect(evaluateBuilderSignal(def, { candles: prefix, bar })).toBe(
      evaluateBuilderSignal(def, { candles: [...prefix, ...futurePoison], bar }),
    );
  });

  it("keeps chart-drawn zones, levels, and trendlines independent of future candles", () => {
    const candles = fixtureCandles(64);
    const bar = 42;
    const prefix = candles.slice(0, bar + 1);
    const futurePoison: OhlcvCandle[] = [
      {
        ...candles[bar + 1]!,
        open: 100_000,
        high: 200_000,
        low: 1,
        close: 150_000,
      },
      {
        ...candles[bar + 2]!,
        open: 150_000,
        high: 250_000,
        low: 10,
        close: 20,
      },
    ];
    const drawnConditions: LeafCondition[] = [
      {
        id: "drawn-zone",
        type: "drawn_price_zone",
        category: "visual_pattern",
        enabled: true,
        parameters: {
          anchor_offset_bars: 2,
          low_close_ratio: 0.95,
          high_close_ratio: 1.1,
          side: "long",
          trigger: "touch",
          invalidate_on_close_beyond: true,
          first_touch_only: false,
        },
        comparison: "true",
        value: true,
        validationStatus: "ok",
      },
      {
        id: "drawn-level",
        type: "drawn_price_level",
        category: "visual_pattern",
        enabled: true,
        parameters: {
          anchor_offset_bars: 2,
          level_close_ratio: 0.8,
          trigger: "close_above",
        },
        comparison: "true",
        value: true,
        validationStatus: "ok",
      },
      {
        id: "drawn-trendline",
        type: "drawn_price_trendline",
        category: "visual_pattern",
        enabled: true,
        parameters: {
          start_offset_bars: 4,
          end_offset_bars: 2,
          start_close_ratio: 0.8,
          end_close_ratio: 0.8,
          side: "support",
          tolerance_pct: 0.3,
          trigger: "close_above",
        },
        comparison: "true",
        value: true,
        validationStatus: "ok",
      },
    ];

    for (const condition of drawnConditions) {
      const def = fixtureDefinition();
      def.entryConditions.long.children = [condition];
      const prefixSignal = evaluateBuilderSignal(def, { candles: prefix, bar });
      expect(prefixSignal, condition.type).toBe("LONG");
      expect(
        evaluateBuilderSignal(def, { candles: [...prefix, ...futurePoison], bar }),
        condition.type,
      ).toBe(prefixSignal);
    }
  });

  it("keeps detected OB and FVG signals independent of future candles", () => {
    const futurePoison: OhlcvCandle[] = [
      {
        ...fixtureCandles(1)[0]!,
        openTime: 20 * INTERVAL_MS,
        closeTime: 21 * INTERVAL_MS - 1,
        open: 100_000,
        high: 200_000,
        low: 1,
        close: 150_000,
      },
      {
        ...fixtureCandles(1)[0]!,
        openTime: 21 * INTERVAL_MS,
        closeTime: 22 * INTERVAL_MS - 1,
        open: 150_000,
        high: 250_000,
        low: 10,
        close: 20,
      },
    ];

    const orderBlockCandles: OhlcvCandle[] = Array.from({ length: 7 }, (_, index) => ({
      openTime: index * INTERVAL_MS,
      closeTime: (index + 1) * INTERVAL_MS - 1,
      open: 101,
      high: 101.2,
      low: 100.8,
      close: 101,
      volume: 1_000,
    }));
    orderBlockCandles[4] = {
      ...orderBlockCandles[4]!,
      open: 100,
      high: 100.1,
      low: 99.4,
      close: 99.5,
    };
    orderBlockCandles[5] = {
      ...orderBlockCandles[5]!,
      open: 99.5,
      high: 101.7,
      low: 99.4,
      close: 101.5,
      volume: 2_000,
    };
    orderBlockCandles[6] = {
      ...orderBlockCandles[6]!,
      open: 99.7,
      high: 100,
      low: 99.6,
      close: 99.8,
    };

    const fvgCandles: OhlcvCandle[] = [
      { ...fixtureCandles(1)[0]!, openTime: 0, closeTime: INTERVAL_MS - 1, open: 99, high: 100, low: 98, close: 99 },
      { ...fixtureCandles(1)[0]!, openTime: INTERVAL_MS, closeTime: 2 * INTERVAL_MS - 1, open: 100, high: 103, low: 99.5, close: 102 },
      { ...fixtureCandles(1)[0]!, openTime: 2 * INTERVAL_MS, closeTime: 3 * INTERVAL_MS - 1, open: 103, high: 104, low: 102, close: 103.5 },
      { ...fixtureCandles(1)[0]!, openTime: 3 * INTERVAL_MS, closeTime: 4 * INTERVAL_MS - 1, open: 103, high: 104, low: 102.5, close: 103 },
      { ...fixtureCandles(1)[0]!, openTime: 4 * INTERVAL_MS, closeTime: 5 * INTERVAL_MS - 1, open: 101, high: 101.5, low: 100.5, close: 101 },
    ];

    const detectedConditions: Array<{ candles: OhlcvCandle[]; bar: number; condition: LeafCondition }> = [
      {
        candles: orderBlockCandles,
        bar: 6,
        condition: {
          id: "bullish-ob-no-lookahead",
          type: "bullish_order_block",
          category: "visual_pattern",
          enabled: true,
          parameters: {
            body_only: true,
            atr_period: 1,
            min_impulse_atr_mult: 0,
            min_impulse_pct: 0,
            min_volume_mult: 0,
            max_age_bars: 20,
            mitigation_pct: 50,
            first_touch_only: false,
            retest_allowed: false,
            entry_inside_block: true,
            invalidate_on_close_beyond: true,
          },
          comparison: "true",
          value: true,
          validationStatus: "ok",
        },
      },
      {
        candles: fvgCandles,
        bar: 4,
        condition: {
          id: "bullish-fvg-no-lookahead",
          type: "bullish_fvg",
          category: "visual_pattern",
          enabled: true,
          parameters: {
            min_gap_abs: 0,
            min_gap_pct: 0,
            atr_relative_mult: 0,
            partial_fill_pct: 0,
            full_fill_invalidates: false,
            max_age_bars: 20,
            first_touch_only: false,
            entry_inside_gap: true,
            invalidate_on_close_through: false,
          },
          comparison: "true",
          value: true,
          validationStatus: "ok",
        },
      },
    ];

    for (const { candles, bar, condition } of detectedConditions) {
      const prefix = candles.slice(0, bar + 1);
      const def = fixtureDefinition();
      def.entryConditions.long.children = [condition];
      const prefixSignal = evaluateBuilderSignal(def, { candles: prefix, bar });
      expect(prefixSignal, condition.type).toBe("LONG");
      expect(
        evaluateBuilderSignal(def, { candles: [...prefix, ...futurePoison], bar }),
        condition.type,
      ).toBe(prefixSignal);
    }
  });

  it("keeps structure and support/resistance signals independent of future candles", () => {
    const structureValues = [100, 105, 95, 104, 96, 100, 101, 107];
    const structureCandles: OhlcvCandle[] = structureValues.map((close, index) => ({
      openTime: index * INTERVAL_MS,
      closeTime: (index + 1) * INTERVAL_MS - 1,
      open: close - 0.1,
      high: close + 0.2,
      low: close - 0.2,
      close,
      volume: 100,
    }));
    structureCandles[1] = { ...structureCandles[1]!, high: 106, low: 104 };
    structureCandles[2] = { ...structureCandles[2]!, high: 96, low: 94 };
    structureCandles[3] = { ...structureCandles[3]!, high: 105, low: 103 };
    structureCandles[4] = { ...structureCandles[4]!, high: 97, low: 95 };
    structureCandles[5] = { ...structureCandles[5]!, high: 100.2, low: 99.8 };
    structureCandles[6] = { ...structureCandles[6]!, high: 101.2, low: 100.8 };
    structureCandles[7] = { ...structureCandles[7]!, high: 107.2, low: 106.8 };

    const supportResistanceCandles: OhlcvCandle[] = [
      [102, 105, 101, 103],
      [102, 105, 101, 103],
      [102, 105, 101, 103],
      [102, 105, 101, 103],
      [102, 105, 101, 103],
      [102, 105, 100, 103],
      [102, 105, 101, 103],
      [102, 105, 101, 103],
      [102, 105, 101, 103],
      [102, 105, 101, 103],
      [100.5, 102, 100, 101],
    ].map(([open, high, low, close], index) => ({
      openTime: index * INTERVAL_MS,
      closeTime: (index + 1) * INTERVAL_MS - 1,
      open: open!,
      high: high!,
      low: low!,
      close: close!,
      volume: 100,
    }));

    const futurePoison: OhlcvCandle[] = [{
      openTime: 20 * INTERVAL_MS,
      closeTime: 21 * INTERVAL_MS - 1,
      open: 100_000,
      high: 200_000,
      low: 1,
      close: 150_000,
      volume: 100_000,
    }];

    const scenarios: Array<{ candles: OhlcvCandle[]; bar: number; condition: LeafCondition }> = [
      {
        candles: structureCandles,
        bar: 7,
        condition: {
          id: "structure-no-lookahead",
          type: "break_of_structure",
          category: "visual_pattern",
          enabled: true,
          parameters: {
            pivot_lookback: 1,
            min_swing_distance_pct: 0,
            confirmation_candles: 0,
            close_confirmation: true,
            wick_inclusion: false,
            atr_threshold_mult: 0,
          },
          comparison: "true",
          value: true,
          validationStatus: "ok",
        },
      },
      {
        candles: supportResistanceCandles,
        bar: 10,
        condition: {
          id: "support-resistance-no-lookahead",
          type: "support_zone",
          category: "visual_pattern",
          enabled: true,
          parameters: {
            lookback: 8,
            min_touches: 2,
            tolerance_pct: 0.2,
            zone_width_pct: 1,
            volume_confirmation: false,
            breakout_confirmation: false,
            max_age_bars: 20,
          },
          comparison: "true",
          value: true,
          validationStatus: "ok",
        },
      },
    ];

    for (const { candles, bar, condition } of scenarios) {
      const prefix = candles.slice(0, bar + 1);
      const def = fixtureDefinition();
      def.entryConditions.long.children = [condition];
      const prefixSignal = evaluateBuilderSignal(def, { candles: prefix, bar });
      expect(prefixSignal, condition.type).toBe("LONG");
      expect(
        evaluateBuilderSignal(def, { candles: [...prefix, ...futurePoison], bar }),
        condition.type,
      ).toBe(prefixSignal);
    }
  });

  it("returns explicit limitations when Backtest lacks rank and historical spread data", () => {
    const def = fixtureDefinition();
    def.entryConditions.long.children = [
      {
        id: "rank-required",
        type: "quote_volume_rank",
        category: "filter",
        enabled: true,
        parameters: {},
        comparison: "true",
        value: 10,
        validationStatus: "ok",
      },
      {
        id: "spread-required",
        type: "spread_limit",
        category: "filter",
        enabled: true,
        parameters: {},
        comparison: "true",
        value: 0.2,
        validationStatus: "ok",
      },
    ];
    const result = runConditionBuilderBacktest({
      def,
      symbol: "BTCUSDT",
      candles: fixtureCandles(48),
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      // A configured cost assumption is not timestamp-specific bid/ask evidence.
      applySpread: true,
      spreadRate: 0.25,
    });

    expect(result.trades).toHaveLength(0);
    expect(result.executionLimitations).toContain(
      "거래대금 순위 조건에 필요한 동일 시점의 종목별 거래대금 순위 데이터가 없습니다.",
    );
    expect(result.executionLimitations).toContain(
      "스프레드 조건에 필요한 해당 시점의 매수·매도 호가 데이터가 없습니다.",
    );
  });
});
