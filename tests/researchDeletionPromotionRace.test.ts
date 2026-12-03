import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CONTEXT_FALLBACK_PARAMS } from "../src/lib/rextora/strategy/safeV44Params";
import { computeParamsHash } from "../src/lib/rextora/strategy/strategyHash";
import * as strategyStore from "../src/lib/rextora/strategy/strategyStore";
import {
  createSearchJob,
  markSearchJobCancelled,
  markSearchJobRunning,
  requestCancelSearchJob,
  saveSearchTrial,
  type StrategySearchConfig,
} from "../src/lib/rextora/strategySearch/jobStore";
import { saveJobExecutionProfile } from "../src/lib/rextora/strategySearch/jobExecutionProfile";
import { executeResearchJobDeletion } from "../src/lib/rextora/strategySearch/deletionSafety";
import { promoteSearchCandidateToStrategy } from "../src/lib/rextora/strategySearch/promoteFromSearch";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const childMode = process.env.REXTORA_DELETE_PROMOTE_CHILD === "1";
const roots: string[] = [];
const strategyCleanups: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (strategyCleanups.length) strategyCleanups.pop()?.();
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

const config: StrategySearchConfig = {
  searchVersion: "1",
  strategyTemplateId: "delete-promotion-race",
  symbols: ["BTCUSDT"],
  timeframe: "15m",
  dataVersion: "isolated-race-fixture-v1",
  seed: 42,
  generatorType: "random",
  maxIterations: 1,
  parameterRanges: [{ key: "ema_fast", min: 11, max: 11, step: 1 }],
  evaluationWindows: [{
    id: "w1", label: "isolated", fromOpenTime: 1_700_000_000_000,
    toOpenTime: 1_700_100_000_000,
  }],
  passCriteria: { minTradeCount: 1, requireAllWindowsPass: true },
  costStress: { enabled: false, multipliers: [1] },
  jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
};

describe("Search deletion and candidate-promotion reference race", () => {
  if (childMode) {
    it("child attempts actual candidate promotion", () => {
      const started = process.env.REXTORA_DELETE_PROMOTE_STARTED;
      const resultPath = process.env.REXTORA_DELETE_PROMOTE_RESULT;
      const searchRoot = process.env.REXTORA_STRATEGY_SEARCH_DIR;
      const jobId = process.env.REXTORA_DELETE_PROMOTE_JOB_ID;
      if (!started || !resultPath || !searchRoot || !jobId) throw new Error("Missing isolated race inputs.");
      fs.writeFileSync(started, String(process.pid));
      try {
        const result = promoteSearchCandidateToStrategy({
          jobId,
          iteration: 0,
          storeOptions: { rootDir: searchRoot },
        });
        fs.writeFileSync(resultPath, JSON.stringify({ ok: true, strategyId: result.strategyId }));
      } catch (error) {
        fs.writeFileSync(resultPath, JSON.stringify({ ok: false, message: String(error) }));
      }
    });
    return;
  }

  it("does not delete a job when promotion races after the reference scan", async () => {
    const isolated = installIsolatedStrategyStore();
    strategyCleanups.push(isolated.cleanup);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-delete-promote-race-"));
    roots.push(root);
    const dataRoot = path.join(root, "data");
    const searchRoot = path.join(dataRoot, "strategy-search");
    const previous = {
      data: process.env.REXTORA_DATA_DIR,
      search: process.env.REXTORA_STRATEGY_SEARCH_DIR,
      explicit: process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT,
    };
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
    process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";

    const restoreEnvironment = () => {
      if (previous.data === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previous.data;
      if (previous.search === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_DIR;
      else process.env.REXTORA_STRATEGY_SEARCH_DIR = previous.search;
      if (previous.explicit === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previous.explicit;
    };

    const store = { rootDir: searchRoot };
    const job = createSearchJob(config, { ...store, ownerUserId: "promotion-race-owner" });
    markSearchJobRunning(job.id, store);
    requestCancelSearchJob(job.id, store);
    markSearchJobCancelled(job.id, store);
    const params = { ...CONTEXT_FALLBACK_PARAMS, ema_fast: 11 };
    const paramsHash = computeParamsHash(params);
    saveJobExecutionProfile(job.id, {
      version: 1,
      balance: 10_000,
      baseCostConfig: {
        feeRate: 0.0004, slippageRate: 0.0002, fundingRate: 0,
        applyFunding: false, applySpread: false, spreadRate: 0,
      },
      passPolicy: { thresholds: { minTradeCount: 0 } },
      scoreWeights: {
        returnWeight: 1, mddWeight: 0.5, profitFactorWeight: 0.25,
        winRateWeight: 0.25, tradeAdequacyWeight: 0.25,
        negativeMonthWeight: 0.1, consistencyWeight: 0.1,
      },
      costStressScenarios: [],
      jitterConfig: {
        enabled: false, sampleCount: 1, mutationScale: 0.1, seed: 1,
        minimumPassRate: 0, maximumScoreDropRatio: 1,
        parameterRanges: [{ key: "ema_fast", min: 11, max: 11, step: 1, valueType: "integer" }],
      },
      dataRef: { availableFrom: 1_700_000_000_000, availableTo: 1_700_100_000_000, source: "preloaded" },
    }, store);
    saveSearchTrial({
      jobId: job.id,
      iteration: 0,
      candidateId: "race-candidate-0",
      params,
      paramsHash,
      generatorType: "random",
      parentCandidateIds: [],
      score: 1,
      passed: true,
      failureReasons: [],
      windowResults: [{
        windowId: "w1", symbol: "BTCUSDT", totalReturn: 0.12,
        mdd: -0.04, trades: 15, winRate: 0.6, profitFactor: 1.5,
      }],
      costStressResults: [],
      jitterResults: [],
      durationMs: 1,
      createdAt: new Date().toISOString(),
    }, store);

    const started = path.join(root, "promotion-started");
    const resultPath = path.join(root, "promotion-result.json");
    const child = spawn(process.execPath, [
      path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
      "run", "tests/researchDeletionPromotionRace.test.ts", "--maxWorkers=1", "--no-file-parallelism",
    ], {
      cwd: process.cwd(),
      stdio: "ignore",
      env: {
        ...process.env,
        NODE_ENV: "test",
        VITEST: "true",
        REXTORA_DELETE_PROMOTE_CHILD: "1",
        REXTORA_DELETE_PROMOTE_STARTED: started,
        REXTORA_DELETE_PROMOTE_RESULT: resultPath,
        REXTORA_DELETE_PROMOTE_JOB_ID: job.id,
        REXTORA_STRATEGY_SEARCH_DIR: searchRoot,
        REXTORA_DATA_DIR: dataRoot,
        REXTORA_STRATEGIES_DIR: isolated.root,
        REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
      },
    });
    const childExit = new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolve(code));
    });

    try {
      const originalListStrategies = strategyStore.listStrategies;
      let injected = false;
      vi.spyOn(strategyStore, "listStrategies").mockImplementation(() => {
        if (!injected) {
          injected = true;
          const deadline = Date.now() + 20_000;
          while (!fs.existsSync(started) && Date.now() < deadline) {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
          }
          if (!fs.existsSync(started)) throw new Error("Promotion child did not reach race boundary.");
          // Give the competing process time to create its provenance-backed strategy
          // if delete and promotion do not share a lock.
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700);
        }
        // The scan has already observed an empty strategy list; freeze that
        // snapshot while the competing promotion proceeds in another process.
        return [];
      });

      executeResearchJobDeletion(job.id, store, {
        ownerUserId: "promotion-race-owner",
        idempotencyKey: `promotion-race-delete:${job.id}`,
      });
      const code = await childExit;
      expect(code).toBe(0);
      const promotion = JSON.parse(fs.readFileSync(resultPath, "utf8")) as {
        ok: boolean;
        strategyId?: string;
      };
      const strategies = originalListStrategies();
      const linked = strategies.filter((strategy) =>
        strategy.description?.includes(`sourceResearchJobId=${job.id}`),
      );
      // Either deletion wins and promotion fails against the absent job, or
      // promotion wins and deletion observes the durable provenance reference.
      expect(
        linked.length === 0 || fs.existsSync(path.join(searchRoot, "jobs", `${job.id}.json`)),
      ).toBe(true);
      if (promotion.ok) expect(linked.length).toBe(1);
      else expect(linked).toHaveLength(0);
    } finally {
      restoreEnvironment();
      child.kill();
    }
  }, 30_000);
});
