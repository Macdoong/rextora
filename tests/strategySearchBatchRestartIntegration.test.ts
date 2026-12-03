import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../components/rextora/strategySearch/formDefaults";
import { buildAgentResearchReport } from "../src/lib/rextora/agent/v2/research/researchReport";
import {
  getJobExecutionProfile,
} from "../src/lib/rextora/strategySearch/jobExecutionProfile";
import {
  createStrategySearchJobApi,
  getStrategySearchJobApi,
  startStrategySearchJobApi,
} from "../src/lib/rextora/strategySearch/jobApiService";
import {
  getSearchJob,
  listSearchTrials,
  requestPauseSearchJob,
  resumeSearchJob,
} from "../src/lib/rextora/strategySearch/jobStore";
import { getSearchPlan } from "../src/lib/rextora/strategySearch/searchPlan";
import { GENERIC_SEARCH_BASELINE_PARAMS } from "../src/lib/rextora/strategy/safeV44Params";
import { buildResearchResultsSummary } from "../src/lib/rextora/strategySearch/researchResultsSummary";
import type {
  StrategySearchCompleteCandidateEvaluation,
  StrategySearchScoreWeights,
  StrategySearchStoreOptions,
} from "../src/lib/rextora/strategySearch/types";
import { waitForSearchJobExecution } from "../src/lib/rextora/strategySearch/jobExecutionRegistry";

const childMode = process.env.REXTORA_BATCH_RESTART_CHILD === "1";
const resultPath = process.env.REXTORA_BATCH_RESTART_RESULT;
const searchRoot = process.env.REXTORA_BATCH_RESTART_SEARCH_ROOT;
const jobId = process.env.REXTORA_BATCH_RESTART_JOB_ID;
const isolatedStrategiesRoot = process.env.REXTORA_BATCH_RESTART_STRATEGIES_ROOT;
const intervalMs = 15 * 60 * 1000;
const startTime = Date.UTC(2024, 0, 1);

function scoreWeights(): StrategySearchScoreWeights {
  return {
    returnWeight: 1,
    mddWeight: 0.5,
    profitFactorWeight: 0.25,
    winRateWeight: 0.25,
    tradeAdequacyWeight: 0.25,
    negativeMonthWeight: 0.1,
    consistencyWeight: 0.1,
  };
}

function deterministicEvaluation(
  input: Parameters<NonNullable<import("../src/lib/rextora/strategySearch/jobRunner").RunSearchJobInput["evaluate"]>>[0],
): StrategySearchCompleteCandidateEvaluation {
  const score = 1 + input.candidate.iteration / 100;
  const metrics = {
    startingBalance: input.balance,
    endingBalance: input.balance + 10,
    totalReturn: 0.001,
    mdd: -0.01,
    trades: 2,
    winRate: 0.5,
    profitFactor: 1.2,
    averageTrade: 5,
    monthlyReturns: [],
    negativeMonths: 0,
    feeTotal: 0,
    slippageTotal: 0,
  };
  const evaluation = {
    candidateId: input.candidate.candidateId,
    paramsHash: input.candidate.paramsHash,
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    windows: input.windows.map((window) => ({
      window: { ...window },
      symbol: "BTCUSDT",
      timeframe: "15m",
      candidateId: input.candidate.candidateId,
      paramsHash: input.candidate.paramsHash,
      metrics,
      tradeCount: 2,
      processedCandleCount: 4,
      firstProcessedOpenTime: startTime,
      lastProcessedOpenTime: startTime + 3 * intervalMs,
      durationMs: 1,
    })),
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
  };
  return {
    candidateId: input.candidate.candidateId,
    paramsHash: input.candidate.paramsHash,
    baseEvaluation: evaluation,
    basePass: {
      passed: true,
      requiredWindowCount: input.windows.length,
      passedRequiredWindowCount: input.windows.length,
      failedRequiredWindowCount: 0,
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
      weights: scoreWeights(),
      requiredWindowCount: input.windows.length,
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
    finalPassed: true,
    startedAt: "2024-01-01T00:00:00.000Z",
    completedAt: "2024-01-01T00:00:01.000Z",
    durationMs: 1,
  };
}

if (childMode) {
  test("child resumes the persisted batch in a fresh process and writes report evidence", async () => {
    if (!resultPath || !searchRoot || !jobId || !isolatedStrategiesRoot) {
      throw new Error("Batch-restart child identity is incomplete.");
    }
    process.env.REXTORA_STRATEGIES_DIR = isolatedStrategiesRoot;
    const options: StrategySearchStoreOptions = { rootDir: searchRoot };
    const candles = Array.from({ length: 96 }, (_, index) => ({
      openTime: startTime + index * intervalMs,
      closeTime: startTime + (index + 1) * intervalMs - 1,
      open: 100,
      high: 101,
      low: 99,
      close: 100 + index * 0.001,
      volume: 1_000,
    }));
    const key = "BTCUSDT|full";
    const started = startStrategySearchJobApi(jobId, {
      storeOptions: options,
      preloadedCandlesByKey: { [key]: candles },
      evaluate: async (input) => deterministicEvaluation(input),
    });
    expect(started.id).toBe(jobId);
    try {
      await waitForSearchJobExecution(jobId);
    } catch (error) {
      throw new Error(JSON.stringify({
        cause: error instanceof Error ? error.message : String(error),
        job: getSearchJob(jobId, options),
        plan: getSearchPlan(jobId, options),
      }));
    }

    const reloadedJob = getSearchJob(jobId, options);
    const durableTrials = listSearchTrials(jobId, options);
    const reloadedPlan = getSearchPlan(jobId, options);
    const summary = buildResearchResultsSummary(jobId, options);
    const profile = getJobExecutionProfile(jobId, options);
    if (!reloadedJob || !profile) throw new Error("Reloaded Search records are incomplete.");
    const report = buildAgentResearchReport({
      job: getStrategySearchJobApi(jobId, options),
      plan: reloadedPlan,
      summary,
      trials: durableTrials,
      executionProfile: profile,
      linkedBacktests: [],
      backtestScanLimit: 0,
      backtestScanLimitReached: false,
    });
    fs.writeFileSync(resultPath, JSON.stringify({
      jobStatus: reloadedJob.status,
      completionReason: reloadedPlan?.completionReason,
      completedIterations: reloadedJob.checkpoint.completedIterations,
      trialRows: durableTrials.map((trial) => ({
        iteration: trial.iteration,
        paramsHash: trial.paramsHash,
      })),
      summary: {
        evaluatedStrategies: summary.counts.evaluatedStrategies,
        qualifiedStrategies: summary.counts.qualifiedStrategies,
      },
      report: {
        persistedTrialCount: report.experiments.persistedTrialCount,
        evaluatedCount: report.experiments.evaluatedCount,
        gatePassedCount: report.experiments.gatePassedCount,
      },
    }), "utf8");
  });
} else {
  test("recovers a persisted multi-candidate Search batch after an OS-process boundary without duplicates", async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-batch-restart-"));
    const searchRoot = path.join(tempRoot, "strategy-search");
    const strategiesRoot = path.join(tempRoot, "strategies");
    const resultFile = path.join(tempRoot, "recovered-result.json");
    fs.mkdirSync(strategiesRoot, { recursive: true });
    try {
      const form = createDefaultOperatorFormState();
      form.searchName = "isolated multi-candidate batch recovery";
      form.symbol = "BTCUSDT";
      form.timeframe = "15m";
      form.periodPreset = "custom";
      form.availableFromDate = "2024-01-01";
      form.availableToDate = "2024-01-01";
      form.depthProfile = "fast";
      form.qualificationProfile = "balanced";
      form.candidateBudgetOverride = "4";
      form.maxExperimentsOverride = "4";
      form.maxRuntimeMinutesOverride = "5";
      form.stressEnabled = false;
      form.jitterEnabled = false;
      const body = operatorFormToCreateBody(form);
      const created = createStrategySearchJobApi(body, {
        rootDir: searchRoot,
        ownerUserId: `r66-batch-owner-${process.pid}`,
      });
      const options: StrategySearchStoreOptions = { rootDir: searchRoot };
      const job = getSearchJob(created.id, options);
      const plan = getSearchPlan(created.id, options);
      if (!job || !plan) throw new Error("Created Search job is missing its plan.");
      expect(body.operatorPlan).toMatchObject({ candidateBudget: 4, maxExperiments: 4 });
      expect(job.config.maxIterations).toBe(4);
      expect(plan).toMatchObject({ candidateBudget: 4, maxExperiments: 4 });

      // Persist two genuine deterministic evaluations plus verified preloaded
      // candle provenance, then pause at the durable boundary before a fresh
      // OS process resumes the same job.
      const candles = Array.from({ length: 96 }, (_, index) => ({
        openTime: startTime + index * intervalMs,
        closeTime: startTime + (index + 1) * intervalMs - 1,
        open: 100,
        high: 101,
        low: 99,
        close: 100 + index * 0.001,
        volume: 1_000,
      }));
      let evaluationCount = 0;
      startStrategySearchJobApi(job.id, {
        storeOptions: options,
        preloadedCandlesByKey: { "BTCUSDT|full": candles },
        evaluate: async (input) => {
          evaluationCount += 1;
          const result = deterministicEvaluation(input);
          if (evaluationCount === 2) requestPauseSearchJob(job.id, options);
          return result;
        },
      });
      await waitForSearchJobExecution(job.id);
      expect(getSearchJob(job.id, options)?.status).toBe("paused");
      const candidates = listSearchTrials(job.id, options);
      expect(candidates).toHaveLength(2);
      expect(new Set(candidates.map((trial) => trial.searchSpaceId)).size).toBe(2);
      expect(evaluationCount).toBe(2);
      resumeSearchJob(job.id, options);
      expect(listSearchTrials(job.id, options)).toHaveLength(2);

      const child = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/strategySearchBatchRestartIntegration.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child resumes the persisted batch",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 60_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_BATCH_RESTART_CHILD: "1",
          REXTORA_BATCH_RESTART_RESULT: resultFile,
          REXTORA_BATCH_RESTART_SEARCH_ROOT: searchRoot,
          REXTORA_BATCH_RESTART_JOB_ID: job.id,
          REXTORA_BATCH_RESTART_STRATEGIES_ROOT: strategiesRoot,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0);
      const recovered = JSON.parse(fs.readFileSync(resultFile, "utf8")) as {
        jobStatus: string;
        completionReason: string;
        completedIterations: number;
        trialRows: Array<{ iteration: number; paramsHash: string }>;
        summary: { evaluatedStrategies: number; qualifiedStrategies: number };
        report: { persistedTrialCount: number; evaluatedCount: number | null; gatePassedCount: number };
      };
      const rows = recovered.trialRows;
      expect(recovered).toMatchObject({
        jobStatus: "completed",
        completionReason: "MAX_CANDIDATE_BUDGET",
        completedIterations: 4,
      });
      expect(rows.map((row) => row.iteration)).toEqual([0, 1, 2, 3]);
      expect(new Set(rows.map((row) => row.iteration)).size).toBe(4);
      expect(new Set(rows.map((row) => row.paramsHash)).size).toBe(4);
      expect(rows.slice(0, 2).map((row) => row.paramsHash)).toEqual(
        candidates.map((candidate) => candidate.paramsHash),
      );
      expect(recovered.summary).toMatchObject({ evaluatedStrategies: 4 });
      expect(recovered.report).toMatchObject({
        persistedTrialCount: 4,
        evaluatedCount: 4,
        gatePassedCount: 4,
      });
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  }, 90_000);
}
