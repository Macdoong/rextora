import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { ensureTestUser } from "./helpers/authSession";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { createEmptySession } from "../src/lib/rextora/agent/v2/session/sessionTypes";
import { resolveOwnedAgentSessionId, saveSessionRecord } from "../src/lib/rextora/agent/v2/session/sessionPersistence";
import { readAgentEventLog } from "../src/lib/rextora/agent/v2/events/eventStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { getPaperSession, preparePaperSession } from "../src/lib/rextora/paper/paperSessionStore";
import {
  preparePaperOperatorActivityOutbox,
  reconcilePaperOperatorActivityOutbox,
  recordPaperOperatorActivityResult,
} from "../src/lib/rextora/paper/paperOperatorActivityRecovery";
import { listPendingPaperOperatorActivity } from "../src/lib/rextora/paper/paperOperatorActivityOutbox";

const childMode = process.env.REXTORA_PAPER_LINK_CHILD === "1";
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
  test("child reconciles the recorded Paper event after the link-store write was interrupted", () => {
    const ownerUserId = process.env.REXTORA_PAPER_LINK_OWNER;
    const agentSessionId = process.env.REXTORA_PAPER_LINK_AGENT_SESSION;
    const paperSessionId = process.env.REXTORA_PAPER_LINK_SESSION;
    const paperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    if (!ownerUserId || !agentSessionId || !paperSessionId || !paperRoot) {
      throw new Error("Paper link recovery identity is incomplete");
    }

    const before = getPaperSession(paperSessionId, { rootDir: paperRoot });
    const result = reconcilePaperOperatorActivityOutbox({ ownerUserId, agentSessionId }, {
      actor: { userId: ownerUserId, role: "operator" },
      rootDir: paperRoot,
      manageExecutor: false,
    });
    expect(result).toMatchObject({ scanned: 1, recorded: 1, notLinked: 0, stillPending: 0 });
    expect(getPaperSession(paperSessionId, { rootDir: paperRoot })).toEqual(before);
    expect(getPaperSession(paperSessionId, { rootDir: paperRoot })?.exchangeCalled).toBe(false);
    expect(readAgentEventLog(agentSessionId).events.filter((event) =>
      event.entityId === paperSessionId && event.type === "paper.prepared",
    )).toHaveLength(1);
    expect(listPendingPaperOperatorActivity({ ownerUserId, agentSessionId }, { rootDir: paperRoot })).toEqual([]);
  });
} else {
  test("a fresh process reconciles a durable Paper event after the association-link write fails", async () => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-link-process-recovery-"));
    for (const key of envKeys) previousEnv[key] = process.env[key];
    setIsolatedRoots(rootDir);
    const paperRoot = path.join(rootDir, "paper-sessions");
    const owner = await ensureTestUser("operator");
    const ownerUserId = owner.user.userId;
    const agentSessionId = resolveOwnedAgentSessionId("agent_paper_link_recovery_01", ownerUserId);
    const actor = { userId: ownerUserId, role: "operator" as const };
    ensureStrategyStore();
    const strategy = createStrategy({ name: "Isolated link recovery", ownerUserId, strategyType: "safe_params" });
    saveSessionRecord(createEmptySession(agentSessionId));
    const paperSession = preparePaperSession({ strategyId: strategy.id, ownerUserId, requireApproval: true }, {
      rootDir: paperRoot,
    });
    const idempotencyKey = "paper-link-recovery-prepare";
    const outbox = preparePaperOperatorActivityOutbox({
      ownerUserId,
      agentSessionId,
      operation: "prepare",
      idempotencyKey,
      strategyId: strategy.id,
      paperSessionId: paperSession.id,
    });
    expect(outbox?.state).toBe("pending");
    if (!outbox) throw new Error("Expected isolated Paper activity outbox intent");

    const originalRename = fs.renameSync.bind(fs);
    const linkWrite = vi.spyOn(fs, "renameSync").mockImplementation((fromPath, toPath) => {
      if (String(toPath).includes(`${path.sep}agent-session-links${path.sep}`)) {
        throw new Error("simulated process interruption at Paper association-link persistence");
      }
      return originalRename(fromPath, toPath);
    });
    try {
      expect(() => recordPaperOperatorActivityResult({
        ownerUserId,
        agentSessionId,
        operation: "prepare",
        idempotencyKey,
        paperSession,
        strategyId: strategy.id,
        outboxRecord: outbox,
      })).toThrow("simulated process interruption at Paper association-link persistence");
    } finally {
      linkWrite.mockRestore();
    }

    expect(readAgentEventLog(agentSessionId).events.filter((event) =>
      event.entityId === paperSession.id && event.type === "paper.prepared",
    )).toHaveLength(1);
    expect(listPendingPaperOperatorActivity({ ownerUserId, agentSessionId }, { rootDir: paperRoot })).toMatchObject([
      { operation: "prepare", outcome: { sessionId: paperSession.id, status: "pending_approval", version: paperSession.version } },
    ]);
    expect(getPaperSession(paperSession.id, { rootDir: paperRoot })).toEqual(paperSession);

    const child = spawnSync(process.execPath, [
      path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
      "run",
      "tests/paperOperatorActivityLinkProcessRecovery.test.ts",
      "--maxWorkers=1",
      "--no-file-parallelism",
      "-t",
      "child reconciles the recorded Paper event",
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 30_000,
      env: {
        ...process.env,
        NODE_ENV: "test",
        VITEST: "true",
        REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
        REXTORA_PAPER_LINK_CHILD: "1",
        REXTORA_PAPER_LINK_OWNER: ownerUserId,
        REXTORA_PAPER_LINK_AGENT_SESSION: agentSessionId,
        REXTORA_PAPER_LINK_SESSION: paperSession.id,
        REXTORA_DATA_DIR: rootDir,
        REXTORA_PAPER_SESSIONS_DIR: paperRoot,
      },
    });
    expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0);
  }, 20_000);
}

afterEach(() => {
  if (rootDir) fs.rmSync(rootDir, { recursive: true, force: true });
  for (const key of envKeys) {
    const previous = previousEnv[key];
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
  invalidateJsonStoreCache();
});
