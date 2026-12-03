import fs from "node:fs";
import path from "node:path";
import { loadEnvConfig } from "@next/env";
import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const CANARY_MODEL = "gpt-5.6-terra";

/** Opt-in provider-backed research acceptance; execution remains owner-isolated and bounded. */
test("OpenAI hypothesis maps to bounded persisted Search evidence", async ({ page }) => {
  test.skip(process.env.REXTORA_PROVIDER_CANARY !== "1", "explicit opt-in: provider-backed bounded research");
  test.setTimeout(480_000);
  loadEnvConfig(process.cwd());

  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new Error("OPENAI_API_KEY is not configured; no provider request was made");

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), "isolated E2E operator authentication failed").toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const budget = await page.request.patch(`${origin}/api/rextora/agent/provider-usage`, {
    data: { monthlyLimitUsd: 0.20 },
    headers: { Origin: origin },
  });
  expect(budget.ok(), "isolated provider spend cap could not be configured").toBe(true);
  const budgetBody = await budget.json() as {
    monthlySpendBudget?: { ownerLimitUsd?: number | null; limitUsd?: number | null };
  };
  expect(budgetBody.monthlySpendBudget).toMatchObject({ ownerLimitUsd: 0.20, limitUsd: 0.20 });

  const providerSetup = await page.request.post(`${origin}/api/rextora/settings/ai-providers/test`, {
    data: {
      provider: "openai",
      apiKey,
      model: CANARY_MODEL,
      saveOnSuccess: true,
    },
    headers: { Origin: origin },
    timeout: 50_000,
  });
  const providerResult = await providerSetup.json() as {
    ok?: boolean;
    provider?: string;
    model?: string;
    saved?: boolean;
  };
  expect(providerSetup.ok(), `provider setup HTTP ${providerSetup.status()}`).toBe(true);
  expect(providerResult).toMatchObject({
    ok: true,
    provider: "openai",
    model: CANARY_MODEL,
    saved: true,
  });

  const beforeResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(beforeResponse.ok()).toBe(true);
  const beforeBody = await beforeResponse.json() as { data?: Array<{ id: string }> };
  const beforeIds = (beforeBody.data ?? []).map((job) => job.id).sort();

  const objective = "BTCUSDT 15분봉 실제 과거 데이터에서 공급·수요(supply_demand) 재진입 가설을 검증할 계획을 준비하세요. 최대 낙폭 12% 이하, 거래 30회 이상, 누적 수익률 0% 이상. 후보·실험 최대 20회, 5분 제한, 비용 스트레스와 파라미터 안정성 검증은 유지하세요. 계획은 승인 전 실행하지 마세요.";

  await page.goto(`${origin}/ai-desk`);
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await input.fill(objective);
  const planResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === objective,
  );
  await workspace.getByTestId("agent-input-send").click();
  const planResponse = await planResponsePromise;
  const planText = await planResponse.text();
  expect(planResponse.ok(), planText).toBe(true);
  type SearchPlanBody = {
    operatorPlan?: {
      selectedSpaceIds?: string[];
      candidateBudget?: number;
      maxExperiments?: number;
      maxRuntimeMs?: number;
    };
  };
  const planBody = JSON.parse(planText) as {
    error?: boolean;
    messageKo?: string;
    reasoningMeta?: { reasoningId?: string; fallbackUsed?: boolean; provider?: string; model?: string; validationOk?: boolean };
    researchHypotheses?: Array<{ status?: string; origin?: string; patternSpaceId?: string }>;
    plan?: { typedCommand?: { parameters?: {
      createBody?: SearchPlanBody;
      researchHypotheses?: Array<{ patternSpaceId?: string }>;
    } } | null } | null;
    proposedAction?: { requiresApproval?: boolean } | null;
    executionResult?: unknown;
  };
  const auditPath = path.join(dataRoot, "reasoning-audit", "reasoning-requests.jsonl");
  const lifecycleEvidence = fs.existsSync(auditPath)
    ? fs.readFileSync(auditPath, "utf8").split("\n").filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((record) => record.reasoningRequestId === planBody.reasoningMeta?.reasoningId)
      .map((record) => ({
        phase: record.phase,
        providerAttempt: record.providerAttempt,
        provider: record.provider,
        model: record.model,
        fallbackUsed: record.fallbackUsed,
        errorCategory: record.errorCategory,
        httpStatus: record.httpStatus,
        schemaIssueCodes: record.schemaIssueCodes,
      }))
    : [];
  const sanitizedResponseContext = {
    status: planResponse.status(),
    responseKeys: Object.keys(planBody).sort(),
    error: planBody.error === true,
    messageKo: typeof planBody.messageKo === "string" ? planBody.messageKo.slice(0, 240) : null,
    lifecycleEvidence,
  };
  if (!planBody.reasoningMeta) {
    throw new Error(`sanitized provider response evidence: ${JSON.stringify(sanitizedResponseContext)}`);
  }
  expect(planBody.reasoningMeta).toMatchObject({
    fallbackUsed: false,
    provider: "openai",
    model: CANARY_MODEL,
    validationOk: true,
  });
  expect(planBody.proposedAction?.requiresApproval).toBe(true);
  expect(planBody.executionResult).toBeUndefined();

  const createBody = planBody.plan?.typedCommand?.parameters?.createBody;
  const selectedSpaceIds = createBody?.operatorPlan?.selectedSpaceIds ?? [];
  const hypotheses = planBody.plan?.typedCommand?.parameters?.researchHypotheses ?? [];
  expect(selectedSpaceIds).toContain("supply_demand");
  expect(hypotheses).toEqual(expect.arrayContaining([
    expect.objectContaining({ patternSpaceId: "supply_demand" }),
  ]));
  expect(planBody.researchHypotheses?.every((hypothesis) =>
    hypothesis.origin === "provider_model" && hypothesis.status === "untested",
  )).toBe(true);
  expect(createBody?.operatorPlan).toMatchObject({
    candidateBudget: 20,
    maxExperiments: 20,
    maxRuntimeMs: 5 * 60_000,
  });

  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  await expect(approval.getByTestId("agent-approval-approve")).toBeEnabled();
  const executeResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const executeResponse = await executeResponsePromise;
  const executeText = await executeResponse.text();
  expect(executeResponse.ok(), executeText).toBe(true);
  const executeBody = JSON.parse(executeText) as {
    executionResult?: { jobId?: string | null; executionStatus?: string; alreadyExecuted?: boolean };
  };
  const jobId = executeBody.executionResult?.jobId;
  expect(jobId).toBeTruthy();
  expect(executeBody.executionResult).toMatchObject({ executionStatus: "succeeded" });
  expect(executeBody.executionResult?.alreadyExecuted).not.toBe(true);

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const envelope = await response.json() as { data?: { status?: string; ownerUserId?: string } };
    expect(envelope.data?.ownerUserId).toBe(ownerUserId);
    return envelope.data?.status ?? "missing";
  }, { timeout: 330_000, intervals: [500, 1_000, 2_000] }).toBe("completed");

  const searchRoot = path.join(dataRoot, "strategy-search");
  const persistedJob = JSON.parse(fs.readFileSync(path.join(searchRoot, "jobs", `${jobId}.json`), "utf8")) as {
    id?: string;
    ownerUserId?: string;
    status?: string;
    config?: { maxIterations?: number; operatorPlan?: { selectedSpaceIds?: string[] } };
  };
  const persistedPlan = JSON.parse(fs.readFileSync(path.join(searchRoot, "jobs", `${jobId}.plan.json`), "utf8")) as {
    spaces?: Array<{ id?: string }>;
    researchHypotheses?: Array<{ patternSpaceId?: string }>;
  };
  expect(persistedJob).toMatchObject({
    id: jobId,
    ownerUserId,
    status: "completed",
    config: { maxIterations: 20 },
  });
  expect(persistedPlan.spaces?.map((space) => space.id)).toEqual(["supply_demand"]);
  expect(persistedPlan.researchHypotheses).toEqual(expect.arrayContaining([
    expect.objectContaining({ patternSpaceId: "supply_demand" }),
  ]));

  const trialsResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`);
  expect(trialsResponse.ok(), await trialsResponse.text()).toBe(true);
  const trialsEnvelope = await trialsResponse.json() as {
    data?: { total?: number; trials?: Array<{ iteration?: number; paramsHash?: string; searchSpaceId?: string; passed?: boolean; stressPassed?: boolean; jitterPassed?: boolean }> };
  };
  const trials = trialsEnvelope.data?.trials ?? [];
  expect(trialsEnvelope.data?.total).toBeLessThanOrEqual(20);
  expect(trials.length).toBe(trialsEnvelope.data?.total);
  expect(trials.length).toBeGreaterThan(0);
  expect(trials.every((trial) => /^[a-f0-9]{12,64}$/i.test(trial.paramsHash ?? ""))).toBe(true);

  const evidenceDir = path.join(searchRoot, "jobs", `${jobId}.data-evidence`);
  const evidence = fs.readdirSync(evidenceDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(fs.readFileSync(path.join(evidenceDir, name), "utf8")) as {
      source?: string;
      status?: string;
      windows?: Array<{ candleCount?: number; candleSha256?: string }>;
    })
    .find((entry) => entry.source === "binance_historical" && entry.status === "captured");
  expect(evidence?.windows?.some((window) =>
    (window.candleCount ?? 0) > 0 && /^[a-f0-9]{64}$/i.test(window.candleSha256 ?? ""),
  )).toBe(true);

  const summaryResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/results-summary`);
  expect(summaryResponse.ok(), await summaryResponse.text()).toBe(true);
  const summaryEnvelope = await summaryResponse.json() as {
    data?: { counts?: { evaluatedStrategies?: number; recommendationEligibleStrategies?: number }; top10?: Array<{ iteration?: number; paramsHash?: string; finalRecommendable?: boolean }> };
  };
  const summary = summaryEnvelope.data;
  expect(summary?.counts?.evaluatedStrategies).toBe(trials.length);
  for (const candidate of summary?.top10 ?? []) {
    expect(trials).toEqual(expect.arrayContaining([
      expect.objectContaining({ iteration: candidate.iteration, paramsHash: candidate.paramsHash }),
    ]));
  }

  const afterResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(afterResponse.ok()).toBe(true);
  const afterBody = await afterResponse.json() as { data?: Array<{ id: string }> };
  expect((afterBody.data ?? []).map((job) => job.id).sort()).toEqual([...beforeIds, jobId].sort());
  expect(JSON.stringify({ planBody, executeBody, summary })).not.toContain(apiKey);
});
