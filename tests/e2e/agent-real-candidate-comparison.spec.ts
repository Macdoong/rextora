import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import { listSearchTrials } from "../../src/lib/rextora/strategySearch/jobStore";
import { getJobExecutionProfile } from "../../src/lib/rextora/strategySearch/jobExecutionProfile";
import { getSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

test("AI Desk compares multiple persisted candidates from a bounded real-data Search without inventing recommendation", async ({ page }) => {
  test.setTimeout(240_000);
  expect(process.env.REXTORA_E2E_LOCAL_APPROVAL).toBe("1");
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  const paperOrdersBefore = snapshotPaperOrderLedger(dataRoot);
  const origin = "http://127.0.0.1:3100";

  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const ownerUserId = ((await login.json()) as { data?: { user?: { userId?: string } } }).data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const form = createDefaultOperatorFormState();
  const end = new Date();
  end.setUTCDate(end.getUTCDate() - 14);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 60);
  form.searchName = "[격리 AI Desk QA] 실제 저장 후보 비교";
  form.symbol = "BTCUSDT";
  form.timeframe = "15m";
  form.periodPreset = "custom";
  form.availableFromDate = start.toISOString().slice(0, 10);
  form.availableToDate = end.toISOString().slice(0, 10);
  form.depthProfile = "fast";
  form.qualificationProfile = "balanced";
  form.candidateBudgetOverride = "2";
  form.maxExperimentsOverride = "2";
  form.maxRuntimeMinutesOverride = "3";
  form.stressEnabled = false;
  form.jitterEnabled = false;

  const createBody = operatorFormToCreateBody(form);
  createBody.searchName = form.searchName;
  createBody.researchObjectiveKo =
    `실제 BTCUSDT 15분봉 ${form.availableFromDate}~${form.availableToDate} 데이터로 후보를 비교해 주세요. 최소 거래 1회, 최소 수익률 -100% 이상, 최대 낙폭 100% 이하로 최대 2회, 3분 이내 평가하고 추천은 필수 검증이 충족될 때만 제안해 주세요.`;
  createBody.passPolicy.thresholds = {
    minTradeCount: 1,
    minTotalReturn: -1,
    maxMdd: -1,
    minWinRate: null,
  };
  createBody.operatorPlan = {
    ...createBody.operatorPlan!,
    candidateBudget: 2,
    maxExperiments: 2,
    maxRuntimeMs: 3 * 60_000,
  };

  const beforeJobsResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(beforeJobsResponse.ok()).toBe(true);
  const beforeJobs = await beforeJobsResponse.json() as { data?: Array<{ id?: string }> };
  const beforeJobIds = new Set((beforeJobs.data ?? []).flatMap((job) => job.id ? [job.id] : []));

  const createdResponse = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: createBody,
    headers: { "Idempotency-Key": `e2e-candidate-comparison-${randomUUID()}` },
  });
  expect(createdResponse.status(), await createdResponse.text()).toBe(201);
  const created = await createdResponse.json() as { data?: { id?: string; ownerUserId?: string; status?: string } };
  const jobId = created.data?.id;
  expect(jobId).toBeTruthy();
  expect(created.data).toMatchObject({ ownerUserId, status: "queued" });
  expect(beforeJobIds.has(jobId!)).toBe(false);

  const startResponse = await page.request.post(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/start`,
  );
  expect(startResponse.ok(), await startResponse.text()).toBe(true);
  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { status?: string } };
    return body.data?.status ?? "missing";
  }, { timeout: 180_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const searchRoot = path.join(dataRoot, "strategy-search");
  const profile = getJobExecutionProfile(jobId!, { rootDir: searchRoot });
  const plan = getSearchPlan(jobId!, { rootDir: searchRoot });
  const trials = listSearchTrials(jobId!, { rootDir: searchRoot });
  expect(profile?.dataRef.source).toBe("binance_historical");
  expect(plan).toMatchObject({ maxExperiments: 2, candidateBudget: 2, maxRuntimeMs: 3 * 60_000 });
  expect(trials).toHaveLength(2);
  expect(trials.every((trial) => trial.paramsHash && /^[a-f0-9]{12,64}$/i.test(trial.paramsHash))).toBe(true);

  const evidenceRoot = path.join(searchRoot, "jobs", `${jobId}.data-evidence`);
  const capturedEvidence = fs.readdirSync(evidenceRoot)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(fs.readFileSync(path.join(evidenceRoot, name), "utf8")) as {
      status?: string;
      source?: string;
      windows?: Array<{ candleCount?: number; candleSha256?: string }>;
    });
  expect(capturedEvidence.some((attempt) =>
    attempt.status === "captured" && attempt.source === "binance_historical" &&
    attempt.windows?.some((window) => (window.candleCount ?? 0) > 0 && /^[a-f0-9]{64}$/i.test(window.candleSha256 ?? "")),
  )).toBe(true);

  await page.goto(`/ai-desk?jobId=${encodeURIComponent(jobId!)}`);
  const workspace = page.getByTestId("dashboard-agent-workspace");
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const sessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
  expect(sessionId).toBeTruthy();

  const reportQuestion = "방금 저장된 두 실험의 후보 비교와 검증 한계를 실제 근거로 설명해 주세요.";
  await workspace.getByTestId("agent-input-textarea").fill(reportQuestion);
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuestion,
  );
  await workspace.getByTestId("agent-input-send").click();
  const reportResponse = await reportResponsePromise;
  expect(reportResponse.ok(), await reportResponse.text()).toBe(true);
  const reportBody = await reportResponse.json() as {
    scope?: { jobId?: string | null };
    researchReport?: {
      recommendationDecision?: { kind?: string };
      candidates?: Array<{ rank?: number; metrics?: { totalReturn?: number | null; mdd?: number | null } }>;
      experiments?: { persistedTrialCount?: number; evaluatedCount?: number | null };
      validation?: {
        statusKo?: string;
        checks?: Array<{ labelKo?: string; statusKo?: string }>;
      };
    } | null;
  };
  expect(reportBody.scope?.jobId).toBe(jobId);
  expect(reportBody.researchReport?.experiments?.persistedTrialCount).toBe(2);
  expect(reportBody.researchReport?.recommendationDecision?.kind).toBe("NO_RECOMMENDATION");
  expect(reportBody.researchReport?.validation?.checks?.length ?? 0).toBeGreaterThan(0);
  const candidateCount = reportBody.researchReport?.candidates?.length ?? 0;
  expect(candidateCount).toBeGreaterThanOrEqual(2);

  const reportTurn = workspace.locator('[data-testid="agent-message-turn"]')
    .filter({ hasText: reportQuestion })
    .last();
  const reportCard = reportTurn.getByTestId("agent-research-report-summary");
  await expect(reportCard).toBeVisible();
  await reportCard.getByTestId("agent-research-report-details").locator("summary").click();
  const reportDetails = reportCard.getByTestId("agent-research-report-body");
  await expect(reportDetails).toBeVisible();
  const candidateComparison = reportDetails.getByTestId("agent-research-candidate-comparison");
  await expect(candidateComparison).toBeVisible();
  await expect(candidateComparison.getByRole("table").getByRole("columnheader"))
    .toHaveCount(candidateCount + 1);
  await expect(candidateComparison).toContainText("저장된 후보별 지표");
  await expect(candidateComparison).toContainText("실행·비용 평가 방식이 다른 후보의 지표는 직접 비교할 수 없습니다");
  const validationSection = reportDetails.getByRole("region", { name: "검증 결과" });
  await expect(validationSection).toBeVisible();
  await expect(validationSection.locator(":scope > ul > li"))
    .toHaveCount(reportBody.researchReport!.validation!.checks!.length);
  await expect(reportDetails.getByTestId("agent-research-validation-caveat")).toBeVisible();
  await expect(reportCard).toContainText("추천 없음");

  await page.reload();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const persistedReportTurn = workspace.locator('[data-testid="agent-message-turn"]')
    .filter({ hasText: reportQuestion })
    .last();
  await expect(persistedReportTurn.getByTestId("agent-research-report-summary")).toBeVisible();
  const papersResponse = await page.request.get(`${origin}/api/rextora/paper/session`);
  expect(papersResponse.ok()).toBe(true);
  const papers = await papersResponse.json() as {
    data?: { sessions?: Array<{ id?: string }>; active?: { id?: string } | null };
  };
  expect(papers.data?.sessions ?? []).toEqual([]);
  expect(papers.data?.active ?? null).toBeNull();
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);
});
