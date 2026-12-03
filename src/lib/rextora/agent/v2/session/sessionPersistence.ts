/**
 * Filesystem persistence for Agent V2 sessions.
 * Layout: data/rextora/agent-sessions/{sessionId}/
 */

import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { rextoraDataRoot } from "@/src/lib/rextora/storage/runtimePaths";
import { withCrossProcessWriteLock } from "@/src/lib/rextora/storage/crossProcessWriteLock";
import { sanitizePrimaryUserText } from "@/src/lib/rextora/agent/v2/reasoning/userVisibleSanitizer";
import type { AgentPlanDraft } from "../../planDrafts";
import type {
  AgentSessionMetadata,
  AgentSessionRecord,
  AgentWorkspaceSnapshot,
  PersistedConversationTurn,
  SessionEventRecord,
} from "./sessionTypes";
import { AGENT_SESSION_SCHEMA_VERSION, createEmptySession } from "./sessionTypes";

/** Serialize complete Agent session read/modify/write transactions across processes. */
export function withAgentSessionWriteLock<T>(
  sessionId: string,
  work: () => T,
  lockRoot = agentSessionsRoot(),
): T {
  const id = sanitizeSessionId(sessionId);
  return withCrossProcessWriteLock({
    root: lockRoot,
    id,
    work,
    errorPrefix: "AGENT_SESSION_WRITE_LOCK",
  });
}

export function agentSessionsRoot(): string {
  const override = process.env.REXTORA_AGENT_SESSIONS_DIR?.trim();
  if (override) return path.resolve(override);
  return path.join(rextoraDataRoot(), "agent-sessions");
}

function sessionDir(sessionId: string): string {
  return path.join(agentSessionsRoot(), sanitizeSessionId(sessionId));
}

function metadataPath(sessionId: string): string {
  return path.join(sessionDir(sessionId), "metadata.json");
}

function workspacePath(sessionId: string): string {
  return path.join(sessionDir(sessionId), "workspace.json");
}

function turnsPath(sessionId: string): string {
  return path.join(sessionDir(sessionId), "turns.jsonl");
}

function eventsPath(sessionId: string): string {
  return path.join(sessionDir(sessionId), "events.jsonl");
}

function plansDir(sessionId: string): string {
  return path.join(sessionDir(sessionId), "plans");
}

function pendingPlanPath(sessionId: string): string {
  return path.join(plansDir(sessionId), "pending.json");
}

export function sanitizeSessionId(sessionId: string): string {
  const trimmed = sessionId.trim();
  if (!/^agent_[a-z0-9_-]{8,64}$/i.test(trimmed)) {
    throw new Error("INVALID_SESSION_ID");
  }
  return trimmed;
}

/**
 * Scope client-visible session keys to the authenticated server principal.
 * Existing unowned records are deliberately not claimed or migrated: they
 * remain untouched at their legacy path while routes resolve to this owner's
 * namespace. Passing an already-scoped ID from the same owner is idempotent.
 */
export function resolveOwnedAgentSessionId(
  sessionId: string,
  ownerUserId: string,
): string {
  const id = sanitizeSessionId(sessionId);
  const prefix = ownedAgentSessionPrefix(ownerUserId);
  if (id.startsWith(prefix) && /^[a-f0-9]{24}$/i.test(id.slice(prefix.length))) {
    return id;
  }
  const sessionKey = crypto
    .createHash("sha256")
    .update(id)
    .digest("hex")
    .slice(0, 24);
  return `${prefix}${sessionKey}`;
}

function ownedAgentSessionPrefix(ownerUserId: string): string {
  const ownerKey = crypto
    .createHash("sha256")
    .update(ownerUserId)
    .digest("hex")
    .slice(0, 24);
  return `agent_${ownerKey}_`;
}

export interface AgentSessionListItem {
  sessionId: string;
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  title: string;
  researchJobIds: string[];
}

export interface AgentSessionListPage {
  sessions: AgentSessionListItem[];
  hasMore: boolean;
  nextCursor: string | null;
}

function summarizeConversationTurns(turns: PersistedConversationTurn[]) {
  const firstQuery = turns.find((turn) => turn.query.trim())?.query;
  const title = firstQuery
    ? sanitizePrimaryUserText(firstQuery
        .replace(/\b(?:sk|pk|rk|ghp|xox[baprs])-[a-z0-9_-]{12,}\b/gi, "[숨김]")
        .replace(/\bAIza[a-z0-9_-]{20,}\b/gi, "[숨김]")
        .replace(/\bBearer\s+\S+/gi, "Bearer [숨김]")
        .replace(/\b(bearer|api[_ -]?key|secret|token|password|credential|authorization)\s*[:= ]\s*\S+/gi, "$1 [숨김]"))
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 72)
    : "새 대화";
  const researchJobIds = [...new Set(turns.flatMap((turn) => {
    const jobId = turn.response?.scope?.jobId;
    return typeof jobId === "string" && jobId.trim() ? [jobId.trim()] : [];
  }))];
  return {
    title: title || "새 대화",
    turnCount: turns.length,
    researchJobIds,
  };
}

function isUsableListSummary(
  summary: AgentSessionMetadata["listSummary"],
): summary is NonNullable<AgentSessionMetadata["listSummary"]> {
  return Boolean(
    summary &&
    typeof summary.title === "string" &&
    Number.isSafeInteger(summary.turnCount) && summary.turnCount >= 0 &&
    Array.isArray(summary.researchJobIds) &&
    summary.researchJobIds.every((jobId) => typeof jobId === "string" && jobId.trim()) &&
    Number.isFinite(summary.turnsMtimeMs) && summary.turnsMtimeMs >= 0 &&
    Number.isSafeInteger(summary.turnsSizeBytes) && summary.turnsSizeBytes >= 0,
  );
}

function isUsableSnapshotPayloadStats(
  stats: AgentSessionMetadata["snapshotPayloadStats"],
): stats is NonNullable<AgentSessionMetadata["snapshotPayloadStats"]> {
  const validStat = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return false;
    const stat = value as { mtimeMs?: unknown; sizeBytes?: unknown };
    return typeof stat.mtimeMs === "number" && Number.isFinite(stat.mtimeMs) && stat.mtimeMs >= 0 &&
      Number.isSafeInteger(stat.sizeBytes) && (stat.sizeBytes as number) >= 0;
  };
  return Boolean(
    stats && typeof stats === "object" &&
    validStat(stats.workspace) &&
    (stats.pendingPlan === null || validStat(stats.pendingPlan)),
  );
}

function readOwnedSessionMetadata(sessionId: string): AgentSessionMetadata {
  const metadata = readSessionJsonFile<AgentSessionMetadata>(metadataPath(sessionId), "METADATA");
  if (
    !metadata ||
    metadata.sessionId !== sessionId ||
    typeof metadata.createdAt !== "string" ||
    typeof metadata.updatedAt !== "string" ||
    (metadata.snapshotSha256 !== undefined &&
      (typeof metadata.snapshotSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(metadata.snapshotSha256))) ||
    (metadata.snapshotPayloadStats !== undefined &&
      !isUsableSnapshotPayloadStats(metadata.snapshotPayloadStats))
  ) {
    throw new Error("AGENT_SESSION_CORRUPT_METADATA");
  }
  return metadata;
}

function readCurrentListSummary(
  sessionId: string,
  metadata: AgentSessionMetadata,
): AgentSessionMetadata["listSummary"] | null {
  const summary = metadata.listSummary;
  if (!isUsableListSummary(summary)) return null;
  const turnsFile = turnsPath(sessionId);
  if (!fs.existsSync(turnsFile)) return null;
  const turnsStat = fs.statSync(turnsFile);
  return turnsStat.mtimeMs === summary.turnsMtimeMs &&
    turnsStat.size === summary.turnsSizeBytes
    ? summary
    : null;
}

function sessionPayloadHash(sessionId: string): string {
  const pendingPath = pendingPlanPath(sessionId);
  const payload = {
    turns: fs.readFileSync(turnsPath(sessionId)).toString("base64"),
    workspace: fs.readFileSync(workspacePath(sessionId)).toString("base64"),
    pendingPlan: fs.existsSync(pendingPath)
      ? fs.readFileSync(pendingPath).toString("base64")
      : null,
  };
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function snapshotPayloadStats(sessionId: string): NonNullable<AgentSessionMetadata["snapshotPayloadStats"]> {
  const statIdentity = (filePath: string) => {
    const stat = fs.statSync(filePath);
    return { mtimeMs: stat.mtimeMs, sizeBytes: stat.size };
  };
  const pendingPath = pendingPlanPath(sessionId);
  return {
    workspace: statIdentity(workspacePath(sessionId)),
    pendingPlan: fs.existsSync(pendingPath) ? statIdentity(pendingPath) : null,
  };
}

function sessionPayloadStatsMatchMetadata(
  sessionId: string,
  metadata: AgentSessionMetadata,
): boolean {
  if (!isUsableSnapshotPayloadStats(metadata.snapshotPayloadStats)) return false;
  try {
    return JSON.stringify(snapshotPayloadStats(sessionId)) ===
      JSON.stringify(metadata.snapshotPayloadStats);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new Error("AGENT_SESSION_STORAGE_UNAVAILABLE");
  }
}

function sessionPayloadMatchesMetadata(sessionId: string, metadata: AgentSessionMetadata): boolean {
  if (metadata.snapshotSha256 === undefined) return true;
  try {
    return sessionPayloadHash(sessionId) === metadata.snapshotSha256;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new Error("AGENT_SESSION_STORAGE_UNAVAILABLE");
  }
}

function readCommittedListSummary(
  sessionId: string,
  metadata: AgentSessionMetadata,
): AgentSessionMetadata["listSummary"] | null {
  const summary = readCurrentListSummary(sessionId, metadata);
  if (isUsableListSummary(metadata.listSummary) && !summary) {
    throw new Error("AGENT_SESSION_INCONSISTENT_TURNS");
  }
  return summary;
}

function readOwnedAgentSessionListItem(sessionId: string): AgentSessionListItem {
  const metadata = readOwnedSessionMetadata(sessionId);
  const currentSummary = readCurrentListSummary(sessionId, metadata);
  // The committed list summary includes the transcript's stat identity. Keep
  // ordinary pagination on that read-model rather than hashing/reading every
  // transcript payload. Any stale summary enters the locked integrity path
  // below, which verifies the committed snapshot before returning anything.
  if (currentSummary && sessionPayloadStatsMatchMetadata(sessionId, metadata)) {
    return { sessionId, createdAt: metadata.createdAt, updatedAt: metadata.updatedAt, ...currentSummary };
  }

  // Legacy metadata or a transcript changed before its summary commit. Lock
  // only this recovery path; the normal paginated listing is read-only and
  // avoids acquiring thousands of per-session write locks.
  return withAgentSessionWriteLock(sessionId, () => {
    const latestMetadata = readOwnedSessionMetadata(sessionId);
    if (!sessionPayloadMatchesMetadata(sessionId, latestMetadata)) {
      throw new Error("AGENT_SESSION_INCONSISTENT_SNAPSHOT");
    }
    const latestSummary = readCommittedListSummary(sessionId, latestMetadata) ??
      summarizeConversationTurns(readTurnsJsonl(sessionId));
    return {
      sessionId,
      createdAt: latestMetadata.createdAt,
      updatedAt: latestMetadata.updatedAt,
      ...latestSummary,
    };
  });
}

/** Read all sessions in the authenticated principal's opaque namespace. */
function readOwnedAgentSessions(ownerUserId: string): AgentSessionListItem[] {
  const prefix = ownedAgentSessionPrefix(ownerUserId);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(agentSessionsRoot(), { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }

  return entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix))
    .map((entry) => {
      const sessionId = entry.name;
      if (!/^agent_[a-f0-9]{24}_[a-f0-9]{24}$/i.test(sessionId)) return null;
      return readOwnedAgentSessionListItem(sessionId);
    })
    .filter((item): item is AgentSessionListItem => item !== null)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.sessionId.localeCompare(b.sessionId));
}

/** List only sessions in the authenticated principal's opaque namespace. */
export function listOwnedAgentSessions(
  ownerUserId: string,
  limit = 30,
): AgentSessionListItem[] {
  const boundedLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  return readOwnedAgentSessions(ownerUserId).slice(0, boundedLimit);
}

/** Cursor-paginated owner-scoped conversation history, newest first. */
export function listOwnedAgentSessionsPage(
  ownerUserId: string,
  limit = 30,
  beforeSessionId?: string | null,
): AgentSessionListPage {
  const boundedLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const sessions = readOwnedAgentSessions(ownerUserId);
  const cursorIndex = beforeSessionId
    ? sessions.findIndex((session) => session.sessionId === beforeSessionId)
    : -1;
  if (beforeSessionId && cursorIndex < 0) {
    throw new Error("AGENT_SESSION_LIST_CURSOR_NOT_FOUND");
  }
  const start = beforeSessionId ? cursorIndex + 1 : 0;
  const page = sessions.slice(start, start + boundedLimit);
  const hasMore = start + page.length < sessions.length;
  return {
    sessions: page,
    hasMore,
    nextCursor: hasMore ? page.at(-1)?.sessionId ?? null : null,
  };
}

function ensureSessionDir(sessionId: string): void {
  const dir = sessionDir(sessionId);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(plansDir(sessionId), { recursive: true });
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmp, filePath);
}

/** Return null only when an optional session record is genuinely absent. */
function readSessionJsonFile<T>(filePath: string, label: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const value: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (value === null) throw new Error("null session record");
    return value as T;
  } catch {
    throw new Error(`AGENT_SESSION_CORRUPT_${label}`);
  }
}

export function sessionExists(sessionId: string): boolean {
  try {
    return fs.existsSync(metadataPath(sessionId));
  } catch {
    return false;
  }
}

export function readTurnsJsonl(sessionId: string): PersistedConversationTurn[] {
  const id = sanitizeSessionId(sessionId);
  return withAgentSessionWriteLock(id, () => {
    const file = turnsPath(id);
    if (!fs.existsSync(file)) return [];
    const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
    const turns: PersistedConversationTurn[] = [];
    for (const line of lines) {
      try {
        const row = JSON.parse(line) as PersistedConversationTurn;
        if (
          !row ||
          typeof row.id !== "string" ||
          typeof row.query !== "string" ||
          typeof row.timestamp !== "string" ||
          (row.response !== null && typeof row.response !== "object") ||
          (row.error !== null && typeof row.error !== "string")
        ) {
          throw new Error("invalid turn record");
        }
        turns.push(row);
      } catch {
        throw new Error("AGENT_SESSION_CORRUPT_TURNS");
      }
    }
    return turns;
  });
}

export function writeTurnsJsonl(
  sessionId: string,
  turns: PersistedConversationTurn[],
): void {
  ensureSessionDir(sessionId);
  const payload = turns
    .map((t) => JSON.stringify({ ...t, isLoading: undefined }))
    .join("\n");
  const file = turnsPath(sessionId);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, payload ? `${payload}\n` : "", "utf8");
  fs.renameSync(tmp, file);
}

export function appendSessionEvent(
  sessionId: string,
  event: SessionEventRecord,
): void {
  ensureSessionDir(sessionId);
  fs.appendFileSync(eventsPath(sessionId), `${JSON.stringify(event)}\n`, "utf8");
}

export function readPendingPlan(sessionId: string): AgentPlanDraft | null {
  return readSessionJsonFile<AgentPlanDraft>(pendingPlanPath(sessionId), "PENDING_PLAN");
}

export function writePendingPlan(
  sessionId: string,
  plan: AgentPlanDraft | null,
): void {
  ensureSessionDir(sessionId);
  const file = pendingPlanPath(sessionId);
  if (!plan) {
    try {
      fs.unlinkSync(file);
    } catch {
      // ignore
    }
    return;
  }
  writeJsonAtomic(file, plan);
}

export function loadSessionRecord(sessionId: string): AgentSessionRecord | null {
  const id = sanitizeSessionId(sessionId);
  return withAgentSessionWriteLock(id, () => {
    const meta = readSessionJsonFile<
      AgentSessionMetadata & {
        pendingApproval?: AgentSessionRecord["pendingApproval"];
        entityMemory?: AgentSessionRecord["entityMemory"];
        currentLifecycle?: AgentSessionRecord["currentLifecycle"];
        missionTimeline?: AgentSessionRecord["missionTimeline"];
        taskQueueSummary?: AgentSessionRecord["taskQueueSummary"];
        reasoningContext?: AgentSessionRecord["reasoningContext"];
        lastExecution?: AgentSessionRecord["lastExecution"];
        lastRecommendation?: AgentSessionRecord["lastRecommendation"];
      }
    >(metadataPath(id), "METADATA");
    if (!meta) {
      const dir = sessionDir(id);
      if (fs.existsSync(dir) && fs.readdirSync(dir).length > 0) {
        throw new Error("AGENT_SESSION_CORRUPT_METADATA");
      }
      return null;
    }
    if (
      typeof meta !== "object" ||
      meta.sessionId !== id ||
      typeof meta.createdAt !== "string" ||
      typeof meta.updatedAt !== "string" ||
      (meta.snapshotSha256 !== undefined &&
        (typeof meta.snapshotSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(meta.snapshotSha256)))
    ) {
      throw new Error("AGENT_SESSION_CORRUPT_METADATA");
    }

    const storedWorkspace = readSessionJsonFile<AgentWorkspaceSnapshot>(workspacePath(id), "WORKSPACE");
    if (
      storedWorkspace !== null &&
      (typeof storedWorkspace !== "object" || Array.isArray(storedWorkspace))
    ) {
      throw new Error("AGENT_SESSION_CORRUPT_WORKSPACE");
    }
    if (!sessionPayloadMatchesMetadata(id, meta)) {
      throw new Error("AGENT_SESSION_INCONSISTENT_SNAPSHOT");
    }
    readCommittedListSummary(id, meta);
    const workspace = storedWorkspace ?? createEmptySession(id, meta.createdAt).workspace;

    return {
      sessionId: meta.sessionId,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      conversationTurns: readTurnsJsonl(id),
      workspace,
      pendingPlan: readPendingPlan(id),
      pendingApproval: meta.pendingApproval ?? null,
      entityMemory: meta.entityMemory ?? null,
      currentLifecycle: meta.currentLifecycle ?? null,
      missionTimeline: meta.missionTimeline ?? null,
      taskQueueSummary: meta.taskQueueSummary ?? null,
      reasoningContext: meta.reasoningContext ?? null,
      lastExecution: meta.lastExecution ?? null,
      lastRecommendation: meta.lastRecommendation ?? null,
    };
  });
}

export function saveSessionRecord(record: AgentSessionRecord): AgentSessionRecord {
  return withAgentSessionWriteLock(record.sessionId, () => {
    ensureSessionDir(record.sessionId);
    writeTurnsJsonl(record.sessionId, record.conversationTurns);
    const turnsStat = fs.statSync(turnsPath(record.sessionId));
    writeJsonAtomic(workspacePath(record.sessionId), record.workspace);
    writePendingPlan(record.sessionId, record.pendingPlan);
    const metadata = {
      sessionId: record.sessionId,
      schemaVersion: AGENT_SESSION_SCHEMA_VERSION,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      snapshotSha256: sessionPayloadHash(record.sessionId),
      snapshotPayloadStats: snapshotPayloadStats(record.sessionId),
      pendingApproval: record.pendingApproval,
      entityMemory: record.entityMemory,
      currentLifecycle: record.currentLifecycle,
      missionTimeline: record.missionTimeline,
      taskQueueSummary: record.taskQueueSummary,
      reasoningContext: record.reasoningContext,
      lastExecution: record.lastExecution,
      lastRecommendation: record.lastRecommendation,
      listSummary: {
        ...summarizeConversationTurns(record.conversationTurns),
        turnsMtimeMs: turnsStat.mtimeMs,
        turnsSizeBytes: turnsStat.size,
      },
    };
    // Keep the summary's transcript version coherent: metadata is the final
    // commit marker and its atomic replacement follows all session payloads.
    writeJsonAtomic(metadataPath(record.sessionId), metadata);
    return record;
  });
}

export function deleteSessionRecord(sessionId: string): void {
  const dir = sessionDir(sessionId);
  if (!fs.existsSync(dir)) return;
  fs.rmSync(dir, { recursive: true, force: true });
}

export function createSessionOnDisk(sessionId: string): AgentSessionRecord {
  const record = createEmptySession(sessionId);
  saveSessionRecord(record);
  appendSessionEvent(sessionId, { type: "created", at: record.createdAt });
  return record;
}
