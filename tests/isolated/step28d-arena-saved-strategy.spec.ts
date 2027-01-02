import { test, expect } from "@playwright/test";
import { GENERIC_SEARCH_BASELINE_PARAMS } from "../../src/lib/rextora/strategy/safeV44Params";
import { loginAsE2eCeo } from "../e2e/e2eAuth";

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`격리 저장 전략 선택과 세션 ${viewport.width}`, async ({ page, context, playwright, baseURL }, testInfo) => {
    if (process.env.REXTORA_STEP28D_BROWSER !== "1" || !baseURL || !/^http:\/\/127\.0\.0\.1:32\d\d$/.test(baseURL)) throw new Error("isolated origin required");
    await page.setViewportSize(viewport);
    const openJournal = () => viewport.width < 600
      ? page.getByTestId("arena-v2-bottom-nav").getByRole("button", { name: /기록/ }).click()
      : page.getByRole("button", { name: "거래 기록", exact: true }).first().click();
    await loginAsE2eCeo(page, baseURL);
    const headers = { Origin: baseURL };
    const params = { ...GENERIC_SEARCH_BASELINE_PARAMS, ema_fast: 5, ema_mid: 10, ema_slow: 20, slope_lookback: 10 };
    const created = await context.request.post("/api/rextora/strategies", { headers, data: {
      action: "create", name: `격리 SAFE ${viewport.width}`, strategyType: "safe_params", timeframe: "1m", params,
    } });
    expect(created.ok()).toBe(true);
    const strategy = (await created.json()).data;
    const isolation = `step28d-${viewport.width}`;
    const query = `mode=virtual&isolation=${isolation}`;
    const guest = await playwright.request.newContext({ baseURL });
    try {
      expect((await guest.get(`/api/rextora/scalp-arena?${query}&savedStrategyOptions=1`)).status()).toBe(401);
      const otherLogin = await guest.post("/api/rextora/auth/login", { headers, data: { username: "step28d_other", password: "isolated-test-only-28d" } });
      expect(otherLogin.ok()).toBe(true);
      const otherOptions = await guest.get(`/api/rextora/scalp-arena?${query}&savedStrategyOptions=1`);
      expect((await otherOptions.json()).data.options.some((o: { id: string }) => o.id === strategy.id)).toBe(false);
      const cross = await guest.post("/api/rextora/scalp-arena", { headers, data: { action: "start", mode: "virtual", isolation,
        savedStrategy: { id: strategy.id, paramsHash: strategy.paramsHash, symbol: "BTCUSDT" } } });
      expect(cross.status()).toBe(400);
      const live = await context.request.post("/api/rextora/scalp-arena", { headers, data: { action: "start", mode: "live_paper", isolation,
        savedStrategy: { id: strategy.id, paramsHash: strategy.paramsHash, symbol: "BTCUSDT" } } });
      expect(live.status()).toBe(403);
      await page.goto(`/scalp-arena?lab=1&market=virtual&isolation=${isolation}`);
      await page.getByLabel("전략 실행 방식").selectOption("saved");
      await page.getByLabel("저장 전략", { exact: true }).selectOption(strategy.id);
      await expect(page.getByText(strategy.paramsHash, { exact: false })).toBeVisible();
      await page.getByText("실행 파라미터 보기").click();
      await expect(page.getByText("느린 이동평균 기간")).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath("saved-strategy-selection.png") });
      await page.locator(".v2-start-button").click();
      await expect.poll(async () => {
        const response = await context.request.get(`/api/rextora/scalp-arena?${query}`);
        return (await response.json()).data.view?.session.savedStrategy?.id;
      }).toBe(strategy.id);
      const active = await (await context.request.get(`/api/rextora/scalp-arena?${query}`)).json();
      expect(active.data.view.session.savedStrategy.params).toEqual(params);
      expect((await (await guest.get(`/api/rextora/scalp-arena?${query}`)).json()).data.view).toBeNull();
      const manual = await context.request.post("/api/rextora/scalp-arena", { headers, data: { action: "enter", mode: "virtual", isolation,
        side: "long", actionId: "step28d-manual" } });
      expect((await manual.json()).data.result.ok).toBe(false);
      await page.screenshot({ path: testInfo.outputPath("saved-strategy-running.png") });
      await expect(page.getByText(strategy.paramsHash, { exact: false }).first()).toBeVisible();
      await expect(page.getByText("자동 진입은 별도의 저장 전략 확정 봉 신호로만 판단합니다.", { exact: false })).toHaveText(/저장 전략 확정 봉 신호/);
      // Existing isolated market fixture; the strategy still decides and Arena executes.
      const fixture = await context.request.post("/api/rextora/scalp-arena", { headers, data: {
        action: "fixture", mode: "virtual", isolation, fixture: "take_profit",
      } });
      expect(fixture.ok()).toBe(true);
      await expect.poll(async () => {
        const response = await context.request.get(`/api/rextora/scalp-arena?${query}`);
        const view = (await response.json()).data.view;
        return (view?.session.positions.length ?? 0) + (view?.session.closed.length ?? 0);
      }).toBeGreaterThan(0);
      const traded = await (await context.request.get(`/api/rextora/scalp-arena?${query}`)).json();
      const position = traded.data.view.session.positions[0];
      if (position) {
        const denied = await context.request.post("/api/rextora/scalp-arena", { headers, data: {
          action: "protect", mode: "virtual", isolation, positionId: position.id, slPrice: 1,
        } });
        expect((await denied.json()).data.result.ok).toBe(false);
        const close = await context.request.post("/api/rextora/scalp-arena", { headers, data: {
          action: "close", mode: "virtual", isolation, positionId: position.id, actionId: "step28d-ui-close",
        } });
        expect((await close.json()).data.result.ok).toBe(true);
      }
      await openJournal();
      await expect(page.getByTestId("arena-journal-practice").first()).toContainText(strategy.paramsHash);
      await page.getByRole("button", { name: "세션 종료", exact: true }).first().click();
      await page.getByRole("button", { name: "세션 종료 확인" }).click();
      await page.reload();
      await openJournal();
      await expect(page.getByTestId("arena-journal-practice").first()).toContainText(strategy.paramsHash);
    } finally {
      await guest.dispose();
      await context.request.post("/api/rextora/scalp-arena", { headers, timeout: 3000, data: { action: "close", mode: "virtual", isolation, actionId: "step28d-close" } }).catch(() => undefined);
      await context.request.post("/api/rextora/scalp-arena", { headers, timeout: 3000, data: { action: "end", mode: "virtual", isolation } }).catch(() => undefined);
    }
  });
}
