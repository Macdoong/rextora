import { expect, test } from "@playwright/test";
import {
  E2E_CEO_PASSWORD,
  E2E_CEO_USERNAME,
} from "./e2eAuth";
import type {
  CanonicalStrategyDefinition,
  LeafCondition,
  LeafConditionType,
} from "@/src/lib/rextora/strategy/definition/types";

const origin = "http://127.0.0.1:3100";

test("legacy filter thresholds hydrate, survive a no-op save, and retain canonical edits", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);

  const created = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "create",
      name: `격리 필터 복원 ${Date.now()}`,
      strategyType: "condition_builder",
      timeframe: "15m",
    },
    headers: { Origin: origin },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const createdBody = await created.json() as {
    data?: { id?: string; strategyHash?: string; strategyRevision?: string; definition?: CanonicalStrategyDefinition };
  };
  const strategyId = createdBody.data?.id;
  const definition = createdBody.data?.definition;
  expect(strategyId).toBeTruthy();
  expect(definition).toBeTruthy();
  if (!strategyId || !definition) throw new Error("Isolated condition strategy was not created");

  const thresholds: Array<{
    id: string;
    type: LeafConditionType;
    parameter: string;
    parameterValue: number;
    additionalParameter?: string;
    additionalParameterValue?: number;
  }> = [
    { id: "legacy-cost-guard", type: "cost_guard", parameter: "cost_guard_k", parameterValue: 2.5 },
    { id: "legacy-quote-rank", type: "quote_volume_rank", parameter: "max_rank", parameterValue: 12 },
    { id: "legacy-breakout-volume", type: "breakout_volume_multiplier", parameter: "mult", parameterValue: 2.25, additionalParameter: "lookback_bars", additionalParameterValue: 20 },
    { id: "legacy-min-volatility", type: "min_volatility", parameter: "min", parameterValue: 1.5 },
    { id: "legacy-max-volatility", type: "max_volatility", parameter: "max", parameterValue: 35 },
    { id: "legacy-spread-limit", type: "spread_limit", parameter: "max", parameterValue: 0.25 },
  ];
  const conditions: LeafCondition[] = thresholds.map((item) => ({
    id: item.id,
    type: item.type,
    category: "filter",
    enabled: true,
    parameters: { [item.parameter]: item.parameterValue },
    comparison: "true",
    value: null,
    validationStatus: "ok",
  }));
  definition.entryConditions.long.children = conditions;

  const seeded = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "save", id: strategyId, expectedStrategyRevision: createdBody.data?.strategyRevision, patch: { definition } },
    headers: { Origin: origin },
  });
  expect(seeded.ok(), await seeded.text()).toBe(true);

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await builder.getByTestId(`strategy-row-${strategyId}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();

  for (const item of thresholds) {
    const input = builder.locator(`#condition-${item.id}-value`);
    await expect(input).toBeVisible();
    await expect(input).toHaveValue(String(item.parameterValue));
    await expect(input).toBeEnabled();
    if (item.additionalParameter) {
      const additional = builder.locator(`#condition-${item.id}-${item.additionalParameter}`);
      await expect(additional).toBeVisible();
      await expect(additional).toHaveValue(String(item.additionalParameterValue));
      await expect(additional).toBeEnabled();
    }
  }

  const beforeNoOp = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId)}`,
  );
  expect(beforeNoOp.ok()).toBe(true);
  const beforeNoOpBody = await beforeNoOp.json() as {
    data?: { definition?: CanonicalStrategyDefinition };
  };
  await builder.getByTestId("strategy-step-chip-0").click();
  const nameInput = builder.getByLabel("전략 이름");
  await nameInput.fill(`격리 필터 복원 메타데이터 ${Date.now()}`);
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();
  await page.reload();
  await builder.getByTestId(`strategy-row-${strategyId}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();

  const afterNoOp = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId)}`,
  );
  expect(afterNoOp.ok()).toBe(true);
  const afterNoOpBody = await afterNoOp.json() as {
    data?: { definition?: CanonicalStrategyDefinition };
  };
  expect(afterNoOpBody.data?.definition?.entryConditions.long.children)
    .toEqual(beforeNoOpBody.data?.definition?.entryConditions.long.children);

  await builder.locator("#condition-legacy-quote-rank-value").fill("15");
  await builder.locator("#condition-legacy-breakout-volume-lookback_bars").fill("15");
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();
  await page.reload();
  await builder.getByTestId(`strategy-row-${strategyId}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  await expect(builder.locator("#condition-legacy-quote-rank-value")).toHaveValue("15");
  await expect(builder.locator("#condition-legacy-breakout-volume-lookback_bars")).toHaveValue("15");

  const afterEdit = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId)}`,
  );
  expect(afterEdit.ok()).toBe(true);
  const afterEditBody = await afterEdit.json() as {
    data?: { definition?: CanonicalStrategyDefinition };
  };
  expect(afterEditBody.data?.definition?.entryConditions.long.children)
    .toEqual(conditions.map((condition) => {
      if (condition.id === "legacy-quote-rank") return { ...condition, value: 15 };
      if (condition.id === "legacy-breakout-volume") {
        return { ...condition, parameters: { ...condition.parameters, lookback_bars: 15 } };
      }
      return condition;
    }));
});
