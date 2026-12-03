import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

test("Alerts page distinguishes a fresh Paper heartbeat from unavailable open-position marks", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  await loginAsE2eCeo(page, origin);
  await page.route("**/api/rextora/paper/session**", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("active") !== "1") return route.continue();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        data: {
          monitoring: {
            id: "paper-ui-fixture",
            status: "active",
            updatedAt: "2026-10-24T00:00:00.000Z",
            exchangeCalled: false,
            realizedPnlUsdt: 0,
            unrealizedPnlAvailable: false,
            unrealizedPnlUsdt: null,
            unrealizedPnlStatus: "market_data_unavailable",
            openPositionCount: 1,
            tradeCount: 1,
            signalCount: 1,
            evaluationCount: 1,
            rejectedEvaluationCount: 0,
            evaluationTrackingStartedAt: "2026-10-24T00:00:00.000Z",
            realizedMaxDrawdownPct: 0,
            realizedDrawdownTrackingStartedAt: "2026-10-24T00:00:00.000Z",
            heartbeatAt: "2026-10-24T00:00:00.000Z",
            heartbeatFreshness: {
              state: "fresh",
              ageMs: 0,
              expectedIntervalMs: 15_000,
              delayedAfterMs: 45_000,
            },
            drawdownComparison: {
              baselineStatus: "verified",
              backtestMddPct: 5,
              differencePercentagePoints: 0,
              alertThresholdPercentagePoints: 5,
              alert: false,
              backtestFromDate: "2026-01-01",
              backtestToDate: "2026-06-01",
            },
          },
          monitoringAlerts: { status: "available", events: [] },
        },
      }),
    });
  });

  await page.goto(`${origin}/alerts`);
  const monitoring = page.getByTestId("alerts-paper-monitoring");
  await expect(monitoring.getByRole("alert")).toContainText(
    "포지션의 최신 시세를 확인할 수 없어 미실현 손익을 표시하지 않습니다.",
  );
  await expect(monitoring).not.toContainText("Paper 실행 확인이 정상 범위입니다.");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(monitoring.getByRole("alert")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
