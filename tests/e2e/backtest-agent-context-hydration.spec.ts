import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk receives the explicit Backtest strategy while the strategy list is still hydrating", async ({ page }) => {
  test.setTimeout(30_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  const create = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "create",
      name: "[E2E] Backtest context hydration",
      strategyType: "condition_builder",
      timeframe: "15m",
    },
    headers: { Origin: origin },
  });
  expect(create.ok(), await create.text()).toBe(true);
  const created = await create.json() as { data?: { id?: string } };
  const strategyId = created.data?.id;
  expect(strategyId).toBeTruthy();

  let releaseStrategyList!: () => void;
  const strategyListGate = new Promise<void>((resolve) => {
    releaseStrategyList = resolve;
  });
  let strategyListRequestStarted = false;
  await page.route("**/api/rextora/strategies", async (route) => {
    if (route.request().method() === "GET") {
      strategyListRequestStarted = true;
      await strategyListGate;
    }
    await route.continue();
  });

  try {
    await page.goto(
      `/backtest?strategyId=${encodeURIComponent(strategyId!)}&symbol=BTCUSDT&timeframe=15m`,
    );
    await expect.poll(() => strategyListRequestStarted).toBe(true);
    await expect(page.getByTestId("agent-context-strip"))
      .toHaveAttribute("data-context-source", "backtest");

    await page.getByTestId("agent-context-strip-open").click();
    const workspace = page.getByTestId("global-agent-drawer")
      .getByTestId("dashboard-agent-workspace");
    await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");

    const query = "최근 백테스트 결과를 보여줘";
    const requestPromise = page.waitForRequest((request) =>
      request.url().endsWith("/api/rextora/agent") &&
      request.method() === "POST" &&
      request.postDataJSON()?.query === query,
    );
    const responsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === query,
    );
    await workspace.getByTestId("agent-input-textarea").fill(query);
    await workspace.getByTestId("agent-input-send").click();

    const request = await requestPromise;
    expect(request.postDataJSON()?.context).toMatchObject({
      route: "/backtest",
      strategyId,
      runId: null,
      symbol: "BTCUSDT",
      timeframe: null,
    });
    const response = await responsePromise;
    const responseText = await response.text();
    expect(response.ok(), responseText).toBe(true);
    const body = JSON.parse(responseText) as {
      conversationRoute?: {
        requestedReadTools?: string[];
        requestedWriteTools?: string[];
      };
      proposedAction?: unknown;
      executionResult?: unknown;
    };
    expect(body.conversationRoute?.requestedReadTools).toContain("backtest.list");
    expect(body.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
    expect(body.proposedAction ?? null).toBeNull();
    expect(body.executionResult).toBeUndefined();

    releaseStrategyList();
    await expect(page.getByTestId("backtest-strategy-select")).toHaveValue(strategyId!);
    await expect(page.getByTestId("backtest-strategy-context")).toContainText(
      "[E2E] Backtest context hydration",
    );

    const hydratedQuery = "선택한 전략의 최근 백테스트 결과를 보여줘";
    const hydratedRequestPromise = page.waitForRequest((nextRequest) =>
      nextRequest.url().endsWith("/api/rextora/agent") &&
      nextRequest.method() === "POST" &&
      nextRequest.postDataJSON()?.query === hydratedQuery,
    );
    const hydratedResponsePromise = page.waitForResponse((nextResponse) =>
      nextResponse.url().endsWith("/api/rextora/agent") &&
      nextResponse.request().method() === "POST" &&
      nextResponse.request().postDataJSON()?.query === hydratedQuery,
    );
    await workspace.getByTestId("agent-input-textarea").fill(hydratedQuery);
    await workspace.getByTestId("agent-input-send").click();
    const hydratedRequest = await hydratedRequestPromise;
    expect(hydratedRequest.postDataJSON()?.context).toMatchObject({
      route: "/backtest",
      strategyId,
      runId: null,
      symbol: "BTCUSDT",
      timeframe: "15m",
    });
    const hydratedResponse = await hydratedResponsePromise;
    expect(hydratedResponse.ok(), await hydratedResponse.text()).toBe(true);
  } finally {
    releaseStrategyList();
  }
});
