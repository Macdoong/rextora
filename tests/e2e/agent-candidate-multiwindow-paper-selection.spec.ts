import { expect, test } from "@playwright/test";
import path from "node:path";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { buildNewSearchPlan } from "../../src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { getUserByUsername } from "../../src/lib/rextora/auth/userStore";
import { ensureAgentSession } from "../../src/lib/rextora/agent/v2/session/sessionStore";
import { resolveOwnedAgentSessionId, saveSessionRecord } from "../../src/lib/rextora/agent/v2/session/sessionPersistence";
import { createStrategySearchJobApi } from "../../src/lib/rextora/strategySearch/jobApiService";
import { markSearchJobCompleted, markSearchJobRunning } from "../../src/lib/rextora/strategySearch/jobStore";
import { loginAsE2eCeo } from "./e2eAuth";

const reportFixture = {
  searchName: "격리 다중 기간 후보 검증",
  objectiveKo: "실제 성과를 주장하지 않는 브라우저 계약 fixture",
  scope: {
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    analysisStartUtc: "2025-01-01T00:00:00.000Z",
    analysisEndUtc: "2025-02-01T00:00:00.000Z",
  },
  outcomeKo: "테스트용 저장 보고서입니다. 실제 연구 결과가 아닙니다.",
  settingProvenance: {
    status: "unavailable",
    explicitRequirements: [],
    knownDefaults: [],
    unresolvedRequirements: [],
    otherSettingsSource: "not_recorded",
  },
  experiments: {
    persistedTrialCount: 1,
    evaluatedCount: 1,
    gatePassedCount: 1,
    rejectedTrialCount: 0,
    unclassifiedFailureCount: 0,
    rejectionReasons: [],
  },
  recommendationPolicyVersion: "fixture-policy",
  recommendationPolicyKo: "이 fixture는 추천이나 검증 결과가 아닙니다.",
  recommendationDecision: { kind: "none", candidateRank: null },
  candidates: [{
    rank: 2,
    reviewToken: "fixture-review-token",
    name: "격리 후보",
    symbols: ["BTCUSDT"],
    symbol: "BTCUSDT",
    timeframe: "15m",
    statusKo: "사용자 검토 대상",
    reviewEligibilityKo: "브라우저 계약만 확인합니다.",
    recommendationSelectionKo: "실제 추천이 아닙니다.",
    reviewBlockersKo: [],
    paperPreparationAvailable: false,
    paperPreparationStatusKo: "Paper 준비 보류",
    paperPreparationReasonKo: "Paper 준비 승인은 실행하지 않습니다.",
    searchChecks: { costStress: "passed", parameterJitter: "passed" },
    metrics: {
      totalReturn: null,
      mdd: null,
      tradeCount: null,
      winRate: null,
      profitFactor: null,
      totalCost: null,
    },
  }],
  linkedBacktests: ["bt_multiwindow_a", "bt_multiwindow_b"].map((backtestRunId, index) => ({
    candidateRank: 2,
    backtestRunId,
    paperPreparationSelectable: true,
    paperPreparationSelectionRequired: true,
    requestedFromUtc: index === 0 ? "2025-01-01T00:00:00.000Z" : "2025-01-15T00:00:00.000Z",
    requestedToUtc: index === 0 ? "2025-01-14T23:45:00.000Z" : "2025-02-01T00:00:00.000Z",
    candidateName: "격리 후보",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    actualFirstCandleTime: "2025-01-01T00:00:00.000Z",
    actualLastCandleTime: "2025-01-31T23:45:00.000Z",
    createdAt: "2026-10-01T00:00:00.000Z",
    statusKo: "완료",
    dataSourceLabel: "Binance 과거 데이터",
    totalReturn: null,
    mdd: null,
    tradeCount: null,
    profitFactor: null,
    totalCostUsdt: null,
    feeRate: null,
    slippageRate: null,
  })),
  validation: {
    statusKo: "증거 확인 불가",
    checks: [],
    missingEvidenceKo: [],
    marketRegimeEvidence: { protocolVersion: "fixture", sampleRuleKo: "fixture", candidates: [] },
    riskConcentrationEvidence: { protocolVersion: "fixture", ruleKo: "fixture", candidates: [] },
  },
  heldOutValidation: {
    statusKo: "미실행",
    candidate: null,
    sampleSufficient: null,
    riskCriteriaPassed: null,
    minimumTradesPerSymbol: null,
    evaluatedWindows: [],
    capturedWindowCount: 0,
  },
  costAssumptions: null,
  limitationsKo: [],
} as const;

function responseWithReport() {
  const fetchedAt = "2026-10-22T00:00:00.000Z";
  return {
    intentType: "research_analysis",
    conclusionKo: "격리된 테스트 보고서를 표시합니다.",
    explanationKo: "이 화면은 실제 연구를 주장하지 않습니다.",
    facts: [
      { labelKo: "실험 퍼널", value: "테스트 fixture · 실제 실험 결과 아님", source: "strategy_search_jobs", fetchedAt },
      { labelKo: "검증 수준", value: "테스트 fixture · 검증 아님", source: "strategy_search_jobs", fetchedAt },
      { labelKo: "추천 상태", value: "추천 없음", source: "strategy_search_jobs", fetchedAt },
    ],
    interpretationKo: "격리된 테스트 fixture",
    interpretationSource: "local",
    actions: [],
    researchReport: reportFixture,
    safetyBlocked: false,
    respondedAt: "2026-10-22T00:00:00.000Z",
  };
}

test("AI Desk sends the explicitly selected exact-window Backtest for Paper plan review only", async ({ page }) => {
  test.setTimeout(60_000);
  await loginAsE2eCeo(page);

  const agentQueries: string[] = [];
  const selectedRunIds: Array<string | undefined> = [];
  let paperApiRequests = 0;
  page.on("request", (request) => {
    if (/\/api\/rextora\/paper\/session(?:\/|\?|$)/.test(request.url())) {
      paperApiRequests += 1;
    }
  });
  await page.route("**/api/rextora/agent", async (route) => {
    const payload = route.request().postDataJSON() as { query?: string; selectedBacktestRunId?: string };
    const query = payload.query ?? "";
    agentQueries.push(query);
    selectedRunIds.push(payload.selectedBacktestRunId);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(agentQueries.length === 1 ? responseWithReport() : {
        ...responseWithReport(),
        intentType: "prepare_paper_plan",
        conclusionKo: "선택한 실행을 기준으로 승인 초안을 검토합니다.",
        researchReport: undefined,
        plan: {
          kind: "paper_plan",
          titleKo: "모의매매 계획",
          summaryKo: "승인 전 초안",
          fields: [],
          estimatedScopeKo: "승인 후 준비 가능",
          executionStarted: false,
          requiresApproval: true,
          validationOk: true,
          validationIssues: [],
          proposedAction: { actionType: "open_paper_approval", parameters: {} },
          reviewRoute: "/paper-trading",
          openRoute: "/paper-trading",
          typedCommand: {
            commandType: "prepare_paper_session",
            parameters: { backtestRunId: "bt_multiwindow_b" },
          },
        },
        proposedAction: null,
      }),
    });
  });

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  await expect(workspace).toBeVisible();
  const input = workspace.getByTestId("agent-input-textarea");
  await input.fill("저장된 격리 보고서를 보여줘");
  await workspace.getByTestId("agent-input-send").click();
  await expect(page.getByTestId("agent-research-report-details")).toBeVisible();
  await page.getByTestId("agent-research-report-details").locator("summary").click();

  const backtests = page.getByTestId("agent-research-report-backtests");
  await expect(backtests).toBeVisible();
  await expect(backtests.getByText("요청 구간 2025-01-01 ~ 2025-01-14")).toBeVisible();
  await expect(backtests.getByText("요청 구간 2025-01-15 ~ 2025-02-01")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("bt_multiwindow_a");
  await expect(page.locator("body")).not.toContainText("bt_multiwindow_b");

  const selectedRunButton = page.getByTestId("agent-candidate-paper-run-followup-2-1");
  await expect(selectedRunButton).toBeVisible();
  await selectedRunButton.click();
  await expect.poll(() => agentQueries.length).toBe(2);
  expect(agentQueries[1]).toBe("후보 2 모의매매 계획 준비해줘");
  expect(selectedRunIds[1]).toBe("bt_multiwindow_b");
  await expect(page.getByText("선택한 실행을 기준으로 승인 초안을 검토합니다.")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("bt_multiwindow_b");
  expect(paperApiRequests).toBe(0);
});

test("history report opens its linked conversation and preserves the owner-authorized Search identity", async ({ page }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  await loginAsE2eCeo(page);

  const actor = getUserByUsername("temp_ceo");
  expect(actor?.userId).toBeTruthy();
  const { draft } = buildNewSearchPlan({
    symbol: "BTCUSDT",
    timeframe: "15m",
    researchObjectiveKo: "AI Desk 대화 연결 검증용 빈 격리 탐색",
  });
  const createBody = draft.createBody as {
    operatorPlan: { searchName: string; candidateBudget: number; maxExperiments: number; stageBatchSize: number };
  };
  createBody.operatorPlan.searchName = `AI Desk 연결 검증 ${Date.now()}`;
  createBody.operatorPlan.candidateBudget = 1;
  createBody.operatorPlan.maxExperiments = 1;
  createBody.operatorPlan.stageBatchSize = 1;
  const job = createStrategySearchJobApi(draft.createBody, {
    rootDir: path.join(dataRoot, "strategy-search"),
    ownerUserId: actor!.userId,
    researchObjectiveKo: "AI Desk 대화 연결 검증용 빈 격리 탐색",
  });
  markSearchJobRunning(job.id, { rootDir: path.join(dataRoot, "strategy-search") });
  markSearchJobCompleted(job.id, { rootDir: path.join(dataRoot, "strategy-search") });
  const jobId = job.id;
  const linkedConversationTitle = "저장된 격리 탐색 요약";
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const linkedSessionId = resolveOwnedAgentSessionId(`agent_history_link_${suffix}`, actor!.userId);
  const linkedSession = ensureAgentSession(linkedSessionId);
  const createdAt = new Date().toISOString();
  saveSessionRecord({
    ...linkedSession,
    createdAt,
    updatedAt: createdAt,
    entityMemory: { ...emptyEntityMemory(), jobId, symbol: "BTCUSDT", timeframe: "15m" },
    conversationTurns: [{
      id: `turn-history-link-${suffix}`,
      query: linkedConversationTitle,
      response: {
        intentType: "research_analysis",
        conclusionKo: "저장된 탐색 결과를 불러옵니다.",
        explanationKo: "저장된 탐색 작업에서 근거를 확인합니다.",
        facts: [],
        researchReport: null,
        scope: { route: "/strategy-search", jobId },
      } as never,
      error: null,
      timestamp: createdAt,
    }],
  });
  const agentRequests: Array<{
    query?: string;
    sessionId?: string;
    selectedBacktestRunId?: string;
    entityMemory?: { jobId?: string | null; strategyId?: string | null; runId?: string | null };
  }> = [];
  let paperApiRequests = 0;

  await page.route("**/api/rextora/agent", async (route) => {
    const payload = route.request().postDataJSON() as (typeof agentRequests)[number];
    agentRequests.push(payload);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        intentType: "general_chat",
        conclusionKo: "선택한 저장 대화에 후속 요청을 연결했습니다.",
        explanationKo: "저장된 작업 식별자를 유지했습니다.",
        actions: [],
        safetyBlocked: false,
        respondedAt: new Date().toISOString(),
      }),
    });
  });
  page.on("request", (request) => {
    if (/\/api\/rextora\/paper\/session(?:\/|\?|$)/.test(request.url())) paperApiRequests += 1;
  });
  const seededSessionRead = await page.request.get(
    `/api/rextora/agent/session?sessionId=${encodeURIComponent(linkedSessionId)}`,
  );
  expect(seededSessionRead.ok(), await seededSessionRead.text()).toBe(true);

  await page.addInitScript((sessionId) => {
    localStorage.setItem("rextora.agent.v2.sessionId", sessionId);
  }, `agent_history_blank_${suffix}`);
  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  await expect(workspace).toBeVisible();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId")))
    .not.toBe(linkedSessionId);
  await workspace.getByTestId("agent-conversation-history").click();
  const historyJob = workspace.locator(
    `[data-testid="agent-research-history-item"][data-job-id="${jobId}"]`,
  );
  await expect(historyJob).toBeVisible();
  await historyJob.click();

  const historyReport = workspace.getByTestId("agent-research-job-report");
  await expect(historyReport.getByTestId("agent-research-report-summary")).toBeVisible();
  await expect(workspace.getByTestId("agent-research-history-open-conversation")).toContainText(
    linkedConversationTitle,
  );
  await workspace.getByTestId("agent-research-history-open-conversation").click();

  await expect.poll(() => page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId")))
    .toBe(linkedSessionId);
  await expect(workspace).toContainText(linkedConversationTitle);
  await expect(workspace.getByTestId("agent-research-report-summary")).toBeVisible();
  const input = workspace.getByTestId("agent-input-textarea");
  await input.fill("이 탐색의 요약을 다시 보여줘");
  await workspace.getByTestId("agent-input-send").click();

  await expect.poll(() => agentRequests.length).toBe(1);
  expect(agentRequests[0]).toMatchObject({
    query: "이 탐색의 요약을 다시 보여줘",
    sessionId: linkedSessionId,
    entityMemory: { jobId },
  });
  expect(paperApiRequests).toBe(0);
});
