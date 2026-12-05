import fs from "node:fs";
import path from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

const evidenceRoot = process.env.REXTORA_STEP31_EVIDENCE_ROOT
  ? path.resolve(process.env.REXTORA_STEP31_EVIDENCE_ROOT)
  : path.join(process.cwd(), "tmp", "step31-responsive-evidence");

const viewports = [
  { width: 360, height: 568, label: "folded-360x568" },
  { width: 390, height: 616, label: "folded-390x616" },
  { width: 390, height: 844, label: "folded-390x844" },
  { width: 412, height: 651, label: "folded-412x651" },
  { width: 720, height: 900, label: "unfolded-720x900" },
  { width: 720, height: 954, label: "unfolded-720x954" },
  { width: 1366, height: 768, label: "desktop-1366x768" },
] as const;

async function settleLayout(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function captureWorkspace(page: Page, label: string, state: "idle" | "long" | "short", isolation: string) {
  const viewport = viewports.find((item) => item.label === label)!;
  const compact = viewport.width <= 680;
  const touchLayout = viewport.width <= 1024;
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await settleLayout(page);
  const metrics = await page.evaluate(({ compact, touchLayout }) => {
    const rect = (selector: string) => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const box = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return {
        x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height),
        top: Math.round(box.top), bottom: Math.round(box.bottom), display: style.display, visibility: style.visibility,
      };
    };
    const root = document.querySelector<HTMLElement>(".arena-v2-root");
    const watch = document.querySelector<HTMLElement>(".v2-watch-strip");
    const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
    return {
      viewport: { width: innerWidth, height: innerHeight, visualHeight: Math.round(viewportHeight), scrollY },
      document: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
      root: rect(".arena-v2-root"),
      header: rect(".arena-v2-header"),
      main: rect(".arena-v2-main"),
      workspaceGrid: (() => { const style = getComputedStyle(document.querySelector(".arena-v2-workspace")!); return { columns: style.gridTemplateColumns, rows: style.gridTemplateRows }; })(),
      account: rect(".arena-v2-account"),
      accountUnrealized: rect("[data-testid='arena-v2-unrealized']"),
      watchlist: rect(".arena-v2-watchlist"),
      watchItems: document.querySelectorAll(".v2-watch-item").length,
      watchManage: rect(".v2-watch-manage"),
      watchSymbols: [...document.querySelectorAll<HTMLElement>(".v2-watch-item>strong")].map((item) => {
        const style = getComputedStyle(item);
        return { symbol: item.firstChild?.textContent?.trim() ?? "", width: item.clientWidth, scrollWidth: item.scrollWidth, textOverflow: style.textOverflow };
      }),
      watchStrip: { width: watch?.clientWidth ?? 0, scrollWidth: watch?.scrollWidth ?? 0 },
      symbol: rect(".v2-market-heading h1"),
      price: rect(".v2-current-price strong"),
      chart: rect(".v2-chart-panel"),
      chartParts: Object.fromEntries([".v2-chart-header", ".v2-chart-canvas", ".arena-plot", ".arena-chart-credit", ".v2-chart-footnote", ".v2-protection-price-strip", ".v2-chart-warmup"].map((selector) => [selector, rect(`.v2-chart-panel ${selector}`)])),
      renderedChartCanvases: document.querySelectorAll(".v2-chart-canvas .arena-plot canvas").length,
      plot: rect(".v2-chart-canvas .arena-plot"),
      gauge: rect(".v2-instrument-panel"),
      gaugeCompact: rect(compact ? "[data-testid='arena-v2-mobile-observation']" : ".v2-instrument-panel"),
      gaugeParts: Object.fromEntries([".v2-panel-heading", ".v2-mobile-observation", ".v2-primary-blocker", ".v2-gate-disclosure", ".v2-instrument-wrap"].map((selector) => [selector, rect(`.v2-instrument-panel ${selector}`)])),
      gaugeInstrument: rect(compact ? "[data-testid='arena-v2-horizontal-gauge']" : ".v2-radial"),
      score: rect(compact ? "[data-testid='arena-v2-mobile-score']" : "[data-testid='arena-v2-score'] strong"),
      sideConditions: rect(touchLayout ? "[data-testid='arena-v2-side-conditions']" : ".v2-readiness-grid"),
      position: rect(touchLayout ? "[data-testid='arena-v2-mobile-position-summary']" : (document.querySelector(".v2-position-card.is-open") ? ".v2-position-card.is-open" : ".v2-position-card.is-empty")),
      positionText: document.querySelector("[data-testid='arena-v2-mobile-position-summary']")?.textContent?.replace(/\s+/g, " ").trim() ?? "",
      actionbar: rect("[data-testid='arena-v2-mobile-actionbar']"),
      actionButtons: [...document.querySelectorAll<HTMLElement>("[data-testid='arena-v2-mobile-actionbar'] .v2-action")].map((item) => {
        const box = item.getBoundingClientRect();
        return { action: item.dataset.action, disabled: (item as HTMLButtonElement).disabled, top: Math.round(box.top), bottom: Math.round(box.bottom), height: Math.round(box.height), width: Math.round(box.width) };
      }),
      closeButton: rect("[data-testid='arena-v2-mobile-actionbar'] [data-action='close']"),
      closeDisabled: (document.querySelector("[data-testid='arena-v2-mobile-actionbar'] [data-action='close']") as HTMLButtonElement | null)?.disabled ?? true,
      bottomNav: rect("[data-testid='arena-v2-bottom-nav']"),
      freshness: document.querySelector(".v2-mobile-freshness")?.textContent?.replace(/\s+/g, " ").trim() ?? "",
      interval: document.querySelector<HTMLSelectElement>("[data-testid='arena-chart-interval']")?.value ?? "",
      gameplay: root?.dataset.gameplay ?? null,
    };
  }, { compact, touchLayout });
  const sessionResponse = await page.request.get(`/api/rextora/scalp-arena?mode=virtual&isolation=${encodeURIComponent(isolation)}`);
  expect(sessionResponse.ok()).toBe(true);
  const sessionBody = await sessionResponse.json() as { data?: { view?: { session?: { id?: string; selectedSymbol?: string; positions?: Array<{ side?: string }>; candles?: Record<string, Array<unknown>> } } } };
  const session = sessionBody.data?.view?.session;
  const candleHistoryCount = session?.candles?.[session.selectedSymbol ?? ""]?.length ?? 0;
  const captured = { ...metrics, candleHistoryCount, sessionId: session?.id, selectedSymbol: session?.selectedSymbol };
  await page.screenshot({ path: path.join(evidenceRoot, `${state}-${label}.png`) });
  fs.writeFileSync(path.join(evidenceRoot, `${state}-${label}.json`), JSON.stringify(captured, null, 2) + "\n");
  expect(session?.id).toBeTruthy();
  expect(metrics.interval, `${label} isolated chart uses 1m history`).toBe("60000");
  expect(candleHistoryCount, `${label} isolated virtual OHLCV history`).toBeGreaterThanOrEqual(20);
  expect(metrics.renderedChartCanvases, `${label} chart rendered to canvas`).toBeGreaterThan(0);
  expect(metrics.document.width, JSON.stringify(metrics)).toBeLessThanOrEqual(viewport.width + 1);
  expect(metrics.gauge?.display, `${label} gauge display`).not.toBe("none");
  expect(metrics.gaugeInstrument?.height ?? 0, `${label} horizontal gauge`).toBeGreaterThan(0);
  const targetPlotHeight = label === "folded-360x568" ? 180
    : label === "folded-390x616" ? 200
      : label === "folded-412x651" ? 220
        : label === "folded-390x844" || label.startsWith("unfolded-") ? 300 : 240;
  expect(metrics.plot?.height ?? 0, `${label} actual candle plot target ${targetPlotHeight}px`).toBeGreaterThanOrEqual(targetPlotHeight);
  expect(metrics.score?.height ?? 0, `${label} score`).toBeGreaterThan(0);
  expect(metrics.sideConditions?.height ?? 0, `${label} long/short conditions`).toBeGreaterThan(0);
  expect(metrics.position?.height ?? 0, `${label} position summary`).toBeGreaterThan(0);
  expect(metrics.accountUnrealized?.height ?? 0, `${label} unrealized PnL`).toBeGreaterThan(0);
  expect(metrics.closeButton?.height ?? 0, `${label} close control`).toBeGreaterThanOrEqual(48);
  expect(metrics.closeDisabled, `${label} close control follows actual position state`).toBe(state === "idle");
  expect(metrics.actionButtons.every((item) => item.height >= 48), `${label} action sizes`).toBe(true);
  if (touchLayout) {
    expect(metrics.document.height, `${label} critical touch workspace has no trailing vertical scroll`).toBeLessThanOrEqual(metrics.viewport.visualHeight + 1);
    const dockTop = metrics.actionbar?.top ?? Infinity;
    for (const selector of ["plot", "gauge", "position", "accountUnrealized"] as const) {
      const box = metrics[selector];
      expect(box?.top ?? Infinity, `${label} ${selector} visible`).toBeLessThan(metrics.viewport.visualHeight);
      expect(box?.bottom ?? Infinity, `${label} ${selector} overlaps trading dock ${JSON.stringify({ box, dockTop, metrics })}`).toBeLessThanOrEqual(dockTop);
    }
  }
  if (viewport.width <= 680) {
    expect(metrics.watchItems).toBe(5);
    expect(metrics.watchSymbols.map((item) => item.symbol)).toEqual(["BTC", "ETH", "SOL", "BNB", "XRP"]);
    expect(metrics.watchSymbols.every((item) => item.scrollWidth <= item.width && item.textOverflow !== "ellipsis"), `${label} default market symbols are fully readable`).toBe(true);
    expect(metrics.watchManage?.width ?? 0, `${label} additional symbol management remains accessible`).toBeGreaterThanOrEqual(56);
    await expect(page.getByRole("button", { name: "종목 관리" })).toBeVisible();
    expect(metrics.watchStrip.scrollWidth).toBeLessThanOrEqual(metrics.watchStrip.width + 1);
    expect(metrics.bottomNav?.height ?? 0).toBeGreaterThanOrEqual(48);
    const navTop = metrics.bottomNav?.top ?? 0;
    for (const selector of ["plot", "gauge", "position", "actionbar"]) {
      const box = metrics[selector as "plot" | "gauge" | "position" | "actionbar"];
      expect(box?.top ?? Infinity, `${label} ${selector} visible below fold`).toBeLessThan(viewport.height);
      if (selector !== "actionbar") expect(box?.bottom ?? Infinity, `${label} ${selector} overlaps dock`).toBeLessThanOrEqual(navTop + 1);
    }
    const actionBottom = Math.max(...metrics.actionButtons.map((item) => item.bottom));
    expect(actionBottom, `${label} dock overlaps bottom navigation`).toBeLessThanOrEqual(navTop);
    if (viewport.width <= 430 && viewport.height <= 680) {
      expect(metrics.document.height, `${label} collapsed workspace should not require vertical scrolling`).toBeLessThanOrEqual(metrics.viewport.visualHeight + 1);
    }
  }
  if (state === "long" || state === "short") {
    expect(session?.positions?.some((item) => item.side === state)).toBe(true);
    if (touchLayout) {
      expect(metrics.positionText).toContain(state === "long" ? "롱" : "숏");
      expect(metrics.positionText).toContain("미실현");
      expect(metrics.positionText).toContain("보호");
    }
  }
  return captured;
}

async function chooseFixture(page: Page, fixture: "long" | "short") {
  const controls = page.getByTestId("arena-v2-fixtures");
  await controls.locator("summary").click();
  await controls.getByRole("button", { name: fixture, exact: true }).click();
  await controls.locator("summary").click();
}

async function setEffectLevel(page: Page, label: "끄기" | "보통" | "풍부") {
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("tab", { name: "화면 · 효과" }).click();
  const radio = page.getByRole("radio", { name: label, exact: true });
  await radio.click();
  await expect(radio).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "매매", exact: true }).click();
}

async function ambientSample(page: Page, direction: "long" | "short") {
  return page.evaluate((side) => {
    const ambient = document.querySelector<HTMLElement>("[data-testid='arena-position-ambient']");
    const flow = ambient?.querySelector<HTMLElement>(`.arena-ambient-flow[data-direction='${side}']`);
    const tint = ambient?.querySelector<HTMLElement>(`.arena-ambient-tint[data-direction='${side}']`);
    return {
      side: ambient?.dataset.side ?? null,
      level: ambient?.dataset.level ?? null,
      flowAnimation: flow ? getComputedStyle(flow).animationName : null,
      flowState: flow ? getComputedStyle(flow).animationPlayState : null,
      flowTransform: flow ? getComputedStyle(flow).transform : null,
      tintOpacity: tint ? getComputedStyle(tint).opacity : null,
      beforeAnimation: tint ? getComputedStyle(tint, "::before").animationName : null,
      secondAnimation: tint ? getComputedStyle(tint, "::after").animationName : null,
      motionLayers: ambient?.querySelectorAll(":scope > i").length ?? 0,
    };
  }, direction);
}

async function frameTiming(page: Page) {
  return page.evaluate(() => new Promise<{ frames: number; p50: number; p95: number; max: number; longTaskCount: number; longestTaskMs: number }>((resolve) => {
    const times: number[] = [];
    const longTasks: number[] = [];
    const supportsLongTasks = PerformanceObserver.supportedEntryTypes?.includes("longtask") ?? false;
    const observer = supportsLongTasks ? new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) longTasks.push(entry.duration);
    }) : null;
    observer?.observe({ type: "longtask", buffered: false });
    const start = performance.now();
    const sample = (time: number) => {
      times.push(time);
      if (time - start < 1_100) { requestAnimationFrame(sample); return; }
      const intervals = times.slice(1).map((value, index) => value - times[index]!).sort((a, b) => a - b);
      observer?.disconnect();
      resolve({ frames: times.length, p50: intervals[Math.floor(intervals.length * .5)] ?? 0, p95: intervals[Math.floor(intervals.length * .95)] ?? 0, max: intervals.at(-1) ?? 0, longTaskCount: longTasks.length, longestTaskMs: Math.max(0, ...longTasks) });
    };
    requestAnimationFrame(sample);
  }));
}

test("STEP 31 authenticated isolated Arena: mobile workspace, gauge, long/short ambient, close, and resize preservation", async ({ browser, baseURL }, info) => {
  test.setTimeout(360_000);
  fs.mkdirSync(evidenceRoot, { recursive: true });
  const videoRoot = info.outputPath("step31-motion-video");
  fs.mkdirSync(videoRoot, { recursive: true });
  const context: BrowserContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: "no-preference",
    recordVideo: { dir: videoRoot, size: { width: 390, height: 844 } },
  });
  const page = await context.newPage();
  const isolation = `step31-${crypto.randomUUID().replaceAll("-", "").slice(0, 18)}`;
  const outboundRequests: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (!["127.0.0.1:3100", "localhost:3100"].includes(url.host) && !["data:", "blob:"].includes(url.protocol)) outboundRequests.push(url.host);
  });
  const layouts: Array<Record<string, unknown>> = [];
  const ambientEvidence: Record<string, unknown>[] = [];
  let timing: Awaited<ReturnType<typeof frameTiming>> | null = null;
  try {
    await loginAsE2eCeo(page, baseURL);
    await page.goto(`/scalp-arena?market=virtual&isolation=${encodeURIComponent(isolation)}&lab=1`);
    await expect(page.getByTestId("arena-v2-start")).toBeVisible();
    await page.getByLabel("매매 방식", { exact: true }).selectOption("free_manual");
    await page.getByLabel("시장 시나리오", { exact: true }).selectOption("range");
    await page.getByRole("button", { name: "격리 내부 시험만 허용" }).click();
    await expect(page.getByTestId("arena-v2-ready")).toBeVisible();
    await expect(page.getByTestId("arena-v2-mobile-observation")).toBeVisible();
    await expect(page.getByTestId("arena-v2-horizontal-gauge")).toBeVisible();
    await expect(page.getByTestId("arena-v2-side-conditions")).toContainText("롱");
    await expect(page.getByTestId("arena-v2-side-conditions")).toContainText("숏");
    await expect(page.locator("[data-testid='arena-v2-actions'] [data-action='close']")).toBeVisible();
    // Explicitly use isolated virtual session OHLCV history, not the empty 5s event warm-up.
    await page.getByTestId("arena-chart-interval").selectOption("60000");
    await expect(page.locator(".v2-chart-footnote")).toContainText("1분 OHLCV");
    const initial = await captureWorkspace(page, "folded-390x844", "idle", isolation);
    for (const item of viewports.filter((viewport) => viewport.label !== "folded-390x844")) {
      const captured = await captureWorkspace(page, item.label, "idle", isolation);
      layouts.push(captured);
    }
    layouts.push(initial);

    await page.setViewportSize({ width: 1366, height: 768 });
    await expect(page.getByTestId("arena-v2-fixtures")).toBeVisible();
    await setEffectLevel(page, "풍부");
    await chooseFixture(page, "long");
    const longAction = page.locator("[data-testid='arena-v2-actions'] [data-action='long']");
    await expect(longAction).toBeEnabled({ timeout: 10_000 });
    await longAction.click();
    await expect(page.locator(".v2-position-card.is-open")).toBeVisible();
    await expect.poll(() => page.getByTestId("arena-position-ambient").getAttribute("data-side")).toBe("long");
    await page.screenshot({ path: path.join(evidenceRoot, "long-entry-confirmed-desktop.png") });
    const longStart = await ambientSample(page, "long");
    expect(longStart.level).toBe("rich");
    expect(longStart.flowAnimation).toBe("arena-holding-wave");
    expect(longStart.flowState).toBe("running");
    await expect.poll(async () => (await ambientSample(page, "long")).flowTransform, { timeout: 3_000 }).not.toBe(longStart.flowTransform);
    await page.waitForTimeout(6_300);
    const longCycleEnd = await ambientSample(page, "long");
    expect(longCycleEnd.side).toBe("long");
    expect(longCycleEnd.tintOpacity).toBe("1");
    expect(longCycleEnd.motionLayers).toBe(4);
    timing = await frameTiming(page);
    for (const item of viewports) layouts.push(await captureWorkspace(page, item.label, "long", isolation));
    await page.setViewportSize({ width: 390, height: 844 });
    const secondSymbol = page.locator(".v2-watch-item").nth(1);
    await secondSymbol.click();
    await expect.poll(() => page.getByTestId("arena-position-ambient").getAttribute("data-side")).toBe("flat");
    const afterSymbolSwitch = await ambientSample(page, "long");
    const originalSymbol = initial.selectedSymbol ?? "BTCUSDT";
    await page.locator(".v2-watch-item").filter({ hasText: originalSymbol.replace(/USDT$/, "") }).click();
    await expect.poll(() => page.getByTestId("arena-position-ambient").getAttribute("data-side")).toBe("long");
    const afterSymbolRestore = await ambientSample(page, "long");
    expect(afterSymbolRestore.motionLayers).toBe(4);
    expect(afterSymbolRestore.flowState).toBe("running");
    ambientEvidence.push({ symbolSwitch: { selectedAway: afterSymbolSwitch, selectedPositionSymbolRestored: afterSymbolRestore } });
    await page.screenshot({ path: path.join(evidenceRoot, "long-holding-ambient.png") });
    await page.locator(".arena-plot").screenshot({ path: path.join(evidenceRoot, "long-holding-frame-a.png") });
    await page.waitForTimeout(1_600);
    await page.locator(".arena-plot").screenshot({ path: path.join(evidenceRoot, "long-holding-frame-b.png") });
    ambientEvidence.push({ side: "long", before: longStart, afterOneCycle: longCycleEnd });

    const close = page.locator("[data-testid='arena-v2-actions'] [data-action='close']");
    await expect(close).toBeEnabled();
    await close.click();
    await expect.poll(() => page.getByTestId("arena-position-ambient").getAttribute("data-side")).toBe("flat");
    const fadeStart = await ambientSample(page, "long");
    await page.screenshot({ path: path.join(evidenceRoot, "long-close-transition.png") });
    await page.waitForTimeout(650);
    const fadeEnd = await ambientSample(page, "long");
    expect(fadeEnd.tintOpacity).toBe("0");
    expect(fadeEnd.side).toBe("flat");
    await page.screenshot({ path: path.join(evidenceRoot, "neutral-after-long-close.png") });
    ambientEvidence.push({ side: "long-close", during: fadeStart, afterFade: fadeEnd });

    await page.setViewportSize({ width: 1366, height: 768 });
    await setEffectLevel(page, "보통");
    await chooseFixture(page, "short");
    const shortAction = page.locator("[data-testid='arena-v2-actions'] [data-action='short']");
    await expect(shortAction).toBeEnabled({ timeout: 10_000 });
    await shortAction.click();
    await expect(page.locator(".v2-position-card.is-open")).toBeVisible();
    await expect.poll(() => page.getByTestId("arena-position-ambient").getAttribute("data-side")).toBe("short");
    await page.screenshot({ path: path.join(evidenceRoot, "short-entry-confirmed-desktop.png") });
    const shortStart = await ambientSample(page, "short");
    expect(shortStart.level).toBe("normal");
    expect(shortStart.flowAnimation).toBe("arena-holding-wave");
    expect(shortStart.flowState).toBe("running");
    await expect.poll(async () => (await ambientSample(page, "short")).flowTransform, { timeout: 3_000 }).not.toBe(shortStart.flowTransform);
    await page.waitForTimeout(6_300);
    const shortCycleEnd = await ambientSample(page, "short");
    expect(shortCycleEnd.side).toBe("short");
    expect(shortCycleEnd.tintOpacity).toBe("1");
    expect(shortCycleEnd.motionLayers).toBe(4);
    const shortTiming = await frameTiming(page);
    for (const item of viewports) layouts.push(await captureWorkspace(page, item.label, "short", isolation));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: path.join(evidenceRoot, "short-holding-ambient.png") });
    await page.locator(".arena-plot").screenshot({ path: path.join(evidenceRoot, "short-holding-frame-a.png") });
    await page.waitForTimeout(1_600);
    await page.locator(".arena-plot").screenshot({ path: path.join(evidenceRoot, "short-holding-frame-b.png") });
    ambientEvidence.push({ side: "short", before: shortStart, afterOneCycle: shortCycleEnd });

    const shortClose = page.locator("[data-testid='arena-v2-actions'] [data-action='close']");
    await expect(shortClose).toBeEnabled();
    await shortClose.click();
    await expect.poll(() => page.getByTestId("arena-position-ambient").getAttribute("data-side")).toBe("flat");
    await page.waitForTimeout(650);
    await expect.poll(async () => (await ambientSample(page, "short")).tintOpacity).toBe("0");
    await page.screenshot({ path: path.join(evidenceRoot, "neutral-after-short-close.png") });

    await page.setViewportSize({ width: 1366, height: 768 });
    await setEffectLevel(page, "끄기");
    await chooseFixture(page, "long");
    await expect(page.locator("[data-testid='arena-v2-actions'] [data-action='long']")).toBeEnabled();
    await page.locator("[data-testid='arena-v2-actions'] [data-action='long']").click();
    await expect(page.locator(".v2-position-card.is-open")).toBeVisible();
    await expect(page.getByTestId("arena-position-ambient")).toHaveCount(0);
    await page.locator("[data-testid='arena-v2-actions'] [data-action='close']").click();
    await expect(page.locator(".v2-position-card.is-open")).toHaveCount(0);

    await setEffectLevel(page, "풍부");
    await page.getByRole("button", { name: "설정", exact: true }).click();
    await page.getByRole("tab", { name: "화면 · 효과" }).click();
    await page.getByLabel("차트 반응", { exact: true }).uncheck();
    await page.getByRole("button", { name: "매매", exact: true }).click();
    await chooseFixture(page, "long");
    await expect(page.locator("[data-testid='arena-v2-actions'] [data-action='long']")).toBeEnabled();
    await page.locator("[data-testid='arena-v2-actions'] [data-action='long']").click();
    await expect(page.locator(".v2-position-card.is-open")).toBeVisible();
    await expect(page.getByTestId("arena-position-ambient")).toHaveCount(0);
    await page.locator("[data-testid='arena-v2-actions'] [data-action='close']").click();
    await expect(page.locator(".v2-position-card.is-open")).toHaveCount(0);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await setEffectLevel(page, "풍부");
    await chooseFixture(page, "long");
    await expect(page.locator("[data-testid='arena-v2-actions'] [data-action='long']")).toBeEnabled();
    await page.locator("[data-testid='arena-v2-actions'] [data-action='long']").click();
    await expect.poll(() => page.getByTestId("arena-position-ambient").getAttribute("data-side")).toBe("long");
    await page.setViewportSize({ width: 390, height: 844 });
    const reduced = await ambientSample(page, "long");
    expect(reduced.level).toBe("minimal");
    expect(reduced.tintOpacity).toBe("1");
    expect(reduced.flowAnimation).toBe("none");
    expect(reduced.flowState).toBe("running");
    await page.screenshot({ path: path.join(evidenceRoot, "reduced-motion-static-tint.png") });

    await expect.poll(async () => page.locator(".arena-v2-root").getAttribute("data-open-position")).toBe("true");
    const finalSession = await captureWorkspace(page, "folded-390x844", "long", isolation);
    expect(finalSession.sessionId).toBe(initial.sessionId);
    expect(finalSession.selectedSymbol).toBe(initial.selectedSymbol);
    expect(layouts.every((item) => item.sessionId === initial.sessionId && item.selectedSymbol === initial.selectedSymbol), "viewport changes preserve session and selected symbol").toBe(true);
    expect(outboundRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
    fs.writeFileSync(path.join(evidenceRoot, "step31-metrics.json"), JSON.stringify({ viewports: layouts, ambient: ambientEvidence, frameTiming: { longRich: timing, shortNormal: shortTiming }, externalRequests: outboundRequests, pageErrors }, null, 2) + "\n");
    console.log("STEP31_ACCEPTANCE " + JSON.stringify({ layouts: layouts.length, ambientEvidence, frameTiming: { longRich: timing, shortNormal: shortTiming }, externalRequests: outboundRequests.length, pageErrors }));
  } finally {
    const video = page.video();
    await context.close();
    if (video) {
      const videoPath = await video.path();
      fs.copyFileSync(videoPath, path.join(evidenceRoot, "step31-long-short-ambient-review.webm"));
      console.log("STEP31_VIDEO " + path.join(evidenceRoot, "step31-long-short-ambient-review.webm"));
    }
  }
});
