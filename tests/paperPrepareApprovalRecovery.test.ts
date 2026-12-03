import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStrategy } from "../src/lib/rextora/strategy/strategyStore";
import { getPaperSession, listPaperSessions, preparePaperSession } from "../src/lib/rextora/paper/paperSessionStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { approvePlanV2, createPlanV2, savePlanV2 } from "../src/lib/rextora/agent/v2/planner";
import { createTaskFromPlan } from "../src/lib/rextora/agent/v2/orchestration/taskOrchestrator";
import { reconcileUnknownReasoningApproval } from "../src/lib/rextora/agent/v2/orchestration/reasoningTaskBridge";
import { claimApprovalExecution, readApprovalExecutionReceipt } from "../src/lib/rextora/agent/v2/approval/approvalExecutionStore";
import { approvalStepIdempotencyKey } from "../src/lib/rextora/agent/v2/reasoning/reasoningExecution";
import { getToolById } from "../src/lib/rextora/agent/v2/tools/registry";
import { createToolContext } from "../src/lib/rextora/agent/v2/tools/toolContext";
import { readAgentEventLog } from "../src/lib/rextora/agent/v2/events/eventStore";
import { readTaskLedger } from "../src/lib/rextora/agent/v2/tasks/taskStore";
import { createEmptySession } from "../src/lib/rextora/agent/v2/session/sessionTypes";
import { resolveOwnedAgentSessionId, saveSessionRecord } from "../src/lib/rextora/agent/v2/session/sessionPersistence";
import { approveAndStartPaperSession, pausePaperSessionService, resumePaperSessionService } from "../src/lib/rextora/paper/paperSessionService";
import {
  preparePaperOperatorActivityOutbox,
  reconcilePaperOperatorActivityOutbox,
  recordPaperOperatorActivityResult,
} from "../src/lib/rextora/paper/paperOperatorActivityRecovery";
import { listPendingPaperOperatorActivity } from "../src/lib/rextora/paper/paperOperatorActivityOutbox";
import { ensureTestUser } from "./helpers/authSession";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const ENV_KEYS = [
  "REXTORA_DATA_DIR",
  "REXTORA_STRATEGIES_DIR",
  "REXTORA_PAPER_SESSIONS_DIR",
  "REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR",
  "REXTORA_AGENT_TOOL_AUDIT_DIR",
  "REXTORA_AGENT_SESSIONS_DIR",
  "REXTORA_AGENT_TASKS_DIR",
  "REXTORA_AGENT_PLANS_DIR",
  "REXTORA_AGENT_APPROVAL_RECEIPTS_DIR",
] as const;

describe("Agent Paper preparation approval recovery", () => {
  let root = "";
  let previousEnv: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};
  let cleanupStrategies: (() => void) | undefined;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-approval-recovery-"));
    previousEnv = Object.fromEntries(ENV_KEYS.flatMap((key) =>
      process.env[key] == null ? [] : [[key, process.env[key]!]],
    ));
    process.env.REXTORA_DATA_DIR = root;
    process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
    process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(root, "paper-sessions");
    process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR = path.join(root, "tool-idempotency");
    process.env.REXTORA_AGENT_TOOL_AUDIT_DIR = path.join(root, "tool-audit");
    process.env.REXTORA_AGENT_SESSIONS_DIR = path.join(root, "agent-sessions");
    process.env.REXTORA_AGENT_TASKS_DIR = path.join(root, "agent-tasks");
    process.env.REXTORA_AGENT_PLANS_DIR = path.join(root, "agent-plans");
    process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR = path.join(root, "approval-receipts");
    cleanupStrategies = installIsolatedStrategyStore().cleanup;
    invalidateJsonStoreCache();
  });

  afterEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = undefined;
    fs.rmSync(root, { recursive: true, force: true });
    for (const key of ENV_KEYS) {
      const previous = previousEnv[key];
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
    invalidateJsonStoreCache();
  });

  it("reconciles a prepared session after process loss before the Agent approval checkpoint", async () => {
    const owner = await ensureTestUser("operator");
    const strategy = createStrategy({
      name: "isolated approved Paper preparation recovery",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
    });
    const sessionId = `agent_paper_recover_${Date.now()}`;
    const approvalId = `approval-paper-recovery-${Date.now()}`;
    const draftPlan = createPlanV2({
      sessionId,
      goal: "Recover the exact interrupted Paper preparation",
      steps: [{
        stepId: "prepare_paper",
        toolId: "paper.prepare",
        arguments: { strategyId: strategy.id, strategyHash: strategy.strategyHash },
        dependsOn: [],
        requiresApproval: true,
      }],
    });
    const plan = approvePlanV2({ ...draftPlan, approvalId }, approvalId);
    savePlanV2(plan);
    createTaskFromPlan(plan, `paper-recovery-${strategy.id}`);
    const claim = claimApprovalExecution({ approvalId, sessionId, planId: plan.planId });
    expect(claim.claimed).toBe(true);
    if (!claim.claimed) throw new Error("expected a fresh in-flight approval receipt");
    const inFlightReceipt = readApprovalExecutionReceipt({ sessionId, approvalId });
    expect(inFlightReceipt?.inFlight).toBe(true);
    if (!inFlightReceipt) throw new Error("in-flight approval receipt is missing");

    const step = plan.steps[0]!;
    const idempotencyKey = approvalStepIdempotencyKey({ sessionId, approvalId }, step);
    const prepareTool = getToolById("paper.prepare");
    expect(prepareTool).toBeTruthy();
    if (!prepareTool) throw new Error("paper.prepare tool is not registered");
    const prepared = await prepareTool.handler(step.arguments, createToolContext({
      sessionId,
      userId: owner.user.userId,
      userRole: "operator",
      approved: true,
      approvalId,
      toolIdempotencyKey: idempotencyKey,
    }));
    const original = prepared as { sessionId?: string; status?: string; exchangeCalled?: boolean };
    expect(original).toMatchObject({ status: "pending_approval", exchangeCalled: false });
    expect(original.sessionId).toBeTruthy();
    expect(readApprovalExecutionReceipt({ sessionId, approvalId })?.stepCheckpoints).toBeUndefined();
    expect(listPaperSessions().map((item) => item.id)).toEqual([original.sessionId]);

    await reconcileUnknownReasoningApproval(sessionId, inFlightReceipt, owner.user.userId, "operator");

    const recoveredReceipt = readApprovalExecutionReceipt({ sessionId, approvalId });
    expect(recoveredReceipt).toMatchObject({
      ok: true,
      inFlight: false,
      paperSessionId: original.sessionId,
      stepToolIds: ["paper.prepare"],
      stepCheckpoints: [expect.objectContaining({
        stepId: step.stepId,
        toolId: "paper.prepare",
        ok: true,
        data: { sessionId: original.sessionId, status: "pending_approval" },
      })],
    });
    expect(listPaperSessions().map((item) => item.id)).toEqual([original.sessionId]);
    expect(getPaperSession(original.sessionId!)?.status).toBe("pending_approval");
    expect(getPaperSession(original.sessionId!)?.ownerUserId).toBe(owner.user.userId);
    expect(getPaperSession(original.sessionId!)?.exchangeCalled).toBe(false);
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      state: "monitoring",
      engineRefs: { paperSessionId: original.sessionId },
    });
  });

  it("recovers an immutable pause outcome after resume advanced the Paper session", async () => {
    const owner = await ensureTestUser("operator");
    const ownerUserId = owner.user.userId;
    const options = {
      actor: { userId: ownerUserId, role: "operator" as const },
      rootDir: path.join(root, "paper-sessions"),
      manageExecutor: false as const,
    };
    const strategy = createStrategy({
      name: "isolated Paper lifecycle outbox recovery",
      ownerUserId,
      strategyType: "safe_params",
    });
    const agentClientId = "agent_paper_outbox_recovery_01";
    const agentSessionId = resolveOwnedAgentSessionId(agentClientId, ownerUserId);
    saveSessionRecord(createEmptySession(agentSessionId));

    const prepared = preparePaperSession({
      strategyId: strategy.id,
      ownerUserId,
      requireApproval: true,
    }, options);
    const started = await approveAndStartPaperSession({
      sessionId: prepared.id,
      strategyId: strategy.id,
      idempotencyKey: "outbox-recovery-approve-start",
    }, options);
    expect(started).toMatchObject({ status: "active", exchangeCalled: false });
    expect(recordPaperOperatorActivityResult({
      ownerUserId,
      agentSessionId,
      operation: "approve",
      idempotencyKey: "outbox-recovery-approve-start",
      paperSession: started,
      strategyId: strategy.id,
    })).toBe("recorded");

    const outbox = preparePaperOperatorActivityOutbox({
      ownerUserId,
      agentSessionId,
      operation: "pause",
      idempotencyKey: "outbox-recovery-pause",
      strategyId: strategy.id,
      paperSessionId: prepared.id,
    });
    expect(outbox?.state).toBe("pending");
    const paused = await pausePaperSessionService({
      sessionId: prepared.id,
      strategyId: strategy.id,
      idempotencyKey: "outbox-recovery-pause",
    }, options);
    expect(paused.status).toBe("paused");

    // Simulate a later valid operator action before the lost activity record is reconciled.
    const resumed = await resumePaperSessionService({
      sessionId: prepared.id,
      strategyId: strategy.id,
      idempotencyKey: "outbox-recovery-resume",
    }, options);
    expect(resumed.status).toBe("active");
    expect(resumed.version).toBeGreaterThan(paused.version);

    const recovery = reconcilePaperOperatorActivityOutbox({
      ownerUserId,
      agentSessionId,
    }, options);
    expect(recovery).toMatchObject({ scanned: 1, recorded: 1, notLinked: 0, stillPending: 0 });
    expect(getPaperSession(prepared.id, options)).toMatchObject({
      status: "active",
      version: resumed.version,
      exchangeCalled: false,
    });
    expect(listPendingPaperOperatorActivity({ ownerUserId, agentSessionId }, options)).toEqual([]);
    expect(readAgentEventLog(agentSessionId).events.filter((event) => event.type === "paper.paused")).toHaveLength(1);
    expect(reconcilePaperOperatorActivityOutbox({ ownerUserId, agentSessionId }, options)).toMatchObject({
      scanned: 0,
      recorded: 0,
      notLinked: 0,
      stillPending: 0,
    });
    expect(readAgentEventLog(agentSessionId).events.filter((event) => event.type === "paper.paused")).toHaveLength(1);
  });

  it("does not reconcile the prepared session when called for a different owner", async () => {
    const owner = await ensureTestUser("operator");
    const otherOwner = await ensureTestUser("viewer");
    const strategy = createStrategy({
      name: "isolated owner-bound Paper recovery",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
    });
    const sessionId = `agent_paper_owner_${Date.now()}`;
    const approvalId = `approval-paper-owner-${Date.now()}`;
    const draftPlan = createPlanV2({
      sessionId,
      goal: "Recover only for the original owner",
      steps: [{
        stepId: "prepare_paper",
        toolId: "paper.prepare",
        arguments: { strategyId: strategy.id, strategyHash: strategy.strategyHash },
        dependsOn: [],
        requiresApproval: true,
      }],
    });
    const plan = approvePlanV2({ ...draftPlan, approvalId }, approvalId);
    savePlanV2(plan);
    createTaskFromPlan(plan, `paper-owner-recovery-${strategy.id}`);
    const claim = claimApprovalExecution({ approvalId, sessionId, planId: plan.planId });
    expect(claim.claimed).toBe(true);
    if (!claim.claimed) throw new Error("expected a fresh in-flight approval receipt");
    const inFlightReceipt = readApprovalExecutionReceipt({ sessionId, approvalId });
    if (!inFlightReceipt) throw new Error("in-flight approval receipt is missing");

    const step = plan.steps[0]!;
    const prepareTool = getToolById("paper.prepare");
    if (!prepareTool) throw new Error("paper.prepare tool is not registered");
    await prepareTool.handler(step.arguments, createToolContext({
      sessionId,
      userId: owner.user.userId,
      userRole: "operator",
      approved: true,
      approvalId,
      toolIdempotencyKey: approvalStepIdempotencyKey({ sessionId, approvalId }, step),
    }));
    const originalSession = listPaperSessions()[0];
    expect(originalSession?.ownerUserId).toBe(owner.user.userId);

    await reconcileUnknownReasoningApproval(sessionId, inFlightReceipt, otherOwner.user.userId, "viewer");

    expect(readApprovalExecutionReceipt({ sessionId, approvalId })).toMatchObject({
      inFlight: true,
      ok: false,
      paperSessionId: null,
    });
    expect(listPaperSessions()).toHaveLength(1);
    expect(getPaperSession(originalSession!.id)).toMatchObject({
      ownerUserId: owner.user.userId,
      strategyId: strategy.id,
      status: "pending_approval",
      exchangeCalled: false,
    });
  });

  it("does not finalize recovery when the persisted session strategy hash conflicts", async () => {
    const owner = await ensureTestUser("operator");
    const strategy = createStrategy({
      name: "isolated strategy-hash conflict Paper recovery",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
    });
    const sessionId = `agent_paper_hash_${Date.now()}`;
    const approvalId = `approval-paper-hash-${Date.now()}`;
    const draftPlan = createPlanV2({
      sessionId,
      goal: "Fail closed on persisted Paper identity mismatch",
      steps: [{
        stepId: "prepare_paper",
        toolId: "paper.prepare",
        arguments: { strategyId: strategy.id, strategyHash: strategy.strategyHash },
        dependsOn: [],
        requiresApproval: true,
      }],
    });
    const plan = approvePlanV2({ ...draftPlan, approvalId }, approvalId);
    savePlanV2(plan);
    createTaskFromPlan(plan, `paper-hash-recovery-${strategy.id}`);
    const claim = claimApprovalExecution({ approvalId, sessionId, planId: plan.planId });
    expect(claim.claimed).toBe(true);
    if (!claim.claimed) throw new Error("expected a fresh in-flight approval receipt");
    const inFlightReceipt = readApprovalExecutionReceipt({ sessionId, approvalId });
    if (!inFlightReceipt) throw new Error("in-flight approval receipt is missing");

    const step = plan.steps[0]!;
    const prepareTool = getToolById("paper.prepare");
    if (!prepareTool) throw new Error("paper.prepare tool is not registered");
    const prepared = await prepareTool.handler(step.arguments, createToolContext({
      sessionId,
      userId: owner.user.userId,
      userRole: "operator",
      approved: true,
      approvalId,
      toolIdempotencyKey: approvalStepIdempotencyKey({ sessionId, approvalId }, step),
    })) as { sessionId?: string };
    expect(prepared.sessionId).toBeTruthy();

    const sessionFile = path.join(root, "paper-sessions", `${prepared.sessionId}.json`);
    const persisted = JSON.parse(fs.readFileSync(sessionFile, "utf8")) as Record<string, unknown>;
    persisted.strategyHash = "conflicting-persisted-strategy-hash";
    fs.writeFileSync(sessionFile, JSON.stringify(persisted));

    await reconcileUnknownReasoningApproval(sessionId, inFlightReceipt, owner.user.userId, "operator");

    expect(readApprovalExecutionReceipt({ sessionId, approvalId })).toMatchObject({
      inFlight: true,
      ok: false,
      paperSessionId: null,
    });
    expect(listPaperSessions()).toHaveLength(1);
    expect(getPaperSession(prepared.sessionId!)?.strategyHash).toBe("conflicting-persisted-strategy-hash");
  });
});
