import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as listPaperGet, POST as createPaperPost } from "../app/api/rextora/paper/session/route";
import { GET as paperDetailGet, POST as paperActionPost } from "../app/api/rextora/paper/session/[id]/route";
import { ensureTestUser, authedRequest } from "./helpers/authSession";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import {
  activatePaperSession,
  applySafePaperSessionCloseAccounting,
  getPaperSession,
  listPaperSessions,
  preparePaperSession,
} from "../src/lib/rextora/paper/paperSessionStore";
import { executeTool } from "../src/lib/rextora/agent/v2/tools/toolExecutor";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { savePaperPositions } from "../src/lib/rextora/storage/tradeStore";
import type { Position } from "../src/lib/rextora/types";
import { preparePaperSessionService, startPaperSessionFromStrategy } from "../src/lib/rextora/paper/paperSessionService";
import { createSessionOnDisk, resolveOwnedAgentSessionId } from "../src/lib/rextora/agent/v2/session/sessionPersistence";
import { readAgentEvents } from "../src/lib/rextora/agent/v2/events/eventStore";
import { GET as agentEventsGet } from "../app/api/rextora/agent/session/events/route";
import {
  pausePaperSessionService,
  readPaperLifecycleActivityOutcome,
  stopPaperSessionService,
} from "../src/lib/rextora/paper/paperSessionService";
import {
  listPendingPaperOperatorActivity,
  persistPendingPaperOperatorActivity,
} from "../src/lib/rextora/paper/paperOperatorActivityOutbox";

describe("Paper session owner isolation", () => {
  let cleanupStrategies: (() => void) | undefined;
  let paperRoot = "";
  let dataRoot = "";
  let previousPaperRoot: string | undefined;
  let previousDataRoot: string | undefined;
  let previousAgentSessionsRoot: string | undefined;
  let previousAgentEventsRoot: string | undefined;

  beforeEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = installIsolatedStrategyStore().cleanup;
    ensureStrategyStore();
    previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    previousDataRoot = process.env.REXTORA_DATA_DIR;
    previousAgentSessionsRoot = process.env.REXTORA_AGENT_SESSIONS_DIR;
    previousAgentEventsRoot = process.env.REXTORA_AGENT_EVENTS_DIR;
    paperRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-owner-"));
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-monitor-data-"));
    process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_AGENT_SESSIONS_DIR = path.join(dataRoot, "agent-sessions");
    process.env.REXTORA_AGENT_EVENTS_DIR = path.join(dataRoot, "agent-events");
    invalidateJsonStoreCache();
  });

  afterEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = undefined;
    fs.rmSync(paperRoot, { recursive: true, force: true });
    fs.rmSync(dataRoot, { recursive: true, force: true });
    if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
    else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
    if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousDataRoot;
    if (previousAgentSessionsRoot === undefined) delete process.env.REXTORA_AGENT_SESSIONS_DIR;
    else process.env.REXTORA_AGENT_SESSIONS_DIR = previousAgentSessionsRoot;
    if (previousAgentEventsRoot === undefined) delete process.env.REXTORA_AGENT_EVENTS_DIR;
    else process.env.REXTORA_AGENT_EVENTS_DIR = previousAgentEventsRoot;
    invalidateJsonStoreCache();
  });

  it("rejects a Paper lifecycle mutation without a retry key before changing persisted state", async () => {
    const owner = await ensureTestUser("operator");
    const strategy = createStrategy({
      name: "missing lifecycle retry-key fixture",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
    });
    const createdResponse = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            strategyId: strategy.id,
            idempotencyKey: "paper-missing-lifecycle-key-prepare",
          }),
        },
        "operator",
      ),
    );
    expect(createdResponse.status).toBe(201);
    const created = await createdResponse.json() as { data?: { session?: { id?: string } } };
    const sessionId = created.data?.session?.id;
    expect(sessionId).toBeTruthy();
    if (!sessionId) throw new Error("isolated Paper session was not created");
    const before = getPaperSession(sessionId, { rootDir: paperRoot });
    expect(before?.status).toBe("ready");

    const response = await paperActionPost(
      await authedRequest(
        `http://localhost/api/rextora/paper/session/${sessionId}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "stop", strategyId: strategy.id }),
        },
        "operator",
      ),
      { params: Promise.resolve({ id: sessionId }) },
    );

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("idempotency key");
    const after = getPaperSession(sessionId, { rootDir: paperRoot });
    expect(after).toMatchObject({
      id: before?.id,
      status: before?.status,
      version: before?.version,
      exchangeCalled: false,
    });

    const headerKeyResponse = await paperActionPost(
      await authedRequest(
        `http://localhost/api/rextora/paper/session/${sessionId}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Idempotency-Key": "paper-missing-lifecycle-key-header-retry",
          },
          body: JSON.stringify({ action: "stop", strategyId: strategy.id }),
        },
        "operator",
      ),
      { params: Promise.resolve({ id: sessionId }) },
    );
    expect(headerKeyResponse.status).toBe(200);
    expect(getPaperSession(sessionId, { rootDir: paperRoot })).toMatchObject({
      status: "stopped",
      exchangeCalled: false,
    });
  });

  it("rejects unsupported condition-builder API starts before writing a Paper session", async () => {
    const owner = await ensureTestUser("operator");
    const strategy = createStrategy({
      name: "isolated unsupported condition-builder fixture",
      ownerUserId: owner.user.userId,
      strategyType: "condition_builder",
    });
    const agentSessionId = "agent_paperunsupported_12345678";
    const scopedAgentSessionId = resolveOwnedAgentSessionId(agentSessionId, owner.user.userId);
    createSessionOnDisk(scopedAgentSessionId);

    const response = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            strategyId: strategy.id,
            backtestRunId: "untrusted-client-run-id",
            virtualBalance: 1_000,
            approve: true,
            agentSessionId,
            idempotencyKey: "paper-unsupported-condition-builder",
          }),
        },
        "operator",
      ),
    );

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Backtest evidence is unavailable or does not match");
    expect(fs.readdirSync(paperRoot)).toEqual(["operator-activity-outbox"]);
    expect(listPendingPaperOperatorActivity({
      ownerUserId: owner.user.userId,
      agentSessionId: scopedAgentSessionId,
    })).toEqual([]);
  });

  it("rejects an unknown persisted strategy family at the authenticated Paper API boundary", async () => {
    const owner = await ensureTestUser("operator");
    const strategy = createStrategy({
      name: "isolated unknown strategy family",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
    });
    const strategyFile = path.join(
      process.env.REXTORA_STRATEGIES_DIR ?? path.join(process.env.REXTORA_DATA_DIR!, "strategies"),
      `${strategy.id}.json`,
    );
    const stored = JSON.parse(fs.readFileSync(strategyFile, "utf8")) as {
      strategyType?: string;
    };
    stored.strategyType = "future_strategy_family";
    fs.writeFileSync(strategyFile, JSON.stringify(stored));

    const response = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            strategyId: strategy.id,
            virtualBalance: 1_000,
            approve: true,
            idempotencyKey: "paper-unknown-family-rejection",
          }),
        },
        "operator",
      ),
    );

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("전략 유형이 지원되지 않거나");
    expect(listPaperSessions()).toEqual([]);
  });

  it("records direct Paper page transitions in the existing owner's Agent activity feed", async () => {
    const owner = await ensureTestUser("operator");
    const strategy = createStrategy({
      name: "isolated paper lifecycle activity fixture",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
    });
    const agentSessionId = "agent_paperactivityroute_12345678";
    const scopedAgentSessionId = resolveOwnedAgentSessionId(agentSessionId, owner.user.userId);
    createSessionOnDisk(scopedAgentSessionId);

    const created = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ strategyId: strategy.id, agentSessionId, idempotencyKey: "paper-lifecycle-activity-prepare" }),
        },
        "operator",
      ),
    );
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      data?: { session?: { id?: string; status?: string; exchangeCalled?: boolean } };
    };
    const paperSessionId = createdBody.data?.session?.id;
    expect(paperSessionId).toBeTruthy();
    expect(createdBody.data?.session).toMatchObject({ status: "ready", exchangeCalled: false });
    expect(readAgentEvents(scopedAgentSessionId)).toMatchObject([
      { type: "paper.prepared", entityId: paperSessionId, source: "operator", payload: { status: "ready" } },
    ]);

    const stopped = await paperActionPost(
      await authedRequest(
        `http://localhost/api/rextora/paper/session/${paperSessionId}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "stop", strategyId: strategy.id, agentSessionId, idempotencyKey: "paper-lifecycle-activity-stop" }),
        },
        "operator",
      ),
      { params: Promise.resolve({ id: paperSessionId! }) },
    );
    expect(stopped.status).toBe(200);
    expect(readAgentEvents(scopedAgentSessionId)).toMatchObject([
      { type: "paper.prepared", entityId: paperSessionId, source: "operator", payload: { status: "ready" } },
      { type: "paper.stopped", entityId: paperSessionId, source: "operator", payload: { status: "stopped" } },
    ]);
  });

  it("binds header-only Paper preparation activity to the same idempotency key", async () => {
    const owner = await ensureTestUser("operator");
    const strategy = createStrategy({
      name: "isolated header-idempotency Paper fixture",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
    });
    const agentSessionId = "agent_paperheaderkey_12345678";
    const scopedAgentSessionId = resolveOwnedAgentSessionId(agentSessionId, owner.user.userId);
    createSessionOnDisk(scopedAgentSessionId);
    const idempotencyKey = "paper-header-only-activity-key";

    const response = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify({ strategyId: strategy.id, agentSessionId }),
        },
        "operator",
      ),
    );

    expect(response.status).toBe(201);
    const body = (await response.json()) as { data?: { session?: { id?: string } } };
    const paperSessionId = body.data?.session?.id;
    expect(paperSessionId).toBeTruthy();
    const event = readAgentEvents(scopedAgentSessionId).find((item) => item.type === "paper.prepared");
    expect(event?.eventId).toBe(`operator_paper_${createHash("sha256")
      .update(`${scopedAgentSessionId}:${paperSessionId}:prepare:${idempotencyKey}`)
      .digest("hex").slice(0, 24)}`);
  });

  it("recovers a missing operator event when an idempotent Paper transition is replayed", async () => {
    const owner = await ensureTestUser("operator");
    const strategy = createStrategy({
      name: "isolated paper lifecycle retry fixture",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
    });
    const agentSessionId = "agent_paperactivityretry_12345678";
    const scopedAgentSessionId = resolveOwnedAgentSessionId(agentSessionId, owner.user.userId);
    createSessionOnDisk(scopedAgentSessionId);
    const created = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ strategyId: strategy.id, idempotencyKey: "paper-outbox-recovery-prepare" }),
        },
        "operator",
      ),
    );
    const createdBody = (await created.json()) as { data?: { session?: { id?: string } } };
    const paperSessionId = createdBody.data?.session?.id;
    expect(paperSessionId).toBeTruthy();
    const idempotencyKey = `paper-operator-recovery-${paperSessionId}`;
    const blockedEventRoot = path.join(dataRoot, "agent-event-root-is-a-file");
    fs.writeFileSync(blockedEventRoot, "blocked");
    process.env.REXTORA_AGENT_EVENTS_DIR = blockedEventRoot;

    const firstStop = await paperActionPost(
      await authedRequest(
        `http://localhost/api/rextora/paper/session/${paperSessionId}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "stop", strategyId: strategy.id, idempotencyKey, agentSessionId }),
        },
        "operator",
      ),
      { params: Promise.resolve({ id: paperSessionId! }) },
    );
    expect(firstStop.status).toBe(200);
    const firstStopBody = (await firstStop.json()) as {
      data?: { session?: { status?: string }; activityEventStatus?: string };
    };
    expect(firstStopBody.data).toMatchObject({
      session: { status: "stopped" },
      activityEventStatus: "pending",
    });
    expect(fs.readFileSync(blockedEventRoot, "utf8")).toBe("blocked");

    process.env.REXTORA_AGENT_EVENTS_DIR = path.join(dataRoot, "agent-events");
    expect(readAgentEvents(scopedAgentSessionId)).toEqual([]);

    // Simulate retry after a transition committed but before its activity event
    // was associated with the conversation. The durable lifecycle receipt
    // replays the committed state; the event append then succeeds idempotently.
    const replayedStop = await paperActionPost(
      await authedRequest(
        `http://localhost/api/rextora/paper/session/${paperSessionId}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "stop", strategyId: strategy.id, idempotencyKey, agentSessionId }),
        },
        "operator",
      ),
      { params: Promise.resolve({ id: paperSessionId! }) },
    );
    expect(replayedStop.status).toBe(200);
    const replayedStopBody = (await replayedStop.json()) as {
      data?: { session?: { status?: string }; activityEventStatus?: string };
    };
    expect(replayedStopBody.data).toMatchObject({
      session: { status: "stopped" },
      activityEventStatus: "recorded",
    });
    expect(readAgentEvents(scopedAgentSessionId)).toMatchObject([
      { type: "paper.stopped", entityId: paperSessionId, source: "operator", payload: { status: "stopped" } },
    ]);
  });

  it("reconciles a committed Paper receipt after process loss without replaying the Paper action", async () => {
    const owner = await ensureTestUser("operator");
    const strategy = createStrategy({
      name: "isolated paper server outbox recovery fixture",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
    });
    const agentSessionId = "agent_paperoutboxrecovery_12345678";
    const scopedAgentSessionId = resolveOwnedAgentSessionId(agentSessionId, owner.user.userId);
    createSessionOnDisk(scopedAgentSessionId);
    const created = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ strategyId: strategy.id, idempotencyKey: "paper-outbox-process-loss-prepare" }),
        },
        "operator",
      ),
    );
    const createdBody = (await created.json()) as { data?: { session?: { id?: string; status?: string } } };
    const paperSessionId = createdBody.data?.session?.id;
    expect(paperSessionId).toBeTruthy();
    const idempotencyKey = `paper-operator-crash-recovery-${paperSessionId}`;

    // Durable intent is written before the operation; then run the canonical
    // Paper service directly to model process loss before the route can append
    // the Agent event or save its returned outcome.
    persistPendingPaperOperatorActivity({
      ownerUserId: owner.user.userId,
      agentSessionId,
      operation: "stop",
      idempotencyKey,
      strategyId: strategy.id,
      paperSessionId,
    });
    const stopped = await stopPaperSessionService({
      sessionId: paperSessionId!,
      strategyId: strategy.id,
      idempotencyKey,
    }, { actor: owner.user, manageExecutor: false });
    expect(stopped).toMatchObject({ id: paperSessionId, status: "stopped" });
    expect(readAgentEvents(scopedAgentSessionId)).toEqual([]);
    expect(listPendingPaperOperatorActivity({
      ownerUserId: owner.user.userId,
      agentSessionId: scopedAgentSessionId,
    })).toHaveLength(1);
    expect(readPaperLifecycleActivityOutcome({
      ownerUserId: owner.user.userId,
      operation: "stop",
      idempotencyKey,
      strategyId: strategy.id,
      paperSessionId,
    }, { actor: owner.user, manageExecutor: false })).toMatchObject({
      sessionId: paperSessionId,
      status: "stopped",
      version: stopped.version,
    });
    expect(readAgentEvents(scopedAgentSessionId)).toEqual([]);

    const foreignEventsResponse = await agentEventsGet(
      await authedRequest(
        `http://localhost/api/rextora/agent/session/events?sessionId=${encodeURIComponent(agentSessionId)}`,
        { method: "GET" },
        "ceo",
      ),
    );
    const foreignEventsBody = (await foreignEventsResponse.json()) as {
      data?: { events?: unknown[] };
    };
    expect(foreignEventsBody.data?.events).toEqual([]);
    expect(listPendingPaperOperatorActivity({
      ownerUserId: owner.user.userId,
      agentSessionId: scopedAgentSessionId,
    })).toHaveLength(1);

    const eventsResponse = await agentEventsGet(
      await authedRequest(
        `http://localhost/api/rextora/agent/session/events?sessionId=${encodeURIComponent(agentSessionId)}`,
        { method: "GET" },
        "operator",
      ),
    );
    expect(eventsResponse.status).toBe(200);
    const eventsBody = (await eventsResponse.json()) as {
      data?: { events?: Array<{ type?: string; eventId?: string; status?: string }> };
    };
    expect(eventsBody.data?.events).toHaveLength(1);
    expect(eventsBody.data?.events?.[0]).toMatchObject({
      type: "paper.stopped",
      status: "stopped",
    });
    const firstEventId = eventsBody.data?.events?.[0]?.eventId;

    const repeatedRead = await agentEventsGet(
      await authedRequest(
        `http://localhost/api/rextora/agent/session/events?sessionId=${encodeURIComponent(agentSessionId)}`,
        { method: "GET" },
        "operator",
      ),
    );
    const repeatedBody = (await repeatedRead.json()) as {
      data?: { events?: Array<{ eventId?: string }> };
    };
    expect(repeatedBody.data?.events).toHaveLength(1);
    expect(repeatedBody.data?.events?.[0]?.eventId).toBe(firstEventId);
    expect(readAgentEvents(scopedAgentSessionId)).toHaveLength(1);
    expect(getPaperSession(paperSessionId!)).toMatchObject({
      status: "stopped",
      version: stopped.version,
    });
  });

  it("marks the activity feed partial while an outbox intent has no authoritative Paper result", async () => {
    const owner = await ensureTestUser("operator");
    const agentSessionId = "agent_paperoutboxpending_12345678";
    const scopedAgentSessionId = resolveOwnedAgentSessionId(agentSessionId, owner.user.userId);
    createSessionOnDisk(scopedAgentSessionId);
    persistPendingPaperOperatorActivity({
      ownerUserId: owner.user.userId,
      agentSessionId,
      operation: "pause",
      idempotencyKey: "paper-operator-not-yet-committed",
      strategyId: "missing_strategy",
      paperSessionId: "paper_pending-result",
    });

    const response = await agentEventsGet(
      await authedRequest(
        `http://localhost/api/rextora/agent/session/events?sessionId=${encodeURIComponent(agentSessionId)}`,
        { method: "GET" },
        "operator",
      ),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data?: { events?: unknown[]; integrity?: { status?: string } };
    };
    expect(body.data).toMatchObject({
      events: [],
      integrity: { status: "partial" },
    });
    expect(listPendingPaperOperatorActivity({
      ownerUserId: owner.user.userId,
      agentSessionId: scopedAgentSessionId,
    })).toHaveLength(1);
  });

  it("reconciles a started Paper receipt from the outbox without starting the executor again", async () => {
    const owner = await ensureTestUser("operator");
    const strategy = createStrategy({
      name: "isolated paper start recovery fixture",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
      timeframe: "15m",
    });
    const agentSessionId = "agent_paperstartrecovery_12345678";
    const scopedAgentSessionId = resolveOwnedAgentSessionId(agentSessionId, owner.user.userId);
    createSessionOnDisk(scopedAgentSessionId);
    const idempotencyKey = "paper-operator-start-recovery";
    persistPendingPaperOperatorActivity({
      ownerUserId: owner.user.userId,
      agentSessionId,
      operation: "start",
      idempotencyKey,
      strategyId: strategy.id,
    });

    const started = await startPaperSessionFromStrategy({
      strategyId: strategy.id,
      idempotencyKey,
      virtualBalance: 1_000,
      symbol: "BTCUSDT",
      timeframe: "15m",
    }, { actor: owner.user, manageExecutor: false });
    expect(started.status).toBe("active");
    expect(readAgentEvents(scopedAgentSessionId)).toEqual([]);

    const response = await agentEventsGet(
      await authedRequest(
        `http://localhost/api/rextora/agent/session/events?sessionId=${encodeURIComponent(agentSessionId)}`,
        { method: "GET" },
        "operator",
      ),
    );
    expect(response.status).toBe(200);
    const body = await response.json() as {
      data?: { events?: Array<{ eventId?: string; type?: string; status?: string }> };
    };
    expect(body.data?.events).toHaveLength(1);
    expect(body.data?.events?.[0]).toMatchObject({ type: "paper.activated", status: "active" });
    const eventId = body.data?.events?.[0]?.eventId;

    const again = await agentEventsGet(
      await authedRequest(
        `http://localhost/api/rextora/agent/session/events?sessionId=${encodeURIComponent(agentSessionId)}`,
        { method: "GET" },
        "operator",
      ),
    );
    const againBody = await again.json() as {
      data?: { events?: Array<{ eventId?: string }> };
    };
    expect(againBody.data?.events).toHaveLength(1);
    expect(againBody.data?.events?.[0]?.eventId).toBe(eventId);
    expect(getPaperSession(started.id)).toMatchObject({ status: "active", version: started.version });

    const paused = await pausePaperSessionService({
      sessionId: started.id,
      strategyId: strategy.id,
      idempotencyKey: "paper-operator-after-recovery-pause",
    }, { actor: owner.user, manageExecutor: false });
    expect(paused.status).toBe("paused");
    expect(readPaperLifecycleActivityOutcome({
      ownerUserId: owner.user.userId,
      operation: "start",
      idempotencyKey,
      strategyId: strategy.id,
      paperSessionId: started.id,
    }, { actor: owner.user, manageExecutor: false })).toMatchObject({
      sessionId: started.id,
      status: "active",
      version: started.version,
    });
  });

  it("lists, reads, and mutates only the authenticated owner's session", async () => {
    const owner = await ensureTestUser("operator");
    const other = await ensureTestUser("ceo");
    expect(other.user.userId).not.toBe(owner.user.userId);
    const strategy = createStrategy({
      name: "isolated paper owner fixture",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
    });

    const created = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ strategyId: strategy.id, idempotencyKey: "paper-owner-isolation-prepare" }),
        },
        "operator",
      ),
    );
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { data?: { session?: { id?: string; ownerUserId?: string } } };
    const sessionId = createdBody.data?.session?.id;
    expect(sessionId).toBeTruthy();
    expect(createdBody.data?.session?.ownerUserId).toBe(owner.user.userId);
    const persisted = JSON.parse(
      fs.readFileSync(path.join(paperRoot, `${sessionId}.json`), "utf8"),
    ) as { ownerUserId?: string };
    expect(persisted.ownerUserId).toBe(owner.user.userId);
    const persistedIndex = JSON.parse(
      fs.readFileSync(path.join(paperRoot, "index.json"), "utf8"),
    ) as { sessions: Array<{ id: string; ownerUserId?: string | null }> };
    expect(
      persistedIndex.sessions.find((session) => session.id === sessionId)?.ownerUserId,
    ).toBe(owner.user.userId);

    const crossOwnerCreate = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ strategyId: strategy.id, idempotencyKey: "paper-owner-isolation-foreign-create" }),
        },
        "ceo",
      ),
    );
    expect(crossOwnerCreate.status).toBe(404);

    const ownerList = await listPaperGet(
      await authedRequest("http://localhost/api/rextora/paper/session", {}, "operator"),
    );
    const ownerListBody = (await ownerList.json()) as { data?: { sessions?: Array<{ id: string }> } };
    expect(ownerListBody.data?.sessions?.map((session) => session.id)).toContain(sessionId);

    const otherList = await listPaperGet(
      await authedRequest("http://localhost/api/rextora/paper/session", {}, "ceo"),
    );
    const otherListBody = (await otherList.json()) as { data?: { sessions?: Array<{ id: string }> } };
    expect(otherListBody.data?.sessions?.map((session) => session.id)).not.toContain(sessionId);

    const otherDetail = await paperDetailGet(
      await authedRequest(`http://localhost/api/rextora/paper/session/${sessionId}`, {}, "ceo"),
      { params: Promise.resolve({ id: sessionId! }) },
    );
    expect(otherDetail.status).toBe(404);

    const agentRead = await executeTool({
      toolId: "paper.session",
      input: { sessionId },
      context: {
        sessionId: "agent_foreign_paper_reader",
        userId: other.user.userId,
        userRole: "ceo",
      },
    });
    expect(agentRead.ok).toBe(true);
    expect((agentRead.data as { session?: unknown }).session).toBeNull();

    const otherStop = await paperActionPost(
      await authedRequest(
        `http://localhost/api/rextora/paper/session/${sessionId}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "stop", idempotencyKey: "paper-owner-isolation-foreign-stop" }),
        },
        "ceo",
      ),
      { params: Promise.resolve({ id: sessionId! }) },
    );
    expect(otherStop.status).toBe(404);

    const agentStop = await executeTool({
      toolId: "paper.stop",
      input: { sessionId, idempotencyKey: "foreign_agent_stop" },
      context: {
        sessionId: "agent_foreign_paper_writer",
        userId: other.user.userId,
        userRole: "ceo",
        approved: true,
        approvalId: "foreign_paper_stop_approval",
      },
    });
    expect(agentStop.ok).toBe(false);

    const ownerDetail = await paperDetailGet(
      await authedRequest(`http://localhost/api/rextora/paper/session/${sessionId}`, {}, "operator"),
      { params: Promise.resolve({ id: sessionId! }) },
    );
    expect(ownerDetail.status).toBe(200);
    const ownerDetailBody = (await ownerDetail.json()) as { data?: { session?: { status?: string } } };
    expect(ownerDetailBody.data?.session?.status).toBe("ready");
  });

  it("rejects foreign pause, resume, and approve routes without changing session or receipt files", async () => {
    const owner = await ensureTestUser("operator");
    const other = await ensureTestUser("ceo");
    expect(other.user.userId).not.toBe(owner.user.userId);
    const strategy = createStrategy({
      name: "isolated paper foreign lifecycle action matrix",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
    });
    const snapshotTree = (root: string): Array<[string, string]> => {
      if (!fs.existsSync(root)) return [];
      return fs.readdirSync(root, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name))
        .flatMap((entry) => {
          const fullPath = path.join(root, entry.name);
          const relativePath = path.relative(root, fullPath);
          return entry.isDirectory()
            ? snapshotTree(fullPath).map(([childPath, contents]) => [path.join(relativePath, childPath), contents] as [string, string])
            : entry.isFile()
              ? [[relativePath, fs.readFileSync(fullPath, "utf8")]]
              : [];
        });
    };
    const actionRequest = async (sessionId: string, action: "pause" | "resume" | "approve", key: string) =>
      paperActionPost(
        await authedRequest(
          `http://localhost/api/rextora/paper/session/${sessionId}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action, strategyId: strategy.id, idempotencyKey: key }),
          },
          "ceo",
        ),
        { params: Promise.resolve({ id: sessionId }) },
      );

    const active = await startPaperSessionFromStrategy({
      strategyId: strategy.id,
      ownerUserId: owner.user.userId,
      idempotencyKey: "paper-owner-action-matrix-active",
      virtualBalance: 1_000,
    }, { actor: owner.user, manageExecutor: false, rootDir: paperRoot });
    expect(active.status).toBe("active");
    const activeStoreBeforeForeignPause = snapshotTree(paperRoot);
    const foreignPause = await actionRequest(active.id, "pause", "paper-foreign-pause");
    expect(foreignPause.status).toBe(404);
    expect(snapshotTree(paperRoot)).toEqual(activeStoreBeforeForeignPause);
    expect(getPaperSession(active.id, { rootDir: paperRoot })).toMatchObject({
      status: "active",
      version: active.version,
      exchangeCalled: false,
    });

    const paused = await pausePaperSessionService({
      sessionId: active.id,
      strategyId: strategy.id,
      idempotencyKey: "paper-owner-action-matrix-pause",
    }, { actor: owner.user, manageExecutor: false, rootDir: paperRoot });
    expect(paused.status).toBe("paused");
    const pausedStoreBeforeForeignResume = snapshotTree(paperRoot);
    const foreignResume = await actionRequest(paused.id, "resume", "paper-foreign-resume");
    expect(foreignResume.status).toBe(404);
    expect(snapshotTree(paperRoot)).toEqual(pausedStoreBeforeForeignResume);
    expect(getPaperSession(paused.id, { rootDir: paperRoot })).toMatchObject({
      status: "paused",
      version: paused.version,
      exchangeCalled: false,
    });

    await stopPaperSessionService({
      sessionId: paused.id,
      strategyId: strategy.id,
      idempotencyKey: "paper-owner-action-matrix-stop",
    }, { actor: owner.user, manageExecutor: false, rootDir: paperRoot });
    const pending = preparePaperSessionService({
      strategyId: strategy.id,
      ownerUserId: owner.user.userId,
      idempotencyKey: "paper-owner-action-matrix-pending",
      requireApproval: true,
      virtualBalance: 1_000,
    }, { actor: owner.user, manageExecutor: false, rootDir: paperRoot });
    expect(pending.status).toBe("pending_approval");
    const pendingStoreBeforeForeignApprove = snapshotTree(paperRoot);
    const foreignApprove = await actionRequest(pending.id, "approve", "paper-foreign-approve");
    expect(foreignApprove.status).toBe(404);
    expect(snapshotTree(paperRoot)).toEqual(pendingStoreBeforeForeignApprove);
    expect(getPaperSession(pending.id, { rootDir: paperRoot })).toMatchObject({
      status: "pending_approval",
      version: pending.version,
      exchangeCalled: false,
    });
    expect(fs.existsSync(path.join(paperRoot, "order-ledger.json"))).toBe(false);
  });

  it("conceals an exact-key Paper prepare replay from another owner without changing persisted state", async () => {
    const owner = await ensureTestUser("operator");
    const other = await ensureTestUser("ceo");
    const strategy = createStrategy({
      name: "isolated exact-key paper prepare replay fixture",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
    });
    const idempotencyKey = "paper-owner-exact-key-replay";
    const created = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ strategyId: strategy.id, idempotencyKey }),
        },
        "operator",
      ),
    );
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      data?: { session?: { id?: string; ownerUserId?: string; status?: string; exchangeCalled?: boolean } };
    };
    const sessionId = createdBody.data?.session?.id;
    expect(sessionId).toBeTruthy();
    expect(createdBody.data?.session).toMatchObject({
      ownerUserId: owner.user.userId,
      status: "ready",
      exchangeCalled: false,
    });

    const snapshotTree = (root: string): Array<[string, string]> => {
      if (!fs.existsSync(root)) return [];
      return fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap((entry) => {
        const fullPath = path.join(root, entry.name);
        const relativePath = path.relative(root, fullPath);
        return entry.isDirectory()
          ? snapshotTree(fullPath).map(([childPath, contents]) => [path.join(relativePath, childPath), contents] as [string, string])
          : entry.isFile()
            ? [[relativePath, fs.readFileSync(fullPath, "utf8")]]
            : [];
      });
    };
    const before = snapshotTree(paperRoot);

    const foreignReplay = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ strategyId: strategy.id, idempotencyKey }),
        },
        "ceo",
      ),
    );
    expect(foreignReplay.status).toBe(404);

    const otherList = await listPaperGet(
      await authedRequest("http://localhost/api/rextora/paper/session", {}, "ceo"),
    );
    const otherListBody = (await otherList.json()) as { data?: { sessions?: Array<{ id: string }> } };
    expect(otherListBody.data?.sessions?.map((session) => session.id)).not.toContain(sessionId);
    expect(snapshotTree(paperRoot)).toEqual(before);
    expect(listPaperSessions({ rootDir: paperRoot })).toHaveLength(1);
    expect(getPaperSession(sessionId!, { rootDir: paperRoot })).toMatchObject({
      id: sessionId,
      ownerUserId: owner.user.userId,
      status: "ready",
      exchangeCalled: false,
    });
    expect(other.user.userId).not.toBe(owner.user.userId);
  });

  it("does not replace another owner's current shared Paper slot", async () => {
    const operator = await ensureTestUser("operator");
    const operatorStrategy = createStrategy({
      name: "operator paper fixture",
      ownerUserId: operator.user.userId,
      strategyType: "safe_params",
    });
    const operatorCreate = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ strategyId: operatorStrategy.id, idempotencyKey: "paper-slot-operator-prepare" }),
        },
        "operator",
      ),
    );
    const operatorBody = (await operatorCreate.json()) as { data?: { session?: { id: string } } };
    const sessionId = operatorBody.data!.session!.id;
    activatePaperSession(sessionId, { rootDir: paperRoot });

    const ceo = await ensureTestUser("ceo");
    const ceoStrategy = createStrategy({
      name: "ceo paper fixture",
      ownerUserId: ceo.user.userId,
      strategyType: "safe_params",
    });
    const secondCreate = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ strategyId: ceoStrategy.id, idempotencyKey: "paper-slot-ceo-prepare" }),
        },
        "ceo",
      ),
    );
    expect(secondCreate.status).toBe(409);

    const ownerDetail = await paperDetailGet(
      await authedRequest(`http://localhost/api/rextora/paper/session/${sessionId}`, {}, "operator"),
      { params: Promise.resolve({ id: sessionId }) },
    );
    const ownerDetailBody = (await ownerDetail.json()) as { data?: { session?: { status?: string } } };
    expect(ownerDetailBody.data?.session?.status).toBe("active");
  });

  it("returns active Paper monitoring only to the owning user", async () => {
    const owner = await ensureTestUser("operator");
    const strategy = createStrategy({
      name: "owner-scoped monitor fixture",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
    });
    const created = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ strategyId: strategy.id, idempotencyKey: "paper-monitor-prepare" }),
        },
        "operator",
      ),
    );
    const createdBody = (await created.json()) as { data?: { session?: { id?: string } } };
    const sessionId = createdBody.data?.session?.id;
    expect(sessionId).toBeTruthy();
    activatePaperSession(sessionId!, { rootDir: paperRoot });

    const ownerRead = await listPaperGet(
      await authedRequest("http://localhost/api/rextora/paper/session?active=1", {}, "operator"),
    );
    const ownerBody = (await ownerRead.json()) as {
      data?: { active?: { id?: string }; monitoring?: { id?: string; exchangeCalled?: boolean } | null };
    };
    expect(ownerBody.data?.active?.id).toBe(sessionId);
    expect(ownerBody.data?.monitoring).toMatchObject({ id: sessionId, exchangeCalled: false });

    const otherRead = await listPaperGet(
      await authedRequest("http://localhost/api/rextora/paper/session?active=1", {}, "ceo"),
    );
    const otherBody = (await otherRead.json()) as {
      data?: { active?: unknown; monitoring?: unknown };
    };
    expect(otherBody.data?.active).toBeNull();
    expect(otherBody.data?.monitoring).toBeNull();
  });


  it("replays a direct start idempotency key within the authenticated owner scope", async () => {
    const owner = await ensureTestUser("operator");
    const strategy = createStrategy({
      name: "isolated idempotent Paper start fixture",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
    });
    const options = {
      rootDir: paperRoot,
      actor: owner.user,
      manageExecutor: false as const,
    };

    const first = await startPaperSessionFromStrategy({
      strategyId: strategy.id,
      idempotencyKey: "owner-scoped-direct-start",
    }, options);
    const replay = await startPaperSessionFromStrategy({
      strategyId: strategy.id,
      idempotencyKey: "owner-scoped-direct-start",
    }, options);

    expect(replay.id).toBe(first.id);
    expect(replay.ownerUserId).toBe(owner.user.userId);
    expect(replay.status).toBe("active");
    expect(replay.exchangeCalled).toBe(false);
    expect(fs.readdirSync(paperRoot).filter((name) => /^paper_.*\.json$/.test(name))).toHaveLength(1);
  });

  it("recovers a direct start receipt after the exact lifecycle result was durably completed", async () => {
    const owner = await ensureTestUser("operator");
    const strategy = createStrategy({
      name: "isolated Paper receipt recovery fixture",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
    });
    const options = {
      rootDir: paperRoot,
      actor: owner.user,
      manageExecutor: false as const,
    };
    const request = {
      strategyId: strategy.id,
      idempotencyKey: "receipt-completion-loss",
      virtualBalance: 1000,
      symbol: "BTCUSDT",
      timeframe: "15m",
    };
    const renameSync = fs.renameSync.bind(fs);
    let completionWriteFailed = false;
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      const target = String(newPath);
      const source = String(oldPath);
      if (
        !completionWriteFailed &&
        target.includes(`${path.sep}direct-start-idempotency${path.sep}`) &&
        fs.existsSync(source) &&
        JSON.parse(fs.readFileSync(source, "utf8")).state === "completed"
      ) {
        completionWriteFailed = true;
        throw new Error("simulated loss while persisting direct-start completion receipt");
      }
      return renameSync(oldPath, newPath);
    });

    try {
      await expect(startPaperSessionFromStrategy(request, options)).rejects.toThrow(
        "simulated loss while persisting direct-start completion receipt",
      );
    } finally {
      renameSpy.mockRestore();
    }

    expect(completionWriteFailed).toBe(true);
    const persisted = listPaperSessions(options);
    expect(persisted).toHaveLength(1);
    const authoritativeSession = persisted[0];
    expect(authoritativeSession).toMatchObject({
      ownerUserId: owner.user.userId,
      strategyId: strategy.id,
      status: "active",
      mode: "paper",
      exchangeCalled: false,
    });
    expect(fs.readdirSync(paperRoot).some((name) => /trade|order/i.test(name))).toBe(false);
    const readReceiptDirectory = (directory: string) => fs.readdirSync(directory)
      .filter((name) => name.endsWith(".json"))
      .map((name) => JSON.parse(fs.readFileSync(path.join(directory, name), "utf8")) as Record<string, unknown>);
    const directStartDirectory = path.join(paperRoot, "direct-start-idempotency");
    const directStartFile = path.join(directStartDirectory, fs.readdirSync(directStartDirectory)[0]);
    const directStartReceipt = JSON.parse(fs.readFileSync(directStartFile, "utf8")) as Record<string, unknown>;
    const directPrepareReceipt = readReceiptDirectory(path.join(paperRoot, "direct-prepare-idempotency"))[0];
    const lifecycleReceipt = readReceiptDirectory(path.join(
      paperRoot,
      "lifecycle-idempotency",
      "approveAndStart",
    ))[0];
    expect(directStartReceipt).toMatchObject({
      ownerId: owner.user.userId,
      state: "in_flight",
      sessionId: null,
      requestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(directPrepareReceipt).toMatchObject({
      ownerId: owner.user.userId,
      state: "completed",
      sessionId: authoritativeSession.id,
      requestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(lifecycleReceipt).toMatchObject({
      action: "approveAndStart",
      ownerHash: createHash("sha256").update(owner.user.userId).digest("hex"),
      sessionId: authoritativeSession.id,
      targetStatus: "active",
      state: "completed",
      resultVersion: authoritativeSession.version,
    });

    fs.writeFileSync(directStartFile, JSON.stringify({ ...directStartReceipt, sessionId: "paper_conflicting_identity" }));
    await expect(startPaperSessionFromStrategy(request, options)).rejects.toMatchObject({
      code: "IDEMPOTENCY_OUTCOME_UNKNOWN",
    });
    fs.writeFileSync(directStartFile, JSON.stringify(directStartReceipt));

    // A same-key retry must reconcile from the exact durable preparation and
    // completed approveAndStart receipts without creating or transitioning a
    // second session.
    const recovered = await startPaperSessionFromStrategy(request, options);
    expect(recovered.id).toBe(authoritativeSession.id);
    expect(listPaperSessions(options)).toHaveLength(1);
    expect(recovered.status).toBe("active");
    expect(recovered.exchangeCalled).toBe(false);
  });

  it("fails closed when direct start has only a transitioned lifecycle receipt", async () => {
    const owner = await ensureTestUser("operator");
    const strategy = createStrategy({
      name: "isolated Paper incomplete lifecycle recovery fixture",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
    });
    const options = {
      rootDir: paperRoot,
      actor: owner.user,
      manageExecutor: false as const,
    };
    const request = {
      strategyId: strategy.id,
      idempotencyKey: "transitioned-lifecycle-must-not-replay",
      virtualBalance: 1000,
      symbol: "BTCUSDT",
      timeframe: "15m",
    };
    const renameSync = fs.renameSync.bind(fs);
    let completionWriteFailed = false;
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      const target = String(newPath);
      const source = String(oldPath);
      if (
        !completionWriteFailed &&
        target.includes(`${path.sep}lifecycle-idempotency${path.sep}approveAndStart${path.sep}`) &&
        fs.existsSync(source) &&
        JSON.parse(fs.readFileSync(source, "utf8")).state === "completed"
      ) {
        completionWriteFailed = true;
        throw new Error("simulated loss while persisting lifecycle completion receipt");
      }
      return renameSync(oldPath, newPath);
    });
    try {
      await expect(startPaperSessionFromStrategy(request, options)).rejects.toThrow(
        "simulated loss while persisting lifecycle completion receipt",
      );
    } finally {
      renameSpy.mockRestore();
    }

    expect(completionWriteFailed).toBe(true);
    const sessionsBeforeRetry = listPaperSessions(options);
    expect(sessionsBeforeRetry).toHaveLength(1);
    expect(sessionsBeforeRetry[0]).toMatchObject({
      ownerUserId: owner.user.userId,
      strategyId: strategy.id,
      status: "active",
      exchangeCalled: false,
    });
    const lifecycleReceipt = fs.readdirSync(path.join(
      paperRoot,
      "lifecycle-idempotency",
      "approveAndStart",
    )).map((name) => JSON.parse(fs.readFileSync(path.join(
      paperRoot,
      "lifecycle-idempotency",
      "approveAndStart",
      name,
    ), "utf8")) as Record<string, unknown>)[0];
    expect(lifecycleReceipt.state).toBe("transitioned");

    await expect(startPaperSessionFromStrategy(request, options)).rejects.toMatchObject({
      code: "IDEMPOTENCY_OUTCOME_UNKNOWN",
    });
    expect(listPaperSessions(options)).toEqual(sessionsBeforeRetry);
    expect(fs.readdirSync(paperRoot).some((name) => /trade|order/i.test(name))).toBe(false);
  });

  it("quarantines legacy ownerless sessions from operators and keeps them read-only for maintenance readers", async () => {
    const ownerless = createStrategy({ name: "legacy ownerless paper fixture" });
    const legacy = preparePaperSession({ strategyId: ownerless.id }, { rootDir: paperRoot });

    const operatorList = await listPaperGet(
      await authedRequest("http://localhost/api/rextora/paper/session", {}, "operator"),
    );
    const operatorBody = (await operatorList.json()) as { data?: { sessions?: Array<{ id: string }> } };
    expect(operatorBody.data?.sessions?.map((session) => session.id)).not.toContain(legacy.id);

    const operatorRecovery = await listPaperGet(
      await authedRequest(
        "http://localhost/api/rextora/paper/session?recover=1",
        {},
        "operator",
      ),
    );
    const operatorRecoveryBody = (await operatorRecovery.json()) as {
      data?: { recovery?: { notes?: string[] } };
    };
    expect(operatorRecoveryBody.data?.recovery?.notes?.join(" ")).not.toContain(legacy.id);

    const maintenanceDetail = await paperDetailGet(
      await authedRequest(`http://localhost/api/rextora/paper/session/${legacy.id}`, {}, "ceo"),
      { params: Promise.resolve({ id: legacy.id }) },
    );
    expect(maintenanceDetail.status).toBe(200);

    const maintenanceStop = await paperActionPost(
      await authedRequest(
        `http://localhost/api/rextora/paper/session/${legacy.id}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "stop" }),
        },
        "ceo",
      ),
      { params: Promise.resolve({ id: legacy.id }) },
    );
    expect(maintenanceStop.status).toBe(404);
  });

  it("filters foreign-owned Paper recovery records and notes from the operator API response", async () => {
    const foreignOwner = await ensureTestUser("ceo");
    const foreignStrategy = createStrategy({ name: "foreign recovery fixture", ownerUserId: foreignOwner.user.userId, strategyType: "safe_params" });
    const foreignSession = preparePaperSessionService({
      strategyId: foreignStrategy.id,
      ownerUserId: foreignOwner.user.userId,
      idempotencyKey: "foreign-paper-recovery-api-fixture",
      requireApproval: true,
    }, {
      rootDir: paperRoot,
      manageExecutor: false,
      actor: foreignOwner.user,
    });

    const response = await listPaperGet(await authedRequest(
      "http://localhost/api/rextora/paper/session?recover=1",
      {},
      "operator",
    ));
    const body = (await response.json()) as {
      data?: { recovery?: { recovered?: Array<{ id: string }>; safePaused?: string[]; notes?: string[] } };
    };
    const recovery = body.data?.recovery;
    expect(response.status).toBe(200);
    expect(recovery?.recovered?.map((session) => session.id)).not.toContain(foreignSession.id);
    expect(recovery?.safePaused).not.toContain(foreignSession.id);
    expect(recovery?.notes?.join(" ")).not.toContain(foreignSession.id);
    expect(getPaperSession(foreignSession.id, { rootDir: paperRoot })).toMatchObject({
      id: foreignSession.id,
      ownerUserId: foreignOwner.user.userId,
      exchangeCalled: false,
    });
  });

  it("exposes owner-scoped persisted Paper monitoring evidence without inventing legacy drawdown", async () => {
    const owner = await ensureTestUser("operator");
    const strategy = createStrategy({
      name: "isolated Paper monitoring fixture",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
    });
    const prepared = preparePaperSession({
      strategyId: strategy.id,
      ownerUserId: owner.user.userId,
      virtualBalance: 10_000,
    }, { rootDir: paperRoot });
    activatePaperSession(prepared.id, { rootDir: paperRoot });
    applySafePaperSessionCloseAccounting({
      paperSessionId: prepared.id,
      paperStrategyId: strategy.id,
      closeId: "monitoring-win",
      realizedNetUsdt: 100,
      options: { rootDir: paperRoot },
    });
    const position = (id: string, sessionId: string, unrealizedPnl: number): Position => ({
      id,
      symbol: `${id}USDT`,
      side: "Long",
      entryPrice: 100,
      currentPrice: 110,
      quantity: 1,
      leverage: 1,
      unrealizedPnl,
      margin: 100,
      stopLoss: 90,
      takeProfit: 120,
      mode: "PAPER",
      serviceState: "paper",
      paperSessionId: sessionId,
      paperStrategyId: strategy.id,
    });
    savePaperPositions([
      position("owned-open", prepared.id, 41.5),
      position("foreign-open", "paper_another_owners_session", -900),
    ]);
    applySafePaperSessionCloseAccounting({
      paperSessionId: prepared.id,
      paperStrategyId: strategy.id,
      closeId: "monitoring-loss",
      realizedNetUsdt: -50,
      options: { rootDir: paperRoot },
    });

    const paperContext = {
      sessionId: "agent_paper_monitor_owner",
      userId: owner.user.userId,
      userRole: "operator" as const,
    };
    const sessionRead = await executeTool({
      toolId: "paper.session",
      input: { sessionId: prepared.id },
      context: paperContext,
    });
    expect(sessionRead.ok).toBe(true);
    expect((sessionRead.data as { session?: { monitoring?: unknown } }).session?.monitoring)
      .toMatchObject({
        source: "persisted_paper_session",
        mode: "paper",
        exchangeCalled: false,
        realizedPnlUsdt: 50,
        unrealizedPnlAvailable: false,
        unrealizedPnlUsdt: null,
        unrealizedPnlStatus: "market_data_unavailable",
        openPositionCount: 1,
        tradeCount: 2,
        realizedDrawdown: {
          available: true,
          scope: "realized_session_closes",
          maxDrawdownPct: 0.495,
        },
      });

    const statusRead = await executeTool({
      toolId: "paper.status",
      input: {},
      context: paperContext,
    });
    expect((statusRead.data as { monitoring?: unknown }).monitoring)
      .toMatchObject({
        realizedPnlUsdt: 50,
        unrealizedPnlUsdt: null,
        unrealizedPnlStatus: "market_data_unavailable",
        openPositionCount: 1,
        tradeCount: 2,
        exchangeCalled: false,
      });

    const otherRead = await executeTool({
      toolId: "paper.session",
      input: { sessionId: prepared.id },
      context: {
        sessionId: "agent_paper_monitor_other",
        userId: "another-owner",
        userRole: "operator",
      },
    });
    expect((otherRead.data as { session?: unknown }).session).toBeNull();

    const legacy = preparePaperSession({
      strategyId: createStrategy({ name: "legacy Paper monitoring fixture" }).id,
      ownerUserId: owner.user.userId,
    }, { rootDir: paperRoot });
    const legacyPath = path.join(paperRoot, `${legacy.id}.json`);
    const legacyRecord = JSON.parse(fs.readFileSync(legacyPath, "utf8")) as Record<string, unknown>;
    legacyRecord.realizedMaxDrawdownPct = null;
    legacyRecord.realizedDrawdownTrackingStartedAt = null;
    fs.writeFileSync(legacyPath, JSON.stringify(legacyRecord), "utf8");
    const legacyRead = await executeTool({
      toolId: "paper.session",
      input: { sessionId: legacy.id },
      context: paperContext,
    });
    expect((legacyRead.data as {
      session?: { monitoring?: { realizedDrawdown?: { available?: boolean; maxDrawdownPct?: number | null } } };
    }).session?.monitoring?.realizedDrawdown).toEqual({
      available: false,
      scope: "realized_session_closes",
      maxDrawdownPct: null,
      measuredSince: null,
    });
  });
});
