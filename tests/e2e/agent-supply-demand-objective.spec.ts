import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { getSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk approval preserves a supply-and-demand objective in the persisted Search trial", async ({ page }) => {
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
  const objective = "Please research a BTCUSDT 15m supply and demand retest strategy, limit it to one candidate, one experiment and 60 seconds, and wait for my approval before running.";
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
    plan?: { validationOk?: boolean; proposedAction?: { actionType?: string } } | null;
    executionResult?: unknown;
  };
  expect(objectiveResult.plan?.validationOk, JSON.stringify(objectiveResult)).toBe(true);
  expect(objectiveResult.plan?.proposedAction?.actionType).toBe("prepare_search_plan");
  expect(objectiveResult.executionResult).toBeUndefined();
  await expect(workspace.getByTestId("agent-approval-center")).toBeVisible();

  const beforeApprovalResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(beforeApprovalResponse.ok(), await beforeApprovalResponse.text()).toBe(true);
  const beforeApprovalBody = await beforeApprovalResponse.json() as { data?: Array<{ id: string }> };
  expect((beforeApprovalBody.data ?? []).map((job) => job.id).sort()).toEqual(initialJobIds);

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
  expect(plan?.researchObjectiveKo).toBe(objective);
  expect(plan?.maxExperiments).toBe(1);
  expect(plan?.maxRuntimeMs).toBe(60_000);
  expect(plan?.candidateBudget).toBe(1);
  expect(plan?.spaces.map((space) => space.id)).toEqual(["supply_demand"]);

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
    data?: { total?: number; trials?: Array<{ iteration?: number; paramsHash?: string; searchSpaceId?: string }> };
  };
  expect(trialsBody.data?.total).toBe(1);
  expect(trialsBody.data?.trials).toHaveLength(1);
  expect(trialsBody.data?.trials?.[0]).toMatchObject({ iteration: 0 });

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
    searchSpaceId: "supply_demand",
    paramsHash: trialsBody.data?.trials?.[0]?.paramsHash,
  });
  expect(trial.paramsHash).toMatch(/^[a-f0-9]{12,64}$/i);

  const evidenceDir = path.join(searchRoot, "jobs", `${jobId}.data-evidence`);
  const evidenceFiles = fs.readdirSync(evidenceDir).filter((name) => name.endsWith(".json"));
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
      symbol: "BTCUSDT",
      timeframe: "15m",
      candleCount: expect.any(Number),
      candleSha256: expect.stringMatching(/^[a-f0-9]{64}$/i),
    }),
  ]));
  expect(evidence?.windows?.[0]?.candleCount).toBeGreaterThan(0);
});
