import { expect, test } from "@playwright/test";
import { defaultDefinition } from "../../src/lib/rextora/strategy/definition/validator";
import type { CanonicalStrategyDefinition } from "../../src/lib/rextora/strategy/definition/types";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const INTERVAL_MS = 15 * 60_000;

test("a disabled Builder condition stays disabled and cannot create a canonical Backtest signal", async ({ page }) => {
  test.setTimeout(150_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const strategyName = `[E2E] disabled condition semantics ${Date.now()}`;
  const definition = defaultDefinition({
    strategyId: "pending",
    strategyName,
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  definition.entryConditions.long.operator = "OR";
  definition.entryConditions.long.children = [
    {
      id: "disabled-volume",
      type: "min_quote_volume",
      category: "filter",
      enabled: true,
      parameters: {},
      comparison: "true",
      value: 1,
      validationStatus: "ok",
      description: "disabled low-threshold volume",
    },
    {
      id: "missing-rank",
      type: "quote_volume_rank",
      category: "filter",
      enabled: true,
      parameters: {},
      comparison: "true",
      value: 10,
      validationStatus: "ok",
      description: "rank context unavailable in single-symbol Backtest",
    },
  ];
  definition.risk.maxHoldBars = 1;
  const createdResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name: strategyName, strategyType: "condition_builder", timeframe: "15m", definition },
    headers: { Origin: origin, "Idempotency-Key": crypto.randomUUID() },
  });
  expect(createdResponse.ok(), await createdResponse.text()).toBe(true);
  const created = await createdResponse.json() as { data?: { id?: string; ownerUserId?: string } };
  const strategyId = created.data?.id;
  expect(created.data?.ownerUserId).toBe(ownerUserId);
  expect(strategyId).toBeTruthy();
  if (!strategyId) throw new Error("isolated disabled-condition strategy was not created");

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder).toBeVisible();
  await builder.getByTestId(`strategy-row-${strategyId}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  const enabledControls = builder.getByRole("checkbox", { name: "사용" });
  await expect(enabledControls).toHaveCount(2);
  await expect(enabledControls.nth(0)).toBeChecked();
  await enabledControls.nth(0).uncheck();
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  await page.reload();
  const reloadedBuilder = page.getByTestId("strategy-builder");
  await reloadedBuilder.getByTestId("strategy-step-chip-0").click();
  await reloadedBuilder.getByTestId(`strategy-row-${strategyId}`).click();
  await reloadedBuilder.getByTestId("strategy-step-chip-1").click();
  const reloadedControls = reloadedBuilder.getByRole("checkbox", { name: "사용" });
  await expect(reloadedControls).toHaveCount(2);
  await expect(reloadedControls.nth(0)).not.toBeChecked();
  await expect(reloadedControls.nth(1)).toBeChecked();

  const strategyResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId)}`,
  );
  expect(strategyResponse.ok(), await strategyResponse.text()).toBe(true);
  const strategyBody = await strategyResponse.json() as {
    data?: { id?: string; ownerUserId?: string; strategyHash?: string; definition?: CanonicalStrategyDefinition };
  };
  const savedStrategy = strategyBody.data;
  expect(savedStrategy).toMatchObject({ id: strategyId, ownerUserId });
  expect(savedStrategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  expect(savedStrategy?.definition?.entryConditions.long).toMatchObject({
    operator: "OR",
    children: [
      { id: "disabled-volume", enabled: false },
      { id: "missing-rank", enabled: true },
    ],
  });

  const toOpenTime = Math.floor(Date.now() / INTERVAL_MS) * INTERVAL_MS - INTERVAL_MS;
  const backtestResponse = await page.request.post(`${origin}/api/rextora/backtest/run`, {
    data: {
      strategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: toOpenTime - 200 * INTERVAL_MS,
      toOpenTime,
      balance: 10_000,
      save: true,
    },
    headers: { Origin: origin },
  });
  const backtestText = await backtestResponse.text();
  expect(backtestResponse.ok(), backtestText).toBe(true);
  const backtestBody = JSON.parse(backtestText) as {
    data?: { saved?: { id?: string; strategyId?: string; strategyHash?: string; ownerUserId?: string } };
  };
  const runId = backtestBody.data?.saved?.id;
  expect(backtestBody.data?.saved).toMatchObject({
    strategyId,
    strategyHash: savedStrategy?.strategyHash,
    ownerUserId,
  });
  expect(runId).toBeTruthy();
  if (!runId) throw new Error("canonical Backtest result was not persisted");

  if(process.env.REXTORA_BENCHMARK_FOLDER==="v5-integration-02"){
    await page.goto(`/backtest?strategyId=${strategyId}&runId=${runId}&symbol=BTCUSDT&timeframe=15m`);
    await expect(page.getByTestId("backtest-review-workbench")).toBeVisible();
    await page.waitForTimeout(1200);
    for(const [width,height] of [[1440,900],[1920,1080],[390,844],[768,1024]]){
      await page.setViewportSize({width,height});
      await page.waitForTimeout(300);
      await page.screenshot({path:`test-results/v5-integration-02/saved-backtest-${width}x${height}.png`});
    }
  }
  const persistedResponse = await page.request.get(
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(runId)}`,
  );
  expect(persistedResponse.ok(), await persistedResponse.text()).toBe(true);
  const persistedBody = await persistedResponse.json() as {
    data?: {
      strategyId?: string;
      strategyHash?: string;
      ownerUserId?: string;
      trades?: unknown[];
      report?: { executionLimitations?: string[] };
    };
  };
  expect(persistedBody.data).toMatchObject({
    strategyId,
    strategyHash: savedStrategy?.strategyHash,
    ownerUserId,
    trades: [],
  });
  expect(persistedBody.data?.report?.executionLimitations).toContain(
    "거래대금 순위 조건에 필요한 동일 시점의 종목별 거래대금 순위 데이터가 없습니다.",
  );

  // A direct Builder link must not inherit another strategy's open run or market.
  await page.goto("/strategies?expert=1");
  const handoffBuilder = page.getByTestId("strategy-builder");
  await handoffBuilder.getByTestId("strategy-step-chip-0").click();
  await handoffBuilder.getByTestId(`strategy-row-${strategyId}`).click();
  await page.evaluate(() => {
    sessionStorage.setItem("rextora.backtest.viewState", JSON.stringify({
      strategyId: "another_strategy", symbol: "ETHUSDT", runId: "another_run",
    }));
  });
  await handoffBuilder.getByTestId("strategy-backtest-link").click();
  await expect(page.getByTestId("backtest-strategy-select")).toHaveValue(strategyId);
  await expect(page).toHaveURL((url) =>
    url.pathname === "/backtest" &&
    url.searchParams.get("strategyId") === strategyId &&
    url.searchParams.get("symbol") === "BTCUSDT" &&
    !url.searchParams.has("runId"),
  );
});
