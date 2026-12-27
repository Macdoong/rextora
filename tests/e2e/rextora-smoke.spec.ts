import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

const routes = [
  "/dashboard",
  "/ai-desk",
  "/strategy-search",
  "/results",
  "/backtest",
  "/paper-trading",
  "/live-trading",
  "/settings",
];

const lifecycleNavLabels = [
  "전략 탐색",
  "탐색 결과",
  "백테스트",
  "모의매매",
  "실전 진입",
];

const supportingNavLabels = ["운영센터", "시스템 설정"];

const removedNavLabels = [
  "고급 전략 편집",
  "전략 성과",
  "멀티코인 감시",
  "AI 분석 보고",
  "리스크 관리",
  "시스템 상태",
];

test.describe("Rextora lifecycle smoke", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsE2eCeo(page);
  });

  for (const route of routes) {
    test(`renders ${route} with pre-live safety state`, async ({ page }) => {
      await page.goto(route);
      await expect(page.getByRole("link", { name: "Rextora 워크스페이스" }).first()).toBeVisible();
      const contextBar = page.getByTestId("shell-context-bar");
      if (route === "/results") {
        await expect(contextBar.getByTestId("results-mode-not-loaded")).toBeVisible();
        await expect(contextBar.getByTestId("results-mode-not-loaded")).toContainText("모드 상태 미조회");
      } else {
        await expect(contextBar.getByTestId("sidebar-mode-badge")).toBeVisible();
        await expect(contextBar.getByTestId("sidebar-mode-badge")).toHaveText("모의 거래");
      }
      await expect(page.locator("body")).not.toContainText("Application error");
      await expect(page.locator("body")).not.toContainText("Unhandled Runtime Error");
      if (route === "/ai-desk") {
        await expect(page.getByTestId("shell-context-stage")).toHaveText("전략 탐색");
      }
    });
  }

  test("AI Desk and comparison workspace use the Research lifecycle stage", async ({ page }) => {
    await page.goto("/ai-desk");
    await expect(page.getByTestId("shell-context-stage")).toHaveText("전략 탐색");
    await page.goto("/strategy-search/compare");
    await expect(page.getByTestId("shell-context-stage")).toHaveText("전략 탐색");
  });

  test("desktop sidebar gives AI Desk a distinct primary entry above lifecycle navigation", async ({
    page,
  }) => {
    await page.goto("/dashboard");
    await expect(page.getByTestId("main-nav")).toBeVisible();
    await expect(page.getByTestId("sidebar-lifecycle-nav")).toBeVisible();
    await expect(page.getByTestId("shell-lifecycle-navigation")).toBeVisible();
    await expect(page.getByTestId("sidebar-supporting-nav")).toBeVisible();

    const aiDeskNavigation = page.getByTestId("sidebar-ai-desk-nav");
    await expect(aiDeskNavigation).toBeVisible();
    await expect(aiDeskNavigation.getByText("AI Desk", { exact: true })).toBeVisible();
    const aiDeskPrecedesLifecycle = await aiDeskNavigation.evaluate((element) => {
      const lifecycle = document.querySelector('[data-testid="sidebar-lifecycle-nav"]');
      return Boolean(lifecycle && (element.compareDocumentPosition(lifecycle) & Node.DOCUMENT_POSITION_FOLLOWING));
    });
    expect(aiDeskPrecedesLifecycle).toBe(true);

    for (const label of ["전략 탐색", "탐색 결과", "백테스트"]) {
      await expect(
        page.getByTestId("shell-lifecycle-navigation").getByText(label, {
          exact: true,
        }),
      ).toBeVisible();
    }
    for (const label of lifecycleNavLabels) {
      await expect(
        page.getByTestId("main-nav").getByText(label, {
          exact: true,
        }),
      ).toBeVisible();
    }

    const expertSearch = page.getByTestId("shell-lifecycle-nav-research");
    await expect(expertSearch).toBeVisible();
    await expect(expertSearch).toHaveAttribute("href", "/strategy-search");

    await expect(page.getByTestId("nav-dashboard")).toBeVisible();
    await expect(page.getByTestId("nav-dashboard")).toHaveText("워크스페이스");
    await expect(page.getByTestId("nav-settings")).toBeVisible();
    await expect(page.getByTestId("nav-settings")).toHaveText("시스템 설정");

    for (const label of removedNavLabels) {
      await expect(page.getByTestId("main-nav").getByText(label, { exact: true })).toHaveCount(0);
    }
  });

  test("authenticated root opens the EntryExperience landing route cleanly", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator("body")).not.toContainText("Application error");
    await expect(page.locator("body")).not.toContainText("Unhandled Runtime Error");
    await page.goto("/ai-desk");
    await expect(page.getByRole("heading", { name: "AI Desk" })).toBeVisible();
    await expect(page.getByRole("region", { name: "AI 연구 워크스페이스" })).toBeVisible();
  });

  test("AI Desk keeps mission disclosure collapsed by default and toggles cleanly", async ({ page }) => {
    for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.goto("/ai-desk");

      const workspace = page.getByTestId("dashboard-agent-workspace");
      const toggle = workspace.getByTestId("agent-details-toggle");
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(toggle).toHaveAttribute("aria-controls", /.+/);

      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await expect(workspace.getByTestId("agent-workspace-panel")).toBeVisible();
      await expect(workspace.getByTestId("agent-workspace-mission")).toBeVisible();
      if (viewport.width < 1180) {
        await workspace.getByTestId("agent-details-close").click();
      } else {
        await toggle.click();
      }
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(workspace.getByTestId("agent-workspace-panel")).toBeHidden();

      const widths = await page.evaluate(() => ({
        viewport: document.documentElement.clientWidth,
        document: document.documentElement.scrollWidth,
      }));
      expect(widths.document).toBeLessThanOrEqual(widths.viewport);
    }
  });

  test("mobile bottom navigation makes AI Desk the first primary destination", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/ai-desk");
    const firstDestination = page.getByTestId("shell-bottom-nav-ai-desk");
    await expect(firstDestination).toBeVisible();
    await expect(firstDestination).toHaveAttribute("href", "/ai-desk");
    await expect(page.getByTestId("shell-bottom-nav-dashboard")).toHaveCount(0);
  });

  test("mobile menu preserves seven primary Korean nav items", async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 1000 });
    await page.goto("/dashboard");
    await page.getByTestId("shell-full-menu-open").click();
    const nav = page.getByTestId("mobile-nav");
    for (const label of [
      "워크스페이스",
      "전략 탐색",
      "탐색 결과",
      "백테스트",
      "모의매매",
      "실전 진입",
      "시스템 설정",
    ]) {
      await expect(nav.getByText(label, { exact: true })).toBeVisible();
    }
    for (const label of removedNavLabels) {
      await expect(nav.getByText(label, { exact: true })).toHaveCount(0);
    }
  });

  test("dashboard shows lifecycle sections and primary actions", async ({
    page,
  }) => {
    await page.goto("/dashboard");
    await expect(page.getByTestId("lifecycle-dashboard")).toBeVisible({
      timeout: 15_000,
    });
    const startResearch = page.getByTestId("operator-start-search");
    await expect(startResearch).toBeVisible();
    await expect(startResearch).toHaveAttribute("href", "/ai-desk");
    await expect(startResearch).toHaveText("AI Desk에서 새 연구 시작");
    await expect(page.getByTestId("dash-research-summary")).toHaveAttribute(
      "href",
      /^\/(?:ai-desk|strategy-search(?:\?jobId=.*)?)$/,
    );
    await expect(page.getByTestId("dash-current-research")).toBeVisible();
    const liveGateLink = page.getByRole("link", { name: /실전 게이트/ }).first();
    await expect(liveGateLink).toBeVisible();
    await expect(liveGateLink).toHaveAttribute("href", "/live-trading");
    await expect(liveGateLink).toContainText(/차단|허용/);
  });

  test("research form starts with later expert controls locked", async ({ page }) => {
    await page.goto("/strategy-search");
    await expect(page.getByTestId("strategy-search-workbench")).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId("ss-min-winrate")).not.toBeVisible();
    await expect(page.getByTestId("ss-pattern-order_block")).not.toBeVisible();
  });

  test("results page shows the decision guide and current result sections", async ({ page }) => {
    await page.goto("/results");
    await expect(page.getByTestId("results-page")).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId("results-decision-guide")).toBeAttached();
    await expect(page.getByTestId("results-section-nav")).toBeVisible();
    await page.getByTestId("nav-results-section-library").click();
    await expect(page.getByTestId("results-full-ranking")).toBeVisible();
    await expect(page.getByTestId("library-toggle")).toHaveAttribute("aria-expanded", "true");
  });

  test("results research history management controls are visible", async ({
    page,
  }) => {
    await page.goto("/results");
    await page.getByTestId("nav-results-section-history").click();
    await expect(page.getByTestId("results-research-history")).toBeVisible({
      timeout: 15_000,
    });
    await page.getByTestId("history-toggle").click();
    await page.getByTestId("history-bulk-management").locator("summary").click();
    await expect(page.getByTestId("history-bulk-actions")).toBeVisible();
    await expect(page.getByTestId("history-view-default")).toBeVisible();
    await expect(page.getByTestId("history-view-archived")).toBeVisible();
    await expect(page.getByTestId("bulk-archive")).toBeVisible();
    await expect(page.getByTestId("bulk-delete")).toBeVisible();
    await expect(page.getByTestId("select-failed-jobs")).toBeVisible();
    await expect(page.getByTestId("select-cancelled-jobs")).toBeVisible();
    await expect(page.getByTestId("select-old-jobs")).toBeVisible();
  });

  test("live activation gates never auto-start live", async ({ page }) => {
    await page.goto("/live-trading");
    await expect(page.getByTestId("live-activation-gates")).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId("live-gate-blocked-notice")).toBeVisible();
  });

  test("settings includes system and expert sections", async ({ page }) => {
    await page.goto("/settings");
    await expect(page.getByRole("heading", { name: "시스템 설정" }).first()).toBeVisible();
    await expect(page.getByTestId("lifecycle-settings-shell")).toBeVisible({
      timeout: 15_000,
    });
    await page.getByTestId("settings-tab-btn-expert").click();
    await expect(page.getByTestId("settings-tab-expert")).toBeVisible();
    await page.getByTestId("settings-tab-btn-system").click();
    await expect(page.getByTestId("settings-tab-system")).toBeVisible();
    await page.getByTestId("settings-tab-btn-risk").click();
    await expect(page.getByTestId("settings-tab-risk")).toBeVisible();
  });

  test("expert wizard remains available via query gate", async ({ page }) => {
    await page.goto("/strategies?expert=1");
    await expect(page.getByTestId("expert-strategies-page")).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId("strategy-builder")).toBeVisible();
  });

  test("legacy strategy-performance redirects to results", async ({ page }) => {
    await page.goto("/strategy-performance");
    await expect(page).toHaveURL(/\/results/);
  });

  test("backtest page still runs", async ({ page }) => {
    await page.goto("/backtest");
    await expect(page.getByTestId("backtest-page")).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      page.getByTestId("backtest-page").getByTestId("backtest-review-workbench"),
    ).toBeVisible({
      timeout: 15_000,
    });
  });

  test("paper feedback actions visible", async ({ page }) => {
    await page.goto("/paper-trading");
    await expect(page.getByTestId("paper-feedback-actions")).toBeVisible({
      timeout: 15_000,
    });
  });
});
