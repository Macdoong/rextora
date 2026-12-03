import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

const phase = process.env.REXTORA_STEP21E_CAPTURE === "before" ? "before" : "after";
const evidenceRoot = path.join(process.cwd(), "data/rextora/scalp-arena-research/reports/step21e-screenshots", phase);
const motionRoot = path.join(process.cwd(), "data/rextora/scalp-arena-research/reports/step21e-motion");

test.use({ video: "on" });

async function ready(page: Page) {
  await expect(page.getByTestId("scalp-ready")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("scalp-equity")).not.toHaveText("—");
  await expect.poll(async () => Number(await page.getByTestId("scalp-chart").getAttribute("data-candle-count"))).toBeGreaterThan(0);
}

async function capture(page: Page, name: string, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await ready(page);
  await page.waitForTimeout(180);
  const measurements = await page.evaluate(() => {
    const rect = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height), bottom: Math.round(box.bottom) };
    };
    const chart = rect("[data-testid='scalp-chart']");
    const root = document.querySelector(".arena-root");
    return {
      viewport: { width: innerWidth, height: innerHeight },
      document: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
      chart,
      hud: rect("[data-testid='scalp-status']"),
      font: getComputedStyle(root ?? document.body).fontFamily,
      bottomNav: (() => { const node = document.querySelector("[data-testid='scalp-bottom-nav']"); return Boolean(node && getComputedStyle(node).display !== "none"); })(),
      actionHeights: [...document.querySelectorAll(".arena-actions button")].map((node) => Math.round(node.getBoundingClientRect().height)),
      artwork: [...document.querySelectorAll("[data-arena-art] img")].map((image) => ({
        source: (image as HTMLImageElement).getAttribute("src"),
        loaded: (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth === 512,
      })),
    };
  });
  expect(measurements.document.width).toBeLessThanOrEqual(width + 1);
  if (phase === "after") {
    expect(measurements.chart?.height ?? 0, `${width}x${height} chart`).toBeGreaterThanOrEqual(width <= 390 ? 240 : width === 720 ? 280 : 240);
    expect(measurements.artwork.every((item) => item.loaded), JSON.stringify(measurements.artwork)).toBe(true);
    if (width <= 390) {
      expect(measurements.bottomNav).toBe(true);
      expect(measurements.actionHeights.every((height) => height >= 44)).toBe(true);
    }
  }
  fs.mkdirSync(evidenceRoot, { recursive: true });
  await page.screenshot({ path: path.join(evidenceRoot, `${name}-${width}x${height}.png`) });
  console.log(`STEP21E_LAYOUT ${phase} ${name} ${JSON.stringify(measurements)}`);
}

test("STEP 21-E actual artwork, responsive Arena, isolated virtual flow and motion", async ({ page }) => {
  test.setTimeout(180_000);
  fs.mkdirSync(evidenceRoot, { recursive: true });
  fs.mkdirSync(motionRoot, { recursive: true });
  await loginAsE2eCeo(page);
  await page.setViewportSize({ width: 1536, height: 864 });
  const externalRequests: string[] = [];
  const orderRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (!new Set(["127.0.0.1:3100", "localhost:3100"]).has(url.host) && !["data:", "blob:"].includes(url.protocol)) externalRequests.push(request.url());
    if (/\/api\/(orders|binance|bot\/|rextora\/trading\/)/.test(url.pathname)) orderRequests.push(`${request.method()} ${url.pathname}`);
  });
  const startedAt = Date.now();
  await page.goto("/scalp-arena?lab=1");
  await ready(page);
  console.log(`STEP21E_READY_MS ${phase} ${Date.now() - startedAt}`);
  await expect(page.getByTestId("scalp-market-mode")).toHaveText("가상 연습");
  await expect(page.getByTestId("scalp-price-source")).toContainText("호가 중앙값");
  await expect(page.getByTestId("scalp-chart-time")).toContainText("봉 시작");
  await expect(page.getByTestId("scalp-exit")).toHaveAttribute("href", "/dashboard");
  const provenance = await page.evaluate(() => ({
    quote: Number(document.querySelector("[data-testid='scalp-quote-time']")?.getAttribute("data-time-ms")),
    candle: Number(document.querySelector("[data-testid='scalp-chart-time']")?.getAttribute("data-time-ms")),
  }));
  expect(provenance.quote).toBeGreaterThanOrEqual(provenance.candle);
  expect(provenance.quote - provenance.candle).toBeLessThan(60_000);
  console.log(`STEP21E_PRICE_PROVENANCE ${JSON.stringify(provenance)}`);
  if (phase === "after") {
    await expect(page.getByTestId("scalp-long")).toBeDisabled();
    await expect(page.getByTestId("scalp-long-reason")).not.toBeEmpty();
    const disabledTextColor = await page.getByTestId("scalp-long").evaluate((button) => getComputedStyle(button).color);
    expect(disabledTextColor).toBe("rgb(237, 240, 248)");
  }
  const loadedArtwork = new Map<string, { width: number; height: number; cornerAlpha: number }>();
  const auditVisibleArtwork = async () => {
    const items = await page.locator("[data-arena-art] img").evaluateAll(async (nodes) => Promise.all(nodes.map(async (node) => {
      const image = node as HTMLImageElement;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = 512;
      canvas.height = 512;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      return {
        name: image.parentElement?.getAttribute("data-arena-art") ?? "unknown",
        src: image.currentSrc,
        width: image.naturalWidth,
        height: image.naturalHeight,
        cornerAlpha: context.getImageData(0, 0, 1, 1).data[3],
      };
    })));
    for (const item of items) {
      expect(item.width).toBe(512);
      expect(item.height).toBe(512);
      expect(item.cornerAlpha).toBe(0);
      loadedArtwork.set(item.name, { width: item.width, height: item.height, cornerAlpha: item.cornerAlpha });
    }
    console.log(`STEP21E_ARTWORK_STATE ${JSON.stringify(items)}`);
  };

  for (const size of [
    { name: "trade-desktop", width: 1536, height: 864 },
    { name: "trade-desktop", width: 1366, height: 768 },
    { name: "trade-folded", width: 390, height: 616 },
    { name: "trade-small", width: 360, height: 568 },
    { name: "trade-open", width: 720, height: 900 },
  ]) await capture(page, size.name, size.width, size.height);

  await page.setViewportSize({ width: 1366, height: 768 });
  if (phase === "after") await auditVisibleArtwork();
  await page.screenshot({ path: path.join(evidenceRoot, `empty-position-1366x768.png`) });

  await page.getByTestId("scalp-fixture-long").click();
  await expect(page.getByTestId("scalp-trade-dock").getByTestId("scalp-long")).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-long").click();
  await expect(page.getByTestId("scalp-position")).toContainText("BTCUSDT");
  await expect(page.getByTestId("scalp-protection-visual")).toContainText("손절");
  await expect(page.getByTestId("scalp-protection-visual")).toContainText("익절");
  if (phase === "after") {
    await auditVisibleArtwork();
    await expect(page.locator("[data-arena-art='long']")).toHaveAttribute("data-event", "confirmed");
    const motionFrames: unknown[] = [];
    for (const at of [0, 140, 440]) {
      if (at) await page.waitForTimeout(at - (motionFrames.length ? [0, 140, 440][motionFrames.length - 1] : 0));
      const frame = await page.locator("[data-arena-art='long'] img").evaluate((image) => ({
        time: performance.now(), animation: getComputedStyle(image).animationName,
        transform: getComputedStyle(image).transform,
      }));
      motionFrames.push(frame);
      await page.screenshot({ path: path.join(motionRoot, `long-confirmed-${at}ms.png`) });
    }
    expect((motionFrames[0] as { animation: string }).animation).toBe("arenaAssetConfirmed");
    const motionContract = await page.locator("[data-arena-art='long'] .arena-art").evaluate((image) => ({
      duration: getComputedStyle(image).animationDuration,
      iterations: getComputedStyle(image).animationIterationCount,
    }));
    expect(motionContract).toEqual({ duration: "0.42s", iterations: "1" });
    console.log(`STEP21E_MOTION_FRAMES ${JSON.stringify(motionFrames)}`);
  }
  await page.locator("[data-testid='scalp-protection-visual']").scrollIntoViewIfNeeded();
  const desktopProtectionBox = await page.locator("[data-testid='scalp-protection-visual']").evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return { top: Math.round(rect.top), bottom: Math.round(rect.bottom), visible: rect.top < innerHeight && rect.bottom > 0 };
  });
  expect(desktopProtectionBox.visible).toBe(true);
  console.log(`STEP21E_POSITION_VISIBLE 1366x768 ${JSON.stringify(desktopProtectionBox)}`);
  await page.screenshot({ path: path.join(evidenceRoot, "position-desktop-1366x768.png") });
  await page.evaluate(() => { window.scrollTo(0, 0); const workspace = document.querySelector(".arena-workspace"); if (workspace) workspace.scrollTop = 0; });
  await page.setViewportSize({ width: 390, height: 616 });
  await ready(page);
  await page.locator("[data-testid='scalp-protection-visual']").scrollIntoViewIfNeeded();
  const mobileProtectionBox = await page.locator("[data-testid='scalp-protection-visual']").evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return { top: Math.round(rect.top), bottom: Math.round(rect.bottom), visible: rect.top < innerHeight && rect.bottom > 0 };
  });
  expect(mobileProtectionBox.visible).toBe(true);
  const mobileProtectionValues = await page.locator(".arena-protection-values strong").evaluateAll((nodes) => nodes.map((node) => {
    const element = node as HTMLElement;
    return { text: element.textContent?.trim(), scrollWidth: element.scrollWidth, clientWidth: element.clientWidth };
  }));
  expect(mobileProtectionValues).toHaveLength(4);
  expect(mobileProtectionValues.every((item) => item.scrollWidth <= item.clientWidth + 1)).toBe(true);
  console.log(`STEP21E_MOBILE_PROTECTION_VALUES ${JSON.stringify(mobileProtectionValues)}`);
  const mobileProtectionTitle = await page.locator(".arena-protection-title").evaluate((node) => ({
    text: node.textContent?.replace(/\s+/g, " ").trim(),
    scrollWidth: node.scrollWidth,
    clientWidth: node.clientWidth,
  }));
  expect(mobileProtectionTitle.text).toBe("포지션 가격 위치");
  expect(mobileProtectionTitle.scrollWidth).toBeLessThanOrEqual(mobileProtectionTitle.clientWidth + 1);
  console.log(`STEP21E_MOBILE_PROTECTION_TITLE ${JSON.stringify(mobileProtectionTitle)}`);
  const mobileProtectionGrid = await page.locator(".arena-protection-values").evaluate((node) => {
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    return { display: style.display, columns: style.gridTemplateColumns.split(" ").length, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth, right: Math.round(rect.right) };
  });
  expect(mobileProtectionGrid.display).toBe("grid");
  expect(mobileProtectionGrid.columns).toBe(2);
  expect(mobileProtectionGrid.scrollWidth).toBeLessThanOrEqual(mobileProtectionGrid.clientWidth + 1);
  expect(mobileProtectionGrid.right).toBeLessThanOrEqual(390);
  console.log(`STEP21E_MOBILE_PROTECTION_GRID ${JSON.stringify(mobileProtectionGrid)}`);
  console.log(`STEP21E_POSITION_VISIBLE 390x616 ${JSON.stringify(mobileProtectionBox)}`);
  await page.screenshot({ path: path.join(evidenceRoot, "position-mobile-390x616.png") });
  await page.evaluate(() => { window.scrollTo(0, 0); const workspace = document.querySelector(".arena-workspace"); if (workspace) workspace.scrollTop = 0; });

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.getByTestId("scalp-nav-journal").click();
  await expect(page.getByTestId("scalp-journal")).toBeVisible();
  await page.screenshot({ path: path.join(evidenceRoot, "journal-1366x768.png") });
  await page.getByTestId("scalp-nav-analytics").click();
  await expect(page.getByTestId("scalp-session")).toBeVisible();
  if (phase === "after") await auditVisibleArtwork();
  await page.getByTestId("scalp-session").scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(evidenceRoot, "analytics-session-1366x768.png") });
  await page.getByTestId("scalp-nav-preferences").click();
  const preferences = page.getByRole("dialog", { name: "환경 설정" });
  await expect(preferences).toBeVisible();
  if (phase === "after") {
    for (const [level, label] of [["off", "끄기"], ["minimal", "최소"], ["normal", "보통"], ["rich", "풍부"]]) {
      await preferences.getByRole("radio", { name: label }).click();
      await expect(page.locator(".arena-root")).toHaveAttribute("data-effect-level", level);
    }
  }
  await page.screenshot({ path: path.join(evidenceRoot, "settings-effects-1366x768.png") });
  await page.getByRole("button", { name: "닫기" }).click();
  await page.getByTestId("scalp-nav-trade-settings").click();
  await expect(page.getByRole("dialog", { name: "매매 설정" })).toBeVisible();
  await page.screenshot({ path: path.join(evidenceRoot, "settings-trading-1366x768.png") });
  await page.getByRole("button", { name: "닫기" }).click();

  await page.getByTestId("scalp-nav-trade").click();
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-close").click();
  await expect(page.getByTestId("scalp-position")).toHaveClass(/is-empty/);
  await page.getByTestId("scalp-fixture-short").click();
  await expect(page.getByTestId("scalp-trade-dock").getByTestId("scalp-short")).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-short").click();
  await expect(page.locator("[data-arena-art='short']")).toHaveAttribute("data-event", "confirmed");
  if (phase === "after") await auditVisibleArtwork();
  await page.screenshot({ path: path.join(evidenceRoot, "position-short-1366x768.png") });
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-close").click();
  await expect(page.getByTestId("scalp-position")).toHaveClass(/is-empty/);
  await page.getByTestId("scalp-nav-analytics").click();
  await expect(page.getByTestId("scalp-performance")).toBeVisible();
  await page.getByTestId("scalp-end").click();
  await expect(page.getByTestId("scalp-result")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "세션 결과" })).toBeVisible();
  await page.getByTestId("scalp-result").scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(evidenceRoot, "session-result-1366x768.png") });
  await page.setViewportSize({ width: 390, height: 616 });
  await page.getByTestId("scalp-bottom-analytics").click();
  await expect(page.getByTestId("scalp-result")).toBeVisible();
  await page.getByTestId("scalp-result").scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(evidenceRoot, "session-result-390x616.png") });

  if (phase === "after") {
    expect([...loadedArtwork.keys()].sort()).toEqual(["brand", "empty-position", "long", "protection", "session", "short"].sort());
    await page.emulateMedia({ reducedMotion: "reduce" });
    const reducedMotion = await page.locator("[data-arena-art='brand'] .arena-art").evaluate((image) => getComputedStyle(image).animationName);
    expect(reducedMotion).toBe("none");
    console.log(`STEP21E_REDUCED_MOTION ${reducedMotion}`);
  }
  expect(externalRequests).toEqual([]);
  expect(orderRequests).toEqual([]);
  console.log(`STEP21E_NETWORK_SAFETY ${JSON.stringify({ externalRequests, orderRequests })}`);
  const video = page.video();
  if (video) {
    await page.close();
    await video.saveAs(path.join(motionRoot, "arena-interaction.webm"));
  }
});
