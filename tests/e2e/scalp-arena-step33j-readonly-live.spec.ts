import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

test("STEP 33-J Arena Live panel uses authenticated read-only account data and distinguishes exchange settings", async ({ page }) => {
  test.setTimeout(60_000);
  await loginAsE2eCeo(page);
  let liveSessionPosts = 0;
  let readonlyAccountRequests = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/rextora/scalp-arena/live-session") liveSessionPosts += 1;
    if (new URL(request.url()).pathname === "/api/rextora/scalp-arena/live-account" && new URL(request.url()).searchParams.get("readOnly") === "true") readonlyAccountRequests += 1;
  });
  await page.route("**/api/rextora/scalp-arena/live-account?readOnly=true", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: {
      readOnly: true, status: "connected", observedAt: new Date().toISOString(), source: "Binance authenticated read-only",
      liveModeSelectable: true, accountConnected: true, liveSessionAuthorized: false, liveExecutionReady: false,
      liveExecutionEnabled: false, newExposurePermitted: false, positionClosurePermitted: false, sessionStartPermitted: false,
      sessionEndPermitted: false, executionPendingOrUncertain: false, sessionRecoveryRequired: false, sessionRecoveryStatus: null,
      sessionRecoveryMessage: null, liveEnvironment: "mainnet", protectionReady: true, closePermission: true,
      capabilityBlockReasons: ["서버 실전 거래 승인(REXTORA_LIVE_APPROVED)이 꺼져 있습니다."], session: null,
      account: { equity: 1250, walletBalance: 1200, availableBalance: 900, usdtWalletBalance: 1200, usdtAvailableBalance: 900,
        unrealizedPnl: 50, unit: "USDT", canTrade: true, positionMode: "one-way", multiAssetsMargin: false,
        openPositionCount: 0, openOrderCount: 0, openAlgoOrderCount: 0, bnbFeeBurn: null, positions: [] },
      sources: { account: "available", balance: "available", positions: "available", openOrders: "available", protectiveOrders: "available", configuration: "available" },
      riskSettings: { confirmed: false, liveAllowed: false, orderSizeMode: "FIXED_USDT", orderSize: 50, maxPositionNotionalUsdt: 100,
        maxPositionSizePct: 2, maxDailyLossPct: -2, maxTotalLossPct: -5, maxLeverage: 2, takeProfitPct: 1, stopLossPct: 0.5, protectionRequired: true },
      message: "격리 읽기 전용 UI 검증 fixture",
    } }) });
  });
  await page.route("**/api/rextora/scalp-arena/live-leverage?symbol=BTCUSDT", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: {
      ok: true, symbol: "BTCUSDT", currentExchangeLeverage: 4, effectivePositionLeverage: null,
      currentMarginType: "ISOLATED", bracketOneMaximum: 150, configuredMaximum: 5,
      message: "Binance symbolConfig fixture · 보유 포지션 없음", observedAt: new Date().toISOString(),
    } }) });
  });

  const isolation = `step33j-readonly-${Date.now()}`;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/scalp-arena?market=live_paper&isolation=${encodeURIComponent(isolation)}`);
  await expect(page.getByTestId("arena-v2-start")).toBeVisible();
  await page.getByTestId("arena-live-mode").click();

  const account = page.getByTestId("arena-live-account-panel");
  await expect(account).toBeVisible();
  await expect(account).toContainText("USDT 지갑");
  await expect(account).toContainText("USDT 주문 가능");
  await expect(account).toContainText("1,200 USDT");
  await expect(account).toContainText("900 USDT");
  await expect(account.getByTestId("arena-live-account-freshness")).toHaveAttribute("data-fresh", "true");
  await expect(account).toContainText("서버 실전 거래 승인(REXTORA_LIVE_APPROVED)이 꺼져 있습니다.");
  expect(readonlyAccountRequests).toBeGreaterThan(0);
  expect(liveSessionPosts).toBe(0);

  await account.getByRole("button", { name: "실전매매 닫기" }).click();
  // The settings page belongs to the active Arena workspace. Start only the
  // isolated Paper fixture session; never start a Live session in this test.
  await page.getByRole("button", { name: "Paper Trading 시작", exact: true }).click();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "매매 설정 바로 열기" }).click();
  const settings = page.getByTestId("arena-v2-settings").getByTestId("arena-live-settings");
  await expect(settings).toBeVisible();
  await expect(settings).toContainText("Arena 전용 설정 파일에 저장합니다");
  await expect(settings).toContainText("Binance 심볼 설정 4x / ISOLATED");
  expect(liveSessionPosts).toBe(0);
});
