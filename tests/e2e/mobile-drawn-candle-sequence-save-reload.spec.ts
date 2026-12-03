import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { CandlePoint } from "../../src/lib/rextora/charts/types";
import type { CanonicalStrategyDefinition } from "../../src/lib/rextora/strategy/definition/types";
import { evaluateBuilderSignal } from "../../src/lib/rextora/strategy/conditions/evaluator";
import { todayCalendarUtc } from "../../src/lib/rextora/backtest/backtestDateRange";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});

test("390px real touchscreen draws, saves, reloads, and hands off a candle sequence", async ({ page }) => {
  test.setTimeout(180_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const ownerUserId = ((await login.json()) as { data?: { user?: { userId?: string } } })
    .data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const strategyName = `[E2E] mobile drawn candle sequence ${randomUUID().slice(0, 8)}`;
  const create = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "create",
      name: strategyName,
      strategyType: "condition_builder",
      timeframe: "15m",
    },
    headers: { Origin: origin, "Idempotency-Key": randomUUID() },
  });
  expect(create.ok(), await create.text()).toBe(true);
  const strategy = ((await create.json()) as {
    data?: { id?: string; ownerUserId?: string };
  }).data;
  expect(strategy?.ownerUserId).toBe(ownerUserId);
  expect(strategy?.id).toBeTruthy();
  if (!strategy?.id) throw new Error("disposable condition-builder strategy was not created");

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder).toBeVisible();
  await builder.getByTestId(`strategy-row-${strategy.id}`).click();
  await builder.getByTestId("strategy-step-chip-5").click();
  await builder.getByRole("button", { name: "차트 미리보기" }).click();
  await expect(builder.getByTestId("strategy-preview-data-source")).toContainText(
    "실제 Binance 완료 캔들 기반 미리보기",
    { timeout: 20_000 },
  );

  const previewResponse = await page.request.get(
    `${origin}/api/rextora/strategies/preview?id=${encodeURIComponent(strategy.id)}&symbol=BTCUSDT&interval=15m`,
  );
  expect(previewResponse.ok(), await previewResponse.text()).toBe(true);
  const preview = (await previewResponse.json()) as { data?: { source?: string; candles?: CandlePoint[] } };
  expect(preview.data?.source).toBe("binance");
  const candles = preview.data?.candles ?? [];
  expect(candles.length).toBeGreaterThan(100);

  const candleCount = await builder.getByTestId("candlestick-chart-root")
    .getByTestId("candle-body-group").count();
  expect(candleCount).toBeGreaterThanOrEqual(3);
  const visibleStart = candles.length - candleCount;
  const isDrawableCandle = (candle: CandlePoint) =>
    [candle.open, candle.high, candle.low, candle.close].every(Number.isFinite) &&
    candle.high > candle.low &&
    candle.high >= Math.max(candle.open, candle.close) &&
    candle.low <= Math.min(candle.open, candle.close) &&
    candle.open !== candle.close;
  let selectedIndices: number[] | null = null;
  for (let index = visibleStart; index <= candles.length - 3; index += 1) {
    if (candles.slice(index, index + 3).every(isDrawableCandle)) {
      selectedIndices = [index, index + 1, index + 2];
      break;
    }
  }
  expect(selectedIndices, "visible completed candles should contain three valid adjacent candles").not.toBeNull();
  if (!selectedIndices) throw new Error("no drawable three-candle sequence is visible");

  await builder.getByTestId("candle-sequence-drawing-toggle").click();
  const plot = builder.getByTestId("candle-plot-hit");
  await plot.scrollIntoViewIfNeeded();
  const bounds = await plot.boundingBox();
  expect(bounds).toBeTruthy();
  if (!bounds) throw new Error("390px preview plot is not measurable");
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);

  for (const index of selectedIndices) {
    const fraction = (index - visibleStart) / Math.max(1, candleCount - 1);
    await page.touchscreen.tap(
      bounds.x + bounds.width * fraction,
      bounds.y + bounds.height * 0.4,
    );
  }
  await expect(builder.getByTestId("candle-sequence-selection-count")).toContainText("3개 선택됨");
  await expect(builder.getByTestId("candle-sequence-add-condition")).toBeEnabled();
  await builder.getByTestId("candle-sequence-add-condition").click();
  await builder.getByTestId("strategy-step-chip-1").click();
  await expect(builder.getByText(/차트 캔들 시퀀스/)).toHaveCount(3);
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  const savedResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategy.id)}`,
  );
  expect(savedResponse.ok(), await savedResponse.text()).toBe(true);
  const saved = ((await savedResponse.json()) as {
    data?: { id?: string; ownerUserId?: string; strategyHash?: string; definition?: CanonicalStrategyDefinition };
  }).data;
  expect(saved).toMatchObject({ id: strategy.id, ownerUserId });
  expect(saved?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  const sequence = saved?.definition?.entryConditions.long.children.find((node) =>
    node.type === "group" && node.children.some((child) =>
      child.type === "candle_body_ratio" && child.description?.startsWith("차트 캔들 시퀀스"),
    ),
  );
  expect(sequence?.type).toBe("group");
  if (sequence?.type !== "group") throw new Error("canonical drawn sequence group was not persisted");
  expect(sequence.children).toHaveLength(3);
  expect(sequence.children.map((node) => node.type)).toEqual([
    "candle_body_ratio",
    "candle_body_ratio",
    "candle_body_ratio",
  ]);
  expect(sequence.children.map((node) =>
    node.type === "candle_body_ratio" ? node.parameters.offset_bars : null,
  )).toEqual([2, 1, 0]);

  const canonicalSignal = evaluateBuilderSignal(saved!.definition!, {
    candles: candles.map((candle) => ({
      openTime: candle.time,
      closeTime: candle.time + 15 * 60_000 - 1,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: candle.volume,
    })),
    bar: selectedIndices[2]!,
    timeframe: "15m",
    baseTimeframe: "15m",
    baseBarIndex: selectedIndices[2]!,
  });
  expect(["LONG", "SHORT"]).toContain(canonicalSignal);

  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  await reloaded.getByTestId(`strategy-row-${strategy.id}`).click();
  await reloaded.getByTestId("strategy-step-chip-1").click();
  await expect(reloaded.getByText(/차트 캔들 시퀀스/)).toHaveCount(3);
  const backtestLink = reloaded.getByTestId("strategy-backtest-link");
  await reloaded.getByTestId("strategy-step-chip-6").click();
  await expect(backtestLink).toBeVisible();
  await expect(backtestLink).toHaveAttribute(
    "href",
    `/backtest?strategyId=${encodeURIComponent(strategy.id)}`,
  );

  const selectedStart = candles[selectedIndices[0]!]!;
  const selectedSignal = candles[selectedIndices[2]!]!;
  // Include enough real 15m history to satisfy the strategy's 200-bar warm-up.
  const fromDate = new Date(selectedStart.time - 7 * 24 * 60 * 60_000).toISOString().slice(0, 10);
  const requestedToDate = new Date(selectedSignal.time + 24 * 60 * 60_000).toISOString().slice(0, 10);
  const toDate = requestedToDate > todayCalendarUtc() ? todayCalendarUtc() : requestedToDate;
  expect(fromDate <= toDate, "the selected historical pattern should fit within the non-future Backtest window").toBe(true);
  await backtestLink.click();
  await expect(page).toHaveURL(new RegExp(`/backtest\\?strategyId=${encodeURIComponent(strategy.id)}`));
  await expect(page.getByTestId("backtest-strategy-context")).toContainText(strategyName);
  await page.getByTestId("backtest-from").fill(fromDate);
  await page.getByTestId("backtest-to").fill(toDate);
  await expect(page.getByTestId("backtest-run")).toBeEnabled();

  const runResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/backtest/run") &&
    response.request().method() === "POST",
  );
  await page.getByTestId("backtest-run").click();
  const runResponse = await runResponsePromise;
  const runText = await runResponse.text();
  expect(runResponse.ok(), runText).toBe(true);
  expect(runResponse.status()).toBe(202);
  const submission = JSON.parse(runText) as { data?: { id?: string; statusUrl?: string } };
  expect(submission.data?.id).toMatch(/^btx_[a-z0-9]+_[a-f0-9]{12}$/);
  expect(submission.data?.statusUrl).toBeTruthy();
  let terminalExecution: { status?: string; errorCode?: string | null } | null = null;
  await expect.poll(async () => {
    const response = await page.request.get(`${origin}${submission.data!.statusUrl!}`);
    const body = await response.json() as { data?: { status?: string; errorCode?: string | null } };
    terminalExecution = body.data ?? null;
    return ["completed", "failed", "cancelled", "interrupted"].includes(body.data?.status ?? "");
  }, { timeout: 105_000, intervals: [500, 1_000, 2_000] }).toBe(true);
  expect(terminalExecution?.status, `Backtest terminal state: ${JSON.stringify(terminalExecution)}`).toBe("completed");

  const completedJobResponse = await page.request.get(`${origin}${submission.data!.statusUrl!}`);
  const completedJob = await completedJobResponse.json() as {
    data?: { savedRunId?: string | null; status?: string };
  };
  expect(completedJob.data?.status).toBe("completed");
  expect(completedJob.data?.savedRunId).toBeTruthy();
  const savedRunResponse = await page.request.get(
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(completedJob.data!.savedRunId!)}`,
  );
  expect(savedRunResponse.ok(), await savedRunResponse.text()).toBe(true);
  const savedRunBody = await savedRunResponse.json() as {
    data?: {
      id?: string;
      ownerUserId?: string;
      strategyId?: string;
      strategyHash?: string;
      sourceType?: string;
      status?: string;
      config?: { dataMode?: string };
      report?: { dataSource?: string; tradeCount?: number; processedCandleCount?: number };
      trades?: unknown[];
    };
  };
  expect(savedRunBody.data).toMatchObject({
    id: completedJob.data!.savedRunId,
    ownerUserId,
    strategyId: strategy.id,
    strategyHash: saved?.strategyHash,
    sourceType: "user_backtest_run",
    status: "completed",
    config: { dataMode: "binance" },
  });
  expect(savedRunBody.data?.report?.dataSource).toBe("binance");
  expect(savedRunBody.data?.report?.processedCandleCount).toBeGreaterThan(0);
  expect(savedRunBody.data?.report?.tradeCount).toBeGreaterThan(0);
  expect(savedRunBody.data?.trades?.length).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
