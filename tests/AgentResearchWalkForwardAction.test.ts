import { describe, expect, it } from "vitest";
import { emptyEntityMemory } from "../src/lib/rextora/agent/conversationContext";
import { parseIntent } from "../src/lib/rextora/agent/intentParser";
import { routeConversationTurn } from "../src/lib/rextora/agent/v2/conversation/conversationRouter";
import { buildFallbackReasoning } from "../src/lib/rextora/agent/v2/reasoning/reasoningFallback";
import { buildReasoningInput } from "../src/lib/rextora/agent/v2/reasoning/reasoningEngine";

describe("AI Desk reserved Walk-Forward action", () => {
  const request = "예약된 워크포워드 검증을 시작해줘";

  it("recognizes an explicit request to start a preconfigured Walk-Forward protocol", () => {
    expect(parseIntent(request)).toMatchObject({ type: "research_walk_forward_request" });
  });

  it("requires a selected persisted Search before offering the write plan", () => {
    const route = routeConversationTurn({
      query: request,
      history: [],
      entities: emptyEntityMemory(),
      lifecycleStage: null,
      pendingApprovals: [],
    });
    expect(route.mode).toBe("CLARIFY_REFERENCE");
    expect(route.requestedWriteTools).toEqual([]);
    expect(route.requiresApproval).toBe(false);
  });

  it("proposes an approval-gated start only when the selected job has a persisted reserved protocol", () => {
    const route = routeConversationTurn({
      query: request,
      history: [],
      entities: { ...emptyEntityMemory(), jobId: "search_selected_1" },
      lifecycleStage: "results_review",
      pendingApprovals: [],
    });
    expect(route).toMatchObject({
      mode: "PLAN_AND_APPROVE",
      requestedReadTools: ["research.summary"],
      requestedWriteTools: ["research.start_walk_forward"],
      requiresApproval: true,
    });

    const input = buildReasoningInput({
      query: request,
      sessionId: "agent_walk_forward_plan",
      intentType: "research_walk_forward_request",
      goal: null,
      facts: [{
        labelKo: "워크포워드 프로토콜",
        value: "예약됨 · 2개 검증 구간 · 최대 실험 2회 · 단계당 최대 60000ms · 동시 1 · 재시도 0 · 추천 적격 아님",
        source: "strategy_search_jobs",
        fetchedAt: "2026-10-15T00:00:00.000Z",
      }],
      history: [],
      context: { jobId: "search_selected_1" },
      entities: emptyEntityMemory(),
    });
    expect(buildFallbackReasoning(input)).toMatchObject({
      requiresApproval: true,
      toolPlan: [{
        toolId: "research.start_walk_forward",
        arguments: { jobId: "search_selected_1" },
        requiresApproval: true,
      }],
    });
  });

  it("does not propose execution without persisted protocol facts", () => {
    const input = buildReasoningInput({
      query: request,
      sessionId: "agent_walk_forward_plan",
      intentType: "research_walk_forward_request",
      goal: null,
      facts: [{
        labelKo: "워크포워드 프로토콜",
        value: "예약된 프로토콜 없음",
        source: "strategy_search_jobs",
        fetchedAt: "2026-10-15T00:00:00.000Z",
      }],
      history: [],
      context: { jobId: "search_selected_1" },
      entities: emptyEntityMemory(),
    });
    expect(buildFallbackReasoning(input).toolPlan).toEqual([]);
  });
});
