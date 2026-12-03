import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const approvedExecutionMock = vi.hoisted(() => ({ executeApprovedToolPlan: vi.fn() }));
const routeToolMocks = vi.hoisted(() => ({
  executeTool: vi.fn(),
  interceptExecuteTool: false,
  interceptResearchProjection: false,
  projectedReport: null as unknown,
}));

vi.mock("@/src/lib/rextora/agent/v2/reasoning", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/src/lib/rextora/agent/v2/reasoning")>();
  return { ...actual, executeApprovedToolPlan: approvedExecutionMock.executeApprovedToolPlan };
});

vi.mock("@/src/lib/rextora/agent/providerConfig", () => ({
  getProviderConfig: () => ({
    provider: "gemini",
    openaiConfigured: false,
    geminiConfigured: true,
    openaiModel: "gpt-5-mini",
    geminiModel: "gemini-2.5-flash",
  }),
  getProviderKey: () => "test-only-provider-key",
}));

vi.mock("@/src/lib/rextora/agent/v2/tools/toolExecutor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/src/lib/rextora/agent/v2/tools/toolExecutor")>();
  return {
    ...actual,
    executeTool: (...args: Parameters<typeof actual.executeTool>) =>
      routeToolMocks.interceptExecuteTool
        ? routeToolMocks.executeTool(...args)
        : actual.executeTool(...args),
  };
});

vi.mock("@/src/lib/rextora/agent/agentDataFetcher", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/src/lib/rextora/agent/agentDataFetcher")>();
  return {
    ...actual,
    fetchFactsForIntent: (...args: Parameters<typeof actual.fetchFactsForIntent>) =>
      routeToolMocks.interceptResearchProjection
        ? Promise.resolve([{
            labelKo: "격리된 검색 근거",
            value: "테스트에서 제공한 저장 요약 근거입니다.",
            source: "system_status" as const,
            fetchedAt: "2026-01-01T00:00:00.000Z",
          }])
        : actual.fetchFactsForIntent(...args),
    factsFromResearchReport: (report: Parameters<typeof actual.factsFromResearchReport>[0]) =>
      routeToolMocks.interceptResearchProjection ? [] : actual.factsFromResearchReport(report),
  };
});

vi.mock("@/src/lib/rextora/agent/v2/research/researchReport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/src/lib/rextora/agent/v2/research/researchReport")>();
  return {
    ...actual,
    projectCustomerResearchReport: (report: Parameters<typeof actual.projectCustomerResearchReport>[0]) =>
      routeToolMocks.interceptResearchProjection
        ? routeToolMocks.projectedReport
        : actual.projectCustomerResearchReport(report),
  };
});

vi.mock("@/src/lib/rextora/agent/v2/providers/providerCatalog", () => ({
  listProviderModels: async () => [{
    id: "gemini-2.5-flash",
    labelKo: "테스트 모델",
    provider: "gemini",
    supportsStructuredOutput: true,
    supportsGenerateContent: true,
    profile: "conversation",
  }],
  isModelInCatalog: (provider: string, modelId: string, models: Array<{ provider: string; id: string }>) =>
    models.some((model) => model.provider === provider && model.id === modelId),
  invalidateProviderModelCache: () => undefined,
}));

import {
  POST,
} from "@/app/api/rextora/agent/route";
import { associateLegacyProviderUsageWithResearchJob } from "@/src/lib/rextora/agent/legacyProviderUsageAttribution";
import { readPlanLedger } from "@/src/lib/rextora/agent/v2/planner";
import { resolveOwnedAgentSessionId } from "@/src/lib/rextora/agent/v2/session/sessionPersistence";
import {
  associateProviderUsageWithPlan,
  readProviderUsageSummaryForResearchJob,
  reserveProviderSpend,
  recordProviderUsage,
  setOwnerMonthlyEstimatedSpendCapUsd,
} from "@/src/lib/rextora/agent/v2/providers/providerUsageLedger";
import { persistReasoningProposal } from "@/src/lib/rextora/agent/v2/orchestration/reasoningTaskBridge";
import { buildNewSearchPlan } from "@/src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { reasoningToProposedAction } from "@/src/lib/rextora/agent/v2/reasoning/reasoningResponseBuilder";
import { writeApprovalExecutionReceipt } from "@/src/lib/rextora/agent/v2/approval/approvalExecutionStore";
import {
  SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
  searchFamilyGatePassClaim,
  searchFamilyGatePassPrediction,
} from "@/src/lib/rextora/agent/v2/research/hypothesisOutcomeEvaluation";
import type { ReasoningArtifact } from "@/src/lib/rextora/agent/v2/reasoning/reasoningTypes";
import { ensureTestUser, authedRequest } from "./helpers/authSession";

const environmentKeys = [
  "REXTORA_DATA_DIR",
  "REXTORA_AGENT_PROVIDER_USAGE_DIR",
  "REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD",
  "REXTORA_REASONING_AUDIT_DIR",
  "AI_AGENT_PROVIDER",
  "GEMINI_API_KEY",
  "OPENAI_API_KEY",
  "AGENT_V2_REASONING_ENABLED",
  "AGENT_V2_REASONING_EMERGENCY_DISABLE",
] as const;
const previousEnvironment = new Map<string, string | undefined>();
let isolatedRoot = "";

beforeEach(() => {
  approvedExecutionMock.executeApprovedToolPlan.mockReset();
  routeToolMocks.executeTool.mockReset();
  routeToolMocks.interceptExecuteTool = false;
  routeToolMocks.interceptResearchProjection = false;
  routeToolMocks.projectedReport = null;
  isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-route-provider-plan-usage-"));
  for (const key of environmentKeys) previousEnvironment.set(key, process.env[key]);
  process.env.REXTORA_DATA_DIR = path.join(isolatedRoot, "data");
  process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = path.join(isolatedRoot, "usage");
  process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "1";
  process.env.REXTORA_REASONING_AUDIT_DIR = path.join(isolatedRoot, "audit");
  process.env.AI_AGENT_PROVIDER = "gemini";
  process.env.GEMINI_API_KEY = "test-only-provider-key";
  delete process.env.OPENAI_API_KEY;
  process.env.AGENT_V2_REASONING_ENABLED = "1";
  delete process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE;
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const key of environmentKeys) {
    const value = previousEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  previousEnvironment.clear();
  if (isolatedRoot) fs.rmSync(isolatedRoot, { recursive: true, force: true });
  isolatedRoot = "";
});

describe("agent route provider usage → persisted Search plan attribution", () => {
  it("links the provider usage record to the exact persisted owner/session/plan without starting Search", async () => {
    const owner = await ensureTestUser("ceo");
    setOwnerMonthlyEstimatedSpendCapUsd(owner.user.userId, 1, 0.5);
    const clientSessionId = "agent_route_usage_plan_fixture_0001";
    const artifact = {
      goal: "prepare_search_plan",
      decision: "탐색 계획을 준비합니다.",
      decisionReason: "사용자 목표에 맞는 가설을 검토합니다.",
      recommendedAction: "승인 전에 범위를 확인하세요.",
      confidence: 0.9,
      researchHypotheses: [{
        titleKo: "오더블럭 탐색 가설",
        hypothesisKo: searchFamilyGatePassClaim("오더블럭"),
        rationaleKo: "이는 검증 전 가설이며 성과를 의미하지 않습니다.",
        testablePredictionKo: searchFamilyGatePassPrediction("오더블럭"),
        falsificationCriteriaKo: SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
        assumptionsKo: ["실제 가격 데이터와 저장 결과만 판정에 사용합니다."],
        patternSpaceId: "order_block",
      }],
    };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify(artifact) }] } }],
      usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 80, totalTokenCount: 200 },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(await authedRequest("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: "연구 목적만으로 BTCUSDT 15m 추세 되돌림 가설을 제한된 과거 데이터에서 조사하는 계획을 준비해줘. 후보 최대 1개, 실험 최대 1회, 실행시간 최대 1분으로 제한해. 지금 탐색을 생성하거나 시작하지 말고 Paper 또는 Live를 시작하지 마. 필요한 가정과 검증 기준을 구분하고, 모든 실행 도구는 사용자 승인 전까지 대기 상태여야 해.",
        sessionId: clientSessionId,
        turnId: "route_provider_plan_usage_turn_0001",
        history: [],
      }),
    }));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(JSON.stringify(body)).not.toContain("test-only-provider-key");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body.conversationRoute?.mode).toBe("PLAN_AND_APPROVE");
    expect(body.reasoningMeta).toMatchObject({ provider: "gemini", fallbackUsed: false });
    expect(body.reasoningMeta?.toolIds).toContain("search.create");
    expect(body.reasoningMeta?.toolIds).toContain("search.start");
    expect(body.executionResult).toBeFalsy();
    expect(body.providerMeta?.spendBudgetEstimate).toMatchObject({
      requestMaximumUsd: expect.any(Number),
      monthUtc: expect.any(String),
      configuredLimitUsd: 1,
      monthlyEstimatedCommittedUsd: 0,
      researchRunLimitUsd: 0.5,
      researchRunCommittedUsd: 0,
    });

    const ownedSessionId = resolveOwnedAgentSessionId(clientSessionId, owner.user.userId);
    const persistedPlans = readPlanLedger(ownedSessionId).plans;
    expect(persistedPlans).toHaveLength(1);
    const [persistedPlan] = persistedPlans;
    expect(persistedPlan?.status).toBe("awaiting_approval");
    const researchSpendScopeId = body.reasoningMeta.reasoningId as string;
    expect(persistedPlan?.parameters.researchSpendScopeId).toBe(researchSpendScopeId);
    expect(persistedPlan?.approvalId).toBeTruthy();
    expect(persistedPlan?.steps.map((step) => step.toolId)).toEqual(
      expect.arrayContaining(["search.create", "search.start"]),
    );
    expect(persistedPlan?.steps.every((step) => step.requiresApproval)).toBe(true);
    const createStep = persistedPlan?.steps.find((step) => step.toolId === "search.create");
    const createBody = createStep?.arguments.createBody as {
      symbols?: string[];
      timeframe?: string;
      operatorPlan?: {
        candidateBudget?: number;
        maxExperiments?: number;
        maxRuntimeMs?: number;
      };
    } | undefined;
    expect(createBody).toMatchObject({
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      operatorPlan: {
        candidateBudget: 1,
        maxExperiments: 1,
        maxRuntimeMs: 60_000,
      },
    });

    const ownerDigest = crypto.createHash("sha256").update(owner.user.userId).digest("hex");
    const ledgerPath = path.join(isolatedRoot, "usage", `${ownerDigest}.json`);
    const ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as {
      records: Array<Record<string, unknown>>;
    };
    expect(ledger.records).toHaveLength(1);
    expect(ledger.records[0]).toMatchObject({
      reasoningRequestId: body.reasoningMeta.reasoningId,
      sessionId: ownedSessionId,
      planId: persistedPlan?.planId,
      researchSpendScopeId,
      researchSpendLimitUsd: 0.5,
      provider: "gemini",
      inputTokens: 120,
      outputTokens: 80,
    });
    expect(ledger.records[0]).not.toHaveProperty("researchJobId");

    const pendingProposedAction = body.proposedAction;
    expect(pendingProposedAction).toBeTruthy();
    expect(pendingProposedAction.parameters?.planId).toBe(persistedPlan?.planId);
    const revisedResponse = await POST(await authedRequest("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: "이전 제한은 유지하고 BTCUSDT 1시간봉 추세 되돌림 가설을 위한 승인 대기 탐색 계획을 다시 준비해 주세요. 후보 최대 1개, 실험 최대 1회, 실행시간 최대 1분으로 제한해 주세요.",
        sessionId: clientSessionId,
        turnId: "route_provider_plan_usage_turn_0002",
        history: [],
        entityMemory: body.entityMemory,
        pendingProposedAction,
        pendingApprovals: [pendingProposedAction],
      }),
    }));
    const revisedBody = await revisedResponse.json();
    expect(revisedResponse.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(revisedBody.conversationRoute?.mode).toBe("PLAN_AND_APPROVE");
    const revisedPlans = readPlanLedger(ownedSessionId).plans;
    expect(revisedPlans).toHaveLength(2);
    const revisedPlan = revisedPlans.find((plan) => plan.planId === revisedBody.reasoningMeta?.planId) ??
      revisedPlans.find((plan) => plan.planId !== persistedPlan?.planId);
    expect(revisedPlan?.parameters.researchSpendScopeId).toBe(researchSpendScopeId);

    const revisedLedger = JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as {
      records: Array<Record<string, unknown>>;
    };
    expect(revisedLedger.records).toHaveLength(2);
    expect(revisedLedger.records.every((record) =>
      record.researchSpendScopeId === researchSpendScopeId &&
      record.researchSpendLimitUsd === 0.5
    )).toBe(true);
    expect(revisedLedger.records.some((record) => record.planId === revisedPlan?.planId)).toBe(true);
    expect(revisedLedger.records.every((record) => !record.researchJobId)).toBe(true);

  });

  it("attaches the persisted research spend scope to one approved Search job receipt", async () => {
    const owner = await ensureTestUser("ceo");
    const clientSessionId = "agent_route_usage_approval_0001";
    const sessionId = resolveOwnedAgentSessionId(clientSessionId, owner.user.userId);
    const researchSpendScopeId = "research_scope_approval_fixture_01";
    const { steps } = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: "승인된 탐색 사용량 연결을 격리된 대역 실행으로 검증합니다.",
    });
    const artifact = {
      reasoningId: "reasoning_approval_scope_fixture_01",
      goal: "prepare_search_plan",
      userIntent: "격리된 탐색 계획을 승인합니다.",
      decision: "제한된 탐색 계획을 준비했습니다.",
      decisionReason: "실행 기록과 사용량 연결을 검증하는 fixture입니다.",
      recommendedAction: "승인된 탐색 결과를 확인하세요.",
      confidence: 0.9,
      riskLevel: "medium",
      requiresApproval: true,
      toolPlan: steps,
    } as unknown as ReasoningArtifact;
    persistReasoningProposal(sessionId, artifact, null, researchSpendScopeId);
    expect(artifact.planId).toBeTruthy();
    const approvalAction = reasoningToProposedAction(artifact);
    expect(approvalAction?.actionId).toBe(artifact.approvalId);

    expect(reserveProviderSpend({
      ownerUserId: owner.user.userId,
      reasoningRequestId: artifact.reasoningId!,
      turnId: "approval_scope_usage_turn_01",
      sessionId,
      researchSpendScopeId,
      researchPlanId: artifact.planId!,
      provider: "gemini",
      model: "gemini-2.5-flash",
      maximumInputTokens: 15,
      maximumOutputTokens: 8,
    }).allowed).toBe(true);
    expect(recordProviderUsage({
      ownerUserId: owner.user.userId,
      reasoningRequestId: artifact.reasoningId!,
      turnId: "approval_scope_usage_turn_01",
      sessionId,
      provider: "gemini",
      model: "gemini-2.5-flash",
      inputTokens: 15,
      outputTokens: 8,
      totalTokens: 23,
    })).toBe(true);
    expect(associateProviderUsageWithPlan({
      ownerUserId: owner.user.userId,
      sessionId,
      reasoningRequestId: artifact.reasoningId!,
      planId: artifact.planId!,
    })).toBe("linked");

    const jobId = "search_fixture_approval_receipt_01";
    approvedExecutionMock.executeApprovedToolPlan.mockResolvedValueOnce({
      ok: true,
      steps: [{
        stepId: steps[0]!.stepId,
        toolId: "search.create",
        result: {
          ok: true,
          status: "ok",
          toolId: "search.create",
          data: { jobId },
          errorCode: null,
          errorMessage: null,
          durationMs: 0,
          approved: true,
          requiresApproval: true,
          audited: true,
          meta: { category: "search", executionMode: "write", sessionId },
        },
      }],
      summaryKo: "격리된 승인 결과입니다.",
      jobId,
      runId: null,
      sessionId: null,
    });

    const response = await POST(await authedRequest("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: "진행해",
        sessionId: clientSessionId,
        turnId: "approval_scope_execution_turn_01",
        history: [],
        pendingProposedAction: approvalAction,
        pendingApprovals: [approvalAction],
        entityMemory: { pendingProposedAction: approvalAction },
      }),
    }));
    expect(response.status, JSON.stringify(await response.clone().json())).toBe(200);
    expect(approvedExecutionMock.executeApprovedToolPlan).toHaveBeenCalledTimes(1);

    const digest = crypto.createHash("sha256").update(owner.user.userId).digest("hex");
    const usageFile = path.join(isolatedRoot, "usage", `${digest}.json`);
    const ledger = JSON.parse(fs.readFileSync(usageFile, "utf8")) as {
      records: Array<Record<string, unknown>>;
    };
    expect(ledger.records).toHaveLength(1);
    expect(ledger.records[0]).toMatchObject({
      sessionId,
      planId: artifact.planId,
      researchSpendScopeId,
      researchJobId: jobId,
    });
    expect(readProviderUsageSummaryForResearchJob(owner.user.userId, jobId)).toMatchObject({
      requestCount: 1,
      usageReportedCount: 1,
      inputTokens: 15,
      outputTokens: 8,
      totalTokens: 23,
      attributionStatus: "linked",
    });
  });

  it("links a legacy answer POST through the unique owner-session plan and matching Search receipt", async () => {
    const owner = await ensureTestUser("ceo");
    setOwnerMonthlyEstimatedSpendCapUsd(owner.user.userId, 1, 0.5);
    const clientSessionId = "agent_legacy_answer_route_0001";
    const sessionId = resolveOwnedAgentSessionId(clientSessionId, owner.user.userId);
    const targetJobId = "search_legacy_answer_route_target";
    const otherJobId = "search_legacy_answer_route_other";
    const noReceiptJobId = "search_legacy_answer_route_no_receipt";

    for (const [suffix, jobId] of [["target", targetJobId], ["other", otherJobId]] as const) {
      const { steps } = buildNewSearchPlan({
        symbol: "BTCUSDT",
        timeframe: "15m",
        researchObjectiveKo: `레거시 답변 연결 ${suffix} fixture`,
      });
      const artifact = {
        reasoningId: `legacy-answer-route-plan-${suffix}`,
        goal: "prepare_search_plan",
        decision: "승인된 Search 계획",
        decisionReason: "격리된 receipt 연결 fixture",
        recommendedAction: "저장된 결과 확인",
        confidence: 0.9,
        riskLevel: "medium",
        requiresApproval: true,
        toolPlan: steps,
      } as unknown as ReasoningArtifact;
      persistReasoningProposal(sessionId, artifact, null, `legacy-answer-route-scope-${suffix}`);
      const plan = readPlanLedger(sessionId).plans.find((candidate) => candidate.planId === artifact.planId)!;
      writeApprovalExecutionReceipt({
        approvalId: plan.approvalId!,
        sessionId,
        planId: plan.planId,
        ok: true,
        jobId,
        runId: null,
        paperSessionId: null,
        summaryKo: `승인된 Search receipt ${suffix}`,
        executedAt: new Date().toISOString(),
        stepToolIds: ["search.create", "search.start"],
      });
    }

    routeToolMocks.interceptExecuteTool = true;
    routeToolMocks.interceptResearchProjection = true;
    routeToolMocks.projectedReport = null;
    let researchSummaryJobId = targetJobId;
    routeToolMocks.executeTool.mockImplementation(async ({ toolId }: { toolId: string }) =>
      toolId === "research.summary"
        ? {
            ok: true,
            data: {
              report: {
                validation: {},
                experiments: {},
                source: {
                  jobId: researchSummaryJobId,
                  status: "completed",
                  createdAt: "2026-01-01T00:00:00.000Z",
                  finishedAt: "2026-01-01T00:01:00.000Z",
                },
              },
            },
          }
        : { ok: false, error: "unexpected_tool" },
    );
    process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE = "1";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: "저장된 탐색 근거를 바탕으로 주요 위험 요인을 설명합니다." }] } }],
      usageMetadata: { promptTokenCount: 32, candidatesTokenCount: 18, totalTokenCount: 50 },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(await authedRequest("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: "이 탐색 결과의 원인과 위험을 설명해 주세요.",
        sessionId: clientSessionId,
        turnId: "legacy-answer-route-turn-01",
        history: [],
        entityMemory: { jobId: targetJobId },
      }),
    }));
    const responseText = await response.text();
    expect(response.status, responseText).toBe(200);
    expect(responseText).not.toContain("test-only-provider-key");
    expect(fetchMock.mock.calls.length, responseText).toBe(1);
    expect(routeToolMocks.executeTool).toHaveBeenCalledWith(expect.objectContaining({ toolId: "research.summary" }));
    expect(readProviderUsageSummaryForResearchJob(owner.user.userId, targetJobId)).toMatchObject({
      requestCount: 1,
      usageReportedCount: 1,
      inputTokens: 32,
      outputTokens: 18,
      totalTokens: 50,
      attributionStatus: "linked",
    });
    expect(readProviderUsageSummaryForResearchJob(owner.user.userId, otherJobId)).toMatchObject({
      requestCount: 0,
      attributionStatus: "no_linked_requests",
    });

    researchSummaryJobId = noReceiptJobId;
    const noReceiptResponse = await POST(await authedRequest("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: "이 탐색 결과의 원인과 위험을 자세히 설명해 주세요.",
        sessionId: clientSessionId,
        turnId: "legacy-answer-route-turn-no-receipt",
        history: [],
        entityMemory: { jobId: noReceiptJobId },
      }),
    }));
    const noReceiptResponseText = await noReceiptResponse.text();
    expect(noReceiptResponse.status, noReceiptResponseText).toBe(200);
    expect(noReceiptResponseText).not.toContain("test-only-provider-key");
    expect(noReceiptResponseText).toContain("현재 탐색의 승인 실행 근거와 일치시킬 수 없어 탐색 비용에 합산하지 않았습니다.");
    expect(readProviderUsageSummaryForResearchJob(owner.user.userId, noReceiptJobId)).toMatchObject({
      requestCount: 0,
      attributionStatus: "no_linked_requests",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const retriedResponse = await POST(await authedRequest("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: "이 탐색 결과의 원인과 위험을 설명해 주세요.",
        sessionId: clientSessionId,
        turnId: "legacy-answer-route-turn-01",
        history: [],
        entityMemory: { jobId: targetJobId },
      }),
    }));
    const retriedResponseText = await retriedResponse.text();
    expect(retriedResponse.status, retriedResponseText).toBe(200);
    expect(retriedResponseText).not.toContain("test-only-provider-key");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(readProviderUsageSummaryForResearchJob(owner.user.userId, targetJobId)).toMatchObject({
      requestCount: 1,
      attributionStatus: "linked",
    });
  });

  it("links legacy answer usage only through one exact owner-session plan and successful Search receipt", async () => {
    const owner = await ensureTestUser("ceo");
    const sessionId = resolveOwnedAgentSessionId("agent_legacy_answer_usage_0001", owner.user.userId);
    const jobId = "search_legacy_answer_usage_01";
    const reasoningRequestId = "legacy-answer-usage-request-01";
    const researchSpendScopeId = "legacy-answer-usage-scope-01";
    const { steps } = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: "사용량 연결의 격리된 승인 근거입니다.",
    });
    const artifact = {
      reasoningId: "legacy-answer-plan-reasoning-01",
      goal: "prepare_search_plan",
      decision: "탐색 계획",
      decisionReason: "테스트 근거",
      recommendedAction: "승인 대기",
      confidence: 0.9,
      riskLevel: "medium",
      requiresApproval: true,
      toolPlan: steps,
    } as unknown as ReasoningArtifact;
    persistReasoningProposal(sessionId, artifact, null, researchSpendScopeId);
    const plan = readPlanLedger(sessionId).plans.find((candidate) => candidate.planId === artifact.planId);
    expect(plan?.approvalId).toBeTruthy();

    expect(reserveProviderSpend({
      ownerUserId: owner.user.userId,
      reasoningRequestId,
      turnId: "legacy-answer-turn-01",
      sessionId,
      provider: "gemini",
      model: "gemini-2.5-flash",
      maximumInputTokens: 20,
      maximumOutputTokens: 8,
    }).allowed).toBe(true);
    expect(recordProviderUsage({
      ownerUserId: owner.user.userId,
      reasoningRequestId,
      turnId: "legacy-answer-turn-01",
      sessionId,
      provider: "gemini",
      model: "gemini-2.5-flash",
      inputTokens: 20,
      outputTokens: 8,
      totalTokens: 28,
    })).toBe(true);
    writeApprovalExecutionReceipt({
      approvalId: plan!.approvalId!,
      sessionId,
      planId: plan!.planId,
      ok: true,
      jobId,
      runId: null,
      paperSessionId: null,
      summaryKo: "격리된 Search 실행 영수증",
      executedAt: new Date().toISOString(),
      stepToolIds: ["search.create", "search.start"],
    });

    expect(readProviderUsageSummaryForResearchJob(owner.user.userId, jobId).attributionStatus)
      .toBe("no_linked_requests");
    expect(associateLegacyProviderUsageWithResearchJob({
      ownerUserId: owner.user.userId,
      sessionId,
      reasoningRequestId,
      jobId,
    })).toBe("linked");
    expect(readProviderUsageSummaryForResearchJob(owner.user.userId, jobId)).toMatchObject({
      requestCount: 1,
      inputTokens: 20,
      outputTokens: 8,
      totalTokens: 28,
      attributionStatus: "linked",
    });
  });

  it("leaves legacy usage unlinked when more than one approved Search receipt matches the job", async () => {
    const owner = await ensureTestUser("ceo");
    const sessionId = resolveOwnedAgentSessionId("agent_legacy_answer_ambiguous_0001", owner.user.userId);
    const jobId = "search_legacy_answer_ambiguous_01";
    const reasoningRequestId = "legacy-answer-ambiguous-request-01";

    for (const suffix of ["a", "b"]) {
      const { steps } = buildNewSearchPlan({
        symbol: "BTCUSDT",
        timeframe: "15m",
        researchObjectiveKo: `모호성 확인 계획 ${suffix}`,
      });
      const artifact = {
        reasoningId: `legacy-answer-ambiguous-reasoning-${suffix}`,
        goal: "prepare_search_plan",
        decision: "탐색 계획",
        decisionReason: "테스트 근거",
        recommendedAction: "승인 대기",
        confidence: 0.9,
        riskLevel: "medium",
        requiresApproval: true,
        toolPlan: steps,
      } as unknown as ReasoningArtifact;
      persistReasoningProposal(sessionId, artifact, null, `legacy-answer-ambiguous-scope-${suffix}`);
      const plan = readPlanLedger(sessionId).plans.find((candidate) => candidate.planId === artifact.planId)!;
      writeApprovalExecutionReceipt({
        approvalId: plan.approvalId!,
        sessionId,
        planId: plan.planId,
        ok: true,
        jobId,
        runId: null,
        paperSessionId: null,
        summaryKo: `격리된 Search 실행 영수증 ${suffix}`,
        executedAt: new Date(Date.now() + (suffix === "b" ? 1 : 0)).toISOString(),
        stepToolIds: ["search.create", "search.start"],
      });
    }

    expect(reserveProviderSpend({
      ownerUserId: owner.user.userId,
      reasoningRequestId,
      turnId: "legacy-answer-ambiguous-turn",
      sessionId,
      provider: "gemini",
      model: "gemini-2.5-flash",
      maximumInputTokens: 20,
      maximumOutputTokens: 8,
    }).allowed).toBe(true);
    expect(recordProviderUsage({
      ownerUserId: owner.user.userId,
      reasoningRequestId,
      turnId: "legacy-answer-ambiguous-turn",
      sessionId,
      provider: "gemini",
      model: "gemini-2.5-flash",
      inputTokens: 20,
      outputTokens: 8,
      totalTokens: 28,
    })).toBe(true);

    expect(associateLegacyProviderUsageWithResearchJob({
      ownerUserId: owner.user.userId,
      sessionId,
      reasoningRequestId,
      jobId,
    })).toBe("ambiguous");
    expect(readProviderUsageSummaryForResearchJob(owner.user.userId, jobId).attributionStatus)
      .toBe("no_linked_requests");
  });
});
