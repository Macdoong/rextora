import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { executeTool } from "../src/lib/rextora/agent/v2/tools/toolExecutor";
import { approvalStepIdempotencyKey } from "../src/lib/rextora/agent/v2/reasoning/reasoningExecution";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { getPaperSession, listPaperSessions } from "../src/lib/rextora/paper/paperSessionStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const childMode = process.env.REXTORA_PAPER_APPROVAL_CRASH_CHILD === "1";

if (childMode) {
  test("approved V2 Paper prepare child loses process after session persistence", async () => {
    const paperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const strategyId = process.env.REXTORA_PAPER_APPROVAL_CRASH_STRATEGY_ID;
    const strategyHash = process.env.REXTORA_PAPER_APPROVAL_CRASH_STRATEGY_HASH;
    const ownerUserId = process.env.REXTORA_PAPER_APPROVAL_CRASH_OWNER_ID;
    const sessionId = process.env.REXTORA_PAPER_APPROVAL_CRASH_SESSION_ID;
    const approvalId = process.env.REXTORA_PAPER_APPROVAL_CRASH_APPROVAL_ID;
    const stepId = process.env.REXTORA_PAPER_APPROVAL_CRASH_STEP_ID;
    if (!paperRoot || !strategyId || !strategyHash || !ownerUserId || !sessionId || !approvalId || !stepId) {
      throw new Error("Isolated approval-bound Paper crash inputs are incomplete.");
    }

    const key = approvalStepIdempotencyKey(
      { sessionId, approvalId },
      { stepId, toolId: "paper.prepare", requiresApproval: true },
    );
    if (!key) throw new Error("Approval-bound Paper idempotency key was not created.");

    const receiptDir = path.join(paperRoot, "direct-prepare-idempotency");
    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      const source = String(oldPath);
      const target = String(newPath);
      if (path.dirname(target) === receiptDir && target.endsWith(".json")) {
        const pending = JSON.parse(fs.readFileSync(source, "utf8")) as {
          state?: string;
          sessionId?: string;
        };
        if (pending.state === "completed" && pending.sessionId) {
          const session = getPaperSession(pending.sessionId);
          if (
            session?.ownerUserId === ownerUserId &&
            session.strategyId === strategyId &&
            session.strategyHash === strategyHash &&
            session.status === "pending_approval" &&
            session.mode === "paper" &&
            session.exchangeCalled === false
          ) {
            // Kill this disposable process after the canonical session is
            // durable but before its direct completion receipt is renamed.
            process.reallyExit(93);
          }
        }
      }
      return originalRename(oldPath, newPath);
    });

    await executeTool({
      toolId: "paper.prepare",
      input: { strategyId, strategyHash },
      context: {
        sessionId,
        userId: ownerUserId,
        userRole: "operator",
        approved: true,
        approvalId,
        toolIdempotencyKey: key,
      },
    });
    renameSpy.mockRestore();
  });
} else {
  test("same approved V2 Paper prepare recovers across process loss without starting execution", async () => {
    const strategies = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-approved-process-recovery-"));
    const paperRoot = path.join(dataRoot, "paper-sessions");
    const toolIdempotencyRoot = path.join(dataRoot, "tool-idempotency");
    const priorEnv = Object.fromEntries([
      "REXTORA_DATA_DIR",
      "REXTORA_PAPER_SESSIONS_DIR",
      "REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR",
      "REXTORA_TEST_USE_EXPLICIT_STORE_ROOT",
    ].map((key) => [key, process.env[key]]));
    const ownerUserId = "paper-approved-process-owner";
    const sessionId = "agent-paper-approved-process-session";
    const approvalId = "approval-paper-approved-process-recovery";
    const stepId = "prepare_paper";

    try {
      fs.mkdirSync(paperRoot, { recursive: true });
      fs.mkdirSync(toolIdempotencyRoot, { recursive: true });
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
      process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR = toolIdempotencyRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      ensureStrategyStore();
      const strategy = createStrategy({
        name: "Approval-bound Paper process recovery fixture",
        ownerUserId,
        strategyType: "safe_params",
      });
      const step = { stepId, toolId: "paper.prepare", requiresApproval: true };
      const key = approvalStepIdempotencyKey({ sessionId, approvalId }, step);
      expect(key).toMatch(/^[a-f0-9]{64}$/);
      if (!key) throw new Error("Approval-bound Paper idempotency key was not created.");

      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const child = spawnSync(process.execPath, [
        vitestBin,
        "run",
        "tests/paperPrepareApprovalProcessRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "approved V2 Paper prepare child loses process after session persistence",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGIES_DIR: strategies.root,
          REXTORA_DATA_DIR: dataRoot,
          REXTORA_PAPER_SESSIONS_DIR: paperRoot,
          REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR: toolIdempotencyRoot,
          REXTORA_PAPER_APPROVAL_CRASH_CHILD: "1",
          REXTORA_PAPER_APPROVAL_CRASH_STRATEGY_ID: strategy.id,
          REXTORA_PAPER_APPROVAL_CRASH_STRATEGY_HASH: strategy.strategyHash,
          REXTORA_PAPER_APPROVAL_CRASH_OWNER_ID: ownerUserId,
          REXTORA_PAPER_APPROVAL_CRASH_SESSION_ID: sessionId,
          REXTORA_PAPER_APPROVAL_CRASH_APPROVAL_ID: approvalId,
          REXTORA_PAPER_APPROVAL_CRASH_STEP_ID: stepId,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);

      invalidateJsonStoreCache();
      const sessionsBeforeRetry = fs.readdirSync(paperRoot)
        .filter((file) => /^paper_[a-f0-9-]{36}\.json$/i.test(file));
      expect(sessionsBeforeRetry).toHaveLength(1);
      const sessionPath = path.join(paperRoot, sessionsBeforeRetry[0]!);
      const sessionBeforeRetry = JSON.parse(fs.readFileSync(sessionPath, "utf8")) as {
        id: string;
        ownerUserId: string;
        strategyId: string;
        strategyHash: string;
        status: string;
        mode: string;
        exchangeCalled: boolean;
      };
      expect(sessionBeforeRetry).toMatchObject({
        id: sessionsBeforeRetry[0]!.slice(0, -".json".length),
        ownerUserId,
        strategyId: strategy.id,
        strategyHash: strategy.strategyHash,
        status: "pending_approval",
        mode: "paper",
        exchangeCalled: false,
      });

      const directReceiptDir = path.join(paperRoot, "direct-prepare-idempotency");
      const directReceipts = fs.readdirSync(directReceiptDir).filter((file) => file.endsWith(".json"));
      expect(directReceipts).toHaveLength(1);
      const directReceiptPath = path.join(directReceiptDir, directReceipts[0]!);
      const directReceiptBeforeRetry = JSON.parse(fs.readFileSync(directReceiptPath, "utf8")) as {
        ownerId: string;
        requestHash: string;
        sessionId: string;
        state: string;
      };
      expect(directReceiptBeforeRetry).toMatchObject({
        ownerId: ownerUserId,
        sessionId: sessionBeforeRetry.id,
        state: "in_flight",
      });
      expect(directReceiptBeforeRetry.requestHash).toMatch(/^[a-f0-9]{64}$/);

      // Exercise the stronger missing-receipt recovery branch too: the real
      // process crash leaves an in-flight receipt and completed temp, while
      // this isolated fault injection removes both before the approved retry.
      fs.unlinkSync(directReceiptPath);
      for (const name of fs.readdirSync(directReceiptDir)) {
        if (name.startsWith(`${path.basename(directReceiptPath)}.`) && name.endsWith(".tmp")) {
          fs.unlinkSync(path.join(directReceiptDir, name));
        }
      }
      expect(fs.readdirSync(directReceiptDir).filter((file) => file.endsWith(".json") || file.endsWith(".tmp")))
        .toEqual([]);

      const outerReceipts = fs.readdirSync(toolIdempotencyRoot).filter((file) => file.endsWith(".json"));
      expect(outerReceipts).toHaveLength(1);
      expect(JSON.parse(fs.readFileSync(path.join(toolIdempotencyRoot, outerReceipts[0]!), "utf8")))
        .toMatchObject({ state: "in_flight", toolId: "paper.prepare", sessionId });

      const otherApprovalId = `${approvalId}-different-approval`;
      const otherApprovalKey = approvalStepIdempotencyKey(
        { sessionId, approvalId: otherApprovalId },
        { stepId, toolId: "paper.prepare", requiresApproval: true },
      );
      expect(otherApprovalKey).toBeTruthy();
      const differentApproval = await executeTool({
        toolId: "paper.prepare",
        input: { strategyId: strategy.id, strategyHash: strategy.strategyHash },
        context: {
          sessionId,
          userId: ownerUserId,
          userRole: "operator",
          approved: true,
          approvalId: otherApprovalId,
          toolIdempotencyKey: otherApprovalKey!,
        },
      });
      expect(differentApproval.ok).toBe(false);
      expect(listPaperSessions().map((session) => session.id)).toEqual([sessionBeforeRetry.id]);
      expect(getPaperSession(sessionBeforeRetry.id)).toMatchObject({
        ownerUserId,
        strategyId: strategy.id,
        strategyHash: strategy.strategyHash,
        status: "pending_approval",
        exchangeCalled: false,
      });

      const recovered = await executeTool({
        toolId: "paper.prepare",
        input: { strategyId: strategy.id, strategyHash: strategy.strategyHash },
        context: {
          sessionId,
          userId: ownerUserId,
          userRole: "operator",
          approved: true,
          approvalId,
          toolIdempotencyKey: key,
        },
      });
      expect(recovered.ok).toBe(true);
      expect(recovered.data).toMatchObject({
        sessionId: sessionBeforeRetry.id,
        strategyId: strategy.id,
        status: "pending_approval",
        exchangeCalled: false,
      });
      expect(listPaperSessions().map((session) => session.id)).toEqual([sessionBeforeRetry.id]);
      expect(getPaperSession(sessionBeforeRetry.id)).toMatchObject({
        ownerUserId,
        strategyId: strategy.id,
        strategyHash: strategy.strategyHash,
        status: "pending_approval",
        mode: "paper",
        exchangeCalled: false,
      });
      expect(JSON.parse(fs.readFileSync(sessionPath, "utf8"))).toEqual(sessionBeforeRetry);
      expect(JSON.parse(fs.readFileSync(directReceiptPath, "utf8"))).toMatchObject({
        ownerId: ownerUserId,
        requestHash: directReceiptBeforeRetry.requestHash,
        sessionId: sessionBeforeRetry.id,
        state: "completed",
      });
      const outerReceiptAfterRetry = JSON.parse(
        fs.readFileSync(path.join(toolIdempotencyRoot, outerReceipts[0]!), "utf8"),
      ) as { state?: string; data?: Record<string, unknown> };
      expect(outerReceiptAfterRetry).toMatchObject({
        state: "completed",
        data: { sessionId: sessionBeforeRetry.id, strategyId: strategy.id },
      });
    } finally {
      strategies.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
      for (const [key, value] of Object.entries(priorEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      invalidateJsonStoreCache();
    }
  }, 40_000);
}
