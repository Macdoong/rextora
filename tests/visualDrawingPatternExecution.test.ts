import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { buildCandleSequenceConditions } from "../src/lib/rextora/strategy/conditions/candleSequenceDrawing";
import { evaluateBuilderSignal } from "../src/lib/rextora/strategy/conditions/evaluator";
import { defaultDefinition } from "../src/lib/rextora/strategy/definition/validator";
import { runConditionBuilderBacktest } from "../src/lib/rextora/strategy/conditionBacktest";

const INTERVAL_MS = 15 * 60_000;

function historicalFixture(): OhlcvCandle[] {
  return Array.from({ length: 72 }, (_, index) => {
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

describe("visual candle drawing to canonical pattern execution", () => {
  it("detects the exact drawn historical sequence in the canonical Backtest without future-candle influence", () => {
    const candles = historicalFixture();
    const selectedIndices = [31, 33, 35];
    const selectedBodySizes = [0.2, 0.6, 1.0];
    for (const [position, index] of selectedIndices.entries()) {
      const candle = candles[index]!;
      const bodySize = selectedBodySizes[position]!;
      const close = candle.open - bodySize;
      candles[index] = {
        ...candle,
        high: candle.open + 0.1,
        low: close - 0.1,
        close,
      };
    }

    const drawing = buildCandleSequenceConditions(
      candles.map((candle) => ({
        time: candle.openTime,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        volume: candle.volume,
      })),
      selectedIndices,
      0,
    );
    expect(drawing.ok).toBe(true);
    if (!drawing.ok) throw new Error(drawing.error);

    const definition = defaultDefinition({
      strategyId: "visual-drawing-execution-fixture",
      strategyName: "Visual drawing execution fixture",
      timeframe: "15m",
    });
    definition.entryConditions.long.children = [drawing.group];
    definition.risk.maxHoldBars = 2;

    expect(evaluateBuilderSignal(definition, { candles, bar: 35 })).toBe("LONG");
    expect(evaluateBuilderSignal(definition, { candles, bar: 34 })).not.toBe("LONG");

    const futurePoison: OhlcvCandle[] = [
      {
        ...candles[36]!,
        openTime: 36 * INTERVAL_MS,
        closeTime: 37 * INTERVAL_MS - 1,
        open: 100_000,
        high: 200_000,
        low: 1,
        close: 150_000,
      },
      {
        ...candles[37]!,
        openTime: 37 * INTERVAL_MS,
        closeTime: 38 * INTERVAL_MS - 1,
        open: 150_000,
        high: 250_000,
        low: 10,
        close: 20,
      },
    ];
    expect(evaluateBuilderSignal(definition, {
      candles: [...candles, ...futurePoison],
      bar: 35,
    })).toBe("LONG");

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
    expect(result.trades.some((trade) => trade.entryBar === 35 && trade.signalType === "CONDITION_BUILDER")).toBe(true);
    expect(result.endingBalance).toEqual(expect.any(Number));
    expect(Number.isFinite(result.endingBalance)).toBe(true);
  });

  it("executes a drawn bearish multi-candle sequence on the short side only", () => {
    const candles = historicalFixture();
    const selectedIndices = [30, 32, 34];
    const selectedBodySizes = [0.2, 0.6, 1.0];
    for (const [position, index] of selectedIndices.entries()) {
      const candle = candles[index]!;
      const bodySize = selectedBodySizes[position]!;
      const close = candle.open - bodySize;
      candles[index] = {
        ...candle,
        high: candle.open + 0.1,
        low: close - 0.1,
        close,
      };
    }

    const drawing = buildCandleSequenceConditions(
      candles.map((candle) => ({
        time: candle.openTime,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        volume: candle.volume,
      })),
      selectedIndices,
      0,
    );
    expect(drawing.ok).toBe(true);
    if (!drawing.ok) throw new Error(drawing.error);
    expect(drawing.group.children.map((condition) => condition.parameters.direction))
      .toEqual(["bearish", "bearish", "bearish"]);

    const definition = defaultDefinition({
      strategyId: "visual-drawing-short-sequence-fixture",
      strategyName: "Visual drawing short sequence fixture",
      timeframe: "15m",
    });
    definition.entryConditions.short = drawing.group;
    definition.longEnabled = false;
    definition.execution.longEnabled = false;
    definition.risk.maxHoldBars = 2;

    expect(evaluateBuilderSignal(definition, { candles, bar: 34 })).toBe("SHORT");
    expect(evaluateBuilderSignal(definition, { candles, bar: 33 })).not.toBe("SHORT");

    const futurePoison = {
      openTime: 72 * INTERVAL_MS,
      closeTime: 73 * INTERVAL_MS - 1,
      open: 100_000,
      high: 200_000,
      low: 1,
      close: 150_000,
      volume: 1_000,
    };
    expect(evaluateBuilderSignal(definition, {
      candles: [...candles, futurePoison],
      bar: 34,
    })).toBe("SHORT");

    const result = runConditionBuilderBacktest({
      def: definition,
      symbol: "BTCUSDT",
      candles,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
    });
    expect(result.trades.some((trade) =>
      trade.entryBar === 34 && trade.signalType === "CONDITION_BUILDER" && trade.side === "SHORT",
    )).toBe(true);
  });
});
