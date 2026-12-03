import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

const shots = path.join(process.cwd(), "tmp", "scalp-arena-review", "step7");

async function ready(page: Page) {
  await expect(page.getByTestId("scalp-ready")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("scalp-equity")).not.toHaveText("—");
  await expect.poll(async () => Number(await page.getByTestId("scalp-chart").getAttribute("data-candle-count"))).toBeGreaterThan(0);
  await page.evaluate(() => window.scrollTo(0, 0));
}

async function measure(page: Page) {
  return page.evaluate(() => {
    const row = document.querySelector(".arena-watch-row");
    const rows = [...document.querySelectorAll(".arena-watch-row")];
    const chart = document.querySelector("[data-testid='scalp-chart']")?.getBoundingClientRect();
    const tp = document.querySelector("[data-testid='scalp-tp']")?.getBoundingClientRect();
    const sl = document.querySelector("[data-testid='scalp-sl']")?.getBoundingClientRect();
    const dock = document.querySelector("[data-testid='scalp-trade-dock']")?.getBoundingClientRect();
    const toast = document.querySelector("[data-testid='scalp-message']")?.getBoundingClientRect();
    const overlap = (a?: DOMRect, b?: DOMRect) => Boolean(a && b && a.bottom > b.top + 2 && a.top < b.bottom - 2 && a.right > b.left && a.left < b.right);
    const hit = (id: string) => {
      const el = document.querySelector(`[data-testid='${id}']`) as HTMLElement | null;
      if (!el) return false;
      const box = el.getBoundingClientRect();
      const node = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return Boolean(node && (node === el || el.contains(node)));
    };
    return {
      rowHeight: row?.getBoundingClientRect().height ?? 0,
      visibleRows: rows.filter((item) => {
        const box = item.getBoundingClientRect();
        return box.height > 20 && box.top >= 0 && box.bottom <= window.innerHeight;
      }).length,
      chartHeight: chart?.height ?? 0,
      toastOverlapsStops: overlap(toast, tp) || overlap(toast, sl),
      stopsAboveDock: !tp || !sl || !dock ? true : sl.bottom <= dock.top + 1 && tp.bottom <= dock.top + 1,
      buttons: ["scalp-long", "scalp-short", "scalp-skip", "scalp-close"].map((id) => ({ id, hit: hit(id) })),
      fixtureCount: document.querySelectorAll("[data-testid='scalp-fixture-long']").length,
    };
  });
}

test("step7 layout measurements", async ({ page }) => {
  test.setTimeout(120_000);
  fs.mkdirSync(shots, { recursive: true });
  await loginAsE2eCeo(page);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/scalp-arena");
  await ready(page);
  await page.getByTestId("scalp-mode-live").click();
  await expect(page.getByTestId("scalp-connection")).toHaveText("실시간", { timeout: 25_000 });
  await page.screenshot({ path: path.join(shots, "pc-live.png") });
  await page.getByTestId("scalp-mode-virtual").click();
  await ready(page);
  const watch = await measure(page);
  expect(watch.rowHeight).toBeGreaterThanOrEqual(48);
  expect(watch.rowHeight).toBeLessThanOrEqual(58);
  expect(watch.visibleRows).toBeGreaterThanOrEqual(5);
  expect(watch.fixtureCount).toBe(0);
  await page.setViewportSize({ width: 390, height: 616 });
  await ready(page);
  await page.screenshot({ path: path.join(shots, "cover-390.png") });
  await page.setViewportSize({ width: 720, height: 954 });
  await ready(page);
  await page.screenshot({ path: path.join(shots, "open-720.png") });
  await page.setViewportSize({ width: 1366, height: 768 });
  await ready(page);

  await page.evaluate(async () => {
    await fetch("/api/rextora/scalp-arena", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "virtual", action: "fixture", fixture: "long" }),
    });
  });
  await expect(page.getByTestId("scalp-trade-dock").getByTestId("scalp-long")).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-long").click();
  await expect(page.getByTestId("scalp-position")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("scalp-arena")).not.toHaveClass(/\bis-busy\b/);
  const held = await measure(page);
  expect(held.stopsAboveDock).toBe(true);
  expect(held.toastOverlapsStops).toBe(false);
  expect(held.buttons.every((item) => item.hit)).toBe(true);
  await page.screenshot({ path: path.join(shots, "pc-position-long.png") });
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-close").click();
  await expect(page.getByTestId("scalp-position")).toHaveCount(0, { timeout: 15_000 });
  await page.evaluate(async () => {
    await fetch("/api/rextora/scalp-arena", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "virtual", action: "fixture", fixture: "short" }),
    });
  });
  await expect(page.getByTestId("scalp-trade-dock").getByTestId("scalp-short")).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-short").click();
  await expect(page.getByTestId("scalp-position")).toContainText("숏", { timeout: 15_000 });
  await page.screenshot({ path: path.join(shots, "pc-position-short.png") });

  for (const size of [
    { width: 390, height: 616, name: "cover-390-position.png" },
    { width: 720, height: 954, name: "open-720-position.png" },
    { width: 1366, height: 768, name: "" },
  ]) {
    await page.setViewportSize(size);
    await ready(page);
    const box = await measure(page);
    expect(box.stopsAboveDock, JSON.stringify(box)).toBe(true);
    expect(box.buttons.every((item) => item.hit), JSON.stringify(box)).toBe(true);
    if (size.name) await page.screenshot({ path: path.join(shots, size.name) });
  }

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.getByTestId("scalp-settings").click();
  await page.screenshot({ path: path.join(shots, "effect-settings.png") });
  await page.getByRole("button", { name: "닫기" }).click();
  await page.getByTestId("scalp-end").click();
  await expect(page.getByTestId("scalp-result")).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: path.join(shots, "session-result.png") });
});
