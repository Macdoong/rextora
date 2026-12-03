import { expect, test } from "@playwright/test";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { defaultDefinition } from "../../src/lib/rextora/strategy/definition/validator";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

test("AI Desk approval runs the canonical saved Backtest without exchange execution", async ({ page }) => {
  test.setTimeout(150_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  const paperOrdersBefore = snapshotPaperOrderLedger(dataRoot);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const strategyName = "[격리 E2E] AI Desk canonical Backtest";
  const definition = defaultDefinition({
    strategyId: "pending",
    strategyName,
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  const strategyResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "create",
      name: strategyName,
      strategyType: "condition_builder",
      timeframe: "15m",
      definition,
    },
    headers: { Origin: origin },
  });
  expect(strategyResponse.ok(), await strategyResponse.text()).toBe(true);
  const strategyEnvelope = await strategyResponse.json() as {
    data?: { id?: string; ownerUserId?: string; strategyHash?: string };
  };
  const strategy = strategyEnvelope.data;
  expect(strategy?.id).toBeTruthy();
  expect(strategy?.ownerUserId).toBe(ownerUserId);
  expect(strategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);

  const clientSessionId = `agent_backtest_${Math.random().toString(36).slice(2, 14)}`;
  const sessionPatch = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId: clientSessionId,
      updatedAt: new Date().toISOString(),
      entityMemory: {
        ...emptyEntityMemory(),
        strategyId: strategy!.id,
        strategyLabel: strategyName,
        symbol: "BTCUSDT",
        timeframe: "15m",
      },
    },
  });
  expect(sessionPatch.ok(), await sessionPatch.text()).toBe(true);

  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
    key: "rextora.agent.v2.sessionId",
    value: clientSessionId,
  });
  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  const query = "선택된 전략으로 백테스트 실행해줘";
  await input.fill(query);
  const planResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === query,
  );
  await workspace.getByTestId("agent-input-send").click();
  const planResponse = await planResponsePromise;
  const planText = await planResponse.text();
  expect(planResponse.ok(), planText).toBe(true);
  const planBody = JSON.parse(planText) as {
    conversationRoute?: { mode?: string; requestedReadTools?: string[]; requestedWriteTools?: string[] };
  };
  expect(planBody.conversationRoute).toMatchObject({
    mode: "PLAN_AND_APPROVE",
    requestedWriteTools: ["backtest.run"],
  });

  const turn = workspace.locator('[data-testid="agent-message-turn"]').last();
  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  await expect(approval).toContainText(strategyName);
  await expect(approval).toContainText("15분봉");
  await expect(turn.getByTestId("agent-execution-result")).toHaveCount(0);
  const approve = approval.getByTestId("agent-approval-approve");
  await expect(approve).toBeEnabled();
  const executionResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await approve.click();
  const executionResponse = await executionResponsePromise;
  const executionText = await executionResponse.text();
  expect(executionResponse.ok(), executionText).toBe(true);
  const executionBody = JSON.parse(executionText) as {
    executionResult?: { executionStatus?: string; runId?: string; resultReference?: string | null };
  };
  const runId = executionBody.executionResult?.runId;
  expect(runId).toBeTruthy();
  expect(executionBody.executionResult).toMatchObject({
    executionStatus: "succeeded",
  });
  // The V2 tool-plan receipt exposes the canonical runId directly; the
  // Backtest record below is the authoritative persisted result reference.
  expect(executionBody.executionResult?.resultReference).toBeNull();
  await expect(turn.getByTestId("agent-execution-result")).toBeVisible({ timeout: 30_000 });

  const savedResponse = await page.request.get(
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(runId!)}`,
  );
  expect(savedResponse.ok(), await savedResponse.text()).toBe(true);
  const savedEnvelope = await savedResponse.json() as {
    data?: {
      id?: string;
      ownerUserId?: string;
      strategyId?: string;
      strategyHash?: string;
      status?: string;
      sourceType?: string;
      config?: { dataMode?: string; strategyId?: string };
      report?: {
        dataSource?: string;
        candleCount?: number;
        actualFirstCandleTime?: string | null;
        actualLastCandleTime?: string | null;
      };
    };
  };
  expect(savedEnvelope.data).toMatchObject({
    id: runId,
    ownerUserId,
    strategyId: strategy!.id,
    strategyHash: strategy!.strategyHash,
    status: "completed",
    sourceType: "user_backtest_run",
    config: { dataMode: "binance", strategyId: strategy!.id },
    report: { dataSource: "binance" },
  });
  expect(savedEnvelope.data?.report?.candleCount).toBeGreaterThan(0);
  expect(savedEnvelope.data?.report?.actualFirstCandleTime).toBeTruthy();
  expect(savedEnvelope.data?.report?.actualLastCandleTime).toBeTruthy();
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);

  const sessionRead = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`,
  );
  expect(sessionRead.ok(), await sessionRead.text()).toBe(true);
  const sessionEnvelope = await sessionRead.json() as {
    session?: {
      lastExecution?: { runId?: string | null; executionStatus?: string } | null;
      conversationTurns?: Array<{ response?: { executionResult?: { runId?: string | null } | null } }>;
    };
  };
  expect(sessionEnvelope.session?.lastExecution).toMatchObject({
    runId,
    executionStatus: "succeeded",
  });
  expect(sessionEnvelope.session?.conversationTurns?.some(
    (turn) => turn.response?.executionResult?.runId === runId,
  )).toBe(true);
  await page.reload();
  const reloadedWorkspace = page.getByTestId("dashboard-agent-workspace");
  await expect(reloadedWorkspace).toBeVisible();
  await expect(reloadedWorkspace.getByTestId("agent-execution-result")).toHaveCount(1);

  const reportQuestion = "방금 백테스트 결과의 저장된 근거와 핵심 지표를 알려줘";
  const reportInput = reloadedWorkspace.getByTestId("agent-input-textarea");
  await expect(reportInput).toBeEnabled();
  await reportInput.fill(reportQuestion);
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuestion,
  );
  await reloadedWorkspace.getByTestId("agent-input-send").click();
  const reportResponse = await reportResponsePromise;
  const reportText = await reportResponse.text();
  expect(reportResponse.ok(), reportText).toBe(true);
  const reportBody = JSON.parse(reportText) as {
    conversationRoute?: { mode?: string; requestedReadTools?: string[]; requestedWriteTools?: string[] };
    scope?: { runId?: string | null };
  };
  expect(reportBody.conversationRoute).toMatchObject({
    mode: "READ_AND_ANSWER",
    requestedReadTools: expect.arrayContaining(["backtest.detail"]),
    requestedWriteTools: [],
  });
  expect(reportBody.scope?.runId).toBe(runId);
});
