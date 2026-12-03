import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CONTEXT_FALLBACK_PARAMS } from "../src/lib/rextora/strategy/safeV44Params";
import { RETIRED_SAFE_PARAMS_HASH } from "../src/lib/rextora/strategy/retiredSafeBaseline";
import { getStrategyById } from "../src/lib/rextora/strategy/strategyStore";
import { computeParamsHash } from "../src/lib/rextora/strategy/strategyHash";
import { runAndSaveBacktest } from "../src/lib/rextora/backtest/backtestRunner";
import { getSavedBacktest } from "../src/lib/rextora/backtest/backtestStore";
import { preparePaperFromResults } from "../src/lib/rextora/paper/paperSessionService";
import {
  createSearchJob,
  getSearchJob,
  saveSearchJob,
  saveSearchTrial,
  type StrategySearchConfig,
} from "../src/lib/rextora/strategySearch";
import { saveJobExecutionProfile } from "../src/lib/rextora/strategySearch/jobExecutionProfile";
import { stampResearchEvaluation } from "../src/lib/rextora/strategySearch/researchEvaluationIdentity";
import { executeTool } from "../src/lib/rextora/agent/v2/tools";
import { createToolContext } from "../src/lib/rextora/agent/v2/tools/toolContext";
import { buildResearchResultsSummary } from "../src/lib/rextora/strategySearch/researchResultsSummary";
import type { StrategySearchTrial } from "../src/lib/rextora/strategySearch/types";

const previousEnvironment = new Map<string, string | undefined>();
let isolatedRoot: string | null = null;

function setIsolatedEnvironment(root: string): void {
  for (const key of ["REXTORA_DATA_DIR", "REXTORA_STRATEGY_SEARCH_DIR"]) {
    if (!previousEnvironment.has(key)) previousEnvironment.set(key, process.env[key]);
  }
  process.env.REXTORA_DATA_DIR = root;
  process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(root, "strategy-search");
}

afterEach(() => {
  if (isolatedRoot) fs.rmSync(isolatedRoot, { recursive: true, force: true });
  isolatedRoot = null;
  for (const [key, value] of previousEnvironment) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  previousEnvironment.clear();
});

describe("AI candidate registration to canonical Backtest integration", () => {
  it("registers an owner-bound persisted Search candidate and saves a clearly synthetic canonical run", async () => {
    isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-candidate-backtest-"));
    setIsolatedEnvironment(isolatedRoot);
    const searchRoot = path.join(isolatedRoot, "strategy-search");
    const fromOpenTime = Date.UTC(2024, 0, 1);
    const toOpenTime = Date.UTC(2024, 0, 11);
    const config: StrategySearchConfig = {
      searchVersion: "1",
      strategyTemplateId: "agent_candidate_fixture",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      dataVersion: "isolated-fixture-v1",
      seed: 17,
      generatorType: "random",
      maxIterations: 1,
      parameterRanges: [{ key: "ema_fast", min: 10, max: 12, step: 1, valueType: "integer" }],
      evaluationWindows: [{ id: "train-fixture", label: "fixture window", fromOpenTime, toOpenTime }],
      passCriteria: { minTradeCount: 1, maxMdd: -0.25, requireAllWindowsPass: true },
      costStress: { enabled: true, multipliers: [1] },
      jitter: { enabled: true, samples: 1, relativeAmplitude: 0.1 },
    };
    const job = createSearchJob(config, { rootDir: searchRoot, ownerUserId: "isolated-agent-owner" });
    const baseCostConfig = {
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0,
    };
    const scoreWeights = {
      returnWeight: 1,
      mddWeight: 0.5,
      profitFactorWeight: 0.25,
      winRateWeight: 0.25,
      tradeAdequacyWeight: 0.25,
      negativeMonthWeight: 0.1,
      consistencyWeight: 0.1,
    };
    const jitterConfig = {
      enabled: true,
      sampleCount: 1,
      mutationScale: 0.1,
      seed: 1,
      minimumPassRate: 1,
      maximumScoreDropRatio: 0.5,
      parameterRanges: [{ key: "ema_fast", min: 10, max: 12, step: 1, valueType: "integer" as const }],
    };
    const costScenario = {
      id: "fixture-cost-stress",
      label: "Fixture cost stress",
      requiredForPass: true,
      feeMultiplier: 1,
      slippageMultiplier: 1,
      fundingMultiplier: 1,
      spreadMultiplier: 1,
      costGuardKMultiplier: 1,
    };
    saveJobExecutionProfile(job.id, {
      version: 1,
      balance: 10_000,
      baseCostConfig,
      passPolicy: { thresholds: { minTradeCount: 1, maxMdd: -0.25 } },
      scoreWeights,
      costStressScenarios: [costScenario],
      jitterConfig,
      dataRef: { availableFrom: fromOpenTime, availableTo: toOpenTime, source: "preloaded" },
    }, { rootDir: searchRoot });

    const params = { ...CONTEXT_FALLBACK_PARAMS, ema_fast: 11 };
    const paramsHash = computeParamsHash(params);
    expect(paramsHash).not.toBe(RETIRED_SAFE_PARAMS_HASH);
    const researchEvaluation = stampResearchEvaluation({
      params,
      paramsHash,
      cost: baseCostConfig,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      windows: [{ id: "train-fixture", fromOpenTime, toOpenTime, requiredForPass: true }],
      dataVersion: config.dataVersion,
      evaluationBalance: 10_000,
      passPolicy: { thresholds: { minTradeCount: 1, maxMdd: -0.25 } },
      scoreWeights,
      costStressScenarios: [costScenario],
      jitterConfig,
      engineCostModel: "safe_execution_price_v1",
    });
    const trial: StrategySearchTrial = {
      jobId: job.id,
      iteration: 0,
      candidateId: "fixture-candidate-0",
      params,
      paramsHash,
      generatorType: "random",
      parentCandidateIds: [],
      score: 1,
      passed: true,
      failureReasons: [],
      windowResults: [{
        windowId: "train-fixture",
        symbol: "BTCUSDT",
        totalReturn: 0.12,
        mdd: -0.04,
        trades: 15,
        winRate: 0.6,
        profitFactor: 1.5,
        totalCost: 10,
      }],
      costStressResults: [{
        scenarioId: costScenario.id,
        requiredForPass: costScenario.requiredForPass,
        feeMultiplier: costScenario.feeMultiplier,
        slippageMultiplier: costScenario.slippageMultiplier,
        fundingMultiplier: costScenario.fundingMultiplier,
        spreadMultiplier: costScenario.spreadMultiplier,
        costGuardKMultiplier: costScenario.costGuardKMultiplier,
        passed: true,
      }],
      jitterResults: [{ sampleIndex: 0, paramsHash: `jitter-${paramsHash}`, passed: true, score: 1 }],
      durationMs: 1,
      createdAt: new Date().toISOString(),
      researchEvaluationIdentity: researchEvaluation.researchEvaluationIdentity,
      researchEvaluationHash: researchEvaluation.researchEvaluationHash,
      engineCostModel: "safe_execution_price_v1",
      rankingCompatibilityGroup: "safe_execution_price_v1",
      rankingEligible: true,
      promotionEligible: true,
    };
    saveSearchTrial(trial, { rootDir: searchRoot });
    const latestJob = getSearchJob(job.id, { rootDir: searchRoot });
    if (!latestJob) throw new Error("isolated Search job disappeared");
    saveSearchJob({
      ...latestJob,
      status: "completed",
      startedAt: latestJob.createdAt,
      finishedAt: new Date().toISOString(),
      checkpoint: { ...latestJob.checkpoint, completedIterations: 1, nextIteration: 1 },
    }, { rootDir: searchRoot });

    const summary = buildResearchResultsSummary(job.id, { rootDir: searchRoot });
    expect(summary.top10[0]).toMatchObject({
      iteration: 0,
      paramsHash,
      finalRecommendable: true,
    });

    const promotion = await executeTool({
      toolId: "results.promote",
      input: {
        jobId: job.id,
        mode: "single",
        candidateRank: 1,
        expectedIteration: 0,
        expectedParamsHash: paramsHash,
        requireQualified: true,
        idempotencyKey: `candidate-backtest:${job.id}:0:${paramsHash}`,
      },
      context: createToolContext({
        sessionId: "isolated-candidate-backtest",
        userId: "isolated-agent-owner",
        userRole: "operator",
        approved: true,
        approvalId: "isolated-candidate-registration-approval",
      }),
    });
    expect(promotion.ok, JSON.stringify(promotion)).toBe(true);
    const registered = promotion.data as { strategyId: string; paramsHash: string; strategyHash: string };
    expect(registered.paramsHash).toBe(paramsHash);
    const strategy = getStrategyById(registered.strategyId);
    expect(strategy).toMatchObject({
      id: registered.strategyId,
      ownerUserId: "isolated-agent-owner",
      sourceParamsHash: paramsHash,
    });

    const backtest = await runAndSaveBacktest({
      strategyId: registered.strategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime,
      toOpenTime,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0,
      costStressMultipliers: [1],
      costGuardK: 0.1,
      dataMode: "synthetic-test",
    }, { ownerUserId: "isolated-agent-owner" });
    expect(backtest.saved?.status).toBe("completed");
    expect(backtest.saved?.sourceType).toBe("user_backtest_run");
    expect(backtest.saved?.strategyHash).toBe(registered.strategyHash);
    expect(backtest.report.dataSource).toBe("synthetic-test");
    const reloaded = getSavedBacktest(backtest.saved!.id);
    expect(reloaded).toMatchObject({
      id: backtest.saved!.id,
      ownerUserId: "isolated-agent-owner",
      sourceType: "user_backtest_run",
      status: "completed",
      report: {
        strategyId: registered.strategyId,
        strategyHash: registered.strategyHash,
        dataSource: "synthetic-test",
      },
    });
    expect(() => preparePaperFromResults({
      strategyId: registered.strategyId,
      expectedStrategyHash: registered.strategyHash,
      backtestRunId: backtest.saved!.id,
      symbol: "BTCUSDT",
      timeframe: "15m",
      sourceResearchJobId: job.id,
      sourceTrialIteration: 0,
      requireEmptySlot: true,
    }, {
      actor: { userId: "isolated-agent-owner", role: "operator" },
    })).toThrow(expect.objectContaining({ code: "BACKTEST_EVIDENCE_INVALID" }));
    expect(fs.existsSync(path.join(isolatedRoot, "live"))).toBe(false);
    expect(fs.existsSync(path.join(isolatedRoot, "orders"))).toBe(false);
  });
});
