import { expect, test } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { evaluateBuilderSignal, evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import { runConditionBuilderBacktest } from "../src/lib/rextora/strategy/conditionBacktest";
import { defaultDefinition, validateCanonicalDefinition } from "../src/lib/rextora/strategy/definition/validator";
import type { LeafCondition } from "../src/lib/rextora/strategy/definition/types";

function candlesFromCloses(closes: number[]): OhlcvCandle[] {
  return closes.map((close, index) => ({
    openTime: index * 60_000,
    closeTime: (index + 1) * 60_000 - 1,
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    volume: 1_000,
  }));
}

function rocCondition(
  period: number,
  comparison: LeafCondition["comparison"],
  threshold: number,
): LeafCondition {
  return {
    id: `roc-${period}-${comparison}-${threshold}`,
    type: "roc",
    category: "indicator",
    enabled: true,
    parameters: { period },
    comparison,
    value: threshold,
    validationStatus: "ok",
  };
}

test("ROC thresholds and prior-sample operators wait for complete lookback evidence", () => {
  const longPeriod = rocCondition(100, "above", -1);
  const flat = candlesFromCloses(Array(101).fill(100));
  const definition = defaultDefinition({
    strategyId: "roc-warmup-contract",
    strategyName: "ROC warm-up contract",
  });
  definition.entryConditions.long.children = [longPeriod];
  expect(validateCanonicalDefinition(definition)).toEqual({ ok: true });

  expect(evaluateConditionNode(longPeriod, { candles: flat, bar: 30 })).toBe(false);
  expect(evaluateBuilderSignal(definition, { candles: flat, bar: 30 })).toBe("FLAT");
  expect(evaluateConditionNode(longPeriod, { candles: flat, bar: 100 })).toBe(true);
  expect(evaluateBuilderSignal(definition, { candles: flat, bar: 100 })).toBe("LONG");

  const growing = candlesFromCloses([100, 100, 110, 116]);
  expect(evaluateConditionNode(rocCondition(2, "cross_above", 5), {
    candles: growing,
    bar: 2,
  })).toBe(false);
  expect(evaluateConditionNode(rocCondition(2, "increasing", 0), {
    candles: growing,
    bar: 2,
  })).toBe(false);
  expect(evaluateConditionNode(rocCondition(2, "cross_above", 12), {
    candles: growing,
    bar: 3,
  })).toBe(true);
  expect(evaluateConditionNode(rocCondition(2, "increasing", 0), {
    candles: growing,
    bar: 3,
  })).toBe(true);

  const backtest = runConditionBuilderBacktest({
    def: definition,
    symbol: "BTCUSDT",
    candles: flat,
    balance: 10_000,
    feeRate: 0,
    slippageRate: 0,
  });
  expect(backtest.trades.length).toBeGreaterThan(0);
  expect(backtest.trades.every((trade) => trade.entryBar >= 100)).toBe(true);
});
