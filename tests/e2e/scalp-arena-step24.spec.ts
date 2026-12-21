import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { ArenaView } from "../../src/lib/rextora/scalpArena/sessionEngine";
import type { ActionResult } from "../../src/lib/rextora/scalpArena/types";
import { loginAsE2eCeo } from "./e2eAuth";

const route = "/api/rextora/scalp-arena";
type Feed = { openedPublic: number; openedMarket: number; appliedBookUpdates: number; appliedTrades: number };
type Data = { view: ArenaView; result?: ActionResult; feed?: Feed; message?: string };

async function call(page: Page, mode: string, isolation: string, action?: Record<string, unknown>) {
  const response = action ? await page.request.post(route, { data: { mode, isolation, ...action } })
    : await page.request.get(`${route}?mode=${mode}&isolation=${encodeURIComponent(isolation)}`);
  return { status: response.status(), data: (await response.json() as { data?: Data }).data };
}

function observeSafety(page: Page) {
  const orderRequests: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/orders?\/|\/bot\/(?:start|restart)|\/live-trading\/activate/i.test(new URL(request.url()).pathname)) {
      orderRequests.push(new URL(request.url()).pathname);
    }
  });
  return { orderRequests, pageErrors };
}

async function endFromTrade(page: Page) {
  await page.getByTestId("arena-v2-session-control").click();
  await page.getByRole("button", { name: "세션 종료 확인" }).click();
  await expect(page.getByTestId("arena-v2-current-session")).toContainText("종료");
}

async function inspectLayout(page: Page, shots: string) {
  const viewports = [[1920, 1080], [1536, 864], [1366, 768], [720, 900], [390, 844], [390, 616], [360, 568]];
  const measurements = [];
  for (const [width, height] of viewports as Array<[number, number]>) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    const metric = await page.evaluate(() => {
      const getHeight = (selector: string) => Math.round(document.querySelector(selector)?.getBoundingClientRect().height ?? 0);
      const bottoms = [...document.querySelectorAll(".arena-v2-workspace > .v2-panel")].map((item) => item.getBoundingClientRect().bottom);
      return {
        documentWidth: document.documentElement.scrollWidth, chart: getHeight(".v2-chart-canvas .arena-plot"),
        buttons: [...document.querySelectorAll(".arena-v2-mobile-actionbar button")]
          .map((item) => Math.round(item.getBoundingClientRect().height)),
        workspaceBottomDifference: Math.round(Math.max(...bottoms) - Math.min(...bottoms)),
      };
    });
    expect(metric.documentWidth).toBe(width);
    if (width <= 390) {
      // Standard mode on <700px portrait compacts the plot so STEP 32-D Focus gains >=70px;
      // 390x844+ keeps >=190px directly while 390x616/360x568 Focus heights are verified in step32d.
      if (height >= 700) expect(metric.chart).toBeGreaterThanOrEqual(190);
      expect(metric.buttons).toHaveLength(3);
      for (const button of metric.buttons) expect(button).toBeGreaterThanOrEqual(48);
    }
    if (width >= 1280) {
      expect(metric.workspaceBottomDifference).toBeLessThanOrEqual(2);
      expect(metric.chart).toBeGreaterThanOrEqual(490);
    }
    measurements.push({ width, height, ...metric });
    await page.screenshot({ path: path.join(shots, `manual-${width}x${height}.png`) });
  }
  fs.writeFileSync(path.join(shots, "layout.json"), JSON.stringify(measurements, null, 2));
}

test("synthetic manual and conditional sessions: score, execution, reload, archives and responsive acceptance", async ({ page }, info) => {
  test.setTimeout(120_000);
  const shots = process.env.REXTORA_STEP24_EVIDENCE ?? info.outputPath("screenshots");
  fs.mkdirSync(shots, { recursive: true });
  const safety = observeSafety(page);
  await loginAsE2eCeo(page);
  await page.setViewportSize({ width: 1366, height: 768 });
  const isolation = `s24-${Date.now()}`;
  const canonical = `/scalp-arena?market=virtual&isolation=${isolation}&lab=1`;
  await page.goto(canonical);
  const gameplay = page.getByLabel("매매 방식", { exact: true });
  const scenario = page.getByLabel("시장 시나리오", { exact: true });
  await expect(gameplay).toHaveValue("free_manual");
  await expect(scenario).toHaveValue("mixed");
  await scenario.selectOption("range");
  await page.screenshot({ path: path.join(shots, "synthetic-setup.png") });
  await page.getByRole("button", { name: "격리 내부 시험만 허용" }).click();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible();
  await expect(page.locator(".arena-v2-root")).toHaveAttribute("data-mode", "virtual");
  await expect(page.getByTestId("arena-v2-header")).toContainText("기존 가상 시세 · 모의 자금");
  await expect.poll(async () => (await call(page, "virtual", isolation)).data?.view.session.practice.gameplayMode).toBe("free_manual");
  await expect(page.getByTestId("arena-v2-hud")).toContainText("수동 진입 가능 여부");
  const manual = (await call(page, "virtual", isolation)).data!.view;
  const sid = manual.session.id;
  expect(manual.session.practice).toEqual({ marketSource: "virtual", gameplayMode: "free_manual", syntheticScenario: "range" });
  expect(manual.session.quotes[manual.session.selectedSymbol]?.direction).toBe("wait");
  expect(manual.entryBlocks).toEqual({ long: null, short: null });
  await expect(page.locator('[data-testid="arena-v2-actions"] [data-action="skip"]')).toHaveCount(0);
  await inspectLayout(page, shots);

  await page.setViewportSize({ width: 1366, height: 768 });
  const action = (name: string) => page.locator(`[data-testid="arena-v2-actions"] [data-action="${name}"]`);
  await action("long").click();
  await expect(action("close")).toBeEnabled();
  const started = (await call(page, "virtual", isolation)).data!.view.session;
  const position = started.positions[0]!;
  const entryId = started.actionIds.find((id) => id.startsWith("enter-"))!;
  const replay = await call(page, "virtual", isolation, { action: "enter", side: "long", actionId: entryId, sessionId: sid });
  expect(replay.data?.result?.positionId).toBe(position.id);
  expect(replay.data?.view.session.cash).toBe(started.cash);
  const refusedPatch = await call(page, "virtual", isolation, { action: "configure", gameplayMode: "condition_based" });
  expect(refusedPatch.status).toBe(400);
  expect((await call(page, "virtual", isolation, { action: "configure", fixture: "long" })).status).toBe(400);
  const sameSession = await call(page, "virtual", isolation, { action: "start", gameplayMode: "condition_based", syntheticScenario: "uptrend" });
  expect(sameSession.data?.view.session.id).toBe(sid);
  expect(sameSession.data?.view.session.practice).toEqual(manual.session.practice);
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await expect(gameplay).toBeDisabled();
  await expect(scenario).toBeDisabled();
  await expect(page.getByTestId("arena-practice-options")).toContainText("열린 포지션");
  await expect(page.locator(".v2-mode-chip")).toBeDisabled();
  await page.screenshot({ path: path.join(shots, "settings-position-lock.png") });

  await page.reload();
  await expect(action("close")).toBeEnabled();
  expect((await call(page, "virtual", isolation)).data?.view.session.positions[0]?.id).toBe(position.id);
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileClose = page.getByTestId("arena-v2-mobile-actionbar").getByRole("button", { name: "즉시 청산" });
  await expect(mobileClose).toBeEnabled();
  expect((await mobileClose.boundingBox())?.height).toBeGreaterThanOrEqual(48);
  await page.screenshot({ path: path.join(shots, "manual-close-mobile.png") });
  await mobileClose.click();
  await expect.poll(async () => (await call(page, "virtual", isolation)).data?.view.session.closed.length).toBe(1);
  const closed = (await call(page, "virtual", isolation)).data!.view.session.closed[0]!;
  expect(closed.practice).toEqual(manual.session.practice);
  expect(closed.entryFee + closed.exitFee).toBeCloseTo(.16);
  expect((await call(page, "virtual", isolation, { action: "skip", opportunityId: "not-real", actionId: "wait" })).data?.view.session.skips).toHaveLength(0);
  await page.setViewportSize({ width: 1366, height: 768 });
  await action("short").click();
  await expect(action("close")).toBeEnabled();
  const short = (await call(page, "virtual", isolation)).data!.view.session.positions[0]!;
  expect(short.side).toBe("short");
  expect(short.entryPrice).toBeGreaterThan(110.04);
  await page.getByRole("button", { name: "성과 분석", exact: true }).click();
  await expect(page.locator(".arena-v2-quick-close")).toBeVisible();
  await call(page, "virtual", isolation, { action: "fixture", fixture: "take_profit", sessionId: sid });
  await expect.poll(async () => (await call(page, "virtual", isolation)).data?.view.session.closed.length).toBe(2);
  // This fixed 110.04 ask is below the synthetic BTC short, unlike the legacy fixture entry near 100.
  expect((await call(page, "virtual", isolation)).data?.view.session.closed.at(-1)).toMatchObject({ reason: "take_profit", exitPrice: 110.04 });
  await expect(page.locator(".arena-v2-quick-close")).toHaveCount(0);
  await page.getByRole("button", { name: "매매", exact: true }).click();
  await endFromTrade(page);
  const endedEntry = await call(page, "virtual", isolation, { action: "enter", side: "long", actionId: "ended", sessionId: sid });
  expect(endedEntry.data?.result?.ok).toBe(false);
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await expect(gameplay).toBeEnabled();
  await gameplay.selectOption("condition_based");
  await page.getByRole("button", { name: "세션", exact: true }).click();
  await page.getByRole("button", { name: "새 세션 시작" }).click();
  await expect(page.getByTestId("arena-v2-header")).toContainText("기존 가상 시세 · 모의 자금");
  await expect.poll(async () => (await call(page, "virtual", isolation)).data?.view.session.practice.gameplayMode).toBe("condition_based");
  await expect(action("long")).toBeDisabled();
  await expect(action("short")).toBeDisabled();
  const conditioned = (await call(page, "virtual", isolation)).data!.view.session;
  expect(conditioned.id).not.toBe(sid);
  const conditionReject = await call(page, "virtual", isolation, { action: "enter", side: "long", actionId: "neutral", sessionId: conditioned.id });
  expect(conditionReject.data?.result?.ok).toBe(false);
  await page.screenshot({ path: path.join(shots, "conditional-neutral-desktop.png") });
  await page.getByRole("button", { name: "거래 기록", exact: true }).click();
  await page.getByLabel("시세 출처 필터").selectOption("virtual");
  await page.getByLabel("매매 방식 필터").selectOption("free_manual");
  await page.getByLabel("시장 시나리오 필터").selectOption("range");
  await expect(page.getByTestId("arena-journal-practice")).toHaveCount(2);
  await expect(page.getByTestId("arena-journal-practice").first()).toContainText("가상 연습 · 자유 매매 · 횡보장");
  await page.screenshot({ path: path.join(shots, "filtered-journal.png") });
  await page.getByRole("button", { name: "성과 분석", exact: true }).click();
  await expect(page.getByLabel("표시 세션")).toHaveValue(sid);
  await expect(page.getByTestId("scalp-performance")).toContainText("2건");
  await page.getByLabel("시세 출처 필터").selectOption("live_paper");
  await expect(page.getByText("선택한 분류에 해당하는 세션이 없습니다.")).toBeVisible();
  await page.getByLabel("시세 출처 필터").selectOption("virtual");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId("arena-record-scope").scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.screenshot({ path: path.join(shots, "filtered-performance-mobile.png") });
  expect(safety).toEqual({ orderRequests: [], pageErrors: [] });
});

test("isolated Arena Paper fills restore and close without exchange orders", async ({ page }) => {
  const safety = observeSafety(page);
  await loginAsE2eCeo(page);
  const isolation = `s24-flow-${Date.now()}`;
  const route = `/scalp-arena?market=virtual&isolation=${isolation}&lab=1`;
  await page.setViewportSize({ width: 390, height: 616 });
  await page.goto(route);
  await page.getByLabel("매매 방식", { exact: true }).selectOption("free_manual");
  await page.getByLabel("시장 시나리오", { exact: true }).selectOption("range");
  await page.getByRole("button", { name: "격리 내부 시험만 허용" }).click();
  const controls = page.getByTestId("arena-v2-mobile-actionbar");
  for (const side of ["long", "short"] as const) {
    await controls.locator(`[data-action=${side}]`).click();
    const view = (await call(page, "virtual", isolation)).data?.view;
    expect(view?.session.positions[0]?.side).toBe(side);
    await page.reload();
    const close = controls.getByRole("button", { name: "즉시 청산" });
    await expect(close).toBeEnabled();
    expect((await call(page, "virtual", isolation)).data?.view.session.positions[0]?.id).toBe(view?.session.positions[0]?.id);
    await close.click();
    await expect.poll(async () => (await call(page, "virtual", isolation)).data?.view.session.positions.length).toBe(0);
  }
  expect((await call(page, "virtual", isolation)).data?.view.session.closed.map((position) => position.side).sort()).toEqual(["long", "short"]);
  expect(safety.orderRequests).toEqual([]);
  expect(safety.pageErrors).toEqual([]);
});

test("Binance public simulation: manual and condition modes share actual quotes and recover after a disconnect", async ({ page }, info) => {
  const shots = process.env.REXTORA_STEP24_EVIDENCE ?? info.outputPath("screenshots");
  test.setTimeout(120_000);
  fs.mkdirSync(shots, { recursive: true });
  const safety = observeSafety(page);
  await loginAsE2eCeo(page);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/scalp-arena?market=live_paper");
  const gameplay = page.getByLabel("매매 방식", { exact: true });
  const existing = (await call(page, "live_paper", "")).data?.view?.session;
  if (existing) {
    expect(existing.status).toBe("ended");
    await expect(page.getByTestId("arena-v2-ready")).toBeVisible();
    await page.getByRole("button", { name: "설정", exact: true }).click();
  }
  await expect(gameplay).toHaveValue("condition_based");
  await expect(page.getByLabel("시장 시나리오", { exact: true })).toHaveCount(0);
  await gameplay.selectOption("free_manual");
  await page.screenshot({ path: path.join(shots, "public-setup.png") });
  if (existing) {
    await page.getByRole("button", { name: "세션", exact: true }).click();
    await page.getByRole("button", { name: "새 세션 시작" }).click();
  } else {
    await page.getByRole("button", { name: "Paper Trading 시작" }).click();
  }
  await expect(page.getByTestId("arena-v2-header")).toContainText("바이낸스 실제 시세 · 모의 자금");
  const fresh = () => call(page, "live_paper", "");
  const feedStatus = async () => (await call(page, "live_paper", "", { action: "feed-status" })).data!.feed!;
  const expectFeedRecovery = async (before: Feed) => {
    // Book and trade streams have separate connections; a fresh quote alone is not full recovery.
    await expect.poll(async () => {
      const feed = await feedStatus();
      return [feed.openedPublic > before.openedPublic, feed.openedMarket > before.openedMarket,
        feed.appliedBookUpdates > before.appliedBookUpdates, feed.appliedTrades > before.appliedTrades];
    }, { timeout: 30_000 }).toEqual([true, true, true, true]);
    const feed = await feedStatus();
    console.log("STEP24_RECONNECT_COUNTS " + JSON.stringify({ before, after: feed, publicDelta: feed.openedPublic - before.openedPublic, marketDelta: feed.openedMarket - before.openedMarket }));
    expect(feed.openedPublic - before.openedPublic).toBe(1);
    expect(feed.openedMarket - before.openedMarket).toBe(1);
    return feed;
  };
  await expect.poll(async () => (await fresh()).data?.view?.entryBlocks?.long, { timeout: 30_000 }).toBeNull();
  const active = (await fresh()).data!.view;
  expect(active.session.practice).toEqual({ marketSource: "live_paper", gameplayMode: "free_manual", syntheticScenario: null });
  expect(active.session.markets[active.session.selectedSymbol]?.source).toBe("binance-public");
  const beforeResize = await feedStatus();
  await page.setViewportSize({ width: 390, height: 616 });
  await page.setViewportSize({ width: 720, height: 900 });
  await page.setViewportSize({ width: 1366, height: 768 });
  const afterResize = await feedStatus();
  expect([afterResize.openedPublic, afterResize.openedMarket]).toEqual([beforeResize.openedPublic, beforeResize.openedMarket]);
  await page.locator('[data-testid="arena-v2-actions"] [data-action="long"]').click();
  const close = page.locator('[data-testid="arena-v2-actions"] [data-action="close"]');
  await expect(close).toBeEnabled();
  await close.click();
  await expect.poll(async () => (await fresh()).data?.view.session.closed.length).toBe(1);

  const before = await feedStatus();
  expect((await call(page, "live_paper", "", { action: "drop-feed" })).status).toBe(200);
  await expect.poll(async () => (await fresh()).data?.view.entryBlocks?.long?.category,
    { timeout: 9_000, intervals: [250] }).toBe("technical");
  const deny = await call(page, "live_paper", "", { action: "enter", side: "long", actionId: "step24-disconnected" });
  expect(deny.data?.result?.ok).toBe(false);
  await expect.poll(async () => (await fresh()).data?.view.entryBlocks?.long, { timeout: 30_000 }).toBeNull();
  await expectFeedRecovery(before);
  await page.reload();
  await expect(page.getByTestId("arena-v2-header")).toContainText("바이낸스 실제 시세 · 모의 자금");
  await expect.poll(async () => (await fresh()).data?.view.session.practice.gameplayMode).toBe("free_manual");
  await expect(page).toHaveURL(/market=live_paper/);
  await endFromTrade(page);
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await gameplay.selectOption("condition_based");
  await page.getByRole("button", { name: "세션", exact: true }).click();
  await page.getByRole("button", { name: "새 세션 시작" }).click();
  await expect(page.getByTestId("arena-v2-header")).toContainText("바이낸스 실제 시세 · 모의 자금");
  await expect.poll(async () => (await fresh()).data?.view.session.practice.gameplayMode).toBe("condition_based");
  await expect.poll(async () => (await fresh()).data?.view.session.markets.BTCUSDT?.bookValid, { timeout: 30_000 }).toBe(true);
  const conditioned = (await fresh()).data!.view;
  expect(conditioned.session.practice).toEqual({ marketSource: "live_paper", gameplayMode: "condition_based", syntheticScenario: null });
  const observed = conditioned.session.quotes[conditioned.session.selectedSymbol]?.direction;
  if (observed !== "long") expect(conditioned.entryBlocks?.long?.category).toBe("observation");
  if (observed !== "short") expect(conditioned.entryBlocks?.short?.category).toBe("observation");
  await page.screenshot({ path: path.join(shots, "public-conditional.png") });
  const beforeConditionDrop = await feedStatus();
  expect((await call(page, "live_paper", "", { action: "drop-feed" })).status).toBe(200);
  await expect.poll(async () => {
    const view = (await fresh()).data?.view;
    return [view?.entryBlocks?.long?.category, view?.entryBlocks?.short?.category];
  }, { timeout: 9_000, intervals: [250] }).toEqual(["technical", "technical"]);
  const conditionalDeny = await call(page, "live_paper", "", { action: "enter", side: "short", actionId: "step24-condition-disconnected", sessionId: conditioned.session.id });
  expect(conditionalDeny.data?.result?.ok).toBe(false);
  expect(conditionalDeny.data?.view.session.positions).toHaveLength(0);
  await expect.poll(async () => (await fresh()).data?.view.session.markets.BTCUSDT?.source, { timeout: 30_000 }).toBe("binance-public");
  await expectFeedRecovery(beforeConditionDrop);
  await endFromTrade(page);
  expect(safety).toEqual({ orderRequests: [], pageErrors: [] });
  console.log("STEP24_PUBLIC_RECOVERY " + JSON.stringify({ reconnectsPerDrop: { public: 1, market: 1 }, manualBlockedWhileDisconnected: deny.data?.result?.ok === false, conditionBlockedWhileDisconnected: conditionalDeny.data?.result?.ok === false, source: "binance-public" }));
});
