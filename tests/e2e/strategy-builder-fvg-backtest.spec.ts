import { expect, test } from "@playwright/test";
import type { OhlcvCandle } from "../../src/lib/rextora/data/ohlcvTypes";
import type { CandlePoint } from "../../src/lib/rextora/charts/types";
import { evaluateBuilderSignal } from "../../src/lib/rextora/strategy/conditions/evaluator";
import { defaultDefinition } from "../../src/lib/rextora/strategy/definition/validator";
import type { CanonicalStrategyDefinition } from "../../src/lib/rextora/strategy/definition/types";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const INTERVAL_MS = 15 * 60_000;

function latestCompletedBacktestToOpenTime(points: CandlePoint[]): number {
  const latestPreviewOpenTime = points.at(-1)?.time;
  if (typeof latestPreviewOpenTime !== "number") {
    throw new Error("completed preview candle is required for Backtest window");
  }
  const latestCompletedOpenTime =
    Math.floor(Date.now() / INTERVAL_MS) * INTERVAL_MS - INTERVAL_MS;
  return Math.min(latestPreviewOpenTime, latestCompletedOpenTime);
}

test("Builder-created detector conditions survive reload and execute through canonical Backtest", async ({ page }) => {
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

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder).toBeVisible();
  const createResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/strategies") && response.request().method() === "POST",
  );
  await builder.getByTestId("strategy-create").click();
  const createResponse = await createResponsePromise;
  expect(createResponse.ok(), await createResponse.text()).toBe(true);
  const createBody = await createResponse.json() as { data?: { id?: string } };
  const rowId = createBody.data?.id ? `strategy-row-${createBody.data.id}` : null;
  expect(rowId).toBeTruthy();
  if (!rowId) throw new Error("new isolated condition-builder strategy was not found");
  await expect(builder.getByTestId(rowId)).toHaveClass(/border-sky-500/);

  await builder.getByTestId("strategy-step-chip-1").click();
  await expect(builder.getByText("조건이 없습니다. 조건을 추가하세요.", { exact: true })).toBeVisible();
  const addCondition = builder.getByRole("combobox", { name: /조건 추가/ }).first();
  await addCondition.selectOption("bullish_fvg");
  await builder.getByLabel("최소 갭 절대값 (가격 단위)").fill("0");
  await builder.getByLabel("최소 갭(%)").fill("0");
  await builder.getByLabel("최소 ATR 배수").fill("0");
  await builder.getByLabel("필요한 갭 채움 비율(%)").fill("0");
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  const selectedRow = reloaded.locator(`[data-testid="${rowId}"]`);
  await selectedRow.click();
  await reloaded.getByTestId("strategy-step-chip-1").click();
  await expect(reloaded.getByLabel("최소 갭 절대값 (가격 단위)")).toHaveValue("0");
  await expect(reloaded.getByLabel("필요한 갭 채움 비율(%)")).toHaveValue("0");

  const strategyId = rowId.replace(/^strategy-row-/, "");
  const strategyResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId)}`,
  );
  expect(strategyResponse.ok(), await strategyResponse.text()).toBe(true);
  const strategyBody = await strategyResponse.json() as {
    data?: {
      id?: string;
      ownerUserId?: string;
      strategyHash?: string;
      definition?: CanonicalStrategyDefinition;
    };
  };
  const strategy = strategyBody.data;
  expect(strategy?.id).toBe(strategyId);
  expect(strategy?.ownerUserId).toBe(ownerUserId);
  expect(strategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  const definition = strategy?.definition;
  expect(definition?.entryConditions.long.children).toHaveLength(1);
  expect(definition?.entryConditions.long.children[0]).toMatchObject({
    type: "bullish_fvg",
    parameters: {
      min_gap_abs: 0,
      min_gap_pct: 0,
      atr_relative_mult: 0,
      partial_fill_pct: 0,
    },
  });
  expect(definition?.entryConditions.short.children).toHaveLength(0);
  if (!definition || !strategy?.id || !strategy.strategyHash) {
    throw new Error("reloaded canonical strategy identity or definition is missing");
  }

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
    evaluateBuilderSignal(definition, {
      candles,
      bar,
      timeframe: "15m",
      baseTimeframe: "15m",
      baseBarIndex: bar,
    }) === "LONG" ? [point.time] : [],
  );
  expect(expectedSignalTimes, "the persisted bullish_fvg leaf should match a completed Binance candle window").not.toHaveLength(0);
  if (expectedSignalTimes.length === 0) throw new Error("no canonical bullish FVG signal was found in the real preview window");

  const fromOpenTime = expectedSignalTimes[0]! - 230 * INTERVAL_MS;
  const toOpenTime = latestCompletedBacktestToOpenTime(points);
  const backtestResponse = await page.request.post(`${origin}/api/rextora/backtest/run`, {
    data: {
      strategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime,
      toOpenTime,
      balance: 10_000,
      save: true,
    },
    headers: { Origin: origin },
  });
  const backtestText = await backtestResponse.text();
  expect(backtestResponse.ok(), backtestText).toBe(true);
  const backtestBody = JSON.parse(backtestText) as {
    data?: {
      report?: { dataSource?: string; tradeCount?: number; strategyHash?: string };
      saved?: { id?: string; strategyId?: string; strategyHash?: string; ownerUserId?: string };
    };
  };
  expect(backtestBody.data?.saved).toMatchObject({
    strategyId,
    strategyHash: strategy.strategyHash,
    ownerUserId,
  });
  expect(backtestBody.data?.report).toMatchObject({
    dataSource: "binance",
    strategyHash: strategy.strategyHash,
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
      trades?: Array<{ entryTime?: number; signalType?: string }>;
    };
  };
  expect(persistedBody.data).toMatchObject({
    strategyId,
    strategyHash: strategy.strategyHash,
    ownerUserId,
  });
  expect(persistedBody.data?.trades?.some((trade) =>
    trade.signalType === "CONDITION_BUILDER" && expectedSignalTimes.includes(trade.entryTime ?? -1),
  ), JSON.stringify({ expectedSignalTimes, trades: persistedBody.data?.trades?.map((trade) => ({
    entryTime: trade.entryTime,
    signalType: trade.signalType,
  })) })).toBe(true);

  await reloaded.getByTestId("strategy-step-chip-0").click();
  const createObResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/strategies") && response.request().method() === "POST",
  );
  await reloaded.getByTestId("strategy-create").click();
  const createObResponse = await createObResponsePromise;
  expect(createObResponse.ok(), await createObResponse.text()).toBe(true);
  const createObBody = await createObResponse.json() as { data?: { id?: string } };
  const obRowId = createObBody.data?.id ? `strategy-row-${createObBody.data.id}` : null;
  expect(obRowId).toBeTruthy();
  if (!obRowId) throw new Error("new isolated order-block strategy was not found");

  await expect(reloaded.getByTestId(obRowId)).toHaveClass(/border-sky-500/);
  await reloaded.getByTestId("strategy-step-chip-1").click();
  await expect(reloaded.getByText("조건이 없습니다. 조건을 추가하세요.", { exact: true })).toBeVisible();
  const obAddCondition = reloaded.getByRole("combobox", { name: /조건 추가/ }).first();
  await obAddCondition.selectOption("bullish_order_block");
  await reloaded.getByLabel("구간 채움 비율(%)").fill("0");
  await reloaded.getByLabel("최소 충격 ATR 배수").fill("0");
  await reloaded.getByLabel("최소 충격(%)").fill("0");
  await reloaded.getByLabel("최소 거래량 배수").fill("0");
  await reloaded.getByLabel("최대 유효 봉").fill("180");
  await reloaded.getByLabel("구간 종가 이탈 시 무효화").uncheck();
  await reloaded.getByLabel("첫 접촉만").uncheck();
  await reloaded.getByLabel("블록 내부 진입").uncheck();
  await reloaded.getByTestId("strategy-save").click();
  await expect(reloaded.getByText("저장되었습니다.")).toBeVisible();

  await page.reload();
  const reloadedWithOb = page.getByTestId("strategy-builder");
  await reloadedWithOb.getByTestId("strategy-step-chip-0").click();
  const selectedObRow = reloadedWithOb.locator(`[data-testid="${obRowId}"]`);
  await selectedObRow.click();
  await reloadedWithOb.getByTestId("strategy-step-chip-1").click();
  await expect(reloadedWithOb.getByLabel("최소 충격 ATR 배수")).toHaveValue("0");
  await expect(reloadedWithOb.getByLabel("최대 유효 봉")).toHaveValue("180");

  const obStrategyId = obRowId.replace(/^strategy-row-/, "");
  const obStrategyResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(obStrategyId)}`,
  );
  expect(obStrategyResponse.ok(), await obStrategyResponse.text()).toBe(true);
  const obStrategyBody = await obStrategyResponse.json() as {
    data?: {
      id?: string;
      ownerUserId?: string;
      strategyHash?: string;
      definition?: CanonicalStrategyDefinition;
    };
  };
  const obStrategy = obStrategyBody.data;
  expect(obStrategy?.id).toBe(obStrategyId);
  expect(obStrategy?.ownerUserId).toBe(ownerUserId);
  expect(obStrategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  const obDefinition = obStrategy?.definition;
  expect(obDefinition?.entryConditions.long.children).toHaveLength(1);
  expect(obDefinition?.entryConditions.long.children[0]).toMatchObject({
    type: "bullish_order_block",
    parameters: {
      mitigation_pct: 0,
      min_impulse_atr_mult: 0,
      min_impulse_pct: 0,
      min_volume_mult: 0,
      max_age_bars: 180,
      invalidate_on_close_beyond: false,
      first_touch_only: false,
      entry_inside_block: false,
    },
  });
  expect(obDefinition?.entryConditions.short.children).toHaveLength(0);
  if (!obDefinition || !obStrategy?.strategyHash) {
    throw new Error("reloaded canonical order-block definition is missing");
  }

  const obPreviewResponse = await page.request.get(
    `${origin}/api/rextora/strategies/preview?id=${encodeURIComponent(obStrategyId)}&symbol=BTCUSDT&interval=15m`,
  );
  expect(obPreviewResponse.ok(), await obPreviewResponse.text()).toBe(true);
  const obPreviewBody = await obPreviewResponse.json() as {
    data?: { source?: string; candles?: CandlePoint[] };
  };
  expect(obPreviewBody.data?.source).toBe("binance");
  const obPoints = obPreviewBody.data?.candles ?? [];
  const obCandles: OhlcvCandle[] = obPoints.map((point) => ({
    openTime: point.time,
    closeTime: point.time + INTERVAL_MS - 1,
    open: point.open,
    high: point.high,
    low: point.low,
    close: point.close,
    volume: point.volume,
  }));
  const obSignalTimes = obPoints.flatMap((point, bar) =>
    evaluateBuilderSignal(obDefinition, {
      candles: obCandles,
      bar,
      timeframe: "15m",
      baseTimeframe: "15m",
      baseBarIndex: bar,
    }) === "LONG" ? [point.time] : [],
  );
  expect(obSignalTimes, "the persisted bullish_order_block leaf should match a completed Binance candle window")
    .not.toHaveLength(0);
  if (obSignalTimes.length === 0) throw new Error("no canonical bullish order-block signal was found in the real preview window");

  const obBacktestResponse = await page.request.post(`${origin}/api/rextora/backtest/run`, {
    data: {
      strategyId: obStrategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: obSignalTimes[0]! - 230 * INTERVAL_MS,
      toOpenTime: latestCompletedBacktestToOpenTime(obPoints),
      balance: 10_000,
      save: true,
    },
    headers: { Origin: origin },
  });
  const obBacktestText = await obBacktestResponse.text();
  expect(obBacktestResponse.ok(), obBacktestText).toBe(true);
  const obBacktestBody = JSON.parse(obBacktestText) as {
    data?: { saved?: { id?: string; strategyId?: string; strategyHash?: string; ownerUserId?: string } };
  };
  expect(obBacktestBody.data?.saved).toMatchObject({
    strategyId: obStrategyId,
    strategyHash: obStrategy.strategyHash,
    ownerUserId,
  });
  const obRunId = obBacktestBody.data?.saved?.id;
  expect(obRunId).toBeTruthy();
  const obPersistedResponse = await page.request.get(
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(obRunId!)}`,
  );
  expect(obPersistedResponse.ok(), await obPersistedResponse.text()).toBe(true);
  const obPersistedBody = await obPersistedResponse.json() as {
    data?: {
      strategyId?: string;
      strategyHash?: string;
      ownerUserId?: string;
      trades?: Array<{ entryTime?: number; signalType?: string }>;
    };
  };
  expect(obPersistedBody.data).toMatchObject({
    strategyId: obStrategyId,
    strategyHash: obStrategy.strategyHash,
    ownerUserId,
  });
  expect(obPersistedBody.data?.trades?.some((trade) =>
    trade.signalType === "CONDITION_BUILDER" && obSignalTimes.includes(trade.entryTime ?? -1),
  ), JSON.stringify({ obSignalTimes, trades: obPersistedBody.data?.trades?.map((trade) => ({
    entryTime: trade.entryTime,
    signalType: trade.signalType,
  })) })).toBe(true);
});

test("Builder-created bearish FVG stays a short-only canonical condition through reload and Backtest", async ({ page }) => {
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

  const name = `[E2E] bearish FVG short-only ${Date.now()}`;
  const emptyDefinition = defaultDefinition({
    strategyId: "pending",
    strategyName: name,
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  const createResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name, strategyType: "condition_builder", timeframe: "15m", definition: emptyDefinition },
    headers: { Origin: origin, "Idempotency-Key": crypto.randomUUID() },
  });
  expect(createResponse.ok(), await createResponse.text()).toBe(true);
  const createBody = await createResponse.json() as { data?: { id?: string; ownerUserId?: string } };
  const strategyId = createBody.data?.id;
  expect(createBody.data?.ownerUserId).toBe(ownerUserId);
  expect(strategyId).toBeTruthy();
  if (!strategyId) throw new Error("isolated bearish FVG strategy was not created");
  const rowId = `strategy-row-${strategyId}`;

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder).toBeVisible();
  await builder.getByTestId(rowId).click();
  await builder.getByTestId("strategy-step-chip-2").click();
  await expect(builder.getByText("조건이 없습니다. 조건을 추가하세요.", { exact: true })).toBeVisible();
  const addCondition = builder.getByRole("combobox", { name: /에 조건 추가$/ }).last();
  await addCondition.selectOption("bearish_fvg");
  await builder.getByLabel("최소 갭 절대값 (가격 단위)").fill("0");
  await builder.getByLabel("최소 갭(%)").fill("0");
  await builder.getByLabel("최소 ATR 배수").fill("0");
  await builder.getByLabel("필요한 갭 채움 비율(%)").fill("0");
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  await reloaded.getByTestId(rowId).click();
  await reloaded.getByTestId("strategy-step-chip-2").click();
  await expect(reloaded.getByLabel("최소 갭 절대값 (가격 단위)")).toHaveValue("0");

  const strategyResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId)}`,
  );
  expect(strategyResponse.ok(), await strategyResponse.text()).toBe(true);
  const strategyBody = await strategyResponse.json() as {
    data?: {
      id?: string;
      ownerUserId?: string;
      strategyHash?: string;
      definition?: CanonicalStrategyDefinition;
    };
  };
  const strategy = strategyBody.data;
  expect(strategy).toMatchObject({ id: strategyId, ownerUserId });
  expect(strategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  const definition = strategy?.definition;
  expect(definition?.entryConditions.short.children).toHaveLength(1);
  expect(definition?.entryConditions.short.children[0]).toMatchObject({
    type: "bearish_fvg",
    parameters: {
      min_gap_abs: 0,
      min_gap_pct: 0,
      atr_relative_mult: 0,
      partial_fill_pct: 0,
    },
  });
  expect(definition?.entryConditions.long.children).toHaveLength(0);
  if (!definition || !strategy?.strategyHash) throw new Error("reloaded short-only canonical FVG is missing");

  const previewResponse = await page.request.get(
    `${origin}/api/rextora/strategies/preview?id=${encodeURIComponent(strategyId)}&symbol=BTCUSDT&interval=15m`,
  );
  expect(previewResponse.ok(), await previewResponse.text()).toBe(true);
  const previewBody = await previewResponse.json() as { data?: { source?: string; candles?: CandlePoint[] } };
  expect(previewBody.data?.source).toBe("binance");
  const points = previewBody.data?.candles ?? [];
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
    evaluateBuilderSignal(definition, {
      candles,
      bar,
      timeframe: "15m",
      baseTimeframe: "15m",
      baseBarIndex: bar,
    }) === "SHORT" ? [point.time] : [],
  );
  expect(expectedSignalTimes, "the persisted bearish_fvg leaf should match a completed Binance candle window").not.toHaveLength(0);
  if (expectedSignalTimes.length === 0) throw new Error("no canonical bearish FVG signal was found in the real preview window");

  const backtestResponse = await page.request.post(`${origin}/api/rextora/backtest/run`, {
    data: {
      strategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: expectedSignalTimes[0]! - 230 * INTERVAL_MS,
      toOpenTime: latestCompletedBacktestToOpenTime(points),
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
  expect(backtestBody.data?.saved).toMatchObject({ strategyId, strategyHash: strategy.strategyHash, ownerUserId });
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
    trade.signalType === "CONDITION_BUILDER" && trade.side === "SHORT" && expectedSignalTimes.includes(trade.entryTime ?? -1),
  ), JSON.stringify({ expectedSignalTimes, trades: persistedBody.data?.trades })).toBe(true);
});

test("Builder-created bearish order block stays a short-only canonical condition through reload and Backtest", async ({ page }) => {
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

  const name = `[E2E] bearish order block short-only ${Date.now()}`;
  const emptyDefinition = defaultDefinition({
    strategyId: "pending",
    strategyName: name,
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  const createResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name, strategyType: "condition_builder", timeframe: "15m", definition: emptyDefinition },
    headers: { Origin: origin, "Idempotency-Key": crypto.randomUUID() },
  });
  expect(createResponse.ok(), await createResponse.text()).toBe(true);
  const createBody = await createResponse.json() as { data?: { id?: string; ownerUserId?: string } };
  const strategyId = createBody.data?.id;
  expect(createBody.data?.ownerUserId).toBe(ownerUserId);
  expect(strategyId).toBeTruthy();
  if (!strategyId) throw new Error("isolated bearish order-block strategy was not created");
  const rowId = `strategy-row-${strategyId}`;

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder).toBeVisible();
  await builder.getByTestId(rowId).click();
  await builder.getByTestId("strategy-step-chip-2").click();
  await expect(builder.getByText("조건이 없습니다. 조건을 추가하세요.", { exact: true })).toBeVisible();
  const addCondition = builder.getByRole("combobox", { name: /에 조건 추가$/ }).last();
  await addCondition.selectOption("bearish_order_block");
  await builder.getByLabel("구간 채움 비율(%)").fill("0");
  await builder.getByLabel("최소 충격 ATR 배수").fill("0");
  await builder.getByLabel("최소 충격(%)").fill("0");
  await builder.getByLabel("최소 거래량 배수").fill("0");
  await builder.getByLabel("최대 유효 봉").fill("180");
  await builder.getByLabel("구간 종가 이탈 시 무효화").uncheck();
  await builder.getByLabel("첫 접촉만").uncheck();
  await builder.getByLabel("블록 내부 진입").uncheck();
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  await reloaded.getByTestId(rowId).click();
  await reloaded.getByTestId("strategy-step-chip-2").click();
  await expect(reloaded.getByLabel("최소 충격 ATR 배수")).toHaveValue("0");
  await expect(reloaded.getByLabel("최대 유효 봉")).toHaveValue("180");

  const strategyResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId)}`,
  );
  expect(strategyResponse.ok(), await strategyResponse.text()).toBe(true);
  const strategyBody = await strategyResponse.json() as {
    data?: { id?: string; ownerUserId?: string; strategyHash?: string; definition?: CanonicalStrategyDefinition };
  };
  const strategy = strategyBody.data;
  expect(strategy).toMatchObject({ id: strategyId, ownerUserId });
  expect(strategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  const definition = strategy?.definition;
  expect(definition?.entryConditions.short.children).toHaveLength(1);
  expect(definition?.entryConditions.short.children[0]).toMatchObject({
    type: "bearish_order_block",
    parameters: {
      mitigation_pct: 0,
      min_impulse_atr_mult: 0,
      min_impulse_pct: 0,
      min_volume_mult: 0,
      max_age_bars: 180,
      invalidate_on_close_beyond: false,
      first_touch_only: false,
      entry_inside_block: false,
    },
  });
  expect(definition?.entryConditions.long.children).toHaveLength(0);
  if (!definition || !strategy?.strategyHash) throw new Error("reloaded short-only canonical order block is missing");

  const previewResponse = await page.request.get(
    `${origin}/api/rextora/strategies/preview?id=${encodeURIComponent(strategyId)}&symbol=BTCUSDT&interval=15m`,
  );
  expect(previewResponse.ok(), await previewResponse.text()).toBe(true);
  const previewBody = await previewResponse.json() as { data?: { source?: string; candles?: CandlePoint[] } };
  expect(previewBody.data?.source).toBe("binance");
  const points = previewBody.data?.candles ?? [];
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
    evaluateBuilderSignal(definition, {
      candles,
      bar,
      timeframe: "15m",
      baseTimeframe: "15m",
      baseBarIndex: bar,
    }) === "SHORT" ? [point.time] : [],
  );
  expect(expectedSignalTimes, "the persisted bearish_order_block leaf should match a completed Binance candle window")
    .not.toHaveLength(0);
  if (expectedSignalTimes.length === 0) throw new Error("no canonical bearish order-block signal was found in the real preview window");

  const backtestResponse = await page.request.post(`${origin}/api/rextora/backtest/run`, {
    data: {
      strategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: expectedSignalTimes[0]! - 230 * INTERVAL_MS,
      toOpenTime: latestCompletedBacktestToOpenTime(points),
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
  expect(backtestBody.data?.saved).toMatchObject({ strategyId, strategyHash: strategy.strategyHash, ownerUserId });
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
    trade.side === "SHORT" &&
    expectedSignalTimes.includes(trade.entryTime ?? -1),
  ), JSON.stringify({ expectedSignalTimes, trades: persistedBody.data?.trades })).toBe(true);
});
