import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { expect, test } from "@playwright/test";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { createTaskFromPlan } from "../../src/lib/rextora/agent/v2/orchestration";
import { resolveOwnedAgentSessionId } from "../../src/lib/rextora/agent/v2/session/sessionPersistence";
import { approvalStepIdempotencyKey } from "../../src/lib/rextora/agent/v2/reasoning/reasoningExecution";
import { claimApprovalExecution, readApprovalExecutionReceipt } from "../../src/lib/rextora/agent/v2/approval/approvalExecutionStore";
import { createToolContext } from "../../src/lib/rextora/agent/v2/tools/toolContext";
import { getToolById } from "../../src/lib/rextora/agent/v2/tools/registry";
import { createPlanV2, savePlanV2 } from "../../src/lib/rextora/agent/v2/planner";
import { createStrategy } from "../../src/lib/rextora/strategy/strategyStore";
import { getPaperSession, listPaperSessions, stopPaperSession } from "../../src/lib/rextora/paper/paperSessionStore";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

async function reservePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not reserve a local Next port.");
  const { port } = address;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

test("an interrupted Agent Paper prepare approval reconciles from a fresh Next process", async ({ page }) => {
  test.setTimeout(150_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  const strategyRoot = path.join(dataRoot, "strategies");
  const paperRoot = path.join(dataRoot, "paper-sessions");
  process.env.REXTORA_DATA_DIR = path.resolve(dataRoot);
  process.env.REXTORA_STRATEGIES_DIR = strategyRoot;
  process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;

  const baseOrigin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${baseOrigin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: baseOrigin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();
  const ordersBefore = snapshotPaperOrderLedger(dataRoot);

  const strategy = createStrategy({
    name: "[E2E] Paper approval receipt restart fixture",
    ownerUserId,
    strategyType: "safe_params",
  });
  const clientSessionId = `agent_paper_recovery_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const ownerSessionId = resolveOwnedAgentSessionId(clientSessionId, ownerUserId!);
  const approvalId = `pa_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const step = {
    stepId: "prepare_paper",
    toolId: "paper.prepare",
    arguments: { strategyId: strategy.id, strategyHash: strategy.strategyHash },
    dependsOn: [] as string[],
    requiresApproval: true,
  };
  const draft = createPlanV2({
    sessionId: ownerSessionId,
    goal: "Recover the exact owner-approved Paper preparation",
    steps: [step],
  });
  const plan = { ...draft, status: "awaiting_approval" as const, approvalId };
  savePlanV2(plan);
  createTaskFromPlan(plan, `paper-recovery-process-${strategy.id}`);
  const claim = claimApprovalExecution({ approvalId, sessionId: ownerSessionId, planId: plan.planId });
  expect(claim.claimed).toBe(true);
  if (!claim.claimed) throw new Error("Could not create an isolated in-flight approval receipt.");
  const inFlightReceipt = readApprovalExecutionReceipt({ sessionId: ownerSessionId, approvalId });
  expect(inFlightReceipt?.inFlight).toBe(true);
  if (!inFlightReceipt) throw new Error("In-flight Agent approval receipt is missing.");

  // Simulate process loss after Paper persistence but before the Agent step checkpoint.
  const prepareTool = getToolById("paper.prepare");
  if (!prepareTool) throw new Error("paper.prepare is not registered.");
  const prepared = await prepareTool.handler(step.arguments, createToolContext({
    sessionId: ownerSessionId,
    userId: ownerUserId!,
    userRole: "ceo",
    approved: true,
    approvalId,
    toolIdempotencyKey: approvalStepIdempotencyKey({ sessionId: ownerSessionId, approvalId }, step),
  })) as { sessionId?: string; strategyId?: string; status?: string; exchangeCalled?: boolean; executorStarted?: boolean };
  expect(prepared).toMatchObject({
    strategyId: strategy.id,
    status: "pending_approval",
    exchangeCalled: false,
    executorStarted: false,
  });
  expect(prepared.sessionId).toBeTruthy();
  expect(readApprovalExecutionReceipt({ sessionId: ownerSessionId, approvalId })?.stepCheckpoints).toBeUndefined();
  expect(listPaperSessions().map((session) => session.id)).toEqual([prepared.sessionId]);

  const toolPlan = [{
    ...step,
    purpose: "Prepare paper session",
    expectedResult: "Prepared session awaiting separate approval",
    executionOrder: 1,
    onFailure: "abort" as const,
    status: "pending" as const,
  }];
  const action = {
    actionId: approvalId,
    actionType: "open_paper_approval" as const,
    summary: "모의매매 준비 승인 복구",
    reason: "격리 프로세스 재시작 회귀",
    targetRoute: "/paper-trading",
    strategyId: strategy.id,
    jobId: null,
    runId: null,
    symbol: null,
    timeframe: null,
    parameters: { planId: plan.planId, requestHash: plan.meaningfulHash, toolPlan },
    requiresApproval: true,
    riskLevel: "medium" as const,
    blockedReason: null,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };

  const port = await reservePort();
  const freshOrigin = `http://127.0.0.1:${port}`;
  const nextBin = path.join(process.cwd(), "node_modules/next/dist/bin/next");
  const freshNext: ChildProcess = spawn(process.execPath, [nextBin, "start", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: "production",
      AGENT_V2_REASONING_ENABLED: "1",
      OPENAI_API_KEY: "",
      GEMINI_API_KEY: "",
      GOOGLE_API_KEY: "",
      REXTORA_DATA_DIR: path.resolve(dataRoot),
      REXTORA_STRATEGIES_DIR: strategyRoot,
      REXTORA_PAPER_SESSIONS_DIR: paperRoot,
      REXTORA_STRATEGY_SEARCH_DIR: path.join(dataRoot, "strategy-search"),
      REXTORA_ORPHAN_AUTO_RESUME_LIMIT: "0",
      REXTORA_E2E_DATA_ROOT_CLEANUP_TOKEN: "",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let serverErrors = "";
  freshNext.stderr?.on("data", (chunk: Buffer) => { serverErrors += chunk.toString(); });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (freshNext.exitCode !== null) throw new Error(`Fresh Next process exited early: ${serverErrors}`);
      try {
        const response = await page.request.get(`${freshOrigin}/healthz`, { timeout: 2_000 });
        if (response.ok()) { ready = true; break; }
      } catch { /* Wait for the new process to bind its local port. */ }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    expect(ready, `Fresh Next process did not start: ${serverErrors}`).toBe(true);

    const retry = await page.request.post(`${freshOrigin}/api/rextora/agent`, {
      data: {
        query: "진행해",
        sessionId: clientSessionId,
        turnId: `paper-approval-retry-${Date.now()}`,
        requestAttemptId: "fresh-process-paper-approval-retry",
        pendingApprovals: [action],
        pendingProposedAction: action,
        entityMemory: { ...emptyEntityMemory(), pendingProposedAction: action },
        history: [],
      },
      headers: { Origin: freshOrigin },
      timeout: 30_000,
    });
    const retryText = await retry.text();
    expect(retry.ok(), retryText).toBe(true);
    const retryBody = JSON.parse(retryText) as {
      entityMemory?: { paperSessionId?: string | null };
      facts?: Array<{ value?: string }>;
    };
    expect(retryBody.entityMemory?.paperSessionId).toBe(prepared.sessionId);
    expect(retryBody.facts?.some((fact) => fact.value === "skipped_idempotent")).toBe(true);
    expect(readApprovalExecutionReceipt({ sessionId: ownerSessionId, approvalId })).toMatchObject({
      inFlight: false,
      ok: true,
      paperSessionId: prepared.sessionId,
      stepToolIds: ["paper.prepare"],
    });
    expect(listPaperSessions().map((session) => session.id)).toEqual([prepared.sessionId]);
    expect(getPaperSession(prepared.sessionId!)?.ownerUserId).toBe(ownerUserId);
    expect(getPaperSession(prepared.sessionId!)?.strategyHash).toBe(strategy.strategyHash);
    expect(getPaperSession(prepared.sessionId!)?.status).toBe("pending_approval");
    expect(getPaperSession(prepared.sessionId!)?.exchangeCalled).toBe(false);
    expect(snapshotPaperOrderLedger(dataRoot)).toEqual(ordersBefore);

    await page.goto(`${freshOrigin}/paper-trading?sessionId=${encodeURIComponent(prepared.sessionId!)}`);
    await expect(page.getByTestId("paper-approval-pending-copy")).toBeVisible();
    await expect(page.getByTestId("paper-start")).toBeVisible();
  } finally {
    if (freshNext.exitCode === null && freshNext.signalCode === null) {
      freshNext.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        if (freshNext.exitCode !== null || freshNext.signalCode !== null) return resolve();
        const timeout = setTimeout(resolve, 5_000);
        freshNext.once("close", () => { clearTimeout(timeout); resolve(); });
      });
    }
    const remaining = prepared.sessionId ? getPaperSession(prepared.sessionId) : null;
    if (remaining && remaining.status !== "stopped" && remaining.status !== "failed") {
      stopPaperSession(remaining.id, { rootDir: paperRoot }, "isolated_approval_recovery_cleanup");
    }
  }
});
