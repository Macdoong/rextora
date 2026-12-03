import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { getJobExecutionProfile } from "../../src/lib/rextora/strategySearch/jobExecutionProfile";
import { getSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk executes an approved SOLUSDT five-minute objective with persisted evidence", async ({ page }) => {
  test.setTimeout(120_000);
  expect(process.env.REXTORA_E2E_LOCAL_APPROVAL).toBe("1");
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const providerResponse = await page.request.get(`${origin}/api/rextora/settings/ai-providers`);
  expect(providerResponse.ok(), await providerResponse.text()).toBe(true);
  expect(await providerResponse.json()).toMatchObject({
    openai: { configured: false },
    gemini: { configured: false },
    runtime: { provider: "local" },
    toolPlanExecutionAvailable: true,
  });

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const input = workspace.getByTestId("agent-input-textarea");
  const objective = "SOLUSDT 5분봉에서 최대 낙폭 18% 이하인 후보를 한 개만 탐색하고 최대 1회 실험, 실행시간 60초로 제한해 주세요. 수수료율 0.04%, 슬리피지율 0.02%를 적용하고 실행 전 승인을 기다리세요.";
  await input.fill(objective);
  const objectiveResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === objective,
  );
  await workspace.getByTestId("agent-input-send").click();
  const objectiveResponse = await objectiveResponsePromise;
  expect(objectiveResponse.ok(), await objectiveResponse.text()).toBe(true);
  const objectiveResult = await objectiveResponse.json() as {
    plan?: { validationOk?: boolean } | null;
    executionResult?: unknown;
  };
  expect(objectiveResult.plan?.validationOk, JSON.stringify(objectiveResult)).toBe(true);
  expect(objectiveResult.executionResult).toBeUndefined();

  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  await expect(workspace.locator('[data-testid="agent-message-turn"]').last()).toContainText("SOLUSDT");
  const sessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
  expect(sessionId).toBeTruthy();
  const sessionResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`,
  );
  expect(sessionResponse.ok(), await sessionResponse.text()).toBe(true);
  const sessionBody = await sessionResponse.json() as {
    session?: { pendingApproval?: { actionId?: string } | null };
  };
  expect(sessionBody.session?.pendingApproval?.actionId).toBeTruthy();

  const approvalResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const approvalResponse = await approvalResponsePromise;
  expect(approvalResponse.ok(), await approvalResponse.text()).toBe(true);
  const approvalResult = await approvalResponse.json() as {
    executionResult?: { jobId?: string | null };
  };
  const jobId = approvalResult.executionResult?.jobId;
  expect(jobId).toBeTruthy();

  const searchRoot = path.join(dataRoot, "strategy-search");
  const plan = getSearchPlan(jobId!, { rootDir: searchRoot });
  const profile = getJobExecutionProfile(jobId!, { rootDir: searchRoot });
  expect(plan?.researchObjectiveKo).toBe(objective);
  expect(plan?.maxExperiments).toBe(1);
  expect(plan?.maxRuntimeMs).toBe(60_000);
  expect(plan?.candidateBudget).toBe(1);
  expect(profile?.passPolicy.thresholds.maxMdd).toBe(-0.18);
  expect(profile?.baseCostConfig).toMatchObject({ feeRate: 0.0004, slippageRate: 0.0002 });
  const job = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
  expect(job.ok(), await job.text()).toBe(true);
  expect((await job.json()).data).toMatchObject({
    ownerUserId,
    symbols: ["SOLUSDT"],
    timeframe: "5m",
  });

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    return ((await response.json()).data as { status?: string }).status ?? "missing";
  }, { timeout: 90_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const trialsResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`,
  );
  expect(trialsResponse.ok(), await trialsResponse.text()).toBe(true);
  const trialsBody = await trialsResponse.json() as {
    data?: { total?: number; trials?: Array<{ iteration?: number; paramsHash?: string }> };
  };
  expect(trialsBody.data?.total).toBe(1);
  expect(trialsBody.data?.trials).toHaveLength(1);

  const trialDir = path.join(searchRoot, "trials", jobId!);
  const trialFiles = fs.readdirSync(trialDir).filter((name) => /^\d{8}\.json$/.test(name));
  expect(trialFiles).toHaveLength(1);
  const evidenceDir = path.join(searchRoot, "jobs", `${jobId}.data-evidence`);
  const evidence = fs.readdirSync(evidenceDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(fs.readFileSync(path.join(evidenceDir, name), "utf8")) as {
      status?: string;
      source?: string;
      jobId?: string;
      windows?: Array<{ symbol?: string; timeframe?: string; candleCount?: number; candleSha256?: string }>;
    })
    .find((record) => record.status === "captured" && record.jobId === jobId);
  expect(evidence?.source).toBe("binance_historical");
  expect(evidence?.windows).toEqual(expect.arrayContaining([
    expect.objectContaining({
      symbol: "SOLUSDT",
      timeframe: "5m",
      candleCount: expect.any(Number),
      candleSha256: expect.stringMatching(/^[a-f0-9]{64}$/i),
    }),
  ]));
  expect(evidence?.windows?.[0]?.candleCount).toBeGreaterThan(0);
});

test("AI Desk executes an explicitly approved English XRP research objective with persisted evidence", async ({ page }) => {
  test.setTimeout(120_000);
  expect(process.env.REXTORA_E2E_LOCAL_APPROVAL).toBe("1");
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();
  const providerResponse = await page.request.get(`${origin}/api/rextora/settings/ai-providers`);
  expect(providerResponse.ok(), await providerResponse.text()).toBe(true);
  expect(await providerResponse.json()).toMatchObject({
    openai: { configured: false },
    gemini: { configured: false },
    runtime: { provider: "local" },
    toolPlanExecutionAvailable: true,
  });

  const initialJobsResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(initialJobsResponse.ok(), await initialJobsResponse.text()).toBe(true);
  const initialJobsBody = await initialJobsResponse.json() as { data?: Array<{ id: string }> };
  const initialJobIds = (initialJobsBody.data ?? []).map((job) => job.id).sort();

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const input = workspace.getByTestId("agent-input-textarea");
  const objective = "Please research a strategy for XRPUSDT on a 15m timeframe, limit it to one candidate, one experiment and 60 seconds, and wait for my approval before running.";
  await input.fill(objective);
  const objectiveResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === objective,
  );
  await workspace.getByTestId("agent-input-send").click();
  const objectiveResponse = await objectiveResponsePromise;
  expect(objectiveResponse.ok(), await objectiveResponse.text()).toBe(true);
  const result = await objectiveResponse.json() as {
    plan?: {
      validationOk?: boolean;
      proposedAction?: { actionType?: string; symbol?: string; timeframe?: string };
    } | null;
    executionResult?: unknown;
  };
  expect(result.plan?.validationOk, JSON.stringify(result)).toBe(true);
  expect(result.plan?.proposedAction).toMatchObject({
    actionType: "prepare_search_plan",
    symbol: "XRPUSDT",
    timeframe: "15m",
  });
  expect(result.executionResult).toBeUndefined();
  await expect(workspace.getByTestId("agent-approval-center")).toBeVisible();

  const updatedJobsResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(updatedJobsResponse.ok(), await updatedJobsResponse.text()).toBe(true);
  const updatedJobsBody = await updatedJobsResponse.json() as { data?: Array<{ id: string }> };
  expect((updatedJobsBody.data ?? []).map((job) => job.id).sort()).toEqual(initialJobIds);

  const approvalResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST",
  );
  await workspace.getByTestId("agent-approval-approve").click();
  const approvalResponse = await approvalResponsePromise;
  expect(approvalResponse.ok(), await approvalResponse.text()).toBe(true);
  const approvalResult = await approvalResponse.json() as {
    executionResult?: { jobId?: string | null };
  };
  const jobId = approvalResult.executionResult?.jobId;
  expect(jobId).toBeTruthy();

  const searchRoot = path.join(dataRoot, "strategy-search");
  const plan = getSearchPlan(jobId!, { rootDir: searchRoot });
  const profile = getJobExecutionProfile(jobId!, { rootDir: searchRoot });
  expect(plan?.researchObjectiveKo).toBe(objective);
  expect(plan?.maxExperiments).toBe(1);
  expect(plan?.maxRuntimeMs).toBe(60_000);
  expect(plan?.candidateBudget).toBe(1);
  expect(profile).toBeTruthy();

  const jobResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
  expect(jobResponse.ok(), await jobResponse.text()).toBe(true);
  expect((await jobResponse.json()).data).toMatchObject({
    ownerUserId,
    symbols: ["XRPUSDT"],
    timeframe: "15m",
  });

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    return ((await response.json()).data as { status?: string }).status ?? "missing";
  }, { timeout: 90_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const trialsResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`,
  );
  expect(trialsResponse.ok(), await trialsResponse.text()).toBe(true);
  const trialsBody = await trialsResponse.json() as { data?: { total?: number; trials?: unknown[] } };
  expect(trialsBody.data?.total).toBe(1);
  expect(trialsBody.data?.trials).toHaveLength(1);

  const trialDir = path.join(searchRoot, "trials", jobId!);
  expect(fs.readdirSync(trialDir).filter((name) => /^\d{8}\.json$/.test(name))).toHaveLength(1);
  const evidenceDir = path.join(searchRoot, "jobs", `${jobId}.data-evidence`);
  const evidence = fs.readdirSync(evidenceDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(fs.readFileSync(path.join(evidenceDir, name), "utf8")) as {
      status?: string;
      source?: string;
      jobId?: string;
      windows?: Array<{ symbol?: string; timeframe?: string; candleCount?: number; candleSha256?: string }>;
    })
    .find((record) => record.status === "captured" && record.jobId === jobId);
  expect(evidence?.source).toBe("binance_historical");
  expect(evidence?.windows).toEqual(expect.arrayContaining([
    expect.objectContaining({
      symbol: "XRPUSDT",
      timeframe: "15m",
      candleCount: expect.any(Number),
      candleSha256: expect.stringMatching(/^[a-f0-9]{64}$/i),
    }),
  ]));
  expect(evidence?.windows?.[0]?.candleCount).toBeGreaterThan(0);

  const sessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
  expect(sessionId).toBeTruthy();
  const reportQuestion = "방금 완료된 XRPUSDT 탐색의 실제 평가 결과와 추천 여부를 근거와 함께 요약해 주세요.";
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuestion,
  );
  await input.fill(reportQuestion);
  await workspace.getByTestId("agent-input-send").click();
  const reportResponse = await reportResponsePromise;
  expect(reportResponse.ok(), await reportResponse.text()).toBe(true);
  const reportBody = await reportResponse.json() as {
    conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
    scope?: { jobId?: string | null };
    researchReport?: {
      objectiveKo?: string | null;
      experiments?: { persistedTrialCount?: number; evaluatedCount?: number | null };
      recommendationDecision?: { kind?: string };
    } | null;
  };
  expect(reportBody.scope?.jobId).toBe(jobId);
  expect(reportBody.conversationRoute?.requestedReadTools).toContain("research.summary");
  expect(reportBody.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
  expect(reportBody.researchReport?.objectiveKo).toBe(objective);
  expect(reportBody.researchReport?.experiments).toMatchObject({ persistedTrialCount: 1, evaluatedCount: 1 });
  expect(reportBody.researchReport?.recommendationDecision?.kind).toBe("NO_RECOMMENDATION");

  const sessionResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`,
  );
  expect(sessionResponse.ok(), await sessionResponse.text()).toBe(true);
  const persistedSession = await sessionResponse.json() as {
    session?: { conversationTurns?: Array<{ query?: string; response?: { scope?: { jobId?: string | null }; researchReport?: { objectiveKo?: string | null } | null } | null }> };
  };
  expect(persistedSession.session?.conversationTurns).toEqual(expect.arrayContaining([
    expect.objectContaining({
      query: reportQuestion,
      response: expect.objectContaining({
        scope: expect.objectContaining({ jobId }),
        researchReport: expect.objectContaining({ objectiveKo: objective }),
      }),
    }),
  ]));

  await page.reload();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const reportTurn = workspace.locator('[data-testid="agent-message-turn"]')
    .filter({ hasText: reportQuestion })
    .last();
  await expect(reportTurn.getByTestId("agent-research-report-summary")).toBeVisible();

  const followUpQuestion = "이 XRPUSDT 탐색에서 추천이 없는 이유와 다음에 필요한 검증을 설명해 주세요.";
  const followUpResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === followUpQuestion,
  );
  await workspace.getByTestId("agent-input-textarea").fill(followUpQuestion);
  await workspace.getByTestId("agent-input-send").click();
  const followUpResponse = await followUpResponsePromise;
  expect(followUpResponse.ok(), await followUpResponse.text()).toBe(true);
  const followUpBody = await followUpResponse.json() as {
    conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
    scope?: { jobId?: string | null };
    researchReport?: { objectiveKo?: string | null; experiments?: { persistedTrialCount?: number } } | null;
  };
  expect(followUpBody.scope?.jobId).toBe(jobId);
  expect(followUpBody.conversationRoute?.requestedReadTools).toContain("research.summary");
  expect(followUpBody.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
  expect(followUpBody.researchReport?.objectiveKo).toBe(objective);
  expect(followUpBody.researchReport?.experiments?.persistedTrialCount).toBe(1);
});
