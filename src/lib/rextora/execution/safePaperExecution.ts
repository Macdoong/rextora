import { recordPaperEntryFromSafe, type SafePaperEntryPayload } from "../tradeLifecycle";
import type { SafeV44SignalResult } from "../signal/safeV44SignalEngine";
import type { RiskEngineResult } from "../risk/safeV44RiskEngine";
import type { EngineResult } from "../types";
import {
  assertPaperStrategyExecutionSupported,
  getExecutablePaperSession,
} from "../paper/paperSessionStore";

export async function executePaperEntryFromSignal(input: {
  signal: SafeV44SignalResult;
  risk: RiskEngineResult;
  strategyName: string;
  paramsHash: string;
  paperSessionId?: string;
  paperStrategyId?: string;
  entrySignalCandleOpenTime?: number;
  entrySignalIntervalMs?: number;
  exactQuantity?: boolean;
  paperStrategyExecutionKind?: "safe_params" | "condition_builder";
}): Promise<EngineResult> {
  if (!input.signal.passed || input.signal.side === "NONE") {
    return { ok: false, mode: "PAPER", serviceState: "paper", message: "유효한 SAFE 신호가 없습니다." };
  }
  const activeSession = getExecutablePaperSession();
  if (!input.paperSessionId || activeSession?.id !== input.paperSessionId) {
    return {
      ok: false,
      mode: "PAPER",
      serviceState: "paper",
      message: "활성 Paper 세션이 아니므로 신규 진입을 차단했습니다.",
    };
  }
  const conditionBuilderCostSnapshot =
    input.paperStrategyExecutionKind === "condition_builder"
      ? activeSession.conditionBuilderCostSnapshot
      : undefined;
  if (
    input.paperStrategyExecutionKind === "condition_builder" &&
    (!conditionBuilderCostSnapshot ||
      activeSession.strategyId !== input.paperStrategyId ||
      conditionBuilderCostSnapshot.strategyId !== input.paperStrategyId ||
      conditionBuilderCostSnapshot.sourceBacktestRunId !== activeSession.backtestRunId)
  ) {
    return {
      ok: false,
      mode: "PAPER",
      serviceState: "paper",
      message: "동일 전략의 검증된 Backtest 비용 스냅샷이 없어 Paper 진입을 차단했습니다.",
    };
  }
  if (input.paperStrategyExecutionKind === "condition_builder") {
    try {
      assertPaperStrategyExecutionSupported(
        input.paperStrategyId ?? "",
        activeSession,
      );
    } catch {
      return {
        ok: false,
        mode: "PAPER",
        serviceState: "paper",
        message: "Paper 진입 직전 Backtest 비용 근거가 바뀌었거나 무효화되어 신규 진입을 차단했습니다.",
      };
    }
  }

  const payload: SafePaperEntryPayload = {
    symbol: input.signal.symbol,
    side: input.signal.side,
    signalType: input.signal.signalType,
    entryReason: input.signal.entryReason,
    score: input.signal.score,
    entryPrice: input.risk.entryPrice,
    stopLoss: input.risk.stopLossPrice,
    takeProfit: input.risk.takeProfitPrice,
    leverage: input.risk.leverage,
    quantity: input.exactQuantity
      ? input.risk.quantity
      : Math.max(input.risk.quantity, 0.001),
    margin: input.risk.marginAmount,
    strategyName: input.strategyName,
    paramsHash: input.paramsHash,
    trailingDistance: input.risk.trailingStopDistance,
    maxHoldBars: input.risk.maxHoldBars,
    paperSessionId: input.paperSessionId,
    paperStrategyId: input.paperStrategyId,
    entrySignalCandleOpenTime: input.entrySignalCandleOpenTime,
    entrySignalIntervalMs: input.entrySignalIntervalMs,
    paperStrategyExecutionKind: input.paperStrategyExecutionKind,
    conditionBuilderCostSnapshot,
  };

  recordPaperEntryFromSafe(payload);
  return {
    ok: true,
    mode: "PAPER",
    serviceState: "paper",
    message: `SAFE PAPER 진입: ${payload.symbol} ${payload.side} (실제 주문 없음)`
  };
}
