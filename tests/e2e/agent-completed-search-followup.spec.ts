import path from "node:path";
import { expect, test } from "@playwright/test";
import { buildSearchPlanDraft } from "../../src/lib/rextora/agent/searchPlanDraft";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { getUserByUsername } from "../../src/lib/rextora/auth/userStore";
import {
  getSearchJob,
  listSearchTrials,
  markSearchJobCompleted,
  markSearchJobRunning,
} from "../../src/lib/rextora/strategySearch/jobStore";
import { createStrategySearchJobApi } from "../../src/lib/rextora/strategySearch/jobApiService";
import { getJobExecutionProfile } from "../../src/lib/rextora/strategySearch/jobExecutionProfile";
import { getStrategySearchJobApi } from "../../src/lib/rextora/strategySearch/jobApiService";
import { getSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";

type AgentPlanResponse = {
  plan?: {
    validationOk?: boolean;
    fields?: Array<{ key?: string; value?: string }>;
    typedCommand?: {
      commandType?: string;
      parameters?: { createBody?: Record<string, unknown> };
    } | null;
  } | null;
  conversationRoute?: { mode?: string; requiresApproval?: boolean };
  facts?: Array<{ labelKo?: string; value?: string }>;
};

test("completed Search follow-up reuses persisted settings and stays approval-gated", async ({ page }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const actor = getUserByUsername(E2E_CEO_USERNAME);
  expect(actor?.userId).toBeTruthy();

  const rootDir = path.join(dataRoot, "strategy-search");
  const seedCompletedJob = (ownerUserId: string, suffix: string) => {
    const objective = `BTCUSDT 15분봉에서 최대 낙폭 12% 이하, 최소 거래 30회 이상으로 ${suffix} 탐색해 주세요.`;
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });
    const body = draft.createBody as {
      baseCostConfig: { feeRate: number; slippageRate: number };
      passPolicy: {
        thresholds: { maxMdd: number; minTradeCount: number };
      };
      operatorPlan: {
        searchName: string;
        candidateBudget: number;
        maxExperiments: number;
        stageBatchSize: number;
        maxRuntimeMs: number | null;
      };
    };
    body.baseCostConfig.feeRate = 0.0005;
    body.baseCostConfig.slippageRate = 0.0003;
    // Persist the source objective's drawdown boundary and use stricter
    // thresholds for both conditions. The follow-up must preserve these
    // effective settings without treating them as unmet requirements.
    body.passPolicy.thresholds.maxMdd = -0.12;
    body.passPolicy.thresholds.minTradeCount = 40;
    body.operatorPlan.searchName = `completed-followup-${suffix}`;
    body.operatorPlan.candidateBudget = 3;
    body.operatorPlan.maxExperiments = 5;
    body.operatorPlan.stageBatchSize = 2;
    body.operatorPlan.maxRuntimeMs = 180_000;
    const job = createStrategySearchJobApi(draft.createBody, {
      rootDir,
      ownerUserId,
      researchObjectiveKo: objective,
    });
    markSearchJobRunning(job.id, { rootDir });
    markSearchJobCompleted(job.id, { rootDir });
    return job.id;
  };

  const completedJobId = seedCompletedJob(actor!.userId, "owned");
  const foreignUserId = `foreign-${Date.now()}`;
  const foreignJobId = seedCompletedJob(foreignUserId, "foreign-secret-objective");
  const beforeIdsResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(beforeIdsResponse.ok()).toBe(true);
  const beforeJobs = await beforeIdsResponse.json() as { data?: Array<{ id?: string }> };
  const beforeIds = (beforeJobs.data ?? []).map((job) => job.id).filter(Boolean).sort();

  const sessionId = `agent_completed_search_followup_${Date.now()}`;
  await page.addInitScript((id) => {
    localStorage.setItem("rextora.agent.v2.sessionId", id);
  }, sessionId);
  const query = "같은 조건으로 1시간봉 탐색 계획을 준비하되 최대 낙폭은 8% 이하로 조정해 주세요.";
  const entityMemory = {
    strategyId: null,
    strategyLabel: null,
    jobId: completedJobId,
    runId: null,
    symbol: "BTCUSDT",
    timeframe: "15m",
    paperSessionId: null,
    lifecycleStage: null,
    previousRecommendation: null,
    previousConclusion: null,
    previousReason: null,
    pendingProposedAction: null,
    pendingPlan: null,
    pinnedObjectiveKo: null,
    pipelineStage: null,
  };
  const seededSession = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId,
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
      entityMemory,
      workspace: { currentSearchJobId: completedJobId },
    },
  });
  expect(seededSession.ok(), await seededSession.text()).toBe(true);
  const seededSessionBody = await seededSession.json() as {
    applied?: boolean;
    session?: { workspace?: { currentSearchJobId?: string | null }; entityMemory?: { jobId?: string | null } | null };
  };
  expect(seededSessionBody.applied).toBe(true);
  expect(seededSessionBody.session?.workspace?.currentSearchJobId).toBe(completedJobId);
  expect(seededSessionBody.session?.entityMemory?.jobId).toBe(completedJobId);
  await page.goto("/ai-desk");
  await expect(page.getByTestId("dashboard-agent-workspace")).toBeVisible();
  await expect(page.getByTestId("dashboard-agent-workspace")).toHaveAttribute("data-agent-session-hydrated", "true");
  await page.reload();
  await expect(page.getByTestId("dashboard-agent-workspace")).toHaveAttribute("data-agent-session-hydrated", "true");
  const reloadedSessionResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`,
  );
  expect(reloadedSessionResponse.ok(), await reloadedSessionResponse.text()).toBe(true);
  const reloadedSessionBody = await reloadedSessionResponse.json() as {
    session?: { sessionId?: string; workspace?: { currentSearchJobId?: string | null }; entityMemory?: { jobId?: string | null } | null };
  };
  expect(reloadedSessionBody.session?.sessionId).toBe(seededSessionBody.session?.sessionId);
  expect(await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"))).toBe(sessionId);
  expect(reloadedSessionBody.session?.workspace?.currentSearchJobId).toBe(completedJobId);
  expect(reloadedSessionBody.session?.entityMemory?.jobId).toBe(completedJobId);
  const workspace = page.getByTestId("dashboard-agent-workspace");
  await workspace.getByTestId("agent-input-textarea").fill(query);
  const responsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST",
  );
  await workspace.getByTestId("agent-input-send").click();
  const request = await responsePromise;
  const responseText = await request.text();
  expect(request.ok(), responseText).toBe(true);
  const response = JSON.parse(responseText) as AgentPlanResponse;
  expect(response.conversationRoute?.requiresApproval, responseText).toBe(true);
  expect(response.plan?.validationOk, responseText).toBe(true);
  const commandBody = response.plan?.typedCommand?.parameters?.createBody as {
    symbols?: string[];
    timeframe?: string;
    baseCostConfig?: { feeRate?: number; slippageRate?: number };
    passPolicy?: { thresholds?: { maxMdd?: number; minTradeCount?: number } };
    operatorPlan?: {
      searchName?: string;
      selectedSpaceIds?: string[] | null;
      candidateBudget?: number;
      maxExperiments?: number;
      stageBatchSize?: number;
      maxRuntimeMs?: number | null;
    };
  } | undefined;
  expect(response.plan?.typedCommand?.commandType).toBe("create_strategy_search_job");
  expect(commandBody).toMatchObject({
    symbols: ["BTCUSDT"],
    timeframe: "1h",
    baseCostConfig: { feeRate: 0.0005, slippageRate: 0.0003 },
    passPolicy: { thresholds: { maxMdd: -0.08, minTradeCount: 40 } },
    operatorPlan: {
      searchName: "completed-followup-owned",
      candidateBudget: 3,
      maxExperiments: 5,
      stageBatchSize: 2,
      maxRuntimeMs: 180_000,
    },
  });
  expect(response.plan?.fields?.find((field) => field.key === "analysisPeriod")?.value)
    .toContain("UTC");
  expect(response.plan?.fields?.find((field) => field.key === "costAssumptions")?.value)
    .toContain("수수료율 0.05%");
  expect(response.facts?.find((fact) => fact.labelKo === "초안 타임프레임")?.value)
    .toBe("1h");
  expect(JSON.stringify(response)).not.toContain("foreign-secret-objective");

  const turn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn).toContainText("비트코인 1시간봉");
  await expect(turn).toContainText("수수료율 0.05%");
  await expect(turn).toContainText("슬리피지율 0.03%");
  await expect(turn).toContainText("최대 낙폭 8%");
  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  const approvalFields = approval.getByTestId("agent-approval-plan-fields");
  const approvalText = await approvalFields.textContent();
  for (const expected of [
    "통과 기준", "최소 거래 40회", "최대 낙폭 8%", "수수료 0.05%", "슬리피지 0.03%",
    "후보 예산3개", "최대 실험 수5회", "최대 실행 시간3분",
  ]) {
    expect(approvalText).toContain(expected);
  }

  const afterIdsResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(afterIdsResponse.ok()).toBe(true);
  const afterJobs = await afterIdsResponse.json() as { data?: Array<{ id?: string }> };
  expect((afterJobs.data ?? []).map((job) => job.id).filter(Boolean).sort()).toEqual(beforeIds);

  const foreignRequest = await page.request.post(`${origin}/api/rextora/agent`, {
    data: {
      query,
      sessionId: null,
      history: [],
      entityMemory: {
        strategyId: null,
        strategyLabel: null,
        jobId: foreignJobId,
        runId: null,
        symbol: null,
        timeframe: null,
        paperSessionId: null,
        lifecycleStage: null,
        previousRecommendation: null,
        previousConclusion: null,
        previousReason: null,
        pendingProposedAction: null,
        pendingPlan: null,
        pinnedObjectiveKo: null,
        pipelineStage: null,
      },
    },
  });
  const foreignText = await foreignRequest.text();
  expect(foreignRequest.ok(), foreignText).toBe(true);
  const foreignResponse = JSON.parse(foreignText) as AgentPlanResponse;
  expect(foreignResponse.conversationRoute?.mode).toBe("CLARIFY_REFERENCE");
  expect(foreignResponse.plan ?? null).toBeNull();
  expect(foreignText).not.toContain("foreign-secret-objective");
  expect(foreignText).not.toContain("0.0005");

  const approve = approval.getByTestId("agent-approval-approve");
  await expect(approve).toBeEnabled();
  const executionResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await approve.click();
  const executionResponse = await executionResponsePromise;
  const executionText = await executionResponse.text();
  expect(executionResponse.ok(), executionText).toBe(true);
  const execution = JSON.parse(executionText) as {
    executionResult?: { executionStatus?: string; jobId?: string | null };
  };
  expect(execution.executionResult?.executionStatus).toBe("succeeded");
  const followUpJobId = execution.executionResult?.jobId;
  expect(followUpJobId).toBeTruthy();

  const persistedJob = getSearchJob(followUpJobId!, { rootDir });
  expect(persistedJob).toMatchObject({
    id: followUpJobId,
    ownerUserId: actor!.userId,
    config: { symbols: ["BTCUSDT"], timeframe: "1h" },
  });
  const persistedProfile = getJobExecutionProfile(followUpJobId!, { rootDir });
  expect(persistedProfile?.passPolicy.thresholds).toMatchObject({
    maxMdd: -0.08,
    minTradeCount: 40,
  });
  expect(persistedProfile?.baseCostConfig).toMatchObject({
    feeRate: 0.0005,
    slippageRate: 0.0003,
  });
  const persistedPlan = getSearchPlan(followUpJobId!, { rootDir });
  expect(persistedPlan?.researchObjectiveKo).toContain("기존 목표의 조건 유지");
  expect(persistedPlan?.researchObjectiveKo).toContain("최대 낙폭 8% 이하");
  expect(persistedPlan?.researchObjectiveKo).toContain("최소 거래 30회 이상");

  const afterApprovalIdsResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(afterApprovalIdsResponse.ok()).toBe(true);
  const afterApprovalJobs = await afterApprovalIdsResponse.json() as { data?: Array<{ id?: string }> };
  const afterApprovalIds = (afterApprovalJobs.data ?? []).map((job) => job.id).filter(Boolean).sort();
  expect(afterApprovalIds).toEqual([...beforeIds, followUpJobId].sort());

  // Stop the bounded asynchronous worker after verifying the approved,
  // persisted job contract so this regression leaves no active Search behind.
  const cancel = await page.request.post(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(followUpJobId!)}/cancel`,
  );
  expect(cancel.ok(), await cancel.text()).toBe(true);
  await expect.poll(async () => {
    const response = await page.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(followUpJobId!)}`,
    );
    if (!response.ok()) return null;
    const body = await response.json() as { data?: { executionActive?: boolean } };
    return body.data?.executionActive ?? null;
  }, { timeout: 30_000, intervals: [250, 500, 1_000] }).toBe(false);
});

test("an approved bounded period follow-up executes inside its persisted range and retains held-out provenance", async ({ page }) => {
  test.setTimeout(150_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const owner = getUserByUsername(E2E_CEO_USERNAME);
  expect(owner?.userId).toBeTruthy();

  const start = Date.UTC(2026, 7, 1, 0, 0);
  const sourceEnd = Date.UTC(2026, 7, 30, 23, 45);
  const heldOutStart = Date.UTC(2026, 7, 31, 0, 0);
  const heldOutEnd = Date.UTC(2026, 8, 1, 23, 45);
  const sourceObjective = "BTCUSDT 15분봉에서 2026-08-01부터 2026-08-30까지 최대 낙폭 20% 이하로 탐색해 주세요.";
  const sourceDraft = buildSearchPlanDraft({
    requestedSymbol: "BTCUSDT",
    requestedTimeframe: "15m",
    researchObjectiveKo: sourceObjective,
  });
  const sourceBody = sourceDraft.createBody as Record<string, any>;
  sourceBody.evaluationWindows = [{
    id: "source-training",
    label: "저장된 학습 구간",
    fromOpenTime: start,
    toOpenTime: sourceEnd,
    requiredForPass: true,
  }];
  sourceBody.heldOutValidationWindow = {
    fromOpenTime: heldOutStart,
    toOpenTime: heldOutEnd,
  };
  sourceBody.dataRef = {
    source: "binance_historical",
    availableFrom: start,
    availableTo: heldOutEnd,
  };
  sourceBody.maxIterations = 1;
  sourceBody.operatorPlan.candidateBudget = 1;
  sourceBody.operatorPlan.maxExperiments = 1;
  sourceBody.operatorPlan.stageBatchSize = 1;
  sourceBody.operatorPlan.maxRuntimeMs = 60_000;
  sourceBody.operatorPlan.searchName = "isolated-completed-period-follow-up-source";
  const rootDir = path.join(dataRoot, "strategy-search");
  const sourceJob = createStrategySearchJobApi(sourceBody, {
    rootDir,
    ownerUserId: owner!.userId,
    researchObjectiveKo: sourceObjective,
  });
  markSearchJobRunning(sourceJob.id, { rootDir });
  markSearchJobCompleted(sourceJob.id, { rootDir });
  expect(getJobExecutionProfile(sourceJob.id, { rootDir })?.heldOutValidationReservation).toBeTruthy();
  const beforePlanResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(beforePlanResponse.ok()).toBe(true);
  const beforePlan = await beforePlanResponse.json() as { data?: Array<{ id?: string }> };
  const beforePlanIds = (beforePlan.data ?? []).map((item) => item.id).filter(Boolean).sort();
  expect(beforePlanIds).toContain(sourceJob.id);

  const sessionId = `agent_completed_period_followup_${Date.now()}`;
  await page.addInitScript((id) => {
    localStorage.setItem("rextora.agent.v2.sessionId", id);
  }, sessionId);
  const entityMemory = {
    strategyId: null,
    strategyLabel: null,
    jobId: sourceJob.id,
    runId: null,
    symbol: "BTCUSDT",
    timeframe: "15m",
    paperSessionId: null,
    lifecycleStage: null,
    previousRecommendation: null,
    previousConclusion: null,
    previousReason: null,
    pendingProposedAction: null,
    pendingPlan: null,
    pinnedObjectiveKo: null,
    pipelineStage: null,
  };
  const sessionResponse = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId,
      // Ensure the server accepts this isolated fixture over any in-flight
      // bootstrap sync from the just-mounted browser session.
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
      entityMemory,
      workspace: { currentSearchJobId: sourceJob.id },
    },
  });
  expect(sessionResponse.ok(), await sessionResponse.text()).toBe(true);
  const seededSession = await sessionResponse.json() as {
    applied?: boolean;
    session?: { entityMemory?: { jobId?: string | null }; workspace?: { currentSearchJobId?: string | null } };
  };
  expect(seededSession.applied).toBe(true);
  expect(seededSession.session?.entityMemory?.jobId).toBe(sourceJob.id);
  expect(seededSession.session?.workspace?.currentSearchJobId).toBe(sourceJob.id);
  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const reloadedSessionResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`,
  );
  expect(reloadedSessionResponse.ok(), await reloadedSessionResponse.text()).toBe(true);
  const reloadedSession = await reloadedSessionResponse.json() as {
    session?: { entityMemory?: { jobId?: string | null }; workspace?: { currentSearchJobId?: string | null } };
  };
  expect(reloadedSession.session?.entityMemory?.jobId).toBe(sourceJob.id);
  expect(reloadedSession.session?.workspace?.currentSearchJobId).toBe(sourceJob.id);

  const query = "같은 조건으로 15분봉 탐색 계획을 준비하되 2026-08-01부터 2026-08-02일까지, 후보 최대 1개, 최대 1회 실험, 최대 60초로 제한해 주세요.";
  await workspace.getByTestId("agent-input-textarea").fill(query);
  const planResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === query,
  );
  await workspace.getByTestId("agent-input-send").click();
  const planResponse = await planResponsePromise;
  const planText = await planResponse.text();
  expect(planResponse.ok(), planText).toBe(true);
  const planBody = JSON.parse(planText) as {
    conversationRoute?: { requiresApproval?: boolean };
    plan?: { validationOk?: boolean; typedCommand?: { parameters?: { createBody?: Record<string, any> } } };
  };
  expect(planBody.conversationRoute?.requiresApproval, planText).toBe(true);
  expect(planBody.plan?.validationOk).toBe(true);
  const proposedBody = planBody.plan?.typedCommand?.parameters?.createBody;
  expect(proposedBody?.evaluationWindows?.[0]).toMatchObject({
    fromOpenTime: start,
    toOpenTime: Date.UTC(2026, 7, 3, 0, 0) - 1,
  });
  expect(proposedBody?.dataRef).toEqual({
    source: "binance_historical",
    availableFrom: start,
    availableTo: heldOutEnd,
  });
  expect(proposedBody?.heldOutValidationWindow).toEqual({
    fromOpenTime: heldOutStart,
    toOpenTime: heldOutEnd,
  });

  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  const approvalText = await approval.getByTestId("agent-approval-plan-fields").textContent();
  expect(approvalText).toContain("2026-08-01");
  expect(approvalText).toContain("2026-08-02");
  const beforeApprovalResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(beforeApprovalResponse.ok()).toBe(true);
  const beforeApproval = await beforeApprovalResponse.json() as { data?: Array<{ id?: string }> };
  expect((beforeApproval.data ?? []).map((item) => item.id).filter(Boolean).sort()).toEqual(beforePlanIds);

  const executionResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const executionResponse = await executionResponsePromise;
  const executionText = await executionResponse.text();
  expect(executionResponse.ok(), executionText).toBe(true);
  const execution = JSON.parse(executionText) as {
    executionResult?: { executionStatus?: string; jobId?: string | null };
    entityMemory?: { jobId?: string | null };
    workspace?: { currentSearchJobId?: string | null };
  };
  expect(execution.executionResult?.executionStatus).toBe("succeeded");
  const followUpJobId = execution.executionResult?.jobId;
  expect(followUpJobId).toBeTruthy();
  expect(execution.entityMemory?.jobId).toBe(followUpJobId);

  await expect.poll(async () => {
    const response = await page.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(followUpJobId!)}`,
    );
    if (!response.ok()) return `http-${response.status()}`;
    const envelope = await response.json() as { data?: { status?: string } };
    return envelope.data?.status ?? "missing";
  }, { timeout: 90_000, intervals: [500, 1_000, 2_000] }).toBe("completed");

  const executedJob = getSearchJob(followUpJobId!, { rootDir });
  const executedProfile = getJobExecutionProfile(followUpJobId!, { rootDir });
  const executedSummary = getStrategySearchJobApi(followUpJobId!, { rootDir });
  expect(executedJob).toMatchObject({
    id: followUpJobId,
    ownerUserId: owner!.userId,
    status: "completed",
    config: {
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      evaluationWindows: [{ fromOpenTime: start, toOpenTime: Date.UTC(2026, 7, 3, 0, 0) - 1 }],
    },
  });
  expect(executedProfile?.dataRef).toEqual({
    source: "binance_historical",
    availableFrom: start,
    availableTo: heldOutEnd,
  });
  expect(executedProfile?.heldOutValidationReservation).toMatchObject({
    window: { fromOpenTime: heldOutStart, toOpenTime: heldOutEnd },
  });
  expect(executedJob?.checkpoint.completedIterations).toBeGreaterThan(0);
  expect(executedJob?.checkpoint.completedIterations).toBeLessThanOrEqual(1);
  expect(executedSummary.statistics?.generated).toBeGreaterThan(0);
  expect(executedSummary.statistics?.evaluated).toBeGreaterThan(0);

  const sessionAfterExecutionResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`,
  );
  expect(sessionAfterExecutionResponse.ok(), await sessionAfterExecutionResponse.text()).toBe(true);
  const sessionAfterExecution = await sessionAfterExecutionResponse.json() as {
    session?: { entityMemory?: { jobId?: string | null }; workspace?: { currentSearchJobId?: string | null } };
  };

  const persistedTrials = listSearchTrials(followUpJobId!, { rootDir });
  const reportQuery = "이 탐색 결과의 실제 평가 수와 검증 한계를 근거와 함께 설명해 주세요.";
  await workspace.getByTestId("agent-input-textarea").fill(reportQuery);
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuery,
  );
  await workspace.getByTestId("agent-input-send").click();
  const reportResponse = await reportResponsePromise;
  const reportText = await reportResponse.text();
  expect(reportResponse.ok(), reportText).toBe(true);
  const reportEnvelope = JSON.parse(reportText) as {
    researchReport?: {
      scope?: { symbols?: string[]; timeframe?: string; analysisStartUtc?: string | null; analysisEndUtc?: string | null };
      experiments?: { persistedTrialCount?: number; evaluatedCount?: number | null };
      validation?: { statusKo?: string; checks?: Array<{ labelKo?: string; statusKo?: string }> };
      heldOutValidation?: { statusKo?: string; candidate?: unknown };
    } | null;
  };
  const report = reportEnvelope.researchReport;
  expect(report, reportText).toBeTruthy();
  expect(sessionAfterExecution.session?.entityMemory?.jobId).toBe(followUpJobId);
  expect(sessionAfterExecution.session?.workspace?.currentSearchJobId).toBe(followUpJobId);
  expect(report?.scope).toMatchObject({
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    analysisStartUtc: new Date(start).toISOString(),
    analysisEndUtc: new Date(Date.UTC(2026, 7, 3, 0, 0) - 1).toISOString(),
  });
  expect(report?.experiments?.persistedTrialCount).toBe(persistedTrials.length);
  expect(report?.experiments?.evaluatedCount).toBe(executedSummary.statistics?.evaluated);
  expect(report?.validation?.statusKo).toBe("근거 부족");
  expect(report?.validation?.checks?.length).toBeGreaterThan(0);
  expect(report?.heldOutValidation?.statusKo).toBe("실행 대기");
  expect(report?.heldOutValidation?.candidate).toBeNull();
  expect(JSON.stringify(report)).not.toContain(followUpJobId!);
});
