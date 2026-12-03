import { expect, test, type Locator } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

async function expectVwapUsesIndicatorLine(builder: Locator) {
  const compareToPrice = builder.getByLabel("종가를 지표선과 비교");
  await expect(compareToPrice).toBeChecked();
  const inputId = await compareToPrice.getAttribute("id");
  const match = inputId?.match(/^condition-(.+)-compare_to_price$/);
  expect(match?.[1]).toBeTruthy();
  if (!match?.[1]) throw new Error("VWAP compare-to-price control did not expose its condition identity");
  await expect(builder.locator(`#condition-${match[1]}-value`)).toHaveCount(0);
}

test("Strategy Builder edits and persists detector-based OB/FVG parameters", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const seedResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "create",
      name: "격리 E2E 기준 전략",
      strategyType: "condition_builder",
      timeframe: "15m",
    },
    headers: { Origin: origin },
  });
  expect(seedResponse.ok(), await seedResponse.text()).toBe(true);

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder).toBeVisible();
  await expect.poll(async () =>
    builder.locator('[data-testid^="strategy-row-"]').count(),
  ).toBeGreaterThan(0);
  const beforeIds = await builder.locator('[data-testid^="strategy-row-"]').evaluateAll((rows) =>
    rows.map((row) => row.getAttribute("data-testid")),
  );
  await builder.getByTestId("strategy-create").click();
  await expect
    .poll(async () => {
      const currentIds = await builder.locator('[data-testid^="strategy-row-"]').evaluateAll((rows) =>
        rows.map((row) => row.getAttribute("data-testid")),
      );
      return currentIds.find((id) => id && !beforeIds.includes(id)) ?? null;
    })
    .not.toBeNull();
  const strategyRowId = (await builder.locator('[data-testid^="strategy-row-"]').evaluateAll((rows) =>
    rows.map((row) => row.getAttribute("data-testid")),
  )).find((id) => id && !beforeIds.includes(id));
  expect(strategyRowId).toBeTruthy();
  if (!strategyRowId) throw new Error("new isolated strategy was not found");
  const newStrategyRow = builder.locator(`[data-testid="${strategyRowId}"]`);
  await expect(newStrategyRow).toHaveClass(/border-sky-500/);

  await builder.getByTestId("strategy-step-chip-1").click();
  const addCondition = builder.getByRole("combobox", { name: /조건 추가/ }).first();
  await addCondition.selectOption("bullish_order_block");
  await builder.getByLabel("몸통 기준 구간").check();
  await builder.getByLabel("구간 채움 비율(%)").fill("42");
  await builder.getByLabel("ATR 계산 기간").first().fill("17");
  await builder.getByLabel("최소 충격 ATR 배수").fill("1.4");
  await builder.getByLabel("최소 충격(%)").fill("0.35");
  await builder.getByLabel("최소 거래량 배수").fill("1.8");
  await builder.getByLabel("최대 유효 봉").first().fill("61");
  await builder.getByLabel("구간 종가 이탈 시 무효화").uncheck();
  await builder.getByLabel("첫 접촉만").check();
  await builder.getByLabel("첫 접촉 제한 예외").check();
  await builder.getByLabel("블록 내부 진입").uncheck();
  await addCondition.selectOption("bullish_fvg");
  await builder.getByLabel("ATR 계산 기간").last().fill("19");
  await builder.getByLabel("최소 갭 절대값 (가격 단위)").fill("0.75");
  await builder.getByLabel("최소 갭(%)").fill("0.12");
  await builder.getByLabel("최소 ATR 배수").fill("0.3");
  await builder.getByLabel("필요한 갭 채움 비율(%)").fill("35");
  await builder.getByLabel("최대 유효 봉").last().fill("62");
  await builder.getByLabel("첫 접촉만").last().check();
  await builder.getByLabel("갭 내부 진입").uncheck();
  await builder.getByLabel("갭이 완전히 채워지면 무효화").uncheck();
  await addCondition.selectOption("roc");
  await builder.getByLabel("ROC 계산 기간").fill("21");
  await builder.getByLabel("ROC 기준 변화율(%)").fill("1.5");
  await addCondition.selectOption("vwap");
  await expect(builder.getByText("현재 분석 구간 시작부터 계산한 누적 거래량 가중 평균가격과 비교합니다.")).toBeVisible();
  await expectVwapUsesIndicatorLine(builder);
  await addCondition.selectOption("atr");
  await expect(builder.getByLabel("ATR 비교 방식")).toHaveValue("above");
  await addCondition.selectOption("volume");
  await expect(builder.getByLabel("거래량 비교 방식")).toHaveValue("above");
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  const createdStrategyRow = reloaded.locator(`[data-testid="${strategyRowId}"]`);
  await createdStrategyRow.click();
  await expect(createdStrategyRow).toHaveClass(/border-sky-500/);
  await reloaded.getByTestId("strategy-step-chip-1").click();
  await expect(reloaded.getByLabel("최소 거래량 배수")).toHaveValue("1.8");
  await expect(reloaded.getByLabel("몸통 기준 구간")).toBeChecked();
  await expect(reloaded.getByLabel("구간 채움 비율(%)")).toHaveValue("42");
  await expect(reloaded.getByLabel("ATR 계산 기간").first()).toHaveValue("17");
  await expect(reloaded.getByLabel("최소 충격 ATR 배수")).toHaveValue("1.4");
  await expect(reloaded.getByLabel("최소 충격(%)")).toHaveValue("0.35");
  await expect(reloaded.getByLabel("최대 유효 봉").first()).toHaveValue("61");
  await expect(reloaded.getByLabel("구간 종가 이탈 시 무효화")).not.toBeChecked();
  await expect(reloaded.getByLabel("첫 접촉만").first()).toBeChecked();
  await expect(reloaded.getByLabel("첫 접촉 제한 예외")).toBeChecked();
  await expect(reloaded.getByLabel("블록 내부 진입")).not.toBeChecked();
  await expect(reloaded.getByLabel("ATR 계산 기간").last()).toHaveValue("19");
  await expect(reloaded.getByLabel("최소 갭 절대값 (가격 단위)")).toHaveValue("0.75");
  await expect(reloaded.getByLabel("최소 갭(%)")).toHaveValue("0.12");
  await expect(reloaded.getByLabel("최소 ATR 배수")).toHaveValue("0.3");
  await expect(reloaded.getByLabel("필요한 갭 채움 비율(%)")).toHaveValue("35");
  await expect(reloaded.getByLabel("최대 유효 봉").last()).toHaveValue("62");
  await expect(reloaded.getByLabel("첫 접촉만").last()).toBeChecked();
  await expect(reloaded.getByLabel("갭 내부 진입")).not.toBeChecked();
  await expect(reloaded.getByLabel("갭이 완전히 채워지면 무효화")).not.toBeChecked();
  await expect(reloaded.getByLabel("갭 반대편 종가 관통 시 무효화")).toBeChecked();
  await expect(reloaded.getByLabel("ATR 비교 방식")).toHaveValue("above");
  await expect(reloaded.getByLabel("거래량 비교 방식")).toHaveValue("above");
  await expect(reloaded.getByLabel("ROC 계산 기간")).toHaveValue("21");
  await expect(reloaded.getByLabel("ROC 기준 변화율(%)")).toHaveValue("1.5");
  await expect(reloaded.getByText("현재 분석 구간 시작부터 계산한 누적 거래량 가중 평균가격과 비교합니다.")).toBeVisible();
  await expectVwapUsesIndicatorLine(reloaded);

  const strategyId = strategyRowId.replace(/^strategy-row-/, "");
  const canonicalResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId)}`,
  );
  expect(canonicalResponse.ok(), await canonicalResponse.text()).toBe(true);
  const body = await canonicalResponse.json() as {
    data?: {
      definition?: {
        entryConditions?: { long?: { children?: Array<{ type?: string; parameters?: Record<string, unknown>; comparison?: string; value?: number | boolean }> } };
      };
    };
  };
  const conditions = body.data?.definition?.entryConditions?.long?.children ?? [];
  expect(conditions.find((condition) => condition.type === "bullish_order_block")?.parameters).toMatchObject({
    body_only: true,
    mitigation_pct: 42,
    atr_period: 17,
    min_impulse_atr_mult: 1.4,
    min_impulse_pct: 0.35,
    min_volume_mult: 1.8,
    max_age_bars: 61,
    invalidate_on_close_beyond: false,
    first_touch_only: true,
    retest_allowed: true,
    entry_inside_block: false,
  });
  expect(conditions.find((condition) => condition.type === "bullish_fvg")?.parameters).toMatchObject({
    atr_period: 19,
    min_gap_abs: 0.75,
    min_gap_pct: 0.12,
    atr_relative_mult: 0.3,
    partial_fill_pct: 35,
    max_age_bars: 62,
    first_touch_only: true,
    entry_inside_gap: false,
    full_fill_invalidates: false,
    invalidate_on_close_through: true,
  });
  expect(conditions.find((condition) => condition.type === "atr")).toMatchObject({
    comparison: "above",
    value: 0,
  });
  expect(conditions.find((condition) => condition.type === "volume")).toMatchObject({
    comparison: "above",
    value: 0,
  });
  expect(conditions.find((condition) => condition.type === "roc")).toMatchObject({
    parameters: { period: 21 },
    comparison: "above",
    value: 1.5,
  });
  expect(conditions.find((condition) => condition.type === "vwap")).toMatchObject({
    parameters: { compare_to_price: true },
    comparison: "below",
  });
});
