import { describe, expect, it } from "vitest";
import { buildExecutionSummaryFromPlan } from "../src/lib/rextora/agent/v2/reasoning/conversationalProse";
import type { ToolPlanItem } from "../src/lib/rextora/agent/v2/reasoning/reasoningTypes";

describe("Agent V2 conversational execution prose", () => {
  it("describes a result promotion as promotion even when the handler returns jobId", () => {
    const plan: ToolPlanItem[] = [{
      stepId: "promote_top_result",
      toolId: "results.promote",
      arguments: { jobId: "search_demo", mode: "top", limit: 1, idempotencyKey: "once" },
      dependsOn: [],
      purpose: "결과 승격",
      expectedResult: "전략 등록",
      requiresApproval: true,
      executionOrder: 1,
      onFailure: "abort",
      status: "pending",
    }];

    const summary = buildExecutionSummaryFromPlan(plan, {
      ok: true,
      steps: [],
      summaryKo: "",
      jobId: "search_demo",
      runId: null,
      sessionId: null,
    });

    expect(summary).toContain("전략으로 승격");
    expect(summary).not.toContain("탐색 작업을 시작");
  });

  it("reports a standalone accepted cancellation as a request, not as a started search", () => {
    const plan: ToolPlanItem[] = [{
      stepId: "cancel_search",
      toolId: "search.cancel",
      arguments: { jobId: "search_isolated" },
      dependsOn: [],
      purpose: "현재 탐색 취소",
      expectedResult: "취소 요청 접수",
      requiresApproval: true,
      executionOrder: 1,
      onFailure: "abort",
      status: "pending",
    }];

    const summary = buildExecutionSummaryFromPlan(plan, {
      ok: true,
      steps: [{
        stepId: "cancel_search",
        toolId: "search.cancel",
        result: {
          ok: true,
          status: "ok",
          toolId: "search.cancel",
          data: { jobId: "search_isolated", status: "cancel_requested" },
          errorCode: null,
          errorMessage: null,
          durationMs: 0,
          approved: true,
          requiresApproval: true,
          audited: true,
          meta: { category: "search", executionMode: "write", sessionId: "isolated" },
        },
      }],
      summaryKo: "",
      jobId: "search_isolated",
      runId: null,
      sessionId: null,
    });

    expect(summary).toContain("취소 요청을 접수");
    expect(summary).not.toContain("탐색 작업을 시작");
  });
});
