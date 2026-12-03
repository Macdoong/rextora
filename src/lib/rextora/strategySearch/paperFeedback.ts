/**
 * Paper-trading feedback for follow-up Strategy Search.
 * Uses only verified available metrics — marks unavailable fields explicitly.
 */

import { getConfig } from "../config";
import { classifyPaperHeartbeatFreshness } from "../paper/paperHeartbeatFreshness";
import {
  buildPaperBacktestComparison,
  type PaperBacktestComparison,
  type PaperFeedbackCode,
} from "../paper/paperBacktestComparison";

export const PAPER_FEEDBACK_VERSION = 1 as const;

export interface PaperFeedback {
  version: typeof PAPER_FEEDBACK_VERSION;
  strategyId: string;
  strategyName: string;
  createdAt: string;
  backtestWindow: {
    from: string | null;
    to: string | null;
    available: boolean;
  };
  paperMetrics: {
    realizedPnl: number | null;
    unrealizedPnl: number | null;
    tradeCount: number | null;
    signalCount: number | null;
    evaluationCount: number | null;
    evaluationCoverageAvailable: boolean;
    available: boolean;
  };
  deviations: Array<{
    key: string;
    labelKo: string;
    available: boolean;
    noteKo: string;
    measured?: number | null;
    expected?: number | null;
  }>;
  comparison: PaperBacktestComparison | null;
  feedbackCodes: PaperFeedbackCode[];
  identifiedWeaknessesKo: string[];
  recommendedAdjustmentsKo: string[];
  /**
   * Blocks using this sample to widen or tighten strategy conditions.
   * Zero completed trades block entry widening only. Failed, risk-halted,
   * replaced, unclassified stops, a delayed or invalid active-monitoring
   * heartbeat, and unverified market/position data block every
   * performance-based change.
   */
  performanceAdjustmentBlocked:
    | null
    | "zero_completed_trades"
    | "session_failed"
    | "risk_halt"
    | "unverified_stop"
    | "monitoring_interrupted"
    | "data_warning";
}

export function buildPaperFeedback(input: {
  strategyId: string;
  strategyName: string;
  strategyHash?: string;
  paperSessionId?: string | null;
  backtestResultId?: string | null;
  paperRealizedPnl?: number | null;
  paperUnrealizedPnl?: number | null;
  paperTradeCount?: number | null;
  paperSignalCount?: number | null;
  paperEvaluationCount?: number | null;
  paperReturnPct?: number | null;
  paperMdd?: number | null;
  paperFeeUsdt?: number | null;
  paperSlippageUsdt?: number | null;
  paperWinRate?: number | null;
  backtestFrom?: string | null;
  backtestTo?: string | null;
  expectedTrades?: number | null;
  expectedSignalCount?: number | null;
  expectedReturnPct?: number | null;
  expectedMdd?: number | null;
  expectedFeeUsdt?: number | null;
  expectedSlippageUsdt?: number | null;
  expectedWinRate?: number | null;
  paperOperational?: {
    status: "pending_approval" | "ready" | "active" | "paused" | "risk_halted" | "stopped" | "failed";
    heartbeatAt?: string | null;
    failureRecorded?: boolean;
    stopReasonCategory?: "risk_halt" | "failed" | "operator_stop" | "replaced" | "other" | null;
  } | null;
  paperDataWarning?:
    | "market_data_unavailable"
    | "position_data_unavailable"
    | "invalid_position_mark"
    | null;
}): PaperFeedback {
  const paperAvailable =
    input.paperRealizedPnl != null ||
    input.paperUnrealizedPnl != null ||
    input.paperTradeCount != null ||
    input.paperSignalCount != null ||
    input.paperEvaluationCount != null;

  const comparison = buildPaperBacktestComparison({
    strategyId: input.strategyId,
    strategyHash: input.strategyHash ?? "",
    paperSessionId: input.paperSessionId,
    backtestResultId: input.backtestResultId,
    expectedSignalCount: input.expectedSignalCount,
    actualSignalCount: input.paperSignalCount,
    expectedTrades: input.expectedTrades,
    actualTrades: input.paperTradeCount,
    expectedReturnPct: input.expectedReturnPct,
    actualReturnPct: input.paperReturnPct,
    expectedWinRate: input.expectedWinRate,
    actualWinRate: input.paperWinRate,
    expectedMdd: input.expectedMdd,
    actualMdd: input.paperMdd,
    expectedFeeUsdt: input.expectedFeeUsdt,
    actualFeeUsdt: input.paperFeeUsdt,
    expectedSlippageUsdt: input.expectedSlippageUsdt,
    actualSlippageUsdt: input.paperSlippageUsdt,
  });

  const weaknesses: string[] = [...comparison.notesKo];
  const adjustments: string[] = [];
  const heartbeatState = input.paperOperational?.status === "active" && input.paperOperational.heartbeatAt
    ? classifyPaperHeartbeatFreshness({
        heartbeatAt: input.paperOperational.heartbeatAt,
        expectedIntervalMs: getConfig().market.scanIntervalMs,
      }).state
    : null;
  const operationalBlock =
    input.paperOperational?.status === "failed" ||
    input.paperOperational?.stopReasonCategory === "failed"
      ? "session_failed"
      : input.paperOperational?.status === "risk_halted" ||
          input.paperOperational?.stopReasonCategory === "risk_halt"
        ? "risk_halt"
        : input.paperOperational?.stopReasonCategory === "replaced" ||
            input.paperOperational?.stopReasonCategory === "other"
          ? "unverified_stop"
          : heartbeatState === "delayed" || heartbeatState === "invalid"
            ? "monitoring_interrupted"
            : null;
  const dataWarning =
    input.paperDataWarning === "market_data_unavailable" ||
    input.paperDataWarning === "position_data_unavailable" ||
    input.paperDataWarning === "invalid_position_mark"
      ? input.paperDataWarning
      : null;
  const performanceAdjustmentBlocked =
    operationalBlock ??
    (dataWarning ? "data_warning" : null) ??
    (input.paperTradeCount === 0 ? "zero_completed_trades" : null);
  if (operationalBlock === "session_failed") {
    weaknesses.push("모의 매매 세션이 실패 상태로 저장되어 있습니다.");
    adjustments.push(
      "실패 세션의 거래 수로 진입 조건이나 손절을 바꾸지 마세요. 원인 확인 후 완료된 관측으로 다시 평가하세요.",
    );
  } else if (operationalBlock === "risk_halt") {
    weaknesses.push("모의 매매가 위험 중단 상태입니다.");
    adjustments.push(
      "위험 중단 세션의 수치로 조건을 완화하거나 강화하지 마세요. 중단 사유를 확인한 뒤 다시 평가하세요.",
    );
  } else if (operationalBlock === "unverified_stop") {
    const replaced = input.paperOperational?.stopReasonCategory === "replaced";
    weaknesses.push(
      replaced
        ? "모의 매매 세션이 다른 세션으로 교체되어 있습니다."
        : "모의 매매 중단 사유가 확인되지 않습니다.",
    );
    adjustments.push(
      replaced
        ? "교체된 세션의 수치로 조건을 완화하거나 강화하지 마세요. 현재 세션의 완료된 관측으로 다시 평가하세요."
        : "중단 사유가 확인되지 않은 세션의 수치로 조건을 바꾸지 마세요. 저장된 중단 사유를 확인한 뒤 다시 평가하세요.",
    );
  } else if (operationalBlock === "monitoring_interrupted") {
    weaknesses.push("활성 모의 매매의 모니터링 갱신이 지연되었거나 시각이 올바르지 않습니다.");
    adjustments.push(
      "모니터링이 복구되기 전에는 이 세션의 수치로 조건을 바꾸지 마세요. 갱신이 확인된 뒤 다시 평가하세요.",
    );
  } else if (dataWarning) {
    weaknesses.push(
      dataWarning === "market_data_unavailable"
        ? "실제 최신 시장 가격이 없습니다."
        : dataWarning === "position_data_unavailable"
          ? "포지션 기록을 확인할 수 없습니다."
          : "저장 포지션 가격 근거를 검증할 수 없습니다.",
    );
    adjustments.push(
      "시장 데이터 또는 포지션 표시가 확인되기 전에는 조건을 바꾸지 마세요. 데이터가 복구된 뒤 다시 평가하세요.",
    );
  } else if (!paperAvailable) {
    weaknesses.push("모의 매매 성과 데이터가 아직 충분하지 않습니다.");
    adjustments.push("모의 매매를 더 운영한 뒤 재탐색하세요.");
  } else {
    if ((input.paperRealizedPnl ?? 0) < 0) {
      weaknesses.push("모의 매매 실현 손익이 음수입니다.");
    }
    if (comparison.feedbackCodes.includes("paper_trade_count_low")) {
      if (input.paperTradeCount === 0) {
        const hasEvaluationCoverage = input.paperEvaluationCount != null;
        if (hasEvaluationCoverage && input.paperSignalCount === 0) {
          adjustments.push(
            `Paper ${input.paperEvaluationCount}회 평가에서 신호가 0회입니다. 조건을 바꾸지 말고 관측 구간과 시장 데이터 범위를 확인한 뒤 재평가하세요.`,
          );
        } else if (input.paperSignalCount != null && input.paperSignalCount > 0) {
          adjustments.push(
            `Paper 신호 ${input.paperSignalCount}회가 기록됐지만 완료 거래는 0건입니다. 조건을 완화하지 말고 신호와 실행 차이를 확인한 뒤 재평가하세요.`,
          );
        } else {
          adjustments.push(
            "Paper 거래가 0건이므로 조건을 완화하지 말고, 실제 신호와 실행 차이를 확인한 뒤 재평가하세요.",
          );
        }
      } else {
        adjustments.push("진입 확인을 완화한 재탐색을 권장합니다.");
      }
    }
    if (comparison.feedbackCodes.includes("paper_trade_count_high")) {
      adjustments.push("확인 엄격도·쿨다운을 강화한 재탐색을 권장합니다.");
    }
    if (comparison.feedbackCodes.includes("paper_drawdown_high")) {
      adjustments.push("추세 필터·손절 범위를 강화한 재탐색을 권장합니다.");
    }
  }

  const deviations = [
    {
      key: "trade_count",
      labelKo: "거래 수 편차",
      available:
        comparison.expectedTrades != null && comparison.actualTrades != null,
      noteKo:
        comparison.expectedTrades != null && comparison.actualTrades != null
          ? `기대 ${comparison.expectedTrades} · 실제 ${comparison.actualTrades}`
          : "백테스트 기대 거래 수 또는 모의 거래 수가 없습니다.",
      measured: comparison.actualTrades,
      expected: comparison.expectedTrades,
    },
    {
      key: "signal_count",
      labelKo: "신호 수 편차",
      available:
        comparison.expectedSignalCount != null &&
        comparison.actualSignalCount != null,
      noteKo:
        comparison.missedSignals != null
          ? `누락 신호 ${comparison.missedSignals}`
          : "신호 비교 데이터가 없습니다.",
      measured: comparison.actualSignalCount,
      expected: comparison.expectedSignalCount,
    },
    {
      key: "return_difference",
      labelKo: "수익률 편차",
      available: comparison.returnDifference != null,
      noteKo:
        comparison.returnDifference != null
          ? `모의−백테스트 ${comparison.returnDifference.toFixed(4)}`
          : "수익률 비교 데이터가 없습니다.",
      measured: input.paperReturnPct ?? null,
      expected: input.expectedReturnPct ?? null,
    },
    {
      key: "drawdown_difference",
      labelKo: "낙폭 편차",
      available: comparison.drawdownDifference != null,
      noteKo:
        comparison.drawdownDifference != null
          ? `모의 MDD − 백테스트 MDD ${comparison.drawdownDifference.toFixed(4)}`
          : "낙폭 비교 데이터가 없습니다.",
      measured: input.paperMdd ?? null,
      expected: input.expectedMdd ?? null,
    },
    {
      key: "fee_difference",
      labelKo: "수수료 편차",
      available: comparison.feeDifference != null,
      noteKo:
        comparison.feeDifference != null
          ? `수수료 차이 ${comparison.feeDifference.toFixed(4)} USDT`
          : "수수료 비교 데이터가 없습니다.",
      measured: input.paperFeeUsdt ?? null,
      expected: input.expectedFeeUsdt ?? null,
    },
    {
      key: "slippage_difference",
      labelKo: "슬리피지 편차",
      available: comparison.slippageDifference != null,
      noteKo:
        comparison.slippageDifference != null
          ? `슬리피지 차이 ${comparison.slippageDifference.toFixed(4)} USDT`
          : "슬리피지 비교 데이터가 없습니다.",
      measured: input.paperSlippageUsdt ?? null,
      expected: input.expectedSlippageUsdt ?? null,
    },
  ];

  return {
    version: PAPER_FEEDBACK_VERSION,
    strategyId: input.strategyId,
    strategyName: input.strategyName,
    createdAt: new Date().toISOString(),
    backtestWindow: {
      from: input.backtestFrom ?? null,
      to: input.backtestTo ?? null,
      available: Boolean(input.backtestFrom || input.backtestTo),
    },
    paperMetrics: {
      realizedPnl: input.paperRealizedPnl ?? null,
      unrealizedPnl: input.paperUnrealizedPnl ?? null,
      tradeCount: input.paperTradeCount ?? null,
      signalCount: input.paperSignalCount ?? null,
      evaluationCount: input.paperEvaluationCount ?? null,
      evaluationCoverageAvailable: input.paperEvaluationCount != null,
      available: paperAvailable,
    },
    deviations,
    comparison,
    feedbackCodes: comparison.feedbackCodes,
    identifiedWeaknessesKo: weaknesses,
    recommendedAdjustmentsKo: adjustments,
    performanceAdjustmentBlocked,
  };
}
