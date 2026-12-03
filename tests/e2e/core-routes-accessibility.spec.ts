import { expect, test } from "@playwright/test";
import fs from "node:fs";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const routes = [
  "/dashboard",
  "/ai-desk",
  "/strategy-search",
  "/strategy-search/compare",
  "/strategy-search/report",
  "/results",
  "/backtest",
  "/paper-trading",
  "/live-trading",
  "/settings",
  "/strategies?expert=1",
  "/risk",
  "/alerts",
  "/ai-candidates",
  "/cost-analysis",
];

test("core customer routes have no automated WCAG AA violations or document overflow across responsive widths", async ({ page }) => {
  test.setTimeout(180_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  const violations: string[] = [];
  const scan = async (route: string, viewport: string) => {
    await page.evaluate(async () => {
      await document.fonts.ready;
      const finiteAnimations = document.getAnimations({ subtree: true }).filter((animation) => {
        const endTime = animation.effect?.getComputedTiming().endTime;
        return typeof endTime === "number" && Number.isFinite(endTime);
      });
      await Promise.allSettled(finiteAnimations.map((animation) => animation.finished));
    });
    await page.addScriptTag({ content: fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8") });
    const results = await page.evaluate(async () => {
      const runner = (window as Window & {
        axe?: {
          run: (context: Document, options: unknown) => Promise<{
            violations: Array<{
              id: string;
              impact: string | null;
              help: string;
              nodes: Array<{
                target: string[];
                html?: string;
                failureSummary?: string;
                any?: Array<{ data?: Record<string, unknown> }>;
              }>;
            }>;
          }>;
        };
      }).axe;
      if (!runner) throw new Error("axe did not initialize");
      return runner.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      });
    });
    for (const violation of results.violations) {
      const nodes = violation.nodes.slice(0, 12).map((node) => {
        const target = node.target.join(", ");
        const detail = node.any?.[0]?.data as {
          fgColor?: string;
          bgColor?: string;
          contrastRatio?: number;
          expectedContrastRatio?: string;
        } | undefined;
        const markup = ` ${node.html?.slice(0, 240) ?? ""}`;
        return `${target}${detail?.fgColor ? ` (${detail.fgColor} on ${detail.bgColor}, ${detail.contrastRatio}:${detail.expectedContrastRatio})` : ""}${markup}`;
      });
      violations.push(`${route} ${viewport}: ${violation.id}/${violation.impact}: ${nodes.join("; ")}${violation.nodes.length > 12 ? `; … ${violation.nodes.length - 12} more nodes` : ""}`);
    }
  };

  for (const viewport of [
    { name: "desktop", width: 1440, height: 1000 },
    { name: "tablet", width: 768, height: 1024 },
    { name: "mobile", width: 390, height: 844 },
    { name: "mobile-narrow", width: 320, height: 800 },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    for (const route of routes) {
      const response = await page.goto(route, { waitUntil: "domcontentloaded" });
      expect(response?.ok(), `${route} returned ${response?.status() ?? "no response"}`).toBe(true);
      await expect(page.locator("body")).toBeVisible();
      const hydratedRouteMarkers: Record<string, string> = {
        "/dashboard": "lifecycle-dashboard",
        "/ai-desk": "dashboard-agent-workspace",
        "/strategy-search": "strategy-search-workbench",
        "/strategy-search/compare": "strategy-search-compare-page",
        "/strategy-search/report": "strategy-search-report-page",
        "/results": "results-workbench",
        "/backtest": "backtest-review-workbench",
        "/paper-trading": "paper-trading-page",
        "/live-trading": "live-trading-page",
        "/settings": "settings-tabs",
        "/strategies?expert=1": "expert-strategies-page",
        "/risk": "risk-operator-page",
      };
      const marker = hydratedRouteMarkers[route];
      if (marker) {
        await expect(page.getByTestId(marker)).toBeVisible();
      } else {
        const routeHeadings: Record<string, string> = {
          "/alerts": "알림 / 텔레그램",
          "/ai-candidates": "AI 후보 랭킹",
          "/cost-analysis": "비용 분석",
        };
        await expect(page.getByRole("heading", { level: 1, name: routeHeadings[route]!, exact: true })).toBeVisible();
      }
      if (route === "/live-trading") {
        await expect(page.getByTestId("live-activation-gates")).toBeVisible();
        await expect(page.getByTestId("live-gate-blocked-notice")).toBeVisible();
        await expect(page.getByTestId("live-start")).toBeDisabled();
      }
      if (viewport.name === "desktop" && route === "/dashboard") {
        await expect(page.getByRole("navigation", { name: "주요 메뉴" })).toBeVisible();
      }
      if (viewport.width <= 390 && route === "/dashboard") {
        await page.getByTestId("shell-full-menu-open").click();
        await expect(page.getByRole("navigation", { name: "전체 메뉴" })).toBeVisible();
        await expect(page.getByRole("navigation", { name: "주요 이동" })).toBeVisible();
      }
      if (route === "/results") {
        await expect(page.locator('[aria-busy="true"]:visible')).toHaveCount(0);
      }
      if (route === "/ai-candidates" && viewport.width <= 390) {
        const candidateTableRegion = page.getByRole("region", { name: "AI 진입 후보 표 가로 스크롤 영역" });
        await expect(candidateTableRegion).toBeVisible();
        await expect(candidateTableRegion).toHaveAttribute("tabindex", "0");
        await candidateTableRegion.focus();
        expect(await candidateTableRegion.evaluate((element) => document.activeElement === element)).toBe(true);
      }
      if (route === "/alerts") {
        await page.getByRole("button", { name: "테스트 발송" }).hover();
        await scan(route, `${viewport.name} hover`);
        await page.mouse.move(0, 0);
      }
      await page.evaluate(async () => {
        await document.fonts.ready;
        const finiteAnimations = document.getAnimations({ subtree: true }).filter((animation) => {
          const endTime = animation.effect?.getComputedTiming().endTime;
          return typeof endTime === "number" && Number.isFinite(endTime);
        });
        await Promise.allSettled(finiteAnimations.map((animation) => animation.finished));
      });
      if (route === "/ai-desk") {
        const detailsPanel = page.getByTestId("agent-details-panel");
        await expect(detailsPanel).toBeVisible();
        await expect(detailsPanel).toHaveAttribute("role", "region");
        await expect(detailsPanel).toHaveAttribute("tabindex", "0");
        expect(await detailsPanel.getAttribute("aria-labelledby")).toBeTruthy();
        await detailsPanel.focus();
        expect(await detailsPanel.evaluate((element) => document.activeElement === element)).toBe(true);
      }
      const documentWidth = await page.evaluate(() => ({
        viewport: document.documentElement.clientWidth,
        content: document.documentElement.scrollWidth,
      }));
      if (documentWidth.content > documentWidth.viewport) {
        violations.push(
          `${route} ${viewport.name}: document horizontal overflow ${documentWidth.content}px > ${documentWidth.viewport}px`,
        );
      }
      await scan(route, viewport.name);
      if (route === "/settings") {
        const tabStates = [
          { id: "expert", marker: "settings-tab-expert" },
          { id: "risk", marker: "settings-tab-risk" },
          { id: "system", marker: "settings-tab-system" },
        ];
        for (const state of tabStates) {
          await page.getByTestId(`settings-tab-btn-${state.id}`).click();
          await expect(page.getByTestId(state.marker)).toBeVisible();
          await scan(`${route} ${state.id} tab ${viewport.name}`);
        }
      }
    }
  }
  expect(violations).toEqual([]);
});
