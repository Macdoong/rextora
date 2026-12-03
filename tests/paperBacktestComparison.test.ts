import { describe, expect, it } from "vitest";
import {
  buildPaperBacktestComparison,
  PAPER_DRAWDOWN_DEVIATION_ALERT_THRESHOLD,
} from "../src/lib/rextora/paper/paperBacktestComparison";
import { buildPaperFeedback } from "../src/lib/rextora/strategySearch/paperFeedback";

describe("paperBacktestComparison", () => {
  it("flags low trade count and drawdown deviations", () => {
    const cmp = buildPaperBacktestComparison({
      strategyId: "custom_abc",
      strategyHash: "deadbeef0001",
      paperSessionId: "paper_1",
      backtestResultId: "bt_1",
      expectedTrades: 20,
      actualTrades: 4,
      expectedSignalCount: 30,
      actualSignalCount: 10,
      expectedMdd: 0.1,
      actualMdd: 0.22,
      expectedFeeUsdt: 1,
      actualFeeUsdt: 3,
      expectedSlippageUsdt: 0.5,
      actualSlippageUsdt: 1.2,
    });

    expect(cmp.missedSignals).toBe(20);
    expect(cmp.feedbackCodes).toContain("paper_trade_count_low");
    expect(cmp.feedbackCodes).toContain("signal_miss_rate_high");
    expect(cmp.feedbackCodes).toContain("paper_drawdown_high");
    expect(cmp.feedbackCodes).toContain("paper_fee_high");
    expect(cmp.feedbackCodes).toContain("paper_slippage_high");
  });

  it("buildPaperFeedback includes machine-readable comparison", () => {
    const fb = buildPaperFeedback({
      strategyId: "custom_abc",
      strategyName: "Test",
      strategyHash: "deadbeef0001",
      paperTradeCount: 2,
      paperSignalCount: 5,
      paperRealizedPnl: -10,
      expectedTrades: 10,
      expectedSignalCount: 12,
    });
    expect(fb.comparison).not.toBeNull();
    expect(fb.feedbackCodes.length).toBeGreaterThan(0);
    expect(fb.deviations.some((d) => d.key === "trade_count" && d.available)).toBe(
      true,
    );
  });

  it("uses verified baseline trades and covered realized drawdown for proposal-only follow-up feedback", async () => {
    const { buildFollowUpResearch } = await import(
      "../src/lib/rextora/strategySearch/followUpResearch"
    );
    const proposal = buildFollowUpResearch({
      source: "paper",
      strategyId: "custom_abc",
      strategyName: "Test",
      strategyHash: "deadbeef0001",
      paperSessionId: "paper_1",
      symbol: "ETHUSDT",
      timeframe: "1h",
      paperTradeCount: 2,
      paperExpectedTrades: 10,
      paperExpectedMdd: 0.05,
      paperMdd: 0.12,
    });

    expect(proposal.paperFeedback?.feedbackCodes).toContain("paper_trade_count_low");
    expect(proposal.paperFeedback?.feedbackCodes).toContain("paper_drawdown_high");
    expect(proposal.searchSpaceMutation).not.toBeNull();
    expect(proposal.suggestedCreateJobBody).toMatchObject({ autoStart: false });
  });

  it("does not infer a specific Paper strategy adjustment from negative realized PnL alone", () => {
    const feedback = buildPaperFeedback({
      strategyId: "custom_abc",
      strategyName: "Test",
      strategyHash: "deadbeef0001",
      paperRealizedPnl: -10,
    });

    expect(feedback.identifiedWeaknessesKo).toContain("모의 매매 실현 손익이 음수입니다.");
    expect(feedback.recommendedAdjustmentsKo).toEqual([]);
    expect(feedback.comparison?.drawdownDifference).toBeNull();
    expect(feedback.comparison?.feeDifference).toBeNull();
    expect(feedback.comparison?.slippageDifference).toBeNull();
  });

  it("does not recommend loosening strategy entry rules when Paper has recorded zero trades", () => {
    const feedback = buildPaperFeedback({
      strategyId: "custom_abc",
      strategyName: "Test",
      strategyHash: "deadbeef0001",
      paperTradeCount: 0,
      paperSignalCount: 0,
      paperRealizedPnl: 0,
      expectedTrades: 100,
      expectedSignalCount: 100,
    });

    expect(feedback.feedbackCodes).toContain("paper_trade_count_low");
    expect(feedback.feedbackCodes).toContain("signal_miss_rate_high");
    expect(feedback.recommendedAdjustmentsKo).not.toContain(
      "진입 확인을 완화한 재탐색을 권장합니다.",
    );
    expect(feedback.recommendedAdjustmentsKo).toContain(
      "Paper 거래가 0건이므로 조건을 완화하지 말고, 실제 신호와 실행 차이를 확인한 뒤 재평가하세요.",
    );
  });

  it("uses recorded Paper evaluations to distinguish no signals from a signal-to-trade gap", () => {
    const noSignals = buildPaperFeedback({
      strategyId: "custom_abc",
      strategyName: "Test",
      paperTradeCount: 0,
      paperSignalCount: 0,
      paperEvaluationCount: 12,
      expectedTrades: 20,
    });
    const signalsWithoutTrades = buildPaperFeedback({
      strategyId: "custom_abc",
      strategyName: "Test",
      paperTradeCount: 0,
      paperSignalCount: 3,
      paperEvaluationCount: 12,
      expectedTrades: 20,
    });

    expect(noSignals.recommendedAdjustmentsKo).toContain(
      "Paper 12회 평가에서 신호가 0회입니다. 조건을 바꾸지 말고 관측 구간과 시장 데이터 범위를 확인한 뒤 재평가하세요.",
    );
    expect(signalsWithoutTrades.recommendedAdjustmentsKo).toContain(
      "Paper 신호 3회가 기록됐지만 완료 거래는 0건입니다. 조건을 완화하지 말고 신호와 실행 차이를 확인한 뒤 재평가하세요.",
    );
  });

  it("compares drawdown magnitudes when Backtest stores negative MDD and Paper stores positive MDD", () => {
    const comparison = buildPaperBacktestComparison({
      strategyId: "custom_abc",
      strategyHash: "deadbeef0001",
      expectedMdd: -0.04,
      actualMdd: 0.04,
    });

    expect(comparison.drawdownDifference).toBe(0);
    expect(comparison.feedbackCodes).not.toContain("paper_drawdown_high");
  });

  it("flags only a materially larger Paper drawdown after normalizing MDD signs", () => {
    const comparison = buildPaperBacktestComparison({
      strategyId: "custom_abc",
      strategyHash: "deadbeef0001",
      expectedMdd: -0.05,
      actualMdd: 0.12,
    });

    expect(comparison.drawdownDifference).toBeCloseTo(0.07);
    expect(comparison.feedbackCodes).toContain("paper_drawdown_high");
  });

  it("keeps the existing drawdown advisory threshold strict at five percentage points", () => {
    const atThreshold = buildPaperBacktestComparison({
      strategyId: "custom_abc",
      strategyHash: "deadbeef0001",
      expectedMdd: 0.04,
      actualMdd: 0.04 + PAPER_DRAWDOWN_DEVIATION_ALERT_THRESHOLD,
    });
    const aboveThreshold = buildPaperBacktestComparison({
      strategyId: "custom_abc",
      strategyHash: "deadbeef0001",
      expectedMdd: 0.04,
      actualMdd: 0.04 + PAPER_DRAWDOWN_DEVIATION_ALERT_THRESHOLD + 0.0001,
    });

    expect(atThreshold.feedbackCodes).not.toContain("paper_drawdown_high");
    expect(aboveThreshold.feedbackCodes).toContain("paper_drawdown_high");
  });

  it("uses the Paper session's persisted drawdown deviation threshold when supplied", () => {
    const belowSessionThreshold = buildPaperBacktestComparison({
      strategyId: "custom_abc",
      strategyHash: "deadbeef0001",
      expectedMdd: 0.04,
      actualMdd: 0.07,
      drawdownDeviationAlertThresholdPct: 4,
    });
    const aboveSessionThreshold = buildPaperBacktestComparison({
      strategyId: "custom_abc",
      strategyHash: "deadbeef0001",
      expectedMdd: 0.04,
      actualMdd: 0.09,
      drawdownDeviationAlertThresholdPct: 4,
    });

    expect(belowSessionThreshold.feedbackCodes).not.toContain("paper_drawdown_high");
    expect(aboveSessionThreshold.feedbackCodes).toContain("paper_drawdown_high");
  });
});
