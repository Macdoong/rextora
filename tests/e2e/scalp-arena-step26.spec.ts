import fs from "node:fs";
import path from "node:path";
import { chromium, expect, test, type Page } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";
import { EFFECT_STORAGE_KEY, effectsForLevel, type EffectLevel } from "../../components/rextora/scalpArena/arenaEffects";

const root = process.env.REXTORA_STEP26_EVIDENCE;
const phase = process.env.REXTORA_STEP26_PHASE ?? "after";
const layouts = [[360, 568], [390, 616], [390, 844], [412, 651], [480, 758], [720, 900], [1366, 768], [1920, 1080]];

async function start(page: Page, scenario?: string) {
  await loginAsE2eCeo(page);
  const id = `s26-${Date.now()}`;
  await page.goto(`/scalp-arena?isolation=${id}&lab=1`);
  if (scenario) await page.getByLabel("시장 시나리오", { exact: true }).selectOption(scenario);
  await page.getByRole("button", { name: "가상 세션 시작" }).click();
  await expect(page.locator(".arena-plot canvas").first()).toBeVisible();
  const post = async (data: Record<string, unknown>) => {
    const response = await page.request.post("/api/rextora/scalp-arena", { data: { mode: "virtual", isolation: id, actionId: `s26-${crypto.randomUUID()}`, ...data } });
    expect(response.ok()).toBe(true);
    const result = await response.json();
    expect(result.data?.result?.ok).not.toBe(false);
    return result.data.view;
  };
  return { post, id };
}

test("Arena chart captures comparable rendering timings and all requested dimensions", async ({ page }) => {
  test.setTimeout(90_000);
  test.skip(!root, "Evidence output is intentionally opt-in");
  const dir = path.join(root!, phase);
  fs.mkdirSync(dir, { recursive: true });
  await page.setViewportSize({ width: 1366, height: 768 });
  const { post } = await start(page);
  await post({ action: "fixture", fixture: "long" });
  await expect(page.getByTestId("arena-v2-current-price")).toHaveText("100.0100");
  const plot = page.locator(".arena-plot");
  const chart = page.getByTestId("arena-v2-chart-panel");
  await chart.screenshot({ path: path.join(dir, "chart-desktop.png") });
  const box = (await plot.boundingBox())!;
  const sampling = page.evaluate(() => new Promise<Record<string, unknown>>((resolve) => {
    const longTasks: number[] = [], intervals: number[] = [];
    const observer = new PerformanceObserver((list) => { for (const value of list.getEntries()) longTasks.push(value.duration); });
    observer.observe({ entryTypes: ["longtask"] });
    let first = 0, previous = 0;
    const frame = (t: number) => {
      if (!first) first = t;
      if (previous) intervals.push(t - previous);
      previous = t;
      if (t - first < 6000) { requestAnimationFrame(frame); return; }
      observer.disconnect();
      const sorted = [...intervals].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)]!;
      resolve({ intervalCount: intervals.length, medianMs: median, p95Ms: sorted[Math.floor(sorted.length * .95)], maxMs: sorted.at(-1), droppedFrameEstimate: intervals.reduce((sum, n) => sum + Math.max(0, Math.round(n / median) - 1), 0), longTasks, durationMs: t - first, dpr: devicePixelRatio });
    };
    requestAnimationFrame(frame);
  }));
  await page.mouse.move(box.x + box.width * .55, box.y + 160);
  for (let i = 0; i < 10; i++) {
    await page.mouse.move(box.x + box.width * (.42 + i * .025), box.y + 155 + i * 4, { steps: 6 });
    if (i === 2 || i === 6) await page.mouse.wheel(0, i === 2 ? -220 : 220);
    if (i === 4) { await page.mouse.down(); await page.mouse.move(box.x + box.width * .35, box.y + 170, { steps: 12 }); await page.mouse.up(); }
  }
  const frames = await sampling;
  const measurement = [];
  for (const [width, height] of layouts) {
    await page.setViewportSize({ width: width!, height: height! });
    await page.evaluate(async () => {
      for (const node of [...document.querySelectorAll<HTMLElement>("main, .arena-v2-root"), document.scrollingElement]) if (node) node.scrollTop = 0;
      window.scrollTo({ top: 0, behavior: "instant" });
      await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    });
    const layout = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, documentWidth: document.documentElement.scrollWidth,
      plot: Math.round(document.querySelector(".arena-plot")!.getBoundingClientRect().height),
      buttons: [...document.querySelectorAll(".arena-v2-mobile-actionbar button")].map((n) => Math.round(n.getBoundingClientRect().height)).filter(Boolean) }));
    expect(layout.documentWidth).toBe(width);
    if (width! <= 480) { expect(layout.plot).toBeGreaterThanOrEqual(240); for (const h of layout.buttons) expect(h).toBeGreaterThanOrEqual(48); }
    measurement.push(layout);
    await page.screenshot({ path: path.join(dir, `layout-${width}x${height}.png`) });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await plot.screenshot({ path: path.join(dir, "chart-folded.png") });
  await page.setViewportSize({ width: 1366, height: 768 });
  await post({ action: "fixture", fixture: "short" });
  await page.waitForResponse((response) => response.request().method() === "GET" && new URL(response.url()).pathname === "/api/rextora/scalp-arena");
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await chart.screenshot({ path: path.join(dir, "chart-bearish.png") });
  fs.writeFileSync(path.join(dir, "measurement.json"), JSON.stringify({ frames, layout: measurement }, null, 2) + "\n");
});

test("DPR 2 folded canvas and touch entry survive unfolding", async ({ baseURL }) => {
  test.skip(phase === "before", "New touch acceptance only");
  // Headless Chromium's device-pixel ResizeObserver otherwise reports the host bitmap scale,
  // even when viewport emulation alone makes window.devicePixelRatio report 2.
  const browser = await chromium.launch({ args: ["--force-device-scale-factor=2"] });
  try {
    const page = await browser.newPage({ baseURL, deviceScaleFactor: 2, hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
    const { post, id } = await start(page, "range");
    await post({ action: "fixture", fixture: "long" });
    await expect(page.getByTestId("arena-v2-current-price")).toHaveText("100.0100");
    const mobile = page.getByTestId("arena-v2-mobile-actionbar");
    await mobile.getByRole("button", { name: /롱/ }).tap();
    await expect(mobile.getByRole("button", { name: "즉시 청산" })).toBeEnabled();
    const canvas = page.locator(".arena-plot canvas").first();
    const node = await canvas.elementHandle();
    console.log("STEP26_DPR " + JSON.stringify(await page.locator(".arena-plot canvas").evaluateAll((canvases) => ({
      dpr: window.devicePixelRatio,
      canvases: canvases.map((item) => ({ bitmap: [(item as HTMLCanvasElement).width, (item as HTMLCanvasElement).height], css: [item.getBoundingClientRect().width, item.getBoundingClientRect().height] })),
    }))));
    await expect.poll(() => canvas.evaluate((item) => (item as HTMLCanvasElement).width / item.getBoundingClientRect().width)).toBeCloseTo(2, 1);
    await page.locator(".arena-plot").scrollIntoViewIfNeeded();
    const box = (await canvas.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const a = { x: box.x + 70, y: Math.max(65, box.y + 62) }, b = { x: box.x + 140, y: a.y };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [a, b] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ ...a, x: a.x - 20 }, { ...b, x: b.x + 20 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.setViewportSize({ width: 720, height: 900 });
    expect(await node!.evaluate((element) => element.isConnected)).toBe(true);
    const response = await page.request.get(`/api/rextora/scalp-arena?mode=virtual&isolation=${id}`);
    expect((await response.json()).data.view.session.positions).toHaveLength(1);
    if (root) await page.getByTestId("arena-v2-chart").screenshot({ path: path.join(root, phase, "unfolded-dpr2-position.png") });
    await page.getByTestId("arena-v2-actions").locator('[data-action="close"]').tap();
    await expect(page.getByTestId("arena-v2-actions").locator('[data-action="close"]')).toBeDisabled();
  } finally {
    await browser.close();
  }
});

test("confirmed chart effects use exact coordinates, respect preferences and never replay on reload or resize", async ({ page }) => {
  test.skip(phase === "before", "New chart effect acceptance only");
  test.setTimeout(90_000);
  const errors: string[] = [];
  const routedOrders: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => { if (request.method() === "POST" && /\/(?:orders|bot|live)(?:\/|$)/.test(new URL(request.url()).pathname)) routedOrders.push(new URL(request.url()).pathname); });
  await page.setViewportSize({ width: 1366, height: 768 });
  const { post, id } = await start(page, "range");
  await post({ action: "fixture", fixture: "long" });
  await expect(page.getByTestId("arena-v2-current-price")).toHaveText("100.0100");
  const pin = page.locator(".arena-chart-confirmed");
  const actions = page.getByTestId("arena-v2-actions");
  const long = actions.locator('[data-action="long"]');
  const close = actions.locator('[data-action="close"]');
  const frame = async (kind: string, expectedPrice?: number) => {
    await expect(pin).toHaveAttribute("data-event", kind, { timeout: 2500 });
    if (expectedPrice != null) await expect(pin).toHaveAttribute("data-price", String(expectedPrice));
    await expect(pin).toBeVisible();
    if (root) {
      await pin.evaluate((n) => { for (const a of n.getAnimations({ subtree: true })) { a.pause(); a.currentTime = 105; } });
      await page.getByTestId("arena-v2-chart").screenshot({ path: path.join(root, phase, `${kind}-105ms.png`) });
    }
  };
  const setting = async (level: EffectLevel) => page.evaluate(({ key, value }) => {
    localStorage.setItem(key, JSON.stringify({ ...value, sound: false, haptic: false }));
    window.dispatchEvent(new Event("rextora-scalp-effects"));
  }, { key: EFFECT_STORAGE_KEY, value: effectsForLevel(level) });
  await setting("normal");
  await long.click();
  await frame("long", 100.02);
  await expect(pin.locator("b")).toHaveCount(0);
  await expect(page.locator(".arena-chart-pnl")).toHaveCount(0);
  await expect(page.getByTestId("arena-v2-unrealized")).toBeVisible();
  await close.click();
  await frame("close", 100);
  await setting("rich");
  await long.click();
  await frame("long", 100.02);
  await post({ action: "fixture", fixture: "take_profit" });
  await frame("takeProfit", 110);
  await expect(pin.locator("b")).toHaveCount(1);
  await expect(page.locator(".arena-chart-pnl")).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".arena-plot canvas").first()).toBeVisible();
  await expect(pin).not.toHaveAttribute("data-event", /./);

  const chartCanvas = await page.locator(".arena-plot canvas").first().elementHandle();
  const before = (await (await page.request.get(`/api/rextora/scalp-arena?mode=virtual&isolation=${id}`)).json()).data.view.session;
  for (const size of [{ width: 390, height: 616 }, { width: 720, height: 900 }, { width: 1366, height: 768 }]) await page.setViewportSize(size);
  expect(await chartCanvas!.evaluate((node) => node.isConnected)).toBe(true);
  const after = (await (await page.request.get(`/api/rextora/scalp-arena?mode=virtual&isolation=${id}`)).json()).data.view.session;
  expect([after.id, after.closed.length]).toEqual([before.id, before.closed.length]);
  await expect(pin).not.toHaveAttribute("data-event", /./);

  for (const level of ["off", "minimal", "normal"] as const) {
    await setting(level);
    await page.emulateMedia({ reducedMotion: level === "normal" ? "reduce" : "no-preference" });
    await post({ action: "fixture", fixture: "long" });
    await expect(page.getByTestId("arena-v2-current-price")).toHaveText("100.0100");
    await long.click();
    await expect(close).toBeEnabled();
    await expect(page.locator(".arena-chart-pnl")).toHaveCount(0);
    await expect(page.getByTestId("arena-v2-unrealized")).toBeVisible();
    await expect(pin).not.toHaveAttribute("data-event", /./);
    await close.click();
    await expect(close).toBeDisabled();
  }
  await setting("off");
  await post({ action: "fixture", fixture: null });
  await expect(page.getByTestId("arena-v2-current-price")).not.toHaveText("100.0100");
  await long.click();
  await expect(close).toBeEnabled();
  await expect(page.locator(".arena-chart-offscreen.is-top")).toContainText("차트 범위 밖 · 익절");
  await expect(page.locator(".arena-chart-offscreen.is-bottom")).toContainText("차트 범위 밖 · 손절");
  if (root) await page.getByTestId("arena-v2-chart").screenshot({ path: path.join(root, phase, "position-exact-levels.png") });
  await close.click();
  await expect(close).toBeDisabled();
  expect(errors).toEqual([]);
  expect(routedOrders).toEqual([]);
});
