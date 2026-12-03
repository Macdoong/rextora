import path from "node:path";
import { expect, test } from "@playwright/test";
import { buildSearchPlanDraft } from "../../src/lib/rextora/agent/searchPlanDraft";
import { getUserByUsername } from "../../src/lib/rextora/auth/userStore";
import {
  createStrategySearchJobApi,
} from "../../src/lib/rextora/strategySearch/jobApiService";
import {
  markSearchJobCompleted,
  markSearchJobRunning,
  saveSearchTrial,
} from "../../src/lib/rextora/strategySearch/jobStore";
import { getSearchPlan, saveSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import type { StrategySearchTrial } from "../../src/lib/rextora/strategySearch/types";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("Results shows persisted per-market windows and pass requirements", async ({ page }) => {
  test.setTimeout(45_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(
    path.resolve(process.cwd(), "data/rextora"),
  );

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const owner = getUserByUsername(E2E_CEO_USERNAME);
  expect(owner?.userId).toBeTruthy();

  const rootDir = path.join(dataRoot, "strategy-search");
  const objective = "BTCUSDT 15분봉에서 시장별 후보를 검토해 주세요.";
  const draft = buildSearchPlanDraft({
    requestedSymbol: "BTCUSDT",
    requestedTimeframe: "15m",
    researchObjectiveKo: objective,
  });
  const body = draft.createBody as Record<string, any>;
  const fromOpenTime = Date.UTC(2024, 0, 1);
  const toOpenTime = Date.UTC(2024, 11, 31);
  body.symbols = ["BTCUSDT", "ETHUSDT"];
  body.evaluationWindows = [{
    id: "window-e2e",
    label: "2024 평가 구간",
    fromOpenTime,
    toOpenTime,
    requiredForPass: true,
  }];
  body.dataRef = {
    source: "binance_historical",
    availableFrom: fromOpenTime,
    availableTo: toOpenTime,
  };
  body.operatorPlan.searchName = "[E2E 격리] multi-market results evidence";
  body.operatorPlan.candidateBudget = 1;
  body.operatorPlan.maxExperiments = 1;
  body.operatorPlan.stageBatchSize = 1;
  body.operatorPlan.maxRuntimeMs = 60_000;

  const job = createStrategySearchJobApi(body, {
    rootDir,
    ownerUserId: owner!.userId,
    researchObjectiveKo: objective,
  });
  const plan = getSearchPlan(job.id, { rootDir });
  expect(plan).toBeTruthy();
  saveSearchPlan(job.id, {
    ...plan!,
    uniqueEvaluatedCount: 1,
    qualifiedHashes: ["e2e-multi-market-hash"],
  }, { rootDir });

  const trial: StrategySearchTrial = {
    jobId: job.id,
    iteration: 1,
    candidateId: "e2e-multi-market-candidate",
    params: {
      ema_fast: 12,
      ema_mid: 48,
      ema_slow: 96,
      rsi_period: 14,
      sl_atr_mult: 1.5,
      tp_atr_mult: 2.5,
      vol_ratio_min: 1.1,
      pullback_max_dist: 0.02,
    },
    paramsHash: "e2e-multi-market-hash",
    generatorType: "random",
    parentCandidateIds: [],
    score: 0.95,
    passed: true,
    failureReasons: [],
    windowResults: [
      {
        symbol: "BTCUSDT",
        windowId: "window-e2e",
        windowLabel: "2024 평가 구간",
        requestedFrom: fromOpenTime,
        requestedTo: toOpenTime,
        requiredForPass: true,
        totalReturn: 0.21,
        mdd: 0.08,
        trades: 24,
        profitFactor: 1.4,
        winRate: 0.58,
      },
      {
        symbol: "ETHUSDT",
        windowId: "window-e2e",
        windowLabel: "2024 평가 구간",
        requestedFrom: fromOpenTime,
        requestedTo: toOpenTime,
        requiredForPass: true,
        totalReturn: -0.04,
        mdd: 0.19,
        trades: 18,
        profitFactor: 0.9,
        winRate: 0.44,
      },
    ],
    costStressResults: [],
    jitterResults: [],
    durationMs: 25,
    createdAt: new Date().toISOString(),
  };
  saveSearchTrial(trial, { rootDir });
  markSearchJobRunning(job.id, { rootDir });
  markSearchJobCompleted(job.id, { rootDir });

  await page.goto(`/results?jobId=${encodeURIComponent(job.id)}`);
  await expect(page.getByTestId("multi-market-review-policy")).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByTestId("current-research-outcome"))
    .toContainText("BTCUSDT, ETHUSDT");

  const summaryResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(job.id)}/results-summary`,
  );
  expect(summaryResponse.ok()).toBe(true);
  const summaryEnvelope = await summaryResponse.json() as {
    data?: { representatives?: Array<{ marketResults?: Array<{ symbol?: string; requiredForPass?: boolean }> }> };
  };
  expect(summaryEnvelope.data?.representatives?.[0]?.marketResults).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ symbol: "BTCUSDT", requiredForPass: true }),
      expect.objectContaining({ symbol: "ETHUSDT", requiredForPass: true }),
    ]),
  );

  await page.getByTestId("nav-results-raw-candidates").click();
  await page.getByRole("button", { name: "전체 후보 보기" }).click();
  const row = page.getByTestId("research-row-1");
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "상세" }).click();
  const evidence = page.getByTestId("candidate-market-results-1");
  await expect(evidence).toBeVisible();
  await expect(evidence).toContainText("시장·평가 구간별 백테스트 결과");
  await expect(evidence).toContainText("BTCUSDT");
  await expect(evidence).toContainText("ETHUSDT");
  await expect(evidence).toContainText("필수");
  await expect(evidence).toContainText("21.00%");
  await expect(evidence).toContainText("-4.00%");
  await expect(page.getByTestId("multi-market-handoff-blocked")).toContainText(
    "시장을 하나 선택한 뒤 해당 시장 기준으로 다시 검증해야 합니다",
  );
});
