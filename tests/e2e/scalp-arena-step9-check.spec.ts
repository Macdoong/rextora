import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { WatchQuote } from "@/src/lib/rextora/scalpArena/types";
import { directionalConflict } from "../../components/rextora/scalpArena/arenaPresentation";
import { loginAsE2eCeo } from "./e2eAuth";

const shots = path.join(process.cwd(), "tmp", "scalp-arena-review", "step9");

async function ready(page: Page) {
  await expect(page.getByTestId("scalp-ready")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("scalp-equity")).not.toHaveText("—");
  await expect.poll(async () => Number(await page.getByTestId("scalp-chart").getAttribute("data-candle-count"))).toBeGreaterThan(0);
}

test("step9 directional labels and remaining layout", async ({ page }) => {
  test.setTimeout(90_000);
  fs.mkdirSync(shots, { recursive: true });
  expect(directionalConflict({ changePct: 3.32, pressure: -0.76, direction: "short" } as WatchQuote)).toBe("가격 변화 +3.32%, 호가 압력 -0.76.");
  expect(directionalConflict({ changePct: 1, pressure: 0.2, direction: "long" } as WatchQuote)).toBeNull();

  await loginAsE2eCeo(page);
  await page.setViewportSize({ width: 390, height: 616 });
  await page.goto("/scalp-arena");
  await ready(page);
  await page.evaluate(async () => {
    await fetch("/api/rextora/scalp-arena", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "virtual", action: "fixture", fixture: "long" }),
    });
  });
  await expect(page.getByTestId("scalp-status").locator("h2")).toHaveText("롱 조건 충족", { timeout: 15_000 });
  const cover = await page.evaluate(() => {
    const chart = document.querySelector("[data-testid='scalp-chart']")?.getBoundingClientRect();
    const canvas = document.querySelector(".arena-plot canvas") as HTMLCanvasElement | null;
    const context = canvas?.getContext("2d");
    let lastInk = 0;
    if (canvas && context) {
      const scale = Math.min(80, Math.floor(canvas.width * 0.18));
      for (let x = 0; x < canvas.width - scale; x += 4) {
        for (const ratio of [0.2, 0.4, 0.55, 0.7]) {
          const pixel = context.getImageData(x, Math.floor(canvas.height * ratio), 1, 1).data;
          if ((pixel[0] ?? 0) + (pixel[1] ?? 0) + (pixel[2] ?? 0) > 90) lastInk = Math.max(lastInk, x);
        }
      }
    }
    const rectOf = (selector: string) => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const rect = node.getBoundingClientRect();
      return { left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width) };
    };
    const buttons = ["scalp-long", "scalp-short", "scalp-skip", "scalp-close"].map((id) => {
      const element = document.querySelector(`[data-testid='${id}']`);
      const rect = element?.getBoundingClientRect();
      return Boolean(rect && rect.left >= -1 && rect.right <= window.innerWidth + 1 && rect.bottom <= window.innerHeight + 1);
    });
    return {
      chartHeight: chart?.height ?? 0,
      chartRight: chart?.right ?? 0,
      viewport: window.innerWidth,
      layout: document.querySelector(".arena-shell")?.className ?? "",
      shell: rectOf(".arena-shell"),
      stage: rectOf(".arena-stage"),
      center: rectOf(".arena-center"),
      plot: rectOf(".arena-plot"),
      lastInk,
      canvasWidth: canvas?.width ?? 0,
      buttons,
      decision: document.querySelector("[data-testid='scalp-status'] h2")?.textContent ?? "",
    };
  });
  console.log(`STEP9_390 ${JSON.stringify(cover)}`);
  await page.screenshot({ path: path.join(shots, "cover-390.png") });
  expect(cover.decision).toBe("롱 조건 충족");
  expect(cover.chartHeight).toBeGreaterThanOrEqual(180);
  expect(cover.shell?.right ?? 0).toBeGreaterThanOrEqual(cover.viewport - 2);
  expect(cover.chartRight).toBeGreaterThanOrEqual(cover.viewport - 20);
  expect(cover.buttons.every(Boolean)).toBe(true);
  await page.screenshot({ path: path.join(shots, "cover-390.png") });

  await page.setViewportSize({ width: 720, height: 954 });
  await ready(page);
  const prices = await page.evaluate(() => {
    return [...document.querySelectorAll(".arena-watch-row")].map((node) => {
      const row = node.getBoundingClientRect();
      const price = node.querySelector(".arena-watch-price") as HTMLElement | null;
      const priceBox = price?.getBoundingClientRect();
      return {
        label: node.getAttribute("aria-label"),
        rowRight: row.right,
        priceRight: priceBox?.right ?? 0,
        clipped: Boolean(price && price.scrollWidth > price.clientWidth + 2),
        inside: Boolean(priceBox && priceBox.left >= -1 && priceBox.right <= window.innerWidth + 1 && priceBox.width > 8),
      };
    });
  });
  console.log(`STEP9_720 ${JSON.stringify(prices)}`);
  expect(prices.find((item) => item.label === "XRPUSDT")?.inside).toBe(true);
  expect(prices.find((item) => item.label === "XRPUSDT")?.clipped).toBe(false);
  expect(prices.every((item) => item.inside && !item.clipped)).toBe(true);
  await page.screenshot({ path: path.join(shots, "open-720.png") });

  await page.evaluate(async () => {
    await fetch("/api/rextora/scalp-arena", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "virtual", action: "fixture", fixture: "short" }),
    });
  });
  await expect(page.getByTestId("scalp-status").locator("h2")).toHaveText("숏 조건 충족", { timeout: 15_000 });
  await page.screenshot({ path: path.join(shots, "open-720-short.png") });
});
