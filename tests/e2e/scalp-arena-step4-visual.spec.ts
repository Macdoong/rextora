import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

const shots = path.join(process.cwd(), "tmp", "scalp-arena-review", "step4");
const recordings = path.join(shots, "recordings");

const viewports = [
  { name: "cover-360", width: 360, height: 568 },
  { name: "cover-390", width: 390, height: 616 },
  { name: "cover-412", width: 412, height: 651 },
  { name: "cover-480", width: 480, height: 758 },
  { name: "open-600", width: 600, height: 795 },
  { name: "open-720", width: 720, height: 954 },
  { name: "open-840", width: 840, height: 1113 },
  { name: "pc-1366", width: 1366, height: 768 },
  { name: "pc-1920", width: 1920, height: 1080 },
];

test.use({ video: "on" });

test("step4 scalp arena visual fixtures", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  fs.mkdirSync(shots, { recursive: true });
  fs.mkdirSync(recordings, { recursive: true });
  await loginAsE2eCeo(page);
  await page.goto("/scalp-arena?lab=1");
  await expect(page.getByTestId("scalp-arena")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("scalp-notice")).toBeVisible();
  await page.screenshot({ path: path.join(shots, "monitoring-1366.png"), fullPage: true });

  if (await page.getByTestId("scalp-fixture-long").isVisible().catch(() => false)) {
    await page.getByTestId("scalp-fixture-long").click();
    await expect(page.getByTestId("scalp-opportunity")).toBeVisible({ timeout: 15_000 });
    await page.screenshot({ path: path.join(shots, "opportunity-1366.png"), fullPage: true });
    await page.getByTestId("scalp-trade-dock").getByTestId("scalp-long").click();
    await expect(page.getByTestId("scalp-position")).toBeVisible({ timeout: 15_000 });
    await page.screenshot({ path: path.join(shots, "position-long-1366.png"), fullPage: true });
    await page.getByTestId("scalp-trade-dock").getByTestId("scalp-close").click();
    await expect(page.getByTestId("scalp-position")).toHaveCount(0, { timeout: 15_000 });
    await page.screenshot({ path: path.join(shots, "closed-1366.png"), fullPage: true });
  }

  await page.getByTestId("scalp-settings").click();
  await expect(page.getByRole("dialog", { name: "아레나 설정" })).toBeVisible();
  await page.screenshot({ path: path.join(shots, "settings-1366.png"), fullPage: true });
  await page.getByRole("button", { name: "닫기" }).click();

  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/scalp-arena?lab=1");
    await expect(page.getByTestId("scalp-arena")).toBeVisible({ timeout: 30_000 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    expect(overflow).toBe(false);
    await page.screenshot({ path: path.join(shots, `${viewport.name}.png`), fullPage: true });
  }

  const video = await page.video()?.path();
  if (video) {
    const target = path.join(recordings, `${testInfo.project.name}-step4.webm`);
    fs.copyFileSync(video, target);
  }
});