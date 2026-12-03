import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { runConditionBuilderBacktest } from "../src/lib/rextora/strategy/conditionBacktest";
import { defaultDefinition } from "../src/lib/rextora/strategy/definition/validator";
import { CONTEXT_FALLBACK_PARAMS } from "../src/lib/rextora/strategy/safeV44Params";
import { calculateSafeV44Risk } from "../src/lib/rextora/risk/safeV44RiskEngine";
import { calculateConditionBuilderRisk } from "../src/lib/rextora/strategy/conditionBuilderRisk";
import { resolveConditionBuilderCandleExit } from "../src/lib/rextora/strategy/conditionBuilderExit";
import { buildUnifiedTradeResult } from "../src/lib/rextora/metrics/tradeResult";

const INTERVAL_MS = 15 * 60_000;

function bullishCandle(index: number): OhlcvCandle {
  return {
    openTime: index * INTERVAL_MS,
    closeTime: (index + 1) * INTERVAL_MS - 1,
    open: 100,
    high: 102,
    low: 99,
    close: 101,
    volume: 1_000,
  };
}

function buildDefinition() {
  const def = defaultDefinition({
    strategyId: "condition-builder-paper-risk-parity-fixture",
    strategyName: "Condition-builder Paper risk parity fixture",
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
  def.risk.stopLossAtrMult = 0.1;
  def.risk.takeProfitAtrMult = 1.5;
  def.risk.maxHoldBars = 1;
  def.risk.useTrailing = false;
  def.positionSizing.baseBalancePct = 0.25;
  def.positionSizing.sizeMin = 1;
  def.positionSizing.sizeMax = 1;
  def.positionSizing.useVolTarget = false;
  return def;
}

describe("condition-builder Paper risk parity diagnosis", () => {
  it("reproduces why the legacy Paper close ledger cannot settle a Backtest handoff", () => {
    const def = buildDefinition();
    const backtest = runConditionBuilderBacktest({
      def,
      symbol: "BTCUSDT",
      candles: Array.from({ length: 34 }, (_, index) => bullishCandle(index)),
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
    });
    const trade = backtest.trades[0];
    expect(trade).toBeDefined();
    if (!trade) throw new Error("expected isolated Backtest trade");

    const paper = buildUnifiedTradeResult({
      id: "isolated-paper-close",
      symbol: trade.symbol,
      side: trade.side,
      strategyId: def.strategyId,
      entryPrice: trade.entryPrice,
      exitPrice: trade.exitPrice,
      quantity: Number(((trade.marginUsdt ?? 0) / trade.entryPrice).toFixed(8)),
      leverage: 1,
      exitReason: trade.exitReason,
      mode: "PAPER",
    });

    expect(trade.feePct).toBe(0.0008);
    expect(trade.slippagePct).toBe(0.0004);
    expect(trade.fundingPct).toBe(0);
    expect(trade.spreadPct).toBe(0);
    expect(paper.spread).toBeGreaterThan(0);
    expect(paper.netPnl).not.toBeCloseTo(trade.netPnlUsdt ?? 0, 6);
    expect(backtest.endingBalance).toBeCloseTo(
      10_000 + backtest.trades.reduce((sum, item) => sum + (item.netPnlUsdt ?? 0), 0),
      6,
    );
  });

  it("shares canonical Backtest risk and distinguishes it from the SAFE projection", () => {
    const def = buildDefinition();
    const candles = Array.from({ length: 34 }, (_, index) => bullishCandle(index));
    const backtest = runConditionBuilderBacktest({
      def,
      symbol: "BTCUSDT",
      candles,
      balance: 10_000,
      feeRate: 0,
      slippageRate: 0,
    });
    const trade = backtest.trades[0];
    expect(trade).toBeDefined();
    if (!trade) throw new Error("expected isolated Backtest trade");

    const paperRiskProjection = calculateConditionBuilderRisk({
      def,
      entryPrice: trade.entryPrice,
      atr: 3,
      side: "LONG",
      balance: 10_000,
    });
    const safeRiskProjection = calculateSafeV44Risk({
      entryPrice: trade.entryPrice,
      atr: 3,
      atrPct: 3 / trade.entryPrice,
      side: "LONG",
      signalType: "trend_long",
      balance: 10_000,
      params: CONTEXT_FALLBACK_PARAMS,
    });

    expect(trade.stopLoss).toBeCloseTo(trade.entryPrice - 3 * def.risk.stopLossAtrMult);
    expect(trade.takeProfit).toBeCloseTo(trade.entryPrice + 3 * def.risk.takeProfitAtrMult);
    expect(trade.marginUsdt).toBeCloseTo(10_000 * def.positionSizing.baseBalancePct);
    expect(paperRiskProjection.stopLossPrice).toBeCloseTo(trade.stopLoss);
    expect(paperRiskProjection.takeProfitPrice).toBeCloseTo(trade.takeProfit);
    expect(paperRiskProjection.marginAmount).toBeCloseTo(trade.marginUsdt ?? 0);
    expect(paperRiskProjection.maxHoldBars).toBe(def.risk.maxHoldBars);
    expect(paperRiskProjection.leverage).toBe(1);
    expect(paperRiskProjection.quantity).toBeCloseTo(
      (trade.marginUsdt ?? 0) / trade.entryPrice,
    );
    expect(def.risk.useTrailing).toBe(false);
    expect(paperRiskProjection.useTrailing).toBe(false);
    expect(safeRiskProjection.stopLossPrice).not.toBeCloseTo(trade.stopLoss);
    expect(safeRiskProjection.takeProfitPrice).not.toBeCloseTo(trade.takeProfit);
    expect(safeRiskProjection.marginAmount).not.toBeCloseTo(trade.marginUsdt ?? 0);
  });

  it("uses conservative same-candle stop priority and does not trail from a future extreme", () => {
    const def = buildDefinition();
    def.risk.maxHoldBars = 8;
    def.risk.useTrailing = true;
    const state = {
      side: "LONG" as const,
      initialStopLoss: 95,
      stopLoss: 95,
      takeProfit: 110,
      trailingDistance: 5,
      bestFavorablePrice: 100,
    };
    const bothTouched = {
      ...bullishCandle(2),
      high: 112,
      low: 94,
      close: 101,
    };
    const conservative = resolveConditionBuilderCandleExit({
      def,
      position: state,
      candlesThroughBar: [bullishCandle(1), bothTouched],
      barIndex: 1,
      holdBars: 1,
    });
    expect(conservative).toMatchObject({
      exitPrice: 95,
      exitReason: "stop_loss",
    });

    const favorableBar = {
      ...bullishCandle(3),
      high: 120,
      low: 101,
      close: 115,
    };
    const noLookahead = resolveConditionBuilderCandleExit({
      def,
      position: { ...state, takeProfit: 200 },
      candlesThroughBar: [bullishCandle(1), favorableBar],
      barIndex: 1,
      holdBars: 1,
    });
    expect(noLookahead.exitPrice).toBeNull();
    expect(noLookahead.stopLoss).toBe(95);
    expect(noLookahead.bestFavorablePrice).toBe(120);

    const nextBar = {
      ...bullishCandle(4),
      high: 121,
      low: 114,
      close: 116,
    };
    const trailed = resolveConditionBuilderCandleExit({
      def,
      position: {
        ...state,
        takeProfit: 200,
        bestFavorablePrice: noLookahead.bestFavorablePrice,
      },
      candlesThroughBar: [bullishCandle(1), favorableBar, nextBar],
      barIndex: 2,
      holdBars: 2,
    });
    expect(trailed).toMatchObject({
      stopLoss: 115,
      exitPrice: 115,
      exitReason: "trailing_stop",
    });
  });

  it("uses canonical time exit and exit-condition evaluation on the closed candle only", () => {
    const def = buildDefinition();
    def.risk.maxHoldBars = 8;
    def.risk.timeExitBars = 2;
    const state = {
      side: "LONG" as const,
      initialStopLoss: 90,
      stopLoss: 90,
      takeProfit: 120,
      trailingDistance: 0,
      bestFavorablePrice: 100,
    };
    const timeExit = resolveConditionBuilderCandleExit({
      def,
      position: state,
      candlesThroughBar: [bullishCandle(1), bullishCandle(2), bullishCandle(3)],
      barIndex: 2,
      holdBars: 2,
    });
    expect(timeExit).toMatchObject({
      exitPrice: 101,
      exitReason: "max_hold",
    });

    def.risk.timeExitBars = undefined;
    def.exitConditions.long.children = [
      {
        id: "bearish-close-exit",
        type: "candle_body_ratio",
        category: "visual_pattern",
        comparison: "between",
        value: [0, 1],
        parameters: { offset_bars: 0, direction: "bearish" },
      },
    ];
    const bearish = {
      ...bullishCandle(4),
      open: 102,
      high: 103,
      low: 99,
      close: 100,
    };
    const conditionExit = resolveConditionBuilderCandleExit({
      def,
      position: state,
      candlesThroughBar: [bullishCandle(1), bullishCandle(2), bearish],
      barIndex: 2,
      holdBars: 1,
    });
    expect(conditionExit).toMatchObject({
      exitPrice: 100,
      exitReason: "end",
    });
  });
});
