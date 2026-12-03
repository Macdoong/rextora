import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { buildNewSearchPlan } from "../../src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { sanitizePrimaryUserText } from "../../src/lib/rextora/agent/v2/reasoning/userVisibleSanitizer";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

test("two isolated reserved periods are evaluated after search through canonical Backtest and remain non-recommendable", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  const paperOrdersBefore = snapshotPaperOrderLedger(dataRoot);
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const start = Date.UTC(2026, 7, 1, 0, 0);
  const searchEnd = Date.UTC(2026, 7, 30, 23, 45);
  const holdoutStart = Date.UTC(2026, 7, 31, 0, 0);
  const secondHoldoutStart = Date.UTC(2026, 8, 1, 0, 0);
  const holdoutEnd = Date.UTC(2026, 8, 1, 23, 45);
  const { draft } = buildNewSearchPlan({
    symbol: "BTCUSDT",
    timeframe: "15m",
    researchObjectiveKo: "격리 E2E 검증: 단일 후보 실행과 별도 예약 구간의 데이터 경계만 확인합니다. 고객 추천을 만들지 않습니다.",
  });
  const body = draft.createBody as Record<string, any>;
  body.searchVersion = "heldout-e2e-v1";
  body.seed = 17;
  body.maxIterations = 1;
  body.evaluationWindows = [{ id: "bounded-training", label: "격리 학습 구간", fromOpenTime: start, toOpenTime: searchEnd, requiredForPass: true }];
  body.heldOutValidationWindows = [
    { fromOpenTime: holdoutStart, toOpenTime: Date.UTC(2026, 7, 31, 23, 45) },
    { fromOpenTime: secondHoldoutStart, toOpenTime: holdoutEnd },
  ];
  body.dataRef = { source: "binance_historical", availableFrom: start, availableTo: holdoutEnd };
  body.passPolicy.thresholds = { minTradeCount: 0, minTotalReturn: -1, maxMdd: -1, minWinRate: null };
  body.operatorPlan.candidateBudget = 1;
  body.operatorPlan.maxExperiments = 1;
  body.operatorPlan.stageBatchSize = 1;
  body.operatorPlan.maxRuntimeMs = 60_000;
  body.operatorPlan.searchName = "[격리 E2E] 독립 검증 경계 확인";

  const create = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: body,
    headers: { "Idempotency-Key": `e2e-heldout-validation-${randomUUID()}` },
  });
  expect(create.status(), await create.text()).toBe(201);
  const created = await create.json() as { data?: { id?: string; heldOutValidationReserved?: boolean } };
  const jobId = created.data?.id;
  expect(jobId).toBeTruthy();
  expect(created.data?.heldOutValidationReserved).toBe(true);
  const startResponse = await page.request.post(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/start`);
  expect(startResponse.ok(), await startResponse.text()).toBe(true);

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const payload = await response.json() as { data?: { status?: string } };
    return payload.data?.status ?? "missing";
  }, { timeout: 90_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const detailResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
  const detailEnvelope = await detailResponse.json() as { data?: any };
  const before = detailEnvelope.data;
  expect(before?.heldOutValidationReserved).toBe(true);
  const candidates = (before?.rankingGroups ?? [])
    .map((group: any) => group.bestPassedCandidate)
    .filter((candidate: any) => candidate?.passed === true);
  expect(candidates.length, "the bounded fixture needs an actual persisted qualified candidate").toBeGreaterThan(0);
  const selectedCandidate = candidates[0] as {
    iteration?: number;
    paramsHash?: string;
    passed?: boolean;
  };
  expect(selectedCandidate).toMatchObject({
    iteration: expect.any(Number),
    paramsHash: expect.stringMatching(/^[a-f0-9]{12,64}$/i),
    passed: true,
  });
  const stateResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/held-out-validation`);
  expect(stateResponse.ok()).toBe(true);
  const state = await stateResponse.json() as { data?: { reservation?: { fromUtc?: string; windows?: Array<{ id: string }> }; result?: unknown } };
  expect(state.data?.reservation?.fromUtc).toBe(new Date(holdoutStart).toISOString());
  expect(state.data?.reservation?.windows?.map((window) => window.id)).toEqual([
    "heldout-validation-1", "heldout-validation-2",
  ]);
  expect(state.data?.result).toBeNull();

  await page.goto(`/strategy-search?jobId=${encodeURIComponent(jobId!)}`);
  const panel = page.getByTestId("ss-heldout-panel");
  await expect(panel).toBeVisible({ timeout: 20_000 });
  await expect(panel).toContainText("검색 점수와 분리된 추가 검증");
  await expect(panel).toContainText("추천이나 Paper/Live 승인으로 간주되지 않습니다");
  await expect(panel).toContainText("독립 검증 구간 1");
  await expect(panel).toContainText("독립 검증 구간 2");
  // Exercise the customer-first approval path against the same isolated
  // completed Search. The AI action must resolve the visible candidate rank
  // back to the canonical persisted candidate before invoking validation.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/dashboard?jobId=${encodeURIComponent(jobId!)}`);
  await page.getByTestId("global-agent-fab").click();
  const validationDrawer = page.getByTestId("global-agent-drawer");
  const validationDrawerBounds = await validationDrawer.boundingBox();
  expect(validationDrawerBounds).toBeTruthy();
  expect(validationDrawerBounds!.width).toBeLessThanOrEqual(391);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const validationInput = validationDrawer.getByTestId("agent-input-textarea");
  await expect(validationInput).toBeEnabled();
  const validationRequest = "후보 1번의 예약된 독립 검증을 진행해줘";
  await validationInput.fill(validationRequest);
  const validationPlanResponse = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === validationRequest,
  );
  await validationDrawer.getByTestId("agent-input-send").click();
  const validationPlan = await validationPlanResponse;
  const validationPlanText = await validationPlan.text();
  expect(validationPlan.ok(), validationPlanText).toBe(true);
  const validationPlanBody = JSON.parse(validationPlanText) as {
    conversationRoute?: { mode?: string; requestedReadTools?: string[]; requestedWriteTools?: string[] };
    proposedAction?: {
      parameters?: { toolPlan?: Array<{ toolId?: string; arguments?: Record<string, unknown> }> };
    } | null;
    approval?: unknown;
  };
  expect(validationPlanBody.conversationRoute).toMatchObject({
    mode: "PLAN_AND_APPROVE",
    requestedReadTools: ["research.summary"],
    requestedWriteTools: ["research.validate_candidate"],
  });
  expect(validationPlanBody.proposedAction?.parameters?.toolPlan).toEqual(expect.arrayContaining([
    expect.objectContaining({
      toolId: "research.validate_candidate",
      arguments: expect.objectContaining({
        candidateRank: 1,
        expectedIteration: expect.any(Number),
        expectedParamsHash: expect.any(String),
      }),
    }),
  ]));
  const approval = validationDrawer.getByTestId("agent-approval-center");
  await expect(approval, validationPlanText).toBeVisible();
  const approvalBounds = await approval.boundingBox();
  expect(approvalBounds).toBeTruthy();
  expect(approvalBounds!.x).toBeGreaterThanOrEqual(0);
  expect(approvalBounds!.x + approvalBounds!.width).toBeLessThanOrEqual(391);
  const approvedValidation = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  const validationApprove = approval.getByTestId("agent-approval-approve");
  await expect(validationApprove).toBeEnabled();
  await validationApprove.focus();
  await expect(validationApprove).toBeFocused();
  await validationApprove.press("Enter");
  const validation = await approvedValidation;
  const validationText = await validation.text();
  expect(validation.ok(), validationText).toBe(true);
  const validationBody = JSON.parse(validationText) as {
    executionResult?: { executionStatus?: string; summaryKo?: string };
  };
  expect(validationBody.executionResult?.executionStatus).toBe("succeeded");
  await page.goto(`/strategy-search?jobId=${encodeURIComponent(jobId!)}`);
  const validatedPanel = page.getByTestId("ss-heldout-panel");
  await expect(validatedPanel.getByTestId("ss-heldout-result")).toBeVisible({ timeout: 30_000 });
  await expect(validatedPanel.getByTestId("ss-heldout-result")).toContainText("추천 적격: 아니요");

  const persisted = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/held-out-validation`);
  const persistedBody = await persisted.json() as { data?: { result?: { recommendationEligible?: boolean; status?: string; holdoutEvidence?: unknown[]; evaluation?: { windows?: Array<{ metrics?: { trades?: number } }> } } } };
  expect(persistedBody.data?.result?.recommendationEligible).toBe(false);
  expect(persistedBody.data?.result?.status).toBe("insufficient_evidence");
  expect(persistedBody.data?.result?.holdoutEvidence).toHaveLength(2);
  expect(persistedBody.data?.result?.evaluation?.windows).toHaveLength(2);
  const afterResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
  const after = (await afterResponse.json() as { data?: any }).data;
  expect(after?.checkpoint).toEqual(before?.checkpoint);
  expect(after?.rankingGroups).toEqual(before?.rankingGroups);

  // Read the persisted result in a fresh browser session so the preceding
  // Strategy Search UI state cannot leak into the AI Desk interaction.
  const agentContext = await browser.newContext();
  const agentPage = await agentContext.newPage();
  await agentPage.setViewportSize({ width: 390, height: 844 });
  const agentLogin = await agentContext.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(agentLogin.ok()).toBe(true);
  await agentPage.goto(`/dashboard?jobId=${encodeURIComponent(jobId!)}`);
  await agentPage.getByTestId("global-agent-fab").click();
  const drawer = agentPage.getByTestId("global-agent-drawer");
  const evidenceDrawerBounds = await drawer.boundingBox();
  expect(evidenceDrawerBounds).toBeTruthy();
  expect(evidenceDrawerBounds!.width).toBeLessThanOrEqual(391);
  expect(await agentPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const input = drawer.getByTestId("agent-input-textarea");
  await expect(input).toBeEnabled();
  const researchQuestion = "예약된 독립 검증 결과와 아직 확인되지 않은 위험을 설명해줘";
  await input.fill(researchQuestion);
  const agentResponse = agentPage.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === researchQuestion,
  );
  await expect(drawer.getByTestId("agent-input-send")).toBeEnabled();
  await drawer.getByTestId("agent-input-send").click();
  const response = await agentResponse;
  const responseText = await response.text();
  expect(response.ok(), responseText).toBe(true);
  const responseBody = JSON.parse(responseText) as {
    conclusionKo?: string;
    conversationRoute?: { mode?: string; requestedReadTools?: string[]; requestedWriteTools?: string[] };
    facts?: Array<{ labelKo?: string; value?: string }>;
    researchReport?: {
      experiments?: { gatePassedCount?: number };
      candidates?: Array<{ name?: string; statusKo?: string }>;
      validation?: {
        checks?: Array<{ labelKo?: string; statusKo?: string }>;
        marketRegimeEvidence?: {
          sampleRuleKo?: string;
          candidates?: Array<{
            evidenceStatus?: string;
            windows?: Array<{ tradeCount?: number; classifiedTradeCount?: number; unclassifiedTradeCount?: number }>;
          }>;
        };
      };
      heldOutValidation?: {
        statusKo?: string;
        candidate?: { name?: string; symbol?: string; timeframe?: string } | null;
        sampleSufficient?: boolean | null;
        minimumTradesPerSymbol?: number | null;
        riskCriteriaPassed?: boolean | null;
        capturedWindowCount?: number;
        evaluatedWindows?: Array<{ windowLabel?: string; tradeCount?: number }>;
      };
      nextActionKo?: string;
    } | null;
  };
  expect(responseBody.conversationRoute?.mode).toBe("READ_AND_ANSWER");
  expect(responseBody.conversationRoute?.requestedReadTools).toEqual(["research.summary"]);
  expect(responseBody.conversationRoute?.requestedWriteTools).toEqual([]);
  const reportFacts = responseBody.facts?.map((fact) => `${fact.labelKo}: ${fact.value}`).join("\n") ?? "";
  expect(reportFacts).toContain("예약 구간 결과");
  expect(reportFacts).toContain("독립 검증 구간 2");
  expect(reportFacts).toContain("거래 1회");
  expect(reportFacts).toContain("추천 및 Paper/Live 승인 자격 아님");
  const customerReport = responseBody.researchReport;
  expect(customerReport?.experiments?.gatePassedCount).toBeGreaterThan(0);
  expect(customerReport?.candidates?.length).toBeGreaterThan(0);
  expect(customerReport?.validation?.checks).toContainEqual({
    labelKo: "시간순 학습·검증 분리",
    statusKo: "통과",
  });
  expect(customerReport?.validation?.checks).toContainEqual({
    labelKo: "미래 데이터 참조 점검",
    statusKo: "통과",
  });
  expect(customerReport?.validation?.checks).toContainEqual({
    labelKo: "독립 구간 성과 기준",
    statusKo: "통과",
  });
  expect(customerReport?.validation?.checks).toContainEqual({
    labelKo: "시장 국면별 표본 범위",
    statusKo: "근거 부족",
  });
  expect(customerReport?.validation?.checks).toContainEqual({
    labelKo: "위험 집중도",
    statusKo: "근거 부족",
  });
  expect(customerReport?.validation?.marketRegimeEvidence?.sampleRuleKo).toContain("통계적 신뢰도");
  expect(customerReport?.validation?.marketRegimeEvidence?.candidates?.[0]).toMatchObject({
    evidenceStatus: "verified",
    windows: [{ unclassifiedTradeCount: expect.any(Number) }],
  });
  expect(customerReport?.validation?.riskConcentrationEvidence?.ruleKo).toContain("활성 월 12개월");
  expect(customerReport?.validation?.riskConcentrationEvidence?.candidates?.[0]).toMatchObject({
    evidenceStatus: "verified",
    windows: [{ status: "insufficient_evidence" }],
  });
  expect(customerReport?.heldOutValidation).toMatchObject({
    statusKo: "근거 부족",
    sampleSufficient: false,
    capturedWindowCount: 2,
  });
  expect(customerReport?.heldOutValidation?.evaluatedWindows).toHaveLength(2);
  expect(customerReport?.heldOutValidation?.evaluatedWindows?.map((window) => window.tradeCount)).toEqual(
    persistedBody.data?.result?.evaluation?.windows?.map((window) => window.metrics?.trades),
  );
  expect(customerReport?.heldOutValidation?.candidate).toMatchObject({
    name: expect.any(String),
    symbol: "BTCUSDT",
    timeframe: "15m",
  });
  expect(customerReport?.nextActionKo).toContain("후보 추천과 Paper 준비를 보류합니다");
  expect(JSON.stringify(customerReport)).not.toContain(jobId!);
  expect(JSON.stringify(customerReport)).not.toMatch(/[a-f0-9]{64}/);
  const evidenceToggle = drawer.getByTestId("agent-evidence-toggle").last();
  await expect(evidenceToggle).toBeVisible({ timeout: 30_000 });
  await evidenceToggle.click();
  const agentEvidence = drawer.getByTestId("agent-evidence-section").last();
  await expect(agentEvidence).toContainText("독립 예약 구간은 평가했으나 표본 부족");
  await expect(agentEvidence).toContainText("예약 구간 결과");
  await expect(agentEvidence).toContainText("추천 및 Paper/Live 승인 자격 아님");
  const detailedReportToggle = agentPage.getByText("상세 연구 보고서 보기").last();
  await expect(detailedReportToggle).toBeVisible();
  await detailedReportToggle.click();
  const detailedReport = agentPage.getByTestId("agent-research-report-body").last();
  await expect(detailedReport).toContainText("저장 실험");
  await expect(detailedReport).toContainText("독립 구간: 근거 부족 · 확보 창 2개");
  await expect(detailedReport).toContainText("독립 검증 구간 1");
  await expect(detailedReport).toContainText("독립 검증 구간 2");
  const regimeEvidence = agentPage.getByTestId("agent-research-market-regime-evidence").last();
  await expect(regimeEvidence).toBeVisible();
  await expect(regimeEvidence).toContainText("통계적 신뢰도");
  await expect(regimeEvidence).toContainText("분류 불가");
  const concentrationEvidence = agentPage.getByTestId("agent-research-risk-concentration-evidence").last();
  await expect(concentrationEvidence).toBeVisible();
  await expect(concentrationEvidence).toContainText("활성 월 12개월");
  await expect(concentrationEvidence).toContainText("표본 부족");
  const heldOutCandidateLine = agentPage.getByTestId("agent-research-report-heldout-candidate").last();
  await expect(heldOutCandidateLine).toContainText(sanitizePrimaryUserText(customerReport!.heldOutValidation!.candidate!.name!));
  await expect(heldOutCandidateLine).toContainText(sanitizePrimaryUserText(customerReport!.heldOutValidation!.candidate!.symbol!));
  await expect(heldOutCandidateLine).toContainText(sanitizePrimaryUserText(customerReport!.heldOutValidation!.candidate!.timeframe!));
  const heldOutPolicyLine = agentPage.getByTestId("agent-research-report-heldout-policy").last();
  await expect(heldOutPolicyLine).toContainText(customerReport!.heldOutValidation!.minimumTradesPerSymbol == null
    ? "종목당 최소 거래 수 확인 불가"
    : customerReport!.heldOutValidation!.minimumTradesPerSymbol <= 0
      ? "최소 거래 표본 기준이 설정되지 않음 (0회)"
      : `종목당 최소 거래 ${customerReport!.heldOutValidation!.minimumTradesPerSymbol}회`);
  await expect(heldOutPolicyLine).toContainText(customerReport!.heldOutValidation!.sampleSufficient === null
    ? "표본 판정 불가"
    : customerReport!.heldOutValidation!.sampleSufficient ? "충족" : "미충족");
  await expect(heldOutPolicyLine).toContainText(customerReport!.heldOutValidation!.riskCriteriaPassed === null
    ? "저장된 탐색 통과 기준 재검사: 검증 불가"
    : `저장된 탐색 통과 기준 재검사: ${customerReport!.heldOutValidation!.riskCriteriaPassed ? "통과" : "미통과"}`);
  await expect(heldOutPolicyLine).toContainText("추천이나 승인 자격은 아닙니다");
  const clientSessionId = await agentPage.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
  expect(clientSessionId).toBeTruthy();
  await agentPage.reload();
  await agentPage.getByTestId("global-agent-fab").click();
  const restoredReportToggle = agentPage.getByText("상세 연구 보고서 보기").last();
  await expect(restoredReportToggle).toBeVisible();
  await restoredReportToggle.click();
  const restoredReport = agentPage.getByTestId("agent-research-report-body").last();
  await expect(restoredReport).toContainText("독립 구간: 근거 부족 · 확보 창 2개");
  await expect(restoredReport).toContainText("독립 검증 구간 2");
  await expect(agentPage.getByTestId("agent-research-report-heldout-candidate").last())
    .toContainText(sanitizePrimaryUserText(customerReport!.heldOutValidation!.candidate!.name!));

  const ownerSessionResponse = await agentPage.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId!)}`,
  );
  expect(ownerSessionResponse.ok()).toBe(true);
  const ownerSession = (await ownerSessionResponse.json() as { session?: { sessionId?: string } }).session;
  expect(ownerSession?.sessionId).toBeTruthy();

  // A Search-gate candidate may be explicitly registered for further
  // simulation work, but this does not convert insufficient held-out
  // evidence into a recommendation or an execution authorization.
  const promoteQuestion = "최상위 후보를 전략으로 등록해줘";
  await input.fill(promoteQuestion);
  const promotePlanResponsePromise = agentPage.waitForResponse((candidateResponse) =>
    candidateResponse.url().endsWith("/api/rextora/agent") &&
    candidateResponse.request().method() === "POST" &&
    candidateResponse.request().postDataJSON()?.query === promoteQuestion,
  );
  await drawer.getByTestId("agent-input-send").click();
  const promotePlanResponse = await promotePlanResponsePromise;
  const promotePlanText = await promotePlanResponse.text();
  expect(promotePlanResponse.ok(), promotePlanText).toBe(true);
  const promotePlanBody = JSON.parse(promotePlanText) as {
    conversationRoute?: { mode?: string; requestedWriteTools?: string[] };
  };
  expect(promotePlanBody.conversationRoute).toMatchObject({
    mode: "PLAN_AND_APPROVE",
    requestedWriteTools: ["results.promote"],
  });
  const promoteApproval = drawer.getByTestId("agent-approval-center");
  await expect(promoteApproval).toBeVisible();
  await expect(promoteApproval.getByTestId("agent-approval-approve")).toBeEnabled();
  const promotedResponsePromise = agentPage.waitForResponse((candidateResponse) =>
    candidateResponse.url().endsWith("/api/rextora/agent") &&
    candidateResponse.request().method() === "POST" &&
    candidateResponse.request().postDataJSON()?.query === "진행해",
  );
  await promoteApproval.getByTestId("agent-approval-approve").click();
  const promotedResponse = await promotedResponsePromise;
  const promotedText = await promotedResponse.text();
  expect(promotedResponse.ok(), promotedText).toBe(true);
  const promotedBody = JSON.parse(promotedText) as {
    entityMemory?: { strategyId?: string | null; strategyLabel?: string | null };
    executionResult?: { executionStatus?: string };
  };
  expect(promotedBody.executionResult?.executionStatus).toBe("succeeded");
  const promotedStrategyId = promotedBody.entityMemory?.strategyId;
  expect(promotedStrategyId).toBeTruthy();

  const promotedStrategyPath = path.join(dataRoot, "strategies", `${promotedStrategyId}.json`);
  const promotedStrategy = JSON.parse(fs.readFileSync(promotedStrategyPath, "utf8")) as {
    id?: string;
    ownerUserId?: string;
    paramsHash?: string;
    strategyHash?: string;
    sourceParamsHash?: string;
    description?: string;
    executionProvenance?: {
      sourceResearchJobId?: string;
      sourceIteration?: number;
      candidateParamsHash?: string;
    };
    liveEligible?: boolean;
    liveActive?: boolean;
  };
  expect(promotedStrategy).toMatchObject({
    id: promotedStrategyId,
    ownerUserId,
    sourceParamsHash: selectedCandidate.paramsHash,
    executionProvenance: {
      sourceResearchJobId: jobId,
      sourceIteration: selectedCandidate.iteration,
      candidateParamsHash: selectedCandidate.paramsHash,
    },
    liveEligible: false,
    liveActive: false,
  });
  expect(promotedStrategy.description).toContain(`sourceResearchJobId=${jobId}`);
  expect(promotedStrategy.description).toContain(`sourceTrialIteration=${selectedCandidate.iteration}`);
  expect(promotedStrategy.description).toContain(`candidateParamsHash=${selectedCandidate.paramsHash}`);
  const strategyListAfterPromotion = await agentPage.request.get(`${origin}/api/rextora/strategies`);
  expect(strategyListAfterPromotion.ok()).toBe(true);
  const strategyListBody = await strategyListAfterPromotion.json() as {
    data?: Array<{ id?: string; ownerUserId?: string; liveEligible?: boolean; liveActive?: boolean }>;
  };
  expect(strategyListBody.data).toEqual(expect.arrayContaining([
    expect.objectContaining({
      id: promotedStrategyId,
      ownerUserId,
      liveEligible: false,
      liveActive: false,
    }),
  ]));

  const backtestQuestion = "방금 등록된 전략으로 백테스트 계획을 준비해";
  await input.fill(backtestQuestion);
  const backtestPlanResponsePromise = agentPage.waitForResponse((candidateResponse) =>
    candidateResponse.url().endsWith("/api/rextora/agent") &&
    candidateResponse.request().method() === "POST" &&
    candidateResponse.request().postDataJSON()?.query === backtestQuestion,
  );
  await drawer.getByTestId("agent-input-send").click();
  const backtestPlanResponse = await backtestPlanResponsePromise;
  const backtestPlanText = await backtestPlanResponse.text();
  expect(backtestPlanResponse.ok(), backtestPlanText).toBe(true);
  const backtestPlanBody = JSON.parse(backtestPlanText) as {
    plan?: {
      typedCommand?: {
        strategyId?: string | null;
        commandType?: string;
        parameters?: { fromOpenTime?: number; toOpenTime?: number };
      };
      executionStarted?: boolean;
      requiresApproval?: boolean;
      fields?: Array<{ key?: string; labelKo?: string; value?: string }>;
    };
  };
  expect(backtestPlanBody.plan?.typedCommand).toMatchObject({
    strategyId: promotedStrategyId,
    commandType: "run_backtest",
    parameters: {
      fromOpenTime: expect.any(Number),
      toOpenTime: expect.any(Number),
    },
  });
  expect(backtestPlanBody.plan).toMatchObject({ executionStarted: false, requiresApproval: true });
  const plannedBacktestRange = backtestPlanBody.plan?.typedCommand?.parameters;
  expect(plannedBacktestRange?.fromOpenTime).toBeLessThan(plannedBacktestRange?.toOpenTime ?? 0);
  expect(backtestPlanBody.plan?.fields?.find((field) => field.labelKo === "백테스트 기간 (UTC)")?.value).toBe(
    `${new Date(plannedBacktestRange!.fromOpenTime!).toISOString()} ~ ${new Date(plannedBacktestRange!.toOpenTime!).toISOString()}`,
  );
  const backtestsBeforeApproval = await agentPage.request.get(
    `${origin}/api/rextora/backtest/run?strategyId=${encodeURIComponent(promotedStrategyId!)}`,
  );
  expect(backtestsBeforeApproval.ok()).toBe(true);
  const backtestsBeforeApprovalBody = await backtestsBeforeApproval.json() as { data?: unknown[] };
  expect(backtestsBeforeApprovalBody.data ?? []).toHaveLength(0);

  const backtestApproval = drawer.getByTestId("agent-approval-center");
  await expect(backtestApproval).toBeVisible();
  await expect(backtestApproval.getByTestId("agent-approval-approve")).toBeEnabled();
  const backtestExecutionResponsePromise = agentPage.waitForResponse((candidateResponse) =>
    candidateResponse.url().endsWith("/api/rextora/agent") &&
    candidateResponse.request().method() === "POST" &&
    candidateResponse.request().postDataJSON()?.query === "진행해",
  );
  await backtestApproval.getByTestId("agent-approval-approve").click();
  const backtestExecutionResponse = await backtestExecutionResponsePromise;
  const backtestExecutionText = await backtestExecutionResponse.text();
  expect(backtestExecutionResponse.ok(), backtestExecutionText).toBe(true);
  const backtestExecutionBody = JSON.parse(backtestExecutionText) as {
    entityMemory?: { strategyId?: string | null };
    executionResult?: {
      commandType?: string;
      executionStatus?: string;
      runId?: string | null;
      alreadyExecuted?: boolean;
    };
  };
  expect(backtestExecutionBody.executionResult).toMatchObject({
    // The authoritative persisted approval is a V2 tool plan; the saved run
    // below remains the canonical Backtest execution evidence.
    commandType: "tool_plan",
    executionStatus: "succeeded",
    alreadyExecuted: false,
  });
  expect(backtestExecutionBody.entityMemory?.strategyId).toBe(promotedStrategyId);
  const backtestRunId = backtestExecutionBody.executionResult?.runId;
  expect(backtestRunId).toBeTruthy();
  const savedBacktestResponse = await agentPage.request.get(
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(backtestRunId!)}`,
  );
  expect(savedBacktestResponse.ok(), await savedBacktestResponse.text()).toBe(true);
  const savedBacktestBody = await savedBacktestResponse.json() as {
    data?: {
      id?: string;
      strategyId?: string;
      strategyHash?: string;
      sourceParamsHash?: string | null;
      ownerUserId?: string | null;
      status?: string;
      sourceType?: string;
      report?: {
        strategyHash?: string;
        sourceParamsHash?: string | null;
        strategyId?: string;
        dataSource?: string;
        symbols?: string[];
        timeframe?: string;
        actualFirstCandleTime?: string | null;
        actualLastCandleTime?: string | null;
        candleCount?: number;
        totalReturn?: number;
        mdd?: number;
        tradeCount?: number;
        profitFactor?: number;
        costs?: { totalCostUsdt?: number };
      };
      createdAt?: string;
      config?: { feeRate?: number; slippageRate?: number; fromOpenTime?: number; toOpenTime?: number };
    };
  };
  expect(savedBacktestBody.data).toMatchObject({
    id: backtestRunId,
    strategyId: promotedStrategyId,
    strategyHash: promotedStrategy.strategyHash,
    sourceParamsHash: selectedCandidate.paramsHash,
    ownerUserId,
    status: "completed",
    sourceType: "user_backtest_run",
    report: {
      strategyHash: promotedStrategy.strategyHash,
      sourceParamsHash: selectedCandidate.paramsHash,
      strategyId: promotedStrategyId,
      dataSource: "binance",
    },
    config: {
      fromOpenTime: plannedBacktestRange?.fromOpenTime,
      toOpenTime: plannedBacktestRange?.toOpenTime,
    },
  });
  expect(savedBacktestBody.data?.report?.candleCount).toBeGreaterThan(0);
  const backtestsAfterApproval = await agentPage.request.get(
    `${origin}/api/rextora/backtest/run?strategyId=${encodeURIComponent(promotedStrategyId!)}`,
  );
  expect(backtestsAfterApproval.ok()).toBe(true);
  const backtestsAfterApprovalBody = await backtestsAfterApproval.json() as {
    data?: Array<{ id?: string; strategyId?: string }>;
  };
  expect(backtestsAfterApprovalBody.data).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: backtestRunId, strategyId: promotedStrategyId }),
  ]));

  const postPromotionReportQuestion = "현재 탐색의 독립 검증과 추천 상태를 다시 확인해줘";
  await input.fill(postPromotionReportQuestion);
  const postPromotionReportPromise = agentPage.waitForResponse((candidateResponse) =>
    candidateResponse.url().endsWith("/api/rextora/agent") &&
    candidateResponse.request().method() === "POST" &&
    candidateResponse.request().postDataJSON()?.query === postPromotionReportQuestion,
  );
  await drawer.getByTestId("agent-input-send").click();
  const postPromotionReportResponse = await postPromotionReportPromise;
  const postPromotionReportText = await postPromotionReportResponse.text();
  expect(postPromotionReportResponse.ok(), postPromotionReportText).toBe(true);
  await expect(drawer.getByTestId("agent-input-send")).toBeEnabled();
  const postPromotionReport = JSON.parse(postPromotionReportText) as {
    conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
    facts?: Array<{ labelKo?: string; value?: string }>;
    researchReport?: {
      validation?: { statusKo?: string; checks?: Array<{ labelKo?: string; statusKo?: string }> };
      heldOutValidation?: { statusKo?: string; candidate?: { name?: string } | null };
      linkedBacktests?: Array<{
        backtestRunId?: string;
        candidateName?: string;
        symbols?: string[];
        timeframe?: string;
        actualFirstCandleTime?: string | null;
        actualLastCandleTime?: string | null;
        dataSourceLabel?: string;
        totalReturn?: number | null;
        mdd?: number | null;
        tradeCount?: number | null;
        profitFactor?: number | null;
        totalCostUsdt?: number | null;
      }>;
      nextActionKo?: string;
    } | null;
  };
  expect(postPromotionReport.conversationRoute).toMatchObject({
    requestedReadTools: ["research.summary"],
    requestedWriteTools: [],
  });
  expect(postPromotionReport.researchReport).toMatchObject({
    validation: { statusKo: "근거 부족" },
    heldOutValidation: {
      statusKo: "근거 부족",
      candidate: { name: customerReport!.heldOutValidation!.candidate!.name },
    },
  });
  expect(postPromotionReport.researchReport?.validation?.checks).toContainEqual({
    labelKo: "탐색 평가 기간 일치 백테스트",
    statusKo: "탐색 평가 기간과 일치하는 백테스트 없음",
  });
  expect(postPromotionReport.researchReport?.linkedBacktests).toHaveLength(1);
  expect(postPromotionReport.researchReport?.linkedBacktests?.[0]).toMatchObject({
    backtestRunId,
    candidateName: customerReport!.heldOutValidation!.candidate!.name,
    symbols: savedBacktestBody.data?.report?.symbols,
    timeframe: savedBacktestBody.data?.report?.timeframe,
    actualFirstCandleTime: savedBacktestBody.data?.report?.actualFirstCandleTime,
    actualLastCandleTime: savedBacktestBody.data?.report?.actualLastCandleTime,
    createdAt: savedBacktestBody.data?.createdAt,
    statusKo: "완료",
    dataSourceLabel: "Binance 과거 데이터",
    totalReturn: savedBacktestBody.data?.report?.totalReturn,
    mdd: savedBacktestBody.data?.report?.mdd,
    tradeCount: savedBacktestBody.data?.report?.tradeCount,
    profitFactor: savedBacktestBody.data?.report?.profitFactor,
    totalCostUsdt: savedBacktestBody.data?.report?.costs?.totalCostUsdt,
    feeRate: savedBacktestBody.data?.config?.feeRate,
    slippageRate: savedBacktestBody.data?.config?.slippageRate,
  });
  expect(JSON.stringify(postPromotionReport.researchReport)).not.toContain(promotedStrategyId);
  expect(await agentPage.locator("body").innerText()).not.toContain(backtestRunId);
  expect(postPromotionReport.researchReport?.nextActionKo).toContain("후보 추천과 Paper 준비를 보류합니다");
  expect(postPromotionReport.facts?.find((fact) => fact.labelKo === "추천 상태")?.value)
    .toMatch(/^추천 없음 —/);

  await expect.poll(async () => {
    const postPromotionSessionResponse = await agentPage.request.get(
      `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId!)}`,
    );
    if (!postPromotionSessionResponse.ok()) return null;
    const postPromotionSession = await postPromotionSessionResponse.json() as {
      session?: {
        conversationTurns?: Array<{
          query?: string;
          response?: {
            researchReport?: {
              linkedBacktests?: Array<{
                backtestRunId?: string;
                candidateName?: string;
                totalReturn?: number | null;
                mdd?: number | null;
                tradeCount?: number | null;
              }>;
              validation?: { statusKo?: string };
            } | null;
          } | null;
        }>;
      };
    };
    const persistedPostPromotionTurn = postPromotionSession.session?.conversationTurns?.find(
      (turn) => turn.query === postPromotionReportQuestion,
    );
    return persistedPostPromotionTurn?.response?.researchReport ?? null;
  }, { timeout: 15_000, intervals: [250, 500, 1_000] }).toMatchObject({
    validation: { statusKo: "근거 부족" },
    linkedBacktests: [expect.objectContaining({
      backtestRunId,
      candidateName: customerReport!.heldOutValidation!.candidate!.name,
      totalReturn: savedBacktestBody.data?.report?.totalReturn,
      mdd: savedBacktestBody.data?.report?.mdd,
      tradeCount: savedBacktestBody.data?.report?.tradeCount,
    })],
  });

  await agentPage.reload();
  await agentPage.getByTestId("global-agent-fab").click();
  const restoredPostPromotionTurn = agentPage.getByTestId("global-agent-drawer")
    .locator('[data-testid="agent-message-turn"]')
    .filter({ hasText: postPromotionReportQuestion })
    .last();
  await expect(restoredPostPromotionTurn.getByTestId("agent-research-report-summary")).toBeVisible();
  await expect(restoredPostPromotionTurn).toContainText("추천 없음");
  await restoredPostPromotionTurn.getByText("상세 연구 보고서 보기").click();
  const restoredLinkedBacktest = restoredPostPromotionTurn.getByTestId("agent-research-report-backtests");
  await expect(restoredLinkedBacktest).toBeVisible();
  await expect(restoredLinkedBacktest).toContainText("저장 백테스트 교차 검증");
  await expect(restoredLinkedBacktest).toContainText("Binance 과거 데이터");
  const restoredVisibleText = await agentPage.locator("body").innerText();
  expect(restoredVisibleText).not.toContain(backtestRunId);
  expect(restoredVisibleText).not.toContain(promotedStrategyId);
  const restoredReportText = await restoredPostPromotionTurn.innerText();
  expect(restoredReportText).not.toContain(backtestRunId);
  expect(restoredReportText).not.toContain(promotedStrategyId);

  // Switch away from the evidence-bearing conversation and back. A report or
  // linked Backtest from the old session must not bleed into a new session,
  // and reopening history must restore the same persisted report/job context.
  const restoredDrawer = agentPage.getByTestId("global-agent-drawer");
  await restoredDrawer.getByTestId("agent-new-conversation").click();
  await expect.poll(() => agentPage.evaluate(() =>
    localStorage.getItem("rextora.agent.v2.sessionId"),
  ), { timeout: 5_000 }).not.toBe(clientSessionId);
  await expect(restoredDrawer.locator('[data-testid="agent-message-turn"]')).toHaveCount(0);
  await restoredDrawer.getByTestId("agent-conversation-history").click();
  const conversationHistory = restoredDrawer.getByRole("region", { name: "저장된 대화 목록" });
  const evidenceConversation = conversationHistory.getByRole("button", { name: new RegExp(researchQuestion) });
  await expect(evidenceConversation).toBeVisible();
  const savedSessionsResponse = await agentPage.request.get(`${origin}/api/rextora/agent/sessions?limit=30`);
  expect(savedSessionsResponse.ok()).toBe(true);
  const savedSessionsBody = await savedSessionsResponse.json() as {
    sessions?: Array<{ sessionId?: string; researchJobIds?: string[] }>;
  };
  const savedEvidenceSession = savedSessionsBody.sessions?.find((savedSession) =>
    savedSession.researchJobIds?.includes(jobId!),
  );
  expect(savedEvidenceSession?.sessionId).toBeTruthy();
  await evidenceConversation.click();
  await expect.poll(() => agentPage.evaluate(() =>
    localStorage.getItem("rextora.agent.v2.sessionId"),
  ), { timeout: 5_000 }).toBe(savedEvidenceSession!.sessionId);
  const switchedBackTurn = restoredDrawer.locator('[data-testid="agent-message-turn"]')
    .filter({ hasText: postPromotionReportQuestion })
    .last();
  await expect(switchedBackTurn.getByTestId("agent-research-report-summary")).toBeVisible();
  await switchedBackTurn.getByText("상세 연구 보고서 보기").click();
  await expect(switchedBackTurn.getByTestId("agent-research-report-backtests"))
    .toContainText("Binance 과거 데이터");
  await expect(switchedBackTurn).toContainText("독립 구간: 근거 부족 · 확보 창 2개");

  const heldOutAfterPromotion = await agentPage.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/held-out-validation`,
  );
  expect(heldOutAfterPromotion.ok()).toBe(true);
  const heldOutAfterPromotionBody = await heldOutAfterPromotion.json() as {
    data?: { result?: { recommendationEligible?: boolean; status?: string } };
  };
  expect(heldOutAfterPromotionBody.data?.result).toMatchObject({
    recommendationEligible: false,
    status: "insufficient_evidence",
  });

  // Registering and Backtesting a Search-gate candidate must not upgrade
  // insufficient held-out evidence into candidate Paper eligibility.
  const candidatePaperQuestion = "후보 1번 모의매매 계획 준비해";
  const candidatePaperResponsePromise = agentPage.waitForResponse((candidateResponse) =>
    candidateResponse.url().endsWith("/api/rextora/agent") &&
    candidateResponse.request().method() === "POST" &&
    candidateResponse.request().postDataJSON()?.query === candidatePaperQuestion,
  );
  await input.fill(candidatePaperQuestion);
  await drawer.getByTestId("agent-input-send").click();
  const candidatePaperResponse = await candidatePaperResponsePromise;
  const candidatePaperText = await candidatePaperResponse.text();
  expect(candidatePaperResponse.ok(), candidatePaperText).toBe(true);
  const candidatePaperBody = JSON.parse(candidatePaperText) as {
    safetyBlocked?: boolean;
    proposedAction?: unknown;
    executionResult?: unknown;
    plan?: { requiresApproval?: boolean; executionStarted?: boolean } | null;
  };
  expect(candidatePaperBody.safetyBlocked).toBe(true);
  expect(candidatePaperBody.proposedAction ?? null).toBeNull();
  expect(candidatePaperBody.executionResult).toBeUndefined();
  expect(candidatePaperBody.plan?.requiresApproval).not.toBe(true);
  expect(candidatePaperBody.plan?.executionStarted).not.toBe(true);
  await expect(
    agentPage.locator('[data-testid="agent-message-turn"]').last().getByTestId("agent-approval-center"),
  ).toHaveCount(0);

  const paperBeforeExecution = await agentPage.request.get(`${origin}/api/rextora/paper/session`);
  expect(paperBeforeExecution.ok()).toBe(true);
  const paperBeforeExecutionBody = await paperBeforeExecution.json() as { data?: { active?: unknown } };
  expect(paperBeforeExecutionBody.data?.active ?? null).toBeNull();
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);
  const sessionAfterPromotion = await agentPage.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId!)}`,
  );
  const sessionAfterPromotionText = await sessionAfterPromotion.text();
  expect(
    sessionAfterPromotion.ok(),
    `session GET status ${sessionAfterPromotion.status()}: ${sessionAfterPromotionText}`,
  ).toBe(true);
  const sessionAfterPromotionBody = JSON.parse(sessionAfterPromotionText) as {
    session?: { entityMemory?: { jobId?: string | null; strategyId?: string | null } };
  };
  expect(sessionAfterPromotionBody.session?.entityMemory).toMatchObject({
    jobId,
    strategyId: promotedStrategyId,
  });

  const otherUsername = `research_reader_${Date.now()}`;
  const createOtherUser = await agentPage.request.post(`${origin}/api/rextora/admin/users`, {
    data: {
      username: otherUsername,
      displayName: "격리된 다른 연구 사용자",
      role: "operator",
      password: "isolated-e2e-other-user-password",
    },
    headers: { Origin: origin },
  });
  expect(createOtherUser.ok(), await createOtherUser.text()).toBe(true);

  const otherContext = await browser.newContext();
  const otherLogin = await otherContext.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: otherUsername, password: "isolated-e2e-other-user-password" },
    headers: { Origin: origin },
  });
  expect(otherLogin.ok(), await otherLogin.text()).toBe(true);
  const crossUserJob = await otherContext.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
  );
  expect(crossUserJob.status()).toBe(404);

  const otherSessionResponse = await otherContext.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId!)}`,
  );
  expect(otherSessionResponse.ok()).toBe(true);
  const otherSession = (await otherSessionResponse.json() as {
    session?: { sessionId?: string; conversationTurns?: unknown[] };
  }).session;
  expect(otherSession?.sessionId).toBeTruthy();
  expect(otherSession?.sessionId).not.toBe(ownerSession?.sessionId);
  expect(otherSession?.conversationTurns).toEqual([]);
  const otherSessionsResponse = await otherContext.request.get(`${origin}/api/rextora/agent/sessions`);
  expect(otherSessionsResponse.ok()).toBe(true);
  expect(JSON.stringify(await otherSessionsResponse.json())).not.toContain(ownerSession?.sessionId);
  expect(JSON.stringify(await otherSessionsResponse.json())).not.toContain(researchQuestion);
  await otherContext.close();
  await agentContext.close();
});
