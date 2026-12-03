import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

const capturePhase = process.env.REXTORA_STEP21D_CAPTURE === "before" ? "before" : "after";
const evidenceRoot = path.join(
  process.cwd(),
  "data",
  "rextora",
  "scalp-arena-research",
  "reports",
  "step21d-verified",
  "screenshots",
  capturePhase,
);

test.use({ video: "on" });

async function waitForArena(page: Page) {
  await expect(page.getByTestId("scalp-ready")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("scalp-equity")).not.toHaveText("—");
  await expect.poll(async () => Number(await page.getByTestId("scalp-chart").getAttribute("data-candle-count"))).toBeGreaterThan(0);
}

async function captureLayout(page: Page, name: string, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await expect(page.getByTestId("scalp-ready")).toBeVisible();
  await page.waitForTimeout(550);
  const measurements = await page.evaluate(() => {
    const box = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        bottom: Math.round(rect.bottom),
      };
    };
    const buttons = [...document.querySelectorAll(".arena-actions button")].map((button) => {
      const rect = button.getBoundingClientRect();
      return { width: Math.round(rect.width), height: Math.round(rect.height) };
    });
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      document: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
      chart: box("[data-testid='scalp-chart']"),
      signal: box("[data-testid='scalp-status']"),
      position: box("[data-testid='scalp-position']"),
      tradeControls: buttons,
      positionChartOverlap: (() => {
        const chart = document.querySelector("[data-testid='scalp-chart']")?.getBoundingClientRect();
        const position = document.querySelector("[data-testid='scalp-position']")?.getBoundingClientRect();
        return Boolean(chart && position && chart.left < position.right && chart.right > position.left && chart.top < position.bottom && chart.bottom > position.top);
      })(),
      chartPositionBoxes: (() => {
        const chart = document.querySelector("[data-testid='scalp-chart']")?.getBoundingClientRect();
        const position = document.querySelector("[data-testid='scalp-position']")?.getBoundingClientRect();
        return {
          chart: chart ? { top: Math.round(chart.top), bottom: Math.round(chart.bottom), left: Math.round(chart.left), right: Math.round(chart.right) } : null,
          position: position ? { top: Math.round(position.top), bottom: Math.round(position.bottom), left: Math.round(position.left), right: Math.round(position.right) } : null,
          workspace: (() => { const rect = document.querySelector(".arena-workspace")?.getBoundingClientRect(); return rect ? { top: Math.round(rect.top), bottom: Math.round(rect.bottom), height: Math.round(rect.height) } : null; })(),
          gridRows: getComputedStyle(document.querySelector(".arena-workspace")!).gridTemplateRows,
        };
      })(),
      desktopPositionOpen: Boolean(document.querySelector(".arena-shell.layout-pc.has-position")),
      bottomNavVisible: Boolean(document.querySelector("[data-testid='scalp-bottom-nav']") && getComputedStyle(document.querySelector("[data-testid='scalp-bottom-nav']")!).display !== "none"),
    };
  });
  expect(measurements.document.width).toBeLessThanOrEqual(width + 1);
  if (width <= 390) {
    expect(measurements.bottomNavVisible).toBe(true);
    expect(measurements.chart?.height ?? 0).toBeGreaterThanOrEqual(180);
    expect(measurements.tradeControls.every((item) => item.height >= 44)).toBe(true);
  }
  fs.mkdirSync(evidenceRoot, { recursive: true });
  await page.screenshot({ path: path.join(evidenceRoot, `${name}-${width}x${height}.png`) });
  console.log(`STEP21D_LAYOUT ${name} ${JSON.stringify(measurements)}`);
  if (measurements.desktopPositionOpen) expect(measurements.positionChartOverlap, JSON.stringify(measurements.chartPositionBoxes)).toBe(false);
}

test("STEP 21-D Arena visual implementation evidence and isolated virtual flow", async ({ page }) => {
  test.setTimeout(180_000);
  fs.mkdirSync(evidenceRoot, { recursive: true });
  await loginAsE2eCeo(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  const localHosts = new Set(["127.0.0.1:3100", "localhost:3100"]);
  const externalRequests: string[] = [];
  const orderApiRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (!localHosts.has(url.host) && url.protocol !== "data:" && url.protocol !== "blob:") externalRequests.push(request.url());
    if (/\/api\/(orders|binance|bot\/|rextora\/trading\/)/.test(url.pathname)) orderApiRequests.push(request.method() + " " + url.pathname);
  });
  const navigationStartedAt = Date.now();
  await page.goto("/scalp-arena?lab=1");
  await waitForArena(page);
  console.log(`STEP21D_ARENA_READY_MS ${Date.now() - navigationStartedAt}`);
  await expect(page.getByTestId("scalp-net-pnl")).toHaveClass(/\bflat\b/);
  await expect(page.getByTestId("scalp-quote-time")).toContainText("수신");
  await expect(page.getByTestId("scalp-price-source")).toContainText("호가 중앙값");
  await expect(page.getByTestId("scalp-chart-time")).toContainText("봉 시작");
  await expect(page.getByTestId("scalp-score-dial")).toBeVisible();

  for (const viewport of [
    { name: "trade-desktop", width: 1920, height: 1080 },
    { name: "trade-desktop", width: 1536, height: 1024 },
    { name: "trade-desktop", width: 1366, height: 768 },
    { name: "trade-folded", width: 390, height: 844 },
    { name: "trade-unfolded", width: 720, height: 1000 },
  ]) {
    await captureLayout(page, viewport.name, viewport.width, viewport.height);
  }

  await page.setViewportSize({ width: 1366, height: 768 });
  const provenance = await page.evaluate(() => ({
    quoteTime: Number(document.querySelector("[data-testid='scalp-quote-time']")?.getAttribute("data-time-ms")),
    candleTime: Number(document.querySelector("[data-testid='scalp-chart-time']")?.getAttribute("data-time-ms")),
  }));
  expect(provenance.quoteTime).toBeGreaterThan(0);
  expect(provenance.candleTime).toBeGreaterThan(0);
  expect(provenance.quoteTime).toBeGreaterThanOrEqual(provenance.candleTime);
  expect(provenance.quoteTime - provenance.candleTime).toBeLessThan(60_000);
  console.log(`STEP21D_QUOTE_CHART_TIMES ${JSON.stringify(provenance)}`);
  const signalLayout = await page.locator(".arena-signal").evaluate((element) =>
    [...element.children].map((child) => {
      const rect = child.getBoundingClientRect();
      return { name: child.className || child.tagName.toLowerCase(), top: Math.round(rect.top), height: Math.round(rect.height) };
    }),
  );
  console.log(`STEP21D_SIGNAL_LAYOUT ${JSON.stringify(signalLayout)}`);

  await page.getByTestId("scalp-nav-journal").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("scalp-journal")).toBeVisible();
  await page.getByTestId("scalp-nav-trade").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("scalp-ready")).toBeVisible();

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.getByTestId("scalp-fixture-long").click();
  await expect(page.getByTestId("scalp-trade-dock").getByTestId("scalp-long")).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-long").click();
  await expect(page.getByTestId("scalp-position")).toContainText("BTCUSDT");
  await expect(page.getByTestId("scalp-protection-visual")).toContainText("손절");
  await expect(page.getByTestId("scalp-protection-visual")).toContainText("현재");
  await expect(page.getByTestId("scalp-protection-visual")).toContainText("익절");
  await page.waitForTimeout(760);
  const flash = await page.locator(".arena-root").evaluate((element) => {
    const active = [...element.classList].some((name) => name.startsWith("arena-flash-"));
    return active ? getComputedStyle(element, "::after").opacity : null;
  });
  if (flash !== null) expect(Number(flash)).toBe(0);
  for (const viewport of [
    { name: "position-desktop", width: 1366, height: 768 },
    { name: "position-folded", width: 390, height: 844 },
    { name: "position-unfolded", width: 720, height: 1000 },
  ]) {
    await captureLayout(page, viewport.name, viewport.width, viewport.height);
  }

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.getByTestId("scalp-trade-dock").getByTestId("scalp-close").click();
  await expect(page.getByTestId("scalp-position")).toHaveClass(/is-empty/);

  await page.getByTestId("scalp-nav-journal").click();
  await expect(page.getByTestId("scalp-journal")).toBeVisible();
  await page.screenshot({ path: path.join(evidenceRoot, "journal-desktop-1366x768.png") });
  await page.getByTestId("scalp-nav-analytics").click();
  await expect(page.getByTestId("scalp-performance")).toBeVisible();
  await page.screenshot({ path: path.join(evidenceRoot, "analytics-desktop-1366x768.png") });

  await page.getByTestId("scalp-nav-preferences").click();
  await expect(page.getByRole("dialog", { name: "환경 설정" })).toBeVisible();
  await page.screenshot({ path: path.join(evidenceRoot, "settings-environment-1366x768.png") });
  await page.getByRole("button", { name: "닫기" }).click();
  await page.getByTestId("scalp-nav-trade-settings").click();
  await expect(page.getByRole("dialog", { name: "매매 설정" })).toBeVisible();
  await page.screenshot({ path: path.join(evidenceRoot, "settings-trading-1366x768.png") });
  await page.getByRole("button", { name: "닫기" }).click();

  await page.getByTestId("scalp-end").click();
  await expect(page.getByTestId("scalp-result")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "세션 결과" })).toBeVisible();
  const result = page.getByTestId("scalp-result");
  await expect(result.getByText("시작 평가액")).toBeVisible();
  await expect(result.getByText("종료 평가액")).toBeVisible();
  await expect(result.getByText("세션 순손익")).toBeVisible();
  await expect(page.getByRole("heading", { name: "청산 기록" })).toBeVisible();
  await expect(page.locator(".arena-result-trades li")).toHaveCount(1);
  await page.locator(".arena-analytics").evaluate((element: HTMLElement) => { element.scrollTop = 0; });
  await page.screenshot({ path: path.join(evidenceRoot, "session-result-desktop-1366x768.png") });
  const resultCard = page.getByTestId("scalp-result");
  await resultCard.evaluate((card) => {
    const scrollport = card.closest(".arena-analytics");
    if (scrollport) {
      const cardTop = card.getBoundingClientRect().top;
      const viewportTop = scrollport.getBoundingClientRect().top;
      scrollport.scrollTop += cardTop - viewportTop - 8;
    }
  });
  await page.waitForTimeout(80);
  await page.screenshot({ path: path.join(evidenceRoot, "session-result-card-desktop-1366x768.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId("scalp-bottom-analytics").click();
  await expect(page.getByTestId("scalp-performance")).toBeVisible();
  await page.screenshot({ path: path.join(evidenceRoot, "analytics-folded-390x844.png") });

  await page.setViewportSize({ width: 1366, height: 768 });
  const navItem = page.getByTestId("scalp-nav-journal");
  const transitionDuration = await navItem.evaluate((element) => getComputedStyle(element).transitionDuration);
  if (capturePhase === "after") expect(transitionDuration).not.toBe("0s");
  await navItem.hover();
  const hoverStartedAt = Date.now();
  for (const frameAtMs of [0, 120, 320]) {
    const remaining = frameAtMs - (Date.now() - hoverStartedAt);
    if (remaining > 0) await page.waitForTimeout(remaining);
    await page.screenshot({ path: path.join(evidenceRoot, `motion-hover-${frameAtMs}ms.png`) });
  }
  if (capturePhase === "after") {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const reducedMotionName = await page.locator(".arena-mark").evaluate((element) => getComputedStyle(element).animationName);
    expect(reducedMotionName).toBe("none");
  }
  expect(externalRequests).toEqual([]);
  expect(orderApiRequests).toEqual([]);
  console.log(`STEP21D_NETWORK_SAFETY ${JSON.stringify({ externalRequests, orderApiRequests })}`);
  const video = page.video();
  if (video) {
    await page.close();
    await video.saveAs(path.join(evidenceRoot, "arena-interaction.webm"));
  }
});
