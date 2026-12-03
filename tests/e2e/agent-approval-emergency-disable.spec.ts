import { expect, test } from "@playwright/test";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { buildNewSearchPlan } from "../../src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { persistReasoningProposal } from "../../src/lib/rextora/agent/v2/orchestration/reasoningTaskBridge";
import { resolveOwnedAgentSessionId } from "../../src/lib/rextora/agent/v2/session/sessionPersistence";
import type { ReasoningArtifact } from "../../src/lib/rextora/agent/v2/reasoning/reasoningTypes";
import type { ProposedAction } from "../../src/lib/rextora/agent/proposedAction";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("emergency-disabled AI Desk cannot submit a pending V2 tool-plan approval", async ({ page }) => {
  test.setTimeout(90_000);
  test.skip(
    !/^(1|true|yes)$/i.test(process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE ?? ""),
    "requires a dedicated server started with AGENT_V2_REASONING_EMERGENCY_DISABLE=1",
  );
  expect(process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE).toMatch(/^(1|true|yes)$/i);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const objective = "[격리 안전성 E2E] BTCUSDT 단일 탐색 계획을 승인 대기 상태로 둡니다.";
  const { draft, steps, planId } = buildNewSearchPlan({
    symbol: "BTCUSDT",
    timeframe: "15m",
    researchObjectiveKo: objective,
  });
  const clientSessionId = `agent_${Math.random().toString(36).slice(2, 14)}`;
  const reasoningArtifact = {
    goal: objective,
    decision: "안전성 검증을 위해 Search 계획을 승인 대기 상태로 둡니다.",
    conclusionKo: "안전성 검증을 위해 Search 계획을 승인 대기 상태로 둡니다.",
    requestHash: null,
    requiresApproval: true,
    toolPlan: steps,
  } as unknown as ReasoningArtifact;
  const scopedSessionId = resolveOwnedAgentSessionId(clientSessionId, ownerUserId!);
  persistReasoningProposal(scopedSessionId, reasoningArtifact);
  const pendingAction: ProposedAction = {
    ...draft.proposedAction,
    actionId: reasoningArtifact.approvalId!,
    parameters: {
      ...draft.proposedAction.parameters,
      planId: reasoningArtifact.planId ?? planId,
      requestHash: reasoningArtifact.requestHash,
      toolPlan: steps,
    },
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
  };
  const sessionPatch = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId: clientSessionId,
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
      entityMemory: {
        ...emptyEntityMemory(),
        pendingProposedAction: pendingAction,
        pinnedObjectiveKo: objective,
      },
      pendingApproval: pendingAction,
    },
  });
  expect(sessionPatch.ok(), await sessionPatch.text()).toBe(true);

  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
    key: "rextora.agent.v2.sessionId",
    value: clientSessionId,
  });
  let agentPostCount = 0;
  page.on("request", (request) => {
    if (
      request.url().endsWith("/api/rextora/agent") &&
      request.method() === "POST"
    ) {
      agentPostCount += 1;
    }
  });

  await page.goto("/dashboard");
  await page.getByTestId("global-agent-fab").click();
  const approval = page
    .getByTestId("global-agent-drawer")
    .getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  await expect(approval.getByTestId("agent-approval-policy")).toContainText(
    "AI 실행 기능이 꺼져 있어 지금은 실행할 수 없습니다",
  );
  const approveButton = approval.getByTestId("agent-approval-approve");
  await expect(approveButton).toBeDisabled();
  await approveButton.evaluate((element) => (element as HTMLButtonElement).click());

  expect(agentPostCount).toBe(0);
});
