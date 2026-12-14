import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

test("STEP 34-F exposes read-only session reconciliation before explicit Live reauthorization on mobile", async ({ page }) => {
  test.setTimeout(60_000);
  await loginAsE2eCeo(page);
  await page.setViewportSize({ width: 360, height: 568 });
  let recoveryVerified = false;
  let active = false;
  const actions: string[] = [];
  const account = () => ({
    readOnly: true, status: "connected", observedAt: new Date().toISOString(), source: "isolated authenticated fixture",
    liveModeSelectable: true, accountConnected: true, liveSessionAuthorized: active,
    liveExecutionReady: false, liveExecutionEnabled: false, newExposurePermitted: false,
    newExposureBlockReasons: ["레버리지 불일치: Arena 요청 2x · Binance 확인 20x"],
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
  await page.route("**/api/rextora/scalp-arena/live-account?*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: account() }) }));
  await page.route("**/api/rextora/scalp-arena/live-session", async (route) => {
    if (route.request().method() !== "POST") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { session: null } }) });
    const body = route.request().postDataJSON() as { action: string; confirmLive?: boolean; confirmationText?: string };
    actions.push(body.action);
    if (body.action === "reconcile") recoveryVerified = true;
    if (body.action === "reauthorize") {
      expect(body.confirmLive).toBe(true);
      expect(body.confirmationText).toBe("실전 거래 시작");
      active = true;
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { reconciliation: { verified: recoveryVerified }, session: { id: "step34f-session" } } }) });
  });
  await page.route("**/api/rextora/scalp-arena/live-leverage?*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { ok: true, symbol: "BTCUSDT", currentExchangeLeverage: 20, configuredMaximum: 2.5 } }) }));

  await page.goto(`/scalp-arena?market=live_paper&isolation=step34f-${Date.now()}`);
  await expect(page.getByTestId("arena-v2-start")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Paper Trading 시작", exact: true }).click();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "더보기" }).click();
  await page.getByRole("button", { name: "Live Trading · 계좌 확인" }).click();
  const panel = page.getByTestId("arena-live-account-panel");
  const reconcile = panel.getByTestId("arena-live-reconcile");
  const reauthorize = panel.getByRole("button", { name: "복구 대조 후 명시적으로 Live 재승인" });
  await expect(reconcile).toBeVisible();
  await expect(reauthorize).toBeDisabled();
  await reconcile.click();
  await expect(panel).toContainText("레버리지 불일치");
  await panel.getByLabel(/실제 자금이 사용될 수 있음을 확인/).check();
  await panel.getByLabel("실전 거래 확인 문구").fill("실전 거래 시작");
  await expect(reauthorize).toBeEnabled();
  await reauthorize.click();
  await expect(panel.getByRole("button", { name: "포지션·미체결 주문 확인 후 세션 종료" })).toBeVisible();
  expect(actions).toEqual(["reconcile", "reauthorize"]);
  await expect(panel.getByRole("button", { name: "LONG 진입" })).toBeDisabled();
  await expect(panel.getByRole("button", { name: "SHORT 진입" })).toBeDisabled();
  await panel.screenshot({ path: "test-results/step34f-mobile-recovery-fixture.png" });
});
