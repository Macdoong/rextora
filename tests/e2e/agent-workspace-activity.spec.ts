import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { buildNewSearchPlan } from "../../src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { buildWorkspaceSnapshot } from "../../src/lib/rextora/agent/v2/session/workspaceMerge";
import { appendPersistedSearchActivityEvents } from "../../src/lib/rextora/strategySearch/activityTelemetryStore";
import { readTaskLedger, writeTaskLedger } from "../../src/lib/rextora/agent/v2/tasks/taskStore";
import { resolveOwnedAgentSessionId } from "../../src/lib/rextora/agent/v2/session/sessionPersistence";
import { createStrategy } from "../../src/lib/rextora/strategy/strategyStore";
import {
  activatePaperSession,
  applySafePaperSessionCloseAccounting,
  preparePaperSession,
  stopPaperSession,
} from "../../src/lib/rextora/paper/paperSessionStore";
import { saveBacktestResult } from "../../src/lib/rextora/backtest/backtestStore";
import type { BacktestConfig, BacktestReport } from "../../src/lib/rextora/backtest/backtestTypes";
import {
  createStrategySearchJobApi,
  markSearchJobCompleted,
  markSearchJobRunning,
} from "../../src/lib/rextora/strategySearch";
import type { ResearchWorkspaceSummary } from "../../src/lib/rextora/agent/researchWorkspace";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

const paperFixturesToStop: Array<{ id: string; rootDir: string }> = [];

test.afterEach(() => {
  for (const fixture of paperFixturesToStop.splice(0)) {
    stopPaperSession(fixture.id, { rootDir: fixture.rootDir });
  }
});

test("AI workspace displays persisted owner-visible search events", async ({ page }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  const paperOrdersBefore = snapshotPaperOrderLedger(dataRoot);
  process.env.REXTORA_AGENT_TASKS_DIR = path.join(dataRoot, "agent-tasks");
  process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
  process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(dataRoot, "paper-sessions");
  process.env.REXTORA_BACKTESTS_DIR = path.join(dataRoot, "backtests");
  const searchRoot = path.join(dataRoot, "strategy-search");
  fs.mkdirSync(searchRoot, { recursive: true });

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const { draft } = buildNewSearchPlan({ symbol: "BTCUSDT", timeframe: "15m" });
  const job = createStrategySearchJobApi(draft.createBody, {
    rootDir: searchRoot,
    ownerUserId,
  });
  markSearchJobRunning(job.id, { rootDir: searchRoot });
  appendPersistedSearchActivityEvents(job.id, [
    {
      type: "family_started",
      at: new Date().toISOString(),
      familyLabel: "추세 조합",
    },
    {
      type: "candidate_evaluation_incomplete",
      at: new Date().toISOString(),
      evaluatedCount: 1,
    },
  ], { rootDir: searchRoot });
  markSearchJobCompleted(job.id, { rootDir: searchRoot });

  const now = new Date(Date.now() + 60_000).toISOString();
  const workspace = {
    searchJobId: job.id,
    stage: "research" as never,
    stageLabelKo: "탐색",
    currentResearchKo: "탐색",
    jobsKo: "전체 1 · 완료 1 · 실행 중 0",
    topStrategyKo: "검증된 주목 전략 없음",
    riskKo: "검증된 리스크 요약 없음",
    openApprovalsKo: "없음",
    blockedActionsKo: "실전 주문 · SAFE 수정 · 자동 실행",
    nextMilestoneKo: "결과 검토",
    evidenceAvailable: true,
    evidenceNoteKo: "저장된 탐색 기록 기준",
    fetchedAt: new Date().toISOString(),
    plan: {} as never,
  } satisfies ResearchWorkspaceSummary;
  const sessionId = `agent_activity_${Math.random().toString(36).slice(2, 12)}`;
  const ownedSessionId = resolveOwnedAgentSessionId(sessionId, ownerUserId);
  const reportResponse = {
    intentType: "research_analysis",
    conclusionKo: "격리된 E2E 보고서 저장 상태를 확인합니다.",
    explanationKo: "아래 내용은 자동화 테스트 전용 fixture이며 실제 연구 결과가 아닙니다.",
    interpretationKo: "",
    interpretationSource: "local",
    facts: [
      { labelKo: "실험 퍼널", value: "E2E fixture · 저장된 검증 데이터 아님", source: "strategy_search_jobs", fetchedAt: now },
      { labelKo: "검증 수준", value: "테스트 전용 · 실제 성과 아님", source: "strategy_search_jobs", fetchedAt: now },
      { labelKo: "추천 상태", value: "E2E 테스트 전용 · 실제 연구 결과가 아닙니다", source: "strategy_search_jobs", fetchedAt: now },
      { labelKo: "탐색 후보 · E2E fixture 후보", value: "실제 전략 후보가 아닌 저장 복구 UI 검증용", source: "strategy_search_jobs", fetchedAt: now },
      { labelKo: "탐색 후보 #2 · [E2E 전용] 미확인 후보", value: "테스트 전용 · 실제 연구 결과가 아닙니다", source: "strategy_search_jobs", fetchedAt: now },
    ],
    actions: [],
    safetyBlocked: false,
    respondedAt: now,
    scope: { route: "/dashboard", jobId: job.id, symbol: "BTCUSDT", timeframe: "15m" },
  };
  const browserOnlyComparisonFixture = {
    searchName: "[E2E 전용] 후보 비교 화면 검증",
    objectiveKo: "테스트 픽스처입니다. 실제 연구 결과나 성과가 아닙니다.",
    settingProvenance: {
      status: "unavailable",
      explicitRequirements: [],
      knownDefaults: [],
      unresolvedRequirements: [],
      otherSettingsSource: "unknown",
    },
    scope: {
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      analysisStartUtc: "2026-01-01T00:00:00.000Z",
      analysisEndUtc: "2026-01-08T00:00:00.000Z",
    },
    outcomeKo: "E2E 테스트 전용 · 실제 탐색 결과가 아닙니다.",
    experiments: {
      persistedTrialCount: 2,
      evaluatedCount: 2,
      gatePassedCount: 0,
      rejectedTrialCount: 2,
      unclassifiedFailureCount: 0,
      rejectionReasons: [],
    },
    searchGateCriteria: null,
    candidates: [
      {
        rank: 1,
        name: "[E2E 전용] 후보 A",
        symbol: "BTCUSDT",
        timeframe: "15m",
        statusKo: "탐색 내부 게이트 통과 · 독립 검증 전",
        reviewEligibilityKo: "사용자 검토 기준 미충족 · 거래 권한 아님",
        recommendationSelectionKo: "사용자 검토 목록에 포함되지 않음",
        paperPreparationAvailable: false,
        paperPreparationStatusKo: "Paper 준비 보류",
        paperPreparationReasonKo: "사용자 검토 목록에 포함되지 않아 Paper 준비를 보류합니다.",
        metrics: { totalReturn: 0.1234, mdd: -0.08, tradeCount: 24, winRate: 0.55, profitFactor: 1.1, totalCost: 1 },
      },
      {
        rank: 2,
        name: "[E2E 전용] 후보 B",
        symbol: "BTCUSDT",
        timeframe: "15m",
        statusKo: "탐색 내부 게이트 미통과 · 거래 권한 아님",
        reviewEligibilityKo: "사용자 검토 기준 미충족",
        recommendationSelectionKo: "추천 및 검토 목록에 포함되지 않음",
        paperPreparationAvailable: false,
        paperPreparationStatusKo: "Paper 준비 보류",
        paperPreparationReasonKo: "후보에 연결된 완료 백테스트를 확인해야 Paper 준비 계획을 만들 수 있습니다.",
        metrics: { totalReturn: null, mdd: null, tradeCount: null, winRate: null, profitFactor: null, totalCost: null },
      },
    ],
    linkedBacktests: [],
    validation: {
      statusKo: "테스트 전용 · 검증 근거 아님",
      checks: [],
      missingEvidenceKo: ["테스트 픽스처이며 저장된 검증 증거가 아닙니다."],
      marketRegimeEvidence: { protocolVersion: "test-fixture", sampleRuleKo: "테스트 전용", candidates: [] },
      riskConcentrationEvidence: { protocolVersion: "test-fixture", ruleKo: "테스트 전용", candidates: [] },
    },
    heldOutValidation: {
      statusKo: "테스트 전용",
      candidate: { name: "[E2E 전용] 독립 구간 후보", symbol: "BTCUSDT", timeframe: "15m" },
      sampleSufficient: false,
      riskCriteriaPassed: false,
      minimumTradesPerSymbol: 30,
      evaluatedWindows: [{
        windowId: "holdout-test",
        windowLabel: "E2E 독립 구간",
        symbol: "BTCUSDT",
        timeframe: "15m",
        tradeCount: 9,
        processedCandleCount: 100,
        totalReturn: 0.04,
        mdd: -0.08,
        winRate: 0.55,
        profitFactor: 1.2,
      }],
      capturedWindowCount: 1,
    },
    walkForward: {
      statusKo: "테스트 전용 · 검증 근거 아님",
      foldCount: 2,
      candidateParameterConsistencyKo: "모든 구간의 후보 파라미터 구성을 비교할 증거가 부족합니다.",
      folds: [
        {
          foldNumber: 1,
          statusKo: "테스트 전용",
          sampleSufficient: true,
          riskCriteriaPassed: true,
          holdoutEvidenceCaptured: true,
          candidate: { name: "[E2E 전용] 첫 구간 선택 후보", symbols: ["BTCUSDT"], timeframe: "15m" },
          trainingFromUtc: "2026-01-01T00:00:00.000Z",
          trainingToUtc: "2026-01-04T00:00:00.000Z",
          testFromUtc: "2026-01-05T00:00:00.000Z",
          testToUtc: "2026-01-08T00:00:00.000Z",
        },
        {
          foldNumber: 2,
          statusKo: "테스트 전용",
          sampleSufficient: null,
          riskCriteriaPassed: null,
          holdoutEvidenceCaptured: false,
          candidate: null,
          trainingFromUtc: "2026-01-01T00:00:00.000Z",
          trainingToUtc: "2026-01-08T00:00:00.000Z",
          testFromUtc: "2026-01-09T00:00:00.000Z",
          testToUtc: "2026-01-12T00:00:00.000Z",
        },
      ],
    },
    walkForwardReservation: {
      statusKo: "테스트 전용",
      foldCount: 2,
      totalScheduledCandles: 1_000,
      acceptance: { minimumTradesPerSymbolPerFold: 10, maximumDrawdown: -0.1 },
      maxTotalExperiments: 20,
      maxRuntimeMsPerFold: 300_000,
      recommendationEligible: false,
    },
    costAssumptions: null,
    providerModelUsage: null,
    recommendationPolicyKo: "research-review-pareto-v1 정책은 사용자 검토 전용이며 이 테스트 데이터는 실제 연구 결론이 아닙니다.",
    recommendationPolicyVersion: "research-review-pareto-v1",
    nextActionKo: "이 테스트 데이터로 실제 연구 결론을 내리지 마세요.",
  };
  const ledger = readTaskLedger(ownedSessionId);
  writeTaskLedger({
    ...ledger,
    tasks: [...ledger.tasks, {
      taskId: `task_${Math.random().toString(36).slice(2, 14)}`,
      sessionId: ownedSessionId,
      planId: `plan_${job.id}`,
      planHash: "e2e-status-read-model",
      revision: 1,
      state: "completed",
      writeTask: false,
      steps: [],
      engineRefs: { searchJobId: job.id, backtestRunId: null, paperSessionId: null },
      idempotencyKey: `e2e:${job.id}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }],
  }, ledger.revision);
  const patch = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId,
      updatedAt: now,
      conversationTurns: [{
        id: "e2e_persisted_research_report",
        query: "테스트 전용 저장 보고서 확인",
        response: reportResponse,
        error: null,
        timestamp: now,
      }],
      workspace: buildWorkspaceSnapshot({
        context: { route: "/dashboard", jobId: job.id },
        researchWorkspace: workspace,
        now,
      }),
    },
  });
  expect(patch.ok(), await patch.text()).toBe(true);
  const persistedSessionResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId)}`,
  );
  const persistedSessionBody = await persistedSessionResponse.json() as {
    session?: { conversationTurns?: Array<{ response?: {
      facts?: Array<{ labelKo: string; value: string; source: string; fetchedAt: string }>;
      scope?: { route?: string; jobId?: string | null };
    } }> };
  };
  const persistedResponse = persistedSessionBody.session?.conversationTurns?.[0]?.response;
  const persistedFacts = persistedResponse?.facts ?? [];
  expect(persistedResponse?.scope).toMatchObject({ route: "/strategy-search", jobId: job.id });
  expect(persistedFacts).toEqual(expect.arrayContaining([
    expect.objectContaining({
      labelKo: "실험 퍼널",
      value: expect.stringContaining("결과 요약 평가"),
      source: "strategy_search_jobs",
      fetchedAt: expect.any(String),
    }),
    expect.objectContaining({
      labelKo: "추천 상태",
      value: expect.stringContaining("추천 없음"),
      source: "strategy_search_jobs",
      fetchedAt: expect.any(String),
    }),
  ]));
  expect(JSON.stringify(persistedFacts)).not.toContain("E2E fixture");
  expect(JSON.stringify(persistedFacts)).not.toContain("E2E 테스트 전용");

  // Inject a visibly test-only report at the browser read boundary. The API
  // store remains canonicalized from its own Search job; this fixture exists
  // only to exercise the two-candidate responsive table in the UI.
  await page.route("**/api/rextora/agent/session?*", async (route) => {
    const requestUrl = new URL(route.request().url());
    if (
      route.request().method() !== "GET" ||
      requestUrl.pathname !== "/api/rextora/agent/session" ||
      requestUrl.searchParams.get("sessionId") !== sessionId
    ) {
      await route.continue();
      return;
    }
    const upstream = await route.fetch();
    const payload = await upstream.json() as {
      session?: {
        conversationTurns?: Array<{
          id: string;
          response?: Record<string, unknown> | null;
        }>;
      };
    };
    const fixtureTurn = payload.session?.conversationTurns?.find(
      (turn) => turn.id === "e2e_persisted_research_report",
    );
    if (fixtureTurn?.response) {
      fixtureTurn.response.researchReport = browserOnlyComparisonFixture;
    }
    await route.fulfill({ response: upstream, json: payload });
  });

  await page.addInitScript(({ id, jobId }) => {
    localStorage.setItem("rextora.agent.v2.sessionId", id);
    localStorage.setItem("rextora.strategySearch.selectedJobId", jobId);
  }, { id: sessionId, jobId: job.id });
  const paperSessionRoot = path.join(dataRoot, "paper-sessions");
  const paperSessionFilesBeforeReport = fs.existsSync(paperSessionRoot)
    ? fs.readdirSync(paperSessionRoot).filter((entry) => entry.endsWith(".json")).sort()
    : [];
  await page.goto("/dashboard");
  await page.getByTestId("global-agent-fab").click();
  let drawer = page.getByTestId("global-agent-drawer");
  await expect(drawer.getByTestId("agent-research-report-summary")).toBeVisible();
  await expect(drawer.getByTestId("agent-research-report-summary")).toContainText("추천 없음");
  await expect(drawer.getByTestId("agent-research-report-summary")).toContainText("추천 정책");
  await expect(drawer.getByTestId("agent-research-report-summary")).toContainText("research-review-pareto-v1");
  await expect(drawer.getByTestId("agent-research-report-open-results")).toHaveAttribute(
    "href",
    `/results?jobId=${job.id}`,
  );
  await drawer.getByText("상세 연구 보고서 보기").click();
  await expect(drawer.getByTestId("agent-research-recommendation-policy")).toContainText("사용자 검토 후보 정책 · research-review-pareto-v1");
  let comparison = drawer.getByTestId("agent-research-candidate-comparison");
  await expect(comparison).toContainText("[E2E 전용] 후보 A");
  await expect(comparison).toContainText("[E2E 전용] 후보 B");
  await expect(comparison).toContainText("12.34%");
  await expect(comparison).toContainText("확인 불가");
  await expect(comparison).toContainText("탐색 순위는 최종 추천이나 우승 판정을 뜻하지 않습니다");
  await expect(comparison).toContainText("Paper 준비 상태");
  await expect(comparison).toContainText("사용자 검토 목록에 포함되지 않아 모의매매 준비를 보류합니다.");
  await expect(comparison).toContainText("후보에 연결된 완료 백테스트를 확인해야 모의매매 준비 계획을 만들 수 있습니다.");
  await expect(comparison).toContainText("탐색 내부 게이트 통과 · 독립 검증 전");
  await expect(drawer.getByTestId("agent-candidate-paper-followup-1")).toHaveCount(0);
  await expect(drawer.getByTestId("agent-research-walkforward-candidate-1"))
    .toContainText("첫 구간 선택 후보");
  await expect(drawer.getByText("각 구간은 기준 호환 그룹에서 후보를 다시 선택합니다."))
    .toBeVisible();
  await expect(drawer.getByTestId("agent-research-report-body"))
    .toContainText("모든 구간의 후보 파라미터 구성을 비교할 증거가 부족합니다");
  await expect(drawer.getByTestId("agent-research-report-walkforward-reservation"))
    .toContainText("거래 10회 이상 · 최대 MDD 10.00%");
  await expect(drawer.getByTestId("agent-research-report-heldout-policy"))
    .toContainText("종목당 최소 거래 30회 · 미충족");

  await page.reload();
  await page.getByTestId("global-agent-fab").click();
  drawer = page.getByTestId("global-agent-drawer");
  await expect(drawer.getByTestId("agent-research-report-summary")).toBeVisible();
  await expect(drawer.getByTestId("agent-research-report-summary")).toContainText("추천 없음");
  await expect(drawer.getByTestId("agent-research-report-summary")).toContainText("추천 정책");
  await expect(drawer.getByTestId("agent-research-report-open-results")).toHaveAttribute(
    "href",
    `/results?jobId=${job.id}`,
  );
  await drawer.getByText("상세 연구 보고서 보기").click();
  await expect(drawer.getByTestId("agent-research-recommendation-policy")).toContainText("사용자 검토 후보 정책 · research-review-pareto-v1");
  comparison = drawer.getByTestId("agent-research-candidate-comparison");
  await expect(comparison).toContainText("[E2E 전용] 후보 A");
  await expect(comparison).toContainText("[E2E 전용] 후보 B");
  await expect(comparison).toContainText("Paper 준비 상태");
  await expect(comparison).toContainText("사용자 검토 목록에 포함되지 않아 모의매매 준비를 보류합니다.");
  await expect(comparison).toContainText("후보에 연결된 완료 백테스트를 확인해야 모의매매 준비 계획을 만들 수 있습니다.");
  await expect(drawer.getByTestId("agent-candidate-paper-followup-1")).toHaveCount(0);
  const paperSessionFilesAfterReportReload = fs.existsSync(paperSessionRoot)
    ? fs.readdirSync(paperSessionRoot).filter((entry) => entry.endsWith(".json")).sort()
    : [];
  expect(paperSessionFilesAfterReportReload).toEqual(paperSessionFilesBeforeReport);
  await expect(drawer.getByTestId("agent-research-walkforward-candidate-1"))
    .toContainText("첫 구간 선택 후보");
  await expect(drawer.getByTestId("agent-research-report-heldout-policy"))
    .toContainText("탐색 통과 기준 재검사: 미통과");
  const comparisonRegion = comparison.getByRole("region", { name: "후보별 저장 지표 비교 표" });
  await expect(comparisonRegion).toHaveAttribute("tabindex", "0");
  expect(await comparisonRegion.locator("table").getAttribute("class")).toContain("min-w-[42rem]");
  await drawer.getByTestId("agent-details-toggle").click();

  const activity = drawer.getByTestId("agent-search-activity");
  await expect(activity).toBeVisible();
  await expect(activity).toContainText("완료 · 최근 확인");
  await expect(activity).toContainText("추세 조합 전략군 분석 시작");
  await expect(activity).toContainText("후보 전략 1번째 전체 평가 미완료");
  await expect(activity).toContainText("작업 기록 갱신");
  await expect(activity).not.toContainText("%");

  const engineStatus = drawer.getByTestId("agent-engine-status");
  await expect(engineStatus).toBeVisible();
  await expect(engineStatus.getByTestId("agent-engine-status-search")).toHaveText("완료");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(comparisonRegion).toBeVisible();
  const comparisonRegionBounds = await comparisonRegion.boundingBox();
  expect(comparisonRegionBounds).not.toBeNull();
  expect(comparisonRegionBounds!.width).toBeLessThanOrEqual(390);
  const comparisonWidths = await comparisonRegion.evaluate((region) => ({
    clientWidth: region.clientWidth,
    scrollWidth: region.scrollWidth,
  }));
  expect(comparisonWidths.scrollWidth).toBeGreaterThan(comparisonWidths.clientWidth);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(engineStatus).toBeVisible();
  await engineStatus.getByTestId("agent-engine-status-search").scrollIntoViewIfNeeded();
  await expect(engineStatus.getByTestId("agent-engine-status-search")).toBeInViewport();
  const statusBounds = await engineStatus.boundingBox();
  expect(statusBounds).not.toBeNull();
  expect(statusBounds!.width).toBeLessThanOrEqual(390);

  await drawer.getByTestId("agent-new-conversation").click();
  const emptyEngineStatus = drawer.getByTestId("agent-engine-status");
  await expect(emptyEngineStatus).toContainText("현재 진행 중인 작업이 없습니다.");
  await expect(emptyEngineStatus.getByTestId("agent-engine-status-search")).toHaveCount(0);

  const paperStrategy = createStrategy({
    ownerUserId,
    name: "E2E status-only Paper fixture",
    strategyType: "safe_params",
  });
  const backtestConfig: BacktestConfig = {
    strategyId: paperStrategy.id,
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    balance: 10_000,
    feeRate: 0.0004,
    slippageRate: 0.0002,
    fundingRate: 0,
    applyFunding: false,
    applySpread: false,
    spreadRate: 0,
    costStressMultipliers: [1],
    costGuardK: 3,
    dataMode: "binance",
  };
  const backtestReport = {
    strategyId: paperStrategy.id,
    strategyHash: paperStrategy.strategyHash,
    strategyName: paperStrategy.name,
    symbol: "BTCUSDT",
    timeframe: "15m",
    fromDate: "2026-01-01",
    toDate: "2026-01-31",
    totalReturn: 0.08,
    mdd: -0.04,
    tradeCount: 12,
    winRate: 0.58,
    profitFactor: 1.4,
    endingBalance: 10_800,
    processedCandleCount: 1_000,
    candleCount: 1_000,
    dataSource: "binance",
    validation: { noRealOrders: true },
  } as BacktestReport;
  const linkedBacktest = saveBacktestResult({
    config: backtestConfig,
    report: backtestReport,
    trades: [],
    strategyId: paperStrategy.id,
    strategyHash: paperStrategy.strategyHash,
    sourceType: "user_backtest_run",
    status: "completed",
    ownerUserId,
  });
  const preparedPaperSession = preparePaperSession({
    ownerUserId,
    strategyId: paperStrategy.id,
    backtestRunId: linkedBacktest.id,
    symbol: "BTCUSDT",
    timeframe: "15m",
    requireApproval: true,
  }, { rootDir: path.join(dataRoot, "paper-sessions") });
  paperFixturesToStop.push({ id: preparedPaperSession.id, rootDir: path.join(dataRoot, "paper-sessions") });
  const paperSession = activatePaperSession(preparedPaperSession.id, {
    rootDir: path.join(dataRoot, "paper-sessions"),
  });
  applySafePaperSessionCloseAccounting({
    paperSessionId: paperSession.id,
    paperStrategyId: paperStrategy.id,
    closeId: `e2e-paper-backtest-drawdown-${paperSession.id}`,
    realizedNetUsdt: -950,
    options: { rootDir: path.join(dataRoot, "paper-sessions") },
  });
  expect(paperSession.status).toBe("active");
  expect(paperSession.exchangeCalled).toBe(false);
  const paperSessionPath = path.join(
    dataRoot,
    "paper-sessions",
    `${paperSession.id}.json`,
  );
  const persistedPaperSession = JSON.parse(
    fs.readFileSync(paperSessionPath, "utf8"),
  ) as Record<string, unknown>;
  fs.writeFileSync(
    paperSessionPath,
    JSON.stringify({
      ...persistedPaperSession,
      heartbeatAt: new Date(Date.now() - 60_000).toISOString(),
    }, null, 2),
    "utf8",
  );

  const clientSessionId = await page.evaluate(() =>
    localStorage.getItem("rextora.agent.v2.sessionId"),
  );
  expect(clientSessionId).toMatch(/^agent_[a-z0-9_-]{8,80}$/i);
  const scopedSessionId = resolveOwnedAgentSessionId(clientSessionId!, ownerUserId);
  const paperLedger = readTaskLedger(scopedSessionId);
  writeTaskLedger({
    ...paperLedger,
    tasks: [...paperLedger.tasks, {
      taskId: `task_${Math.random().toString(36).slice(2, 14)}`,
      sessionId: scopedSessionId,
      planId: `plan_${paperSession.id}`,
      planHash: "e2e-paper-status-only",
      revision: 1,
      state: "awaiting_approval",
      writeTask: true,
      steps: [],
      engineRefs: { searchJobId: null, backtestRunId: null, paperSessionId: paperSession.id },
      idempotencyKey: `e2e:${paperSession.id}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }],
  }, paperLedger.revision);

  await emptyEngineStatus.getByTestId("agent-engine-status-refresh").click();
  await expect(emptyEngineStatus.getByTestId("agent-engine-status-paper")).toHaveText("모의매매 중");
  await expect(emptyEngineStatus).toContainText("실주문 호출 없음");
  await expect(emptyEngineStatus.getByTestId("agent-paper-heartbeat-warning"))
    .toContainText("모의매매 실행 확인이 지연되었습니다");
  await expect(emptyEngineStatus.getByTestId("agent-paper-heartbeat-warning"))
    .not.toContainText("중단되었습니다");
  await expect(emptyEngineStatus.getByTestId("agent-paper-monitoring-evidence")).toContainText("저장된 Paper 성과");
  await expect(emptyEngineStatus.getByTestId("agent-paper-monitoring-evidence")).toContainText("실현 손익");
  await expect(emptyEngineStatus.getByTestId("agent-paper-monitoring-evidence")).toContainText("세션 기록 갱신");
  await expect(emptyEngineStatus.getByTestId("agent-paper-realized-pnl")).toHaveText("-950 USDT");
  await expect(emptyEngineStatus.getByTestId("agent-paper-realized-drawdown")).toHaveText("9.50% · 완료 거래 기준");
  await expect(emptyEngineStatus.getByTestId("agent-paper-backtest-mdd")).toHaveText("4.00% · 2026-01-01 ~ 2026-01-31");
  const drawdownComparison = emptyEngineStatus.getByTestId("agent-paper-drawdown-comparison");
  await expect(drawdownComparison).toHaveAttribute("role", "alert");
  await expect(drawdownComparison).toContainText("+5.50%p");
  await expect(drawdownComparison).toContainText("자동 중지 한도는 아닙니다");
  const monitoringInput = drawer.getByTestId("agent-input-textarea");
  const monitoringQuery = "현재 모의매매 상태와 성과 알려줘";
  await monitoringInput.fill(monitoringQuery);
  const monitoringResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === monitoringQuery,
  );
  await drawer.getByTestId("agent-input-send").click();
  const monitoringResponse = await monitoringResponsePromise;
  const monitoringText = await monitoringResponse.text();
  expect(monitoringResponse.ok(), monitoringText).toBe(true);
  const monitoringBody = JSON.parse(monitoringText) as {
    conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
    facts?: Array<{ labelKo: string; value: string }>;
    conclusionKo?: string;
    explanationKo?: string;
  };
  expect(monitoringBody.conversationRoute?.requestedReadTools).toContain("paper.status");
  expect(monitoringBody.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
  const paperDrawdownFact = monitoringBody.facts?.find((fact) => fact.labelKo === "Paper 낙폭 비교");
  expect(paperDrawdownFact?.value).toContain("연결된 Backtest 실현 기준 4.00% 대비 +5.50%p");
  expect(paperDrawdownFact?.value).toContain("자동 중지 한도는 아님");
  expect(`${monitoringBody.conclusionKo ?? ""} ${monitoringBody.explanationKo ?? ""}`)
    .toContain("+5.50%p");
  expect(`${monitoringBody.conclusionKo ?? ""} ${monitoringBody.explanationKo ?? ""}`)
    .toContain("자동 중지 한도는 아님");
  const paperEvidenceBounds = await emptyEngineStatus.getByTestId("agent-paper-monitoring-evidence").boundingBox();
  expect(paperEvidenceBounds).not.toBeNull();
  expect(paperEvidenceBounds!.x).toBeGreaterThanOrEqual(0);
  expect(paperEvidenceBounds!.x + paperEvidenceBounds!.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  let activePaperBody: {
    activePaperStatus?: { drawdownComparison?: { baselineStatus?: string; alert?: boolean } };
  } | null = null;
  await expect.poll(async () => {
    try {
      const activePaperResponse = await page.request.get(
        `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId!)}`,
      );
      if (!activePaperResponse.ok()) return `http-${activePaperResponse.status()}`;
      activePaperBody = await activePaperResponse.json() as NonNullable<typeof activePaperBody>;
      const comparison = activePaperBody.activePaperStatus?.drawdownComparison;
      return comparison?.baselineStatus === "verified" && comparison.alert === true;
    } catch (error) {
      if (error instanceof Error && error.message.includes("ECONNRESET")) return false;
      throw error;
    }
  }, { timeout: 15_000, intervals: [250, 500, 1000] }).toBe(true);
  expect(activePaperBody?.activePaperStatus?.drawdownComparison).toMatchObject({
    baselineStatus: "verified",
    alert: true,
  });
  expect(JSON.stringify(activePaperBody?.activePaperStatus?.drawdownComparison)).not.toContain(linkedBacktest.id);

  await page.reload();
  await page.getByTestId("global-agent-fab").click();
  const reloadedDrawer = page.getByTestId("global-agent-drawer");
  await reloadedDrawer.getByTestId("agent-details-toggle").click();
  const reloadedEngineStatus = reloadedDrawer.getByTestId("agent-engine-status");
  await reloadedEngineStatus.getByTestId("agent-engine-status-refresh").click();
  await expect(reloadedEngineStatus.getByTestId("agent-engine-status-active-paper")).toHaveText("모의매매 중");
  await expect(reloadedEngineStatus.getByTestId("agent-paper-realized-pnl")).toHaveText("-950 USDT");
  await expect(reloadedEngineStatus.getByTestId("agent-paper-backtest-mdd")).toHaveText("4.00% · 2026-01-01 ~ 2026-01-31");
  await expect(reloadedEngineStatus.getByTestId("agent-paper-drawdown-comparison")).toContainText("+5.50%p");
  await expect(reloadedEngineStatus.getByTestId("agent-paper-drawdown-comparison")).toContainText("자동 중지 한도는 아닙니다");
  await reloadedEngineStatus.locator(`a[href="/paper-trading?sessionId=${paperSession.id}"]`).click();
  await expect(page).toHaveURL(new RegExp(`/paper-trading\\?sessionId=${paperSession.id}`));
  await expect(page.getByTestId("paper-session-select")).toHaveValue(paperSession.id);
  await expect(page.getByTestId("paper-strategy-error")).toHaveCount(0);

  // The isolated Paper store intentionally has one execution slot. Stop the
  // owner fixture after verifying its deep link so a foreign, prepared-only
  // fixture can be created without activating a second session.
  stopPaperSession(paperSession.id, {
    rootDir: path.join(dataRoot, "paper-sessions"),
  });

  const foreignOwnerId = `e2e_foreign_owner_${Math.random().toString(36).slice(2, 9)}`;
  const foreignStrategy = createStrategy({
    ownerUserId: foreignOwnerId,
    name: "FOREIGN_OWNER_PAPER_STRATEGY_MUST_NOT_APPEAR",
    strategyType: "safe_params",
  });
  const foreignPaperSession = preparePaperSession({
    ownerUserId: foreignOwnerId,
    strategyId: foreignStrategy.id,
    symbol: "ETHUSDT",
    timeframe: "1h",
    requireApproval: true,
  }, { rootDir: path.join(dataRoot, "paper-sessions") });
  paperFixturesToStop.push({ id: foreignPaperSession.id, rootDir: path.join(dataRoot, "paper-sessions") });

  await page.goto(`/paper-trading?sessionId=${encodeURIComponent(foreignPaperSession.id)}`);
  await expect(page.getByTestId("paper-strategy-error")).toContainText("선택한 모의매매 기록을 찾을 수 없습니다.");
  await expect(page.getByTestId("paper-session-select")).toHaveValue("");
  await expect(page.getByTestId("paper-strategy-name")).toHaveText("등록된 모의 전략 없음");
  await expect(page.getByTestId("paper-trading-page")).not.toContainText("FOREIGN_OWNER_PAPER_STRATEGY_MUST_NOT_APPEAR");
  await expect(page.getByTestId("paper-start")).toBeDisabled();
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);
});
