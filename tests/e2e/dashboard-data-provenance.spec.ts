import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

test("dashboard labels unverified trade data and hides mock account equity", async ({ page }) => {
  await loginAsE2eCeo(page);
  const legacyDashboardResponse = await page.request.get("/api/dashboard");
  expect(legacyDashboardResponse.ok()).toBe(true);
  const legacyDashboard = await legacyDashboardResponse.json() as {
    dataProvenance?: { source?: string; researchEvidence?: string; warningKo?: string };
  };
  expect(legacyDashboard.dataProvenance).toMatchObject({
    source: "demo_seed",
    researchEvidence: "none",
  });
  expect(legacyDashboard.dataProvenance?.warningKo).toContain("실제 계정 상태나 완료된 연구 결과가 아닙니다");

  const tradingDashboardResponse = await page.request.get("/api/rextora/trading/dashboard");
  expect(tradingDashboardResponse.ok()).toBe(true);
  const tradingDashboard = await tradingDashboardResponse.json() as {
    data?: { status?: { dataProvenance?: { positions?: string; accountEquity?: string } } };
  };
  const positionProvenance = tradingDashboard.data?.status?.dataProvenance?.positions;
  expect(["persisted_paper", "sample", "exchange", "unavailable"]).toContain(positionProvenance);
  expect(tradingDashboard.data?.status?.dataProvenance?.accountEquity).toBe("unavailable");

  await page.request.post("/api/rextora/first-run/onboarding", {
    data: { action: "dismiss" },
    headers: { Origin: "http://127.0.0.1:3100" },
  });
  await page.goto("/dashboard");

  await page.getByRole("tab", { name: "포지션 · 실행" }).click();
  const provenance = page.getByTestId("operator-data-provenance");
  await expect(provenance).toBeVisible();
  await expect(provenance).toContainText("예시 또는 미확인 거래 데이터");
  await expect(provenance).toContainText("계좌 자산은 실제 값으로 표시하지 않습니다");
  const positionSampleLabel = page.getByText("예시 데이터", { exact: true });
  if (positionProvenance === "sample") {
    await expect(positionSampleLabel).toBeVisible();
  } else {
    await expect(positionSampleLabel).toHaveCount(0);
  }
  await expect(page.getByTestId("operator-trading").getByText("확인 가능한 잔고 없음")).toBeVisible();
  const equityKpi = page.getByTestId("operator-trading").locator(".v3-kpi").filter({ hasText: "계좌 자산" });
  await expect(equityKpi).toContainText("—");
  await expect(equityKpi).not.toContainText("10,254.32");
});

test("dashboard never renders account equity when its provenance is unavailable", async ({ page }) => {
  await loginAsE2eCeo(page);
  let intercepted = false;
  await page.route("**/api/rextora/trading/dashboard**", async (route) => {
    intercepted = true;
    await route.fulfill({
      status: 200,
      json: {
        ok: true,
        data: {
          status: {
            dataProvenance: { accountEquity: "unavailable", positions: "unavailable" },
            todayStats: {
              accountEquity: 55_555.55,
              trades: 0,
              unrealizedPnlUsdt: 98_765.43,
              unrealizedPnlAvailable: false,
            },
            metrics: {
              accountEquity: 55_555.55,
              todayUnrealizedPnlUsdt: 98_765.43,
              todayUnrealizedPnlAvailable: false,
            },
            positions: [],
            risk: {},
          },
        },
        meta: { source: "test", cached: false, durationMs: 0, updatedAt: null },
      },
    });
  });

  await page.request.post("/api/rextora/first-run/onboarding", {
    data: { action: "dismiss" },
    headers: { Origin: "http://127.0.0.1:3100" },
  });
  await page.goto("/dashboard");
  await page.reload();
  await page.getByRole("tab", { name: "포지션 · 실행" }).click();
  const equityKpi = page.getByTestId("operator-trading").locator(".v3-kpi").filter({ hasText: "계좌 자산" });
  await expect.poll(() => intercepted).toBe(true);
  await expect(equityKpi).toContainText("확인 가능한 잔고 없음");
  await expect(equityKpi).toContainText("—");
  await expect(equityKpi).not.toContainText("55555.55");
  await page.getByRole("tab", { name: "위험 · 시스템" }).click();
  const riskSummary = page.getByTestId("dash-live-summary");
  await expect(riskSummary).toBeVisible();
  await expect(riskSummary).not.toContainText("98,765.43");
});

test("legacy strategy detail identifies its preserved metrics as a snapshot", async ({ page }) => {
  await loginAsE2eCeo(page);
  await page.goto("/strategies/STR_v8_aggressive_003");

  const warning = page.getByTestId("strategy-detail-snapshot-warning");
  await expect(warning).toBeVisible();
  await expect(warning).toContainText("예시 전략 스냅샷");
  await expect(warning).toContainText("실제 저장된 연구 실행 결과나 현재 시스템의 LIVE 승인 상태가 아닙니다");
  await expect(page.getByText("104.5%", { exact: true }).first()).toBeVisible();
});
