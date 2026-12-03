import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveOwnedAgentSessionId } from "../agent/v2/session/sessionPersistence";
import { paperSessionsRootDefault } from "../storage/runtimePaths";
import {
  withPaperSessionStoreWriteLock,
  type PaperSessionStoreOptions,
} from "./paperSessionStore";

export type PaperOperatorActivity = "prepare" | "start" | "approve" | "pause" | "resume" | "stop";
export type PaperOperatorActivityOutcome = {
  sessionId: string;
  status: "pending_approval" | "ready" | "active" | "paused" | "risk_halted" | "stopped" | "failed";
  version: number;
};

export type PaperOperatorActivityOutboxRecord = {
  version: 1;
  ownerHash: string;
  agentSessionId: string;
  operationId: string;
  operation: PaperOperatorActivity;
  idempotencyKey: string;
  strategyId: string;
  paperSessionId: string | null;
  state: "pending" | "recorded" | "not_linked";
  outcome: PaperOperatorActivityOutcome | null;
  createdAt: string;
  updatedAt: string;
};

const OPERATIONS = new Set<PaperOperatorActivity>([
  "prepare", "start", "approve", "pause", "resume", "stop",
]);
const STATUSES = new Set<PaperOperatorActivityOutcome["status"]>([
  "pending_approval", "ready", "active", "paused", "risk_halted", "stopped", "failed",
]);

function digest(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function rootPath(options?: PaperSessionStoreOptions): string {
  return path.resolve(
    options?.rootDir ?? process.env.REXTORA_PAPER_SESSIONS_DIR ?? paperSessionsRootDefault(),
  );
}

function recordPath(record: Pick<PaperOperatorActivityOutboxRecord, "ownerHash" | "agentSessionId" | "operationId">, options?: PaperSessionStoreOptions): string {
  return path.join(
    rootPath(options),
    "operator-activity-outbox",
    record.ownerHash,
    digest(record.agentSessionId),
    `${record.operationId}.json`,
  );
}

function validRecord(value: unknown): value is PaperOperatorActivityOutboxRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Partial<PaperOperatorActivityOutboxRecord>;
  const outcome = record.outcome;
  return record.version === 1 &&
    typeof record.ownerHash === "string" && /^[a-f0-9]{64}$/.test(record.ownerHash) &&
    typeof record.agentSessionId === "string" && /^agent_[a-f0-9]{24}_[a-f0-9]{24}$/i.test(record.agentSessionId) &&
    typeof record.operationId === "string" && /^[a-f0-9]{64}$/.test(record.operationId) &&
    typeof record.operation === "string" && OPERATIONS.has(record.operation as PaperOperatorActivity) &&
    typeof record.idempotencyKey === "string" && record.idempotencyKey.length > 0 && record.idempotencyKey.length <= 256 &&
    typeof record.strategyId === "string" && record.strategyId.trim().length > 0 &&
    (record.paperSessionId === null || (typeof record.paperSessionId === "string" && /^paper_[a-zA-Z0-9_-]+$/.test(record.paperSessionId))) &&
    (record.state === "pending" || record.state === "recorded" || record.state === "not_linked") &&
    (outcome === null || Boolean(outcome && typeof outcome === "object" &&
      typeof outcome.sessionId === "string" && /^paper_[a-zA-Z0-9_-]+$/.test(outcome.sessionId) &&
      typeof outcome.status === "string" && STATUSES.has(outcome.status) &&
      Number.isSafeInteger(outcome.version) && outcome.version >= 0)) &&
    typeof record.createdAt === "string" && Number.isFinite(Date.parse(record.createdAt)) &&
    typeof record.updatedAt === "string" && Number.isFinite(Date.parse(record.updatedAt));
}

function readRecord(file: string): PaperOperatorActivityOutboxRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new Error("PAPER_ACTIVITY_OUTBOX_CORRUPT");
  }
  if (!validRecord(parsed)) throw new Error("PAPER_ACTIVITY_OUTBOX_CORRUPT");
  return parsed;
}

function writeAtomic(file: string, value: PaperOperatorActivityOutboxRecord): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(temporary, "wx", 0o600);
    fs.writeFileSync(fd, JSON.stringify(value), "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(temporary, file);
  } catch (error) {
    if (fd !== null) fs.closeSync(fd);
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    throw error;
  }
}

export function persistPendingPaperOperatorActivity(input: {
  ownerUserId: string;
  agentSessionId: string;
  operation: PaperOperatorActivity;
  idempotencyKey: string;
  strategyId: string;
  paperSessionId?: string | null;
}, options?: PaperSessionStoreOptions): PaperOperatorActivityOutboxRecord {
  const ownerUserId = input.ownerUserId.trim();
  const idempotencyKey = input.idempotencyKey.trim();
  if (!ownerUserId || !input.agentSessionId.trim() || !OPERATIONS.has(input.operation) ||
      !idempotencyKey || idempotencyKey.length > 256 || !input.strategyId.trim() ||
      (input.paperSessionId != null && !/^paper_[a-zA-Z0-9_-]+$/.test(input.paperSessionId))) {
    throw new Error("PAPER_ACTIVITY_OUTBOX_INPUT_INVALID");
  }
  const agentSessionId = resolveOwnedAgentSessionId(input.agentSessionId, ownerUserId);
  const ownerHash = digest(ownerUserId);
  const operationId = digest(`${ownerHash}:${agentSessionId}:${input.operation}:${idempotencyKey}`);
  const file = recordPath({ ownerHash, agentSessionId, operationId }, options);
  return withPaperSessionStoreWriteLock(options, () => {
    if (fs.existsSync(file)) {
      const existing = readRecord(file);
      if (existing.idempotencyKey !== idempotencyKey || existing.operation !== input.operation ||
          existing.ownerHash !== ownerHash || existing.agentSessionId !== agentSessionId ||
          existing.strategyId !== input.strategyId || existing.paperSessionId !== (input.paperSessionId ?? null)) {
        throw new Error("PAPER_ACTIVITY_OUTBOX_IDEMPOTENCY_CONFLICT");
      }
      return existing;
    }
    const now = new Date().toISOString();
    const record: PaperOperatorActivityOutboxRecord = {
      version: 1,
      ownerHash,
      agentSessionId,
      operationId,
      operation: input.operation,
      idempotencyKey,
      strategyId: input.strategyId,
      paperSessionId: input.paperSessionId ?? null,
      state: "pending",
      outcome: null,
      createdAt: now,
      updatedAt: now,
    };
    writeAtomic(file, record);
    return record;
  });
}

export function completePaperOperatorActivityOutbox(input: {
  record: PaperOperatorActivityOutboxRecord;
  state: "recorded" | "not_linked";
  outcome?: PaperOperatorActivityOutcome | null;
}, options?: PaperSessionStoreOptions): PaperOperatorActivityOutboxRecord {
  const file = recordPath(input.record, options);
  return withPaperSessionStoreWriteLock(options, () => {
    const current = readRecord(file);
    if (current.operationId !== input.record.operationId || current.ownerHash !== input.record.ownerHash ||
        current.agentSessionId !== input.record.agentSessionId || current.operation !== input.record.operation ||
        current.idempotencyKey !== input.record.idempotencyKey || current.strategyId !== input.record.strategyId ||
        current.paperSessionId !== input.record.paperSessionId) {
      throw new Error("PAPER_ACTIVITY_OUTBOX_IDENTITY_MISMATCH");
    }
    if (current.state !== "pending") return current;
    const outcome = input.outcome ?? current.outcome;
    if (input.state === "recorded" && (!outcome || !STATUSES.has(outcome.status) ||
        !/^paper_[a-zA-Z0-9_-]+$/.test(outcome.sessionId) ||
        !Number.isSafeInteger(outcome.version) || outcome.version < 0)) {
      throw new Error("PAPER_ACTIVITY_OUTBOX_OUTCOME_INVALID");
    }
    const next: PaperOperatorActivityOutboxRecord = {
      ...current,
      state: input.state,
      outcome: input.state === "recorded" ? outcome! : null,
      updatedAt: new Date().toISOString(),
    };
    writeAtomic(file, next);
    try {
      // Once the Agent event is durable, that canonical event is the recovery
      // evidence; this exact transient queue item no longer needs retention.
      fs.unlinkSync(file);
    } catch {
      // Terminal records are ignored by pending reads if cleanup is unavailable.
    }
    return next;
  });
}

export function savePaperOperatorActivityOutcome(input: {
  record: PaperOperatorActivityOutboxRecord;
  outcome: PaperOperatorActivityOutcome;
}, options?: PaperSessionStoreOptions): PaperOperatorActivityOutboxRecord {
  if (!STATUSES.has(input.outcome.status) ||
      !/^paper_[a-zA-Z0-9_-]+$/.test(input.outcome.sessionId) ||
      !Number.isSafeInteger(input.outcome.version) || input.outcome.version < 0) {
    throw new Error("PAPER_ACTIVITY_OUTBOX_OUTCOME_INVALID");
  }
  const file = recordPath(input.record, options);
  return withPaperSessionStoreWriteLock(options, () => {
    const current = readRecord(file);
    if (current.operationId !== input.record.operationId || current.ownerHash !== input.record.ownerHash ||
        current.agentSessionId !== input.record.agentSessionId || current.operation !== input.record.operation ||
        current.idempotencyKey !== input.record.idempotencyKey || current.strategyId !== input.record.strategyId ||
        current.paperSessionId !== input.record.paperSessionId) {
      throw new Error("PAPER_ACTIVITY_OUTBOX_IDENTITY_MISMATCH");
    }
    if (current.state !== "pending") return current;
    if (current.outcome && (current.outcome.sessionId !== input.outcome.sessionId ||
        current.outcome.status !== input.outcome.status || current.outcome.version !== input.outcome.version)) {
      throw new Error("PAPER_ACTIVITY_OUTBOX_OUTCOME_CONFLICT");
    }
    const next: PaperOperatorActivityOutboxRecord = {
      ...current,
      outcome: input.outcome,
      updatedAt: new Date().toISOString(),
    };
    writeAtomic(file, next);
    return next;
  });
}

export function discardRejectedPaperOperatorActivity(
  record: PaperOperatorActivityOutboxRecord,
  errorCode: string,
  options?: PaperSessionStoreOptions,
): boolean {
  const definitelyRejectedCodes = new Set([
    "BACKTEST_EVIDENCE_INVALID", "DUPLICATE_PAUSE", "DUPLICATE_START", "INVALID_STATE", "NOT_FOUND",
    "PAPER_SLOT_OCCUPIED", "PAPER_SLOT_OWNED", "STRATEGY_ACCESS_DENIED",
    "STRATEGY_CHANGED_AFTER_APPROVAL", "STRATEGY_EXECUTION_UNSUPPORTED",
    "STRATEGY_NOT_FOUND", "STRATEGY_REQUIRED", "INVALID_PAPER_DRAWDOWN_ALERT_THRESHOLD",
    "INVALID_RESEARCH_PROVENANCE", "RESEARCH_PROVENANCE_MISMATCH",
    "RESEARCH_SOURCE_NOT_VERIFIED",
  ]);
  if (!definitelyRejectedCodes.has(errorCode)) return false;
  const file = recordPath(record, options);
  return withPaperSessionStoreWriteLock(options, () => {
    if (!fs.existsSync(file)) return true;
    const current = readRecord(file);
    if (current.ownerHash !== record.ownerHash || current.agentSessionId !== record.agentSessionId ||
        current.operationId !== record.operationId || current.operation !== record.operation ||
        current.idempotencyKey !== record.idempotencyKey || current.strategyId !== record.strategyId ||
        current.paperSessionId !== record.paperSessionId) {
      throw new Error("PAPER_ACTIVITY_OUTBOX_IDENTITY_MISMATCH");
    }
    if (current.state !== "pending" || current.outcome !== null) return false;
    fs.unlinkSync(file);
    for (const directory of [path.dirname(file), path.dirname(path.dirname(file))]) {
      try {
        fs.rmdirSync(directory);
      } catch {
        // Keep any directory still containing another operation's outbox.
      }
    }
    return true;
  });
}

export function listPendingPaperOperatorActivity(input: {
  ownerUserId: string;
  agentSessionId: string;
  limit?: number;
}, options?: PaperSessionStoreOptions): PaperOperatorActivityOutboxRecord[] {
  const ownerUserId = input.ownerUserId.trim();
  if (!ownerUserId || !input.agentSessionId.trim()) throw new Error("PAPER_ACTIVITY_OUTBOX_INPUT_INVALID");
  const agentSessionId = resolveOwnedAgentSessionId(input.agentSessionId, ownerUserId);
  const ownerHash = digest(ownerUserId);
  const limit = input.limit ?? 200;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error("PAPER_ACTIVITY_OUTBOX_LIMIT_INVALID");
  const directory = path.join(rootPath(options), "operator-activity-outbox", ownerHash, digest(agentSessionId));
  return withPaperSessionStoreWriteLock(options, () => {
    if (!fs.existsSync(directory)) return [];
    const files = fs.readdirSync(directory)
      .filter((name) => /^[a-f0-9]{64}\.json$/.test(name))
      .sort()
    const pending: PaperOperatorActivityOutboxRecord[] = [];
    for (const name of files) {
      const record = readRecord(path.join(directory, name));
      if (record.state === "pending" && record.ownerHash === ownerHash &&
          record.agentSessionId === agentSessionId) {
        pending.push(record);
        if (pending.length >= limit) break;
      }
    }
    return pending;
  });
}
