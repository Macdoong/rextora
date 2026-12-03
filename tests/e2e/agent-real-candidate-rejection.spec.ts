import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import { buildResearchResultsSummary, listSearchTrials } from "../../src/lib/rextora/strategySearch";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

async function tabFocuses(page: import("@playwright/test").Page, target: import("@playwright/test").Locator) {
  await target.evaluate((element) => {
    const focusable = Array.from(document.querySelectorAll<HTMLElement>(
      'a[href],button:not([disabled]),summary,input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])',
    )).filter((candidate) => candidate.getClientRects().length > 0);
    const index = focusable.indexOf(element as HTMLElement);
    if (index <= 0) throw new Error("Target is missing from the sequential keyboard focus order");
    focusable[index - 1]!.focus();
  });
  await page.keyboard.press("Tab");
  expect(await target.evaluate((element) => document.activeElement === element)).toBe(true);
}

test("AI Desk review disposition attaches to an actual persisted Search candidate without changing evidence", async ({ page }) => {
  test.setTimeout(240_000);
  expect(process.env.REXTORA_E2E_LOCAL_APPROVAL).toBe("1");
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  const origin = "http://127.0.0.1:3100";
  const ordersBefore = snapshotPaperOrderLedger(dataRoot);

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
  form.searchName = "[격리 AI Desk QA] 실제 후보 검토 제외";
  form.symbol = "BTCUSDT";
  form.timeframe = "15m";
  form.periodPreset = "custom";
  form.availableFromDate = start.toISOString().slice(0, 10);
  form.availableToDate = end.toISOString().slice(0, 10);
  form.depthProfile = "fast";
  form.qualificationProfile = "balanced";
  form.candidateBudgetOverride = "1";
  form.maxExperimentsOverride = "1";
  form.maxRuntimeMinutesOverride = "2";
  form.stressEnabled = false;
  form.jitterEnabled = false;

  const createBody = operatorFormToCreateBody(form);
  createBody.searchName = form.searchName;
  createBody.researchObjectiveKo =
    `실제 BTCUSDT 15분봉 ${form.availableFromDate}~${form.availableToDate} 데이터에서 후보 1개를 평가하고, 저장 근거와 검증 한계를 보고해 주세요. 추천은 필수 기준이 충족될 때만 허용합니다.`;
  createBody.passPolicy.thresholds = {
    minTradeCount: 1,
    minTotalReturn: -1,
    maxMdd: -1,
    minWinRate: null,
  };
  createBody.operatorPlan = {
    ...createBody.operatorPlan!,
    candidateBudget: 1,
    maxExperiments: 1,
    maxRuntimeMs: 2 * 60_000,
  };

  const createdResponse = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: createBody,
    headers: { "Idempotency-Key": `e2e-real-candidate-review-${randomUUID()}` },
  });
  expect(createdResponse.status(), await createdResponse.text()).toBe(201);
  const created = await createdResponse.json() as { data?: { id?: string; ownerUserId?: string } };
  const jobId = created.data?.id;
  expect(jobId).toBeTruthy();
  expect(created.data?.ownerUserId).toBe(ownerUserId);

  const started = await page.request.post(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/start`);
  expect(started.ok(), await started.text()).toBe(true);
  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    return ((await response.json()) as { data?: { status?: string } }).data?.status ?? "missing";
  }, { timeout: 180_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const searchRoot = path.join(dataRoot, "strategy-search");
  const trialsBefore = listSearchTrials(jobId!, { rootDir: searchRoot });
  expect(trialsBefore).toHaveLength(1);
  const profile = await import("../../src/lib/rextora/strategySearch/jobExecutionProfile")
    .then(({ getJobExecutionProfile }) => getJobExecutionProfile(jobId!, { rootDir: searchRoot }));
  expect(profile?.dataRef.source).toBe("binance_historical");
  const evidenceRoot = path.join(searchRoot, "jobs", `${jobId}.data-evidence`);
  const evidence = fs.readdirSync(evidenceRoot)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(fs.readFileSync(path.join(evidenceRoot, name), "utf8")) as {
      status?: string; source?: string; windows?: Array<{ candleCount?: number; candleSha256?: string }>;
    });
  expect(evidence.some((attempt) => attempt.status === "captured" && attempt.source === "binance_historical" &&
    attempt.windows?.some((window) => (window.candleCount ?? 0) > 0 && /^[a-f0-9]{64}$/i.test(window.candleSha256 ?? "")),
  )).toBe(true);

  const candidateBefore = buildResearchResultsSummary(jobId!, { rootDir: searchRoot }).top10[0];
  expect(candidateBefore).toBeTruthy();
  const identityBefore = {
    candidateId: candidateBefore!.candidateId,
    iteration: candidateBefore!.iteration,
    paramsHash: candidateBefore!.paramsHash,
    netReturn: candidateBefore!.netReturn,
    maxDrawdown: candidateBefore!.maxDrawdown,
  };

  await page.goto(`/ai-desk?jobId=${encodeURIComponent(jobId!)}`);
  const workspace = page.getByTestId("dashboard-agent-workspace");
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const question = "이 실제 탐색의 저장 후보 근거와 검증 한계를 설명해 주세요.";
  await workspace.getByTestId("agent-input-textarea").fill(question);
  const reportPromise = page.waitForResponse((response) => response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" && response.request().postDataJSON()?.query === question);
  await workspace.getByTestId("agent-input-send").click();
  const reportResponse = await reportPromise;
  expect(reportResponse.ok(), await reportResponse.text()).toBe(true);
  const report = await reportResponse.json() as {
    scope?: { jobId?: string | null };
    researchReport?: { recommendationDecision?: { kind?: string }; candidates?: Array<{ rank?: number; reviewToken?: string }> };
  };
  expect(report.scope?.jobId).toBe(jobId);
  expect(report.researchReport?.candidates?.length ?? 0).toBeGreaterThan(0);
  const candidate = report.researchReport!.candidates!.find((item) => item.rank === 1);
  expect(candidate?.reviewToken).toMatch(/^cr1_[A-Za-z0-9_-]{43}$/);
  if (report.researchReport?.recommendationDecision?.kind === "NO_RECOMMENDATION") {
    await expect(workspace).toContainText("추천 없음");
  }

  const turn = workspace.locator('[data-testid="agent-message-turn"]').filter({ hasText: question }).last();
  const reportDisclosure = turn.getByText("상세 연구 보고서 보기");
  await tabFocuses(page, reportDisclosure);
  await reportDisclosure.press("Enter");
  const review = turn.getByTestId("research-candidate-review-1");
  await expect(review.getByRole("button", { name: "후보 1 내 검토에서 제외" })).toBeEnabled();
  const excludeButton = review.getByRole("button", { name: "후보 1 내 검토에서 제외" });
  await tabFocuses(page, excludeButton);
  await excludeButton.press("Enter");
  await expect(review).toContainText("사용자가 검토에서 제외");
  await expect(review).toContainText("Search 순위·추천 자격·저장 증거는 변경되지 않습니다.");

  const disposition = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/candidate-review`);
  expect(disposition.ok(), await disposition.text()).toBe(true);
  expect((await disposition.json()).data.dispositions).toMatchObject([
    { rank: 1, disposition: "excluded_from_review" },
  ]);
  expect(buildResearchResultsSummary(jobId!, { rootDir: searchRoot }).top10[0]).toMatchObject(identityBefore);
  expect(listSearchTrials(jobId!, { rootDir: searchRoot })).toEqual(trialsBefore);

  await page.reload();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const reloadedTurn = workspace.locator('[data-testid="agent-message-turn"]').filter({ hasText: question }).last();
  await expect(reloadedTurn.getByTestId("agent-conversational-answer")).toBeVisible();
  const reloadedDisclosure = reloadedTurn.getByText("상세 연구 보고서 보기");
  await tabFocuses(page, reloadedDisclosure);
  await reloadedDisclosure.press("Enter");
  const reloadedReview = reloadedTurn.getByTestId("research-candidate-review-1");
  await expect(reloadedReview).toContainText("사용자가 검토에서 제외");
  const undoButton = reloadedReview.getByRole("button", { name: "후보 1 검토 제외 취소" });
  await expect(undoButton).toHaveAttribute("aria-pressed", "true");
  await tabFocuses(page, undoButton);
  await undoButton.press("Enter");
  const excludeAgainButton = reloadedReview.getByRole("button", { name: "후보 1 내 검토에서 제외" });
  await expect(excludeAgainButton).toHaveAttribute("aria-pressed", "false");
  await expect(reloadedReview).not.toContainText("사용자가 검토에서 제외");
  const cleared = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/candidate-review`);
  expect(cleared.ok(), await cleared.text()).toBe(true);
  expect((await cleared.json()).data.dispositions).toEqual([]);
  expect(buildResearchResultsSummary(jobId!, { rootDir: searchRoot }).top10[0]).toMatchObject(identityBefore);
  expect(listSearchTrials(jobId!, { rootDir: searchRoot })).toEqual(trialsBefore);

  await page.reload();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const clearedTurn = workspace.locator('[data-testid="agent-message-turn"]').filter({ hasText: question }).last();
  await expect(clearedTurn.getByTestId("agent-conversational-answer")).toBeVisible();
  const clearedDisclosure = clearedTurn.getByText("상세 연구 보고서 보기");
  await tabFocuses(page, clearedDisclosure);
  await clearedDisclosure.press("Enter");
  const clearedReview = clearedTurn.getByTestId("research-candidate-review-1");
  await expect(clearedReview.getByRole("button", { name: "후보 1 내 검토에서 제외" })).toHaveAttribute("aria-pressed", "false");
  const clearedAfterReload = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/candidate-review`);
  expect(clearedAfterReload.ok(), await clearedAfterReload.text()).toBe(true);
  expect((await clearedAfterReload.json()).data.dispositions).toEqual([]);
  expect(buildResearchResultsSummary(jobId!, { rootDir: searchRoot }).top10[0]).toMatchObject(identityBefore);
  expect(listSearchTrials(jobId!, { rootDir: searchRoot })).toEqual(trialsBefore);
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(ordersBefore);
});
