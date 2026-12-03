import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("Strategy Builder persists support-zone breakout confirmation through reload", async ({ page }) => {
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
      name: "격리 지지 구간 확인 전략",
      strategyType: "condition_builder",
      timeframe: "15m",
    },
    headers: { Origin: origin },
  });
  expect(seedResponse.ok(), await seedResponse.text()).toBe(true);

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder).toBeVisible();
  await expect.poll(() => builder.locator('[data-testid^="strategy-row-"]').count()).toBeGreaterThan(0);
  const beforeIds = await builder.locator('[data-testid^="strategy-row-"]').evaluateAll((rows) =>
    rows.map((row) => row.getAttribute("data-testid")),
  );

  await builder.getByTestId("strategy-create").click();
  await expect.poll(async () => {
    const ids = await builder.locator('[data-testid^="strategy-row-"]').evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("data-testid")),
    );
    return ids.find((id) => id && !beforeIds.includes(id)) ?? null;
  }).not.toBeNull();
  const strategyRowId = (await builder.locator('[data-testid^="strategy-row-"]').evaluateAll((rows) =>
    rows.map((row) => row.getAttribute("data-testid")),
  )).find((id) => id && !beforeIds.includes(id));
  expect(strategyRowId).toBeTruthy();
  if (!strategyRowId) throw new Error("new isolated strategy was not found");

  await builder.getByTestId("strategy-step-chip-1").click();
  const addCondition = builder.getByRole("combobox", { name: /조건 추가/ }).first();
  await addCondition.selectOption("support_zone");
  const breakoutConfirmation = builder.getByLabel("돌파 확인");
  await expect(breakoutConfirmation).not.toBeChecked();
  await breakoutConfirmation.check();
  await expect(builder.locator('[data-testid^="condition-semantics-"]'))
    .toContainText("지지 구간 하단 아래에서 종가가 마감해야");
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  const strategyId = strategyRowId.replace(/^strategy-row-/, "");
  const savedResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId)}`,
  );
  expect(savedResponse.ok(), await savedResponse.text()).toBe(true);
  const savedBody = await savedResponse.json() as {
    data?: { definition?: { entryConditions?: { long?: { children?: Array<{ type?: string; parameters?: Record<string, unknown> }> } } } };
  };
  const savedSupportZone = savedBody.data?.definition?.entryConditions?.long?.children?.find(
    (condition) => condition.type === "support_zone",
  );
  expect(savedSupportZone?.parameters?.breakout_confirmation).toBe(true);

  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  const createdStrategyRow = reloaded.locator(`[data-testid="${strategyRowId}"]`);
  await createdStrategyRow.click();
  await expect(createdStrategyRow).toHaveClass(/border-sky-500/);
  await reloaded.getByTestId("strategy-step-chip-1").click();
  await expect(reloaded.getByLabel("돌파 확인")).toBeChecked();
});
