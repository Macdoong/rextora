import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { buildNewSearchPlan } from "../../src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const interval = 15 * 60_000;
const atUtc = (day: number, hour = 0, minute = 0) => Date.UTC(2026, 6, day, hour, minute);

test("AI Desk approval runs bounded two-fold Walk-Forward and records no-candidate folds without fabricating evidence", async ({ page }) => {
  test.setTimeout(240_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const trainingStart = atUtc(1);
  const firstTrainEnd = atUtc(31, 23, 45);
  const firstTestStart = atUtc(1, 0, 0) + 31 * 24 * 60 * 60_000;
  const firstTestEnd = firstTestStart + 7 * 24 * 60 * 60_000 - interval;
  const secondTestStart = firstTestEnd + interval;
  const secondTestEnd = secondTestStart + 7 * 24 * 60 * 60_000 - interval;
  const secondTrainEnd = firstTestEnd;

  const { draft } = buildNewSearchPlan({
    symbol: "BTCUSDT",
    timeframe: "15m",
    researchObjectiveKo: "격리 Walk-Forward 검증, 단일 후보만 탐색하고 최대 60초 이내로 제한합니다.",
  });
  const createBody = draft.createBody as Record<string, any>;
  createBody.maxIterations = 1;
  createBody.evaluationWindows = [{
    id: "fold-1-training",
    label: "첫 번째 학습 구간",
    fromOpenTime: trainingStart,
    toOpenTime: firstTrainEnd,
    requiredForPass: true,
  }];
  createBody.heldOutValidationWindow = {
    fromOpenTime: firstTestStart,
    toOpenTime: firstTestEnd,
  };
  createBody.dataRef = {
    source: "binance_historical",
    availableFrom: trainingStart,
    availableTo: secondTestEnd,
  };
  createBody.passPolicy.thresholds = {
    minTradeCount: 1,
    minTotalReturn: -1,
    maxMdd: -1,
    minWinRate: null,
  };
  createBody.costStressScenarios = [];
  createBody.jitterConfig.enabled = false;
  createBody.operatorPlan.candidateBudget = 1;
  createBody.operatorPlan.maxExperiments = 1;
  createBody.operatorPlan.stageBatchSize = 1;
  createBody.operatorPlan.maxRuntimeMs = 60_000;

  const create = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: createBody,
    headers: { "Idempotency-Key": `e2e-walk-forward-real-${randomUUID()}` },
  });
  expect(create.status(), await create.text()).toBe(201);
  const created = await create.json() as { data?: { id?: string; ownerUserId?: string } };
  const jobId = created.data?.id;
  expect(jobId).toBeTruthy();
  expect(created.data?.ownerUserId).toBe(ownerUserId);

  const protocolBody = {
    createdAt: new Date().toISOString(),
    rankingCompatibilityGroup: "safe_execution_price_v1",
    folds: [
      {
        id: "fold-1",
        training: { fromOpenTime: trainingStart, toOpenTime: firstTrainEnd },
        test: { fromOpenTime: firstTestStart, toOpenTime: firstTestEnd },
      },
      {
        id: "fold-2",
        training: { fromOpenTime: trainingStart, toOpenTime: firstTestEnd },
        test: { fromOpenTime: secondTestStart, toOpenTime: secondTestEnd },
      },
    ],
    acceptance: { minimumTradesPerSymbolPerFold: 1, maximumDrawdown: -1 },
    executionBudget: { maxExperimentsPerFold: 1, maxRuntimeMsPerFold: 60_000 },
    maxTotalCandles: 10_000,
  };
  const wfUrl = `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/walk-forward`;
  const reserve = await page.request.put(wfUrl, { data: protocolBody });
  expect(reserve.status(), await reserve.text()).toBe(201);
  const protocol = await reserve.json() as { data?: { protocolId?: string; recommendationEligible?: boolean } };
  expect(protocol.data?.protocolId).toBeTruthy();
  expect(protocol.data?.recommendationEligible).toBe(false);

  await page.goto(`/dashboard?jobId=${encodeURIComponent(jobId!)}`);
  await page.getByTestId("global-agent-fab").click();
  const drawer = page.getByTestId("global-agent-drawer");
  const input = drawer.getByTestId("agent-input-textarea");
  await expect(input).toBeEnabled();
  const request = "예약된 워크포워드 검증을 시작해줘";
  await input.fill(request);
  const planResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === request,
  );
  await drawer.getByTestId("agent-input-send").click();
  const planResponse = await planResponsePromise;
  const planText = await planResponse.text();
  expect(planResponse.ok(), planText).toBe(true);
  const planBody = JSON.parse(planText) as {
    conversationRoute?: { mode?: string; requestedReadTools?: string[]; requestedWriteTools?: string[] };
  };
  expect(planBody.conversationRoute).toMatchObject({
    mode: "PLAN_AND_APPROVE",
    requestedReadTools: ["research.summary"],
    requestedWriteTools: ["research.start_walk_forward"],
  });
  const approval = drawer.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  const executeResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const executeResponse = await executeResponsePromise;
  const executeText = await executeResponse.text();
  expect(executeResponse.ok(), executeText).toBe(true);
  const executeBody = JSON.parse(executeText) as {
    executionResult?: { executionStatus?: string };
  };
  expect(executeBody.executionResult?.executionStatus).toBe("succeeded");

  await expect.poll(async () => {
    const response = await page.request.get(wfUrl).catch((error: unknown) => {
      // A transient reset can occur while the isolated production server is
      // handling a long-running fold. Keep polling; persistent loss still
      // fails the bounded expect.poll timeout below.
      if (error instanceof Error && error.message.includes("ECONNRESET")) return null;
      throw error;
    });
    if (!response) return "transient-network-reset";
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { state?: { status?: string } | null } };
    return body.data?.state?.status ?? "missing";
  }, { timeout: 180_000, intervals: [500, 1000, 2000] }).toMatch(/^(completed|insufficient_evidence|no_recommendation)$/);

  const wfStateResponse = await page.request.get(wfUrl);
  expect(wfStateResponse.ok()).toBe(true);
  const wfState = await wfStateResponse.json() as {
    data?: {
      protocol?: { recommendationEligible?: boolean; executionBudget?: { maxTotalExperiments?: number; maxConcurrency?: number; maxRetries?: number } };
      state?: { status?: string; recommendationEligible?: boolean; folds?: Array<{ status?: string; searchJobId?: string | null; holdoutEvidenceRef?: string | null; failureCode?: string | null }> };
    };
  };
  expect(wfState.data?.protocol).toMatchObject({
    recommendationEligible: false,
    executionBudget: { maxTotalExperiments: 2, maxConcurrency: 1, maxRetries: 0 },
  });
  expect(wfState.data?.state?.recommendationEligible).toBe(false);
  expect(wfState.data?.state?.folds).toHaveLength(2);
  expect(wfState.data?.state?.folds?.[0]?.searchJobId).toBe(jobId);
  expect(wfState.data?.state?.status).toBe("no_recommendation");
  expect(wfState.data?.state?.folds).toEqual([
    expect.objectContaining({
      status: "no_candidate",
      holdoutEvidenceRef: null,
      failureCode: "NO_PASSED_CANDIDATE_IN_PROTOCOL_GROUP",
    }),
    expect.objectContaining({
      status: "no_candidate",
      holdoutEvidenceRef: null,
      failureCode: "NO_PASSED_CANDIDATE_IN_PROTOCOL_GROUP",
    }),
  ]);

  const reportQuery = "이 탐색의 워크포워드 검증 결과와 저장된 근거를 설명해줘";
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuery,
  );
  await input.fill(reportQuery);
  await drawer.getByTestId("agent-input-send").click();
  const reportResponse = await reportResponsePromise;
  const reportText = await reportResponse.text();
  expect(reportResponse.ok(), reportText).toBe(true);
  const reportBody = JSON.parse(reportText) as {
    researchReport?: {
      walkForward?: {
        foldCount?: number;
        folds?: Array<{ statusKo?: string; holdoutEvidenceCaptured?: boolean }>;
      } | null;
      validation?: { checks?: Array<{ labelKo?: string; statusKo?: string }>; missingEvidenceKo?: string[] };
    } | null;
  };
  expect(reportBody.researchReport?.walkForward).toMatchObject({
    foldCount: 2,
    folds: [
      { statusKo: "통과 후보 없음", holdoutEvidenceCaptured: false },
      { statusKo: "통과 후보 없음", holdoutEvidenceCaptured: false },
    ],
  });
  expect(reportBody.researchReport?.validation?.checks?.find((check) => check.labelKo === "워크포워드")?.statusKo)
    .toBe("추천 없음");
});
