import { expect, test } from "@playwright/test";
import path from "node:path";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("Strategy Builder saves and reloads explicit candle-sequence rules", async ({ page }) => {
  test.setTimeout(150_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const beforeCreateResponse = await page.request.get(`${origin}/api/rextora/strategies`);
  expect(beforeCreateResponse.ok()).toBe(true);
  const beforeCreateBody = (await beforeCreateResponse.json()) as {
    data?: Array<{ id: string }>;
  };
  const existingStrategyIds = (beforeCreateBody.data ?? []).map(
    (strategy) => `strategy-row-${strategy.id}`,
  );

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder).toBeVisible();
  const strategyRows = builder.locator('[data-testid^="strategy-row-"]');
  await expect(strategyRows).toHaveCount(existingStrategyIds.length);
  await builder.getByTestId("strategy-create").click();
  await expect
    .poll(async () => {
      const currentIds = await strategyRows.evaluateAll((rows) =>
        rows.map((row) => row.getAttribute("data-testid")),
      );
      return currentIds.find((id) => id && !existingStrategyIds.includes(id)) ?? null;
    })
    .not.toBeNull();
  const rowId = await strategyRows
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-testid")))
    .then((currentIds) => currentIds.find((id) => id && !existingStrategyIds.includes(id)));
  expect(rowId).toBeTruthy();
  if (!rowId) throw new Error("newly created strategy row was not found");
  await builder.getByTestId("strategy-step-chip-1").click();
  const addCondition = builder.getByRole("combobox", { name: /조건 추가/ }).first();
  await addCondition.selectOption("candle_body_ratio");

  await builder.getByLabel("현재 봉 기준 과거 오프셋").fill("2");
  const relativeReferenceOffset = builder.getByLabel("몸통 크기 비교 기준 봉 오프셋 (0=사용 안 함)");
  const relativeMinRatio = builder.getByLabel("기준 봉 대비 최소 몸통 크기 비율");
  const relativeMaxRatio = builder.getByLabel("기준 봉 대비 최대 몸통 크기 비율");
  await expect(relativeReferenceOffset).toHaveValue("0");
  await expect(relativeMinRatio).toBeDisabled();
  await expect(relativeMaxRatio).toBeDisabled();
  await relativeReferenceOffset.fill("4");
  await expect(relativeMinRatio).toBeEnabled();
  await expect(relativeMaxRatio).toBeEnabled();
  await relativeMinRatio.fill("1.1");
  await relativeMaxRatio.fill("2.2");
  await builder.getByLabel("봉 방향").selectOption("bullish");
  await builder.getByLabel("최소 몸통 비율").fill("0.65");
  await builder.getByLabel("최대 윗꼬리 비율").fill("0.15");
  await builder.getByLabel("최대 아랫꼬리 비율").fill("0.2");

  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();
  await builder.getByTestId("strategy-step-chip-0").click();

  await page.reload();
  const reloadedBuilder = page.getByTestId("strategy-builder");
  await expect(reloadedBuilder.locator(`[data-testid="${rowId}"]`)).toBeVisible();
  await reloadedBuilder.locator(`[data-testid="${rowId}"]`).click();
  await reloadedBuilder.getByTestId("strategy-step-chip-1").click();
  await expect(reloadedBuilder.getByLabel("현재 봉 기준 과거 오프셋")).toHaveValue("2");
  await expect(reloadedBuilder.getByLabel("봉 방향")).toHaveValue("bullish");
  await expect(reloadedBuilder.getByLabel("최소 몸통 비율")).toHaveValue("0.65");
  await expect(reloadedBuilder.getByLabel("몸통 크기 비교 기준 봉 오프셋 (0=사용 안 함)")).toHaveValue("4");
  await expect(reloadedBuilder.getByLabel("기준 봉 대비 최소 몸통 크기 비율")).toHaveValue("1.1");
  await expect(reloadedBuilder.getByLabel("기준 봉 대비 최대 몸통 크기 비율")).toHaveValue("2.2");
  await expect(reloadedBuilder.getByLabel("최대 윗꼬리 비율")).toHaveValue("0.15");
  await expect(reloadedBuilder.getByLabel("최대 아랫꼬리 비율")).toHaveValue("0.2");

  await reloadedBuilder.getByTestId("strategy-step-chip-5").click();
  await reloadedBuilder.getByRole("button", { name: "차트 미리보기" }).click();
  await expect(reloadedBuilder.getByTestId("strategy-preview-data-source")).toContainText("실제 Binance 완료 캔들 기반 미리보기", { timeout: 20_000 });
  await expect(reloadedBuilder.getByTestId("strategy-preview-data-source")).toContainText("진행 중인 봉 제외");
  await reloadedBuilder.getByTestId("candle-sequence-drawing-toggle").click();
  const plot = reloadedBuilder.getByTestId("candle-plot-hit");
  const bounds = await plot.boundingBox();
  expect(bounds).toBeTruthy();
  if (!bounds) throw new Error("preview chart plot is not measurable");
  const sequencePreviewResponse = await page.request.get(
    `${origin}/api/rextora/strategies/preview?id=${encodeURIComponent(rowId.replace(/^strategy-row-/, ""))}&symbol=BTCUSDT&interval=15m`,
  );
  expect(sequencePreviewResponse.ok(), await sequencePreviewResponse.text()).toBe(true);
  const sequencePreview = await sequencePreviewResponse.json() as {
    data?: { candles?: Array<{ open: number; high: number; low: number; close: number }> };
  };
  const sequenceCandles = sequencePreview.data?.candles ?? [];
  const renderedCandleCount = await reloadedBuilder
    .getByTestId("candlestick-chart-root")
    .getByTestId("candle-body-group")
    .count();
  expect(renderedCandleCount).toBeGreaterThanOrEqual(3);
  const visibleCount = renderedCandleCount;
  const visibleStart = sequenceCandles.length - visibleCount;
  const isDrawableCandle = (candle: typeof sequenceCandles[number]) =>
    [candle.open, candle.high, candle.low, candle.close].every(Number.isFinite) &&
    candle.high > candle.low &&
    candle.high >= Math.max(candle.open, candle.close) &&
    candle.low <= Math.min(candle.open, candle.close) &&
    candle.open !== candle.close;
  let sequenceIndices: number[] | null = null;
  for (let index = visibleStart; index <= sequenceCandles.length - 3; index += 1) {
    if (sequenceCandles.slice(index, index + 3).every(isDrawableCandle)) {
      sequenceIndices = [index, index + 1, index + 2];
      break;
    }
  }
  expect(sequenceIndices, "visible completed market data should contain three drawable adjacent candles").not.toBeNull();
  if (!sequenceIndices) throw new Error("no drawable three-candle sequence in the visible chart window");
  for (const index of sequenceIndices) {
    const fraction = (index - visibleStart) / Math.max(1, visibleCount - 1);
    const x = bounds.x + bounds.width * fraction;
    const y = bounds.y + bounds.height * 0.4;
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
  }
  await expect(reloadedBuilder.getByTestId("candle-sequence-selection-count")).toContainText("3개 선택됨");
  await reloadedBuilder.getByTestId("candle-sequence-add-condition").click();
  await expect(reloadedBuilder.getByText(/3개 캔들 규칙을/)).toBeVisible();
  await reloadedBuilder.getByTestId("strategy-step-chip-1").click();
  await expect(reloadedBuilder.getByText(/차트 캔들 시퀀스/)).toHaveCount(3);
  await reloadedBuilder.getByTestId("strategy-save").click();
  await expect(reloadedBuilder.getByText("저장되었습니다.")).toBeVisible();
  await page.reload();
  const finalBuilder = page.getByTestId("strategy-builder");
  await finalBuilder.getByTestId("strategy-step-chip-0").click();
  await finalBuilder.locator(`[data-testid="${rowId}"]`).click();
  await finalBuilder.getByTestId("strategy-step-chip-1").click();
  await expect(finalBuilder.getByText(/차트 캔들 시퀀스/)).toHaveCount(3);
  const sequenceStrategyResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(rowId.replace(/^strategy-row-/, ""))}`,
  );
  expect(sequenceStrategyResponse.ok(), await sequenceStrategyResponse.text()).toBe(true);
  const sequenceStrategyBody = await sequenceStrategyResponse.json() as {
    data?: { definition?: { entryConditions?: { long?: { children?: Array<Record<string, unknown>> } } } };
  };
  const collectSequenceRules = (nodes: Array<Record<string, unknown>>): Array<Record<string, unknown>> =>
    nodes.flatMap((node) => [
      ...(node.type === "candle_body_ratio" &&
        typeof node.description === "string" &&
        node.description.startsWith("차트 캔들 시퀀스") ? [node] : []),
      ...(Array.isArray(node.children)
        ? collectSequenceRules(node.children as Array<Record<string, unknown>>)
        : []),
    ]);
  const persistedSequenceRules = collectSequenceRules(
    sequenceStrategyBody.data?.definition?.entryConditions?.long?.children ?? [],
  );
  expect(persistedSequenceRules).toHaveLength(sequenceIndices.length);
  expect(persistedSequenceRules.map((rule) => ({
    direction: (rule.parameters as Record<string, unknown>).direction,
    offset: (rule.parameters as Record<string, unknown>).offset_bars,
  }))).toEqual(sequenceIndices.map((index) => ({
    direction: sequenceCandles[index]!.close > sequenceCandles[index]!.open ? "bullish" : "bearish",
    offset: sequenceIndices.at(-1)! - index,
  })));
  await finalBuilder.getByTestId("strategy-step-chip-5").click();
  await finalBuilder.getByRole("button", { name: "차트 미리보기" }).click();
  await expect(finalBuilder.getByTestId("strategy-preview-data-source")).toContainText("실제 Binance 완료 캔들 기반 미리보기", { timeout: 20_000 });
  const singleCandlePreviewResponse = await page.request.get(
    `${origin}/api/rextora/strategies/preview?id=${encodeURIComponent(rowId.replace(/^strategy-row-/, ""))}&symbol=BTCUSDT&interval=15m`,
  );
  expect(singleCandlePreviewResponse.ok(), await singleCandlePreviewResponse.text()).toBe(true);
  const singleCandlePreviewBody = await singleCandlePreviewResponse.json() as {
    data?: { candles?: Array<{ open: number; high: number; low: number; close: number }> };
  };
  const previewCandles = singleCandlePreviewBody.data?.candles ?? [];
  const singleCandleIndex = previewCandles.findLastIndex((candle) => candle.open !== candle.close);
  expect(singleCandleIndex).toBeGreaterThan(0);
  const singleCandle = previewCandles[singleCandleIndex]!;
  const singleCandleRange = singleCandle.high - singleCandle.low;
  const expectedBodyRatio = Math.abs(singleCandle.close - singleCandle.open) / singleCandleRange;
  const expectedUpperWickRatio = (singleCandle.high - Math.max(singleCandle.open, singleCandle.close)) / singleCandleRange;
  const expectedLowerWickRatio = (Math.min(singleCandle.open, singleCandle.close) - singleCandle.low) / singleCandleRange;
  const drawingTolerancePercent = 7;
  await finalBuilder.getByLabel("형태 허용 오차(%)").fill(String(drawingTolerancePercent));
  const toleranceRatio = drawingTolerancePercent / 100;
  const expectedBodyRange: [number, number] = [
    Math.max(0, expectedBodyRatio - toleranceRatio),
    Math.min(1, expectedBodyRatio + toleranceRatio),
  ];
  await finalBuilder.getByTestId("candle-sequence-drawing-toggle").click();
  const singleCandlePlot = finalBuilder.getByTestId("candle-plot-hit");
  const singleCandleBounds = await singleCandlePlot.boundingBox();
  expect(singleCandleBounds).toBeTruthy();
  if (!singleCandleBounds) throw new Error("preview chart plot is not measurable for one-candle drawing");
  const singleCandleFraction = singleCandleIndex / (previewCandles.length - 1);
  const singleCandleX = singleCandleBounds.x + singleCandleBounds.width * singleCandleFraction;
  const singleCandleY = singleCandleBounds.y + singleCandleBounds.height * 0.4;
  await page.mouse.click(singleCandleX, singleCandleY);
  await expect(finalBuilder.getByTestId("candle-sequence-selection-count")).toContainText("1개 선택됨");
  await expect(finalBuilder.getByTestId("candle-sequence-add-condition")).toBeEnabled();
  await finalBuilder.getByTestId("candle-sequence-add-condition").click();
  await expect(finalBuilder.getByTestId("candle-sequence-drawing-toggle"))
    .toHaveAttribute("aria-pressed", "false");
  await expect(finalBuilder.getByTestId("candle-sequence-selection-count"))
    .toContainText("차트에서 지정한 캔들의 몸통·꼬리 비율을 명시적 조건으로 변환합니다.");
  await finalBuilder.getByTestId("strategy-step-chip-1").click();
  await expect(finalBuilder.getByText(/차트 캔들 모양/)).toHaveCount(1);
  await finalBuilder.getByTestId("strategy-save").click();
  await expect(finalBuilder.getByText("저장되었습니다.")).toBeVisible();
  const singleCandleStrategyResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(rowId.replace(/^strategy-row-/, ""))}`,
  );
  expect(singleCandleStrategyResponse.ok(), await singleCandleStrategyResponse.text()).toBe(true);
  const singleCandleStrategyBody = await singleCandleStrategyResponse.json() as {
    data?: { definition?: { entryConditions?: { long?: { children?: Array<Record<string, unknown>> } } } };
  };
  const visitConditions = (nodes: Array<Record<string, unknown>>): Array<Record<string, unknown>> =>
    nodes.flatMap((node) => [
      node,
      ...(Array.isArray(node.children)
        ? visitConditions(node.children as Array<Record<string, unknown>>)
        : []),
    ]);
  const savedConditionNodes = visitConditions(
    singleCandleStrategyBody.data?.definition?.entryConditions?.long?.children ?? [],
  );
  const savedSingleCandleLeaf = savedConditionNodes.find((condition) =>
    condition.type === "candle_body_ratio" &&
    (condition as { description?: string }).description?.startsWith("차트 캔들 모양"),
  );
  expect(savedSingleCandleLeaf).toMatchObject({
    parameters: {
      offset_bars: 0,
      direction: singleCandle.close > singleCandle.open ? "bullish" : "bearish",
      max_upper_wick_ratio: Math.min(1, expectedUpperWickRatio + toleranceRatio),
      max_lower_wick_ratio: Math.min(1, expectedLowerWickRatio + toleranceRatio),
    },
    value: expectedBodyRange,
  });
  expect(savedSingleCandleLeaf?.parameters).not.toHaveProperty("relative_size_reference_offset_bars");
  expect(savedSingleCandleLeaf?.parameters).not.toHaveProperty("relative_size_min_ratio");
  expect(savedSingleCandleLeaf?.parameters).not.toHaveProperty("relative_size_max_ratio");
  await finalBuilder.getByTestId("strategy-step-chip-1").click();
  const singleCandleSettings = finalBuilder.getByTestId(
    `condition-settings-${String(savedSingleCandleLeaf?.id)}`,
  );
  await expect(singleCandleSettings.getByLabel("현재 봉 기준 과거 오프셋")).toHaveValue("0");
  await expect(singleCandleSettings.getByLabel("봉 방향")).toHaveValue(singleCandle.close > singleCandle.open ? "bullish" : "bearish");
  await expect(singleCandleSettings.getByLabel("최소 몸통 비율")).toHaveValue(String(expectedBodyRange[0]));
  await expect(singleCandleSettings.getByLabel("최대 윗꼬리 비율")).toHaveValue(String(Math.min(1, expectedUpperWickRatio + toleranceRatio)));
  await expect(singleCandleSettings.getByLabel("최대 아랫꼬리 비율")).toHaveValue(String(Math.min(1, expectedLowerWickRatio + toleranceRatio)));
  await page.reload();
  await finalBuilder.getByTestId("strategy-step-chip-0").click();
  await finalBuilder.locator(`[data-testid="${rowId}"]`).click();
  await finalBuilder.getByTestId("strategy-step-chip-1").click();
  await expect(finalBuilder.getByText(/차트 캔들 모양/)).toHaveCount(1);
  const reloadedSingleCandleSettings = finalBuilder.getByTestId(
    `condition-settings-${String(savedSingleCandleLeaf?.id)}`,
  );
  await expect(reloadedSingleCandleSettings.getByLabel("현재 봉 기준 과거 오프셋")).toHaveValue("0");
  await expect(reloadedSingleCandleSettings.getByLabel("봉 방향")).toHaveValue(singleCandle.close > singleCandle.open ? "bullish" : "bearish");
  await expect(reloadedSingleCandleSettings.getByLabel("최소 몸통 비율")).toHaveValue(String(expectedBodyRange[0]));
  await expect(reloadedSingleCandleSettings.getByLabel("최대 윗꼬리 비율")).toHaveValue(String(Math.min(1, expectedUpperWickRatio + toleranceRatio)));
  await expect(reloadedSingleCandleSettings.getByLabel("최대 아랫꼬리 비율")).toHaveValue(String(Math.min(1, expectedLowerWickRatio + toleranceRatio)));
  await finalBuilder.getByTestId("strategy-step-chip-5").click();
  await finalBuilder.getByRole("button", { name: "차트 미리보기" }).click();
  await expect(finalBuilder.getByTestId("strategy-preview-data-source")).toContainText("실제 Binance 완료 캔들 기반 미리보기", { timeout: 20_000 });
  await finalBuilder.getByTestId("drawn-price-zone-toggle").click();
  await finalBuilder.getByLabel("직접 지정 구간 분류").selectOption("authored_fair_value_gap");
  await finalBuilder.getByLabel("방향 반대쪽 종가 이탈 시 무효화").uncheck();
  await finalBuilder.getByLabel("첫 접촉만 허용").check();
  const zonePlot = finalBuilder.getByTestId("candle-plot-hit");
  const zoneBounds = await zonePlot.boundingBox();
  expect(zoneBounds).toBeTruthy();
  if (!zoneBounds) throw new Error("preview chart plot is not measurable for price-zone drawing");
  for (const point of [
    { x: 0.55, y: 0.38 },
    { x: 0.76, y: 0.62 },
  ]) {
    const x = zoneBounds.x + zoneBounds.width * point.x;
    const y = zoneBounds.y + zoneBounds.height * point.y;
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
  }
  await expect(finalBuilder.getByTestId("candle-sequence-selection-count")).toContainText("2/2개 지점");
  await expect(finalBuilder.getByTestId("candle-sequence-selection-count")).toContainText("Paper 준비는 동일 전략의 완료 Backtest·비용 근거 확인 후 Backtest 결과에서 가능합니다. Live 실행은 지원되지 않습니다.");
  await finalBuilder.getByTestId("drawn-price-zone-add-condition").click();
  await finalBuilder.getByTestId("strategy-step-chip-1").click();
  await expect(finalBuilder.getByText("사용자 지정 FVG 구간", { exact: true })).toHaveCount(1);
  await expect(finalBuilder.getByLabel("기준 종가 대비 하단 비율")).toBeVisible();
  await finalBuilder.getByTestId("strategy-save").click();
  await expect(finalBuilder.getByText("저장되었습니다.")).toBeVisible();
  await page.reload();
  const priceZoneReload = page.getByTestId("strategy-builder");
  await priceZoneReload.getByTestId("strategy-step-chip-0").click();
  await priceZoneReload.locator(`[data-testid="${rowId}"]`).click();
  await priceZoneReload.getByTestId("strategy-step-chip-1").click();
  await expect(priceZoneReload.getByText("사용자 지정 FVG 구간", { exact: true })).toHaveCount(1);
  await expect(priceZoneReload.getByLabel("반대쪽 종가 이탈 시 무효화")).not.toBeChecked();
  await expect(priceZoneReload.getByLabel("첫 접촉만 허용")).toBeChecked();
  await expect(priceZoneReload.getByLabel("직접 지정 구간 분류 (자동 감지 아님)")).toHaveValue("authored_fair_value_gap");
  await expect(priceZoneReload.getByLabel("기준 종가 대비 하단 비율")).toBeVisible();

  await priceZoneReload.getByTestId("strategy-step-chip-5").click();
  await priceZoneReload.getByRole("button", { name: "차트 미리보기" }).click();
  await expect(priceZoneReload.getByTestId("strategy-preview-data-source")).toContainText(
    "실제 Binance 완료 캔들 기반 미리보기",
    { timeout: 20_000 },
  );
  await priceZoneReload.getByTestId("drawn-price-zone-toggle").click();
  await priceZoneReload.getByLabel("직접 지정 구간 분류").selectOption("authored_order_block");
  const orderBlockPlot = priceZoneReload.getByTestId("candle-plot-hit");
  const orderBlockBounds = await orderBlockPlot.boundingBox();
  expect(orderBlockBounds).toBeTruthy();
  if (!orderBlockBounds) throw new Error("preview chart plot is not measurable for authored order-block drawing");
  for (const point of [
    { x: 0.46, y: 0.34 },
    { x: 0.68, y: 0.58 },
  ]) {
    const x = orderBlockBounds.x + orderBlockBounds.width * point.x;
    const y = orderBlockBounds.y + orderBlockBounds.height * point.y;
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
  }
  await expect(priceZoneReload.getByTestId("candle-sequence-selection-count")).toContainText("2/2개 지점");
  await expect(priceZoneReload.getByTestId("candle-sequence-selection-count")).toContainText("OB/FVG 분류는 직접 그린 구간의 이름이며 자동 탐지하지 않습니다");
  await priceZoneReload.getByTestId("drawn-price-zone-add-condition").click();
  await priceZoneReload.getByTestId("strategy-step-chip-1").click();
  await expect(priceZoneReload.getByText("사용자 지정 오더블럭 구간", { exact: true })).toBeVisible();
  await priceZoneReload.getByTestId("strategy-save").click();
  await expect(priceZoneReload.getByText("저장되었습니다.")).toBeVisible();
  await page.reload();
  const orderBlockReload = page.getByTestId("strategy-builder");
  await orderBlockReload.getByTestId("strategy-step-chip-0").click();
  await orderBlockReload.locator(`[data-testid="${rowId}"]`).click();
  await orderBlockReload.getByTestId("strategy-step-chip-1").click();
  await expect(orderBlockReload.getByText("사용자 지정 오더블럭 구간", { exact: true })).toBeVisible();
  const persistedZoneKinds = await orderBlockReload
    .getByLabel("직접 지정 구간 분류 (자동 감지 아님)")
    .evaluateAll((elements) => elements.map((element) => (element as HTMLSelectElement).value));
  expect(persistedZoneKinds).toContain("authored_order_block");

  const selectedStrategyId = rowId!.replace(/^strategy-row-/, "");
  const canonicalResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(selectedStrategyId)}`,
  );
  expect(canonicalResponse.ok(), await canonicalResponse.text()).toBe(true);
  const canonicalBody = await canonicalResponse.json() as {
    data?: {
      definition?: {
        entryConditions?: { long?: { children?: Array<Record<string, unknown>> } };
      };
    };
  };
  const canonicalChildren = canonicalBody.data?.definition?.entryConditions?.long?.children ?? [];
  const visit = (nodes: Array<Record<string, unknown>>): Array<Record<string, unknown>> =>
    nodes.flatMap((node) => [
      node,
      ...(Array.isArray(node.children)
        ? visit(node.children as Array<Record<string, unknown>>)
        : []),
    ]);
  const canonicalNodes = visit(canonicalChildren);
  const orderBlock = canonicalNodes.find((node) =>
    node.type === "drawn_price_zone" &&
    (node.parameters as Record<string, unknown> | undefined)?.authored_zone_kind === "authored_order_block",
  );
  expect(orderBlock).toBeTruthy();
  expect(orderBlock?.parameters).toMatchObject({
    authored_zone_kind: "authored_order_block",
    side: "long",
    trigger: "touch",
  });
  expect((orderBlock?.parameters as Record<string, unknown>).anchor_offset_bars).toEqual(
    expect.any(Number),
  );
  const originalOrderBlock = structuredClone(orderBlock!);
  const zoneSettings = orderBlockReload.getByTestId(`condition-settings-${String(orderBlock.id)}`);
  const zoneTrigger = zoneSettings.getByLabel("구간 신호 기준");
  await expect(zoneTrigger).toBeEnabled();
  await zoneTrigger.selectOption("close_inside");
  await orderBlockReload.getByTestId("strategy-save").click();
  await expect(orderBlockReload.getByText("저장되었습니다.")).toBeVisible();
  await page.reload();
  await orderBlockReload.getByTestId("strategy-step-chip-0").click();
  await orderBlockReload.locator(`[data-testid="${rowId}"]`).click();
  await orderBlockReload.getByTestId("strategy-step-chip-1").click();
  await expect(
    orderBlockReload.getByTestId(`condition-settings-${String(orderBlock.id)}`).getByLabel("구간 신호 기준"),
  ).toHaveValue("close_inside");
  const updatedCanonicalResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(selectedStrategyId)}`,
  );
  expect(updatedCanonicalResponse.ok(), await updatedCanonicalResponse.text()).toBe(true);
  const updatedCanonicalBody = await updatedCanonicalResponse.json() as {
    data?: {
      definition?: {
        entryConditions?: { long?: { children?: Array<Record<string, unknown>> } };
      };
    };
  };
  const updatedOrderBlock = visit(
    updatedCanonicalBody.data?.definition?.entryConditions?.long?.children ?? [],
  ).find((node) => node.id === originalOrderBlock.id);
  expect(updatedOrderBlock).toEqual({
    ...originalOrderBlock,
    parameters: {
      ...(originalOrderBlock.parameters as Record<string, unknown>),
      trigger: "close_inside",
    },
  });
  const authoredSequence = canonicalNodes.find((node) =>
    node.type === "group" && node.operator === "AND" &&
    Array.isArray(node.children) &&
    node.children.length === 3 &&
    node.children.every((child) =>
      (child as Record<string, unknown>).type === "candle_body_ratio",
    ),
  );
  expect(authoredSequence).toBeTruthy();
  const authoredSequenceChildren = authoredSequence?.children as Array<Record<string, unknown>> | undefined;
  expect(authoredSequenceChildren).toHaveLength(3);
  expect((authoredSequenceChildren?.[0]?.parameters as Record<string, unknown> | undefined))
    .not.toHaveProperty("relative_size_reference_offset_bars");
  for (let index = 1; index < (authoredSequenceChildren?.length ?? 0); index += 1) {
    const previousParameters = authoredSequenceChildren?.[index - 1]?.parameters as Record<string, unknown>;
    const currentParameters = authoredSequenceChildren?.[index]?.parameters as Record<string, unknown>;
    expect(currentParameters.relative_size_reference_offset_bars).toBe(previousParameters.offset_bars);
    expect(currentParameters.relative_size_min_ratio).toBeGreaterThan(0);
    expect(currentParameters.relative_size_max_ratio).toBeGreaterThan(currentParameters.relative_size_min_ratio as number);
  }

  await orderBlockReload.getByTestId("strategy-step-chip-5").click();
  await orderBlockReload.getByRole("button", { name: "차트 미리보기" }).click();
  await expect(orderBlockReload.getByTestId("strategy-preview-data-source")).toContainText("실제 Binance 완료 캔들 기반 미리보기", { timeout: 20_000 });
  await orderBlockReload.getByTestId("drawn-price-level-toggle").click();
  const levelPlot = orderBlockReload.getByTestId("candle-plot-hit");
  const levelBounds = await levelPlot.boundingBox();
  expect(levelBounds).toBeTruthy();
  if (!levelBounds) throw new Error("preview chart plot is not measurable for horizontal-level drawing");
  for (const fraction of [0.48, 0.72]) {
    const x = levelBounds.x + levelBounds.width * fraction;
    const y = levelBounds.y + levelBounds.height * 0.45;
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
  }
  await expect(orderBlockReload.getByTestId("candle-sequence-selection-count")).toContainText("2/2개 지점");
  await orderBlockReload.getByRole("button", { name: "수평 가격선을 조건으로 추가" }).click();
  await orderBlockReload.getByTestId("strategy-step-chip-1").click();
  await expect(orderBlockReload.getByText("차트 지정 수평 가격선", { exact: true })).toBeVisible();
  await expect(orderBlockReload.getByLabel("기준 종가 대비 가격 비율")).toBeVisible();
  await orderBlockReload.getByTestId("strategy-save").click();
  await expect(orderBlockReload.getByText("저장되었습니다.")).toBeVisible();
  await page.reload();
  const geometryReload = page.getByTestId("strategy-builder");
  await geometryReload.getByTestId("strategy-step-chip-0").click();
  await geometryReload.locator(`[data-testid="${rowId}"]`).click();
  await geometryReload.getByTestId("strategy-step-chip-1").click();
  await expect(geometryReload.getByText("사용자 지정 FVG 구간", { exact: true })).toBeVisible();
  await expect(geometryReload.getByText("차트 지정 수평 가격선", { exact: true })).toBeVisible();
  await geometryReload.getByTestId("strategy-step-chip-5").click();
  await geometryReload.getByRole("button", { name: "차트 미리보기" }).click();
  await expect(geometryReload.getByTestId("strategy-preview-data-source")).toContainText("실제 Binance 완료 캔들 기반 미리보기", { timeout: 20_000 });
  await geometryReload.getByTestId("drawn-trendline-toggle").click();
  const trendlinePlot = geometryReload.getByTestId("candle-plot-hit");
  const trendlineBounds = await trendlinePlot.boundingBox();
  expect(trendlineBounds).toBeTruthy();
  if (!trendlineBounds) throw new Error("preview chart plot is not measurable for trendline drawing");
  for (const point of [
    { x: 0.3, y: 0.35 },
    { x: 0.55, y: 0.48 },
    { x: 0.8, y: 0.42 },
  ]) {
    const x = trendlineBounds.x + trendlineBounds.width * point.x;
    const y = trendlineBounds.y + trendlineBounds.height * point.y;
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
  }
  await expect(geometryReload.getByTestId("candle-sequence-selection-count")).toContainText("3/3개 지점");
  await expect(geometryReload.getByTestId("candle-sequence-selection-count")).toContainText("Paper 준비는 동일 전략의 완료 Backtest·비용 근거 확인 후 Backtest 결과에서 가능합니다. Live 실행은 지원되지 않습니다.");
  await expect(geometryReload.getByTestId("drawn-trendline-settings")).toBeVisible();
  await geometryReload.getByTestId("drawn-trendline-add-condition").click();
  await geometryReload.getByTestId("strategy-step-chip-1").click();
  await expect(geometryReload.getByText("차트 지정 추세선", { exact: true })).toBeVisible();
  await expect(geometryReload.getByLabel("첫 기준 봉 오프셋")).toBeVisible();
  await geometryReload.getByTestId("strategy-save").click();
  await expect(geometryReload.getByText("저장되었습니다.")).toBeVisible();
  await page.reload();
  const trendlineReload = page.getByTestId("strategy-builder");
  await trendlineReload.getByTestId("strategy-step-chip-0").click();
  await trendlineReload.locator(`[data-testid="${rowId}"]`).click();
  await trendlineReload.getByTestId("strategy-step-chip-1").click();
  await expect(trendlineReload.getByText("차트 지정 추세선", { exact: true })).toBeVisible();
  await trendlineReload.getByTestId("strategy-step-chip-7").click();
  await expect(trendlineReload.getByTestId("strategy-paper-execution-unsupported")).toBeVisible();
  await expect(trendlineReload.getByTestId("strategy-paper-backtest-link"))
    .toHaveAttribute("href", `/backtest?strategyId=${encodeURIComponent(selectedStrategyId)}`);
  await expect(trendlineReload.getByTestId("strategy-apply-paper")).toBeDisabled();
  await trendlineReload.getByTestId("strategy-step-chip-6").click();
  const backtestLink = trendlineReload.getByTestId("strategy-backtest-link");
  const strategyListResponse = await page.request.get(`${origin}/api/rextora/strategies`);
  expect(strategyListResponse.ok()).toBe(true);
  const strategyListBody = (await strategyListResponse.json()) as {
    data?: Array<{ id: string; strategyHash?: string; paramsHash?: string }>;
  };
  const savedStrategy = strategyListBody.data?.find((strategy) => strategy.id === selectedStrategyId);
  expect(savedStrategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  expect(savedStrategy?.paramsHash).toMatch(/^[a-f0-9]{12}$/);
  await expect(backtestLink).toHaveAttribute(
    "href",
    `/backtest?strategyId=${encodeURIComponent(selectedStrategyId)}`,
  );
  await backtestLink.click();
  await expect(page).toHaveURL(new RegExp(`/backtest\\?strategyId=${selectedStrategyId}`));
  await expect(page.getByTestId("backtest-strategy-select")).toHaveValue(selectedStrategyId);
  await page.getByTestId("backtest-run").click();
  await expect(page.getByTestId("backtest-overview")).toBeVisible({
    timeout: 120_000,
  });
  await expect(
    page.getByTestId("backtest-run-select").locator("option:checked"),
  ).toContainText("완료");

  const savedRunsResponse = await page.request.get(
    `${origin}/api/rextora/backtest/run?strategyId=${encodeURIComponent(selectedStrategyId)}`,
  );
  expect(savedRunsResponse.ok(), await savedRunsResponse.text()).toBe(true);
  const savedRunsBody = (await savedRunsResponse.json()) as {
    data?: Array<{
      id?: string;
      strategyId?: string;
      strategyHash?: string;
      status?: string;
      sourceType?: string;
      report?: {
        strategyId?: string;
        strategyHash?: string;
        dataSource?: string;
        actualFirstCandleTime?: string | null;
        actualLastCandleTime?: string | null;
        candleCount?: number;
        tradeCount?: number;
        totalReturn?: number;
        startingBalance?: number;
        endingBalance?: number;
      };
      trades?: unknown[];
    }>;
  };
  const completedRun = savedRunsBody.data?.find((run) => run.status === "completed");
  expect(completedRun, "completed Backtest must be persisted for the selected strategy").toBeTruthy();
  expect(completedRun?.strategyId).toBe(selectedStrategyId);
  expect(completedRun?.strategyHash).toBe(savedStrategy?.strategyHash);
  expect(completedRun?.report?.strategyId).toBe(selectedStrategyId);
  expect(completedRun?.report?.strategyHash).toBe(savedStrategy?.strategyHash);
  expect(completedRun?.sourceType).toBe("user_backtest_run");
  expect(completedRun?.report?.dataSource).toBe("binance");
  expect(Number.isFinite(Date.parse(completedRun?.report?.actualFirstCandleTime ?? ""))).toBe(true);
  expect(Number.isFinite(Date.parse(completedRun?.report?.actualLastCandleTime ?? ""))).toBe(true);
  expect(completedRun?.report?.candleCount).toBeGreaterThan(0);
  expect(typeof completedRun?.report?.tradeCount).toBe("number");
  expect(typeof completedRun?.report?.totalReturn).toBe("number");
  expect(completedRun?.id).toBeTruthy();
  if (completedRun?.report?.tradeCount === 0) {
    expect(completedRun.report.totalReturn).toBe(0);
    expect(completedRun.report.endingBalance).toBe(
      completedRun.report.startingBalance,
    );
    expect(completedRun.trades).toEqual([]);
  }

  // Prove that the exact saved run, not only its pre-reload API projection,
  // is restored into the customer Backtest workspace after a browser reload.
  await expect.poll(() => new URL(page.url()).searchParams.get("runId"))
    .toBe(completedRun!.id);
  await page.reload();
  await expect(page.getByTestId("backtest-run-select")).toHaveValue(completedRun!.id!);
  await expect(page.getByTestId("backtest-kpi-grid")).toBeVisible();

  // Continue the actual chart-authored strategy through AI Desk, using only
  // the exact persisted Backtest run as read-only context.
  await expect(page.getByTestId("agent-context-strip"))
    .toHaveAttribute("data-context-source", "backtest");
  await expect.poll(() => new URL(page.url()).searchParams.get("runId"))
    .toBe(completedRun!.id);
  const researchProposalRequests: string[] = [];
  const executionWrites: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    if (request.url().endsWith("/api/rextora/strategy-search/follow-up")) {
      researchProposalRequests.push(request.url());
      return;
    }
    if (/\/api\/rextora\/(strategy-search(?:$|\?)|strategy-search\/[^/]+\/(?:start|resume|promote)|paper\/session|bot\/start|live\/|trading\/)/.test(request.url())) {
      executionWrites.push(request.url());
    }
  });
  await page.getByTestId("agent-context-strip-open").click();
  const workspace = page.getByTestId("global-agent-drawer").getByTestId("dashboard-agent-workspace");
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const query = "방금 저장된 차트 전략 백테스트를 근거와 한계를 함께 설명해줘.";
  const agentRequestPromise = page.waitForRequest((request) =>
    request.url().endsWith("/api/rextora/agent") &&
    request.method() === "POST" &&
    request.postDataJSON()?.query === query,
  );
  const agentResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === query,
  );
  await workspace.getByTestId("agent-input-textarea").fill(query);
  await workspace.getByTestId("agent-input-send").click();
  const agentRequest = await agentRequestPromise;
  expect(agentRequest.postDataJSON()?.context).toMatchObject({
    route: "/backtest",
    runId: completedRun!.id,
    strategyId: selectedStrategyId,
    symbol: "BTCUSDT",
    timeframe: "15m",
  });
  const agentResponse = await agentResponsePromise;
  const agentText = await agentResponse.text();
  expect(agentResponse.ok(), agentText).toBe(true);
  const agentBody = JSON.parse(agentText) as {
    conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
    scope?: { runId?: string | null };
    facts?: Array<{ labelKo?: string; value?: string; source?: string }>;
  };
  expect(agentBody.conversationRoute?.requestedReadTools).toContain("backtest.detail");
  expect(agentBody.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
  expect(agentBody.scope?.runId).toBe(completedRun!.id);
  expect(agentBody.facts).toContainEqual(expect.objectContaining({
    labelKo: "총 수익률",
    value: `${((completedRun!.report!.totalReturn ?? 0) * 100).toFixed(2)}%`,
    source: "backtest_store",
  }));
  await expect(workspace.locator('[data-testid="agent-message-turn"]').last())
    .toContainText("백테스트");
  expect(researchProposalRequests).toHaveLength(1);
  expect(executionWrites).toEqual([]);
});

test("browser-drawn bearish sequence persists to Short and produces a canonical Backtest trade", async ({ page }) => {
  test.setTimeout(180_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  const strategyName = `[E2E] bearish drawn short ${Date.now()}`;
  const create = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name: strategyName, strategyType: "condition_builder", timeframe: "15m" },
    headers: { Origin: origin },
  });
  expect(create.ok(), await create.text()).toBe(true);
  const created = await create.json() as { data?: { id?: string; ownerUserId?: string } };
  const strategyId = created.data?.id;
  expect(strategyId).toBeTruthy();

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await builder.getByTestId(`strategy-row-${strategyId}`).click();
  await builder.getByTestId("strategy-step-chip-5").click();
  await builder.getByRole("button", { name: "차트 미리보기" }).click();
  await expect(builder.getByTestId("strategy-preview-data-source"))
    .toContainText("실제 Binance 완료 캔들 기반 미리보기", { timeout: 20_000 });
  await builder.getByTestId("candle-sequence-drawing-toggle").click();
  await builder.getByLabel("시퀀스 조건 적용 방향").selectOption("short");

  const previewResponse = await page.request.get(
    `${origin}/api/rextora/strategies/preview?id=${encodeURIComponent(strategyId!)}&symbol=BTCUSDT&interval=15m`,
  );
  expect(previewResponse.ok(), await previewResponse.text()).toBe(true);
  const preview = await previewResponse.json() as {
    data?: { candles?: Array<{ time: number; open: number; high: number; low: number; close: number }> };
  };
  const candles = preview.data?.candles ?? [];
  const plotBounds = await builder.getByTestId("candle-plot-hit").boundingBox();
  expect(plotBounds).toBeTruthy();
  if (!plotBounds) throw new Error("completed-candle chart plot is not measurable");
  const renderedCount = await builder.getByTestId("candlestick-chart-root")
    .getByTestId("candle-body-group").count();
  expect(renderedCount).toBeGreaterThanOrEqual(3);
  const visibleStart = candles.length - renderedCount;
  const bearishIndices = candles
    .map((candle, index) => ({ candle, index }))
    .filter(({ candle, index }) =>
      index >= visibleStart && candle.close < candle.open && candle.high > candle.low &&
      candle.high >= candle.open && candle.low <= candle.close,
    )
    .slice(0, 3)
    .map(({ index }) => index);
  expect(bearishIndices, "recent completed chart window should contain three valid bearish candles")
    .toHaveLength(3);
  for (const index of bearishIndices) {
    const x = plotBounds.x + plotBounds.width *
      ((index - visibleStart) / Math.max(1, renderedCount - 1));
    const y = plotBounds.y + plotBounds.height * 0.4;
    await page.mouse.click(x, y);
  }
  await expect(builder.getByTestId("candle-sequence-selection-count"))
    .toContainText("3개 선택됨");
  await builder.getByTestId("candle-sequence-add-condition").click();
  await builder.getByTestId("strategy-step-chip-2").click();
  await expect(builder.getByText(/차트 캔들 시퀀스/)).toHaveCount(3);
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();
  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  await reloaded.getByTestId(`strategy-row-${strategyId}`).click();
  await reloaded.getByTestId("strategy-step-chip-2").click();

  const persistedStrategyResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId!)}`,
  );
  expect(persistedStrategyResponse.ok(), await persistedStrategyResponse.text()).toBe(true);
  const persistedStrategy = await persistedStrategyResponse.json() as {
    data?: {
      id?: string;
      name?: string;
      ownerUserId?: string;
      strategyHash?: string;
      definition?: { entryConditions?: { short?: { children?: Array<Record<string, unknown>> } } };
    };
  };
  expect(persistedStrategy.data).toMatchObject({
    id: strategyId,
    ownerUserId: created.data?.ownerUserId,
  });
  expect(persistedStrategy.data?.strategyHash).toMatch(/^[a-f0-9]{64}$/i);
  const shortSequenceRules = (persistedStrategy.data?.definition?.entryConditions?.short?.children ?? [])
    .flatMap((node) => Array.isArray(node.children) ? node.children as Array<Record<string, unknown>> : [])
    .filter((node) => node.type === "candle_body_ratio");
  expect(shortSequenceRules).toHaveLength(3);
  expect(shortSequenceRules.map((node) => (node.parameters as Record<string, unknown>).direction))
    .toEqual(["bearish", "bearish", "bearish"]);
  const anchorTime = candles[bearishIndices.at(-1)!]!.time;

  await reloaded.getByTestId("strategy-step-chip-6").click();
  await reloaded.getByTestId("strategy-backtest-link").click();
  await expect(page.getByTestId("backtest-strategy-context")).toContainText(strategyName);
  const fromDate = new Date(candles[bearishIndices[0]!]!.time - 2 * 86_400_000)
    .toISOString().slice(0, 10);
  const toDate = new Date(anchorTime).toISOString().slice(0, 10);
  await page.getByTestId("backtest-from").fill(fromDate);
  await page.getByTestId("backtest-to").fill(toDate);

  const runResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/backtest/run") && response.request().method() === "POST",
  );
  await page.getByTestId("backtest-run").click();
  const runResponse = await runResponsePromise;
  const runText = await runResponse.text();
  expect(runResponse.ok(), runText).toBe(true);
  const submission = JSON.parse(runText) as { data?: { id?: string; statusUrl?: string } };
  expect(submission.data?.statusUrl).toBeTruthy();
  let savedRunId: string | null = null;
  await expect.poll(async () => {
    const status = await page.request.get(`${origin}${submission.data!.statusUrl!}`);
    const body = await status.json() as { data?: { status?: string; savedRunId?: string | null } };
    if (body.data?.status === "completed") savedRunId = body.data.savedRunId ?? null;
    return body.data?.status ?? "missing";
  }, { timeout: 120_000, intervals: [500, 1_000, 2_000] }).toBe("completed");
  expect(savedRunId).toBeTruthy();
  const savedRunResponse = await page.request.get(
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(savedRunId!)}`,
  );
  expect(savedRunResponse.ok(), await savedRunResponse.text()).toBe(true);
  const savedRun = await savedRunResponse.json() as {
    data?: {
      id?: string;
      strategyId?: string;
      strategyHash?: string;
      ownerUserId?: string;
      trades?: Array<{ side?: string; entryTime?: number; signalType?: string }>;
    };
  };
  expect(savedRun.data).toMatchObject({
    id: savedRunId,
    strategyId,
    strategyHash: persistedStrategy.data?.strategyHash,
    ownerUserId: created.data?.ownerUserId,
  });
  expect(savedRun.data?.trades).toEqual(expect.arrayContaining([
    expect.objectContaining({ side: "SHORT", entryTime: anchorTime, signalType: "CONDITION_BUILDER" }),
  ]));
});

test("browser-drawn bullish sequence persists to Long and produces a canonical Backtest trade", async ({ page }) => {
  test.setTimeout(180_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  const strategyName = `[E2E] bullish drawn long ${Date.now()}`;
  const create = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name: strategyName, strategyType: "condition_builder", timeframe: "15m" },
    headers: { Origin: origin },
  });
  expect(create.ok(), await create.text()).toBe(true);
  const created = await create.json() as { data?: { id?: string; ownerUserId?: string } };
  const strategyId = created.data?.id;
  expect(strategyId).toBeTruthy();

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await builder.getByTestId(`strategy-row-${strategyId}`).click();
  await builder.getByTestId("strategy-step-chip-5").click();
  await builder.getByRole("button", { name: "차트 미리보기" }).click();
  await expect(builder.getByTestId("strategy-preview-data-source"))
    .toContainText("실제 Binance 완료 캔들 기반 미리보기", { timeout: 20_000 });
  await builder.getByTestId("candle-sequence-drawing-toggle").click();
  await builder.getByLabel("시퀀스 조건 적용 방향").selectOption("long");

  const previewResponse = await page.request.get(
    `${origin}/api/rextora/strategies/preview?id=${encodeURIComponent(strategyId!)}&symbol=BTCUSDT&interval=15m`,
  );
  expect(previewResponse.ok(), await previewResponse.text()).toBe(true);
  const preview = await previewResponse.json() as {
    data?: { candles?: Array<{ time: number; open: number; high: number; low: number; close: number }> };
  };
  const candles = preview.data?.candles ?? [];
  const plotBounds = await builder.getByTestId("candle-plot-hit").boundingBox();
  expect(plotBounds).toBeTruthy();
  if (!plotBounds) throw new Error("completed-candle chart plot is not measurable");
  const renderedCount = await builder.getByTestId("candlestick-chart-root")
    .getByTestId("candle-body-group").count();
  expect(renderedCount).toBeGreaterThanOrEqual(3);
  const visibleStart = candles.length - renderedCount;
  const bullishIndices = candles
    .map((candle, index) => ({ candle, index }))
    .filter(({ candle, index }) =>
      index >= visibleStart && candle.close > candle.open && candle.high > candle.low &&
      candle.high >= candle.close && candle.low <= candle.open,
    )
    .slice(0, 3)
    .map(({ index }) => index);
  expect(bullishIndices, "recent completed chart window should contain three valid bullish candles")
    .toHaveLength(3);
  for (const index of bullishIndices) {
    const x = plotBounds.x + plotBounds.width *
      ((index - visibleStart) / Math.max(1, renderedCount - 1));
    const y = plotBounds.y + plotBounds.height * 0.4;
    await page.mouse.click(x, y);
  }
  await expect(builder.getByTestId("candle-sequence-selection-count"))
    .toContainText("3개 선택됨");
  await builder.getByTestId("candle-sequence-add-condition").click();
  await builder.getByTestId("strategy-step-chip-1").click();
  await expect(builder.getByText(/차트 캔들 시퀀스/)).toHaveCount(3);
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();
  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  await reloaded.getByTestId(`strategy-row-${strategyId}`).click();
  await reloaded.getByTestId("strategy-step-chip-1").click();

  const persistedStrategyResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId!)}`,
  );
  expect(persistedStrategyResponse.ok(), await persistedStrategyResponse.text()).toBe(true);
  const persistedStrategy = await persistedStrategyResponse.json() as {
    data?: {
      id?: string;
      ownerUserId?: string;
      strategyHash?: string;
      definition?: { entryConditions?: { long?: { children?: Array<Record<string, unknown>> } } };
    };
  };
  expect(persistedStrategy.data).toMatchObject({
    id: strategyId,
    ownerUserId: created.data?.ownerUserId,
  });
  expect(persistedStrategy.data?.strategyHash).toMatch(/^[a-f0-9]{64}$/i);
  const longSequenceRules = (persistedStrategy.data?.definition?.entryConditions?.long?.children ?? [])
    .flatMap((node) => Array.isArray(node.children) ? node.children as Array<Record<string, unknown>> : [])
    .filter((node) => node.type === "candle_body_ratio");
  expect(longSequenceRules).toHaveLength(3);
  expect(longSequenceRules.map((node) => (node.parameters as Record<string, unknown>).direction))
    .toEqual(["bullish", "bullish", "bullish"]);
  const anchorTime = candles[bullishIndices.at(-1)!]!.time;

  await reloaded.getByTestId("strategy-step-chip-6").click();
  await reloaded.getByTestId("strategy-backtest-link").click();
  await expect(page.getByTestId("backtest-strategy-context")).toContainText(strategyName);
  const fromDate = new Date(candles[bullishIndices[0]!]!.time - 2 * 86_400_000)
    .toISOString().slice(0, 10);
  const toDate = new Date(anchorTime).toISOString().slice(0, 10);
  await page.getByTestId("backtest-from").fill(fromDate);
  await page.getByTestId("backtest-to").fill(toDate);

  const runResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/backtest/run") && response.request().method() === "POST",
  );
  await page.getByTestId("backtest-run").click();
  const runResponse = await runResponsePromise;
  const runText = await runResponse.text();
  expect(runResponse.ok(), runText).toBe(true);
  const submission = JSON.parse(runText) as { data?: { id?: string; statusUrl?: string } };
  expect(submission.data?.statusUrl).toBeTruthy();
  let savedRunId: string | null = null;
  await expect.poll(async () => {
    const status = await page.request.get(`${origin}${submission.data!.statusUrl!}`);
    const body = await status.json() as { data?: { status?: string; savedRunId?: string | null } };
    if (body.data?.status === "completed") savedRunId = body.data.savedRunId ?? null;
    return body.data?.status ?? "missing";
  }, { timeout: 120_000, intervals: [500, 1_000, 2_000] }).toBe("completed");
  expect(savedRunId).toBeTruthy();
  const savedRunResponse = await page.request.get(
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(savedRunId!)}`,
  );
  expect(savedRunResponse.ok(), await savedRunResponse.text()).toBe(true);
  const savedRun = await savedRunResponse.json() as {
    data?: {
      id?: string;
      strategyId?: string;
      strategyHash?: string;
      ownerUserId?: string;
      trades?: Array<{ side?: string; entryTime?: number; signalType?: string }>;
    };
  };
  expect(savedRun.data).toMatchObject({
    id: savedRunId,
    strategyId,
    strategyHash: persistedStrategy.data?.strategyHash,
    ownerUserId: created.data?.ownerUserId,
  });
  expect(savedRun.data?.trades).toEqual(expect.arrayContaining([
    expect.objectContaining({ side: "LONG", entryTime: anchorTime, signalType: "CONDITION_BUILDER" }),
  ]));
});

test("390px Strategy Builder keeps chart drawing usable without document overflow", async ({ page }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const beforeCreateResponse = await page.request.get(`${origin}/api/rextora/strategies`);
  expect(beforeCreateResponse.ok()).toBe(true);
  const beforeCreateBody = await beforeCreateResponse.json() as {
    data?: Array<{ id?: string }>;
  };
  const existingStrategyIds = new Set(
    (beforeCreateBody.data ?? []).map((strategy) => `strategy-row-${strategy.id}`),
  );

  await page.setViewportSize({ width: 390, height: 844 });
  const strategyListLoaded = page.waitForResponse((response) =>
    response.url().includes("/api/rextora/strategies") &&
    !response.url().includes("catalog=") &&
    response.request().method() === "GET",
  );
  const safeParameterCatalogLoaded = page.waitForResponse((response) =>
    response.url().includes("/api/rextora/strategies?catalog=safe_params") &&
    response.request().method() === "GET",
  );
  await page.goto("/strategies?expert=1");
  await Promise.all([strategyListLoaded, safeParameterCatalogLoaded]);
  const builder = page.getByTestId("strategy-builder");
  await expect(builder).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await builder.getByTestId("strategy-create").click();
  const strategyRows = builder.locator('[data-testid^="strategy-row-"]');
  await expect.poll(async () => {
    const currentIds = await strategyRows.evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("data-testid")),
    );
    return currentIds.find((id) => id && !existingStrategyIds.has(id)) ?? null;
  }).not.toBeNull();
  const newStrategyRowId = await strategyRows.evaluateAll((rows, knownIds) =>
    rows
      .map((row) => row.getAttribute("data-testid"))
      .find((id) => id && !knownIds.includes(id)),
    [...existingStrategyIds],
  );
  expect(newStrategyRowId).toBeTruthy();
  if (!newStrategyRowId) throw new Error("newly created Strategy Builder row was not found");
  await builder.getByTestId(newStrategyRowId).click();
  await builder.getByTestId("strategy-step-chip-5").click();
  await builder.getByRole("button", { name: "차트 미리보기" }).click();
  await expect(builder.getByTestId("strategy-preview-data-source")).toContainText(
    "실제 Binance 완료 캔들 기반 미리보기",
    { timeout: 20_000 },
  );
  const drawingGuidance = builder.getByTestId("candle-sequence-selection-count");
  await expect(drawingGuidance).toContainText("차트에서 지정한 캔들");
  await expect(drawingGuidance).not.toContainText("예시 캔들");
  const zoomIn = builder.getByTestId("chart-zoom-in");
  await expect(zoomIn).toBeVisible();
  await zoomIn.focus();
  await expect(zoomIn).toBeFocused();
  await zoomIn.press("Enter");
  await builder.getByTestId("chart-zoom-out").click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await builder.getByTestId("candle-sequence-drawing-toggle").click();
  const plot = builder.getByTestId("candle-plot-hit");
  const plotBounds = await plot.boundingBox();
  expect(plotBounds).toBeTruthy();
  expect(plotBounds!.x).toBeGreaterThanOrEqual(0);
  expect(plotBounds!.x + plotBounds!.width).toBeLessThanOrEqual(390);
  for (const fraction of [0.42, 0.58]) {
    const x = plotBounds!.x + plotBounds!.width * fraction;
    const y = plotBounds!.y + plotBounds!.height * 0.4;
    await page.mouse.click(x, y);
  }
  await expect(builder.getByTestId("candle-sequence-selection-count")).toContainText("2개 선택됨");
  await expect(builder.getByTestId("candle-sequence-add-condition")).toBeEnabled();
  await builder.getByTestId("candle-sequence-add-condition").click();
  await expect(builder.getByText(/2개 캔들 규칙을/)).toBeVisible();
  await builder.getByTestId("strategy-step-chip-1").click();
  await expect(builder.getByText(/차트 캔들 시퀀스/)).toHaveCount(2);

  // Exercise mobile chart geometry controls through real pointer input rather
  // than constructing canonical conditions through an API/helper shortcut.
  await builder.getByTestId("strategy-step-chip-5").click();
  await builder.getByTestId("drawn-price-level-toggle").click();
  const levelPlot = builder.getByTestId("candle-plot-hit");
  await levelPlot.scrollIntoViewIfNeeded();
  const levelBounds = await levelPlot.boundingBox();
  expect(levelBounds).toBeTruthy();
  if (!levelBounds) throw new Error("mobile preview plot is not measurable for horizontal-level drawing");
  for (const fraction of [0.4, 0.62]) {
    await page.mouse.click(
      levelBounds.x + levelBounds.width * fraction,
      levelBounds.y + levelBounds.height * 0.45,
    );
  }
  await expect(builder.getByTestId("drawn-price-level-add-condition")).toBeEnabled();
  await builder.getByTestId("drawn-price-level-add-condition").click();

  await builder.getByTestId("drawn-trendline-toggle").click();
  const trendlinePlot = builder.getByTestId("candle-plot-hit");
  await trendlinePlot.scrollIntoViewIfNeeded();
  const trendlineBounds = await trendlinePlot.boundingBox();
  expect(trendlineBounds).toBeTruthy();
  if (!trendlineBounds) throw new Error("mobile preview plot is not measurable for trendline drawing");
  for (const point of [
    { x: 0.28, y: 0.35 },
    { x: 0.52, y: 0.48 },
    { x: 0.76, y: 0.4 },
  ]) {
    await page.mouse.click(
      trendlineBounds.x + trendlineBounds.width * point.x,
      trendlineBounds.y + trendlineBounds.height * point.y,
    );
  }
  await expect(builder.getByTestId("candle-sequence-selection-count")).toContainText("3/3개 지점 선택됨");
  await expect(builder.getByTestId("drawn-trendline-add-condition")).toBeEnabled();
  await builder.getByTestId("drawn-trendline-add-condition").click();
  await builder.getByTestId("strategy-step-chip-1").click();
  await expect(builder.getByText("차트 지정 수평 가격선", { exact: true })).toBeVisible();
  await expect(builder.getByText("차트 지정 추세선", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();
  const strategyId = newStrategyRowId.replace(/^strategy-row-/, "");
  const canonicalResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId)}`,
  );
  expect(canonicalResponse.ok(), await canonicalResponse.text()).toBe(true);
  const canonicalBody = await canonicalResponse.json() as {
    data?: {
      id?: string;
      ownerUserId?: string;
      definition?: { entryConditions?: { long?: { children?: Array<Record<string, unknown>> } } };
    };
  };
  expect(canonicalBody.data?.id).toBe(strategyId);
  expect(canonicalBody.data?.name).toBeTruthy();
  expect(canonicalBody.data?.ownerUserId).toBeTruthy();
  const strategyName = canonicalBody.data?.name;
  if (!strategyName) throw new Error("canonical Strategy Builder name is missing");
  const savedSequence = canonicalBody.data?.definition?.entryConditions?.long?.children ?? [];
  const savedSequenceRules = savedSequence.flatMap((node) =>
    node.type === "group" && Array.isArray(node.children)
      ? node.children as Array<Record<string, unknown>>
      : [],
  ).filter((node) => node.type === "candle_body_ratio");
  expect(savedSequenceRules).toHaveLength(2);
  expect(savedSequence.some((node) => node.type === "drawn_price_level")).toBe(true);
  expect(savedSequence.some((node) => node.type === "drawn_price_trendline")).toBe(true);
  await page.reload();
  const reloadedBuilder = page.getByTestId("strategy-builder");
  await reloadedBuilder.getByTestId("strategy-step-chip-0").click();
  await reloadedBuilder.getByTestId(newStrategyRowId).click();
  await reloadedBuilder.getByTestId("strategy-step-chip-1").click();
  await expect(reloadedBuilder.getByText(/차트 캔들 시퀀스/)).toHaveCount(2);
  await expect(reloadedBuilder.getByText("차트 지정 수평 가격선", { exact: true })).toBeVisible();
  await expect(reloadedBuilder.getByText("차트 지정 추세선", { exact: true })).toBeVisible();
  await reloadedBuilder.getByTestId("strategy-step-chip-6").click();
  const backtestLink = reloadedBuilder.getByTestId("strategy-backtest-link");
  await expect(backtestLink).toBeVisible();
  await expect(backtestLink).toHaveAttribute(
    "href",
    `/backtest?strategyId=${encodeURIComponent(strategyId)}`,
  );
  await backtestLink.click();
  await expect(page).toHaveURL(new RegExp(`/backtest\\?strategyId=${encodeURIComponent(strategyId)}`));
  await expect(page.getByTestId("backtest-strategy-context")).toContainText(strategyName);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
