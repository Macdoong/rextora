import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { runConditionBuilderBacktest } from "../src/lib/rextora/strategy/conditionBacktest";
import { defaultDefinition } from "../src/lib/rextora/strategy/definition/validator";
import { buildBacktestReport, summarizeStressMetrics } from "../src/lib/rextora/backtest/backtestReport";
import { runConfiguredBacktest } from "../src/lib/rextora/backtest/backtestRunner";
import {
  evaluateConditionNode,
  getUnavailableBuilderContextReasons,
} from "../src/lib/rextora/strategy/conditions/evaluator";
import { evaluateBacktestEligibility } from "../src/lib/rextora/backtest/backtestEligibility";
import {
  formatCostAssumptionsDisclosure,
  normalizeCostAssumptions,
} from "../src/lib/rextora/backtest/costAssumptions";
import { generateSyntheticCandlesForRange } from "../src/lib/rextora/data/ohlcvTypes";
import * as candleLoader from "../src/lib/rextora/data/historicalCandleLoader";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { ensureTestUser } from "./helpers/authSession";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

function candle(openTime: number): OhlcvCandle {
  return {
    openTime,
    closeTime: openTime + 59_999,
    open: 100,
    high: 102,
    low: 99,
    close: 101,
    volume: 10,
  };
}

const isolatedStore = installIsolatedStrategyStore();
const from = Date.UTC(2024, 0, 1);
const interval = 900_000;
let runnerStrategyId = "";

beforeAll(async () => {
  ensureStrategyStore();
  const owner = await ensureTestUser("operator");
  const definition = defaultDefinition({
    strategyId: "condition-builder-runner-fixture",
    strategyName: "Condition-builder runner fixture",
  });
  definition.entryConditions.long.children = [
    {
      id: "bullish-candle",
      type: "candle_body_ratio",
      category: "candle",
      comparison: "between",
      value: [0, 1],
      parameters: { offset_bars: 0, direction: "bullish" },
    },
  ];
  definition.risk.maxHoldBars = 1;
  definition.risk.stopLossAtrMult = 0.1;
  runnerStrategyId = createStrategy({
    ownerUserId: owner.user.userId,
    name: "Condition-builder cost fixture",
    timeframe: "15m",
    strategyType: "condition_builder",
    definition,
  }).id;
});

afterAll(() => isolatedStore.cleanup());

describe("condition-builder Backtest metric evidence", () => {
  it("persists condition input limitations in the saved Backtest report", () => {
    const report = buildBacktestReport({
      symbol: "BTCUSDT",
      paramsHash: "condition-hash",
      strategyName: "Context-limited fixture",
      strategyId: "context-limited-fixture",
      sourceStatus: "user_created",
      timeframe: "15m",
      candleCount: 0,
      startingBalance: 10_000,
      endingBalance: 10_000,
      equityCurve: [10_000],
      trades: [],
      executionLimitations: [
        "거래대금 순위 조건에 필요한 동일 시점의 종목별 거래대금 순위 데이터가 없습니다.",
      ],
    });

    expect(report.executionLimitations).toEqual([
      "거래대금 순위 조건에 필요한 동일 시점의 종목별 거래대금 순위 데이터가 없습니다.",
    ]);
  });

  it("retains trade timestamps and realized P&L needed for calendar stress metrics", () => {
    const definition = defaultDefinition({
      strategyId: "metric-evidence-fixture",
      strategyName: "Metric evidence fixture",
    });
    definition.entryConditions.long.children = [
      {
        id: "bullish-candle",
        type: "candle_body_ratio",
        category: "candle",
        comparison: "between",
        value: [0, 1],
        parameters: { offset_bars: 0, direction: "bullish" },
      },
    ];
    definition.risk.maxHoldBars = 1;
    definition.risk.stopLossAtrMult = 0.1;
    const candles = Array.from({ length: 41 }, (_, index) => candle(index * 60_000));

    const result = runConditionBuilderBacktest({
      def: definition,
      symbol: "BTCUSDT",
      candles,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
    });

    expect(result.trades.length).toBeGreaterThan(0);
    expect(result.trades[0]).toMatchObject({
      entryTime: candles[result.trades[0]!.entryBar]!.openTime,
      exitTime: candles[result.trades[0]!.exitBar]!.openTime,
    });
    expect(result.trades[0]!.netPnlUsdt).toBeLessThan(0);
    expect(result.trades[0]!.feeCostUsdt).toBeGreaterThan(0);
    expect(result.trades[0]!.slippageCostUsdt).toBeGreaterThan(0);
    expect(result.equityCurve.at(-1)).toBeCloseTo(result.endingBalance);

    const stress = summarizeStressMetrics({
      startingBalance: 10_000,
      endingBalance: result.endingBalance,
      equityCurve: result.equityCurve,
      trades: result.trades,
    });
    expect(stress.mdd).toBeLessThan(0);
    expect(stress.negativeMonths).toBe(1);
  });

  it("applies configured flat-per-trade funding and spread costs to realized P&L", () => {
    const definition = defaultDefinition({
      strategyId: "condition-builder-cost-fixture",
      strategyName: "Condition-builder cost fixture",
    });
    definition.entryConditions.long.children = [
      {
        id: "bullish-candle",
        type: "candle_body_ratio",
        category: "candle",
        comparison: "between",
        value: [0, 1],
        parameters: { offset_bars: 0, direction: "bullish" },
      },
    ];
    definition.risk.maxHoldBars = 1;
    definition.risk.stopLossAtrMult = 0.1;
    const candles = Array.from({ length: 40 }, (_, index) => candle(index * 60_000));
    const costs = { feeRate: 0.0004, slippageRate: 0.0002 };
    const baseline = runConditionBuilderBacktest({
      def: definition,
      symbol: "BTCUSDT",
      candles,
      balance: 10_000,
      ...costs,
    });
    const costed = runConditionBuilderBacktest({
      def: definition,
      symbol: "BTCUSDT",
      candles,
      balance: 10_000,
      ...costs,
      fundingRate: 0.003,
      applyFunding: true,
      spreadRate: 0.002,
      applySpread: true,
    });

    expect(costed.trades.length).toBe(baseline.trades.length);
    expect(costed.trades[0]!.fundingPct).toBe(0.003);
    expect(costed.trades[0]!.spreadPct).toBe(0.002);
    expect(costed.trades[0]!.fundingCostUsdt).toBeCloseTo(costed.trades[0]!.marginUsdt! * 0.003);
    expect(costed.trades[0]!.spreadCostUsdt).toBeCloseTo(costed.trades[0]!.marginUsdt! * 0.002);
    expect(costed.trades[0]!.pnlPct).toBeCloseTo(baseline.trades[0]!.pnlPct - 0.005);
    expect(costed.endingBalance).toBeLessThan(baseline.endingBalance);
  });

  it("routes configured cost flags/rates into the isolated runner and stress reports", async () => {
    const candles = generateSyntheticCandlesForRange(
      from,
      from + 249 * interval,
      interval,
      100,
      0,
    ).map((item) => ({ ...item, open: 100, high: 102, low: 99, close: 101 }));
    vi.spyOn(candleLoader, "loadHistoricalCandles").mockResolvedValue({
      candles,
      intervalMs: interval,
      dataSource: "binance",
      requestedFrom: new Date(from).toISOString(),
      requestedTo: new Date(from + 249 * interval).toISOString(),
      actualFirstCandleTime: new Date(candles[0]!.openTime).toISOString(),
      actualLastCandleTime: new Date(candles[candles.length - 1]!.openTime).toISOString(),
    });

    const result = await runConfiguredBacktest({
      strategyId: runnerStrategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: from,
      toOpenTime: from + 249 * interval,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0.003,
      applyFunding: true,
      applySpread: true,
      spreadRate: 0.001,
      costStressMultipliers: [1, 2],
      costGuardK: 3,
      costAssumptions: normalizeCostAssumptions({
        feeRate: 0.0004,
        slippageRate: 0.0002,
        fundingRate: 0.003,
        applyFunding: true,
        spreadRate: 0.001,
        applySpread: true,
        costGuardK: 3,
      }),
      dataMode: "binance",
    });

    expect(result.report.validation.fundingApplied).toBe(true);
    expect(result.report.validation.spreadApplied).toBe(true);
    expect(result.report.fundingTotal).toBeGreaterThan(0);
    expect(result.report.costs.fundingCostUsdt).toBeGreaterThan(0);
    expect(result.report.costs.spreadCostUsdt).toBeGreaterThan(0);
    expect(result.report.costAssumptions?.funding.model).toBe("synthetic_flat_per_trade");
    expect(result.report.costAssumptions?.spread.model).toBe("flat_fraction_per_trade");
    expect(formatCostAssumptionsDisclosure(result.report)).toContain("과거 실측 자료 아님");
    expect(result.report.costStress?.map((row) => row.fundingEffectiveRate)).toEqual([0.003, 0.003]);
    expect(result.report.costStress?.map((row) => row.spreadRate)).toEqual([0.001, 0.002]);
    expect(result.report.costStress?.every((row) => row.mdd < 0)).toBe(true);
    expect(result.report.costStress?.every((row) => row.negativeMonths > 0)).toBe(true);
    const eligibility = evaluateBacktestEligibility({
      status: "completed",
      totalReturn: result.report.totalReturn,
      mdd: result.report.mdd,
      tradeCount: result.report.tradeCount,
      winRate: result.report.winRate,
      profitFactor: result.report.profitFactor,
      totalCostPctOfInitialCapital: result.report.totalCostPctOfInitialCapital,
      totalCostPctOfGrossProfit: result.report.totalCostPctOfGrossProfit,
      negativeMonths: result.report.negativeMonths,
      monthlyReturnCount: result.report.monthlyReturns.length,
      hasCostStress: Boolean(result.report.costStress?.length),
      slippageModelVersion: result.report.slippageModelVersion,
      costAssumptions: result.report.costAssumptions,
      primaryCostAssumptions: result.report.primaryCostAssumptions,
      costStress: result.report.costStress,
      grossPnLBeforeCosts: result.report.grossPnLBeforeCosts,
      totalEconomicFrictionUsdt: result.report.totalEconomicFrictionUsdt,
      totalDeductedCostUsdt: result.report.totalCostUsdt,
    });
    expect(result.report.slippageModelVersion).toBe("legacy_v0");
    expect(eligibility.eligible).toBe(false);
    expect(eligibility.reasons.map((reason) => reason.code)).toContain(
      "legacy_slippage_model",
    );
  });

  it("preserves unavailable-input limitations in the multi-symbol aggregate report", async () => {
    const definition = defaultDefinition({
      strategyId: "multi-symbol-context-limits",
      strategyName: "Multi-symbol context limits",
      strategyType: "condition_builder",
      timeframe: "15m",
    });
    definition.entryConditions.long.children = [
      {
        id: "rank-required",
        type: "quote_volume_rank",
        category: "filter",
        enabled: true,
        parameters: {},
        comparison: "true",
        value: 10,
        validationStatus: "ok",
      },
      {
        id: "spread-required",
        type: "spread_limit",
        category: "filter",
        enabled: true,
        parameters: {},
        comparison: "true",
        value: 0.2,
        validationStatus: "ok",
      },
    ];
    const strategy = createStrategy({
      name: "Multi-symbol context limits",
      strategyType: "condition_builder",
      timeframe: "15m",
      definition,
    });
    const candles = Array.from({ length: 250 }, (_, index) => candle(from + index * interval));
    vi.spyOn(candleLoader, "loadHistoricalCandles").mockResolvedValue({
      candles,
      intervalMs: interval,
      dataSource: "binance",
      requestedFrom: new Date(from).toISOString(),
      requestedTo: new Date(from + 249 * interval).toISOString(),
      actualFirstCandleTime: new Date(candles[0]!.openTime).toISOString(),
      actualLastCandleTime: new Date(candles[candles.length - 1]!.openTime).toISOString(),
    });

    const result = await runConfiguredBacktest({
      strategyId: strategy.id,
      symbols: ["BTCUSDT", "ETHUSDT"],
      timeframe: "15m",
      fromOpenTime: from,
      toOpenTime: from + 249 * interval,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      applySpread: true,
      spreadRate: 0.25,
      costStressMultipliers: [1],
      costGuardK: 3,
      dataMode: "binance",
    });

    expect(result.symbolResults).toHaveLength(2);
    expect(result.report.executionLimitations).toContain(
      "거래대금 순위 조건에 필요한 동일 시점의 종목별 거래대금 순위 데이터가 없습니다.",
    );
    expect(result.combinedReport?.executionLimitations).toContain(
      "거래대금 순위 조건에 필요한 동일 시점의 종목별 거래대금 순위 데이터가 없습니다.",
    );
    expect(result.combinedReport?.executionLimitations).toContain(
      "스프레드 조건에 필요한 해당 시점의 매수·매도 호가 데이터가 없습니다.",
    );
  });

  it("reports unavailable data for legacy conditions whose enabled field is omitted", () => {
    const definition = defaultDefinition({
      strategyId: "legacy-missing-enabled-rank",
      strategyName: "Legacy missing enabled rank",
      strategyType: "condition_builder",
      timeframe: "15m",
    });
    const legacyRankCondition = {
      id: "legacy-rank-required",
      type: "quote_volume_rank",
      category: "filter",
      parameters: {},
      comparison: "less_than",
      value: 10,
      validationStatus: "ok",
    } as unknown as (typeof definition.entryConditions.long.children)[number];
    definition.entryConditions.long.children = [legacyRankCondition];

    const context = {
      candles: [candle(from)],
      bar: 0,
      baseTimeframe: "15m",
      timeframe: "15m",
    };

    expect(evaluateConditionNode(legacyRankCondition, context)).toBe(false);
    expect(getUnavailableBuilderContextReasons(definition, context)).toContain(
      "거래대금 순위 조건에 필요한 동일 시점의 종목별 거래대금 순위 데이터가 없습니다.",
    );
  });
});
