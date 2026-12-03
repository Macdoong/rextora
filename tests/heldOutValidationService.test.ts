import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createStrategySearchJobApi,
  getSearchJob,
  getJobExecutionProfile,
  getSearchPlan,
  getSearchTrial,
  resetSearchJobExecutionRegistryForTests,
  setDefaultSearchJobExecutionDepsForTests,
  setStrategySearchApiStoreOptionsForTests,
  startStrategySearchJobApi,
  waitForSearchJobExecution,
  type EvaluateCompleteCandidateInput,
  type StrategySearchCompleteCandidateEvaluation,
} from "../src/lib/rextora/strategySearch";
import {
  checkHeldOutValidationCandidatePreflight,
  HeldOutValidationServiceError,
  getHeldOutValidationResult,
  getHeldOutValidationState,
  runHeldOutValidation,
  runHeldOutCandidateSetValidation,
} from "../src/lib/rextora/strategySearch/heldOutValidationService";
import { heldOutValidationArtifactPath } from "../src/lib/rextora/strategySearch/heldOutValidationStore";
import { loadHeldOutCandidateSetArtifact } from "../src/lib/rextora/strategySearch/heldOutCandidateSetStore";
import { buildResearchResultsSummary } from "../src/lib/rextora/strategySearch/researchResultsSummary";
import { updateSearchCheckpoint } from "../src/lib/rextora/strategySearch/jobStore";
import {
  GET as getHeldOutValidationRoute,
  POST as postHeldOutValidationRoute,
} from "../app/api/rextora/strategy-search/[jobId]/held-out-validation/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { generateSyntheticCandlesForRange } from "../src/lib/rextora/data/ohlcvTypes";
import { computeParamsHash } from "../src/lib/rextora/strategy/strategyHash";
import { hashCandleInput } from "../src/lib/rextora/strategySearch/jobDataEvidence";
import { StrategySearchEvaluationCancelledError } from "../src/lib/rextora/strategySearch/evaluationCancellation";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../components/rextora/strategySearch/formDefaults";

const INTERVAL = 15 * 60_000;
const TRAIN_FROM = Date.UTC(2024, 0, 1);
const TRAIN_TO = Date.UTC(2024, 0, 2, 23, 45);
const HOLDOUT_FROM = Date.UTC(2024, 0, 3);
const HOLDOUT_TO = Date.UTC(2024, 0, 3, 23, 45);

let root = "";
const roots: string[] = [];
let previousDataRoot: string | undefined;
let previousSearchRoot: string | undefined;
let previousStrategiesRoot: string | undefined;

function evaluation(
  input: EvaluateCompleteCandidateInput,
  includeStressEvidence = false,
): StrategySearchCompleteCandidateEvaluation {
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
    costStressResults: includeStressEvidence
      ? input.costStressScenarios.map((scenario) => ({
          scenario,
          costConfig: input.baseCostConfig,
          evaluation: {} as any,
          pass: { passed: true } as any,
          score: { finalScore: 1 } as any,
          passed: true,
        }))
      : [],
    costStressPassed: true,
    jitterResult: input.jitterConfig.enabled
      ? {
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
            paramsHash: `jitter-${input.candidate.paramsHash}-${sampleIndex}`,
            candidateId: input.candidate.candidateId,
            pass: { passed: true },
            score: { finalScore: 1 },
          })) as any,
          averageScoreDropRatio: 0,
          maximumObservedScoreDropRatio: 0,
          baseScore: 1,
        }
      : {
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

function createBody(candidateCount = 1) {
  const form = createDefaultOperatorFormState();
  const body = operatorFormToCreateBody(form);
  body.evaluationWindows = [{
    id: "train",
    label: "Training fixture",
    fromOpenTime: TRAIN_FROM,
    toOpenTime: TRAIN_TO,
    requiredForPass: true,
  }];
  body.dataRef = {
    source: "binance_historical",
    availableFrom: TRAIN_FROM,
    availableTo: HOLDOUT_TO,
  };
  body.heldOutValidationWindow = {
    fromOpenTime: HOLDOUT_FROM,
    toOpenTime: HOLDOUT_TO,
  };
  body.maxIterations = candidateCount;
  body.operatorPlan = {
    ...body.operatorPlan!,
    candidateBudget: candidateCount,
    maxExperiments: candidateCount,
    stageBatchSize: candidateCount,
    maxRuntimeMs: 60_000,
  };
  return body;
}

function enableFinalPassFixtureEvaluation() {
  setDefaultSearchJobExecutionDepsForTests({
    storeOptions: { rootDir: root },
    preloadedCandlesByKey: {
      "BTCUSDT|train": generateSyntheticCandlesForRange(TRAIN_FROM, TRAIN_TO, INTERVAL),
    },
    evaluate: async (input) => evaluation(input, true),
  });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-heldout-service-"));
  roots.push(root);
  previousDataRoot = process.env.REXTORA_DATA_DIR;
  previousSearchRoot = process.env.REXTORA_STRATEGY_SEARCH_DIR;
  previousStrategiesRoot = process.env.REXTORA_STRATEGIES_DIR;
  process.env.REXTORA_DATA_DIR = root;
  process.env.REXTORA_STRATEGY_SEARCH_DIR = root;
  process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
  setStrategySearchApiStoreOptionsForTests({ rootDir: root });
  setDefaultSearchJobExecutionDepsForTests({
    storeOptions: { rootDir: root },
    preloadedCandlesByKey: {
      "BTCUSDT|train": generateSyntheticCandlesForRange(TRAIN_FROM, TRAIN_TO, INTERVAL),
    },
    evaluate: async (input) => evaluation(input),
  });
});

afterEach(() => {
  resetSearchJobExecutionRegistryForTests();
  setStrategySearchApiStoreOptionsForTests(null);
  setDefaultSearchJobExecutionDepsForTests(null);
  if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
  else process.env.REXTORA_DATA_DIR = previousDataRoot;
  if (previousSearchRoot === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_DIR;
  else process.env.REXTORA_STRATEGY_SEARCH_DIR = previousSearchRoot;
  if (previousStrategiesRoot === undefined) delete process.env.REXTORA_STRATEGIES_DIR;
  else process.env.REXTORA_STRATEGIES_DIR = previousStrategiesRoot;
  for (const candidate of roots.splice(0)) fs.rmSync(candidate, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function completeReservedJob(ownerUserId = "holdout-owner", candidateCount = 1) {
  const created = createStrategySearchJobApi(createBody(candidateCount), { ownerUserId });
  startStrategySearchJobApi(created.id);
  await waitForSearchJobExecution(created.id);
  const completed = getSearchJob(created.id, { rootDir: root });
  expect(completed?.status).toBe("completed");
  const selection = completed?.checkpoint.bestByCompatibilityGroup
    ?.map((group) => group.bestPassedCandidate)
    .find((reference) => reference?.passed);
  expect(selection?.passed, JSON.stringify({
    status: completed?.status,
    completionReason: getSearchPlan(created.id, { rootDir: root })?.completionReason,
    completedIterations: completed?.checkpoint.completedIterations,
    selection,
    trial: (() => {
      const trial = getSearchTrial(created.id, 0, { rootDir: root });
      return trial && {
        passed: trial.passed,
        failureReasons: trial.failureReasons,
        rankingCompatibilityGroup: trial.rankingCompatibilityGroup,
        rankingEligible: trial.rankingEligible,
      };
    })(),
  })).toBe(true);
  return { jobId: created.id, selection: { candidateId: selection!.candidateId, iteration: selection!.iteration } };
}

describe("persisted held-out validation service", () => {
  it("rejects a trial whose self-consistent params hash no longer matches the frozen job champion", async () => {
    const { jobId, selection } = await completeReservedJob();
    const trialPath = path.join(
      root,
      "trials",
      jobId,
      `${String(selection.iteration).padStart(8, "0")}.json`,
    );
    const trial = JSON.parse(fs.readFileSync(trialPath, "utf8")) as {
      params: Record<string, number | boolean | string>;
      paramsHash: string;
    };
    const numericKey = Object.keys(trial.params).find(
      (key) => typeof trial.params[key] === "number",
    );
    expect(numericKey).toBeTruthy();
    if (!numericKey) throw new Error("candidate fixture has no numeric parameter");
    trial.params[numericKey] = (trial.params[numericKey] as number) + 1;
    trial.paramsHash = computeParamsHash(trial.params);
    fs.writeFileSync(trialPath, JSON.stringify(trial));

    const loadCandles = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => ({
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
    }));
    await expect(runHeldOutValidation(
      jobId,
      selection,
      { rootDir: root },
      { loadCandles: loadCandles as any },
    )).rejects.toMatchObject({ code: "CANDIDATE_EVIDENCE_MISMATCH" });
    expect(loadCandles).not.toHaveBeenCalled();
    expect(getHeldOutValidationResult(jobId, { rootDir: root })).toBeNull();
  });

  it("preflights only the exact frozen group champion without creating validation evidence", async () => {
    const { jobId, selection } = await completeReservedJob();
    const trial = getSearchTrial(jobId, selection.iteration, { rootDir: root });
    expect(trial).toBeTruthy();
    expect(checkHeldOutValidationCandidatePreflight(jobId, {
      ...selection,
      paramsHash: trial!.paramsHash,
    }, { rootDir: root })).toEqual({ eligible: true });
    expect(checkHeldOutValidationCandidatePreflight(jobId, {
      candidateId: `${selection.candidateId}_unfrozen`,
      iteration: selection.iteration + 1,
      paramsHash: trial!.paramsHash,
    }, { rootDir: root })).toEqual({ eligible: false, code: "NO_QUALIFIED_CANDIDATE" });
    expect(getHeldOutValidationResult(jobId, { rootDir: root })).toBeNull();
  });

  it("evaluates one exact pre-registered same-group candidate set on one captured holdout without changing Search ranking", async () => {
    enableFinalPassFixtureEvaluation();
    const { jobId } = await completeReservedJob("holdout-owner", 2);
    const before = getSearchJob(jobId, { rootDir: root})!;
    const beforeTrials = [0, 1].map((iteration) => getSearchTrial(jobId, iteration, { rootDir: root }));
    const candidates = buildResearchResultsSummary(jobId).top10.filter((candidate) => candidate.finalRecommendable);
    expect(candidates.length, JSON.stringify(buildResearchResultsSummary(jobId).top10.map(({ iteration, finalRecommendable, recommendable, stressPassed, jitterPassed, tradeCount }) => ({ iteration, finalRecommendable, recommendable, stressPassed, jitterPassed, tradeCount })))).toBeGreaterThanOrEqual(2);
    expect(new Set(candidates.slice(0, 2).map((candidate) => candidate.rankingCompatibilityGroup)).size).toBe(1);
    const selections = candidates.slice(0, 2).map((candidate, index) => ({
      candidateRank: index + 1,
      candidateId: candidate.candidateId,
      iteration: candidate.iteration,
      paramsHash: candidate.paramsHash,
    }));
    const loadCandles = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => ({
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
    }));
    const evaluate = vi.fn(async (input: any) => ({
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
          startingBalance: 10_000, endingBalance: 10_010, totalReturn: 0.001,
          mdd: -0.01, trades: 20, winRate: 0.5, profitFactor: 1.1,
          monthlyReturns: [], negativeMonths: 0, feeTotal: 1, slippageTotal: 1,
        },
        tradeCount: 2,
        processedCandleCount: 96,
        firstProcessedOpenTime: window.requestedFrom,
        lastProcessedOpenTime: window.requestedTo,
        durationMs: 1,
      }))),
      costConfig: { ...input.costConfig },
      startedAt: "2024-01-04T00:00:00.000Z",
      completedAt: "2024-01-04T00:00:00.001Z",
      durationMs: 1,
    }));

    const result = await runHeldOutCandidateSetValidation(
      jobId, selections, { rootDir: root }, { loadCandles: loadCandles as any, evaluate: evaluate as any },
    );
    expect(result).toMatchObject({
      status: "completed",
      recommendationEligible: false,
      candidates: [
        { rank: selections[0]!.candidateRank, status: "evaluated", sampleSufficient: true },
        { rank: selections[1]!.candidateRank, status: "evaluated", sampleSufficient: true },
      ],
    });
    expect(loadCandles).toHaveBeenCalledTimes(1);
    expect(evaluate).toHaveBeenCalledTimes(2);
    expect(evaluate.mock.calls[0]![0].preloadedCandlesByKey)
      .toBe(evaluate.mock.calls[1]![0].preloadedCandlesByKey);
    expect(loadHeldOutCandidateSetArtifact(jobId, { rootDir: root })?.status).toBe("completed");
    expect(getHeldOutValidationState(jobId, { rootDir: root })).toMatchObject({
      unavailableReasonKo: null,
      candidateSetResult: { status: "completed", recommendationEligible: false },
    });
    expect(getSearchJob(jobId, { rootDir: root })?.checkpoint).toEqual(before.checkpoint);
    expect([0, 1].map((iteration) => getSearchTrial(jobId, iteration, { rootDir: root })))
      .toEqual(beforeTrials);

    const replay = await runHeldOutCandidateSetValidation(
      jobId, selections, { rootDir: root }, { loadCandles: loadCandles as any, evaluate: evaluate as any },
    );
    expect(replay).toEqual(result);
    expect(loadCandles).toHaveBeenCalledTimes(1);
    expect(evaluate).toHaveBeenCalledTimes(2);
    await expect(runHeldOutValidation(jobId, selections[0]!, { rootDir: root }))
      .rejects.toMatchObject({ code: "HELD_OUT_WINDOW_ALREADY_EXPOSED" });
  });

  it("uses the injected search root for candidate summaries when runtime defaults point elsewhere", async () => {
    enableFinalPassFixtureEvaluation();
    const { jobId } = await completeReservedJob("heldout-isolated-root-owner", 2);
    const candidates = buildResearchResultsSummary(jobId, { rootDir: root }).top10
      .filter((candidate) => candidate.finalRecommendable);
    expect(candidates.length).toBeGreaterThanOrEqual(2);
    const selections = candidates.slice(0, 2).map((candidate, index) => ({
      candidateRank: index + 1,
      candidateId: candidate.candidateId,
      iteration: candidate.iteration,
      paramsHash: candidate.paramsHash,
    }));

    const otherRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-heldout-other-root-"));
    roots.push(otherRoot);
    const loadCandles = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => ({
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
    }));
    const evaluate = vi.fn(async (input: any) => ({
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
          startingBalance: 10_000, endingBalance: 10_010, totalReturn: 0.001,
          mdd: -0.01, trades: 20, winRate: 0.5, profitFactor: 1.1,
          monthlyReturns: [], negativeMonths: 0, feeTotal: 1, slippageTotal: 1,
        },
        tradeCount: 2,
        processedCandleCount: 96,
        firstProcessedOpenTime: window.requestedFrom,
        lastProcessedOpenTime: window.requestedTo,
        durationMs: 1,
      }))),
      costConfig: { ...input.costConfig },
      startedAt: "2024-01-04T00:00:00.000Z",
      completedAt: "2024-01-04T00:00:00.001Z",
      durationMs: 1,
    }));

    process.env.REXTORA_DATA_DIR = otherRoot;
    process.env.REXTORA_STRATEGY_SEARCH_DIR = otherRoot;
    try {
      const result = await runHeldOutCandidateSetValidation(
        jobId,
        selections,
        { rootDir: root },
        { loadCandles: loadCandles as any, evaluate: evaluate as any },
      );
      expect(result).toMatchObject({
        status: "completed",
        candidates: [
          { rank: selections[0]!.candidateRank, status: "evaluated" },
          { rank: selections[1]!.candidateRank, status: "evaluated" },
        ],
      });
      expect(loadCandles).toHaveBeenCalledTimes(1);
      expect(evaluate).toHaveBeenCalledTimes(2);
      expect(loadHeldOutCandidateSetArtifact(jobId, { rootDir: root })?.status).toBe("completed");
      expect(loadHeldOutCandidateSetArtifact(jobId, { rootDir: otherRoot })).toBeNull();
    } finally {
      process.env.REXTORA_DATA_DIR = root;
      process.env.REXTORA_STRATEGY_SEARCH_DIR = root;
    }
  });

  it("resumes a partially evaluated frozen set without refetching or reevaluating completed members", async () => {
    enableFinalPassFixtureEvaluation();
    const { jobId } = await completeReservedJob("holdout-owner", 2);
    const candidates = buildResearchResultsSummary(jobId).top10.filter((candidate) => candidate.finalRecommendable);
    expect(candidates.length).toBeGreaterThanOrEqual(2);
    const selections = candidates.slice(0, 2).map((candidate, index) => ({
      candidateRank: index + 1,
      candidateId: candidate.candidateId,
      iteration: candidate.iteration,
      paramsHash: candidate.paramsHash,
    }));
    const loadCandles = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => ({
      candles: generateSyntheticCandlesForRange(fromOpenTime, toOpenTime, INTERVAL),
      symbol: "BTCUSDT", timeframe: "15m",
      requestedFrom: new Date(fromOpenTime).toISOString(),
      requestedTo: new Date(toOpenTime).toISOString(),
      actualFirstCandleTime: new Date(fromOpenTime).toISOString(),
      actualLastCandleTime: new Date(toOpenTime).toISOString(),
      pagination: { pagesFetched: 1, expectedBars: 96, expectedPages: 1, safetyPages: 1, terminatedBy: "range_end" as const, explicitMaxCandles: null },
    }));
    const successfulEvaluation = async (input: any) => ({
      candidateId: input.candidate.candidateId,
      paramsHash: input.candidate.paramsHash,
      symbols: [...input.symbols],
      timeframe: input.timeframe,
      windows: input.windows.map((window: any) => ({
        window, symbol: input.symbols[0], timeframe: input.timeframe,
        candidateId: input.candidate.candidateId, paramsHash: input.candidate.paramsHash,
        metrics: { startingBalance: 100, endingBalance: 101, totalReturn: 0.01, mdd: -0.01,
          trades: 20, winRate: 0.5, profitFactor: 1.1, monthlyReturns: [], negativeMonths: 0,
          feeTotal: 0, slippageTotal: 0 },
        tradeCount: 2, processedCandleCount: 96,
        firstProcessedOpenTime: window.requestedFrom, lastProcessedOpenTime: window.requestedTo,
        durationMs: 1,
      })),
      costConfig: { ...input.costConfig }, startedAt: "2024-01-04T00:00:00.000Z",
      completedAt: "2024-01-04T00:00:00.001Z", durationMs: 1,
    });
    const firstEvaluator = vi.fn(successfulEvaluation).mockImplementationOnce(successfulEvaluation)
      .mockImplementationOnce(async () => { throw new Error("simulated worker interruption"); });

    await expect(runHeldOutCandidateSetValidation(jobId, selections, { rootDir: root }, {
      loadCandles: loadCandles as any, evaluate: firstEvaluator as any,
    })).rejects.toThrow("simulated worker interruption");
    const partial = loadHeldOutCandidateSetArtifact(jobId, { rootDir: root });
    expect(partial?.status).toBe("evaluating");
    expect(partial?.candidates.map(({ status }) => status)).toEqual(["evaluated", "pending"]);
    expect(loadCandles).toHaveBeenCalledTimes(1);
    expect(firstEvaluator).toHaveBeenCalledTimes(2);

    const resumeEvaluator = vi.fn(successfulEvaluation);
    const resumed = await runHeldOutCandidateSetValidation(jobId, selections, { rootDir: root }, {
      loadCandles: loadCandles as any, evaluate: resumeEvaluator as any,
    });
    expect(resumed.status).toBe("completed");
    expect(resumeEvaluator).toHaveBeenCalledTimes(1);
    expect(resumeEvaluator.mock.calls[0]![0].candidate.candidateId)
      .toBe(selections[1]!.candidateId);
    expect(loadCandles).toHaveBeenCalledTimes(1);
  });

  it("enforces the candidate-set runtime deadline before reading held-out market data", async () => {
    enableFinalPassFixtureEvaluation();
    const { jobId } = await completeReservedJob("holdout-owner", 2);
    const candidates = buildResearchResultsSummary(jobId).top10.filter((candidate) => candidate.finalRecommendable);
    const selections = candidates.slice(0, 2).map((candidate, index) => ({
      candidateRank: index + 1,
      candidateId: candidate.candidateId,
      iteration: candidate.iteration,
      paramsHash: candidate.paramsHash,
    }));
    const loadCandles = vi.fn();
    await expect(runHeldOutCandidateSetValidation(jobId, selections, { rootDir: root }, {
      deadlineAtMs: Date.now() - 1,
      loadCandles: loadCandles as any,
    })).rejects.toMatchObject({ code: "RUNTIME_BUDGET_EXCEEDED" });
    expect(loadCandles).not.toHaveBeenCalled();
    expect(loadHeldOutCandidateSetArtifact(jobId, { rootDir: root })?.status).toBe("candidate_set_frozen");
  });

  it("freezes the exact selected Search-gate candidate when the stricter final candidate differs", async () => {
    const { jobId, selection } = await completeReservedJob();
    const job = getSearchJob(jobId, { rootDir: root })!;
    const group = job.checkpoint.bestByCompatibilityGroup?.find(
      (item) => item.bestPassedCandidate?.candidateId === selection.candidateId &&
        item.bestPassedCandidate.iteration === selection.iteration,
    );
    expect(group).toBeTruthy();
    const differentFinalCandidate = {
      ...group!.bestPassedCandidate!,
      candidateId: `${selection.candidateId}_different_final`,
      iteration: selection.iteration + 1,
      paramsHash: "f".repeat(64),
    };
    updateSearchCheckpoint(jobId, {
      ...job.checkpoint,
      bestByCompatibilityGroup: job.checkpoint.bestByCompatibilityGroup?.map((item) =>
        item === group
          ? { ...item, bestFinalRecommendableCandidate: differentFinalCandidate }
          : item,
      ),
    }, { rootDir: root });

    const trial = getSearchTrial(jobId, selection.iteration, { rootDir: root });
    expect(trial).toBeTruthy();
    expect(checkHeldOutValidationCandidatePreflight(jobId, {
      ...selection,
      paramsHash: trial!.paramsHash,
    }, { rootDir: root })).toEqual({ eligible: true });
  });

  it("rejects held-out work after the fold runtime deadline before fetching validation candles", async () => {
    const { jobId, selection } = await completeReservedJob();
    const loadCandles = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => ({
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
    }));

    await expect(runHeldOutValidation(
      jobId,
      selection,
      { rootDir: root },
      { loadCandles, deadlineAtMs: Date.now() - 1 },
    )).rejects.toMatchObject({ code: "RUNTIME_BUDGET_EXCEEDED" });

    expect(loadCandles).not.toHaveBeenCalled();
    expect(getHeldOutValidationResult(jobId, { rootDir: root })).toBeNull();
  });

  it("cooperatively cancels canonical held-out evaluation at the fold deadline without persisting a result", async () => {
    const { jobId, selection } = await completeReservedJob();
    const deadlineAtMs = Date.now() + 150;
    const loadCandles = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => ({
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
    }));
    const evaluate = vi.fn(async (input: { evaluationControl?: () => string | Promise<string> }) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(await input.evaluationControl?.()).toBe("cancel");
      throw new StrategySearchEvaluationCancelledError();
    });

    await expect(runHeldOutValidation(
      jobId,
      selection,
      { rootDir: root },
      { loadCandles, evaluate: evaluate as any, deadlineAtMs },
    )).rejects.toMatchObject({ code: "RUNTIME_BUDGET_EXCEEDED" });

    expect(loadCandles).toHaveBeenCalledTimes(1);
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(getHeldOutValidationResult(jobId, { rootDir: root })).toMatchObject({
      status: "data_captured",
      recommendationEligible: false,
      evaluation: null,
    });
  });

  it("aborts an in-flight held-out candle request when the fold deadline expires", async () => {
    const { jobId, selection } = await completeReservedJob();
    let signal: AbortSignal | undefined;
    const loadCandles = vi.fn(({ signal: requestSignal }: { signal?: AbortSignal }) => {
      signal = requestSignal;
      return new Promise<never>((_resolve, reject) => {
        requestSignal?.addEventListener("abort", () => reject(new Error("request aborted")), { once: true });
      });
    });

    await expect(runHeldOutValidation(
      jobId,
      selection,
      { rootDir: root },
      { loadCandles: loadCandles as any, deadlineAtMs: Date.now() + 50 },
    )).rejects.toMatchObject({ code: "RUNTIME_BUDGET_EXCEEDED" });

    expect(loadCandles).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(true);
    expect(getHeldOutValidationResult(jobId, { rootDir: root })).toMatchObject({
      status: "candidate_frozen",
      recommendationEligible: false,
      holdoutEvidence: [],
      evaluation: null,
    });
  });

  it("freezes before loading, evaluates exact persisted candles through the canonical adapter, and never changes search ranking", async () => {
    const { jobId, selection } = await completeReservedJob();
    const before = getSearchJob(jobId, { rootDir: root })!;
    const beforeTrial = getSearchTrial(jobId, selection.iteration, { rootDir: root });
    let frozenBeforeLoad = false;
    const loadCandles = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => {
      frozenBeforeLoad = getHeldOutValidationResult(jobId, { rootDir: root })?.candidateFrozenAt != null;
      return {
        candles: generateSyntheticCandlesForRange(fromOpenTime, toOpenTime, INTERVAL),
        symbol: "BTCUSDT",
        timeframe: "15m",
        requestedFrom: new Date(fromOpenTime).toISOString(),
        requestedTo: new Date(toOpenTime).toISOString(),
        actualFirstCandleTime: new Date(fromOpenTime).toISOString(),
        actualLastCandleTime: new Date(toOpenTime).toISOString(),
        pagination: { pagesFetched: 1, expectedBars: 96, expectedPages: 1, safetyPages: 1, terminatedBy: "range_end" as const, explicitMaxCandles: null },
      };
    });

    const result = await runHeldOutValidation(jobId, selection, { rootDir: root }, { loadCandles });
    const profileReservation = getJobExecutionProfile(jobId, { rootDir: root })?.heldOutValidationReservation;
    const publicState = getHeldOutValidationState(jobId, { rootDir: root });

    expect(result.status).toBe("insufficient_evidence");
    expect(result.recommendationEligible).toBe(false);
    expect(result.sampleSufficient).toBe(false);
    expect(Date.parse(result.candidateFrozenAt)).toBeGreaterThan(Date.parse(result.searchCompletedAt));
    expect(profileReservation?.createdAt).toBe(before.createdAt);
    expect(frozenBeforeLoad).toBe(true);
    expect(result.holdoutEvidence).toHaveLength(1);
    expect(result.holdoutEvidence[0]?.candleCount).toBe(96);
    expect(result.holdoutEvidence[0]?.candleSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.evaluation?.windows).toHaveLength(1);
    expect(result.evaluation?.windows[0]?.symbol).toBe("BTCUSDT");
    expect(profileReservation?.windows).toBeUndefined();
    expect(publicState.reservation?.windows).toHaveLength(1);
    expect(publicState.reservation?.windows[0]).toMatchObject({
      id: "heldout-validation",
      fromUtc: new Date(HOLDOUT_FROM).toISOString(),
      toUtc: new Date(HOLDOUT_TO).toISOString(),
    });
    expect(Object.keys(result)).not.toContain("holdoutCandlesByKey");

    const after = getSearchJob(jobId, { rootDir: root })!;
    const afterTrial = getSearchTrial(jobId, selection.iteration, { rootDir: root });
    expect(after.checkpoint).toEqual(before.checkpoint);
    expect(afterTrial).toEqual(beforeTrial);
    expect(after.config.evaluationWindows).toEqual(before.config.evaluationWindows);
  });

  it("does not reuse an exposed holdout interval for another research job owned by the same user", async () => {
    const first = await completeReservedJob();
    const loadCandles = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => ({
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
    }));
    await runHeldOutValidation(first.jobId, first.selection, { rootDir: root }, { loadCandles });
    expect(getHeldOutValidationResult(first.jobId, { rootDir: root })?.holdoutEvidence).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(heldOutValidationArtifactPath(first.jobId, { rootDir: root }), "utf8"))).toMatchObject({
      ownerUserId: "holdout-owner",
      holdoutEvidence: [expect.objectContaining({
        symbol: "BTCUSDT",
        timeframe: "15m",
        actualFirstCandleUtc: new Date(HOLDOUT_FROM).toISOString(),
        actualLastCandleUtc: new Date(HOLDOUT_TO).toISOString(),
      })],
    });

    const second = await completeReservedJob();
    expect(second.jobId).not.toBe(first.jobId);
    expect(fs.readdirSync(path.join(root, "jobs")).filter((name) => name.endsWith(".heldout-validation.json"))).toContain(
      path.basename(heldOutValidationArtifactPath(first.jobId, { rootDir: root })),
    );
    const secondLoadCandles = vi.fn(async () => {
      throw new Error("previously exposed holdout should not be loaded again");
    });
    await expect(runHeldOutValidation(
      second.jobId,
      second.selection,
      { rootDir: root },
      { loadCandles: secondLoadCandles },
    )).rejects.toMatchObject({ code: "HELD_OUT_WINDOW_ALREADY_EXPOSED" });
    expect(secondLoadCandles).not.toHaveBeenCalled();
  });

  it("keeps prior holdout evidence bound to its frozen job when a later search trains on those dates", async () => {
    const first = await completeReservedJob();
    const loadCandles = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => ({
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
    }));
    const firstResult = await runHeldOutValidation(
      first.jobId,
      first.selection,
      { rootDir: root },
      { loadCandles },
    );
    expect(firstResult.status).toBe("insufficient_evidence");
    expect(firstResult.candidate).toMatchObject(first.selection);

    const laterSearchBody = createBody(1);
    laterSearchBody.evaluationWindows = [{
      id: "previously-exposed-dates-now-training",
      label: "Previously exposed dates used as training",
      fromOpenTime: HOLDOUT_FROM,
      toOpenTime: HOLDOUT_TO,
      requiredForPass: true,
    }];
    delete laterSearchBody.heldOutValidationWindow;
    delete laterSearchBody.heldOutValidationWindows;
    const laterSearch = createStrategySearchJobApi(laterSearchBody, { ownerUserId: "holdout-owner" });

    expect(getJobExecutionProfile(laterSearch.id, { rootDir: root })?.heldOutValidationReservation).toBeUndefined();
    expect(getHeldOutValidationResult(laterSearch.id, { rootDir: root })).toBeNull();
    expect(getHeldOutValidationState(laterSearch.id, { rootDir: root })).toMatchObject({
      reservation: null,
      result: null,
      unavailableReasonKo: null,
    });
    expect(getHeldOutValidationResult(first.jobId, { rootDir: root })).toMatchObject({
      jobId: first.jobId,
      status: "insufficient_evidence",
      candidate: firstResult.candidate,
    });
  });

  it("reports an already-exposed reserved interval as unavailable before the customer starts validation", async () => {
    const first = await completeReservedJob();
    const loadCandles = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => ({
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
    }));
    await runHeldOutValidation(first.jobId, first.selection, { rootDir: root }, { loadCandles });

    const second = await completeReservedJob();
    const state = getHeldOutValidationState(second.jobId, { rootDir: root });
    expect(state).toMatchObject({
      result: null,
      unavailableReasonKo: "예약된 독립 검증 구간은 같은 소유자의 이전 검증에서 이미 사용되어 재사용할 수 없습니다. 새 구간으로 다시 탐색해 주세요.",
    });
  });

  it("serves the reuse block through the authenticated validation API using only the disposable store", async () => {
    const owner = await createUser({
      username: "heldout_api_owner",
      displayName: "Heldout API Owner",
      role: "operator",
      password: "heldout-api-owner-test-password-9f3a",
    });
    const token = createSession(owner.userId).token;
    const first = await completeReservedJob(owner.userId);
    const loadCandles = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => ({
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
    }));
    await runHeldOutValidation(first.jobId, first.selection, { rootDir: root }, { loadCandles });
    const second = await completeReservedJob(owner.userId);

    const response = await getHeldOutValidationRoute(
      new Request(`http://localhost/api/rextora/strategy-search/${second.jobId}/held-out-validation`, {
        headers: { Cookie: `${AUTH_SESSION_COOKIE}=${token}`, Origin: "http://localhost" },
      }),
      { params: Promise.resolve({ jobId: second.jobId }) },
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { data?: { result?: unknown; unavailableReasonKo?: string | null } };
    expect(body.data).toMatchObject({
      result: null,
      unavailableReasonKo: "예약된 독립 검증 구간은 같은 소유자의 이전 검증에서 이미 사용되어 재사용할 수 없습니다. 새 구간으로 다시 탐색해 주세요.",
    });
  });

  it("keeps candidate-set API writes owner-scoped and rejects malformed set sizes before evaluation", async () => {
    const owner = await createUser({
      username: "heldout_set_owner", displayName: "Heldout Set Owner", role: "operator",
      password: "heldout-set-owner-test-password-9f3a",
    });
    const foreign = await createUser({
      username: "heldout_set_foreign", displayName: "Heldout Set Foreign", role: "operator",
      password: "heldout-set-foreign-test-password-9f3a",
    });
    const ownerToken = createSession(owner.userId).token;
    const foreignToken = createSession(foreign.userId).token;
    const { jobId } = await completeReservedJob(owner.userId, 2);
    const context = { params: Promise.resolve({ jobId }) };
    const url = `http://localhost/api/rextora/strategy-search/${jobId}/held-out-validation`;

    const malformed = await postHeldOutValidationRoute(new Request(url, {
      method: "POST",
      headers: { Cookie: `${AUTH_SESSION_COOKIE}=${ownerToken}`, Origin: "http://localhost", "Content-Type": "application/json" },
      body: JSON.stringify({ candidates: [{ candidateRank: 1, candidateId: "candidate", iteration: 0, paramsHash: "hash" }] }),
    }), context);
    expect(malformed.status).toBe(400);
    expect(loadHeldOutCandidateSetArtifact(jobId, { rootDir: root })).toBeNull();

    const foreignWrite = await postHeldOutValidationRoute(new Request(url, {
      method: "POST",
      headers: { Cookie: `${AUTH_SESSION_COOKIE}=${foreignToken}`, Origin: "http://localhost", "Content-Type": "application/json" },
      body: JSON.stringify({ candidates: [
        { candidateRank: 1, candidateId: "candidate_a", iteration: 0, paramsHash: "aaaaaaaaaaaa" },
        { candidateRank: 2, candidateId: "candidate_b", iteration: 1, paramsHash: "bbbbbbbbbbbb" },
      ] }),
    }), context);
    expect(foreignWrite.status).toBe(404);
    expect(loadHeldOutCandidateSetArtifact(jobId, { rootDir: root })).toBeNull();
  });

  it("serializes concurrent held-out evaluations for the same owner", async () => {
    const first = await completeReservedJob();
    const second = await completeReservedJob();
    let finishLoad!: () => void;
    const firstLoad = vi.fn(({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) =>
      new Promise<any>((resolve) => {
        finishLoad = () => resolve({
          candles: generateSyntheticCandlesForRange(fromOpenTime, toOpenTime, INTERVAL),
          source: "binance",
          symbol: "BTCUSDT",
          timeframe: "15m",
          intervalMs: INTERVAL,
          requestedFrom: new Date(fromOpenTime).toISOString(),
          requestedTo: new Date(toOpenTime).toISOString(),
          actualFirstCandleTime: new Date(fromOpenTime).toISOString(),
          actualLastCandleTime: new Date(toOpenTime).toISOString(),
          pagination: { pagesFetched: 1, expectedBars: 96, expectedPages: 1, safetyPages: 1, terminatedBy: "range_end", explicitMaxCandles: null },
        });
      }),
    );
    const firstRun = runHeldOutValidation(first.jobId, first.selection, { rootDir: root }, { loadCandles: firstLoad as any });
    await vi.waitFor(() => expect(firstLoad).toHaveBeenCalledTimes(1));

    const secondLoad = vi.fn(async () => {
      throw new Error("concurrent duplicate must not load data");
    });
    await expect(runHeldOutValidation(
      second.jobId,
      second.selection,
      { rootDir: root },
      { loadCandles: secondLoad as any },
    )).rejects.toMatchObject({ code: "VALIDATION_ALREADY_RUNNING" });
    expect(secondLoad).not.toHaveBeenCalled();

    finishLoad();
    await firstRun;
    await expect(runHeldOutValidation(
      second.jobId,
      second.selection,
      { rootDir: root },
      { loadCandles: secondLoad as any },
    )).rejects.toMatchObject({ code: "HELD_OUT_WINDOW_ALREADY_EXPOSED" });
    expect(secondLoad).not.toHaveBeenCalled();
  });

  it("rejects a candle outside the reserved holdout end before candidate evaluation", async () => {
    const { jobId, selection } = await completeReservedJob();
    const evaluate = vi.fn();
    const loadCandles = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => {
      const candles = generateSyntheticCandlesForRange(fromOpenTime, toOpenTime, INTERVAL);
      const last = candles.at(-1)!;
      return {
        candles: [...candles, { ...last, openTime: toOpenTime + INTERVAL }],
        symbol: "BTCUSDT",
        timeframe: "15m",
        requestedFrom: new Date(fromOpenTime).toISOString(),
        requestedTo: new Date(toOpenTime).toISOString(),
        actualFirstCandleTime: new Date(fromOpenTime).toISOString(),
        actualLastCandleTime: new Date(toOpenTime + INTERVAL).toISOString(),
        pagination: { pagesFetched: 1, expectedBars: 97, expectedPages: 1, safetyPages: 1, terminatedBy: "range_end" as const, explicitMaxCandles: null },
      };
    });

    await expect(runHeldOutValidation(
      jobId,
      selection,
      { rootDir: root },
      { loadCandles, evaluate: evaluate as any },
    )).rejects.toMatchObject({ code: "HELD_OUT_DATA_INVALID" });

    expect(loadCandles).toHaveBeenCalledWith(expect.objectContaining({
      fromOpenTime: HOLDOUT_FROM,
      toOpenTime: HOLDOUT_TO,
    }));
    expect(evaluate).not.toHaveBeenCalled();
  });

  it("captures and evaluates each pre-reserved validation window separately without changing search state", async () => {
    const body = createBody() as Record<string, any>;
    const secondFrom = Date.UTC(2024, 0, 4);
    const secondTo = Date.UTC(2024, 0, 4, 23, 45);
    body.heldOutValidationWindows = [
      { fromOpenTime: HOLDOUT_FROM, toOpenTime: HOLDOUT_TO },
      { fromOpenTime: secondFrom, toOpenTime: secondTo },
    ];
    delete body.heldOutValidationWindow;
    body.dataRef.availableTo = secondTo;
    const created = createStrategySearchJobApi(body, { ownerUserId: "holdout-owner" });
    startStrategySearchJobApi(created.id);
    await waitForSearchJobExecution(created.id);
    const completed = getSearchJob(created.id, { rootDir: root })!;
    const selection = completed.checkpoint.bestByCompatibilityGroup
      ?.map((group) => group.bestPassedCandidate)
      .find((reference) => reference?.passed)!;
    const before = getSearchJob(created.id, { rootDir: root })!;
    const loadCandles = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => ({
      candles: generateSyntheticCandlesForRange(fromOpenTime, toOpenTime, INTERVAL),
      symbol: "BTCUSDT", timeframe: "15m",
      requestedFrom: new Date(fromOpenTime).toISOString(),
      requestedTo: new Date(toOpenTime).toISOString(),
      actualFirstCandleTime: new Date(fromOpenTime).toISOString(),
      actualLastCandleTime: new Date(toOpenTime).toISOString(),
      pagination: { pagesFetched: 1, expectedBars: 96, expectedPages: 1, safetyPages: 1, terminatedBy: "range_end" as const, explicitMaxCandles: null },
    }));
    const evaluate = vi.fn(async (input: any) => ({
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
          startingBalance: 10_000, endingBalance: 10_010, totalReturn: 0.001,
          mdd: -0.01, trades: 2, winRate: 0.5, profitFactor: 1.1,
          monthlyReturns: [], negativeMonths: 0, feeTotal: 1, slippageTotal: 1,
        },
        tradeCount: 2,
        processedCandleCount: 96,
        firstProcessedOpenTime: window.requestedFrom,
        lastProcessedOpenTime: window.requestedTo,
        durationMs: 1,
      }))),
      costConfig: input.costConfig,
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: 2,
    }));

    const result = await runHeldOutValidation(
      created.id,
      { candidateId: selection.candidateId, iteration: selection.iteration },
      { rootDir: root },
      { loadCandles, evaluate: evaluate as any },
    );
    const state = getHeldOutValidationState(created.id, { rootDir: root });
    expect(loadCandles).toHaveBeenCalledTimes(2);
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(evaluate.mock.calls[0]?.[0].windows.map((window: any) => window.id)).toEqual([
      "heldout-validation-1", "heldout-validation-2",
    ]);
    expect(result.recommendationEligible).toBe(false);
    expect(result.status).toBe("insufficient_evidence");
    expect(result.holdoutEvidence.map((row) => row.windowId)).toEqual([
      "heldout-validation-1", "heldout-validation-2",
    ]);
    expect(result.evaluation?.windows).toHaveLength(2);
    expect(state.reservation?.windows).toHaveLength(2);
    expect(state.reservation?.windows.map((window) => window.id)).toEqual([
      "heldout-validation-1", "heldout-validation-2",
    ]);
    expect(getSearchJob(created.id, { rootDir: root })?.checkpoint).toEqual(before.checkpoint);

    const replay = await runHeldOutValidation(
      created.id,
      { candidateId: selection.candidateId, iteration: selection.iteration },
      { rootDir: root },
      { loadCandles, evaluate: evaluate as any },
    );
    expect(replay).toEqual(result);
    expect(loadCandles).toHaveBeenCalledTimes(2);
    expect(evaluate).toHaveBeenCalledTimes(1);
  });

  it("discards incomplete holdout acquisition and persists only one complete retry snapshot", async () => {
    const body = createBody() as Record<string, any>;
    const secondFrom = Date.UTC(2024, 0, 4);
    const secondTo = Date.UTC(2024, 0, 4, 23, 45);
    body.heldOutValidationWindows = [
      { fromOpenTime: HOLDOUT_FROM, toOpenTime: HOLDOUT_TO },
      { fromOpenTime: secondFrom, toOpenTime: secondTo },
    ];
    delete body.heldOutValidationWindow;
    body.dataRef.availableTo = secondTo;
    const created = createStrategySearchJobApi(body, { ownerUserId: "holdout-owner" });
    startStrategySearchJobApi(created.id);
    await waitForSearchJobExecution(created.id);
    const completed = getSearchJob(created.id, { rootDir: root })!;
    const selection = completed.checkpoint.bestByCompatibilityGroup
      ?.map((group) => group.bestPassedCandidate)
      .find((reference) => reference?.passed)!;

    let firstAttemptFirstWindow: ReturnType<typeof generateSyntheticCandlesForRange> | undefined;
    const interruptedLoader = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => {
      if (fromOpenTime === HOLDOUT_FROM) {
        firstAttemptFirstWindow = generateSyntheticCandlesForRange(fromOpenTime, toOpenTime, INTERVAL);
        return { candles: firstAttemptFirstWindow };
      }
      throw new Error("injected second-window acquisition interruption");
    });
    const evaluate = vi.fn(async (input: any) => ({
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
          startingBalance: 10_000, endingBalance: 10_010, totalReturn: 0.001,
          mdd: -0.01, trades: 2, winRate: 0.5, profitFactor: 1.1,
          monthlyReturns: [], negativeMonths: 0, feeTotal: 1, slippageTotal: 1,
        },
        tradeCount: 2,
        processedCandleCount: 96,
        firstProcessedOpenTime: window.requestedFrom,
        lastProcessedOpenTime: window.requestedTo,
        durationMs: 1,
      }))),
      costConfig: { ...input.costConfig },
      startedAt: "2024-01-04T00:00:00.000Z",
      completedAt: "2024-01-04T00:00:00.001Z",
      durationMs: 1,
    }));

    await expect(runHeldOutValidation(
      created.id,
      { candidateId: selection.candidateId, iteration: selection.iteration },
      { rootDir: root },
      { loadCandles: interruptedLoader as any, evaluate: evaluate as any },
    )).rejects.toThrow("injected second-window acquisition interruption");

    expect(interruptedLoader).toHaveBeenCalledTimes(2);
    expect(evaluate).not.toHaveBeenCalled();
    expect(getHeldOutValidationResult(created.id, { rootDir: root })).toMatchObject({
      status: "candidate_frozen",
      holdoutEvidence: [],
      evaluation: null,
      recommendationEligible: false,
    });

    const alteredFirstWindow = generateSyntheticCandlesForRange(HOLDOUT_FROM, HOLDOUT_TO, INTERVAL)
      .map((candle) => ({
        ...candle,
        open: candle.open + 1,
        high: candle.high + 1,
        low: candle.low + 1,
        close: candle.close + 1,
      }));
    const retryLoader = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => ({
      candles: fromOpenTime === HOLDOUT_FROM
        ? alteredFirstWindow
        : generateSyntheticCandlesForRange(fromOpenTime, toOpenTime, INTERVAL),
    }));

    await runHeldOutValidation(
      created.id,
      { candidateId: selection.candidateId, iteration: selection.iteration },
      { rootDir: root },
      { loadCandles: retryLoader as any, evaluate: evaluate as any },
    );

    expect(retryLoader).toHaveBeenCalledTimes(2);
    expect(evaluate).toHaveBeenCalledTimes(1);
    const artifact = JSON.parse(fs.readFileSync(heldOutValidationArtifactPath(created.id, { rootDir: root }), "utf8")) as {
      status: string;
      holdoutEvidence: Array<{ windowId: string; candleSha256: string }>;
      holdoutCandlesByKey: Record<string, ReturnType<typeof generateSyntheticCandlesForRange>>;
    };
    expect(artifact.status).toBe("insufficient_evidence");
    expect(artifact.holdoutEvidence.map((row) => row.windowId)).toEqual([
      "heldout-validation-1", "heldout-validation-2",
    ]);
    expect(artifact.holdoutEvidence[0]?.candleSha256).toBe(hashCandleInput(alteredFirstWindow));
    expect(artifact.holdoutEvidence[0]?.candleSha256).not.toBe(hashCandleInput(firstAttemptFirstWindow!));
    expect(evaluate.mock.calls[0]?.[0].preloadedCandlesByKey["BTCUSDT|heldout-validation-1"])
      .toEqual(alteredFirstWindow);
    expect(evaluate.mock.calls[0]?.[0].preloadedCandlesByKey["BTCUSDT|heldout-validation-2"])
      .toEqual(generateSyntheticCandlesForRange(secondFrom, secondTo, INTERVAL));
  });

  it("refuses to project a self-consistent holdout artifact bound to a different owner", async () => {
    const owner = await createUser({
      username: "heldout_read_binding_owner",
      displayName: "Heldout Read Binding Owner",
      role: "operator",
      password: "heldout-read-binding-owner-test-password-9f3a",
    });
    const token = createSession(owner.userId).token;
    const { jobId, selection } = await completeReservedJob(owner.userId);
    const loadCandles = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => ({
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
    }));
    await runHeldOutValidation(jobId, selection, { rootDir: root }, { loadCandles });
    const artifactPath = heldOutValidationArtifactPath(jobId, { rootDir: root });
    const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8")) as { ownerUserId: string };
    artifact.ownerUserId = "different-artifact-owner";
    fs.writeFileSync(artifactPath, JSON.stringify(artifact), "utf8");

    const response = await getHeldOutValidationRoute(
      new Request(`http://localhost/api/rextora/strategy-search/${jobId}/held-out-validation`, {
        headers: { Cookie: `${AUTH_SESSION_COOKIE}=${token}`, Origin: "http://localhost" },
      }),
      { params: Promise.resolve({ jobId }) },
    );
    expect(response.status).toBe(409);
    const body = await response.json() as { data?: unknown; error?: string };
    expect(body.data).toBeNull();
    expect(body.error).toContain("예약된 검증");
  });

  it("fails closed when a candidate-set artifact reservation does not match the authorized job", async () => {
    enableFinalPassFixtureEvaluation();
    const { jobId } = await completeReservedJob("heldout-candidate-set-owner", 2);
    const candidates = buildResearchResultsSummary(jobId, { rootDir: root }).top10
      .filter((candidate) => candidate.finalRecommendable);
    expect(candidates.length).toBeGreaterThanOrEqual(2);
    const selections = candidates.slice(0, 2).map((candidate, index) => ({
      candidateRank: index + 1,
      candidateId: candidate.candidateId,
      iteration: candidate.iteration,
      paramsHash: candidate.paramsHash,
    }));
    const loadCandles = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => ({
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
    }));
    await runHeldOutCandidateSetValidation(
      jobId,
      selections,
      { rootDir: root },
      {
        loadCandles,
        evaluate: async (input) => ({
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
              startingBalance: 10_000, endingBalance: 10_010, totalReturn: 0.001,
              mdd: -0.01, trades: 20, winRate: 0.5, profitFactor: 1.1,
              monthlyReturns: [], negativeMonths: 0, feeTotal: 1, slippageTotal: 1,
            },
            tradeCount: 2,
            processedCandleCount: 96,
            firstProcessedOpenTime: window.requestedFrom,
            lastProcessedOpenTime: window.requestedTo,
            durationMs: 1,
          }))),
          costConfig: { ...input.costConfig },
          startedAt: "2024-01-04T00:00:00.000Z",
          completedAt: "2024-01-04T00:00:00.001Z",
          durationMs: 1,
        }),
      },
    );
    const artifactPath = path.join(root, "jobs", `${jobId}.heldout-candidate-set.json`);
    const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8")) as { reservationId: string };
    artifact.reservationId = "different-reservation-id";
    fs.writeFileSync(artifactPath, JSON.stringify(artifact), "utf8");

    expect(() => getHeldOutValidationState(jobId, { rootDir: root })).toThrow(
      expect.objectContaining({ code: "VALIDATION_ARTIFACT_MISMATCH" }),
    );
  });

  it("returns a durable result idempotently without refetching or reevaluating", async () => {
    const { jobId, selection } = await completeReservedJob();
    const loadCandles = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => ({
      candles: generateSyntheticCandlesForRange(fromOpenTime, toOpenTime, INTERVAL),
      symbol: "BTCUSDT", timeframe: "15m",
      requestedFrom: new Date(fromOpenTime).toISOString(),
      requestedTo: new Date(toOpenTime).toISOString(),
      actualFirstCandleTime: new Date(fromOpenTime).toISOString(),
      actualLastCandleTime: new Date(toOpenTime).toISOString(),
      pagination: { pagesFetched: 1, expectedBars: 96, expectedPages: 1, safetyPages: 1, terminatedBy: "range_end" as const, explicitMaxCandles: null },
    }));
    const first = await runHeldOutValidation(jobId, selection, { rootDir: root }, { loadCandles });
    const second = await runHeldOutValidation(jobId, selection, { rootDir: root }, { loadCandles });
    expect(second).toEqual(first);
    expect(loadCandles).toHaveBeenCalledTimes(1);
    expect(getHeldOutValidationResult(jobId, { rootDir: root })?.recommendationEligible).toBe(false);
    const publicState = getHeldOutValidationState(jobId, { rootDir: root });
    expect(publicState.reservation).toMatchObject({
      symbols: ["BTCUSDT"], timeframe: "15m",
      fromUtc: new Date(HOLDOUT_FROM).toISOString(), toUtc: new Date(HOLDOUT_TO).toISOString(),
    });
    expect(publicState.result?.recommendationEligible).toBe(false);
    expect(publicState).not.toHaveProperty("ownerUserId");
    await expect(runHeldOutValidation(jobId, {
      candidateId: `${selection.candidateId}_different`, iteration: selection.iteration,
    }, { rootDir: root }, { loadCandles })).rejects.toMatchObject({
      code: "VALIDATION_ARTIFACT_MISMATCH",
    });
  });

  it("fails closed when persisted holdout candles no longer match their evidence hash", async () => {
    const { jobId, selection } = await completeReservedJob();
    const loadCandles = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => ({
      candles: generateSyntheticCandlesForRange(fromOpenTime, toOpenTime, INTERVAL),
      symbol: "BTCUSDT", timeframe: "15m",
      requestedFrom: new Date(fromOpenTime).toISOString(),
      requestedTo: new Date(toOpenTime).toISOString(),
      actualFirstCandleTime: new Date(fromOpenTime).toISOString(),
      actualLastCandleTime: new Date(toOpenTime).toISOString(),
      pagination: { pagesFetched: 1, expectedBars: 96, expectedPages: 1, safetyPages: 1, terminatedBy: "range_end" as const, explicitMaxCandles: null },
    }));
    await runHeldOutValidation(jobId, selection, { rootDir: root }, { loadCandles });
    const file = heldOutValidationArtifactPath(jobId, { rootDir: root });
    const artifact = JSON.parse(fs.readFileSync(file, "utf8")) as {
      holdoutCandlesByKey: Record<string, Array<{ close: number }>>;
    };
    artifact.holdoutCandlesByKey["BTCUSDT|heldout-validation"]![0]!.close += 1;
    fs.writeFileSync(file, JSON.stringify(artifact));
    await expect(runHeldOutValidation(jobId, selection, { rootDir: root }, { loadCandles }))
      .rejects.toThrow("HELD_OUT_VALIDATION_ARTIFACT_CORRUPT");
    expect(loadCandles).toHaveBeenCalledTimes(1);
  });

  it("fails closed when persisted held-out evaluation metrics no longer match their receipt", async () => {
    const { jobId, selection } = await completeReservedJob();
    const loadCandles = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => ({
      candles: generateSyntheticCandlesForRange(fromOpenTime, toOpenTime, INTERVAL),
      symbol: "BTCUSDT", timeframe: "15m",
      requestedFrom: new Date(fromOpenTime).toISOString(),
      requestedTo: new Date(toOpenTime).toISOString(),
      actualFirstCandleTime: new Date(fromOpenTime).toISOString(),
      actualLastCandleTime: new Date(toOpenTime).toISOString(),
      pagination: { pagesFetched: 1, expectedBars: 96, expectedPages: 1, safetyPages: 1, terminatedBy: "range_end" as const, explicitMaxCandles: null },
    }));
    await runHeldOutValidation(jobId, selection, { rootDir: root }, { loadCandles });
    const file = heldOutValidationArtifactPath(jobId, { rootDir: root });
    const artifact = JSON.parse(fs.readFileSync(file, "utf8")) as {
      evaluation: { windows: Array<{ metrics: { totalReturn: number } }> };
    };
    artifact.evaluation.windows[0]!.metrics.totalReturn += 0.5;
    fs.writeFileSync(file, JSON.stringify(artifact));

    expect(() => getHeldOutValidationState(jobId, { rootDir: root }))
      .toThrow("HELD_OUT_VALIDATION_ARTIFACT_CORRUPT");
    await expect(runHeldOutValidation(jobId, selection, { rootDir: root }, { loadCandles }))
      .rejects.toThrow("HELD_OUT_VALIDATION_ARTIFACT_CORRUPT");
    expect(loadCandles).toHaveBeenCalledTimes(1);
  });

  it("rejects a repeated concurrent validation claim", async () => {
    const { jobId, selection } = await completeReservedJob();
    let releaseLoad!: () => void;
    const waiting = new Promise<void>((resolve) => { releaseLoad = resolve; });
    const loadCandles = vi.fn(async ({ fromOpenTime, toOpenTime }: { fromOpenTime: number; toOpenTime: number }) => {
      await waiting;
      return {
        candles: generateSyntheticCandlesForRange(fromOpenTime, toOpenTime, INTERVAL),
        symbol: "BTCUSDT", timeframe: "15m",
        requestedFrom: new Date(fromOpenTime).toISOString(),
        requestedTo: new Date(toOpenTime).toISOString(),
        actualFirstCandleTime: new Date(fromOpenTime).toISOString(),
        actualLastCandleTime: new Date(toOpenTime).toISOString(),
        pagination: { pagesFetched: 1, expectedBars: 96, expectedPages: 1, safetyPages: 1, terminatedBy: "range_end" as const, explicitMaxCandles: null },
      };
    });
    const active = runHeldOutValidation(jobId, selection, { rootDir: root }, { loadCandles });
    await vi.waitFor(() => expect(loadCandles).toHaveBeenCalledTimes(1));
    await expect(runHeldOutValidation(jobId, selection, { rootDir: root }, { loadCandles })).rejects.toMatchObject({
      code: "VALIDATION_ALREADY_RUNNING",
    } satisfies Partial<HeldOutValidationServiceError>);
    releaseLoad();
    await active;
  });
});
