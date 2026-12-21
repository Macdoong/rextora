import path from "node:path";
import { expect, test } from "@playwright/test";
import { buildSearchPlanDraft } from "../../src/lib/rextora/agent/searchPlanDraft";
import { getUserByUsername } from "../../src/lib/rextora/auth/userStore";
import { createStrategySearchJobApi } from "../../src/lib/rextora/strategySearch/jobApiService";
import { markSearchJobCompleted, markSearchJobRunning, saveSearchTrial } from "../../src/lib/rextora/strategySearch/jobStore";
import { getSearchPlan, saveSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import type { StrategySearchTrial } from "../../src/lib/rextora/strategySearch/types";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("persisted Results evidence remains authoritative in the customer Compare route", async ({ page }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  const isolatedRoot = path.resolve(dataRoot);
  const productionRoot = path.resolve(process.cwd(), "data/rextora");
  expect(isolatedRoot).not.toBe(productionRoot);
  process.env.REXTORA_DATA_DIR = isolatedRoot;
  process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(isolatedRoot, "strategy-search");

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const owner = getUserByUsername(E2E_CEO_USERNAME);
  expect(owner?.userId).toBeTruthy();

  const searchRoot = path.join(isolatedRoot, "strategy-search");
  const fromOpenTime = Date.UTC(2024, 0, 1);
  const toOpenTime = Date.UTC(2024, 11, 31);
  const pairs = [
    { name: "[E2E 격리] BTC 비교 근거 A", returnValue: 0.12, mdd: 0.08, trades: 24 },
    { name: "[E2E 격리] BTC 비교 근거 B", returnValue: 0.05, mdd: 0.11, trades: 19 },
  ];
  const jobs = pairs.map((pair, index) => {
    const objective = "BTCUSDT 15분봉의 저장 결과 비교 검증";
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });
    const body = draft.createBody as Record<string, any>;
    body.symbols = ["BTCUSDT"];
    body.evaluationWindows = [{
      id: `compare-window-${index}`,
      label: "2024 평가 구간",
      fromOpenTime,
      toOpenTime,
      requiredForPass: true,
    }];
    body.dataRef = { source: "binance_historical", availableFrom: fromOpenTime, availableTo: toOpenTime };
    body.operatorPlan.searchName = pair.name;
    body.operatorPlan.candidateBudget = 1;
    body.operatorPlan.maxExperiments = 1;
    body.operatorPlan.stageBatchSize = 1;
    body.operatorPlan.maxRuntimeMs = 60_000;

    const job = createStrategySearchJobApi(body, {
      rootDir: searchRoot,
      ownerUserId: owner!.userId,
      researchObjectiveKo: objective,
    });
    const plan = getSearchPlan(job.id, { rootDir: searchRoot });
    expect(plan).toBeTruthy();
    const paramsHash = `e2e-compare-result-${index}`;
    saveSearchPlan(job.id, {
      ...plan!,
      globalSeenHashes: [paramsHash],
      uniqueEvaluatedCount: 1,
      candidateBudgetUsed: 1,
      qualifiedHashes: [paramsHash],
    }, { rootDir: searchRoot });
    const trial: StrategySearchTrial = {
      jobId: job.id,
      iteration: 1,
      candidateId: `compare-candidate-${index}`,
      params: {
        ema_fast: 12 + index,
        ema_mid: 48,
        ema_slow: 96,
        rsi_period: 14,
        sl_atr_mult: 1.5,
        tp_atr_mult: 2.5,
        vol_ratio_min: 1.1,
        pullback_max_dist: 0.02,
      },
      paramsHash,
      generatorType: "random",
      parentCandidateIds: [],
      score: 0.8 - index * 0.1,
      passed: true,
      failureReasons: [],
      windowResults: [{
        symbol: "BTCUSDT",
        windowId: `compare-window-${index}`,
        windowLabel: "2024 평가 구간",
        requestedFrom: fromOpenTime,
        requestedTo: toOpenTime,
        requiredForPass: true,
        totalReturn: pair.returnValue,
        mdd: pair.mdd,
        trades: pair.trades,
        profitFactor: 1.3,
        winRate: 0.55,
      }],
      costStressResults: [],
      jitterResults: [],
      durationMs: 100 + index,
      createdAt: new Date().toISOString(),
    };
    saveSearchTrial(trial, { rootDir: searchRoot });
    markSearchJobRunning(job.id, { rootDir: searchRoot });
    markSearchJobCompleted(job.id, { rootDir: searchRoot });
    return { job, paramsHash, pair };
  });
  const [left, right] = jobs;
  expect(left && right).toBeTruthy();

  const summaryResponses = await Promise.all(jobs.map(({ job }) => page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(job.id)}/results-summary`,
  )));
  for (const response of summaryResponses) expect(response.ok(), await response.text()).toBe(true);
  const summaries = await Promise.all(summaryResponses.map((response) => response.json())) as Array<{
    data?: {
      counts?: { evaluatedStrategies?: number; uniqueQualifiedStrategies?: number; stageFinalRecommendable?: number };
      representatives?: Array<{ paramsHash?: string }>;
    };
  }>;
  for (const [index, summary] of summaries.entries()) {
    expect(summary.data?.counts?.evaluatedStrategies, JSON.stringify(summary)).toBe(1);
    expect(summary.data?.representatives?.some((candidate) => candidate.paramsHash === jobs[index]!.paramsHash), JSON.stringify(summary)).toBe(true);
  }

  await page.goto(`/results?jobId=${encodeURIComponent(left!.job.id)}`);
  await expect(page.getByTestId("current-research-outcome")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("nav-results-raw-candidates").click();
  await page.getByRole("button", { name: "전체 후보 보기" }).click();
  if(process.env.REXTORA_BENCHMARK_FOLDER==="v5-integration-02"){
    for(const [width,height] of [[1920,1080],[390,844],[768,1024],[1440,900]]){
      await page.setViewportSize({width,height});
      await page.waitForTimeout(300);
      await page.screenshot({path:`test-results/v5-integration-02/saved-results-${width}x${height}.png`});
    }
  }
  const candidateRow = page.getByTestId("research-row-1");
  await expect(candidateRow).toBeVisible();
  await candidateRow.getByRole("button", { name: "상세" }).click();
  await expect(page.getByTestId("candidate-market-results-1")).toContainText("12.00%");

  await page.goto(
    `/strategy-search/compare?left=${encodeURIComponent(left!.job.id)}&right=${encodeURIComponent(right!.job.id)}`,
  );
  await expect(page.getByTestId("ss-compare-loaded")).toBeVisible({ timeout: 15_000 });
  const leftCard = page.locator(".ss-compare-target").nth(0);
  const rightCard = page.locator(".ss-compare-target").nth(1);
  await expect(leftCard).toContainText(left!.pair.name);
  await expect(rightCard).toContainText(right!.pair.name);
  await expect(page.getByTestId("ss-compare-count").locator("svg")).toHaveAttribute(
    "aria-label",
    "평가한 전략 수. 기준 1, 비교 1",
  );
  await expect(page.getByTestId("ss-compare-pass-rate")).toBeVisible();
  await expect(page.getByTestId("ss-compare-final-rate").locator("svg")).toHaveAttribute(
    "aria-label",
    "최종 적격률. 기준 0.0%, 비교 0.0%. 0에서 100퍼센트 고정 척도",
  );
  const finalEligibleMetric = leftCard.locator(".ss-compare-target__summary-metrics > span").nth(2);
  await expect(finalEligibleMetric).toContainText("최종 적격");
  await expect(finalEligibleMetric).toContainText("0.0%");
  await expect(page.getByTestId("ss-compare-period")).toContainText("2024. 1. 1.");
  await expect(page.getByTestId("ss-compare-period")).toContainText("2024. 12. 31.");
});
