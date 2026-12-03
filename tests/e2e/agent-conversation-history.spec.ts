import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk keeps the prior conversation when starting a new one", async ({ page }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);

  const sessionId = `agent_historyseed_${Math.random().toString(36).slice(2, 10)}`;
  const query = "이전 대화 1 보존 확인";
  const conversationTurns = Array.from({ length: 75 }, (_, index) => ({
    id: `turn-history-seed-${index + 1}`,
    query: index === 74 ? "가장 최근 대화 75" : `이전 대화 ${index + 1} 보존 확인`,
    response: null,
    error: null,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
  }));
  const patch = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId,
      updatedAt: new Date().toISOString(),
      conversationTurns,
    },
  });
  expect(patch.ok(), await patch.text()).toBe(true);
  await page.addInitScript((id) => {
    localStorage.setItem("rextora.agent.v2.sessionId", id);
  }, sessionId);

  await page.goto("/ai-desk");
  await page.getByTestId("global-agent-fab").click();
  const drawer = page.getByTestId("global-agent-drawer");
  const panel = drawer.getByTestId("dashboard-agent-workspace");
  await expect(panel).toHaveAttribute("data-agent-session-hydrated", "true");
  await expect(panel).toContainText("가장 최근 대화 75");
  await panel.getByRole("button", { name: "이전 대화 49개 보기" }).click();
  await expect(panel.getByTestId("agent-load-older-turns")).toContainText("이전 메시지 25개 더 불러오기");
  await panel.getByTestId("agent-load-older-turns").click();
  await expect(panel).toContainText(query);
  await expect(panel.getByTestId("agent-message-turn")).toHaveCount(75);

  const originalSessionId = await page.evaluate(() =>
    localStorage.getItem("rextora.agent.v2.sessionId"),
  );
  expect(originalSessionId).toBeTruthy();
  const newConversationButton = panel.getByTestId("agent-new-conversation");
  await expect(newConversationButton).toBeEnabled();
  const sessionResponses: Array<{ method: string; status: number; sessionId?: string; applied?: boolean }> = [];
  page.on("response", async (response) => {
    if (!response.url().includes("/api/rextora/agent/session")) return;
    let body: { session?: { sessionId?: string }; applied?: boolean } = {};
    try { body = await response.json(); } catch { /* retain status for non-JSON failures */ }
    sessionResponses.push({
      method: response.request().method(),
      status: response.status(),
      sessionId: body.session?.sessionId,
      applied: body.applied,
    });
  });
  await newConversationButton.click();
  try {
    await expect.poll(() => page.evaluate(() =>
      localStorage.getItem("rextora.agent.v2.sessionId"),
    ), { timeout: 5_000 }).not.toBe(originalSessionId);
  } catch {
    throw new Error(`New conversation did not switch session. Responses: ${JSON.stringify(sessionResponses)}`);
  }
  const newSessionId = await page.evaluate(() =>
    localStorage.getItem("rextora.agent.v2.sessionId"),
  );
  expect(newSessionId).toBeTruthy();

  const activeConversation = panel.getByTestId("agent-conversation-scroll");
  await expect(activeConversation.getByTestId("agent-message-turn")).toHaveCount(0);
  await expect(activeConversation).not.toContainText(query);

  await panel.getByTestId("agent-conversation-history").click();
  const history = panel.getByRole("region", { name: "저장된 대화 목록" });
  const priorConversation = history.getByRole("button", { name: new RegExp(query) }).first();
  await expect(priorConversation).toBeVisible();
  await expect(priorConversation).toContainText("75개 메시지");
  await priorConversation.click();
  await expect(panel).toContainText("가장 최근 대화 75");
  await panel.getByTestId("agent-load-older-turns").click();
  await expect(panel).toContainText(query);
});

test("AI Desk can load saved conversations beyond the first history page", async ({ page }) => {
  test.setTimeout(120_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);

  const marker = `conversation-page-${Math.random().toString(36).slice(2, 10)}`;
  for (let index = 0; index < 35; index += 1) {
    const sessionId = `agent_historypage${marker.replace(/[^a-z0-9]/gi, "").slice(0, 16)}${String(index).padStart(2, "0")}`;
    const response = await page.request.patch(`${origin}/api/rextora/agent/session`, {
      data: {
        sessionId,
        updatedAt: new Date(Date.now() + index).toISOString(),
        conversationTurns: [{
          id: `turn-${index}`,
          query: `${marker}-saved-${index}`,
          response: null,
          error: null,
          timestamp: new Date(Date.now() + index).toISOString(),
        }],
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }

  await page.goto("/ai-desk");
  await page.getByTestId("global-agent-fab").click();
  const panel = page.getByTestId("global-agent-drawer").getByTestId("dashboard-agent-workspace");
  await expect(panel).toHaveAttribute("data-agent-session-hydrated", "true");
  await panel.getByTestId("agent-conversation-history").click();
  const history = panel.getByRole("region", { name: "저장된 대화 목록" });
  const markerConversations = history.getByRole("button", { name: new RegExp(marker) });
  await expect.poll(() => markerConversations.count()).toBeGreaterThan(0);
  expect(await markerConversations.count()).toBeLessThan(35);
  await history.getByTestId("agent-load-older-conversations").click();
  await expect(markerConversations).toHaveCount(35);
});
