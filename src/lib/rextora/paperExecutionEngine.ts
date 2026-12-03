import { botStatusSeed, riskStatusSeed } from "./seedData";
import { canUsePaperMode } from "./safety";
import { NO_PAPER_STRATEGY } from "./strategy/retiredSafeBaseline";
import { saveBotMode } from "./localStore";
import { appendPaperOrder, cancelPendingOrders, closeAllPositions, getOpenPositions, getPaperOrderHistory, upsertPosition } from "./positionManager";
import {
  closeEventSequencePaperPosition,
  EVENT_SEQUENCE_PAPER_EMERGENCY_CLOSE,
  EVENT_SEQUENCE_PAPER_MANUAL_CLOSE,
  isEventSequencePaperPosition,
  isEventSequencePaperOwned,
} from "./paper/paperEventSequenceLifecycle";
import { recordPaperEntry, recordPaperExit } from "./tradeLifecycle";
import { getTopCandidates } from "./aiRanker";
import { getFreshMarketPrices, getStoredMarketCoins } from "./marketDataStore";
import { computeUnrealizedMetrics } from "./metrics/tradeResult";
import type { BotStatus, EngineResult, OrderRecord, Position, Strategy, AiCandidate } from "./types";
import type { StoredStrategyV1 } from "./strategy/definition/bridge";
import { loadOhlcvCandles } from "./data/candleLoader";
import {
  elapsedFinalizedBars,
  latestFinalizedCandle,
} from "./data/candleTime";
import { resolveTimeframe } from "./data/timeframes";
import type { OhlcvCandle } from "./data/ohlcvTypes";
import { getStrategyById } from "./strategy/strategyStore";
import { storedToDefinition } from "./strategy/definition/bridge";
import { resolveConditionBuilderCandleExit } from "./strategy/conditionBuilderExit";

export interface ManagePaperPositionsOptions {
  nowMs?: number;
  isExecutionCurrent?: () => boolean;
  /** Restrict execution to positions owned by this persisted Paper session. */
  paperSessionId?: string;
  conditionBuilderCandlesBySymbol?: Record<
    string,
    {
      candles: OhlcvCandle[];
      intervalMs: number;
      source: "binance" | "synthetic";
    }
  >;
  latestFinalizedBySymbol?: Record<
    string,
    { openTime: number; intervalMs: number }
  >;
}

async function resolveLatestFinalizedOpenTime(
  symbol: string,
  intervalMs: number,
  nowMs: number,
): Promise<{ openTime: number; intervalMs: number } | null> {
  const interval =
    intervalMs === 60_000
      ? "1m"
      : intervalMs === 180_000
        ? "3m"
        : intervalMs === 300_000
          ? "5m"
          : intervalMs === 3_600_000
            ? "1h"
            : "15m";
  const spec = resolveTimeframe(interval);
  const { candles } = await loadOhlcvCandles(symbol, {
    interval: spec.binanceInterval,
    limit: 8,
    allowSynthetic: false,
  });
  const latest = latestFinalizedCandle(candles, nowMs, spec.intervalMs);
  return latest
    ? { openTime: latest.candle.openTime, intervalMs: spec.intervalMs }
    : null;
}

function resolveSafePaperBarsHeld(
  position: Position,
  latest: { openTime: number; intervalMs: number } | null,
): { barsHeld: number; lastManaged?: number; canApplyMaxHold: boolean } {
  const entryOpen = position.entrySignalCandleOpenTime;
  const intervalMs = position.entrySignalIntervalMs;
  if (
    typeof entryOpen !== "number" ||
    !Number.isFinite(entryOpen) ||
    typeof intervalMs !== "number" ||
    intervalMs <= 0
  ) {
    return {
      barsHeld: position.barsHeld ?? 0,
      lastManaged: position.lastManagedFinalizedCandleOpenTime,
      canApplyMaxHold: false,
    };
  }
  if (!latest) {
    return {
      barsHeld: position.barsHeld ?? 0,
      lastManaged: position.lastManagedFinalizedCandleOpenTime,
      canApplyMaxHold: false,
    };
  }
  return {
    barsHeld: elapsedFinalizedBars(entryOpen, latest.openTime, latest.intervalMs || intervalMs),
    lastManaged: latest.openTime,
    canApplyMaxHold: true,
  };
}

function resolveMarketPrice(symbol: string, fallback = 100): number {
  const coin = getStoredMarketCoins().find((c) => c.symbol === symbol);
  return coin?.price && coin.price > 0 ? coin.price : fallback;
}

function resolveFreshPaperMarketPrice(symbol: string): number | null {
  return getFreshMarketPrices().get(symbol) ?? null;
}

let botStatus: BotStatus = { ...botStatusSeed };
let orders: OrderRecord[] = getPaperOrderHistory();

export function getPaperBotStatus(): BotStatus {
  return botStatus;
}

export function getPaperOrders(): OrderRecord[] {
  return orders.length ? orders : getPaperOrderHistory();
}

export function getPaperPosition(): Position | null {
  const open = getOpenPositions();
  if (open.length > 0) return open[0];
  return null;
}

export async function startPaperBot(strategy?: Strategy | StoredStrategyV1): Promise<EngineResult> {
  if (!strategy) {
    return { ok: false, mode: "PAPER", serviceState: "paper", message: NO_PAPER_STRATEGY };
  }
  if (!canUsePaperMode(strategy, riskStatusSeed)) {
    return { ok: false, mode: "PAPER", serviceState: "paper", message: "PAPER 모드 시작 조건을 만족하지 못했습니다." };
  }
  saveBotMode("PAPER");
  botStatus = { ...botStatus, running: true, mode: "PAPER", state: "감시 중", lastHeartbeat: new Date().toISOString(), serviceState: "paper" };
  return { ok: true, mode: "PAPER", serviceState: "paper", message: "PAPER 모의 감시가 시작되었습니다. 실제 주문은 전송되지 않습니다." };
}

export async function stopPaperBot(): Promise<EngineResult> {
  botStatus = { ...botStatus, running: false, state: "대기", lastHeartbeat: new Date().toISOString() };
  return { ok: true, mode: "PAPER", serviceState: "paper", message: "PAPER 모의 감시가 중지되었습니다." };
}

export async function restartPaperBot(strategy?: Strategy | StoredStrategyV1): Promise<EngineResult> {
  await stopPaperBot();
  return startPaperBot(strategy);
}

export async function executePaperEntry(symbolOrCandidate?: string | AiCandidate): Promise<EngineResult> {
  const candidate =
    typeof symbolOrCandidate === "object" && symbolOrCandidate
      ? symbolOrCandidate
      : getTopCandidates(5).find((c) => c.symbol === symbolOrCandidate) ?? getTopCandidates(1)[0];
  if (!candidate || candidate.status !== "진입 가능") {
    return { ok: false, mode: "PAPER", serviceState: "paper", message: "진입 가능한 PAPER 후보가 없습니다." };
  }
  const price = resolveMarketPrice(candidate.symbol);
  const { order } = recordPaperEntry(candidate, price);
  orders = [order, ...orders];
  return { ok: true, mode: "PAPER", serviceState: "paper", message: `PAPER 모의 진입이 기록되었습니다: ${candidate.symbol}. 실제 주문은 전송되지 않습니다.` };
}

export async function executePaperExit(symbol?: string): Promise<EngineResult> {
  const target = symbol ?? getPaperPosition()?.symbol;
  if (!target) {
    return { ok: false, mode: "PAPER", serviceState: "paper", message: "청산할 PAPER 포지션이 없습니다." };
  }
  const exitPrice = resolveMarketPrice(target, 101);
  const owned = getOpenPositions().find((p) => p.symbol === target);
  if (owned && isEventSequencePaperPosition(owned)) {
    if (!isEventSequencePaperOwned(owned)) {
      return { ok: false, mode: "PAPER", serviceState: "paper", message: "PAPER 청산 복구가 진행 중입니다." };
    }
    const trade = closeEventSequencePaperPosition({
      position: owned,
      rawExitPrice: exitPrice,
      exitReason: EVENT_SEQUENCE_PAPER_MANUAL_CLOSE,
    });
    if (!trade) {
      return { ok: false, mode: "PAPER", serviceState: "paper", message: "청산할 PAPER 포지션이 없습니다." };
    }
    return { ok: true, mode: "PAPER", serviceState: "paper", message: `PAPER 모의 청산이 기록되었습니다: ${target}. 실제 주문은 전송되지 않습니다.` };
  }
  const event = recordPaperExit(target, exitPrice, "수동 청산");
  if (!event) return { ok: false, mode: "PAPER", serviceState: "paper", message: "청산할 PAPER 포지션이 없습니다." };
  return { ok: true, mode: "PAPER", serviceState: "paper", message: `PAPER 모의 청산이 기록되었습니다: ${target}. 실제 주문은 전송되지 않습니다.` };
}

/**
 * Paper risk engine step: updates prices for open paper positions and closes
 * them when the simulated stop-loss, take-profit, trailing stop, or max-hold is reached.
 * No real orders are placed.
 */
export async function managePaperPositions(
  options?: ManagePaperPositionsOptions,
): Promise<{ checked: number; closed: number }> {
  const sessionScopedPositions = options?.paperSessionId
    ? getOpenPositions().filter(
        (position) => position.paperSessionId === options.paperSessionId,
      )
    : getOpenPositions();
  const open = sessionScopedPositions;
  let closed = 0;
  const nowMs = options?.nowMs ?? Date.now();

  for (const position of open) {
    if (options?.isExecutionCurrent && !options.isExecutionCurrent()) {
      return { checked: open.length, closed };
    }
    if (isEventSequencePaperPosition(position)) continue;
    if (isEventSequencePaperOwned(position)) continue;
    const conditionBuilderStrategy = position.paperStrategyId
      ? getStrategyById(position.paperStrategyId)
      : null;
    const conditionBuilderPosition =
      position.paperStrategyExecutionKind === "condition_builder" ||
      conditionBuilderStrategy?.strategyType === "condition_builder";
    if (conditionBuilderPosition) {
      // A condition-builder position must never fall through to the legacy SAFE
      // ticker-price manager. If its canonical definition is unavailable, fail
      // closed and leave the position untouched for explicit recovery.
      if (
        !conditionBuilderStrategy ||
        conditionBuilderStrategy.strategyType !== "condition_builder" ||
        !conditionBuilderStrategy.definition
      ) {
        continue;
      }
      const market = options?.conditionBuilderCandlesBySymbol?.[position.symbol];
      if (!market || market.source !== "binance" || market.intervalMs <= 0) {
        continue;
      }
      const finalized = latestFinalizedCandle(
        market.candles,
        nowMs,
        market.intervalMs,
      );
      const entryOpen = position.entrySignalCandleOpenTime;
      const lastManaged =
        position.lastManagedFinalizedCandleOpenTime ?? entryOpen;
      if (
        !finalized ||
        typeof entryOpen !== "number" ||
        typeof lastManaged !== "number" ||
        !Number.isFinite(entryOpen) ||
        !Number.isFinite(lastManaged)
      ) {
        continue;
      }

      const def = storedToDefinition(conditionBuilderStrategy);
      let stopLoss = position.stopLoss;
      let bestFavorablePrice =
        position.bestFavorablePrice ?? position.entryPrice;
      let barsHeld = position.barsHeld ?? 0;
      let currentPrice = position.currentPrice;
      let lastProcessed = lastManaged;
      let realizedExit: { price: number; reason: string } | null = null;
      const firstNew = market.candles.findIndex(
        (candle) => candle.openTime > lastManaged,
      );
      if (firstNew < 0 || firstNew > finalized.index) continue;

      for (let index = firstNew; index <= finalized.index; index += 1) {
        const candle = market.candles[index];
        if (candle.openTime !== lastProcessed + market.intervalMs) break;
        const holdBars = elapsedFinalizedBars(
          entryOpen,
          candle.openTime,
          market.intervalMs,
        );
        const decision = resolveConditionBuilderCandleExit({
          def,
          position: {
            side: position.side === "Long" ? "LONG" : "SHORT",
            initialStopLoss: position.initialStopLoss ?? position.stopLoss,
            stopLoss,
            takeProfit: position.takeProfit,
            trailingDistance: position.trailingDistance ?? 0,
            bestFavorablePrice,
          },
          candlesThroughBar: market.candles.slice(0, index + 1),
          barIndex: index,
          holdBars,
        });
        stopLoss = decision.stopLoss;
        bestFavorablePrice = decision.bestFavorablePrice;
        barsHeld = holdBars;
        currentPrice = decision.exitPrice ?? candle.close;
        lastProcessed = candle.openTime;
        if (decision.exitPrice != null && decision.exitReason) {
          realizedExit = {
            price: decision.exitPrice,
            reason:
              decision.exitReason === "take_profit"
                ? "익절"
                : decision.exitReason === "trailing_stop"
                  ? "트레일링 손절"
                  : decision.exitReason === "stop_loss"
                    ? "손절"
                    : decision.exitReason === "max_hold"
                      ? "최대 보유 청산"
                      : "조건 청산",
          };
          break;
        }
      }

      if (lastProcessed > lastManaged) {
        const unrealizedPnl = computeUnrealizedMetrics(
          position.side === "Long" ? "LONG" : "SHORT",
          position.entryPrice,
          currentPrice,
          position.quantity,
        ).unrealizedPnl;
        upsertPosition({
          ...position,
          currentPrice,
          unrealizedPnl,
          stopLoss,
          bestFavorablePrice,
          barsHeld,
          lastManagedFinalizedCandleOpenTime: lastProcessed,
        });
      }
      if (realizedExit) {
        recordPaperExit(
          position.symbol,
          realizedExit.price,
          realizedExit.reason,
        );
        closed += 1;
      }
      continue;
    }

    // Never persist PnL, trigger exits, or advance a Paper mark from mock or
    // stale market data. The runtime surfaces the unavailable-market blocker.
    const price = resolveFreshPaperMarketPrice(position.symbol);
    if (price == null) continue;

    const isLong = position.side === "Long";
    const side = isLong ? "LONG" : "SHORT";
    const unrealizedPnl = computeUnrealizedMetrics(side, position.entryPrice, price, position.quantity).unrealizedPnl;

    let latest =
      options?.latestFinalizedBySymbol?.[position.symbol] ?? null;
    if (
      !latest &&
      typeof position.entrySignalCandleOpenTime === "number" &&
      typeof position.entrySignalIntervalMs === "number"
    ) {
      latest = await resolveLatestFinalizedOpenTime(
        position.symbol,
        position.entrySignalIntervalMs,
        nowMs,
      );
      if (options?.isExecutionCurrent && !options.isExecutionCurrent()) {
        return { checked: open.length, closed };
      }
    }
    const held = resolveSafePaperBarsHeld(position, latest);
    const barsHeld = held.barsHeld;

    let stopLoss = position.stopLoss;
    if (position.trailingDistance && position.trailingDistance > 0) {
      if (isLong) stopLoss = Math.max(stopLoss, price - position.trailingDistance);
      else stopLoss = Math.min(stopLoss, price + position.trailingDistance);
    }

    upsertPosition({
      ...position,
      currentPrice: price,
      unrealizedPnl,
      stopLoss,
      barsHeld,
      lastManagedFinalizedCandleOpenTime: held.lastManaged,
    });

    const hitTakeProfit = position.takeProfit > 0 && (isLong ? price >= position.takeProfit : price <= position.takeProfit);
    const hitStopLoss = stopLoss > 0 && (isLong ? price <= stopLoss : price >= stopLoss);
    const hitMaxHold =
      held.canApplyMaxHold &&
      position.maxHoldBars != null &&
      barsHeld >= position.maxHoldBars;

    if (hitTakeProfit) {
      recordPaperExit(position.symbol, price, "익절");
      closed += 1;
    } else if (hitStopLoss) {
      recordPaperExit(position.symbol, price, position.trailingDistance ? "트레일링 손절" : "손절");
      closed += 1;
    } else if (hitMaxHold) {
      recordPaperExit(position.symbol, price, "최대 보유 청산");
      closed += 1;
    }
  }

  return { checked: open.length, closed };
}

export async function closePaperPosition(): Promise<EngineResult> {
  return executePaperExit();
}

export async function cancelPaperOrders(): Promise<EngineResult> {
  orders = cancelPendingOrders();
  return { ok: true, mode: "PAPER", serviceState: "paper", message: "PAPER 미체결 주문 취소가 모의 기록되었습니다." };
}

export function simulateOrder(order: Partial<OrderRecord> = {}): OrderRecord {
  const next: OrderRecord = {
    id: `paper-${Date.now()}`,
    time: new Date().toISOString(),
    symbol: "BTCUSDT",
    side: "Long",
    type: "시장가",
    price: 100,
    status: "paper",
    mode: "PAPER",
    serviceState: "paper",
    ...order
  };
  orders = appendPaperOrder(next);
  return next;
}

export async function emergencyStopPaper(): Promise<EngineResult> {
  for (const position of getOpenPositions()) {
    if (!isEventSequencePaperOwned(position)) continue;
    closeEventSequencePaperPosition({
      position,
      rawExitPrice: resolveMarketPrice(position.symbol, position.currentPrice),
      exitReason: EVENT_SEQUENCE_PAPER_EMERGENCY_CLOSE,
    });
  }
  closeAllPositions();
  await cancelPaperOrders();
  await stopPaperBot();
  return { ok: true, mode: "PAPER", serviceState: "paper", message: "PAPER 긴급 중지가 기록되었습니다." };
}

// Legacy aliases
export const simulateSignal = () => ({ ok: true, signal: "EMA20 재돌파", serviceState: "simulated" as const, message: "PAPER 신호가 모의 생성되었습니다." });
export const simulatePosition = getPaperPosition;
