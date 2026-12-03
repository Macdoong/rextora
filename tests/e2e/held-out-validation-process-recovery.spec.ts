import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import { createUser } from "../../src/lib/rextora/auth/userStore";
import { generateSyntheticCandlesForRange } from "../../src/lib/rextora/data/ohlcvTypes";
import {
  createStrategySearchJobApi,
  resetSearchJobExecutionRegistryForTests,
  setDefaultSearchJobExecutionDepsForTests,
  setStrategySearchApiStoreOptionsForTests,
  startStrategySearchJobApi,
  waitForSearchJobExecution,
} from "../../src/lib/rextora/strategySearch";
import {
  getSearchJob,
  getSearchTrial,
} from "../../src/lib/rextora/strategySearch/jobStore";
import { getJobExecutionProfile } from "../../src/lib/rextora/strategySearch/jobExecutionProfile";
import { buildResearchResultsSummary } from "../../src/lib/rextora/strategySearch/researchResultsSummary";
import {
  getHeldOutValidationResult,
  runHeldOutValidation,
} from "../../src/lib/rextora/strategySearch/heldOutValidationService";
import {
  heldOutValidationArtifactPath,
  loadHeldOutValidationArtifact,
} from "../../src/lib/rextora/strategySearch/heldOutValidationStore";
import { computeParamsHash } from "../../src/lib/rextora/strategy/strategyHash";
import type { StrategySearchCompleteCandidateEvaluation } from "../../src/lib/rextora/strategySearch";
import type { EvaluateCompleteCandidateInput } from "../../src/lib/rextora/strategySearch";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const INTERVAL = 15 * 60_000;
const TRAIN_FROM = Date.UTC(2024, 0, 1);
const TRAIN_TO = Date.UTC(2024, 0, 2, 23, 45);
const HOLDOUT_FROM = Date.UTC(2024, 0, 3);
const HOLDOUT_TO = Date.UTC(2024, 0, 3, 23, 45);

async function findFreePort(): Promise<number> {
  const listener = net.createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("Could not allocate an E2E port");
  const port = address.port;
  await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
}

function createBody() {
  const body = operatorFormToCreateBody(createDefaultOperatorFormState());
  body.searchName = "[격리 E2E synthetic fixture] held-out restart identity";
  body.symbols = ["BTCUSDT"];
  body.timeframe = "15m";
  body.evaluationWindows = [{
    id: "restart-training-window",
    label: "Disposable training fixture",
    fromOpenTime: TRAIN_FROM,
    toOpenTime: TRAIN_TO,
    requiredForPass: true,
  }];
  body.dataRef = { source: "binance_historical", availableFrom: TRAIN_FROM, availableTo: HOLDOUT_TO };
  body.heldOutValidationWindow = { fromOpenTime: HOLDOUT_FROM, toOpenTime: HOLDOUT_TO };
  body.maxIterations = 1;
  body.operatorPlan = {
    ...body.operatorPlan!,
    candidateBudget: 1,
    maxExperiments: 1,
    stageBatchSize: 1,
    maxRuntimeMs: 60_000,
  };
  return body;
}

function evaluation(input: EvaluateCompleteCandidateInput): StrategySearchCompleteCandidateEvaluation {
  const baseEvaluation = {
    candidateId: input.candidate.candidateId,
    paramsHash: input.candidate.paramsHash,
    symbols: [...input.symbols],
    timeframe: input.timeframe,
    windows: input.windows.flatMap((window) => input.symbols.map((symbol) => ({
      window,
      symbol,
      timeframe: input.timeframe,
      candidateId: input.candidate.candidateId,
      paramsHash: input.candidate.paramsHash,
      metrics: {
        startingBalance: input.balance,
        endingBalance: input.balance * 1.1,
        totalReturn: 0.1,
        mdd: -0.01,
        trades: 20,
        winRate: 0.65,
        profitFactor: 1.5,
        monthlyReturns: [],
        negativeMonths: 0,
        feeTotal: 1,
        slippageTotal: 1,
      },
      tradeCount: 20,
      processedCandleCount: 96,
      firstProcessedOpenTime: window.requestedFrom,
      lastProcessedOpenTime: window.requestedTo,
      durationMs: 1,
    }))),
    costConfig: { ...input.baseCostConfig },
    startedAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
    durationMs: 1,
  };
  return {
    candidateId: input.candidate.candidateId,
    paramsHash: input.candidate.paramsHash,
    baseEvaluation,
    basePass: { passed: true, requiredWindowCount: 1, passedRequiredWindowCount: 1, failedRequiredWindowCount: 0, issues: [] },
    baseScore: {
      finalScore: 1,
      breakdown: {
        returnReward: 1, mddPenalty: 0, profitFactorReward: 0, winRateReward: 0,
        tradeAdequacy: 0, negativeMonthPenalty: 0, consistency: 0,
        weightedReturn: 1, weightedMdd: 0, weightedProfitFactor: 0,
        weightedWinRate: 0, weightedTradeAdequacy: 0, weightedNegativeMonth: 0,
        weightedConsistency: 0,
      },
      weights: input.scoreWeights,
      requiredWindowCount: 1,
    },
    costStressResults: input.costStressScenarios.map((scenario) => ({
      scenario,
      costConfig: input.baseCostConfig,
      evaluation: {} as any,
      pass: { passed: true } as any,
      score: { finalScore: 1 } as any,
      passed: true,
    })),
    costStressPassed: true,
    jitterResult: input.jitterConfig.enabled ? {
      enabled: true,
      jitterPassed: true,
      sampleCount: input.jitterConfig.sampleCount,
      passedSampleCount: input.jitterConfig.sampleCount,
      failedSampleCount: 0,
      passRate: 1,
      averageScore: 1,
      minimumScore: 1,
      maximumScore: 1,
      samples: Array.from({ length: input.jitterConfig.sampleCount }, (_, sampleIndex) => ({
        sampleIndex,
        paramsHash: computeParamsHash({
          ...input.candidate.params,
          ema_fast: Number(input.candidate.params.ema_fast ?? 1) + sampleIndex + 1,
        }),
        candidateId: input.candidate.candidateId,
        pass: { passed: true },
        score: { finalScore: 1 },
      })) as any,
      averageScoreDropRatio: 0,
      maximumObservedScoreDropRatio: 0,
      baseScore: 1,
    } : {
      enabled: false,
      jitterPassed: true,
      sampleCount: 0,
      passedSampleCount: 0,
      failedSampleCount: 0,
      passRate: 1,
      averageScore: null,
      minimumScore: null,
      maximumScore: null,
      samples: [],
      averageScoreDropRatio: null,
      maximumObservedScoreDropRatio: null,
      baseScore: 1,
    },
    finalPassed: true,
  };
}

test("persisted held-out identity and exposure survive an actual app process restart", async ({ page }) => {
  test.setTimeout(240_000);
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-heldout-process-recovery-"));
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  const searchRoot = path.join(dataRoot, "strategy-search");
  const port = await findFreePort();
  const origin = `http://127.0.0.1:${port}`;
  const envKeys = [
    "REXTORA_DATA_DIR",
    "REXTORA_STRATEGIES_DIR",
    "REXTORA_STRATEGY_SEARCH_DIR",
    "REXTORA_ORPHAN_AUTO_RESUME_LIMIT",
  ] as const;
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let server: ChildProcess | null = null;

  const stopServer = async () => {
    const current = server;
    if (!current || current.exitCode !== null || current.signalCode !== null) return;
    current.kill("SIGKILL");
    await new Promise<void>((resolve) => {
      if (current.exitCode !== null || current.signalCode !== null) return resolve();
      current.once("exit", () => resolve());
    });
    server = null;
  };

  const startServer = async () => {
    const nextBin = path.join(process.cwd(), "node_modules/next/dist/bin/next");
    server = spawn(process.execPath, [nextBin, "start", "-p", String(port)], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "production",
        REXTORA_DATA_DIR: dataRoot,
        REXTORA_STRATEGIES_DIR: path.join(dataRoot, "strategies"),
        REXTORA_STRATEGY_SEARCH_DIR: searchRoot,
        REXTORA_ORPHAN_AUTO_RESUME_LIMIT: "0",
        OPENAI_API_KEY: "",
        GEMINI_API_KEY: "",
        GOOGLE_API_KEY: "",
      },
      stdio: "ignore",
    });
    await expect.poll(async () => {
      if (!server || server.exitCode !== null || server.signalCode !== null) return false;
      try {
        return (await fetch(`${origin}/healthz`)).ok;
      } catch {
        return false;
      }
    }, { timeout: 30_000, intervals: [200, 500, 1_000] }).toBe(true);
  };

  try {
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
    process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
    process.env.REXTORA_ORPHAN_AUTO_RESUME_LIMIT = "0";
    fs.mkdirSync(path.join(dataRoot, "strategies"), { recursive: true });
    const user = await createUser({
      username: E2E_CEO_USERNAME,
      displayName: "격리 held-out 복구 시험 사용자",
      role: "ceo",
      password: E2E_CEO_PASSWORD,
    });

    setStrategySearchApiStoreOptionsForTests({ rootDir: searchRoot });
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir: searchRoot },
      preloadedCandlesByKey: {
        "BTCUSDT|restart-training-window": generateSyntheticCandlesForRange(TRAIN_FROM, TRAIN_TO, INTERVAL),
      },
      evaluate: async (input) => evaluation(input),
    });

    const createCompletedSearch = async () => {
      const created = createStrategySearchJobApi(createBody(), { ownerUserId: user.userId });
      startStrategySearchJobApi(created.id);
      await waitForSearchJobExecution(created.id);
      expect(getSearchJob(created.id, { rootDir: searchRoot })?.status).toBe("completed");
      const candidate = buildResearchResultsSummary(created.id, { rootDir: searchRoot }).top10
        .find((row) => row.finalRecommendable);
      expect(candidate, "synthetic fixture should create one final-recommendable candidate").toBeTruthy();
      return { jobId: created.id, candidate: candidate! };
    };

    // Create both jobs before the first validation exposes the shared interval.
    const first = await createCompletedSearch();
    const second = await createCompletedSearch();
    expect(first.jobId).not.toBe(second.jobId);
    const firstTrial = getSearchTrial(first.jobId, first.candidate.iteration, { rootDir: searchRoot });
    expect(firstTrial).toBeTruthy();
    const loadCandles = async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => ({
      candles: generateSyntheticCandlesForRange(fromOpenTime, toOpenTime, INTERVAL),
      source: "binance" as const,
      symbol: "BTCUSDT",
      timeframe: "15m" as const,
      intervalMs: INTERVAL,
      requestedFrom: new Date(fromOpenTime).toISOString(),
      requestedTo: new Date(toOpenTime).toISOString(),
      actualFirstCandleTime: new Date(fromOpenTime).toISOString(),
      actualLastCandleTime: new Date(toOpenTime).toISOString(),
      pagination: { pagesFetched: 1, expectedBars: 96, expectedPages: 1, safetyPages: 1, terminatedBy: "range_end" as const, explicitMaxCandles: null },
    });
    const holdoutEvaluator = async (input: any) => ({
      candidateId: input.candidate.candidateId,
      paramsHash: input.candidate.paramsHash,
      symbols: [...input.symbols],
      timeframe: input.timeframe,
      windows: input.windows.flatMap((window: any) => input.symbols.map((symbol: string) => ({
        window,
        symbol,
        timeframe: input.timeframe,
        candidateId: input.candidate.candidateId,
        paramsHash: input.candidate.paramsHash,
        metrics: {
          startingBalance: 10_000,
          endingBalance: 10_100,
          totalReturn: 0.01,
          mdd: -0.02,
          trades: 20,
          winRate: 0.6,
          profitFactor: 1.3,
          monthlyReturns: [],
          negativeMonths: 0,
          feeTotal: 1,
          slippageTotal: 1,
        },
        tradeCount: 20,
        processedCandleCount: 96,
        firstProcessedOpenTime: window.requestedFrom,
        lastProcessedOpenTime: window.requestedTo,
        durationMs: 1,
      }))),
      costConfig: { ...input.costConfig },
      startedAt: "2024-01-04T00:00:00.000Z",
      completedAt: "2024-01-04T00:00:00.001Z",
      durationMs: 1,
    });
    let loadCalls = 0;
    let evaluateCalls = 0;
    const loadSpy = async (input: { fromOpenTime: number; toOpenTime: number }) => {
      loadCalls += 1;
      return loadCandles(input);
    };
    const evaluateSpy = async (input: any) => {
      evaluateCalls += 1;
      return holdoutEvaluator(input);
    };

    // Start the application, then persist a deterministic held-out result in
    // the same isolated store while that process is alive.
    await startServer();
    const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
      data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
      headers: { Origin: origin },
    });
    expect(login.ok(), await login.text()).toBe(true);
    const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
    expect(loginBody.data?.user?.userId).toBe(user.userId);

    const selection = { candidateId: first.candidate.candidateId, iteration: first.candidate.iteration };
    const persisted = await runHeldOutValidation(first.jobId, selection, { rootDir: searchRoot }, {
      loadCandles: loadSpy,
      evaluate: evaluateSpy,
    });
    expect(persisted).toMatchObject({ status: "evaluated", recommendationEligible: false });
    expect(loadCalls).toBe(1);
    expect(evaluateCalls).toBe(1);

    const artifactBefore = loadHeldOutValidationArtifact(first.jobId, { rootDir: searchRoot });
    expect(artifactBefore).toBeTruthy();
    const profileReservation = getJobExecutionProfile(first.jobId, { rootDir: searchRoot })
      ?.heldOutValidationReservation;
    const reservationId = artifactBefore!.reservationId;
    expect(profileReservation?.reservationId).toBe(reservationId);
    const expectedIdentity = {
      schemaVersion: artifactBefore!.schemaVersion,
      jobId: artifactBefore!.jobId,
      ownerUserId: artifactBefore!.ownerUserId,
      reservationId: artifactBefore!.reservationId,
      candidate: artifactBefore!.candidate,
      candidateSnapshotSha256: artifactBefore!.candidateSnapshotSha256,
      holdoutEvidence: artifactBefore!.holdoutEvidence,
      evaluationSha256: artifactBefore!.evaluationSha256,
      status: artifactBefore!.status,
      recommendationEligible: artifactBefore!.recommendationEligible,
    };
    expect(expectedIdentity.ownerUserId).toBe(user.userId);
    expect(expectedIdentity.jobId).toBe(first.jobId);
    expect(expectedIdentity.candidate).toMatchObject({
      candidateId: first.candidate.candidateId,
      iteration: first.candidate.iteration,
      paramsHash: first.candidate.paramsHash,
    });
    expect(expectedIdentity.holdoutEvidence?.[0]?.candleSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(expectedIdentity.evaluationSha256).toMatch(/^[a-f0-9]{64}$/);

    const heldOutUrl = `${origin}/api/rextora/strategy-search/${encodeURIComponent(first.jobId)}/held-out-validation`;
    const beforeRestartResponse = await page.request.get(heldOutUrl);
    expect(beforeRestartResponse.ok(), await beforeRestartResponse.text()).toBe(true);
    const beforeRestart = await beforeRestartResponse.json() as { data?: { result?: any } };
    expect(beforeRestart.data?.result).toMatchObject({
      jobId: first.jobId,
      status: "evaluated",
      recommendationEligible: false,
      candidate: {
        candidateId: first.candidate.candidateId,
        iteration: first.candidate.iteration,
        paramsHash: first.candidate.paramsHash,
      },
      candidateSnapshotSha256: expectedIdentity.candidateSnapshotSha256,
      holdoutEvidence: expectedIdentity.holdoutEvidence,
      evaluation: artifactBefore!.evaluation,
    });

    await stopServer();
    await startServer();

    const afterRestartResponse = await page.request.get(heldOutUrl);
    expect(afterRestartResponse.ok(), await afterRestartResponse.text()).toBe(true);
    const afterRestart = await afterRestartResponse.json() as { data?: { result?: any } };
    expect(afterRestart.data?.result).toMatchObject(beforeRestart.data?.result);
    expect(afterRestart.data?.result).toMatchObject({
      jobId: expectedIdentity.jobId,
      status: "evaluated",
      recommendationEligible: false,
      candidateSnapshotSha256: expectedIdentity.candidateSnapshotSha256,
      holdoutEvidence: expectedIdentity.holdoutEvidence,
    });
    const artifactAfter = loadHeldOutValidationArtifact(first.jobId, { rootDir: searchRoot });
    expect({
      schemaVersion: artifactAfter?.schemaVersion,
      jobId: artifactAfter?.jobId,
      ownerUserId: artifactAfter?.ownerUserId,
      reservationId: artifactAfter?.reservationId,
      candidate: artifactAfter?.candidate,
      candidateSnapshotSha256: artifactAfter?.candidateSnapshotSha256,
      holdoutEvidence: artifactAfter?.holdoutEvidence,
      evaluationSha256: artifactAfter?.evaluationSha256,
      status: artifactAfter?.status,
      recommendationEligible: artifactAfter?.recommendationEligible,
    }).toEqual(expectedIdentity);
    expect(artifactAfter?.reservationId).toBe(reservationId);
    expect(loadCalls).toBe(1);
    expect(evaluateCalls).toBe(1);
    expect(getHeldOutValidationResult(first.jobId, { rootDir: searchRoot })?.evaluation)
      .toEqual(artifactBefore?.evaluation);

    // The second job was frozen against the same dates before the first result
    // existed. After restart, its attempted validation must hit the persisted
    // exposure guard before any external/data load or evaluation occurs.
    let secondLoadCalls = 0;
    let secondEvaluateCalls = 0;
    const secondLoadSpy = async (input: { fromOpenTime: number; toOpenTime: number }) => {
      secondLoadCalls += 1;
      return loadCandles(input);
    };
    const secondEvaluateSpy = async (input: any) => {
      secondEvaluateCalls += 1;
      return holdoutEvaluator(input);
    };
    await expect(runHeldOutValidation(second.jobId, {
      candidateId: second.candidate.candidateId,
      iteration: second.candidate.iteration,
    }, { rootDir: searchRoot }, {
      loadCandles: secondLoadSpy,
      evaluate: secondEvaluateSpy,
    })).rejects.toMatchObject({ code: "HELD_OUT_WINDOW_ALREADY_EXPOSED" });
    expect(secondLoadCalls).toBe(0);
    expect(secondEvaluateCalls).toBe(0);
    expect(fs.existsSync(heldOutValidationArtifactPath(second.jobId, { rootDir: searchRoot }))).toBe(false);
  } finally {
    await stopServer();
    resetSearchJobExecutionRegistryForTests();
    setStrategySearchApiStoreOptionsForTests(null);
    setDefaultSearchJobExecutionDepsForTests(null);
    for (const key of envKeys) {
      const value = previousEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});
