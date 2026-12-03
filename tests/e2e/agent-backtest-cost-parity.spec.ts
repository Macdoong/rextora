import { expect, test } from "@playwright/test";
import path from "node:path";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../../components/rextora/strategySearch/formDefaults";
import { CONTEXT_FALLBACK_PARAMS } from "../../src/lib/rextora/strategy/safeV44Params";
import { computeParamsHash } from "../../src/lib/rextora/strategy/strategyHash";
import { createStrategy } from "../../src/lib/rextora/strategy/strategyStore";
import { saveBacktestResult } from "../../src/lib/rextora/backtest/backtestStore";
import { createStrategySearchJobApi, markSearchJobCompleted, markSearchJobRunning, saveSearchTrial } from "../../src/lib/rextora/strategySearch";
import { saveJobExecutionProfile } from "../../src/lib/rextora/strategySearch/jobExecutionProfile";
import { ENGINE_COST_MODEL_SAFE, stampResearchEvaluation } from "../../src/lib/rextora/strategySearch/researchEvaluationIdentity";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

test("AI Desk visibly blocks a candidate whose persisted Backtest cost inputs differ", async ({ page }) => {
  test.setTimeout(120_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  const beforeOrders = snapshotPaperOrderLedger(dataRoot);
  const searchRoot = path.join(dataRoot, "strategy-search");
  process.env.REXTORA_DATA_DIR = dataRoot;
  process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
  process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
  process.env.REXTORA_BACKTESTS_DIR = path.join(dataRoot, "backtests");

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const createBody = operatorFormToCreateBody(createDefaultOperatorFormState());
  createBody.symbols = ["BTCUSDT"];
  createBody.timeframe = "15m";
  const job = createStrategySearchJobApi(createBody, {
    rootDir: searchRoot,
    ownerUserId: ownerUserId!,
    researchObjectiveKo: "격리 테스트: 동일 비용 가정으로 저장된 백테스트만 후보 검토에 연결합니다.",
  });
  const params = { ...CONTEXT_FALLBACK_PARAMS, ema_fast: 12, cost_guard_k: 4.5 };
  const paramsHash = computeParamsHash(params);
  const searchCost = {
    feeRate: 0.0004,
    slippageRate: 0.0002,
    fundingRate: 0.0001,
    applyFunding: true,
    applySpread: true,
    spreadRate: 0.0003,
  };
  const scoreWeights = {
    returnWeight: 1,
    mddWeight: 0.5,
    profitFactorWeight: 0.25,
    winRateWeight: 0.25,
    tradeAdequacyWeight: 0.25,
    negativeMonthWeight: 0.1,
    consistencyWeight: 0.1,
  };
  const jitterConfig = {
    enabled: false,
    sampleCount: 1,
    mutationScale: 0.1,
    seed: 1,
    minimumPassRate: 0,
    maximumScoreDropRatio: 1,
    parameterRanges: [],
  };
  saveJobExecutionProfile(job.id, {
    version: 1,
    balance: 10_000,
    baseCostConfig: searchCost,
    passPolicy: { thresholds: { minTradeCount: 1 } },
    scoreWeights,
    costStressScenarios: [],
    jitterConfig,
    dataRef: {
      availableFrom: job.analysisStartUtc,
      availableTo: job.analysisEndUtc,
      source: "preloaded",
    },
  }, { rootDir: searchRoot });
  const stamped = stampResearchEvaluation({
    params,
    paramsHash,
    cost: searchCost,
    symbols: job.symbols,
    timeframe: job.timeframe,
    windows: job.config.evaluationWindows,
    dataVersion: job.config.dataVersion,
    evaluationBalance: 10_000,
    passPolicy: { thresholds: { minTradeCount: 1 } },
    scoreWeights,
    costStressScenarios: [],
    jitterConfig,
  });
  saveSearchTrial({
    jobId: job.id,
    iteration: 0,
    candidateId: "isolated-cost-parity-candidate",
    params,
    paramsHash,
    generatorType: "random",
    parentCandidateIds: [],
    score: 1,
    passed: true,
    failureReasons: [],
    windowResults: job.config.evaluationWindows.map((window) => ({
      windowId: window.id,
      symbol: "BTCUSDT",
      totalReturn: 0.12,
      mdd: -0.04,
      trades: 40,
      winRate: 0.6,
      profitFactor: 1.5,
    })),
    costStressResults: [{ passed: true }],
    jitterResults: [{ passed: true }],
    durationMs: 1,
    createdAt: new Date().toISOString(),
    researchEvaluationIdentity: stamped.researchEvaluationIdentity,
    researchEvaluationHash: stamped.researchEvaluationHash,
    engineCostModel: ENGINE_COST_MODEL_SAFE,
  }, { rootDir: searchRoot });
  markSearchJobRunning(job.id, { rootDir: searchRoot });
  markSearchJobCompleted(job.id, { rootDir: searchRoot });

  const strategy = createStrategy({
    name: "[격리 E2E] 비용 일치 검토 후보",
    ownerUserId,
    description: `sourceResearchJobId=${job.id} sourceTrialIteration=0`,
    sourceParamsHash: paramsHash,
    params,
    timeframe: "15m",
  });
  saveBacktestResult({
    config: {
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      balance: 10_000,
      feeRate: searchCost.feeRate,
      slippageRate: searchCost.slippageRate,
      fundingRate: searchCost.fundingRate,
      applyFunding: searchCost.applyFunding,
      applySpread: false,
      spreadRate: searchCost.spreadRate,
      costStressMultipliers: [1],
      costGuardK: params.cost_guard_k,
    } as never,
    report: {
      strategyId: strategy.id,
      strategyHash: strategy.strategyHash,
      sourceParamsHash: paramsHash,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      dataSource: "binance",
      totalReturn: 0.12,
      mdd: -0.04,
      tradeCount: 40,
      profitFactor: 1.5,
      costs: { totalCostUsdt: 3.25 },
    } as never,
    trades: [],
    sourceType: "user_backtest_run",
    strategyId: strategy.id,
    strategyHash: strategy.strategyHash,
    sourceParamsHash: paramsHash,
    ownerUserId,
    status: "completed",
  });

  await page.goto(`/dashboard?jobId=${encodeURIComponent(job.id)}`);
  await page.getByTestId("global-agent-fab").click();
  const drawer = page.getByTestId("global-agent-drawer");
  const input = drawer.getByTestId("agent-input-textarea");
  await input.fill("이 탐색의 후보 검토 근거와 보류 사유를 설명해줘");
  await drawer.getByTestId("agent-input-send").click();
  const turn = drawer.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn.getByTestId("agent-conversational-answer")).toBeVisible({ timeout: 45_000 });
  await turn.getByText("상세 연구 보고서 보기").click();
  const reportBody = turn.getByTestId("agent-research-report-body");
  await expect(reportBody).toBeVisible();
  await expect(reportBody).toContainText("저장 백테스트의 거래 비용 가정이 탐색 실행과 일치함을 확인하지 못했습니다.");
  await expect(reportBody).toContainText("사용자 검토 기준 미충족");

  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(beforeOrders);
});
