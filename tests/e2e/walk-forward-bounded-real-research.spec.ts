import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import { getJobExecutionProfile } from "../../src/lib/rextora/strategySearch/jobExecutionProfile";
import { getSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

const interval = 15 * 60_000;
const at = (date: string, endOfDay = false) => Date.parse(
  `${date}T${endOfDay ? "23:45:00.000" : "00:00:00.000"}Z`,
);

test("AI Desk executes a pre-reserved bounded real three-fold Walk-Forward without recommendation inflation", async ({ page }) => {
  test.setTimeout(8 * 60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  const paperOrdersBefore = snapshotPaperOrderLedger(dataRoot);
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  // Three expanding training windows. The final test window starts after the
  // earlier October 4 holdout dataset and is never used to choose parameters.
  const sourceTraining = { fromOpenTime: at("2026-03-01"), toOpenTime: at("2026-04-30", true) };
  const firstTest = { fromOpenTime: at("2026-05-01"), toOpenTime: at("2026-05-31", true) };
  const secondTraining = { fromOpenTime: sourceTraining.fromOpenTime, toOpenTime: firstTest.toOpenTime };
  const secondTest = { fromOpenTime: at("2026-07-01"), toOpenTime: at("2026-07-31", true) };
  const thirdTraining = { fromOpenTime: sourceTraining.fromOpenTime, toOpenTime: at("2026-09-30", true) };
  const thirdTest = { fromOpenTime: at("2026-10-05"), toOpenTime: at("2026-10-18") + 22 * 60 * 60_000 };
  expect([sourceTraining, firstTest, secondTraining, secondTest, thirdTraining, thirdTest]
    .flatMap((range) => [range.fromOpenTime, range.toOpenTime])
    .every((time) => Number.isSafeInteger(time) && time % interval === 0)).toBe(true);

  const form = createDefaultOperatorFormState();
  form.searchName = "[격리 검증] 사전 예약 3단계 확장 워크포워드";
  form.symbol = "BTCUSDT";
  form.timeframe = "15m";
  form.periodPreset = "custom";
  form.availableFromDate = "2026-03-01";
  form.availableToDate = "2026-10-18";
  form.depthProfile = "fast";
  form.qualificationProfile = "balanced";
  form.candidateBudgetOverride = "5";
  form.maxExperimentsOverride = "5";
  form.maxRuntimeMinutesOverride = "3";
  form.stressEnabled = true;
  form.jitterEnabled = true;
  form.jitterSamples = 2;

  const createBody = operatorFormToCreateBody(form);
  createBody.maxIterations = 5;
  createBody.evaluationWindows = [{
    id: "wf-fold-1-training",
    label: "Walk-Forward 첫 학습 구간",
    ...sourceTraining,
    requiredForPass: true,
  }];
  createBody.heldOutValidationWindow = firstTest;
  createBody.dataRef = {
    source: "binance_historical",
    availableFrom: sourceTraining.fromOpenTime,
    availableTo: thirdTest.toOpenTime,
  };
  createBody.passPolicy.thresholds = {
    ...createBody.passPolicy.thresholds,
    minTradeCount: 10,
    minTotalReturn: 0,
    maxMdd: -0.25,
    minWinRate: null,
  };
  createBody.operatorPlan = {
    ...createBody.operatorPlan!,
    candidateBudget: 5,
    maxExperiments: 5,
    stageBatchSize: 5,
    maxRuntimeMs: 180_000,
  };

  const create = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: createBody,
    headers: { "Idempotency-Key": `e2e-walk-forward-bounded-${randomUUID()}` },
  });
  expect(create.status(), await create.text()).toBe(201);
  const created = await create.json() as { data?: { id?: string; ownerUserId?: string; status?: string } };
  const jobId = created.data?.id;
  expect(jobId).toBeTruthy();
  expect(created.data).toMatchObject({ ownerUserId, status: "queued" });

  const profile = getJobExecutionProfile(jobId!, { rootDir: path.join(dataRoot, "strategy-search") });
  const plan = getSearchPlan(jobId!, { rootDir: path.join(dataRoot, "strategy-search") });
  expect(profile?.dataRef).toMatchObject({
    source: "binance_historical",
    availableFrom: sourceTraining.fromOpenTime,
  });
  expect(profile?.dataRef.availableTo).toBeGreaterThanOrEqual(thirdTest.toOpenTime);
  expect(profile?.passPolicy.thresholds.minTradeCount).toBe(10);
  expect(plan).toMatchObject({ candidateBudget: 5, maxExperiments: 5, maxRuntimeMs: 180_000 });

  const protocolBody = {
    createdAt: new Date().toISOString(),
    rankingCompatibilityGroup: "safe_execution_price_v1",
    folds: [
      { id: "wf-fold-1", training: sourceTraining, test: firstTest },
      { id: "wf-fold-2", training: secondTraining, test: secondTest },
      { id: "wf-fold-3", training: thirdTraining, test: thirdTest },
    ],
    acceptance: { minimumTradesPerSymbolPerFold: 10, maximumDrawdown: -0.25 },
    executionBudget: { maxExperimentsPerFold: 5, maxRuntimeMsPerFold: 180_000 },
    maxTotalCandles: 50_000,
  };
  const walkForwardUrl = `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/walk-forward`;
  const reserve = await page.request.put(walkForwardUrl, { data: protocolBody });
  expect(reserve.status(), await reserve.text()).toBe(201);
  const reserved = await reserve.json() as {
    data?: {
      protocolId?: string;
      recommendationEligible?: boolean;
      executionBudget?: { maxTotalExperiments?: number; maxConcurrency?: number; maxRetries?: number };
      totalScheduledCandles?: number;
    };
  };
  expect(reserved.data).toMatchObject({
    recommendationEligible: false,
    executionBudget: { maxTotalExperiments: 15, maxConcurrency: 1, maxRetries: 0 },
  });
  expect(reserved.data?.totalScheduledCandles).toBeLessThanOrEqual(50_000);

  await page.goto(`/dashboard?jobId=${encodeURIComponent(jobId!)}`);
  await page.getByTestId("global-agent-fab").click();
  const drawer = page.getByTestId("global-agent-drawer");
  const input = drawer.getByTestId("agent-input-textarea");
  const request = "예약된 워크포워드 검증을 시작해줘";
  await input.fill(request);
  const planResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === request,
  );
  await drawer.getByTestId("agent-input-send").click();
  const planResponse = await planResponsePromise;
  expect(planResponse.ok(), await planResponse.text()).toBe(true);
  const planBody = await planResponse.json() as {
    conversationRoute?: { requestedWriteTools?: string[] };
    proposedAction?: { requiresApproval?: boolean; parameters?: { toolPlan?: Array<{ toolId?: string }> } };
    executionResult?: unknown;
  };
  expect(planBody.conversationRoute?.requestedWriteTools).toEqual(["research.start_walk_forward"]);
  expect(planBody.proposedAction?.requiresApproval).toBe(true);
  expect(planBody.proposedAction?.parameters?.toolPlan?.map((step) => step.toolId))
    .toEqual(["research.start_walk_forward"]);
  expect(planBody.executionResult).toBeUndefined();

  const approval = drawer.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  const executePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const execution = await executePromise;
  expect(execution.ok(), await execution.text()).toBe(true);
  expect((await execution.json() as { executionResult?: { executionStatus?: string } })
    .executionResult?.executionStatus).toBe("succeeded");

  await expect.poll(async () => {
    const response = await page.request.get(walkForwardUrl).catch((error: unknown) => {
      if (error instanceof Error && error.message.includes("ECONNRESET")) return null;
      throw error;
    });
    if (!response) return "transient-network-reset";
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { state?: { status?: string } | null } };
    return body.data?.state?.status ?? "missing";
  }, { timeout: 7 * 60_000, intervals: [1000, 2000, 5000] })
    .toMatch(/^(completed|insufficient_evidence|no_recommendation)$/);

  const finalResponse = await page.request.get(walkForwardUrl);
  expect(finalResponse.ok(), await finalResponse.text()).toBe(true);
  const final = await finalResponse.json() as {
    data?: {
      protocol?: { recommendationEligible?: boolean; executionBudget?: { maxTotalExperiments?: number } };
      state?: {
        status?: string;
        recommendationEligible?: boolean;
        folds?: Array<{
          status?: string;
          searchJobId?: string | null;
          holdoutEvidenceRef?: string | null;
          sampleSufficient?: boolean | null;
          riskCriteriaPassed?: boolean | null;
          failureCode?: string | null;
          startedAt?: string | null;
          finishedAt?: string | null;
        }>;
      } | null;
    };
  };
  expect(final.data?.protocol).toMatchObject({
    recommendationEligible: false,
    executionBudget: { maxTotalExperiments: 15 },
  });
  expect(final.data?.state?.recommendationEligible).toBe(false);
  expect(final.data?.state?.folds).toHaveLength(3);
  expect(final.data?.state?.folds?.[0]?.searchJobId).toBe(jobId);
  expect(final.data?.state?.folds?.slice(1).every((fold) =>
    typeof fold.searchJobId === "string" && fold.searchJobId !== jobId,
  )).toBe(true);
  for (const fold of final.data?.state?.folds ?? []) {
    const foldStartedAtMs = Date.parse(fold.startedAt ?? "");
    const foldFinishedAtMs = Date.parse(fold.finishedAt ?? "");
    expect(Number.isFinite(foldStartedAtMs) && Number.isFinite(foldFinishedAtMs)).toBe(true);
    expect(foldFinishedAtMs - foldStartedAtMs).toBeGreaterThanOrEqual(0);
    expect(foldFinishedAtMs - foldStartedAtMs).toBeLessThanOrEqual(180_000);
    if (fold.status === "evaluated" || fold.status === "insufficient_evidence") {
      expect(fold.holdoutEvidenceRef).toBeTruthy();
    } else if (fold.status === "no_candidate") {
      expect(fold.failureCode).toBe("NO_PASSED_CANDIDATE_IN_PROTOCOL_GROUP");
      expect(fold.holdoutEvidenceRef).toBeNull();
    }
  }

  const reportQuestion = "이 탐색의 워크포워드 검증 결과와 저장된 근거를 설명해줘";
  const reportPromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuestion,
  );
  await input.fill(reportQuestion);
  await drawer.getByTestId("agent-input-send").click();
  const reportResponse = await reportPromise;
  expect(reportResponse.ok(), await reportResponse.text()).toBe(true);
  const report = await reportResponse.json() as {
    researchReport?: {
      walkForward?: { foldCount?: number; folds?: Array<{ statusKo?: string; holdoutEvidenceCaptured?: boolean }> } | null;
      validation?: { checks?: Array<{ labelKo?: string; statusKo?: string }> };
    } | null;
  };
  expect(report.researchReport?.walkForward?.foldCount).toBe(3);
  expect(report.researchReport?.walkForward?.folds).toHaveLength(3);
  expect(report.researchReport?.validation?.checks?.find((check) => check.labelKo === "워크포워드")?.statusKo)
    .toMatch(/^(추천 없음|근거 부족|검토 필요)$/);
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);

  const stateFile = path.join(dataRoot, "strategy-search", "jobs", `${jobId}.walk-forward-run.json`);
  expect(fs.existsSync(stateFile)).toBe(true);
});
