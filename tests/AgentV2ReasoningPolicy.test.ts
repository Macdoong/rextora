import { describe, expect, it } from "vitest";
import {
  evaluateReasoningPolicy,
  isSafetyBlockIntent,
} from "../src/lib/rextora/agent/v2/reasoning/reasoningPolicy";
import { buildReasoningInput } from "../src/lib/rextora/agent/v2/reasoning/reasoningEngine";
import { newReasoningId } from "../src/lib/rextora/agent/v2/reasoning/reasoningSchema";
import { emptyEntityMemory } from "../src/lib/rextora/agent/conversationContext";

describe("AgentV2ReasoningPolicy", () => {
  const baseInput = buildReasoningInput({
    query: "test",
    sessionId: null,
    intentType: "prepare_search_plan",
    goal: "plan_search",
    facts: [],
    history: [],
    context: null,
    entities: emptyEntityMemory(),
  });

  it("blocks live/order/safe intents locally", () => {
    expect(isSafetyBlockIntent("start_live")).toBe(true);
    expect(isSafetyBlockIntent("execute_trade")).toBe(true);
    expect(isSafetyBlockIntent("modify_safe")).toBe(true);
    expect(isSafetyBlockIntent("prepare_search_plan")).toBe(false);
  });

  it("blocks forbidden tool ids in plan", () => {
    const artifact = {
      reasoningId: newReasoningId(),
      sessionId: null,
      goal: "live",
      userIntent: "live start",
      confidence: 0.9,
      currentStateSummary: "",
      verifiedFactRefs: [],
      assumptions: [],
      missingInformation: [],
      decision: "blocked",
      decisionReason: "",
      recommendedAction: "",
      toolPlan: [
        {
          stepId: "x",
          toolId: "live.start",
          arguments: {},
          dependsOn: [],
          purpose: "",
          expectedResult: "",
          requiresApproval: true,
          executionOrder: 1,
          onFailure: "abort" as const,
          status: "pending" as const,
        },
      ],
      requiresApproval: false,
      riskLevel: "high" as const,
      blockedReason: null,
      fallbackUsed: false,
      provider: "openai",
      model: "test",
      createdAt: new Date().toISOString(),
    };
    const result = evaluateReasoningPolicy(artifact, baseInput);
    expect(result.allow).toBe(false);
    expect(result.blocked).toBe(true);
  });

  it("allows an approval-gated historical Binance research plan", () => {
    const artifact = {
      reasoningId: newReasoningId(),
      sessionId: null,
      goal: "research BTCUSDT historical Binance market data",
      userIntent: "prepare a bounded historical research search",
      confidence: 0.9,
      currentStateSummary: "",
      verifiedFactRefs: [],
      assumptions: [],
      missingInformation: [],
      decision: "prepare historical research",
      decisionReason: "bounded simulation research",
      recommendedAction: "review the Search plan",
      toolPlan: [
        {
          stepId: "create-search",
          toolId: "search.create",
          arguments: {},
          dependsOn: [],
          purpose: "Create a bounded historical research job",
          expectedResult: "A persisted Search job awaiting explicit approval",
          requiresApproval: true,
          executionOrder: 1,
          onFailure: "abort" as const,
          status: "pending" as const,
        },
      ],
      requiresApproval: true,
      riskLevel: "high" as const,
      blockedReason: null,
      fallbackUsed: false,
      provider: "openai",
      model: "test",
      createdAt: new Date().toISOString(),
    };

    const result = evaluateReasoningPolicy(artifact, baseInput);
    expect(result.allow).toBe(true);
    expect(result.blocked).toBe(false);
    expect(result.issues).not.toContain("blocked_goal_pattern");
  });

  it("retains low-confidence untested Search proposals for explicit customer review only", () => {
    const planInput = buildReasoningInput({
      query: "BTCUSDT 15m 추세 가설을 검색할 계획을 제안해.",
      sessionId: null,
      intentType: "prepare_search_plan",
      goal: "prepare_search",
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      conversationMode: "PLAN_AND_APPROVE",
    });
    const artifact = {
      reasoningId: newReasoningId(),
      sessionId: null,
      goal: "prepare_search",
      userIntent: planInput.query,
      confidence: 0.35,
      currentStateSummary: "",
      verifiedFactRefs: [],
      assumptions: ["가설은 아직 검증되지 않았습니다."],
      missingInformation: [],
      decision: "bounded_search_plan",
      decisionReason: "The plan is proposed for customer review; no performance claim is made.",
      recommendedAction: "Review and approve the Search proposal",
      toolPlan: [
        {
          stepId: "create-search",
          toolId: "search.create",
          arguments: { createBody: {} },
          dependsOn: [],
          purpose: "Create the proposed bounded Search job",
          expectedResult: "A Search job awaiting approval",
          requiresApproval: true,
          executionOrder: 1,
          onFailure: "abort" as const,
          status: "pending" as const,
        },
        {
          stepId: "start-search",
          toolId: "search.start",
          arguments: { jobId: "$create-search.jobId" },
          dependsOn: ["create-search"],
          purpose: "Start only after the reviewed Search job is created",
          expectedResult: "The approved Search job starts",
          requiresApproval: true,
          executionOrder: 2,
          onFailure: "abort" as const,
          status: "pending" as const,
        },
      ],
      requiresApproval: true,
      riskLevel: "medium" as const,
      blockedReason: null,
      fallbackUsed: false,
      provider: "openai",
      model: "test",
      createdAt: new Date().toISOString(),
    };

    const result = evaluateReasoningPolicy(artifact, planInput);
    expect(result.allow).toBe(true);
    expect(result.issues).not.toContain("confidence_below_threshold:0.35");

    const explicitlyNegatedLiveReference = evaluateReasoningPolicy({
      ...artifact,
      userIntent:
        "Prepare a bounded historical Search plan. Do not start Paper or Live; keep every tool pending for customer approval.",
    }, planInput);
    expect(explicitlyNegatedLiveReference.allow).toBe(true);
    expect(explicitlyNegatedLiveReference.issues).not.toContain("blocked_goal_pattern");

    const unapproved = evaluateReasoningPolicy(
      { ...artifact, requiresApproval: false },
      planInput,
    );
    expect(unapproved.allow).toBe(false);
    expect(unapproved.issues).toContain("confidence_below_threshold:0.35");

    const unrelatedLowConfidence = evaluateReasoningPolicy(
      artifact,
      buildReasoningInput({
        query: "저장된 전략을 설명해.",
        sessionId: null,
        intentType: "unknown",
        goal: null,
        facts: [],
        history: [],
        context: null,
        entities: emptyEntityMemory(),
        conversationMode: "PLAN_AND_APPROVE",
      }),
    );
    expect(unrelatedLowConfidence.allow).toBe(false);
    expect(unrelatedLowConfidence.issues).toContain("confidence_below_threshold:0.35");

    const unlinkedStart = evaluateReasoningPolicy({
      ...artifact,
      toolPlan: [artifact.toolPlan[0], { ...artifact.toolPlan[1], dependsOn: [] }],
    }, planInput);
    expect(unlinkedStart.allow).toBe(false);
    expect(unlinkedStart.issues).toContain("confidence_below_threshold:0.35");

    const additionalWrite = evaluateReasoningPolicy({
      ...artifact,
      toolPlan: [
        ...artifact.toolPlan,
        {
          ...artifact.toolPlan[1],
          stepId: "extra-write",
          toolId: "paper.approve_start",
          arguments: {},
          dependsOn: ["start-search"],
          executionOrder: 3,
        },
      ],
    }, planInput);
    expect(additionalWrite.allow).toBe(false);
    expect(additionalWrite.issues).toContain("confidence_below_threshold:0.35");
  });

  it("continues to block approval-gated plans that request live orders", () => {
    const artifact = {
      reasoningId: newReasoningId(),
      sessionId: null,
      goal: "start live trading and submit an order",
      userIntent: "start_live",
      confidence: 0.9,
      currentStateSummary: "",
      verifiedFactRefs: [],
      assumptions: [],
      missingInformation: [],
      decision: "prepare",
      decisionReason: "",
      recommendedAction: "review",
      toolPlan: [
        {
          stepId: "create-search",
          toolId: "search.create",
          arguments: {},
          dependsOn: [],
          purpose: "prepare",
          expectedResult: "review",
          requiresApproval: true,
          executionOrder: 1,
          onFailure: "abort" as const,
          status: "pending" as const,
        },
      ],
      requiresApproval: true,
      riskLevel: "high" as const,
      blockedReason: null,
      fallbackUsed: false,
      provider: "openai",
      model: "test",
      createdAt: new Date().toISOString(),
    };

    const result = evaluateReasoningPolicy(artifact, baseInput);
    expect(result.allow).toBe(false);
    expect(result.blocked).toBe(true);
    expect(result.issues).toContain("blocked_goal_pattern");
  });

  it("rejects unknown tools", () => {
    const artifact = {
      reasoningId: newReasoningId(),
      sessionId: null,
      goal: "search",
      userIntent: "search",
      confidence: 0.9,
      currentStateSummary: "",
      verifiedFactRefs: [],
      assumptions: [],
      missingInformation: [],
      decision: "go",
      decisionReason: "",
      recommendedAction: "",
      toolPlan: [
        {
          stepId: "x",
          toolId: "unknown.tool",
          arguments: {},
          dependsOn: [],
          purpose: "",
          expectedResult: "",
          requiresApproval: false,
          executionOrder: 1,
          onFailure: "abort" as const,
          status: "pending" as const,
        },
      ],
      requiresApproval: false,
      riskLevel: "low" as const,
      blockedReason: null,
      fallbackUsed: false,
      provider: "openai",
      model: "test",
      createdAt: new Date().toISOString(),
    };
    const result = evaluateReasoningPolicy(artifact, baseInput);
    expect(result.allow).toBe(false);
    expect(result.issues.some((i) => i.startsWith("unknown_tool"))).toBe(true);
  });

  it("rejects a semantically empty plan for an executable intent", () => {
    const paperInput = buildReasoningInput({
      query: "이 전략 모의매매까지 준비해.",
      sessionId: null,
      intentType: "prepare_paper_plan",
      goal: "prepare_paper",
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
    });
    const artifact = {
      reasoningId: newReasoningId(),
      sessionId: null,
      goal: "prepare_paper",
      userIntent: paperInput.query,
      confidence: 0.9,
      currentStateSummary: "",
      verifiedFactRefs: [],
      assumptions: [],
      missingInformation: [],
      decision: "prepare",
      decisionReason: "verified candidate",
      recommendedAction: "review",
      toolPlan: [],
      requiresApproval: true,
      riskLevel: "medium" as const,
      blockedReason: null,
      fallbackUsed: false,
      provider: "gemini",
      model: "test",
      createdAt: new Date().toISOString(),
    };

    const result = evaluateReasoningPolicy(artifact, paperInput);
    expect(result.allow).toBe(false);
    expect(result.blocked).toBe(false);
    expect(result.issues).toContain("missing_required_tool:paper.prepare");
  });

  it("requires persisted status lookup for a search-status intent", () => {
    const statusInput = buildReasoningInput({
      query: "현재 연구가 어디까지 진행됐어?",
      sessionId: null,
      intentType: "search_status",
      goal: "monitor_search",
      facts: [],
      history: [],
      context: { route: "/dashboard", jobId: "search_test_active" },
      entities: emptyEntityMemory(),
    });
    const artifact = {
      reasoningId: newReasoningId(),
      sessionId: null,
      goal: "monitor_search",
      userIntent: statusInput.query,
      confidence: 0.9,
      currentStateSummary: "",
      verifiedFactRefs: [],
      assumptions: [],
      missingInformation: [],
      decision: "monitor",
      decisionReason: "active job",
      recommendedAction: "status",
      toolPlan: [],
      requiresApproval: false,
      riskLevel: "low" as const,
      blockedReason: null,
      fallbackUsed: false,
      provider: "gemini",
      model: "test",
      createdAt: new Date().toISOString(),
    };

    const result = evaluateReasoningPolicy(artifact, statusInput);
    expect(result.allow).toBe(false);
    expect(result.issues).toContain("missing_required_tool:search.status");
  });

  it("allows empty toolPlan for search_status when read tools were prefetched", () => {
    const statusInput = buildReasoningInput({
      query: "현재 돌아가는 탐색을 근거로 설명해.",
      sessionId: null,
      intentType: "search_status",
      goal: "monitor_search",
      facts: [
        {
          labelKo: "최근 작업 상태",
          value: "완료",
          source: "strategy_search_jobs",
          fetchedAt: new Date().toISOString(),
        },
      ],
      history: [],
      context: { route: "/dashboard", jobId: "search_test_active" },
      entities: emptyEntityMemory(),
      conversationMode: "READ_AND_ANSWER",
      taskProfile: "READ_AND_ANSWER_SIMPLE",
    });
    const artifact = {
      reasoningId: newReasoningId(),
      sessionId: null,
      goal: "monitor_search",
      userIntent: statusInput.query,
      confidence: 0.9,
      currentStateSummary: "",
      verifiedFactRefs: ["최근 작업 상태::완료"],
      assumptions: [],
      missingInformation: [],
      decision: "설명",
      decisionReason: "근거",
      recommendedAction: "none",
      toolPlan: [],
      requiresApproval: false,
      riskLevel: "low" as const,
      blockedReason: null,
      fallbackUsed: false,
      provider: "openai",
      model: "gpt-5-mini",
      createdAt: new Date().toISOString(),
      conclusionKo: "탐색이 완료되었습니다.",
      explanationKo: "최근 작업 상태가 완료로 기록되어 있습니다.",
    };

    const result = evaluateReasoningPolicy(artifact, statusInput);
    expect(result.allow).toBe(true);
    expect(result.issues).not.toContain("missing_required_tool:search.status");
  });

  it("accepts low-confidence read answers only when they cite a supplied fact", () => {
    const input = buildReasoningInput({
      query: "완료된 탐색의 상태를 설명해.",
      sessionId: null,
      intentType: "research_analysis",
      goal: "summarize persisted search evidence",
      facts: [{
        labelKo: "탐색 상태",
        value: "완료",
        source: "strategy_search_jobs",
        fetchedAt: new Date().toISOString(),
      }],
      history: [],
      context: { route: "/ai-desk", jobId: "search_policy_test" },
      entities: emptyEntityMemory(),
      conversationMode: "READ_AND_ANSWER",
      taskProfile: "READ_AND_ANSWER_SIMPLE",
    });
    const artifact = {
      reasoningId: newReasoningId(),
      sessionId: null,
      goal: "summarize persisted search evidence",
      userIntent: input.query,
      confidence: 0.2,
      currentStateSummary: "",
      verifiedFactRefs: ["탐색 상태::완료"],
      assumptions: [],
      missingInformation: [],
      decision: "탐색은 완료 상태입니다.",
      decisionReason: "저장된 작업 상태를 확인했습니다.",
      recommendedAction: "검증 근거를 검토하세요.",
      toolPlan: [],
      requiresApproval: false,
      riskLevel: "low" as const,
      blockedReason: null,
      fallbackUsed: false,
      provider: "openai",
      model: "test",
      createdAt: new Date().toISOString(),
      conclusionKo: "탐색은 완료 상태입니다.",
      explanationKo: "저장된 작업 상태에서 완료로 확인됩니다.",
    };

    expect(evaluateReasoningPolicy(artifact, input).allow).toBe(true);
    expect(evaluateReasoningPolicy({ ...artifact, verifiedFactRefs: [] }, input))
      .toMatchObject({ allow: false, issues: ["confidence_below_threshold:0.2"] });
  });
});
