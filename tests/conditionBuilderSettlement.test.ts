import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { runConditionBuilderBacktest } from "../src/lib/rextora/strategy/conditionBacktest";
import { defaultDefinition } from "../src/lib/rextora/strategy/definition/validator";
import { settleConditionBuilderTrade } from "../src/lib/rextora/strategy/conditionBuilderSettlement";

describe("condition-builder Backtest settlement", () => {
  it("uses round-trip fee/slippage and per-trade funding/spread for a long", () => {
    const settlement = settleConditionBuilderTrade({
      side: "LONG",
      entryPrice: 100,
      exitPrice: 105,
      allocatedBalance: 2_500,
      feeRate: 0.001,
      slippageRate: 0.0005,
      fundingRate: 0.0002,
      applyFunding: true,
      spreadRate: 0.0003,
      applySpread: true,
    });

    expect(settlement.grossReturnFraction).toBeCloseTo(0.05, 12);
    expect(settlement.feeFraction).toBeCloseTo(0.002, 12);
    expect(settlement.slippageFraction).toBeCloseTo(0.001, 12);
    expect(settlement.fundingFraction).toBeCloseTo(0.0002, 12);
    expect(settlement.spreadFraction).toBeCloseTo(0.0003, 12);
    expect(settlement.netReturnFraction).toBeCloseTo(0.0465, 12);
    expect(settlement.grossPnlUsdt).toBeCloseTo(125, 10);
    expect(settlement.netPnlUsdt).toBeCloseTo(116.25, 10);
    expect(settlement.feeCostUsdt).toBeCloseTo(5, 10);
    expect(settlement.slippageCostUsdt).toBeCloseTo(2.5, 10);
    expect(settlement.fundingCostUsdt).toBeCloseTo(0.5, 10);
    expect(settlement.spreadCostUsdt).toBeCloseTo(0.75, 10);
  });

  it("applies the same return and cost convention to a short", () => {
    const settlement = settleConditionBuilderTrade({
      side: "SHORT",
      entryPrice: 100,
      exitPrice: 95,
      allocatedBalance: 1_000,
      feeRate: 0.001,
      slippageRate: 0.0005,
    });

    expect(settlement.grossReturnFraction).toBeCloseTo(0.05, 12);
    expect(settlement.netReturnFraction).toBeCloseTo(0.047, 12);
    expect(settlement.grossPnlUsdt).toBeCloseTo(50, 10);
    expect(settlement.netPnlUsdt).toBeCloseTo(47, 10);
    expect(settlement.fundingFraction).toBe(0);
    expect(settlement.spreadFraction).toBe(0);
  });

  it("uses the existing flat defaults only when an enabled optional cost lacks a rate", () => {
    const settlement = settleConditionBuilderTrade({
      side: "LONG",
      entryPrice: 100,
      exitPrice: 100,
      allocatedBalance: 1_000,
      feeRate: 0,
      slippageRate: 0,
      applyFunding: true,
      applySpread: true,
    });

    expect(settlement.fundingFraction).toBe(0.0001);
    expect(settlement.spreadFraction).toBe(0.0001);
    expect(settlement.netReturnFraction).toBe(-0.0002);
    expect(settlement.netPnlUsdt).toBeCloseTo(-0.2, 10);
  });

  it("applies configured slippage when a position is force-closed at end of series", () => {
    const def = defaultDefinition({
      strategyId: "condition-builder-end-settlement-fixture",
      strategyName: "Condition-builder end settlement fixture",
    });
    def.entryConditions.long.children = [{
      id: "last-candle-bullish",
      type: "candle_body_ratio",
      category: "visual_pattern",
      enabled: true,
      parameters: { offset_bars: 0, direction: "bullish" },
      comparison: "between",
      value: [0, 1],
      validationStatus: "ok",
    }];

    const candles: OhlcvCandle[] = Array.from({ length: 34 }, (_, index) => ({
      openTime: index * 900_000,
      closeTime: (index + 1) * 900_000 - 1,
      open: 100,
      high: 101,
      low: 99,
      close: index === 33 ? 100.8 : 99.2,
      volume: 1_000,
    }));
    const slippageRate = 0.0005;
    const result = runConditionBuilderBacktest({
      def,
      symbol: "BTCUSDT",
      candles,
      balance: 1_000,
      feeRate: 0.001,
      slippageRate,
    });

    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({
      exitReason: "end",
      exitBar: candles.length - 1,
    });
    expect(result.trades[0]!.slippagePct).toBeCloseTo(slippageRate * 2, 12);
    expect(result.trades[0]!.slippageCostUsdt).toBeCloseTo(
      result.trades[0]!.marginUsdt! * slippageRate * 2,
      12,
    );
    expect(result.trades[0]!.slippageCostUsdt).toBeGreaterThan(0);
    expect(result.endingBalance).toBeCloseTo(
      1_000 + result.trades[0]!.netPnlUsdt!,
      12,
    );
  });

  it("keeps each Backtest equity step equal to its persisted monetary net PnL", () => {
    const def = defaultDefinition({
      strategyId: "condition-builder-settlement-equity-fixture",
      strategyName: "Condition-builder settlement equity fixture",
    });
    def.entryConditions.long.children = [
      {
        id: "bullish-candle",
        type: "candle_body_ratio",
        category: "visual_pattern",
        comparison: "between",
        value: [0, 1],
        parameters: { offset_bars: 0, direction: "bullish" },
      },
    ];
    def.risk.maxHoldBars = 1;
    def.positionSizing.baseBalancePct = 0.33333331;

    const candles: OhlcvCandle[] = Array.from({ length: 34 }, (_, index) => ({
      openTime: index * 900_000,
      closeTime: (index + 1) * 900_000 - 1,
      open: 100,
      high: 102,
      low: 99,
      close: 101,
      volume: 1_000,
    }));
    const startingBalance = 1_000.123456;
    const result = runConditionBuilderBacktest({
      def,
      symbol: "BTCUSDT",
      candles,
      balance: startingBalance,
      feeRate: 0.001,
      slippageRate: 0.0005,
    });

    expect(result.trades.length).toBeGreaterThan(1);
    expect(result.equityCurve).toHaveLength(result.trades.length + 1);
    result.trades.forEach((trade, index) => {
      expect(trade.netPnlUsdt).toBeDefined();
      expect(result.equityCurve[index + 1]).toBe(
        result.equityCurve[index] + (trade.netPnlUsdt ?? 0),
      );
    });
    expect(result.endingBalance).toBe(result.equityCurve.at(-1));
    expect(result.endingBalance).toBeCloseTo(
      startingBalance +
        result.trades.reduce((total, trade) => total + (trade.netPnlUsdt ?? 0), 0),
      12,
    );
  });
});
