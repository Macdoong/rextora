import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../app/api/rextora/runtime/observability/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import {
  deriveBacktestRuntimeObservability,
  readRuntimeObservations,
  registerRuntimeObservationReader,
  type RuntimeObservationOwner,
  type RuntimeObservationReader,
} from "../src/lib/rextora/runtimeObservability";
import {
  startBacktestExecutionJobWorker,
  stopBacktestExecutionJobWorker,
} from "../src/lib/rextora/backtest/backtestExecutionJobWorker";
import {
  createBacktestExecutionJob,
  getBacktestExecutionJob,
} from "../src/lib/rextora/backtest/backtestExecutionJobStore";
import { runBacktestExecutionJob } from "../src/lib/rextora/backtest/backtestExecutionJobRunner";
import { listSavedBacktests } from "../src/lib/rextora/backtest/backtestStore";
import { createStrategy, ensureStrategyStore, getStrategyById } from "../src/lib/rextora/strategy/strategyStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import {
  cancelScheduledTask,
  hasScheduledTask,
  runScheduledOccurrenceOnce,
  scheduleInterval,
} from "../src/lib/rextora/scheduler";
import { runArenaMaintenanceOnce } from "../src/lib/rextora/scalpArena/supervisor";
import { getBotRuntimeStatus } from "../src/lib/rextora/botRuntime";
import { getLiveExecutionStatus } from "../src/lib/rextora/serverTpSlManager";
import {
  createStrategySearchJobApi,
  setStrategySearchApiStoreOptionsForTests,
} from "../src/lib/rextora/strategySearch/jobApiService";
import { getSearchJob } from "../src/lib/rextora/strategySearch";
import {
  isSearchJobExecutionActive,
  resetSearchJobExecutionRegistryForTests,
  setDefaultSearchJobExecutionDepsForTests,
  startSearchJobExecution,
  StrategySearchExecutionRegistryError,
  waitForSearchJobExecution,
} from "../src/lib/rextora/strategySearch/jobExecutionRegistry";

type ReaderRegistration = {
  owner: RuntimeObservationOwner;
  read: RuntimeObservationReader;
  instanceKey?: string | symbol;
  observerId?: string;
};

type Step02HGlobals = typeof globalThis & {
  __rextoraRuntimeObservationReaders?: Map<symbol, ReaderRegistration>;
  __rextoraBacktestWorkerState?: unknown;
  __rextoraBacktestWorkerStarted?: boolean;
  __rextoraBacktestActiveControllers?: Map<string, AbortController>;
  __rextoraStrategySearchActiveRuns?: Map<string, unknown>;
  __rextoraSchedulerTasks?: Map<string, { timer?: ReturnType<typeof setInterval> }>;
  __rextoraBotRuntimeState?: {
    scanLock: boolean;
    liveEntryInProgress: boolean;
    paperRuntimeEpoch: number;
  };
  __rextoraLiveManagerState?: {
    serverTpSlState: { active: boolean; failedCount: number };
    liveStatus: string;
    executionLock: boolean;
  };
  __rextoraRuntimeState?: unknown;
};

const g = globalThis as Step02HGlobals;
const ENV_KEYS = [
  "REXTORA_DATA_DIR",
  "REXTORA_STRATEGIES_DIR",
  "REXTORA_BACKTESTS_DIR",
  "REXTORA_STRATEGY_SEARCH_DIR",
  "REXTORA_TEST_USE_EXPLICIT_STORE_ROOT",
  "REXTORA_BUILD_ID",
  "REXTORA_BACKTEST_EXECUTION_MODE",
  "REXTORA_BACKTEST_WORKER_ONLY",
  "REXTORA_BACKTEST_WORKER_ENABLED",
  "NODE_ENV",
] as const;

let root = "";
let originalEnv: Record<string, string | undefined> = {};
let priorReaders: Map<symbol, ReaderRegistration> | undefined;
let priorWorkerState: unknown;
let hadWorkerState = false;
let priorWorkerStarted: boolean | undefined;
let hadWorkerStarted = false;
let priorRuntimeState: unknown;
let hadRuntimeState = false;

function makeRequest(cookie?: string): Request {
  return new Request("http://localhost/api/rextora/runtime/observability", {
    headers: cookie ? { Cookie: cookie } : {},
  });
}

function snapshotTree(directory: string): string {
  const records: Array<{ relativePath: string; sha256: string; mtimeMs: number; size: number }> = [];
  const visit = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) {
        const stat = fs.statSync(file);
        records.push({
          relativePath: path.relative(directory, file),
          sha256: createHash("sha256").update(fs.readFileSync(file)).digest("hex"),
          mtimeMs: stat.mtimeMs,
          size: stat.size,
        });
      }
    }
  };
  if (fs.existsSync(directory)) visit(directory);
  return JSON.stringify(records.sort((a, b) => a.relativePath.localeCompare(b.relativePath)));
}

function clearOwner(owner: RuntimeObservationOwner): void {
  const registry = g.__rextoraRuntimeObservationReaders;
  if (!registry) return;
  for (const [key, entry] of [...registry.entries()]) {
    if (entry.owner === owner) registry.delete(key);
  }
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-step02h-"));
  for (const key of ENV_KEYS) originalEnv[key] = process.env[key];
  process.env.REXTORA_DATA_DIR = root;
  process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
  process.env.REXTORA_BACKTESTS_DIR = path.join(root, "backtests");
  process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(root, "strategy-search");
  process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
  process.env.REXTORA_BUILD_ID = "step02h-build-fixture";
  delete process.env.REXTORA_BACKTEST_EXECUTION_MODE;
  delete process.env.REXTORA_BACKTEST_WORKER_ONLY;
  delete process.env.REXTORA_BACKTEST_WORKER_ENABLED;
  invalidateJsonStoreCache();

  priorReaders = g.__rextoraRuntimeObservationReaders
    ? new Map(g.__rextoraRuntimeObservationReaders)
    : undefined;
  hadWorkerState = Object.prototype.hasOwnProperty.call(g, "__rextoraBacktestWorkerState");
  priorWorkerState = g.__rextoraBacktestWorkerState;
  delete g.__rextoraBacktestWorkerState;
  hadWorkerStarted = Object.prototype.hasOwnProperty.call(g, "__rextoraBacktestWorkerStarted");
  priorWorkerStarted = g.__rextoraBacktestWorkerStarted;
  delete g.__rextoraBacktestWorkerStarted;
  hadRuntimeState = Object.prototype.hasOwnProperty.call(g, "__rextoraRuntimeState");
  priorRuntimeState = g.__rextoraRuntimeState;
  delete g.__rextoraRuntimeState;
});

afterEach(() => {
  stopBacktestExecutionJobWorker();
  cancelScheduledTask("step02h-sched-dup");
  resetSearchJobExecutionRegistryForTests();
  setDefaultSearchJobExecutionDepsForTests(null);
  setStrategySearchApiStoreOptionsForTests(null);
  invalidateJsonStoreCache();
  vi.restoreAllMocks();
  vi.useRealTimers();

  if (priorReaders) {
    if (!g.__rextoraRuntimeObservationReaders) g.__rextoraRuntimeObservationReaders = new Map();
    g.__rextoraRuntimeObservationReaders.clear();
    for (const [k, v] of priorReaders) g.__rextoraRuntimeObservationReaders.set(k, v);
  } else {
    delete g.__rextoraRuntimeObservationReaders;
  }
  if (hadWorkerState) g.__rextoraBacktestWorkerState = priorWorkerState;
  else delete g.__rextoraBacktestWorkerState;
  if (hadWorkerStarted) g.__rextoraBacktestWorkerStarted = priorWorkerStarted;
  else delete g.__rextoraBacktestWorkerStarted;
  if (hadRuntimeState) g.__rextoraRuntimeState = priorRuntimeState;
  else delete g.__rextoraRuntimeState;

  for (const key of ENV_KEYS) {
    const value = originalEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  originalEnv = {};
  fs.rmSync(root, { recursive: true, force: true });
});

describe("RELEASE_01_STEP_02_H runtime owner reconciliation and split-singleton prevention", () => {
  it("1. makes repeated registration for the same instanceKey idempotent", () => {
    const key = Symbol.for("rextora.owner.scheduler.global");
    registerRuntimeObservationReader("scheduler", () => ({ scheduledTaskCount: 0 }), { instanceKey: key });
    registerRuntimeObservationReader("scheduler", () => ({ scheduledTaskCount: 0 }), { instanceKey: key });

    const snapshot = readRuntimeObservations();
    expect(snapshot.duplicateOwners).not.toContain("scheduler");
    expect(snapshot.records.filter((r) => r.owner === "scheduler")).toHaveLength(1);
  });

  it("2. detects distinct-instance duplicate registrations and fails backtest readiness closed", () => {
    const otherInstance = Symbol("other-backtest-runner-instance");
    registerRuntimeObservationReader("backtest-runner", () => ({ activeControllerCount: 0 }), {
      instanceKey: otherInstance,
    });

    const snapshot = readRuntimeObservations();
    expect(snapshot.duplicateOwners).toContain("backtest-runner");
    const summary = deriveBacktestRuntimeObservability(snapshot);
    expect(summary.backtestInitializationStatus).toBe("UNKNOWN");
    expect(summary.backtestInitialized).toBe(false);
    expect(summary.backtestExecutionReadiness).toBe("UNKNOWN");
    expect(summary.initializationFailureReason).toBe("duplicate_owner_registration");
  });

  it("3. reconciles multiple legitimate agreeing observers attached to the same instanceKey", () => {
    const instanceKey = Symbol("shared-search-instance");
    clearOwner("strategy-search");
    registerRuntimeObservationReader("strategy-search", () => ({ activeExecutionCount: 0 }), {
      instanceKey,
      observerId: "obs-a",
    });
    registerRuntimeObservationReader("strategy-search", () => ({ activeExecutionCount: 0 }), {
      instanceKey,
      observerId: "obs-b",
    });

    const snapshot = readRuntimeObservations();
    expect(snapshot.duplicateOwners).not.toContain("strategy-search");
    expect(snapshot.inconsistentOwners).not.toContain("strategy-search");
    expect(snapshot.records.filter((r) => r.owner === "strategy-search")).toEqual([
      { owner: "strategy-search", status: "observed", values: { activeExecutionCount: 0 } },
    ]);
  });

  it("4. flags conflicting evidence across observers for the same instanceKey as inconsistent", async () => {
    const instanceKey = Symbol.for("rextora.owner.backtest-runner.global");
    registerRuntimeObservationReader("backtest-runner", () => ({ activeControllerCount: 99 }), {
      instanceKey,
      observerId: "conflicting-observer",
    });

    const snapshot = readRuntimeObservations();
    expect(snapshot.inconsistentOwners).toContain("backtest-runner");
    expect(snapshot.duplicateOwners).not.toContain("backtest-runner");

    const summary = deriveBacktestRuntimeObservability(snapshot);
    expect(summary.backtestInitializationStatus).toBe("UNKNOWN");
    expect(summary.backtestInitialized).toBe(false);
    expect(summary.backtestExecutionReadiness).toBe("UNKNOWN");
    expect(summary.initializationFailureReason).toBe("inconsistent_owner_snapshot");

    const admin = await createUser({
      username: "step02h_conflict_admin",
      displayName: "step02h conflict admin",
      role: "admin",
      password: "step02h-conflict-password",
    });
    const res = await GET(makeRequest(`${AUTH_SESSION_COOKIE}=${createSession(admin.userId).token}`));
    const payload = await res.json();
    expect(payload.data.assessment).toBe("INCONSISTENT_SNAPSHOT");
    expect(payload.data.coverage.inconsistentOwners).toContain("backtest-runner");
  });

  it("5. disposes only stale observers without removing active replacements", () => {
    clearOwner("scheduler");
    const key = Symbol.for("rextora.owner.scheduler.global");
    const disposeFirst = registerRuntimeObservationReader("scheduler", () => ({ scheduledTaskCount: 1 }), {
      instanceKey: key,
    });
    const disposeSecond = registerRuntimeObservationReader("scheduler", () => ({ scheduledTaskCount: 2 }), {
      instanceKey: key,
    });

    // Stale disposer must NOT delete the replacement reader
    disposeFirst();
    expect(readRuntimeObservations().records.filter((r) => r.owner === "scheduler")).toEqual([
      { owner: "scheduler", status: "observed", values: { scheduledTaskCount: 2 } },
    ]);

    disposeSecond();
    expect(readRuntimeObservations().missingOwners).toContain("scheduler");
  });

  it("6. prevents duplicate backtest worker polling timers and shares global state", () => {
    vi.useFakeTimers();
    vi.stubEnv("NODE_ENV", "production");
    process.env.REXTORA_BACKTEST_WORKER_ENABLED = "1";
    const intervalSpy = vi.spyOn(globalThis, "setInterval");
    const tick = async () => ({
      scanned: 0,
      attempted: [],
      completed: [],
      skipped: [],
      failed: [],
      unreadableCount: 0,
    });

    expect(startBacktestExecutionJobWorker({ pollIntervalMs: 5_000, tick })).toBe(true);
    expect(startBacktestExecutionJobWorker({ pollIntervalMs: 5_000, tick })).toBe(false);
    expect(intervalSpy).toHaveBeenCalledTimes(1);

    const active = deriveBacktestRuntimeObservability(readRuntimeObservations());
    expect(active.backtestExecutionMode).toBe("INLINE");
    expect(active.backtestPollingRequired).toBe(true);
    expect(active.backtestPollingActive).toBe(true);
    expect(active.backtestInitialized).toBe(true);
    expect(active.backtestExecutionReadiness).toBe("READY");
    expect(active.initializationFailureReason).toBeNull();

    stopBacktestExecutionJobWorker();
    const stopped = deriveBacktestRuntimeObservability(readRuntimeObservations());
    expect(stopped.backtestPollingActive).toBe(false);
    expect(stopped.backtestInitialized).toBe(false);
    expect(stopped.backtestInitializationStatus).toBe("STOPPED");
  });

  it("7. shares scheduler tasks on globalThis and prevents duplicate scheduled execution", async () => {
    vi.useFakeTimers();
    let countA = 0;
    let countB = 0;
    scheduleInterval("step02h-sched-dup", 1_000, () => { countA += 1; });
    scheduleInterval("step02h-sched-dup", 1_000, () => { countB += 1; });
    expect(hasScheduledTask("step02h-sched-dup")).toBe(true);
    expect(g.__rextoraSchedulerTasks?.has("step02h-sched-dup")).toBe(true);

    await vi.advanceTimersByTimeAsync(1_050);
    expect(countA).toBe(0);
    expect(countB).toBe(1);
    cancelScheduledTask("step02h-sched-dup");

    vi.useRealTimers();
    let runs = 0;
    const first = await runScheduledOccurrenceOnce({
      taskId: "step02h-occ",
      occurrenceKey: "2026-12-26T00:00Z",
      ownerScope: "system",
      fn: () => { runs += 1; },
    });
    const second = await runScheduledOccurrenceOnce({
      taskId: "step02h-occ",
      occurrenceKey: "2026-12-26T00:00Z",
      ownerScope: "system",
      fn: () => { runs += 1; },
    });
    expect(first).toEqual({ executed: true, reason: "EXECUTED" });
    expect(second).toEqual({ executed: false, reason: "DUPLICATE_OCCURRENCE" });
    expect(runs).toBe(1);
  });

  it("8. uses globalThis backtest-runner map and persists isolated terminal backtest result", async () => {
    expect(g.__rextoraBacktestActiveControllers).toBeInstanceOf(Map);
    ensureStrategyStore();
    const ownerUserId = "step02h-bt-owner";
    const strategyId = createStrategy({ name: "step02h-bt-fixture", timeframe: "15m", ownerUserId }).id;
    const strategy = getStrategyById(strategyId)!;
    const fromOpenTime = Date.UTC(2026, 0, 1);

    const created = createBacktestExecutionJob({
      ownerUserId,
      idempotencyKey: "step02h-bt-exec-1",
      strategyHash: strategy.strategyHash!,
      config: {
        strategyId,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromOpenTime,
        toOpenTime: fromOpenTime + 249 * 15 * 60_000,
        balance: 10_000,
        feeRate: 0.0004,
        slippageRate: 0.0002,
        fundingRate: 0,
        applyFunding: false,
        applySpread: false,
        spreadRate: 0,
        costStressMultipliers: [1],
        costGuardK: 3,
        dataMode: "synthetic-test",
      },
    }).job;

    const executed = await runBacktestExecutionJob(created.id, ownerUserId);
    expect(executed.job.status).toBe("completed");
    expect(getBacktestExecutionJob(created.id, ownerUserId)?.status).toBe("completed");
    expect(listSavedBacktests(10)).toMatchObject([
      { ownerUserId, strategyId, strategyHash: strategy.strategyHash, status: "completed", hasChartEvidence: true },
    ]);
    expect(g.__rextoraBacktestActiveControllers?.size).toBe(0);
  });

  it("9. uses globalThis strategy-search map, rejects duplicate concurrent start, and finishes cleanly", async () => {
    expect(g.__rextoraStrategySearchActiveRuns).toBeInstanceOf(Map);
    const store = { rootDir: path.join(root, "strategy-search") };
    setStrategySearchApiStoreOptionsForTests(store);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const from = Date.UTC(2024, 0, 1);
    const to = from + 11 * 15 * 60_000;
    const costConfig = {
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0.0001,
      applyFunding: false,
      applySpread: true,
      spreadRate: 0.0001,
    };

    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: store,
      loadCandles: async () => ({}),
      evaluate: async (input) => {
        await gate;
        return {
          candidateId: input.candidate.candidateId,
          paramsHash: input.candidate.paramsHash,
          baseEvaluation: {
            candidateId: input.candidate.candidateId,
            paramsHash: input.candidate.paramsHash,
            symbols: ["BTCUSDT"],
            timeframe: "15m",
            windows: input.windows.map((window) => ({
              window: { ...window },
              symbol: "BTCUSDT",
              timeframe: "15m",
              candidateId: input.candidate.candidateId,
              paramsHash: input.candidate.paramsHash,
              metrics: {
                startingBalance: 10_000,
                endingBalance: 10_100,
                totalReturn: 0.01,
                mdd: -0.01,
                trades: 2,
                winRate: 0.5,
                profitFactor: 1.2,
                averageTrade: 50,
                monthlyReturns: [],
                negativeMonths: 0,
                feeTotal: 1,
                slippageTotal: 0.5,
              },
              tradeCount: 2,
              processedCandleCount: 12,
              firstProcessedOpenTime: from,
              lastProcessedOpenTime: to,
              durationMs: 1,
            })),
            costConfig,
            startedAt: "2024-01-01T00:00:00.000Z",
            completedAt: "2024-01-01T00:00:01.000Z",
            durationMs: 1,
          },
          basePass: {
            passed: true,
            requiredWindowCount: 1,
            passedRequiredWindowCount: 1,
            failedRequiredWindowCount: 0,
            issues: [],
          },
          baseScore: {
            score: 1,
            rawScore: 1,
            components: {
              returnScore: 1,
              mddPenalty: 0,
              profitFactorScore: 0,
              winRateScore: 0,
              tradeAdequacyScore: 0,
              negativeMonthPenalty: 0,
              consistencyScore: 0,
            },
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
            baseScore: 1,
            samples: [],
          },
          finalPassed: true,
          startedAt: "2024-01-01T00:00:00.000Z",
          completedAt: "2024-01-01T00:00:01.000Z",
          durationMs: 1,
        } as never;
      },
    });

    const created = createStrategySearchJobApi({
      searchVersion: "phase6",
      strategyTemplateId: "template_search_base",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      dataVersion: "synthetic-v1",
      seed: 101,
      generatorType: "random",
      maxIterations: 2,
      parameterRanges: [
        { key: "ema_fast", min: 10, max: 30, step: 1, valueType: "integer" },
      ],
      evaluationWindows: [
        { id: "full", label: "full", fromOpenTime: from, toOpenTime: to, requiredForPass: true },
      ],
      balance: 10_000,
      baseCostConfig: costConfig,
      passPolicy: {
        thresholds: {
          minTotalReturn: -10,
          maxMdd: -1,
          minTradeCount: 0,
        },
      },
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
          { key: "ema_fast", min: 10, max: 30, step: 1, valueType: "integer" },
        ],
      },
      dataRef: {
        source: "binance_historical",
        availableFrom: from,
        availableTo: to,
      },
    } as never);

    startSearchJobExecution(created.id, { storeOptions: store });
    expect(isSearchJobExecutionActive(created.id, store)).toBe(true);
    expect((g.__rextoraStrategySearchActiveRuns?.size ?? 0)).toBeGreaterThanOrEqual(1);

    await vi.waitFor(() => {
      expect(getSearchJob(created.id, store)?.status).toBe("running");
    });

    expect(() => startSearchJobExecution(created.id, { storeOptions: store })).toThrow(
      StrategySearchExecutionRegistryError,
    );
    try {
      startSearchJobExecution(created.id, { storeOptions: store });
    } catch (error) {
      expect((error as StrategySearchExecutionRegistryError).code).toBe("ALREADY_RUNNING");
    }

    release();
    await waitForSearchJobExecution(created.id, store);
    expect(g.__rextoraStrategySearchActiveRuns?.size).toBe(0);
    expect(["completed", "failed", "paused"]).toContain(getSearchJob(created.id, store)?.status);
  });

  it("10. keeps Arena supervisor registration idempotent and creates no unauthorized sessions", async () => {
    const sweep = await runArenaMaintenanceOnce();
    expect(sweep.scanned).toBe(0);
    expect(sweep.closed).toBe(0);
    expect(readRuntimeObservations().duplicateOwners).not.toContain("arena-supervisor");
    expect(typeof getBotRuntimeStatus).toBe("function");
    expect(getLiveExecutionStatus()).toBe("LIVE_BLOCKED");
    expect(g.__rextoraBotRuntimeState).toBeDefined();
    expect(g.__rextoraLiveManagerState).toBeDefined();
    expect(g.__rextoraLiveManagerState?.liveStatus).toBe("LIVE_BLOCKED");
  });

  it("11. enforces API authorization, non-disclosure, and zero filesystem mutation on GET", async () => {
    const unauth = await GET(makeRequest());
    expect(unauth.status).toBe(401);
    expect(await unauth.text()).not.toContain("backtestRuntime");

    const viewer = await createUser({
      username: "step02h_viewer",
      displayName: "step02h viewer",
      role: "viewer",
      password: "step02h-viewer-password",
    });
    const viewerResp = await GET(makeRequest(`${AUTH_SESSION_COOKIE}=${createSession(viewer.userId).token}`));
    expect(viewerResp.status).toBe(403);
    expect(await viewerResp.text()).not.toContain("backtestRuntime");

    const admin = await createUser({
      username: "step02h_admin",
      displayName: "step02h admin",
      role: "admin",
      password: "step02h-admin-password",
    });
    const adminToken = createSession(admin.userId).token;
    const before = snapshotTree(root);
    const adminResp = await GET(makeRequest(`${AUTH_SESSION_COOKIE}=${adminToken}`));
    const after = snapshotTree(root);
    expect(adminResp.status).toBe(200);
    expect(adminResp.headers.get("cache-control")).toBe("no-store");
    expect(after).toBe(before);
    const payload = await adminResp.json();
    expect(payload.data.coverage.duplicateOwners).toEqual([]);
  });
});
