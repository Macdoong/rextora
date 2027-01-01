import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BacktestConfig } from "./backtestTypes";
import type { BacktestCandleSnapshot } from "./backtestRunner";
import { getSavedBacktest, withBacktestStoreTransaction } from "./backtestStore";
import { resolveChartEvidence } from "./chartEvidenceStore";
import { normalizeOwnerUserId } from "../auth/searchResourceAccess";
import { assertTestStoreIsNotProduction } from "../storage/testStoreGuard";
import { recoverAtomicJsonFile, writeAtomicJsonFile } from "../storage/atomicJsonWrite";

export type BacktestExecutionJobStatus = "queued" | "running" | "cancel_requested" | "finalizing" | "interrupted" | "completed" | "failed" | "cancelled";

export interface BacktestExecutionJob {
  version: 1;
  id: string;
  ownerUserId: string;
  status: BacktestExecutionJobStatus;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  attemptCount: number;
  workerPid: number | null;
  workerHostId: string | null;
  strategyId: string;
  strategyHash: string;
  config: BacktestConfig;
  /** Opaque owner-scoped idempotency correlation; never the raw client key. */
  idempotencyRef: string;
  /** Opaque correlation used only to reconcile a saved execution after a crash. */
  agentExecutionRef: string;
  requestHash: string;
  snapshots: Record<string, { sha256: string; candleCount: number }>;
  savedRunId: string | null;
  errorCode: string | null;
  errorDetail: string | null;
}

export class BacktestExecutionJobError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "BacktestExecutionJobError";
    this.code = code;
  }
}

const MAX_ATTEMPTS_PER_JOB = 3;
const MAX_CONCURRENT_JOBS_PER_OWNER = 1;
const DEFAULT_MAX_PENDING_JOBS_PER_OWNER = 5;
const MAX_CONFIGURED_PENDING_JOBS_PER_OWNER = 100;
const OWNER_CONCURRENCY_ACTIVE_STATES = new Set<BacktestExecutionJobStatus>([
  "running",
  "cancel_requested",
  "finalizing",
]);
const OWNER_PENDING_STATES = new Set<BacktestExecutionJobStatus>([
  "queued",
  "running",
  "cancel_requested",
  "finalizing",
  "interrupted",
]);

function maxPendingJobsPerOwner(): number {
  const configured = Number(process.env.REXTORA_BACKTEST_MAX_PENDING_PER_OWNER);
  if (!Number.isSafeInteger(configured) || configured < 1) {
    return DEFAULT_MAX_PENDING_JOBS_PER_OWNER;
  }
  return Math.min(configured, MAX_CONFIGURED_PENDING_JOBS_PER_OWNER);
}

function workerHostId(): string {
  return process.env.REXTORA_BACKTEST_WORKER_HOST_ID?.trim() || os.hostname();
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function jobsDir(root: string): string {
  return path.join(root, "execution-jobs");
}

function jobPath(root: string, id: string): string {
  if (!/^btx_[a-z0-9]+_[a-f0-9]{12}$/.test(id)) {
    throw new BacktestExecutionJobError("INVALID_JOB_ID", "Invalid Backtest job ID");
  }
  return path.join(jobsDir(root), `${id}.json`);
}

function snapshotPath(root: string, jobId: string, symbol: string): string {
  if (!/^[A-Z0-9]{2,20}$/.test(symbol)) {
    throw new BacktestExecutionJobError("INVALID_SYMBOL", "Invalid Backtest snapshot symbol");
  }
  return path.join(jobsDir(root), jobId, "inputs", `${symbol}.json`);
}

function readJobFile(root: string, id: string): BacktestExecutionJob | null {
  const file = jobPath(root, id);
  recoverAtomicJsonFile(file);
  if (!fs.existsSync(file)) return null;
  const value = JSON.parse(fs.readFileSync(file, "utf8")) as BacktestExecutionJob;
  if (
    value.version !== 1 || value.id !== id || !value.ownerUserId ||
    !Array.isArray(value.config?.symbols) || !value.snapshots ||
    typeof value.idempotencyRef !== "string" || typeof value.requestHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.agentExecutionRef)
  ) {
    throw new BacktestExecutionJobError("JOB_RECORD_INVALID", "Persisted Backtest job is invalid");
  }
  return { ...value, workerHostId: typeof value.workerHostId === "string" ? value.workerHostId : null };
}

function writeJob(root: string, job: BacktestExecutionJob): void {
  const target = jobPath(root, job.id);
  assertTestStoreIsNotProduction(target);
  writeAtomicJsonFile(target, JSON.stringify(job, null, 2));
}

function requireOwnedJob(root: string, id: string, ownerUserId: string): BacktestExecutionJob {
  const job = readJobFile(root, id);
  if (!job || job.ownerUserId !== ownerUserId) {
    throw new BacktestExecutionJobError("NOT_FOUND", "Backtest job was not found");
  }
  return job;
}

function normalizeConfig(config: BacktestConfig): BacktestConfig {
  if (
    !config.strategyId.trim() || !config.timeframe.trim() ||
    !Number.isFinite(config.fromOpenTime) || !Number.isFinite(config.toOpenTime) ||
    config.fromOpenTime! >= config.toOpenTime! || !Array.isArray(config.symbols) ||
    config.symbols.length === 0
  ) {
    throw new BacktestExecutionJobError(
      "UNFROZEN_BACKTEST_CONFIG",
      "Durable Backtest jobs require explicit dates, strategy, timeframe, and symbols",
    );
  }
  const symbols = config.symbols.map((symbol) => symbol.trim().toUpperCase());
  if (symbols.some((symbol) => !/^[A-Z0-9]{2,20}$/.test(symbol)) || new Set(symbols).size !== symbols.length) {
    throw new BacktestExecutionJobError("INVALID_SYMBOLS", "Backtest job symbols must be unique valid symbols");
  }
  return { ...config, symbols, costStressMultipliers: [...config.costStressMultipliers] };
}

// Compare the durable JSON representation: optional undefined properties are
// omitted on disk, so comparing the pre-write object would miss duplicates.
function persistedConfigIdentity(config: BacktestConfig): string {
  return stableJson(JSON.parse(JSON.stringify(normalizeConfig(config))));
}

export function createBacktestExecutionJob(input: {
  ownerUserId: string;
  idempotencyKey: string;
  agentExecutionRef?: string | null;
  strategyHash: string;
  config: BacktestConfig;
}): { job: BacktestExecutionJob; created: boolean } {
  const ownerUserId = normalizeOwnerUserId(input.ownerUserId);
  const idempotencyKey = input.idempotencyKey.trim();
  if (!ownerUserId) throw new BacktestExecutionJobError("OWNER_REQUIRED", "Backtest job owner is required");
  if (!idempotencyKey || idempotencyKey.length > 200) {
    throw new BacktestExecutionJobError("IDEMPOTENCY_KEY_REQUIRED", "A bounded idempotency key is required");
  }
  if (!/^[a-f0-9]{64}$/.test(input.strategyHash)) {
    throw new BacktestExecutionJobError("INVALID_STRATEGY_HASH", "A canonical full strategy hash is required");
  }
  if (input.agentExecutionRef != null && !/^[a-f0-9]{64}$/.test(input.agentExecutionRef)) {
    throw new BacktestExecutionJobError("INVALID_EXECUTION_REF", "Backtest execution reference is invalid");
  }
  const config = normalizeConfig(input.config);
  if (config.strategyId !== input.config.strategyId) {
    throw new BacktestExecutionJobError("STRATEGY_ID_MISMATCH", "Backtest config strategy identity is inconsistent");
  }
  const idempotencyRef = sha256(stableJson({ ownerUserId, idempotencyKey }));
  const requestHash = sha256(stableJson({
    strategyHash: input.strategyHash,
    agentExecutionRef: input.agentExecutionRef ?? null,
    config,
  }));
  return withBacktestStoreTransaction((root) => {
    fs.mkdirSync(jobsDir(root), { recursive: true });
    assertTestStoreIsNotProduction(jobsDir(root));
    for (const name of fs.readdirSync(jobsDir(root)).filter((entry) => /^btx_[a-z0-9]+_[a-f0-9]{12}\.json$/.test(entry))) {
      const existing = readJobFile(root, name.slice(0, -5));
      if (existing?.ownerUserId !== ownerUserId) continue;
      const sameIdempotencyKey = existing.idempotencyRef === idempotencyRef;
      const sameLogicalExecution =
        Boolean(input.agentExecutionRef) && existing.agentExecutionRef === input.agentExecutionRef;
      if (!sameIdempotencyKey && !sameLogicalExecution) continue;
      if (existing.requestHash !== requestHash) {
        throw new BacktestExecutionJobError(
          "IDEMPOTENCY_CONFLICT",
          sameLogicalExecution && !sameIdempotencyKey
            ? "Logical Backtest execution reference was reused with different Backtest inputs"
            : "Idempotency key was reused with different Backtest inputs",
        );
      }
      return { job: existing, created: false };
    }
    let ownerPendingCount = 0;
    for (const name of fs.readdirSync(jobsDir(root)).filter((entry) => /^btx_[a-z0-9]+_[a-f0-9]{12}\.json$/.test(entry))) {
      const existing = readJobFile(root, name.slice(0, -5));
      if (existing?.ownerUserId !== ownerUserId || !OWNER_PENDING_STATES.has(existing.status)) continue;
      ownerPendingCount += 1;
      // The same-key replay above takes precedence. A new key must not create
      // a second unresolved execution of the same frozen inputs. This check is
      // under the existing cross-process store transaction, not a new lock.
      if (existing.strategyHash === input.strategyHash &&
          persistedConfigIdentity(existing.config) === persistedConfigIdentity(config)) {
        throw new BacktestExecutionJobError(
          "UNRESOLVED_MATCHING_BACKTEST",
          "An unresolved Backtest already has the same frozen inputs",
        );
      }
    }
    const pendingLimit = maxPendingJobsPerOwner();
    if (ownerPendingCount >= pendingLimit) {
      throw new BacktestExecutionJobError(
        "OWNER_PENDING_LIMIT",
        `This owner already has ${pendingLimit} pending Backtest jobs`,
      );
    }
    const now = new Date().toISOString();
    const id = `btx_${Date.now().toString(36)}_${crypto.randomBytes(6).toString("hex")}`;
    const job: BacktestExecutionJob = {
      version: 1,
      id,
      ownerUserId,
      status: "queued",
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      completedAt: null,
      attemptCount: 0,
      workerPid: null,
      workerHostId: null,
      strategyId: config.strategyId,
      strategyHash: input.strategyHash,
      config,
      idempotencyRef,
      agentExecutionRef: input.agentExecutionRef ?? sha256(stableJson({ version: 1, ownerUserId, jobId: id })),
      requestHash,
      snapshots: {},
      savedRunId: null,
      errorCode: null,
      errorDetail: null,
    };
    writeJob(root, job);
    return { job, created: true };
  });
}

export function getBacktestExecutionJob(id: string, ownerUserId: string): BacktestExecutionJob | null {
  const owner = normalizeOwnerUserId(ownerUserId);
  if (!owner) return null;
  return withBacktestStoreTransaction((root) => {
    const job = readJobFile(root, id);
    return job?.ownerUserId === owner ? job : null;
  });
}

/** Request owner-scoped cancellation. Finalization and cancellation are serialized by the store lock. */
export function requestBacktestExecutionJobCancellation(
  id: string,
  ownerUserId: string,
): BacktestExecutionJob {
  const owner = normalizeOwnerUserId(ownerUserId);
  if (!owner) throw new BacktestExecutionJobError("NOT_FOUND", "Backtest job was not found");
  return withBacktestStoreTransaction((root) => {
    const job = requireOwnedJob(root, id, owner);
    if (job.status === "cancelled" || job.status === "cancel_requested") return job;
    if (job.status === "finalizing" || job.status === "completed") {
      throw new BacktestExecutionJobError("CANCELLATION_TOO_LATE", "Backtest result finalization has already begun");
    }
    if (job.status === "failed" || job.status === "interrupted") {
      throw new BacktestExecutionJobError("INVALID_TRANSITION", `Cannot cancel ${job.status} Backtest job`);
    }
    const now = new Date().toISOString();
    const next: BacktestExecutionJob = job.status === "queued"
      ? { ...job, status: "cancelled", completedAt: now, updatedAt: now, errorCode: "CANCELLED_BY_OWNER", errorDetail: null }
      : { ...job, status: "cancel_requested", updatedAt: now, errorCode: null, errorDetail: null };
    writeJob(root, next);
    return next;
  });
}

/** Finalizes an observed cancellation without producing or linking a saved run. */
export function finalizeBacktestExecutionJobCancellation(
  id: string,
  ownerUserId: string,
): BacktestExecutionJob {
  const owner = normalizeOwnerUserId(ownerUserId);
  if (!owner) throw new BacktestExecutionJobError("NOT_FOUND", "Backtest job was not found");
  return withBacktestStoreTransaction((root) => {
    const job = requireOwnedJob(root, id, owner);
    if (job.status === "cancelled") return job;
    if (job.status !== "cancel_requested") {
      throw new BacktestExecutionJobError("INVALID_TRANSITION", "Only a requested Backtest cancellation can be finalized");
    }
    const now = new Date().toISOString();
    const next: BacktestExecutionJob = {
      ...job,
      status: "cancelled",
      completedAt: now,
      updatedAt: now,
      workerPid: null,
      workerHostId: null,
      errorCode: "CANCELLED_BY_OWNER",
      errorDetail: null,
    };
    writeJob(root, next);
    return next;
  });
}

/** Atomically closes the cancellation window immediately before saved-result writes begin. */
export function beginBacktestExecutionJobFinalization(
  id: string,
  ownerUserId: string,
): BacktestExecutionJob {
  const owner = normalizeOwnerUserId(ownerUserId);
  if (!owner) throw new BacktestExecutionJobError("NOT_FOUND", "Backtest job was not found");
  return withBacktestStoreTransaction((root) => {
    const job = requireOwnedJob(root, id, owner);
    if (job.status === "cancel_requested") {
      throw new BacktestExecutionJobError("BACKTEST_CANCELLED", "Backtest cancellation was requested before result finalization");
    }
    if (job.status !== "running") {
      throw new BacktestExecutionJobError("INVALID_TRANSITION", "Only a running Backtest job can begin result finalization");
    }
    const next = { ...job, status: "finalizing" as const, updatedAt: new Date().toISOString() };
    writeJob(root, next);
    return next;
  });
}

export function isBacktestExecutionJobCancellationRequested(
  id: string,
  ownerUserId: string,
): boolean {
  return getBacktestExecutionJob(id, ownerUserId)?.status === "cancel_requested";
}

/** Read-only liveness probe; null means the persisted owner is ambiguous. */
export function isBacktestExecutionWorkerAlive(
  pid: number | null,
  hostId: string | null,
): boolean | null {
  if (hostId !== workerHostId() || pid == null || !Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH" ? false : true;
  }
}

/** Queue inventory excludes provably live/ambiguous owners so long-running
 * jobs cannot crowd runnable work out of the bounded worker scan. */
export function listBacktestExecutionJobsForWorker(
  limit = 100,
): { jobs: BacktestExecutionJob[]; unreadableCount: number } {
  const boundedLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  return withBacktestStoreTransaction((root) => {
    const dir = jobsDir(root);
    if (!fs.existsSync(dir)) return { jobs: [], unreadableCount: 0 };
    const jobs: BacktestExecutionJob[] = [];
    let unreadableCount = 0;
    for (const name of fs.readdirSync(dir)
      .filter((entry) => /^btx_[a-z0-9]+_[a-f0-9]{12}\.json$/.test(entry))) {
      try {
        const job = readJobFile(root, name.slice(0, -5));
        if (!job) continue;
        if (job.status === "queued" || job.status === "interrupted") {
          jobs.push(job);
          continue;
        }
        if (
          job.status === "running" || job.status === "cancel_requested" ||
          job.status === "finalizing"
        ) {
          if (isBacktestExecutionWorkerAlive(job.workerPid, job.workerHostId) === false) {
            jobs.push(job);
          }
        }
      } catch {
        unreadableCount += 1;
      }
    }
    jobs.sort((left, right) => left.updatedAt.localeCompare(right.updatedAt));
    return { jobs: jobs.slice(0, boundedLimit), unreadableCount };
  });
}

/** Internal startup-recovery inventory; never expose this projection to clients. */
export function listBacktestExecutionJobsForRecovery(
  limit = 100,
): { jobs: BacktestExecutionJob[]; unreadableCount: number } {
  const boundedLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  return withBacktestStoreTransaction((root) => {
    const dir = jobsDir(root);
    if (!fs.existsSync(dir)) return { jobs: [], unreadableCount: 0 };
    const jobs: BacktestExecutionJob[] = [];
    let unreadableCount = 0;
    for (const name of fs.readdirSync(dir)
      .filter((entry) => /^btx_[a-z0-9]+_[a-f0-9]{12}\.json$/.test(entry))) {
      try {
        const job = readJobFile(root, name.slice(0, -5));
        if (job && (job.status === "queued" || job.status === "running" || job.status === "cancel_requested" || job.status === "finalizing" || job.status === "interrupted")) {
          jobs.push(job);
        }
      } catch {
        unreadableCount += 1;
      }
    }
    jobs.sort((left, right) => left.updatedAt.localeCompare(right.updatedAt));
    return { jobs: jobs.slice(0, boundedLimit), unreadableCount };
  });
}

export function findBacktestExecutionJobByExecutionRef(
  agentExecutionRef: string,
  ownerUserId: string,
): BacktestExecutionJob | null {
  const owner = normalizeOwnerUserId(ownerUserId);
  if (!owner || !/^[a-f0-9]{64}$/.test(agentExecutionRef)) return null;
  return withBacktestStoreTransaction((root) => {
    const dir = jobsDir(root);
    if (!fs.existsSync(dir)) return null;
    for (const name of fs.readdirSync(dir).filter((entry) => /^btx_[a-z0-9]+_[a-f0-9]{12}\.json$/.test(entry))) {
      const job = readJobFile(root, name.slice(0, -5));
      if (job?.ownerUserId === owner && job.agentExecutionRef === agentExecutionRef) return job;
    }
    return null;
  });
}

/** Claim a queued job, or reclaim one whose persisted worker process is gone. */
export function claimBacktestExecutionJob(id: string, ownerUserId: string): BacktestExecutionJob {
  const owner = normalizeOwnerUserId(ownerUserId);
  if (!owner) throw new BacktestExecutionJobError("NOT_FOUND", "Backtest job was not found");
  return withBacktestStoreTransaction((root) => {
    let current = requireOwnedJob(root, id, owner);
    if ((current.status === "running" || current.status === "cancel_requested" || current.status === "finalizing") && current.workerHostId !== workerHostId()) {
      throw new BacktestExecutionJobError("RECOVERY_AMBIGUOUS", "Backtest job belongs to a different or unknown worker host");
    }
    if ((current.status === "running" || current.status === "cancel_requested" || current.status === "finalizing") && current.workerPid === process.pid) {
      throw new BacktestExecutionJobError("ALREADY_RUNNING", "Backtest job is already claimed by this worker");
    }
    if ((current.status === "running" || current.status === "cancel_requested" || current.status === "finalizing") && current.workerPid == null) {
      throw new BacktestExecutionJobError("RECOVERY_AMBIGUOUS", "Running Backtest job has no verifiable worker owner");
    }
    if ((current.status === "running" || current.status === "cancel_requested" || current.status === "finalizing") && current.workerPid != null) {
      try {
        process.kill(current.workerPid, 0);
        throw new BacktestExecutionJobError("ALREADY_RUNNING", "Backtest job is owned by a live worker");
      } catch (error) {
        if (error instanceof BacktestExecutionJobError) throw error;
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
      const wasCancellationRequested = current.status === "cancel_requested";
      current = {
        ...current,
        status: wasCancellationRequested ? "cancelled" : "interrupted",
        completedAt: wasCancellationRequested ? new Date().toISOString() : current.completedAt,
        workerPid: null,
        workerHostId: null,
        updatedAt: new Date().toISOString(),
        errorCode: wasCancellationRequested ? "CANCELLED_BY_OWNER" : "WORKER_PROCESS_LOST",
        errorDetail: wasCancellationRequested ? null : "The recorded worker process is no longer running.",
      };
      writeJob(root, current);
      if (wasCancellationRequested) {
        throw new BacktestExecutionJobError("BACKTEST_CANCELLED", "Backtest was cancelled before recovery");
      }
    }
    if (current.status !== "queued" && current.status !== "interrupted" && current.status !== "running") {
      throw new BacktestExecutionJobError("INVALID_TRANSITION", `Cannot claim ${current.status} Backtest job`);
    }
    if (current.attemptCount >= MAX_ATTEMPTS_PER_JOB) {
      throw new BacktestExecutionJobError("ATTEMPT_LIMIT", "Backtest job retry limit has been reached");
    }
    const names = fs.readdirSync(jobsDir(root)).filter((entry) => /^btx_[a-z0-9]+_[a-f0-9]{12}\.json$/.test(entry));
    const activeOwnerJobs = names.filter((name) => {
      const other = readJobFile(root, name.slice(0, -5));
      return other?.id !== current.id &&
        other?.ownerUserId === owner &&
        OWNER_CONCURRENCY_ACTIVE_STATES.has(other.status);
    }).length;
    if (activeOwnerJobs >= MAX_CONCURRENT_JOBS_PER_OWNER) {
      throw new BacktestExecutionJobError("OWNER_CONCURRENCY_LIMIT", "This owner already has a running Backtest job");
    }
    const now = new Date().toISOString();
    const next: BacktestExecutionJob = {
      ...current,
      status: "running",
      attemptCount: current.attemptCount + 1,
      workerPid: process.pid,
      workerHostId: workerHostId(),
      startedAt: current.startedAt ?? now,
      updatedAt: now,
      errorCode: null,
      errorDetail: null,
    };
    writeJob(root, next);
    return next;
  });
}

export function saveBacktestExecutionSnapshot(input: {
  jobId: string;
  ownerUserId: string;
  snapshot: BacktestCandleSnapshot;
}): BacktestExecutionJob {
  const owner = normalizeOwnerUserId(input.ownerUserId);
  if (!owner) throw new BacktestExecutionJobError("NOT_FOUND", "Backtest job was not found");
  return withBacktestStoreTransaction((root) => {
    const job = requireOwnedJob(root, input.jobId, owner);
    if (job.status !== "running") throw new BacktestExecutionJobError(job.status === "cancel_requested" ? "BACKTEST_CANCELLED" : "INVALID_TRANSITION", "Only an active Backtest job can checkpoint market data");
    const symbol = input.snapshot.symbol.toUpperCase();
    if (!job.config.symbols.includes(symbol) || input.snapshot.timeframe !== job.config.timeframe) {
      throw new BacktestExecutionJobError("SNAPSHOT_IDENTITY_MISMATCH", "Snapshot does not match the Backtest job");
    }
    const file = snapshotPath(root, job.id, symbol);
    const payload = JSON.stringify(input.snapshot);
    const digest = sha256(payload);
    const existingMeta = job.snapshots[symbol];
    if (existingMeta) {
      if (existingMeta.sha256 !== digest) throw new BacktestExecutionJobError("SNAPSHOT_IMMUTABLE", "A saved market-data snapshot cannot be replaced");
      return job;
    }
    assertTestStoreIsNotProduction(file);
    writeAtomicJsonFile(file, payload);
    const next = {
      ...job,
      updatedAt: new Date().toISOString(),
      snapshots: { ...job.snapshots, [symbol]: { sha256: digest, candleCount: input.snapshot.candles.length } },
    };
    writeJob(root, next);
    return next;
  });
}

export function loadBacktestExecutionSnapshots(id: string, ownerUserId: string): Record<string, BacktestCandleSnapshot> {
  const owner = normalizeOwnerUserId(ownerUserId);
  if (!owner) throw new BacktestExecutionJobError("NOT_FOUND", "Backtest job was not found");
  return withBacktestStoreTransaction((root) => {
    const job = requireOwnedJob(root, id, owner);
    const snapshots: Record<string, BacktestCandleSnapshot> = {};
    for (const [symbol, meta] of Object.entries(job.snapshots)) {
      const file = snapshotPath(root, job.id, symbol);
      recoverAtomicJsonFile(file);
      if (!fs.existsSync(file)) throw new BacktestExecutionJobError("SNAPSHOT_MISSING", `Backtest input snapshot missing for ${symbol}`);
      const payload = fs.readFileSync(file, "utf8");
      if (sha256(payload) !== meta.sha256) throw new BacktestExecutionJobError("SNAPSHOT_HASH_MISMATCH", `Backtest input snapshot integrity failed for ${symbol}`);
      const snapshot = JSON.parse(payload) as BacktestCandleSnapshot;
      if (snapshot.symbol !== symbol || snapshot.candles.length !== meta.candleCount) {
        throw new BacktestExecutionJobError("SNAPSHOT_INVALID", `Backtest input snapshot structure failed for ${symbol}`);
      }
      snapshots[symbol] = snapshot;
    }
    return snapshots;
  });
}

export function completeBacktestExecutionJob(input: {
  jobId: string;
  ownerUserId: string;
  savedRunId: string;
}): BacktestExecutionJob {
  const owner = normalizeOwnerUserId(input.ownerUserId);
  if (!owner) throw new BacktestExecutionJobError("NOT_FOUND", "Backtest job was not found");
  return withBacktestStoreTransaction((root) => {
    const job = requireOwnedJob(root, input.jobId, owner);
    if (job.status !== "running" && job.status !== "finalizing") throw new BacktestExecutionJobError("INVALID_TRANSITION", "Only a finalizing Backtest job can complete");
    const saved = getSavedBacktest(input.savedRunId);
    const evidence = saved?.hasChartEvidence
      ? resolveChartEvidence({ runId: saved.id, chartEvidenceRef: saved.chartEvidenceRef })
      : null;
    if (
      !saved || saved.status !== "completed" || saved.ownerUserId !== owner ||
      saved.id !== saved.backtestRunId || saved.strategyId !== job.strategyId ||
      saved.strategyHash !== job.strategyHash || !evidence || evidence.candles.length === 0
    ) {
      throw new BacktestExecutionJobError("RESULT_EVIDENCE_MISMATCH", "Saved Backtest evidence does not match this owner-scoped job");
    }
    if (job.config.symbols.some((symbol) => !job.snapshots[symbol])) {
      throw new BacktestExecutionJobError("INPUT_SNAPSHOT_INCOMPLETE", "Backtest job cannot complete without an input snapshot for every requested symbol");
    }
    const now = new Date().toISOString();
    const next = { ...job, status: "completed" as const, savedRunId: saved.id, completedAt: now, updatedAt: now, workerPid: null, workerHostId: null };
    writeJob(root, next);
    return next;
  });
}

export function failBacktestExecutionJob(input: {
  jobId: string;
  ownerUserId: string;
  errorCode: string;
  errorDetail?: string;
}): BacktestExecutionJob {
  const owner = normalizeOwnerUserId(input.ownerUserId);
  if (!owner) throw new BacktestExecutionJobError("NOT_FOUND", "Backtest job was not found");
  return withBacktestStoreTransaction((root) => {
    const job = requireOwnedJob(root, input.jobId, owner);
    if (job.status !== "running" && job.status !== "cancel_requested" && job.status !== "finalizing") {
      throw new BacktestExecutionJobError("INVALID_TRANSITION", "Only an active Backtest job can fail");
    }
    const next = {
      ...job,
      status: "failed" as const,
      errorCode: input.errorCode.slice(0, 120),
      errorDetail: input.errorDetail?.slice(0, 1000) ?? null,
      workerPid: null,
      workerHostId: null,
      completedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    writeJob(root, next);
    return next;
  });
}
