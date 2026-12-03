import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildPersistedCheckpoint,
  createInitialRunnerPayload,
} from "../src/lib/rextora/strategySearch/jobCheckpoint";
import {
  createSearchJob,
  getSearchJob,
  listSearchTrials,
  markSearchJobRunning,
  saveSearchTrial,
  updateSearchCheckpoint,
} from "../src/lib/rextora/strategySearch/jobStore";
import { runOrchestratedSearchJob } from "../src/lib/rextora/strategySearch/searchOrchestrator";
import { runSearchJob } from "../src/lib/rextora/strategySearch/jobRunner";
import { generateRandomCandidate } from "../src/lib/rextora/strategySearch/candidateGenerator";
import { createSeededRandom } from "../src/lib/rextora/strategySearch/random";
import { GENERIC_SEARCH_BASELINE_PARAMS } from "../src/lib/rextora/strategy/safeV44Params";
import {
  allocateCurrentFamilyBudget,
  createEmptySearchPlan,
  getSearchPlan,
  saveSearchPlan,
} from "../src/lib/rextora/strategySearch/searchPlan";
import type { StrategySearchConfig, StrategySearchTrial } from "../src/lib/rextora/strategySearch/types";

const roots: string[] = [];
const processRecoveryMode = process.env.REXTORA_SEARCH_BUDGET_PROCESS_RECOVERY_MODE;
const processRecoveryRoot = process.env.REXTORA_SEARCH_BUDGET_PROCESS_RECOVERY_ROOT;
const processRecoveryResultPath = process.env.REXTORA_SEARCH_BUDGET_PROCESS_RECOVERY_RESULT;

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

function isolatedStore() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-budget-restart-"));
  roots.push(rootDir);
  return { rootDir };
}

function persistStaleBudgetFixture(rootDir: string): string {
  const store = { rootDir };
  const job = createSearchJob(config(), store);
  markSearchJobRunning(job.id, store);
  const trial: StrategySearchTrial = {
    jobId: job.id,
    iteration: 1,
    searchSpaceId: "ema_core",
    candidateId: "persisted-candidate-1",
    params: { ema_fast: 20 },
    paramsHash: "persisted-params-hash-1",
    generatorType: "random",
    parentCandidateIds: [],
    score: null,
    passed: false,
    failureReasons: [],
    windowResults: [],
    costStressResults: [],
    jitterResults: [],
    durationMs: 1,
    createdAt: new Date().toISOString(),
  };
  saveSearchTrial(trial, store);
  const payload = createInitialRunnerPayload({
    prng: { algorithm: "mulberry32", seed: 19, state: 19 },
    jobStatus: "running",
  });
  payload.seenHashes = [trial.paramsHash];
  payload.statistics.generated = 1;
  payload.statistics.evaluated = 1;
  updateSearchCheckpoint(job.id, buildPersistedCheckpoint({
    completedIterations: 1,
    nextIteration: 2,
    payload,
    bestCandidate: null,
    bestPassedCandidate: null,
  }), store);

  const stalePlan = allocateCurrentFamilyBudget(createEmptySearchPlan({
    searchName: "restart-budget-fixture",
    depthProfile: "fast",
    qualificationProfile: "balanced",
    qualifiedTarget: 10,
    candidateBudget: 1,
    stageBatchSize: 1,
    maxRuntimeMs: null,
    spaces: [{ id: "ema_core", labelKo: "EMA" }],
  }));
  saveSearchPlan(job.id, {
    ...stalePlan,
    candidateBudgetUsed: 0,
    uniqueEvaluatedCount: 0,
    globalSeenHashes: [],
    spaces: stalePlan.spaces.map((space) => ({ ...space, budgetSpent: 0 })),
    campaignStartedAtMs: Date.now(),
  }, store);
  return job.id;
}

function runBudgetRecoveryChild(mode: "writer" | "reader", rootDir: string, resultPath: string): void {
  const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
  const child = spawnSync(process.execPath, [
    vitestBin,
    "run",
    "tests/strategySearchBudgetRestartIntegration.test.ts",
    "--maxWorkers=1",
    "--no-file-parallelism",
    "-t",
    `child ${mode} persists or resumes budget evidence`,
  ], {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      NODE_ENV: "test",
      VITEST: "true",
      REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
      REXTORA_SEARCH_BUDGET_PROCESS_RECOVERY_MODE: mode,
      REXTORA_SEARCH_BUDGET_PROCESS_RECOVERY_ROOT: rootDir,
      REXTORA_SEARCH_BUDGET_PROCESS_RECOVERY_RESULT: resultPath,
    },
  });
  expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0);
}

function config(): StrategySearchConfig {
  return {
    searchVersion: "1",
    strategyTemplateId: "budget-restart-fixture",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    dataVersion: "isolated-fixture-v1",
    seed: 19,
    generatorType: "random",
    maxIterations: 4,
    parameterRanges: [{ key: "ema_fast", min: 10, max: 40, step: 1, valueType: "integer" }],
    evaluationWindows: [{ id: "fixture", label: "fixture", fromOpenTime: 0, toOpenTime: 1 }],
    passCriteria: { minTradeCount: 1, requireAllWindowsPass: false },
    costStress: { enabled: false, multipliers: [] },
    jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
  };
}

describe("Search candidate budget reconciliation integration", () => {
  it.skipIf(processRecoveryMode !== "writer")("child writer persists or resumes budget evidence", () => {
    if (!processRecoveryRoot || !processRecoveryResultPath) {
      throw new Error("Budget recovery writer input is missing.");
    }
    const jobId = persistStaleBudgetFixture(processRecoveryRoot);
    fs.writeFileSync(processRecoveryResultPath, JSON.stringify({ jobId, writerPid: process.pid }));
  });

  it.skipIf(processRecoveryMode !== "reader")("child reader persists or resumes budget evidence", async () => {
    if (!processRecoveryRoot || !processRecoveryResultPath) {
      throw new Error("Budget recovery reader input is missing.");
    }
    const { jobId, writerPid } = JSON.parse(fs.readFileSync(processRecoveryResultPath, "utf8")) as {
      jobId: string;
      writerPid: number;
    };
    const evaluate = vi.fn(async () => {
      throw new Error("A persisted candidate must not be evaluated or charged twice.");
    });
    const result = await runOrchestratedSearchJob({
      jobId,
      storeOptions: { rootDir: processRecoveryRoot },
      windows: [{ id: "fixture", label: "fixture", requestedFrom: 0, requestedTo: 1, requiredForPass: true }],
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
      scoreWeights: { returnWeight: 1, mddWeight: 0.5 },
      costStressScenarios: [],
      jitterConfig: {
        enabled: false,
        sampleCount: 1,
        mutationScale: 0.1,
        seed: 19,
        minimumPassRate: 0,
        maximumScoreDropRatio: 1,
        parameterRanges: config().parameterRanges,
      },
      preloadedCandlesByKey: {},
      evaluate,
    });
    const plan = getSearchPlan(jobId, { rootDir: processRecoveryRoot });
    const persistedJob = getSearchJob(jobId, { rootDir: processRecoveryRoot });
    fs.writeFileSync(processRecoveryResultPath, JSON.stringify({
      jobId,
      writerPid,
      readerPid: process.pid,
      finalStopReason: result.finalStopReason,
      candidateBudgetUsed: plan?.candidateBudgetUsed,
      uniqueEvaluatedCount: plan?.uniqueEvaluatedCount,
      candidateBudget: plan?.candidateBudget,
      familyBudgetSpent: plan?.spaces[plan.currentSpaceIndex]?.budgetSpent,
      globalSeenHashes: plan?.globalSeenHashes,
      trialCount: listSearchTrials(jobId, { rootDir: processRecoveryRoot }).length,
      completedIterations: persistedJob?.checkpoint.completedIterations,
      evaluateCalls: evaluate.mock.calls.length,
    }));
  });

  it("reconciles the persisted candidate budget in a fresh OS process before resume evaluation", () => {
    const { rootDir } = isolatedStore();
    const resultPath = path.join(rootDir, "process-recovery-result.json");
    runBudgetRecoveryChild("writer", rootDir, resultPath);
    const writer = JSON.parse(fs.readFileSync(resultPath, "utf8")) as { jobId: string; writerPid: number };
    runBudgetRecoveryChild("reader", rootDir, resultPath);

    const recovered = JSON.parse(fs.readFileSync(resultPath, "utf8")) as {
      jobId: string;
      writerPid: number;
      readerPid: number;
      finalStopReason: string | null;
      candidateBudgetUsed: number;
      uniqueEvaluatedCount: number;
      candidateBudget: number;
      familyBudgetSpent: number;
      globalSeenHashes: string[];
      trialCount: number;
      completedIterations: number;
      evaluateCalls: number;
    };
    expect(recovered.writerPid).toBe(writer.writerPid);
    expect(recovered.readerPid).not.toBe(recovered.writerPid);
    expect(recovered).toMatchObject({
      jobId: writer.jobId,
      finalStopReason: "MAX_CANDIDATE_BUDGET",
      candidateBudgetUsed: 1,
      uniqueEvaluatedCount: 1,
      candidateBudget: 1,
      familyBudgetSpent: 1,
      globalSeenHashes: ["persisted-params-hash-1"],
      trialCount: 1,
      completedIterations: 1,
      evaluateCalls: 0,
    });
    expect(getSearchPlan(writer.jobId, { rootDir })?.candidateBudgetUsed).toBe(1);
    expect(listSearchTrials(writer.jobId, { rootDir })).toHaveLength(1);
  }, 60_000);

  it("reconciles durable trial/checkpoint evidence before allowing more candidate evaluation", async () => {
    const store = isolatedStore();
    const job = createSearchJob(config(), store);
    markSearchJobRunning(job.id, store);

    const trial: StrategySearchTrial = {
      jobId: job.id,
      iteration: 1,
      searchSpaceId: "ema_core",
      candidateId: "persisted-candidate-1",
      params: { ema_fast: 20 },
      paramsHash: "persisted-params-hash-1",
      generatorType: "random",
      parentCandidateIds: [],
      score: null,
      passed: false,
      failureReasons: [],
      windowResults: [],
      costStressResults: [],
      jitterResults: [],
      durationMs: 1,
      createdAt: new Date().toISOString(),
    };
    saveSearchTrial(trial, store);

    const payload = createInitialRunnerPayload({
      prng: { algorithm: "mulberry32", seed: 19, state: 19 },
      jobStatus: "running",
    });
    payload.seenHashes = [trial.paramsHash];
    payload.statistics.generated = 1;
    payload.statistics.evaluated = 1;
    updateSearchCheckpoint(job.id, buildPersistedCheckpoint({
      completedIterations: 1,
      nextIteration: 2,
      payload,
      bestCandidate: null,
      bestPassedCandidate: null,
    }), store);

    // Simulate the crash window: the durable candidate/trial and runner checkpoint
    // landed, but the campaign plan's budget sidecar still says no work was used.
    const stalePlan = allocateCurrentFamilyBudget(createEmptySearchPlan({
      searchName: "restart-budget-fixture",
      depthProfile: "fast",
      qualificationProfile: "balanced",
      qualifiedTarget: 10,
      candidateBudget: 1,
      stageBatchSize: 1,
      maxRuntimeMs: null,
      spaces: [{ id: "ema_core", labelKo: "EMA" }],
    }));
    saveSearchPlan(job.id, {
      ...stalePlan,
      candidateBudgetUsed: 0,
      uniqueEvaluatedCount: 0,
      globalSeenHashes: [],
      spaces: stalePlan.spaces.map((space) => ({ ...space, budgetSpent: 0 })),
      campaignStartedAtMs: Date.now(),
    }, store);

    const evaluate = vi.fn(async () => {
      throw new Error("No new evaluation may run after recovered budget exhaustion.");
    });
    const result = await runOrchestratedSearchJob({
      jobId: job.id,
      storeOptions: store,
      windows: [{ id: "fixture", label: "fixture", requestedFrom: 0, requestedTo: 1, requiredForPass: true }],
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
      scoreWeights: { returnWeight: 1, mddWeight: 0.5 },
      costStressScenarios: [],
      jitterConfig: {
        enabled: false,
        sampleCount: 1,
        mutationScale: 0.1,
        seed: 19,
        minimumPassRate: 0,
        maximumScoreDropRatio: 1,
        parameterRanges: config().parameterRanges,
      },
      preloadedCandlesByKey: {},
      evaluate,
    });

    const recoveredPlan = getSearchPlan(job.id, store);
    expect(result.finalStopReason).toBe("MAX_CANDIDATE_BUDGET");
    expect(recoveredPlan?.candidateBudgetUsed).toBe(1);
    expect(recoveredPlan?.uniqueEvaluatedCount).toBe(1);
    expect(recoveredPlan?.globalSeenHashes).toContain(trial.paramsHash);
    expect(evaluate).not.toHaveBeenCalled();
    expect(listSearchTrials(job.id, store)).toHaveLength(1);
    expect(getSearchJob(job.id, store)?.checkpoint.completedIterations).toBe(1);
  });

  it("replays a persisted trial after process loss before its checkpoint is written", async () => {
    const store = isolatedStore();
    const job = createSearchJob(config(), store);
    markSearchJobRunning(job.id, store);
    const candidate = generateRandomCandidate({
      jobId: job.id,
      iteration: 0,
      random: createSeededRandom(job.config.seed),
      baseParams: GENERIC_SEARCH_BASELINE_PARAMS,
      parameterRanges: job.config.parameterRanges,
      searchVersion: job.config.searchVersion,
    });
    saveSearchTrial({
      jobId: job.id,
      iteration: candidate.iteration,
      searchSpaceId: "ema_core",
      candidateId: candidate.candidateId,
      params: candidate.params,
      paramsHash: candidate.paramsHash,
      generatorType: "random",
      parentCandidateIds: [],
      score: 1,
      passed: true,
      failureReasons: [],
      windowResults: [],
      costStressResults: [],
      jitterResults: [],
      durationMs: 1,
      createdAt: candidate.createdAt,
    }, store);
    // Simulate process exit immediately after the immutable trial write. The
    // authoritative runner checkpoint still points at iteration zero.
    expect(getSearchJob(job.id, store)?.checkpoint).toMatchObject({
      completedIterations: 0,
      nextIteration: 0,
    });

    const evaluatedIterations: number[] = [];
    const result = await runSearchJob({
      jobId: job.id,
      storeOptions: store,
      windows: [{ id: "fixture", label: "fixture", requestedFrom: 0, requestedTo: 1, requiredForPass: true }],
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
      scoreWeights: { returnWeight: 1, mddWeight: 0.5 },
      costStressScenarios: [],
      jitterConfig: {
        enabled: false,
        sampleCount: 1,
        mutationScale: 0.1,
        seed: 19,
        minimumPassRate: 0,
        maximumScoreDropRatio: 1,
        parameterRanges: config().parameterRanges,
      },
      preloadedCandlesByKey: {},
      evaluate: async ({ candidate: evaluated }) => {
        evaluatedIterations.push(evaluated.iteration);
        throw new Error("isolated next-candidate evaluator failure");
      },
    });

    expect(evaluatedIterations).toEqual([1, 2, 3]);
    expect(result.stopReason).toBe("max_iterations");
    expect(result.statistics).toMatchObject({ generated: 4, evaluated: 4, passed: 1 });
    expect(getSearchJob(job.id, store)?.checkpoint.completedIterations).toBe(4);
    expect(listSearchTrials(job.id, store).map((trial) => trial.iteration)).toEqual([0, 1, 2, 3]);
  });
});
