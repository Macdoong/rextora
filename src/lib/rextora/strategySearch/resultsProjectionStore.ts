import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { ResearchResultsSummary } from "./researchResultsSummary";
import {
  getSearchJob,
  withSearchJobWriteLock,
  type StrategySearchStoreOptions,
} from "./jobStore";
import type { StrategySearchJob } from "./types";
import { assertStrategySearchJobId } from "./searchId";
import { strategySearchRoot } from "../storage/runtimePaths";
import { writeDurableJsonPayload } from "./durableJsonWrite";

export const RESEARCH_RESULTS_PROJECTION_VERSION = 1 as const;
export const RESEARCH_RESULTS_PROJECTION_MAX_FILE_BYTES = 8 * 1024 * 1024;
export const RESEARCH_RESULTS_PROJECTION_MAX_RECORDS = 20_000;
export const RESEARCH_RESULTS_PROJECTION_READ_CHUNK_BYTES = 256 * 1024;
const MAX_READ_OPERATIONS = 64;

export type ResearchResultsProjectionCompleteness =
  | "complete"
  | "partial"
  | "unavailable";

export interface ResearchResultsProjectionSource {
  jobId: string;
  ownerUserId: string | null;
  jobUpdatedAt: string;
  checkpointUpdatedAt: string;
  status: string;
  completedIterations: number;
  nextIteration: number;
}

export interface ResearchResultsProjection {
  schemaVersion: typeof RESEARCH_RESULTS_PROJECTION_VERSION;
  jobId: string;
  ownerUserId: string | null;
  createdAt: string;
  source: ResearchResultsProjectionSource;
  sourceFingerprint: string;
  completeness: ResearchResultsProjectionCompleteness;
  reason: string | null;
  recordCount: number;
  summary: ResearchResultsSummary | null;
}

export interface ResearchResultsProjectionWriteResult {
  written: boolean;
  completeness: ResearchResultsProjectionCompleteness | "stale";
  bytesWritten: number;
  recordCount: number;
  reason: string | null;
}

export interface ResearchResultsProjectionReadResult {
  projection: ResearchResultsProjection;
  bytesRead: number;
  readOperations: number;
  fileCount: 1;
}

export class ResearchResultsProjectionReadError extends Error {
  readonly code: "CORRUPTED" | "OVERSIZED" | "UNSUPPORTED";

  constructor(code: ResearchResultsProjectionReadError["code"], message: string) {
    super(message);
    this.name = "ResearchResultsProjectionReadError";
    this.code = code;
  }
}

function resolveRoot(options?: StrategySearchStoreOptions): string {
  return path.resolve(options?.rootDir ?? strategySearchRoot());
}

export function researchResultsProjectionPath(
  jobId: string,
  options?: StrategySearchStoreOptions,
): string {
  assertStrategySearchJobId(jobId);
  return path.join(resolveRoot(options), "jobs", `${jobId}.results-projection.json`);
}

function sourceFromJob(job: StrategySearchJob): ResearchResultsProjectionSource {
  return {
    jobId: job.id,
    ownerUserId: job.ownerUserId?.trim() || null,
    jobUpdatedAt: job.updatedAt,
    checkpointUpdatedAt: job.checkpoint.updatedAt,
    status: job.status,
    completedIterations: job.checkpoint.completedIterations,
    nextIteration: job.checkpoint.nextIteration,
  };
}

export function researchResultsProjectionSourceFingerprint(
  source: ResearchResultsProjectionSource,
): string {
  return createHash("sha256").update(JSON.stringify(source)).digest("hex");
}

export function researchResultsProjectionIsStale(
  projection: ResearchResultsProjection,
  job: StrategySearchJob,
): boolean {
  const current = sourceFromJob(job);
  return (
    projection.jobId !== job.id ||
    projection.ownerUserId !== current.ownerUserId ||
    projection.sourceFingerprint !== researchResultsProjectionSourceFingerprint(current)
  );
}

function countArrayRecords(value: unknown): number {
  const pending: unknown[] = [value];
  const visited = new Set<object>();
  let records = 0;
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || typeof current !== "object") continue;
    if (visited.has(current)) continue;
    visited.add(current);
    if (Array.isArray(current)) {
      records += current.length;
      if (records > RESEARCH_RESULTS_PROJECTION_MAX_RECORDS) return records;
      for (const item of current) pending.push(item);
    } else {
      for (const item of Object.values(current as Record<string, unknown>)) pending.push(item);
    }
  }
  return records;
}

function projectionFor(input: {
  job: StrategySearchJob;
  completeness: ResearchResultsProjectionCompleteness;
  reason?: string | null;
  summary?: ResearchResultsSummary | null;
  recordCount?: number;
}): ResearchResultsProjection {
  const source = sourceFromJob(input.job);
  return {
    schemaVersion: RESEARCH_RESULTS_PROJECTION_VERSION,
    jobId: input.job.id,
    ownerUserId: source.ownerUserId,
    createdAt: new Date().toISOString(),
    source,
    sourceFingerprint: researchResultsProjectionSourceFingerprint(source),
    completeness: input.completeness,
    reason: input.reason ?? null,
    recordCount: input.recordCount ?? 0,
    summary: input.summary ?? null,
  };
}

function encodedProjection(projection: ResearchResultsProjection): {
  payload: string;
  bytes: number;
} {
  const payload = JSON.stringify(projection);
  return { payload, bytes: Buffer.byteLength(payload, "utf8") };
}

function writeProjectionUnderJobLock(input: {
  jobId: string;
  options?: StrategySearchStoreOptions;
  expectedFingerprint: string;
  summary: ResearchResultsSummary | null;
  completeness: ResearchResultsProjectionCompleteness;
  reason?: string | null;
  onlyIfMissing?: boolean;
}): ResearchResultsProjectionWriteResult {
  return withSearchJobWriteLock(input.jobId, input.options, (rootDir) => {
    const job = getSearchJob(input.jobId, { rootDir, readOnly: true });
    if (!job) {
      return { written: false, completeness: "unavailable", bytesWritten: 0, recordCount: 0, reason: "job_missing" };
    }
    const source = sourceFromJob(job);
    if (researchResultsProjectionSourceFingerprint(source) !== input.expectedFingerprint) {
      return { written: false, completeness: "stale", bytesWritten: 0, recordCount: 0, reason: "source_changed_during_projection" };
    }

    const targetPath = researchResultsProjectionPath(input.jobId, { rootDir });
    if (input.onlyIfMissing && fs.existsSync(targetPath)) {
      return { written: false, completeness: input.completeness, bytesWritten: 0, recordCount: 0, reason: "projection_already_exists" };
    }

    // Count the JSON representation rather than the in-memory object graph.
    // JSON serialization duplicates shared references, so the reader must see
    // the same array occurrence count that is persisted on disk.
    const recordCount = input.summary
      ? countArrayRecords(JSON.parse(JSON.stringify(input.summary)) as unknown)
      : 0;
    let projection = projectionFor({
      job,
      completeness: input.completeness,
      reason: input.reason,
      summary: input.summary,
      recordCount,
    });
    let encoded = encodedProjection(projection);
    if (recordCount > RESEARCH_RESULTS_PROJECTION_MAX_RECORDS) {
      projection = projectionFor({
        job,
        completeness: "unavailable",
        reason: "record_limit_exceeded",
      });
      encoded = encodedProjection(projection);
    }
    if (encoded.bytes > RESEARCH_RESULTS_PROJECTION_MAX_FILE_BYTES) {
      projection = projectionFor({
        job,
        completeness: "unavailable",
        reason: "byte_limit_exceeded",
      });
      encoded = encodedProjection(projection);
    }
    try {
      writeDurableJsonPayload(targetPath, encoded.payload);
    } catch (error) {
      return {
        written: false,
        completeness: "unavailable",
        bytesWritten: 0,
        recordCount: 0,
        reason: error instanceof Error ? "projection_write_failed" : "projection_write_failed",
      };
    }
    return {
      written: true,
      completeness: projection.completeness,
      bytesWritten: encoded.bytes,
      recordCount: projection.recordCount,
      reason: projection.reason,
    };
  });
}

export function saveResearchResultsProjection(input: {
  job: StrategySearchJob;
  summary: ResearchResultsSummary;
  completeness: "complete" | "partial";
  options?: StrategySearchStoreOptions;
}): ResearchResultsProjectionWriteResult {
  if (input.job.id !== input.summary.jobId) {
    return { written: false, completeness: "unavailable", bytesWritten: 0, recordCount: 0, reason: "job_identity_mismatch" };
  }
  return writeProjectionUnderJobLock({
    jobId: input.job.id,
    options: input.options,
    expectedFingerprint: researchResultsProjectionSourceFingerprint(sourceFromJob(input.job)),
    summary: input.summary,
    completeness: input.completeness,
  });
}

export function ensurePartialResearchResultsProjection(
  jobId: string,
  options?: StrategySearchStoreOptions,
): ResearchResultsProjectionWriteResult {
  const job = getSearchJob(jobId, { ...options, readOnly: true });
  if (!job) {
    return { written: false, completeness: "unavailable", bytesWritten: 0, recordCount: 0, reason: "job_missing" };
  }
  return writeProjectionUnderJobLock({
    jobId,
    options,
    expectedFingerprint: researchResultsProjectionSourceFingerprint(sourceFromJob(job)),
    summary: null,
    completeness: "partial",
    reason: "search_in_progress_summary_not_emitted",
    onlyIfMissing: true,
  });
}

function isProjection(value: unknown, jobId: string): value is ResearchResultsProjection {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Partial<ResearchResultsProjection>;
  if (
    candidate.schemaVersion !== RESEARCH_RESULTS_PROJECTION_VERSION ||
    candidate.jobId !== jobId ||
    (candidate.completeness !== "complete" && candidate.completeness !== "partial" && candidate.completeness !== "unavailable") ||
    typeof candidate.sourceFingerprint !== "string" ||
    !/^[a-f0-9]{64}$/.test(candidate.sourceFingerprint) ||
    !candidate.source || candidate.source.jobId !== jobId ||
    !Number.isSafeInteger(candidate.recordCount) ||
    (candidate.recordCount as number) < 0 ||
    (candidate.recordCount as number) > RESEARCH_RESULTS_PROJECTION_MAX_RECORDS ||
    typeof candidate.createdAt !== "string" || !Number.isFinite(Date.parse(candidate.createdAt))
  ) return false;
  if (candidate.summary !== null && (!candidate.summary || candidate.summary.jobId !== jobId)) return false;
  return true;
}

export function readResearchResultsProjectionReadOnly(
  jobId: string,
  options?: StrategySearchStoreOptions,
): ResearchResultsProjectionReadResult | null {
  assertStrategySearchJobId(jobId);
  const filePath = researchResultsProjectionPath(jobId, options);
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new ResearchResultsProjectionReadError("CORRUPTED", "projection file cannot be opened read-only");
  }
  try {
    const before = fs.fstatSync(fd);
    if (!before.isFile()) throw new ResearchResultsProjectionReadError("CORRUPTED", "projection is not a regular file");
    if (before.size < 2 || before.size > RESEARCH_RESULTS_PROJECTION_MAX_FILE_BYTES) {
      throw new ResearchResultsProjectionReadError("OVERSIZED", "projection exceeds the 8 MiB read limit or is empty");
    }
    const buffer = Buffer.alloc(before.size);
    let offset = 0;
    let readOperations = 0;
    while (offset < buffer.length) {
      if (readOperations >= MAX_READ_OPERATIONS) {
        throw new ResearchResultsProjectionReadError("OVERSIZED", "projection read operation limit exceeded");
      }
      const requested = Math.min(RESEARCH_RESULTS_PROJECTION_READ_CHUNK_BYTES, buffer.length - offset);
      const read = fs.readSync(fd, buffer, offset, requested, offset);
      readOperations += 1;
      if (read <= 0) throw new ResearchResultsProjectionReadError("CORRUPTED", "projection changed during read");
      offset += read;
    }
    const after = fs.fstatSync(fd);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino) {
      throw new ResearchResultsProjectionReadError("CORRUPTED", "projection changed during read");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(buffer.toString("utf8")) as unknown;
    } catch {
      throw new ResearchResultsProjectionReadError("CORRUPTED", "projection JSON is malformed");
    }
    if (!isProjection(parsed, jobId)) {
      const version = parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as { schemaVersion?: unknown }).schemaVersion
        : undefined;
      if (version !== RESEARCH_RESULTS_PROJECTION_VERSION) {
        throw new ResearchResultsProjectionReadError("UNSUPPORTED", "projection schema version is unsupported");
      }
      throw new ResearchResultsProjectionReadError("CORRUPTED", "projection metadata is invalid");
    }
    if (parsed.summary) {
      const measuredRecords = countArrayRecords(parsed.summary);
      if (measuredRecords > RESEARCH_RESULTS_PROJECTION_MAX_RECORDS || measuredRecords !== parsed.recordCount) {
        throw new ResearchResultsProjectionReadError("OVERSIZED", "projection record limit or record count is invalid");
      }
    }
    return {
      projection: parsed,
      bytesRead: before.size,
      readOperations,
      fileCount: 1,
    };
  } finally {
    fs.closeSync(fd);
  }
}
