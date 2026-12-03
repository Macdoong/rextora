import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

const shots = path.join(process.cwd(), "tmp", "scalp-arena-review", "step5");
const recordings = path.join(shots, "recordings");

async function ready(page: Page) {
  await expect(page.getByTestId("scalp-ready")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("scalp-equity")).not.toHaveText("—");
  await expect(page.getByTestId("scalp-symbol-BTCUSDT").first()).toBeVisible();
  await expect.poll(async () => Number(await page.getByTestId("scalp-chart").getAttribute("data-candle-count"))).toBeGreaterThan(0);
  await page.evaluate(() => window.scrollTo(0, 0));
}

async function assertCoreVisible(page: Page) {
  const box = await page.evaluate(() => {
    const pick = (id: string) => document.querySelector(`[data-testid='${id}']`)?.getBoundingClientRect();
    const ids = ["scalp-equity", "scalp-chart", "scalp-status", "scalp-long", "scalp-short", "scalp-skip", "scalp-close"];
    const rects = Object.fromEntries(ids.map((id) => [id, pick(id)]));
    const chart = rects["scalp-chart"];
    const close = rects["scalp-close"];
      const overlap = chart && close
        ? close.top < chart.bottom - 4 && close.bottom > chart.top + 4 && close.left < chart.right && close.right > chart.left
        : true;
      return {
      widths: Object.fromEntries(ids.map((id) => [id, rects[id]?.width ?? 0])),
      heights: { chart: chart?.height ?? 0, close: close?.height ?? 0 },
      chartTop: chart?.top ?? null,
      chartBottom: chart?.bottom ?? null,
      closeTop: close?.top ?? null,
      closeBottom: close?.bottom ?? null,
      overlap,
      client: document.documentElement.clientWidth,
      root: (document.querySelector("[data-testid='scalp-arena']") as HTMLElement | null)?.getBoundingClientRect().width ?? 0,
    };
  });
  expect(box.root).toBeGreaterThan(box.client * 0.85);
  expect(box.widths["scalp-chart"]).toBeGreaterThan(180);
  expect(box.heights.chart).toBeGreaterThan(140);
  expect(box.widths["scalp-long"]).toBeGreaterThan(48);
  expect(box.widths["scalp-close"]).toBeGreaterThan(48);
  expect(box.overlap, JSON.stringify(box)).toBe(false);
  await expect(page.getByTestId("scalp-fixture-long")).toHaveCount(0);
}

test.use({ video: "on" });

test("step5 arena layouts and play states", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  fs.mkdirSync(recordings, { recursive: true });
  await loginAsE2eCeo(page);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/scalp-arena");
  await ready(page);
  await assertCoreVisible(page);
  await page.screenshot({ path: path.join(shots, "pc-monitoring.png") });

  await page.evaluate(async () => {
    await fetch("/api/rextora/scalp-arena", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "virtual", action: "fixture", fixture: "long" }),
    });
  });
  await expect(page.getByTestId("scalp-opportunity")).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: path.join(shots, "pc-opportunity.png") });
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-long").click();
  await expect(page.getByTestId("scalp-position")).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: path.join(shots, "pc-position.png") });

  await page.setViewportSize({ width: 390, height: 616 });
  await ready(page);
  await assertCoreVisible(page);
  await page.screenshot({ path: path.join(shots, "cover-390-position.png") });
  await page.setViewportSize({ width: 720, height: 954 });
  await ready(page);
  await assertCoreVisible(page);
  await page.screenshot({ path: path.join(shots, "open-720-position.png") });

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-close").click();
  await expect(page.getByTestId("scalp-position")).toHaveCount(0, { timeout: 15_000 });
  await page.screenshot({ path: path.join(shots, "pc-closed.png") });

  for (const viewport of [
    { name: "cover-360", width: 360, height: 568 },
    { name: "cover-390", width: 390, height: 616 },
    { name: "open-600", width: 600, height: 795 },
    { name: "open-720", width: 720, height: 954 },
    { name: "open-840", width: 840, height: 1113 },
    { name: "pc-1920", width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await ready(page);
    await assertCoreVisible(page);
    if (viewport.name === "cover-390" || viewport.name === "open-720") {
      await page.screenshot({ path: path.join(shots, `${viewport.name}.png`) });
    }
  }

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.getByTestId("scalp-settings").click();
  await expect(page.getByRole("dialog", { name: "아레나 설정" })).toBeVisible();
  await page.screenshot({ path: path.join(shots, "settings.png") });
  await page.getByRole("button", { name: "닫기" }).click();

  await page.getByTestId("scalp-mode-live").click();
  await expect(page.getByTestId("scalp-connection")).toHaveText("실시간", { timeout: 25_000 });
  await page.screenshot({ path: path.join(shots, "live-market.png") });
  await page.getByTestId("scalp-mode-virtual").click();
  await expect(page.getByTestId("scalp-ready")).toBeVisible();

  await page.evaluate(async () => {
    await fetch("/api/rextora/scalp-arena", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "virtual", action: "fixture", fixture: "long" }),
    });
  });
  await expect(page.getByTestId("scalp-trade-dock").getByTestId("scalp-long")).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-long").click();
  await expect(page.getByTestId("scalp-position")).toBeVisible();
  await page.getByTestId("scalp-end").click();
  await expect(page.getByTestId("scalp-result")).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: path.join(shots, "session-result.png") });
  void recordings;
  void testInfo;
});