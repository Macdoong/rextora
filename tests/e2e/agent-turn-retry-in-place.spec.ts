import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk retry keeps one conversation turn while issuing a fresh bounded attempt", async ({ page }) => {
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  const attempts: Array<{ turnId?: string; requestAttemptId?: string }> = [];
  await page.route("**/api/rextora/agent", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    attempts.push(route.request().postDataJSON() as { turnId?: string; requestAttemptId?: string });
    if (attempts.length === 1) return route.abort("failed");
    return route.continue();
  });

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/ai-desk");
  const panel = page.getByTestId("dashboard-agent-workspace");
  await expect(panel).toHaveAttribute("data-agent-session-hydrated", "true");
  const prompt = `[격리 재시도 오류 검증] ${Date.now()} 연결 오류 후 같은 요청만 다시 시도합니다.`;
  const input = panel.getByTestId("agent-input-textarea");
  await input.fill(prompt);
  await panel.getByTestId("agent-input-send").click();

  const matchingTurns = () => panel.locator('[data-testid="agent-message-turn"]').filter({ hasText: prompt });
  await expect(matchingTurns().first().getByTestId("agent-turn-error")).toContainText("에이전트에 연결할 수 없습니다");
  await matchingTurns().last().getByRole("button", { name: "다시 시도" }).click();

  await expect.poll(() => attempts.length).toBe(2);
  await expect(matchingTurns()).toHaveCount(1);
  await expect(matchingTurns().first().getByTestId("agent-conversational-answer")).toBeVisible();
  expect(attempts[0]?.turnId).toBeTruthy();
  expect(attempts[1]?.turnId).toBe(attempts[0]?.turnId);
  expect(attempts[0]?.requestAttemptId).toBeTruthy();
  expect(attempts[1]?.requestAttemptId).toBeTruthy();
  expect(attempts[1]?.requestAttemptId).not.toBe(attempts[0]?.requestAttemptId);

  await page.reload();
  await expect(panel).toHaveAttribute("data-agent-session-hydrated", "true");
  await expect(matchingTurns()).toHaveCount(1);
  await expect(matchingTurns().first().getByTestId("agent-conversational-answer")).toBeVisible();
});
