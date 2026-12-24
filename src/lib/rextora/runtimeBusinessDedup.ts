import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { rextoraDataRoot } from "./storage/runtimePaths";

export type BusinessDedupDomain = "bot-start" | "scheduler-occurrence";
export type BusinessDedupStatus = "active" | "completed" | "failed" | "interrupted";

export interface BusinessDedupRecord {
  version: 1;
  domain: BusinessDedupDomain;
  ownerScope: string;
  businessKeyHash: string;
  requestId: string;
  pid: number;
  status: BusinessDedupStatus;
  startedAt: string;
  finishedAt: string | null;
  outcomeCode: string | null;
}

export type BusinessDedupClaimResult =
  | {
      allowed: true;
      record: BusinessDedupRecord;
      finish: (outcome: "completed" | "failed" | "interrupted", outcomeCode?: string) => BusinessDedupRecord;
    }
  | {
      allowed: false;
      reason: "ALREADY_ACTIVE" | "ALREADY_COMPLETED" | "PREVIOUS_INTERRUPTED" | "DEDUP_STORE_UNAVAILABLE";
      existing: BusinessDedupRecord | null;
    };

const DEDUP_DIRNAME = "runtime-business-dedup";
const MAX_RECORD_BYTES = 16 * 1024;

function dedupDir(rootDir?: string): string {
  return path.join(path.resolve(rootDir ?? rextoraDataRoot()), DEDUP_DIRNAME);
}

function keyDigest(domain: BusinessDedupDomain, ownerScope: string, businessKey: string): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify([domain, ownerScope, businessKey]))
    .digest("hex");
}

function recordPath(domain: BusinessDedupDomain, ownerScope: string, businessKey: string, rootDir?: string): string {
  return path.join(dedupDir(rootDir), domain, `${keyDigest(domain, ownerScope, businessKey)}.json`);
}

function isPidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readRecordBoundedNoFollow(filePath: string): BusinessDedupRecord | null {
  let fd: number | undefined;
  try {
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
    fd = fs.openSync(filePath, flags);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_RECORD_BYTES) return null;
    const text = fs.readFileSync(fd, "utf8");
    const parsed = JSON.parse(text) as BusinessDedupRecord;
    if (parsed.version !== 1 || !parsed.domain || !parsed.businessKeyHash || !parsed.status) return null;
    return parsed;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function writeRecordAtomic(filePath: string, record: BusinessDedupRecord): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

/**
 * Atomic cross-process claim for non-protective business intents and scheduled
 * occurrences. Never use this helper to suppress legitimate protective actions.
 */
export function claimBusinessExecutionIdentity(input: {
  domain: BusinessDedupDomain;
  ownerScope: string;
  businessKey: string;
  requestId?: string;
  releaseOnComplete?: boolean;
  rootDir?: string;
}): BusinessDedupClaimResult {
  const ownerScope = input.ownerScope.trim() || "default";
  const businessKey = input.businessKey.trim();
  if (!businessKey) {
    return { allowed: false, reason: "DEDUP_STORE_UNAVAILABLE", existing: null };
  }
  const filePath = recordPath(input.domain, ownerScope, businessKey, input.rootDir);
  const digest = keyDigest(input.domain, ownerScope, businessKey);
  const now = new Date().toISOString();
  const record: BusinessDedupRecord = {
    version: 1,
    domain: input.domain,
    ownerScope,
    businessKeyHash: digest,
    requestId: input.requestId?.trim() || crypto.randomUUID(),
    pid: process.pid,
    status: "active",
    startedAt: now,
    finishedAt: null,
    outcomeCode: null,
  };

  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  } catch {
    return { allowed: false, reason: "DEDUP_STORE_UNAVAILABLE", existing: null };
  }

  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
    fs.writeFileSync(fd, JSON.stringify(record, null, 2) + "\n", "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "EEXIST") {
      return { allowed: false, reason: "DEDUP_STORE_UNAVAILABLE", existing: null };
    }
    const existing = readRecordBoundedNoFollow(filePath);
    if (!existing) {
      return { allowed: false, reason: "DEDUP_STORE_UNAVAILABLE", existing: null };
    }
    if (existing.status === "completed") {
      return { allowed: false, reason: "ALREADY_COMPLETED", existing };
    }
    if (existing.status === "interrupted") {
      return { allowed: false, reason: "PREVIOUS_INTERRUPTED", existing };
    }
    if (existing.status === "active") {
      if (!isPidAlive(existing.pid)) {
        // Explicit fail-closed interrupted transition: never assume success for a dead PID.
        const interrupted: BusinessDedupRecord = {
          ...existing,
          status: "interrupted",
          finishedAt: new Date().toISOString(),
          outcomeCode: "OWNER_PID_DEAD",
        };
        try { writeRecordAtomic(filePath, interrupted); } catch {}
        return { allowed: false, reason: "PREVIOUS_INTERRUPTED", existing: interrupted };
      }
      return { allowed: false, reason: "ALREADY_ACTIVE", existing };
    }
    return { allowed: false, reason: "PREVIOUS_INTERRUPTED", existing };
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }

  let finished = false;
  return {
    allowed: true,
    record,
    finish(outcome, outcomeCode) {
      if (finished) return record;
      finished = true;
      const updated: BusinessDedupRecord = {
        ...record,
        status: outcome,
        finishedAt: new Date().toISOString(),
        outcomeCode: outcomeCode ?? null,
      };
      if (input.releaseOnComplete && outcome !== "interrupted") {
        try {
          fs.unlinkSync(filePath);
          return updated;
        } catch {
          // Fall through to atomic write if unlink fails.
        }
      }
      try { writeRecordAtomic(filePath, updated); } catch {}
      return updated;
    },
  };
}

export function readBusinessExecutionIdentity(input: {
  domain: BusinessDedupDomain;
  ownerScope: string;
  businessKey: string;
  rootDir?: string;
}): BusinessDedupRecord | null {
  return readRecordBoundedNoFollow(
    recordPath(input.domain, input.ownerScope.trim() || "default", input.businessKey.trim(), input.rootDir),
  );
}
