import { describe, expect, it } from "vitest";
import type { SavedBacktestResult } from "../src/lib/rextora/backtest/backtestTypes";
import { backtestResultHash } from "../src/lib/rextora/backtest/backtestStore";
import { COST_ASSUMPTIONS_VERSION, normalizeCostAssumptions, resolvePrimaryCostAssumptions } from "../src/lib/rextora/backtest/costAssumptions";
import { defaultDefinition } from "../src/lib/rextora/strategy/definition/validator";
import { runConditionBuilderBacktest } from "../src/lib/rextora/strategy/conditionBacktest";
import {
  createConditionBuilderPaperCostSnapshot,
  settleConditionBuilderPaperTrade,
} from "../src/lib/rextora/paper/conditionBuilderPaperCostModel";

const OWNER = "paper-parity-owner";
const STRATEGY_ID = "condition-builder-paper-parity";
const STRATEGY_HASH = "a".repeat(64);

function completedBacktest(overrides: {
  applyFunding?: boolean;
  fundingRate?: number;
  applySpread?: boolean;
  spreadRate?: number;
  multiplier?: number;
} = {}): SavedBacktestResult {
  const multiplier = overrides.multiplier ?? 1;
  const feeRate = 0.0004;
  const slippageRate = 0.0002;
  const fundingRate = overrides.fundingRate ?? 0.0001;
  const spreadRate = overrides.spreadRate ?? 0.0001;
  const applyFunding = overrides.applyFunding ?? false;
  const applySpread = overrides.applySpread ?? false;
  const assumptions = normalizeCostAssumptions({
    feeRate,
    slippageRate,
    fundingRate,
    applyFunding,
    spreadRate,
    applySpread,
  });
  const primary = resolvePrimaryCostAssumptions(assumptions, multiplier);
  const run: SavedBacktestResult = {
    id: "bt_condition_builder_parity",
    createdAt: "2026-10-20T00:00:00.000Z",
    backtestRunId: "bt_condition_builder_parity",
    ownerUserId: OWNER,
    strategyId: STRATEGY_ID,
    strategyHash: STRATEGY_HASH,
    sourceType: "user_backtest_run",
    status: "completed",
    resultHash: "0123456789abcdef",
    config: {
      strategyId: STRATEGY_ID,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      balance: 10_000,
      feeRate,
      slippageRate,
      fundingRate,
      applyFunding,
      applySpread,
      spreadRate,
      costStressMultipliers: [multiplier, 1.5, 2],
      costGuardK: 3,
      costAssumptions: assumptions,
      dataMode: "binance",
    },
    report: {
      strategyName: "Condition builder fixture",
      strategyHash: STRATEGY_HASH,
      strategyId: STRATEGY_ID,
      sourceStatus: "user_created",
      symbol: "BTCUSDT",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromDate: "2026-01-01",
      toDate: "2026-02-01",
      requestedFrom: null,
      requestedTo: null,
      actualFirstCandleTime: null,
      actualLastCandleTime: null,
      candleCount: 100,
      processedCandleCount: 100,
      dataSource: "binance",
      totalReturn: 0.01,
      mdd: -0.02,
      tradeCount: 1,
      winRate: 1,
      averageTrade: 0.01,
      profitFactor: 2,
      maxConsecutiveLosses: 0,
      feeImpact: 0,
      feeTotal: 0,
      slippageTotal: 0,
      fundingTotal: 0,
      spreadTotal: 0,
      costs: { fees: 0, slippage: 0, funding: 0, spread: 0, total: 0 },
      monthlyReturns: [],
      negativeMonths: 0,
      startingBalance: 10_000,
      endingBalance: 10_100,
      costAssumptions: assumptions,
      primaryCostAssumptions: primary,
      validation: {
        paramsHashVerified: true,
        feesApplied: true,
        slippageApplied: true,
        fundingApplied: applyFunding,
        spreadApplied: applySpread,
        noRealOrders: true,
      },
    },
    trades: [],
  };
  run.resultHash = backtestResultHash(run);
  return run;
}

describe("condition-builder Paper cost snapshot", () => {
  it("derives immutable primary costs only from the owner-linked completed Backtest", () => {
    const run = completedBacktest({
      applyFunding: true,
      fundingRate: 0.0003,
      applySpread: true,
      spreadRate: 0.0002,
      multiplier: 1.5,
    });
    const snapshot = createConditionBuilderPaperCostSnapshot({
      run,
      expectedOwnerUserId: OWNER,
      expectedStrategyId: STRATEGY_ID,
      expectedStrategyHash: STRATEGY_HASH,
    });

    expect(snapshot).toMatchObject({
      version: "condition_builder_paper_cost_v1",
      sourceBacktestRunId: run.id,
      sourceBacktestResultHash: run.resultHash,
      strategyId: STRATEGY_ID,
      strategyHash: STRATEGY_HASH,
      ownerUserId: OWNER,
      fundingRate: 0.0003,
      applyFunding: true,
      applySpread: true,
      multiplier: 1.5,
      settlementModel: "condition_builder_flat_cost_v1",
    });
    expect(snapshot?.feeRate).toBeCloseTo(0.0006, 12);
    expect(snapshot?.slippageRate).toBeCloseTo(0.0003, 12);
    expect(snapshot?.spreadRate).toBeCloseTo(0.0003, 12);
  });

  it("does not infer defaults or accept foreign, incomplete, or internally inconsistent evidence", () => {
    const run = completedBacktest();
    expect(createConditionBuilderPaperCostSnapshot({
      run: { ...run, ownerUserId: "another-owner" },
      expectedOwnerUserId: OWNER,
      expectedStrategyId: STRATEGY_ID,
      expectedStrategyHash: STRATEGY_HASH,
    })).toBeNull();
    expect(createConditionBuilderPaperCostSnapshot({
      run: { ...run, report: { ...run.report, costAssumptions: undefined } },
      expectedOwnerUserId: OWNER,
      expectedStrategyId: STRATEGY_ID,
      expectedStrategyHash: STRATEGY_HASH,
    })).toBeNull();
    expect(createConditionBuilderPaperCostSnapshot({
      run: { ...run, config: { ...run.config, feeRate: 0.0009 } },
      expectedOwnerUserId: OWNER,
      expectedStrategyId: STRATEGY_ID,
      expectedStrategyHash: STRATEGY_HASH,
    })).toBeNull();
    expect(createConditionBuilderPaperCostSnapshot({
      run: { ...run, report: { ...run.report, totalReturn: 0.5 } },
      expectedOwnerUserId: OWNER,
      expectedStrategyId: STRATEGY_ID,
      expectedStrategyHash: STRATEGY_HASH,
    })).toBeNull();
    expect(createConditionBuilderPaperCostSnapshot({
      run,
      expectedOwnerUserId: "another-owner",
      expectedStrategyId: STRATEGY_ID,
      expectedStrategyHash: STRATEGY_HASH,
    })).toBeNull();
    expect(COST_ASSUMPTIONS_VERSION).toBe("cost_assumptions_v1");
  });

  it("matches the canonical Backtest settlement for default and enabled cost components", () => {
    const def = defaultDefinition({ strategyId: STRATEGY_ID, strategyName: "parity" });
    def.positionSizing.baseBalancePct = 0.25;
    def.risk.maxHoldBars = 1;
    def.risk.stopLossAtrMult = 0.1;
    def.risk.takeProfitAtrMult = 1.5;
    def.entryConditions.long.children = [{
      id: "long-candle",
      type: "candle_body_ratio",
      category: "visual_pattern",
      comparison: "between",
      value: [0, 1],
      parameters: { offset_bars: 0, direction: "bullish" },
    }];
    const candles = Array.from({ length: 34 }, (_, index) => ({
      openTime: index * 15 * 60_000,
      closeTime: (index + 1) * 15 * 60_000 - 1,
      open: 100,
      high: 102,
      low: 99,
      close: 101,
      volume: 1_000,
    }));

    for (const options of [
      {},
      { applyFunding: true, fundingRate: 0.0003, applySpread: true, spreadRate: 0.0002 },
    ]) {
      const run = completedBacktest(options);
      const snapshot = createConditionBuilderPaperCostSnapshot({
        run,
        expectedOwnerUserId: OWNER,
        expectedStrategyId: STRATEGY_ID,
        expectedStrategyHash: STRATEGY_HASH,
      });
      expect(snapshot).not.toBeNull();
      if (!snapshot) throw new Error("valid cost evidence should yield a snapshot");
      const result = runConditionBuilderBacktest({
        def,
        symbol: "BTCUSDT",
        candles,
        balance: 10_000,
        feeRate: snapshot.feeRate,
        slippageRate: snapshot.slippageRate,
        fundingRate: snapshot.fundingRate,
        applyFunding: snapshot.applyFunding,
        spreadRate: snapshot.spreadRate,
        applySpread: snapshot.applySpread,
      });
      const trade = result.trades[0];
      expect(trade).toBeDefined();
      if (!trade) throw new Error("fixture should produce a Backtest trade");
      const paperTrade = settleConditionBuilderPaperTrade({
        position: {
          id: "paper-position-parity",
          symbol: trade.symbol,
          side: trade.side === "LONG" ? "Long" : "Short",
          entryPrice: trade.entryPrice,
          currentPrice: trade.entryPrice,
          quantity: Number(((trade.marginUsdt ?? 0) / trade.entryPrice).toFixed(8)),
          leverage: 1,
          unrealizedPnl: 0,
          margin: trade.marginUsdt ?? 0,
          stopLoss: trade.stopLoss,
          takeProfit: trade.takeProfit,
          mode: "PAPER",
          serviceState: "paper",
          paperSessionId: "paper-session-parity",
          paperStrategyId: STRATEGY_ID,
          paperStrategyExecutionKind: "condition_builder",
          conditionBuilderCostSnapshot: snapshot,
          openedAt: "2026-10-20T00:00:00.000Z",
        },
        exitPrice: trade.exitPrice,
        exitReason: trade.exitReason,
        snapshot,
        timestamp: "2026-10-20T00:15:00.000Z",
      });

      expect(paperTrade.grossPnl).toBeCloseTo(trade.grossPnlUsdt ?? 0, 8);
      expect(paperTrade.netPnl).toBeCloseTo(trade.netPnlUsdt ?? 0, 8);
      expect(paperTrade.fee).toBeCloseTo(trade.feeCostUsdt ?? 0, 8);
      expect(paperTrade.slippage).toBeCloseTo(trade.slippageCostUsdt ?? 0, 8);
      expect(paperTrade.funding).toBeCloseTo(trade.fundingCostUsdt ?? 0, 8);
      expect(paperTrade.spread).toBeCloseTo(trade.spreadCostUsdt ?? 0, 8);
    }
  });
});
