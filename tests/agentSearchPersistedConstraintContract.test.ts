import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildSearchPlanDraft } from "@/src/lib/rextora/agent/searchPlanDraft";
import { buildNewSearchPlan } from "@/src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { buildAgentResearchReport, projectCustomerResearchReport } from "@/src/lib/rextora/agent/v2/research/researchReport";
import { generateSyntheticCandlesForRange } from "@/src/lib/rextora/data/ohlcvTypes";
import {
  cancelStrategySearchJobApi,
  createStrategySearchJobApi,
  getStrategySearchJobApi,
  startStrategySearchJobApi,
} from "@/src/lib/rextora/strategySearch/jobApiService";
import {
  resetSearchJobExecutionRegistryForTests,
  setDefaultSearchJobExecutionDepsForTests,
  waitForSearchJobExecution,
} from "@/src/lib/rextora/strategySearch";
import { getJobExecutionProfile } from "@/src/lib/rextora/strategySearch/jobExecutionProfile";
import { getSearchJob, listSearchTrials } from "@/src/lib/rextora/strategySearch/jobStore";
import { getSearchPlan, normalizeSearchResearchHypotheses } from "@/src/lib/rextora/strategySearch/searchPlan";
import { buildResearchResultsSummary } from "@/src/lib/rextora/strategySearch/researchResultsSummary";
import {
  SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
  SEARCH_FAMILY_LABELS_KO,
  searchFamilyGatePassClaim,
  searchFamilyGatePassPrediction,
} from "@/src/lib/rextora/agent/v2/research/hypothesisOutcomeEvaluation";
import { calculateCandidateScore, evaluateCandidatePass } from "@/src/lib/rextora/strategySearch/evaluationPolicy";
import type { EvaluateCompleteCandidateInput, StrategySearchCompleteCandidateEvaluation } from "@/src/lib/rextora/strategySearch/types";

const roots: string[] = [];

describe("Search hypothesis source persistence", () => {
  const hypothesis = {
    titleKo: "테스트 가설",
    hypothesisKo: "조건을 확인합니다.",
    rationaleKo: "검증 전 가정입니다.",
    testablePredictionKo: "저장 결과를 확인합니다.",
    falsificationCriteriaKo: "기준 미충족 시 지지하지 않습니다.",
    assumptionsKo: [],
    patternSpaceId: "order_block",
    status: "untested",
  };

  it("preserves recognized server provenance, leaves legacy origin unknown, and rejects arbitrary values", () => {
    expect(normalizeSearchResearchHypotheses(
      [{ ...hypothesis, origin: "local_fallback" }],
      ["order_block"],
    )?.[0]?.origin).toBe("local_fallback");
    expect(normalizeSearchResearchHypotheses([hypothesis], ["order_block"])?.[0])
      .not.toHaveProperty("origin");
    expect(normalizeSearchResearchHypotheses(
      [{ ...hypothesis, origin: "claimed_by_model" }],
      ["order_block"],
    )).toBeUndefined();
  });
});

function disposableRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-objective-contract-"));
  roots.push(root);
  return root;
}

function rejectWinRateBelowThreshold(
  input: EvaluateCompleteCandidateInput,
): Promise<StrategySearchCompleteCandidateEvaluation> {
  const candidate = input.candidate;
  const evaluationWindow = input.windows[0];
  if (!evaluationWindow) throw new Error("test fixture requires an evaluation window");
  const baseEvaluation = {
    candidateId: candidate.candidateId,
    paramsHash: candidate.paramsHash,
    symbols: [...input.symbols],
    timeframe: input.timeframe,
    windows: [{
      window: evaluationWindow,
      symbol: input.symbols[0] ?? "BTCUSDT",
      timeframe: input.timeframe,
      candidateId: candidate.candidateId,
      paramsHash: candidate.paramsHash,
      metrics: {
        startingBalance: input.balance,
        endingBalance: input.balance * 1.01,
        totalReturn: 0.01,
        mdd: -0.02,
        trades: 10,
        winRate: 0.59,
        profitFactor: 1.1,
        monthlyReturns: [{ month: "2025-01", returnPct: 0.01, trades: 10, mdd: -0.02, fees: 0 }],
        negativeMonths: 0,
        feeTotal: 0,
        slippageTotal: 0,
      },
      tradeCount: 10,
      processedCandleCount: 100,
      firstProcessedOpenTime: evaluationWindow.requestedFrom,
      lastProcessedOpenTime: evaluationWindow.requestedTo,
      durationMs: 1,
    }],
    costConfig: input.baseCostConfig,
    startedAt: "2025-01-01T00:00:00.000Z",
    completedAt: "2025-01-01T00:00:01.000Z",
    durationMs: 1,
  };
  const basePass = evaluateCandidatePass({ evaluation: baseEvaluation, policy: input.passPolicy });
  const baseScore = calculateCandidateScore({ evaluation: baseEvaluation, weights: input.scoreWeights });
  return Promise.resolve({
    candidateId: candidate.candidateId,
    paramsHash: candidate.paramsHash,
    baseEvaluation,
    basePass,
    baseScore,
    costStressResults: [],
    costStressPassed: true,
    jitterResult: {
      enabled: false,
      jitterPassed: true,
      sampleCount: 0,
      passedSampleCount: 0,
      failedSampleCount: 0,
      passRate: 1,
      averageScore: null,
      minimumScore: null,
      maximumScore: null,
      averageScoreDropRatio: null,
      maximumObservedScoreDropRatio: null,
      baseScore: baseScore.finalScore,
      samples: [],
    },
    finalPassed: basePass.passed,
    startedAt: "2025-01-01T00:00:00.000Z",
    completedAt: "2025-01-01T00:00:01.000Z",
    durationMs: 1,
  });
}

afterEach(() => {
  resetSearchJobExecutionRegistryForTests();
  setDefaultSearchJobExecutionDepsForTests(null);
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("conversational objective to persisted Search contract", () => {
  it("persists an explicit win-rate gate and experiment ceiling in the owner-scoped Search records", () => {
    const rootDir = disposableRoot();
    const ownerUserId = "objective-contract-owner";
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "승률 60% 이상 기준으로 최대 5회 실험을 진행해 주세요.",
    });
    expect(draft.validationOk).toBe(true);

    const created = createStrategySearchJobApi(draft.createBody, {
      rootDir,
      ownerUserId,
      researchObjectiveKo: draft.researchObjectiveKo,
      settingSourceSnapshot: draft.whySettings.map((setting) => ({
        key: setting.key,
        value: setting.value,
        reasonKo: setting.reasonKo,
        source: setting.source,
        ...(setting.key === "patterns" ? { identifiers: [...draft.patternSpaceIds] } : {}),
      })),
    });
    const persisted = getStrategySearchJobApi(created.id, { rootDir });
    const execution = getJobExecutionProfile(created.id, { rootDir });
    const plan = getSearchPlan(created.id, { rootDir });

    expect(persisted.ownerUserId).toBe(ownerUserId);
    expect(persisted.config.evaluationWindows).toEqual(
      getSearchJob(created.id, { rootDir })?.config.evaluationWindows.map((window) => ({
        id: window.id,
        label: window.label,
        fromOpenTime: window.fromOpenTime,
        toOpenTime: window.toOpenTime,
        requiredForPass: window.requiredForPass !== false,
      })),
    );
    expect(execution?.passPolicy.thresholds.minWinRate).toBe(0.6);
    expect(plan?.maxExperiments).toBe(5);
    expect(plan?.candidateBudget).toBeLessThanOrEqual(5);
    expect(plan?.researchObjectiveKo).toBe(draft.researchObjectiveKo);
    expect(plan?.settingProvenance).toMatchObject({
      version: 2,
      status: "partial",
      explicitRequirements: expect.arrayContaining([
        {
          key: "minWinRate",
          labelKo: "최소 승률",
          requestedValueKo: "60%",
          appliedValueKo: "60%",
          status: "applied",
        },
        {
          key: "budget",
          labelKo: "실험 한도",
          requestedValueKo: "최대 5회 실험",
          appliedValueKo: expect.any(String),
          status: "applied",
        },
      ]),
      knownDefaults: expect.arrayContaining([
        expect.objectContaining({ key: "feeRate", status: "verified_default" }),
      ]),
      otherSettingsSource: "not_recorded",
    });
    const report = buildAgentResearchReport({
      job: persisted,
      plan,
      summary: buildResearchResultsSummary(created.id, { rootDir }),
      trials: [],
      executionProfile: execution,
      linkedBacktests: [],
      backtestScanLimit: 0,
      backtestScanLimitReached: false,
    });
    const customerReport = projectCustomerResearchReport(report);
    expect(customerReport.settingProvenance.status).toBe("partial");
    expect(customerReport.settingProvenance.explicitRequirements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "minWinRate", status: "applied" }),
      ]),
    );
    expect(JSON.stringify(customerReport)).not.toContain("objectiveHash");
    expect(JSON.stringify(customerReport)).not.toContain("effectiveSettingsHash");

    const changedSettingsReport = buildAgentResearchReport({
      job: { ...persisted, symbols: ["ETHUSDT"] },
      plan,
      summary: buildResearchResultsSummary(created.id, { rootDir }),
      trials: [],
      executionProfile: execution,
      linkedBacktests: [],
      backtestScanLimit: 0,
      backtestScanLimitReached: false,
    });
    expect(projectCustomerResearchReport(changedSettingsReport).settingProvenance.status).toBe("mismatch");

    const originalWindow = persisted.config.evaluationWindows[0]!;
    const changedWindowReport = buildAgentResearchReport({
      job: {
        ...persisted,
        config: {
          ...persisted.config,
          evaluationWindows: [{ ...originalWindow, fromOpenTime: originalWindow.fromOpenTime + 1 }],
        },
      },
      plan,
      summary: buildResearchResultsSummary(created.id, { rootDir }),
      trials: [],
      executionProfile: execution,
      linkedBacktests: [],
      backtestScanLimit: 0,
      backtestScanLimitReached: false,
    });
    expect(projectCustomerResearchReport(changedWindowReport).settingProvenance.status).toBe("mismatch");

    const changedWindowIdentityReport = buildAgentResearchReport({
      job: {
        ...persisted,
        config: {
          ...persisted.config,
          evaluationWindows: [{ ...originalWindow, id: `${originalWindow.id}-renamed` }],
        },
      },
      plan,
      summary: buildResearchResultsSummary(created.id, { rootDir }),
      trials: [],
      executionProfile: execution,
      linkedBacktests: [],
      backtestScanLimit: 0,
      backtestScanLimitReached: false,
    });
    expect(projectCustomerResearchReport(changedWindowIdentityReport).settingProvenance.status)
      .toBe("mismatch");
  });

  it("recognizes an explicitly reserved training period when only its window identifier and label differ", () => {
    const rootDir = disposableRoot();
    const objective = "2025-01-01부터 2025-03-01까지 BTCUSDT 15분봉 데이터로 탐색해 주세요.";
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });
    expect(draft.validationOk).toBe(true);
    const body = draft.createBody as {
      evaluationWindows: Array<{
        id: string;
        label: string;
        fromOpenTime: number;
        toOpenTime: number;
        requiredForPass?: boolean;
      }>;
    };
    const generatedWindow = body.evaluationWindows[0]!;
    body.evaluationWindows[0] = {
      ...generatedWindow,
      id: "frozen-training-window",
      label: "사전 지정 학습 구간",
      toOpenTime: Math.floor(generatedWindow.toOpenTime / (15 * 60_000)) * (15 * 60_000),
    };

    const created = createStrategySearchJobApi(draft.createBody, {
      rootDir,
      ownerUserId: "objective-period-owner",
      researchObjectiveKo: objective,
    });
    const plan = getSearchPlan(created.id, { rootDir });
    expect(plan?.settingProvenance?.explicitRequirements).toContainEqual({
      key: "analysisPeriod",
      labelKo: "분석 기간",
      requestedValueKo: "2025-01-01 — 2025-03-01 (UTC 날짜; 최신 미완료 캔들 제외)",
      appliedValueKo: "2025-01-01 ~ 2025-03-01",
      status: "applied",
    });

    const shiftedBody = structuredClone(draft.createBody) as typeof draft.createBody & {
      evaluationWindows: Array<{ fromOpenTime: number }>;
    };
    shiftedBody.evaluationWindows[0]!.fromOpenTime += 1;
    const shifted = createStrategySearchJobApi(shiftedBody, {
      rootDir,
      ownerUserId: "objective-period-shifted-owner",
      researchObjectiveKo: objective,
    });
    const shiftedProvenance = getSearchPlan(shifted.id, { rootDir })?.settingProvenance;
    expect(shiftedProvenance?.explicitRequirements.find((requirement) =>
      requirement.key === "analysisPeriod",
    )).toMatchObject({ status: "not_applied" });
  });

  it("persists a mapped proposal beside its Search family without ever marking the hypothesis tested", async () => {
    const rootDir = disposableRoot();
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "오더블럭 재접촉 가설을 최대 1회 실험으로 탐색해 주세요.",
      patternSpaceIds: ["order_block"],
    });
    const body = draft.createBody as {
      symbols: string[];
      evaluationWindows: Array<{ id: string; fromOpenTime: number; toOpenTime: number }>;
    };
    const preloadedCandlesByKey = Object.fromEntries(body.evaluationWindows.map((window) => [
      `${body.symbols[0]}|${window.id}`,
      generateSyntheticCandlesForRange(window.fromOpenTime, window.toOpenTime, 15 * 60 * 1000),
    ]));
    setDefaultSearchJobExecutionDepsForTests({ storeOptions: { rootDir }, preloadedCandlesByKey });
    const labelKo = SEARCH_FAMILY_LABELS_KO.order_block!;
    const hypothesis = {
      titleKo: `${labelKo} 검증 전 가설`,
      hypothesisKo: searchFamilyGatePassClaim(labelKo),
      rationaleKo: `이 가설은 실제 Search에 포함된 ${labelKo} 계열에만 연결됩니다.`,
      testablePredictionKo: searchFamilyGatePassPrediction(labelKo),
      falsificationCriteriaKo: SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
      assumptionsKo: ["지정한 패턴 영역만 탐색합니다."],
      patternSpaceId: "order_block",
      origin: "local_fallback" as const,
      status: "untested" as const,
    };
    const created = createStrategySearchJobApi(body, {
      rootDir,
      researchObjectiveKo: draft.researchObjectiveKo,
      researchHypotheses: [hypothesis],
    });
    startStrategySearchJobApi(created.id, { storeOptions: { rootDir }, preloadedCandlesByKey });
    await waitForSearchJobExecution(created.id);

    const plan = getSearchPlan(created.id, { rootDir });
    expect(plan?.researchHypotheses).toEqual([hypothesis]);
    expect(plan?.spaces.map((space) => space.id)).toEqual(["order_block"]);
    const persistedTrials = listSearchTrials(created.id, { rootDir });
    expect(persistedTrials).toHaveLength(1);
    expect(persistedTrials[0]?.searchSpaceId).toBe("order_block");

    const report = buildAgentResearchReport({
      job: getStrategySearchJobApi(created.id, { rootDir }),
      plan,
      summary: buildResearchResultsSummary(created.id, { rootDir }),
      trials: persistedTrials,
      executionProfile: getJobExecutionProfile(created.id, { rootDir }),
      linkedBacktests: [],
      backtestScanLimit: 0,
      backtestScanLimitReached: false,
    });
    expect(report.researchHypotheses).toMatchObject([{
      titleKo: `${labelKo} 검증 전 가설`,
      patternSpaceId: "order_block",
      origin: "local_fallback",
      patternSpaceLabelKo: "오더블럭",
      searchEvaluatedCount: 1,
      searchSpaceEvidence: {
        coverage: "complete",
        evaluatedTrialCount: 1,
        gatePassedTrialCount: persistedTrials[0]?.passed ? 1 : 0,
      },
      status: "untested",
    }]);
    expect(plan?.spaces.find((space) => space.id === "order_block")?.uniqueEvaluated).toBe(1);
    expect(report.limitationsKo.join(" ")).toContain(
      "자연어 가설의 예측·기각 기준을 직접 자동 검증한 결과가 아닙니다",
    );
    expect(projectCustomerResearchReport(report).researchHypotheses).toMatchObject([{
      titleKo: `${labelKo} 검증 전 가설`,
      patternSpaceLabelKo: "오더블럭",
      origin: "local_fallback",
      searchEvaluatedCount: 1,
      searchSpaceEvidence: {
        coverage: "complete",
        evaluatedTrialCount: 1,
        gatePassedTrialCount: persistedTrials[0]?.passed ? 1 : 0,
      },
      status: "untested",
    }]);
    const legacyReport = buildAgentResearchReport({
      job: getStrategySearchJobApi(created.id, { rootDir }),
      plan,
      summary: buildResearchResultsSummary(created.id, { rootDir }),
      trials: persistedTrials.map(({ searchSpaceId: _missingLegacyAttribution, ...trial }) => trial),
      executionProfile: getJobExecutionProfile(created.id, { rootDir }),
      linkedBacktests: [],
      backtestScanLimit: 0,
      backtestScanLimitReached: false,
    });
    expect(legacyReport.researchHypotheses[0]?.searchSpaceEvidence).toEqual({
      coverage: "partial",
      evaluatedTrialCount: null,
      gatePassedTrialCount: null,
    });
    expect(projectCustomerResearchReport(legacyReport).researchHypotheses?.[0]?.searchSpaceEvidence).toEqual({
      coverage: "partial",
      evaluatedTrialCount: null,
      gatePassedTrialCount: null,
    });
  });

  it("rejects a hypothesis mapping that is not part of the selected Search plan", () => {
    const rootDir = disposableRoot();
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      patternSpaceIds: ["order_block"],
    });
    expect(() => createStrategySearchJobApi(draft.createBody, {
      rootDir,
      researchHypotheses: [{
        titleKo: "FVG proposal",
        hypothesisKo: "FVG를 관찰합니다.",
        rationaleKo: "검증 전 가정입니다.",
        testablePredictionKo: "평가 결과를 확인합니다.",
        falsificationCriteriaKo: "기준 미충족 시 기각합니다.",
        assumptionsKo: [],
        patternSpaceId: "fvg",
      }],
    })).toThrow("AI 연구 가설이 현재 탐색 패밀리에 안전하게 연결되지 않았습니다.");
  });

  it("persists an unmapped hypothesis while keeping family evidence unavailable", () => {
    const rootDir = disposableRoot();
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "지원 영역과 직접 연결할 수 없는 거래량 가설을 기록합니다.",
      patternSpaceIds: ["order_block"],
    });
    const hypothesis = {
      titleKo: "미연결 거래량 가설",
      hypothesisKo: "거래량 변화와 후보 진입 간 관계를 살펴봅니다.",
      rationaleKo: "현재 지원 탐색 영역에 실행 정의가 없습니다.",
      testablePredictionKo: "사전 정의한 거래량 조건의 결과를 비교합니다.",
      falsificationCriteriaKo: "충분한 표본에서 사전 기준 차이가 없으면 지지하지 않습니다.",
      assumptionsKo: [],
      status: "untested" as const,
    };
    const created = createStrategySearchJobApi(draft.createBody, {
      rootDir,
      researchObjectiveKo: draft.researchObjectiveKo,
      researchHypotheses: [hypothesis],
    });
    const plan = getSearchPlan(created.id, { rootDir });
    expect(plan?.researchHypotheses).toEqual([hypothesis]);

    const report = buildAgentResearchReport({
      job: getStrategySearchJobApi(created.id, { rootDir }),
      plan,
      summary: buildResearchResultsSummary(created.id, { rootDir }),
      trials: [],
      executionProfile: getJobExecutionProfile(created.id, { rootDir }),
      linkedBacktests: [],
      backtestScanLimit: 0,
      backtestScanLimitReached: false,
    });
    expect(report.researchHypotheses).toHaveLength(1);
    expect(report.researchHypotheses[0]).toMatchObject({
      titleKo: "미연결 거래량 가설",
      patternSpaceLabelKo: null,
      searchEvaluatedCount: null,
      searchSpaceStatus: "not_mapped",
      searchSpaceEvidence: {
        coverage: "not_mapped",
        evaluatedTrialCount: null,
        gatePassedTrialCount: null,
      },
      status: "untested",
    });
    expect(report.researchHypotheses[0]).not.toHaveProperty("outcomeEvaluation");
    expect(projectCustomerResearchReport(report).researchHypotheses?.[0]).toMatchObject({
      patternSpaceLabelKo: "탐색 영역 연결 없음",
      searchEvaluatedCount: null,
      searchSpaceStatusKo: "탐색 영역 미연결",
      searchSpaceEvidence: { coverage: "not_mapped" },
      status: "untested",
    });
  });

  it("keeps persisted trial attribution correct across a real two-family Search handoff", async () => {
    const rootDir = disposableRoot();
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "BTCUSDT 15분봉에서 최대 두 회 실험해 주세요.",
      patternSpaceIds: ["order_block", "fvg"],
    });
    expect(draft.validationOk).toBe(true);
    const body = draft.createBody as {
      symbols: string[];
      evaluationWindows: Array<{ id: string; fromOpenTime: number; toOpenTime: number }>;
      operatorPlan: { candidateBudget: number; maxExperiments: number };
    };
    expect(body.operatorPlan.candidateBudget).toBe(2);
    const preloadedCandlesByKey = Object.fromEntries(body.evaluationWindows.map((window) => [
      `${body.symbols[0]}|${window.id}`,
      generateSyntheticCandlesForRange(window.fromOpenTime, window.toOpenTime, 15 * 60 * 1000),
    ]));
    setDefaultSearchJobExecutionDepsForTests({ storeOptions: { rootDir }, preloadedCandlesByKey });
    const researchHypotheses = ["order_block", "fvg"].map((patternSpaceId) => {
      const labelKo = SEARCH_FAMILY_LABELS_KO[patternSpaceId]!;
      return {
        titleKo: `${labelKo} 검증 전 가설`,
        hypothesisKo: searchFamilyGatePassClaim(labelKo),
        rationaleKo: `이 가설은 실제 Search에 포함된 ${labelKo} 계열에만 연결됩니다.`,
        testablePredictionKo: searchFamilyGatePassPrediction(labelKo),
        falsificationCriteriaKo: SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
        assumptionsKo: [],
        patternSpaceId,
        status: "untested" as const,
      };
    });
    const created = createStrategySearchJobApi(body, {
      rootDir,
      researchObjectiveKo: draft.researchObjectiveKo,
      researchHypotheses,
    });
    startStrategySearchJobApi(created.id, { storeOptions: { rootDir }, preloadedCandlesByKey });
    await waitForSearchJobExecution(created.id);

    const plan = getSearchPlan(created.id, { rootDir });
    const trials = listSearchTrials(created.id, { rootDir });
    expect(plan?.spaces.map((space) => space.id)).toEqual(["order_block", "fvg"]);
    expect(trials).toHaveLength(2);
    expect(trials.map((trial) => trial.searchSpaceId).sort()).toEqual(["fvg", "order_block"]);
    for (const space of plan!.spaces) {
      expect(trials.filter((trial) => trial.searchSpaceId === space.id)).toHaveLength(1);
      expect(space.uniqueEvaluated).toBe(1);
    }

    const report = buildAgentResearchReport({
      job: getStrategySearchJobApi(created.id, { rootDir }),
      plan,
      summary: buildResearchResultsSummary(created.id, { rootDir }),
      trials,
      executionProfile: getJobExecutionProfile(created.id, { rootDir }),
      linkedBacktests: [],
      backtestScanLimit: 0,
      backtestScanLimitReached: false,
    });
    expect(report.researchHypotheses).toHaveLength(2);
    for (const hypothesis of report.researchHypotheses) {
      const familyTrials = trials.filter((trial) => trial.searchSpaceId === hypothesis.patternSpaceId);
      expect(hypothesis.searchSpaceEvidence).toEqual({
        coverage: "complete",
        evaluatedTrialCount: 1,
        gatePassedTrialCount: familyTrials.filter((trial) => trial.passed).length,
      });
      expect(hypothesis.status).toBe("untested");
    }
  }, 30_000);

  it("stops a synthetic isolated Search at its persisted one-experiment cap", async () => {
    const rootDir = disposableRoot();
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "BTCUSDT 15m에서 단일 후보로 최대 1회 실험을 진행해 주세요.",
    });
    expect(draft.validationOk).toBe(true);
    const body = draft.createBody as {
      symbols: string[];
      timeframe: string;
      evaluationWindows: Array<{ id: string; fromOpenTime: number; toOpenTime: number }>;
      operatorPlan: { candidateBudget: number; maxExperiments: number };
    };
    const preloadedCandlesByKey = Object.fromEntries(body.evaluationWindows.map((window) => [
      `${body.symbols[0]}|${window.id}`,
      generateSyntheticCandlesForRange(window.fromOpenTime, window.toOpenTime, 15 * 60 * 1000),
    ]));
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir },
      preloadedCandlesByKey,
    });
    const created = createStrategySearchJobApi(body, { rootDir });

    startStrategySearchJobApi(created.id, { storeOptions: { rootDir }, preloadedCandlesByKey });
    await waitForSearchJobExecution(created.id);

    const finalJob = getStrategySearchJobApi(created.id, { rootDir });
    const finalPlan = getSearchPlan(created.id, { rootDir });
    const summary = buildResearchResultsSummary(created.id, { rootDir });
    const report = buildAgentResearchReport({
      job: finalJob,
      plan: finalPlan,
      summary,
      trials: listSearchTrials(created.id, { rootDir }),
      executionProfile: getJobExecutionProfile(created.id, { rootDir }),
      linkedBacktests: [],
      backtestScanLimit: 0,
      backtestScanLimitReached: false,
    });
    expect(finalJob.status).toBe("completed");
    expect(finalJob.checkpoint.completedIterations).toBe(1);
    expect(finalJob.maxExperiments).toBe(1);
    expect(finalJob.completionReason).toBe("MAX_CANDIDATE_BUDGET");
    expect(finalPlan?.uniqueEvaluatedCount).toBe(1);
    expect(finalPlan?.completionReason).toBe("MAX_CANDIDATE_BUDGET");
    expect(summary.counts.evaluatedStrategies).toBe(1);
    expect(report.source.jobId).toBe(created.id);
    expect(report.experiments.evaluatedCount).toBe(1);
    expect(report.outcome.id).toBe("normal_completed");
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
    expect(report.validation.status).toBe("INSUFFICIENT_EVIDENCE");
  });

  it("persists a rejected candidate's exact gate evidence and projects its customer reason", async () => {
    const rootDir = disposableRoot();
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "승률 60% 이상 기준으로 단일 후보를 평가해 주세요.",
    });
    const body = draft.createBody as {
      symbols: string[];
      evaluationWindows: Array<{ id: string; fromOpenTime: number; toOpenTime: number }>;
    };
    const preloadedCandlesByKey = Object.fromEntries(body.evaluationWindows.map((window) => [
      `${body.symbols[0]}|${window.id}`,
      generateSyntheticCandlesForRange(window.fromOpenTime, window.toOpenTime, 15 * 60 * 1000),
    ]));
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir },
      preloadedCandlesByKey,
      evaluate: rejectWinRateBelowThreshold,
    });
    const created = createStrategySearchJobApi(body, { rootDir, researchObjectiveKo: draft.researchObjectiveKo });
    startStrategySearchJobApi(created.id, { storeOptions: { rootDir }, preloadedCandlesByKey });
    await waitForSearchJobExecution(created.id);

    const trials = listSearchTrials(created.id, { rootDir });
    const trial = trials[0];
    const profile = getJobExecutionProfile(created.id, { rootDir });
    const summary = buildResearchResultsSummary(created.id, { rootDir });
    const report = buildAgentResearchReport({
      job: getStrategySearchJobApi(created.id, { rootDir }),
      plan: getSearchPlan(created.id, { rootDir }),
      summary,
      trials,
      executionProfile: profile,
      linkedBacktests: [],
      backtestScanLimit: 0,
      backtestScanLimitReached: false,
    });

    expect(trials).toHaveLength(1);
    expect(trial?.passed).toBe(false);
    expect(trial?.customerFailureReasonCodes).toContain("MIN_WIN_RATE");
    expect(trial?.windowResults[0]?.winRate).toBe(0.59);
    expect(profile?.passPolicy.thresholds.minWinRate).toBe(0.6);
    expect(summary.counts.evaluatedStrategies).toBe(1);
    expect(report.experiments.rejectedTrialCount).toBe(1);
    expect(report.experiments.rejectionReasons).toContainEqual({
      code: "MIN_WIN_RATE",
      labelKo: "최소 승률 조건 미통과",
      count: 1,
    });
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
  });

  it("settles a cooperative cancellation to persisted cancelled outcome", async () => {
    const rootDir = disposableRoot();
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "BTCUSDT 15m에서 승률 60% 이상으로 단일 후보를 평가해 주세요.",
    });
    const body = draft.createBody as {
      symbols: string[];
      evaluationWindows: Array<{ id: string; fromOpenTime: number; toOpenTime: number }>;
    };
    const preloadedCandlesByKey = Object.fromEntries(body.evaluationWindows.map((window) => [
      `${body.symbols[0]}|${window.id}`,
      generateSyntheticCandlesForRange(window.fromOpenTime, window.toOpenTime, 15 * 60 * 1000),
    ]));
    let signalEvaluationStarted!: () => void;
    let releaseEvaluation!: () => void;
    const evaluationStarted = new Promise<void>((resolve) => { signalEvaluationStarted = resolve; });
    const evaluationGate = new Promise<void>((resolve) => { releaseEvaluation = resolve; });
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir },
      preloadedCandlesByKey,
      evaluate: async (input) => {
        signalEvaluationStarted();
        await evaluationGate;
        return rejectWinRateBelowThreshold(input);
      },
    });
    const created = createStrategySearchJobApi(body, { rootDir });
    startStrategySearchJobApi(created.id, { storeOptions: { rootDir }, preloadedCandlesByKey });
    await evaluationStarted;

    const cancellationRequest = cancelStrategySearchJobApi(created.id, { rootDir });
    expect(["cancel_requested", "cancelled"]).toContain(cancellationRequest.status);
    releaseEvaluation();
    await waitForSearchJobExecution(created.id);

    const finalJob = getStrategySearchJobApi(created.id, { rootDir });
    const persistedJob = getSearchJob(created.id, { rootDir });
    const finalPlan = getSearchPlan(created.id, { rootDir });
    const summary = buildResearchResultsSummary(created.id, { rootDir });
    expect(finalJob.status).toBe("cancelled");
    expect(persistedJob?.cancellationAcknowledgedAt).toBeTruthy();
    expect(persistedJob?.resultsPreserved).toBe(true);
    expect(finalPlan?.completionReason).toBe("USER_CANCELLED");
    expect(finalPlan?.qualifiedHashes).toEqual([]);
    expect(summary.counts.evaluatedStrategies).toBe(0);
    expect(summary.outcome.id).toBe("user_stopped");
    expect(summary.outcome.titleKo).toBe("사용자 중지");
    expect(summary.outcome.isPresentedAsCompleted).toBe(false);
  });

  it.each([
    "샤프 비율 1.5 이상인 후보를 찾아 주세요.",
    "최대 50001회 실험으로 조사해 주세요.",
    "최대 50001개 후보를 비교해 주세요.",
  ])("does not produce an executable Search step for unresolved hard constraints: %s", (objective) => {
    const draft = buildSearchPlanDraft({ researchObjectiveKo: objective });
    const plan = buildNewSearchPlan({
      symbol: draft.symbol,
      timeframe: draft.timeframe,
      researchObjectiveKo: objective,
    });

    expect(draft.validationOk).toBe(false);
    expect(plan.steps).toEqual([]);
  });

  it.each([
    "거래당 위험을 최대 1%로 제한해 주세요.",
    "최대 거래당 위험 1%로 제한해 주세요.",
    "risk per trade at most 1%.",
    "1% 이하 거래당 위험을 적용해 주세요.",
    "최대 포지션 크기 5%로 조사해 주세요.",
    "position size at most 5%.",
    "거래당 손절 2% 이하로 조사해 주세요.",
    "손절을 2 ATR로 제한해 주세요.",
    "2 ATR stop loss.",
    "take profit at least 4%.",
    "take profit target 3 ATR.",
    "4% take profit target.",
    "하루 최대 손실 2%로 제한해 주세요.",
    "daily loss limit 2%.",
  ])("does not create a Search action for an unsupported hard risk/execution constraint: %s", (objective) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "1h",
      researchObjectiveKo: objective,
    });
    const plan = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "1h",
      researchObjectiveKo: objective,
    });

    expect(draft.validationOk).toBe(false);
    expect(draft.unresolvedConstraintTerms.length).toBeGreaterThan(0);
    expect(plan.steps).toEqual([]);
  });
});
