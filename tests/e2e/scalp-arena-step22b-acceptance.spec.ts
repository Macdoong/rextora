import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

const evidenceRoot = process.env.REXTORA_STEP22B_EVIDENCE_ROOT
  ? path.resolve(process.env.REXTORA_STEP22B_EVIDENCE_ROOT)
  : path.join(process.cwd(), "data/rextora/scalp-arena-research/reports/step22b-screenshots/after");
const motionRoot = process.env.REXTORA_STEP22B_MOTION_ROOT
  ? path.resolve(process.env.REXTORA_STEP22B_MOTION_ROOT)
  : path.join(process.cwd(), "data/rextora/scalp-arena-research/reports/step22b-motion/after");

test.use({ video: "on" });

type BrowserSessionState = {
  id: string | null;
  status: string | null;
  cash: number;
  equity: number;
  trailGapPct: number | null;
  positions: Array<{ id: string; side: string; unrealized?: number; margin: number; breakevenArmed: boolean; trailArmed: boolean; trailActivationArmed: boolean }>;
  closed: Array<{ id: string; reason: string; grossPnl: number; entryFee: number; exitFee: number; funding: number; netPnl: number; exitPrice: number }>;
  actionIds: string[];
  skips: number;
};

async function readSession(page: Page, isolation: string): Promise<BrowserSessionState> {
  return page.evaluate(async (id) => {
    const response = await fetch(`/api/rextora/scalp-arena?mode=virtual&isolation=${encodeURIComponent(id)}`, { cache: "no-store" });
    const json = await response.json() as { data?: { view?: { equity?: number; session?: {
      id?: string; status?: string; cash?: number;
      trailGapPct?: number | null;
      positions?: Array<{ id?: string; side?: string; margin?: number; breakevenArmed?: boolean; trailArmed?: boolean; trailActivationArmed?: boolean }>;
      closed?: Array<{ id?: string; reason?: string; grossPnl?: number; entryFee?: number; exitFee?: number; funding?: number; netPnl?: number; exitPrice?: number }>;
      actionIds?: string[]; skips?: unknown[];
    } } } };
    const view = json.data?.view;
    const session = view?.session;
    return {
      id: session?.id ?? null,
      status: session?.status ?? null,
      cash: session?.cash ?? 0,
      equity: view?.equity ?? 0,
      trailGapPct: session?.trailGapPct ?? null,
      positions: (session?.positions ?? []).map((position) => ({
        id: position.id ?? "", side: position.side ?? "", margin: position.margin ?? 0,
        breakevenArmed: position.breakevenArmed ?? false,
        trailArmed: position.trailArmed ?? false,
        trailActivationArmed: position.trailActivationArmed ?? false,
      })),
      closed: (session?.closed ?? []).map((trade) => ({
        id: trade.id ?? "", reason: trade.reason ?? "", grossPnl: trade.grossPnl ?? 0,
        entryFee: trade.entryFee ?? 0, exitFee: trade.exitFee ?? 0,
        funding: trade.funding ?? 0, netPnl: trade.netPnl ?? 0, exitPrice: trade.exitPrice ?? 0,
      })),
      actionIds: session?.actionIds ?? [],
      skips: session?.skips?.length ?? 0,
    };
  }, isolation);
}

async function chooseFixture(page: Page, name: string) {
  const details = page.getByTestId("arena-v2-fixtures");
  if (!await details.evaluate((node) => (node as HTMLDetailsElement).open)) await details.locator("summary").click();
  await details.getByRole("button", { name: name.replaceAll("_", " "), exact: true }).click();
}

async function configureTrailGap(page: Page, isolation: string, value: number) {
  await page.getByRole("button", { name: "설정", exact: true }).click();
  const settings = page.getByTestId("arena-v2-settings").getByTestId("scalp-trade-settings");
  await settings.locator('input[name="trailGapPct"]').fill(String(value));
  await settings.getByRole("button", { name: "저장", exact: true }).click();
  await expect.poll(async () => (await readSession(page, isolation)).trailGapPct).toBe(value);
  await page.getByRole("button", { name: "매매", exact: true }).click();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible();
}

async function captureMotion(page: Page, selector: string, name: string) {
  const card = page.locator(selector).first();
  await expect(card).toBeVisible();
  await card.screenshot({ path: path.join(motionRoot, `${name}-observed.png`) });
  await page.waitForTimeout(140);
  await card.screenshot({ path: path.join(motionRoot, `${name}-140ms.png`) });
  await page.waitForTimeout(380);
  await card.screenshot({ path: path.join(motionRoot, `${name}-520ms.png`) });
}

test("STEP 22-B: isolated short protection, receipts, accounting, and event motion", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  fs.mkdirSync(evidenceRoot, { recursive: true });
  fs.mkdirSync(motionRoot, { recursive: true });
  await loginAsE2eCeo(page);
  await page.setViewportSize({ width: 1366, height: 768 });
  const isolation = `step22b-short-${Date.now()}`;
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(`/scalp-arena-v2?isolation=${encodeURIComponent(isolation)}&lab=1`);
  await expect(page.getByTestId("arena-v2-start")).toBeVisible();
  await page.getByLabel("매매 방식", { exact: true }).selectOption("condition_based");
  await page.getByRole("button", { name: "가상 세션 시작" }).click();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("arena-v2-quote-time")).toContainText(/\d{2}:\d{2}:\d{2}/);
  await expect(page.getByTestId("arena-v2-chart")).toContainText("봉 시작 KST");
  const startState = await readSession(page, isolation);
  expect(startState.status).toBe("running");
  expect(startState.positions).toHaveLength(0);
  const emptyPosition = page.getByTestId("arena-v2-position").last();
  await expect(emptyPosition).toContainText("열린 포지션 없음");
  await expect(page.getByTestId("arena-protection-trailing")).toHaveAttribute("data-state", "waiting");

  const openShort = async () => {
    await chooseFixture(page, "short");
    const action = page.locator('[data-testid="arena-v2-actions"] [data-action="short"]');
    await expect(action).toBeEnabled({ timeout: 15_000 });
    await action.focus();
    await expect(action).toBeFocused();
    await action.click();
    const card = page.locator(".v2-position-card.is-open");
    await expect(card).toBeVisible({ timeout: 10_000 });
    await expect(card).toContainText("숏 포지션");
    await expect(card).toContainText("미실현 순손익");
    await expect(card).toContainText("증거금 수익률");
    await expect(page.locator('[data-testid="arena-v2-actions"] [data-action="close"]')).toBeEnabled();
    return card;
  };

  const shortCard = await openShort();
  await expect(shortCard).toHaveAttribute("data-cue", "short");
  const entryMotion = await shortCard.evaluate((node) => ({ animation: getComputedStyle(node).animationName, duration: getComputedStyle(node).animationDuration, iterations: getComputedStyle(node).animationIterationCount }));
  expect(entryMotion).toMatchObject({ animation: "v2-confirm", duration: "0.48s", iterations: "1" });
  await shortCard.screenshot({ path: path.join(motionRoot, "short-entry-observed.png") });
  const openState = await readSession(page, isolation);
  expect(openState.positions).toHaveLength(1);
  expect(openState.positions[0]?.side).toBe("short");
  expect(await page.evaluate(() => document.fonts.size)).toBeGreaterThanOrEqual(0);
  await expect(page.getByTestId("arena-protection-take-profit")).toHaveAttribute("data-state", "active");
  await expect(page.getByTestId("arena-protection-stop-loss")).toContainText("초기 설정");
  const desktopRects = await page.evaluate(async () => {
    // Playwright can scroll when it clicks the lab disclosure and action buttons.
    window.scrollTo({ top: 0, behavior: "instant" });
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    const get = (selector: string) => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const rect = node.getBoundingClientRect();
      return { top: Math.round(rect.top), bottom: Math.round(rect.bottom), withinViewport: rect.top >= 0 && rect.bottom <= innerHeight };
    };
    return { scrollY: window.scrollY, position: get(".v2-position-card.is-open"), close: get('[data-testid="arena-v2-actions"] [data-action="close"]') };
  });
  expect(desktopRects.scrollY).toBe(0);
  expect(desktopRects.position?.withinViewport, JSON.stringify(desktopRects)).toBe(true);
  expect(desktopRects.close?.withinViewport, JSON.stringify(desktopRects)).toBe(true);
  fs.writeFileSync(path.join(evidenceRoot, "position-short-first-viewport-1366x768.json"), JSON.stringify(desktopRects, null, 2) + "\n");
  await page.screenshot({ path: path.join(evidenceRoot, "position-short-1366x768.png") });
  await page.waitForTimeout(140);
  await shortCard.screenshot({ path: path.join(motionRoot, "short-entry-140ms.png") });
  await page.waitForTimeout(380);
  await shortCard.screenshot({ path: path.join(motionRoot, "short-entry-520ms.png") });

  const finishOn = async (fixture: string, reason: string, cue: string, motionName: string) => {
    await chooseFixture(page, fixture);
    await expect.poll(async () => (await readSession(page, isolation)).closed.at(-1)?.reason).toBe(reason);
    await expect(page.locator(".v2-position-card.is-open")).toHaveCount(0);
    const protection = page.getByTestId("arena-v2-protection");
    await expect(protection).toHaveAttribute("data-cue", cue, { timeout: 15_000 });
    const state = await readSession(page, isolation);
    const trade = state.closed.at(-1)!;
    expect(Math.abs(trade.netPnl - (trade.grossPnl - trade.exitFee - trade.funding))).toBeLessThanOrEqual(0.011);
    expect(state.cash).toBeCloseTo(state.equity, 2);
    await captureMotion(page, '[data-testid="arena-v2-protection"]', motionName);
    return trade;
  };

  const shortTake = await finishOn("stop", "take_profit", "takeProfit", "short-take-profit");
  expect(shortTake.exitPrice).toBe(90.04);
  await expect(page.getByTestId("arena-protection-take-profit")).toHaveAttribute("data-state", "triggered");

  await openShort();
  const shortStop = await finishOn("take_profit", "stop_loss", "stop", "short-stop-loss");
  expect(shortStop.exitPrice).toBe(110.04);
  await expect(page.getByTestId("arena-protection-stop-loss")).toHaveAttribute("data-state", "triggered");

  await configureTrailGap(page, isolation, 0);
  await openShort();
  await chooseFixture(page, "short_arm");
  await expect.poll(async () => (await readSession(page, isolation)).positions[0]?.breakevenArmed).toBe(true);
  await expect(page.getByTestId("arena-protection-breakeven")).toHaveAttribute("data-state", "active");
  await expect(page.getByTestId("arena-v2-protection")).toHaveAttribute("data-cue", "breakeven", { timeout: 15_000 });
  await captureMotion(page, '[data-testid="arena-v2-protection"]', "short-breakeven-activation");
  const shortBreakeven = await finishOn("short_be_exit", "breakeven", "breakevenExit", "short-breakeven-exit");
  expect(shortBreakeven.exitPrice).toBe(100);
  await expect(page.getByTestId("arena-protection-breakeven")).toHaveAttribute("data-state", "triggered");

  await configureTrailGap(page, isolation, 0.35);
  await openShort();
  await chooseFixture(page, "short_arm");
  await expect.poll(async () => (await readSession(page, isolation)).positions[0]?.trailArmed).toBe(true);
  await expect(page.getByTestId("arena-protection-trailing")).toHaveAttribute("data-state", "active");
  await expect(page.getByTestId("arena-v2-protection")).toHaveAttribute("data-cue", "trail", { timeout: 15_000 });
  await captureMotion(page, '[data-testid="arena-v2-protection"]', "short-trail-activation");
  const shortTrail = await finishOn("short_trail_exit", "trail", "trailExit", "short-trail-exit");
  expect(shortTrail.exitPrice).toBe(99.9);
  await expect(page.getByTestId("arena-protection-trailing")).toHaveAttribute("data-state", "triggered");

  await openShort();
  const closeButton = page.locator('[data-testid="arena-v2-actions"] [data-action="close"]');
  await closeButton.click();
  await expect.poll(async () => (await readSession(page, isolation)).closed.at(-1)?.reason).toBe("manual");
  await expect(page.locator(".v2-position-card.is-open")).toHaveCount(0);
  await expect(page.getByTestId("arena-v2-position").last()).toHaveAttribute("data-cue", "close");
  await captureMotion(page, '[data-testid="arena-v2-protection"]', "manual-close");
  const settled = await readSession(page, isolation);
  expect(settled.positions).toHaveLength(0);
  expect(settled.closed).toHaveLength(5);
  expect(new Set(settled.closed.map((trade) => trade.id)).size).toBe(5);
  expect(new Set(settled.actionIds).size).toBe(settled.actionIds.length);

  await page.getByRole("button", { name: "세션 종료 및 결과 보기" }).click();
  await page.getByRole("button", { name: "세션 종료 확인" }).click();
  await expect(page.getByTestId("arena-v2-sessions")).toBeVisible({ timeout: 15_000 });
  const currentSession = page.getByTestId("arena-v2-current-session");
  await expect(currentSession).toHaveAttribute("data-cue", "end");
  await captureMotion(page, '[data-testid="arena-v2-current-session"]', "session-complete");
  await expect(page.getByTestId("arena-v2-current-session")).toContainText("종료");
  expect(pageErrors).toEqual([]);
  console.log("STEP22B_SHORT_ACCEPTANCE " + JSON.stringify({ isolation, startState, openState, desktopRects, entryMotion, closedReasons: settled.closed.map((trade) => trade.reason), fees: settled.closed.map((trade) => trade.entryFee + trade.exitFee), actionCount: settled.actionIds.length, pageErrors }));
  const video = testInfo.video;
  if (video) await video.saveAs(path.join(motionRoot, "arena-v2-short-protection-flow.webm"));
});

test("STEP 22-B: effect controls invoke mocked browser APIs and persist safely after reload", async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    type EffectWindow = Window & { __arenaAudioFrequencies?: number[]; __arenaVibrations?: Array<number | number[]> };
    const state = window as EffectWindow;
    state.__arenaAudioFrequencies = [];
    state.__arenaVibrations = [];
    class MockAudioContext {
      currentTime = 0;
      destination = {};
      createOscillator() {
        const context = this;
        return { frequency: { value: 0 }, type: "sine", connect() {}, start() { state.__arenaAudioFrequencies?.push(this.frequency.value); }, stop() { void context; } };
      }
      createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
      resume() { return Promise.resolve(); }
    }
    Object.defineProperty(window, "AudioContext", { configurable: true, value: MockAudioContext });
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: (pattern: number | number[]) => { state.__arenaVibrations?.push(pattern); return true; } });
  });
  await loginAsE2eCeo(page);
  const isolation = `step22b-effects-${Date.now()}`;
  const url = `/scalp-arena-v2?isolation=${encodeURIComponent(isolation)}`;
  await page.goto(url);
  await page.getByRole("button", { name: "가상 세션 시작" }).click();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("tab", { name: "화면 · 효과" }).click();
  const preferences = page.getByTestId("scalp-effect-settings");
  const sound = preferences.getByRole("checkbox", { name: "효과음" });
  const haptic = preferences.getByRole("checkbox", { name: "진동" });
  const levels = [
    ["끄기", false, false], ["최소", false, true], ["보통", true, true], ["풍부", true, true],
  ] as const;
  for (const [label, expectedSound, expectedHaptic] of levels) {
    await preferences.getByRole("radio", { name: label }).click();
    await expect(sound).toBeChecked({ checked: expectedSound });
    await expect(haptic).toBeChecked({ checked: expectedHaptic });
  }
  await expect(preferences.getByTestId("scalp-sound-test")).toBeEnabled();
  await preferences.getByTestId("scalp-sound-test").click();
  await expect.poll(() => page.evaluate(() => (window as Window & { __arenaAudioFrequencies?: number[] }).__arenaAudioFrequencies?.length ?? 0)).toBeGreaterThan(0);
  await preferences.getByTestId("scalp-haptic-test").click();
  await expect.poll(() => page.evaluate(() => (window as Window & { __arenaVibrations?: unknown[] }).__arenaVibrations?.length ?? 0)).toBeGreaterThan(0);
  const slider = preferences.getByRole("slider", { name: "효과음 음량" });
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  const changedVolume = Number(await slider.inputValue());
  expect(changedVolume).toBeGreaterThan(0.4);
  await sound.uncheck();
  await haptic.uncheck();
  await page.reload();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("tab", { name: "화면 · 효과" }).click();
  const reloaded = page.getByTestId("scalp-effect-settings");
  await expect(reloaded.getByRole("radio", { name: "풍부" })).toHaveAttribute("aria-checked", "true");
  await expect(reloaded.getByRole("checkbox", { name: "효과음" })).not.toBeChecked();
  await expect(reloaded.getByRole("checkbox", { name: "진동" })).not.toBeChecked();
  await expect(reloaded.getByRole("slider", { name: "효과음 음량" })).toHaveValue(String(changedVolume));
  await expect(reloaded.getByTestId("scalp-sound-test")).toBeDisabled();
  await expect(reloaded.getByTestId("scalp-haptic-test")).toBeDisabled();
  console.log("STEP22B_EFFECT_API_MOCKS " + JSON.stringify(await page.evaluate(() => ({ audioFrequencies: (window as Window & { __arenaAudioFrequencies?: number[] }).__arenaAudioFrequencies, vibrationCount: (window as Window & { __arenaVibrations?: unknown[] }).__arenaVibrations?.length }))));
});

test("STEP 22-B: authenticated shell and existing customer routes remain reachable without live actions", async ({ page }) => {
  test.setTimeout(180_000);
  for (const route of ["/scalp-arena", "/scalp-arena-v2"]) {
    const guest = await page.request.get(route, { maxRedirects: 0 });
    expect(guest.status()).toBe(307);
    const login = new URL(guest.headers().location!, "http://127.0.0.1:3100");
    expect(login.pathname).toBe("/login");
    expect(login.searchParams.get("next")).toBe(route);
  }
  const invalidSession = await page.request.get("/scalp-arena-v2", {
    maxRedirects: 0,
    headers: { Cookie: "rextora_session=invalid-for-step23" },
  });
  expect(invalidSession.status()).toBe(307);
  expect(invalidSession.headers().location).toBe("/login");
  await loginAsE2eCeo(page);
  const pageErrors: string[] = [];
  const documentErrors: Array<{ path: string; status: number }> = [];
  const orderRequests: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", (response) => {
    if (response.request().resourceType() === "document" && response.status() >= 500) documentErrors.push({ path: new URL(response.url()).pathname, status: response.status() });
  });
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    if (/order|\/api\/rextora\/bot\/start|\/api\/bot\/start|\/live-trading\/activate/i.test(request.url())) orderRequests.push(new URL(request.url()).pathname);
  });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/dashboard");
  await expect(page.locator('a[href="/scalp-arena"]').first()).toBeVisible();
  await page.locator('a[href="/scalp-arena"]').first().click();
  await expect(page).toHaveURL(/\/scalp-arena(?:\?|$)/);
  await expect(page.getByTestId("arena-v2")).toBeVisible();
  await expect(page).toHaveTitle("REXTORA ARENA");
  await expect(page.getByRole("link", { name: "Rextora Arena 홈" })).toHaveAttribute("href", "/scalp-arena");
  const redirect = await page.request.get("/scalp-arena-v2?flag=a&flag=b&value=%26", { maxRedirects: 0 });
  expect(redirect.status()).toBe(308);
  expect(redirect.headers().location).toBe("/scalp-arena?flag=a&flag=b&value=%26");
  await page.goto("/scalp-arena-v2");
  await expect(page).toHaveURL(/\/scalp-arena$/);
  await expect(page.getByTestId("arena-v2-start")).toBeVisible();
  await expect(page.getByRole("link", { name: "운영센터로 돌아가기" })).toHaveAttribute("href", "/dashboard");
  await page.getByRole("link", { name: "운영센터로 돌아가기" }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\?|$)/);

  const routes = [
    "/dashboard", "/scalp-arena", "/scalp-arena-v2", "/ai-desk", "/strategy-search", "/results",
    "/backtest", "/paper-trading", "/live-trading", "/risk", "/settings", "/admin", "/strategies?expert=1",
  ];
  const visited: string[] = [];
  for (const route of routes) {
    await page.goto(route);
    await expect(page.locator("body")).not.toContainText("Application error");
    await expect(page.locator("body")).not.toContainText("Internal Server Error");
    await expect(page.locator("body")).not.toBeEmpty();
    visited.push(new URL(page.url()).pathname + new URL(page.url()).search);
  }
  expect(visited).toHaveLength(routes.length);
  expect(documentErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(orderRequests).toEqual([]);
  console.log("STEP22B_ROUTE_SMOKE " + JSON.stringify({ visited, pageErrors, documentErrors, orderRequests }));
});
