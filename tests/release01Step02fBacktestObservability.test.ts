import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../app/api/rextora/runtime/observability/route";
import { AUTH_SESSION_COOKIE, AUTH_SESSION_TTL_MS } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import {
  markBacktestInitializationFailed,
  markBacktestInlineInitializationCompleted,
  markBacktestInlineInitializationStarted,
  startBacktestExecutionJobWorker,
  stopBacktestExecutionJobWorker,
} from "../src/lib/rextora/backtest/backtestExecutionJobWorker";
import {
  deriveBacktestRuntimeObservability,
  readRuntimeObservations,
  registerRuntimeObservationReader,
  type RuntimeObservationOwner,
  type RuntimeObservationReader,
} from "../src/lib/rextora/runtimeObservability";
import * as backtestRecoveryModule from "../src/lib/rextora/backtest/backtestExecutionJobRecovery";
import * as paperRecoveryModule from "../src/lib/rextora/paper/paperRuntimeRecovery";
import * as orphanRecoveryModule from "../src/lib/rextora/strategySearch/orphanJobRecovery";
import { register as registerInstrumentation } from "../instrumentation";

type ReaderRegistration = { owner: RuntimeObservationOwner; read: RuntimeObservationReader };
type ObservabilityGlobals = typeof globalThis & {
  __rextoraRuntimeObservationReaders?: Map<symbol, ReaderRegistration>;
  __rextoraBacktestWorkerState?: unknown;
  __rextoraBacktestWorkerStarted?: boolean;
  __rextoraRuntimeState?: unknown;
};

const g = globalThis as ObservabilityGlobals;
const ENV_KEYS = [
  "REXTORA_DATA_DIR",
  "REXTORA_TEST_USE_EXPLICIT_STORE_ROOT",
  "REXTORA_BUILD_ID",
  "REXTORA_BACKTEST_EXECUTION_MODE",
  "REXTORA_BACKTEST_WORKER_ONLY",
  "REXTORA_BACKTEST_WORKER_ENABLED",
  "REXTORA_SKIP_STARTUP_RECOVERY",
  "REXTORA_ORPHAN_RECOVERY",
  "NEXT_RUNTIME",
  "NEXT_PHASE",
  "npm_lifecycle_event",
  "NODE_ENV",
] as const;

let root = "";
let originalEnv: Record<string, string | undefined> = {};
let priorWorkerState: unknown;
let hadWorkerState = false;
let priorWorkerStarted: boolean | undefined;
let hadWorkerStarted = false;
let priorReaders: Map<symbol, ReaderRegistration> | undefined;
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

function deleteOwnerEntries(owner: RuntimeObservationOwner): void {
  const registry = g.__rextoraRuntimeObservationReaders;
  if (!registry) return;
  for (const [key, value] of [...registry.entries()]) {
    if (value.owner === owner) registry.delete(key);
  }
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-step02f-obs-"));
  for (const key of ENV_KEYS) {
    originalEnv[key] = process.env[key];
  }
  process.env.REXTORA_DATA_DIR = root;
  process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
  process.env.REXTORA_BUILD_ID = "step02f-fixture-build";
  delete process.env.REXTORA_BACKTEST_EXECUTION_MODE;
  delete process.env.REXTORA_BACKTEST_WORKER_ONLY;
  delete process.env.REXTORA_BACKTEST_WORKER_ENABLED;
  delete process.env.REXTORA_SKIP_STARTUP_RECOVERY;
  delete process.env.NEXT_PHASE;
  delete process.env.npm_lifecycle_event;

  hadWorkerState = Object.prototype.hasOwnProperty.call(g, "__rextoraBacktestWorkerState");
  priorWorkerState = g.__rextoraBacktestWorkerState;
  delete g.__rextoraBacktestWorkerState;

  hadWorkerStarted = Object.prototype.hasOwnProperty.call(g, "__rextoraBacktestWorkerStarted");
  priorWorkerStarted = g.__rextoraBacktestWorkerStarted;
  delete g.__rextoraBacktestWorkerStarted;

  priorReaders = g.__rextoraRuntimeObservationReaders
    ? new Map(g.__rextoraRuntimeObservationReaders)
    : undefined;

  hadRuntimeState = Object.prototype.hasOwnProperty.call(g, "__rextoraRuntimeState");
  priorRuntimeState = g.__rextoraRuntimeState;
  delete g.__rextoraRuntimeState;
});

afterEach(() => {
  stopBacktestExecutionJobWorker();
  vi.restoreAllMocks();
  vi.useRealTimers();

  if (hadWorkerState) g.__rextoraBacktestWorkerState = priorWorkerState;
  else delete g.__rextoraBacktestWorkerState;

  if (hadWorkerStarted) g.__rextoraBacktestWorkerStarted = priorWorkerStarted;
  else delete g.__rextoraBacktestWorkerStarted;

  if (priorReaders) {
    if (!g.__rextoraRuntimeObservationReaders) {
      g.__rextoraRuntimeObservationReaders = new Map();
    }
    g.__rextoraRuntimeObservationReaders.clear();
    for (const [key, value] of priorReaders) {
      g.__rextoraRuntimeObservationReaders.set(key, value);
    }
  } else {
    delete g.__rextoraRuntimeObservationReaders;
  }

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

describe("RELEASE_01_STEP_02_F backtest runtime initialization observability", () => {
  it("1. tracks inline mode initialization through started -> completed and exposes READY via API and instrumentation", async () => {
    markBacktestInlineInitializationStarted();
    const startedSummary = deriveBacktestRuntimeObservability(readRuntimeObservations());
    expect(startedSummary).toEqual({
      backtestExecutionMode: "INLINE",
      backtestOwnerRegistered: true,
      backtestInitializationStatus: "STARTED",
      backtestInitialized: false,
      backtestPollingRequired: false,
      backtestPollingActive: false,
      inlineExecutionAvailable: true,
      externalWorkerRequired: false,
      backtestExecutionReadiness: "NOT_READY",
      initializationFailureReason: null,
    });

    markBacktestInlineInitializationCompleted();
    const completedSummary = deriveBacktestRuntimeObservability(readRuntimeObservations());
    expect(completedSummary).toEqual({
      backtestExecutionMode: "INLINE",
      backtestOwnerRegistered: true,
      backtestInitializationStatus: "COMPLETED",
      backtestInitialized: true,
      backtestPollingRequired: false,
      backtestPollingActive: false,
      inlineExecutionAvailable: true,
      externalWorkerRequired: false,
      backtestExecutionReadiness: "READY",
      initializationFailureReason: null,
    });

    const admin = await createUser({
      username: "step02f_inline_admin",
      displayName: "step02f inline admin",
      role: "admin",
      password: "step02f-inline-password",
    });
    const token = createSession(admin.userId).token;
    const response = await GET(makeRequest(`${AUTH_SESSION_COOKIE}=${token}`));
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.data.backtestRuntime).toEqual(completedSummary);

    // Verify instrumentation inline path records STARTED -> COMPLETED with stubbed recovery
    delete g.__rextoraBacktestWorkerState;
    vi.useFakeTimers();
    vi.stubEnv("NODE_ENV", "production");
    const orphanSpy = vi.spyOn(orphanRecoveryModule, "recoverOrphanSearchJobs").mockReturnValue({
      scanned: 0,
      resumed: [],
      interrupted: [],
      skipped: [],
      errors: [],
    } as never);
    const paperSpy = vi.spyOn(paperRecoveryModule, "recoverPaperRuntimeAfterBoot").mockResolvedValue(undefined as never);
    const backtestSpy = vi
      .spyOn(backtestRecoveryModule, "recoverBacktestExecutionJobsAtStartup")
      .mockResolvedValue({
        scanned: 0,
        resumed: [],
        completed: [],
        failed: [],
        skipped: [],
        unreadableCount: 0,
      });

    await registerInstrumentation();
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.advanceTimersByTimeAsync(4_000);
    await Promise.resolve();

    expect(orphanSpy).toHaveBeenCalled();
    expect(paperSpy).toHaveBeenCalled();
    expect(backtestSpy).toHaveBeenCalledTimes(1);
    expect(deriveBacktestRuntimeObservability(readRuntimeObservations())).toEqual({
      backtestExecutionMode: "INLINE",
      backtestOwnerRegistered: true,
      backtestInitializationStatus: "COMPLETED",
      backtestInitialized: true,
      backtestPollingRequired: false,
      backtestPollingActive: false,
      inlineExecutionAvailable: true,
      externalWorkerRequired: false,
      backtestExecutionReadiness: "READY",
      initializationFailureReason: null,
    });
  });

  it("2. distinguishes external worker mode in web process (UNKNOWN) vs dedicated worker process (READY)", () => {
    process.env.REXTORA_BACKTEST_EXECUTION_MODE = "external_worker";
    const webSummary = deriveBacktestRuntimeObservability(readRuntimeObservations());
    expect(webSummary).toEqual({
      backtestExecutionMode: "EXTERNAL_WORKER",
      backtestOwnerRegistered: true,
      backtestInitializationStatus: "UNKNOWN",
      backtestInitialized: false,
      backtestPollingRequired: true,
      backtestPollingActive: false,
      inlineExecutionAvailable: false,
      externalWorkerRequired: true,
      backtestExecutionReadiness: "UNKNOWN",
      initializationFailureReason: "external_worker_process_unobserved",
    });

    vi.useFakeTimers();
    vi.stubEnv("NODE_ENV", "production");
    process.env.REXTORA_BACKTEST_WORKER_ONLY = "1";
    process.env.REXTORA_BACKTEST_WORKER_ENABLED = "1";
    const started = startBacktestExecutionJobWorker({
      pollIntervalMs: 5_000,
      tick: async () => ({
        scanned: 0,
        attempted: [],
        completed: [],
        skipped: [],
        failed: [],
        unreadableCount: 0,
      }),
    });
    expect(started).toBe(true);

    const workerSummary = deriveBacktestRuntimeObservability(readRuntimeObservations());
    expect(workerSummary).toEqual({
      backtestExecutionMode: "EXTERNAL_WORKER",
      backtestOwnerRegistered: true,
      backtestInitializationStatus: "COMPLETED",
      backtestInitialized: true,
      backtestPollingRequired: true,
      backtestPollingActive: true,
      inlineExecutionAvailable: false,
      externalWorkerRequired: true,
      backtestExecutionReadiness: "READY",
      initializationFailureReason: null,
    });
  });

  it("3. captures sanitized worker initialization failure and reports FAILED", () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.REXTORA_BACKTEST_WORKER_ENABLED = "1";
    vi.spyOn(globalThis, "setInterval").mockImplementation(() => {
      throw new Error("timer init failed /Users/secret/path token=abc123 https://internal.example/x");
    });

    const started = startBacktestExecutionJobWorker({ pollIntervalMs: 5_000 });
    expect(started).toBe(false);

    const summary = deriveBacktestRuntimeObservability(readRuntimeObservations());
    expect(summary.backtestInitializationStatus).toBe("FAILED");
    expect(summary.backtestInitialized).toBe(false);
    expect(summary.backtestPollingActive).toBe(false);
    expect(summary.backtestExecutionReadiness).toBe("FAILED");
    expect(summary.initializationFailureReason).toBeTruthy();
    expect(summary.initializationFailureReason).not.toContain("/Users/secret");
    expect(summary.initializationFailureReason).not.toContain("abc123");
    expect(summary.initializationFailureReason).not.toContain("https://internal.example");

    markBacktestInitializationFailed(new Error("manual failure /private/key password=xyz"));
    const manualFailure = deriveBacktestRuntimeObservability(readRuntimeObservations());
    expect(manualFailure.backtestInitializationStatus).toBe("FAILED");
    expect(manualFailure.backtestInitialized).toBe(false);
    expect(manualFailure.backtestExecutionReadiness).toBe("FAILED");
    expect(manualFailure.initializationFailureReason).not.toContain("/private/key");
    expect(manualFailure.initializationFailureReason).not.toContain("xyz");
  });

  it("4. reports UNKNOWN when backtest-worker owner registration is missing", () => {
    deleteOwnerEntries("backtest-worker");
    const snapshot = readRuntimeObservations();
    expect(snapshot.missingOwners).toContain("backtest-worker");

    const summary = deriveBacktestRuntimeObservability(snapshot);
    expect(summary.backtestOwnerRegistered).toBe(false);
    expect(summary.backtestInitializationStatus).toBe("UNKNOWN");
    expect(summary.backtestInitialized).toBe(false);
    expect(summary.backtestPollingActive).toBe(false);
    expect(summary.backtestExecutionReadiness).toBe("UNKNOWN");
    expect(summary.initializationFailureReason).toBe("worker_owner_not_registered");
  });

  it("5. detects duplicate owner registration and prevents starting duplicate timers", () => {
    registerRuntimeObservationReader("backtest-worker", () => ({
      moduleLoaded: true,
      workerInitialized: true,
      initializationStatus: "COMPLETED",
      pollingTimerActive: true,
      tickInProgress: false,
      inlineRecoveryCompleted: true,
      initializationFailureReason: null,
    }));

    const snapshot = readRuntimeObservations();
    expect(snapshot.duplicateOwners).toContain("backtest-worker");
    const duplicateSummary = deriveBacktestRuntimeObservability(snapshot);
    expect(duplicateSummary.backtestInitializationStatus).toBe("UNKNOWN");
    expect(duplicateSummary.backtestInitialized).toBe(false);
    expect(duplicateSummary.backtestExecutionReadiness).toBe("UNKNOWN");
    expect(duplicateSummary.initializationFailureReason).toBe("duplicate_owner_registration");

    // Calling startBacktestExecutionJobWorker twice does not start a second timer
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
  });

  it("6. tracks polling timer lifecycle accurately across before-start, active, and stopped states", () => {
    vi.useFakeTimers();
    vi.stubEnv("NODE_ENV", "production");
    process.env.REXTORA_BACKTEST_WORKER_ENABLED = "1";

    const before = deriveBacktestRuntimeObservability(readRuntimeObservations());
    expect(before.backtestPollingRequired).toBe(true);
    expect(before.backtestPollingActive).toBe(false);
    expect(before.backtestInitialized).toBe(false);
    expect(before.backtestExecutionReadiness).toBe("NOT_READY");

    const started = startBacktestExecutionJobWorker({
      pollIntervalMs: 5_000,
      tick: async () => ({
        scanned: 0,
        attempted: [],
        completed: [],
        skipped: [],
        failed: [],
        unreadableCount: 0,
      }),
    });
    expect(started).toBe(true);

    const active = deriveBacktestRuntimeObservability(readRuntimeObservations());
    expect(active.backtestPollingActive).toBe(true);
    expect(active.backtestInitialized).toBe(true);
    expect(active.backtestInitializationStatus).toBe("COMPLETED");
    expect(active.backtestExecutionReadiness).toBe("READY");

    stopBacktestExecutionJobWorker();

    const stopped = deriveBacktestRuntimeObservability(readRuntimeObservations());
    expect(stopped.backtestPollingActive).toBe(false);
    expect(stopped.backtestInitialized).toBe(false);
    expect(stopped.backtestInitializationStatus).toBe("STOPPED");
    expect(stopped.backtestExecutionReadiness).toBe("NOT_READY");
  });

  it("7. distinguishes module loading and registration from completed initialization", () => {
    const snapshot = readRuntimeObservations();
    const workerRecord = snapshot.records.find((r) => r.owner === "backtest-worker");
    expect(workerRecord?.status).toBe("observed");
    expect(workerRecord?.values?.moduleLoaded).toBe(true);
    expect(workerRecord?.values?.workerInitialized).toBe(false);
    expect(workerRecord?.values?.pollingTimerActive).toBe(false);
    expect(g.__rextoraBacktestWorkerState).toBeUndefined();

    const summary = deriveBacktestRuntimeObservability(snapshot);
    expect(summary.backtestOwnerRegistered).toBe(true);
    expect(summary.inlineExecutionAvailable).toBe(true);
    expect(summary.backtestInitializationStatus).toBe("NOT_STARTED");
    expect(summary.backtestInitialized).toBe(false);
    expect(summary.backtestPollingActive).toBe(false);
    expect(summary.backtestExecutionReadiness).toBe("NOT_READY");
  });

  it("8. returns UNKNOWN when runtime reader registry is missing or reader throws without recreating registry", () => {
    delete g.__rextoraRuntimeObservationReaders;
    const missingSnapshot = readRuntimeObservations();
    expect(g.__rextoraRuntimeObservationReaders).toBeUndefined();
    const missingSummary = deriveBacktestRuntimeObservability(missingSnapshot);
    expect(missingSummary.backtestOwnerRegistered).toBe(false);
    expect(missingSummary.backtestInitializationStatus).toBe("UNKNOWN");
    expect(missingSummary.backtestInitialized).toBe(false);
    expect(missingSummary.backtestExecutionReadiness).toBe("UNKNOWN");

    // Restore registry and replace backtest-worker with a throwing reader
    g.__rextoraRuntimeObservationReaders = new Map(priorReaders);
    deleteOwnerEntries("backtest-worker");
    registerRuntimeObservationReader("backtest-worker", () => {
      throw new Error("reader unavailable");
    });
    const throwingSnapshot = readRuntimeObservations();
    const throwingSummary = deriveBacktestRuntimeObservability(throwingSnapshot);
    expect(throwingSummary.backtestOwnerRegistered).toBe(true);
    expect(throwingSummary.backtestInitializationStatus).toBe("UNKNOWN");
    expect(throwingSummary.backtestInitialized).toBe(false);
    expect(throwingSummary.backtestExecutionReadiness).toBe("UNKNOWN");
    expect(throwingSummary.initializationFailureReason).toBe("worker_observation_unavailable");
  });

  it("9. denies unauthorized API access without leaking backtestRuntime or internals", async () => {
    const unauth = await GET(makeRequest());
    expect(unauth.status).toBe(401);
    const unauthText = await unauth.text();
    expect(unauthText).not.toContain("backtestRuntime");
    expect(unauthText).not.toContain("backtestExecutionMode");

    const viewer = await createUser({
      username: "step02f_viewer",
      displayName: "step02f viewer",
      role: "viewer",
      password: "step02f-viewer-password",
    });
    const viewerResp = await GET(makeRequest(`${AUTH_SESSION_COOKIE}=${createSession(viewer.userId).token}`));
    expect(viewerResp.status).toBe(403);
    const viewerText = await viewerResp.text();
    expect(viewerText).not.toContain("backtestRuntime");

    const admin = await createUser({
      username: "step02f_expired_admin",
      displayName: "step02f expired admin",
      role: "admin",
      password: "step02f-expired-password",
    });
    const expired = createSession(admin.userId, Date.now() - AUTH_SESSION_TTL_MS - 1);
    const expiredResp = await GET(makeRequest(`${AUTH_SESSION_COOKIE}=${expired.token}`));
    expect(expiredResp.status).toBe(401);
    expect(await expiredResp.text()).not.toContain("backtestRuntime");
  });

  it("10. preserves all existing observability fields and performs zero filesystem mutations", async () => {
    const admin = await createUser({
      username: "step02f_compat_admin",
      displayName: "step02f compat admin",
      role: "admin",
      password: "step02f-compat-password",
    });
    const token = createSession(admin.userId).token;
    const before = snapshotTree(root);

    const response = await GET(makeRequest(`${AUTH_SESSION_COOKIE}=${token}`));
    const after = snapshotTree(root);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(after).toBe(before);
    expect(payload.ok).toBe(true);
    expect(payload.data.schemaVersion).toBe(1);
    expect(typeof payload.data.observedAt).toBe("string");
    expect(payload.data.process).toBeDefined();
    expect(payload.data.runtimeInstanceId).toMatch(/^node-\d+-\d+$/);
    expect(payload.data.buildId).toBe("step02f-fixture-build");
    expect(payload.data.assessment).toBe("RUNTIME_STATE_UNKNOWN");
    expect(payload.data.restartAuthorization).toBe("NOT_PROVIDED");
    expect(payload.data.snapshotConsistency).toBe("BEST_EFFORT_NON_ATOMIC");
    expect(payload.data.stateFreshness).toBeDefined();
    expect(payload.data.arenaLivePersistedSessionState).toBe("UNKNOWN_NOT_READ");
    expect(payload.data.coverage).toBeDefined();
    expect(Array.isArray(payload.data.owners)).toBe(true);
    expect(Array.isArray(payload.data.limitations)).toBe(true);
    expect(payload.data.backtestRuntime).toBeDefined();
    expect(payload.data.owners.some((o: { owner: string }) => o.owner === "backtest-worker")).toBe(true);
  });
});
