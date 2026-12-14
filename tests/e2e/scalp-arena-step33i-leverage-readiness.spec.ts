import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

test("STEP 33-I keeps panel and manual buttons aligned with server leverage readiness", async ({ page }) => {
  test.setTimeout(60_000);
  await loginAsE2eCeo(page);
  const mismatchReason = "레버리지 불일치: Arena 요청 2x · Binance 확인 20x. 심볼 설정을 확인하기 전까지 신규 진입을 차단합니다.";
  const account = {
    status: "connected", readOnly: true, observedAt: new Date().toISOString(), liveModeSelectable: true, accountConnected: true,
    liveSessionAuthorized: true, liveExecutionReady: false, liveExecutionEnabled: false, newExposurePermitted: false,
    newExposureBlockReasons: [mismatchReason], positionClosurePermitted: true, sessionStartPermitted: false, sessionEndPermitted: false,
    executionPendingOrUncertain: false, sessionRecoveryRequired: false, sessionRecoveryStatus: "ready", sessionRecoveryMessage: null,
    liveEnvironment: "mainnet", protectionReady: true, closePermission: true, capabilityBlockReasons: [],
    session: { id: "fixture-session", status: "active", startedAt: new Date().toISOString(), authorizedBy: "isolated-fixture", authorizationScope: "new_exposure_and_close", recoveryStatus: "ready", recoveryMessage: null, lastReconciledAt: null, executionState: "idle", lastExecutionMessage: null, accounting: null },
    source: "isolated authenticated account fixture", message: "fixture", apiOrderPermission: "enabled",
    configurationReadiness: {
      accountTradingCapability: { futuresAccountV2CanTrade: true, accountConfigurationCanTrade: true, contradictory: false, combinedCanTrade: true },
      apiOrderPermission: "enabled", multiAssetsMargin: false, positionMode: "one-way", requestedLeverage: 2, requestedMarginType: "CROSSED",
      marginModeCompatible: true, marginModeReason: "compatible", symbol: "BTCUSDT", exchangeLeverage: 20,
      globalLeverageMaximum: 2.5, exchangeSymbolMaximum: 150, exchangeMarginType: "CROSSED", leverageMatches: false,
      marginMatches: true, symbolConfigurationAvailable: true, newExposurePermitted: false,
      newExposureBlockReasons: [mismatchReason], observedAt: new Date().toISOString(), actualOrderExecutionVerified: false,
    },
    riskSettings: { confirmed: true, liveAllowed: true, orderSizeMode: "FIXED_USDT", orderSize: 50, maxPositionNotionalUsdt: 500, maxPositionSizePct: 3, maxDailyLossPct: -5, maxTotalLossPct: -10, maxLeverage: 2.5, takeProfitPct: 0.8, stopLossPct: 0.4, protectionRequired: true },
    account: {
      equity: 1000, walletBalance: 1000, availableBalance: 800, usdtAvailableBalance: 800, unrealizedPnl: 0, unit: "USDT", usdtWalletBalance: 1000,
      canTrade: true, futuresAccountV2CanTrade: true, accountConfigurationCanTrade: true, accountCapabilityContradictory: false,
      positionMode: "one-way", multiAssetsMargin: false, openPositionCount: 1, openOrderCount: 1, openAlgoOrderCount: 1, bnbFeeBurn: null,
      positions: [{ symbol: "BTCUSDT", positionSide: "LONG", quantity: 0.002, entryPrice: 47600, markPrice: 47650, unrealizedPnl: 0.1, leverage: 20, marginType: "CROSSED", liquidationPrice: 45200, protection: "verified", arenaTracked: true }],
    },
  };
  await page.route("**/api/rextora/scalp-arena/live-account?*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: account }) }));
  await page.route("**/api/rextora/scalp-arena/live-leverage**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: {
    ok: true, symbol: "BTCUSDT", currentExchangeLeverage: 20, effectivePositionLeverage: 20, currentMarginType: "CROSSED",
    bracketOneMaximum: 150, configuredMaximum: 2.5, multiAssetsMargin: false, accountTradingCapability: true,
    apiOrderPermission: "enabled", positionMode: "one-way", message: "isolated fixture", observedAt: new Date().toISOString(),
  } }) }));
  await page.route("**/api/rextora/scalp-arena/live-settings**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: {
    revision: 1, updatedAt: new Date().toISOString(), preferences: {
      positionSizeMode: "FIXED_USDT", fixedOrderUsdt: 50, positionSizePct: 1, marginType: "CROSSED", requestedLeverage: 2,
      takeProfitPct: 0.8, stopLossPct: 0.4, useAtrBasedTpSl: false, atrTpMultiplier: 1.5, atrSlMultiplier: 1,
      maxPositionNotionalUsdt: 500, maxPositionSizePct: 3, maxPositions: 1, maxConcurrentPositions: 1,
      maxDailyLossPct: -5, maxTotalLossPct: -10, maxConsecutiveLosses: 3, maxTradesPerDay: 20,
    }, effective: { fixedOrderUsdt: 50, positionSizePct: 1, requestedLeverage: 2, marginType: "CROSSED", takeProfitPct: 0.8, stopLossPct: 0.4, risk: { maxPositionNotionalUsdt: 500, maxPositionSizePct: 3 } },
    authorization: { liveAllowed: true, riskSettingsConfirmed: true, configuredGlobalMaxLeverage: 2.5 },
  } }) }));
  await page.route("**/api/rextora/scalp-arena/order-feasibility**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: {
    symbol: "BTCUSDT", account: { status: "unavailable", availableBalance: null, unit: null, observedAt: null, message: "fixture read-only unavailable" },
    market: { source: "fixture", referencePrice: null, observedAt: null, markPrice: null, markObservedAt: null, markSource: "fixture" },
    exchangeRules: null, globalRiskCeilings: { maxPositionNotionalUsdt: 500, maxPositionSizePct: 3 }, assumptions: [], actualOrderExecutionVerified: false,
  } }) }));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/scalp-arena?market=live_paper&isolation=step33i-${Date.now()}`);
  await expect(page.getByTestId("arena-v2-start")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Paper Trading 시작", exact: true }).click();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "더보기" }).click();
  await page.getByRole("button", { name: "Live Trading · 계좌 확인" }).click();
  const panel = page.getByTestId("arena-live-account-panel");
  await expect(panel.getByTestId("arena-live-symbol-mismatch")).toContainText(mismatchReason);
  await expect(panel.getByRole("button", { name: "LONG 진입" })).toBeDisabled();
  await expect(panel.getByRole("button", { name: "SHORT 진입" })).toBeDisabled();
  await expect(panel.getByRole("button", { name: "즉시 종료 · LONG" })).toBeEnabled();
  await panel.screenshot({ path: "test-results/step33i-readiness-mismatch-fixture.png" });
  await panel.getByRole("button", { name: "실전매매 닫기" }).click();
  await page.getByRole("button", { name: "매매 설정 바로 열기" }).click();
  const settings = page.getByTestId("arena-live-settings");
  await expect(settings.getByTestId("arena-live-leverage-summary")).toContainText("Arena 요청 레버리지");
  await expect(settings.getByTestId("arena-live-leverage-summary")).toContainText("거래소 적용 레버리지");
  await expect(settings.getByTestId("arena-settings-entry-readiness")).toContainText("차단");
  await expect(settings.getByTestId("arena-settings-entry-blockers")).toContainText(mismatchReason);
  await settings.screenshot({ path: "test-results/step33i-settings-readiness-fixture.png" });
});
