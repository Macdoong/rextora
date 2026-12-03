import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { buildNewSearchPlan } from "../../src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk cannot bind a foreign owner's Research report or Backtest to a Paper plan", async ({ page, browser }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const password = `e2e-candidate-owner-${suffix}`;
  const ownerUsername = `e2e_candidate_owner_${suffix}`;
  const otherUsername = `e2e_candidate_other_${suffix}`;
  const privateMarker = `private-candidate-research-${suffix}`;
  const adminLogin = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(adminLogin.ok(), await adminLogin.text()).toBe(true);
  for (const username of [ownerUsername, otherUsername]) {
    const created = await page.request.post(`${origin}/api/rextora/admin/users`, {
      data: { username, displayName: "격리 테스트 사용자", role: "operator", password },
      headers: { Origin: origin },
    });
    expect(created.ok(), await created.text()).toBe(true);
  }

  const owner = await browser.newContext();
  const other = await browser.newContext();
  try {
    const ownerLogin = await owner.request.post(`${origin}/api/rextora/auth/login`, {
      data: { username: ownerUsername, password },
      headers: { Origin: origin },
    });
    const otherLogin = await other.request.post(`${origin}/api/rextora/auth/login`, {
      data: { username: otherUsername, password },
      headers: { Origin: origin },
    });
    expect(ownerLogin.ok(), await ownerLogin.text()).toBe(true);
    expect(otherLogin.ok(), await otherLogin.text()).toBe(true);

    const { draft } = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: privateMarker,
    });
    const createBody = draft.createBody as {
      maxIterations: number;
      operatorPlan: {
        candidateBudget: number;
        maxExperiments: number;
        stageBatchSize: number;
        maxRuntimeMs: number;
      };
    };
    createBody.maxIterations = 1;
    createBody.operatorPlan.candidateBudget = 1;
    createBody.operatorPlan.maxExperiments = 1;
    createBody.operatorPlan.stageBatchSize = 1;
    createBody.operatorPlan.maxRuntimeMs = 60_000;
    const createJob = await owner.request.post(`${origin}/api/rextora/strategy-search`, {
      data: createBody,
      headers: {
        Origin: origin,
        "Idempotency-Key": `e2e-candidate-owner-isolation-${randomUUID()}`,
      },
    });
    expect(createJob.status(), await createJob.text()).toBe(201);
    const createBodyJson = await createJob.json() as { data?: { id?: string; ownerUserId?: string } };
    const jobId = createBodyJson.data?.id;
    expect(jobId).toBeTruthy();
    expect(createBodyJson.data?.ownerUserId).toBeTruthy();
    const ownerCanRead = await owner.request.get(`${origin}/api/rextora/strategy-search/${jobId}`);
    expect(ownerCanRead.ok()).toBe(true);

    const foreignAgentResponse = await other.request.post(`${origin}/api/rextora/agent`, {
      data: {
        query: "후보 2 모의매매 계획 준비해줘",
        selectedBacktestRunId: "bt_foreign_owner_run",
        sessionId: `agent_foreigncandidate_${suffix}`,
        turnId: `foreign_candidate_paper_${suffix}`,
        history: [],
        entityMemory: { ...emptyEntityMemory(), jobId },
      },
      headers: { Origin: origin },
    });
    expect(foreignAgentResponse.ok(), await foreignAgentResponse.text()).toBe(true);
    const foreignAgentBody = await foreignAgentResponse.json() as {
      safetyBlocked?: boolean;
      plan?: { typedCommand?: unknown } | null;
      proposedAction?: unknown;
      executionResult?: unknown;
      researchReport?: unknown;
      facts?: Array<{ value?: string }>;
    };
    expect(foreignAgentBody.safetyBlocked).toBe(true);
    expect(foreignAgentBody.plan?.typedCommand ?? null).toBeNull();
    expect(foreignAgentBody.proposedAction ?? null).toBeNull();
    expect(foreignAgentBody.executionResult).toBeUndefined();
    expect(foreignAgentBody.researchReport).toBeFalsy();
    expect(JSON.stringify(foreignAgentBody)).not.toContain(privateMarker);
    expect(JSON.stringify(foreignAgentBody.facts ?? [])).not.toContain(jobId!);

    const paperSessions = await other.request.get(`${origin}/api/rextora/paper/session`);
    expect(paperSessions.ok(), await paperSessions.text()).toBe(true);
    const paperBody = await paperSessions.json() as { data?: { sessions?: unknown[] } };
    expect(paperBody.data?.sessions ?? []).toHaveLength(0);
  } finally {
    await owner.close();
    await other.close();
  }
});
