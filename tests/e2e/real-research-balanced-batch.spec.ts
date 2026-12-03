import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import { getPersistedJitterPassStatus } from "../../src/lib/rextora/strategySearch/persistedJitterGate";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("bounded balanced Search runs real stress and jitter trials and reports only persisted candidates", async ({ page }) => {
  test.setTimeout(360_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));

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
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 60);
  const form = createDefaultOperatorFormState();
  form.searchName = "[격리 실행] 균형형 20회 스트레스·민감도 탐색";
  form.symbol = "BTCUSDT";
  form.timeframe = "15m";
  form.periodPreset = "custom";
  form.availableFromDate = start.toISOString().slice(0, 10);
  form.availableToDate = end.toISOString().slice(0, 10);
  form.depthProfile = "fast";
  form.qualificationProfile = "balanced";
  form.candidateBudgetOverride = "20";
  form.maxExperimentsOverride = "20";
  form.maxRuntimeMinutesOverride = "5";
  form.stressEnabled = true;
  form.jitterEnabled = true;
  form.jitterSamples = 2;
  const createBody = operatorFormToCreateBody(form);
  createBody.researchObjectiveKo =
    "격리 균형형 연구: BTCUSDT 15분봉, 최소 거래 10회, 최소 수익률 0% 이상, 최대 낙폭 25% 이하. 60일 과거 데이터에서 비용 스트레스와 파라미터 민감도를 포함해 최대 20회, 5분 이내 탐색합니다.";
  expect(createBody.operatorPlan.candidateBudget).toBe(20);
  expect(createBody.operatorPlan.maxExperiments).toBe(20);
  expect(createBody.passPolicy.thresholds).toMatchObject({
    minTradeCount: 10,
    minTotalReturn: 0,
    maxMdd: -0.25,
  });
  expect(createBody.costStressScenarios.length).toBeGreaterThan(0);
  expect(createBody.jitterConfig).toMatchObject({
    enabled: true,
    sampleCount: 2,
    minimumPassRate: 0.5,
    maximumScoreDropRatio: 0.35,
  });

  const createdResponse = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: createBody,
    headers: { "Idempotency-Key": `e2e-balanced-batch-${randomUUID()}` },
  });
  expect(createdResponse.status(), await createdResponse.text()).toBe(201);
  const created = await createdResponse.json() as {
    data?: { id?: string; ownerUserId?: string; status?: string; config?: { maxIterations?: number } };
  };
  const jobId = created.data?.id;
  expect(jobId).toBeTruthy();
  expect(created.data).toMatchObject({ ownerUserId, status: "queued", config: { maxIterations: 20 } });

  const startResponse = await page.request.post(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/start`,
  );
  expect(startResponse.ok(), await startResponse.text()).toBe(true);
  let terminal: { status?: string; completionReason?: string; failureMessage?: string | null } | null = null;
  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: typeof terminal };
    terminal = body.data ?? null;
    return terminal?.status ?? "missing";
  }, { timeout: 300_000, intervals: [500, 1000, 2000] }).toBe("completed");
  expect(terminal?.completionReason, terminal?.failureMessage ?? "Search must terminate at its bounded experiment budget")
    .toBe("MAX_CANDIDATE_BUDGET");

  const trialsResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`,
  );
  expect(trialsResponse.ok()).toBe(true);
  const trialsEnvelope = await trialsResponse.json() as {
    data?: { total?: number; trials?: Array<{
      iteration?: number;
      candidateId?: string;
      paramsHash?: string;
      passed?: boolean;
      trades?: number | null;
      stressPassed?: boolean | null;
      jitterPassed?: boolean | null;
      jitterEnabled?: boolean | null;
    }> };
  };
  const trials = trialsEnvelope.data?.trials ?? [];
  expect(trialsEnvelope.data?.total).toBe(20);
  expect(trials).toHaveLength(20);
  expect(new Set(trials.map((trial) => trial.iteration)).size).toBe(20);
  expect(trials.every((trial) => /^[a-f0-9]{12,64}$/i.test(trial.paramsHash ?? ""))).toBe(true);
  expect(trials.every((trial) => trial.jitterEnabled === true)).toBe(true);

  const trialDir = path.join(dataRoot, "strategy-search", "trials", jobId!);
  const persistedFiles = fs.readdirSync(trialDir).filter((name) => /^\d{8}\.json$/.test(name)).sort();
  expect(persistedFiles).toHaveLength(20);
  const persistedTrials = new Map<number, {
    paramsHash?: string;
    score?: number | null;
    passed?: boolean;
    windowResults?: Array<{ trades?: number; totalReturn?: number; mdd?: number }>;
    costStressResults?: Array<{ scenarioId?: string; passed?: boolean }>;
    jitterResults?: Array<{ sampleIndex?: number; paramsHash?: string; passed?: boolean; score?: number }>;
    researchEvaluationIdentity?: Record<string, unknown> | null;
    researchEvaluationHash?: string | null;
  }>();
  for (const file of persistedFiles) {
    const persisted = JSON.parse(fs.readFileSync(path.join(trialDir, file), "utf8")) as {
      iteration?: number;
      paramsHash?: string;
      passed?: boolean;
      windowResults?: Array<{ trades?: number; totalReturn?: number; mdd?: number }>;
      costStressResults?: Array<{ scenarioId?: string; passed?: boolean }>;
      jitterResults?: Array<{ sampleIndex?: number; paramsHash?: string; passed?: boolean; score?: number }>;
      score?: number | null;
      researchEvaluationIdentity?: Record<string, unknown> | null;
      researchEvaluationHash?: string | null;
    };
    expect(Number.isInteger(persisted.iteration)).toBe(true);
    persistedTrials.set(persisted.iteration!, persisted);
    const apiTrial = trials.find((trial) => trial.iteration === persisted.iteration);
    expect(apiTrial).toMatchObject({
      paramsHash: persisted.paramsHash,
    });
    expect(persisted.windowResults?.length).toBeGreaterThan(0);
    expect(persisted.costStressResults).toHaveLength(createBody.costStressScenarios.length);
    expect(persisted.jitterResults).toHaveLength(2);
    expect(apiTrial?.stressPassed).toBe(persisted.costStressResults?.every((result) => result.passed));
    expect(apiTrial?.jitterPassed).toBe(getPersistedJitterPassStatus({
      paramsHash: persisted.paramsHash ?? "",
      score: persisted.score ?? null,
      jitterResults: persisted.jitterResults ?? [],
      researchEvaluationIdentity: persisted.researchEvaluationIdentity ?? null,
      researchEvaluationHash: persisted.researchEvaluationHash ?? null,
    }));
  }

  const evidenceDir = path.join(dataRoot, "strategy-search", "jobs", `${jobId}.data-evidence`);
  const evidenceFiles = fs.readdirSync(evidenceDir).filter((name) => name.endsWith(".json"));
  expect(evidenceFiles.length).toBeGreaterThan(0);
  const evidenceAttempts = evidenceFiles.map((name) => JSON.parse(
    fs.readFileSync(path.join(evidenceDir, name), "utf8"),
  ) as { status?: string; source?: string; windows?: Array<{ candleCount?: number; candleSha256?: string }> });
  const capturedEvidence = evidenceAttempts.find((attempt) =>
    attempt.status === "captured" && attempt.source === "binance_historical" &&
    attempt.windows?.some((window) => (window.candleCount ?? 0) > 0 && /^[a-f0-9]{64}$/i.test(window.candleSha256 ?? "")),
  );
  expect(capturedEvidence).toBeTruthy();

  const summaryResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/results-summary`,
  );
  expect(summaryResponse.ok()).toBe(true);
  const summaryEnvelope = await summaryResponse.json() as {
    data?: {
      counts?: { evaluatedStrategies?: number; recommendationEligibleStrategies?: number };
      top10?: Array<{ iteration?: number; paramsHash?: string; finalRecommendable?: boolean }>;
    };
  };
  const summary = summaryEnvelope.data;
  expect(summary?.counts?.evaluatedStrategies).toBe(20);
  for (const candidate of summary?.top10 ?? []) {
    const trial = persistedTrials.get(candidate.iteration ?? -1);
    expect(trial?.passed).toBe(true);
    expect(trial?.paramsHash).toBe(candidate.paramsHash);
  }
  expect(summary?.counts?.recommendationEligibleStrategies ?? 0).toBeGreaterThanOrEqual(
    summary?.top10?.filter((candidate) => candidate.finalRecommendable === true).length ?? 0,
  );

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/dashboard?jobId=${encodeURIComponent(jobId!)}`);
  await page.getByTestId("global-agent-fab").click();
  const drawer = page.getByTestId("global-agent-drawer");
  const query = "이 탐색 결과와 실제 검증 상태 및 후보 유무를 설명해줘";
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === query,
  );
  await drawer.getByTestId("agent-input-textarea").fill(query);
  await drawer.getByTestId("agent-input-send").click();
  const reportResponse = await reportResponsePromise;
  const reportText = await reportResponse.text();
  expect(reportResponse.ok(), reportText).toBe(true);
  const reportBody = JSON.parse(reportText) as {
    conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
    researchReport?: {
      experiments?: { persistedTrialCount?: number; evaluatedCount?: number };
      candidates?: Array<{
        evidenceRef?: string;
        reviewToken?: string;
        reviewEligibilityKo?: string;
        recommendationSelectionKo?: string;
        reviewBlockersKo?: string[];
        paperPreparationAvailable?: boolean;
        metrics?: { totalReturn?: number | null; mdd?: number | null; tradeCount?: number | null };
      }>;
      rejectedTrials?: Array<{ attempt?: number; rejectionReasonsKo?: string[]; searchChecks?: { costStress?: string; parameterSensitivity?: string } }>;
      candidateReviewPolicy?: { version?: string; eligibleCandidateCount?: number };
      recommendationDecision?: { kind?: string; candidateRank?: number | null };
      recommendationPolicyKo?: string;
      nextActionKo?: string;
    } | null;
  };
  expect(reportBody.conversationRoute?.requestedReadTools).toContain("research.summary");
  expect(reportBody.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
  expect(reportBody.researchReport).not.toHaveProperty("source");
  expect(reportBody.researchReport?.experiments).toMatchObject({ persistedTrialCount: 20, evaluatedCount: 20 });
  expect(reportBody.researchReport?.candidates?.length ?? 0).toBeLessThanOrEqual(10);
  expect(reportBody.researchReport?.candidateReviewPolicy).toMatchObject({
    version: "candidate-review-v1",
    eligibleCandidateCount: 0,
  });
  expect(reportBody.researchReport?.recommendationDecision).toMatchObject({
    kind: "NO_RECOMMENDATION",
    candidateRank: null,
  });
  expect(reportBody.researchReport?.recommendationPolicyKo).toContain(
    "유일한 비지배 후보가 남으면 다음 단계의 AI 연구 우선 검토 후보로 제안하고",
  );
  expect(reportBody.researchReport?.recommendationPolicyKo).toContain(
    "여러 후보가 남으면 임의의 승자를 정하지 않고 비교 선택지로 제시합니다",
  );
  expect(reportBody.researchReport?.recommendationPolicyKo).toContain(
    "임의 가중 점수는 만들지 않습니다",
  );
  expect(reportBody.researchReport?.nextActionKo).toBe(
    "추천할 후보가 없습니다. 현재 저장된 증거에서 독립 검증 대상을 확인하지 못했습니다.",
  );
  expect(JSON.stringify(reportBody.researchReport)).not.toContain(jobId!);
  for (const candidate of reportBody.researchReport?.candidates ?? []) {
    expect(candidate).not.toHaveProperty("evidenceRef");
    expect(candidate.reviewToken).toBeTruthy();
    expect(candidate.reviewEligibilityKo).toBe("사용자 검토 기준 미충족");
    expect(candidate.recommendationSelectionKo).toContain("추천 목록에서 제외");
    expect(candidate.reviewBlockersKo?.length).toBeGreaterThan(0);
    expect(candidate.paperPreparationAvailable).toBe(false);
  }
  for (const rejected of reportBody.researchReport?.rejectedTrials ?? []) {
    expect(persistedTrials.get((rejected.attempt ?? 0) - 1)?.passed).toBe(false);
    expect(rejected.rejectionReasonsKo?.length).toBeGreaterThan(0);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const reportCard = drawer.getByTestId("agent-research-report-summary").last();
  await expect(reportCard).toBeVisible();
  await expect(reportCard).toContainText("추천 없음");
  await reportCard.getByTestId("agent-research-report-details").locator("summary").click();
  await expect(reportCard.getByTestId("agent-research-report-body")).toContainText("검증");
});
