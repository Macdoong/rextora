import { expect, test } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { buildConditionTimeframeSeries } from "../src/lib/rextora/strategy/conditions/multiTimeframe";
import { evaluateBuilderSignal, evaluateConditionNode, getUnavailableBuilderContextReasons } from "../src/lib/rextora/strategy/conditions/evaluator";
import { defaultDefinition } from "../src/lib/rextora/strategy/definition/validator";

const BASE_INTERVAL_MS = 15 * 60_000;

test("higher-timeframe quote-volume conditions use the completed aggregate, not the base-bar scalar", () => {
  const candles = makeCandles(4).map((candle) => ({ ...candle, quoteVolume: 10 }));
  const series = buildConditionTimeframeSeries(candles, "15m");
  const condition = {
    id: "hourly-min-quote-volume",
    type: "min_quote_volume" as const,
    category: "filter" as const,
    enabled: true,
    timeframeOverride: "1h",
    parameters: { min: 100 },
    comparison: "true" as const,
    value: 100,
    validationStatus: "ok" as const,
  };
  const context = {
    candles,
    bar: 3,
    quoteVolume: 1_000,
    timeframe: "15m",
    baseTimeframe: "15m",
    baseBarIndex: 3,
    conditionTimeframeSeries: series,
  };
  const definition = defaultDefinition({ strategyId: "hourly-quote-volume", strategyName: "Hourly quote volume" });
  definition.entryConditions.long.children = [condition];

  // The completed 1h candle has 40 quote-volume units. A stale base-context
  // scalar of 1,000 must not make this hourly threshold pass.
  expect(series.get("1h")?.candles[0]?.quoteVolume).toBe(40);
  expect(evaluateConditionNode(condition, context)).toBe(false);
  expect(getUnavailableBuilderContextReasons(definition, context)).toEqual([]);

  expect(evaluateConditionNode({ ...condition, timeframeOverride: undefined }, context)).toBe(true);

  const candlesWithMissingQuoteVolume = candles.map(({ quoteVolume, ...candle }, index) =>
    index === 0 ? candle : { ...candle, quoteVolume },
  );
  const incompleteSeries = buildConditionTimeframeSeries(candlesWithMissingQuoteVolume, "15m");
  const incompleteContext = {
    ...context,
    candles: candlesWithMissingQuoteVolume,
    conditionTimeframeSeries: incompleteSeries,
  };
  expect(incompleteSeries.get("1h")?.candles[0]).not.toHaveProperty("quoteVolume");
  expect(evaluateConditionNode(condition, incompleteContext)).toBe(false);
  expect(getUnavailableBuilderContextReasons(definition, incompleteContext)).toContain(
    "최소 거래대금 조건에 필요한 캔들 호가 자산 거래량이 없습니다.",
  );
});

function makeCandles(count: number): OhlcvCandle[] {
  return Array.from({ length: count }, (_, index) => {
    const bullishFirstHour = index < 4;
    const open = bullishFirstHour ? 100 + index : 200 - index;
    const close = bullishFirstHour ? open + 1 : open - 50;
    return {
      openTime: index * BASE_INTERVAL_MS,
      // Deliberately use canonical close times; separate tests cover forged ones.
      closeTime: (index + 1) * BASE_INTERVAL_MS - 1,
      open,
      high: Math.max(open, close) + 1,
      low: Math.min(open, close) - 1,
      close,
      volume: 10 + index,
    };
  });
}

test("higher-timeframe visual conditions use only fully closed data and ignore appended future bars", () => {
  const definition = defaultDefinition({
    strategyId: "higher-timeframe-future-poison",
    strategyName: "Higher timeframe future-poison fixture",
    timeframe: "15m",
  });
  definition.entryConditions.long.children = [{
    id: "closed-hourly-bullish-candle",
    type: "candle_body_ratio",
    category: "visual_pattern",
    enabled: true,
    timeframeOverride: "1h",
    parameters: { offset_bars: 0, direction: "bullish" },
    comparison: "above",
    value: 0.1,
    validationStatus: "ok",
  }];

  const originalCandles = makeCandles(4);
  const originalSeries = buildConditionTimeframeSeries(originalCandles, "15m");
  expect(evaluateBuilderSignal(definition, {
    candles: originalCandles.slice(0, 3),
    bar: 2,
    timeframe: "15m",
    baseTimeframe: "15m",
    baseBarIndex: 2,
    conditionTimeframeSeries: originalSeries,
  })).toBe("FLAT");

  const originalSignal = evaluateBuilderSignal(definition, {
    candles: originalCandles,
    bar: 3,
    timeframe: "15m",
    baseTimeframe: "15m",
    baseBarIndex: 3,
    conditionTimeframeSeries: originalSeries,
  });
  const extendedCandles = makeCandles(8);
  const extendedSeries = buildConditionTimeframeSeries(extendedCandles, "15m");
  const afterAppendingFutureBars = evaluateBuilderSignal(definition, {
    candles: extendedCandles.slice(0, 4),
    bar: 3,
    timeframe: "15m",
    baseTimeframe: "15m",
    baseBarIndex: 3,
    conditionTimeframeSeries: extendedSeries,
  });

  expect(originalSignal).toBe("LONG");
  expect(afterAppendingFutureBars).toBe(originalSignal);
});
