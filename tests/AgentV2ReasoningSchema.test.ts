import { describe, expect, it } from "vitest";
import {
  extractJsonFromText,
  newReasoningId,
  parseReasoningJson,
} from "../src/lib/rextora/agent/v2/reasoning/reasoningSchema";
import { buildReasoningSystemPrompt } from "../src/lib/rextora/agent/v2/reasoning/reasoningPrompt";
import { normalizeProviderToolPlan } from "../src/lib/rextora/agent/v2/reasoning/reasoningEngine";
import { emptyEntityMemory } from "../src/lib/rextora/agent/conversationContext";
import { validateReasoningArtifact } from "../src/lib/rextora/agent/v2/reasoning/reasoningValidator";
import { buildSearchPlanDraft } from "../src/lib/rextora/agent/searchPlanDraft";
import { searchPlanToAgentPlan } from "../src/lib/rextora/agent/planDrafts";
import {
  searchFamilyGatePassClaim,
  SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
  SEARCH_FAMILY_LABELS_KO,
  searchFamilyGatePassPrediction,
} from "../src/lib/rextora/agent/v2/research/hypothesisOutcomeEvaluation";

describe("AgentV2ReasoningSchema", () => {
  it("parses valid reasoning JSON", () => {
    const raw = {
      goal: "new_search",
      userIntent: "새 탐색",
      confidence: 0.8,
      currentStateSummary: "대기 중",
      verifiedFactRefs: ["심볼::BTCUSDT"],
      assumptions: [],
      missingInformation: [],
      decision: "새 탐색을 제안합니다",
      decisionReason: "이전 결과 부족",
      recommendedAction: "탐색 계획 승인",
      toolPlan: [
        {
          stepId: "s1",
          toolId: "search.create",
          arguments: { createBody: { symbols: ["BTCUSDT"], timeframe: "15m" } },
          dependsOn: [],
          purpose: "create",
          expectedResult: "jobId",
          requiresApproval: true,
          executionOrder: 1,
          onFailure: "abort",
          status: "pending",
        },
      ],
      requiresApproval: true,
      riskLevel: "medium",
      blockedReason: null,
      conclusionKo: "새 탐색이 적절합니다.",
      explanationKo: "근거 기반 제안입니다.",
    };
    const { artifact, issues } = parseReasoningJson(raw, {
      sessionId: "sess_1",
      userIntent: "새 탐색",
      provider: "openai",
      model: "gpt-4o-mini",
    });
    expect(issues).toHaveLength(0);
    expect(artifact?.goal).toBe("new_search");
    expect(artifact?.toolPlan).toHaveLength(1);
    expect(artifact?.reasoningId).toBeTruthy();
  });

  it("parses bounded hypotheses as untested proposals and never trusts provider status", () => {
    const { artifact, issues } = parseReasoningJson({
      goal: "prepare_search_plan",
      decision: "가설을 검토합니다",
      decisionReason: "실제 결과와 분리된 사전 가설입니다",
      recommendedAction: "가설과 범위를 검토하세요",
      researchHypotheses: [{
        titleKo: "추세선 재접촉 가설",
        hypothesisKo: "지정 추세선을 재접촉한 뒤 종가가 방향을 회복하는 조건을 검토합니다.",
        rationaleKo: "이는 검증 전 가정입니다.",
        testablePredictionKo: "정의한 신호에서 이후 거래 결과를 기록합니다.",
        falsificationCriteriaKo: "사전 설정한 비용 반영 기준을 충족하지 못하면 기각합니다.",
        assumptionsKo: ["가격 캔들만으로 조건을 정의할 수 있습니다."],
        patternSpaceId: "order_block",
        status: "tested",
        totalReturn: 0.99,
      }],
    }, {
      sessionId: "session-research",
      userIntent: "BTC 15분봉 연구 가설을 세워줘",
      provider: "openai",
      model: "test-model",
    });

    expect(issues).toEqual([]);
    expect(artifact?.researchHypotheses).toEqual([{
      titleKo: "추세선 재접촉 가설",
      hypothesisKo: "지정 추세선을 재접촉한 뒤 종가가 방향을 회복하는 조건을 검토합니다.",
      rationaleKo: "이는 검증 전 가정입니다.",
      testablePredictionKo: "정의한 신호에서 이후 거래 결과를 기록합니다.",
      falsificationCriteriaKo: "사전 설정한 비용 반영 기준을 충족하지 못하면 기각합니다.",
      assumptionsKo: ["가격 캔들만으로 조건을 정의할 수 있습니다."],
      patternSpaceId: "order_block",
      status: "untested",
    }]);
    expect(JSON.stringify(artifact?.researchHypotheses)).not.toContain("totalReturn");
  });

  it("flags excessive provider hypotheses and rejects incomplete objects safely", () => {
    const one = {
      titleKo: "가설",
      hypothesisKo: "검증 전 문장입니다.",
      rationaleKo: "사전 가정입니다.",
      testablePredictionKo: "측정 가능한 결과를 확인합니다.",
      falsificationCriteriaKo: "조건을 충족하지 못하면 기각합니다.",
      assumptionsKo: [],
    };
    const { artifact, issues } = parseReasoningJson({
      goal: "research",
      decision: "가설",
      decisionReason: "검증 전",
      recommendedAction: "검토",
      researchHypotheses: [one, one, { titleKo: "불완전" }, one],
    }, {
      sessionId: null,
      userIntent: "연구 가설",
      provider: "openai",
      model: "test-model",
    });

    expect(artifact?.researchHypotheses).toHaveLength(2);
    expect(artifact?.researchHypotheses?.every((item) => item.status === "untested")).toBe(true);
    expect(issues).toContain("too_many_research_hypotheses");
    expect(issues).toContain("invalid_research_hypothesis:2");
  });

  it.each([
    ["testablePredictionKo", undefined],
    ["testablePredictionKo", "   "],
    ["falsificationCriteriaKo", undefined],
    ["falsificationCriteriaKo", "   "],
  ] as const)("rejects hypotheses with a missing or blank %s", (missingField, replacement) => {
    const hypothesis: Record<string, unknown> = {
      titleKo: "수수료 반영 FVG 가설",
      hypothesisKo: "사전 정의된 FVG 조건의 비용 반영 성과를 비교합니다.",
      rationaleKo: "이는 실행 전 검증 가설입니다.",
      testablePredictionKo: "저장된 탐색의 테스트 구간에서 기준 통과 여부를 확인합니다.",
      falsificationCriteriaKo: "완료 결과가 사전 기준을 충족하지 못하면 가설을 기각합니다.",
      assumptionsKo: [],
      patternSpaceId: "fvg",
    };
    if (replacement === undefined) delete hypothesis[missingField];
    else hypothesis[missingField] = replacement;

    const parsed = parseReasoningJson({
      goal: "prepare_search_plan",
      decision: "탐색 가설을 준비합니다.",
      decisionReason: "예측과 반증 기준이 검증 전에 정의되어야 합니다.",
      recommendedAction: "계획을 검토하세요.",
      researchHypotheses: [hypothesis],
    }, {
      sessionId: "session-invalid-hypothesis",
      userIntent: "비용을 반영한 FVG 연구 계획",
      provider: "openai",
      model: "test-model",
    });

    expect(parsed.issues).toContain("invalid_research_hypothesis:0");
    expect(parsed.artifact?.researchHypotheses).toEqual([]);
  });

  it("reports malformed hypothesis containers instead of silently treating them as absent", () => {
    const { artifact, issues } = parseReasoningJson({
      goal: "prepare_search_plan",
      decision: "가설 검토",
      decisionReason: "구조 검증",
      recommendedAction: "응답을 확인하세요",
      researchHypotheses: { titleKo: "잘못된 컨테이너" },
    }, {
      sessionId: null,
      userIntent: "연구 가설",
      provider: "openai",
      model: "test-model",
    });

    expect(artifact?.researchHypotheses).toEqual([]);
    expect(issues).toContain("researchHypotheses must be an array");
  });

  it("advertises hypothesis fields only for research intents", () => {
    const researchPrompt = buildReasoningSystemPrompt("PLAN_AND_APPROVE", "prepare_search_plan");
    expect(researchPrompt).toContain("researchHypotheses[");
    expect(researchPrompt).toContain("include 1–3 relevant, falsifiable conceptual researchHypotheses");
    expect(researchPrompt).toContain("A lack of historical performance evidence is expected before a Search");
    expect(researchPrompt).toContain("Do not mark the request blocked solely because execution is deferred until approval");
    expect(researchPrompt).toContain('A valid approval-deferred Search plan has riskLevel "medium" or "high", blockedReason null, and requiresApproval true');
    expect(researchPrompt).toContain("If riskLevel is \"blocked\" or blockedReason is non-null, toolPlan MUST be empty [] and requiresApproval MUST be false");
    expect(researchPrompt).toContain('riskLevel enum: "low" | "medium" | "high" | "blocked"');
    expect(researchPrompt).toContain("recommendedAction (non-empty string)");
    expect(buildReasoningSystemPrompt("READ_AND_ANSWER_SIMPLE", "market_status"))
      .not.toContain("researchHypotheses[");
    expect(buildReasoningSystemPrompt("READ_AND_ANSWER_SIMPLE", "research_analysis"))
      .toContain("using its exact label::value form");
    expect(researchPrompt)
      .toContain("order_block, fvg, trendline, support_resistance, supply_demand");
  });

  it("binds an explicitly mapped hypothesis to its canonical Search family in the approved plan", () => {
    const { artifact } = parseReasoningJson({
      goal: "prepare_search_plan",
      confidence: 0.9,
      decision: "탐색 계획을 준비합니다",
      decisionReason: "가설은 검증 전입니다",
      recommendedAction: "승인 전 범위를 확인하세요",
      researchHypotheses: [{
        titleKo: "오더블럭 재접촉",
        hypothesisKo: searchFamilyGatePassClaim(SEARCH_FAMILY_LABELS_KO.order_block),
        rationaleKo: "확인할 사전 가정입니다.",
        testablePredictionKo: searchFamilyGatePassPrediction(SEARCH_FAMILY_LABELS_KO.order_block),
        falsificationCriteriaKo: SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
        assumptionsKo: [],
        patternSpaceId: "order_block",
      }],
    }, {
      sessionId: "session-hypothesis-link",
      userIntent: "BTCUSDT 15m 오더블럭 연구를 준비해줘",
      provider: "openai",
      model: "test-model",
    });
    expect(artifact).toBeTruthy();
    const input = {
      query: "BTCUSDT 15m 오더블럭 연구를 준비해줘",
      sessionId: "session-hypothesis-link",
      intentType: "prepare_search_plan",
      goal: null,
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      workspace: null,
      lifecycleStage: null,
      availableToolIds: ["search.create", "search.start"],
      toolMetadata: [
        { id: "search.create", description: "create", requiresApproval: true, executionMode: "write" },
        { id: "search.start", description: "start", requiresApproval: true, executionMode: "write" },
      ],
      pendingPlan: null,
      pendingProposedAction: null,
      policiesKo: [],
    } as unknown as Parameters<typeof normalizeProviderToolPlan>[1];

    const normalized = normalizeProviderToolPlan({
      ...artifact!,
      provider: "openai",
      fallbackUsed: false,
    }, input);
    const createStep = normalized.toolPlan.find((step) => step.toolId === "search.create");
    expect(createStep?.requiresApproval).toBe(true);
    expect(createStep?.arguments).toMatchObject({
      researchHypotheses: [{ patternSpaceId: "order_block", status: "untested" }],
    });
    expect((createStep?.arguments.createBody as { operatorPlan?: { selectedSpaceIds?: string[] } })
      .operatorPlan?.selectedSpaceIds).toEqual(["order_block"]);
    expect(normalized.researchHypotheses?.[0]?.status).toBe("untested");
    const validation = validateReasoningArtifact(normalized, input);
    expect(validation.issues).toEqual([]);
    expect(validation.ok).toBe(true);

    const unsafeMapping = validateReasoningArtifact({
      ...normalized,
      researchHypotheses: normalized.researchHypotheses?.map((hypothesis) => ({
        ...hypothesis,
        patternSpaceId: "arbitrary_engine_code",
      })),
    }, input);
    expect(unsafeMapping.ok).toBe(false);
    expect(unsafeMapping.issues).toContain("research_hypothesis_invalid_pattern_space");
  });

  it("removes stale family links that the selected approval plan will not execute", () => {
    const { artifact } = parseReasoningJson({
      goal: "prepare_search_plan",
      confidence: 0.9,
      decision: "탐색 계획을 준비합니다",
      decisionReason: "가설은 검증 전입니다",
      recommendedAction: "승인 전 범위를 확인하세요",
      researchHypotheses: ["order_block", "fvg"].map((patternSpaceId) => ({
        titleKo: `${patternSpaceId} 가설`,
        hypothesisKo: searchFamilyGatePassClaim(SEARCH_FAMILY_LABELS_KO[patternSpaceId]),
        rationaleKo: "검증 전 가정입니다.",
        testablePredictionKo: searchFamilyGatePassPrediction(SEARCH_FAMILY_LABELS_KO[patternSpaceId]),
        falsificationCriteriaKo: SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
        assumptionsKo: [],
        patternSpaceId,
      })),
    }, {
      sessionId: "session-pending-family-mismatch",
      userIntent: "같은 조건으로 탐색 계획을 이어서 준비해줘",
      provider: "openai",
      model: "test-model",
    });
    const selectedDraft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "같은 조건으로 탐색 계획을 이어서 준비해줘",
      patternSpaceIds: ["order_block"],
    });
    const input = {
      query: "같은 조건으로 탐색 계획을 이어서 준비해줘",
      sessionId: "session-pending-family-mismatch",
      intentType: "prepare_search_plan",
      goal: "plan_search",
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      pendingPlan: searchPlanToAgentPlan(selectedDraft),
      availableToolIds: ["search.create", "search.start"],
      toolMetadata: [
        { id: "search.create", description: "create", requiresApproval: true, executionMode: "write" },
        { id: "search.start", description: "start", requiresApproval: true, executionMode: "write" },
      ],
    } as unknown as Parameters<typeof normalizeProviderToolPlan>[1];

    const normalized = normalizeProviderToolPlan({
      ...artifact!,
      provider: "openai",
      fallbackUsed: false,
    }, input);
    const createStep = normalized.toolPlan.find((step) => step.toolId === "search.create");
    const createHypotheses = createStep?.arguments.researchHypotheses as Array<{
      patternSpaceId?: string;
    }>;

    expect((createStep?.arguments.createBody as { operatorPlan?: { selectedSpaceIds?: string[] } })
      .operatorPlan?.selectedSpaceIds).toEqual(["order_block"]);
    expect(createHypotheses.map((hypothesis) => hypothesis.patternSpaceId)).toEqual(["order_block"]);
    expect(normalized.researchHypotheses?.map((hypothesis) => hypothesis.patternSpaceId))
      .toEqual(["order_block", undefined]);
    expect(validateReasoningArtifact(normalized, input).issues)
      .toContain("research_hypothesis_unsupported_prediction");
  });

  it("rejects missing required fields", () => {
    const { artifact, issues } = parseReasoningJson({}, {
      sessionId: null,
      userIntent: "test",
      provider: "local",
      model: "fallback",
    });
    expect(artifact).toBeNull();
    expect(issues.length).toBeGreaterThan(0);
  });

  it("extracts JSON from fenced text", () => {
    const text = '```json\n{"goal":"x","decision":"y","decisionReason":"z","recommendedAction":"a","confidence":0.5}\n```';
    const parsed = extractJsonFromText(text);
    expect(parsed).toMatchObject({ goal: "x" });
  });

  it("generates unique reasoning ids", () => {
    expect(newReasoningId()).not.toBe(newReasoningId());
  });
});
