import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { getSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";

test("AI Desk executes and reloads one bounded authenticated 3m historical Search", async ({ page }) => {
  test.setTimeout(180_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const identity = await page.request.get(`${origin}/api/rextora/auth/me`);
  expect(identity.ok(), await identity.text()).toBe(true);
  const identityBody = await identity.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = identityBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const settings = await page.request.get(`${origin}/api/rextora/settings/ai-providers`);
  expect(settings.ok(), await settings.text()).toBe(true);
  const settingsBody = await settings.json() as {
    openai?: { configured?: boolean };
    gemini?: { configured?: boolean };
    runtime?: { provider?: string };
  };
  expect(settingsBody).toMatchObject({
    openai: { configured: false },
    gemini: { configured: false },
    runtime: { provider: "local" },
  });

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const input = workspace.getByTestId("agent-input-textarea");
  const objective = "BTCUSDT 3분봉에서 후보 1개만 탐색하고 실험은 최대 1회, 실행 시간은 60초 이내로 제한해 주세요.";
  await input.fill(objective);
  await workspace.getByTestId("agent-input-send").click();

  const turn = workspace.locator('[data-testid="agent-message-turn"]').last();
  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible({ timeout: 30_000 });
  await expect(turn.getByTestId("agent-provider-fallback-notice")).toContainText("실제 연구 실행이나 검증된 성과를 뜻하지 않습니다");
  await expect(approval.getByTestId("agent-approval-plan-fields")).toContainText("3분봉");
  await expect(turn).toContainText("최대 1회 실험");
  await expect(turn).toContainText("최대 1분");

  const executionResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const executionResponse = await executionResponsePromise;
  expect(executionResponse.ok(), await executionResponse.text()).toBe(true);
  const execution = await executionResponse.json() as {
    executionResult?: { jobId?: string | null };
  };
  const jobId = execution.executionResult?.jobId;
  expect(jobId).toBeTruthy();

  const searchRoot = path.join(dataRoot, "strategy-search");
  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { status?: string } };
    return body.data?.status ?? "missing";
  }, { timeout: 120_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const persistedPlan = getSearchPlan(jobId!, { rootDir: searchRoot });
  expect(persistedPlan?.researchObjectiveKo).toBe(objective);
  expect(persistedPlan?.settingSourceSnapshot).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: "symbol", value: "BTCUSDT", source: "evidence" }),
    expect.objectContaining({ key: "timeframe", value: "3m", source: "evidence" }),
  ]));
  const evidenceDir = path.join(searchRoot, "jobs", `${jobId}.data-evidence`);
  const evidenceFiles = fs.readdirSync(evidenceDir).filter((name) => name.endsWith(".json"));
  expect(evidenceFiles).toHaveLength(1);
  const evidence = JSON.parse(fs.readFileSync(path.join(evidenceDir, evidenceFiles[0]!), "utf8")) as {
    jobId?: string;
    source?: string;
    status?: string;
    windows?: Array<{ symbol?: string; timeframe?: string; candleCount?: number; candleSha256?: string }>;
  };
  expect(evidence).toMatchObject({ jobId, source: "binance_historical", status: "captured" });
  expect(evidence.windows).toEqual([expect.objectContaining({
    symbol: "BTCUSDT",
    timeframe: "3m",
    candleCount: expect.any(Number),
    candleSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
  })]);
  expect(evidence.windows?.[0]?.candleCount).toBeGreaterThan(0);

  const trialsResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`);
  expect(trialsResponse.ok(), await trialsResponse.text()).toBe(true);
  const trialsBody = await trialsResponse.json() as { data?: { total?: number; trials?: Array<{ iteration?: number; paramsHash?: string; windowResults?: Array<{ symbol?: string }> }> } };
  expect(trialsBody.data?.total).toBe(1);
  expect(trialsBody.data?.trials).toHaveLength(1);
  expect(trialsBody.data?.trials?.[0]).toMatchObject({
    iteration: 0,
    paramsHash: expect.stringMatching(/^[a-f0-9]{12,64}$/i),
  });
  const trialDir = path.join(searchRoot, "trials", jobId!);
  const trialFiles = fs.readdirSync(trialDir).filter((name) => /^\d{8}\.json$/.test(name));
  expect(trialFiles).toHaveLength(1);
  const persistedTrial = JSON.parse(fs.readFileSync(path.join(trialDir, trialFiles[0]!), "utf8")) as {
    jobId?: string;
    iteration?: number;
    params?: Record<string, unknown>;
    paramsHash?: string;
    windowResults?: Array<{ symbol?: string; totalReturn?: number; mdd?: number; trades?: number }>;
  };
  expect(persistedTrial).toMatchObject({
    jobId,
    iteration: 0,
    paramsHash: trialsBody.data?.trials?.[0]?.paramsHash,
    windowResults: [expect.objectContaining({
      symbol: "BTCUSDT",
      totalReturn: expect.any(Number),
      mdd: expect.any(Number),
      trades: expect.any(Number),
    })],
  });

  const sessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
  expect(sessionId).toBeTruthy();
  const persistReport = await page.request.post(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/research-report`,
    { data: { sessionId }, headers: { Origin: origin } },
  );
  expect(persistReport.ok(), await persistReport.text()).toBe(true);
  await expect(persistReport.json()).resolves.toMatchObject({ data: { jobId, persisted: true, appended: true } });

  await page.reload();
  const recoveredWorkspace = page.getByTestId("dashboard-agent-workspace");
  await expect(recoveredWorkspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const report = recoveredWorkspace.getByTestId("agent-research-report-summary").last();
  await expect(report).toBeVisible();
  await expect(report).toContainText("저장된 탐색 보고서");
  await expect(report).toContainText("3분봉");
  const afterReload = await page.request.get(`${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`);
  expect(afterReload.ok(), await afterReload.text()).toBe(true);
  const recoveredSession = await afterReload.json() as {
    session?: { conversationTurns?: Array<{
      id?: string;
      response?: {
        scope?: { jobId?: string | null };
        researchReport?: { objectiveKo?: string | null; experiments?: { persistedTrialCount?: number } } | null;
      } | null;
    }> };
  };
  const persistedReportTurn = recoveredSession.session?.conversationTurns?.find((turn) =>
    turn.id?.startsWith("research-report-snapshot-"),
  );
  expect(persistedReportTurn).toBeTruthy();
  expect(persistedReportTurn?.response?.scope?.jobId).toBe(jobId);
  expect(persistedReportTurn?.response?.researchReport?.objectiveKo).toBe(objective);
  expect(persistedReportTurn?.response?.researchReport?.experiments?.persistedTrialCount).toBe(1);
});
