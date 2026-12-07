import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

const evidenceRoot = path.resolve(process.env.REXTORA_STEP33D_EVIDENCE_ROOT ?? "/tmp/rextora-step33d-acceptance");
const viewports = [
  { width: 360, height: 568, mode: "focus", layout: "compact-portrait", target: 180, side: null },
  { width: 390, height: 616, mode: "focus", layout: "compact-portrait", target: 220, side: "long" },
  { width: 412, height: 651, mode: "focus", layout: "compact-portrait", target: 250, side: "short" },
  { width: 390, height: 844, mode: "standard", layout: "compact-portrait", target: 300, side: null },
  { width: 412, height: 850, mode: "standard", layout: "compact-portrait", target: 300, side: "long" },
  { width: 540, height: 720, mode: "standard", layout: "wide-portrait", target: 180, side: "short" },
  { width: 600, height: 800, mode: "standard", layout: "wide-portrait", target: 200, side: null },
  { width: 720, height: 540, mode: "standard", layout: "wide-landscape", target: 180, side: "short" },
  { width: 720, height: 900, mode: "standard", layout: "wide-portrait", target: 300, side: "long" },
  { width: 720, height: 954, mode: "standard", layout: "wide-portrait", target: 350, side: null },
  { width: 800, height: 600, mode: "standard", layout: "wide-landscape", target: 200, side: "long" },
  { width: 900, height: 675, mode: "standard", layout: "wide-landscape", target: 260, side: "short" },
  { width: 960, height: 720, mode: "standard", layout: "wide-landscape", target: 300, side: null },
  { width: 1366, height: 768, mode: "standard", layout: "desktop", target: null, side: "long" },
] as const;

type FixtureState = { side: "long" | "short" | null };

function makeMixedCandles(now: number, base: number) {
  let previous = base * 0.999;
  return Array.from({ length: 64 }, (_, index) => {
    const delta = [0.00021, -0.00016, 0.00008, -0.00024, 0.00013, -0.00004][index % 6]!;
    const open = previous;
    const close = open * (1 + delta);
    previous = close;
    return {
      time: Math.floor(now / 60_000) * 60_000 - (63 - index) * 60_000,
      open,
      high: Math.max(open, close) * 1.00035,
      low: Math.min(open, close) * 0.99965,
      close,
      volume: 0.4 + (index % 8) / 10,
      takerBuy: index % 2 ? 0.29 : 0.52,
    };
  });
}

async function choosePresentation(page: Page, preference: "standard" | "focus") {
  const root = page.locator(".arena-v2-root");
  if (await root.getAttribute("data-presentation-preference") === preference) return;
  const more = page.getByTestId("arena-v2-bottom-nav").getByRole("button", { name: "더보기" });
  if (await more.isVisible()) await more.click();
  else await page.getByRole("button", { name: "집중 매매 메뉴 열기" }).click();
  const menu = page.getByRole("dialog", { name: "Arena 메뉴" });
  await menu.getByRole("button", { name: preference === "focus" ? "집중 매매 모드" : "표준 모드" }).click();
  await expect(root).toHaveAttribute("data-presentation-preference", preference);
}

async function settle(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function measure(page: Page) {
  return page.evaluate(() => {
    const box = (selector: string) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        x: rect.x, y: rect.y, width: rect.width, height: rect.height, top: rect.top, bottom: rect.bottom,
        display: style.display, visibility: style.visibility,
      };
    };
    const plotElement = document.querySelector<HTMLElement>(".v2-chart-canvas .arena-plot");
    const plot = plotElement?.getBoundingClientRect() ?? null;
    const paneCanvases = [...document.querySelectorAll<HTMLCanvasElement>(".v2-chart-canvas .arena-plot canvas")]
      .map((canvas) => canvas.getBoundingClientRect())
      .filter((rect) => plot && Math.abs(rect.x - plot.x) <= 1 && Math.abs(rect.y - plot.y) <= 1 && rect.width < plot.width - 1 && rect.height > 0)
      .sort((a, b) => b.height - a.height);
    const pane = paneCanvases[0] ?? null;
    const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
    const positionSelector = [
      "[data-testid='arena-v2-mobile-position-summary']",
      "[data-testid='arena-v2-position']",
    ].find((selector) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) return false;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return style.display !== "none" && style.visibility !== "hidden" && rect.height > 0;
    }) ?? "[data-testid='arena-v2-mobile-position-summary']";
    const criticalSelectors = [
      ".v2-chart-panel",
      ".v2-instrument-panel",
      positionSelector,
      "[data-testid='arena-v2-unrealized']",
      ".v2-primary-actions [data-action='close']",
    ];
    const critical = Object.fromEntries(criticalSelectors.map((selector) => {
      const item = box(selector);
      return [selector, Boolean(item && item.display !== "none" && item.visibility !== "hidden" && item.height > 0 && item.top >= -1 && item.bottom <= viewportHeight + 1)];
    }));
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight, visualHeight: viewportHeight, dpr: window.devicePixelRatio },
      layout: document.querySelector<HTMLElement>(".arena-v2-root")?.dataset.presentation ?? null,
      preference: document.querySelector<HTMLElement>(".arena-v2-root")?.dataset.presentationPreference ?? null,
      openPosition: document.querySelector<HTMLElement>(".arena-v2-root")?.dataset.openPosition ?? null,
      candleCount: document.querySelector<HTMLElement>(".v2-chart-canvas .arena-chart")?.dataset.candleCount ?? null,
      candleRenderer: document.querySelector<HTMLElement>(".v2-chart-canvas .arena-chart")?.dataset.candleRenderer ?? null,
      ambient: (() => {
        const selectedSide = document.querySelector<HTMLElement>(".arena-position-ambient")?.dataset.side;
        if (selectedSide !== "long" && selectedSide !== "short") return null;
        const flow = document.querySelector<HTMLElement>(`.arena-position-ambient .arena-ambient-flow[data-direction="${selectedSide}"]`);
        if (!flow) return null;
        const style = getComputedStyle(flow);
        return {
          side: selectedSide,
          level: flow.closest<HTMLElement>(".arena-position-ambient")?.dataset.level ?? null,
          opacity: style.opacity,
          animationName: style.animationName,
          animationDuration: style.animationDuration,
          animationPlayState: style.animationPlayState,
          transform: style.transform,
        };
      })(),
      markerKinds: [...document.querySelectorAll<HTMLElement>(".arena-trade-marker")].map((element) =>
        element.closest<HTMLElement>(".arena-trade-marker-anchor")?.dataset.markerKind ?? "unknown",
      ),
      chart: box(".v2-chart-panel"),
      chartHeader: box(".v2-chart-header"),
      plot: plot ? { x: plot.x, y: plot.y, width: plot.width, height: plot.height } : null,
      pricePaneHeight: pane?.height ?? null,
      gauge: box(".v2-instrument-panel"),
      position: box(positionSelector),
      unrealizedPnl: box("[data-testid='arena-v2-unrealized']"),
      close: box(".v2-primary-actions [data-action='close']"),
      session: box("[data-testid='arena-v2-session-control']"),
      modeChip: (() => {
        const chip = document.querySelector<HTMLElement>(".v2-mode-chip");
        const summary = chip?.querySelector<HTMLElement>("[data-testid='arena-active-modes']");
        if (!chip || !summary) return null;
        const chipRect = chip.getBoundingClientRect();
        const rows = [...summary.children].map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            text: element.textContent?.trim() ?? "",
            top: rect.top,
            bottom: rect.bottom,
            height: rect.height,
            scrollHeight: (element as HTMLElement).scrollHeight,
            clientHeight: (element as HTMLElement).clientHeight,
          };
        });
        return {
          width: chipRect.width,
          textRight: summary.getBoundingClientRect().right,
          chipRight: chipRect.right,
          rows,
          textOverflow: rows.some((row) => row.scrollHeight > row.clientHeight + 1),
        };
      })(),
      horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
      criticalVisibleAtScrollTop: critical,
      scrollY: window.scrollY,
    };
  });
}

test("STEP 33-D isolated Arena viewport and position acceptance", async ({ page, baseURL }) => {
  test.setTimeout(180_000);
  fs.mkdirSync(evidenceRoot, { recursive: true });
  const isolation = `step33d-viewport-${Date.now()}`;
  const fixtureNow = Date.now();
  const fixture: FixtureState = { side: null };
  const baseBySymbol: Record<string, number> = { BTCUSDT: 67_500, ETHUSDT: 3_520, SOLUSDT: 168.4, BNBUSDT: 612, XRPUSDT: 0.624 };
  const forbiddenTradeActions: string[] = [];

  await loginAsE2eCeo(page, baseURL);
  await page.route("**/api/rextora/scalp-arena**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "POST" && url.pathname === "/api/rextora/scalp-arena") {
      try {
        const body = request.postDataJSON() as { action?: string };
        if (["long", "short", "close", "enter_long", "enter_short", "exit"].includes((body.action ?? "").toLowerCase())) forbiddenTradeActions.push(body.action ?? "unknown");
      } catch { /* Non-JSON requests cannot represent a fixture trade action. */ }
    }
    if (request.method() !== "GET" || url.pathname !== "/api/rextora/scalp-arena" || url.searchParams.get("mode") !== "virtual") return route.continue();
    const response = await route.fetch();
    const body = await response.json() as { data?: { view?: Record<string, any> } };
    const view = body.data?.view;
    const session = view?.session;
    if (view && session) {
      const selected = session.selectedSymbol as string;
      const open = fixture.side ? (() => {
        const selectedCandles = makeMixedCandles(fixtureNow, baseBySymbol[selected] ?? 100);
        const mark = selectedCandles.at(-1)?.close ?? session.quotes[selected]?.price ?? baseBySymbol[selected] ?? 100;
        const long = fixture.side === "long";
        const margin = 125;
        return {
          id: `step33d-ui-only-${fixture.side}`, symbol: selected, side: fixture.side,
          entryPrice: long ? mark * 0.9993 : mark * 1.0007, margin, leverage: 5, notional: margin * 5,
          quantity: 1_234.56789012, entryFee: 0.12, openedAt: fixtureNow - 125_000,
          tpPrice: long ? mark * 1.004 : mark * 0.996, slPrice: long ? mark * 0.997 : mark * 1.003,
          tpReturnPct: 2, slReturnPct: 1, tpBasis: "price", slBasis: "price", breakevenArmed: false,
          trailArmed: false, trailActivationArmed: false, breakevenTriggerPct: 1, trailGapPct: 0.5,
          trailActivationPct: 1.2, initialSlPrice: long ? mark * 0.997 : mark * 1.003, bestPrice: mark,
          maxHoldMs: null, entryReasons: ["격리 UI 표시 fixture"], status: "open",
          unrealized: long ? 8.42 : -6.17, mark, holdLeftMs: null, estimatedLiquidation: null,
        };
      })() : null;
      for (const symbol of session.symbols as string[]) {
        const quote = session.quotes[symbol];
        if (!quote) continue;
        const candles = makeMixedCandles(fixtureNow, baseBySymbol[symbol] ?? 42.75);
        session.candles[symbol] = candles;
        quote.price = candles.at(-1)?.close ?? baseBySymbol[symbol] ?? 42.75;
        quote.changePct = symbol.charCodeAt(0) % 2 ? 1.27 : -0.83;
        quote.connection = "virtual";
        quote.readiness = "ready";
        quote.updatedAt = fixtureNow;
        quote.statusLabel = "격리 화면 시험 데이터";
      }
      session.positions = open ? [open] : [];
      view.openPositions = open ? [open] : [];
      view.unrealized = open?.unrealized ?? 0;
      view.usedMargin = open?.margin ?? 0;
      view.available = Math.max(0, (view.equity ?? session.startingBalance) - (open?.margin ?? 0));
      view.exposure = open?.notional ?? 0;
    }
    await route.fulfill({ response, json: body });
  });

  await page.goto(`/scalp-arena?market=virtual&isolation=${encodeURIComponent(isolation)}&lab=1`);
  await expect(page.getByTestId("arena-v2-start")).toBeVisible({ timeout: 15_000 });
  await page.getByLabel("매매 방식", { exact: true }).selectOption("free_manual");
  await page.getByLabel("시장 시나리오", { exact: true }).selectOption("mixed");
  await page.getByRole("button", { name: "격리 내부 시험만 허용" }).click();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("arena-chart-interval").selectOption("60000");
  await expect(page.locator(".v2-chart-footnote")).toContainText("1분 OHLCV");
  await expect(page.locator(".v2-chart-canvas .arena-chart")).toHaveAttribute("data-candle-count", "64");

  const records: Array<Record<string, unknown>> = [];
  for (const item of viewports) {
    await page.setViewportSize({ width: item.width, height: item.height });
    await choosePresentation(page, item.mode);
    fixture.side = item.side;
    await page.reload();
    await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-presentation", item.layout, { timeout: 10_000 });
    await page.getByTestId("arena-chart-interval").selectOption("60000");
    await expect(page.locator(".v2-chart-footnote")).toContainText("1분 OHLCV");
    await expect(page.locator(".v2-chart-canvas .arena-chart")).toHaveAttribute("data-candle-count", "64");
    await expect(page.locator(".v2-chart-panel")).toBeVisible();
    await expect(page.locator(".v2-instrument-panel")).toBeVisible();
    await expect(page.getByTestId("arena-v2-session-control")).toBeVisible();
    await settle(page);
    await expect.poll(async () => (await measure(page)).pricePaneHeight ?? 0, { timeout: 10_000 }).toBeGreaterThan(0);
    const metrics = await measure(page);
    expect(metrics.horizontalOverflow, `${item.width}x${item.height} horizontal overflow`).toBe(false);
    expect(metrics.scrollY, `${item.width}x${item.height} must start at scroll position zero`).toBe(0);
    if (item.layout === "desktop") {
      await expect(page.locator(".v2-chart-panel")).toBeVisible();
      await expect(page.locator(".v2-instrument-panel")).toBeVisible();
      await expect(page.getByTestId("arena-v2-position")).toBeVisible();
      expect(metrics.modeChip?.width, "desktop session summary remains wide enough to read").toBeGreaterThanOrEqual(140);
      expect(metrics.modeChip?.textOverflow, "desktop session summary text fits its rows").toBe(false);
      expect(metrics.modeChip?.textRight).toBeLessThanOrEqual((metrics.modeChip?.chipRight ?? 0) + 1);
    } else {
      expect(metrics.criticalVisibleAtScrollTop, `${item.width}x${item.height} critical areas`).toEqual(
        Object.fromEntries(Object.keys(metrics.criticalVisibleAtScrollTop as object).map((key) => [key, true])),
      );
    }
    expect(metrics.openPosition, `${item.width}x${item.height} fixture position state`).toBe(item.side ? "true" : "false");
    expect(metrics.close?.height, `${item.width}x${item.height} close target`).toBeGreaterThanOrEqual(48);
    expect(metrics.session?.height, `${item.width}x${item.height} session target`).toBeGreaterThanOrEqual(44);
    expect(metrics.candleCount).toBe("64");
    expect(metrics.candleRenderer).toBe("arena-custom-material");
    if (item.side === "long") {
      await expect.poll(async () => (await measure(page)).markerKinds, { timeout: 5_000 }).toContain("entry-long");
    }
    if (item.side === "short") {
      await expect.poll(async () => (await measure(page)).markerKinds, { timeout: 5_000 }).toContain("entry-short");
    }
    if (item.target != null) expect(metrics.pricePaneHeight, `${item.width}x${item.height} chart price pane`).toBeGreaterThanOrEqual(item.target);
    records.push({ ...item, ...metrics, marketData: "isolated UI fixture; not exchange history", positionData: item.side ? "isolated display-only fixture; no order action" : "idle isolated session" });
    if (["360x568", "390x616", "412x651", "720x900", "720x540", "1366x768"].includes(`${item.width}x${item.height}`)) {
      await page.screenshot({ path: path.join(evidenceRoot, `${item.width}x${item.height}-${item.mode}-${item.side ?? "idle"}.png`), fullPage: false });
    }
    if ((item.width === 390 && item.height === 616 && item.side === "long")
      || (item.width === 412 && item.height === 651 && item.side === "short")) {
      const before = metrics.ambient;
      expect(before, `${item.side} ambient layer should be rendered`).not.toBeNull();
      expect(before?.side).toBe(item.side);
      expect(before?.animationName).toContain("arena-holding-wave");
      expect(before?.animationPlayState).toBe("running");
      expect(Number(before?.opacity)).toBeGreaterThan(0);
      await page.screenshot({ path: path.join(evidenceRoot, `${item.width}x${item.height}-${item.side}-ambient-before.png`), fullPage: false });
      await page.waitForTimeout(1_800);
      const after = await measure(page);
      expect(after.ambient?.transform, `${item.side} ambient transform should move during holding`).not.toBe(before?.transform);
      await page.screenshot({ path: path.join(evidenceRoot, `${item.width}x${item.height}-${item.side}-ambient-after.png`), fullPage: false });
      records.push({ type: "ambient-motion", viewport: `${item.width}x${item.height}`, side: item.side, before, after: after.ambient });
    }
  }

  expect(forbiddenTradeActions, "UI fixture must not submit simulated or real entry/close actions").toEqual([]);
  fs.writeFileSync(path.join(evidenceRoot, "viewport-metrics.json"), `${JSON.stringify(records, null, 2)}\n`);
  await test.info().attach("viewport-metrics.json", { path: path.join(evidenceRoot, "viewport-metrics.json"), contentType: "application/json" });
});
