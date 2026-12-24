import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  assertStrategySearchIteration,
  assertStrategySearchJobId,
  createStrategySearchJobId,
  isValidStrategySearchJobId,
} from "./searchId";
import type {
  StrategySearchCheckpoint,
  StrategySearchConfig,
  StrategySearchJob,
  StrategySearchJobIndexEntry,
  StrategySearchJobIndex,
  StrategySearchJobStatus,
  StrategySearchTrial,
} from "./types";
import { strategySearchRoot } from "../storage/runtimePaths";
import { projectSearchJobIndexEntry } from "./indexProjection";
import {
  DurableJsonWriteError,
  writeDurableJsonPayload,
} from "./durableJsonWrite";
import {
  assertTestStoreIsNotProduction,
  isPathInsideProductionRextoraStore,
  isRextoraTestRuntime,
} from "../storage/testStoreGuard";
import { withSearchExecutionOwnershipFence } from "./executionOwnershipFence";
import { ReadOnlyArrayPageError, readOnlyJsonArrayPage } from "../storage/readOnlyJsonArrayPage";

export { projectSearchJobIndexEntry } from "./indexProjection";
export { writeDurableJsonPayload } from "./durableJsonWrite";

export interface StrategySearchStoreOptions {
  /** Injectable root for tests. Default: data/rextora/strategy-search */
  rootDir?: string;
  /** Internal runner fence; ordinary API/service writes must not set this. */
  executionOwnerId?: string;
  /** Internal server-only read path: never create locks or recover files. */
  readOnly?: boolean;
}

export interface LegacySearchJobDeletionManifest {
  version: 1;
  jobId: string;
  rootDir: string;
  paths: string[];
}

export interface SearchJobDeletionManifestV2 {
  version: 2;
  jobId: string;
  rootDir: string;
  /** Exact job-owned files, including fixed and observed durable-write temps. */
  paths: string[];
  /** Exact job-owned directories removed recursively. */
  directories: string[];
}

export type SearchJobDeletionManifest =
  | LegacySearchJobDeletionManifest
  | SearchJobDeletionManifestV2;

/** Maximum explicit operator retries after a recoverable failed Search execution. */
export const MAX_SEARCH_FAILURE_RETRIES = 3;

export type StrategySearchPersistenceErrorCode =
  | "WRITE_FAILED"
  | "CORRUPTED"
  | "RECOVERY_FAILED"
  | "TRIAL_CONFLICT"
  | "INVALID_TRANSITION"
  | "INVALID_IDENTIFIER"
  | "IDEMPOTENCY_CONFLICT"
  | "OWNER_PENDING_LIMIT"
  | "NOT_FOUND";

export class StrategySearchPersistenceError extends Error {
  readonly code: StrategySearchPersistenceErrorCode;
  readonly targetPath?: string;

  constructor(
    code: StrategySearchPersistenceErrorCode,
    message: string,
    targetPath?: string,
  ) {
    super(message);
    this.name = "StrategySearchPersistenceError";
    this.code = code;
    this.targetPath = targetPath;
  }
}

const ALLOWED_TRANSITIONS: ReadonlyArray<
  readonly [StrategySearchJobStatus, StrategySearchJobStatus]
> = [
  ["queued", "running"],
  /** Recovery rollback when a prepared restart cannot create its worker. */
  ["queued", "interrupted"],
  ["queued", "cancel_requested"],
  ["running", "interrupted"],
  ["running", "pause_requested"],
  ["running", "cancel_requested"],
  ["running", "completed"],
  ["running", "failed"],
  ["pause_requested", "paused"],
  ["pause_requested", "cancel_requested"],
  ["paused", "queued"],
  ["paused", "cancel_requested"],
  ["interrupted", "queued"],
  ["interrupted", "cancel_requested"],
  ["interrupted", "completed"],
  ["cancel_requested", "cancelling"],
  ["cancel_requested", "cancelled"],
  ["cancelling", "cancelled"],
  /** Orchestrator: advance to next verified search space after stage completion. */
  ["completed", "queued"],
  /** Recoverable engine failure → operator retry/resume. */
  ["failed", "queued"],
];

function defaultRoot(): string {
  return strategySearchRoot();
}

function resolveRoot(options?: StrategySearchStoreOptions): string {
  return path.resolve(options?.rootDir ?? defaultRoot());
}

/** Canonical filesystem identity used by process-local Search registries. */
export function resolveStrategySearchStoreRoot(
  options?: StrategySearchStoreOptions,
): string {
  return resolveRoot(options);
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function nowIso(): string {
  return new Date().toISOString();
}

function jobsDir(root: string): string {
  return path.join(root, "jobs");
}

function trialsDir(root: string): string {
  return path.join(root, "trials");
}

function indexPath(root: string): string {
  return path.join(root, "index.json");
}

function assertInsideRoot(root: string, candidate: string): string {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(candidate);
  const prefix = resolvedRoot.endsWith(path.sep)
    ? resolvedRoot
    : resolvedRoot + path.sep;
  if (resolved !== resolvedRoot && !resolved.startsWith(prefix)) {
    throw new StrategySearchPersistenceError(
      "INVALID_IDENTIFIER",
      "strategy-search path escapes store root",
      candidate,
    );
  }
  return resolved;
}

function jobFilePath(root: string, jobId: string): string {
  assertStrategySearchJobId(jobId);
  const file = path.join(jobsDir(root), `${jobId}.json`);
  return assertInsideRoot(root, file);
}

function trialDirPath(root: string, jobId: string): string {
  assertStrategySearchJobId(jobId);
  const dir = path.join(trialsDir(root), jobId);
  return assertInsideRoot(root, dir);
}

function trialFilePath(root: string, jobId: string, iteration: number): string {
  assertStrategySearchIteration(iteration);
  const file = path.join(
    trialDirPath(root, jobId),
    `${String(iteration).padStart(8, "0")}.json`,
  );
  return assertInsideRoot(root, file);
}

function tmpPathFor(targetPath: string): string {
  return `${targetPath}.tmp`;
}

function bakPathFor(targetPath: string): string {
  return `${targetPath}.bak`;
}

function safeUnlink(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // best-effort cleanup
  }
}

function tryParseJsonFile(
  filePath: string,
): { ok: true; value: unknown } | { ok: false } {
  try {
    if (!fs.existsSync(filePath)) return { ok: false };
    const text = fs.readFileSync(filePath, "utf8");
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/**
 * Recoverable crash-safe JSON write (not fully atomic cross-platform).
 * Uses a unique sibling temporary file and `<target>.bak` with fsync + rename.
 */
function recoverableWriteJson(targetPath: string, value: unknown): void {
  ensureDir(path.dirname(targetPath));
  try {
    writeDurableJsonPayload(targetPath, JSON.stringify(value, null, 2));
  } catch (error) {
    if (error instanceof StrategySearchPersistenceError) throw error;
    throw new StrategySearchPersistenceError(
      "WRITE_FAILED",
      error instanceof DurableJsonWriteError
        ? error.message
        : `strategy-search filesystem write failed for ${targetPath}: ${
            error instanceof Error ? error.message : "unknown error"
          }`,
      targetPath,
    );
  }
}

type RecoverReadOptions = {
  /** When true, absence of target/bak/tmp returns null instead of throwing. */
  allowMissing?: boolean;
  /** Job-owned callers may hook sibling promotion; other JSON files omit this. */
  onPromoted?: (source: "bak" | "tmp") => void;
};

const INDEX_SYNC_ATTEMPTS = 3;
const DEFAULT_MAX_PENDING_SEARCH_JOBS_PER_OWNER = 20;
const MAX_PENDING_SEARCH_JOBS_PER_OWNER = 100;
const PENDING_SEARCH_JOB_STATUSES = new Set<StrategySearchJobStatus>([
  "queued",
  "running",
  "pause_requested",
  "paused",
  "interrupted",
  "cancel_requested",
  "cancelling",
]);
const STORE_WRITE_LOCK_TIMEOUT_MS = 15_000;
const STORE_WRITE_LOCK_POLL_MS = 20;
const STORE_LOCK_OWNER_GRACE_MS = 250;
const STORE_WRITE_LOCK_SLEEP = new Int32Array(new SharedArrayBuffer(4));
const fileWriteLockDepth = new Map<string, number>();

type StoreFileLockOwner = { pid?: unknown; token?: unknown };

function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Serialize one Search record's read-modify-write operation across processes. */
function withFileWriteLock<T>(
  root: string,
  targetFile: string,
  work: () => T,
): T {
  const target = `${path.resolve(targetFile)}.lock`;
  const depth = fileWriteLockDepth.get(target) ?? 0;
  if (depth > 0) {
    fileWriteLockDepth.set(target, depth + 1);
    try {
      return work();
    } finally {
      fileWriteLockDepth.set(target, depth);
    }
  }
  const recoveryPath = `${target}.recovery`;
  assertTestStoreIsNotProduction(target);
  ensureDir(path.dirname(target));
  const token = crypto.randomBytes(16).toString("hex");
  const deadline = Date.now() + STORE_WRITE_LOCK_TIMEOUT_MS;
  let acquired = false;

  while (!acquired) {
    let fd: number | null = null;
    try {
      fd = fs.openSync(target, "wx", 0o600);
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, token }));
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      acquired = true;
    } catch (error) {
      if (fd !== null) fs.closeSync(fd);
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        try {
          const partialOwner = JSON.parse(fs.readFileSync(target, "utf8")) as StoreFileLockOwner;
          if (partialOwner.token === token) fs.unlinkSync(target);
        } catch {
          // Preserve an ambiguous lock for the next writer's guarded recovery.
        }
        throw error;
      }

      let owner: StoreFileLockOwner | null = null;
      try {
        owner = JSON.parse(fs.readFileSync(target, "utf8")) as StoreFileLockOwner;
      } catch {
        // A newly created lock can be observed before its owner payload lands.
      }
      let lockAgeMs = 0;
      try {
        lockAgeMs = Date.now() - fs.statSync(target).mtimeMs;
      } catch {
        continue;
      }
      const ownerPid = typeof owner?.pid === "number" ? owner.pid : null;
      const ownerIsDead = ownerPid !== null && !isProcessAlive(ownerPid);
      const ownerRecordMissingLongEnough = ownerPid === null && lockAgeMs > STORE_LOCK_OWNER_GRACE_MS;
      if (ownerIsDead || ownerRecordMissingLongEnough) {
        let recoveryFd: number | null = null;
        let ownsRecoveryMarker = false;
        try {
          recoveryFd = fs.openSync(recoveryPath, "wx", 0o600);
          ownsRecoveryMarker = true;
          fs.writeSync(recoveryFd, JSON.stringify({ pid: process.pid, token }));
          fs.fsyncSync(recoveryFd);
          fs.closeSync(recoveryFd);
          recoveryFd = null;

          let latestOwner: StoreFileLockOwner | null = null;
          try {
            latestOwner = JSON.parse(fs.readFileSync(target, "utf8")) as StoreFileLockOwner;
          } catch {
            // Recovery is allowed only while the same lock remains uninitialized.
          }
          const unchangedDeadOwner = ownerIsDead &&
            latestOwner?.pid === ownerPid &&
            latestOwner?.token === owner?.token &&
            !isProcessAlive(ownerPid!);
          const stillUninitialized = ownerRecordMissingLongEnough && !latestOwner;
          if (unchangedDeadOwner || stillUninitialized) fs.unlinkSync(target);
        } catch (recoveryError) {
          if ((recoveryError as NodeJS.ErrnoException).code !== "EEXIST") throw recoveryError;
        } finally {
          if (recoveryFd !== null) fs.closeSync(recoveryFd);
          if (ownsRecoveryMarker) {
            try {
              fs.unlinkSync(recoveryPath);
            } catch (unlinkError) {
              if ((unlinkError as NodeJS.ErrnoException).code !== "ENOENT") throw unlinkError;
            }
          }
        }
        continue;
      }
      if (Date.now() >= deadline) {
        throw new StrategySearchPersistenceError(
          "WRITE_FAILED",
          "strategy-search record is locked by another writer",
          target,
        );
      }
      Atomics.wait(STORE_WRITE_LOCK_SLEEP, 0, 0, STORE_WRITE_LOCK_POLL_MS);
    }
  }

  try {
    fileWriteLockDepth.set(target, 1);
    return work();
  } finally {
    fileWriteLockDepth.delete(target);
    try {
      const owner = JSON.parse(fs.readFileSync(target, "utf8")) as StoreFileLockOwner;
      if (owner.token === token) fs.unlinkSync(target);
    } catch {
      // Keep ambiguous lock state for explicit recovery; never remove another owner's lock.
    }
  }
}

/** Serialize index read-modify-write operations across Search worker processes. */
function withIndexWriteLock<T>(root: string, work: () => T): T {
  return withFileWriteLock(root, indexPath(root), work);
}

/** Serialize one job's lifecycle/checkpoint mutations across worker and API processes. */
function withJobWriteLock<T>(root: string, jobId: string, work: () => T): T {
  return withFileWriteLock(root, jobFilePath(root, jobId), work);
}

/** Serialize an additional job-owned sidecar write with lifecycle/checkpoint writes. */
export function withSearchJobWriteLock<T>(
  jobId: string,
  options: StrategySearchStoreOptions | undefined,
  work: (rootDir: string) => T,
): T {
  assertStrategySearchJobId(jobId);
  const root = resolveRoot(options);
  return withJobWriteLock(root, jobId, () => work(root));
}

/**
 * Read JSON with interrupted-write recovery from `.bak` / `.tmp` siblings.
 */
function recoverReadJson<T>(
  targetPath: string,
  options?: RecoverReadOptions,
): T | null {
  const tmp = tmpPathFor(targetPath);
  const bak = bakPathFor(targetPath);
  const targetExists = fs.existsSync(targetPath);
  const bakExists = fs.existsSync(bak);
  const tmpExists = fs.existsSync(tmp);

  const targetParsed = tryParseJsonFile(targetPath);
  if (targetParsed.ok) {
    safeUnlink(tmp);
    // Target is authoritative; drop leftover backup once validated.
    safeUnlink(bak);
    return targetParsed.value as T;
  }

  const bakParsed = tryParseJsonFile(bak);
  if (bakParsed.ok) {
    try {
      if (targetExists) safeUnlink(targetPath);
      fs.renameSync(bak, targetPath);
      safeUnlink(tmp);
      const restored = tryParseJsonFile(targetPath);
      if (!restored.ok) {
        throw new StrategySearchPersistenceError(
          "RECOVERY_FAILED",
          `strategy-search failed to restore backup for ${targetPath}`,
          targetPath,
        );
      }
      options?.onPromoted?.("bak");
      return restored.value as T;
    } catch (error) {
      if (error instanceof StrategySearchPersistenceError) throw error;
      throw new StrategySearchPersistenceError(
        "RECOVERY_FAILED",
        `strategy-search recovery from .bak failed for ${targetPath}`,
        targetPath,
      );
    }
  }

  const tmpParsed = tryParseJsonFile(tmp);
  if (!targetExists && tmpParsed.ok && !bakExists) {
    try {
      fs.renameSync(tmp, targetPath);
      const promoted = tryParseJsonFile(targetPath);
      if (!promoted.ok) {
        throw new StrategySearchPersistenceError(
          "RECOVERY_FAILED",
          `strategy-search failed to promote .tmp for ${targetPath}`,
          targetPath,
        );
      }
      options?.onPromoted?.("tmp");
      return promoted.value as T;
    } catch (error) {
      if (error instanceof StrategySearchPersistenceError) throw error;
      throw new StrategySearchPersistenceError(
        "RECOVERY_FAILED",
        `strategy-search recovery from .tmp failed for ${targetPath}`,
        targetPath,
      );
    }
  }

  if (!targetExists && !bakExists && !tmpExists) {
    if (options?.allowMissing) return null;
    throw new StrategySearchPersistenceError(
      "NOT_FOUND",
      `strategy-search persisted file not found: ${targetPath}`,
      targetPath,
    );
  }

  throw new StrategySearchPersistenceError(
    "CORRUPTED",
    `strategy-search corrupted persistence data at ${targetPath}`,
    targetPath,
  );
}

function emptyCheckpoint(at: string): StrategySearchCheckpoint {
  return {
    completedIterations: 0,
    nextIteration: 0,
    randomState: null,
    bestCandidate: null,
    bestPassedCandidate: null,
    bestByCompatibilityGroup: [
      {
        rankingCompatibilityGroup: "safe_execution_price_v1",
        bestCandidate: null,
        bestPassedCandidate: null,
        bestScore: null,
      },
      {
        rankingCompatibilityGroup: "event_sequence_execution_price_v1",
        bestCandidate: null,
        bestPassedCandidate: null,
        bestScore: null,
      },
      {
        rankingCompatibilityGroup: "event_sequence_ledger_v0",
        bestCandidate: null,
        bestPassedCandidate: null,
        bestScore: null,
      },
    ],
    updatedAt: at,
  };
}

function assertConfig(config: StrategySearchConfig): void {
  if (!config || typeof config !== "object") {
    throw new Error("strategy-search config is required");
  }
  if (typeof config.searchVersion !== "string" || !config.searchVersion) {
    throw new Error("strategy-search config.searchVersion is required");
  }
  if (
    typeof config.strategyTemplateId !== "string" ||
    !config.strategyTemplateId
  ) {
    throw new Error("strategy-search config.strategyTemplateId is required");
  }
  if (!Array.isArray(config.symbols) || config.symbols.length === 0) {
    throw new Error("strategy-search config.symbols must be a non-empty array");
  }
  if (
    config.maxIterations !== null &&
    (!Number.isInteger(config.maxIterations) || config.maxIterations < 0)
  ) {
    throw new Error(
      "strategy-search config.maxIterations must be null or a non-negative integer",
    );
  }
}

function canTransition(
  from: StrategySearchJobStatus,
  to: StrategySearchJobStatus,
): boolean {
  return ALLOWED_TRANSITIONS.some(([a, b]) => a === from && b === to);
}

function assertTransition(
  from: StrategySearchJobStatus,
  to: StrategySearchJobStatus,
): void {
  if (!canTransition(from, to)) {
    throw new StrategySearchPersistenceError(
      "INVALID_TRANSITION",
      `invalid strategy-search status transition: ${from} → ${to}`,
    );
  }
}

function emptyIndex(): StrategySearchJobIndex {
  return { version: 1, updatedAt: nowIso(), jobs: [] };
}

function readIndex(root: string): StrategySearchJobIndex {
  const fp = indexPath(root);
  const parsed = recoverReadJson<StrategySearchJobIndex>(fp, {
    allowMissing: true,
  });
  if (parsed == null) return emptyIndex();
  if (!parsed || !Array.isArray(parsed.jobs)) {
    throw new StrategySearchPersistenceError(
      "CORRUPTED",
      `strategy-search corrupted persistence data at ${fp}`,
      fp,
    );
  }
  return parsed;
}

/** Follow-up provenance is mirrored in the index; never scan trial payloads. */
export function hasSearchJobFollowUp(jobId: string, options?: StrategySearchStoreOptions): boolean {
  return readIndex(resolveRoot(options)).jobs.some((row) => row.parentSearchJobId === jobId);
}

function syncIndexWithJob(root: string, job: StrategySearchJob): void {
  withIndexWriteLock(root, () => {
    const index = readIndex(root);
    const next = index.jobs.filter((row) => row.id !== job.id);
    next.unshift(projectSearchJobIndexEntry(job));
    recoverableWriteJson(indexPath(root), {
      version: 1 as const,
      updatedAt: nowIso(),
      jobs: next,
    });
  });
}

function syncIndexWithJobWithRetry(root: string, job: StrategySearchJob): void {
  let lastError: unknown;
  for (let attempt = 0; attempt < INDEX_SYNC_ATTEMPTS; attempt++) {
    try {
      syncIndexWithJob(root, job);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError instanceof Error) throw lastError;
  throw new StrategySearchPersistenceError(
    "WRITE_FAILED",
    "strategy-search index synchronization failed",
    indexPath(root),
  );
}

function readJobFile(
  root: string,
  jobId: string,
  allowMissing: boolean,
): StrategySearchJob | null {
  assertStrategySearchJobId(jobId);
  const fp = jobFilePath(root, jobId);
  const assertFileIdentity: (value: unknown) => asserts value is StrategySearchJob = (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        (value as { id?: unknown }).id !== jobId) {
      throw new StrategySearchPersistenceError(
        "CORRUPTED",
        "strategy-search job file identity does not match its requested identifier",
        fp,
      );
    }
  };
  if (isRextoraTestRuntime() && isPathInsideProductionRextoraStore(fp)) {
    // Tests may inspect committed production snapshots, but must not create
    // lock files or run recovery that could mutate those protected records.
    const parsed = tryParseJsonFile(fp);
    if (!parsed.ok) return null;
    assertFileIdentity(parsed.value);
    return parsed.value;
  }
  return withJobWriteLock(root, jobId, () => {
  let promoted: "bak" | "tmp" | null = null;
  const job = recoverReadJson<StrategySearchJob>(fp, {
    allowMissing,
    onPromoted: (source) => {
      promoted = source;
    },
  });
  if (job) assertFileIdentity(job);
  if (job && promoted) {
    const indexed = readIndex(root).jobs.some((row) => row.id === job.id);
    if (indexed) {
      syncIndexWithJobWithRetry(root, job);
    }
  }
  return job;
  });
}

const MAX_READ_ONLY_JOB_FILE_BYTES = 1024 * 1024;

function readJsonWithoutRecovery<T>(
  filePath: string,
  allowMissing: boolean,
  maxBytes = 64 * 1024 * 1024,
): T | null {
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) {
      throw new StrategySearchPersistenceError("CORRUPTED", "strategy-search persisted file is not a bounded regular file", filePath);
    }
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const read = fs.readSync(fd, buffer, offset, buffer.length - offset, null);
      if (read <= 0) throw new StrategySearchPersistenceError("CORRUPTED", "strategy-search persisted file changed during read", filePath);
      offset += read;
    }
    return JSON.parse(buffer.toString("utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && allowMissing) return null;
    if (error instanceof StrategySearchPersistenceError) throw error;
    throw new StrategySearchPersistenceError("CORRUPTED", "strategy-search persisted file is unreadable in read-only mode", filePath);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function readJobFileReadOnly(root: string, jobId: string): StrategySearchJob | null {
  assertStrategySearchJobId(jobId);
  const fp = jobFilePath(root, jobId);
  const job = readJsonWithoutRecovery<StrategySearchJob>(fp, true, MAX_READ_ONLY_JOB_FILE_BYTES);
  if (job == null) return null;
  if (!job || typeof job !== "object" || Array.isArray(job) || job.id !== jobId) {
    throw new StrategySearchPersistenceError("CORRUPTED", "strategy-search job identity does not match its file", fp);
  }
  return job;
}

function loadJobOrThrow(root: string, jobId: string): StrategySearchJob {
  const fp = jobFilePath(root, jobId);
  const job = readJobFile(root, jobId, true);
  if (job == null) {
    throw new StrategySearchPersistenceError(
      "NOT_FOUND",
      `strategy-search job not found: ${jobId}`,
      fp,
    );
  }
  return job;
}

function persistJob(root: string, job: StrategySearchJob): StrategySearchJob {
  return withJobWriteLock(root, job.id, () => {
  const fp = jobFilePath(root, job.id);
  const previousParsed = tryParseJsonFile(fp);
  const previous = previousParsed.ok
    ? (previousParsed.value as StrategySearchJob)
    : null;
  recoverableWriteJson(fp, job);
  try {
    syncIndexWithJobWithRetry(root, job);
    return job;
  } catch (error) {
    if (previous == null) {
      safeUnlink(fp);
      safeUnlink(tmpPathFor(fp));
      safeUnlink(bakPathFor(fp));
    } else {
      recoverableWriteJson(fp, previous);
    }
    throw error;
  }
  });
}

function resolvePendingSearchJobLimit(): number {
  const raw = process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER?.trim();
  if (!raw) return DEFAULT_MAX_PENDING_SEARCH_JOBS_PER_OWNER;
  if (!/^\d+$/.test(raw)) return DEFAULT_MAX_PENDING_SEARCH_JOBS_PER_OWNER;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_PENDING_SEARCH_JOBS_PER_OWNER) {
    return DEFAULT_MAX_PENDING_SEARCH_JOBS_PER_OWNER;
  }
  return parsed;
}

function withOwnerSearchCreationLock<T>(
  root: string,
  ownerUserId: string | null,
  work: () => T,
): T {
  const ownerKey = crypto
    .createHash("sha256")
    .update(ownerUserId?.trim() || "__ownerless_search_jobs__")
    .digest("hex");
  return withFileWriteLock(
    root,
    path.join(jobsDir(root), `.owner-admission-${ownerKey}`),
    work,
  );
}

function persistNewSearchJobWithinOwnerLimit(
  root: string,
  job: StrategySearchJob,
): StrategySearchJob {
  const ownerUserId = job.ownerUserId?.trim() || null;
  return withOwnerSearchCreationLock(root, ownerUserId, () => {
    let pendingCount = 0;
    for (const row of readIndex(root).jobs) {
      const indexedPending = PENDING_SEARCH_JOB_STATUSES.has(row.status);
      const ownerMatches = row.ownerUserId !== undefined &&
        (row.ownerUserId?.trim() || null) === ownerUserId;
      const ownerNeedsLegacyCheck = row.ownerUserId === undefined;
      // Read every row belonging to this owner so a process loss between the
      // job-file and index writes cannot hide a newly queued job behind a
      // stale terminal index status. Legacy rows without the additive owner
      // mirror are checked against their canonical record; new unrelated
      // terminal rows remain untouched. Pending rows retain the existing
      // corruption check regardless of owner.
      if (!indexedPending && !ownerMatches && !ownerNeedsLegacyCheck) continue;
      const existing = getSearchJob(row.id, { rootDir: root });
      if (!existing) {
        if (indexedPending) {
          throw new StrategySearchPersistenceError(
            "CORRUPTED",
            `pending strategy-search index row has no readable job record: ${row.id}`,
            jobFilePath(root, row.id),
          );
        }
        continue;
      }
      const existingOwner = existing.ownerUserId?.trim() || null;
      if (
        existingOwner === ownerUserId &&
        PENDING_SEARCH_JOB_STATUSES.has(existing.status)
      ) pendingCount += 1;
    }
    const limit = resolvePendingSearchJobLimit();
    if (pendingCount >= limit) {
      throw new StrategySearchPersistenceError(
        "OWNER_PENDING_LIMIT",
        `strategy-search pending job limit reached (${pendingCount}/${limit})`,
      );
    }
    return persistJob(root, job);
  });
}

function transitionJob(
  root: string,
  jobId: string,
  nextStatus: StrategySearchJobStatus,
  patch?: Partial<
    Pick<StrategySearchJob, "failureMessage" | "startedAt" | "finishedAt" | "failureRetryCount">
  >,
): StrategySearchJob {
  return withJobWriteLock(root, jobId, () => {
  const current = loadJobOrThrow(root, jobId);
  assertTransition(current.status, nextStatus);
  const at = nowIso();
  const next: StrategySearchJob = {
    ...current,
    status: nextStatus,
    updatedAt: at,
    createdAt: current.createdAt,
    failureMessage:
      nextStatus === "failed"
        ? (patch?.failureMessage ?? current.failureMessage ?? "failed")
        : null,
    failureRetryCount: patch?.failureRetryCount ?? current.failureRetryCount,
    startedAt:
      patch?.startedAt !== undefined
        ? patch.startedAt
        : nextStatus === "running" && current.startedAt == null
          ? at
          : current.startedAt,
    finishedAt:
      patch?.finishedAt !== undefined
        ? patch.finishedAt
        : nextStatus === "completed" ||
            nextStatus === "failed" ||
            nextStatus === "cancelled"
          ? at
          : current.finishedAt,
  };
  return persistJob(root, next);
  });
}

function stableStringify(value: unknown): string {
  return JSON.stringify(value);
}

function trialsEqual(a: StrategySearchTrial, b: StrategySearchTrial): boolean {
  return stableStringify(a) === stableStringify(b);
}

export function createSearchJob(
  config: StrategySearchConfig,
  options?: StrategySearchStoreOptions & { ownerUserId?: string | null },
): StrategySearchJob {
  assertConfig(config);
  const root = resolveRoot(options);
  ensureDir(jobsDir(root));
  ensureDir(trialsDir(root));
  const at = nowIso();
  const job: StrategySearchJob = {
    id: createStrategySearchJobId(),
    status: "queued",
    config,
    checkpoint: emptyCheckpoint(at),
    createdAt: at,
    updatedAt: at,
    startedAt: null,
    finishedAt: null,
    failureMessage: null,
    ownerUserId: options?.ownerUserId?.trim() || null,
  };
  if (!isValidStrategySearchJobId(job.id)) {
    throw new StrategySearchPersistenceError(
      "INVALID_IDENTIFIER",
      "generated strategy-search job id failed validation",
    );
  }
  return persistNewSearchJobWithinOwnerLimit(root, job);
}

/**
 * Create-or-replay a job under a caller-reserved deterministic identity.
 * Replays are accepted only when owner and complete config match; the index
 * job record is serialized with lifecycle/checkpoint writes; the index update
 * takes its own cross-process lock through persistJob.
 */
export function ensureSearchJob(
  jobId: string,
  config: StrategySearchConfig,
  options?: StrategySearchStoreOptions & { ownerUserId?: string | null },
): StrategySearchJob {
  assertStrategySearchJobId(jobId);
  assertConfig(config);
  const root = resolveRoot(options);
  return withJobWriteLock(root, jobId, () => {
    ensureDir(jobsDir(root));
    ensureDir(trialsDir(root));
    const requestedOwner = options?.ownerUserId?.trim() || null;
    const existing = getSearchJob(jobId, { rootDir: root });
    if (existing) {
      if (
        existing.ownerUserId !== requestedOwner ||
        stableStringify(existing.config) !== stableStringify(config)
      ) {
        throw new StrategySearchPersistenceError(
          "IDEMPOTENCY_CONFLICT",
          "deterministic strategy-search job identity already has different owner or config",
          jobFilePath(root, jobId),
        );
      }
      return persistJob(root, existing);
    }
    const at = nowIso();
    const job: StrategySearchJob = {
      id: jobId,
      status: "queued",
      config: JSON.parse(JSON.stringify(config)) as StrategySearchConfig,
      checkpoint: emptyCheckpoint(at),
      createdAt: at,
      updatedAt: at,
      startedAt: null,
      finishedAt: null,
      failureMessage: null,
      ownerUserId: requestedOwner,
    };
    return persistNewSearchJobWithinOwnerLimit(root, job);
  });
}

export function getSearchJob(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchJob | null {
  assertStrategySearchJobId(jobId);
  const root = resolveRoot(options);
  if (options?.readOnly) return readJobFileReadOnly(root, jobId);
  return readJobFile(root, jobId, true);
}

/** Bounded, cursor-based read of the existing index without recovery or writes. */
export function listSearchJobIndexReadOnlyPage(input: {
  rootDir?: string;
  limit: number;
  cursor?: string | null;
}): {
  entries: Array<{ row: StrategySearchJobIndexEntry; cursorAfter: string }>;
  nextCursor: string | null;
  hasMore: boolean;
  bytesRead: number;
  readOperations: number;
  recordsInspected: number;
} {
  const root = resolveRoot(input.rootDir ? { rootDir: input.rootDir } : undefined);
  const fp = indexPath(root);
  if (!fs.existsSync(fp)) {
    throw new ReadOnlyArrayPageError("탐색 인덱스를 읽을 수 없습니다. 자동 복구는 수행하지 않았습니다.", 422);
  }
  const page = readOnlyJsonArrayPage<StrategySearchJobIndexEntry>({
    filePath: fp,
    arrayKey: "jobs",
    cursor: input.cursor,
    maxItems: input.limit,
    expectedVersion: 1,
  });
  return {
    entries: page.entries.map(({ value, cursorAfter }) => ({ row: value, cursorAfter })),
    nextCursor: page.nextCursor,
    hasMore: page.hasMore,
    bytesRead: page.bytesRead,
    readOperations: page.readOperations,
    recordsInspected: page.recordsInspected,
  };
}

export function listSearchJobs(
  options?: StrategySearchStoreOptions,
): StrategySearchJob[] {
  const root = resolveRoot(options);
  ensureDir(jobsDir(root));
  const index = readIndex(root);
  const out: StrategySearchJob[] = [];
  for (const row of index.jobs) {
    if (!isValidStrategySearchJobId(row.id)) continue;
    const job = getSearchJob(row.id, { rootDir: root });
    if (job) out.push(job);
  }
  return out;
}

export function saveSearchJob(
  job: StrategySearchJob,
  options?: StrategySearchStoreOptions,
): StrategySearchJob {
  assertStrategySearchJobId(job.id);
  assertConfig(job.config);
  const root = resolveRoot(options);
  return withJobWriteLock(root, job.id, () => {
  const existing = getSearchJob(job.id, { rootDir: root });
  const at = nowIso();
  const next: StrategySearchJob = {
    ...job,
    createdAt: existing?.createdAt ?? job.createdAt,
    updatedAt: at,
    failureMessage: job.status === "failed" ? job.failureMessage : null,
    ownerUserId: existing?.ownerUserId ?? job.ownerUserId ?? null,
  };
  return persistJob(root, next);
  });
}

type SearchJobPatch = Partial<Pick<
  StrategySearchJob,
  | "config"
  | "failureMessage"
  | "finishedAt"
  | "cancelRequestedAt"
  | "cancellationAcknowledgedAt"
  | "resultsPreserved"
>>;

/** Apply non-lifecycle fields to the latest job snapshot under its write lock. */
export function patchSearchJob(
  jobId: string,
  makePatch: (current: StrategySearchJob) => SearchJobPatch,
  options?: StrategySearchStoreOptions,
): StrategySearchJob {
  assertStrategySearchJobId(jobId);
  const root = resolveRoot(options);
  return withJobWriteLock(root, jobId, () => {
    const current = loadJobOrThrow(root, jobId);
    const next: StrategySearchJob = {
      ...current,
      ...makePatch(current),
      updatedAt: nowIso(),
      createdAt: current.createdAt,
      ownerUserId: current.ownerUserId,
    };
    return persistJob(root, next);
  });
}

export function requestPauseSearchJob(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchJob {
  return transitionJob(resolveRoot(options), jobId, "pause_requested");
}

export function markSearchJobPaused(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchJob {
  return transitionJob(resolveRoot(options), jobId, "paused");
}

export function markSearchJobInterrupted(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchJob {
  return transitionJob(resolveRoot(options), jobId, "interrupted");
}

export function resumeSearchJob(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchJob {
  const root = resolveRoot(options);
  return withJobWriteLock(root, jobId, () => {
  const current = loadJobOrThrow(root, jobId);
  if (current.status === "completed" || current.status === "cancelled") {
    throw new StrategySearchPersistenceError(
      "INVALID_TRANSITION",
      `cannot resume strategy-search job in terminal status: ${current.status}`,
    );
  }
  const retries = current.failureRetryCount ?? 0;
  if (!Number.isSafeInteger(retries) || retries < 0) {
    throw new StrategySearchPersistenceError(
      "CORRUPTED",
      `strategy-search retry counter is invalid: ${jobId}`,
      jobFilePath(root, jobId),
    );
  }
  if (current.status === "failed" && retries >= MAX_SEARCH_FAILURE_RETRIES) {
    throw new StrategySearchPersistenceError(
      "INVALID_TRANSITION",
      `maximum Search failure retry limit reached (${MAX_SEARCH_FAILURE_RETRIES})`,
      jobFilePath(root, jobId),
    );
  }
  // paused/interrupted → queued (resume) or failed → queued (recoverable retry)
  return transitionJob(root, jobId, "queued", {
    finishedAt: null,
    failureMessage: null,
    ...(current.status === "failed" ? { failureRetryCount: retries + 1 } : {}),
  });
  });
}

export function requestCancelSearchJob(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchJob {
  const root = resolveRoot(options);
  return withJobWriteLock(root, jobId, () => {
  const next = transitionJob(root, jobId, "cancel_requested");
  if (next.cancelRequestedAt) return next;
  return persistJob(root, {
    ...next,
    cancelRequestedAt: next.updatedAt,
  });
  });
}

export function markSearchJobCancelling(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchJob {
  return transitionJob(resolveRoot(options), jobId, "cancelling");
}

export function markSearchJobCancelled(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchJob {
  const root = resolveRoot(options);
  return withJobWriteLock(root, jobId, () => {
  const current = loadJobOrThrow(root, jobId);
  if (current.status === "cancelled") {
    // Ensure terminal cancel stamps exist even for legacy recoveries.
    if (
      current.cancellationAcknowledgedAt &&
      current.resultsPreserved === true &&
      current.finishedAt
    ) {
      return current;
    }
    const at = nowIso();
    return persistJob(root, {
      ...current,
      finishedAt: current.finishedAt ?? at,
      cancellationAcknowledgedAt: current.cancellationAcknowledgedAt ?? at,
      resultsPreserved: true,
      updatedAt: at,
    });
  }
  // Allow cancel_requested → cancelled or cancelling → cancelled.
  const cancelled = transitionJob(root, jobId, "cancelled");
  const at = cancelled.finishedAt ?? cancelled.updatedAt;
  return persistJob(root, {
    ...cancelled,
    cancelRequestedAt: cancelled.cancelRequestedAt ?? current.cancelRequestedAt,
    cancellationAcknowledgedAt: cancelled.cancellationAcknowledgedAt ?? at,
    resultsPreserved: true,
  });
  });
}

export function markSearchJobRunning(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchJob {
  return transitionJob(resolveRoot(options), jobId, "running");
}

export function markSearchJobCompleted(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchJob {
  return transitionJob(resolveRoot(options), jobId, "completed", {
    failureMessage: null,
  });
}

export function markSearchJobFailed(
  jobId: string,
  failureMessage: string,
  options?: StrategySearchStoreOptions,
): StrategySearchJob {
  if (typeof failureMessage !== "string" || failureMessage.trim() === "") {
    throw new Error("strategy-search failure message is required");
  }
  return transitionJob(resolveRoot(options), jobId, "failed", {
    failureMessage,
  });
}

/**
 * Re-open a completed job so the orchestrator can run the next search space.
 * Preserves checkpoint / trials; caller updates config + seenHashes before start.
 */
export function reopenSearchJobForNextSpace(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchJob {
  return transitionJob(resolveRoot(options), jobId, "queued", {
    finishedAt: null,
    failureMessage: null,
  });
}

export function saveSearchTrial(
  trial: StrategySearchTrial,
  options?: StrategySearchStoreOptions,
): StrategySearchTrial {
  assertStrategySearchJobId(trial.jobId);
  assertStrategySearchIteration(trial.iteration);
  const root = resolveRoot(options);
  const saveUnderJobLock = () =>
    withJobWriteLock(root, trial.jobId, () => {
      loadJobOrThrow(root, trial.jobId);
      const fp = trialFilePath(root, trial.jobId, trial.iteration);
      const existing = recoverReadJson<StrategySearchTrial>(fp, {
        allowMissing: true,
      });
      if (existing != null) {
        if (trialsEqual(existing, trial)) {
          return existing;
        }
        throw new StrategySearchPersistenceError(
          "TRIAL_CONFLICT",
          `strategy-search trial already exists with different contents: ${trial.jobId}#${trial.iteration}`,
          fp,
        );
      }
      recoverableWriteJson(fp, trial);
      return trial;
    });

  if (options?.executionOwnerId) {
    return withSearchExecutionOwnershipFence({
      rootDir: root,
      jobId: trial.jobId,
      ownerId: options.executionOwnerId,
      work: saveUnderJobLock,
    });
  }
  return saveUnderJobLock();
}

export function getSearchTrial(
  jobId: string,
  iteration: number,
  options?: StrategySearchStoreOptions,
): StrategySearchTrial | null {
  assertStrategySearchJobId(jobId);
  assertStrategySearchIteration(iteration);
  const root = resolveRoot(options);
  const fp = trialFilePath(root, jobId, iteration);
  const trial = options?.readOnly
    ? readJsonWithoutRecovery<StrategySearchTrial>(fp, true)
    : recoverReadJson<StrategySearchTrial>(fp, { allowMissing: true });
  return trial?.jobId === jobId && trial.iteration === iteration ? trial : null;
}

export function listSearchTrials(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchTrial[] {
  assertStrategySearchJobId(jobId);
  const root = resolveRoot(options);
  const dir = trialDirPath(root, jobId);
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((name) => /^\d{8}\.json$/.test(name))
    .sort();
  const out: StrategySearchTrial[] = [];
  for (const name of files) {
    const expectedIteration = Number(name.slice(0, 8));
    const trial = options?.readOnly
      ? readJsonWithoutRecovery<StrategySearchTrial>(path.join(dir, name), true)
      : recoverReadJson<StrategySearchTrial>(path.join(dir, name), { allowMissing: true });
    if (
      trial?.jobId === jobId &&
      trial.iteration === expectedIteration
    ) out.push(trial);
  }
  return out;
}

export function updateSearchCheckpoint(
  jobId: string,
  checkpoint: StrategySearchCheckpoint,
  options?: StrategySearchStoreOptions,
): StrategySearchJob {
  const root = resolveRoot(options);
  return withJobWriteLock(root, jobId, () => {
  const current = loadJobOrThrow(root, jobId);
  const at = nowIso();
  const next: StrategySearchJob = {
    ...current,
    checkpoint: {
      ...checkpoint,
      ...(current.checkpoint.researchOperations ? { researchOperations: current.checkpoint.researchOperations } : {}),
      updatedAt: checkpoint.updatedAt || at,
    },
    updatedAt: at,
    createdAt: current.createdAt,
    failureMessage: current.status === "failed" ? current.failureMessage : null,
  };
  return persistJob(root, next);
  });
}

/** Patch selected checkpoint fields from the latest locked checkpoint value. */
export function patchSearchCheckpoint(
  jobId: string,
  makePatch: (current: StrategySearchCheckpoint) => Partial<StrategySearchCheckpoint>,
  options?: StrategySearchStoreOptions,
): StrategySearchJob {
  const root = resolveRoot(options);
  return withJobWriteLock(root, jobId, () => {
    const current = loadJobOrThrow(root, jobId);
    const at = nowIso();
    const patch = makePatch(current.checkpoint);
    const next: StrategySearchJob = {
      ...current,
      checkpoint: {
        ...current.checkpoint,
        ...patch,
        updatedAt: patch.updatedAt || at,
      },
      updatedAt: at,
      createdAt: current.createdAt,
    };
    return persistJob(root, next);
  });
}

/**
 * Delete one Strategy Search job and its owned sidecars.
 * Scoped strictly to `<root>/jobs/<jobId>*` and `<root>/trials/<jobId>/`.
 * Never touches Strategy Management or SAFE strategy files.
 */
export function deleteSearchJob(
  jobId: string,
  options?: StrategySearchStoreOptions,
): void {
  const manifest = createSearchJobDeletionManifest(jobId, options);
  deleteSearchJobFromManifest(jobId, manifest, options);
}

function createLegacySearchJobDeletionManifest(
  jobId: string,
  options?: StrategySearchStoreOptions,
): LegacySearchJobDeletionManifest {
  assertStrategySearchJobId(jobId);
  const root = resolveRoot(options);
  const jobs = jobsDir(root);
  const trialDirectory = trialDirPath(root, jobId);
  const files = [
    jobFilePath(root, jobId),
    assertInsideRoot(root, path.join(jobs, `${jobId}.plan.json`)),
    assertInsideRoot(root, path.join(jobs, `${jobId}.execution.json`)),
    assertInsideRoot(root, path.join(jobs, `${jobId}.generations.json`)),
    assertInsideRoot(root, path.join(jobs, `${jobId}.top10.json`)),
    assertInsideRoot(root, path.join(jobs, `${jobId}.top10.history.jsonl`)),
    assertInsideRoot(root, path.join(jobs, `${jobId}.archive.json`)),
  ];
  const paths = [
    trialDirectory,
    ...files.flatMap((file) => [file, tmpPathFor(file), bakPathFor(file)]),
  ];
  for (const target of paths) assertInsideRoot(root, target);
  return { version: 1, jobId, rootDir: root, paths };
}

/** Validate an older durable deletion intent before upgrading its cleanup scope. */
export function upgradeSearchJobDeletionManifest(
  jobId: string,
  manifest: SearchJobDeletionManifest,
  options?: StrategySearchStoreOptions,
): SearchJobDeletionManifestV2 {
  const expected = createLegacySearchJobDeletionManifest(jobId, options);
  if (manifest.version !== 1 || manifest.jobId !== jobId ||
      manifest.rootDir !== expected.rootDir ||
      JSON.stringify(manifest.paths) !== JSON.stringify(expected.paths)) {
    throw new StrategySearchPersistenceError(
      "CORRUPTED",
      "Legacy Search deletion manifest does not match its canonical target.",
    );
  }
  return createSearchJobDeletionManifest(jobId, options);
}

function escapedRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function observedDurableWriteTemps(target: string, root: string): string[] {
  const directory = path.dirname(target);
  if (!fs.existsSync(directory)) return [];
  const pattern = new RegExp(`^${escapedRegExp(path.basename(target))}\\.tmp\\.\\d+\\.[a-f0-9-]{36}$`, "i");
  return fs.readdirSync(directory)
    .filter((name) => pattern.test(name))
    .map((name) => assertInsideRoot(root, path.join(directory, name)));
}

/** Exact, root-confined set of current job-owned files and directories. */
export function createSearchJobDeletionManifest(
  jobId: string,
  options?: StrategySearchStoreOptions,
): SearchJobDeletionManifestV2 {
  assertStrategySearchJobId(jobId);
  const root = resolveRoot(options);
  const jobs = jobsDir(root);
  const files = [
    jobFilePath(root, jobId),
    assertInsideRoot(root, path.join(jobs, `${jobId}.plan.json`)),
    assertInsideRoot(root, path.join(jobs, `${jobId}.execution.json`)),
    assertInsideRoot(root, path.join(jobs, `${jobId}.generations.json`)),
    assertInsideRoot(root, path.join(jobs, `${jobId}.top10.json`)),
    assertInsideRoot(root, path.join(jobs, `${jobId}.top10.history.jsonl`)),
    assertInsideRoot(root, path.join(jobs, `${jobId}.archive.json`)),
    assertInsideRoot(root, path.join(jobs, `${jobId}.checkpoint.json`)),
    assertInsideRoot(root, path.join(jobs, `${jobId}.heldout-validation.json`)),
    assertInsideRoot(root, path.join(jobs, `${jobId}.heldout-candidate-set.json`)),
    assertInsideRoot(root, path.join(jobs, `${jobId}.walk-forward.json`)),
    assertInsideRoot(root, path.join(jobs, `${jobId}.walk-forward-run.json`)),
  ];
  const directories = [
    trialDirPath(root, jobId),
    assertInsideRoot(root, path.join(jobs, `${jobId}.data-evidence`)),
  ];
  const paths = files.flatMap((file) => [
    file,
    tmpPathFor(file),
    bakPathFor(file),
    ...observedDurableWriteTemps(file, root),
  ]);
  for (const target of [...paths, ...directories]) assertInsideRoot(root, target);
  return { version: 2, jobId, rootDir: root, paths, directories };
}

/**
 * Replay an exact deletion manifest. Missing artifacts are idempotent; other
 * filesystem failures surface so callers cannot report a partial deletion as
 * complete. The manifest must equal the canonical path set for this job.
 */
export function deleteSearchJobFromManifest(
  jobId: string,
  manifest: SearchJobDeletionManifest,
  options?: StrategySearchStoreOptions,
): void {
  const root = resolveRoot(options);
  const expected = createSearchJobDeletionManifest(jobId, options);
  const legacy = createLegacySearchJobDeletionManifest(jobId, options);
  const expectedDynamicTemp = (candidate: string): boolean => {
    const basename = path.basename(candidate);
    const allowedTargets = expected.paths
      .filter((entry) => !/\.tmp\.\d+\.[a-f0-9-]{36}$/i.test(entry))
      .filter((entry) => !entry.endsWith(".tmp") && !entry.endsWith(".bak"))
      .map((entry) => `${path.basename(entry)}.tmp`);
    return path.dirname(candidate) === path.join(root, "jobs") &&
      allowedTargets.some((prefix) => new RegExp(`^${escapedRegExp(prefix)}\\.\\d+\\.[a-f0-9-]{36}$`, "i").test(basename));
  };
  const fixedExpectedPaths = expected.paths.filter((entry) =>
    !/\.tmp\.\d+\.[a-f0-9-]{36}$/i.test(entry),
  );
  const manifestFixedPaths = manifest.version === 2
    ? manifest.paths.filter((entry) => !/\.tmp\.\d+\.[a-f0-9-]{36}$/i.test(entry))
    : [];
  const isExpectedV2 = manifest.version === 2 &&
    manifest.jobId === jobId && manifest.rootDir === root &&
    JSON.stringify(manifestFixedPaths) === JSON.stringify(fixedExpectedPaths) &&
    manifest.paths.every((entry) => {
      try { assertInsideRoot(root, entry); } catch { return false; }
      return fixedExpectedPaths.includes(entry) || expectedDynamicTemp(entry);
    }) &&
    JSON.stringify(manifest.directories) === JSON.stringify(expected.directories);
  const isExpectedV1 = manifest.version === 1 &&
    manifest.jobId === jobId && manifest.rootDir === root &&
    JSON.stringify(manifest.paths) === JSON.stringify(legacy.paths);
  if (!isExpectedV1 && !isExpectedV2) {
    throw new StrategySearchPersistenceError("CORRUPTED", "Search deletion manifest does not match its canonical target.");
  }
  const directoryPaths = isExpectedV2
    ? (manifest as SearchJobDeletionManifestV2).directories
    : [legacy.paths[0]!];
  const filePaths = isExpectedV2
    ? manifest.paths
    : legacy.paths.slice(1);
  if (!directoryPaths.length) throw new StrategySearchPersistenceError("CORRUPTED", "Search deletion manifest is empty.");
  return withJobWriteLock(root, jobId, () => {
    for (const target of directoryPaths) {
      try {
        fs.rmSync(target, { recursive: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    for (const target of filePaths) {
      try {
        fs.unlinkSync(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }

    withIndexWriteLock(root, () => {
      const index = readIndex(root);
      const nextJobs = index.jobs.filter((row) => row.id !== jobId);
      recoverableWriteJson(indexPath(root), {
        version: 1 as const,
        updatedAt: nowIso(),
        jobs: nextJobs,
      });
    });
  });
}
