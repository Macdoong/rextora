import { expect, test } from "@playwright/test";
import { resolveOwnedAgentSessionId } from "../../src/lib/rextora/agent/v2/session/sessionPersistence";
import { ensureAgentSession } from "../../src/lib/rextora/agent/v2/session/sessionStore";
import { saveSessionRecord } from "../../src/lib/rextora/agent/v2/session/sessionPersistence";
import { buildMissionTimeline } from "../../src/lib/rextora/agent/missionTimeline";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk history switching replaces a legacy stale timeline with fresh owner evidence", async ({ page }) => {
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
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const suffix = Math.random().toString(36).slice(2, 10);
  const activeClientId = `agent_timeline_active_${suffix}`;
  const targetClientId = `agent_timeline_target_${suffix}`;
  const activeQuery = "현재 세션 타임라인 전환 확인";
  const targetQuery = "이전 세션 타임라인 전환 확인";
  const createdAt = new Date().toISOString();

  const seedSession = (clientId: string, query: string, updatedAt: string, stale: boolean) => {
    const sessionId = resolveOwnedAgentSessionId(clientId, ownerUserId!);
    const record = ensureAgentSession(sessionId);
    const staleJobId = `missing_search_${suffix}`;
    const staleRunId = `missing_backtest_${suffix}`;
    const timeline = buildMissionTimeline({});
    saveSessionRecord({
      ...record,
      createdAt,
      updatedAt,
      conversationTurns: [{
        id: `turn_${suffix}_${stale ? "target" : "active"}`,
        query,
        response: null,
        error: null,
        timestamp: updatedAt,
      }],
      workspace: stale ? {
        ...record.workspace,
        currentPage: "/backtest",
        currentSearchJobId: staleJobId,
        currentBacktestRunId: staleRunId,
        researchWorkspace: {
          ...record.workspace.researchWorkspace,
          stage: "backtest_review",
          completedSearchJobId: staleJobId,
          completedBacktestRunId: staleRunId,
        },
      } : record.workspace,
      missionTimeline: stale ? {
        ...timeline,
        completed: [
          { id: "legacy-stale-search", labelKo: "오래된 가짜 탐색 완료", status: "completed" },
          { id: "legacy-stale-backtest", labelKo: "오래된 가짜 백테스트 완료", status: "completed" },
        ],
        lifecycleStage: "backtest_review",
        lifecycleLabelKo: "오래된 저장 단계",
      } : timeline,
    });
  };

  seedSession(activeClientId, activeQuery, new Date(Date.now() + 60_000).toISOString(), false);
  seedSession(targetClientId, targetQuery, createdAt, true);
  await page.addInitScript((id) => {
    localStorage.setItem("rextora.agent.v2.sessionId", id);
  }, activeClientId);

  await page.goto("/ai-desk");
  await page.getByTestId("global-agent-fab").click();
  const panel = page.getByTestId("global-agent-drawer").getByTestId("dashboard-agent-workspace");
  await expect(panel).toHaveAttribute("data-agent-session-hydrated", "true");
  await expect(panel).toContainText(activeQuery);
  await panel.getByTestId("agent-conversation-history").click();
  const target = panel.getByRole("button", { name: new RegExp(targetQuery) });
  await expect(target).toBeVisible();
  await target.click();
  await expect(panel).toContainText(targetQuery);

  await panel.getByTestId("agent-details-toggle").click();
  const timeline = panel.getByTestId("agent-mission-timeline");
  await expect(timeline).toBeVisible();
  await expect(timeline).not.toContainText("오래된 가짜 탐색 완료");
  await expect(timeline).not.toContainText("오래된 가짜 백테스트 완료");

  const targetSessionId = resolveOwnedAgentSessionId(targetClientId, ownerUserId!);
  const response = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(targetSessionId)}`,
  );
  expect(response.ok()).toBe(true);
  const payload = await response.json() as {
    session?: {
      missionTimeline?: { completed?: Array<{ id: string; labelKo: string }> };
      workspace?: { researchWorkspace?: { completedSearchJobId?: string | null; completedBacktestRunId?: string | null } };
    };
  };
  const authoritativeTimeline = buildMissionTimeline({
    workspace: payload.session?.workspace?.researchWorkspace ?? null,
  });
  expect(payload.session?.missionTimeline?.completed).toEqual(authoritativeTimeline.completed);
  expect(JSON.stringify(payload.session?.missionTimeline?.completed ?? []))
    .not.toContain("legacy-stale");
});
