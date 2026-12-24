import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

test("partial storage and unproven Vault names remain accurately labeled", async ({ page }, testInfo) => {
  await loginAsE2eCeo(page);
  await page.route("**/api/rextora/strategy-search/storage-summary*", route => route.fulfill({
    json: { ok: true, data: {
      totalJobs: null, activeJobs: null, archivedJobs: null, totalTrialFiles: null,
      top10Files: null, totalBytes: null, inventoryComplete: false, rawTrialRetentionPolicy: null,
      cache: { state: "stale", reason: "legacy_partial", asOf: "2026-12-20T15:17:07.415Z",
        lookupMs: 1, cachedDirectories: 265, cachedTrialFiles: 2003034, cachedTrialBytes: 1565541511 },
    } },
  }));
  await page.route("**/api/rextora/strategies", route => route.fulfill({
    json: { ok: true, data: [{ id: "phase07b-unknown", name: "VERIFY_PATTERN_CANONICAL1_BTCUSDT_15m",
      paramsHash: "fixture", symbols: ["BTCUSDT"], timeframe: "15m", description: "", params: {} }] },
  }));
  await page.goto("/results?tab=advanced");
  const storage = page.getByTestId("storage-summary-ready");
  await expect(storage).toBeVisible();
  await expect(storage.getByTestId("storage-card-totalBytes")).toContainText("1.46 GiB");
  await expect(storage.getByTestId("storage-partial-subtotal")).toContainText("캐시 디렉터리 265개");
  await expect(storage.getByTestId("storage-card-totalTrialFiles")).toContainText("2,003,034");
  await expect(storage.getByTestId("storage-card-totalJobs")).toContainText("미확인");
  await expect(storage.getByTestId("storage-card-top10Files")).toContainText("미확인");
  await expect(storage.getByTestId("storage-partial-subtotal")).not.toContainText("연구 기록 265개");
  await storage.screenshot({ path: testInfo.outputPath("storage-isolated.png") });
  await page.getByTestId("nav-results-section-library").click();
  const master = page.locator(".rx-master");
  await expect(master.getByText("출처 정보 미확인")).toBeVisible();
  await expect(master.getByText("저장 이름: VERIFY_PATTERN_CANONICAL1_BTCUSDT_15m")).toBeVisible();
  await expect(master.getByText("검증 데이터", { exact: true })).toHaveCount(0);
  await page.locator(".rx-library-workspace").screenshot({ path: testInfo.outputPath("vault-isolated.png") });
});
