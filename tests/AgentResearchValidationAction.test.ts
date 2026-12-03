import { describe, expect, it } from "vitest";
import { emptyEntityMemory } from "../src/lib/rextora/agent/conversationContext";
import { parseIntent } from "../src/lib/rextora/agent/intentParser";
import { routeConversationTurn } from "../src/lib/rextora/agent/v2/conversation/conversationRouter";
import { buildFallbackReasoning } from "../src/lib/rextora/agent/v2/reasoning/reasoningFallback";
import { buildReasoningInput } from "../src/lib/rextora/agent/v2/reasoning/reasoningEngine";
import { vi } from "vitest";

const { getSearchJobMock, buildSummaryMock } = vi.hoisted(() => ({
  getSearchJobMock: vi.fn(),
  buildSummaryMock: vi.fn(),
}));
vi.mock("../src/lib/rextora/strategySearch/jobStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/rextora/strategySearch/jobStore")>()),
  getSearchJob: getSearchJobMock,
}));
vi.mock("../src/lib/rextora/strategySearch/researchResultsSummary", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/rextora/strategySearch/researchResultsSummary")>()),
  buildResearchResultsSummary: buildSummaryMock,
}));

describe("AI Desk independent research validation action", () => {
  it("recognizes a fixed multi-candidate held-out comparison request", () => {
    expect(parseIntent("후보 1번과 후보 2번의 예약 구간 독립 비교 검증을 진행해줘")).toMatchObject({
      type: "research_candidate_set_validation_request",
      params: { candidateRanks: "1,2" },
    });
  });

  it("routes candidate-set validation through persisted summary and explicit approval", () => {
    const route = routeConversationTurn({
      query: "후보 1번과 후보 2번의 예약 구간 독립 비교 검증을 진행해줘",
      history: [],
      entities: { ...emptyEntityMemory(), jobId: "search_selected_1" },
      lifecycleStage: "results_review",
      pendingApprovals: [],
    });
    expect(route).toMatchObject({
      mode: "PLAN_AND_APPROVE",
      requestedReadTools: ["research.summary"],
      requestedWriteTools: ["research.validate_candidate_set"],
      requiresApproval: true,
      legacyIntent: "research_candidate_set_validation_request",
    });
  });

  it("binds exact same-group qualified candidate identities into one approved comparison-only action", () => {
    getSearchJobMock.mockReturnValue({ ownerUserId: "owner", status: "completed" });
    buildSummaryMock.mockReturnValue({ top10: [
      { candidateId: "private-a", iteration: 4, paramsHash: "hash-a", displayAlias: "후보 A", finalRecommendable: true, rankingCompatibilityGroup: "safe_execution_price_v1" },
      { candidateId: "private-b", iteration: 9, paramsHash: "hash-b", displayAlias: "후보 B", finalRecommendable: true, rankingCompatibilityGroup: "safe_execution_price_v1" },
    ] });
    const input = buildReasoningInput({
      userId: "owner",
      query: "후보 1번과 후보 2번의 예약 구간 독립 비교 검증을 진행해줘",
      sessionId: "candidate_set_plan",
      intentType: "research_candidate_set_validation_request",
      goal: null,
      // The production AI route currently supplies Search status facts here,
      // not per-candidate eligibility facts. Candidate identity and eligibility
      // must come from the owner-scoped persisted summary instead.
      facts: [{ labelKo: "선택 탐색 실행 상태", value: "완료", source: "strategy_search_jobs", fetchedAt: "2026-10-27T00:00:00.000Z" }],
      history: [],
      context: { jobId: "search_selected_1" },
      entities: emptyEntityMemory(),
    });
    const artifact = buildFallbackReasoning(input);
    expect(artifact).toMatchObject({ requiresApproval: true, riskLevel: "medium" });
    expect(artifact.toolPlan).toHaveLength(1);
    expect(artifact.toolPlan[0]).toMatchObject({
      toolId: "research.validate_candidate_set",
      purpose: "저장 보고서의 1번 후보 A, 2번 후보 B를 고정 후보 묶음으로 비교 검증",
      requiresApproval: true,
      arguments: {
        jobId: "search_selected_1",
        candidates: [
          { candidateRank: 1, candidateId: "private-a", iteration: 4, paramsHash: "hash-a" },
          { candidateRank: 2, candidateId: "private-b", iteration: 9, paramsHash: "hash-b" },
        ],
      },
    });
    expect(artifact.conclusionKo).toContain("1번 후보 A, 2번 후보 B");
    expect(artifact.recommendedAction).toContain("후보별 독립 비교 검증 계획 확인");
    expect(artifact.recommendedAction).not.toMatch(/승자|우승|추천 후보/);
    expect(buildSummaryMock).toHaveBeenCalledWith("search_selected_1");
  });

  it("does not bind candidate identities for a Search owned by another user", () => {
    getSearchJobMock.mockReturnValue({ ownerUserId: "someone-else", status: "completed" });
    buildSummaryMock.mockReturnValue({ top10: [
      { candidateId: "private-a", iteration: 4, paramsHash: "hash-a", finalRecommendable: true, rankingCompatibilityGroup: "safe_execution_price_v1" },
      { candidateId: "private-b", iteration: 9, paramsHash: "hash-b", finalRecommendable: true, rankingCompatibilityGroup: "safe_execution_price_v1" },
    ] });
    const input = buildReasoningInput({
      userId: "owner",
      query: "후보 1번과 후보 2번의 예약 구간 독립 비교 검증을 진행해줘",
      sessionId: "candidate_set_other_owner",
      intentType: "research_candidate_set_validation_request",
      goal: null,
      facts: [],
      history: [],
      context: { jobId: "search_selected_1" },
      entities: emptyEntityMemory(),
    });
    const artifact = buildFallbackReasoning(input);
    expect(artifact.toolPlan).toEqual([]);
    expect(artifact.requiresApproval).toBe(false);
    expect(getSearchJobMock).toHaveBeenCalledWith("search_selected_1");
  });

  it("does not create an action when candidate identities are not in one compatible final-eligible group", () => {
    getSearchJobMock.mockReturnValue({ ownerUserId: "owner", status: "completed" });
    buildSummaryMock.mockReturnValue({ top10: [
      { candidateId: "private-a", iteration: 4, paramsHash: "hash-a", finalRecommendable: true, rankingCompatibilityGroup: "safe_execution_price_v1" },
      { candidateId: "private-b", iteration: 9, paramsHash: "hash-b", finalRecommendable: true, rankingCompatibilityGroup: "event_sequence_execution_price_v1" },
    ] });
    const input = buildReasoningInput({
      userId: "owner",
      query: "후보 1번과 후보 2번의 예약 구간 독립 비교 검증을 진행해줘",
      sessionId: "candidate_set_plan_incompatible",
      intentType: "research_candidate_set_validation_request",
      goal: null,
      facts: [1, 2].map((rank) => ({ labelKo: `탐색 후보 #${rank} · 후보`, value: "예약 독립 검증 가능", source: "strategy_search_jobs", fetchedAt: "2026-10-27T00:00:00.000Z" })),
      history: [],
      context: { jobId: "search_selected_1" },
      entities: emptyEntityMemory(),
    });
    const artifact = buildFallbackReasoning(input);
    expect(artifact.toolPlan).toEqual([]);
    expect(artifact.requiresApproval).toBe(false);
  });

  it("recognizes a clearly selected candidate validation request", () => {
    expect(parseIntent("후보 2번의 예약된 독립 검증을 진행해줘")).toMatchObject({
      type: "research_validation_request",
      params: { candidateRank: "2" },
    });
  });

  it("routes a selected job and candidate to an explicit approval plan", () => {
    const entities = { ...emptyEntityMemory(), jobId: "search_selected_1" };
    const route = routeConversationTurn({
      query: "후보 2번의 예약된 독립 검증을 진행해줘",
      history: [],
      entities,
      lifecycleStage: "results_review",
      pendingApprovals: [],
    });
    expect(route).toMatchObject({
      mode: "PLAN_AND_APPROVE",
      requestedReadTools: ["research.summary"],
      requestedWriteTools: ["research.validate_candidate"],
      requiresApproval: true,
      legacyIntent: "research_validation_request",
    });
  });

  it("asks for a selected job rather than guessing which research to validate", () => {
    const route = routeConversationTurn({
      query: "후보 2번의 예약된 독립 검증을 진행해줘",
      history: [],
      entities: emptyEntityMemory(),
      lifecycleStage: null,
      pendingApprovals: [],
    });
    expect(route.mode).toBe("CLARIFY_REFERENCE");
    expect(route.requestedWriteTools).toEqual([]);
    expect(route.requiresApproval).toBe(false);
  });

  it.each([
    "탐색 내부 게이트 통과 · 독립 검증 전 · 사용자 검토 정책 통과 · 예약 독립 검증 가능 · BTCUSDT · 15m",
    "탐색 내부 게이트 통과 · 독립 승인 아님 · 예약 독립 검증 가능 · BTCUSDT · 15m",
  ])("creates an approval-gated plan only for a persisted held-out-eligible candidate (%s)", (value) => {
    const input = buildReasoningInput({
      query: "후보 2번의 예약된 독립 검증을 진행해줘",
      sessionId: "agent_validation_plan",
      intentType: "research_validation_request",
      goal: null,
      facts: [
        {
          labelKo: "탐색 후보 #2 · Candidate B",
          value,
          source: "strategy_search_jobs",
          fetchedAt: "2026-10-15T00:00:00.000Z",
        },
      ],
      history: [],
      context: { jobId: "search_selected_1" },
      entities: emptyEntityMemory(),
    });
    const artifact = buildFallbackReasoning(input);
    expect(artifact).toMatchObject({ requiresApproval: true });
    expect(artifact.toolPlan).toHaveLength(1);
    expect(artifact.toolPlan[0]).toMatchObject({
      toolId: "research.validate_candidate",
      arguments: { jobId: "search_selected_1", candidateRank: 2 },
      requiresApproval: true,
    });
  });

  it.each([
    { labelKo: "탐색 후보 #2 · Candidate B", value: "검토 후보 · 최종 추천 아님 · BTCUSDT · 15m" },
    { labelKo: "탐색 후보 #1 · Candidate A", value: "탐색 내부 게이트 통과 · 독립 승인 아님 · 예약 독립 검증 불가 · BTCUSDT · 15m" },
  ])("does not create a write plan for an unqualified or mismatched candidate selection", (candidateFact) => {
    const input = buildReasoningInput({
      query: "후보 2번의 예약된 독립 검증을 진행해줘",
      sessionId: "agent_validation_plan",
      intentType: "research_validation_request",
      goal: null,
      facts: [{
        ...candidateFact,
        source: "strategy_search_jobs",
        fetchedAt: "2026-10-15T00:00:00.000Z",
      }],
      history: [],
      context: { jobId: "search_selected_1" },
      entities: emptyEntityMemory(),
    });
    const artifact = buildFallbackReasoning(input);
    expect(artifact.toolPlan).toEqual([]);
    expect(artifact.requiresApproval).toBe(false);
    expect(artifact.conclusionKo).toContain("후보");
  });
});
