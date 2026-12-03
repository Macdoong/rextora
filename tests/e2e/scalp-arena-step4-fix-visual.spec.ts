import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

const shots = path.join(process.cwd(), "tmp", "scalp-arena-review", "step4-fix");

const viewports = [
  { name: "cover-360", width: 360, height: 568, minBody: 320 },
  { name: "cover-390", width: 390, height: 616, minBody: 340 },
  { name: "cover-412", width: 412, height: 651, minBody: 360 },
  { name: "cover-480", width: 480, height: 758, minBody: 420 },
  { name: "open-600", width: 600, height: 795, minBody: 540 },
  { name: "open-720", width: 720, height: 954, minBody: 640 },
  { name: "open-840", width: 840, height: 1113, minBody: 760 },
  { name: "pc-1366", width: 1366, height: 768, minBody: 1100 },
  { name: "pc-1920", width: 1920, height: 1080, minBody: 1500 },
];

async function assertReadableLayout(page: import("@playwright/test").Page, minBody: number) {
  const metrics = await page.evaluate(() => {
    const root = document.querySelector("[data-testid='scalp-arena']") as HTMLElement | null;
    const chart = document.querySelector("[data-testid='scalp-chart']") as HTMLElement | null;
    const dock = document.querySelector("[data-testid='scalp-trade-dock']") as HTMLElement | null;
    const longBtn = document.querySelector("[data-testid='scalp-long']") as HTMLElement | null;
    return {
      root: root?.getBoundingClientRect().width ?? 0,
      chart: chart?.getBoundingClientRect().width ?? 0,
      chartHeight: chart?.getBoundingClientRect().height ?? 0,
      dock: dock?.getBoundingClientRect().width ?? 0,
      long: longBtn?.getBoundingClientRect().width ?? 0,
      client: document.documentElement.clientWidth,
    };
  });
  expect(metrics.root).toBeGreaterThan(minBody);
  expect(metrics.chart).toBeGreaterThan(minBody * 0.45);
  expect(metrics.chartHeight).toBeGreaterThan(160);
  expect(metrics.dock).toBeGreaterThan(minBody * 0.5);
  expect(metrics.long).toBeGreaterThan(48);
  expect(metrics.root).toBeLessThanOrEqual(metrics.client + 2);
}

test("step4-fix layouts show real session data at full width", async ({ page }) => {
  test.setTimeout(180_000);
  fs.mkdirSync(shots, { recursive: true });
  await loginAsE2eCeo(page);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/scalp-arena?lab=1");
  await expect(page.getByTestId("scalp-ready")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("scalp-symbol-BTCUSDT")).toBeVisible();
  await expect(page.getByTestId("scalp-symbol-ETHUSDT")).toBeVisible();
  await expect(page.getByTestId("scalp-equity")).not.toHaveText("—");
  await expect(page.getByTestId("scalp-chart")).toBeVisible();
  await expect.poll(async () => Number(await page.getByTestId("scalp-chart").getAttribute("data-candle-count"))).toBeGreaterThan(0);
  await assertReadableLayout(page, 1100);
  await page.screenshot({ path: path.join(shots, "monitoring-1366.png") });

  await page.getByTestId("scalp-fixture-long").click();
  await expect(page.getByTestId("scalp-opportunity")).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: path.join(shots, "opportunity-1366.png") });
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-long").click();
  await expect(page.getByTestId("scalp-position")).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: path.join(shots, "position-1366.png") });
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-close").click();
  await expect(page.getByTestId("scalp-position")).toHaveCount(0, { timeout: 15_000 });
  await page.screenshot({ path: path.join(shots, "closed-1366.png") });

  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await expect(page.getByTestId("scalp-ready")).toBeVisible();
    await expect(page.getByTestId("scalp-equity")).not.toHaveText("—");
    await assertReadableLayout(page, viewport.minBody);
    await page.screenshot({ path: path.join(shots, `${viewport.name}.png`) });
  }

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.getByTestId("scalp-settings").click();
  await expect(page.getByRole("dialog", { name: "아레나 설정" })).toBeVisible();
  await page.screenshot({ path: path.join(shots, "settings-1366.png") });
  await page.getByRole("button", { name: "닫기" }).click();

  await page.getByTestId("scalp-fixture-long").click();
  await expect(page.getByTestId("scalp-trade-dock").getByTestId("scalp-long")).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-long").click();
  await expect(page.getByTestId("scalp-position")).toBeVisible();
  await page.getByTestId("scalp-end").click();
  await expect(page.getByTestId("scalp-result")).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: path.join(shots, "session-1366.png") });
});