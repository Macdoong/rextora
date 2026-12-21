import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { loginAsE2eCeo } from "./e2eAuth";

const routeSequence = [
  { name: "dashboard", href: "/dashboard", ready: '[data-testid="lifecycle-dashboard"]' },
  { name: "ai-desk", href: "/ai-desk", ready: '[data-testid="dashboard-agent-workspace"]' },
  // The results handoff is conditionally rendered inside the selected-job
  // panel; the stable page root exposes the actual new-search controls even
  // for an owner with no selected job.
  { name: "strategy-search", href: "/strategy-search", ready: '[data-testid="strategy-search-workbench"]' },
  { name: "backtest", href: "/backtest", ready: '[data-testid="backtest-page"]' },
  { name: "strategy-builder", href: "/strategies?expert=1", ready: '[data-testid="strategy-builder"]' },
  { name: "results", href: "/results", ready: '[data-testid="results-workbench"]' },
  { name: "strategy-management", href: "/results?tab=library", navHref: "/results", ready: '[data-testid="results-workbench"]' },
  { name: "paper", href: "/paper-trading", ready: '[data-testid="paper-trading-page"]' },
  { name: "live", href: "/live-trading", ready: '[data-testid="live-trading-page"]' },
  { name: "arena", href: "/scalp-arena", ready: '[data-testid="arena-v2"]' },
  { name: "settings", href: "/settings", ready: '[data-testid="settings-page"]' },
] as const;

type RouteProbe = {
  startedAt: number;
  loaderSeen: boolean;
  loaderVisibleAt: number | null;
  loaderDurationMs: number;
  observer: MutationObserver;
  animationFrame: number;
  stop: () => { loaderSeen: boolean; blockingDurationMs: number };
};

async function installTransitionProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    const startedAt = performance.now();
    const probe = {
      startedAt,
      loaderSeen: false,
      loaderVisibleAt: null as number | null,
      loaderDurationMs: 0,
      observer: null as MutationObserver | null,
      animationFrame: 0,
      stop: () => ({ loaderSeen: false, blockingDurationMs: 0 }),
    };
    const isLoaderVisible = () => {
      const element = document.querySelector(
        '.workspace-pending, [data-testid="rextora-route-loading-branding"]',
      );
      if (!(element instanceof HTMLElement)) return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== "hidden";
    };
    const sample = () => {
      const visible = isLoaderVisible();
      const now = performance.now();
      if (visible && probe.loaderVisibleAt == null) {
        probe.loaderSeen = true;
        probe.loaderVisibleAt = now;
      } else if (!visible && probe.loaderVisibleAt != null) {
        probe.loaderDurationMs += now - probe.loaderVisibleAt;
        probe.loaderVisibleAt = null;
      }
      probe.animationFrame = requestAnimationFrame(sample);
    };
    const observer = new MutationObserver((records) => {
      // Also catch a short-lived loading boundary that begins and ends between
      // two animation frames. It is recorded as an observed exposure.
      if (records.some((record) => [...record.addedNodes].some((node) =>
        node instanceof Element && (node.matches('.workspace-pending, [data-testid="rextora-route-loading-branding"]') ||
          node.querySelector('.workspace-pending, [data-testid="rextora-route-loading-branding"]'))))) {
        probe.loaderSeen = true;
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style"] });
    probe.observer = observer;
    probe.stop = () => {
      observer.disconnect();
      cancelAnimationFrame(probe.animationFrame);
      if (probe.loaderVisibleAt != null) probe.loaderDurationMs += performance.now() - probe.loaderVisibleAt;
      return { loaderSeen: probe.loaderSeen, blockingDurationMs: Math.round(probe.loaderDurationMs) };
    };
    (window as Window & { __navProbe?: RouteProbe }).__navProbe = probe as unknown as RouteProbe;
    probe.animationFrame = requestAnimationFrame(sample);
  });
}

async function waitForMeaningfulRoute(page: Page, readySelector: string) {
  const root = page.locator(readySelector).first();
  await expect(root).toBeVisible({ timeout: 20_000 });
  // Arena uses a dedicated full-screen shell outside the standard shell class;
  // main is the shared semantic boundary for both presentations.
  await expect(page.locator("main h1").first()).toBeVisible({ timeout: 20_000 });
  await expect.poll(async () => root.locator(
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]',
  ).count(), { timeout: 20_000 }).toBeGreaterThan(0);
  return root;
}

async function collectRouteState(page: Page, root: ReturnType<Page["locator"]>) {
  return root.evaluate((element) => {
    const controls = [...element.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]',
    )].filter((control) => {
      const rect = control.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(control).visibility !== "hidden";
    });
    const statuses = [...element.querySelectorAll<HTMLElement>("[role=status]")]
      .filter((status) => status.getBoundingClientRect().width > 0)
      .map((status) => status.innerText.trim().slice(0, 180));
    return {
      heading: element.querySelector("h1")?.textContent?.trim() ?? "",
      visibleActionableControls: controls.length,
      busyRegions: element.querySelectorAll('[aria-busy="true"]').length,
      visibleStatusMessages: statuses,
      visibleTextCharacters: (element.textContent ?? "").trim().length,
      dashboardChartVisible: Boolean(document.querySelector(".studio-grid canvas, .studio-grid svg")),
      dashboardQuoteRows: document.querySelectorAll(".studio-quote").length,
      dashboardQuotePlaceholders: [...document.querySelectorAll(".studio-quote")]
        .filter((row) => /…|미확인|—/.test(row.textContent ?? "")).length,
    };
  });
}

test("five-cycle menu revisit restores meaningful content and scoped workspace state", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsE2eCeo(page);
  await page.goto("/dashboard");
  await waitForMeaningfulRoute(page, '[data-testid="lifecycle-dashboard"]');
  const dismissOnboarding = page.getByTestId("first-run-later");
  await dismissOnboarding.waitFor({ state: "visible", timeout: 3_000 }).catch(() => {});
  if (await dismissOnboarding.isVisible().catch(() => false)) {
    await dismissOnboarding.click();
    await expect(page.locator('dialog[open][aria-label="Rextora 시작하기"]')).toHaveCount(0);
  }

  let documentLoads = 0;
  const rows: Array<Record<string, unknown>> = [];
  const routeApiRequests = new Map<string, string[]>();
  let currentRoute = "initial";
  page.on("request", (request) => {
    if (request.resourceType() === "document") documentLoads++;
    if (request.resourceType() !== "xhr" && request.resourceType() !== "fetch") return;
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) return;
    const bucket = routeApiRequests.get(currentRoute) ?? [];
    bucket.push(`${request.method()} ${url.pathname}${url.search}`);
    routeApiRequests.set(currentRoute, bucket);
  });

  let searchDraft = "";
  for (let cycle = 1; cycle <= 5; cycle++) {
    for (const route of routeSequence) {
      const target = new URL(route.href, "http://localhost");
      const navHref = "navHref" in route ? route.navHref : route.href;
      let link = page.locator(`.rextora-desktop-sidebar a[href="${navHref}"]`).first();
      // Arena intentionally has a dedicated shell. Return through its
      // canonical operator-center link before continuing with global menus.
      if (await link.count() === 0) {
        const returnToWorkspace = page.getByRole("link", { name: "운영센터로 돌아가기" });
        await expect(returnToWorkspace).toBeVisible();
        await returnToWorkspace.click();
        await expect(page).toHaveURL((url) => url.pathname === "/dashboard");
        await waitForMeaningfulRoute(page, '[data-testid="lifecycle-dashboard"]');
        link = page.locator(`.rextora-desktop-sidebar a[href="${navHref}"]`).first();
      }
      await expect(link).toBeVisible();
      currentRoute = `${cycle}:${route.name}`;
      const requestsBefore = routeApiRequests.get(currentRoute)?.length ?? 0;
      await installTransitionProbe(page);
      const startedAt = performance.now();
      await link.click();
      await expect(page).toHaveURL((url) => url.pathname === target.pathname);
      const root = await waitForMeaningfulRoute(page, route.ready);

      if (route.name === "dashboard") {
        await expect(page.getByLabel("종목", { exact: true }).first()).toBeVisible();
        await expect(page.locator(".studio-quote")).toHaveCount(5);
        await expect.poll(() => page.locator(
          '.studio-grid [data-testid="candlestick-chart-root"], .studio-grid .studio-unavailable',
        ).count(), { timeout: 15_000 }).toBeGreaterThan(0);
      }
      if (route.name === "strategy-search") {
        await expect(page.getByTestId("ss-list-loading")).toHaveCount(0, { timeout: 15_000 });
      }
      if (route.name === "results" || route.name === "strategy-management") {
        await expect(page.getByTestId("current-research-parent-loading")).toHaveCount(0, { timeout: 15_000 });
      }
      if (route.name === "strategy-management") {
        await page.getByTestId("nav-results-section-library").click();
        await expect(page.getByTestId("nav-results-section-library")).toBeVisible();
        await expect(page.getByTestId("nav-results-section-library")).toHaveAttribute("aria-current", "location");
        await expect(page).toHaveURL((url) => url.search === "?tab=library");
      }

      const readyMs = Math.round(performance.now() - startedAt);
      await page.waitForTimeout(100);
      const state = await collectRouteState(page, root);
      const probe = await page.evaluate(() => {
        const windowWithProbe = window as Window & { __navProbe?: RouteProbe };
        return windowWithProbe.__navProbe?.stop() ?? { loaderSeen: false, blockingDurationMs: 0 };
      });
      const requests = routeApiRequests.get(currentRoute) ?? [];
      const requestCounts = new Map<string, number>();
      for (const request of requests) requestCounts.set(request, (requestCounts.get(request) ?? 0) + 1);
      const duplicateRequests = [...requestCounts].filter(([, count]) => count > 1);
      rows.push({
        cycle,
        route: route.name,
        meaningfulContentMs: readyMs,
        principalControlReadyMs: readyMs,
        blockingLoaderSeen: probe.loaderSeen,
        blockingLoaderDurationMs: probe.blockingDurationMs,
        apiRequests: requests,
        apiRequestCount: requests.length,
        duplicateApiRequests: duplicateRequests,
        state,
      });

      if (cycle === 1 && route.name === "dashboard") {
        await page.getByLabel("종목", { exact: true }).first().selectOption("ETH");
        await page.getByLabel("봉 간격", { exact: true }).first().selectOption("1h");
        await expect.poll(() => page.evaluate(() =>
          Object.entries(window.sessionStorage).find(([key]) => key.startsWith("rextora.market-selection.v1:"))?.[1] ?? "",
        )).toContain('"symbol":"ETH"');
      }
      if (cycle === 1 && route.name === "strategy-search") {
        const draft = page.getByTestId("ss-search-name");
        if (await draft.count()) {
          searchDraft = "메뉴 복귀 상태 확인";
          await draft.fill(searchDraft);
          await page.waitForTimeout(350); // existing draft persistence debounce; no job is created.
        }
      }
      if (cycle > 1 && route.name === "strategy-search" && searchDraft) {
        await expect(page.getByTestId("ss-search-name")).toHaveValue(searchDraft);
      }

      if (cycle === 1) {
        const screenshotRoot = path.join(process.cwd(), "test-results", process.env.REXTORA_BENCHMARK_FOLDER ?? "v2-navigation-repair", "desktop");
        fs.mkdirSync(screenshotRoot, { recursive: true });
        await page.screenshot({ path: path.join(screenshotRoot, `${route.name}-1440x900.png`), fullPage: false });
      }
    }
  }

  await page.locator('.rextora-desktop-sidebar a[href="/dashboard"]').first().click();
  await waitForMeaningfulRoute(page, '[data-testid="lifecycle-dashboard"]');
  await expect(page.getByLabel("종목", { exact: true }).first()).toHaveValue("ETH");
  await expect(page.getByLabel("봉 간격", { exact: true }).first()).toHaveValue("1h");

  const warm = rows.filter((row) => Number(row.cycle) >= 2).map((row) => Number(row.meaningfulContentMs)).sort((a, b) => a - b);
  const allRequests = [...routeApiRequests.values()].flat();
  const perEndpoint = new Map<string, number>();
  for (const request of allRequests) {
    const endpoint = request.replace(/\?.*$/, "");
    perEndpoint.set(endpoint, (perEndpoint.get(endpoint) ?? 0) + 1);
  }
  const report = {
    buildId: fs.readFileSync(path.join(process.cwd(), process.env.REXTORA_NEXT_DIST_DIR || ".next", "BUILD_ID"), "utf8").trim(),
    viewport: "1440x900 CSS px",
    dataRoot: "Playwright 전용 임시 데이터 루트; 소유자 데이터와 분리",
    cycles: 5,
    routeCount: routeSequence.length,
    rows,
    warmRouteVisits: warm.length,
    warmBlockingLoaders: rows.filter((row) => row.cycle >= 2 && row.blockingLoaderSeen).length,
    warmMeaningfulContentMedianMs: warm[Math.floor(warm.length / 2)] ?? null,
    warmMeaningfulContentP95Ms: warm[Math.ceil(warm.length * 0.95) - 1] ?? null,
    documentLoads,
    apiRequestsByEndpoint: Object.fromEntries(perEndpoint),
    duplicateApiRequestCount: rows.reduce((sum, row) => sum + (row.duplicateApiRequests as unknown[]).length, 0),
    workspaceStateRestored: true,
  };
  const outDir = path.join(process.cwd(), "test-results", process.env.REXTORA_BENCHMARK_FOLDER ?? "v2-navigation-repair");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "navigation-benchmark.json"), JSON.stringify(report, null, 2));
  expect(documentLoads).toBe(0);
  expect(rows).toHaveLength(55);
  expect(rows.every((row) => Number((row.state as { visibleActionableControls: number }).visibleActionableControls) > 0)).toBe(true);
});
