import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

test("STEP 34-D-2 shows current exchange order-size blockers without changing Live state", async ({ page }) => {
  test.setTimeout(60_000);
  await loginAsE2eCeo(page);
  let liveMutations = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/rextora/scalp-arena/live-session") liveMutations += 1;
  });
  await page.route("**/api/rextora/scalp-arena/live-leverage**", async (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: {
    ok: true, symbol: "BTCUSDT", currentExchangeLeverage: 20, currentMarginType: "CROSSED", bracketOneMaximum: 125,
    configuredMaximum: 2.5, message: "격리 read-only fixture", observedAt: new Date().toISOString(),
  } }) }));
  await page.route("**/api/rextora/scalp-arena/order-feasibility**", async (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: {
    symbol: "BTCUSDT",
    account: { status: "authenticated-read-only", availableBalance: 75.07324432, unit: "USDT", observedAt: new Date().toISOString(), message: "격리 계정 잔액 fixture" },
    market: { source: "Binance public market data fixture", referencePrice: 47_756.9, observedAt: new Date().toISOString(), markPrice: 47_754, markObservedAt: new Date().toISOString(), markSource: "Binance premium index fixture" },
    exchangeRules: { source: "isolated Binance exchangeInfo fixture", orderType: "MARKET", minQuantity: 0.001, maxQuantity: 120, quantityStep: 0.001, minNotional: 50, priceFilter: { minimumPrice: 556.8, maximumPrice: 4_529_764, tickSize: 0.1 } },
    globalRiskCeilings: { maxPositionNotionalUsdt: 500, maxPositionSizePct: 3 }, assumptions: [], actualOrderExecutionVerified: false,
  } }) }));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/scalp-arena?market=live_paper&isolation=step34d2-${Date.now()}`);
  await expect(page.getByTestId("arena-paper-mode")).toBeVisible();
  await page.getByRole("button", { name: "Paper Trading 시작" }).click();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "설정", exact: true }).click();
  const settings = page.getByTestId("arena-live-settings");
  await expect(settings.getByTestId("arena-order-feasibility")).toBeVisible();
  await expect(settings.getByTestId("arena-order-feasibility")).toContainText("현재 입력은 주문 크기/거래소 최소 조건과 맞지 않습니다");
  await expect(settings.getByTestId("arena-order-feasibility")).toContainText("가용 잔액 75.07 USDT");
  await expect(settings.getByTestId("arena-order-feasibility")).toContainText("Arena/전역 한도 2.25 USDT");
  await expect(settings.getByTestId("arena-order-feasibility")).toContainText("예상 최소 명목 95.51 USDT");
  await expect(settings.getByTestId("arena-order-feasibility")).toContainText("실제 주문 승인은 아닙니다");
  expect(liveMutations).toBe(0);
});
