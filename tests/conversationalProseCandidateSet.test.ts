import { describe, expect, it } from "vitest";
import { buildExecutionSummaryFromPlan } from "../src/lib/rextora/agent/v2/reasoning/conversationalProse";

describe("candidate-set validation execution summary", () => {
  it("reports only persisted candidate metrics and explicitly avoids winner or recommendation claims", () => {
    const summary = buildExecutionSummaryFromPlan([
      {
        stepId: "validate",
        toolId: "research.validate_candidate_set",
        arguments: {},
        dependsOn: [],
        purpose: "fixed candidate comparison",
        expectedResult: "comparison evidence",
        requiresApproval: true,
        executionOrder: 1,
        onFailure: "abort",
        status: "completed",
      },
    ], {
      ok: true,
      steps: [{
        stepId: "validate",
        toolId: "research.validate_candidate_set",
        result: { ok: true, data: {
          status: "completed",
          recommendationEligible: false,
          candidates: [
            { rank: 1, name: "후보 A", status: "evaluated", evaluatedWindows: [{ symbol: "BTCUSDT", totalReturn: 0.08, mdd: -0.04, tradeCount: 18 }] },
            { rank: 2, name: "후보 B", status: "insufficient_evidence", evaluatedWindows: [] },
          ],
        }, durationMs: 1 },
      }],
      summaryKo: "",
      jobId: null,
      runId: null,
      sessionId: null,
    });

    expect(summary).toContain("고정 후보 집합의 예약 구간 평가가 완료됐습니다");
    expect(summary).toContain("후보 1 후보 A · 평가 완료 · 비트코인: 수익률 8.00% · MDD -4.00% · 거래 18회");
    expect(summary).toContain("후보 2 후보 B · 표본 근거 부족");
    expect(summary).toContain("우승 후보를 선정하거나 추천·모의매매·Live 승인 자격을 부여하지 않았습니다");
    expect(summary).not.toMatch(/가장 좋은|1위|승자/);
  });

  it("does not fabricate metrics when stored comparison evidence omits them", () => {
    const summary = buildExecutionSummaryFromPlan([
      { stepId: "validate", toolId: "research.validate_candidate_set", arguments: {}, dependsOn: [], purpose: "compare", expectedResult: "evidence", requiresApproval: true, executionOrder: 1, onFailure: "abort", status: "completed" },
    ], {
      ok: true,
      steps: [{ stepId: "validate", toolId: "research.validate_candidate_set", result: { ok: true, data: {
        status: "completed", candidates: [{ rank: 1, status: "evaluated", evaluatedWindows: [{ symbol: "BTCUSDT", totalReturn: null, mdd: null, tradeCount: null }] }],
      }, durationMs: 1 } }],
      summaryKo: "", jobId: null, runId: null, sessionId: null,
    });

    expect(summary).toContain("수익률 확인 불가");
    expect(summary).toContain("MDD 확인 불가");
    expect(summary).toContain("거래 수 확인 불가");
  });
});
