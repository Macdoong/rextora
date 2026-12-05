import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";
import type { ArenaSession } from "../../src/lib/rextora/scalpArena/types";

test("STEP 27-A: actual synthetic trades preserve candle material and reconcile the persisted lifecycle", async ({ browser, baseURL }, info) => {
  test.setTimeout(175_000);
  const root = process.env.REXTORA_STEP27A_EVIDENCE;
  const shots = root && path.join(root, "step27a-screenshots");
  const recordings = root && path.join(root, "step27a-recordings");
  if (shots && recordings) {
    fs.mkdirSync(shots, { recursive: true });
    fs.mkdirSync(recordings, { recursive: true });
  }
  const context = await browser.newContext({ baseURL, viewport: { width: 1366, height: 768 }, recordVideo: root ? { dir: info.outputPath("capture"), size: { width: 1366, height: 768 } } : undefined });
  const page = await context.newPage();
  const errors: string[] = [], orderRequests: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    const endpoint = new URL(request.url()).pathname;
    if (request.method() === "POST" && /\/orders?(?:\/|$)|\/bot\/(?:start|restart)|\/live-trading\/activate/i.test(endpoint)) orderRequests.push(endpoint);
  });
  const isolation = `s27a-${crypto.randomUUID().slice(0, 12)}`;
  const read = async () => (await (await page.request.get(`/api/rextora/scalp-arena?mode=virtual&isolation=${isolation}`)).json()).data.view.session as ArenaSession;
  const fixture = async (fixtureName: string) => {
    const response = await page.request.post("/api/rextora/scalp-arena", { data: { mode: "virtual", isolation, actionId: `qa-${crypto.randomUUID()}`, action: "fixture", fixture: fixtureName } });
    expect(response.ok()).toBe(true);
  };
  const chart = page.locator('[data-candle-renderer="arena-custom-material"]');
  const canvas = page.locator(".arena-plot canvas").first();
  const rows: Record<string, unknown>[] = [];
  const pixels = () => canvas.evaluate((node) => {
    const c = node as HTMLCanvasElement;
    const rgba = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    let up = 0, down = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i] === 73 && rgba[i + 1] === 200 && rgba[i + 2] === 167) up++;
      if (rgba[i] === 236 && rgba[i + 1] === 130 && rgba[i + 2] === 152) down++;
    }
    return { up, down, width: c.width, height: c.height, documentOverflow: document.documentElement.scrollWidth > innerWidth };
  });
  async function capture(label: string, colors: "both" | "down" = "both") {
    await expect(chart).toBeVisible();
    if (colors === "both") await expect.poll(async () => (await pixels()).up).toBeGreaterThan(0);
    await expect.poll(async () => (await pixels()).down).toBeGreaterThan(0);
    const sample = await pixels();
    expect(sample.documentOverflow).toBe(false);
    rows.push({ label, at: new Date().toISOString(), minuteMs: await page.getByTestId("scalp-chart-time").getAttribute("data-time-ms"), ...sample });
    if (shots) await page.screenshot({ path: path.join(shots, `${label}.png`) });
  }
  const long = page.locator('[data-action="long"]:visible');
  const short = page.locator('[data-action="short"]:visible');
  const close = page.locator('[data-action="close"]:visible');
  const receipt = page.locator(".v2-action-message");
  try {
    await loginAsE2eCeo(page);
    await page.goto(`/scalp-arena?isolation=${isolation}&lab=1`);
    await page.getByRole("button", { name: "가상 세션 시작" }).click();
    await capture("01-before-entry");
    const originalCanvas = await canvas.elementHandle();
    const before = await read();
    expect(before.fixture).toBeFalsy();
    const minute = Number(await page.getByTestId("scalp-chart-time").getAttribute("data-time-ms"));
    expect(minute).toBeGreaterThan(0);
    await long.click();
    await expect(close).toBeEnabled();
    await expect(receipt).toContainText(/최근 체결.*롱 진입/);
    await capture("02-long-open");
    const longPosition = (await read()).positions[0]!;
    await close.click();
    await expect(close).toBeDisabled();
    await expect(receipt).not.toContainText("롱 진입");
    const latest = Date.now();
    await capture("03-long-closed");
    for (const seconds of [5, 15, 30]) {
      await page.waitForTimeout(Math.max(0, latest + seconds * 1000 - Date.now()));
      await capture(`04-post-close-${seconds}s`);
    }
    await expect.poll(async () => Number(await page.getByTestId("scalp-chart-time").getAttribute("data-time-ms")), { timeout: 65_000 }).toBeGreaterThan(minute);
    await capture("05-new-minute");
    await short.click();
    await expect(close).toBeEnabled();
    await capture("06-short-open");
    const shortPosition = (await read()).positions[0]!;
    await page.waitForTimeout(5_000);
    expect((await read()).positions[0]?.id).toBe(shortPosition.id);
    await close.click();
    await expect(close).toBeDisabled();
    await capture("07-short-closed");
    const after = await read();
    expect(after.fixture).toBeFalsy();
    expect(after.id).toBe(before.id);
    expect(after.closed.map((trade) => [trade.id, trade.reason])).toEqual([[longPosition.id, "manual"], [shortPosition.id, "manual"]]);
    expect(after.closed.every((trade) => Math.abs(trade.entryFee + trade.exitFee - 0.16) < 1e-8)).toBe(true);
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + 220, box.y + 90);
    await page.mouse.wheel(0, 480);
    await page.mouse.down();
    await page.mouse.move(box.x + 280, box.y + 90, { steps: 8 });
    await page.mouse.up();
    await capture("08-zoom-pan");
    await page.getByRole("button", { name: /ETH/ }).first().click();
    await expect(page.locator(".v2-market-heading h1")).toHaveText("ETHUSDT");
    await page.setViewportSize({ width: 390, height: 616 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await capture("09-folded-ETH");
    await page.setViewportSize({ width: 720, height: 900 });
    await capture("10-unfolded-ETH");
    expect(await originalCanvas!.evaluate((node) => node.isConnected)).toBe(true);
    await page.reload();
    await capture("11-reload-ETH");
    expect((await read()).closed).toHaveLength(2);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.getByRole("button", { name: /BTC/ }).first().click();
    await fixture("long");
    await expect(page.getByTestId("arena-v2-current-price")).toHaveText("100.0100");
    await long.click();
    await expect(receipt).toContainText(/최근 체결.*롱 진입/);
    await fixture("stop");
    await expect(close).toBeDisabled();
    await expect(receipt).toContainText(/최근 체결.*손절.*청산/);
    // The stop fixture contains only falling/flat candles, so only its down palette is expected.
    await capture("12-stop-loss-receipt", "down");
    const verified = await read();
    expect(verified.closed.map((trade) => trade.reason)).toEqual(["manual", "manual", "stop_loss"]);
    expect(new Set(verified.closed.map((trade) => trade.id)).size).toBe(3);
    expect(errors).toEqual([]);
    expect(orderRequests).toEqual([]);
    if (root) fs.writeFileSync(path.join(root, "step27a-chart-persistence.json"), JSON.stringify({ runtime: baseURL, isolated: true, rows, closed: verified.closed, errors, orderRequests }, null, 2) + "\n");
  } finally {
    const video = page.video();
    await context.close();
    if (recordings && video) await video.saveAs(path.join(recordings, "continuous-virtual-trades-chart.webm"));
  }
});
