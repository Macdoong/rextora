import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../../components/rextora/strategySearch/formDefaults";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { CONTEXT_FALLBACK_PARAMS } from "../../src/lib/rextora/strategy/safeV44Params";
import { computeParamsHash } from "../../src/lib/rextora/strategy/strategyHash";
import { computeStrategyHash } from "../../src/lib/rextora/strategy/strategyHash";
import { storedToDefinition } from "../../src/lib/rextora/strategy/definition/bridge";
import { getStrategyById } from "../../src/lib/rextora/strategy/strategyStore";
import { listSavedBacktests } from "../../src/lib/rextora/backtest/backtestStore";
import {
  buildResearchResultsSummary,
  createStrategySearchJobApi,
  getJobExecutionProfile,
  getSearchJob,
  markSearchJobCompleted,
  markSearchJobRunning,
  saveSearchTrial,
} from "../../src/lib/rextora/strategySearch";
import {
  ENGINE_COST_MODEL_SAFE,
  GROUP_SAFE,
  stampResearchEvaluation,
} from "../../src/lib/rextora/strategySearch/researchEvaluationIdentity";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

function assertPaperOnlyOrderLedger(dataRoot: string) {
  const ordersPath = path.join(dataRoot, "orders.json");
  if (!fs.existsSync(ordersPath)) {
    // A quiet Paper session may not emit an order ledger at all. Absence is a
    // valid zero-order state; an existing but unreadable/malformed ledger must
    // still fail below rather than being treated as safe.
    expect(snapshotPaperOrderLedger(dataRoot)).toEqual({ exists: false, sha256: null });
    return;
  }
  const orders = JSON.parse(fs.readFileSync(ordersPath, "utf8")) as Array<{
    mode?: string;
    status?: string;
    serviceState?: string;
  }>;
  expect(Array.isArray(orders)).toBe(true);
  expect(orders.every((order) =>
    order.mode === "PAPER" &&
    ["paper", "mock", "취소됨", "대기"].includes(order.status ?? "") &&
    ["paper", "simulated"].includes(order.serviceState ?? ""),
  )).toBe(true);
}

async function getIdempotentApiReadWithOneTransientResetRetry(page: import("@playwright/test").Page, url: string) {
  try {
    return await page.request.get(url);
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("ECONNRESET")) throw error;
    // A GET is idempotent. Retry one transport reset from the long-running
    // browser workflow; the caller still verifies the actual persisted run.
    return page.request.get(url);
  }
}

test("AI Desk registers and Backtests an approved candidate but blocks Paper without review evidence", async ({ page }) => {
  test.setTimeout(90_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  const paperOrdersBefore = snapshotPaperOrderLedger(dataRoot);

  const searchRoot = path.join(dataRoot, "strategy-search");
  process.env.REXTORA_DATA_DIR = dataRoot;
  process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
  process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
  fs.mkdirSync(path.join(searchRoot, "jobs"), { recursive: true });
  fs.mkdirSync(path.join(searchRoot, "trials"), { recursive: true });

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const form = createDefaultOperatorFormState();
  const job = createStrategySearchJobApi(
    operatorFormToCreateBody({ ...form, jitterEnabled: true }),
    {
      rootDir: searchRoot,
      ownerUserId: ownerUserId!,
      researchObjectiveKo: "격리된 후보 승격 후 백테스트 계획 연결 검증",
    },
  );
  const storedJob = getSearchJob(job.id, { rootDir: searchRoot });
  expect(storedJob).not.toBeNull();
  const executionProfile = getJobExecutionProfile(job.id, { rootDir: searchRoot });
  expect(executionProfile).not.toBeNull();
  const params = { ...CONTEXT_FALLBACK_PARAMS, ema_fast: 12, sl_atr_mult: 1.5, cost_guard_k: 2 };
  const paramsHash = computeParamsHash(params);
  const cost = executionProfile!.baseCostConfig;
  const scoreWeights = executionProfile!.scoreWeights;
  const jitterConfig = executionProfile!.jitterConfig;
  const costStressScenarios = executionProfile!.costStressScenarios;
  const stamped = stampResearchEvaluation({
    params,
    paramsHash,
    cost,
    symbols: storedJob!.config.symbols,
    timeframe: storedJob!.config.timeframe,
    windows: storedJob!.config.evaluationWindows,
    dataVersion: storedJob!.config.dataVersion,
    evaluationBalance: executionProfile!.balance,
    passPolicy: executionProfile!.passPolicy,
    scoreWeights,
    costStressScenarios,
    jitterConfig,
  });
  expect(stamped.classification.promotionEligible).toBe(true);
  const secondParams = {
    ...params,
    ema_fast: 24,
    sl_atr_mult: 2.75,
    cost_guard_k: 3.5,
  };
  const secondParamsHash = computeParamsHash(secondParams);
  const secondStamped = stampResearchEvaluation({
    params: secondParams,
    paramsHash: secondParamsHash,
    cost,
    symbols: storedJob!.config.symbols,
    timeframe: storedJob!.config.timeframe,
    windows: storedJob!.config.evaluationWindows,
    dataVersion: storedJob!.config.dataVersion,
    evaluationBalance: executionProfile!.balance,
    passPolicy: executionProfile!.passPolicy,
    scoreWeights,
    costStressScenarios,
    jitterConfig,
  });
  expect(secondStamped.classification.promotionEligible).toBe(true);
  saveSearchTrial({
    jobId: job.id,
    iteration: 0,
    candidateId: "e2e_single_promotable_candidate",
    params,
    paramsHash,
    generatorType: "random",
    parentCandidateIds: [],
    score: 0.7,
    passed: true,
    failureReasons: [],
    windowResults: storedJob!.config.evaluationWindows.map((window) => ({
      windowId: window.id,
      symbol: storedJob!.config.symbols[0]!,
      totalReturn: 0.12,
      mdd: -0.04,
      trades: 40,
      winRate: 0.6,
      profitFactor: 1.5,
    })),
    costStressResults: costStressScenarios.map((scenario) => ({ scenarioId: scenario.id, passed: true })),
    jitterResults: Array.from({ length: jitterConfig.sampleCount }, (_, sampleIndex) => ({
      sampleIndex,
      paramsHash: computeParamsHash({ ...params, ema_fast: params.ema_fast + sampleIndex + 1 }),
      passed: true,
      score: 0.7,
    })),
    durationMs: 25,
    createdAt: new Date().toISOString(),
    researchEvaluationIdentity: stamped.researchEvaluationIdentity,
    researchEvaluationHash: stamped.researchEvaluationHash,
    engineCostModel: ENGINE_COST_MODEL_SAFE,
    rankingCompatibilityGroup: GROUP_SAFE,
    rankingEligible: stamped.classification.rankingEligible,
    promotionEligible: stamped.classification.promotionEligible,
  }, { rootDir: searchRoot });
  saveSearchTrial({
    jobId: job.id,
    iteration: 1,
    candidateId: "e2e_second_promotable_candidate",
    params: secondParams,
    paramsHash: secondParamsHash,
    generatorType: "random",
    parentCandidateIds: [],
    score: 0.4,
    passed: true,
    failureReasons: [],
    windowResults: storedJob!.config.evaluationWindows.map((window) => ({
      windowId: window.id,
      symbol: storedJob!.config.symbols[0]!,
      totalReturn: 0.08,
      mdd: -0.03,
      trades: 32,
      winRate: 0.55,
      profitFactor: 1.3,
    })),
    costStressResults: costStressScenarios.map((scenario) => ({ scenarioId: scenario.id, passed: true })),
    jitterResults: Array.from({ length: jitterConfig.sampleCount }, (_, sampleIndex) => ({
      sampleIndex,
      paramsHash: computeParamsHash({ ...secondParams, ema_fast: secondParams.ema_fast + sampleIndex + 1 }),
      passed: true,
      score: 0.4,
    })),
    durationMs: 25,
    createdAt: new Date().toISOString(),
    researchEvaluationIdentity: secondStamped.researchEvaluationIdentity,
    researchEvaluationHash: secondStamped.researchEvaluationHash,
    engineCostModel: ENGINE_COST_MODEL_SAFE,
    rankingCompatibilityGroup: GROUP_SAFE,
    rankingEligible: secondStamped.classification.rankingEligible,
    promotionEligible: secondStamped.classification.promotionEligible,
  }, { rootDir: searchRoot });
  markSearchJobRunning(job.id, { rootDir: searchRoot });
  markSearchJobCompleted(job.id, { rootDir: searchRoot });
  const resultTop10 = buildResearchResultsSummary(job.id, { rootDir: searchRoot }).top10;
  expect(resultTop10.length).toBeGreaterThanOrEqual(2);
  const selectedCandidate = resultTop10[1]!;
  const topCandidate = resultTop10[0]!;
  expect(selectedCandidate.paramsHash).not.toBe(topCandidate.paramsHash);

  const clientSessionId = `agent_promote_${Math.random().toString(36).slice(2, 10)}`;
  const patch = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId: clientSessionId,
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
      entityMemory: {
        ...emptyEntityMemory(),
        jobId: job.id,
        pinnedObjectiveKo: "격리된 후보 승격 후 백테스트 계획 연결 검증",
      },
    },
  });
  expect(patch.ok(), await patch.text()).toBe(true);
  const patchedSessionBody = await patch.json() as { session?: { sessionId?: string } };
  expect(patchedSessionBody.session?.sessionId).toBeTruthy();
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
    key: "rextora.agent.v2.sessionId",
    value: clientSessionId,
  });

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  const promoteRequest = "현재 선택한 탐색의 후보 2를 전략으로 등록해줘";
  await input.fill(promoteRequest);
  const proposePromotionResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === promoteRequest,
  );
  await workspace.getByTestId("agent-input-send").click();
  const proposePromotionResponse = await proposePromotionResponsePromise;
  const proposePromotionText = await proposePromotionResponse.text();
  expect(proposePromotionResponse.ok(), proposePromotionText).toBe(true);
  const proposePromotionBody = JSON.parse(proposePromotionText) as {
    conversationRoute?: { mode?: string; requestedReadTools?: string[]; requestedWriteTools?: string[] };
    proposedAction?: {
      requiresApproval?: boolean;
      summary?: string;
      parameters?: { toolPlan?: Array<{ toolId?: string; arguments?: Record<string, unknown> }> };
    } | null;
    executionResult?: unknown;
  };
  expect(proposePromotionBody.conversationRoute).toMatchObject({
    mode: "PLAN_AND_APPROVE",
    requestedReadTools: ["research.summary"],
    requestedWriteTools: ["results.promote"],
  });
  expect(proposePromotionBody.proposedAction?.requiresApproval).toBe(true);
  expect(proposePromotionBody.proposedAction?.summary).toContain("후보 2");
  expect(proposePromotionBody.proposedAction?.parameters?.toolPlan).toEqual(expect.arrayContaining([
    expect.objectContaining({
      toolId: "results.promote",
      arguments: expect.objectContaining({
        mode: "single",
        candidateRank: 2,
        expectedIteration: selectedCandidate.iteration,
        expectedParamsHash: selectedCandidate.paramsHash,
      }),
    }),
  ]));
  expect(proposePromotionBody.executionResult).toBeUndefined();
  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  await expect(approval.getByTestId("agent-approval-title")).toContainText("후보 2");
  await expect(approval.getByTestId("agent-approval-policy")).toContainText("승인");
  // The approval must match the explicitly selected persisted candidate rank.
  await expect(workspace).toContainText("비트코인 · 15분봉");
  await expect(workspace).toContainText("수익률 12.00%");
  const approvalResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const approvalResponse = await approvalResponsePromise;
  const approvalPayload = await approvalResponse.json() as {
    entityMemory?: { strategyId?: string | null; strategyLabel?: string | null };
    executionResult?: { executionStatus?: string };
    facts?: Array<{ labelKo?: string; value?: string }>;
    messageKo?: string;
    error?: boolean;
  };
  expect(approvalResponse.ok(), JSON.stringify(approvalPayload)).toBe(true);
  const approvalBody = approvalPayload;
  expect(approvalBody.executionResult?.executionStatus).toBe("succeeded");
  const promotedStrategyId = approvalBody.entityMemory?.strategyId;
  expect(promotedStrategyId).toBeTruthy();
  expect(approvalBody.entityMemory?.strategyLabel).toBeTruthy();
  expect(approvalBody.facts).toEqual(expect.arrayContaining([
    expect.objectContaining({ labelKo: "등록한 전략", value: approvalBody.entityMemory?.strategyLabel }),
  ]));

  const strategyFile = path.join(dataRoot, "strategies", `${promotedStrategyId}.json`);
  const promotedRecord = JSON.parse(fs.readFileSync(strategyFile, "utf8")) as {
    ownerUserId?: string;
    paramsHash?: string;
    strategyHash?: string;
    liveEligible?: boolean;
    liveActive?: boolean;
    sourceParamsHash?: string;
  };
  expect(promotedRecord).toMatchObject({
    ownerUserId,
    liveEligible: false,
    liveActive: false,
    sourceParamsHash: selectedCandidate.paramsHash,
  });
  expect(promotedRecord.sourceParamsHash).not.toBe(topCandidate.paramsHash);
  const promotedStrategy = getStrategyById(promotedStrategyId!);
  expect(promotedStrategy).toBeTruthy();
  expect(promotedRecord.paramsHash).toBe(promotedStrategy!.paramsHash);
  expect(promotedRecord.sourceParamsHash).toBe(selectedCandidate.paramsHash);
  expect(promotedRecord.strategyHash).toBe(computeStrategyHash(storedToDefinition(promotedStrategy!)));

  await expect.poll(async () => {
    const sessionResponse = await page.request.get(
      `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`,
    );
    if (!sessionResponse.ok()) return `http-${sessionResponse.status()}`;
    const sessionBody = await sessionResponse.json() as {
      session?: { entityMemory?: { strategyId?: string | null } };
    };
    return sessionBody.session?.entityMemory?.strategyId ?? null;
  }).toBe(promotedStrategyId);

  const nextQuery = "현재 선택된 전략으로 백테스트 계획을 준비해";
  await input.fill(nextQuery);
  const planResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === nextQuery,
  );
  await workspace.getByTestId("agent-input-send").click();
  const planResponse = await planResponsePromise;
  expect(planResponse.ok()).toBe(true);
  const planBody = await planResponse.json() as {
    plan?: {
      typedCommand?: {
        strategyId?: string | null;
        commandType?: string;
        parameters?: Record<string, unknown>;
      };
      executionStarted?: boolean;
      requiresApproval?: boolean;
    };
  };
  expect(planBody.plan?.typedCommand).toMatchObject({
    strategyId: promotedStrategyId,
    commandType: "run_backtest",
  });
  expect(planBody.plan).toMatchObject({ executionStarted: false, requiresApproval: true });

  const backtestApproval = workspace.getByTestId("agent-approval-center");
  await expect(backtestApproval.getByTestId("agent-approval-title")).toContainText("백테스트 계획 검토");
  await expect(workspace).toContainText("10,000 USDT");
  await expect(workspace).toContainText("0.04% · 0.02%");
  await expect(workspace).toContainText("펀딩·스프레드 미적용");
  await expect(workspace).toContainText("Binance 캔들");
  await expect(workspace).toContainText("비용 스트레스");

  const runApprovalPromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await backtestApproval.getByTestId("agent-approval-approve").click();
  const runApprovalResponse = await runApprovalPromise;
  expect(runApprovalResponse.ok()).toBe(true);
  const runApprovalBody = await runApprovalResponse.json() as {
    intentType?: string;
    conclusionKo?: string;
    conversationRoute?: { mode?: string; reason?: string };
    executionResult?: { executionStatus?: string; runId?: string | null };
  };
  const runApprovalRequest = runApprovalResponse.request().postDataJSON() as {
    pendingApprovals?: Array<{ actionId?: string; summary?: string }>;
    pendingProposedAction?: { actionId?: string; summary?: string } | null;
    entityMemory?: { pendingProposedAction?: { actionId?: string; summary?: string } | null };
  };
  expect(runApprovalBody.executionResult?.executionStatus, JSON.stringify({
    intentType: runApprovalBody.intentType,
    conclusionKo: runApprovalBody.conclusionKo,
    conversationRoute: runApprovalBody.conversationRoute,
    executionResult: runApprovalBody.executionResult,
    requestPendingApprovals: runApprovalRequest.pendingApprovals,
    requestPending: runApprovalRequest.pendingProposedAction,
    requestEntityPending: runApprovalRequest.entityMemory?.pendingProposedAction,
  })).toBe("succeeded");
  const runId = runApprovalBody.executionResult?.runId;
  expect(runId).toBeTruthy();

  const savedRunResponse = await getIdempotentApiReadWithOneTransientResetRetry(page,
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(runId!)}`,
  );
  expect(savedRunResponse.ok()).toBe(true);
  const savedRunBody = await savedRunResponse.json() as {
    data?: {
      id?: string;
      status?: string;
      ownerUserId?: string;
      sourceType?: string;
      config?: Record<string, unknown>;
      report?: {
        symbols?: string[];
        timeframe?: string;
        actualFirstCandleTime?: string | null;
        actualLastCandleTime?: string | null;
      };
    };
  };
  const approvedExecutionConfig = planBody.plan?.typedCommand?.parameters ?? {};
  const persistedExecutionConfig = Object.fromEntries(
    Object.entries(approvedExecutionConfig).filter(([key]) => key !== "save"),
  );
  expect(savedRunBody.data).toMatchObject({
    id: runId,
    status: "completed",
    ownerUserId,
    sourceType: "user_backtest_run",
    config: persistedExecutionConfig,
  });
  expect(savedRunBody.data?.report?.symbols).toEqual(persistedExecutionConfig.symbols);
  expect(savedRunBody.data?.report?.timeframe).toBe(persistedExecutionConfig.timeframe);

  // The direct candidate-to-Backtest flow must bind to the numbered saved
  // report candidate even if session memory now points at an unrelated ID.
  const staleContextPatch = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId: clientSessionId,
      updatedAt: new Date(Date.now() + 120_000).toISOString(),
      entityMemory: {
        ...emptyEntityMemory(),
        jobId: job.id,
        runId,
        strategyId: "stale_unrelated_strategy",
      },
    },
  });
  expect(staleContextPatch.ok(), await staleContextPatch.text()).toBe(true);
  await page.reload();
  const reportRefreshQuery = "연구 현황 알려줘";
  await input.fill(reportRefreshQuery);
  const reportRefreshResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportRefreshQuery,
  );
  await workspace.getByTestId("agent-input-send").click();
  const reportRefreshResponse = await reportRefreshResponsePromise;
  expect(reportRefreshResponse.ok(), await reportRefreshResponse.text()).toBe(true);
  const refreshedReport = await reportRefreshResponse.json();
  expect(refreshedReport.scope?.jobId).toBe(job.id);
  expect(refreshedReport.researchReport?.candidates).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        rank: 2,
        statusKo: "탐색 내부 게이트 통과",
        reviewEligibilityKo: "사용자 검토 기준 미충족",
        recommendationSelectionKo: "필수 검토 근거 미충족 · 추천 목록에서 제외",
      }),
    ]),
  );
  const researchReportDetails = workspace.getByTestId("agent-research-report-details").last();
  await expect(researchReportDetails).toBeVisible();
  await researchReportDetails.locator("summary").click();
  const renderedCandidateSummary = await workspace
    .getByTestId("agent-research-report-candidates")
    .last()
    .evaluate((element) => element.outerHTML);
  expect(renderedCandidateSummary).toContain("agent-candidate-backtest-followup-2");

  const priorBacktestReviewQuestion = "방금 백테스트 결과의 저장 근거와 핵심 지표를 알려줘";
  await input.fill(priorBacktestReviewQuestion);
  const priorBacktestReviewResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === priorBacktestReviewQuestion,
  );
  await workspace.getByTestId("agent-input-send").click();
  const priorBacktestReviewResponse = await priorBacktestReviewResponsePromise;
  const priorBacktestReviewText = await priorBacktestReviewResponse.text();
  expect(priorBacktestReviewResponse.ok(), priorBacktestReviewText).toBe(true);
  const priorBacktestReview = JSON.parse(priorBacktestReviewText) as {
    conversationRoute?: { requestedReadTools?: string[] };
  };
  expect(priorBacktestReview.conversationRoute?.requestedReadTools).toContain("backtest.detail");
  const priorBacktestTask = fs.readdirSync(path.join(dataRoot, "agent-tasks"))
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(fs.readFileSync(path.join(dataRoot, "agent-tasks", name), "utf8")) as {
      tasks?: Array<{
        taskId?: string;
        state?: string;
        engineRefs?: { backtestRunId?: string | null };
      }>;
    })
    .flatMap((ledger) => ledger.tasks ?? [])
    .find((task) => task.engineRefs?.backtestRunId === savedRunBody.data?.id);
  expect(priorBacktestTask, `task for reviewed run ${savedRunBody.data?.id}`).toMatchObject({
    state: "completed",
    engineRefs: { backtestRunId: savedRunBody.data?.id },
  });

  const candidateAction = workspace.getByTestId("agent-candidate-backtest-followup-2").last();
  await expect(candidateAction).toBeVisible();
  const candidateBacktestRequest = "후보 2 백테스트 계획 준비해줘";
  const candidateBacktestResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === candidateBacktestRequest,
  );
  await candidateAction.click();
  const candidateBacktestResponse = await candidateBacktestResponsePromise;
  const candidateBacktestResponseText = await candidateBacktestResponse.text();
  expect(candidateBacktestResponse.ok(), candidateBacktestResponseText).toBe(true);
  const candidateBacktestBody = JSON.parse(candidateBacktestResponseText) as {
    conversationRoute?: { requestedWriteTools?: string[]; requestedReadTools?: string[] };
    proposedAction?: {
      summary?: string;
      parameters?: { toolPlan?: Array<{ stepId?: string; toolId?: string; arguments?: Record<string, unknown>; dependsOn?: string[] }> };
    } | null;
    conclusionKo?: string;
    executionResult?: unknown;
  };
  expect(candidateBacktestBody.conversationRoute).toMatchObject({
    requestedReadTools: ["research.summary"],
    requestedWriteTools: ["results.promote", "backtest.run"],
  });
  expect(candidateBacktestBody.proposedAction?.summary).toContain("후보 2");
  const candidatePlan = candidateBacktestBody.proposedAction?.parameters?.toolPlan ?? [];
  expect(candidatePlan).toHaveLength(2);
  expect(candidatePlan[0]).toMatchObject({
    toolId: "results.promote",
    arguments: {
      candidateRank: 2,
      expectedIteration: selectedCandidate.iteration,
      expectedParamsHash: selectedCandidate.paramsHash,
      requireQualified: true,
    },
  });
  expect(candidatePlan[1]).toMatchObject({
    toolId: "backtest.run",
    arguments: { strategyId: "$register_selected_candidate.strategyId" },
    dependsOn: ["register_selected_candidate"],
  });
  expect(JSON.stringify(candidatePlan)).not.toContain("stale_unrelated_strategy");
  expect(candidateBacktestBody.executionResult).toBeUndefined();

  const candidateApproval = workspace.getByTestId("agent-approval-center");
  await expect(candidateApproval).toBeVisible();
  const candidateRunApprovalPromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await candidateApproval.getByTestId("agent-approval-approve").click();
  const candidateRunApprovalResponse = await candidateRunApprovalPromise;
  const candidateRunApprovalText = await candidateRunApprovalResponse.text();
  const candidateRunApprovalBody = JSON.parse(candidateRunApprovalText) as {
    executionResult?: { executionStatus?: string; runId?: string | null };
  };
  expect(candidateRunApprovalResponse.ok(), candidateRunApprovalText).toBe(true);
  expect(candidateRunApprovalBody.executionResult?.executionStatus).toBe("succeeded");
  const candidateRunId = candidateRunApprovalBody.executionResult?.runId;
  expect(candidateRunId).toBeTruthy();
  const persistedCandidateRun = listSavedBacktests(1000).find((run) => run.id === candidateRunId);
  expect(persistedCandidateRun).toMatchObject({
    id: candidateRunId,
    status: "completed",
    ownerUserId,
    strategyId: promotedStrategyId,
  });
  const candidateSavedRunResponse = await getIdempotentApiReadWithOneTransientResetRetry(page,
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(candidateRunId!)}`,
  );
  expect(candidateSavedRunResponse.ok()).toBe(true);
  const candidateSavedRunBody = await candidateSavedRunResponse.json() as {
    data?: {
      status?: string;
      ownerUserId?: string;
      strategyId?: string;
      config?: { strategyId?: string };
      report?: {
        totalReturn?: number | null;
        mdd?: number | null;
        tradeCount?: number | null;
        profitFactor?: number | null;
        costs?: { totalCostUsdt?: number | null };
        symbols?: string[];
        timeframe?: string;
      };
    };
  };
  expect(candidateSavedRunBody.data).toMatchObject({
    status: "completed",
    ownerUserId,
    strategyId: promotedStrategyId,
    config: { strategyId: promotedStrategyId },
  });
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);

  await page.reload();
  const backtestSummaryQuery = "백테스트 결과 보여줘";
  await input.fill(backtestSummaryQuery);
  const backtestSummaryResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === backtestSummaryQuery,
  );
  await workspace.getByTestId("agent-input-send").click();
  const backtestSummaryResponse = await backtestSummaryResponsePromise;
  expect(backtestSummaryResponse.ok(), await backtestSummaryResponse.text()).toBe(true);
  const backtestSummaryBody = await backtestSummaryResponse.json() as {
    conversationRoute?: { requestedReadTools?: string[] };
    scope?: { runId?: string | null };
    facts?: Array<{ labelKo?: string; value?: string; source?: string }>;
  };
  expect(backtestSummaryBody.conversationRoute?.requestedReadTools).toContain("backtest.detail");
  expect(backtestSummaryBody.scope?.runId).toBe(candidateRunId);
  const candidateBacktestTask = fs.readdirSync(path.join(dataRoot, "agent-tasks"))
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(fs.readFileSync(path.join(dataRoot, "agent-tasks", name), "utf8")) as {
      tasks?: Array<{
        taskId?: string;
        state?: string;
        engineRefs?: { backtestRunId?: string | null };
      }>;
    })
    .flatMap((ledger) => ledger.tasks ?? [])
    .find((task) => task.engineRefs?.backtestRunId === candidateRunId);
  expect(candidateBacktestTask, `task for reviewed run ${candidateRunId}`).toMatchObject({
    state: "completed",
    engineRefs: { backtestRunId: candidateRunId },
  });
  expect(backtestSummaryBody.facts).toEqual(expect.arrayContaining([
    expect.objectContaining({ source: "backtest_store", labelKo: "최근 실행 상태", value: "완료" }),
    expect.objectContaining({ source: "backtest_store", labelKo: "최근 완료 백테스트 ID", value: candidateRunId }),
  ]));
  const renderedBacktestCard = workspace.getByTestId("agent-backtest-result-card").last();
  await expect(renderedBacktestCard).toBeVisible();
  await expect(renderedBacktestCard).toContainText("저장된 백테스트 결과");
  await expect(renderedBacktestCard).toContainText("BTCUSDT · 15m");
  for (const labelKo of ["총 수익률", "최대 낙폭(MDD)", "거래 횟수", "수익계수"]) {
    const value = backtestSummaryBody.facts?.find((fact) => fact.labelKo === labelKo)?.value;
    expect(value, `persisted ${labelKo} fact`).toBeTruthy();
    await expect(renderedBacktestCard).toContainText(value!);
  }
  await expect(renderedBacktestCard.getByTestId("agent-backtest-result-open"))
    .toHaveAttribute("href", `/backtest?runId=${encodeURIComponent(candidateRunId!)}`);

  const refreshedResearchQuery = "연구 현황 알려줘";
  await input.fill(refreshedResearchQuery);
  const refreshedResearchResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === refreshedResearchQuery,
  );
  await workspace.getByTestId("agent-input-send").click();
  const refreshedResearchResponse = await refreshedResearchResponsePromise;
  expect(refreshedResearchResponse.ok(), await refreshedResearchResponse.text()).toBe(true);
  const refreshedResearchBody = await refreshedResearchResponse.json() as {
    researchReport?: {
      candidates?: Array<{
        rank?: number;
        name?: string;
        statusKo?: string;
        reviewEligibilityKo?: string;
        recommendationSelectionKo?: string;
      }>;
      candidateReviewPolicy?: { eligibleCandidateCount?: number };
      linkedBacktests?: Array<{
        backtestRunId?: string;
        candidateName?: string;
        symbols?: string[];
        timeframe?: string;
        totalReturn?: number | null;
        mdd?: number | null;
        tradeCount?: number | null;
        profitFactor?: number | null;
        totalCostUsdt?: number | null;
      }>;
    };
  };
  const refreshedCandidate = refreshedResearchBody.researchReport?.candidates?.find(
    (candidate) => candidate.rank === 2,
  );
  expect(refreshedCandidate).toMatchObject({
    statusKo: "탐색 내부 게이트 통과",
    reviewEligibilityKo: "사용자 검토 기준 미충족",
    recommendationSelectionKo: "필수 검토 근거 미충족 · 추천 목록에서 제외",
  });
  expect(refreshedResearchBody.researchReport?.candidateReviewPolicy?.eligibleCandidateCount).toBe(0);
  const linkedCandidateName = refreshedCandidate?.name;
  expect(linkedCandidateName).toBeTruthy();
  const linkedCandidateBacktest = refreshedResearchBody.researchReport?.linkedBacktests?.find(
    (backtest) => backtest.backtestRunId === candidateRunId && backtest.candidateName === linkedCandidateName,
  );
  expect(linkedCandidateBacktest?.backtestRunId).toBe(candidateRunId);
  expect(linkedCandidateBacktest).toMatchObject({
    symbols: candidateSavedRunBody.data?.report?.symbols,
    timeframe: candidateSavedRunBody.data?.report?.timeframe,
    totalReturn: candidateSavedRunBody.data?.report?.totalReturn,
    mdd: candidateSavedRunBody.data?.report?.mdd,
    tradeCount: candidateSavedRunBody.data?.report?.tradeCount,
    profitFactor: candidateSavedRunBody.data?.report?.profitFactor,
    totalCostUsdt: candidateSavedRunBody.data?.report?.costs?.totalCostUsdt,
  });
  const refreshedSessionResponse = await getIdempotentApiReadWithOneTransientResetRetry(page,
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`,
  );
  expect(refreshedSessionResponse.ok(), await refreshedSessionResponse.text()).toBe(true);
  const refreshedSessionBody = await refreshedSessionResponse.json() as {
    session?: {
      conversationTurns?: Array<{
        query?: string;
        response?: {
          researchReport?: {
            linkedBacktests?: Array<{
              backtestRunId?: string;
              candidateName?: string;
              totalReturn?: number | null;
              mdd?: number | null;
              tradeCount?: number | null;
              profitFactor?: number | null;
              totalCostUsdt?: number | null;
            }>;
          } | null;
        } | null;
      }>;
    };
  };
  const persistedResearchTurn = refreshedSessionBody.session?.conversationTurns
    ?.filter((turn) => turn.query === refreshedResearchQuery)
    .at(-1);
  const persistedCandidateBacktest = persistedResearchTurn?.response?.researchReport?.linkedBacktests?.find(
    (backtest) => backtest.backtestRunId === candidateRunId && backtest.candidateName === linkedCandidateName,
  );
  expect(persistedCandidateBacktest?.backtestRunId).toBe(candidateRunId);
  expect(persistedCandidateBacktest).toMatchObject({
    totalReturn: candidateSavedRunBody.data?.report?.totalReturn,
    mdd: candidateSavedRunBody.data?.report?.mdd,
    tradeCount: candidateSavedRunBody.data?.report?.tradeCount,
    profitFactor: candidateSavedRunBody.data?.report?.profitFactor,
    totalCostUsdt: candidateSavedRunBody.data?.report?.costs?.totalCostUsdt,
  });
  const refreshedResearchDetails = workspace.getByTestId("agent-research-report-details").last();
  await refreshedResearchDetails.locator("summary").click();
  const linkedBacktestEvidence = workspace.getByTestId("agent-research-report-backtests").last();
  await expect(linkedBacktestEvidence).toBeVisible();
  await expect(linkedBacktestEvidence).toContainText("저장 백테스트 교차 검증");
  await expect(linkedBacktestEvidence).toContainText("추천·Paper 승인 자격을 뜻하지 않습니다");
  const linkedMetrics = candidateSavedRunBody.data?.report;
  expect(typeof linkedMetrics?.totalReturn).toBe("number");
  expect(typeof linkedMetrics?.mdd).toBe("number");
  expect(typeof linkedMetrics?.tradeCount).toBe("number");
  expect(typeof linkedMetrics?.profitFactor).toBe("number");
  expect(typeof linkedMetrics?.costs?.totalCostUsdt).toBe("number");
  for (const [label, value] of [
    ["백테스트 수익률", `${(linkedMetrics!.totalReturn! * 100).toFixed(2)}%`],
    ["백테스트 MDD", `${(linkedMetrics!.mdd! * 100).toFixed(2)}%`],
    ["거래", `${linkedMetrics!.tradeCount}회`],
    ["수익계수", linkedMetrics!.profitFactor!.toFixed(2)],
    ["총 비용", `${linkedMetrics!.costs!.totalCostUsdt!.toFixed(2)} USDT`],
  ]) {
    await expect(linkedBacktestEvidence).toContainText(label);
    await expect(linkedBacktestEvidence).toContainText(value);
  }

  const staleContextForMissingRank = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId: clientSessionId,
      updatedAt: new Date(Date.now() + 180_000).toISOString(),
      entityMemory: {
        ...emptyEntityMemory(),
        jobId: job.id,
        runId: candidateRunId,
        strategyId: "stale_unrelated_strategy",
      },
    },
  });
  expect(staleContextForMissingRank.ok(), await staleContextForMissingRank.text()).toBe(true);
  const backtestsBeforeUnqualifiedCandidate = listSavedBacktests(1000).map((run) => run.id).sort();
  await page.reload();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const reloadedResearchTurn = workspace.getByTestId("agent-message-turn").last();
  await expect(reloadedResearchTurn.getByTestId("agent-research-report-summary")).toBeVisible();
  await reloadedResearchTurn.getByText("상세 연구 보고서 보기").click();
  const reloadedLinkedBacktests = reloadedResearchTurn.getByTestId("agent-research-report-backtests");
  for (const [, value] of [
    ["백테스트 수익률", `${(linkedMetrics!.totalReturn! * 100).toFixed(2)}%`],
    ["백테스트 MDD", `${(linkedMetrics!.mdd! * 100).toFixed(2)}%`],
    ["거래", `${linkedMetrics!.tradeCount}회`],
    ["수익계수", linkedMetrics!.profitFactor!.toFixed(2)],
    ["총 비용", `${linkedMetrics!.costs!.totalCostUsdt!.toFixed(2)} USDT`],
  ]) {
    await expect(reloadedLinkedBacktests).toContainText(value);
  }
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(reloadedLinkedBacktests).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(viewport.width);
    const evidenceBounds = await reloadedLinkedBacktests.boundingBox();
    expect(evidenceBounds).toBeTruthy();
    expect(evidenceBounds!.x).toBeGreaterThanOrEqual(0);
    expect(evidenceBounds!.x + evidenceBounds!.width).toBeLessThanOrEqual(viewport.width);
    for (const [, value] of [
      ["백테스트 수익률", `${(linkedMetrics!.totalReturn! * 100).toFixed(2)}%`],
      ["백테스트 MDD", `${(linkedMetrics!.mdd! * 100).toFixed(2)}%`],
      ["거래", `${linkedMetrics!.tradeCount}회`],
      ["수익계수", linkedMetrics!.profitFactor!.toFixed(2)],
      ["총 비용", `${linkedMetrics!.costs!.totalCostUsdt!.toFixed(2)} USDT`],
    ]) {
      await expect(reloadedLinkedBacktests).toContainText(value);
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  const missingCandidateRequest = "백테스트 후보 3번 실행 계획 준비해줘";
  await input.fill(missingCandidateRequest);
  const missingCandidateResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === missingCandidateRequest,
  );
  await workspace.getByTestId("agent-input-send").click();
  const missingCandidateResponse = await missingCandidateResponsePromise;
  const missingCandidateBody = await missingCandidateResponse.json() as {
    proposedAction?: unknown;
    executionResult?: unknown;
    conversationRoute?: { requestedWriteTools?: string[] };
  };
  expect(missingCandidateResponse.ok()).toBe(true);
  expect(missingCandidateBody.conversationRoute?.requestedWriteTools).toEqual(["results.promote", "backtest.run"]);
  expect(missingCandidateBody.proposedAction ?? null).toBeNull();
  expect(missingCandidateBody.executionResult).toBeUndefined();
  expect(listSavedBacktests(1000).map((run) => run.id).sort()).toEqual(backtestsBeforeUnqualifiedCandidate);
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);
  // Stop the mounted client from autosyncing its intentionally stale memory
  // while this fixture restores the authoritative server snapshot.
  await page.goto("about:blank");
  const restoreVerifiedContext = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId: clientSessionId,
      updatedAt: new Date(Date.now() + 180_000).toISOString(),
      entityMemory: {
        ...emptyEntityMemory(),
        jobId: job.id,
        runId: candidateRunId,
        strategyId: promotedStrategyId,
      },
    },
  });
  const restoreVerifiedContextBody = await restoreVerifiedContext.json() as {
    applied?: boolean;
    session?: { updatedAt?: string; entityMemory?: { strategyId?: string | null } };
  };
  expect(restoreVerifiedContext.ok(), JSON.stringify(restoreVerifiedContextBody)).toBe(true);
  expect(restoreVerifiedContextBody.applied).toBe(true);
  expect(restoreVerifiedContextBody.session?.entityMemory?.strategyId).toBe(promotedStrategyId);
  const restoredSessionResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`,
  );
  const restoredSessionBody = await restoredSessionResponse.json() as {
    session?: { entityMemory?: { strategyId?: string | null } };
  };
  expect(restoredSessionBody.session?.entityMemory?.strategyId).toBe(promotedStrategyId);
  await page.goto("/ai-desk");

  const reportQuery = "이 탐색 결과가 무엇인지 근거와 한계를 설명해줘";
  await input.fill(reportQuery);
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuery,
  );
  await workspace.getByTestId("agent-input-send").click();
  const reportResponse = await reportResponsePromise;
  const reportResponseText = await reportResponse.text();
  expect(reportResponse.ok(), reportResponseText).toBe(true);
  const reportBody = JSON.parse(reportResponseText) as {
    researchReport?: {
      candidateReviewPolicy?: {
        eligibleCandidateCount?: number;
        summaryKo?: string;
      };
      linkedBacktests?: Array<{
        symbols?: string[];
        timeframe?: string;
        actualFirstCandleTime?: string | null;
        actualLastCandleTime?: string | null;
      }>;
    };
  };
  expect(reportBody.researchReport?.linkedBacktests).toEqual(expect.arrayContaining([
    expect.objectContaining({
      symbols: savedRunBody.data?.report?.symbols,
      timeframe: savedRunBody.data?.report?.timeframe,
      actualFirstCandleTime: savedRunBody.data?.report?.actualFirstCandleTime,
      actualLastCandleTime: savedRunBody.data?.report?.actualLastCandleTime,
    }),
  ]));
  expect(reportBody.researchReport?.candidateReviewPolicy).toMatchObject({
    eligibleCandidateCount: 0,
    summaryKo: "모든 필수 검증 근거를 충족한 사용자 검토 후보가 없습니다. 후보별 보류 사유를 확인하세요.",
  });
  const researchTurn = page.locator('[data-testid="agent-message-turn"]').last();
  await researchTurn.getByText("상세 연구 보고서 보기").click();
  const linkedRunCard = researchTurn.getByTestId("agent-research-report-backtests");
  await expect(linkedRunCard).toBeVisible();
  await expect(linkedRunCard).toContainText("실제 실행 종목·시간 단위·캔들 기간을 표시합니다");
  const displayedTimeframe = savedRunBody.data?.report?.timeframe === "15m"
    ? "15분봉"
    : savedRunBody.data?.report?.timeframe ?? "시간 단위 확인 불가";
  await expect(linkedRunCard).toContainText(displayedTimeframe);

  // This isolated E2E fixture has a real owner-linked Backtest but deliberately
  // lacks full candidate-review evidence. A saved Backtest alone must not
  // authorize Paper preparation for a Search-sourced candidate.
  await page.goto(`/results?jobId=${encodeURIComponent(job.id)}`);
  const resultsWorkbench = page.getByTestId("results-workbench");
  await expect(resultsWorkbench).toBeVisible();
  await resultsWorkbench.getByTestId("nav-results-section-library").click();
  const paperReviewDisclaimer = resultsWorkbench.getByTestId("library-paper-evidence-note");
  await expect(paperReviewDisclaimer).toBeVisible({ timeout: 20_000 });
  await expect(paperReviewDisclaimer).toContainText("독립 검증이나 AI 추천 여부를 확인할 수 없으며");
  const strategyResponse = await page.request.get(`${origin}/api/rextora/strategies?id=${encodeURIComponent(promotedStrategyId!)}`);
  expect(strategyResponse.ok()).toBe(true);
  const strategyEnvelope = await strategyResponse.json() as { data?: { lastBacktest?: unknown } };
  expect(strategyEnvelope.data?.lastBacktest).toBeTruthy();
  const prepareResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/strategies") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.action === "apply_paper",
  );
  const paperSessionRoot = path.join(dataRoot, "paper-sessions");
  const paperSessionsBeforePrepare = fs.existsSync(paperSessionRoot)
    ? fs.readdirSync(paperSessionRoot).filter((name) => name.endsWith(".json")).sort()
    : [];
  let paperPrepareRequestCount = 0;
  page.on("request", (request) => {
    if (
      request.url().endsWith("/api/rextora/strategies") &&
      request.method() === "POST" &&
      request.postDataJSON()?.action === "apply_paper"
    ) paperPrepareRequestCount += 1;
  });
  await resultsWorkbench.getByTestId(`library-paper-${promotedStrategyId}`).click();
  const prepareResponse = await prepareResponsePromise;
  const prepareResponseText = await prepareResponse.text();
  const preparedBody = JSON.parse(prepareResponseText) as {
    data?: { session?: { id?: string; strategyId?: string; strategyHash?: string; paramsHash?: string; sourceParamsHash?: string | null; sourceResearchJobId?: string | null; sourceTrialIteration?: number | null; status?: string; exchangeCalled?: boolean; backtestRunId?: string | null }; paperApprovalDeepLink?: string };
    error?: string;
  };
  if (!prepareResponse.ok()) {
    expect(prepareResponse.status()).toBe(400);
    expect(preparedBody.error).toBe("저장된 탐색 작업과 통과 후보를 확인할 수 없어 Paper 준비를 중단했습니다.");
    const paperSessionsAfterPrepare = fs.existsSync(paperSessionRoot)
      ? fs.readdirSync(paperSessionRoot).filter((name) => name.endsWith(".json")).sort()
      : [];
    expect(paperSessionsAfterPrepare).toEqual(paperSessionsBeforePrepare);
    expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);
    await expect(resultsWorkbench).toContainText(preparedBody.error!);
    const blockedPaperAction = resultsWorkbench.getByTestId(`library-paper-${promotedStrategyId}`);
    await expect(blockedPaperAction).toBeDisabled();
    await expect(resultsWorkbench.getByTestId(`library-paper-block-${promotedStrategyId}`)).toContainText(preparedBody.error!);
    await blockedPaperAction.evaluate((button: HTMLButtonElement) => button.click());
    expect(paperPrepareRequestCount).toBe(1);
    return;
  }
  expect(prepareResponse.request().postDataJSON()).toMatchObject({
    action: "apply_paper",
    id: promotedStrategyId,
    backtestRunId: candidateRunId,
  });
  expect(prepareResponse.request().postDataJSON()?.idempotencyKey).toMatch(/^paper-ui-/);
  expect(preparedBody.data?.session).toMatchObject({
    strategyId: promotedStrategyId,
    strategyHash: promotedRecord.strategyHash,
    paramsHash: promotedRecord.paramsHash,
    sourceParamsHash: selectedCandidate.paramsHash,
    sourceResearchJobId: job.id,
    sourceTrialIteration: selectedCandidate.iteration,
    status: "pending_approval",
    exchangeCalled: false,
    backtestRunId: candidateRunId,
  });
  const paperSessionId = preparedBody.data?.session?.id;
  expect(paperSessionId).toBeTruthy();
  expect(preparedBody.data?.paperApprovalDeepLink).toContain(encodeURIComponent(paperSessionId!));
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);

  await page.goto(`/paper-trading?sessionId=${encodeURIComponent(paperSessionId!)}`);
  await expect(page.getByTestId("paper-approval-pending-copy")).toBeVisible();
  const paperStartResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/rextora/paper/session/${paperSessionId}`) &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.action === "approve",
  );
  await page.getByTestId("paper-start").click();
  const paperStartResponse = await paperStartResponsePromise;
  const paperStartedBody = await paperStartResponse.json() as {
    data?: { session?: { id?: string; strategyId?: string; status?: string; exchangeCalled?: boolean } };
  };
  expect(paperStartResponse.ok()).toBe(true);
  expect(paperStartedBody.data?.session).toMatchObject({
    id: paperSessionId,
    strategyId: promotedStrategyId,
    status: "active",
    exchangeCalled: false,
  });
  // startBotRuntime launches the first Paper scan asynchronously. Let that
  // bounded scan settle before taking the post-start baseline so the stop
  // assertion measures late work, not the initial simulated scan.
  await page.waitForTimeout(1_500);
  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/bot/status`);
    if (!response.ok()) return null;
    const payload = await response.json() as { data?: { runtime?: { scanInProgress?: boolean } } };
    return payload.data?.runtime?.scanInProgress ?? null;
  }, { timeout: 20_000, intervals: [250, 500, 1_000] }).toBe(false);
  // A functioning Paper session may append simulated PAPER ledger rows. The
  // safety invariant is that this path never writes a LIVE/exchange order.
  assertPaperOnlyOrderLedger(dataRoot);
  const paperOrdersAfterStart = snapshotPaperOrderLedger(dataRoot);
  await page.getByTestId("paper-session-stop").click();
  await expect(page.getByTestId("paper-session-state-chip")).toHaveText("종료");
  // Give any in-flight market-data scan time to settle. Stopping the persisted
  // Paper session must fence late work as well as clear the UI state.
  await page.waitForTimeout(1_500);
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersAfterStart);

  const paperResponse = await page.request.get(`${origin}/api/rextora/paper/session`);
  expect(paperResponse.ok()).toBe(true);
  const paperBody = await paperResponse.json() as { data?: { active?: unknown } };
  expect(paperBody.data?.active ?? null).toBeNull();
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersAfterStart);
  const backtestTaskStatesAfterManualPaper = fs.readdirSync(path.join(dataRoot, "agent-tasks"))
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(fs.readFileSync(path.join(dataRoot, "agent-tasks", name), "utf8")) as {
      tasks?: Array<{
        state?: string;
        engineRefs?: { backtestRunId?: string | null };
      }>;
    })
    .flatMap((ledger) => ledger.tasks ?? [])
    .filter((task) => task.engineRefs?.backtestRunId);
  expect(backtestTaskStatesAfterManualPaper).toEqual(expect.arrayContaining([
    expect.objectContaining({
      state: "completed",
      engineRefs: expect.objectContaining({ backtestRunId: runId }),
    }),
    expect.objectContaining({
      state: "completed",
      engineRefs: expect.objectContaining({ backtestRunId: candidateRunId }),
    }),
  ]));
  const persistedPaperSession = JSON.parse(fs.readFileSync(
    path.join(dataRoot, "paper-sessions", `${paperSessionId}.json`),
    "utf8",
  )) as {
    id?: string;
    strategyId?: string;
    sourceResearchJobId?: string | null;
    sourceTrialIteration?: number | null;
    strategyHash?: string;
    paramsHash?: string;
    sourceParamsHash?: string | null;
    backtestRunId?: string | null;
    status?: string;
    exchangeCalled?: boolean;
  };
  expect(persistedPaperSession).toMatchObject({
    id: paperSessionId,
    strategyId: promotedStrategyId,
    strategyHash: promotedRecord.strategyHash,
    paramsHash: promotedRecord.paramsHash,
    sourceParamsHash: selectedCandidate.paramsHash,
    sourceResearchJobId: job.id,
    sourceTrialIteration: selectedCandidate.iteration,
    backtestRunId: candidateRunId,
    status: "stopped",
    exchangeCalled: false,
  });

  // AI Desk is the primary workflow: preparing Paper conversationally must
  // preserve the exact Backtest run already selected in this conversation.
  await page.goto("/ai-desk");
  const desk = page.getByTestId("dashboard-agent-workspace");
  const deskInput = desk.getByTestId("agent-input-textarea");
  const reloadedAgentSessionResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`,
  );
  expect(reloadedAgentSessionResponse.ok()).toBe(true);
  const reloadedAgentSessionBody = await reloadedAgentSessionResponse.json() as {
    session?: {
      entityMemory?: { runId?: string | null };
      workspace?: { currentBacktestRunId?: string | null };
    };
  };
  expect(reloadedAgentSessionBody.session?.entityMemory?.runId).toBe(candidateRunId);
  expect(reloadedAgentSessionBody.session?.workspace?.currentBacktestRunId).toBe(candidateRunId);
  const backtestTaskStatesAfterSessionReload = fs.readdirSync(path.join(dataRoot, "agent-tasks"))
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(fs.readFileSync(path.join(dataRoot, "agent-tasks", name), "utf8")) as {
      tasks?: Array<{
        state?: string;
        engineRefs?: { backtestRunId?: string | null };
      }>;
    })
    .flatMap((ledger) => ledger.tasks ?? [])
    .filter((task) => task.engineRefs?.backtestRunId);
  expect(backtestTaskStatesAfterSessionReload).toEqual(expect.arrayContaining([
    expect.objectContaining({
      state: "completed",
      engineRefs: expect.objectContaining({ backtestRunId: runId }),
    }),
    expect.objectContaining({
      state: "completed",
      engineRefs: expect.objectContaining({ backtestRunId: candidateRunId }),
    }),
  ]));
  const paperPlanQuery = "현재 선택된 전략으로 모의매매 계획 준비해";
  const paperPlanRequestPromise = page.waitForRequest((request) =>
    request.url().endsWith("/api/rextora/agent") &&
    request.method() === "POST" &&
    request.postDataJSON()?.query === paperPlanQuery,
  );
  const paperPlanResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === paperPlanQuery,
  );
  await deskInput.fill(paperPlanQuery);
  await desk.getByTestId("agent-input-send").click();
  const paperPlanRequest = await paperPlanRequestPromise;
  expect(paperPlanRequest.postDataJSON()?.sessionId).toBe(patchedSessionBody.session?.sessionId);
  expect(paperPlanRequest.postDataJSON()?.entityMemory?.runId).toBe(candidateRunId);
  const paperPlanResponse = await paperPlanResponsePromise;
  const paperPlanText = await paperPlanResponse.text();
  expect(paperPlanResponse.ok(), paperPlanText).toBe(true);
  const paperPlanBody = JSON.parse(paperPlanText) as {
    conversationRoute?: { mode?: string; requestedWriteTools?: string[] };
    plan?: { fields?: Array<{ key?: string; labelKo?: string; value?: string }>; typedCommand?: { parameters?: Record<string, unknown> } | null } | null;
  };
  expect(paperPlanBody.conversationRoute).toMatchObject({
    mode: "PLAN_AND_APPROVE",
    requestedWriteTools: ["paper.prepare"],
  });
  expect(paperPlanBody.plan?.fields?.some((field) =>
    field.labelKo === "저장 백테스트 연결" &&
    field.value?.includes(candidateRunId),
  ), "the persisted approval plan must expose the exact saved Backtest identity").toBe(true);
  expect(
    paperPlanBody.plan?.typedCommand?.parameters,
    JSON.stringify({ fields: paperPlanBody.plan?.fields, typedCommand: paperPlanBody.plan?.typedCommand }),
  ).toMatchObject({
    strategyId: promotedStrategyId,
    backtestRunId: candidateRunId,
  });

  const aiPaperApproval = desk.getByTestId("agent-approval-center");
  await expect(aiPaperApproval).toBeVisible();
  await expect(aiPaperApproval).toContainText("저장 백테스트");
  await expect(aiPaperApproval).toContainText("모의매매 근거로 연결");
  await expect(aiPaperApproval.getByTestId("agent-approval-approve")).toBeEnabled();
  const aiSessionId = paperPlanRequest.postDataJSON()?.sessionId as string;
  const aiSessionSnapshotResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(aiSessionId)}`,
  );
  const aiSessionSnapshot = await aiSessionSnapshotResponse.json() as {
    session?: { entityMemory?: { pendingProposedAction?: { actionId?: string; summary?: string } | null }; workspace?: { pendingApprovals?: Array<{ actionId?: string; summary?: string }> } };
  };
  expect(aiSessionSnapshot.session?.workspace?.pendingApprovals).toHaveLength(1);
  expect(aiSessionSnapshot.session?.workspace?.pendingApprovals?.[0]?.actionId).toBe(
    aiSessionSnapshot.session?.entityMemory?.pendingProposedAction?.actionId,
  );
  const aiPaperPrepareResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await aiPaperApproval.getByTestId("agent-approval-approve").click();
  const aiPaperPrepareResponse = await aiPaperPrepareResponsePromise;
  const aiPaperPrepareText = await aiPaperPrepareResponse.text();
  expect(aiPaperPrepareResponse.ok(), aiPaperPrepareText).toBe(true);
  const aiPaperPrepareBody = JSON.parse(aiPaperPrepareText) as {
    intentType?: string;
    conclusionKo?: string;
    conversationRoute?: { mode?: string; requestedWriteTools?: string[] };
    entityMemory?: { paperSessionId?: string | null };
    executionResult?: { executionStatus?: string };
  };
  expect(aiPaperPrepareBody.executionResult?.executionStatus, JSON.stringify({
    intentType: aiPaperPrepareBody.intentType,
    conclusionKo: aiPaperPrepareBody.conclusionKo,
    conversationRoute: aiPaperPrepareBody.conversationRoute,
    executionResult: aiPaperPrepareBody.executionResult,
    entityPaperSessionId: aiPaperPrepareBody.entityMemory?.paperSessionId,
  })).toBe("succeeded");
  const aiPaperSessionId = aiPaperPrepareBody.entityMemory?.paperSessionId;
  expect(aiPaperSessionId).toBeTruthy();
  const aiPendingPaperResponse = await page.request.get(
    `${origin}/api/rextora/paper/session/${encodeURIComponent(aiPaperSessionId!)}`,
  );
  expect(aiPendingPaperResponse.ok()).toBe(true);
  const aiPendingPaperBody = await aiPendingPaperResponse.json() as {
    data?: { session?: { id?: string; strategyId?: string; strategyHash?: string; paramsHash?: string; sourceParamsHash?: string | null; sourceResearchJobId?: string | null; sourceTrialIteration?: number | null; backtestRunId?: string | null; status?: string; exchangeCalled?: boolean } };
  };
  expect(aiPendingPaperBody.data?.session).toMatchObject({
    id: aiPaperSessionId,
    strategyId: promotedStrategyId,
    strategyHash: promotedRecord.strategyHash,
    paramsHash: promotedRecord.paramsHash,
    sourceParamsHash: selectedCandidate.paramsHash,
    sourceResearchJobId: job.id,
    sourceTrialIteration: selectedCandidate.iteration,
    backtestRunId: candidateRunId,
    status: "pending_approval",
    exchangeCalled: false,
  });
  await page.goto(`/paper-trading?sessionId=${encodeURIComponent(aiPaperSessionId!)}`);
  await expect(page.getByTestId("paper-approval-pending-copy")).toBeVisible();
  const aiPaperStartResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/rextora/paper/session/${aiPaperSessionId}`) &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.action === "approve",
  );
  await page.getByTestId("paper-start").click();
  const aiPaperStartResponse = await aiPaperStartResponsePromise;
  const aiPaperStartText = await aiPaperStartResponse.text();
  expect(aiPaperStartResponse.ok(), aiPaperStartText).toBe(true);
  const aiPaperStartBody = JSON.parse(aiPaperStartText) as {
    data?: { session?: { id?: string; strategyId?: string; backtestRunId?: string | null; status?: string; exchangeCalled?: boolean } };
  };
  expect(aiPaperStartBody.data?.session).toMatchObject({
    id: aiPaperSessionId,
    strategyId: promotedStrategyId,
    backtestRunId: candidateRunId,
    status: "active",
    exchangeCalled: false,
  });
  assertPaperOnlyOrderLedger(dataRoot);
  await page.getByTestId("paper-session-stop").click();
  await expect(page.getByTestId("paper-session-state-chip")).toHaveText("종료");
  const paperOrdersBeforeNoEvidenceRequest = snapshotPaperOrderLedger(dataRoot);

  const noEvidenceQuery = "현재 선택한 탐색의 최상위 후보를 전략으로 등록해줘";
  const noEvidenceResponse = await page.request.post(`${origin}/api/rextora/agent`, {
    data: {
      query: noEvidenceQuery,
      history: [],
      entityMemory: {
        ...emptyEntityMemory(),
        jobId: `missing_search_${Math.random().toString(36).slice(2, 10)}`,
      },
      pendingApprovals: [],
    },
    headers: { Origin: origin },
  });
  expect(noEvidenceResponse.ok()).toBe(true);
  const noEvidenceBody = await noEvidenceResponse.json() as {
    conversationRoute?: { mode?: string; requestedWriteTools?: string[] };
    proposedAction?: unknown;
    executionResult?: unknown;
    messageKo?: string;
    interpretationKo?: string;
  };
  expect(noEvidenceBody.conversationRoute, JSON.stringify(noEvidenceBody)).toMatchObject({
    mode: "DIRECT_ANSWER",
    requestedWriteTools: [],
  });
  expect(noEvidenceBody.proposedAction ?? null).toBeNull();
  expect(noEvidenceBody.executionResult).toBeUndefined();
  expect(noEvidenceBody.interpretationKo).toContain(
    "저장 후보 근거를 확인하지 못해 전략 등록 승인을 만들지 않았습니다",
  );
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBeforeNoEvidenceRequest);
});
