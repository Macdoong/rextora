import path from "node:path";
import { expect, test } from "@playwright/test";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { ensureNaturalSearchCandidate } from "./naturalSearchCandidateFixture";

test("AI Desk approval-gates Backtest from a persisted Search-gate-passed candidate", async ({ page }) => {
  test.setTimeout(360_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const { jobId, candidate: verifiedCandidate } = await ensureNaturalSearchCandidate({
    page,
    origin,
    dataRoot,
    ownerUserId: ownerUserId!,
    // Search-gate-passed candidates are eligible for a canonical simulation
    // Backtest before the separate final-recommendation checks are complete.
    requireFinalRecommendable: false,
  });
  const query = "후보 1 백테스트 계획 준비해줘";
  const response = await page.request.post(`${origin}/api/rextora/agent`, {
    data: {
      query,
      history: [],
      entityMemory: { ...emptyEntityMemory(), jobId },
      pendingApprovals: [],
    },
    headers: { Origin: origin },
  });
  const responseText = await response.text();
  expect(response.ok(), responseText).toBe(true);
  const body = JSON.parse(responseText) as {
    conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
    proposedAction?: { requiresApproval?: boolean; parameters?: { toolPlan?: Array<{ toolId?: string; arguments?: Record<string, unknown>; requiresApproval?: boolean }> } } | null;
    conclusionKo?: string;
    executionResult?: unknown;
  };
  if (!verifiedCandidate) {
    expect(body.proposedAction?.requiresApproval).not.toBe(true);
    expect(body.proposedAction?.parameters?.toolPlan ?? []).toEqual([]);
    expect(body.executionResult).toBeUndefined();
    return;
  }
  expect(body.conversationRoute).toMatchObject({
    requestedReadTools: ["research.summary"],
    requestedWriteTools: ["results.promote", "backtest.run"],
  });
  const plan = body.proposedAction?.parameters?.toolPlan ?? [];
  expect(plan, `${body.conclusionKo ?? ""}\n${responseText}`).toHaveLength(2);
  expect(plan.map((step) => step.toolId)).toEqual(["results.promote", "backtest.run"]);
  expect(plan.every((step) => step.requiresApproval === true)).toBe(true);
  expect(body.executionResult).toBeUndefined();
});
