import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { getJobExecutionProfile } from "../../src/lib/rextora/strategySearch/jobExecutionProfile";
import { getSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk approval preserves an ETHUSDT hourly objective through real bounded Search and report", async ({ page }) => {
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
  const objective = "ETHUSDT 1시간봉 변동성 돌파 전략 중 최대 낙폭 40% 이하인 후보를 한 개만 탐색하고 최대 1회 실험, 실행시간 60초로 제한해 주세요. 수수료율 0.04%, 슬리피지율 0.02%를 적용하고 실행 전 승인을 기다리세요.";
  await input.fill(objective);
  await workspace.getByTestId("agent-input-send").click();

  const objectiveTurn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(objectiveTurn.getByTestId("agent-provider-fallback-notice"))
    .toContainText("외부 모델이 작성한 응답이 아닌 로컬 처리 결과");
  await expect(objectiveTurn.getByTestId("agent-approval-requirement")).toBeVisible();
  await expect(objectiveTurn).toContainText("이더리움 1시간봉");
  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  await expect(objectiveTurn.getByTestId("agent-execution-result")).toHaveCount(0);

  const sessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
  expect(sessionId).toBeTruthy();
  const sessionResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`,
  );
  expect(sessionResponse.ok(), await sessionResponse.text()).toBe(true);
  const sessionBody = await sessionResponse.json() as {
    session?: { pendingApproval?: { actionId?: string } | null };
  };
  const approvalId = sessionBody.session?.pendingApproval?.actionId;
  expect(approvalId).toBeTruthy();

  const approvalResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST",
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
  expect(profile?.passPolicy.thresholds.maxMdd).toBe(-0.4);
  expect(profile?.baseCostConfig).toMatchObject({ feeRate: 0.0004, slippageRate: 0.0002 });
  expect(plan?.settingSourceSnapshot).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: "symbol", value: "ETHUSDT", source: "evidence" }),
    expect.objectContaining({ key: "timeframe", value: "1h", source: "evidence" }),
  ]));
  expect(plan?.spaces.map((space) => space.id)).toEqual(["breakout"]);

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { status?: string; ownerUserId?: string } };
    expect(body.data?.ownerUserId).toBe(ownerUserId);
    return body.data?.status ?? "missing";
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
  expect(trialsBody.data?.trials?.[0]).toMatchObject({ iteration: 0 });
  expect(trialsBody.data?.trials?.[0]?.paramsHash).toMatch(/^[a-f0-9]{12,64}$/i);

  const trialDir = path.join(searchRoot, "trials", jobId!);
  const trialFiles = fs.readdirSync(trialDir).filter((name) => /^\d{8}\.json$/.test(name));
  expect(trialFiles).toHaveLength(1);
  const trial = JSON.parse(fs.readFileSync(path.join(trialDir, trialFiles[0]!), "utf8")) as {
    jobId?: string;
    iteration?: number;
    paramsHash?: string;
    searchSpaceId?: string;
  };
  expect(trial).toMatchObject({
    jobId,
    iteration: 0,
    searchSpaceId: "breakout",
    paramsHash: trialsBody.data?.trials?.[0]?.paramsHash,
  });

  const evidenceDir = path.join(searchRoot, "jobs", `${jobId}.data-evidence`);
  const evidenceFiles = fs.readdirSync(evidenceDir).filter((name) => name.endsWith(".json"));
  expect(evidenceFiles.length).toBeGreaterThan(0);
  const evidence = evidenceFiles.map((name) =>
    JSON.parse(fs.readFileSync(path.join(evidenceDir, name), "utf8")) as {
      status?: string;
      source?: string;
      jobId?: string;
      windows?: Array<{ symbol?: string; timeframe?: string; candleCount?: number; candleSha256?: string }>;
    },
  ).find((record) => record.status === "captured" && record.jobId === jobId);
  expect(evidence?.source).toBe("binance_historical");
  expect(evidence?.windows).toEqual(expect.arrayContaining([
    expect.objectContaining({
      symbol: "ETHUSDT",
      timeframe: "1h",
      candleCount: expect.any(Number),
      candleSha256: expect.stringMatching(/^[a-f0-9]{64}$/i),
    }),
  ]));
  expect(evidence?.windows?.[0]?.candleCount).toBeGreaterThan(0);

  const reportQuestion = "방금 완료된 ETHUSDT 1시간봉 탐색 결과와 검증 상태 및 추천 여부를 알려줘.";
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuestion,
  );
  await input.fill(reportQuestion);
  await workspace.getByTestId("agent-input-send").click();
  const reportResponse = await reportResponsePromise;
  expect(reportResponse.ok(), await reportResponse.text()).toBe(true);
  const report = await reportResponse.json() as {
    scope?: { jobId?: string | null };
    conversationRoute?: { requestedWriteTools?: string[] };
    researchReport?: {
      experiments?: { persistedTrialCount?: number; evaluatedCount?: number };
      dataEvidence?: { status?: string; windows?: Array<{ symbol?: string; timeframe?: string }> };
      recommendationDecision?: { kind?: string };
    } | null;
  };
  expect(report.scope?.jobId).toBe(jobId);
  expect(report.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
  expect(report.researchReport?.experiments).toMatchObject({ persistedTrialCount: 1, evaluatedCount: 1 });
  expect(["NO_RECOMMENDATION", "INSUFFICIENT_EVIDENCE", "RECOMMEND"])
    .toContain(report.researchReport?.recommendationDecision?.kind);
  expect(report.researchReport?.dataEvidence?.windows).toEqual(expect.arrayContaining([
    expect.objectContaining({ symbol: "ETHUSDT", timeframe: "1h" }),
  ]));
  const reportTurn = workspace.locator('[data-testid="agent-message-turn"]')
    .filter({ hasText: reportQuestion }).last();
  await expect(reportTurn.getByTestId("agent-research-report-summary")).toBeVisible();
  await expect(reportTurn.getByTestId("agent-research-report-summary")).toContainText("저장된 탐색 보고서");

  await page.reload();
  const reloadedWorkspace = page.getByTestId("dashboard-agent-workspace");
  await expect(reloadedWorkspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const persistedReportTurn = reloadedWorkspace.locator('[data-testid="agent-message-turn"]')
    .filter({ hasText: reportQuestion }).last();
  await expect(persistedReportTurn.getByTestId("agent-research-report-summary")).toBeVisible();
  await expect(persistedReportTurn.getByTestId("agent-research-report-summary"))
    .toContainText("저장된 탐색 보고서");
});
