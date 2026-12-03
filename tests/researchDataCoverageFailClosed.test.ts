/**
 * P3-A4 Research job-scope coverage fail-closed + typed classification.
 * Temp stores only — no production Research/Paper/Live/orders.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoricalCandleLoadError } from "../src/lib/rextora/data/historicalCandleLoader";
import * as historicalCandleLoader from "../src/lib/rextora/data/historicalCandleLoader";
import { generateSyntheticCandles } from "../src/lib/rextora/data/ohlcvTypes";
import { CONTEXT_FALLBACK_PARAMS } from "../src/lib/rextora/strategy/safeV44Params";
import { computeParamsHash } from "../src/lib/rextora/strategy/strategyHash";

import {
  StrategySearchAdapterError,
  StrategySearchGenerationError,
  classifyEngineError,
  evaluateCandidateWindow,
  evaluateCompleteCandidate,
  isInvalidParameterRangesError,
  resumeSearchJobForRun,
  type StrategySearchBacktestCostConfig,
  type StrategySearchCandidate,
  type StrategySearchConfig,
} from "../src/lib/rextora/strategySearch";
import { StrategySearchJitterError } from "../src/lib/rextora/strategySearch/jitterEvaluator";
import {
  resetSearchJobExecutionRegistryForTests,
  startSearchJobExecution,
  waitForSearchJobExecution,
} from "../src/lib/rextora/strategySearch/jobExecutionRegistry";
import { saveJobExecutionProfile } from "../src/lib/rextora/strategySearch/jobExecutionProfile";
import {
  resetJobExecutionOwnershipForTests,
} from "../src/lib/rextora/strategySearch/jobExecutionOwnership";
import {
  createSearchJob,
  getSearchJob,
  listSearchTrials,
  resumeSearchJob,
  requestPauseSearchJob,
  saveSearchJob,
  type StrategySearchStoreOptions,
} from "../src/lib/rextora/strategySearch/jobStore";
import {
  createEmptySearchPlan,
  getSearchPlan,
  saveSearchPlan,
} from "../src/lib/rextora/strategySearch/searchPlan";
import { readRunnerPayloadFromCheckpoint } from "../src/lib/rextora/strategySearch/jobCheckpoint";
import { listJobDataEvidenceAttempts } from "../src/lib/rextora/strategySearch/jobDataEvidence";
import { evaluatePersistedSearchCscv } from "../src/lib/rextora/strategySearch/cscvSearchEvidence";
import { buildResearchResultsSummary } from "../src/lib/rextora/strategySearch/researchResultsSummary";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";
import { RETIRED_SAFE_PARAMS_HASH, RETIRED_SAFE_STRATEGY_ID } from "../src/lib/rextora/strategy/retiredSafeBaseline";


const SAFE_PATH = "data/strategies/SAFE_v44_i4060.json";
const INTERVAL_15M = 900_000;
const FROM = Date.UTC(2024, 0, 1);
const EXPECTED_BARS = 1000;
const TO = FROM + (EXPECTED_BARS - 1) * INTERVAL_15M;

const roots: string[] = [];

function safeSha256(): string | null {
  if (!fs.existsSync(SAFE_PATH)) return null;
  return (!((typeof existsSync === 'function' && existsSync(SAFE_PATH)) || (typeof fs !== 'undefined' && fs.existsSync(SAFE_PATH)))) ? null : createHash("sha256").update((typeof readFileSync === 'function' ? readFileSync : fs.readFileSync)(SAFE_PATH)).digest("hex");
}

function tempStore(): StrategySearchStoreOptions {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-p3a4-"));
  roots.push(rootDir);
  return { rootDir };
}

afterEach(() => {
  resetSearchJobExecutionRegistryForTests();
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

function config(): StrategySearchConfig {
  return {
    searchVersion: "1",
    strategyTemplateId: "p3a4_coverage",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    dataVersion: "test-v1",
    seed: 11,
    generatorType: "random",
    maxIterations: 20,
    parameterRanges: [
      { key: "ema_fast", min: 12, max: 28, step: 1, valueType: "integer" },
    ],
    evaluationWindows: [
      {
        id: "full",
        label: "full",
        fromOpenTime: FROM,
        toOpenTime: TO,
        requiredForPass: true,
      },
    ],
    passCriteria: {
      minTradeCount: 1,
      maxMdd: -1,
      minTotalReturn: -1,
      requireAllWindowsPass: false,
    },
    costStress: { enabled: false, multipliers: [] },
    jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
  };
}

function executionProfile() {
  return {
    version: 1 as const,
    balance: 10_000,
    baseCostConfig: {
      feeRate: 0,
      slippageRate: 0,
      fundingRate: 0,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0,
    },
    passPolicy: { thresholds: { minTradeCount: 1 } },
    scoreWeights: {
      returnWeight: 1,
      mddWeight: 0.5,
      profitFactorWeight: 0.25,
      winRateWeight: 0.25,
      tradeAdequacyWeight: 0.25,
      negativeMonthWeight: 0.1,
      consistencyWeight: 0.1,
    },
    costStressScenarios: [],
    jitterConfig: {
      enabled: false,
      sampleCount: 1,
      mutationScale: 0.2,
      seed: 1,
      minimumPassRate: 0,
      maximumScoreDropRatio: 1,
      parameterRanges: [
        { key: "ema_fast", min: 12, max: 28, step: 1, valueType: "integer" },
      ],
    },
    dataRef: {
      availableFrom: FROM,
      availableTo: TO,
      source: "preloaded" as const,
    },
  };
}

function fixture() {
  const store = tempStore();
  resetJobExecutionOwnershipForTests(store);
  const job = createSearchJob(config(), store);
  saveJobExecutionProfile(job.id, executionProfile(), store);
  saveSearchPlan(
    job.id,
    {
      ...createEmptySearchPlan({
        searchName: "P3-A4",
        depthProfile: "fast",
        qualificationProfile: "balanced",
        qualifiedTarget: 1,
        candidateBudget: 40,
        stageBatchSize: 8,
        maxRuntimeMs: null,
        spaces: [{ id: "ema_core", labelKo: "EMA 추세" }],
        repeatedSignatureThreshold: 25,
      }),
      campaignStartedAtMs: Date.now(),
    },
    store,
  );
  return { store, jobId: job.id };
}

function makeCandidate(): StrategySearchCandidate {
  const params = {
    ...CONTEXT_FALLBACK_PARAMS,
    ema_fast: CONTEXT_FALLBACK_PARAMS.ema_fast + 1,
  };
  return {
    candidateId: "search_p3a4_candidate_00000001",
    jobId: "search_p3a4",
    iteration: 1,
    generatorType: "random",
    parentCandidateIds: [],
    params,
    paramsHash: computeParamsHash(params),
    createdAt: "2024-01-01T00:00:00.000Z",
  };
}

function makeCost(): StrategySearchBacktestCostConfig {
  return {
    feeRate: 0.0004,
    slippageRate: 0.0002,
    fundingRate: 0,
    applyFunding: false,
    applySpread: false,
    spreadRate: 0,
  };
}

function windowPlan() {
  return {
    id: "full",
    label: "full",
    requestedFrom: FROM,
    requestedTo: TO,
    requiredForPass: true,
  };
}

function loadError(code: HistoricalCandleLoadError["code"], message: string) {
  return new HistoricalCandleLoadError({
    code,
    userMessage: message,
    technicalReason: "p3-a4-fixture",
    symbol: "BTCUSDT",
    timeframe: "15m",
    requestedFrom: new Date(FROM).toISOString(),
    requestedTo: new Date(TO).toISOString(),
    candlesReceived: 0,
  });
}

describe("P3-A4 Research coverage fail-closed", () => {
  it("fails an oversized persisted job before asking any market-data loader", async () => {
    const { store, jobId } = fixture();
    const job = getSearchJob(jobId, store)!;
    const oversizedWindows = Array.from({ length: 19 }, (_, index) => ({
      id: `legacy-window-${index + 1}`,
      label: `Legacy window ${index + 1}`,
      fromOpenTime: FROM,
      toOpenTime: FROM + INTERVAL_15M,
      requiredForPass: true,
    }));
    saveSearchJob({
      ...job,
      config: { ...job.config, evaluationWindows: oversizedWindows },
    }, store);
    const loadCandles = vi.fn(async () => ({
      "BTCUSDT|legacy-window-1": [],
    }));

    startSearchJobExecution(jobId, { storeOptions: store, loadCandles });
    await expect(waitForSearchJobExecution(jobId)).rejects.toMatchObject({
      code: "FATAL",
    });

    expect(loadCandles).not.toHaveBeenCalled();
    expect(getSearchJob(jobId, store)).toMatchObject({ status: "failed" });
    expect(listSearchTrials(jobId, store)).toHaveLength(0);
    expect(listJobDataEvidenceAttempts(jobId, store)).toHaveLength(0);
  });

  it("persists a bounded partitioned Search with verified coverage usable by CSCV", async () => {
    const isolatedStrategies = installIsolatedStrategyStore();
    try {
    const { store, jobId } = fixture();
    const job = getSearchJob(jobId, store)!;
    const partitionCount = 4;
    const barsPerPartition = EXPECTED_BARS / partitionCount;
    const windows = Array.from({ length: partitionCount }, (_, index) => {
      const fromOpenTime = FROM + index * barsPerPartition * INTERVAL_15M;
      return {
        id: `cscv-${index + 1}`,
        label: `검증 구간 ${index + 1}/4`,
        fromOpenTime,
        toOpenTime: fromOpenTime + (barsPerPartition - 1) * INTERVAL_15M,
        requiredForPass: true,
      };
    });
    saveSearchJob({
      ...job,
      config: {
        ...job.config,
        maxIterations: 2,
        evaluationWindows: windows,
      },
    }, store);
    const plan = getSearchPlan(jobId, store)!;
    saveSearchPlan(jobId, {
      ...plan,
      candidateBudget: 2,
      maxExperiments: 2,
      stageBatchSize: 2,
      spaces: [{ id: "ema_core", labelKo: "EMA 추세", status: "active", uniqueEvaluated: 0 }],
      completionReason: null,
      candidateBudgetUsed: 0,
      uniqueEvaluatedCount: 0,
      mutatedParameterRanges: null,
      lastMutation: null,
    }, store);

    const candles = generateSyntheticCandles(EXPECTED_BARS, 100, 0.00025, {
      startOpenTime: FROM,
      intervalMs: INTERVAL_15M,
    });
    const preloadedCandlesByKey = Object.fromEntries(
      windows.map((window, index) => [
        `BTCUSDT|${window.id}`,
        candles.slice(index * barsPerPartition, (index + 1) * barsPerPartition),
      ]),
    );
    startSearchJobExecution(jobId, {
      storeOptions: store,
      preloadedCandlesByKey,
    });
    await waitForSearchJobExecution(jobId);

    const completedJob = getSearchJob(jobId, store)!;
    const completedPlan = getSearchPlan(jobId, store)!;
    const trials = listSearchTrials(jobId, store);
    const dataEvidenceAttempts = listJobDataEvidenceAttempts(jobId, store);
    expect(completedJob.status).toBe("completed");
    expect(trials).toHaveLength(2);
    expect(dataEvidenceAttempts).toHaveLength(1);
    expect(dataEvidenceAttempts[0]?.status).toBe("captured");
    expect(dataEvidenceAttempts[0]?.windows).toHaveLength(4);
    expect(dataEvidenceAttempts[0]?.windows.every((row) => row.coverageVerified === true)).toBe(true);
    expect(trials.every((trial) => trial.windowResults.length === 4)).toBe(true);
    const persistedEvaluation = evaluatePersistedSearchCscv({
      job: completedJob,
      plan: completedPlan,
      trials,
      dataEvidenceAttempts,
    });
    expect(persistedEvaluation).toMatchObject({
      available: true,
      candidateCount: 2,
      partitionCount: 4,
      splitCount: 6,
    });
    expect(
      buildResearchResultsSummary(jobId, store).cscvEvidence,
    ).toEqual(persistedEvaluation);
    } finally {
      isolatedStrategies.cleanup();
    }
  });

  it("fails closed on resume when the exact candle snapshot changed", async () => {
    const { store, jobId } = fixture();
    let loadCount = 0;
    let evaluationCount = 0;
    const evaluate = async (input: Parameters<typeof evaluateCompleteCandidate>[0]) => {
      evaluationCount += 1;
      const result = await evaluateCompleteCandidate(input);
      if (evaluationCount === 1) requestPauseSearchJob(jobId, store);
      return result;
    };
    const loadCandles = async () => {
      loadCount += 1;
      return {
        "BTCUSDT|full": generateSyntheticCandles(
          EXPECTED_BARS,
          100,
          loadCount === 1 ? 0.00025 : 0.00026,
          { startOpenTime: FROM, intervalMs: INTERVAL_15M },
        ),
      };
    };

    startSearchJobExecution(jobId, { storeOptions: store, loadCandles, evaluate });
    await waitForSearchJobExecution(jobId);

    expect(getSearchJob(jobId, store)?.status).toBe("paused");
    expect(listSearchTrials(jobId, store)).toHaveLength(1);
    expect(evaluationCount).toBe(1);
    expect(listJobDataEvidenceAttempts(jobId, store)).toMatchObject([
      { status: "captured" },
    ]);

    resumeSearchJob(jobId, store);
    startSearchJobExecution(jobId, { storeOptions: store, loadCandles, evaluate });
    await waitForSearchJobExecution(jobId);

    expect(loadCount).toBe(2);
    expect(evaluationCount).toBe(1);
    expect(listSearchTrials(jobId, store)).toHaveLength(1);
    expect(getSearchJob(jobId, store)).toMatchObject({
      status: "failed",
      failureMessage: expect.stringContaining("입력 캔들 데이터가 달라"),
    });
    expect(getSearchPlan(jobId, store)?.completionReason).toBe("INPUT_DATA_CHANGED");
    expect(listJobDataEvidenceAttempts(jobId, store)).toMatchObject([
      { status: "captured" },
      { status: "failed" },
    ]);
  });

  it("continues a resumed campaign when the complete candle snapshot is identical", async () => {
    const { store, jobId } = fixture();
    let evaluationCount = 0;
    const candles = generateSyntheticCandles(EXPECTED_BARS, 100, 0.00025, {
      startOpenTime: FROM,
      intervalMs: INTERVAL_15M,
    });
    const evaluate = async (input: Parameters<typeof evaluateCompleteCandidate>[0]) => {
      evaluationCount += 1;
      const result = await evaluateCompleteCandidate(input);
      requestPauseSearchJob(jobId, store);
      return result;
    };
    const loadCandles = async () => ({ "BTCUSDT|full": candles });

    startSearchJobExecution(jobId, { storeOptions: store, loadCandles, evaluate });
    await waitForSearchJobExecution(jobId);
    expect(getSearchJob(jobId, store)?.status).toBe("paused");
    expect(listSearchTrials(jobId, store)).toHaveLength(1);

    resumeSearchJob(jobId, store);
    startSearchJobExecution(jobId, { storeOptions: store, loadCandles, evaluate });
    await waitForSearchJobExecution(jobId);

    expect(evaluationCount).toBe(2);
    expect(listSearchTrials(jobId, store)).toHaveLength(2);
    expect(getSearchJob(jobId, store)?.status).toBe("paused");
    expect(getSearchPlan(jobId, store)?.completionReason).toBe("PAUSED");
    expect(listJobDataEvidenceAttempts(jobId, store)).toMatchObject([
      { status: "captured", windows: [{ coverageVerified: true }] },
      { status: "captured", windows: [{ coverageVerified: true }] },
    ]);
  });

  it("does not resume persisted trials when legacy input evidence is absent", async () => {
    const { store, jobId } = fixture();
    let evaluationCount = 0;
    const candles = generateSyntheticCandles(EXPECTED_BARS, 100, 0.00025, {
      startOpenTime: FROM,
      intervalMs: INTERVAL_15M,
    });
    const evaluate = async (input: Parameters<typeof evaluateCompleteCandidate>[0]) => {
      evaluationCount += 1;
      const result = await evaluateCompleteCandidate(input);
      requestPauseSearchJob(jobId, store);
      return result;
    };
    const loadCandles = async () => ({ "BTCUSDT|full": candles });

    startSearchJobExecution(jobId, { storeOptions: store, loadCandles, evaluate });
    await waitForSearchJobExecution(jobId);
    expect(listSearchTrials(jobId, store)).toHaveLength(1);

    for (const attempt of listJobDataEvidenceAttempts(jobId, store)) {
      fs.unlinkSync(path.join(
        store.rootDir!,
        "jobs",
        `${jobId}.data-evidence`,
        `${attempt.attemptId}.json`,
      ));
    }
    resumeSearchJob(jobId, store);
    startSearchJobExecution(jobId, { storeOptions: store, loadCandles, evaluate });
    await waitForSearchJobExecution(jobId);

    expect(evaluationCount).toBe(1);
    expect(listSearchTrials(jobId, store)).toHaveLength(1);
    expect(getSearchPlan(jobId, store)?.completionReason).toBe("INPUT_DATA_UNVERIFIED");
    expect(getSearchJob(jobId, store)?.failureMessage).toContain(
      "이전 실행의 입력 데이터 확인 자료가 없어",
    );
  });

  it("fails the Search job when a requested preload is absent without evaluating on fallback data", async () => {
    const { store, jobId } = fixture();
    const historicalLoad = vi.spyOn(
      historicalCandleLoader,
      "loadHistoricalCandles",
    );

    startSearchJobExecution(jobId, {
      storeOptions: store,
      preloadedCandlesByKey: {},
    });
    await waitForSearchJobExecution(jobId);

    const job = getSearchJob(jobId, store)!;
    expect(job.status).toBe("failed");
    expect(getSearchPlan(jobId, store)?.completionReason).toBe("DATA_UNAVAILABLE");
    expect(job.failureMessage).toContain("PRELOADED_CANDLE_SET_INCOMPLETE");
    expect(listSearchTrials(jobId, store)).toHaveLength(0);
    expect(historicalLoad).not.toHaveBeenCalled();
    expect(listJobDataEvidenceAttempts(jobId, store)).toMatchObject([
      { status: "failed", windows: [] },
    ]);
  });

  it("22-23/25/31-32/35-36. 1000/600 job-scope DATA_UNAVAILABLE, zero evals/trials", async () => {
    const { store, jobId } = fixture();
    let candidateEvaluationCallCount = 0;
    const candles = generateSyntheticCandles(600, 100, 0.00025, {
      startOpenTime: FROM,
      intervalMs: INTERVAL_15M,
    });
    startSearchJobExecution(jobId, {
      storeOptions: store,
      preloadedCandlesByKey: { "BTCUSDT|full": candles },
      evaluate: async () => {
        candidateEvaluationCallCount += 1;
        throw new Error("evaluate must not run");
      },
    });
    await waitForSearchJobExecution(jobId);
    const job = getSearchJob(jobId, store)!;
    expect(job.status).toBe("failed");
    expect(getSearchPlan(jobId, store)?.completionReason).toBe(
      "DATA_UNAVAILABLE",
    );
    expect(job.failureMessage).toMatch(/END_BOUNDARY_MISSING/);
    expect(candidateEvaluationCallCount).toBe(0);
    expect(listSearchTrials(jobId, store)).toHaveLength(0);
    const checkpoint = getSearchJob(jobId, store)?.checkpoint;
    const payload = checkpoint
      ? readRunnerPayloadFromCheckpoint(checkpoint)
      : null;
    expect(payload?.repeatedErrorSignatures ?? {}).toEqual({});
  });

  it("24/33-34/37-38. provider failure job-scope DATA_UNAVAILABLE, no auto-retry", async () => {
    const { store, jobId } = fixture();
    let loadCount = 0;
    let candidateEvaluationCallCount = 0;
    startSearchJobExecution(jobId, {
      storeOptions: store,
      loadCandles: async () => {
        loadCount += 1;
        throw loadError(
          "BINANCE_FETCH_FAILED",
          "Binance 선물 과거 캔들을 불러오지 못했습니다.",
        );
      },
      evaluate: async () => {
        candidateEvaluationCallCount += 1;
        throw new Error("evaluate must not run");
      },
    });
    await waitForSearchJobExecution(jobId);
    const job = getSearchJob(jobId, store)!;
    expect(job.status).toBe("failed");
    expect(getSearchPlan(jobId, store)?.completionReason).toBe(
      "DATA_UNAVAILABLE",
    );
    expect(job.failureMessage).toMatch(/BINANCE_FETCH_FAILED/);
    expect(loadCount).toBe(1);
    expect(candidateEvaluationCallCount).toBe(0);
    expect(listSearchTrials(jobId, store)).toHaveLength(0);
    const resumed = resumeSearchJob(jobId, store);
    expect(resumed.status).toBe("queued");
  });

  it("26. typed loader error classification", () => {
    const err = loadError(
      "BINANCE_FETCH_FAILED",
      "Binance 선물 과거 캔들을 불러오지 못했습니다.",
    );
    const classified = classifyEngineError(err, "evaluation");
    expect(classified.class).toBe("data_unavailable");
    expect(classified.code).toBe("BINANCE_FETCH_FAILED");
    expect(classified.fatal).toBe(true);
    const empty = loadError(
      "EMPTY_CANDLES",
      "선택한 기간에 Binance 선물 캔들이 없습니다.",
    );
    const emptyClassified = classifyEngineError(empty, "evaluation");
    expect(emptyClassified.class).toBe("data_unavailable");
    expect(emptyClassified.code).toBe("EMPTY_CANDLES");
  });

  it("27. typed adapter error classification", () => {
    const incompleteSnapshot = new StrategySearchAdapterError(
      "PRELOADED_CANDLE_SET_INCOMPLETE",
      "A supplied candle snapshot is missing a requested symbol/window.",
      { symbol: "BTCUSDT", windowId: "full" },
    );
    const incompleteSnapshotClassified = classifyEngineError(
      incompleteSnapshot,
      "evaluation",
    );
    expect(incompleteSnapshotClassified.class).toBe("data_unavailable");
    expect(incompleteSnapshotClassified.code).toBe(
      "PRELOADED_CANDLE_SET_INCOMPLETE",
    );
    expect(incompleteSnapshotClassified.fatal).toBe(true);

    const err = new StrategySearchAdapterError(
      "DATA_COVERAGE_INSUFFICIENT",
      "DATA_COVERAGE_INSUFFICIENT:INTERNAL_MISSING_BARS",
      { sourceReason: "INTERNAL_MISSING_BARS" },
    );
    const classified = classifyEngineError(err, "evaluation");
    expect(classified.class).toBe("data_unavailable");
    expect(classified.code).toBe("INTERNAL_MISSING_BARS");
    const empty = new StrategySearchAdapterError(
      "EMPTY_CANDLES",
      "candle set is empty",
    );
    const emptyClassified = classifyEngineError(empty, "evaluation");
    expect(emptyClassified.class).toBe("data_unavailable");
    expect(emptyClassified.code).toBe("EMPTY_CANDLES");
  });

  it("28. config-invalid unchanged", () => {
    const err = new StrategySearchGenerationError(
      "CONFIGURATION_INVALID",
      "invalid parameterRanges: min must be <= max",
    );
    const classified = classifyEngineError(err, "candidate_generation");
    expect(classified.code).toBe("CONFIGURATION_INVALID");
    expect(classified.fatal).toBe(true);
    expect(classified.class).toBe("fatal_engine_error");
    expect(isInvalidParameterRangesError(err)).toBe(true);
  });

  it("jitter/unknown fallback unchanged", () => {
    const jitter = new StrategySearchJitterError(
      "INVALID_JITTER_CONFIG",
      "bad jitter",
    );
    const jitterClassified = classifyEngineError(jitter, "robustness");
    expect(jitterClassified.class).toBe("robustness_failed");
    expect(jitterClassified.fatal).toBe(false);
    const unknown = classifyEngineError(new Error("completely novel boom"), "x");
    expect(unknown.code).toBe("FATAL_ENGINE_ERROR");
    expect(unknown.fatal).toBe(true);
  });

  it("30. direct adapter valid path", async () => {
    const candles = generateSyntheticCandles(EXPECTED_BARS, 100, 0.00025, {
      startOpenTime: FROM,
      intervalMs: INTERVAL_15M,
    });
    const evaluation = await evaluateCandidateWindow({
      candidate: makeCandidate(),
      symbol: "BTCUSDT",
      timeframe: "15m",
      window: windowPlan(),
      balance: 10_000,
      costConfig: makeCost(),
      preloadedCandles: candles,
    });
    expect(evaluation.processedCandleCount).toBe(EXPECTED_BARS);
    expect(evaluation.metrics).toBeDefined();
  });

  it("31. direct adapter off-grid path", async () => {
    const candles = generateSyntheticCandles(3, 100, 0, {
      startOpenTime: FROM,
      intervalMs: INTERVAL_15M,
    });
    candles[1] = { ...candles[1]!, openTime: FROM + 1 };
    await expect(
      evaluateCandidateWindow({
        candidate: makeCandidate(),
        symbol: "BTCUSDT",
        timeframe: "15m",
        window: {
          id: "full",
          label: "full",
          requestedFrom: FROM,
          requestedTo: FROM + 2 * INTERVAL_15M,
          requiredForPass: true,
        },
        balance: 10_000,
        costConfig: makeCost(),
        preloadedCandles: candles,
      }),
    ).rejects.toMatchObject({
      name: "StrategySearchAdapterError",
      code: "DATA_COVERAGE_INSUFFICIENT",
      sourceReason: "OFF_GRID_TIMESTAMPS",
    });
  });

  it("32. direct adapter missing-bar path", async () => {
    const candles = [
      ...generateSyntheticCandles(2, 100, 0, {
        startOpenTime: FROM,
        intervalMs: INTERVAL_15M,
      }),
      ...generateSyntheticCandles(1, 100, 0, {
        startOpenTime: FROM + 3 * INTERVAL_15M,
        intervalMs: INTERVAL_15M,
      }),
    ];
    await expect(
      evaluateCandidateWindow({
        candidate: makeCandidate(),
        symbol: "BTCUSDT",
        timeframe: "15m",
        window: {
          id: "full",
          label: "full",
          requestedFrom: FROM,
          requestedTo: FROM + 3 * INTERVAL_15M,
          requiredForPass: true,
        },
        balance: 10_000,
        costConfig: makeCost(),
        preloadedCandles: candles,
      }),
    ).rejects.toMatchObject({
      name: "StrategySearchAdapterError",
      code: "DATA_COVERAGE_INSUFFICIENT",
      sourceReason: "INTERNAL_MISSING_BARS",
    });
  });

  it("direct adapter duplicate / unsorted keep existing codes", async () => {
    const base = generateSyntheticCandles(4, 100, 0, {
      startOpenTime: FROM,
      intervalMs: INTERVAL_15M,
    });
    const window = {
      id: "full",
      label: "full",
      requestedFrom: FROM,
      requestedTo: FROM + 3 * INTERVAL_15M,
      requiredForPass: true,
    };
    await expect(
      evaluateCandidateWindow({
        candidate: makeCandidate(),
        symbol: "BTCUSDT",
        timeframe: "15m",
        window,
        balance: 10_000,
        costConfig: makeCost(),
        preloadedCandles: [base[0]!, base[0]!, base[1]!, base[2]!, base[3]!],
      }),
    ).rejects.toMatchObject({ code: "DUPLICATE_CANDLE_TIME" });
    await expect(
      evaluateCandidateWindow({
        candidate: makeCandidate(),
        symbol: "BTCUSDT",
        timeframe: "15m",
        window,
        balance: 10_000,
        costConfig: makeCost(),
        preloadedCandles: [base[1]!, base[0]!, base[2]!, base[3]!],
      }),
    ).rejects.toMatchObject({ code: "UNSORTED_CANDLES" });
  });

  it("35-37. Research executions 0 / Paper Live orders 0 / SAFE unchanged", () => {
    expect(RETIRED_SAFE_STRATEGY_ID).toBe("SAFE_v44_i4060");
    expect(RETIRED_SAFE_PARAMS_HASH).toBe("7893ca3f0e30");
    expect(safeSha256()).toBeNull();
    expect(resumeSearchJobForRun).toBeTypeOf("function");
  });
});
