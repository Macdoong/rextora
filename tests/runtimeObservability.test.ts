import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../app/api/rextora/runtime/observability/route";
import { AUTH_SESSION_COOKIE, AUTH_SESSION_TTL_MS } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { readRuntimeObservations, registerRuntimeObservationReader } from "../src/lib/rextora/runtimeObservability";
import { peekRuntimeState } from "../src/lib/rextora/runtimeState";
import { acquireExecutionLock, getLiveExecutionStatus, isExecutionLocked, releaseExecutionLock, setLiveExecutionStatus } from "../src/lib/rextora/serverTpSlManager";
import { cancelScheduledTask, getScheduledTaskCount, scheduleInterval } from "../src/lib/rextora/scheduler";

let root = "";
let originalEnv: Record<string, string | undefined> = {};
const stateGlobal = globalThis as typeof globalThis & { __rextoraRuntimeState?: unknown };
const readersGlobal = globalThis as typeof globalThis & { __rextoraRuntimeObservationReaders?: Map<symbol, unknown> };
let priorRuntimeState: unknown;
let hadRuntimeState = false;

function snapshotTree(directory: string): string {
  const records: Array<{ relativePath: string; sha256: string; mtimeMs: number; size: number }> = [];
  const visit = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) {
        const stat = fs.statSync(file);
        records.push({ relativePath: path.relative(directory, file), sha256: createHash("sha256").update(fs.readFileSync(file)).digest("hex"), mtimeMs: stat.mtimeMs, size: stat.size });
      }
    }
  };
  if (fs.existsSync(directory)) visit(directory);
  return JSON.stringify(records.sort((a, b) => a.relativePath.localeCompare(b.relativePath)));
}

function request(cookie?: string): Request {
  return new Request("http://localhost/api/rextora/runtime/observability", {
    headers: cookie ? { Cookie: cookie } : {},
  });
}

function withTemporaryObserver<T>(
  owner: Parameters<typeof registerRuntimeObservationReader>[0],
  reader: Parameters<typeof registerRuntimeObservationReader>[1],
  work: () => T,
): T {
  const registry = readersGlobal.__rextoraRuntimeObservationReaders;
  if (!registry) throw new Error("runtime observer fixture registry missing");
  const prior = new Map(registry);
  try {
    registerRuntimeObservationReader(owner, reader);
    return work();
  } finally {
    registry.clear();
    for (const [key, value] of prior) registry.set(key, value);
  }
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-runtime-observability-"));
  for (const key of ["REXTORA_DATA_DIR", "REXTORA_TEST_USE_EXPLICIT_STORE_ROOT", "REXTORA_BUILD_ID"]) originalEnv[key] = process.env[key];
  process.env.REXTORA_DATA_DIR = root;
  process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
  process.env.REXTORA_BUILD_ID = "fixture-build-123";
  hadRuntimeState = Object.prototype.hasOwnProperty.call(stateGlobal, "__rextoraRuntimeState");
  priorRuntimeState = stateGlobal.__rextoraRuntimeState;
  delete stateGlobal.__rextoraRuntimeState;
});

afterEach(() => {
  if (hadRuntimeState) stateGlobal.__rextoraRuntimeState = priorRuntimeState;
  else delete stateGlobal.__rextoraRuntimeState;
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  originalEnv = {};
  fs.rmSync(root, { recursive: true, force: true });
});

describe("read-only runtime observability", () => {
  it("does not initialize or change runtime state and treats missing owners as unknown", () => {
    const snapshot = readRuntimeObservations();
    expect(peekRuntimeState()).toBeNull();
    expect(stateGlobal.__rextoraRuntimeState).toBeUndefined();
    expect(snapshot.missingOwners.length).toBeGreaterThan(0);
    expect(snapshot.records.some((record) => record.owner === "runtime-state" && record.values?.initialized === false)).toBe(true);
  });

  it("reads the existing initialized idle runtime instance instead of creating a default", () => {
    stateGlobal.__rextoraRuntimeState = {
      running: false,
      mode: "PAPER",
      state: "대기",
      lastHeartbeat: new Date().toISOString(),
      scanCount: 0,
      scanInProgress: false,
      emergencyStopped: false,
    };
    const records = readRuntimeObservations().records.filter((record) => record.owner === "runtime-state");
    expect(records.some((record) => record.values?.initialized === true && record.values.running === false)).toBe(true);
    expect(peekRuntimeState()?.running).toBe(false);
  });

  it("reports an actual fixture Live execution lock as active without changing it", () => {
    const priorStatus = getLiveExecutionStatus();
    releaseExecutionLock();
    expect(acquireExecutionLock()).toBe(true);
    try {
      setLiveExecutionStatus("LIVE_EXECUTING");
      const records = readRuntimeObservations().records.filter((record) => record.owner === "live-manager");
      expect(records.some((record) => record.values?.executionLocked === true && record.values.liveStatus === "LIVE_EXECUTING")).toBe(true);
      expect(records.some((record) => record.status === "observed")).toBe(true);
    } finally {
      releaseExecutionLock();
      setLiveExecutionStatus(priorStatus);
    }
  });

  it("does not create the observer registry while a request is reading it", () => {
    const priorRegistry = readersGlobal.__rextoraRuntimeObservationReaders;
    delete readersGlobal.__rextoraRuntimeObservationReaders;
    try {
      expect(readRuntimeObservations().registrationCount).toBe(0);
      expect(readersGlobal.__rextoraRuntimeObservationReaders).toBeUndefined();
    } finally {
      if (priorRegistry) readersGlobal.__rextoraRuntimeObservationReaders = priorRegistry;
    }
  });

  it("detects a reader that changes during the snapshot instead of reporting idle", () => {
    let running = true;
    withTemporaryObserver("bot-runtime", () => {
      const value = running;
      running = !running;
      return { scanLocked: value, liveEntryInProgress: false };
    }, () => {
      const records = readRuntimeObservations().records.filter((item) => item.owner === "bot-runtime");
      expect(records.some((record) => record.status === "inconsistent" && record.values === null)).toBe(true);
    });
  });

  it("returns INCONSISTENT_SNAPSHOT from the authenticated route when an owner changes during sampling", async () => {
    const admin = await createUser({ username: "runtime_observe_inconsistent", displayName: "inconsistent fixture", role: "admin", password: "fixture-inconsistent-password" });
    const token = createSession(admin.userId).token;
    const registry = readersGlobal.__rextoraRuntimeObservationReaders;
    if (!registry) throw new Error("runtime observer fixture registry missing");
    const priorRegistrations = [...registry.entries()];
    let initialized = true;
    await withTemporaryObserver("runtime-state", () => {
      const value = initialized;
      initialized = !initialized;
      return { initialized: value, running: false };
    }, async () => {
      const response = await GET(request(`${AUTH_SESSION_COOKIE}=${token}`));
      expect(response.status).toBe(200);
      const payload = await response.json();
      expect(payload.data.assessment).toBe("INCONSISTENT_SNAPSHOT");
      expect(payload.data.coverage.inconsistentOwners).toContain("runtime-state");
    });
    expect([...registry.entries()]).toEqual(priorRegistrations);
    expect(peekRuntimeState()).toBeNull();
  });

  it("redacts values outside the owner allowlist and never issues a restart permit", () => {
    withTemporaryObserver("runtime-state", () => ({ initialized: true, running: false, accountKey: "secret", lastError: "private" }), () => {
      const runtimeRecords = readRuntimeObservations().records.filter((record) => record.owner === "runtime-state");
      expect(runtimeRecords.some((record) => record.values?.initialized === true)).toBe(true);
      expect(runtimeRecords.flatMap((record) => Object.keys(record.values ?? {}))).not.toContain("accountKey");
      expect(runtimeRecords.flatMap((record) => Object.keys(record.values ?? {}))).not.toContain("lastError");
    });
  });

  it("rejects missing and non-admin sessions without invoking login", async () => {
    expect((await GET(request())).status).toBe(401);
    const viewer = await createUser({ username: "runtime_observe_viewer", displayName: "viewer fixture", role: "viewer", password: "fixture-viewer-password" });
    const response = await GET(request(`${AUTH_SESSION_COOKIE}=${createSession(viewer.userId).token}`));
    expect(response.status).toBe(403);
  });

  it("rejects expired admin sessions", async () => {
    const admin = await createUser({ username: "runtime_observe_expired", displayName: "expired fixture", role: "admin", password: "fixture-expired-password" });
    const expired = createSession(admin.userId, Date.now() - AUTH_SESSION_TTL_MS - 1);
    expect((await GET(request(`${AUTH_SESSION_COOKIE}=${expired.token}`))).status).toBe(401);
  });

  it("uses the existing admin session read-only and returns incomplete coverage without a safe restart claim", async () => {
    const admin = await createUser({ username: "runtime_observe_admin", displayName: "admin fixture", role: "admin", password: "fixture-admin-password" });
    const token = createSession(admin.userId).token;
    const before = snapshotTree(root);
    const response = await GET(request(`${AUTH_SESSION_COOKIE}=${token}`));
    const after = snapshotTree(root);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(after).toBe(before);
    expect(payload.data.restartAuthorization).toBe("NOT_PROVIDED");
    expect(payload.data).not.toHaveProperty("safeToRestart");
    expect(payload.data.coverage.missingOwners.length).toBeGreaterThan(0);
    expect(payload.data.assessment).toBe("RUNTIME_STATE_UNKNOWN");
    expect(payload.data.runtimeInstanceId).toMatch(/^node-\d+-\d+$/);
    expect(payload.data.buildId).toBe("fixture-build-123");
    expect(JSON.stringify(payload)).not.toContain("accountKey");
    expect(JSON.stringify(payload)).not.toContain("lastError");
    expect(payload.data.arenaLivePersistedSessionState).toBe("UNKNOWN_NOT_READ");
  });

  it("does not label an internally idle fixture quiescent while persisted or external owners remain unknown", async () => {
    const admin = await createUser({ username: "runtime_observe_idle_partial", displayName: "idle fixture", role: "admin", password: "fixture-idle-password" });
    const token = createSession(admin.userId).token;
    stateGlobal.__rextoraRuntimeState = {
      running: false,
      mode: "PAPER",
      state: "대기",
      lastHeartbeat: new Date().toISOString(),
      scanCount: 0,
      scanInProgress: false,
      emergencyStopped: false,
    };
    const response = await GET(request(`${AUTH_SESSION_COOKIE}=${token}`));
    const payload = await response.json();
    expect(payload.data.assessment).toBe("RUNTIME_COVERAGE_INCOMPLETE");
    expect(payload.data.assessment).not.toBe("RUNTIME_QUIESCENCE_OBSERVED");
    expect(payload.data.coverage.unobservedRuntimeDomains).toContain("arena-live-persisted-session");
    expect(payload.data.coverage.unobservedRuntimeDomains).toContain("external-worker-processes");
  });

  it("leaves an actual scheduled fixture and execution lock unchanged during an authenticated request", async () => {
    const admin = await createUser({ username: "runtime_observe_side_effects", displayName: "side effect fixture", role: "admin", password: "fixture-side-effect-password" });
    const token = createSession(admin.userId).token;
    const priorStatus = getLiveExecutionStatus();
    releaseExecutionLock();
    expect(acquireExecutionLock()).toBe(true);
    vi.useFakeTimers();
    scheduleInterval("phase07lc-fixture-task", 60_000, () => undefined);
    const taskCountBefore = getScheduledTaskCount();
    const treeBefore = snapshotTree(root);
    const writeSpy = vi.spyOn(fs, "writeFileSync");
    const appendSpy = vi.spyOn(fs, "appendFileSync");
    const unlinkSpy = vi.spyOn(fs, "unlinkSync");
    const removeSpy = vi.spyOn(fs, "rmSync");
    const renameSpy = vi.spyOn(fs, "renameSync");
    try {
      setLiveExecutionStatus("LIVE_EXECUTING");
      const response = await GET(request(`${AUTH_SESSION_COOKIE}=${token}`));
      expect(response.status).toBe(200);
      expect(isExecutionLocked()).toBe(true);
      expect(getScheduledTaskCount()).toBe(taskCountBefore);
      expect(fs.existsSync(path.join(root, "auth-sessions.json"))).toBe(true);
      expect(snapshotTree(root)).toBe(treeBefore);
      expect(writeSpy).not.toHaveBeenCalled();
      expect(appendSpy).not.toHaveBeenCalled();
      expect(unlinkSpy).not.toHaveBeenCalled();
      expect(removeSpy).not.toHaveBeenCalled();
      expect(renameSpy).not.toHaveBeenCalled();
      expect((await response.json()).data.assessment).toBe("RUNTIME_ACTIVE");
    } finally {
      writeSpy.mockRestore();
      appendSpy.mockRestore();
      unlinkSpy.mockRestore();
      removeSpy.mockRestore();
      renameSpy.mockRestore();
      cancelScheduledTask("phase07lc-fixture-task");
      releaseExecutionLock();
      setLiveExecutionStatus(priorStatus);
      vi.useRealTimers();
    }
  });
});
