import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

const evidenceRoot = process.env.REXTORA_STEP22A_EVIDENCE_ROOT
  ? path.resolve(process.env.REXTORA_STEP22A_EVIDENCE_ROOT)
  : path.join(process.cwd(), "data/rextora/scalp-arena-research/reports/step22-screenshots");
const motionRoot = process.env.REXTORA_STEP22A_MOTION_ROOT
  ? path.resolve(process.env.REXTORA_STEP22A_MOTION_ROOT)
  : path.join(process.cwd(), "data/rextora/scalp-arena-research/reports/step22-motion");
test.use({ video: "on" });

async function capture(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible();
  await expect.poll(async () => Number(await page.locator(".v2-chart-canvas [data-candle-count]").getAttribute("data-candle-count"))).toBeGreaterThan(0);
  await page.waitForTimeout(100);
  const measurements = await page.evaluate(() => {
    const rect = (selector: string) => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const box = node.getBoundingClientRect();
      return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
    };
    const root = document.querySelector(".arena-v2-root");
    const samples = {
      brand: ".arena-v2-brand-copy strong", navigation: ".arena-v2-primary-nav button",
      equity: ".v2-account-primary>strong", sessionPnl: ".v2-account-metric:nth-child(2)>strong",
      unrealizedPnl: ".v2-account-metric:nth-child(3)>strong", closedCount: ".v2-account-metric:nth-child(4)>strong",
      symbol: ".v2-watch-item>strong", watchPrice: ".v2-watch-price", watchChange: ".v2-watch-change",
      price: ".v2-current-price strong", heading: ".v2-panel-heading h2", score: ".v2-instrument-value strong",
      blocker: ".v2-primary-blocker>strong", settingLabel: ".v2-order-essentials .v2-data-row>span",
      settingValue: ".v2-order-essentials .v2-data-row>strong", action: ".v2-action-copy strong",
      mobileAction: ".v2-primary-actions .v2-action-copy strong", protectionValue: ".v2-protection-state>strong", warning: ".v2-unvalidated-note",
    };
    const proportions = Object.fromEntries(Object.entries(samples).map(([key, selector]) => {
      const node = document.querySelector(selector);
      if (!node) return [key, null];
      const style = getComputedStyle(node);
      return [key, { size: Number.parseFloat(style.fontSize), weight: style.fontWeight, lineHeight: style.lineHeight, color: style.color, rect: rect(selector) }];
    }));
    const visibleTinyText = [...(root?.querySelectorAll("*") ?? [])].flatMap((node) => {
      if (!node.getClientRects().length || node.closest(".v2-lab-controls") || ![...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && /[\p{L}\p{N}]/u.test(child.textContent ?? ""))) return [];
      const size = Number.parseFloat(getComputedStyle(node).fontSize);
      return size < 11 && !node.closest(".v2-visually-hidden") ? [{ text: node.textContent?.trim().slice(0, 80), size, className: String(node.className) }] : [];
    });
    return {
      viewport: { width: innerWidth, height: innerHeight },
      document: { width: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth, height: document.documentElement.scrollHeight },
      chart: rect(".v2-chart-canvas"),
      plot: rect(".v2-chart-canvas .arena-plot"),
      chartCanvases: [...document.querySelectorAll(".v2-chart-canvas canvas")].map((node) => Math.round(node.getBoundingClientRect().height)),
      workspacePanelBottomDifference: (() => {
        const panels = [...document.querySelectorAll(".arena-v2-workspace > .v2-panel")].map((node) => node.getBoundingClientRect().bottom);
        return panels.length === 3 ? Math.round(Math.max(...panels) - Math.min(...panels)) : null;
      })(),
      hud: rect("[data-testid='arena-v2-hud']"),
      instrument: rect(".v2-instrument-wrap"),
      chartPanel: rect(".v2-chart-panel"),
      orderPanel: rect(".v2-order-panel"),
      emptyPosition: rect(".v2-position-card.is-empty"),
      positionContent: rect(".v2-position-card.is-empty .v2-position-empty"),
      positionCube: rect(".v2-position-card.is-empty .v2-empty-cube .arena-art"),
      protectionPanel: rect("[data-testid='arena-v2-protection']"),
      positionProtectionBottomDifference: (() => {
        const position = document.querySelector(".v2-position-card.is-empty")?.getBoundingClientRect();
        const protection = document.querySelector("[data-testid='arena-v2-protection']")?.getBoundingClientRect();
        return position && protection ? Math.round(Math.abs(position.bottom - protection.bottom)) : null;
      })(),
      protectionCards: [...document.querySelectorAll(".v2-protection-state")].map((node) => {
        const box = node.getBoundingClientRect();
        return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
      }),
      proportions,
      visibleTinyText,
      scale: { dpr: devicePixelRatio, visualViewport: visualViewport?.scale ?? null, zoom: getComputedStyle(root ?? document.body).zoom },
      spacing: Object.fromEntries([".arena-v2-workspace", ".v2-instrument-panel", ".v2-order-panel", ".v2-watch-item"].map((selector) => {
        const style = getComputedStyle(document.querySelector(selector) ?? document.body);
        return [selector, { padding: style.padding, gap: style.gap }];
      })),
      nav: rect("[data-testid='arena-v2-bottom-nav']"),
      mobileAction: rect("[data-testid='arena-v2-mobile-actionbar']"),
      mobileActionPosition: getComputedStyle(document.querySelector(".arena-v2-mobile-actionbar") ?? document.body).position,
      mobileActionButtons: [...document.querySelectorAll("[data-testid='arena-v2-mobile-actionbar'] button")].map((node) => Math.round(node.getBoundingClientRect().height)),
      position: rect("[data-testid='arena-v2-position']"),
      desktopClose: rect("[data-testid='arena-v2-actions'] [data-action='close']"),
      watchlist: {
        items: document.querySelectorAll("[data-testid='arena-v2-watchlist'] .v2-watch-item").length,
        scrollWidth: document.querySelector("[data-testid='arena-v2-watchlist'] .v2-watch-strip")?.scrollWidth ?? 0,
        clientWidth: document.querySelector("[data-testid='arena-v2-watchlist'] .v2-watch-strip")?.clientWidth ?? 0,
        cards: [...document.querySelectorAll("[data-testid='arena-v2-watchlist'] .v2-watch-item")].map((node) => {
          const item = node as HTMLElement;
          const box = item.getBoundingClientRect();
          const content = [...item.children].map((child) => {
            const childBox = child.getBoundingClientRect();
            return { left: Math.round(childBox.left), right: Math.round(childBox.right), top: Math.round(childBox.top), bottom: Math.round(childBox.bottom) };
          });
          const textOverflow = [...item.children].some((child) => {
            const range = document.createRange();
            range.selectNodeContents(child);
            return range.getBoundingClientRect().right > box.right - 2;
          });
          return { left: Math.round(box.left), right: Math.round(box.right), width: Math.round(box.width), grid: getComputedStyle(item).gridTemplateColumns, flex: getComputedStyle(item).flex, content, textOverflow };
        }),
      },
      font: getComputedStyle(root ?? document.body).fontFamily,
      fontFaces: [...document.fonts].map((font) => ({ family: font.family, status: font.status })),
      fontResources: performance.getEntriesByType("resource").map((entry) => entry.name).filter((name) => /\.(woff2?|ttf|otf)(?:\?|$)/i.test(name)),
      typography: {
        brand: getComputedStyle(document.querySelector(".arena-v2-brand-copy strong") ?? document.body).fontSize,
        accountEquity: getComputedStyle(document.querySelector(".v2-account-primary>strong") ?? document.body).fontSize,
        marketPrice: getComputedStyle(document.querySelector(".v2-current-price strong") ?? document.body).fontSize,
        panelTitle: getComputedStyle(document.querySelector(".v2-panel-heading h2") ?? document.body).fontSize,
        body: getComputedStyle(document.querySelector(".v2-data-row>span") ?? document.body).fontSize,
        secondary: getComputedStyle(document.querySelector(".v2-eyebrow") ?? document.body).fontSize,
        action: getComputedStyle(document.querySelector(".v2-action-copy strong") ?? document.body).fontSize,
      },
      performance: {
        longTaskCount: performance.getEntriesByType("longtask").length,
        longTaskMs: performance.getEntriesByType("longtask").reduce((total, entry) => total + entry.duration, 0),
        memoryUsedBytes: (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize ?? null,
      },
      actionHeights: [...document.querySelectorAll("[data-testid='arena-v2-actions'] button")].map((node) => Math.round(node.getBoundingClientRect().height)),
      artwork: [...document.querySelectorAll("[data-arena-art] img")].map((node) => {
        const image = node as HTMLImageElement;
        return { name: image.parentElement?.getAttribute("data-arena-art"), src: image.getAttribute("src"), loaded: image.complete && image.naturalWidth === 512 };
      }),
    };
  });
  expect(measurements.document.width, JSON.stringify(measurements)).toBeLessThanOrEqual(width + 1);
  expect(measurements.chart?.height ?? 0, width + "x" + height + " chart").toBeGreaterThanOrEqual(width <= 680 ? 120 : 200);
  expect(measurements.plot?.height ?? 0, width + "x" + height + " chart plot").toBeGreaterThanOrEqual(width <= 680 ? 100 : 140);
  expect(measurements.scale).toEqual({ dpr: 1, visualViewport: 1, zoom: "1" });
  expect(measurements.protectionCards).toHaveLength(4);
  if (width >= 1280) {
    expect(measurements.workspacePanelBottomDifference, width + "x" + height + " workspace panels").toBeLessThanOrEqual(2);
    expect(measurements.positionProtectionBottomDifference, width + "x" + height + " lower cards").toBeLessThanOrEqual(2);
    expect(measurements.emptyPosition?.height).toBeGreaterThanOrEqual(100);
    expect(measurements.emptyPosition?.height).toBeLessThanOrEqual(280);
    expect(measurements.positionContent?.height).toBeLessThanOrEqual(72);
    expect(measurements.positionCube?.width).toBeLessThanOrEqual(58);
    expect(measurements.proportions.navigation?.size).toBe(15);
    expect(measurements.proportions.equity?.size).toBeGreaterThanOrEqual(32);
    expect(measurements.proportions.sessionPnl?.size).toBe(24);
    expect(measurements.proportions.watchPrice?.size).toBe(17);
    expect(measurements.proportions.settingLabel?.size).toBe(14);
    expect(measurements.proportions.settingValue?.size).toBe(15);
    expect(measurements.proportions.action?.size).toBe(16);
    expect(measurements.actionHeights.every((value) => value >= 56)).toBe(true);
    const widths = [measurements.chartPanel?.width ?? 0, measurements.hud?.width ?? 0, measurements.orderPanel?.width ?? 0];
    expect(widths[0]! / widths.reduce((sum, value) => sum + value, 0)).toBeGreaterThanOrEqual(0.51);
    expect(new Set(measurements.protectionCards.map((item) => item.y)).size).toBe(1);
  }
  expect(Math.max(...measurements.chartCanvases, 0), width + "x" + height + " rendered canvas").toBeGreaterThanOrEqual(width <= 680 ? 100 : 140);
  expect(measurements.artwork.every((item) => item.loaded), JSON.stringify(measurements.artwork)).toBe(true);
  expect(measurements.watchlist.items).toBe(8);
  if (width >= 1201) expect(measurements.watchlist.scrollWidth).toBeLessThanOrEqual(measurements.watchlist.clientWidth + 1);
  for (const card of measurements.watchlist.cards) {
    expect(card.textOverflow, JSON.stringify(card)).toBe(false);
    const content = card.content;
    for (let i = 0; i < content.length; i++) for (let j = i + 1; j < content.length; j++) {
      const overlapsX = content[i]!.left < content[j]!.right && content[j]!.left < content[i]!.right;
      const overlapsY = content[i]!.top < content[j]!.bottom && content[j]!.top < content[i]!.bottom;
      expect(overlapsX && overlapsY, JSON.stringify({ card, first: content[i], second: content[j] })).toBe(false);
    }
  }
  if (width <= 680) expect(measurements.watchlist.scrollWidth).toBeGreaterThan(measurements.watchlist.clientWidth);
  if (width <= 390) {
    expect(measurements.nav?.height ?? 0).toBeGreaterThanOrEqual(48);
    expect(measurements.actionHeights.every((value) => value >= 44)).toBe(true);
  }
  if (width <= 680) {
    expect(measurements.plot?.height).toBeGreaterThanOrEqual(100);
    expect(measurements.proportions.equity?.size).toBeGreaterThanOrEqual(16);
    expect(measurements.proportions.equity?.size).toBeLessThanOrEqual(21);
    expect(measurements.proportions.price?.size).toBeGreaterThanOrEqual(22);
    expect(measurements.proportions.price?.size).toBeLessThanOrEqual(26);
    expect(measurements.proportions.mobileAction?.size).toBeGreaterThanOrEqual(14);
    expect(measurements.protectionCards).toHaveLength(4);
    expect(measurements.mobileAction?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(measurements.mobileActionButtons.length).toBeGreaterThan(0);
    expect(measurements.mobileActionButtons.every((value) => value >= 48)).toBe(true);
    const actionEnd = (measurements.mobileAction?.y ?? 0) + (measurements.mobileAction?.height ?? 0);
    expect((measurements.chart?.y ?? 0) + (measurements.chart?.height ?? 0)).toBeLessThanOrEqual(measurements.mobileAction?.y ?? 0);
    if (measurements.mobileActionPosition === "fixed") {
      expect(actionEnd).toBeLessThanOrEqual(measurements.nav?.y ?? 0);
    } else {
      await page.locator("[data-testid='arena-v2-mobile-actionbar']").evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
      const actionAndNavigation = await page.evaluate(() => {
        const action = document.querySelector<HTMLElement>("[data-testid='arena-v2-mobile-actionbar']")?.getBoundingClientRect();
        const nav = document.querySelector<HTMLElement>("[data-testid='arena-v2-bottom-nav']")?.getBoundingClientRect();
        return { actionBottom: action?.bottom ?? Infinity, navTop: nav?.top ?? 0 };
      });
      expect(actionAndNavigation.actionBottom).toBeLessThanOrEqual(actionAndNavigation.navTop);
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    }
  }
  fs.mkdirSync(evidenceRoot, { recursive: true });
  await page.screenshot({ path: path.join(evidenceRoot, "trade-" + width + "x" + height + ".png") });
  fs.writeFileSync(path.join(evidenceRoot, "layout-" + width + "x" + height + ".json"), JSON.stringify(measurements, null, 2) + "\n");
  console.log("STEP22_LAYOUT " + JSON.stringify(measurements));
}

async function chooseFixture(page: Page, name: string) {
  const controls = page.getByTestId("arena-v2-fixtures");
  if (!await controls.evaluate((node) => (node as HTMLDetailsElement).open)) {
    await controls.locator("summary").click();
  }
  await controls.getByRole("button", { name: name.replaceAll("_", " "), exact: true }).click();
}

async function captureSecondary(page: Page, name: string, selector: string) {
  const measurement = await page.evaluate((selector) => {
    const section = document.querySelector(selector);
    if (!section) throw new Error(`Missing secondary view: ${selector}`);
    const rect = section.getBoundingClientRect();
    const fields = [...section.querySelectorAll("h1,h2,h3,label,input:not([type=checkbox]),select,td,th,.arena-stat-grid strong,.arena-result span,.arena-result small,.arena-result strong,.v2-session-equity strong")];
    return {
      viewport: { width: innerWidth, height: innerHeight },
      documentWidth: document.documentElement.scrollWidth,
      sectionWidth: Math.round(rect.width),
      fieldSizes: [...new Set(fields.filter((node) => node.checkVisibility({ contentVisibilityAuto: true })).map((node) => getComputedStyle(node).fontSize))].sort(),
    };
  }, selector);
  expect(measurement.documentWidth).toBeLessThanOrEqual(measurement.viewport.width + 1);
  expect(measurement.fieldSizes.every((size) => Number.parseFloat(size) >= 11), JSON.stringify(measurement)).toBe(true);
  fs.writeFileSync(path.join(evidenceRoot, name + ".json"), JSON.stringify(measurement, null, 2) + "\n");
  await page.screenshot({ path: path.join(evidenceRoot, name + ".png") });
}

async function readVirtualProtectionState(page: Page, isolation: string) {
  return page.evaluate(async (id) => {
    const response = await fetch(`/api/rextora/scalp-arena?mode=virtual&isolation=${encodeURIComponent(id)}`, { cache: "no-store" });
    const json = await response.json() as { data?: { view?: { session?: { id?: string; status?: string; revision?: number; actionIds?: string[]; skips?: unknown[]; positions?: Array<{ id?: string; entryFee?: number; breakevenArmed?: boolean; trailArmed?: boolean }>; closed?: Array<{ reason?: string; entryFee?: number; exitFee?: number }> } } } };
    const session = json.data?.view?.session;
    return {
      id: session?.id ?? null,
      status: session?.status ?? null,
      revision: session?.revision ?? 0,
      actionCount: session?.actionIds?.length ?? 0,
      positionCount: session?.positions?.length ?? 0,
      positionIds: session?.positions?.map((item) => item.id) ?? [],
      feeTotal: (session?.positions?.reduce((total, item) => total + (item.entryFee ?? 0), 0) ?? 0)
        + (session?.closed?.reduce((total, item) => total + (item.entryFee ?? 0) + (item.exitFee ?? 0), 0) ?? 0),
      skipCount: session?.skips?.length ?? 0,
      closedCount: session?.closed?.length ?? 0,
      breakevenArmed: session?.positions?.[0]?.breakevenArmed ?? false,
      trailArmed: session?.positions?.[0]?.trailArmed ?? false,
      closedReasons: session?.closed?.map((item) => item.reason) ?? [],
    };
  }, isolation);
}

async function readPublicMarketState(page: Page, isolation: string) {
  return page.evaluate(async (isolation) => {
    const response = await fetch(`/api/rextora/scalp-arena?mode=live_paper&isolation=${encodeURIComponent(isolation)}`, { cache: "no-store" });
    const json = await response.json() as { data?: { view?: { session?: { mode?: string; status?: string; markets?: Record<string, { source?: string; receivedAt?: number; bookValid?: boolean }> } } } };
    const session = json.data?.view?.session;
    const quote = Object.values(session?.markets ?? {}).find((item) => item.source === "binance-public");
    return { mode: session?.mode ?? null, status: session?.status ?? null, source: quote?.source ?? null, receivedAt: quote?.receivedAt ?? 0, bookValid: quote?.bookValid ?? false };
  }, isolation);
}

test("Arena responsive layout, safe virtual flow, and legacy URL redirect", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  fs.mkdirSync(evidenceRoot, { recursive: true });
  fs.mkdirSync(motionRoot, { recursive: true });
  await loginAsE2eCeo(page);
  const isolation = "step22-review-" + Date.now();
  const v2Path = "/scalp-arena?market=virtual&isolation=" + encodeURIComponent(isolation) + "&lab=1";
  const postRequests: string[] = [];
  const externalRequests: string[] = [];
  const pageErrors: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "POST") postRequests.push(url.pathname + " " + request.method());
    if (!["127.0.0.1:3100", "localhost:3100"].includes(url.host) && !["data:", "blob:"].includes(url.protocol)) externalRequests.push(request.url());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.addInitScript(() => {
    const disableDevIndicatorHitTesting = () => {
      document.querySelectorAll("nextjs-portal").forEach((portal) => { (portal as HTMLElement).style.pointerEvents = "none"; });
    };
    new MutationObserver(disableDevIndicatorHitTesting).observe(document, { childList: true, subtree: true });
    document.addEventListener("DOMContentLoaded", disableDevIndicatorHitTesting);
  });

  const welcomeStart = Date.now();
  await page.goto(v2Path);
  await expect(page.getByTestId("arena-v2-start")).toBeVisible();
  const welcomeReadyMs = Date.now() - welcomeStart;
  expect(postRequests).toHaveLength(0);
  await expect(page.getByRole("button", { name: "격리 내부 시험만 허용" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Rextora Arena 홈" })).toHaveAttribute("href", "/scalp-arena");
  await expect(page.getByTestId("arena-v2-header")).not.toContainText(/\bV[12]\b|클래식/);
  await page.getByLabel("매매 방식", { exact: true }).selectOption("condition_based");
  await page.getByLabel("시장 시나리오", { exact: true }).selectOption("range");
  await page.getByRole("button", { name: "격리 내부 시험만 허용" }).click();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible({ timeout: 20_000 });
  await page.setViewportSize({ width: 1366, height: 768 });
  const initiallyBlockedLong = page.locator('[data-testid="arena-v2-actions"] [data-action="long"]');
  await expect(initiallyBlockedLong).toBeDisabled();
  const disabledActionAppearance = await initiallyBlockedLong.evaluate((node) => ({
    opacity: getComputedStyle(node).opacity,
    explanation: node.getAttribute("title") ?? "",
    accessibleExplanation: (() => {
      const id = node.getAttribute("aria-describedby");
      return id ? document.getElementById(id)?.textContent?.trim() ?? "" : "";
    })(),
  }));
  expect(disabledActionAppearance.opacity).toBe("1");
  expect(disabledActionAppearance.explanation.length).toBeGreaterThan(0);
  expect(disabledActionAppearance.accessibleExplanation).toBe(disabledActionAppearance.explanation);
  await expect(page.locator(".v2-watch-item")).toHaveCount(5);
  await page.screenshot({ path: path.join(evidenceRoot, "watchlist-five-1366x768.png"), fullPage: true });
  await expect(page.getByTestId("arena-v2-score")).toContainText("수익 확률 아님");
  const v2ReadyMs = Date.now() - welcomeStart;
  expect(postRequests.filter((request) => request === "/api/rextora/scalp-arena POST")).toHaveLength(1);
  console.log("STEP22_READY_MS " + JSON.stringify({ welcomeReadyMs, v2StartedReadyMs: v2ReadyMs }));

  await page.getByRole("button", { name: "종목 관리" }).click();
  const symbolDialog = page.getByRole("dialog", { name: "감시 종목 관리" });
  await expect(symbolDialog).toBeVisible();
  const symbolInput = symbolDialog.getByRole("textbox", { name: "종목 추가" });
  for (const symbol of ["LINKUSDT", "DOGEUSDT", "ADAUSDT"]) {
    await symbolInput.fill(symbol);
    await symbolDialog.getByRole("button", { name: "추가" }).click();
    await expect(page.locator("[data-testid='arena-v2-watchlist'] .v2-watch-item")).toHaveCount(5 + ["LINKUSDT", "DOGEUSDT", "ADAUSDT"].indexOf(symbol) + 1);
  }
  await symbolInput.fill("XLMUSDT");
  await expect(symbolDialog.getByRole("button", { name: "추가" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(symbolDialog).toHaveCount(0);

  const sizes = [
    [1920, 1080], [1728, 1117], [1536, 864], [1440, 900], [1366, 768], [720, 900], [600, 800],
    [480, 758], [412, 651], [390, 844], [390, 616], [360, 568],
  ];
  for (const size of sizes) await capture(page, size[0]!, size[1]!);
  const mobilePlot = page.locator(".v2-chart-canvas .arena-plot");
  await mobilePlot.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
  const visibleMobilePlot = await mobilePlot.boundingBox();
  const mobileNav = await page.getByTestId("arena-v2-bottom-nav").boundingBox();
  expect((visibleMobilePlot?.y ?? 0) + (visibleMobilePlot?.height ?? 0)).toBeLessThanOrEqual(mobileNav?.y ?? 0);
  await page.screenshot({ path: path.join(evidenceRoot, "chart-scrolled-360x568.png") });

  await page.setViewportSize({ width: 720, height: 900 });
  const tabletDashboardLink = page.getByRole("link", { name: "운영센터로 돌아가기" });
  await expect(tabletDashboardLink).toBeVisible();
  expect((await tabletDashboardLink.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(40);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("link", { name: "운영센터로 돌아가기" })).toBeHidden();
  await page.getByTestId("arena-v2-bottom-nav").getByRole("button", { name: "더보기" }).click();
  const moreSheet = page.getByRole("dialog", { name: "Arena 메뉴" });
  const mobileDashboardLink = moreSheet.getByRole("link", { name: "운영센터로 돌아가기" });
  await expect(mobileDashboardLink).toHaveAttribute("href", "/dashboard");
  await expect(moreSheet).not.toContainText(/\bV[12]\b|클래식/);
  expect((await mobileDashboardLink.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(48);
  await page.screenshot({ path: path.join(evidenceRoot, "mobile-more-menu-390x844.png") });
  await page.keyboard.press("Escape");
  await expect(moreSheet).toHaveCount(0);

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.screenshot({ path: path.join(evidenceRoot, "watchlist-eight-1366x768.png") });
  const watchlist = page.getByTestId("arena-v2-watchlist");
  const original = watchlist.locator(".v2-watch-item").first();
  const other = watchlist.locator(".v2-watch-item").last();
  await other.click();
  await expect(other).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("arena-v2-chart-panel").getByRole("heading", { name: "ADAUSDT" })).toBeVisible();
  await original.click();
  await expect(original).toHaveAttribute("aria-pressed", "true");
  const chart = page.locator(".v2-chart-canvas .arena-plot");
  await expect(chart).toBeVisible();
  await chart.hover({ position: { x: 120, y: 90 }, force: true });
  await page.mouse.wheel(0, -120);
  await expect(page.getByTestId("arena-v2-radial")).toBeVisible();
  const gateDisclosure = page.getByTestId("arena-v2-gate-details");
  await expect(gateDisclosure.locator("summary")).toBeVisible();
  await expect(page.getByTestId("arena-v2-gates")).toBeHidden();
  await gateDisclosure.locator("summary").click();
  await expect(page.getByTestId("arena-v2-gates").locator("li")).toHaveCount(8);
  await page.screenshot({ path: path.join(evidenceRoot, "hud-expanded-desktop-1366x768.png") });
  await gateDisclosure.locator("summary").click();
  await page.getByTestId("arena-v2-fixtures").locator("summary").click();
  await page.getByRole("button", { name: "long", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const skipAction = page.getByTestId("arena-v2-mobile-actionbar").getByRole("button", { name: "관망" });
  await expect(skipAction).toBeEnabled({ timeout: 15_000 });
  await skipAction.click();
  await expect.poll(async () => (await readVirtualProtectionState(page, isolation)).skipCount).toBe(1);
  await page.setViewportSize({ width: 1366, height: 768 });
  const positionStart = Date.now();
  const longAction = page.locator('[data-testid="arena-v2-actions"] [data-action="long"]');
  await expect(longAction).toBeEnabled({ timeout: 15_000 });
  await longAction.hover();
  const longHoverShadow = await longAction.evaluate((node) => getComputedStyle(node).boxShadow);
  expect(longHoverShadow).not.toBe("none");
  await page.keyboard.press("Tab");
  await longAction.focus();
  const keyboardFocusStyle = await longAction.evaluate((node) => ({
    focusedVisible: node.matches(":focus-visible"),
    outlineStyle: getComputedStyle(node).outlineStyle,
    outlineWidth: getComputedStyle(node).outlineWidth,
  }));
  expect(keyboardFocusStyle.focusedVisible).toBe(true);
  expect(keyboardFocusStyle.outlineStyle).toBe("solid");
  expect(keyboardFocusStyle.outlineWidth).toBe("2px");
  const longBounds = await longAction.boundingBox();
  expect(longBounds).not.toBeNull();
  await page.evaluate(() => {
    const stopObservedClick = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('[data-action="long"]')) {
        event.stopImmediatePropagation();
        document.removeEventListener("click", stopObservedClick, true);
      }
    };
    document.addEventListener("click", stopObservedClick, true);
  });
  await page.mouse.move(longBounds!.x + longBounds!.width / 2, longBounds!.y + longBounds!.height / 2);
  await page.mouse.down();
  const pressedActionStyle = await longAction.evaluate((node) => ({
    pressed: node.matches(":active"),
    transform: getComputedStyle(node).transform,
  }));
  expect(pressedActionStyle.pressed).toBe(true);
  expect(pressedActionStyle.transform).not.toBe("none");
  await page.mouse.up();
  await page.route("**/api/rextora/scalp-arena", async (route) => {
    if (route.request().method() === "POST") await new Promise((resolve) => setTimeout(resolve, 250));
    await route.continue();
  });
  const longClick = longAction.press("Enter");
  await expect(page.getByTestId("arena-v2-actions")).toHaveAttribute("aria-busy", "true");
  await longClick;
  await expect(page.getByTestId("arena-v2-actions")).toHaveAttribute("aria-busy", "false");
  await page.unroute("**/api/rextora/scalp-arena");
  await expect(page.locator(".v2-position-card.is-open")).toBeVisible({ timeout: 10_000 });
  const positionReadyMs = Date.now() - positionStart;
  const positionCard = page.locator('[data-testid="arena-v2-position"]');
  await expect(positionCard).toHaveAttribute("data-cue", "long");
  const motionStyle = await positionCard.evaluate((node) => {
    const style = getComputedStyle(node);
    return { animationName: style.animationName, animationDuration: style.animationDuration, animationIterationCount: style.animationIterationCount };
  });
  expect(motionStyle).toEqual({ animationName: "v2-confirm", animationDuration: "0.48s", animationIterationCount: "1" });
  await positionCard.screenshot({ path: path.join(motionRoot, "long-confirmed-0ms.png") });
  await page.waitForTimeout(140);
  await positionCard.screenshot({ path: path.join(motionRoot, "long-confirmed-140ms.png") });
  await page.waitForTimeout(300);
  await positionCard.screenshot({ path: path.join(motionRoot, "long-confirmed-440ms.png") });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const reducedMotionDurationMs = await positionCard.evaluate((node) => Number.parseFloat(getComputedStyle(node).animationDuration) * 1000);
  expect(reducedMotionDurationMs).toBeLessThanOrEqual(0.02);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.screenshot({ path: path.join(evidenceRoot, "position-desktop-1366x768.png") });
  await page.screenshot({ path: path.join(evidenceRoot, "position-desktop-full.png"), fullPage: true });
  const firstViewportPosition = await page.evaluate(() => {
    const rect = (selector: string) => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const box = node.getBoundingClientRect();
      return { top: Math.round(box.top), bottom: Math.round(box.bottom), height: Math.round(box.height), withinViewport: box.top >= 0 && box.bottom <= innerHeight };
    };
    return { scrollY: window.scrollY, position: rect("[data-testid='arena-v2-position']"), immediateClose: rect("[data-testid='arena-v2-actions'] [data-action='close']") };
  });
  expect(firstViewportPosition.scrollY).toBe(0);
  expect(firstViewportPosition.position?.withinViewport, JSON.stringify(firstViewportPosition)).toBe(true);
  expect(firstViewportPosition.immediateClose?.withinViewport, JSON.stringify(firstViewportPosition)).toBe(true);
  expect(firstViewportPosition.immediateClose?.height ?? 0).toBeGreaterThanOrEqual(56);
  fs.writeFileSync(path.join(evidenceRoot, "position-first-viewport-1366x768.json"), JSON.stringify(firstViewportPosition, null, 2) + "\n");
  console.log("STEP22A_POSITION_FIRST_VIEWPORT " + JSON.stringify(firstViewportPosition));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.getByTestId("arena-v2-mobile-actionbar")).toBeVisible();
  const mobileClose = page.getByTestId("arena-v2-mobile-actionbar").getByRole("button", { name: "즉시 청산" });
  await expect(mobileClose).toBeEnabled();
  await page.screenshot({ path: path.join(evidenceRoot, "position-mobile-390x844.png") });
  await page.setViewportSize({ width: 1366, height: 768 });

  await page.getByRole("button", { name: "성과 분석" }).click();
  await expect(page.getByTestId("arena-v2-analytics")).toBeVisible();
  const quickClose = page.locator(".arena-v2-quick-close");
  await expect(quickClose).toBeVisible();
  const closeStart = Date.now();
  await quickClose.click();
  await expect.poll(async () => Number(await page.locator(".v2-position-card.is-open").count())).toBe(0);
  const closeReadyMs = Date.now() - closeStart;
  await page.getByRole("button", { name: "매매", exact: true }).click();
  await page.getByTestId("arena-v2-fixtures").locator("summary").click();
  await page.getByRole("button", { name: "short", exact: true }).click();
  const shortAction = page.locator('[data-testid="arena-v2-actions"] [data-action="short"]');
  await expect(shortAction).toBeEnabled({ timeout: 15_000 });
  await shortAction.click();
  await expect(page.locator(".v2-position-card.is-open")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator("[data-arena-art='short'] img")).toHaveJSProperty("naturalWidth", 512);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.screenshot({ path: path.join(evidenceRoot, "position-short-desktop-1366x768.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(mobileClose).toBeEnabled();
  await expect(page.getByTestId("arena-v2-mobile-actionbar").getByText(/미실현 순손익/)).toBeVisible();
  await mobileClose.click();
  await expect(page.locator(".v2-position-card.is-open")).toHaveCount(0);
  await page.getByRole("button", { name: "매매 설정 바로 열기" }).click();
  await expect(page.getByTestId("arena-v2-settings")).toBeVisible();
  await captureSecondary(page, "settings-trading-mobile-390x844", "[data-testid='arena-v2-settings']");
  await page.getByTestId("arena-v2-bottom-nav").getByRole("button", { name: "매매" }).click();
  await page.setViewportSize({ width: 1366, height: 768 });

  await page.getByRole("button", { name: "성과 분석" }).click();
  await expect(page.getByTestId("arena-v2-analytics")).toBeVisible();
  await captureSecondary(page, "analytics-desktop-1366x768", "[data-testid='arena-v2-analytics']");
  await page.getByRole("button", { name: "거래 기록" }).click();
  await expect(page.getByTestId("arena-v2-journal")).toBeVisible();
  await captureSecondary(page, "journal-desktop-1366x768", "[data-testid='arena-v2-journal']");
  await page.locator("[data-testid='scalp-journal'] tbody button").first().click();
  const selectedTradeDetail = page.locator(".v2-desktop-trade-detail [data-testid='scalp-trade-detail']");
  await expect(selectedTradeDetail).toBeVisible();
  await selectedTradeDetail.scrollIntoViewIfNeeded();
  await captureSecondary(page, "trade-detail-desktop-1366x768", ".v2-desktop-trade-detail [data-testid='scalp-trade-detail']");
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await expect(page.getByTestId("arena-v2-settings")).toBeVisible();
  await page.getByRole("tab", { name: "화면 · 효과" }).click();
  await expect(page.getByTestId("scalp-effect-settings")).toBeVisible();
  await captureSecondary(page, "settings-effects-desktop-1366x768", "[data-testid='arena-v2-settings']");
  await page.getByRole("tab", { name: "매매 · 위험 한도" }).click();
  await expect(page.getByTestId("scalp-trade-settings")).toBeVisible();
  await captureSecondary(page, "settings-trading-desktop-1366x768", "[data-testid='arena-v2-settings']");
  await page.getByTestId("scalp-trade-settings").locator('input[name="orderMargin"]').fill("125");
  await page.getByTestId("scalp-trade-settings").getByRole("button", { name: "저장" }).click();
  await page.getByRole("button", { name: "매매", exact: true }).click();
  await expect(page.locator(".v2-order-essentials .v2-data-row").filter({ hasText: "주문 증거금" })).toContainText("125.00 USDT");
  await page.reload();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await expect(page.getByTestId("scalp-trade-settings").locator('input[name="orderMargin"]')).toHaveValue("125");
  await page.getByTestId("scalp-trade-settings").locator('input[name="trailActivationPct"]').fill("10");
  await page.getByTestId("scalp-trade-settings").getByRole("button", { name: "저장" }).click();
  await page.getByRole("button", { name: "매매", exact: true }).click();

  const enterLong = async () => {
    await chooseFixture(page, "long");
    await expect(longAction).toBeEnabled({ timeout: 15_000 });
    await longAction.click();
    await expect(page.locator(".v2-position-card.is-open")).toBeVisible({ timeout: 10_000 });
  };

  await enterLong();
  const frameTiming = await page.evaluate(() => new Promise<{
    durationMs: number;
    frameCount: number;
    observedFps: number;
    meanFrameMs: number;
    p50FrameMs: number;
    p95FrameMs: number;
    maxFrameMs: number;
  }>((resolve) => {
    const timestamps: number[] = [];
    const startedAt = performance.now();
    const sample = (timestamp: number) => {
      timestamps.push(timestamp);
      if (timestamp - startedAt < 1_200) {
        requestAnimationFrame(sample);
        return;
      }
      const intervals = timestamps.slice(1).map((value, index) => value - timestamps[index]).sort((a, b) => a - b);
      const durationMs = timestamps.at(-1)! - timestamps[0];
      const meanFrameMs = intervals.reduce((sum, value) => sum + value, 0) / Math.max(1, intervals.length);
      resolve({
        durationMs,
        frameCount: timestamps.length,
        observedFps: timestamps.length * 1_000 / durationMs,
        meanFrameMs,
        p50FrameMs: intervals[Math.floor(intervals.length * 0.5)] ?? 0,
        p95FrameMs: intervals[Math.min(intervals.length - 1, Math.floor(intervals.length * 0.95))] ?? 0,
        maxFrameMs: intervals.at(-1) ?? 0,
      });
    };
    requestAnimationFrame(sample);
  }));
  console.log("ARENA_FRAME_TIMING " + JSON.stringify(frameTiming));
  expect(frameTiming.observedFps).toBeGreaterThanOrEqual(30);
  await chooseFixture(page, "take_profit");
  await expect.poll(async () => (await readVirtualProtectionState(page, isolation)).closedReasons.at(-1)).toBe("take_profit");
  await expect(page.locator(".v2-position-card.is-open")).toHaveCount(0);
  const takeProfit = page.getByTestId("arena-protection-take-profit");
  await expect(takeProfit).toHaveAttribute("data-state", "triggered");
  await expect(takeProfit).toContainText("직전 청산가");

  await enterLong();
  await expect(takeProfit).toHaveAttribute("data-state", "active");
  await expect(takeProfit).toContainText("활성 목표가");
  await expect(takeProfit).not.toContainText("직전 청산가");
  await chooseFixture(page, "stop");
  await expect.poll(async () => (await readVirtualProtectionState(page, isolation)).closedReasons.at(-1)).toBe("stop_loss");
  await expect(page.locator(".v2-position-card.is-open")).toHaveCount(0);

  await enterLong();
  await chooseFixture(page, "breakeven");
  await expect.poll(async () => (await readVirtualProtectionState(page, isolation)).breakevenArmed).toBe(true);
  await expect(page.getByTestId("arena-protection-breakeven")).toHaveAttribute("data-state", "active");
  const protectionCard = page.getByTestId("arena-v2-protection");
  await expect(protectionCard).toHaveAttribute("data-cue", "breakeven");
  const protectionMotionStyle = await protectionCard.evaluate((node) => {
    const style = getComputedStyle(node);
    return { animationName: style.animationName, animationDuration: style.animationDuration, animationIterationCount: style.animationIterationCount };
  });
  expect(protectionMotionStyle).toEqual({ animationName: "v2-breakeven-confirm", animationDuration: "0.5s", animationIterationCount: "1" });
  await protectionCard.screenshot({ path: path.join(motionRoot, "protection-confirmed-0ms.png") });
  await page.waitForTimeout(150);
  await protectionCard.screenshot({ path: path.join(motionRoot, "protection-confirmed-150ms.png") });
  await page.waitForTimeout(400);
  await protectionCard.screenshot({ path: path.join(motionRoot, "protection-confirmed-550ms.png") });
  const scrollToTop = async () => page.evaluate(async () => {
    document.documentElement.style.scrollBehavior = "auto";
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    document.querySelector(".arena-v2-root")?.scrollIntoView({ block: "start" });
    window.scrollTo({ top: 0, behavior: "instant" });
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const header = document.querySelector(".arena-v2-header")?.getBoundingClientRect();
    return { scrollY: window.scrollY, documentTop: document.documentElement.scrollTop, headerTop: Math.round(header?.top ?? -999) };
  });
  const desktopTop = await scrollToTop();
  expect(desktopTop.scrollY).toBe(0);
  expect(desktopTop.headerTop).toBeGreaterThanOrEqual(-1);
  await page.waitForTimeout(60);
  await page.screenshot({ path: path.join(evidenceRoot, "protection-active-desktop-1366x768.png") });
  await page.screenshot({ path: path.join(evidenceRoot, "protection-active-desktop-full.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileTop = await scrollToTop();
  expect(mobileTop.scrollY).toBe(0);
  expect(mobileTop.headerTop).toBeGreaterThanOrEqual(-1);
  await page.waitForTimeout(60);
  await page.screenshot({ path: path.join(evidenceRoot, "protection-active-mobile-390x844.png") });
  await page.screenshot({ path: path.join(evidenceRoot, "protection-active-mobile-full.png"), fullPage: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const reducedProtectionMotionMs = await protectionCard.evaluate((node) => Number.parseFloat(getComputedStyle(node).animationDuration) * 1000);
  expect(reducedProtectionMotionMs).toBeLessThanOrEqual(0.02);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1366, height: 768 });
  await chooseFixture(page, "breakeven_exit");
  await expect.poll(async () => (await readVirtualProtectionState(page, isolation)).closedReasons.at(-1)).toBe("breakeven");
  await expect(page.locator(".v2-position-card.is-open")).toHaveCount(0);

  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByTestId("scalp-trade-settings").locator('input[name="trailActivationPct"]').fill("0.6");
  await page.getByTestId("scalp-trade-settings").getByRole("button", { name: "저장" }).click();
  await page.getByRole("button", { name: "매매", exact: true }).click();

  await enterLong();
  await chooseFixture(page, "trail_arm");
  await expect.poll(async () => (await readVirtualProtectionState(page, isolation)).trailArmed).toBe(true);
  await expect(page.getByTestId("arena-protection-trailing")).toHaveAttribute("data-state", "active");
  await chooseFixture(page, "trail_exit");
  await expect.poll(async () => (await readVirtualProtectionState(page, isolation)).closedReasons.at(-1)).toBe("trail");
  await expect(page.locator(".v2-position-card.is-open")).toHaveCount(0);

  await page.getByRole("button", { name: "세션 종료", exact: true }).click();
  await expect(page.getByRole("dialog", { name: /현재 모의 세션/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "세션 종료", exact: true }).click();
  await page.getByRole("button", { name: "세션 종료 확인" }).click();
  await expect(page.getByTestId("arena-v2-sessions")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("arena-v2-current-session")).toContainText("종료");
  const currentResult = page.locator(".v2-session-result-disclosure").first();
  await currentResult.locator("summary").click();
  await expect(currentResult.locator(".arena-result")).toBeVisible();
  await currentResult.scrollIntoViewIfNeeded();
  await captureSecondary(page, "session-result-desktop-1366x768", "[data-testid='arena-v2-sessions']");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId("arena-v2-bottom-nav").getByRole("button", { name: "더보기" }).click();
  await expect(page.getByRole("dialog", { name: "Arena 메뉴" })).toBeVisible();
  await page.getByRole("button", { name: "세션 및 결과 보기" }).click();
  await expect(page.getByTestId("arena-v2-sessions")).toBeVisible();
  const mobileResult = page.locator(".v2-session-result-disclosure").first();
  if (!await mobileResult.evaluate((node) => (node as HTMLDetailsElement).open)) {
    await mobileResult.locator("summary").click();
  }
  await expect(mobileResult.locator(".arena-result")).toBeVisible();
  await mobileResult.scrollIntoViewIfNeeded();
  await captureSecondary(page, "session-result-mobile-390x844", "[data-testid='arena-v2-sessions']");
  await page.getByTestId("arena-v2-bottom-nav").getByRole("button", { name: "매매" }).click();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible();
  await page.screenshot({ path: path.join(evidenceRoot, "session-mobile-390x844.png") });

  await page.setViewportSize({ width: 1366, height: 768 });
  const redirectStart = Date.now();
  const legacyPath = v2Path.replace("/scalp-arena?", "/scalp-arena-v2?");
  const legacyResponse = await page.request.get(legacyPath, { maxRedirects: 0 });
  expect(legacyResponse.status()).toBe(308);
  expect(legacyResponse.headers().location).toBe(v2Path);
  await page.goto(legacyPath);
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(v2Path);
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "가상 세션 시작" })).toHaveCount(0);
  const legacyRedirectReadyMs = Date.now() - redirectStart;
  const performance = await page.evaluate(() => {
    const entries = performance.getEntriesByType("longtask");
    const box = document.querySelector(".v2-chart-canvas")?.getBoundingClientRect();
    return { longTaskCount: entries.length, longTaskMs: entries.reduce((total, entry) => total + entry.duration, 0), chartWidth: Math.round(box?.width ?? 0), deviceMemoryGB: (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? null };
  });
  await page.screenshot({ path: path.join(evidenceRoot, "trade-final-1366x768.png") });
  await page.getByRole("link", { name: "운영센터로 돌아가기" }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\?|$)/);
  await expect(page.locator("main")).toBeVisible();
  const video = testInfo.video;
  if (video) await video.saveAs(path.join(motionRoot, "arena-v2-virtual-flow.webm"));

  const orderLikeRequests = postRequests.filter((request) => /order|binance|trading|bot\//i.test(request));
  expect(orderLikeRequests).toEqual([]);
  expect(externalRequests).toEqual([]);
  expect(pageErrors).toEqual([]);
  console.log("ARENA_FLOW_METRICS " + JSON.stringify({ positionReadyMs, closeReadyMs, legacyRedirectReadyMs, performance, motionStyle, postRequests, orderLikeRequests, externalRequests, pageErrors }));
});

test("STEP 22 public market mode receives real read-only quotes in disposable E2E storage", async ({ page }) => {
  test.setTimeout(120_000);
  await loginAsE2eCeo(page);
  const isolation = `step22-public-${Date.now()}`;
  await page.goto(`/scalp-arena?isolation=${encodeURIComponent(isolation)}`);
  await expect(page.getByTestId("arena-v2-start")).toBeVisible();
  const startAt = Date.now();
  await page.getByRole("button", { name: "Paper Trading 시작" }).click();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => readPublicMarketState(page, isolation), { timeout: 60_000, intervals: [1_000, 2_000, 3_000] })
    .toMatchObject({ mode: "live_paper", status: "running", source: "binance-public" });
  const market = await readPublicMarketState(page, isolation);
  expect(market.receivedAt).toBeGreaterThan(startAt - 5_000);
  console.log("STEP22_PUBLIC_MARKET " + JSON.stringify(market));
  await page.getByRole("button", { name: "세션 종료 및 결과 보기" }).click();
  await page.getByRole("button", { name: "세션 종료 확인" }).click();
  await expect(page.getByTestId("arena-v2-sessions")).toBeVisible({ timeout: 10_000 });
});
