import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { createEmptySession } from "../src/lib/rextora/agent/v2/session/sessionTypes";
import { resolveOwnedAgentSessionId, saveSessionRecord } from "../src/lib/rextora/agent/v2/session/sessionPersistence";
import { approveAndStartPaperSession, resumePaperSessionService } from "../src/lib/rextora/paper/paperSessionService";
import { getPaperSession, preparePaperSession, type PaperSession } from "../src/lib/rextora/paper/paperSessionStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import {
  preparePaperOperatorActivityOutbox,
  reconcilePaperOperatorActivityOutbox,
  recordPaperOperatorActivityResult,
} from "../src/lib/rextora/paper/paperOperatorActivityRecovery";
import { listPendingPaperOperatorActivity } from "../src/lib/rextora/paper/paperOperatorActivityOutbox";
import { readAgentEventLog } from "../src/lib/rextora/agent/v2/events/eventStore";
import { authedRequest, ensureTestUser } from "./helpers/authSession";
import { POST as createPaperSessionPost } from "../app/api/rextora/paper/session/route";

const childMode = process.env.REXTORA_PAPER_OUTBOX_PROCESS_CHILD === "1";
const envKeys = [
  "REXTORA_DATA_DIR",
  "REXTORA_STRATEGIES_DIR",
  "REXTORA_PAPER_SESSIONS_DIR",
  "REXTORA_AGENT_SESSIONS_DIR",
  "REXTORA_AGENT_EVENTS_DIR",
] as const;
const previousEnv: Partial<Record<(typeof envKeys)[number], string>> = {};
let rootDir = "";

function setIsolatedRoots(root: string) {
  rootDir = root;
  process.env.REXTORA_DATA_DIR = root;
  process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
  process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(root, "paper-sessions");
  process.env.REXTORA_AGENT_SESSIONS_DIR = path.join(root, "agent-sessions");
  process.env.REXTORA_AGENT_EVENTS_DIR = path.join(root, "agent-events");
  invalidateJsonStoreCache();
}

if (childMode) {
  test("child persists the pause transition and exits before writing its activity outcome", async () => {
    const ownerUserId = process.env.REXTORA_PAPER_OUTBOX_OWNER;
    const strategyId = process.env.REXTORA_PAPER_OUTBOX_STRATEGY;
    const sessionId = process.env.REXTORA_PAPER_OUTBOX_SESSION;
    const idempotencyKey = process.env.REXTORA_PAPER_OUTBOX_KEY;
    if (!ownerUserId || !strategyId || !sessionId || !idempotencyKey) {
      throw new Error("Paper outbox child identity is incomplete.");
    }
    const { pausePaperSessionService } = await import("../src/lib/rextora/paper/paperSessionService");
    const paused = await pausePaperSessionService({ sessionId, strategyId, idempotencyKey }, {
      actor: { userId: ownerUserId, role: "operator" },
      rootDir: process.env.REXTORA_PAPER_SESSIONS_DIR,
      manageExecutor: false,
    });
    if (paused.status !== "paused" || paused.exchangeCalled !== false) {
      throw new Error("Child did not persist the expected simulation-only pause state.");
    }
  });

  test("child reconciles a durable activity event after the outbox terminal write was interrupted", () => {
    if (process.env.REXTORA_PAPER_OUTBOX_RECOVERY !== "terminal") return;
    const ownerUserId = process.env.REXTORA_PAPER_OUTBOX_OWNER;
    const agentSessionId = process.env.REXTORA_PAPER_OUTBOX_AGENT_SESSION;
    const sessionId = process.env.REXTORA_PAPER_OUTBOX_SESSION;
    if (!ownerUserId || !agentSessionId || !sessionId) {
      throw new Error("Paper terminal-outbox recovery identity is incomplete.");
    }
    const before = getPaperSession(sessionId);
    const recovered = reconcilePaperOperatorActivityOutbox({ ownerUserId, agentSessionId }, {
      actor: { userId: ownerUserId, role: "operator" },
      rootDir: process.env.REXTORA_PAPER_SESSIONS_DIR,
      manageExecutor: false,
    });
    expect(recovered).toMatchObject({ scanned: 1, recorded: 1, notLinked: 0, stillPending: 0 });
    expect(getPaperSession(sessionId)).toEqual(before);
    expect(getPaperSession(sessionId)?.exchangeCalled).toBe(false);
    expect(readAgentEventLog(agentSessionId).events.filter((event) => event.entityId === sessionId && event.type.startsWith("paper."))).toHaveLength(1);
    expect(listPendingPaperOperatorActivity({ ownerUserId, agentSessionId }, {
      rootDir: process.env.REXTORA_PAPER_SESSIONS_DIR,
    })).toEqual([]);
  });

  test("child exits after a Paper prepare intent is durable but before canonical preparation", () => {
    if (process.env.REXTORA_PAPER_OUTBOX_RECOVERY !== "prepare-intent") return;
    const ownerUserId = process.env.REXTORA_PAPER_OUTBOX_OWNER;
    const strategyId = process.env.REXTORA_PAPER_OUTBOX_STRATEGY;
    const agentSessionId = process.env.REXTORA_PAPER_OUTBOX_AGENT_SESSION;
    const idempotencyKey = process.env.REXTORA_PAPER_OUTBOX_KEY;
    if (!ownerUserId || !strategyId || !agentSessionId || !idempotencyKey) {
      throw new Error("Paper prepare-intent child identity is incomplete.");
    }
    setIsolatedRoots(process.env.REXTORA_DATA_DIR!);
    saveSessionRecord(createEmptySession(agentSessionId));
    const record = preparePaperOperatorActivityOutbox({
      ownerUserId,
      agentSessionId,
      operation: "prepare",
      idempotencyKey,
      strategyId,
    }, { rootDir: process.env.REXTORA_PAPER_SESSIONS_DIR });
    if (record?.state !== "pending") throw new Error("Paper prepare intent was not persisted.");
    process.reallyExit(86);
  });
} else {
  afterEach(() => {
    if (rootDir) fs.rmSync(rootDir, { recursive: true, force: true });
    for (const key of envKeys) {
      const previous = previousEnv[key];
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
    invalidateJsonStoreCache();
  });

  test("reconciles a child-process pause receipt after a later resume", async () => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-outbox-process-recovery-"));
    for (const key of envKeys) previousEnv[key] = process.env[key];
    setIsolatedRoots(rootDir);
    const paperRoot = path.join(rootDir, "paper-sessions");
    const strategyRoot = path.join(rootDir, "strategies");
    const owner = await ensureTestUser("operator");
    const ownerUserId = owner.user.userId;
    const actor = { userId: ownerUserId, role: "operator" as const };
    ensureStrategyStore();
    const strategy = createStrategy({
      name: "Paper outbox process recovery",
      ownerUserId,
      strategyType: "safe_params",
    });
    const agentClientId = "agent_paper_outbox_child_01";
    const agentSessionId = resolveOwnedAgentSessionId(agentClientId, ownerUserId);
    saveSessionRecord(createEmptySession(agentSessionId));
    const { preparePaperSession } = await import("../src/lib/rextora/paper/paperSessionStore");
    const prepared = preparePaperSession({ strategyId: strategy.id, ownerUserId, requireApproval: true }, {
      rootDir: paperRoot,
    });
    const started = await approveAndStartPaperSession({
      sessionId: prepared.id,
      strategyId: strategy.id,
      idempotencyKey: "process-outbox-start",
    }, { actor, rootDir: paperRoot, manageExecutor: false });
    expect(started).toMatchObject({ status: "active", exchangeCalled: false });
    expect(recordPaperOperatorActivityResult({
      ownerUserId,
      agentSessionId,
      operation: "approve",
      idempotencyKey: "process-outbox-start",
      paperSession: started,
      strategyId: strategy.id,
    })).toBe("recorded");

    const pauseKey = "process-outbox-pause";
    const pending = preparePaperOperatorActivityOutbox({
      ownerUserId,
      agentSessionId,
      operation: "pause",
      idempotencyKey: pauseKey,
      strategyId: strategy.id,
      paperSessionId: prepared.id,
    });
    expect(pending?.state).toBe("pending");

    const child = spawnSync(process.execPath, [
      path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
      "run",
      "tests/paperOperatorActivityProcessRecovery.test.ts",
      "--maxWorkers=1",
      "--no-file-parallelism",
      "-t",
      "child persists the pause transition",
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 30_000,
      env: {
        ...process.env,
        NODE_ENV: "test",
        VITEST: "true",
        REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
        REXTORA_PAPER_OUTBOX_PROCESS_CHILD: "1",
        REXTORA_PAPER_OUTBOX_OWNER: ownerUserId,
        REXTORA_PAPER_OUTBOX_STRATEGY: strategy.id,
        REXTORA_PAPER_OUTBOX_SESSION: prepared.id,
        REXTORA_PAPER_OUTBOX_KEY: pauseKey,
        REXTORA_DATA_DIR: rootDir,
        REXTORA_STRATEGIES_DIR: strategyRoot,
        REXTORA_PAPER_SESSIONS_DIR: paperRoot,
        REXTORA_AGENT_SESSIONS_DIR: process.env.REXTORA_AGENT_SESSIONS_DIR,
        REXTORA_AGENT_EVENTS_DIR: process.env.REXTORA_AGENT_EVENTS_DIR,
      },
    });
    expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0);

    invalidateJsonStoreCache();
    const { getPaperSession } = await import("../src/lib/rextora/paper/paperSessionStore");
    const paused = getPaperSession(prepared.id, { rootDir: paperRoot });
    expect(paused).toMatchObject({ status: "paused", ownerUserId, strategyId: strategy.id, exchangeCalled: false });
    const resumed = await resumePaperSessionService({
      sessionId: prepared.id,
      strategyId: strategy.id,
      idempotencyKey: "process-outbox-resume",
    }, { actor, rootDir: paperRoot, manageExecutor: false });
    expect(resumed.status).toBe("active");

    const recovered = reconcilePaperOperatorActivityOutbox({ ownerUserId, agentSessionId }, {
      actor,
      rootDir: paperRoot,
    });
    expect(recovered).toMatchObject({ scanned: 1, recorded: 1, notLinked: 0, stillPending: 0 });
    expect(getPaperSession(prepared.id, { rootDir: paperRoot })).toMatchObject({
      status: "active",
      version: resumed.version,
      exchangeCalled: false,
    });
    expect(listPendingPaperOperatorActivity({ ownerUserId, agentSessionId }, { rootDir: paperRoot })).toEqual([]);
    expect(readAgentEventLog(agentSessionId).events.filter((event) => event.type === "paper.paused")).toHaveLength(1);
    expect(reconcilePaperOperatorActivityOutbox({ ownerUserId, agentSessionId }, { actor, rootDir: paperRoot }))
      .toMatchObject({ scanned: 0, recorded: 0, notLinked: 0, stillPending: 0 });
    expect(readAgentEventLog(agentSessionId).events.filter((event) => event.type === "paper.paused")).toHaveLength(1);
  }, 40_000);

  test("same-key retry after process loss before canonical prepare recovers one exact Paper session", async () => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-prepare-intent-recovery-"));
    for (const key of envKeys) previousEnv[key] = process.env[key];
    setIsolatedRoots(rootDir);
    const paperRoot = path.join(rootDir, "paper-sessions");
    const owner = await ensureTestUser("operator");
    const ownerUserId = owner.user.userId;
    const actor = { userId: ownerUserId, role: "operator" as const };
    ensureStrategyStore();
    const strategy = createStrategy({
      name: "Paper prepare intent process recovery",
      ownerUserId,
      strategyType: "safe_params",
    });
    const agentClientId = "agent_paper_prepare_intent_01";
    const agentSessionId = resolveOwnedAgentSessionId(agentClientId, ownerUserId);
    saveSessionRecord(createEmptySession(agentSessionId));
    const idempotencyKey = "paper-prepare-intent-recovery-exact-key";

    const child = spawnSync(process.execPath, [
      path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
      "run",
      "tests/paperOperatorActivityProcessRecovery.test.ts",
      "--maxWorkers=1",
      "--no-file-parallelism",
      "-t",
      "child exits after a Paper prepare intent is durable",
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...process.env,
        NODE_ENV: "test",
        VITEST: "true",
        REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
        REXTORA_PAPER_OUTBOX_PROCESS_CHILD: "1",
        REXTORA_PAPER_OUTBOX_RECOVERY: "prepare-intent",
        REXTORA_PAPER_OUTBOX_OWNER: ownerUserId,
        REXTORA_PAPER_OUTBOX_STRATEGY: strategy.id,
        REXTORA_PAPER_OUTBOX_AGENT_SESSION: agentSessionId,
        REXTORA_PAPER_OUTBOX_KEY: idempotencyKey,
        REXTORA_PAPER_SESSIONS_DIR: paperRoot,
        REXTORA_STRATEGIES_DIR: path.join(rootDir, "strategies"),
        REXTORA_AGENT_SESSIONS_DIR: path.join(rootDir, "agent-sessions"),
        REXTORA_AGENT_EVENTS_DIR: path.join(rootDir, "agent-events"),
      },
    });
    expect(child.status, child.stdout + "\n" + child.stderr).not.toBe(0);

    const pendingBeforeRetry = listPendingPaperOperatorActivity({ ownerUserId, agentSessionId }, {
      rootDir: paperRoot,
    });
    expect(pendingBeforeRetry).toHaveLength(1);
    expect(pendingBeforeRetry[0]).toMatchObject({
      ownerHash: expect.any(String),
      agentSessionId,
      operation: "prepare",
      idempotencyKey,
      strategyId: strategy.id,
      paperSessionId: null,
      state: "pending",
      outcome: null,
    });
    expect(reconcilePaperOperatorActivityOutbox({ ownerUserId, agentSessionId }, {
      actor,
      rootDir: paperRoot,
      manageExecutor: false,
    })).toMatchObject({ scanned: 1, recorded: 0, notLinked: 0, stillPending: 1 });

    const requestBody = {
      strategyId: strategy.id,
      agentSessionId,
      idempotencyKey,
      requireApproval: true,
    };
    const firstResponse = await createPaperSessionPost(await authedRequest(
      "http://localhost/api/rextora/paper/session",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(requestBody) },
      "operator",
    ));
    expect(firstResponse.status).toBe(201);
    const firstBody = await firstResponse.json() as { data: { session: PaperSession } };
    const prepared = firstBody.data.session;
    expect(prepared).toMatchObject({
      ownerUserId,
      strategyId: strategy.id,
      status: "pending_approval",
      exchangeCalled: false,
    });
    const replayResponse = await createPaperSessionPost(await authedRequest(
      "http://localhost/api/rextora/paper/session",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(requestBody) },
      "operator",
    ));
    expect(replayResponse.status).toBe(201);
    const replayBody = await replayResponse.json() as { data: { session: PaperSession } };
    const replay = replayBody.data.session;
    expect(replay.id).toBe(prepared.id);
    expect(listPendingPaperOperatorActivity({ ownerUserId, agentSessionId }, {
      rootDir: paperRoot,
    })).toEqual([]);
    expect(readAgentEventLog(agentSessionId).events.filter((event) => event.entityId === prepared.id)).toHaveLength(1);
    expect(getPaperSession(prepared.id, { rootDir: paperRoot })).toMatchObject({
      id: prepared.id,
      ownerUserId,
      strategyId: strategy.id,
      status: "pending_approval",
      exchangeCalled: false,
    });
    expect(fs.readdirSync(paperRoot).filter((file) => /^paper_[a-zA-Z0-9_-]+\.json$/.test(file))).toHaveLength(1);
  }, 60_000);

  test("completes an already-recorded Paper activity after terminal outbox write loss and process restart", async () => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-outbox-terminal-recovery-"));
    for (const key of envKeys) previousEnv[key] = process.env[key];
    setIsolatedRoots(rootDir);
    const paperRoot = path.join(rootDir, "paper-sessions");
    const owner = await ensureTestUser("operator");
    const ownerUserId = owner.user.userId;
    const agentClientId = "agent_paper_terminal_outbox_01";
    const agentSessionId = resolveOwnedAgentSessionId(agentClientId, ownerUserId);
    const actor = { userId: ownerUserId, role: "operator" as const };
    ensureStrategyStore();
    const strategy = createStrategy({
      name: "Paper terminal outbox recovery",
      ownerUserId,
      strategyType: "safe_params",
    });
    saveSessionRecord(createEmptySession(agentSessionId));
    const prepared = preparePaperSession({ strategyId: strategy.id, ownerUserId, requireApproval: true }, {
      rootDir: paperRoot,
    });
    const idempotencyKey = "terminal-outbox-write-loss-prepare";
    const record = preparePaperOperatorActivityOutbox({
      ownerUserId,
      agentSessionId,
      operation: "prepare",
      idempotencyKey,
      strategyId: strategy.id,
      paperSessionId: prepared.id,
    });
    expect(record?.state).toBe("pending");
    if (!record) throw new Error("isolated Paper activity intent is missing");

    const originalRename = fs.renameSync.bind(fs);
    let outboxRenames = 0;
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((fromPath, toPath) => {
      if (String(toPath).includes(`${path.sep}operator-activity-outbox${path.sep}`)) {
        outboxRenames += 1;
        if (outboxRenames === 2) throw new Error("simulated interruption after durable Agent event");
      }
      return originalRename(fromPath, toPath);
    });
    let eventResult: ReturnType<typeof recordPaperOperatorActivityResult>;
    try {
      eventResult = recordPaperOperatorActivityResult({
        ownerUserId,
        agentSessionId,
        operation: "prepare",
        idempotencyKey,
        paperSession: prepared,
        strategyId: strategy.id,
        outboxRecord: record,
      });
    } finally {
      renameSpy.mockRestore();
    }

    expect(outboxRenames).toBe(2);
    expect(eventResult!).toBe("recorded");
    expect(readAgentEventLog(agentSessionId).events.filter((event) => event.entityId === prepared.id && event.type.startsWith("paper."))).toHaveLength(1);
    const pending = listPendingPaperOperatorActivity({ ownerUserId, agentSessionId }, { rootDir: paperRoot });
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ operation: "prepare", outcome: { sessionId: prepared.id, status: prepared.status, version: prepared.version } });
    expect(getPaperSession(prepared.id, { rootDir: paperRoot })).toEqual(prepared);

    const child = spawnSync(process.execPath, [
      path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
      "run",
      "tests/paperOperatorActivityProcessRecovery.test.ts",
      "--maxWorkers=1",
      "--no-file-parallelism",
      "-t",
      "child reconciles a durable activity event",
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 30_000,
      env: {
        ...process.env,
        NODE_ENV: "test",
        VITEST: "true",
        REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
        REXTORA_PAPER_OUTBOX_PROCESS_CHILD: "1",
        REXTORA_PAPER_OUTBOX_RECOVERY: "terminal",
        REXTORA_PAPER_OUTBOX_OWNER: ownerUserId,
        REXTORA_PAPER_OUTBOX_AGENT_SESSION: agentSessionId,
        REXTORA_PAPER_OUTBOX_SESSION: prepared.id,
        REXTORA_DATA_DIR: rootDir,
        REXTORA_STRATEGIES_DIR: process.env.REXTORA_STRATEGIES_DIR,
        REXTORA_PAPER_SESSIONS_DIR: paperRoot,
        REXTORA_AGENT_SESSIONS_DIR: process.env.REXTORA_AGENT_SESSIONS_DIR,
        REXTORA_AGENT_EVENTS_DIR: process.env.REXTORA_AGENT_EVENTS_DIR,
      },
    });
    expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0);

    invalidateJsonStoreCache();
    expect(listPendingPaperOperatorActivity({ ownerUserId, agentSessionId }, { rootDir: paperRoot })).toEqual([]);
    expect(getPaperSession(prepared.id, { rootDir: paperRoot })).toMatchObject({
      id: prepared.id,
      ownerUserId,
      strategyId: strategy.id,
      status: prepared.status,
      version: prepared.version,
      exchangeCalled: false,
    });
    expect(readAgentEventLog(agentSessionId).events.filter((event) => event.entityId === prepared.id && event.type.startsWith("paper."))).toHaveLength(1);
  }, 40_000);
}
