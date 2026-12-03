import { expect, test } from "@playwright/test";
import fs from "node:fs";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("advanced Strategy Builder has no automated WCAG AA violations on desktop or mobile", async ({ page }) => {
  test.setTimeout(90_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  for (const viewport of [
    { name: "desktop", width: 1440, height: 1000 },
    { name: "mobile", width: 390, height: 844 },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const response = await page.goto("/strategies?expert=1", { waitUntil: "domcontentloaded" });
    expect(response?.ok(), `Builder returned ${response?.status() ?? "no response"}`).toBe(true);
    await expect(page.getByTestId("strategy-builder")).toBeVisible();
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
              nodes: Array<{ target: string[]; html?: string; failureSummary?: string }>;
            }>;
          }>;
        };
      }).axe;
      if (!runner) throw new Error("axe did not initialize");
      return runner.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      });
    });
    const violations = results.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      nodes: violation.nodes.map((node) => ({ target: node.target, html: node.html, failureSummary: node.failureSummary })),
    }));
    expect(violations, `${viewport.name} Builder accessibility violations: ${JSON.stringify(violations)}`).toEqual([]);
  }
});
