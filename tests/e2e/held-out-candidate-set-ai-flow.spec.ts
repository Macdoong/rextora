import crypto from "node:crypto";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import { AUTH_SESSION_COOKIE } from "../../src/lib/rextora/auth/authTypes";
import { createUser } from "../../src/lib/rextora/auth/userStore";
import {
  buildResearchResultsSummary,
  createStrategySearchJobApi,
  resetSearchJobExecutionRegistryForTests,
  setDefaultSearchJobExecutionDepsForTests,
  setStrategySearchApiStoreOptionsForTests,
  startStrategySearchJobApi,
  waitForSearchJobExecution,
} from "../../src/lib/rextora/strategySearch";
import { heldOutCandidateSetArtifactPath } from "../../src/lib/rextora/strategySearch/heldOutCandidateSetStore";
import { generateSyntheticCandlesForRange } from "../../src/lib/rextora/data/ohlcvTypes";
import { createSession } from "../../src/lib/rextora/auth/sessionStore";
import { computeParamsHash } from "../../src/lib/rextora/strategy/strategyHash";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const INTERVAL = 15 * 60_000;
const TRAIN_FROM = Date.UTC(2024, 0, 1);
const TRAIN_TO = Date.UTC(2024, 0, 2, 23, 45);
const HOLDOUT_FROM = Date.UTC(2024, 0, 3);
const HOLDOUT_TO = Date.UTC(2024, 0, 3, 23, 45);

function createFixtureBody() {
  const form = createDefaultOperatorFormState();
  const body = operatorFormToCreateBody(form);
  body.searchName = "[격리 E2E synthetic fixture] 고정 후보 집합 검증";
  body.evaluationWindows = [{
    id: "fixture-training",
    label: "격리 테스트 학습 구간",
    fromOpenTime: TRAIN_FROM,
    toOpenTime: TRAIN_TO,
    requiredForPass: true,
  }];
  body.dataRef = { source: "binance_historical", availableFrom: TRAIN_FROM, availableTo: HOLDOUT_TO };
  body.heldOutValidationWindow = { fromOpenTime: HOLDOUT_FROM, toOpenTime: HOLDOUT_TO };
  body.maxIterations = 2;
  body.operatorPlan = {
    ...body.operatorPlan!,
    candidateBudget: 2,
    maxExperiments: 2,
    stageBatchSize: 2,
    maxRuntimeMs: 60_000,
    searchName: "[격리 E2E synthetic fixture] 고정 후보 집합 검증",
  };
  return body;
}

function fixtureEvaluation(input: any) {
  const baseEvaluation = {
    candidateId: input.candidate.candidateId,
    paramsHash: input.candidate.paramsHash,
    symbols: [...input.symbols],
    timeframe: input.timeframe,
    windows: input.windows.flatMap((window: any) => input.symbols.map((symbol: string) => ({
      window,
      symbol,
      timeframe: input.timeframe,
      candidateId: input.candidate.candidateId,
      paramsHash: input.candidate.paramsHash,
      metrics: {
        startingBalance: input.balance,
        endingBalance: input.balance * 1.1,
        totalReturn: 0.1,
        mdd: -0.01,
        trades: 20,
        winRate: 0.65,
        profitFactor: 1.5,
        monthlyReturns: [],
        negativeMonths: 0,
        feeTotal: 1,
        slippageTotal: 1,
      },
      tradeCount: 20,
      processedCandleCount: 96,
      firstProcessedOpenTime: window.requestedFrom,
      lastProcessedOpenTime: window.requestedTo,
      durationMs: 1,
    }))),
    costConfig: { ...input.baseCostConfig },
    startedAt: "2024-01-04T00:00:00.000Z",
    completedAt: "2024-01-04T00:00:00.001Z",
    durationMs: 1,
  };
  return {
    candidateId: input.candidate.candidateId,
    paramsHash: input.candidate.paramsHash,
    baseEvaluation,
    basePass: { passed: true, requiredWindowCount: 1, passedRequiredWindowCount: 1, failedRequiredWindowCount: 0, issues: [] },
    baseScore: {
      finalScore: 1,
      breakdown: {
        returnReward: 1, mddPenalty: 0, profitFactorReward: 0, winRateReward: 0,
        tradeAdequacy: 0, negativeMonthPenalty: 0, consistency: 0,
        weightedReturn: 1, weightedMdd: 0, weightedProfitFactor: 0,
        weightedWinRate: 0, weightedTradeAdequacy: 0, weightedNegativeMonth: 0,
        weightedConsistency: 0,
      },
      weights: input.scoreWeights,
      requiredWindowCount: 1,
    },
    costStressResults: input.costStressScenarios.map((scenario: any) => ({
      scenario,
      costConfig: input.baseCostConfig,
      evaluation: {} as any,
      pass: { passed: true } as any,
      score: { finalScore: 1 } as any,
      passed: true,
    })),
    costStressPassed: true,
    jitterResult: input.jitterConfig.enabled ? {
      enabled: true,
      jitterPassed: true,
      sampleCount: input.jitterConfig.sampleCount,
      passedSampleCount: input.jitterConfig.sampleCount,
      failedSampleCount: 0,
      passRate: 1,
      averageScore: 1,
      minimumScore: 1,
      maximumScore: 1,
      samples: Array.from({ length: input.jitterConfig.sampleCount }, (_: unknown, sampleIndex: number) => ({
        sampleIndex,
        paramsHash: computeParamsHash({
          ...input.candidate.params,
          ema_fast: input.candidate.params.ema_fast + sampleIndex + 1,
        }),
        candidateId: input.candidate.candidateId,
        pass: { passed: true },
        score: { finalScore: 1 },
      })) as any,
      averageScoreDropRatio: 0,
      maximumObservedScoreDropRatio: 0,
      baseScore: 1,
    } : {
      enabled: false,
      jitterPassed: true,
      sampleCount: 0,
      passedSampleCount: 0,
      failedSampleCount: 0,
      passRate: 1,
      averageScore: null,
      minimumScore: null,
      maximumScore: null,
      samples: [],
      averageScoreDropRatio: null,
      maximumObservedScoreDropRatio: null,
      baseScore: 1,
    },
    finalPassed: true,
  };
}

test("AI Desk approves, persists, reloads, and safely replays a fixed held-out candidate set", async ({ page }) => {
  test.setTimeout(240_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("isolated REXTORA_E2E_DATA_ROOT is required");
  const searchRoot = path.join(dataRoot, "strategy-search");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  setStrategySearchApiStoreOptionsForTests({ rootDir: searchRoot });
  setDefaultSearchJobExecutionDepsForTests({
    storeOptions: { rootDir: searchRoot },
    preloadedCandlesByKey: {
      "BTCUSDT|fixture-training": generateSyntheticCandlesForRange(TRAIN_FROM, TRAIN_TO, INTERVAL),
    },
    evaluate: async (input) => fixtureEvaluation(input) as any,
  });
  let jobId: string | null = null;
  try {
    const created = createStrategySearchJobApi(createFixtureBody(), { ownerUserId: ownerUserId! });
    jobId = created.id;
    startStrategySearchJobApi(jobId);
    await waitForSearchJobExecution(jobId);
    const candidates = buildResearchResultsSummary(jobId).top10
      .flatMap((candidate, index) => candidate.finalRecommendable ? [{
        candidateRank: index + 1,
        candidateId: candidate.candidateId,
        iteration: candidate.iteration,
        paramsHash: candidate.paramsHash,
      }] : [])
      .slice(0, 2);
    expect(candidates, "synthetic fixture must create two distinctly persisted final-eligible candidates").toHaveLength(2);

    const panelUrl = `/strategy-search?jobId=${encodeURIComponent(jobId)}`;
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(panelUrl);
    const panel = page.getByTestId("ss-heldout-panel");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    const checkboxes = panel.getByTestId("ss-heldout-set-candidate");
    await expect(checkboxes).toHaveCount(2);
    await checkboxes.nth(0).check();
    await checkboxes.nth(1).check();
    const drawerButton = page.getByTestId("global-agent-fab");
    await drawerButton.click();
    const drawer = page.getByTestId("global-agent-drawer");
    const compareQuery = "후보 1번과 후보 2번 비교해줘";
    await drawer.getByTestId("agent-input-textarea").fill(compareQuery);
    const comparePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === compareQuery,
    );
    await drawer.getByTestId("agent-input-send").click();
    const compareResponse = await comparePromise;
    const compareText = await compareResponse.text();
    expect(compareResponse.ok(), compareText).toBe(true);
    const comparison = JSON.parse(compareText) as {
      conversationRoute?: {
        mode?: string;
        requestedReadTools?: string[];
        requestedWriteTools?: string[];
        requiresApproval?: boolean;
      };
      facts?: Array<{ labelKo?: string; value?: string }>;
    };
    expect(comparison.conversationRoute).toMatchObject({
      mode: "READ_AND_ANSWER",
      requestedReadTools: ["research.compare_candidates"],
      requestedWriteTools: [],
      requiresApproval: false,
    });
    expect(comparison.facts?.some((fact) => fact.labelKo === "후보 1 · 격리 테스트 학습 구간")).toBe(true);
    expect(comparison.facts?.some((fact) => fact.labelKo === "후보 2 · 격리 테스트 학습 구간")).toBe(true);
    expect(comparison.facts?.find((fact) => fact.labelKo === "비교 범위")?.value).toContain("synthetic fixture");
    expect(comparison.facts?.some((fact) => fact.labelKo === "탐색 내 비교 결과")).toBe(true);
    const comparisonCard = drawer.getByTestId("agent-candidate-pair-comparison").last();
    await expect(comparisonCard).toBeVisible();
    await expect(comparisonCard).toContainText("후보 1 · 격리 테스트 학습 구간");
    await expect(comparisonCard).toContainText("후보 2 · 격리 테스트 학습 구간");
    await expect(comparisonCard).toContainText("독립 검증, 추천, 우승자 선정");
    const evidenceToggle = drawer.getByTestId("agent-evidence-toggle").last();
    await expect(evidenceToggle).toBeVisible();
    await evidenceToggle.click();
    const evidenceSection = drawer.getByTestId("agent-evidence-section").last();
    await expect(evidenceSection.getByText("후보 1 · 격리 테스트 학습 구간")).toBeVisible();
    await expect(evidenceSection.getByText("후보 2 · 격리 테스트 학습 구간")).toBeVisible();

    const query = "선택한 후보 1번과 후보 2번을 예약 구간에서 비교 검증해줘";
    await drawer.getByTestId("agent-input-textarea").fill(query);
    const planPromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === query,
    );
    await drawer.getByTestId("agent-input-send").click();
    const planResponse = await planPromise;
    const planText = await planResponse.text();
    expect(planResponse.ok(), planText).toBe(true);
    const plan = JSON.parse(planText) as {
      conversationRoute?: { requestedWriteTools?: string[]; mode?: string };
      proposedAction?: { summary?: string; parameters?: { toolPlan?: Array<{ toolId?: string; arguments?: Record<string, any> }> } } | null;
    };
    expect(plan.conversationRoute).toMatchObject({ mode: "PLAN_AND_APPROVE", requestedWriteTools: ["research.validate_candidate_set"] });
    expect(plan.proposedAction?.summary, planText).toContain("후보");
    const plannedStep = plan.proposedAction?.parameters?.toolPlan?.[0];
    expect(plannedStep?.toolId).toBe("research.validate_candidate_set");
    expect(plannedStep?.arguments?.candidates).toEqual(candidates);

    const approval = drawer.getByTestId("agent-approval-center");
    await expect(approval).toBeVisible();
    await expect(approval).toContainText("후보");
    const executionPromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === "진행해",
    );
    await approval.getByTestId("agent-approval-approve").click();
    const executionResponse = await executionPromise;
    const executionText = await executionResponse.text();
    expect(executionResponse.ok(), executionText).toBe(true);
    const executionBody = JSON.parse(executionText) as { executionResult?: { executionStatus?: string }; conclusionKo?: string };
    expect(executionBody.executionResult?.executionStatus).toBe("succeeded");
    expect(executionBody.conclusionKo).toContain("후보별 비교 근거");
    expect(executionBody.conclusionKo).toContain("우승 후보를 선정하거나 추천");
    expect(executionBody.conclusionKo).not.toMatch(/우승 후보는|가장 좋은 후보는|추천 후보는/);

    const stateUrl = `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId)}/held-out-validation`;
    const stateResponse = await page.request.get(stateUrl);
    expect(stateResponse.ok()).toBe(true);
    const state = await stateResponse.json() as { data?: { candidateSetResult?: { status?: string; recommendationEligible?: boolean; candidates?: Array<{ rank?: number; status?: string }> } } };
    expect(state.data?.candidateSetResult).toMatchObject({ status: "completed", recommendationEligible: false });
    expect(state.data?.candidateSetResult?.candidates).toHaveLength(2);
    expect(state.data?.candidateSetResult?.candidates?.every((candidate) => ["evaluated", "insufficient_evidence"].includes(candidate.status ?? ""))).toBe(true);

    const artifactPath = heldOutCandidateSetArtifactPath(jobId, { rootDir: searchRoot });
    const artifactBytes = await import("node:fs/promises").then(({ readFile }) => readFile(artifactPath));
    const artifactDigest = crypto.createHash("sha256").update(artifactBytes).digest("hex");
    const replayResponse = await page.request.post(stateUrl, {
      data: { candidates },
      headers: { Origin: origin },
    });
    expect(replayResponse.ok(), await replayResponse.text()).toBe(true);
    const replayBytes = await import("node:fs/promises").then(({ readFile }) => readFile(artifactPath));
    expect(crypto.createHash("sha256").update(replayBytes).digest("hex")).toBe(artifactDigest);

    await page.reload();
    await expect(page.getByTestId("ss-heldout-candidate-set-result")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("ss-heldout-candidate-set-result")).toContainText("완료");

    await drawerButton.click();
    const reportDrawer = page.getByTestId("global-agent-drawer");
    const reportQuery = "선택한 탐색의 저장된 연구 보고서에서 고정 후보 묶음 독립 비교 결과를 보여줘";
    await reportDrawer.getByTestId("agent-input-textarea").fill(reportQuery);
    const reportPromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === reportQuery,
    );
    await reportDrawer.getByTestId("agent-input-send").click();
    const reportResponse = await reportPromise;
    const reportText = await reportResponse.text();
    expect(reportResponse.ok(), reportText).toBe(true);
    const reportBody = JSON.parse(reportText) as {
      researchReport?: {
        heldOutCandidateSetValidation?: {
          status?: string;
          recommendationEligible?: boolean;
          winnerSelected?: boolean;
          candidates?: Array<{ rank?: number; status?: string; sampleSufficient?: boolean | null }>;
        } | null;
      } | null;
    };
    expect(reportBody.researchReport?.heldOutCandidateSetValidation).toMatchObject({
      status: "completed",
      recommendationEligible: false,
      winnerSelected: false,
      candidates: [
        { rank: 1, status: "insufficient_evidence", sampleSufficient: false },
        { rank: 2, status: "insufficient_evidence", sampleSufficient: false },
      ],
    });
    expect(reportText).not.toContain("paramsHash");
    await expect(page.getByTestId("agent-research-report-summary")).toBeVisible();
    await page.getByText("상세 연구 보고서 보기").last().click();
    const reportEvidence = page.getByTestId("agent-research-report-candidate-set-validation");
    await expect(reportEvidence).toBeVisible();
    await expect(reportEvidence).toContainText("승자 선정, 추천");
    await expect(reportEvidence.getByTestId("agent-research-report-candidate-set-members")).toContainText("표본 근거 부족");

    const foreign = await createUser({
      username: `e2e_candidate_set_foreign_${Date.now()}`,
      displayName: "격리 후보 비교 외부 사용자",
      role: "operator",
      password: `candidate-set-${Date.now()}-test-password`,
    });
    const foreignToken = createSession(foreign.userId).token;
    const foreignResponse = await page.request.post(stateUrl, {
      data: { candidates },
      headers: { Cookie: `${AUTH_SESSION_COOKIE}=${foreignToken}`, Origin: origin, "Content-Type": "application/json" },
    });
    expect(foreignResponse.status()).toBe(404);
    const afterForeignBytes = await import("node:fs/promises").then(({ readFile }) => readFile(artifactPath));
    expect(crypto.createHash("sha256").update(afterForeignBytes).digest("hex")).toBe(artifactDigest);
  } finally {
    resetSearchJobExecutionRegistryForTests();
    setStrategySearchApiStoreOptionsForTests(null);
    setDefaultSearchJobExecutionDepsForTests(null);
  }
});

test("AI Desk compares and approves validation of persisted candidates without visiting expert routes", async ({ page }) => {
  test.setTimeout(240_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("isolated REXTORA_E2E_DATA_ROOT is required");
  const searchRoot = path.join(dataRoot, "strategy-search");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const ownerUserId = ((await login.json()) as { data?: { user?: { userId?: string } } }).data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  setStrategySearchApiStoreOptionsForTests({ rootDir: searchRoot });
  const deskTrainFrom = Date.UTC(2024, 0, 10);
  const deskTrainTo = Date.UTC(2024, 0, 11, 23, 45);
  const deskHoldoutFrom = Date.UTC(2024, 0, 12);
  const deskHoldoutTo = Date.UTC(2024, 0, 12, 23, 45);
  const deskFixtureBody = createFixtureBody();
  deskFixtureBody.searchName = "[격리 E2E synthetic fixture] AI Desk 고정 후보 집합 검증";
  deskFixtureBody.evaluationWindows = [{
    id: "ai-desk-fixture-training",
    label: "AI Desk 격리 학습 구간",
    fromOpenTime: deskTrainFrom,
    toOpenTime: deskTrainTo,
    requiredForPass: true,
  }];
  deskFixtureBody.dataRef = { source: "binance_historical", availableFrom: deskTrainFrom, availableTo: deskHoldoutTo };
  deskFixtureBody.heldOutValidationWindow = { fromOpenTime: deskHoldoutFrom, toOpenTime: deskHoldoutTo };
  setDefaultSearchJobExecutionDepsForTests({
    storeOptions: { rootDir: searchRoot },
    preloadedCandlesByKey: {
      "BTCUSDT|ai-desk-fixture-training": generateSyntheticCandlesForRange(deskTrainFrom, deskTrainTo, INTERVAL),
    },
    evaluate: async (input) => fixtureEvaluation(input) as any,
  });
  try {
    const created = createStrategySearchJobApi(deskFixtureBody, { ownerUserId: ownerUserId! });
    const jobId = created.id;
    startStrategySearchJobApi(jobId);
    await waitForSearchJobExecution(jobId);
    const candidates = buildResearchResultsSummary(jobId).top10
      .flatMap((candidate, index) => candidate.finalRecommendable ? [{
        candidateRank: index + 1,
        candidateId: candidate.candidateId,
        iteration: candidate.iteration,
        paramsHash: candidate.paramsHash,
      }] : [])
      .slice(0, 2);
    expect(candidates).toHaveLength(2);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/ai-desk?jobId=${encodeURIComponent(jobId)}`);
    const workspace = page.getByTestId("dashboard-agent-workspace");
    await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
    const sessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
    expect(sessionId).toBeTruthy();
    const sessionSeed = await page.request.patch(`${origin}/api/rextora/agent/session`, {
      data: {
        sessionId,
        updatedAt: new Date(Date.now() + 60_000).toISOString(),
        entityMemory: { ...emptyEntityMemory(), jobId, symbol: "BTCUSDT", timeframe: "15m" },
        workspace: { currentSearchJobId: jobId },
      },
    });
    expect(sessionSeed.ok(), await sessionSeed.text()).toBe(true);
    await page.reload();
    await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");

    const ask = async (query: string) => {
      await workspace.getByTestId("agent-input-textarea").fill(query);
      const responsePromise = page.waitForResponse((response) =>
        response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST" &&
        response.request().postDataJSON()?.query === query,
      );
      await workspace.getByTestId("agent-input-send").click();
      return responsePromise;
    };
    const compareQuery = "후보 1번과 후보 2번 비교해줘";
    const compareResponse = await ask(compareQuery);
    const compareText = await compareResponse.text();
    expect(compareResponse.ok(), compareText).toBe(true);
    const comparison = JSON.parse(compareText) as {
      scope?: { jobId?: string | null };
      conclusionKo?: string;
      conversationRoute?: { mode?: string; requestedReadTools?: string[]; requestedWriteTools?: string[] };
    };
    expect(comparison.scope?.jobId).toBe(jobId);
    expect(comparison.conversationRoute).toMatchObject({
      mode: "READ_AND_ANSWER",
      requestedReadTools: ["research.compare_candidates"],
      requestedWriteTools: [],
    });
    expect(comparison.conclusionKo).toContain("저장된 탐색 내 후보 비교 결과");
    expect(comparison.conclusionKo).not.toContain("지금은 비교할 수 없습니다");
    await expect(workspace.getByTestId("agent-candidate-pair-comparison").last()).toBeVisible();
    await expect(page).toHaveURL(/\/ai-desk(?:\?|$)/);

    const validateQuery = "선택한 후보 1번과 후보 2번을 예약 구간에서 비교 검증해줘";
    const planResponse = await ask(validateQuery);
    const planText = await planResponse.text();
    expect(planResponse.ok(), planText).toBe(true);
    const plan = JSON.parse(planText) as {
      scope?: { jobId?: string | null };
      conversationRoute?: { mode?: string; requestedWriteTools?: string[] };
      proposedAction?: { parameters?: { toolPlan?: Array<{ toolId?: string; arguments?: { candidates?: unknown[] } }> } } | null;
    };
    expect(plan.scope?.jobId).toBe(jobId);
    expect(plan.conversationRoute).toMatchObject({ mode: "PLAN_AND_APPROVE", requestedWriteTools: ["research.validate_candidate_set"] });
    expect(plan.proposedAction?.parameters?.toolPlan?.[0]).toMatchObject({
      toolId: "research.validate_candidate_set",
      arguments: { candidates },
    });
    const approval = workspace.getByTestId("agent-approval-center");
    await expect(approval).toBeVisible();
    await expect(approval).toContainText("고정 후보 집합 독립 비교 검증 계획");
    await expect(approval).toContainText("승인하면 표시된 계획을 한 번 실행합니다.");
    const executionPromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === "진행해",
    );
    await approval.getByTestId("agent-approval-approve").click();
    const executionResponse = await executionPromise;
    const executionText = await executionResponse.text();
    expect(executionResponse.ok(), executionText).toBe(true);
    expect((JSON.parse(executionText) as { executionResult?: { executionStatus?: string } }).executionResult?.executionStatus)
      .toBe("succeeded");
    await expect(page).toHaveURL(/\/ai-desk(?:\?|$)/);

    const resultResponse = await page.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId)}/held-out-validation`,
    );
    expect(resultResponse.ok(), await resultResponse.text()).toBe(true);
    const result = await resultResponse.json() as { data?: { candidateSetResult?: { status?: string; recommendationEligible?: boolean; candidates?: Array<{ rank?: number }> } } };
    expect(result.data?.candidateSetResult).toMatchObject({ status: "completed", recommendationEligible: false });
    expect(result.data?.candidateSetResult?.candidates?.map((candidate) => candidate.rank))
      .toEqual(candidates.map((candidate) => candidate.candidateRank));

    await page.reload();
    await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
    await expect(workspace.getByTestId("agent-candidate-pair-comparison")).toBeVisible();
    await expect(workspace.getByTestId("agent-execution-result").last()).toBeVisible();
    await expect(page).toHaveURL(/\/ai-desk(?:\?|$)/);
  } finally {
    resetSearchJobExecutionRegistryForTests();
    setStrategySearchApiStoreOptionsForTests(null);
    setDefaultSearchJobExecutionDepsForTests(null);
  }
});
