import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const fixtureKey = "rextora-openai-fixture-key-not-a-secret";
const model = "gpt-5-mini";

test("AI Desk uses structured OpenAI planning, requires approval, and runs bounded real Search", async ({ page }) => {
  test.skip(process.env.REXTORA_PROVIDER_FIXTURE !== "1", "run only with playwright.provider-fixture.config.ts");
  test.setTimeout(150_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  const fixtureLog = dataRoot && path.join(dataRoot, "provider-fixture-requests.jsonl");
  expect(dataRoot).toBeTruthy();
  expect(path.resolve(dataRoot!)).not.toBe(path.resolve(process.cwd(), "data/rextora"));

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const budget = await page.request.patch(`${origin}/api/rextora/agent/provider-usage`, {
    data: { monthlyLimitUsd: 0.5 },
    headers: { Origin: origin },
  });
  expect(budget.ok(), await budget.text()).toBe(true);

  const setup = await page.request.post(`${origin}/api/rextora/settings/ai-providers/test`, {
    data: { provider: "openai", apiKey: fixtureKey, model, saveOnSuccess: true },
    headers: { Origin: origin },
    timeout: 20_000,
  });
  const setupBody = await setup.json() as Record<string, unknown>;
  expect(setup.ok(), JSON.stringify(setupBody)).toBe(true);
  expect(setupBody).toMatchObject({
    ok: true,
    provider: "openai",
    model,
    saved: true,
    structuredOutputValid: true,
    writeToolAuditCount: 0,
  });
  expect(JSON.stringify(setupBody)).not.toContain(fixtureKey);

  const jobsBeforeResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(jobsBeforeResponse.ok()).toBe(true);
  const jobsBefore = await jobsBeforeResponse.json() as { data?: Array<{ id: string }> };
  const beforeIds = (jobsBefore.data ?? []).map((job) => job.id).sort();

  await page.goto(`${origin}/ai-desk`);
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const objective = "BTCUSDT 15분봉 공급·수요(supply_demand) 재진입 가설을 실제 과거 데이터로 검증할 계획을 준비하세요. 후보 최대 1개, 실험 최대 1회, 실행 제한 60초로 하세요. 지금 실행하지 말고 승인만 기다리세요.";
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await input.fill(objective);
  const planResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === objective,
  );
  await workspace.getByTestId("agent-input-send").click();
  const planResponse = await planResponsePromise;
  const planBody = await planResponse.json() as {
    reasoningMeta?: { provider?: string; model?: string; fallbackUsed?: boolean; validationOk?: boolean; toolIds?: string[] };
    providerMeta?: { usageRecordStatus?: string };
    researchHypotheses?: Array<{ origin?: string; status?: string; patternSpaceId?: string }>;
    proposedAction?: { requiresApproval?: boolean };
    executionResult?: unknown;
    plan?: { typedCommand?: { parameters?: {
      createBody?: { operatorPlan?: { maxExperiments?: number; maxRuntimeMs?: number } };
    } } };
  };
  expect(planResponse.ok(), JSON.stringify(planBody)).toBe(true);
  expect(planBody.reasoningMeta).toMatchObject({ provider: "openai", model, fallbackUsed: false, validationOk: true });
  expect(planBody.reasoningMeta?.toolIds).toEqual(expect.arrayContaining(["search.create", "search.start"]));
  expect(planBody.reasoningMeta?.toolIds).not.toEqual(expect.arrayContaining([
    expect.stringMatching(/paper|live|order/i),
  ]));
  expect(planBody.providerMeta?.usageRecordStatus).toBe("recorded");
  expect(planBody.researchHypotheses).toEqual(expect.arrayContaining([
    expect.objectContaining({ origin: "provider_model", status: "untested", patternSpaceId: "supply_demand" }),
  ]));
  expect(planBody.plan?.typedCommand?.parameters?.createBody?.operatorPlan)
    .toMatchObject({ maxExperiments: 1, maxRuntimeMs: 60_000 });
  expect(planBody.proposedAction?.requiresApproval).toBe(true);
  expect(planBody.executionResult).toBeUndefined();
  expect(JSON.stringify(planBody)).not.toContain(fixtureKey);

  const jobsBeforeApprovalResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(jobsBeforeApprovalResponse.ok()).toBe(true);
  const jobsBeforeApproval = await jobsBeforeApprovalResponse.json() as { data?: Array<{ id: string }> };
  expect((jobsBeforeApproval.data ?? []).map((job) => job.id).sort()).toEqual(beforeIds);

  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  const executePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const executionResponse = await executePromise;
  const executionBody = await executionResponse.json() as {
    executionResult?: { jobId?: string; executionStatus?: string; alreadyExecuted?: boolean };
  };
  expect(executionResponse.ok(), JSON.stringify(executionBody)).toBe(true);
  const jobId = executionBody.executionResult?.jobId;
  expect(jobId).toBeTruthy();
  expect(executionBody.executionResult).toMatchObject({ executionStatus: "succeeded" });
  expect(executionBody.executionResult?.alreadyExecuted).not.toBe(true);

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const envelope = await response.json() as { data?: { ownerUserId?: string; status?: string; config?: { maxIterations?: number } } };
    expect(envelope.data?.ownerUserId).toBe(ownerUserId);
    expect(envelope.data?.config?.maxIterations).toBeLessThanOrEqual(1);
    return envelope.data?.status ?? "missing";
  }, { timeout: 120_000, intervals: [500, 1_000, 2_000] }).toBe("completed");

  const trialsResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`,
  );
  expect(trialsResponse.ok(), await trialsResponse.text()).toBe(true);
  const trialsBody = await trialsResponse.json() as {
    data?: { total?: number; trials?: Array<{
      iteration?: number;
      paramsHash?: string;
      durationMs?: number;
      totalReturn?: number | null;
      mdd?: number | null;
      trades?: number | null;
    }> } };
  expect(trialsBody.data?.total).toBe(1);
  expect(trialsBody.data?.trials).toHaveLength(1);
  const persistedTrial = trialsBody.data!.trials![0]!;
  expect(persistedTrial.iteration).toBe(0);
  expect(persistedTrial.paramsHash).toBeTruthy();
  expect(persistedTrial.durationMs).toEqual(expect.any(Number));
  expect(persistedTrial.totalReturn).toEqual(expect.any(Number));
  expect(persistedTrial.mdd).toEqual(expect.any(Number));
  expect(persistedTrial.trades).toEqual(expect.any(Number));

  const evidenceDir = path.join(dataRoot!, "strategy-search", "jobs", `${jobId}.data-evidence`);
  const evidenceFiles = fs.readdirSync(evidenceDir).filter((name) => name.endsWith(".json"));
  const evidenceAttempts = evidenceFiles.map((name) =>
    JSON.parse(fs.readFileSync(path.join(evidenceDir, name), "utf8")) as {
      status?: string;
      source?: string;
      windows?: Array<{ candleCount?: number; candleSha256?: string }>;
    },
  );
  expect(evidenceAttempts).toEqual(expect.arrayContaining([
    expect.objectContaining({
      status: "captured",
      source: "binance_historical",
      windows: expect.arrayContaining([
        expect.objectContaining({
          candleCount: expect.any(Number),
          candleSha256: expect.stringMatching(/^[a-f0-9]{64}$/i),
        }),
      ]),
    }),
  ]));

  const summaryResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/results-summary`,
  );
  expect(summaryResponse.ok()).toBe(true);
  const summaryBody = await summaryResponse.json() as {
    data?: { jobId?: string; status?: string; counts?: { evaluatedStrategies?: number } };
  };
  expect(summaryBody.data).toMatchObject({
    jobId,
    status: "completed",
    counts: { evaluatedStrategies: 1 },
  });

  const fixtureRequests = fs.readFileSync(fixtureLog!, "utf8").split("\n").filter(Boolean)
    .map((line) => JSON.parse(line) as { kind?: string; authorizationMatched?: boolean; path?: string });
  expect(fixtureRequests).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "provider_test", authorizationMatched: true, path: "/v1/chat/completions" }),
    expect.objectContaining({ kind: "reasoning", authorizationMatched: true, path: "/v1/chat/completions" }),
    expect.objectContaining({ kind: "model_catalog", authorizationMatched: true, path: "/v1/models" }),
  ]));
  expect(fixtureRequests.every((entry) => entry.authorizationMatched === true)).toBe(true);
  expect(fixtureRequests.every((entry) =>
    entry.path === "/v1/models" || entry.path === "/v1/chat/completions",
  )).toBe(true);
});
