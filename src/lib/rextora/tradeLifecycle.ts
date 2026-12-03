import crypto from "node:crypto";
import { recordTradeOutcome as recordLearningTradeOutcome } from "./learningEngine";
import { recordTradeOutcome } from "./riskStateStore";
import {
  appendPaperOrder,
  closePositionById,
  getOpenPositions,
  upsertPosition,
} from "./positionManager";
import { notifyTradeEntry, notifyTradeClosed } from "./telegramOperation";
import { generateAiTradeReport } from "./report/aiTradeReport";
import { buildUnifiedTradeResult } from "./metrics/tradeResult";
import {
  appendUnifiedTradeResult,
  loadUnifiedTradeResults,
} from "./metrics/tradeResultStore";
import {
  applySafePaperSessionCloseAccounting,
  assertPaperStrategyExecutionSupported,
  getPaperSession,
} from "./paper/paperSessionStore";
import type { AiCandidate, OrderRecord, Position, SignalType, TradeDirection } from "./types";
import {
  conditionBuilderPaperCostSnapshotsMatch,
  parseConditionBuilderPaperCostSnapshot,
  settleConditionBuilderPaperTrade,
  type ConditionBuilderPaperCostSnapshot,
} from "./paper/conditionBuilderPaperCostModel";

export interface SafePaperEntryPayload {
  symbol: string;
  side: "LONG" | "SHORT";
  signalType: string;
  entryReason: string;
  score: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  leverage: number;
  quantity: number;
  margin: number;
  strategyName: string;
  paramsHash: string;
  trailingDistance?: number;
  maxHoldBars?: number;
  paperSessionId?: string;
  paperStrategyId?: string;
  entrySignalCandleOpenTime?: number;
  entrySignalIntervalMs?: number;
  paperStrategyExecutionKind?: "safe_params" | "condition_builder";
  conditionBuilderCostSnapshot?: ConditionBuilderPaperCostSnapshot;
}

export interface TradeLifecycleEvent {
  phase: "entry" | "exit" | "blocked";
  symbol: string;
  direction: TradeDirection;
  reason: string;
  pnlPct?: number;
  signalType: SignalType;
}

function paperExitOrder(input: {
  id: string;
  timestamp: string;
  symbol: string;
  side: "Long" | "Short";
  price: number;
}): OrderRecord {
  return {
    id: input.id,
    time: input.timestamp,
    symbol: input.symbol,
    side: input.side,
    type: "청산",
    price: input.price,
    status: "paper",
    mode: "PAPER",
    serviceState: "paper",
  };
}

/**
 * Finish financial close writes after a process loss between trade persistence
 * and position flattening. A persisted stable trade ID is the close commit
 * marker; session accounting and exit-order writes are independently idempotent.
 */
export function recoverPendingPaperPositionClosures(): number {
  const trades = loadUnifiedTradeResults();
  let recovered = 0;
  for (const position of getOpenPositions()) {
    const trade = trades.find(
      (item) =>
        item.id === `safe-close-${position.id}` &&
        item.mode === "PAPER" &&
        item.symbol === position.symbol,
    );
    if (!trade) continue;

    applySafePaperSessionCloseAccounting({
      paperSessionId: position.paperSessionId,
      paperStrategyId: position.paperStrategyId,
      closeId: trade.id,
      realizedNetUsdt: trade.realizedUsdt,
    });
    appendPaperOrder(
      paperExitOrder({
        id: `paper-exit-${position.id}`,
        timestamp: trade.timestamp,
        symbol: position.symbol,
        side: position.side === "Long" ? "Long" : "Short",
        price: trade.exitPrice,
      }),
    );
    if (closePositionById(position.id)) recovered += 1;
  }
  return recovered;
}

export function recordPaperEntryFromSafe(payload: SafePaperEntryPayload): { position: Position; order: OrderRecord } {
  const position: Position = {
    id: `paper-safe-${payload.symbol}-${crypto.randomUUID()}`,
    symbol: payload.symbol,
    side: payload.side === "LONG" ? "Long" : "Short",
    entryPrice: payload.entryPrice,
    currentPrice: payload.entryPrice,
    quantity: payload.quantity,
    leverage: payload.leverage,
    unrealizedPnl: 0,
    margin: payload.margin,
    stopLoss: payload.stopLoss,
    initialStopLoss: payload.stopLoss,
    bestFavorablePrice: payload.entryPrice,
    takeProfit: payload.takeProfit,
    mode: "PAPER",
    serviceState: "paper",
    aiScore: payload.score,
    finalScore: payload.score,
    entrySignalType: payload.side === "LONG" ? "long_candidate" : "short_candidate",
    openedAt: new Date().toISOString(),
    entryReason: payload.entryReason,
    paramsHash: payload.paramsHash,
    strategyName: payload.strategyName,
    trailingDistance: payload.trailingDistance,
    maxHoldBars: payload.maxHoldBars,
    barsHeld: 0,
    paperSessionId: payload.paperSessionId,
    paperStrategyId: payload.paperStrategyId,
    entrySignalCandleOpenTime: payload.entrySignalCandleOpenTime,
    entrySignalIntervalMs: payload.entrySignalIntervalMs,
    paperStrategyExecutionKind: payload.paperStrategyExecutionKind,
    conditionBuilderCostSnapshot: payload.conditionBuilderCostSnapshot,
    lastManagedFinalizedCandleOpenTime: payload.entrySignalCandleOpenTime,
  };
  const order: OrderRecord = {
    id: `paper-order-${crypto.randomUUID()}`,
    time: new Date().toISOString(),
    symbol: payload.symbol,
    side: payload.side === "LONG" ? "Long" : "Short",
    type: "시장가",
    price: payload.entryPrice,
    status: "paper",
    mode: "PAPER",
    serviceState: "paper"
  };
  upsertPosition(position);
  appendPaperOrder(order);
  void notifyTradeEntry({
    symbol: payload.symbol,
    direction: payload.side === "LONG" ? "롱" : "숏",
    entryPrice: payload.entryPrice,
    leverage: payload.leverage,
    mode: "PAPER"
  });
  return { position, order };
}

export function recordPaperEntry(candidate: AiCandidate, price: number): { position: Position; order: OrderRecord } {
  const leverage = candidate.leverage ?? 2;
  const position: Position = {
    id: `paper-${candidate.symbol}-${crypto.randomUUID()}`,
    symbol: candidate.symbol,
    side: candidate.direction === "롱" ? "Long" : "Short",
    entryPrice: price,
    currentPrice: price,
    quantity: 1,
    leverage,
    unrealizedPnl: 0,
    margin: price,
    stopLoss: candidate.direction === "롱" ? price * 0.995 : price * 1.005,
    takeProfit: candidate.direction === "롱" ? price * 1.01 : price * 0.99,
    mode: "PAPER",
    serviceState: "paper",
    aiScore: candidate.aiScore,
    finalScore: candidate.finalScore,
    entrySignalType: candidate.signalType,
    openedAt: new Date().toISOString()
  };
  const order: OrderRecord = {
    id: `paper-order-${crypto.randomUUID()}`,
    time: new Date().toISOString(),
    symbol: candidate.symbol,
    side: candidate.direction === "롱" ? "Long" : "Short",
    type: "시장가",
    price,
    status: "paper",
    mode: "PAPER",
    serviceState: "paper"
  };
  upsertPosition(position);
  appendPaperOrder(order);
  void notifyTradeEntry({
    symbol: candidate.symbol,
    direction: candidate.direction,
    entryPrice: price,
    leverage,
    mode: "PAPER"
  });
  return { position, order };
}

export function recordPaperExit(symbol: string, exitPrice: number, exitReason: string): TradeLifecycleEvent | null {
  const closed = getOpenPositions().find((position) => position.symbol === symbol);
  if (!closed) return null;
  const direction: TradeDirection = closed.side === "Short" ? "숏" : "롱";
  const tradeSide = closed.side === "Short" ? "SHORT" : "LONG";

  const hasConditionBuilderSnapshot = closed.conditionBuilderCostSnapshot != null;
  const conditionBuilderSnapshot = hasConditionBuilderSnapshot
    ? parseConditionBuilderPaperCostSnapshot(closed.conditionBuilderCostSnapshot)
    : null;
  if (hasConditionBuilderSnapshot && !conditionBuilderSnapshot) {
    throw new Error("CONDITION_BUILDER_PAPER_COST_SNAPSHOT_INVALID");
  }
  if (closed.paperStrategyExecutionKind === "condition_builder" && conditionBuilderSnapshot) {
    const session = closed.paperSessionId
      ? getPaperSession(closed.paperSessionId)
      : null;
    try {
      if (!session || !closed.paperStrategyId) {
        throw new Error("CONDITION_BUILDER_PAPER_SESSION_MISSING");
      }
      assertPaperStrategyExecutionSupported(closed.paperStrategyId, session);
    } catch {
      throw new Error("CONDITION_BUILDER_PAPER_COST_EVIDENCE_UNAVAILABLE");
    }
    if (
      session.strategyId !== closed.paperStrategyId ||
      session.strategyHash !== conditionBuilderSnapshot.strategyHash ||
      !conditionBuilderPaperCostSnapshotsMatch(
        session.conditionBuilderCostSnapshot,
        conditionBuilderSnapshot,
      )
    ) {
      throw new Error("CONDITION_BUILDER_PAPER_POSITION_COST_SNAPSHOT_MISMATCH");
    }
  }
  const candidateResult =
    closed.paperStrategyExecutionKind === "condition_builder" && conditionBuilderSnapshot
      ? settleConditionBuilderPaperTrade({
          position: closed,
          exitPrice,
          exitReason,
          snapshot: conditionBuilderSnapshot,
        })
      : buildUnifiedTradeResult({
    id: `safe-close-${closed.id}`,
    symbol,
    side: tradeSide,
    strategyId: closed.strategyName ?? closed.paperStrategyId ?? "unknown",
    entryPrice: closed.entryPrice,
    exitPrice,
    quantity: closed.quantity,
    leverage: closed.leverage || 1,
    exitReason,
    mode: "PAPER",
    openedAt: closed.openedAt,
    paperSessionId: closed.paperSessionId,
    stopLossPrice: Number.isFinite(closed.initialStopLoss)
      ? closed.initialStopLoss
      : closed.stopLoss,
    takeProfitPrice: closed.takeProfit
  });
  // Persist the deterministic settlement before mutating the open position.
  // If a later write is interrupted, the next Paper pass can repair the rest.
  const unified = appendUnifiedTradeResult(candidateResult);

  applySafePaperSessionCloseAccounting({
    paperSessionId: closed.paperSessionId,
    paperStrategyId: closed.paperStrategyId,
    closeId: unified.id,
    realizedNetUsdt: unified.realizedUsdt,
  });

  const pnlPct = unified.netPct;

  appendPaperOrder(
    paperExitOrder({
      id: `paper-exit-${closed.id}`,
      timestamp: unified.timestamp,
      symbol,
      side: closed.side === "Long" ? "Long" : "Short",
      price: unified.exitPrice,
    }),
  );
  closePositionById(closed.id);

  recordLearningTradeOutcome({
    mode: "PAPER",
    symbol,
    side: direction,
    signalType: closed.entrySignalType ?? "long_candidate",
    aiScore: closed.aiScore ?? 0,
    finalScore: closed.finalScore ?? closed.aiScore ?? 0,
    leverage: closed.leverage,
    entryPrice: closed.entryPrice,
    exitPrice,
    realizedPnl: unified.realizedUsdt,
    realizedPnlPct: pnlPct,
    result: unified.netPnl > 0 ? "win" : unified.netPnl < 0 ? "loss" : "flat",
    exitReason: exitReason.includes("손절") ? "stop_loss" : exitReason.includes("익절") ? "take_profit" : "manual",
    timestamp: unified.timestamp
  });
  recordTradeOutcome(pnlPct);

  void notifyTradeClosed({
    symbol,
    direction,
    pnlPct,
    exitReason,
    mode: "PAPER"
  });

  generateAiTradeReport({
    symbol,
    side: direction,
    signalType: closed.entrySignalType,
    entryReason: closed.entryReason,
    exitReason,
    entryPrice: closed.entryPrice,
    exitPrice,
    leverage: closed.leverage,
    realizedPnlPct: pnlPct,
    paramsHash: closed.paramsHash,
    mode: "PAPER"
  });

  return { phase: "exit", symbol, direction, reason: exitReason, pnlPct, signalType: "long_candidate" };
}

export function recordBlockedCandidate(candidate: AiCandidate): TradeLifecycleEvent {
  return {
    phase: "blocked",
    symbol: candidate.symbol,
    direction: candidate.direction,
    reason: candidate.blockReason ?? candidate.status,
    signalType: candidate.signalType
  };
}
