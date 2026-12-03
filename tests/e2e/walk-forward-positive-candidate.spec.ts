import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import { createUser } from "../../src/lib/rextora/auth/userStore";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

const intervalMs = 15 * 60_000;
const dateAtUtc = (date: Date, hour = 0, minute = 0) => Date.UTC(
  date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), hour, minute,
);
const shiftUtcDate = (date: Date, days: number) => {
  const shifted = new Date(date);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted;
};

test("AI Desk Walk-Forward evaluates persisted Search-gate candidates against exact reserved folds", async ({ page }) => {
  test.setTimeout(360_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  const paperOrdersBefore = snapshotPaperOrderLedger(dataRoot);
  const origin = "http://127.0.0.1:3100";
  const ownerSuffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const ownerUsername = `e2e_walk_forward_${ownerSuffix}`;
  const ownerPassword = `walk-forward-${ownerSuffix}`;
  await createUser({
    username: ownerUsername,
    displayName: "격리 워크포워드 검증 사용자",
    role: "ceo",
    password: ownerPassword,
  });
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: ownerUsername, password: ownerPassword },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  // Use two 60-day reserved test periods ending 19 days ago so the positive
  // candidate has a meaningful chance to meet the unchanged 10-trade sample
  // threshold. The Search sees only the preceding 61 days.
  const foldTwoEndDate = shiftUtcDate(new Date(), -19);
  const foldTwoStartDate = shiftUtcDate(foldTwoEndDate, -59);
  const foldOneEndDate = shiftUtcDate(foldTwoStartDate, -1);
  const foldOneStartDate = shiftUtcDate(foldOneEndDate, -59);
  const trainingEndDate = shiftUtcDate(foldOneStartDate, -1);
  const trainingStartDate = shiftUtcDate(trainingEndDate, -60);
  const trainingStart = dateAtUtc(trainingStartDate);
  const trainingEnd = dateAtUtc(trainingEndDate, 23, 45);
  const foldOneStart = dateAtUtc(foldOneStartDate);
  const foldOneEnd = dateAtUtc(foldOneEndDate, 23, 45);
  const foldTwoStart = dateAtUtc(foldTwoStartDate);
  const foldTwoEnd = dateAtUtc(foldTwoEndDate, 23, 45);

  const form = createDefaultOperatorFormState();
  form.searchName = "[격리 실행] 실제 후보 Walk-Forward 바인딩";
  form.symbol = "BTCUSDT";
  form.timeframe = "15m";
  form.periodPreset = "custom";
  form.availableFromDate = trainingStartDate.toISOString().slice(0, 10);
  form.availableToDate = trainingEndDate.toISOString().slice(0, 10);
  form.depthProfile = "fast";
  form.qualificationProfile = "balanced";
  form.candidateBudgetOverride = "20";
  form.maxExperimentsOverride = "20";
  form.maxRuntimeMinutesOverride = "5";
  form.stressEnabled = true;
  form.jitterEnabled = true;
  form.jitterSamples = 2;
  const createBody = operatorFormToCreateBody(form) as Record<string, any>;
  createBody.researchObjectiveKo =
    "격리 Walk-Forward 표본 검증: BTCUSDT 15분봉의 저장 후보를 학습 이후 두 개의 예약된 월간 구간에서 별도로 평가합니다. 탐색 최대 20회, 각 폴드 최대 20회, 폴드별 5분으로 제한합니다.";
  createBody.heldOutValidationWindow = {
    fromOpenTime: foldOneStart,
    toOpenTime: foldOneEnd,
  };
  createBody.dataRef.availableTo = foldTwoEnd;
  expect(createBody.operatorPlan).toMatchObject({ candidateBudget: 20, maxExperiments: 20, maxRuntimeMs: 300_000 });

  const create = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: createBody,
    headers: { "Idempotency-Key": `e2e-walk-forward-positive-${randomUUID()}` },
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
        id: "positive-fold-1",
        training: { fromOpenTime: trainingStart, toOpenTime: trainingEnd },
        test: { fromOpenTime: foldOneStart, toOpenTime: foldOneEnd },
      },
      {
        id: "positive-fold-2",
        training: { fromOpenTime: trainingStart, toOpenTime: foldOneEnd },
        test: { fromOpenTime: foldTwoStart, toOpenTime: foldTwoEnd },
      },
    ],
    acceptance: { minimumTradesPerSymbolPerFold: 10, maximumDrawdown: -0.25 },
    executionBudget: { maxExperimentsPerFold: 20, maxRuntimeMsPerFold: 300_000 },
    maxTotalCandles: 30_000,
  };
  const walkForwardUrl = `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/walk-forward`;
  const reserved = await page.request.put(walkForwardUrl, { data: protocolBody });
  expect(reserved.status(), await reserved.text()).toBe(201);
  const reservation = await reserved.json() as { data?: { protocolId?: string; recommendationEligible?: boolean } };
  expect(reservation.data?.protocolId).toBeTruthy();
  expect(reservation.data?.recommendationEligible).toBe(false);

  await page.goto(`/dashboard?jobId=${encodeURIComponent(jobId!)}`);
  await page.getByTestId("global-agent-fab").click();
  const drawer = page.getByTestId("global-agent-drawer");
  const input = drawer.getByTestId("agent-input-textarea");
  const query = "예약된 워크포워드 검증을 시작해줘";
  await input.fill(query);
  const planResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === query,
  );
  await drawer.getByTestId("agent-input-send").click();
  const planResponse = await planResponsePromise;
  expect(planResponse.ok(), await planResponse.text()).toBe(true);
  const planBody = await planResponse.json() as {
    conversationRoute?: { requestedWriteTools?: string[] };
  };
  expect(planBody.conversationRoute?.requestedWriteTools).toEqual(["research.start_walk_forward"]);
  const approval = drawer.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  const executeResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const executeResponse = await executeResponsePromise;
  expect(executeResponse.ok(), await executeResponse.text()).toBe(true);
  const executeBody = await executeResponse.json() as {
    executionResult?: { executionStatus?: string };
  };
  expect(executeBody.executionResult?.executionStatus).toBe("succeeded");

  type WalkForwardResponse = {
    data?: {
      protocol?: { recommendationEligible?: boolean; executionBudget?: { maxTotalExperiments?: number; maxConcurrency?: number; maxRetries?: number } };
      state?: {
        status?: string;
        recommendationEligible?: boolean;
        folds?: Array<{
          status?: string;
          searchJobId?: string | null;
          candidateEvidenceRef?: string | null;
          paramsHash?: string | null;
          holdoutEvidenceRef?: string | null;
          sampleSufficient?: boolean | null;
          riskCriteriaPassed?: boolean | null;
          failureCode?: string | null;
        }>;
      } | null;
    };
  };
  let finalBody: WalkForwardResponse | null = null;
  await expect.poll(async () => {
    try {
      const response = await page.request.get(walkForwardUrl);
      if (!response.ok()) return `http-${response.status()}`;
      const body = await response.json() as WalkForwardResponse;
      const status = body.data?.state?.status ?? "missing";
      if (["completed", "insufficient_evidence", "no_recommendation"].includes(status)) {
        finalBody = body;
      }
      return status;
    } catch (error) {
      if (error instanceof Error && error.message.includes("ECONNRESET")) return "connection-reset";
      throw error;
    }
  }, { timeout: 300_000, intervals: [500, 1000, 2000] }).toMatch(
    /^(completed|insufficient_evidence|no_recommendation)$/,
  );
  expect(finalBody).not.toBeNull();
  const state = finalBody?.data?.state;
  expect(finalBody?.data?.protocol).toMatchObject({
    recommendationEligible: false,
    executionBudget: { maxTotalExperiments: 40, maxConcurrency: 1, maxRetries: 0 },
  });
  expect(state?.recommendationEligible).toBe(false);
  expect(state?.folds).toHaveLength(2);
  const folds = state!.folds!;
  // These folds use current public historical data. Candidate outcomes can
  // change as the reserved dates roll forward, so assert the evidence contract
  // for each observed outcome instead of pinning fold 2 to a stale no-candidate
  // result. At least one genuinely passed candidate is still required.
  expect(folds.some((fold) => fold.status === "evaluated")).toBe(true);
  expect(folds.every((fold) => fold.status === "evaluated" || fold.status === "no_candidate")).toBe(true);

  for (const fold of folds) {
    if (fold.status === "no_candidate") {
      expect(fold).toMatchObject({
        candidateEvidenceRef: null,
        paramsHash: null,
        holdoutEvidenceRef: null,
        sampleSufficient: null,
        riskCriteriaPassed: null,
        failureCode: "NO_PASSED_CANDIDATE_IN_PROTOCOL_GROUP",
      });
      continue;
    }
    expect(fold).toMatchObject({
      status: "evaluated",
      sampleSufficient: true,
      riskCriteriaPassed: true,
      failureCode: null,
    });
    expect(fold.candidateEvidenceRef).toBeTruthy();
    expect(fold.paramsHash).toMatch(/^[a-f0-9]{12,64}$/i);
    expect(fold.holdoutEvidenceRef).toBeTruthy();
    const holdoutPath = path.join(
      dataRoot,
      "strategy-search",
      "jobs",
      `${fold.searchJobId}.heldout-validation.json`,
    );
    const heldout = JSON.parse(fs.readFileSync(holdoutPath, "utf8")) as {
      candidate?: { iteration?: number; paramsHash?: string };
      recommendationEligible?: boolean;
      holdoutEvidence?: Array<{ candleSha256?: string }>;
      evaluation?: { windows?: unknown[] };
    };
    expect(heldout.recommendationEligible).toBe(false);
    expect(heldout.candidate?.paramsHash).toBe(fold.paramsHash);
    expect(Number.isSafeInteger(heldout.candidate?.iteration)).toBe(true);
    expect(heldout.holdoutEvidence?.length).toBeGreaterThan(0);
    expect(heldout.holdoutEvidence?.every((row) => /^[a-f0-9]{64}$/i.test(row.candleSha256 ?? ""))).toBe(true);
    expect(heldout.evaluation?.windows?.length).toBeGreaterThan(0);
    const trialPath = path.join(
      dataRoot,
      "strategy-search",
      "trials",
      fold.searchJobId!,
      `${String(heldout.candidate!.iteration).padStart(8, "0")}.json`,
    );
    const trial = JSON.parse(fs.readFileSync(trialPath, "utf8")) as { paramsHash?: string; passed?: boolean };
    expect(trial).toMatchObject({ paramsHash: fold.paramsHash, passed: true });
  }

  const reportQuery = "이 탐색의 워크포워드 검증 결과와 저장된 근거를 설명해줘";
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuery,
  );
  await input.fill(reportQuery);
  await drawer.getByTestId("agent-input-send").click();
  const reportResponse = await reportResponsePromise;
  expect(reportResponse.ok(), await reportResponse.text()).toBe(true);
  const reportBody = await reportResponse.json() as {
    researchReport?: {
      walkForward?: {
        statusKo?: string;
        candidateParameterConsistencyKo?: string;
        folds?: Array<{
          statusKo?: string;
          sampleSufficient?: boolean | null;
          riskCriteriaPassed?: boolean | null;
          holdoutEvidenceCaptured?: boolean;
          candidate?: { name?: string; symbols?: string[]; timeframe?: string } | null;
          searchGateSummary?: {
            evaluatedCount?: number;
            gatePassedCount?: number;
            rejectedCount?: number;
            rejectedWithoutReasonCount?: number;
            rejectionReasons?: Array<{ labelKo?: string; count?: number }>;
          };
        }>;
      } | null;
      validation?: { checks?: Array<{ labelKo?: string; statusKo?: string }> };
      recommendationDecision?: { kind?: string; candidateRank?: number | null };
    } | null;
  };
  const reportedWalkForward = reportBody.researchReport?.walkForward;
  const expectedWalkForwardStatusKo = state?.status === "completed"
    ? "완료"
    : state?.status === "no_recommendation"
      ? "추천 없음"
      : "근거 부족";
  expect(reportedWalkForward?.statusKo).toBe(expectedWalkForwardStatusKo);
  expect(reportedWalkForward?.folds).toHaveLength(folds.length);
  const parameterHashes = folds.map((fold, index) =>
    reportedWalkForward?.folds?.[index]?.candidate ? fold.paramsHash ?? null : null,
  );
  const expectedParameterConsistency = parameterHashes.some((hash) => hash === null)
    ? "모든 구간의 후보 파라미터 구성을 비교할 증거가 부족합니다."
    : new Set(parameterHashes).size === 1
      ? "검증 연결된 모든 구간의 후보 파라미터 구성이 일치합니다."
      : "검증 연결된 구간에서 서로 다른 후보 파라미터 구성이 선택됐습니다.";
  expect(reportedWalkForward?.candidateParameterConsistencyKo).toBe(expectedParameterConsistency);

  for (const [index, fold] of folds.entries()) {
    const reportedFold = reportedWalkForward?.folds?.[index];
    if (fold.status === "evaluated") {
      expect(reportedFold).toMatchObject({
        statusKo: "평가 완료",
        sampleSufficient: true,
        riskCriteriaPassed: true,
        holdoutEvidenceCaptured: true,
        candidate: { symbols: ["BTCUSDT"], timeframe: "15m" },
      });
      expect(reportedFold?.candidate?.name).toBeTruthy();
      expect(reportedFold?.searchGateSummary).toMatchObject({
        evaluatedCount: expect.any(Number),
        gatePassedCount: expect.any(Number),
        rejectedCount: expect.any(Number),
      });
      expect(reportedFold?.searchGateSummary?.rejectedWithoutReasonCount).toBeLessThanOrEqual(
        reportedFold?.searchGateSummary?.rejectedCount ?? 0,
      );
    } else {
      expect(reportedFold).toMatchObject({
        statusKo: "통과 후보 없음",
        sampleSufficient: null,
        riskCriteriaPassed: null,
        holdoutEvidenceCaptured: false,
        candidate: null,
        searchGateSummary: {
          evaluatedCount: 20,
          gatePassedCount: 0,
          rejectedCount: 20,
        },
      });
      expect(reportedFold?.searchGateSummary?.rejectedWithoutReasonCount).toBeLessThanOrEqual(20);
      expect(reportedFold?.searchGateSummary?.rejectionReasons.every((reason) =>
        reason.labelKo.trim().length > 0 && Number.isSafeInteger(reason.count) && reason.count > 0,
      )).toBe(true);
    }
  }
  expect(reportBody.researchReport?.validation?.checks?.find((check) => check.labelKo === "워크포워드")?.statusKo)
    .toBe(expectedWalkForwardStatusKo);
  expect(reportBody.researchReport?.recommendationDecision).toMatchObject({
    kind: "NO_RECOMMENDATION",
    candidateRank: null,
  });
  const reportDetails = drawer.getByTestId("agent-research-report-details").last();
  await expect(reportDetails).toBeVisible();
  await reportDetails.locator("summary").click();
  const renderedReport = drawer.getByTestId("agent-research-report-body").last();
  await expect(renderedReport).toContainText(`워크포워드: ${expectedWalkForwardStatusKo} · 2개 구간`);
  await expect(renderedReport).toContainText("예약 구간 증거 확인");
  await expect(renderedReport).toContainText("추천 자격 아님");
  for (const [index, fold] of folds.entries()) {
    const foldNumber = index + 1;
    const reportedFold = reportedWalkForward?.folds?.[index];
    if (fold.status === "evaluated") {
      await expect(drawer.getByTestId(`agent-research-walkforward-candidate-${foldNumber}`).last())
        .toContainText("비트코인 · 15분봉");
      const searchGateSummary = reportedFold?.searchGateSummary;
      expect(searchGateSummary).toBeTruthy();
      const searchGateSummaryCard = drawer.getByTestId(`agent-research-walkforward-search-gates-${foldNumber}`).last();
      await expect(searchGateSummaryCard).toBeVisible();
      await expect(searchGateSummaryCard).toContainText(
        `${searchGateSummary!.gatePassedCount}/${searchGateSummary!.evaluatedCount}개 통과`,
      );
    } else {
      await expect(drawer.getByTestId(`agent-research-walkforward-candidate-${foldNumber}`)).toHaveCount(0);
      await expect(drawer.getByTestId(`agent-research-walkforward-search-gates-${foldNumber}`).last())
        .toContainText("해당 탐색 게이트: 0/20개 통과 · 미통과 20개");
    }
  }

  const afterSearch = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
  expect(afterSearch.ok()).toBe(true);
  const afterSearchBody = await afterSearch.json() as {
    data?: { status?: string; checkpoint?: { completedIterations?: number } };
  };
  expect(afterSearchBody.data?.status).toBe("completed");
  expect(afterSearchBody.data?.checkpoint?.completedIterations).toBe(20);
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);
});
