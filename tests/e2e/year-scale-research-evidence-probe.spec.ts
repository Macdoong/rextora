import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import {
  formatCustomerFailureReasonKo,
  mapCustomerFailureReasonCodes,
} from "../../src/lib/rextora/strategySearch/activityTelemetry";
import { SAMPLE_MIN_TRADES } from "../../src/lib/rextora/backtest/statusThresholds";
import { sanitizePrimaryUserText } from "../../src/lib/rextora/agent/v2/reasoning/userVisibleSanitizer";
import { OPERATOR_SUPPORTED_SYMBOLS } from "../../src/lib/rextora/strategySearch/operatorProfiles";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const evidenceProbeTimeframe = process.env.REXTORA_EVIDENCE_PROBE_TIMEFRAME?.trim() || "1h";
if (evidenceProbeTimeframe !== "1h" && evidenceProbeTimeframe !== "15m") {
  throw new Error("REXTORA_EVIDENCE_PROBE_TIMEFRAME must be 1h or 15m");
}
const evidenceProbeSymbol = process.env.REXTORA_EVIDENCE_PROBE_SYMBOL?.trim() || "BTCUSDT";
if (!(OPERATOR_SUPPORTED_SYMBOLS as readonly string[]).includes(evidenceProbeSymbol)) {
  throw new Error(`REXTORA_EVIDENCE_PROBE_SYMBOL must be one of ${OPERATOR_SUPPORTED_SYMBOLS.join(", ")}`);
}
const evidenceProbeFromDate = process.env.REXTORA_EVIDENCE_PROBE_FROM_DATE?.trim() || "2025-01-01";
const evidenceProbeToDate = process.env.REXTORA_EVIDENCE_PROBE_TO_DATE?.trim() || "2025-12-31";
const evidenceProbeFirstTestMonths = Number(process.env.REXTORA_EVIDENCE_PROBE_FIRST_TEST_MONTHS ?? 3);
const evidenceProbeSecondTestToDate = process.env.REXTORA_EVIDENCE_PROBE_SECOND_TEST_TO_DATE?.trim() || "";
const isUtcDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
if (!isUtcDate(evidenceProbeFromDate) || !isUtcDate(evidenceProbeToDate) || evidenceProbeFromDate > evidenceProbeToDate) {
  throw new Error("REXTORA_EVIDENCE_PROBE_FROM_DATE and TO_DATE must be ordered YYYY-MM-DD UTC dates");
}
if (!Number.isSafeInteger(evidenceProbeFirstTestMonths) || evidenceProbeFirstTestMonths < 1 || evidenceProbeFirstTestMonths > 6) {
  throw new Error("REXTORA_EVIDENCE_PROBE_FIRST_TEST_MONTHS must be an integer from 1 to 6");
}
if (evidenceProbeSecondTestToDate && !isUtcDate(evidenceProbeSecondTestToDate)) {
  throw new Error("REXTORA_EVIDENCE_PROBE_SECOND_TEST_TO_DATE must be a YYYY-MM-DD UTC date");
}
const experimentBudget = Number(process.env.REXTORA_EVIDENCE_PROBE_EXPERIMENTS ?? 10);
if (![10, 20].includes(experimentBudget)) {
  throw new Error("REXTORA_EVIDENCE_PROBE_EXPERIMENTS must be 10 or 20");
}
const maxTotalCandles = Number(process.env.REXTORA_EVIDENCE_PROBE_MAX_TOTAL_CANDLES ?? 100_000);
if (!Number.isSafeInteger(maxTotalCandles) || maxTotalCandles < 100_000 || maxTotalCandles > 200_000) {
  throw new Error("REXTORA_EVIDENCE_PROBE_MAX_TOTAL_CANDLES must be an integer from 100000 to 200000");
}
const evidenceProbePatternFamily = process.env.REXTORA_EVIDENCE_PROBE_PATTERN_FAMILY?.trim() || "";
const patternFamilies = ["order_block", "fvg", "trendline", "support_resistance", "supply_demand"] as const;
if (evidenceProbePatternFamily && !patternFamilies.includes(evidenceProbePatternFamily as typeof patternFamilies[number])) {
  throw new Error("REXTORA_EVIDENCE_PROBE_PATTERN_FAMILY must be a supported pattern family");
}
const evidenceProbeIntervalMs = evidenceProbeTimeframe === "15m" ? 15 * 60_000 : 60 * 60_000;
const evidenceProbeDayMs = 24 * 60 * 60_000;
const evidenceProbeHasExtendedPeriod = evidenceProbeFromDate < "2025-01-01" || evidenceProbeToDate > "2025-12-31";
const evidenceProbeSearchTimeoutMs = evidenceProbeTimeframe === "15m" ? 660_000 : 540_000;
const evidenceProbeWalkForwardTimeoutMs = evidenceProbeTimeframe === "15m" ? 1_320_000 : 540_000;

function addUtcMonthsFromStart(epochMs: number, monthCount: number): number {
  const date = new Date(epochMs);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + monthCount, 1);
}

test(`${evidenceProbeFromDate}–${evidenceProbeToDate} ${evidenceProbeSymbol} ${evidenceProbeTimeframe} ${evidenceProbePatternFamily || "safe-space"} Search runs frozen walk-forward validation without granting recommendation eligibility`, async ({ page }) => {
  test.setTimeout(evidenceProbeTimeframe === "15m" ? 2_400_000 : evidenceProbeHasExtendedPeriod ? 1_200_000 : 600_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  expect(loginBody.data?.user?.userId).toBeTruthy();

  const form = createDefaultOperatorFormState();
  form.symbol = evidenceProbeSymbol;
  form.timeframe = evidenceProbeTimeframe;
  form.periodPreset = "custom";
  form.availableFromDate = evidenceProbeFromDate;
  form.availableToDate = evidenceProbeToDate;
  form.depthProfile = "standard";
  form.qualificationProfile = "balanced";
  form.searchName = `[격리 점검] ${evidenceProbeSymbol} ${evidenceProbeFromDate}—${evidenceProbeToDate} ${experimentBudget}회 실제 데이터 증거 확인`;
  form.candidateBudgetOverride = String(experimentBudget);
  form.maxExperimentsOverride = String(experimentBudget);
  form.maxRuntimeMinutesOverride = "10";
  form.stressEnabled = true;
  form.jitterEnabled = true;
  form.jitterSamples = 2;
  if (evidenceProbePatternFamily) {
    form.patternConfigLevel = "basic";
    form.autoStrategyCombo = false;
    form.selectedSpaceIds = [evidenceProbePatternFamily];
  }

  const requestBody = operatorFormToCreateBody(form) as Record<string, any>;
  const trainingFrom = Date.parse(`${evidenceProbeFromDate}T00:00:00.000Z`);
  const trainingEndExclusive = Date.parse(`${evidenceProbeToDate}T00:00:00.000Z`) + evidenceProbeDayMs;
  const trainingTo = trainingEndExclusive - evidenceProbeIntervalMs;
  const firstTestFrom = trainingTo + evidenceProbeIntervalMs;
  const firstTestEndExclusive = addUtcMonthsFromStart(firstTestFrom, evidenceProbeFirstTestMonths);
  const firstTestTo = firstTestEndExclusive - evidenceProbeIntervalMs;
  const secondTestFrom = firstTestTo + evidenceProbeIntervalMs;
  const secondTestEndExclusive = evidenceProbeSecondTestToDate
    ? Date.parse(`${evidenceProbeSecondTestToDate}T00:00:00.000Z`) + evidenceProbeDayMs
    : addUtcMonthsFromStart(secondTestFrom, 3);
  if (secondTestEndExclusive <= secondTestFrom) {
    throw new Error("REXTORA_EVIDENCE_PROBE_SECOND_TEST_TO_DATE must be after the second test start");
  }
  const secondTestTo = secondTestEndExclusive - evidenceProbeIntervalMs;
  requestBody.heldOutValidationWindow = { fromOpenTime: firstTestFrom, toOpenTime: firstTestTo };
  requestBody.dataRef = { ...requestBody.dataRef, availableFrom: trainingFrom, availableTo: secondTestTo };

  const create = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: requestBody,
    headers: { "Idempotency-Key": `e2e-year-scale-${randomUUID()}` },
  });
  expect(create.status(), await create.text()).toBe(201);
  const createBody = await create.json() as { data?: { id?: string; config?: { symbols?: string[]; timeframe?: string; maxIterations?: number } } };
  const jobId = createBody.data?.id;
  expect(jobId).toBeTruthy();
  expect(createBody.data?.config).toMatchObject({
    symbols: [evidenceProbeSymbol],
    timeframe: evidenceProbeTimeframe,
    maxIterations: experimentBudget,
  });

  const protocolBody = {
    createdAt: new Date().toISOString(),
    rankingCompatibilityGroup: evidenceProbePatternFamily
      ? "event_sequence_execution_price_v1"
      : "safe_execution_price_v1",
    folds: [
      {
        id: "search-period-to-first-test",
        training: { fromOpenTime: trainingFrom, toOpenTime: trainingTo },
        test: { fromOpenTime: firstTestFrom, toOpenTime: firstTestTo },
      },
      {
        id: "first-test-to-second-test",
        training: { fromOpenTime: trainingFrom, toOpenTime: firstTestTo },
        test: { fromOpenTime: secondTestFrom, toOpenTime: secondTestTo },
      },
    ],
    acceptance: {
      minimumTradesPerSymbolPerFold: requestBody.passPolicy.thresholds.minTradeCount,
      maximumDrawdown: requestBody.passPolicy.thresholds.maxMdd,
    },
    executionBudget: { maxExperimentsPerFold: experimentBudget, maxRuntimeMsPerFold: 10 * 60_000 },
    maxTotalCandles,
  };
  const walkForwardUrl = `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/walk-forward`;
  const reserved = await page.request.put(walkForwardUrl, { data: protocolBody });
  expect(reserved.status(), await reserved.text()).toBe(201);
  const protocol = await reserved.json() as { data?: { protocolId?: string; recommendationEligible?: boolean } };
  expect(protocol.data).toMatchObject({ recommendationEligible: false });
  expect(protocol.data?.protocolId).toBeTruthy();

  const started = await page.request.post(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/start`);
  expect(started.ok(), await started.text()).toBe(true);
  let finalJob: {
    status?: string;
    failureMessage?: string | null;
    checkpoint?: { completedIterations?: number };
  } | null = null;
  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    finalJob = (await response.json() as { data?: typeof finalJob }).data ?? null;
    return finalJob?.status ?? "missing";
  }, { timeout: evidenceProbeSearchTimeoutMs, intervals: [1000, 3000, 5000] }).toBe("completed");

  expect(protocolBody.folds[0]?.test).toEqual({ fromOpenTime: firstTestFrom, toOpenTime: firstTestTo });
  const walkForwardStart = await page.request.post(walkForwardUrl, { data: { protocolId: protocol.data!.protocolId } });
  expect(walkForwardStart.status(), await walkForwardStart.text()).toBe(202);
  await expect.poll(async () => {
    const response = await page.request.get(walkForwardUrl);
    if (!response.ok()) return `http-${response.status()}`;
    const payload = await response.json() as { data?: { state?: { status?: string } | null } };
    return payload.data?.state?.status ?? "missing";
  }, { timeout: evidenceProbeWalkForwardTimeoutMs, intervals: [1000, 3000, 5000] }).toMatch(/^(completed|insufficient_evidence|no_recommendation)$/);

  const walkForwardResponse = await page.request.get(walkForwardUrl);
  expect(walkForwardResponse.ok()).toBe(true);
  const walkForwardBody = await walkForwardResponse.json() as {
    data?: {
      protocol?: { recommendationEligible?: boolean; executionBudget?: { maxTotalExperiments?: number; maxConcurrency?: number; maxRetries?: number } };
      state?: {
        status?: string;
        recommendationEligible?: boolean;
        folds?: Array<{ status?: string; searchJobId?: string | null; holdoutEvidenceRef?: string | null; sampleSufficient?: boolean | null; riskCriteriaPassed?: boolean | null; failureCode?: string | null }>;
      };
    };
  };
  expect(walkForwardBody.data?.protocol).toMatchObject({
    recommendationEligible: false,
    executionBudget: { maxTotalExperiments: experimentBudget * 2, maxConcurrency: 1, maxRetries: 0 },
  });
  expect(walkForwardBody.data?.state?.recommendationEligible).toBe(false);
  expect(walkForwardBody.data?.state?.folds).toHaveLength(2);
  expect(walkForwardBody.data?.state?.folds?.[0]?.searchJobId).toBe(jobId);

  const trialDir = path.join(dataRoot, "strategy-search", "trials", jobId!);
  const trialFiles = fs.readdirSync(trialDir).filter((name) => /^\d{8}\.json$/.test(name)).sort();
  expect(trialFiles.length).toBeGreaterThan(0);
  expect(trialFiles.length).toBeLessThanOrEqual(experimentBudget);
  expect(finalJob?.checkpoint?.completedIterations).toBe(trialFiles.length);
  const persistedSearchPlan = JSON.parse(fs.readFileSync(
    path.join(dataRoot, "strategy-search", "jobs", `${jobId}.plan.json`),
    "utf8",
  )) as { completionReason?: string | null };
  expect(persistedSearchPlan.completionReason).toBe(
    trialFiles.length < experimentBudget ? "DEADLINE_REACHED" : "MAX_CANDIDATE_BUDGET",
  );
  const passedTrialCount = trialFiles.filter((name) => {
    const trial = JSON.parse(fs.readFileSync(path.join(trialDir, name), "utf8")) as { passed?: boolean };
    return trial.passed === true;
  }).length;
  const persistedFolds = walkForwardBody.data?.state?.folds ?? [];
  expect(persistedFolds).toHaveLength(2);
  const persistedWalkForwardRun = JSON.parse(fs.readFileSync(
    path.join(dataRoot, "strategy-search", "jobs", `${jobId}.walk-forward-run.json`),
    "utf8",
  )) as {
    status?: string;
    recommendationEligible?: boolean;
    folds?: Array<{
      status?: string;
      paramsHash?: string | null;
      sampleSufficient?: boolean | null;
      riskCriteriaPassed?: boolean | null;
      holdoutEvidenceRef?: string | null;
    }>;
  };
  expect(persistedWalkForwardRun.recommendationEligible).toBe(false);
  expect(persistedWalkForwardRun.status).toBe(walkForwardBody.data?.state?.status);
  expect(persistedWalkForwardRun.folds?.map((fold) => fold.status)).toEqual(
    persistedFolds.map((fold) => fold.status),
  );
  if (passedTrialCount === 0) {
    // With no source candidate satisfying the saved Search gate, Walk-Forward
    // must not manufacture holdout evidence to force an evaluation.
    expect(persistedFolds[0]).toMatchObject({
      status: "no_candidate",
      searchJobId: jobId,
      holdoutEvidenceRef: null,
      failureCode: "NO_PASSED_CANDIDATE_IN_PROTOCOL_GROUP",
    });
  }
  expect(walkForwardBody.data?.state?.recommendationEligible).toBe(false);

  const evidenceDir = path.join(dataRoot, "strategy-search", "jobs", `${jobId}.data-evidence`);
  const attempts = fs.readdirSync(evidenceDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(fs.readFileSync(path.join(evidenceDir, name), "utf8")) as {
      status?: string;
      windows?: Array<{
        symbol?: string;
        candleCount?: number;
        candleSha256?: string;
        requestedFromUtc?: string;
        requestedToUtc?: string;
        windowId?: string;
        timeframe?: string;
        regimeContextEvidence?: {
          status?: "captured" | "unavailable";
          source?: string | null;
          timeframe?: string;
          candleCount?: number;
          candleSha256?: string | null;
        };
      }>;
    });
  const captured = attempts.flatMap((attempt) => attempt.status === "captured" ? attempt.windows ?? [] : []);
  expect(captured.length).toBeGreaterThan(0);
  expect(captured.every((window) => window.symbol === evidenceProbeSymbol)).toBe(true);
  const expectedTrainingCandles = Math.floor(
    (trainingTo - trainingFrom) / evidenceProbeIntervalMs,
  ) + 1;
  expect(captured).toEqual(expect.arrayContaining([
    expect.objectContaining({
      requestedFromUtc: new Date(trainingFrom).toISOString(),
      candleCount: expectedTrainingCandles,
    }),
  ]));
  expect(captured.every((window) => /^[a-f0-9]{64}$/i.test(window.candleSha256 ?? ""))).toBe(true);
  expect(captured.every((window) => window.regimeContextEvidence?.timeframe === "1h")).toBe(true);
  expect(captured.every((window) => {
    const context = window.regimeContextEvidence;
    return context?.status === "captured" &&
      context.source === "binance_historical" &&
      context.candleCount === 31 * 24 &&
      /^[a-f0-9]{64}$/i.test(context.candleSha256 ?? "");
  })).toBe(true);
  expect(captured).toEqual(expect.arrayContaining([
    expect.objectContaining({ requestedFromUtc: new Date(trainingFrom).toISOString() }),
  ]));
  const trials = trialFiles.map((name) => JSON.parse(fs.readFileSync(path.join(trialDir, name), "utf8")) as {
    iteration?: number;
    paramsHash?: string;
    passed?: boolean;
    failureReasons?: Array<{ code?: string | null }>;
    customerFailureReasonCodes?: string[];
    windowResults?: Array<{
      trades?: number;
      totalReturn?: number;
      mdd?: number;
      winRate?: number;
      profitFactor?: number;
    }>;
    costStressResults?: Array<{ passed?: boolean }>;
    jitterResults?: Array<{ passed?: boolean }>;
    marketRegimeEvidence?: Array<{
      symbol?: string;
      timeframe?: string;
      windowId?: string;
      tradeCount?: number;
      classifiedTradeCount?: number;
      unclassifiedTradeCount?: number;
      candleSha256?: string;
      regimeContextEvidence?: {
        status?: "captured" | "unavailable";
        timeframe?: string;
        candleCount?: number;
        candleSha256?: string | null;
      } | null;
      regimes?: Array<{
        key?: string;
        tradeCount?: number;
        outcomeCount?: number;
        entryMonthCount?: number;
        netPnlUsdt?: number;
        profitableTradeCount?: number;
      }>;
    }>;
    riskConcentrationEvidence?: Array<{
      symbol?: string;
      timeframe?: string;
      windowId?: string;
      activeMonthCount?: number;
      positiveMonthCount?: number;
      positiveNetPnlUsdt?: number;
      largestPositiveMonthNetPnlUsdt?: number;
      largestPositiveMonthShare?: number | null;
      status?: string;
    }>;
  });
  expect(trials.every((trial) => trial.windowResults?.[0]?.trades != null)).toBe(true);
  expect(trials.every((trial) => trial.jitterResults?.length === 2)).toBe(true);
  expect(trials.every((trial) => trial.costStressResults?.length === 1)).toBe(true);
  const expectedRejectionLabels = [...new Set(trials.flatMap((trial) =>
    mapCustomerFailureReasonCodes([
      ...(trial.customerFailureReasonCodes ?? []).map((code) => ({ code })),
      ...(trial.failureReasons ?? []),
    ]).map((code) => formatCustomerFailureReasonKo(code)),
  ))];

  // Snapshot the persisted source artifact immediately before asking the Agent
  // for its customer-facing projection, so both assertions share one state.
  const heldOutStateResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/held-out-validation`,
  );
  expect(heldOutStateResponse.ok()).toBe(true);
  const heldOutState = await heldOutStateResponse.json() as {
    data?: {
      reservation?: unknown;
      result?: {
        status?: string;
        candidate?: { iteration?: number; paramsHash?: string };
        sampleSufficient?: boolean;
        minimumTradesPerSymbol?: number | null;
        evaluation?: { windows?: Array<{ metrics?: { trades?: number; totalReturn?: number; mdd?: number } }> } | null;
      } | null;
    };
  };
  expect(heldOutState.data?.reservation).toBeTruthy();
  const persistedHeldOut = heldOutState.data?.result ?? null;

  const reportResponse = await page.request.post(`${origin}/api/rextora/agent`, {
    data: {
      query: "이 탐색 결과와 사용자 검토 자격, 부족한 증거를 설명해줘",
      history: [],
      entityMemory: { ...emptyEntityMemory(), jobId },
      pendingApprovals: [],
    },
    headers: { Origin: origin },
  });
  const reportText = await reportResponse.text();
  expect(reportResponse.ok(), reportText).toBe(true);
  const reportBody = JSON.parse(reportText) as {
    followUpSuggestions?: string[];
    proposedAction?: { requiresApproval?: boolean; actionType?: string } | null;
    plan?: { requiresApproval?: boolean; steps?: Array<{ toolId?: string }> } | null;
    researchReport?: {
      candidates?: Array<{
        rank?: number;
        searchGatePassed?: boolean;
        name?: string;
        statusKo?: string;
        metrics?: {
          totalReturn?: number | null;
          mdd?: number | null;
          tradeCount?: number | null;
          winRate?: number | null;
          profitFactor?: number | null;
        };
      }>;
      candidateReviewPolicy?: {
        eligibleCandidateCount?: number;
        summaryKo?: string;
      };
      validation?: {
        checks?: Array<{ labelKo?: string; statusKo?: string }>;
        missingEvidenceKo?: string[];
        marketRegimeEvidence?: {
          candidates?: Array<{
            symbol?: string;
            timeframe?: string;
            evidenceStatus?: "verified" | "unavailable";
            windows?: Array<{
              windowId?: string;
              symbol?: string;
              timeframe?: string;
              tradeCount?: number;
              classifiedTradeCount?: number;
              unclassifiedTradeCount?: number;
              regimes?: Array<{
                key?: string;
                tradeCount?: number;
                outcomeCount?: number;
                entryMonthCount?: number;
                netPnlUsdt?: number;
                profitableTradeCount?: number;
              }>;
            }>;
          }>;
        };
        riskConcentrationEvidence?: {
          candidates?: Array<{
            symbol?: string;
            timeframe?: string;
            evidenceStatus?: "verified" | "unavailable";
            windows?: Array<{
              windowId?: string;
              symbol?: string;
              timeframe?: string;
              activeMonthCount?: number;
              positiveMonthCount?: number;
              positiveNetPnlUsdt?: number;
              largestPositiveMonthNetPnlUsdt?: number;
              largestPositiveMonthShare?: number | null;
              status?: string;
            }>;
          }>;
        };
      };
      heldOutValidation?: {
        statusKo?: string;
        candidate?: { name?: string; symbol?: string; timeframe?: string } | null;
        sampleSufficient?: boolean | null;
        minimumTradesPerSymbol?: number | null;
        evaluatedWindows?: Array<{
          tradeCount?: number;
          totalReturn?: number;
          mdd?: number;
        }>;
      };
      walkForward?: {
        statusKo?: string;
        foldCount?: number;
        candidateParameterConsistencyKo?: string;
        folds?: Array<{ statusKo?: string; holdoutEvidenceCaptured?: boolean }>;
      } | null;
      rejectedTrials?: Array<{ rejectionReasonsKo?: string[] }>;
    };
  };
  const policy = reportBody.researchReport?.candidateReviewPolicy;
  expect(policy).toBeTruthy();
  expect(policy?.eligibleCandidateCount).toBe(0);
  expect(policy?.summaryKo).toContain("모든 필수 검증 근거를 충족한 사용자 검토 후보가 없습니다");
  expect(reportBody.followUpSuggestions).toEqual([
    "통과 후보가 없는 이유를 설명해줘",
    "필수 검증 근거 목록을 보여줘",
    "현재 조건을 유지한 후속 탐색 계획을 준비해줘",
  ]);
  const reportCandidates = reportBody.researchReport?.candidates ?? [];
  expect(reportCandidates.length).toBeGreaterThanOrEqual(passedTrialCount > 0 ? 1 : 0);
  for (const candidate of reportCandidates) {
    expect(candidate.metrics).toBeTruthy();
    expect(trials.some((trial) => trial.windowResults?.some((window) =>
      candidate.metrics?.totalReturn === window.totalReturn &&
      candidate.metrics?.mdd === window.mdd &&
      candidate.metrics?.tradeCount === window.trades &&
      candidate.metrics?.winRate === window.winRate &&
      candidate.metrics?.profitFactor === window.profitFactor,
    ))).toBe(true);
  }
  expect(reportBody.proposedAction?.requiresApproval ?? false).toBe(false);
  expect(reportBody.plan?.requiresApproval ?? false).toBe(false);
  expect(reportBody.plan?.steps?.map((step) => step.toolId) ?? []).not.toEqual(
    expect.arrayContaining(["results.promote", "paper.prepare"]),
  );
  expect(reportBody.researchReport?.validation?.missingEvidenceKo?.length).toBeGreaterThan(0);
  expect(reportBody.researchReport?.validation?.checks).toEqual(expect.arrayContaining([
    expect.objectContaining({ labelKo: "입력 데이터 스냅샷", statusKo: "데이터 확보" }),
    expect.objectContaining({ labelKo: "전체 실험 비용 스트레스", statusKo: "기준 미충족" }),
    expect.objectContaining({ labelKo: "전체 실험 파라미터 민감도", statusKo: "기준 미충족" }),
  ]));
  const reportValidation = reportBody.researchReport?.validation;
  const validationCheck = (labelKo: string) => {
    const matches = reportValidation?.checks?.filter((check) => check.labelKo === labelKo) ?? [];
    expect(matches).toHaveLength(1);
    return matches[0]?.statusKo;
  };
  const reportedRegimeCandidates = reportValidation?.marketRegimeEvidence?.candidates ?? [];
  const reportedRiskCandidates = reportValidation?.riskConcentrationEvidence?.candidates ?? [];
  const sameJson = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

  for (const candidate of reportedRegimeCandidates) {
    if (candidate.evidenceStatus === "unavailable") {
      expect(candidate.windows).toEqual([]);
      continue;
    }
    expect(candidate.windows?.length).toBeGreaterThan(0);
    for (const window of candidate.windows ?? []) {
      expect(trials.some((trial) => trial.marketRegimeEvidence?.some((source) =>
        source.symbol === window.symbol &&
        source.timeframe === window.timeframe &&
        source.windowId === window.windowId &&
        source.tradeCount === window.tradeCount &&
        source.classifiedTradeCount === window.classifiedTradeCount &&
        source.unclassifiedTradeCount === window.unclassifiedTradeCount &&
        (() => {
          const inputWindow = captured.find((item) =>
            item.symbol === source.symbol && item.timeframe === source.timeframe &&
            item.windowId === source.windowId,
          );
          return inputWindow != null &&
            inputWindow.candleSha256 === source.candleSha256 &&
            sameJson(inputWindow.regimeContextEvidence, source.regimeContextEvidence);
        })() &&
        sameJson(source.regimes, window.regimes),
      ))).toBe(true);
    }
  }
  const regimeEvidenceProven = reportedRegimeCandidates.length > 0 &&
    reportedRegimeCandidates.every((candidate) => candidate.evidenceStatus === "verified");
  const regimeCoverageAdequate = regimeEvidenceProven && reportedRegimeCandidates.every((candidate) =>
    (candidate.windows?.length ?? 0) > 0 && candidate.windows!.every((window) => {
      const regimes = window.regimes ?? [];
      const missingOutcomes = regimes.reduce(
        (sum, regime) => sum + (regime.tradeCount ?? 0) - (regime.outcomeCount ?? 0),
        0,
      );
      const adequatelyCoveredStates = regimes.filter((regime) =>
        (regime.tradeCount ?? 0) >= 30 &&
        regime.outcomeCount === regime.tradeCount &&
        (regime.entryMonthCount ?? 0) >= 3,
      ).length;
      return (window.unclassifiedTradeCount ?? 0) === 0 &&
        missingOutcomes === 0 && adequatelyCoveredStates >= 2;
    }),
  );
  const expectedRegimeStatus = !regimeEvidenceProven
    ? "근거 확인 안 됨"
    : regimeCoverageAdequate
      ? "통과"
      : "근거 부족";
  expect(validationCheck("시장 국면별 표본 범위")).toBe(expectedRegimeStatus);

  for (const candidate of reportedRiskCandidates) {
    if (candidate.evidenceStatus === "unavailable") {
      expect(candidate.windows).toEqual([]);
      continue;
    }
    expect(candidate.windows?.length).toBeGreaterThan(0);
    for (const window of candidate.windows ?? []) {
      expect(trials.some((trial) => trial.riskConcentrationEvidence?.some((source) =>
        source.symbol === window.symbol &&
        source.timeframe === window.timeframe &&
        source.windowId === window.windowId &&
        source.activeMonthCount === window.activeMonthCount &&
        source.positiveMonthCount === window.positiveMonthCount &&
        source.positiveNetPnlUsdt === window.positiveNetPnlUsdt &&
        source.largestPositiveMonthNetPnlUsdt === window.largestPositiveMonthNetPnlUsdt &&
        source.largestPositiveMonthShare === window.largestPositiveMonthShare &&
        source.status === window.status,
      ))).toBe(true);
    }
  }
  const riskEvidenceProven = reportedRiskCandidates.length > 0 &&
    reportedRiskCandidates.every((candidate) => candidate.evidenceStatus === "verified");
  const riskWindows = reportedRiskCandidates.flatMap((candidate) => candidate.windows ?? []);
  const expectedRiskStatus = !riskEvidenceProven
    ? "근거 확인 안 됨"
    : riskWindows.some((window) => window.status === "concentrated")
      ? "기준 미충족"
      : riskWindows.some((window) => window.status === "insufficient_evidence")
        ? "근거 부족"
        : "통과";
  expect(validationCheck("위험 집중도")).toBe(expectedRiskStatus);
  const heldOutReport = reportBody.researchReport?.heldOutValidation;
  // The first walk-forward fold may evaluate the source job's reserved holdout.
  // A raw Search trial with passed=true alone is not proof of a frozen
  // candidate; use the persisted held-out artifact as the authority.
  const heldOutStatusLabels: Record<string, string> = {
    candidate_frozen: "실행 대기",
    data_captured: "실행 대기",
    evaluated: "평가 완료",
    insufficient_evidence: "근거 부족",
  };
  expect(heldOutReport?.statusKo).toBe(
    persistedHeldOut ? heldOutStatusLabels[persistedHeldOut.status ?? ""] : "실행 대기",
  );
  if (persistedHeldOut) {
    // The public projection intentionally exposes a candidate only when it
    // can link the frozen artifact to a report candidate. Never infer that
    // identity from a raw trial pass.
    if (heldOutReport?.candidate) {
      expect(reportCandidates).toContainEqual(expect.objectContaining({
        name: heldOutReport.candidate.name,
        symbol: heldOutReport.candidate.symbol,
        timeframe: heldOutReport.candidate.timeframe,
      }));
    }
    expect(heldOutReport?.sampleSufficient).toBe(persistedHeldOut.sampleSufficient);
    expect(heldOutReport?.minimumTradesPerSymbol).toBe(persistedHeldOut.minimumTradesPerSymbol);
    expect(heldOutReport?.evaluatedWindows).toHaveLength(persistedHeldOut.evaluation?.windows?.length ?? 0);
    for (const [index, window] of (persistedHeldOut.evaluation?.windows ?? []).entries()) {
      expect(heldOutReport?.evaluatedWindows?.[index]).toMatchObject({
        tradeCount: window.metrics?.trades,
        totalReturn: window.metrics?.totalReturn,
        mdd: window.metrics?.mdd,
      });
    }
  } else {
    expect(heldOutReport?.candidate).toBeNull();
    expect(heldOutReport?.sampleSufficient).toBeNull();
    expect(heldOutReport?.minimumTradesPerSymbol).toBeNull();
    expect(heldOutReport?.evaluatedWindows).toEqual([]);
  }
  const reportedRejectionLabels = reportBody.researchReport?.rejectedTrials?.flatMap(
    (trial) => trial.rejectionReasonsKo ?? [],
  ) ?? [];
  expect(reportedRejectionLabels).toEqual(expect.arrayContaining(expectedRejectionLabels));
  const statusLabels: Record<string, string> = {
    no_recommendation: "추천 없음",
    insufficient_evidence: "근거 부족",
    no_candidate: "통과 후보 없음",
    evaluated: "평가 완료",
    completed: "완료",
  };
  const expectedWalkForward = {
    foldCount: 2,
    statusKo: statusLabels[walkForwardBody.data?.state?.status ?? ""] ?? "확인 필요",
    folds: persistedFolds.map((fold) => ({
      statusKo: statusLabels[fold.status ?? ""] ?? "확인 필요",
      holdoutEvidenceCaptured: Boolean(fold.holdoutEvidenceRef),
    })),
  };
  expect(reportBody.researchReport?.walkForward).toMatchObject(expectedWalkForward);
  const foldHashes = (persistedWalkForwardRun.folds ?? []).map((fold) =>
    fold.holdoutEvidenceRef ? fold.paramsHash ?? null : null,
  );
  const expectedParameterConsistency = foldHashes.some((hash) => hash === null)
    ? "모든 구간의 후보 파라미터 구성을 비교할 증거가 부족합니다."
    : new Set(foldHashes).size === 1
      ? "검증 연결된 모든 구간의 후보 파라미터 구성이 일치합니다."
      : "검증 연결된 구간에서 서로 다른 후보 파라미터 구성이 선택됐습니다.";
  expect(reportBody.researchReport?.walkForward?.candidateParameterConsistencyKo).toBe(
    expectedParameterConsistency,
  );
  expect(JSON.stringify(reportBody.researchReport)).not.toContain(jobId!);

  await page.goto(`/dashboard?jobId=${encodeURIComponent(jobId!)}`);
  await page.getByTestId("global-agent-fab").click();
  const drawer = page.getByTestId("global-agent-drawer");
  const input = drawer.getByTestId("agent-input-textarea");
  const reportQuery = "이 탐색 결과와 사용자 검토 자격, 부족한 증거를 설명해줘";
  const uiReportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuery,
  );
  await input.fill(reportQuery);
  await drawer.getByTestId("agent-input-send").click();
  const uiReportResponse = await uiReportResponsePromise;
  const uiReportText = await uiReportResponse.text();
  expect(uiReportResponse.ok(), uiReportText).toBe(true);
  const turn = page.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn.getByTestId("agent-conversational-answer")).toBeVisible({ timeout: 30_000 });
  await expect(turn.getByTestId("agent-approval-requirement")).toHaveCount(0);
  const reportSummary = turn.getByTestId("agent-research-report-summary");
  await expect(reportSummary).toContainText("사용자 검토 후보 0개");
  await turn.getByText("상세 연구 보고서 보기").click();
  const candidatePolicy = turn.getByTestId("agent-research-candidate-review-policy");
  await expect(candidatePolicy).toContainText("모든 필수 검증 근거를 충족한 사용자 검토 후보가 없습니다");
  const reportDetails = turn.getByTestId("agent-research-report-body");
  const validationSection = reportDetails.getByRole("region", { name: "검증 결과" });
  await expect(validationSection.getByText("시장 국면별 표본 범위", { exact: true }).locator(".."))
    .toContainText(expectedRegimeStatus);
  await expect(validationSection.getByText("위험 집중도", { exact: true }).locator(".."))
    .toContainText(expectedRiskStatus);
  if (reportedRegimeCandidates.length) {
    const regimeSection = reportDetails.getByTestId("agent-research-market-regime-evidence");
    await expect(regimeSection).toBeVisible();
    await expect(regimeSection).toContainText("통계적 신뢰도");
  } else {
    await expect(reportDetails.getByTestId("agent-research-market-regime-evidence")).toHaveCount(0);
  }
  if (reportedRiskCandidates.length) {
    const riskSection = reportDetails.getByTestId("agent-research-risk-concentration-evidence");
    await expect(riskSection).toBeVisible();
    await expect(riskSection).toContainText("통계적 신뢰도");
  } else {
    await expect(reportDetails.getByTestId("agent-research-risk-concentration-evidence")).toHaveCount(0);
  }
  if (reportCandidates.length > 1) {
    const candidateComparison = reportDetails.getByTestId("agent-research-candidate-comparison");
    await expect(candidateComparison).toBeVisible();
    await expect(candidateComparison.getByRole("region", { name: "후보별 저장 지표 비교 표" })).toBeVisible();
    for (const candidate of reportCandidates) {
      expect(candidate.name).toBeTruthy();
      await expect(candidateComparison).toContainText(sanitizePrimaryUserText(candidate.name!));
    }
    await expect(candidateComparison.locator("thead th")).toHaveCount(reportCandidates.length + 1);
    await expect(candidateComparison).toContainText("탐색 순위는 최종 추천이나 우승 판정을 뜻하지 않습니다");
  }
  if (persistedHeldOut?.sampleSufficient === false) {
    await expect(reportDetails.getByTestId("agent-research-report-heldout-policy"))
      .toContainText("미충족");
    await expect(reportDetails).toContainText("최소 표본 미충족");
    await expect(reportDetails).toContainText("이미 결과를 확인한 예약 구간은 파라미터 조정이나 재탐색에 재사용하지 마세요");
    await expect(reportDetails).toContainText("시간순으로 새로 분리한 미사용 기간");
    await expect(reportDetails).toContainText("후보 추천과 모의매매 준비를 보류합니다");
  } else {
    await expect(reportDetails).not.toContainText("최소 표본 미충족");
  }
  if (heldOutReport?.candidate) {
    await expect(reportDetails.getByTestId("agent-research-report-heldout-candidate")).toBeVisible();
    await expect(reportDetails.getByTestId("agent-research-report-heldout-policy")).toBeVisible();
  } else {
    await expect(reportDetails.getByTestId("agent-research-report-heldout-candidate")).toHaveCount(0);
    await expect(reportDetails.getByTestId("agent-research-report-heldout-policy")).toHaveCount(0);
  }
  if (persistedHeldOut) {
    await expect(reportDetails).not.toContainText("예약된 독립 구간 검증은 아직 실행되지 않았습니다.");
  } else {
    await expect(reportDetails).toContainText("예약된 독립 구간 검증은 아직 실행되지 않았습니다.");
  }
  await expect(reportDetails.getByTestId("agent-research-validation-caveat")).toContainText(
    "검증 상태와 사용자 검토 후보 자격은 별도 기준입니다",
  );
  await expect(reportDetails).toContainText("월별 손익 집중도");
  const rejectedTrials = reportDetails.getByTestId("agent-research-rejected-trials");
  for (const label of expectedRejectionLabels) {
    await expect(rejectedTrials).toContainText(label);
  }
  await expect(reportDetails).toContainText(`워크포워드: ${expectedWalkForward.statusKo} · 2개 구간`);
  for (const [index, fold] of persistedFolds.entries()) {
    await expect(reportDetails).toContainText(`구간 ${index + 1}:`);
    await expect(reportDetails).toContainText(expectedWalkForward.folds[index]!.statusKo);
    await expect(reportDetails).toContainText(
      fold.holdoutEvidenceRef ? "예약 구간 증거 확인" : "예약 구간 증거 없음",
    );
  }

  const sessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
  expect(sessionId).toBeTruthy();
  await expect.poll(async () => {
    const response = await page.request.get(
      `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`,
    ).catch((error: unknown) => {
      // A transient reset can occur after the long bounded research run. Keep
      // verifying persistence inside the existing bounded poll, not by treating
      // a transport error as a successful save.
      if (error instanceof Error && error.message.includes("ECONNRESET")) return null;
      throw error;
    });
    if (!response) return false;
    if (!response.ok()) return false;
    const body = await response.json() as {
      session?: { conversationTurns?: Array<{ query?: string; response?: { researchReport?: { candidates?: unknown[] } | null } | null }> };
    };
    return body.session?.conversationTurns?.some((savedTurn) =>
      savedTurn.query === reportQuery && savedTurn.response?.researchReport != null,
    ) ?? false;
  }, { timeout: 15_000, intervals: [250, 500, 1_000] }).toBe(true);

  await page.reload();
  await page.getByTestId("global-agent-fab").click();
  const restoredTurn = page.locator('[data-testid="agent-message-turn"]').last();
  await expect(restoredTurn).toContainText(reportQuery);
  await expect(restoredTurn.getByTestId("agent-research-report-summary"))
    .toContainText("사용자 검토 후보 0개");
  await restoredTurn.getByText("상세 연구 보고서 보기").click();
  const restoredDetails = restoredTurn.getByTestId("agent-research-report-body");
  if (reportCandidates.length > 1) {
    const restoredComparison = restoredDetails.getByTestId("agent-research-candidate-comparison");
    await expect(restoredComparison).toBeVisible();
    await expect(restoredComparison.locator("thead th")).toHaveCount(reportCandidates.length + 1);
    for (const candidate of reportCandidates) {
      await expect(restoredComparison).toContainText(sanitizePrimaryUserText(candidate.name!));
    }
    const returnRow = restoredComparison.getByRole("row").filter({ hasText: "후보 수익률" });
    const mddRow = restoredComparison.getByRole("row").filter({ hasText: "후보 MDD" });
    const tradeCountRow = restoredComparison.getByRole("row").filter({ hasText: "거래 수" });
    for (const candidate of reportCandidates) {
      await expect(returnRow).toContainText(`${(candidate.metrics!.totalReturn! * 100).toFixed(2)}%`);
      await expect(mddRow).toContainText(`${(candidate.metrics!.mdd! * 100).toFixed(2)}%`);
      await expect(tradeCountRow).toContainText(`${candidate.metrics!.tradeCount}회`);
    }
  }

  // Customer status copy reflects linked held-out evidence when present; the
  // projected gate boolean is the authoritative source for this follow-up.
  const naturallyPassedCandidate = reportCandidates.find((candidate) =>
    candidate.searchGatePassed === true,
  );
  let candidateBacktestEvidence: {
    candidateRank: number;
    iteration: number | null;
    candidateParamsHash: string | null;
    runId: string | null;
    strategyId: string | null;
    strategyHash: string | null;
    ownerUserId: string | null;
    sourceResearchJobId: string | null;
    status: string | null;
    dataSource: string | null;
    symbols: string[];
    timeframe: string | null;
    candleCount: number | null;
    tradeCount: number | null;
  } | null = null;
  let refreshedReportEvidence: {
    recommendationDecision: unknown;
    eligibleCandidateCount: number | null;
    linkedBacktests: unknown[];
    heldOutStatusKo: string | null;
    heldOutSampleSufficient: boolean | null;
    walkForwardStatusKo: string | null;
    factLabels: string[];
  } | null = null;
  if (passedTrialCount > 0) {
    expect(naturallyPassedCandidate?.searchGatePassed).toBe(true);
    expect(naturallyPassedCandidate?.rank).toBeGreaterThan(0);
    const candidateSummary = restoredTurn.getByTestId("agent-research-report-candidates");
    const backtestAction = candidateSummary.getByTestId(
      `agent-candidate-backtest-followup-${naturallyPassedCandidate!.rank}`,
    );
    await expect(backtestAction).toBeVisible();
    const backtestQuestion = `후보 ${naturallyPassedCandidate!.rank} 백테스트 계획 준비해줘`;
    const backtestPlanResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === backtestQuestion,
    );
    await backtestAction.click();
    const backtestPlanResponse = await backtestPlanResponsePromise;
    const backtestPlanText = await backtestPlanResponse.text();
    expect(backtestPlanResponse.ok(), backtestPlanText).toBe(true);
    const backtestPlanBody = JSON.parse(backtestPlanText) as {
      conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
      proposedAction?: {
        requiresApproval?: boolean;
        parameters?: { toolPlan?: Array<{
          stepId?: string;
          toolId?: string;
          arguments?: Record<string, unknown>;
          dependsOn?: string[];
          requiresApproval?: boolean;
        }> };
      } | null;
      executionResult?: unknown;
    };
    expect(backtestPlanBody.conversationRoute).toMatchObject({
      requestedReadTools: ["research.summary"],
      requestedWriteTools: ["results.promote", "backtest.run"],
    });
    const backtestPlan = backtestPlanBody.proposedAction?.parameters?.toolPlan ?? [];
    expect(backtestPlan).toHaveLength(2);
    expect(backtestPlan[0]).toMatchObject({
      toolId: "results.promote",
      arguments: {
        mode: "single",
        candidateRank: naturallyPassedCandidate!.rank,
        requireQualified: true,
      },
      requiresApproval: true,
    });
    expect(backtestPlan[1]).toMatchObject({
      toolId: "backtest.run",
      arguments: { strategyId: "$register_selected_candidate.strategyId" },
      dependsOn: ["register_selected_candidate"],
      requiresApproval: true,
    });
    const plannedIteration = backtestPlan[0]?.arguments?.expectedIteration;
    const plannedParamsHash = backtestPlan[0]?.arguments?.expectedParamsHash;
    expect(trials).toContainEqual(expect.objectContaining({
      iteration: plannedIteration,
      paramsHash: plannedParamsHash,
      passed: true,
    }));
    expect(backtestPlanBody.executionResult).toBeUndefined();

    const approval = drawer.getByTestId("agent-approval-center");
    await expect(approval).toBeVisible();
    await expect(approval.getByTestId("agent-approval-approve")).toBeEnabled();
    const backtestExecutionResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === "진행해",
    );
    await approval.getByTestId("agent-approval-approve").click();
    const backtestExecutionResponse = await backtestExecutionResponsePromise;
    const backtestExecutionText = await backtestExecutionResponse.text();
    expect(backtestExecutionResponse.ok(), backtestExecutionText).toBe(true);
    const backtestExecutionBody = JSON.parse(backtestExecutionText) as {
      executionResult?: { commandType?: string; executionStatus?: string; runId?: string | null };
    };
    expect(backtestExecutionBody.executionResult).toMatchObject({
      commandType: "tool_plan",
      executionStatus: "succeeded",
    });
    const backtestRunId = backtestExecutionBody.executionResult?.runId;
    expect(backtestRunId).toBeTruthy();
    const savedBacktestResponse = await page.request.get(
      `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(backtestRunId!)}`,
    );
    expect(savedBacktestResponse.ok()).toBe(true);
    const savedBacktestBody = await savedBacktestResponse.json() as {
      data?: {
        id?: string;
        status?: string;
        ownerUserId?: string;
        strategyId?: string;
        report?: { strategyId?: string; strategyHash?: string; sourceParamsHash?: string; dataSource?: string; symbols?: string[]; timeframe?: string; candleCount?: number; tradeCount?: number };
        config?: { strategyId?: string };
      };
    };
    expect(savedBacktestBody.data?.status).toBe("completed");
    expect(savedBacktestBody.data?.ownerUserId).toBe(loginBody.data?.user?.userId);
    expect(savedBacktestBody.data?.strategyId).toBeTruthy();
    expect(savedBacktestBody.data?.report).toMatchObject({
      strategyId: savedBacktestBody.data?.strategyId,
      dataSource: "binance",
      symbols: [evidenceProbeSymbol],
      timeframe: evidenceProbeTimeframe,
    });
    expect(savedBacktestBody.data?.config?.strategyId).toBe(savedBacktestBody.data?.strategyId);
    expect(savedBacktestBody.data?.report?.candleCount ?? 0).toBeGreaterThan(0);
    const promotedStrategyResponse = await page.request.get(
      `${origin}/api/rextora/strategies?id=${encodeURIComponent(savedBacktestBody.data!.strategyId!)}`,
    );
    expect(promotedStrategyResponse.ok()).toBe(true);
    const promotedStrategyBody = await promotedStrategyResponse.json() as {
      data?: {
        id?: string;
        ownerUserId?: string;
        sourceParamsHash?: string;
        strategyHash?: string;
        liveEligible?: boolean;
        liveActive?: boolean;
        executionProvenance?: {
          sourceResearchJobId?: string;
          sourceIteration?: number;
          candidateParamsHash?: string;
        };
      };
    };
    expect(promotedStrategyBody.data).toMatchObject({
      id: savedBacktestBody.data?.strategyId,
      ownerUserId: loginBody.data?.user?.userId,
      sourceParamsHash: plannedParamsHash,
      liveEligible: false,
      liveActive: false,
      executionProvenance: {
        sourceResearchJobId: jobId,
        sourceIteration: plannedIteration,
        candidateParamsHash: plannedParamsHash,
      },
    });
    expect(savedBacktestBody.data?.report?.strategyHash)
      .toBe(promotedStrategyBody.data?.strategyHash);
    expect(savedBacktestBody.data?.report?.sourceParamsHash).toBe(plannedParamsHash);
    candidateBacktestEvidence = {
      candidateRank: naturallyPassedCandidate!.rank,
      iteration: plannedIteration as number,
      candidateParamsHash: plannedParamsHash as string,
      runId: backtestRunId ?? null,
      strategyId: savedBacktestBody.data?.strategyId ?? null,
      strategyHash: promotedStrategyBody.data?.strategyHash ?? null,
      ownerUserId: promotedStrategyBody.data?.ownerUserId ?? null,
      sourceResearchJobId:
        promotedStrategyBody.data?.executionProvenance?.sourceResearchJobId ?? null,
      status: savedBacktestBody.data?.status ?? null,
      dataSource: savedBacktestBody.data?.report?.dataSource ?? null,
      symbols: savedBacktestBody.data?.report?.symbols ?? [],
      timeframe: savedBacktestBody.data?.report?.timeframe ?? null,
      candleCount: savedBacktestBody.data?.report?.candleCount ?? null,
      tradeCount: savedBacktestBody.data?.report?.tradeCount ?? null,
    };

    const persistedTradeCount = savedBacktestBody.data?.report?.tradeCount;
    expect(Number.isFinite(persistedTradeCount)).toBe(true);
    const backtestReviewPage = await page.context().newPage();
    try {
      await backtestReviewPage.goto(
        `/backtest?strategyId=${encodeURIComponent(savedBacktestBody.data!.strategyId!)}&runId=${encodeURIComponent(backtestRunId!)}&symbol=${encodeURIComponent(evidenceProbeSymbol)}&timeframe=${encodeURIComponent(evidenceProbeTimeframe)}`,
      );
      await expect(backtestReviewPage.getByTestId("backtest-decision-summary")).toBeVisible({ timeout: 30_000 });
      const expectedSampleLabel = persistedTradeCount! >= SAMPLE_MIN_TRADES
        ? `충분 · ${persistedTradeCount}건`
        : `부족 · ${persistedTradeCount}/${SAMPLE_MIN_TRADES}건`;
      await expect(backtestReviewPage.getByTestId("backtest-sample-adequacy")).toHaveText(expectedSampleLabel);
      if (persistedTradeCount! < SAMPLE_MIN_TRADES) {
        await expect(backtestReviewPage.getByTestId("backtest-paper-action")).toBeDisabled();
        await expect(backtestReviewPage.getByTestId("backtest-live-action")).toBeDisabled();
      }
    } finally {
      await backtestReviewPage.close();
    }

    const refreshQuery = "이 탐색 결과와 사용자 검토 자격, 부족한 증거를 다시 설명해줘";
    const refreshedResearchResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === refreshQuery,
    );
    await input.fill(refreshQuery);
    await drawer.getByTestId("agent-input-send").click();
    const refreshedResearchResponse = await refreshedResearchResponsePromise;
    const refreshedResearchText = await refreshedResearchResponse.text();
    expect(refreshedResearchResponse.ok(), refreshedResearchText).toBe(true);
    const refreshedResearchBody = JSON.parse(refreshedResearchText) as {
      conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
      facts?: Array<{ labelKo?: string; value?: string }>;
      researchReport?: {
        recommendationDecision?: unknown;
        linkedBacktests?: Array<{ statusKo?: string; symbols?: string[]; timeframe?: string }>;
        candidateReviewPolicy?: { eligibleCandidateCount?: number };
        heldOutValidation?: { statusKo?: string; sampleSufficient?: boolean | null };
        nextActionKo?: string;
        walkForward?: { statusKo?: string } | null;
      };
    };
    expect(refreshedResearchBody.conversationRoute?.requestedReadTools).toContain("research.summary");
    expect(refreshedResearchBody.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
    expect(refreshedResearchBody.researchReport?.linkedBacktests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          statusKo: "완료",
          symbols: [evidenceProbeSymbol],
          timeframe: evidenceProbeTimeframe,
        }),
      ]),
    );
    expect(refreshedResearchBody.researchReport?.candidateReviewPolicy?.eligibleCandidateCount).toBe(0);
    expect(refreshedResearchBody.researchReport?.heldOutValidation?.sampleSufficient).toBe(
      persistedHeldOut?.sampleSufficient ?? null,
    );
    if (persistedHeldOut?.sampleSufficient === false) {
      expect(refreshedResearchBody.researchReport?.nextActionKo).toContain(
        "이미 결과를 확인한 예약 구간은 파라미터 조정이나 재탐색에 재사용하지 마세요",
      );
      expect(refreshedResearchBody.researchReport?.nextActionKo).toContain("미사용 기간");
      expect(refreshedResearchBody.researchReport?.nextActionKo).toContain("후보 추천과 Paper 준비를 보류합니다");
    }
    expect(refreshedResearchBody.researchReport?.walkForward?.statusKo)
      .toBe(expectedWalkForward.statusKo);
    expect(refreshedResearchBody.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ labelKo: "추천 상태", value: expect.stringContaining("추천 없음") }),
    ]));
    refreshedReportEvidence = {
      recommendationDecision:
        refreshedResearchBody.researchReport?.recommendationDecision ?? null,
      eligibleCandidateCount:
        refreshedResearchBody.researchReport?.candidateReviewPolicy?.eligibleCandidateCount ?? null,
      linkedBacktests: refreshedResearchBody.researchReport?.linkedBacktests ?? [],
      heldOutStatusKo: refreshedResearchBody.researchReport?.heldOutValidation?.statusKo ?? null,
      heldOutSampleSufficient:
        refreshedResearchBody.researchReport?.heldOutValidation?.sampleSufficient ?? null,
      walkForwardStatusKo: refreshedResearchBody.researchReport?.walkForward?.statusKo ?? null,
      factLabels: refreshedResearchBody.facts?.map((fact) => fact.labelKo ?? "") ?? [],
    };
  }

  const acceptanceEvidenceDir = path.join(
    process.cwd(),
    "tmp",
    "codex-master-run",
    "acceptance-evidence",
    jobId!,
  );
  fs.mkdirSync(acceptanceEvidenceDir, { recursive: true });
  fs.writeFileSync(
    path.join(acceptanceEvidenceDir, "year-scale-research-evidence.json"),
    `${JSON.stringify({
      artifactKind: "isolated-acceptance-evidence-not-customer-research",
      jobId,
      search: {
        source: "binance_historical",
        symbol: evidenceProbeSymbol,
        timeframe: evidenceProbeTimeframe,
        fromDate: evidenceProbeFromDate,
        toDate: evidenceProbeToDate,
        experimentBudget,
        persistedTrialCount: trials.length,
        gatePassedTrialCount: passedTrialCount,
      },
      recommendation: {
        decision: reportBody.researchReport?.recommendationDecision ?? null,
        eligibleCandidateCount:
          reportBody.researchReport?.candidateReviewPolicy?.eligibleCandidateCount ?? null,
        reportSnapshot: "initial-before-candidate-backtest-followup",
      },
      approvedCandidateBacktest: candidateBacktestEvidence,
      refreshedResearchReport: refreshedReportEvidence,
      validation: {
        statusKo: reportValidation?.statusKo ?? null,
        checks: reportValidation?.checks ?? [],
        marketRegime: {
          statusKo: validationCheck("시장 국면별 표본 범위"),
          candidates: reportedRegimeCandidates,
        },
        riskConcentration: {
          statusKo: validationCheck("위험 집중도"),
          candidates: reportedRiskCandidates,
        },
        heldOut: reportBody.researchReport?.heldOutValidation ?? null,
        walkForward: reportBody.researchReport?.walkForward ?? null,
        missingEvidenceKo: reportValidation?.missingEvidenceKo ?? [],
      },
      walkForwardExecution: {
        status: walkForwardBody.data?.state?.status ?? null,
        recommendationEligible:
          walkForwardBody.data?.state?.recommendationEligible ?? null,
        folds: persistedFolds.map((fold) => ({
          status: fold.status ?? null,
          searchJobId: fold.searchJobId ?? null,
          hasHoldoutEvidence: Boolean(fold.holdoutEvidenceRef),
          sampleSufficient: fold.sampleSufficient ?? null,
          riskCriteriaPassed: fold.riskCriteriaPassed ?? null,
        })),
      },
      caveat: "Disposable E2E execution; not a customer recommendation or Paper/Live authorization.",
    }, null, 2)}\n`,
    "utf8",
  );
});
