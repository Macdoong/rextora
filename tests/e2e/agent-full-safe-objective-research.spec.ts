import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { getSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk runs a bounded full SafeV44 objective against persisted historical evidence", async ({ page }) => {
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

  const providers = await page.request.get(`${origin}/api/rextora/settings/ai-providers`);
  expect(providers.ok(), await providers.text()).toBe(true);
  expect(await providers.json()).toMatchObject({
    openai: { configured: false },
    gemini: { configured: false },
    runtime: { provider: "local" },
    toolPlanExecutionAvailable: true,
  });

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const input = workspace.getByTestId("agent-input-textarea");
  const objective = "BTCUSDT 15분봉에서 SAFE 종합 전략을 한 후보만 탐색하고 최대 1회 실험, 실행시간 60초로 제한해 주세요. 실행 전 승인을 기다리세요.";
  await input.fill(objective);
  const proposalPromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === objective,
  );
  await workspace.getByTestId("agent-input-send").click();
  const proposal = await proposalPromise;
  expect(proposal.ok(), await proposal.text()).toBe(true);
  const proposalBody = await proposal.json() as {
    plan?: { validationOk?: boolean; proposedAction?: { actionType?: string } } | null;
    executionResult?: unknown;
  };
  expect(proposalBody.plan?.validationOk).toBe(true);
  expect(proposalBody.plan?.proposedAction?.actionType).toBe("prepare_search_plan");
  expect(proposalBody.executionResult).toBeUndefined();
  await expect(workspace.getByTestId("agent-approval-center")).toBeVisible();

  const approvalPromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST",
  );
  await workspace.getByTestId("agent-approval-approve").click();
  const approval = await approvalPromise;
  expect(approval.ok(), await approval.text()).toBe(true);
  const approvalBody = await approval.json() as { executionResult?: { jobId?: string | null } };
  const jobId = approvalBody.executionResult?.jobId;
  expect(jobId).toBeTruthy();

  const searchRoot = path.join(dataRoot, "strategy-search");
  const plan = getSearchPlan(jobId!, { rootDir: searchRoot });
  expect(plan?.researchObjectiveKo).toBe(objective);
  expect(plan?.candidateBudget).toBe(1);
  expect(plan?.maxExperiments).toBe(1);
  expect(plan?.maxRuntimeMs).toBe(60_000);
  expect(plan?.spaces.map((space) => space.id)).toEqual(["full_safe"]);

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { status?: string; ownerUserId?: string } };
    expect(body.data?.ownerUserId).toBe(ownerUserId);
    return body.data?.status ?? "missing";
  }, { timeout: 90_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const trialsResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`);
  expect(trialsResponse.ok(), await trialsResponse.text()).toBe(true);
  const trialsBody = await trialsResponse.json() as { data?: { total?: number; trials?: Array<{ iteration?: number; paramsHash?: string }> } };
  expect(trialsBody.data?.total).toBe(1);
  expect(trialsBody.data?.trials).toHaveLength(1);
  expect(trialsBody.data?.trials?.[0]).toMatchObject({ iteration: 0 });

  const trialDirectory = path.join(searchRoot, "trials", jobId!);
  const trialFiles = fs.readdirSync(trialDirectory).filter((name) => /^\d{8}\.json$/.test(name));
  expect(trialFiles).toHaveLength(1);
  const trial = JSON.parse(fs.readFileSync(path.join(trialDirectory, trialFiles[0]!), "utf8")) as {
    jobId?: string;
    searchSpaceId?: string;
    paramsHash?: string;
  };
  expect(trial).toMatchObject({ jobId, searchSpaceId: "full_safe", paramsHash: trialsBody.data?.trials?.[0]?.paramsHash });

  const evidenceDirectory = path.join(searchRoot, "jobs", `${jobId}.data-evidence`);
  const evidenceFiles = fs.readdirSync(evidenceDirectory).filter((name) => name.endsWith(".json"));
  const evidence = evidenceFiles.map((name) => JSON.parse(fs.readFileSync(path.join(evidenceDirectory, name), "utf8")) as {
    status?: string;
    source?: string;
    jobId?: string;
    windows?: Array<{ symbol?: string; timeframe?: string; candleCount?: number; candleSha256?: string }>;
  }).find((record) => record.status === "captured" && record.jobId === jobId);
  expect(evidence?.source).toBe("binance_historical");
  expect(evidence?.windows).toEqual(expect.arrayContaining([
    expect.objectContaining({
      symbol: "BTCUSDT",
      timeframe: "15m",
      candleCount: expect.any(Number),
      candleSha256: expect.stringMatching(/^[a-f0-9]{64}$/i),
    }),
  ]));
  expect(evidence?.windows?.[0]?.candleCount).toBeGreaterThan(0);
});
