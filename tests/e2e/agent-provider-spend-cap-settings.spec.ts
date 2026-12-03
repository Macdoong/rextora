import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI provider monthly spend cap saves and reloads through Settings", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  await page.goto("/settings");
  await page.getByTestId("lifecycle-settings-shell").waitFor({ state: "visible" });
  await page.locator('[data-settings-shell-ready="true"]').waitFor({ state: "attached" });
  await page.getByTestId("settings-tab-btn-ai").click();
  const settings = page.getByTestId("ai-provider-settings");
  await expect(settings).toBeVisible();
  await expect(settings.getByTestId("ai-provider-monthly-spend-budget")).toBeVisible();

  const cap = settings.getByTestId("ai-provider-owner-spend-cap");
  await expect(cap).toHaveValue("");
  await cap.fill("0");
  await settings.getByRole("button", { name: "한도 저장" }).click();
  await expect(settings.getByRole("status")).toContainText("월간 추정 한도를 저장했습니다.");
  await expect(cap).toHaveValue("0");

  const savedResponse = await page.request.get(`${origin}/api/rextora/agent/provider-usage`);
  expect(savedResponse.ok(), await savedResponse.text()).toBe(true);
  const savedBody = await savedResponse.json() as {
    monthlySpendBudget?: { ownerLimitUsd?: number | null; limitUsd?: number | null; status?: string };
  };
  expect(savedBody.monthlySpendBudget).toMatchObject({
    ownerLimitUsd: 0,
    limitUsd: 0,
    status: "limit_reached",
  });

  await page.reload();
  await page.getByTestId("settings-tab-btn-ai").click();
  const reloadedSettings = page.getByTestId("ai-provider-settings");
  await expect(reloadedSettings.getByTestId("ai-provider-owner-spend-cap")).toHaveValue("0");
  await expect(reloadedSettings.getByTestId("ai-provider-monthly-spend-budget")).toContainText("$0.00");
});

test("AI provider research-plan spend cap saves and reloads through Settings", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  await page.goto("/settings");
  await page.getByTestId("lifecycle-settings-shell").waitFor({ state: "visible" });
  await page.locator('[data-settings-shell-ready="true"]').waitFor({ state: "attached" });
  await page.getByTestId("settings-tab-btn-ai").click();
  const settings = page.getByTestId("ai-provider-settings");
  await expect(settings).toBeVisible();

  await settings.getByTestId("ai-provider-owner-spend-cap").fill("1");
  const researchCap = settings.getByTestId("ai-provider-research-spend-cap");
  await researchCap.fill("0.25");
  await settings.getByRole("button", { name: "한도 저장" }).click();
  await expect(settings.getByRole("status")).toContainText("추정 한도를 저장했습니다.");
  await expect(researchCap).toHaveValue("0.25");

  const savedResponse = await page.request.get(`${origin}/api/rextora/agent/provider-usage`);
  expect(savedResponse.ok(), await savedResponse.text()).toBe(true);
  const savedBody = await savedResponse.json() as {
    monthlySpendBudget?: { ownerLimitUsd?: number | null; perResearchRunLimitUsd?: number | null };
  };
  expect(savedBody.monthlySpendBudget).toMatchObject({
    ownerLimitUsd: 1,
    perResearchRunLimitUsd: 0.25,
  });

  await page.reload();
  await page.getByTestId("settings-tab-btn-ai").click();
  const reloadedSettings = page.getByTestId("ai-provider-settings");
  await expect(reloadedSettings.getByTestId("ai-provider-owner-spend-cap")).toHaveValue("1");
  await expect(reloadedSettings.getByTestId("ai-provider-research-spend-cap")).toHaveValue("0.25");
});
