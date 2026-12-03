import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const stubs = vi.hoisted(() => ({
  runSearchJob: vi.fn(),
  appendResearchGeneration: vi.fn(),
}));

vi.mock("../src/lib/rextora/strategySearch/jobRunner", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/lib/rextora/strategySearch/jobRunner")>(),
  runSearchJob: stubs.runSearchJob,
}));

vi.mock("../src/lib/rextora/strategySearch/researchGeneration", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/lib/rextora/strategySearch/researchGeneration")>(),
  appendResearchGeneration: stubs.appendResearchGeneration,
}));

import {
  createInitialRunnerPayload,
  encodeRunnerCheckpointPayload,
} from "../src/lib/rextora/strategySearch/jobCheckpoint";
import { createEmptyJobStatistics } from "../src/lib/rextora/strategySearch/jobStatistics";
import {
  saveJobExecutionProfile,
} from "../src/lib/rextora/strategySearch/jobExecutionProfile";
import {
  createSearchJob,
  getSearchJob,
  markSearchJobCompleted,
  patchSearchCheckpoint,
} from "../src/lib/rextora/strategySearch/jobStore";
import { createSeededRandom } from "../src/lib/rextora/strategySearch/random";
import {
  createEmptySearchPlan,
  getSearchPlan,
  saveSearchPlan,
} from "../src/lib/rextora/strategySearch/searchPlan";
import { runOrchestratedSearchJob } from "../src/lib/rextora/strategySearch/searchOrchestrator";
import { generateSyntheticCandles } from "../src/lib/rextora/data/ohlcvTypes";
import {
  resetSearchJobExecutionRegistryForTests,
  startSearchJobExecution,
  UNEXPECTED_EXECUTION_FAILURE_MESSAGE,
  waitForSearchJobExecution,
} from "../src/lib/rextora/strategySearch/jobExecutionRegistry";
import type { StrategySearchConfig } from "../src/lib/rextora/strategySearch/types";

const roots: string[] = [];
const INTERVAL_MS = 15 * 60 * 1_000;
const WINDOW_FROM = Date.UTC(2024, 0, 1);
const WINDOW_TO = WINDOW_FROM + INTERVAL_MS * 2;

function tempStore() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-generation-write-failure-"));
  roots.push(rootDir);
  return { rootDir };
}

function config(): StrategySearchConfig {
  return {
    searchVersion: "1",
    strategyTemplateId: "generation-persistence-test",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    dataVersion: "isolated-fixture-v1",
    seed: 17,
    generatorType: "random",
    maxIterations: 2,
    parameterRanges: [{ key: "ema_fast", min: 10, max: 40, step: 1, valueType: "integer" }],
    evaluationWindows: [{ id: "fixture", label: "fixture", fromOpenTime: WINDOW_FROM, toOpenTime: WINDOW_TO }],
    passCriteria: { minTradeCount: 0, requireAllWindowsPass: false },
    costStress: { enabled: false, multipliers: [] },
    jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
  };
}

function saveProfile(jobId: string, store: ReturnType<typeof tempStore>) {
  saveJobExecutionProfile(jobId, {
    version: 1,
    balance: 10_000,
    baseCostConfig: {
      feeRate: 0,
      slippageRate: 0,
      fundingRate: 0,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0,
    },
    passPolicy: { thresholds: { minTradeCount: 0 } },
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
      mutationScale: 0.1,
      seed: 17,
      minimumPassRate: 0,
      maximumScoreDropRatio: 1,
      parameterRanges: [],
    },
    dataRef: { availableFrom: WINDOW_FROM, availableTo: WINDOW_TO, source: "preloaded" },
  }, store);
}

function mockOneCompletedIteration() {
  const accumulatedHashes: string[] = [];
  stubs.runSearchJob.mockImplementation(async ({ jobId, storeOptions }) => {
    const current = getSearchJob(jobId, storeOptions)!;
    const nextIteration = current.checkpoint.completedIterations + 1;
    accumulatedHashes.push(`isolated-candidate-${nextIteration}`);
    const payload = createInitialRunnerPayload({
      prng: createSeededRandom(current.config.seed).getState(),
      jobStatus: "running",
    });
    payload.seenHashes = [...accumulatedHashes];
    payload.statistics = {
      ...createEmptyJobStatistics(),
      generated: nextIteration,
      evaluated: nextIteration,
    };
    patchSearchCheckpoint(jobId, () => ({
      completedIterations: nextIteration,
      nextIteration,
      randomState: encodeRunnerCheckpointPayload(payload),
      bestCandidate: null,
      bestPassedCandidate: null,
    }), storeOptions);
    const updated = markSearchJobCompleted(jobId, storeOptions);
    return {
      job: updated,
      statistics: payload.statistics,
      iterationsCompletedThisRun: 1,
      stopReason: "max_iterations" as const,
    };
  });
}

describe("research generation persistence failure", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetSearchJobExecutionRegistryForTests();
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });

  it.each([
    {
      scenario: "family handoff",
      candidateBudget: 2,
      spaces: [
        { id: "ema_core", labelKo: "EMA" },
        { id: "rsi_pullback", labelKo: "RSI" },
      ],
    },
    {
      scenario: "same-family continuation",
      candidateBudget: 2,
      spaces: [{ id: "ema_core", labelKo: "EMA" }],
    },
  ])(
    "does not continue a campaign after generation evidence fails during $scenario",
    async ({ candidateBudget, spaces }) => {
    const store = tempStore();
    const job = createSearchJob(config(), store);
    saveProfile(job.id, store);
    saveSearchPlan(job.id, {
      ...createEmptySearchPlan({
        searchName: "generation-write-failure",
        depthProfile: "fast",
        qualificationProfile: "balanced",
        qualifiedTarget: 2,
        candidateBudget,
        stageBatchSize: 1,
        maxRuntimeMs: null,
        spaces,
      }),
      campaignStartedAtMs: Date.now(),
    }, store);

    mockOneCompletedIteration();
    stubs.appendResearchGeneration.mockImplementation(() => {
      throw new Error("isolated research-generation persistence failure");
    });

    await expect(runOrchestratedSearchJob({
      jobId: job.id,
      storeOptions: store,
      windows: [{ id: "fixture", label: "fixture", requestedFrom: WINDOW_FROM, requestedTo: WINDOW_TO, requiredForPass: true }],
      balance: 10_000,
      baseCostConfig: {
        feeRate: 0,
        slippageRate: 0,
        fundingRate: 0,
        applyFunding: false,
        applySpread: false,
        spreadRate: 0,
      },
      passPolicy: { thresholds: { minTradeCount: 0 } },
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
        mutationScale: 0.1,
        seed: 17,
        minimumPassRate: 0,
        maximumScoreDropRatio: 1,
        parameterRanges: config().parameterRanges,
      },
      preloadedCandlesByKey: {},
    })).rejects.toThrow("isolated research-generation persistence failure");

    expect(stubs.runSearchJob).toHaveBeenCalledTimes(1);
    expect(stubs.appendResearchGeneration).toHaveBeenCalledTimes(1);
    expect(getSearchPlan(job.id, store)?.currentSpaceIndex).toBe(0);
    },
  );

  it.each([
    {
      scenario: "family handoff",
      spaces: [
        { id: "ema_core", labelKo: "EMA" },
        { id: "rsi_pullback", labelKo: "RSI" },
      ],
    },
    {
      scenario: "same-family continuation",
      spaces: [{ id: "ema_core", labelKo: "EMA" }],
    },
  ])(
    "persists generation-write errors during $scenario as a sanitized terminal job failure",
    async ({ spaces }) => {
    const store = tempStore();
    const job = createSearchJob(config(), store);
    saveProfile(job.id, store);
    saveSearchPlan(job.id, {
      ...createEmptySearchPlan({
        searchName: "generation-write-registry-failure",
        depthProfile: "fast",
        qualificationProfile: "balanced",
        qualifiedTarget: 2,
        candidateBudget: 2,
        stageBatchSize: 1,
        maxRuntimeMs: null,
        spaces,
      }),
      campaignStartedAtMs: Date.now(),
    }, store);
    mockOneCompletedIteration();
    stubs.appendResearchGeneration.mockImplementation(() => {
      throw new Error("isolated research-generation persistence failure");
    });

    startSearchJobExecution(job.id, {
      storeOptions: store,
      preloadedCandlesByKey: {
        "BTCUSDT|fixture": generateSyntheticCandles(3, 100, 0.00025, {
          startOpenTime: WINDOW_FROM,
          intervalMs: INTERVAL_MS,
        }),
      },
      evaluate: async () => {
        throw new Error("injected evaluator must not run in this test");
      },
    });
    await expect(waitForSearchJobExecution(job.id)).rejects.toMatchObject({
      code: "FATAL",
      message: UNEXPECTED_EXECUTION_FAILURE_MESSAGE,
    });
    expect(getSearchJob(job.id, store)).toMatchObject({
      status: "failed",
      failureMessage: UNEXPECTED_EXECUTION_FAILURE_MESSAGE,
    });
    expect(stubs.runSearchJob).toHaveBeenCalledTimes(1);
    expect(stubs.appendResearchGeneration).toHaveBeenCalledTimes(1);
    expect(getSearchJob(job.id, store)).toMatchObject({
      status: "failed",
      failureMessage: UNEXPECTED_EXECUTION_FAILURE_MESSAGE,
    });
    expect(getSearchPlan(job.id, store)).toMatchObject({
      currentSpaceIndex: 0,
      completionReason: "ENGINE_ERROR",
    });
    },
  );
});
