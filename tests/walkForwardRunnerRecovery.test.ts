import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../components/rextora/strategySearch/formDefaults";
import {
  createStrategySearchJobApi,
  getSearchJob,
  getSearchTrial,
  resetSearchJobExecutionRegistryForTests,
  startStrategySearchJobApi,
  waitForSearchJobExecution,
  type EvaluateCompleteCandidateInput,
  type StrategySearchCompleteCandidateEvaluation,
} from "../src/lib/rextora/strategySearch";
import { getJobExecutionProfile } from "../src/lib/rextora/strategySearch/jobExecutionProfile";
import { generateSyntheticCandlesForRange } from "../src/lib/rextora/data/ohlcvTypes";
import {
  markSearchJobCompleted,
  markSearchJobInterrupted,
  markSearchJobRunning,
  resumeSearchJob,
} from "../src/lib/rextora/strategySearch/jobStore";
import {
  startWalkForwardResearchInBackground,
  runWalkForwardResearch,
  waitForWalkForwardResearch,
} from "../src/lib/rextora/strategySearch/walkForwardRunner";
import {
  createWalkForwardProtocol,
  type WalkForwardProtocolInput,
} from "../src/lib/rextora/strategySearch/walkForwardProtocol";
import { saveWalkForwardProtocol } from "../src/lib/rextora/strategySearch/walkForwardProtocolStore";
import {
  getWalkForwardRunState,
  initializeWalkForwardRun,
} from "../src/lib/rextora/strategySearch/walkForwardRunStore";

const roots: string[] = [];
const ownerUserId = "walk-forward-runner-recovery-owner";
const intervalMs = 15 * 60_000;

function createFixture() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-walk-forward-runner-recovery-"));
  roots.push(rootDir);

  const createBody = operatorFormToCreateBody(createDefaultOperatorFormState());
  createBody.symbols = ["BTCUSDT"];
  createBody.timeframe = "15m";
  createBody.evaluationWindows = [{
    id: "fold-1-training",
    label: "첫 번째 학습 구간",
    fromOpenTime: Date.UTC(2026, 0, 1),
    toOpenTime: Date.UTC(2026, 0, 7, 23, 45),
    requiredForPass: true,
  }];
  createBody.dataRef = {
    source: "binance_historical",
    availableFrom: Date.UTC(2026, 0, 1),
    availableTo: Date.UTC(2026, 0, 16, 23, 45),
  };
  createBody.heldOutValidationWindow = {
    fromOpenTime: Date.UTC(2026, 0, 8),
    toOpenTime: Date.UTC(2026, 0, 9, 23, 45),
  };
  createBody.operatorPlan = {
    ...createBody.operatorPlan!,
    candidateBudget: 1,
    maxExperiments: 1,
    stageBatchSize: 1,
    maxRuntimeMs: 60_000,
  };

  const sourceJob = createStrategySearchJobApi(createBody, { rootDir, ownerUserId });
  const at = (day: number) => Date.UTC(2026, 0, day);
  const protocolInput: WalkForwardProtocolInput = {
    ownerUserId,
    sourceJobId: sourceJob.id,
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    rankingCompatibilityGroup: "safe_execution_price_v1",
    createdAt: new Date().toISOString(),
    dataAvailable: { fromOpenTime: at(1), toOpenTime: at(16) + 95 * intervalMs },
    folds: [
      {
        id: "fold-1",
        training: { fromOpenTime: at(1), toOpenTime: at(7) + 95 * intervalMs },
        test: { fromOpenTime: at(8), toOpenTime: at(9) + 95 * intervalMs },
      },
      {
        id: "fold-2",
        training: { fromOpenTime: at(1), toOpenTime: at(9) + 95 * intervalMs },
        test: { fromOpenTime: at(10), toOpenTime: at(11) + 95 * intervalMs },
      },
    ],
    acceptance: { minimumTradesPerSymbolPerFold: 10, maximumDrawdown: -0.1 },
    executionBudget: { maxExperimentsPerFold: 1, maxRuntimeMsPerFold: 60_000 },
  };
  saveWalkForwardProtocol(createWalkForwardProtocol(protocolInput), { rootDir });
  return { rootDir, sourceJobId: sourceJob.id };
}

afterEach(() => {
  resetSearchJobExecutionRegistryForTests();
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

function passingEvaluation(
  input: EvaluateCompleteCandidateInput,
): StrategySearchCompleteCandidateEvaluation {
  return {
    candidateId: input.candidate.candidateId,
    paramsHash: input.candidate.paramsHash,
    baseEvaluation: {
      candidateId: input.candidate.candidateId,
      paramsHash: input.candidate.paramsHash,
      symbols: [...input.symbols],
      timeframe: input.timeframe,
      windows: [],
      costConfig: { ...input.baseCostConfig },
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: 1,
    },
    basePass: {
      passed: true,
      requiredWindowCount: 1,
      passedRequiredWindowCount: 1,
      failedRequiredWindowCount: 0,
      issues: [],
    },
    baseScore: {
      finalScore: 1,
      breakdown: {
        returnReward: 1, mddPenalty: 0, profitFactorReward: 0, winRateReward: 0,
        tradeAdequacy: 0, negativeMonthPenalty: 0, consistency: 0,
        weightedReturn: 1, weightedMdd: 0, weightedProfitFactor: 0,
        weightedWinRate: 0, weightedTradeAdequacy: 0,
        weightedNegativeMonth: 0, weightedConsistency: 0,
      },
      weights: input.scoreWeights,
      requiredWindowCount: 1,
    },
    costStressResults: [],
    costStressPassed: true,
    jitterResult: {
      enabled: false, jitterPassed: true, sampleCount: 0,
      passedSampleCount: 0, failedSampleCount: 0, passRate: 1,
      averageScore: null, minimumScore: null, samples: [],
      maximumScore: null,
      averageScoreDropRatio: null,
      maximumObservedScoreDropRatio: null,
      baseScore: 1,
    },
    finalPassed: true,
  };
}

describe("durable Walk-Forward fold recovery", () => {
  it("persists a safe terminal failure when the background validator rejects", async () => {
    const { rootDir, sourceJobId } = createFixture();
    const storeOptions = { rootDir };
    const day = (value: number) => Date.UTC(2026, 0, value);
    const candlesByKey = {
      "BTCUSDT|fold-1-training": generateSyntheticCandlesForRange(
        day(1), day(7) + 95 * intervalMs, intervalMs,
      ),
    };
    startWalkForwardResearchInBackground(sourceJobId, ownerUserId, {
      storeOptions,
      searchExecution: {
        storeOptions,
        preloadedCandlesByKey: candlesByKey,
        evaluate: async (input) => passingEvaluation(input),
      },
      validateHeldOut: async () => {
        throw new Error("synthetic held-out validator failure");
      },
    });
    const runner = waitForWalkForwardResearch(sourceJobId, storeOptions);
    expect(runner).not.toBeNull();
    await expect(runner!).rejects.toThrow("synthetic held-out validator failure");
    expect(getWalkForwardRunState(sourceJobId, ownerUserId, storeOptions)).toMatchObject({
      status: "failed",
      currentFoldIndex: 0,
      folds: [
        { status: "failed", failureCode: "WALK_FORWARD_RUNNER_FAILED" },
        { status: "pending" },
      ],
    });
  });

  it("runs each bounded Search and validates its exact reserved fold without granting recommendation eligibility", async () => {
    const { rootDir, sourceJobId } = createFixture();
    const storeOptions = { rootDir };
    const day = (value: number) => Date.UTC(2026, 0, value);
    const trainingEnd = day(7) + 95 * intervalMs;
    const foldOneEnd = day(9) + 95 * intervalMs;
    const candlesByKey = {
      "BTCUSDT|fold-1-training": generateSyntheticCandlesForRange(day(1), trainingEnd, intervalMs),
      "BTCUSDT|fold-2-training": generateSyntheticCandlesForRange(day(1), foldOneEnd, intervalMs),
    };
    const validatedSearchIds: string[] = [];
    const validateHeldOut = async (
      jobId: string,
      selection: { candidateId: string; iteration: number },
      options?: { rootDir?: string },
    ) => {
      validatedSearchIds.push(jobId);
      const trial = getSearchTrial(jobId, selection.iteration, options);
      const profile = getJobExecutionProfile(jobId, options);
      const reservation = profile?.heldOutValidationReservation;
      const windows = reservation?.windows?.length
        ? reservation.windows
        : reservation ? [reservation.window] : [];
      expect(trial?.passed).toBe(true);
      expect(trial?.candidateId).toBe(selection.candidateId);
      return {
        jobId,
        status: "evaluated" as const,
        recommendationEligible: false as const,
        candidate: {
          candidateId: trial!.candidateId,
          iteration: trial!.iteration,
          paramsHash: trial!.paramsHash,
        },
        evaluation: {
          windows: windows.flatMap((window) => ["BTCUSDT"].map((symbol) => ({
            window: {
              id: window.id,
              label: window.label,
              requestedFrom: window.fromOpenTime,
              requestedTo: window.toOpenTime,
              requiredForPass: true,
            },
            symbol,
            metrics: { trades: 20, mdd: -0.05 },
          }))),
        },
        holdoutEvidence: windows.map((window) => ({
          windowId: window.id,
          symbol: "BTCUSDT",
          candleSha256: "a".repeat(64),
        })),
      } as Awaited<ReturnType<typeof import("../src/lib/rextora/strategySearch/heldOutValidationService").runHeldOutValidation>>;
    };

    const result = await runWalkForwardResearch(sourceJobId, ownerUserId, {
      storeOptions,
      searchExecution: {
        storeOptions,
        preloadedCandlesByKey: candlesByKey,
        evaluate: async (input) => passingEvaluation(input),
      },
      validateHeldOut,
    });

    expect(result).toMatchObject({
      status: "completed",
      // The cursor is zero-based and remains at the final processed fold.
      currentFoldIndex: 1,
      recommendationEligible: false,
      folds: [
        { foldId: "fold-1", status: "evaluated", sampleSufficient: true, riskCriteriaPassed: true },
        { foldId: "fold-2", status: "evaluated", sampleSufficient: true, riskCriteriaPassed: true },
      ],
    });
    expect(validatedSearchIds).toHaveLength(2);
    expect(new Set(validatedSearchIds).size).toBe(2);
    expect(new Set(result.folds.map((fold) => fold.paramsHash)).size).toBe(1);
    expect(getSearchJob(sourceJobId, storeOptions)?.status).toBe("completed");
    expect(getSearchJob(result.folds[1]!.searchJobId!, storeOptions)?.status).toBe("completed");
  });

  it("resumes the same persisted fold after its child Search is interrupted", async () => {
    const { rootDir, sourceJobId } = createFixture();
    const storeOptions = { rootDir };
    const initial = initializeWalkForwardRun(sourceJobId, ownerUserId, storeOptions);
    let childStartCalls = 0;
    let notifySecondStart: (() => void) | undefined;
    let rejectLostWorker: ((error: Error) => void) | undefined;
    const secondStartObserved = new Promise<void>((resolve) => {
      notifySecondStart = resolve;
    });

    const firstAttempt = runWalkForwardResearch(sourceJobId, ownerUserId, {
      storeOptions,
      startAndWaitForSearch: async (jobId) => {
        expect(jobId).toBe(sourceJobId);
        childStartCalls += 1;
        if (childStartCalls === 1) {
          markSearchJobRunning(jobId, storeOptions);
          return;
        }

        notifySecondStart?.();
        await new Promise<void>((_resolve, reject) => {
          rejectLostWorker = reject;
        });
      },
    });

    await secondStartObserved;
    expect(getWalkForwardRunState(sourceJobId, ownerUserId, storeOptions)).toMatchObject({
      status: "running",
      currentFoldIndex: 0,
      folds: [
        { status: "searching", searchJobId: sourceJobId },
        { status: "pending", searchJobId: null },
      ],
    });
    markSearchJobInterrupted(sourceJobId, storeOptions);
    rejectLostWorker?.(new Error("simulated coordinator loss"));

    const interruptedRun = await firstAttempt;
    expect(interruptedRun).toMatchObject({
      status: "running",
      currentFoldIndex: 0,
      revision: initial.revision + 1,
      folds: [
        { status: "searching", searchJobId: sourceJobId },
        { status: "pending", searchJobId: null },
      ],
      recommendationEligible: false,
    });
    expect(getSearchJob(sourceJobId, storeOptions)?.status).toBe("interrupted");

    const resumedSearchIds: string[] = [];
    const resumedRun = await runWalkForwardResearch(sourceJobId, ownerUserId, {
      storeOptions,
      startAndWaitForSearch: async (jobId) => {
        resumedSearchIds.push(jobId);
        const job = getSearchJob(jobId, storeOptions);
        if (job?.status === "interrupted") resumeSearchJob(jobId, storeOptions);
        if (getSearchJob(jobId, storeOptions)?.status === "queued") {
          markSearchJobRunning(jobId, storeOptions);
        }
        if (getSearchJob(jobId, storeOptions)?.status === "running") {
          markSearchJobCompleted(jobId, storeOptions);
        }
      },
    });

    expect(resumedRun).toMatchObject({
      status: "no_recommendation",
      currentFoldIndex: 1,
      recommendationEligible: false,
      folds: [
        { foldId: "fold-1", status: "no_candidate", searchJobId: sourceJobId },
        { foldId: "fold-2", status: "no_candidate", failureCode: "NO_PASSED_CANDIDATE_IN_PROTOCOL_GROUP" },
      ],
    });
    expect(resumedSearchIds).toHaveLength(2);
    expect(new Set(resumedSearchIds).size).toBe(2);
    expect(getWalkForwardRunState(sourceJobId, ownerUserId, storeOptions)).toEqual(resumedRun);
  });
});
