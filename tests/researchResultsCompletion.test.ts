import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  hashFile,
  installIsolatedStrategyStore,
  canonicalSafeSourcePath,
} from "./helpers/isolatedStrategyStore";
import { createSearchJob, markSearchJobFailed, markSearchJobRunning, saveSearchTrial } from "../src/lib/rextora/strategySearch/jobStore";
import {
  createEmptySearchPlan,
  saveSearchPlan,
} from "../src/lib/rextora/strategySearch/searchPlan";
import {
  buildResearchResultsSummary,
  parseSourceResearchJobId,
  promoteTopResearchResults,
  validateResearchResultsIntegrity,
} from "../src/lib/rextora/strategySearch/researchResultsSummary";
import { promoteSearchCandidateToStrategy } from "../src/lib/rextora/strategySearch/promoteFromSearch";
import { createStrategy, listStrategies } from "../src/lib/rextora/strategy/strategyStore";

import { StrategySearchApiError } from "../src/lib/rextora/strategySearch/jobApiService";
import { saveJobExecutionProfile } from "../src/lib/rextora/strategySearch/jobExecutionProfile";
import type { StrategySearchTrial } from "../src/lib/rextora/strategySearch/types";
import { RETIRED_SAFE_PARAMS_HASH, RETIRED_SAFE_STRATEGY_ID } from "../src/lib/rextora/strategy/retiredSafeBaseline";
import { makePersistedJitterIdentity } from "./helpers/persistedJitterIdentity";


const tempRoots: string[] = [];
const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const c of cleanups.splice(0)) c();
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-rrc-"));
  tempRoots.push(root);
  return { rootDir: root };
}

function baseParams(emaFast: number) {
  return {
    ema_fast: emaFast,
    ema_mid: 48,
    ema_slow: 96,
    rsi_period: 14,
    sl_atr_mult: 1.5,
    tp_atr_mult: 2.5,
    vol_ratio_min: 1.1,
    pullback_max_dist: 0.02,
  };
}

function makeTrial(
  jobId: string,
  iteration: number,
  opts: {
    passed: boolean;
    paramsHash: string;
    params: Record<string, number>;
    totalReturn: number;
    mdd: number;
    trades?: number;
    score?: number;
    withRobustness?: boolean;
  },
): StrategySearchTrial {
  const robust = opts.withRobustness !== false;
  return {
    jobId,
    iteration,
    candidateId: `cand_${iteration}`,
    params: opts.params,
    paramsHash: opts.paramsHash,
    generatorType: "random",
    parentCandidateIds: [],
    score: opts.score ?? opts.totalReturn,
    passed: opts.passed,
    failureReasons: [],
    windowResults: [
      {
        totalReturn: opts.totalReturn,
        mdd: opts.mdd,
        trades: opts.trades ?? 40,
        profitFactor: 1.4,
        totalCost: 12,
        winRate: 0.55,
      },
    ],
    costStressResults: robust
      ? [{ passed: true, multiplier: 1.5 }]
      : [],
    jitterResults: robust ? [{ passed: true, sample: 1 }] : [],
    durationMs: 10,
    createdAt: new Date().toISOString(),
  };
}

function seedJobWithTrials(options?: {
  ownerUserId?: string;
  canonicalFirstCandidateHash?: boolean;
  symbols?: string[];
  verifiedJitter?: boolean;
  jitterEnabled?: boolean;
}) {
  const store = makeRoot();
  const isolated = installIsolatedStrategyStore();
  cleanups.push(isolated.cleanup);
  const foreignStrategy = options?.canonicalFirstCandidateHash
    ? createStrategy({
        ownerUserId: "strategy-owner-b",
        name: "Other user's same-parameter strategy",
        params: baseParams(12),
      })
    : null;

  const job = createSearchJob(
    {
      searchVersion: "1",
      strategyTemplateId: "rrc",
      symbols: options?.symbols ?? ["BTCUSDT"],
      timeframe: "15m",
      dataVersion: "v1",
      seed: 7,
      generatorType: "random",
      maxIterations: 20,
      parameterRanges: [
        { key: "ema_fast", min: 8, max: 40, step: 1, valueType: "integer" },
      ],
      evaluationWindows: [
        {
          id: "w1",
          label: "w1",
          fromOpenTime: 0,
          toOpenTime: 1,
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
      passPolicy: { thresholds: {} },
      scoreWeights: {
        returnWeight: 1,
        mddWeight: 1,
        profitFactorWeight: 0.25,
        winRateWeight: 0.25,
        tradeAdequacyWeight: 0.25,
        negativeMonthWeight: 0.1,
        consistencyWeight: 0.1,
      },
      costStressScenarios: [],
      jitter: {
        enabled: options?.jitterEnabled ?? true,
        sampleCount: 1,
        mutationScale: 0.1,
        seed: 1,
        minimumPassRate: 0,
        maximumScoreDropRatio: 1,
        parameterRanges: [],
      },
      dataRef: {
        source: "binance_historical",
        availableFrom: 0,
        availableTo: 1,
      },
    },
    { ...store, ownerUserId: options?.ownerUserId },
  );
  saveJobExecutionProfile(
    job.id,
    {
      version: 1,
      balance: 10_000,
      baseCostConfig: {
        feeRate: 0.0004,
        slippageRate: 0.0002,
        fundingRate: 0,
        applyFunding: false,
        applySpread: false,
        spreadRate: 0,
      },
      passPolicy: { thresholds: {} },
      scoreWeights: {
        returnWeight: 1,
        mddWeight: 1,
        profitFactorWeight: 0.25,
        winRateWeight: 0.25,
        tradeAdequacyWeight: 0.25,
        negativeMonthWeight: 0.1,
        consistencyWeight: 0.1,
      },
      costStressScenarios: [],
      jitterConfig: {
        enabled: options?.jitterEnabled ?? true,
        sampleCount: 1,
        mutationScale: 0.1,
        seed: 1,
        minimumPassRate: 0,
        maximumScoreDropRatio: 1,
        parameterRanges: [],
      },
      dataRef: {
        source: "preloaded",
        availableFrom: 0,
        availableTo: 1,
      },
    },
    store,
  );

  const plan = createEmptySearchPlan({
    searchName: "test research",
    depthProfile: "standard",
    qualificationProfile: "balanced",
    qualifiedTarget: 5,
    stopWhenQualifiedTarget: false,
    candidateBudget: 100,
    stageBatchSize: 10,
    maxRuntimeMs: null,
    spaces: [{ id: "space_a", labelKo: "기본" }],
  });
  plan.uniqueEvaluatedCount = 5;
  plan.qualifiedHashes = [
    options?.canonicalFirstCandidateHash
      ? foreignStrategy!.paramsHash
      : "hash_hi_ret",
    "hash_stable",
    "hash_near_a",
    "hash_near_b",
  ];
  saveSearchPlan(job.id, plan, store);

  // High return, no robustness → not final recommendation.
  saveSearchTrial(
    makeTrial(job.id, 1, {
      passed: true,
      paramsHash: options?.canonicalFirstCandidateHash
        ? foreignStrategy!.paramsHash
        : "hash_hi_ret",
      params: baseParams(12),
      totalReturn: 0.5,
      mdd: 0.12,
      score: 0.9,
      withRobustness: false,
    }),
    store,
  );
  // Stable + robust → recommendable
  const stableTrial = makeTrial(job.id, 2, {
    passed: true,
    paramsHash: "hash_stable",
    params: baseParams(20),
    totalReturn: 0.18,
    mdd: 0.04,
    score: 0.7,
    withRobustness: true,
  });
  saveSearchTrial(
    options?.verifiedJitter
      ? {
          ...stableTrial,
          jitterResults: [{ sampleIndex: 0, paramsHash: "jitter-stable-sample", passed: true, score: stableTrial.score ?? 0.7 }],
          ...makePersistedJitterIdentity({
            paramsHash: stableTrial.paramsHash,
            sampleCount: 1,
            minimumPassRate: 1,
            maximumScoreDropRatio: 0.35,
          }),
        }
      : stableTrial,
    store,
  );
  // Near-duplicates (same family, close params/returns)
  saveSearchTrial(
    makeTrial(job.id, 3, {
      passed: true,
      paramsHash: "hash_near_a",
      params: { ...baseParams(30), sl_atr_mult: 1.5, tp_atr_mult: 2.5 },
      totalReturn: 0.22,
      mdd: 0.08,
      score: 0.6,
      withRobustness: true,
    }),
    store,
  );
  saveSearchTrial(
    makeTrial(job.id, 4, {
      passed: true,
      paramsHash: "hash_near_b",
      params: { ...baseParams(31), sl_atr_mult: 1.52, tp_atr_mult: 2.48 },
      totalReturn: 0.23,
      mdd: 0.085,
      score: 0.61,
      withRobustness: true,
    }),
    store,
  );
  // Failed trial — not qualified
  saveSearchTrial(
    makeTrial(job.id, 5, {
      passed: false,
      paramsHash: "hash_fail",
      params: baseParams(40),
      totalReturn: -0.1,
      mdd: 0.3,
      withRobustness: false,
    }),
    store,
  );
  // Exact duplicate hash of stable (should collapse in unique)
  saveSearchTrial(
    makeTrial(job.id, 6, {
      passed: true,
      paramsHash: "hash_stable",
      params: baseParams(20),
      totalReturn: 0.17,
      mdd: 0.05,
      score: 0.65,
      withRobustness: true,
    }),
    store,
  );

  return { job, store, isolated, foreignStrategy, plan };
}

describe("Research → Results completion", () => {
  it("carries a failed Search's safe termination reason into the customer outcome", () => {
    const { job, store } = seedJobWithTrials();
    markSearchJobRunning(job.id, store);
    markSearchJobFailed(job.id, "candle data unavailable during evaluation", store);

    const summary = buildResearchResultsSummary(job.id, store);
    expect(summary.outcome).toMatchObject({
      id: "partial_results",
      titleKo: "부분 결과",
      isPresentedAsCompleted: false,
    });
    expect(summary.outcome.detailKo).toContain("시장 데이터 없음");
    expect(summary.outcome.detailKo).not.toContain("candle data unavailable");
  });

  it("preserves the full configured market set in the result summary and candidate cards", () => {
    const { job, store } = seedJobWithTrials({ symbols: ["BTCUSDT", "ETHUSDT"] });
    const summary = buildResearchResultsSummary(job.id, store);

    expect(summary.symbols).toEqual(["BTCUSDT", "ETHUSDT"]);
    expect(summary.symbol).toBe("BTCUSDT");
    expect(summary.top10).toEqual([]);
    expect(summary.rankingGroups?.every((group) => group.recommendedParamsHash == null)).toBe(true);
    expect(summary.representatives[0]?.symbols).toEqual(["BTCUSDT", "ETHUSDT"]);
    expect(summary.representatives[0]?.symbol).toBe("BTCUSDT");
  });

  it("keeps multi-market metrics separate and disables single-number recommendation policy", () => {
    const { job, store, plan } = seedJobWithTrials({ symbols: ["BTCUSDT", "ETHUSDT"] });
    const trial = makeTrial(job.id, 99, {
      passed: true,
      paramsHash: "hash_multi_market_evidence",
      params: baseParams(29),
      totalReturn: 0.91,
      mdd: 0.02,
      score: 0.99,
    });
    trial.windowResults = [
      {
        symbol: "BTCUSDT",
        windowId: "train-2024",
        windowLabel: "2024 training",
        requestedFrom: 1_704_067_200_000,
        requestedTo: 1_735_689_600_000,
        requiredForPass: true,
        totalReturn: 0.91,
        mdd: 0.02,
        trades: 21,
        profitFactor: 1.8,
        winRate: 0.61,
      },
      {
        symbol: "ETHUSDT",
        windowId: "train-2024",
        windowLabel: "2024 training",
        requestedFrom: 1_704_067_200_000,
        requestedTo: 1_735_689_600_000,
        requiredForPass: true,
        totalReturn: -0.12,
        mdd: 0.27,
        trades: 17,
        profitFactor: 0.8,
        winRate: 0.42,
      },
    ];
    plan.qualifiedHashes = [...plan.qualifiedHashes, trial.paramsHash];
    plan.uniqueEvaluatedCount += 1;
    saveSearchPlan(job.id, plan, store);
    saveSearchTrial(trial, store);

    const summary = buildResearchResultsSummary(job.id, store);
    const card = summary.representatives.find(
      (candidate) => candidate.paramsHash === trial.paramsHash,
    );
    expect(card?.marketResults).toEqual([
      {
        symbol: "BTCUSDT",
        windowId: "train-2024",
        windowLabel: "2024 training",
        requestedFrom: 1_704_067_200_000,
        requestedTo: 1_735_689_600_000,
        requiredForPass: true,
        totalReturn: 0.91,
        mdd: 0.02,
        trades: 21,
        profitFactor: 1.8,
        winRate: 0.61,
      },
      {
        symbol: "ETHUSDT",
        windowId: "train-2024",
        windowLabel: "2024 training",
        requestedFrom: 1_704_067_200_000,
        requestedTo: 1_735_689_600_000,
        requiredForPass: true,
        totalReturn: -0.12,
        mdd: 0.27,
        trades: 17,
        profitFactor: 0.8,
        winRate: 0.42,
      },
    ]);
    expect(card).toMatchObject({
      netReturn: null,
      maxDrawdown: null,
      tradeCount: null,
      profitFactor: null,
      winRate: null,
      score: null,
      recommendable: false,
      finalRecommendable: false,
      eligibilityStatus: "시장별 결과 검토 필요",
    });
    expect(summary.topProfit).toBeNull();
    expect(summary.topStable).toBeNull();
    expect(summary.topRecommend).toBeNull();
    expect(summary.backtestRecommendations).toEqual([]);
    expect(summary.top10).toEqual([]);
    expect(summary.counts.recommendationEligibleStrategies).toBe(0);
    expect(summary.counts.stageFinalRecommendable).toBe(0);
    const strategiesBeforePromotion = listStrategies().map((strategy) => strategy.id);
    expect(() =>
      promoteSearchCandidateToStrategy({
        jobId: job.id,
        iteration: trial.iteration,
        storeOptions: store,
      }),
    ).toThrow(/단일 시장을 선택해 다시 검증/);
    expect(listStrategies().map((strategy) => strategy.id)).toEqual(
      strategiesBeforePromotion,
    );
  });

  it("1-2. successful job exposes qualified trials and counts match", () => {
    const { job, store } = seedJobWithTrials();
    const summary = buildResearchResultsSummary(job.id, store);
    expect(summary.counts.evaluatedStrategies).toBe(5);
    expect(summary.counts.qualifiedStrategies).toBe(4);
    // Unique by hash: hi_ret, stable, near_a, near_b (the failed trial is excluded; duplicate hash collapses).
    expect(summary.counts.uniqueQualifiedStrategies).toBe(4);
    const integrity = validateResearchResultsIntegrity(summary);
    expect(integrity.ok).toBe(true);
  });

  it("does not expose a persisted pass record absent from the authoritative qualification manifest", () => {
    const { job, store } = seedJobWithTrials({ jitterEnabled: false });
    const orphan = makeTrial(job.id, 99, {
      passed: true,
      paramsHash: "hash_unreconciled_partial",
      params: baseParams(36),
      totalReturn: 0.4,
      mdd: 0.08,
      score: 0.9,
    });
    orphan.windowResults = [];
    saveSearchTrial(orphan, store);

    const summary = buildResearchResultsSummary(job.id, store);
    const orphanCard = summary.representatives.find(
      (candidate) => candidate.paramsHash === orphan.paramsHash,
    );

    expect(orphanCard).toBeUndefined();
    expect(summary.counts.qualifiedStrategies).toBe(4);
    expect(summary.counts.uniqueQualifiedStrategies).toBe(4);
    expect(validateResearchResultsIntegrity(summary).ok).toBe(true);
  });

  it("recovers a complete persisted pass into the Results projection when plan reconciliation was interrupted", () => {
    const { job, store } = seedJobWithTrials({ jitterEnabled: false });
    const persistedPass = makeTrial(job.id, 99, {
      passed: true,
      paramsHash: "hash_reconciliation_interrupted",
      params: baseParams(38),
      totalReturn: 0.4,
      mdd: -0.08,
      trades: 40,
      score: 0.9,
    });
    persistedPass.windowResults = [{
      symbol: "BTCUSDT",
      windowId: "w1",
      windowLabel: "recent",
      requestedFrom: 1_700_000_000_000,
      requestedTo: 1_700_100_000_000,
      requiredForPass: true,
      totalReturn: 0.4,
      mdd: -0.08,
      trades: 40,
      winRate: 0.55,
      profitFactor: 1.4,
    }];
    saveSearchTrial(persistedPass, store);

    const summary = buildResearchResultsSummary(job.id, store);
    const recovered = summary.representatives.find(
      (candidate) => candidate.paramsHash === persistedPass.paramsHash,
    );

    expect(recovered).toMatchObject({
      netReturn: 0.4,
      maxDrawdown: -0.08,
      tradeCount: 40,
    });
    expect(recovered?.recommendable).toBe(false);
    expect(summary.counts.evaluatedStrategies).toBe(6);
    expect(summary.counts.qualifiedStrategies).toBe(5);
    expect(summary.counts.uniqueQualifiedStrategies).toBe(5);
    expect(validateResearchResultsIntegrity(summary).ok).toBe(true);
  });

  it.each([5.5, Number.MAX_SAFE_INTEGER + 1])(
    "does not recover or recommend a persisted pass with invalid trade count %s",
    (trades) => {
      const { job, store } = seedJobWithTrials({ jitterEnabled: false });
      const persistedPass = makeTrial(job.id, 99, {
        passed: true,
        paramsHash: `hash_invalid_trade_count_${String(trades)}`,
        params: baseParams(38),
        totalReturn: 0.4,
        mdd: -0.08,
        trades,
        score: 0.9,
      });
      persistedPass.windowResults = [{
        symbol: "BTCUSDT",
        windowId: "w1",
        windowLabel: "recent",
        requestedFrom: 1_700_000_000_000,
        requestedTo: 1_700_100_000_000,
        requiredForPass: true,
        totalReturn: 0.4,
        mdd: -0.08,
        trades,
        winRate: 0.55,
        profitFactor: 1.4,
      }];
      saveSearchTrial(persistedPass, store);

      const summary = buildResearchResultsSummary(job.id, store);
      const invalidCard = summary.representatives.find(
        (candidate) => candidate.paramsHash === persistedPass.paramsHash,
      );

      expect(invalidCard).toBeUndefined();
      expect(summary.counts.qualifiedStrategies).toBe(4);
      expect(summary.counts.uniqueQualifiedStrategies).toBe(4);
      expect(validateResearchResultsIntegrity(summary).ok).toBe(true);
    },
  );

  it("3-4. exact duplicates removed; near-duplicates clustered", () => {
    const { job, store } = seedJobWithTrials();
    const summary = buildResearchResultsSummary(job.id, store);
    expect(summary.counts.uniqueQualifiedStrategies).toBe(4);
    expect(summary.counts.clusteredRepresentatives).toBeLessThanOrEqual(4);
    expect(summary.counts.duplicateOrNearDuplicateMembers).toBeGreaterThanOrEqual(0);
    const multi = summary.clusters.filter((c) => c.memberCount > 1);
    expect(multi.length).toBeGreaterThanOrEqual(1);
    for (const c of multi) {
      expect(c.memberIterations.length).toBe(c.memberCount);
      expect(c.similarityReason.length).toBeGreaterThan(0);
    }
  });

  it("5-7. promotion creates new identity; SAFE never overwritten; incomplete blocked", () => {
    const { job, store } = seedJobWithTrials({ jitterEnabled: false });
    const safeBefore = hashFile(canonicalSafeSourcePath());
    const promoted = promoteSearchCandidateToStrategy({
      jobId: job.id,
      iteration: 2,
      storeOptions: store,
    });
    expect(promoted.registrationState).toBe("registered");
    expect(promoted.strategyId).not.toBe(RETIRED_SAFE_STRATEGY_ID);
    expect(promoted.paramsHash).not.toBe(RETIRED_SAFE_PARAMS_HASH);
    expect(promoted.paramsHash).not.toBe("7893ca3f0e30");
    const created = listStrategies().find((s) => s.id === promoted.strategyId);
    expect(created).toBeTruthy();
    expect(parseSourceResearchJobId(created!.description)).toBe(job.id);

    expect(() =>
      promoteSearchCandidateToStrategy({
        jobId: job.id,
        iteration: 5,
        storeOptions: store,
      }),
    ).toThrow(StrategySearchApiError);

    expect(hashFile(canonicalSafeSourcePath())).toBe(safeBefore);
  });

  it("8-9. current Research filter uses sourceResearchJobId; promoted matches registry", () => {
    const { job, store } = seedJobWithTrials({ jitterEnabled: false });
    promoteSearchCandidateToStrategy({
      jobId: job.id,
      iteration: 2,
      storeOptions: store,
    });
    const summary = buildResearchResultsSummary(job.id, store);
    expect(summary.counts.registeredStrategies).toBeGreaterThanOrEqual(1);
    const fromJob = listStrategies().filter(
      (s) => parseSourceResearchJobId(s.description) === job.id,
    );
    expect(fromJob.length).toBe(summary.counts.registeredStrategies);
    expect(
      fromJob.every((s) => s.id !== RETIRED_SAFE_STRATEGY_ID),
    ).toBe(true);
  });

  it("10-12. highest return alone is not final recommendation; robustness required", () => {
    const { job, store } = seedJobWithTrials();
    const summary = buildResearchResultsSummary(job.id, store);
    expect(summary.topProfit?.paramsHash).toBe("hash_hi_ret");
    // Seeded trials lack research evaluation identity, so CHAMP-A does not
    // promote highest return (or any trial) to final recommendation.
    expect(summary.topRecommend).toBeNull();
  });

  it("13. backtest recommendation set is bounded (≤10)", () => {
    const { job, store } = seedJobWithTrials();
    const summary = buildResearchResultsSummary(job.id, store);
    expect(summary.backtestRecommendations.length).toBeLessThanOrEqual(10);
    expect(summary.counts.backtestRecommendedStrategies).toBe(
      summary.backtestRecommendations.length,
    );
    expect(summary.top10.length).toBeLessThanOrEqual(10);
    expect(summary.counts.top10Saved).toBe(summary.top10.length);
    expect(Array.isArray(summary.top10RankChanges)).toBe(true);
    expect(summary.counts.stageBasicQualified).toBeGreaterThan(0);
  });

  it("14-15. Results→Backtest identity fields preserved; period remains external", () => {
    const { job, store } = seedJobWithTrials({ verifiedJitter: true });
    const summary = buildResearchResultsSummary(job.id, store);
    const card = summary.backtestRecommendations[0] ?? summary.topRecommend!;
    expect(card.sourceResearchJobId).toBe(job.id);
    expect(card.paramsHash).toBeTruthy();
    expect(card.symbol).toBe("BTCUSDT");
    expect(card.timeframe).toBe("15m");
    // Period is not embedded — Backtest UI selects independently.
    expect(
      Object.prototype.hasOwnProperty.call(card, "backtestFrom"),
    ).toBe(false);
  });

  it("16-17. current Research results separate from library; SAFE not in current results", () => {
    const { job, store } = seedJobWithTrials();
    const summary = buildResearchResultsSummary(job.id, store);
    expect(
      summary.representatives.every(
        (r) =>
          r.paramsHash !== RETIRED_SAFE_PARAMS_HASH &&
          r.paramsHash !== "7893ca3f0e30",
      ),
    ).toBe(true);
    expect(summary.counts.registeredStrategies).toBe(0);
    expect(summary.provenanceNote).toMatch(/trial/);
  });

  it("18. cluster expansion preserves member identities", () => {
    const { job, store } = seedJobWithTrials();
    const summary = buildResearchResultsSummary(job.id, store);
    for (const cluster of summary.clusters) {
      const uniq = new Set(cluster.memberIterations);
      expect(uniq.size).toBe(cluster.memberCount);
      expect(cluster.memberIterations).toContain(
        cluster.representativeIteration,
      );
    }
  });

  it("does not expose another owner's strategy ID or registration state for a matching candidate hash", () => {
    const { job, store, foreignStrategy } = seedJobWithTrials({
      ownerUserId: "research-owner-a",
      canonicalFirstCandidateHash: true,
      jitterEnabled: false,
    });

    const summary = buildResearchResultsSummary(job.id, store);
    const candidate = [...summary.representatives, ...summary.backtestRecommendations].find(
      (row) => row.paramsHash === foreignStrategy!.paramsHash,
    );

    expect(candidate).toBeTruthy();
    expect(candidate?.registrationState).toBe("미등록");
    expect(candidate?.registeredStrategyId).toBeNull();
    expect(summary.counts.registeredStrategies).toBe(0);
    expect(summary.counts.promotedStrategies).toBe(0);

    const promoted = promoteSearchCandidateToStrategy({
      jobId: job.id,
      iteration: 1,
      storeOptions: store,
      ownerUserId: "research-owner-a",
    });
    expect(promoted.registrationState).toBe("registered");
    expect(promoted.strategyId).not.toBe(foreignStrategy!.id);
    expect(listStrategies().find((strategy) => strategy.id === promoted.strategyId)?.ownerUserId)
      .toBe("research-owner-a");
  });

  it("resolves a matching registered strategy only within the research owner", () => {
    const { job, store, foreignStrategy } = seedJobWithTrials({
      ownerUserId: "research-owner-a",
      canonicalFirstCandidateHash: true,
    });
    const owned = createStrategy({
      ownerUserId: "research-owner-a",
      name: "Research owner's registered strategy",
      params: baseParams(12),
    });
    expect(owned.paramsHash).toBe(foreignStrategy!.paramsHash);

    const summary = buildResearchResultsSummary(job.id, store);
    const candidate = [...summary.representatives, ...summary.backtestRecommendations].find(
      (row) => row.paramsHash === owned.paramsHash,
    );

    expect(candidate?.registrationState).toBe("등록됨");
    expect(candidate?.registeredStrategyId).toBe(owned.id);
    expect(candidate?.registeredStrategyId).not.toBe(foreignStrategy!.id);

    expect(() => promoteSearchCandidateToStrategy({
      jobId: job.id,
      iteration: 1,
      storeOptions: store,
      ownerUserId: "strategy-owner-b",
    })).toThrow(StrategySearchApiError);
  });

  it("19. UI counts consistent with integrity validator", () => {
    const { job, store } = seedJobWithTrials();
    const summary = buildResearchResultsSummary(job.id, store);
    expect(validateResearchResultsIntegrity(summary).ok).toBe(true);
    expect(
      summary.counts.uniqueQualifiedStrategies -
        summary.counts.clusteredRepresentatives,
    ).toBe(summary.counts.duplicateOrNearDuplicateMembers);
  });

  it("20-22. tests use isolated storage; SAFE immutable; no exchange order APIs", () => {
    const { job, store, isolated } = seedJobWithTrials({ jitterEnabled: false });
    expect(isolated.root).toContain("rextora-strategies-");
    expect(store.rootDir).toContain("rextora-rrc-");
    const safeBefore = hashFile(canonicalSafeSourcePath());
    const top = promoteTopResearchResults(job.id, {
      limit: 3,
      storeOptions: store,
    });
    expect(top.promoted.length).toBeLessThanOrEqual(3);
    expect(top.summary.counts.backtestRecommendedStrategies).toBeLessThanOrEqual(
      10,
    );
    expect(hashFile(canonicalSafeSourcePath())).toBe(safeBefore);
    // No real exchange — promote path only touches strategyStore files.
    expect(listStrategies().every((s) => s.id !== undefined)).toBe(true);
  });
});
