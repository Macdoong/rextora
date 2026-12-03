import { expect, test } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import type { LeafCondition } from "../src/lib/rextora/strategy/definition/types";

test("preserved compare_to_price does not turn an RSI oscillator comparison into a close-price comparison", () => {
  const candles: OhlcvCandle[] = [100, 99, 98].map((close, index) => ({
    openTime: index * 60_000,
    closeTime: (index + 1) * 60_000 - 1,
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    volume: 1_000,
  }));
  const rsi: LeafCondition = {
    id: "preserved-rsi-price-flag",
    type: "rsi",
    category: "indicator",
    enabled: true,
    parameters: { period: 2, compare_to_price: true },
    comparison: "above",
    value: 50,
    validationStatus: "ok",
  };

  // RSI(2) is zero on the descending series. The preserved, unsupported flag
  // must not make a close of 98 satisfy an RSI threshold of 50.
  expect(evaluateConditionNode(rsi, { candles, bar: 2 })).toBe(false);
});
