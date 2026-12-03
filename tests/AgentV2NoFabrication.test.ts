import { describe, expect, it } from "vitest";
import {
  buildFactRefIndex,
  validateFactRefs,
  validateReasoningArtifact,
} from "../src/lib/rextora/agent/v2/reasoning/reasoningValidator";
import { buildReasoningInput } from "../src/lib/rextora/agent/v2/reasoning/reasoningEngine";
import { newReasoningId } from "../src/lib/rextora/agent/v2/reasoning/reasoningSchema";
import { emptyEntityMemory } from "../src/lib/rextora/agent/conversationContext";

describe("AgentV2NoFabrication", () => {
  const facts = [
    {
      labelKo: "심볼",
      value: "BTCUSDT",
      source: "system_status" as const,
      fetchedAt: new Date().toISOString(),
    },
  ];

  it("rejects fabricated fact references", () => {
    const artifact = {
      reasoningId: newReasoningId(),
      sessionId: null,
      goal: "search",
      userIntent: "search",
      confidence: 0.9,
      currentStateSummary: "",
      verifiedFactRefs: ["수익률::999%"],
      assumptions: [],
      missingInformation: [],
      decision: "d",
      decisionReason: "r",
      recommendedAction: "a",
      toolPlan: [],
      requiresApproval: false,
      riskLevel: "low" as const,
      blockedReason: null,
      fallbackUsed: false,
      provider: "openai",
      model: "test",
      createdAt: new Date().toISOString(),
    };
    const index = buildFactRefIndex(facts);
    const issues = validateFactRefs(artifact, index);
    expect(issues.some((i) => i.startsWith("fabricated_fact_ref"))).toBe(true);
  });

  it("accepts verified fact references", () => {
    const artifact = {
      reasoningId: newReasoningId(),
      sessionId: null,
      goal: "search",
      userIntent: "search",
      confidence: 0.9,
      currentStateSummary: "",
      verifiedFactRefs: ["심볼::BTCUSDT"],
      assumptions: [],
      missingInformation: [],
      decision: "d",
      decisionReason: "r",
      recommendedAction: "a",
      toolPlan: [],
      requiresApproval: false,
      riskLevel: "low" as const,
      blockedReason: null,
      fallbackUsed: false,
      provider: "openai",
      model: "test",
      createdAt: new Date().toISOString(),
    };
    const input = buildReasoningInput({
      query: "test",
      sessionId: null,
      intentType: "market_status",
      goal: null,
      facts,
      history: [],
      context: null,
      entities: emptyEntityMemory(),
    });
    const result = validateReasoningArtifact(artifact, input);
    expect(result.issues.some((i) => i.startsWith("fabricated_fact_ref"))).toBe(
      false,
    );
  });

  it("requires a verified fact reference for read-only research answers when evidence is supplied", () => {
    const input = buildReasoningInput({
      query: "저장된 탐색 결과를 요약해.",
      sessionId: null,
      intentType: "research_analysis",
      goal: "summarize persisted research evidence",
      facts,
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      conversationMode: "READ_AND_ANSWER",
      taskProfile: "READ_AND_ANSWER_SIMPLE",
    });
    const artifact = {
      reasoningId: newReasoningId(),
      sessionId: null,
      goal: "summarize persisted research evidence",
      userIntent: input.query,
      confidence: 0.95,
      currentStateSummary: "",
      verifiedFactRefs: [],
      assumptions: [],
      missingInformation: [],
      decision: "저장된 연구 결과를 요약합니다.",
      decisionReason: "요청된 연구 기록을 확인합니다.",
      recommendedAction: "근거를 검토하세요.",
      toolPlan: [],
      requiresApproval: false,
      riskLevel: "low" as const,
      blockedReason: null,
      fallbackUsed: false,
      provider: "openai",
      model: "test",
      createdAt: new Date().toISOString(),
      conclusionKo: "저장된 연구 결과를 요약합니다.",
      explanationKo: "제공된 기록을 바탕으로 설명합니다.",
    };

    expect(validateReasoningArtifact(artifact, input).issues)
      .toContain("missing_verified_fact_reference");
    expect(validateReasoningArtifact({
      ...artifact,
      verifiedFactRefs: ["심볼"],
    }, input).issues).toContain("missing_verified_fact_reference");
    expect(validateReasoningArtifact({
      ...artifact,
      verifiedFactRefs: ["심볼::BTCUSDT"],
    }, input)).toMatchObject({ ok: true });
  });

  it("rejects generated research hypotheses outside a research-planning intent", () => {
    const artifact = {
      reasoningId: newReasoningId(),
      sessionId: null,
      goal: "market_status",
      userIntent: "BTC status",
      confidence: 0.9,
      currentStateSummary: "",
      verifiedFactRefs: [],
      assumptions: [],
      missingInformation: [],
      decision: "시장 상태",
      decisionReason: "저장된 시장 사실만 사용합니다",
      recommendedAction: "상태를 검토하세요",
      toolPlan: [],
      researchHypotheses: [{
        titleKo: "잘못된 가설",
        hypothesisKo: "시장 상태 답변에 섞이면 안 됩니다.",
        rationaleKo: "사전 가정입니다.",
        testablePredictionKo: "결과를 확인합니다.",
        falsificationCriteriaKo: "실패하면 기각합니다.",
        assumptionsKo: [],
        status: "untested" as const,
      }],
      requiresApproval: false,
      riskLevel: "low" as const,
      blockedReason: null,
      fallbackUsed: false,
      provider: "openai",
      model: "test",
      createdAt: new Date().toISOString(),
    };
    const input = buildReasoningInput({
      query: "BTC 상태 알려줘",
      sessionId: null,
      intentType: "market_status",
      goal: null,
      facts,
      history: [],
      context: null,
      entities: emptyEntityMemory(),
    });

    const result = validateReasoningArtifact(artifact, input);
    expect(result.ok).toBe(false);
    expect(result.issues).toContain("research_hypothesis_for_non_research_intent");
  });
});
