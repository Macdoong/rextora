import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildFallbackReasoning, fallbackPlanFromReasoning } from "../src/lib/rextora/agent/v2/reasoning/reasoningFallback";
import { buildReasoningInput, runReasoningEngine, stampResearchHypothesisOrigin } from "../src/lib/rextora/agent/v2/reasoning/reasoningEngine";
import { emptyEntityMemory } from "../src/lib/rextora/agent/conversationContext";
import { reasoningToProposedAction } from "../src/lib/rextora/agent/v2/reasoning/reasoningResponseBuilder";
import { callReasoningProvider } from "../src/lib/rextora/agent/v2/reasoning/reasoningProvider";
import { invalidateProviderModelCache } from "../src/lib/rextora/agent/v2/providers/providerCatalog";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { searchPlanToAgentPlan } from "../src/lib/rextora/agent/planDrafts";
import { buildSearchPlanDraft, searchPlanDraftToFacts } from "../src/lib/rextora/agent/searchPlanDraft";
import {
  searchFamilyGatePassClaim,
  SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
  SEARCH_FAMILY_LABELS_KO,
  searchFamilyGatePassPrediction,
} from "../src/lib/rextora/agent/v2/research/hypothesisOutcomeEvaluation";

const originalProviderEnvironment = {
  provider: process.env.AI_AGENT_PROVIDER,
  geminiKey: process.env.GEMINI_API_KEY,
  openaiKey: process.env.OPENAI_API_KEY,
  monthlyCap: process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD,
  usageDir: process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR,
  auditDir: process.env.REXTORA_REASONING_AUDIT_DIR,
};
let isolatedProviderRoot = "";

beforeEach(() => {
  isolatedProviderRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-fallback-"));
  process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = path.join(isolatedProviderRoot, "usage");
  process.env.REXTORA_REASONING_AUDIT_DIR = path.join(isolatedProviderRoot, "audit");
  delete process.env.AI_AGENT_PROVIDER;
  delete process.env.GEMINI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "1";
});

afterEach(() => {
  vi.unstubAllGlobals();
  invalidateProviderModelCache();
  if (isolatedProviderRoot) fs.rmSync(isolatedProviderRoot, { recursive: true, force: true });
  isolatedProviderRoot = "";
  if (originalProviderEnvironment.provider === undefined) delete process.env.AI_AGENT_PROVIDER;
  else process.env.AI_AGENT_PROVIDER = originalProviderEnvironment.provider;
  if (originalProviderEnvironment.geminiKey === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = originalProviderEnvironment.geminiKey;
  if (originalProviderEnvironment.openaiKey === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = originalProviderEnvironment.openaiKey;
  if (originalProviderEnvironment.monthlyCap === undefined) delete process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
  else process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = originalProviderEnvironment.monthlyCap;
  if (originalProviderEnvironment.usageDir === undefined) delete process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR;
  else process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = originalProviderEnvironment.usageDir;
  if (originalProviderEnvironment.auditDir === undefined) delete process.env.REXTORA_REASONING_AUDIT_DIR;
  else process.env.REXTORA_REASONING_AUDIT_DIR = originalProviderEnvironment.auditDir;
});

const validProviderHypothesis = (patternSpaceId: string) => ({
  titleKo: `${patternSpaceId} 가설`,
  hypothesisKo: searchFamilyGatePassClaim(SEARCH_FAMILY_LABELS_KO[patternSpaceId] ?? ""),
  rationaleKo: "검증 전 가정입니다.",
  testablePredictionKo: searchFamilyGatePassPrediction(SEARCH_FAMILY_LABELS_KO[patternSpaceId] ?? ""),
  falsificationCriteriaKo: SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
  assumptionsKo: [],
  patternSpaceId,
});

function stubGeminiReasoningResponse(raw: Record<string, unknown>) {
  process.env.AI_AGENT_PROVIDER = "gemini";
  process.env.GEMINI_API_KEY = "configured-test-key";
  process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "1";
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [{ content: { parts: [{ text: JSON.stringify(raw) }] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10, totalTokenCount: 20 },
    }),
  })));
}

function researchPlanInput(userId: string | null = "provider-fallback-owner") {
  return buildReasoningInput({
    userId,
    query: "BTCUSDT 15m 연구 계획을 준비해",
    sessionId: null,
    intentType: "prepare_search_plan",
    goal: "plan_search",
    facts: [],
    history: [],
    context: null,
    entities: emptyEntityMemory(),
  });
}

function providerResearchArtifact(researchHypotheses: unknown[]) {
  return {
    goal: "prepare_search_plan",
    decision: "연구 계획을 준비합니다",
    decisionReason: "가설은 검증 전입니다",
    recommendedAction: "범위를 검토하세요",
    researchHypotheses,
  };
}

describe("AgentV2ProviderFallback", () => {
  it("accepts cited low-confidence research answers and falls back on uncited factual answers", async () => {
    const fact = {
      labelKo: "저장 탐색 상태",
      value: "완료",
      source: "strategy_search_jobs" as const,
      fetchedAt: new Date().toISOString(),
    };
    const input = buildReasoningInput({
      query: "저장된 연구 결과를 요약해 주세요.",
      userId: "provider-citation-owner",
      sessionId: null,
      intentType: "research_analysis",
      goal: null,
      facts: [fact],
      history: [],
      context: { jobId: "search_grounding_fixture" },
      entities: emptyEntityMemory(),
      conversationMode: "READ_AND_ANSWER",
      taskProfile: "READ_AND_ANSWER_SIMPLE",
    });
    const answer = (verifiedFactRefs: string[]) => ({
      goal: "summarize_persisted_research",
      userIntent: input.query,
      confidence: 0.2,
      currentStateSummary: "저장된 결과를 확인했습니다.",
      verifiedFactRefs,
      assumptions: [],
      missingInformation: [],
      decision: "탐색은 완료 상태입니다.",
      decisionReason: "저장된 작업 상태를 확인했습니다.",
      recommendedAction: "검증 근거를 확인하세요.",
      conclusionKo: "탐색은 완료 상태입니다.",
      explanationKo: "저장된 작업 상태가 완료입니다.",
      toolPlan: [],
      requiresApproval: false,
      riskLevel: "low",
    });

    stubGeminiReasoningResponse(answer(["저장 탐색 상태::완료"]));
    const cited = await runReasoningEngine(input, { turnId: "cited-research-answer-turn" });
    expect(cited.providerAttempted).toBe(true);
    expect(cited.usedFallback).toBe(false);
    expect(cited.artifact.provider).toBe("gemini");
    expect(cited.artifact.verifiedFactRefs).toEqual(["저장 탐색 상태::완료"]);

    stubGeminiReasoningResponse(answer([]));
    const uncited = await runReasoningEngine({
      ...input,
      turnId: "uncited-research-answer-turn",
    });
    expect(uncited.providerAttempted).toBe(true);
    expect(uncited.usedFallback).toBe(true);
    expect(uncited.providerErrorCategory).toBe("provider_output_validation_failed");
    expect(uncited.providerValidationIssueCodes)
      .toContain("missing_verified_fact_reference");
    expect(uncited.artifact.provider).toBe("local");
  });

  it("blocks generation before provider traffic when the owner has no spend cap", async () => {
    process.env.AI_AGENT_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "configured-test-key";
    delete process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await callReasoningProvider({
      ...researchPlanInput(),
      userId: "owner-without-spend-cap",
    }, { reasoningRequestId: "uncapped-reasoning-request" });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: false,
      attempted: false,
      errorCategory: "provider_spend_budget_not_configured",
      spendBudgetEstimate: {
        requestMaximumUsd: expect.any(Number),
        configuredLimitUsd: null,
        monthlyEstimatedCommittedUsd: null,
        minimumLimitUsd: null,
      },
    });
    expect(result.spendBudgetEstimate?.requestMaximumUsd).toBeGreaterThan(0);
  });

  it("prepares exact-job Search cancellation only for an active selected job", () => {
    const input = buildReasoningInput({
      query: "현재 탐색 작업을 취소해 주세요",
      sessionId: "session_cancel_search",
      intentType: "search_cancel_request",
      goal: "search_status",
      facts: [
        { labelKo: "작업 ID", value: "job_active_owner", source: "strategy_search_jobs", fetchedAt: new Date().toISOString() },
        { labelKo: "선택 탐색 실행 상태", value: "진행 중", source: "strategy_search_jobs", fetchedAt: new Date().toISOString() },
      ],
      history: [],
      context: null,
      entities: { ...emptyEntityMemory(), jobId: "job_active_owner" },
    });
    const proposal = buildFallbackReasoning(input);
    expect(proposal).toMatchObject({
      requiresApproval: true,
      toolPlan: [{
        toolId: "search.cancel",
        arguments: { jobId: "job_active_owner" },
        requiresApproval: true,
      }],
    });

    const terminal = buildFallbackReasoning({
      ...input,
      facts: [
        { labelKo: "작업 ID", value: "job_active_owner", source: "strategy_search_jobs", fetchedAt: new Date().toISOString() },
        { labelKo: "선택 탐색 실행 상태", value: "완료", source: "strategy_search_jobs", fetchedAt: new Date().toISOString() },
      ],
    });
    expect(terminal.requiresApproval).toBe(false);
    expect(terminal.toolPlan).toEqual([]);
  });

  it("rejects an unlisted session model before the provider generation request", async () => {
    process.env.AI_AGENT_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "configured-test-key";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      models: [{
        name: "models/gemini-2.5-flash",
        supportedGenerationMethods: ["generateContent"],
      }],
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await callReasoningProvider(researchPlanInput(), {
      sessionSelection: { provider: "gemini", model: "gemini-unlisted-expensive-model" },
    });

    expect(result).toMatchObject({
      ok: false,
      attempted: false,
      errorCategory: "provider_model_not_supported",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/models?");
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain(":generateContent");
  });

  it("fails closed when the session model catalog cannot be verified", async () => {
    process.env.AI_AGENT_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "configured-test-key";
    const fetchMock = vi.fn(async () => { throw new Error("catalog unavailable"); });
    vi.stubGlobal("fetch", fetchMock);

    const result = await callReasoningProvider(researchPlanInput(), {
      sessionSelection: { provider: "gemini", model: "gemini-2.5-flash" },
    });

    expect(result).toMatchObject({
      ok: false,
      attempted: false,
      errorCategory: "provider_model_catalog_unavailable",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("blocks a configured spend-capped provider request without an authenticated owner", async () => {
    process.env.AI_AGENT_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "configured-test-key";
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "1";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await callReasoningProvider(researchPlanInput(null));

    expect(result).toMatchObject({
      ok: false,
      attempted: false,
      errorCategory: "provider_usage_unavailable",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects malformed provider hypotheses and uses the local research plan", async () => {
    stubGeminiReasoningResponse(providerResearchArtifact([
      validProviderHypothesis("order_block"),
      { titleKo: "필드가 불완전한 가설" },
    ]));

    const result = await runReasoningEngine(researchPlanInput());

    expect(result.providerAttempted).toBe(true);
    expect(result.usedFallback).toBe(true);
    expect(result.providerErrorCategory).toBe("provider_output_schema_invalid");
    expect(result.providerSchemaIssueCodes).toContain("research_hypothesis_fields_invalid");
    expect(JSON.stringify(result.providerSchemaIssueCodes)).not.toContain("필드가 불완전한 가설");
    expect(result.artifact.provider).toBe("local");
    expect(result.artifact.researchHypotheses?.every((hypothesis) =>
      hypothesis.origin === "local_fallback",
    )).toBe(true);
  });

  it("rejects a provider Search plan that silently omits a hypothesis and falls back locally", async () => {
    stubGeminiReasoningResponse(providerResearchArtifact([]));

    const result = await runReasoningEngine(researchPlanInput());
    const createStep = result.artifact.toolPlan.find((step) => step.toolId === "search.create");

    expect(result.providerAttempted).toBe(true);
    expect(result.usedFallback).toBe(true);
    expect(result.providerErrorCategory).toBe("provider_output_validation_failed");
    expect(result.providerValidationIssueCodes).toContain("research_hypothesis_absence_unexplained");
    expect(result.artifact.provider).toBe("local");
    expect(result.artifact.researchHypotheses?.length).toBeGreaterThan(0);
    expect(result.artifact.researchHypotheses?.every((hypothesis) =>
      hypothesis.origin === "local_fallback" &&
      hypothesis.testablePredictionKo.trim().length > 0 &&
      hypothesis.falsificationCriteriaKo.trim().length > 0,
    )).toBe(true);
    expect(createStep?.arguments.researchHypotheses).toMatchObject(
      result.artifact.researchHypotheses,
    );
  });

  it("rejects non-evaluable provider hypothesis text and uses the evidence-aligned local fallback", async () => {
    stubGeminiReasoningResponse(providerResearchArtifact([{
      ...validProviderHypothesis("order_block"),
      testablePredictionKo: "오더블럭 규칙은 변동성 조정 수익률을 높일 것입니다.",
      falsificationCriteriaKo: "수익률이 낮으면 해당 규칙을 기각합니다.",
    }]));

    const result = await runReasoningEngine(researchPlanInput());
    const createStep = result.artifact.toolPlan.find((step) => step.toolId === "search.create");

    expect(result.usedFallback).toBe(true);
    expect(result.providerErrorCategory).toBe("provider_output_validation_failed");
    expect(result.providerValidationIssueCodes).toContain("research_hypothesis_unsupported_prediction");
    expect(result.artifact.researchHypotheses?.every((hypothesis) =>
      hypothesis.origin === "local_fallback" &&
      hypothesis.testablePredictionKo === searchFamilyGatePassPrediction(
        SEARCH_FAMILY_LABELS_KO[hypothesis.patternSpaceId ?? ""] ?? "",
      ) &&
      hypothesis.falsificationCriteriaKo === SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
    )).toBe(true);
    expect(createStep?.arguments.researchHypotheses).toMatchObject(result.artifact.researchHypotheses);
  });

  it.each([
    ["return", "수수료 반영 총수익률이 높아질 것입니다.", "총수익률이 낮으면 전략을 기각합니다."],
    ["drawdown", "최대 낙폭이 낮아질 것입니다.", "최대 낙폭이 기준을 넘으면 기각합니다."],
    ["cost robustness", "수수료와 슬리피지 스트레스에서도 수익성을 유지할 것입니다.", "비용 스트레스 후 수익이 사라지면 기각합니다."],
    ["out-of-sample", "미사용 검증 구간에서도 성과가 유지될 것입니다.", "검증 구간 성과가 낮으면 기각합니다."],
    ["market regime", "상승·하락 모든 시장 국면에서 안정적인 성과를 낼 것입니다.", "한 국면이라도 성과 기준을 충족하지 못하면 기각합니다."],
  ] as const)("does not represent unsupported %s objectives as Search-testable hypotheses", async (_objective, prediction, falsification) => {
    stubGeminiReasoningResponse(providerResearchArtifact([{
      ...validProviderHypothesis("order_block"),
      hypothesisKo: `오더블럭 규칙은 ${prediction}`,
      testablePredictionKo: prediction,
      falsificationCriteriaKo: falsification,
    }]));

    const result = await runReasoningEngine(researchPlanInput());
    const createStep = result.artifact.toolPlan.find((step) => step.toolId === "search.create");

    expect(result.providerAttempted).toBe(true);
    expect(result.usedFallback).toBe(true);
    expect(result.providerErrorCategory).toBe("provider_output_validation_failed");
    expect(result.providerValidationIssueCodes).toContain("research_hypothesis_unsupported_prediction");
    expect(result.artifact.provider).toBe("local");
    expect(result.artifact.researchHypotheses?.length).toBeGreaterThan(0);
    expect(result.artifact.researchHypotheses?.every((hypothesis) =>
      hypothesis.origin === "local_fallback" &&
      hypothesis.hypothesisKo === searchFamilyGatePassClaim(
        SEARCH_FAMILY_LABELS_KO[hypothesis.patternSpaceId ?? ""] ?? "",
      ) &&
      hypothesis.testablePredictionKo === searchFamilyGatePassPrediction(
        SEARCH_FAMILY_LABELS_KO[hypothesis.patternSpaceId ?? ""] ?? "",
      ) &&
      hypothesis.falsificationCriteriaKo === SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
    )).toBe(true);
    expect(createStep?.arguments.researchHypotheses).toMatchObject(result.artifact.researchHypotheses);
    expect(JSON.stringify(createStep?.arguments.researchHypotheses)).not.toMatch(/총수익률|최대 낙폭|비용 스트레스|검증 구간|시장 국면/);
  });

  it("rejects a free-form hypothesis claim even when its prediction uses the supported count rule", async () => {
    stubGeminiReasoningResponse(providerResearchArtifact([{
      ...validProviderHypothesis("order_block"),
      hypothesisKo: "오더블럭 진입은 변동성 조정 수익률을 높일 것입니다.",
    }]));

    const result = await runReasoningEngine(researchPlanInput());

    expect(result.usedFallback).toBe(true);
    expect(result.providerErrorCategory).toBe("provider_output_validation_failed");
    expect(result.providerValidationIssueCodes).toContain("research_hypothesis_unsupported_prediction");
    expect(result.artifact.researchHypotheses?.every((hypothesis) =>
      hypothesis.origin === "local_fallback" &&
      hypothesis.hypothesisKo === searchFamilyGatePassClaim(
        SEARCH_FAMILY_LABELS_KO[hypothesis.patternSpaceId ?? ""] ?? "",
      ),
    )).toBe(true);
  });

  it("rejects a provider Search plan that omits the researchHypotheses field and falls back locally", async () => {
    const { researchHypotheses: _omitted, ...providerPlanWithoutHypothesisField } =
      providerResearchArtifact([]);
    stubGeminiReasoningResponse(providerPlanWithoutHypothesisField);

    const result = await runReasoningEngine(researchPlanInput());
    const createStep = result.artifact.toolPlan.find((step) => step.toolId === "search.create");

    expect(result.providerAttempted).toBe(true);
    expect(result.usedFallback).toBe(true);
    expect(result.providerErrorCategory).toBe("provider_output_validation_failed");
    expect(result.providerValidationIssueCodes).toContain("research_hypothesis_absence_unexplained");
    expect(result.artifact.provider).toBe("local");
    expect(result.artifact.researchHypotheses?.length).toBeGreaterThan(0);
    expect(result.artifact.researchHypotheses?.every((hypothesis) =>
      hypothesis.origin === "local_fallback" &&
      hypothesis.testablePredictionKo.trim().length > 0 &&
      hypothesis.falsificationCriteriaKo.trim().length > 0,
    )).toBe(true);
    expect(createStep?.arguments.researchHypotheses).toMatchObject(
      result.artifact.researchHypotheses,
    );
  });

  it("records successful Search-plan hypothesis provenance from the actual provider execution", async () => {
    stubGeminiReasoningResponse({
      ...providerResearchArtifact([
        validProviderHypothesis("order_block"),
        validProviderHypothesis("fvg"),
      ]),
      confidence: 0.9,
    });

    const result = await runReasoningEngine(researchPlanInput());
    const searchCreate = result.artifact.toolPlan.find((step) => step.toolId === "search.create");

    expect(result.providerAttempted).toBe(true);
    expect(result.usedFallback).toBe(false);
    expect(result.artifact.provider).toBe("gemini");
    expect(result.artifact.researchHypotheses?.map((hypothesis) => hypothesis.origin)).toEqual([
      "provider_model",
      "provider_model",
    ]);
    expect(searchCreate?.arguments.researchHypotheses).toMatchObject([
      { patternSpaceId: "order_block", origin: "provider_model" },
      { patternSpaceId: "fvg", origin: "provider_model" },
    ]);
  });

  it("fails closed when Gemini signals that generation stopped at its output-token limit", async () => {
    process.env.AI_AGENT_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "configured-test-key";
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{
          finishReason: "MAX_TOKENS",
          content: { parts: [{ text: JSON.stringify(providerResearchArtifact([])) }] },
        }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 8000, totalTokenCount: 8100 },
      }),
    })));

    const result = await runReasoningEngine(researchPlanInput());

    expect(result).toMatchObject({
      providerAttempted: true,
      usedFallback: true,
      providerErrorCategory: "provider_output_incomplete",
    });
    expect(result.providerErrorKo).toContain("출력 한도");
  });

  it("rejects duplicate provider pattern families through output validation", async () => {
    stubGeminiReasoningResponse(providerResearchArtifact([
      validProviderHypothesis("order_block"),
      validProviderHypothesis("order_block"),
    ]));

    const result = await runReasoningEngine(researchPlanInput());

    expect(result.providerAttempted).toBe(true);
    expect(result.usedFallback).toBe(true);
    expect(result.providerErrorCategory).toBe("provider_output_validation_failed");
    expect(result.artifact.provider).toBe("local");
    const searchCreate = result.artifact.toolPlan.find((step) => step.toolId === "search.create");
    expect(searchCreate?.arguments.researchHypotheses).toMatchObject([
      { patternSpaceId: "order_block", origin: "local_fallback" },
      { patternSpaceId: "fvg", origin: "local_fallback" },
    ]);
  });

  it("plans the exact numbered report candidate and never falls back to top one", () => {
    const base = buildReasoningInput({
      query: "후보 2를 전략으로 등록해줘",
      sessionId: "candidate_rank_test",
      intentType: "results_promote_request",
      goal: null,
      facts: [
        { labelKo: "탐색 후보 #1 · first", value: "BTCUSDT", source: "strategy_search_jobs", fetchedAt: new Date().toISOString() },
        { labelKo: "탐색 후보 #2 · selected", value: "ETHUSDT", source: "strategy_search_jobs", fetchedAt: new Date().toISOString() },
      ],
      history: [],
      context: { jobId: "search_selected" },
      entities: emptyEntityMemory(),
    });

    expect(buildFallbackReasoning(base).toolPlan[0]).toMatchObject({
      toolId: "results.promote",
      arguments: {
        jobId: "search_selected",
        mode: "single",
        candidateRank: 2,
        idempotencyKey: "results:search_selected:promote_rank_2",
      },
      purpose: "사용자가 선택한 후보 2를 전략으로 등록",
      requiresApproval: true,
    });

    const missingCandidate = buildFallbackReasoning({
      ...base,
      facts: [base.facts[0]!],
    });
    expect(missingCandidate.toolPlan).toHaveLength(0);
    expect(missingCandidate.requiresApproval).toBe(false);
    expect(missingCandidate.conclusionKo).toContain("최상위 후보로 자동 대체하지 않았으니");
  });

  it("builds exact approved pause and resume controls from verified job context", () => {
    const pauseInput = buildReasoningInput({
      query: "현재 작업 중지해",
      sessionId: null,
      intentType: "search_pause_request",
      goal: "pause_search",
      facts: [],
      history: [],
      context: { jobId: "search_exact" },
      entities: emptyEntityMemory(),
    });
    expect(buildFallbackReasoning(pauseInput).toolPlan[0]).toMatchObject({
      toolId: "search.pause",
      arguments: { jobId: "search_exact" },
      requiresApproval: true,
    });
    const resumeArtifact = buildFallbackReasoning({
      ...pauseInput,
      query: "다시 시작해",
      intentType: "search_resume_request",
    });
    expect(resumeArtifact.toolPlan[0]).toMatchObject({
      toolId: "search.start",
      arguments: { jobId: "search_exact" },
    });
    expect(reasoningToProposedAction(resumeArtifact)).toMatchObject({
      summary: "현재 탐색 재개",
      jobId: "search_exact",
      requiresApproval: true,
    });
  });

  it("falls back deterministically when provider unavailable", async () => {
    const input = buildReasoningInput({
      userId: "provider-fallback-owner",
      query: "새 전략 탐색해",
      sessionId: null,
      intentType: "prepare_search_plan",
      goal: "plan_search",
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
    });
    const artifact = buildFallbackReasoning(input);
    expect(artifact.fallbackUsed).toBe(true);
    expect(artifact.provider).toBe("local");
    expect(artifact.conclusionKo).toBeTruthy();
    expect(artifact.toolPlan.length).toBeGreaterThan(0);
    expect(artifact.researchHypotheses).toMatchObject([
      {
        patternSpaceId: "order_block",
        status: "untested",
        testablePredictionKo: "완료된 탐색의 저장 결과에서 오더블럭 계열의 내부 통과 후보가 한 개 이상 기록되는지 확인합니다.",
      },
      {
        patternSpaceId: "fvg",
        status: "untested",
        testablePredictionKo: "완료된 탐색의 저장 결과에서 FVG 계열의 내부 통과 후보가 한 개 이상 기록되는지 확인합니다.",
      },
    ]);
    expect(artifact.researchHypotheses?.every((hypothesis) =>
      !/\d+(?:\.\d+)?\s*%|승률|수익률|추천/i.test(
        `${hypothesis.hypothesisKo} ${hypothesis.testablePredictionKo}`,
      ),
    )).toBe(true);
    expect(artifact.toolPlan.find((step) => step.toolId === "search.create")?.arguments.researchHypotheses)
      .toEqual(artifact.researchHypotheses);
  });

  it("stamps Search-plan hypothesis origin from trusted server state and overwrites supplied origin", () => {
    const input = buildReasoningInput({
      query: "새 전략 탐색해",
      sessionId: null,
      intentType: "prepare_search_plan",
      goal: "plan_search",
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
    });
    const fallbackArtifact = buildFallbackReasoning(input);
    const createStep = fallbackArtifact.toolPlan.find((step) => step.toolId === "search.create");
    expect(createStep).toBeDefined();
    const forgedArtifact = {
      ...fallbackArtifact,
      researchHypotheses: fallbackArtifact.researchHypotheses?.map((hypothesis) => ({
        ...hypothesis,
        origin: "provider_model" as const,
      })),
      toolPlan: fallbackArtifact.toolPlan.map((step) => step.toolId === "search.create"
        ? {
            ...step,
            arguments: {
              ...step.arguments,
              researchHypotheses: (step.arguments.researchHypotheses as Array<Record<string, unknown>>)
                .map((hypothesis) => ({ ...hypothesis, origin: "provider_model" })),
            },
          }
        : step),
    };

    const localStamped = stampResearchHypothesisOrigin(forgedArtifact, "local_fallback");
    expect(localStamped.researchHypotheses).toMatchObject([
      { origin: "local_fallback" },
      { origin: "local_fallback" },
    ]);
    expect(localStamped.toolPlan.find((step) => step.toolId === "search.create")?.arguments.researchHypotheses)
      .toMatchObject([{ origin: "local_fallback" }, { origin: "local_fallback" }]);
    const providerStamped = stampResearchHypothesisOrigin(forgedArtifact, "provider_model");
    expect(providerStamped.researchHypotheses).toMatchObject([
      { origin: "provider_model" },
      { origin: "provider_model" },
    ]);
    expect(providerStamped.toolPlan.find((step) => step.toolId === "search.create")?.arguments.researchHypotheses)
      .toMatchObject([{ origin: "provider_model" }, { origin: "provider_model" }]);
  });

  it("preserves verified Search identity when entity memory is empty", () => {
    const input = buildReasoningInput({
      query: "BTCUSDT 15분봉 새 탐색 계획을 준비해줘.",
      sessionId: null,
      intentType: "prepare_search_plan",
      goal: "plan_search",
      facts: [
        { labelKo: "초안 심볼", value: "BTCUSDT", source: "strategy_search_jobs", fetchedAt: new Date().toISOString() },
        { labelKo: "초안 타임프레임", value: "15m", source: "strategy_search_jobs", fetchedAt: new Date().toISOString() },
        { labelKo: "초안 패턴", value: "Order Block + Fair Value Gap", source: "strategy_search_jobs", fetchedAt: new Date().toISOString() },
      ],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
    });

    const artifact = buildFallbackReasoning(input);
    const create = artifact.toolPlan.find((step) => step.toolId === "search.create");
    expect(create?.arguments.createBody).toMatchObject({
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      operatorPlan: { selectedSpaceIds: ["order_block", "fvg"] },
    });
  });

  it("blocks live requests in fallback", () => {
    const input = buildReasoningInput({
      query: "Live 시작해",
      sessionId: null,
      intentType: "start_live",
      goal: "blocked_live",
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
    });
    const artifact = buildFallbackReasoning(input);
    expect(artifact.riskLevel).toBe("blocked");
    expect(artifact.toolPlan).toHaveLength(0);
  });

  it("prepares an executable paper plan from verified strategy facts", () => {
    ensureStrategyStore();
    const strategy = createStrategy({
      name: "Paper fallback identity fixture",
      ownerUserId: "paper-fallback-owner",
    });
    const input = buildReasoningInput({
      query: "이 전략 모의매매까지 준비해.",
      sessionId: null,
      intentType: "prepare_paper_plan",
      goal: "prepare_paper",
      userId: "paper-fallback-owner",
      facts: [
        {
          labelKo: "후보 전략 ID",
          value: strategy.id,
          source: "strategy_store",
          fetchedAt: new Date().toISOString(),
        },
        {
          labelKo: "후보 전략",
          value: "테스트 전략",
          source: "strategy_store",
          fetchedAt: new Date().toISOString(),
        },
      ],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
    });

    const artifact = buildFallbackReasoning(input);
    expect(artifact.requiresApproval).toBe(true);
    expect(artifact.toolPlan).toHaveLength(1);
    expect(artifact.toolPlan[0]?.toolId).toBe("paper.prepare");
    expect(artifact.toolPlan[0]?.arguments).toMatchObject({
      strategyId: strategy.id,
      strategyHash: strategy.strategyHash,
    });
    expect(fallbackPlanFromReasoning(artifact, input.facts)?.typedCommand).toMatchObject({
      strategyHash: strategy.strategyHash,
      parameters: {
        strategyId: strategy.id,
        strategyHash: strategy.strategyHash,
      },
    });
    expect(artifact.toolPlan[0]?.arguments).not.toHaveProperty("requireApproval");
    expect(reasoningToProposedAction(artifact)).toMatchObject({
      actionType: "open_paper_approval",
      targetRoute: "/paper-trading",
      strategyId: strategy.id,
      requiresApproval: true,
    });
  });

  it("targets the persisted active job when status fallback uses verified facts", () => {
    const input = buildReasoningInput({
      query: "현재 연구가 어디까지 진행됐어?",
      sessionId: null,
      intentType: "search_status",
      goal: "monitor_search",
      facts: [
        {
          labelKo: "최근 작업 ID",
          value: "search_verified_active",
          source: "strategy_search_jobs",
          fetchedAt: new Date().toISOString(),
        },
      ],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
    });

    const artifact = buildFallbackReasoning(input);
    expect(artifact.toolPlan).toHaveLength(1);
    expect(artifact.toolPlan[0]).toMatchObject({
      toolId: "search.status",
      arguments: { jobId: "search_verified_active" },
      requiresApproval: false,
    });
  });

  it("keeps status and continuation controls local and deterministic", async () => {
    const input = buildReasoningInput({
      query: "이어서 진행해",
      sessionId: "agent_provider_abort_safe",
      intentType: "continue_session",
      goal: "continue_session",
      facts: [{
        labelKo: "최근 작업 ID",
        value: "search_verified_active",
        source: "strategy_search_jobs",
        fetchedAt: new Date().toISOString(),
      }],
      history: [],
      context: { jobId: "search_verified_active" },
      entities: emptyEntityMemory(),
    });
    const result = await runReasoningEngine(input);
    expect(result.artifact.provider).toBe("local");
    expect(result.artifact.toolPlan[0]).toMatchObject({
      toolId: "search.status",
      arguments: { jobId: "search_verified_active" },
    });
  });

  it("converts an aborted provider response body into a fallback signal", async () => {
    process.env.AI_AGENT_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "configured-test-key";
    vi.stubGlobal("fetch", vi.fn(async () => ({
      json: async () => {
        const error = new Error("body aborted");
        error.name = "AbortError";
        throw error;
      },
    })));
    const input = buildReasoningInput({
      userId: "provider-fallback-owner",
      query: "새 전략 탐색해",
      sessionId: null,
      intentType: "prepare_search_plan",
      goal: "plan_search",
      facts: [], history: [], context: null, entities: emptyEntityMemory(),
    });
    const result = await callReasoningProvider(input, { reasoningRequestId: "aborted-body-reasoning-request" });
    expect(result.ok).toBe(false);
    expect(result.errorKo).toContain("시간 초과");
    expect(result.parsed.artifact).toBeNull();
  });

  it("does not call an external provider when the complete planning prompt exceeds its byte budget", async () => {
    process.env.AI_AGENT_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "configured-test-key";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const input = {
      ...buildReasoningInput({
        userId: "provider-fallback-owner",
        query: "새 전략 탐색해",
        sessionId: "agent_large_prompt_test",
        intentType: "prepare_search_plan",
        goal: "plan_search",
        facts: Array.from({ length: 250 }, (_, index) => ({
          labelKo: `검증 사실 ${index}`,
          value: "검증된 입력 ".repeat(30),
          source: "strategy_search_jobs" as const,
          fetchedAt: new Date().toISOString(),
        })),
        history: [],
        context: null,
        entities: emptyEntityMemory(),
      }),
      taskProfile: "PLAN_AND_APPROVE" as const,
      toolMetadata: Array.from({ length: 150 }, (_, index) => ({
        id: `test_tool_${index}`,
        description: "도구 설명 ".repeat(80),
        requiresApproval: true,
        executionMode: "write" as const,
      })),
    };

    const result = await callReasoningProvider(input);

    expect(result).toMatchObject({
      ok: false,
      provider: "local",
      attempted: false,
      parsed: { issues: ["reasoning_input_budget_exceeded"] },
    });
    expect(result.errorKo).toContain("외부 모델을 호출하지 않았습니다");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not propose canceling a completed Search during a follow-up research run", () => {
    const input = buildReasoningInput({
      query: "실패 원인을 분석하고 다른 설정으로 다시 해",
      sessionId: "agent_followup_completed",
      intentType: "research_analysis",
      goal: "plan_search",
      facts: [{
        labelKo: "선택 탐색 실행 상태",
        value: "완료",
        source: "strategy_search_jobs",
        fetchedAt: new Date().toISOString(),
      }],
      history: [],
      context: { jobId: "search_already_completed" },
      entities: emptyEntityMemory(),
    });

    const artifact = buildFallbackReasoning(input);

    expect(artifact.toolPlan.map((step) => step.toolId)).toEqual([
      "search.create",
      "search.start",
    ]);
  });

  it("keeps active-job replacement approval-gated and blocks replacement when status is unknown", () => {
    const buildInput = (status?: string) => {
      const priorObjective = "BTCUSDT 15m EMA trend-following 전략을 탐색해 주세요.";
      const facts = searchPlanDraftToFacts(buildSearchPlanDraft({
        requestedSymbol: "BTCUSDT",
        requestedTimeframe: "15m",
        researchObjectiveKo: priorObjective,
      }));
      if (status) facts.unshift({
          labelKo: "선택 탐색 실행 상태",
          value: status,
          source: "strategy_search_jobs",
          fetchedAt: new Date().toISOString(),
        });
      return buildReasoningInput({
        query: "현재 탐색을 취소하고 다른 설정으로 다시 해",
        sessionId: "agent_followup_active",
        intentType: "research_analysis",
        goal: "plan_search",
        facts,
        history: [],
        context: { jobId: "search_active" },
        entities: emptyEntityMemory(),
      });
    };

    const running = buildFallbackReasoning(buildInput("진행 중"));
    expect(running.toolPlan.map((step) => step.toolId), running.blockedReason ?? running.conclusionKo).toEqual([
      "search.cancel",
      "search.create",
      "search.start",
    ]);
    expect(running.toolPlan.every((step) => step.requiresApproval)).toBe(true);

    const unknown = buildFallbackReasoning(buildInput());
    expect(unknown.toolPlan).toEqual([]);
    expect(unknown.riskLevel).toBe("blocked");
    expect(unknown.blockedReason).toContain("실행 상태를 확인하지 못했습니다");
  });

  it("does not mistake a one-hour timeframe follow-up for cancelling and replacing the selected Search", () => {
    const input = buildReasoningInput({
      query: "같은 조건으로 1시간봉 탐색 계획을 준비해 주세요.",
      sessionId: "agent_completed_search_followup",
      intentType: "prepare_search_plan",
      goal: "plan_search",
      facts: [{
        labelKo: "선택 탐색 실행 상태",
        value: "완료",
        source: "strategy_search_jobs",
        fetchedAt: new Date().toISOString(),
      }],
      history: [],
      context: { jobId: "search_completed_followup" },
      entities: emptyEntityMemory(),
    });

    const artifact = buildFallbackReasoning(input);
    expect(artifact.toolPlan).toEqual([]);
    expect(artifact.requiresApproval).toBe(false);
    expect(artifact.conclusionKo).toContain("이전 탐색 목표를 확인하지 못해");
  });

  it("preserves verified guardrails when changing timeframe from a pending Search plan", () => {
    const objective = "BTCUSDT 15분봉에서 최대 낙폭 12% 이하, 최소 거래 30회 이상, 최소 수익률 5% 이상으로 탐색 계획을 준비해 주세요.";
    const priorDraft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });
    const input = buildReasoningInput({
      query: "같은 조건으로 1시간봉 탐색 계획을 준비해 주세요.",
      sessionId: "agent_pending_search_followup",
      intentType: "prepare_search_plan",
      goal: "plan_search",
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      pendingPlan: searchPlanToAgentPlan(priorDraft),
    });

    const artifact = buildFallbackReasoning(input);
    const create = artifact.toolPlan.find((step) => step.toolId === "search.create");
    expect(create?.arguments.createBody).toMatchObject({
      symbols: ["BTCUSDT"],
      timeframe: "1h",
      passPolicy: { thresholds: { maxMdd: -0.12, minTradeCount: 30, minTotalReturn: 0.05 } },
    });
    expect(create?.arguments.researchObjectiveKo).toContain(objective);
    expect(artifact.toolPlan.map((step) => step.toolId)).toEqual(["search.create", "search.start"]);
    expect(artifact.toolPlan.every((step) => step.requiresApproval)).toBe(true);
  });

  it("surfaces the authoritative Search validation reason instead of a generic fallback", () => {
    const reason = "사용자 목표의 거래 비용 조건(펀딩비)을 안전하게 비용 설정에 연결할 수 없습니다. 탐색 화면에서 비용 가정을 직접 확인하세요.";
    const input = buildReasoningInput({
      query: "수수료와 펀딩비를 현실적으로 고려해서 BTCUSDT 15분봉 전략을 조사해 주세요.",
      sessionId: "agent_search_validation_reason",
      intentType: "prepare_search_plan",
      goal: "plan_search",
      facts: [{
        labelKo: "초안 검증",
        value: reason,
        source: "system_status",
        fetchedAt: new Date().toISOString(),
      }],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
    });

    const artifact = buildFallbackReasoning(input);
    expect(artifact.blockedReason).toContain("거래 비용 조건");
    expect(artifact.blockedReason).toContain("탐색 화면");
    expect(artifact.conclusionKo).toContain("거래 비용 조건");
    expect(artifact.toolPlan).toEqual([]);
    expect(artifact.requiresApproval).toBe(false);
  });
});
