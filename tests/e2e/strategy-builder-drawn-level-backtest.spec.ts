import { expect, test } from "@playwright/test";
import type { OhlcvCandle } from "../../src/lib/rextora/data/ohlcvTypes";
import type { CandlePoint } from "../../src/lib/rextora/charts/types";
import { evaluateBuilderSignal } from "../../src/lib/rextora/strategy/conditions/evaluator";
import { defaultDefinition } from "../../src/lib/rextora/strategy/definition/validator";
import type { CanonicalStrategyDefinition } from "../../src/lib/rextora/strategy/definition/types";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const INTERVAL_MS = 15 * 60_000;

function latestCompletedPreviewOpenTime(points: CandlePoint[], nowMs = Date.now()): number {
  const latestCompletedOpenTime = Math.floor(nowMs / INTERVAL_MS) * INTERVAL_MS - INTERVAL_MS;
  const latestPreviewOpenTime = points.at(-1)?.time;
  if (latestPreviewOpenTime == null) throw new Error("completed preview candles are required");
  return Math.min(latestPreviewOpenTime, latestCompletedOpenTime);
}

test("Builder-authored higher-high condition survives reload and runs in canonical Backtest", async ({ page }) => {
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
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();
  const strategyName = `[E2E] confirmed higher-high structure ${Date.now()}`;
  const definition = defaultDefinition({
    strategyId: "pending",
    strategyName,
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  definition.risk.maxHoldBars = 2;
  const create = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name: strategyName, strategyType: "condition_builder", timeframe: "15m", definition },
    headers: { Origin: origin, "Idempotency-Key": crypto.randomUUID() },
  });
  expect(create.ok(), await create.text()).toBe(true);
  const created = await create.json() as { data?: { id?: string; ownerUserId?: string } };
  const strategyId = created.data?.id;
  expect(created.data?.ownerUserId).toBe(ownerUserId);
  expect(strategyId).toBeTruthy();
  if (!strategyId) throw new Error("isolated structure strategy was not created");

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder).toBeVisible();
  await builder.getByTestId(`strategy-row-${strategyId}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  await expect(builder.getByText("조건이 없습니다. 조건을 추가하세요.", { exact: true })).toBeVisible();
  const addCondition = builder.getByRole("combobox", { name: /조건 추가/ }).first();
  await addCondition.selectOption("higher_high");
  const settings = builder.locator('[data-testid^="condition-settings-"]').last();
  await settings.getByLabel("피벗 조회 봉").fill("1");
  await settings.getByLabel("ATR 임계 배수").fill("0");
  await settings.getByLabel("최소 스윙 거리(%)").fill("0");
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  await reloaded.getByTestId(`strategy-row-${strategyId}`).click();
  await reloaded.getByTestId("strategy-step-chip-1").click();
  await expect(reloaded.getByRole("combobox", { name: /조건 추가/ }).first()).toHaveValue("");
  const reloadedSettings = reloaded.locator('[data-testid^="condition-settings-"]').last();
  await expect(reloadedSettings.getByLabel("피벗 조회 봉")).toHaveValue("1");
  await expect(reloadedSettings.getByLabel("ATR 임계 배수")).toHaveValue("0");
  await expect(reloadedSettings.getByLabel("최소 스윙 거리(%)")).toHaveValue("0");

  const canonicalResponse = await page.request.get(`${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId)}`);
  expect(canonicalResponse.ok(), await canonicalResponse.text()).toBe(true);
  const canonicalBody = await canonicalResponse.json() as {
    data?: { id?: string; ownerUserId?: string; strategyHash?: string; definition?: CanonicalStrategyDefinition };
  };
  const strategy = canonicalBody.data;
  expect(strategy).toMatchObject({ id: strategyId, ownerUserId });
  expect(strategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  const canonicalDefinition = strategy?.definition;
  expect(canonicalDefinition?.entryConditions.long.children).toHaveLength(1);
  expect(canonicalDefinition?.entryConditions.long.children[0]).toMatchObject({
    type: "higher_high",
    parameters: { pivot_lookback: 1, atr_threshold_mult: 0, min_swing_distance_pct: 0 },
  });
  if (!canonicalDefinition || !strategy?.strategyHash) throw new Error("reloaded canonical higher-high definition is missing");

  const previewResponse = await page.request.get(
    `${origin}/api/rextora/strategies/preview?id=${encodeURIComponent(strategyId)}&symbol=BTCUSDT&interval=15m`,
  );
  expect(previewResponse.ok(), await previewResponse.text()).toBe(true);
  const preview = await previewResponse.json() as { data?: { source?: string; candles?: CandlePoint[] } };
  expect(preview.data?.source).toBe("binance");
  const points = preview.data?.candles ?? [];
  expect(points.length).toBeGreaterThan(100);
  const candles: OhlcvCandle[] = points.map((point) => ({
    openTime: point.time,
    closeTime: point.time + INTERVAL_MS - 1,
    open: point.open,
    high: point.high,
    low: point.low,
    close: point.close,
    volume: point.volume,
  }));
  const expectedSignalTimes = points.flatMap((point, bar) =>
    evaluateBuilderSignal(canonicalDefinition, {
      candles,
      bar,
      timeframe: "15m",
      baseTimeframe: "15m",
      baseBarIndex: bar,
    }) === "LONG" ? [point.time] : [],
  );
  expect(expectedSignalTimes, "completed Binance candles should yield a confirmed higher-high signal").not.toHaveLength(0);
  if (!expectedSignalTimes.length) throw new Error("higher-high condition produced no canonical Binance signal");

  const backtestResponse = await page.request.post(`${origin}/api/rextora/backtest/run`, {
    data: {
      strategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: points[0]!.time - 80 * INTERVAL_MS,
      toOpenTime: latestCompletedPreviewOpenTime(points),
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
  expect(backtestBody.data?.saved).toMatchObject({ strategyId, strategyHash: strategy.strategyHash, ownerUserId });
  expect(runId).toBeTruthy();
  const persistedResponse = await page.request.get(`${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(runId!)}`);
  expect(persistedResponse.ok(), await persistedResponse.text()).toBe(true);
  const persistedBody = await persistedResponse.json() as {
    data?: { strategyId?: string; strategyHash?: string; ownerUserId?: string; trades?: Array<{ entryTime?: number; side?: string; signalType?: string }> };
  };
  expect(persistedBody.data).toMatchObject({ strategyId, strategyHash: strategy.strategyHash, ownerUserId });
  expect(persistedBody.data?.trades?.some((trade) =>
    trade.signalType === "CONDITION_BUILDER" &&
    trade.side === "LONG" &&
    expectedSignalTimes.includes(trade.entryTime ?? -1),
  ), JSON.stringify({ expectedSignalTimes, trades: persistedBody.data?.trades })).toBe(true);
});

test("Builder-authored previous-high retest survives reload and runs in canonical Backtest", async ({ page }) => {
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
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const strategyName = `[E2E] Builder previous-high retest ${Date.now()}`;
  const definition = defaultDefinition({
    strategyId: "pending",
    strategyName,
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  definition.risk.maxHoldBars = 2;
  const create = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name: strategyName, strategyType: "condition_builder", timeframe: "15m", definition },
    headers: { Origin: origin, "Idempotency-Key": crypto.randomUUID() },
  });
  expect(create.ok(), await create.text()).toBe(true);
  const created = await create.json() as { data?: { id?: string; ownerUserId?: string } };
  const strategyId = created.data?.id;
  expect(created.data?.ownerUserId).toBe(ownerUserId);
  expect(strategyId).toBeTruthy();
  if (!strategyId) throw new Error("isolated previous-high strategy was not created");

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder).toBeVisible();
  await builder.getByTestId(`strategy-row-${strategyId}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  await expect(builder.getByText("조건이 없습니다. 조건을 추가하세요.", { exact: true })).toBeVisible();
  await builder.getByRole("combobox", { name: /조건 추가/ }).first().selectOption("previous_high");
  const settings = builder.locator('[data-testid^="condition-settings-"]').last();
  await settings.getByLabel("조회 구간(봉)").fill("20");
  await settings.getByLabel("허용 오차(%)").fill("1");
  await settings.getByLabel("최대 유효 봉").fill("120");
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  await reloaded.getByTestId(`strategy-row-${strategyId}`).click();
  await reloaded.getByTestId("strategy-step-chip-1").click();
  const reloadedSettings = reloaded.locator('[data-testid^="condition-settings-"]').last();
  await expect(reloadedSettings.getByLabel("조회 구간(봉)")).toHaveValue("20");
  await expect(reloadedSettings.getByLabel("허용 오차(%)")).toHaveValue("1");
  await expect(reloadedSettings.getByLabel("최대 유효 봉")).toHaveValue("120");

  const canonicalResponse = await page.request.get(`${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId)}`);
  expect(canonicalResponse.ok(), await canonicalResponse.text()).toBe(true);
  const canonicalBody = await canonicalResponse.json() as {
    data?: { id?: string; ownerUserId?: string; strategyHash?: string; definition?: CanonicalStrategyDefinition };
  };
  const strategy = canonicalBody.data;
  expect(strategy).toMatchObject({ id: strategyId, ownerUserId });
  expect(strategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  const canonicalDefinition = strategy?.definition;
  expect(canonicalDefinition?.entryConditions.long.children).toHaveLength(1);
  expect(canonicalDefinition?.entryConditions.long.children[0]).toMatchObject({
    type: "previous_high",
    parameters: { lookback: 20, tolerance_pct: 1, max_age_bars: 120 },
  });
  if (!canonicalDefinition || !strategy?.strategyHash) throw new Error("reloaded previous-high definition is missing");

  const previewResponse = await page.request.get(
    `${origin}/api/rextora/strategies/preview?id=${encodeURIComponent(strategyId)}&symbol=BTCUSDT&interval=15m`,
  );
  expect(previewResponse.ok(), await previewResponse.text()).toBe(true);
  const preview = await previewResponse.json() as { data?: { source?: string; candles?: CandlePoint[] } };
  expect(preview.data?.source).toBe("binance");
  const points = preview.data?.candles ?? [];
  expect(points.length).toBeGreaterThan(100);
  const candles: OhlcvCandle[] = points.map((point) => ({
    openTime: point.time,
    closeTime: point.time + INTERVAL_MS - 1,
    open: point.open,
    high: point.high,
    low: point.low,
    close: point.close,
    volume: point.volume,
  }));
  const expectedSignalTimes = points.flatMap((point, bar) =>
    evaluateBuilderSignal(canonicalDefinition, {
      candles,
      bar,
      timeframe: "15m",
      baseTimeframe: "15m",
      baseBarIndex: bar,
    }) === "LONG" ? [point.time] : [],
  );
  expect(expectedSignalTimes, "completed Binance candles should yield a previous-high retest signal").not.toHaveLength(0);
  if (!expectedSignalTimes.length) throw new Error("previous-high condition produced no canonical Binance signal");

  const backtest = await page.request.post(`${origin}/api/rextora/backtest/run`, {
    data: {
      strategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: points[0]!.time - 80 * INTERVAL_MS,
      toOpenTime: latestCompletedPreviewOpenTime(points),
      balance: 10_000,
      save: true,
    },
    headers: { Origin: origin },
  });
  const backtestText = await backtest.text();
  expect(backtest.ok(), backtestText).toBe(true);
  const backtestBody = JSON.parse(backtestText) as {
    data?: { saved?: { id?: string; strategyId?: string; strategyHash?: string; ownerUserId?: string } };
  };
  const runId = backtestBody.data?.saved?.id;
  expect(backtestBody.data?.saved).toMatchObject({ strategyId, strategyHash: strategy.strategyHash, ownerUserId });
  expect(runId).toBeTruthy();
  const persistedResponse = await page.request.get(`${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(runId!)}`);
  expect(persistedResponse.ok(), await persistedResponse.text()).toBe(true);
  const persistedBody = await persistedResponse.json() as {
    data?: { strategyId?: string; strategyHash?: string; ownerUserId?: string; trades?: Array<{ entryTime?: number; side?: string; signalType?: string }> };
  };
  expect(persistedBody.data).toMatchObject({ strategyId, strategyHash: strategy.strategyHash, ownerUserId });
  expect(persistedBody.data?.trades?.some((trade) =>
    trade.signalType === "CONDITION_BUILDER" &&
    trade.side === "LONG" &&
    expectedSignalTimes.includes(trade.entryTime ?? -1),
  ), JSON.stringify({ expectedSignalTimes, trades: persistedBody.data?.trades })).toBe(true);
});

test("Builder-authored previous-low short retest survives reload and runs in canonical Backtest", async ({ page }) => {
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
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const strategyName = `[E2E] Builder previous-low short retest ${Date.now()}`;
  const definition = defaultDefinition({
    strategyId: "pending",
    strategyName,
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  definition.risk.maxHoldBars = 2;
  const create = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name: strategyName, strategyType: "condition_builder", timeframe: "15m", definition },
    headers: { Origin: origin, "Idempotency-Key": crypto.randomUUID() },
  });
  expect(create.ok(), await create.text()).toBe(true);
  const created = await create.json() as { data?: { id?: string; ownerUserId?: string } };
  const strategyId = created.data?.id;
  expect(created.data?.ownerUserId).toBe(ownerUserId);
  expect(strategyId).toBeTruthy();
  if (!strategyId) throw new Error("isolated previous-low strategy was not created");

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder).toBeVisible();
  await builder.getByTestId(`strategy-row-${strategyId}`).click();
  await builder.getByTestId("strategy-step-chip-2").click();
  await expect(builder.getByText("조건이 없습니다. 조건을 추가하세요.", { exact: true })).toBeVisible();
  await builder.getByRole("combobox", { name: /조건 추가/ }).first().selectOption("previous_low");
  const settings = builder.locator('[data-testid^="condition-settings-"]').last();
  await settings.getByLabel("조회 구간(봉)").fill("20");
  await settings.getByLabel("허용 오차(%)").fill("1");
  await settings.getByLabel("최대 유효 봉").fill("120");
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  await reloaded.getByTestId(`strategy-row-${strategyId}`).click();
  await reloaded.getByTestId("strategy-step-chip-2").click();
  const reloadedSettings = reloaded.locator('[data-testid^="condition-settings-"]').last();
  await expect(reloadedSettings.getByLabel("조회 구간(봉)")).toHaveValue("20");
  await expect(reloadedSettings.getByLabel("허용 오차(%)")).toHaveValue("1");
  await expect(reloadedSettings.getByLabel("최대 유효 봉")).toHaveValue("120");

  const canonicalResponse = await page.request.get(`${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId)}`);
  expect(canonicalResponse.ok(), await canonicalResponse.text()).toBe(true);
  const canonicalBody = await canonicalResponse.json() as {
    data?: { id?: string; ownerUserId?: string; strategyHash?: string; definition?: CanonicalStrategyDefinition };
  };
  const strategy = canonicalBody.data;
  expect(strategy).toMatchObject({ id: strategyId, ownerUserId });
  expect(strategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  const canonicalDefinition = strategy?.definition;
  expect(canonicalDefinition?.entryConditions.short.children).toHaveLength(1);
  expect(canonicalDefinition?.entryConditions.short.children[0]).toMatchObject({
    type: "previous_low",
    parameters: { lookback: 20, tolerance_pct: 1, max_age_bars: 120 },
  });
  if (!canonicalDefinition || !strategy?.strategyHash) throw new Error("reloaded previous-low definition is missing");

  const previewResponse = await page.request.get(
    `${origin}/api/rextora/strategies/preview?id=${encodeURIComponent(strategyId)}&symbol=BTCUSDT&interval=15m`,
  );
  expect(previewResponse.ok(), await previewResponse.text()).toBe(true);
  const preview = await previewResponse.json() as { data?: { source?: string; candles?: CandlePoint[] } };
  expect(preview.data?.source).toBe("binance");
  const points = preview.data?.candles ?? [];
  expect(points.length).toBeGreaterThan(100);
  const candles: OhlcvCandle[] = points.map((point) => ({
    openTime: point.time,
    closeTime: point.time + INTERVAL_MS - 1,
    open: point.open,
    high: point.high,
    low: point.low,
    close: point.close,
    volume: point.volume,
  }));
  const expectedSignalTimes = points.flatMap((point, bar) =>
    evaluateBuilderSignal(canonicalDefinition, {
      candles,
      bar,
      timeframe: "15m",
      baseTimeframe: "15m",
      baseBarIndex: bar,
    }) === "SHORT" ? [point.time] : [],
  );
  expect(expectedSignalTimes, "completed Binance candles should yield a previous-low short retest signal").not.toHaveLength(0);
  if (!expectedSignalTimes.length) throw new Error("previous-low condition produced no canonical Binance signal");

  const backtest = await page.request.post(`${origin}/api/rextora/backtest/run`, {
    data: {
      strategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: points[0]!.time - 80 * INTERVAL_MS,
      toOpenTime: latestCompletedPreviewOpenTime(points),
      balance: 10_000,
      save: true,
    },
    headers: { Origin: origin },
  });
  const backtestText = await backtest.text();
  expect(backtest.ok(), backtestText).toBe(true);
  const backtestBody = JSON.parse(backtestText) as {
    data?: { saved?: { id?: string; strategyId?: string; strategyHash?: string; ownerUserId?: string } };
  };
  const runId = backtestBody.data?.saved?.id;
  expect(backtestBody.data?.saved).toMatchObject({ strategyId, strategyHash: strategy.strategyHash, ownerUserId });
  expect(runId).toBeTruthy();
  const persistedResponse = await page.request.get(`${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(runId!)}`);
  expect(persistedResponse.ok(), await persistedResponse.text()).toBe(true);
  const persistedBody = await persistedResponse.json() as {
    data?: { strategyId?: string; strategyHash?: string; ownerUserId?: string; trades?: Array<{ entryTime?: number; side?: string; signalType?: string }> };
  };
  expect(persistedBody.data).toMatchObject({ strategyId, strategyHash: strategy.strategyHash, ownerUserId });
  expect(persistedBody.data?.trades?.some((trade) =>
    trade.signalType === "CONDITION_BUILDER" &&
    trade.side === "SHORT" &&
    expectedSignalTimes.includes(trade.entryTime ?? -1),
  ), JSON.stringify({ expectedSignalTimes, trades: persistedBody.data?.trades })).toBe(true);
});

for (const levelCase of [
  { name: "long cross-above", targetSide: "long", trigger: "cross_above", signal: "LONG" },
  { name: "short cross-below", targetSide: "short", trigger: "cross_below", signal: "SHORT" },
  { name: "long touch with tolerance", targetSide: "long", trigger: "touch", signal: "LONG", touchTolerancePct: "0.25" },
  { name: "short close-below", targetSide: "short", trigger: "close_below", signal: "SHORT" },
] as const) {
test(`pointer-drawn horizontal level ${levelCase.name} survives reload and executes in canonical Backtest`, async ({ page }) => {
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
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const strategyName = `[E2E] pointer-drawn horizontal level ${Date.now()}`;
  const levelRatio = levelCase.targetSide === "long" ? "1.000001" : "0.999999";
  const definition = defaultDefinition({
    strategyId: "pending",
    strategyName,
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  definition.risk.maxHoldBars = 12;
  const createResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "create",
      name: strategyName,
      strategyType: "condition_builder",
      timeframe: "15m",
      definition,
    },
    headers: { Origin: origin, "Idempotency-Key": crypto.randomUUID() },
  });
  expect(createResponse.ok(), await createResponse.text()).toBe(true);
  const createBody = await createResponse.json() as {
    data?: { id?: string; ownerUserId?: string };
  };
  const strategyId = createBody.data?.id;
  expect(createBody.data?.ownerUserId).toBe(ownerUserId);
  expect(strategyId).toBeTruthy();
  if (!strategyId) throw new Error("isolated horizontal-level strategy was not created");

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder).toBeVisible();
  await builder.getByTestId(`strategy-row-${strategyId}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  await expect(builder.getByText("조건이 없습니다. 조건을 추가하세요.", { exact: true })).toBeVisible();
  await builder.getByTestId("strategy-step-chip-5").click();
  await builder.getByRole("button", { name: "차트 미리보기" }).click();
  await expect(builder.getByTestId("strategy-preview-data-source")).toContainText(
    "실제 Binance 완료 캔들 기반 미리보기",
    { timeout: 20_000 },
  );

  const previewResponse = await page.request.get(
    `${origin}/api/rextora/strategies/preview?id=${encodeURIComponent(strategyId)}&symbol=BTCUSDT&interval=15m`,
  );
  expect(previewResponse.ok(), await previewResponse.text()).toBe(true);
  const previewBody = await previewResponse.json() as {
    data?: { source?: string; candles?: CandlePoint[] };
  };
  expect(previewBody.data?.source).toBe("binance");
  const points = previewBody.data?.candles ?? [];
  expect(points.length).toBeGreaterThan(100);
  const plot = builder.getByTestId("candle-plot-hit");
  await plot.scrollIntoViewIfNeeded();
  const bounds = await plot.boundingBox();
  expect(bounds).toBeTruthy();
  if (!bounds) throw new Error("completed-candle plot is not measurable for pointer drawing");
  const renderedCount = await builder.getByTestId("candlestick-chart-root")
    .getByTestId("candle-body-group").count();
  expect(renderedCount).toBeGreaterThanOrEqual(4);
  const visibleStart = points.length - renderedCount;

  await builder.getByTestId("drawn-price-level-toggle").click();
  await expect(builder.getByTestId("drawn-price-level-toggle")).toHaveAttribute("aria-pressed", "true");
  await builder.getByLabel("시퀀스 조건 적용 방향").selectOption(levelCase.targetSide);
  await builder.getByLabel("수평 가격선 신호 방식").selectOption(levelCase.trigger);
  await plot.scrollIntoViewIfNeeded();
  const drawingBounds = await plot.boundingBox();
  expect(drawingBounds).toBeTruthy();
  if (!drawingBounds) throw new Error("completed-candle plot is not measurable after enabling pointer drawing");
  for (const fraction of [0.32, 0.58]) {
    const x = drawingBounds.x + drawingBounds.width * fraction;
    const y = drawingBounds.y + drawingBounds.height * 0.45;
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
  }
  await expect(builder.getByTestId("candle-sequence-selection-count")).toContainText("2/2개 지점 선택됨");
  await builder.getByTestId("drawn-price-level-add-condition").click();
  const conditionStep = levelCase.targetSide === "long" ? "1" : "2";
  await builder.getByTestId(`strategy-step-chip-${conditionStep}`).click();
  await expect(builder.getByText("차트 지정 수평 가격선", { exact: true })).toBeVisible();
  const levelSettings = builder.locator('[data-testid^="condition-settings-"]').last();
  await levelSettings.getByLabel(/수평선 신호 시점까지 봉 수/).fill("1");
  await levelSettings.getByLabel(/기준 종가 대비 가격 비율/).fill(levelRatio);
  if ("touchTolerancePct" in levelCase) {
    await levelSettings.getByLabel(/선 접촉 허용 오차/).fill(levelCase.touchTolerancePct);
  }
  await levelSettings.getByLabel("수평선 신호 방식").selectOption(levelCase.trigger);
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  await reloaded.getByTestId(`strategy-row-${strategyId}`).click();
  await reloaded.getByTestId(`strategy-step-chip-${conditionStep}`).click();
  await expect(reloaded.getByText("차트 지정 수평 가격선", { exact: true })).toBeVisible();
  const reloadedLevelSettings = reloaded.locator('[data-testid^="condition-settings-"]').last();
  await expect(reloadedLevelSettings.getByLabel(/수평선 신호 시점까지 봉 수/)).toHaveValue("1");
  await expect(reloadedLevelSettings.getByLabel(/기준 종가 대비 가격 비율/)).toHaveValue(levelRatio);
  if ("touchTolerancePct" in levelCase) {
    await expect(reloadedLevelSettings.getByLabel(/선 접촉 허용 오차/)).toHaveValue(levelCase.touchTolerancePct);
  }
  await expect(reloadedLevelSettings.getByLabel("수평선 신호 방식")).toHaveValue(levelCase.trigger);

  const canonicalResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId)}`,
  );
  expect(canonicalResponse.ok(), await canonicalResponse.text()).toBe(true);
  const canonicalBody = await canonicalResponse.json() as {
    data?: {
      id?: string;
      ownerUserId?: string;
      strategyHash?: string;
      definition?: CanonicalStrategyDefinition;
    };
  };
  const strategy = canonicalBody.data;
  expect(strategy).toMatchObject({ id: strategyId, ownerUserId });
  expect(strategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  const canonicalDefinition = strategy?.definition;
  expect(canonicalDefinition?.entryConditions[levelCase.targetSide].children).toHaveLength(1);
  expect(canonicalDefinition?.entryConditions[levelCase.targetSide].children[0]).toMatchObject({
    type: "drawn_price_level",
    parameters: {
      anchor_offset_bars: 1,
      level_close_ratio: Number(levelRatio),
      trigger: levelCase.trigger,
      ...("touchTolerancePct" in levelCase
        ? { touch_tolerance_pct: Number(levelCase.touchTolerancePct) }
        : {}),
    },
  });
  expect(canonicalDefinition?.entryConditions[levelCase.targetSide === "long" ? "short" : "long"].children).toHaveLength(0);
  if (!canonicalDefinition || !strategy?.strategyHash) {
    throw new Error("reloaded canonical horizontal-level definition is missing");
  }

  const candles: OhlcvCandle[] = points.map((point) => ({
    openTime: point.time,
    closeTime: point.time + INTERVAL_MS - 1,
    open: point.open,
    high: point.high,
    low: point.low,
    close: point.close,
    volume: point.volume,
  }));
  const expectedSignalTimes = points.flatMap((point, bar) =>
    bar >= visibleStart && evaluateBuilderSignal(canonicalDefinition, {
      candles,
      bar,
      timeframe: "15m",
      baseTimeframe: "15m",
      baseBarIndex: bar,
    }) === levelCase.signal ? [point.time] : [],
  );
  expect(expectedSignalTimes, "pointer-drawn level must signal on completed Binance candles under the canonical evaluator")
    .not.toHaveLength(0);
  if (!expectedSignalTimes.length) throw new Error("pointer-drawn level did not produce a canonical signal in the visible market window");

  const backtestResponse = await page.request.post(`${origin}/api/rextora/backtest/run`, {
    data: {
      strategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: expectedSignalTimes[0]! - 230 * INTERVAL_MS,
      toOpenTime: latestCompletedPreviewOpenTime(points),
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
  expect(backtestBody.data?.saved).toMatchObject({
    strategyId,
    strategyHash: strategy.strategyHash,
    ownerUserId,
  });
  const runId = backtestBody.data?.saved?.id;
  expect(runId).toBeTruthy();
  const persistedResponse = await page.request.get(
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(runId!)}`,
  );
  expect(persistedResponse.ok(), await persistedResponse.text()).toBe(true);
  const persistedBody = await persistedResponse.json() as {
    data?: {
      strategyId?: string;
      strategyHash?: string;
      ownerUserId?: string;
      trades?: Array<{ entryTime?: number; signalType?: string; side?: string }>;
    };
  };
  expect(persistedBody.data).toMatchObject({ strategyId, strategyHash: strategy.strategyHash, ownerUserId });
  expect(persistedBody.data?.trades?.some((trade) =>
    trade.signalType === "CONDITION_BUILDER" &&
    trade.side === levelCase.signal &&
    expectedSignalTimes.includes(trade.entryTime ?? -1),
  ), JSON.stringify({ expectedSignalTimes, trades: persistedBody.data?.trades })).toBe(true);
});
}

for (const trendlineCase of [
  { name: "support cross-above mobile", targetSide: "long", lineSide: "support", trigger: "cross_above", signal: "LONG", viewportWidth: 390 },
  { name: "resistance cross-below", targetSide: "short", lineSide: "resistance", trigger: "cross_below", signal: "SHORT", viewportWidth: 1440 },
] as const) {
test(`pointer-drawn ${trendlineCase.name} survives reload and executes in canonical Backtest`, async ({ page }) => {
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
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();
  await page.setViewportSize({ width: trendlineCase.viewportWidth, height: 844 });

  const strategyName = `[E2E] pointer-drawn trendline ${Date.now()}`;
  const definition = defaultDefinition({
    strategyId: "pending",
    strategyName,
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  definition.risk.maxHoldBars = 12;
  const createResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "create",
      name: strategyName,
      strategyType: "condition_builder",
      timeframe: "15m",
      definition,
    },
    headers: { Origin: origin, "Idempotency-Key": crypto.randomUUID() },
  });
  expect(createResponse.ok(), await createResponse.text()).toBe(true);
  const createBody = await createResponse.json() as { data?: { id?: string; ownerUserId?: string } };
  const strategyId = createBody.data?.id;
  expect(createBody.data?.ownerUserId).toBe(ownerUserId);
  expect(strategyId).toBeTruthy();
  if (!strategyId) throw new Error("isolated trendline strategy was not created");

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder).toBeVisible();
  await builder.getByTestId(`strategy-row-${strategyId}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  await expect(builder.getByText("조건이 없습니다. 조건을 추가하세요.", { exact: true })).toBeVisible();
  await builder.getByTestId("strategy-step-chip-5").click();
  await builder.getByRole("button", { name: "차트 미리보기" }).click();
  await expect(builder.getByTestId("strategy-preview-data-source")).toContainText(
    "실제 Binance 완료 캔들 기반 미리보기",
    { timeout: 20_000 },
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    trendlineCase.viewportWidth,
  );

  const previewResponse = await page.request.get(
    `${origin}/api/rextora/strategies/preview?id=${encodeURIComponent(strategyId)}&symbol=BTCUSDT&interval=15m`,
  );
  expect(previewResponse.ok(), await previewResponse.text()).toBe(true);
  const previewBody = await previewResponse.json() as {
    data?: { source?: string; candles?: CandlePoint[] };
  };
  expect(previewBody.data?.source).toBe("binance");
  const points = previewBody.data?.candles ?? [];
  expect(points.length).toBeGreaterThan(100);

  const plot = builder.getByTestId("candle-plot-hit");
  await plot.scrollIntoViewIfNeeded();
  await expect(plot).toBeVisible();
  const plottedBars = await builder.getByTestId("candlestick-chart-root")
    .getByTestId("candle-body-group").count();
  expect(plottedBars).toBeGreaterThanOrEqual(4);

  await builder.getByTestId("drawn-trendline-toggle").click();
  await expect(builder.getByTestId("drawn-trendline-toggle")).toHaveAttribute("aria-pressed", "true");
  await builder.getByLabel("시퀀스 조건 적용 방향").selectOption(trendlineCase.targetSide);
  await builder.getByLabel("직접 그린 선 유형").selectOption(trendlineCase.lineSide);
  await plot.scrollIntoViewIfNeeded();
  const viewportHeight = await page.evaluate(() => window.innerHeight);
  const initialDrawingBounds = await plot.boundingBox();
  expect(initialDrawingBounds).toBeTruthy();
  if (!initialDrawingBounds) throw new Error("completed-candle plot is not measurable for trendline drawing");
  expect(initialDrawingBounds.y).toBeGreaterThanOrEqual(0);
  expect(initialDrawingBounds.y + initialDrawingBounds.height).toBeLessThanOrEqual(viewportHeight);
  for (const point of [
    { x: 0.32, y: 0.45 },
    { x: 0.52, y: 0.45 },
    { x: 0.72, y: 0.45 },
  ]) {
    // The guidance/status text wraps at 390px and can shift the chart after
    // each selection; recompute its viewport bounds before every pointer hit.
    const drawingBounds = await plot.boundingBox();
    expect(drawingBounds).toBeTruthy();
    if (!drawingBounds) throw new Error("completed-candle plot is not measurable for trendline drawing");
    const x = drawingBounds.x + drawingBounds.width * point.x;
    const y = drawingBounds.y + drawingBounds.height * point.y;
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
  }
  const trendlineSelectionCount = builder.getByTestId("candle-sequence-selection-count");
  await expect(trendlineSelectionCount).toContainText("3/3개 지점 선택됨");
  await builder.getByLabel("직접 그린 추세선 허용 오차(%)").fill("10");
  await builder.getByLabel("직접 그린 추세선 신호 방식").selectOption(trendlineCase.trigger);
  await builder.getByTestId("drawn-trendline-add-condition").click();
  const conditionStep = trendlineCase.targetSide === "long" ? "1" : "2";
  await builder.getByTestId(`strategy-step-chip-${conditionStep}`).click();
  await expect(builder.getByText("차트 지정 추세선", { exact: true })).toBeVisible();
  const trendlineSettings = builder.locator('[data-testid^="condition-settings-"]').last();
  await trendlineSettings.getByLabel(/첫 기준 봉 오프셋/).fill("3");
  await trendlineSettings.getByLabel(/둘째 기준 봉 오프셋/).fill("1");
  await trendlineSettings.getByLabel(/첫 점 종가 대비 비율/).fill("1");
  await trendlineSettings.getByLabel(/첫 점 종가 대비 끝점 비율/).fill("1.000001");
  await trendlineSettings.getByLabel("추세선 신호 방식").selectOption(trendlineCase.trigger);
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    trendlineCase.viewportWidth,
  );

  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  await reloaded.getByTestId(`strategy-row-${strategyId}`).click();
  await reloaded.getByTestId(`strategy-step-chip-${conditionStep}`).click();
  await expect(reloaded.getByText("차트 지정 추세선", { exact: true })).toBeVisible();
  const reloadedTrendlineSettings = reloaded.locator('[data-testid^="condition-settings-"]').last();
  await expect(reloadedTrendlineSettings.getByLabel(/첫 기준 봉 오프셋/)).toHaveValue("3");
  await expect(reloadedTrendlineSettings.getByLabel(/둘째 기준 봉 오프셋/)).toHaveValue("1");
  await expect(reloadedTrendlineSettings.getByLabel(/첫 점 종가 대비 비율/)).toHaveValue("1");
  await expect(reloadedTrendlineSettings.getByLabel(/첫 점 종가 대비 끝점 비율/)).toHaveValue("1.000001");
  await expect(reloadedTrendlineSettings.getByLabel("추세선 신호 방식")).toHaveValue(trendlineCase.trigger);

  const canonicalResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId)}`,
  );
  expect(canonicalResponse.ok(), await canonicalResponse.text()).toBe(true);
  const canonicalBody = await canonicalResponse.json() as {
    data?: {
      id?: string;
      ownerUserId?: string;
      strategyHash?: string;
      definition?: CanonicalStrategyDefinition;
    };
  };
  const strategy = canonicalBody.data;
  expect(strategy).toMatchObject({ id: strategyId, ownerUserId });
  expect(strategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  const canonicalDefinition = strategy?.definition;
  const trendline = canonicalDefinition?.entryConditions[trendlineCase.targetSide].children[0];
  expect(trendline).toMatchObject({
    type: "drawn_price_trendline",
    parameters: {
      trigger: trendlineCase.trigger,
      side: trendlineCase.lineSide,
      tolerance_pct: 10,
      start_offset_bars: 3,
      end_offset_bars: 1,
      start_close_ratio: 1,
      end_close_ratio: 1.000001,
    },
  });
  expect(canonicalDefinition?.entryConditions[trendlineCase.targetSide === "long" ? "short" : "long"].children).toHaveLength(0);
  if (!canonicalDefinition || !strategy?.strategyHash) throw new Error("reloaded canonical trendline is missing");

  const candles: OhlcvCandle[] = points.map((point) => ({
    openTime: point.time,
    closeTime: point.time + INTERVAL_MS - 1,
    open: point.open,
    high: point.high,
    low: point.low,
    close: point.close,
    volume: point.volume,
  }));
  const expectedSignalTimes = points.flatMap((point, bar) =>
    evaluateBuilderSignal(canonicalDefinition, {
      candles,
      bar,
      timeframe: "15m",
      baseTimeframe: "15m",
      baseBarIndex: bar,
    }) === trendlineCase.signal ? [point.time] : [],
  );
  expect(expectedSignalTimes, "pointer-drawn trendline must signal under the canonical evaluator")
    .not.toHaveLength(0);
  if (!expectedSignalTimes.length) throw new Error("pointer-drawn trendline produced no canonical signal");

  const backtestResponse = await page.request.post(`${origin}/api/rextora/backtest/run`, {
    data: {
      strategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: expectedSignalTimes[0]! - 230 * INTERVAL_MS,
      toOpenTime: latestCompletedPreviewOpenTime(points),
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
  expect(backtestBody.data?.saved).toMatchObject({
    strategyId,
    strategyHash: strategy.strategyHash,
    ownerUserId,
  });
  const runId = backtestBody.data?.saved?.id;
  expect(runId).toBeTruthy();
  const persistedResponse = await page.request.get(
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(runId!)}`,
  );
  expect(persistedResponse.ok(), await persistedResponse.text()).toBe(true);
  const persistedBody = await persistedResponse.json() as {
    data?: {
      strategyId?: string;
      strategyHash?: string;
      ownerUserId?: string;
      trades?: Array<{ entryTime?: number; signalType?: string; side?: string }>;
    };
  };
  expect(persistedBody.data).toMatchObject({ strategyId, strategyHash: strategy.strategyHash, ownerUserId });
  expect(persistedBody.data?.trades?.some((trade) =>
    trade.signalType === "CONDITION_BUILDER" &&
    trade.side === trendlineCase.signal &&
    expectedSignalTimes.includes(trade.entryTime ?? -1),
  ), JSON.stringify({ expectedSignalTimes, trades: persistedBody.data?.trades })).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    trendlineCase.viewportWidth,
  );
});
}
