import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { buildNewSearchPlan } from "../../src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { resolveOwnedAgentSessionId } from "../../src/lib/rextora/agent/v2/session/sessionPersistence";
import { createTaskFromPlan } from "../../src/lib/rextora/agent/v2/orchestration/taskOrchestrator";
import { approvePlanV2, createPlanV2 } from "../../src/lib/rextora/agent/v2/planner";
import { markSearchJobCompleted, markSearchJobRunning } from "../../src/lib/rextora/strategySearch/jobStore";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("one operator cannot read or execute another operator's Research or Strategy", async ({ page, browser }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const password = `e2e-isolation-${suffix}`;
  const ownerUsername = `e2e_owner_${suffix}`;
  const otherUsername = `e2e_other_${suffix}`;

  const adminLogin = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(adminLogin.ok(), await adminLogin.text()).toBe(true);
  for (const [username, displayName] of [
    [ownerUsername, "격리 소유자"],
    [otherUsername, "격리 사용자"],
  ] as const) {
    const created = await page.request.post(`${origin}/api/rextora/admin/users`, {
      data: { username, displayName, role: "operator", password },
      headers: { Origin: origin },
    });
    expect(created.ok(), await created.text()).toBe(true);
  }

  const ownerContext = await browser.newContext();
  const otherContext = await browser.newContext();
  try {
    const ownerLogin = await ownerContext.request.post(`${origin}/api/rextora/auth/login`, {
      data: { username: ownerUsername, password },
      headers: { Origin: origin },
    });
    const otherLogin = await otherContext.request.post(`${origin}/api/rextora/auth/login`, {
      data: { username: otherUsername, password },
      headers: { Origin: origin },
    });
    expect(ownerLogin.ok(), await ownerLogin.text()).toBe(true);
    expect(otherLogin.ok(), await otherLogin.text()).toBe(true);

    const strategyResponse = await ownerContext.request.post(`${origin}/api/rextora/strategies`, {
      data: {
        action: "create",
        name: "Disposable isolation strategy",
        strategyType: "condition_builder",
        timeframe: "15m",
      },
      headers: { Origin: origin },
    });
    expect(strategyResponse.ok(), await strategyResponse.text()).toBe(true);
    const strategyBody = await strategyResponse.json() as {
      data?: { id?: string; ownerUserId?: string; strategyHash?: string };
    };
    const strategyId = strategyBody.data?.id;
    expect(strategyId).toBeTruthy();
    expect(strategyBody.data?.ownerUserId).toBeTruthy();
    expect(strategyBody.data?.strategyHash).toMatch(/^[a-f0-9]{64}$/);

    const { draft } = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: "격리 접근 경계 검증용으로 생성만 하고 실행하지 않습니다.",
    });
    const createBody = draft.createBody as {
      maxIterations: number;
      operatorPlan: {
        candidateBudget: number;
        maxExperiments: number;
        stageBatchSize: number;
        maxRuntimeMs: number;
      };
    };
    createBody.maxIterations = 1;
    createBody.operatorPlan.candidateBudget = 1;
    createBody.operatorPlan.maxExperiments = 1;
    createBody.operatorPlan.stageBatchSize = 1;
    createBody.operatorPlan.maxRuntimeMs = 60_000;
    const searchCreate = await ownerContext.request.post(`${origin}/api/rextora/strategy-search`, {
      data: createBody,
      headers: { "Idempotency-Key": `e2e-user-isolation-${randomUUID()}` },
    });
    expect(searchCreate.status(), await searchCreate.text()).toBe(201);
    const searchBody = await searchCreate.json() as {
      data?: { id?: string; status?: string; ownerUserId?: string };
    };
    const jobId = searchBody.data?.id;
    expect(jobId).toBeTruthy();
    expect(searchBody.data?.status).toBe("queued");
    const ownerRawTrialPreview = await ownerContext.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/raw-trials`,
    );
    expect(ownerRawTrialPreview.ok()).toBe(true);
    const ownerRawTrialPreviewBody = await ownerRawTrialPreview.json() as {
      data?: { policy?: unknown };
    };

    const ownerStrategy = await ownerContext.request.get(
      `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId!)}`,
    );
    expect(ownerStrategy.ok()).toBe(true);
    const foreignStrategy = await otherContext.request.get(
      `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId!)}`,
    );
    expect(foreignStrategy.status()).toBe(404);
    const foreignStrategyList = await otherContext.request.get(`${origin}/api/rextora/strategies`);
    expect(foreignStrategyList.ok()).toBe(true);
    const foreignStrategies = await foreignStrategyList.json() as { data?: Array<{ id: string }> };
    expect(foreignStrategies.data?.some((row) => row.id === strategyId)).toBe(false);

    const ownerSearch = await ownerContext.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
    );
    expect(ownerSearch.ok()).toBe(true);
    const foreignSearch = await otherContext.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
    );
    expect(foreignSearch.status()).toBe(404);
    const foreignJobList = await otherContext.request.get(
      `${origin}/api/rextora/strategy-search`,
    );
    expect(foreignJobList.ok()).toBe(true);
    const foreignJobListBody = await foreignJobList.json() as {
      data?: Array<{ id?: string }>;
    };
    expect(foreignJobListBody.data?.some((row) => row.id === jobId)).toBe(false);

    const foreignEvidencePaths = [
      `/results-summary`,
      `/trials?limit=5`,
      `/best`,
      `/raw-trials`,
      `/generations`,
      `/held-out-validation`,
      `/walk-forward`,
    ];
    for (const suffix of foreignEvidencePaths) {
      const response = await otherContext.request.get(
        `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}${suffix}`,
      );
      expect(response.status(), `foreign read unexpectedly exposed ${suffix}`).toBe(404);
    }
    for (const body of [
      { action: "setPolicy", policy: "keep_7_days" },
      { action: "cleanup", dryRun: false },
    ]) {
      const response = await otherContext.request.post(
        `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/raw-trials`,
        { data: body },
      );
      expect(response.status(), `foreign raw-trial write unexpectedly accepted ${body.action}`).toBe(404);
    }
    const ownerRawTrialPreviewAfterDeniedWrites = await ownerContext.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/raw-trials`,
    );
    expect(ownerRawTrialPreviewAfterDeniedWrites.ok()).toBe(true);
    const ownerRawTrialPreviewAfterDeniedWritesBody = await ownerRawTrialPreviewAfterDeniedWrites.json() as {
      data?: { policy?: unknown };
    };
    expect(ownerRawTrialPreviewAfterDeniedWritesBody.data?.policy)
      .toEqual(ownerRawTrialPreviewBody.data?.policy);

    const foreignStart = await otherContext.request.post(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/start`,
    );
    expect(foreignStart.status()).toBe(404);
    for (const action of ["pause", "resume", "cancel", "archive", "restore"]) {
      const response = await otherContext.request.post(
        `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/${action}`,
      );
      expect(response.status(), `foreign ${action} unexpectedly accepted`).toBe(404);
    }
    const foreignDelete = await otherContext.request.delete(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
    );
    expect(foreignDelete.status()).toBe(404);
    const foreignReviewWrite = await otherContext.request.post(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/candidate-review`,
      { data: { disposition: "rejected" } },
    );
    expect(foreignReviewWrite.status()).toBe(404);

    const foreignRecoveryInspection = await otherContext.request.get(
      `${origin}/api/rextora/strategy-search/recover`,
    );
    expect(foreignRecoveryInspection.status()).toBe(403);
    const foreignRecoveryAttempt = await otherContext.request.post(
      `${origin}/api/rextora/strategy-search/recover`,
    );
    expect(foreignRecoveryAttempt.status()).toBe(403);

    const foreignBacktest = await otherContext.request.post(`${origin}/api/rextora/backtest/run`, {
      data: { strategyId, symbols: ["BTCUSDT"], timeframe: "15m", save: true },
      headers: { Origin: origin },
    });
    expect(foreignBacktest.status()).toBe(404);

    const ownerSearchAfterDeniedRequests = await ownerContext.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
    );
    const afterBody = await ownerSearchAfterDeniedRequests.json() as {
      data?: { status?: string; ownerUserId?: string };
    };
    expect(afterBody.data?.status).toBe("queued");
    expect(afterBody.data?.ownerUserId).toBe(searchBody.data?.ownerUserId);

    const clientSessionId = `agent_shared_${suffix}`;
    const privateMarker = `private-owner-research-${suffix}`;
    const [ownerIdentityResponse, otherIdentityResponse] = await Promise.all([
      ownerContext.request.get(`${origin}/api/rextora/auth/me`),
      otherContext.request.get(`${origin}/api/rextora/auth/me`),
    ]);
    expect(ownerIdentityResponse.ok()).toBe(true);
    expect(otherIdentityResponse.ok()).toBe(true);
    const [ownerIdentity, otherIdentity] = await Promise.all([
      ownerIdentityResponse.json() as Promise<{ data?: { user?: { userId?: string } } }>,
      otherIdentityResponse.json() as Promise<{ data?: { user?: { userId?: string } } }>,
    ]);
    const ownerUserId = ownerIdentity.data?.user?.userId;
    const otherUserId = otherIdentity.data?.user?.userId;
    expect(ownerUserId).toBeTruthy();
    expect(otherUserId).toBeTruthy();

    const ownerTaskSessionId = resolveOwnedAgentSessionId(clientSessionId, ownerUserId!);
    const otherTaskSessionId = resolveOwnedAgentSessionId(clientSessionId, otherUserId!);
    const ownerTaskPlan = createPlanV2({
      sessionId: ownerTaskSessionId,
      goal: `owner-only-task-${suffix}`,
      steps: [{
        stepId: "owner_search",
        toolId: "search.create",
        arguments: { marker: `owner-task-${suffix}` },
        dependsOn: [],
        requiresApproval: true,
      }],
    });
    const otherTaskPlan = approvePlanV2(createPlanV2({
      sessionId: otherTaskSessionId,
      goal: `other-only-task-${suffix}`,
      steps: [{
        stepId: "other_search",
        toolId: "search.create",
        arguments: { marker: `other-task-${suffix}` },
        dependsOn: [],
        requiresApproval: true,
      }],
    }));
    createTaskFromPlan(ownerTaskPlan, `owner-task:${suffix}`);
    createTaskFromPlan(otherTaskPlan, `other-task:${suffix}`);

    const ownerSession = await ownerContext.request.patch(`${origin}/api/rextora/agent/session`, {
      data: {
        sessionId: clientSessionId,
        updatedAt: new Date().toISOString(),
        conversationTurns: [{
          id: `turn-${suffix}`,
          query: privateMarker,
          response: null,
          error: null,
          timestamp: new Date().toISOString(),
        }],
      },
      headers: { Origin: origin },
    });
    expect(ownerSession.ok(), await ownerSession.text()).toBe(true);

    const ownerPage = await ownerContext.newPage();
    await ownerPage.addInitScript((sessionId) => {
      localStorage.setItem("rextora.agent.v2.sessionId", sessionId);
    }, clientSessionId);
    await ownerPage.goto(`${origin}/ai-desk`);
    await ownerPage.getByTestId("global-agent-fab").click();
    const ownerWorkspace = ownerPage.getByTestId("global-agent-drawer")
      .getByTestId("dashboard-agent-workspace");
    await expect(ownerWorkspace).toHaveAttribute("data-agent-session-hydrated", "true");
    await expect(ownerWorkspace).toContainText(privateMarker);
    const ownerPersistedSession = await ownerContext.request.get(
      `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`,
    );
    expect(ownerPersistedSession.ok()).toBe(true);
    const ownerPersistedBody = await ownerPersistedSession.json() as {
      session?: { taskQueueSummary?: { summaryKo?: string } };
    };
    expect(ownerPersistedBody.session?.taskQueueSummary?.summaryKo)
      .toBe("현재 계획이 승인을 기다리고 있습니다.");

    const otherPage = await otherContext.newPage();
    await otherPage.addInitScript((sessionId) => {
      localStorage.setItem("rextora.agent.v2.sessionId", sessionId);
    }, clientSessionId);
    await otherPage.goto(`${origin}/ai-desk`);
    await otherPage.getByTestId("global-agent-fab").click();
    const otherWorkspace = otherPage.getByTestId("global-agent-drawer")
      .getByTestId("dashboard-agent-workspace");
    await expect(otherWorkspace).toHaveAttribute("data-agent-session-hydrated", "true");
    await expect(otherWorkspace).not.toContainText(privateMarker);
    const otherPersistedSession = await otherContext.request.get(
      `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`,
    );
    expect(otherPersistedSession.ok()).toBe(true);
    const otherPersistedBody = await otherPersistedSession.json() as {
      session?: { taskQueueSummary?: { summaryKo?: string } };
    };
    expect(otherPersistedBody.session?.taskQueueSummary?.summaryKo)
      .toBe("승인된 작업을 실행하고 있습니다.");
  } finally {
    await ownerContext.close();
    await otherContext.close();
  }
});

test("saved AI research reports and Results links stay owner-scoped across a shared client session id", async ({ page, browser }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const password = `e2e-report-owner-${suffix}`;
  const ownerUsername = `e2e_report_owner_${suffix}`;
  const otherUsername = `e2e_report_other_${suffix}`;
  const objective = `[격리 테스트 fixture] 비공개 보고서 소유권 ${suffix}`;
  const sessionId = `agent_shared_report_${suffix}`;

  const adminLogin = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(adminLogin.ok(), await adminLogin.text()).toBe(true);
  for (const username of [ownerUsername, otherUsername]) {
    const created = await page.request.post(`${origin}/api/rextora/admin/users`, {
      data: { username, displayName: "격리 보고서 사용자", role: "operator", password },
      headers: { Origin: origin },
    });
    expect(created.ok(), await created.text()).toBe(true);
  }

  const owner = await browser.newContext();
  const other = await browser.newContext();
  try {
    const ownerLogin = await owner.request.post(`${origin}/api/rextora/auth/login`, {
      data: { username: ownerUsername, password },
      headers: { Origin: origin },
    });
    const otherLogin = await other.request.post(`${origin}/api/rextora/auth/login`, {
      data: { username: otherUsername, password },
      headers: { Origin: origin },
    });
    expect(ownerLogin.ok(), await ownerLogin.text()).toBe(true);
    expect(otherLogin.ok(), await otherLogin.text()).toBe(true);

    const { draft } = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: objective,
    });
    const createBody = draft.createBody as {
      maxIterations: number;
      operatorPlan: { candidateBudget: number; maxExperiments: number; stageBatchSize: number; maxRuntimeMs: number };
    };
    createBody.maxIterations = 1;
    (createBody as typeof createBody & { researchObjectiveKo?: string }).researchObjectiveKo = objective;
    createBody.operatorPlan.candidateBudget = 1;
    createBody.operatorPlan.maxExperiments = 1;
    createBody.operatorPlan.stageBatchSize = 1;
    createBody.operatorPlan.maxRuntimeMs = 60_000;
    const create = await owner.request.post(`${origin}/api/rextora/strategy-search`, {
      data: createBody,
      headers: {
        Origin: origin,
        "Idempotency-Key": `e2e-report-isolation-${randomUUID()}`,
      },
    });
    expect(create.status(), await create.text()).toBe(201);
    const createBodyJson = await create.json() as { data?: { id?: string; ownerUserId?: string } };
    const jobId = createBodyJson.data?.id;
    expect(jobId).toBeTruthy();
    expect(createBodyJson.data?.ownerUserId).toBeTruthy();

    // Complete only the isolated, zero-trial fixture to exercise projection
    // access. This is not executed research and must not imply a recommendation.
    const searchRoot = `${dataRoot}/strategy-search`;
    markSearchJobRunning(jobId!, { rootDir: searchRoot });
    markSearchJobCompleted(jobId!, { rootDir: searchRoot });
    const reportResponse = await owner.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/research-report`,
    );
    expect(reportResponse.ok(), await reportResponse.text()).toBe(true);
    const reportEnvelope = await reportResponse.json() as {
      data?: { response?: { scope?: { jobId?: string }; researchReport?: { objectiveKo?: string | null; experiments?: { persistedTrialCount?: number } } } };
    };
    const reportResponseBody = reportEnvelope.data?.response;
    expect(reportResponseBody?.scope?.jobId).toBe(jobId);
    expect(reportResponseBody?.researchReport?.objectiveKo).toBe(objective);
    expect(reportResponseBody?.researchReport?.experiments?.persistedTrialCount).toBe(0);

    const ownerResults = await owner.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/results-summary`,
    );
    expect(ownerResults.ok(), await ownerResults.text()).toBe(true);
    for (const suffixPath of ["research-report", "results-summary"]) {
      const foreignRead = await other.request.get(
        `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/${suffixPath}`,
      );
      expect(foreignRead.status(), `foreign report/results read unexpectedly exposed ${suffixPath}`).toBe(404);
      expect(await foreignRead.text()).not.toContain(objective);
    }

    const turn = {
      id: `saved-report-${suffix}`,
      query: "이 저장 보고서를 확인해줘",
      response: reportResponseBody,
      error: null,
      timestamp: new Date().toISOString(),
    };
    const ownerPatch = await owner.request.patch(`${origin}/api/rextora/agent/session`, {
      data: {
        sessionId,
        updatedAt: new Date(Date.now() + 60_000).toISOString(),
        conversationTurns: [turn],
      },
      headers: { Origin: origin },
    });
    expect(ownerPatch.ok(), await ownerPatch.text()).toBe(true);

    const [ownerSessionResponse, otherSessionResponse] = await Promise.all([
      owner.request.get(`${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId)}`),
      other.request.get(`${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId)}`),
    ]);
    expect(ownerSessionResponse.ok()).toBe(true);
    expect(otherSessionResponse.ok()).toBe(true);
    const ownerSession = await ownerSessionResponse.json() as { session?: { conversationTurns?: Array<{ response?: { scope?: { jobId?: string }; researchReport?: { objectiveKo?: string | null } | null } | null }> } };
    const otherSession = await otherSessionResponse.json() as { session?: { conversationTurns?: Array<{ response?: { scope?: { jobId?: string }; researchReport?: unknown } | null }> } };
    expect(ownerSession.session?.conversationTurns?.some((item) =>
      item.response?.scope?.jobId === jobId && item.response.researchReport?.objectiveKo === objective,
    )).toBe(true);
    expect(otherSession.session?.conversationTurns?.some((item) =>
      item.response?.scope?.jobId === jobId || Boolean(item.response?.researchReport),
    )).toBe(false);

    const ownerPage = await owner.newPage();
    await ownerPage.addInitScript((id) => localStorage.setItem("rextora.agent.v2.sessionId", id), sessionId);
    await ownerPage.setViewportSize({ width: 390, height: 844 });
    await ownerPage.goto(`${origin}/ai-desk`);
    await ownerPage.getByTestId("global-agent-fab").click();
    const ownerWorkspace = ownerPage.getByTestId("global-agent-drawer").getByTestId("dashboard-agent-workspace");
    await expect(ownerWorkspace).toHaveAttribute("data-agent-session-hydrated", "true");
    const ownerReportCard = ownerWorkspace.getByTestId("agent-research-report-summary");
    await expect(ownerReportCard).toContainText(objective);
    await expect(ownerReportCard.getByTestId("agent-research-report-open-results"))
      .toHaveAttribute("href", `/results?jobId=${jobId}`);

    const otherPage = await other.newPage();
    await otherPage.addInitScript((id) => localStorage.setItem("rextora.agent.v2.sessionId", id), sessionId);
    await otherPage.setViewportSize({ width: 390, height: 844 });
    await otherPage.goto(`${origin}/ai-desk`);
    await otherPage.getByTestId("global-agent-fab").click();
    const otherWorkspace = otherPage.getByTestId("global-agent-drawer").getByTestId("dashboard-agent-workspace");
    await expect(otherWorkspace).toHaveAttribute("data-agent-session-hydrated", "true");
    await expect(otherWorkspace).not.toContainText(objective);
    await expect(otherWorkspace.getByTestId("agent-research-report-summary")).toHaveCount(0);
  } finally {
    await owner.close();
    await other.close();
  }
});
