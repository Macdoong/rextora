import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../../components/rextora/strategySearch/formDefaults";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

test("real bounded Search candidates receive one fixed, non-recommendation held-out comparison", async ({ page }) => {
  test.setTimeout(360_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  const paperBefore = snapshotPaperOrderLedger(dataRoot);
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const end = new Date();
  end.setUTCDate(end.getUTCDate() - 14);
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
  form.searchName = "[격리 실행] 실제 데이터 고정 후보 독립 비교";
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
  const body = operatorFormToCreateBody(form);
  body.researchObjectiveKo = `격리된 실제 Binance BTCUSDT 15분봉 데이터에서 최대 20회 실험을 수행합니다. 승자나 추천을 만들지 않습니다. 학습 ${form.availableFromDate}~${trainingEnd.toISOString().slice(0, 10)}, 검증 ${holdoutStart.toISOString().slice(0, 10)}~${holdoutEnd.toISOString().slice(0, 10)}.`;
  body.evaluationWindows = [{
    id: "frozen-training-window",
    label: "사전 지정 학습 구간",
    fromOpenTime: toOpenTime(trainingStart),
    toOpenTime: toOpenTime(trainingEnd),
    requiredForPass: true,
  }];
  body.heldOutValidationWindows = [
    { fromOpenTime: toOpenTime(holdoutStart), toOpenTime: toOpenTime(new Date(holdoutMiddle.getTime() - 15 * 60_000)) },
    { fromOpenTime: toOpenTime(holdoutMiddle), toOpenTime: toOpenTime(holdoutEnd) },
  ];
  body.dataRef = { source: "binance_historical", availableFrom: toOpenTime(trainingStart), availableTo: toOpenTime(holdoutEnd) };
  body.passPolicy.thresholds = { minTradeCount: 10, minTotalReturn: 0, maxMdd: -0.25, minWinRate: null };
  body.operatorPlan.candidateBudget = 20;
  body.operatorPlan.maxExperiments = 20;
  body.operatorPlan.stageBatchSize = 20;
  body.operatorPlan.maxRuntimeMs = 300_000;

  const createdResponse = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: body,
    headers: { "Idempotency-Key": `e2e-heldout-candidate-set-${randomUUID()}` },
  });
  expect(createdResponse.status(), await createdResponse.text()).toBe(201);
  const created = await createdResponse.json() as { data?: { id?: string; ownerUserId?: string; status?: string; heldOutValidationReserved?: boolean } };
  const jobId = created.data?.id;
  expect(created.data).toMatchObject({ ownerUserId, status: "queued", heldOutValidationReserved: true });
  const start = await page.request.post(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/start`);
  expect(start.ok(), await start.text()).toBe(true);
  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const envelope = await response.json() as { data?: { status?: string } };
    return envelope.data?.status ?? "missing";
  }, { timeout: 300_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const [summaryResponse, detailResponse, trialsResponse] = await Promise.all([
    page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/results-summary`),
    page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`),
    page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`),
  ]);
  expect(summaryResponse.ok(), await summaryResponse.text()).toBe(true);
  expect(detailResponse.ok(), await detailResponse.text()).toBe(true);
  expect(trialsResponse.ok(), await trialsResponse.text()).toBe(true);
  const summary = await summaryResponse.json() as { data?: { top10?: Array<{ candidateId?: string; iteration?: number; paramsHash?: string; finalRecommendable?: boolean; rankingCompatibilityGroup?: string | null }> } };
  const detail = await detailResponse.json() as { data?: { ownerUserId?: string } };
  const trials = await trialsResponse.json() as { data?: { total?: number } };
  expect(trials.data?.total).toBe(20);
  expect(detail.data?.ownerUserId).toBe(ownerUserId);
  const cards = summary.data?.top10 ?? [];
  const compatible = cards.flatMap((candidate, index) => candidate.finalRecommendable === true &&
    candidate.candidateId && Number.isSafeInteger(candidate.iteration) && candidate.paramsHash &&
    candidate.rankingCompatibilityGroup
      ? [{ candidateRank: index + 1, candidateId: candidate.candidateId, iteration: candidate.iteration!, paramsHash: candidate.paramsHash, group: candidate.rankingCompatibilityGroup }]
      : []);
  const group = compatible.find((candidate) => candidate.group)?.group;
  const candidates = compatible.filter((candidate) => candidate.group === group).slice(0, 2)
    .map(({ candidateRank, candidateId, iteration, paramsHash }) => ({ candidateRank, candidateId, iteration, paramsHash }));
  expect(candidates, "real Search must produce two exact frozen final candidates in one compatibility group").toHaveLength(2);

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/strategy-search?jobId=${encodeURIComponent(jobId!)}`);
  const panel = page.getByTestId("ss-heldout-panel");
  await expect(panel).toBeVisible({ timeout: 20_000 });
  const candidateCheckboxes = panel.getByTestId("ss-heldout-set-candidate");
  for (const candidate of candidates) {
    const label = panel.locator("label").filter({ hasText: `Top ${candidate.candidateRank} · 반복 ${candidate.iteration + 1}` });
    await label.locator("input").check();
  }
  await expect(panel.getByTestId("ss-heldout-candidate-set-run")).toBeEnabled();
  const fab = page.getByTestId("global-agent-fab");
  await fab.click();
  const drawer = page.getByTestId("global-agent-drawer");
  const compareQuery = "선택한 후보 1번과 후보 2번을 예약 구간에서 비교 검증해줘";
  await drawer.getByTestId("agent-input-textarea").fill(compareQuery);
  const planResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === compareQuery,
  );
  await drawer.getByTestId("agent-input-send").click();
  const planResponse = await planResponsePromise;
  const planText = await planResponse.text();
  expect(planResponse.ok(), planText).toBe(true);
  const plan = JSON.parse(planText) as {
    conversationRoute?: { mode?: string; requestedWriteTools?: string[] };
    proposedAction?: { parameters?: { toolPlan?: Array<{ toolId?: string; arguments?: Record<string, unknown> }> } } | null;
  };
  expect(plan.conversationRoute).toMatchObject({ mode: "PLAN_AND_APPROVE", requestedWriteTools: ["research.validate_candidate_set"] });
  expect(plan.proposedAction?.parameters?.toolPlan?.[0]).toMatchObject({
    toolId: "research.validate_candidate_set",
    arguments: { candidates },
  });
  const approval = drawer.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  const executionPromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const executionResponse = await executionPromise;
  const executionText = await executionResponse.text();
  expect(executionResponse.ok(), executionText).toBe(true);
  const execution = JSON.parse(executionText) as { executionResult?: { executionStatus?: string }; conclusionKo?: string };
  expect(execution.executionResult?.executionStatus).toBe("succeeded");
  expect(execution.conclusionKo).toContain("후보별 비교 근거");
  expect(execution.conclusionKo).toContain("우승 후보를 선정하거나 추천");

  const validationUrl = `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/held-out-validation`;
  const validationResponse = await page.request.get(validationUrl);
  expect(validationResponse.ok(), await validationResponse.text()).toBe(true);
  const validation = await validationResponse.json() as {
    data?: {
      candidateSetResult?: {
        status?: string;
        recommendationEligible?: boolean;
        holdoutEvidence?: Array<{ symbol?: string; candleCount?: number; candleSha256?: string }>;
        candidates?: Array<{
          rank?: number;
          status?: string;
          evaluatedWindows?: Array<{ symbol?: string; tradeCount?: number; totalReturn?: number | null; mdd?: number | null }>;
        }>;
      };
    };
  };
  const candidateSetResult = validation.data?.candidateSetResult;
  expect(candidateSetResult).toMatchObject({ status: "completed", recommendationEligible: false });
  expect(candidateSetResult?.candidates).toHaveLength(2);
  expect(candidateSetResult?.candidates?.every((candidate) => ["evaluated", "insufficient_evidence"].includes(candidate.status ?? ""))).toBe(true);
  expect(candidateSetResult?.candidates?.map((candidate) => candidate.rank)).toEqual(candidates.map((candidate) => candidate.candidateRank));
  expect(candidateSetResult?.candidates?.every((candidate) => candidate.evaluatedWindows?.length === 2)).toBe(true);
  const candidateSetPath = path.join(dataRoot, "strategy-search", "jobs", `${jobId}.heldout-candidate-set.json`);
  const persistedCandidateSet = JSON.parse(fs.readFileSync(candidateSetPath, "utf8")) as {
    recommendationEligible?: boolean;
    candidates?: Array<{ candidateRank?: number; candidate?: { paramsHash?: string }; status?: string }>;
  };
  expect(persistedCandidateSet.recommendationEligible).toBe(false);
  expect(persistedCandidateSet.candidates?.map((candidate) => ({ rank: candidate.candidateRank, paramsHash: candidate.candidate?.paramsHash })))
    .toEqual(candidates.map((candidate) => ({ rank: candidate.candidateRank, paramsHash: candidate.paramsHash })));
  expect(candidateSetResult?.holdoutEvidence).toHaveLength(2);
  expect(candidateSetResult?.holdoutEvidence?.every((evidence) => evidence.symbol === "BTCUSDT" && (evidence.candleCount ?? 0) > 0 && /^[a-f0-9]{64}$/i.test(evidence.candleSha256 ?? ""))).toBe(true);
  await page.reload();
  await expect(page.getByTestId("ss-heldout-candidate-set-result")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("ss-heldout-candidate-set-result")).toContainText("완료");
  await page.getByTestId("global-agent-fab").click();
  const reportDrawer = page.getByTestId("global-agent-drawer");
  const reportQuery = "연구 현황 알려줘";
  await reportDrawer.getByTestId("agent-input-textarea").fill(reportQuery);
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuery,
  );
  await reportDrawer.getByTestId("agent-input-send").click();
  const reportResponse = await reportResponsePromise;
  const reportText = await reportResponse.text();
  expect(reportResponse.ok(), reportText).toBe(true);
  const report = JSON.parse(reportText) as { researchReport?: { heldOutCandidateSetValidation?: { status?: string; recommendationEligible?: boolean; winnerSelected?: boolean; candidates?: Array<{ rank?: number; status?: string; sampleSufficient?: boolean | null }> } | null } };
  expect(report.researchReport?.heldOutCandidateSetValidation).toMatchObject({
    status: "completed",
    recommendationEligible: false,
    winnerSelected: false,
    candidates: candidateSetResult?.candidates?.map((candidate) => ({
      rank: candidate.rank,
      status: candidate.status,
      sampleSufficient: candidate.status === "evaluated",
    })),
  });
  expect(reportText).not.toContain("paramsHash");
  await expect(page.getByTestId("agent-research-report-summary")).toBeVisible();
  await page.getByText("상세 연구 보고서 보기").last().click();
  await expect(page.getByTestId("agent-research-report-candidate-set-validation")).toBeVisible();
  await page.addScriptTag({ content: fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8") });
  const scanReport = async (viewportName: string) => {
    const accessibility = await page.evaluate(async () => {
      const runner = (window as Window & { axe?: { run: (context: Element, options: unknown) => Promise<{ violations: Array<{ id: string; impact: string | null; help: string; nodes: Array<{ target: string[]; failureSummary?: string }> }> }> } }).axe;
      if (!runner) throw new Error("axe did not initialize");
      const drawer = document.querySelector('[data-testid="global-agent-drawer"]');
      if (!(drawer instanceof Element)) throw new Error("AI Desk report drawer is unavailable");
      return runner.run(drawer, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      });
    });
    const violations = accessibility.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      nodes: violation.nodes.map((node) => ({ target: node.target, failureSummary: node.failureSummary })),
    }));
    expect(violations, `${viewportName} AI Desk report accessibility violations: ${JSON.stringify(violations)}`).toEqual([]);
  };
  await scanReport("desktop");
  await page.setViewportSize({ width: 390, height: 844 });
  await scanReport("mobile");
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperBefore);

  const evidence = {
    jobId,
    ownerUserId,
    source: "actual Binance historical BTCUSDT 15m candles",
    evaluatedTrials: trials.data?.total,
    frozenCandidateRanks: candidates.map((candidate) => candidate.candidateRank),
    heldOutEvidence: candidateSetResult?.holdoutEvidence,
    candidates: candidateSetResult?.candidates?.map((candidate) => ({ rank: candidate.rank, status: candidate.status, windows: candidate.evaluatedWindows })),
    recommendationEligible: candidateSetResult?.recommendationEligible,
    paperOrderLedgerUnchanged: true,
  };
  const artifactPath = path.join(process.cwd(), "tmp", "codex-master-run", "acceptance-evidence", jobId!, "real-heldout-candidate-set.json");
  fs.mkdirSync(path.dirname(artifactPath), { recursive: true });
  fs.writeFileSync(artifactPath, JSON.stringify(evidence, null, 2), { mode: 0o600 });
  await test.info().attach("real-heldout-candidate-set.json", { body: Buffer.from(JSON.stringify(evidence, null, 2)), contentType: "application/json" });
});
