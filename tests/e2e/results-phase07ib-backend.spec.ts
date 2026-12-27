import fs from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { AUTH_SESSION_COOKIE } from "../../src/lib/rextora/auth/authTypes";
import { createSession } from "../../src/lib/rextora/auth/sessionStore";
import { createUser } from "../../src/lib/rextora/auth/userStore";
import { createStrategy, ensureStrategyStore } from "../../src/lib/rextora/strategy/strategyStore";
import {
  createSearchJob,
  markSearchJobCancelled,
  markSearchJobCompleted,
  markSearchJobFailed,
  markSearchJobRunning,
  requestCancelSearchJob,
  saveSearchTrial,
  updateSearchCheckpoint,
  type StrategySearchConfig,
  type StrategySearchTrial,
} from "../../src/lib/rextora/strategySearch";
import { buildAndPersistResearchResultsProjection } from "../../src/lib/rextora/strategySearch/researchResultsSummary";
import { ensurePartialResearchResultsProjection } from "../../src/lib/rextora/strategySearch/resultsProjectionStore";

type FileSnapshot = { path: string; sha256: string; mtimeMs: number; size: number };
type ApiBody = {
  ok?: boolean;
  data?: {
    id?: string;
    jobId?: string;
    jobs?: Array<{ id: string }>;
    items?: Array<{ id: string }>;
    scanned?: number;
    resultsProjection?: { status?: string; fileCount?: number; bytesRead?: number; readOperations?: number };
    summary?: unknown;
    [key: string]: unknown;
  };
};

function createProjectedResultsFixture(dataRoot: string, ownerUserId: string) {
  const searchRoot = path.join(dataRoot, "strategy-search");
  const store = { rootDir: searchRoot, ownerUserId };
  const config: StrategySearchConfig = {
    searchVersion: "1",
    strategyTemplateId: "phase07j-results-projection-fixture",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    dataVersion: "isolated-fixture-v1",
    seed: 11,
    generatorType: "random",
    maxIterations: 2,
    parameterRanges: [
      { key: "ema_fast", min: 8, max: 20, step: 1, valueType: "integer" },
      { key: "ema_mid", min: 30, max: 60, step: 1, valueType: "integer" },
    ],
    evaluationWindows: [{ id: "fixture-window", label: "fixture", fromOpenTime: 1, toOpenTime: 2, requiredForPass: true }],
    passCriteria: { minTradeCount: 1, requireAllWindowsPass: true },
    costStress: { enabled: false, multipliers: [1] },
    jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
  };
  const job = createSearchJob(config, store);
  markSearchJobRunning(job.id, store);
  const trial: StrategySearchTrial = {
    jobId: job.id,
    iteration: 1,
    candidateId: "phase07j_fixture_candidate_1",
    params: { ema_fast: 12, ema_mid: 36, ema_slow: 96, rsi_period: 14, sl_atr_mult: 1.5, tp_atr_mult: 2.5, vol_ratio_min: 1.1, pullback_max_dist: 0.02 },
    paramsHash: "phase07j_fixture_params_hash_1",
    generatorType: "random",
    parentCandidateIds: [],
    score: 0.82,
    passed: true,
    failureReasons: [],
    windowResults: [{ windowId: "fixture-window", windowLabel: "fixture", requestedFrom: 1, requestedTo: 2, requiredForPass: true, symbol: "BTCUSDT", totalReturn: 0.184, mdd: -0.061, trades: 42, winRate: 0.59, profitFactor: 1.47, totalCost: 12 }],
    costStressResults: [],
    jitterResults: [],
    durationMs: 10,
    createdAt: new Date().toISOString(),
  };
  saveSearchTrial(trial, store);
  markSearchJobCompleted(job.id, store);
  buildAndPersistResearchResultsProjection(job.id, { rootDir: searchRoot }, "complete");
  return job;
}

function snapshot(directory: string): FileSnapshot[] {
  const output: FileSnapshot[] = [];
  const visit = (current: string) => {
    for (const item of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, item.name);
      if (item.isDirectory()) visit(fullPath);
      else if (item.isFile()) {
        try {
          const stat = fs.statSync(fullPath);
          output.push({
            path: path.relative(directory, fullPath),
            sha256: createHash("sha256").update(fs.readFileSync(fullPath)).digest("hex"),
            mtimeMs: stat.mtimeMs,
            size: stat.size,
          });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
    }
  };
  if (fs.existsSync(directory)) visit(directory);
  return output.sort((left, right) => left.path.localeCompare(right.path));
}

function fixtureCache(root: string, mode: "partial" | "complete" | "missing") {
  const file = path.join(root, "strategy-search", ".storage-summary-cache.json");
  if (mode === "missing") {
    fs.rmSync(file, { force: true });
    return;
  }
  const now = Date.now();
  const trials = {
    "search_fixture_storage": { mtimeMs: now - 86_400_000, files: 2_003_034, bytes: 1_565_541_511 },
  };
  const value = mode === "partial"
    ? { version: 1, trials }
    : {
        version: 1,
        trials,
        snapshot: {
          capturedAt: new Date(now).toISOString(),
          summary: {
            totalJobs: 12,
            activeJobs: 9,
            archivedJobs: 3,
            totalTrialFiles: 2_003_034,
            top10Files: 12,
            totalBytes: 1_565_541_511,
            inventoryComplete: true,
            rawTrialRetentionPolicy: "fixture policy",
          },
        },
      };
  fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  if (mode === "partial") {
    const historical = new Date(now - 86_400_000);
    fs.utimesSync(file, historical, historical);
  }
}

test("PHASE 07-I-B normal Results entry uses the actual bounded server reads", async ({ page, context, baseURL }, info) => {
  test.setTimeout(90_000);
  const origin = baseURL ?? "http://127.0.0.1:3120";
  const dataRoot = process.env.REXTORA_PHASE07IB_DATA_ROOT;
  const evidenceDir = process.env.REXTORA_PHASE07IB_EVIDENCE_DIR;
  const telemetryPath = process.env.REXTORA_PHASE07IB_TELEMETRY_FILE;
  if (!dataRoot || !evidenceDir || !telemetryPath) throw new Error("Isolated PHASE 07-I-B paths are required");
  fs.mkdirSync(evidenceDir, { recursive: true });
  fs.mkdirSync(path.join(dataRoot, "strategy-search", "jobs"), { recursive: true });
  fs.mkdirSync(path.join(dataRoot, "strategies"), { recursive: true });

  const owner = await createUser({
    username: `phase07ib_${randomUUID().slice(0, 10)}`,
    displayName: "격리 fixture 계정",
    role: "ceo",
    password: `fixture-${randomUUID()}-password`,
  });
  ensureStrategyStore();
  for (let position = 0; position < 39; position += 1) {
    createStrategy({
      name: `phase07ib-secondary-${String(position).padStart(2, "0")}`,
      timeframe: "15m",
      ownerUserId: owner.userId,
      description: "isolated fixture",
    });
  }
  const strategy = createStrategy({
    name: "fixture-stable-name",
    displayAlias: "격리 fixture 전략",
    timeframe: "15m",
    ownerUserId: owner.userId,
    description: "isolated fixture",
  });

  const projectedJob = createProjectedResultsFixture(dataRoot, owner.userId);
  const terminalStore = { rootDir: path.join(dataRoot, "strategy-search"), ownerUserId: owner.userId };
  const failedJob = createSearchJob(projectedJob.config, terminalStore);
  markSearchJobRunning(failedJob.id, terminalStore);
  markSearchJobFailed(failedJob.id, "isolated fixture failure", terminalStore);
  ensurePartialResearchResultsProjection(failedJob.id, terminalStore);
  const cancelledJob = createSearchJob(projectedJob.config, terminalStore);
  markSearchJobRunning(cancelledJob.id, terminalStore);
  requestCancelSearchJob(cancelledJob.id, terminalStore);
  markSearchJobCancelled(cancelledJob.id, terminalStore);
  ensurePartialResearchResultsProjection(cancelledJob.id, terminalStore);
  const staleJob = createProjectedResultsFixture(dataRoot, owner.userId);
  updateSearchCheckpoint(staleJob.id, staleJob.checkpoint, terminalStore);

  const ids = Array.from({ length: 800 }, () => `search_${randomUUID()}`);
  const createdAt = "2026-12-20T00:00:00.000Z";
  const indexRows = [
    {
      id: projectedJob.id,
      ownerUserId: owner.userId,
      status: "completed",
      strategyTemplateId: "phase07j-results-projection-fixture",
      generatorType: "random",
      createdAt: projectedJob.createdAt,
      updatedAt: projectedJob.updatedAt,
      completedIterations: 1,
      finishedAt: projectedJob.finishedAt,
    },
    ...ids.map((id, position) => {
    const ownerUserId = position % 5 === 0 ? `fixture-other-${position}` : owner.userId;
    const job = {
      id,
      ownerUserId,
      status: "completed",
      config: { strategyTemplateId: `fixture-search-${position}`, symbols: ["BTCUSDT"], timeframe: "15m" },
      checkpoint: {},
      createdAt,
      updatedAt: createdAt,
      startedAt: createdAt,
      finishedAt: createdAt,
      failureMessage: null,
    };
    fs.writeFileSync(path.join(dataRoot, "strategy-search", "jobs", `${id}.json`), JSON.stringify(job), { mode: 0o600 });
    const archived = position % 10 === 1;
    if (archived) {
      fs.writeFileSync(path.join(dataRoot, "strategy-search", "jobs", `${id}.archive.json`), JSON.stringify({
        jobId: id,
        archivedAt: "2026-12-21T00:00:00.000Z",
        reason: "isolated fixture",
        previousStatus: "completed",
        restoredAt: null,
      }), { mode: 0o600 });
    }
    return {
      id,
      ownerUserId,
      status: "completed",
      strategyTemplateId: `fixture-search-${position}`,
      generatorType: "evolutionary",
      createdAt,
      updatedAt: createdAt,
      completedIterations: 0,
      finishedAt: createdAt,
    };
    }),
  ];
  fs.writeFileSync(path.join(dataRoot, "strategy-search", "index.json"), JSON.stringify({
    version: 1,
    updatedAt: createdAt,
    jobs: indexRows,
  }), { mode: 0o600 });
  fixtureCache(dataRoot, "partial");

  const session = createSession(owner.userId);
  await context.addCookies([{
    name: AUTH_SESSION_COOKIE,
    value: session.token,
    url: origin,
    httpOnly: true,
    secure: false,
    sameSite: "Lax",
  }]);

  const browserRequests: Array<{ method: string; path: string; blocked?: string }> = [];
  const requestFailures: Array<{ path: string; error: string | null }> = [];
  const responseBodies: Array<{ path: string; status: number; data?: ApiBody["data"] }> = [];
  const runtimeErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/rextora/")) browserRequests.push({ method: request.method(), path: `${url.pathname}${url.search}` });
  });
  page.on("requestfailed", (request) => {
    const url = new URL(request.url());
    requestFailures.push({ path: `${url.pathname}${url.search}`, error: request.failure()?.errorText ?? null });
  });
  page.on("response", async (response) => {
    const url = new URL(response.url());
    if (!url.pathname.startsWith("/api/rextora/")) return;
    try {
      const json = await response.json() as ApiBody;
      responseBodies.push({ path: `${url.pathname}${url.search}`, status: response.status(), data: json.data });
    } catch {
      responseBodies.push({ path: `${url.pathname}${url.search}`, status: response.status() });
    }
  });
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });

  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const local = url.origin === origin && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
    if (!local || request.method() !== "GET") {
      browserRequests.push({ method: request.method(), path: `${url.origin}${url.pathname}${url.search}`, blocked: !local ? "external network" : "non-GET request" });
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });

  const fixtureBadge = async () => {
    await page.evaluate(() => {
      if (document.getElementById("phase07ib-fixture-badge")) return;
      const badge = document.createElement("div");
      badge.id = "phase07ib-fixture-badge";
      badge.textContent = "ISOLATED CLOUD FIXTURE · NOT ACTUAL MAC OPERATING DATA";
      Object.assign(badge.style, {
        position: "fixed", top: "6px", left: "50%", transform: "translateX(-50%)", zIndex: "2147483647",
        padding: "5px 8px", borderRadius: "8px", color: "#fff", background: "#7c2d12",
        border: "1px solid #fdba74", font: "600 10px sans-serif", pointerEvents: "none",
      });
      document.body.appendChild(badge);
    });
  };
  const capture = async (filename: string) => {
    await fixtureBadge();
    await page.screenshot({ path: path.join(evidenceDir, filename), fullPage: false, animations: "disabled" });
  };
  const safeFixtureIntegrity = async (before: FileSnapshot[]) => expect(snapshot(dataRoot)).toEqual(before);
  const initialStore = snapshot(dataRoot);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/results?tab=summary");
  await expect(page.getByTestId("results-workbench")).toBeVisible();
  await expect(page.getByTestId("current-research-outcome")).toBeVisible();
  await expect(page.getByTestId("read-only-results-list")).toHaveCount(0);
  await expect(page.getByTestId("ss-compare-entry")).toBeVisible();
  await expect(page.getByTestId("current-research-parent-loading")).toHaveCount(0);
  await expect(page.getByTestId("shell-context-bar").getByTestId("results-mode-not-loaded")).toBeVisible();
  await expect.poll(() => responseBodies.some((item) => item.path.includes("/api/rextora/strategy-search?readOnlyPage=1&limit=40"))).toBe(true);
  const firstPage = responseBodies.find((item) => item.path.includes("/api/rextora/strategy-search?readOnlyPage=1&limit=40"));
  expect(firstPage?.data?.jobs?.length).toBeGreaterThan(0);
  expect(firstPage?.data?.jobs?.length).toBeLessThanOrEqual(40);
  expect(firstPage?.data?.scanned).toBeLessThanOrEqual(40);
  expect(firstPage?.data?.jobs?.some((job) => job.id === ids[0])).toBe(false);
  const projectedSummaryRequests = browserRequests.filter((request) => request.path.includes(`/api/rextora/strategy-search/${projectedJob.id}/results-summary`));
  expect(projectedSummaryRequests.length).toBeGreaterThanOrEqual(1);
  expect(browserRequests.some((request) => request.path.includes("deletion-impact"))).toBe(false);
  expect(browserRequests.some((request) => request.path.includes("/api/rextora/agent/session"))).toBe(false);
  await capture("01-results-summary-desktop.png");
  const firstPageIndex = browserRequests.findIndex((request) => request.path.includes("strategy-search?readOnlyPage=1&limit=40"));
  await page.getByTestId("read-only-load-more").click();
  await expect.poll(() => browserRequests.filter((request) => request.path.includes("strategy-search?readOnlyPage=1&limit=40&cursor=")).length).toBe(1);
  expect(firstPageIndex).toBeGreaterThanOrEqual(0);
  const secondPage = browserRequests.find((request) => request.path.includes("strategy-search?readOnlyPage=1&limit=40&cursor="));
  expect(secondPage).toBeTruthy();

  const projectedResponsesBeforeJobNavigation = responseBodies.filter((item) =>
    item.path.includes(`/api/rextora/strategy-search/${projectedJob.id}/results-summary`) &&
    item.status === 200 &&
    item.data?.resultsProjection?.status === "complete",
  ).length;
  await page.goto(`/results?tab=summary&jobId=${encodeURIComponent(projectedJob.id)}`);
  await expect(page.getByTestId("current-research-outcome")).toBeVisible();
  await expect(page.getByTestId("results-projection-status")).toHaveCount(0);
  await expect.poll(() => responseBodies.some((item) => item.path.includes(`/api/rextora/strategy-search/${projectedJob.id}/results-summary`) && item.status === 200 && item.data?.resultsProjection?.status === "complete")).toBe(true);
  const projectedResponsesAtEntry = responseBodies.filter((item) => item.path.includes(`/api/rextora/strategy-search/${projectedJob.id}/results-summary`) && item.status === 200 && item.data?.resultsProjection?.status === "complete").length;
  expect(projectedResponsesAtEntry - projectedResponsesBeforeJobNavigation).toBe(1);
  await expect(page.getByRole("combobox", { name: "연구 기록" })).toHaveValue(projectedJob.id);
  await capture("15-results-summary-projection-desktop.png");
  await page.getByTestId("nav-results-raw-candidates").click();
  await expect(page.getByTestId("results-candidate-comparison-details")).toBeVisible();
  await expect(page.getByTestId("results-candidate-comparison-details")).toContainText("18.40%");
  await expect(page.getByTestId("results-candidate-comparison-details")).toContainText("42");
  await capture("16-results-comparison-projection-desktop.png");
  await page.getByTestId("nav-results-section-outcome").click();
  expect(responseBodies.filter((item) => item.path.includes(`/api/rextora/strategy-search/${projectedJob.id}/results-summary`) && item.status === 200 && item.data?.resultsProjection?.status === "complete").length).toBe(projectedResponsesAtEntry);
  await page.getByText("대표 후보 판단 및 검증 근거", { exact: true }).click();
  const detailedAnalysis = page.getByTestId("results-detailed-analysis");
  await expect(detailedAnalysis).toBeVisible();
  await detailedAnalysis.locator("summary").click();
  await expect(page.getByTestId("results-customer-evidence")).toBeVisible();
  await capture("17-results-summary-detail-desktop.png");
  expect(snapshot(dataRoot)).toEqual(initialStore);

  const projectionPath = path.join(dataRoot, "strategy-search", "jobs", `${projectedJob.id}.results-projection.json`);
  const projectionBytes = fs.readFileSync(projectionPath);
  const projectionStat = fs.statSync(projectionPath);
  const summaryRequestsBeforeRetry = browserRequests.filter((request) => request.path.includes(`/api/rextora/strategy-search/${projectedJob.id}/results-summary`)).length;
  const successfulSummaryResponsesBeforeRetry = responseBodies.filter((item) => item.path.includes(`/api/rextora/strategy-search/${projectedJob.id}/results-summary`) && item.status === 200 && item.data?.resultsProjection?.status === "complete").length;
  fs.writeFileSync(projectionPath, "{ invalid isolated projection");
  try {
    await page.goto(`/results?tab=summary&jobId=${encodeURIComponent(projectedJob.id)}`);
    await expect(page.getByTestId("current-research-error")).toContainText("projection");
    await expect.poll(() => responseBodies.some((item) => item.path.includes(`/api/rextora/strategy-search/${projectedJob.id}/results-summary`) && item.status === 422)).toBe(true);
  } finally {
    fs.writeFileSync(projectionPath, projectionBytes);
    fs.utimesSync(projectionPath, projectionStat.atime, projectionStat.mtime);
  }
  await page.getByTestId("current-research-retry").click();
  await expect(page.getByTestId("current-research-outcome")).toBeVisible();
  await expect.poll(() => responseBodies.filter((item) => item.path.includes(`/api/rextora/strategy-search/${projectedJob.id}/results-summary`) && item.status === 200 && item.data?.resultsProjection?.status === "complete").length).toBe(successfulSummaryResponsesBeforeRetry + 1);
  expect(browserRequests.filter((request) => request.path.includes(`/api/rextora/strategy-search/${projectedJob.id}/results-summary`)).length - summaryRequestsBeforeRetry).toBe(2);

  await page.goto(`/results?tab=summary&jobId=${encodeURIComponent(ids[1]!)}`);
  await expect(page.getByTestId("current-research-error")).toBeVisible();
  await expect(page.getByTestId("current-research-error")).toContainText("저장된 상세 분석 요약이 없습니다");
  await expect.poll(() => responseBodies.some((item) => item.path.includes(`/api/rextora/strategy-search/${ids[1]}/results-summary`) && item.status === 200 && item.data?.resultsProjection?.status === "unavailable")).toBe(true);
  await page.reload();
  await expect(page.getByTestId("current-research-error")).toBeVisible();
  expect(browserRequests.filter((request) => request.path.includes(`/api/rextora/strategy-search/${ids[1]}/results-summary`)).length).toBe(2);

  for (const terminalFixture of [
    { job: failedJob, screenshot: "18-results-failed-partial-desktop.png" },
    { job: cancelledJob, screenshot: "19-results-cancelled-partial-desktop.png" },
  ]) {
    await page.goto(`/results?tab=summary&jobId=${encodeURIComponent(terminalFixture.job.id)}`);
    await expect(page.getByTestId("current-research-error")).toContainText("부분 상태");
    await expect(page.getByTestId("current-research-error")).toContainText("완전한 요약으로 표시하지 않았습니다");
    expect(responseBodies.some((item) => item.path.includes(`/api/rextora/strategy-search/${terminalFixture.job.id}/results-summary`) && item.data?.resultsProjection?.status === "partial")).toBe(true);
    await capture(terminalFixture.screenshot);
  }
  await page.goto(`/results?tab=summary&jobId=${encodeURIComponent(staleJob.id)}`);
  await expect(page.getByTestId("results-projection-status")).toContainText("현재 탐색 기록보다 오래되었습니다");
  expect(responseBodies.some((item) => item.path.includes(`/api/rextora/strategy-search/${staleJob.id}/results-summary`) && item.data?.resultsProjection?.status === "stale")).toBe(true);
  await capture("20-results-stale-projection-desktop.png");

  await page.getByTestId("nav-results-storage-summary").click();
  await expect(page.getByTestId("storage-aggregate-status")).toBeVisible();
  await expect(page.getByTestId("storage-card-totalTrialFiles")).toContainText("2,003,034");
  await expect(page.getByTestId("storage-card-totalBytes")).toContainText("1.5 GiB");
  await capture("03-storage-historical-partial-desktop.png");
  const partialIntegrity = snapshot(dataRoot);
  await safeFixtureIntegrity(partialIntegrity);

  fixtureCache(dataRoot, "complete");
  const completeIntegrity = snapshot(dataRoot);
  await page.getByRole("button", { name: "저장 상태 조회" }).click();
  await expect(page.getByTestId("storage-aggregate-status")).toContainText("현재 검증 완료 집계");
  await capture("04-storage-complete-desktop.png");
  await safeFixtureIntegrity(completeIntegrity);

  fixtureCache(dataRoot, "missing");
  const missingIntegrity = snapshot(dataRoot);
  await page.getByRole("button", { name: "저장 상태 조회" }).click();
  await expect(page.getByTestId("storage-aggregate-status")).toHaveAttribute("data-state", "unavailable");
  await expect(page.getByTestId("storage-card-totalJobs")).toContainText("미확인");
  await capture("05-storage-unavailable-desktop.png");
  await safeFixtureIntegrity(missingIntegrity);

  await page.getByTestId("nav-results-section-library").click();
  await expect.poll(() => browserRequests.some((request) => request.path.includes("/api/rextora/strategies?readOnlyPage=1&limit=40"))).toBe(true);
  await page.getByTestId("library-search").fill("fixture-stable-name");
  await page.getByRole("button", { name: /fixture-stable-name/ }).click();
  await expect(page.getByTestId(`result-card-${strategy.id}`)).toBeVisible();
  await page.getByText("전략 설정과 연구 출처", { exact: true }).click();
  await expect(page.getByTestId("library-original-name")).toContainText("저장된 원래 이름: fixture-stable-name");
  await capture("06-strategy-vault-desktop.png");

  await page.getByTestId("nav-results-section-history").click();
  await expect(page.getByTestId("history-preview")).toBeVisible();
  await capture("07-history-desktop.png");
  await page.getByTestId("history-view-archived").click();
  await expect.poll(() => browserRequests.some((request) => request.path.includes("archivedOnly=true"))).toBe(true);
  await expect(page.getByTestId("history-archived-count-status")).toBeVisible();
  await expect(page.getByTestId("history-bulk-management")).toBeVisible();
  await capture("08-archived-history-desktop.png");
  expect(snapshot(dataRoot)).toEqual(missingIntegrity);

  fixtureCache(dataRoot, "partial");
  const laptopIntegrity = snapshot(dataRoot);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByTestId("nav-results-storage-summary").click();
  await expect(page.getByTestId("storage-card-totalBytes")).toContainText("1.5 GiB");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await capture("09-storage-laptop.png");
  await safeFixtureIntegrity(laptopIntegrity);

  const scrollChecks: Array<{ viewport: string; repetition: number; contentVisible: boolean; overlap: boolean; horizontalOverflow: boolean; content: DOMRect | null; assistant: DOMRect | null; scrollContainer: string }> = [];
  for (const viewport of [{ width: 390, height: 844 }, { width: 360, height: 800 }]) {
    await page.setViewportSize(viewport);
    await page.getByTestId("nav-results-storage-summary").click();
    await expect(page.getByTestId("storage-partial-subtotal")).toBeVisible();
    for (let repetition = 1; repetition <= 3; repetition += 1) {
      const measurement = await page.evaluate(async () => {
        const explanation = document.querySelector<HTMLElement>("[data-testid='storage-partial-subtotal']");
        const assistant = document.querySelector<HTMLElement>("[data-testid='global-agent-fab']");
        if (!explanation || !assistant) return { contentVisible: false, overlap: false, horizontalOverflow: true, content: null, assistant: null, scrollContainer: "missing" };
        const scroller = document.scrollingElement as HTMLElement | null;
        explanation.scrollIntoView({ block: "end", behavior: "instant" });
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        const contentRect = explanation.getBoundingClientRect();
        const assistantRect = assistant.getBoundingClientRect();
        const overlap = contentRect.left < assistantRect.right && contentRect.right > assistantRect.left && contentRect.top < assistantRect.bottom && contentRect.bottom > assistantRect.top;
        return {
          contentVisible: contentRect.top >= -1 && contentRect.bottom <= window.innerHeight + 1,
          overlap,
          horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
          content: { x: contentRect.x, y: contentRect.y, width: contentRect.width, height: contentRect.height } as DOMRect,
          assistant: { x: assistantRect.x, y: assistantRect.y, width: assistantRect.width, height: assistantRect.height } as DOMRect,
          scrollContainer: scroller ? `${scroller.tagName.toLowerCase()}${scroller.id ? `#${scroller.id}` : ""}` : "none",
        };
      });
      scrollChecks.push({ viewport: `${viewport.width}x${viewport.height}`, repetition, ...measurement });
      expect(measurement.contentVisible, `Storage explanation visible at ${viewport.width}x${viewport.height}, pass ${repetition}: ${JSON.stringify(measurement)}`).toBe(true);
      expect(measurement.overlap, `Storage explanation and assistant do not overlap at ${viewport.width}x${viewport.height}, pass ${repetition}`).toBe(false);
      expect(measurement.horizontalOverflow).toBe(false);
      await page.waitForTimeout(100);
    }
    await capture(viewport.width === 390 ? "10-storage-mobile-390x844.png" : "12-storage-mobile-360x800.png");
    await page.evaluate(() => document.querySelector("[data-testid='storage-partial-subtotal']")?.scrollIntoView({ block: "end", behavior: "instant" }));
    await capture(viewport.width === 390 ? "11-storage-mobile-390x844-scrolled.png" : "13-storage-mobile-360x800-scrolled.png");
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId("nav-results-section-library").click();
  await page.getByTestId("library-search").fill("fixture-stable-name");
  await page.getByRole("button", { name: /fixture-stable-name/ }).click();
  await expect(page.getByTestId(`result-card-${strategy.id}`)).toBeVisible();
  await capture("14-vault-mobile.png");

  await expect.poll(() => fs.existsSync(telemetryPath) && fs.statSync(telemetryPath).size > 0).toBe(true);
  const serverRequests = fs.readFileSync(telemetryPath, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
  const blocked = browserRequests.filter((request) => request.blocked);
  expect(blocked).toEqual([]);
  expect(browserRequests.every((request) => request.method === "GET")).toBe(true);
  expect(browserRequests.some((request) => request.path.includes("/api/rextora/auth/login"))).toBe(false);
  expect(browserRequests.some((request) => request.path.includes(`/api/rextora/strategy-search/${projectedJob.id}/results-summary`))).toBe(true);
  expect(browserRequests.some((request) => request.path.includes(`/api/rextora/strategy-search/${ids[1]}/results-summary`))).toBe(true);
  expect(browserRequests.some((request) => request.path.includes("deletion-impact"))).toBe(false);
  expect(browserRequests.some((request) => request.path.includes("readOnlyPage=1") && request.path.includes("cursor="))).toBe(true);
  expect(serverRequests.some((request) => String(request.path).includes("/api/rextora/strategy-search?readOnlyPage=1"))).toBe(true);
  expect(serverRequests.some((request) => String(request.path).includes("/api/rextora/strategies?readOnlyPage=1"))).toBe(true);
  expect(serverRequests.some((request) => String(request.path).includes("/api/rextora/strategy-search/storage-summary?readOnlyPage=1"))).toBe(true);
  expect(serverRequests.every((request) => request.filesystemWriteCount === 0 && request.filesystemDeleteCount === 0)).toBe(true);
  expect(serverRequests.every((request) => request.trialFileEnumerationCount === 0 && request.trialFileReadCount === 0)).toBe(true);
  expect(serverRequests.every((request) => request.indexFullReadCount === 0)).toBe(true);
  const projectedSummaryTelemetry = serverRequests.filter((request) => String(request.path).includes(`/api/rextora/strategy-search/${projectedJob.id}/results-summary`));
  expect(projectedSummaryTelemetry.length).toBe(4);
  expect(projectedSummaryTelemetry[0]?.resultsProjectionFileReadCount).toBe(1);
  expect(projectedSummaryTelemetry[0]?.trialFileReadCount).toBe(0);
  expect(projectedSummaryTelemetry[0]?.trialFileEnumerationCount).toBe(0);
  expect(projectedSummaryTelemetry[0]?.directoryEnumerationCount).toBe(0);
  expect(projectedSummaryTelemetry[0]?.filesystemWriteCount).toBe(0);
  expect(projectedSummaryTelemetry[0]?.filesystemDeleteCount).toBe(0);
  const firstStrategyPage = responseBodies.find((item) => item.path.includes("/api/rextora/strategies?readOnlyPage=1&limit=40"));
  expect(firstStrategyPage?.data?.items).toHaveLength(40);
  expect(firstStrategyPage?.data?.items?.some((item) => item.id === strategy.id)).toBe(true);
  const storageReads = serverRequests.filter((request) => String(request.path).includes("storage-summary?readOnlyPage=1"));
  expect(storageReads.length).toBeGreaterThan(0);
  expect(storageReads.every((request) => Number(request.storageCacheReadOperationCount) <= 1 && Number(request.storageCacheBytesRead) >= 0)).toBe(true);
  expect(storageReads.some((request) => Number(request.storageCacheReadOperationCount) === 1 && Number(request.storageCacheBytesRead) > 0)).toBe(true);
  expect(storageReads.some((request) => Number(request.storageCacheReadOperationCount) === 0 && Number(request.storageCacheBytesRead) === 0)).toBe(true);
  expect(runtimeErrors).toEqual([]);
  expect(consoleErrors.filter((error) => error.includes("status of 422 (Unprocessable Entity)")).length).toBe(1);
  expect(consoleErrors.filter((error) => !error.includes("status of 422 (Unprocessable Entity)"))).toEqual([]);

  const finalIntegrity = snapshot(dataRoot);
  expect(finalIntegrity).toEqual(laptopIntegrity);
  fs.writeFileSync(path.join(evidenceDir, "backend-browser-evidence.json"), JSON.stringify({
    badge: "ISOLATED CLOUD FIXTURE · NOT ACTUAL MAC OPERATING DATA",
    fixtureJobCount: ids.length,
    firstPageReturned: firstPage?.data?.jobs?.length ?? null,
    firstPageRecordsScanned: firstPage?.data?.scanned ?? null,
    firstPageIncludesForeignOwnerFixture: firstPage?.data?.jobs?.some((job) => job.id === ids[0]) ?? null,
    strategyFixtureId: strategy.id,
    projectedJobId: projectedJob.id,
    strategyPageReturned: firstStrategyPage?.data?.items?.length ?? null,
    browserRequests,
    requestFailures,
    responseBodies,
    serverRequests,
    runtimeErrors,
    consoleErrors,
    fixtureBeforeAfterIntegrity: { unchanged: true, fileCount: finalIntegrity.length },
    mobileScrollChecks: scrollChecks,
    externalAndMutationNetworkRequestsBlocked: blocked.length,
    interceptedSafeApiResponses: 0,
    loginApiCalls: browserRequests.filter((request) => request.path.includes("/api/rextora/auth/login")).length,
  }, null, 2));
});
