/**
 * Terminal approval ledger: first execute once; repeats are immutable no-ops.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  claimApprovalExecution,
  findLatestSessionApprovalReceipt,
  isApprovalAlreadyExecuted,
  recordApprovalExecutionStep,
  readApprovalExecutionReceipt,
  writeApprovalExecutionReceipt,
} from "../src/lib/rextora/agent/v2/approval/approvalExecutionStore";
import { okResult } from "../src/lib/rextora/agent/v2/tools/toolResult";
import { runReasoningEngine } from "../src/lib/rextora/agent/v2/reasoning/reasoningEngine";
import { buildReasoningInput } from "../src/lib/rextora/agent/v2/reasoning/reasoningEngine";
import { emptyEntityMemory } from "../src/lib/rextora/agent/conversationContext";
import { clearReasoningRequestCache } from "../src/lib/rextora/agent/v2/reasoning/reasoningRequestRegistry";
import {
  buildCancelReplacePlan,
  buildNewSearchPlan,
} from "../src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";

vi.mock("../src/lib/rextora/agent/v2/reasoning/reasoningProvider", () => ({
  callReasoningProvider: vi.fn(async () => ({
    ok: true,
    raw: {},
    provider: "gemini",
    model: "gemini-2.5-flash",
    errorKo: null,
    latencyMs: 5,
    parsed: { artifact: null, issues: ["mock"] },
  })),
}));

describe("terminal approval idempotency", () => {
  const checkpointChild = process.env.REXTORA_APPROVAL_CHECKPOINT_CHILD === "1";
  let tmpRoot: string;
  let prevDir: string | undefined;

  beforeEach(() => {
    if (checkpointChild) {
      const configuredRoot = process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR;
      if (!configuredRoot) throw new Error("Approval checkpoint worker root is missing.");
      tmpRoot = configuredRoot;
      return;
    }
    clearReasoningRequestCache();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-approval-"));
    prevDir = process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR;
    process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR = tmpRoot;
  });

  afterEach(() => {
    if (checkpointChild) return;
    if (prevDir === undefined) {
      delete process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR;
    } else {
      process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR = prevDir;
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it.skipIf(!checkpointChild)("cross-process approval checkpoint writer", async () => {
    const approvalId = process.env.REXTORA_APPROVAL_CHECKPOINT_ID;
    const sessionId = process.env.REXTORA_APPROVAL_CHECKPOINT_SESSION;
    const barrier = process.env.REXTORA_APPROVAL_CHECKPOINT_BARRIER;
    const worker = process.env.REXTORA_APPROVAL_CHECKPOINT_WORKER;
    if (!approvalId || !sessionId || !barrier || !worker) {
      throw new Error("Approval checkpoint worker fixture is incomplete.");
    }
    fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
    const deadline = Date.now() + 15_000;
    while (!fs.existsSync(path.join(barrier, "release"))) {
      if (Date.now() >= deadline) throw new Error("Approval checkpoint barrier timed out.");
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    recordApprovalExecutionStep({
      approvalId,
      sessionId,
      planId: "plan_concurrent_checkpoint",
      stepId: `step_${worker}`,
      toolId: "search.create",
      result: okResult("search.create", { jobId: `job_${worker}`, status: "queued" }, {
        durationMs: 1,
        approved: true,
        requiresApproval: true,
        category: "search",
        executionMode: "write",
        sessionId,
      }),
    });
  });

  it.skipIf(checkpointChild)("preserves concurrently checkpointed approval steps across processes", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-approval-checkpoint-race-"));
    const receiptRoot = path.join(root, "receipts");
    const barrier = path.join(root, "barrier");
    fs.mkdirSync(receiptRoot, { recursive: true });
    fs.mkdirSync(barrier, { recursive: true });
    const previousRoot = process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR;
    process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR = receiptRoot;
    try {
      const approvalId = "pa_concurrent_checkpoint";
      const sessionId = "sess_concurrent_checkpoint";
      expect(claimApprovalExecution({ approvalId, sessionId, planId: "plan_concurrent_checkpoint" }).claimed).toBe(true);
      const receiptFile = path.join(receiptRoot, `${sessionId}__${approvalId}.json`);
      const receipt = JSON.parse(fs.readFileSync(receiptFile, "utf8")) as { summaryKo: string };
      receipt.summaryKo = "x".repeat(2 * 1024 * 1024);
      fs.writeFileSync(receiptFile, JSON.stringify(receipt), "utf8");

      const workerCount = 4;
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const children = Array.from({ length: workerCount }, (_, index) => {
        const worker = `worker-${index}`;
        return spawn(process.execPath, [
          vitestBin,
          "run",
          "tests/AgentV2TerminalApprovalIdempotency.test.ts",
          "--maxWorkers=1",
          "--no-file-parallelism",
          "-t",
          "cross-process approval checkpoint writer",
        ], {
          cwd: process.cwd(),
          env: {
            ...process.env,
            NODE_ENV: "test",
            VITEST: "true",
            REXTORA_AGENT_APPROVAL_RECEIPTS_DIR: receiptRoot,
            REXTORA_APPROVAL_CHECKPOINT_CHILD: "1",
            REXTORA_APPROVAL_CHECKPOINT_ID: approvalId,
            REXTORA_APPROVAL_CHECKPOINT_SESSION: sessionId,
            REXTORA_APPROVAL_CHECKPOINT_BARRIER: barrier,
            REXTORA_APPROVAL_CHECKPOINT_WORKER: worker,
          },
          stdio: ["ignore", "pipe", "pipe"],
        });
      });
      const output: string[] = [];
      for (const child of children) {
        child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
      }
      const readyDeadline = Date.now() + 45_000;
      while (fs.readdirSync(barrier).filter((name) => name.endsWith(".ready")).length < workerCount) {
        if (Date.now() >= readyDeadline) {
          for (const child of children) child.kill();
          throw new Error(`Approval checkpoint workers did not reach the barrier. ${output.join("")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");
      const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      })));
      expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));
      const saved = readApprovalExecutionReceipt({ sessionId, approvalId });
      expect(saved?.stepCheckpoints?.map((step) => step.stepId).sort()).toEqual(
        Array.from({ length: workerCount }, (_, index) => `step_worker-${index}`).sort(),
      );
    } finally {
      if (previousRoot === undefined) delete process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR;
      else process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR = previousRoot;
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 90_000);

  it("findLatestSessionApprovalReceipt returns newest terminal receipt for session", () => {
    const sessionId = "sess_latest";
    writeApprovalExecutionReceipt({
      approvalId: "pa_old",
      sessionId,
      planId: null,
      ok: true,
      jobId: "job_old",
      runId: null,
      paperSessionId: null,
      summaryKo: "old",
      executedAt: "2026-01-01T00:00:00.000Z",
      stepToolIds: [],
    });
    writeApprovalExecutionReceipt({
      approvalId: "pa_new",
      sessionId,
      planId: null,
      ok: true,
      jobId: "job_new",
      runId: null,
      paperSessionId: null,
      summaryKo: "new",
      executedAt: "2026-01-02T00:00:00.000Z",
      stepToolIds: [],
    });
    const latest = findLatestSessionApprovalReceipt(sessionId);
    expect(latest?.approvalId).toBe("pa_new");
    expect(latest?.jobId).toBe("job_new");
  });

  it("first approval writes one receipt; repeat returns already executed", () => {
    const approvalId = "pa_first";
    const sessionId = "sess_a";
    const claim1 = claimApprovalExecution({
      approvalId,
      sessionId,
      planId: "plan_1",
    });
    expect(claim1.claimed).toBe(true);

    const receipt = writeApprovalExecutionReceipt({
      approvalId,
      sessionId,
      planId: "plan_1",
      ok: true,
      jobId: "job_new",
      runId: null,
      paperSessionId: null,
      summaryKo: "취소 후 재시작 완료",
      executedAt: new Date().toISOString(),
      stepToolIds: ["search.cancel", "search.create", "search.start"],
    });

    const prior = isApprovalAlreadyExecuted({ sessionId, approvalId });
    expect(prior?.jobId).toBe("job_new");
    expect(prior?.summaryKo).toBe(receipt.summaryKo);

    const claim2 = claimApprovalExecution({
      approvalId,
      sessionId,
      planId: "plan_1",
    });
    expect(claim2.claimed).toBe(false);
    if (!claim2.claimed) {
      expect(claim2.receipt.jobId).toBe("job_new");
      expect(claim2.receipt.inFlight).toBe(false);
    }
  });

  it("does not overwrite an unreadable receipt during an idempotency claim", () => {
    const file = path.join(tmpRoot, "sess_corrupt__pa_corrupt.json");
    fs.writeFileSync(file, "{malformed-existing-receipt", "utf8");

    expect(() => claimApprovalExecution({
      approvalId: "pa_corrupt",
      sessionId: "sess_corrupt",
      planId: "plan_corrupt",
    })).toThrow("APPROVAL_RECEIPT_UNREADABLE");
    expect(fs.readFileSync(file, "utf8")).toBe("{malformed-existing-receipt");
  });

  it("does not overwrite an unreadable receipt during finalization", () => {
    const file = path.join(tmpRoot, "sess_finalize_corrupt__pa_finalize_corrupt.json");
    fs.writeFileSync(file, "{malformed-final-receipt", "utf8");

    expect(() => writeApprovalExecutionReceipt({
      approvalId: "pa_finalize_corrupt",
      sessionId: "sess_finalize_corrupt",
      planId: "plan_finalize_corrupt",
      ok: true,
      jobId: null,
      runId: null,
      paperSessionId: null,
      summaryKo: "complete",
      executedAt: new Date().toISOString(),
      stepToolIds: [],
    })).toThrow("APPROVAL_RECEIPT_UNREADABLE");
    expect(fs.readFileSync(file, "utf8")).toBe("{malformed-final-receipt");
  });

  it("durably checkpoints completed Search identifiers without persisting arbitrary tool output", () => {
    const approvalId = "pa_step_checkpoint";
    const sessionId = "sess_step_checkpoint";
    expect(claimApprovalExecution({ approvalId, sessionId, planId: "plan_checkpoint" }).claimed).toBe(true);

    const checkpoint = recordApprovalExecutionStep({
      approvalId,
      sessionId,
      planId: "plan_checkpoint",
      stepId: "create_search",
      toolId: "search.create",
      result: okResult("search.create", {
        jobId: "search_11111111-1111-4111-8111-111111111111",
        status: "queued",
        name: "bounded test",
        ownerUserId: "must_not_be_checkpointed",
        apiKey: "must_not_be_checkpointed",
      }, {
        durationMs: 1,
        approved: true,
        requiresApproval: true,
        category: "search",
        executionMode: "write",
        sessionId,
      }),
    });

    expect(checkpoint.stepCheckpoints).toEqual([{
      stepId: "create_search",
      toolId: "search.create",
      ok: true,
      resultStatus: "ok",
      errorCode: null,
      data: {
        jobId: "search_11111111-1111-4111-8111-111111111111",
        status: "queued",
        name: "bounded test",
      },
      checkpointedAt: expect.any(String),
    }]);
    expect(readApprovalExecutionReceipt({ sessionId, approvalId })?.stepCheckpoints).toEqual(
      checkpoint.stepCheckpoints,
    );
    const persisted = fs.readFileSync(
      path.join(tmpRoot, `${sessionId}__${approvalId}.json`),
      "utf8",
    );
    expect(persisted).not.toContain("must_not_be_checkpointed");
  });

  it("finalization cannot erase identifiers or executed tools already checkpointed", () => {
    const approvalId = "pa_finalize_checkpointed";
    const sessionId = "sess_finalize_checkpointed";
    const planId = "plan_finalize_checkpointed";
    claimApprovalExecution({ approvalId, sessionId, planId });
    recordApprovalExecutionStep({
      approvalId,
      sessionId,
      planId,
      stepId: "create_search",
      toolId: "search.create",
      result: okResult("search.create", {
        jobId: "search_checkpointed_001",
        status: "queued",
      }, {
        durationMs: 1,
        approved: true,
        requiresApproval: true,
        category: "search",
        executionMode: "write",
        sessionId,
      }),
    });

    const finalized = writeApprovalExecutionReceipt({
      approvalId,
      sessionId,
      planId,
      ok: false,
      jobId: null,
      runId: null,
      paperSessionId: null,
      summaryKo: "후속 단계가 완료되지 않았습니다.",
      executedAt: new Date().toISOString(),
      stepToolIds: [],
    });

    expect(finalized.inFlight).toBe(false);
    expect(finalized.jobId).toBe("search_checkpointed_001");
    expect(finalized.stepToolIds).toContain("search.create");
    expect(finalized.stepCheckpoints?.map((step) => step.stepId)).toEqual(["create_search"]);
  });

  it("merges a stale finalization snapshot without erasing newer step evidence", () => {
    const approvalId = "pa_stale_finalize_checkpoint";
    const sessionId = "sess_stale_finalize_checkpoint";
    const planId = "plan_stale_finalize_checkpoint";
    claimApprovalExecution({ approvalId, sessionId, planId });
    const create = recordApprovalExecutionStep({
      approvalId,
      sessionId,
      planId,
      stepId: "create_search",
      toolId: "search.create",
      result: okResult("search.create", { jobId: "search_stale_checkpoint_001", status: "queued" }, {
        durationMs: 1,
        approved: true,
        requiresApproval: true,
        category: "search",
        executionMode: "write",
        sessionId,
      }),
    });
    const staleSnapshot = readApprovalExecutionReceipt({ sessionId, approvalId })!;
    expect(staleSnapshot.stepCheckpoints).toHaveLength(1);
    recordApprovalExecutionStep({
      approvalId,
      sessionId,
      planId,
      stepId: "start_search",
      toolId: "search.start",
      result: okResult("search.start", { jobId: "search_stale_checkpoint_001", status: "running" }, {
        durationMs: 1,
        approved: true,
        requiresApproval: true,
        category: "search",
        executionMode: "write",
        sessionId,
      }),
    });

    const finalized = writeApprovalExecutionReceipt({
      ...staleSnapshot,
      ok: true,
      jobId: "search_stale_checkpoint_001",
      summaryKo: "복구된 승인 실행",
      executedAt: new Date().toISOString(),
      stepToolIds: ["search.create", "search.start"],
      inFlight: false,
    });

    expect(finalized.stepCheckpoints?.map((step) => step.stepId)).toEqual([
      "create_search",
      "start_search",
    ]);
    expect(finalized.stepCheckpoints?.map((step) => step.toolId)).toEqual([
      "search.create",
      "search.start",
    ]);
    expect(create.stepCheckpoints).toHaveLength(1);
    expect(() => writeApprovalExecutionReceipt({
      ...staleSnapshot,
      stepCheckpoints: staleSnapshot.stepCheckpoints?.map((checkpoint) => ({
        ...checkpoint,
        data: { ...checkpoint.data, jobId: "search_conflicting_checkpoint" },
      })),
      ok: true,
      summaryKo: "충돌하는 오래된 증거",
      executedAt: new Date().toISOString(),
      inFlight: false,
    })).toThrow("APPROVAL_RECEIPT_CHECKPOINT_CONFLICT");
  });

  it("repeated approval after provider-fallback style empty approve executes nothing via ledger", () => {
    const approvalId = "pa_fallback";
    const sessionId = "sess_b";
    writeApprovalExecutionReceipt({
      approvalId,
      sessionId,
      planId: null,
      ok: true,
      jobId: "job_r",
      runId: null,
      paperSessionId: null,
      summaryKo: "이미 실행됨",
      executedAt: new Date().toISOString(),
      stepToolIds: ["search.create"],
    });
    const again = isApprovalAlreadyExecuted({ sessionId, approvalId });
    expect(again).not.toBeNull();
    expect(again?.jobId).toBe("job_r");
    // No second claim/write path — product must short-circuit before tools.
    const claim = claimApprovalExecution({
      approvalId,
      sessionId,
      planId: null,
    });
    expect(claim.claimed).toBe(false);
  });

  it("repeated approval after refresh / stale tab uses same session+approval identity", () => {
    const approvalId = "pa_stale_tab";
    const sessionId = "sess_stale";
    writeApprovalExecutionReceipt({
      approvalId,
      sessionId,
      planId: null,
      ok: true,
      jobId: "job_stale",
      runId: null,
      paperSessionId: null,
      summaryKo: "완료",
      executedAt: new Date().toISOString(),
      stepToolIds: ["search.cancel", "search.create", "search.start"],
    });
    // Fresh browser tab would re-send same sessionId + approvalId.
    expect(
      isApprovalAlreadyExecuted({ sessionId, approvalId })?.jobId,
    ).toBe("job_stale");
    expect(
      isApprovalAlreadyExecuted({ sessionId: "other", approvalId }),
    ).toBeNull();
  });

  it("concurrent duplicate approval claims execute once", () => {
    const approvalId = "pa_concurrent";
    const sessionId = "sess_c";
    const a = claimApprovalExecution({ approvalId, sessionId, planId: null });
    const b = claimApprovalExecution({ approvalId, sessionId, planId: null });
    expect(a.claimed).toBe(true);
    expect(b.claimed).toBe(false);
    writeApprovalExecutionReceipt({
      approvalId,
      sessionId,
      planId: null,
      ok: true,
      jobId: "job_once",
      runId: null,
      paperSessionId: null,
      summaryKo: "once",
      executedAt: new Date().toISOString(),
      stepToolIds: ["search.create"],
    });
    if (!b.claimed) {
      // Loser may see in-flight then finalized; finalize overwrites.
      const final = isApprovalAlreadyExecuted({ sessionId, approvalId });
      expect(final?.jobId).toBe("job_once");
      expect(final?.inFlight).toBe(false);
    }
  });

  it("approval execution path skips provider (zero provider calls)", async () => {
    const { callReasoningProvider } = await import(
      "../src/lib/rextora/agent/v2/reasoning/reasoningProvider"
    );
    vi.mocked(callReasoningProvider).mockClear();
    const input = buildReasoningInput({
      query: "진행해",
      sessionId: "s_zero_provider",
      intentType: "approve_pending",
      goal: "approve",
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
    });
    const result = await runReasoningEngine(input, { skipProvider: true });
    expect(callReasoningProvider).not.toHaveBeenCalled();
    expect(result.artifact.provider).toBe("local");
  });

  it("stale approval cannot reappear once receipt exists (immutable terminal)", () => {
    const approvalId = "pa_terminal";
    const sessionId = "sess_t";
    writeApprovalExecutionReceipt({
      approvalId,
      sessionId,
      planId: null,
      ok: true,
      jobId: "job_t",
      runId: null,
      paperSessionId: null,
      summaryKo: "terminal",
      executedAt: new Date().toISOString(),
      stepToolIds: ["search.create"],
    });
    // Overwrite attempt returns finalized content (write replaces, but product
    // claim path prevents re-execution). Receipt remains present.
    writeApprovalExecutionReceipt({
      approvalId,
      sessionId,
      planId: null,
      ok: true,
      jobId: "job_t",
      runId: null,
      paperSessionId: null,
      summaryKo: "terminal-again",
      executedAt: new Date().toISOString(),
      stepToolIds: ["search.create"],
    });
    expect(isApprovalAlreadyExecuted({ sessionId, approvalId })).not.toBeNull();
    expect(claimApprovalExecution({ approvalId, sessionId, planId: null }).claimed).toBe(
      false,
    );
  });

  it("Search cancel-replace plan creates exactly one replacement chain", () => {
    const { draft } = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "1h",
    });
    const steps = buildCancelReplacePlan("job_old_exact", draft);
    const cancels = steps.filter((s) => s.toolId === "search.cancel");
    const creates = steps.filter((s) => s.toolId === "search.create");
    const starts = steps.filter((s) => s.toolId === "search.start");
    expect(cancels).toHaveLength(1);
    expect(creates).toHaveLength(1);
    expect(starts).toHaveLength(1);
    expect(cancels[0]?.arguments.jobId).toBe("job_old_exact");
  });
});
