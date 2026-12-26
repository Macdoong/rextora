import {
  generateSyntheticCandles,
  generateSyntheticCandlesForRange,
  type OhlcvCandle,
} from "../data/ohlcvTypes";
import {
  HistoricalCandleLoadAbortedError,
  HistoricalCandleLoadError,
  loadHistoricalCandles,
} from "../data/historicalCandleLoader";
import { resolveTimeframe } from "../data/timeframes";
import {
  getStrategyById,
  updateStrategyLastBacktest,
} from "../strategy/strategyStore";
import { runSafeV44Backtest, runSafeV44BacktestCooperative, type BacktestTrade } from "./backtestEngine";
import { saveBacktestResult } from "./backtestStore";
import { saveChartEvidence } from "./chartEvidenceStore";
import {
  BACKTEST_ENGINE_VERSION,
  type BacktestConfig,
  type BacktestReport,
} from "./backtestTypes";
import {
  storedToDefinition,
  type StoredStrategyV1,
} from "../strategy/definition/bridge";
import { resolveStoredStrategyKind } from "../strategy/strategyTypes";
import { runConditionBuilderBacktest, runConditionBuilderBacktestCooperative } from "../strategy/conditionBacktest";
import { runEventSequenceBacktest, runEventSequenceBacktestCooperative } from "../strategy/eventSequenceBacktest";
import type { BacktestCooperativeCheckpoint } from "./cooperativeCheckpoint";
import { EVENT_SEQUENCE_COST_MODEL_EXECUTION_PRICE_V1 } from "../strategy/eventSequenceCostModel";
import { SLIPPAGE_MODEL_EXECUTION_PRICE_V1 } from "./executionSlippage";
import { validateEventSequence } from "../strategy/definition/eventSequence";
import { validateCanonicalDefinition } from "../strategy/definition/validator";
import { buildBacktestReport, summarizeStressMetrics } from "./backtestReport";
import { defaultBacktestOpenTimeRange } from "./backtestDateRange";
import { computeStrategyHash } from "../strategy/strategyHash";
import {
  BACKTEST_DATA_COVERAGE_INSUFFICIENT,
  COVERAGE_BLOCKER_TITLE_KO,
  calculateBacktestDataCoverage,
} from "./backtestDataCoverage";
import {
  enrichCostStressRow,
  stampReportCostProvenance,
} from "./costAssumptions";
import { validateBacktestConfigOverrides } from "./canonicalBacktestConfig";
import { BacktestCancellationError } from "./backtestCancellation";

/**
 * Legacy display-sample ceiling (disabled).
 * Chart payload now returns the full processed OHLC series.
 * Viewport virtualization in CandlestickChart handles render cost.
 */
export const CHART_CANDLE_SAMPLE_LIMIT = Number.POSITIVE_INFINITY;

function strategyDisplayName(strategy: StoredStrategyV1): string {
  return strategy.displayAlias ?? strategy.displayName ?? strategy.name;
}

/** Full canonical strategyHash — never fall back to short paramsHash. */
function resolveReportStrategyHash(strategy: StoredStrategyV1): string {
  if (strategy.strategyHash && strategy.strategyHash.length >= 32) {
    return strategy.strategyHash;
  }
  return computeStrategyHash(storedToDefinition(strategy));
}

export class BacktestPipelineError extends Error {
  readonly code: string;
  readonly userMessage: string;
  readonly technicalReason: string;
  readonly details: Record<string, unknown>;

  constructor(input: {
    code: string;
    userMessage: string;
    technicalReason: string;
    details?: Record<string, unknown>;
  }) {
    super(input.userMessage);
    this.name = "BacktestPipelineError";
    this.code = input.code;
    this.userMessage = input.userMessage;
    this.technicalReason = input.technicalReason;
    this.details = input.details ?? {};
  }

  toJSON() {
    return {
      code: this.code,
      userMessage: this.userMessage,
      technicalReason: this.technicalReason,
      ...this.details,
    };
  }
}

export type SymbolResultStatus = "ok" | "zero_trades" | "failed";

/** Independent per-symbol backtest payload — never overwritten by another symbol. */
export interface SymbolBacktestResult {
  symbol: string;
  status: SymbolResultStatus;
  error?: { code: string; message: string; technicalReason?: string };
  report: BacktestReport | null;
  trades: BacktestTrade[];
  equityCurve: number[];
  candles: OhlcvCandle[];
  chartCandles: OhlcvCandle[];
  chartSamplingApplied: boolean;
  processedCandleCount: number;
}

export interface BacktestRunnerResult {
  /** Compatibility: first successful symbol report, else combined when multi. */
  report: BacktestReport;
  trades: BacktestTrade[];
  equityCurve: number[];
  candles: OhlcvCandle[];
  chartCandles: OhlcvCandle[];
  chartSamplingApplied: boolean;
  processedCandleCount: number;
  /** Canonical multi-symbol results — one entry per requested symbol. */
  symbolResults: SymbolBacktestResult[];
  /**
   * Capital-split combined summary when ≥2 symbols succeed.
   * Not an average of percentages — sums equity deltas from equal capital allocation.
   */
  combinedReport: BacktestReport | null;
  requestedSymbols: string[];
  successSymbols: string[];
  failedSymbols: string[];
}

/** Immutable market-data input for replaying one symbol through the canonical engine. */
export interface BacktestCandleSnapshot {
  symbol: string;
  timeframe: string;
  dataSource: "binance" | "synthetic-test";
  requestedFrom: string;
  requestedTo: string;
  actualFirstCandleTime: string | null;
  actualLastCandleTime: string | null;
  intervalMs: number;
  candles: OhlcvCandle[];
}

export interface BacktestRunnerOptions {
  /** Previously persisted inputs keyed by uppercase symbol. */
  candleSnapshots?: Readonly<Record<string, BacktestCandleSnapshot>>;
  /** Persist each newly loaded input before any strategy evaluation begins. */
  onCandleSnapshot?: (snapshot: BacktestCandleSnapshot) => void | Promise<void>;
  /** Refuse replay if the current canonical strategy no longer matches the run. */
  expectedStrategyHash?: string;
  /** Optional async checkpoints for durable job cancellation; omitted for legacy sync runs. */
  cooperativeCheckpoint?: BacktestCooperativeCheckpoint;
  /** Abort in-flight historical page requests after owner cancellation. */
  signal?: AbortSignal;
}

class BacktestSnapshotCheckpointError extends Error {
  constructor(cause: unknown) {
    super("Backtest candle input could not be durably checkpointed", { cause });
    this.name = "BacktestSnapshotCheckpointError";
  }
}

function assertReplaySnapshot(
  snapshot: BacktestCandleSnapshot,
  config: BacktestConfig,
  symbol: string,
): void {
  const timeframe = resolveTimeframe(config.timeframe);
  const defaultRange = defaultBacktestOpenTimeRange(config.timeframe);
  const expectedFrom = new Date(config.fromOpenTime ?? defaultRange.fromOpenTime).toISOString();
  const expectedTo = new Date(config.toOpenTime ?? defaultRange.toOpenTime).toISOString();
  const expectedSource = config.dataMode === "synthetic-test" ? "synthetic-test" : "binance";
  if (
    config.fromOpenTime == null || config.toOpenTime == null ||
    snapshot.symbol !== symbol ||
    snapshot.timeframe !== config.timeframe ||
    snapshot.intervalMs !== timeframe.intervalMs ||
    snapshot.requestedFrom !== expectedFrom ||
    snapshot.requestedTo !== expectedTo ||
    !Array.isArray(snapshot.candles) ||
    snapshot.candles.length === 0 ||
    snapshot.dataSource !== expectedSource
  ) {
    throw new BacktestPipelineError({
      code: "BACKTEST_INPUT_SNAPSHOT_MISMATCH",
      userMessage: "저장된 시장 데이터 입력이 이번 백테스트 요청과 일치하지 않습니다.",
      technicalReason: `snapshot identity mismatch for ${symbol}/${config.timeframe}`,
    });
  }
  let previousOpenTime = -Infinity;
  for (const candle of snapshot.candles) {
    if (
      !Number.isFinite(candle.openTime) || candle.openTime <= previousOpenTime ||
      !Number.isFinite(candle.open) || !Number.isFinite(candle.high) ||
      !Number.isFinite(candle.low) || !Number.isFinite(candle.close) ||
      !Number.isFinite(candle.volume) || candle.volume < 0 ||
      candle.high < Math.max(candle.open, candle.close) ||
      candle.low > Math.min(candle.open, candle.close)
    ) {
      throw new BacktestPipelineError({
        code: "BACKTEST_INPUT_SNAPSHOT_INVALID",
        userMessage: "저장된 시장 데이터 입력을 검증하지 못했습니다.",
        technicalReason: `invalid candle sequence for ${symbol}`,
      });
    }
    previousOpenTime = candle.openTime;
  }
  const first = new Date(snapshot.candles[0]!.openTime).toISOString();
  const last = new Date(snapshot.candles.at(-1)!.openTime).toISOString();
  if (snapshot.actualFirstCandleTime !== first || snapshot.actualLastCandleTime !== last) {
    throw new BacktestPipelineError({
      code: "BACKTEST_INPUT_SNAPSHOT_INVALID",
      userMessage: "저장된 시장 데이터 입력을 검증하지 못했습니다.",
      technicalReason: `snapshot candle range mismatch for ${symbol}`,
    });
  }
}

/**
 * Chart candles must equal the full processed OHLC series.
 * Never downsample / stride / aggregate market history for display.
 * (Previously: every-Nth sample to CHART_CANDLE_SAMPLE_LIMIT=400 → e.g. 2884→362.)
 */
function sampleChartCandles(candles: OhlcvCandle[]): {
  chartCandles: OhlcvCandle[];
  chartSamplingApplied: boolean;
} {
  return { chartCandles: candles, chartSamplingApplied: false };
}

async function loadCandlesForSymbol(
  config: BacktestConfig,
  symbol: string,
  signal?: AbortSignal,
): Promise<{
  candles: OhlcvCandle[];
  dataSource: "binance" | "synthetic-test";
  requestedFrom: string | null;
  requestedTo: string | null;
  actualFirstCandleTime: string | null;
  actualLastCandleTime: string | null;
  intervalMs: number;
}> {
  const dataMode = config.dataMode ?? "binance";
  const tf = resolveTimeframe(config.timeframe);
  const defaultRange = defaultBacktestOpenTimeRange(config.timeframe);
  const from = config.fromOpenTime ?? defaultRange.fromOpenTime;
  const to = config.toOpenTime ?? defaultRange.toOpenTime;
  const requestedFrom = new Date(from).toISOString();
  const requestedTo = new Date(to).toISOString();

  if (dataMode === "synthetic-test") {
    const candles = generateSyntheticCandlesForRange(
      from,
      to,
      tf.intervalMs,
      80 + symbol.length * 3,
      0.00012 + symbol.length * 0.00001,
    );
    if (candles.length === 0) {
      const candlesFallback = generateSyntheticCandles(400, 100, 0.00015, {
        startOpenTime: from,
        intervalMs: tf.intervalMs,
      });
      return {
        candles: candlesFallback,
        dataSource: "synthetic-test",
        requestedFrom,
        requestedTo,
        actualFirstCandleTime: candlesFallback[0]
          ? new Date(candlesFallback[0].openTime).toISOString()
          : null,
        actualLastCandleTime: candlesFallback.length
          ? new Date(
              candlesFallback[candlesFallback.length - 1].openTime,
            ).toISOString()
          : null,
        intervalMs: tf.intervalMs,
      };
    }
    return {
      candles,
      dataSource: "synthetic-test",
      requestedFrom,
      requestedTo,
      actualFirstCandleTime: new Date(candles[0].openTime).toISOString(),
      actualLastCandleTime: new Date(
        candles[candles.length - 1].openTime,
      ).toISOString(),
      intervalMs: tf.intervalMs,
    };
  }

  try {
    const loaded = await loadHistoricalCandles({
      symbol,
      timeframe: config.timeframe,
      fromOpenTime: from,
      toOpenTime: to,
      signal,
    });
    return {
      candles: loaded.candles,
      dataSource: "binance",
      requestedFrom: loaded.requestedFrom,
      requestedTo: loaded.requestedTo,
      actualFirstCandleTime: loaded.actualFirstCandleTime,
      actualLastCandleTime: loaded.actualLastCandleTime,
      intervalMs: loaded.intervalMs,
    };
  } catch (error) {
    if (error instanceof HistoricalCandleLoadAbortedError) {
      throw new BacktestCancellationError();
    }
    if (error instanceof HistoricalCandleLoadError) {
      throw new BacktestPipelineError({
        code: error.code,
        userMessage: error.userMessage,
        technicalReason: error.technicalReason,
        details: error.toJSON(),
      });
    }
    throw new BacktestPipelineError({
      code: "BINANCE_FETCH_FAILED",
      userMessage: "과거 캔들 로딩 중 오류가 발생했습니다.",
      technicalReason:
        error instanceof Error ? error.message : "unknown load error",
      details: {
        symbol,
        timeframe: config.timeframe,
        requestedFrom,
        requestedTo,
        candlesReceived: 0,
      },
    });
  }
}

function failedSymbolResult(
  symbol: string,
  code: string,
  message: string,
  technicalReason?: string,
): SymbolBacktestResult {
  return {
    symbol,
    status: "failed",
    error: { code, message, technicalReason },
    report: null,
    trades: [],
    equityCurve: [],
    candles: [],
    chartCandles: [],
    chartSamplingApplied: false,
    processedCandleCount: 0,
  };
}

export async function runConfiguredBacktest(
  config: BacktestConfig,
  options: BacktestRunnerOptions = {},
): Promise<BacktestRunnerResult> {
  const strategy = getStrategyById(config.strategyId) as
    | StoredStrategyV1
    | undefined;
  if (!strategy) {
    throw new BacktestPipelineError({
      code: "STRATEGY_NOT_FOUND",
      userMessage: "전략을 찾을 수 없습니다.",
      technicalReason: `strategyId=${config.strategyId}`,
    });
  }
  const strategyKind = resolveStoredStrategyKind(strategy);
  if (!strategyKind) {
    throw new BacktestPipelineError({
      code: "STRATEGY_TYPE_UNSUPPORTED",
      userMessage: "저장된 전략 유형이 지원되지 않거나 정의와 일치하지 않아 백테스트를 중단했습니다.",
      technicalReason: `unsupported or mismatched strategy family for ${config.strategyId}`,
    });
  }

  if (
    options.expectedStrategyHash &&
    options.expectedStrategyHash !== resolveReportStrategyHash(strategy)
  ) {
    throw new BacktestPipelineError({
      code: "STRATEGY_HASH_MISMATCH",
      userMessage: "전략 정의가 실행 요청 당시의 버전과 달라 백테스트를 재개할 수 없습니다.",
      technicalReason: `strategy identity changed for ${config.strategyId}`,
    });
  }

  try {
    resolveTimeframe(config.timeframe);
  } catch {
    throw new BacktestPipelineError({
      code: "TIMEFRAME_UNSUPPORTED",
      userMessage: `지원하지 않는 시간봉입니다 (${config.timeframe}).`,
      technicalReason: `timeframe=${config.timeframe}`,
    });
  }

  if (strategyKind === "condition_builder") {
    const def = storedToDefinition(strategy);
    const v = validateCanonicalDefinition(def);
    if (!v.ok) {
      throw new BacktestPipelineError({
        code: "STRATEGY_VALIDATION_FAILED",
        userMessage: v.errors.join(" · "),
        technicalReason: "condition_builder validation failed",
      });
    }
    if (def.timeframe === "unknown") {
      throw new BacktestPipelineError({
        code: "STRATEGY_VALIDATION_FAILED",
        userMessage: "적용 시간봉이 확인되지 않았습니다.",
        technicalReason: "timeframe unknown",
      });
    }
  }

  const configValidation = validateBacktestConfigOverrides({
    balance: config.balance,
    feeRate: config.feeRate,
    slippageRate: config.slippageRate,
    applySpread: config.applySpread,
    spreadRate: config.spreadRate,
    applyFunding: config.applyFunding,
    fundingRate: config.fundingRate,
    costGuardK: config.costGuardK,
    baseBalPct: config.baseBalPct,
    costStressMultipliers: config.costStressMultipliers,
  });
  if (!configValidation.ok) {
    throw new BacktestPipelineError({
      code: configValidation.code,
      userMessage: configValidation.error,
      technicalReason: `invalid backtest config: ${configValidation.code}`,
    });
  }

  const symbols = config.symbols.length ? config.symbols : ["BTCUSDT"];
  const dataMode = config.dataMode ?? "binance";
  const perSymbolBalance = config.balance / Math.max(1, symbols.length);
  const multipliers = [...config.costStressMultipliers];

  const symbolResults: SymbolBacktestResult[] = [];

  for (const symbol of symbols) {
    try {
      await options.cooperativeCheckpoint?.onBarCheckpoint(0);
      const normalizedSymbol = symbol.toUpperCase();
      const replaySnapshot = options.candleSnapshots?.[normalizedSymbol];
      let loaded: Awaited<ReturnType<typeof loadCandlesForSymbol>>;
      if (replaySnapshot) {
        assertReplaySnapshot(replaySnapshot, config, normalizedSymbol);
        loaded = {
          candles: replaySnapshot.candles.map((candle) => ({ ...candle })),
          dataSource: replaySnapshot.dataSource,
          requestedFrom: replaySnapshot.requestedFrom,
          requestedTo: replaySnapshot.requestedTo,
          actualFirstCandleTime: replaySnapshot.actualFirstCandleTime,
          actualLastCandleTime: replaySnapshot.actualLastCandleTime,
          intervalMs: replaySnapshot.intervalMs,
        };
      } else {
        loaded = await loadCandlesForSymbol(config, symbol, options.signal);
        await options.cooperativeCheckpoint?.onBarCheckpoint(0);
        if (options.onCandleSnapshot) {
          const snapshot: BacktestCandleSnapshot = {
            symbol: normalizedSymbol,
            timeframe: config.timeframe,
            dataSource: loaded.dataSource,
            requestedFrom: loaded.requestedFrom ?? new Date(
              config.fromOpenTime ?? defaultBacktestOpenTimeRange(config.timeframe).fromOpenTime,
            ).toISOString(),
            requestedTo: loaded.requestedTo ?? new Date(
              config.toOpenTime ?? defaultBacktestOpenTimeRange(config.timeframe).toOpenTime,
            ).toISOString(),
            actualFirstCandleTime: loaded.actualFirstCandleTime,
            actualLastCandleTime: loaded.actualLastCandleTime,
            intervalMs: loaded.intervalMs,
            candles: loaded.candles.map((candle) => ({ ...candle })),
          };
          try {
            await options.onCandleSnapshot(snapshot);
          } catch (error) {
            throw new BacktestSnapshotCheckpointError(error);
          }
        }
      }
      const requestedStartMs = Date.parse(loaded.requestedFrom ?? "");
      const requestedEndMs = Date.parse(loaded.requestedTo ?? "");
      const dataCoverage = calculateBacktestDataCoverage({
        timeframe: config.timeframe,
        requestedStartMs: Number.isFinite(requestedStartMs)
          ? requestedStartMs
          : (config.fromOpenTime ?? 0),
        requestedEndMs: Number.isFinite(requestedEndMs)
          ? requestedEndMs
          : (config.toOpenTime ?? 0),
        candles: loaded.candles,
      });
      if (dataMode !== "synthetic-test" && !dataCoverage.sufficient) {
        throw new BacktestPipelineError({
          code: BACKTEST_DATA_COVERAGE_INSUFFICIENT,
          userMessage: COVERAGE_BLOCKER_TITLE_KO,
          technicalReason: dataCoverage.failureReasons.join(",") || "coverage insufficient",
          details: { dataCoverage },
        });
      }
      const warmUp = strategy.params.ema_slow ?? 50;
      if (loaded.candles.length === 0) {
        symbolResults.push(
          failedSymbolResult(
            symbol,
            "EMPTY_CANDLES",
            `${symbol} 캔들이 비어 있습니다.`,
          ),
        );
        continue;
      }
      if (dataMode === "binance" && loaded.candles.length <= warmUp) {
        symbolResults.push(
          failedSymbolResult(
            symbol,
            "INSUFFICIENT_CANDLES",
            `${symbol} 캔들 수(${loaded.candles.length})가 지표 워밍업(${warmUp}봉)에 부족합니다.`,
            `candles=${loaded.candles.length} warmUp=${warmUp}`,
          ),
        );
        continue;
      }

      // Base (x1) run for primary symbol result
      const baseMult = multipliers[0] ?? 1;
      const feeRate = config.feeRate * baseMult;
      const slippageRate = config.slippageRate * baseMult;
      const spreadRate = (config.applySpread ? config.spreadRate : 0) * baseMult;

      let resultTrades: BacktestTrade[] = [];
      let resultEquity: number[] = [];
      let resultReport: BacktestReport;

      const def = storedToDefinition(strategy);
      const useEventSequence =
        !!def.eventSequence && validateEventSequence(def.eventSequence).ok;

      if (useEventSequence) {
        const meta = def.metadata ?? {};
        const levParams =
          meta.lev_base != null || meta.use_dynamic_leverage != null
            ? {
                lev_min: meta.lev_min,
                lev_base: meta.lev_base,
                lev_max: meta.lev_max,
                use_dynamic_leverage: meta.use_dynamic_leverage,
              }
            : null;
        const eventInput = {
          def,
          symbol,
          candles: loaded.candles,
          balance: perSymbolBalance,
          feeRate,
          slippageRate,
          costModel: EVENT_SEQUENCE_COST_MODEL_EXECUTION_PRICE_V1,
          applyFunding: config.applyFunding,
          fundingRate: config.fundingRate,
          applySpread: config.applySpread,
          spreadRate,
          params: levParams,
        };
        const es = options.cooperativeCheckpoint
          ? await runEventSequenceBacktestCooperative({
              ...eventInput,
              cooperativeCheckpoint: options.cooperativeCheckpoint,
            })
          : runEventSequenceBacktest(eventInput);
        resultTrades = es.trades;
        resultEquity = es.equityCurve;
        resultReport = buildBacktestReport({
          strategyName: strategyDisplayName(strategy),
          paramsHash: resolveReportStrategyHash(strategy),
          sourceParamsHash: strategy.sourceParamsHash ?? strategy.paramsHash ?? null,
          strategyId: strategy.id,
          sourceStatus: strategy.sourceStatus,
          symbol,
          symbols: [symbol],
          timeframe: config.timeframe,
          fromDate: loaded.actualFirstCandleTime?.slice(0, 10) ?? null,
          toDate: loaded.actualLastCandleTime?.slice(0, 10) ?? null,
          requestedFrom: loaded.requestedFrom,
          requestedTo: loaded.requestedTo,
          actualFirstCandleTime: loaded.actualFirstCandleTime,
          actualLastCandleTime: loaded.actualLastCandleTime,
          candleCount: loaded.candles.length,
          processedCandleCount: loaded.candles.length,
          dataSource: loaded.dataSource,
          startingBalance: perSymbolBalance,
          endingBalance: es.endingBalance,
          equityCurve: es.equityCurve,
          trades: es.trades,
          paramsHashVerified: Boolean(strategy.paramsHash),
          feesApplied: true,
          slippageApplied: true,
          slippageModelVersion: SLIPPAGE_MODEL_EXECUTION_PRICE_V1,
          fundingApplied: config.applyFunding,
          spreadApplied: config.applySpread,
          rejectedSetups: (es.rejectedSetups ?? []).map((r) => ({
            ...r,
            at:
              r.at ??
              (loaded.candles[r.bar]?.openTime != null
                ? new Date(loaded.candles[r.bar]!.openTime).toISOString()
                : null),
          })),
        });
      } else if (strategyKind === "condition_builder") {
        const conditionInput = {
          def,
          symbol,
          candles: loaded.candles,
          balance: perSymbolBalance,
          feeRate,
          slippageRate,
          fundingRate: config.fundingRate,
          applyFunding: config.applyFunding,
          spreadRate,
          applySpread: config.applySpread,
        };
        const cb = options.cooperativeCheckpoint
          ? await runConditionBuilderBacktestCooperative({
              ...conditionInput,
              cooperativeCheckpoint: options.cooperativeCheckpoint,
            })
          : runConditionBuilderBacktest(conditionInput);
        resultTrades = cb.trades;
        resultEquity = cb.equityCurve;
        resultReport = buildBacktestReport({
          strategyName: strategyDisplayName(strategy),
          paramsHash: resolveReportStrategyHash(strategy),
          sourceParamsHash: strategy.sourceParamsHash ?? strategy.paramsHash ?? null,
          strategyId: strategy.id,
          sourceStatus: strategy.sourceStatus,
          symbol,
          symbols: [symbol],
          timeframe: config.timeframe,
          fromDate: loaded.actualFirstCandleTime?.slice(0, 10) ?? null,
          toDate: loaded.actualLastCandleTime?.slice(0, 10) ?? null,
          requestedFrom: loaded.requestedFrom,
          requestedTo: loaded.requestedTo,
          actualFirstCandleTime: loaded.actualFirstCandleTime,
          actualLastCandleTime: loaded.actualLastCandleTime,
          candleCount: loaded.candles.length,
          processedCandleCount: loaded.candles.length,
          dataSource: loaded.dataSource,
          startingBalance: perSymbolBalance,
          endingBalance: cb.endingBalance,
          equityCurve: cb.equityCurve,
          trades: cb.trades,
          paramsHashVerified: Boolean(strategy.paramsHash),
          feesApplied: true,
          slippageApplied: true,
          fundingApplied: config.applyFunding,
          spreadApplied: config.applySpread,
          executionLimitations: cb.executionLimitations,
        });
      } else {
        const effectiveCostGuardK = Number.isFinite(config.costGuardK)
          ? config.costGuardK
          : strategy.params.cost_guard_k;
        const effectiveBaseBalPct =
          config.baseBalPct !== undefined
            ? config.baseBalPct
            : strategy.params.base_bal_pct;
        const effectiveParams = Object.freeze({
          ...strategy.params,
          cost_guard_k: effectiveCostGuardK,
          base_bal_pct: effectiveBaseBalPct,
        });
        const safeInput = {
          symbol,
          candles: loaded.candles,
          params: effectiveParams,
          paramsHash: strategy.paramsHash,
          strategyName: strategyDisplayName(strategy),
          strategyId: strategy.id,
          sourceStatus: strategy.sourceStatus,
          timeframe: config.timeframe,
          balance: perSymbolBalance,
          feeRate,
          slippageRate,
          fundingRate: config.fundingRate,
          applyFunding: config.applyFunding,
          applySpread: config.applySpread,
          spreadRate,
          costGuardK: effectiveCostGuardK,
          dataSource: loaded.dataSource,
          requestedFrom: loaded.requestedFrom,
          requestedTo: loaded.requestedTo,
        };
        const safe = options.cooperativeCheckpoint
          ? await runSafeV44BacktestCooperative({
              ...safeInput,
              cooperativeCheckpoint: options.cooperativeCheckpoint,
            })
          : runSafeV44Backtest(safeInput);
        resultTrades = safe.trades;
        resultEquity = safe.equityCurve;
        resultReport = safe.report;
      }

      // Cost stress for this symbol
      const stress: NonNullable<BacktestReport["costStress"]> = [];
      for (const mult of multipliers) {
        await options.cooperativeCheckpoint?.onBarCheckpoint(0);
        const f = config.feeRate * mult;
        const s = config.slippageRate * mult;
        const sp = (config.applySpread ? config.spreadRate : 0) * mult;
        if (useEventSequence) {
          const meta = def.metadata ?? {};
          const levParams =
            meta.lev_base != null || meta.use_dynamic_leverage != null
              ? {
                  lev_min: meta.lev_min,
                  lev_base: meta.lev_base,
                  lev_max: meta.lev_max,
                  use_dynamic_leverage: meta.use_dynamic_leverage,
                }
              : null;
          const eventInput = {
            def,
            symbol,
            candles: loaded.candles,
            balance: perSymbolBalance,
            feeRate: f,
            slippageRate: s,
            costModel: EVENT_SEQUENCE_COST_MODEL_EXECUTION_PRICE_V1,
            applyFunding: config.applyFunding,
            fundingRate: config.fundingRate,
            applySpread: config.applySpread,
            spreadRate: sp,
            params: levParams,
          };
          const es = options.cooperativeCheckpoint
            ? await runEventSequenceBacktestCooperative({
                ...eventInput,
                cooperativeCheckpoint: options.cooperativeCheckpoint,
              })
            : runEventSequenceBacktest(eventInput);
          const totalReturn =
            perSymbolBalance > 0
              ? (es.endingBalance - perSymbolBalance) / perSymbolBalance
              : 0;
          const performance = summarizeStressMetrics({
            startingBalance: perSymbolBalance,
            endingBalance: es.endingBalance,
            equityCurve: es.equityCurve,
            trades: es.trades,
          });
          stress.push({
            multiplier: mult,
            totalReturn: Number(totalReturn.toFixed(6)),
            mdd: performance.mdd,
            tradeCount: es.trades.length,
            negativeMonths: performance.negativeMonths,
          });
        } else if (strategyKind === "condition_builder") {
          const conditionInput = {
            def,
            symbol,
            candles: loaded.candles,
            balance: perSymbolBalance,
            feeRate: f,
            slippageRate: s,
            fundingRate: config.fundingRate,
            applyFunding: config.applyFunding,
            spreadRate: sp,
            applySpread: config.applySpread,
          };
          const cb = options.cooperativeCheckpoint
            ? await runConditionBuilderBacktestCooperative({
                ...conditionInput,
                cooperativeCheckpoint: options.cooperativeCheckpoint,
              })
            : runConditionBuilderBacktest(conditionInput);
          const totalReturn =
            perSymbolBalance > 0
              ? (cb.endingBalance - perSymbolBalance) / perSymbolBalance
              : 0;
          const performance = summarizeStressMetrics({
            startingBalance: perSymbolBalance,
            endingBalance: cb.endingBalance,
            equityCurve: cb.equityCurve,
            trades: cb.trades,
          });
          stress.push({
            multiplier: mult,
            totalReturn: Number(totalReturn.toFixed(6)),
            mdd: performance.mdd,
            tradeCount: cb.trades.length,
            negativeMonths: performance.negativeMonths,
          });
        } else {
          const effectiveCostGuardK = Number.isFinite(config.costGuardK)
            ? config.costGuardK
            : strategy.params.cost_guard_k;
          const effectiveBaseBalPct =
            config.baseBalPct !== undefined
              ? config.baseBalPct
              : strategy.params.base_bal_pct;
          const effectiveParams = Object.freeze({
            ...strategy.params,
            cost_guard_k: effectiveCostGuardK,
            base_bal_pct: effectiveBaseBalPct,
          });
          const safeInput = {
            symbol,
            candles: loaded.candles,
            params: effectiveParams,
            paramsHash: strategy.paramsHash,
            strategyName: strategyDisplayName(strategy),
            strategyId: strategy.id,
            sourceStatus: strategy.sourceStatus,
            timeframe: config.timeframe,
            balance: perSymbolBalance,
            feeRate: f,
            slippageRate: s,
            fundingRate: config.fundingRate,
            applyFunding: config.applyFunding,
            applySpread: config.applySpread,
            spreadRate: sp,
            costGuardK: effectiveCostGuardK,
            dataSource: loaded.dataSource,
            requestedFrom: loaded.requestedFrom,
            requestedTo: loaded.requestedTo,
          };
          const safe = options.cooperativeCheckpoint
            ? await runSafeV44BacktestCooperative({
                ...safeInput,
                cooperativeCheckpoint: options.cooperativeCheckpoint,
              })
            : runSafeV44Backtest(safeInput);
          stress.push({
            multiplier: mult,
            totalReturn: safe.report.totalReturn,
            mdd: safe.report.mdd,
            tradeCount: safe.report.tradeCount,
            negativeMonths: safe.report.negativeMonths,
            slippageRate: s,
            slippageModelVersion: safe.report.slippageModelVersion,
          });
        }
      }
      const isSafeEngine =
        !useEventSequence && strategyKind !== "condition_builder";
      const stressWithProvenance = stress.map((row) =>
        enrichCostStressRow(row, config, config.costAssumptions),
      );
      resultReport = stampReportCostProvenance({
        report: {
          ...resultReport,
          strategyHash: resolveReportStrategyHash(strategy),
          sourceParamsHash: strategy.sourceParamsHash ?? strategy.paramsHash ?? null,
          costStress: stressWithProvenance,
          dataCoverage,
        },
        config,
        isSafeEngine,
        multipliers,
      });

      const { chartCandles, chartSamplingApplied } = sampleChartCandles(
        loaded.candles,
      );
      symbolResults.push({
        symbol,
        status: resultTrades.length === 0 ? "zero_trades" : "ok",
        report: resultReport,
        trades: resultTrades,
        equityCurve: resultEquity,
        candles: loaded.candles,
        chartCandles,
        chartSamplingApplied,
        processedCandleCount: loaded.candles.length,
      });
    } catch (error) {
      if (
        error instanceof BacktestSnapshotCheckpointError ||
        error instanceof BacktestCancellationError
      ) throw error;
      if (
        error instanceof BacktestPipelineError &&
        error.code === BACKTEST_DATA_COVERAGE_INSUFFICIENT
      ) {
        throw error;
      }
      const code =
        error instanceof BacktestPipelineError
          ? error.code
          : error instanceof HistoricalCandleLoadError
            ? error.code
            : "ENGINE_FAILURE";
      const message =
        error instanceof BacktestPipelineError ||
        error instanceof HistoricalCandleLoadError
          ? error.userMessage
          : error instanceof Error
            ? error.message
            : `${symbol} 백테스트 실패`;
      symbolResults.push(
        failedSymbolResult(
          symbol,
          code,
          message,
          error instanceof Error ? error.message : undefined,
        ),
      );
    }
  }

  const successResults = symbolResults.filter((r) => r.report != null);
  const successSymbols = successResults.map((r) => r.symbol);
  const failedSymbols = symbolResults
    .filter((r) => r.status === "failed")
    .map((r) => r.symbol);

  if (successResults.length === 0) {
    const firstFail = symbolResults[0];
    throw new BacktestPipelineError({
      code: firstFail?.error?.code ?? "ALL_SYMBOLS_FAILED",
      userMessage:
        symbols.length > 1
          ? "선택한 모든 심볼의 백테스트에 실패했습니다."
          : (firstFail?.error?.message ?? "백테스트 실패"),
      technicalReason: failedSymbols.join(","),
      details: {
        requestedSymbols: symbols,
        failedSymbols,
        symbolErrors: symbolResults.map((r) => ({
          symbol: r.symbol,
          error: r.error,
        })),
      },
    });
  }

  // Combined capital-split summary (only when multi-symbol successes)
  let combinedReport: BacktestReport | null = null;
  if (successResults.length >= 2) {
    const allTrades = successResults.flatMap((r) => r.trades);
    const starting = config.balance;
    const ending = successResults.reduce(
      (sum, r) => sum + (r.report?.endingBalance ?? 0),
      0,
    );
    const equityCurve = [starting];
    for (const r of successResults) {
      equityCurve.push(...(r.equityCurve.slice(1) ?? []));
    }
    combinedReport = buildBacktestReport({
      strategyName: strategyDisplayName(strategy),
      paramsHash: resolveReportStrategyHash(strategy),
      sourceParamsHash: strategy.sourceParamsHash ?? strategy.paramsHash ?? null,
      strategyId: strategy.id,
      sourceStatus: strategy.sourceStatus,
      symbol: "MULTI",
      symbols: successSymbols,
      timeframe: config.timeframe,
      requestedFrom: successResults[0].report?.requestedFrom ?? null,
      requestedTo: successResults[0].report?.requestedTo ?? null,
      actualFirstCandleTime:
        successResults[0].report?.actualFirstCandleTime ?? null,
      actualLastCandleTime:
        successResults[0].report?.actualLastCandleTime ?? null,
      candleCount: successResults.reduce(
        (s, r) => s + r.processedCandleCount,
        0,
      ),
      processedCandleCount: successResults.reduce(
        (s, r) => s + r.processedCandleCount,
        0,
      ),
      dataSource: successResults[0].report?.dataSource ?? "binance",
      startingBalance: starting,
      endingBalance: ending,
      equityCurve,
      trades: allTrades,
      paramsHashVerified: Boolean(strategy.paramsHash),
      feesApplied: true,
      slippageApplied: true,
      fundingApplied: config.applyFunding,
      spreadApplied: config.applySpread,
      slippageModelVersion: successResults[0].report?.slippageModelVersion,
      costAssumptions: successResults[0].report?.costAssumptions,
      primaryCostAssumptions: successResults[0].report?.primaryCostAssumptions,
      costStress: successResults[0].report?.costStress,
      executionLimitations: successResults.flatMap(
        (result) => result.report?.executionLimitations ?? [],
      ),
    });
    if (config.costAssumptions) {
      combinedReport = stampReportCostProvenance({
        report: combinedReport,
        config,
        isSafeEngine:
          successResults[0].report?.slippageModelVersion ===
          "execution_price_v1",
        multipliers,
      });
    }
  }

  const primary = successResults[0];
  const report = primary.report!;

  return {
    report,
    trades: primary.trades,
    equityCurve: primary.equityCurve,
    candles: primary.candles,
    chartCandles: primary.chartCandles,
    chartSamplingApplied: primary.chartSamplingApplied,
    processedCandleCount: primary.processedCandleCount,
    symbolResults,
    combinedReport,
    requestedSymbols: symbols,
    successSymbols,
    failedSymbols,
  };
}

export async function runAndSaveBacktest(
  config: BacktestConfig,
  options?: {
    ownerUserId?: string | null;
    agentExecutionRef?: string | null;
    runnerOptions?: BacktestRunnerOptions;
    beforePersist?: () => void | Promise<void>;
  },
) {
  const requestedAt = new Date().toISOString();
  const startedAt = new Date().toISOString();
  const result = await runConfiguredBacktest(config, options?.runnerOptions);
  await options?.beforePersist?.();
  const strategySnapshot = getStrategyById(config.strategyId);
  updateStrategyLastBacktest(config.strategyId, {
    totalReturn: result.report.totalReturn,
    mdd: result.report.mdd,
    trades: result.report.tradeCount,
    winRate: result.report.winRate,
  });
  const saved = saveBacktestResult({
    config,
    report: result.report,
    trades: result.trades,
    strategyId: config.strategyId,
    strategyHash: result.report.strategyHash ?? undefined,
    sourceParamsHash: strategySnapshot?.sourceParamsHash ?? strategySnapshot?.paramsHash ?? null,
    displayAliasSnapshot: strategySnapshot?.displayAlias ?? null,
    displayNameSnapshot: strategySnapshot?.displayName ?? null,
    sourceType: "user_backtest_run",
    status: "completed",
    requestedAt,
    startedAt,
    completedAt: new Date().toISOString(),
    engineVersion: BACKTEST_ENGINE_VERSION,
    dataVersion: result.report.dataSource ?? null,
    hasChartEvidence: true,
    chartEvidenceSchemaVersion: 1,
    ownerUserId: options?.ownerUserId ?? null,
    agentExecutionRef: options?.agentExecutionRef ?? null,
  });
  // Sidecar chart evidence — write only when this execution owns the artifact.
  // Deduplicated runs reuse chartEvidenceRef to the prior identical sidecar.
  if (!saved.chartEvidenceRef || saved.chartEvidenceRef === saved.id) {
    saveChartEvidence({
      runId: saved.id,
      symbol: result.report.symbol ?? config.symbols[0] ?? "BTCUSDT",
      timeframe: config.timeframe,
      dataVersion: result.report.dataSource ?? null,
      actualFirstCandleTime: result.report.actualFirstCandleTime ?? null,
      actualLastCandleTime: result.report.actualLastCandleTime ?? null,
      processedCandleCount:
        result.processedCandleCount ?? result.report.processedCandleCount ?? 0,
      candles: result.chartCandles?.length
        ? result.chartCandles
        : result.candles ?? [],
      equityCurve: result.equityCurve ?? [],
      chartSamplingApplied: Boolean(result.chartSamplingApplied),
    });
  }
  return { ...result, saved };
}
