import { describe, expect, it } from "vitest";
import {
  analyzeResearchFailure,
  analyzeResearchGaps,
  compareResearchEvidence,
  generateResearchPlan,
  recommendNextResearch,
  validateResearchRecommendation,
  type ResearchEvidence,
} from "../src/lib/rextora/agent/v2/research";

function evidence(input: Partial<ResearchEvidence> = {}): ResearchEvidence {
  return {
    evidenceId: "ev_1",
    kind: "top_result",
    sourceId: "search_real#1",
    verified: true,
    rankingCompatibilityGroup: "safe_execution_price_v1",
    configuration: {
      symbol: "BTCUSDT",
      timeframe: "15m",
      patternIds: ["order_block", "fvg"],
      parametersHash: null,
    },
    metrics: {
      totalReturn: 0.12,
      mdd: -0.08,
      tradeCount: 42,
      profitFactor: 1.4,
      totalCost: 0.02,
    },
    status: "recommendable",
    rejectionReasons: [],
    recordedAt: "2026-08-03T00:00:00.000Z",
    ...input,
  };
}

describe("Agent V2 Research Brain", () => {
  it("selects an untested supported combination and never starts it", () => {
    const plan = generateResearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      supportedPatternCombinations: [
        ["order_block", "fvg"],
        ["trendline", "support_resistance"],
      ],
      evidence: [evidence()],
    });
    expect(plan.patternIds).toEqual(["trendline", "support_resistance"]);
    expect(plan.duplicateOf).toBeNull();
    expect(plan.executionStarted).toBe(false);
    expect(plan.reasonKo).not.toMatch(/수익.*예상|개선.*확정/);
  });

  it("rejects duplicate research unless a retest is justified", () => {
    expect(() => generateResearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      supportedPatternCombinations: [["order_block", "fvg"]],
      evidence: [evidence()],
    })).toThrow("DUPLICATE_RESEARCH_REQUIRES_JUSTIFICATION");
    expect(generateResearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      supportedPatternCombinations: [["order_block", "fvg"]],
      evidence: [evidence()],
      retestJustification: "수수료 조건을 바꿔 실제 비용 민감도를 재검증",
    }).duplicateOf).toBe("ev_1");
  });

  it("identifies missing cost and backtest evidence", () => {
    const gaps = analyzeResearchGaps([
      evidence({ metrics: { totalReturn: 0.1, mdd: -0.1, tradeCount: 20, profitFactor: 1.2, totalCost: null } }),
    ]);
    expect(gaps.map((gap) => gap.code)).toEqual(expect.arrayContaining(["missing_cost", "missing_backtest"]));
  });

  it("does not let an unrelated Backtest satisfy a qualified candidate's evidence gap", () => {
    const candidate = evidence({ evidenceId: "candidate-a" });
    const unrelatedBacktest = {
      ...evidence({
        evidenceId: "backtest-for-b",
        kind: "backtest",
        sourceId: "run-for-b",
        status: "completed",
      }),
      relatedEvidenceId: "candidate-b",
    };

    const gaps = analyzeResearchGaps([candidate, unrelatedBacktest]);
    expect(gaps).toContainEqual(expect.objectContaining({
      code: "missing_backtest",
      evidenceRefs: ["candidate-a"],
    }));
    expect(recommendNextResearch([candidate, unrelatedBacktest], {
      searchFinalized: true,
      stateExplanationKo: "탐색이 완료되었습니다.",
    })).toMatchObject({ kind: "backtest", targetEvidenceId: "candidate-a" });
  });

  it("recognizes a completed Backtest linked to the exact candidate", () => {
    const candidate = evidence({ evidenceId: "candidate-a" });
    const linkedBacktest = {
      ...evidence({
        evidenceId: "backtest-for-a",
        kind: "backtest",
        sourceId: "run-for-a",
        status: "completed",
      }),
      relatedEvidenceId: candidate.evidenceId,
    };

    expect(analyzeResearchGaps([candidate, linkedBacktest]).map((gap) => gap.code))
      .not.toContain("missing_backtest");
    expect(recommendNextResearch([candidate, linkedBacktest], {
      searchFinalized: true,
      stateExplanationKo: "탐색이 완료되었습니다.",
    })).toMatchObject({ kind: "insufficient_evidence", targetEvidenceId: null });
  });

  it("analyzes only persisted failure metrics and reasons", () => {
    const result = analyzeResearchFailure(evidence({
      metrics: { totalReturn: -0.03, mdd: -0.31, tradeCount: 6, profitFactor: 0.7, totalCost: 0.05 },
      rejectionReasons: ["비용 스트레스 검증 실패"],
      status: "rejected",
    }));
    expect(result.causes).toEqual(expect.arrayContaining([
      "비용 스트레스 검증 실패",
      "저장된 비용이 순성과의 절대값보다 큽니다.",
      "저장된 최대 낙폭이 25%를 초과했습니다.",
      "거래 표본이 10회 미만입니다.",
    ]));
    expect(result.evidenceRefs).toEqual(["ev_1"]);
  });

  it("does not rank two strategies without complete verified metrics", () => {
    const incomplete = evidence({ evidenceId: "ev_2", metrics: null });
    expect(compareResearchEvidence(evidence(), incomplete).preferredEvidenceId).toBeNull();

    const duplicateTrial = evidence({ evidenceId: "ev_duplicate" });
    expect(compareResearchEvidence(evidence(), duplicateTrial).preferredEvidenceId).toBeNull();
  });

  it("does not invent a scalar winner when return and drawdown trade off", () => {
    const higherReturn = evidence({
      evidenceId: "ev_higher_return",
      sourceId: "search_real#2",
      metrics: { totalReturn: 0.15, mdd: -0.2, tradeCount: 42, profitFactor: 1.4, totalCost: 0.02 },
    });
    const lowerDrawdown = evidence({
      evidenceId: "ev_lower_drawdown",
      sourceId: "search_real#3",
      metrics: { totalReturn: 0.1, mdd: -0.05, tradeCount: 40, profitFactor: 1.4, totalCost: 0.02 },
    });

    const result = compareResearchEvidence(higherReturn, lowerDrawdown);
    expect(result.preferredEvidenceId).toBeNull();
    expect(result.summaryKo).toContain("임의의 점수");
    expect(result.evidenceRefs).toEqual(["ev_higher_return", "ev_lower_drawdown"]);
  });

  it("selects a candidate only when it Pareto-dominates a same-search alternative", () => {
    const dominant = evidence({
      evidenceId: "ev_dominant",
      sourceId: "search_real#2",
      metrics: { totalReturn: 0.15, mdd: -0.05, tradeCount: 42, profitFactor: 1.4, totalCost: 0.02 },
    });
    const dominated = evidence({
      evidenceId: "ev_dominated",
      sourceId: "search_real#3",
      metrics: { totalReturn: 0.1, mdd: -0.08, tradeCount: 40, profitFactor: 1.4, totalCost: 0.02 },
    });

    expect(compareResearchEvidence(dominant, dominated)).toMatchObject({
      preferredEvidenceId: "ev_dominant",
      evidenceRefs: ["ev_dominant", "ev_dominated"],
    });
    expect(compareResearchEvidence(dominated, dominant).preferredEvidenceId).toBe("ev_dominant");
  });

  it("refuses comparison across Search jobs or market configurations", () => {
    const baseline = evidence({ evidenceId: "ev_1", sourceId: "search_real#1" });
    const otherJob = evidence({ evidenceId: "ev_2", sourceId: "search_other#2" });
    const otherMarket = evidence({
      evidenceId: "ev_3",
      sourceId: "search_real#3",
      configuration: {
        symbol: "ETHUSDT",
        timeframe: "15m",
        patternIds: ["fvg"],
        parametersHash: null,
      },
    });

    expect(compareResearchEvidence(baseline, otherJob).preferredEvidenceId).toBeNull();
    expect(compareResearchEvidence(baseline, otherMarket).preferredEvidenceId).toBeNull();
  });

  it("refuses a Pareto preference across incompatible execution models", () => {
    const safeEngine = {
      ...evidence({ evidenceId: "safe-engine", sourceId: "search_real#2" }),
      rankingCompatibilityGroup: "safe_execution_price_v1",
    };
    const eventSequenceEngine = {
      ...evidence({
        evidenceId: "event-sequence-engine",
        sourceId: "search_real#3",
        metrics: { totalReturn: 0.08, mdd: -0.1, tradeCount: 40, profitFactor: 1.2, totalCost: 0.02 },
      }),
      rankingCompatibilityGroup: "event_sequence_execution_price_v1",
    };

    expect(compareResearchEvidence(safeEngine, eventSequenceEngine).preferredEvidenceId).toBeNull();
  });

  it("fails closed when legacy evidence has no execution compatibility group", () => {
    const current = evidence({ evidenceId: "current", sourceId: "search_real#2" });
    const legacy = evidence({ evidenceId: "legacy", sourceId: "search_real#3" });
    delete (legacy as Partial<ResearchEvidence>).rankingCompatibilityGroup;

    expect(compareResearchEvidence(current, legacy).preferredEvidenceId).toBeNull();
  });

  it("does not compare reviewed or cross-kind evidence as qualified alternatives", () => {
    const candidate = evidence({ evidenceId: "candidate", sourceId: "search_real#2" });
    const reviewed = evidence({
      evidenceId: "reviewed",
      sourceId: "search_real#3",
      status: "reviewed",
    });
    const backtest = evidence({
      evidenceId: "backtest",
      kind: "backtest",
      sourceId: "run_1",
      status: "completed",
    });

    expect(compareResearchEvidence(candidate, reviewed).preferredEvidenceId).toBeNull();
    expect(compareResearchEvidence(candidate, backtest).preferredEvidenceId).toBeNull();
  });

  it("recommends backtest only for a verified recommendable result", () => {
    const items = [evidence()];
    const recommendation = recommendNextResearch(items, {
      searchFinalized: true,
      stateExplanationKo: "탐색이 완료되었습니다.",
    });
    expect(recommendation).toMatchObject({
      kind: "backtest",
      targetEvidenceId: "ev_1",
      expectedReturn: null,
    });
    expect(recommendation.summaryKo).toContain("탐색 내부 게이트");
    expect(recommendation.summaryKo).toContain("추천이나 Paper 승인 대상이 아닙니다");
    expect(recommendation.summaryKo).not.toContain("추천 자격을 충족");
    expect(validateResearchRecommendation(recommendation, items)).toEqual({ ok: true, issues: [] });
  });

  it("does not recommend backtesting a candidate before its search reaches a final outcome", () => {
    const items = [evidence()];
    const recommendation = recommendNextResearch(items, {
      searchFinalized: false,
      stateExplanationKo: "현재까지 생성된 결과입니다.",
    });

    expect(recommendation).toMatchObject({
      kind: "insufficient_evidence",
      targetEvidenceId: null,
      expectedReturn: null,
    });
    expect(recommendation.summaryKo).toContain("최종 상태가 아닙니다");
    expect(recommendation.evidenceRefs).toEqual(["ev_1"]);
    expect(validateResearchRecommendation(recommendation, items)).toEqual({ ok: true, issues: [] });
  });

  it("rejects fabricated evidence references", () => {
    const result = validateResearchRecommendation({
      kind: "backtest",
      summaryKo: "검증",
      evidenceRefs: ["not_real"],
      targetEvidenceId: "not_real",
      expectedReturn: null,
    }, [evidence()]);
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual(expect.arrayContaining(["UNKNOWN_EVIDENCE_REFERENCE", "UNKNOWN_TARGET_EVIDENCE"]));
  });
});

