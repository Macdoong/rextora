import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readAgentEvents, appendAgentEvent } from "../src/lib/rextora/agent/v2/events/eventStore";
import { createAgentEvent } from "../src/lib/rextora/agent/v2/lifecycle/lifecycleService";
import { createSessionOnDisk, resolveOwnedAgentSessionId } from "../src/lib/rextora/agent/v2/session/sessionPersistence";
import { readPaperAgentSessionLink } from "../src/lib/rextora/paper/paperAgentSessionLink";
import {
  reconcilePaperOperatorActivityOutbox,
  recordPaperOperatorActivityResult,
  recordPersistedPaperRiskHalt,
} from "../src/lib/rextora/paper/paperOperatorActivityRecovery";

let root = "";
const ownerUserId = "paper-link-owner";
const otherOwnerUserId = "paper-link-other-owner";
const publicAgentSessionId = "agent_paperlinkprimary_12345678";
const otherPublicAgentSessionId = "agent_paperlinksecond_12345678";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-link-"));
  process.env.REXTORA_AGENT_EVENTS_DIR = path.join(root, "events");
  process.env.REXTORA_AGENT_TASKS_DIR = path.join(root, "tasks");
  process.env.REXTORA_AGENT_MEMORY_DIR = path.join(root, "memory");
  process.env.REXTORA_DATA_DIR = path.join(root, "data");
  process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(root, "paper");
  createSessionOnDisk(resolveOwnedAgentSessionId(publicAgentSessionId, ownerUserId));
  createSessionOnDisk(resolveOwnedAgentSessionId(otherPublicAgentSessionId, ownerUserId));
  createSessionOnDisk(resolveOwnedAgentSessionId(publicAgentSessionId, otherOwnerUserId));
});

afterEach(() => {
  delete process.env.REXTORA_AGENT_EVENTS_DIR;
  delete process.env.REXTORA_AGENT_TASKS_DIR;
  delete process.env.REXTORA_AGENT_MEMORY_DIR;
  delete process.env.REXTORA_DATA_DIR;
  delete process.env.REXTORA_PAPER_SESSIONS_DIR;
  fs.rmSync(root, { recursive: true, force: true });
});

describe("Paper to Agent session association", () => {
  it("keeps the first owner conversation and attributes later operations without a browser session", () => {
    const paperSession = {
      id: "paper_linked_fixture",
      status: "ready" as const,
      version: 1,
      strategyId: "strategy_linked",
    };
    expect(recordPaperOperatorActivityResult({
      ownerUserId,
      agentSessionId: publicAgentSessionId,
      paperSession,
      strategyId: paperSession.strategyId,
      operation: "prepare",
      idempotencyKey: "prepare-linked-fixture",
    })).toBe("recorded");

    const paused = { ...paperSession, status: "paused" as const, version: 2 };
    expect(recordPaperOperatorActivityResult({
      ownerUserId,
      paperSession: paused,
      strategyId: paused.strategyId,
      operation: "pause",
      idempotencyKey: "pause-linked-fixture",
    })).toBe("recorded");
    expect(recordPaperOperatorActivityResult({
      ownerUserId,
      paperSession: paused,
      strategyId: paused.strategyId,
      operation: "pause",
      idempotencyKey: "pause-linked-fixture",
    })).toBe("already_recorded");

    expect(recordPaperOperatorActivityResult({
      ownerUserId,
      agentSessionId: otherPublicAgentSessionId,
      paperSession: { ...paperSession, status: "active", version: 3 },
      strategyId: paperSession.strategyId,
      operation: "resume",
      idempotencyKey: "resume-does-not-replace-link",
    })).toBe("recorded");
    expect(readPaperAgentSessionLink({
      ownerUserId,
      paperSessionId: paperSession.id,
      strategyId: paperSession.strategyId,
    })?.agentSessionId).toBe(resolveOwnedAgentSessionId(publicAgentSessionId, ownerUserId));

    const ownerSessionId = resolveOwnedAgentSessionId(publicAgentSessionId, ownerUserId);
    expect(readAgentEvents(ownerSessionId).map((event) => event.type)).toEqual([
      "paper.prepared",
      "paper.paused",
      "paper.activated",
    ]);
    expect(readAgentEvents(resolveOwnedAgentSessionId(otherPublicAgentSessionId, ownerUserId))).toEqual([]);
  });

  it("does not attribute a Paper session to another owner or a corrupt link", () => {
    const paperSession = {
      id: "paper_isolated_link",
      status: "active" as const,
      version: 4,
      strategyId: "strategy_isolated",
    };
    expect(recordPaperOperatorActivityResult({
      ownerUserId,
      agentSessionId: publicAgentSessionId,
      paperSession,
      strategyId: paperSession.strategyId,
      operation: "start",
      idempotencyKey: "start-isolated-link",
    })).toBe("recorded");
    expect(recordPaperOperatorActivityResult({
      ownerUserId: otherOwnerUserId,
      paperSession,
      strategyId: paperSession.strategyId,
      operation: "pause",
      idempotencyKey: "pause-other-owner",
    })).toBe("not_linked");
    expect(readAgentEvents(resolveOwnedAgentSessionId(publicAgentSessionId, otherOwnerUserId))).toEqual([]);

    const linkFile = path.join(
      process.env.REXTORA_PAPER_SESSIONS_DIR!,
      "agent-session-links",
    );
    const files = fs.readdirSync(linkFile, { recursive: true }).map(String).filter((name) => name.endsWith(".json"));
    expect(files).toHaveLength(1);
    fs.writeFileSync(path.join(linkFile, files[0]!), "{", "utf8");
    expect(readPaperAgentSessionLink({
      ownerUserId,
      paperSessionId: paperSession.id,
    })).toBeNull();
    expect(recordPaperOperatorActivityResult({
      ownerUserId,
      paperSession: { ...paperSession, status: "paused", version: 5 },
      strategyId: paperSession.strategyId,
      operation: "pause",
      idempotencyKey: "pause-after-corrupt-link",
    })).toBe("not_linked");
  });

  it("records one recoverable risk-halt event for the persisted conversation", () => {
    const session = {
      id: "paper_risk_link",
      ownerUserId,
      strategyId: "strategy_risk_link",
      status: "active" as const,
      version: 2,
    };
    expect(recordPaperOperatorActivityResult({
      ownerUserId,
      agentSessionId: publicAgentSessionId,
      paperSession: session,
      strategyId: session.strategyId,
      operation: "start",
      idempotencyKey: "start-risk-link",
    })).toBe("recorded");
    const halted = { ...session, status: "risk_halted" as const, version: 3 };
    expect(recordPersistedPaperRiskHalt(halted)).toBe("recorded");
    expect(recordPersistedPaperRiskHalt({ ...halted, version: 9 })).toBe("already_recorded");
    expect(readAgentEvents(resolveOwnedAgentSessionId(publicAgentSessionId, ownerUserId)).map((event) => event.type)).toEqual([
      "paper.activated",
      "paper.risk_halted",
    ]);
    expect(recordPersistedPaperRiskHalt({
      ...halted,
      id: "paper_unlinked_risk",
      ownerUserId: otherOwnerUserId,
    })).toBe("not_linked");
    expect(readAgentEvents(resolveOwnedAgentSessionId(publicAgentSessionId, otherOwnerUserId))).toEqual([]);
  });

  it("keeps start, pause, resume, and stop on the first conversation without a later browser session", () => {
    const paperSession = {
      id: "paper_lifecycle_order",
      strategyId: "strategy_lifecycle_order",
    };
    const steps = [
      { status: "ready" as const, version: 1, operation: "prepare" as const, key: "order-prepare" },
      { status: "active" as const, version: 2, operation: "start" as const, key: "order-start" },
      { status: "paused" as const, version: 3, operation: "pause" as const, key: "order-pause" },
      { status: "active" as const, version: 4, operation: "resume" as const, key: "order-resume" },
      { status: "stopped" as const, version: 5, operation: "stop" as const, key: "order-stop" },
    ];
    expect(recordPaperOperatorActivityResult({
      ownerUserId,
      agentSessionId: publicAgentSessionId,
      paperSession: { id: paperSession.id, status: steps[0]!.status, version: steps[0]!.version, strategyId: paperSession.strategyId },
      strategyId: paperSession.strategyId,
      operation: steps[0]!.operation,
      idempotencyKey: steps[0]!.key,
    })).toBe("recorded");
    for (const step of steps.slice(1)) {
      expect(recordPaperOperatorActivityResult({
        ownerUserId,
        paperSession: { id: paperSession.id, status: step.status, version: step.version, strategyId: paperSession.strategyId },
        strategyId: paperSession.strategyId,
        operation: step.operation,
        idempotencyKey: step.key,
      })).toBe("recorded");
    }
    expect(recordPaperOperatorActivityResult({
      ownerUserId,
      paperSession: { id: paperSession.id, status: "stopped", version: 5, strategyId: paperSession.strategyId },
      strategyId: paperSession.strategyId,
      operation: "stop",
      idempotencyKey: "order-stop",
    })).toBe("already_recorded");
    expect(readAgentEvents(resolveOwnedAgentSessionId(publicAgentSessionId, ownerUserId)).map((event) => event.type)).toEqual([
      "paper.prepared",
      "paper.activated",
      "paper.paused",
      "paper.activated",
      "paper.stopped",
    ]);
  });

  it("restores a missing link from the one conversation that already names the Paper session", () => {
    const paperSession = {
      id: "paper_proven_link",
      status: "active" as const,
      version: 2,
      strategyId: "strategy_proven_link",
    };
    expect(recordPaperOperatorActivityResult({
      ownerUserId,
      agentSessionId: publicAgentSessionId,
      paperSession,
      strategyId: paperSession.strategyId,
      operation: "start",
      idempotencyKey: "start-proven-link",
    })).toBe("recorded");
    const linkRoot = path.join(process.env.REXTORA_PAPER_SESSIONS_DIR!, "agent-session-links");
    fs.rmSync(linkRoot, { recursive: true, force: true });
    expect(readPaperAgentSessionLink({
      ownerUserId,
      paperSessionId: paperSession.id,
    })).toBeNull();
    expect(recordPaperOperatorActivityResult({
      ownerUserId,
      agentSessionId: otherPublicAgentSessionId,
      paperSession: { ...paperSession, status: "paused", version: 3 },
      strategyId: paperSession.strategyId,
      operation: "pause",
      idempotencyKey: "pause-proven-link",
    })).toBe("recorded");
    expect(readPaperAgentSessionLink({
      ownerUserId,
      paperSessionId: paperSession.id,
    })?.agentSessionId).toBe(resolveOwnedAgentSessionId(publicAgentSessionId, ownerUserId));
    expect(readAgentEvents(resolveOwnedAgentSessionId(otherPublicAgentSessionId, ownerUserId))).toEqual([]);
  });

  it("does not choose a conversation when two logs already name the same Paper session", () => {
    const paperSession = {
      id: "paper_ambiguous_link",
      status: "active" as const,
      version: 2,
      strategyId: "strategy_ambiguous_link",
    };
    expect(recordPaperOperatorActivityResult({
      ownerUserId,
      agentSessionId: publicAgentSessionId,
      paperSession,
      strategyId: paperSession.strategyId,
      operation: "start",
      idempotencyKey: "start-ambiguous-link",
    })).toBe("recorded");
    const secondSessionId = resolveOwnedAgentSessionId(otherPublicAgentSessionId, ownerUserId);
    appendAgentEvent(createAgentEvent({
      type: "paper.paused",
      sessionId: secondSessionId,
      entityId: paperSession.id,
      taskId: null,
      source: "operator",
      payload: { status: "paused" },
    }));
    fs.rmSync(path.join(process.env.REXTORA_PAPER_SESSIONS_DIR!, "agent-session-links"), { recursive: true, force: true });
    expect(recordPersistedPaperRiskHalt({
      ...paperSession,
      ownerUserId,
      status: "risk_halted",
      version: 4,
    })).toBe("not_linked");
    expect(readAgentEvents(resolveOwnedAgentSessionId(publicAgentSessionId, ownerUserId)).map((event) => event.type)).toEqual([
      "paper.activated",
    ]);
  });

  it("reconciles one pending daemon halt after the event log is writable again", () => {
    const paperSession = {
      id: "paper_pending_halt",
      status: "active" as const,
      version: 2,
      strategyId: "strategy_pending_halt",
    };
    expect(recordPaperOperatorActivityResult({
      ownerUserId,
      agentSessionId: publicAgentSessionId,
      paperSession,
      strategyId: paperSession.strategyId,
      operation: "start",
      idempotencyKey: "start-pending-halt",
    })).toBe("recorded");
    const eventsDir = process.env.REXTORA_AGENT_EVENTS_DIR!;
    const parked = `${eventsDir}-parked`;
    fs.renameSync(eventsDir, parked);
    fs.writeFileSync(eventsDir, "unavailable", "utf8");
    let haltStatus: string;
    try {
      haltStatus = recordPersistedPaperRiskHalt({
        ...paperSession,
        ownerUserId,
        status: "risk_halted",
        version: 3,
      });
    } finally {
      fs.unlinkSync(eventsDir);
      fs.renameSync(parked, eventsDir);
    }
    expect(haltStatus).toBe("failed");
    expect(readAgentEvents(resolveOwnedAgentSessionId(publicAgentSessionId, ownerUserId)).map((event) => event.type)).toEqual([
      "paper.activated",
    ]);
    expect(reconcilePaperOperatorActivityOutbox({
      ownerUserId,
      agentSessionId: publicAgentSessionId,
    })).toMatchObject({ recorded: 1, stillPending: 0 });
    expect(reconcilePaperOperatorActivityOutbox({
      ownerUserId,
      agentSessionId: publicAgentSessionId,
    })).toMatchObject({ scanned: 0, recorded: 0 });
    expect(readAgentEvents(resolveOwnedAgentSessionId(publicAgentSessionId, ownerUserId)).map((event) => event.type)).toEqual([
      "paper.activated",
      "paper.risk_halted",
    ]);
  });
});
