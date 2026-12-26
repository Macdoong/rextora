import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as resultsSummaryGet } from "../app/api/rextora/strategy-search/[jobId]/results-summary/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { setStrategySearchApiStoreOptionsForTests } from "../src/lib/rextora/strategySearch/jobApiService";
import {
  saveJobExecutionProfile,
  type StrategySearchExecutionProfile,
} from "../src/lib/rextora/strategySearch/jobExecutionProfile";
import { resetJobExecutionOwnershipForTests } from "../src/lib/rextora/strategySearch/jobExecutionOwnership";
import {
  finalizeNormalSearchCompletion,
  resetSearchJobExecutionRegistryForTests,
} from "../src/lib/rextora/strategySearch/jobExecutionRegistry";
import {
  createSearchJob,
  getSearchJob,
  markSearchJobRunning,
  patchSearchJob,
  saveSearchTrial,
  type StrategySearchStoreOptions,
} from "../src/lib/rextora/strategySearch/jobStore";
import {
  buildResearchResultsSummary,
  finalizeTerminalResultsProjectionIfNeeded,
} from "../src/lib/rextora/strategySearch/researchResultsSummary";
import {
  readResearchResultsProjectionReadOnly,
  researchResultsProjectionIsStale,
  researchResultsProjectionPath,
} from "../src/lib/rextora/strategySearch/resultsProjectionStore";
import { runOrchestratedSearchJob } from "../src/lib/rextora/strategySearch/searchOrchestrator";
import {
  createEmptySearchPlan,
  getSearchPlan,
  saveSearchPlan,
} from "../src/lib/rextora/strategySearch/searchPlan";
import { readStorageSummaryCacheOnly } from "../src/lib/rextora/strategySearch/storageSummaryCache";
import type { StrategySearchConfig, StrategySearchTrial } from "../src/lib/rextora/strategySearch/types";

let dataRoot = "";
let searchRoot = "";
let originalEnv: Record<string, string | undefined> = {};

const ENV_KEYS = [
  "REXTORA_DATA_DIR",
  "REXTORA_STRATEGIES_DIR",
  "REXTORA_STRATEGY_SEARCH_DIR",
  "REXTORA_TEST_USE_EXPLICIT_STORE_ROOT",
] as const;

function makeRequest(jobId: string, token?: string): Request {
  return new Request(`http://localhost/api/rextora/strategy-search/${jobId}/results-summary`, {
    headers: token ? { Cookie: `${AUTH_SESSION_COOKIE}=${token}` } : {},
  });
}

function snapshotTree(directory: string): string {
  const entries: Array<{ rel: string; size: number; mtimeMs: number; content: string }> = [];
  const visit = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) {
        const st = fs.statSync(full);
        entries.push({
          rel: path.relative(directory, full),
          size: st.size,
          mtimeMs: st.mtimeMs,
          content: fs.readFileSync(full).toString("base64"),
        });
      }
    }
  };
  if (fs.existsSync(directory)) visit(directory);
  return JSON.stringify(entries.sort((a, b) => a.rel.localeCompare(b.rel)));
}

function baseConfig(maxIterations = 2): StrategySearchConfig {
  return {
    searchVersion: "1",
    strategyTemplateId: "template_search_base",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    dataVersion: "step04-fixture-v1",
    seed: 17,
    generatorType: "random",
    maxIterations,
    parameterRanges: [{ key: "ema_fast", min: 10, max: 30, step: 1, valueType: "integer" }],
    evaluationWindows: [{ id: "w1", label: "w1", fromOpenTime: 0, toOpenTime: 1, requiredForPass: true }],
    passCriteria: { minTradeCount: 1, requireAllWindowsPass: true },
    costStress: { enabled: true, multipliers: [1.5] },
    jitter: { enabled: true, samples: 1, relativeAmplitude: 0.1 },
  };
}

function baseProfile(overrides?: Partial<StrategySearchExecutionProfile>): StrategySearchExecutionProfile {
  return {
    version: 1,
    balance: 10_000,
    baseCostConfig: {
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0,
      applyFunding: false,
      applySpread: true,
      spreadRate: 0.0001,
    },
    passPolicy: { thresholds: { minTradeCount: 1, maxMdd: -0.25 } },
    scoreWeights: {
      returnWeight: 1,
      mddWeight: 0.5,
      profitFactorWeight: 0.25,
      winRateWeight: 0.25,
      tradeAdequacyWeight: 0.25,
      negativeMonthWeight: 0.1,
      consistencyWeight: 0.1,
    },
    rankingObjective: "balanced_composite",
    costStressScenarios: [
      {
        id: "stress_1_5x",
        label: "1.5x",
        feeMultiplier: 1.5,
        slippageMultiplier: 1.5,
        spreadMultiplier: 1.5,
        fundingMultiplier: 1,
        costGuardKMultiplier: 1,
        requiredForPass: true,
      },
    ],
    jitterConfig: {
      enabled: true,
      sampleCount: 1,
      mutationScale: 0.1,
      seed: 1,
      minimumPassRate: 1,
      maximumScoreDropRatio: 0.5,
      parameterRanges: [{ key: "ema_fast", min: 10, max: 30, step: 1, valueType: "integer" }],
    },
    dataRef: {
      availableFrom: 0,
      availableTo: 1,
      source: "preloaded",
    },
    ...overrides,
  } as StrategySearchExecutionProfile;
}

function makeTrial(input: {
  jobId: string;
  iteration: number;
  paramsHash: string;
  passed: boolean;
  stressPassed: boolean;
  jitterPassed: boolean;
  totalReturn: number;
  mdd: number;
  trades: number;
}): StrategySearchTrial {
  return {
    jobId: input.jobId,
    iteration: input.iteration,
    candidateId: `${input.jobId}_candidate_${String(input.iteration).padStart(8, "0")}`,
    generatorType: "random",
    parentCandidateIds: [],
    params: { ema_fast: 12 + input.iteration },
    paramsHash: input.paramsHash,
    createdAt: new Date().toISOString(),
    score: input.passed ? 1.5 : 0.1,
    passed: input.passed,
    windowResults: [
      {
        windowId: "w1",
        symbol: "BTCUSDT",
        timeframe: "15m",
        totalReturn: input.totalReturn,
        mdd: input.mdd,
        trades: input.trades,
        winRate: 0.55,
        profitFactor: 1.4,
      },
    ],
    costStressResults: [
      {
        scenarioId: "stress_1_5x",
        label: "1.5x",
        passed: input.stressPassed,
        required: true,
        totalReturn: input.totalReturn * 0.9,
        mdd: input.mdd,
        profitFactor: input.stressPassed ? 1.2 : 0.8,
        tradeCount: input.trades,
      },
    ],
    jitterResults: [
      {
        sampleIndex: 0,
        passed: input.jitterPassed,
        score: input.jitterPassed ? 1.3 : 0.2,
        totalReturn: input.totalReturn * 0.95,
      },
    ],
    durationMs: 1,
    failureReasons: [],
  } as unknown as StrategySearchTrial;
}

beforeEach(() => {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-step04-"));
  searchRoot = path.join(dataRoot, "strategy-search");
  for (const key of ENV_KEYS) originalEnv[key] = process.env[key];
  process.env.REXTORA_DATA_DIR = dataRoot;
  process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
  process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
  process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
  invalidateJsonStoreCache();
  setStrategySearchApiStoreOptionsForTests({ rootDir: searchRoot });
});

afterEach(() => {
  resetSearchJobExecutionRegistryForTests();
  resetJobExecutionOwnershipForTests({ rootDir: searchRoot });
  setStrategySearchApiStoreOptionsForTests(null);
  invalidateJsonStoreCache();
  for (const key of ENV_KEYS) {
    const val = originalEnv[key];
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
  originalEnv = {};
  fs.rmSync(dataRoot, { recursive: true, force: true });
});

describe("RELEASE_01_STEP_04 terminal projection ordering and accounting reconciliation", () => {
  it("1. keeps terminal projection fresh after post-run campaign_qualified checkpoint update", async () => {
    const owner = await createUser({
      username: "step04_owner",
      displayName: "Step04 Owner",
      role: "operator",
      password: "step04-owner-password",
    });
    const token = createSession(owner.userId).token;
    const store: StrategySearchStoreOptions = { rootDir: searchRoot };
    const job = createSearchJob(baseConfig(1), { ...store, ownerUserId: owner.userId });
    saveJobExecutionProfile(job.id, baseProfile({
      costStressScenarios: [],
      jitterConfig: {
        enabled: false,
        sampleCount: 0,
        mutationScale: 0.1,
        seed: 1,
        minimumPassRate: 0,
        maximumScoreDropRatio: 1,
        parameterRanges: [{ key: "ema_fast", min: 10, max: 30, step: 1, valueType: "integer" }],
      },
    }), store);
    const plan = createEmptySearchPlan({
      searchName: "step04-deadline-test",
      depthProfile: "fast",
      qualificationProfile: "balanced",
      candidateBudget: 1,
      stageBatchSize: 1,
      qualifiedTarget: 1,
      maxRuntimeMs: 5_000,
      spaces: [{ id: "ema_core", labelKo: "EMA" }],
      stopWhenQualifiedTarget: true,
    });
    markSearchJobRunning(job.id, store);
    saveSearchPlan(job.id, plan, store);

    const result = await runOrchestratedSearchJob({
      jobId: job.id,
      storeOptions: store,
      windows: [{ id: "w1", label: "w1", requestedFrom: 0, requestedTo: 1, requiredForPass: true }],
      balance: 10_000,
      baseCostConfig: baseProfile().baseCostConfig,
      passPolicy: { thresholds: { minTradeCount: 0 } },
      scoreWeights: { returnWeight: 1, mddWeight: 0.5 },
      costStressScenarios: [],
      jitterConfig: {
        enabled: false,
        sampleCount: 0,
        mutationScale: 0.1,
        seed: 1,
        minimumPassRate: 0,
        maximumScoreDropRatio: 1,
        parameterRanges: [{ key: "ema_fast", min: 10, max: 30, step: 1, valueType: "integer" }],
      },
      preloadedCandlesByKey: {},
      evaluate: async (input) => {
        return ({
        candidateId: input.candidate.candidateId,
        paramsHash: input.candidate.paramsHash,
        baseEvaluation: {
          candidateId: input.candidate.candidateId,
          paramsHash: input.candidate.paramsHash,
          symbols: ["BTCUSDT"],
          timeframe: "15m",
          windows: [{
            window: input.windows[0],
            symbol: "BTCUSDT",
            timeframe: "15m",
            candidateId: input.candidate.candidateId,
            paramsHash: input.candidate.paramsHash,
            metrics: {
              startingBalance: 10_000,
              endingBalance: 11_200,
              totalReturn: 0.12,
              mdd: -0.05,
              trades: 20,
              winRate: 0.6,
              profitFactor: 1.8,
              averageTrade: 60,
              monthlyReturns: [],
              negativeMonths: 0,
              feeTotal: 1,
              slippageTotal: 0.5,
            },
            tradeCount: 20,
            processedCandleCount: 12,
            firstProcessedOpenTime: 0,
            lastProcessedOpenTime: 1,
            durationMs: 1,
          }],
          costConfig: baseProfile().baseCostConfig,
          startedAt: new Date().toISOString(),
          completedAt: new Date().toISOString(),
          durationMs: 1,
        },
        basePass: { passed: true, requiredWindowCount: 1, passedRequiredWindowCount: 1, failedRequiredWindowCount: 0, issues: [] },
        baseScore: { finalScore: 2, score: 2, rawScore: 2, components: { returnScore: 2, mddPenalty: 0, profitFactorScore: 0, winRateScore: 0, tradeAdequacyScore: 0, negativeMonthPenalty: 0, consistencyScore: 0 } },
        costStressResults: [],
        costStressPassed: true,
        jitterResult: {
          enabled: false, jitterPassed: true, sampleCount: 0, passedSampleCount: 0, failedSampleCount: 0,
          passRate: 1, averageScore: null, minimumScore: null, maximumScore: null, averageScoreDropRatio: null,
          maximumObservedScoreDropRatio: null, baseScore: 2, samples: [],
        },
        finalPassed: true,
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: 1,
      } as never);
      },
    });

    expect(result.finalStopReason).not.toBe("PAUSED");
    finalizeNormalSearchCompletion(job.id, result.finalStopReason, store);

    const finalJob = getSearchJob(job.id, { ...store, readOnly: true })!;
    const finalPlan = getSearchPlan(job.id, store)!;
    expect(finalJob.status).toBe("completed");
    expect(finalPlan.qualifiedHashes.length).toBe(1);

    const read = readResearchResultsProjectionReadOnly(job.id, store);
    expect(read).not.toBeNull();
    expect(read!.projection.completeness).toBe("complete");
    expect(researchResultsProjectionIsStale(read!.projection, finalJob)).toBe(false);
    expect(read!.projection.summary?.counts.evaluatedStrategies).toBe(1);
    expect(read!.projection.summary?.counts.qualifiedStrategies).toBe(1);

    const beforeGet = snapshotTree(dataRoot);
    const res = await resultsSummaryGet(makeRequest(job.id, token), { params: Promise.resolve({ jobId: job.id }) });
    const afterGet = snapshotTree(dataRoot);
    expect(res.status).toBe(200);
    expect(afterGet).toBe(beforeGet);
    const payload = await res.json();
    expect(payload.data.resultsProjection.status).toBe("complete");
    expect(payload.data.counts.evaluatedStrategies).toBe(1);
    expect(payload.data.counts.qualifiedStrategies).toBe(1);
  });

  it("2. counts a pre-sync basic-pass candidate failing strict jitter/stress in evaluatedStrategies without counting it as final recommendable", () => {
    const store: StrategySearchStoreOptions = { rootDir: searchRoot };
    const job = createSearchJob(baseConfig(2), store);
    saveJobExecutionProfile(job.id, baseProfile(), store);
    const plan = createEmptySearchPlan({
      searchName: "step04-basic-vs-recommend",
      depthProfile: "fast",
      qualificationProfile: "balanced",
      candidateBudget: 2,
      stageBatchSize: 2,
      qualifiedTarget: 10,
      maxRuntimeMs: 200,
      spaces: [{ id: "ema_core", labelKo: "EMA" }],
      stopWhenQualifiedTarget: false,
    });
    // Simulate state right before final plan sync: trial #0 is already in plan,
    // trial #1 (analogous to #4816) is persisted on disk with passed=true but failed jitter/stress.
    const hash0 = "h_synced_000";
    const hash1 = "h_unsynced_4816";
    saveSearchPlan(job.id, {
      ...plan,
      globalSeenHashes: [hash0],
      uniqueEvaluatedCount: 1,
      qualifiedHashes: [hash0],
    }, store);
    saveSearchTrial(makeTrial({
      jobId: job.id,
      iteration: 0,
      paramsHash: hash0,
      passed: true,
      stressPassed: true,
      jitterPassed: true,
      totalReturn: 0.15,
      mdd: -0.08,
      trades: 40,
    }), store);
    saveSearchTrial(makeTrial({
      jobId: job.id,
      iteration: 1,
      paramsHash: hash1,
      passed: true,
      stressPassed: false,
      jitterPassed: false,
      totalReturn: 0.22,
      mdd: -0.1,
      trades: 25,
    }), store);

    const summary = buildResearchResultsSummary(job.id, store, { persistTop10: false });
    // Evaluated count includes trial #1 even though it failed strict jitter/stress
    expect(summary.counts.evaluatedStrategies).toBe(2);
    // Strict qualified/recommendable counts do NOT promote the unverified candidate
    expect(summary.counts.qualifiedStrategies).toBe(1);
    expect(summary.counts.stageFinalRecommendable).toBeLessThanOrEqual(1);
  });

  it("3. makes repeated terminal finalization strictly idempotent without rewriting disk", () => {
    const store: StrategySearchStoreOptions = { rootDir: searchRoot };
    const job = createSearchJob(baseConfig(1), store);
    markSearchJobRunning(job.id, store);
    saveJobExecutionProfile(job.id, baseProfile({
      costStressScenarios: [],
      jitterConfig: {
        enabled: false, sampleCount: 0, mutationScale: 0.1, seed: 1,
        minimumPassRate: 0, maximumScoreDropRatio: 1,
        parameterRanges: [{ key: "ema_fast", min: 10, max: 30, step: 1, valueType: "integer" }],
      },
    }), store);
    finalizeNormalSearchCompletion(job.id, "MAX_ITERATIONS", store);

    const projectionFile = researchResultsProjectionPath(job.id, store);
    expect(fs.existsSync(projectionFile)).toBe(true);
    const firstStat = fs.statSync(projectionFile);
    const firstCreatedAt = readResearchResultsProjectionReadOnly(job.id, store)!.projection.createdAt;

    // Second call must be a no-op
    expect(finalizeTerminalResultsProjectionIfNeeded(job.id, store)).toBe(false);
    finalizeNormalSearchCompletion(job.id, "MAX_ITERATIONS", store);
    expect(fs.statSync(projectionFile).mtimeMs).toBe(firstStat.mtimeMs);
    expect(readResearchResultsProjectionReadOnly(job.id, store)!.projection.createdAt).toBe(firstCreatedAt);
  });

  it("4. preserves stale detection when job.json changes after terminal projection without rewriting", async () => {
    const owner = await createUser({
      username: "step04_stale_owner",
      displayName: "Step04 Stale Owner",
      role: "operator",
      password: "step04-stale-password",
    });
    const token = createSession(owner.userId).token;
    const store: StrategySearchStoreOptions = { rootDir: searchRoot };
    const job = createSearchJob(baseConfig(1), { ...store, ownerUserId: owner.userId });
    markSearchJobRunning(job.id, store);
    saveJobExecutionProfile(job.id, baseProfile({ costStressScenarios: [], jitterConfig: { enabled: false, sampleCount: 0, mutationScale: 0.1, seed: 1, minimumPassRate: 0, maximumScoreDropRatio: 1, parameterRanges: [] } }), store);
    finalizeNormalSearchCompletion(job.id, "MAX_ITERATIONS", store);

    // Mutate job timestamp externally to simulate stale projection
    patchSearchJob(job.id, (current) => ({ ...current, updatedAt: new Date(Date.now() + 5_000).toISOString() }), store);

    const before = snapshotTree(dataRoot);
    const res = await resultsSummaryGet(makeRequest(job.id, token), { params: Promise.resolve({ jobId: job.id }) });
    const after = snapshotTree(dataRoot);
    expect(res.status).toBe(200);
    expect(after).toBe(before);
    const payload = await res.json();
    expect(payload.data.resultsProjection.status).toBe("stale");
    expect(payload.data.resultsProjection.reason).toBe("source_job_changed_after_projection");
  });

  it("5. reports unavailable truthfully for missing projection and missing storage cache", async () => {
    const owner = await createUser({
      username: "step04_missing_owner",
      displayName: "Step04 Missing Owner",
      role: "operator",
      password: "step04-missing-password",
    });
    const token = createSession(owner.userId).token;
    const store: StrategySearchStoreOptions = { rootDir: searchRoot };
    const job = createSearchJob(baseConfig(1), { ...store, ownerUserId: owner.userId });

    const res = await resultsSummaryGet(makeRequest(job.id, token), { params: Promise.resolve({ jobId: job.id }) });
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.data.resultsProjection.status).toBe("unavailable");
    expect(payload.data.summary).toBeNull();

    const cache = readStorageSummaryCacheOnly({ rootDir: searchRoot });
    expect(cache.cache.state).toBe("unavailable");
    expect(cache.cache.reason).toBe("missing");
    expect(cache.totalJobs).toBeNull();
    expect(cache.totalTrialFiles).toBeNull();
    expect(cache.totalBytes).toBeNull();
  });

  it("6. enforces auth and cross-account isolation on results-summary", async () => {
    const owner = await createUser({
      username: "step04_iso_owner",
      displayName: "Owner",
      role: "operator",
      password: "step04-iso-owner-password",
    });
    const other = await createUser({
      username: "step04_iso_other",
      displayName: "Other",
      role: "operator",
      password: "step04-iso-other-password",
    });
    const store: StrategySearchStoreOptions = { rootDir: searchRoot };
    const job = createSearchJob(baseConfig(1), { ...store, ownerUserId: owner.userId });

    expect((await resultsSummaryGet(makeRequest(job.id), { params: Promise.resolve({ jobId: job.id }) })).status).toBe(401);
    expect((await resultsSummaryGet(makeRequest(job.id, createSession(other.userId).token), { params: Promise.resolve({ jobId: job.id }) })).status).toBe(404);
  });
});
