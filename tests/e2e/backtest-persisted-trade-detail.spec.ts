import fs from "node:fs";
import { expect, test } from "@playwright/test";
import type { BacktestReport } from "../../src/lib/rextora/backtest/backtestTypes";
import { defaultDefinition } from "../../src/lib/rextora/strategy/definition/validator";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

test("a genuine persisted Backtest trade opens its exact customer detail and chart selection", async ({ page }) => {
  test.setTimeout(180_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const orderLedgerBefore = snapshotPaperOrderLedger(dataRoot);
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const name = "[E2E] persisted Backtest trade detail";
  const definition = defaultDefinition({ strategyId: "pending", strategyName: name, timeframe: "15m" });
  definition.entryConditions.long.children = [{
    id: "always-nonnegative-atr",
    type: "min_volatility",
    category: "filter",
    enabled: true,
    parameters: { min: 0 },
    comparison: "true",
    value: 0,
    validationStatus: "ok",
  }];
  definition.risk.maxHoldBars = 5;
  definition.shortEnabled = false;
  definition.execution.shortEnabled = false;

  const strategyResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name, strategyType: "condition_builder", timeframe: "15m", definition },
    headers: { Origin: origin },
  });
  expect(strategyResponse.ok(), await strategyResponse.text()).toBe(true);
  const strategyBody = await strategyResponse.json() as {
    data?: { id?: string; strategyHash?: string; ownerUserId?: string };
  };
  const strategy = strategyBody.data;
  expect(strategy?.id).toBeTruthy();
  expect(strategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  expect(strategy?.ownerUserId).toBe(ownerUserId);

  await page.goto(`/backtest?strategyId=${encodeURIComponent(strategy!.id!)}&symbol=BTCUSDT&timeframe=15m`);
  const endDate = new Date(Date.now() - 3 * 86_400_000);
  const startDate = new Date(endDate.getTime() - 6 * 86_400_000);
  await page.getByTestId("backtest-from").fill(startDate.toISOString().slice(0, 10));
  await page.getByTestId("backtest-to").fill(endDate.toISOString().slice(0, 10));

  const submissionPromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/backtest/run") && response.request().method() === "POST",
  );
  await page.getByTestId("backtest-run").click();
  const submission = await submissionPromise;
  const submissionText = await submission.text();
  expect(submission.status(), submissionText).toBe(202);
  const submissionBody = JSON.parse(submissionText) as {
    data?: { id?: string; statusUrl?: string };
  };
  expect(submissionBody.data?.statusUrl).toBeTruthy();

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}${submissionBody.data!.statusUrl!}`);
    const body = await response.json() as { data?: { status?: string } };
    return body.data?.status;
  }, { timeout: 100_000, intervals: [500, 1_000, 2_000] }).toBe("completed");
  const statusResponse = await page.request.get(`${origin}${submissionBody.data!.statusUrl!}`);
  const statusBody = await statusResponse.json() as { data?: { savedRunId?: string } };
  const runId = statusBody.data?.savedRunId;
  expect(runId).toBeTruthy();

  const savedResponse = await page.request.get(
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(runId!)}`,
  );
  expect(savedResponse.ok()).toBe(true);
  const savedBody = await savedResponse.json() as {
    data?: {
      id?: string;
      strategyId?: string;
      strategyHash?: string;
      ownerUserId?: string;
      report?: BacktestReport & { tradeEventTraces?: Array<{ tradeId?: string }> };
      trades?: Array<{ id?: string }>;
    };
  };
  expect(savedBody.data).toMatchObject({
    id: runId,
    strategyId: strategy!.id,
    strategyHash: strategy!.strategyHash,
    ownerUserId,
  });
  expect(savedBody.data?.report?.dataSource).toBe("binance");
  expect(savedBody.data?.report?.tradeCount).toBe(savedBody.data?.trades?.length);
  const savedTrade = savedBody.data?.trades?.[0];
  expect(savedTrade, "real historical Backtest should persist at least one trade for the always-true volatility floor").toBeTruthy();
  const tradeId = savedTrade!.id ?? savedBody.data?.report?.tradeEventTraces?.[0]?.tradeId;
  expect(tradeId).toBeTruthy();

  await page.goto(`/backtest?strategyId=${encodeURIComponent(strategy!.id!)}&symbol=BTCUSDT&timeframe=15m&runId=${encodeURIComponent(runId!)}&tradeId=${encodeURIComponent(tradeId)}`);
  await expect(page.getByTestId("backtest-kpi-grid")).toBeVisible();
  await expect(page.getByTestId("backtest-workspace-tab-price")).toBeVisible();
  await expect(page.getByTestId("chart-trade-link-status")).toContainText(tradeId);
  await expect(page.getByTestId("selected-trade-inspector")).toContainText(tradeId);
  await expect(page.getByTestId("selected-trade-inspector")).toContainText("거래 결과");
  await page.getByTestId("backtest-workspace-tab-trades").click();
  await expect(page.getByTestId("trade-table")).toBeVisible();
  await expect(page.locator(`[data-testid="trade-row"][data-trade-id="${tradeId}"]`)).toBeVisible();
  await page.getByTestId("backtest-workspace-tab-price").click();
  await expect(page.getByTestId("trade-marker").first()).toBeVisible();

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.addScriptTag({ content: fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8") });
  const scanWcag = async (surface: string) => {
    await page.evaluate(async () => {
      const finiteAnimations = document.getAnimations().filter((animation) =>
        animation.effect?.getTiming().iterations !== Infinity,
      );
      await Promise.all(finiteAnimations.map((animation) => animation.finished.catch(() => undefined)));
    });
    const results = await page.evaluate(async () => {
      const axe = (window as Window & {
        axe?: {
          run: (context: Document, options: unknown) => Promise<{
            violations: Array<{
              id: string;
              impact: string | null;
              nodes: Array<{ target: string[]; failureSummary?: string | null }>;
            }>;
          }>;
        };
      }).axe;
      if (!axe) throw new Error("axe did not initialize");
      return axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      });
    });
    expect(results.violations, `${surface}: ${JSON.stringify(results.violations)}`).toEqual([]);
  };

  await scanWcag("desktop saved result with selected trade");
  await page.getByTestId("backtest-workspace-tab-trades").click();
  await expect(page.getByTestId("trade-table")).toBeVisible();
  await scanWcag("desktop saved result trade list");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("backtest-kpi-grid")).toBeVisible();
  await expect(page.getByTestId("selected-trade-inspector")).toContainText(tradeId);
  await scanWcag("mobile saved result with selected trade");
  await page.getByRole("button", { name: "거래 상세 닫기" }).click();
  await expect(page.getByTestId("selected-trade-inspector")).toHaveCount(0);
  await page.getByTestId("backtest-workspace-tab-price").click();
  await expect(page.locator('[data-testid="backtest-analysis"] [data-chart-shell]').first()).toBeVisible();
  await scanWcag("mobile saved result chart");
  await page.getByTestId("backtest-workspace-tab-trades").click();
  await expect(page.getByTestId("trade-mobile-list")).toBeVisible();
  await scanWcag("mobile saved result trade list");
  await page.locator('[data-testid="trade-mobile-list"] button').filter({ hasText: tradeId }).click();
  await expect(page.getByTestId("selected-trade-inspector")).toContainText(tradeId);
  await scanWcag("mobile saved result selected trade detail");

  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(orderLedgerBefore);
});
