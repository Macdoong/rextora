import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { resolveOwnedAgentSessionId } from "../../src/lib/rextora/agent/v2/session/sessionPersistence";
import { getJobExecutionProfile } from "../../src/lib/rextora/strategySearch/jobExecutionProfile";
import { getSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

type Trial = {
  jobId?: string;
  iteration?: number;
  candidateId?: string;
  paramsHash?: string;
  passed?: boolean;
  stressPassed?: boolean;
  jitterPassed?: boolean;
  windowResults?: Array<{ symbol?: string; windowId?: string }>;
};

type Candidate = {
  rank?: number;
  iteration?: number;
  candidateId?: string;
  paramsHash?: string;
  finalRecommendable?: boolean;
};

async function readJobIds(page: import("@playwright/test").Page, origin: string) {
  const response = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(response.ok(), await response.text()).toBe(true);
  const payload = await response.json() as { data?: Array<{ id?: string }> };
  return (payload.data ?? []).flatMap((job) => job.id ? [job.id] : []);
}

async function readBacktestRuns(page: import("@playwright/test").Page, origin: string) {
  const response = await page.request.get(`${origin}/api/rextora/backtest/run?limit=100`);
  expect(response.ok(), await response.text()).toBe(true);
  const payload = await response.json() as { data?: Array<{ id?: string }> };
  return (payload.data ?? []).flatMap((run) => run.id ? [run.id] : []).sort();
}

test("customer objective uses persisted eligibility for the approved Search→Backtest→report chain", async ({ page }) => {
  test.setTimeout(720_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  expect(process.env.REXTORA_E2E_LOCAL_APPROVAL).toBe("1");

  const origin = "http://127.0.0.1:3100";
  const paperLedgerBefore = snapshotPaperOrderLedger(dataRoot);
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const providerSettings = await page.request.get(`${origin}/api/rextora/settings/ai-providers`);
  expect(providerSettings.ok(), await providerSettings.text()).toBe(true);
  const providers = await providerSettings.json() as {
    openai?: { configured?: boolean };
    gemini?: { configured?: boolean };
    runtime?: { provider?: string };
  };
  expect(providers.openai?.configured).toBe(false);
  expect(providers.gemini?.configured).toBe(false);
  expect(providers.runtime?.provider).toBe("local");

  const jobIdsBefore = await readJobIds(page, origin);
  const backtestRunIdsBefore = await readBacktestRuns(page, origin);
  const sessionClientId = `agent_objective_candidate_chain_${Date.now()}`;
  await page.addInitScript((sessionId) => {
    localStorage.setItem("rextora.agent.v2.sessionId", sessionId);
  }, sessionClientId);
  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const input = workspace.getByTestId("agent-input-textarea");

  const objective =
    "실제 Binance 과거 캔들로 BTCUSDT 15분봉 전략 탐색을 해주세요. 후보는 최대 20개, 총 실험은 최대 20회, 실행 시간은 최대 5분으로 제한해 주세요. 기본 검증 기준과 비용 가정은 그대로 사용하고, 승인 전에는 탐색을 생성하거나 시작하지 마세요.";
  await input.fill(objective);
  const objectiveResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === objective,
  );
  await workspace.getByTestId("agent-input-send").click();
  const objectiveResponse = await objectiveResponsePromise;
  const objectiveText = await objectiveResponse.text();
  expect(objectiveResponse.ok(), objectiveText).toBe(true);
  const objectiveBody = JSON.parse(objectiveText) as {
    conversationalAnswer?: string;
    proposedAction?: { requiresApproval?: boolean } | null;
    executionResult?: unknown;
  };
  expect(objectiveBody.proposedAction?.requiresApproval).toBe(true);
  expect(objectiveBody.executionResult).toBeUndefined();
  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  const approvalPlan = approval.getByTestId("agent-approval-plan-fields");
  await expect(approvalPlan).toContainText("비트코인");
  await expect(approvalPlan).toContainText("15분봉");
  await expect(approvalPlan).toContainText("최대 20");
  await expect(approvalPlan).toContainText("5분");
  expect(await readJobIds(page, origin)).toEqual(jobIdsBefore);
  expect(await readBacktestRuns(page, origin)).toEqual(backtestRunIdsBefore);

  const approvalResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const approvalResponse = await approvalResponsePromise;
  const approvalText = await approvalResponse.text();
  expect(approvalResponse.ok(), approvalText).toBe(true);
  const executionBody = JSON.parse(approvalText) as {
    executionResult?: { executionStatus?: string; jobId?: string | null };
  };
  expect(executionBody.executionResult?.executionStatus).toBe("succeeded");
  const jobId = executionBody.executionResult?.jobId;
  expect(jobId).toBeTruthy();
  expect((await readJobIds(page, origin)).sort()).toEqual([...jobIdsBefore, jobId].sort());

  const searchRoot = path.join(dataRoot, "strategy-search");
  const executionProfile = getJobExecutionProfile(jobId!, { rootDir: searchRoot });
  expect(executionProfile).toBeTruthy();
  const plan = getSearchPlan(jobId!, { rootDir: searchRoot });
  expect(plan).toMatchObject({
    researchObjectiveKo: objective,
    candidateBudget: expect.any(Number),
    maxExperiments: expect.any(Number),
    maxRuntimeMs: expect.any(Number),
  });
  expect(plan!.candidateBudget).toBeLessThanOrEqual(20);
  expect(plan!.maxExperiments).toBeLessThanOrEqual(20);
  expect(plan!.maxRuntimeMs!).toBeLessThanOrEqual(5 * 60_000);
  expect(plan!.maxRuntimeMs!).toBeGreaterThan(0);

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const payload = await response.json() as { data?: { status?: string } };
    return payload.data?.status ?? "missing";
  }, { timeout: 360_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const jobResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
  expect(jobResponse.ok(), await jobResponse.text()).toBe(true);
  const jobEnvelope = await jobResponse.json() as {
    data?: {
      id?: string;
      ownerUserId?: string;
      status?: string;
      config?: { symbols?: string[]; timeframe?: string };
      heldOutValidationReserved?: boolean;
    };
  };
  const job = jobEnvelope.data;
  expect(job).toMatchObject({
    id: jobId,
    ownerUserId,
    status: "completed",
    config: { symbols: ["BTCUSDT"], timeframe: "15m" },
  });

  const trialsResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`);
  expect(trialsResponse.ok(), await trialsResponse.text()).toBe(true);
  const trialsEnvelope = await trialsResponse.json() as { data?: { trials?: Trial[] } };
  const trials = trialsEnvelope.data?.trials ?? [];
  expect(trials.length).toBeGreaterThan(0);
  expect(trials.length).toBeLessThanOrEqual(20);
  // The public trial list is intentionally a customer-safe projection and omits jobId;
  // prove that identity from the persisted canonical trial records below.
  expect(trials.every((trial) => Number.isSafeInteger(trial.iteration))).toBe(true);
  expect(trials.every((trial) => /^[a-f0-9]{12,64}$/i.test(trial.paramsHash ?? ""))).toBe(true);

  const trialDir = path.join(searchRoot, "trials", jobId!);
  const trialFiles = fs.readdirSync(trialDir).filter((name) => /^\d{8}\.json$/.test(name));
  expect(trialFiles.length).toBe(trials.length);
  const persistedTrials = trialFiles.map((name) => JSON.parse(
    fs.readFileSync(path.join(trialDir, name), "utf8"),
  ) as Trial);
  expect(persistedTrials.every((trial) => trial.jobId === jobId && Number.isSafeInteger(trial.iteration))).toBe(true);
  for (const trial of trials) {
    expect(persistedTrials).toEqual(expect.arrayContaining([
      expect.objectContaining({
        jobId,
        iteration: trial.iteration,
        candidateId: trial.candidateId,
        paramsHash: trial.paramsHash,
        passed: trial.passed,
      }),
    ]));
  }

  const dataEvidenceDir = path.join(searchRoot, "jobs", `${jobId}.data-evidence`);
  expect(fs.existsSync(dataEvidenceDir)).toBe(true);
  const dataEvidence = fs.readdirSync(dataEvidenceDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(fs.readFileSync(path.join(dataEvidenceDir, name), "utf8")) as {
      source?: string;
      status?: string;
      windows?: Array<{
        symbol?: string;
        timeframe?: string;
        candleCount?: number;
        candleSha256?: string;
      }>;
    });
  const capturedWindows = dataEvidence.flatMap((item) =>
    item.source === "binance_historical" && item.status === "captured"
      ? item.windows ?? []
      : [],
  );
  expect(capturedWindows.length).toBeGreaterThan(0);
  expect(capturedWindows.every((window) =>
    window.symbol === "BTCUSDT" && window.timeframe === "15m" &&
    (window.candleCount ?? 0) > 0 && /^[a-f0-9]{64}$/i.test(window.candleSha256 ?? ""),
  )).toBe(true);

  const summaryResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/results-summary`);
  expect(summaryResponse.ok(), await summaryResponse.text()).toBe(true);
  const summaryEnvelope = await summaryResponse.json() as {
    data?: {
      jobId?: string;
      counts?: { evaluatedStrategies?: number };
      top10?: Candidate[];
    };
  };
  expect(summaryEnvelope.data?.jobId).toBe(jobId);
  expect(summaryEnvelope.data?.counts?.evaluatedStrategies).toBe(trials.length);
  const eligibleCandidate = summaryEnvelope.data?.top10?.find((candidate) => candidate.finalRecommendable === true) ?? null;
  if (eligibleCandidate) {
    expect(eligibleCandidate.rank).toEqual(expect.any(Number));
    const linkedTrial = persistedTrials.find((trial) =>
      trial.jobId === jobId && trial.iteration === eligibleCandidate.iteration &&
      trial.candidateId === eligibleCandidate.candidateId && trial.paramsHash === eligibleCandidate.paramsHash,
    );
    expect(linkedTrial).toMatchObject({ passed: true, stressPassed: true, jitterPassed: true });
  } else {
    expect(summaryEnvelope.data?.top10?.some((candidate) => candidate.finalRecommendable === true)).toBe(false);
  }

  const runsBeforeCandidateAction = await readBacktestRuns(page, origin);
  const reportQuery = "방금 완료한 실제 탐색의 결과와 추천 여부를 저장된 근거로 설명해 주세요.";
  await input.fill(reportQuery);
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuery,
  );
  await workspace.getByTestId("agent-input-send").click();
  const reportResponse = await reportResponsePromise;
  const reportText = await reportResponse.text();
  expect(reportResponse.ok(), reportText).toBe(true);
  const reportBody = JSON.parse(reportText) as {
    scope?: { jobId?: string | null };
    conversationRoute?: { requestedWriteTools?: string[] };
    researchReport?: {
      recommendationDecision?: { kind?: string; candidateRank?: number | null };
      candidateReviewPolicy?: { eligibleCandidateCount?: number };
      candidates?: Array<{ rank?: number; paramsHash?: string; statusKo?: string }>;
    } | null;
    proposedAction?: unknown;
    executionResult?: unknown;
  };
  expect(reportBody.scope?.jobId).toBe(jobId);
  expect(reportBody.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
  expect(reportBody.proposedAction ?? null).toBeNull();
  expect(reportBody.executionResult).toBeUndefined();

  let finalRunId: string | null = null;
  let promotedStrategyId: string | null = null;
  if (!eligibleCandidate) {
    expect(reportBody.researchReport?.recommendationDecision).toMatchObject({
      kind: "NO_RECOMMENDATION",
      candidateRank: null,
    });
    expect(reportBody.researchReport?.candidateReviewPolicy?.eligibleCandidateCount).toBe(0);
    expect(await readBacktestRuns(page, origin)).toEqual(runsBeforeCandidateAction);
    const validationResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/held-out-validation`);
    expect(validationResponse.ok(), await validationResponse.text()).toBe(true);
    const validation = await validationResponse.json() as { data?: { result?: unknown } };
    expect(validation.data?.result).toBeNull();
  } else {
    const candidateRank = eligibleCandidate.rank!;
    const candidateQuery = `후보 ${candidateRank}번 백테스트 계획 준비해줘`;
    await input.fill(candidateQuery);
    const candidatePlanResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === candidateQuery,
    );
    await workspace.getByTestId("agent-input-send").click();
    const candidatePlanResponse = await candidatePlanResponsePromise;
    const candidatePlanText = await candidatePlanResponse.text();
    expect(candidatePlanResponse.ok(), candidatePlanText).toBe(true);
    const candidatePlan = JSON.parse(candidatePlanText) as {
      proposedAction?: {
        requiresApproval?: boolean;
        parameters?: { toolPlan?: Array<{ toolId?: string; requiresApproval?: boolean; arguments?: Record<string, unknown> }> };
      } | null;
      executionResult?: unknown;
    };
    expect(candidatePlan.proposedAction?.requiresApproval).toBe(true);
    expect(candidatePlan.proposedAction?.parameters?.toolPlan?.map((step) => step.toolId)).toEqual([
      "results.promote",
      "backtest.run",
    ]);
    expect(candidatePlan.proposedAction?.parameters?.toolPlan?.every((step) => step.requiresApproval === true)).toBe(true);
    expect(candidatePlan.proposedAction?.parameters?.toolPlan?.[0]?.arguments).toMatchObject({
      jobId,
      candidateRank,
      expectedIteration: eligibleCandidate.iteration,
      expectedParamsHash: eligibleCandidate.paramsHash,
      requireQualified: true,
    });
    expect(candidatePlan.executionResult).toBeUndefined();
    const candidateApproval = workspace.getByTestId("agent-approval-center").last();
    await expect(candidateApproval).toBeVisible();
    const candidateApprovalResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === "진행해",
    );
    await candidateApproval.getByTestId("agent-approval-approve").click();
    const candidateApprovalResponse = await candidateApprovalResponsePromise;
    const candidateApprovalText = await candidateApprovalResponse.text();
    expect(candidateApprovalResponse.ok(), candidateApprovalText).toBe(true);
    const backtestExecution = JSON.parse(candidateApprovalText) as {
      executionResult?: { executionStatus?: string; runId?: string | null };
      entityMemory?: { strategyId?: string | null };
    };
    expect(backtestExecution.executionResult?.executionStatus).toBe("succeeded");
    finalRunId = backtestExecution.executionResult?.runId ?? null;
    promotedStrategyId = backtestExecution.entityMemory?.strategyId ?? null;
    expect(finalRunId).toBeTruthy();
    expect(promotedStrategyId).toBeTruthy();

    const promotedPath = path.join(dataRoot, "strategies", `${promotedStrategyId}.json`);
    const promoted = JSON.parse(fs.readFileSync(promotedPath, "utf8")) as {
      id?: string;
      ownerUserId?: string;
      strategyHash?: string;
      paramsHash?: string;
      sourceParamsHash?: string;
      executionProvenance?: { sourceResearchJobId?: string; sourceIteration?: number; candidateParamsHash?: string };
      liveActive?: boolean;
      liveEligible?: boolean;
    };
    expect(promoted).toMatchObject({
      id: promotedStrategyId,
      ownerUserId,
      sourceParamsHash: eligibleCandidate.paramsHash,
      executionProvenance: {
        sourceResearchJobId: jobId,
        sourceIteration: eligibleCandidate.iteration,
        candidateParamsHash: eligibleCandidate.paramsHash,
      },
      liveActive: false,
      liveEligible: false,
    });
    expect(promoted.strategyHash).toMatch(/^[a-f0-9]{64}$/);

    const savedRunResponse = await page.request.get(`${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(finalRunId!)}`);
    expect(savedRunResponse.ok(), await savedRunResponse.text()).toBe(true);
    const savedRunEnvelope = await savedRunResponse.json() as {
      data?: {
        id?: string;
        ownerUserId?: string;
        strategyId?: string;
        sourceType?: string;
        sourceParamsHash?: string;
        report?: { dataSource?: string; symbols?: string[]; timeframe?: string; candleCount?: number; actualFirstCandleTime?: string | null; actualLastCandleTime?: string | null };
        config?: { feeRate?: number; slippageRate?: number; fundingRate?: number; applyFunding?: boolean; applySpread?: boolean; spreadRate?: number };
      };
    };
    expect(savedRunEnvelope.data).toMatchObject({
      id: finalRunId,
      ownerUserId,
      strategyId: promotedStrategyId,
      sourceType: "user_backtest_run",
      sourceParamsHash: eligibleCandidate.paramsHash,
      report: { dataSource: "binance", symbols: ["BTCUSDT"], timeframe: "15m" },
    });
    expect(savedRunEnvelope.data?.report?.candleCount).toBeGreaterThan(0);
    expect(savedRunEnvelope.data?.report?.actualFirstCandleTime).toBeTruthy();
    expect(savedRunEnvelope.data?.report?.actualLastCandleTime).toBeTruthy();
    expect(savedRunEnvelope.data?.config).toMatchObject(executionProfile!.baseCostConfig);

    const heldOutResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/held-out-validation`);
    expect(heldOutResponse.ok(), await heldOutResponse.text()).toBe(true);
    const heldOut = await heldOutResponse.json() as {
      data?: { reservation?: { windows?: Array<{ id?: string }> }; result?: { candidate?: { iteration?: number; paramsHash?: string }; holdoutEvidence?: Array<{ candleCount?: number; candleSha256?: string }> } | null };
    };
    if (job?.heldOutValidationReserved && heldOut.data?.reservation?.windows?.length) {
      const validationQuery = `후보 ${candidateRank}번의 예약된 독립 검증을 진행해줘`;
      await input.fill(validationQuery);
      const validationPlanResponsePromise = page.waitForResponse((response) =>
        response.url().endsWith("/api/rextora/agent") &&
        response.request().method() === "POST" &&
        response.request().postDataJSON()?.query === validationQuery,
      );
      await workspace.getByTestId("agent-input-send").click();
      const validationPlanResponse = await validationPlanResponsePromise;
      const validationPlanText = await validationPlanResponse.text();
      expect(validationPlanResponse.ok(), validationPlanText).toBe(true);
      const validationPlan = JSON.parse(validationPlanText) as {
        proposedAction?: { requiresApproval?: boolean; parameters?: { toolPlan?: Array<{ toolId?: string; requiresApproval?: boolean; arguments?: Record<string, unknown> }> } } | null;
        executionResult?: unknown;
      };
      expect(validationPlan.proposedAction?.requiresApproval).toBe(true);
      expect(validationPlan.proposedAction?.parameters?.toolPlan?.map((step) => step.toolId)).toContain("research.validate_candidate");
      expect(validationPlan.proposedAction?.parameters?.toolPlan?.every((step) => step.requiresApproval === true)).toBe(true);
      expect(validationPlan.executionResult).toBeUndefined();
      const validationApproval = workspace.getByTestId("agent-approval-center").last();
      await expect(validationApproval).toBeVisible();
      const validationApprovePromise = page.waitForResponse((response) =>
        response.url().endsWith("/api/rextora/agent") &&
        response.request().method() === "POST" &&
        response.request().postDataJSON()?.query === "진행해",
      );
      await validationApproval.getByTestId("agent-approval-approve").click();
      const validationApproveResponse = await validationApprovePromise;
      const validationApproveText = await validationApproveResponse.text();
      expect(validationApproveResponse.ok(), validationApproveText).toBe(true);
      expect((JSON.parse(validationApproveText) as { executionResult?: { executionStatus?: string } }).executionResult?.executionStatus).toBe("succeeded");

      const completedHeldOutResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/held-out-validation`);
      expect(completedHeldOutResponse.ok(), await completedHeldOutResponse.text()).toBe(true);
      const completedHeldOut = await completedHeldOutResponse.json() as typeof heldOut;
      expect(completedHeldOut.data?.result?.candidate).toMatchObject({
        iteration: eligibleCandidate.iteration,
        paramsHash: eligibleCandidate.paramsHash,
      });
      expect(completedHeldOut.data?.result?.holdoutEvidence?.length).toBe(heldOut.data.reservation.windows.length);
      expect(completedHeldOut.data?.result?.holdoutEvidence?.every((evidence) =>
        (evidence.candleCount ?? 0) > 0 && /^[a-f0-9]{64}$/i.test(evidence.candleSha256 ?? ""),
      )).toBe(true);
    } else {
      expect(heldOut.data?.result ?? null).toBeNull();
    }
  }

  const reportPersistResponse = await page.request.post(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/research-report`,
    { data: { sessionId: sessionClientId }, headers: { Origin: origin } },
  );
  const reportPersistText = await reportPersistResponse.text();
  expect(reportPersistResponse.ok(), reportPersistText).toBe(true);
  const reportPersistBody = JSON.parse(reportPersistText) as { data?: { jobId?: string; persisted?: boolean; appended?: boolean; sessionId?: string } };
  expect(reportPersistBody.data).toMatchObject({ jobId, persisted: true, appended: true });
  expect(reportPersistBody.data?.sessionId).toBeUndefined();

  const persistedSessionResponse = await page.request.get(`${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionClientId)}`);
  expect(persistedSessionResponse.ok(), await persistedSessionResponse.text()).toBe(true);
  const persistedSession = await persistedSessionResponse.json() as {
    session?: {
      sessionId?: string;
      conversationTurns?: Array<{
        response?: { scope?: { jobId?: string }; researchReport?: { recommendationDecision?: { kind?: string }; linkedBacktests?: Array<{ backtestRunId?: string }> } };
      }>;
    };
  };
  const canonicalSessionId = persistedSession.session?.sessionId;
  expect(canonicalSessionId).toBe(resolveOwnedAgentSessionId(sessionClientId, ownerUserId!));
  const finalReportTurn = persistedSession.session?.conversationTurns?.find((turn) =>
    turn.response?.scope?.jobId === jobId && turn.response.researchReport,
  );
  expect(finalReportTurn?.response?.scope?.jobId).toBe(jobId);
  expect(finalReportTurn?.response?.researchReport?.linkedBacktests?.some((backtest) => backtest.backtestRunId === finalRunId)).toBe(Boolean(finalRunId));

  await page.reload();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const persistedReportCard = workspace.getByTestId("agent-research-report-summary").last();
  await expect(persistedReportCard).toBeVisible();
  if (!eligibleCandidate) await expect(persistedReportCard).toContainText("추천 없음");
  await persistedReportCard.getByTestId("agent-research-report-details").locator("summary").click();
  const persistedReportDetails = workspace.getByTestId("agent-research-report-body").last();
  await expect(persistedReportDetails).toBeVisible();
  if (finalRunId) await expect(persistedReportDetails.getByTestId("agent-research-report-backtests")).toContainText(finalRunId);

  const followUpQuery = "이 탐색에서 다음에 확인할 증거를 설명해 주세요. 새 탐색은 생성하거나 시작하지 마세요.";
  await input.fill(followUpQuery);
  const followUpResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === followUpQuery,
  );
  await workspace.getByTestId("agent-input-send").click();
  const followUpResponse = await followUpResponsePromise;
  const followUpText = await followUpResponse.text();
  expect(followUpResponse.ok(), followUpText).toBe(true);
  const followUpBody = JSON.parse(followUpText) as {
    scope?: { jobId?: string | null };
    conversationRoute?: { requestedWriteTools?: string[] };
    proposedAction?: unknown;
    executionResult?: unknown;
  };
  expect(followUpBody.scope?.jobId).toBe(jobId);
  expect(followUpBody.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
  expect(followUpBody.proposedAction ?? null).toBeNull();
  expect(followUpBody.executionResult).toBeUndefined();
  expect(await readBacktestRuns(page, origin)).toEqual(finalRunId
    ? [...backtestRunIdsBefore, finalRunId].sort()
    : backtestRunIdsBefore);
  const paperLedgerAfter = snapshotPaperOrderLedger(dataRoot);
  expect(paperLedgerAfter).toEqual(paperLedgerBefore);

  const acceptanceEvidence = {
    artifactKind: "isolated-acceptance-evidence-not-customer-research",
    jobId,
    ownerUserId,
    timeframe: "15m",
    source: "actual Binance historical BTCUSDT candles",
    persistedTrialCount: persistedTrials.length,
    finalRecommendableCandidateFound: Boolean(eligibleCandidate),
    eligibleCandidate: eligibleCandidate ? {
      rank: eligibleCandidate.rank,
      iteration: eligibleCandidate.iteration,
      candidateId: eligibleCandidate.candidateId,
      paramsHash: eligibleCandidate.paramsHash,
    } : null,
    finalBacktestRunId: finalRunId,
    promotedStrategyId,
    reportRecommendationKind: reportBody.researchReport?.recommendationDecision?.kind ?? null,
    paperLedgerUnchanged: JSON.stringify(paperLedgerAfter) === JSON.stringify(paperLedgerBefore),
  };
  const acceptanceEvidencePath = path.join(
    process.cwd(),
    "tmp",
    "codex-master-run",
    "acceptance-evidence",
    jobId!,
    "agent-objective-candidate-backtest-chain.json",
  );
  fs.mkdirSync(path.dirname(acceptanceEvidencePath), { recursive: true });
  fs.writeFileSync(acceptanceEvidencePath, JSON.stringify(acceptanceEvidence, null, 2), { mode: 0o600 });
  await test.info().attach("agent-objective-candidate-backtest-chain.json", {
    body: Buffer.from(JSON.stringify(acceptanceEvidence, null, 2)),
    contentType: "application/json",
  });
});
