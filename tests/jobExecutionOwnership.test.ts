/**
 * Cross-process Strategy Search job execution ownership.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  acquireJobExecutionOwnership,
  EXECUTION_OWNERSHIP_STALE_MS,
  getLatestJobExecutionOwnershipAudits,
  getProcessExecutionOwnerId,
  isJobExecutionOwnedOnDisk,
  JobExecutionOwnershipError,
  listJobExecutionOwnershipAudits,
  releaseJobExecutionOwnership,
  resolveSearchExecutionConcurrencyLimit,
  resolveSearchExecutionPerOwnerLimit,
  resetJobExecutionOwnershipForTests,
} from "@/src/lib/rextora/strategySearch/jobExecutionOwnership";
import {
  finalizeNormalSearchCompletion,
  isNormalSearchCompletionReason,
  isSearchJobExecutionActive,
  resetSearchJobExecutionRegistryForTests,
  startSearchJobExecution,
  StrategySearchExecutionRegistryError,
  waitForSearchJobExecution,
} from "@/src/lib/rextora/strategySearch/jobExecutionRegistry";
import {
  startStrategySearchJobApi,
  StrategySearchApiError,
} from "@/src/lib/rextora/strategySearch/jobApiService";
import {
  createSearchJob,
  ensureSearchJob,
  getSearchJob,
  markSearchJobCompleted,
  markSearchJobRunning,
  listSearchTrials,
  saveSearchTrial,
  type StrategySearchStoreOptions,
} from "@/src/lib/rextora/strategySearch/jobStore";
import { saveJobExecutionProfile } from "@/src/lib/rextora/strategySearch/jobExecutionProfile";
import type { StrategySearchCompleteCandidateEvaluation } from "@/src/lib/rextora/strategySearch/types";
import { listJobDataEvidenceAttempts } from "@/src/lib/rextora/strategySearch/jobDataEvidence";
import {
  createEmptySearchPlan,
  getSearchPlan,
  saveSearchPlan,
  type StrategySearchCompletionReason,
} from "@/src/lib/rextora/strategySearch/searchPlan";
import type { StrategySearchConfig } from "@/src/lib/rextora/strategySearch/types";

function tmpStore(): StrategySearchStoreOptions {
  return { rootDir: fs.mkdtempSync(path.join(os.tmpdir(), "rextora-owner-")) };
}

function sampleExecution() {
  return {
    version: 1 as const,
    balance: 10_000,
    baseCostConfig: {
      feeRate: 0.0004,
      slippageRate: 0.0002,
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
        {
          key: "ema_fast",
          min: 10,
          max: 30,
          step: 1,
          valueType: "integer" as const,
        },
      ],
    },
    dataRef: {
      availableFrom: 0,
      availableTo: 1,
      source: "preloaded" as const,
    },
  };
}

function minimalConfig(): StrategySearchConfig {
  return {
    searchVersion: "1",
    strategyTemplateId: "owner_test",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    dataVersion: "binance-v1",
    seed: 1,
    generatorType: "random",
    maxIterations: 3,
    parameterRanges: [],
    evaluationWindows: [
      {
        id: "full",
        label: "full",
        fromOpenTime: 0,
        toOpenTime: 1,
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

describe("job execution ownership", () => {
  it("does not use an older stale-owner event when the latest audit row is corrupt", () => {
    const store = tmpStore();
    const jobId = "search_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const auditPath = path.join(store.rootDir!, "execution-ownership-audit.jsonl");
    try {
      fs.writeFileSync(
        auditPath,
        `${JSON.stringify({
          jobId,
          ownerId: "owner_previous",
          event: "recovered_stale",
          at: new Date().toISOString(),
          pid: 1,
          hostname: "fixture",
        })}\n{corrupt latest row\n`,
      );

      expect(getLatestJobExecutionOwnershipAudits([jobId], store).has(jobId)).toBe(false);
    } finally {
      fs.rmSync(store.rootDir!, { recursive: true, force: true });
    }
  });

  afterEach(() => {
    resetSearchJobExecutionRegistryForTests();
  });

  it("two simultaneous acquire attempts: one accepted, one rejected", () => {
    const store = tmpStore();
    resetJobExecutionOwnershipForTests(store);
    const ownerA = "owner_a";
    const ownerB = "owner_b";
    const jobId = "search_owner_test_001";

    const first = acquireJobExecutionOwnership(jobId, ownerA, store);
    expect(first.outcome).toBe("acquired");

    expect(() => acquireJobExecutionOwnership(jobId, ownerB, store)).toThrow(
      JobExecutionOwnershipError,
    );

    expect(isJobExecutionOwnedOnDisk(jobId, store)).toBe(true);
    const audits = listJobExecutionOwnershipAudits(store);
    expect(audits.some((a) => a.event === "rejected_duplicate")).toBe(true);
  });

  it("same owner re-acquire is idempotent", () => {
    const store = tmpStore();
    resetJobExecutionOwnershipForTests(store);
    const owner = "owner_same";
    const jobId = "search_owner_test_002";

    const first = acquireJobExecutionOwnership(jobId, owner, store);
    const second = acquireJobExecutionOwnership(jobId, owner, store);
    expect(first.outcome).toBe("acquired");
    expect(second.outcome).toBe("idempotent_same_owner");
  });

  it("returns an explicit retryable API error at capacity and leaves queued job intact", () => {
    const store = tmpStore();
    const previousLimit = process.env.REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY;
    process.env.REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY = "1";
    try {
      const busyJobId = "search_capacity_busy_001";
      acquireJobExecutionOwnership(busyJobId, "owner_busy", store);
      const queued = createSearchJob(minimalConfig(), store);
      saveJobExecutionProfile(queued.id, sampleExecution(), store);

      let caught: unknown;
      try {
        startStrategySearchJobApi(queued.id, { storeOptions: store });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(StrategySearchApiError);
      expect(caught).toMatchObject({
        code: "EXECUTION_CAPACITY_REACHED",
        httpStatus: 429,
      });
      expect(getSearchJob(queued.id, store)?.status).toBe("queued");
      expect(isJobExecutionOwnedOnDisk(queued.id, store)).toBe(false);
    } finally {
      if (previousLimit === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY;
      else process.env.REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY = previousLimit;
    }
  });

  it("uses a safe default and rejects malformed concurrency configuration", () => {
    expect(resolveSearchExecutionConcurrencyLimit({} as NodeJS.ProcessEnv)).toBe(4);
    expect(resolveSearchExecutionConcurrencyLimit({
      REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY: "0",
    } as NodeJS.ProcessEnv)).toBe(4);
    expect(resolveSearchExecutionConcurrencyLimit({
      REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY: "2.5",
    } as NodeJS.ProcessEnv)).toBe(4);
    expect(resolveSearchExecutionConcurrencyLimit({
      REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY: "2",
    } as NodeJS.ProcessEnv)).toBe(2);
  });

  it("optionally caps active Search jobs per persisted owner without reducing global capacity", () => {
    const store = tmpStore();
    const previousGlobal = process.env.REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY;
    const previousOwner = process.env.REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY_PER_OWNER;
    process.env.REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY = "4";
    process.env.REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY_PER_OWNER = "2";
    try {
      const first = createSearchJob(minimalConfig(), { ...store, ownerUserId: "user-a" });
      const second = createSearchJob(minimalConfig(), { ...store, ownerUserId: "user-a" });
      const third = createSearchJob(minimalConfig(), { ...store, ownerUserId: "user-a" });
      const otherUser = createSearchJob(minimalConfig(), { ...store, ownerUserId: "user-b" });
      acquireJobExecutionOwnership(first.id, "process-a", store);
      acquireJobExecutionOwnership(second.id, "process-b", store);

      expect(() => acquireJobExecutionOwnership(third.id, "process-c", store)).toThrow(
        expect.objectContaining({ code: "CAPACITY_REACHED" }),
      );
      expect(getSearchJob(third.id, store)?.status).toBe("queued");
      expect(acquireJobExecutionOwnership(otherUser.id, "process-d", store).outcome).toBe("acquired");
      expect(resolveSearchExecutionPerOwnerLimit(process.env)).toBe(2);
      expect(resolveSearchExecutionPerOwnerLimit({
        REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY: "3",
        REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY_PER_OWNER: "0",
      } as NodeJS.ProcessEnv)).toBe(3);
      expect(resolveSearchExecutionPerOwnerLimit({} as NodeJS.ProcessEnv)).toBe(4);
    } finally {
      if (previousGlobal === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY;
      else process.env.REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY = previousGlobal;
      if (previousOwner === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY_PER_OWNER;
      else process.env.REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY_PER_OWNER = previousOwner;
    }
  });

  it("stale owner can be recovered without force-stealing fresh lease", () => {
    const store = tmpStore();
    resetJobExecutionOwnershipForTests(store);
    const jobId = "search_owner_test_003";
    const staleOwner = "owner_stale";
    const freshOwner = "owner_fresh";

    acquireJobExecutionOwnership(jobId, staleOwner, store);
    const fp = path.join(store.rootDir!, "owners", `${jobId}.owner.json`);
    const record = JSON.parse(fs.readFileSync(fp, "utf8")) as {
      heartbeatAt: string;
    };
    record.heartbeatAt = new Date(
      Date.now() - EXECUTION_OWNERSHIP_STALE_MS - 5_000,
    ).toISOString();
    fs.writeFileSync(fp, JSON.stringify(record, null, 2), "utf8");

    const recovered = acquireJobExecutionOwnership(jobId, freshOwner, store);
    expect(recovered.outcome).toBe("recovered_stale_owner");
    expect(recovered.record.ownerId).toBe(freshOwner);
  });

  it("fails closed instead of replacing an unreadable lease for the same job", () => {
    const store = tmpStore();
    const jobId = "search_corrupt_lease_001";
    const ownerPath = path.join(store.rootDir!, "owners", `${jobId}.owner.json`);
    fs.mkdirSync(path.dirname(ownerPath), { recursive: true });
    fs.writeFileSync(ownerPath, "{ truncated", "utf8");

    expect(() => acquireJobExecutionOwnership(jobId, "new-owner", store)).toThrow(
      expect.objectContaining({ code: "CAPACITY_REACHED" }),
    );
    expect(fs.readFileSync(ownerPath, "utf8")).toBe("{ truncated");
  });

  it("counts a structurally unreadable lease for another job against global capacity", () => {
    const store = tmpStore();
    const previousLimit = process.env.REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY;
    process.env.REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY = "1";
    const ownersDir = path.join(store.rootDir!, "owners");
    fs.mkdirSync(ownersDir, { recursive: true });
    const unreadableLease = path.join(ownersDir, "search_other_corrupt.owner.json");
    const original = JSON.stringify({
      jobId: "search_other_corrupt",
      ownerId: "owner_unknown",
      pid: process.pid,
      hostname: os.hostname(),
      acquiredAt: new Date().toISOString(),
      heartbeatAt: "not-a-timestamp",
      releasedAt: null,
      releaseReason: null,
    });
    fs.writeFileSync(unreadableLease, original, "utf8");

    try {
      expect(() => acquireJobExecutionOwnership("search_target_001", "owner_target", store)).toThrow(
        expect.objectContaining({ code: "CAPACITY_REACHED" }),
      );
      expect(fs.readFileSync(unreadableLease, "utf8")).toBe(original);
      expect(fs.existsSync(path.join(ownersDir, "search_target_001.owner.json"))).toBe(false);
    } finally {
      if (previousLimit === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY;
      else process.env.REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY = previousLimit;
    }
  });

  it("registry rejects second in-process start for same job", () => {
    const store = tmpStore();
    resetJobExecutionOwnershipForTests(store);
    const job = createSearchJob(minimalConfig(), store);
    saveJobExecutionProfile(job.id, sampleExecution(), store);

    startSearchJobExecution(job.id, {
      storeOptions: store,
      preloadedCandlesByKey: {},
      evaluate: async () => ({
        passed: false,
        score: 0,
        paramsHash: "abc",
        failureReasons: [],
        costStressResults: [],
        jitterResults: [],
        windowResults: [],
      }),
    });

    expect(() =>
      startSearchJobExecution(job.id, { storeOptions: store }),
    ).toThrow(StrategySearchExecutionRegistryError);
  });

  it("isolates in-process execution entries by Search store root when IDs match", async () => {
    const storeA = tmpStore();
    const storeB = tmpStore();
    const jobId = "search_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const profile = sampleExecution();
    const config = minimalConfig();
    let releaseA!: (value: Record<string, never>) => void;
    let releaseB!: (value: Record<string, never>) => void;
    let enteredA!: () => void;
    let enteredB!: () => void;
    const gateA = new Promise<Record<string, never>>((resolve) => { releaseA = resolve; });
    const gateB = new Promise<Record<string, never>>((resolve) => { releaseB = resolve; });
    const loaderEnteredA = new Promise<void>((resolve) => { enteredA = resolve; });
    const loaderEnteredB = new Promise<void>((resolve) => { enteredB = resolve; });

    try {
      resetJobExecutionOwnershipForTests(storeA);
      resetJobExecutionOwnershipForTests(storeB);
      for (const store of [storeA, storeB]) {
        ensureSearchJob(jobId, config, store);
        saveJobExecutionProfile(jobId, profile, store);
      }

      startStrategySearchJobApi(jobId, {
        storeOptions: storeA,
        loadCandles: async () => { enteredA(); return gateA; },
      });
      await loaderEnteredA;
      expect(isSearchJobExecutionActive(jobId, storeA)).toBe(true);
      expect(isSearchJobExecutionActive(jobId, storeB)).toBe(false);

      startStrategySearchJobApi(jobId, {
        storeOptions: storeB,
        loadCandles: async () => { enteredB(); return gateB; },
      });
      await loaderEnteredB;
      expect(isSearchJobExecutionActive(jobId, storeA)).toBe(true);
      expect(isSearchJobExecutionActive(jobId, storeB)).toBe(true);

      releaseB({});
      await waitForSearchJobExecution(jobId, storeB);
      expect(isSearchJobExecutionActive(jobId, storeA)).toBe(true);
      releaseA({});
      await waitForSearchJobExecution(jobId, storeA);
      expect(isSearchJobExecutionActive(jobId, storeA)).toBe(false);
      expect(isSearchJobExecutionActive(jobId, storeB)).toBe(false);
    } finally {
      releaseA({});
      releaseB({});
      await Promise.all([
        waitForSearchJobExecution(jobId, storeA).catch(() => undefined),
        waitForSearchJobExecution(jobId, storeB).catch(() => undefined),
      ]);
      fs.rmSync(storeA.rootDir!, { recursive: true, force: true });
      fs.rmSync(storeB.rootDir!, { recursive: true, force: true });
    }
  });

  it("rejects trial writes from a worker after another process takes ownership", async () => {
    const store = tmpStore();
    resetJobExecutionOwnershipForTests(store);
    const job = createSearchJob({ ...minimalConfig(), maxIterations: 1 }, store);
    saveJobExecutionProfile(job.id, sampleExecution(), store);
    markSearchJobRunning(job.id, store);
    saveSearchPlan(
      job.id,
      {
        ...createEmptySearchPlan({
          searchName: "stale-owner fencing",
          depthProfile: "fast",
          qualificationProfile: "balanced",
          qualifiedTarget: 1,
          candidateBudget: 1,
          stageBatchSize: 1,
          maxRuntimeMs: 1_000,
          spaces: [{ id: "ema_core", labelKo: "EMA" }],
        }),
        campaignStartedAtMs: Date.now(),
      },
      store,
    );

    let markEvaluationStarted!: () => void;
    const evaluationStarted = new Promise<void>((resolve) => {
      markEvaluationStarted = resolve;
    });
    let releaseEvaluation!: () => void;
    const evaluationGate = new Promise<void>((resolve) => {
      releaseEvaluation = resolve;
    });
    const candle = {
      openTime: 0,
      open: 100,
      high: 102,
      low: 99,
      close: 101,
      volume: 10,
      closeTime: 899_999,
    };

    try {
      const runningOwner = startSearchJobExecution(job.id, {
        storeOptions: store,
        preloadedCandlesByKey: { "BTCUSDT|full": [candle] },
        evaluate: async (input) => {
          markEvaluationStarted();
          await evaluationGate;
          const score = 1;
          return {
            candidateId: input.candidate.candidateId,
            paramsHash: input.candidate.paramsHash,
            baseEvaluation: {
              candidateId: input.candidate.candidateId,
              paramsHash: input.candidate.paramsHash,
              symbols: input.symbols,
              timeframe: input.timeframe,
              windows: [],
              costConfig: input.baseCostConfig,
              startedAt: new Date(0).toISOString(),
              completedAt: new Date(1).toISOString(),
              durationMs: 1,
            },
            basePass: {
              passed: true,
              requiredWindowCount: 0,
              passedRequiredWindowCount: 0,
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
              weights: input.scoreWeights,
              requiredWindowCount: 0,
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
            startedAt: new Date(0).toISOString(),
            completedAt: new Date(1).toISOString(),
            durationMs: 1,
          } satisfies StrategySearchCompleteCandidateEvaluation;
        },
      });
      await evaluationStarted;

      const ownerPath = path.join(store.rootDir!, "owners", `${job.id}.owner.json`);
      const lease = JSON.parse(fs.readFileSync(ownerPath, "utf8")) as {
        heartbeatAt: string;
      };
      lease.heartbeatAt = new Date(Date.now() - EXECUTION_OWNERSHIP_STALE_MS - 5_000).toISOString();
      fs.writeFileSync(ownerPath, JSON.stringify(lease, null, 2), "utf8");

      const replacement = acquireJobExecutionOwnership(job.id, "replacement-process", store);
      expect(replacement.outcome).toBe("recovered_stale_owner");
      expect(replacement.ownerId).not.toBe(runningOwner.ownerId);

      releaseEvaluation();
      await waitForSearchJobExecution(job.id);

      expect(listSearchTrials(job.id, store)).toHaveLength(0);
      expect(getSearchJob(job.id, store)?.status).toBe("running");
      expect(JSON.parse(fs.readFileSync(ownerPath, "utf8")).ownerId).toBe("replacement-process");
    } finally {
      releaseEvaluation();
      await waitForSearchJobExecution(job.id).catch(() => undefined);
      fs.rmSync(store.rootDir!, { recursive: true, force: true });
    }
  });

  it("existing trial contents are never overwritten when replay matches", () => {
    const store = tmpStore();
    resetJobExecutionOwnershipForTests(store);
    const job = createSearchJob(minimalConfig(), store);
    saveSearchTrial(
      {
        jobId: job.id,
        iteration: 0,
        paramsHash: "deadbeef0001",
        score: 1,
        passed: false,
        failureReasons: [],
        costStressResults: [],
        jitterResults: [],
        windowResults: [],
        params: {},
        createdAt: new Date().toISOString(),
      },
      store,
    );
    const readBack = fs.readFileSync(
      path.join(store.rootDir!, "trials", job.id, "00000000.json"),
      "utf8",
    );
    expect(readBack).toContain("deadbeef0001");
  });

  it("finalizes a deadline-stopped orchestrated job and clears execution ownership", async () => {
    const store = tmpStore();
    resetJobExecutionOwnershipForTests(store);
    const job = createSearchJob(minimalConfig(), store);
    saveJobExecutionProfile(job.id, sampleExecution(), store);
    markSearchJobRunning(job.id, store);
    const now = Date.now();
    saveSearchPlan(
      job.id,
      {
        ...createEmptySearchPlan({
          searchName: "deadline finalization",
          depthProfile: "fast",
          qualificationProfile: "balanced",
          qualifiedTarget: 1,
          candidateBudget: 10,
          stageBatchSize: 1,
          maxRuntimeMs: 1,
          spaces: [{ id: "ema_core", labelKo: "EMA" }],
        }),
        campaignStartedAtMs: now - 1_000,
      },
      store,
    );

    startSearchJobExecution(job.id, {
      storeOptions: store,
      preloadedCandlesByKey: {},
    });
    await waitForSearchJobExecution(job.id);

    const persisted = getSearchJob(job.id, store)!;
    expect(persisted.status).toBe("completed");
    expect(persisted.finishedAt).toBeTruthy();
    expect(getSearchPlan(job.id, store)?.completionReason).toBe(
      "DEADLINE_REACHED",
    );
    expect(isSearchJobExecutionActive(job.id)).toBe(false);
    expect(isJobExecutionOwnedOnDisk(job.id, store)).toBe(false);
  });

  it("counts market-data preparation against the persisted runtime budget", async () => {
    const store = tmpStore();
    resetJobExecutionOwnershipForTests(store);
    const job = createSearchJob(minimalConfig(), store);
    saveJobExecutionProfile(job.id, sampleExecution(), store);
    saveSearchPlan(
      job.id,
      createEmptySearchPlan({
        searchName: "runtime-data-load",
        depthProfile: "fast",
        qualificationProfile: "balanced",
        qualifiedTarget: 1,
        candidateBudget: 5,
        stageBatchSize: 1,
        maxRuntimeMs: 1_000,
        spaces: [{ id: "ema_core", labelKo: "EMA" }],
      }),
      store,
    );

    let loadSignal: AbortSignal | undefined;
    let evaluationCalls = 0;
    startSearchJobExecution(job.id, {
      storeOptions: store,
      loadCandles: async (_job, _profile, signal) => {
        loadSignal = signal;
        await new Promise<never>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("deadline")), {
            once: true,
          });
        });
        return {};
      },
      evaluate: async () => {
        evaluationCalls += 1;
        throw new Error("evaluation must not start after the runtime deadline");
      },
    });

    await waitForSearchJobExecution(job.id);
    const completed = getSearchJob(job.id, store);
    const plan = getSearchPlan(job.id, store);
    expect(loadSignal?.aborted).toBe(true);
    expect(completed?.status).toBe("completed");
    expect(plan?.campaignStartedAtMs).toBeTypeOf("number");
    expect(plan?.completionReason).toBe("DEADLINE_REACHED");
    expect(evaluationCalls).toBe(0);
    expect(listJobDataEvidenceAttempts(job.id, store)).toMatchObject([
      { status: "partial" },
    ]);
  }, 5_000);

  it("persists the exact injected candle snapshot before evaluating a search", async () => {
    const store = tmpStore();
    resetJobExecutionOwnershipForTests(store);
    const job = createSearchJob({ ...minimalConfig(), maxIterations: 1 }, store);
    saveJobExecutionProfile(job.id, sampleExecution(), store);
    markSearchJobRunning(job.id, store);
    saveSearchPlan(
      job.id,
      {
        ...createEmptySearchPlan({
          searchName: "data evidence fixture",
          depthProfile: "fast",
          qualificationProfile: "balanced",
          qualifiedTarget: 1,
          candidateBudget: 1,
          stageBatchSize: 1,
          maxRuntimeMs: 10_000,
          spaces: [{ id: "ema_core", labelKo: "EMA" }],
        }),
        campaignStartedAtMs: Date.now(),
      },
      store,
    );
    const candle = {
      openTime: 0,
      open: 100,
      high: 102,
      low: 99,
      close: 101,
      volume: 10,
      closeTime: 899_999,
    };

    startSearchJobExecution(job.id, {
      storeOptions: store,
      preloadedCandlesByKey: { "BTCUSDT|full": [candle] },
      evaluate: async () => ({
        passed: false,
        score: 0,
        paramsHash: "fixture-candidate-hash",
        failureReasons: [],
        costStressResults: [],
        jitterResults: [],
        windowResults: [],
      }),
    });
    await waitForSearchJobExecution(job.id);

    const attempts = listJobDataEvidenceAttempts(job.id, store);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      jobId: job.id,
      source: "preloaded_fixture",
      dataVersion: "binance-v1",
      status: "captured",
      windows: [{
        symbol: "BTCUSDT",
        timeframe: "15m",
        windowId: "full",
        candleCount: 1,
        candleSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        actualFirstCandleUtc: new Date(0).toISOString(),
        actualLastCandleUtc: new Date(0).toISOString(),
      }],
    });
  });

  it("does not double-finalize an already completed runner path", () => {
    const store = tmpStore();
    const job = createSearchJob(minimalConfig(), store);
    markSearchJobRunning(job.id, store);
    const completed = markSearchJobCompleted(job.id, store);

    const finalized = finalizeNormalSearchCompletion(
      job.id,
      "MAX_ITERATIONS",
      store,
    );

    expect(finalized).toEqual(completed);
    expect(getSearchJob(job.id, store)).toEqual(completed);
  });

  it("classifies every completion reason without completing pause, cancel, failure, or null", () => {
    const normal: StrategySearchCompletionReason[] = [
      "QUALIFIED_TARGET_REACHED",
      "MAX_CANDIDATE_BUDGET",
      "MAX_RUNTIME",
      "DEADLINE_REACHED",
      "HARD_SAFETY_LIMIT",
      "SEARCH_SPACE_EXHAUSTED",
      "MAX_ITERATIONS",
    ];
    const nonCompletion: StrategySearchCompletionReason[] = [
      "USER_CANCELLED",
      "FATAL_ERROR",
      "PAUSED",
      "CONFIGURATION_INVALID",
      "DATA_UNAVAILABLE",
      "RECOVERY_FAILED",
      "USER_STOPPED",
      "ENGINE_ERROR",
      "RESOURCE_SAFETY_LIMIT",
      null,
    ];

    for (const reason of normal) {
      expect(isNormalSearchCompletionReason(reason)).toBe(true);
    }
    for (const reason of nonCompletion) {
      expect(isNormalSearchCompletionReason(reason)).toBe(false);
      const store = tmpStore();
      const job = createSearchJob(minimalConfig(), store);
      markSearchJobRunning(job.id, store);
      finalizeNormalSearchCompletion(job.id, reason, store);
      expect(getSearchJob(job.id, store)?.status).toBe("running");
    }
  });
});

describe("process owner id", () => {
  it("is stable within the process", () => {
    expect(getProcessExecutionOwnerId()).toBe(getProcessExecutionOwnerId());
  });
});
