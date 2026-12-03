import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

const recordings = path.join(process.cwd(), "tmp", "scalp-arena-review", "step8", "recordings");

async function ready(page: Page) {
  await expect(page.getByTestId("scalp-ready")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("scalp-chart")).toHaveAttribute("data-candle-count", /[1-9]/);
}

async function fixture(page: Page, name: string) {
  await page.evaluate(async (fixtureName) => {
    await fetch("/api/rextora/scalp-arena", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "virtual", action: "fixture", fixture: fixtureName }),
    });
  }, name);
}

async function record(browser: Browser, name: string, run: (page: Page) => Promise<void>) {
  fs.mkdirSync(recordings, { recursive: true });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    recordVideo: { dir: recordings, size: { width: 1280, height: 720 } },
  });
  const page = await context.newPage();
  await loginAsE2eCeo(page);
  await page.goto("/scalp-arena");
  await ready(page);
  await page.evaluate(async () => {
    const post = (action: string) => fetch("/api/rextora/scalp-arena", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "virtual", action }),
    });
    await post("close");
    await post("end");
    await post("start");
  });
  await ready(page);
  await page.getByTestId("scalp-settings").click();
  await page.getByLabel("효과 수준").selectOption("rich");
  await page.getByRole("button", { name: "닫기" }).click();
  await run(page);
  await page.waitForTimeout(600);
  const video = page.video();
  await context.close();
  const target = path.join(recordings, `${name}.webm`);
  if (!video) throw new Error("녹화가 시작되지 않았습니다.");
  await video.saveAs(target);
  const duration = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", target], { encoding: "utf8" }).trim());
  expect(duration).toBeGreaterThan(0.4);
  expect(fs.statSync(target).size).toBeGreaterThan(1000);
}

test("long fill effect recording", async ({ browser }) => {
  test.setTimeout(60_000);
  await record(browser, "long-fill", async (page) => {
    await fixture(page, "long");
    await expect(page.getByTestId("scalp-trade-dock").getByTestId("scalp-long")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("scalp-trade-dock").getByTestId("scalp-long").click();
    await expect(page.getByTestId("scalp-effect-cue")).toHaveAttribute("data-cue", "long", { timeout: 15_000 });
    await expect(page.getByTestId("scalp-particles")).toBeVisible();
    await expect(page.getByTestId("scalp-position")).toContainText("롱");
  });
});

test("short fill effect recording", async ({ browser }) => {
  test.setTimeout(60_000);
  await record(browser, "short-fill", async (page) => {
    await fixture(page, "short");
    await expect(page.getByTestId("scalp-trade-dock").getByTestId("scalp-short")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("scalp-trade-dock").getByTestId("scalp-short").click();
    await expect(page.getByTestId("scalp-effect-cue")).toHaveAttribute("data-cue", "short", { timeout: 15_000 });
    await expect(page.getByTestId("scalp-position")).toContainText("숏");
  });
});

test("immediate close effect recording", async ({ browser }) => {
  test.setTimeout(60_000);
  await record(browser, "immediate-close", async (page) => {
    await fixture(page, "long");
    await expect(page.getByTestId("scalp-trade-dock").getByTestId("scalp-long")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("scalp-trade-dock").getByTestId("scalp-long").click();
    await expect(page.getByTestId("scalp-position")).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("scalp-trade-dock").getByTestId("scalp-close").click();
    await expect(page.getByTestId("scalp-effect-cue")).toHaveAttribute("data-cue", "close", { timeout: 15_000 });
    await expect(page.getByTestId("scalp-position")).toHaveCount(0);
  });
});

test("take profit effect recording", async ({ browser }) => {
  test.setTimeout(60_000);
  await record(browser, "take-profit", async (page) => {
    await fixture(page, "long");
    await expect(page.getByTestId("scalp-trade-dock").getByTestId("scalp-long")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("scalp-trade-dock").getByTestId("scalp-long").click();
    await expect(page.getByTestId("scalp-position")).toBeVisible({ timeout: 15_000 });
    await fixture(page, "take_profit");
    await expect(page.getByTestId("scalp-effect-cue")).toHaveAttribute("data-cue", "takeProfit", { timeout: 15_000 });
    await expect(page.getByTestId("scalp-position")).toHaveCount(0);
  });
});

test("stop loss effect recording", async ({ browser }) => {
  test.setTimeout(60_000);
  await record(browser, "stop-loss", async (page) => {
    await fixture(page, "long");
    await expect(page.getByTestId("scalp-trade-dock").getByTestId("scalp-long")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("scalp-trade-dock").getByTestId("scalp-long").click();
    await expect(page.getByTestId("scalp-position")).toBeVisible({ timeout: 15_000 });
    await fixture(page, "stop");
    await expect(page.getByTestId("scalp-effect-cue")).toHaveAttribute("data-cue", "stop", { timeout: 15_000 });
    await expect(page.getByTestId("scalp-position")).toHaveCount(0);
  });
});

test("effect preview recording and disabled effects", async ({ browser, page }) => {
  test.setTimeout(90_000);
  await record(browser, "effect-preview", async (previewPage) => {
    await previewPage.getByTestId("scalp-settings").click();
    await previewPage.getByTestId("scalp-effect-preview").click();
    await previewPage.getByRole("button", { name: "닫기" }).click();
    await expect(previewPage.getByTestId("scalp-effect-cue")).toHaveAttribute("data-cue", "opportunity");
    await expect(previewPage.getByTestId("scalp-position")).toHaveCount(0);
  });

  await page.emulateMedia({ reducedMotion: "reduce" });
  const client = await page.context().newCDPSession(page);
  await client.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await page.addInitScript(() => {
    const vibrations: Array<number | number[]> = [];
    const tones: number[] = [];
    (window as unknown as { __haptics: Array<number | number[]>; __tones: number[] }).__haptics = vibrations;
    (window as unknown as { __tones: number[] }).__tones = tones;
    navigator.vibrate = (pattern: number | number[]) => {
      vibrations.push(pattern);
      return true;
    };
    class FakeOscillator {
      frequency = { value: 0 };
      type = "sine";
      connect() { return this; }
      start() { tones.push(this.frequency.value); }
      stop() {}
    }
    class FakeGain {
      gain = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
      connect() { return this; }
    }
    class FakeAudio {
      currentTime = 0;
      destination = {};
      resume() { return Promise.resolve(); }
      createOscillator() { return new FakeOscillator(); }
      createGain() { return new FakeGain(); }
    }
    window.AudioContext = FakeAudio as unknown as typeof AudioContext;
  });
  await loginAsE2eCeo(page);
  await page.goto("/scalp-arena");
  await ready(page);
  const reduced = await page.evaluate(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  expect(reduced).toBe(true);
  await expect(page.getByTestId("scalp-arena")).not.toHaveClass(/\barena-motion\b/);
  await page.getByTestId("scalp-settings").click();
  await page.getByTestId("scalp-sound-test").click();
  await page.getByTestId("scalp-haptic-test").click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __tones: number[] }).__tones.length)).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __haptics: unknown[] }).__haptics.length)).toBeGreaterThan(0);
  const heard = await page.evaluate(() => (window as unknown as { __tones: number[] }).__tones.length);
  const felt = await page.evaluate(() => (window as unknown as { __haptics: unknown[] }).__haptics.length);
  await page.getByRole("checkbox", { name: "효과음" }).uncheck();
  await page.getByRole("checkbox", { name: "진동" }).uncheck();
  await expect(page.getByTestId("scalp-sound-test")).toBeDisabled();
  await expect(page.getByTestId("scalp-haptic-test")).toBeDisabled();
  await page.getByLabel("효과 수준").selectOption("off");
  await page.getByRole("button", { name: "닫기" }).click();
  await fixture(page, "long");
  await expect(page.getByTestId("scalp-trade-dock").getByTestId("scalp-long")).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-long").click();
  await expect(page.getByTestId("scalp-position")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("scalp-effect-cue")).toHaveCount(0);
  await expect(page.getByTestId("scalp-particles")).toHaveCount(0);
  const after = await page.evaluate(() => ({
    tones: (window as unknown as { __tones: number[] }).__tones.length,
    haptics: (window as unknown as { __haptics: unknown[] }).__haptics.length,
  }));
  expect(after.tones).toBe(heard);
  expect(after.haptics).toBe(felt);
});
