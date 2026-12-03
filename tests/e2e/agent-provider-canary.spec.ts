import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { loadEnvConfig } from "@next/env";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("OpenAI read-only structured canary succeeds without saving credentials", async ({ page }) => {
  test.skip(process.env.REXTORA_PROVIDER_CANARY !== "1", "explicit opt-in: one bounded provider request");
  test.setTimeout(60_000);
  loadEnvConfig(process.cwd());

  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new Error("OPENAI_API_KEY is not configured; no provider request was made");

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), "isolated E2E operator authentication failed").toBe(true);

  // Provider calls are blocked unless the isolated owner has an explicit
  // spend ceiling. Reserve at most one low-cost structured canary below this cap.
  const budget = await page.request.patch(`${origin}/api/rextora/agent/provider-usage`, {
    data: { monthlyLimitUsd: 0.01 },
    headers: { Origin: origin },
  });
  expect(budget.ok(), "isolated provider spend cap could not be configured").toBe(true);
  const budgetBody = await budget.json() as {
    monthlySpendBudget?: { ownerLimitUsd?: number | null; limitUsd?: number | null };
  };
  expect(budgetBody.monthlySpendBudget).toMatchObject({ ownerLimitUsd: 0.01, limitUsd: 0.01 });

  const response = await page.request.post(`${origin}/api/rextora/settings/ai-providers/test`, {
    data: {
      provider: "openai",
      apiKey,
      model: "gpt-5-mini",
      saveOnSuccess: false,
    },
    headers: { Origin: origin },
    timeout: 50_000,
  });
  const result = await response.json() as {
    ok?: boolean;
    provider?: string;
    model?: string;
    latencyMs?: number;
    structuredOutputValid?: boolean;
    writeToolAuditCount?: number;
    saved?: boolean;
    errorKo?: string | null;
  };

  expect(response.ok(), `provider canary HTTP ${response.status()}`).toBe(true);
  expect(result.provider).toBe("openai");
  expect(result.model).toBe("gpt-5-mini");
  expect(result.ok, "OpenAI structured canary failed").toBe(true);
  expect(result.structuredOutputValid).toBe(true);
  expect(result.writeToolAuditCount).toBe(0);
  expect(result.saved).toBe(false);
  expect(JSON.stringify(result)).not.toContain(apiKey);

  const usageResponse = await page.request.get(`${origin}/api/rextora/agent/provider-usage`, {
    headers: { Origin: origin },
  });
  expect(usageResponse.ok(), "owner usage ledger could not be read after the canary").toBe(true);
  const usageBody = await usageResponse.json() as {
    data?: {
      requestCount?: number;
      usageReportedCount?: number;
      usageUnavailableCount?: number;
      estimatedCostRequestCount?: number;
      estimateUnavailableRequestCount?: number;
      estimatedCostUsd?: number | null;
      estimatedCostStatus?: string;
      actualCostUsd?: number | null;
      costStatus?: string;
    };
    monthlySpendBudget?: {
      limitUsd?: number | null;
      estimatedUsedUsd?: number | null;
      reservedUsd?: number;
      status?: string;
    };
  };
  expect(usageBody.data).toMatchObject({
    requestCount: 1,
    actualCostUsd: null,
    costStatus: "not_priced",
  });
  expect((usageBody.data?.usageReportedCount ?? 0) + (usageBody.data?.usageUnavailableCount ?? 0)).toBe(1);
  expect((usageBody.data?.estimatedCostRequestCount ?? 0) + (usageBody.data?.estimateUnavailableRequestCount ?? 0)).toBe(1);
  expect(usageBody.data?.estimatedCostStatus).toMatch(/^(complete|unavailable)$/);
  expect(usageBody.monthlySpendBudget?.limitUsd).toBe(0.01);
  if (usageBody.data?.usageUnavailableCount === 1) {
    expect(usageBody.data.estimatedCostUsd).toBeNull();
    expect(usageBody.monthlySpendBudget?.reservedUsd).toBeGreaterThan(0);
    expect(usageBody.monthlySpendBudget?.status).toBe("usage_unavailable");
  } else {
    expect(usageBody.data?.usageReportedCount).toBe(1);
    expect(usageBody.data?.estimatedCostUsd).toEqual(expect.any(Number));
    expect(usageBody.monthlySpendBudget?.reservedUsd).toBe(0);
    expect(usageBody.monthlySpendBudget?.estimatedUsedUsd).toEqual(expect.any(Number));
  }
});

test("AI Desk uses OpenAI for a bounded research plan and stops at approval", async ({ page }) => {
  test.skip(process.env.REXTORA_PROVIDER_CANARY !== "1", "explicit opt-in: one bounded provider-backed plan");
  // The production PLAN_AND_APPROVE provider deadline is 90s; leave bounded
  // room for setup, persistence, and the browser handoff around that request.
  test.setTimeout(150_000);
  loadEnvConfig(process.cwd());

  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new Error("OPENAI_API_KEY is not configured; no provider request was made");

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), "isolated E2E operator authentication failed").toBe(true);

  // PLAN_AND_APPROVE reserves for the provider's bounded reasoning/output
  // budget, not just the short connection-canary payload. Keep the cumulative
  // test spend explicitly capped while allowing that real reservation.
  const budget = await page.request.patch(`${origin}/api/rextora/agent/provider-usage`, {
    data: { monthlyLimitUsd: 0.10 },
    headers: { Origin: origin },
  });
  expect(budget.ok(), "isolated plan spend cap could not be configured").toBe(true);
  const budgetBody = await budget.json() as {
    monthlySpendBudget?: { ownerLimitUsd?: number | null; limitUsd?: number | null };
  };
  expect(budgetBody.monthlySpendBudget).toMatchObject({ ownerLimitUsd: 0.10, limitUsd: 0.10 });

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
  };
  expect(setup.ok(), `provider setup HTTP ${setup.status()}`).toBe(true);
  expect(setupResult).toMatchObject({
    ok: true,
    provider: "openai",
    model: "gpt-5-mini",
    saved: true,
  });

  const before = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(before.ok()).toBe(true);
  const beforeBody = await before.json() as { data?: Array<{ id: string }> };
  expect(Array.isArray(beforeBody.data)).toBe(true);
  const beforeIds = (beforeBody.data ?? []).map((job) => job.id).sort();

  const objective = "BTCUSDT 15분봉에서 최대 낙폭 12% 이하와 최소 거래 30회를 목표로 후보 1개, 실험 1회, 실행시간 60초 이하의 탐색 계획을 준비해 주세요. 계획만 제시하고 실행하지 마세요.";
  await page.goto(`${origin}/ai-desk`);
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await input.fill(objective);
  const agentResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST",
  );
  await workspace.getByTestId("agent-input-send").click();
  const agentResponse = await agentResponsePromise;
  const responseBody = await agentResponse.json() as {
    reasoningMeta?: {
      reasoningId?: string;
      fallbackUsed?: boolean;
      provider?: string;
      model?: string;
      validationOk?: boolean;
      toolIds?: string[];
    };
    researchHypotheses?: Array<{
      titleKo?: string;
      status?: string;
      origin?: string;
      patternSpaceId?: string;
    }>;
    plan?: {
      typedCommand?: {
        parameters?: {
          createBody?: {
            operatorPlan?: { selectedSpaceIds?: string[] };
          };
          researchHypotheses?: Array<{ patternSpaceId?: string }>;
        };
      } | null;
    } | null;
    conversationRoute?: { mode?: string; requestedWriteTools?: string[] };
    proposedAction?: { requiresApproval?: boolean } | null;
    executionResult?: unknown;
  };
  expect(agentResponse.ok(), "AI Desk objective request failed").toBe(true);
  const auditPath = path.join(dataRoot, "reasoning-audit", "reasoning-requests.jsonl");
  const lifecycleEvidence = fs.existsSync(auditPath)
    ? fs.readFileSync(auditPath, "utf8").split("\n").filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((record) => record.reasoningRequestId === responseBody.reasoningMeta?.reasoningId)
      .map((record) => ({
        phase: record.phase,
        providerAttempt: record.providerAttempt,
        provider: record.provider,
        model: record.model,
        fallbackUsed: record.fallbackUsed,
        latencyMs: record.latencyMs,
        errorCategory: record.errorCategory,
        httpStatus: record.httpStatus,
        schemaIssueCodes: record.schemaIssueCodes,
        validationIssueCodes: record.validationIssueCodes,
      }))
    : [];
  expect(responseBody.reasoningMeta, `sanitized provider lifecycle evidence: ${JSON.stringify(lifecycleEvidence)}`).toMatchObject({
    fallbackUsed: false,
    provider: "openai",
    model: "gpt-5-mini",
    validationOk: true,
  });
  expect(responseBody.conversationRoute?.mode).toBe("PLAN_AND_APPROVE");
  expect(responseBody.conversationRoute?.requestedWriteTools?.length).toBeGreaterThan(0);
  expect(responseBody.proposedAction?.requiresApproval).toBe(true);
  expect(responseBody.executionResult).toBeUndefined();

  const hypotheses = responseBody.researchHypotheses ?? [];
  const planParameters = responseBody.plan?.typedCommand?.parameters;
  const selectedSpaceIds = planParameters?.createBody?.operatorPlan?.selectedSpaceIds ?? [];
  const linkedHypotheses = planParameters?.researchHypotheses ?? [];
  expect(hypotheses.length).toBeGreaterThan(0);
  expect(hypotheses.every((hypothesis) =>
    hypothesis.status === "untested" && hypothesis.origin === "provider_model",
  )).toBe(true);
  expect(linkedHypotheses.length).toBeGreaterThan(0);
  expect(linkedHypotheses.every((hypothesis) =>
    Boolean(hypothesis.patternSpaceId && selectedSpaceIds.includes(hypothesis.patternSpaceId)),
  )).toBe(true);
  expect(new Set(linkedHypotheses.map((hypothesis) => hypothesis.patternSpaceId)).size)
    .toBe(linkedHypotheses.length);

  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  await expect(approval.getByTestId("agent-approval-approve")).toBeEnabled();

  const after = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(after.ok()).toBe(true);
  const afterBody = await after.json() as { data?: Array<{ id: string }> };
  expect(Array.isArray(afterBody.data)).toBe(true);
  expect((afterBody.data ?? []).map((job) => job.id).sort()).toEqual(beforeIds);
});

test("OpenAI-planned Search executes only after approval and persists bounded evidence", async ({ page }) => {
  test.skip(process.env.REXTORA_PROVIDER_CANARY !== "1", "explicit opt-in: one bounded Search execution");
  test.setTimeout(180_000);
  loadEnvConfig(process.cwd());

  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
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

  // Bound cumulative provider spend for setup plus the real plan. Search
  // execution itself remains limited to one candidate and one experiment.
  const budget = await page.request.patch(`${origin}/api/rextora/agent/provider-usage`, {
    data: { monthlyLimitUsd: 0.10 },
    headers: { Origin: origin },
  });
  expect(budget.ok(), "isolated bounded Search spend cap could not be configured").toBe(true);
  const budgetBody = await budget.json() as {
    monthlySpendBudget?: { ownerLimitUsd?: number | null; limitUsd?: number | null };
  };
  expect(budgetBody.monthlySpendBudget).toMatchObject({ ownerLimitUsd: 0.10, limitUsd: 0.10 });

  const providerSetup = await page.request.post(`${origin}/api/rextora/settings/ai-providers/test`, {
    data: {
      provider: "openai",
      apiKey,
      model: "gpt-5-mini",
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
    model: "gpt-5-mini",
    saved: true,
  });

  const beforeResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(beforeResponse.ok()).toBe(true);
  const beforeBody = await beforeResponse.json() as { data?: Array<{ id: string }> };
  expect(Array.isArray(beforeBody.data)).toBe(true);
  const beforeIds = (beforeBody.data ?? []).map((job) => job.id).sort();

  const objective = "격리 승인 테스트: BTCUSDT 15분봉, 최대 낙폭 12% 이하, 최소 거래 30회, 후보 1개, 실험 1회, 실행시간 최대 60초로 실제 Binance 과거 데이터 탐색 계획을 준비하세요. 자동 실행하지 말고 승인만 기다리세요.";
  await page.goto(`${origin}/ai-desk`);
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await input.fill(objective);
  const planResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST",
  );
  await workspace.getByTestId("agent-input-send").click();
  const planResponse = await planResponsePromise;
  const planBody = await planResponse.json() as {
    reasoningMeta?: {
      reasoningId?: string;
      fallbackUsed?: boolean;
      provider?: string;
      model?: string;
      validationOk?: boolean;
      toolIds?: string[];
    };
    conversationRoute?: { mode?: string; requestedWriteTools?: string[] };
    proposedAction?: { requiresApproval?: boolean } | null;
    executionResult?: unknown;
  };
  expect(planResponse.ok(), "AI Desk plan request failed").toBe(true);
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
  expect(planBody.reasoningMeta,
    `sanitized provider lifecycle evidence: ${JSON.stringify(lifecycleEvidence)}`,
  ).toMatchObject({
    fallbackUsed: false,
    provider: "openai",
    model: "gpt-5-mini",
    validationOk: true,
  });
  expect(planBody.reasoningMeta?.toolIds).toEqual(expect.arrayContaining(["search.create", "search.start"]));
  expect(planBody.conversationRoute?.mode).toBe("PLAN_AND_APPROVE");
  expect(planBody.proposedAction?.requiresApproval).toBe(true);
  expect(planBody.executionResult).toBeUndefined();

  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  await expect(approval.getByTestId("agent-approval-approve")).toBeEnabled();
  const executeResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const executeResponse = await executeResponsePromise;
  const executeBody = await executeResponse.json() as {
    executionResult?: { jobId?: string | null; executionStatus?: string; alreadyExecuted?: boolean };
  };
  expect(executeResponse.ok(), "approved Search execution request failed").toBe(true);
  const jobId = executeBody.executionResult?.jobId;
  expect(jobId).toBeTruthy();
  expect(executeBody.executionResult?.executionStatus).toBe("succeeded");
  expect(executeBody.executionResult?.alreadyExecuted).not.toBe(true);

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { status?: string; ownerUserId?: string } };
    expect(body.data?.ownerUserId).toBe(ownerUserId);
    return body.data?.status ?? "missing";
  }, { timeout: 120_000, intervals: [500, 1_000, 2_000] }).toBe("completed");

  const completedResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
  );
  expect(completedResponse.ok()).toBe(true);
  const completed = await completedResponse.json() as {
    data?: {
      ownerUserId?: string;
      initialCandidateBudget?: number;
      completedAnalysisContext?: {
        passThresholds?: { maxMdd?: number | null; minTradeCount?: number | null };
      } | null;
    };
  };
  expect(completed.data?.ownerUserId).toBe(ownerUserId);
  expect(completed.data?.initialCandidateBudget).toBe(1);
  expect(completed.data?.completedAnalysisContext?.passThresholds).toMatchObject({
    maxMdd: -0.12,
    minTradeCount: 30,
  });

  const trialResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`,
  );
  expect(trialResponse.ok()).toBe(true);
  const trialsBody = await trialResponse.json() as { data?: { total?: number; trials?: unknown[] } };
  expect(trialsBody.data?.total).toBe(1);
  expect(trialsBody.data?.trials).toHaveLength(1);

  const evidenceDir = path.join(dataRoot, "strategy-search", "jobs", `${jobId}.data-evidence`);
  const evidenceFiles = fs.readdirSync(evidenceDir).filter((name) => name.endsWith(".json"));
  expect(evidenceFiles).toHaveLength(1);
  const evidence = JSON.parse(fs.readFileSync(path.join(evidenceDir, evidenceFiles[0]!), "utf8")) as {
    status?: string;
    source?: string;
    windows?: Array<{ candleCount?: number; candleSha256?: string }>;
  };
  expect(evidence.status).toBe("captured");
  expect(evidence.source).toBe("binance_historical");
  expect(evidence.windows?.[0]?.candleCount).toBeGreaterThan(0);
  expect(evidence.windows?.[0]?.candleSha256).toMatch(/^[a-f0-9]{64}$/);

  const afterResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(afterResponse.ok()).toBe(true);
  const afterBody = await afterResponse.json() as { data?: Array<{ id: string }> };
  expect(Array.isArray(afterBody.data)).toBe(true);
  expect((afterBody.data ?? []).map((job) => job.id).sort()).toEqual([...beforeIds, jobId].sort());

  const reportQuestion = "방금 완료된 탐색 결과와 검증 상태를 요약하고 추천 여부를 알려줘.";
  await input.fill(reportQuestion);
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuestion,
  );
  await workspace.getByTestId("agent-input-send").click();
  const reportResponse = await reportResponsePromise;
  expect(reportResponse.ok(), await reportResponse.text()).toBe(true);
  const reportBody = await reportResponse.json() as {
    conversationRoute?: { mode?: string; requestedReadTools?: string[]; requestedWriteTools?: string[] };
    scope?: { jobId?: string | null };
    executionResult?: unknown;
    reasoningMeta?: {
      reasoningId?: string;
      fallbackUsed?: boolean;
      provider?: string;
      model?: string;
      validationOk?: boolean;
    };
    providerMeta?: { errorCategory?: string; httpStatus?: number; errorKo?: string };
    facts?: Array<{ labelKo?: string; value?: string }>;
    researchReport?: {
      objectiveKo?: string | null;
      experiments?: { persistedTrialCount?: number; evaluatedCount?: number };
      validation?: { statusKo?: string };
      recommendationDecision?: {
        kind?: string;
        candidateRank?: number | null;
      };
      rejectedTrials?: Array<{ attempt?: number; rejectionReasonsKo?: string[] }>;
    } | null;
  };
  const reportLifecycleEvidence = fs.existsSync(auditPath)
    ? fs.readFileSync(auditPath, "utf8").split("\n").filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((record) => record.reasoningRequestId === reportBody.reasoningMeta?.reasoningId)
      .map((record) => ({
        phase: record.phase,
        providerAttempt: record.providerAttempt,
        provider: record.provider,
        model: record.model,
        fallbackUsed: record.fallbackUsed,
        errorCategory: record.errorCategory,
        httpStatus: record.httpStatus,
        schemaIssueCodes: record.schemaIssueCodes,
        validationIssueCodes: record.validationIssueCodes,
      }))
    : [];
  expect(reportBody.reasoningMeta,
    `sanitized provider report lifecycle evidence: ${JSON.stringify({
      providerMeta: reportBody.providerMeta,
      lifecycle: reportLifecycleEvidence,
    })}`,
  ).toMatchObject({
    fallbackUsed: false,
    provider: "openai",
    model: "gpt-5-mini",
    validationOk: true,
  });
  expect(reportBody.reasoningMeta?.reasoningId).toBeTruthy();
  expect(reportBody.conversationRoute).toMatchObject({
    mode: "READ_AND_ANSWER",
    requestedReadTools: ["research.summary"],
    requestedWriteTools: [],
  });
  expect(reportBody.scope?.jobId).toBe(jobId);
  expect(reportBody.executionResult).toBeUndefined();
  expect(reportBody.researchReport?.objectiveKo).toBe(objective);
  expect(reportBody.researchReport?.experiments).toMatchObject({ persistedTrialCount: 1, evaluatedCount: 1 });
  expect(reportBody.researchReport?.validation?.statusKo).toBe("근거 부족");
  expect(reportBody.researchReport?.recommendationDecision).toMatchObject({
    kind: "NO_RECOMMENDATION",
    candidateRank: null,
  });
  expect(reportBody.facts?.find((fact) => fact.labelKo === "추천 상태")?.value).toMatch(/^추천 없음 —/);
  const persistedTrial = trialsBody.data?.trials?.[0] as { iteration?: number; passed?: boolean } | undefined;
  if (persistedTrial?.passed === false) {
    expect(reportBody.researchReport?.rejectedTrials).toEqual([
      expect.objectContaining({
        attempt: (persistedTrial.iteration ?? 0) + 1,
        rejectionReasonsKo: expect.arrayContaining([expect.any(String)]),
      }),
    ]);
  }
  expect(JSON.stringify({ providerResult, planBody, executeBody, completed, trialsBody, evidence, reportBody, reportLifecycleEvidence }))
    .not.toContain(apiKey);
});
