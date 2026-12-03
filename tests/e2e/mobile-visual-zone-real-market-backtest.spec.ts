import { expect, test } from "@playwright/test";
import type { OhlcvCandle } from "../../src/lib/rextora/data/ohlcvTypes";
import { evaluateBuilderSignal } from "../../src/lib/rextora/strategy/conditions/evaluator";
import type { CanonicalStrategyDefinition } from "../../src/lib/rextora/strategy/definition/types";
import type { CandlePoint } from "../../src/lib/rextora/charts/types";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const INTERVAL_MS = 15 * 60_000;

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});

test("390px browser-drawn FVG zone remains linked to its persisted canonical Backtest trade", async ({ page }) => {
  test.setTimeout(120_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  const origin = "http://127.0.0.1:3100";

  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const createdResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "create",
      name: `[E2E] mobile drawn FVG ${Date.now()}`,
      strategyType: "condition_builder",
      timeframe: "15m",
    },
    headers: { Origin: origin },
  });
  expect(createdResponse.ok(), await createdResponse.text()).toBe(true);
  const createdBody = await createdResponse.json() as { data?: { id?: string; ownerUserId?: string } };
  const strategyId = createdBody.data?.id;
  const ownerUserId = createdBody.data?.ownerUserId;
  expect(strategyId).toBeTruthy();
  expect(ownerUserId).toBeTruthy();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder).toBeVisible();
  await builder.getByTestId(`strategy-row-${strategyId}`).click();
  await builder.getByTestId("strategy-step-chip-5").click();
  await builder.getByRole("button", { name: "차트 미리보기" }).click();
  await expect(builder.getByTestId("strategy-preview-data-source")).toContainText(
    "실제 Binance 완료 캔들 기반 미리보기",
    { timeout: 20_000 },
  );
  await builder.getByTestId("drawn-price-zone-toggle").click();
  await builder.getByLabel("직접 지정 구간 분류").selectOption("authored_fair_value_gap");
  await builder.getByLabel("가격 구간 신호 기준").selectOption("close_inside");
  await builder.getByLabel("방향 반대쪽 종가 이탈 시 무효화").uncheck();
  const plot = builder.getByTestId("candle-plot-hit");
  await plot.scrollIntoViewIfNeeded();
  const bounds = await plot.boundingBox();
  expect(bounds).toBeTruthy();
  if (!bounds) throw new Error("390px preview plot is not measurable");
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  for (const point of [
    { x: 0.46, y: 0.08 },
    { x: 0.68, y: 0.92 },
  ]) {
    const x = bounds.x + bounds.width * point.x;
    const y = bounds.y + bounds.height * point.y;
    await page.touchscreen.tap(x, y);
  }
  await expect(builder.getByTestId("candle-sequence-selection-count")).toContainText("2/2개 지점");
  await expect(builder.getByTestId("drawn-price-zone-add-condition")).toBeEnabled();
  await builder.getByTestId("drawn-price-zone-add-condition").click();
  await builder.getByTestId("strategy-step-chip-1").click();
  await expect(builder.getByText("사용자 지정 FVG 구간", { exact: true })).toBeVisible();
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  await page.reload();
  const reloadedBuilder = page.getByTestId("strategy-builder");
  await reloadedBuilder.getByTestId("strategy-step-chip-0").click();
  await reloadedBuilder.getByTestId(`strategy-row-${strategyId}`).click();
  await reloadedBuilder.getByTestId("strategy-step-chip-1").click();
  await expect(reloadedBuilder.getByText("사용자 지정 FVG 구간", { exact: true })).toBeVisible();

  const strategyResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId!)}`,
  );
  expect(strategyResponse.ok(), await strategyResponse.text()).toBe(true);
  const strategyBody = await strategyResponse.json() as {
    data?: { id?: string; ownerUserId?: string; strategyHash?: string; definition?: CanonicalStrategyDefinition };
  };
  const strategy = strategyBody.data;
  expect(strategy?.id).toBe(strategyId);
  expect(strategy?.ownerUserId).toBe(ownerUserId);
  expect(strategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  if (!strategy?.definition) throw new Error("Persisted canonical definition is missing");
  const visit = (nodes: Array<{ type?: string; children?: unknown[]; [key: string]: unknown }>): Array<Record<string, unknown>> =>
    nodes.flatMap((node) => [
      node as Record<string, unknown>,
      ...(Array.isArray(node.children)
        ? visit(node.children as Array<{ type?: string; children?: unknown[]; [key: string]: unknown }>)
        : []),
    ]);
  const zone = visit(strategy.definition.entryConditions.long.children as Array<{ type?: string; children?: unknown[]; [key: string]: unknown }>)
    .find((node) => node.type === "drawn_price_zone");
  expect(zone).toMatchObject({
    type: "drawn_price_zone",
    parameters: {
      authored_zone_kind: "authored_fair_value_gap",
      side: "long",
      trigger: "close_inside",
      invalidate_on_close_beyond: false,
    },
  });

  const previewResponse = await page.request.get(
    `${origin}/api/rextora/strategies/preview?id=${encodeURIComponent(strategyId!)}&symbol=BTCUSDT&interval=15m`,
  );
  expect(previewResponse.ok(), await previewResponse.text()).toBe(true);
  const preview = await previewResponse.json() as { data?: { source?: string; candles?: CandlePoint[] } };
  expect(preview.data?.source).toBe("binance");
  const points = preview.data?.candles ?? [];
  expect(points.length).toBeGreaterThan(140);
  const candles: OhlcvCandle[] = points.map((point) => ({
    openTime: point.time,
    closeTime: point.time + INTERVAL_MS - 1,
    open: point.open,
    high: point.high,
    low: point.low,
    close: point.close,
    volume: point.volume,
  }));
  const signalIndices = candles.flatMap((_, index) =>
    index >= 120 && evaluateBuilderSignal(strategy.definition!, {
      candles,
      bar: index,
      timeframe: "15m",
      baseTimeframe: "15m",
      baseBarIndex: index,
    }) === "LONG" ? [index] : [],
  );
  expect(signalIndices.length, "the exact reloaded FVG zone should produce canonical long signals").toBeGreaterThan(0);
  const signalTimes = new Set(signalIndices.map((index) => points[index]!.time));
  const firstSignalIndex = signalIndices[0]!;

  const backtestResponse = await page.request.post(`${origin}/api/rextora/backtest/run`, {
    data: {
      strategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: points[firstSignalIndex]!.time - 230 * INTERVAL_MS,
      toOpenTime: points[firstSignalIndex]!.time + 20 * INTERVAL_MS,
      balance: 10_000,
      save: true,
    },
    headers: { Origin: origin },
  });
  const backtestText = await backtestResponse.text();
  expect(backtestResponse.ok(), backtestText).toBe(true);
  const backtest = JSON.parse(backtestText) as {
    data?: {
      report?: { dataSource?: string; tradeCount?: number; strategyHash?: string };
      saved?: { id?: string; strategyId?: string; strategyHash?: string; ownerUserId?: string };
    };
  };
  expect(backtest.data?.saved).toMatchObject({
    strategyId,
    strategyHash: strategy.strategyHash,
    ownerUserId,
  });
  expect(backtest.data?.report).toMatchObject({ dataSource: "binance", strategyHash: strategy.strategyHash });
  expect(backtest.data?.report?.tradeCount).toBeGreaterThan(0);

  const persistedResponse = await page.request.get(
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(backtest.data!.saved!.id!)}`,
  );
  expect(persistedResponse.ok(), await persistedResponse.text()).toBe(true);
  const persisted = await persistedResponse.json() as {
    data?: {
      strategyId?: string;
      strategyHash?: string;
      ownerUserId?: string;
      trades?: Array<{ signalType?: string; entryTime?: number }>;
    };
  };
  expect(persisted.data).toMatchObject({ strategyId, strategyHash: strategy.strategyHash, ownerUserId });
  const linkedTrade = persisted.data?.trades?.find((trade) =>
    trade.signalType === "CONDITION_BUILDER" &&
    typeof trade.entryTime === "number" &&
    signalTimes.has(trade.entryTime),
  );
  expect(linkedTrade, "a persisted condition-builder entry should occur on a signal from the reloaded exact zone").toBeTruthy();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("390px real touchscreen draws, saves, and reloads chart price levels and trendlines", async ({ page }) => {
  test.setTimeout(120_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  const origin = "http://127.0.0.1:3100";

  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const beforeCreate = await page.request.get(`${origin}/api/rextora/strategies`);
  expect(beforeCreate.ok(), await beforeCreate.text()).toBe(true);
  const beforeCreateBody = await beforeCreate.json() as { data?: Array<{ id?: string }> };
  const existingIds = new Set((beforeCreateBody.data ?? []).map((item) => item.id));

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder).toBeVisible();
  await builder.getByTestId("strategy-create").click();
  const row = builder.locator('[data-testid^="strategy-row-"]');
  await expect.poll(async () => {
    const ids = await row.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("data-testid")),
    );
    return ids.find((id) => id && !existingIds.has(id.replace(/^strategy-row-/, ""))) ?? null;
  }).not.toBeNull();
  const rowId = await row.evaluateAll((elements, knownIds) =>
    elements.map((element) => element.getAttribute("data-testid"))
      .find((id) => id && !knownIds.includes(id.replace(/^strategy-row-/, ""))),
    [...existingIds],
  );
  expect(rowId).toBeTruthy();
  if (!rowId) throw new Error("newly created touchscreen strategy row was not found");
  const strategyId = rowId.replace(/^strategy-row-/, "");
  await builder.getByTestId(rowId).click();
  await builder.getByTestId("strategy-step-chip-5").click();
  await builder.getByRole("button", { name: "차트 미리보기" }).click();
  await expect(builder.getByTestId("strategy-preview-data-source")).toContainText(
    "실제 Binance 완료 캔들 기반 미리보기",
    { timeout: 20_000 },
  );

  const tapPlotAt = async (fractionX: number, fractionY: number) => {
    const plot = builder.getByTestId("candle-plot-hit");
    await plot.scrollIntoViewIfNeeded();
    const bounds = await plot.boundingBox();
    expect(bounds, "mobile chart plot should be measurable before touch input").toBeTruthy();
    if (!bounds) throw new Error("mobile preview plot is not measurable");
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
    await page.touchscreen.tap(bounds.x + bounds.width * fractionX, bounds.y + bounds.height * fractionY);
  };

  await builder.getByTestId("drawn-price-level-toggle").click();
  await tapPlotAt(0.34, 0.42);
  await tapPlotAt(0.66, 0.42);
  await expect(builder.getByTestId("drawn-price-level-add-condition")).toBeEnabled();
  await builder.getByTestId("drawn-price-level-add-condition").click();

  await builder.getByTestId("drawn-trendline-toggle").click();
  await tapPlotAt(0.26, 0.36);
  await tapPlotAt(0.50, 0.48);
  await tapPlotAt(0.74, 0.40);
  await expect(builder.getByTestId("candle-sequence-selection-count")).toContainText("3/3개 지점 선택됨");
  await expect(builder.getByTestId("drawn-trendline-add-condition")).toBeEnabled();
  await builder.getByTestId("drawn-trendline-add-condition").click();
  await builder.getByTestId("strategy-step-chip-1").click();
  await expect(builder.getByText("차트 지정 수평 가격선", { exact: true })).toBeVisible();
  await expect(builder.getByText("차트 지정 추세선", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();
  const persistedResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId)}`,
  );
  expect(persistedResponse.ok(), await persistedResponse.text()).toBe(true);
  const persisted = await persistedResponse.json() as {
    data?: { id?: string; definition?: { entryConditions?: { long?: { children?: Array<{ type?: string }> } } } };
  };
  expect(persisted.data?.id).toBe(strategyId);
  expect(persisted.data?.definition?.entryConditions?.long?.children?.map((node) => node.type)).toEqual(
    expect.arrayContaining(["drawn_price_level", "drawn_price_trendline"]),
  );

  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  await reloaded.getByTestId(rowId).click();
  await reloaded.getByTestId("strategy-step-chip-1").click();
  await expect(reloaded.getByText("차트 지정 수평 가격선", { exact: true })).toBeVisible();
  await expect(reloaded.getByText("차트 지정 추세선", { exact: true })).toBeVisible();
});
