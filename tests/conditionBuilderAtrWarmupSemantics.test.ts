import { expect, test } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import {
  evaluateBuilderSignal,
  evaluateConditionNode,
} from "../src/lib/rextora/strategy/conditions/evaluator";
import { defaultDefinition } from "../src/lib/rextora/strategy/definition/validator";
import type { LeafCondition } from "../src/lib/rextora/strategy/definition/types";

const ATR_PERIOD = 100;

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

function atrAboveOne(): LeafCondition {
  return {
    id: "atr-long-warmup",
    type: "atr",
    category: "indicator",
    enabled: true,
    parameters: { period: ATR_PERIOD },
    comparison: "above",
    value: 1,
    validationStatus: "ok",
  };
}

function minVolatility(): LeafCondition {
  return {
    id: "min-volatility-long-warmup",
    type: "min_volatility",
    category: "filter",
    enabled: true,
    parameters: { atr_period: ATR_PERIOD },
    comparison: "true",
    value: 0.5,
    validationStatus: "ok",
  };
}

function atrFirstValidCross(): LeafCondition {
  return {
    ...atrAboveOne(),
    id: "atr-first-valid-cross",
    comparison: "cross_above",
    value: 1.005,
  };
}

function risingToFirstValidAtrCross(): OhlcvCandle[] {
  return Array.from({ length: ATR_PERIOD + 1 }, (_, index) => {
    const trueRange = index === ATR_PERIOD ? 2 : 1;
    return {
      openTime: index * 60_000,
      closeTime: (index + 1) * 60_000 - 1,
      open: 100,
      high: 100 + trueRange / 2,
      low: 100 - trueRange / 2,
      close: 100,
      volume: 1_000,
    };
  });
}

test("ATR conditions do not treat a partial-period estimate as a completed indicator", () => {
  const candles = descendingCandles(ATR_PERIOD + 1);
  const atr = atrAboveOne();
  const volatility = minVolatility();

  // ATR is seeded by this engine at index=period. Its partial running averages
  // before that boundary are not evidence for a configured period=100 rule.
  expect(evaluateConditionNode(atr, { candles, bar: 30 })).toBe(false);
  expect(evaluateConditionNode(volatility, { candles, bar: 30 })).toBe(false);

  const definition = defaultDefinition({
    strategyId: "atr-warmup-no-false-signal",
    strategyName: "ATR warm-up must not signal",
    timeframe: "1m",
  });
  definition.entryConditions.long.children = [atr];
  expect(evaluateBuilderSignal(definition, { candles, bar: 30 })).toBe("FLAT");

  const filterDefinition = defaultDefinition({
    strategyId: "atr-filter-warmup-no-false-signal",
    strategyName: "ATR filter warm-up must not signal",
    timeframe: "1m",
  });
  filterDefinition.filters.minVolatilityPct = 0;
  filterDefinition.entryConditions.long.children = [{
    id: "always-enough-quote-volume",
    type: "min_quote_volume",
    category: "filter",
    enabled: true,
    parameters: {},
    comparison: "true",
    value: 0,
    validationStatus: "ok",
  }];
  expect(evaluateBuilderSignal(filterDefinition, {
    candles,
    bar: 13,
    quoteVolume: 1,
  })).toBe("FLAT");
  expect(evaluateBuilderSignal(filterDefinition, {
    candles,
    bar: 14,
    quoteVolume: 1,
  })).toBe("LONG");

  expect(evaluateConditionNode(atr, { candles, bar: ATR_PERIOD })).toBe(true);
  expect(evaluateConditionNode(volatility, { candles, bar: ATR_PERIOD })).toBe(true);

  const crossingCandles = risingToFirstValidAtrCross();
  expect(evaluateConditionNode(atrFirstValidCross(), {
    candles: crossingCandles,
    bar: ATR_PERIOD,
  })).toBe(false);

  const secondCompletedAtrSample = {
    ...crossingCandles[ATR_PERIOD]!,
    openTime: (ATR_PERIOD + 1) * 60_000,
    closeTime: (ATR_PERIOD + 2) * 60_000 - 1,
  };
  const fullySeededCross = {
    ...atrFirstValidCross(),
    value: 1.015,
  };
  expect(evaluateConditionNode(fullySeededCross, {
    candles: [...crossingCandles, secondCompletedAtrSample],
    bar: ATR_PERIOD + 1,
  })).toBe(true);
});
