import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { CONTEXT_FALLBACK_PARAMS } from "../src/lib/rextora/strategy/safeV44Params";
import { computeParamsHash } from "../src/lib/rextora/strategy/strategyHash";
import { listStrategies } from "../src/lib/rextora/strategy/strategyStore";
import { createSearchJob, saveSearchTrial, type StrategySearchConfig } from "../src/lib/rextora/strategySearch/jobStore";
import { saveJobExecutionProfile } from "../src/lib/rextora/strategySearch/jobExecutionProfile";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const childMode = process.env.REXTORA_PROMOTION_ROUTE_RACE_CHILD === "1";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing isolated route-race input: ${name}`);
  return value;
}

if (childMode) {
  test("child posts the same approved-owner candidate through the authenticated route", async () => {
    const readyDir = requiredEnv("REXTORA_PROMOTION_ROUTE_RACE_READY_DIR");
    const releaseFile = requiredEnv("REXTORA_PROMOTION_ROUTE_RACE_RELEASE");
    const resultFile = requiredEnv("REXTORA_PROMOTION_ROUTE_RACE_RESULT");
    const jobId = requiredEnv("REXTORA_PROMOTION_ROUTE_RACE_JOB_ID");
    const token = requiredEnv("REXTORA_PROMOTION_ROUTE_RACE_SESSION_TOKEN");
    fs.writeFileSync(path.join(readyDir, `${process.pid}.ready`), "ready");
    const deadline = Date.now() + 20_000;
    while (!fs.existsSync(releaseFile) && Date.now() < deadline) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
    if (!fs.existsSync(releaseFile)) throw new Error("Promotion route race barrier timed out.");

    const { POST } = await import("../app/api/rextora/strategy-search/[jobId]/promote/route");
    const response = await POST(new Request(`http://localhost/api/rextora/strategy-search/${jobId}/promote`, {
      method: "POST",
      headers: {
        Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        Origin: "http://localhost",
        "content-type": "application/json",
      },
      body: JSON.stringify({ mode: "register_for_backtest", iteration: 0 }),
    }), { params: Promise.resolve({ jobId }) });
    fs.writeFileSync(resultFile, JSON.stringify({ status: response.status, body: await response.json() }));
  });
} else {
  test("concurrent authenticated route promotions reuse one owner-bound strategy", async () => {
    const strategyStore = installIsolatedStrategyStore();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-promotion-route-race-"));
    const dataRoot = path.join(root, "data");
    const searchRoot = path.join(dataRoot, "strategy-search");
    const readyDir = path.join(root, "ready");
    const releaseFile = path.join(root, "release");
    fs.mkdirSync(readyDir, { recursive: true });
    const previous = {
      data: process.env.REXTORA_DATA_DIR,
      search: process.env.REXTORA_STRATEGY_SEARCH_DIR,
      explicit: process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT,
    };
    let children: Array<{ child: ChildProcess; resultPath: string }> = [];
    let childExits: Array<Promise<number | null>> = [];

    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      const user = await createUser({
        username: `promotion_race_${process.pid}`,
        displayName: "Promotion race owner",
        role: "operator",
        password: "promotion-route-race-fixture-9f3a",
      });
      const token = createSession(user.userId).token;
      const config: StrategySearchConfig = {
        searchVersion: "1",
        strategyTemplateId: "promotion-route-race",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        dataVersion: "isolated-promotion-race-v1",
        seed: 101,
        generatorType: "random",
        maxIterations: 1,
        parameterRanges: [{ key: "ema_fast", min: 14, max: 14, step: 1, valueType: "integer" }],
        evaluationWindows: [{
          id: "full", label: "full", fromOpenTime: Date.UTC(2024, 0, 1),
          toOpenTime: Date.UTC(2024, 0, 10), requiredForPass: true,
        }],
        passCriteria: { minTradeCount: 1, requireAllWindowsPass: true },
        costStress: { enabled: false, multipliers: [1] },
        jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
      };
      const store = { rootDir: searchRoot };
      const job = createSearchJob(config, { ...store, ownerUserId: user.userId });
      const params = { ...CONTEXT_FALLBACK_PARAMS, ema_fast: 14 };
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
          parameterRanges: [{ key: "ema_fast", min: 14, max: 14, step: 1, valueType: "integer" }],
        },
        dataRef: { availableFrom: Date.UTC(2024, 0, 1), availableTo: Date.UTC(2024, 0, 10), source: "preloaded" },
      }, store);
      saveSearchTrial({
        jobId: job.id,
        iteration: 0,
        candidateId: "promotion-route-race-candidate",
        params,
        paramsHash,
        generatorType: "random",
        parentCandidateIds: [],
        score: 1,
        passed: true,
        failureReasons: [],
        windowResults: [{
          windowId: "full", symbol: "BTCUSDT", totalReturn: 0.12,
          mdd: -0.04, trades: 15, winRate: 0.6, profitFactor: 1.5,
        }],
        costStressResults: [],
        jitterResults: [],
        durationMs: 1,
        createdAt: new Date().toISOString(),
      }, store);

      children = [0, 1].map((index) => {
        const resultPath = path.join(root, `result-${index}.json`);
        const child = spawn(process.execPath, [
          path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
          "run", "tests/researchPromotionRouteConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism",
        ], {
          cwd: process.cwd(),
          stdio: "ignore",
          env: {
            ...process.env,
            NODE_ENV: "test",
            VITEST: "true",
            REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
            REXTORA_DATA_DIR: dataRoot,
            REXTORA_STRATEGIES_DIR: strategyStore.root,
            REXTORA_STRATEGY_SEARCH_DIR: searchRoot,
            REXTORA_PROMOTION_ROUTE_RACE_CHILD: "1",
            REXTORA_PROMOTION_ROUTE_RACE_READY_DIR: readyDir,
            REXTORA_PROMOTION_ROUTE_RACE_RELEASE: releaseFile,
            REXTORA_PROMOTION_ROUTE_RACE_RESULT: resultPath,
            REXTORA_PROMOTION_ROUTE_RACE_JOB_ID: job.id,
            REXTORA_PROMOTION_ROUTE_RACE_SESSION_TOKEN: token,
          },
        });
        return { child, resultPath };
      });
      childExits = children.map(({ child }) => new Promise<number | null>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code));
      }));
      const readyDeadline = Date.now() + 30_000;
      while (fs.readdirSync(readyDir).length < 2 && Date.now() < readyDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(fs.readdirSync(readyDir)).toHaveLength(2);
      fs.writeFileSync(releaseFile, "go");
      expect(await Promise.all(childExits)).toEqual([0, 0]);

      const results = children.map(({ resultPath }) => JSON.parse(fs.readFileSync(resultPath, "utf8")) as {
        status: number;
        body: { data?: {
          strategyId?: string;
          strategyHash?: string;
          paramsHash?: string;
          sourceParamsHash?: string | null;
          timeframe?: string;
          market?: string | null;
          backtestHref?: string;
          alreadyExists?: boolean;
        } };
      });
      expect(results.map((result) => result.status)).toEqual([200, 200]);
      const strategyIds = results.map((result) => result.body.data?.strategyId);
      expect(results.map((result) => result.body.data?.alreadyExists).sort())
        .toEqual([false, true]);
      expect(strategyIds[0]).toBeTruthy();
      expect(strategyIds[0]).toBe(strategyIds[1]);
      const routeData = results.map((result) => result.body.data!);
      expect(routeData.map((data) => data.sourceParamsHash)).toEqual([paramsHash, paramsHash]);
      expect(routeData.map((data) => data.timeframe)).toEqual(["15m", "15m"]);
      expect(routeData.map((data) => data.market)).toEqual(["BTCUSDT", "BTCUSDT"]);
      expect(routeData[0]?.strategyHash).toBeTruthy();
      expect(routeData[0]?.strategyHash).toBe(routeData[1]?.strategyHash);
      for (const data of routeData) {
        const handoff = new URL(data.backtestHref!, "http://localhost");
        expect(handoff.pathname).toBe("/backtest");
        expect(handoff.searchParams.get("strategyId")).toBe(data.strategyId);
        expect(handoff.searchParams.get("strategyHash")).toBe(data.strategyHash);
        expect(handoff.searchParams.get("sourceParamsHash")).toBe(paramsHash);
        expect(handoff.searchParams.get("sourceResearchJobId")).toBe(job.id);
        expect(handoff.searchParams.get("sourceTrialIteration")).toBe("0");
        expect(handoff.searchParams.get("symbol")).toBe("BTCUSDT");
        expect(handoff.searchParams.get("timeframe")).toBe("15m");
      }
      const owned = listStrategies().filter((strategy) =>
        strategy.ownerUserId === user.userId && strategy.sourceParamsHash === paramsHash,
      );
      expect(owned).toHaveLength(1);
      expect(owned[0]?.id).toBe(strategyIds[0]);
      expect(owned[0]?.strategyHash).toBe(routeData[0]?.strategyHash);
      expect(owned[0]?.paramsHash).toBe(routeData[0]?.paramsHash);
      expect(owned[0]?.timeframe).toBe("15m");
      expect(owned[0]?.executionProvenance).toMatchObject({
        sourceResearchJobId: job.id,
        sourceIteration: 0,
        candidateParamsHash: paramsHash,
      });
    } finally {
      try {
        if (children.length > 0) {
          fs.writeFileSync(releaseFile, "cleanup-release");
          await Promise.allSettled(childExits);
        }
      } finally {
        if (previous.data === undefined) delete process.env.REXTORA_DATA_DIR;
        else process.env.REXTORA_DATA_DIR = previous.data;
        if (previous.search === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_DIR;
        else process.env.REXTORA_STRATEGY_SEARCH_DIR = previous.search;
        if (previous.explicit === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
        else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previous.explicit;
        strategyStore.cleanup();
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  }, 45_000);
}
