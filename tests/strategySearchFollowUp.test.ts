import { describe, expect, it, vi } from "vitest";
import {
  buildFollowUpResearch,
  FollowUpResearchError,
} from "../src/lib/rextora/strategySearch/followUpResearch";
import { validateCreateSearchJobBody } from "../src/lib/rextora/strategySearch/jobApiValidation";
import { calculateHistoricalDataCoverage } from "../src/lib/rextora/data/historicalDataCoverage";
import { resolveTimeframe } from "../src/lib/rextora/data/timeframes";

describe("follow-up research API helper", () => {
  it("accepts a retired historical strategy id as ordinary follow-up context", () => {
    const result = buildFollowUpResearch({
      source: "strategy",
      strategyId: "SAFE_v44_i4060",
    });
    expect(result.ok).toBe(true);
    expect(result.suggestedCreateJobBody).toBeTruthy();
    expect(result.mutationBlocked).toBe(false);
  });

  it("returns paper feedback and suggested body without auto-start", () => {
    const result = buildFollowUpResearch({
      source: "paper",
      strategyId: "custom_x",
      strategyName: "테스트",
      paperRealizedPnl: -5,
      paperTradeCount: 4,
      symbol: "ETHUSDT",
      timeframe: "1h",
      notes: "모의 재탐색",
    });
    expect(result.ok).toBe(true);
    expect(result.paperFeedback?.paperMetrics.available).toBe(true);
    expect(result.researchBasis.suggestedResearchBasisId).toBe("paper_supplement");
    expect(result.messageKo).toContain("새 Safe Params 후보");
    expect(result.messageKo).toContain("기존 전략을 수정하거나 복제하지 않으며");
    expect(result.messageKo).toContain("승인 전에는 탐색 작업을 생성하거나 시작하지 않습니다");
    expect(result.suggestedCreateJobBody.autoStart).toBe(false);
    expect(result.suggestedCreateJobBody.symbols).toEqual(["ETHUSDT"]);
    expect(result.suggestedCreateJobBody.timeframe).toBe("1h");
    expect(
      (result.suggestedCreateJobBody.dataRef as { symbols?: string[]; timeframe?: string }),
    ).toMatchObject({ symbols: ["ETHUSDT"], timeframe: "1h" });
    expect(result.suggestedCreateJobBody.operatorPlan).toBeTruthy();
    expect(result.searchSpaceMutation).toBeNull();
    const plan = result.suggestedCreateJobBody.operatorPlan as {
      mutatedParameterRanges?: unknown[];
    };
    expect(Array.isArray(plan.mutatedParameterRanges)).toBe(true);
    expect(
      (plan.mutatedParameterRanges?.length ?? 0) > 0 ||
        Array.isArray(result.suggestedCreateJobBody.parameterRanges),
    ).toBe(true);
    expect(() => validateCreateSearchJobBody(result.suggestedCreateJobBody)).not.toThrow();
    expect(result.suggestedCreateJobBody.dataRef).toMatchObject({
      availableFrom: expect.any(Number),
      availableTo: expect.any(Number),
    });
    expect(result.suggestedCreateJobBody).not.toHaveProperty("heldOutValidationWindow");
    expect(result.suggestedCreateJobBody).not.toHaveProperty("heldOutValidationWindows");
  });

  it("aligns the suggested market-data window to complete candle boundaries", () => {
    const timeframe = "1h";
    const intervalMs = resolveTimeframe(timeframe).intervalMs;
    const nowMs = Date.UTC(2025, 0, 15, 12, 34, 56, 789);
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(nowMs);

    try {
      const result = buildFollowUpResearch({
        source: "backtest",
        timeframe,
      });
      const window = (result.suggestedCreateJobBody.evaluationWindows as Array<{
        fromOpenTime: number;
        toOpenTime: number;
      }>)[0]!;
      const dataRef = result.suggestedCreateJobBody.dataRef as {
        availableFrom: number;
        availableTo: number;
      };

      expect(window.fromOpenTime % intervalMs).toBe(0);
      expect(window.toOpenTime % intervalMs).toBe(0);
      expect(window.toOpenTime).toBeLessThan(nowMs);
      expect(dataRef).toMatchObject({
        availableFrom: window.fromOpenTime,
        availableTo: window.toOpenTime,
      });

      const candles = Array.from(
        { length: (window.toOpenTime - window.fromOpenTime) / intervalMs + 1 },
        (_, index) => ({ openTime: window.fromOpenTime + index * intervalMs }),
      );
      const coverage = calculateHistoricalDataCoverage({
        timeframe,
        requestedStartMs: window.fromOpenTime,
        requestedEndMs: window.toOpenTime,
        candles,
      });

      expect(coverage.sufficient).toBe(true);
      expect(coverage.failureReasons).toEqual([]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("does not tighten risk filters from negative realized PnL without drawdown evidence", () => {
    const result = buildFollowUpResearch({
      source: "paper",
      strategyId: "custom_x",
      strategyName: "테스트",
      paperRealizedPnl: -5,
      paperTradeCount: 4,
      symbol: "ETHUSDT",
      timeframe: "1h",
    });

    expect(result.paperFeedback?.identifiedWeaknessesKo).toContain("모의 매매 실현 손익이 음수입니다.");
    expect(result.paperFeedback?.recommendedAdjustmentsKo).toEqual([]);
    expect(result.searchSpaceMutation).toBeNull();
  });

  it("does not widen entry filters from a zero-trade Paper sample", () => {
    const result = buildFollowUpResearch({
      source: "paper",
      strategyId: "custom_x",
      strategyName: "테스트",
      paperTradeCount: 0,
      paperSignalCount: 0,
      paperEvaluationCount: 12,
      paperExpectedTrades: 20,
      symbol: "ETHUSDT",
      timeframe: "1h",
    });

    expect(result.paperFeedback?.performanceAdjustmentBlocked).toBe("zero_completed_trades");
    expect(result.paperFeedback?.recommendedAdjustmentsKo).not.toContain(
      "진입 확인을 완화한 재탐색을 권장합니다.",
    );
    expect(result.searchSpaceMutation).toBeNull();
  });

  it("does not change strategy conditions from a failed or risk-halted Paper session", () => {
    const failed = buildFollowUpResearch({
      source: "paper",
      strategyId: "custom_x",
      strategyName: "테스트",
      paperTradeCount: 2,
      paperExpectedTrades: 10,
      paperOperational: { status: "failed", stopReasonCategory: "failed", failureRecorded: true },
      symbol: "ETHUSDT",
      timeframe: "1h",
    });
    const halted = buildFollowUpResearch({
      source: "paper",
      strategyId: "custom_x",
      strategyName: "테스트",
      paperTradeCount: 8,
      paperExpectedMdd: 0.05,
      paperMdd: 0.2,
      paperOperational: { status: "risk_halted", stopReasonCategory: "risk_halt" },
      symbol: "ETHUSDT",
      timeframe: "1h",
    });

    expect(failed.searchSpaceMutation).toBeNull();
    expect(failed.paperFeedback?.recommendedAdjustmentsKo.join(" ")).toContain("실패 세션");
    expect(failed.paperFeedback?.recommendedAdjustmentsKo).not.toContain(
      "진입 확인을 완화한 재탐색을 권장합니다.",
    );
    expect(halted.searchSpaceMutation).toBeNull();
    expect(halted.paperFeedback?.recommendedAdjustmentsKo.join(" ")).toContain("위험 중단");
    expect(halted.paperFeedback?.recommendedAdjustmentsKo).not.toContain(
      "추세 필터·손절 범위를 강화한 재탐색을 권장합니다.",
    );
  });

  it("does not change strategy conditions from a replaced or unclassified Paper stop", () => {
    const replaced = buildFollowUpResearch({
      source: "paper",
      strategyId: "custom_x",
      strategyName: "테스트",
      paperTradeCount: 2,
      paperExpectedTrades: 10,
      paperOperational: { status: "stopped", stopReasonCategory: "replaced" },
      symbol: "ETHUSDT",
      timeframe: "1h",
    });
    const unclassified = buildFollowUpResearch({
      source: "paper",
      strategyId: "custom_x",
      strategyName: "테스트",
      paperTradeCount: 8,
      paperExpectedMdd: 0.05,
      paperMdd: 0.2,
      paperOperational: { status: "stopped", stopReasonCategory: "other" },
      symbol: "ETHUSDT",
      timeframe: "1h",
    });
    const operatorStop = buildFollowUpResearch({
      source: "paper",
      strategyId: "custom_x",
      strategyName: "테스트",
      paperTradeCount: 2,
      paperExpectedTrades: 10,
      paperOperational: { status: "stopped", stopReasonCategory: "operator_stop" },
      symbol: "ETHUSDT",
      timeframe: "1h",
    });

    expect(replaced.paperFeedback?.performanceAdjustmentBlocked).toBe("unverified_stop");
    expect(replaced.searchSpaceMutation).toBeNull();
    expect(replaced.paperFeedback?.recommendedAdjustmentsKo.join(" ")).toContain("교체된 세션");
    expect(unclassified.paperFeedback?.performanceAdjustmentBlocked).toBe("unverified_stop");
    expect(unclassified.searchSpaceMutation).toBeNull();
    expect(unclassified.paperFeedback?.recommendedAdjustmentsKo).not.toContain(
      "추세 필터·손절 범위를 강화한 재탐색을 권장합니다.",
    );
    expect(operatorStop.searchSpaceMutation?.weaknessCategories).toContain("insufficient_trades");
  });

  it("does not change strategy conditions while active Paper monitoring is delayed", () => {
    const delayed = buildFollowUpResearch({
      source: "paper",
      strategyId: "custom_x",
      strategyName: "테스트",
      paperTradeCount: 2,
      paperExpectedTrades: 10,
      paperOperational: {
        status: "active",
        heartbeatAt: "2020-01-01T00:00:00.000Z",
        stopReasonCategory: null,
      },
      symbol: "ETHUSDT",
      timeframe: "1h",
    });
    const fresh = buildFollowUpResearch({
      source: "paper",
      strategyId: "custom_x",
      strategyName: "테스트",
      paperTradeCount: 2,
      paperExpectedTrades: 10,
      paperOperational: {
        status: "active",
        heartbeatAt: new Date().toISOString(),
        stopReasonCategory: null,
      },
      symbol: "ETHUSDT",
      timeframe: "1h",
    });

    expect(delayed.paperFeedback?.performanceAdjustmentBlocked).toBe("monitoring_interrupted");
    expect(delayed.searchSpaceMutation).toBeNull();
    expect(delayed.paperFeedback?.recommendedAdjustmentsKo.join(" ")).toContain("모니터링이 복구");
    expect(fresh.searchSpaceMutation?.weaknessCategories).toContain("insufficient_trades");
  });

  it("does not relax entry filters from a low trade count without a verified comparison", () => {
    const result = buildFollowUpResearch({
      source: "paper",
      strategyId: "custom_x",
      strategyName: "테스트",
      paperTradeCount: 2,
      symbol: "ETHUSDT",
      timeframe: "1h",
    });

    expect(result.searchSpaceMutation).toBeNull();
    expect(result.paperFeedback?.recommendedAdjustmentsKo).not.toContain(
      "진입 확인을 완화한 재탐색을 권장합니다.",
    );
  });

  it("uses a verified low-but-positive trade comparison and resumes after a halt is cleared", () => {
    const compared = buildFollowUpResearch({
      source: "paper",
      strategyId: "custom_x",
      strategyName: "테스트",
      paperTradeCount: 2,
      paperExpectedTrades: 10,
      paperOperational: { status: "active", stopReasonCategory: null },
      symbol: "ETHUSDT",
      timeframe: "1h",
    });
    const missingData = buildFollowUpResearch({
      source: "paper",
      strategyId: "custom_x",
      strategyName: "테스트",
      paperTradeCount: 2,
      paperExpectedTrades: 10,
      paperDataWarning: "market_data_unavailable",
      symbol: "ETHUSDT",
      timeframe: "1h",
    });

    expect(compared.searchSpaceMutation?.weaknessCategories).toContain("insufficient_trades");
    expect(compared.paperFeedback?.recommendedAdjustmentsKo).toContain(
      "진입 확인을 완화한 재탐색을 권장합니다.",
    );
    expect(missingData.paperFeedback?.performanceAdjustmentBlocked).toBe("data_warning");
    expect(missingData.searchSpaceMutation).toBeNull();
    expect(missingData.paperFeedback?.recommendedAdjustmentsKo.join(" ")).toContain("다시 평가");
  });

  it("turns authoritative high Paper trade-count feedback into a stricter search proposal", () => {
    const result = buildFollowUpResearch({
      source: "paper",
      strategyId: "custom_x",
      strategyName: "테스트",
      paperTradeCount: 16,
      paperExpectedTrades: 10,
      symbol: "ETHUSDT",
      timeframe: "1h",
    });

    expect(result.paperFeedback?.feedbackCodes).toContain("paper_trade_count_high");
    expect(result.paperFeedback?.recommendedAdjustmentsKo).toContain(
      "확인 엄격도·쿨다운을 강화한 재탐색을 권장합니다.",
    );
    expect(result.searchSpaceMutation).toBeTruthy();
    expect(result.searchSpaceMutation?.weaknessCategories).toContain("excessive_trades");
    expect(result.searchSpaceMutation?.mutations).toContainEqual(
      expect.objectContaining({
        key: "cooldown_bars",
        field: "min",
        reason: "prefer_fewer_trades: raise cooldown_bars min",
      }),
    );
    expect(result.suggestedCreateJobBody.autoStart).toBe(false);
  });

  it("does not mutate a follow-up search when Paper metrics are unavailable", () => {
    const result = buildFollowUpResearch({
      source: "paper",
      strategyId: "custom_x",
      strategyName: "테스트",
      symbol: "ETHUSDT",
      timeframe: "1h",
    });

    expect(result.paperFeedback?.paperMetrics.available).toBe(false);
    expect(result.searchSpaceMutation).toBeNull();
    expect(result.paperFeedback?.recommendedAdjustmentsKo).toContain("모의 매매를 더 운영한 뒤 재탐색하세요.");
  });

  it("rejects invalid source", () => {
    expect(() =>
      buildFollowUpResearch({ source: "unknown" as "paper" }),
    ).toThrow(/source must be/);
  });

  it("does not invent a market when Paper session context is missing or unsupported", () => {
    expect(() =>
      buildFollowUpResearch({ source: "paper", strategyId: "paper_strategy" }),
    ).toThrow(/market identity is unavailable/);
    expect(() =>
      buildFollowUpResearch({
        source: "paper",
        strategyId: "paper_strategy",
        symbol: "ETHUSDT",
        timeframe: "2h",
      }),
    ).toThrow(/Unsupported follow-up timeframe/);
  });
});
