import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { getUserByUsername } from "../../src/lib/rextora/auth/userStore";
import { isPathInsideProductionRextoraStore } from "../../src/lib/rextora/storage/testStoreGuard";
import { createStrategy, updateStrategyLastBacktest } from "../../src/lib/rextora/strategy/strategyStore";
import { saveBacktestResult } from "../../src/lib/rextora/backtest/backtestStore";
import { buildSearchPlanDraft } from "../../src/lib/rextora/agent/searchPlanDraft";
import { createStrategySearchJobApi } from "../../src/lib/rextora/strategySearch/jobApiService";
import { markSearchJobCompleted, markSearchJobRunning, saveSearchTrial } from "../../src/lib/rextora/strategySearch/jobStore";
import { getSearchPlan, saveSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import type { StrategySearchTrial } from "../../src/lib/rextora/strategySearch/types";
import type { BacktestConfig, BacktestReport } from "../../src/lib/rextora/backtest/backtestTypes";

test("isolated Results remaining management and navigation", async ({ page }, info) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(12_000);
  async function capture(name: string) {
    // Allow route transitions and drawer transforms to settle before evidence capture.
    await page.waitForTimeout(750);
    await page.evaluate(() => {
      for (let el = document.querySelector("h1"); el; el = el.parentElement) el.scrollTop = 0;
      window.scrollTo(0, 0);
    });
    await page.screenshot({ path: info.outputPath(name), animations: "disabled" });
  }
  const root = fs.realpathSync(process.env.REXTORA_E2E_DATA_ROOT ?? "");
  if (path.dirname(root) !== fs.realpathSync(os.tmpdir()) || !path.basename(root).startsWith("rextora-e2e-data-") ||
      isPathInsideProductionRextoraStore(root) || !fs.existsSync(path.join(root, ".rextora-e2e-data-root-owner"))) {
    throw new Error("Owned isolated E2E root required");
  }
  process.env.REXTORA_DATA_DIR = root;
  process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
  process.env.REXTORA_BACKTESTS_DIR = path.join(root, "backtests");
  process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(root, "strategy-search");
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(origin + "/api/rextora/auth/login", {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD }, headers: { Origin: origin },
  });
  expect(login.ok()).toBeTruthy();
  const owner = getUserByUsername(E2E_CEO_USERNAME)!.userId;
  const strategies = Array.from({ length: 6 }, (_, i) => createStrategy({
    name: `격리 관리 검증 ${i + 1}`, ownerUserId: owner, params: { ema_fast: 12 + i, ema_slow: 96 },
  }));
  const strategy = strategies[0]!;
  const config: BacktestConfig = {
    strategyId: strategy.id, symbols: ["BTCUSDT"], timeframe: "15m", fromOpenTime: 1704067200000,
    toOpenTime: 1735689600000, balance: 10000, feeRate: 0.0004, slippageRate: 0.0002,
    fundingRate: 0, applyFunding: false, applySpread: false, spreadRate: 0, costStressMultipliers: [1], costGuardK: 3,
  };
  const report: BacktestReport = {
    strategyName: strategy.name, strategyHash: strategy.strategyHash, strategyId: strategy.id, sourceStatus: "test",
    symbol: "BTCUSDT", symbols: ["BTCUSDT"], timeframe: "15m", fromDate: null, toDate: null,
    requestedFrom: null, requestedTo: null, actualFirstCandleTime: null, actualLastCandleTime: null,
    candleCount: 10, processedCandleCount: 10, dataSource: "synthetic-test", totalReturn: 0.01, mdd: -0.01,
    tradeCount: 1, winRate: 1, averageTrade: 0.01, profitFactor: 1, maxConsecutiveLosses: 0,
    feeImpact: 0, feeTotal: 0, slippageTotal: 0, fundingTotal: 0, spreadTotal: 0,
    costs: { fees: 0, slippage: 0, funding: 0, spread: 0, totalTradingCost: 0 }, monthlyReturns: [],
    negativeMonths: 0, startingBalance: 10000, endingBalance: 10100,
    validation: { paramsHashVerified: true, feesApplied: true, slippageApplied: true, fundingApplied: true, spreadApplied: true, noRealOrders: true },
  };
  const run = saveBacktestResult({ config, report, trades: [], strategyId: strategy.id,
    strategyHash: strategy.strategyHash, ownerUserId: owner });
  updateStrategyLastBacktest(strategy.id, { totalReturn: 0.01, mdd: -0.01, trades: 1, winRate: 1 });
  const searchRoot = path.join(root, "strategy-search");
  const jobs = ["기준", "비교"].map(label => {
    const draft = buildSearchPlanDraft({ requestedSymbol: "BTCUSDT", requestedTimeframe: "15m", researchObjectiveKo: "격리 이동 검증" });
    const body = draft.createBody as Record<string, any>;
    body.operatorPlan.searchName = `격리 ${label} 탐색`;
    body.evaluationWindows = [{ id: "fixture-window", label: "격리 검증", fromOpenTime: 1704067200000, toOpenTime: 1735689600000, requiredForPass: true }];
    body.dataRef = { source: "binance_historical", availableFrom: 1704067200000, availableTo: 1735689600000 };
    const job = createStrategySearchJobApi(body, { rootDir: searchRoot, ownerUserId: owner, researchObjectiveKo: "격리 이동 검증" });
    if (label === "기준") {
      const opts = { rootDir: searchRoot };
      const plan = getSearchPlan(job.id, opts)!;
      const hashes = ["fixture-a", "fixture-b"];
      saveSearchPlan(job.id, { ...plan, globalSeenHashes: hashes, qualifiedHashes: hashes, uniqueEvaluatedCount: 2, candidateBudgetUsed: 2 }, opts);
      hashes.forEach((hash, i) => {
        const equityCurve = Array.from({ length: 81 }, (_, n) => 100 * (1 + (0.12 - i * 0.04) * n / 80 + 0.018 * Math.sin(n * Math.PI / 8)));
        const trial: StrategySearchTrial = {
          jobId: job.id, iteration: i + 1, candidateId: hash, paramsHash: hash,
          params: { ema_fast: 12 + i, ema_mid: 48, ema_slow: 96, rsi_period: 14, sl_atr_mult: 1.5, tp_atr_mult: 2.5, vol_ratio_min: 1.1, pullback_max_dist: 0.02 },
          generatorType: "random", parentCandidateIds: [], score: 0.8 - i * 0.1, passed: true, failureReasons: [],
          windowResults: [{ symbol: "BTCUSDT", windowId: "fixture-window", totalReturn: 0.12 - i * 0.04, mdd: 0.04, trades: 24 + i * 7, profitFactor: 1.3, equityCurve } as StrategySearchTrial["windowResults"][number]],
          costStressResults: [], jitterResults: [], durationMs: 100, createdAt: new Date().toISOString(),
        };
        saveSearchTrial(trial, opts);
      });
    }
    markSearchJobRunning(job.id, { rootDir: searchRoot });
    markSearchJobCompleted(job.id, { rootDir: searchRoot });
    return job;
  });
  // Only a read-only synthetic session projection; no Paper or Live start request.
  await page.route("**/api/rextora/paper/session?active=1", route => route.fulfill({
    json: { ok: true, data: { active: { id: "paper_fixture", strategyId: strategy.id, status: "pending_approval" } } },
  }));
  await page.goto(`/results?jobId=${encodeURIComponent(jobs[0]!.id)}&tab=library`);
  await page.getByTestId("library-show-all-toggle").click();
  for (const item of strategies) {
    await expect(page.locator(".rx-master button").filter({ hasText: item.name })).toBeVisible(); // 56
  }
  await page.locator(".rx-master button").filter({ hasText: strategy.name }).click();
  await capture("library-desktop.png");
  const paperLink = page.getByRole("link", { name: "승인 대기 · 모의매매" });
  await expect(paperLink).toHaveAttribute("href", /paper-trading\?strategyId=.*sessionId=paper_fixture/);
  const [paperPage] = await Promise.all([
    page.context().waitForEvent("page"),
    paperLink.click({ modifiers: ["ControlOrMeta"] }),
  ]);
  await expect(paperPage).toHaveURL(/paper-trading\?strategyId=.*sessionId=paper_fixture/); // 65
  await paperPage.close();
  const card = page.getByTestId(`result-card-${strategy.id}`);
  await card.getByRole("button", { name: "더보기" }).click();
  await expect(page.getByTestId(`library-restore-alias-${strategy.id}`)).toBeHidden();
  await expect(page.getByTestId(`library-regenerate-name-${strategy.id}`)).toBeHidden();
  await page.getByTestId(`library-related-runs-${strategy.id}`).click();
  const runs = page.getByTestId(`library-runs-panel-${strategy.id}`);
  await expect(runs.locator("tbody tr")).toHaveCount(1);
  await runs.getByRole("button", { name: "삭제", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "삭제", exact: true }).click();
  await expect(runs.getByText("저장된 실행이 없습니다.")).toBeVisible(); // 63, isolated only
  expect((await page.request.get(`${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(run.id)}`)).status()).toBe(404);
  const victim = strategies[5]!;
  const showAll = page.getByTestId("library-show-all-toggle");
  if (await showAll.getAttribute("aria-expanded") === "false") await showAll.click();
  await page.locator(".rx-master button").filter({ hasText: victim.name }).click();
  await page.getByTestId(`result-card-${victim.id}`).getByRole("button", { name: "더보기" }).click();
  await page.route("**/api/rextora/strategies", async route => {
    const request = route.request();
    if (request.method() === "POST" && request.postDataJSON()?.action === "deletion_impact") {
      await route.fulfill({ status: 503, json: { ok: false } });
    } else {
      await route.continue();
    }
  });
  await page.getByTestId(`library-delete-${victim.id}`).click();
  await expect(page.getByText("삭제 영향을 확인하지 못했습니다. 다시 시도하세요.")).toBeVisible();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await page.unroute("**/api/rextora/strategies");
  await page.getByTestId(`result-card-${victim.id}`).getByRole("button", { name: "더보기" }).click();
  await page.getByTestId(`library-delete-${victim.id}`).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "삭제", exact: true }).click();
  await expect(page.locator(".rx-master button").filter({ hasText: victim.name })).toHaveCount(0); // 61
  await page.getByTestId("ss-compare-entry").click();
  await page.getByTestId("ss-compare-right").click();
  await page.getByTestId(`ss-compare-picker-row-${jobs[1]!.id}`).click();
  await expect(page.getByTestId("ss-compare-loaded")).toBeVisible(); // 48
  await capture("search-comparison-desktop.png");
  await page.goto(`/results?jobId=${encodeURIComponent(jobs[0]!.id)}&tab=summary`);
  await expect(page.locator("#results-section-outcome")).toBeVisible();
  await capture("summary-desktop.png");
  await page.getByTestId("nav-results-raw-candidates").click();
  await expect(page.getByTestId("results-raw-candidates")).toBeVisible();
  await capture("comparison-desktop.png");
  await page.getByRole("button", { name: "전략 상세", exact: true }).first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await capture("detail-desktop.png");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await capture("comparison-mobile.png");
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByTestId("nav-results-storage-summary").click();
  await expect(page.getByTestId("results-storage-summary")).toBeVisible();
  await expect(page.getByTestId("storage-summary-ready")).toBeVisible();
  await expect(page.getByTestId("raw-trial-cleanup")).toBeDisabled();
  await capture("storage-isolated-desktop.png");
  await page.goto(`/results?jobId=${encodeURIComponent(jobs[0]!.id)}&tab=history`);
  await expect(page.getByTestId("results-research-history")).toBeVisible();
  await expect(page.getByTestId(`history-row-${jobs[0]!.id}`)).toBeVisible();
  await capture("history-desktop.png");
  await page.getByTestId(`history-row-${jobs[0]!.id}`).locator("summary").click();
  const link = page.getByTestId(`open-strategy-search-${jobs[0]!.id}`);
  await expect(link).toHaveAttribute("href", `/strategy-search?jobId=${encodeURIComponent(jobs[0]!.id)}`);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/strategy-search\\?jobId=${jobs[0]!.id}`)); // 72
  await page.screenshot({ path: info.outputPath("history-to-search.png") });
});
