import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

test("scalp arena live paper uses public prices without orders", async ({ page }) => {
  test.setTimeout(60_000);
  await loginAsE2eCeo(page);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/scalp-arena");
  await expect(page.getByTestId("scalp-ready")).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("scalp-mode-live").click();
  await expect(page.getByTestId("scalp-notice")).toContainText("모의매매", { timeout: 15_000 });
  await expect(page.getByTestId("scalp-connection")).toHaveText("실시간", { timeout: 25_000 });
  await expect(page.getByTestId("scalp-symbol-BTCUSDT")).not.toContainText("—");
});