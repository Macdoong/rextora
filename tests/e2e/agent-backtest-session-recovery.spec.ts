import { expect, test } from "@playwright/test";
import path from "node:path";
import { getUserByUsername } from "../../src/lib/rextora/auth/userStore";
import { resolveOwnedAgentSessionId } from "../../src/lib/rextora/agent/v2/session/sessionPersistence";
import { createPlanV2, approvePlanV2 } from "../../src/lib/rextora/agent/v2/planner";
import { createTaskFromPlan } from "../../src/lib/rextora/agent/v2/orchestration/taskOrchestrator";
import { mutateTaskLedger } from "../../src/lib/rextora/agent/v2/tasks/taskStore";
import { readTaskLedger } from "../../src/lib/rextora/agent/v2/tasks/taskStore";
import { saveBacktestResult } from "../../src/lib/rextora/backtest/backtestStore";
import type { BacktestConfig, BacktestReport } from "../../src/lib/rextora/backtest/backtestTypes";
import { createStrategy } from "../../src/lib/rextora/strategy/strategyStore";
import { handleSearchCreate } from "../../src/lib/rextora/agent/v2/tools/execHandlers";
import { buildNewSearchPlan } from "../../src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { markSearchJobCompleted, markSearchJobRunning } from "../../src/lib/rextora/strategySearch/jobStore";
import { E2E_CEO_USERNAME, loginAsE2eCeo } from "./e2eAuth";

test("AI Desk restores an owner-scoped completed Backtest after browser reload", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot || dataRoot.includes(`${process.cwd()}/data/rextora`)) {
    throw new Error("AI Backtest recovery requires an isolated disposable E2E data root");
  }
  const owner = getUserByUsername(E2E_CEO_USERNAME);
  if (!owner) throw new Error("The disposable E2E owner account was not seeded");

  const clientSessionId = `agent_backtest_reload_${Math.random().toString(36).slice(2, 9)}`;
  const sessionId = resolveOwnedAgentSessionId(clientSessionId, owner.userId);
  const strategy = createStrategy({
    name: "Disposable AI Backtest recovery fixture",
    ownerUserId: owner.userId,
  });
  const backtest = saveBacktestResult({
    config: {
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0,
      costStressMultipliers: [1],
      costGuardK: 3,
      dataMode: "synthetic-test",
    } as BacktestConfig,
    report: {
      strategyId: strategy.id,
      strategyHash: strategy.strategyHash,
      strategyName: strategy.name,
      symbol: "BTCUSDT",
      timeframe: "15m",
      fromDate: "2026-01-01",
      toDate: "2026-01-02",
      totalReturn: 0,
      mdd: 0,
      tradeCount: 0,
      winRate: 0,
      profitFactor: 0,
      endingBalance: 10_000,
      processedCandleCount: 0,
      candleCount: 0,
      dataSource: "synthetic-test",
    } as BacktestReport,
    trades: [],
    strategyId: strategy.id,
    strategyHash: strategy.strategyHash,
    sourceType: "user_backtest_run",
    status: "completed",
    ownerUserId: owner.userId,
  });
  const plan = approvePlanV2(createPlanV2({
    sessionId,
    goal: "Recover a completed Backtest in AI Desk",
    steps: [{
      stepId: "backtest",
      toolId: "backtest.run",
      arguments: { strategyId: strategy.id },
      dependsOn: [],
      requiresApproval: true,
    }],
  }));
  const task = createTaskFromPlan(plan, `backtest-recovery:${backtest.id}`).task;
  mutateTaskLedger(sessionId, (ledger) => ({
    ...ledger,
    tasks: ledger.tasks.map((candidate) => candidate.taskId === task.taskId
      ? {
          ...candidate,
          state: "executing" as const,
          engineRefs: { ...candidate.engineRefs, backtestRunId: backtest.id },
          steps: candidate.steps.map((step) => ({ ...step, status: "executing" as const })),
        }
      : candidate),
  }));

  await loginAsE2eCeo(page);
  await page.addInitScript((id) => {
    localStorage.setItem("rextora.agent.v2.sessionId", id);
  }, clientSessionId);
  await page.goto("/dashboard");
  await page.getByRole("button", { name: "AI 트레이딩 직원", exact: true }).click();
  const panel = page.getByTestId("global-agent-drawer").getByTestId("dashboard-agent-workspace");
  await expect(panel).toHaveAttribute("data-agent-session-hydrated", "true");
  await panel.getByTestId("agent-details-toggle").click();
  const workspace = panel.getByTestId("agent-workspace-panel");
  await expect(workspace.getByTestId("agent-task-summary"))
    .toContainText("완료된 결과를 분석할 준비가 됐습니다.");

  const recovered = await page.request.get(
    `/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`,
  );
  expect(recovered.ok()).toBe(true);
  const body = await recovered.json() as {
    session?: { taskQueueSummary?: { engineStatuses?: { backtest?: { id?: string; status?: string } } } };
  };
  expect(body.session?.taskQueueSummary?.engineStatuses?.backtest)
    .toMatchObject({ id: backtest.id, status: "completed" });

  await page.reload();
  await page.getByRole("button", { name: "AI 트레이딩 직원", exact: true }).click();
  const reloadedPanel = page.getByTestId("global-agent-drawer").getByTestId("dashboard-agent-workspace");
  await reloadedPanel.getByTestId("agent-details-toggle").click();
  await expect(reloadedPanel.getByTestId("agent-workspace-panel").getByTestId("agent-task-summary"))
    .toContainText("완료된 결과를 분석할 준비가 됐습니다.");
});

test("AI Desk recovers missing Search step receipts from the completed owner-scoped job", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot || dataRoot.includes(`${process.cwd()}/data/rextora`)) {
    throw new Error("AI Search recovery requires an isolated disposable E2E data root");
  }
  const owner = getUserByUsername(E2E_CEO_USERNAME);
  if (!owner) throw new Error("The disposable E2E owner account was not seeded");
  const searchRoot = path.join(dataRoot, "strategy-search");

  const clientSessionId = `agent_search_reload_${Math.random().toString(36).slice(2, 9)}`;
  const sessionId = resolveOwnedAgentSessionId(clientSessionId, owner.userId);
  const plan = approvePlanV2(createPlanV2({
    sessionId,
    goal: "Recover a completed Search in AI Desk",
    steps: [
      { stepId: "create_search", toolId: "search.create", arguments: {}, dependsOn: [], requiresApproval: true },
      { stepId: "start_search", toolId: "search.start", arguments: { jobId: "$create_search.jobId" }, dependsOn: ["create_search"], requiresApproval: true },
    ],
  }));
  const task = createTaskFromPlan(plan, `search-recovery:${clientSessionId}`).task;
  const { draft } = buildNewSearchPlan({ symbol: "BTCUSDT", timeframe: "15m" });
  const created = await handleSearchCreate({ createBody: draft.createBody }, {
    sessionId,
    userId: owner.userId,
    userRole: "ceo",
    approved: true,
    approvalId: `search-recovery-approval:${clientSessionId}`,
    lifecycleContext: null,
    entityMemory: null,
  }) as { jobId: string };
  markSearchJobRunning(created.jobId, { rootDir: searchRoot });
  markSearchJobCompleted(created.jobId, { rootDir: searchRoot });
  mutateTaskLedger(sessionId, (ledger) => ({
    ...ledger,
    tasks: ledger.tasks.map((candidate) => candidate.taskId === task.taskId
      ? {
          ...candidate,
          state: "executing" as const,
          engineRefs: { ...candidate.engineRefs, searchJobId: created.jobId },
        }
      : candidate),
  }));

  await loginAsE2eCeo(page);
  await page.addInitScript((id) => {
    localStorage.setItem("rextora.agent.v2.sessionId", id);
  }, clientSessionId);
  await page.goto("/ai-desk");
  const panel = page.getByTestId("dashboard-agent-workspace");
  await expect(panel).toHaveAttribute("data-agent-session-hydrated", "true");
  await panel.getByTestId("agent-details-toggle").click();
  const workspace = panel.getByTestId("agent-workspace-panel");
  await expect(workspace.getByTestId("agent-task-summary"))
    .toContainText("완료된 결과를 분석할 준비가 됐습니다.");
  // The owner-authorized canonical report is already part of the conversation
  // transcript; the workspace must not render a duplicate standalone card.
  const transcriptReport = panel.getByTestId("agent-research-report-summary");
  await expect(transcriptReport).toBeVisible();
  await expect(transcriptReport.getByTestId("agent-research-report-open-results"))
    .toHaveAttribute("href", `/results?jobId=${created.jobId}`);
  const engineSessionResponse = await page.request.get(
    `/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`,
  );
  expect(engineSessionResponse.ok()).toBe(true);
  const engineSessionBody = await engineSessionResponse.json() as {
    session?: { conversationTurns?: Array<{ response?: { scope?: { jobId?: string | null }; researchReport?: unknown } | null }> };
  };
  expect(engineSessionBody.session?.conversationTurns?.some((turn) =>
    turn.response?.scope?.jobId === created.jobId && turn.response.researchReport != null,
  )).toBe(true);
  await expect(workspace.locator(
    `[data-testid="agent-research-job-report"][data-job-id="${created.jobId}"]`,
  )).toHaveCount(0);
  await expect.poll(async () => {
    const response = await page.request.get(
      `/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`,
    );
    if (!response.ok()) return false;
    const body = await response.json() as {
      session?: { conversationTurns?: Array<{ response?: { scope?: { jobId?: string | null }; researchReport?: unknown } | null }> };
    };
    return body.session?.conversationTurns?.some((turn) =>
      turn.response?.scope?.jobId === created.jobId && turn.response.researchReport != null,
    ) ?? false;
  }).toBe(true);
  expect(readTaskLedger(sessionId).tasks.find((candidate) => candidate.taskId === task.taskId))
    .toMatchObject({
      state: "analyzing",
      engineRefs: { searchJobId: created.jobId },
      steps: [
        { stepId: "create_search", status: "completed", resultRef: created.jobId },
        { stepId: "start_search", status: "completed", resultRef: created.jobId },
      ],
    });

  await page.reload();
  const reloadedPanel = page.getByTestId("dashboard-agent-workspace");
  await expect(reloadedPanel).toHaveAttribute("data-agent-session-hydrated", "true");
  await reloadedPanel.getByTestId("agent-details-toggle").click();
  await expect(reloadedPanel.getByTestId("agent-workspace-panel").getByTestId("agent-task-summary"))
    .toContainText("완료된 결과를 분석할 준비가 됐습니다.");
  await expect(reloadedPanel.getByTestId("agent-research-report-summary"))
    .toBeVisible();
  await expect(reloadedPanel.locator(
    `[data-testid="agent-research-job-report"][data-job-id="${created.jobId}"]`,
  )).toHaveCount(0);
});
