import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveBacktestResult } from "../src/lib/rextora/backtest/backtestStore";
import type { BacktestConfig, BacktestReport } from "../src/lib/rextora/backtest/backtestTypes";
import { preparePaperSessionService, projectPaperBacktestBaselineCustomerView, readPaperBacktestBaseline } from "../src/lib/rextora/paper/paperSessionService";
import { getCurrentPaperSession } from "../src/lib/rextora/paper/paperSessionStore";
import { createStrategy, ensureStrategyStore, getStrategyById, saveStrategy, updateStrategyDisplayMeta } from "../src/lib/rextora/strategy/strategyStore";
import { computeParamsHash } from "../src/lib/rextora/strategy/strategyHash";
import { buildStrategyExecutionProvenance } from "../src/lib/rextora/strategy/strategyExecutionProvenance";
import {
  buildResearchCostProvenance,
  ENGINE_COST_MODEL_SAFE,
  GROUP_SAFE,
  stampResearchEvaluation,
} from "../src/lib/rextora/strategySearch/researchEvaluationIdentity";
import {
  createSearchJob,
  markSearchJobCompleted,
  markSearchJobRunning,
  saveSearchTrial,
} from "../src/lib/rextora/strategySearch/jobStore";
import { saveJobExecutionProfile } from "../src/lib/rextora/strategySearch/jobExecutionProfile";
import { createStrategySearchCandidateId } from "../src/lib/rextora/strategySearch/searchId";
import type { StrategySearchConfig } from "../src/lib/rextora/strategySearch/types";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const OWNER = "paper_backtest_evidence_owner";
const OTHER = "paper_backtest_evidence_other";

describe("authenticated Paper Backtest evidence linkage", () => {
  let cleanupStrategies: (() => void) | undefined;
  let root = "";
  let previousBacktestsRoot: string | undefined;
  let previousPaperRoot: string | undefined;
  let previousSearchRoot: string | undefined;
  let strategyId = "";
  let strategyHash = "";

  beforeEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = installIsolatedStrategyStore().cleanup;
    ensureStrategyStore();
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-bt-evidence-"));
    previousBacktestsRoot = process.env.REXTORA_BACKTESTS_DIR;
    previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    previousSearchRoot = process.env.REXTORA_STRATEGY_SEARCH_DIR;
    process.env.REXTORA_BACKTESTS_DIR = path.join(root, "backtests");
    process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(root, "paper");
    process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(root, "search");
    const strategy = createStrategy({
      name: "evidence-linked safe strategy",
      ownerUserId: OWNER,
      strategyType: "safe_params",
    });
    strategyId = strategy.id;
    strategyHash = strategy.strategyHash!;
  });

  afterEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = undefined;
    fs.rmSync(root, { recursive: true, force: true });
    if (previousBacktestsRoot === undefined) delete process.env.REXTORA_BACKTESTS_DIR;
    else process.env.REXTORA_BACKTESTS_DIR = previousBacktestsRoot;
    if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
    else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
    if (previousSearchRoot === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_DIR;
    else process.env.REXTORA_STRATEGY_SEARCH_DIR = previousSearchRoot;
  });

  function saveEvidence(overrides: {
    ownerUserId?: string | null;
    strategyId?: string;
    strategyHash?: string;
    reportStrategyHash?: string;
    status?: "completed" | "failed";
    sourceType?: "user_backtest_run" | "research_evaluation";
    dataSource?: "binance" | "synthetic-test";
    symbols?: string[];
    configSymbols?: string[];
    feeRate?: number;
  } = {}) {
    const recordStrategyId = overrides.strategyId ?? strategyId;
    const recordHash = overrides.strategyHash ?? strategyHash;
    const symbols = overrides.symbols ?? ["BTCUSDT"];
    const report: BacktestReport = {
      strategyId: recordStrategyId,
      strategyHash: overrides.reportStrategyHash ?? recordHash,
      strategyName: "evidence-linked safe strategy",
      sourceStatus: "user_created",
      symbol: symbols[0] ?? "BTCUSDT",
      symbols,
      timeframe: "15m",
      fromDate: "2026-01-01",
      toDate: "2026-02-01",
      requestedFrom: null,
      requestedTo: null,
      actualFirstCandleTime: "2026-01-01T00:00:00.000Z",
      actualLastCandleTime: "2026-02-01T00:00:00.000Z",
      candleCount: 100,
      processedCandleCount: 100,
      dataSource: overrides.dataSource ?? "binance",
      totalReturn: 0.02,
      mdd: -0.03,
      tradeCount: 4,
      winRate: 0.5,
      averageTrade: 0.005,
      profitFactor: 1.1,
      maxConsecutiveLosses: 2,
      feeImpact: 0,
      feeTotal: 0,
      slippageTotal: 0,
      fundingTotal: 0,
      spreadTotal: 0,
      costs: { fees: 0, slippage: 0, funding: 0, spread: 0, totalTradingCost: 0 },
      monthlyReturns: [],
      negativeMonths: 0,
      startingBalance: 10_000,
      endingBalance: 10_200,
      validation: {
        paramsHashVerified: true,
        feesApplied: true,
        slippageApplied: true,
        fundingApplied: false,
        spreadApplied: false,
        noRealOrders: true,
      },
    };
    const config: BacktestConfig = {
      strategyId: recordStrategyId,
      symbols: overrides.configSymbols ?? symbols,
      timeframe: "15m",
      balance: 10_000,
      feeRate: overrides.feeRate ?? 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0.0001,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0.0001,
      costStressMultipliers: [1],
      costGuardK: 3,
      dataMode: overrides.dataSource ?? "binance",
    };
    return saveBacktestResult({
      config,
      report,
      trades: [],
      strategyId: recordStrategyId,
      strategyHash: recordHash,
      sourceType: overrides.sourceType ?? "user_backtest_run",
      status: overrides.status ?? "completed",
      ownerUserId: overrides.ownerUserId ?? OWNER,
      hasChartEvidence: false,
    });
  }

  function saveRecommendableSearchTrial(input: {
    job: { id: string };
    config: StrategySearchConfig;
    params: Record<string, unknown>;
    paramsHash: string;
    iteration: number;
  }) {
    const cost = {
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0.0001,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0.0001,
    };
    const costStressScenarios = [{
      id: "stress-1",
      label: "Stress 1",
      requiredForPass: true,
      feeMultiplier: 1.5,
      slippageMultiplier: 1.5,
      fundingMultiplier: 1,
      spreadMultiplier: 1,
      costGuardKMultiplier: 1,
    }];
    const jitterConfig = {
      enabled: true,
      sampleCount: 1,
      mutationScale: 0.1,
      seed: 42,
      minimumPassRate: 1,
      maximumScoreDropRatio: 0.5,
      parameterRanges: [{ key: "ema_fast", min: 10, max: 40, step: 1, valueType: "integer" as const }],
    };
    const passPolicy = { thresholds: { minTradeCount: 1, maxMdd: -0.25 } };
    const scoreWeights = {
      returnWeight: 1,
      mddWeight: 0,
      profitFactorWeight: 0,
      winRateWeight: 0,
      tradeAdequacyWeight: 0,
      negativeMonthWeight: 0,
      consistencyWeight: 0,
    };
    const researchEvaluation = stampResearchEvaluation({
      params: input.params,
      paramsHash: input.paramsHash,
      cost,
      symbols: input.config.symbols,
      timeframe: input.config.timeframe,
      windows: input.config.evaluationWindows,
      dataVersion: input.config.dataVersion,
      evaluationBalance: 10_000,
      passPolicy,
      scoreWeights,
      costStressScenarios,
      jitterConfig,
      engineCostModel: ENGINE_COST_MODEL_SAFE,
    });
    const window = input.config.evaluationWindows[0]!;
    const searchRoot = process.env.REXTORA_STRATEGY_SEARCH_DIR!;
    saveJobExecutionProfile(input.job.id, {
      version: 1,
      balance: 10_000,
      baseCostConfig: cost,
      passPolicy,
      scoreWeights,
      costStressScenarios,
      jitterConfig,
      dataRef: { availableFrom: window.fromOpenTime, availableTo: window.toOpenTime, source: "preloaded" },
    }, { rootDir: searchRoot });
    saveSearchTrial({
      jobId: input.job.id,
      iteration: input.iteration,
      candidateId: createStrategySearchCandidateId(input.job.id, input.iteration),
      params: input.params,
      paramsHash: input.paramsHash,
      generatorType: "random",
      parentCandidateIds: [],
      score: 1,
      passed: true,
      failureReasons: [],
      windowResults: [{
        windowId: window.id,
        symbol: input.config.symbols[0],
        totalReturn: 0.1,
        mdd: -0.1,
        trades: 20,
        winRate: 0.6,
        profitFactor: 1.5,
        totalCost: 10,
      }],
      costStressResults: [{
        scenarioId: "stress-1",
        requiredForPass: true,
        feeMultiplier: 1.5,
        slippageMultiplier: 1.5,
        fundingMultiplier: 1,
        spreadMultiplier: 1,
        costGuardKMultiplier: 1,
        passed: true,
      }],
      jitterResults: [{ sampleIndex: 0, paramsHash: `jitter-${input.paramsHash}`, passed: true, score: 1 }],
      researchEvaluationIdentity: researchEvaluation.researchEvaluationIdentity,
      researchEvaluationHash: researchEvaluation.researchEvaluationHash,
      engineCostModel: ENGINE_COST_MODEL_SAFE,
      rankingCompatibilityGroup: GROUP_SAFE,
      rankingEligible: true,
      promotionEligible: true,
      durationMs: 1,
      createdAt: new Date().toISOString(),
    }, { rootDir: searchRoot });
  }

  it("accepts persisted completed evidence for the same owner and canonical strategy", () => {
    const evidence = saveEvidence();
    const session = preparePaperSessionService(
      { strategyId, backtestRunId: evidence.id, symbol: "BTCUSDT", timeframe: "15m" },
      { actor: { userId: OWNER, role: "operator" }, manageExecutor: false },
    );
    expect(session).toMatchObject({
      strategyId,
      strategyHash,
      backtestRunId: evidence.id,
      ownerUserId: OWNER,
      status: "ready",
      exchangeCalled: false,
    });
    expect(readPaperBacktestBaseline({
      session,
      strategy: getStrategyById(strategyId)!,
      actor: { userId: OWNER, role: "operator" },
    })).toMatchObject({
      status: "verified",
      runId: evidence.id,
      strategyHash,
      symbol: "BTCUSDT",
      timeframe: "15m",
      fromDate: "2026-01-01",
      toDate: "2026-02-01",
      actualFirstCandleTime: "2026-01-01T00:00:00.000Z",
      actualLastCandleTime: "2026-02-01T00:00:00.000Z",
      candleCount: 100,
      metrics: {
        totalReturn: 0.02,
        mdd: -0.03,
        tradeCount: 4,
        winRate: 0.5,
        profitFactor: 1.1,
      },
    });
  });

  it("rejects a Search candidate Backtest whose saved fee differs from the authoritative Search cost profile", () => {
    const searchRoot = process.env.REXTORA_STRATEGY_SEARCH_DIR!;
    const params = { ema_fast: 20 };
    const paramsHash = computeParamsHash(params);
    const fromOpenTime = Date.UTC(2025, 0, 1);
    const toOpenTime = Date.UTC(2025, 0, 31);
    const searchConfig: StrategySearchConfig = {
      searchVersion: "1",
      strategyTemplateId: "paper_cost_parity_fixture",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      dataVersion: "isolated-fixture-v1",
      seed: 1,
      generatorType: "random",
      maxIterations: 1,
      parameterRanges: [{ key: "ema_fast", min: 20, max: 20, step: 1 }],
      evaluationWindows: [{ id: "w1", label: "fixture", fromOpenTime, toOpenTime }],
      passCriteria: { minTradeCount: 1, requireAllWindowsPass: true },
      costStress: { enabled: true, multipliers: [1, 1.5] },
      jitter: { enabled: true, samples: 1, relativeAmplitude: 0.1 },
    };
    const job = createSearchJob(searchConfig, { rootDir: searchRoot, ownerUserId: OWNER });
    markSearchJobRunning(job.id, { rootDir: searchRoot });
    markSearchJobCompleted(job.id, { rootDir: searchRoot });

    const researchCost = {
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0.0001,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0.0001,
    };
    saveRecommendableSearchTrial({ job, config: searchConfig, params, paramsHash, iteration: 0 });

    const candidate = createStrategy({
      name: "cost-parity candidate",
      ownerUserId: OWNER,
      strategyType: "safe_params",
      sourceParamsHash: paramsHash,
      executionProvenance: buildStrategyExecutionProvenance({
        engineCostModel: ENGINE_COST_MODEL_SAFE,
        rankingCompatibilityGroup: GROUP_SAFE,
        researchEvaluationHash: "cost-parity-research-evaluation",
        sourceResearchJobId: job.id,
        sourceIteration: 0,
        candidateParamsHash: paramsHash,
        reconstructed: false,
        costAssumptions: buildResearchCostProvenance({
          engineCostModel: ENGINE_COST_MODEL_SAFE,
          cost: researchCost,
          costGuardK: 3,
        }),
      })!,
    });
    const mismatchedEvidence = saveEvidence({ strategyId: candidate.id, strategyHash: candidate.strategyHash, feeRate: 0.0008 });

    expect(() => preparePaperSessionService({
      strategyId: candidate.id,
      backtestRunId: mismatchedEvidence.id,
      sourceResearchJobId: job.id,
      sourceTrialIteration: 0,
      symbol: "BTCUSDT",
      timeframe: "15m",
    }, {
      actor: { userId: OWNER, role: "operator" },
      manageExecutor: false,
    })).toThrowError(expect.objectContaining({ code: "BACKTEST_COST_MISMATCH" }));
    expect(getCurrentPaperSession({ rootDir: path.join(root, "paper") })).toBeNull();

    const matchingEvidence = saveEvidence({ strategyId: candidate.id, strategyHash: candidate.strategyHash });
    const prepared = preparePaperSessionService({
      strategyId: candidate.id,
      backtestRunId: matchingEvidence.id,
      sourceResearchJobId: job.id,
      sourceTrialIteration: 0,
      symbol: "BTCUSDT",
      timeframe: "15m",
    }, {
      actor: { userId: OWNER, role: "operator" },
      manageExecutor: false,
    });
    expect(prepared).toMatchObject({
      status: "ready",
      backtestRunId: matchingEvidence.id,
      eventSequenceCostAssumptions: { feeRate: 0.0004 },
    });
    const mismatchedBaselineEvidence = saveEvidence({
      strategyId: candidate.id,
      strategyHash: candidate.strategyHash,
      feeRate: 0.0008,
    });
    expect(readPaperBacktestBaseline({
      session: {
        ...prepared,
        backtestRunId: mismatchedBaselineEvidence.id,
        backtestResultId: mismatchedBaselineEvidence.id,
      },
      strategy: getStrategyById(candidate.id)!,
      actor: { userId: OWNER, role: "operator" },
    })).toEqual({ status: "unavailable" });

    const unverifiedCandidate = createStrategy({
      name: "candidate without persisted cost evidence",
      ownerUserId: OWNER,
      strategyType: "safe_params",
      sourceParamsHash: paramsHash,
      executionProvenance: buildStrategyExecutionProvenance({
        engineCostModel: ENGINE_COST_MODEL_SAFE,
        rankingCompatibilityGroup: GROUP_SAFE,
        researchEvaluationHash: "unverified-cost-research-evaluation",
        sourceResearchJobId: job.id,
        sourceIteration: 0,
        candidateParamsHash: paramsHash,
        reconstructed: false,
      })!,
    });
    const unverifiedEvidence = saveEvidence({
      strategyId: unverifiedCandidate.id,
      strategyHash: unverifiedCandidate.strategyHash,
    });
    fs.unlinkSync(path.join(searchRoot, "jobs", `${job.id}.execution.json`));
    expect(() => preparePaperSessionService({
      strategyId: unverifiedCandidate.id,
      backtestRunId: unverifiedEvidence.id,
      sourceResearchJobId: job.id,
      sourceTrialIteration: 0,
      symbol: "BTCUSDT",
      timeframe: "15m",
    }, {
      actor: { userId: OWNER, role: "operator" },
      manageExecutor: false,
    })).toThrowError(expect.objectContaining({ code: "RESEARCH_SOURCE_NOT_VERIFIED" }));
  });

  it("keeps linked evidence readable after a display-only strategy rename", () => {
    const evidence = saveEvidence();
    const session = preparePaperSessionService(
      { strategyId, backtestRunId: evidence.id, symbol: "BTCUSDT", timeframe: "15m" },
      { actor: { userId: OWNER, role: "operator" }, manageExecutor: false },
    );
    const beforeRename = getStrategyById(strategyId)!;

    updateStrategyDisplayMeta(strategyId, { name: "Renamed research candidate" });
    const afterRename = getStrategyById(strategyId)!;
    expect(afterRename.name).toBe("Renamed research candidate");
    expect(afterRename.strategyHash).toBe(beforeRename.strategyHash);
    expect(session.status).toBe("ready");
    expect(readPaperBacktestBaseline({
      session,
      strategy: afterRename,
      actor: { userId: OWNER, role: "operator" },
    })).toMatchObject({
      status: "verified",
      strategyHash,
      metrics: { totalReturn: 0.02, mdd: -0.03, tradeCount: 4 },
    });
    const customerView = projectPaperBacktestBaselineCustomerView({
      session,
      actor: { userId: OWNER, role: "operator" },
    });
    expect(customerView).toMatchObject({
      status: "verified",
      symbol: "BTCUSDT",
      timeframe: "15m",
      metrics: { totalReturn: 0.02, mdd: -0.03, tradeCount: 4 },
    });
    expect(JSON.stringify(customerView)).not.toContain(evidence.id);
    expect(JSON.stringify(customerView)).not.toContain(strategyHash);
  });

  it("withholds Backtest metrics when the session identity or owner does not match", () => {
    const evidence = saveEvidence();
    const session = preparePaperSessionService(
      { strategyId, backtestRunId: evidence.id, symbol: "BTCUSDT", timeframe: "15m" },
      { actor: { userId: OWNER, role: "operator" }, manageExecutor: false },
    );
    const strategy = getStrategyById(strategyId)!;

    expect(readPaperBacktestBaseline({
      session: { ...session, strategyHash: "stale-session-strategy-hash" },
      strategy,
      actor: { userId: OWNER, role: "operator" },
    })).toEqual({ status: "unavailable" });
    expect(readPaperBacktestBaseline({
      session,
      strategy,
      actor: { userId: OTHER, role: "operator" },
    })).toEqual({ status: "unavailable" });
  });

  it("withholds a Backtest baseline after the stored Search-candidate hash drifts", () => {
    const candidateParamsHash = computeParamsHash({ ema_fast: 20 });
    const searchConfig: StrategySearchConfig = {
      searchVersion: "1",
      strategyTemplateId: "template_search_base",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      dataVersion: "binance-v1",
      seed: 42,
      generatorType: "random",
      maxIterations: 20,
      parameterRanges: [{ key: "ema_fast", min: 10, max: 40, step: 1 }],
      evaluationWindows: [{ id: "w1", label: "test", fromOpenTime: 1_700_000_000_000, toOpenTime: 1_700_100_000_000 }],
      passCriteria: { minTradeCount: 1, requireAllWindowsPass: true },
      costStress: { enabled: true, multipliers: [1, 1.5] },
      jitter: { enabled: true, samples: 1, relativeAmplitude: 0.1 },
    };
    const searchJob = createSearchJob(searchConfig, {
      rootDir: process.env.REXTORA_STRATEGY_SEARCH_DIR,
      ownerUserId: OWNER,
    });
    markSearchJobRunning(searchJob.id, { rootDir: process.env.REXTORA_STRATEGY_SEARCH_DIR });
    markSearchJobCompleted(searchJob.id, { rootDir: process.env.REXTORA_STRATEGY_SEARCH_DIR });
    saveRecommendableSearchTrial({
      job: searchJob,
      config: searchConfig,
      params: { ema_fast: 20 },
      paramsHash: candidateParamsHash,
      iteration: 17,
    });
    const candidateCosts = {
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0.0001,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0.0001,
    };
    const researchStrategy = createStrategy({
      name: "research-linked Paper candidate",
      ownerUserId: OWNER,
      strategyType: "safe_params",
      sourceParamsHash: candidateParamsHash,
      executionProvenance: buildStrategyExecutionProvenance({
        engineCostModel: ENGINE_COST_MODEL_SAFE,
        rankingCompatibilityGroup: GROUP_SAFE,
        researchEvaluationHash: "research-evaluation-hash-17",
        sourceResearchJobId: searchJob.id,
        sourceIteration: 17,
        candidateParamsHash,
        reconstructed: false,
        costAssumptions: buildResearchCostProvenance({
          engineCostModel: ENGINE_COST_MODEL_SAFE,
          cost: candidateCosts,
          costGuardK: 3,
        }),
      })!,
    });
    const evidence = saveEvidence({
      strategyId: researchStrategy.id,
      strategyHash: researchStrategy.strategyHash,
      reportStrategyHash: researchStrategy.strategyHash,
    });
    const session = preparePaperSessionService({
      strategyId: researchStrategy.id,
      backtestRunId: evidence.id,
      symbol: "BTCUSDT",
      timeframe: "15m",
    }, {
      actor: { userId: OWNER, role: "operator" },
      manageExecutor: false,
    });

    const changedSource = saveStrategy(researchStrategy.id, {
      sourceParamsHash: "different-candidate-params-hash",
    });
    expect(changedSource.strategyHash).toBe(researchStrategy.strategyHash);
    expect(readPaperBacktestBaseline({
      session,
      strategy: changedSource,
      actor: { userId: OWNER, role: "operator" },
    })).toEqual({ status: "unavailable" });
  });

  it("rejects a multi-market Backtest for a single-market Search candidate", () => {
    const candidateParamsHash = computeParamsHash({ ema_fast: 20 });
    const searchConfig: StrategySearchConfig = {
      searchVersion: "1",
      strategyTemplateId: "template_search_base",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      dataVersion: "binance-v1",
      seed: 42,
      generatorType: "random",
      maxIterations: 20,
      parameterRanges: [{ key: "ema_fast", min: 10, max: 40, step: 1 }],
      evaluationWindows: [{ id: "w1", label: "test", fromOpenTime: 1_700_000_000_000, toOpenTime: 1_700_100_000_000 }],
      passCriteria: { minTradeCount: 1, requireAllWindowsPass: true },
      costStress: { enabled: true, multipliers: [1, 1.5] },
      jitter: { enabled: true, samples: 1, relativeAmplitude: 0.1 },
    };
    const searchJob = createSearchJob(searchConfig, {
      rootDir: process.env.REXTORA_STRATEGY_SEARCH_DIR,
      ownerUserId: OWNER,
    });
    markSearchJobRunning(searchJob.id, { rootDir: process.env.REXTORA_STRATEGY_SEARCH_DIR });
    markSearchJobCompleted(searchJob.id, { rootDir: process.env.REXTORA_STRATEGY_SEARCH_DIR });
    saveRecommendableSearchTrial({
      job: searchJob,
      config: searchConfig,
      params: { ema_fast: 20 },
      paramsHash: candidateParamsHash,
      iteration: 17,
    });
    const candidate = createStrategy({
      name: "single-market Search candidate",
      ownerUserId: OWNER,
      strategyType: "safe_params",
      sourceParamsHash: candidateParamsHash,
      executionProvenance: buildStrategyExecutionProvenance({
        engineCostModel: ENGINE_COST_MODEL_SAFE,
        rankingCompatibilityGroup: GROUP_SAFE,
        researchEvaluationHash: "single-market-search-evaluation",
        sourceResearchJobId: searchJob.id,
        sourceIteration: 17,
        candidateParamsHash,
        reconstructed: false,
      })!,
    });
    const multiMarketEvidence = saveEvidence({
      strategyId: candidate.id,
      strategyHash: candidate.strategyHash,
      reportStrategyHash: candidate.strategyHash,
      symbols: ["BTCUSDT", "ETHUSDT"],
    });

    expect(() => preparePaperSessionService({
      strategyId: candidate.id,
      backtestRunId: multiMarketEvidence.id,
      symbol: "BTCUSDT",
      timeframe: "15m",
    }, {
      actor: { userId: OWNER, role: "operator" },
      manageExecutor: false,
    })).toThrowError(expect.objectContaining({ code: "BACKTEST_EVIDENCE_INVALID" }));

    const mismatchedConfigEvidence = saveEvidence({
      strategyId: candidate.id,
      strategyHash: candidate.strategyHash,
      reportStrategyHash: candidate.strategyHash,
      configSymbols: ["BTCUSDT", "ETHUSDT"],
    });
    expect(() => preparePaperSessionService({
      strategyId: candidate.id,
      backtestRunId: mismatchedConfigEvidence.id,
      symbol: "BTCUSDT",
      timeframe: "15m",
    }, {
      actor: { userId: OWNER, role: "operator" },
      manageExecutor: false,
    })).toThrowError(expect.objectContaining({ code: "BACKTEST_EVIDENCE_INVALID" }));
    expect(fs.existsSync(path.join(root, "paper"))).toBe(false);
  });

  it("reports an explicit unlinked state instead of inventing a Backtest baseline", () => {
    const session = preparePaperSessionService(
      { strategyId, symbol: "BTCUSDT", timeframe: "15m" },
      { actor: { userId: OWNER, role: "operator" }, manageExecutor: false },
    );
    expect(readPaperBacktestBaseline({
      session,
      strategy: getStrategyById(strategyId)!,
      actor: { userId: OWNER, role: "operator" },
    })).toEqual({ status: "not_linked" });
  });

  it("withholds a linked Backtest baseline when owner verification fails", () => {
    const foreignEvidence = saveEvidence({ ownerUserId: OTHER });
    const session = preparePaperSessionService(
      { strategyId, symbol: "BTCUSDT", timeframe: "15m" },
      { actor: { userId: OWNER, role: "operator" }, manageExecutor: false },
    );
    expect(readPaperBacktestBaseline({
      session: { ...session, backtestRunId: foreignEvidence.id },
      strategy: getStrategyById(strategyId)!,
      actor: { userId: OWNER, role: "operator" },
    })).toEqual({ status: "unavailable" });
  });

  it.each([
    ["missing", () => "bt_missing_123456"],
    ["foreign owner", () => saveEvidence({ ownerUserId: OTHER }).id],
    ["different strategy", () => saveEvidence({ strategyId: "custom_other", strategyHash: "f".repeat(64) }).id],
    ["report hash mismatch", () => saveEvidence({ reportStrategyHash: "e".repeat(64) }).id],
    ["incomplete run", () => saveEvidence({ status: "failed" }).id],
    ["research evaluation", () => saveEvidence({ sourceType: "research_evaluation" }).id],
    ["synthetic data", () => saveEvidence({ dataSource: "synthetic-test" }).id],
  ])("rejects %s evidence before writing a Paper session", (_name, makeId) => {
    const id = makeId();
    expect(() =>
      preparePaperSessionService(
        { strategyId, backtestRunId: id },
        { actor: { userId: OWNER, role: "operator" }, manageExecutor: false },
      ),
    ).toThrowError(expect.objectContaining({ code: "BACKTEST_EVIDENCE_INVALID" }));
    expect(fs.existsSync(path.join(root, "paper", "index.json"))).toBe(false);
    expect(fs.existsSync(path.join(root, "paper"))).toBe(false);
  });

  it("rejects malformed run IDs without resolving paths outside the Backtest store", () => {
    expect(() =>
      preparePaperSessionService(
        { strategyId, backtestRunId: "../../outside" },
        { actor: { userId: OWNER, role: "operator" }, manageExecutor: false },
      ),
    ).toThrowError(expect.objectContaining({ code: "BACKTEST_EVIDENCE_INVALID" }));
  });
});
