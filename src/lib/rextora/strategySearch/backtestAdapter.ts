/**
 * Production backtest adapter for strategy search (Phase 3).
 * SafeV44 → runSafeV44Backtest; Order Block → runEventSequenceBacktest.
 */

import { buildBacktestReport } from "../backtest/backtestReport";
import {
  runSafeV44Backtest,
  runSafeV44BacktestCooperative,
} from "../backtest/backtestEngine";
import type { BacktestReport } from "../backtest/backtestTypes";
import { loadHistoricalCandles } from "../data/historicalCandleLoader";
import {
  calculateHistoricalDataCoverage,
  pickPrimaryCoverageReason,
} from "../data/historicalDataCoverage";
import type { OhlcvCandle } from "../data/ohlcvTypes";
import {
  runEventSequenceBacktest,
  runEventSequenceBacktestCooperative,
} from "../strategy/eventSequenceBacktest";
import {
  EVENT_SEQUENCE_COST_MODEL_EXECUTION_PRICE_V1,
  resolveEventSequenceCostModel,
  type EventSequenceCostModel,
} from "../strategy/eventSequenceCostModel";
import type { SafeV44Params } from "../strategy/strategyTypes";
import { buildPatternSearchDefinition } from "./patternEventSequence";
import { isPatternCandidateParams } from "./patternSearchSpaces";
import { buildMarketRegimeEvidence } from "./marketRegimeEvidence";
import { buildRiskConcentrationEvidence } from "./riskConcentrationEvidence";
import type { JobDataRegimeContextEvidence } from "./jobDataEvidence";
import {
  isEvaluationCancelledError,
  isEvaluationPausedError,
  throwIfEvaluationCancelled,
  throwIfEvaluationInterrupted,
  type StrategySearchShouldCancel,
} from "./evaluationCancellation";
import {
  buildBacktestCooperativeCheckpoint,
  throwIfSearchEvaluationControlRequested,
  type StrategySearchEvaluationControl,
} from "./searchEvaluationControl";
import type {
  StrategySearchBacktestCostConfig,
  StrategySearchCandidate,
  StrategySearchCandidateEvaluation,
  StrategySearchEvaluationWindowPlan,
  StrategySearchStressRuntimeCostConfig,
  StrategySearchWindowEvaluation,
  StrategySearchWindowMetrics,
} from "./types";

export type StrategySearchAdapterErrorCode =
  | "INVALID_CANDIDATE"
  | "PROTECTED_HASH_COLLISION"
  | "INVALID_WINDOW"
  | "PRELOADED_CANDLE_SET_INCOMPLETE"
  | "EMPTY_CANDLES"
  | "UNSORTED_CANDLES"
  | "DUPLICATE_CANDLE_TIME"
  | "CANDLE_OUTSIDE_WINDOW"
  | "DATA_COVERAGE_INSUFFICIENT"
  | "BACKTEST_FAILED";

export class StrategySearchAdapterError extends Error {
  readonly code: StrategySearchAdapterErrorCode;
  readonly symbol: string | null;
  readonly windowId: string | null;
  readonly candidateId: string | null;
  readonly sourceReason: string | null;

  constructor(
    code: StrategySearchAdapterErrorCode,
    message: string,
    context?: {
      symbol?: string | null;
      windowId?: string | null;
      candidateId?: string | null;
      sourceReason?: string | null;
    },
  ) {
    super(message);
    this.name = "StrategySearchAdapterError";
    this.code = code;
    this.symbol = context?.symbol ?? null;
    this.windowId = context?.windowId ?? null;
    this.candidateId = context?.candidateId ?? null;
    this.sourceReason = context?.sourceReason ?? null;
  }
}

export interface EvaluateCandidateWindowInput {
  candidate: StrategySearchCandidate;
  symbol: string;
  timeframe: string;
  window: StrategySearchEvaluationWindowPlan;
  balance: number;
  costConfig: StrategySearchBacktestCostConfig;
  /** When supplied, skips the production candle loader (tests / future cache). */
  preloadedCandles?: OhlcvCandle[];
  /** Separate daily context used only for regime attribution, never Backtest PnL. */
  regimeContextCandles?: OhlcvCandle[];
  regimeContextEvidence?: JobDataRegimeContextEvidence | null;
  /** Explicit Pattern Event-Sequence cost model. Omitted → ledger_v0. */
  eventSequenceCostModel?: EventSequenceCostModel | null;
}

export interface EvaluateCandidateAcrossWindowsInput {
  candidate: StrategySearchCandidate;
  symbols: string[];
  timeframe: string;
  windows: readonly StrategySearchEvaluationWindowPlan[];
  balance: number;
  costConfig: StrategySearchBacktestCostConfig;
  /**
   * Optional candle cache for tests / future use.
   * Key format: `${symbol}|${windowId}`
   */
  preloadedCandlesByKey?: Record<string, OhlcvCandle[]>;
  preloadedRegimeContextCandlesByKey?: Record<string, OhlcvCandle[]>;
  regimeContextEvidenceByKey?: Record<string, JobDataRegimeContextEvidence>;
  /** Explicit Pattern Event-Sequence cost model. Omitted → ledger_v0. */
  eventSequenceCostModel?: EventSequenceCostModel | null;
  /** Enabled only for the canonical base evaluation, never robustness reruns. */
  captureMarketRegimeEvidence?: boolean;
  shouldCancel?: StrategySearchShouldCancel;
  shouldPause?: StrategySearchShouldCancel;
  evaluationControl?: StrategySearchEvaluationControl;
}

/** Stress-only across-windows input — constructed by costStress.ts only. */
export interface EvaluateCandidateAcrossWindowsForStressInput {
  candidate: StrategySearchCandidate;
  symbols: string[];
  timeframe: string;
  windows: readonly StrategySearchEvaluationWindowPlan[];
  balance: number;
  costConfig: StrategySearchStressRuntimeCostConfig;
  preloadedCandlesByKey?: Record<string, OhlcvCandle[]>;
  eventSequenceCostModel?: EventSequenceCostModel | null;
  shouldCancel?: StrategySearchShouldCancel;
  shouldPause?: StrategySearchShouldCancel;
  evaluationControl?: StrategySearchEvaluationControl;
}

function preloadedKey(symbol: string, windowId: string): string {
  return `${symbol}|${windowId}`;
}

function assertCandidate(
  candidate: StrategySearchCandidate,
): void {
  if (!candidate || typeof candidate !== "object") {
    throw new StrategySearchAdapterError(
      "INVALID_CANDIDATE",
      "candidate must be an object",
    );
  }
  if (
    typeof candidate.candidateId !== "string" ||
    candidate.candidateId.trim() === ""
  ) {
    throw new StrategySearchAdapterError(
      "INVALID_CANDIDATE",
      "candidateId must be a non-empty string",
      { candidateId: candidate.candidateId ?? null },
    );
  }
  if (
    typeof candidate.paramsHash !== "string" ||
    candidate.paramsHash.trim() === ""
  ) {
    throw new StrategySearchAdapterError(
      "INVALID_CANDIDATE",
      "paramsHash must be a non-empty string",
      { candidateId: candidate.candidateId },
    );
  }
  if (!candidate.params || typeof candidate.params !== "object") {
    throw new StrategySearchAdapterError(
      "INVALID_CANDIDATE",
      "candidate params must be an object",
      { candidateId: candidate.candidateId },
    );
  }
}

function assertWindow(
  window: StrategySearchEvaluationWindowPlan,
  candidateId: string,
  symbol?: string,
): void {
  if (!window || typeof window !== "object") {
    throw new StrategySearchAdapterError(
      "INVALID_WINDOW",
      "window must be an object",
      { candidateId, symbol: symbol ?? null },
    );
  }
  if (typeof window.id !== "string" || window.id.trim() === "") {
    throw new StrategySearchAdapterError(
      "INVALID_WINDOW",
      "window id must be a non-empty string",
      { candidateId, symbol: symbol ?? null, windowId: window.id ?? null },
    );
  }
  if (
    typeof window.requestedFrom !== "number" ||
    !Number.isFinite(window.requestedFrom) ||
    typeof window.requestedTo !== "number" ||
    !Number.isFinite(window.requestedTo) ||
    window.requestedFrom >= window.requestedTo
  ) {
    throw new StrategySearchAdapterError(
      "INVALID_WINDOW",
      "window requestedFrom must be strictly less than requestedTo",
      { candidateId, symbol: symbol ?? null, windowId: window.id },
    );
  }
}

function assertBaseCostRates(
  costConfig: {
    feeRate: number;
    slippageRate: number;
    fundingRate: number;
    applyFunding: boolean;
    applySpread: boolean;
    spreadRate: number;
  },
  candidateId: string,
): void {
  if (!costConfig || typeof costConfig !== "object") {
    throw new StrategySearchAdapterError(
      "INVALID_CANDIDATE",
      "costConfig must be an object",
      { candidateId },
    );
  }
  const numericKeys = [
    "feeRate",
    "slippageRate",
    "fundingRate",
    "spreadRate",
  ] as const;
  for (const key of numericKeys) {
    if (typeof costConfig[key] !== "number" || !Number.isFinite(costConfig[key])) {
      throw new StrategySearchAdapterError(
        "INVALID_CANDIDATE",
        `costConfig.${key} must be a finite number`,
        { candidateId },
      );
    }
  }
  if (typeof costConfig.applyFunding !== "boolean") {
    throw new StrategySearchAdapterError(
      "INVALID_CANDIDATE",
      "costConfig.applyFunding must be a boolean",
      { candidateId },
    );
  }
  if (typeof costConfig.applySpread !== "boolean") {
    throw new StrategySearchAdapterError(
      "INVALID_CANDIDATE",
      "costConfig.applySpread must be a boolean",
      { candidateId },
    );
  }
}

/**
 * Public base cost config: reject any cost_guard_k channel (legacy or override).
 * Engine costGuardK is never set on the public base path.
 */
function assertPublicBaseCostConfig(
  costConfig: StrategySearchBacktestCostConfig,
  candidateId: string,
): void {
  assertBaseCostRates(costConfig, candidateId);
  const raw = costConfig as StrategySearchBacktestCostConfig & {
    costGuardK?: number;
    costGuardKOverride?: number;
  };
  if (
    Object.prototype.hasOwnProperty.call(raw, "costGuardKOverride") &&
    raw.costGuardKOverride !== undefined
  ) {
    throw new StrategySearchAdapterError(
      "INVALID_CANDIDATE",
      "costGuardKOverride is not allowed on the public base evaluation cost config",
      { candidateId },
    );
  }
  if (
    Object.prototype.hasOwnProperty.call(raw, "costGuardK") &&
    raw.costGuardK !== undefined
  ) {
    throw new StrategySearchAdapterError(
      "INVALID_CANDIDATE",
      "costGuardK is not allowed on the public base evaluation cost config; use candidate.params.cost_guard_k",
      { candidateId },
    );
  }
}

function assertStressCostConfig(
  costConfig: StrategySearchStressRuntimeCostConfig,
  candidateId: string,
): void {
  assertBaseCostRates(costConfig, candidateId);
  const override = costConfig.costGuardKOverride;
  if (typeof override !== "number" || !Number.isFinite(override) || override <= 0) {
    throw new StrategySearchAdapterError(
      "INVALID_CANDIDATE",
      "stress costGuardKOverride must be a finite number > 0",
      { candidateId },
    );
  }
}

/**
 * Validate candle sequence integrity without mutating the input array/objects.
 */
function validateCandles(
  candles: OhlcvCandle[],
  window: StrategySearchEvaluationWindowPlan,
  symbol: string,
  candidateId: string,
  timeframe?: string,
): void {
  if (!Array.isArray(candles) || candles.length === 0) {
    throw new StrategySearchAdapterError(
      "EMPTY_CANDLES",
      "candle set is empty",
      { symbol, windowId: window.id, candidateId },
    );
  }

  const seen = new Set<number>();
  let prevOpenTime: number | null = null;

  for (let i = 0; i < candles.length; i += 1) {
    const openTime = candles[i]?.openTime;
    if (typeof openTime !== "number" || !Number.isFinite(openTime)) {
      throw new StrategySearchAdapterError(
        "INVALID_WINDOW",
        "candle openTime must be a finite number",
        { symbol, windowId: window.id, candidateId },
      );
    }
    if (openTime < window.requestedFrom || openTime > window.requestedTo) {
      throw new StrategySearchAdapterError(
        "CANDLE_OUTSIDE_WINDOW",
        "candle openTime is outside the requested window",
        { symbol, windowId: window.id, candidateId },
      );
    }
    if (seen.has(openTime)) {
      throw new StrategySearchAdapterError(
        "DUPLICATE_CANDLE_TIME",
        "duplicate candle openTime in sequence",
        { symbol, windowId: window.id, candidateId },
      );
    }
    seen.add(openTime);
    if (prevOpenTime != null && openTime < prevOpenTime) {
      throw new StrategySearchAdapterError(
        "UNSORTED_CANDLES",
        "candles are not chronologically sorted",
        { symbol, windowId: window.id, candidateId },
      );
    }
    prevOpenTime = openTime;
  }

  if (typeof timeframe !== "string" || timeframe.trim() === "") return;
  try {
    const coverage = calculateHistoricalDataCoverage({
      timeframe,
      requestedStartMs: window.requestedFrom,
      requestedEndMs: window.requestedTo,
      candles,
    });
    if (!coverage.sufficient) {
      const sourceReason = pickPrimaryCoverageReason(coverage.failureReasons);
      throw new StrategySearchAdapterError(
        "DATA_COVERAGE_INSUFFICIENT",
        `DATA_COVERAGE_INSUFFICIENT:${sourceReason}`,
        {
          symbol,
          windowId: window.id,
          candidateId,
          sourceReason,
        },
      );
    }
  } catch (err) {
    if (err instanceof StrategySearchAdapterError) throw err;
  }
}

/**
 * Map BacktestReport → StrategySearchWindowMetrics.
 * Every field names its exact BacktestReport source in an English comment.
 */
function mapReportMetrics(report: BacktestReport): StrategySearchWindowMetrics {
  return {
    // BacktestReport.startingBalance
    startingBalance: report.startingBalance,
    // BacktestReport.endingBalance
    endingBalance: report.endingBalance,
    // BacktestReport.totalReturn
    totalReturn: report.totalReturn,
    // BacktestReport.mdd
    mdd: report.mdd,
    // BacktestReport.tradeCount (exposed as trades for search metrics)
    trades: report.tradeCount,
    // BacktestReport.winRate
    winRate: report.winRate,
    // BacktestReport.profitFactor
    profitFactor: report.profitFactor,
    // BacktestReport.averageTrade (additive; optional on older consumers)
    averageTrade: report.averageTrade,
    // BacktestReport.monthlyReturns (shallow-copied rows)
    monthlyReturns: report.monthlyReturns.map((row) => ({
      month: row.month,
      returnPct: row.returnPct,
      trades: row.trades,
      mdd: row.mdd,
      fees: row.fees,
      ...(row.netPnlUsdt != null ? { netPnlUsdt: row.netPnlUsdt } : {}),
      ...(row.winRate != null ? { winRate: row.winRate } : {}),
      ...(row.totalCostUsdt != null ? { totalCostUsdt: row.totalCostUsdt } : {}),
      ...(row.labelKo != null ? { labelKo: row.labelKo } : {}),
    })),
    // BacktestReport.negativeMonths
    negativeMonths: report.negativeMonths,
    // BacktestReport.feeTotal
    feeTotal: report.feeTotal,
    // BacktestReport.slippageTotal
    slippageTotal: report.slippageTotal,
  };
}

async function resolveCandles(
  input: EvaluateCandidateWindowInput,
): Promise<OhlcvCandle[]> {
  if (input.preloadedCandles != null) {
    // Pass-through array reference for identity checks; do not mutate elements.
    return input.preloadedCandles;
  }

  const loaded = await loadHistoricalCandles({
    symbol: input.symbol,
    timeframe: input.timeframe,
    fromOpenTime: input.window.requestedFrom,
    toOpenTime: input.window.requestedTo,
  });
  return loaded.candles;
}

async function runCandidateWindowEvaluation(input: {
  candidate: StrategySearchCandidate;
  symbol: string;
  timeframe: string;
  window: StrategySearchEvaluationWindowPlan;
  balance: number;
  feeRate: number;
  slippageRate: number;
  fundingRate: number;
  applyFunding: boolean;
  applySpread: boolean;
  spreadRate: number;
  /** When set, stress-only engine costGuardK. When omitted, candidate.params.cost_guard_k. */
  stressCostGuardKOverride?: number;
  preloadedCandles?: OhlcvCandle[];
  regimeContextCandles?: OhlcvCandle[];
  regimeContextEvidence?: JobDataRegimeContextEvidence | null;
  eventSequenceCostModel?: EventSequenceCostModel | null;
  captureMarketRegimeEvidence?: boolean;
  evaluationControl?: StrategySearchEvaluationControl;
}): Promise<StrategySearchWindowEvaluation> {
  const started = Date.now();
  assertCandidate(input.candidate);
  assertWindow(input.window, input.candidate.candidateId, input.symbol);

  if (typeof input.symbol !== "string" || input.symbol.trim() === "") {
    throw new StrategySearchAdapterError(
      "INVALID_CANDIDATE",
      "symbol must be a non-empty string",
      {
        candidateId: input.candidate.candidateId,
        windowId: input.window.id,
      },
    );
  }
  if (typeof input.timeframe !== "string" || input.timeframe.trim() === "") {
    throw new StrategySearchAdapterError(
      "INVALID_CANDIDATE",
      "timeframe must be a non-empty string",
      {
        candidateId: input.candidate.candidateId,
        symbol: input.symbol,
        windowId: input.window.id,
      },
    );
  }
  if (typeof input.balance !== "number" || !Number.isFinite(input.balance) || input.balance <= 0) {
    throw new StrategySearchAdapterError(
      "INVALID_CANDIDATE",
      "balance must be a positive finite number",
      {
        candidateId: input.candidate.candidateId,
        symbol: input.symbol,
        windowId: input.window.id,
      },
    );
  }

  const candles = await resolveCandles({
    candidate: input.candidate,
    symbol: input.symbol,
    timeframe: input.timeframe,
    window: input.window,
    balance: input.balance,
    costConfig: {
      feeRate: input.feeRate,
      slippageRate: input.slippageRate,
      fundingRate: input.fundingRate,
      applyFunding: input.applyFunding,
      applySpread: input.applySpread,
      spreadRate: input.spreadRate,
    },
    preloadedCandles: input.preloadedCandles,
  });
  validateCandles(
    candles,
    input.window,
    input.symbol,
    input.candidate.candidateId,
    input.timeframe,
  );

  const requestedFromIso = new Date(input.window.requestedFrom).toISOString();
  const requestedToIso = new Date(input.window.requestedTo).toISOString();

  // Pattern Search → event-sequence backtest (not SafeV44).
  if (isPatternCandidateParams(input.candidate.params)) {
    const tf =
      input.timeframe === "5m" ||
      input.timeframe === "15m" ||
      input.timeframe === "1h"
        ? input.timeframe
        : "15m";
    const def = buildPatternSearchDefinition({
      candidateId: input.candidate.candidateId,
      strategyName: input.candidate.candidateId,
      timeframe: tf,
      params: input.candidate.params as Record<string, unknown>,
    });
    if (!def) {
      throw new StrategySearchAdapterError(
        "INVALID_CANDIDATE",
        "pattern candidate could not build eventSequence",
        {
          symbol: input.symbol,
          windowId: input.window.id,
          candidateId: input.candidate.candidateId,
        },
      );
    }

    const eventSequenceCostModel = resolveEventSequenceCostModel(
      input.eventSequenceCostModel,
    );
    const canonical =
      eventSequenceCostModel === EVENT_SEQUENCE_COST_MODEL_EXECUTION_PRICE_V1;
    const cooperativeCheckpoint = buildBacktestCooperativeCheckpoint(
      input.evaluationControl,
    );
    let obResult;
    try {
      obResult = cooperativeCheckpoint
        ? await runEventSequenceBacktestCooperative({
            def,
            symbol: input.symbol,
            candles,
            balance: input.balance,
            feeRate: input.feeRate,
            slippageRate: input.slippageRate,
            costModel: eventSequenceCostModel,
            applyFunding: canonical ? input.applyFunding : false,
            fundingRate: canonical ? input.fundingRate : 0,
            applySpread: canonical ? input.applySpread : false,
            spreadRate: canonical ? input.spreadRate : 0,
            params: input.candidate.params as Record<string, unknown>,
            cooperativeCheckpoint,
          })
        : runEventSequenceBacktest({
            def,
            symbol: input.symbol,
            candles,
            balance: input.balance,
            feeRate: input.feeRate,
            slippageRate: input.slippageRate,
            costModel: eventSequenceCostModel,
            applyFunding: canonical ? input.applyFunding : false,
            fundingRate: canonical ? input.fundingRate : 0,
            applySpread: canonical ? input.applySpread : false,
            spreadRate: canonical ? input.spreadRate : 0,
            params: input.candidate.params as Record<string, unknown>,
          });
    } catch (err) {
      if (isEvaluationCancelledError(err) || isEvaluationPausedError(err)) throw err;
      if (err instanceof StrategySearchAdapterError) throw err;
      const message = err instanceof Error ? err.message : "backtest failed";
      throw new StrategySearchAdapterError("BACKTEST_FAILED", message, {
        symbol: input.symbol,
        windowId: input.window.id,
        candidateId: input.candidate.candidateId,
      });
    }

    const report = buildBacktestReport({
      symbol: input.symbol,
      paramsHash: input.candidate.paramsHash,
      strategyName: input.candidate.candidateId,
      strategyId: input.candidate.candidateId,
      sourceStatus: "user_created",
      timeframe: input.timeframe,
      requestedFrom: requestedFromIso,
      requestedTo: requestedToIso,
      candleCount: candles.length,
      processedCandleCount: candles.length,
      dataSource: input.preloadedCandles != null ? "synthetic-test" : "binance",
      startingBalance: input.balance,
      endingBalance: obResult.endingBalance,
      equityCurve: obResult.equityCurve,
      trades: obResult.trades,
      feesApplied: true,
      slippageApplied: true,
      fundingApplied: canonical ? Boolean(input.applyFunding) : false,
      spreadApplied: canonical ? Boolean(input.applySpread) : false,
      rejectedSetups: obResult.rejectedSetups.map((r) => ({
        ...r,
        at:
          r.at ??
          (candles[r.bar]?.openTime != null
            ? new Date(candles[r.bar]!.openTime).toISOString()
            : null),
      })),
    });

    const durationMs = Date.now() - started;
    return {
      window: Object.freeze({ ...input.window }),
      symbol: input.symbol,
      timeframe: input.timeframe,
      candidateId: input.candidate.candidateId,
      paramsHash: input.candidate.paramsHash,
      metrics: mapReportMetrics(report),
      ...(input.captureMarketRegimeEvidence
        ? {
            marketRegimeEvidence: {
              ...buildMarketRegimeEvidence({
                candles,
                regimeContextCandles: input.regimeContextCandles,
                regimeContextEvidence: input.regimeContextEvidence,
                trades: obResult.trades,
              }),
              candidateId: input.candidate.candidateId,
              paramsHash: input.candidate.paramsHash,
              symbol: input.symbol,
              timeframe: input.timeframe,
              windowId: input.window.id,
              requestedFrom: input.window.requestedFrom,
              requestedTo: input.window.requestedTo,
              engineCostModel: eventSequenceCostModel,
            },
            riskConcentrationEvidence: buildRiskConcentrationEvidence({
              candles,
              monthlyReturns: report.monthlyReturns,
              candidateId: input.candidate.candidateId,
              paramsHash: input.candidate.paramsHash,
              symbol: input.symbol,
              timeframe: input.timeframe,
              windowId: input.window.id,
              requestedFrom: input.window.requestedFrom,
              requestedTo: input.window.requestedTo,
              engineCostModel: eventSequenceCostModel,
            }) ?? undefined,
          }
        : {}),
      tradeCount: report.tradeCount,
      processedCandleCount: report.processedCandleCount,
      firstProcessedOpenTime: candles[0]?.openTime ?? null,
      lastProcessedOpenTime: candles[candles.length - 1]?.openTime ?? null,
      durationMs,
    };
  }

  const params = input.candidate.params as unknown as SafeV44Params;

  // Base: omit costGuardK → engine uses candidate.params.cost_guard_k.
  // Stress: pass stressCostGuardKOverride only (never candidate mutation).
  const engineInput: Parameters<typeof runSafeV44Backtest>[0] = {
    symbol: input.symbol,
    candles,
    params,
    paramsHash: input.candidate.paramsHash,
    strategyName: input.candidate.candidateId,
    strategyId: input.candidate.candidateId,
    sourceStatus: "user_created",
    timeframe: input.timeframe,
    balance: input.balance,
    feeRate: input.feeRate,
    slippageRate: input.slippageRate,
    fundingRate: input.fundingRate,
    applyFunding: input.applyFunding,
    applySpread: input.applySpread,
    spreadRate: input.spreadRate,
    dataSource: input.preloadedCandles != null ? "synthetic-test" : "binance",
    requestedFrom: requestedFromIso,
    requestedTo: requestedToIso,
  };
  if (input.stressCostGuardKOverride !== undefined) {
    engineInput.costGuardK = input.stressCostGuardKOverride;
  }

  const cooperativeCheckpoint = buildBacktestCooperativeCheckpoint(
    input.evaluationControl,
  );
  let engineResult;
  try {
    engineResult = cooperativeCheckpoint
      ? await runSafeV44BacktestCooperative({
          ...engineInput,
          cooperativeCheckpoint,
        })
      : runSafeV44Backtest(engineInput);
  } catch (err) {
    if (isEvaluationCancelledError(err) || isEvaluationPausedError(err)) throw err;
    if (err instanceof StrategySearchAdapterError) throw err;
    const message = err instanceof Error ? err.message : "backtest failed";
    throw new StrategySearchAdapterError("BACKTEST_FAILED", message, {
      symbol: input.symbol,
      windowId: input.window.id,
      candidateId: input.candidate.candidateId,
    });
  }

  const processed = engineResult.processedCandles;
  const durationMs = Date.now() - started;

  return {
    window: Object.freeze({ ...input.window }),
    symbol: input.symbol,
    timeframe: input.timeframe,
    candidateId: input.candidate.candidateId,
    paramsHash: input.candidate.paramsHash,
    metrics: mapReportMetrics(engineResult.report),
      ...(input.captureMarketRegimeEvidence
        ? {
            marketRegimeEvidence: {
              ...buildMarketRegimeEvidence({
                candles: processed,
                regimeContextCandles: input.regimeContextCandles,
                regimeContextEvidence: input.regimeContextEvidence,
                trades: engineResult.trades,
              }),
              candidateId: input.candidate.candidateId,
              paramsHash: input.candidate.paramsHash,
              symbol: input.symbol,
              timeframe: input.timeframe,
              windowId: input.window.id,
              requestedFrom: input.window.requestedFrom,
              requestedTo: input.window.requestedTo,
              engineCostModel: "safe_execution_price_v1" as const,
            },
            riskConcentrationEvidence: buildRiskConcentrationEvidence({
              candles: processed,
              monthlyReturns: engineResult.report.monthlyReturns,
              candidateId: input.candidate.candidateId,
              paramsHash: input.candidate.paramsHash,
              symbol: input.symbol,
              timeframe: input.timeframe,
              windowId: input.window.id,
              requestedFrom: input.window.requestedFrom,
              requestedTo: input.window.requestedTo,
              engineCostModel: "safe_execution_price_v1",
            }) ?? undefined,
          }
        : {}),
    tradeCount: engineResult.report.tradeCount,
    processedCandleCount: engineResult.report.processedCandleCount,
    firstProcessedOpenTime: processed[0]?.openTime ?? null,
    lastProcessedOpenTime: processed[processed.length - 1]?.openTime ?? null,
    durationMs,
  };
}

/**
 * Public base evaluation — never applies a runtime cost_guard_k override.
 */
export async function evaluateCandidateWindow(
  input: EvaluateCandidateWindowInput,
): Promise<StrategySearchWindowEvaluation> {
  assertPublicBaseCostConfig(input.costConfig, input.candidate.candidateId);
  return runCandidateWindowEvaluation({
    candidate: input.candidate,
    symbol: input.symbol,
    timeframe: input.timeframe,
    window: input.window,
    balance: input.balance,
    feeRate: input.costConfig.feeRate,
    slippageRate: input.costConfig.slippageRate,
    fundingRate: input.costConfig.fundingRate,
    applyFunding: input.costConfig.applyFunding,
    applySpread: input.costConfig.applySpread,
    spreadRate: input.costConfig.spreadRate,
    preloadedCandles: input.preloadedCandles,
    eventSequenceCostModel: input.eventSequenceCostModel,
  });
}

async function evaluateAcrossWindowsCore(input: {
  candidate: StrategySearchCandidate;
  symbols: string[];
  timeframe: string;
  windows: readonly StrategySearchEvaluationWindowPlan[];
  balance: number;
  feeRate: number;
  slippageRate: number;
  fundingRate: number;
  applyFunding: boolean;
  applySpread: boolean;
  spreadRate: number;
  stressCostGuardKOverride?: number;
  preloadedCandlesByKey?: Record<string, OhlcvCandle[]>;
  /** Stored on the result for serialization (base or stress rates). */
  resultCostConfig: StrategySearchBacktestCostConfig;
  eventSequenceCostModel?: EventSequenceCostModel | null;
  shouldCancel?: StrategySearchShouldCancel;
  shouldPause?: StrategySearchShouldCancel;
  evaluationControl?: StrategySearchEvaluationControl;
  captureMarketRegimeEvidence?: boolean;
  preloadedRegimeContextCandlesByKey?: Record<string, OhlcvCandle[]>;
  regimeContextEvidenceByKey?: Record<string, JobDataRegimeContextEvidence>;
}): Promise<StrategySearchCandidateEvaluation> {
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();

  assertCandidate(input.candidate);

  if (!Array.isArray(input.symbols) || input.symbols.length === 0) {
    throw new StrategySearchAdapterError(
      "INVALID_CANDIDATE",
      "symbols must be a non-empty array",
      { candidateId: input.candidate.candidateId },
    );
  }
  if (!Array.isArray(input.windows) || input.windows.length === 0) {
    throw new StrategySearchAdapterError(
      "INVALID_WINDOW",
      "windows must be a non-empty array",
      { candidateId: input.candidate.candidateId },
    );
  }

  for (const window of input.windows) {
    assertWindow(window, input.candidate.candidateId);
  }

  const windows: StrategySearchWindowEvaluation[] = [];

  for (const symbol of input.symbols) {
    for (const window of input.windows) {
      await throwIfEvaluationInterrupted(
        input.shouldCancel,
        input.shouldPause,
      );
      if (input.evaluationControl) {
        await throwIfSearchEvaluationControlRequested(input.evaluationControl);
      }
      const key = preloadedKey(symbol, window.id);
      const preloaded = input.preloadedCandlesByKey?.[key];
      if (
        input.preloadedCandlesByKey !== undefined &&
        (!Object.prototype.hasOwnProperty.call(input.preloadedCandlesByKey, key) ||
          !Array.isArray(preloaded))
      ) {
        throw new StrategySearchAdapterError(
          "PRELOADED_CANDLE_SET_INCOMPLETE",
          "A supplied candle snapshot is missing a requested symbol/window.",
          {
            candidateId: input.candidate.candidateId,
            symbol,
            windowId: window.id,
          },
        );
      }
      const evaluation = await runCandidateWindowEvaluation({
        candidate: input.candidate,
        symbol,
        timeframe: input.timeframe,
        window,
        balance: input.balance,
        feeRate: input.feeRate,
        slippageRate: input.slippageRate,
        fundingRate: input.fundingRate,
        applyFunding: input.applyFunding,
        applySpread: input.applySpread,
        spreadRate: input.spreadRate,
        stressCostGuardKOverride: input.stressCostGuardKOverride,
        preloadedCandles: preloaded,
        regimeContextCandles: input.preloadedRegimeContextCandlesByKey?.[key],
        regimeContextEvidence: input.regimeContextEvidenceByKey?.[key] ?? null,
        eventSequenceCostModel: input.eventSequenceCostModel,
        captureMarketRegimeEvidence: input.captureMarketRegimeEvidence,
        evaluationControl: input.evaluationControl,
      });
      windows.push(evaluation);
    }
  }

  const completedAtMs = Date.now();
  return {
    candidateId: input.candidate.candidateId,
    paramsHash: input.candidate.paramsHash,
    symbols: input.symbols.slice(),
    timeframe: input.timeframe,
    windows,
    costConfig: { ...input.resultCostConfig },
    startedAt,
    completedAt: new Date(completedAtMs).toISOString(),
    durationMs: completedAtMs - startedAtMs,
  };
}

/**
 * Public base multi-window evaluation — no runtime cost_guard_k override.
 */
export async function evaluateCandidateAcrossWindows(
  input: EvaluateCandidateAcrossWindowsInput,
): Promise<StrategySearchCandidateEvaluation> {
  assertPublicBaseCostConfig(input.costConfig, input.candidate.candidateId);
  return evaluateAcrossWindowsCore({
    candidate: input.candidate,
    symbols: input.symbols,
    timeframe: input.timeframe,
    windows: input.windows,
    balance: input.balance,
    feeRate: input.costConfig.feeRate,
    slippageRate: input.costConfig.slippageRate,
    fundingRate: input.costConfig.fundingRate,
    applyFunding: input.costConfig.applyFunding,
    applySpread: input.costConfig.applySpread,
    spreadRate: input.costConfig.spreadRate,
    preloadedCandlesByKey: input.preloadedCandlesByKey,
    eventSequenceCostModel: input.eventSequenceCostModel,
    captureMarketRegimeEvidence: input.captureMarketRegimeEvidence,
    preloadedRegimeContextCandlesByKey: input.preloadedRegimeContextCandlesByKey,
    regimeContextEvidenceByKey: input.regimeContextEvidenceByKey,
    shouldCancel: input.shouldCancel,
    shouldPause: input.shouldPause,
    evaluationControl: input.evaluationControl,
    resultCostConfig: {
      feeRate: input.costConfig.feeRate,
      slippageRate: input.costConfig.slippageRate,
      fundingRate: input.costConfig.fundingRate,
      applyFunding: input.costConfig.applyFunding,
      applySpread: input.costConfig.applySpread,
      spreadRate: input.costConfig.spreadRate,
    },
  });
}

/**
 * Stress-only multi-window evaluation.
 * Sole production strategy-search entry that applies costGuardKOverride.
 * Exported for costStress.ts only — not re-exported from strategySearch/index.ts.
 */
export async function evaluateCandidateAcrossWindowsForStress(
  input: EvaluateCandidateAcrossWindowsForStressInput,
): Promise<StrategySearchCandidateEvaluation> {
  assertStressCostConfig(input.costConfig, input.candidate.candidateId);
  return evaluateAcrossWindowsCore({
    candidate: input.candidate,
    symbols: input.symbols,
    timeframe: input.timeframe,
    windows: input.windows,
    balance: input.balance,
    feeRate: input.costConfig.feeRate,
    slippageRate: input.costConfig.slippageRate,
    fundingRate: input.costConfig.fundingRate,
    applyFunding: input.costConfig.applyFunding,
    applySpread: input.costConfig.applySpread,
    spreadRate: input.costConfig.spreadRate,
    stressCostGuardKOverride: input.costConfig.costGuardKOverride,
    preloadedCandlesByKey: input.preloadedCandlesByKey,
    eventSequenceCostModel: input.eventSequenceCostModel,
    shouldCancel: input.shouldCancel,
    shouldPause: input.shouldPause,
    evaluationControl: input.evaluationControl,
    resultCostConfig: {
      feeRate: input.costConfig.feeRate,
      slippageRate: input.costConfig.slippageRate,
      fundingRate: input.costConfig.fundingRate,
      applyFunding: input.costConfig.applyFunding,
      applySpread: input.costConfig.applySpread,
      spreadRate: input.costConfig.spreadRate,
    },
  });
}
