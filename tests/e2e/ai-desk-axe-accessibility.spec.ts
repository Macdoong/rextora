import fs from "node:fs";
import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk desktop, tablet, and mobile approval states have no WCAG 2.1 AA axe violations", async ({ page }) => {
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
  const jobsBefore = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(jobsBefore.ok(), await jobsBefore.text()).toBe(true);
  const jobsBeforeBody = await jobsBefore.json() as { data?: Array<{ id?: string }> };
  const jobIdsBefore = (jobsBeforeBody.data ?? []).map((job) => job.id).filter(Boolean);

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/ai-desk");
  const workspace = page.locator('[data-testid="dashboard-agent-workspace"]');
  await expect(workspace).toBeVisible();
  await page.addScriptTag({ content: fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8") });
  const scan = async (surface: string) => {
    const results = await page.evaluate(async () => {
      const runner = (window as Window & { axe?: { run: (context: Document, options: unknown) => Promise<{ violations: Array<{ id: string; impact: string | null; help: string; nodes: Array<{ target: string[]; failureSummary?: string }> }> }> } }).axe;
      if (!runner) throw new Error("axe did not initialize");
      return runner.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      });
    });
    expect(results.violations, `${surface} accessibility violations: ${JSON.stringify(results.violations)}`).toEqual([]);
  };
  await scan("desktop initial");

  const query = "[격리 E2E] BTCUSDT 15분봉, 최대 낙폭 12% 이하, 최소 거래 30회 이상으로 단일 후보 탐색 계획만 준비해 주세요. 실행하지 마세요.";
  const input = workspace.getByTestId("agent-input-textarea");
  await input.fill(query);
  const responsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === query,
  );
  await workspace.getByTestId("agent-input-send").click();
  const response = await responsePromise;
  const responseText = await response.text();
  expect(response.ok(), responseText).toBe(true);
  const plan = JSON.parse(responseText) as {
    conversationRoute?: { mode?: string; requestedWriteTools?: string[] };
    proposedAction?: unknown;
    executionResult?: unknown;
  };
  expect(plan.conversationRoute?.mode).toBe("PLAN_AND_APPROVE");
  expect(plan.conversationRoute?.requestedWriteTools).toContain("search.create");
  expect(plan.proposedAction).toBeTruthy();
  expect(plan.executionResult).toBeUndefined();
  await expect(workspace.getByTestId("agent-approval-center")).toBeVisible();
  await scan("desktop approval pending");

  await page.setViewportSize({ width: 768, height: 1024 });
  await scan("tablet approval pending");

  await page.setViewportSize({ width: 390, height: 844 });
  await scan("mobile approval pending");
  const jobsAfter = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(jobsAfter.ok(), await jobsAfter.text()).toBe(true);
  const jobsAfterBody = await jobsAfter.json() as { data?: Array<{ id?: string }> };
  expect((jobsAfterBody.data ?? []).map((job) => job.id).filter(Boolean)).toEqual(jobIdsBefore);
});
