import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { getSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { getJobExecutionProfile } from "../../src/lib/rextora/strategySearch/jobExecutionProfile";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

async function searchJobIds(page: Page, origin: string): Promise<string[]> {
  const response = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(response.ok()).toBe(true);
  const body = await response.json() as { data?: Array<{ id?: string }> };
  return (body.data ?? []).flatMap((job) => job.id ? [job.id] : []);
}

test("AI Desk hypotheses remain family-attributed through an approved two-trial Search and report", async ({ page }) => {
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
  const before = await searchJobIds(page, origin);

  const settingsResponse = await page.request.get(`${origin}/api/rextora/settings/ai-providers`);
  expect(settingsResponse.ok()).toBe(true);
  const settings = await settingsResponse.json() as {
    openai?: { configured?: boolean };
    gemini?: { configured?: boolean };
    runtime?: { provider?: string };
    toolPlanExecutionAvailable?: boolean;
  };
  expect(settings).toMatchObject({
    openai: { configured: false },
    gemini: { configured: false },
    runtime: { provider: "local" },
    toolPlanExecutionAvailable: true,
  });

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const objective = "BTCUSDT 15분봉에서 EMA trend-following과 RSI pullback 전략을 비교하고 최대 낙폭 12% 이하, 최소 거래 30회 이상인 후보를 최대 2개 탐색하고 최대 2회 실험, 실행시간 60초로 제한해 주세요. 수수료율 0.04%, 슬리피지율 0.02%를 적용하고 실행 전 승인을 기다리세요.";
  await input.fill(objective);
  await workspace.getByTestId("agent-input-send").click();
  await expect(workspace.getByTestId("agent-input-send")).toBeEnabled();

  const turn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn.getByTestId("agent-provider-fallback-notice")).toContainText(
    "외부 모델이 작성한 응답이 아닌 로컬 처리 결과",
  );
  const hypotheses = turn.getByTestId("agent-research-hypotheses");
  await expect(hypotheses).toBeVisible();
  await expect(turn.getByTestId("agent-research-hypothesis-origin")).toHaveAttribute("data-origin", "local");
  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  const approvalFields = approval.getByTestId("agent-approval-plan-fields");
  await expect(approvalFields).toContainText("초기 후보 예산");
  await expect(approvalFields).toContainText("2개");
  await expect(approvalFields).toContainText("최대 실험 수");
  await expect(approvalFields).toContainText("2회");
  await expect(approvalFields).toContainText("초기 후보 예산이 최대 실험 수와 같아 추가 증액되지 않습니다.");
  expect(await searchJobIds(page, origin)).toEqual(before);

  // The conversation turn and the shared approval center are separate
  // projections. Verify the owner-scoped session store agrees before approval.
  const sessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
  expect(sessionId).toBeTruthy();
  const sessionResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`,
  );
  expect(sessionResponse.ok(), await sessionResponse.text()).toBe(true);
  const sessionBody = await sessionResponse.json() as {
    session?: {
      pendingApproval?: { actionId?: string } | null;
      entityMemory?: { pendingProposedAction?: { actionId?: string } | null } | null;
      workspace?: { pendingApprovals?: Array<{ actionId?: string }> };
    };
  };
  const persistedApprovalId = sessionBody.session?.pendingApproval?.actionId;
  expect(persistedApprovalId).toBeTruthy();
  expect(sessionBody.session?.entityMemory?.pendingProposedAction?.actionId).toBe(persistedApprovalId);
  expect(sessionBody.session?.workspace?.pendingApprovals).toEqual([
    expect.objectContaining({ actionId: persistedApprovalId }),
  ]);

  const executionResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const executionResponse = await executionResponsePromise;
  expect(executionResponse.ok(), await executionResponse.text()).toBe(true);
  const execution = await executionResponse.json() as {
    executionResult?: { jobId?: string | null; executionStatus?: string };
  };
  const jobId = execution.executionResult?.jobId;
  expect(jobId).toBeTruthy();
  const planStore = { rootDir: path.join(dataRoot, "strategy-search") };
  const plan = getSearchPlan(jobId!, planStore);
  const executionProfile = getJobExecutionProfile(jobId!, planStore);
  expect(executionProfile?.costStressScenarios.length).toBeGreaterThan(0);
  expect(executionProfile?.jitterConfig).toMatchObject({ enabled: true, sampleCount: 2 });
  expect(plan?.researchObjectiveKo).toBe(objective);
  expect(plan?.candidateBudget).toBe(2);
  expect(plan?.maxExperiments).toBe(2);
  expect(plan?.researchHypotheses?.length).toBeGreaterThan(1);
  expect(plan?.researchHypotheses?.every((hypothesis) =>
    hypothesis.origin === "local_fallback" &&
    hypothesis.patternSpaceId &&
    plan.spaces.some((space) => space.id === hypothesis.patternSpaceId),
  )).toBe(true);
  const plannedFamilyIds = plan!.spaces.map((space) => space.id);
  expect(plannedFamilyIds.length).toBeGreaterThan(1);
  expect(plan?.researchHypotheses?.map((hypothesis) => hypothesis.patternSpaceId))
    .toEqual(plannedFamilyIds);
  expect(plan?.settingSourceSnapshot).toEqual(expect.arrayContaining([
    expect.objectContaining({
      key: "patterns",
      identifiers: plannedFamilyIds,
      source: "schema",
    }),
  ]));

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { status?: string; initialCandidateBudget?: number } };
    expect(body.data?.initialCandidateBudget).toBe(2);
    return body.data?.status ?? "missing";
  }, { timeout: 90_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const trialDir = path.join(dataRoot, "strategy-search", "trials", jobId!);
  const trialFiles = fs.readdirSync(trialDir).filter((name) => /^\d{8}\.json$/.test(name)).sort();
  expect(trialFiles).toHaveLength(2);
  const persistedTrials = trialFiles.map((name) =>
    JSON.parse(fs.readFileSync(path.join(trialDir, name), "utf8")) as {
      jobId?: string;
      searchSpaceId?: string;
      paramsHash?: string;
      passed?: boolean;
      costStressResults?: Array<{ scenarioId?: string; passed?: boolean }>;
      jitterResults?: Array<{ sampleIndex?: number; paramsHash?: string; passed?: boolean }>;
    },
  );
  expect(persistedTrials.every((trial) => trial.jobId === jobId)).toBe(true);
  expect(persistedTrials.map((trial) => trial.searchSpaceId)).toEqual(plannedFamilyIds);
  expect(persistedTrials.every((trial) => /^[a-f0-9]{12,64}$/i.test(trial.paramsHash ?? ""))).toBe(true);
  for (const trial of persistedTrials) {
    expect(trial.costStressResults).toHaveLength(executionProfile!.costStressScenarios.length);
    expect(trial.costStressResults?.every((result) =>
      typeof result.scenarioId === "string" && typeof result.passed === "boolean",
    )).toBe(true);
    expect(trial.jitterResults).toHaveLength(executionProfile!.jitterConfig.sampleCount);
    expect(trial.jitterResults?.every((sample) =>
      Number.isInteger(sample.sampleIndex) &&
      typeof sample.paramsHash === "string" &&
      sample.paramsHash !== trial.paramsHash &&
      typeof sample.passed === "boolean",
    )).toBe(true);
  }

  const finalPlan = getSearchPlan(jobId!, planStore);
  expect(finalPlan?.spaces.map((space) => space.status)).toEqual(plannedFamilyIds.map(() => "completed"));
  expect(finalPlan?.spaces.map((space) => [space.budgetAllocated, space.budgetSpent]))
    .toEqual(plannedFamilyIds.map(() => [1, 1]));

  const reportQuestion = "방금 완료된 탐색의 가설별 평가 수, 내부 통과 수와 판정 한계를 알려줘.";
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuestion,
  );
  await input.fill(reportQuestion);
  await workspace.getByTestId("agent-input-send").click();
  const reportResponse = await reportResponsePromise;
  expect(reportResponse.ok(), await reportResponse.text()).toBe(true);
  const reportBody = await reportResponse.json() as {
    conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
    scope?: { jobId?: string | null };
    researchReport?: {
      experiments?: { persistedTrialCount?: number; evaluatedCount?: number };
      researchHypotheses?: Array<{
        patternSpaceLabelKo?: string;
        origin?: string;
        status?: string;
        searchSpaceEvidence?: { coverage?: string; evaluatedTrialCount?: number | null; gatePassedTrialCount?: number | null };
        outcomeEvaluation?: { status?: string; evaluatedTrialCount?: number | null; gatePassedTrialCount?: number | null };
      }>;
      recommendationDecision?: { kind?: string };
      validation?: { checks?: { searchCostStress?: string; searchParameterJitter?: string } };
      candidates?: Array<{
        rank?: number;
        metrics?: { totalReturn?: number | null; mdd?: number | null };
        costStressEvidence?: { scenarioCount?: number; passedScenarioCount?: number };
        parameterSensitivityEvidence?: { sampleCount?: number; passedSampleCount?: number };
      }>;
      rejectedTrials?: Array<{
        attempt?: number;
        costStressEvidence?: { scenarioCount?: number; passedScenarioCount?: number };
        parameterSensitivityEvidence?: { sampleCount?: number; passedSampleCount?: number };
      }>;
    } | null;
  };
  expect(reportBody.scope?.jobId).toBe(jobId);
  expect(reportBody.conversationRoute?.requestedReadTools).toContain("research.summary");
  expect(reportBody.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
  expect(reportBody.researchReport?.experiments).toMatchObject({ persistedTrialCount: 2, evaluatedCount: 2 });
  expect(reportBody.researchReport?.recommendationDecision?.kind).toBe("NO_RECOMMENDATION");
  const reportChecks = reportBody.researchReport?.validation?.checks;
  expect(reportChecks?.searchCostStress).not.toBe("not_run");
  expect(reportChecks?.searchParameterJitter).not.toBe("not_run");
  const reportedValidationRows = [
    ...(reportBody.researchReport?.candidates ?? []),
    ...(reportBody.researchReport?.rejectedTrials ?? []),
  ];
  expect(reportedValidationRows.some((row) =>
    row.costStressEvidence?.scenarioCount === executionProfile!.costStressScenarios.length,
  )).toBe(true);
  expect(reportedValidationRows.some((row) =>
    row.parameterSensitivityEvidence?.sampleCount === executionProfile!.jitterConfig.sampleCount,
  )).toBe(true);
  expect(reportBody.researchReport?.researchHypotheses).toHaveLength(plannedFamilyIds.length);
  for (const familyId of plannedFamilyIds) {
    const familyLabel = plan?.spaces.find((space) => space.id === familyId)?.labelKo;
    expect(familyLabel).toBeTruthy();
    const familyTrials = persistedTrials.filter((trial) => trial.searchSpaceId === familyId);
    const hypothesis = reportBody.researchReport?.researchHypotheses?.find((item) => item.patternSpaceLabelKo === familyLabel);
    expect(hypothesis).toMatchObject({
      origin: "local_fallback",
      status: "untested",
      searchSpaceEvidence: {
        coverage: "complete",
        evaluatedTrialCount: familyTrials.length,
        gatePassedTrialCount: familyTrials.filter((trial) => trial.passed).length,
      },
      outcomeEvaluation: {
        evaluatedTrialCount: familyTrials.length,
        gatePassedTrialCount: familyTrials.filter((trial) => trial.passed).length,
      },
    });
    if (familyTrials.every((trial) => trial.passed === false)) {
      expect(hypothesis?.outcomeEvaluation?.status).not.toBe("prediction_met");
    }
  }

  const reportTurn = workspace.locator('[data-testid="agent-message-turn"]')
    .filter({ hasText: reportQuestion })
    .last();
  const reportCard = reportTurn.getByTestId("agent-research-report-summary");
  await expect(reportCard).toBeVisible();
  await expect(reportCard).toContainText("저장된 탐색 보고서");
  await reportCard.getByTestId("agent-research-report-details").locator("summary").click();
  const reportDetails = reportCard.getByTestId("agent-research-report-body");
  await expect(reportDetails).toBeVisible();
  await expect(reportDetails.getByTestId("agent-research-report-hypothesis-link"))
    .toHaveCount(plannedFamilyIds.length);
  await expect(reportDetails.getByText("저장 실험 기록 2개", { exact: false })).toBeVisible();
  await expect(reportDetails.getByText(/^검증 결과 ·/)).toBeVisible();
  await expect(reportDetails.getByTestId("agent-research-validation-caveat")).toBeVisible();
  await expect(reportCard).toContainText("추천 없음");
  const realCandidateCount = reportBody.researchReport?.candidates?.length ?? 0;
  const candidateComparison = reportDetails.getByTestId("agent-research-candidate-comparison");
  if (realCandidateCount > 1) {
    await expect(candidateComparison).toBeVisible();
    await expect(candidateComparison.getByRole("table").getByRole("columnheader"))
      .toHaveCount(realCandidateCount + 1);
  } else {
    await expect(candidateComparison).toHaveCount(0);
  }

  await page.reload();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const reloadedReportTurn = workspace.locator('[data-testid="agent-message-turn"]')
    .filter({ hasText: reportQuestion })
    .last();
  await expect(reloadedReportTurn.getByTestId("agent-research-report-summary")).toBeVisible();
  await expect(reloadedReportTurn.getByTestId("agent-research-report-summary")).toContainText("추천 없음");

  const paperBeforeResponse = await page.request.get(`${origin}/api/rextora/paper/session`);
  expect(paperBeforeResponse.ok()).toBe(true);
  const paperBefore = await paperBeforeResponse.json() as {
    data?: { sessions?: Array<{ id?: string; status?: string; exchangeCalled?: boolean }>; active?: { id?: string } | null };
  };
  const paperStateBefore = {
    sessions: (paperBefore.data?.sessions ?? []).map((session) => ({
      id: session.id,
      status: session.status,
      exchangeCalled: session.exchangeCalled,
    })),
    activeId: paperBefore.data?.active?.id ?? null,
  };
  const paperOrdersBefore = snapshotPaperOrderLedger(dataRoot);
  const unavailableCandidateQuestion = "후보 1 모의매매 계획 준비해줘";
  const unavailableCandidateResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === unavailableCandidateQuestion,
  );
  await input.fill(unavailableCandidateQuestion);
  await workspace.getByTestId("agent-input-send").click();
  const unavailableCandidateResponse = await unavailableCandidateResponsePromise;
  expect(unavailableCandidateResponse.ok(), await unavailableCandidateResponse.text()).toBe(true);
  const unavailableCandidateBody = await unavailableCandidateResponse.json() as {
    safetyBlocked?: boolean;
    recommendedActionKo?: string;
    conversationRoute?: { mode?: string; requestedWriteTools?: string[]; requiresApproval?: boolean };
    scope?: { strategyId?: string | null; runId?: string | null; jobId?: string | null };
    plan?: unknown;
    proposedAction?: unknown;
    executionResult?: unknown;
  };
  expect(unavailableCandidateBody.safetyBlocked).toBe(true);
  expect(unavailableCandidateBody.conversationRoute).toMatchObject({
    mode: "DIRECT_ANSWER",
    requestedWriteTools: [],
    requiresApproval: false,
  });
  expect(unavailableCandidateBody.scope).toMatchObject({ strategyId: null, runId: null, jobId: null });
  expect(unavailableCandidateBody.plan ?? null).toBeNull();
  expect(unavailableCandidateBody.proposedAction ?? null).toBeNull();
  expect(unavailableCandidateBody.executionResult).toBeUndefined();
  expect(unavailableCandidateBody.recommendedActionKo).toContain("모의매매 준비를 보류");
  expect(unavailableCandidateBody.recommendedActionKo).not.toContain("승인");
  const blockedTurn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(blockedTurn).toContainText("모의매매 준비를 보류");
  await expect(blockedTurn).not.toContainText("모의매매 화면을 열고 승인하세요");
  const paperAfterResponse = await page.request.get(`${origin}/api/rextora/paper/session`);
  expect(paperAfterResponse.ok()).toBe(true);
  const paperAfter = await paperAfterResponse.json() as typeof paperBefore;
  expect({
    sessions: (paperAfter.data?.sessions ?? []).map((session) => ({
      id: session.id,
      status: session.status,
      exchangeCalled: session.exchangeCalled,
    })),
    activeId: paperAfter.data?.active?.id ?? null,
  }).toEqual(paperStateBefore);
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);
});
