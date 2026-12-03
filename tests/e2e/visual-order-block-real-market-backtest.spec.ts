import { expect, test } from "@playwright/test";
import type { OhlcvCandle } from "../../src/lib/rextora/data/ohlcvTypes";
import { buildDrawnPriceZoneCondition } from "../../src/lib/rextora/strategy/conditions/drawnPriceZone";
import { evaluateBuilderSignal } from "../../src/lib/rextora/strategy/conditions/evaluator";
import { defaultDefinition } from "../../src/lib/rextora/strategy/definition/validator";
import type { CanonicalStrategyDefinition } from "../../src/lib/rextora/strategy/definition/types";
import type { CandlePoint } from "../../src/lib/rextora/charts/types";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const INTERVAL_MS = 15 * 60_000;

test("a compiled authored order-block zone is persisted and executed by the canonical real-market Backtest", async ({ page }) => {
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

  const name = "[E2E] compiled authored order-block zone";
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
      zoneKind: "authored_order_block",
      createId: () => "e2e-chart-authored-order-block",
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
  expect(signalIndex, "a finalized market candle must satisfy the explicitly drawn order-block zone").not.toBeNull();
  if (signalIndex == null) throw new Error("No usable chart-authored order-block signal was found");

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
    parameters: {
      authored_zone_kind: "authored_order_block",
      side: "long",
      trigger: "close_inside",
      anchor_offset_bars: 1,
    },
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
  const backtestText = await backtestResponse.text();
  expect(backtestResponse.ok(), backtestText).toBe(true);
  const backtest = JSON.parse(backtestText) as {
    data?: {
      report?: { dataSource?: string; tradeCount?: number; candleCount?: number; strategyHash?: string };
      saved?: { id?: string; strategyId?: string; strategyHash?: string; ownerUserId?: string };
    };
  };
  expect(backtest.data?.saved).toMatchObject({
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
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(backtest.data!.saved!.id!)}`,
  );
  expect(persistedResponse.ok(), await persistedResponse.text()).toBe(true);
  const persisted = await persistedResponse.json() as {
    data?: {
      strategyId?: string;
      strategyHash?: string;
      strategyRevision?: string;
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

for (const zoneCase of [
  {
    kind: "authored_order_block",
    name: "order-block",
    label: "사용자 지정 오더블럭 구간",
    side: "long",
    firstTouchOnly: true,
  },
  {
    kind: "authored_order_block",
    name: "short-order-block",
    label: "사용자 지정 오더블럭 구간",
    side: "short",
    firstTouchOnly: true,
  },
  {
    kind: "authored_fair_value_gap",
    name: "fair-value-gap",
    label: "사용자 지정 FVG 구간",
    side: "short",
    firstTouchOnly: false,
  },
  {
    kind: "authored_fair_value_gap",
    name: "first-touch-fair-value-gap",
    label: "사용자 지정 FVG 구간",
    side: "short",
    firstTouchOnly: true,
  },
  {
    kind: "custom_zone",
    name: "custom-price-zone",
    label: "차트 지정 가격 구간",
    side: "long",
    firstTouchOnly: false,
  },
  {
    kind: "custom_zone",
    name: "short-custom-price-zone",
    label: "차트 지정 가격 구간",
    side: "short",
    firstTouchOnly: false,
  },
  {
    kind: "custom_zone",
    name: "wick-touch-price-zone",
    label: "차트 지정 가격 구간",
    side: "long",
    trigger: "touch",
    firstTouchOnly: false,
  },
] as const) {
test(`a browser-drawn ${zoneCase.name} zone survives reload and executes through the canonical Backtest`, async ({ page }) => {
  test.setTimeout(120_000);
  const conditionStep = zoneCase.side === "long" ? "1" : "2";
  const expectedSignal = zoneCase.side === "long" ? "LONG" : "SHORT";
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
    data: { action: "create", name: `[E2E] mouse-drawn ${zoneCase.name} ${Date.now()}`, strategyType: "condition_builder", timeframe: "15m" },
    headers: { Origin: origin },
  });
  expect(createdResponse.ok(), await createdResponse.text()).toBe(true);
  const created = await createdResponse.json() as { data?: { id?: string; ownerUserId?: string } };
  const strategyId = created.data?.id;
  expect(strategyId).toBeTruthy();
  expect(created.data?.ownerUserId).toBeTruthy();

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await builder.getByTestId(`strategy-row-${strategyId}`).click();
  await builder.getByTestId("strategy-step-chip-5").click();
  await builder.getByRole("button", { name: "차트 미리보기" }).click();
  await expect(builder.getByTestId("strategy-preview-data-source")).toContainText(
    "실제 Binance 완료 캔들 기반 미리보기",
    { timeout: 20_000 },
  );
  const preDrawPreviewResponse = await page.request.get(
    `${origin}/api/rextora/strategies/preview?id=${encodeURIComponent(strategyId!)}&symbol=BTCUSDT&interval=15m`,
  );
  expect(preDrawPreviewResponse.ok(), await preDrawPreviewResponse.text()).toBe(true);
  const preDrawPreview = await preDrawPreviewResponse.json() as { data?: { source?: string; candles?: CandlePoint[] } };
  expect(preDrawPreview.data?.source).toBe("binance");
  const preDrawPoints = preDrawPreview.data?.candles ?? [];
  expect(preDrawPoints.length).toBeGreaterThan(140);
  let zonePlan: { signalIndex: number; lowRatio: number; highRatio: number } | null = null;
  if (zoneCase.firstTouchOnly || zoneCase.trigger === "touch") {
    const preDrawCandles: OhlcvCandle[] = preDrawPoints.map((point) => ({
      openTime: point.time,
      closeTime: point.time + INTERVAL_MS - 1,
      open: point.open,
      high: point.high,
      low: point.low,
      close: point.close,
      volume: point.volume,
    }));
    const offset = 2;
    for (let index = 120; index < preDrawCandles.length; index += 1) {
      const anchor = preDrawCandles[index - offset];
      const previous = preDrawCandles[index - 1];
      const current = preDrawCandles[index];
      if (!anchor || !previous || !current || anchor.close <= 0) continue;
      if (zoneCase.firstTouchOnly) {
        const centerRatio = current.close / anchor.close;
        const lowRatio = Number((centerRatio * (1 - 0.000001)).toPrecision(14));
        const highRatio = Number((centerRatio * (1 + 0.000001)).toPrecision(14));
        const zoneLow = anchor.close * lowRatio;
        const zoneHigh = anchor.close * highRatio;
        const currentClosesInside = current.close >= zoneLow && current.close <= zoneHigh;
        const previousTouches = previous.low <= zoneHigh && previous.high >= zoneLow;
        if (currentClosesInside && !previousTouches) {
          zonePlan = { signalIndex: index, lowRatio, highRatio };
          break;
        }
      } else {
        // Put the zone strictly between this candle's close and high: its wick
        // touches, but its close remains outside, distinguishing `touch` from
        // `close_inside` using actual completed market data.
        const closeToHigh = current.high - current.close;
        if (!(closeToHigh > 0) || anchor.close <= 0) continue;
        const zoneLow = current.close + closeToHigh * 0.4;
        const zoneHigh = current.close + closeToHigh * 0.6;
        const lowRatio = Number((zoneLow / anchor.close).toPrecision(14));
        const highRatio = Number((zoneHigh / anchor.close).toPrecision(14));
        if (current.high >= zoneLow && current.low <= zoneHigh && current.close < zoneLow) {
          zonePlan = { signalIndex: index, lowRatio, highRatio };
          break;
        }
      }
    }
    expect(zonePlan, zoneCase.firstTouchOnly
      ? "completed Binance candles must contain a close that is the first zone touch in a two-bar window"
      : "completed Binance candles must contain a wick touch whose close remains outside the zone").not.toBeNull();
  }
  await builder.getByTestId("drawn-price-zone-toggle").click();
  await builder.getByLabel("직접 지정 구간 분류").selectOption(zoneCase.kind);
  await builder.getByLabel("시퀀스 조건 적용 방향").selectOption(zoneCase.side);
  const expectedTrigger = zoneCase.trigger ?? "close_inside";
  const expectedTolerance = zoneCase.firstTouchOnly || zoneCase.trigger === "touch" ? "0" : "0.15";
  await builder.getByLabel("가격 구간 신호 기준").selectOption(expectedTrigger);
  await builder.getByLabel("방향 반대쪽 종가 이탈 시 무효화").uncheck();
  if (zoneCase.firstTouchOnly) await builder.getByLabel("첫 접촉만 허용").check();
  const plot = builder.getByTestId("candle-plot-hit");
  const bounds = await plot.boundingBox();
  expect(bounds).toBeTruthy();
  if (!bounds) throw new Error("preview chart plot is not measurable for order-block drawing");
  for (const point of [
    { x: 0.46, y: 0.02 },
    { x: 0.68, y: 0.98 },
  ]) {
    const x = bounds.x + bounds.width * point.x;
    const y = bounds.y + bounds.height * point.y;
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
  }
  await expect(builder.getByTestId("candle-sequence-selection-count")).toContainText("2/2개 지점");
  await expect(builder.getByTestId("candle-sequence-selection-count")).toContainText(
    "OB/FVG 분류는 직접 그린 구간의 이름이며 자동 탐지하지 않습니다",
  );
  await builder.getByTestId("drawn-price-zone-add-condition").click();
  await builder.getByTestId(`strategy-step-chip-${conditionStep}`).click();
  await expect(builder.getByText(zoneCase.label, { exact: true })).toBeVisible();
  const tolerance = builder.getByLabel("구간 매칭 허용 오차(기준 종가 대비 %) — 0이면 정확히 일치");
  await expect(tolerance).toHaveValue("0");
  await tolerance.fill(expectedTolerance);
  if (zonePlan) {
    await builder.getByLabel("과거 기준 봉 오프셋").fill("2");
    await builder.getByLabel("기준 종가 대비 하단 비율").fill(String(zonePlan.lowRatio));
    await builder.getByLabel("기준 종가 대비 상단 비율").fill(String(zonePlan.highRatio));
    if (zoneCase.firstTouchOnly) await expect(builder.getByLabel("첫 접촉만 허용")).toBeChecked();
  }
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  await page.reload();
  const reloadedBuilder = page.getByTestId("strategy-builder");
  await reloadedBuilder.getByTestId("strategy-step-chip-0").click();
  await reloadedBuilder.getByTestId(`strategy-row-${strategyId}`).click();
  await reloadedBuilder.getByTestId(`strategy-step-chip-${conditionStep}`).click();
  await expect(reloadedBuilder.getByText(zoneCase.label, { exact: true })).toBeVisible();
  await expect(reloadedBuilder.getByLabel("구간 매칭 허용 오차(기준 종가 대비 %) — 0이면 정확히 일치"))
    .toHaveValue(expectedTolerance);
  await expect(reloadedBuilder.getByLabel("구간 신호 기준")).toHaveValue(expectedTrigger);
  if (zoneCase.firstTouchOnly) await expect(reloadedBuilder.getByLabel("첫 접촉만 허용")).toBeChecked();

  const canonicalResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId!)}`,
  );
  expect(canonicalResponse.ok(), await canonicalResponse.text()).toBe(true);
  const canonicalBody = await canonicalResponse.json() as {
    data?: { id?: string; ownerUserId?: string; strategyHash?: string; strategyRevision?: string; definition?: CanonicalStrategyDefinition };
  };
  const strategy = canonicalBody.data;
  expect(strategy?.id).toBe(strategyId);
  expect(strategy?.ownerUserId).toBe(created.data?.ownerUserId);
  expect(strategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  const condition = strategy?.definition?.entryConditions[zoneCase.side].children[0];
  expect(condition).toMatchObject({
    type: "drawn_price_zone",
    parameters: {
      authored_zone_kind: zoneCase.kind,
      side: zoneCase.side,
      trigger: expectedTrigger,
      invalidate_on_close_beyond: false,
      first_touch_only: zoneCase.firstTouchOnly,
      ...(expectedTolerance !== "0" ? { match_tolerance_pct: 0.15 } : {}),
    },
  });
  expect(strategy?.definition?.entryConditions[zoneCase.side === "long" ? "short" : "long"].children).toHaveLength(0);
  expect(Number(condition?.parameters.match_tolerance_pct ?? 0)).toBe(Number(expectedTolerance));
  if (!strategy?.definition) throw new Error("the saved canonical definition is missing");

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
  const anchorOffset = Number(condition?.parameters.anchor_offset_bars);
  let signalIndex = -1;
  for (let index = Math.max(120, anchorOffset); index < candles.length; index += 1) {
    if (evaluateBuilderSignal(strategy.definition, {
      candles,
      bar: index,
      timeframe: "15m",
      baseTimeframe: "15m",
      baseBarIndex: index,
    }) === expectedSignal) {
      signalIndex = index;
      break;
    }
  }
  expect(signalIndex, `the saved mouse-drawn ${zoneCase.name} condition must match a finalized candle`).toBeGreaterThanOrEqual(0);
  if (zonePlan) {
    expect(evaluateBuilderSignal(strategy.definition, {
      candles,
      bar: zonePlan.signalIndex,
      timeframe: "15m",
      baseTimeframe: "15m",
      baseBarIndex: zonePlan.signalIndex,
    })).toBe(expectedSignal);
    if (zoneCase.trigger === "touch") {
      const witness = candles[zonePlan.signalIndex]!;
      const anchor = candles[zonePlan.signalIndex - 2]!;
      const zoneLow = anchor.close * zonePlan.lowRatio;
      const zoneHigh = anchor.close * zonePlan.highRatio;
      expect(witness.high).toBeGreaterThanOrEqual(zoneLow);
      expect(witness.low).toBeLessThanOrEqual(zoneHigh);
      expect(witness.close).toBeLessThan(zoneLow);
      const closeOnlyDefinition = structuredClone(strategy.definition);
      closeOnlyDefinition.entryConditions.long.children[0]!.parameters.trigger = "close_inside";
      expect(evaluateBuilderSignal(closeOnlyDefinition, {
        candles,
        bar: zonePlan.signalIndex,
        timeframe: "15m",
        baseTimeframe: "15m",
        baseBarIndex: zonePlan.signalIndex,
      })).toBe("FLAT");
    }
  }

  const backtestResponse = await page.request.post(`${origin}/api/rextora/backtest/run`, {
    data: {
      strategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: points[signalIndex]!.time - 230 * INTERVAL_MS,
      toOpenTime: points[signalIndex]!.time + 20 * INTERVAL_MS,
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
  expect(backtest.data?.saved).toMatchObject({
    strategyId,
    strategyHash: strategy.strategyHash,
    ownerUserId: created.data?.ownerUserId,
  });
  expect(backtest.data?.report).toMatchObject({ dataSource: "binance", strategyHash: strategy.strategyHash });
  expect(backtest.data?.report?.candleCount).toBeGreaterThan(100);
  expect(backtest.data?.report?.tradeCount).toBeGreaterThan(0);

  const persistedResponse = await page.request.get(
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(backtest.data!.saved!.id!)}`,
  );
  expect(persistedResponse.ok(), await persistedResponse.text()).toBe(true);
  const persisted = await persistedResponse.json() as {
    data?: { strategyId?: string; strategyHash?: string; ownerUserId?: string; trades?: Array<{ signalType?: string; side?: string; entryTime?: number }> };
  };
  expect(persisted.data).toMatchObject({
    strategyId,
    strategyHash: strategy.strategyHash,
    ownerUserId: created.data?.ownerUserId,
  });
  expect(persisted.data?.trades?.some((trade) => trade.signalType === "CONDITION_BUILDER")).toBe(true);
  expect(persisted.data?.trades?.some((trade) => trade.signalType === "CONDITION_BUILDER" && trade.side === zoneCase.side.toUpperCase())).toBe(true);
  if (zoneCase.name === "short-order-block") {
    expect(persisted.data?.trades?.some((trade) =>
      trade.signalType === "CONDITION_BUILDER" &&
      trade.side === "SHORT" &&
      trade.entryTime === points[signalIndex]!.time,
    )).toBe(true);
  }
});
}
