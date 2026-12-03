import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { expect, test } from "@playwright/test";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { getJobExecutionProfile } from "../../src/lib/rextora/strategySearch/jobExecutionProfile";
import { getSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { listSearchTrials } from "../../src/lib/rextora/strategySearch/jobStore";
import { candidateReviewToken } from "../../src/lib/rextora/strategySearch/candidateReviewIdentity";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

const spawnedServers = new Set<ChildProcess>();

async function stopSpawnedServer(server: ChildProcess): Promise<void> {
  if (server.exitCode !== null || server.signalCode !== null) return;
  server.kill("SIGTERM");
  await Promise.race([
    new Promise<void>((resolve) => server.once("exit", () => resolve())),
    new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
  ]);
  if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL");
}

test.afterEach(async () => {
  await Promise.all([...spawnedServers].map(stopSpawnedServer));
  spawnedServers.clear();
});

test("AI Desk follow-up inherits an actually completed Search and executes one approved bounded child", async ({ page }) => {
  test.setTimeout(180_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  const paperOrdersBefore = snapshotPaperOrderLedger(dataRoot);
  let freshServer: ChildProcess | null = null;
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const ownerUserId = ((await login.json()) as { data?: { user?: { userId?: string } } }).data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const form = createDefaultOperatorFormState();
  const endDate = new Date();
  endDate.setUTCDate(endDate.getUTCDate() - 14);
  const startDate = new Date(endDate);
  startDate.setUTCDate(startDate.getUTCDate() - 7);
  form.periodPreset = "custom";
  form.availableFromDate = startDate.toISOString().slice(0, 10);
  form.availableToDate = endDate.toISOString().slice(0, 10);
  form.depthProfile = "fast";
  form.qualificationProfile = "balanced";
  form.searchName = "[격리 E2E] 실제 완료 탐색 후속 연결";
  form.candidateBudgetOverride = "1";
  form.maxExperimentsOverride = "1";
  form.maxRuntimeMinutesOverride = "1";
  form.stressEnabled = false;
  form.jitterEnabled = false;
  const sourceObjective = "BTCUSDT 15분봉에서 저장된 비용 가정으로 1주 구간을 최대 1회 실험해 주세요.";
  const sourceBody = operatorFormToCreateBody(form);
  sourceBody.researchObjectiveKo = sourceObjective;
  const sourceCreate = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: sourceBody,
    headers: { "Idempotency-Key": `e2e-followup-source-${randomUUID()}` },
  });
  expect(sourceCreate.status(), await sourceCreate.text()).toBe(201);
  const sourceCreated = (await sourceCreate.json()) as { data?: { id?: string; ownerUserId?: string; status?: string } };
  const sourceJobId = sourceCreated.data?.id;
  expect(sourceJobId).toBeTruthy();
  expect(sourceCreated.data).toMatchObject({ ownerUserId, status: "queued" });

  const sourceStart = await page.request.post(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(sourceJobId!)}/start`,
  );
  expect(sourceStart.ok(), await sourceStart.text()).toBe(true);
  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(sourceJobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = (await response.json()) as { data?: { status?: string } };
    return body.data?.status ?? "missing";
  }, { timeout: 75_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const sourceJobResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(sourceJobId!)}`);
  expect(sourceJobResponse.ok()).toBe(true);
  const sourceJob = (await sourceJobResponse.json() as { data?: { ownerUserId?: string; status?: string; config?: { symbols?: string[]; timeframe?: string; evaluationWindows?: Array<{ fromOpenTime?: number; toOpenTime?: number }> } } }).data;
  expect(sourceJob).toMatchObject({ ownerUserId, status: "completed", config: { symbols: ["BTCUSDT"], timeframe: "15m" } });
  const searchRoot = path.join(dataRoot, "strategy-search");
  const sourceProfile = getJobExecutionProfile(sourceJobId!, { rootDir: searchRoot });
  const sourcePlan = getSearchPlan(sourceJobId!, { rootDir: searchRoot });
  expect(sourceProfile?.dataRef.source).toBe("binance_historical");
  expect(sourcePlan).toMatchObject({ maxExperiments: 1, candidateBudget: 1, maxRuntimeMs: 60_000 });
  const sourceEvidenceDir = path.join(searchRoot, "jobs", `${sourceJobId}.data-evidence`);
  const sourceEvidence = fs.readdirSync(sourceEvidenceDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(fs.readFileSync(path.join(sourceEvidenceDir, name), "utf8")) as {
      status?: string;
      source?: string;
      windows?: Array<{ candleCount?: number; candleSha256?: string }>;
    });
  expect(sourceEvidence.some((attempt) => attempt.status === "captured" && attempt.source === "binance_historical" &&
    attempt.windows?.some((window) => (window.candleCount ?? 0) > 0 && /^[a-f0-9]{64}$/i.test(window.candleSha256 ?? "")),
  )).toBe(true);

  const beforeFollowUp = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(beforeFollowUp.ok()).toBe(true);
  const beforeIds = ((await beforeFollowUp.json()) as { data?: Array<{ id?: string }> }).data
    ?.map((job) => job.id).filter((id): id is string => Boolean(id)).sort() ?? [];
  expect(beforeIds).toContain(sourceJobId);

  await page.goto(`/ai-desk?jobId=${encodeURIComponent(sourceJobId!)}`);
  await expect(page.getByTestId("dashboard-agent-workspace")).toBeVisible();
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const newConversation = workspace.getByTestId("agent-new-conversation");
  if (await newConversation.isEnabled()) {
    const previousSessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
    await newConversation.click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId")))
      .not.toBe(previousSessionId);
    await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  }
  const sessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
  expect(sessionId).toBeTruthy();
  const sessionSeed = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId,
      updatedAt: new Date(Date.now() + 500).toISOString(),
      entityMemory: { ...emptyEntityMemory(), jobId: sourceJobId, symbol: "BTCUSDT", timeframe: "15m" },
      workspace: { currentSearchJobId: sourceJobId },
    },
  });
  expect(sessionSeed.ok(), await sessionSeed.text()).toBe(true);
  await page.reload();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");

  const reportQuestion = "이 탐색 결과의 실제 평가 수와 검증 한계를 근거와 함께 설명해 주세요.";
  await workspace.getByTestId("agent-input-textarea").fill(reportQuestion);
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuestion,
  );
  await workspace.getByTestId("agent-input-send").click();
  const reportResponse = await reportResponsePromise;
  const reportText = await reportResponse.text();
  expect(reportResponse.ok(), reportText).toBe(true);
  await expect(workspace.getByTestId("agent-input-send")).toBeEnabled();
  const reportBody = JSON.parse(reportText) as {
    conversationRoute?: { mode?: string; requestedReadTools?: string[]; requestedWriteTools?: string[] };
    scope?: { jobId?: string | null };
    researchReport?: {
      objectiveKo?: string | null;
      experiments?: { persistedTrialCount?: number; evaluatedCount?: number | null };
      validation?: { statusKo?: string };
      costAssumptions?: { feeRate?: number; slippageRate?: number } | null;
      candidates?: Array<{ rank: number; reviewToken: string }>;
    } | null;
  };
  const sourceTrials = listSearchTrials(sourceJobId!, { rootDir: searchRoot });
  expect(reportBody.conversationRoute).toMatchObject({
    mode: "READ_AND_ANSWER",
    requestedReadTools: ["research.summary"],
    requestedWriteTools: [],
  });
  expect(reportBody.scope?.jobId).toBe(sourceJobId);
  expect(reportBody.researchReport?.objectiveKo).toBe(sourceObjective);
  expect(reportBody.researchReport?.experiments?.persistedTrialCount).toBe(sourceTrials.length);
  expect(reportBody.researchReport?.validation?.statusKo).toBeTruthy();

  await expect.poll(async () => {
    const response = await page.request.get(
      `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`,
    );
    if (!response.ok()) return null;
    const body = await response.json() as {
      session?: { conversationTurns?: Array<{ query?: string; response?: { scope?: { jobId?: string | null }; researchReport?: { objectiveKo?: string | null; experiments?: { persistedTrialCount?: number } } | null } | null }> };
    };
    const savedTurn = body.session?.conversationTurns?.find(
      (turn) => turn.query === reportQuestion,
    );
    return savedTurn ? {
      jobId: savedTurn.response?.scope?.jobId ?? null,
      objectiveKo: savedTurn.response?.researchReport?.objectiveKo ?? null,
      persistedTrialCount: savedTurn.response?.researchReport?.experiments?.persistedTrialCount ?? null,
    } : null;
  }, { timeout: 10_000, intervals: [100, 250, 500] }).toEqual({
    jobId: sourceJobId,
    objectiveKo: sourceObjective,
    persistedTrialCount: sourceTrials.length,
  });

  await page.reload();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const persistedReportTurn = workspace.locator('[data-testid="agent-message-turn"]')
    .filter({ hasText: reportQuestion })
    .last();
  const persistedReportCard = persistedReportTurn.getByTestId("agent-research-report-summary");
  await expect(persistedReportCard).toBeVisible();
  await expect(persistedReportCard.getByTestId("agent-research-report-open-results"))
    .toHaveAttribute("href", `/results?jobId=${sourceJobId}`);

  const firstPersistedCandidate = reportBody.researchReport?.candidates?.[0];
  if (firstPersistedCandidate) {
    await persistedReportCard.getByTestId("agent-research-report-details").locator("summary").click();
    const evidenceLink = persistedReportCard.getByTestId(
      `agent-research-candidate-evidence-${firstPersistedCandidate.rank}`,
    ).first();
    expect(firstPersistedCandidate).not.toHaveProperty("iteration");
    expect(firstPersistedCandidate.reviewToken).toMatch(/^cr1_[A-Za-z0-9_-]{43}$/);
    const evidenceHref = `/results?jobId=${encodeURIComponent(sourceJobId!)}&candidateReviewToken=${encodeURIComponent(firstPersistedCandidate.reviewToken)}`;
    const evidenceUrl = new URL(evidenceHref, origin);
    expect(evidenceUrl.pathname).toBe("/results");
    expect(evidenceUrl.searchParams.get("jobId")).toBe(sourceJobId);
    expect(evidenceUrl.searchParams.get("candidateReviewToken")).toBe(firstPersistedCandidate.reviewToken);
    expect(evidenceUrl.searchParams.has("candidateIteration")).toBe(false);
    const linkedTrial = sourceTrials.find((trial) =>
      candidateReviewToken(sourceJobId!, trial) === firstPersistedCandidate.reviewToken,
    );
    expect(linkedTrial).toBeTruthy();
    expect(linkedTrial?.paramsHash).toBeTruthy();
    expect(linkedTrial?.windowResults.length ?? 0).toBeGreaterThan(0);

    const candidateSummaryResponse = await page.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(sourceJobId!)}/results-summary`,
    );
    expect(candidateSummaryResponse.ok()).toBe(true);
    const candidateSummary = (await candidateSummaryResponse.json()) as {
      data?: {
        top10?: Array<{
          iteration: number;
          reviewToken: string;
          paramsHash: string;
          sourceResearchJobId: string;
          marketResults?: Array<{
            symbol: string;
            windowId: string | null;
            windowLabel: string | null;
          }>;
        }>;
        representatives?: Array<{
          iteration: number;
          reviewToken: string;
          paramsHash: string;
          sourceResearchJobId: string;
          marketResults?: Array<{
            symbol: string;
            windowId: string | null;
            windowLabel: string | null;
          }>;
        }>;
        backtestRecommendations?: Array<{
          iteration: number;
          reviewToken: string;
          paramsHash: string;
          sourceResearchJobId: string;
          marketResults?: Array<{
            symbol: string;
            windowId: string | null;
            windowLabel: string | null;
          }>;
        }>;
      };
    };
    const exactCandidate = [
      ...(candidateSummary.data?.top10 ?? []),
      ...(candidateSummary.data?.representatives ?? []),
      ...(candidateSummary.data?.backtestRecommendations ?? []),
    ].find((candidate) => candidate.reviewToken === firstPersistedCandidate.reviewToken);
    expect(exactCandidate).toMatchObject({
      iteration: linkedTrial?.iteration,
      paramsHash: linkedTrial?.paramsHash,
      sourceResearchJobId: sourceJobId,
    });
    expect(exactCandidate?.marketResults?.length ?? 0).toBe(linkedTrial?.windowResults.length);

    const costSection = persistedReportTurn.getByLabel("비용 가정");
    await expect(costSection).toBeVisible();
    expect(reportBody.researchReport?.costAssumptions?.feeRate)
      .toBe(sourceProfile?.baseCostConfig.feeRate);
    expect(reportBody.researchReport?.costAssumptions?.slippageRate)
      .toBe(sourceProfile?.baseCostConfig.slippageRate);
    const percentText = (value: number) => `${(value * 100).toFixed(2)}%`;
    await expect(costSection).toContainText(percentText(sourceProfile!.baseCostConfig.feeRate));
    await expect(costSection).toContainText(percentText(sourceProfile!.baseCostConfig.slippageRate));

    await expect(evidenceLink).toHaveAttribute("href", evidenceHref);
    await evidenceLink.click();
    await expect(page).toHaveURL(new RegExp(`/results\\?jobId=${sourceJobId}.*candidateReviewToken=${firstPersistedCandidate.reviewToken}`));
    const candidateDetail = page.getByTestId(`row-detail-${linkedTrial!.iteration}`);
    await expect(candidateDetail).toBeVisible();
    const marketDetails = candidateDetail.getByTestId(`candidate-market-results-${linkedTrial!.iteration}`);
    await expect(marketDetails).toBeVisible();
    const displayedWindowRows = marketDetails.locator("tbody tr");
    await expect(displayedWindowRows).toHaveCount(exactCandidate!.marketResults!.length);
    for (const [index, marketResult] of exactCandidate!.marketResults!.entries()) {
      await expect(displayedWindowRows.nth(index)).toContainText(marketResult.symbol);
      await expect(displayedWindowRows.nth(index)).toContainText(
        marketResult.windowLabel ?? marketResult.windowId ?? "구간 정보 없음",
      );
    }
  }

  const duplicateQuery = "같은 조건으로 탐색 계획을 이어서 준비해 주세요.";
  await workspace.getByTestId("agent-input-textarea").fill(duplicateQuery);
  const duplicateResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === duplicateQuery,
  );
  await workspace.getByTestId("agent-input-send").click();
  const duplicateResponse = await duplicateResponsePromise;
  const duplicateText = await duplicateResponse.text();
  expect(duplicateResponse.ok(), duplicateText).toBe(true);
  const duplicateBody = JSON.parse(duplicateText) as {
    conversationRoute?: { mode?: string; requestedReadTools?: string[]; requestedWriteTools?: string[]; requiresApproval?: boolean };
    researchReport?: { objectiveKo?: string | null; experiments?: { persistedTrialCount?: number } } | null;
    executionResult?: unknown;
    entityMemory?: { pendingProposedAction?: unknown; pendingPlan?: unknown };
  };
  expect(duplicateBody.conversationRoute).toMatchObject({
    mode: "READ_AND_ANSWER",
    requestedReadTools: ["research.summary"],
    requestedWriteTools: [],
    requiresApproval: false,
  });
  expect(duplicateBody.researchReport?.objectiveKo).toBe(sourceObjective);
  expect(duplicateBody.researchReport?.experiments?.persistedTrialCount).toBe(sourceTrials.length);
  expect(duplicateBody.executionResult).toBeUndefined();
  expect(duplicateBody.entityMemory?.pendingProposedAction ?? null).toBeNull();
  expect(duplicateBody.entityMemory?.pendingPlan ?? null).toBeNull();

  const afterDuplicate = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(afterDuplicate.ok()).toBe(true);
  const afterDuplicateIds = ((await afterDuplicate.json()) as { data?: Array<{ id?: string }> }).data
    ?.map((job) => job.id).filter((id): id is string => Boolean(id)).sort() ?? [];
  expect(afterDuplicateIds).toEqual(beforeIds);

  // A user-explicit retest remains available through the ordinary approval gate.
  const query = "같은 조건을 재검증하기 위해 다시 탐색 계획을 준비해 주세요.";
  await workspace.getByTestId("agent-input-textarea").fill(query);
  const planResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === query,
  );
  await workspace.getByTestId("agent-input-send").click();
  const planResponse = await planResponsePromise;
  const planText = await planResponse.text();
  expect(planResponse.ok(), planText).toBe(true);
  const planBody = JSON.parse(planText) as {
    conversationRoute?: { requestedWriteTools?: string[]; requiresApproval?: boolean };
    entityMemory?: { pendingProposedAction?: { parameters?: { planId?: string } } };
    plan?: { validationOk?: boolean; typedCommand?: { parameters?: { createBody?: Record<string, any> } } };
    executionResult?: unknown;
  };
  expect(planBody.conversationRoute?.requiresApproval).toBe(true);
  expect(planBody.conversationRoute?.requestedWriteTools).toEqual(["search.create", "search.start"]);
  expect(planBody.plan?.validationOk).toBe(true);
  expect(planBody.executionResult).toBeUndefined();
  const proposedBody = planBody.plan?.typedCommand?.parameters?.createBody;
  const proposedPlanId = planBody.entityMemory?.pendingProposedAction?.parameters?.planId;
  expect(proposedPlanId).toBeTruthy();
  expect(proposedBody).toMatchObject({
    symbols: sourceJob?.config?.symbols,
    timeframe: sourceJob?.config?.timeframe,
    evaluationWindows: sourceJob?.config?.evaluationWindows,
    dataRef: sourceProfile?.dataRef,
    baseCostConfig: sourceProfile?.baseCostConfig,
    passPolicy: sourceProfile?.passPolicy,
    costStressScenarios: sourceProfile?.costStressScenarios,
    jitterConfig: sourceProfile?.jitterConfig,
    operatorPlan: {
      candidateBudget: 1,
      maxExperiments: 1,
      maxRuntimeMs: 60_000,
    },
  });
  expect((proposedBody?.operatorPlan as Record<string, unknown> | undefined)?.searchName)
    .toBe(sourcePlan?.searchName);

  // The persisted V2 approval plan is the exact executable object. Verify its
  // create arguments match the customer-visible typed-command preview before
  // approval, so preview/execution drift cannot hide behind a successful run.
  const planRoot = path.join(dataRoot, "agent-plans-v2");
  const pendingPlan = fs.readdirSync(planRoot)
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      const ledger = JSON.parse(fs.readFileSync(path.join(planRoot, name), "utf8")) as {
        plans?: Array<{ planId?: string; status?: string; steps?: Array<{ toolId?: string; arguments?: Record<string, unknown> }> }>;
      };
      return ledger.plans ?? [];
    })
    .find((plan) => plan.planId === proposedPlanId);
  expect(pendingPlan?.status).toBe("awaiting_approval");
  const approvedCreateBody = pendingPlan?.steps?.find((step) => step.toolId === "search.create")
    ?.arguments?.createBody;
  expect(approvedCreateBody).toEqual(proposedBody);

  const afterPlan = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(afterPlan.ok()).toBe(true);
  const plannedIds = ((await afterPlan.json()) as { data?: Array<{ id?: string }> }).data
    ?.map((job) => job.id).filter((id): id is string => Boolean(id)).sort() ?? [];
  expect(plannedIds).toEqual(beforeIds);

  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  const executionResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const executionResponse = await executionResponsePromise;
  const executionText = await executionResponse.text();
  expect(executionResponse.ok(), executionText).toBe(true);
  const execution = JSON.parse(executionText) as {
    executionResult?: { executionStatus?: string; jobId?: string | null };
  };
  expect(execution.executionResult?.executionStatus).toBe("succeeded");
  const childJobId = execution.executionResult?.jobId;
  expect(childJobId).toBeTruthy();
  expect(childJobId).not.toBe(sourceJobId);

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(childJobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = (await response.json()) as { data?: { status?: string } };
    return body.data?.status ?? "missing";
  }, { timeout: 75_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const childJobResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(childJobId!)}`);
  expect(childJobResponse.ok()).toBe(true);
  const childJob = (await childJobResponse.json() as { data?: { id?: string; ownerUserId?: string; status?: string; config?: Record<string, unknown> } }).data;
  expect(childJob).toMatchObject({ id: childJobId, ownerUserId, status: "completed" });
  expect(childJob?.config).toMatchObject({
    symbols: sourceJob?.config?.symbols,
    timeframe: sourceJob?.config?.timeframe,
    evaluationWindows: sourceJob?.config?.evaluationWindows,
  });
  const childProfile = getJobExecutionProfile(childJobId!, { rootDir: searchRoot });
  const childPlan = getSearchPlan(childJobId!, { rootDir: searchRoot });
  expect(childProfile?.dataRef).toEqual(sourceProfile?.dataRef);
  expect(childProfile?.baseCostConfig).toEqual(sourceProfile?.baseCostConfig);
  expect(childProfile?.passPolicy).toEqual(sourceProfile?.passPolicy);
  expect(childProfile?.costStressScenarios).toEqual(sourceProfile?.costStressScenarios);
  expect(childProfile?.jitterConfig).toEqual(sourceProfile?.jitterConfig);
  expect(childPlan).toMatchObject({ maxExperiments: 1, candidateBudget: 1, maxRuntimeMs: 60_000 });
  expect(childPlan?.researchObjectiveKo).toContain(sourceObjective);
  const childEvidenceDir = path.join(searchRoot, "jobs", `${childJobId}.data-evidence`);
  const childEvidence = fs.readdirSync(childEvidenceDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(fs.readFileSync(path.join(childEvidenceDir, name), "utf8")) as {
      status?: string;
      source?: string;
      windows?: Array<{ candleCount?: number; candleSha256?: string }>;
    });
  expect(childEvidence.some((attempt) => attempt.status === "captured" && attempt.source === "binance_historical" &&
    attempt.windows?.some((window) => (window.candleCount ?? 0) > 0 && /^[a-f0-9]{64}$/i.test(window.candleSha256 ?? "")),
  )).toBe(true);

  // The follow-up report must bind to the child Search, not silently reuse the
  // source report that remains earlier in this same persisted conversation.
  await page.goto(`/ai-desk?jobId=${encodeURIComponent(childJobId!)}`);
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const childReportQuestion = "이 후속 탐색 결과의 실제 평가 수와 검증 한계를 근거와 함께 설명해 주세요.";
  await workspace.getByTestId("agent-input-textarea").fill(childReportQuestion);
  const childReportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === childReportQuestion,
  );
  await workspace.getByTestId("agent-input-send").click();
  const childReportResponse = await childReportResponsePromise;
  const childReportText = await childReportResponse.text();
  expect(childReportResponse.ok(), childReportText).toBe(true);
  const childReportBody = JSON.parse(childReportText) as {
    scope?: { jobId?: string | null };
    researchReport?: { objectiveKo?: string | null; experiments?: { persistedTrialCount?: number | null } } | null;
  };
  const childTrials = listSearchTrials(childJobId!, { rootDir: searchRoot });
  expect(childReportBody.scope?.jobId).toBe(childJobId);
  expect(childReportBody.researchReport?.objectiveKo).toContain(sourceObjective);
  expect(childReportBody.researchReport?.experiments?.persistedTrialCount).toBe(childTrials.length);

  await expect.poll(async () => {
    const response = await page.request.get(
      `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`,
    );
    if (!response.ok()) return null;
    const body = await response.json() as {
      session?: { conversationTurns?: Array<{ query?: string; response?: { scope?: { jobId?: string | null }; researchReport?: { objectiveKo?: string | null; experiments?: { persistedTrialCount?: number | null } } | null } | null }> };
    };
    const turns = body.session?.conversationTurns ?? [];
    const sourceTurn = turns.find((turn) => turn.query === reportQuestion);
    const childTurn = turns.find((turn) => turn.query === childReportQuestion);
    return {
      sourceJobId: sourceTurn?.response?.scope?.jobId ?? null,
      sourceObjective: sourceTurn?.response?.researchReport?.objectiveKo ?? null,
      childJobId: childTurn?.response?.scope?.jobId ?? null,
      childObjective: childTurn?.response?.researchReport?.objectiveKo ?? null,
      childTrialCount: childTurn?.response?.researchReport?.experiments?.persistedTrialCount ?? null,
    };
  }, { timeout: 10_000, intervals: [100, 250, 500] }).toEqual({
    sourceJobId,
    sourceObjective,
    childJobId,
    childObjective: expect.stringContaining(sourceObjective),
    childTrialCount: childTrials.length,
  });

  await page.reload();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const childReportTurn = workspace.locator('[data-testid="agent-message-turn"]')
    .filter({ hasText: childReportQuestion }).last();
  await expect(childReportTurn.getByTestId("agent-research-report-summary")).toBeVisible();
  await expect(childReportTurn.getByTestId("agent-research-report-open-results"))
    .toHaveAttribute("href", `/results?jobId=${childJobId}`);

  const afterExecution = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(afterExecution.ok()).toBe(true);
  const finalIds = ((await afterExecution.json()) as { data?: Array<{ id?: string }> }).data
    ?.map((job) => job.id).filter((id): id is string => Boolean(id)).sort() ?? [];
  expect(finalIds).toContain(childJobId);
  // The shared-store list endpoint is bounded, so its oldest visible row may
  // roll off when the child is added. Assert the actual new identity and that
  // no second job appeared, without requiring a truncated page to retain all
  // earlier rows.
  expect(finalIds.filter((id) => !beforeIds.includes(id))).toEqual([childJobId]);

  // Read the persisted child through a distinct Next process over the same
  // disposable store. Browser reload alone would not prove process recovery.
  const portProbe = createServer();
  await new Promise<void>((resolve, reject) => {
    portProbe.once("error", reject);
    portProbe.listen(0, "127.0.0.1", () => resolve());
  });
  const address = portProbe.address();
  if (!address || typeof address === "string") throw new Error("Could not reserve a fresh-process test port.");
  const freshPort = address.port;
  await new Promise<void>((resolve, reject) => portProbe.close((error) => error ? reject(error) : resolve()));
  const freshOrigin = `http://127.0.0.1:${freshPort}`;
  const nextBin = path.join(process.cwd(), "node_modules", "next", "dist", "bin", "next");
  const freshServerOutput: string[] = [];
  freshServer = spawn(process.execPath, [nextBin, "start", "-p", String(freshPort)], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: "production",
      OPENAI_API_KEY: "",
      GEMINI_API_KEY: "",
      GOOGLE_API_KEY: "",
      AGENT_V2_REASONING_ENABLED: "1",
      REXTORA_DATA_DIR: dataRoot,
      REXTORA_STRATEGIES_DIR: path.join(dataRoot, "strategies"),
      REXTORA_STRATEGY_SEARCH_DIR: path.join(dataRoot, "strategy-search"),
      REXTORA_ORPHAN_AUTO_RESUME_LIMIT: "0",
      REXTORA_E2E_DATA_ROOT_CLEANUP_TOKEN: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  spawnedServers.add(freshServer);
  freshServer.stdout?.on("data", (chunk: Buffer) => freshServerOutput.push(chunk.toString()));
  freshServer.stderr?.on("data", (chunk: Buffer) => freshServerOutput.push(chunk.toString()));
  let freshServerExited: string | null = null;
  freshServer.once("exit", (code, signal) => {
    freshServerExited = `code=${code ?? "null"}, signal=${signal ?? "null"}`;
  });
  await expect.poll(async () => {
    if (freshServerExited) return `exited ${freshServerExited}: ${freshServerOutput.join("").slice(-2000)}`;
    try {
      const response = await fetch(`${freshOrigin}/healthz`);
      return response.status;
    } catch {
      return 0;
    }
  }, { timeout: 30_000, intervals: [250, 500, 1000] }).toBe(200);

  await page.addInitScript((id) => {
    localStorage.setItem("rextora.agent.v2.sessionId", id);
  }, sessionId!);
  await page.goto(`${freshOrigin}/ai-desk?jobId=${encodeURIComponent(childJobId!)}`);
  const freshWorkspace = page.getByTestId("dashboard-agent-workspace");
  await expect(freshWorkspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const freshChildReport = freshWorkspace.locator('[data-testid="agent-message-turn"]')
    .filter({ hasText: childReportQuestion }).last();
  await expect(freshChildReport.getByTestId("agent-research-report-summary")).toBeVisible();
  await expect(freshChildReport.getByTestId("agent-research-report-open-results"))
    .toHaveAttribute("href", `/results?jobId=${childJobId}`);
  const freshChildJobResponse = await page.request.get(
    `${freshOrigin}/api/rextora/strategy-search/${encodeURIComponent(childJobId!)}`,
  );
  expect(freshChildJobResponse.ok()).toBe(true);
  const freshChildJobBody = await freshChildJobResponse.json() as {
    data?: {
      id?: string;
      ownerUserId?: string;
      status?: string;
      config?: { symbols?: string[]; timeframe?: string; evaluationWindows?: unknown[] };
    };
  };
  expect(freshChildJobBody.data).toMatchObject({
    id: childJobId,
    ownerUserId,
    status: "completed",
    config: {
      symbols: sourceJob?.config?.symbols,
      timeframe: sourceJob?.config?.timeframe,
      evaluationWindows: sourceJob?.config?.evaluationWindows,
    },
  });
  const freshChildReportResponse = await page.request.get(
    `${freshOrigin}/api/rextora/strategy-search/${encodeURIComponent(childJobId!)}/research-report`,
  );
  expect(freshChildReportResponse.ok()).toBe(true);
  const freshChildReportBody = await freshChildReportResponse.json() as {
    data?: {
      response?: {
        scope?: { jobId?: string };
        researchReport?: {
          objectiveKo?: string;
          experiments?: { persistedTrialCount?: number };
        };
      };
    };
  };
  expect(freshChildReportBody.data?.response?.scope?.jobId).toBe(childJobId);
  expect(freshChildReportBody.data?.response?.researchReport?.objectiveKo).toContain(sourceObjective);
  expect(freshChildReportBody.data?.response?.researchReport?.experiments?.persistedTrialCount)
    .toBe(childTrials.length);
  await stopSpawnedServer(freshServer);
  spawnedServers.delete(freshServer);
  freshServer = null;
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);
});
