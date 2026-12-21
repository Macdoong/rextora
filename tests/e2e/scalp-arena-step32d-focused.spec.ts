import fs from "node:fs";
import path from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

const evidenceRoot = path.resolve(process.env.REXTORA_STEP32D_EVIDENCE_ROOT ?? "/tmp/rextora-step32d-review");
const shortPortraits = [
  { width: 360, height: 568, target: 180 },
  { width: 390, height: 616, target: 220 },
  { width: 412, height: 651, target: 250 },
] as const;

type VisualState = { side: "long" | "short" | null; score: number; direction: "long" | "short" | "wait"; blocked: boolean };

function installIsolatedGapStream() {
  class IsolatedGapEventSource extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSED = 2;
    readonly url: string;
    readonly withCredentials = false;
    readyState = IsolatedGapEventSource.OPEN;
    onerror: ((event: Event) => void) | null = null;
    private closed = false;
    static latest: IsolatedGapEventSource | null = null;

    constructor(url: string | URL) {
      super();
      this.url = String(url);
      IsolatedGapEventSource.latest = this;
      if (!this.url.includes("/api/rextora/scalp-arena/stream")) throw new Error("Unexpected EventSource in the isolated visual test.");
      const params = new URL(this.url, window.location.href).searchParams;
      const symbol = params.get("symbol") ?? "BTCUSDT";
      const interval = Number(params.get("interval") ?? 5_000);
      window.setTimeout(() => {
        if (this.closed) return;
        this.emit("ready", { intervalMs: interval });
        const now = Date.now();
        const marketBases: Record<string, number> = { BTCUSDT: 67_500, ETHUSDT: 3_520, SOLUSDT: 168.4, BNBUSDT: 612, XRPUSDT: 0.624 };
        const base = marketBases[symbol] ?? 42.75;
        for (let index = 0; index < 42; index += 1) {
          const sequence = 50_000 + index + (index >= 17 ? 8 : 0);
          const price = base * (1 + (index % 7 - 3) * 0.00012 + (index % 2 ? 0.00016 : -0.0001));
          this.emit("trade", {
            id: `step32d-isolated-${index}`,
            sequence,
            symbol,
            eventTime: now - (42 - index) * 5_000,
            receivedAt: now - (42 - index) * 5_000,
            price,
            quantity: 0.025 + index / 100_000,
            aggressor: index % 2 ? "buy" : "sell",
            source: "virtual",
            generation: "step32d-isolated-gap-fixture",
          });
        }
      }, 40);
    }

    close() { this.closed = true; this.readyState = IsolatedGapEventSource.CLOSED; }
    emit(type: string, data: unknown) {
      if (this.closed) return;
      this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
    }
  }
  Object.defineProperty(window, "EventSource", { configurable: true, writable: true, value: IsolatedGapEventSource });
  Object.defineProperty(window, "__step32EmitTrade", {
    configurable: true,
    value: (trade: unknown) => IsolatedGapEventSource.latest?.emit("trade", trade),
  });
}

function buildMixedCandles(now: number, base: number) {
  let last = base * 0.999;
  return Array.from({ length: 48 }, (_, index) => {
    const drift = [0.00021, -0.00016, 0.00008, -0.00024, 0.00013, -0.00004][index % 6]!;
    const open = last;
    const close = open * (1 + drift);
    last = close;
    return {
      time: Math.floor(now / 60_000) * 60_000 - (47 - index) * 60_000,
      open,
      high: Math.max(open, close) * 1.00035,
      low: Math.min(open, close) * 0.99965,
      close,
      volume: 0.4 + (index % 8) / 10,
      takerBuy: index % 2 ? 0.29 : 0.52,
    };
  });
}

async function settleLayout(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function captureViewport(page: Page, label: string, mode: "standard" | "focus", state: string) {
  await page.mouse.move(1, 1);
  await page.waitForTimeout(260);
  await settleLayout(page);
  const metrics = await page.evaluate(() => {
    const rect = (selector: string) => {
      const node = document.querySelector<HTMLElement>(selector);
      if (!node) return null;
      const box = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height), top: Math.round(box.top), bottom: Math.round(box.bottom), display: style.display, visibility: style.visibility };
    };
    const plot = document.querySelector<HTMLElement>(".v2-chart-canvas .arena-plot")?.getBoundingClientRect() ?? null;
    const panes = [...document.querySelectorAll<HTMLCanvasElement>(".v2-chart-canvas .arena-plot canvas")]
      .map((canvas) => canvas.getBoundingClientRect())
      .filter((box) => plot && Math.abs(box.x - plot.x) <= 1 && Math.abs(box.y - plot.y) <= 1 && box.width < plot.width - 1 && box.height > 0)
      .sort((a, b) => b.height - a.height);
    const pane = panes[0] ?? null;
    const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
    const dock = rect(".v2-primary-actions");
    const core = [".v2-chart-panel", ".v2-instrument-panel", ".v2-mobile-position-summary", ".v2-primary-actions [data-action='close']"];
    const coreVisibility = Object.fromEntries(core.map((selector) => {
      const box = rect(selector);
      return [selector, Boolean(box && box.display !== "none" && box.visibility !== "hidden" && box.height > 0 && box.top >= -1 && box.bottom <= viewportHeight + 1)];
    }));
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight, visualHeight: Math.round(viewportHeight), dpr: window.devicePixelRatio, orientation: window.screen.orientation?.type ?? "unavailable" },
      presentation: document.querySelector<HTMLElement>(".arena-v2-root")?.dataset.presentation ?? null,
      preference: document.querySelector<HTMLElement>(".arena-v2-root")?.dataset.presentationPreference ?? null,
      root: rect(".arena-v2-root"),
      header: rect(".arena-v2-header"),
      account: rect(".arena-v2-account"),
      watchlist: rect(".arena-v2-watchlist"),
      chartHeader: rect(".v2-chart-header"),
      chartCard: rect(".v2-chart-panel"),
      plot: plot ? { x: Math.round(plot.x), y: Math.round(plot.y), width: Math.round(plot.width), height: Math.round(plot.height) } : null,
      candlePricePane: pane ? { x: Math.round(pane.x), y: Math.round(pane.y), width: Math.round(pane.width), height: Math.round(pane.height) } : null,
      chartFooter: rect(".v2-chart-footnote"),
      gauge: rect(".v2-instrument-panel"),
      position: rect(".v2-mobile-position-summary"),
      sessionControl: rect("[data-testid='arena-v2-session-control']"),
      accountUnrealized: rect("[data-testid='arena-v2-unrealized']"),
      immediateClose: rect(".v2-primary-actions [data-action='close']"),
      dock,
      navigation: rect(".arena-v2-mobile-nav"),
      watchlistDisplay: getComputedStyle(document.querySelector<HTMLElement>(".arena-v2-watchlist")!).display,
      navigationDisplay: getComputedStyle(document.querySelector<HTMLElement>(".arena-v2-mobile-nav")!).display,
      horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
      verticalOverflow: document.documentElement.scrollHeight > viewportHeight + 1,
      coreVisibility,
      observationState: document.querySelector("[data-testid='arena-v2-mobile-observation-state']")?.textContent?.trim() ?? null,
      observationScore: document.querySelector("[data-testid='arena-v2-mobile-score']")?.textContent?.trim() ?? null,
      positionText: document.querySelector("[data-testid='arena-v2-mobile-position-summary']")?.textContent?.replace(/\s+/g, " ").trim() ?? null,
      blockingReason: document.querySelector("[data-testid='arena-v2-mobile-block-reason']")?.textContent?.trim() ?? null,
      gapWarning: document.querySelector("[data-testid='arena-candle-continuity']")?.textContent?.trim() ?? null,
      openPosition: document.querySelector<HTMLElement>(".arena-v2-root")?.dataset.openPosition ?? null,
    };
  });
  const file = path.join(evidenceRoot, `${label}-${mode}-${state}-isolated-fixture.png`);
  const screenshot = await page.screenshot({ path: file, fullPage: false });
  return { ...metrics, captureMode: mode, captureState: state, screenshot: { path: file, pixelWidth: screenshot.readUInt32BE(16), pixelHeight: screenshot.readUInt32BE(20) } };
}

test("STEP 32-D focused presentation: isolated visual states, safe viewport recovery, navigation, selector and gap warning", async ({ browser, baseURL }, info) => {
  test.setTimeout(600_000);
  fs.mkdirSync(evidenceRoot, { recursive: true });
  const videoRoot = info.outputPath("step32d-focused-transition");
  fs.mkdirSync(videoRoot, { recursive: true });
  const context: BrowserContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 616 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
    recordVideo: { dir: videoRoot, size: { width: 390, height: 616 } },
  });
  const page = await context.newPage();
  await page.addInitScript(installIsolatedGapStream);
  const isolation = `step32d-${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const fixtureNow = Date.now();
  const fixtureState: VisualState = { side: null, score: 0, direction: "wait", blocked: false };
  const actionRequests: Array<{ action: string; mode: string }> = [];
  const externalRequests: string[] = [];
  const pageErrors: string[] = [];
  const screenshots: Array<Record<string, unknown>> = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (!url.hostname.includes("127.0.0.1") && !url.hostname.includes("localhost") && !["data:", "blob:"].includes(url.protocol)) externalRequests.push(url.host);
    if (request.method() === "POST" && url.pathname === "/api/rextora/scalp-arena") {
      try { const body = request.postDataJSON() as { action?: string; mode?: string }; actionRequests.push({ action: body.action ?? "", mode: body.mode ?? "" }); } catch { /* Non-JSON auth probes are irrelevant to this order boundary. */ }
    }
  });

  await page.route("**/api/rextora/scalp-arena**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== "GET" || url.pathname !== "/api/rextora/scalp-arena" || url.searchParams.get("mode") !== "virtual") return route.continue();
    const response = await route.fetch();
    const body = await response.json() as { data?: { view?: Record<string, any> } };
    const view = body.data?.view;
    const session = view?.session;
    if (view && session) {
      const selected = session.selectedSymbol as string;
      const quoteBases: Record<string, number> = { BTCUSDT: 67_500, ETHUSDT: 3_520, SOLUSDT: 168.4, BNBUSDT: 612, XRPUSDT: 0.624 };
      for (const symbol of session.symbols as string[]) {
        const quote = session.quotes[symbol];
        if (!quote) continue;
        const base = quoteBases[symbol] ?? 42.75;
        const candles = buildMixedCandles(fixtureNow, base);
        session.candles[symbol] = candles;
        quote.price = candles.at(-1)?.close ?? base;
        quote.changePct = symbol.length % 2 ? 1.27 : -0.83;
        quote.connection = "virtual";
        quote.readiness = fixtureState.blocked && symbol === selected ? "blocked" : "ready";
        quote.direction = symbol === selected ? fixtureState.direction : "wait";
        quote.score = symbol === selected ? fixtureState.score : 0;
        quote.updatedAt = fixtureNow;
        quote.statusLabel = "격리 화면 시험 데이터";
        quote.preferenceLabel = fixtureState.direction === "wait" ? "중립 관측" : fixtureState.direction === "long" ? "롱 방향 관측" : "숏 방향 관측";
        quote.reasonsMet = fixtureState.direction === "wait" ? [] : [fixtureState.direction === "long" ? "격리 시험에서 롱 방향" : "격리 시험에서 숏 방향"];
        quote.reasonsMissing = fixtureState.blocked ? ["격리 UI 시험 · 스프레드 조건 차단"] : [];
        quote.flow = fixtureState.direction === "long" ? "up" : fixtureState.direction === "short" ? "down" : "flat";
      }
      session.notice = "격리 시각화 fixture · 실제 거래소 시세가 아닙니다.";
      const quote = session.quotes[selected];
      const openPosition = fixtureState.side ? (() => {
        const mark = quote?.price ?? quoteBases[selected] ?? 100;
        const offset = mark * 0.0007;
        const entryPrice = fixtureState.side === "long" ? mark - offset : mark + offset;
        const quantity = 1_234.56789012;
        const margin = 125;
        return {
          id: `isolated-display-${fixtureState.side}`,
          symbol: selected,
          side: fixtureState.side,
          entryPrice,
          margin,
          leverage: 5,
          notional: margin * 5,
          quantity,
          entryFee: 0.12,
          openedAt: fixtureNow - 125_000,
          tpPrice: fixtureState.side === "long" ? mark * 1.004 : mark * 0.996,
          slPrice: fixtureState.side === "long" ? mark * 0.997 : mark * 1.003,
          tpReturnPct: 2,
          slReturnPct: 1,
          tpBasis: "price",
          slBasis: "price",
          breakevenArmed: false,
          trailArmed: false,
          trailActivationArmed: false,
          breakevenTriggerPct: 1,
          trailGapPct: 0.5,
          trailActivationPct: 1.2,
          initialSlPrice: fixtureState.side === "long" ? mark * 0.997 : mark * 1.003,
          bestPrice: mark,
          maxHoldMs: null,
          entryReasons: ["격리 시각화 데이터"],
          status: "open",
          unrealized: fixtureState.side === "long" ? 8.42 : -6.17,
          mark,
          holdLeftMs: null,
          estimatedLiquidation: null,
        };
      })() : null;
      session.positions = openPosition ? [openPosition] : [];
      view.openPositions = openPosition ? [openPosition] : [];
      view.unrealized = openPosition?.unrealized ?? 0;
      view.usedMargin = openPosition?.margin ?? 0;
      view.available = Math.max(0, (view.equity ?? session.startingBalance) - (openPosition?.margin ?? 0));
      view.exposure = openPosition?.notional ?? 0;
      if (fixtureState.blocked) {
        view.entryBlocks = {
          long: { category: "technical", message: "격리 UI 시험 · 스프레드 조건 차단" },
          short: { category: "technical", message: "격리 UI 시험 · 스프레드 조건 차단" },
        };
      }
    }
    await route.fulfill({ response, json: body });
  });

  try {
    await loginAsE2eCeo(page, baseURL);
    await page.goto(`/scalp-arena?market=virtual&isolation=${encodeURIComponent(isolation)}&lab=1`);
    await expect(page.getByTestId("arena-v2-start")).toBeVisible();
    await page.getByLabel("매매 방식", { exact: true }).selectOption("free_manual");
    await page.getByLabel("시장 시나리오", { exact: true }).selectOption("mixed");
    await page.getByRole("button", { name: "격리 내부 시험만 허용" }).click();
    await expect(page.getByTestId("arena-v2-ready")).toBeVisible();
    await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-presentation-preference", "standard");
    await page.getByTestId("arena-chart-interval").selectOption("60000");
    await expect(page.locator(".v2-chart-footnote")).toContainText("1분 OHLCV");
    const initial = await page.request.get(`/api/rextora/scalp-arena?mode=virtual&isolation=${encodeURIComponent(isolation)}`);
    const initialBody = await initial.json() as { data?: { view?: { session?: { id?: string; positions?: unknown[]; selectedSymbol?: string; symbols?: string[] } } } };
    const initialSession = initialBody.data?.view?.session;
    expect(initialSession?.id).toBeTruthy();
    expect(initialSession?.positions ?? []).toHaveLength(0);
    const initialSessionId = initialSession!.id!;
    const initialSymbol = initialSession!.selectedSymbol!;
    const initialSymbols = initialSession!.symbols ?? [];
    const nextKeyboardSymbol = initialSymbols[(initialSymbols.indexOf(initialSymbol) + 1) % initialSymbols.length]!;

    for (const state of [
      { side: null, score: 0, direction: "wait", blocked: false },
      { side: "long", score: 0.79, direction: "long", blocked: false },
      { side: "short", score: -0.81, direction: "short", blocked: false },
    ] as const) {
      console.log(`STEP32D_STATE ${state.side ?? "idle"} begin`);
      fixtureState.side = state.side;
      fixtureState.score = state.score;
      fixtureState.direction = state.direction;
      fixtureState.blocked = state.blocked;
      await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-open-position", state.side ? "true" : "false");
      const expectedDirection = state.side === "long" ? "롱" : state.side === "short" ? "숏" : "대기";
      await expect(page.getByTestId("arena-v2-mobile-position-summary")).toContainText(expectedDirection);
      for (const viewport of shortPortraits) {
        console.log(`STEP32D_VIEWPORT ${viewport.width}x${viewport.height} standard begin`);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-presentation", "compact-portrait");
        const standard = await captureViewport(page, `${viewport.width}x${viewport.height}`, "standard", state.side ?? "idle");
        console.log(`STEP32D_VIEWPORT ${viewport.width}x${viewport.height} standard captured`);
        expect(standard.openPosition).toBe(state.side ? "true" : "false");
        expect(standard.coreVisibility).toMatchObject({
          ".v2-chart-panel": true,
          ".v2-instrument-panel": true,
          ".v2-mobile-position-summary": true,
          ".v2-primary-actions [data-action='close']": true,
        });
        expect(standard.sessionControl?.display).not.toBe("none");
        expect(standard.sessionControl?.visibility).toBe("visible");
        expect(standard.sessionControl?.height ?? 0).toBeGreaterThanOrEqual(44);
        expect(standard.candlePricePane?.height ?? 0).toBeGreaterThan(0);
        screenshots.push({ ...standard, fixtureLabel: "isolated mixed-direction candle and display-only position fixture" });

        await page.getByTestId("arena-v2-bottom-nav").getByRole("button", { name: "더보기" }).click();
        const standardMenu = page.getByRole("dialog", { name: "Arena 메뉴" });
        await expect(standardMenu).toBeVisible();
        await standardMenu.getByRole("button", { name: "집중 매매 모드" }).click();
        console.log(`STEP32D_VIEWPORT ${viewport.width}x${viewport.height} focus selected`);
        await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-presentation-preference", "focus");
        await expect(page.getByTestId("arena-v2-watchlist")).toBeHidden();
        await expect(page.getByTestId("arena-v2-bottom-nav")).toBeHidden();
        const focused = await captureViewport(page, `${viewport.width}x${viewport.height}`, "focus", state.side ?? "idle");
        console.log(`STEP32D_VIEWPORT ${viewport.width}x${viewport.height} focus captured pane=${focused.candlePricePane?.height ?? 0}`);
        expect(focused.candlePricePane?.height ?? 0, `${viewport.width}x${viewport.height} focused actual price pane`).toBeGreaterThanOrEqual(viewport.target);
        expect(focused.coreVisibility).toMatchObject({
          ".v2-chart-panel": true,
          ".v2-instrument-panel": true,
          ".v2-mobile-position-summary": true,
          ".v2-primary-actions [data-action='close']": true,
        });
        expect(focused.sessionControl?.display).not.toBe("none");
        expect(focused.sessionControl?.visibility).toBe("visible");
        expect(focused.horizontalOverflow).toBe(false);
        expect(focused.verticalOverflow).toBe(false);
        expect(focused.openPosition).toBe(state.side ? "true" : "false");
        expect((focused.candlePricePane?.height ?? 0) - (standard.candlePricePane?.height ?? 0)).toBeGreaterThanOrEqual(70);
        expect(focused.positionText).toContain(state.side === "long" ? "롱" : state.side === "short" ? "숏" : "대기");
        expect(focused.accountUnrealized).not.toBeNull();
        screenshots.push({ ...focused, fixtureLabel: "isolated mixed-direction candle and display-only position fixture" });

        await page.getByRole("button", { name: "집중 매매 메뉴 열기" }).click();
        const focusMenu = page.getByRole("dialog", { name: "Arena 메뉴" });
        await expect(focusMenu).toBeVisible();
        for (const destination of ["매매", "기록", "분석", "설정", "세션 관리 · 결과"]) await expect(focusMenu.getByRole("button", { name: new RegExp(`^${destination} ›$`) })).toBeVisible();
        await expect(focusMenu.getByRole("button", { name: "표준 모드" })).toBeVisible();
        await expect(focusMenu.getByRole("button", { name: "집중 매매 모드" })).toHaveAttribute("aria-pressed", "true");
        await page.keyboard.press("Escape");
        await expect(focusMenu).toHaveCount(0);
        await expect(page.getByRole("button", { name: "집중 매매 메뉴 열기" })).toBeFocused();

        await page.getByRole("button", { name: "집중 매매 메뉴 열기" }).click();
        await page.getByRole("dialog", { name: "Arena 메뉴" }).getByRole("button", { name: "표준 모드" }).click();
        await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-presentation-preference", "standard");
      }
    }

    // Select a watched symbol through the accessible sheet. Only the existing
    // configure endpoint is used; no new session or simulated order is created.
    await page.setViewportSize({ width: 390, height: 616 });
    await page.getByTestId("arena-v2-bottom-nav").getByRole("button", { name: "더보기" }).click();
    await page.getByRole("dialog", { name: "Arena 메뉴" }).getByRole("button", { name: "집중 매매 모드" }).click();
    const symbolTrigger = page.getByRole("button", { name: new RegExp(`종목 선택.*${initialSymbol}`) });
    await symbolTrigger.click();
    const symbolDialog = page.getByRole("dialog", { name: "종목 선택" });
    await expect(symbolDialog.getByRole("listbox", { name: "감시 종목" }).getByRole("option")).toHaveCount(5);
    for (const symbol of ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"]) {
      await expect(symbolDialog.getByRole("option", { name: new RegExp(symbol) })).toBeVisible();
    }
    await expect(symbolDialog.getByRole("option", { name: new RegExp(initialSymbol) })).toHaveAttribute("aria-selected", "true");
    await symbolDialog.getByRole("option", { name: new RegExp(initialSymbol) }).focus();
    await page.keyboard.press("ArrowDown");
    const arrowFocused = await page.evaluate(() => document.activeElement?.getAttribute("id"));
    expect(arrowFocused).toBe(`arena-focus-symbol-${nextKeyboardSymbol}`);
    await page.keyboard.press("Enter");
    await expect(symbolDialog).toHaveCount(0);
    await expect(page.getByTestId("arena-chart-interval")).toHaveValue("60000");
    await expect.poll(async () => {
      const response = await page.request.get(`/api/rextora/scalp-arena?mode=virtual&isolation=${encodeURIComponent(isolation)}`);
      const json = await response.json() as { data?: { view?: { session?: { id?: string; selectedSymbol?: string } } } };
      return json.data?.view?.session?.id;
    }).toBe(initialSessionId);
    const selectedResponse = await page.request.get(`/api/rextora/scalp-arena?mode=virtual&isolation=${encodeURIComponent(isolation)}`);
    const selectedBody = await selectedResponse.json() as { data?: { view?: { session?: { id?: string; selectedSymbol?: string } } } };
    expect(selectedBody.data?.view?.session?.id).toBe(initialSessionId);
    expect(selectedBody.data?.view?.session?.selectedSymbol).toBe(nextKeyboardSymbol);
    await expect(page.getByTestId("arena-v2-current-price")).toHaveAttribute("data-symbol", nextKeyboardSymbol);
    await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-open-position", "true");
    await expect(page.getByTestId("arena-v2-mobile-position-summary")).toContainText("숏");
    await page.getByRole("button", { name: "집중 매매 메뉴 열기" }).click();
    for (const [destination, pageName] of [["기록", "journal"], ["분석", "analytics"], ["설정", "settings"], ["세션 관리 · 결과", "sessions"]] as const) {
      const menu = page.getByRole("dialog", { name: "Arena 메뉴" });
      await menu.getByRole("button", { name: new RegExp(`^${destination} ›$`) }).click();
      await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-page", pageName);
      await page.getByTestId("arena-v2-bottom-nav").getByRole("button", { name: "매매" }).click();
      await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-page", "trade");
      await expect(page.getByTestId("arena-v2-current-price")).toHaveAttribute("data-symbol", nextKeyboardSymbol);
      await expect(page.getByTestId("arena-chart-interval")).toHaveValue("60000");
      if (destination !== "세션 관리 · 결과") await page.getByRole("button", { name: "집중 매매 메뉴 열기" }).click();
    }
    await page.getByRole("button", { name: `종목 선택 · 현재 ${nextKeyboardSymbol}` }).click();
    const orientationSymbolSheet = page.getByRole("dialog", { name: "종목 선택" });
    await expect(page.getByRole("button", { name: "감시 종목 관리" })).toBeVisible();
    await page.setViewportSize({ width: 720, height: 540 });
    await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-presentation", "wide-landscape");
    await expect(page.getByRole("dialog", { name: "종목 선택" })).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(orientationSymbolSheet).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 616 });
    await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-presentation", "compact-portrait");
    await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-presentation-preference", "focus");
    await expect(page.getByTestId("arena-v2-bottom-nav")).toBeHidden();

    await page.getByRole("button", { name: "집중 매매 메뉴 열기" }).click();
    const orientationMenu = page.getByRole("dialog", { name: "Arena 메뉴" });
    await page.setViewportSize({ width: 720, height: 540 });
    await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-presentation", "wide-landscape");
    await expect(page.getByRole("dialog", { name: "Arena 메뉴" })).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(orientationMenu).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 616 });
    await expect(page.getByTestId("arena-v2-bottom-nav")).toBeHidden();

    const standardRegressionViewports = [
      { width: 390, height: 844, presentation: "compact-portrait" },
      { width: 412, height: 850, presentation: "compact-portrait" },
      { width: 540, height: 720, presentation: "wide-portrait" },
      { width: 600, height: 800, presentation: "wide-portrait" },
      { width: 720, height: 900, presentation: "wide-portrait" },
      { width: 720, height: 954, presentation: "wide-portrait" },
      { width: 720, height: 540, presentation: "wide-landscape" },
      { width: 800, height: 600, presentation: "wide-landscape" },
      { width: 900, height: 675, presentation: "wide-landscape" },
      { width: 960, height: 720, presentation: "wide-landscape" },
      { width: 1366, height: 768, presentation: "desktop" },
    ] as const;
    for (const viewport of standardRegressionViewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-presentation", viewport.presentation);
      await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-presentation-preference", "focus");
      await expect(page.getByTestId("arena-v2-watchlist")).toBeVisible();
      await expect(page.locator(".v2-chart-panel")).toBeVisible();
      await expect(page.getByTestId("arena-v2-current-price")).toHaveAttribute("data-symbol", nextKeyboardSymbol);
      await expect(page.getByTestId("arena-chart-interval")).toHaveValue("60000");
      await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-open-position", "true");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(overflow, `standard responsive overflow at ${viewport.width}x${viewport.height}`).toBe(false);
    }

    // Taller compact portrait retains the normal layout; focus remains short-screen only.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-presentation", "compact-portrait");
    await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-presentation-preference", "focus");
    await expect(page.getByTestId("arena-v2-watchlist")).toBeVisible();
    await expect(page.getByTestId("arena-v2-bottom-nav")).toBeVisible();

    // Wide viewports retain the normal responsive composition while the saved
    // preference remains focus and is restored on returning to short portrait.
    await page.setViewportSize({ width: 720, height: 900 });
    await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-presentation", "wide-portrait");
    await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-presentation-preference", "focus");
    await expect(page.getByTestId("arena-v2-watchlist")).toBeVisible();
    await expect(page.getByTestId("arena-v2-bottom-nav")).toBeVisible();
    await page.setViewportSize({ width: 390, height: 616 });
    await expect(page.getByTestId("arena-v2-watchlist")).toBeHidden();
    await expect(page.getByTestId("arena-v2-bottom-nav")).toBeHidden();
    fixtureState.side = null;
    fixtureState.blocked = false;
    fixtureState.score = 0;
    fixtureState.direction = "wait";
    const isolatedUrl = (url: URL) => url.pathname === "/scalp-arena" &&
      url.searchParams.get("market") === "virtual" && url.searchParams.get("isolation") === isolation;
    await expect(page).toHaveURL(isolatedUrl);
    await page.reload();
    await expect(page).toHaveURL(isolatedUrl);
    await expect(page.getByTestId("arena-v2-ready")).toBeVisible();
    await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-presentation-preference", "focus");
    await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-open-position", "false");
    await expect(page.getByTestId("arena-chart-interval")).toHaveValue("60000");

    // A deterministic EventSource fixture creates a sequence discontinuity in
    // this isolated browser only; production marketHub and its feed are untouched.
    await page.getByTestId("arena-chart-interval").selectOption("5000");
    await expect(page.getByTestId("arena-candle-continuity")).toContainText("aggTrade ID 50017–50024 (8 ID) 불연속 관측 · 실제 체결 누락 여부 미확정", { timeout: 15_000 });
    const eventCount = page.getByTestId("arena-chart-stream-status");
    const visibleEventCount = Number(await eventCount.getAttribute("data-total-events"));
    await page.evaluate(() => Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }));
    await page.evaluate(() => {
      const emit = (window as Window & { __step32EmitTrade?: (trade: unknown) => void }).__step32EmitTrade;
      const symbol = document.querySelector<HTMLElement>("[data-testid='arena-v2-current-price']")?.dataset.symbol ?? "BTCUSDT";
      const time = Date.now();
      emit?.({ id: "step32d-hidden-tab-50050", sequence: 50_050, symbol, eventTime: time, receivedAt: time, price: 67_500, quantity: 0.025, aggressor: "buy", source: "virtual", generation: "step32d-isolated-gap-fixture" });
    });
    expect(Number(await eventCount.getAttribute("data-total-events"))).toBe(visibleEventCount);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect.poll(async () => Number(await eventCount.getAttribute("data-total-events"))).toBe(visibleEventCount + 1);
    fixtureState.blocked = true;
    fixtureState.score = 0.79;
    fixtureState.direction = "long";
    await expect(page.getByTestId("arena-v2-mobile-block-reason")).toContainText("스프레드 조건 차단");
    const warningScreenshot = await captureViewport(page, "390x616", "focus", "long-threshold-active-gap-and-block");
    expect(warningScreenshot.gapWarning).toContain("aggTrade ID 50017–50024 (8 ID) 불연속 관측 · 실제 체결 누락 여부 미확정");
    expect(warningScreenshot.blockingReason).toContain("스프레드 조건 차단");
    screenshots.push({ ...warningScreenshot, fixtureLabel: "isolated test-only EventSource continuity fixture; not production market data" });

    // Release acceptance requires the active market-data warning in both
    // presentations; switching preference must not hide the same warning.
    await page.getByRole("button", { name: "집중 매매 메뉴 열기" }).click();
    await page.getByRole("dialog", { name: "Arena 메뉴" }).getByRole("button", { name: "표준 모드" }).click();
    await expect(page.getByTestId("arena-candle-continuity")).toBeVisible();
    await expect(page.getByTestId("arena-candle-continuity")).toContainText("aggTrade ID 50017–50024 (8 ID) 불연속 관측 · 실제 체결 누락 여부 미확정");
    const standardWarningScreenshot = await captureViewport(page, "390x616", "standard", "long-threshold-active-gap-and-block");
    expect(standardWarningScreenshot.gapWarning).toContain("aggTrade ID 50017–50024 (8 ID) 불연속 관측 · 실제 체결 누락 여부 미확정");
    expect(standardWarningScreenshot.blockingReason).toContain("스프레드 조건 차단");
    screenshots.push({ ...standardWarningScreenshot, fixtureLabel: "isolated test-only EventSource continuity fixture; not production market data" });
    await page.getByTestId("arena-v2-bottom-nav").getByRole("button", { name: "더보기" }).click();
    await page.getByRole("dialog", { name: "Arena 메뉴" }).getByRole("button", { name: "집중 매매 모드" }).click();
    await expect(page.getByTestId("arena-candle-continuity")).toBeVisible();
    await expect(page.getByTestId("arena-candle-continuity")).toContainText("aggTrade ID 50017–50024 (8 ID) 불연속 관측 · 실제 체결 누락 여부 미확정");
    await page.getByRole("button", { name: "집중 매매 메뉴 열기" }).click();
    await page.screenshot({ path: path.join(evidenceRoot, "390x616-focus-menu-open-isolated-fixture.png"), fullPage: false });
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: /종목 선택/ }).click();
    await page.screenshot({ path: path.join(evidenceRoot, "390x616-focus-symbol-selector-open-isolated-fixture.png"), fullPage: false });
    await page.keyboard.press("Escape");

    // Video shows preference switching while a display-only long-position
    // fixture is active; the backing server session remains flat.
    fixtureState.blocked = false;
    fixtureState.side = "long";
    fixtureState.score = 0.79;
    fixtureState.direction = "long";
    await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-open-position", "true");
    await expect(page.getByTestId("arena-v2-mobile-position-summary")).toContainText("롱");
    await page.waitForTimeout(400);
    await page.getByRole("button", { name: "집중 매매 메뉴 열기" }).click();
    await page.getByRole("dialog", { name: "Arena 메뉴" }).getByRole("button", { name: "표준 모드" }).click();
    await page.waitForTimeout(400);
    await page.getByTestId("arena-v2-bottom-nav").getByRole("button", { name: "더보기" }).click();
    await page.getByRole("dialog", { name: "Arena 메뉴" }).getByRole("button", { name: "집중 매매 모드" }).click();
    await page.waitForTimeout(700);

    const rawFinal = await page.request.get(`/api/rextora/scalp-arena?mode=virtual&isolation=${encodeURIComponent(isolation)}`);
    const rawFinalBody = await rawFinal.json() as { data?: { view?: { session?: { positions?: unknown[]; id?: string } } } };
    expect(rawFinalBody.data?.view?.session?.positions ?? [], "display-only position fixture must not persist or execute an order").toHaveLength(0);
    expect(rawFinalBody.data?.view?.session?.id).toBe(initialSessionId);
    expect(actionRequests.filter((entry) => entry.action === "enter" || entry.action === "close")).toEqual([]);
    expect(externalRequests).toEqual([]);
    expect(pageErrors).toEqual([]);

    // Complete session-end -> verify ended state -> return to trade -> restart
    // a fresh isolated session -> verify journal & session history views.
    const sessionEnd = page.getByTestId("arena-v2-session-control");
    await expect(sessionEnd).toBeVisible();
    await expect(sessionEnd).toHaveText("세션 종료");
    await sessionEnd.click();
    const endDialog = page.getByRole("dialog", { name: "현재 모의 세션을 종료할까요?" });
    await expect(endDialog).toBeVisible();
    await expect(endDialog).toContainText("포지션을 자동 청산하지 않습니다");
    await endDialog.getByRole("button", { name: "세션 종료 확인" }).click();
    await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-page", "sessions");
    await expect(page.getByTestId("arena-v2-session-control")).toHaveText("세션 시작");
    await expect(page.getByTestId("arena-v2-current-session")).toContainText("상태 종료");
    await page.getByTestId("arena-v2-bottom-nav").getByRole("button", { name: "매매" }).click();
    await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-page", "trade");
    await page.getByTestId("arena-v2-session-control").click();
    await expect(page.getByTestId("arena-v2-session-control")).toHaveText("세션 종료", { timeout: 15_000 });
    await page.getByRole("button", { name: "집중 매매 메뉴 열기" }).click();
    await page.getByRole("dialog", { name: "Arena 메뉴" }).getByRole("button", { name: /^기록 ›$/ }).click();
    await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-page", "journal");
    await page.getByTestId("arena-v2-bottom-nav").getByRole("button", { name: "매매" }).click();
    await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-page", "trade");

    fs.writeFileSync(path.join(evidenceRoot, "step32d-focused-acceptance.json"), JSON.stringify({
      test: "isolated focused presentation; no simulated entry/close requests",
      screenshots,
      standardResponsiveRegression: standardRegressionViewports,
      actionRequests,
      externalRequests,
      pageErrors,
      backingSession: { id: initialSessionId, positions: rawFinalBody.data?.view?.session?.positions?.length ?? 0 },
      marketGapFixture: { source: "test-only EventSource override", sequenceGapCount: 8, productionMarketHubModified: false },
      physicalDeviceVerified: false,
    }, null, 2) + "\n");
    console.log("STEP32D_ACCEPTANCE " + JSON.stringify({ screenshots: screenshots.length, noEnterOrCloseRequests: true, externalRequests: externalRequests.length, pageErrors: pageErrors.length }));
  } finally {
    const video = page.video();
    await context.close();
    if (video) {
      const videoPath = await video.path();
      fs.copyFileSync(videoPath, path.join(evidenceRoot, "step32d-focus-switch-with-display-only-long-position.webm"));
      console.log("STEP32D_VIDEO " + path.join(evidenceRoot, "step32d-focus-switch-with-display-only-long-position.webm"));
    }
  }
});
