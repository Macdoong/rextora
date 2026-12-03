import { canReadStoredStrategy } from "../auth/searchResourceAccess";
import type { ResourceActor } from "../auth/searchResourceAccess";
import { getSavedBacktest } from "../backtest/backtestStore";
import type { SavedBacktestResult } from "../backtest/backtestTypes";
import { storedToDefinition } from "../strategy/definition/bridge";
import { getStrategyById } from "../strategy/strategyStore";
import { computeStrategyHash } from "../strategy/strategyHash";
import { OPERATOR_SUPPORTED_TIMEFRAMES } from "./operatorProfiles";

export type BacktestResearchBasisSnapshot = {
  version: 1;
  source: "backtest";
  suggestedResearchBasisId: "backtest_supplement";
  backtestRunId: string;
  strategyId: string;
  strategyHash: string;
  strategyName: string;
  symbol: string;
  timeframe: string;
  period: {
    from: string | null;
    to: string | null;
    actualFirstCandleTime: string | null;
    actualLastCandleTime: string | null;
  };
  capturedAt: string;
  completedAt: string;
  engineVersion: string;
  dataEvidence: {
    source: "binance";
    dataVersion: string | null;
    candleCount: number;
    processedCandleCount: number;
  };
  metrics: {
    totalReturn: number;
    mdd: number;
    tradeCount: number;
    winRate: number;
    profitFactor: number;
    endingBalance: number;
    totalCostUsdt: number | null;
  };
};

export class BacktestResearchBasisError extends Error {
  constructor(
    message: string,
    readonly code: "NOT_FOUND" | "STRATEGY_CHANGED" | "INVALID_EVIDENCE" | "MARKET_CONTEXT_MISMATCH",
    readonly httpStatus: number,
  ) {
    super(message);
    this.name = "BacktestResearchBasisError";
  }
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function notFound(): BacktestResearchBasisError {
  return new BacktestResearchBasisError("완료된 백테스트를 찾을 수 없습니다.", "NOT_FOUND", 404);
}

function assertRunIdentity(runId: string, actor: ResourceActor, saved: SavedBacktestResult) {
  if (
    saved.id !== runId ||
    saved.ownerUserId !== actor.userId ||
    saved.status !== "completed" ||
    (saved.backtestRunId != null && saved.backtestRunId !== saved.id)
  ) throw notFound();
}

/** Load a single completed, owner-bound, real-market Backtest result. */
export function loadBacktestResearchBasis(
  backtestRunId: string,
  actor: ResourceActor,
): { snapshot: BacktestResearchBasisSnapshot; run: SavedBacktestResult } {
  const runId = backtestRunId.trim();
  if (!/^bt_[a-z0-9_]{6,80}$/i.test(runId) || !actor.userId) throw notFound();
  let saved: SavedBacktestResult | null;
  try {
    saved = getSavedBacktest(runId);
  } catch {
    throw notFound();
  }
  if (!saved) throw notFound();
  assertRunIdentity(runId, actor, saved);

  const strategyId = saved.strategyId ?? saved.report?.strategyId;
  const strategy = strategyId ? getStrategyById(strategyId) : null;
  if (!strategy || !canReadStoredStrategy(actor, strategy)) throw notFound();
  if (strategy.id !== saved.report.strategyId || saved.report.strategyId !== strategyId) throw notFound();
  const currentHash = computeStrategyHash(storedToDefinition(strategy));
  const runHash = saved.strategyHash ?? saved.report.strategyHash;
  if (!runHash || runHash !== currentHash || saved.report.strategyHash !== currentHash) {
    throw new BacktestResearchBasisError(
      "백테스트 이후 전략 정의가 변경되었습니다. 이 결과는 후속 탐색 근거로 사용할 수 없습니다.",
      "STRATEGY_CHANGED",
      409,
    );
  }

  const report = saved.report;
  if (report?.dataSource !== "binance") {
    throw new BacktestResearchBasisError(
      "실제 시장 데이터 출처가 확인되지 않은 결과는 후속 탐색 근거로 사용할 수 없습니다.",
      "INVALID_EVIDENCE",
      409,
    );
  }
  const symbol = typeof report.symbol === "string" ? report.symbol.trim().toUpperCase() : "";
  const configSymbol = saved.config?.symbols?.length === 1
    ? saved.config.symbols[0]?.trim().toUpperCase()
    : "";
  const timeframe = typeof report.timeframe === "string" ? report.timeframe.trim() : "";
  const numericMetrics = [
    report.totalReturn, report.mdd, report.tradeCount, report.winRate,
    report.profitFactor, report.endingBalance, report.candleCount,
    report.processedCandleCount,
  ];
  if (
    !/^[A-Z0-9]{3,20}$/.test(symbol) || symbol !== configSymbol ||
    saved.config.timeframe !== timeframe ||
    !(OPERATOR_SUPPORTED_TIMEFRAMES as readonly string[]).includes(timeframe) ||
    numericMetrics.some((value) => !finite(value)) ||
    report.candleCount <= 0 || report.processedCandleCount <= 0 ||
    report.processedCandleCount > report.candleCount ||
    report.tradeCount < 0
  ) {
    throw new BacktestResearchBasisError(
      "백테스트의 시장 정보 또는 지표 근거가 불완전합니다.",
      "INVALID_EVIDENCE",
      409,
    );
  }
  const periodFrom = report.fromDate ?? null;
  const periodTo = report.toDate ?? null;
  const completedAt = saved.completedAt;
  if (!completedAt || !Number.isFinite(Date.parse(completedAt))) {
    throw new BacktestResearchBasisError("백테스트 완료 시각을 확인할 수 없습니다.", "INVALID_EVIDENCE", 409);
  }
  const totalCostUsdt = finite(report.costs?.totalCostUsdt)
    ? report.costs.totalCostUsdt
    : null;
  const snapshot: BacktestResearchBasisSnapshot = {
    version: 1,
    source: "backtest",
    suggestedResearchBasisId: "backtest_supplement",
    backtestRunId: saved.id,
    strategyId,
    strategyHash: currentHash,
    strategyName: report.strategyName,
    symbol,
    timeframe,
    period: {
      from: periodFrom,
      to: periodTo,
      actualFirstCandleTime: report.actualFirstCandleTime ?? null,
      actualLastCandleTime: report.actualLastCandleTime ?? null,
    },
    capturedAt: new Date().toISOString(),
    completedAt,
    engineVersion: saved.engineVersion ?? "unknown",
    dataEvidence: {
      source: "binance",
      dataVersion: saved.dataVersion ?? report.dataSource,
      candleCount: report.candleCount,
      processedCandleCount: report.processedCandleCount,
    },
    metrics: {
      totalReturn: report.totalReturn,
      mdd: report.mdd,
      tradeCount: report.tradeCount,
      winRate: report.winRate,
      profitFactor: report.profitFactor,
      endingBalance: report.endingBalance,
      totalCostUsdt,
    },
  };
  return { snapshot, run: saved };
}

/** Re-resolve only the opaque run ID at each Search creation boundary. */
export function resolveBacktestResearchBasisForCreate(
  body: unknown,
  actor: ResourceActor,
): BacktestResearchBasisSnapshot | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const raw = record.researchBasis;
  if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
    (raw as Record<string, unknown>).source !== "backtest") return null;
  if (!record.operatorPlan || typeof record.operatorPlan !== "object" || Array.isArray(record.operatorPlan)) {
    throw new BacktestResearchBasisError("후속 탐색 근거를 저장할 작업 계획이 필요합니다.", "MARKET_CONTEXT_MISMATCH", 400);
  }
  const basis = raw as Record<string, unknown>;
  const runId = typeof basis.backtestRunId === "string" ? basis.backtestRunId.trim() : "";
  if (!runId) throw notFound();
  const { snapshot } = loadBacktestResearchBasis(runId, actor);
  const symbols = Array.isArray(record.symbols)
    ? record.symbols.filter((value): value is string => typeof value === "string")
    : [];
  if (
    symbols.length !== 1 || symbols[0]?.trim().toUpperCase() !== snapshot.symbol ||
    record.timeframe !== snapshot.timeframe ||
    (basis.strategyId !== undefined && basis.strategyId !== snapshot.strategyId)
  ) {
    throw new BacktestResearchBasisError(
      "후속 탐색의 전략·심볼·타임프레임은 선택한 백테스트 결과와 일치해야 합니다.",
      "MARKET_CONTEXT_MISMATCH",
      400,
    );
  }
  return snapshot;
}
