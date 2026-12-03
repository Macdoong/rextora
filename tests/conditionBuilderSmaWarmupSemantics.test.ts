import { expect, test } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { evaluateBuilderSignal, evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import { runConditionBuilderBacktest } from "../src/lib/rextora/strategy/conditionBacktest";
import { defaultDefinition, validateCanonicalDefinition } from "../src/lib/rextora/strategy/definition/validator";
import type { LeafCondition } from "../src/lib/rextora/strategy/definition/types";

function risingCandles(count: number): OhlcvCandle[] {
  return Array.from({ length: count }, (_, index) => {
    const close = 100 + index;
    return {
      openTime: index * 60_000,
      closeTime: (index + 1) * 60_000 - 1,
      open: close,
      high: close + 1,
      low: close - 1,
      close,
      volume: 1_000,
    };
  });
}

function smaCondition(comparison: LeafCondition["comparison"]): LeafCondition {
  return {
    id: `sma-${comparison}`,
    type: "sma",
    category: "indicator",
    enabled: true,
    parameters: { period: 100, compare_to_price: false },
    comparison,
    value: 0,
    validationStatus: "ok",
  };
}

test("SMA conditions fail closed until the configured lookback is complete", () => {
  const definition = defaultDefinition({
    strategyId: "sma-warmup-contract",
    strategyName: "SMA warm-up contract",
  });
  const increasing = smaCondition("increasing");
  definition.entryConditions.long.children = [increasing];
  expect(validateCanonicalDefinition(definition)).toEqual({ ok: true });

  const candles = risingCandles(101);
  expect(evaluateConditionNode(smaCondition("above"), { candles, bar: 98 })).toBe(false);
  expect(evaluateConditionNode(increasing, { candles, bar: 99 })).toBe(false);
  expect(evaluateConditionNode(increasing, { candles, bar: 100 })).toBe(true);
  expect(evaluateBuilderSignal(definition, { candles, bar: 98 })).toBe("FLAT");
  expect(evaluateBuilderSignal(definition, { candles, bar: 99 })).toBe("FLAT");
  expect(evaluateBuilderSignal(definition, { candles, bar: 100 })).toBe("LONG");

  const backtest = runConditionBuilderBacktest({
    def: definition,
    symbol: "BTCUSDT",
    candles,
    balance: 10_000,
    feeRate: 0,
    slippageRate: 0,
  });
  expect(backtest.trades.length).toBeGreaterThan(0);
  expect(backtest.trades.every((trade) => trade.entryBar >= 100)).toBe(true);
});
