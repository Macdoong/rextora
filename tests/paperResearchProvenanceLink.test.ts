import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { preparePaperSessionService } from "../src/lib/rextora/paper/paperSessionService";
import { getCurrentPaperSession } from "../src/lib/rextora/paper/paperSessionStore";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { computeParamsHash } from "../src/lib/rextora/strategy/strategyHash";
import {
  ENGINE_COST_MODEL_SAFE,
  GROUP_SAFE,
} from "../src/lib/rextora/strategySearch/researchEvaluationIdentity";
import { stampResearchEvaluation } from "../src/lib/rextora/strategySearch/researchEvaluationIdentity";
import { buildStrategyExecutionProvenance } from "../src/lib/rextora/strategy/strategyExecutionProvenance";
import {
  createSearchJob,
  markSearchJobCompleted,
  markSearchJobRunning,
  saveSearchTrial,
} from "../src/lib/rextora/strategySearch/jobStore";
import { buildResearchResultsSummary } from "../src/lib/rextora/strategySearch/researchResultsSummary";
import { createStrategySearchCandidateId } from "../src/lib/rextora/strategySearch/searchId";
import { saveJobExecutionProfile } from "../src/lib/rextora/strategySearch/jobExecutionProfile";
import type { StrategySearchConfig } from "../src/lib/rextora/strategySearch/types";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const exactCandidateParamsHash = computeParamsHash({ ema_fast: 20 });

function createResearchSource(
  rootDir: string,
  ownerUserId: string,
  paramsHash: string,
  passed = true,
  completed = true,
  symbols = ["BTCUSDT"],
  includeCompleteEvidence = true,
) {
  const params = { ema_fast: 20 };
  const cost = {
    feeRate: 0.0004,
    slippageRate: 0.0002,
    fundingRate: 0,
    applyFunding: false,
    applySpread: false,
    spreadRate: 0,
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
  const passPolicy = { thresholds: { minTradeCount: 10, maxMdd: -0.25 } };
  const scoreWeights = {
    returnWeight: 1,
    mddWeight: 0.5,
    profitFactorWeight: 0.25,
    winRateWeight: 0.25,
    tradeAdequacyWeight: 0.25,
    negativeMonthWeight: 0.1,
    consistencyWeight: 0.1,
  };
  const config: StrategySearchConfig = {
    searchVersion: "1",
    strategyTemplateId: "template_search_base",
    symbols,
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
  const sourceJob = createSearchJob(config, { rootDir, ownerUserId });
  saveJobExecutionProfile(sourceJob.id, {
    version: 1,
    balance: 10_000,
    baseCostConfig: cost,
    passPolicy,
    scoreWeights,
    costStressScenarios,
    jitterConfig,
    dataRef: { availableFrom: 1_700_000_000_000, availableTo: 1_700_100_000_000, source: "binance_historical" },
  }, { rootDir });
  if (completed) {
    markSearchJobRunning(sourceJob.id, { rootDir });
    markSearchJobCompleted(sourceJob.id, { rootDir });
  }
  const researchEvaluation = stampResearchEvaluation({
    params,
    paramsHash,
    cost,
    symbols,
    timeframe: config.timeframe,
    windows: config.evaluationWindows,
    dataVersion: config.dataVersion,
    evaluationBalance: 10_000,
    passPolicy,
    scoreWeights,
    costStressScenarios,
    jitterConfig,
    engineCostModel: ENGINE_COST_MODEL_SAFE,
  });
  saveSearchTrial({
    jobId: sourceJob.id,
    iteration: 17,
    candidateId: createStrategySearchCandidateId(sourceJob.id, 17),
    params,
    paramsHash,
    generatorType: "random",
    parentCandidateIds: [],
    score: 1,
    passed,
    failureReasons: passed ? [] : [{ code: "MAX_MDD", message: "failed gate" }],
    windowResults: symbols.length === 1
      ? [{
          windowId: "w1",
          symbol: symbols[0],
          totalReturn: 0.1,
          mdd: -0.1,
          trades: 20,
          winRate: 0.6,
          profitFactor: 1.5,
          totalCost: 10,
        }]
      : symbols.map((symbol) => ({
          windowId: "w1",
          symbol,
          totalReturn: 0.1,
          mdd: -0.1,
          trades: 20,
          winRate: 0.6,
          profitFactor: 1.5,
          totalCost: 10,
        })),
    costStressResults: includeCompleteEvidence
      ? [{
          scenarioId: "stress-1",
          requiredForPass: true,
          feeMultiplier: 1.5,
          slippageMultiplier: 1.5,
          fundingMultiplier: 1,
          spreadMultiplier: 1,
          costGuardKMultiplier: 1,
          passed: true,
        }]
      : [],
    jitterResults: [{ sampleIndex: 0, paramsHash: `jitter-${paramsHash}`, passed: true, score: 1 }],
    researchEvaluationIdentity: researchEvaluation.researchEvaluationIdentity,
    researchEvaluationHash: researchEvaluation.researchEvaluationHash,
    engineCostModel: ENGINE_COST_MODEL_SAFE,
    rankingCompatibilityGroup: GROUP_SAFE,
    rankingEligible: true,
    promotionEligible: true,
    durationMs: 1,
    createdAt: new Date().toISOString(),
  }, { rootDir });
  return sourceJob;
}

describe("Paper research provenance linkage", () => {
  const ownerUserId = "paper-provenance-owner";
  let cleanupStrategies: (() => void) | undefined;
  let root = "";
  let searchRoot = "";
  let previousPaperRoot: string | undefined;
  let previousSearchRoot: string | undefined;
  let strategyId = "";
  let strategyHash = "";
  let sourceJobId = "";

  beforeEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = installIsolatedStrategyStore().cleanup;
    ensureStrategyStore();
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-provenance-"));
    searchRoot = path.join(root, "search");
    previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    previousSearchRoot = process.env.REXTORA_STRATEGY_SEARCH_DIR;
    process.env.REXTORA_PAPER_SESSIONS_DIR = root;
    process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
    const sourceJob = createResearchSource(
      searchRoot,
      ownerUserId,
      exactCandidateParamsHash,
    );
    sourceJobId = sourceJob.id;
    const strategy = createStrategy({
      name: "provenance-linked candidate",
      ownerUserId,
      strategyType: "safe_params",
      executionProvenance: buildStrategyExecutionProvenance({
        engineCostModel: ENGINE_COST_MODEL_SAFE,
        rankingCompatibilityGroup: GROUP_SAFE,
        researchEvaluationHash: "research-evaluation-hash",
        sourceResearchJobId: sourceJobId,
        sourceIteration: 17,
        candidateParamsHash: exactCandidateParamsHash,
        reconstructed: false,
      })!,
    });
    strategyId = strategy.id;
    strategyHash = strategy.strategyHash!;
  });

  afterEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = undefined;
    fs.rmSync(root, { recursive: true, force: true });
    if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
    else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
    if (previousSearchRoot === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_DIR;
    else process.env.REXTORA_STRATEGY_SEARCH_DIR = previousSearchRoot;
  });

  it("rejects a caller-supplied Search job that differs from strategy provenance", () => {
    expect(() => preparePaperSessionService({
      strategyId,
      sourceResearchJobId: "search_forged_99",
    }, {
      actor: { userId: ownerUserId, role: "operator" },
      manageExecutor: false,
      rootDir: root,
    })).toThrow(expect.objectContaining({ code: "RESEARCH_PROVENANCE_MISMATCH" }));
    expect(getCurrentPaperSession({ rootDir: root })).toBeNull();
  });

  it("rejects a caller-supplied trial that differs from strategy provenance", () => {
    expect(() => preparePaperSessionService({
      strategyId,
      sourceResearchJobId: sourceJobId,
      sourceTrialIteration: 99,
    }, {
      actor: { userId: ownerUserId, role: "operator" },
      manageExecutor: false,
      rootDir: root,
    })).toThrow(expect.objectContaining({ code: "RESEARCH_PROVENANCE_MISMATCH" }));
    expect(getCurrentPaperSession({ rootDir: root })).toBeNull();
  });

  it("rejects a candidate hash that disagrees with the promoted strategy source hash", () => {
    const mismatched = createStrategy({
      name: "mismatched provenance candidate",
      ownerUserId,
      strategyType: "safe_params",
      sourceParamsHash: "different-candidate-params-hash",
      executionProvenance: buildStrategyExecutionProvenance({
        engineCostModel: ENGINE_COST_MODEL_SAFE,
        rankingCompatibilityGroup: GROUP_SAFE,
        researchEvaluationHash: "research-evaluation-hash",
        sourceResearchJobId: sourceJobId,
        sourceIteration: 17,
        candidateParamsHash: exactCandidateParamsHash,
        reconstructed: false,
      })!,
    });

    expect(() => preparePaperSessionService({ strategyId: mismatched.id }, {
      actor: { userId: ownerUserId, role: "operator" },
      manageExecutor: false,
    })).toThrow(expect.objectContaining({ code: "RESEARCH_PROVENANCE_MISMATCH" }));
    expect(getCurrentPaperSession({ rootDir: root })).toBeNull();
  });

  it("rejects research provenance whose persisted Search job does not exist", () => {
    const missingJobStrategy = createStrategy({
      name: "candidate with missing source job",
      ownerUserId,
      strategyType: "safe_params",
      sourceParamsHash: exactCandidateParamsHash,
      executionProvenance: buildStrategyExecutionProvenance({
        engineCostModel: ENGINE_COST_MODEL_SAFE,
        rankingCompatibilityGroup: GROUP_SAFE,
        researchEvaluationHash: "research-evaluation-hash",
        sourceResearchJobId: "search_missing_source_01",
        sourceIteration: 17,
        candidateParamsHash: exactCandidateParamsHash,
        reconstructed: false,
      })!,
    });

    expect(() => preparePaperSessionService({ strategyId: missingJobStrategy.id }, {
      actor: { userId: ownerUserId, role: "operator" },
      manageExecutor: false,
      rootDir: root,
    })).toThrow(expect.objectContaining({ code: "RESEARCH_SOURCE_NOT_VERIFIED" }));
    expect(getCurrentPaperSession({ rootDir: root })).toBeNull();
  });

  it("rejects a source Search job owned by another user", () => {
    const foreignJob = createResearchSource(
      searchRoot,
      "another-paper-owner",
      exactCandidateParamsHash,
    );
    const foreignCandidate = createStrategy({
      name: "candidate linked to another owner's Search job",
      ownerUserId,
      strategyType: "safe_params",
      sourceParamsHash: exactCandidateParamsHash,
      executionProvenance: buildStrategyExecutionProvenance({
        engineCostModel: ENGINE_COST_MODEL_SAFE,
        rankingCompatibilityGroup: GROUP_SAFE,
        researchEvaluationHash: "research-evaluation-hash",
        sourceResearchJobId: foreignJob.id,
        sourceIteration: 17,
        candidateParamsHash: exactCandidateParamsHash,
        reconstructed: false,
      })!,
    });

    expect(() => preparePaperSessionService({ strategyId: foreignCandidate.id }, {
      actor: { userId: ownerUserId, role: "operator" },
      manageExecutor: false,
      rootDir: root,
    })).toThrow(expect.objectContaining({ code: "RESEARCH_SOURCE_NOT_VERIFIED" }));
    expect(getCurrentPaperSession({ rootDir: root })).toBeNull();
  });

  it("rejects Paper preparation for a multi-market Search candidate", () => {
    const multiMarketJob = createResearchSource(
      searchRoot,
      ownerUserId,
      exactCandidateParamsHash,
      true,
      true,
      ["BTCUSDT", "ETHUSDT"],
    );
    const multiMarketCandidate = createStrategy({
      name: "candidate linked to a multi-market Search",
      ownerUserId,
      strategyType: "safe_params",
      sourceParamsHash: exactCandidateParamsHash,
      executionProvenance: buildStrategyExecutionProvenance({
        engineCostModel: ENGINE_COST_MODEL_SAFE,
        rankingCompatibilityGroup: GROUP_SAFE,
        researchEvaluationHash: "research-evaluation-hash",
        sourceResearchJobId: multiMarketJob.id,
        sourceIteration: 17,
        candidateParamsHash: exactCandidateParamsHash,
        reconstructed: false,
      })!,
    });

    expect(() => preparePaperSessionService({
      strategyId: multiMarketCandidate.id,
      symbol: "BTCUSDT",
      timeframe: "15m",
    }, {
      actor: { userId: ownerUserId, role: "operator" },
      manageExecutor: false,
      rootDir: root,
    })).toThrow(expect.objectContaining({ code: "RESEARCH_SOURCE_NOT_VERIFIED" }));
    expect(getCurrentPaperSession({ rootDir: root })).toBeNull();
  });

  it("uses the verified Search market when preparing a linked Paper session", () => {
    const session = preparePaperSessionService({ strategyId }, {
      actor: { userId: ownerUserId, role: "operator" },
      manageExecutor: false,
      rootDir: root,
    });

    expect(session).toMatchObject({
      symbol: "BTCUSDT",
      timeframe: "15m",
      exchangeCalled: false,
    });
  });

  it("rejects a passed trial that is not recommendable under the authoritative Results gates", () => {
    const incompleteJob = createResearchSource(
      searchRoot,
      ownerUserId,
      exactCandidateParamsHash,
      true,
      true,
      ["BTCUSDT"],
      false,
    );
    const incompleteStrategy = createStrategy({
      name: "passed base trial missing required cost-stress evidence",
      ownerUserId,
      strategyType: "safe_params",
      sourceParamsHash: exactCandidateParamsHash,
      executionProvenance: buildStrategyExecutionProvenance({
        engineCostModel: ENGINE_COST_MODEL_SAFE,
        rankingCompatibilityGroup: GROUP_SAFE,
        researchEvaluationHash: "research-evaluation-hash",
        sourceResearchJobId: incompleteJob.id,
        sourceIteration: 17,
        candidateParamsHash: exactCandidateParamsHash,
        reconstructed: false,
      })!,
    });
    const summary = buildResearchResultsSummary(incompleteJob.id);
    const candidate = summary.top10.find((item) =>
      item.iteration === 17 && item.paramsHash === exactCandidateParamsHash,
    );
    expect(candidate).toBeTruthy();
    expect(candidate?.finalRecommendable).toBe(false);

    expect(() => preparePaperSessionService({ strategyId: incompleteStrategy.id }, {
      actor: { userId: ownerUserId, role: "operator" },
      manageExecutor: false,
      rootDir: root,
    })).toThrow(expect.objectContaining({ code: "RESEARCH_SOURCE_NOT_VERIFIED" }));
    expect(getCurrentPaperSession({ rootDir: root })).toBeNull();
  });

  it.each([
    { symbol: "ETHUSDT", timeframe: "15m" },
    { symbol: "BTCUSDT", timeframe: "1h" },
  ])("rejects a requested Paper market that differs from Search provenance", (market) => {
    expect(() => preparePaperSessionService({ strategyId, ...market }, {
      actor: { userId: ownerUserId, role: "operator" },
      manageExecutor: false,
      rootDir: root,
    })).toThrow(expect.objectContaining({ code: "RESEARCH_SOURCE_NOT_VERIFIED" }));
    expect(getCurrentPaperSession({ rootDir: root })).toBeNull();
  });

  it("requires an authenticated owner for a research-linked Paper preparation", () => {
    expect(() => preparePaperSessionService({ strategyId }, {
      manageExecutor: false,
      rootDir: root,
    })).toThrow(expect.objectContaining({ code: "RESEARCH_SOURCE_NOT_VERIFIED" }));
    expect(getCurrentPaperSession({ rootDir: root })).toBeNull();
  });

  it("rejects a persisted trial that did not pass the Search gate", () => {
    const failedHash = exactCandidateParamsHash;
    const failedJob = createResearchSource(searchRoot, ownerUserId, failedHash, false);
    const failedCandidate = createStrategy({
      name: "failed Search candidate",
      ownerUserId,
      strategyType: "safe_params",
      sourceParamsHash: failedHash,
      executionProvenance: buildStrategyExecutionProvenance({
        engineCostModel: ENGINE_COST_MODEL_SAFE,
        rankingCompatibilityGroup: GROUP_SAFE,
        researchEvaluationHash: "research-evaluation-hash",
        sourceResearchJobId: failedJob.id,
        sourceIteration: 17,
        candidateParamsHash: failedHash,
        reconstructed: false,
      })!,
    });

    expect(() => preparePaperSessionService({ strategyId: failedCandidate.id }, {
      actor: { userId: ownerUserId, role: "operator" },
      manageExecutor: false,
      rootDir: root,
    })).toThrow(expect.objectContaining({ code: "RESEARCH_SOURCE_NOT_VERIFIED" }));
    expect(getCurrentPaperSession({ rootDir: root })).toBeNull();
  });

  it("rejects Paper preparation when a stored candidate hash does not match its actual parameters", () => {
    const claimedHash = computeParamsHash({ ema_fast: 10 });
    const inconsistentJob = createResearchSource(searchRoot, ownerUserId, claimedHash);
    const inconsistentCandidate = createStrategy({
      name: "candidate with inconsistent persisted parameter identity",
      ownerUserId,
      strategyType: "safe_params",
      sourceParamsHash: claimedHash,
      executionProvenance: buildStrategyExecutionProvenance({
        engineCostModel: ENGINE_COST_MODEL_SAFE,
        rankingCompatibilityGroup: GROUP_SAFE,
        researchEvaluationHash: "research-evaluation-hash",
        sourceResearchJobId: inconsistentJob.id,
        sourceIteration: 17,
        candidateParamsHash: claimedHash,
        reconstructed: false,
      })!,
    });

    expect(() => preparePaperSessionService({ strategyId: inconsistentCandidate.id }, {
      actor: { userId: ownerUserId, role: "operator" },
      manageExecutor: false,
      rootDir: root,
    })).toThrow(expect.objectContaining({ code: "RESEARCH_SOURCE_NOT_VERIFIED" }));
    expect(getCurrentPaperSession({ rootDir: root })).toBeNull();
  });

  it("rejects a candidate from a Search job that has not completed", () => {
    const pendingHash = exactCandidateParamsHash;
    const pendingJob = createResearchSource(searchRoot, ownerUserId, pendingHash, true, false);
    const pendingCandidate = createStrategy({
      name: "candidate from an unfinished Search job",
      ownerUserId,
      strategyType: "safe_params",
      sourceParamsHash: pendingHash,
      executionProvenance: buildStrategyExecutionProvenance({
        engineCostModel: ENGINE_COST_MODEL_SAFE,
        rankingCompatibilityGroup: GROUP_SAFE,
        researchEvaluationHash: "research-evaluation-hash",
        sourceResearchJobId: pendingJob.id,
        sourceIteration: 17,
        candidateParamsHash: pendingHash,
        reconstructed: false,
      })!,
    });

    expect(() => preparePaperSessionService({ strategyId: pendingCandidate.id }, {
      actor: { userId: ownerUserId, role: "operator" },
      manageExecutor: false,
      rootDir: root,
    })).toThrow(expect.objectContaining({ code: "RESEARCH_SOURCE_NOT_VERIFIED" }));
    expect(getCurrentPaperSession({ rootDir: root })).toBeNull();
  });

  it("derives Search identity from the strategy when the caller omits it", () => {
    const session = preparePaperSessionService({ strategyId }, {
      actor: { userId: ownerUserId, role: "operator" },
      manageExecutor: false,
    });

    expect(session).toMatchObject({
      ownerUserId,
      sourceResearchJobId: sourceJobId,
      sourceTrialIteration: 17,
      symbol: "BTCUSDT",
      timeframe: "15m",
      exchangeCalled: false,
      status: "ready",
    });
  });

  it("accepts an exact caller link without changing the persisted source", () => {
    const session = preparePaperSessionService({
      strategyId,
      sourceResearchJobId: sourceJobId,
      sourceTrialIteration: 17,
    }, {
      actor: { userId: ownerUserId, role: "operator" },
      manageExecutor: false,
    });

    expect(session).toMatchObject({
      sourceResearchJobId: sourceJobId,
      sourceTrialIteration: 17,
    });
  });

  it("rejects a stale approved strategy hash before creating a Paper session", () => {
    expect(() => preparePaperSessionService({
      strategyId,
      expectedStrategyHash: "stale-strategy-hash",
    }, {
      actor: { userId: ownerUserId, role: "operator" },
      manageExecutor: false,
      rootDir: root,
    })).toThrow(expect.objectContaining({ code: "STRATEGY_CHANGED_AFTER_APPROVAL" }));
    expect(getCurrentPaperSession({ rootDir: root })).toBeNull();
  });

  it("accepts the exact approved strategy hash and persists that identity", () => {
    const session = preparePaperSessionService({
      strategyId,
      expectedStrategyHash: strategyHash,
      requireApproval: true,
    }, {
      actor: { userId: ownerUserId, role: "operator" },
      manageExecutor: false,
      rootDir: root,
    });

    expect(session.strategyHash).toBe(strategyHash);
    expect(session.status).toBe("pending_approval");
    expect(session.exchangeCalled).toBe(false);
  });
});
