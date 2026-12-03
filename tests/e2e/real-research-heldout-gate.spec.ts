import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../../components/rextora/strategySearch/formDefaults";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

async function persistHeldOutAcceptanceArtifact(name: string, value: unknown): Promise<void> {
  const body = Buffer.from(JSON.stringify(value, null, 2));
  const outputPath = test.info().outputPath(name);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, body, { mode: 0o600 });
  const jobId = value && typeof value === "object" && "jobId" in value
    ? (value as { jobId?: unknown }).jobId
    : null;
  if (typeof jobId === "string" && /^[A-Za-z0-9_-]+$/.test(jobId)) {
    const retainedPath = path.join(
      process.cwd(),
      "tmp",
      "codex-master-run",
      "acceptance-evidence",
      jobId,
      name,
    );
    fs.mkdirSync(path.dirname(retainedPath), { recursive: true });
    fs.writeFileSync(retainedPath, body, { mode: 0o600 });
  }
  await test.info().attach(name, { body, contentType: "application/json" });
}

test("bounded real Search reserves later data and reports held-out evidence without overstating eligibility", async ({ page }) => {
  test.setTimeout(360_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  const paperOrdersBefore = snapshotPaperOrderLedger(dataRoot);
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const windowOffsetDays = Number(process.env.REXTORA_E2E_HELDOUT_WINDOW_OFFSET_DAYS ?? 0);
  if (!Number.isSafeInteger(windowOffsetDays) || windowOffsetDays < 0) {
    throw new Error("REXTORA_E2E_HELDOUT_WINDOW_OFFSET_DAYS must be a non-negative whole number.");
  }
  const end = new Date();
  end.setUTCDate(end.getUTCDate() - 14 - windowOffsetDays);
  const holdoutStart = new Date(end);
  holdoutStart.setUTCDate(holdoutStart.getUTCDate() - 30);
  holdoutStart.setUTCHours(0, 0, 0, 0);
  const trainingEnd = new Date(holdoutStart.getTime() - 15 * 60_000);
  const trainingStart = new Date(trainingEnd);
  trainingStart.setUTCDate(trainingStart.getUTCDate() - 60);
  trainingStart.setUTCHours(0, 0, 0, 0);
  const holdoutMiddle = new Date(holdoutStart);
  holdoutMiddle.setUTCDate(holdoutMiddle.getUTCDate() + 15);
  const holdoutEnd = new Date(end);
  holdoutEnd.setUTCHours(23, 45, 0, 0);
  const toOpenTime = (date: Date) => Math.floor(date.getTime() / (15 * 60_000)) * (15 * 60_000);

  const form = createDefaultOperatorFormState();
  form.searchName = "[격리 실행] 예약 독립 검증 포함 균형형 20회 탐색";
  form.symbol = "BTCUSDT";
  form.timeframe = "15m";
  form.periodPreset = "custom";
  form.availableFromDate = trainingStart.toISOString().slice(0, 10);
  form.availableToDate = trainingEnd.toISOString().slice(0, 10);
  form.depthProfile = "fast";
  form.qualificationProfile = "balanced";
  form.candidateBudgetOverride = "20";
  form.maxExperimentsOverride = "20";
  form.maxRuntimeMinutesOverride = "5";
  form.stressEnabled = true;
  form.jitterEnabled = true;
  form.jitterSamples = 2;
  const createBody = operatorFormToCreateBody(form);
  const researchObjectiveKo =
    `격리 연구: BTCUSDT 15분봉 학습 ${form.availableFromDate}~${trainingEnd.toISOString().slice(0, 10)}, ` +
    `예약 독립 검증 ${holdoutStart.toISOString().slice(0, 10)}~${holdoutEnd.toISOString().slice(0, 10)}. ` +
    "수익률 0% 이상, 최대 낙폭 25% 이하, 최소 거래 10회. 독립 검증 자료는 탐색·선택 과정에 사용하지 않습니다.";
  createBody.researchObjectiveKo = researchObjectiveKo;
  createBody.evaluationWindows = [{
    id: "frozen-training-window",
    label: "사전 지정 학습 구간",
    fromOpenTime: toOpenTime(trainingStart),
    toOpenTime: toOpenTime(trainingEnd),
    requiredForPass: true,
  }];
  createBody.heldOutValidationWindows = [
    {
      fromOpenTime: toOpenTime(holdoutStart),
      toOpenTime: toOpenTime(new Date(holdoutMiddle.getTime() - 15 * 60_000)),
    },
    {
      fromOpenTime: toOpenTime(holdoutMiddle),
      toOpenTime: toOpenTime(holdoutEnd),
    },
  ];
  createBody.dataRef = {
    source: "binance_historical",
    availableFrom: toOpenTime(trainingStart),
    availableTo: toOpenTime(holdoutEnd),
  };
  createBody.passPolicy.thresholds = { minTradeCount: 10, minTotalReturn: 0, maxMdd: -0.25, minWinRate: null };
  createBody.operatorPlan.candidateBudget = 20;
  createBody.operatorPlan.maxExperiments = 20;
  createBody.operatorPlan.stageBatchSize = 20;
  createBody.operatorPlan.maxRuntimeMs = 300_000;

  const create = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: createBody,
    headers: { "Idempotency-Key": `e2e-heldout-gate-${randomUUID()}` },
  });
  expect(create.status(), await create.text()).toBe(201);
  const created = await create.json() as { data?: { id?: string; ownerUserId?: string; status?: string; heldOutValidationReserved?: boolean } };
  const jobId = created.data?.id;
  expect(created.data).toMatchObject({ ownerUserId, status: "queued", heldOutValidationReserved: true });
  const start = await page.request.post(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/start`);
  expect(start.ok(), await start.text()).toBe(true);

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { status?: string } };
    return body.data?.status ?? "missing";
  }, { timeout: 300_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const trialsResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`);
  expect(trialsResponse.ok(), await trialsResponse.text()).toBe(true);
  const trialsEnvelope = await trialsResponse.json() as {
    data?: { total?: number; trials?: Array<{ iteration?: number; paramsHash?: string; passed?: boolean; stressPassed?: boolean; jitterPassed?: boolean }> };
  };
  expect(trialsEnvelope.data?.total).toBe(20);
  const summaryResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/results-summary`);
  expect(summaryResponse.ok(), await summaryResponse.text()).toBe(true);
  const summaryEnvelope = await summaryResponse.json() as {
    data?: { top10?: Array<{ iteration?: number; paramsHash?: string; finalRecommendable?: boolean }> };
  };
  const detailResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
  expect(detailResponse.ok(), await detailResponse.text()).toBe(true);
  const detailEnvelope = await detailResponse.json() as {
    data?: { rankingGroups?: Array<{ bestFinalRecommendableCandidate?: { iteration?: number; paramsHash?: string; passed?: boolean } | null }> };
  };
  const frozenFinalCandidates = (detailEnvelope.data?.rankingGroups ?? [])
    .map((group) => group.bestFinalRecommendableCandidate)
    .filter((candidate): candidate is { iteration: number; paramsHash: string; passed: true } =>
      candidate?.passed === true && Number.isSafeInteger(candidate.iteration) && typeof candidate.paramsHash === "string",
    );
  const summaryCandidates = summaryEnvelope.data?.top10 ?? [];
  // The results-summary API returns ranked cards in order but intentionally
  // omits a `rank` field. Their public ordinal is the array index + 1.
  const candidateIndex = summaryCandidates.findIndex((entry) =>
    entry.finalRecommendable === true && frozenFinalCandidates.some((champion) =>
      champion.iteration === entry.iteration && champion.paramsHash === entry.paramsHash,
    ),
  );
  const candidate = candidateIndex >= 0 ? summaryCandidates[candidateIndex] : undefined;
  const candidateRank = candidateIndex + 1;
  if (!candidate) {
    const recommendableCandidates = summaryCandidates.filter((entry) => entry.finalRecommendable === true);
    // A real, bounded Search may correctly find no eligible champion. Treat that as
    // an evidence-backed NO_RECOMMENDATION outcome, but still fail if summary
    // eligibility contradicts the frozen ranking-group authority.
    expect(recommendableCandidates, "eligible results without a frozen group champion are inconsistent").toHaveLength(0);
    await persistHeldOutAcceptanceArtifact("heldout-search-outcome.json", {
        jobId,
        evaluatedCount: trialsEnvelope.data?.total,
        finalRecommendableCount: recommendableCandidates.length,
        frozenChampionCount: frozenFinalCandidates.length,
        outcome: "NO_RECOMMENDATION",
    });

    const heldOutResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/held-out-validation`);
    expect(heldOutResponse.ok(), await heldOutResponse.text()).toBe(true);
    const heldOutEnvelope = await heldOutResponse.json() as {
      data?: { reservation?: { windows?: Array<{ fromUtc?: string; toUtc?: string }> }; result?: unknown };
    };
    expect(heldOutEnvelope.data?.reservation?.windows).toHaveLength(2);
    expect(heldOutEnvelope.data?.result).toBeNull();
    await persistHeldOutAcceptanceArtifact("heldout-no-candidate-outcome.json", {
      jobId,
      outcome: "NO_RECOMMENDATION",
      evaluatedCount: trialsEnvelope.data?.total,
      finalRecommendableCount: recommendableCandidates.length,
      frozenChampionCount: frozenFinalCandidates.length,
      reservedWindows: heldOutEnvelope.data.reservation?.windows ?? [],
      heldOutResult: null,
      paperOrderLedgerUnchanged: JSON.stringify(snapshotPaperOrderLedger(dataRoot)) ===
        JSON.stringify(paperOrdersBefore),
    });

    const jobFile = path.join(dataRoot, "strategy-search", "jobs", `${jobId}.json`);
    const completedJob = JSON.parse(fs.readFileSync(jobFile, "utf8")) as { checkpoint?: unknown; status?: string };
    expect(completedJob.status).toBe("completed");

    const sessionId = `agent_real_holdout_none_${Math.random().toString(36).slice(2, 10)}`;
    await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
      key: "rextora.agent.v2.sessionId",
      value: sessionId,
    });
    await page.goto(`/dashboard?jobId=${encodeURIComponent(jobId!)}`);
    await page.getByTestId("global-agent-fab").click();
    const drawer = page.getByTestId("global-agent-drawer");
    const input = drawer.getByTestId("agent-input-textarea");
    const reportQuery = "연구 현황 알려줘";
    const reportResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === reportQuery,
    );
    await input.fill(reportQuery);
    await drawer.getByTestId("agent-input-send").click();
    const reportResponse = await reportResponsePromise;
    expect(reportResponse.ok(), await reportResponse.text()).toBe(true);
    const report = await reportResponse.json() as {
      researchReport?: {
        candidateReviewPolicy?: { eligibleCandidateCount?: number };
        recommendationDecision?: { kind?: string; candidateRank?: number | null };
      };
      conversationRoute?: { requestedWriteTools?: string[]; requiresApproval?: boolean };
      proposedAction?: unknown;
      executionResult?: unknown;
    };
    expect(report.researchReport?.candidateReviewPolicy?.eligibleCandidateCount).toBe(0);
    expect(report.researchReport?.recommendationDecision).toMatchObject({ kind: "NO_RECOMMENDATION", candidateRank: null });
    expect(report.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
    expect(report.proposedAction ?? null).toBeNull();
    expect(report.executionResult).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(jobFile, "utf8"))).toEqual(completedJob);
    expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);
    return;
  }
  const nonChampionIndex = summaryCandidates.findIndex((entry) =>
    entry.finalRecommendable === true && !frozenFinalCandidates.some((champion) =>
      champion.iteration === entry.iteration && champion.paramsHash === entry.paramsHash,
    ),
  );
  const nonChampionRank = nonChampionIndex + 1;
  expect(trialsEnvelope.data?.trials).toEqual(expect.arrayContaining([
    expect.objectContaining({
      iteration: candidate?.iteration,
      paramsHash: candidate?.paramsHash,
      passed: true,
      stressPassed: true,
      jitterPassed: true,
    }),
  ]));

  const beforeValidation = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/held-out-validation`);
  expect(beforeValidation.ok(), await beforeValidation.text()).toBe(true);
  const beforeValidationBody = await beforeValidation.json() as {
    data?: { reservation?: { windows?: Array<{ id?: string; fromUtc?: string; toUtc?: string }> }; result?: unknown };
  };
  expect(beforeValidationBody.data?.reservation?.windows).toHaveLength(2);
  expect(beforeValidationBody.data?.result).toBeNull();
  const jobFile = path.join(dataRoot, "strategy-search", "jobs", `${jobId}.json`);
  const jobBefore = JSON.parse(fs.readFileSync(jobFile, "utf8")) as { checkpoint?: unknown; status?: string };
  expect(jobBefore.status).toBe("completed");

  const sessionId = `agent_real_holdout_${Math.random().toString(36).slice(2, 10)}`;
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
    key: "rextora.agent.v2.sessionId",
    value: sessionId,
  });
  await page.goto(`/dashboard?jobId=${encodeURIComponent(jobId!)}`);
  await page.getByTestId("global-agent-fab").click();
  const drawer = page.getByTestId("global-agent-drawer");
  const input = drawer.getByTestId("agent-input-textarea");
  if (nonChampionIndex >= 0) {
    const blockedQuery = `후보 ${nonChampionRank}번의 예약된 독립 검증을 진행해줘`;
    const blockedResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === blockedQuery,
    );
    await input.fill(blockedQuery);
    await drawer.getByTestId("agent-input-send").click();
    const blockedResponse = await blockedResponsePromise;
    const blockedText = await blockedResponse.text();
    expect(blockedResponse.ok(), blockedText).toBe(true);
    const blockedBody = JSON.parse(blockedText) as {
      conversationRoute?: { requestedWriteTools?: string[]; requiresApproval?: boolean };
      proposedAction?: unknown;
      executionResult?: unknown;
    };
    expect(blockedBody.conversationRoute).toMatchObject({ requestedWriteTools: [], requiresApproval: false });
    expect(blockedBody.proposedAction ?? null).toBeNull();
    expect(blockedBody.executionResult).toBeUndefined();
    await expect(drawer.getByText(/고정된 합격 후보/).last()).toBeVisible();
  }
  const query = `후보 ${candidateRank}번의 예약된 독립 검증을 진행해줘`;
  await input.fill(query);
  const planResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === query,
  );
  await drawer.getByTestId("agent-input-send").click();
  const planResponse = await planResponsePromise;
  const planText = await planResponse.text();
  expect(planResponse.ok(), planText).toBe(true);
  const planBody = JSON.parse(planText) as {
    conversationRoute?: { mode?: string; requestedReadTools?: string[]; requestedWriteTools?: string[]; requiresApproval?: boolean };
    proposedAction?: { requiresApproval?: boolean; parameters?: { toolPlan?: Array<{ toolId?: string; arguments?: Record<string, unknown>; requiresApproval?: boolean }> } } | null;
    executionResult?: unknown;
  };
  expect(planBody.conversationRoute).toMatchObject({
    mode: "PLAN_AND_APPROVE",
    requestedReadTools: ["research.summary"],
    requestedWriteTools: ["research.validate_candidate"],
  });
  expect(planBody.proposedAction?.requiresApproval).toBe(true);
  expect(planBody.executionResult).toBeUndefined();
  expect(planBody.proposedAction?.parameters?.toolPlan).toEqual(expect.arrayContaining([
    expect.objectContaining({
      toolId: "research.validate_candidate",
      requiresApproval: true,
      arguments: expect.objectContaining({
        jobId,
        candidateRank,
        expectedIteration: candidate?.iteration,
        expectedParamsHash: candidate?.paramsHash,
      }),
    }),
  ]));
  const approval = drawer.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  const approvalResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const approvalResponse = await approvalResponsePromise;
  const approvalText = await approvalResponse.text();
  expect(approvalResponse.ok(), approvalText).toBe(true);
  const approvalBody = JSON.parse(approvalText) as { executionResult?: { executionStatus?: string } };
  expect(approvalBody.executionResult?.executionStatus).toBe("succeeded");

  const validationResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/held-out-validation`);
  expect(validationResponse.ok(), await validationResponse.text()).toBe(true);
  const validationEnvelope = await validationResponse.json() as {
    data?: {
      result?: {
        status?: string;
        jobId?: string;
        candidate?: { candidateId?: string; iteration?: number; paramsHash?: string };
        recommendationEligible?: boolean;
        holdoutEvidence?: Array<{ status?: string; candleCount?: number; candleSha256?: string }>;
        evaluation?: { windows?: Array<{ metrics?: { trades?: number } }> };
      };
    };
  };
  expect(validationEnvelope.data?.result).toMatchObject({
    jobId,
    candidate: { iteration: candidate!.iteration, paramsHash: candidate!.paramsHash },
  });
  expect(validationEnvelope.data?.result?.status).toMatch(/^(evaluated|insufficient_evidence)$/);
  expect(validationEnvelope.data?.result?.recommendationEligible).toBe(false);
  expect(validationEnvelope.data?.result?.holdoutEvidence).toHaveLength(2);
  expect(validationEnvelope.data?.result?.holdoutEvidence?.every((evidence) =>
    (evidence.candleCount ?? 0) > 0 && /^[a-f0-9]{64}$/i.test(evidence.candleSha256 ?? ""),
  )).toBe(true);
  expect(validationEnvelope.data?.result?.evaluation?.windows).toHaveLength(2);

  const jobAfter = JSON.parse(fs.readFileSync(jobFile, "utf8")) as { checkpoint?: unknown; status?: string };
  expect(jobAfter.status).toBe("completed");
  expect(jobAfter.checkpoint).toEqual(jobBefore.checkpoint);
  const heldOutArtifact = JSON.parse(fs.readFileSync(
    path.join(dataRoot, "strategy-search", "jobs", `${jobId}.heldout-validation.json`),
    "utf8",
  )) as {
    jobId?: string;
    ownerUserId?: string;
    candidate?: { candidateId?: string; iteration?: number; paramsHash?: string };
    evaluation?: { candidateId?: string; paramsHash?: string };
    recommendationEligible?: boolean;
  };
  expect(heldOutArtifact).toMatchObject({
    jobId,
    ownerUserId,
    recommendationEligible: false,
    candidate: {
      candidateId: validationEnvelope.data?.result?.candidate?.candidateId,
      iteration: candidate!.iteration,
      paramsHash: candidate!.paramsHash,
    },
    evaluation: {
      candidateId: validationEnvelope.data?.result?.candidate?.candidateId,
      paramsHash: candidate!.paramsHash,
    },
  });
  const reportQuery = "연구 현황 알려줘";
  await input.fill(reportQuery);
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuery,
  );
  await drawer.getByTestId("agent-input-send").click();
  const reportResponse = await reportResponsePromise;
  expect(reportResponse.ok(), await reportResponse.text()).toBe(true);
  const report = await reportResponse.json() as {
    researchReport?: {
      candidateReviewPolicy?: { eligibleCandidateCount?: number };
      candidates?: Array<{ rank?: number; name?: string; symbol?: string; timeframe?: string; reviewEligibilityKo?: string; reviewBlockersKo?: string[] }>;
      recommendationDecision?: { kind?: string; candidateRank?: number | null };
      nextActionKo?: string;
      validation?: { statusKo?: string; checks?: Array<{ labelKo?: string; statusKo?: string }>; missingEvidenceKo?: string[] };
      heldOutValidation?: {
        statusKo?: string;
        candidate?: { rank?: number; name?: string; symbol?: string; timeframe?: string } | null;
        sampleSufficient?: boolean | null;
        riskCriteriaPassed?: boolean | null;
        minimumTradesPerSymbol?: number | null;
        failedCriteriaKo?: string[];
        capturedWindowCount?: number;
        evaluatedWindows?: Array<{ tradeCount?: number; totalReturn?: number | null; mdd?: number | null }>;
      };
    };
  };
  expect(report.researchReport?.candidateReviewPolicy?.eligibleCandidateCount).toBe(0);
  expect(report.researchReport?.recommendationDecision).toMatchObject({ kind: "NO_RECOMMENDATION", candidateRank: null });
  expect(report.researchReport?.validation?.statusKo).toBe("근거 부족");
  const heldOutReport = report.researchReport?.heldOutValidation;
  const linkedReportCandidate = report.researchReport?.candidates?.find(
    (entry) => entry.rank === candidateRank,
  );
  expect(heldOutReport?.candidate).toMatchObject({
    rank: candidateRank,
    name: linkedReportCandidate?.name,
    symbol: linkedReportCandidate?.symbol,
    timeframe: linkedReportCandidate?.timeframe,
  });
  expect(JSON.stringify(heldOutReport)).not.toContain(candidate!.paramsHash);
  expect(JSON.stringify(heldOutReport)).not.toContain(heldOutArtifact.candidate?.candidateId ?? "__absent__");
  expect(heldOutReport?.statusKo).toMatch(/^(평가 완료|근거 부족)$/);
  expect(heldOutReport?.capturedWindowCount).toBe(2);
  expect(heldOutReport?.minimumTradesPerSymbol).toBeGreaterThan(0);
  expect(heldOutReport?.sampleSufficient).toBe(
    heldOutReport?.evaluatedWindows?.every((window) =>
      typeof window.tradeCount === "number" &&
      window.tradeCount >= (heldOutReport.minimumTradesPerSymbol ?? Number.POSITIVE_INFINITY),
    ),
  );
  expect(typeof heldOutReport?.riskCriteriaPassed).toBe("boolean");
  if (heldOutReport?.sampleSufficient === false) {
    expect(report.researchReport?.nextActionKo).toContain("거래 표본이 부족합니다");
    expect(report.researchReport?.nextActionKo).toContain("후보 추천과 Paper 준비를 보류합니다");
    expect(heldOutReport.failedCriteriaKo?.every((reason) =>
      !/MIN_TOTAL_RETURN|MIN_TRADE_COUNT|MAX_MDD/.test(reason),
    )).toBe(true);
  } else if (heldOutReport?.riskCriteriaPassed === false) {
    expect(report.researchReport?.nextActionKo).toContain("통과하지 못했습니다");
    expect(report.researchReport?.nextActionKo).toContain("재탐색하지 말고");
    expect(report.researchReport?.nextActionKo).toContain("새로 분리한 미사용 구간");
    expect(heldOutReport.failedCriteriaKo?.length).toBeGreaterThan(0);
    expect(heldOutReport.failedCriteriaKo?.every((reason) =>
      reason.includes("기준") && !/MIN_TOTAL_RETURN|MIN_TRADE_COUNT|MAX_MDD/.test(reason),
    )).toBe(true);
  } else {
    expect(heldOutReport?.failedCriteriaKo).toEqual([]);
    if (heldOutReport?.riskCriteriaPassed === true) {
      expect(report.researchReport?.nextActionKo).toContain("기준은 통과했지만");
      expect(report.researchReport?.nextActionKo).toContain("재사용하지 말고");
    } else {
      expect(report.researchReport?.nextActionKo).toContain("증거를 확인하지 못했습니다");
      expect(report.researchReport?.nextActionKo).toContain("통과로 간주");
    }
  }
  expect(report.researchReport?.heldOutValidation?.evaluatedWindows).toHaveLength(2);
  expect(report.researchReport?.heldOutValidation?.evaluatedWindows?.every((window) =>
    typeof window.tradeCount === "number" && window.tradeCount >= 0 &&
    typeof window.totalReturn === "number" && typeof window.mdd === "number",
  )).toBe(true);
  expect(report.researchReport?.candidates).toEqual(expect.arrayContaining([
    expect.objectContaining({
      rank: candidateRank,
      reviewEligibilityKo: "사용자 검토 기준 미충족",
      reviewBlockersKo: expect.arrayContaining([
        "동일 후보의 완료 저장 백테스트를 확인하지 못했습니다.",
        "워크포워드 모든 구간이 완료되지 않았습니다.",
      ]),
    }),
  ]));
  const heldOutCandidateReport = report.researchReport?.candidates?.find((entry) => entry.rank === candidateRank);
  expect(heldOutCandidateReport?.reviewBlockersKo).not.toContain("동일 후보의 독립 예약 구간 평가가 완료되지 않았습니다.");

  const taskLedgerDir = path.join(dataRoot, "agent-tasks");
  const taskLedgers = fs.readdirSync(taskLedgerDir)
    .filter((file) => file.endsWith(".json"))
    .map((file) => JSON.parse(fs.readFileSync(path.join(taskLedgerDir, file), "utf8")) as {
    tasks?: Array<{
      state?: string;
      engineRefs?: { searchJobId?: string | null };
      steps?: Array<{ status?: string }>;
    }>;
    });
  const taskLedger = taskLedgers.find((ledger) =>
    ledger.tasks?.some((task) => task.engineRefs?.searchJobId === jobId),
  );
  const completedResearchTask = taskLedger?.tasks?.find((task) => task.engineRefs?.searchJobId === jobId);
  expect(completedResearchTask?.state).toBe("completed");
  expect(completedResearchTask?.steps?.length).toBeGreaterThan(0);
  expect(completedResearchTask?.steps?.every((step) => step.status === "completed")).toBe(true);

  const sessionResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId)}`,
  );
  expect(sessionResponse.ok(), await sessionResponse.text()).toBe(true);
  const sessionEnvelope = await sessionResponse.json() as {
    session?: { taskQueueSummary?: { pendingCommandCount?: number; summaryKo?: string } };
  };
  expect(sessionEnvelope.session?.taskQueueSummary).toMatchObject({
    pendingCommandCount: 0,
    summaryKo: "현재 작업이 완료됐습니다.",
  });

  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);
  await persistHeldOutAcceptanceArtifact("heldout-candidate-validation-outcome.json", {
    jobId,
    outcome: "HELDOUT_VALIDATION_COMPLETED_WITH_RECOMMENDATION_WITHHELD",
    candidate: validationEnvelope.data?.result?.candidate ?? null,
    status: validationEnvelope.data?.result?.status ?? null,
    recommendationEligible: validationEnvelope.data?.result?.recommendationEligible ?? null,
    holdoutEvidence: validationEnvelope.data?.result?.holdoutEvidence ?? [],
    evaluatedWindows: validationEnvelope.data?.result?.evaluation?.windows ?? [],
    reportReviewEligibility: heldOutCandidateReport?.reviewEligibilityKo ?? null,
    reportReviewBlockers: heldOutCandidateReport?.reviewBlockersKo ?? [],
    validationStatus: report.researchReport?.validation?.statusKo ?? null,
    missingEvidence: report.researchReport?.validation?.missingEvidenceKo ?? [],
    paperOrderLedgerUnchanged: true,
  });
});
