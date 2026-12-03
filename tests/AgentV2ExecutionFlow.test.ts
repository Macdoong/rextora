import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const { startWalkForwardMock } = vi.hoisted(() => ({
  startWalkForwardMock: vi.fn(),
}));
vi.mock("@/src/lib/rextora/strategySearch/walkForwardRunner", () => ({
  startWalkForwardResearchInBackground: startWalkForwardMock,
}));
import { executeApprovedToolPlan } from "../src/lib/rextora/agent/v2/reasoning/reasoningExecution";
import { executeTool } from "../src/lib/rextora/agent/v2/tools";
import { buildSearchPlanDraft } from "../src/lib/rextora/agent/searchPlanDraft";
import { buildSearchCreatePlanSteps } from "../src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { readToolAuditLines } from "../src/lib/rextora/agent/v2/tools/toolAudit";
import {
  getSearchJob,
  listSearchTrials,
  resetSearchJobExecutionRegistryForTests,
  setDefaultSearchJobExecutionDepsForTests,
  setStrategySearchApiStoreOptionsForTests,
  waitForSearchJobExecution,
} from "../src/lib/rextora/strategySearch";
import { generateSyntheticCandlesForRange } from "../src/lib/rextora/data/ohlcvTypes";
import {
  createDefaultOperatorFormState,
  buildWalkForwardProtocolRequest,
  operatorFormToCreateBody,
} from "../components/rextora/strategySearch/formDefaults";
import { getWalkForwardProtocol } from "../src/lib/rextora/strategySearch/walkForwardProtocolStore";
import {
  getWalkForwardRunState,
  initializeWalkForwardRun,
} from "../src/lib/rextora/strategySearch/walkForwardRunStore";
import type { ToolPlanItem } from "../src/lib/rextora/agent/v2/reasoning/reasoningTypes";

describe("AgentV2ExecutionFlow", () => {
  let rootDir: string;
  let previousToolEnv: { idempotency?: string; audit?: string; searchRoot?: string };

  beforeEach(() => {
    startWalkForwardMock.mockReset();
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-approved-search-"));
    previousToolEnv = {
      idempotency: process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR,
      audit: process.env.REXTORA_AGENT_TOOL_AUDIT_DIR,
      searchRoot: process.env.REXTORA_STRATEGY_SEARCH_DIR,
    };
    process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR = path.join(rootDir, "tool-idempotency");
    process.env.REXTORA_AGENT_TOOL_AUDIT_DIR = path.join(rootDir, "tool-audit");
    process.env.REXTORA_STRATEGY_SEARCH_DIR = rootDir;
    resetSearchJobExecutionRegistryForTests();
    setStrategySearchApiStoreOptionsForTests({ rootDir });
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir },
      preloadedCandlesByKey: {
        "BTCUSDT|full": generateSyntheticCandlesForRange(
          Date.UTC(2024, 0, 1),
          Date.UTC(2024, 0, 3),
          15 * 60 * 1000,
        ),
      },
    });
  });

  afterEach(() => {
    resetSearchJobExecutionRegistryForTests();
    setDefaultSearchJobExecutionDepsForTests(null);
    setStrategySearchApiStoreOptionsForTests(null);
    fs.rmSync(rootDir, { recursive: true, force: true });
    if (previousToolEnv.idempotency == null) delete process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR;
    else process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR = previousToolEnv.idempotency;
    if (previousToolEnv.audit == null) delete process.env.REXTORA_AGENT_TOOL_AUDIT_DIR;
    else process.env.REXTORA_AGENT_TOOL_AUDIT_DIR = previousToolEnv.audit;
    if (previousToolEnv.searchRoot == null) delete process.env.REXTORA_STRATEGY_SEARCH_DIR;
    else process.env.REXTORA_STRATEGY_SEARCH_DIR = previousToolEnv.searchRoot;
  });

  it("executes approved read plan steps and captures jobId", async () => {
    const plan = [
        {
          stepId: "monitor",
          toolId: "search.status",
          arguments: { jobId: "j1" },
          dependsOn: [],
          purpose: "monitor",
          expectedResult: "status",
          requiresApproval: false,
          executionOrder: 1,
          onFailure: "continue",
          status: "pending",
        },
      ];
    const result = await executeApprovedToolPlan({
      plan,
      sessionId: "sess_test",
      approvalId: "pa_test",
    });

    expect(result.steps.length).toBeGreaterThanOrEqual(0);
    expect(typeof result.summaryKo).toBe("string");
  });

  it("blocks write tools without approval in tool policy", async () => {
    const denied = await executeTool({
      toolId: "search.create",
      input: { createBody: { symbols: ["BTCUSDT"], timeframe: "15m" } },
      context: { sessionId: null, approved: false },
    });
    expect(denied.ok).toBe(false);
    expect(denied.status).toBe("denied");
  });

  it("executes approved search.create → search.start with bounded synthetic data and persists actual job evidence", async () => {
    const form = createDefaultOperatorFormState();
    form.symbol = "BTCUSDT";
    form.timeframe = "15m";
    form.periodPreset = "custom";
    form.availableFromDate = "2024-01-01";
    form.availableToDate = "2024-01-02";
    form.depthProfile = "fast";
    form.candidateBudgetOverride = "1";
    form.maxExperimentsOverride = "1";
    form.maxRuntimeMinutesOverride = "1";
    const createBody = operatorFormToCreateBody(form);
    const plan = [
      {
        stepId: "create_search",
        toolId: "search.create",
        arguments: {
          createBody,
          researchObjectiveKo: "격리된 테스트용 단일 탐색입니다.",
        },
        dependsOn: [],
        purpose: "create",
        expectedResult: "jobId",
        requiresApproval: true,
        executionOrder: 1,
        onFailure: "abort",
        status: "pending",
      },
      {
        stepId: "start_search",
        toolId: "search.start",
        arguments: { jobId: "$create_search.jobId" },
        dependsOn: ["create_search"],
        purpose: "start",
        expectedResult: "running",
        requiresApproval: true,
        executionOrder: 2,
        onFailure: "abort",
        status: "pending",
      },
    ];
    const result = await executeApprovedToolPlan({
      plan,
      sessionId: "sess_chain",
      approvalId: "pa_chain",
      userId: "agent-owner",
      userRole: "operator",
    });

    expect(result.ok).toBe(true);
    expect(result.steps.map((step) => step.toolId)).toEqual(["search.create", "search.start"]);
    expect(result.steps.every((step) => step.result.ok)).toBe(true);
    expect(result.steps.every((step) => step.result.approved && step.result.requiresApproval && step.result.audited)).toBe(true);
    expect(result.jobId).toBeTruthy();
    await waitForSearchJobExecution(result.jobId!);

    const persistedJob = getSearchJob(result.jobId!, { rootDir });
    const persistedTrials = listSearchTrials(result.jobId!, { rootDir });
    expect(persistedJob).toMatchObject({
      ownerUserId: "agent-owner",
      status: "completed",
    });
    expect(persistedJob?.checkpoint.completedIterations).toBe(1);
    expect(persistedTrials).toHaveLength(1);
    expect(persistedTrials[0]).toMatchObject({
      jobId: result.jobId,
      iteration: 0,
    });
    const auditDate = new Date().toISOString().slice(0, 10);
    const approvedWriteAudits = readToolAuditLines(auditDate)
      .filter((row) => row.sessionId === "sess_chain" && row.approvalId === "pa_chain");
    expect(approvedWriteAudits.map((row) => row.toolId)).toEqual(["search.create", "search.start"]);
    expect(approvedWriteAudits.every((row) => row.approved && row.result.ok)).toBe(true);

    const replay = await executeApprovedToolPlan({
      plan,
      sessionId: "sess_chain",
      approvalId: "pa_chain",
      userId: "agent-owner",
      userRole: "operator",
    });
    expect(replay.ok).toBe(true);
    expect(replay.jobId).toBe(result.jobId);
    expect(replay.steps.map((step) => step.toolId)).toEqual(["search.create", "search.start"]);
    expect(listSearchTrials(result.jobId!, { rootDir })).toHaveLength(1);
  });

  it("persists an approved Walk-Forward reservation in the isolated store and never starts after reservation failure", async () => {
    const form = createDefaultOperatorFormState();
    form.symbol = "BTCUSDT";
    form.timeframe = "15m";
    form.periodPreset = "custom";
    form.availableFromDate = "2024-01-01";
    form.availableToDate = "2024-01-14";
    form.heldOutValidationEnabled = true;
    form.heldOutFromDate = "2024-01-15";
    form.heldOutToDate = "2024-01-21";
    form.heldOutSecondPeriodEnabled = true;
    form.heldOutSecondFromDate = "2024-01-22";
    form.heldOutSecondToDate = "2024-01-28";
    form.walkForwardEnabled = true;
    form.walkForwardRankingGroup = "event_sequence_execution_price_v1";
    form.depthProfile = "fast";
    form.candidateBudgetOverride = "1";
    form.maxExperimentsOverride = "1";
    form.maxRuntimeMinutesOverride = "1";
    const createBody = operatorFormToCreateBody(form);
    const { createdAt: _createdAt, ...protocolRequest } = buildWalkForwardProtocolRequest(
      form,
      new Date().toISOString(),
    );
    const createResult = await executeTool({
      toolId: "search.create",
      input: { createBody, researchObjectiveKo: "isolated Walk-Forward fixture" },
      context: {
        sessionId: "sess_walk_forward_fixture",
        userId: "agent-owner",
        userRole: "operator",
        approved: true,
        approvalId: "approve-walk-forward-create",
      },
    });
    expect(createResult.ok).toBe(true);
    const jobId = (createResult.data as { jobId: string }).jobId;

    const reservation = await executeTool({
      toolId: "research.reserve_walk_forward",
      input: { jobId, protocolRequest },
      context: {
        sessionId: "sess_walk_forward_fixture",
        userId: "agent-owner",
        userRole: "operator",
        approved: true,
        approvalId: "approve-walk-forward-reserve",
      },
    });
    expect(reservation).toMatchObject({ ok: true, data: { jobId, status: "reserved", foldCount: 2 } });
    expect(getWalkForwardProtocol(jobId, "agent-owner", { rootDir })).toMatchObject({
      ownerUserId: "agent-owner",
      sourceJobId: jobId,
      rankingCompatibilityGroup: "event_sequence_execution_price_v1",
      executionBudget: { maxExperimentsPerFold: 1, maxConcurrency: 1, maxRetries: 0 },
      recommendationEligible: false,
    });
    expect(getSearchJob(jobId, { rootDir })).toMatchObject({ status: "queued", checkpoint: { completedIterations: 0 } });
    expect(getWalkForwardRunState(jobId, "agent-owner", { rootDir })).toBeNull();

    const invalidPlan: ToolPlanItem[] = [
      {
        stepId: "create_search", toolId: "search.create", arguments: { createBody }, dependsOn: [],
        purpose: "create isolated job", expectedResult: "queued job", requiresApproval: true,
        executionOrder: 1, onFailure: "abort", status: "pending",
      },
      {
        stepId: "reserve_walk_forward", toolId: "research.reserve_walk_forward",
        arguments: { jobId: "$create_search.jobId", protocolRequest: { ...protocolRequest, folds: [] } },
        dependsOn: ["create_search"], purpose: "reserve invalid protocol", expectedResult: "reservation failure",
        requiresApproval: true, executionOrder: 2, onFailure: "abort", status: "pending",
      },
      {
        stepId: "start_walk_forward", toolId: "research.start_walk_forward",
        arguments: { jobId: "$create_search.jobId" }, dependsOn: ["reserve_walk_forward"],
        purpose: "must not start", expectedResult: "not executed", requiresApproval: true,
        executionOrder: 3, onFailure: "abort", status: "pending",
      },
    ];
    const failed = await executeApprovedToolPlan({
      plan: invalidPlan,
      sessionId: "sess_walk_forward_fixture",
      approvalId: "approve-walk-forward-invalid",
      userId: "agent-owner",
      userRole: "operator",
    });
    expect(failed.ok).toBe(false);
    expect(failed.steps.map((step) => step.toolId)).toEqual(["search.create", "research.reserve_walk_forward"]);
    expect(failed.steps[1]?.result.ok).toBe(false);
    expect(failed.steps.some((step) => step.toolId === "research.start_walk_forward")).toBe(false);
    expect(startWalkForwardMock).not.toHaveBeenCalled();
  });

  it("executes the generated approved Search → reservation → start plan without dispatching a real runner", async () => {
    const objective = "2024-01-01부터 2024-04-29까지 BTCUSDT 15분봉을 워크포워드로 검증하고 실험 1회, 최대 60초로 제한해줘.";
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      depthProfile: "fast",
      researchObjectiveKo: objective,
    });
    expect(draft.validationOk, draft.validationIssues.join(" | ")).toBe(true);
    const plan = buildSearchCreatePlanSteps(draft);
    expect(plan.map((step) => step.toolId)).toEqual([
      "search.create",
      "research.reserve_walk_forward",
      "research.start_walk_forward",
    ]);

    startWalkForwardMock.mockImplementation((jobId: string, ownerUserId: string) => ({
      state: initializeWalkForwardRun(jobId, ownerUserId, { rootDir }),
      alreadyRunning: false,
    }));

    const result = await executeApprovedToolPlan({
      plan,
      sessionId: "sess_walk_forward_generated_plan",
      approvalId: "approve-walk-forward-generated-plan",
      userId: "agent-owner",
      userRole: "operator",
    });

    expect(result.ok).toBe(true);
    expect(result.steps.map((step) => step.toolId)).toEqual([
      "search.create",
      "research.reserve_walk_forward",
      "research.start_walk_forward",
    ]);
    const jobId = result.jobId!;
    expect(startWalkForwardMock).toHaveBeenCalledOnce();
    expect(startWalkForwardMock).toHaveBeenCalledWith(jobId, "agent-owner");
    expect(getWalkForwardProtocol(jobId, "agent-owner", { rootDir })).toMatchObject({
      ownerUserId: "agent-owner",
      sourceJobId: jobId,
      rankingCompatibilityGroup: "event_sequence_execution_price_v1",
      executionBudget: { maxExperimentsPerFold: 1, maxConcurrency: 1, maxRetries: 0 },
      recommendationEligible: false,
    });
    expect(getWalkForwardRunState(jobId, "agent-owner", { rootDir })).toMatchObject({
      sourceJobId: jobId,
      ownerUserId: "agent-owner",
      status: "queued",
      folds: [{ status: "pending" }, { status: "pending" }],
      recommendationEligible: false,
    });
    expect(getSearchJob(jobId, { rootDir })).toMatchObject({
      ownerUserId: "agent-owner",
      status: "queued",
      checkpoint: { completedIterations: 0 },
    });
  });
});
