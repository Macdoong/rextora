import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

test("STEP 33-L reports actual readiness gates and Multi-Assets incompatibility without mutating settings", async ({ page }) => {
  test.setTimeout(60_000);
  await loginAsE2eCeo(page);
  await page.route("**/api/rextora/scalp-arena/live-account?readOnly=true", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: {
      status: "connected", readOnly: true, observedAt: new Date().toISOString(), liveModeSelectable: true,
      accountConnected: true, liveSessionAuthorized: false, liveExecutionReady: false, liveExecutionEnabled: false,
      newExposurePermitted: false, positionClosurePermitted: false, sessionStartPermitted: false, sessionEndPermitted: false,
      executionPendingOrUncertain: false, sessionRecoveryRequired: false, sessionRecoveryStatus: null, sessionRecoveryMessage: null,
      liveEnvironment: "mainnet", protectionReady: true, closePermission: false,
      capabilityBlockReasons: ["REXTORA_LIVE_APPROVED가 꺼져 있습니다.", "Multi-Assets 계정은 CROSSED 증거금만 지원합니다."],
      apiOrderPermission: "enabled", source: "isolated read-only fixture", message: "fixture", configurationReadiness: {
        accountTradingCapability: { futuresAccountV2CanTrade: true, accountConfigurationCanTrade: true, contradictory: false, combinedCanTrade: true },
        apiOrderPermission: "enabled", multiAssetsMargin: true, positionMode: "one-way", requestedLeverage: 2,
        requestedMarginType: "ISOLATED", marginModeCompatible: false,
        marginModeReason: "Multi-Assets 계정은 CROSSED 증거금만 지원합니다.", actualOrderExecutionVerified: false,
      },
      riskSettings: { confirmed: false, liveAllowed: false, orderSizeMode: "FIXED_USDT", orderSize: 50, maxPositionNotionalUsdt: 500, maxPositionSizePct: 3, maxDailyLossPct: -5, maxTotalLossPct: -10, maxLeverage: 2.5, takeProfitPct: 0.8, stopLossPct: 0.4, protectionRequired: true },
      account: { equity: 10_000, walletBalance: 10_000, availableBalance: 9_500, usdtWalletBalance: 10_000, usdtAvailableBalance: 9_500, unrealizedPnl: 0, unit: "USDT", canTrade: true, futuresAccountV2CanTrade: true, accountConfigurationCanTrade: true, accountCapabilityContradictory: false, positionMode: "one-way", multiAssetsMargin: true, openPositionCount: 0, openOrderCount: 0, openAlgoOrderCount: 0, bnbFeeBurn: null, positions: [] },
    } }) });
  });
  await page.route("**/api/rextora/scalp-arena/live-leverage**", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: {
      ok: true, symbol: "BTCUSDT", currentExchangeLeverage: 20, currentMarginType: "CROSSED", bracketOneMaximum: 150, configuredMaximum: 2.5,
      multiAssetsMargin: true, accountTradingCapability: true, positionMode: "one-way", apiOrderPermission: "enabled", actualOrderExecutionVerified: false,
      positionRiskAvailable: true, effectivePositionLeverage: null, message: "읽기 전용 fixture · 변동 없음", observedAt: new Date().toISOString(),
    } }) });
  });
  await page.route("**/api/rextora/scalp-arena/live-settings**", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: {
      revision: 1, updatedAt: new Date(0).toISOString(), preferences: {
        positionSizeMode: "FIXED_USDT", fixedOrderUsdt: 50, positionSizePct: 1, marginType: "ISOLATED", requestedLeverage: 2,
        takeProfitPct: 0.8, stopLossPct: 0.4, useAtrBasedTpSl: false, atrTpMultiplier: 1.5, atrSlMultiplier: 1,
        maxPositionNotionalUsdt: 500, maxPositionSizePct: 3, maxPositions: 1, maxConcurrentPositions: 1,
        maxDailyLossPct: -5, maxTotalLossPct: -10, maxConsecutiveLosses: 3, maxTradesPerDay: 20,
      },
      effective: { fixedOrderUsdt: 50, positionSizePct: 1, requestedLeverage: 2, marginType: "ISOLATED", takeProfitPct: 0.8, stopLossPct: 0.4, risk: { maxPositionNotionalUsdt: 500, maxPositionSizePct: 3 } },
      authorization: { liveAllowed: false, riskSettingsConfirmed: false, configuredGlobalMaxLeverage: 2.5 },
    } }) });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/scalp-arena?market=live_paper");
  await page.getByTestId("arena-live-mode").click();
  const panel = page.getByTestId("arena-live-account-panel");
  await expect(panel).toBeVisible();
  const readiness = panel.getByTestId("arena-live-readiness-details");
  await expect(panel.getByText("Multi-Assets · 교차 전용")).toBeVisible();
  await expect(readiness).toContainText("Futures account V2 canTrade");
  await expect(readiness).toContainText("accountConfig canTrade");
  await expect(readiness).toContainText("API Restrictions 확인: 사용 · 실제 주문은 미검증");
  await expect(readiness).toContainText("ISOLATED · Multi-Assets 계정은 CROSSED 증거금만 지원합니다");
  await expect(panel.getByLabel("실전 진입 조건")).toContainText("REXTORA_LIVE_APPROVED가 꺼져 있습니다.");
  await expect(panel.getByLabel("실전 진입 조건")).toContainText("Multi-Assets 계정은 CROSSED 증거금만 지원합니다.");
  await expect(panel.getByRole("button", { name: /Live 세션 시작/ })).toBeDisabled();
  await panel.getByRole("button", { name: "실전매매 닫기" }).click();
  await page.getByRole("button", { name: "Paper Trading 시작" }).click();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "매매 설정 바로 열기" }).click();
  const settings = page.getByTestId("arena-live-settings");
  await expect(settings).toBeVisible();
  await expect(settings.getByTestId("arena-live-exchange-compatibility")).toContainText("Multi-Assets (CROSSED만 지원)");
  await expect(settings.getByRole("alert")).toContainText("요청한 격리 증거금은 현재 Multi-Assets 계정 모드와 호환되지 않습니다");
  await expect(settings.getByLabel("요청 증거금 방식").locator("option[value='ISOLATED']")).toHaveAttribute("disabled", "");
  await expect(settings.getByRole("button", { name: "BTCUSDT 증거금 방식 별도 적용" })).toBeDisabled();
  await expect(settings.getByRole("button", { name: "Arena Live 설정 저장" })).toBeDisabled();
});
