import fs from "node:fs";
import path from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

const evidenceRoot = process.env.REXTORA_STEP32_EVIDENCE_ROOT
  ? path.resolve(process.env.REXTORA_STEP32_EVIDENCE_ROOT)
  : path.join("/tmp", "rextora-step32-review");

const viewports = [
  { width: 360, height: 568, label: "folded-360x568" },
  { width: 390, height: 616, label: "folded-390x616" },
  { width: 390, height: 844, label: "folded-390x844" },
  { width: 412, height: 651, label: "folded-412x651" },
  { width: 412, height: 850, label: "folded-412x850" },
  { width: 540, height: 720, label: "wide-portrait-540x720" },
  { width: 600, height: 800, label: "wide-portrait-600x800" },
  { width: 720, height: 900, label: "unfolded-720x900" },
  { width: 720, height: 954, label: "unfolded-720x954" },
  { width: 720, height: 540, label: "wide-landscape-720x540" },
  { width: 800, height: 600, label: "wide-landscape-800x600" },
  { width: 900, height: 675, label: "wide-landscape-900x675" },
  { width: 960, height: 720, label: "wide-landscape-960x720" },
  { width: 1366, height: 768, label: "desktop-1366x768" },
] as const;

async function settleLayout(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

function plotTargetFor(label: string) {
  if (label === "folded-360x568") return 180;
  if (label === "folded-390x616") return 220;
  if (label === "folded-412x651") return 250;
  if (["folded-390x844", "folded-412x850", "unfolded-720x900"].includes(label)) return 300;
  if (label === "unfolded-720x954") return 350;
  if (label === "wide-portrait-540x720") return 180;
  if (label === "wide-portrait-600x800") return 200;
  if (label.startsWith("wide-portrait-")) return 300;
  if (label === "wide-landscape-720x540") return 180;
  if (label === "wide-landscape-800x600") return 200;
  if (label === "wide-landscape-900x675") return 260;
  if (label === "wide-landscape-960x720") return 300;
  return 300;
}

async function captureWorkspace(page: Page, label: string, state: "idle" | "long" | "short", isolation: string, evidenceState = state) {
  const viewport = viewports.find((item) => item.label === label)!;
  const compact = viewport.width < 500;
  const targetPlotHeight = plotTargetFor(label);
  const touchLayout = viewport.width < 1200;
  const landscape = viewport.width >= 700 && viewport.width / viewport.height >= 1.08 && viewport.width < 1200;
  const expectedPresentation = viewport.width >= 1200 ? "desktop" : landscape ? "wide-landscape" : viewport.width >= 500 ? "wide-portrait" : "compact-portrait";
  const horizontalGauge = compact || (viewport.width >= 500 && viewport.width < 1200 && !landscape) || (landscape && viewport.height <= 720);
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await expect.poll(() => page.locator(".arena-v2-root").getAttribute("data-presentation")).toBe(expectedPresentation);
  await settleLayout(page);
  await expect.poll(() => page.evaluate(() => {
    const chart = document.querySelector<HTMLElement>(".v2-chart-panel")?.getBoundingClientRect();
    const canvas = document.querySelector<HTMLElement>(".v2-chart-canvas")?.getBoundingClientRect();
    const plot = document.querySelector<HTMLElement>(".arena-plot")?.getBoundingClientRect();
    return chart && canvas && plot ? Math.max(canvas.width - chart.width, plot.width - chart.width) : Infinity;
  })).toBeLessThanOrEqual(1);
  const metrics = await page.evaluate(({ compact, touchLayout, horizontalGauge }) => {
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
    const plotHost = document.querySelector<HTMLElement>(".v2-chart-canvas .arena-plot")?.getBoundingClientRect();
    const chartPaneCanvases = [...document.querySelectorAll<HTMLCanvasElement>(".v2-chart-canvas .arena-plot canvas")]
      .map((canvas) => canvas.getBoundingClientRect())
      .filter((box) => plotHost && Math.abs(box.x - plotHost.x) <= 1 && Math.abs(box.y - plotHost.y) <= 1 && box.width < plotHost.width - 1 && box.height > 0)
      .sort((a, b) => b.height - a.height);
    const candlePane = chartPaneCanvases[0] ?? null;
    const markerBoxes = [...document.querySelectorAll<HTMLElement>(".arena-trade-marker")]
      .filter((marker) => getComputedStyle(marker).display !== "none" && getComputedStyle(marker).visibility !== "hidden")
      .map((marker) => {
        const box = marker.getBoundingClientRect();
        return { kind: marker.className, x: box.x, y: box.y, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
      });
    let markerOverlapCount = 0;
    for (let i = 0; i < markerBoxes.length; i += 1) for (let j = i + 1; j < markerBoxes.length; j += 1) {
      const a = markerBoxes[i]!; const b = markerBoxes[j]!;
      if (Math.min(a.right, b.right) - Math.max(a.x, b.x) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y) > 1) markerOverlapCount += 1;
    }
    const markerOutOfChartCount = markerBoxes.filter((marker) => plotHost && (marker.x < plotHost.x - 1 || marker.right > plotHost.right + 1 || marker.y < plotHost.y - 1 || marker.bottom > plotHost.bottom + 1)).length;
    const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
    const rectsOverlap = (a: ReturnType<typeof rect>, b: ReturnType<typeof rect>) => Boolean(a && b && Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1);
    const boxes = [".arena-v2-header", ".arena-v2-account", ".arena-v2-watchlist", ".v2-chart-panel", ".v2-instrument-panel", ".v2-mobile-position-summary"]
      .map((selector) => ({ selector, box: rect(selector) })).filter((item) => item.box?.display !== "none" && item.box?.visibility !== "hidden");
    let criticalOverlapCount = 0;
    for (let i = 0; i < boxes.length; i += 1) for (let j = i + 1; j < boxes.length; j += 1) {
      if (rectsOverlap(boxes[i]!.box, boxes[j]!.box)) criticalOverlapCount += 1;
    }
    const textSelectors = [
      ".v2-watch-item>strong", ".v2-watch-price", ".v2-watch-change", ".v2-current-price strong",
      ".v2-mobile-observation-state", ".v2-mobile-score-trend", ".v2-mobile-entry-conditions>span>small",
      ".v2-mobile-entry-conditions>span>em", ".v2-mobile-position-primary>strong", ".v2-mobile-position-pnl",
      ".v2-mobile-position-quantity b", ".v2-mobile-position-protection", ".v2-primary-actions .v2-action-copy strong",
      ".arena-v2-mobile-nav button", ".v2-chart-canvas .arena-chart-credit>*",
    ];
    const clippedText = textSelectors.flatMap((selector) => [...document.querySelectorAll<HTMLElement>(selector)])
      .filter((node) => { const style = getComputedStyle(node); return node.clientWidth > 0 && style.display !== "none" && (node.scrollWidth > node.clientWidth + 2 || node.scrollHeight > node.clientHeight + 2); })
      .map((node) => ({ selector: node.className || node.tagName, text: node.textContent?.trim(), client: [node.clientWidth, node.clientHeight], scroll: [node.scrollWidth, node.scrollHeight] }));
    const textFragments = [...document.querySelectorAll<HTMLElement>(".v2-account-hero,.v2-account-metric,.v2-watch-item,.v2-chart-header,.v2-chart-canvas .arena-chart-credit,.v2-chart-footnote,.v2-instrument-panel,.v2-mobile-position-summary>summary,.v2-primary-actions .v2-action,.arena-v2-mobile-nav button")]
      .filter((container) => getComputedStyle(container).display !== "none")
      .flatMap((container) => {
        const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
        const fragments: Array<{ text: string; left: number; right: number; top: number; bottom: number }> = [];
        while (walker.nextNode()) {
          const node = walker.currentNode as Text;
          if (!node.textContent?.trim() || node.parentElement?.closest('[aria-hidden="true"],.v2-visually-hidden,.sr-only')) continue;
          let ancestor = node.parentElement;
          let actuallyVisible = true;
          while (ancestor && container.contains(ancestor)) {
            const style = getComputedStyle(ancestor);
            const hiddenBounds = ancestor.getBoundingClientRect();
            const clippedVisuallyHidden = style.clip !== "auto" && style.clip !== "none";
            if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || clippedVisuallyHidden || (style.position === "absolute" && hiddenBounds.width <= 1 && hiddenBounds.height <= 1)) {
              actuallyVisible = false;
              break;
            }
            if (ancestor instanceof HTMLDetailsElement && !ancestor.open && !node.parentElement?.closest("summary")) {
              actuallyVisible = false;
              break;
            }
            if (ancestor === container) break;
            ancestor = ancestor.parentElement;
          }
          if (!actuallyVisible) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const box of [...range.getClientRects()]) {
            if (box.width > 0 && box.height > 0) fragments.push({ text: node.textContent.trim(), left: box.left, right: box.right, top: box.top, bottom: box.bottom });
          }
        }
        return fragments;
      });
    let rangeOverlapCount = 0;
    const rangeOverlapExamples: string[] = [];
    for (let i = 0; i < textFragments.length; i += 1) for (let j = i + 1; j < textFragments.length; j += 1) {
      const a = textFragments[i]!; const b = textFragments[j]!;
      if (Math.min(a.right,b.right)-Math.max(a.left,b.left) > 1 && Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top) > 1) {
        rangeOverlapCount += 1;
        if (rangeOverlapExamples.length < 8) rangeOverlapExamples.push(`${a.text} / ${b.text} @ ${[a.left, a.top, a.right, a.bottom].map(Math.round).join(",")} · ${[b.left, b.top, b.right, b.bottom].map(Math.round).join(",")}`);
      }
    }
    const continuity = document.querySelector<HTMLElement>("[data-testid='arena-candle-continuity']");
    return {
      viewport: { width: innerWidth, height: innerHeight, visualHeight: Math.round(viewportHeight), scrollY },
      windowViewport: { width: window.innerWidth, height: window.innerHeight },
      visualViewport: window.visualViewport ? { width: Math.round(window.visualViewport.width), height: Math.round(window.visualViewport.height), scale: window.visualViewport.scale, offsetTop: Math.round(window.visualViewport.offsetTop) } : null,
      devicePixelRatio: window.devicePixelRatio,
      screenOrientationType: window.screen.orientation?.type ?? "unavailable",
      document: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
      root: rect(".arena-v2-root"),
      plotAreaBudget: getComputedStyle(document.querySelector<HTMLElement>(".arena-v2-root")!).getPropertyValue("--arena-plot-area-height").trim(),
      presentation: root?.dataset.presentation ?? null,
      header: rect(".arena-v2-header"),
      main: rect(".arena-v2-main"),
      workspaceGrid: (() => { const style = getComputedStyle(document.querySelector(".arena-v2-workspace")!); return { columns: style.gridTemplateColumns, rows: style.gridTemplateRows }; })(),
      workspace: rect(".arena-v2-workspace"),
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
      watchPricesVisible: [...document.querySelectorAll<HTMLElement>(".v2-watch-price")].every((node) => getComputedStyle(node).display !== "none" && node.getBoundingClientRect().width > 0),
      watchChangesVisible: [...document.querySelectorAll<HTMLElement>(".v2-watch-change")].every((node) => getComputedStyle(node).display !== "none" && node.getBoundingClientRect().width > 0),
      symbol: rect(".v2-market-heading h1"),
      price: rect(".v2-current-price strong"),
      currentPriceSymbol: document.querySelector<HTMLElement>("[data-testid='arena-v2-current-price']")?.dataset.symbol ?? "unavailable",
      currentPriceSource: document.querySelector<HTMLElement>("[data-testid='arena-v2-current-price']")?.dataset.source ?? "unavailable",
      chart: rect(".v2-chart-panel"),
      chartParts: Object.fromEntries([".v2-chart-header", ".v2-chart-canvas", ".arena-plot", ".arena-chart-credit", ".v2-chart-footnote", ".arena-protection-price-strip", ".v2-chart-warmup"].map((selector) => [selector, rect(`.v2-chart-panel ${selector}`)])),
      chartFooterGap: (() => {
        const credit = document.querySelector<HTMLElement>(".v2-chart-panel .arena-chart-credit")?.getBoundingClientRect();
        const footnote = document.querySelector<HTMLElement>(".v2-chart-panel .v2-chart-footnote")?.getBoundingClientRect();
        return credit && footnote ? footnote.top - credit.bottom : null;
      })(),
      chartHeaderParts: Object.fromEntries([".v2-market-heading", ".v2-price-change", ".v2-current-price", ".v2-current-price strong", ".v2-price-source", ".v2-price-time", ".v2-chart-interval-control", ".v2-chart-interval-control select"].map((selector) => [selector, rect(`.v2-chart-header ${selector}`)])),
      chartPnlOverlayCount: document.querySelectorAll(".arena-chart-pnl").length,
      chartEventReceiptCount: document.querySelectorAll(".arena-event-receipt").length,
      chartHeaderCollisionCount: (() => {
        const nodes = [".v2-current-price strong", ".v2-price-source", ".v2-chart-interval-control select"].map((selector) => document.querySelector<HTMLElement>(`.v2-chart-header ${selector}`)).filter((node) => node && getComputedStyle(node).display !== "none");
        const boxes = nodes.map((node) => node!.getBoundingClientRect());
        return boxes.flatMap((a, index) => boxes.slice(index + 1).map((b) => Math.min(a.right,b.right)-Math.max(a.left,b.left) > 1 && Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top) > 1)).filter(Boolean).length;
      })(),
      chartCreditText: [...document.querySelectorAll<HTMLElement>(".v2-chart-canvas .arena-chart-credit>*")].map((node) => {
        const box = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return { text: node.textContent?.trim(), x: Math.round(box.x), y: Math.round(box.y), right: Math.round(box.right), bottom: Math.round(box.bottom), display: style.display, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth };
      }),
      chartAttributionLink: (() => {
        const node = document.querySelector<HTMLAnchorElement>(".v2-chart-canvas .arena-chart-library");
        const box = node?.getBoundingClientRect();
        return node ? { href: node.href, text: node.textContent?.trim(), visible: Boolean(box && box.width > 0 && box.height > 0) } : null;
      })(),
      chartCreditGrid: (() => { const node = document.querySelector<HTMLElement>(".v2-chart-canvas .arena-chart-credit"); const style = node ? getComputedStyle(node) : null; return style ? { columns: style.gridTemplateColumns, areas: style.gridTemplateAreas } : null; })(),
      chartFootnoteText: [...document.querySelectorAll<HTMLElement>(".v2-chart-footnote>span")].map((node) => { const box = node.getBoundingClientRect(); const style = getComputedStyle(node); return { text: node.textContent?.trim(), role: node.getAttribute("role"), x: Math.round(box.x), y: Math.round(box.y), right: Math.round(box.right), bottom: Math.round(box.bottom), display: style.display, fontSize: style.fontSize, lineHeight: style.lineHeight, gridColumn: style.gridColumn }; }),
      renderedChartCanvases: document.querySelectorAll(".v2-chart-canvas .arena-plot canvas").length,
      renderedChartCanvasGeometry: [...document.querySelectorAll<HTMLCanvasElement>(".v2-chart-canvas .arena-plot canvas")].map((canvas) => {
        const box = canvas.getBoundingClientRect();
        const cell = canvas.closest("td")?.getBoundingClientRect();
        const parent = canvas.parentElement?.getBoundingClientRect();
        const style = getComputedStyle(canvas);
        return {
          className: canvas.className,
          x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height),
          backingWidth: canvas.width, backingHeight: canvas.height, position: style.position,
          parent: parent ? { x: Math.round(parent.x), y: Math.round(parent.y), width: Math.round(parent.width), height: Math.round(parent.height) } : null,
          tableCell: cell ? { x: Math.round(cell.x), y: Math.round(cell.y), width: Math.round(cell.width), height: Math.round(cell.height) } : null,
        };
      }),
      plot: rect(".v2-chart-canvas .arena-plot"),
      candlePane: candlePane ? { x: Math.round(candlePane.x), y: Math.round(candlePane.y), width: Math.round(candlePane.width), height: Math.round(candlePane.height) } : null,
      timeAxisHeight: plotHost && candlePane ? Math.max(0, Math.round(plotHost.height - candlePane.height)) : null,
      tradeMarkers: markerBoxes,
      markerOverlapCount,
      markerOutOfChartCount,
      gauge: rect(".v2-instrument-panel"),
      gaugeCompact: rect(compact ? "[data-testid='arena-v2-mobile-observation']" : ".v2-instrument-panel"),
      gaugeParts: Object.fromEntries([".v2-panel-heading", ".v2-mobile-observation", ".v2-primary-blocker", ".v2-gate-disclosure", ".v2-instrument-wrap"].map((selector) => [selector, rect(`.v2-instrument-panel ${selector}`)])),
      observationChildren: Object.fromEntries([".v2-mobile-observation-lead", ".v2-mobile-gauge-line", ".v2-mobile-entry-conditions", ".v2-mobile-observation-meta", ".v2-mobile-gate-counts", ".v2-mobile-block-reason", ".v2-mobile-freshness"].map((selector) => [selector, rect(`.v2-mobile-observation ${selector}`)])),
      gaugeInstrument: rect(horizontalGauge ? "[data-testid='arena-v2-horizontal-gauge']" : ".v2-radial"),
      gaugeMarker: rect("[data-testid='arena-v2-mobile-score-marker']"),
      gaugeTrack: rect("[data-testid='arena-v2-horizontal-gauge']"),
      score: rect(horizontalGauge ? "[data-testid='arena-v2-mobile-score']" : "[data-testid='arena-v2-score'] strong"),
      sideConditions: rect(touchLayout ? "[data-testid='arena-v2-side-conditions']" : ".v2-readiness-grid"),
      position: rect(touchLayout ? "[data-testid='arena-v2-mobile-position-summary']" : (document.querySelector(".v2-position-card.is-open") ? ".v2-position-card.is-open" : ".v2-position-card.is-empty")),
      positionArea: rect(".arena-v2-position-grid"),
      positionText: document.querySelector("[data-testid='arena-v2-mobile-position-summary']")?.textContent?.replace(/\s+/g, " ").trim() ?? "",
      accountUnrealizedText: document.querySelector("[data-testid='arena-v2-unrealized']")?.parentElement?.textContent?.replace(/\s+/g, " ").trim() ?? "",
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
      criticalOverlapCount,
      clippedText,
      rangeOverlapCount,
      rangeOverlapExamples,
      continuity: continuity ? { text: continuity.textContent?.replace(/\s+/g, " ").trim(), title: continuity.title, state: continuity.dataset.state } : null,
      thresholdGeometry: (() => {
        const thresholdTexts = [...document.querySelectorAll<SVGTextElement>(".v2-gauge-svg-threshold-value,.v2-gauge-svg-threshold-label")];
        const scoreTexts = [...document.querySelectorAll<HTMLElement>(".v2-instrument-value > .v2-instrument-status,.v2-instrument-value > strong,.v2-instrument-value > small")];
        const boxes = [...thresholdTexts, ...scoreTexts].filter((node) => node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0).map((node) => node.getBoundingClientRect());
        const overlaps = (a: DOMRect, b: DOMRect) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
        return { visible: boxes.length, collisionCount: boxes.filter((a, index) => boxes.slice(index + 1).some((b) => overlaps(a, b))).length };
      })(),
    };
  }, { compact, touchLayout, horizontalGauge });
  const sessionResponse = await page.request.get(`/api/rextora/scalp-arena?mode=virtual&isolation=${encodeURIComponent(isolation)}`);
  expect(sessionResponse.ok()).toBe(true);
  const sessionBody = await sessionResponse.json() as { data?: { view?: { session?: { id?: string; selectedSymbol?: string; positions?: Array<{ side?: string }>; fixture?: string | null; practice?: { syntheticScenario?: string }; quotes?: Record<string, { symbol?: string; price?: number | null }>; candles?: Record<string, Array<{ time?: number; open?: number; high?: number; low?: number; close?: number }>> } } } };
  const session = sessionBody.data?.view?.session;
  const candleHistoryCount = session?.candles?.[session.selectedSymbol ?? ""]?.length ?? 0;
  const selectedQuote = session?.quotes?.[session.selectedSymbol ?? ""];
  const selectedCandles = session?.candles?.[session.selectedSymbol ?? ""] ?? [];
  const selectedCandleClose = selectedCandles.at(-1)?.close;
  const candleDirectionMix = {
    rising: selectedCandles.filter((candle) => Number.isFinite(candle.open) && Number.isFinite(candle.close) && candle.close! > candle.open!).length,
    falling: selectedCandles.filter((candle) => Number.isFinite(candle.open) && Number.isFinite(candle.close) && candle.close! < candle.open!).length,
    flat: selectedCandles.filter((candle) => candle.open === candle.close).length,
  };
  const screenshotPath = path.join(evidenceRoot, `${evidenceState}-${label}.png`);
  const screenshot = await page.screenshot({ path: screenshotPath, fullPage: false });
  const captured = {
    ...metrics,
    screenshot: { path: screenshotPath, type: "viewport", pixelWidth: screenshot.readUInt32BE(16), pixelHeight: screenshot.readUInt32BE(20), deviceScaleFactor: metrics.devicePixelRatio },
    marketDataSource: "isolated synthetic virtual scenario; not exchange data",
    syntheticScenario: session?.practice?.syntheticScenario ?? null,
    positionState: state,
    candleHistoryCount,
    candleDirectionMix,
    isolatedSessionFixture: session?.fixture ?? null,
    plotSpaceBudget: {
      requiredTarget: targetPlotHeight,
      actualPlot: metrics.candlePane?.height ?? 0,
      measuredPlotArea: metrics.plotAreaBudget,
      measuredTimeAxis: metrics.timeAxisHeight,
      targetAchieved: (metrics.candlePane?.height ?? 0) >= targetPlotHeight,
      paneDeficit: Math.max(0, targetPlotHeight - (metrics.candlePane?.height ?? 0)),
      constraint: (metrics.candlePane?.height ?? 0) < targetPlotHeight
        ? "가격 캔들 창의 실제 픽셀 높이가 목표에 미달합니다. 예산과 시간축은 별도로 기록하며 미달을 통과 처리하지 않습니다."
        : null,
    },
    sessionId: session?.id,
    selectedSymbol: session?.selectedSymbol,
    selectedQuote: selectedQuote ? { symbol: selectedQuote.symbol, price: selectedQuote.price } : null,
    selectedCandleClose,
  };
  if (["folded-360x568", "unfolded-720x900", "wide-landscape-960x720"].includes(label)) {
    const mode = label.startsWith("folded") ? "compact-portrait" : label.startsWith("unfolded") ? "wide-portrait" : "wide-landscape";
    for (const [name, selector] of [["chart-header", ".v2-chart-header"], ["chart-plot-annotations", ".arena-plot"], ["chart-footer-attribution", ".arena-chart-credit"], ["chart-footer-status", ".v2-chart-footnote"], ["gauge", ".v2-instrument-panel"], ["position", ".v2-mobile-position-summary"], ["watchlist", ".arena-v2-watchlist"], ["trading-dock", "[data-testid='arena-v2-mobile-actionbar']"], ["bottom-navigation", "[data-testid='arena-v2-bottom-nav']"]] as const) {
      const target = page.locator(selector);
      if (await target.isVisible()) await target.screenshot({ path: path.join(evidenceRoot, `${evidenceState}-${mode}-${name}.png`) });
    }
    const plot = metrics.plot;
    if (plot && plot.width >= 90 && plot.height >= 55) {
      for (const [name, clip] of [["price-axis", { x: Math.max(0, plot.x + plot.width - 82), y: plot.y, width: Math.min(82, plot.width), height: plot.height }], ["left-time-axis", { x: plot.x, y: Math.max(0, plot.y + plot.height - 46), width: Math.min(190, plot.width), height: Math.min(46, plot.height) }]] as const) {
        await page.screenshot({ path: path.join(evidenceRoot, `${state}-${mode}-${name}.png`), fullPage: false, clip: { x: Math.round(clip.x), y: Math.round(clip.y), width: Math.round(clip.width), height: Math.round(clip.height) } });
      }
    }
  }
  fs.writeFileSync(path.join(evidenceRoot, `${evidenceState}-${label}.json`), JSON.stringify(captured, null, 2) + "\n");
  expect(session?.id).toBeTruthy();
  expect(metrics.interval, `${label} isolated chart uses 1m history`).toBe("60000");
  expect(candleHistoryCount, `${label} isolated virtual OHLCV history`).toBeGreaterThanOrEqual(20);
  expect(metrics.renderedChartCanvases, `${label} chart rendered to canvas`).toBeGreaterThan(0);
  expect(metrics.currentPriceSymbol, `${label} chart header price belongs to selected session symbol`).toBe(session?.selectedSymbol);
  expect(metrics.document.width, JSON.stringify(metrics)).toBeLessThanOrEqual(viewport.width + 1);
  expect(metrics.gauge?.display, `${label} gauge display`).not.toBe("none");
  expect(metrics.gaugeInstrument?.height ?? 0, `${label} horizontal gauge`).toBeGreaterThan(0);
  expect(metrics.presentation, label).toBe(expectedPresentation);
  expect(metrics.chartPnlOverlayCount, `${label} unrealized PnL does not obscure candles`).toBe(0);
  expect(metrics.chartAttributionLink, `${label} required TradingView chart attribution is visible`).toMatchObject({ href: "https://www.tradingview.com/", text: "Lightweight Charts", visible: true });
  expect(metrics.chartEventReceiptCount, `${label} execution receipt is not anchored over price/marker labels`).toBe(0);
  expect(metrics.markerOverlapCount, `${label} execution markers do not overlap`).toBe(0);
  expect(metrics.markerOutOfChartCount, `${label} execution markers stay inside the chart clipping boundary`).toBe(0);
  expect(metrics.chartHeaderCollisionCount, `${label} current price/source/timeframe occupy separate header space`).toBe(0);
  const credit = metrics.chartParts[".arena-chart-credit"];
  const footnote = metrics.chartParts[".v2-chart-footnote"];
  expect(metrics.chartFooterGap ?? -Infinity, `${label} exact chart attribution/status separation`).toBeGreaterThanOrEqual(-0.5);
  expect(credit?.top ?? Infinity, `${label} attribution remains inside chart panel`).toBeGreaterThanOrEqual((metrics.chart?.top ?? 0) - 1);
  expect(credit?.bottom ?? Infinity, `${label} attribution remains inside chart panel`).toBeLessThanOrEqual((metrics.chart?.bottom ?? 0) + 1);
  expect(footnote?.bottom ?? Infinity, `${label} status footer remains inside chart panel`).toBeLessThanOrEqual((metrics.chart?.bottom ?? 0) + 1);
  const protectionStrip = metrics.chartParts[".arena-protection-price-strip"];
  if (protectionStrip && protectionStrip.display !== "none") {
    expect(protectionStrip?.top ?? Infinity, `${label} protection-price row follows chart attribution`).toBeGreaterThanOrEqual((credit?.bottom ?? 0) - 1);
    expect(protectionStrip?.bottom ?? Infinity, `${label} protection-price row precedes chart status`).toBeLessThanOrEqual((footnote?.top ?? Infinity) + 1);
  }
  if (compact) {
    expect(Math.abs((metrics.chart?.x ?? 0) - (metrics.workspace?.x ?? 0)), `${label} portrait chart starts at workspace edge`).toBeLessThanOrEqual(1);
    expect(Math.abs((metrics.chart?.width ?? 0) - (metrics.workspace?.width ?? 0)), `${label} portrait chart fills workspace width`).toBeLessThanOrEqual(2);
    expect(metrics.gauge?.top ?? 0, `${label} compact observation follows chart`).toBeGreaterThanOrEqual((metrics.chart?.bottom ?? 0) - 1);
    expect(metrics.position?.top ?? 0, `${label} compact position follows observation`).toBeGreaterThanOrEqual((metrics.gauge?.bottom ?? 0) - 1);
  }
  if (metrics.gaugeMarker?.display !== "none" && metrics.gaugeMarker?.width) {
    expect(metrics.gaugeMarker.x, `${label} gauge marker remains in its track`).toBeGreaterThanOrEqual((metrics.gaugeTrack?.x ?? 0) - 1);
    expect(metrics.gaugeMarker.x + metrics.gaugeMarker.width, `${label} gauge marker remains inside track endpoint`).toBeLessThanOrEqual((metrics.gaugeTrack?.x ?? 0) + (metrics.gaugeTrack?.width ?? 0) + 1);
  }
  expect(metrics.criticalOverlapCount, `${label} critical panel collision: ${JSON.stringify(metrics)}`).toBe(0);
  expect(metrics.clippedText, `${label} clipped important text: ${JSON.stringify(metrics.clippedText)}`).toEqual([]);
  expect(metrics.rangeOverlapCount, `${label} DOM Range text overlaps: ${JSON.stringify(metrics.rangeOverlapExamples)}`).toBe(0);
  expect(metrics.thresholdGeometry.collisionCount, `${label} radial threshold/score labels`).toBe(0);
  const observationMeta = metrics.observationChildren[".v2-mobile-observation-meta"];
  if (observationMeta?.display !== "none") expect(observationMeta?.bottom ?? Infinity, `${label} counts, blocker, and freshness stay inside observation panel`).toBeLessThanOrEqual((metrics.gauge?.bottom ?? 0) - 1);
  expect(metrics.chartParts[".v2-chart-header"]?.bottom ?? 0, `${label} chart header remains above plot`).toBeLessThanOrEqual(metrics.plot?.top ?? -1);
  expect(metrics.plot?.bottom ?? Infinity, `${label} candle plot remains inside chart panel`).toBeLessThanOrEqual((metrics.chart?.bottom ?? 0) - 8);
  expect(credit?.display, `${label} chart attribution visible`).not.toBe("none");
  expect(metrics.chartCreditText.every((item) => item.display === "none" || (item.x >= (credit?.x ?? 0) && item.right <= (credit?.x ?? 0) + (credit?.width ?? 0) + 1 && item.y >= (credit?.y ?? 0) && item.bottom <= (credit?.y ?? 0) + (credit?.height ?? 0) + 1)), `${label} chart attribution fits its footer: ${JSON.stringify({ credit, texts: metrics.chartCreditText })}`).toBe(true);
  if (touchLayout) expect(metrics.positionArea?.height ?? 0, `${label} duplicate desktop position/protection cards are hidden`).toBe(0);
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
    expect(metrics.watchManage?.width ?? 0, `${label} additional symbol management remains accessible`).toBeGreaterThanOrEqual(48);
    await expect(page.getByRole("button", { name: "종목 관리" })).toBeVisible();
    expect(metrics.watchStrip.scrollWidth).toBeLessThanOrEqual(metrics.watchStrip.width + 1);
    expect(metrics.bottomNav?.height ?? 0).toBeGreaterThanOrEqual(48);
    await expect(page.locator("[data-testid='arena-v2-bottom-nav'] button")).toHaveCount(4);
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
  if (compact) {
    expect(metrics.watchPricesVisible, `${label} watch prices are restored`).toBe(true);
    expect(metrics.watchChangesVisible, `${label} watch changes are restored`).toBe(true);
  }
  if (state === "long" || state === "short") {
    expect(session?.positions?.some((item) => item.side === state)).toBe(true);
    if (touchLayout) {
      expect(metrics.positionText).toContain(state === "long" ? "롱" : "숏");
      expect(metrics.accountUnrealizedText).toContain("미실현");
      expect(metrics.positionText).not.toContain("미실현");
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

test("STEP 32 authenticated isolated Arena: compact/wide/landscape workspace, position, gauge, and state preservation", async ({ browser, baseURL }, info) => {
  test.setTimeout(360_000);
  fs.mkdirSync(evidenceRoot, { recursive: true });
  const videoRoot = info.outputPath("step32-layout-and-motion-video");
  fs.mkdirSync(videoRoot, { recursive: true });
  const context: BrowserContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
    reducedMotion: "no-preference",
    recordVideo: { dir: videoRoot, size: { width: 390, height: 844 } },
  });
  const page = await context.newPage();
  const isolation = `step32-${crypto.randomUUID().replaceAll("-", "").slice(0, 18)}`;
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
    await page.getByLabel("시장 시나리오", { exact: true }).selectOption("mixed");
    await page.getByRole("button", { name: "격리 내부 시험만 허용" }).click();
    await expect(page.getByTestId("arena-v2-ready")).toBeVisible();
    await expect(page.getByTestId("arena-v2-mobile-observation")).toBeVisible();
    await expect(page.getByTestId("arena-v2-horizontal-gauge")).toBeVisible();
    await expect(page.getByTestId("arena-v2-side-conditions")).toContainText("롱");
    await expect(page.getByTestId("arena-v2-side-conditions")).toContainText("숏");
    await expect(page.locator("[data-testid='arena-v2-actions'] [data-action='close']")).toBeVisible();
    // Use a plausible SOL price magnitude for the isolated visual fixture. The
    // dedicated execution fixtures remain synthetic and are never exchange data.
    await page.locator(".v2-watch-item").filter({ hasText: /^SOL/ }).click();
    // Explicitly use isolated virtual session OHLCV history, not the empty 5s event warm-up.
    await page.getByTestId("arena-chart-interval").selectOption("60000");
    await expect(page.locator(".v2-chart-footnote")).toContainText("1분 OHLCV");
    const initial = await captureWorkspace(page, "folded-390x844", "idle", isolation);
    expect(initial.candleDirectionMix.rising, "isolated chart fixture contains rising candles").toBeGreaterThanOrEqual(3);
    expect(initial.candleDirectionMix.falling, "isolated chart fixture contains falling candles").toBeGreaterThanOrEqual(3);
    expect(initial.isolatedSessionFixture, "screenshot captures the scenario market instead of a straight-line trade fixture").toBeNull();
    for (const item of viewports.filter((viewport) => viewport.label !== "folded-390x844")) {
      const captured = await captureWorkspace(page, item.label, "idle", isolation);
      layouts.push(captured);
    }
    // Same-width height changes exercise the visualViewport resize path without
    // remounting session, symbol, or gameplay state.
    const dynamicHeightShort = await captureWorkspace(page, "folded-390x616", "idle", isolation, "dynamic-height-short");
    const dynamicHeightTall = await captureWorkspace(page, "folded-390x844", "idle", isolation, "dynamic-height-restored");
    expect(dynamicHeightShort.viewport.height).toBe(616);
    expect(dynamicHeightTall.viewport.height).toBe(844);
    expect(dynamicHeightShort.sessionId).toBe(initial.sessionId);
    expect(dynamicHeightTall.sessionId).toBe(initial.sessionId);
    expect(dynamicHeightShort.selectedSymbol).toBe(initial.selectedSymbol);
    expect(dynamicHeightTall.selectedSymbol).toBe(initial.selectedSymbol);
    expect(dynamicHeightShort.gameplay).toBe(initial.gameplay);
    expect(dynamicHeightTall.gameplay).toBe(initial.gameplay);
    layouts.push(initial);

    await page.setViewportSize({ width: 1366, height: 768 });
    await expect(page.getByTestId("arena-v2-fixtures")).toBeVisible();
    await setEffectLevel(page, "풍부");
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
    expect(layouts).toHaveLength(42);
    for (const evidence of layouts) {
      const mix = evidence.candleDirectionMix as { rising: number; falling: number };
      expect(mix.rising, `${String(evidence.positionState)} ${String(evidence.screenshot && (evidence.screenshot as { path: string }).path)} rising candle fixture`).toBeGreaterThanOrEqual(3);
      expect(mix.falling, `${String(evidence.positionState)} ${String(evidence.screenshot && (evidence.screenshot as { path: string }).path)} falling candle fixture`).toBeGreaterThanOrEqual(3);
      expect(evidence.isolatedSessionFixture, "main review images must use mixed isolated scenario history, not a trade fixture's straight line").toBeNull();
    }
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
    const finalSession = await captureWorkspace(page, "folded-390x844", "long", isolation, "final-restored-long");
    expect(finalSession.sessionId).toBe(initial.sessionId);
    expect(finalSession.selectedSymbol).toBe(initial.selectedSymbol);
    expect(layouts.every((item) => item.sessionId === initial.sessionId && item.selectedSymbol === initial.selectedSymbol), "viewport changes preserve session and selected symbol").toBe(true);
    expect(outboundRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
    fs.writeFileSync(path.join(evidenceRoot, "step32-metrics.json"), JSON.stringify({ viewports: layouts, ambient: ambientEvidence, frameTiming: { longRich: timing, shortNormal: shortTiming }, externalRequests: outboundRequests, pageErrors }, null, 2) + "\n");
    console.log("STEP32_ACCEPTANCE " + JSON.stringify({ layouts: layouts.length, ambientEvidence, frameTiming: { longRich: timing, shortNormal: shortTiming }, externalRequests: outboundRequests.length, pageErrors }));
    for (const evidence of layouts) {
      const plotBudget = evidence.plotSpaceBudget as { requiredTarget: number; actualPlot: number; paneDeficit: number };
      const file = evidence.screenshot as { path: string };
      expect(plotBudget.actualPlot, `${file.path} actual candlestick price pane must reach the explicit ${plotBudget.requiredTarget}px target; time-axis height is excluded and a smaller available budget is not a pass`).toBeGreaterThanOrEqual(plotBudget.requiredTarget);
    }
  } finally {
    const video = page.video();
    await context.close();
    if (video) {
      const videoPath = await video.path();
      fs.copyFileSync(videoPath, path.join(evidenceRoot, "step32-layout-and-ambient-review.webm"));
      console.log("STEP32_VIDEO " + path.join(evidenceRoot, "step32-layout-and-ambient-review.webm"));
    }
  }
});

test("STEP 32 isolated condition-based neutral observation shows one concise blocking reason", async ({ browser, baseURL }, info) => {
  test.setTimeout(90_000);
  fs.mkdirSync(evidenceRoot, { recursive: true });
  const context: BrowserContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  const isolation = `step32-gate-${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`;
  try {
    await loginAsE2eCeo(page, baseURL);
    await page.goto(`/scalp-arena?market=virtual&isolation=${encodeURIComponent(isolation)}&lab=1`);
    await expect(page.getByTestId("arena-v2-start")).toBeVisible();
    const gameplaySelect = page.getByLabel("매매 방식", { exact: true });
    await expect(gameplaySelect).toBeVisible();
    await expect(gameplaySelect).toBeEnabled();
    await gameplaySelect.selectOption("condition_based");
    await expect(gameplaySelect).toHaveValue("condition_based");
    await expect(page.getByTestId("arena-active-modes")).toContainText("조건 기반 매매");
    const scenarioSelect = page.getByLabel("시장 시나리오", { exact: true });
    await expect(scenarioSelect).toBeVisible();
    await scenarioSelect.selectOption("range");
    await page.getByRole("button", { name: "격리 내부 시험만 허용" }).click();
    await expect(page.getByTestId("arena-v2-ready")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-gameplay", "condition_based");
    await page.getByTestId("arena-chart-interval").selectOption("60000");
    const reason = page.getByTestId("arena-v2-mobile-block-reason");
    await expect(reason).toBeVisible();
    await expect(reason).toContainText("차단 ·");
    await expect(reason).not.toHaveText(/^차단 ·\s*$/);
    await expect(page.getByTestId("arena-v2-horizontal-gauge")).toBeVisible();
    await expect(page.getByTestId("arena-v2-mobile-observation-state")).toContainText("중립 관측");
    const screenshotPath = path.join(evidenceRoot, "condition-blocked-neutral-390x844.png");
    await page.screenshot({ path: screenshotPath, fullPage: false });
    const stateEvidence = await page.evaluate(() => {
      const chart = document.querySelector<HTMLElement>(".arena-v2-root .arena-plot")?.getBoundingClientRect();
      const pane = [...document.querySelectorAll<HTMLCanvasElement>(".arena-v2-root .arena-plot canvas")]
        .map((canvas) => canvas.getBoundingClientRect())
        .filter((box) => chart && Math.abs(box.x - chart.x) <= 1 && Math.abs(box.y - chart.y) <= 1 && box.width < chart.width - 1 && box.height > 0)
        .sort((a, b) => b.height - a.height)[0];
      const price = document.querySelector<HTMLElement>("[data-testid='arena-v2-current-price']");
      return {
        cssViewport: { width: innerWidth, height: innerHeight },
        visualViewport: { width: Math.round(visualViewport?.width ?? innerWidth), height: Math.round(visualViewport?.height ?? innerHeight), scale: visualViewport?.scale ?? 1 },
        deviceScaleFactor: devicePixelRatio,
        presentationMode: document.querySelector<HTMLElement>(".arena-v2-root")?.dataset.presentation,
        positionState: document.querySelector<HTMLElement>(".arena-v2-root")?.dataset.openPosition === "true" ? "open" : "idle",
        marketDataSource: "isolated synthetic virtual scenario; not exchange data",
        candlePaneHeightExcludingAxes: Math.round(pane?.height ?? 0),
      };
    });
    const completeStateEvidence = { ...stateEvidence, screenshotPath };
    fs.writeFileSync(path.join(evidenceRoot, "condition-blocked-neutral-390x844.json"), JSON.stringify(completeStateEvidence, null, 2) + "\n");
    const blockerCount = await page.getByTestId("arena-v2-mobile-block-reason").count();
    expect(blockerCount).toBe(1);
    expect(await page.locator(".arena-v2-root").getAttribute("data-open-position")).toBe("false");
    console.log("STEP32_BLOCKED_NEUTRAL " + JSON.stringify({ ...completeStateEvidence, reason: await reason.innerText() }));
  } finally {
    await context.close();
  }
  void info;
});
