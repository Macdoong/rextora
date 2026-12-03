import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

const shots = path.join(process.cwd(), "tmp", "scalp-arena-review", "step4-fix", "play");
const recordings = path.join(shots, "recordings");

test.use({ video: "on" });

test("scalp arena virtual play and server-side exit", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  fs.mkdirSync(shots, { recursive: true });
  fs.mkdirSync(recordings, { recursive: true });
  await loginAsE2eCeo(page);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/dashboard");
  await expect(page.getByTestId("nav-scalp-arena")).toContainText("스캘핑 아레나");
  await page.getByTestId("nav-scalp-arena").click();
  await page.goto("/scalp-arena?lab=1");
  await expect(page.getByTestId("scalp-arena")).toBeVisible();
  await page.evaluate(async () => {
    await fetch("/api/rextora/scalp-arena", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "virtual", action: "start" }),
    });
  });
  await expect(page.getByTestId("scalp-ready")).toBeVisible({ timeout: 20_000 });
  if (await page.getByTestId("scalp-restart").isVisible().catch(() => false)) {
    const wait = page.waitForResponse((r) => r.url().includes("/api/rextora/scalp-arena") && r.request().method() === "POST");
    await page.getByTestId("scalp-restart").click();
    await wait;
    await expect(page.getByTestId("scalp-game-state")).not.toHaveText("세션 종료", { timeout: 20_000 });
  }
  await expect(page.getByTestId("scalp-game-state")).toContainText(/시장|매매|포지션|주문|감시/);
  await expect(page.getByTestId("scalp-notice")).toContainText(/가상|모의|시험/);
  await expect(page.getByTestId("scalp-symbol-BTCUSDT")).toBeVisible();
  await expect(page.getByTestId("scalp-symbol-XRPUSDT")).toBeVisible();
  await expect(page.getByTestId("scalp-trade-dock").getByTestId("scalp-long")).toBeDisabled();
  await expect(page.getByTestId("scalp-ai-off")).toContainText("유료 호출 0");
  await page.screenshot({ path: path.join(shots, "waiting-1366.png") });

  await page.getByTestId("scalp-fixture-short").click();
  await expect(page.getByTestId("scalp-trade-dock").getByTestId("scalp-short")).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-short").click();
  await expect(page.getByTestId("scalp-position")).toContainText("숏 보유");
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-close").click();
  await expect(page.getByTestId("scalp-position")).toHaveCount(0);

  await page.getByTestId("scalp-fixture-long").click();
  await expect(page.getByTestId("scalp-opportunity")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("scalp-notice")).toContainText("시험용");
  await page.screenshot({ path: path.join(shots, "opportunity-1366.png") });
  await page.getByTestId("scalp-opportunity").click();
  await expect(page.getByTestId("scalp-trade-dock").getByTestId("scalp-long")).toBeEnabled({ timeout: 10_000 });
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-skip").click();
  await expect(page.getByTestId("scalp-opportunity")).toHaveCount(0);

  await page.getByTestId("scalp-fixture-long").click();
  await expect(page.getByTestId("scalp-arena")).not.toHaveClass(/\bis-busy\b/, { timeout: 20_000 });
  await expect(page.getByTestId("scalp-trade-dock").getByTestId("scalp-long")).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-long").click();
  await expect(page.getByTestId("scalp-position")).toBeVisible({ timeout: 10_000 });
  const positionText = await page.getByTestId("scalp-position").innerText();
  await page.screenshot({ path: path.join(shots, "position-1366.png") });

  await page.setViewportSize({ width: 390, height: 616 });
  await expect(page.getByTestId("scalp-position")).toBeVisible();
  await expect(page.getByTestId("scalp-position")).toContainText(positionText.split("\n")[0] ?? "롱");
  const narrowOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  expect(narrowOverflow).toBe(false);
  await page.screenshot({ path: path.join(shots, "position-390.png") });

  await page.setViewportSize({ width: 1366, height: 768 });
  const stopResponse = page.waitForResponse((response) => response.url().includes("/api/rextora/scalp-arena") && response.request().method() === "POST");
  await page.getByTestId("scalp-fixture-stop").click();
  await stopResponse;
  const openBeforeLeave = await page.getByTestId("scalp-position").count();
  console.log(`OPEN_BEFORE_LEAVE ${openBeforeLeave}`);
  await page.goto("/dashboard");
  await page.waitForTimeout(3_000);
  await page.goto("/scalp-arena?lab=1");
  await expect(page.getByTestId("scalp-position")).toHaveCount(0, { timeout: 15_000 });
  await page.screenshot({ path: path.join(shots, "auto-exit-1366.png") });

  await page.getByTestId("scalp-end").click();
  await expect(page.getByTestId("scalp-result")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("scalp-result")).toContainText("등급");
  await expect(page.getByTestId("scalp-result")).toContainText("인증이 아니");
  await expect(page.getByTestId("scalp-result")).toContainText("숏");
  await expect(page.getByTestId("scalp-result")).toContainText("직접 청산");
  await expect(page.getByTestId("scalp-result")).toContainText("손절");
  await expect(page.getByTestId("scalp-result")).not.toContainText("trail");
  await expect(page.getByTestId("scalp-result")).toContainText("순손익");
  await page.getByTestId("scalp-result").scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, "session-1366.png") });
  await page.getByRole("button", { name: "이전 세션" }).click();
  await expect(page.getByTestId("scalp-history")).toBeVisible();

  await page.getByTestId("scalp-settings").click();
  await page.getByRole("checkbox", { name: "효과음" }).uncheck();
  await page.reload();
  await expect(page.getByTestId("scalp-arena")).toBeVisible();
  await page.getByTestId("scalp-settings").click();
  await expect(page.getByRole("checkbox", { name: "효과음" })).not.toBeChecked();
  await page.getByRole("checkbox", { name: "효과음" }).check();
  await page.getByTestId("scalp-effect-preview").click();

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/dashboard");
  await expect(page.getByTestId("lifecycle-dashboard")).toBeVisible({ timeout: 15_000 });
  const video = testInfo.video;
  if (video) {
    const target = path.join(recordings, `${testInfo.project.name}-scalp-arena.webm`);
    await video.saveAs(target);
  }
});
