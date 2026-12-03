import { expect, test } from "@playwright/test";
import { defaultDefinition } from "../../src/lib/rextora/strategy/definition/validator";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("BOS wick control explains close precedence and persists the active choice", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  const strategyName = `[E2E] BOS close and wick ${Date.now()}`;
  const definition = defaultDefinition({
    strategyId: "pending",
    strategyName,
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  definition.entryConditions.long.children = [{
    id: "bos-close-wick-e2e",
    type: "break_of_structure",
    category: "structure",
    enabled: true,
    parameters: {
      pivot_lookback: 3,
      min_swing_distance_pct: 0.1,
      confirmation_candles: 0,
      wick_inclusion: false,
      atr_threshold_mult: 0.5,
    },
    comparison: "true",
    value: true,
    validationStatus: "ok",
  }];
  const created = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name: strategyName, strategyType: "condition_builder", timeframe: "15m", definition },
    headers: { Origin: origin, "Idempotency-Key": crypto.randomUUID() },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const createdBody = await created.json() as { data?: { id?: string } };
  const strategyId = createdBody.data?.id;
  expect(strategyId).toBeTruthy();
  if (!strategyId) throw new Error("isolated BOS strategy was not created");

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder).toBeVisible();
  const strategyRow = builder.getByTestId(`strategy-row-${strategyId}`);
  await expect(strategyRow).toBeVisible();
  await strategyRow.click();

  await builder.getByTestId("strategy-step-chip-1").click();
  await builder.getByRole("combobox", { name: /조건 추가/ }).first().selectOption("break_of_structure");
  const conditionSettings = builder.getByTestId("condition-settings-bos-close-wick-e2e");
  const closeConfirmation = conditionSettings.getByLabel("종가 돌파 확인");
  const wickInclusion = conditionSettings.getByLabel("꼬리 돌파 포함");

  await expect(closeConfirmation).toBeChecked();
  await expect(wickInclusion).toBeDisabled();
  await expect(conditionSettings).toContainText(
    "종가 확인이 켜져 있어 종가 기준으로 판정합니다. 꼬리 돌파를 쓰려면 종가 돌파 확인을 끄세요.",
  );

  await closeConfirmation.uncheck();
  await expect(wickInclusion).toBeEnabled();
  await wickInclusion.check();
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  await page.reload();
  const reloadedBuilder = page.getByTestId("strategy-builder");
  await reloadedBuilder.getByTestId("strategy-step-chip-0").click();
  await reloadedBuilder.getByTestId(`strategy-row-${strategyId}`).click();
  await reloadedBuilder.getByTestId("strategy-step-chip-1").click();
  const reloadedSettings = reloadedBuilder.getByTestId("condition-settings-bos-close-wick-e2e");
  await expect(reloadedSettings.getByLabel("종가 돌파 확인")).not.toBeChecked();
  await expect(reloadedSettings.getByLabel("꼬리 돌파 포함")).toBeEnabled();
  await expect(reloadedSettings.getByLabel("꼬리 돌파 포함")).toBeChecked();

  const canonical = await page.request.get(`${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId)}`);
  expect(canonical.ok(), await canonical.text()).toBe(true);
  const body = await canonical.json() as {
    data?: {
      definition?: {
        entryConditions?: {
          long?: {
            children?: Array<{ type?: string; parameters?: Record<string, unknown> }>;
          };
        };
      };
    };
  };
  const bos = body.data?.definition?.entryConditions?.long?.children
    ?.find((condition) => condition.type === "break_of_structure");
  expect(bos?.parameters).toMatchObject({ close_confirmation: false, wick_inclusion: true });
});

test("non-BOS structure conditions expose and persist evaluator close/wick settings", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  const strategyName = `[E2E] Higher-high close and wick ${Date.now()}`;
  const definition = defaultDefinition({
    strategyId: "pending",
    strategyName,
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  definition.entryConditions.long.children = [{
    id: "higher-high-close-wick-e2e",
    type: "higher_high",
    category: "structure",
    enabled: true,
    parameters: {
      pivot_lookback: 3,
      atr_period: 14,
      atr_threshold_mult: 0.5,
      confirmation_candles: 0,
      min_swing_distance_pct: 0.1,
      close_confirmation: true,
      wick_inclusion: false,
    },
    comparison: "true",
    value: true,
    validationStatus: "ok",
  }];
  const created = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name: strategyName, strategyType: "condition_builder", timeframe: "15m", definition },
    headers: { Origin: origin, "Idempotency-Key": crypto.randomUUID() },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const createdBody = await created.json() as { data?: { id?: string } };
  const strategyId = createdBody.data?.id;
  expect(strategyId).toBeTruthy();
  if (!strategyId) throw new Error("isolated higher-high strategy was not created");

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder).toBeVisible();
  await builder.getByTestId(`strategy-row-${strategyId}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  const settings = builder.getByTestId("condition-settings-higher-high-close-wick-e2e");
  const closeConfirmation = settings.getByLabel("종가 돌파 확인");
  const wickInclusion = settings.getByLabel("꼬리 돌파 포함");
  await expect(closeConfirmation).toBeChecked();
  await expect(wickInclusion).toBeDisabled();
  await closeConfirmation.uncheck();
  await expect(wickInclusion).toBeEnabled();
  await wickInclusion.check();
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  await reloaded.getByTestId(`strategy-row-${strategyId}`).click();
  await reloaded.getByTestId("strategy-step-chip-1").click();
  const reloadedSettings = reloaded.getByTestId("condition-settings-higher-high-close-wick-e2e");
  await expect(reloadedSettings.getByLabel("종가 돌파 확인")).not.toBeChecked();
  await expect(reloadedSettings.getByLabel("꼬리 돌파 포함")).toBeEnabled();
  await expect(reloadedSettings.getByLabel("꼬리 돌파 포함")).toBeChecked();

  const canonical = await page.request.get(`${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId)}`);
  expect(canonical.ok(), await canonical.text()).toBe(true);
  const body = await canonical.json() as {
    data?: {
      definition?: {
        entryConditions?: {
          long?: {
            children?: Array<{ type?: string; parameters?: Record<string, unknown> }>;
          };
        };
      };
    };
  };
  const higherHigh = body.data?.definition?.entryConditions?.long?.children
    ?.find((condition) => condition.type === "higher_high");
  expect(higherHigh?.parameters).toMatchObject({ close_confirmation: false, wick_inclusion: true });
});
