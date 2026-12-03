import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { buildNewSearchPlan } from "../../src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { persistReasoningProposal } from "../../src/lib/rextora/agent/v2/orchestration/reasoningTaskBridge";
import { resolveOwnedAgentSessionId } from "../../src/lib/rextora/agent/v2/session/sessionPersistence";
import { handleResearchSummary } from "../../src/lib/rextora/agent/v2/tools/readHandlers";
import { projectCustomerResearchReport } from "../../src/lib/rextora/agent/v2/research/researchReport";
import {
  SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
  searchFamilyGatePassClaim,
  searchFamilyGatePassPrediction,
} from "../../src/lib/rextora/agent/v2/research/hypothesisOutcomeEvaluation";
import { readAgentEventLog } from "../../src/lib/rextora/agent/v2/events/eventStore";
import type { ProposedAction } from "../../src/lib/rextora/agent/proposedAction";
import type { ReasoningArtifact } from "../../src/lib/rextora/agent/v2/reasoning/reasoningTypes";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk approval executes one bounded research candidate and resumes without stale approval", async ({ page }) => {
  test.setTimeout(180_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  process.env.REXTORA_DATA_DIR = dataRoot;
  process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
  process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(dataRoot, "strategy-search");
  process.env.REXTORA_BACKTESTS_DIR = path.join(dataRoot, "backtests");
  process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(dataRoot, "paper-sessions");

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const objective = "[격리 E2E] BTCUSDT 15분봉, 최대 낙폭 12% 이하, 최소 거래 30회 이상으로 단일 후보를 탐색합니다.";
  const { draft, steps } = buildNewSearchPlan({
    symbol: "BTCUSDT",
    timeframe: "15m",
    researchObjectiveKo: objective,
    patternSpaceIds: ["order_block"],
  });
  const researchHypothesis = {
    titleKo: "오더블럭 내부 통과 후보 가설",
    hypothesisKo: searchFamilyGatePassClaim("오더블럭"),
    rationaleKo: "오더블럭 영역을 제한된 Search 실험으로 관찰한다는 사전 가정입니다.",
    testablePredictionKo: searchFamilyGatePassPrediction("오더블럭"),
    falsificationCriteriaKo: SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
    assumptionsKo: ["이 E2E 가설은 테스트 전용이며 생성 출처가 검증되지 않았습니다."],
    patternSpaceId: "order_block",
    status: "untested" as const,
  };
  const hypothesisSteps = steps.map((step) => step.toolId === "search.create"
    ? {
        ...step,
        arguments: {
          ...step.arguments,
          researchHypotheses: [researchHypothesis],
        },
      }
    : step);
  const createBody = draft.createBody as {
    operatorPlan: {
      candidateBudget: number;
      maxExperiments: number;
      stageBatchSize: number;
      maxRuntimeMs: number;
    };
    maxIterations: number;
  };
  expect(createBody.operatorPlan.candidateBudget).toBe(1);
  expect(createBody.operatorPlan.maxExperiments).toBe(1);
  expect(createBody.maxIterations).toBe(1);
  // Keep this acceptance run explicitly time-bounded; candidate caps come from intent parsing.
  createBody.operatorPlan.maxRuntimeMs = 60_000;

  const clientSessionId = `agent_${Math.random().toString(36).slice(2, 14)}`;
  const reasoningArtifact = {
    goal: objective,
    decision: "제한된 Search 실행을 승인 대기 상태로 준비합니다.",
    conclusionKo: "제한된 Search 실행을 승인 대기 상태로 준비합니다.",
    requestHash: null,
    requiresApproval: true,
    toolPlan: hypothesisSteps,
  } as unknown as ReasoningArtifact;
  const scopedSessionId = resolveOwnedAgentSessionId(clientSessionId, ownerUserId!);
  persistReasoningProposal(scopedSessionId, reasoningArtifact);
  const pendingAction: ProposedAction = {
    ...draft.proposedAction,
    actionId: reasoningArtifact.approvalId!,
    parameters: {
      ...draft.proposedAction.parameters,
      planId: reasoningArtifact.planId,
      requestHash: reasoningArtifact.requestHash,
      toolPlan: hypothesisSteps,
    },
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
  };
  const sessionPatch = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId: clientSessionId,
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
      entityMemory: {
        ...emptyEntityMemory(),
        pendingProposedAction: pendingAction,
        pinnedObjectiveKo: objective,
      },
      pendingApproval: pendingAction,
    },
  });
  expect(sessionPatch.ok(), await sessionPatch.text()).toBe(true);

  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
    key: "rextora.agent.v2.sessionId",
    value: clientSessionId,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/dashboard");
  await page.getByTestId("global-agent-fab").click();
  const drawer = page.getByTestId("global-agent-drawer");
  const approval = drawer.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  await expect(approval.getByTestId("agent-approval-title")).toHaveText(reasoningArtifact.conclusionKo);
  await expect(approval.getByTestId("agent-approval-policy")).toContainText("표시된 계획을 한 번 실행");
  const reviewedLimits = approval.getByTestId("agent-approval-plan-fields");
  await expect(reviewedLimits).toContainText("초기 후보 예산1개");
  await expect(reviewedLimits).toContainText("최대 실험 수1회");
  await expect(reviewedLimits).toContainText("최대 실행 시간1분");
  await expect(reviewedLimits).toContainText("초기 후보 예산이 최대 실험 수와 같아 추가 증액되지 않습니다.");
  await expect(reviewedLimits).toContainText("최대 실행 시간에 도달하거나 탐색 공간이 소진되면 종료됩니다.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const reviewedLimitsBox = await reviewedLimits.boundingBox();
  expect(reviewedLimitsBox).not.toBeNull();
  expect(reviewedLimitsBox!.x + reviewedLimitsBox!.width).toBeLessThanOrEqual(390);

  const agentResponse = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const firstTurnResponse = await agentResponse;
  expect(firstTurnResponse.ok(), await firstTurnResponse.text()).toBe(true);
  const firstTurn = await firstTurnResponse.json() as {
    executionResult?: { commandId?: string; jobId?: string | null; executionStatus?: string; alreadyExecuted?: boolean };
  };
  const jobId = firstTurn.executionResult?.jobId;
  expect(jobId).toBeTruthy();
  expect(firstTurn.executionResult?.commandId).toBe(`approval_receipt_${pendingAction.actionId}`);
  expect(firstTurn.executionResult?.alreadyExecuted).not.toBe(true);

  const turn = drawer.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn.getByTestId("agent-execution-result")).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { status?: string; ownerUserId?: string } };
    expect(body.data?.ownerUserId).toBe(ownerUserId);
    return body.data?.status ?? "missing";
  }, { timeout: 90_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const trialResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`);
  expect(trialResponse.ok()).toBe(true);
  const trialBody = await trialResponse.json() as {
    data?: {
      total?: number;
      trials?: Array<{
        passed?: boolean;
        windowResults?: Array<{ trades?: number; mdd?: number }>;
      }>;
    };
  };
  expect(trialBody.data?.total).toBe(1);
  expect(trialBody.data?.trials).toHaveLength(1);
  for (const trial of trialBody.data?.trials ?? []) {
    const violatesHardConstraint = (trial.windowResults ?? []).some((window) =>
      typeof window.trades !== "number" || window.trades < 30 ||
      typeof window.mdd !== "number" || window.mdd < -0.12,
    );
    if (violatesHardConstraint) expect(trial.passed).toBe(false);
    if (trial.passed) expect(violatesHardConstraint).toBe(false);
  }

  const completedJobResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
  );
  expect(completedJobResponse.ok()).toBe(true);
  const completedJob = await completedJobResponse.json() as {
    data?: { recentActivityEvents?: Array<{ at?: string; type?: string }> };
  };
  expect(completedJob.data?.recentActivityEvents?.length).toBeGreaterThan(0);
  expect(completedJob.data?.recentActivityEvents?.at(-1)?.at).toBeTruthy();

  const persistedLifecycle = readAgentEventLog(scopedSessionId);
  expect(persistedLifecycle.integrity).toEqual({ status: "complete", unreadableRecords: 0, truncated: false });
  const jobLifecycle = persistedLifecycle.events.filter((event) => event.entityId === jobId);
  const createdIndex = jobLifecycle.findIndex((event) => event.type === "search.created");
  const startedIndex = jobLifecycle.findIndex((event) => event.type === "search.started");
  const progressIndex = jobLifecycle.findIndex((event) =>
    event.type === "search.progress" && event.source === "engine_store",
  );
  const completedIndex = jobLifecycle.findIndex((event) => event.type === "search.completed");
  expect(createdIndex).toBeGreaterThanOrEqual(0);
  expect(startedIndex).toBeGreaterThan(createdIndex);
  expect(progressIndex).toBeGreaterThan(startedIndex);
  expect(completedIndex).toBeGreaterThan(progressIndex);
  expect(jobLifecycle[progressIndex]?.payload).toMatchObject({ status: "running" });
  expect(jobLifecycle[completedIndex]?.payload).toMatchObject({ status: "completed", progress: 1 });

  const completedDetail = completedJob as typeof completedJob & {
    data?: {
      completedAnalysisContext?: {
        passThresholds?: { maxMdd?: number | null; minTradeCount?: number | null };
      } | null;
    };
  };
  expect(completedDetail.data?.completedAnalysisContext?.passThresholds).toMatchObject({
    maxMdd: -0.12,
    minTradeCount: 30,
  });

  const evidenceDir = path.join(dataRoot, "strategy-search", "jobs", `${jobId}.data-evidence`);
  const evidenceFiles = fs.readdirSync(evidenceDir).filter((name) => name.endsWith(".json"));
  expect(evidenceFiles).toHaveLength(1);
  const dataEvidence = JSON.parse(
    fs.readFileSync(path.join(evidenceDir, evidenceFiles[0]!), "utf8"),
  ) as {
    status?: string;
    source?: string;
    windows?: Array<{
      symbol?: string;
      windowId?: string;
      candleCount?: number;
      candleSha256?: string;
      pagesFetched?: number | null;
    }>;
  };
  expect(dataEvidence).toMatchObject({ status: "captured", source: "binance_historical" });
  expect(dataEvidence.windows).toHaveLength(1);
  expect(dataEvidence.windows?.[0]).toMatchObject({ symbol: "BTCUSDT", windowId: "full" });
  expect(dataEvidence.windows?.[0]?.candleCount).toBeGreaterThan(0);
  expect(dataEvidence.windows?.[0]?.candleSha256).toMatch(/^[a-f0-9]{64}$/);
  expect(dataEvidence.windows?.[0]?.pagesFetched).toBeGreaterThan(0);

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
      objective?: { userObjectiveKo?: string | null };
      scope?: { symbols?: string[]; timeframe?: string };
      dataEvidence?: { status?: string };
      experiments?: { persistedTrialCount?: number };
      execution?: {
        candidateBudget?: number | null;
        maxExperiments?: number | null;
        maxRuntimeMs?: number | null;
        runtimeLimitStatus?: string;
        activeElapsedMs?: number | null;
        computeCostUsd?: null;
        computeCostStatus?: string;
      };
      validation?: { status?: string; checks?: { walkForward?: string; untouchedOutOfSample?: string } };
      recommendation?: { status?: string; candidateEvidenceRefs?: string[] };
      researchHypotheses?: Array<{
        titleKo?: string;
        patternSpaceId?: string;
        origin?: string;
        status?: string;
        searchEvaluatedCount?: number;
        searchSpaceStatus?: string;
        searchSpaceEvidence?: {
          coverage?: string;
          evaluatedTrialCount?: number | null;
          gatePassedTrialCount?: number | null;
        };
        outcomeEvaluation?: {
          status?: string;
          evaluatedTrialCount?: number | null;
          gatePassedTrialCount?: number | null;
          limitationKo?: string;
        };
      }>;
      settingProvenance?: {
        status?: string;
        explicitRequirements?: Array<{
          key?: string;
          requestedValueKo?: string;
          appliedValueKo?: string | null;
          status?: string;
        }>;
        knownDefaults?: Array<{ key?: string; status?: string }>;
        unresolvedRequirements?: string[];
        otherSettingsSource?: string;
      };
    };
  };
  expect(researchResult.report).toMatchObject({
    source: { jobId },
    objective: { userObjectiveKo: objective },
    scope: { symbols: ["BTCUSDT"], timeframe: "15m" },
    dataEvidence: { status: "captured" },
    experiments: { persistedTrialCount: 1 },
    execution: {
      candidateBudget: 1,
      maxExperiments: 1,
      maxRuntimeMs: 60_000,
      runtimeLimitStatus: "configured",
      computeCostUsd: null,
      computeCostStatus: "not_priced",
    },
    validation: {
      status: "INSUFFICIENT_EVIDENCE",
      checks: { walkForward: "not_proven", untouchedOutOfSample: "not_proven" },
    },
    recommendation: { status: "NO_RECOMMENDATION", candidateEvidenceRefs: [] },
  });
  expect(researchResult.report?.settingProvenance).toMatchObject({
    status: "partial",
    unresolvedRequirements: [],
    otherSettingsSource: "not_recorded",
  });
  const reportHypothesis = researchResult.report?.researchHypotheses?.[0];
  expect(researchResult.report?.researchHypotheses).toHaveLength(1);
  expect(reportHypothesis).toMatchObject({
    titleKo: researchHypothesis.titleKo,
    patternSpaceId: "order_block",
    status: "untested",
    searchEvaluatedCount: 1,
    searchSpaceStatus: "completed",
    searchSpaceEvidence: {
      coverage: "complete",
      evaluatedTrialCount: 1,
      gatePassedTrialCount: expect.any(Number),
    },
  });
  // The one-trial allocation was fully consumed. The saved experiment failed
  // its configured gates, so only the narrow count prediction is marked unmet.
  // This does not qualify a strategy or imply independent validation.
  expect(reportHypothesis?.outcomeEvaluation).toMatchObject({
    status: "prediction_not_met",
    evaluatedTrialCount: 1,
    gatePassedTrialCount: 0,
  });
  expect(projectCustomerResearchReport(researchResult.report as never)
    .researchHypotheses?.[0]?.searchSpaceStatusKo).toBe("완료");
  // This fixture bypasses AI provenance generation; it must remain unknown,
  // rather than being presented as a model or local-fallback hypothesis.
  expect(reportHypothesis).not.toHaveProperty("origin");
  const reportRequirements = researchResult.report?.settingProvenance?.explicitRequirements ?? [];
  expect(reportRequirements).toEqual(expect.arrayContaining([
    expect.objectContaining({
      key: "maxMdd",
      requestedValueKo: "12%",
      appliedValueKo: "12%",
      status: "applied",
    }),
    expect.objectContaining({
      key: "minTradeCount",
      requestedValueKo: "30회",
      appliedValueKo: "30회",
      status: "applied",
    }),
  ]));

  await page.reload();
  const reloadedResearchResult = await handleResearchSummary({ jobId }, {
    sessionId: null,
    userId: ownerUserId!,
    userRole: "ceo",
    approved: false,
    approvalId: null,
    lifecycleContext: null,
    entityMemory: null,
  }) as typeof researchResult;
  expect(reloadedResearchResult.report?.settingProvenance).toEqual(researchResult.report?.settingProvenance);
  await page.getByTestId("global-agent-fab").click();
  const resumedDrawer = page.getByTestId("global-agent-drawer");
  await expect(resumedDrawer.getByTestId("agent-approval-center-empty")).toHaveCount(0);
  const savedReport = resumedDrawer.getByTestId("agent-research-report-summary").last();
  await expect(savedReport).toBeVisible();
  await expect(savedReport).toContainText("실험 퍼널");
  await expect(savedReport).toContainText("검증 상태");
  await resumedDrawer.getByTestId("agent-details-toggle").click();
  const researchWorkspace = resumedDrawer.getByTestId("agent-details-panel");
  const reportRequest = researchWorkspace.getByTestId("agent-search-report-request");
  await expect(reportRequest).toBeVisible();
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "이 탐색 결과의 실험 수와 검증 한계를 설명해줘",
  );
  await reportRequest.click();
  const reportResponse = await reportResponsePromise;
  expect(reportResponse.ok(), await reportResponse.text()).toBe(true);
  const reportResponseBody = await reportResponse.json() as {
    scope?: { jobId?: string | null };
    researchReport?: { experiments?: { persistedTrialCount?: number; evaluatedCount?: number } | null } | null;
  };
  expect(reportResponseBody.scope?.jobId).toBe(jobId);
  expect(reportResponseBody.researchReport?.experiments).toMatchObject({
    persistedTrialCount: 1,
    evaluatedCount: 1,
  });
  const reportDetails = savedReport.getByTestId("agent-research-report-details");
  await reportDetails.locator("summary").click();
  const reportBody = savedReport.getByTestId("agent-research-report-body");
  // Customer-facing sanitization localizes the BTCUSDT ticker to "비트코인";
  // assert the actual objective constraints and localized report scope.
  await expect(reportBody).toContainText("비트코인 · 15분봉");
  await expect(reportBody).toContainText("최대 낙폭 12% 이하, 최소 거래 30회 이상");
  const executionResources = reportBody.getByTestId("agent-research-report-execution");
  await expect(executionResources).toContainText("후보 예산1개");
  await expect(executionResources).toContainText("최대 실험 수1회");
  await expect(executionResources).toContainText("최대 실행 시간1분");
  await expect(executionResources).toContainText("실제 활성 실행 시간");
  await expect(reportBody.getByTestId("agent-research-report-compute-cost"))
    .toContainText("0원이라는 뜻이 아닙니다");
  await expect(reportBody.getByTestId("agent-research-report-input-data"))
    .toContainText("전체 평가 입력의 저장 증거가 확인되었습니다");
  const settingProvenance = reportBody.getByTestId("agent-research-report-setting-provenance");
  await expect(settingProvenance).toContainText("12%");
  const drawdownRequirement = settingProvenance.getByRole("listitem")
    .filter({ hasText: "최대 낙폭" });
  await expect(drawdownRequirement).toContainText("요청 12%");
  await expect(drawdownRequirement).toContainText("적용 확인 · 12%");
  await expect(drawdownRequirement).not.toContainText("요청값 적용 확인 안 됨");
  const tradeCountRequirement = settingProvenance.getByRole("listitem")
    .filter({ hasText: "최소 거래 수" });
  await expect(tradeCountRequirement).toContainText("요청 30회");
  await expect(tradeCountRequirement).toContainText("적용 확인 · 30회");
  await expect(tradeCountRequirement).not.toContainText("요청값 적용 확인 안 됨");
  const reloadedHypothesisLinks = reportBody.getByTestId("agent-research-report-hypothesis-links");
  await expect(reloadedHypothesisLinks).toContainText(researchHypothesis.titleKo);
  await expect(reloadedHypothesisLinks).toContainText("저장 실험 직접 귀속 1개");
  await expect(reloadedHypothesisLinks).toContainText("완료");
  await expect(reloadedHypothesisLinks).toContainText("자연어 가설과 인과 설명은 미검증 상태입니다");
  await expect(reloadedHypothesisLinks).toContainText("생성 경로가 저장되어 있지 않습니다");
  const hypothesisOutcome = reportHypothesis?.outcomeEvaluation;
  expect(hypothesisOutcome?.status).toBe("prediction_not_met");
  await expect(reloadedHypothesisLinks.getByTestId("agent-research-hypothesis-outcome"))
    .toContainText("탐색 내부 예측 기준 · 미충족");
  await expect(reloadedHypothesisLinks.getByTestId("agent-research-hypothesis-outcome"))
    .toContainText(hypothesisOutcome!.explanationKo);
  const restoredExecutionResult = resumedDrawer.getByTestId("agent-execution-result").last();
  await expect(restoredExecutionResult).toBeVisible();
  await expect(restoredExecutionResult).toContainText("탐색 작업을 시작했습니다");

  const walkForwardQuery = "예약된 워크포워드 검증을 시작해줘";
  const walkForwardResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === walkForwardQuery,
  );
  await resumedDrawer.getByTestId("agent-input-textarea").fill(walkForwardQuery);
  await resumedDrawer.getByTestId("agent-input-send").click();
  const walkForwardResponse = await walkForwardResponsePromise;
  expect(walkForwardResponse.ok(), await walkForwardResponse.text()).toBe(true);
  const walkForwardBody = await walkForwardResponse.json() as {
    facts?: Array<{ labelKo: string; value: string }>;
    proposedAction?: unknown;
    executionResult?: unknown;
  };
  expect(walkForwardBody.facts).toContainEqual(
    expect.objectContaining({ labelKo: "선택 탐색 실행 상태", value: "완료" }),
  );
  expect(walkForwardBody.facts).toContainEqual(
    expect.objectContaining({ labelKo: "워크포워드 프로토콜", value: "예약된 프로토콜 없음" }),
  );
  expect(walkForwardBody.proposedAction).toBeNull();
  expect(walkForwardBody.executionResult).toBeUndefined();

  const jobsBeforeFollowUpResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(jobsBeforeFollowUpResponse.ok()).toBe(true);
  const jobsBeforeFollowUp = await jobsBeforeFollowUpResponse.json() as {
    data?: Array<{ id?: string }>;
  };
  expect(Array.isArray(jobsBeforeFollowUp.data)).toBe(true);
  const jobIdsBeforeFollowUp = (jobsBeforeFollowUp.data ?? []).map((job) => job.id);

  const followUpQuery = "같은 조건으로 15분봉 탐색 계획을 준비하되 최대 낙폭은 8% 이하로 조정하고 후보 최대 1개, 최대 1회 실험, 최대 1분으로 제한해 주세요.";
  const followUpResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === followUpQuery,
  );
  await resumedDrawer.getByTestId("agent-input-textarea").fill(followUpQuery);
  await resumedDrawer.getByTestId("agent-input-send").click();
  const followUpResponse = await followUpResponsePromise;
  expect(followUpResponse.ok(), await followUpResponse.text()).toBe(true);
  const followUpBody = await followUpResponse.json() as {
    intentType?: string;
    conversationRoute?: { mode?: string; answerIntent?: string; requestedWriteTools?: string[]; requiresApproval?: boolean };
    proposedAction?: {
      requiresApproval?: boolean;
      parameters?: { typedCommandId?: string };
    } | null;
    plan?: {
      validationOk?: boolean;
      typedCommand?: {
        commandId?: string;
        parameters?: {
          createBody?: {
            symbols?: string[];
            timeframe?: string;
            passPolicy?: { thresholds?: { maxMdd?: number; minTradeCount?: number } };
            operatorPlan?: { candidateBudget?: number; maxExperiments?: number; maxRuntimeMs?: number };
          };
        };
      } | null;
    } | null;
    executionResult?: unknown;
  };
  expect(followUpBody.proposedAction?.requiresApproval).toBe(true);
  expect(followUpBody.plan?.validationOk).toBe(true);
  expect(followUpBody.executionResult).toBeUndefined();
  const followUpTools = followUpBody.conversationRoute?.requestedWriteTools ?? [];
  expect(followUpTools, JSON.stringify({
    intentType: followUpBody.intentType,
    conversationRoute: followUpBody.conversationRoute,
    plan: followUpBody.plan,
    proposedAction: followUpBody.proposedAction,
  })).toEqual(["search.create", "search.start"]);
  expect(followUpTools).not.toContain("search.cancel");
  expect(followUpBody.proposedAction?.parameters?.typedCommandId)
    .toBe(followUpBody.plan?.typedCommand?.commandId);
  expect(followUpBody.plan?.typedCommand?.parameters?.createBody).toMatchObject({
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    passPolicy: { thresholds: { maxMdd: -0.08, minTradeCount: 30 } },
    operatorPlan: { candidateBudget: 1, maxExperiments: 1, maxRuntimeMs: 60_000 },
  });
  const jobsAfterFollowUpResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(jobsAfterFollowUpResponse.ok()).toBe(true);
  const jobsAfterFollowUp = await jobsAfterFollowUpResponse.json() as {
    data?: Array<{ id?: string }>;
  };
  expect(Array.isArray(jobsAfterFollowUp.data)).toBe(true);
  expect((jobsAfterFollowUp.data ?? []).map((job) => job.id)).toEqual(jobIdsBeforeFollowUp);

  const followUpApproval = drawer.getByTestId("agent-approval-center");
  await expect(followUpApproval).toBeVisible();
  await expect(followUpApproval.getByTestId("agent-approval-plan-fields")).toContainText("최대 실험 수1회");
  const followUpExecutionResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST",
  );
  await followUpApproval.getByTestId("agent-approval-approve").click();
  const followUpExecutionResponse = await followUpExecutionResponsePromise;
  expect(followUpExecutionResponse.ok(), await followUpExecutionResponse.text()).toBe(true);
  const followUpExecution = await followUpExecutionResponse.json() as {
    executionResult?: { jobId?: string | null; commandId?: string; alreadyExecuted?: boolean };
  };
  const followUpJobId = followUpExecution.executionResult?.jobId;
  expect(followUpJobId).toBeTruthy();
  expect(followUpJobId).not.toBe(jobId);
  expect(followUpExecution.executionResult?.alreadyExecuted).not.toBe(true);
  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(followUpJobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { status?: string; ownerUserId?: string } };
    expect(body.data?.ownerUserId).toBe(ownerUserId);
    return body.data?.status ?? "missing";
  }, { timeout: 90_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const followUpTrialsResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(followUpJobId!)}/trials`);
  expect(followUpTrialsResponse.ok(), await followUpTrialsResponse.text()).toBe(true);
  const followUpTrials = await followUpTrialsResponse.json() as {
    data?: { total?: number; trials?: unknown[] };
  };
  expect(followUpTrials.data?.total).toBe(1);
  expect(followUpTrials.data?.trials).toHaveLength(1);
});
