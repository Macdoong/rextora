import { expect, test } from "@playwright/test";
import { createDefaultSettings } from "../../src/lib/rextora/settings/defaultSettings";
import { loginAsE2eCeo } from "./e2eAuth";

test("system settings expose explicit Live permission and risk confirmation without starting a session", async ({ page }) => {
  let persisted = createDefaultSettings();
  const writes: Array<Record<string, unknown>> = [];
  let liveSessionPosts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/rextora/scalp-arena/live-session") {
      liveSessionPosts += 1;
    }
  });
  await page.route("**/api/rextora/settings", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ json: { ok: true, data: { settings: persisted, secretsNotice: "" } } });
      return;
    }
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as {
        settings: ReturnType<typeof createDefaultSettings>;
        confirmLivePermission?: boolean;
        livePermissionConfirmationText?: string;
        confirmRiskSettings?: boolean;
      };
      writes.push(body);
      persisted = {
        ...body.settings,
        trading: {
          ...body.settings.trading,
          liveTradingEnabled: body.settings.trading.allowLiveTrading,
        },
        risk: {
          ...body.settings.risk,
          riskSettingsConfirmed: body.confirmRiskSettings === true
            ? true
            : persisted.risk.riskSettingsConfirmed,
        },
      };
      await route.fulfill({ json: { ok: true, data: { settings: persisted } } });
      return;
    }
    await route.continue();
  });

  await loginAsE2eCeo(page);
  await page.goto("/settings#exchange");
  await page.getByRole("button", { name: "거래소 연결" }).click();
  const settings = page.getByTestId("settings-tabs");
  const livePermission = settings.getByTestId("settings-field-allowLiveTrading");
  await expect(livePermission).toBeVisible();
  await expect(livePermission).not.toBeChecked();
  await expect(settings.getByTestId("settings-risk-confirmation")).not.toBeChecked();

  await livePermission.check();
  await settings.getByRole("button", { name: "저장", exact: true }).click();
  await expect(settings.getByText(/확인 문구.*실전 매매 허용/)).toBeVisible();
  expect(writes).toHaveLength(0);

  await settings.getByTestId("settings-live-permission-confirmation").fill("실전 매매 허용");
  await settings.getByTestId("settings-risk-confirmation").check();
  await settings.getByRole("button", { name: "저장", exact: true }).click();
  await expect(settings.getByText("설정이 저장되었습니다.")).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    confirmLivePermission: true,
    livePermissionConfirmationText: "실전 매매 허용",
    confirmRiskSettings: true,
    settings: { trading: { allowLiveTrading: true } },
  });
  expect(liveSessionPosts).toBe(0);

  await page.reload();
  const reloadedSettings = page.getByTestId("settings-tabs");
  await expect(reloadedSettings.getByTestId("settings-field-allowLiveTrading")).toBeChecked();
  await expect(reloadedSettings.getByTestId("settings-risk-confirmation")).not.toBeChecked();
  expect(liveSessionPosts).toBe(0);
});
