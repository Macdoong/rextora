import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { executeTool } from "../src/lib/rextora/agent/v2/tools/toolExecutor";
import { recoverResultsPromote } from "../src/lib/rextora/agent/v2/tools/execHandlers";
import {
  createSearchJob,
  saveSearchJob,
  saveSearchTrial,
  type StrategySearchConfig,
} from "../src/lib/rextora/strategySearch";
import { saveJobExecutionProfile } from "../src/lib/rextora/strategySearch/jobExecutionProfile";
import { stampResearchEvaluation } from "../src/lib/rextora/strategySearch/researchEvaluationIdentity";
import { getStrategyById, listStrategies } from "../src/lib/rextora/strategy/strategyStore";
import { CONTEXT_FALLBACK_PARAMS } from "../src/lib/rextora/strategy/safeV44Params";
import { computeParamsHash } from "../src/lib/rextora/strategy/strategyHash";
import { createEmptySearchPlan, saveSearchPlan } from "../src/lib/rextora/strategySearch/searchPlan";

const childMode = process.env.REXTORA_AGENT_PROMOTE_RECOVERY_CHILD === "1";
const OWNER_ID = "promote-recovery-owner";
const SESSION_ID = "agent_promote_recovery_session";
const IDEMPOTENCY_KEY = "promote-candidate-after-index-commit";

function input(jobId: string, paramsHash = process.env.REXTORA_AGENT_PROMOTE_RECOVERY_PARAMS_HASH ?? "") {
  return {
    jobId,
    mode: "single",
    iteration: 0,
    expectedIteration: 0,
    expectedParamsHash: paramsHash,
    requireQualified: true,
    idempotencyKey: IDEMPOTENCY_KEY,
  };
}

function context() {
  return {
    sessionId: SESSION_ID,
    userId: OWNER_ID,
    userRole: "operator" as const,
    approved: true,
    approvalId: "approval-promote-recovery",
  };
}

if (childMode) {
  test("child exits after plan promotion receipt commit before Agent tool receipt", async () => {
    const searchRoot = process.env.REXTORA_STRATEGY_SEARCH_DIR;
    const jobId = process.env.REXTORA_AGENT_PROMOTE_RECOVERY_JOB_ID;
    if (!searchRoot || !jobId) throw new Error("Promotion recovery child fixture is incomplete.");
    const planPath = path.resolve(searchRoot, "jobs", `${jobId}.plan.json`);
    const originalRename = fs.renameSync.bind(fs);
    vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      const result = originalRename(oldPath, newPath);
      if (path.resolve(String(newPath)) === planPath) {
        const persisted = JSON.parse(fs.readFileSync(planPath, "utf8")) as {
          promotions?: Array<{ iteration: number; status: string }>;
        };
        if (persisted.promotions?.some((record) => record.iteration === 0 && record.status === "promoted")) {
          process.reallyExit(87);
        }
      }
      return result;
    });
    const result = await executeTool({ toolId: "results.promote", input: input(jobId), context: context() });
    throw new Error(`Expected process loss after persisted promotion receipt; tool result: ${JSON.stringify(result)}`);
  });
} else {
  test("same approved single candidate can recover after strategy index commit before tool receipt", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-promote-recovery-"));
    const strategiesRoot = path.join(root, "strategies");
    const searchRoot = path.join(root, "strategy-search");
    const envKeys = [
      "REXTORA_DATA_DIR",
      "REXTORA_STRATEGIES_DIR",
      "REXTORA_STRATEGY_SEARCH_DIR",
      "REXTORA_AGENT_TOOL_AUDIT_DIR",
      "REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR",
    ];
    const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));

    try {
      process.env.REXTORA_DATA_DIR = root;
      process.env.REXTORA_STRATEGIES_DIR = strategiesRoot;
      process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
      process.env.REXTORA_AGENT_TOOL_AUDIT_DIR = path.join(root, "tool-audit");
      process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR = path.join(root, "tool-idempotency");
      const fromOpenTime = Date.UTC(2024, 0, 1);
      const toOpenTime = Date.UTC(2024, 0, 4);
      const config: StrategySearchConfig = {
        searchVersion: "1",
        strategyTemplateId: "agent_promote_recovery_fixture",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        dataVersion: "isolated-v1",
        seed: 7,
        generatorType: "random",
        maxIterations: 1,
        parameterRanges: [{ key: "ema_fast", min: 10, max: 12, step: 1, valueType: "integer" }],
        evaluationWindows: [{ id: "fixture", label: "fixture", fromOpenTime, toOpenTime }],
        passCriteria: { minTradeCount: 1, maxMdd: -0.25, requireAllWindowsPass: true },
        costStress: { enabled: false, multipliers: [1] },
        jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
      };
      const job = createSearchJob(config, { rootDir: searchRoot, ownerUserId: OWNER_ID });
      const params = { ...CONTEXT_FALLBACK_PARAMS, ema_fast: 11 };
      const paramsHash = computeParamsHash(params);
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
      const passPolicy = { thresholds: { minTradeCount: 1, maxMdd: -0.25 } };
      const jitterConfig = {
        enabled: false,
        sampleCount: 1,
        mutationScale: 0.1,
        seed: 1,
        minimumPassRate: 1,
        maximumScoreDropRatio: 0.5,
        parameterRanges: [{ key: "ema_fast", min: 10, max: 12, step: 1, valueType: "integer" as const }],
      };
      const evaluationWindows = [{ id: "fixture", label: "fixture", fromOpenTime, toOpenTime, requiredForPass: true }];
      const researchEvaluation = stampResearchEvaluation({
        params,
        paramsHash,
        cost: baseCostConfig,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        windows: evaluationWindows,
        dataVersion: config.dataVersion,
        evaluationBalance: 10_000,
        passPolicy,
        scoreWeights,
        costStressScenarios: [],
        jitterConfig,
        engineCostModel: "safe_execution_price_v1",
      });
      saveJobExecutionProfile(job.id, {
        version: 1,
        balance: 10_000,
        baseCostConfig,
        passPolicy,
        scoreWeights,
        costStressScenarios: [],
        jitterConfig,
        dataRef: { availableFrom: fromOpenTime, availableTo: toOpenTime, source: "preloaded" },
      }, { rootDir: searchRoot });
      saveSearchTrial({
        jobId: job.id,
        iteration: 0,
        candidateId: "candidate-recovery-0",
        params,
        paramsHash,
        generatorType: "random",
        parentCandidateIds: [],
        score: 1,
        passed: true,
        failureReasons: [],
        windowResults: [{
          windowId: "fixture",
          symbol: "BTCUSDT",
          totalReturn: 0.05,
          mdd: -0.03,
          trades: 3,
          winRate: 0.67,
          profitFactor: 1.2,
        }],
        costStressResults: [],
        jitterResults: [],
        durationMs: 1,
        createdAt: new Date().toISOString(),
        researchEvaluationIdentity: researchEvaluation.researchEvaluationIdentity,
        researchEvaluationHash: researchEvaluation.researchEvaluationHash,
        engineCostModel: "safe_execution_price_v1",
        rankingCompatibilityGroup: "safe_execution_price_v1",
        rankingEligible: true,
        promotionEligible: true,
      }, { rootDir: searchRoot });
      saveSearchJob({
        ...job,
        status: "completed",
        startedAt: job.createdAt,
        finishedAt: new Date().toISOString(),
        checkpoint: { ...job.checkpoint, completedIterations: 1, nextIteration: 1 },
      }, { rootDir: searchRoot });
      saveSearchPlan(job.id, createEmptySearchPlan({
        searchName: "Agent promotion recovery fixture",
        depthProfile: "fast",
        qualificationProfile: "balanced",
        qualifiedTarget: 1,
        candidateBudget: 1,
        stageBatchSize: 1,
        maxRuntimeMs: 60_000,
        spaces: [{ id: "ema_trend", labelKo: "EMA 추세" }],
      }), { rootDir: searchRoot });

      const child = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/agentResultsPromoteProcessRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child exits after plan promotion receipt commit before Agent tool receipt",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_DATA_DIR: root,
          REXTORA_STRATEGIES_DIR: strategiesRoot,
          REXTORA_STRATEGY_SEARCH_DIR: searchRoot,
          REXTORA_AGENT_PROMOTE_RECOVERY_CHILD: "1",
          REXTORA_AGENT_PROMOTE_RECOVERY_JOB_ID: job.id,
          REXTORA_AGENT_PROMOTE_RECOVERY_PARAMS_HASH: paramsHash,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);
      const persistedPlan = JSON.parse(fs.readFileSync(path.join(searchRoot, "jobs", `${job.id}.plan.json`), "utf8")) as {
        promotions?: Array<{ iteration: number; status: string; strategyId?: string }>;
      };
      expect(persistedPlan.promotions).toContainEqual(expect.objectContaining({
        iteration: 0,
        status: "promoted",
      }));
      const persisted = listStrategies().filter((strategy) => strategy.sourceParamsHash === paramsHash);
      expect(persisted).toHaveLength(1);
      const strategyId = persisted[0]!.id;
      await expect(recoverResultsPromote({ ...input(job.id, paramsHash), mode: "top" }, context()))
        .resolves.toBeNull();
      await expect(recoverResultsPromote(input(job.id, "different-params-hash"), context()))
        .resolves.toBeNull();
      await expect(recoverResultsPromote(input(job.id, paramsHash), {
        ...context(), userId: "different-owner",
      })).resolves.toBeNull();
      await expect(recoverResultsPromote(input(job.id, paramsHash), {
        ...context(), approved: false,
      })).resolves.toBeNull();

      const retried = await executeTool({ toolId: "results.promote", input: input(job.id, paramsHash), context: context() });
      expect(retried).toMatchObject({
        ok: true,
        data: { jobId: job.id, iteration: 0, strategyId, paramsHash },
      });
      expect(listStrategies().filter((strategy) => strategy.sourceParamsHash === paramsHash)).toHaveLength(1);
      expect(getStrategyById(strategyId)).toMatchObject({ id: strategyId, ownerUserId: OWNER_ID, sourceParamsHash: paramsHash });
    } finally {
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 45_000);
}
