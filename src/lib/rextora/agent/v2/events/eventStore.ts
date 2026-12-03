import fs from "node:fs";
import path from "node:path";
import { rextoraDataRoot } from "@/src/lib/rextora/storage/runtimePaths";
import { sanitizeSessionId, withAgentSessionWriteLock } from "../session/sessionPersistence";
import type { AgentEvent } from "./eventTypes";

export function agentEventsRoot(): string {
  const override = process.env.REXTORA_AGENT_EVENTS_DIR?.trim();
  return override ? path.resolve(override) : path.join(rextoraDataRoot(), "agent-events");
}

function eventFile(sessionId: string): string {
  return path.join(agentEventsRoot(), `${sanitizeSessionId(sessionId)}.jsonl`);
}

function eventRetentionMarker(sessionId: string): string {
  return path.join(agentEventsRoot(), `${sanitizeSessionId(sessionId)}.history-truncated`);
}

function eventArchives(sessionId: string): { files: string[]; unreadableRecords: number } {
  const root = agentEventsRoot();
  const safeId = sanitizeSessionId(sessionId);
  const pattern = new RegExp(`^${safeId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.\\d+\\.jsonl$`);
  try {
    return {
      files: fs.readdirSync(root).filter((name) => pattern.test(name)).sort().map((name) => path.join(root, name)),
      unreadableRecords: 0,
    };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? { files: [], unreadableRecords: 0 }
      : { files: [], unreadableRecords: 1 };
  }
}

const EVENT_TYPES = new Set([
  "tool.started", "tool.completed", "tool.failed", "tool.denied",
  "search.created", "search.started", "search.progress", "search.paused", "search.interrupted", "search.cancelled", "search.completed", "search.failed",
  "strategy.promoted", "strategy.renamed", "strategy.archived", "strategy.restored", "strategy.deleted",
  "backtest.started", "backtest.completed", "backtest.failed", "backtest.cancelled",
  "paper.prepared", "paper.activated", "paper.paused", "paper.risk_halted", "paper.stopped", "paper.failed",
  "approval.created", "approval.approved", "approval.cancelled", "approval.expired",
  "plan.superseded",
]);
const EVENT_SOURCES = new Set(["tool", "engine_store", "approval", "planner", "reconciliation", "operator"]);

function isAgentEvent(value: unknown, sessionId: string): value is AgentEvent {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const event = value as Record<string, unknown>;
  return typeof event.eventId === "string" && event.eventId.length > 0 &&
    typeof event.type === "string" && EVENT_TYPES.has(event.type) &&
    event.sessionId === sessionId &&
    (event.entityId === null || typeof event.entityId === "string") &&
    (event.taskId === null || typeof event.taskId === "string") &&
    typeof event.at === "string" && Number.isFinite(Date.parse(event.at)) &&
    typeof event.source === "string" && EVENT_SOURCES.has(event.source) &&
    event.payload !== null && typeof event.payload === "object" && !Array.isArray(event.payload);
}

function readEventFile(file: string, sessionId: string): { events: AgentEvent[]; unreadableRecords: number } {
  try {
    const events: AgentEvent[] = [];
    let unreadableRecords = 0;
    for (const line of fs.readFileSync(file, "utf8").split("\n").filter(Boolean)) {
      try {
        const parsed: unknown = JSON.parse(line);
        if (isAgentEvent(parsed, sessionId)) events.push(parsed);
        else unreadableRecords += 1;
      } catch {
        unreadableRecords += 1;
      }
    }
    return { events, unreadableRecords };
  } catch {
    return { events: [], unreadableRecords: fs.existsSync(file) ? 1 : 0 };
  }
}

export function readAgentEventLog(sessionId: string): {
  events: AgentEvent[];
  integrity: { status: "complete" | "partial"; unreadableRecords: number; truncated: boolean };
} {
  const id = sanitizeSessionId(sessionId);
  return withAgentSessionWriteLock(id, () => {
    const archives = eventArchives(id);
    const rows = [...archives.files, eventFile(id)].map((file) => readEventFile(file, id));
    const events = rows.flatMap((row) => row.events);
    let truncated = false;
    let markerUnreadableRecords = 0;
    try {
      const marker = eventRetentionMarker(id);
      if (fs.existsSync(marker)) {
        truncated = true;
        if (fs.readFileSync(marker, "utf8") !== "v1\n") markerUnreadableRecords = 1;
      }
    } catch {
      truncated = true;
      markerUnreadableRecords = 1;
    }
    const unreadableRecords = archives.unreadableRecords + markerUnreadableRecords +
      rows.reduce((total, row) => total + row.unreadableRecords, 0);
    return {
      events,
      integrity: {
        status: unreadableRecords === 0 && !truncated ? "complete" as const : "partial" as const,
        unreadableRecords,
        truncated,
      },
    };
  }, agentEventsRoot());
}

export function readAgentEvents(sessionId: string): AgentEvent[] {
  return readAgentEventLog(sessionId).events;
}

export interface AgentEventPage {
  events: AgentEvent[];
  nextCursor: string | null;
  hasMore: boolean;
  olderAvailable: boolean;
  cursorFound: boolean;
  integrity: { status: "complete" | "partial"; unreadableRecords: number; truncated: boolean };
}

/**
 * Read a bounded, append-order page for an owner-scoped client cursor.
 * A new client starts at the retained tail; subsequent requests continue
 * strictly after the last event ID. Missing cursors are explicit so clients
 * can recover from retention without treating a partial history as complete.
 */
export function readAgentEventPage(
  sessionId: string,
  input: { afterEventId?: string | null; limit?: number } = {},
): AgentEventPage {
  const limit = input.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw new Error("AGENT_EVENT_PAGE_LIMIT_INVALID");
  }
  const log = readAgentEventLog(sessionId);
  const afterEventId = input.afterEventId?.trim() || null;
  let startIndex: number;
  let olderAvailable = false;

  if (afterEventId) {
    const cursorIndex = log.events.findIndex((event) => event.eventId === afterEventId);
    if (cursorIndex < 0) {
      return {
        events: [],
        nextCursor: null,
        hasMore: false,
        olderAvailable: false,
        cursorFound: false,
        integrity: log.integrity,
      };
    }
    startIndex = cursorIndex + 1;
  } else {
    startIndex = Math.max(0, log.events.length - limit);
    olderAvailable = startIndex > 0;
  }

  const events = log.events.slice(startIndex, startIndex + limit);
  return {
    events,
    nextCursor: events.at(-1)?.eventId ?? afterEventId,
    hasMore: Boolean(afterEventId) && startIndex + events.length < log.events.length,
    olderAvailable,
    cursorFound: true,
    integrity: log.integrity,
  };
}

function rotateEventLogIfNeeded(sessionId: string): void {
  const configured = Number.parseInt(process.env.REXTORA_AGENT_EVENT_ACTIVE_LIMIT ?? "2000", 10);
  const limit = Number.isFinite(configured) ? Math.max(50, configured) : 2000;
  const file = eventFile(sessionId);
  if (readEventFile(file, sessionId).events.length < limit) return;
  const root = agentEventsRoot();
  fs.mkdirSync(root, { recursive: true });
  const safeId = sanitizeSessionId(sessionId);
  let archiveTimestamp = Date.now();
  let archiveFile = path.join(root, `${safeId}.${archiveTimestamp}.jsonl`);
  while (fs.existsSync(archiveFile)) {
    archiveTimestamp += 1;
    archiveFile = path.join(root, `${safeId}.${archiveTimestamp}.jsonl`);
  }
  fs.renameSync(file, archiveFile);
  const archives = eventArchives(sessionId).files;
  const stale = archives.slice(0, Math.max(0, archives.length - 3));
  if (stale.length > 0) {
    const marker = eventRetentionMarker(sessionId);
    if (!fs.existsSync(marker)) fs.writeFileSync(marker, "v1\n", { flag: "wx" });
    for (const archivedFile of stale) fs.unlinkSync(archivedFile);
  }
}

export function appendAgentEvent(event: AgentEvent): { appended: boolean; event: AgentEvent } {
  const sessionId = sanitizeSessionId(event.sessionId);
  return withAgentSessionWriteLock(sessionId, () => {
    const events = readAgentEvents(sessionId);
    if (events.some((item) => item.eventId === event.eventId)) return { appended: false, event };
    rotateEventLogIfNeeded(sessionId);
    const file = eventFile(sessionId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(event)}\n`, "utf8");
    return { appended: true, event };
  }, agentEventsRoot());
}

export function replayAgentEvents(
  sessionId: string,
  handler: (event: AgentEvent) => void,
): number {
  const log = readAgentEventLog(sessionId);
  if (log.integrity.status !== "complete") return 0;
  for (const event of log.events) handler(event);
  return log.events.length;
}
