import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { evaluateBuilderSignal } from "../src/lib/rextora/strategy/conditions/evaluator";
import { defaultDefinition } from "../src/lib/rextora/strategy/definition/validator";
import { emptyGroup, newLeafId } from "../src/lib/rextora/strategy/definition/types";
import { runConditionBuilderBacktest } from "../src/lib/rextora/strategy/conditionBacktest";

function chochCandles(): OhlcvCandle[] {
  const warmup = Array.from({ length: 30 }, (_, index) => ({
    openTime: index * 900_000,
    closeTime: (index + 1) * 900_000 - 1,
    open: 7.9,
    high: 8.5,
    low: 7.5,
    close: 8,
    volume: 1_000,
  }));
  const reversal: Array<[number, number, number]> = [
    [8, 6, 7],
    [9, 4, 5],
    [10, 7, 9],
    [8, 5, 6],
    [12, 7, 11],
    [9, 3, 4],
    [8, 4, 6],
  ];
  return [
    ...warmup,
    ...reversal.map(([high, low, close], index) => {
      const openTime = (warmup.length + index) * 900_000;
      return {
        openTime,
        closeTime: openTime + 900_000 - 1,
        open: close - 0.1,
        high,
        low,
        close,
        volume: 1_000,
      };
    }),
  ];
}

function definition() {
  const def = defaultDefinition({ strategyId: "choch-backtest", strategyName: "ChoCH integration" });
  def.shortEnabled = false;
  def.execution = { ...def.execution, longEnabled: true, shortEnabled: false, costGuardEnabled: false };
  def.risk = {
    ...def.risk,
    stopLossAtrMult: 1,
    takeProfitAtrMult: 2,
    maxHoldBars: 10,
    useTrailing: false,
  };
  def.entryConditions.long = {
    ...emptyGroup("AND"),
    children: [{
      id: newLeafId(),
      type: "change_of_character",
      category: "structure",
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
    }],
  };
  return def;
}

describe("canonical ChoCH condition through the authoritative Backtest engine", () => {
  it("dispatches a confirmed reversal into a CONDITION_BUILDER trade without future-candle leakage", () => {
    const candles = chochCandles();
    const def = definition();
    expect(evaluateBuilderSignal(def, { candles: candles.slice(0, 36), bar: 35 })).toBe("FLAT");
    expect(evaluateBuilderSignal(def, { candles, bar: 36 })).toBe("LONG");

    const run = (input: OhlcvCandle[]) => runConditionBuilderBacktest({
      def,
      symbol: "BTCUSDT",
      candles: input,
      balance: 10_000,
      feeRate: 0,
      slippageRate: 0,
      applyFunding: false,
      applySpread: false,
    });
    const baseline = run(candles);
    expect(baseline.trades.length).toBeGreaterThan(0);
    expect(baseline.trades[0]).toMatchObject({
      signalType: "CONDITION_BUILDER",
      side: "LONG",
      entryBar: 36,
    });

    const futureExtreme = {
      ...candles.at(-1)!,
      openTime: candles.at(-1)!.openTime + 900_000,
      closeTime: candles.at(-1)!.closeTime + 900_000,
      high: 30,
      low: 2,
      close: 20,
    };
    const withFutureExtreme = run([...candles, futureExtreme]);
    expect(withFutureExtreme.trades[0]).toMatchObject({
      signalType: "CONDITION_BUILDER",
      side: "LONG",
      entryBar: baseline.trades[0]!.entryBar,
    });
  });
});
