import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { backtestsRoot } from "../storage/runtimePaths";
import type { BacktestExecutionJobStatus } from "./backtestExecutionJobStore";

export const BACKTEST_JOB_STATUSES = [
  "queued", "running", "cancel_requested", "finalizing", "interrupted", "completed", "failed", "cancelled",
] as const satisfies readonly BacktestExecutionJobStatus[];

const MAX_DIRECTORY_ENTRIES = 500;
const MAX_RECORD_BYTES = 128 * 1024;
const JOB_ID = /^btx_[a-z0-9]+_[a-f0-9]{12}$/;
const HASH = /^[a-f0-9]{64}$/;

export type BacktestInspectionFilters = {
  status?: BacktestExecutionJobStatus;
  strategyId?: string;
  requestHash?: string;
  createdFrom?: number;
  createdTo?: number;
};

type InspectionRow = {
  id: string;
  status: BacktestExecutionJobStatus | null;
  createdAt: string | null;
  updatedAt: string | null;
  strategyId: string | null;
  requestHash: string | null;
  savedRunId: string | null;
  resultPresence: "PRESENT_UNVERIFIED" | "MISSING" | "MISSING_LINK" | "NOT_LINKED" | "UNKNOWN";
  legacyMetadataIncomplete: boolean;
};

function digest(value: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

// Never use getBacktestExecutionJob/readJobFile here: those paths may recover
// atomic files and acquire a write lock. Open only the committed file, no links.
function readRecord(file: string): Record<string, unknown> {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const before = fs.fstatSync(fd);
    if (!before.isFile() || before.size < 1 || before.size > MAX_RECORD_BYTES) throw new Error("invalid record");
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!n) throw new Error("incomplete record");
      offset += n;
    }
    const after = fs.fstatSync(fd);
    const current = fs.lstatSync(file);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino ||
        current.ino !== before.ino || current.dev !== before.dev) throw new Error("changed record");
    const parsed: unknown = JSON.parse(bytes.toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid record");
    return parsed as Record<string, unknown>;
  } finally {
    fs.closeSync(fd);
  }
}

function safeDate(value: unknown): string | null {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString() === value ? value : null;
}

function resultPresence(root: string, id: string | null, status: string | null): InspectionRow["resultPresence"] {
  if (!id) return status === "completed" ? "MISSING_LINK" : "NOT_LINKED";
  if (!/^bt_[A-Za-z0-9_-]+$/.test(id)) return "UNKNOWN";
  try {
    const stat = fs.lstatSync(path.join(root, `${id}.json`));
    return stat.isFile() && !stat.isSymbolicLink() ? "PRESENT_UNVERIFIED" : "UNKNOWN";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "MISSING" : "UNKNOWN";
  }
}

export function inspectBacktestJobs(input: {
  actorId: string;
  scope: "owner" | "legacy";
  filters?: BacktestInspectionFilters;
  limit?: number;
  cursor?: string | null;
}) {
  const { actorId, scope, filters = {} } = input;
  if (!actorId) throw new Error("ACTOR_REQUIRED");
  const limit = Math.max(1, Math.min(100, Math.floor(input.limit ?? 50)));
  const root = backtestsRoot();
  const dir = path.join(root, "execution-jobs");
  const rows: InspectionRow[] = [];
  let unreadable = false;
  let scanLimited = false;
  let changed = false;
  let unavailable = false;
  let legacyIncomplete = false;
  let names: string[] = [];
  let directoryBefore: fs.Stats | null = null;
  try {
    // A missing root is not an empty inventory. No mkdir, recovery, or locks.
    if (!fs.statSync(root).isDirectory()) throw new Error("unavailable root");
    let before: fs.Stats | null = null;
    try {
      before = fs.lstatSync(dir);
      directoryBefore = before;
      if (!before.isDirectory() || before.isSymbolicLink()) throw new Error("invalid job directory");
      const directory = fs.opendirSync(dir);
      try {
        for (let i = 0; i <= MAX_DIRECTORY_ENTRIES; i++) {
          const entry = directory.readSync();
          if (!entry) break;
          if (i === MAX_DIRECTORY_ENTRIES) { scanLimited = true; break; }
          if (entry.name.endsWith(".json")) {
            if (JOB_ID.test(entry.name.slice(0, -5))) names.push(entry.name);
            else unreadable = true; // An unrecognized record prevents a complete inventory claim.
          }
        }
      } finally { directory.closeSync(); }
      const after = fs.statSync(dir);
      changed = before.ino !== after.ino || before.mtimeMs !== after.mtimeMs;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || before) throw error;
    }
  } catch { unavailable = true; }

  names = names.sort();
  for (const name of names) {
    const id = name.slice(0, -5);
    try {
      const record = readRecord(path.join(dir, name));
      const owner = typeof record.ownerUserId === "string" && record.ownerUserId.trim() ? record.ownerUserId.trim() : null;
      // An ownerless record cannot be attributed to any ordinary user.
      // Its existence prevents a claim of complete owner-scoped evidence.
      if (!owner) legacyIncomplete = true;
      if (scope === "owner" ? owner !== actorId : owner !== null) continue;
      if (record.id !== id) throw new Error("invalid identity");
      const status = BACKTEST_JOB_STATUSES.includes(record.status as BacktestExecutionJobStatus)
        ? record.status as BacktestExecutionJobStatus : null;
      const strategyId = typeof record.strategyId === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(record.strategyId) ? record.strategyId : null;
      const requestHash = typeof record.requestHash === "string" && HASH.test(record.requestHash) ? record.requestHash : null;
      const createdAt = safeDate(record.createdAt);
      const incomplete = record.version !== 1 || !status || !strategyId || !requestHash || !createdAt || !owner;
      if (incomplete) legacyIncomplete = true;
      if (filters.status && status !== filters.status || filters.strategyId && strategyId !== filters.strategyId ||
          filters.requestHash && requestHash !== filters.requestHash ||
          filters.createdFrom != null && (!createdAt || Date.parse(createdAt) < filters.createdFrom) ||
          filters.createdTo != null && (!createdAt || Date.parse(createdAt) > filters.createdTo)) continue;
      const savedRunId = typeof record.savedRunId === "string" && /^bt_[A-Za-z0-9_-]{1,120}$/.test(record.savedRunId) ? record.savedRunId : null;
      rows.push({ id, status, createdAt, updatedAt: safeDate(record.updatedAt), strategyId, requestHash,
        savedRunId, resultPresence: record.savedRunId != null && !savedRunId ? "UNKNOWN" : resultPresence(root, savedRunId, status), legacyMetadataIncomplete: incomplete });
    } catch { unreadable = true; }
  }
  if (directoryBefore) {
    try {
      const after = fs.lstatSync(dir);
      changed ||= directoryBefore.ino !== after.ino || directoryBefore.mtimeMs !== after.mtimeMs;
    } catch { changed = true; }
  }
  const quality = { unavailable, scanLimited, changed, unreadable, legacyIncomplete };
  const fingerprint = digest({ actorId, scope, filters, rows, quality });
  let offset = 0;
  if (input.cursor) {
    try {
      if (input.cursor.length > 256 || !/^[A-Za-z0-9_-]+$/.test(input.cursor)) throw new Error();
      const cursor = JSON.parse(Buffer.from(input.cursor, "base64url").toString("utf8")) as { offset?: unknown; fingerprint?: unknown };
      if (!Number.isSafeInteger(cursor.offset) || (cursor.offset as number) < 1 || (cursor.offset as number) > rows.length || cursor.fingerprint !== fingerprint) throw new Error();
      offset = cursor.offset as number;
    } catch { throw new Error("STALE_OR_INVALID_CURSOR"); }
  }
  const end = Math.min(rows.length, offset + limit);
  const nextCursor = end < rows.length ? Buffer.from(JSON.stringify({ offset: end, fingerprint })).toString("base64url") : null;
  const completeness = unavailable ? "UNAVAILABLE" : scanLimited || changed || unreadable || legacyIncomplete || nextCursor ? "PARTIAL" : "COMPLETE_WITHIN_SCOPE";
  return { observedAt: new Date().toISOString(), scope, completeness, consistency: "BEST_EFFORT_NON_ATOMIC" as const,
    quality, items: rows.slice(offset, end), nextCursor, pagination: { offset, returned: end - offset, exhausted: nextCursor === null }, matchedInInspectedScope: rows.length,
    limits: { directoryEntries: MAX_DIRECTORY_ENTRIES, recordBytes: MAX_RECORD_BYTES, pageSize: limit },
    resultPresenceMeaning: "File presence only; result ownership and contents are not verified." };
}
