import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  completePaperOperatorActivityOutbox,
  listPendingPaperOperatorActivity,
  persistPendingPaperOperatorActivity,
} from "../src/lib/rextora/paper/paperOperatorActivityOutbox";

let rootDir: string;

function setup() {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-activity-outbox-"));
  return { rootDir };
}

afterEach(() => {
  if (rootDir && fs.existsSync(rootDir)) fs.rmSync(rootDir, { recursive: true, force: true });
});

describe("Paper operator activity outbox", () => {
  it("persists a pending operation across a fresh read and scopes its path by owner and Agent session", () => {
    const options = setup();
    const input = {
      ownerUserId: "owner-paper-outbox",
      agentSessionId: "agent_outboxsession_12345678",
      operation: "pause" as const,
      idempotencyKey: "paper-ui-outbox-key",
      strategyId: "strategy_outbox_fixture",
      paperSessionId: "paper_outbox-session-1",
    };

    const saved = persistPendingPaperOperatorActivity(input, options);
    const afterReload = listPendingPaperOperatorActivity({
      ownerUserId: input.ownerUserId,
      agentSessionId: input.agentSessionId,
    }, options);

    expect(saved.state).toBe("pending");
    expect(afterReload).toHaveLength(1);
    expect(afterReload[0]).toMatchObject({
      operation: "pause",
      idempotencyKey: input.idempotencyKey,
      paperSessionId: input.paperSessionId,
      agentSessionId: saved.agentSessionId,
    });
    const ownerDirectory = path.join(options.rootDir, "operator-activity-outbox", saved.ownerHash);
    const sessionDirectory = path.join(ownerDirectory, fs.readdirSync(ownerDirectory)[0]);
    expect(ownerDirectory).not.toContain(input.ownerUserId);
    expect(sessionDirectory).not.toContain(input.agentSessionId);
  });

  it("deduplicates the same owner-scoped operation and rejects a conflicting replay", () => {
    const options = setup();
    const input = {
      ownerUserId: "owner-paper-outbox",
      agentSessionId: "agent_outboxsession_12345678",
      operation: "stop" as const,
      idempotencyKey: "paper-ui-stop-key",
      strategyId: "strategy_outbox_fixture",
      paperSessionId: "paper_outbox-session-2",
    };

    const first = persistPendingPaperOperatorActivity(input, options);
    const replay = persistPendingPaperOperatorActivity(input, options);
    expect(replay.operationId).toBe(first.operationId);
    expect(() => persistPendingPaperOperatorActivity({
      ...input,
      paperSessionId: "paper_other-session",
    }, options)).toThrow("PAPER_ACTIVITY_OUTBOX_IDEMPOTENCY_CONFLICT");
  });

  it("does not expose pending operations to another owner or Agent session", () => {
    const options = setup();
    persistPendingPaperOperatorActivity({
      ownerUserId: "owner-paper-outbox",
      agentSessionId: "agent_outboxsession_12345678",
      operation: "resume",
      idempotencyKey: "paper-ui-resume-key",
      strategyId: "strategy_outbox_fixture",
      paperSessionId: "paper_outbox-session-3",
    }, options);

    expect(listPendingPaperOperatorActivity({
      ownerUserId: "another-owner",
      agentSessionId: "agent_outboxsession_12345678",
    }, options)).toEqual([]);
    expect(listPendingPaperOperatorActivity({
      ownerUserId: "owner-paper-outbox",
      agentSessionId: "agent_another_session_12345678",
    }, options)).toEqual([]);
  });

  it("stores the authoritative Paper result and removes resolved work from the pending view", () => {
    const options = setup();
    const pending = persistPendingPaperOperatorActivity({
      ownerUserId: "owner-paper-outbox",
      agentSessionId: "agent_outboxsession_12345678",
      operation: "pause",
      idempotencyKey: "paper-ui-pause-key",
      strategyId: "strategy_outbox_fixture",
      paperSessionId: "paper_outbox-session-4",
    }, options);

    const completed = completePaperOperatorActivityOutbox({
      record: pending,
      state: "recorded",
      outcome: {
        sessionId: "paper_outbox-session-4",
        status: "paused",
        version: 9,
      },
    }, options);

    expect(completed).toMatchObject({
      state: "recorded",
      outcome: { sessionId: "paper_outbox-session-4", status: "paused", version: 9 },
    });
    expect(listPendingPaperOperatorActivity({
      ownerUserId: "owner-paper-outbox",
      agentSessionId: "agent_outboxsession_12345678",
    }, options)).toEqual([]);
  });

  it("rejects malformed inputs and corrupted durable records", () => {
    const options = setup();
    expect(() => persistPendingPaperOperatorActivity({
      ownerUserId: "owner-paper-outbox",
      agentSessionId: "invalid-session",
      operation: "pause",
      idempotencyKey: "key",
      strategyId: "strategy_outbox_fixture",
      strategyId: "strategy_outbox_fixture",
    }, options)).toThrow("INVALID_SESSION_ID");

    const saved = persistPendingPaperOperatorActivity({
      ownerUserId: "owner-paper-outbox",
      agentSessionId: "agent_outboxsession_12345678",
      operation: "stop",
      idempotencyKey: "paper-ui-corrupt-key",
      strategyId: "strategy_outbox_fixture",
      paperSessionId: "paper_outbox-session-5",
    }, options);
    const directory = path.join(
      options.rootDir,
      "operator-activity-outbox",
      saved.ownerHash,
      // Agent IDs are hashed in the path; obtain the directory from the known deterministic file tree.
      fs.readdirSync(path.join(options.rootDir, "operator-activity-outbox", saved.ownerHash))[0],
    );
    const file = path.join(directory, `${saved.operationId}.json`);
    fs.writeFileSync(file, "{broken", "utf8");
    expect(() => listPendingPaperOperatorActivity({
      ownerUserId: "owner-paper-outbox",
      agentSessionId: "agent_outboxsession_12345678",
    }, options)).toThrow("PAPER_ACTIVITY_OUTBOX_CORRUPT");
  });
});
