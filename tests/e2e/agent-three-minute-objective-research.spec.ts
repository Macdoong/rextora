import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { getJobExecutionProfile } from "../../src/lib/rextora/strategySearch/jobExecutionProfile";
import { getSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk runs an explicitly approved, one-trial BTCUSDT 3m objective with real candle evidence", async ({ page }) => {
  test.setTimeout(150_000);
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
  const initialJobs = await initialJobsResponse.json() as { data?: Array<{ id: string }> };
  const initialJobIds = (initialJobs.data ?? []).map((job) => job.id).sort();

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const input = workspace.getByTestId("agent-input-textarea");
  const sessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
  expect(sessionId).toBeTruthy();
  const objective = "BTCUSDT 3분봉에서 최대 낙폭 18% 이하인 후보를 한 개만 탐색하고 최대 1회 실험, 실행시간 60초로 제한해 주세요. 수수료율 0.04%, 슬리피지율 0.02%를 적용하고 실행 전 승인을 기다리세요.";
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
    plan?: { validationOk?: boolean; proposedAction?: { actionType?: string; symbol?: string; timeframe?: string } | null } | null;
    executionResult?: unknown;
  };
  expect(objectiveResult.plan?.validationOk, JSON.stringify(objectiveResult)).toBe(true);
  expect(objectiveResult.plan?.proposedAction).toMatchObject({
    actionType: "prepare_search_plan",
    symbol: "BTCUSDT",
    timeframe: "3m",
  });
  expect(objectiveResult.executionResult).toBeUndefined();
  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();

  const beforeApprovalResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(beforeApprovalResponse.ok(), await beforeApprovalResponse.text()).toBe(true);
  const beforeApproval = await beforeApprovalResponse.json() as { data?: Array<{ id: string }> };
  expect((beforeApproval.data ?? []).map((job) => job.id).sort()).toEqual(initialJobIds);

  const approvalResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const approvalResponse = await approvalResponsePromise;
  expect(approvalResponse.ok(), await approvalResponse.text()).toBe(true);
  const approvalResult = await approvalResponse.json() as { executionResult?: { jobId?: string | null } };
  const jobId = approvalResult.executionResult?.jobId;
  expect(jobId).toBeTruthy();

  const searchRoot = path.join(dataRoot, "strategy-search");
  const plan = getSearchPlan(jobId!, { rootDir: searchRoot });
  const profile = getJobExecutionProfile(jobId!, { rootDir: searchRoot });
  expect(plan).toMatchObject({ researchObjectiveKo: objective, maxExperiments: 1, maxRuntimeMs: 60_000, candidateBudget: 1 });
  expect(profile?.passPolicy.thresholds.maxMdd).toBe(-0.18);
  expect(profile?.baseCostConfig).toMatchObject({ feeRate: 0.0004, slippageRate: 0.0002 });

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    return ((await response.json()).data as { status?: string }).status ?? "missing";
  }, { timeout: 120_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const jobResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
  expect(jobResponse.ok(), await jobResponse.text()).toBe(true);
  expect((await jobResponse.json()).data).toMatchObject({ ownerUserId, symbols: ["BTCUSDT"], timeframe: "3m" });
  const trialsResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`);
  expect(trialsResponse.ok(), await trialsResponse.text()).toBe(true);
  const trials = await trialsResponse.json() as { data?: { total?: number; trials?: Array<{ iteration?: number; paramsHash?: string }> } };
  expect(trials.data?.total).toBe(1);
  expect(trials.data?.trials).toHaveLength(1);
  expect(trials.data?.trials?.[0]?.paramsHash).toMatch(/^[a-f0-9]{12,64}$/i);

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
      symbol: "BTCUSDT",
      timeframe: "3m",
      candleCount: expect.any(Number),
      candleSha256: expect.stringMatching(/^[a-f0-9]{64}$/i),
    }),
  ]));
  expect(evidence?.windows?.[0]?.candleCount).toBeGreaterThan(0);

  const reportQuery = "방금 완료한 BTCUSDT 3분봉 탐색 결과를 저장된 증거만으로 요약하고 추천 가능 여부를 설명해 주세요.";
  await input.fill(reportQuery);
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuery,
  );
  await workspace.getByTestId("agent-input-send").click();
  const reportResponse = await reportResponsePromise;
  const reportText = await reportResponse.text();
  expect(reportResponse.ok(), reportText).toBe(true);
  const report = JSON.parse(reportText) as {
    scope?: { jobId?: string | null };
    conversationRoute?: { requestedWriteTools?: string[] };
    researchReport?: { recommendationDecision?: { kind?: string }; candidates?: unknown[] } | null;
    proposedAction?: unknown;
    executionResult?: unknown;
  };
  expect(report.scope?.jobId).toBe(jobId);
  expect(report.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
  expect(report.researchReport).toBeTruthy();
  expect(report.proposedAction ?? null).toBeNull();
  expect(report.executionResult).toBeUndefined();

  const persistResponse = await page.request.post(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/research-report`,
    { data: { sessionId }, headers: { Origin: origin } },
  );
  expect(persistResponse.ok(), await persistResponse.text()).toBe(true);
  expect((await persistResponse.json()).data).toMatchObject({ jobId, persisted: true, appended: true });
  await page.reload();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  await expect(workspace.getByTestId("agent-research-report-summary").last()).toBeVisible();
});
