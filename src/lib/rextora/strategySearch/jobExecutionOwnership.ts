/**
 * Cross-process Strategy Search job execution ownership.
 *
 * The in-process registry prevents duplicate workers within one Node process.
 * This module adds a persisted owner lease so separate processes (e.g. a stray
 * tsx harness and the production server) cannot both write trials for one job.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { StrategySearchStoreOptions } from "./jobStore";
import { getSearchJob } from "./jobStore";
import { isValidStrategySearchJobId } from "./searchId";
import { strategySearchRoot } from "../storage/runtimePaths";
import { withAgentSessionWriteLock } from "../agent/v2/session/sessionPersistence";
import { SEARCH_EXECUTION_OWNERSHIP_LOCK } from "./executionOwnershipFence";
import {
  EXECUTION_OWNERSHIP_HEARTBEAT_MS,
  EXECUTION_OWNERSHIP_STALE_MS,
} from "./executionOwnershipTiming";

export {
  EXECUTION_OWNERSHIP_HEARTBEAT_MS,
  EXECUTION_OWNERSHIP_STALE_MS,
} from "./executionOwnershipTiming";

export const DEFAULT_SEARCH_EXECUTION_CONCURRENCY = 4;
export const MAX_SEARCH_EXECUTION_CONCURRENCY = 32;

export type JobExecutionOwnershipOutcome =
  | "acquired"
  | "idempotent_same_owner"
  | "rejected_active_owner"
  | "recovered_stale_owner";

export interface JobExecutionOwnershipRecord {
  jobId: string;
  ownerId: string;
  pid: number;
  hostname: string;
  acquiredAt: string;
  heartbeatAt: string;
  releasedAt: string | null;
  releaseReason: string | null;
  /** Exact Agent approval correlation; omitted for non-Agent execution callers. */
  agentStartCorrelation?: AgentSearchStartCorrelation;
}

export interface AgentSearchStartCorrelation {
  ownerUserId: string;
  sessionId: string;
  approvalId: string;
  operationKeyHash: string;
  requestFingerprint: string;
}

export interface StaleJobExecutionOwnershipRecovery {
  jobId: string;
  previousOwnerId: string;
  acquiredAt: string;
  heartbeatAt: string;
  recoveredAt: string;
}

export interface JobExecutionOwnershipAuditRecord {
  jobId: string;
  ownerId: string;
  event:
    | "acquired"
    | "idempotent_attach"
    | "rejected_duplicate"
    | "recovered_stale"
    | "heartbeat"
    | "released";
  at: string;
  previousOwnerId?: string | null;
  reason?: string | null;
  /** Durable clocks captured before process-loss lifecycle writes begin. */
  heartbeatAt?: string | null;
  jobUpdatedAt?: string | null;
  checkpointUpdatedAt?: string | null;
  pid: number;
  hostname: string;
  agentStartCorrelation?: AgentSearchStartCorrelation;
}

export class JobExecutionOwnershipError extends Error {
  readonly code: "ALREADY_OWNED" | "NOT_OWNER" | "INVALID" | "CAPACITY_REACHED";

  constructor(code: JobExecutionOwnershipError["code"], message: string) {
    super(message);
    this.name = "JobExecutionOwnershipError";
    this.code = code;
  }
}

const PROCESS_OWNER_ID = `owner_${process.pid}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;

function defaultRoot(): string {
  return strategySearchRoot();
}

function resolveRoot(options?: StrategySearchStoreOptions): string {
  return path.resolve(options?.rootDir ?? defaultRoot());
}

function ownersDir(root: string): string {
  return path.join(root, "owners");
}

function ownerFilePath(root: string, jobId: string): string {
  return path.join(ownersDir(root), `${jobId}.owner.json`);
}

function auditPath(root: string): string {
  return path.join(root, "execution-ownership-audit.jsonl");
}

function nowIso(): string {
  return new Date().toISOString();
}

export function createAgentSearchStartCorrelation(input: {
  jobId: string;
  ownerUserId: string;
  sessionId: string;
  approvalId: string;
  toolIdempotencyKey: string;
}): AgentSearchStartCorrelation {
  const operationKeyHash = crypto.createHash("sha256")
    .update(input.toolIdempotencyKey)
    .digest("hex");
  const requestFingerprint = crypto.createHash("sha256")
    .update(JSON.stringify([
      input.jobId,
      input.ownerUserId,
      input.sessionId,
      input.approvalId,
      operationKeyHash,
    ]))
    .digest("hex");
  return {
    ownerUserId: input.ownerUserId,
    sessionId: input.sessionId,
    approvalId: input.approvalId,
    operationKeyHash,
    requestFingerprint,
  };
}

export function sameAgentSearchStartCorrelation(
  left: AgentSearchStartCorrelation | undefined,
  right: AgentSearchStartCorrelation | undefined,
): boolean {
  return Boolean(left && right &&
    left.ownerUserId === right.ownerUserId &&
    left.sessionId === right.sessionId &&
    left.approvalId === right.approvalId &&
    left.operationKeyHash === right.operationKeyHash &&
    left.requestFingerprint === right.requestFingerprint);
}

function validAgentSearchStartCorrelation(value: unknown): value is AgentSearchStartCorrelation {
  if (!value || typeof value !== "object") return false;
  const correlation = value as Partial<AgentSearchStartCorrelation>;
  return typeof correlation.ownerUserId === "string" && Boolean(correlation.ownerUserId) &&
    typeof correlation.sessionId === "string" && Boolean(correlation.sessionId) &&
    typeof correlation.approvalId === "string" && Boolean(correlation.approvalId) &&
    typeof correlation.operationKeyHash === "string" && /^[a-f0-9]{64}$/.test(correlation.operationKeyHash) &&
    typeof correlation.requestFingerprint === "string" && /^[a-f0-9]{64}$/.test(correlation.requestFingerprint);
}

function hostname(): string {
  try {
    return os.hostname();
  } catch {
    return "unknown";
  }
}

function readOwnerRecord(
  root: string,
  jobId: string,
): JobExecutionOwnershipRecord | null {
  const state = readOwnerRecordState(root, jobId);
  return state.kind === "active" ? state.record : null;
}

type OwnerRecordState =
  | { kind: "missing" | "released" | "unreadable" }
  | { kind: "active"; record: JobExecutionOwnershipRecord };

function readOwnerRecordState(root: string, jobId: string): OwnerRecordState {
  const fp = ownerFilePath(root, jobId);
  if (!fs.existsSync(fp)) return { kind: "missing" };
  try {
    const parsed = JSON.parse(
      fs.readFileSync(fp, "utf8"),
    ) as JobExecutionOwnershipRecord;
    if (
      !parsed ||
      parsed.jobId !== jobId ||
      typeof parsed.ownerId !== "string" ||
      !parsed.ownerId ||
      !Number.isSafeInteger(parsed.pid) ||
      parsed.pid <= 0 ||
      typeof parsed.hostname !== "string" ||
      !parsed.hostname ||
      typeof parsed.acquiredAt !== "string" ||
      !Number.isFinite(Date.parse(parsed.acquiredAt)) ||
      typeof parsed.heartbeatAt !== "string" ||
      !Number.isFinite(Date.parse(parsed.heartbeatAt)) ||
      (parsed.releasedAt !== null &&
        (typeof parsed.releasedAt !== "string" || !Number.isFinite(Date.parse(parsed.releasedAt)))) ||
      (parsed.releaseReason !== null && typeof parsed.releaseReason !== "string")
    ) {
      return { kind: "unreadable" };
    }
    return parsed.releasedAt ? { kind: "released" } : { kind: "active", record: parsed };
  } catch {
    return { kind: "unreadable" };
  }
}

function writeOwnerRecord(root: string, record: JobExecutionOwnershipRecord): void {
  const dir = ownersDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const fp = ownerFilePath(root, record.jobId);
  const tmp = `${fp}.tmp`;
  const payload = JSON.stringify(record, null, 2);
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeFileSync(fd, payload, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, fp);
}

function appendOwnershipAudit(
  root: string,
  record: JobExecutionOwnershipAuditRecord,
): void {
  fs.mkdirSync(root, { recursive: true });
  fs.appendFileSync(auditPath(root), `${JSON.stringify(record)}\n`, "utf8");
}

/** Return only the latest syntactically sound ownership event for one job. */
export function getLatestJobExecutionOwnershipAuditRecord(
  jobId: string,
  options?: StrategySearchStoreOptions,
): JobExecutionOwnershipAuditRecord | null {
  const root = resolveRoot(options);
  const fp = auditPath(root);
  if (!fs.existsSync(fp)) return null;
  return withAgentSessionWriteLock(SEARCH_EXECUTION_OWNERSHIP_LOCK, () => {
    let lines: string[];
    try {
      lines = fs.readFileSync(fp, "utf8").split("\n").filter(Boolean);
    } catch {
      return null;
    }
    let latest: JobExecutionOwnershipAuditRecord | null = null;
    for (const line of lines) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        // A partial/corrupt append means we cannot prove which event is latest.
        return null;
      }
      if (!parsed || typeof parsed !== "object") return null;
      const event = parsed as Partial<JobExecutionOwnershipAuditRecord>;
      if (
        typeof event.jobId !== "string" ||
        typeof event.ownerId !== "string" ||
        typeof event.event !== "string" ||
        typeof event.at !== "string" ||
        !Number.isFinite(Date.parse(event.at)) ||
        !Number.isSafeInteger(event.pid) ||
        typeof event.hostname !== "string"
      ) return null;
      if (event.agentStartCorrelation !== undefined &&
          !validAgentSearchStartCorrelation(event.agentStartCorrelation)) return null;
      if (event.jobId === jobId) latest = event as JobExecutionOwnershipAuditRecord;
    }
    return latest;
  }, root);
}

function isHeartbeatFresh(record: JobExecutionOwnershipRecord): boolean {
  const age = Date.now() - Date.parse(record.heartbeatAt);
  return Number.isFinite(age) && age >= 0 && age <= EXECUTION_OWNERSHIP_STALE_MS;
}

export function resolveSearchExecutionConcurrencyLimit(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY?.trim();
  if (!raw) return DEFAULT_SEARCH_EXECUTION_CONCURRENCY;
  if (!/^\d+$/.test(raw)) return DEFAULT_SEARCH_EXECUTION_CONCURRENCY;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_SEARCH_EXECUTION_CONCURRENCY) {
    return DEFAULT_SEARCH_EXECUTION_CONCURRENCY;
  }
  return parsed;
}

/** Optional per-user cap; defaults to the global cap, preserving current behavior. */
export function resolveSearchExecutionPerOwnerLimit(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const globalLimit = resolveSearchExecutionConcurrencyLimit(env);
  const raw = env.REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY_PER_OWNER?.trim();
  if (!raw) return globalLimit;
  if (!/^\d+$/.test(raw)) return globalLimit;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_SEARCH_EXECUTION_CONCURRENCY) {
    return globalLimit;
  }
  return parsed;
}

function countActiveExecutionOwners(root: string, excludedJobId: string): number {
  const dir = ownersDir(root);
  if (!fs.existsSync(dir)) return 0;
  let active = 0;
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".owner.json") || name === `${excludedJobId}.owner.json`) continue;
    const jobId = name.slice(0, -".owner.json".length);
    const state = readOwnerRecordState(root, jobId);
    if (state.kind === "unreadable") {
      // An unreadable lease is treated as occupied; capacity must fail closed.
      active += 1;
    } else if (state.kind === "active" && isHeartbeatFresh(state.record)) {
      active += 1;
    }
  }
  return active;
}

function countActiveExecutionOwnersForUser(
  root: string,
  excludedJobId: string,
  ownerUserId: string,
): number {
  const dir = ownersDir(root);
  if (!fs.existsSync(dir)) return 0;
  let active = 0;
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".owner.json") || name === `${excludedJobId}.owner.json`) continue;
    try {
      const record = JSON.parse(
        fs.readFileSync(path.join(dir, name), "utf8"),
      ) as Partial<JobExecutionOwnershipRecord>;
      if (
        typeof record.jobId !== "string" ||
        typeof record.ownerId !== "string" ||
        typeof record.heartbeatAt !== "string" ||
        record.releasedAt ||
        !isHeartbeatFresh(record as JobExecutionOwnershipRecord)
      ) continue;
      const job = getSearchJob(record.jobId, { rootDir: root });
      if (job?.ownerUserId === ownerUserId) active += 1;
    } catch {
      // Unknown-owner leases still consume global capacity; do not attribute
      // them to an account without a readable persisted job owner.
    }
  }
  return active;
}

export function getProcessExecutionOwnerId(): string {
  return PROCESS_OWNER_ID;
}

export function getJobExecutionOwnership(
  jobId: string,
  options?: StrategySearchStoreOptions,
): JobExecutionOwnershipRecord | null {
  return readOwnerRecord(resolveRoot(options), jobId);
}

export function isJobExecutionOwnedOnDisk(
  jobId: string,
  options?: StrategySearchStoreOptions,
): boolean {
  const record = getJobExecutionOwnership(jobId, options);
  return record != null && isHeartbeatFresh(record);
}

export function listJobExecutionOwnershipAudits(
  options?: StrategySearchStoreOptions & { limit?: number },
): JobExecutionOwnershipAuditRecord[] {
  const root = resolveRoot(options);
  const fp = auditPath(root);
  if (!fs.existsSync(fp)) return [];
  const limit = Math.max(1, Math.min(500, options?.limit ?? 50));
  const lines = fs.readFileSync(fp, "utf8").split("\n").filter(Boolean);
  const out: JobExecutionOwnershipAuditRecord[] = [];
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i -= 1) {
    try {
      out.push(JSON.parse(lines[i]!) as JobExecutionOwnershipAuditRecord);
    } catch {
      /* skip corrupt line */
    }
  }
  return out;
}

/** Return the latest ownership event for each requested job in one audit scan. */
export function getLatestJobExecutionOwnershipAudits(
  jobIds: readonly string[],
  options?: StrategySearchStoreOptions,
): Map<string, JobExecutionOwnershipAuditRecord> {
  const wanted = new Set(jobIds);
  const latest = new Map<string, JobExecutionOwnershipAuditRecord>();
  if (wanted.size === 0) return latest;
  const fp = auditPath(resolveRoot(options));
  if (!fs.existsSync(fp)) return latest;
  const lines = fs.readFileSync(fp, "utf8").split("\n");
  for (let index = lines.length - 1; index >= 0 && latest.size < wanted.size; index -= 1) {
    const line = lines[index];
    if (!line) continue;
    try {
      const record = JSON.parse(line) as JobExecutionOwnershipAuditRecord;
      if (wanted.has(record.jobId) && !latest.has(record.jobId)) {
        latest.set(record.jobId, record);
      }
    } catch {
      // A newer malformed row may be the latest event for any unresolved job.
      // Do not fall back to an older stale-owner event and replay it as current.
      break;
    }
  }
  return latest;
}

export interface AcquireJobExecutionOwnershipResult {
  outcome: JobExecutionOwnershipOutcome;
  ownerId: string;
  record: JobExecutionOwnershipRecord;
}

/**
 * Atomically acquire execution ownership for a job.
 * Same ownerId re-entry is idempotent. Fresh foreign owners are rejected.
 * Stale foreign owners are recovered with audit evidence.
 */
export function acquireJobExecutionOwnership(
  jobId: string,
  ownerId: string = PROCESS_OWNER_ID,
  options?: StrategySearchStoreOptions,
  agentStartCorrelation?: AgentSearchStartCorrelation,
): AcquireJobExecutionOwnershipResult {
  const root = resolveRoot(options);
  return withAgentSessionWriteLock(
    SEARCH_EXECUTION_OWNERSHIP_LOCK,
    () => acquireJobExecutionOwnershipUnderLock(jobId, ownerId, root, agentStartCorrelation),
    root,
  );
}

function acquireJobExecutionOwnershipUnderLock(
  jobId: string,
  ownerId: string,
  root: string,
  agentStartCorrelation?: AgentSearchStartCorrelation,
): AcquireJobExecutionOwnershipResult {
  const existingState = readOwnerRecordState(root, jobId);
  if (existingState.kind === "unreadable") {
    throw new JobExecutionOwnershipError(
      "CAPACITY_REACHED",
      `strategy-search execution lease is unreadable; job remains unavailable: ${jobId}`,
    );
  }
  const existing = existingState.kind === "active" ? existingState.record : null;

  if (existing) {
    if (existing.ownerId === ownerId) {
      if (agentStartCorrelation &&
          !sameAgentSearchStartCorrelation(existing.agentStartCorrelation, agentStartCorrelation)) {
        throw new JobExecutionOwnershipError(
          "ALREADY_OWNED",
          `strategy-search job execution is already bound to another start operation: ${jobId}`,
        );
      }
      const refreshed: JobExecutionOwnershipRecord = {
        ...existing,
        heartbeatAt: nowIso(),
      };
      writeOwnerRecord(root, refreshed);
      appendOwnershipAudit(root, {
        jobId,
        ownerId,
        event: "idempotent_attach",
        at: refreshed.heartbeatAt,
        pid: process.pid,
        hostname: hostname(),
        ...(refreshed.agentStartCorrelation
          ? { agentStartCorrelation: refreshed.agentStartCorrelation }
          : {}),
      });
      return {
        outcome: "idempotent_same_owner",
        ownerId,
        record: refreshed,
      };
    }
    if (isHeartbeatFresh(existing)) {
      appendOwnershipAudit(root, {
        jobId,
        ownerId,
        event: "rejected_duplicate",
        at: nowIso(),
        previousOwnerId: existing.ownerId,
        reason: "active_owner",
        pid: process.pid,
        hostname: hostname(),
      });
      throw new JobExecutionOwnershipError(
        "ALREADY_OWNED",
        `strategy-search job already owned by ${existing.ownerId} (pid ${existing.pid}): ${jobId}`,
      );
    }
    appendOwnershipAudit(root, {
      jobId,
      ownerId,
      event: "recovered_stale",
      at: nowIso(),
      previousOwnerId: existing.ownerId,
      reason: "stale_heartbeat",
      pid: process.pid,
      hostname: hostname(),
    });
  }

  const activeCount = countActiveExecutionOwners(root, jobId);
  const concurrencyLimit = resolveSearchExecutionConcurrencyLimit();
  if (activeCount >= concurrencyLimit) {
    throw new JobExecutionOwnershipError(
      "CAPACITY_REACHED",
      `strategy-search execution capacity reached (${activeCount}/${concurrencyLimit}); job remains queued`,
    );
  }

  const job = isValidStrategySearchJobId(jobId)
    ? getSearchJob(jobId, { rootDir: root })
    : null;
  const ownerUserId = job?.ownerUserId?.trim() || null;
  if (ownerUserId) {
    const ownerActiveCount = countActiveExecutionOwnersForUser(root, jobId, ownerUserId);
    const ownerLimit = resolveSearchExecutionPerOwnerLimit();
    if (ownerActiveCount >= ownerLimit) {
      throw new JobExecutionOwnershipError(
        "CAPACITY_REACHED",
        `strategy-search owner capacity reached (${ownerActiveCount}/${ownerLimit}); job remains queued`,
      );
    }
  }

  const acquiredAt = nowIso();
  const record: JobExecutionOwnershipRecord = {
    jobId,
    ownerId,
    pid: process.pid,
    hostname: hostname(),
    acquiredAt,
    heartbeatAt: acquiredAt,
    releasedAt: null,
    releaseReason: null,
    ...(agentStartCorrelation ? { agentStartCorrelation } : {}),
  };
  writeOwnerRecord(root, record);
  appendOwnershipAudit(root, {
    jobId,
    ownerId,
    event: existing ? "recovered_stale" : "acquired",
    at: acquiredAt,
    previousOwnerId: existing?.ownerId ?? null,
    reason: existing ? "stale_heartbeat" : null,
    pid: process.pid,
    hostname: hostname(),
    ...(agentStartCorrelation ? { agentStartCorrelation } : {}),
  });
  return {
    outcome: existing ? "recovered_stale_owner" : "acquired",
    ownerId,
    record,
  };
}

export function touchJobExecutionOwnershipHeartbeat(
  jobId: string,
  ownerId: string = PROCESS_OWNER_ID,
  options?: StrategySearchStoreOptions,
): void {
  const root = resolveRoot(options);
  withAgentSessionWriteLock(
    SEARCH_EXECUTION_OWNERSHIP_LOCK,
    () => touchJobExecutionOwnershipHeartbeatUnderLock(jobId, ownerId, root),
    root,
  );
}

function touchJobExecutionOwnershipHeartbeatUnderLock(
  jobId: string,
  ownerId: string,
  root: string,
): void {
  const existing = readOwnerRecord(root, jobId);
  if (!existing || existing.ownerId !== ownerId) {
    throw new JobExecutionOwnershipError(
      "NOT_OWNER",
      `cannot heartbeat strategy-search ownership: ${jobId}`,
    );
  }
  const heartbeatAt = nowIso();
  writeOwnerRecord(root, { ...existing, heartbeatAt });
  appendOwnershipAudit(root, {
    jobId,
    ownerId,
    event: "heartbeat",
    at: heartbeatAt,
    pid: process.pid,
    hostname: hostname(),
    ...(existing.agentStartCorrelation
      ? { agentStartCorrelation: existing.agentStartCorrelation }
      : {}),
  });
}

export function releaseJobExecutionOwnership(
  jobId: string,
  ownerId: string = PROCESS_OWNER_ID,
  reason: string = "completed",
  options?: StrategySearchStoreOptions,
): void {
  const root = resolveRoot(options);
  withAgentSessionWriteLock(
    SEARCH_EXECUTION_OWNERSHIP_LOCK,
    () => releaseJobExecutionOwnershipUnderLock(jobId, ownerId, reason, root),
    root,
  );
}

function releaseJobExecutionOwnershipUnderLock(
  jobId: string,
  ownerId: string,
  reason: string,
  root: string,
): void {
  const existing = readOwnerRecord(root, jobId);
  if (!existing) return;
  if (existing.ownerId !== ownerId) return;

  const releasedAt = nowIso();
  const released: JobExecutionOwnershipRecord = {
    ...existing,
    releasedAt,
    releaseReason: reason,
    heartbeatAt: releasedAt,
  };
  writeOwnerRecord(root, released);
  appendOwnershipAudit(root, {
    jobId,
    ownerId,
    event: "released",
    at: releasedAt,
    reason,
    pid: process.pid,
    hostname: hostname(),
    ...(released.agentStartCorrelation
      ? { agentStartCorrelation: released.agentStartCorrelation }
      : {}),
  });
  const fp = ownerFilePath(root, jobId);
  try {
    fs.unlinkSync(fp);
  } catch {
    /* best-effort — released record remains in audit only */
  }
}

/**
 * Remove stale owner leases and retain their last durable heartbeat boundary.
 * The heartbeat is authoritative evidence that the previous worker was alive
 * through that timestamp; callers may conservatively advance it to a later
 * persisted checkpoint mutation, but must never backdate it.
 */
export function recoverStaleJobExecutionOwnershipDetailed(
  options?: StrategySearchStoreOptions,
): StaleJobExecutionOwnershipRecovery[] {
  const root = resolveRoot(options);
  return withAgentSessionWriteLock(
    SEARCH_EXECUTION_OWNERSHIP_LOCK,
    () => recoverStaleJobExecutionOwnershipDetailedUnderLock(root),
    root,
  );
}

function recoverStaleJobExecutionOwnershipDetailedUnderLock(
  root: string,
): StaleJobExecutionOwnershipRecovery[] {
  const dir = ownersDir(root);
  if (!fs.existsSync(dir)) return [];
  const recovered: StaleJobExecutionOwnershipRecovery[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".owner.json")) continue;
    const jobId = name.slice(0, -".owner.json".length);
    const record = readOwnerRecord(root, jobId);
    if (!record) continue;
    if (isHeartbeatFresh(record)) continue;
    const recoveredAt = nowIso();
    const job = getSearchJob(jobId, { rootDir: root });
    appendOwnershipAudit(root, {
      jobId,
      ownerId: getProcessExecutionOwnerId(),
      event: "recovered_stale",
      at: recoveredAt,
      previousOwnerId: record.ownerId,
      reason: "startup_stale_sweep",
      heartbeatAt: record.heartbeatAt,
      jobUpdatedAt: job?.updatedAt ?? null,
      checkpointUpdatedAt: job?.checkpoint.updatedAt ?? null,
      pid: process.pid,
      hostname: hostname(),
    });
    try {
      fs.unlinkSync(ownerFilePath(root, jobId));
    } catch {
      /* ignore */
    }
    recovered.push({
      jobId,
      previousOwnerId: record.ownerId,
      acquiredAt: record.acquiredAt,
      heartbeatAt: record.heartbeatAt,
      recoveredAt,
    });
  }
  return recovered;
}

/** Backward-compatible ID-only stale-lease cleanup API. */
export function recoverStaleJobExecutionOwnership(
  options?: StrategySearchStoreOptions,
): string[] {
  return recoverStaleJobExecutionOwnershipDetailed(options).map(
    (row) => row.jobId,
  );
}

export function resetJobExecutionOwnershipForTests(
  options?: StrategySearchStoreOptions,
): void {
  const root = resolveRoot(options);
  const dir = ownersDir(root);
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    if (name.endsWith(".owner.json")) {
      try {
        fs.unlinkSync(path.join(dir, name));
      } catch {
        /* ignore */
      }
    }
  }
  const fp = auditPath(root);
  if (fs.existsSync(fp)) {
    try {
      fs.unlinkSync(fp);
    } catch {
      /* ignore */
    }
  }
}
