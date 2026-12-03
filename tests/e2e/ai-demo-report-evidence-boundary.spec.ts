import { expect, test } from "@playwright/test";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk research report preserves the synthetic demo evidence boundary", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  expect(dataRoot).toBeTruthy();
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  const initialize = await page.request.post(`${origin}/api/rextora/first-run/demo`, {
    data: { confirm: true },
    headers: { Origin: origin },
  });
  expect(initialize.status(), await initialize.text()).toBe(200);

  const response = await page.request.get(
    `${origin}/api/rextora/strategy-search/search_d0000001-0000-4000-8000-000000000001/research-report`,
  );
  const body = await response.json() as {
    data?: { response?: { researchReport?: {
      isDemoFixture?: boolean;
      recommendationDecision?: { kind?: string };
      candidates?: unknown[];
      candidateReviewPolicy?: { eligibleCandidateCount?: number };
    } } };
  };
  expect(response.ok(), JSON.stringify(body)).toBe(true);
  expect(body.data?.response?.researchReport).toMatchObject({
    isDemoFixture: true,
    recommendationDecision: { kind: "NO_RECOMMENDATION" },
    candidates: [],
    candidateReviewPolicy: { eligibleCandidateCount: 0 },
  });

  const sessionId = `agent_ai_demo_report_${Math.random().toString(36).slice(2, 10)}`;
  const session = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId,
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
      entityMemory: { ...emptyEntityMemory(), jobId: "search_d0000001-0000-4000-8000-000000000001" },
    },
  });
  expect(session.ok(), await session.text()).toBe(true);
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
    key: "rextora.agent.v2.sessionId",
    value: sessionId,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  const query = "이 탐색의 연구 현황과 근거를 보여줘";
  await input.fill(query);
  const reportResponsePromise = page.waitForResponse((candidate) =>
    candidate.url().endsWith("/api/rextora/agent") &&
    candidate.request().method() === "POST" &&
    candidate.request().postDataJSON()?.query === query,
  );
  await workspace.getByTestId("agent-input-send").click();
  const reportResponse = await reportResponsePromise;
  expect(reportResponse.ok(), await reportResponse.text()).toBe(true);
  const renderedReport = workspace.getByTestId("agent-research-report-summary").last();
  const demoBanner = renderedReport.getByTestId("agent-research-report-demo-banner");
  await expect(demoBanner).toBeVisible();
  await expect(demoBanner).toContainText("데모 예시 데이터입니다");
  await expect(demoBanner).toContainText("실제 시장 데이터로 수행한 연구가 아니며");
  await expect(renderedReport.getByTestId("agent-research-report-open-results"))
    .toHaveAttribute("href", /demo=1/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);

  await page.reload();
  await expect(workspace.getByTestId("agent-input-textarea")).toBeVisible();
  const persistedReport = workspace.getByTestId("agent-research-report-summary").last();
  await expect(persistedReport.getByTestId("agent-research-report-demo-banner")).toBeVisible();
  await expect(persistedReport.getByTestId("agent-research-report-open-results"))
    .toHaveAttribute("href", /demo=1/);
});
