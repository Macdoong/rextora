import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeTool } from "../src/lib/rextora/agent/v2/tools/toolExecutor";
import { recoverStrategyLibraryArchive } from "../src/lib/rextora/agent/v2/tools/execHandlers";
import { executeApprovedToolPlan } from "../src/lib/rextora/agent/v2/reasoning/reasoningExecution";
import { getToolById, listWriteToolIds } from "../src/lib/rextora/agent/v2/tools";
import { copyStrategy, createStrategy, getStrategyById } from "../src/lib/rextora/strategy/strategyStore";

import { descriptionHasLibraryArchive } from "../src/lib/rextora/strategy/libraryArchive";
import { preparePaperFromResults } from "../src/lib/rextora/paper/paperSessionService";
import { getPaperSession, listPaperSessions } from "../src/lib/rextora/paper/paperSessionStore";
import { readToolAuditLines } from "../src/lib/rextora/agent/v2/tools/toolAudit";
import { recordToolResultLifecycle } from "../src/lib/rextora/agent/v2/lifecycle/lifecycleService";
import { replayAgentEvents } from "../src/lib/rextora/agent/v2/events/eventStore";
import { RETIRED_SAFE_STRATEGY_ID } from "../src/lib/rextora/strategy/retiredSafeBaseline";
import { strategySearchRoot } from "../src/lib/rextora/storage/runtimePaths";


let root = "";
const ACTOR_ID = "expanded-tools-owner";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-expanded-tools-"));
  process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
  process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(root, "paper");
  process.env.REXTORA_BACKTESTS_DIR = path.join(root, "backtests");
  process.env.REXTORA_AGENT_TOOL_AUDIT_DIR = path.join(root, "audit");
  process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR = path.join(root, "idempotency");
  process.env.REXTORA_AGENT_EVENTS_DIR = path.join(root, "events");
  process.env.REXTORA_AGENT_TASKS_DIR = path.join(root, "tasks");
  process.env.REXTORA_AGENT_MEMORY_DIR = path.join(root, "memory");
});

afterEach(() => {
  for (const key of [
    "REXTORA_STRATEGIES_DIR", "REXTORA_PAPER_SESSIONS_DIR", "REXTORA_BACKTESTS_DIR",
    "REXTORA_AGENT_TOOL_AUDIT_DIR", "REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR",
    "REXTORA_AGENT_EVENTS_DIR", "REXTORA_AGENT_TASKS_DIR", "REXTORA_AGENT_MEMORY_DIR",
  ]) delete process.env[key];
  fs.rmSync(root, { recursive: true, force: true });
});

async function approved(toolId: string, input: Record<string, unknown>) {
  return executeTool({
    toolId,
    input,
    context: {
      sessionId: "agent_expanded_safe",
      userId: ACTOR_ID,
      userRole: "operator",
      approved: true,
      approvalId: `approval_${toolId}`,
    },
  });
}

describe("Agent V2 expanded safe employee tools", () => {
  it("registers only approval-required writes with strict schemas", () => {
    const required = [
      "results.promote",
      "paper.approve_start", "paper.pause", "paper.resume", "paper.stop",
      "strategy.rename", "strategy.archive", "strategy.restore", "strategy.delete",
    ];
    for (const id of required) {
      const tool = getToolById(id);
      expect(listWriteToolIds()).toContain(id);
      expect(tool?.requiresApproval).toBe(true);
      expect(tool?.executionMode).toBe("write");
      expect(tool?.inputSchema.additionalProperties).toBe(false);
      expect(tool?.inputSchema.required).toContain("idempotencyKey");
    }
  });

  it("denies every new mutation before approval", async () => {
    for (const id of ["paper.approve_start", "strategy.rename", "strategy.delete"]) {
      const result = await executeTool({
        toolId: id,
        input: { sessionId: "paper_x", strategyId: "strategy_x", name: "x", idempotencyKey: `deny_${id}` },
        context: { sessionId: "agent_expanded_safe", approved: false },
      });
      expect(result.status, id).toBe("denied");
    }
  });

  it("does not execute a dependent write after its prerequisite fails", async () => {
    const clone = copyStrategy(createStrategy({
      name: "Dependency Guard Source",
      ownerUserId: ACTOR_ID,
    }).id, "Dependency Guard Candidate", ACTOR_ID);

    const result = await executeApprovedToolPlan({
      plan: [
        {
          stepId: "missing_prerequisite",
          toolId: "not.registered",
          arguments: {},
          dependsOn: [],
          purpose: "force prerequisite rejection",
          expectedResult: "not available",
          requiresApproval: false,
          executionOrder: 1,
          onFailure: "continue",
          status: "pending",
        },
        {
          stepId: "rename_after_failure",
          toolId: "strategy.rename",
          arguments: {
            strategyId: clone.id,
            name: "Must Not Be Applied",
            idempotencyKey: "model-controlled-key",
          },
          dependsOn: ["missing_prerequisite"],
          purpose: "rename only if prerequisite succeeds",
          expectedResult: "renamed",
          requiresApproval: true,
          executionOrder: 2,
          onFailure: "continue",
          status: "pending",
        },
      ],
      sessionId: "agent_dependency_guard",
      approvalId: "approval_dependency_guard",
      userId: ACTOR_ID,
      userRole: "operator",
    });

    expect(result.steps.map((step) => step.result.status)).toEqual([
      "denied",
      "validation_error",
    ]);
    expect(result.steps[1]?.result.errorCode).toBe("DEPENDENCY_FAILED");
    expect(getStrategyById(clone.id)?.name).toBe("Dependency Guard Candidate");
  });

  it("binds approved tool idempotency to the server approval and step, not model input", async () => {
    const clone = copyStrategy(createStrategy({
      name: "Idempotency Guard Source",
      ownerUserId: ACTOR_ID,
    }).id, "Idempotency Guard Candidate", ACTOR_ID);
    const makePlan = (name: string, modelKey: string) => [{
      stepId: "rename_candidate",
      toolId: "strategy.rename",
      arguments: {
        strategyId: clone.id,
        name,
        idempotencyKey: modelKey,
      },
      dependsOn: [],
      purpose: "rename candidate",
      expectedResult: "renamed",
      requiresApproval: true,
      executionOrder: 1,
      onFailure: "abort" as const,
      status: "pending" as const,
    }];
    const execute = (name: string, modelKey: string) => executeApprovedToolPlan({
      plan: makePlan(name, modelKey),
      sessionId: "agent_server_idempotency",
      approvalId: "approval_server_bound_key",
      userId: ACTOR_ID,
      userRole: "operator",
    });

    const first = await execute("First Approved Name", "model-key-one");
    expect(first.steps[0]?.result.ok).toBe(true);
    expect(getStrategyById(clone.id)?.name).toBe("First Approved Name");

    const replayWithChangedArguments = await execute(
      "Unapproved Changed Name",
      "model-key-two",
    );
    expect(replayWithChangedArguments.steps[0]?.result.ok).toBe(false);
    expect(replayWithChangedArguments.steps[0]?.result.errorMessage).toContain(
      "IDEMPOTENCY_KEY_CONFLICT",
    );
    expect(getStrategyById(clone.id)?.name).toBe("First Approved Name");
  });

  it("renames, archives, restores and idempotently replays without changing params identity", async () => {
    const clone = copyStrategy(createStrategy({ name: "Employee Source", ownerUserId: ACTOR_ID }).id, "Employee candidate", ACTOR_ID);
    const storedClone = getStrategyById(clone.id)!;
    const identity = { paramsHash: storedClone.paramsHash, strategyHash: storedClone.strategyHash };
    const rename = await approved("strategy.rename", {
      strategyId: clone.id, name: "Employee renamed", idempotencyKey: "rename_once",
    });
    expect(rename.ok).toBe(true);
    expect(getStrategyById(clone.id)?.name).toBe("Employee renamed");

    const archiveInput = { strategyId: clone.id, idempotencyKey: "archive_once" };
    expect((await approved("strategy.archive", archiveInput)).ok).toBe(true);
    const archivedUpdatedAt = getStrategyById(clone.id)?.updatedAt;
    expect(descriptionHasLibraryArchive(getStrategyById(clone.id)?.description)).toBe(true);
    expect((await approved("strategy.archive", archiveInput)).ok).toBe(true);
    expect(getStrategyById(clone.id)?.updatedAt).toBe(archivedUpdatedAt);

    expect((await approved("strategy.restore", { strategyId: clone.id, idempotencyKey: "restore_once" })).ok).toBe(true);
    const restored = getStrategyById(clone.id)!;
    expect(descriptionHasLibraryArchive(restored.description)).toBe(false);
    expect(restored.libraryArchiveAudit?.at(-1)).toMatchObject({ archived: false });
    await expect(recoverStrategyLibraryArchive(
      { strategyId: clone.id, idempotencyKey: "restore_once" },
      { sessionId: "agent_expanded_safe", userId: ACTOR_ID, userRole: "operator" },
      false,
    )).resolves.toMatchObject({ strategyId: clone.id, archived: false, status: "restored" });
    expect({ paramsHash: restored.paramsHash, strategyHash: restored.strategyHash }).toEqual(identity);
  });

  it("runs the canonical Paper lifecycle with exchangeCalled=false and persists lifecycle events", async () => {
    const clone = copyStrategy(createStrategy({ name: "Paper Source", ownerUserId: ACTOR_ID, strategyType: "safe_params" }).id, "Paper candidate", ACTOR_ID);
    const prepared = preparePaperFromResults(
      { strategyId: clone.id },
      { actor: { userId: ACTOR_ID, role: "operator" } },
    );
    const sessionId = prepared.session.id;
    const sequence = [
      ["paper.approve_start", "active"],
      ["paper.pause", "paused"],
      ["paper.resume", "active"],
      ["paper.stop", "stopped"],
    ] as const;
    let index = 0;
    for (const [toolId, status] of sequence) {
      const result = await approved(toolId, {
        sessionId, strategyId: clone.id, idempotencyKey: `${toolId}_${index}`,
      });
      expect(result.ok, toolId).toBe(true);
      expect((result.data as { status: string }).status).toBe(status);
      expect((result.data as { exchangeCalled: boolean }).exchangeCalled).toBe(false);
      recordToolResultLifecycle({ sessionId: "agent_expanded_safe", stepId: `step_${index++}`, toolId, result });
    }
    expect(getPaperSession(sessionId)?.status).toBe("stopped");
    expect(getPaperSession(sessionId)?.exchangeCalled).toBe(false);
    const types: string[] = [];
    replayAgentEvents("agent_expanded_safe", (event) => types.push(event.type));
    expect(types).toEqual(expect.arrayContaining(["paper.activated", "paper.paused", "paper.stopped"]));
  });

  it("recovers an interrupted paper.prepare from the same approval-bound Paper receipt", async () => {
    const clone = copyStrategy(createStrategy({
      name: "Paper prepare recovery source",
      ownerUserId: ACTOR_ID,
      strategyType: "safe_params",
    }).id, "Paper prepare recovery candidate", ACTOR_ID);
    const input = { strategyId: clone.id, strategyHash: clone.strategyHash! };
    const context = {
      sessionId: "agent_expanded_safe",
      userId: ACTOR_ID,
      userRole: "operator" as const,
      approved: true,
      approvalId: "approval_paper_prepare_recovery",
      toolIdempotencyKey: "paper_prepare_recovery_step",
    };

    const first = await executeTool({ toolId: "paper.prepare", input, context });
    expect(first.ok).toBe(true);
    const firstSessionId = (first.data as { sessionId?: string }).sessionId;
    expect(firstSessionId).toBeTruthy();
    expect(getPaperSession(firstSessionId!)?.exchangeCalled).toBe(false);
    expect(listPaperSessions().map((session) => session.id)).toEqual([firstSessionId]);

    const idempotencyFiles = fs.readdirSync(process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR!)
      .filter((name) => name.endsWith(".json"));
    expect(idempotencyFiles).toHaveLength(1);
    const receiptPath = path.join(process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR!, idempotencyFiles[0]!);
    const completedReceipt = JSON.parse(fs.readFileSync(receiptPath, "utf8")) as Record<string, unknown>;
    fs.writeFileSync(receiptPath, JSON.stringify({ ...completedReceipt, state: "in_flight" }));

    const recovered = await executeTool({ toolId: "paper.prepare", input, context });
    expect(recovered.ok).toBe(true);
    expect((recovered.data as { sessionId?: string }).sessionId).toBe(firstSessionId);
    expect(listPaperSessions().map((session) => session.id)).toEqual([firstSessionId]);
    expect(getPaperSession(firstSessionId!)?.status).toBe("pending_approval");
    expect(getPaperSession(firstSessionId!)?.exchangeCalled).toBe(false);
  });

  it("does not reuse a prepared Paper session across approval or strategy identities", async () => {
    const clone = copyStrategy(createStrategy({
      name: "Paper approval identity source",
      ownerUserId: ACTOR_ID,
      strategyType: "safe_params",
    }).id, "Paper approval identity candidate", ACTOR_ID);
    const makePlan = (target: typeof clone) => [{
      stepId: "prepare_paper",
      toolId: "paper.prepare",
      arguments: { strategyId: target.id, strategyHash: target.strategyHash! },
      dependsOn: [],
      purpose: "prepare paper",
      expectedResult: "one owner-bound pending approval session",
      requiresApproval: true,
      executionOrder: 1,
      onFailure: "abort" as const,
      status: "pending" as const,
    }];
    const execute = (approvalId: string, target = clone) => executeApprovedToolPlan({
      plan: makePlan(target),
      sessionId: "agent_paper_approval_identity",
      approvalId,
      userId: ACTOR_ID,
      userRole: "operator",
    });

    const first = await execute("approval_paper_identity_first");
    expect(first.steps[0]?.result, JSON.stringify(first.steps[0]?.result)).toMatchObject({ ok: true });
    const firstSessionId = (first.steps[0]?.result.data as { sessionId?: string } | undefined)?.sessionId;
    expect(firstSessionId).toBeTruthy();

    const differentApproval = await execute("approval_paper_identity_second");
    expect(differentApproval.steps[0]?.result.ok).toBe(false);
    expect(listPaperSessions().map((session) => session.id)).toEqual([firstSessionId]);
    expect(getPaperSession(firstSessionId!)?.status).toBe("pending_approval");
    expect(getPaperSession(firstSessionId!)?.exchangeCalled).toBe(false);

    const otherStrategy = createStrategy({
      name: "Paper approval identity other strategy",
      ownerUserId: ACTOR_ID,
      strategyType: "safe_params",
    });
    const changedStrategy = await execute("approval_paper_identity_first", otherStrategy);
    expect(changedStrategy.steps[0]?.result.ok).toBe(false);
    expect(changedStrategy.steps[0]?.result.errorMessage).toContain("IDEMPOTENCY_KEY_CONFLICT");
    expect(listPaperSessions().map((session) => session.id)).toEqual([firstSessionId]);
    expect(getPaperSession(firstSessionId!)?.strategyId).toBe(clone.id);
    expect(getPaperSession(firstSessionId!)?.exchangeCalled).toBe(false);
  });

  it("blocks protected deletion, permits dependency-safe deletion, and audits outcomes", async () => {
    const protectedResult = await approved("strategy.delete", {
      strategyId: RETIRED_SAFE_STRATEGY_ID, idempotencyKey: "never_delete_safe",
    });
    expect(protectedResult.ok).toBe(false);
    expect(getStrategyById(RETIRED_SAFE_STRATEGY_ID)).toBeUndefined();

    const clone = copyStrategy(createStrategy({ name: "Disposable Source", ownerUserId: ACTOR_ID }).id, "Disposable candidate", ACTOR_ID);
    const deleted = await approved("strategy.delete", {
      strategyId: clone.id, idempotencyKey: "delete_candidate_once",
    });
    expect(deleted.ok).toBe(true);
    expect(getStrategyById(clone.id)).toBeFalsy();

    const audit = readToolAuditLines(new Date().toISOString().slice(0, 10), 20);
    expect(audit.some((row) => row.toolId === "strategy.delete" && !row.result.ok)).toBe(true);
    expect(audit.some((row) => row.toolId === "strategy.delete" && row.result.ok)).toBe(true);
  });

  it("recovers an interrupted strategy.delete without replaying deletion", async () => {
    const clone = copyStrategy(createStrategy({
      name: "Delete recovery source",
      ownerUserId: ACTOR_ID,
    }).id, "Delete recovery candidate", ACTOR_ID);
    const input = { strategyId: clone.id, idempotencyKey: "delete_recovery_once" };

    const first = await approved("strategy.delete", input);
    expect(first.ok).toBe(true);
    expect(getStrategyById(clone.id)).toBeUndefined();

    const idempotencyFiles = fs.readdirSync(process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR!)
      .filter((name) => name.endsWith(".json"));
    expect(idempotencyFiles).toHaveLength(1);
    const receiptPath = path.join(process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR!, idempotencyFiles[0]!);
    const completedReceipt = JSON.parse(fs.readFileSync(receiptPath, "utf8")) as Record<string, unknown>;
    fs.writeFileSync(receiptPath, JSON.stringify({ ...completedReceipt, state: "in_flight" }));

    const recovered = await approved("strategy.delete", input);
    expect(recovered.ok).toBe(true);
    expect(getStrategyById(clone.id)).toBeUndefined();
    const deletionAudit = fs.readFileSync(path.join(strategySearchRoot(), "deletion-audit.jsonl"), "utf8")
      .trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(deletionAudit.filter((event) => event.action === "delete_strategy" && event.strategyId === clone.id))
      .toHaveLength(1);
  });
});
