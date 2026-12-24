import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("Results Phase 07-A aggregate, Vault name, and authorized archive count", async ({ page }) => {
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(origin + "/api/rextora/auth/login", {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBeTruthy();

  const archivedRows = (count: number) => Array.from({ length: count }, (_, index) => ({
    id: `phase07a-archive-${index + 1}`,
    searchName: `보관 검증 ${index + 1}`,
    status: "completed",
    completionReason: null,
    uniqueEvaluatedCount: 0,
    qualifiedCount: 0,
    createdAt: "2026-12-21T18:00:00.000Z",
    updatedAt: "2026-12-21T18:00:00.000Z",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
  }));

  let archiveReads = 0;
  await page.route("**/api/rextora/strategies", (route) => route.fulfill({
    json: {
      ok: true,
      data: [{
        id: "phase07a-verify-unknown",
        name: "VERIFY_PATTERN_CANONICAL1_1785",
        type: "사용자",
        paramsHash: "phase07a-hash",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        sourceStatus: "user_created",
        description: "",
        params: {},
        createdAt: "2026-12-21T18:00:00.000Z",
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
        totalJobs: 11,
        activeJobs: 8,
        archivedJobs: 3,
        totalTrialFiles: 101,
        top10Files: 11,
        totalBytes: 4096,
        inventoryComplete: true,
        rawTrialRetentionPolicy: "fixture",
        cache: {
          state: "stale",
          reason: "snapshot",
          asOf: "2026-12-20T18:30:00.000Z",
          lookupMs: 1,
          cachedDirectories: 4,
          cachedTrialFiles: 101,
          cachedTrialBytes: 2048,
        },
      },
    },
  }));
  await page.route("**/api/rextora/strategy-search?*", (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("archivedOnly") === "true") {
      archiveReads += 1;
      return route.fulfill({ json: { ok: true, data: archivedRows(archiveReads === 1 ? 3 : 40) } });
    }
    return route.fulfill({ json: { ok: true, data: [] } });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/results?tab=advanced");
  await expect(page.getByTestId("storage-aggregate-status")).toHaveAttribute("data-state", "historical_complete");
  await expect(page.getByTestId("storage-aggregate-status")).toContainText("마지막 검증 완료 집계 · 오래됨 · 현재 값 아님");
  await expect(page.getByTestId("storage-aggregate-status")).toContainText("2026");
  await expect(page.getByTestId("results-storage-summary")).toBeVisible();

  await page.getByTestId("nav-results-section-library").click();
  const card = page.getByTestId("result-card-phase07a-verify-unknown");
  await expect(card).toBeVisible();
  await page.getByText("전략 설정과 연구 출처").click();
  await expect(page.getByTestId("library-original-name")).toContainText("VERIFY_PATTERN_CANONICAL1_1785");
  await expect(page.getByTestId("library-metadata-phase07a-verify-unknown")).toContainText("유형 사용자 · 시장 BTCUSDT · 시간봉 15분봉 · 출처 사용자 전략");
  await expect(page.getByText("검증 전용", { exact: false })).toHaveCount(0);
  await card.getByRole("button", { name: "더보기" }).click();
  await expect(page.getByTestId("library-rename-phase07a-verify-unknown")).toBeVisible();
  await expect(page.getByTestId("library-archive-phase07a-verify-unknown")).toBeVisible();

  await page.getByTestId("nav-results-section-history").click();
  await page.getByTestId("history-view-archived").click();
  await expect(page.getByTestId("history-view-archived")).toContainText("보관됨 (3)");
  await expect(page.getByTestId("history-archived-count-status")).toContainText("권한 적용된 보관 이력 3건");
  await page.getByTestId("history-view-default").click();
  await page.getByTestId("history-view-archived").click();
  await expect(page.getByTestId("history-view-archived")).toContainText("보관됨 (3)");
  expect(archiveReads).toBe(1);

  // Reload clears the short-lived client response cache so the limited fixture
  // is a new authoritative request rather than the prior confirmed count.
  await page.reload();
  await page.getByTestId("nav-results-section-history").click();
  await page.getByTestId("history-view-archived").click();
  await expect(page.getByTestId("history-view-archived")).toContainText("보관됨 (확인 불가)");
  await expect(page.getByTestId("history-archived-count-status")).toContainText("한 번에 40건까지만 조회");
  expect(archiveReads).toBe(2);
});
