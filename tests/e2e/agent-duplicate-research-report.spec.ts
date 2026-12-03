import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk retains every conversation turn while showing one exact duplicate research report", async ({ page }) => {
  test.setTimeout(45_000);
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);

  const sessionId = "agent_duplicate_report_ui_regression";
  const now = "2026-10-22T00:00:00.000Z";
  const reportFacts = [
    { source: "strategy_search_jobs", labelKo: "실험 퍼널", value: "평가 10개 · 조건 통과 1개" },
    { source: "strategy_search_jobs", labelKo: "검증 수준", value: "불충분한 증거" },
    { source: "strategy_search_jobs", labelKo: "추천 상태", value: "추천 없음" },
  ];
  const conversationTurns = ["첫 질문", "후속 질문", "마지막 질문"].map((query, index) => ({
    id: `turn-${index + 1}`,
    query,
    error: null,
    timestamp: now,
    response: {
      intentType: "research_analysis",
      conclusionKo: `답변 ${index + 1}`,
      explanationKo: "현재 저장된 탐색 상태를 설명합니다.",
      interpretationKo: "",
      interpretationSource: "local",
      actions: [],
      facts: reportFacts,
      scope: { jobId: "search_shared_fixture" },
      safetyBlocked: false,
      respondedAt: now,
    },
  }));

  await page.addInitScript((id) => {
    localStorage.setItem("rextora.agent.v2.sessionId", id);
  }, sessionId);
  await page.route("**/api/rextora/agent/session?sessionId=**", async (route) => {
    await route.fulfill({
      json: {
        ok: true,
        source: "server",
        conversationHistory: { totalTurns: 3, hasOlder: false, oldestTurnId: "turn-1" },
        activePaperStatus: null,
        session: {
          sessionId,
          createdAt: now,
          updatedAt: now,
          conversationTurns,
          workspace: { pinnedObjective: null, researchWorkspace: null },
          pendingPlan: null,
          pendingApproval: null,
          entityMemory: null,
          currentLifecycle: null,
          missionTimeline: null,
          taskQueueSummary: null,
          reasoningContext: null,
          lastExecution: null,
          lastRecommendation: null,
        },
      },
    });
  });

  await page.goto("/ai-desk");
  const panel = page.getByTestId("dashboard-agent-workspace");
  await expect(panel).toHaveAttribute("data-agent-session-hydrated", "true");
  const turns = panel.getByTestId("agent-message-turn");
  await expect(turns).toHaveCount(3);
  await expect(panel.getByTestId("agent-research-report-summary")).toHaveCount(1);
  await expect(turns.nth(0)).toContainText("첫 질문");
  await expect(turns.nth(1)).toContainText("후속 질문");
  await expect(turns.nth(2)).toContainText("마지막 질문");
  await expect(turns.nth(0).getByTestId("agent-research-report-summary")).toHaveCount(0);
  await expect(turns.nth(1).getByTestId("agent-research-report-summary")).toHaveCount(0);
  await expect(turns.nth(2).getByTestId("agent-research-report-summary")).toContainText("추천 없음");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  const mobilePanel = page.getByTestId("dashboard-agent-workspace");
  await expect(mobilePanel).toHaveAttribute("data-agent-session-hydrated", "true");
  await expect(mobilePanel.getByTestId("agent-message-turn")).toHaveCount(3);
  await expect(mobilePanel.getByTestId("agent-research-report-summary")).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
