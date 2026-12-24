import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { rextoraDataRoot } from "./storage/runtimePaths";

/**
 * PHASE 08-C hardened durable, cross-process fail-closed maintenance coordination.
 *
 * Implements D1–D6 (PHASE 08-B) plus D7–D10 (PHASE 08-C):
 * - D7: Explicit inflight registry initialization marker distinguishes an
 *       intentionally empty registry from a missing, unreadable, corrupt, or
 *       truncated (bounds-exceeded) registry. All anomalies fail closed
 *       (`quiescent = false`, `admittedWorkDrained = false`).
 * - D8: `trackMaintenanceSafeWork()` NEVER throws on coordination filesystem
 *       failure so protective handlers, `serverTpSlManager`, `close`/`stop`, and
 *       existing Arena sessions continue safely while marking degraded
 *       observability (`trackingDegraded = true`, `safeOperatingTransition = false`).
 *       Risk-increasing admission remains strictly fail-closed.
 * - D9: `getCrossProcessDrainStatus()` acquires the shared coordination lock and
 *       separately reports `admissionBlocked`, `admittedWorkDrained`,
 *       `protectiveWorkActive`, `registryIntegrity`, `trackingDegraded`,
 *       `processCoverage`, and `safeOperatingTransition: false`.
 * - D10: Each invocation (including nested/async scopes) owns a unique UUID
 *        lease token so inner completion never releases an outer lease prematurely;
 *        lease reads/enumerations are strictly bounded and `O_NOFOLLOW`-guarded.
 */

export type MaintenanceGateReason =
  | "MAINTENANCE_GATE_ACTIVE"
  | "MAINTENANCE_COORDINATION_UNAVAILABLE"
  | "MAINTENANCE_COORDINATION_CORRUPT"
  | "MAINTENANCE_COORDINATION_STALE"
  | "MAINTENANCE_COORDINATION_MISSING_AFTER_INIT"
  | "MAINTENANCE_COORDINATION_BUSY";

export type MaintenanceGateState = {
  version: 1;
  active: boolean;
  reason: string | null;
  updatedAt: string;
  updatedBy: string | null;
  pid: number;
  nonce: string;
};

export type MaintenanceAdmissionDecision =
  | { allowed: true; state: "open"; gate: MaintenanceGateState | null }
  | {
      allowed: false;
      code: MaintenanceGateReason;
      message: string;
      state: "maintenance" | "unavailable" | "corrupt" | "stale" | "missing_after_init" | "busy";
    };

export type CrossProcessLeaseRecord = {
  version: 1;
  owner: string;
  workId: string;
  operationId: string;
  parentOperationId?: string | null;
  kind: "risk_increasing" | "maintenance_safe";
  pid: number;
  startedAt: string;
};

export type LeaseHealthStatus = "ACTIVE" | "CRASHED_ORPHAN_UNVERIFIED" | "CORRUPT_UNVERIFIED";

export type RegistryIntegrityState =
  | "INTACT"
  | "UNINITIALIZED"
  | "MISSING"
  | "UNREADABLE"
  | "CORRUPT"
  | "TRUNCATED";

export type CrossProcessDrainStatus = {
  gate: MaintenanceAdmissionDecision;
  activeCount: number;
  riskIncreasingActiveCount: number;
  protectiveWorkCount: number;
  protectiveWorkActive: boolean;
  crashedOrphanCount: number;
  corruptLeaseCount: number;
  admissionBlocked: boolean;
  admittedWorkDrained: boolean;
  registryIntegrity: RegistryIntegrityState;
  registryTruncated: boolean;
  trackingDegraded: boolean;
  trackingDegradedReason: string | null;
  processCoverage: {
    trackedPids: number[];
    coversLegacyUnpatchedProcesses: false;
  };
  byOwner: Record<string, number>;
  leases: Array<{
    file: string;
    status: LeaseHealthStatus;
    kind: "risk_increasing" | "maintenance_safe" | null;
    owner: string | null;
    workId: string | null;
    operationId: string | null;
    parentOperationId: string | null;
    pid: number | null;
    startedAt: string | null;
  }>;
  quiescent: boolean;
  safeOperatingTransition: false;
  autoResumeRealTrading: false;
};

export class MaintenanceGateBlockedError extends Error {
  readonly code: MaintenanceGateReason;
  constructor(code: MaintenanceGateReason, message: string) {
    super(message);
    this.name = "MaintenanceGateBlockedError";
    this.code = code;
  }
}

export type AdmittedWorkHandle =
  | {
      allowed: true;
      operationId: string;
      leasePath: string;
      finish: () => void;
    }
  | {
      allowed: false;
      code: MaintenanceGateReason;
      message: string;
      state: "maintenance" | "unavailable" | "corrupt" | "stale" | "missing_after_init" | "busy";
    };

export type MaintenanceSafeWorkHandle = {
  operationId: string;
  leasePath: string | null;
  degraded: boolean;
  degradedReason: string | null;
  finish: () => void;
};

const GATE_FILENAME = "runtime-maintenance-gate.json";
const INIT_MARKER_FILENAME = "runtime-maintenance-initialized.marker";
const INFLIGHT_INIT_MARKER_FILENAME = "runtime-maintenance-inflight-initialized.marker";
const DEGRADED_MARKER_FILENAME = "runtime-maintenance-tracking-degraded.json";
const LOCK_DIRNAME = "runtime-maintenance-coordination.lock";
const INFLIGHT_DIRNAME = "runtime-maintenance-inflight";
const MAX_GATE_FILE_BYTES = 64 * 1024;
export const MAX_INFLIGHT_ENTRIES = 1000;
export const MAX_LEASE_FILE_BYTES = 16 * 1024;
const DEFAULT_MAX_AGE_MS = 24 * 60 * 60_000;
const DEFAULT_LOCK_TIMEOUT_MS = 2_000;

// In-process degraded tracking observability (D8) keyed by resolved root path
const degradedRoots = new Map<string, { count: number; lastReason: string; lastAt: string }>();

function markRootTrackingDegraded(root: string, reason: string): void {
  const prev = degradedRoots.get(root);
  const entry = { count: (prev?.count ?? 0) + 1, lastReason: reason, lastAt: new Date().toISOString() };
  degradedRoots.set(root, entry);
  try {
    const markerPath = path.join(root, DEGRADED_MARKER_FILENAME);
    const tmp = `${markerPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, pid: process.pid, ...entry }) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, markerPath);
  } catch {
    // Best-effort only — D8 forbids throwing from degraded observability persistence.
  }
}

export function resetTrackingDegradedForTests(rootDir?: string): void {
  if (rootDir) degradedRoots.delete(path.resolve(rootDir));
  else degradedRoots.clear();
}

export function resolveMaintenancePaths(rootDir?: string) {
  const root = path.resolve(rootDir ?? rextoraDataRoot());
  return {
    root,
    gateFile: path.join(root, GATE_FILENAME),
    initMarker: path.join(root, INIT_MARKER_FILENAME),
    inflightInitMarker: path.join(root, INFLIGHT_INIT_MARKER_FILENAME),
    degradedMarker: path.join(root, DEGRADED_MARKER_FILENAME),
    lockDir: path.join(root, LOCK_DIRNAME),
    inflightDir: path.join(root, INFLIGHT_DIRNAME),
  };
}

function safeOwnerSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48) || "unknown";
}

function sleepSync(ms: number): void {
  const buf = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(buf), 0, 0, ms);
}

function writeAtomicMarker(markerPath: string): void {
  if (fs.existsSync(markerPath)) return;
  const tmp = `${markerPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ initializedAt: new Date().toISOString(), version: 1, pid: process.pid }) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, markerPath);
}

function readFileBoundedNoFollow(filePath: string, maxBytes: number): { ok: true; text: string } | { ok: false; code: string } {
  let fd: number | undefined;
  try {
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
    fd = fs.openSync(filePath, flags);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return { ok: false, code: "NOT_REGULAR_FILE" };
    if (stat.size > maxBytes) return { ok: false, code: "FILE_TOO_LARGE" };
    const buf = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buf.length) {
      const n = fs.readSync(fd, buf, offset, buf.length - offset, null);
      if (n === 0) break;
      offset += n;
    }
    return { ok: true, text: buf.subarray(0, offset).toString("utf8") };
  } catch (err) {
    return { ok: false, code: (err as NodeJS.ErrnoException).code ?? "READ_ERROR" };
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function withCoordinationLock<T>(
  rootDir: string | undefined,
  fn: (paths: ReturnType<typeof resolveMaintenancePaths>) => T,
  timeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
): { ok: true; value: T } | { ok: false; code: "MAINTENANCE_COORDINATION_BUSY" | "MAINTENANCE_COORDINATION_UNAVAILABLE"; message: string } {
  const paths = resolveMaintenancePaths(rootDir);
  try {
    fs.mkdirSync(paths.root, { recursive: true, mode: 0o700 });
  } catch {
    return {
      ok: false,
      code: "MAINTENANCE_COORDINATION_UNAVAILABLE",
      message: "Maintenance coordination root directory cannot be prepared.",
    };
  }
  const deadline = Date.now() + timeoutMs;
  let acquired = false;
  while (Date.now() <= deadline) {
    try {
      fs.mkdirSync(paths.lockDir, { mode: 0o700 });
      acquired = true;
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") {
        return {
          ok: false,
          code: "MAINTENANCE_COORDINATION_UNAVAILABLE",
          message: `Maintenance coordination lock failed (${code ?? "unknown"}).`,
        };
      }
      sleepSync(5);
    }
  }
  if (!acquired) {
    return {
      ok: false,
      code: "MAINTENANCE_COORDINATION_BUSY",
      message: "Maintenance coordination lock timed out; failing closed without clearing existing lock.",
    };
  }
  try {
    return { ok: true, value: fn(paths) };
  } finally {
    try {
      fs.rmdirSync(paths.lockDir);
    } catch {
      // Do not escalate or force-delete unexpected contents.
    }
  }
}

function isValidState(value: unknown): value is MaintenanceGateState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    v.version === 1 &&
    typeof v.active === "boolean" &&
    (v.reason === null || typeof v.reason === "string") &&
    typeof v.updatedAt === "string" &&
    Number.isFinite(Date.parse(v.updatedAt)) &&
    (v.updatedBy === null || typeof v.updatedBy === "string") &&
    typeof v.pid === "number" &&
    Number.isSafeInteger(v.pid) &&
    typeof v.nonce === "string" &&
    v.nonce.length > 0
  );
}

function readGateStateUnlocked(
  entrypoint: string,
  paths: ReturnType<typeof resolveMaintenancePaths>,
  maxActiveAgeMs = DEFAULT_MAX_AGE_MS,
): MaintenanceAdmissionDecision {
  const read = readFileBoundedNoFollow(paths.gateFile, MAX_GATE_FILE_BYTES);
  if (!read.ok) {
    if (read.code === "ENOENT") {
      if (fs.existsSync(paths.initMarker)) {
        return {
          allowed: false,
          code: "MAINTENANCE_COORDINATION_MISSING_AFTER_INIT",
          state: "missing_after_init",
          message: `[${entrypoint}] Maintenance gate file missing after initialization; failing closed.`,
        };
      }
      return { allowed: true, state: "open", gate: null };
    }
    if (read.code === "ELOOP" || read.code === "NOT_REGULAR_FILE" || read.code === "FILE_TOO_LARGE") {
      return {
        allowed: false,
        code: "MAINTENANCE_COORDINATION_CORRUPT",
        state: "corrupt",
        message: `[${entrypoint}] Maintenance gate file corrupted, oversized, or symlinked; blocking conservatively.`,
      };
    }
    return {
      allowed: false,
      code: "MAINTENANCE_COORDINATION_UNAVAILABLE",
      state: "unavailable",
      message: `[${entrypoint}] Maintenance gate state unreadable; blocking conservatively.`,
    };
  }
  try {
    const parsed: unknown = JSON.parse(read.text);
    if (!isValidState(parsed)) {
      return {
        allowed: false,
        code: "MAINTENANCE_COORDINATION_CORRUPT",
        state: "corrupt",
        message: `[${entrypoint}] Maintenance gate schema invalid; blocking conservatively.`,
      };
    }
    if (!parsed.active) {
      return { allowed: true, state: "open", gate: parsed };
    }
    const age = Date.now() - Date.parse(parsed.updatedAt);
    if (age < -5_000 || age > maxActiveAgeMs) {
      return {
        allowed: false,
        code: "MAINTENANCE_COORDINATION_STALE",
        state: "stale",
        message: `[${entrypoint}] Active maintenance state stale or clock-skewed; remaining blocked.`,
      };
    }
    return {
      allowed: false,
      code: "MAINTENANCE_GATE_ACTIVE",
      state: "maintenance",
      message: `[${entrypoint}] Blocked during active maintenance window${parsed.reason ? `: ${parsed.reason}` : ""}.`,
    };
  } catch {
    return {
      allowed: false,
      code: "MAINTENANCE_COORDINATION_CORRUPT",
      state: "corrupt",
      message: `[${entrypoint}] Maintenance gate JSON invalid; blocking conservatively.`,
    };
  }
}

export function checkNewExecutionAdmission(
  entrypoint: string,
  options?: { rootDir?: string; maxActiveAgeMs?: number },
): MaintenanceAdmissionDecision {
  return readGateStateUnlocked(entrypoint, resolveMaintenancePaths(options?.rootDir), options?.maxActiveAgeMs);
}

function writeLeaseFile(
  paths: ReturnType<typeof resolveMaintenancePaths>,
  owner: string,
  workId: string,
  kind: "risk_increasing" | "maintenance_safe",
  parentOperationId?: string | null,
): { operationId: string; leasePath: string; finish: () => void } {
  fs.mkdirSync(paths.inflightDir, { recursive: true, mode: 0o700 });
  writeAtomicMarker(paths.inflightInitMarker);
  const operationId = crypto.randomUUID();
  const safeOwner = safeOwnerSegment(owner);
  const leasePath = path.join(paths.inflightDir, `${safeOwner}__${operationId}.json`);
  const tmpPath = `${leasePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  const record: CrossProcessLeaseRecord = {
    version: 1,
    owner,
    workId,
    operationId,
    parentOperationId: parentOperationId ?? null,
    kind,
    pid: process.pid,
    startedAt: new Date().toISOString(),
  };
  fs.writeFileSync(tmpPath, JSON.stringify(record) + "\n", { mode: 0o600 });
  fs.renameSync(tmpPath, leasePath);
  let finished = false;
  return {
    operationId,
    leasePath,
    finish() {
      if (finished) return;
      finished = true;
      try {
        fs.unlinkSync(leasePath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code && code !== "ENOENT") {
          markRootTrackingDegraded(paths.root, `lease_unlink_${code}`);
        }
      }
    },
  };
}

/**
 * D1/D2/D3/D10: Linearized atomic check-and-register under shared directory lock.
 * Always fails closed on coordination FS errors. Every call (including nested calls)
 * gets a unique UUID operationId so inner finish() never releases an outer lease.
 */
export function admitAndTrackExecution(
  owner: string,
  workId: string,
  options?: { rootDir?: string; maxActiveAgeMs?: number; lockTimeoutMs?: number; parentOperationId?: string | null },
): AdmittedWorkHandle {
  const locked = withCoordinationLock(
    options?.rootDir,
    (paths) => {
      const decision = readGateStateUnlocked(`${owner}:${workId}`, paths, options?.maxActiveAgeMs);
      if (!decision.allowed) return decision;
      try {
        const lease = writeLeaseFile(paths, owner, workId, "risk_increasing", options?.parentOperationId);
        return { allowed: true as const, ...lease };
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? "WRITE_ERROR";
        markRootTrackingDegraded(paths.root, `risk_lease_write_${code}`);
        return {
          allowed: false as const,
          code: "MAINTENANCE_COORDINATION_UNAVAILABLE" as const,
          state: "unavailable" as const,
          message: `[${owner}:${workId}] In-flight lease registration failed (${code}); failing closed.`,
        };
      }
    },
    options?.lockTimeoutMs,
  );
  if (!locked.ok) {
    return {
      allowed: false,
      code: locked.code,
      state: locked.code === "MAINTENANCE_COORDINATION_BUSY" ? "busy" : "unavailable",
      message: locked.message,
    };
  }
  return locked.value;
}

/**
 * D8: Track protective, risk-reducing, or existing-session Arena maintenance work.
 * NEVER throws on coordination filesystem failure; degrades observability instead so
 * protective / existing-session responsibilities continue uninterrupted.
 */
export function trackMaintenanceSafeWork(
  owner: string,
  workId: string,
  options?: { rootDir?: string; parentOperationId?: string | null },
): MaintenanceSafeWorkHandle {
  const paths = resolveMaintenancePaths(options?.rootDir);
  try {
    fs.mkdirSync(paths.root, { recursive: true, mode: 0o700 });
    const lease = writeLeaseFile(paths, owner, workId, "maintenance_safe", options?.parentOperationId);
    return {
      operationId: lease.operationId,
      leasePath: lease.leasePath,
      degraded: false,
      degradedReason: null,
      finish: lease.finish,
    };
  } catch (err) {
    const reason = (err as NodeJS.ErrnoException).code ?? "COORDINATION_WRITE_FAILED";
    markRootTrackingDegraded(paths.root, `protective_track_${reason}`);
    const operationId = crypto.randomUUID();
    let finished = false;
    return {
      operationId,
      leasePath: null,
      degraded: true,
      degradedReason: reason,
      finish() {
        if (finished) return;
        finished = true;
      },
    };
  }
}

/**
 * D10 helper: Execute async work with guaranteed finally cleanup and unique lease scope.
 */
export async function withMaintenanceSafeWork<T>(
  owner: string,
  workId: string,
  fn: (handle: MaintenanceSafeWorkHandle) => Promise<T> | T,
  options?: { rootDir?: string; parentOperationId?: string | null },
): Promise<T> {
  const handle = trackMaintenanceSafeWork(owner, workId, options);
  try {
    return await fn(handle);
  } finally {
    handle.finish();
  }
}

export async function withAdmittedExecution<T>(
  owner: string,
  workId: string,
  fn: (operationId: string) => Promise<T> | T,
  options?: { rootDir?: string; maxActiveAgeMs?: number; lockTimeoutMs?: number; parentOperationId?: string | null },
): Promise<T> {
  const handle = admitAndTrackExecution(owner, workId, options);
  if (!handle.allowed) {
    throw new MaintenanceGateBlockedError(handle.code, handle.message);
  }
  try {
    return await fn(handle.operationId);
  } finally {
    handle.finish();
  }
}

export function setMaintenanceGate(input: {
  active: boolean;
  reason?: string | null;
  updatedBy?: string | null;
  rootDir?: string;
  lockTimeoutMs?: number;
}): MaintenanceGateState {
  const locked = withCoordinationLock(
    input.rootDir,
    (paths) => {
      const state: MaintenanceGateState = {
        version: 1,
        active: input.active,
        reason: input.reason ?? null,
        updatedAt: new Date().toISOString(),
        updatedBy: input.updatedBy ?? null,
        pid: process.pid,
        nonce: crypto.randomBytes(12).toString("hex"),
      };
      // Write durable init markers + inflight dir BEFORE gate file so later deletion fails closed (D7).
      writeAtomicMarker(paths.initMarker);
      fs.mkdirSync(paths.inflightDir, { recursive: true, mode: 0o700 });
      writeAtomicMarker(paths.inflightInitMarker);
      const tmp = `${paths.gateFile}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
      fs.renameSync(tmp, paths.gateFile);
      return state;
    },
    input.lockTimeoutMs,
  );
  if (!locked.ok) {
    throw new MaintenanceGateBlockedError(locked.code, locked.message);
  }
  return locked.value;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * D7/D9/D10: Lock-synchronized cross-process drain inspection with bounded reads,
 * explicit registry integrity status, and separated transition flags.
 * NEVER auto-grants operating restart (`safeOperatingTransition: false`).
 */
export function getCrossProcessDrainStatus(options?: {
  rootDir?: string;
  lockTimeoutMs?: number;
  maxEntries?: number;
}): CrossProcessDrainStatus {
  const paths = resolveMaintenancePaths(options?.rootDir);
  const maxEntries = options?.maxEntries ?? MAX_INFLIGHT_ENTRIES;

  const baseDegraded = degradedRoots.get(paths.root);
  const persistedDegraded = fs.existsSync(paths.degradedMarker);
  let trackingDegraded = Boolean(baseDegraded) || persistedDegraded;
  let trackingDegradedReason: string | null = baseDegraded?.lastReason ?? (persistedDegraded ? "persisted_degraded_marker" : null);

  const locked = withCoordinationLock(
    options?.rootDir,
    (p) => {
      const gate = readGateStateUnlocked("drain-status", p);
      const leases: CrossProcessDrainStatus["leases"] = [];
      const byOwner: Record<string, number> = {};
      const trackedPids = new Set<number>();
      let activeCount = 0;
      let riskIncreasingActiveCount = 0;
      let protectiveWorkCount = 0;
      let crashedOrphanCount = 0;
      let corruptLeaseCount = 0;
      let registryTruncated = false;

      const initialized = fs.existsSync(p.initMarker) || fs.existsSync(p.inflightInitMarker);
      let registryIntegrity: RegistryIntegrityState = initialized ? "INTACT" : "UNINITIALIZED";

      let inflightExists = false;
      try {
        const st = fs.lstatSync(p.inflightDir);
        inflightExists = st.isDirectory() && !st.isSymbolicLink();
        if (!inflightExists) {
          registryIntegrity = "CORRUPT";
        }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
          registryIntegrity = initialized ? "MISSING" : "UNINITIALIZED";
        } else {
          registryIntegrity = "UNREADABLE";
        }
      }

      if (inflightExists) {
        let entries: string[] = [];
        try {
          entries = fs.readdirSync(p.inflightDir);
        } catch {
          registryIntegrity = "UNREADABLE";
        }
        if (registryIntegrity !== "UNREADABLE") {
          const jsonFiles = entries.filter((f) => f.endsWith(".json")).sort();
          if (jsonFiles.length > maxEntries) {
            registryTruncated = true;
            registryIntegrity = "TRUNCATED";
          }
          const slice = jsonFiles.slice(0, maxEntries);
          for (const file of slice) {
            const full = path.join(p.inflightDir, file);
            const read = readFileBoundedNoFollow(full, MAX_LEASE_FILE_BYTES);
            if (!read.ok) {
              if (read.code === "FILE_TOO_LARGE") {
                registryTruncated = true;
                registryIntegrity = "TRUNCATED";
              } else {
                registryIntegrity = registryIntegrity === "TRUNCATED" ? "TRUNCATED" : "CORRUPT";
              }
              corruptLeaseCount += 1;
              leases.push({
                file, status: "CORRUPT_UNVERIFIED", kind: null,
                owner: null, workId: null, operationId: null, parentOperationId: null,
                pid: null, startedAt: null,
              });
              continue;
            }
            try {
              const rec = JSON.parse(read.text) as Partial<CrossProcessLeaseRecord>;
              if (
                rec.version !== 1 ||
                typeof rec.owner !== "string" ||
                typeof rec.workId !== "string" ||
                typeof rec.operationId !== "string" ||
                (rec.kind !== "risk_increasing" && rec.kind !== "maintenance_safe") ||
                typeof rec.pid !== "number" ||
                !Number.isSafeInteger(rec.pid)
              ) {
                corruptLeaseCount += 1;
                registryIntegrity = registryIntegrity === "TRUNCATED" ? "TRUNCATED" : "CORRUPT";
                leases.push({
                  file, status: "CORRUPT_UNVERIFIED", kind: null,
                  owner: null, workId: null, operationId: null, parentOperationId: null,
                  pid: null, startedAt: null,
                });
                continue;
              }
              trackedPids.add(rec.pid);
              const alive = isPidAlive(rec.pid);
              if (alive) {
                activeCount += 1;
                if (rec.kind === "risk_increasing") riskIncreasingActiveCount += 1;
                else protectiveWorkCount += 1;
                byOwner[rec.owner] = (byOwner[rec.owner] ?? 0) + 1;
                leases.push({
                  file, status: "ACTIVE", kind: rec.kind,
                  owner: rec.owner, workId: rec.workId, operationId: rec.operationId,
                  parentOperationId: rec.parentOperationId ?? null,
                  pid: rec.pid, startedAt: rec.startedAt ?? null,
                });
              } else {
                crashedOrphanCount += 1;
                byOwner[rec.owner] = (byOwner[rec.owner] ?? 0) + 1;
                leases.push({
                  file, status: "CRASHED_ORPHAN_UNVERIFIED", kind: rec.kind,
                  owner: rec.owner, workId: rec.workId, operationId: rec.operationId,
                  parentOperationId: rec.parentOperationId ?? null,
                  pid: rec.pid, startedAt: rec.startedAt ?? null,
                });
              }
            } catch {
              corruptLeaseCount += 1;
              registryIntegrity = registryIntegrity === "TRUNCATED" ? "TRUNCATED" : "CORRUPT";
              leases.push({
                file, status: "CORRUPT_UNVERIFIED", kind: null,
                owner: null, workId: null, operationId: null, parentOperationId: null,
                pid: null, startedAt: null,
              });
            }
          }
          if (initialized && registryIntegrity === "INTACT" && corruptLeaseCount === 0 && !registryTruncated) {
            registryIntegrity = "INTACT";
          }
        }
      }

      const admissionBlocked = !gate.allowed;
      const registryHealthy = registryIntegrity === "INTACT" || (!initialized && registryIntegrity === "UNINITIALIZED");
      const admittedWorkDrained =
        registryHealthy &&
        !registryTruncated &&
        !trackingDegraded &&
        riskIncreasingActiveCount === 0 &&
        crashedOrphanCount === 0 &&
        corruptLeaseCount === 0;
      const protectiveWorkActive = protectiveWorkCount > 0;
      const quiescent =
        admissionBlocked &&
        gate.state === "maintenance" &&
        admittedWorkDrained &&
        !protectiveWorkActive;

      return {
        gate,
        activeCount,
        riskIncreasingActiveCount,
        protectiveWorkCount,
        protectiveWorkActive,
        crashedOrphanCount,
        corruptLeaseCount,
        admissionBlocked,
        admittedWorkDrained,
        registryIntegrity,
        registryTruncated,
        trackingDegraded,
        trackingDegradedReason,
        processCoverage: {
          trackedPids: [...trackedPids].sort((a, b) => a - b),
          coversLegacyUnpatchedProcesses: false as const,
        },
        byOwner,
        leases,
        quiescent,
        safeOperatingTransition: false as const,
        autoResumeRealTrading: false as const,
      };
    },
    options?.lockTimeoutMs,
  );

  if (!locked.ok) {
    trackingDegraded = true;
    trackingDegradedReason = locked.code;
    return {
      gate: {
        allowed: false,
        code: locked.code,
        state: locked.code === "MAINTENANCE_COORDINATION_BUSY" ? "busy" : "unavailable",
        message: locked.message,
      },
      activeCount: 0,
      riskIncreasingActiveCount: 0,
      protectiveWorkCount: 0,
      protectiveWorkActive: false,
      crashedOrphanCount: 0,
      corruptLeaseCount: 0,
      admissionBlocked: true,
      admittedWorkDrained: false,
      registryIntegrity: "UNREADABLE",
      registryTruncated: false,
      trackingDegraded,
      trackingDegradedReason,
      processCoverage: { trackedPids: [], coversLegacyUnpatchedProcesses: false },
      byOwner: {},
      leases: [],
      quiescent: false,
      safeOperatingTransition: false,
      autoResumeRealTrading: false,
    };
  }
  return locked.value;
}
