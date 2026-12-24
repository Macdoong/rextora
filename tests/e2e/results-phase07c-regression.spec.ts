import fs from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const origin = "http://127.0.0.1:3100";
const referenceTime = "2026-12-21T00:17:07";

const historicalPartialStorage = {
  totalJobs: null,
  activeJobs: null,
  archivedJobs: null,
  totalTrialFiles: null,
  top10Files: null,
  totalBytes: null,
  inventoryComplete: false,
  rawTrialRetentionPolicy: null,
  cache: {
    state: "stale" as const,
    reason: "legacy_partial" as const,
    asOf: referenceTime,
    lookupMs: 1,
    cachedDirectories: 265,
    cachedTrialFiles: 2_003_034,
    cachedTrialBytes: 1_565_541_511,
  },
};

function archivedRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `phase07c-archive-${index + 1}`,
    searchName: `보관 검증 ${index + 1}`,
    status: "completed",
    completionReason: null,
    uniqueEvaluatedCount: 0,
    qualifiedCount: 0,
    createdAt: referenceTime,
    updatedAt: referenceTime,
    symbols: ["BTCUSDT"],
    timeframe: "15m",
  }));
}

async function authenticate(page: Page) {
  const response = await page.request.post(origin + "/api/rextora/auth/login", {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(response.ok()).toBeTruthy();
}

async function fixtureCommonResultsRoutes(page: Page) {
  await page.route("**/api/rextora/strategies", (route) => route.fulfill({
    json: { ok: true, data: [] },
  }));
  await page.route("**/api/rextora/paper/session?active=1", (route) => route.fulfill({
    json: { ok: true, data: { active: null } },
  }));
  await page.route("**/api/rextora/strategy-search/storage-summary*", (route) => route.fulfill({
    json: { ok: true, data: historicalPartialStorage },
  }));
}

async function routeHistory(page: Page, handler: (route: Route) => Promise<void>) {
  await page.route("**/api/rextora/strategy-search?*", handler);
}

async function clickHistory(page: Page) {
  await page.getByTestId("nav-results-section-history").click();
  await expect(page.getByTestId("history-view-archived")).toBeVisible();
}

test("one archive transition keeps zero, nonzero, and limited counts stable", async ({ page }, info) => {
  let archivedReads = 0;
  await authenticate(page);
  await fixtureCommonResultsRoutes(page);
  await routeHistory(page, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("archivedOnly") !== "true") {
      await route.fulfill({ json: { ok: true, data: [] } });
      return;
    }
    archivedReads += 1;
    console.log(`PHASE07C_ARCHIVE_READ=${archivedReads}`);
    const count = [0, 3, 40][archivedReads - 1] ?? 40;
    await route.fulfill({ json: { ok: true, data: archivedRows(count) } });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/results?tab=advanced");
  await clickHistory(page);

  const archivedButton = page.getByTestId("history-view-archived");
  const status = page.getByTestId("history-archived-count-status");

  await archivedButton.click();
  await expect(archivedButton).toContainText("보관됨 (0)");
  await expect(status).toContainText("권한 적용된 보관 이력 0건");
  expect(archivedReads).toBe(1);
  await page.screenshot({ path: info.outputPath("archive-count-0-1440x900.png") });

  await page.reload();
  await clickHistory(page);
  const reloadedArchivedButton = page.getByTestId("history-view-archived");
  const reloadedStatus = page.getByTestId("history-archived-count-status");
  await reloadedArchivedButton.click();
  await expect(reloadedArchivedButton).toContainText("보관됨 (3)");
  await expect(reloadedStatus).toContainText("권한 적용된 보관 이력 3건");
  expect(archivedReads).toBe(2);
  await page.screenshot({ path: info.outputPath("archive-count-3-1440x900.png") });

  await page.reload();
  await clickHistory(page);
  const limitedArchivedButton = page.getByTestId("history-view-archived");
  const limitedStatus = page.getByTestId("history-archived-count-status");
  await limitedArchivedButton.click();
  await expect(limitedArchivedButton).toContainText("보관됨 (확인 불가)");
  await expect(limitedStatus).toContainText("한 번에 40건까지만 조회");
  expect(archivedReads).toBe(3);
  await page.screenshot({ path: info.outputPath("archive-count-limited-1440x900.png") });

  /* Each result class is loaded in a fresh page so the 2s owner cache cannot
     turn a count-state assertion into a cache-age race. */
});

test("obsolete archive responses cannot replace the newer selected view", async ({ page }) => {
  let archivedReads = 0;
  let startFirst!: () => void;
  let releaseFirst!: () => void;
  let finishFirst!: () => void;
  const firstStarted = new Promise<void>((resolve) => { startFirst = resolve; });
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const firstFinished = new Promise<void>((resolve) => { finishFirst = resolve; });
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await authenticate(page);
  await fixtureCommonResultsRoutes(page);
  await routeHistory(page, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("archivedOnly") !== "true") {
      await route.fulfill({ json: { ok: true, data: [] } });
      return;
    }
    archivedReads += 1;
    console.log(`PHASE07C_RACE_ARCHIVE_READ=${archivedReads}`);
    if (archivedReads === 1) {
      startFirst();
      try {
        await firstGate;
        await route.fulfill({ json: { ok: true, data: archivedRows(3) } });
      } catch {
        // The selected-view transition may cancel this deliberately stale route.
      } finally {
        finishFirst();
      }
      return;
    }
    await route.fulfill({ json: { ok: true, data: archivedRows(2) } });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/results?tab=advanced");
  await clickHistory(page);
  const archivedButton = page.getByTestId("history-view-archived");
  const defaultButton = page.getByTestId("history-view-default");
  const status = page.getByTestId("history-archived-count-status");

  await archivedButton.click();
  await firstStarted;
  await defaultButton.click();
  await archivedButton.click();
  await expect(archivedButton).toContainText("보관됨 (2)");
  await expect(status).toContainText("권한 적용된 보관 이력 2건");
  expect(archivedReads).toBe(2);

  releaseFirst();
  await firstFinished;
  await expect(archivedButton).toContainText("보관됨 (2)");
  await expect(status).toContainText("권한 적용된 보관 이력 2건");
  expect(pageErrors).toEqual([]);
});

test("manual archived retry remains available after a failed view transition", async ({ page }) => {
  let defaultReads = 0;
  let archivedReads = 0;
  await authenticate(page);
  await fixtureCommonResultsRoutes(page);
  await routeHistory(page, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("archivedOnly") === "true") {
      archivedReads += 1;
      if (archivedReads === 1) {
        await route.fulfill({ json: { ok: true, data: null } });
        return;
      }
      await route.fulfill({ json: { ok: true, data: archivedRows(2) } });
      return;
    }
    defaultReads += 1;
    await route.fulfill({ json: { ok: true, data: null } });
  });

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/results?tab=advanced");
  await expect.poll(() => defaultReads).toBe(1);
  await clickHistory(page);
  await expect(page.getByTestId("history-load-error")).toBeVisible();

  await page.getByTestId("history-view-archived").click();
  await expect(page.getByTestId("history-load-retry")).toBeVisible();
  await expect(page.getByTestId("history-view-archived")).toContainText("보관됨 (확인 불가)");
  await expect(page.getByTestId("history-archived-count-status")).toContainText("권한 적용된 보관 이력 조회가 실패했습니다");
  expect(archivedReads).toBe(1);

  await page.getByTestId("history-load-retry").click();
  await expect(page.getByTestId("history-view-archived")).toContainText("보관됨 (2)");
  await expect(page.getByTestId("history-archived-count-status")).toContainText("권한 적용된 보관 이력 2건");
  expect(archivedReads).toBe(2);
});

test("Storage notes avoid the fixed assistant at desktop, laptop, and mobile sizes", async ({ page }, info) => {
  fs.mkdirSync(info.outputDir, { recursive: true });
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await authenticate(page);
  await fixtureCommonResultsRoutes(page);
  await routeHistory(page, async (route) => route.fulfill({ json: { ok: true, data: [] } }));

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
    { width: 360, height: 800 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto("/results?tab=advanced");
    const fab = page.getByTestId("global-agent-fab");
    await expect(fab).toBeVisible();
    await expect(fab).toBeEnabled();
    await expect(page.getByTestId("storage-partial-subtotal")).toBeVisible();
    await expect(page.getByTestId("storage-cache-diagnostics")).toBeVisible();
    await expect(page.getByText("탐색별 원본 후보", { exact: true })).toBeVisible();

    const layout = await page.evaluate(() => {
      const fab = document.querySelector<HTMLElement>('[data-testid="global-agent-fab"]')!;
      const fabBox = fab.getBoundingClientRect();
      const selectors = [
        '[data-testid="storage-aggregate-status"]',
        '[data-testid="storage-partial-subtotal"]',
        '[data-testid="storage-cache-diagnostics"]',
        '[data-testid="storage-summary-ready"] > h3',
        '[data-testid="storage-summary-ready"] > small',
      ];
      const notes = selectors.flatMap((selector) => Array.from(document.querySelectorAll<HTMLElement>(selector)))
        .filter((node) => node.getClientRects().length > 0)
        .map((node) => {
          const box = node.getBoundingClientRect();
          const intersectionWidth = Math.max(0, Math.min(box.right, fabBox.right) - Math.max(box.left, fabBox.left));
          const intersectionHeight = Math.max(0, Math.min(box.bottom, fabBox.bottom) - Math.max(box.top, fabBox.top));
          return {
            testId: node.dataset.testid ?? node.tagName.toLowerCase(),
            left: box.left,
            right: box.right,
            top: box.top,
            bottom: box.bottom,
            overlapArea: intersectionWidth * intersectionHeight,
          };
        });
      const main = document.querySelector<HTMLElement>(".dashboard-main");
      return {
        viewport: { width: innerWidth, height: innerHeight },
        documentWidth: document.documentElement.scrollWidth,
        bottomPadding: main ? Number.parseFloat(getComputedStyle(main).paddingBottom) : 0,
        notes,
        fab: { left: fabBox.left, right: fabBox.right, top: fabBox.top, bottom: fabBox.bottom },
      };
    });
    console.log(`PHASE07C_STORAGE_LAYOUT_${viewport.width}x${viewport.height}=${JSON.stringify(layout)}`);
    expect(layout.viewport).toEqual(viewport);
    expect(layout.documentWidth).toBeLessThanOrEqual(viewport.width);
    expect(layout.notes.length).toBeGreaterThanOrEqual(5);
    expect(layout.notes.every((note) => note.overlapArea === 0)).toBeTruthy();
    if (viewport.width <= 767) expect(layout.bottomPadding).toBeGreaterThanOrEqual(136);
    else expect(layout.bottomPadding).toBeLessThan(136);

    await page.screenshot({ path: info.outputPath(`storage-${viewport.width}x${viewport.height}.png`) });

    if (viewport.width <= 390) {
      const initialScroll = await page.evaluate(() => window.scrollY);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const bottom = await page.evaluate(() => {
        const fab = document.querySelector<HTMLElement>('[data-testid="global-agent-fab"]')!.getBoundingClientRect();
        const note = document.querySelector<HTMLElement>('[data-testid="storage-partial-subtotal"]')!.getBoundingClientRect();
        const heading = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="storage-summary-ready"] h3'))
          .find((node) => node.textContent?.includes("탐색별 원본 후보"))!.getBoundingClientRect();
        const explanation = document.querySelector<HTMLElement>('[data-testid="storage-summary-ready"] > small')!.getBoundingClientRect();
        return {
          scrollY: window.scrollY,
          noteBottom: note.bottom,
          headingBottom: heading.bottom,
          explanationBottom: explanation.bottom,
          fabTop: fab.top,
          fabVisible: fab.bottom <= innerHeight && fab.top >= 0,
        };
      });
      console.log(`PHASE07C_STORAGE_BOTTOM_${viewport.width}x${viewport.height}=${JSON.stringify(bottom)}`);
      expect(bottom.scrollY).toBeGreaterThan(initialScroll);
      expect(bottom.fabVisible).toBe(true);
      expect(bottom.noteBottom).toBeLessThan(bottom.fabTop);
      expect(bottom.headingBottom).toBeLessThan(bottom.fabTop);
      expect(bottom.explanationBottom).toBeLessThan(bottom.fabTop);
      await page.screenshot({ path: info.outputPath(`storage-${viewport.width}x${viewport.height}-scrolled.png`) });
    }
  }

  expect(pageErrors).toEqual([]);
});
