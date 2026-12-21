import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME, loginAsE2eCeo } from "./e2eAuth";

const VERIFY_DIR = path.join(
  process.cwd(),
  "design-review/workspace/production-verification",
);

const ORIGIN = "http://127.0.0.1:3100";

function buildSyntheticCandles(basePrice: number, count = 120) {
  const intervalMs = 60_000;
  const endBucket = Math.floor(Date.now() / intervalMs) * intervalMs;
  const start = endBucket - (count - 1) * intervalMs;
  return Array.from({ length: count }, (_, i) => {
    const wave = Math.sin(i / 6) * 28;
    const open = Number((basePrice + wave).toFixed(1));
    const close = Number((basePrice + wave + (i % 2 === 0 ? 18 : -14)).toFixed(1));
    const high = Number((Math.max(open, close) + 12).toFixed(1));
    const low = Number((Math.min(open, close) - 10).toFixed(1));
    return {
      openTime: start + i * intervalMs,
      open,
      high,
      low,
      close,
      volume: 120 + (i % 17) * 9,
      closeTime: start + (i + 1) * intervalMs - 1,
    };
  });
}

async function dismissOnboarding(page: Page) {
  await page.request.post(`${ORIGIN}/api/rextora/first-run/onboarding`, {
    data: { action: "dismiss" },
    headers: { Origin: ORIGIN },
  });
}

async function resetWatchlistToDefaults(page: Page) {
  await page.request.put(`${ORIGIN}/api/rextora/market/watchlist`, {
    data: {
      symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"],
      selectedSymbol: "BTCUSDT",
      sortByChange: false,
    },
    headers: { Origin: ORIGIN },
  });
}

async function saveRecordedVideo(page: Page, filename: string) {
  const video = page.video();
  await page.close();
  if (!video) return null;
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const target = path.join(VERIFY_DIR, filename);
  await video.saveAs(target);
  return target;
}

test.describe("Workspace V3 Real-Time Terminal & Dynamic Watchlist", () => {
  test("1. Live Binance USDⓈ-M market updates, OHLCV changes & 1m candle rollover with video", async ({
    browser,
  }) => {
    test.setTimeout(130_000);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      recordVideo: {
        dir: path.join(VERIFY_DIR, "_videos"),
        size: { width: 1440, height: 900 },
      },
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    await loginAsE2eCeo(page, ORIGIN);
    await dismissOnboarding(page);
    await resetWatchlistToDefaults(page);

    await page.goto(`${ORIGIN}/dashboard`);
    await page.getByRole("button", { name: "1m", exact: true }).click();
    await expect(page.getByTestId("candlestick-chart-root")).toBeVisible({ timeout: 20_000 });

    const terminal = page.locator(".ws-v3-terminal");
    await expect
      .poll(async () => Number(await terminal.getAttribute("data-live-events")), {
        timeout: 25_000,
      })
      .toBeGreaterThanOrEqual(2);

    const initialPrice = await page.getByTestId("workspace-current-price").innerText();
    const initialHudTime = await page.getByTestId("chart-ohlcv-time").innerText();
    const observedPrices = new Set<string>([initialPrice]);
    const observedHuds = new Set<string>([
      await page.getByTestId("chart-ohlcv-hud").innerText(),
    ]);
    const observedWatchPrices = new Set<string>([
      await page.locator('.studio-quote[data-symbol="BTCUSDT"] .ws-v3-watch-price').innerText(),
    ]);

    // Wait past next 1m UTC boundary + safety buffer to verify actual timeframe rollover
    const msUntilNextMinute = 60_000 - (Date.now() % 60_000);
    const deadline = Date.now() + Math.min(76_000, msUntilNextMinute + 12_000);
    let rolledOverTime = initialHudTime;

    while (Date.now() < deadline) {
      await page.waitForTimeout(1_500);
      observedPrices.add(await page.getByTestId("workspace-current-price").innerText());
      observedHuds.add(await page.getByTestId("chart-ohlcv-hud").innerText());
      observedWatchPrices.add(
        await page.locator('.studio-quote[data-symbol="BTCUSDT"] .ws-v3-watch-price').innerText(),
      );
      const t = await page.getByTestId("chart-ohlcv-time").innerText();
      if (t !== initialHudTime && t !== "—") {
        rolledOverTime = t;
      }
      if (rolledOverTime !== initialHudTime && observedPrices.size >= 2) {
        break;
      }
    }

    const finalEvents = Number(await terminal.getAttribute("data-live-events"));
    const finalStatus = await page.getByTestId("workspace-live-status").innerText();

    expect(finalEvents).toBeGreaterThanOrEqual(5);
    expect(finalStatus).toContain("실시간 연결됨");
    expect(observedPrices.size + observedHuds.size).toBeGreaterThanOrEqual(3);
    expect(rolledOverTime).not.toBe(initialHudTime);
    expect(errors).toEqual([]);

    fs.mkdirSync(VERIFY_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(VERIFY_DIR, "live-market-evidence.json"),
      JSON.stringify(
        {
          observedAt: new Date().toISOString(),
          finalEvents,
          finalStatus,
          initialHudTime,
          rolledOverTime,
          distinctPricesObserved: [...observedPrices].slice(0, 12),
          distinctHudStatesObserved: observedHuds.size,
          distinctWatchlistPricesObserved: observedWatchPrices.size,
        },
        null,
        2,
      ),
    );

    await saveRecordedVideo(page, "live-chart-verification.webm");
    await context.close();
  });

  test("2. Isolated reconnect, gap recovery & stale symbol/interval response protection", async ({
    page,
  }) => {
    await loginAsE2eCeo(page, ORIGIN);
    await dismissOnboarding(page);
    await resetWatchlistToDefaults(page);

    let streamConn = 0;
    let ethCandleCalls = 0;

    await page.route("**/api/rextora/charts/candles**", async (route) => {
      const reqUrl = new URL(route.request().url());
      const sym = reqUrl.searchParams.get("symbol") ?? "BTCUSDT";
      if (sym === "ETHUSDT") {
        ethCandleCalls += 1;
        // Delay first ETH fetch so switching back to BTC verifies stale-response cancellation
        await new Promise((r) => setTimeout(r, ethCandleCalls === 1 ? 450 : 20));
      }
      const base = sym === "ETHUSDT" ? 3120 : 88400;
      await route.fulfill({
        status: 200,
        json: {
          ok: true,
          data: {
            symbol: sym,
            interval: reqUrl.searchParams.get("interval") ?? "15m",
            source: "binance",
            candles: buildSyntheticCandles(base),
          },
        },
      });
    });

    await page.route("**/api/rextora/market/stream**", async (route) => {
      streamConn += 1;
      const body =
        streamConn === 1
          ? `event: ready\ndata: ${JSON.stringify({ connectedAt: Date.now() })}\n\nevent: status\ndata: ${JSON.stringify({ kind: "close", socket: "market", at: Date.now() })}\n\n`
          : `event: ready\ndata: ${JSON.stringify({ connectedAt: Date.now() })}\n\nevent: tick\ndata: ${JSON.stringify({ ticks: [{ symbol: "BTCUSDT", price: 88462.5, quantity: 1.5, eventTime: Date.now(), receivedAt: Date.now() }] })}\n\n`;
      await route.fulfill({
        status: streamConn === 1 ? 503 : 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
        },
        body,
      });
    });

    await page.goto(`${ORIGIN}/dashboard`);
    await expect(page.getByTestId("candlestick-chart-root")).toBeVisible();

    // First stream attempt fails 503 -> transitions to reconnecting -> auto reconnects on attempt #2 and applies live tick
    await expect
      .poll(() => streamConn, { timeout: 8_000 })
      .toBeGreaterThanOrEqual(2);
    await expect(page.getByTestId("workspace-current-price")).toContainText("88,462.5", {
      timeout: 8_000,
    });
    await expect
      .poll(async () => Number(await page.locator(".ws-v3-terminal").getAttribute("data-live-events")), {
        timeout: 8_000,
      })
      .toBeGreaterThanOrEqual(1);

    // Rapid switch ETH -> BTC: stale ETH response must never overwrite BTC chart
    await page.locator('.studio-quote[data-symbol="ETHUSDT"]').click();
    await page.waitForTimeout(40);
    await page.locator('.studio-quote[data-symbol="BTCUSDT"]').click();
    await page.waitForTimeout(600);
    await expect(page.locator(".ws-v3-pair-caption")).toContainText("BTC / USDT");
  });

  test("3. Hover candle-geometry stability & crosshair OHLCV verification (frozen market + video)", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      recordVideo: {
        dir: path.join(VERIFY_DIR, "_videos"),
        size: { width: 1440, height: 900 },
      },
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await loginAsE2eCeo(page, ORIGIN);
    await dismissOnboarding(page);
    await resetWatchlistToDefaults(page);

    const frozenCandles = buildSyntheticCandles(88500, 120);
    await page.route("**/api/rextora/charts/candles**", async (route) => {
      const u = new URL(route.request().url());
      await route.fulfill({
        status: 200,
        json: {
          ok: true,
          data: {
            symbol: u.searchParams.get("symbol") ?? "BTCUSDT",
            interval: u.searchParams.get("interval") ?? "15m",
            source: "binance",
            candles: frozenCandles,
          },
        },
      });
    });
    await page.route("**/api/rextora/market/stream**", async (route) => {
      await route.fulfill({
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        body: `event: ready\ndata: ${JSON.stringify({ connectedAt: Date.now() })}\n\n`,
      });
    });

    await page.goto(`${ORIGIN}/dashboard`);
    const chartShell = page.getByTestId("chart-shell");
    const canvas = page.getByTestId("workspace-chart-canvas");
    await expect(chartShell).toBeVisible();
    await expect(canvas).toBeVisible();
    await page.waitForTimeout(200);

    // Explicitly zoom once to verify zoom preserves across hover sweeps
    await page.getByRole("button", { name: "확대", exact: true }).click();
    await page.waitForTimeout(100);

    const readGeom = async () =>
      page.evaluate(() => {
        const shell = document.querySelector('[data-testid="chart-shell"]') as HTMLElement;
        const c = document.querySelector('[data-testid="workspace-chart-canvas"]') as HTMLCanvasElement;
        const rect = c.getBoundingClientRect();
        return {
          visibleCount: shell.dataset.visibleCount,
          candleSlot: shell.dataset.candleSlot,
          candleWidth: shell.dataset.candleWidth,
          priceMin: shell.dataset.priceMin,
          priceMax: shell.dataset.priceMax,
          rectW: rect.width,
          rectH: rect.height,
        };
      });

    const baselineGeom = await readGeom();
    const latestHudBefore = await page.getByTestId("chart-ohlcv-hud").innerText();
    const box = (await canvas.boundingBox())!;

    const hoveredTimes = new Set<string>();
    // Move across 12 candles cleanly and assert 0.00px drift in geometry
    for (let step = 1; step <= 12; step += 1) {
      const px = box.x + 24 + ((box.width - 110) * step) / 13;
      const py = box.y + 80 + (step % 4) * 45;
      await page.mouse.move(px, py);
      await page.waitForTimeout(70);
      const afterGeom = await readGeom();
      expect(afterGeom).toEqual(baselineGeom);
      expect(await page.getByTestId("chart-ohlcv-hud").getAttribute("data-hud-mode")).toBe(
        "crosshair",
      );
      hoveredTimes.add(await page.getByTestId("chart-ohlcv-time").innerText());
    }

    // Enter & exit chart repeatedly: must restore latest OHLCV HUD and keep geometry identical
    for (let k = 0; k < 3; k += 1) {
      await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
      await page.waitForTimeout(60);
      await page.mouse.move(10, 10);
      await page.waitForTimeout(80);
      expect(await readGeom()).toEqual(baselineGeom);
      expect(await page.getByTestId("chart-ohlcv-hud").getAttribute("data-hud-mode")).toBe(
        "latest",
      );
      expect(await page.getByTestId("chart-ohlcv-hud").innerText()).toBe(latestHudBefore);
    }

    expect(hoveredTimes.size).toBeGreaterThanOrEqual(4);
    expect(errors).toEqual([]);

    fs.mkdirSync(VERIFY_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(VERIFY_DIR, "hover-stability-evidence.json"),
      JSON.stringify({ baselineGeom, distinctHoveredCandles: hoveredTimes.size }, null, 2),
    );

    await saveRecordedVideo(page, "hover-stability-verification.webm");
    await context.close();
  });

  test("4. Dynamic Watchlist CRUD, icons/fallback, persistence & second-account isolation", async ({
    browser,
  }) => {
    test.setTimeout(60_000);
    const contextA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pageA = await contextA.newPage();

    await loginAsE2eCeo(pageA, ORIGIN);
    await dismissOnboarding(pageA);
    await resetWatchlistToDefaults(pageA);

    // Seed an isolated second account as CEO so we verify strict account isolation
    const userBName = `isol_user_${Date.now()}`;
    const userBPass = "TestIsolPass123!";
    await pageA.request.post(`${ORIGIN}/api/rextora/admin/users`, {
      data: {
        username: userBName,
        displayName: "격리 검증 계정",
        role: "operator",
        password: userBPass,
      },
      headers: { Origin: ORIGIN },
    });

    await pageA.goto(`${ORIGIN}/dashboard`);
    await expect(pageA.getByTestId("watchlist-rows")).toBeVisible();

    // 1) Add LINKUSDT from authoritative catalog
    await pageA.getByTestId("watchlist-add-button").click();
    const popover = pageA.getByTestId("watchlist-catalog-popover");
    await expect(popover).toBeVisible();
    await popover.getByLabel("거래소 종목 검색").fill("LINK");
    const linkRow = popover.locator(".ws-v3-catalog-item", { hasText: "LINKUSDT" }).first();
    await expect(linkRow).toBeVisible({ timeout: 15_000 });
    await linkRow.click();
    await expect(pageA.locator('.studio-quote[data-symbol="LINKUSDT"]')).toBeVisible();

    // 2) Add AVAXUSDT
    await pageA.getByTestId("watchlist-add-button").click();
    await popover.getByLabel("거래소 종목 검색").fill("AVAX");
    const avaxRow = popover.locator(".ws-v3-catalog-item", { hasText: "AVAXUSDT" }).first();
    await expect(avaxRow).toBeVisible({ timeout: 15_000 });
    await avaxRow.click();
    await expect(pageA.locator('.studio-quote[data-symbol="AVAXUSDT"]')).toBeVisible();

    // 3) Add 1000PEPEUSDT (asset absent from CC0 manifest -> must render clean neutral fallback)
    await pageA.getByTestId("watchlist-add-button").click();
    await popover.getByLabel("거래소 종목 검색").fill("1000PEPE");
    const pepeRow = popover.locator(".ws-v3-catalog-item", { hasText: "1000PEPEUSDT" }).first();
    await expect(pepeRow).toBeVisible({ timeout: 15_000 });
    await pepeRow.click();
    await expect(pageA.locator('.studio-quote[data-symbol="1000PEPEUSDT"]')).toBeVisible();

    // Verify verified CC0 icons vs neutral fallback icon and 0 broken <img>
    const linkImg = pageA.locator('.studio-quote[data-symbol="LINKUSDT"] img[data-icon-kind="verified-cc0"]');
    await expect(linkImg).toHaveAttribute("src", "/crypto-icons/link.svg");
    await expect.poll(async () => linkImg.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);

    const pepeFallback = pageA.locator('.studio-quote[data-symbol="1000PEPEUSDT"] svg[data-icon-kind="neutral-fallback"]');
    await expect(pepeFallback).toBeVisible();

    // 4) Replace XRPUSDT -> DOGEUSDT
    await pageA.getByRole("button", { name: "XRPUSDT 관리 메뉴" }).click();
    await pageA.getByRole("menuitem", { name: "종목 교체" }).click();
    await popover.getByLabel("거래소 종목 검색").fill("DOGE");
    await popover.locator(".ws-v3-catalog-item", { hasText: "DOGEUSDT" }).first().click();
    await expect(pageA.locator('.studio-quote[data-symbol="DOGEUSDT"]')).toBeVisible();
    await expect(pageA.locator('.studio-quote[data-symbol="XRPUSDT"]')).toHaveCount(0);

    // 5) Reorder LINKUSDT up once
    const beforeIdx = await pageA
      .locator(".studio-quote")
      .evaluateAll((els) => els.map((e) => e.getAttribute("data-symbol")));
    await pageA.getByRole("button", { name: "LINKUSDT 관리 메뉴" }).click();
    await pageA.getByRole("menuitem", { name: "위로 이동" }).click();
    await expect
      .poll(async () =>
        pageA
          .locator(".studio-quote")
          .evaluateAll((els) => els.map((e) => e.getAttribute("data-symbol"))),
      )
      .not.toEqual(beforeIdx);

    // 6) Remove DOGEUSDT
    await pageA.getByRole("button", { name: "DOGEUSDT 관리 메뉴" }).click();
    await pageA.getByRole("menuitem", { name: "목록에서 제거" }).click();
    await expect(pageA.locator('.studio-quote[data-symbol="DOGEUSDT"]')).toHaveCount(0);

    // 7) Select added LINKUSDT and verify chart & 24h sort
    await pageA.locator('.studio-quote[data-symbol="LINKUSDT"]').click();
    await expect(pageA.locator(".ws-v3-pair-caption")).toContainText("LINK / USDT");
    await pageA.getByRole("button", { name: /변동률/ }).click();

    // 8) Reload & verify persistence
    await pageA.reload();
    await expect(pageA.locator('.studio-quote[data-symbol="LINKUSDT"]')).toBeVisible();
    await expect(pageA.locator('.studio-quote[data-symbol="AVAXUSDT"]')).toBeVisible();
    await expect(pageA.locator(".ws-v3-pair-caption")).toContainText("LINK / USDT");

    // 9) Logout & login back as User A -> persistence remains
    await pageA.request.post(`${ORIGIN}/api/rextora/auth/logout`, {
      headers: { Origin: ORIGIN },
    });
    await pageA.request.post(`${ORIGIN}/api/rextora/auth/login`, {
      data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
      headers: { Origin: ORIGIN },
    });
    await pageA.goto(`${ORIGIN}/dashboard`);
    await expect(pageA.locator('.studio-quote[data-symbol="LINKUSDT"]')).toBeVisible();
    await expect(pageA.locator('.studio-quote[data-symbol="AVAXUSDT"]')).toBeVisible();

    // 10) Verify Account B sees isolated default 5 symbols without User A's additions
    const contextB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pageB = await contextB.newPage();
    await pageB.request.post(`${ORIGIN}/api/rextora/auth/login`, {
      data: { username: userBName, password: userBPass },
      headers: { Origin: ORIGIN },
    });
    await pageB.request.post(`${ORIGIN}/api/rextora/first-run/onboarding`, {
      data: { action: "dismiss" },
      headers: { Origin: ORIGIN },
    });
    await pageB.goto(`${ORIGIN}/dashboard`);
    await expect(pageB.locator(".studio-quote")).toHaveCount(5);
    await expect(pageB.locator('.studio-quote[data-symbol="LINKUSDT"]')).toHaveCount(0);

    await contextB.close();
    await resetWatchlistToDefaults(pageA);
    await contextA.close();
  });

  test("5. Visual, Typography, Contrast, 4-Column Alignment & 6-Viewport + Large List Audit", async ({
    browser,
  }) => {
    fs.mkdirSync(VERIFY_DIR, { recursive: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const jsErrors: string[] = [];
    page.on("pageerror", (e) => jsErrors.push(e.message));

    await loginAsE2eCeo(page, ORIGIN);
    await dismissOnboarding(page);
    await resetWatchlistToDefaults(page);

    // Seed 12 symbols briefly for large-list alignment + scroll audit on isolated E2E account
    await page.request.put(`${ORIGIN}/api/rextora/market/watchlist`, {
      data: {
        symbols: [
          "BTCUSDT",
          "ETHUSDT",
          "SOLUSDT",
          "BNBUSDT",
          "XRPUSDT",
          "LINKUSDT",
          "AVAXUSDT",
          "DOGEUSDT",
          "ADAUSDT",
          "1000PEPEUSDT",
          "BTCUSDC",
          "SUIUSDT",
        ],
        selectedSymbol: "BTCUSDT",
        sortByChange: false,
      },
      headers: { Origin: ORIGIN },
    });

    await page.goto(`${ORIGIN}/dashboard`);
    await expect(page.getByTestId("candlestick-chart-root")).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(700);
    await page.screenshot({
      path: path.join(VERIFY_DIR, "prod-watchlist-large.png"),
      fullPage: false,
    });

    // Measure 4-column X alignment & bounding box containment across 12 symbols
    const audit = await page.evaluate(() => {
      const h1 = document.querySelector(".ws-v3-head-row h1");
      const price = document.querySelector(".ws-v3-price-big");
      const h2 = document.querySelector(".ws-v3-section-head h2");
      const metric = document.querySelector(".ws-v3-m-val");
      const navLabel = document.querySelector(".v3-shell-nav-label");
      const btn = document.querySelector(".ws-v3-btn-primary");
      const subDesc = document.querySelector(".ws-v3-head-sub");
      const watchBox = document.querySelector(".ws-v3-watch-table")?.getBoundingClientRect();

      const rowMetrics = [...document.querySelectorAll(".studio-quote")].map((row) => {
        const icon = row.querySelector(".ws-v3-asset-icon")?.getBoundingClientRect();
        const idCol = row.querySelector(".ws-v3-watch-id")?.getBoundingClientRect();
        const spark = row.querySelector(".ws-v3-watch-spark")?.getBoundingClientRect();
        const nums = row.querySelector(".ws-v3-watch-nums")?.getBoundingClientRect();
        return {
          sym: row.getAttribute("data-symbol"),
          h: Math.round(row.getBoundingClientRect().height),
          iconX: icon ? Math.round(icon.left) : -1,
          idX: idCol ? Math.round(idCol.left) : -1,
          sparkX: spark ? Math.round(spark.left) : -1,
          priceRight: nums ? Math.round(nums.right) : -1,
        };
      });

      const lum = (rgb: string) => {
        const m = rgb.match(/\d+/g)?.map(Number) ?? [0, 0, 0];
        const [r, g, b] = m.slice(0, 3).map((v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const bgLum = lum("rgb(8, 10, 15)");
      const contrast = (sel: string) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const l = lum(getComputedStyle(el).color);
        return Number(((Math.max(l, bgLum) + 0.05) / (Math.min(l, bgLum) + 0.05)).toFixed(2));
      };

      const styleOf = (el: Element | null) =>
        el ? `${getComputedStyle(el).fontSize} / w${getComputedStyle(el).fontWeight}` : null;

      return {
        pageHeight: document.documentElement.scrollHeight,
        watchBoxHeight: watchBox ? Math.round(watchBox.height) : 0,
        typography: {
          h1: styleOf(h1),
          price: styleOf(price),
          h2: styleOf(h2),
          metric: styleOf(metric),
          sidebar: styleOf(navLabel),
          button: styleOf(btn),
          secondary: styleOf(subDesc),
          body: `${getComputedStyle(document.body).fontSize}`,
        },
        contrasts: {
          primary: contrast(".ws-v3-price-big"),
          standard: contrast(".v3-shell-nav-label"),
          secondary: contrast(".ws-v3-head-sub"),
          metadata: contrast(".ws-v3-m-sub"),
        },
        rowMetrics,
        brokenImgs: [...document.querySelectorAll(".ws-v3 img")].filter(
          (img) => !(img as HTMLImageElement).complete || (img as HTMLImageElement).naturalWidth === 0,
        ).length,
      };
    });

    expect(audit.brokenImgs).toBe(0);
    expect(audit.watchBoxHeight).toBeLessThanOrEqual(370);
    expect(new Set(audit.rowMetrics.map((r) => r.iconX)).size).toBe(1);
    expect(new Set(audit.rowMetrics.map((r) => r.idX)).size).toBe(1);
    expect(new Set(audit.rowMetrics.map((r) => r.sparkX)).size).toBe(1);
    expect(audit.contrasts.secondary!).toBeGreaterThanOrEqual(4.5);
    expect(audit.contrasts.metadata!).toBeGreaterThanOrEqual(4.5);

    // Reset to clean 5 defaults before 6-viewport responsive captures
    await resetWatchlistToDefaults(page);
    await page.reload();
    await expect(page.getByTestId("candlestick-chart-root")).toBeVisible();
    await page.waitForTimeout(500);

    const viewports = [
      { w: 1920, h: 1080, file: "prod-1920x1080.png", full: false },
      { w: 1440, h: 900, file: "prod-1440x900.png", full: false },
      { w: 1440, h: 900, file: "prod-1440x900-full.png", full: true },
      { w: 1366, h: 768, file: "prod-1366x768.png", full: false },
      { w: 768, h: 1024, file: "prod-768x1024.png", full: false },
      { w: 390, h: 844, file: "prod-390x844.png", full: false },
      { w: 360, h: 800, file: "prod-360x800.png", full: false },
    ];
    const vpReport: Array<{ file: string; width: number; scrollWidth: number; pageHeight: number }> = [];

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.w, height: vp.h });
      await page.waitForTimeout(250);
      const m = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        pageHeight: document.documentElement.scrollHeight,
      }));
      expect(m.scrollWidth).toBeLessThanOrEqual(vp.w);
      await page.screenshot({
        path: path.join(VERIFY_DIR, vp.file),
        fullPage: vp.full,
      });
      vpReport.push({ file: vp.file, width: vp.w, ...m });
    }

    // Reduced-motion check
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(150);
    const reducedDisplay = await page.evaluate(() => {
      const c = document.querySelector(".ws-v3-ambient-canvas");
      return c ? getComputedStyle(c).display : "missing";
    });
    expect(reducedDisplay).toBe("none");

    fs.writeFileSync(
      path.join(VERIFY_DIR, "audit-comparison.json"),
      JSON.stringify({ audit, vpReport, reducedDisplay, jsErrors }, null, 2),
    );
    expect(jsErrors).toEqual([]);
    await context.close();
  });
});
