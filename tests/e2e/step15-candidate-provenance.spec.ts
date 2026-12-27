import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { createUser } from "../../src/lib/rextora/auth/userStore";
import {
  createStrategySearchJobApi,
  markSearchJobCompleted,
  markSearchJobRunning,
  saveSearchTrial,
} from "../../src/lib/rextora/strategySearch";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../../components/rextora/strategySearch/formDefaults";
import { createEmptySearchPlan, saveSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { buildAndPersistResearchResultsProjection } from "../../src/lib/rextora/strategySearch/researchResultsSummary";
import { ENGINE_COST_MODEL_SAFE, GROUP_SAFE } from "../../src/lib/rextora/strategySearch/researchEvaluationIdentity";
import type { StrategySearchTrial } from "../../src/lib/rextora/strategySearch/types";

test("AI Candidates renders an owner-scoped canonical fixture and truthful aggregate state", async ({ page, browser }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot || path.resolve(dataRoot) === path.resolve(process.cwd(), "data/rextora")) {
    throw new Error("Step 15 browser acceptance requires an isolated disposable E2E data root");
  }

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: Array<{ url: string; error: string | null }> = [];
  const apiStatuses: number[] = [];
  const candidateRequests: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("requestfailed", (request) => failedRequests.push({
    url: request.url(),
    error: request.failure()?.errorText ?? null,
  }));
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.pathname.startsWith("/api/rextora/")) apiStatuses.push(response.status());
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/rextora/strategy-search" && url.searchParams.get("readOnlyPage") === "1") {
      candidateRequests.push("jobs");
    }
    if (/\/api\/rextora\/strategy-search\/[^/]+\/results-summary$/.test(url.pathname)) {
      candidateRequests.push("projection");
    }
    if (url.pathname === "/api/rextora/strategy-search/storage-summary") {
      candidateRequests.push("storage-summary");
    }
  });

  const ownerUsername = `step15_owner_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const ownerPassword = `isolated-${randomUUID().slice(0, 12)}-pass`;
  const owner = await createUser({ username: ownerUsername, displayName: "Step 15 isolated owner", role: "ceo", password: ownerPassword });
  const ownerLoginOrigin = "http://127.0.0.1:3100";
  const ownerLogin = await page.request.post(`${ownerLoginOrigin}/api/rextora/auth/login`, {
    data: { username: ownerUsername, password: ownerPassword },
    headers: { Origin: ownerLoginOrigin },
  });
  expect(ownerLogin.ok()).toBe(true);
  expect(owner).toBeTruthy();
  const searchRoot = path.join(dataRoot, "strategy-search");
  const createBody = operatorFormToCreateBody(createDefaultOperatorFormState());
  createBody.searchName = "[Step 15 isolated fixture] canonical candidate provenance";
  createBody.symbols = ["BTCUSDT"];
  createBody.timeframe = "15m";
  createBody.maxIterations = 1;
  const firstWindow = createBody.evaluationWindows[0];
  expect(firstWindow).toBeTruthy();
  createBody.evaluationWindows = [{ ...firstWindow!, id: "step15-canonical-window", requiredForPass: true }];

  const job = createStrategySearchJobApi(createBody, {
    rootDir: searchRoot,
    ownerUserId: owner!.userId,
  });
  const trial: StrategySearchTrial = {
    jobId: job.id,
    iteration: 0,
    candidateId: "candidate_step15_canonical_1",
    params: { ema_fast: 20, ema_slow: 80, sl_atr_mult: 1.5, tp_atr_mult: 2.5 },
    paramsHash: "step15-canonical-params-hash",
    generatorType: "random",
    parentCandidateIds: [],
    score: 1,
    passed: true,
    failureReasons: [],
    windowResults: [{
      windowId: "step15-canonical-window",
      symbol: "BTCUSDT",
      totalReturn: 1.201314,
      mdd: -0.083963,
      trades: 73,
      profitFactor: 2.9835,
      winRate: 0.6,
    }],
    costStressResults: [{ passed: true, multiplier: 1.5 }],
    jitterResults: [{ passed: true, sample: 1 }],
    durationMs: 5,
    createdAt: new Date("2024-01-01T00:00:00.000Z").toISOString(),
    engineCostModel: ENGINE_COST_MODEL_SAFE,
    rankingCompatibilityGroup: GROUP_SAFE,
    rankingEligible: true,
    promotionEligible: true,
  };
  markSearchJobRunning(job.id, { rootDir: searchRoot });
  saveSearchTrial(trial, { rootDir: searchRoot });
  const plan = createEmptySearchPlan({
    searchName: createBody.searchName,
    depthProfile: "standard",
    qualificationProfile: "balanced",
    qualifiedTarget: 1,
    stopWhenQualifiedTarget: false,
    candidateBudget: 1,
    stageBatchSize: 1,
    maxRuntimeMs: null,
    spaces: [{ id: "step15-fixture", labelKo: "격리 브라우저 fixture" }],
  });
  plan.uniqueEvaluatedCount = 1;
  plan.qualifiedHashes = [trial.paramsHash];
  saveSearchPlan(job.id, plan, { rootDir: searchRoot });
  markSearchJobCompleted(job.id, { rootDir: searchRoot });
  buildAndPersistResearchResultsProjection(job.id, { rootDir: searchRoot }, "complete", { persistTop10: true });

  const candidateLoadStarted = performance.now();
  await page.goto("/ai-candidates");
  const row = page.getByTestId("ai-research-candidates").locator("tbody tr").filter({ hasText: trial.candidateId });
  await expect(row).toBeVisible();
  await expect(row).toContainText("BTCUSDT · 15m");
  await expect(row).toContainText("120.13%");
  await expect(row).toContainText("-8.40%");
  await expect(row).toContainText("2.98");
  await expect(row).toContainText("73");
  await expect(row).toContainText(job.id);
  await expect(row.locator("td").nth(8)).not.toBeEmpty();
  const candidateRenderMs = performance.now() - candidateLoadStarted;
  const candidateRequestCount = candidateRequests.length;
  expect(candidateRequests.slice(0, candidateRequestCount)).toEqual(["jobs", "projection"]);

  const secondUsername = `step15_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const secondPassword = `isolated-${randomUUID().slice(0, 12)}-pass`;
  createUser({ username: secondUsername, displayName: "Step 15 isolated second owner", role: "operator", password: secondPassword });
  const secondContext = await browser.newContext();
  try {
    const secondPage = await secondContext.newPage();
    const origin = "http://127.0.0.1:3100";
    const login = await secondPage.request.post(`${origin}/api/rextora/auth/login`, {
      data: { username: secondUsername, password: secondPassword },
      headers: { Origin: origin },
    });
    expect(login.ok()).toBe(true);
    const list = await secondPage.request.get(`${origin}/api/rextora/strategy-search?readOnlyPage=1&limit=40`);
    expect(list.ok()).toBe(true);
    expect(await list.text()).not.toContain(job.id);
    const hiddenProjection = await secondPage.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(job.id)}/results-summary`);
    expect(hiddenProjection.status()).toBe(404);
    await secondPage.goto("/ai-candidates");
    await expect(secondPage.getByText("저장된 연구 후보가 없습니다.")).toBeVisible();
  } finally {
    await secondContext.close();
  }

  const assetsLoadStarted = performance.now();
  await page.goto("/results");
  await page.getByTestId("nav-results-storage-summary").click();
  const assets = page.getByTestId("research-asset-counts");
  await expect(assets.getByTestId("research-asset-evaluated")).toHaveAttribute("data-state", "uncounted");
  await expect(assets.getByTestId("research-asset-basic-passed")).toHaveAttribute("data-state", "uncounted");
  await expect(assets.getByTestId("research-asset-recommendable")).toHaveAttribute("data-state", "uncounted");
  await expect(assets.getByTestId("research-asset-archives")).toHaveAttribute("data-state", "uncounted");
  const researchAssetsRenderMs = performance.now() - assetsLoadStarted;
  const assetRouteRequests = candidateRequests.slice(candidateRequestCount);

  expect(pageErrors).toEqual([]);
  const expectedNavigationAborts = failedRequests.filter(({ url, error }) => {
    try {
      const parsed = new URL(url);
      return error === "net::ERR_ABORTED" && (
        parsed.searchParams.has("_rsc") ||
        (/^\/api\/rextora\/strategy-search\/[^/]+\/results-summary$/.test(parsed.pathname))
      );
    } catch {
      return false;
    }
  });
  const unexpectedFailedRequests = failedRequests.filter((failure) => !expectedNavigationAborts.includes(failure));
  expect(unexpectedFailedRequests).toEqual([]);
  expect(consoleErrors).toEqual([]);
  console.info("STEP15_BROWSER_DIAGNOSTICS", JSON.stringify({
    apiResponses: apiStatuses.length,
    apiStatusCounts: apiStatuses.reduce<Record<string, number>>((counts, status) => ({ ...counts, [status]: (counts[String(status)] ?? 0) + 1 }), {}),
    candidateRequestCounts: candidateRequests.slice(0, candidateRequestCount).reduce<Record<string, number>>((counts, kind) => ({ ...counts, [kind]: (counts[kind] ?? 0) + 1 }), {}),
    candidateRenderMs: +candidateRenderMs.toFixed(1),
    assetRouteRequestCounts: assetRouteRequests.reduce<Record<string, number>>((counts, kind) => ({ ...counts, [kind]: (counts[kind] ?? 0) + 1 }), {}),
    researchAssetsRenderMs: +researchAssetsRenderMs.toFixed(1),
    consoleErrors: consoleErrors.length,
    pageErrors: pageErrors.length,
    failedRequests: failedRequests.length,
    expectedNavigationAborts: expectedNavigationAborts.length,
    unexpectedFailedRequests: unexpectedFailedRequests.length,
  }));
});
