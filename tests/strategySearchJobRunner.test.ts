import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  StrategySearchJobRunnerError,
  StrategySearchJobStateError,
  assertJobStateTransition,
  canTransitionJobState,
  createSearchJob,
  getSearchJob,
  getSearchTrial,
  isTerminalJobStatus,
  listSearchTrials,
  readRunnerPayloadFromCheckpoint,
  requestSearchJobCancel,
  requestSearchJobPause,
  resumeSearchJobForRun,
  runSearchJob,
  throwIfEvaluationCancelled,
  toJobStateLabel,
  type StrategySearchCompleteCandidateEvaluation,
  type StrategySearchConfig,
  type EvaluateCompleteCandidateInput,
} from "../src/lib/rextora/strategySearch";
import { saveJobExecutionProfile } from "../src/lib/rextora/strategySearch/jobExecutionProfile";
import { getPersistedJitterPassStatus } from "../src/lib/rextora/strategySearch/persistedJitterGate";
import {
  readResearchResultsProjectionReadOnly,
  researchResultsProjectionPath,
} from "../src/lib/rextora/strategySearch/resultsProjectionStore";
import { ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";

const tempRoots: string[] = [];

function makeTempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-run-"));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function sampleConfig(
  overrides: Partial<StrategySearchConfig> = {},
): StrategySearchConfig {
  return {
    searchVersion: "1",
    strategyTemplateId: "template_search_base",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    dataVersion: "binance-v1",
    seed: 42,
    generatorType: "random",
    maxIterations: 5,
    parameterRanges: [
      { key: "ema_fast", min: 10, max: 40, step: 1, valueType: "integer" },
      { key: "ema_mid", min: 20, max: 60, step: 1, valueType: "integer" },
    ],
    evaluationWindows: [
      {
        id: "w1",
        label: "recent",
        fromOpenTime: 1_700_000_000_000,
        toOpenTime: 1_700_100_000_000,
      },
    ],
    passCriteria: { minTradeCount: 1, requireAllWindowsPass: true },
    costStress: { enabled: false, multipliers: [1] },
    jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
    ...overrides,
  };
}

function evalFixtures() {
  return {
    windows: [
      {
        id: "w1",
        label: "recent",
        requestedFrom: 1_700_000_000_000,
        requestedTo: 1_700_100_000_000,
        requiredForPass: true,
      },
    ],
    balance: 10_000,
    baseCostConfig: {
      feeRate: 0.0004,
      slippageRate: 0.0002,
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
    costStressScenarios: [] as const,
    jitterConfig: {
      enabled: false,
      sampleCount: 1,
      mutationScale: 0.1,
      seed: 1,
      minimumPassRate: 0,
      maximumScoreDropRatio: 1,
      parameterRanges: [
        { key: "ema_fast", min: 10, max: 40, step: 1, valueType: "integer" as const },
      ],
    },
  };
}

function mockEval(
  scoreFor: (input: EvaluateCompleteCandidateInput, call: number) => number,
  options?: { failCalls?: Set<number>; passScore?: number },
): (input: EvaluateCompleteCandidateInput) => Promise<StrategySearchCompleteCandidateEvaluation> {
  let call = 0;
  return async (input) => {
    call += 1;
    if (options?.failCalls?.has(call)) {
      throw new Error(`eval boom #${call}`);
    }
    const score = scoreFor(input, call);
    const passed = score >= (options?.passScore ?? 0);
    return {
      candidateId: input.candidate.candidateId,
      paramsHash: input.candidate.paramsHash,
      baseEvaluation: {
        candidateId: input.candidate.candidateId,
        paramsHash: input.candidate.paramsHash,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        windows: [],
        costConfig: {
          feeRate: 0,
          slippageRate: 0,
          fundingRate: 0,
          applyFunding: false,
          applySpread: false,
          spreadRate: 0,
        },
        startedAt: "2024-01-01T00:00:00.000Z",
        completedAt: "2024-01-01T00:00:01.000Z",
        durationMs: 1,
      },
      basePass: {
        passed,
        requiredWindowCount: 1,
        passedRequiredWindowCount: passed ? 1 : 0,
        failedRequiredWindowCount: passed ? 0 : 1,
        issues: [],
      },
      baseScore: {
        finalScore: score,
        breakdown: {
          returnReward: score,
          mddPenalty: 0,
          profitFactorReward: 0,
          winRateReward: 0,
          tradeAdequacy: 0,
          negativeMonthPenalty: 0,
          consistency: 0,
          weightedReturn: score,
          weightedMdd: 0,
          weightedProfitFactor: 0,
          weightedWinRate: 0,
          weightedTradeAdequacy: 0,
          weightedNegativeMonth: 0,
          weightedConsistency: 0,
        },
        weights: evalFixtures().scoreWeights,
        requiredWindowCount: 1,
      },
      costStressResults: [],
      costStressPassed: true,
      jitterResult: {
        enabled: false,
        jitterPassed: true,
        sampleCount: 0,
        passedSampleCount: 0,
        failedSampleCount: 0,
        passRate: 1,
        averageScore: null,
        minimumScore: null,
        maximumScore: null,
        averageScoreDropRatio: null,
        maximumObservedScoreDropRatio: null,
        baseScore: score,
        samples: [],
      },
      finalPassed: passed,
      startedAt: "2024-01-01T00:00:00.000Z",
      completedAt: "2024-01-01T00:00:01.000Z",
      durationMs: 1,
    };
  };
}

describe("strategySearch jobState transitions", () => {
  it("maps conceptual labels onto persisted statuses", () => {
    expect(toJobStateLabel("queued")).toBe("CREATED");
    expect(toJobStateLabel("running")).toBe("RUNNING");
    expect(toJobStateLabel("paused")).toBe("PAUSED");
    expect(toJobStateLabel("cancel_requested")).toBe("CANCELLING");
    expect(toJobStateLabel("cancelled")).toBe("CANCELLED");
    expect(toJobStateLabel("completed")).toBe("COMPLETED");
    expect(toJobStateLabel("failed")).toBe("FAILED");
  });

  it("allows valid transitions and rejects invalid ones", () => {
    expect(canTransitionJobState("queued", "running")).toBe(true);
    expect(canTransitionJobState("running", "completed")).toBe(true);
    expect(canTransitionJobState("running", "pause_requested")).toBe(true);
    expect(canTransitionJobState("paused", "queued")).toBe(true);
    expect(canTransitionJobState("completed", "running")).toBe(false);
    expect(canTransitionJobState("queued", "completed")).toBe(false);
    expect(() => assertJobStateTransition("failed", "running")).toThrow(
      StrategySearchJobStateError,
    );
    expect(isTerminalJobStatus("completed")).toBe(true);
    expect(isTerminalJobStatus("running")).toBe(false);
  });
});

describe("strategySearch jobRunner", () => {
  it("rejects a legacy genetic job before changing state or creating trials", async () => {
    const root = makeTempRoot();
    const opts = { rootDir: root };
    const job = createSearchJob(
      sampleConfig({ generatorType: "genetic", maxIterations: 1 }),
      opts,
    );

    await expect(
      runSearchJob({
        jobId: job.id,
        storeOptions: opts,
        ...evalFixtures(),
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_GENERATOR" });

    expect(getSearchJob(job.id, opts)?.status).toBe("queued");
    expect(listSearchTrials(job.id, opts)).toHaveLength(0);
  });

  it("runs full execution until maxIterations", async () => {
    const root = makeTempRoot();
    const opts = { rootDir: root };
    const job = createSearchJob(sampleConfig({ maxIterations: 3 }), opts);
    const scores = [1, 5, 3];
    const result = await runSearchJob({
      jobId: job.id,
      storeOptions: opts,
      ...evalFixtures(),
      evaluate: mockEval((_i, call) => scores[call - 1]!),
    });
    expect(result.stopReason).toBe("max_iterations");
    expect(result.job.status).toBe("completed");
    expect(result.statistics.generated).toBe(3);
    expect(result.statistics.evaluated).toBe(3);
    expect(result.statistics.bestScore).toBeNull();
    expect(result.job.checkpoint.bestCandidate).toBeNull();
    expect(listSearchTrials(job.id, opts)).toHaveLength(3);
    expect(listSearchTrials(job.id, opts).every((trial) => trial.lookAheadAudit)).toBe(true);
    expect(
      result.job.checkpoint.bestByCompatibilityGroup?.find(
        (row) => row.rankingCompatibilityGroup === "safe_execution_price_v1",
      )?.bestCandidate?.score,
    ).toBe(5);
    expect(result.job.checkpoint.completedIterations).toBe(3);
  });

  it("writes a complete Results projection from the terminal Search lifecycle", async () => {
    const root = makeTempRoot();
    const opts = { rootDir: path.join(root, "strategy-search") };
    const previousStrategiesDir = process.env.REXTORA_STRATEGIES_DIR;
    const previousDataDir = process.env.REXTORA_DATA_DIR;
    process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
    process.env.REXTORA_DATA_DIR = root;
    try {
      ensureStrategyStore();
      const job = createSearchJob(sampleConfig({ maxIterations: 1 }), opts);
      const result = await runSearchJob({
        jobId: job.id,
        storeOptions: opts,
        ...evalFixtures(),
        evaluate: mockEval(() => 1),
      });

      const projection = readResearchResultsProjectionReadOnly(job.id, opts);
      expect(result.job.status).toBe("completed");
      expect(projection?.projection).toMatchObject({
        jobId: job.id,
        completeness: "complete",
        summary: { jobId: job.id, status: "completed" },
      });

      const beforeDuplicateRun = fs.readFileSync(researchResultsProjectionPath(job.id, opts));
      await expect(runSearchJob({
        jobId: job.id,
        storeOptions: opts,
        ...evalFixtures(),
        evaluate: mockEval(() => 1),
      })).rejects.toBeInstanceOf(StrategySearchJobRunnerError);
      expect(fs.readFileSync(researchResultsProjectionPath(job.id, opts))).toEqual(beforeDuplicateRun);
    } finally {
      if (previousStrategiesDir === undefined) delete process.env.REXTORA_STRATEGIES_DIR;
      else process.env.REXTORA_STRATEGIES_DIR = previousStrategiesDir;
      if (previousDataDir === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previousDataDir;
    }
  });

  it("recovers from one transient checkpoint rename failure within the configured retry bound", async () => {
    const root = makeTempRoot();
    const opts = { rootDir: root };
    const job = createSearchJob(sampleConfig({ maxIterations: 1 }), opts);
    const jobPath = path.join(root, "jobs", `${job.id}.json`);
    const originalRename = fs.renameSync.bind(fs);
    let armed = false;
    let injectedFailures = 0;
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (armed && injectedFailures === 0 && String(to) === jobPath && String(from).includes(".tmp.")) {
        injectedFailures += 1;
        const error = new Error("injected transient checkpoint write failure") as NodeJS.ErrnoException;
        error.code = "EIO";
        throw error;
      }
      return originalRename(from, to);
    });

    try {
      const result = await runSearchJob({
        jobId: job.id,
        storeOptions: opts,
        ...evalFixtures(),
        maxCheckpointRetries: 2,
        evaluate: async (input) => {
          const evaluation = await mockEval(() => 1)(input);
          armed = true;
          return evaluation;
        },
      });

      expect(injectedFailures).toBe(1);
      expect(result.stopReason).toBe("max_iterations");
      expect(result.job.status).toBe("completed");
      expect(result.job.checkpoint.completedIterations).toBe(1);
      expect(listSearchTrials(job.id, opts)).toHaveLength(1);
      expect(getSearchJob(job.id, opts)?.checkpoint.completedIterations).toBe(1);
    } finally {
      renameSpy.mockRestore();
    }
  });

  it("stops after checkpoint retries are exhausted and resumes the persisted trial without reevaluation", async () => {
    const root = makeTempRoot();
    const opts = { rootDir: root };
    const job = createSearchJob(sampleConfig({ maxIterations: 1 }), opts);
    const jobPath = path.join(root, "jobs", `${job.id}.json`);
    const originalRename = fs.renameSync.bind(fs);
    let armed = false;
    let injectedFailures = 0;
    let evaluationCalls = 0;
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (
        armed && injectedFailures < 3 && String(to) === jobPath && String(from).includes(".tmp.")
      ) {
        injectedFailures += 1;
        const error = new Error("injected persistent checkpoint write failure") as NodeJS.ErrnoException;
        error.code = "EIO";
        throw error;
      }
      return originalRename(from, to);
    });

    try {
      await expect(runSearchJob({
        jobId: job.id,
        storeOptions: opts,
        ...evalFixtures(),
        maxCheckpointRetries: 2,
        evaluate: async (input) => {
          evaluationCalls += 1;
          const evaluation = await mockEval(() => 1)(input);
          armed = true;
          return evaluation;
        },
      })).rejects.toMatchObject({
        code: "FATAL",
        message: "checkpoint write failed after retries",
      });

      const failed = getSearchJob(job.id, opts);
      expect(injectedFailures).toBe(3);
      expect(evaluationCalls).toBe(1);
      expect(failed?.status).toBe("failed");
      expect(failed?.failureMessage).toContain("checkpoint write failed after retries");
      expect(listSearchTrials(job.id, opts)).toHaveLength(1);
      expect(readResearchResultsProjectionReadOnly(job.id, opts)?.projection.completeness).toBe("partial");

      resumeSearchJobForRun(job.id, opts);
      const recovered = await runSearchJob({
        jobId: job.id,
        storeOptions: opts,
        ...evalFixtures(),
        maxCheckpointRetries: 2,
        evaluate: async (input) => {
          evaluationCalls += 1;
          return mockEval(() => 2)(input);
        },
      });
      expect(recovered.job.status).toBe("completed");
      expect(recovered.job.checkpoint.completedIterations).toBe(1);
      expect(evaluationCalls).toBe(1);
      expect(listSearchTrials(job.id, opts)).toHaveLength(1);
    } finally {
      renameSpy.mockRestore();
    }
  });

  it("persists customer-usable cost-stress scenario descriptors with each trial", async () => {
    const root = makeTempRoot();
    const opts = { rootDir: root };
    const job = createSearchJob(sampleConfig({ maxIterations: 1 }), opts);
    const evaluateBase = mockEval(() => 17);

    await runSearchJob({
      jobId: job.id,
      storeOptions: opts,
      ...evalFixtures(),
      evaluate: async (input) => {
        const evaluation = await evaluateBase(input);
        evaluation.costStressResults = [{
          scenario: {
            id: "fee-slippage-2x",
            label: "수수료·슬리피지 2배",
            requiredForPass: true,
            feeMultiplier: 2,
            slippageMultiplier: 2,
            fundingMultiplier: 1,
            spreadMultiplier: 1,
            costGuardKMultiplier: 1,
          },
          costConfig: evaluation.baseEvaluation.costConfig,
          evaluation: evaluation.baseEvaluation,
          pass: evaluation.basePass,
          score: evaluation.baseScore,
          passed: false,
        }];
        evaluation.costStressPassed = false;
        evaluation.finalPassed = false;
        return evaluation;
      },
    });

    const [trial] = listSearchTrials(job.id, opts);
    expect(trial?.costStressResults).toEqual([
      expect.objectContaining({
        scenarioId: "fee-slippage-2x",
        scenarioLabelKo: "수수료·슬리피지 2배",
        requiredForPass: true,
        passed: false,
        feeMultiplier: 2,
        slippageMultiplier: 2,
        fundingMultiplier: 1,
        spreadMultiplier: 1,
        costGuardKMultiplier: 1,
      }),
    ]);
  });

  it("persists raw required-window objective evidence separately from the diagnostic score", async () => {
    const root = makeTempRoot();
    const opts = { rootDir: root };
    const job = createSearchJob(sampleConfig({ maxIterations: 1 }), opts);
    const evaluateBase = mockEval(() => 17);
    const execution = evalFixtures();
    execution.jitterConfig = {
      ...execution.jitterConfig,
      enabled: true,
      sampleCount: 1,
      minimumPassRate: 1,
      maximumScoreDropRatio: 0.35,
    };
    saveJobExecutionProfile(job.id, {
      version: 1,
      balance: execution.balance,
      baseCostConfig: execution.baseCostConfig,
      passPolicy: execution.passPolicy,
      scoreWeights: execution.scoreWeights,
      rankingObjective: "maximize_total_return",
      costStressScenarios: [],
      jitterConfig: execution.jitterConfig,
      dataRef: {
        availableFrom: execution.windows[0]!.requestedFrom,
        availableTo: execution.windows[0]!.requestedTo,
        source: "preloaded",
      },
    }, opts);

    await runSearchJob({
      jobId: job.id,
      storeOptions: opts,
      ...execution,
      evaluate: async (input) => {
        const evaluation = await evaluateBase(input);
        evaluation.baseEvaluation.windows = [{
          window: input.windows[0]!,
          symbol: input.symbols[0]!,
          timeframe: input.timeframe,
          candidateId: input.candidate.candidateId,
          paramsHash: input.candidate.paramsHash,
          metrics: {
            startingBalance: 10_000,
            endingBalance: 34_000,
            totalReturn: 2.4,
            mdd: -0.4,
            trades: 24,
            winRate: 0.7,
            profitFactor: 1.6,
            monthlyReturns: [],
            negativeMonths: 0,
            feeTotal: 0,
            slippageTotal: 0,
          },
          tradeCount: 24,
          processedCandleCount: 100,
          firstProcessedOpenTime: input.windows[0]!.requestedFrom,
          lastProcessedOpenTime: input.windows[0]!.requestedTo,
          durationMs: 1,
        }];
        evaluation.jitterResult = {
          enabled: true,
          jitterPassed: true,
          sampleCount: 1,
          passedSampleCount: 1,
          failedSampleCount: 0,
          passRate: 1,
          averageScore: 3,
          minimumScore: 3,
          maximumScore: 3,
          averageScoreDropRatio: 0.82,
          maximumObservedScoreDropRatio: 0.82,
          rankingObjective: "maximize_total_return",
          averageObjectiveDropRatio: 0.1,
          maximumObservedObjectiveDropRatio: 0.1,
          baseScore: 17,
          samples: [{
            sampleIndex: 0,
            candidateId: `${input.candidate.candidateId}_jitter`,
            paramsHash: "jitter-sample-params-hash",
            pass: evaluation.basePass,
            score: { ...evaluation.baseScore, finalScore: 3 },
            scoreDropRatio: 0.82,
            objectiveValue: 2.16,
            objectiveDropRatio: 0.1,
            evaluationSummary: {
              windowCount: 1,
              symbolCount: 1,
              meanTotalReturn: 2.16,
              meanMdd: -0.2,
              durationMs: 1,
            },
          }],
        };
        evaluation.finalPassed = true;
        return evaluation;
      },
    });

    const [trial] = listSearchTrials(job.id, opts);
    expect(trial?.score).toBe(17);
    expect(trial?.rankingObjective).toBe("maximize_total_return");
    expect(trial?.rankingValue).toBe(2.4);
    expect(trial?.jitterResults).toEqual([
      expect.objectContaining({
        passed: true,
        score: 3,
        objectiveValue: 2.16,
        objectiveDropRatio: 0.1,
      }),
    ]);
    expect(getPersistedJitterPassStatus(trial!)).toBe(true);
  });

  it("restores the persisted ranking objective when a paused job resumes", async () => {
    const root = makeTempRoot();
    const opts = { rootDir: root };
    const job = createSearchJob(sampleConfig({ maxIterations: 2 }), opts);
    const execution = evalFixtures();
    saveJobExecutionProfile(job.id, {
      version: 1,
      balance: execution.balance,
      baseCostConfig: execution.baseCostConfig,
      passPolicy: execution.passPolicy,
      scoreWeights: execution.scoreWeights,
      rankingObjective: "maximize_total_return",
      costStressScenarios: [],
      jitterConfig: execution.jitterConfig,
      dataRef: {
        availableFrom: execution.windows[0]!.requestedFrom,
        availableTo: execution.windows[0]!.requestedTo,
        source: "preloaded",
      },
    }, opts);

    const evaluateWithReturn = async (
      input: EvaluateCompleteCandidateInput,
      totalReturn: number,
    ) => {
      const evaluation = await mockEval(() => 1)(input);
      evaluation.baseEvaluation.windows = [{
        window: input.windows[0]!,
        symbol: input.symbols[0]!,
        timeframe: input.timeframe,
        candidateId: input.candidate.candidateId,
        paramsHash: input.candidate.paramsHash,
        metrics: {
          startingBalance: 10_000,
          endingBalance: 10_000 * (1 + totalReturn),
          totalReturn,
          mdd: -0.1,
          trades: 24,
          winRate: 0.5,
          profitFactor: 1.2,
          monthlyReturns: [],
          negativeMonths: 0,
          feeTotal: 0,
          slippageTotal: 0,
        },
        tradeCount: 24,
        processedCandleCount: 100,
        firstProcessedOpenTime: input.windows[0]!.requestedFrom,
        lastProcessedOpenTime: input.windows[0]!.requestedTo,
        durationMs: 1,
      }];
      return evaluation;
    };

    let evaluationCount = 0;
    const paused = await runSearchJob({
      jobId: job.id,
      storeOptions: opts,
      ...execution,
      evaluate: async (input) => {
        evaluationCount += 1;
        if (evaluationCount === 1) requestSearchJobPause(job.id, opts);
        return evaluateWithReturn(input, 0.1);
      },
    });

    expect(paused.job.status).toBe("paused");
    expect(listSearchTrials(job.id, opts)).toMatchObject([{
      rankingObjective: "maximize_total_return",
      rankingValue: 0.1,
    }]);

    resumeSearchJobForRun(job.id, opts);
    const resumed = await runSearchJob({
      jobId: job.id,
      storeOptions: opts,
      ...execution,
      evaluate: (input) => evaluateWithReturn(input, 0.2),
    });

    expect(resumed.job.status).toBe("completed");
    expect(listSearchTrials(job.id, opts)).toMatchObject([
      { rankingObjective: "maximize_total_return", rankingValue: 0.1 },
      { rankingObjective: "maximize_total_return", rankingValue: 0.2 },
    ]);
  });

  it("omits objective-specific trial metadata for legacy balanced searches", async () => {
    const root = makeTempRoot();
    const opts = { rootDir: root };
    const job = createSearchJob(sampleConfig({ maxIterations: 1 }), opts);

    await runSearchJob({
      jobId: job.id,
      storeOptions: opts,
      ...evalFixtures(),
      evaluate: mockEval(() => 1),
    });

    const [trial] = listSearchTrials(job.id, opts);
    expect(trial).not.toHaveProperty("rankingObjective");
    expect(trial).not.toHaveProperty("rankingValue");
  });

  it("never overwrites best candidate with a worse score", async () => {
    const root = makeTempRoot();
    const opts = { rootDir: root };
    const job = createSearchJob(sampleConfig({ maxIterations: 3 }), opts);
    const result = await runSearchJob({
      jobId: job.id,
      storeOptions: opts,
      ...evalFixtures(),
      evaluate: mockEval((_i, call) => [10, 2, 7][call - 1]!),
    });
    expect(result.job.checkpoint.bestCandidate).toBeNull();
    expect(result.statistics.bestScore).toBeNull();
    expect(
      result.job.checkpoint.bestByCompatibilityGroup?.find(
        (row) => row.rankingCompatibilityGroup === "safe_execution_price_v1",
      )?.bestCandidate?.score,
    ).toBe(10);
  });

  it("persists successful base-evaluation market regime evidence with the trial", async () => {
    const root = makeTempRoot();
    const opts = { rootDir: root };
    const job = createSearchJob(sampleConfig({ maxIterations: 1 }), opts);
    const evaluateBase = mockEval(() => 1);
    await runSearchJob({
      jobId: job.id,
      storeOptions: opts,
      ...evalFixtures(),
      evaluate: async (input) => {
        const evaluation = await evaluateBase(input);
        evaluation.baseEvaluation.windows = [{
          window: input.windows[0]!,
          symbol: input.symbols[0]!,
          timeframe: input.timeframe,
          candidateId: input.candidate.candidateId,
          paramsHash: input.candidate.paramsHash,
          metrics: {
            startingBalance: 10_000, endingBalance: 10_100, totalReturn: 0.01,
            mdd: 0, trades: 0, winRate: 0, profitFactor: 0, monthlyReturns: [],
            negativeMonths: 0, feeTotal: 0, slippageTotal: 0,
          },
          tradeCount: 0,
          processedCandleCount: 100,
          firstProcessedOpenTime: input.windows[0]!.requestedFrom,
          lastProcessedOpenTime: input.windows[0]!.requestedTo,
          durationMs: 1,
          marketRegimeEvidence: {
            version: "entry_market_regime_v2",
            candleSha256: "a".repeat(64),
            regimeContextEvidence: null,
            lookbackDays: 30,
            trendThreshold: 0.1,
            highVolatilityAnnualizedThreshold: 0.8,
            asOfRule: "last_completed_utc_day_before_entry",
            candidateId: input.candidate.candidateId,
            paramsHash: input.candidate.paramsHash,
            symbol: input.symbols[0]!,
            timeframe: input.timeframe,
            windowId: input.windows[0]!.id,
            requestedFrom: input.windows[0]!.requestedFrom,
            requestedTo: input.windows[0]!.requestedTo,
            engineCostModel: "safe_execution_price_v1",
            tradeCount: 0,
            classifiedTradeCount: 0,
            unclassifiedTradeCount: 0,
            missingOutcomeCount: 0,
            regimes: [],
          },
          riskConcentrationEvidence: {
            version: "monthly_profit_concentration_v1",
            candleSha256: "a".repeat(64),
            candidateId: input.candidate.candidateId,
            paramsHash: input.candidate.paramsHash,
            symbol: input.symbols[0]!,
            timeframe: input.timeframe,
            windowId: input.windows[0]!.id,
            requestedFrom: input.windows[0]!.requestedFrom,
            requestedTo: input.windows[0]!.requestedTo,
            engineCostModel: "safe_execution_price_v1",
            source: "canonical_backtest_monthly_returns_netPnlUsdt",
            activeMonthCount: 0,
            positiveMonthCount: 0,
            positiveNetPnlUsdt: 0,
            largestPositiveMonthNetPnlUsdt: 0,
            largestPositiveMonthShare: null,
            status: "insufficient_evidence",
            months: [],
          },
        }];
        return evaluation;
      },
    });

    const [trial] = listSearchTrials(job.id, opts);
    expect(trial?.windowResults).toMatchObject([{
      windowId: "w1",
      windowLabel: "recent",
      requestedFrom: 1_700_000_000_000,
      requestedTo: 1_700_100_000_000,
      requiredForPass: true,
      symbol: "BTCUSDT",
      totalReturn: 0.01,
      mdd: 0,
      trades: 0,
      winRate: 0,
      profitFactor: 0,
    }]);
    expect(trial?.marketRegimeEvidence).toMatchObject([{
      candidateId: trial?.candidateId,
      paramsHash: trial?.paramsHash,
      windowId: "w1",
      candleSha256: "a".repeat(64),
      tradeCount: 0,
    }]);
    expect(trial?.riskConcentrationEvidence).toMatchObject([{
      candidateId: trial?.candidateId,
      paramsHash: trial?.paramsHash,
      windowId: "w1",
      candleSha256: "a".repeat(64),
      status: "insufficient_evidence",
      months: [],
    }]);
  });

  it("recovers from candidate evaluation failures and continues", async () => {
    const root = makeTempRoot();
    const opts = { rootDir: root };
    const job = createSearchJob(sampleConfig({ maxIterations: 3 }), opts);
    const result = await runSearchJob({
      jobId: job.id,
      storeOptions: opts,
      ...evalFixtures(),
      evaluate: mockEval((_i, call) => 4, { failCalls: new Set([2]) }),
    });
    expect(result.job.status).toBe("completed");
    expect(result.statistics.errors).toBe(1);
    expect(result.statistics.evaluated).toBe(3);
    expect(result.statistics.failed).toBeGreaterThanOrEqual(1);
    const trial1 = getSearchTrial(job.id, 1, opts);
    expect(trial1?.failureReasons[0]?.code).toBeTruthy();
    expect(listSearchTrials(job.id, opts).some((trial) => trial.lookAheadAudit)).toBe(true);
  });

  it("does not persist look-ahead proof when evaluator execution fails", async () => {
    const root = makeTempRoot();
    const opts = { rootDir: root };
    const job = createSearchJob(sampleConfig({ maxIterations: 1 }), opts);
    await runSearchJob({
      jobId: job.id,
      storeOptions: opts,
      ...evalFixtures(),
      evaluate: mockEval(() => 1, { failCalls: new Set([1]) }),
    });

    const [trial] = listSearchTrials(job.id, opts);
    expect(trial).toBeTruthy();
    expect(trial?.lookAheadAudit).toBeUndefined();
  });

  it("stops at the runtime deadline without persisting an in-flight candidate", async () => {
    const root = makeTempRoot();
    const opts = { rootDir: root };
    const job = createSearchJob(sampleConfig({ maxIterations: 3 }), opts);
    const successfulEvaluation = mockEval(() => 1);
    let calls = 0;
    const result = await runSearchJob({
      jobId: job.id,
      storeOptions: opts,
      ...evalFixtures(),
      deadlineAtMs: Date.now() + 500,
      evaluate: async (input) => {
        calls += 1;
        if (calls === 2) {
          await new Promise((resolve) => setTimeout(resolve, 550));
          await throwIfEvaluationCancelled(input.shouldCancel);
        }
        return successfulEvaluation(input);
      },
    });

    expect(result.stopReason).toBe("max_runtime");
    expect(result.job.status).toBe("completed");
    expect(calls).toBe(2);
    expect(result.iterationsCompletedThisRun).toBe(1);
    expect(listSearchTrials(job.id, opts)).toHaveLength(1);
    expect(result.job.checkpoint.completedIterations).toBe(1);
    expect(readRunnerPayloadFromCheckpoint(result.job.checkpoint)?.stopReason).toBe(
      "max_runtime",
    );
  });

  it("stops on cancellation", async () => {
    const root = makeTempRoot();
    const opts = { rootDir: root };
    const job = createSearchJob(sampleConfig({ maxIterations: 20 }), opts);
    let calls = 0;
    const result = await runSearchJob({
      jobId: job.id,
      storeOptions: opts,
      ...evalFixtures(),
      evaluate: async (input) => {
        calls += 1;
        if (calls === 2) {
          requestSearchJobCancel(job.id, opts);
        }
        return mockEval(() => 1)(input);
      },
    });
    expect(result.stopReason).toBe("cancelled");
    expect(result.job.status).toBe("cancelled");
    // Call 2 requested cancel and returned; post-evaluate checkpoint discards it.
    expect(calls).toBe(2);
    expect(result.iterationsCompletedThisRun).toBe(1);
    expect(listSearchTrials(job.id, opts)).toHaveLength(1);
  });

  it("pauses cooperatively and leaves job paused", async () => {
    const root = makeTempRoot();
    const opts = { rootDir: root };
    const job = createSearchJob(sampleConfig({ maxIterations: 20 }), opts);
    let calls = 0;
    const result = await runSearchJob({
      jobId: job.id,
      storeOptions: opts,
      ...evalFixtures(),
      evaluate: async (input) => {
        calls += 1;
        if (calls === 1) {
          requestSearchJobPause(job.id, opts);
        }
        return mockEval(() => 2)(input);
      },
    });
    expect(result.stopReason).toBe("paused");
    expect(result.job.status).toBe("paused");
    const payload = readRunnerPayloadFromCheckpoint(result.job.checkpoint);
    expect(payload?.jobStatus).toBe("paused");
    expect(payload?.statistics.evaluated).toBeGreaterThanOrEqual(1);
  });

  it("fails fatally on corrupt checkpoint", async () => {
    const root = makeTempRoot();
    const opts = { rootDir: root };
    const job = createSearchJob(sampleConfig({ maxIterations: 2 }), opts);
    // Force a corrupt payload via direct file edit after start path
    const file = path.join(root, "jobs", `${job.id}.json`);
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as {
      status: string;
      checkpoint: { randomState: string | null };
    };
    raw.status = "running";
    raw.checkpoint.randomState = "{not-json";
    fs.writeFileSync(file, JSON.stringify(raw));

    await expect(
      runSearchJob({
        jobId: job.id,
        storeOptions: opts,
        ...evalFixtures(),
        evaluate: mockEval(() => 1),
      }),
    ).rejects.toMatchObject({ code: "CORRUPT_CHECKPOINT" });

    const failed = getSearchJob(job.id, opts);
    expect(failed?.status).toBe("failed");
  });

  it("rejects running a terminal job", async () => {
    const root = makeTempRoot();
    const opts = { rootDir: root };
    const job = createSearchJob(sampleConfig({ maxIterations: 1 }), opts);
    await runSearchJob({
      jobId: job.id,
      storeOptions: opts,
      ...evalFixtures(),
      evaluate: mockEval(() => 1),
    });
    await expect(
      runSearchJob({
        jobId: job.id,
        storeOptions: opts,
        ...evalFixtures(),
        evaluate: mockEval(() => 1),
      }),
    ).rejects.toBeInstanceOf(StrategySearchJobRunnerError);
  });

  it("requires resume before running a paused job", async () => {
    const root = makeTempRoot();
    const opts = { rootDir: root };
    const job = createSearchJob(sampleConfig({ maxIterations: 5 }), opts);
    let calls = 0;
    await runSearchJob({
      jobId: job.id,
      storeOptions: opts,
      ...evalFixtures(),
      evaluate: async (input) => {
        calls += 1;
        if (calls === 1) requestSearchJobPause(job.id, opts);
        return mockEval(() => 1)(input);
      },
    });
    await expect(
      runSearchJob({
        jobId: job.id,
        storeOptions: opts,
        ...evalFixtures(),
        evaluate: mockEval(() => 1),
      }),
    ).rejects.toMatchObject({ code: "INVALID_STATE" });

    resumeSearchJobForRun(job.id, opts);
    const resumed = await runSearchJob({
      jobId: job.id,
      storeOptions: opts,
      ...evalFixtures(),
      evaluate: mockEval(() => 3),
    });
    expect(resumed.job.status).toBe("completed");
  });
});
