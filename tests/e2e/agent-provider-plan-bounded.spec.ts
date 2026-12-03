import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { loadEnvConfig } from "@next/env";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { handleResearchSummary } from "../../src/lib/rextora/agent/v2/tools/readHandlers";

test("OpenAI hypothesis survives approval, bounded Search, and persisted report", async ({ page }) => {
  test.skip(process.env.REXTORA_PROVIDER_CANARY !== "1", "explicit opt-in: one bounded provider-backed plan");
  test.setTimeout(90_000);
  loadEnvConfig(process.cwd());

  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  const resolvedDataRoot = path.resolve(dataRoot);
  expect(path.resolve(process.env.REXTORA_DATA_DIR ?? "")).toBe(resolvedDataRoot);
  expect(resolvedDataRoot).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  expect(fs.existsSync(path.join(resolvedDataRoot, "auth-users.json"))).toBe(true);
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

  const spendCap = await page.request.patch(`${origin}/api/rextora/agent/provider-usage`, {
    data: { monthlyLimitUsd: 0.03 },
    headers: { Origin: origin },
  });
  expect(spendCap.ok(), "isolated provider spend cap could not be configured").toBe(true);
  const spendCapBody = await spendCap.json() as {
    monthlySpendBudget?: { ownerLimitUsd?: number | null; limitUsd?: number | null };
  };
  expect(spendCapBody.monthlySpendBudget).toMatchObject({ ownerLimitUsd: 0.03, limitUsd: 0.03 });

  const setup = await page.request.post(`${origin}/api/rextora/settings/ai-providers/test`, {
    data: {
      provider: "openai",
      apiKey,
      model: "gpt-5-mini",
      saveOnSuccess: true,
    },
    headers: { Origin: origin },
    timeout: 50_000,
  });
  const setupResult = await setup.json() as {
    ok?: boolean;
    provider?: string;
    model?: string;
    saved?: boolean;
    errorKo?: string | null;
  };
  expect(setup.ok(), `provider setup HTTP ${setup.status()}`).toBe(true);
  expect(setupResult).toMatchObject({
    ok: true,
    provider: "openai",
    model: "gpt-5-mini",
    saved: true,
  });
  expect(JSON.stringify(setupResult)).not.toContain(apiKey);

  const beforeResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(beforeResponse.ok()).toBe(true);
  const beforeBody = await beforeResponse.json() as { data?: Array<{ id: string }> };
  const beforeJobIds = (beforeBody.data ?? []).map((job) => job.id).sort();

  await page.goto(`${origin}/ai-desk`);
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await input.fill("BTCUSDT 15분봉 탐색 계획만 준비해 주세요. 최대 낙폭 12% 이하, 최소 거래 30회, 실험 1회, 최대 60초로 설정하고 자동 실행하지 말고 승인만 기다리세요.");
  const planResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST",
    { timeout: 65_000 },
  );
  await workspace.getByTestId("agent-input-send").click();
  const planResponse = await planResponsePromise;
  const planBody = await planResponse.json() as {
    reasoningMeta?: {
      fallbackUsed?: boolean;
      provider?: string;
      model?: string;
      validationOk?: boolean;
      toolIds?: string[];
      schemaIssueCodes?: string[];
      latencyMs?: number;
    };
    providerMeta?: {
      errorCategory?: string;
      httpStatus?: number;
      latencyMs?: number;
      usageRecordStatus?: string;
    };
    conversationRoute?: { mode?: string; providerExpected?: boolean };
    proposedAction?: {
      requiresApproval?: boolean;
    } | null;
    plan?: {
      typedCommand?: {
        parameters?: {
          researchHypotheses?: Array<Record<string, unknown>>;
          createBody?: {
            operatorPlan?: {
              maxExperiments?: number | null;
              maxRuntimeMs?: number | null;
            };
            passPolicy?: {
              thresholds?: {
                maxMdd?: number | null;
                minTradeCount?: number | null;
              };
            };
          };
        };
      } | null;
    } | null;
    researchHypotheses?: Array<{
      titleKo?: string;
      hypothesisKo?: string;
      rationaleKo?: string;
      testablePredictionKo?: string;
      falsificationCriteriaKo?: string;
      patternSpaceId?: string;
      origin?: string;
      status?: string;
    }>;
    executionResult?: unknown;
  };
  const safeDiagnostic = {
    reasoning: planBody.reasoningMeta,
    provider: planBody.providerMeta,
    route: planBody.conversationRoute,
    schemaIssueCodes: planBody.reasoningMeta?.schemaIssueCodes ?? [],
  };
  expect(planResponse.ok(), "AI Desk plan API failed").toBe(true);
  expect(planBody.reasoningMeta, `safe provider diagnostics: ${JSON.stringify(safeDiagnostic)}`).toMatchObject({
    fallbackUsed: false,
    provider: "openai",
    model: "gpt-5-mini",
    validationOk: true,
  });
  expect(planBody.reasoningMeta?.toolIds).toEqual(expect.arrayContaining(["search.create", "search.start"]));
  expect(planBody.providerMeta?.usageRecordStatus).toBe("recorded");
  expect(planBody.conversationRoute).toMatchObject({ mode: "PLAN_AND_APPROVE", providerExpected: true });
  expect(planBody.proposedAction?.requiresApproval).toBe(true);
  expect(planBody.executionResult).toBeUndefined();
  expect(planBody.researchHypotheses?.length).toBeGreaterThan(0);
  for (const hypothesis of planBody.researchHypotheses ?? []) {
    expect(hypothesis).toMatchObject({ origin: "provider_model", status: "untested" });
    expect(hypothesis.titleKo?.trim().length).toBeGreaterThan(0);
    expect(hypothesis.hypothesisKo?.trim().length).toBeGreaterThan(0);
    expect(hypothesis.rationaleKo?.trim().length).toBeGreaterThan(0);
    expect(hypothesis.testablePredictionKo?.trim().length).toBeGreaterThan(0);
    expect(hypothesis.falsificationCriteriaKo?.trim().length).toBeGreaterThan(0);
  }
  const boundHypotheses = planBody.plan?.typedCommand?.parameters?.researchHypotheses;
  expect(boundHypotheses?.length).toBeGreaterThan(0);
  expect(planBody.plan?.typedCommand?.parameters?.createBody).toMatchObject({
    operatorPlan: { maxExperiments: 1, maxRuntimeMs: 60_000 },
    passPolicy: { thresholds: { maxMdd: -0.12, minTradeCount: 30 } },
  });
  for (const hypothesis of planBody.researchHypotheses ?? []) {
    expect(boundHypotheses).toContainEqual(expect.objectContaining({
      titleKo: hypothesis.titleKo,
      origin: "provider_model",
      status: "untested",
      patternSpaceId: hypothesis.patternSpaceId,
    }));
  }

  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  await expect(approval.getByTestId("agent-approval-approve")).toBeEnabled();
  const executionResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const executionResponse = await executionResponsePromise;
  expect(executionResponse.ok(), await executionResponse.text()).toBe(true);
  const executionBody = await executionResponse.json() as {
    executionResult?: { jobId?: string | null; commandId?: string; alreadyExecuted?: boolean };
  };
  const jobId = executionBody.executionResult?.jobId;
  expect(jobId).toBeTruthy();
  expect(executionBody.executionResult?.alreadyExecuted).not.toBe(true);
  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { ownerUserId?: string; status?: string } };
    expect(body.data?.ownerUserId).toBe(ownerUserId);
    return body.data?.status ?? "missing";
  }, { timeout: 90_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const jobsAfterResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(jobsAfterResponse.ok()).toBe(true);
  const jobsAfterBody = await jobsAfterResponse.json() as { data?: Array<{ id: string }> };
  const jobsAfterIds = (jobsAfterBody.data ?? []).map((job) => job.id).sort();
  expect(jobsAfterIds).toHaveLength(beforeJobIds.length + 1);
  expect(jobsAfterIds).toContain(jobId);

  const researchResult = await handleResearchSummary({ jobId }, {
    sessionId: null,
    userId: ownerUserId!,
    userRole: "ceo",
    approved: false,
    approvalId: null,
    lifecycleContext: null,
    entityMemory: null,
  }) as {
    report?: {
      source?: { jobId?: string };
      researchHypotheses?: Array<{
        titleKo?: string;
        origin?: string;
        status?: string;
      }>;
    };
  };
  expect(researchResult.report?.source?.jobId).toBe(jobId);
  for (const hypothesis of planBody.researchHypotheses ?? []) {
    expect(researchResult.report?.researchHypotheses).toContainEqual(expect.objectContaining({
      titleKo: hypothesis.titleKo,
      origin: "provider_model",
      status: "untested",
    }));
  }

  const usageResponse = await page.request.get(`${origin}/api/rextora/agent/provider-usage`);
  expect(usageResponse.ok()).toBe(true);
  const usageBody = await usageResponse.json() as {
    data?: {
      requestCount?: number;
      usageReportedCount?: number;
      estimatedCostUsd?: number | null;
      actualCostUsd?: number | null;
      estimatedCostStatus?: string;
    };
    monthlySpendBudget?: {
      limitUsd?: number | null;
      estimatedUsedUsd?: number | null;
      reservedUsd?: number | null;
    };
  };
  expect(usageBody.data?.requestCount).toBeGreaterThanOrEqual(2);
  expect(usageBody.data?.usageReportedCount).toBeGreaterThanOrEqual(1);
  expect(usageBody.data?.estimatedCostUsd).toEqual(expect.any(Number));
  expect(usageBody.data?.actualCostUsd).toBeNull();
  expect(usageBody.data?.estimatedCostStatus).toMatch(/complete|partial/);
  expect(usageBody.monthlySpendBudget).toMatchObject({ limitUsd: 0.03 });
  expect(usageBody.monthlySpendBudget?.estimatedUsedUsd).toBeLessThanOrEqual(0.03);
  expect((usageBody.monthlySpendBudget?.reservedUsd ?? 0) +
    (usageBody.monthlySpendBudget?.estimatedUsedUsd ?? 0)).toBeLessThanOrEqual(0.03);
});
