import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk cancels only the selected active Search after approval and restores terminal evidence", async ({ page }) => {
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
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  expect(loginBody.data?.user?.userId).toBeTruthy();

  const form = createDefaultOperatorFormState();
  const end = new Date();
  end.setUTCDate(end.getUTCDate() - 14);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 60);
  form.periodPreset = "custom";
  form.availableFromDate = start.toISOString().slice(0, 10);
  form.availableToDate = end.toISOString().slice(0, 10);
  form.depthProfile = "fast";
  form.qualificationProfile = "balanced";
  form.searchName = "[격리 AI 취소] active bounded Search";
  form.candidateBudgetOverride = "100";
  form.maxExperimentsOverride = "100";
  form.maxRuntimeMinutesOverride = "5";
  form.stressEnabled = false;
  form.jitterEnabled = false;

  const beforeJobsResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(beforeJobsResponse.ok()).toBe(true);
  const beforeJobs = await beforeJobsResponse.json() as { data?: Array<{ id?: string }> };
  const beforeIds = (beforeJobs.data ?? []).map((job) => job.id).filter(Boolean).sort();
  const createResponse = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: operatorFormToCreateBody(form),
    headers: { "Idempotency-Key": `e2e-active-search-cancel-${randomUUID()}` },
  });
  expect(createResponse.status(), await createResponse.text()).toBe(201);
  const created = await createResponse.json() as { data?: { id?: string; status?: string } };
  const jobId = created.data?.id;
  expect(jobId).toBeTruthy();
  expect(created.data?.status).toBe("queued");
  const startResponse = await page.request.post(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/start`,
  );
  expect(startResponse.ok(), await startResponse.text()).toBe(true);
  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { status?: string } };
    return body.data?.status ?? "missing";
  }, { timeout: 10_000, intervals: [100, 250, 500] }).toBe("running");

  const clientSessionId = `agent_${Math.random().toString(36).slice(2, 14)}`;
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
    key: "rextora.agent.v2.sessionId",
    value: clientSessionId,
  });
  const sessionPatch = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId: clientSessionId,
      updatedAt: new Date(Date.now() + 500).toISOString(),
      entityMemory: {
        ...emptyEntityMemory(),
        jobId,
        symbol: "BTCUSDT",
        timeframe: "15m",
      },
      workspace: { currentSearchJobId: jobId },
    },
  });
  expect(sessionPatch.ok(), await sessionPatch.text()).toBe(true);

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const query = "현재 탐색 작업을 취소해 주세요";
  await workspace.getByTestId("agent-input-textarea").fill(query);
  const planResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === query,
  );
  await workspace.getByTestId("agent-input-send").click();
  const planResponse = await planResponsePromise;
  const planText = await planResponse.text();
  expect(planResponse.ok(), planText).toBe(true);
  const plan = JSON.parse(planText) as {
    conversationRoute?: { mode?: string; requestedWriteTools?: string[]; requiresApproval?: boolean };
    executionResult?: unknown;
    proposedAction?: { requiresApproval?: boolean } | null;
    plan?: { typedCommand?: unknown } | null;
  };
  expect(plan.conversationRoute).toMatchObject({
    mode: "PLAN_AND_APPROVE",
    requestedWriteTools: ["search.cancel"],
    requiresApproval: true,
  });
  expect(plan.executionResult).toBeUndefined();
  expect(plan.proposedAction?.requiresApproval, planText).toBe(true);
  expect(plan.plan?.typedCommand ?? null).toBeNull();
  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  await expect(approval.getByTestId("agent-approval-approve")).toContainText("승인하고 실행");

  const beforeApprovalJobResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
  );
  expect(beforeApprovalJobResponse.ok()).toBe(true);
  const beforeApprovalJob = await beforeApprovalJobResponse.json() as { data?: { status?: string } };
  expect(beforeApprovalJob.data?.status).toBe("running");
  const beforeApprovalJobsResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(beforeApprovalJobsResponse.ok()).toBe(true);
  const beforeApprovalJobs = await beforeApprovalJobsResponse.json() as { data?: Array<{ id?: string }> };
  expect((beforeApprovalJobs.data ?? []).map((job) => job.id).filter(Boolean).sort())
    .toEqual([...beforeIds, jobId].sort());

  const approvalResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const approvalResponse = await approvalResponsePromise;
  const approvalText = await approvalResponse.text();
  expect(approvalResponse.ok(), approvalText).toBe(true);
  const approved = JSON.parse(approvalText) as {
    executionResult?: { executionStatus?: string; jobId?: string | null };
  };
  expect(approved.executionResult, JSON.stringify(approved)).toMatchObject({ executionStatus: "succeeded", jobId });

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { status?: string; executionActive?: boolean } };
    return body.data?.status === "cancelled" && body.data.executionActive === false
      ? "cancelled"
      : body.data?.status ?? "missing";
  }, { timeout: 30_000, intervals: [200, 500, 1000] }).toBe("cancelled");

  await expect.poll(async () => {
    const response = await page.request.get(
      `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`,
    );
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as {
      session?: { taskQueueSummary?: { engineStatuses?: { search?: { id?: string; status?: string } } } };
    };
    const search = body.session?.taskQueueSummary?.engineStatuses?.search;
    return search?.id === jobId ? search.status : "search-not-linked-in-task-status";
  }, { timeout: 15_000, intervals: [250, 500, 1000] }).toBe("cancelled");

  const trialsUrl = `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`;
  const firstTrialsResponse = await page.request.get(trialsUrl);
  expect(firstTrialsResponse.ok()).toBe(true);
  const firstTrials = await firstTrialsResponse.json() as { data?: { total?: number; trials?: Array<{ iteration?: number; paramsHash?: string }> } };
  const firstSnapshot = (firstTrials.data?.trials ?? []).map((trial) => [trial.iteration, trial.paramsHash]);
  await page.waitForTimeout(1_000);
  const finalTrialsResponse = await page.request.get(trialsUrl);
  expect(finalTrialsResponse.ok()).toBe(true);
  const finalTrials = await finalTrialsResponse.json() as { data?: { total?: number; trials?: Array<{ iteration?: number; paramsHash?: string }> } };
  expect(finalTrials.data?.total).toBe(firstTrials.data?.total);
  expect((finalTrials.data?.trials ?? []).map((trial) => [trial.iteration, trial.paramsHash])).toEqual(firstSnapshot);

  const persistedJobsResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(persistedJobsResponse.ok()).toBe(true);
  const persistedJobs = await persistedJobsResponse.json() as { data?: Array<{ id?: string }> };
  expect((persistedJobs.data ?? []).map((job) => job.id).filter(Boolean).sort())
    .toEqual([...beforeIds, jobId].sort());

  await page.reload();
  const reloadedReportSummary = page.getByTestId("dashboard-agent-workspace")
    .getByTestId("agent-research-report-summary").last();
  await expect(reloadedReportSummary).toBeVisible();
  await expect(reloadedReportSummary).toContainText("사용자 검토 후보 0개");
  await page.getByTestId("global-agent-fab").click();
  const restoredWorkspace = page.getByTestId("global-agent-drawer");
  await expect(restoredWorkspace.getByTestId("agent-execution-result").last()).toContainText("취소");
  const sessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
  expect(sessionId).toBeTruthy();
  const sessionResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`,
  );
  expect(sessionResponse.ok()).toBe(true);
  const sessionBody = await sessionResponse.json() as {
    session?: {
      taskQueueSummary?: { summaryKo?: string };
      entityMemory?: { jobId?: string | null };
      conversationTurns?: Array<{
        response?: {
          scope?: { jobId?: string | null };
          researchReport?: { recommendationDecision?: { kind?: string } } | null;
        } | null;
      }>;
    };
  };
  expect(sessionBody.session?.entityMemory?.jobId).toBe(jobId);
  expect(sessionBody.session?.conversationTurns?.some((turn) =>
    turn.response?.scope?.jobId === jobId &&
    turn.response.researchReport?.recommendationDecision?.kind === "NO_RECOMMENDATION",
  )).toBe(true);
  const persistedSession = sessionBody.session?.sessionId;
  expect(persistedSession).toBeTruthy();
  const taskPath = path.join(dataRoot, "agent-tasks", `${persistedSession}.json`);
  const taskLedger = JSON.parse(fs.readFileSync(taskPath, "utf8")) as {
    tasks?: Array<{ state?: string; engineRefs?: { searchJobId?: string | null }; steps?: Array<{ toolId?: string; status?: string }> }>;
  };
  const cancellationTask = taskLedger.tasks?.find((task) => task.steps?.some((step) => step.toolId === "search.cancel"));
  expect(cancellationTask?.state).toBe("cancelled");
  expect(cancellationTask?.engineRefs?.searchJobId).toBe(jobId);

  const statusQuery = "현재 탐색 상태 알려줘";
  await restoredWorkspace.getByTestId("agent-input-textarea").fill(statusQuery);
  const statusResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === statusQuery,
  );
  await restoredWorkspace.getByTestId("agent-input-send").click();
  const statusResponse = await statusResponsePromise;
  const statusText = await statusResponse.text();
  expect(statusResponse.ok(), statusText).toBe(true);
  const statusBody = JSON.parse(statusText) as { facts?: Array<{ labelKo?: string; value?: string }> };
  expect(statusBody.facts).toContainEqual(expect.objectContaining({ labelKo: "선택 탐색 실행 상태", value: "취소됨" }));
});
