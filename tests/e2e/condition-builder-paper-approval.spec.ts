import path from "node:path";
import { expect, test } from "@playwright/test";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { createStrategy } from "../../src/lib/rextora/strategy/strategyStore";
import { buildPatternSearchDefinition } from "../../src/lib/rextora/strategySearch/patternEventSequence";
import { ORDER_BLOCK_BASE_PARAMS } from "../../src/lib/rextora/strategySearch/patternSearchSpaces";
import { ENGINE_COST_MODEL_EVENT_SEQUENCE_V1 } from "../../src/lib/rextora/strategySearch/researchEvaluationIdentity";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk separately approves Paper preparation and execution for an event-sequence strategy", async ({ page }) => {
  test.setTimeout(120_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  process.env.REXTORA_DATA_DIR = dataRoot;
  process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
  process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(dataRoot, "paper-sessions");

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const strategyName = "[격리 E2E] 오더블럭 Event Sequence Paper";
  const definition = buildPatternSearchDefinition({
    candidateId: "isolated_event_sequence_paper",
    strategyName,
    timeframe: "15m",
    symbols: ["BTCUSDT"],
    params: { ...ORDER_BLOCK_BASE_PARAMS },
    family: "order_block",
  });
  expect(definition?.eventSequence).toBeTruthy();
  definition!.metadata = {
    ...definition!.metadata,
    engineCostModel: ENGINE_COST_MODEL_EVENT_SEQUENCE_V1,
  };
  const strategy = createStrategy({
    name: strategyName,
    ownerUserId,
    strategyType: "condition_builder",
    definition: definition!,
  });

  const agentSessionId = `agent_event_paper_${Math.random().toString(36).slice(2, 12)}`;
  const patch = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId: agentSessionId,
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
      entityMemory: {
        ...emptyEntityMemory(),
        strategyId: strategy.id,
        strategyLabel: strategy.name,
        symbol: "BTCUSDT",
        timeframe: "15m",
      },
    },
  });
  expect(patch.ok(), await patch.text()).toBe(true);
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
    key: "rextora.agent.v2.sessionId",
    value: agentSessionId,
  });

  let paperSessionId: string | null = null;
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/dashboard");
    await page.getByTestId("global-agent-fab").click();
    const drawer = page.getByTestId("global-agent-drawer");
    const input = drawer.getByTestId("agent-input-textarea");
    const prepareQuery = "현재 선택한 전략으로 모의매매 계획 준비해";
    await input.fill(prepareQuery);
    const proposalResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === prepareQuery,
    );
    await drawer.getByTestId("agent-input-send").click();
    const proposalResponse = await proposalResponsePromise;
    expect(proposalResponse.ok(), await proposalResponse.text()).toBe(true);
    const proposalBody = await proposalResponse.json() as {
      conversationRoute?: { mode?: string; requestedWriteTools?: string[]; requiresApproval?: boolean };
    };
    expect(proposalBody.conversationRoute).toMatchObject({
      mode: "PLAN_AND_APPROVE",
      requestedWriteTools: ["paper.prepare"],
      requiresApproval: true,
    });

    const approval = drawer.getByTestId("agent-approval-center");
    await expect(approval).toBeVisible();
    await expect(approval.getByTestId("agent-approval-policy")).toContainText(
      "실제 Paper 시작에는 별도 승인이 필요합니다",
    );
    const prepareExecutionPromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === "진행해",
    );
    await approval.getByTestId("agent-approval-approve").click();
    const prepareExecution = await prepareExecutionPromise;
    const prepareExecutionText = await prepareExecution.text();
    expect(prepareExecution.ok(), prepareExecutionText).toBe(true);
    const prepareExecutionBody = JSON.parse(prepareExecutionText) as {
      entityMemory?: { paperSessionId?: string | null };
    };
    paperSessionId = prepareExecutionBody.entityMemory?.paperSessionId ?? null;
    expect(paperSessionId).toBeTruthy();

    const pendingResponse = await page.request.get(`${origin}/api/rextora/paper/session`);
    expect(pendingResponse.ok(), await pendingResponse.text()).toBe(true);
    const pendingBody = await pendingResponse.json() as {
      data?: { active?: { id?: string; strategyId?: string; ownerUserId?: string; status?: string; exchangeCalled?: boolean } };
    };
    const pending = pendingBody.data?.active;
    expect(pending).toMatchObject({
      strategyId: strategy.id,
      ownerUserId,
      status: "pending_approval",
      exchangeCalled: false,
    });
    expect(pending?.id).toBe(paperSessionId);
    expect(paperSessionId).toBeTruthy();

    await page.goto(`/paper-trading?sessionId=${encodeURIComponent(paperSessionId!)}`);
    await expect(page.getByTestId("paper-start")).toBeVisible();
    await expect(page.getByTestId("paper-approval-pending-copy")).toBeVisible();
    const startResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith(`/api/rextora/paper/session/${paperSessionId}`) &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.action === "approve",
    );
    await page.getByTestId("paper-start").click();
    const startResponse = await startResponsePromise;
    expect(startResponse.ok(), await startResponse.text()).toBe(true);
    expect(startResponse.request().postDataJSON()?.idempotencyKey).toMatch(/^paper-ui-/);
    const startBody = await startResponse.json() as {
      data?: { session?: { id?: string; strategyId?: string; status?: string; exchangeCalled?: boolean; eventSequenceCostModel?: string | null } };
    };
    expect(startBody.data?.session).toMatchObject({
      id: paperSessionId,
      strategyId: strategy.id,
      status: "active",
      exchangeCalled: false,
      eventSequenceCostModel: ENGINE_COST_MODEL_EVENT_SEQUENCE_V1,
    });

    const runtimeResponse = await page.request.get(`${origin}/api/rextora/bot/status`);
    expect(runtimeResponse.ok(), await runtimeResponse.text()).toBe(true);
    expect((await runtimeResponse.json()).data).toMatchObject({
      runtime: { running: true, mode: "PAPER" },
      bot: { running: true, mode: "PAPER" },
    });

    await expect.poll(async () => {
      const response = await page.request.get(
        `${origin}/api/rextora/paper/session/${encodeURIComponent(paperSessionId!)}`,
      );
      if (!response.ok()) return null;
      const body = await response.json() as {
        data?: { session?: { status?: string; exchangeCalled?: boolean; eventSequenceCostModel?: string | null; evaluationTrackingStartedAt?: string | null; evaluationCount?: number; evaluationCursors?: Array<{ marketDataSource?: string }> } };
      };
      return body.data?.session ?? null;
    }, { timeout: 45_000, intervals: [500, 1_000, 2_000] }).toMatchObject({
      status: "active",
      exchangeCalled: false,
      eventSequenceCostModel: ENGINE_COST_MODEL_EVENT_SEQUENCE_V1,
      evaluationTrackingStartedAt: expect.any(String),
      evaluationCount: expect.any(Number),
      evaluationCursors: expect.arrayContaining([
        expect.objectContaining({ marketDataSource: "binance" }),
      ]),
    });

    await page.reload();
    await expect(page.getByTestId("paper-session-state-chip")).toHaveText("모의매매 실행 중");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    if (paperSessionId) {
      await page.request.post(
        `${origin}/api/rextora/paper/session/${encodeURIComponent(paperSessionId)}`,
        {
          data: { action: "stop", idempotencyKey: `event-sequence-paper-e2e-stop:${paperSessionId}` },
          headers: { Origin: origin },
        },
      ).catch(() => undefined);
    }
  }
});
