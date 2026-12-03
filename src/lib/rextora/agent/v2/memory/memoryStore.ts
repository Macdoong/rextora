import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { rextoraDataRoot } from "@/src/lib/rextora/storage/runtimePaths";
import { sanitizeSessionId, withAgentSessionWriteLock } from "../session/sessionPersistence";
import type { VerifiedMemoryRecord } from "./memoryTypes";

const ACTIVE_RECORD_LIMIT = 500;
const ARCHIVE_LIMIT = 3;
const MEMORY_KINDS = new Set([
  "approved_goal", "approved_plan", "plan_diff", "completed_task", "actual_result",
  "failure_reason", "verified_lesson", "strategy_reference", "research_reference",
]);
const MEMORY_EVIDENCE_TYPES = new Set([
  "job", "run", "paper_session", "strategy", "plan", "task", "event",
]);
const SECRET_KEY = /(api.?key|secret|token|password|credential|private.?key|env)/i;
const SECRET_VALUE = /(sk-[a-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|-----BEGIN [A-Z ]+PRIVATE KEY-----)/i;

export function agentMemoryRoot(): string {
  const override = process.env.REXTORA_AGENT_MEMORY_DIR?.trim();
  return override ? path.resolve(override) : path.join(rextoraDataRoot(), "agent-memory-v2");
}

function activeFile(sessionId: string): string {
  return path.join(agentMemoryRoot(), `${sanitizeSessionId(sessionId)}.jsonl`);
}

function archiveFiles(sessionId: string): string[] {
  const root = agentMemoryRoot();
  const safeId = sanitizeSessionId(sessionId);
  const pattern = new RegExp(`^${safeId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.\\d+\\.jsonl$`);
  try {
    return fs.readdirSync(root)
      .filter((name) => pattern.test(name))
      .map((name) => path.join(root, name))
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error("memory_store_unavailable");
  }
}

function isVerifiedMemoryRecord(value: unknown, expectedSessionId: string): value is VerifiedMemoryRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (
    typeof record.memoryId !== "string" || !record.memoryId.trim() ||
    record.sessionId !== expectedSessionId ||
    typeof record.kind !== "string" || !MEMORY_KINDS.has(record.kind) ||
    typeof record.statementKo !== "string" ||
    !Array.isArray(record.evidenceRefs) || record.evidenceRefs.length === 0 ||
    typeof record.verifiedAt !== "string" || !Number.isFinite(Date.parse(record.verifiedAt)) ||
    (record.sourceEventId !== null &&
      (typeof record.sourceEventId !== "string" || !record.sourceEventId.trim())) ||
    !record.metadata || typeof record.metadata !== "object" || Array.isArray(record.metadata)
  ) return false;

  if (!record.evidenceRefs.every((reference) =>
    Boolean(reference) && typeof reference === "object" && !Array.isArray(reference) &&
    typeof (reference as Record<string, unknown>).type === "string" &&
    MEMORY_EVIDENCE_TYPES.has((reference as Record<string, string>).type) &&
    typeof (reference as Record<string, unknown>).id === "string" &&
    Boolean(((reference as Record<string, string>).id).trim()))) return false;
  if (!Object.values(record.metadata).every((item) =>
    item === null || typeof item === "string" ||
    (typeof item === "number" && Number.isFinite(item)) || typeof item === "boolean")) {
    return false;
  }

  try {
    assertSafe(record as unknown as VerifiedMemoryRecord);
    return true;
  } catch {
    return false;
  }
}

function readFile(file: string, expectedSessionId: string): VerifiedMemoryRecord[] {
  let payload: string;
  try {
    payload = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error("memory_store_unavailable");
  }

  const records: VerifiedMemoryRecord[] = [];
  for (const line of payload.split("\n").filter(Boolean)) {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      throw new Error("memory_store_corrupt");
    }
    if (!isVerifiedMemoryRecord(value, expectedSessionId)) throw new Error("memory_store_corrupt");
    records.push(value);
  }
  return records;
}

function assertSafe(record: VerifiedMemoryRecord): void {
  if (!record.statementKo.trim()) throw new Error("memory_statement_required");
  if (record.evidenceRefs.length === 0 || record.evidenceRefs.some((ref) => !ref.id.trim())) {
    throw new Error("memory_evidence_required");
  }
  if (SECRET_VALUE.test(record.statementKo) || Object.entries(record.metadata).some(([key, value]) =>
    SECRET_KEY.test(key) || (typeof value === "string" && SECRET_VALUE.test(value)))) {
    throw new Error("memory_secret_rejected");
  }
}

function rotateIfNeeded(sessionId: string): void {
  const file = activeFile(sessionId);
  if (readFile(file, sessionId).length < ACTIVE_RECORD_LIMIT) return;
  const root = agentMemoryRoot();
  fs.mkdirSync(root, { recursive: true });
  const archive = path.join(root, `${sanitizeSessionId(sessionId)}.${Date.now()}.jsonl`);
  fs.renameSync(file, archive);
  const archives = archiveFiles(sessionId);
  for (const stale of archives.slice(0, Math.max(0, archives.length - ARCHIVE_LIMIT))) {
    fs.unlinkSync(stale);
  }
}

export function readMemoryRecords(sessionId: string): VerifiedMemoryRecord[] {
  const id = sanitizeSessionId(sessionId);
  return withAgentSessionWriteLock(id, () => {
    const archived = archiveFiles(id).flatMap((file) => readFile(file, id));
    return [...archived, ...readFile(activeFile(id), id)];
  }, agentMemoryRoot());
}

export function appendVerifiedMemory(
  input: Omit<VerifiedMemoryRecord, "memoryId"> & { memoryId?: string },
): { appended: boolean; record: VerifiedMemoryRecord } {
  const memoryId = input.memoryId ?? `memory_${crypto.createHash("sha256")
    .update(`${input.sessionId}:${input.kind}:${input.sourceEventId ?? ""}:${input.statementKo}:${JSON.stringify(input.evidenceRefs)}`)
    .digest("hex").slice(0, 20)}`;
  const record: VerifiedMemoryRecord = { ...input, memoryId };
  assertSafe(record);
  const sessionId = sanitizeSessionId(record.sessionId);
  return withAgentSessionWriteLock(sessionId, () => {
    const existing = readMemoryRecords(sessionId).find((item) => item.memoryId === memoryId);
    if (existing) return { appended: false, record: existing };
    rotateIfNeeded(sessionId);
    const file = activeFile(sessionId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`, "utf8");
    return { appended: true, record };
  }, agentMemoryRoot());
}

export function exportVerifiedMemory(sessionId: string): {
  version: 1;
  sessionId: string;
  exportedAt: string;
  records: VerifiedMemoryRecord[];
} {
  return { version: 1, sessionId, exportedAt: new Date().toISOString(), records: readMemoryRecords(sessionId) };
}

export function resetVerifiedMemory(sessionId: string): number {
  const id = sanitizeSessionId(sessionId);
  return withAgentSessionWriteLock(id, () => {
    const files = [activeFile(id), ...archiveFiles(id)];
    let removed = 0;
    for (const file of files) {
      try { fs.unlinkSync(file); removed += 1; } catch { /* already absent */ }
    }
    return removed;
  }, agentMemoryRoot());
}
