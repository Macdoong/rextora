import fs from "node:fs";
import path from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

type PublicMarket = { source?: string; receivedAt?: number; bookValid?: boolean };
type PublicSession = {
  id: string;
  mode: string;
  status: string;
  selectedSymbol: string;
  markets: Record<string, PublicMarket>;
  fee?: { source?: string; bnbDiscount?: { status: string; discountRate: number } };
  positions: Array<{ id: string; side: string; entryFee: number; entryPrice: number }>;
  closed: Array<{ id: string; side: string; reason: string; entryFee: number; exitFee: number; netPnl: number }>;
};

async function readSession(page: Page, isolation: string): Promise<PublicSession> {
  const response = await page.request.get(`/api/rextora/scalp-arena?mode=live_paper&isolation=${encodeURIComponent(isolation)}`, { timeout: 15_000 });
  if (!response.ok()) throw new Error(`Paper session read failed: HTTP ${response.status()}`);
  const body = await response.json() as { data?: { view?: { session?: PublicSession } } };
  if (!body.data?.view?.session) throw new Error("Paper session evidence was missing");
  return body.data.view.session;
}

async function setEffectLevel(page: Page, label: string) {
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("tab", { name: "화면 · 효과" }).click();
  const radio = page.getByRole("radio", { name: label, exact: true });
  await radio.click();
  await expect(radio).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "매매", exact: true }).click();
}

async function frameTiming(page: Page) {
  return page.evaluate(() => new Promise<{
    durationMs: number;
    frameCount: number;
    observedFps: number;
    p50FrameMs: number;
    p95FrameMs: number;
    maxFrameMs: number;
  }>((resolve) => {
    const timestamps: number[] = [];
    const startedAt = performance.now();
    const sample = (timestamp: number) => {
      timestamps.push(timestamp);
      if (timestamp - startedAt < 900) {
        requestAnimationFrame(sample);
        return;
      }
      const intervals = timestamps.slice(1).map((value, index) => value - timestamps[index]).sort((a, b) => a - b);
      const durationMs = timestamps.at(-1)! - timestamps[0]!;
      resolve({
        durationMs,
        frameCount: timestamps.length,
        observedFps: timestamps.length * 1_000 / durationMs,
        p50FrameMs: intervals[Math.floor(intervals.length * 0.5)] ?? 0,
        p95FrameMs: intervals[Math.min(intervals.length - 1, Math.floor(intervals.length * 0.95))] ?? 0,
        maxFrameMs: intervals.at(-1) ?? 0,
      });
    };
    requestAnimationFrame(sample);
  }));
}

async function captureAmbientFrame(page: Page, side: "long" | "short", label: string, evidenceRoot: string) {
  const ambient = page.getByTestId("arena-position-ambient");
  await expect(ambient).toHaveAttribute("data-side", side);
  const motion = await ambient.evaluate((element) => {
    const tint = element.querySelector<HTMLElement>(`.arena-ambient-tint[data-direction="${element.getAttribute("data-side")}"]`);
    const flow = element.querySelector<HTMLElement>(`.arena-ambient-flow[data-direction="${element.getAttribute("data-side")}"]`);
    return {
      side: element.getAttribute("data-side"),
      level: element.getAttribute("data-level"),
      tint: tint ? getComputedStyle(tint).backgroundColor : null,
      tintDrift: tint ? getComputedStyle(tint, "::before").transform : null,
      tintBreath: tint ? getComputedStyle(tint, "::after").transform : null,
      flowTransform: flow ? getComputedStyle(flow).transform : null,
      flowOpacity: flow ? getComputedStyle(flow).opacity : null,
    };
  });
  const screenshot = `${label}.png`;
  const ambientLayerScreenshot = `${label}-ambient-layer.png`;
  await page.screenshot({ path: path.join(evidenceRoot, screenshot), fullPage: false });
  const box = await ambient.boundingBox();
  if (!box) throw new Error(`Position ambient layer was not measurable: ${side}`);
  await page.screenshot({
    path: path.join(evidenceRoot, ambientLayerScreenshot),
    clip: { x: box.x, y: box.y, width: box.width, height: box.height },
    fullPage: false,
  });
  return { ...motion, screenshot, ambientLayerScreenshot };
}

test("STEP 28-A-FINAL: isolated customer Paper uses Binance public data and renders all effect intensities", async ({ browser, baseURL }, info) => {
  test.setTimeout(240_000);
  const evidenceRoot = process.env.REXTORA_STEP28A_EVIDENCE ?? info.outputPath("step28a-final-evidence");
  const videoRoot = info.outputPath("step28a-final-video");
  fs.mkdirSync(evidenceRoot, { recursive: true });
  fs.mkdirSync(videoRoot, { recursive: true });
  const context: BrowserContext = await browser.newContext({
    baseURL,
    viewport: { width: 1366, height: 768 },
    reducedMotion: "no-preference",
    recordVideo: { dir: videoRoot, size: { width: 1366, height: 768 } },
  });
  const page = await context.newPage();
  const orderLikeRequests: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "POST" && /\/orders?(?:\/|$)|\/live-trading\/activate|\/bot\/(?:start|restart)/i.test(url.pathname)) {
      orderLikeRequests.push(url.pathname);
    }
  });

  const isolation = `step28af-${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
  const screenshots: string[] = [];
  const effectMetrics: Array<Record<string, unknown>> = [];
  const ambientFrameMetrics: Array<Record<string, unknown>> = [];
  const entryStyles = new Map<string, { chartBorder: string; chartEventObservedOnEntry: boolean; waveWidth: string | null; ringWidth: string | null; particleLayer: boolean; actionAnimation: string; positionAnimation: string; hasMotion: boolean }>();
  let timing: Awaited<ReturnType<typeof frameTiming>> | null = null;
  let liveReadiness: Record<string, boolean | string> | null = null;
  let sessionId = "";
  let paperFeeAssumption: Record<string, string | number | boolean> | null = null;
  try {
    await loginAsE2eCeo(page, baseURL);
    await page.goto(`/scalp-arena?isolation=${encodeURIComponent(isolation)}`);
    await expect(page.getByTestId("arena-v2-start")).toBeVisible();
    await expect(page.getByText("Binance USDⓈ-M 공개 선물 시세", { exact: false })).toBeVisible();
    const liveMode = page.getByTestId("arena-live-mode");
    await expect(liveMode).toBeVisible();
    await expect(liveMode).toBeEnabled();
    await liveMode.click();
    const liveAccount = page.getByTestId("arena-live-account-panel");
    await expect(liveAccount).toBeVisible();
    await expect(liveAccount.getByRole("heading", { name: "실전매매 계좌·세션" })).toBeVisible();
    await expect.poll(async () => (await liveAccount.locator(".v2-live-account-unavailable").count())
      + (await liveAccount.locator("[data-testid='arena-bnb-fee-burn']").count())).toBeGreaterThan(0);
    await expect(liveAccount.getByRole("button", { name: "실전매매 닫기" })).toBeEnabled();
    liveReadiness = await liveAccount.evaluate((element) => ({
      accountConnection: (element.querySelector(".v2-live-account-status")?.textContent ?? "").includes("인증 계좌 연결")
        ? "connected" : element.querySelector(".v2-live-account-unavailable") ? "unavailable" : "not-reported",
      accountMetricsDisplayed: element.querySelectorAll(".v2-live-account-metrics dd").length === 4,
      bnbFeeBurn: (() => {
        const status = element.querySelector("[data-testid='arena-bnb-fee-burn']")?.textContent ?? "";
        return status.includes("Binance API 확인: 사용") ? "enabled"
          : status.includes("Binance API 확인: 미사용") ? "disabled" : "unavailable";
      })(),
      accountUnavailableExplanation: Boolean(element.querySelector(".v2-live-account-unavailable")),
      accountBnbStatusDisplayed: Boolean(element.querySelector("[data-testid='arena-bnb-fee-burn']")),
      riskSettingsLinkDisplayed: Array.from(element.querySelectorAll<HTMLAnchorElement>("a"))
        .some((link) => link.getAttribute("href") === "/settings"),
      liveStartControlDisplayed: Boolean(element.querySelector(".v2-live-start")),
      liveStartControlDisabled: Boolean((element.querySelector(".v2-live-start") as HTMLButtonElement | null)?.disabled),
      liveActionSafetyGateVisible: Boolean(element.querySelector('[aria-label="실전 진입 조건"]')),
    }));
    if (liveReadiness.accountConnection === "connected") expect(liveReadiness.accountMetricsDisplayed).toBe(true);
    expect(liveReadiness.liveStartControlDisabled).toBe(true);
    await liveAccount.getByRole("button", { name: "실전매매 닫기" }).click();
    await expect(liveAccount).toHaveCount(0);
    await expect(page.getByRole("button", { name: "가상 세션 시작" })).toHaveCount(0);
    await expect(page.getByText("가상 연습", { exact: true })).toHaveCount(0);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.screenshot({ path: path.join(evidenceRoot, "paper-default-binance-1366x768.png") });
    screenshots.push("paper-default-binance-1366x768.png");

    await page.getByLabel("매매 방식", { exact: true }).selectOption("free_manual");
    await page.getByRole("button", { name: "Paper Trading 시작", exact: true }).click();
    await expect(page.getByTestId("arena-v2-ready")).toBeVisible();
    await expect.poll(async () => {
      const session = await readSession(page, isolation);
      return session.markets?.[session.selectedSymbol]?.source ?? null;
    }, { timeout: 60_000, intervals: [500, 1_000, 2_000] }).toBe("binance-public");
    let session = await readSession(page, isolation);
    sessionId = session.id;
    paperFeeAssumption = {
      source: session.fee?.source ?? "default-assumption",
      bnbDiscountStatus: session.fee?.bnbDiscount?.status ?? "unavailable",
      simulatedDiscountRate: session.fee?.bnbDiscount?.discountRate ?? 0,
      accountBalanceRecorded: false,
    };
    expect(session.mode).toBe("live_paper");
    expect(session.status).toBe("running");
    expect(Object.values(session.markets).filter((market) => market.source === "binance-public").length).toBeGreaterThan(0);
    expect(Object.values(session.markets).some((market) => market.source === "virtual")).toBe(false);
    expect(await page.locator(".v2-account-primary").innerText()).toContain("모의 잔고");
    await expect(page.getByText(/주문은 거래소로 나가지 않습니다/)).toBeVisible();

    const interval = page.getByLabel("차트 캔들 간격");
    const intervalLabels = new Map([["1000", "1초"], ["5000", "5초"], ["15000", "15초"], ["30000", "30초"], ["60000", "1분"]]);
    for (const [value, label] of intervalLabels) {
      await interval.selectOption(value);
      await expect(page.locator(".v2-market-heading .v2-eyebrow")).toContainText(label);
      await expect.poll(async () => Number(await page.getByTestId("scalp-chart").getAttribute("data-candle-count")), { timeout: 15_000 }).toBeGreaterThan(0);
    }
    await interval.selectOption("5000");
    await expect(page.locator(".v2-market-heading .v2-eyebrow")).toContainText("5초");
    await expect.poll(async () => Number(await page.getByTestId("arena-chart-stream-status").getAttribute("data-total-events")), { timeout: 15_000 }).toBeGreaterThan(0);

    const levels = [
      { id: "off", label: "끄기" },
      { id: "minimal", label: "최소" },
      { id: "normal", label: "보통" },
      { id: "rich", label: "풍부" },
    ];
    const long = page.locator('[data-testid="arena-v2-actions"] [data-action="long"]');
    const close = page.locator('[data-testid="arena-v2-actions"] [data-action="close"]');
    for (const level of levels) {
      await setEffectLevel(page, level.label);
      const before = await readSession(page, isolation);
      await expect(long).toBeEnabled({ timeout: 15_000 });
      const chartEventObserved = level.id === "normal" || level.id === "rich"
        ? page.waitForFunction(() => {
          const event = document.querySelector<HTMLElement>(".arena-chart-confirmed");
          return Boolean(event && !event.hidden && event.dataset.event === "long");
        }, { timeout: 5_000 }).then(() => true)
        : Promise.resolve(false);
      await long.click();
      const chartEventObservedOnEntry = await chartEventObserved;
      await expect(page.locator(".v2-position-card.is-open")).toBeVisible({ timeout: 10_000 });
      await expect.poll(async () => (await readSession(page, isolation)).positions.length).toBe(1);
      if (level.id === "off") {
        await expect(page.getByTestId("arena-position-ambient")).toHaveCount(0);
      } else {
        await expect.poll(() => page.getByTestId("arena-position-ambient").getAttribute("data-side")).toBe("long");
      }
      if (level.id !== "off") {
        await expect.poll(() => page.locator(".arena-v2-root").getAttribute("data-motion-cue")).toBe("long");
      }
      await page.waitForTimeout(70);
      const entryStyle = await page.evaluate(() => {
        const root = document.querySelector<HTMLElement>(".arena-v2-root")!;
        const action = document.querySelector<HTMLElement>('[data-testid="arena-v2-actions"] [data-action="long"]')!;
        const position = document.querySelector<HTMLElement>(".v2-position-card.is-open")!;
        const panel = document.querySelector<HTMLElement>("[data-testid='arena-v2-chart-panel']")!;
        const event = document.querySelector<HTMLElement>(".arena-chart-confirmed");
        const wave = event?.querySelector<HTMLElement>(".arena-event-wave");
        const ring = event?.querySelector<HTMLElement>(".arena-event-ring");
        const marker = document.querySelector<HTMLElement>(".arena-trade-marker.is-entry-long");
        return {
          level: root.dataset.effectLevel,
          cue: root.dataset.motionCue,
          hasMotion: root.classList.contains("has-motion"),
          reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
          chartEventVisibleAfterSettlement: Boolean(event && !event.hidden),
          waveWidth: wave ? getComputedStyle(wave).width : null,
          ringWidth: ring ? getComputedStyle(ring).width : null,
          particleLayer: Boolean(event?.querySelector(".arena-event-sparks")),
          actionAnimation: getComputedStyle(action).animationName,
          positionAnimation: getComputedStyle(position).animationName,
          chartBorder: getComputedStyle(panel).borderColor,
          positionCue: position.dataset.cue,
          markerLabel: marker?.getAttribute("aria-label") ?? null,
          markerIcon: marker?.innerText ?? null,
        };
      });
      expect(entryStyle.level).toBe(level.id);
      expect(entryStyle.positionCue).toBe("long");
      expect(entryStyle.reducedMotion).toBe(false);
      entryStyles.set(level.id, { ...entryStyle, chartEventObservedOnEntry });
      if (chartEventObservedOnEntry) {
        await page.screenshot({ path: path.join(evidenceRoot, `${level.id}-long-entry-effect-active.png`) });
      }
      await expect.poll(async () => page.locator(".arena-trade-marker.is-entry-long").count(), { timeout: 5_000 }).toBeGreaterThan(0);
      const entryPath = `${level.id}-long-entry-confirmed.png`;
      await page.screenshot({ path: path.join(evidenceRoot, entryPath) });
      screenshots.push(entryPath);
      effectMetrics.push({ level: level.id, event: "long", rendered: entryStyle });
      if (level.id === "rich") timing = await frameTiming(page);

      await expect(close).toBeEnabled();
      const markerGeometry = await page.locator(".arena-trade-marker.is-entry-long").evaluateAll((nodes) => nodes.map((node) => {
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return { width: rect.width, height: rect.height, cssWidth: style.width, cssHeight: style.height, markerSize: getComputedStyle(node.parentElement!.parentElement!).getPropertyValue("--arena-marker-size").trim() };
      }));
      expect(markerGeometry.length).toBeGreaterThan(0);
      for (const marker of markerGeometry) {
        expect(marker.width, "entry marker uses its visible collision-aware plotted size").toBeGreaterThanOrEqual(14);
        expect(marker.width, "entry marker never exceeds its density-adjusted 18px cap").toBeLessThanOrEqual(18);
        expect(Math.abs(marker.width - marker.height), "entry marker stays square").toBeLessThanOrEqual(0.5);
      }
      if (level.id === "rich") {
        const start = await captureAmbientFrame(page, "long", "rich-long-holding-0000ms", evidenceRoot);
        await page.waitForTimeout(3_200);
        const middle = await captureAmbientFrame(page, "long", "rich-long-holding-3200ms", evidenceRoot);
        await page.waitForTimeout(3_300);
        const end = await captureAmbientFrame(page, "long", "rich-long-holding-6500ms", evidenceRoot);
        expect(middle.tintDrift).not.toBe(start.tintDrift);
        expect(middle.tintBreath).not.toBe(start.tintBreath);
        expect(middle.flowTransform).not.toBe(start.flowTransform);
        ambientFrameMetrics.push({ side: "long", durationMs: 6_500, frames: [start, middle, end] });
      }
      await close.click();
      await expect(page.locator(".v2-position-card.is-open")).toHaveCount(0);
      await expect.poll(async () => (await readSession(page, isolation)).closed.length).toBe(before.closed.length + 1);
      if (level.id !== "off") {
        await expect.poll(() => page.locator(".arena-v2-root").getAttribute("data-motion-cue")).toBe("close");
      }
      await page.waitForTimeout(70);
      // Dense chart clusters intentionally omit markers that cannot be placed
      // without overlap; persisted closed-trade counts above remain authoritative.
      await expect.poll(() => page.locator(".arena-trade-marker.is-exit-manual").count()).toBeGreaterThan(0);
      const closeStyle = await page.evaluate(() => {
        const root = document.querySelector<HTMLElement>(".arena-v2-root")!;
        const action = document.querySelector<HTMLElement>('[data-testid="arena-v2-actions"] [data-action="close"]')!;
        const panel = document.querySelector<HTMLElement>("[data-testid='arena-v2-protection']")!;
        const marker = document.querySelector<HTMLElement>(".arena-trade-marker.is-exit-manual");
        return {
          level: root.dataset.effectLevel,
          cue: root.dataset.motionCue,
          actionAnimation: getComputedStyle(action).animationName,
          protectionAnimation: getComputedStyle(panel).animationName,
          closeMarkerLabel: marker?.getAttribute("aria-label") ?? null,
          closeMarkerIcon: marker?.innerText ?? null,
          markers: document.querySelectorAll(".arena-trade-marker").length,
        };
      });
      expect(closeStyle.level).toBe(level.id);
      const closePath = `${level.id}-manual-close-confirmed.png`;
      await page.screenshot({ path: path.join(evidenceRoot, closePath) });
      screenshots.push(closePath);
      effectMetrics.push({ level: level.id, event: "manual-close", rendered: closeStyle });
    }

    expect(entryStyles.get("off")?.chartEventObservedOnEntry).toBe(false);
    expect(entryStyles.get("off")?.positionAnimation).toBe("none");
    expect(entryStyles.get("minimal")?.positionAnimation).toBe("none");
    expect(entryStyles.get("normal")?.positionAnimation).toBe("v2-confirm");
    expect(entryStyles.get("minimal")?.chartEventObservedOnEntry).toBe(false);
    expect(entryStyles.get("minimal")?.chartBorder).not.toBe(entryStyles.get("off")?.chartBorder);
    expect(entryStyles.get("normal")?.chartEventObservedOnEntry).toBe(true);
    expect(entryStyles.get("normal")?.actionAnimation).toBe("v2-normal-action-confirm");
    expect(entryStyles.get("rich")?.chartEventObservedOnEntry).toBe(true);
    expect(entryStyles.get("normal")?.waveWidth).not.toBe(entryStyles.get("rich")?.waveWidth);
    expect(entryStyles.get("normal")?.ringWidth).not.toBe(entryStyles.get("rich")?.ringWidth);
    expect(entryStyles.get("rich")?.actionAnimation).toBe("v2-rich-action-confirm");
    expect(entryStyles.get("rich")?.positionAnimation).toBe("v2-rich-position-confirm");
    expect(entryStyles.get("rich")?.particleLayer).toBe(true);

    session = await readSession(page, isolation);
    expect(session.positions).toHaveLength(0);
    expect(session.closed).toHaveLength(4);
    expect(session.closed.map((trade) => trade.reason)).toEqual(["manual", "manual", "manual", "manual"]);
    expect(session.closed.every((trade) => trade.entryFee > 0 && trade.exitFee > 0)).toBe(true);
    expect(session.closed.every((trade) => Number.isFinite(trade.netPnl))).toBe(true);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(page.locator(".arena-v2-root")).not.toHaveClass(/has-motion/);
    await long.click();
    await expect(page.locator(".v2-position-card.is-open")).toBeVisible();
    const reducedMotionMetrics = await page.evaluate(() => ({
      preference: matchMedia("(prefers-reduced-motion: reduce)").matches,
      hasMotion: document.querySelector(".arena-v2-root")?.classList.contains("has-motion") ?? false,
      positionAnimation: getComputedStyle(document.querySelector(".v2-position-card.is-open")!).animationName,
      chartEffectVisible: getComputedStyle(document.querySelector(".arena-chart-confirmed")!).display !== "none",
    }));
    expect(reducedMotionMetrics).toEqual({ preference: true, hasMotion: false, positionAnimation: "none", chartEffectVisible: false });
    await close.click();
    await expect.poll(async () => (await readSession(page, isolation)).closed.length).toBe(5);
    session = await readSession(page, isolation);
    expect(session.positions).toHaveLength(0);
    expect(session.closed).toHaveLength(5);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await expect(page.locator(".arena-v2-root")).toHaveClass(/has-motion/);
    await expect.poll(() => page.locator(".arena-trade-marker.is-entry-long").count(), { timeout: 10_000 }).toBeGreaterThan(0);
    await expect.poll(() => page.locator(".arena-trade-marker.is-exit-manual").count(), { timeout: 10_000 }).toBeGreaterThan(0);
    const short = page.locator('[data-testid="arena-v2-actions"] [data-action="short"]');
    await expect(short).toBeEnabled();
    await short.click();
    await expect.poll(async () => (await readSession(page, isolation)).positions[0]?.side).toBe("short");
    await expect.poll(() => page.getByTestId("arena-position-ambient").getAttribute("data-side")).toBe("short");
    await expect(close).toBeEnabled();
    const shortStart = await captureAmbientFrame(page, "short", "rich-short-holding-0000ms", evidenceRoot);
    await page.waitForTimeout(3_200);
    const shortMiddle = await captureAmbientFrame(page, "short", "rich-short-holding-3200ms", evidenceRoot);
    await page.waitForTimeout(3_300);
    const shortEnd = await captureAmbientFrame(page, "short", "rich-short-holding-6500ms", evidenceRoot);
    expect(shortMiddle.tintDrift).not.toBe(shortStart.tintDrift);
    expect(shortMiddle.tintBreath).not.toBe(shortStart.tintBreath);
    expect(shortMiddle.flowTransform).not.toBe(shortStart.flowTransform);
    ambientFrameMetrics.push({ side: "short", durationMs: 6_500, frames: [shortStart, shortMiddle, shortEnd] });
    await close.click();
    await expect.poll(async () => (await readSession(page, isolation)).closed.length).toBe(6);
    session = await readSession(page, isolation);
    expect(session.positions).toHaveLength(0);
    expect(session.closed).toHaveLength(6);
    expect(session.closed.at(-1)).toMatchObject({ side: "short", reason: "manual" });
    expect(session.closed.at(-1)?.entryFee).toBeGreaterThan(0);
    expect(session.closed.at(-1)?.exitFee).toBeGreaterThan(0);
    expect(Number.isFinite(session.closed.at(-1)?.netPnl)).toBe(true);
    await expect.poll(() => page.locator(".arena-trade-marker.is-entry-short").count(), { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
    await expect.poll(() => page.locator(".arena-trade-marker.is-exit-manual").count(), { timeout: 10_000 }).toBeGreaterThan(0);

    await page.setViewportSize({ width: 390, height: 844 });
    const folded = await page.evaluate(() => ({
      width: innerWidth,
      height: innerHeight,
      documentWidth: document.documentElement.scrollWidth,
      chartHeight: Math.round(document.querySelector(".v2-chart-canvas")?.getBoundingClientRect().height ?? 0),
      actionHeights: [...document.querySelectorAll<HTMLElement>(".arena-v2-mobile-actionbar button")].map((button) => Math.round(button.getBoundingClientRect().height)),
    }));
    expect(folded.documentWidth).toBeLessThanOrEqual(folded.width + 1);
    expect(folded.chartHeight).toBeGreaterThanOrEqual(240);
    expect(folded.actionHeights.length).toBe(3);
    expect(folded.actionHeights.every((height) => height >= 48)).toBe(true);
    const mobilePath = "paper-trading-mobile-folded-390x844.png";
    await page.screenshot({ path: path.join(evidenceRoot, mobilePath), fullPage: true });
    screenshots.push(mobilePath);
    await page.setViewportSize({ width: 720, height: 900 });
    const unfolded = await page.evaluate(() => ({ width: innerWidth, documentWidth: document.documentElement.scrollWidth }));
    expect(unfolded.documentWidth).toBeLessThanOrEqual(unfolded.width + 1);
    const unfoldedPath = "paper-trading-mobile-unfolded-720x900.png";
    await page.screenshot({ path: path.join(evidenceRoot, unfoldedPath), fullPage: true });
    screenshots.push(unfoldedPath);

    const requiredViewports = [
      { width: 1366, height: 768, name: "desktop-1366x768" },
      { width: 360, height: 568, name: "folded-360x568" },
      { width: 390, height: 616, name: "folded-390x616" },
      { width: 390, height: 844, name: "folded-390x844" },
      { width: 412, height: 651, name: "folded-412x651" },
      { width: 720, height: 900, name: "unfolded-720x900" },
    ];
    const responsiveEvidence: Array<Record<string, unknown>> = [];
    for (const viewport of requiredViewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const layout = await page.evaluate(() => {
        const buttons = [...document.querySelectorAll<HTMLElement>(".arena-v2-mobile-actionbar button")];
        const dock = document.querySelector<HTMLElement>(".arena-v2-mobile-actionbar");
        return {
          width: innerWidth,
          height: innerHeight,
          documentWidth: document.documentElement.scrollWidth,
          actionRegionVisible: Boolean(dock && getComputedStyle(dock).display !== "none" && dock.getBoundingClientRect().height > 0),
          actionButtonHeights: buttons.map((button) => Math.round(button.getBoundingClientRect().height)),
          closeButtonVisible: Boolean(buttons.find((button) => button.dataset.action === "close")
            && getComputedStyle(buttons.find((button) => button.dataset.action === "close")!).visibility !== "hidden"),
        };
      });
      expect(layout.width).toBe(viewport.width);
      expect(layout.height).toBe(viewport.height);
      expect(layout.documentWidth).toBeLessThanOrEqual(viewport.width + 1);
      if (viewport.width <= 412) {
        expect(layout.actionRegionVisible).toBe(true);
        expect(layout.actionButtonHeights).toHaveLength(3);
        expect(layout.actionButtonHeights.every((height) => height >= 48)).toBe(true);
        expect(layout.closeButtonVisible).toBe(true);
      }
      const pathName = `arena-${viewport.name}.png`;
      await page.screenshot({ path: path.join(evidenceRoot, pathName) });
      screenshots.push(pathName);
      responsiveEvidence.push({ ...layout, screenshot: pathName });
    }

    await page.setViewportSize({ width: 1366, height: 768 });
    await page.getByRole("button", { name: "세션 종료", exact: true }).click();
    await page.getByRole("button", { name: "세션 종료 확인" }).click();
    await expect(page.getByTestId("arena-v2-sessions")).toBeVisible();
    const historyResponse = await page.request.get(`/api/rextora/scalp-arena?mode=live_paper&history=all&isolation=${encodeURIComponent(isolation)}`);
    expect(historyResponse.status()).toBe(200);
    const historyBody = await historyResponse.json() as { data?: { history?: Array<{ session?: { id?: string; status?: string } }> } };
    expect(historyBody.data?.history?.some((item) => item.session?.id === sessionId && item.session.status === "ended")).toBe(true);
    expect(orderLikeRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(timing).not.toBeNull();

    fs.writeFileSync(path.join(evidenceRoot, "effect-intensity-rendering.json"), JSON.stringify(effectMetrics, null, 2) + "\n");
    fs.writeFileSync(path.join(evidenceRoot, "ambient-holding-frame-metrics.json"), JSON.stringify(ambientFrameMetrics, null, 2) + "\n");
    fs.writeFileSync(path.join(evidenceRoot, "frame-timing.json"), JSON.stringify(timing, null, 2) + "\n");
    fs.writeFileSync(path.join(evidenceRoot, "market-verification.json"), JSON.stringify({
      isolated: true,
      mode: session.mode,
      sessionId,
      source: "binance-public",
      liveReadiness,
      paperFeeAssumption,
      syntheticMarketObserved: false,
      endedSessionHistoryVerified: true,
      closedTradeCount: session.closed.length,
      closedSides: session.closed.map((trade) => trade.side),
      reducedMotion: reducedMotionMetrics,
      orderLikeRequests,
      pageErrors,
      intervals: [...intervalLabels.keys()],
      mobile: { folded, unfolded },
      requiredViewports: responsiveEvidence,
      screenshots,
    }, null, 2) + "\n");
    await context.close();
    const video = page.video();
    if (video) await video.saveAs(path.join(evidenceRoot, "paper-entry-close-effect-intensity-native-speed.webm"));
  } catch (error) {
    await context.close();
    throw error;
  }
});
