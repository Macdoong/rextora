import { expect, test } from "@playwright/test";
import type { OhlcvCandle } from "../../src/lib/rextora/data/ohlcvTypes";
import { buildCandleSequenceConditions } from "../../src/lib/rextora/strategy/conditions/candleSequenceDrawing";
import { evaluateBuilderSignal } from "../../src/lib/rextora/strategy/conditions/evaluator";
import { defaultDefinition } from "../../src/lib/rextora/strategy/definition/validator";
import type { ConditionGroup } from "../../src/lib/rextora/strategy/definition/types";
import type { CandlePoint } from "../../src/lib/rextora/charts/types";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const INTERVAL_MS = 15 * 60_000;

test("an exact chart-derived candle pattern is detected by the canonical real-market Backtest", async ({ page }) => {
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

  const name = "[E2E] exact chart-derived market pattern";
  const definition = defaultDefinition({
    strategyId: "pending",
    strategyName: name,
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  definition.risk.maxHoldBars = 12;
  const createResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "create",
      name,
      strategyType: "condition_builder",
      timeframe: "15m",
      definition,
    },
    headers: { Origin: origin },
  });
  expect(createResponse.ok(), await createResponse.text()).toBe(true);
  const created = (await createResponse.json()) as {
    data?: { id?: string; ownerUserId?: string; strategyHash?: string; strategyRevision?: string };
  };
  const strategy = created.data;
  expect(strategy?.id).toBeTruthy();
  expect(strategy?.ownerUserId).toBe(ownerUserId);

  const previewResponse = await page.request.get(
    `${origin}/api/rextora/strategies/preview?id=${encodeURIComponent(strategy!.id!)}&symbol=BTCUSDT&interval=15m`,
  );
  expect(previewResponse.ok(), await previewResponse.text()).toBe(true);
  const preview = (await previewResponse.json()) as {
    data?: { source?: string; candles?: CandlePoint[] };
  };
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
  const fromIndexOffset = 100;
  const futureIndexOffset = 50;
  let anchorIndex: number | null = null;
  let patternGroup: ConditionGroup | null = null;
  const firstCandidate = points.length - 70;
  const lastCandidate = points.length - 115;
  for (let index = firstCandidate; index >= lastCandidate; index -= 1) {
    const built = buildCandleSequenceConditions(points, [index - 2, index - 1, index], 0);
    if (!built.ok) continue;
    const candidateDefinition = structuredClone(definition);
    candidateDefinition.entryConditions.long.children = [built.group];
    candidateDefinition.entryConditions.short.children = [];
    const matchingBars: number[] = [];
    for (let bar = index - fromIndexOffset; bar <= index + futureIndexOffset; bar += 1) {
      if (evaluateBuilderSignal(candidateDefinition, {
        candles,
        bar,
        timeframe: "15m",
        baseTimeframe: "15m",
        baseBarIndex: bar,
      }) === "LONG") {
        matchingBars.push(bar);
      }
    }
    if (matchingBars[0] === index) {
      anchorIndex = index;
      patternGroup = built.group;
      definition.entryConditions.long.children = [built.group];
      definition.entryConditions.short.children = [];
      break;
    }
  }
  expect(anchorIndex, "a non-doji finalized candle sequence must be found in the real preview").not.toBeNull();
  if (anchorIndex == null) throw new Error("No usable chart-derived candle sequence was found");
  expect(evaluateBuilderSignal(definition, {
    candles,
    bar: anchorIndex,
    timeframe: "15m",
    baseTimeframe: "15m",
    baseBarIndex: anchorIndex,
  })).toBe("LONG");

  const saveResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "save", id: strategy!.id, expectedStrategyRevision: strategy!.strategyRevision, definition },
    headers: { Origin: origin },
  });
  expect(saveResponse.ok(), await saveResponse.text()).toBe(true);
  const savedStrategyBody = await saveResponse.json() as {
    data?: { id?: string; ownerUserId?: string; strategyHash?: string; definition?: unknown };
  };
  const savedStrategy = savedStrategyBody.data;
  expect(savedStrategy).toMatchObject({ id: strategy!.id, ownerUserId });
  expect(savedStrategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  expect(savedStrategy?.definition).toBeTruthy();

  // The canonical Backtest requires 200 completed candles for indicator
  // warm-up; the chart preview is only 180 candles, so request additional
  // earlier market history while keeping the signal anchor unchanged.
  const fromOpenTime = points[anchorIndex]!.time - 230 * INTERVAL_MS;
  const toOpenTime = points[anchorIndex + futureIndexOffset]!.time;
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
      trades?: Array<{ entryTime?: number; signalType?: string }>;
    };
  };
  expect(persisted.data).toMatchObject({
    strategyId: strategy!.id,
    strategyHash: savedStrategy!.strategyHash,
    ownerUserId,
  });
  expect(persisted.data?.trades?.some((trade) =>
    trade.signalType === "CONDITION_BUILDER" && trade.entryTime === points[anchorIndex]!.time,
  )).toBe(true);
  expect(patternGroup).toBeTruthy();
});
