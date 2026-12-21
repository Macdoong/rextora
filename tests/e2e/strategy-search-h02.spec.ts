import { expect, test } from "@playwright/test";
import path from "node:path";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../../components/rextora/strategySearch/formDefaults";
import { createStrategySearchJobApi, markSearchJobCompleted, markSearchJobRunning } from "../../src/lib/rextora/strategySearch";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME, loginAsE2eCeo } from "./e2eAuth";

const sizes = [[1920, 1080], [1440, 900], [1366, 768], [768, 1024], [390, 844], [360, 800]] as const;
const before = process.env.REXTORA_H02_CAPTURE_BEFORE === "1";
const artifactRoot = path.join(process.cwd(), "design-review/strategy-search/verification-h02");

test("H02: real route, guided and expert configuration, single contextual AI entry", async ({ page }) => {
  test.setTimeout(100_000);
  await loginAsE2eCeo(page);
  await page.goto("/strategy-search");
  const workspace = page.getByTestId("strategy-search-workbench");
  await expect(workspace).toBeVisible();
  await expect(workspace.locator('[data-sym="BTCUSDT"]')).toBeVisible({ timeout: 30_000 });
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await expect(page.getByTestId("ss-v5-symbol-search")).toBeVisible();
    if (process.env.REXTORA_H02_CAPTURE === "1" || before) {
      await page.screenshot({ path: path.join(artifactRoot, `${before ? "before" : "after"}-${width}x${height}.png`) });
    }
    if (!before) {
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      const clipped = await workspace.locator(".config-left, .inst-toolbar, .inst-search-input, .section-head p").evaluateAll((nodes) =>
        nodes.filter((node) => {
          const box = node.getBoundingClientRect();
          return box.width > 0 && (box.left < -1 || box.right > innerWidth + 1);
        }).map((node) => node.className || node.tagName),
      );
      expect(clipped, `clipped at ${width}×${height}`).toEqual([]);
    }
  }
  if (before) return;
  await expect(page.getByTestId("global-agent-fab")).toBeHidden();
  await page.getByText("AI 작업 · 대화", { exact: true }).click();
  await expect(page.getByTestId("agent-context-strip-open")).toBeVisible();
  await page.getByTestId("agent-context-strip-open").click();
  const assistant = page.getByTestId("global-agent-overlay");
  await expect(assistant).toBeVisible();
  await assistant.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(assistant).toBeHidden();
  await page.getByText("AI 작업 · 대화", { exact: true }).click();

  await page.setViewportSize({ width: 1440, height: 900 });
  for (let i = 2; i <= 5; i++) {
    await page.getByTestId("ss-guided-next").click();
    await expect(workspace.getByRole("heading", { name: new RegExp(`^${i}\\.`) }).first()).toBeVisible();
    if (i === 3) await expect(workspace.getByText("미확인 · 실행 시 검증")).toBeVisible();
    if (process.env.REXTORA_H02_CAPTURE === "1") {
      await page.screenshot({ path: path.join(artifactRoot, `guided-stage-${i}-1440x900.png`) });
    }
  }
  await expect(page.getByTestId("ss-create-submit")).toBeVisible();
  await page.getByRole("tab", { name: "전문가 탐색" }).click();
  await expect(page.getByRole("tab", { name: "전문가 탐색" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "간편 탐색" }).click();
  await expect(page.getByRole("tab", { name: "간편 탐색" })).toHaveAttribute("aria-selected", "true");
});

test("H02: completed fixture report, reversible archive, and no automatic resume", async ({ page, baseURL }) => {
  test.skip(before, "Capture only the original configuration for the baseline");
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot || !baseURL || path.resolve(dataRoot).startsWith(path.resolve("data/rextora"))) {
    throw new Error("Expected the isolated E2E store");
  }
  const login = await page.request.post("/api/rextora/auth/login", {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: baseURL },
  });
  expect(login.ok()).toBe(true);
  const ownerUserId = (await login.json()).data?.user?.userId;
  expect(ownerUserId).toBeTruthy();
  const rootDir = path.join(dataRoot, "strategy-search");
  const form = { ...createDefaultOperatorFormState(), searchName: "H02 격리 검증 · 보관 및 보고서" };
  const job = createStrategySearchJobApi(operatorFormToCreateBody(form), { rootDir, ownerUserId });
  markSearchJobRunning(job.id, { rootDir });
  markSearchJobCompleted(job.id, { rootDir });
  await page.goto(`/strategy-search/report?jobId=${job.id}`);
  await expect(page.getByTestId("ss-print-overview")).toBeVisible();
  await expect(page.getByTestId("ss-print-cost")).toBeVisible();
  await expect(page.getByRole("button", { name: "인쇄 / PDF 저장" })).toBeEnabled();
  if (process.env.REXTORA_H02_CAPTURE === "1") {
    await page.screenshot({ path: path.join(artifactRoot, "print-report-fixture.png") });
  }
  const impact = await page.request.get(`/api/rextora/strategy-search/${job.id}/deletion-impact`);
  expect(impact.ok()).toBe(true); // Read-only; no permanent deletion performed.
  await page.goto("/strategy-search");
  await page.getByRole("button", { name: /^탐색 이력/ }).click();
  const history = page.getByTestId("ss-v5-history-drawer");
  const row = history.locator(".hist-row").filter({ hasText: form.searchName });
  await expect(row).toBeVisible();
  const archiveResponse = page.waitForResponse((r) => r.url().endsWith(`/${job.id}/archive`));
  await row.getByRole("button", { name: "보관", exact: true }).click();
  expect((await archiveResponse).ok()).toBe(true);
  await history.getByRole("button", { name: "보관함" }).click();
  const restoreResponse = page.waitForResponse((r) => r.url().endsWith(`/${job.id}/restore`));
  await row.getByRole("button", { name: "복원", exact: true }).click();
  expect((await restoreResponse).ok()).toBe(true);
  await expect(row).toHaveCount(0);
  const detail = await page.request.get(`/api/rextora/strategy-search/${job.id}`);
  expect((await detail.json()).data).toMatchObject({ status: "completed", executionActive: false });
});

test("H02: delayed missing response cannot erase the newly selected job; unknown counters stay unknown", async ({ page }) => {
  test.skip(before, "Regression assertions apply to the H02 build");
  await loginAsE2eCeo(page);
  const first = "search_h02_delayed";
  const second = "search_h02_unknown";
  const now = "2026-12-16T09:00:00.000Z";
  const jobs = [first, second].map((id, index) => ({
    id, status: "paused", executionActive: false, createdAt: now, updatedAt: now,
    searchName: index === 0 ? "이전 응답" : "격리 픽스처 · 집계 미확인",
    symbols: ["BTCUSDT"], timeframe: "15m",
  }));
  let finishOld!: () => void;
  let oldStarted!: () => void;
  const delay = new Promise<void>((resolve) => { finishOld = resolve; });
  const started = new Promise<void>((resolve) => { oldStarted = resolve; });
  await page.route("**/api/rextora/strategy-search**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const ok = (data: unknown) => route.fulfill({ json: { ok: true, data, error: null } });
    if (p.endsWith("/strategy-search")) return ok(jobs);
    if (p.endsWith(`/${first}`)) {
      oldStarted();
      await delay;
      return route.fulfill({ status: 404, json: { ok: false, error: { code: "JOB_NOT_FOUND" } } });
    }
    if (p.endsWith(`/${second}`)) return ok({
      ...jobs[1], config: { symbols: ["BTCUSDT"], timeframe: "15m" },
      checkpoint: null, recentActivityEvents: [], statistics: null,
    });
    if (p.endsWith("/trials")) return route.fulfill({ status: 503, json: { ok: false } });
    return route.continue();
  });
  await page.goto("/strategy-search");
  const select = page.getByTestId("ss-recent-job-select");
  await select.selectOption(first);
  await started;
  try {
    await select.selectOption(second);
    const terminal = page.getByTestId("ss-v5-terminal");
    await expect(terminal.getByRole("heading", { name: /집계 미확인/ })).toBeVisible();
    const oldResponse = page.waitForResponse((r) => r.url().endsWith(`/${first}`) && r.status() === 404);
    finishOld();
    await oldResponse;
    await expect(select).toHaveValue(second);
    await expect(terminal.locator(".kpi-val")).toHaveText(["—", "—", "—"]);
    await expect(terminal.locator(".exec-stage-sentence")).toContainText("평가 건수 미확인");
    const core = await page.getByTestId("ss-v5-engine-core").boundingBox();
    expect(core?.width).toBeGreaterThanOrEqual(100);
    expect(core?.width).toBeLessThanOrEqual(144);
    await expect(page.getByTestId("ss-v5-scatter-empty")).toBeVisible();
    if (process.env.REXTORA_H02_CAPTURE === "1") {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.screenshot({ path: path.join(artifactRoot, "paused-empty-fixture-1440x900.png") });
    }
  } finally {
    finishOld();
  }
});

test("H02: bounded isolated worker run and completion survive refresh", async ({ browser, baseURL }) => {
  test.skip(before || process.env.REXTORA_H02_WORKER !== "1", "Explicit opt-in for a bounded historical-data run");
  test.setTimeout(160_000);
  const captureMotion = process.env.REXTORA_H02_WORKER_MOTION === "1";
  const capturePrefix = captureMotion ? "worker-motion-final" : "worker";
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: artifactRoot, size: { width: 1440, height: 900 } },
  });
  const page = await context.newPage();
  const video = page.video();
  let jobId: string | undefined;
  try {
    await loginAsE2eCeo(page, baseURL);
    const form = createDefaultOperatorFormState();
    const to = new Date(Date.now() - 14 * 86_400_000);
    const from = new Date(to.getTime() - 7 * 86_400_000);
    form.periodPreset = "custom";
    form.availableFromDate = from.toISOString().slice(0, 10);
    form.availableToDate = to.toISOString().slice(0, 10);
    form.depthProfile = "fast";
    form.qualificationProfile = "balanced";
    form.searchName = captureMotion
      ? "H02 격리 작업 · 모션 검증 전용"
      : "H02 격리 작업 · 역사 데이터 3회 실험";
    form.candidateBudgetOverride = captureMotion ? "1024" : "3";
    form.maxExperimentsOverride = form.candidateBudgetOverride;
    form.maxRuntimeMinutesOverride = captureMotion ? "1.25" : "1";
    form.stressEnabled = false;
    form.jitterEnabled = false;
    const created = await page.request.post("/api/rextora/strategy-search", {
      data: operatorFormToCreateBody(form),
      headers: { "Idempotency-Key": "h02-isolated-bounded-worker" },
    });
    expect(created.status(), await created.text()).toBe(201);
    jobId = (await created.json()).data.id as string;
    const jobPath = `/api/rextora/strategy-search/${jobId}`;
    const start = await page.request.post(`${jobPath}/start`);
    expect(start.ok(), await start.text()).toBe(true);
    await page.goto(`/strategy-search?jobId=${jobId}`);
    await expect(page.getByTestId("ss-v5-terminal")).toBeVisible();
    await page.screenshot({ path: path.join(artifactRoot, `${capturePrefix}-initial-1440x900.png`) });
    let finalStatus = "";
    await expect.poll(async () => {
      const response = await page.request.get(jobPath);
      finalStatus = response.ok() ? (await response.json()).data?.status : `HTTP ${response.status()}`;
      return finalStatus;
    }, { timeout: 95_000, intervals: [1000, 2000, 3000] }).toMatch(/^(completed|failed|paused|interrupted)$/);
    await page.reload();
    await expect(page.getByTestId("ss-v5-terminal")).toBeVisible();
    await page.screenshot({ path: path.join(artifactRoot, `${capturePrefix}-${finalStatus}-1440x900.png`) });
    expect(finalStatus).toBe("completed");
    await page.getByRole("tab", { name: "정량 곡선 · 분포" }).click();
    await expect(page.getByRole("heading", { name: "후보 평가 퍼널 & 탈락 사유" })).toBeVisible();
    await page.screenshot({ path: path.join(artifactRoot, `${capturePrefix}-financial-1440x900.png`) });
    await page.getByRole("tab", { name: "재무 · 강건성 검증" }).click();
    await expect(page.getByText("1. 분리 기간 검증 (Holdout)")).toBeVisible();
    const trials = await page.request.get(`${jobPath}/trials`);
    const trialPage = (await trials.json()).data;
    expect(trialPage.jobId).toBe(jobId);
    if (captureMotion) {
      expect(trialPage.total).toBeGreaterThan(0);
      expect(trialPage.total).toBeLessThanOrEqual(1024);
    } else {
      expect(trialPage.total).toBe(3);
    }
  } finally {
    await context.close();
    await video?.saveAs(path.join(artifactRoot, `isolated-${capturePrefix}-run.webm`));
  }
});

test("H02: recovery list previews five and opens a chosen interrupted job without resuming", async ({ page }) => {
  test.skip(before, "Recovery list is an H02 behavior");
  await loginAsE2eCeo(page);
  const date = "2026-12-16T09:00:00.000Z";
  const jobs = Array.from({ length: 7 }, (_, index) => ({
    id: `search_h02_recovery_${index}`,
    status: "interrupted",
    searchName: `격리 복구 작업 ${index + 1}`,
    executionActive: false,
    createdAt: date,
    updatedAt: date,
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    completedIterations: 1,
    recoveryBlocker: index === 6 ? "격리 체크포인트 없음" : null,
  }));
  let resumeRequests = 0;
  await page.route("**/api/rextora/strategy-search**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const ok = (data: unknown) => route.fulfill({ json: { ok: true, data, error: null } });
    if (p.endsWith("/strategy-search")) return ok(jobs);
    if (p.endsWith("/resume")) {
      resumeRequests += 1;
      return route.fulfill({ status: 409, json: { ok: false } });
    }
    const job = jobs.find(({ id }) => p.endsWith(`/${id}`));
    if (job) return ok({ ...job, config: { symbols: job.symbols, timeframe: job.timeframe } });
    if (p.endsWith("/trials")) return ok({ jobId: jobs[6]!.id, trials: [] });
    return route.continue();
  });
  await page.goto("/strategy-search");
  await page.getByText("복구 필요 7건 · 목록 열기", { exact: true }).click();
  const rows = page.getByTestId("ss-recovery-list").locator("li");
  await expect(rows).toHaveCount(5);
  await page.getByTestId("ss-recovery-expand-all").click();
  await expect(rows).toHaveCount(7);
  await expect(page.getByTestId(`ss-recovery-resume-${jobs[6]!.id}`)).toHaveCount(0);
  await page.getByTestId(`ss-recovery-open-${jobs[6]!.id}`).click();
  await expect(page.getByTestId("ss-v5-terminal").getByRole("heading", { name: jobs[6]!.searchName })).toBeVisible();
  expect(resumeRequests).toBe(0);
});

test("H02: record actual mobile guided interactions and verify reduced motion", async ({ browser, baseURL }) => {
  test.skip(before || process.env.REXTORA_H02_CAPTURE !== "1", "Evidence capture opt-in");
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    recordVideo: { dir: artifactRoot, size: { width: 390, height: 844 } },
  });
  const page = await context.newPage();
  const video = page.video();
  try {
    await loginAsE2eCeo(page, baseURL);
    await page.goto("/strategy-search");
    const select = page.getByTestId("ss-v5-symbol-search");
    await select.fill("ETH");
    await page.locator('[data-sym="ETHUSDT"]').click();
    await expect(page.locator('[data-sym="ETHUSDT"]')).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("ss-guided-next").click();
    const replay = page.getByRole("button", { name: "다시 재생" });
    await replay.click();
    await expect(page.getByTestId("ss-v5-stage2-canvas")).toBeVisible();
    // Record one native-speed three-second educational replay before navigating.
    await page.waitForTimeout(3100);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(() => page.locator(".config-left").evaluate((element) =>
      Number.parseFloat(getComputedStyle(element).animationDuration),
    )).toBeLessThan(0.01);
    await page.getByTestId("ss-guided-next").click();
    await expect(page.getByText("확인된 데이터 기간")).toBeVisible();
    await page.getByTestId("ss-guided-next").click();
    await expect(page.getByTestId("ss-v5-mdd-slider")).toBeVisible();
    await page.getByTestId("ss-v5-mdd-slider").press("ArrowRight");
    await page.getByTestId("ss-guided-next").click();
    await expect(page.getByTestId("ss-create-submit")).toBeVisible();
  } finally {
    await context.close();
    await video?.saveAs(path.join(artifactRoot, "guided-mobile-interactions.webm"));
  }
});
