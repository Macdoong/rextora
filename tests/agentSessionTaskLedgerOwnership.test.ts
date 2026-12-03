import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as sessionGet } from "../app/api/rextora/agent/session/route";
import { GET as sessionEventsGet } from "../app/api/rextora/agent/session/events/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { resolveOwnedAgentSessionId } from "../src/lib/rextora/agent/v2/session/sessionPersistence";
import { appendAgentEvent } from "../src/lib/rextora/agent/v2/events/eventStore";
import { mutateTaskLedger, readTaskLedger } from "../src/lib/rextora/agent/v2/tasks/taskStore";

const ENV_KEYS = [
  "REXTORA_DATA_DIR",
  "REXTORA_AGENT_SESSIONS_DIR",
  "REXTORA_AGENT_TASKS_DIR",
  "REXTORA_AGENT_MEMORY_DIR",
  "REXTORA_AGENT_EVENTS_DIR",
  "REXTORA_STRATEGIES_DIR",
  "REXTORA_PAPER_SESSIONS_DIR",
] as const;

describe("Agent session task-ledger ownership", () => {
  let root: string;
  let previousEnv: Partial<Record<(typeof ENV_KEYS)[number], string>>;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-task-owner-"));
    previousEnv = Object.fromEntries(
      ENV_KEYS.flatMap((key) => process.env[key] == null ? [] : [[key, process.env[key]!]]),
    );
    process.env.REXTORA_DATA_DIR = path.join(root, "data");
    process.env.REXTORA_AGENT_SESSIONS_DIR = path.join(root, "sessions");
    process.env.REXTORA_AGENT_TASKS_DIR = path.join(root, "tasks");
    process.env.REXTORA_AGENT_MEMORY_DIR = path.join(root, "memory");
    process.env.REXTORA_AGENT_EVENTS_DIR = path.join(root, "events");
    process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
    process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(root, "paper-sessions");
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const value = previousEnv[key];
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function owner(label: string): Promise<{ token: string; userId: string }> {
    const user = await createUser({
      username: `task_owner_${label}_${Math.random().toString(36).slice(2, 9)}`,
      displayName: `Task owner ${label}`,
      role: "operator",
      password: "test-only-task-owner-password",
    });
    return { token: createSession(user.userId).token, userId: user.userId };
  }

  function request(sessionId: string, token: string): Request {
    return new Request(
      new URL(`/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId)}`, "http://localhost"),
      { headers: { Cookie: `${AUTH_SESSION_COOKIE}=${token}`, Origin: "http://localhost" } },
    );
  }

  function eventsRequest(sessionId: string, token: string): Request {
    return new Request(
      new URL(`/api/rextora/agent/session/events?sessionId=${encodeURIComponent(sessionId)}`, "http://localhost"),
      { headers: { Cookie: `${AUTH_SESSION_COOKIE}=${token}`, Origin: "http://localhost" } },
    );
  }

  it("does not expose another owner's task, Search, Backtest, or Paper references via shared or guessed session keys", async () => {
    const ownerA = await owner("a");
    const ownerB = await owner("b");
    const clientKey = "agent_taskledger_shared01";
    const sessionA = resolveOwnedAgentSessionId(clientKey, ownerA.userId);
    const privateRefs = {
      taskId: "private-task-owner-a-01",
      searchJobId: "private-search-owner-a-01",
      backtestRunId: "private-backtest-owner-a-01",
      paperSessionId: "private-paper-owner-a-01",
    };
    mutateTaskLedger(sessionA, (ledger) => ({
      ...ledger,
      tasks: [...ledger.tasks, {
        taskId: privateRefs.taskId,
        sessionId: sessionA,
        planId: "private-plan-owner-a-01",
        planHash: "private-plan-hash-owner-a-01",
        revision: 1,
        state: "executing",
        writeTask: true,
        steps: [],
        engineRefs: {
          searchJobId: privateRefs.searchJobId,
          backtestRunId: privateRefs.backtestRunId,
          paperSessionId: privateRefs.paperSessionId,
        },
        idempotencyKey: "private-idempotency-owner-a-01",
        createdAt: "2026-10-30T00:00:00.000Z",
        updatedAt: "2026-10-30T00:01:00.000Z",
      }],
    }));
    const ownerLedgerBefore = readTaskLedger(sessionA);

    for (const requestedId of [clientKey, sessionA]) {
      const response = await sessionGet(request(requestedId, ownerB.token));
      expect(response.status).toBe(200);
      const body = await response.text();
      for (const secretRef of Object.values(privateRefs)) expect(body).not.toContain(secretRef);
      expect(body).not.toContain("private-plan-owner-a-01");
      expect(body).not.toContain("private-plan-hash-owner-a-01");
      expect(body).not.toContain("private-idempotency-owner-a-01");
      expect(body).not.toContain(sessionA);
    }

    expect(readTaskLedger(sessionA)).toEqual(ownerLedgerBefore);
    expect(readTaskLedger(resolveOwnedAgentSessionId(clientKey, ownerB.userId)).tasks).toEqual([]);
  });

  it("scopes event-feed API reads to the authenticated owner for shared and guessed session keys", async () => {
    const ownerA = await owner("events_a");
    const ownerB = await owner("events_b");
    const clientKey = "agent_eventfeed_shared01";
    const sessionA = resolveOwnedAgentSessionId(clientKey, ownerA.userId);
    const privateEventRef = "private-event-owner-a-01";
    appendAgentEvent({
      eventId: "event_private_owner_a_0001",
      type: "search.progress",
      sessionId: sessionA,
      entityId: privateEventRef,
      taskId: "private-task-event-owner-a",
      at: "2026-10-30T00:00:00.000Z",
      source: "engine_store",
      payload: { status: "running", progress: 42, privateRef: privateEventRef },
    });

    const ownerResponse = await sessionEventsGet(eventsRequest(clientKey, ownerA.token));
    expect(ownerResponse.status).toBe(200);
    const ownerBody = await ownerResponse.text();
    expect(ownerBody).toContain("event_private_owner_a_0001");
    expect(ownerBody).not.toContain(privateEventRef);
    expect(ownerBody).not.toContain("private-task-event-owner-a");

    for (const requestedId of [clientKey, sessionA]) {
      const response = await sessionEventsGet(eventsRequest(requestedId, ownerB.token));
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).not.toContain("event_private_owner_a_0001");
      expect(body).not.toContain(privateEventRef);
      expect(body).not.toContain("private-task-event-owner-a");
      expect(body).not.toContain(sessionA);
      expect(body).toContain('"events":[]');
    }
  });
});
