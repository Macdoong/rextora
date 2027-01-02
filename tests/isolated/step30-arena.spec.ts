import { expect, test } from "@playwright/test";
import { GENERIC_SEARCH_BASELINE_PARAMS } from "../../src/lib/rextora/strategy/safeV44Params";
import { createUser } from "../../src/lib/rextora/auth/userStore";

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`운영 유사 가상 전략 선택 ${viewport.width}`, async ({ page, context, baseURL }) => {
    if (baseURL !== "http://127.0.0.1:3120") throw new Error("isolated origin required");
    await page.setViewportSize(viewport);
    const headers = { Origin: baseURL };
    const username = `step30_isolated_${viewport.width}`;
    const password = "isolated-step30-test-only";
    await createUser({ username, password, displayName: "격리 테스트", role: "ceo" });
    const login = await context.request.post("/api/rextora/auth/login", { headers, data: { username, password } });
    expect(login.ok()).toBe(true);
    const create = async (timeframe: "1m" | "15m") => {
      const response = await context.request.post("/api/rextora/strategies", { headers, data: {
        action: "create", name: `STEP30 격리 ${viewport.width} ${timeframe}`, strategyType: "safe_params", timeframe,
        params: { ...GENERIC_SEARCH_BASELINE_PARAMS, ema_fast: 5, ema_mid: 10, ema_slow: 20, slope_lookback: 10 },
      } });
      expect(response.ok()).toBe(true);
      return (await response.json()).data as { id: string; paramsHash: string; strategyHash: string; version: string };
    };
    await page.goto("/scalp-arena");
    await page.getByRole("button", { name: "저장 전략 · 가상 실행" }).click();
    await expect(page.getByText("현재 계정에 저장된 전략이 없습니다.")).toBeVisible();
    await expect(page.getByRole("button", { name: "저장 전략 가상 세션 시작" })).toBeDisabled();
    await create("15m");
    await page.reload();
    await expect(page.getByText("실행 가능한 1분 SAFE 전략이 없습니다.")).toBeVisible();
    const strategy = await create("1m");
    await page.route("**/api/rextora/scalp-arena?*savedStrategyOptions=1*", (route) => route.fulfill({ status: 503, json: { ok: false } }));
    await page.reload();
    await expect(page.getByText("저장 전략 목록을 불러올 수 없습니다.")).toBeVisible();
    await page.unroute("**/api/rextora/scalp-arena?*savedStrategyOptions=1*");
    await page.getByRole("button", { name: "목록 다시 조회" }).click();
    await page.getByLabel("저장 전략", { exact: true }).selectOption(strategy.id);
    await expect(page.getByText(strategy.paramsHash, { exact: false }).first()).toBeVisible();
    await expect(page.getByText("Binance 공개 시세와 가상 자금만 사용합니다. 거래소 주문은 전송하지 않습니다.", { exact: true })).toBeVisible();
    const selection = { id: strategy.id, paramsHash: strategy.paramsHash, strategyHash: strategy.strategyHash,
      version: strategy.version, symbol: "BTCUSDT" };
    for (const invalid of [
      { mode: "virtual", savedStrategy: { ...selection, paramsHash: "forged" } },
      { mode: "virtual", savedStrategy: selection, syntheticScenario: "mixed" },
      { mode: "live", savedStrategy: selection },
    ]) {
      const rejected = await context.request.post("/api/rextora/scalp-arena", { headers, data: { action: "start", ...invalid } });
      expect([400, 403]).toContain(rejected.status());
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
    await page.getByRole("button", { name: "저장 전략 가상 세션 시작" }).click();
    await expect.poll(async () => {
      const response = await context.request.get("/api/rextora/scalp-arena?mode=virtual");
      return (await response.json()).data.view?.session?.savedStrategy?.id;
    }).toBe(strategy.id);
    const response = await context.request.get("/api/rextora/scalp-arena?mode=virtual");
    const session = (await response.json()).data.view.session;
    expect(session.virtualMarketSource).toBe("binance-public");
    expect(session.positions).toHaveLength(0); // External feed is blocked in this isolated server.
    const duplicate = await context.request.post("/api/rextora/scalp-arena", { headers, data: {
      action: "start", mode: "virtual", savedStrategy: selection, gameplayMode: "condition_based",
    } });
    expect((await duplicate.json()).data.view.session.id).toBe(session.id);
    const ended = await context.request.post("/api/rextora/scalp-arena", { headers, data: { action: "end", mode: "virtual" } });
    expect(ended.ok()).toBe(true);
    await page.reload();
    await expect(page.getByRole("region", { name: "다음 가상 세션 준비" })).toBeVisible();
  });
}
