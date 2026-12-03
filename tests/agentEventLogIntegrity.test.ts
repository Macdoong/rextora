import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendAgentEvent, readAgentEventLog, readAgentEventPage, replayAgentEvents } from "@/src/lib/rextora/agent/v2/events/eventStore";
import { createPlanV2 } from "@/src/lib/rextora/agent/v2/planner/planService";
import { savePlanV2 } from "@/src/lib/rextora/agent/v2/planner/planStore";
import { createTaskFromPlan } from "@/src/lib/rextora/agent/v2/orchestration/taskOrchestrator";
import { readTaskLedger } from "@/src/lib/rextora/agent/v2/tasks/taskStore";
import { recoverLifecycleFromEvents } from "@/src/lib/rextora/agent/v2/lifecycle/lifecycleService";
import { handleLifecycleCurrent } from "@/src/lib/rextora/agent/v2/tools/readHandlers";

let root: string | null = null;
let previousRoots: Record<string, string | undefined> = {};

function useIsolatedRoots() {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-event-integrity-"));
  previousRoots = {
    events: process.env.REXTORA_AGENT_EVENTS_DIR,
    sessions: process.env.REXTORA_AGENT_SESSIONS_DIR,
    plans: process.env.REXTORA_AGENT_PLANS_DIR,
    tasks: process.env.REXTORA_AGENT_TASKS_DIR,
    data: process.env.REXTORA_DATA_DIR,
    eventLimit: process.env.REXTORA_AGENT_EVENT_ACTIVE_LIMIT,
  };
  process.env.REXTORA_AGENT_EVENTS_DIR = path.join(root, "events");
  process.env.REXTORA_AGENT_SESSIONS_DIR = path.join(root, "sessions");
  process.env.REXTORA_AGENT_PLANS_DIR = path.join(root, "plans");
  process.env.REXTORA_AGENT_TASKS_DIR = path.join(root, "tasks");
  process.env.REXTORA_DATA_DIR = path.join(root, "data");
}

afterEach(() => {
  for (const [key, envName] of Object.entries({
    events: "REXTORA_AGENT_EVENTS_DIR",
    sessions: "REXTORA_AGENT_SESSIONS_DIR",
    plans: "REXTORA_AGENT_PLANS_DIR",
    tasks: "REXTORA_AGENT_TASKS_DIR",
    data: "REXTORA_DATA_DIR",
    eventLimit: "REXTORA_AGENT_EVENT_ACTIVE_LIMIT",
  })) {
    const value = previousRoots[key];
    if (value === undefined) delete process.env[envName];
    else process.env[envName] = value;
  }
  previousRoots = {};
  if (root) fs.rmSync(root, { recursive: true, force: true });
  root = null;
});

describe("persisted Agent event log integrity", () => {
  it("reads bounded append-order pages and resumes strictly after the cursor", () => {
    useIsolatedRoots();
    const sessionId = "agent_event_cursor01";
    for (let index = 1; index <= 5; index += 1) {
      appendAgentEvent({
        eventId: `event_cursor_${index}`,
        type: "search.progress",
        sessionId,
        entityId: "job_cursor_fixture",
        taskId: null,
        at: new Date(Date.UTC(2026, 9, 27, 0, 0, index)).toISOString(),
        source: "engine_store",
        payload: { progress: index },
      });
    }

    const initial = readAgentEventPage(sessionId, { limit: 2 });
    expect(initial.events.map((event) => event.eventId)).toEqual(["event_cursor_4", "event_cursor_5"]);
    expect(initial.nextCursor).toBe("event_cursor_5");
    expect(initial.olderAvailable).toBe(true);
    expect(initial.hasMore).toBe(false);

    const firstIncrement = readAgentEventPage(sessionId, { afterEventId: "event_cursor_2", limit: 1 });
    expect(firstIncrement.events.map((event) => event.eventId)).toEqual(["event_cursor_3"]);
    expect(firstIncrement.nextCursor).toBe("event_cursor_3");
    expect(firstIncrement.hasMore).toBe(true);

    const nextIncrement = readAgentEventPage(sessionId, { afterEventId: firstIncrement.nextCursor, limit: 2 });
    expect(nextIncrement.events.map((event) => event.eventId)).toEqual(["event_cursor_4", "event_cursor_5"]);
    expect(nextIncrement.hasMore).toBe(false);
    expect(nextIncrement.integrity.status).toBe("complete");
  });

  it("marks a cursor missing after retention or corruption instead of pretending the page is complete", () => {
    useIsolatedRoots();
    const sessionId = "agent_event_cursor02";
    const eventRoot = process.env.REXTORA_AGENT_EVENTS_DIR!;
    fs.mkdirSync(eventRoot, { recursive: true });
    fs.writeFileSync(path.join(eventRoot, `${sessionId}.history-truncated`), "v1\n", "utf8");
    fs.writeFileSync(path.join(eventRoot, `${sessionId}.jsonl`), "{invalid json}\n", "utf8");

    const page = readAgentEventPage(sessionId, { afterEventId: "event_pruned_cursor" });
    expect(page.cursorFound).toBe(false);
    expect(page.events).toEqual([]);
    expect(page.integrity).toEqual({ status: "partial", unreadableRecords: 1, truncated: true });
  });

  it("rejects invalid event page sizes", () => {
    useIsolatedRoots();
    expect(() => readAgentEventPage("agent_event_cursor03", { limit: 0 }))
      .toThrow("AGENT_EVENT_PAGE_LIMIT_INVALID");
    expect(() => readAgentEventPage("agent_event_cursor03", { limit: 201 }))
      .toThrow("AGENT_EVENT_PAGE_LIMIT_INVALID");
  });

  it("reports malformed persisted records while retaining readable events", () => {
    useIsolatedRoots();
    const sessionId = "agent_event_integrity1";
    const event = {
      eventId: "event_valid_1",
      type: "search.progress",
      sessionId,
      entityId: "job_integrity_fixture",
      taskId: null,
      at: "2026-10-16T00:00:00.000Z",
      source: "engine_store",
      payload: { progress: 1 },
    };
    const eventRoot = process.env.REXTORA_AGENT_EVENTS_DIR!;
    fs.mkdirSync(eventRoot, { recursive: true });
    fs.writeFileSync(
      path.join(eventRoot, `${sessionId}.jsonl`),
      `${JSON.stringify(event)}\n{invalid json}\n${JSON.stringify({ ...event, eventId: "event_valid_2" })}\n`,
      "utf8",
    );

    const log = readAgentEventLog(sessionId);
    expect(log.events.map((item) => item.eventId)).toEqual(["event_valid_1", "event_valid_2"]);
    expect(log.integrity).toEqual({ status: "partial", unreadableRecords: 1, truncated: false });
    const replayed: string[] = [];
    expect(replayAgentEvents(sessionId, (item) => replayed.push(item.eventId))).toBe(0);
    expect(replayed).toEqual([]);
  });

  it("counts structurally invalid and cross-session records as unreadable", () => {
    useIsolatedRoots();
    const sessionId = "agent_event_integrity2";
    const event = {
      eventId: "event_valid_1",
      type: "search.progress",
      sessionId,
      entityId: "job_integrity_fixture",
      taskId: null,
      at: "2026-10-16T00:00:00.000Z",
      source: "engine_store",
      payload: { progress: 1 },
    };
    const eventRoot = process.env.REXTORA_AGENT_EVENTS_DIR!;
    fs.mkdirSync(eventRoot, { recursive: true });
    fs.writeFileSync(
      path.join(eventRoot, `${sessionId}.jsonl`),
      `${JSON.stringify(event)}\n${JSON.stringify({ ...event, eventId: "event_other_session", sessionId: "agent_another_session" })}\n${JSON.stringify({ ...event, eventId: "event_invalid_type", type: "not.a.valid.event" })}\n`,
      "utf8",
    );

    const log = readAgentEventLog(sessionId);
    expect(log.events.map((item) => item.eventId)).toEqual(["event_valid_1"]);
    expect(log.integrity).toEqual({ status: "partial", unreadableRecords: 2, truncated: false });
  });

  it("does not report a retention-truncated lifecycle history as complete", async () => {
    useIsolatedRoots();
    const sessionId = "agent_event_retention1";
    process.env.REXTORA_AGENT_EVENT_ACTIVE_LIMIT = "50";
    for (let index = 0; index < 251; index += 1) {
      appendAgentEvent({
        eventId: `event_retention_${index}`,
        type: "search.progress",
        sessionId,
        entityId: "job_retention_fixture",
        taskId: null,
        at: new Date(Date.UTC(2026, 9, 24, 0, 0, index)).toISOString(),
        source: "engine_store",
        payload: { progress: index },
      });
    }

    const log = readAgentEventLog(sessionId);
    expect(log.events.map((event) => event.payload.progress)).toEqual(
      Array.from({ length: 151 }, (_, index) => index + 100),
    );
    expect(log.events.some((event) => event.eventId === "event_retention_0")).toBe(false);
    expect(log.integrity).toEqual({ status: "partial", unreadableRecords: 0, truncated: true });
    const current = await handleLifecycleCurrent({}, {
      sessionId,
      userId: null,
      userRole: null,
      approved: false,
      approvalId: null,
      toolIdempotencyKey: null,
      lifecycleContext: null,
      entityMemory: null,
    });
    expect(current.eventLogIntegrity).toEqual(log.integrity);
  });

  it("does not replay a partial event log into the persisted task projection", async () => {
    useIsolatedRoots();
    const sessionId = "agent_event_integrity3";
    const plan = createPlanV2({
      sessionId,
      goal: "isolated lifecycle replay",
      steps: [{
        stepId: "create_search",
        toolId: "search.create",
        arguments: {},
        dependsOn: [],
        requiresApproval: true,
      }],
      now: "2026-10-16T00:00:00.000Z",
    });
    savePlanV2(plan);
    const { task } = createTaskFromPlan(plan, "event-integrity-test");
    const validEvent = {
      eventId: "event_search_created",
      type: "search.created",
      sessionId,
      entityId: "search_partial_log_fixture",
      taskId: task.taskId,
      at: "2026-10-16T00:00:01.000Z",
      source: "tool",
      payload: {},
    };
    const eventFile = path.join(process.env.REXTORA_AGENT_EVENTS_DIR!, `${sessionId}.jsonl`);
    fs.mkdirSync(path.dirname(eventFile), { recursive: true });
    fs.writeFileSync(eventFile, `${JSON.stringify(validEvent)}\n{corrupt}\n`, "utf8");

    recoverLifecycleFromEvents(sessionId);

    const recoveredTask = readTaskLedger(sessionId).tasks[0];
    expect(recoveredTask?.state).toBe("awaiting_approval");
    expect(recoveredTask?.engineRefs.searchJobId).toBeNull();
    const current = await handleLifecycleCurrent({}, {
      sessionId,
      userId: null,
      userRole: null,
      approved: false,
      approvalId: null,
      toolIdempotencyKey: null,
      lifecycleContext: null,
      entityMemory: null,
    });
    expect(current.eventLogIntegrity).toEqual({ status: "partial", unreadableRecords: 1, truncated: false });
  });
});
