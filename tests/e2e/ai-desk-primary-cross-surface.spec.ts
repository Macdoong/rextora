import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk conversation stays shared across Research and Results navigation", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  await page.goto("/ai-desk");
  await expect(page.getByTestId("sidebar-ai-desk-nav")).toBeVisible();
  const desktopDeskLink = page.getByTestId("sidebar-ai-desk-nav").getByRole("link", { name: "AI Desk" });
  await expect(desktopDeskLink).toHaveAttribute("aria-current", "page");
  const deskNavBox = await page.getByTestId("sidebar-ai-desk-nav").boundingBox();
  const lifecycleNavBox = await page.getByTestId("sidebar-lifecycle-nav").boundingBox();
  expect(deskNavBox && lifecycleNavBox && deskNavBox.y < lifecycleNavBox.y).toBe(true);
  const desk = page.getByTestId("dashboard-agent-workspace");
  await expect(desk).toBeVisible();
  await expect(desk).toHaveAttribute("data-agent-session-hydrated", "true");
  const sessionId = await page.evaluate(() =>
    localStorage.getItem("rextora.agent.v2.sessionId"),
  );
  expect(sessionId).toMatch(/^agent_[a-z0-9_-]{8,80}$/i);

  const query = "현재 저장된 작업 상태를 요약해 주세요.";
  const responsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === query,
  );
  await desk.getByTestId("agent-input-textarea").fill(query);
  await desk.getByTestId("agent-input-send").click();
  const response = await responsePromise;
  const responseText = await response.text();
  expect(response.ok(), responseText).toBe(true);
  const body = JSON.parse(responseText) as {
    conversationRoute?: { requestedWriteTools?: string[] };
    executionResult?: unknown;
  };
  expect(body.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
  expect(body.executionResult).toBeUndefined();
  await expect(desk.locator('[data-testid="agent-message-turn"]').last())
    .toContainText(query);

  await page.getByTestId("shell-lifecycle-nav-research").click();
  await expect(page).toHaveURL(/\/strategy-search/);
  expect(await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId")))
    .toBe(sessionId);

  // Strategy Search V5 hides the global floating launcher (strategy-search-v5.css:85);
  // verify the shared session restores via the global launcher on /results.
  await page.getByTestId("shell-lifecycle-nav-strategy").click();
  await expect(page).toHaveURL(/\/results/);
  await page.getByTestId("global-agent-fab").click();
  const drawer = page.getByTestId("global-agent-drawer");
  const restoredDesk = drawer.getByTestId("dashboard-agent-workspace");
  await expect(restoredDesk).toHaveAttribute("data-agent-session-hydrated", "true");
  await expect(restoredDesk.locator('[data-testid="agent-message-turn"]').last())
    .toContainText(query);

  await expect.poll(async () => {
    try {
      const persisted = await page.request.get(
        `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`,
      );
      if (!persisted.ok()) return false;
      const persistedBody = await persisted.json() as {
        session?: { conversationTurns?: Array<{ query?: string }> };
      };
      return persistedBody.session?.conversationTurns?.some((turn) => turn.query === query) ?? false;
    } catch {
      return false;
    }
  }, { timeout: 10_000 }).toBe(true);

  await page.getByTestId("global-agent-close").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId("shell-full-menu-open").click();
  const mobileDeskNav = page.getByTestId("mobile-ai-desk-nav");
  await expect(mobileDeskNav).toBeVisible();
  await expect(mobileDeskNav.getByRole("link", { name: "AI Desk" })).toBeVisible();
  const mobileDeskBox = await mobileDeskNav.boundingBox();
  const mobileStrategyBox = await page.getByTestId("mobile-nav").getByRole("link", { name: "전략 탐색" }).boundingBox();
  expect(mobileDeskBox && mobileStrategyBox && mobileDeskBox.y < mobileStrategyBox.y).toBe(true);
  await mobileDeskNav.getByRole("link", { name: "AI Desk" }).click();
  await expect(page).toHaveURL(/\/ai-desk/);
  await expect(page.getByTestId("mobile-nav")).toBeHidden();
});
