import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

const shots = path.join(process.cwd(), "tmp", "scalp-arena-review", "step6");
const recordings = path.join(shots, "recordings");

async function ready(page: Page) {
  if (await page.getByTestId("scalp-restart").isVisible().catch(() => false)) {
    const wait = page.waitForResponse((r) => r.url().includes("/api/rextora/scalp-arena") && r.request().method() === "POST");
    await page.getByTestId("scalp-restart").click();
    await wait;
    await expect(page.getByTestId("scalp-game-state")).not.toHaveText("세션 종료", { timeout: 20_000 });
  }
  await expect(page.getByTestId("scalp-ready")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("scalp-equity")).not.toHaveText("—");
  await page.evaluate(() => window.scrollTo(0, 0));
}

async function waitTradeIdle(page: Page) {
  await expect(page.getByTestId("scalp-arena")).not.toHaveClass(/\bis-busy\b/, { timeout: 20_000 });
}

async function assertStopsVisible(page: Page) {
  await expect(page.getByTestId("scalp-tp")).toBeVisible();
  await expect(page.getByTestId("scalp-sl")).toBeVisible();
  const box = await page.evaluate(() => {
    const tp = document.querySelector("[data-testid='scalp-tp']")?.getBoundingClientRect();
    const sl = document.querySelector("[data-testid='scalp-sl']")?.getBoundingClientRect();
    const dock = document.querySelector("[data-testid='scalp-trade-dock']")?.getBoundingClientRect();
    return { tpBottom: tp?.bottom ?? 0, slBottom: sl?.bottom ?? 0, dockTop: dock?.top ?? 9999 };
  });
  expect(box.slBottom).toBeLessThan(box.dockTop);
}

test.use({ video: "on" });

test("step6 arena polish and recordings", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  fs.mkdirSync(shots, { recursive: true });
  fs.mkdirSync(recordings, { recursive: true });
  await loginAsE2eCeo(page);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/scalp-arena?lab=1");
  await ready(page);
  await page.getByTestId("scalp-mode-live").click();
  await expect(page.getByTestId("scalp-connection")).toHaveText("실시간", { timeout: 25_000 });
  await page.screenshot({ path: path.join(shots, "pc-live.png") });
  await page.getByTestId("scalp-mode-virtual").click();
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
  await waitTradeIdle(page);
  await assertStopsVisible(page);
  await page.screenshot({ path: path.join(shots, "pc-position-long.png") });

  await page.getByTestId("scalp-fixture-short").click();
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-close").click();
  await expect(page.getByTestId("scalp-position")).toHaveCount(0, { timeout: 15_000 });
  await waitTradeIdle(page);
  await expect(page.getByTestId("scalp-trade-dock").getByTestId("scalp-short")).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-short").click();
  await expect(page.getByTestId("scalp-position")).toContainText("숏 보유");
  await assertStopsVisible(page);
  await page.screenshot({ path: path.join(shots, "pc-position-short.png") });

  await page.setViewportSize({ width: 390, height: 616 });
  await ready(page);
  await assertStopsVisible(page);
  await page.screenshot({ path: path.join(shots, "cover-390-position.png") });
  await page.screenshot({ path: path.join(shots, "cover-390.png") });

  await page.setViewportSize({ width: 720, height: 954 });
  await ready(page);
  await assertStopsVisible(page);
  await page.screenshot({ path: path.join(shots, "open-720-position.png") });
  await page.screenshot({ path: path.join(shots, "open-720.png") });

  await page.setViewportSize({ width: 1366, height: 768 });
  const stopWait = page.waitForResponse((r) => r.url().includes("/api/rextora/scalp-arena") && r.request().method() === "POST");
  await page.getByTestId("scalp-fixture-stop").click();
  await stopWait;
  await expect(page.getByTestId("scalp-position")).toHaveCount(0, { timeout: 20_000 });
  await page.screenshot({ path: path.join(shots, "stop-loss.png") });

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
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-close").click();
  await expect(page.getByTestId("scalp-position")).toHaveCount(0, { timeout: 15_000 });
  await page.screenshot({ path: path.join(shots, "manual-close.png") });

  await page.getByTestId("scalp-settings").click();
  await page.screenshot({ path: path.join(shots, "effect-settings.png") });
  await page.getByTestId("scalp-effect-preview").click();
  await page.getByRole("button", { name: "닫기" }).click();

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
  await page.evaluate(async () => {
    await fetch("/api/rextora/scalp-arena", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "virtual", action: "fixture", fixture: "take_profit" }),
    });
  });
  await expect(page.getByTestId("scalp-position")).toHaveCount(0, { timeout: 20_000 });
  await page.screenshot({ path: path.join(shots, "take-profit.png") });

  await page.getByTestId("scalp-end").click();
  await expect(page.getByTestId("scalp-result")).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: path.join(shots, "session-result.png") });

  const video = page.video();
  if (video) {
    await video.saveAs(path.join(recordings, "entry.webm"));
    await video.saveAs(path.join(recordings, "manual-close.webm"));
    await video.saveAs(path.join(recordings, "automatic-exit.webm"));
    await video.saveAs(path.join(recordings, "effect-preview.webm"));
  }
  void testInfo;
});