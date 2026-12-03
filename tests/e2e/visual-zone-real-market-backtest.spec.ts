import { expect, test } from "@playwright/test";
import type { OhlcvCandle } from "../../src/lib/rextora/data/ohlcvTypes";
import { buildDrawnPriceLevelCondition } from "../../src/lib/rextora/strategy/conditions/drawnPriceLevel";
import { buildDrawnPriceTrendlineCondition } from "../../src/lib/rextora/strategy/conditions/drawnPriceTrendline";
import { buildDrawnPriceZoneCondition } from "../../src/lib/rextora/strategy/conditions/drawnPriceZone";
import { evaluateBuilderSignal } from "../../src/lib/rextora/strategy/conditions/evaluator";
import { defaultDefinition } from "../../src/lib/rextora/strategy/definition/validator";
import type { CandlePoint } from "../../src/lib/rextora/charts/types";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const INTERVAL_MS = 15 * 60_000;

test("a chart-authored price zone is persisted and executed by the canonical real-market Backtest", async ({ page }) => {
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
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const name = "[E2E] chart-authored price zone";
  const definition = defaultDefinition({
    strategyId: "pending",
    strategyName: name,
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  definition.risk.maxHoldBars = 12;
  const createResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name, strategyType: "condition_builder", timeframe: "15m", definition },
    headers: { Origin: origin },
  });
  expect(createResponse.ok(), await createResponse.text()).toBe(true);
  const created = await createResponse.json() as { data?: { id?: string; ownerUserId?: string; strategyHash?: string; strategyRevision?: string } };
  const strategy = created.data;
  expect(strategy?.id).toBeTruthy();
  expect(strategy?.ownerUserId).toBe(ownerUserId);

  const previewResponse = await page.request.get(
    `${origin}/api/rextora/strategies/preview?id=${encodeURIComponent(strategy!.id!)}&symbol=BTCUSDT&interval=15m`,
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

  let signalIndex: number | null = null;
  for (let index = 120; index < points.length; index += 1) {
    const condition = buildDrawnPriceZoneCondition({
      candles: points,
      fromIndex: index - 1,
      toIndex: index,
      firstPrice: points[index]!.low,
      secondPrice: points[index]!.high,
      side: "long",
      trigger: "close_inside",
      invalidateOnCloseBeyond: false,
      zoneKind: "authored_fair_value_gap",
      createId: () => "e2e-chart-price-zone",
    });
    if (!condition.ok) continue;
    const candidate = structuredClone(definition);
    candidate.entryConditions.long.children = [condition.condition];
    candidate.entryConditions.short.children = [];
    if (evaluateBuilderSignal(candidate, {
      candles,
      bar: index,
      timeframe: "15m",
      baseTimeframe: "15m",
      baseBarIndex: index,
    }) === "LONG") {
      definition.entryConditions.long.children = [condition.condition];
      definition.entryConditions.short.children = [];
      signalIndex = index;
      break;
    }
  }
  expect(signalIndex, "a finalized market candle must fall inside its explicitly drawn zone").not.toBeNull();
  if (signalIndex == null) throw new Error("No usable chart-authored zone signal was found");

  const saveResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "save", id: strategy!.id, expectedStrategyRevision: strategy!.strategyRevision, definition },
    headers: { Origin: origin },
  });
  expect(saveResponse.ok(), await saveResponse.text()).toBe(true);
  const savedStrategyBody = await saveResponse.json() as {
    data?: { id?: string; ownerUserId?: string; strategyHash?: string; definition?: { entryConditions?: { long?: { children?: unknown[] } } } };
  };
  const savedStrategy = savedStrategyBody.data;
  expect(savedStrategy).toMatchObject({ id: strategy!.id, ownerUserId });
  expect(savedStrategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  expect(savedStrategy?.definition?.entryConditions?.long?.children?.[0]).toMatchObject({
    type: "drawn_price_zone",
    parameters: { authored_zone_kind: "authored_fair_value_gap", trigger: "close_inside" },
  });

  const fromOpenTime = points[signalIndex]!.time - 230 * INTERVAL_MS;
  const toOpenTime = points[signalIndex]!.time + 20 * INTERVAL_MS;
  const backtestResponse = await page.request.post(`${origin}/api/rextora/backtest/run`, {
    data: {
      strategyId: strategy!.id,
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
  const backtest = JSON.parse(backtestText) as {
    data?: {
      report?: { dataSource?: string; tradeCount?: number; candleCount?: number; strategyHash?: string };
      saved?: { id?: string; strategyId?: string; strategyHash?: string; ownerUserId?: string };
    };
  };
  const savedRun = backtest.data?.saved;
  expect(savedRun).toMatchObject({
    strategyId: strategy!.id,
    strategyHash: savedStrategy!.strategyHash,
    ownerUserId,
  });
  expect(backtest.data?.report).toMatchObject({
    dataSource: "binance",
    strategyHash: savedStrategy!.strategyHash,
  });
  expect(backtest.data?.report?.candleCount).toBeGreaterThan(100);
  expect(backtest.data?.report?.tradeCount).toBeGreaterThan(0);

  const persistedResponse = await page.request.get(
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(savedRun!.id!)}`,
  );
  expect(persistedResponse.ok(), await persistedResponse.text()).toBe(true);
  const persisted = await persistedResponse.json() as {
    data?: {
      strategyId?: string;
      strategyHash?: string;
      ownerUserId?: string;
      trades?: Array<{ signalType?: string }>;
    };
  };
  expect(persisted.data).toMatchObject({
    strategyId: strategy!.id,
    strategyHash: savedStrategy!.strategyHash,
    ownerUserId,
  });
  expect(persisted.data?.trades?.some((trade) => trade.signalType === "CONDITION_BUILDER")).toBe(true);
});

test("chart-authored levels and trendlines retain identity through persisted canonical Backtests", async ({ page }) => {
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
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const name = "[E2E] chart-authored level and trendline";
  const definition = defaultDefinition({
    strategyId: "pending",
    strategyName: name,
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  definition.risk.maxHoldBars = 12;
  const createResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name, strategyType: "condition_builder", timeframe: "15m", definition },
    headers: { Origin: origin },
  });
  expect(createResponse.ok(), await createResponse.text()).toBe(true);
  const created = await createResponse.json() as { data?: { id?: string; ownerUserId?: string; strategyHash?: string; strategyRevision?: string } };
  const strategy = created.data;
  expect(strategy?.id).toBeTruthy();
  expect(strategy?.ownerUserId).toBe(ownerUserId);

  const previewResponse = await page.request.get(
    `${origin}/api/rextora/strategies/preview?id=${encodeURIComponent(strategy!.id!)}&symbol=BTCUSDT&interval=15m`,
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

  const cases = [
    {
      type: "drawn_price_level",
      build: (index: number) => buildDrawnPriceLevelCondition({
        candles: points,
        anchorIndex: index - 1,
        signalIndex: index,
        price: points[index]!.close,
        trigger: "touch" as const,
        touchTolerancePct: 0.25,
        createId: () => "e2e-chart-price-level",
      }),
    },
    {
      type: "drawn_price_trendline",
      build: (index: number) => buildDrawnPriceTrendlineCondition({
        candles: points,
        startIndex: index - 2,
        endIndex: index - 1,
        signalIndex: index,
        startPrice: points[index - 2]!.close,
        endPrice: points[index - 1]!.close,
        side: "support",
        tolerancePct: 10,
        trigger: "touch",
        createId: () => "e2e-chart-price-trendline",
      }),
    },
  ] as const;

  for (const ruleCase of cases) {
    let signalIndex: number | null = null;
    for (let index = 122; index < points.length; index += 1) {
      const built = ruleCase.build(index);
      if (!built.ok) continue;
      const candidate = structuredClone(definition);
      candidate.entryConditions.long.children = [built.condition];
      candidate.entryConditions.short.children = [];
      if (evaluateBuilderSignal(candidate, {
        candles,
        bar: index,
        timeframe: "15m",
        baseTimeframe: "15m",
        baseBarIndex: index,
      }) === "LONG") {
        definition.entryConditions.long.children = [built.condition];
        definition.entryConditions.short.children = [];
        signalIndex = index;
        break;
      }
    }
    expect(signalIndex, `a finalized candle must satisfy the authored ${ruleCase.type} rule`).not.toBeNull();
    if (signalIndex == null) throw new Error(`No usable ${ruleCase.type} signal was found`);

    const saveResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
      data: { action: "save", id: strategy!.id, expectedStrategyRevision: strategy!.strategyRevision, definition },
      headers: { Origin: origin },
    });
    expect(saveResponse.ok(), await saveResponse.text()).toBe(true);
    const savedBody = await saveResponse.json() as {
      data?: { id?: string; ownerUserId?: string; strategyHash?: string; definition?: { entryConditions?: { long?: { children?: Array<{ type?: string; parameters?: Record<string, unknown> }> } } } };
    };
    const savedStrategy = savedBody.data;
    expect(savedStrategy).toMatchObject({ id: strategy!.id, ownerUserId });
    expect(savedStrategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
    expect(savedStrategy?.definition?.entryConditions?.long?.children?.[0]).toMatchObject({
      type: ruleCase.type,
      ...(ruleCase.type === "drawn_price_level" ? { parameters: { touch_tolerance_pct: 0.25 } } : {}),
    });

    const backtestResponse = await page.request.post(`${origin}/api/rextora/backtest/run`, {
      data: {
        strategyId: strategy!.id,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromOpenTime: points[signalIndex]!.time - 230 * INTERVAL_MS,
        toOpenTime: points[signalIndex]!.time + 20 * INTERVAL_MS,
        balance: 10_000,
        save: true,
      },
      headers: { Origin: origin },
    });
    const text = await backtestResponse.text();
    expect(backtestResponse.ok(), text).toBe(true);
    const backtest = JSON.parse(text) as {
      data?: {
        report?: { dataSource?: string; tradeCount?: number; strategyHash?: string };
        saved?: { id?: string; strategyId?: string; strategyHash?: string; ownerUserId?: string };
      };
    };
    const savedRun = backtest.data?.saved;
    expect(savedRun).toMatchObject({
      strategyId: strategy!.id,
      strategyHash: savedStrategy!.strategyHash,
      ownerUserId,
    });
    expect(backtest.data?.report).toMatchObject({ dataSource: "binance", strategyHash: savedStrategy!.strategyHash });
    expect(backtest.data?.report?.tradeCount).toBeGreaterThan(0);

    const persistedResponse = await page.request.get(
      `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(savedRun!.id!)}`,
    );
    expect(persistedResponse.ok(), await persistedResponse.text()).toBe(true);
    const persisted = await persistedResponse.json() as {
      data?: { strategyId?: string; strategyHash?: string; ownerUserId?: string; trades?: Array<{ signalType?: string }> };
    };
    expect(persisted.data).toMatchObject({
      strategyId: strategy!.id,
      strategyHash: savedStrategy!.strategyHash,
      ownerUserId,
    });
    expect(persisted.data?.trades?.some((trade) => trade.signalType === "CONDITION_BUILDER")).toBe(true);
  }
});
