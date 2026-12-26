/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  customerCandidateName,
  customerSemanticLabel,
} from "../components/rextora/results/resultsCustomerCopy";
import { StrategySearchV5Terminal } from "../components/rextora/strategySearch/v5/StrategySearchV5Terminal";
import {
  canonicalStrategyFamilyLabelKo,
  reconcileTerminalCandidates,
  selectPrimaryHoldoutCandidate,
} from "../components/rextora/strategySearch/v5/candidateIdentityReconciliation";
import type {
  ResearchResultCardView,
  ResearchResultsSummaryView,
  StrategySearchJobDetail,
  StrategySearchTrialRow,
} from "../components/rextora/strategySearch/types";
import { GET as resultsSummaryGet } from "../app/api/rextora/strategy-search/[jobId]/results-summary/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import {
  getStrategySearchJobApi,
  listStrategySearchTrialsApi,
  setStrategySearchApiStoreOptionsForTests,
} from "../src/lib/rextora/strategySearch/jobApiService";
import {
  saveJobExecutionProfile,
  type StrategySearchExecutionProfile,
} from "../src/lib/rextora/strategySearch/jobExecutionProfile";
import {
  createSearchJob,
  getSearchJob,
  markSearchJobRunning,
  patchSearchJob,
  saveSearchTrial,
  type StrategySearchStoreOptions,
} from "../src/lib/rextora/strategySearch/jobStore";
import { stampResearchEvaluation } from "../src/lib/rextora/strategySearch/researchEvaluationIdentity";
import {
  buildAndPersistResearchResultsProjection,
  finalizeTerminalResultsProjectionIfNeeded,
} from "../src/lib/rextora/strategySearch/researchResultsSummary";
import {
  readResearchResultsProjectionReadOnly,
  researchResultsProjectionIsStale,
} from "../src/lib/rextora/strategySearch/resultsProjectionStore";
import {
  createEmptySearchPlan,
  saveSearchPlan,
} from "../src/lib/rextora/strategySearch/searchPlan";
import type {
  StrategySearchConfig,
  StrategySearchTrial,
} from "../src/lib/rextora/strategySearch/types";

const ENV_KEYS = [
  "REXTORA_DATA_DIR",
  "REXTORA_STRATEGIES_DIR",
  "REXTORA_STRATEGY_SEARCH_DIR",
  "REXTORA_TEST_USE_EXPLICIT_STORE_ROOT",
] as const;

let dataRoot = "";
let searchRoot = "";
let originalEnv: Record<string, string | undefined> = {};

function makeRequest(jobId: string, token?: string): Request {
  return new Request(`http://localhost/api/rextora/strategy-search/${jobId}/results-summary`, {
    headers: token ? { Cookie: `${AUTH_SESSION_COOKIE}=${token}` } : {},
  });
}

function baseConfig(maxIterations = 10): StrategySearchConfig {
  return {
    searchVersion: "1",
    strategyTemplateId: "template_step05_fixture",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    dataVersion: "step05-fixture-v1",
    seed: 19,
    generatorType: "random",
    maxIterations,
    parameterRanges: [{ key: "ema_fast", min: 10, max: 30, step: 1, valueType: "integer" }],
    evaluationWindows: [{ id: "w1", label: "w1", fromOpenTime: 0, toOpenTime: 1, requiredForPass: true }],
    passCriteria: { minTradeCount: 1, requireAllWindowsPass: true },
    costStress: { enabled: true, multipliers: [1.5] },
    jitter: { enabled: true, samples: 1, relativeAmplitude: 0.1 },
  };
}

function baseProfile(): StrategySearchExecutionProfile {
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
  } as StrategySearchExecutionProfile;
}

function makeTrial(
  jobId: string,
  iteration: number,
  opts: {
    passed: boolean;
    confirmBull: boolean;
    totalReturn: number;
    mdd: number;
    trades: number;
    profitFactor: number;
    stressPassed?: boolean;
    jitterPassed?: boolean;
    paramsHash?: string;
    candidateId?: string;
    emaFast?: number;
  },
): StrategySearchTrial {
  const hash = opts.paramsHash ?? `hash_${String(iteration).padStart(8, "0")}`;
  const emaFast = opts.emaFast ?? (10 + (iteration % 15));
  const params = {
    ema_fast: emaFast,
    ema_mid: 60,
    ema_slow: 200,
    confirm_bull: opts.confirmBull,
    break_margin: opts.confirmBull ? 0.0025 : 0.0005,
    pullback_max_dist: opts.confirmBull ? 0.05 : 0.055,
    sl_atr_mult: 1.8,
    tp_atr_mult: 3.5,
    use_trailing: true,
    max_hold_bars: 24,
  };
  const profile = baseProfile();
  const stamped = stampResearchEvaluation({
    params,
    paramsHash: hash,
    cost: profile.baseCostConfig,
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    windows: [{ id: "w1", fromOpenTime: 0, toOpenTime: 1, requiredForPass: true }],
    dataVersion: "step05-fixture-v1",
    evaluationBalance: profile.balance,
    passPolicy: profile.passPolicy,
    scoreWeights: profile.scoreWeights,
    costStressScenarios: profile.costStressScenarios,
    jitterConfig: profile.jitterConfig,
    rankingObjective: profile.rankingObjective,
  });
  return {
    jobId,
    iteration,
    candidateId: opts.candidateId ?? `${jobId}_candidate_${String(iteration).padStart(8, "0")}`,
    paramsHash: hash,
    params,
    score: opts.passed ? 1.5 + opts.totalReturn : 0.2,
    passed: opts.passed,
    failureReasons: opts.passed ? [] : [{ code: "LOW_RETURN", message: "below threshold" }],
    generatorType: "random",
    parentCandidateIds: [],
    durationMs: 10,
    createdAt: new Date(Date.UTC(2026, 11, 26, 0, 0, iteration)).toISOString(),
    researchEvaluationIdentity: stamped.researchEvaluationIdentity,
    researchEvaluationHash: stamped.researchEvaluationHash,
    engineCostModel: stamped.classification.engineCostModel,
    rankingCompatibilityGroup: stamped.classification.rankingCompatibilityGroup,
    rankingEligible: stamped.classification.rankingEligible,
    windowResults: [
      {
        symbol: "BTCUSDT",
        windowId: "w1",
        windowLabel: "w1",
        requestedFrom: 0,
        requestedTo: 1,
        requiredForPass: true,
        totalReturn: opts.totalReturn,
        mdd: opts.mdd,
        trades: opts.trades,
        winRate: 0.58,
        profitFactor: opts.profitFactor,
        totalCost: 12,
      },
    ],
    costStressResults:
      opts.stressPassed == null
        ? []
        : [
            {
              scenarioId: "stress_1_5x",
              label: "1.5x",
              requiredForPass: true,
              feeMultiplier: 1.5,
              slippageMultiplier: 1.5,
              spreadMultiplier: 1.5,
              fundingMultiplier: 1,
              costGuardKMultiplier: 1,
              passed: opts.stressPassed,
              totalReturn: opts.totalReturn * 0.9,
              mdd: opts.mdd,
              profitFactor: opts.stressPassed ? Math.max(1.1, opts.profitFactor * 0.9) : 0.8,
              tradeCount: opts.trades,
              failureReasons: opts.stressPassed ? [] : ["stress_fail"],
            } as StrategySearchTrial["costStressResults"][number],
          ],
    jitterResults:
      opts.jitterPassed == null
        ? []
        : [
            {
              sampleIndex: 0,
              paramsHash: `${hash}_j0`,
              passed: opts.jitterPassed,
              score: opts.jitterPassed ? (opts.passed ? (1.5 + opts.totalReturn) * 0.92 : 0.2) : 0.1,
              totalReturn: opts.totalReturn * (opts.jitterPassed ? 0.9 : 0.1),
              mdd: opts.mdd * (opts.jitterPassed ? 1.05 : 2.5),
            } as StrategySearchTrial["jitterResults"][number],
          ],
  };
}

function makeCanonicalCard(jobId: string, overrides?: Partial<ResearchResultCardView>): ResearchResultCardView {
  return {
    iteration: 1857,
    reviewToken: "rev_tok_1857",
    candidateId: "candidate_00001857",
    paramsHash: "hash_1857_vol_breakout",
    readableName: "변동성 돌파 · 공격형",
    displayAlias: "변동성 돌파 · 공격형",
    strategyFamily: "volatility_breakout",
    rankingCompatibilityGroup: "safe_execution_price_v1",
    symbol: "BTCUSDT",
    timeframe: "15m",
    sourceResearchJobId: jobId,
    netReturn: 1.201314,
    maxDrawdown: -0.083963,
    tradeCount: 73,
    profitFactor: 2.9835,
    winRate: 0.62,
    sharpe: 2.1,
    patternStack: "변동성 돌파",
    confidence: "충분",
    risk: "낮음",
    miniSeries: [1, 1.4, 2.201314],
    totalCost: 20,
    costStatus: "비용 스트레스 통과",
    sampleConfidence: "충분",
    sampleConfidenceDetail: "거래 73회",
    score: 3.1,
    stressPassed: true,
    jitterPassed: true,
    robustnessStatus: "거래 안정성 통과",
    overfittingRisk: "낮음",
    eligibilityStatus: "최종 추천 가능",
    recommendable: true,
    finalRecommendable: true,
    roles: ["TOP 수익", "최종 추천"],
    registrationState: "미등록",
    registeredStrategyId: null,
    clusterId: "cluster_vb_1857",
    isRepresentative: true,
    memberCount: 1,
    strongestPoint: "순수익 120.13%",
    primaryWeakness: "추가 검증 권장",
    recommendationReason: "기준 통과",
    leverageLabel: "1.0x",
    ...overrides,
  };
}

function makeFakeSummary(jobId: string, card: ResearchResultCardView): ResearchResultsSummaryView {
  return {
    jobId,
    searchName: "BTCUSDT 15m Step05",
    status: "completed",
    symbol: "BTCUSDT",
    timeframe: "15m",
    outcome: { code: "RECOMMENDATION_READY", titleKo: "완료", detailKo: "완료" },
    counts: {
      evaluatedStrategies: 4816,
      qualifiedStrategies: 1093,
      uniqueQualifiedStrategies: 1093,
      clusteredRepresentatives: 1,
      registeredStrategies: 0,
      promotedStrategies: 0,
      recommendationEligibleStrategies: 911,
      backtestRecommendedStrategies: 10,
      stageBasicQualified: 1093,
      stageStabilityPassed: 1093,
      stageCostPassed: 911,
      stageSampleOk: 911,
      stageOverfitOk: 911,
      stageFinalRecommendable: 911,
      top10Saved: 1,
    },
    equation: "",
    liveSearchBest: { labelKo: "실시간", netReturn: card.netReturn, iteration: card.iteration, paramsHash: card.paramsHash, readableName: card.readableName, explanationKo: "" },
    finalizedBest: { labelKo: "최종", netReturn: card.netReturn, iteration: card.iteration, paramsHash: card.paramsHash, readableName: card.readableName, explanationKo: "" },
    topProfit: card,
    topStable: card,
    topRecommend: card,
    backtestRecommendations: [card],
    top10: [card],
    top10RankChanges: [],
    clusters: [],
    representatives: [card],
    selectionSummary: {
      whyTopSelected: [],
      whyExcluded: [],
      overfittingNote: "",
      costSensitivityNote: "",
      drawdownRiskNote: "",
      tradeConfidenceNote: "",
      nextActions: [],
    },
  } as unknown as ResearchResultsSummaryView;
}

describe("RELEASE_01_STEP_05 candidate identity reconciliation", () => {
  beforeEach(() => {
    originalEnv = {};
    for (const key of ENV_KEYS) originalEnv[key] = process.env[key];
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-step05-test-"));
    searchRoot = path.join(dataRoot, "strategy-search");
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
    process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
    process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
    invalidateJsonStoreCache();
    setStrategySearchApiStoreOptionsForTests({ rootDir: searchRoot });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setStrategySearchApiStoreOptionsForTests(null);
    invalidateJsonStoreCache();
    for (const key of ENV_KEYS) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    if (dataRoot && fs.existsSync(dataRoot)) {
      fs.rmSync(dataRoot, { recursive: true, force: true });
    }
  });

  it("maps canonical strategyFamily enum labels consistently across /results and /strategy-search", () => {
    const cases: Array<[string, string]> = [
      ["volatility_breakout", "변동성 돌파"],
      ["ema_trend", "EMA 추세"],
      ["rsi_mean_reversion", "RSI 되돌림"],
      ["order_block", "오더블록"],
      ["support_resistance", "지지·저항"],
      ["supply_demand", "수급 구간"],
    ];
    for (const [enumId, expectedResultsKo] of cases) {
      expect(customerSemanticLabel(enumId)).toBe(expectedResultsKo);
    }
    expect(
      customerCandidateName({
        readableName: "BTCUSDT 15m · 변동성 돌파 · 단일 역할 · 공격형 · 자동1.0–2.5x",
        strategyFamily: "volatility_breakout",
        pattern: "변동성 돌파",
        symbol: "BTCUSDT",
        timeframe: "15m",
      }),
    ).toBe("변동성 돌파 · BTCUSDT · 15m");
    expect(canonicalStrategyFamilyLabelKo("volatility_breakout", null)).toBe("변동성 돌파");
    expect(canonicalStrategyFamilyLabelKo("ema_trend", null)).toBe("EMA 추세");
    expect(canonicalStrategyFamilyLabelKo("rsi_mean_reversion", null)).toBe("RSI 되돌림");
    expect(canonicalStrategyFamilyLabelKo(null, null)).toBeNull();
  });

  it("reconciles canonical candidate_00001857 even when /trials page only holds early iterations 0..199, without merging metrics across IDs or crossing jobs", () => {
    const jobId = "search_step05_job";
    const canonical = makeCanonicalCard(jobId);
    const foreignCard = makeCanonicalCard("search_other_job", {
      candidateId: "candidate_foreign_9999",
      iteration: 9999,
      paramsHash: "hash_foreign_9999",
    });
    const earlyTrial: StrategySearchTrialRow = {
      iteration: 42,
      candidateId: "candidate_00000042",
      paramsHash: "hash_00000042",
      score: 0.9,
      passed: true,
      generatorType: "random",
      durationMs: 12,
      failureReasonCodes: [],
      readableName: "EMA 추세 · 균형형",
      strategyFamily: "ema_trend",
      strategyFamilyLabelKo: "EMA 추세",
      totalReturn: 0.2038,
      mdd: -0.112,
      trades: 18,
      profitFactor: 1.45,
      params: { ema_fast: 14 },
      rankingCompatibilityGroup: "safe_execution_price_v1",
    };
    const sameReturnDifferentId: StrategySearchTrialRow = {
      ...earlyTrial,
      iteration: 43,
      candidateId: "candidate_00000043",
      paramsHash: "hash_00000043",
      totalReturn: 1.201314,
      mdd: -0.21,
      trades: 9,
      profitFactor: 1.1,
      params: { ema_fast: 99 },
    };

    const summary = makeFakeSummary(jobId, canonical);
    summary.representatives = [canonical, foreignCard];
    const reconciled = reconcileTerminalCandidates({
      jobId,
      resultsSummary: summary,
      trials: [earlyTrial, sameReturnDifferentId],
      jitterEnabled: true,
    });

    expect(reconciled.some((r) => r.candidateId === "candidate_foreign_9999")).toBe(false);
    const c1857 = reconciled.find((r) => r.candidateId === "candidate_00001857");
    expect(c1857).toBeDefined();
    expect(c1857?.strategyFamily).toBe("volatility_breakout");
    expect(c1857?.strategyFamilyLabelKo).toBe("변동성 돌파");
    expect(c1857?.totalReturn).toBeCloseTo(1.201314, 6);
    expect(c1857?.mdd).toBeCloseTo(-0.083963, 6);
    expect(c1857?.profitFactor).toBeCloseTo(2.9835, 4);
    expect(c1857?.trades).toBe(73);
    // Must NOT borrow params from same-return different ID
    expect(c1857?.params).toBeNull();
    // Different IDs remain distinct
    expect(reconciled.find((r) => r.candidateId === "candidate_00000043")?.params).toEqual({ ema_fast: 99 });
    expect(selectPrimaryHoldoutCandidate({ reconciledTrials: reconciled, resultsSummary: summary })?.candidateId)
      .toBe("candidate_00001857");
  });

  it("renders canonical candidate_00001857 in StrategySearchV5Terminal and targets it for Holdout", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => {});

    const jobId = "search_682251f1_fixture";
    const canonical = makeCanonicalCard(jobId);
    const summary = makeFakeSummary(jobId, canonical);
    const earlyTrial: StrategySearchTrialRow = {
      iteration: 12,
      candidateId: "candidate_00000012",
      paramsHash: "hash_00000012",
      score: 0.7,
      passed: true,
      generatorType: "random",
      durationMs: 10,
      failureReasonCodes: [],
      readableName: "EMA 추세 · 균형형",
      strategyFamily: "ema_trend",
      strategyFamilyLabelKo: "EMA 추세",
      totalReturn: 0.2038,
      mdd: -0.14,
      trades: 14,
      profitFactor: 1.32,
      params: { ema_fast: 12 },
      rankingCompatibilityGroup: "safe_execution_price_v1",
    };
    const detail = {
      id: jobId,
      status: "completed",
      completionReason: "DEADLINE_REACHED",
      createdAt: "2026-12-26T00:00:00Z",
      updatedAt: "2026-12-26T01:00:00Z",
      startedAt: "2026-12-26T00:00:01Z",
      finishedAt: "2026-12-26T01:00:00Z",
      maxIterations: 4816,
      completedIterations: 4816,
      nextIteration: 4816,
      progressRatio: 1,
      evaluatedCount: 4816,
      gatePassedCount: 1093,
      rejectedCount: 3723,
      qualifiedCount: 1093,
      executionActive: false,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      config: { strategyTemplateId: "t", symbols: ["BTCUSDT"], timeframe: "15m", jitter: { enabled: true } },
      checkpoint: { completedIterations: 4816, nextIteration: 4816, updatedAt: "2026-12-26T01:00:00Z" },
    } as unknown as StrategySearchJobDetail;

    const onRunHoldout = vi.fn();
    render(
      React.createElement(StrategySearchV5Terminal, {
        detail,
        detailLoading: false,
        jobMissing: false,
        missingJobId: null,
        trials: { jobId, total: 4816, limit: 200, offset: 0, trials: [earlyTrial] },
        resultsSummary: summary,
        heldOutState: {
          reservation: { fromUtc: "2026-11-01T00:00:00Z", toUtc: "2026-12-01T00:00:00Z" },
          result: null,
        } as unknown as Parameters<typeof StrategySearchV5Terminal>[0]["heldOutState"],
        canRunResearch: true,
        actionPending: false,
        selectedScatterPointId: null,
        onSelectScatterPointId: () => {},
        onRunAction: () => {},
        onOpenCandidateModal: () => {},
        onRequestPrint: () => {},
        onOpenBuilderForNew: () => {},
        onOpenBuilderWithCurrent: () => {},
        onRunHoldout,
        onSelectNewestJob: () => {},
        onRetryMissingJob: () => {},
      }),
    );

    const safeTable = screen.getByTestId("ranking-group-safe");
    expect(within(safeTable).getByText("변동성 돌파 · 공격형")).toBeTruthy();
    expect(within(safeTable).getByText("+120.13%")).toBeTruthy();
    expect(within(safeTable).getByText("-8.40%")).toBeTruthy();
    expect(within(safeTable).getByText(/73회/)).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "재무 · 강건성 검증" }));
    fireEvent.click(screen.getByRole("button", { name: "최고 후보 Holdout 검증" }));
    expect(onRunHoldout).toHaveBeenCalledTimes(1);
    expect(onRunHoldout.mock.calls[0]?.[0]?.candidateId).toBe("candidate_00001857");
  });

  it("preserves candidateId/sourceTrialIteration/sourceResearchJobId in liveTop10 and strategyFamily in trials API", () => {
    const store: StrategySearchStoreOptions = { rootDir: searchRoot };
    const job = createSearchJob(baseConfig(2), store);
    saveJobExecutionProfile(job.id, baseProfile(), store);
    const plan = createEmptySearchPlan({
      searchName: "step05-api-test",
      depthProfile: "fast",
      qualificationProfile: "balanced",
      candidateBudget: 2,
      stageBatchSize: 2,
      qualifiedTarget: 1,
      maxRuntimeMs: 60_000,
      spaces: [{ id: "breakout", labelKo: "변동성 돌파" }],
      stopWhenQualifiedTarget: false,
    });
    saveSearchPlan(job.id, plan, store);
    const trial = makeTrial(job.id, 1857, {
      candidateId: "candidate_00001857",
      paramsHash: "hash_vb_1857",
      confirmBull: true,
      passed: true,
      totalReturn: 1.201314,
      mdd: -0.083963,
      trades: 73,
      profitFactor: 2.9835,
      stressPassed: true,
      jitterPassed: true,
    });
    saveSearchTrial(trial, store);
    buildAndPersistResearchResultsProjection(job.id, store, "complete", { persistTop10: true });

    const detail = getStrategySearchJobApi(job.id, store);
    expect(detail.liveTop10?.entries[0]?.candidateId).toBe("candidate_00001857");
    expect(detail.liveTop10?.entries[0]?.sourceTrialIteration).toBe(1857);
    expect(detail.liveTop10?.entries[0]?.sourceResearchJobId).toBe(job.id);

    const trialsPage = listStrategySearchTrialsApi(job.id, { limit: 10, offset: 0 }, store);
    expect(trialsPage.trials[0]?.candidateId).toBe("candidate_00001857");
    expect(trialsPage.trials[0]?.strategyFamily).toBe("volatility_breakout");
    expect(trialsPage.trials[0]?.strategyFamilyLabelKo).toBe("변동성 돌파");
  });

  it("recovers stale projection deterministically without changing canonical trials and enforces cross-account 404", async () => {
    const store: StrategySearchStoreOptions = { rootDir: searchRoot };
    const owner = await createUser({
      username: "step05_owner",
      displayName: "Step05 Owner",
      role: "admin",
      password: "StrongPassword123!",
    });
    const other = await createUser({
      username: "step05_other",
      displayName: "Step05 Other",
      role: "operator",
      password: "StrongPassword123!",
    });
    const ownerSession = createSession(owner.userId);
    const otherSession = createSession(other.userId);

    const job = createSearchJob(baseConfig(3), { ...store, ownerUserId: owner.userId });
    saveJobExecutionProfile(job.id, baseProfile(), store);
    saveSearchPlan(
      job.id,
      createEmptySearchPlan({
        searchName: "step05-recovery-test",
        depthProfile: "fast",
        qualificationProfile: "balanced",
        candidateBudget: 3,
        stageBatchSize: 3,
        qualifiedTarget: 1,
        maxRuntimeMs: 60_000,
        spaces: [{ id: "breakout", labelKo: "변동성 돌파" }],
        stopWhenQualifiedTarget: false,
      }),
      store,
    );

    const t0 = makeTrial(job.id, 0, {
      candidateId: "candidate_00001857",
      paramsHash: "hash_vb_1857",
      confirmBull: true,
      passed: true,
      totalReturn: 1.201314,
      mdd: -0.083963,
      trades: 73,
      profitFactor: 2.9835,
      stressPassed: true,
      jitterPassed: true,
    });
    const t1 = makeTrial(job.id, 1, {
      passed: false,
      confirmBull: false,
      totalReturn: -0.04,
      mdd: -0.09,
      trades: 20,
      profitFactor: 0.85,
      stressPassed: false,
      jitterPassed: false,
    });
    saveSearchTrial(t0, store);
    saveSearchTrial(t1, store);
    markSearchJobRunning(job.id, store);

    // Persist an older stale projection before the final basic-passed non-recommendable trial lands
    buildAndPersistResearchResultsProjection(job.id, store, "partial", { persistTop10: true });

    const t2 = makeTrial(job.id, 2, {
      candidateId: "candidate_00000002",
      paramsHash: "hash_basic_only_2",
      confirmBull: false,
      passed: true,
      totalReturn: 0.15,
      mdd: -0.1,
      trades: 18,
      profitFactor: 1.3,
      stressPassed: false,
      jitterPassed: false,
    });
    saveSearchTrial(t2, store);
    saveSearchPlan(
      job.id,
      {
        ...createEmptySearchPlan({
          searchName: "step05-recovery-test",
          depthProfile: "fast",
          qualificationProfile: "balanced",
          candidateBudget: 3,
          stageBatchSize: 3,
          qualifiedTarget: 1,
          maxRuntimeMs: 60_000,
          spaces: [{ id: "breakout", labelKo: "변동성 돌파" }],
          stopWhenQualifiedTarget: false,
        }),
        globalSeenHashes: [t0.paramsHash, t1.paramsHash, t2.paramsHash],
        qualifiedHashes: [t0.paramsHash, t2.paramsHash],
      },
      store,
    );
    patchSearchJob(
      job.id,
      (cur) => ({
        status: "completed",
        finishedAt: "2026-12-26T02:00:00Z",
        checkpoint: { ...cur.checkpoint, completedIterations: 3, nextIteration: 3, updatedAt: "2026-12-26T02:00:00Z" },
      }),
      store,
    );

    const beforeJob = getSearchJob(job.id, store)!;
    const beforeProj = readResearchResultsProjectionReadOnly(job.id, store)!;
    expect(researchResultsProjectionIsStale(beforeProj.projection, beforeJob)).toBe(true);
    expect(beforeProj.projection.summary?.counts.evaluatedStrategies).toBe(2);
    expect(beforeProj.projection.summary?.counts.stageBasicQualified).toBe(1);
    expect(beforeProj.projection.summary?.counts.stageFinalRecommendable).toBe(1);

    // Recover using canonical path
    expect(finalizeTerminalResultsProjectionIfNeeded(job.id, store)).toBe(true);
    const after1 = readResearchResultsProjectionReadOnly(job.id, store)!;
    expect(researchResultsProjectionIsStale(after1.projection, getSearchJob(job.id, store)!)).toBe(false);
    expect(after1.projection.completeness).toBe("complete");
    expect(after1.projection.summary?.counts.evaluatedStrategies).toBe(3);
    expect(after1.projection.summary?.counts.stageBasicQualified).toBe(2);
    expect(after1.projection.summary?.counts.stageFinalRecommendable).toBe(1);
    expect(after1.projection.summary?.topProfit?.candidateId).toBe("candidate_00001857");
    expect(after1.projection.summary?.topProfit?.strategyFamily).toBe("volatility_breakout");

    // Repeated call is a strict no-op (idempotent)
    expect(finalizeTerminalResultsProjectionIfNeeded(job.id, store)).toBe(false);

    // Deterministic rebuild check (ignoring createdAt timestamp)
    const rebuilt = buildAndPersistResearchResultsProjection(job.id, store, "complete", { persistTop10: true });
    expect(rebuilt.counts).toEqual(after1.projection.summary?.counts);
    expect(rebuilt.topProfit?.candidateId).toBe("candidate_00001857");

    // Cross-account isolation on read-only route
    const ownerRes = await resultsSummaryGet(makeRequest(job.id, ownerSession.token), { params: Promise.resolve({ jobId: job.id }) });
    expect(ownerRes.status).toBe(200);
    const otherRes = await resultsSummaryGet(makeRequest(job.id, otherSession.token), { params: Promise.resolve({ jobId: job.id }) });
    expect(otherRes.status).toBe(404);
    const unauthRes = await resultsSummaryGet(makeRequest(job.id), { params: Promise.resolve({ jobId: job.id }) });
    expect(unauthRes.status).toBe(401);
  });
});
