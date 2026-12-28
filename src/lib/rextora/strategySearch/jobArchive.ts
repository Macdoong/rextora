/**
 * Soft-archive Research Jobs when hard deletion is unsafe.
 * Archived jobs remain on disk under jobs/ with status metadata in a sidecar.
 */

import fs from "node:fs";
import path from "node:path";
import {
  getSearchJob,
  listSearchJobs,
  writeDurableJsonPayload,
  type StrategySearchStoreOptions,
} from "./jobStore";
import { writeDeletionAuditOnce } from "./deletionSafety";
import { withResearchReferenceGraphLock } from "./researchReferenceLock";
import { strategySearchRoot } from "../storage/runtimePaths";
import { assertStrategySearchJobId, isValidStrategySearchJobId } from "./searchId";

export interface JobArchiveRecord {
  jobId: string;
  archivedAt: string;
  reason: string;
  previousStatus: string;
  restoredAt?: string | null;
}

const ARCHIVABLE_JOB_STATUSES = new Set([
  "queued", "running", "interrupted", "pause_requested", "paused",
  "cancel_requested", "cancelling", "cancelled", "completed", "failed",
]);

function defaultRoot(): string {
  return strategySearchRoot();
}

function resolveRoot(options?: StrategySearchStoreOptions): string {
  return path.resolve(options?.rootDir ?? defaultRoot());
}

function archivePath(root: string, jobId: string): string {
  return path.join(root, "jobs", `${jobId}.archive.json`);
}

function readArchiveRecord(filePath: string, jobId: string): JobArchiveRecord | null {
  if (!fs.existsSync(filePath)) return null;
  let value: unknown;
  try {
    value = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    throw new Error(`archive record is corrupt: ${jobId}`);
  }
  if (
    !value ||
    typeof value !== "object" ||
    (value as JobArchiveRecord).jobId !== jobId ||
    typeof (value as JobArchiveRecord).archivedAt !== "string" ||
    typeof (value as JobArchiveRecord).reason !== "string" ||
    typeof (value as JobArchiveRecord).previousStatus !== "string"
  ) {
    throw new Error(`archive record is invalid: ${jobId}`);
  }
  return value as JobArchiveRecord;
}

function persistArchiveRecord(filePath: string, record: JobArchiveRecord): void {
  writeDurableJsonPayload(filePath, JSON.stringify(record, null, 2));
}

function archiveOperationId(record: JobArchiveRecord): string {
  return `search-job-archive:${record.jobId}:${record.archivedAt}`;
}

function restoreOperationId(record: JobArchiveRecord): string {
  return `search-job-restore:${record.jobId}:${record.restoredAt}`;
}

/** Strictly read an existing archive lifecycle record for recovery decisions. */
export function getJobArchiveRecord(
  jobId: string,
  options?: StrategySearchStoreOptions,
): JobArchiveRecord | null {
  return readArchiveRecord(archivePath(resolveRoot(options), jobId), jobId);
}

/** Strict O_RDONLY archive metadata read for safe verification routes. */
export function getJobArchiveRecordReadOnly(
  jobId: string,
  options?: StrategySearchStoreOptions,
): JobArchiveRecord | null {
  assertStrategySearchJobId(jobId);
  const filePath = archivePath(resolveRoot(options), jobId);
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 64 * 1024) {
      throw new Error(`archive record is invalid: ${jobId}`);
    }
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const read = fs.readSync(fd, buffer, offset, buffer.length - offset, null);
      if (read <= 0) throw new Error(`archive record is unreadable: ${jobId}`);
      offset += read;
    }
    const value: unknown = JSON.parse(buffer.toString("utf8"));
    if (
      !value || typeof value !== "object" || Array.isArray(value) ||
      (value as JobArchiveRecord).jobId !== jobId ||
      typeof (value as JobArchiveRecord).archivedAt !== "string" ||
      !Number.isFinite(Date.parse((value as JobArchiveRecord).archivedAt)) ||
      typeof (value as JobArchiveRecord).reason !== "string" ||
      typeof (value as JobArchiveRecord).previousStatus !== "string" ||
      !ARCHIVABLE_JOB_STATUSES.has((value as JobArchiveRecord).previousStatus) ||
      ((value as JobArchiveRecord).restoredAt != null &&
        (typeof (value as JobArchiveRecord).restoredAt !== "string" ||
          !Number.isFinite(Date.parse((value as JobArchiveRecord).restoredAt!))))
    ) throw new Error(`archive record is invalid: ${jobId}`);
    return value as JobArchiveRecord;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function isJobArchived(
  jobId: string,
  options?: StrategySearchStoreOptions,
): boolean {
  const fp = archivePath(resolveRoot(options), jobId);
  if (!fs.existsSync(fp)) return false;
  try {
    const rec = JSON.parse(fs.readFileSync(fp, "utf8")) as JobArchiveRecord;
    return !rec.restoredAt;
  } catch {
    return false;
  }
}

export function archiveResearchJob(
  jobId: string,
  reason: string,
  options?: StrategySearchStoreOptions,
): JobArchiveRecord {
  const root = resolveRoot(options);
  return withResearchReferenceGraphLock(options, () => {
    const target = archivePath(root, jobId);
    const existing = readArchiveRecord(target, jobId);
    if (existing && !existing.restoredAt) {
      // Exact retries preserve the first committed archive intent. Replaying
      // the deterministic audit identity completes a crash-lost audit only.
      writeDeletionAuditOnce(
        {
          action: "archive",
          jobId,
          reason: existing.reason,
          previousStatus: existing.previousStatus,
          archivedAt: existing.archivedAt,
        },
        archiveOperationId(existing),
        options,
      );
      return existing;
    }

    const job = getSearchJob(jobId, options);
    if (!job) {
      throw new Error(`strategy-search job not found: ${jobId}`);
    }
    if (
      job.status === "running" ||
      job.status === "queued" ||
      job.status === "interrupted"
    ) {
      throw new Error("active jobs cannot be archived; stop or cancel first");
    }
    const previousArchiveMs = existing ? Date.parse(existing.archivedAt) : Number.NaN;
    const archivedAtMs = Math.max(
      Date.now(),
      Number.isFinite(previousArchiveMs) ? previousArchiveMs + 1 : 0,
    );
    const record: JobArchiveRecord = {
      jobId,
      archivedAt: new Date(archivedAtMs).toISOString(),
      reason,
      previousStatus: job.status,
      restoredAt: null,
    };
    fs.mkdirSync(path.join(root, "jobs"), { recursive: true });
    persistArchiveRecord(target, record);
    writeDeletionAuditOnce(
      {
        action: "archive",
        jobId,
        reason: record.reason,
        previousStatus: record.previousStatus,
        archivedAt: record.archivedAt,
      },
      archiveOperationId(record),
      options,
    );
    return record;
  });
}

export function restoreArchivedResearchJob(
  jobId: string,
  options?: StrategySearchStoreOptions,
): JobArchiveRecord {
  const root = resolveRoot(options);
  const fp = archivePath(root, jobId);
  return withResearchReferenceGraphLock(options, () => {
    const prev = readArchiveRecord(fp, jobId);
    if (!prev) throw new Error(`archive record not found: ${jobId}`);
    const next: JobArchiveRecord = prev.restoredAt
      ? prev
      : { ...prev, restoredAt: new Date().toISOString() };
    if (!prev.restoredAt) persistArchiveRecord(fp, next);
    writeDeletionAuditOnce(
      {
        action: "restore_archive",
        jobId,
        archivedAt: next.archivedAt,
        restoredAt: next.restoredAt,
      },
      restoreOperationId(next),
      options,
    );
    return next;
  });
}

/** A corrupt sidecar must not erase valid records or imply a complete inventory. */
export function readArchivedResearchInventory(
  options?: StrategySearchStoreOptions,
): { records: JobArchiveRecord[]; complete: boolean } {
  const root = resolveRoot(options);
  const jobsDir = path.join(root, "jobs");
  const out: JobArchiveRecord[] = [];
  let names: string[];
  try {
    const stat = fs.lstatSync(jobsDir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return { records: [], complete: false };
    names = fs.readdirSync(jobsDir);
  } catch (error) {
    return { records: [], complete: (error as NodeJS.ErrnoException).code === "ENOENT" };
  }
  let complete = true;
  for (const name of names) {
    if (!name.endsWith(".archive.json")) continue;
    const jobId = name.slice(0, -".archive.json".length);
    if (!isValidStrategySearchJobId(jobId)) { complete = false; continue; }
    try {
      const rec = getJobArchiveRecordReadOnly(jobId, options);
      if (!rec) { complete = false; continue; }
      if (!rec.restoredAt) out.push(rec);
    } catch {
      complete = false;
    }
  }
  return { records: out.sort((a, b) => b.archivedAt.localeCompare(a.archivedAt)), complete };
}

export function listArchivedResearchJobs(options?: StrategySearchStoreOptions): JobArchiveRecord[] {
  return readArchivedResearchInventory(options).records;
}

/** Active (non-archived) jobs for UI history lists. */
export function listVisibleResearchJobs(
  options?: StrategySearchStoreOptions,
) {
  return listSearchJobs(options).filter((j) => !isJobArchived(j.id, options));
}
