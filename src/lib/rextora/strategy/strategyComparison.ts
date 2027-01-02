import type { SavedBacktestResult } from "../backtest/backtestTypes";
import type { StoredStrategy } from "./strategyTypes";
import { strategyScatter } from "../charts/adapters";
import { SERIES_PALETTE } from "../charts/theme";

// A summary is not a time series. Compare only runs whose recorded inputs can
// be shown to match; missing historical provenance is not a match.
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function comparisonInputs(run: SavedBacktestResult): string | null {
  const { config: c, report: r } = run;
  // The existing runner can populate dataVersion with only dataSource. That
  // fallback does not identify the candle dataset used by the run.
  if (!run.engineVersion || !run.dataVersion || run.dataVersion === r.dataSource || !r.dataSource || !r.requestedFrom || !r.requestedTo ||
      !r.actualFirstCandleTime || !r.actualLastCandleTime || !c.costAssumptions ||
      !c.dataMode || !c.symbols?.length || !c.timeframe ||
      ![c.balance, c.feeRate, c.slippageRate, c.fundingRate, c.spreadRate, c.costGuardK]
        .every(Number.isFinite)) return null;
  return stable({
    engine: run.engineVersion, dataVersion: run.dataVersion, source: r.dataSource,
    mode: c.dataMode, symbols: [...c.symbols].sort(), timeframe: c.timeframe,
    requestedFrom: r.requestedFrom, requestedTo: r.requestedTo,
    actualFirst: r.actualFirstCandleTime, actualLast: r.actualLastCandleTime,
    candles: r.candleCount, processed: r.processedCandleCount,
    balance: c.balance, fee: c.feeRate, slippage: c.slippageRate,
    funding: c.fundingRate, applyFunding: c.applyFunding, spread: c.spreadRate,
    applySpread: c.applySpread, stress: c.costStressMultipliers, guard: c.costGuardK,
    costs: c.costAssumptions, primaryCosts: r.primaryCostAssumptions ?? null,
    slippageModel: r.slippageModelVersion ?? null, baseBalPct: c.baseBalPct ?? null,
    maxConcurrent: c.maxConcurrent ?? null,
  });
}

export function compareStoredStrategies(strategies: StoredStrategy[], saved: SavedBacktestResult[]) {
  const runs = strategies.map((strategy) => {
    // Never attach a previous revision's performance to the current strategy.
    const run = saved.filter((item) => (item.sourceType ?? "user_backtest_run") === "user_backtest_run" &&
      item.config.strategyId === strategy.id &&
      item.report?.strategyId === strategy.id &&
      (!item.status || item.status === "completed") &&
      Boolean(strategy.strategyHash) && item.report.strategyHash === strategy.strategyHash &&
      (!item.strategyHash || item.strategyHash === strategy.strategyHash))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    return { strategy, run, inputs: run ? comparisonInputs(run) : null };
  });
  const known = runs.every(({ inputs }) => inputs !== null);
  const same = known && runs.every(({ inputs }) => inputs === runs[0]?.inputs);
  const comparisonStatus = same ? "compatible" as const : known ? "incompatible" as const : "unknown" as const;
  const rows = runs.map(({ strategy: s, run }, index) => {
    const r = run?.report;
    const finite = (value: number | undefined) => typeof value === "number" && Number.isFinite(value) ? value : null;
    return {
      id: s.id, name: s.name, locked: s.locked,
      sourceStrategyId: (s as StoredStrategy & { sourceStrategyId?: string | null }).sourceStrategyId ?? null,
      netReturn: finite(r?.totalReturn), mdd: finite(r?.mdd), winRate: finite(r?.winRate),
      profitFactor: finite(r?.profitFactor), tradeCount: finite(r?.tradeCount),
      averageTrade: finite(r?.averageTrade), fee: finite(r?.feeTotal), funding: finite(r?.fundingTotal),
      slippage: finite(r?.slippageTotal), monthlyReturns: r?.monthlyReturns ?? null,
      // Historical summaries contain no equity observations. Do not turn the
      // starting and ending balances into a fictitious curve or drawdown.
      equitySeries: null, drawdownSeries: null, color: SERIES_PALETTE[index % SERIES_PALETTE.length],
      runId: run?.id ?? null, requestedFrom: r?.requestedFrom ?? null,
      requestedTo: r?.requestedTo ?? null, dataSource: r?.dataSource ?? null,
      missingLabel: r ? null : "현재 전략 버전의 저장 결과 없음",
    };
  });
  const scatter = same ? strategyScatter(rows.filter((r) => r.netReturn !== null && r.mdd !== null && r.tradeCount !== null)
    .map((r) => ({ name: r.name, totalReturn: r.netReturn!, mdd: r.mdd!, trades: r.tradeCount! }))) : [];
  return { rows, scatter, comparisonStatus };
}
