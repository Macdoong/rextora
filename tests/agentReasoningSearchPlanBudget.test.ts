import { describe, expect, it } from "vitest";
import { emptyEntityMemory } from "../src/lib/rextora/agent/conversationContext";
import { buildReasoningInput } from "../src/lib/rextora/agent/v2/reasoning/reasoningEngine";
import { buildFallbackReasoning } from "../src/lib/rextora/agent/v2/reasoning/reasoningFallback";
import { validateReasoningArtifact } from "../src/lib/rextora/agent/v2/reasoning/reasoningValidator";
import {
  SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
  SEARCH_FAMILY_LABELS_KO,
  searchFamilyGatePassClaim,
  searchFamilyGatePassPrediction,
} from "../src/lib/rextora/agent/v2/research/hypothesisOutcomeEvaluation";
import type { ReasoningArtifact, ReasoningInput, ToolPlanItem } from "../src/lib/rextora/agent/v2/reasoning/reasoningTypes";

function reasoningInput(): ReasoningInput {
  return buildReasoningInput({
    query: "BTC 15분봉을 과거 데이터로 조사해줘",
    sessionId: "session_budget_test",
    intentType: "prepare_search_plan",
    goal: "bounded_historical_research",
    facts: [],
    history: [],
    context: null,
    entities: emptyEntityMemory(),
  });
}

function createSearchStep(stepId: string, executionOrder: number): ToolPlanItem {
  return {
    stepId,
    toolId: "search.create",
    arguments: {
      createBody: {
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        operatorPlan: {
          candidateBudget: 10,
          maxExperiments: 10,
          maxRuntimeMs: 60_000,
          patternSelectionMode: "manual",
          selectedSpaceIds: ["order_block"],
        },
      },
    },
    dependsOn: [],
    purpose: "Create one bounded Search job",
    expectedResult: "A persisted job awaiting approval",
    requiresApproval: true,
    executionOrder,
    onFailure: "abort",
    status: "pending",
  };
}

function artifact(toolPlan: ToolPlanItem[]): ReasoningArtifact {
  return {
    reasoningId: "reasoning_budget_test",
    sessionId: "session_budget_test",
    goal: "bounded historical research",
    userIntent: "Research BTCUSDT historical data",
    confidence: 0.95,
    currentStateSummary: "",
    verifiedFactRefs: [],
    assumptions: [],
    missingInformation: [],
    decision: "Prepare one bounded Search job",
    decisionReason: "One job can evaluate multiple candidates within its server budget.",
    recommendedAction: "Review and approve the bounded Search plan.",
    toolPlan,
    researchHypotheses: [{
      titleKo: "검증 전 탐색 가설",
      hypothesisKo: searchFamilyGatePassClaim(SEARCH_FAMILY_LABELS_KO.order_block),
      rationaleKo: "가설은 연결된 탐색 영역의 기록으로만 제한해 평가합니다.",
      testablePredictionKo: searchFamilyGatePassPrediction(SEARCH_FAMILY_LABELS_KO.order_block),
      falsificationCriteriaKo: SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
      assumptionsKo: [],
      patternSpaceId: "order_block",
      status: "untested",
    }],
    explanationKo: "승인 전 검토용 연구 계획이며 실행 결과가 아닙니다.",
    requiresApproval: true,
    riskLevel: "high",
    blockedReason: null,
    fallbackUsed: false,
    provider: "local",
    model: "test",
    createdAt: "2026-10-18T00:00:00.000Z",
  };
}

describe("bounded Search jobs in an approved reasoning plan", () => {
  it("allows one approval-gated bounded Search job", () => {
    const result = validateReasoningArtifact(
      artifact([createSearchStep("create_search", 1)]),
      reasoningInput(),
    );

    expect(result.ok).toBe(true);
  });

  it("rejects multiple Search job creations in one approval plan", () => {
    const result = validateReasoningArtifact(
      artifact([
        createSearchStep("create_search_a", 1),
        createSearchStep("create_search_b", 2),
      ]),
      reasoningInput(),
    );

    expect(result.ok).toBe(false);
    expect(result.issues).toContain("multiple_search_jobs_in_one_approval");
  });

  it("rejects a Search plan that silently omits hypotheses", () => {
    const result = validateReasoningArtifact({
      ...artifact([createSearchStep("create_search", 1)]),
      researchHypotheses: [],
      missingInformation: [],
      explanationKo: "탐색 계획을 준비했습니다.",
    }, reasoningInput());

    expect(result.ok).toBe(false);
    expect(result.issues).toContain("research_hypothesis_absence_unexplained");
  });

  it("rejects an empty research-plan artifact without a Search create step when omission is unexplained", () => {
    const result = validateReasoningArtifact({
      ...artifact([]),
      researchHypotheses: [],
      missingInformation: [],
      explanationKo: "탐색 계획을 준비했습니다.",
    }, reasoningInput());

    expect(result.ok).toBe(false);
    expect(result.issues).toContain("research_hypothesis_absence_unexplained");
  });

  it("allows an empty hypothesis list only when missing evidence is explicitly explained", () => {
    const result = validateReasoningArtifact({
      ...artifact([createSearchStep("create_search", 1)]),
      researchHypotheses: [],
      missingInformation: ["요청한 개념을 지원되는 탐색 영역에 연결할 근거가 없습니다."],
      explanationKo: "안전하고 검증 가능한 가설을 만들 수 없어 가설을 제시하지 않았습니다.",
    }, reasoningInput());

    expect(result.ok).toBe(true);
    expect(result.issues).not.toContain("research_hypothesis_absence_unexplained");
  });

  it("records why a blocked fallback research plan has no safe hypothesis without a Search step", () => {
    const artifact = buildFallbackReasoning({
      ...reasoningInput(),
      facts: [{
        labelKo: "계획 검증",
        value: "지원 가설 근거를 확인할 수 없어 계획을 차단했습니다.",
        source: "system_status",
        fetchedAt: "2026-11-09T00:00:00.000Z",
      }],
    });

    expect(artifact.researchHypotheses ?? []).toEqual([]);
    expect(artifact.missingInformation).toContain(
      "현재 확인 가능한 근거로 지원되는 탐색 영역에 안전하게 연결할 검증 가능한 가설을 구성하지 못했습니다.",
    );
    expect(artifact.explanationKo).toContain("검증 가능한 가설을 구성하지 못했습니다");
    expect(validateReasoningArtifact(artifact, reasoningInput()).issues)
      .not.toContain("research_hypothesis_absence_unexplained");
  });

  it("rejects a non-evaluable hypothesis in a research plan without a Search evidence source", () => {
    const valid = artifact([]);
    const input = { ...reasoningInput(), intentType: "research_analysis" as const };
    const hypothesis = {
      ...valid.researchHypotheses![0]!,
      hypothesisKo: "이 규칙이 유용할 수 있습니다.",
      testablePredictionKo: "결과를 살펴봅니다.",
      falsificationCriteriaKo: "원하는 기준을 충족하지 못하면 기각합니다.",
      patternSpaceId: undefined,
    };
    const result = validateReasoningArtifact({
      ...valid,
      researchHypotheses: [hypothesis],
      toolPlan: [],
    }, input);

    expect(result.ok).toBe(false);
    expect(result.issues).toEqual(["research_hypothesis_unsupported_prediction"]);
  });

  it("allows the canonical persisted gate-count hypothesis in analysis without creating another Search", () => {
    const result = validateReasoningArtifact(artifact([]), {
      ...reasoningInput(),
      intentType: "research_analysis",
    });

    expect(result.ok).toBe(true);
    expect(result.issues).not.toContain("research_hypothesis_unsupported_prediction");
  });
});
