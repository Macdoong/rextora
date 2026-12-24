import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("Results Phase 07-B presents historical storage subtotals and known strategy metadata", async ({ page }) => {
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(origin + "/api/rextora/auth/login", {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBeTruthy();

  await page.route("**/api/rextora/strategies", (route) => route.fulfill({
    json: {
      ok: true,
      data: [{
        id: "phase07b-verify-unknown",
        name: "VERIFY_PATTERN_CANONICAL1_1785",
        type: "사용자",
        paramsHash: "phase07b-hash",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        sourceStatus: "user_created",
        description: "",
        params: {},
        createdAt: "2026-12-20T18:30:00.000Z",
      }],
    },
  }));
  await page.route("**/api/rextora/paper/session?active=1", (route) => route.fulfill({
    json: { ok: true, data: { active: null } },
  }));
  await page.route("**/api/rextora/strategy-search/storage-summary*", (route) => route.fulfill({
    json: {
      ok: true,
      data: {
        totalJobs: null,
        activeJobs: null,
        archivedJobs: null,
        totalTrialFiles: null,
        top10Files: null,
        totalBytes: null,
        inventoryComplete: false,
        rawTrialRetentionPolicy: null,
        cache: {
          state: "stale",
          reason: "legacy_partial",
          asOf: "2026-12-20T18:30:00.000Z",
          lookupMs: 1,
          cachedDirectories: 265,
          cachedTrialFiles: 2_003_034,
          cachedTrialBytes: 1_565_541_511,
        },
      },
    },
  }));
  await page.route("**/api/rextora/strategy-search?*", (route) => route.fulfill({
    json: { ok: true, data: [] },
  }));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/results?tab=advanced");
  const aggregate = page.getByTestId("storage-aggregate-status");
  await expect(aggregate).toHaveAttribute("data-state", "historical_partial");
  await expect(aggregate).toContainText("역사적 부분 캐시");
  await expect(aggregate).toContainText("2026");
  await expect(page.getByTestId("storage-card-totalBytes")).toContainText("1.5 GiB");
  await expect(page.getByTestId("storage-card-totalBytes")).toContainText("역사적 부분값 · 전체 아님");
  await expect(page.getByTestId("storage-card-totalTrialFiles")).toContainText("2,003,034");
  await expect(page.getByTestId("storage-card-totalTrialFiles")).toContainText("역사적 부분값 · 전체 아님");
  await expect(page.getByTestId("storage-card-totalJobs")).toContainText("미확인");
  await expect(page.getByTestId("storage-card-top10Files")).toContainText("미확인");
  await expect(page.getByTestId("storage-partial-subtotal")).toContainText("캐시 디렉터리 265개");

  await page.getByTestId("nav-results-section-library").click();
  const card = page.getByTestId("result-card-phase07b-verify-unknown");
  await expect(card).toBeVisible();
  await expect(page.getByTestId("library-metadata-phase07b-verify-unknown")).toContainText("유형 사용자 · 시장 BTCUSDT · 시간봉 15분봉 · 출처 사용자 전략");
  await expect(page.getByText("검증 전용", { exact: false })).toHaveCount(0);
  await page.getByText("전략 설정과 연구 출처").click();
  await expect(page.getByTestId("library-original-name")).toContainText("VERIFY_PATTERN_CANONICAL1_1785");
  await card.getByRole("button", { name: "더보기" }).click();
  await expect(page.getByTestId("library-rename-phase07b-verify-unknown")).toBeVisible();
  await expect(page.getByTestId("library-archive-phase07b-verify-unknown")).toBeVisible();
});
