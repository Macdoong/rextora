import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

const shots = path.join(process.cwd(), "tmp", "scalp-arena-review", "step8");

async function ready(page: Page) {
  await expect(page.getByTestId("scalp-ready")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("scalp-equity")).not.toHaveText("—");
  await expect.poll(async () => Number(await page.getByTestId("scalp-chart").getAttribute("data-candle-count"))).toBeGreaterThan(0);
  await page.evaluate(() => window.scrollTo(0, 0));
}

async function measure(page: Page) {
  return page.evaluate(() => {
    const box = (selector: string) => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const rect = node.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width, height: rect.height };
    };
    const fullyInside = (rect: { top: number; bottom: number; left: number; right: number; height: number } | null) =>
      Boolean(rect && rect.height > 8 && rect.top >= -1 && rect.left >= -1 && rect.bottom <= window.innerHeight + 1 && rect.right <= window.innerWidth + 1);
    const clippedText = (selector: string) => [...document.querySelectorAll(selector)].some((node) => {
      const element = node as HTMLElement;
      const rect = element.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight) return false;
      return element.scrollWidth > element.clientWidth + 2 || element.scrollHeight > element.clientHeight + 2;
    });
    const buttons = ["scalp-long", "scalp-short", "scalp-skip", "scalp-close"].map((id) => {
      const element = document.querySelector(`[data-testid='${id}']`) as HTMLElement | null;
      const rect = element?.getBoundingClientRect();
      const point = rect ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + Math.min(rect.height / 2, rect.height - 2)) : null;
      return {
        id,
        box: rect ? { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, height: rect.height } : null,
        inside: fullyInside(rect ? { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, height: rect.height } : null),
        hit: Boolean(element && point && (point === element || element.contains(point))),
        wrapped: element ? element.scrollHeight > element.clientHeight + 2 : true,
      };
    });
    const signal = document.querySelector("[data-testid='scalp-status']") as HTMLElement | null;
    return {
      chart: box("[data-testid='scalp-chart']"),
      header: box(".arena-head"),
      symbol: box(".arena-watch-cover, .arena-price-head"),
      judgment: box("[data-testid='scalp-status']"),
      position: box("[data-testid='scalp-position']"),
      status: box("[data-testid='scalp-status-slot']"),
      buttons,
      positionInside: fullyInside(box("[data-testid='scalp-position']")),
      judgmentClipped: Boolean(signal && signal.scrollHeight > signal.clientHeight + 4),
      priceClipped: clippedText(".arena-watch-price"),
      rowHeights: [...document.querySelectorAll(".arena-watch-row")].map((node) => Math.round(node.getBoundingClientRect().height)),
      symbolCount: document.querySelectorAll(".arena-watch-row, .arena-watch-cover select").length,
    };
  });
}

test("step8 layout measurements", async ({ page }) => {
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
  await expect(page.getByTestId("scalp-connection")).toHaveText("가상", { timeout: 15_000 });
  await ready(page);

  await page.setViewportSize({ width: 390, height: 616 });
  await ready(page);
  const monitor = await measure(page);
  console.log(`COVER_390_CHART ${monitor.chart?.height ?? 0}`);
  expect(monitor.chart?.height ?? 0).toBeGreaterThanOrEqual(180);
  expect(monitor.buttons.every((item) => item.inside && item.hit && !item.wrapped)).toBe(true);
  await page.screenshot({ path: path.join(shots, "cover-390-monitoring.png") });

  await page.setViewportSize({ width: 720, height: 954 });
  await ready(page);
  const openMonitor = await measure(page);
  expect(openMonitor.priceClipped).toBe(false);
  await page.screenshot({ path: path.join(shots, "open-720-monitoring.png") });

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
  await expect(page.getByTestId("scalp-tp")).toBeVisible();
  await expect(page.getByTestId("scalp-sl")).toBeVisible();
  const desktop = await measure(page);
  expect(desktop.rowHeights.every((height) => height >= 48 && height <= 58)).toBe(true);
  expect(desktop.judgmentClipped).toBe(false);
  expect(desktop.priceClipped).toBe(false);
  expect(desktop.buttons.every((item) => item.inside && item.hit)).toBe(true);
  await page.screenshot({ path: path.join(shots, "pc-position-long.png") });

  const folded = [
    { width: 360, height: 568, shot: "cover-360-position.png" },
    { width: 390, height: 616, shot: "cover-390-position.png" },
    { width: 412, height: 651, shot: "" },
    { width: 480, height: 758, shot: "" },
  ];
  for (const size of folded) {
    await page.setViewportSize(size);
    await ready(page);
    await expect(page.getByTestId("scalp-position")).toBeVisible();
    const box = await measure(page);
    console.log(`COVER_${size.width}_CHART ${box.chart?.height ?? 0} JUDGMENT ${box.judgment?.height ?? 0} POSITION ${box.position?.height ?? 0}`);
    expect(box.chart?.height ?? 0, `${size.width} chart`).toBeGreaterThanOrEqual(180);
    expect(box.buttons.every((item) => item.inside && item.hit && !item.wrapped), `${size.width} buttons`).toBe(true);
    expect(box.positionInside, `${size.width} position`).toBe(true);
    if (size.shot) await page.screenshot({ path: path.join(shots, size.shot) });
  }

  const expanded = [
    { width: 600, height: 795 },
    { width: 720, height: 954, shot: "open-720-position.png" },
    { width: 840, height: 1113 },
  ];
  for (const size of expanded) {
    await page.setViewportSize(size);
    await ready(page);
    const box = await measure(page);
    expect(box.priceClipped, `${size.width} price`).toBe(false);
    expect(box.buttons.every((item) => item.inside && item.hit), `${size.width} buttons`).toBe(true);
    expect(box.positionInside, `${size.width} position`).toBe(true);
    if ("shot" in size && size.shot) await page.screenshot({ path: path.join(shots, size.shot) });
  }

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.evaluate(async () => {
    await fetch("/api/rextora/scalp-arena", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        mode: "virtual",
        action: "configure",
        symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "ADAUSDT", "DOGEUSDT", "LINKUSDT"],
      }),
    });
  });
  await expect(page.getByTestId("scalp-symbol-LINKUSDT")).toBeAttached({ timeout: 15_000 });
  for (const size of [{ width: 1366, height: 768 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(size);
    await ready(page);
    const rows = await page.locator(".arena-watch-row").count();
    expect(rows).toBe(8);
    const reachable = await page.evaluate(() => {
      const list = document.querySelector(".arena-watch-list");
      const last = document.querySelector("[data-testid='scalp-symbol-LINKUSDT']");
      if (!list || !last) return false;
      last.scrollIntoView({ block: "nearest" });
      const row = last.getBoundingClientRect();
      const host = list.getBoundingClientRect();
      const price = last.querySelector(".arena-watch-price") as HTMLElement | null;
      return row.height >= 48 && row.height <= 58 && row.top >= host.top - 1 && row.bottom <= host.bottom + 1
        && Boolean(price && price.scrollWidth <= price.clientWidth + 2);
    });
    expect(reachable, `${size.width} eight symbols`).toBe(true);
  }

  await page.getByTestId("scalp-settings").click();
  await page.getByTestId("scalp-effect-preview").scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, "effect-settings.png") });
  await page.getByTestId("scalp-effect-preview").click();
  await page.getByRole("button", { name: "닫기" }).click();
  await expect(page.getByTestId("scalp-effect-cue")).toHaveAttribute("data-cue", "opportunity");
  await expect(page.getByTestId("scalp-position")).toBeVisible();
  await page.screenshot({ path: path.join(shots, "effect-preview.png") });
  await page.getByTestId("scalp-settings").click();
  await page.getByLabel("효과 수준").selectOption("rich");
  await page.reload();
  await ready(page);
  await expect(page.getByTestId("scalp-arena")).toHaveAttribute("data-effect-level", "rich");
  await page.getByTestId("scalp-end").click();
  await expect(page.getByTestId("scalp-result")).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: path.join(shots, "session-result.png") });
});
