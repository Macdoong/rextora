import { expect, test } from "@playwright/test";
import path from "node:path";
import { createUser } from "../../src/lib/rextora/auth/userStore";
import { buildNewSearchPlan } from "../../src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { ensureAgentSession } from "../../src/lib/rextora/agent/v2/session/sessionStore";
import { resolveOwnedAgentSessionId, saveSessionRecord } from "../../src/lib/rextora/agent/v2/session/sessionPersistence";
import { createStrategySearchJobApi } from "../../src/lib/rextora/strategySearch/jobApiService";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk presents saved research history beside the workspace and keeps it collapsible on mobile", async ({ page }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  const origin = "http://127.0.0.1:3100";
  const username = `history_empty_${Math.random().toString(36).slice(2, 10)}`;
  const password = `history-${Math.random().toString(36).slice(2, 12)}-pass`;
  await createUser({ username, displayName: "격리 기록 확인", role: "ceo", password });
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username, password },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/ai-desk");
  const panel = page.getByTestId("dashboard-agent-workspace");
  const history = panel.getByRole("region", { name: "저장된 대화 목록" });
  await expect(panel.getByTestId("agent-conversation-history")).toHaveAttribute("aria-expanded", "false");
  await expect(history).toBeHidden();
  await panel.getByTestId("agent-conversation-history").click();
  await expect(history).toBeVisible();
  await expect(panel.getByTestId("agent-conversation-history")).toHaveAttribute("aria-expanded", "true");
  await expect(panel.getByTestId("agent-research-history-empty")).toBeVisible();
  const historyBox = await history.boundingBox();
  const conversationBox = await panel.getByTestId("agent-conversation-scroll").boundingBox();
  expect(historyBox && conversationBox && historyBox.x < conversationBox.x).toBe(true);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(history).toBeVisible();
  await history.getByRole("button", { name: "대화 목록 닫기" }).click();
  await expect(history).toBeHidden();
  await panel.getByTestId("agent-conversation-history").click();
  await expect(history).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("AI Desk finds a saved research conversation in an older paginated history page", async ({ page }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  process.env.REXTORA_AGENT_SESSIONS_DIR = path.join(dataRoot, "agent-sessions");

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const marker = `older-link-${Math.random().toString(36).slice(2, 10)}`;
  const { draft } = buildNewSearchPlan({ symbol: "BTCUSDT", timeframe: "15m" });
  const job = createStrategySearchJobApi(draft.createBody, {
    rootDir: path.join(dataRoot, "strategy-search"),
    ownerUserId: ownerUserId!,
  });

  // Put the matching conversation beyond the per-click search budget. Earlier
  // specs may also have created sessions for this shared disposable owner.
  // The UI must continue from its persisted cursor on a subsequent click.
  const seededSessionCount = 395;
  for (let index = 0; index < seededSessionCount; index += 1) {
    const clientId = `agent_${marker.replace(/[^a-z0-9]/gi, "")}_${String(index).padStart(2, "0")}`;
    const sessionId = resolveOwnedAgentSessionId(clientId, ownerUserId!);
    const record = ensureAgentSession(sessionId);
    const updatedAt = new Date(Date.now() - (seededSessionCount - index) * 60_000).toISOString();
    saveSessionRecord({
      ...record,
      createdAt: updatedAt,
      updatedAt,
      conversationTurns: [{
        id: `turn-${marker}-${index}`,
        query: `${marker} saved conversation ${index}`,
        response: index === 0 ? { scope: { jobId: job.id } } as never : null,
        error: null,
        timestamp: updatedAt,
      }],
    });
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/ai-desk");
  const panel = page.getByTestId("dashboard-agent-workspace");
  await expect(panel).toHaveAttribute("data-agent-session-hydrated", "true");
  const history = panel.getByRole("region", { name: "저장된 대화 목록" });
  await expect(panel.getByTestId("agent-conversation-history")).toHaveAttribute("aria-expanded", "false");
  await expect(history).toBeHidden();
  await panel.getByTestId("agent-conversation-history").click();
  await expect(history).toBeVisible();
  const researchHistory = panel.getByTestId("agent-research-history");
  const jobRow = researchHistory.locator(`[data-testid="agent-research-history-item"][data-job-id="${job.id}"]`);
  await expect(jobRow).toBeVisible();

  const sessionListRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/rextora/agent/sessions?")) sessionListRequests.push(request.url());
  });
  await jobRow.click();
  const findOlder = researchHistory.getByTestId("agent-research-history-find-conversation");
  await expect(findOlder).toBeVisible();
  await expect(researchHistory.getByTestId("agent-research-history-conversation-not-found")).toHaveCount(0);
  expect(sessionListRequests).toHaveLength(0);

  await findOlder.click();
  const openConversation = researchHistory.getByTestId("agent-research-history-open-conversation");
  let searchClicks = 1;
  while (!(await openConversation.count()) && searchClicks < 20) {
    await expect.poll(async () => {
      if (await openConversation.count()) return "found";
      if (await researchHistory.getByTestId("agent-research-history-conversation-not-found").count()) return "finished";
      if (!(await findOlder.count())) return "loading";
      return (await findOlder.isEnabled({ timeout: 1_000 }).catch(() => false)) ? "ready" : "loading";
    }, { timeout: 30_000 }).not.toBe("loading");
    if (await openConversation.count()) break;
    await findOlder.click();
    searchClicks += 1;
  }
  await expect(openConversation).toContainText(`${marker} saved conversation 0`);
  expect(sessionListRequests.length).toBeGreaterThan(10);
  expect(searchClicks).toBeGreaterThan(1);
  expect(sessionListRequests.length).toBeLessThanOrEqual(searchClicks * 10);
  await openConversation.click();
  await expect(panel).toContainText(`${marker} saved conversation 0`);
  expect(sessionListRequests.length).toBeGreaterThan(1);
});
