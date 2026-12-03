/**
 * Paper scan loop — executes the paperActive strategy identity.
 * SAFE is only used when it is the selected paperActive strategy.
 */

import { computeIndicators } from "../indicator/indicatorEngine";
import {
  evaluateSafeV44Signal,
  type SafeV44SignalResult,
} from "../signal/safeV44SignalEngine";
import { evaluateCostGuard } from "../cost/costGuard";
import {
  calculateSafeV44Risk,
  type RiskEngineResult,
} from "../risk/safeV44RiskEngine";
import { loadOhlcvCandles } from "../data/candleLoader";
import { getWatchedSymbols } from "../marketWatcherService";
import { getOpenPositions } from "../positionManager";
import { executePaperEntryFromSignal } from "../execution/safePaperExecution";
import { managePaperPositions } from "../paperExecutionEngine";
import { recoverPendingPaperPositionClosures } from "../tradeLifecycle";
import {
  manageEventSequencePaperPositions,
  openEventSequencePaperPosition,
  recoverPendingEventSequencePaperSettlements,
} from "../paper/paperEventSequenceLifecycle";
import {
  isSameEventSequencePaperDecisionCandle,
  markEventSequencePaperDecisionEvaluated,
  resetEventSequencePaperDecisionRuntimeForTests,
  selectEventSequencePaperDecisionCandle,
} from "../paper/paperEventSequenceDecisionCandle";
import { resolveTimeframe, isSupportedTimeframe } from "../data/timeframes";
import {
  lastEntryBarIndexFromCandleTimes,
  latestFinalizedCandle,
} from "../data/candleTime";
import { getAccountState } from "../accountStateStore";
import type { SafeV44Params } from "../strategy/strategyTypes";
import { storedToDefinition } from "../strategy/definition/bridge";
import {
  evaluateBuilderSignal,
  getUnavailableBuilderContextReasons,
} from "../strategy/conditions/evaluator";
import { buildConditionTimeframeSeries } from "../strategy/conditions/multiTimeframe";
import {
  calculateConditionBuilderRisk,
  conditionBuilderAtrAt,
} from "../strategy/conditionBuilderRisk";
import { evaluateEventSequencePaperSignal } from "../strategy/eventSequenceBacktest";
import { getEventSequenceMinimumHistoryBars } from "../strategy/eventSequenceHistoryRequirement";
import { reconcileEventSequencePaperAccountState } from "../paper/paperEventSequenceAccountReconcile";
import { reconcilePaperAccountState } from "../paper/paperAccountReconcile";
import {
  assertPaperStrategyIntegrity,
  resolvePaperExecutionStrategy,
} from "./paperStrategyResolver";
import {
  getExecutablePaperSession,
  paperSessionCapitalUsdt,
  tryRecordPaperSessionSignalEvaluation,
  assertPaperStrategyExecutionSupported,
} from "../paper/paperSessionStore";
import { resolvePaperExecutionSymbols } from "../paper/paperExecutionSymbols";
import { getRextoraSettings } from "../settings/settingsService";
import {
  PAPER_COST_MODEL_UNRESOLVED,
  resolvePaperEventSequenceCostModel,
} from "../paper/paperEventSequenceCostModel";

export type SafePaperObserveCode =
  | "WAITING_FOR_FINALIZED_CANDLE"
  | "SAME_FINALIZED_CANDLE"
  | "COOLDOWN"
  | "VALID_SIGNAL"
  | "NORMAL_REJECTION"
  | "MARKET_CONTEXT_UNAVAILABLE"
  | "POSITION_OPEN"
  | "WARMUP"
  | "COST_BLOCKED"
  | "ENTRY_BLOCKED"
  | "POSITION_LIMIT";

export interface SafeScanSnapshot {
  symbol: string;
  signal: SafeV44SignalResult;
  status: "진입" | "관측" | "차단" | "보유중";
  reason: string;
  observeCode?: SafePaperObserveCode;
  contextLimitations?: string[];
  strategyId?: string;
  strategyHash?: string;
}

export interface SafePaperScanResult {
  scanned: number;
  entries: number;
  signals: SafeScanSnapshot[];
  strategyId: string;
  paramsHash: string;
  strategyHash: string;
  blocked?: true;
  blockReason?: string;
  blockCode?: string;
}

let lastEntryBars = new Map<string, number>();
const lastEntryFinalizedOpenTime = new Map<string, number>();
const lastEvaluatedFinalizedOpenTime = new Map<string, number>();
let lastSignals: SafeScanSnapshot[] = [];

export function resetSafePaperCandleRuntimeForTests(): void {
  lastEntryBars.clear();
  lastEntryFinalizedOpenTime.clear();
  lastEvaluatedFinalizedOpenTime.clear();
  lastSignals = [];
  resetEventSequencePaperDecisionRuntimeForTests();
}

function safePaperEvalKey(input: {
  sessionId?: string | null;
  strategyId: string;
  symbol: string;
  interval: string;
}): string {
  return `${input.sessionId ?? "none"}:${input.strategyId}:${input.symbol}:${input.interval}`;
}

function resolveSafePaperTimeframe(timeframe: string | undefined): {
  interval: string;
  intervalMs: number;
} {
  const id = timeframe && isSupportedTimeframe(timeframe) ? timeframe : "15m";
  const spec = resolveTimeframe(id);
  return { interval: spec.binanceInterval, intervalMs: spec.intervalMs };
}

export function getLastSafeSignals(limit = 30): SafeScanSnapshot[] {
  return lastSignals.slice(0, limit);
}

function noneSignal(
  symbol: string,
  paramsHash: string,
  rejectReason: string,
): SafeV44SignalResult {
  return {
    symbol,
    side: "NONE",
    signalType: "none",
    passed: false,
    score: 0,
    entryReason: "",
    rejectReason,
    indicators: null,
    paramsHash,
    cooldownActive: false,
    inRange: false,
  };
}

/**
 * Deterministic paper scan for the executable Paper session strategy.
 * Blocked when session is paused/ready/pending. Registry paperActive is
 * fallback only when no current session exists.
 */
export async function runSafePaperScanLoop(options?: {
  maxSymbols?: number;
  maxNewEntries?: number;
  nowMs?: number;
  isExecutionCurrent?: () => boolean;
}): Promise<SafePaperScanResult> {
  const isExecutionCurrent = options?.isExecutionCurrent ?? (() => true);
  if (!isExecutionCurrent()) {
    return { scanned: 0, entries: 0, signals: [], strategyId: "", paramsHash: "", strategyHash: "" };
  }
  recoverPendingPaperPositionClosures();
  let resolved;
  try {
    resolved = resolvePaperExecutionStrategy();
  } catch (err) {
    const message = err instanceof Error ? err.message : "paper execution blocked";
    lastSignals = [];
    return {
      scanned: 0,
      entries: 0,
      signals: [],
      strategyId: "",
      paramsHash: "",
      strategyHash: "",
      blocked: true,
      blockReason: message,
      blockCode: "PAPER_STRATEGY_RESOLUTION_FAILED",
    };
  }
  assertPaperStrategyIntegrity(resolved);
  const cancelledResult = () => ({
    scanned: 0,
    entries: 0,
    signals: [],
    strategyId: resolved.strategyId,
    paramsHash: resolved.paramsHash,
    strategyHash: resolved.strategyHash,
  });
  if (resolved.sessionId) {
    try {
      const { recordPaperHeartbeat } = await import("../paper/paperSessionService");
      if (!isExecutionCurrent()) return cancelledResult();
      recordPaperHeartbeat(resolved.sessionId);
    } catch {
      // Heartbeat is best-effort.
    }
  }
  const {
    strategy,
    paramsHash,
    strategyHash,
    strategyId,
    name,
    executionKind,
  } = resolved;

  const paperSession = getExecutablePaperSession();
  const recordSignalEvaluation = (
    symbol: string,
    timeframe: string,
    candleOpenTime: number,
    passed: boolean,
  ) => {
    if (!paperSession?.id) return false;
    const result = tryRecordPaperSessionSignalEvaluation({
      paperSessionId: paperSession.id,
      strategyId,
      strategyHash,
      symbol,
      timeframe,
      candleOpenTime,
      passed,
      marketDataSource: "binance",
    });
    if (!result.session) {
      throw new Error("Paper evaluation evidence could not be bound to the active session strategy.");
    }
    return result.recorded;
  };
  const requiresSessionAccountReconciliation = Boolean(resolved.sessionId);
  let paperAccountReconciliation = requiresSessionAccountReconciliation
    ? reconcilePaperAccountState()
    : null;
  if (executionKind === "event_sequence") {
    recoverPendingEventSequencePaperSettlements();
    reconcileEventSequencePaperAccountState();
  }
  const esCost = resolvePaperEventSequenceCostModel({
    strategy,
    session: paperSession,
  });

  const maxSymbols = options?.maxSymbols ?? 40;
  const maxNewEntries = options?.maxNewEntries ?? 2;
  let allowedSymbols: string[] | undefined;
  try {
    const allowed = getRextoraSettings().market.allowedSymbols;
    if (Array.isArray(allowed) && allowed.length > 0) {
      allowedSymbols = allowed;
    }
  } catch {
    allowedSymbols = undefined;
  }
  const resolvedSymbols = resolvePaperExecutionSymbols({
    strategy,
    session: paperSession,
    watchedSymbols: getWatchedSymbols(),
    allowedSymbols,
  });
  const symbols = resolvedSymbols.symbols.slice(0, maxSymbols);
  const openPositions = getOpenPositions();
  const open = resolved.sessionId
    ? openPositions.filter(
        (position) => position.paperSessionId === resolved.sessionId,
      )
    : openPositions;
  const openSymbols = new Set(open.map((p) => p.symbol));
  const balance = paperSession
    ? paperSessionCapitalUsdt(paperSession)
    : getAccountState().availableBalanceUsdt || 10_000;
  const params = strategy.params as SafeV44Params;

  const signals: SafeScanSnapshot[] = [];
  let entries = 0;

  const conditionBuilderCandlesBySymbol: NonNullable<
    Parameters<typeof managePaperPositions>[0]
  >["conditionBuilderCandlesBySymbol"] = {};
  if (
    executionKind === "condition_builder" &&
    strategy.definition &&
    open.some((position) => position.paperStrategyId === strategyId)
  ) {
    const paperTf = resolveSafePaperTimeframe(strategy.timeframe);
    const def = storedToDefinition(strategy);
    const candleLimit = Math.min(
      1_500,
      Math.max(250, def.risk.maxHoldBars + 50),
    );
    const openSymbolsForStrategy = [
      ...new Set(
        open
          .filter((position) => position.paperStrategyId === strategyId)
          .map((position) => position.symbol),
      ),
    ];
    for (const symbol of openSymbolsForStrategy) {
      if (!isExecutionCurrent()) return cancelledResult();
      const market = await loadOhlcvCandles(symbol, {
        interval: paperTf.interval,
        limit: candleLimit,
        allowSynthetic: false,
      });
      if (!isExecutionCurrent()) return cancelledResult();
      conditionBuilderCandlesBySymbol[symbol] = {
        candles: market.candles,
        intervalMs: paperTf.intervalMs,
        source: market.source,
      };
    }
  }

  await managePaperPositions({
    nowMs: options?.nowMs,
    paperSessionId: resolved.sessionId ?? undefined,
    conditionBuilderCandlesBySymbol,
    isExecutionCurrent,
  });
  if (!isExecutionCurrent()) return cancelledResult();
  await manageEventSequencePaperPositions({
    paperSessionId: resolved.sessionId ?? undefined,
    isExecutionCurrent,
    loadCandles: async (symbol) => {
      const { candles } = await loadOhlcvCandles(symbol, {
        limit: 250,
        allowSynthetic: false,
      });
      return candles;
    },
  });
  if (!isExecutionCurrent()) return cancelledResult();

  // Position closes may have advanced the persisted session equity. Rebuild
  // runtime-only balances again before any new entry can be sized.
  if (requiresSessionAccountReconciliation) {
    paperAccountReconciliation = reconcilePaperAccountState();
    if (!paperAccountReconciliation.applied) {
      const reason =
        "활성 Paper 세션의 계정 잔액을 확인할 수 없어 신규 진입을 차단했습니다.";
      lastSignals = symbols.map((symbol) => ({
        symbol: symbol || "—",
        signal: noneSignal(symbol || "—", paramsHash, reason),
        status: "차단",
        reason,
        observeCode: "ENTRY_BLOCKED",
        strategyId,
        strategyHash,
      }));
      return {
        scanned: 0,
        entries: 0,
        signals: lastSignals,
        strategyId,
        paramsHash,
        strategyHash,
        ...( {
          blocked: true,
          blockReason: reason,
          blockCode: "PAPER_SESSION_ACCOUNT_UNAVAILABLE",
        } as object ),
      } as {
        scanned: number;
        entries: number;
        signals: SafeScanSnapshot[];
        strategyId: string;
        paramsHash: string;
        strategyHash: string;
      };
    }
  }

  // Continue managing any already-open positions above, but only allow new
  // condition-builder exposure when its persisted session can be revalidated
  // against the owner-linked completed Backtest cost contract.
  if (executionKind === "condition_builder" && options?.maxNewEntries !== 0) {
    try {
      assertPaperStrategyExecutionSupported(strategyId, paperSession ?? undefined);
    } catch (error) {
      const reason = error instanceof Error
        ? error.message
        : "조건 빌더 Paper 비용 근거를 확인할 수 없어 신규 진입을 차단했습니다.";
      lastSignals = symbols.map((symbol) => ({
        symbol: symbol || "—",
        signal: noneSignal(symbol || "—", paramsHash, reason),
        status: "차단",
        reason,
        observeCode: "COST_BLOCKED",
        strategyId,
        strategyHash,
      }));
      return {
        scanned: 0,
        entries: 0,
        signals: lastSignals,
        strategyId,
        paramsHash,
        strategyHash,
        ...( {
          blocked: true,
          blockReason: reason,
          blockCode: "CONDITION_BUILDER_PAPER_COST_EVIDENCE_INVALID",
        } as object ),
      } as {
        scanned: number;
        entries: number;
        signals: SafeScanSnapshot[];
        strategyId: string;
        paramsHash: string;
        strategyHash: string;
      };
    }
  }

  if (
    executionKind === "event_sequence" &&
    esCost.status === "unresolved"
  ) {
    const blocked = symbols.slice(0, Math.min(symbols.length, 1)).map((symbol) => ({
      symbol: symbol || "—",
      signal: noneSignal(
        symbol || "—",
        paramsHash,
        esCost.reason,
      ),
      status: "차단" as const,
      reason: esCost.operatorLabel,
      strategyId,
      strategyHash,
    }));
    lastSignals = blocked;
    return {
      scanned: 0,
      entries: 0,
      signals: lastSignals,
      strategyId,
      paramsHash,
      strategyHash,
      ...( {
        blocked: true,
        blockReason: esCost.reason,
        blockCode: PAPER_COST_MODEL_UNRESOLVED,
      } as object ),
    } as {
      scanned: number;
      entries: number;
      signals: SafeScanSnapshot[];
      strategyId: string;
      paramsHash: string;
      strategyHash: string;
    };
  }

  for (const symbol of symbols) {
    if (!isExecutionCurrent()) return cancelledResult();
    if (openSymbols.has(symbol)) {
      signals.push({
        symbol,
        signal: noneSignal(symbol, paramsHash, "이미 포지션 보유"),
        status: "보유중",
        reason: "이미 포지션 보유",
        observeCode: "POSITION_OPEN",
        strategyId,
        strategyHash,
      });
      continue;
    }

    const warmUp =
      executionKind === "event_sequence" && strategy.definition
        ? getEventSequenceMinimumHistoryBars(storedToDefinition(strategy))
        : Math.max(50, Number(params.ema_slow ?? 50) + 5);
    const paperTf = resolveSafePaperTimeframe(strategy.timeframe);
    const market = await loadOhlcvCandles(symbol, {
      interval: paperTf.interval,
      limit: Math.max(250, warmUp + 50),
      allowSynthetic: false,
    });
    if (!isExecutionCurrent()) return cancelledResult();
    const { candles } = market;
    if (market.source !== "binance" || candles.length === 0) {
      const reason = "실제 거래소 캔들을 확인할 수 없어 Paper 평가를 차단했습니다.";
      signals.push({
        symbol,
        signal: noneSignal(symbol, paramsHash, reason),
        status: "차단",
        reason,
        observeCode: "MARKET_CONTEXT_UNAVAILABLE",
        strategyId,
        strategyHash,
      });
      continue;
    }
    if (candles.length < warmUp) {
      signals.push({
        symbol,
        signal: noneSignal(symbol, paramsHash, "캔들 부족"),
        status: "차단",
        reason: "캔들 부족",
        observeCode: "WARMUP",
        strategyId,
        strategyHash,
      });
      continue;
    }

    let signal: SafeV44SignalResult;
    let contextLimitations: string[] = [];
    let patternFillPrice: number | null = null;
    let safeFinalizedOpenTime: number | null = null;
    let safeEvalKey: string | null = null;
    let safeIntervalMs: number | null = null;
    let evaluationRecorded = true;

    if (executionKind === "condition_builder" && strategy.definition) {
      const def = storedToDefinition(strategy);
      const nowMs = options?.nowMs ?? Date.now();
      const finalized = latestFinalizedCandle(candles, nowMs, paperTf.intervalMs);
      if (!finalized) {
        signals.push({
          symbol,
          signal: noneSignal(symbol, paramsHash, "확정 봉 대기"),
          status: "관측",
          reason: "확정 봉 대기",
          observeCode: "WAITING_FOR_FINALIZED_CANDLE",
          strategyId,
          strategyHash,
        });
        continue;
      }
      const evalKey = safePaperEvalKey({
        sessionId: paperSession?.id,
        strategyId,
        symbol,
        interval: paperTf.interval,
      });
      if (lastEvaluatedFinalizedOpenTime.get(evalKey) === finalized.candle.openTime) {
        signals.push({
          symbol,
          signal: noneSignal(symbol, paramsHash, "동일 확정 봉"),
          status: "관측",
          reason: "동일 확정 봉",
          observeCode: "SAME_FINALIZED_CANDLE",
          strategyId,
          strategyHash,
        });
        continue;
      }
      const decisionCandles = candles.slice(0, finalized.index + 1);
      const bar = decisionCandles.length - 1;
      const evalContext = {
        candles: decisionCandles,
        bar,
        timeframe: paperTf.interval,
        baseTimeframe: paperTf.interval,
        baseBarIndex: bar,
        conditionTimeframeSeries: buildConditionTimeframeSeries(
          decisionCandles,
          paperTf.interval,
        ),
      };
      contextLimitations = getUnavailableBuilderContextReasons(def, evalContext);
      const built = evaluateBuilderSignal(def, evalContext);
      const side =
        built === "LONG" || built === "SHORT" ? built : "NONE";
      const series = computeIndicators(decisionCandles, params);
      const ind = series.snapshots[bar] ?? null;
      const canonicalAtr = conditionBuilderAtrAt(decisionCandles, bar);
      signal = {
        symbol,
        side,
        signalType:
          side === "LONG"
            ? "trend_long"
            : side === "SHORT"
              ? "trend_short"
              : "none",
        passed: side !== "NONE",
        score: side !== "NONE" ? 1 : 0,
        entryReason: side !== "NONE" ? `조건 빌더 ${side}` : "",
        rejectReason:
          side !== "NONE"
            ? null
            : contextLimitations.length
              ? `필요한 시장 데이터가 없어 일부 조건을 평가하지 못했습니다: ${contextLimitations.join(" ")}`
              : "조건 미충족",
        indicators: ind
          ? {
              ...ind,
              atr: canonicalAtr,
              atrPct: ind.close > 0 ? canonicalAtr / ind.close : 0,
            }
          : null,
        paramsHash,
        cooldownActive: false,
        inRange: false,
      };
      evaluationRecorded = recordSignalEvaluation(
        symbol,
        paperTf.interval,
        finalized.candle.openTime,
        signal.passed,
      );
      lastEvaluatedFinalizedOpenTime.set(evalKey, finalized.candle.openTime);
      safeFinalizedOpenTime = finalized.candle.openTime;
      safeEvalKey = evalKey;
      safeIntervalMs = paperTf.intervalMs;
    } else if (executionKind === "event_sequence" && strategy.definition) {
      const def = storedToDefinition(strategy);
      const tf =
        strategy.timeframe === "1m" ||
        strategy.timeframe === "3m" ||
        strategy.timeframe === "5m" ||
        strategy.timeframe === "15m" ||
        strategy.timeframe === "1h"
          ? strategy.timeframe
          : "15m";
      const intervalMs = resolveTimeframe(tf).intervalMs;
      const nowMs = options?.nowMs ?? Date.now();
      const decision = selectEventSequencePaperDecisionCandle({
        candles,
        nowMs,
        intervalMs,
      });
      if (!decision) {
        signals.push({
          symbol,
          signal: noneSignal(symbol, paramsHash, "확정 봉 대기"),
          status: "관측",
          reason: "확정 봉 대기",
          observeCode: "WAITING_FOR_FINALIZED_CANDLE",
          strategyId,
          strategyHash,
        });
        continue;
      }
      const esEvalScope = {
        sessionId: paperSession?.id,
        strategyId,
        symbol,
        intervalMs,
      };
      if (
        isSameEventSequencePaperDecisionCandle(esEvalScope, decision.openTime)
      ) {
        signals.push({
          symbol,
          signal: noneSignal(symbol, paramsHash, "동일 확정 봉"),
          status: "관측",
          reason: "동일 확정 봉",
          observeCode: "SAME_FINALIZED_CANDLE",
          strategyId,
          strategyHash,
        });
        continue;
      }
      const last = decision.candle;
      const es = evaluateEventSequencePaperSignal({
        def,
        symbol,
        candles: decision.candles,
        costModel: esCost.costModel,
        feeRate: esCost.costAssumptions.feeRate,
        slippageRate: esCost.costAssumptions.slippageRate,
        applyFunding: esCost.costAssumptions.applyFunding,
        fundingRate: esCost.costAssumptions.fundingRate,
        applySpread: esCost.costAssumptions.applySpread,
        spreadRate: esCost.costAssumptions.spreadRate,
      });
      const series = computeIndicators(decision.candles, params);
      const bar = decision.index;
      const ind = series.snapshots[decision.candles.length - 1] ?? null;
      signal = {
        symbol,
        side: es.side,
        signalType:
          es.side === "LONG"
            ? "trend_long"
            : es.side === "SHORT"
              ? "trend_short"
              : "none",
        passed: es.passed,
        score: es.passed ? 1 : 0,
        entryReason: es.reason,
        rejectReason: es.rejectReason,
        indicators: ind,
        paramsHash,
        cooldownActive: false,
        inRange: false,
      };
      evaluationRecorded = recordSignalEvaluation(symbol, tf, decision.openTime, signal.passed);
      markEventSequencePaperDecisionEvaluated(esEvalScope, decision.openTime);
      if (signal.passed && !evaluationRecorded) {
        signals.push({
          symbol,
          signal,
          status: "관측",
          reason: "다른 실행이 이미 기록한 확정 봉입니다.",
          observeCode: "SAME_FINALIZED_CANDLE",
          strategyId,
          strategyHash,
        });
        continue;
      }
      if (!es.passed || es.side === "NONE" || es.entryPrice == null) {
        signals.push({
          symbol,
          signal,
          status: "관측",
          reason: es.rejectReason ?? "조건 미충족",
          observeCode: "NORMAL_REJECTION",
          strategyId,
          strategyHash,
        });
        continue;
      }
      if (entries < maxNewEntries && open.length + entries < 5) {
        if (!isExecutionCurrent()) return cancelledResult();
        if (!paperSession?.id || !strategyId) {
          signals.push({
            symbol,
            signal: {
              ...signal,
              passed: false,
              rejectReason: "OWNERSHIP_AUTHORITY_NOT_AVAILABLE",
            },
            status: "차단",
            reason: "OWNERSHIP_AUTHORITY_NOT_AVAILABLE",
            observeCode: "NORMAL_REJECTION",
            strategyId,
            strategyHash,
          });
          continue;
        }
        openEventSequencePaperPosition({
          symbol,
          strategyId,
          paperSessionId: paperSession.id,
          paperStrategyId: strategyId,
          strategyName: name,
          paramsHash,
          def,
          side: es.side,
          rawEntryPrice: es.rawEntryPrice ?? es.entryPrice,
          executionEntryPrice: es.entryPrice,
          stopPrice: es.stopPrice ?? es.entryPrice,
          targetPrice: es.targetPrice ?? es.entryPrice,
          entryCandleOpenTime: es.entryCandleOpenTime ?? last.openTime,
          maxHoldBars: es.maxHoldBars ?? def.risk.maxHoldBars,
          invalidateRule: es.invalidateRule ?? "close_beyond_zone",
          geo: {
            patternType: es.patternType ?? "order_block",
            zoneHigh: es.zoneHigh ?? es.entryPrice,
            zoneLow: es.zoneLow ?? es.entryPrice,
            creationBar: es.creationBar ?? es.entryBar ?? bar,
          },
          costModel: es.costModel,
          costAssumptions: esCost.costAssumptions,
          rankingCompatibilityGroup:
            strategy.executionProvenance?.rankingCompatibilityGroup,
          timeframe: tf,
          leverage: es.leverage ?? undefined,
        });
        entries += 1;
        lastEntryBars.set(symbol, bar);
        signals.push({
          symbol,
          signal,
          status: "진입",
          reason: signal.entryReason,
          observeCode: "VALID_SIGNAL",
          strategyId,
          strategyHash,
        });
        continue;
      }
      signals.push({
        symbol,
        signal,
        status: "관측",
        reason: "포지션 한도 — 신호만 기록",
        observeCode: "POSITION_LIMIT",
        strategyId,
        strategyHash,
      });
      continue;
    } else {
      // safe_params only — never substitute SAFE when another kind was selected
      const nowMs = options?.nowMs ?? Date.now();
      const finalized = latestFinalizedCandle(candles, nowMs, paperTf.intervalMs);
      if (!finalized) {
        signals.push({
          symbol,
          signal: noneSignal(symbol, paramsHash, "확정 봉 대기"),
          status: "관측",
          reason: "확정 봉 대기",
          observeCode: "WAITING_FOR_FINALIZED_CANDLE",
          strategyId,
          strategyHash,
        });
        continue;
      }

      const evalKey = safePaperEvalKey({
        sessionId: paperSession?.id,
        strategyId,
        symbol,
        interval: paperTf.interval,
      });
      if (lastEvaluatedFinalizedOpenTime.get(evalKey) === finalized.candle.openTime) {
        signals.push({
          symbol,
          signal: noneSignal(symbol, paramsHash, "동일 확정 봉"),
          status: "관측",
          reason: "동일 확정 봉",
          observeCode: "SAME_FINALIZED_CANDLE",
          strategyId,
          strategyHash,
        });
        continue;
      }

      const series = computeIndicators(candles, params);
      signal = evaluateSafeV44Signal({
        symbol,
        series,
        params,
        paramsHash,
        barIndex: finalized.index,
        lastEntryBarIndex: lastEntryBarIndexFromCandleTimes({
          finalizedIndex: finalized.index,
          finalizedOpenTime: finalized.candle.openTime,
          lastEntryOpenTime: lastEntryFinalizedOpenTime.get(evalKey) ?? null,
          intervalMs: paperTf.intervalMs,
        }),
      });
      evaluationRecorded = recordSignalEvaluation(
        symbol,
        paperTf.interval,
        finalized.candle.openTime,
        signal.passed,
      );
      lastEvaluatedFinalizedOpenTime.set(evalKey, finalized.candle.openTime);
      safeFinalizedOpenTime = finalized.candle.openTime;
      safeEvalKey = evalKey;
      safeIntervalMs = paperTf.intervalMs;
    }

    if (signal.passed && !evaluationRecorded) {
      signals.push({
        symbol,
        signal,
        status: "관측",
        reason: "다른 실행이 이미 기록한 확정 봉입니다.",
        observeCode: "SAME_FINALIZED_CANDLE",
        strategyId,
        strategyHash,
      });
      continue;
    }

    if (!signal.passed || signal.side === "NONE" || !signal.indicators) {
      const cooldown =
        signal.cooldownActive ||
        (signal.rejectReason ?? "").startsWith("쿨다운");
      signals.push({
        symbol,
        signal,
        status: "관측",
        reason: signal.rejectReason ?? "조건 미충족",
        observeCode: contextLimitations.length
          ? "MARKET_CONTEXT_UNAVAILABLE"
          : cooldown
            ? "COOLDOWN"
            : "NORMAL_REJECTION",
        contextLimitations: contextLimitations.length ? contextLimitations : undefined,
        strategyId,
        strategyHash,
      });
      continue;
    }

    const entryPrice =
      patternFillPrice != null && Number.isFinite(patternFillPrice)
        ? patternFillPrice
        : signal.indicators.close;
    const risk: RiskEngineResult =
      executionKind === "condition_builder" && strategy.definition
        ? calculateConditionBuilderRisk({
            def: storedToDefinition(strategy),
            entryPrice,
            atr: signal.indicators.atr,
            side: signal.side,
            balance,
          })
        : calculateSafeV44Risk({
            entryPrice,
            atr: signal.indicators.atr,
            atrPct: signal.indicators.atrPct,
            side: signal.side,
            signalType: signal.signalType,
            balance,
            params,
          });

    const cost =
      executionKind === "event_sequence" || executionKind === "condition_builder"
        ? { passed: true, reason: "" }
        : evaluateCostGuard({
            entryPrice: risk.entryPrice,
            takeProfitPrice: risk.takeProfitPrice,
            side: signal.side,
            atr: signal.indicators.atr,
            params,
          });

    if (!cost.passed) {
      signals.push({
        symbol,
        signal: { ...signal, passed: false, rejectReason: cost.reason },
        status: "차단",
        reason: cost.reason,
        observeCode: "COST_BLOCKED",
        strategyId,
        strategyHash,
        contextLimitations: contextLimitations.length ? contextLimitations : undefined,
      });
      continue;
    }

    if (entries < maxNewEntries && open.length + entries < 5) {
      if (!isExecutionCurrent()) return cancelledResult();
      const result = await executePaperEntryFromSignal({
        signal,
        risk,
        strategyName: name,
        paramsHash,
        paperSessionId: paperSession?.id,
        paperStrategyId: strategyId,
        entrySignalCandleOpenTime: safeFinalizedOpenTime ?? undefined,
        entrySignalIntervalMs: safeIntervalMs ?? undefined,
        exactQuantity: executionKind === "condition_builder",
        paperStrategyExecutionKind:
          executionKind === "condition_builder"
            ? "condition_builder"
            : "safe_params",
      });
      if (result.ok) {
        entries += 1;
        lastEntryBars.set(symbol, signal.indicators.barIndex);
        if (safeEvalKey && safeFinalizedOpenTime != null) {
          lastEntryFinalizedOpenTime.set(safeEvalKey, safeFinalizedOpenTime);
        }
        signals.push({
          symbol,
          signal,
          status: "진입",
          reason: signal.entryReason,
          observeCode: "VALID_SIGNAL",
          contextLimitations: contextLimitations.length ? contextLimitations : undefined,
          strategyId,
          strategyHash,
        });
        continue;
      }
      signals.push({
        symbol,
        signal,
        status: "차단",
        reason: result.message,
        observeCode: "ENTRY_BLOCKED",
        strategyId,
        strategyHash,
        contextLimitations: contextLimitations.length ? contextLimitations : undefined,
      });
      continue;
    }

    signals.push({
      symbol,
      signal,
      status: "관측",
      reason: "포지션 한도 — 신호만 기록",
      observeCode: "POSITION_LIMIT",
      strategyId,
      strategyHash,
      contextLimitations: contextLimitations.length ? contextLimitations : undefined,
    });
  }

  lastSignals = signals
    .filter((s) => s.status === "진입" || s.signal.passed || s.status === "보유중")
    .concat(signals.filter((s) => s.status === "관측" || s.status === "차단"))
    .slice(0, 50);

  return {
    scanned: symbols.length,
    entries,
    signals: lastSignals,
    strategyId,
    paramsHash,
    strategyHash,
  };
}

/** Explicit alias for lifecycle naming. */
export const runPaperScanLoop = runSafePaperScanLoop;
