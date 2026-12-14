import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

test("Arena automatically reconciles a restarted Live session and needs one confirmation on mobile", async ({ page }) => {
  test.setTimeout(60_000);
  await loginAsE2eCeo(page);
  await page.setViewportSize({ width: 360, height: 568 });
  let recoveryVerified = false;
  let active = false;
  const actions: string[] = [];
  const account = () => ({
    readOnly: false, status: "connected", observedAt: new Date().toISOString(), source: "isolated authenticated fixture",
    liveModeSelectable: true, accountConnected: true, liveSessionAuthorized: active,
    liveExecutionReady: false, liveExecutionEnabled: false, newExposurePermitted: false,
    newExposureBlockReasons: ["레버리지 불일치: Arena 요청 2x · Binance 확인 20x"],
    configurationReadiness: { requestedLeverage: 2, exchangeLeverage: 20, globalLeverageMaximum: 2.5, exchangeSymbolMaximum: 150, requestedMarginType: "CROSSED", exchangeMarginType: "CROSSED", leverageMatches: false, marginMatches: true, newExposurePermitted: false, newExposureBlockReasons: ["레버리지 불일치: Arena 요청 2x · Binance 확인 20x"], observedAt: new Date().toISOString(), actualOrderExecutionVerified: false },
    positionClosurePermitted: false, sessionStartPermitted: recoveryVerified && !active,
    sessionEndPermitted: false, executionPendingOrUncertain: false,
    sessionRecoveryRequired: !active, sessionRecoveryStatus: active ? "ready" : recoveryVerified ? "verified" : "recovery_required",
    sessionRecoveryMessage: recoveryVerified ? "세션과 Binance 상태 대조 완료" : "서버 실행 인스턴스가 변경되었습니다.",
    liveEnvironment: "mainnet", protectionReady: true, closePermission: true, capabilityBlockReasons: recoveryVerified ? [] : ["세션 대조가 필요합니다."],
    session: { id: "step34f-session", status: active ? "active" : "recovery_required", startedAt: new Date().toISOString(), authorizedBy: "owner", authorizationScope: active ? "new_exposure_and_close" : "close_only", recoveryStatus: active ? "ready" : recoveryVerified ? "verified" : "recovery_required", recoveryMessage: recoveryVerified ? "세션과 Binance 상태 대조 완료" : "서버 실행 인스턴스가 변경되었습니다.", lastReconciledAt: recoveryVerified ? new Date().toISOString() : null, executionState: "idle", lastExecutionMessage: null, accounting: null },
    account: { equity: 1000, walletBalance: 1000, availableBalance: 900, usdtWalletBalance: 1000, usdtAvailableBalance: 900, unrealizedPnl: 0, unit: "USDT", canTrade: true, futuresAccountV2CanTrade: true, accountConfigurationCanTrade: true, accountCapabilityContradictory: false, positionMode: "one-way", multiAssetsMargin: false, openPositionCount: 0, openOrderCount: 0, openAlgoOrderCount: 0, bnbFeeBurn: null, positions: [] },
    apiOrderPermission: "enabled", sources: { positions: "available", openOrders: "available", protectiveOrders: "available", account: "available" },
    riskSettings: { confirmed: true, liveAllowed: true, orderSizeMode: "FIXED_USDT", orderSize: 50, maxPositionNotionalUsdt: 500, maxPositionSizePct: 3, maxDailyLossPct: -5, maxTotalLossPct: -10, maxLeverage: 2.5, takeProfitPct: 0.8, stopLossPct: 0.4, protectionRequired: true },
    message: "isolated recovery fixture",
  });
  await page.route("**/api/rextora/scalp-arena/live-account?*", (route) => {
    recoveryVerified = true;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: account() }) });
  });
  await page.route("**/api/rextora/scalp-arena/live-session", async (route) => {
    if (route.request().method() !== "POST") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { session: null } }) });
    const body = route.request().postDataJSON() as { action: string; confirmLive?: boolean; confirmationText?: string };
    actions.push(body.action);
    if (body.action === "reauthorize") {
      expect(body.confirmLive).toBe(true);
      expect(body.confirmationText).toBeUndefined();
      active = true;
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { reconciliation: { verified: recoveryVerified }, session: { id: "step34f-session" } } }) });
  });
  await page.route("**/api/rextora/scalp-arena/live-leverage?*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { ok: true, symbol: "BTCUSDT", currentExchangeLeverage: 20, configuredMaximum: 2.5 } }) }));

  const isolation = `step34f-${Date.now()}`;
  await page.goto(`/scalp-arena?market=live_paper&isolation=${isolation}`);
  await expect(page.getByTestId("arena-v2-start")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Paper Trading 시작", exact: true }).click();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "더보기" }).click();
  await page.getByRole("button", { name: "설정 ›" }).click();
  await expect(page.getByTestId("arena-v2-settings")).toBeVisible();
  await expect(page.getByTestId("arena-live-settings")).toBeVisible();
  await page.screenshot({ path: "test-results/arena-unified-trading-settings-mobile.png" });

  await page.goto(`/scalp-arena?market=live_paper&isolation=${isolation}`);
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "더보기" }).click();
  await page.getByRole("button", { name: "Live Trading · 계좌 확인" }).click();
  const panel = page.getByTestId("arena-live-account-panel");
  const reauthorize = panel.getByTestId("arena-live-single-confirm");
  await expect(panel.getByTestId("arena-live-recovery-state")).toContainText("새 진입 승인 필요");
  await expect(reauthorize).toBeDisabled();
  await expect(panel).toContainText("레버리지 불일치");
  await panel.getByRole("checkbox").check();
  await expect(reauthorize).toBeEnabled();
  await page.screenshot({ path: "test-results/arena-live-single-confirm-mobile.png" });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.screenshot({ path: "test-results/arena-live-single-confirm-desktop.png" });
  await reauthorize.click();
  await expect(panel.getByRole("button", { name: "포지션·미체결 주문 확인 후 세션 종료" })).toBeVisible();
  expect(actions).toEqual(["reauthorize"]);
  await expect(panel.getByRole("button", { name: "LONG 진입" })).toBeDisabled();
  await expect(panel.getByRole("button", { name: "SHORT 진입" })).toBeDisabled();
  await panel.screenshot({ path: "test-results/step34f-mobile-recovery-fixture.png" });
});
