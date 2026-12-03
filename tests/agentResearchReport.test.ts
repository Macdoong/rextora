import { afterEach, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildAgentResearchReport,
  projectCustomerResearchReport,
  projectAgentWalkForwardEvidence,
  projectAgentHeldOutValidation,
  summarizeWalkForwardSearchGateTrials,
} from "@/src/lib/rextora/agent/v2/research/researchReport";
import { factsFromResearchReport } from "@/src/lib/rextora/agent/agentDataFetcher";
import type { StrategySearchTrial } from "@/src/lib/rextora/strategySearch/types";
import type { ResearchResultCard } from "@/src/lib/rextora/strategySearch/researchResultsSummary";
import type { ResearchResultsSummary } from "@/src/lib/rextora/strategySearch/researchResultsSummary";
import { hashCandleInput } from "@/src/lib/rextora/strategySearch/jobDataEvidence";
import { computeParamsHash } from "@/src/lib/rextora/strategy/strategyHash";
import { buildRiskConcentrationEvidence } from "@/src/lib/rextora/strategySearch/riskConcentrationEvidence";
import { stampResearchEvaluation } from "@/src/lib/rextora/strategySearch/researchEvaluationIdentity";
import { buildSearchObjectiveSettingProvenance } from "@/src/lib/rextora/strategySearch/searchObjectiveProvenance";
import { getSavedBacktest, saveBacktestResult } from "@/src/lib/rextora/backtest/backtestStore";
import { overrideRextoraDataDir } from "./helpers/productionResearchBaseline";
import { createEmptySearchPlan } from "@/src/lib/rextora/strategySearch/searchPlan";
import { candidateReviewToken } from "@/src/lib/rextora/strategySearch/candidateReviewIdentity";
import { makePersistedJitterIdentity } from "./helpers/persistedJitterIdentity";
import { resolveResearchOutcome } from "@/src/lib/rextora/strategySearch/researchOutcome";
import { DEMO_JOB_ID } from "@/src/lib/rextora/firstRun/demoIdentity";
import { searchFamilyGatePassClaim } from "@/src/lib/rextora/agent/v2/research/hypothesisOutcomeEvaluation";

const isolatedStoreCleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of isolatedStoreCleanups.splice(0).reverse()) cleanup();
});

describe("AI Search setting provenance", () => {
  it("does not infer omitted market and date settings as defaults without persisted source metadata", () => {
    const objective = "낮은 낙폭을 우선하는 전략을 조사해 주세요.";
    const window = {
      id: "full",
      label: "전체 구간",
      fromOpenTime: Date.UTC(2024, 0, 1),
      toOpenTime: Date.UTC(2024, 11, 31),
      requiredForPass: true,
    };
    const provenance = buildSearchObjectiveSettingProvenance({
      objective,
      job: {
        symbols: ["ETHUSDT"],
        timeframe: "15m",
        evaluationWindows: [window],
      },
      plan: {
        depthProfile: "standard",
        spaces: [{ id: "order_block" }],
        candidateBudget: 1,
        maxExperiments: 1,
        maxRuntimeMs: null,
      } as never,
      executionProfile: {
        passPolicy: { thresholds: {} },
        baseCostConfig: {
          feeRate: 0,
          slippageRate: 0,
          fundingRate: 0,
          applyFunding: false,
          spreadRate: 0,
          applySpread: false,
        },
      } as never,
    });

    expect(provenance?.knownDefaults.map((setting) => setting.key)).not.toEqual(expect.arrayContaining([
      "symbol",
      "timeframe",
      "analysisPeriod",
    ]));
    expect(provenance?.explicitRequirements).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "symbol" }),
      expect.objectContaining({ key: "timeframe" }),
    ]));
    expect(provenance).toMatchObject({ status: "partial", otherSettingsSource: "not_recorded" });

  });

  it("classifies approved defaults, inherited context, and planner assumptions only when their exact values are applied", () => {
    const objective = "낮은 낙폭을 우선하는 전략을 조사해 주세요.";
    const window = {
      id: "full",
      label: "전체 구간",
      fromOpenTime: Date.UTC(2024, 0, 1),
      toOpenTime: Date.UTC(2024, 11, 31),
      requiredForPass: true,
    };
    const settingSourceSnapshot = [
      { key: "symbol", value: "ETHUSDT", reasonKo: "Search 기본 심볼", source: "automatic" as const },
      { key: "timeframe", value: "15m", reasonKo: "Search 기본 주기", source: "automatic" as const },
      { key: "analysisPeriod", value: "2024-01-01 — 2024-12-31 (UTC 날짜)", reasonKo: "Search 기본 기간", source: "automatic" as const },
      { key: "patterns", value: "Order Block", reasonKo: "검토 전 계획 가정", source: "schema" as const },
      { key: "feeRate", value: "0", reasonKo: "이전 Search에서 상속", source: "context" as const },
    ];
    const provenance = buildSearchObjectiveSettingProvenance({
      objective,
      job: { symbols: ["ETHUSDT"], timeframe: "15m", evaluationWindows: [window] },
      plan: {
        depthProfile: "standard",
        spaces: [{ id: "order_block", labelKo: "Order Block" }],
        candidateBudget: 1,
        maxExperiments: 1,
        maxRuntimeMs: null,
        settingSourceSnapshot,
      } as never,
      executionProfile: {
        passPolicy: { thresholds: {} },
        baseCostConfig: {
          feeRate: 0,
          slippageRate: 0,
          fundingRate: 0,
          applyFunding: false,
          spreadRate: 0,
          applySpread: false,
        },
      } as never,
    });

    expect(provenance?.settingSources).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "symbol", origin: "verified_default", status: "applied" }),
      expect.objectContaining({ key: "timeframe", origin: "verified_default", status: "applied" }),
      expect.objectContaining({ key: "analysisPeriod", origin: "verified_default", status: "applied" }),
      expect.objectContaining({ key: "patterns", origin: "planner_assumption", status: "applied" }),
      expect.objectContaining({ key: "feeRate", origin: "inherited_context", status: "applied" }),
    ]));
    expect(provenance?.knownDefaults.map((setting) => setting.key)).toEqual(expect.arrayContaining([
      "symbol", "timeframe", "analysisPeriod",
    ]));
    expect(provenance?.knownDefaults.map((setting) => setting.key)).not.toContain("feeRate");
  });

  it("records an explicitly applied funding rate as a user requirement", () => {
    const objective = "BTCUSDT 15분봉에서 펀딩률 0.01%를 적용해 조사해 주세요.";
    const window = {
      id: "full",
      label: "전체 구간",
      fromOpenTime: Date.UTC(2024, 0, 1),
      toOpenTime: Date.UTC(2024, 11, 31),
      requiredForPass: true,
    };
    const provenance = buildSearchObjectiveSettingProvenance({
      objective,
      job: { symbols: ["BTCUSDT"], timeframe: "15m", evaluationWindows: [window] },
      plan: {
        depthProfile: "standard",
        spaces: [{ id: "order_block", labelKo: "Order Block" }],
        candidateBudget: 1,
        maxExperiments: 1,
        maxRuntimeMs: null,
        settingSourceSnapshot: [
          { key: "fundingRate", value: "0.0001", reasonKo: "사용자가 명시한 펀딩률", source: "evidence" as const },
        ],
      } as never,
      executionProfile: {
        passPolicy: { thresholds: {} },
        baseCostConfig: {
          feeRate: 0.0004,
          slippageRate: 0.0002,
          fundingRate: 0.0001,
          applyFunding: true,
          spreadRate: 0,
          applySpread: false,
        },
      } as never,
    });

    expect(provenance?.explicitRequirements).toEqual(expect.arrayContaining([
      expect.objectContaining({
        key: "fundingRate",
        labelKo: "펀딩률",
        requestedValueKo: "0.01%",
        appliedValueKo: "0.01%",
        status: "applied",
      }),
    ]));
    expect(provenance?.settingSources).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "fundingRate", origin: "user_requirement", status: "applied" }),
    ]));
  });
});

function buildReport(
  overrides: Partial<Parameters<typeof buildAgentResearchReport>[0]> = {},
  cardOverrides: Partial<ResearchResultCard> = {},
  summaryOverrides: Partial<{
    jobId: string;
    status: string;
    outcome: {
      id: string;
      titleKo: string;
      detailKo: string;
      usable: boolean;
      isPresentedAsCompleted: boolean;
    };
    counts: { evaluatedStrategies: number; stageFinalRecommendable: number };
    rankingObjective: "balanced_composite" | "maximize_total_return" | "minimize_max_drawdown" | "maximize_win_rate";
    rankingObjectiveLabelKo: string;
    cscvEvidence: ResearchResultsSummary["cscvEvidence"];
    top10: ResearchResultCard[];
    representatives: ResearchResultCard[];
  }> = {},
  withCurrentLookAheadAudit = false,
  trialOverrides: StrategySearchTrial[] | null = null,
  withCurrentMarketRegimeEvidence = false,
  marketRegimeVariant: "hash_mismatch" | "context_hash_mismatch" | "candidate_mismatch" | "params_mismatch" | "window_mismatch" | "engine_mismatch" | "protocol_mismatch" | "insufficient_sample" | null = null,
  withCurrentRiskConcentrationEvidence = false,
  riskConcentrationVariant: "hash_mismatch" | "candidate_mismatch" | "params_mismatch" | "window_mismatch" | "engine_mismatch" | "concentrated" | "insufficient_sample" | "month_outside_window" | null = null,
) {
  const card = {
    iteration: 2,
    candidateId: "c2",
    paramsHash: "candidate-hash-2",
    sourceResearchJobId: "job-report-1",
    displayAlias: "후보 2",
    symbol: "BTCUSDT",
    timeframe: "15m",
    finalRecommendable: false,
    netReturn: 0.12,
    maxDrawdown: 0.08,
    tradeCount: 23,
    profitFactor: 1.4,
    winRate: 0.59,
    totalCost: 0.01,
    stressPassed: true,
    jitterPassed: null,
    ...cardOverrides,
  };
  const job = {
    id: "job-report-1",
    status: "completed",
    createdAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:01:00.000Z",
    analysisStartUtc: "2024-01-01T00:00:00.000Z",
    analysisEndUtc: "2025-01-01T00:00:00.000Z",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    searchVersion: "search-v1",
    config: {
      evaluationWindowIds: ["train-a"],
      evaluationWindows: [{
        id: "train-a",
        fromOpenTime: Date.UTC(2024, 0, 1),
        toOpenTime: Date.UTC(2025, 0, 1),
      }],
      dataVersion: "data-v3",
    },
  } as unknown as Parameters<typeof buildAgentResearchReport>[0]["job"];
  const summary = {
    jobId: job.id,
    status: job.status,
    outcome: { id: "completed", isPresentedAsCompleted: true, detailKo: "탐색 완료" },
    counts: { evaluatedStrategies: 2, stageFinalRecommendable: 0 },
    cscvEvidence: { available: false, reason: "unsupported_search_protocol" },
    top10: [card],
    representatives: [card],
    selectionSummary: { whyTopSelected: ["실제 결과 요약"], nextActions: ["후보를 추가 검토하세요"] },
    provenanceNote: "실제 저장된 탐색 결과 기준",
    ...summaryOverrides,
  } as unknown as Parameters<typeof buildAgentResearchReport>[0]["summary"];
  const trials: StrategySearchTrial[] = [
    {
      jobId: job.id, iteration: 1, candidateId: "c1", params: {}, paramsHash: "h1", generatorType: "random",
      parentCandidateIds: [], score: null, passed: false,
      failureReasons: [{ code: "MAX_MDD", message: "SECRET_INTERNAL_ENGINE_DETAIL" }],
      windowResults: [], costStressResults: [], jitterResults: [], durationMs: 1, createdAt: job.createdAt,
    },
    {
      jobId: job.id, iteration: 2, candidateId: "c2", params: {}, paramsHash: card.paramsHash, generatorType: "random",
      parentCandidateIds: [], score: 1, passed: true, failureReasons: [], windowResults: [{
        windowId: "train-a", symbol: "BTCUSDT", totalReturn: 0.12, mdd: 0.08, trades: 23,
        winRate: 0.59, profitFactor: 1.4, totalCost: 0.01,
      }],
      costStressResults: [{ passed: true }], jitterResults: [], durationMs: 2, createdAt: job.createdAt,
      engineCostModel: "safe_execution_price_v1",
      ...(withCurrentLookAheadAudit
        ? {
            lookAheadAudit: {
              version: "search_no_lookahead_v1",
              evaluator: "safe_v44",
              engineCostModel: "safe_execution_price_v1",
            },
          }
        : {}),
      ...(withCurrentMarketRegimeEvidence
        ? {
            marketRegimeEvidence: [{
              version: "entry_market_regime_v2",
              candleSha256: marketRegimeVariant === "hash_mismatch" ? "b".repeat(64) : "a".repeat(64),
              regimeContextEvidence: {
                status: "captured",
                source: "preloaded_fixture",
                timeframe: "1h",
                requestedFromUtc: "2023-12-01T00:00:00.000Z",
                requestedToUtc: "2023-12-31T00:00:00.000Z",
                actualFirstCandleUtc: "2023-12-01T00:00:00.000Z",
                actualLastCandleUtc: "2023-12-31T00:00:00.000Z",
                candleCount: 31,
                candleSha256: marketRegimeVariant === "context_hash_mismatch" ? "b".repeat(64) : "c".repeat(64),
              },
              lookbackDays: marketRegimeVariant === "protocol_mismatch" ? 45 : 30,
              trendThreshold: 0.1,
              highVolatilityAnnualizedThreshold: 0.8,
              asOfRule: "last_completed_utc_day_before_entry",
              candidateId: marketRegimeVariant === "candidate_mismatch" ? "another-candidate" : "c2",
              paramsHash: marketRegimeVariant === "params_mismatch" ? "another-params-hash" : card.paramsHash,
              symbol: "BTCUSDT",
              timeframe: "15m",
              windowId: marketRegimeVariant === "window_mismatch" ? "another-window" : "train-a",
              requestedFrom: Date.UTC(2024, 0, 1),
              requestedTo: Date.UTC(2025, 0, 1),
              engineCostModel: marketRegimeVariant === "engine_mismatch" ? "event_sequence_ledger_v0" : "safe_execution_price_v1",
              tradeCount: marketRegimeVariant === "insufficient_sample" ? 10 : 60,
              classifiedTradeCount: marketRegimeVariant === "insufficient_sample" ? 10 : 60,
              unclassifiedTradeCount: 0,
              missingOutcomeCount: 0,
              regimes: [
                { key: "up_normal", trend: "up", volatility: "normal", tradeCount: marketRegimeVariant === "insufficient_sample" ? 5 : 30, outcomeCount: marketRegimeVariant === "insufficient_sample" ? 5 : 30, entryMonthCount: marketRegimeVariant === "insufficient_sample" ? 1 : 3, netPnlUsdt: 120, profitableTradeCount: marketRegimeVariant === "insufficient_sample" ? 3 : 18 },
                { key: "down_high", trend: "down", volatility: "high", tradeCount: marketRegimeVariant === "insufficient_sample" ? 5 : 30, outcomeCount: marketRegimeVariant === "insufficient_sample" ? 5 : 30, entryMonthCount: marketRegimeVariant === "insufficient_sample" ? 1 : 3, netPnlUsdt: -35, profitableTradeCount: marketRegimeVariant === "insufficient_sample" ? 2 : 13 },
              ],
            }],
          }
        : {}),
      ...(withCurrentRiskConcentrationEvidence
        ? (() => {
            const months = Array.from({ length: riskConcentrationVariant === "insufficient_sample" ? 8 : 12 }, (_, index) => ({
              month: `${riskConcentrationVariant === "month_outside_window" ? 2023 : 2024 + Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, "0")}`,
              trades: 2,
              netPnlUsdt: index < 6
                ? riskConcentrationVariant === "concentrated" ? (index === 0 ? 40 : 4) : 10
                : -1,
            }));
            const generated = buildRiskConcentrationEvidence({
              candles: [{ openTime: 1, closeTime: 2, open: 1, high: 1, low: 1, close: 1, volume: 1 }],
              monthlyReturns: months,
              candidateId: riskConcentrationVariant === "candidate_mismatch" ? "another-candidate" : "c2",
              paramsHash: riskConcentrationVariant === "params_mismatch" ? "another-params-hash" : card.paramsHash,
              symbol: "BTCUSDT",
              timeframe: "15m",
              windowId: riskConcentrationVariant === "window_mismatch" ? "another-window" : "train-a",
              requestedFrom: Date.UTC(2024, 0, 1),
              requestedTo: Date.UTC(2025, 0, 1),
              engineCostModel: riskConcentrationVariant === "engine_mismatch" ? "event_sequence_ledger_v0" : "safe_execution_price_v1",
            })!;
            return {
              riskConcentrationEvidence: [{
                ...generated,
                candleSha256: riskConcentrationVariant === "hash_mismatch" ? "b".repeat(64) : "a".repeat(64),
              }],
            };
          })()
        : {}),
    },
  ];
  const dataEvidenceAttempts = withCurrentMarketRegimeEvidence || withCurrentRiskConcentrationEvidence
    ? [{
        schemaVersion: 1 as const,
        jobId: job.id,
        attemptId: "00000000-0000-4000-8000-000000000001",
        source: "preloaded_fixture" as const,
        dataVersion: "data-v3",
        startedAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        status: "captured" as const,
        windows: [{
          symbol: "BTCUSDT",
          timeframe: "15m",
          windowId: "train-a",
          requestedFromUtc: "2024-01-01T00:00:00.000Z",
          requestedToUtc: "2025-01-01T00:00:00.000Z",
          actualFirstCandleUtc: "2024-01-01T00:00:00.000Z",
          actualLastCandleUtc: "2024-12-31T23:45:00.000Z",
          candleCount: 35_040,
          candleSha256: "a".repeat(64),
          regimeContextEvidence: {
            status: "captured" as const,
            source: "preloaded_fixture" as const,
            timeframe: "1h" as const,
            requestedFromUtc: "2023-12-01T00:00:00.000Z",
            requestedToUtc: "2023-12-31T00:00:00.000Z",
            actualFirstCandleUtc: "2023-12-01T00:00:00.000Z",
            actualLastCandleUtc: "2023-12-31T00:00:00.000Z",
            candleCount: 31,
            candleSha256: "c".repeat(64),
          },
          pagesFetched: 1,
          expectedBars: 35_040,
          paginationTerminatedBy: "fixture_complete",
        }],
      }]
    : [];
  const effectiveTrials = trialOverrides?.map((trial) => {
    const source = trials.find((item) =>
      item.jobId === trial.jobId && item.iteration === trial.iteration &&
      item.candidateId === trial.candidateId && item.paramsHash === trial.paramsHash,
    );
    return {
      ...source,
      ...trial,
      lookAheadAudit: trial.lookAheadAudit ?? source?.lookAheadAudit,
      marketRegimeEvidence: trial.marketRegimeEvidence ?? source?.marketRegimeEvidence,
      riskConcentrationEvidence: trial.riskConcentrationEvidence ?? source?.riskConcentrationEvidence,
    } as StrategySearchTrial;
  }) ?? trials;
  return buildAgentResearchReport({
    job, plan: null, summary, trials: effectiveTrials, executionProfile: null, linkedBacktests: [],
    dataEvidenceAttempts,
    backtestScanLimit: 100, backtestScanLimitReached: false, ...overrides,
  });
}

describe("research report demo evidence boundary", () => {
  it("marks only the reserved synthetic demo job in the customer projection", () => {
    const regularReport = buildReport();
    expect(projectCustomerResearchReport(regularReport).isDemoFixture).toBe(false);

    const demoReport = buildReport();
    demoReport.source.jobId = DEMO_JOB_ID;
    expect(projectCustomerResearchReport(demoReport).isDemoFixture).toBe(true);
  });
});

describe("research report canonical trial identity", () => {
  it("projects the authoritative CSCV diagnostic without changing candidate review eligibility", () => {
    const diagnostic = {
      available: true as const,
      method: "cscv_compounded_net_return_v2" as const,
      candidateCount: 4,
      partitionCount: 6,
      splitCount: 20,
      belowMedianSplitWeight: 7,
      pbo: 0.35,
    };
    const report = buildReport({}, {}, { cscvEvidence: diagnostic });
    const customer = projectCustomerResearchReport(report);

    expect(report.validation.overfittingDiagnostic).toEqual(diagnostic);
    expect(customer.validation.overfittingDiagnostic).toMatchObject({
      status: "available",
      methodLabelKo: "CSCV · 복리 순수익 v2",
      candidateCount: 4,
      partitionCount: 6,
      splitCount: 20,
      belowMedianSplitWeight: 7,
      pbo: 0.35,
    });
    expect(customer.validation.overfittingDiagnostic?.status === "available"
      ? customer.validation.overfittingDiagnostic.interpretationKo
      : "").toContain("Sharpe 기반 PBO가 아닙니다");
    expect(customer.validation.overfittingDiagnostic?.status === "available"
      ? customer.validation.overfittingDiagnostic.interpretationKo
      : "").toContain("동률 후보는 동일 확률로 선택");
    expect(customer.validation.overfittingDiagnostic).not.toHaveProperty("method");
    expect(customer.validation.overfittingDiagnostic).not.toHaveProperty("reason");
    expect(customer.recommendation).toEqual(projectCustomerResearchReport(buildReport()).recommendation);
  });

  it("localizes unavailable CSCV evidence without exposing internal reasons or changing recommendation", () => {
    const report = buildReport({}, {}, {
      cscvEvidence: { available: false, reason: "missing_data_evidence" },
    });
    const customer = projectCustomerResearchReport(report);

    expect(customer.validation.overfittingDiagnostic).toEqual({
      status: "unavailable",
      explanationKo: "기간별 입력 데이터 증거가 없어 진단을 보류했습니다.",
    });
    expect(JSON.stringify(customer.validation.overfittingDiagnostic)).not.toContain("missing_data_evidence");
    expect(customer.recommendation).toEqual(projectCustomerResearchReport(buildReport()).recommendation);
  });

  it("preserves legacy report summaries that predate CSCV evidence", () => {
    const report = buildReport();
    report.validation.overfittingDiagnostic = undefined;

    expect(projectCustomerResearchReport(report).validation).not.toHaveProperty("overfittingDiagnostic");
  });

  it("reports the persisted search ranking basis separately from final recommendation review", () => {
    const report = buildReport({}, {}, {
      rankingObjective: "minimize_max_drawdown",
      rankingObjectiveLabelKo: "최대 낙폭 최소화",
    });
    const customerView = projectCustomerResearchReport(report);

    expect(customerView.rankingBasis).toEqual({
      labelKo: "최대 낙폭 최소화",
      scopeKo: "같은 실행 비용 모델 그룹 안에서만 적용",
      finalReviewKo: expect.stringContaining("합격 게이트나 최종 추천을 바꾸지 않습니다"),
    });
  });

  it("excludes a final-gate summary candidate when the persisted params hash does not match its parameters", () => {
    const canonicalParams = { ema_fast: 10, cost_guard_k: 3 };
    const canonicalParamsHash = computeParamsHash(canonicalParams);
    const trialFor = (params: Record<string, unknown>): StrategySearchTrial => ({
      jobId: "job-report-1",
      iteration: 2,
      candidateId: "c2",
      params,
      paramsHash: canonicalParamsHash,
      generatorType: "random",
      parentCandidateIds: [],
      score: 1,
      passed: true,
      failureReasons: [],
      windowResults: [{
        windowId: "train-a",
        symbol: "BTCUSDT",
        totalReturn: 0.12,
        mdd: 0.08,
        trades: 23,
        winRate: 0.59,
        profitFactor: 1.4,
        totalCost: 0.01,
      }],
      costStressResults: [{ passed: true }],
      jitterResults: [{ sampleIndex: 0, paramsHash: `jitter-${canonicalParamsHash}-0`, passed: true, score: 1 }],
      durationMs: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      ...makePersistedJitterIdentity({
        paramsHash: canonicalParamsHash,
        sampleCount: 1,
        minimumPassRate: 1,
        maximumScoreDropRatio: 0.35,
      }),
    });
    const card = {
      paramsHash: canonicalParamsHash,
      finalRecommendable: true,
      jitterPassed: true,
    };
    const summary = { counts: { evaluatedStrategies: 2, stageFinalRecommendable: 1 } };
    const valid = buildReport({}, card, summary, false, [trialFor(canonicalParams)]);
    expect(valid.candidates[0]?.status).toBe("search_gate_qualified");
    expect(valid.candidates[0]?.costGuardK).toBe(3);
    expect(projectCustomerResearchReport(valid).candidates[0]).not.toHaveProperty("costGuardK");

    const mismatched = buildReport({}, card, summary, false, [
      trialFor({ ema_fast: 20 }),
    ]);

    expect(mismatched.candidates).toEqual([]);
    expect(mismatched.recommendation.status).toBe("NO_RECOMMENDATION");
  });

  it("does not count a passed trial with a non-canonical params hash as an evaluated or gate-passed experiment", () => {
    const canonicalParams = { ema_fast: 10, cost_guard_k: 3 };
    const canonicalParamsHash = computeParamsHash(canonicalParams);
    const trial: StrategySearchTrial = {
      jobId: "job-report-1",
      iteration: 7,
      candidateId: "c7",
      params: { ema_fast: 20, cost_guard_k: 3 },
      paramsHash: canonicalParamsHash,
      generatorType: "random",
      parentCandidateIds: [],
      score: 1,
      passed: true,
      failureReasons: [],
      windowResults: [{
        windowId: "train-a",
        symbol: "BTCUSDT",
        totalReturn: 0.1,
        mdd: -0.03,
        trades: 20,
      }],
      costStressResults: [],
      jitterResults: [],
      durationMs: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const report = buildReport(
      {},
      {},
      { counts: { evaluatedStrategies: 1, stageFinalRecommendable: 0 }, top10: [], representatives: [] },
      false,
      [trial],
    );

    expect(report.experiments.persistedTrialCount).toBe(1);
    expect(report.experiments.evaluatedCount).toBeNull();
    expect(report.experiments.gatePassedCount).toBe(0);
    expect(report.experiments.unverifiedIdentityCount).toBe(1);
    expect(report.experiments.searchGateCandidateCount).toBeNull();
    expect(report.validation.missingEvidenceKo.join(" "))
      .toContain("파라미터 해시가 실제 파라미터와 일치하지 않아 평가·게이트 집계에서 제외했습니다");
  });

  it("does not count a canonical passed trial with missing evaluation-window results", () => {
    const params = { ema_fast: 10 };
    const trial: StrategySearchTrial = {
      jobId: "job-report-1",
      iteration: 8,
      candidateId: "c8",
      params,
      paramsHash: computeParamsHash(params),
      generatorType: "random",
      parentCandidateIds: [],
      score: 1,
      passed: true,
      failureReasons: [],
      windowResults: [],
      costStressResults: [],
      jitterResults: [],
      durationMs: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const report = buildReport(
      {},
      {},
      { counts: { evaluatedStrategies: 1, stageFinalRecommendable: 0 }, top10: [], representatives: [] },
      false,
      [trial],
    );

    expect(report.experiments.persistedTrialCount).toBe(1);
    expect(report.experiments.evaluatedCount).toBeNull();
    expect(report.experiments.gatePassedCount).toBe(0);
    expect(report.experiments.incompleteEvaluationCount).toBe(1);
    expect(report.experiments.searchGateCandidateCount).toBeNull();
    expect(report.validation.missingEvidenceKo.join(" "))
      .toContain("심볼·평가 구간 결과가 누락·중복되었거나 유한한 지표가 아니어서 평가·게이트 집계에서 제외했습니다");
  });

  it.each([
    ["fractional", 5.5],
    ["negative", -1],
    ["unsafe integer", Number.MAX_SAFE_INTEGER + 1],
  ] as const)("does not count a canonical passed trial with a %s trade count as evaluated evidence", (_label, trades) => {
    const params = { ema_fast: 10 };
    const trial: StrategySearchTrial = {
      jobId: "job-report-1",
      iteration: 8,
      candidateId: "c8",
      params,
      paramsHash: computeParamsHash(params),
      generatorType: "random",
      parentCandidateIds: [],
      score: 1,
      passed: true,
      failureReasons: [],
      windowResults: [{
        windowId: "train-a",
        symbol: "BTCUSDT",
        totalReturn: 0.1,
        mdd: -0.03,
        trades,
      }],
      costStressResults: [],
      jitterResults: [],
      durationMs: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const report = buildReport(
      {},
      {},
      { counts: { evaluatedStrategies: 1, stageFinalRecommendable: 0 }, top10: [], representatives: [] },
      false,
      [trial],
    );

    expect(report.experiments.persistedTrialCount).toBe(1);
    expect(report.experiments.incompleteEvaluationCount).toBe(1);
    expect(report.experiments.evaluatedCount).toBeNull();
    expect(report.experiments.gatePassedCount).toBe(0);
    expect(report.experiments.searchGateCandidateCount).toBeNull();
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
    expect(report.validation.missingEvidenceKo.join(" "))
      .toContain("심볼·평가 구간 결과가 누락·중복되었거나 유한한 지표가 아니어서 평가·게이트 집계에서 제외했습니다");
  });
});

describe("research report execution resource provenance", () => {
  it("projects persisted Search limits and active elapsed time without inventing compute cost", () => {
    const maxRuntimeMs = 12 * 60_000;
    const plan = createEmptySearchPlan({
      searchName: "bounded resource fixture",
      depthProfile: "standard",
      qualificationProfile: "balanced",
      qualifiedTarget: 1,
      candidateBudget: 40,
      maxExperiments: 80,
      stageBatchSize: 20,
      maxRuntimeMs,
      spaces: [{ id: "ema_core", labelKo: "EMA 추세" }],
    });
    plan.candidateBudgetUsed = 7;
    const report = buildReport({
      job: {
        id: "job-report-1",
        status: "completed",
        createdAt: "2026-01-01T00:00:00.000Z",
        finishedAt: "2026-01-01T00:04:00.000Z",
        analysisStartUtc: "2024-01-01T00:00:00.000Z",
        analysisEndUtc: "2025-01-01T00:00:00.000Z",
        elapsedMs: 125_000,
        maxRuntimeMs,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        searchVersion: "search-v1",
        config: { evaluationWindowIds: ["train-a"], evaluationWindows: [{ id: "train-a" }], dataVersion: "data-v3" },
      } as never,
      plan,
    });

    expect(report.execution).toEqual({
      depthProfile: "standard",
      candidateBudget: 40,
      maxExperiments: 80,
      stageBatchSize: 20,
      maxRuntimeMs,
      runtimeLimitStatus: "configured",
      activeElapsedMs: 125_000,
      computeCostUsd: null,
      computeCostStatus: "not_priced",
    });
    expect(projectCustomerResearchReport(report).execution).toEqual(report.execution);
  });

  it("reports unavailable legacy limits and runtime as unknown, never zero", () => {
    const report = buildReport();
    const execution = projectCustomerResearchReport(report).execution;
    expect(execution).toMatchObject({
      candidateBudget: null,
      maxExperiments: null,
      stageBatchSize: null,
      maxRuntimeMs: null,
      runtimeLimitStatus: "unavailable",
      activeElapsedMs: null,
      computeCostUsd: null,
      computeCostStatus: "not_priced",
    });
  });
});

describe("research hypothesis persistence without a Search-family mapping", () => {
  it("retains an unmapped conceptual hypothesis without inventing linked trials or an outcome", () => {
    const plan = createEmptySearchPlan({
      searchName: "unmapped hypothesis fixture",
      researchObjectiveKo: "가설 보존 경계를 확인합니다.",
      depthProfile: "standard",
      qualificationProfile: "balanced",
      qualifiedTarget: 1,
      candidateBudget: 2,
      maxExperiments: 2,
      stageBatchSize: 2,
      maxRuntimeMs: 60_000,
      spaces: [{ id: "order_block", labelKo: "오더블럭" }],
    });
    plan.researchHypotheses = [{
      titleKo: "미연결된 거래량 가설",
      hypothesisKo: "특정 거래량 변화가 후보 진입과 관련될 수 있습니다.",
      rationaleKo: "현재 지원 탐색 영역에 정확히 대응하는 실행 정의가 없습니다.",
      testablePredictionKo: "사전 정의된 거래량 조건이 있는 후보가 대조군보다 높은 통과율을 보입니다.",
      falsificationCriteriaKo: "사전 정의된 충분한 표본에서 통과율 차이가 관찰되지 않습니다.",
      assumptionsKo: [],
      status: "untested",
    }];

    const report = buildReport({ plan });
    const hypothesis = report.researchHypotheses[0];

    expect(hypothesis).toMatchObject({
      titleKo: "미연결된 거래량 가설",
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
    expect(hypothesis).not.toHaveProperty("outcomeEvaluation");
    expect(projectCustomerResearchReport(report).researchHypotheses?.[0]).toMatchObject({
      patternSpaceLabelKo: "탐색 영역 연결 없음",
      searchEvaluatedCount: null,
      searchSpaceStatusKo: "탐색 영역 미연결",
      searchSpaceEvidence: { coverage: "not_mapped" },
      status: "untested",
    });
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
  });
});

describe("multi-market research report safety", () => {
  it("does not project malformed per-market trade counts as report evidence", () => {
    const window = {
      id: "train-a",
      label: "훈련 구간 A",
      fromOpenTime: Date.UTC(2024, 0, 1),
      toOpenTime: Date.UTC(2025, 0, 1),
      requiredForPass: true,
    };
    const job = {
      id: "job-report-1",
      status: "completed",
      createdAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:01:00.000Z",
      analysisStartUtc: "2024-01-01T00:00:00.000Z",
      analysisEndUtc: "2025-01-01T00:00:00.000Z",
      symbols: ["BTCUSDT", "ETHUSDT"],
      timeframe: "15m",
      searchVersion: "search-v1",
      config: {
        symbols: ["BTCUSDT", "ETHUSDT"],
        evaluationWindowIds: [window.id],
        evaluationWindows: [window],
        dataVersion: "data-v3",
      },
    } as never;
    const trial: StrategySearchTrial = {
      jobId: "job-report-1",
      iteration: 2,
      candidateId: "c2",
      params: {},
      paramsHash: "candidate-hash-2",
      generatorType: "random",
      parentCandidateIds: [],
      score: 1,
      passed: true,
      failureReasons: [],
      windowResults: [
        { windowId: window.id, symbol: "BTCUSDT", totalReturn: 0.12, mdd: 0.08, trades: 5.5, winRate: 0.59, profitFactor: 1.4 },
        { windowId: window.id, symbol: "ETHUSDT", totalReturn: -0.12, mdd: 0.12, trades: Number.MAX_SAFE_INTEGER + 1, winRate: 0.45, profitFactor: 0.9 },
      ],
      costStressResults: [],
      jitterResults: [],
      durationMs: 2,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const report = buildReport(
      { job },
      { symbols: ["BTCUSDT", "ETHUSDT"] },
      {},
      false,
      [trial],
    );

    expect(report.candidates[0]?.marketResults).toMatchObject([
      { symbol: "BTCUSDT", tradeCount: null },
      { symbol: "ETHUSDT", tradeCount: null },
    ]);
    expect(report.candidates[0]?.reviewEligibility).toBe(false);

    const rejected = buildReport(
      { job },
      {},
      { top10: [], representatives: [] },
      false,
      [{ ...trial, iteration: 3, candidateId: "rejected-c3", paramsHash: "rejected-hash", passed: false }],
    );
    expect(rejected.rejectedTrials[0]?.marketResults).toMatchObject([
      { symbol: "BTCUSDT", tradeCount: null },
      { symbol: "ETHUSDT", tradeCount: null },
    ]);
  });

  it("does not project first-window scalar metrics or a shortlist from a stale multi-market summary", () => {
    const paramsHash = "candidate-hash-2";
    const multiMarketTrial: StrategySearchTrial = {
      jobId: "job-report-1",
      iteration: 2,
      candidateId: "c2",
      params: {},
      paramsHash,
      generatorType: "random",
      parentCandidateIds: [],
      score: 1,
      passed: true,
      failureReasons: [],
      windowResults: [
        {
          windowId: "train-a",
          symbol: "BTCUSDT",
          totalReturn: 0.12,
          mdd: 0.08,
          trades: 23,
          winRate: 0.59,
          profitFactor: 1.4,
          totalCost: 0.01,
        },
        {
          windowId: "train-a",
          symbol: "ETHUSDT",
          totalReturn: -0.72,
          mdd: 0.41,
          trades: 8,
          winRate: 0.25,
          profitFactor: 0.3,
          totalCost: 0.02,
        },
      ],
      costStressResults: [{ passed: true }],
      jitterResults: [],
      durationMs: 2,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const report = buildReport(
      {
        job: {
          id: "job-report-1",
          status: "completed",
          createdAt: "2026-01-01T00:00:00.000Z",
          finishedAt: "2026-01-01T00:01:00.000Z",
          analysisStartUtc: "2024-01-01T00:00:00.000Z",
          analysisEndUtc: "2025-01-01T00:00:00.000Z",
          symbols: ["BTCUSDT", "ETHUSDT"],
          timeframe: "15m",
          searchVersion: "search-v1",
          config: {
            symbols: ["BTCUSDT", "ETHUSDT"],
            evaluationWindowIds: ["train-a"],
            evaluationWindows: [{
              id: "train-a",
              label: "검증 구간 A",
              fromOpenTime: Date.UTC(2024, 0, 1),
              toOpenTime: Date.UTC(2025, 0, 1),
              requiredForPass: true,
            }],
            dataVersion: "data-v3",
          },
        } as never,
      },
      { symbols: ["BTCUSDT", "ETHUSDT"] },
      {
        top10: [{
          sourceResearchJobId: "job-report-1",
          iteration: 2,
          candidateId: "c2",
          paramsHash,
          displayAlias: "후보 2",
          symbol: "BTCUSDT",
          symbols: ["BTCUSDT", "ETHUSDT"],
          timeframe: "15m",
          finalRecommendable: false,
          netReturn: 0.12,
          maxDrawdown: 0.08,
          tradeCount: 23,
          profitFactor: 1.4,
          winRate: 0.59,
          totalCost: 0.01,
          stressPassed: true,
          jitterPassed: null,
        } as ResearchResultCard],
        representatives: [{
          sourceResearchJobId: "job-report-1",
          iteration: 2,
          candidateId: "c2",
          paramsHash,
          displayAlias: "후보 2",
          symbol: "BTCUSDT",
          symbols: ["BTCUSDT", "ETHUSDT"],
          timeframe: "15m",
          finalRecommendable: false,
          netReturn: 0.12,
          maxDrawdown: 0.08,
          tradeCount: 23,
          profitFactor: 1.4,
          winRate: 0.59,
          totalCost: 0.01,
          stressPassed: true,
          jitterPassed: null,
        } as ResearchResultCard],
      },
      false,
      [multiMarketTrial],
    );

    expect(report.scope.symbols).toEqual(["BTCUSDT", "ETHUSDT"]);
    expect(report.candidates).toHaveLength(1);
    expect(report.candidates[0]).toMatchObject({
      status: "review_only",
      metrics: {
        totalReturn: null,
        mdd: null,
        tradeCount: null,
        winRate: null,
        profitFactor: null,
        totalCost: null,
      },
      marketResults: [
        { symbol: "BTCUSDT", windowId: "train-a", totalReturn: 0.12, mdd: 0.08, tradeCount: 23 },
        { symbol: "ETHUSDT", windowId: "train-a", totalReturn: -0.72, mdd: 0.41, tradeCount: 8 },
      ],
      reviewEligibility: false,
      reviewBlockers: expect.arrayContaining(["multi_market_policy_unavailable"]),
    });
    expect(report.recommendation).toMatchObject({
      status: "NO_RECOMMENDATION",
      candidateEvidenceRefs: [],
    });
    const customer = projectCustomerResearchReport(report);
    expect(customer.candidates[0]).toMatchObject({
      symbols: ["BTCUSDT", "ETHUSDT"],
      metrics: {
        totalReturn: null,
        mdd: null,
        tradeCount: null,
        winRate: null,
        profitFactor: null,
        totalCost: null,
      },
      marketResults: [
        {
          symbol: "BTCUSDT",
          windowNumber: 1,
          windowLabel: "검증 구간 A",
          requestedFromUtc: "2024-01-01T00:00:00.000Z",
          requestedToUtc: "2025-01-01T00:00:00.000Z",
          requiredForPass: true,
          totalReturn: 0.12,
          mdd: 0.08,
        },
        {
          symbol: "ETHUSDT",
          windowNumber: 1,
          windowLabel: "검증 구간 A",
          totalReturn: -0.72,
          mdd: 0.41,
        },
      ],
      paperPreparationAvailable: false,
      reviewEligibilityKo: "사용자 검토 기준 미충족",
    });
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
    expect(report.recommendation.candidateEvidenceRefs).toEqual([]);
  });

  it("projects complete rejected-trial metrics by market without deriving aggregate results", () => {
    const window = {
      id: "train-a",
      label: "훈련 구간 A",
      fromOpenTime: Date.UTC(2024, 0, 1),
      toOpenTime: Date.UTC(2025, 0, 1),
      requiredForPass: true,
    };
    const job = {
      id: "job-report-1",
      status: "completed",
      createdAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:01:00.000Z",
      analysisStartUtc: "2024-01-01T00:00:00.000Z",
      analysisEndUtc: "2025-01-01T00:00:00.000Z",
      symbols: ["BTCUSDT", "ETHUSDT"],
      timeframe: "15m",
      searchVersion: "search-v1",
      config: {
        symbols: ["BTCUSDT", "ETHUSDT"],
        evaluationWindowIds: [window.id],
        evaluationWindows: [window],
        dataVersion: "data-v3",
      },
    } as never;
    const trial: StrategySearchTrial = {
      jobId: "job-report-1",
      iteration: 0,
      candidateId: "private-rejected-id",
      params: { ema_fast: 10 },
      paramsHash: "rejected-multi-market-hash",
      generatorType: "random",
      parentCandidateIds: [],
      score: null,
      passed: false,
      failureReasons: [{ code: "MAX_MDD", message: "private evaluator text" }],
      windowResults: [
        { windowId: window.id, symbol: "BTCUSDT", totalReturn: 0.12, mdd: 0.08, trades: 23, winRate: 0.59, profitFactor: 1.4, totalCost: 0.01 },
        { windowId: window.id, symbol: "ETHUSDT", totalReturn: -0.72, mdd: 0.41, trades: 8, winRate: 0.25, profitFactor: 0.3, totalCost: 0.02 },
      ],
      costStressResults: [],
      jitterResults: [],
      durationMs: 2,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const report = buildReport(
      { job },
      {},
      { top10: [], representatives: [] },
      false,
      [trial],
    );
    const customer = projectCustomerResearchReport(report);

    expect(report.rejectedTrials).toHaveLength(1);
    expect(report.rejectedTrials[0]).toMatchObject({
      symbols: ["BTCUSDT", "ETHUSDT"],
      marketResults: [
        { symbol: "BTCUSDT", windowId: "train-a", totalReturn: 0.12, mdd: 0.08, tradeCount: 23 },
        { symbol: "ETHUSDT", windowId: "train-a", totalReturn: -0.72, mdd: 0.41, tradeCount: 8 },
      ],
    });
    expect(customer.rejectedTrials?.[0]).toMatchObject({
      symbols: ["BTCUSDT", "ETHUSDT"],
      marketResults: [
        { symbol: "BTCUSDT", windowNumber: 1, windowLabel: "훈련 구간 A", totalReturn: 0.12, mdd: 0.08 },
        { symbol: "ETHUSDT", windowNumber: 1, windowLabel: "훈련 구간 A", totalReturn: -0.72, mdd: 0.41 },
      ],
    });
    expect(report.recommendation).toMatchObject({ status: "NO_RECOMMENDATION", candidateEvidenceRefs: [] });
    expect(JSON.stringify(customer.rejectedTrials)).not.toContain("rejected-multi-market-hash");
    expect(JSON.stringify(customer.rejectedTrials)).not.toContain("private-rejected-id");
    expect(JSON.stringify(customer.rejectedTrials)).not.toContain("private evaluator text");

    const incompleteReport = buildReport(
      { job },
      {},
      { top10: [], representatives: [] },
      false,
      [{ ...trial, windowResults: [trial.windowResults[0]!] }],
    );
    expect(incompleteReport.rejectedTrials[0]?.marketResults).toBeUndefined();
  });
});

function heldOutProjectionFixture(holdoutStartOverride?: number) {
  const intervalMs = 15 * 60_000;
  const trainingStart = Date.UTC(2024, 0, 1);
  const holdoutStart = holdoutStartOverride ?? Date.UTC(2025, 0, 1);
  const makeCandles = (start: number) => Array.from({ length: 4 }, (_, index) => ({
    openTime: start + index * intervalMs,
    open: 100 + index,
    high: 102 + index,
    low: 99 + index,
    close: 101 + index,
    volume: 10 + index,
    closeTime: start + index * intervalMs + intervalMs - 1,
  }));
  const trainingCandles = makeCandles(trainingStart);
  const holdoutCandles = makeCandles(holdoutStart);
  const params = { ema_fast: 10 };
  const paramsHash = computeParamsHash(params);
  const job = {
    id: "job-report-1",
    ownerUserId: "owner-1",
    status: "completed",
    createdAt: "2026-01-01T00:00:00.000Z",
    startedAt: "2026-01-01T00:01:00.000Z",
    finishedAt: "2026-01-01T00:02:00.000Z",
    config: {
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      dataVersion: "data-v3",
      evaluationWindows: [{
        id: "train-a",
        label: "학습 구간",
        fromOpenTime: trainingStart,
        toOpenTime: trainingStart + 3 * intervalMs,
        requiredForPass: true,
      }],
    },
  };
  const candidate = {
    candidateId: "candidate-2",
    iteration: 2,
    paramsHash,
    params,
    generatorType: "random",
    parentCandidateIds: [],
    createdAt: "2026-01-01T00:00:30.000Z",
  };
  const reservationId = "reservation-1";
  const windowId = "heldout-a";
  const passPolicy = { thresholds: { minTradeCount: 30, minTotalReturn: 0.05 } };
  const baseCostConfig = {
    feeRate: 0.001,
    slippageRate: 0.001,
    fundingRate: 0,
    applyFunding: false,
    applySpread: false,
    spreadRate: 0,
  };
  const scoreWeights = {
    returnWeight: 1,
    mddWeight: 1,
    profitFactorWeight: 1,
    winRateWeight: 1,
    tradeAdequacyWeight: 1,
    negativeMonthWeight: 1,
    consistencyWeight: 1,
  };
  const jitterConfig = {
    enabled: false,
    sampleCount: 0,
    mutationScale: 0,
    seed: 1,
    minimumPassRate: 0,
    maximumScoreDropRatio: 0,
    parameterRanges: [],
  };
  const costStressScenarios: never[] = [];
  const profile = {
    balance: 1000,
    baseCostConfig,
    passPolicy,
    scoreWeights,
    costStressScenarios,
    jitterConfig,
    heldOutValidationReservation: {
      reservationId,
      sourceJobId: job.id,
      createdAt: job.createdAt,
      status: "reserved",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      window: {
        id: windowId,
        label: "독립 구간",
        fromOpenTime: holdoutStart,
        toOpenTime: holdoutStart + 3 * intervalMs,
      },
    },
  };
  const stampedIdentity = stampResearchEvaluation({
    params,
    paramsHash,
    cost: baseCostConfig,
    symbols: job.config.symbols,
    timeframe: job.config.timeframe,
    windows: job.config.evaluationWindows,
    dataVersion: job.config.dataVersion,
    evaluationBalance: profile.balance,
    passPolicy,
    scoreWeights,
    costStressScenarios,
    jitterConfig,
    engineCostModel: "safe_execution_price_v1",
  });
  const trainingEvidence = [{
    attemptId: "attempt-1",
    symbol: "BTCUSDT",
    timeframe: "15m",
    actualFirstCandleUtc: new Date(trainingStart).toISOString(),
    actualLastCandleUtc: new Date(trainingStart + 3 * intervalMs).toISOString(),
    candleCount: trainingCandles.length,
    candleSha256: hashCandleInput(trainingCandles),
    candleSpacingVerified: true,
  }];
  const holdoutEvidence = [{
    attemptId: "attempt-holdout-1",
    windowId,
    symbol: "BTCUSDT",
    timeframe: "15m",
    requestedFromUtc: new Date(holdoutStart).toISOString(),
    requestedToUtc: new Date(holdoutStart + 3 * intervalMs).toISOString(),
    actualFirstCandleUtc: new Date(holdoutStart).toISOString(),
    actualLastCandleUtc: new Date(holdoutStart + 3 * intervalMs).toISOString(),
    candleCount: holdoutCandles.length,
    candleSha256: hashCandleInput(holdoutCandles),
    candleSpacingVerified: true,
    loadStartedAt: "2026-01-01T00:02:02.000Z",
  }];
  const artifact = {
    schemaVersion: 1,
    jobId: job.id,
    ownerUserId: job.ownerUserId,
    reservationId,
    status: "insufficient_evidence",
    recommendationEligible: false,
    searchStartedAt: job.startedAt,
    searchCompletedAt: job.finishedAt,
    candidateFrozenAt: "2026-01-01T00:02:01.000Z",
    candidate,
    candidateSnapshotSha256: "",
    trainingEvidence,
    holdoutEvidence,
    holdoutCandlesByKey: { [`BTCUSDT|${windowId}`]: holdoutCandles },
    sampleSufficient: false,
    minimumTradesPerSymbol: 30,
    evaluation: {
      candidateId: candidate.candidateId,
      paramsHash,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      windows: [{
        window: {
          id: windowId,
          label: "독립 구간",
          requestedFrom: holdoutStart,
          requestedTo: holdoutStart + 3 * intervalMs,
          requiredForPass: true,
        },
        symbol: "BTCUSDT",
        timeframe: "15m",
        candidateId: candidate.candidateId,
        paramsHash,
        metrics: { startingBalance: 1000, endingBalance: 1040, totalReturn: 0.04, mdd: -0.08, trades: 9, winRate: 0.55, profitFactor: 1.2, monthlyReturns: [], negativeMonths: 0, feeTotal: 1, slippageTotal: 0.2 },
        tradeCount: 9,
        processedCandleCount: holdoutCandles.length,
        firstProcessedOpenTime: holdoutStart,
        lastProcessedOpenTime: holdoutStart + 3 * intervalMs,
        durationMs: 1,
      }],
      costConfig: baseCostConfig,
      startedAt: "2026-01-01T00:02:02.000Z",
      completedAt: "2026-01-01T00:02:03.000Z",
      durationMs: 1,
    },
  };
  artifact.candidateSnapshotSha256 = crypto.createHash("sha256")
    .update(JSON.stringify(candidate)).digest("hex");
  const dataEvidenceAttempts = [{
    schemaVersion: 1,
    jobId: job.id,
    attemptId: "attempt-1",
    source: "binance_historical",
    dataVersion: "data-v3",
    startedAt: "2026-01-01T00:00:01.000Z",
    updatedAt: "2026-01-01T00:00:02.000Z",
    status: "captured",
    windows: [{
      symbol: "BTCUSDT",
      timeframe: "15m",
      windowId: "train-a",
      requestedFromUtc: new Date(trainingStart).toISOString(),
      requestedToUtc: new Date(trainingStart + 3 * intervalMs).toISOString(),
      actualFirstCandleUtc: new Date(trainingStart).toISOString(),
      actualLastCandleUtc: new Date(trainingStart + 3 * intervalMs).toISOString(),
      candleCount: trainingCandles.length,
      candleSha256: hashCandleInput(trainingCandles),
      pagesFetched: 1,
      expectedBars: trainingCandles.length,
      paginationTerminatedBy: "complete",
    }],
  }];
  const trials = [{
    jobId: job.id,
    candidateId: candidate.candidateId,
    iteration: candidate.iteration,
    params,
    paramsHash,
    passed: true,
    engineCostModel: "safe_execution_price_v1",
    researchEvaluationIdentity: stampedIdentity.researchEvaluationIdentity,
    researchEvaluationHash: stampedIdentity.researchEvaluationHash,
  }] as StrategySearchTrial[];

  return {
    job: job as never,
    executionProfile: profile as never,
    dataEvidenceAttempts,
    artifact: artifact as never,
    trials,
    reservationId,
    candidate,
  };
}

describe("AI research report evidence projection", () => {
  it("withholds customer review when the candidate and persisted Walk-Forward groups differ", () => {
    const report = buildReport({
      walkForward: {
        status: "completed",
        foldCount: 1,
        evidenceIntegrity: "verified",
        rankingCompatibilityGroup: "event_sequence_execution_price_v1",
        candidateParameterConsistency: "same_parameters",
        recommendationEligible: false,
        folds: [],
      } as never,
    });

    expect(report.candidates[0]?.engineCostModel).toBe("safe_execution_price_v1");
    expect(report.candidateReviewPolicy.assessments[0]?.blockers)
      .toContain("walk_forward_group_mismatch");
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
    expect(report.recommendation.candidateEvidenceRefs).toEqual([]);
  });

  it("distinguishes Walk-Forward execution failures from candidate gate failures", () => {
    const report = buildReport({
      walkForward: {
        status: "failed",
        foldCount: 1,
        evidenceIntegrity: "verified",
        rankingCompatibilityGroup: "safe_execution_price_v1",
        candidateParameterConsistency: "not_comparable",
        folds: [{
          foldNumber: 1,
          status: "failed",
          sampleSufficient: false,
          riskCriteriaPassed: false,
          holdoutEvidenceCaptured: false,
          candidate: null,
          trainingFromUtc: "2026-01-01T00:00:00.000Z",
          trainingToUtc: "2026-01-31T00:00:00.000Z",
          testFromUtc: "2026-02-01T00:00:00.000Z",
          testToUtc: "2026-02-28T00:00:00.000Z",
        }],
        recommendationEligible: false,
      } as never,
      walkForwardReservation: {
        foldCount: 1,
        totalScheduledCandles: 100,
        acceptance: { minimumTradesPerSymbolPerFold: 10, maximumDrawdown: -0.25 },
        maxTotalExperiments: 1,
        maxRuntimeMsPerFold: 60_000,
        maxConcurrency: 1,
        maxRetries: 0,
        recommendationEligible: false,
      } as never,
    });

    expect(projectCustomerResearchReport(report)).toMatchObject({
      walkForward: {
        statusKo: "워크포워드 실행 실패",
        folds: [{ statusKo: "검증 구간 실행 실패" }],
      },
      walkForwardReservation: { statusKo: "워크포워드 실행 실패" },
    });
    expect(projectCustomerResearchReport(report).validation.checks.find((check) => check.labelKo === "워크포워드")?.statusKo)
      .toBe("워크포워드 실행 실패");
  });

  it("carries owner-verified Paper follow-up evidence into the customer report", () => {
    const paperResearchBasis = {
      version: 1 as const,
      source: "paper" as const,
      suggestedResearchBasisId: "paper_supplement" as const,
      paperSessionId: "paper_owner_session",
      strategyId: "strategy_owner_1",
      strategyHash: "internal-hash-not-customer-facing",
      strategyName: "Owned Paper strategy",
      symbol: "ETHUSDT",
      timeframe: "1h",
      capturedAt: "2026-10-18T00:00:00.000Z",
      sessionUpdatedAt: "2026-10-17T23:59:00.000Z",
      operationalState: {
        status: "risk_halted",
        heartbeatAt: "2026-10-17T23:59:00.000Z",
        failureRecorded: true,
        stopReasonCategory: "risk_halt",
      },
      paperMetrics: {
        realizedPnl: -25,
        unrealizedPnl: 12.5,
        tradeCount: 1,
        evaluationCoverage: {
          available: true,
          startedAt: "2026-10-17T00:00:00.000Z",
          signalCount: 3,
          evaluationCount: 8,
        },
        realizedMaxDrawdownPct: 2.5,
        realizedDrawdownTrackingStartedAt: "2026-10-17T00:00:00.000Z",
      },
      backtestBaseline: {
        status: "verified" as const,
        runId: "backtest_owner_run",
        symbol: "ETHUSDT",
        timeframe: "1h",
        metrics: { totalReturn: 0.08, mdd: -0.05, tradeCount: 12, winRate: 0.5, profitFactor: 1.2 },
      },
    };
    const report = buildReport({ plan: { paperResearchBasis } as never });
    const customer = projectCustomerResearchReport(report);

    expect(report.paperResearchBasis).toEqual(paperResearchBasis);
    expect(customer.paperFollowUpEvidence).toMatchObject({
      paperSessionId: "paper_owner_session",
      strategyName: "Owned Paper strategy",
      symbol: "ETHUSDT",
      timeframe: "1h",
      operationalState: {
        status: "risk_halted",
        heartbeatAt: "2026-10-17T23:59:00.000Z",
        failureRecorded: true,
        stopReasonCategory: "risk_halt",
      },
      paperMetrics: {
        realizedPnl: -25,
        unrealizedPnl: 12.5,
        tradeCount: 1,
        evaluationCoverage: {
          available: true,
          startedAt: "2026-10-17T00:00:00.000Z",
          signalCount: 3,
          evaluationCount: 8,
        },
        realizedMaxDrawdownPct: 2.5,
      },
      backtestBaseline: { status: "verified", runId: "backtest_owner_run", metrics: { tradeCount: 12, mdd: -0.05 } },
    });
    expect(JSON.stringify(customer.paperFollowUpEvidence)).not.toContain("internal-hash");
  });

  it("carries owner-verified Backtest follow-up evidence without internal identity hashes", () => {
    const backtestResearchBasis = {
      version: 1 as const,
      source: "backtest" as const,
      suggestedResearchBasisId: "backtest_supplement" as const,
      backtestRunId: "bt_owner_verified_run",
      strategyId: "internal_strategy_id",
      strategyHash: "internal-strategy-hash-not-customer-facing",
      strategyName: "Owned Backtest strategy",
      symbol: "BTCUSDT",
      timeframe: "15m",
      period: {
        from: "2026-01-01",
        to: "2026-02-01",
        actualFirstCandleTime: "2026-01-01T00:00:00.000Z",
        actualLastCandleTime: "2026-01-31T23:45:00.000Z",
      },
      capturedAt: "2026-02-01T00:00:01.000Z",
      completedAt: "2026-02-01T00:00:00.000Z",
      engineVersion: "rextora-backtest-1",
      dataEvidence: {
        source: "binance" as const,
        dataVersion: "binance-v1",
        candleCount: 2976,
        processedCandleCount: 2976,
      },
      metrics: {
        totalReturn: 0.125,
        mdd: -0.08,
        tradeCount: 24,
        winRate: 0.625,
        profitFactor: 1.4,
        endingBalance: 11250,
        totalCostUsdt: 15,
      },
    };
    const report = buildReport({ plan: { backtestResearchBasis } as never });
    const customer = projectCustomerResearchReport(report);

    expect(report.backtestResearchBasis).toEqual(backtestResearchBasis);
    expect(customer.backtestFollowUpEvidence).toMatchObject({
      backtestRunId: "bt_owner_verified_run",
      strategyName: "Owned Backtest strategy",
      symbol: "BTCUSDT",
      timeframe: "15m",
      dataEvidence: { source: "binance", candleCount: 2976 },
      metrics: { totalReturn: 0.125, mdd: -0.08, tradeCount: 24 },
    });
    expect(JSON.stringify(customer.backtestFollowUpEvidence)).not.toContain("internal-strategy-hash-not-customer-facing");
    expect(JSON.stringify(customer.backtestFollowUpEvidence)).not.toContain("internal_strategy_id");
  });

  it("carries strategy-source lineage into the report without exposing internal identity hashes", () => {
    const strategyResearchBasis = {
      version: 1 as const,
      source: "strategy" as const,
      suggestedResearchBasisId: "improve_best" as const,
      strategyId: "internal_strategy_id",
      strategyHash: "internal-strategy-hash-not-customer-facing",
      paramsHash: "internal-params-hash",
      strategyName: "Owned source strategy",
      sourceOwnerUserId: "internal-owner-id",
      strategyType: "condition_builder",
    };
    const report = buildReport({ plan: { strategyResearchBasis } as never });
    const customer = projectCustomerResearchReport(report);

    expect(report.strategyResearchBasis).toEqual(strategyResearchBasis);
    expect(customer.strategyFollowUpEvidence).toEqual({
      strategyName: "Owned source strategy",
      strategyType: "condition_builder",
    });
    const customerJson = JSON.stringify(customer.strategyFollowUpEvidence);
    expect(customerJson).not.toContain("internal-strategy-hash-not-customer-facing");
    expect(customerJson).not.toContain("internal-params-hash");
    expect(customerJson).not.toContain("internal-owner-id");
    expect(customerJson).not.toContain("internal_strategy_id");
  });

  it("preserves every generated research limitation in the customer report projection", () => {
    const report = buildReport();
    const customer = projectCustomerResearchReport(report);

    expect(report.limitationsKo.length).toBeGreaterThan(0);
    expect(customer.limitationsKo).toEqual(report.limitationsKo);
    expect(customer.limitationsKo?.join(" ")).toContain("저장된 탐색 계획을 찾지 못했습니다.");
    expect(customer.limitationsKo?.join(" ")).toContain(
      "서로 다른 탐색 작업 간 후보를 반복 비교할 때 발생하는 선택 편향에 대한 순차 다중검정 보정은 적용되지 않았습니다.",
    );
    expect(factsFromResearchReport(report).find((fact) => fact.labelKo === "보고서 한계")?.value)
      .toContain("순차 다중검정 보정은 적용되지 않았습니다.");
  });

  it("evaluates only the exact Search-family gate-count prediction from complete terminal attribution", () => {
    const hypothesis = {
      titleKo: "오더블럭 탐색 내부 통과 확인",
      hypothesisKo: searchFamilyGatePassClaim("오더블럭"),
      rationaleKo: "저장된 탐색 결과만 확인합니다.",
      testablePredictionKo:
        "완료된 탐색의 저장 결과에서 오더블럭 계열의 내부 통과 후보가 한 개 이상 기록되는지 확인합니다.",
      falsificationCriteriaKo:
        "탐색이 정상 완료되고 평가 표본이 충분한데도 통과 후보가 없으면 가설을 지지하지 않습니다. 실행 실패나 표본 부족은 판정 불가로 남깁니다.",
      assumptionsKo: [],
      patternSpaceId: "order_block",
      status: "untested" as const,
    };
    const plan = {
      version: 1,
      searchName: "hypothesis outcome fixture",
      researchObjectiveKo: "오더블럭 계열의 저장 탐색 기준을 확인합니다.",
      depthProfile: "standard",
      spaces: [{ id: "order_block", labelKo: "오더블럭", status: "completed", uniqueEvaluated: 2 }],
      candidateBudget: 2,
      maxExperiments: 2,
      maxRuntimeMs: 60_000,
      researchHypotheses: [hypothesis],
    };
    const attributedTrials = [
      {
        jobId: "job-report-1", iteration: 1, candidateId: "c1", params: { candidate: 1 }, paramsHash: computeParamsHash({ candidate: 1 }),
        searchSpaceId: "order_block", generatorType: "random", parentCandidateIds: [], score: null,
        passed: false, failureReasons: [], windowResults: [], costStressResults: [], jitterResults: [],
        durationMs: 1, createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        jobId: "job-report-1", iteration: 2, candidateId: "c2", params: { candidate: 2 }, paramsHash: computeParamsHash({ candidate: 2 }),
        searchSpaceId: "order_block", generatorType: "random", parentCandidateIds: [], score: 1,
        passed: true, failureReasons: [], windowResults: [], costStressResults: [], jitterResults: [],
        durationMs: 1, createdAt: "2026-01-01T00:00:00.000Z",
      },
    ] as StrategySearchTrial[];
    const report = buildReport({ plan: plan as never }, {}, {}, false, attributedTrials);
    const hypothesisResult = report.researchHypotheses[0];

    expect(hypothesisResult).toMatchObject({
      status: "untested",
      searchSpaceEvidence: {
        coverage: "complete",
        evaluatedTrialCount: 2,
        gatePassedTrialCount: 1,
      },
      outcomeEvaluation: {
        rule: "search_family_gate_pass_count_at_least_one_v1",
        status: "prediction_met",
        evaluatedTrialCount: 2,
        gatePassedTrialCount: 1,
      },
    });
    const customerOutcome = projectCustomerResearchReport(report).researchHypotheses?.[0]?.outcomeEvaluation;
    expect(customerOutcome).toMatchObject({ status: "prediction_met", gatePassedTrialCount: 1 });
    expect(customerOutcome).not.toHaveProperty("rule");
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");

    const mismatchedClaimReport = buildReport({
      plan: {
        ...plan,
        researchHypotheses: [{
          ...hypothesis,
          hypothesisKo: "오더블럭의 수익률이 기준을 넘을 것입니다.",
        }],
      } as never,
    }, {}, {}, false, attributedTrials);
    expect(mismatchedClaimReport.researchHypotheses[0]?.outcomeEvaluation).toBeUndefined();

    const staleCounterPlan = {
      ...plan,
      spaces: [{ ...plan.spaces[0]!, uniqueEvaluated: 99 }],
    };
    const staleCounterReport = buildReport(
      { plan: staleCounterPlan as never },
      {},
      {},
      false,
      attributedTrials,
    );
    expect(staleCounterReport.researchHypotheses[0]).toMatchObject({
      searchEvaluatedCount: 2,
      searchSpaceEvidence: {
        coverage: "complete",
        evaluatedTrialCount: 2,
        gatePassedTrialCount: 1,
      },
    });

    const englishLabeledPlan = {
      ...plan,
      spaces: [{ ...plan.spaces[0]!, labelKo: "Order Block" }],
    };
    const englishLabeledReport = buildReport(
      { plan: englishLabeledPlan as never },
      {},
      {},
      false,
      attributedTrials,
    );
    expect(englishLabeledReport.researchHypotheses[0]).toMatchObject({
      patternSpaceLabelKo: "오더블럭",
      outcomeEvaluation: {
        status: "prediction_met",
        evaluatedTrialCount: 2,
        gatePassedTrialCount: 1,
      },
    });

    const reportWithDuplicateExhaustionSentinel = buildReport({ plan: plan as never }, {}, {}, false, [
      ...attributedTrials,
      {
        jobId: "job-report-1", iteration: 3, candidateId: "duplicate-exhaustion", params: {},
        paramsHash: "duplicate_exhausted_3", generatorType: "random", parentCandidateIds: [],
        score: null, passed: false, failureReasons: [], windowResults: [], costStressResults: [],
        jitterResults: [], durationMs: 0, createdAt: "2026-01-01T00:00:00.000Z",
      },
    ] as StrategySearchTrial[]);
    expect(reportWithDuplicateExhaustionSentinel.researchHypotheses[0]).toMatchObject({
      searchSpaceEvidence: {
        coverage: "complete",
        evaluatedTrialCount: 2,
        gatePassedTrialCount: 1,
      },
      outcomeEvaluation: { status: "prediction_met", evaluatedTrialCount: 2, gatePassedTrialCount: 1 },
    });
  });

  it("keeps exhausted, incomplete-attribution, and free-form predictions unadjudicated", () => {
    const prediction = "완료된 탐색의 저장 결과에서 오더블럭 계열의 내부 통과 후보가 한 개 이상 기록되는지 확인합니다.";
    const falsification = "탐색이 정상 완료되고 평가 표본이 충분한데도 통과 후보가 없으면 가설을 지지하지 않습니다. 실행 실패나 표본 부족은 판정 불가로 남깁니다.";
    const hypothesis = {
      titleKo: "오더블럭 탐색 내부 통과 확인",
      hypothesisKo: searchFamilyGatePassClaim("오더블럭"),
      rationaleKo: "저장된 탐색 결과만 확인합니다.",
      testablePredictionKo: prediction,
      falsificationCriteriaKo: falsification,
      assumptionsKo: [],
      patternSpaceId: "order_block",
      status: "untested" as const,
    };
    const incompletePlan = {
      version: 1,
      searchName: "hypothesis incomplete fixture",
      researchObjectiveKo: "오더블럭 계열의 저장 탐색 기준을 확인합니다.",
      depthProfile: "standard",
      spaces: [{ id: "order_block", labelKo: "오더블럭", status: "exhausted", uniqueEvaluated: 1 }],
      candidateBudget: 2,
      maxExperiments: 2,
      maxRuntimeMs: 60_000,
      researchHypotheses: [hypothesis],
    };
    const trial = {
      jobId: "job-report-1", iteration: 2, candidateId: "c2", params: { candidate: 2 }, paramsHash: computeParamsHash({ candidate: 2 }),
      searchSpaceId: "order_block", generatorType: "random", parentCandidateIds: [], score: 1,
      passed: false, failureReasons: [], windowResults: [], costStressResults: [], jitterResults: [],
      durationMs: 1, createdAt: "2026-01-01T00:00:00.000Z",
    } as StrategySearchTrial;
    const exhaustedReport = buildReport({ plan: incompletePlan as never }, {}, {}, false, [trial]);
    expect(exhaustedReport.researchHypotheses[0]?.outcomeEvaluation)
      .toMatchObject({ status: "inconclusive", evaluatedTrialCount: 1, gatePassedTrialCount: 0 });
    expect(projectCustomerResearchReport(exhaustedReport).researchHypotheses[0]?.searchSpaceStatusKo)
      .toBe("탐색 공간 소진");
    for (const [spaceStatus, expectedLabel] of [
      ["failed", "평가 실패"],
      ["skipped", "탐색 건너뜀"],
    ] as const) {
      const statusReport = buildReport({
        plan: {
          ...incompletePlan,
          spaces: [{ ...incompletePlan.spaces[0], status: spaceStatus }],
        } as never,
      }, {}, {}, false, [trial]);
      expect(projectCustomerResearchReport(statusReport).researchHypotheses[0]?.searchSpaceStatusKo)
        .toBe(expectedLabel);
    }

    const underfilledCompletedPlan = {
      ...incompletePlan,
      spaces: [{ id: "order_block", labelKo: "오더블럭", status: "completed", uniqueEvaluated: 1, budgetAllocated: 2, budgetSpent: 1 }],
    };
    const underfilledReport = buildReport(
      { plan: underfilledCompletedPlan as never },
      {},
      {},
      false,
      [trial],
    );
    expect(underfilledReport.researchHypotheses[0]?.outcomeEvaluation)
      .toMatchObject({ status: "inconclusive", evaluatedTrialCount: 1, gatePassedTrialCount: 0 });

    const duplicateIdentityPlan = {
      ...incompletePlan,
      spaces: [{ id: "order_block", labelKo: "오더블럭", status: "completed", uniqueEvaluated: 1, budgetAllocated: 1, budgetSpent: 1 }],
    };
    const duplicateIdentityReport = buildReport(
      { plan: duplicateIdentityPlan as never },
      {},
      {},
      false,
      [trial, { ...trial, iteration: 3, candidateId: "c3", passed: true }],
    );
    expect(duplicateIdentityReport.researchHypotheses[0]).toMatchObject({
      searchSpaceEvidence: {
        coverage: "partial",
        evaluatedTrialCount: null,
        gatePassedTrialCount: null,
      },
      outcomeEvaluation: {
        status: "inconclusive",
        evaluatedTrialCount: null,
        gatePassedTrialCount: null,
      },
    });

    const partialReport = buildReport({ plan: incompletePlan as never }, {}, {}, false, [
      { ...trial, searchSpaceId: undefined },
    ]);
    expect(partialReport.researchHypotheses[0]?.searchEvaluatedCount).toBeNull();
    expect(partialReport.researchHypotheses[0]?.searchSpaceEvidence.coverage).toBe("partial");
    expect(partialReport.researchHypotheses[0]?.outcomeEvaluation)
      .toMatchObject({ status: "inconclusive", evaluatedTrialCount: null, gatePassedTrialCount: null });

    const freeFormReport = buildReport({
      plan: {
        ...incompletePlan,
        spaces: [{ id: "order_block", labelKo: "오더블럭", status: "completed", uniqueEvaluated: 1 }],
        researchHypotheses: [{ ...hypothesis, testablePredictionKo: "연결 영역의 평가 결과를 살핍니다." }],
      } as never,
    }, {}, {}, false, [trial]);
    expect(freeFormReport.researchHypotheses[0]?.outcomeEvaluation).toBeUndefined();
  });

  it("does not treat a non-canonical persisted trial identity as complete hypothesis evidence", () => {
    const hypothesis = {
      titleKo: "오더블럭 탐색 내부 통과 확인",
      hypothesisKo: searchFamilyGatePassClaim("오더블럭"),
      rationaleKo: "저장된 탐색 결과만 확인합니다.",
      testablePredictionKo: "완료된 탐색의 저장 결과에서 오더블럭 계열의 내부 통과 후보가 한 개 이상 기록되는지 확인합니다.",
      falsificationCriteriaKo: "탐색이 정상 완료되고 평가 표본이 충분한데도 통과 후보가 없으면 가설을 지지하지 않습니다. 실행 실패나 표본 부족은 판정 불가로 남깁니다.",
      assumptionsKo: [],
      patternSpaceId: "order_block",
      status: "untested" as const,
    };
    const plan = {
      version: 1,
      searchName: "hypothesis identity integrity fixture",
      researchObjectiveKo: "오더블럭 계열의 저장 탐색 기준을 확인합니다.",
      depthProfile: "standard",
      spaces: [{ id: "order_block", labelKo: "오더블럭", status: "completed", uniqueEvaluated: 1 }],
      candidateBudget: 1,
      maxExperiments: 1,
      maxRuntimeMs: 60_000,
      researchHypotheses: [hypothesis],
    };
    const mismatchedTrial = {
      jobId: "job-report-1",
      iteration: 1,
      candidateId: "c-mismatch",
      params: { candidate: 1 },
      paramsHash: "stale-or-corrupt-hash",
      searchSpaceId: "order_block",
      generatorType: "random",
      parentCandidateIds: [],
      score: 1,
      passed: true,
      failureReasons: [],
      windowResults: [],
      costStressResults: [],
      jitterResults: [],
      durationMs: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
    } as StrategySearchTrial;

    const report = buildReport({ plan: plan as never }, {}, {}, false, [mismatchedTrial]);
    expect(report.researchHypotheses[0]).toMatchObject({
      searchSpaceEvidence: {
        coverage: "partial",
        evaluatedTrialCount: null,
        gatePassedTrialCount: null,
      },
      outcomeEvaluation: {
        status: "inconclusive",
        evaluatedTrialCount: null,
        gatePassedTrialCount: null,
      },
    });
  });

  it("shortlists a candidate only when the full report links persisted search, Backtest, holdout, walk-forward, and risk evidence", () => {
    const candidateParamsHash = computeParamsHash({ cost_guard_k: 3 });
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-report-parity-"));
    const restoreDataRoot = overrideRextoraDataDir(dataRoot);
    isolatedStoreCleanups.push(() => {
      restoreDataRoot();
      fs.rmSync(dataRoot, { recursive: true, force: true });
    });
    const objective = "낮은 낙폭을 우선해 BTC 15분봉 전략을 조사해 주세요.";
    const window = {
      id: "train-a",
      label: "학습 구간",
      fromOpenTime: Date.UTC(2024, 0, 1),
      toOpenTime: Date.UTC(2025, 0, 1),
      requiredForPass: true,
    };
    const job = {
      id: "job-report-1",
      ownerUserId: "owner-1",
      status: "completed",
      createdAt: "2026-01-01T00:00:00.000Z",
      startedAt: "2026-01-01T00:00:01.000Z",
      finishedAt: "2026-01-01T00:01:00.000Z",
      analysisStartUtc: "2024-01-01T00:00:00.000Z",
      analysisEndUtc: "2025-01-01T00:00:00.000Z",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      searchVersion: "search-v1",
      config: {
        evaluationWindowIds: [window.id],
        evaluationWindows: [window],
        dataVersion: "data-v3",
      },
    } as never;
    const plan = {
      version: 1,
      searchName: "persisted qualifying fixture",
      researchObjectiveKo: objective,
      depthProfile: "standard",
      spaces: [{ id: "order_block" }],
      candidateBudget: 24,
      maxExperiments: 24,
      maxRuntimeMs: 600_000,
      researchHypotheses: [],
    } as never;
    const executionProfile = {
      passPolicy: { thresholds: { minTradeCount: 20, maxMdd: -0.2 } },
      costStressScenarios: [
        {
          id: "stress_required",
          label: "필수 비용 스트레스",
          requiredForPass: true,
          feeMultiplier: 1,
          slippageMultiplier: 1,
          fundingMultiplier: 1,
          spreadMultiplier: 1,
          costGuardKMultiplier: 1,
        },
        {
          id: "stress_optional",
          label: "선택 비용 스트레스",
          requiredForPass: false,
          feeMultiplier: 1,
          slippageMultiplier: 1,
          fundingMultiplier: 1,
          spreadMultiplier: 1,
          costGuardKMultiplier: 1,
        },
      ],
      baseCostConfig: {
        feeRate: 0.001,
        slippageRate: 0.001,
        fundingRate: 0,
        applyFunding: false,
        spreadRate: 0,
        applySpread: false,
      },
    } as never;
    const settingProvenance = buildSearchObjectiveSettingProvenance({
      objective,
      job: { symbols: job.symbols, timeframe: job.timeframe, evaluationWindows: job.config.evaluationWindows },
      plan,
      executionProfile,
    });
    expect(settingProvenance).not.toBeNull();

    const candidateJitterIdentity = makePersistedJitterIdentity({
      paramsHash: candidateParamsHash,
      sampleCount: 2,
      minimumPassRate: 0.5,
      maximumScoreDropRatio: 0.35,
    });
    const candidateTrial: StrategySearchTrial = {
      jobId: job.id,
      iteration: 2,
      candidateId: "c2",
      params: { cost_guard_k: 3 },
      paramsHash: candidateParamsHash,
      searchSpaceId: "order_block",
      generatorType: "random",
      parentCandidateIds: [],
      score: 1,
      passed: true,
      failureReasons: [],
      windowResults: [{
        windowId: window.id,
        symbol: "BTCUSDT",
        totalReturn: 0.12,
        mdd: 0.08,
        trades: 23,
        winRate: 0.59,
        profitFactor: 1.4,
        totalCost: 0.01,
      }],
      costStressResults: [
        { scenarioId: "stress_required", requiredForPass: true, passed: true, feeMultiplier: 1, slippageMultiplier: 1, fundingMultiplier: 1, spreadMultiplier: 1, costGuardKMultiplier: 1 },
        { scenarioId: "stress_optional", requiredForPass: false, passed: true, feeMultiplier: 1, slippageMultiplier: 1, fundingMultiplier: 1, spreadMultiplier: 1, costGuardKMultiplier: 1 },
      ],
      jitterResults: [
        { sampleIndex: 0, paramsHash: `jitter-${candidateParamsHash}-0`, passed: false, score: 0.8 },
        { sampleIndex: 1, paramsHash: `jitter-${candidateParamsHash}-1`, passed: true, score: 1 },
      ],
      ...candidateJitterIdentity,
      durationMs: 2,
      createdAt: job.createdAt,
      engineCostModel: "safe_execution_price_v1",
    };
    const heldOutValidation = {
      status: "evaluated",
      recommendationEligible: false,
      chronologicalSplitProven: true,
      reservation: null,
      candidate: { evidenceRef: "trial:job-report-1#2", iteration: 2, paramsHash: candidateParamsHash },
      sampleSufficient: true,
      riskCriteriaPassed: true,
      minimumTradesPerSymbol: 20,
      holdoutEvidence: [],
      evaluatedWindows: [],
      unavailableReasonKo: null,
    };
    const walkForward = {
      status: "completed",
      foldCount: 1,
      evidenceIntegrity: "verified",
      rankingCompatibilityGroup: "safe_execution_price_v1",
      candidateParameterConsistency: "same_parameters",
      recommendationEligible: false,
      folds: [{
        foldNumber: 1,
        status: "evaluated",
        sampleSufficient: true,
        riskCriteriaPassed: true,
        holdoutEvidenceCaptured: true,
        candidate: { name: "후보 2", symbols: ["BTCUSDT"], timeframe: "15m", paramsHash: candidateParamsHash, searchSpaceId: "order_block" },
        trainingFromUtc: "2024-01-01T00:00:00.000Z",
        trainingToUtc: "2024-06-30T00:00:00.000Z",
        testFromUtc: "2024-07-01T00:00:00.000Z",
        testToUtc: "2024-09-30T00:00:00.000Z",
      }],
    };

    const executedBacktestConfig = {
      strategyId: "strategy-2",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: Date.UTC(2024, 0, 1),
      toOpenTime: Date.UTC(2025, 0, 1),
      balance: 1000,
      feeRate: 0.001,
      slippageRate: 0.001,
      fundingRate: 0,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0,
      costStressMultipliers: [1],
      costGuardK: 3,
    };
    const persistedBacktest = saveBacktestResult({
      config: executedBacktestConfig as never,
      report: {
        strategyId: "strategy-2",
        strategyHash: "candidate-strategy-hash-2",
        sourceParamsHash: candidateParamsHash,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromDate: "2024-01-01",
        toDate: "2024-12-31",
        totalReturn: 0.12,
        mdd: 0.08,
        tradeCount: 23,
        profitFactor: 1.4,
        dataSource: "binance",
      } as never,
      trades: [],
      sourceType: "user_backtest_run",
      strategyId: "strategy-2",
      strategyHash: "candidate-strategy-hash-2",
      sourceParamsHash: candidateParamsHash,
      ownerUserId: "owner-1",
      status: "completed",
    });
    const reloadedBacktest = getSavedBacktest(persistedBacktest.id)!;
    expect(reloadedBacktest.config).toEqual(executedBacktestConfig);
    const linkedBacktestFromPersistedRun = {
      runId: reloadedBacktest.backtestRunId ?? reloadedBacktest.id,
      strategyId: reloadedBacktest.strategyId!,
      iteration: 2,
      paramsHash: reloadedBacktest.sourceParamsHash!,
      createdAt: reloadedBacktest.createdAt,
      status: reloadedBacktest.status!,
      totalReturn: reloadedBacktest.report.totalReturn,
      mdd: reloadedBacktest.report.mdd,
      tradeCount: reloadedBacktest.report.tradeCount,
      profitFactor: reloadedBacktest.report.profitFactor,
      totalCostUsdt: reloadedBacktest.report.costs?.totalCostUsdt ?? null,
      dataSource: "binance" as const,
      feeRate: reloadedBacktest.config.feeRate,
      slippageRate: reloadedBacktest.config.slippageRate,
      fundingRate: reloadedBacktest.config.fundingRate,
      applyFunding: reloadedBacktest.config.applyFunding,
      applySpread: reloadedBacktest.config.applySpread,
      spreadRate: reloadedBacktest.config.spreadRate,
      costGuardK: reloadedBacktest.config.costGuardK,
      dataVersion: reloadedBacktest.dataVersion ?? null,
      engineVersion: reloadedBacktest.engineVersion ?? null,
      symbols: reloadedBacktest.report.symbols,
      timeframe: reloadedBacktest.report.timeframe,
      fromOpenTime: reloadedBacktest.config.fromOpenTime,
      toOpenTime: reloadedBacktest.config.toOpenTime,
      actualFirstCandleTime: reloadedBacktest.report.actualFirstCandleTime ?? null,
      actualLastCandleTime: reloadedBacktest.report.actualLastCandleTime ?? null,
    };
    const reportInput = {
      job,
      plan: { ...plan, settingProvenance },
      executionProfile,
      linkedBacktests: [linkedBacktestFromPersistedRun],
      heldOutValidation: heldOutValidation as never,
      walkForward: walkForward as never,
    };
    const candidateCard = {
      finalRecommendable: true,
      stressPassed: true,
      jitterPassed: true,
      paramsHash: candidateParamsHash,
    };
    const resultSummary = {
      counts: { evaluatedStrategies: 1, stageFinalRecommendable: 1 },
    };
    const report = buildReport(
      reportInput,
      candidateCard,
      resultSummary,
      true,
      [candidateTrial],
      true,
      null,
      true,
    );

    const rejectedTrialWithPassingAggregate: StrategySearchTrial = {
      ...candidateTrial,
      iteration: 3,
      candidateId: "c3",
      paramsHash: "candidate-hash-3",
      ...makePersistedJitterIdentity({
        paramsHash: "candidate-hash-3",
        sampleCount: 2,
        minimumPassRate: 0.5,
        maximumScoreDropRatio: 0.35,
      }),
      passed: false,
      failureReasons: [{ code: "EVALUATION_FAILED_GATES", message: "one unrelated frozen gate failed" }],
    };
    const reportWithRejectedTrial = buildReport(
      reportInput,
      candidateCard,
      resultSummary,
      true,
      [candidateTrial, rejectedTrialWithPassingAggregate],
      true,
      null,
      true,
    );
    expect(reportWithRejectedTrial.rejectedTrials.find((trial) => trial.attempt === 4))
      .toMatchObject({
        parameterSensitivityStatus: "passed",
        costStressEvidence: { scenarioCount: 2, passedScenarioCount: 2 },
      });
    expect(reportWithRejectedTrial.rejectedTrials.find((trial) => trial.attempt === 4)?.rejectionReasonsKo)
      .not.toContain("파라미터 민감도 기준 미통과");

    expect(report.settingProvenance.status).toBe("partial");
    expect(report.candidateReviewPolicy.assessments).toEqual([expect.objectContaining({
      evidenceRef: "trial:job-report-1#2",
      eligibleForUserReview: true,
      blockers: [],
    })]);
    expect(report.validation.status).toBe("SUFFICIENT_FOR_USER_REVIEW");
    expect(projectCustomerResearchReport(report).validation.statusKo).toContain(
      "사용자 검토 필수 근거 충족",
    );
    expect(factsFromResearchReport(report).find((fact) => fact.labelKo === "검증 수준")?.value)
      .toContain("사용자 검토 필수 근거 충족");
    expect(report.recommendation).toMatchObject({
      status: "CANDIDATE_SHORTLIST",
      recommendationKind: "RECOMMEND_FOR_USER_REVIEW",
      recommendedEvidenceRef: "trial:job-report-1#2",
      candidateEvidenceRefs: ["trial:job-report-1#2"],
    });
    expect(report.candidates[0]?.parameterSensitivityEvidence).toMatchObject({
      sampleCount: 2,
      passedSampleCount: 1,
      minimumPassRate: 0.5,
      observedPassRate: 0.5,
      maximumAllowedDropRatio: 0.35,
      observedMaximumDropRatio: expect.closeTo(0.2, 8),
      dropBasisKo: "균형 종합 평가 점수",
    });
    expect(report.candidates[0]?.costStressEvidence).toEqual({
      scenarioCount: 2,
      passedScenarioCount: 2,
    });
    expect(report.candidates[0]?.jitterPassed).toBe(true);
    expect(report.candidates[0]?.parameterSensitivityEvidence).not.toHaveProperty("passed");
    expect(projectCustomerResearchReport(report).candidates[0]?.parameterSensitivityEvidence)
      .toEqual({
        sampleCount: 2,
        passedSampleCount: 1,
        minimumPassRate: 0.5,
        observedPassRate: 0.5,
        maximumAllowedDropRatio: 0.35,
        observedMaximumDropRatio: expect.closeTo(0.2, 8),
        dropBasisKo: "균형 종합 평가 점수",
      });
    expect(projectCustomerResearchReport(report).candidates[0]?.costStressEvidence).toEqual({
      scenarioCount: 2,
      passedScenarioCount: 2,
    });
    expect(projectCustomerResearchReport(report).candidates[0]).toMatchObject({
      paperPreparationAvailable: true,
      paperPreparationStatusKo: "Paper 준비 계획 검토 가능 · 준비와 시작은 각각 별도 승인",
      paperPreparationReasonKo: null,
    });
    expect(projectCustomerResearchReport(report).candidates[0]?.reviewToken)
      .toMatch(/^cr1_[A-Za-z0-9_-]{43}$/);
    expect(projectCustomerResearchReport(report).candidates[0]).not.toHaveProperty("iteration");
    expect(projectCustomerResearchReport(report).candidates[0]).not.toHaveProperty("paramsHash");
    const customerCandidateProjection = JSON.stringify(projectCustomerResearchReport(report).candidates[0]);
    expect(customerCandidateProjection).not.toContain("job-report-1");
    expect(customerCandidateProjection).not.toContain("candidate-hash-2");
    expect(customerCandidateProjection).not.toContain("iteration");
    expect(projectCustomerResearchReport(report).recommendationDecision).toEqual({
      kind: "RECOMMEND_FOR_USER_REVIEW",
      candidateRank: 1,
    });
    expect(projectCustomerResearchReport(report).linkedBacktests).toEqual([
      expect.objectContaining({
        candidateRank: 1,
        backtestRunId: linkedBacktestFromPersistedRun.runId,
        paperPreparationSelectable: true,
        paperPreparationSelectionRequired: false,
        requestedFromUtc: new Date(linkedBacktestFromPersistedRun.fromOpenTime!).toISOString(),
        requestedToUtc: new Date(linkedBacktestFromPersistedRun.toOpenTime!).toISOString(),
      }),
    ]);
    expect(projectCustomerResearchReport(report).candidates[0]?.recommendationSelectionKo)
      .toContain("AI 연구 우선 검토 추천");
    expect(projectCustomerResearchReport(report).candidateReviewPolicy.summaryKo)
      .toContain("우선 검토 대상으로 추천합니다");
    expect(factsFromResearchReport(report).find((fact) => fact.labelKo === "추천 상태")?.value)
      .toContain("AI 연구 우선 검토 추천 · 후보 1");

    const excludedReport = buildReport({
      ...reportInput,
      ownerReviewDispositionState: {
        status: "available",
        excludedCandidateTokens: [candidateReviewToken(job.id, { iteration: 2, paramsHash: candidateParamsHash })],
      },
    }, candidateCard, resultSummary, true, [candidateTrial], true, null, true);
    const excludedView = projectCustomerResearchReport(excludedReport);
    expect(excludedReport.candidateReviewPolicy.eligibleCandidateEvidenceRefs).toEqual(["trial:job-report-1#2"]);
    expect(excludedReport.candidates[0]?.ownerReviewDisposition).toBe("excluded_from_review");
    expect(excludedReport.recommendation).toMatchObject({ status: "NO_RECOMMENDATION", candidateEvidenceRefs: [] });
    expect(excludedReport.recommendation.rationaleKo.join(" ")).toContain("사용자의 개인 검토 목록에서 제외");
    expect(excludedView.candidates[0]?.recommendationSelectionKo).toBe("사용자가 내 검토에서 제외");
    expect(excludedView.candidates[0]?.paperPreparationAvailable).toBe(false);
    expect(excludedView.candidates[0]?.paperPreparationReasonKo).toContain("사용자가 검토 목록에서 제외");
    expect(excludedView.candidates[0]?.metrics).toEqual(projectCustomerResearchReport(report).candidates[0]?.metrics);
    expect(excludedReport.candidates[0]?.rank).toBe(report.candidates[0]?.rank);

    const unavailableReport = buildReport({
      ...reportInput,
      ownerReviewDispositionState: { status: "unavailable", excludedCandidateTokens: [] },
    }, candidateCard, resultSummary, true, [candidateTrial], true, null, true);
    expect(unavailableReport.candidateReviewPolicy.eligibleCandidateEvidenceRefs).toEqual(["trial:job-report-1#2"]);
    expect(unavailableReport.recommendation.status).toBe("NO_RECOMMENDATION");
    expect(projectCustomerResearchReport(unavailableReport).candidates[0]?.paperPreparationAvailable).toBe(false);
    expect(projectCustomerResearchReport(unavailableReport).candidates[0]?.paperPreparationReasonKo)
      .toContain("개인 검토 상태를 확인할 수 없어");
    expect(projectCustomerResearchReport(unavailableReport).candidates[0]?.recommendationSelectionKo)
      .toContain("개인 검토 상태 확인 불가");
    expect(report.candidates[0]?.rank).toBe(1);
    expect(projectCustomerResearchReport(report).candidates[0]?.rank).toBe(1);
    expect(projectCustomerResearchReport(report).heldOutValidation.candidate).toEqual({
      rank: 1,
      name: "후보 2",
      symbol: "BTCUSDT",
      timeframe: "15m",
      searchSpaceLabelKo: "오더블럭",
    });
    expect(report.validation.checks).toMatchObject({
      inputDataSnapshot: "captured",
      lookAheadBias: "passed",
      marketRegimeCoverage: "passed",
      riskConcentration: "passed",
      walkForward: "completed",
      savedBacktest: "present",
      heldOutRiskCriteria: "passed",
      tradeSampleSufficiency: "passed",
    });
    expect(report.recommendation.nextActionKo).toContain("거래 신호");
    expect(report.recommendation.nextActionKo).toContain("Live 권한");

    for (const mismatch of [
      { applySpread: true },
      { costGuardK: 4 },
      { fundingRate: null },
    ]) {
      const mismatchedCostReport = buildReport({
        ...reportInput,
        linkedBacktests: [{ ...reportInput.linkedBacktests[0], ...mismatch }],
      }, candidateCard, resultSummary, true, [candidateTrial], true, null, true);
      expect(mismatchedCostReport.candidateReviewPolicy.assessments[0]?.blockers)
        .toContain("saved_backtest_cost_mismatch");
      expect(mismatchedCostReport.candidateReviewPolicy.assessments[0]?.eligibleForUserReview)
        .toBe(false);
      expect(mismatchedCostReport.recommendation.status).not.toBe("CANDIDATE_SHORTLIST");
      expect(projectCustomerResearchReport(mismatchedCostReport).candidates[0]?.reviewBlockersKo)
        .toContain("저장 백테스트의 거래 비용 가정이 탐색 실행과 일치함을 확인하지 못했습니다.");
    }

    const wrongRangeReport = buildReport({
      ...reportInput,
      linkedBacktests: [{
        ...reportInput.linkedBacktests[0],
        fromOpenTime: Date.UTC(2024, 0, 2),
      }],
    }, candidateCard, resultSummary, true, [candidateTrial], true, null, true);
    expect(wrongRangeReport.validation.checks.savedBacktest).toBe("not_found_in_bounded_scan");
    expect(projectCustomerResearchReport(wrongRangeReport).validation.checks).toContainEqual({
      labelKo: "탐색 평가 기간 일치 백테스트",
      statusKo: "탐색 평가 기간과 일치하는 백테스트 없음",
    });
    expect(projectCustomerResearchReport(wrongRangeReport).linkedBacktests).toHaveLength(1);
    expect(wrongRangeReport.candidateReviewPolicy.assessments[0]?.blockers)
      .toContain("saved_backtest_not_linked");
    expect(wrongRangeReport.candidateReviewPolicy.assessments[0]?.eligibleForUserReview)
      .toBe(false);
    expect(wrongRangeReport.recommendation.status).not.toBe("CANDIDATE_SHORTLIST");

    const twoWindowJob = {
      ...reportInput.job,
      config: {
        ...reportInput.job.config,
        evaluationWindowIds: ["train-a", "train-b"],
        evaluationWindows: [
          ...reportInput.job.config.evaluationWindows,
          { id: "train-b", fromOpenTime: Date.UTC(2025, 0, 1), toOpenTime: Date.UTC(2026, 0, 1) },
        ],
      },
    };
    const missingWindowBacktestReport = buildReport({
      ...reportInput,
      job: twoWindowJob as never,
    }, candidateCard, resultSummary, true, [candidateTrial], true, null, true);
    expect(missingWindowBacktestReport.validation.checks.savedBacktest)
      .toBe("not_found_in_bounded_scan");
    expect(missingWindowBacktestReport.candidateReviewPolicy.assessments[0]?.blockers)
      .toContain("saved_backtest_not_linked");

    const allWindowBacktestReport = buildReport({
      ...reportInput,
      job: twoWindowJob as never,
      linkedBacktests: [
        ...reportInput.linkedBacktests,
        {
          ...reportInput.linkedBacktests[0],
          runId: "backtest-window-b",
          fromOpenTime: Date.UTC(2025, 0, 1),
          toOpenTime: Date.UTC(2026, 0, 1),
        },
      ],
    }, candidateCard, resultSummary, true, [candidateTrial], true, null, true);
    expect(allWindowBacktestReport.validation.checks.savedBacktest).toBe("present");
    expect(allWindowBacktestReport.candidateReviewPolicy.assessments[0]?.blockers)
      .not.toContain("saved_backtest_not_linked");

    const variedWalkForward = {
      ...walkForward,
      foldCount: 2,
      candidateParameterConsistency: "varied_parameters",
      folds: [
        ...walkForward.folds,
        {
          ...walkForward.folds[0],
          foldNumber: 2,
          candidate: {
            ...walkForward.folds[0]!.candidate,
            name: "다른 후보",
            paramsHash: "candidate-hash-other",
          },
        },
      ],
    };
    const variedWalkForwardReport = buildReport({
      ...reportInput,
      walkForward: variedWalkForward as never,
    }, candidateCard, resultSummary, true, [candidateTrial], true, null, true);
    expect(variedWalkForwardReport.candidateReviewPolicy.assessments[0]).toMatchObject({
      evidenceRef: "trial:job-report-1#2",
      eligibleForUserReview: false,
      blockers: ["walk_forward_candidate_not_consistent"],
    });
    expect(variedWalkForwardReport.recommendation).toMatchObject({
      status: "NO_RECOMMENDATION",
      candidateEvidenceRefs: [],
    });

    const sameParamsDifferentFamilyWalkForward = {
      ...walkForward,
      candidateParameterConsistency: "same_parameters",
      folds: walkForward.folds.map((fold) => ({
        ...fold,
        candidate: {
          ...fold.candidate!,
          searchSpaceId: "fvg",
          paramsHash: candidateTrial.paramsHash,
        },
      })),
    };
    const sameParamsDifferentFamilyReport = buildReport({
      ...reportInput,
      walkForward: sameParamsDifferentFamilyWalkForward as never,
    }, candidateCard, resultSummary, true, [candidateTrial], true, null, true);
    expect(sameParamsDifferentFamilyReport.candidateReviewPolicy.assessments[0]).toMatchObject({
      evidenceRef: "trial:job-report-1#2",
      eligibleForUserReview: false,
      blockers: ["walk_forward_candidate_not_consistent"],
    });
    const customerSameParamsDifferentFamily = projectCustomerResearchReport(sameParamsDifferentFamilyReport);
    expect(customerSameParamsDifferentFamily.walkForward?.folds[0]?.candidate)
      .not.toHaveProperty("searchSpaceId");
    expect(JSON.stringify(customerSameParamsDifferentFamily)).not.toContain('"searchSpaceId"');

    const candidateTopTenCard = {
      sourceResearchJobId: job.id,
      iteration: 2,
      candidateId: "c2",
      paramsHash: candidateParamsHash,
      displayAlias: "후보 2",
      symbol: "BTCUSDT",
      timeframe: "15m",
      finalRecommendable: true,
      netReturn: 0.12,
      maxDrawdown: 0.08,
      tradeCount: 23,
      winRate: 0.59,
      profitFactor: 1.4,
      totalCost: 0.01,
      stressPassed: true,
      jitterPassed: true,
    } as ResearchResultCard;
    const unlinkedTopTenCard = {
      ...candidateTopTenCard,
      iteration: 1,
      candidateId: "missing_trial",
      paramsHash: "missing-trial-hash",
      displayAlias: "연결 근거 없는 카드",
    } as ResearchResultCard;
    const rankedReport = buildReport(
      reportInput,
      candidateCard,
      { ...resultSummary, top10: [unlinkedTopTenCard, candidateTopTenCard] },
      true,
      [candidateTrial],
      true,
      null,
      true,
    );
    expect(rankedReport.candidates.map((candidate) => candidate.rank)).toEqual([2]);
    expect(projectCustomerResearchReport(rankedReport).candidates.map((candidate) => candidate.rank)).toEqual([2]);
    expect(factsFromResearchReport(rankedReport).some((fact) => fact.labelKo.startsWith("탐색 후보 #2 ·"))).toBe(true);

    const staleObjectiveReport = buildReport({
      ...reportInput,
      plan: { ...reportInput.plan, researchObjectiveKo: "다른 목표로 바뀐 탐색" },
    }, candidateCard, resultSummary, true, [candidateTrial], true, null, true);
    expect(staleObjectiveReport.candidateReviewPolicy.assessments[0]).toMatchObject({
      eligibleForUserReview: false,
      blockers: expect.arrayContaining(["objective_constraints_unverified"]),
    });
    expect(staleObjectiveReport.recommendation.status).toBe("NO_RECOMMENDATION");
    expect(staleObjectiveReport.recommendation.rationaleKo.join(" ")).toContain(
      "현재 추천 정책에서 비교 목록에 넣을 후보를 확인하지 못했습니다",
    );
    expect(staleObjectiveReport.recommendation.rationaleKo.join(" ")).not.toContain(
      "정책이 정의되어 있지 않아",
    );

    const changedExecutionProfile = {
      ...executionProfile,
      passPolicy: {
        ...executionProfile.passPolicy,
        thresholds: { ...executionProfile.passPolicy.thresholds, maxMdd: -0.08 },
      },
    };
    const staleSettingsReport = buildReport({
      ...reportInput,
      executionProfile: changedExecutionProfile as never,
    }, candidateCard, resultSummary, true, [candidateTrial], true, null, true);
    expect(staleSettingsReport.settingProvenance).toMatchObject({
      status: "mismatch",
      explicitRequirements: [],
      knownDefaults: [],
      otherSettingsSource: "unknown",
    });
    expect(staleSettingsReport.candidateReviewPolicy.assessments[0]).toMatchObject({
      eligibleForUserReview: false,
      blockers: expect.arrayContaining(["objective_constraints_unverified"]),
    });
    expect(staleSettingsReport.recommendation.status).toBe("NO_RECOMMENDATION");
  });

  it("projects only the authoritative applied Search pass thresholds", () => {
    const report = buildReport({
      executionProfile: {
        passPolicy: {
          thresholds: {
            minTotalReturn: 0.08,
            maxMdd: -0.12,
            minTradeCount: 30,
            minWinRate: 0.6,
            minProfitFactor: 1.25,
            maxNegativeMonths: 2,
            minEndingBalance: 10_800,
            minMonthlyReturn: 0.01,
            maxMonthlyReturnDispersion: 0.05,
          },
        },
      } as never,
    });

    expect(projectCustomerResearchReport(report).searchGateCriteria).toEqual([
      { labelKo: "최소 누적 수익률", value: 0.08, format: "percent" },
      { labelKo: "최대 낙폭", value: -0.12, format: "drawdown" },
      { labelKo: "최소 거래 수", value: 30, format: "count" },
      { labelKo: "최소 승률", value: 0.6, format: "percent" },
      { labelKo: "최소 수익계수", value: 1.25, format: "decimal" },
      { labelKo: "최대 손실 월 수", value: 2, format: "count" },
      { labelKo: "최소 종료 잔고", value: 10_800, format: "decimal" },
      { labelKo: "최소 월간 수익률", value: 0.01, format: "percent" },
      { labelKo: "월간 수익률 변동 상한", value: 0.05, format: "percent" },
    ]);
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
    expect(projectCustomerResearchReport(report).candidates[0]?.statusKo).toBe("탐색 내부 게이트 통과");
  });

  it("does not invent Search criteria when the execution profile is unavailable", () => {
    expect(projectCustomerResearchReport(buildReport()).searchGateCriteria).toBeNull();
  });

  it("retains evidence-backed win rate in the internal and customer report metrics", () => {
    const report = buildReport();
    const customer = projectCustomerResearchReport(report);

    expect(report.candidates[0]?.metrics.winRate).toBe(0.59);
    expect(customer.candidates[0]?.metrics.winRate).toBe(0.59);
  });

  it("does not project a Search stress pass without configured scenario evidence", () => {
    const customer = projectCustomerResearchReport(buildReport());
    expect(customer.candidates[0]?.searchChecks).toEqual({
      costStress: "not_recorded",
      parameterJitter: "not_recorded",
    });
  });

  it("projects the exact persisted cost-stress scenario settings and outcomes", () => {
    const trial: StrategySearchTrial = {
      jobId: "job-report-1",
      iteration: 2,
      candidateId: "c2",
      params: {},
      paramsHash: "candidate-hash-2",
      generatorType: "random",
      parentCandidateIds: [],
      score: 1,
      passed: false,
      failureReasons: [],
      windowResults: [{
        windowId: "train-a", symbol: "BTCUSDT", totalReturn: 0.12, mdd: 0.08,
        trades: 23, winRate: 0.59, profitFactor: 1.4, totalCost: 0.01,
      }],
      costStressResults: [{
        scenarioId: "fees-slippage-2x",
        scenarioLabelKo: "수수료·슬리피지 2배",
        requiredForPass: true,
        passed: false,
        feeMultiplier: 2,
        slippageMultiplier: 2,
        fundingMultiplier: 1,
        spreadMultiplier: 1,
        costGuardKMultiplier: 1,
      }],
      jitterResults: [],
      durationMs: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const report = buildReport({}, { stressPassed: false }, {}, false, [trial]);
    const evidence = report.candidates[0]?.costStressEvidence;

    expect(evidence).toMatchObject({
      scenarioCount: 1,
      passedScenarioCount: 0,
      scenarios: [{
        scenarioLabelKo: "수수료·슬리피지 2배",
        requiredForPass: true,
        passed: false,
        feeMultiplier: 2,
        slippageMultiplier: 2,
        fundingMultiplier: 1,
        spreadMultiplier: 1,
        costGuardKMultiplier: 1,
      }],
    });
    expect(evidence?.scenarios?.[0]).not.toHaveProperty("scenarioId");
    expect(projectCustomerResearchReport(report).candidates[0]?.costStressEvidence)
      .toEqual(evidence);
  });

  it("labels whole-run robustness checks separately from the selected candidate's checks", () => {
    const candidateParamsHash = "candidate-hash-2";
    const candidateTrial: StrategySearchTrial = {
      jobId: "job-report-1",
      iteration: 2,
      candidateId: "c2",
      params: {},
      paramsHash: candidateParamsHash,
      generatorType: "random",
      parentCandidateIds: [],
      score: 1,
      passed: true,
      failureReasons: [],
      windowResults: [{
        windowId: "train-a", symbol: "BTCUSDT", totalReturn: 0.12, mdd: 0.08,
        trades: 23, winRate: 0.59, profitFactor: 1.4, totalCost: 0.01,
      }],
      costStressResults: [{ passed: true }],
      jitterResults: [],
      durationMs: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const rejectedTrial: StrategySearchTrial = {
      jobId: "job-report-1",
      iteration: 1,
      candidateId: "c1",
      params: {},
      paramsHash: "h1",
      generatorType: "random",
      parentCandidateIds: [],
      score: 0,
      passed: false,
      failureReasons: [{ code: "MIN_TOTAL_RETURN", message: "fixture" }],
      windowResults: [{
        windowId: "train-a", symbol: "BTCUSDT", totalReturn: -0.01, mdd: -0.03,
        trades: 8, winRate: 0.4, profitFactor: 0.8, totalCost: 0.01,
      }],
      costStressResults: [{ passed: false }],
      jitterResults: [{ sampleIndex: 0, paramsHash: "jitter-h1-0", passed: false, score: 0.5 }],
      ...makePersistedJitterIdentity({
        paramsHash: "h1",
        sampleCount: 1,
        minimumPassRate: 1,
        maximumScoreDropRatio: 0.35,
      }),
      durationMs: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const report = buildReport(
      {},
      { stressPassed: true, jitterPassed: null },
      {},
      false,
      [rejectedTrial, candidateTrial],
    );
    const customer = projectCustomerResearchReport(report);

    expect(customer.candidates[0]?.searchChecks).toEqual({
      costStress: "not_recorded",
      parameterJitter: "not_recorded",
    });
    expect(customer.validation.checks).toContainEqual({
      labelKo: "전체 실험 비용 스트레스",
      statusKo: "기준 미충족",
    });
    expect(customer.validation.checks).toContainEqual({
      labelKo: "전체 실험 파라미터 민감도",
      statusKo: "일부 확인",
    });
    expect(customer.validation.checks.map((check) => check.labelKo)).not.toContain("거래 비용 스트레스");
    expect(customer.validation.checks.map((check) => check.labelKo)).not.toContain("파라미터 민감도");
  });

  it("does not report a passing cost-stress subset as a complete Search pass", () => {
    const scenarios = [
      {
        id: "fees-2x",
        label: "수수료 2배",
        requiredForPass: true,
        feeMultiplier: 2,
        slippageMultiplier: 1,
        fundingMultiplier: 1,
        spreadMultiplier: 1,
        costGuardKMultiplier: 1,
      },
      {
        id: "slippage-2x",
        label: "슬리피지 2배",
        requiredForPass: true,
        feeMultiplier: 1,
        slippageMultiplier: 2,
        fundingMultiplier: 1,
        spreadMultiplier: 1,
        costGuardKMultiplier: 1,
      },
    ];
    const partialTrial: StrategySearchTrial = {
      jobId: "job-report-1",
      iteration: 1,
      candidateId: "partial-stress-candidate",
      params: {},
      paramsHash: "partial-stress-hash",
      generatorType: "random",
      parentCandidateIds: [],
      score: 0,
      passed: false,
      failureReasons: [{ code: "MAX_MDD", message: "fixture" }],
      windowResults: [{
        windowId: "train-a", symbol: "BTCUSDT", totalReturn: -0.01, mdd: 0.08,
        trades: 10, winRate: 0.4, profitFactor: 0.8, totalCost: 0.01,
      }],
      costStressResults: [{
        scenarioId: "fees-2x",
        scenarioLabelKo: "수수료 2배",
        requiredForPass: true,
        passed: true,
        feeMultiplier: 2,
        slippageMultiplier: 1,
        fundingMultiplier: 1,
        spreadMultiplier: 1,
        costGuardKMultiplier: 1,
      }],
      jitterResults: [],
      durationMs: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const report = buildReport(
      { executionProfile: { costStressScenarios: scenarios } as never },
      {},
      {},
      false,
      [partialTrial],
    );
    const customer = projectCustomerResearchReport(report);

    expect(report.validation.checks.searchCostStress).toBe("partial");
    expect(report.rejectedTrials[0]?.costStressStatus).toBe("partial");
    expect(customer.rejectedTrials?.[0]?.searchChecks.costStress).toBe("partial");
    expect(customer.validation.checks).toContainEqual({
      labelKo: "전체 실험 비용 스트레스",
      statusKo: "일부 확인",
    });

    const mismatchedTrial = {
      ...partialTrial,
      costStressResults: [{
        ...partialTrial.costStressResults![0]!,
        slippageMultiplier: 9,
      }],
    };
    const mismatchedReport = buildReport(
      { executionProfile: { costStressScenarios: scenarios } as never },
      {},
      {},
      false,
      [mismatchedTrial],
    );
    expect(mismatchedReport.validation.checks.searchCostStress).toBe("partial");
    expect(mismatchedReport.rejectedTrials[0]?.costStressStatus).toBe("partial");
  });

  it("keeps failed Search stress and jitter checks attached to their exact candidate", () => {
    const report = buildReport(
      {},
      { stressPassed: false, jitterPassed: false },
      {},
      false,
      [{
        jobId: "job-report-1",
        iteration: 2,
        candidateId: "c2",
        params: {},
        paramsHash: "candidate-hash-2",
        generatorType: "random",
        parentCandidateIds: [],
        score: 1,
        passed: true,
        failureReasons: [],
        windowResults: [{
          windowId: "train-a",
          symbol: "BTCUSDT",
          totalReturn: 0.12,
          mdd: 0.08,
          trades: 23,
          winRate: 0.59,
          profitFactor: 1.4,
          totalCost: 0.01,
        }],
        costStressResults: [{ passed: false }],
        jitterResults: [{ sampleIndex: 0, paramsHash: "jitter-candidate-hash-2-0", passed: false, score: 0.8 }],
        ...makePersistedJitterIdentity({
          paramsHash: "candidate-hash-2",
          sampleCount: 1,
          minimumPassRate: 1,
          maximumScoreDropRatio: 0.35,
        }),
        durationMs: 2,
        createdAt: "2026-01-01T00:00:00.000Z",
      } as unknown as StrategySearchTrial],
    );

    expect(report.candidates[0]?.name).toBe("후보 2");
    expect(projectCustomerResearchReport(report).candidates[0]?.searchChecks).toEqual({
      costStress: "failed",
      parameterJitter: "failed",
    });
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
  });

  it("links walk-forward run status only to the exact owner, source job, and protocol", () => {
    const protocol = {
      protocolId: "protocol-1",
      sourceJobId: "job-report-1",
      ownerUserId: "owner-1",
      folds: [{
        id: "fold-1",
        training: { fromOpenTime: Date.UTC(2024, 0, 1), toOpenTime: Date.UTC(2024, 5, 30) },
        test: { fromOpenTime: Date.UTC(2024, 6, 1), toOpenTime: Date.UTC(2024, 8, 30) },
      }],
    } as never;
    const run = {
      runId: "run-1",
      sourceJobId: "job-report-1",
      protocolId: "protocol-1",
      ownerUserId: "owner-1",
      status: "completed",
      recommendationEligible: false,
      folds: [{
        foldId: "fold-1",
        status: "insufficient_evidence",
        sampleSufficient: false,
        riskCriteriaPassed: true,
        holdoutEvidenceRef: "opaque-evidence-ref",
        failureCode: "INTERNAL_FAILURE_DETAIL_MUST_NOT_LEAK",
      }],
    } as never;
    const projected = projectAgentWalkForwardEvidence({
      jobId: "job-report-1",
      ownerUserId: "owner-1",
      protocol,
      run,
      verifiedHoldoutEvidenceRefs: new Set(["opaque-evidence-ref"]),
      verifiedCandidateByHoldoutRef: new Map([[
        "opaque-evidence-ref",
        { name: "추세 전략 · A17", symbols: ["BTCUSDT"], timeframe: "15m", paramsHash: "candidate-hash-1" },
      ]]),
      verifiedResultsByHoldoutRef: new Map([[
        "opaque-evidence-ref",
        [{ symbol: "BTCUSDT", trades: 4, totalReturn: -0.010309, mdd: -0.010309, profitFactor: 0.74 }],
      ]]),
    });
    expect(projected).toMatchObject({
      status: "completed",
      foldCount: 1,
      candidateParameterConsistency: "same_parameters",
      recommendationEligible: false,
      folds: [{
        foldNumber: 1,
        status: "insufficient_evidence",
        sampleSufficient: false,
        riskCriteriaPassed: true,
        holdoutEvidenceCaptured: true,
        candidate: { name: "추세 전략 · A17", symbols: ["BTCUSDT"], timeframe: "15m" },
        verifiedResults: [{ symbol: "BTCUSDT", trades: 4, totalReturn: -0.010309, mdd: -0.010309, profitFactor: 0.74 }],
        trainingFromUtc: "2024-01-01T00:00:00.000Z",
        trainingToUtc: "2024-06-30T00:00:00.000Z",
        testFromUtc: "2024-07-01T00:00:00.000Z",
        testToUtc: "2024-09-30T00:00:00.000Z",
      }],
    });
    expect(JSON.stringify(projected)).not.toContain("INTERNAL_FAILURE_DETAIL_MUST_NOT_LEAK");
    expect(projectCustomerResearchReport(buildReport({ walkForward: projected })).walkForward?.folds[0]).toMatchObject({
      candidate: { name: "추세 전략 · A17", symbols: ["BTCUSDT"], timeframe: "15m" },
      trainingFromUtc: "2024-01-01T00:00:00.000Z",
      trainingToUtc: "2024-06-30T00:00:00.000Z",
      testFromUtc: "2024-07-01T00:00:00.000Z",
      testToUtc: "2024-09-30T00:00:00.000Z",
    });
    expect(projectCustomerResearchReport(buildReport({ walkForward: projected })).walkForward?.folds[0]?.verifiedResults).toEqual([
      { symbol: "BTCUSDT", trades: 4, totalReturn: -0.010309, mdd: -0.010309, profitFactor: 0.74 },
    ]);
    const customerWalkForward = projectCustomerResearchReport(buildReport({ walkForward: projected })).walkForward;
    expect(customerWalkForward?.candidateParameterConsistencyKo).toBe("검증 연결된 모든 구간의 후보 파라미터 구성이 일치합니다.");
    expect(JSON.stringify(customerWalkForward)).not.toContain("candidate-hash-1");
    expect(JSON.stringify(customerWalkForward)).not.toContain("opaque-evidence-ref");
    expect(projectAgentWalkForwardEvidence({
      jobId: "job-report-1",
      ownerUserId: "another-owner",
      protocol,
      run,
    })).toBeNull();
    expect(projectAgentWalkForwardEvidence({
      jobId: "job-report-1",
      ownerUserId: "owner-1",
      protocol,
      run: { ...run, protocolId: "other-protocol" } as never,
    })).toBeNull();
  });

  it("never projects walk-forward metrics without a verified holdout reference", () => {
    const protocol = {
      protocolId: "protocol-unverified-metrics",
      sourceJobId: "job-unverified-metrics",
      ownerUserId: "owner-unverified-metrics",
      folds: [{
        id: "fold-unverified-metrics",
        training: { fromOpenTime: 1, toOpenTime: 2 },
        test: { fromOpenTime: 3, toOpenTime: 4 },
      }],
    } as never;
    const run = {
      protocolId: "protocol-unverified-metrics",
      sourceJobId: "job-unverified-metrics",
      ownerUserId: "owner-unverified-metrics",
      status: "completed",
      recommendationEligible: false,
      folds: [{
        foldId: "fold-unverified-metrics",
        status: "insufficient_evidence",
        holdoutEvidenceRef: "unverified-ref",
        sampleSufficient: false,
        riskCriteriaPassed: true,
      }],
    } as never;
    const projected = projectAgentWalkForwardEvidence({
      jobId: "job-unverified-metrics",
      ownerUserId: "owner-unverified-metrics",
      protocol,
      run,
      verifiedResultsByHoldoutRef: new Map([[
        "unverified-ref",
        [{ symbol: "BTCUSDT", trades: 999, totalReturn: 99, mdd: 0, profitFactor: 99 }],
      ]]),
    });
    expect(projected?.folds[0]?.holdoutEvidenceCaptured).toBe(false);
    expect(projected?.folds[0]).not.toHaveProperty("verifiedResults");
  });

  it("summarizes only complete owner-linked protocol-group child Search trials", () => {
    const trials = [
      {
        jobId: "child-1", iteration: 0, rankingCompatibilityGroup: "safe_execution_price_v1",
        passed: false, customerFailureReasonCodes: ["MIN_TOTAL_RETURN", "MIN_TRADE_COUNT"],
      },
      {
        jobId: "child-1", iteration: 1, rankingCompatibilityGroup: "safe_execution_price_v1",
        passed: false, customerFailureReasonCodes: ["MIN_TOTAL_RETURN"],
      },
      {
        jobId: "child-1", iteration: 2, rankingCompatibilityGroup: "event_sequence_execution_price_v1",
        passed: true, customerFailureReasonCodes: [],
      },
    ] as unknown as StrategySearchTrial[];
    expect(summarizeWalkForwardSearchGateTrials({
      jobId: "child-1",
      expectedTrialCount: 3,
      trials,
      rankingCompatibilityGroup: "safe_execution_price_v1",
    })).toEqual({
      evaluatedCount: 2,
      gatePassedCount: 0,
      rejectedCount: 2,
      rejectedWithoutReasonCount: 0,
      rejectionReasons: [
        { labelKo: "최소 수익률 조건 미통과", count: 2 },
        { labelKo: "최소 거래 수 조건 미통과", count: 1 },
      ],
    });
    expect(summarizeWalkForwardSearchGateTrials({
      jobId: "child-1",
      expectedTrialCount: 4,
      trials,
      rankingCompatibilityGroup: "safe_execution_price_v1",
    })).toBeNull();
    expect(summarizeWalkForwardSearchGateTrials({
      jobId: "different-job",
      expectedTrialCount: 3,
      trials,
      rankingCompatibilityGroup: "safe_execution_price_v1",
    })).toBeNull();
  });

  it("includes only persisted evaluated robustness failures in Walk-Forward child rejection reasons", () => {
    const params = { ema_fast: 10 };
    const paramsHash = computeParamsHash(params);
    const evaluatedRobustnessFailure = {
      jobId: "child-robustness",
      iteration: 0,
      rankingCompatibilityGroup: "safe_execution_price_v1",
      candidateId: "candidate-robustness",
      params,
      paramsHash,
      generatorType: "random",
      parentCandidateIds: [],
      score: 1,
      passed: false,
      customerFailureReasonCodes: [],
      failureReasons: [{ code: "EVALUATION_FAILED_GATES", message: "private detail" }],
      windowResults: [{ windowId: "fold-training", symbol: "BTCUSDT", trades: 12 }],
      costStressResults: [{ scenarioId: "stress_1_5x", requiredForPass: true, passed: false }],
      jitterResults: [{ sampleIndex: 0, paramsHash: `jitter-${paramsHash}-0`, passed: false, score: 0.1 }],
      ...makePersistedJitterIdentity({
        paramsHash,
        sampleCount: 1,
        minimumPassRate: 1,
        maximumScoreDropRatio: 0.35,
      }),
      durationMs: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
    } as unknown as StrategySearchTrial;
    expect(summarizeWalkForwardSearchGateTrials({
      jobId: "child-robustness",
      expectedTrialCount: 1,
      trials: [evaluatedRobustnessFailure],
      rankingCompatibilityGroup: "safe_execution_price_v1",
    })).toEqual({
      evaluatedCount: 1,
      gatePassedCount: 0,
      rejectedCount: 1,
      rejectedWithoutReasonCount: 0,
      rejectionReasons: [
        { labelKo: "비용 스트레스 기준 미통과", count: 1 },
        { labelKo: "파라미터 민감도 기준 미통과", count: 1 },
      ],
    });

    const incomplete = {
      ...evaluatedRobustnessFailure,
      iteration: 1,
      windowResults: [],
    };
    expect(summarizeWalkForwardSearchGateTrials({
      jobId: "child-robustness",
      expectedTrialCount: 1,
      trials: [incomplete],
      rankingCompatibilityGroup: "safe_execution_price_v1",
    })).toMatchObject({
      rejectedWithoutReasonCount: 1,
      rejectionReasons: [],
    });
  });

  it("projects verified no-candidate Search rejection evidence without internal identifiers", () => {
    const protocol = {
      protocolId: "protocol-summary",
      sourceJobId: "source-summary",
      ownerUserId: "owner-summary",
      folds: [{ id: "fold-summary", training: { fromOpenTime: 1, toOpenTime: 2 }, test: { fromOpenTime: 3, toOpenTime: 4 } }],
    } as never;
    const run = {
      protocolId: "protocol-summary",
      sourceJobId: "source-summary",
      ownerUserId: "owner-summary",
      status: "no_recommendation",
      recommendationEligible: false,
      folds: [{ foldId: "fold-summary", status: "no_candidate", searchJobId: "child-summary" }],
    } as never;
    const projected = projectAgentWalkForwardEvidence({
      jobId: "source-summary",
      ownerUserId: "owner-summary",
      protocol,
      run,
      searchGateSummaryByJobId: new Map([[
        "child-summary",
        {
          evaluatedCount: 20,
          gatePassedCount: 0,
          rejectedCount: 20,
          rejectedWithoutReasonCount: 1,
          rejectionReasons: [{ labelKo: "최소 수익률 조건 미통과", count: 19 }],
        },
      ]]),
    });
    expect(projected?.folds[0]?.searchGateSummary).toEqual({
      evaluatedCount: 20,
      gatePassedCount: 0,
      rejectedCount: 20,
      rejectedWithoutReasonCount: 1,
      rejectionReasons: [{ labelKo: "최소 수익률 조건 미통과", count: 19 }],
    });
    const customer = projectCustomerResearchReport(buildReport({ walkForward: projected })).walkForward;
    expect(customer?.folds[0]?.searchGateSummary?.evaluatedCount).toBe(20);
    expect(JSON.stringify(customer)).not.toContain("child-summary");
  });

  it("projects complete Search gate summaries for evaluated Walk-Forward folds", () => {
    const protocol = {
      protocolId: "protocol-evaluated-summary",
      sourceJobId: "source-evaluated-summary",
      ownerUserId: "owner-evaluated-summary",
      folds: [{
        id: "fold-evaluated-summary",
        training: { fromOpenTime: 1, toOpenTime: 2 },
        test: { fromOpenTime: 3, toOpenTime: 4 },
      }],
    } as never;
    const run = {
      protocolId: "protocol-evaluated-summary",
      sourceJobId: "source-evaluated-summary",
      ownerUserId: "owner-evaluated-summary",
      status: "completed",
      recommendationEligible: false,
      folds: [{
        foldId: "fold-evaluated-summary",
        status: "evaluated",
        searchJobId: "child-evaluated-summary",
        holdoutEvidenceRef: "holdout-evaluated-summary",
        sampleSufficient: true,
        riskCriteriaPassed: true,
      }],
    } as never;
    const projected = projectAgentWalkForwardEvidence({
      jobId: "source-evaluated-summary",
      ownerUserId: "owner-evaluated-summary",
      protocol,
      run,
      verifiedHoldoutEvidenceRefs: new Set(["holdout-evaluated-summary"]),
      verifiedCandidateByHoldoutRef: new Map([[
        "holdout-evaluated-summary",
        { name: "검증 후보", symbols: ["BTCUSDT"], timeframe: "15m", paramsHash: "verified-params" },
      ]]),
      searchGateSummaryByJobId: new Map([[
        "child-evaluated-summary",
        {
          evaluatedCount: 20,
          gatePassedCount: 2,
          rejectedCount: 18,
          rejectedWithoutReasonCount: 0,
          rejectionReasons: [{ labelKo: "최소 수익률 조건 미통과", count: 18 }],
        },
      ]]),
    });
    expect(projected?.folds[0]).toMatchObject({
      status: "evaluated",
      holdoutEvidenceCaptured: true,
      candidate: { name: "검증 후보", symbols: ["BTCUSDT"], timeframe: "15m" },
      searchGateSummary: {
        evaluatedCount: 20,
        gatePassedCount: 2,
        rejectedCount: 18,
        rejectedWithoutReasonCount: 0,
        rejectionReasons: [{ labelKo: "최소 수익률 조건 미통과", count: 18 }],
      },
    });
    const customer = projectCustomerResearchReport(buildReport({ walkForward: projected })).walkForward;
    expect(customer?.folds[0]?.searchGateSummary?.gatePassedCount).toBe(2);
    expect(JSON.stringify(customer)).not.toContain("child-evaluated-summary");
  });

  it("reports when verified walk-forward folds selected different strategy definitions", () => {
    const protocol = {
      protocolId: "protocol-identity",
      sourceJobId: "job-report-identity",
      ownerUserId: "owner-identity",
      folds: [
        { id: "fold-1", training: { fromOpenTime: 1, toOpenTime: 2 }, test: { fromOpenTime: 3, toOpenTime: 4 } },
        { id: "fold-2", training: { fromOpenTime: 1, toOpenTime: 4 }, test: { fromOpenTime: 5, toOpenTime: 6 } },
      ],
    } as never;
    const run = {
      runId: "run-identity",
      sourceJobId: "job-report-identity",
      protocolId: "protocol-identity",
      ownerUserId: "owner-identity",
      status: "completed",
      recommendationEligible: false,
      folds: [
        { foldId: "fold-1", status: "evaluated", holdoutEvidenceRef: "holdout-1" },
        { foldId: "fold-2", status: "evaluated", holdoutEvidenceRef: "holdout-2" },
      ],
    } as never;
    const verified = (secondParamsHash: string) => projectAgentWalkForwardEvidence({
      jobId: "job-report-identity",
      ownerUserId: "owner-identity",
      protocol,
      run,
      verifiedHoldoutEvidenceRefs: new Set(["holdout-1", "holdout-2"]),
      verifiedCandidateByHoldoutRef: new Map([
        ["holdout-1", { name: "후보 A", symbols: ["BTCUSDT"], timeframe: "15m", paramsHash: "same-hash" }],
        ["holdout-2", { name: "후보 B", symbols: ["BTCUSDT"], timeframe: "15m", paramsHash: secondParamsHash }],
      ]),
    });

    const varied = verified("different-hash");
    expect(varied?.candidateParameterConsistency).toBe("varied_parameters");
    const customer = projectCustomerResearchReport(buildReport({ walkForward: varied }));
    expect(customer.walkForward?.candidateParameterConsistencyKo).toBe(
      "검증 연결된 구간에서 서로 다른 후보 파라미터 구성이 선택됐습니다.",
    );
    expect(JSON.stringify(customer.walkForward)).not.toContain("same-hash");
    expect(JSON.stringify(customer.walkForward)).not.toContain("different-hash");

    const notComparable = projectAgentWalkForwardEvidence({
      jobId: "job-report-identity",
      ownerUserId: "owner-identity",
      protocol,
      run,
      verifiedHoldoutEvidenceRefs: new Set(["holdout-1", "holdout-2"]),
      verifiedCandidateByHoldoutRef: new Map([
        ["holdout-1", { name: "후보 A", symbols: ["BTCUSDT"], timeframe: "15m", paramsHash: "same-hash" }],
      ]),
    });
    expect(notComparable?.candidateParameterConsistency).toBe("not_comparable");
  });

  it("does not claim a Walk-Forward holdout artifact exists from a stored opaque reference alone", () => {
    const protocol = {
      protocolId: "protocol-1",
      sourceJobId: "job-report-1",
      ownerUserId: "owner-1",
      folds: [{
        id: "fold-1",
        training: { fromOpenTime: Date.UTC(2024, 0, 1), toOpenTime: Date.UTC(2024, 5, 30) },
        test: { fromOpenTime: Date.UTC(2024, 6, 1), toOpenTime: Date.UTC(2024, 8, 30) },
      }],
    } as never;
    const run = {
      runId: "run-1",
      sourceJobId: "job-report-1",
      protocolId: "protocol-1",
      ownerUserId: "owner-1",
      status: "completed",
      recommendationEligible: false,
      folds: [{
        foldId: "fold-1",
        status: "evaluated",
        searchJobId: "search_fold_1",
        candidateEvidenceRef: "opaque-candidate-ref",
        paramsHash: "candidate-hash-2",
        holdoutEvidenceRef: "opaque-evidence-ref",
        sampleSufficient: true,
        riskCriteriaPassed: true,
      }],
    } as never;

    const projected = projectAgentWalkForwardEvidence({
      jobId: "job-report-1",
      ownerUserId: "owner-1",
      protocol,
      run,
    });

    expect(projected?.folds[0]?.holdoutEvidenceCaptured).toBe(false);
    expect(projected?.evidenceIntegrity).toBe("incomplete");
    const report = buildReport({ walkForward: projected });
    expect(report.validation.checks.walkForward).toBe("not_proven");
    expect(report.validation.missingEvidenceKo.join(" ")).toContain(
      "저장된 독립 검증 증거를 다시 확인할 수 없는 항목",
    );
  });

  it("rejects persisted Walk-Forward folds whose identity does not match the frozen protocol order", () => {
    const protocol = {
      protocolId: "protocol-fold-identity",
      sourceJobId: "job-fold-identity",
      ownerUserId: "owner-fold-identity",
      folds: [
        { id: "protocol-fold-1", training: { fromOpenTime: 1, toOpenTime: 2 }, test: { fromOpenTime: 3, toOpenTime: 4 } },
        { id: "protocol-fold-2", training: { fromOpenTime: 1, toOpenTime: 4 }, test: { fromOpenTime: 5, toOpenTime: 6 } },
      ],
    } as never;
    const run = {
      runId: "run-fold-identity",
      sourceJobId: "job-fold-identity",
      protocolId: "protocol-fold-identity",
      ownerUserId: "owner-fold-identity",
      status: "completed",
      recommendationEligible: false,
      folds: [
        { foldId: "protocol-fold-2", status: "evaluated", holdoutEvidenceRef: "holdout-1" },
        { foldId: "protocol-fold-1", status: "evaluated", holdoutEvidenceRef: "holdout-2" },
      ],
    } as never;

    expect(projectAgentWalkForwardEvidence({
      jobId: "job-fold-identity",
      ownerUserId: "owner-fold-identity",
      protocol,
      run,
      verifiedHoldoutEvidenceRefs: new Set(["holdout-1", "holdout-2"]),
    })).toBeNull();
  });

  it("reports persisted walk-forward progress without upgrading validation or recommendation eligibility", () => {
    const walkForward = {
      status: "completed" as const,
      foldCount: 2,
      evidenceIntegrity: "verified" as const,
      candidateParameterConsistency: "not_comparable" as const,
      recommendationEligible: false as const,
      folds: [
        { foldNumber: 1, status: "evaluated" as const, sampleSufficient: true, riskCriteriaPassed: true, holdoutEvidenceCaptured: true, candidate: null, trainingFromUtc: "2024-01-01T00:00:00.000Z", trainingToUtc: "2024-06-30T00:00:00.000Z", testFromUtc: "2024-07-01T00:00:00.000Z", testToUtc: "2024-09-30T00:00:00.000Z" },
        { foldNumber: 2, status: "evaluated" as const, sampleSufficient: true, riskCriteriaPassed: true, holdoutEvidenceCaptured: true, candidate: null, trainingFromUtc: "2024-01-01T00:00:00.000Z", trainingToUtc: "2024-09-30T00:00:00.000Z", testFromUtc: "2024-10-01T00:00:00.000Z", testToUtc: "2024-12-31T00:00:00.000Z" },
      ],
    };
    const report = buildReport({ walkForward });
    expect(report.walkForward).toEqual(walkForward);
    expect(report.validation.checks.walkForward).toBe("completed");
    expect(report.validation.status).toBe("INSUFFICIENT_EVIDENCE");
    expect(report.recommendation).toMatchObject({ status: "NO_RECOMMENDATION", candidateEvidenceRefs: [] });
    expect(report.recommendation.rationaleKo.join(" ")).toContain("워크포워드 실행 기록은 완료");
    expect(report.recommendation.nextActionKo).toContain("추천 또는 Paper/Live 승인 자격이 생기지는 않습니다");
    expect(factsFromResearchReport(report).find((item) => item.labelKo === "추천 상태")?.value)
      .toContain(report.recommendation.rationaleKo[0]);
    expect(report.evidenceRefs).toContain("walk-forward:job-report-1");
    const facts = factsFromResearchReport(report);
    expect(facts.find((item) => item.labelKo === "워크포워드 실행")?.value).toContain("2/2");
    expect(facts.find((item) => item.labelKo === "검증 수준")?.value).toContain("추천 자격은 아닙니다");
  });

  it("names only outstanding validation evidence after a completed walk-forward run", () => {
    const walkForward = {
      status: "completed" as const,
      foldCount: 2,
      evidenceIntegrity: "verified" as const,
      recommendationEligible: false as const,
      folds: [],
    };
    const report = buildReport({ walkForward }, {}, {}, true, null, true);
    const rationale = report.recommendation.rationaleKo.join(" ");
    const nextAction = report.recommendation.nextActionKo;

    expect(report.validation.checks.marketRegimeCoverage).toBe("passed");
    expect(report.validation.checks.lookAheadBias).toBe("passed");
    expect(report.validation.checks.riskConcentration).toBe("not_proven");
    expect(rationale).toContain("위험 집중도");
    expect(rationale).not.toContain("시장 국면별 표본이 충분하지 않고");
    expect(rationale).not.toContain("미래 데이터 참조 방지 증거를 확인하세요");
    expect(nextAction).toContain("월별 위험 집중도 결과를 확인하세요");
    expect(nextAction).not.toContain("시장 국면별 표본 범위를 확인하세요");
    expect(report.recommendation).toMatchObject({
      status: "NO_RECOMMENDATION",
      candidateEvidenceRefs: [],
    });
  });

  it("uses persisted trial and summary counts and allowlisted rejection labels", () => {
    const report = buildReport();
    expect(report.experiments).toMatchObject({
      persistedTrialCount: 2,
      evaluatedCount: null,
      gatePassedCount: 0,
      unverifiedIdentityCount: 2,
      rejectedTrialCount: 1,
      searchGateCandidateCount: null,
    });
    expect(report.experiments.rejectionReasons).toEqual([
      { code: "MAX_MDD", labelKo: expect.any(String), count: 1 },
    ]);
    expect(JSON.stringify(report)).not.toContain("SECRET_INTERNAL_ENGINE_DETAIL");
  });

  it("projects evaluated rejected trials with allowlisted reasons and no internal identity", () => {
    const failedTrial: StrategySearchTrial = {
      jobId: "job-report-1",
      iteration: 0,
      searchSpaceId: "fvg",
      candidateId: "private-candidate-id",
      params: { fvg_lookback: 20 },
      paramsHash: "rejected-hash-1234",
      generatorType: "pattern",
      parentCandidateIds: [],
      score: 1,
      passed: false,
      failureReasons: [{ code: "MAX_MDD", message: "private engine explanation" }],
      windowResults: [{
        windowId: "train-a", symbol: "BTCUSDT", totalReturn: -0.03, mdd: -0.13,
        trades: 44, winRate: 0.47, profitFactor: 0.43,
      }],
      costStressResults: [{ passed: true }],
      jitterResults: [
        { sampleIndex: 0, paramsHash: "jitter-rejected-hash-1234-0", passed: true, score: 0.18 },
        { sampleIndex: 1, paramsHash: "jitter-rejected-hash-1234-1", passed: true, score: 0.2 },
      ],
      ...makePersistedJitterIdentity({
        paramsHash: "rejected-hash-1234",
        sampleCount: 2,
        minimumPassRate: 1,
        maximumScoreDropRatio: 0.35,
      }),
      durationMs: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const incompleteTrial: StrategySearchTrial = {
      ...failedTrial,
      iteration: 2,
      candidateId: "private-incomplete-candidate-id",
      paramsHash: "incomplete-evaluation-hash",
      failureReasons: [{ code: "EVALUATION_ERROR", message: "private evaluator error" }],
      windowResults: [],
    };
    const plan = {
      spaces: [{ id: "fvg", labelKo: "FVG", status: "completed", uniqueEvaluated: 1 }],
    } as unknown as Parameters<typeof buildAgentResearchReport>[0]["plan"];
    const report = buildReport({ plan }, {}, {}, false, [failedTrial, incompleteTrial]);
    const customer = projectCustomerResearchReport(report);

    expect(report.rejectedTrials).toMatchObject([{
      evidenceRef: "trial:job-report-1#0",
      attempt: 1,
      searchSpaceLabelKo: "FVG",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      rejectionReasonsKo: ["최대낙폭 조건 미통과", "파라미터 민감도 기준 미통과"],
      costStressStatus: "partial",
      parameterSensitivityStatus: "failed",
      parameterSensitivityEvidence: {
        sampleCount: 2,
        passedSampleCount: 2,
        minimumPassRate: 1,
        observedPassRate: 1,
        maximumAllowedDropRatio: 0.35,
        observedMaximumDropRatio: expect.closeTo(0.82, 8),
        dropBasisKo: "균형 종합 평가 점수",
      },
    }]);
    expect(customer.rejectedTrials).toMatchObject([{
      attempt: 1,
      searchSpaceLabelKo: "FVG",
      statusKo: "탐색 내부 기준 미통과",
      rejectionReasonsKo: ["최대낙폭 조건 미통과", "파라미터 민감도 기준 미통과"],
      searchChecks: { costStress: "partial", parameterSensitivity: "failed" },
      parameterSensitivityEvidence: {
        sampleCount: 2,
        passedSampleCount: 2,
        minimumPassRate: 1,
        observedPassRate: 1,
        maximumAllowedDropRatio: 0.35,
        observedMaximumDropRatio: expect.closeTo(0.82, 8),
        dropBasisKo: "균형 종합 평가 점수",
      },
    }]);
    expect(report.experiments).toMatchObject({
      persistedTrialCount: 2,
      rejectedTrialCount: 2,
      failedTrialCountWithoutCustomerReason: 1,
    });
    expect(report.rejectedTrials).toHaveLength(1);
    expect(customer.rejectedTrials).toHaveLength(1);
    expect(JSON.stringify(customer.rejectedTrials)).not.toContain("rejected-hash-1234");
    expect(JSON.stringify(customer.rejectedTrials)).not.toContain("private-candidate-id");
    expect(JSON.stringify(customer.rejectedTrials)).not.toContain("private engine explanation");
    const legacyTrials = [failedTrial, incompleteTrial].map((trial) => {
      const { searchSpaceId: _legacyMissingAttribution, ...legacyTrial } = trial;
      return legacyTrial as StrategySearchTrial;
    });
    const legacyReport = buildReport({ plan }, {}, {}, false, legacyTrials);
    expect(legacyReport.rejectedTrials[0]?.searchSpaceLabelKo).toBeNull();
    expect(projectCustomerResearchReport(legacyReport).rejectedTrials[0]?.searchSpaceLabelKo).toBeNull();
    expect(report.candidates).toHaveLength(0);
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
  });

  it("exposes unclassified failed attempts separately from customer rejection reasons", () => {
    const failedGeneration = {
      jobId: "job-report-1",
      iteration: 3,
      candidateId: "candidate-generation-failure",
      params: {},
      paramsHash: "invalid_3",
      generatorType: "random",
      parentCandidateIds: [],
      score: null,
      passed: false,
      failureReasons: [{ code: "GENERATION_ERROR", message: "private engine detail" }],
      windowResults: [],
      costStressResults: [],
      jitterResults: [],
      durationMs: 0,
      createdAt: "2026-01-01T00:00:30.000Z",
    } satisfies StrategySearchTrial;
    const report = buildReport({}, {}, {}, false, [failedGeneration]);
    const customer = projectCustomerResearchReport(report);

    expect(report.experiments.failedTrialCountWithoutCustomerReason).toBe(1);
    expect(report.experiments.rejectionReasons).toEqual([]);
    expect(customer.experiments).toMatchObject({
      rejectedTrialCount: 1,
      unclassifiedFailureCount: 1,
    });
    expect(JSON.stringify(customer)).not.toContain("GENERATION_ERROR");
    expect(JSON.stringify(customer)).not.toContain("private engine detail");
  });

  it("does not count visible cost-stress or parameter-sensitivity failures as unclassified", () => {
    const params = { ema_fast: 10 };
    const paramsHash = computeParamsHash(params);
    const robustnessFailure: StrategySearchTrial = {
      jobId: "job-report-1",
      iteration: 4,
      candidateId: "candidate-robustness-failure",
      params,
      paramsHash,
      generatorType: "random",
      parentCandidateIds: [],
      score: 0.1,
      passed: false,
      failureReasons: [{ code: "EVALUATION_FAILED_GATES", message: "private evaluator detail" }],
      windowResults: [{
        windowId: "train-a",
        symbol: "BTCUSDT",
        totalReturn: 0.01,
        mdd: -0.05,
        trades: 19,
      }],
      costStressResults: [{ scenarioId: "stress_1_5x", requiredForPass: true, passed: false }],
      jitterResults: [{ sampleIndex: 0, paramsHash: `jitter-${paramsHash}-0`, passed: false, score: 0.05 }],
      customerFailureReasonCodes: ["COST_STRESS_NOT_PASSED", "PARAMETER_JITTER_NOT_PASSED"],
      ...makePersistedJitterIdentity({
        paramsHash,
        sampleCount: 1,
        minimumPassRate: 1,
        maximumScoreDropRatio: 0.35,
      }),
      durationMs: 1,
      createdAt: "2026-01-01T00:00:30.000Z",
    };
    const report = buildReport({}, {}, { top10: [], representatives: [] }, false, [robustnessFailure]);
    const customer = projectCustomerResearchReport(report);

    expect(report.experiments.failedTrialCountWithoutCustomerReason).toBe(0);
    expect(report.experiments.rejectionReasons).toEqual(expect.arrayContaining([
      { code: "COST_STRESS_NOT_PASSED", labelKo: "비용 스트레스 기준 미통과", count: 1 },
      { code: "PARAMETER_JITTER_NOT_PASSED", labelKo: "파라미터 민감도 기준 미통과", count: 1 },
    ]));
    expect(customer.experiments.unclassifiedFailureCount).toBe(0);
    expect(customer.experiments.rejectionReasons).toEqual(expect.arrayContaining([
      { labelKo: "비용 스트레스 기준 미통과", count: 1 },
      { labelKo: "파라미터 민감도 기준 미통과", count: 1 },
    ]));
    expect(customer.rejectedTrials).toMatchObject([{
      attempt: 5,
      rejectionReasonsKo: ["비용 스트레스 기준 미통과", "파라미터 민감도 기준 미통과"],
      searchChecks: { costStress: "failed", parameterSensitivity: "failed" },
    }]);
    expect(JSON.stringify(customer)).not.toContain("private evaluator detail");
  });

  it("does not report an optional cost-stress scenario as a Search rejection cause", () => {
    const params = { ema_fast: 10 };
    const paramsHash = computeParamsHash(params);
    const optionalStressOnly: StrategySearchTrial = {
      jobId: "job-report-1",
      iteration: 5,
      candidateId: "candidate-optional-stress",
      params,
      paramsHash,
      generatorType: "random",
      parentCandidateIds: [],
      score: 0.1,
      passed: false,
      failureReasons: [],
      windowResults: [{
        windowId: "train-a",
        symbol: "BTCUSDT",
        totalReturn: 0.01,
        mdd: -0.05,
        trades: 19,
      }],
      costStressResults: [{ scenarioId: "optional_stress", requiredForPass: false, passed: false }],
      jitterResults: [],
      durationMs: 1,
      createdAt: "2026-01-01T00:00:30.000Z",
    };

    const report = buildReport({}, {}, { top10: [], representatives: [] }, false, [optionalStressOnly]);
    const customer = projectCustomerResearchReport(report);

    expect(report.experiments.rejectionReasons).not.toContainEqual(
      expect.objectContaining({ code: "COST_STRESS_NOT_PASSED" }),
    );
    expect(report.experiments.failedTrialCountWithoutCustomerReason).toBe(1);
    expect(customer.experiments.rejectionReasons).not.toContainEqual(
      expect.objectContaining({ labelKo: "비용 스트레스 기준 미통과" }),
    );
    expect(customer.rejectedTrials?.[0]?.rejectionReasonsKo).not.toContain("비용 스트레스 기준 미통과");
  });

  it("includes each candidate evidence reference once in the report provenance list", () => {
    const report = buildReport();
    for (const candidate of report.candidates) {
      expect(report.evidenceRefs.filter((ref) => ref === candidate.evidenceRef)).toHaveLength(1);
    }
  });

  it("binds report identity to persisted trial rejection evidence", () => {
    const original = buildReport();
    const changedRejection = buildReport({
      trials: [
        {
          jobId: "job-report-1", iteration: 1, candidateId: "c1", params: {}, paramsHash: "h1", generatorType: "random",
          parentCandidateIds: [], score: null, passed: false,
          failureReasons: [{ code: "MIN_TRADE_COUNT", message: "different internal detail" }],
          windowResults: [], costStressResults: [], jitterResults: [], durationMs: 1, createdAt: "2026-01-01T00:00:00.000Z",
        },
        {
          jobId: "job-report-1", iteration: 2, candidateId: "c2", params: {}, paramsHash: "candidate-hash-2", generatorType: "random",
          parentCandidateIds: [], score: 1, passed: true, failureReasons: [], windowResults: [],
          costStressResults: [{ passed: true }], jitterResults: [], durationMs: 2, createdAt: "2026-01-01T00:00:00.000Z",
          engineCostModel: "safe_execution_price_v1",
        },
      ] as StrategySearchTrial[],
    });

    expect(changedRejection.experiments.rejectionReasons).not.toEqual(original.experiments.rejectionReasons);
    expect(changedRejection.reportId).not.toBe(original.reportId);
    expect(buildReport().reportId).toBe(original.reportId);
  });

  it("labels unsupported validation as insufficient instead of implying OOS or walk-forward proof", () => {
    const report = buildReport();
    expect(report.validation).toMatchObject({
      status: "INSUFFICIENT_EVIDENCE",
      checks: {
        chronologicalTrainTestSplit: "not_proven",
        untouchedOutOfSample: "not_proven",
        walkForward: "not_proven",
        marketRegimeCoverage: "not_proven",
        tradeSampleSufficiency: "not_proven",
        lookAheadBias: "not_proven",
        riskConcentration: "not_proven",
      },
    });
    expect(report.validation.missingEvidenceKo.join(" ")).toContain("시간순 학습/검증 분리");
    expect(report.validation.missingEvidenceKo.join(" ")).toContain("시장 국면별 성과");
    expect(report.validation.missingEvidenceKo.join(" ")).toContain("룩어헤드 편향");
    expect(report.objective.userObjectiveKo).toBeNull();
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
    expect(report.recommendation.policyStatus).toBe("defined");
    expect(report.recommendation.policyVersion).toBe("research-review-pareto-v2");
    expect(report.recommendation.policyExplanationKo).toContain("다른 지표를 악화시키지 않는 후보");
    expect(report.recommendation.candidateEvidenceRefs).toEqual([]);
    expect(report.candidateReviewPolicy).toMatchObject({
      version: "candidate-review-v1",
      eligibleCandidateEvidenceRefs: [],
    });
    expect(report.candidateReviewPolicy.assessments[0]?.blockers).toContain("objective_missing");
    expect(report.candidateReviewPolicy.assessments[0]?.blockers).toContain("walk_forward_incomplete");
    expect(factsFromResearchReport(report).find((item) => item.labelKo === "후보 검토")?.value)
      .toContain("사용자 검토 후보 0개");
    expect(JSON.stringify(projectCustomerResearchReport(report))).not.toContain("candidate-hash-2");
    expect(projectCustomerResearchReport(report).recommendationPolicyKo).toBe(
      report.recommendation.policyExplanationKo,
    );
    expect(report.scope).toMatchObject({
      analysisStartUtc: "2024-01-01T00:00:00.000Z",
      analysisEndUtc: "2025-01-01T00:00:00.000Z",
      dataVersion: "data-v3",
    });
  });

  it.each([
    ["running source job", "running", "2026-01-01T00:01:00.000Z"],
    ["process-interrupted source job", "interrupted", "2026-01-01T00:01:00.000Z"],
    ["missing source finish time", "completed", null],
  ] as const)("blocks candidate review when the %s contradicts the completed summary", (_label, status, finishedAt) => {
    const report = buildReport({
      job: {
        id: "job-report-1",
        status,
        createdAt: "2026-01-01T00:00:00.000Z",
        finishedAt,
        analysisStartUtc: "2024-01-01T00:00:00.000Z",
        analysisEndUtc: "2025-01-01T00:00:00.000Z",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        searchVersion: "search-v1",
        config: { evaluationWindowIds: ["train-a"], evaluationWindows: [{ id: "train-a" }], dataVersion: "data-v3" },
      } as unknown as Parameters<typeof buildAgentResearchReport>[0]["job"],
    });

    expect(report.candidateReviewPolicy.assessments[0]?.eligibleForUserReview).toBe(false);
    expect(report.candidateReviewPolicy.assessments[0]?.blockers).toContain("search_incomplete");
  });

  it("keeps a persisted interrupted Search partial when its stale plan reason says deadline reached", () => {
    const status = "interrupted";
    const outcome = resolveResearchOutcome({
      status,
      completionReason: "DEADLINE_REACHED",
      preservedResultCount: 3,
    });
    const report = buildReport(
      {
        job: {
          id: "job-report-1",
          status,
          createdAt: "2026-01-01T00:00:00.000Z",
          finishedAt: "2026-01-01T00:01:00.000Z",
          analysisStartUtc: "2024-01-01T00:00:00.000Z",
          analysisEndUtc: "2025-01-01T00:00:00.000Z",
          symbols: ["BTCUSDT"],
          timeframe: "15m",
          searchVersion: "search-v1",
          config: { evaluationWindowIds: ["train-a"], evaluationWindows: [{ id: "train-a" }], dataVersion: "data-v3" },
        } as unknown as Parameters<typeof buildAgentResearchReport>[0]["job"],
      },
      {},
      { status, outcome },
    );

    expect(report.outcome).toMatchObject({
      id: "partial_results",
      isPresentedAsCompleted: false,
      detailKo: expect.stringContaining("프로세스 중단"),
    });
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
    expect(report.candidateReviewPolicy.assessments[0]?.blockers).toContain("search_incomplete");
  });

  it("surfaces unreadable Walk-Forward storage without upgrading validation", () => {
    const report = buildReport({
      walkForwardUnavailableReasonKo:
        "저장된 워크포워드 기록을 무결하게 읽지 못했습니다.",
    });

    expect(report.validation.status).toBe("INSUFFICIENT_EVIDENCE");
    expect(report.validation.checks.walkForward).toBe("not_proven");
    expect(report.validation.missingEvidenceKo).toContain(
      "저장된 워크포워드 기록을 무결하게 읽지 못했습니다.",
    );
    expect(report.recommendation).toMatchObject({
      status: "NO_RECOMMENDATION",
      candidateEvidenceRefs: [],
    });
    expect(report.recommendation.nextActionKo).toContain("기록 무결성");
  });

  it("keeps search-qualified candidates for independent validation but never labels them recommendations", () => {
    const candidateParamsHash = computeParamsHash({});
    const report = buildReport({
      summary: {
        jobId: "job-report-1",
        status: "completed",
        outcome: { id: "completed", isPresentedAsCompleted: true, detailKo: "탐색 완료" },
        counts: { evaluatedStrategies: 1, stageFinalRecommendable: 1 },
        top10: [{
          iteration: 2,
          candidateId: "c2",
          paramsHash: candidateParamsHash,
          sourceResearchJobId: "job-report-1",
          displayAlias: "후보 2",
          symbol: "BTCUSDT",
          timeframe: "15m",
          finalRecommendable: true,
          netReturn: 0.12,
          maxDrawdown: 0.08,
          tradeCount: 23,
          winRate: 0.59,
          profitFactor: 1.4,
          totalCost: 0.01,
          stressPassed: true,
          jitterPassed: true,
        }],
        selectionSummary: { whyTopSelected: ["탐색 내부 게이트 통과"], nextActions: ["일반 백테스트"] },
        provenanceNote: "실제 저장된 탐색 결과 기준",
      } as never,
    }, {}, {}, false, [{
      jobId: "job-report-1",
      iteration: 2,
      candidateId: "c2",
      params: {},
      paramsHash: candidateParamsHash,
      generatorType: "random",
      parentCandidateIds: [],
      score: 1,
      passed: true,
      failureReasons: [],
      windowResults: [{
        windowId: "train-a",
        symbol: "BTCUSDT",
        totalReturn: 0.12,
        mdd: 0.08,
        trades: 23,
        winRate: 0.59,
        profitFactor: 1.4,
        totalCost: 0.01,
      }],
      costStressResults: [{ passed: true }],
      jitterResults: [{ sampleIndex: 0, paramsHash: `jitter-${candidateParamsHash}-0`, passed: true, score: 1 }],
      durationMs: 1,
      createdAt: "2026-01-01T00:01:00.000Z",
      ...makePersistedJitterIdentity({
        paramsHash: candidateParamsHash,
        sampleCount: 1,
        minimumPassRate: 1,
        maximumScoreDropRatio: 0.35,
      }),
    } as StrategySearchTrial]);

    expect(report.candidates[0]?.status).toBe("search_gate_qualified");
    expect(report.recommendation).toMatchObject({
      status: "NO_RECOMMENDATION",
      candidateEvidenceRefs: [],
      validationCandidateEvidenceRefs: ["trial:job-report-1#2"],
    });
    const customerView = projectCustomerResearchReport(report);
    const validationEligibleRank = report.candidates.find(
      (candidate) => candidate.evidenceRef === "trial:job-report-1#2",
    )?.rank;
    expect(validationEligibleRank).toEqual(expect.any(Number));
    expect(customerView.heldOutValidation.eligibleCandidateRanks).toEqual([validationEligibleRank]);
    expect(JSON.stringify(customerView)).not.toContain("trial:job-report-1#2");
    expect(report.recommendation.nextActionKo).toContain("독립된 미사용 표본");
  });

  it("keeps persisted Search gate success separate from a failed cost-stress check", () => {
    const candidateParamsHash = computeParamsHash({});
    const report = buildReport(
      {},
      {
        paramsHash: candidateParamsHash,
        finalRecommendable: false,
        stressPassed: false,
        jitterPassed: true,
      },
      {},
      false,
      [{
        jobId: "job-report-1",
        iteration: 2,
        candidateId: "c2",
        params: {},
        paramsHash: candidateParamsHash,
        generatorType: "random",
        parentCandidateIds: [],
        score: 1,
        passed: true,
        failureReasons: [],
        windowResults: [{
          windowId: "train-a",
          symbol: "BTCUSDT",
          totalReturn: 0.12,
          mdd: 0.08,
          trades: 23,
          winRate: 0.59,
          profitFactor: 1.4,
          totalCost: 0.01,
        }],
        costStressResults: [{ passed: false }],
        jitterResults: [{ sampleIndex: 0, paramsHash: `jitter-${candidateParamsHash}-0`, passed: true, score: 1 }],
        durationMs: 1,
        createdAt: "2026-01-01T00:01:00.000Z",
        ...makePersistedJitterIdentity({
          paramsHash: candidateParamsHash,
          sampleCount: 1,
          minimumPassRate: 1,
          maximumScoreDropRatio: 0.35,
        }),
      } as StrategySearchTrial],
    );

    expect(report.candidates[0]).toMatchObject({
      status: "search_gate_qualified",
      stressPassed: false,
      reviewEligibility: false,
      reviewBlockers: expect.arrayContaining(["cost_stress_not_passed"]),
    });
    expect(report.candidates[0]?.reviewBlockers).not.toContain("search_gate_not_passed");
    expect(projectCustomerResearchReport(report).candidates[0]).toMatchObject({
      statusKo: "탐색 내부 게이트 통과",
      reviewEligibilityKo: "사용자 검토 기준 미충족",
      reviewBlockersKo: expect.arrayContaining(["후보별 비용 스트레스 통과 증거가 없습니다."]),
    });
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
  });

  it("does not trust a summary final-recommendable flag that conflicts with persisted trial eligibility", () => {
    const report = buildReport(
      {},
      {
        finalRecommendable: true,
        netReturn: -0.1,
        maxDrawdown: 0.4,
        tradeCount: 23,
        profitFactor: 0.8,
        winRate: 0.3,
        totalCost: 0.01,
        stressPassed: true,
        jitterPassed: null,
      },
      { counts: { evaluatedStrategies: 1, stageFinalRecommendable: 1 } },
      false,
      [{
        jobId: "job-report-1",
        iteration: 2,
        candidateId: "c2",
        params: {},
        paramsHash: "candidate-hash-2",
        generatorType: "random",
        parentCandidateIds: [],
        score: 1,
        passed: true,
        failureReasons: [],
        windowResults: [{
          windowId: "train-a",
          symbol: "BTCUSDT",
          totalReturn: -0.1,
          mdd: 0.4,
          trades: 23,
          winRate: 0.3,
          profitFactor: 0.8,
          totalCost: 0.01,
        }],
        costStressResults: [{ passed: true }],
        jitterResults: [],
        durationMs: 2,
        createdAt: "2026-01-01T00:00:00.000Z",
        engineCostModel: "safe_execution_price_v1",
      } as StrategySearchTrial],
    );

    expect(report.candidates).toEqual([]);
    expect(report.experiments.searchGateCandidateCount).toBeNull();
    expect(report.recommendation.validationCandidateEvidenceRefs).toEqual([]);
    expect(report.validation.missingEvidenceKo.join(" ")).toContain(
      "최종 적격 판정이 저장 실험의 지표·검증 증거와 일치하지 않아 제외했습니다",
    );
  });

  it("projects a candidate search-space label only from its persisted trial and declared plan", () => {
    const plan = {
      spaces: [{ id: "order_block", labelKo: "오더블럭 패턴", status: "completed", uniqueEvaluated: 1 }],
    } as unknown as Parameters<typeof buildAgentResearchReport>[0]["plan"];
    const trial = {
      jobId: "job-report-1",
      iteration: 2,
      candidateId: "c2",
      paramsHash: "candidate-hash-2",
      searchSpaceId: "order_block",
    } as StrategySearchTrial;
    const attributedReport = buildReport({ plan }, {}, {}, false, [trial]);

    expect(attributedReport.candidates[0]?.searchSpaceLabelKo).toBe("오더블럭");
    expect(projectCustomerResearchReport(attributedReport).candidates[0]?.searchSpaceLabelKo)
      .toBe("오더블럭");

    const undeclaredReport = buildReport(
      { plan },
      {},
      {},
      false,
      [{ ...trial, searchSpaceId: "not_in_plan" }],
    );
    expect(undeclaredReport.candidates[0]?.searchSpaceLabelKo).toBeNull();
    expect(projectCustomerResearchReport(undeclaredReport).candidates[0]?.searchSpaceLabelKo)
      .toBeNull();
  });

  it("does not project a saved Backtest under a candidate with a different parameter identity", () => {
    const linkedBacktest = {
      runId: "run-candidate-mismatch",
      strategyId: "strategy-candidate-mismatch",
      iteration: 2,
      paramsHash: "different-candidate-params-hash",
      createdAt: "2026-01-02T00:00:00.000Z",
      status: "completed",
      totalReturn: 0.12,
      mdd: 0.08,
      tradeCount: 23,
      profitFactor: 1.4,
      totalCostUsdt: 2,
      dataSource: "binance" as const,
      feeRate: 0.001,
      slippageRate: 0.001,
    };
    const report = buildReport({ linkedBacktests: [linkedBacktest] });

    expect(report.candidates[0]).toMatchObject({
      iteration: 2,
      paramsHash: "candidate-hash-2",
    });
    expect(report.linkedBacktests).toContainEqual(linkedBacktest);
    expect(projectCustomerResearchReport(report).linkedBacktests).toEqual([]);
  });

  it("does not link summary candidate metrics to a different persisted trial hash", () => {
    const report = buildReport({
      trials: [{
        jobId: "job-report-1",
        iteration: 2,
        candidateId: "different-candidate",
        params: {},
        paramsHash: "different-hash",
        generatorType: "random",
        parentCandidateIds: [],
        score: 1,
        passed: true,
        failureReasons: [],
        windowResults: [{
          windowId: "train-a",
          symbol: "BTCUSDT",
          totalReturn: 0.12,
          mdd: 0.08,
          trades: 23,
          winRate: 0.59,
          profitFactor: 1.4,
          totalCost: 0.01,
        }],
        costStressResults: [],
        jitterResults: [],
        durationMs: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
      }],
    });

    expect(report.candidates).toEqual([]);
    expect(report.experiments.searchGateCandidateCount).toBeNull();
    expect(report.validation.missingEvidenceKo.join(" ")).toContain(
      "결과 요약 후보를 저장 실험과 정확히 연결하지 못했습니다",
    );
    expect(report.recommendation).toMatchObject({
      status: "NO_RECOMMENDATION",
      candidateEvidenceRefs: [],
      validationCandidateEvidenceRefs: [],
    });
  });

  it("excludes candidate metrics when the summary disagrees with its linked trial", () => {
    const report = buildReport({
      summary: {
        jobId: "job-report-1",
        status: "completed",
        outcome: { id: "completed", isPresentedAsCompleted: true, detailKo: "탐색 완료" },
        counts: { evaluatedStrategies: 1, stageFinalRecommendable: 0 },
        top10: [{
          iteration: 2,
          candidateId: "c2",
          paramsHash: "candidate-hash-2",
          sourceResearchJobId: "job-report-1",
          displayAlias: "후보 2",
          symbol: "BTCUSDT",
          timeframe: "15m",
          finalRecommendable: false,
          netReturn: 0.99,
          maxDrawdown: 0.08,
          tradeCount: 23,
          profitFactor: 1.4,
          winRate: 0.59,
          totalCost: 0.01,
          stressPassed: true,
          jitterPassed: null,
        }],
        selectionSummary: { whyTopSelected: [], nextActions: [] },
        provenanceNote: "fixture",
      } as never,
    });

    expect(report.candidates).toEqual([]);
    expect(report.experiments.searchGateCandidateCount).toBeNull();
    expect(report.validation.missingEvidenceKo.join(" ")).toContain(
      "결과 요약 후보 성과 값이 저장 실험과 일치하지 않아 제외했습니다",
    );
    expect(report.recommendation).toMatchObject({
      status: "NO_RECOMMENDATION",
      candidateEvidenceRefs: [],
      validationCandidateEvidenceRefs: [],
    });
  });

  it("excludes foreign and duplicate trial identities from report aggregates", () => {
    const base = buildReport();

    const report = buildReport({
      trials: [
        {
          jobId: "another-job",
          iteration: 2,
          candidateId: "c2",
          params: {},
          paramsHash: "candidate-hash-2",
          generatorType: "random",
          parentCandidateIds: [],
          score: 1,
          passed: true,
          failureReasons: [],
          windowResults: [{ windowId: "train-a", symbol: "BTCUSDT", totalReturn: 0.12, mdd: 0.08, trades: 23 }],
          costStressResults: [],
          jitterResults: [],
          durationMs: 1,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
        {
          jobId: "job-report-1",
          iteration: 2,
          candidateId: "c2",
          params: {},
          paramsHash: "candidate-hash-2",
          generatorType: "random",
          parentCandidateIds: [],
          score: 1,
          passed: true,
          failureReasons: [],
          windowResults: [{ windowId: "train-a", symbol: "BTCUSDT", totalReturn: 0.12, mdd: 0.08, trades: 23, winRate: 0.59, profitFactor: 1.4, totalCost: 0.01 }],
          costStressResults: [{ passed: true }],
          jitterResults: [],
          durationMs: 1,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
        {
          jobId: "job-report-1",
          iteration: 2,
          candidateId: "c2-duplicate",
          params: {},
          paramsHash: "duplicate-hash",
          generatorType: "random",
          parentCandidateIds: [],
          score: 1,
          passed: true,
          failureReasons: [],
          windowResults: [],
          costStressResults: [],
          jitterResults: [],
          durationMs: 1,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ] as StrategySearchTrial[],
    });

    expect(report.experiments.persistedTrialCount).toBe(0);
    expect(report.experiments.evaluatedCount).toBe(0);
    expect(report.experiments.gatePassedCount).toBe(0);
    expect(report.experiments.rejectedTrialCount).toBe(0);
    expect(report.experiments.searchGateCandidateCount).toBeNull();
    expect(report.candidates).toEqual([]);
    expect(report.validation.missingEvidenceKo.join(" ")).toContain(
      "저장 실험의 작업 ID 또는 반복 번호가 보고서와 일치하지 않거나 중복되어 집계에서 제외했습니다",
    );
    expect(base.experiments.persistedTrialCount).toBe(2);
  });

  it("does not link a same-iteration and same-hash trial owned by a different Search job", () => {
    const report = buildReport({
      trials: [{
        jobId: "another-search-job",
        iteration: 2,
        candidateId: "c2",
        params: {},
        paramsHash: "candidate-hash-2",
        generatorType: "random",
        parentCandidateIds: [],
        score: 1,
        passed: true,
        failureReasons: [],
        windowResults: [],
        costStressResults: [],
        jitterResults: [],
        durationMs: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
      }],
    });

    expect(report.candidates).toEqual([]);
    expect(report.validation.missingEvidenceKo.join(" ")).toContain(
      "결과 요약 후보를 저장 실험과 정확히 연결하지 못했습니다",
    );
    expect(report.recommendation.validationCandidateEvidenceRefs).toEqual([]);
  });

  it("does not trust summary outcome or counts when the summary belongs to another job", () => {
    const report = buildReport({}, {}, { jobId: "different-job" });

    expect(report.outcome).toMatchObject({
      id: "failed",
      isPresentedAsCompleted: false,
      detailKo: "저장된 결과 요약을 현재 탐색과 연결할 수 없습니다.",
    });
    expect(report.experiments.evaluatedCount).toBeNull();
    expect(report.experiments.searchGateCandidateCount).toBeNull();
    expect(report.validation.missingEvidenceKo.join(" ")).toContain(
      "결과 요약이 현재 탐색과 연결되지 않아 요약 상태와 후보 수를 사용하지 않았습니다",
    );
  });

  it("keeps a failed Search visibly failed and blocks candidate review despite preserved trials", () => {
    const report = buildReport(
      {
        job: {
          id: "job-report-1",
          status: "failed",
          createdAt: "2026-01-01T00:00:00.000Z",
          finishedAt: "2026-01-01T00:01:00.000Z",
          analysisStartUtc: "2024-01-01T00:00:00.000Z",
          analysisEndUtc: "2025-01-01T00:00:00.000Z",
          symbols: ["BTCUSDT"],
          timeframe: "15m",
          searchVersion: "search-v1",
          config: { evaluationWindowIds: ["train-a"], evaluationWindows: [{ id: "train-a" }], dataVersion: "data-v3" },
        } as unknown as Parameters<typeof buildAgentResearchReport>[0]["job"],
      },
      {},
      {
        status: "failed",
        outcome: {
          id: "failed",
          titleKo: "실패",
          detailKo: "탐색이 실패했으며 사용할 합격 결과가 없습니다.",
          usable: false,
          isPresentedAsCompleted: false,
        },
      },
    );

    expect(report.outcome).toMatchObject({ id: "failed", usable: false, isPresentedAsCompleted: false });
    expect(projectCustomerResearchReport(report).outcomeKo).toContain("실패");
    expect(report.experiments.persistedTrialCount).toBeGreaterThan(0);
    expect(report.candidates.length).toBeGreaterThan(0);
    expect(report.candidates.every((candidate) => candidate.reviewEligibility === false)).toBe(true);
    expect(report.candidateReviewPolicy.eligibleCandidateEvidenceRefs).toEqual([]);
  });

  it("does not present a completed summary as final when the current Search state differs", () => {
    const report = buildReport({
      job: {
        id: "job-report-1",
        status: "interrupted",
        createdAt: "2026-01-01T00:00:00.000Z",
        finishedAt: "2026-01-01T00:01:00.000Z",
        analysisStartUtc: "2024-01-01T00:00:00.000Z",
        analysisEndUtc: "2025-01-01T00:00:00.000Z",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        searchVersion: "search-v1",
        config: { evaluationWindowIds: ["train-a"], evaluationWindows: [{ id: "train-a" }], dataVersion: "data-v3" },
      } as unknown as Parameters<typeof buildAgentResearchReport>[0]["job"],
    });

    expect(report.outcome).toMatchObject({
      id: "failed",
      usable: false,
      isPresentedAsCompleted: false,
    });
    expect(report.outcome.detailKo).toContain("상태가 일치하지 않아");
    expect(report.experiments.searchGateCandidateCount).toBeNull();
    expect(report.candidateReviewPolicy.eligibleCandidateEvidenceRefs).toEqual([]);
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
  });

  it.each([
    ["interrupted", "프로세스 중단"],
    ["cancelled", "사용자가 탐색을 중지했습니다"],
  ] as const)("keeps a %s Search visibly incomplete and blocks review of preserved partial trials", (status, label) => {
    const report = buildReport(
      {
        job: {
          id: "job-report-1",
          status,
          createdAt: "2026-01-01T00:00:00.000Z",
          finishedAt: "2026-01-01T00:01:00.000Z",
          analysisStartUtc: "2024-01-01T00:00:00.000Z",
          analysisEndUtc: "2025-01-01T00:00:00.000Z",
          symbols: ["BTCUSDT"],
          timeframe: "15m",
          searchVersion: "search-v1",
          config: { evaluationWindowIds: ["train-a"], evaluationWindows: [{ id: "train-a" }], dataVersion: "data-v3" },
        } as unknown as Parameters<typeof buildAgentResearchReport>[0]["job"],
      },
      { finalRecommendable: false },
      {
        status,
        outcome: resolveResearchOutcome({ status, preservedResultCount: 1 }),
      },
    );

    expect(report.outcome).toMatchObject({
      id: status === "interrupted" ? "partial_results" : "user_stopped",
      usable: true,
      isPresentedAsCompleted: false,
    });
    expect(projectCustomerResearchReport(report).outcomeKo).toContain(label);
    expect(report.experiments.persistedTrialCount).toBeGreaterThan(0);
    expect(report.candidates.length).toBeGreaterThan(0);
    expect(report.candidates.every((candidate) => candidate.reviewEligibility === false)).toBe(true);
    expect(report.candidateReviewPolicy.eligibleCandidateEvidenceRefs).toEqual([]);
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
    expect(report.recommendation.nextActionKo).toContain("탐색 결과가 최종 상태가 아닙니다");
  });

  it.each([
    ["candidate ID", { candidateId: "another-candidate" }],
    ["source Search job", { sourceResearchJobId: "another-search-job" }],
  ])("does not link a summary candidate with a mismatched %s", (_label, cardOverrides) => {
    const report = buildReport({}, cardOverrides);

    expect(report.candidates).toEqual([]);
    expect(report.validation.missingEvidenceKo.join(" ")).toContain(
      "결과 요약 후보를 저장 실험과 정확히 연결하지 못했습니다",
    );
    expect(report.recommendation.validationCandidateEvidenceRefs).toEqual([]);
  });

  it("does not link candidates when the report summary belongs to another Search job", () => {
    const report = buildReport({}, {}, { jobId: "another-search-job" });

    expect(report.candidates).toEqual([]);
    expect(report.validation.missingEvidenceKo.join(" ")).toContain(
      "결과 요약 후보를 저장 실험과 정확히 연결하지 못했습니다",
    );
    expect(report.recommendation.validationCandidateEvidenceRefs).toEqual([]);
  });

  it("uses the explicit objective persisted on the plan instead of inferring it", () => {
    const objective = "낮은 낙폭과 거래비용을 우선해 BTC 15분봉을 조사해 주세요.";
    const report = buildReport({
      plan: { searchName: "agent-search", researchObjectiveKo: objective } as never,
    });
    expect(report.objective.userObjectiveKo).toBe(objective);
    expect(report.objective.unavailableReasonKo).toBe("");
    expect(report.candidateReviewPolicy.assessments[0]?.blockers)
      .toContain("objective_constraints_unverified");
    expect(factsFromResearchReport(report).find((item) => item.labelKo === "목표 기록")?.value)
      .toBe(objective);
  });

  it("preserves actual linked Backtest references and scan-cap evidence", () => {
    const report = buildReport({
      linkedBacktests: [{
        runId: "run-actual-1", strategyId: "strategy-2", iteration: 2,
        createdAt: "2026-01-02T00:00:00.000Z", status: "completed", totalReturn: 0.1,
        mdd: 0.05, tradeCount: 18, profitFactor: 1.3, totalCostUsdt: 10.5, dataSource: "binance", feeRate: 0.001,
        slippageRate: 0.0005, dataVersion: "binance-v1", engineVersion: "engine-v2",
      }],
      backtestScanLimitReached: true,
    });
    expect(report.linkedBacktests[0]?.runId).toBe("run-actual-1");
    expect(report.evidenceRefs).toContain("backtest:run-actual-1");
    expect(report.backtestScan).toEqual({ limit: 100, limitReached: true });
    expect(report.limitationsKo.join(" ")).toContain("최근 100개");
  });

  it("reports the exact captured candle snapshot evidence without upgrading financial validation", () => {
    const report = buildReport({
      dataEvidenceAttempts: [{
        schemaVersion: 1,
        jobId: "job-report-1",
        attemptId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        source: "binance_historical",
        dataVersion: "data-v3",
        startedAt: "2026-01-01T00:00:01.000Z",
        updatedAt: "2026-01-01T00:00:02.000Z",
        status: "captured",
        windows: [{
          symbol: "BTCUSDT",
          timeframe: "15m",
          windowId: "train-a",
          requestedFromUtc: "2024-01-01T00:00:00.000Z",
          requestedToUtc: "2025-01-01T00:00:00.000Z",
          actualFirstCandleUtc: "2024-01-01T00:00:00.000Z",
          actualLastCandleUtc: "2024-12-31T23:45:00.000Z",
          candleCount: 35040,
          candleSha256: "a".repeat(64),
          pagesFetched: 24,
          expectedBars: 35040,
          paginationTerminatedBy: "range_end",
        }],
      }],
    });

    expect(report.dataEvidence.status).toBe("captured");
    expect(report.dataEvidence.attempts[0]?.windows[0]).toMatchObject({
      candleCount: 35040,
      candleSha256: "a".repeat(64),
      pagesFetched: 24,
    });
    expect(report.validation.checks.inputDataSnapshot).toBe("captured");
    expect(projectCustomerResearchReport(report).validation.checks).toContainEqual({
      labelKo: "입력 데이터 스냅샷",
      statusKo: "데이터 확보",
    });
    const customerDataEvidence = projectCustomerResearchReport(report).dataEvidence;
    expect(customerDataEvidence).toEqual({
      status: "captured",
      sourceLabelKo: "Binance 과거 데이터",
      windows: [{
        symbol: "BTCUSDT",
        timeframe: "15m",
        windowNumber: 1,
        requestedFromUtc: "2024-01-01T00:00:00.000Z",
        requestedToUtc: "2025-01-01T00:00:00.000Z",
        actualFirstCandleUtc: "2024-01-01T00:00:00.000Z",
        actualLastCandleUtc: "2024-12-31T23:45:00.000Z",
        candleCount: 35040,
      }],
    });
    expect(JSON.stringify(customerDataEvidence)).not.toContain("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    expect(JSON.stringify(customerDataEvidence)).not.toContain("a".repeat(64));
    expect(report.validation.status).toBe("INSUFFICIENT_EVIDENCE");
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
    expect(factsFromResearchReport(report).find((item) => item.labelKo === "입력 캔들 증거")?.value)
      .toContain("실행 입력 스냅샷 1개 창 기록 · Binance 과거 데이터");
  });

  it("does not let filesystem attempt ordering hide a complete input snapshot", () => {
    const captured = {
      schemaVersion: 1 as const,
      jobId: "job-report-1",
      attemptId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      source: "binance_historical" as const,
      dataVersion: "data-v3",
      startedAt: "2026-01-01T00:00:01.000Z",
      updatedAt: "2026-01-01T00:00:02.000Z",
      status: "captured" as const,
      windows: [{
        symbol: "BTCUSDT",
        timeframe: "15m",
        windowId: "train-a",
        requestedFromUtc: "2024-01-01T00:00:00.000Z",
        requestedToUtc: "2025-01-01T00:00:00.000Z",
        actualFirstCandleUtc: "2024-01-01T00:00:00.000Z",
        actualLastCandleUtc: "2024-12-31T23:45:00.000Z",
        candleCount: 35040,
        candleSha256: "a".repeat(64),
        pagesFetched: 24,
        expectedBars: 35040,
        paginationTerminatedBy: "range_end",
      }],
    };
    const laterPartial = {
      ...captured,
      attemptId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      status: "partial" as const,
      windows: [],
    };

    const report = buildReport({ dataEvidenceAttempts: [captured, laterPartial] });

    expect(report.dataEvidence.status).toBe("captured");
    expect(report.validation.checks.inputDataSnapshot).toBe("captured");
    expect(factsFromResearchReport(report).find((item) => item.labelKo === "입력 캔들 증거")?.value)
      .toBe("실행 입력 스냅샷 1개 창 기록 · Binance 과거 데이터");
  });

  it("does not treat a captured label with duplicate or unexpected windows as a complete snapshot", () => {
    const report = buildReport({
      dataEvidenceAttempts: [{
        schemaVersion: 1,
        jobId: "job-report-1",
        attemptId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        source: "binance_historical",
        dataVersion: "data-v3",
        startedAt: "2026-01-01T00:00:01.000Z",
        updatedAt: "2026-01-01T00:00:02.000Z",
        status: "captured",
        windows: [{
          symbol: "BTCUSDT",
          timeframe: "15m",
          windowId: "unexpected-window",
          requestedFromUtc: "2024-01-01T00:00:00.000Z",
          requestedToUtc: "2025-01-01T00:00:00.000Z",
          actualFirstCandleUtc: "2024-01-01T00:00:00.000Z",
          actualLastCandleUtc: "2024-12-31T23:45:00.000Z",
          candleCount: 35040,
          candleSha256: "a".repeat(64),
          pagesFetched: 24,
          expectedBars: 35040,
          paginationTerminatedBy: "range_end",
        }],
      }],
    });

    expect(report.dataEvidence.status).toBe("partial");
    expect(report.validation.checks.inputDataSnapshot).toBe("partial");
  });

  it("projects an owner-linked held-out result without upgrading recommendation or full validation", () => {
    const report = buildReport();
    const fixture = heldOutProjectionFixture();
    const projected = projectAgentHeldOutValidation({
      jobId: "job-report-1",
      jobOwnerUserId: "owner-1",
      searchFinishedAt: fixture.job.finishedAt,
      ...fixture,
    });
    const withHeldOut = buildReport({ heldOutValidation: projected });

    expect(withHeldOut.heldOutValidation).toMatchObject({
      status: "insufficient_evidence",
      recommendationEligible: false,
      chronologicalSplitProven: true,
      sampleSufficient: false,
      riskCriteriaPassed: false,
      minimumTradesPerSymbol: 30,
      failedCriteriaKo: [
        "독립 구간 · BTCUSDT: 최소 수익률 4.00% (기준 5.00%)",
        "독립 구간 · BTCUSDT: 최소 거래 수 9회 (기준 30회)",
      ],
      holdoutEvidence: [{ candleCount: 4, candleSha256: expect.any(String) }],
      evaluatedWindows: [{ totalReturn: 0.04, mdd: -0.08, tradeCount: 9 }],
    });
    expect(projectCustomerResearchReport(withHeldOut).heldOutValidation).toMatchObject({
      candidate: { name: "후보 2", symbol: "BTCUSDT", timeframe: "15m" },
      sampleSufficient: false,
      riskCriteriaPassed: false,
      minimumTradesPerSymbol: 30,
      failedCriteriaKo: expect.arrayContaining([
        "독립 구간 · BTCUSDT: 최소 수익률 4.00% (기준 5.00%)",
        "독립 구간 · BTCUSDT: 최소 거래 수 9회 (기준 30회)",
      ]),
    });
    expect(projectCustomerResearchReport(withHeldOut).candidates[0]?.statusKo)
      .toBe("독립 검증 평가 완료 · 표본 부족");
    expect(projectCustomerResearchReport(withHeldOut).candidates[0]?.statusKo)
      .not.toContain("독립 검증 전");
    expect(withHeldOut.validation.checks).toMatchObject({
      chronologicalTrainTestSplit: "passed",
      untouchedOutOfSample: "present",
      tradeSampleSufficiency: "failed",
      heldOutRiskCriteria: "failed",
      walkForward: "not_proven",
    });
    expect(withHeldOut.validation.status).toBe("INSUFFICIENT_EVIDENCE");
    expect(withHeldOut.recommendation.status).toBe("NO_RECOMMENDATION");
    expect(withHeldOut.candidateReviewPolicy.assessments[0]?.blockers).toContain("heldout_sample_not_sufficient");
    expect(withHeldOut.candidateReviewPolicy.assessments[0]?.blockers).toContain("heldout_frozen_gate_not_passed");
    expect(withHeldOut.candidateReviewPolicy.assessments[0]?.blockers).not.toContain("heldout_not_evaluated");
    expect(projectCustomerResearchReport(withHeldOut).validation.checks).toContainEqual({
      labelKo: "시간순 학습·검증 분리",
      statusKo: "통과",
    });
    expect(projectCustomerResearchReport(withHeldOut).validation.checks).toContainEqual({
      labelKo: "독립 구간 데이터",
      statusKo: "확보됨 · 통과 판정 아님",
    });
    expect(withHeldOut.recommendation.nextActionKo).toContain("거래 표본이 부족");
    expect(withHeldOut.recommendation.nextActionKo).toContain("이미 결과를 확인한 예약 구간은 파라미터 조정이나 재탐색에 재사용하지 마세요");
    expect(withHeldOut.recommendation.nextActionKo).toContain("새로 분리한 미사용 기간");
    expect(withHeldOut.recommendation.nextActionKo).toContain("추천과 Paper 준비를 보류");
    expect(factsFromResearchReport(withHeldOut).find((item) => item.labelKo === "예약 독립 구간")?.value)
      .toContain("추천 및 Paper/Live 승인 자격 아님");
    expect(factsFromResearchReport(withHeldOut).find((item) => item.labelKo.startsWith("예약 구간 결과"))?.value)
      .toContain("거래 9회");
    expect(withHeldOut.validation.missingEvidenceKo.join(" ")).not.toContain("시간순 학습/검증 분리");
  });

  it("labels captured and frozen held-out states as pending evaluation", () => {
    const base = buildReport();
    const candidate = base.candidates[0];
    if (!candidate) throw new Error("qualified candidate fixture missing");

    const cases = [
      ["data_captured", "독립 검증 데이터 확보 · 평가 전"],
      ["candidate_frozen", "독립 검증 후보 고정 · 평가 전"],
    ] as const;

    for (const [status, expectedStatusKo] of cases) {
      const report = {
        ...base,
        heldOutValidation: {
          ...base.heldOutValidation,
          status,
          candidate: {
            evidenceRef: candidate.evidenceRef,
            iteration: candidate.iteration,
            paramsHash: candidate.paramsHash,
          },
        },
      };

      expect(projectCustomerResearchReport(report).candidates[0]?.statusKo).toBe(expectedStatusKo);
      expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
    }
  });

  it("reports a previously exposed reserved interval as unavailable instead of inviting a futile retry", () => {
    const fixture = heldOutProjectionFixture();
    const projected = projectAgentHeldOutValidation({
      jobId: "job-report-1",
      jobOwnerUserId: "owner-1",
      searchFinishedAt: fixture.job.finishedAt,
      ...fixture,
      artifact: null,
      previouslyExposed: true,
    });
    const report = buildReport({ heldOutValidation: projected });

    expect(projected).toMatchObject({
      status: "unavailable",
      recommendationEligible: false,
      candidate: null,
      unavailableReasonKo: "예약된 독립 검증 구간은 같은 소유자의 이전 검증에서 이미 사용되어 재사용할 수 없습니다. 새 구간으로 다시 탐색해 주세요.",
    });
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
    expect(report.recommendation.nextActionKo).toContain("이전 검증에서 이미 사용");
    expect(report.recommendation.nextActionKo).toContain("새 구간으로 다시 탐색");
  });

  it("passes held-out Search criteria only when the exact frozen trial policy matches", () => {
    const fixture = heldOutProjectionFixture();
    const sourceWindow = fixture.artifact.evaluation!.windows[0]!;
    const artifact = {
      ...fixture.artifact,
      status: "evaluated" as const,
      sampleSufficient: true,
      minimumTradesPerSymbol: 30,
      evaluation: {
        ...fixture.artifact.evaluation!,
        windows: [{
          ...sourceWindow,
          tradeCount: 40,
          metrics: {
            ...sourceWindow.metrics,
            totalReturn: 0.08,
            mdd: -0.05,
            trades: 40,
          },
        }],
      },
    };
    const projected = projectAgentHeldOutValidation({
      jobId: "job-report-1",
      jobOwnerUserId: "owner-1",
      searchFinishedAt: fixture.job.finishedAt,
      ...fixture,
      artifact: artifact as never,
    });
    expect(projected.status).toBe("evaluated");
    expect(projected.riskCriteriaPassed).toBe(true);
    const withPassedHeldOut = buildReport({ heldOutValidation: projected });
    expect(projectCustomerResearchReport(withPassedHeldOut).candidates[0]?.statusKo)
      .toBe("독립 검증 기준 통과 · 전체 검토 전");
    expect(withPassedHeldOut.recommendation.status).toBe("NO_RECOMMENDATION");

    const tamperedPolicy = {
      ...fixture.executionProfile,
      passPolicy: { thresholds: { minTradeCount: 30, minTotalReturn: 0.01 } },
    };
    const unproven = projectAgentHeldOutValidation({
      jobId: "job-report-1",
      jobOwnerUserId: "owner-1",
      searchFinishedAt: fixture.job.finishedAt,
      ...fixture,
      executionProfile: tamperedPolicy as never,
      artifact: artifact as never,
    });
    expect(unproven.status).toBe("evaluated");
    expect(unproven.riskCriteriaPassed).toBeNull();
  });

  it.each([
    {
      riskCriteriaPassed: false,
      requiredCopy: ["통과하지 못했습니다", "재탐색하지 말고", "새로 분리한 미사용 구간"],
    },
    {
      riskCriteriaPassed: null,
      requiredCopy: ["증거를 확인하지 못했습니다", "통과로 간주"],
    },
    {
      riskCriteriaPassed: true,
      requiredCopy: ["기준은 통과했지만", "재탐색이나 파라미터 조정에 재사용하지 말고"],
    },
  ])("gives evidence-specific next steps for an evaluated held-out window ($riskCriteriaPassed)", ({
    riskCriteriaPassed,
    requiredCopy,
  }) => {
    const report = buildReport({
      heldOutValidation: {
        status: "evaluated",
        recommendationEligible: false,
        chronologicalSplitProven: true,
        reservation: null,
        candidate: null,
        sampleSufficient: true,
        riskCriteriaPassed,
        minimumTradesPerSymbol: 10,
        failedCriteriaKo: riskCriteriaPassed === false ? ["독립 구간 · BTCUSDT: 기준 미충족"] : [],
        holdoutEvidence: [],
        evaluatedWindows: [],
        unavailableReasonKo: null,
      },
    });

    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
    expect(report.recommendation.nextActionKo).toMatch(/추천.*Paper 준비/);
    for (const copy of requiredCopy) {
      expect(report.recommendation.nextActionKo).toContain(copy);
    }
  });

  it("does not prove a chronological split when captured training and holdout candles overlap", () => {
    const intervalMs = 15 * 60_000;
    const trainingStart = Date.UTC(2024, 0, 1);
    const fixture = heldOutProjectionFixture(trainingStart + 3 * intervalMs);
    const projected = projectAgentHeldOutValidation({
      jobId: "job-report-1",
      jobOwnerUserId: "owner-1",
      searchFinishedAt: fixture.job.finishedAt,
      ...fixture,
    });

    expect(projected.status).toBe("unavailable");
    expect(projected.chronologicalSplitProven).toBe(false);
    const report = buildReport({ heldOutValidation: projected });
    expect(report.validation.checks.chronologicalTrainTestSplit).toBe("not_proven");
    expect(report.validation.missingEvidenceKo.join(" ")).toContain("시간순 학습/검증 분리");
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
  });

  it("marks look-ahead bias checked only when every evaluated trial has a current evaluator proof", () => {
    const report = buildReport({}, {}, {}, true);

    expect(report.validation.checks.lookAheadBias).toBe("passed");
    expect(report.validation.missingEvidenceKo.join(" ")).not.toContain("룩어헤드 편향");
    expect(report.validation.status).toBe("INSUFFICIENT_EVIDENCE");
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
  });

  it("does not let one stale or mismatched evaluated trial inherit another trial's look-ahead proof", () => {
    const verifiedTrial: StrategySearchTrial = {
      jobId: "job-report-1", iteration: 1, candidateId: "verified", params: {}, paramsHash: "verified-hash",
      generatorType: "random", parentCandidateIds: [], score: 1, passed: true, failureReasons: [],
      windowResults: [{ windowId: "train-a", symbol: "BTCUSDT", totalReturn: 0.1, mdd: 0.05, trades: 10 }],
      costStressResults: [], jitterResults: [], durationMs: 1, createdAt: "2026-01-01T00:00:00.000Z",
      engineCostModel: "safe_execution_price_v1",
      lookAheadAudit: { version: "search_no_lookahead_v1", evaluator: "safe_v44", engineCostModel: "safe_execution_price_v1" },
    };
    const staleTrial: StrategySearchTrial = {
      ...verifiedTrial,
      iteration: 2,
      candidateId: "stale",
      paramsHash: "stale-hash",
      lookAheadAudit: { ...verifiedTrial.lookAheadAudit!, version: "old_audit_version" as never },
    };

    const report = buildReport({}, {}, {}, true, [verifiedTrial, staleTrial]);

    expect(report.validation.checks.lookAheadBias).toBe("not_proven");
    expect(report.validation.missingEvidenceKo.join(" ")).toContain("룩어헤드 편향");
  });

  it("rejects evaluator and job identity mismatches in look-ahead proof", () => {
    const mismatchedTrial: StrategySearchTrial = {
      jobId: "another-job", iteration: 2, candidateId: "mismatch", params: {}, paramsHash: "mismatch-hash",
      generatorType: "random", parentCandidateIds: [], score: 1, passed: true, failureReasons: [],
      windowResults: [{ windowId: "train-a", symbol: "BTCUSDT", totalReturn: 0.1, mdd: 0.05, trades: 10 }],
      costStressResults: [], jitterResults: [], durationMs: 1, createdAt: "2026-01-01T00:00:00.000Z",
      engineCostModel: "safe_execution_price_v1",
      lookAheadAudit: { version: "search_no_lookahead_v1", evaluator: "event_sequence", engineCostModel: "safe_execution_price_v1" },
    };

    expect(buildReport({}, {}, {}, true, [mismatchedTrial]).validation.checks.lookAheadBias).toBe("not_proven");
  });

  it("counts regime coverage only from exact persisted candle and candidate evidence", () => {
    const report = buildReport({}, {}, {}, false, null, true);
    const customerView = projectCustomerResearchReport(report);

    expect(report.validation.checks.marketRegimeCoverage).toBe("passed");
    expect(report.validation.marketRegimeEvidence.candidates[0]).toMatchObject({
      evidenceStatus: "verified",
      windows: [{
        windowId: "train-a",
        classifiedTradeCount: 60,
        regimes: expect.arrayContaining([
          expect.objectContaining({ key: "up_normal", tradeCount: 30, entryMonthCount: 3, netPnlUsdt: 120 }),
          expect.objectContaining({ key: "down_high", tradeCount: 30, entryMonthCount: 3, netPnlUsdt: -35 }),
        ]),
      }],
    });
    expect(customerView.validation.marketRegimeEvidence.sampleRuleKo).toContain("통계적 신뢰도");
    expect(report.validation.status).toBe("INSUFFICIENT_EVIDENCE");
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
  });

  it("does not pass regime or concentration screens when a candidate has evidence for only one configured window", () => {
    const multiWindowJob = {
        id: "job-report-1",
        status: "completed",
        createdAt: "2026-01-01T00:00:00.000Z",
        finishedAt: "2026-01-01T00:01:00.000Z",
        analysisStartUtc: "2024-01-01T00:00:00.000Z",
        analysisEndUtc: "2025-01-01T00:00:00.000Z",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        searchVersion: "search-v1",
        config: {
          evaluationWindowIds: ["train-a", "train-b"],
          evaluationWindows: [
            { id: "train-a", fromOpenTime: Date.UTC(2024, 0, 1), toOpenTime: Date.UTC(2025, 0, 1) },
            { id: "train-b", fromOpenTime: Date.UTC(2023, 0, 1), toOpenTime: Date.UTC(2024, 0, 1) },
          ],
          dataVersion: "data-v3",
        },
    } as never;
    const report = buildReport({ job: multiWindowJob }, {}, {}, false, null, true);

    expect(report.validation.checks.marketRegimeCoverage).toBe("not_proven");
    expect(report.validation.marketRegimeEvidence.candidates[0]).toMatchObject({
      evidenceStatus: "unavailable",
      expectedWindowCount: 2,
      verifiedWindowCount: 1,
    });
    expect(projectCustomerResearchReport(report).validation.marketRegimeEvidence.candidates[0])
      .toMatchObject({ expectedWindowCount: 2, verifiedWindowCount: 1 });

    const concentrationReport = buildReport(
      { job: multiWindowJob }, {}, {}, false, null, false, null, true,
    );
    expect(concentrationReport.validation.checks.riskConcentration).toBe("not_proven");
    expect(concentrationReport.validation.riskConcentrationEvidence.candidates[0]).toMatchObject({
      evidenceStatus: "unavailable",
      expectedWindowCount: 2,
      verifiedWindowCount: 1,
    });
    expect(projectCustomerResearchReport(concentrationReport).validation.riskConcentrationEvidence.candidates[0])
      .toMatchObject({ expectedWindowCount: 2, verifiedWindowCount: 1 });
  });

  it("keeps regime coverage unproven when the captured candle hash does not match", () => {
    const report = buildReport({}, {}, {}, false, null, true, "hash_mismatch");

    expect(report.validation.checks.marketRegimeCoverage).toBe("not_proven");
    expect(report.validation.marketRegimeEvidence.candidates[0]?.evidenceStatus).toBe("unavailable");
  });

  it.each([
    "candidate_mismatch",
    "context_hash_mismatch",
    "params_mismatch",
    "window_mismatch",
    "engine_mismatch",
    "protocol_mismatch",
  ] as const)("keeps regime coverage unproven for %s evidence", (variant) => {
    const report = buildReport({}, {}, {}, false, null, true, variant);

    expect(report.validation.checks.marketRegimeCoverage).toBe("not_proven");
    expect(report.validation.marketRegimeEvidence.candidates[0]?.evidenceStatus).toBe("unavailable");
  });

  it("reports verified regime data as insufficient when fixed sample floors are unmet", () => {
    const report = buildReport({}, {}, {}, false, null, true, "insufficient_sample");

    expect(report.validation.checks.marketRegimeCoverage).toBe("insufficient_evidence");
    expect(report.validation.missingEvidenceKo.join(" ")).toContain("국면당 거래 30회");
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
  });

  it("verifies monthly concentration from canonical Backtest rows without making the report recommendable", () => {
    const report = buildReport({}, {}, {}, false, null, false, null, true);
    const customerView = projectCustomerResearchReport(report);

    expect(report.validation.checks.riskConcentration).toBe("passed");
    expect(report.validation.riskConcentrationEvidence.candidates[0]).toMatchObject({
      evidenceStatus: "verified",
      windows: [{ activeMonthCount: 12, positiveMonthCount: 6, status: "within_screen" }],
    });
    expect(customerView.validation.riskConcentrationEvidence.ruleKo).toContain("활성 월 12개월");
    expect(customerView.validation.riskConcentrationEvidence.candidates[0]).not.toHaveProperty("evidenceRef");
    expect(report.validation.status).toBe("INSUFFICIENT_EVIDENCE");
    expect(report.recommendation.status).toBe("NO_RECOMMENDATION");
  });

  it.each(["hash_mismatch", "candidate_mismatch", "params_mismatch", "window_mismatch", "engine_mismatch", "month_outside_window"] as const)(
    "keeps risk concentration unproven for mismatched %s evidence",
    (variant) => {
      const report = buildReport({}, {}, {}, false, null, false, null, true, variant);
      expect(report.validation.checks.riskConcentration).toBe("not_proven");
      expect(report.validation.riskConcentrationEvidence.candidates[0]?.evidenceStatus).toBe("unavailable");
    },
  );

  it("reports concentrated and insufficient monthly samples conservatively", () => {
    const concentrated = buildReport({}, {}, {}, false, null, false, null, true, "concentrated");
    const insufficient = buildReport({}, {}, {}, false, null, false, null, true, "insufficient_sample");
    expect(concentrated.validation.checks.riskConcentration).toBe("failed");
    expect(insufficient.validation.checks.riskConcentration).toBe("insufficient_evidence");
    expect(concentrated.recommendation.status).toBe("NO_RECOMMENDATION");
    expect(insufficient.recommendation.status).toBe("NO_RECOMMENDATION");
  });

  it("hides held-out metrics when ownership or candidate linkage does not match", () => {
    const fixture = heldOutProjectionFixture();
    const projected = projectAgentHeldOutValidation({
      jobId: "job-report-1",
      jobOwnerUserId: "owner-1",
      searchFinishedAt: fixture.job.finishedAt,
      ...fixture,
      artifact: { ...fixture.artifact, ownerUserId: "another-owner" } as never,
    });

    expect(projected.status).toBe("unavailable");
    expect(projected.evaluatedWindows).toEqual([]);
    expect(JSON.stringify(projected)).not.toContain("0.04");
  });

  it("fails closed when a persisted evaluation does not cover the captured holdout snapshot", () => {
    const fixture = heldOutProjectionFixture();
    const projected = projectAgentHeldOutValidation({
      jobId: "job-report-1",
      jobOwnerUserId: "owner-1",
      searchFinishedAt: fixture.job.finishedAt,
      ...fixture,
      artifact: {
        ...fixture.artifact,
        evaluation: {
          ...fixture.artifact.evaluation,
          windows: fixture.artifact.evaluation!.windows.map((window) => ({
            ...window,
            processedCandleCount: window.processedCandleCount - 1,
          })),
        },
      } as never,
    });

    expect(projected.status).toBe("unavailable");
    expect(projected.evaluatedWindows).toEqual([]);
    expect(JSON.stringify(projected)).not.toContain("0.04");
  });

  it.each([5.5, Number.MAX_SAFE_INTEGER + 1])(
    "fails closed when persisted held-out trade count is invalid: %s",
    (trades) => {
      const fixture = heldOutProjectionFixture();
      const evaluation = fixture.artifact.evaluation!;
      const sampleSufficient = trades >= 30;
      const projected = projectAgentHeldOutValidation({
        jobId: "job-report-1",
        jobOwnerUserId: "owner-1",
        searchFinishedAt: fixture.job.finishedAt,
        ...fixture,
        artifact: {
          ...fixture.artifact,
          status: sampleSufficient ? "evaluated" : "insufficient_evidence",
          sampleSufficient,
          evaluation: {
            ...evaluation,
            windows: evaluation.windows.map((window) => ({
              ...window,
              tradeCount: trades,
              metrics: { ...window.metrics, trades },
            })),
          },
        } as never,
      });

      expect(projected.status).toBe("unavailable");
      expect(projected.evaluatedWindows).toEqual([]);
      expect(projected.recommendationEligible).toBe(false);
    },
  );

  it("rejects held-out and Walk-Forward candidate evidence when stored trial params disagree with the hash", () => {
    const fixture = heldOutProjectionFixture();
    const trial = fixture.trials[0]!;
    const projected = projectAgentHeldOutValidation({
      jobId: "job-report-1",
      jobOwnerUserId: "owner-1",
      searchFinishedAt: fixture.job.finishedAt,
      ...fixture,
      trials: [{ ...trial, params: { ema_fast: 11 } }],
    });

    expect(projected.status).toBe("unavailable");
    expect(projected.candidate).toBeNull();
    expect(projected.evaluatedWindows).toEqual([]);
    expect(projected.recommendationEligible).toBe(false);
  });

  it("rejects held-out results whose persisted evaluation window no longer matches its reservation", () => {
    const fixture = heldOutProjectionFixture();
    const evaluation = fixture.artifact.evaluation!;
    const result = projectAgentHeldOutValidation({
      jobId: "job-report-1",
      jobOwnerUserId: "owner-1",
      searchFinishedAt: fixture.job.finishedAt,
      ...fixture,
      artifact: {
        ...fixture.artifact,
        evaluation: {
          ...evaluation,
          windows: [{
            ...evaluation.windows[0]!,
            window: { ...evaluation.windows[0]!.window, requiredForPass: false },
          }],
        },
      } as never,
    });

    expect(result.status).toBe("unavailable");
    expect(result.evaluatedWindows).toEqual([]);

    const rangeTamper = projectAgentHeldOutValidation({
      jobId: "job-report-1",
      jobOwnerUserId: "owner-1",
      searchFinishedAt: fixture.job.finishedAt,
      ...fixture,
      artifact: {
        ...fixture.artifact,
        evaluation: {
          ...evaluation,
          windows: [{
            ...evaluation.windows[0]!,
            window: { ...evaluation.windows[0]!.window, requestedTo: evaluation.windows[0]!.window.requestedTo! - 1 },
          }],
        },
      } as never,
    });
    expect(rangeTamper.status).toBe("unavailable");
    expect(rangeTamper.evaluatedWindows).toEqual([]);

    const costTamper = projectAgentHeldOutValidation({
      jobId: "job-report-1",
      jobOwnerUserId: "owner-1",
      searchFinishedAt: fixture.job.finishedAt,
      ...fixture,
      artifact: {
        ...fixture.artifact,
        evaluation: {
          ...evaluation,
          costConfig: { ...evaluation.costConfig, feeRate: 0.02 },
        },
      } as never,
    });
    expect(costTamper.status).toBe("unavailable");
    expect(costTamper.evaluatedWindows).toEqual([]);
  });

  it("fails closed instead of throwing for a malformed persisted reservation window", () => {
    const fixture = heldOutProjectionFixture();
    const projected = projectAgentHeldOutValidation({
      jobId: "job-report-1",
      jobOwnerUserId: "owner-1",
      searchFinishedAt: fixture.job.finishedAt,
      ...fixture,
      executionProfile: {
        ...fixture.executionProfile,
        heldOutValidationReservation: {
          ...fixture.executionProfile.heldOutValidationReservation,
          window: {
            ...fixture.executionProfile.heldOutValidationReservation!.window,
            fromOpenTime: Number.NaN,
          },
        },
      } as never,
    });

    expect(projected.status).toBe("unavailable");
    expect(projected.reservation).toBeNull();
    expect(projected.evaluatedWindows).toEqual([]);
  });

  it.each([
    ["job", { jobId: "another-job" }],
    ["owner", { ownerUserId: "another-owner" }],
    ["reservation", { reservationId: "another-reservation" }],
    ["search completion", { searchCompletedAt: "2026-01-02T00:02:00.000Z" }],
    ["candidate ID", { candidate: { candidateId: "another-candidate", iteration: 2, paramsHash: "candidate-hash-2" } }],
    ["candidate iteration", { candidate: { candidateId: "candidate-2", iteration: 3, paramsHash: "candidate-hash-2" } }],
    ["candidate parameter hash", { candidate: { candidateId: "candidate-2", iteration: 2, paramsHash: "another-hash" } }],
    ["unpassed candidate trial", {}],
  ])("rejects held-out evidence with a mismatched %s link", (label, overrides) => {
    const fixture = heldOutProjectionFixture();
    const projected = projectAgentHeldOutValidation({
      jobId: "job-report-1",
      jobOwnerUserId: "owner-1",
      searchFinishedAt: fixture.job.finishedAt,
      ...fixture,
      artifact: { ...fixture.artifact, ...overrides } as never,
      trials: fixture.trials.map((trial) => label === "unpassed candidate trial"
        ? { ...trial, passed: false }
        : trial),
    });

    expect(projected.status).toBe("unavailable");
    expect(projected.candidate).toBeNull();
    expect(projected.holdoutEvidence).toEqual([]);
    expect(projected.evaluatedWindows).toEqual([]);
    expect(JSON.stringify(projected)).not.toContain("0.04");
  });

  it("marks historical reports without execution snapshots as missing instead of inferring provenance", () => {
    const report = buildReport();
    expect(report.dataEvidence.status).toBe("missing");
    expect(report.validation.checks.inputDataSnapshot).toBe("not_proven");
    expect(report.validation.missingEvidenceKo.join(" ")).toContain("캔들 입력 데이터");
    expect(report.limitationsKo.join(" ")).toContain("입력 캔들의 전체 스냅샷 증거가 없어");
  });

  it("projects customer-safe report evidence into the Agent evidence disclosure", () => {
    const report = buildReport();
    const facts = factsFromResearchReport(report);
    expect(facts.map((item) => item.labelKo)).toContain("실험 퍼널");
    expect(facts.find((item) => item.labelKo === "실험 퍼널")?.value)
      .toContain("결과 요약 평가 확인 불가 · 저장 실험 기록 2개 · 탐색 내부 게이트 통과 0개 · 파라미터 연결 확인 불가 2개 · 평가 구간 결과 확인 불가 0개 · 내부 게이트 통과 대표 확인 불가 · 통과하지 못한 기록 1개 · 원인 분류 불가 0개");
    expect(facts.find((item) => item.labelKo === "실험 퍼널")?.value)
      .not.toContain("최종 적격");
    expect(facts.find((item) => item.labelKo === "검증 수준")?.value)
      .toContain("미사용 표본과 워크포워드 검증은 확인되지 않았습니다");
    expect(facts.find((item) => item.labelKo === "미확인 검증 항목")?.value)
      .toContain("월별 손익 집중도");
    expect(facts.find((item) => item.labelKo === "추천 상태")?.value)
      .toContain("추천 없음");
    expect(JSON.stringify(facts)).not.toContain(report.source.jobId);
    expect(JSON.stringify(facts)).not.toContain(report.reportId);
  });

  it("does not append a count unit when authoritative funnel counts are unavailable", () => {
    const report = buildReport();
    const facts = factsFromResearchReport({
      ...report,
      experiments: {
        ...report.experiments,
        evaluatedCount: null,
        searchGateCandidateCount: null,
      },
    });
    const funnel = facts.find((item) => item.labelKo === "실험 퍼널")?.value ?? "";

    expect(funnel).toContain("결과 요약 평가 확인 불가");
    expect(funnel).toContain("내부 게이트 통과 대표 확인 불가");
    expect(funnel).not.toContain("확인 불가개");
  });

  it("projects a detailed customer report without internal identities or evidence hashes", () => {
    const report = buildReport({
      linkedBacktests: [{
        runId: "private-backtest-run",
        strategyId: "private-strategy-id",
        iteration: 2,
        paramsHash: "candidate-hash-2",
        createdAt: "2026-01-02T00:00:00.000Z",
        status: "completed",
        totalReturn: 0.14,
        mdd: 0.09,
        tradeCount: 24,
        profitFactor: 1.45,
        totalCostUsdt: 42.5,
        dataSource: "binance",
        feeRate: 0.0004,
        slippageRate: 0.0002,
        dataVersion: "private-data-version",
        engineVersion: "private-engine-version",
        symbols: ["ETHUSDT"],
        timeframe: "1h",
        actualFirstCandleTime: "2025-01-01T00:00:00.000Z",
        actualLastCandleTime: "2025-01-31T23:00:00.000Z",
      }],
      heldOutValidation: {
        status: "insufficient_evidence",
        recommendationEligible: false,
        reservation: null,
        candidate: { evidenceRef: "trial:job-report-1#2", iteration: 2 },
        sampleSufficient: false,
        minimumTradesPerSymbol: 30,
        holdoutEvidence: [],
        evaluatedWindows: [],
        unavailableReasonKo: null,
      },
    });
    const view = projectCustomerResearchReport(report);
    const sameMarketView = projectCustomerResearchReport(buildReport({
      linkedBacktests: [{
        runId: "matching-market-run",
        strategyId: "private-strategy-id",
        iteration: 2,
        paramsHash: "candidate-hash-2",
        createdAt: "2026-01-02T00:00:00.000Z",
        status: "completed",
        totalReturn: 0.14,
        mdd: 0.09,
        tradeCount: 24,
        profitFactor: 1.45,
        totalCostUsdt: 42.5,
        dataSource: "binance",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
      }],
    }));
    expect(sameMarketView.linkedBacktests).toHaveLength(1);
    expect(sameMarketView.linkedBacktests[0]).toMatchObject({
      candidateName: "후보 2",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
    });
    expect(view.candidates[0]?.paperPreparationAvailable).toBe(false);
    expect(view).toMatchObject({
      experiments: {
        persistedTrialCount: 2,
        evaluatedCount: null,
        gatePassedCount: 0,
        unverifiedIdentityCount: 2,
        rejectedTrialCount: 1,
        rejectionReasons: [{ count: 1 }],
      },
      candidates: [{
        name: "후보 2",
        symbol: "BTCUSDT",
      statusKo: "독립 검증 평가 완료 · 표본 부족",
        executionModelLabelKo: "보수적 체결가 평가 그룹",
        metrics: { totalReturn: 0.12, mdd: 0.08, tradeCount: 23 },
      }],
      linkedBacktests: [],
      validation: { statusKo: "근거 부족" },
      heldOutValidation: {
        statusKo: "근거 부족",
        candidate: { name: "후보 2", symbol: "BTCUSDT", timeframe: "15m" },
      },
      walkForward: null,
    });
    expect(report.candidateReviewPolicy.assessments[0]?.blockers)
      .toContain("saved_backtest_not_linked");
    expect(report.validation.checks.savedBacktest).toBe("not_found_in_bounded_scan");
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain("job-report-1");
    expect(serialized).not.toContain("candidate-hash-2");
    expect(serialized).not.toContain("research_report_");
    expect(serialized).not.toContain("private-backtest-run");
    expect(serialized).not.toContain("private-strategy-id");
    expect(serialized).not.toContain("private-data-version");
    expect(serialized).not.toContain("MAX_MDD");
    expect(serialized).not.toContain("safe_execution_price_v1");
    expect(serialized).not.toContain("SECRET_INTERNAL_ENGINE_DETAIL");
    expect(view.nextActionKo).toContain("거래 표본이 부족합니다");
    expect(view.nextActionKo).toContain("이미 결과를 확인한 예약 구간은 파라미터 조정이나 재탐색에 재사용하지 마세요");
    expect(view.nextActionKo).toContain("시간순으로 새로 분리한 미사용 기간");
    expect(view.nextActionKo).not.toContain("NO_RECOMMENDATION");
  });

  it("does not invent a customer candidate when held-out evidence cannot be matched to a reported trial", () => {
    const report = buildReport({
      heldOutValidation: {
        status: "insufficient_evidence",
        recommendationEligible: false,
        reservation: null,
        candidate: { evidenceRef: "trial:job-report-1#99", iteration: 99 },
        sampleSufficient: false,
        minimumTradesPerSymbol: 30,
        holdoutEvidence: [],
        evaluatedWindows: [],
        unavailableReasonKo: null,
      },
    });

    expect(projectCustomerResearchReport(report).heldOutValidation.candidate).toBeNull();
  });

  it("projects actual cost inputs, report caveats, recommendation next step, and linked Backtest metrics", () => {
    const report = buildReport({
      executionProfile: {
        baseCostConfig: {
          feeRate: 0.0004,
          slippageRate: 0.0002,
          fundingRate: 0.0001,
          applyFunding: true,
          applySpread: false,
          spreadRate: 0.0003,
        },
      } as never,
      linkedBacktests: [{
        runId: "run-report-1",
        strategyId: "strategy-2",
        iteration: 2,
        createdAt: "2026-01-02T00:00:00.000Z",
        status: "completed",
        totalReturn: 0.1,
        mdd: 0.05,
        tradeCount: 18,
        profitFactor: 1.3,
        totalCostUsdt: 10.5,
        dataSource: "binance",
        feeRate: 0.0004,
        slippageRate: 0.0002,
        dataVersion: "data-v1",
        engineVersion: "engine-v1",
      }],
    });
    const facts = factsFromResearchReport(report);
    const valueFor = (label: string) => facts.find((item) => item.labelKo === label)?.value;

    expect(valueFor("설정된 비용 가정")).toBe(
      "수수료 0.0400% · 슬리피지 0.0200% · 펀딩 설정 활성 0.0100% · 스프레드 설정 비활성 0.0300%",
    );
    expect(valueFor("비용 민감도 점검")).toContain("비용 스트레스 일부 실행");
    expect(valueFor("추천 근거")).toContain("독립된 미사용 표본과 워크포워드 검증");
    expect(valueFor("추천 정책")).toContain("research-review-pareto-v2");
    expect(valueFor("다음 검토")).toContain("보관된 후보를 독립된 미사용 표본과 워크포워드 절차로 검증");
    expect(valueFor("보고서 한계")).toContain("캔들의 전체 스냅샷 증거");
    expect(valueFor("저장 백테스트 · 탐색 실험 #2")).toContain(
      "수익률 10.00% · MDD 5.00% · 거래 18회 · 수익계수 1.30",
    );
    expect(facts.some((item) => item.labelKo === "저장 백테스트 · 후보 2")).toBe(false);
    expect(JSON.stringify(facts)).not.toContain("run-report-1");
  });

  it("projects linked model usage as a standard-rate estimate, never as actual billed cost", () => {
    const report = buildReport({
      providerUsage: {
        requestCount: 2,
        usageReportedCount: 1,
        usageUnavailableCount: 1,
        inputTokenReportedCount: 1,
        outputTokenReportedCount: 1,
        inputTokens: 12_000,
        outputTokens: 1_500,
        totalTokens: 13_500,
        cachedInputTokens: 8_500,
        cachedInputTokenReportedCount: 1,
        actualCostUsd: null,
        costStatus: "not_priced",
        estimatedCostUsd: 0.003,
        estimatedCostStatus: "complete",
        estimatedCostRequestCount: 2,
        estimateUnavailableRequestCount: 0,
        estimatedPricingAsOf: "2026-10-15",
        estimatedPricingSources: ["https://example.test/provider-pricing"],
        attributionStatus: "linked",
      },
    });

    const view = projectCustomerResearchReport(report);
    expect(view.providerModelUsage).toEqual({
      attributionStatus: "linked",
      requestCount: 2,
      usageReportedCount: 1,
      usageUnavailableCount: 1,
      inputTokenReportedCount: 1,
      outputTokenReportedCount: 1,
      inputTokens: 12_000,
      outputTokens: 1_500,
      cachedInputTokens: 8_500,
      cachedInputTokenReportedCount: 1,
      estimatedCostUsd: 0.003,
      estimatedCostStatus: "complete",
      estimateUnavailableRequestCount: 0,
      estimatedPricingAsOf: "2026-10-15",
      estimatedPricingSources: ["https://example.test/provider-pricing"],
      actualCostUsd: null,
    });
    expect(view.providerModelUsage?.usageReportedCount).toBe(1);
    expect(view.providerModelUsage?.usageUnavailableCount).toBe(1);
    expect(JSON.stringify(view)).not.toContain("actualBilled");
    expect(JSON.stringify(view)).not.toContain("researchJobId");
  });

  it("preserves missing usage attribution as unknown rather than a zero-cost estimate", () => {
    const report = buildReport({
      providerUsage: {
        requestCount: 0,
        usageReportedCount: 0,
        usageUnavailableCount: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        actualCostUsd: null,
        costStatus: "not_priced",
        estimatedCostUsd: null,
        estimatedCostStatus: "no_usage",
        estimatedCostRequestCount: 0,
        estimateUnavailableRequestCount: 0,
        estimatedPricingAsOf: null,
        estimatedPricingSources: [],
        attributionStatus: "no_linked_requests",
      },
    });

    const usage = projectCustomerResearchReport(report).providerModelUsage;
    expect(usage?.attributionStatus).toBe("no_linked_requests");
    expect(usage?.estimatedCostUsd).toBeNull();
    expect(usage?.actualCostUsd).toBeNull();
  });

  it("projects an unavailable usage ledger as unavailable, not zero", () => {
    const report = buildReport({
      providerUsage: {
        requestCount: 0,
        usageReportedCount: 0,
        usageUnavailableCount: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        actualCostUsd: null,
        costStatus: "not_priced",
        estimatedCostUsd: null,
        estimatedCostStatus: "no_usage",
        estimatedCostRequestCount: 0,
        estimateUnavailableRequestCount: 0,
        estimatedPricingAsOf: null,
        estimatedPricingSources: [],
        attributionStatus: "unavailable",
      },
    });

    const usage = projectCustomerResearchReport(report).providerModelUsage;
    expect(usage?.attributionStatus).toBe("unavailable");
    expect(usage?.estimatedCostUsd).toBeNull();
    expect(usage?.actualCostUsd).toBeNull();
  });

  it("blocks review when an isolated persisted Backtest has different cost assumptions", () => {
    const candidateParamsHash = computeParamsHash({ cost_guard_k: 3 });
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-report-cost-"));
    const restoreDataRoot = overrideRextoraDataDir(dataRoot);
    try {
      const config = {
        strategyId: "strategy-linked-2",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromOpenTime: Date.UTC(2024, 0, 1),
        toOpenTime: Date.UTC(2025, 0, 1),
        balance: 10_000,
        feeRate: 0.0004,
        slippageRate: 0.0002,
        fundingRate: 0.0001,
        applyFunding: true,
        applySpread: false,
        spreadRate: 0.0003,
        costStressMultipliers: [1],
        costGuardK: 3,
      };
      const saved = saveBacktestResult({
        config: config as never,
        report: {
          strategyId: "strategy-linked-2",
          strategyHash: "canonical-strategy-hash",
          sourceParamsHash: candidateParamsHash,
          symbols: ["BTCUSDT"],
          timeframe: "15m",
          fromDate: "2024-01-01",
          toDate: "2024-12-31",
          totalReturn: 0.12,
          mdd: -0.08,
          tradeCount: 23,
          profitFactor: 1.4,
          dataSource: "binance",
        } as never,
        trades: [],
        sourceType: "user_backtest_run",
        strategyId: "strategy-linked-2",
        strategyHash: "canonical-strategy-hash",
        sourceParamsHash: candidateParamsHash,
        ownerUserId: "owner-1",
        status: "completed",
      });
      const reloaded = getSavedBacktest(saved.id);
      expect(reloaded?.config).toEqual(config);

      const linkedBacktest = {
        runId: reloaded!.backtestRunId ?? reloaded!.id,
        strategyId: reloaded!.strategyId!,
        iteration: 2,
        paramsHash: reloaded!.sourceParamsHash!,
        createdAt: reloaded!.createdAt,
        status: reloaded!.status!,
        totalReturn: reloaded!.report.totalReturn,
        mdd: reloaded!.report.mdd,
        tradeCount: reloaded!.report.tradeCount,
        profitFactor: reloaded!.report.profitFactor,
        totalCostUsdt: reloaded!.report.costs?.totalCostUsdt ?? null,
        dataSource: "binance" as const,
        feeRate: reloaded!.config.feeRate,
        slippageRate: reloaded!.config.slippageRate,
        fundingRate: reloaded!.config.fundingRate,
        applyFunding: reloaded!.config.applyFunding,
        applySpread: reloaded!.config.applySpread,
        spreadRate: reloaded!.config.spreadRate,
        costGuardK: reloaded!.config.costGuardK,
        dataVersion: reloaded!.dataVersion ?? null,
        engineVersion: reloaded!.engineVersion ?? null,
        symbols: reloaded!.report.symbols,
        timeframe: reloaded!.report.timeframe,
        fromOpenTime: reloaded!.config.fromOpenTime,
        toOpenTime: reloaded!.config.toOpenTime,
        actualFirstCandleTime: null,
        actualLastCandleTime: null,
      };
      const costProfile = {
        baseCostConfig: {
          feeRate: config.feeRate,
          slippageRate: config.slippageRate,
          fundingRate: config.fundingRate,
          applyFunding: config.applyFunding,
          applySpread: config.applySpread,
          spreadRate: config.spreadRate,
        },
      } as never;
      const candidateTrial = {
        jobId: "job-report-1",
        iteration: 2,
        candidateId: "c2",
        params: { cost_guard_k: 3 },
        paramsHash: candidateParamsHash,
        generatorType: "random",
        parentCandidateIds: [],
        score: 1,
        passed: true,
        failureReasons: [],
        windowResults: [{
          windowId: "train-a",
          symbol: "BTCUSDT",
          totalReturn: 0.12,
          mdd: 0.08,
          trades: 23,
          winRate: 0.59,
          profitFactor: 1.4,
          totalCost: 0.01,
        }],
        costStressResults: [{ passed: true }],
        jitterResults: [{ sampleIndex: 0, paramsHash: `jitter-${candidateParamsHash}-0`, passed: true, score: 1 }],
        ...makePersistedJitterIdentity({
          paramsHash: candidateParamsHash,
          sampleCount: 1,
          minimumPassRate: 1,
          maximumScoreDropRatio: 0.35,
        }),
        durationMs: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        engineCostModel: "safe_execution_price_v1",
      };
      const mismatches: Array<[keyof typeof linkedBacktest, number | boolean]> = [
        ["feeRate", config.feeRate + 0.0001],
        ["slippageRate", config.slippageRate + 0.0001],
        ["fundingRate", config.fundingRate + 0.0001],
        ["applyFunding", false],
        ["applySpread", true],
        ["spreadRate", config.spreadRate + 0.0001],
        ["costGuardK", config.costGuardK + 1],
      ];

      for (const [field, differentValue] of mismatches) {
        const report = buildReport({
          linkedBacktests: [{ ...linkedBacktest, [field]: differentValue }],
          executionProfile: costProfile,
        }, { finalRecommendable: true, stressPassed: true, jitterPassed: true, paramsHash: candidateParamsHash }, {}, false, [candidateTrial]);

        expect(report.candidateReviewPolicy.assessments[0]?.blockers, field)
          .toContain("saved_backtest_cost_mismatch");
        expect(projectCustomerResearchReport(report).candidates[0]?.reviewBlockersKo, field)
          .toContain("저장 백테스트의 거래 비용 가정이 탐색 실행과 일치함을 확인하지 못했습니다.");
      }

      const matchingReport = buildReport({
        linkedBacktests: [linkedBacktest],
        executionProfile: costProfile,
      }, { finalRecommendable: true, stressPassed: true, jitterPassed: true, paramsHash: candidateParamsHash }, {}, false, [candidateTrial]);
      expect(matchingReport.candidateReviewPolicy.assessments[0]?.blockers)
        .not.toContain("saved_backtest_cost_mismatch");

      for (const [field] of mismatches) {
        const report = buildReport({
          linkedBacktests: [{ ...linkedBacktest, [field]: undefined }],
          executionProfile: costProfile,
        }, { finalRecommendable: true, stressPassed: true, jitterPassed: true, paramsHash: candidateParamsHash }, {}, false, [candidateTrial]);

        expect(report.candidateReviewPolicy.assessments[0]?.blockers, `${field} unavailable`)
          .toContain("saved_backtest_cost_mismatch");
      }
    } finally {
      restoreDataRoot();
      fs.rmSync(dataRoot, { recursive: true, force: true });
    }
  });

  it("does not require an irrelevant cost guard for a linked event-sequence Backtest", () => {
    const eventParams = { direction: "both" };
    const eventParamsHash = computeParamsHash(eventParams);
    const baseCostConfig = {
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0.0001,
      applyFunding: true,
      applySpread: false,
      spreadRate: 0.0003,
    };
    const linkedBacktest = {
      runId: "event-sequence-backtest-2",
      strategyId: "strategy-pattern-2",
      iteration: 2,
      paramsHash: eventParamsHash,
      createdAt: "2026-01-02T00:00:00.000Z",
      status: "completed" as const,
      dataSource: "binance" as const,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: Date.UTC(2024, 0, 1),
      toOpenTime: Date.UTC(2025, 0, 1),
      feeRate: baseCostConfig.feeRate,
      slippageRate: baseCostConfig.slippageRate,
      fundingRate: baseCostConfig.fundingRate,
      applyFunding: baseCostConfig.applyFunding,
      applySpread: baseCostConfig.applySpread,
      spreadRate: baseCostConfig.spreadRate,
      // Backtest stores its generic config default; the event-sequence engine
      // does not apply or compare this safe-engine-only setting.
      costGuardK: 3,
    };
    const eventTrial = {
      jobId: "job-report-1",
      iteration: 2,
      candidateId: "c2",
      params: eventParams,
      paramsHash: eventParamsHash,
      generatorType: "random" as const,
      parentCandidateIds: [],
      score: 1,
      passed: true,
      failureReasons: [],
      windowResults: [{
        windowId: "train-a",
        symbol: "BTCUSDT",
        totalReturn: 0.12,
        mdd: 0.08,
        trades: 23,
        winRate: 0.59,
        profitFactor: 1.4,
        totalCost: 0.01,
      }],
      costStressResults: [{ passed: true }],
      jitterResults: [{ sampleIndex: 0, paramsHash: `jitter-${eventParamsHash}-0`, passed: true, score: 1 }],
      ...makePersistedJitterIdentity({
        paramsHash: eventParamsHash,
        sampleCount: 1,
        minimumPassRate: 1,
        maximumScoreDropRatio: 0.35,
      }),
      durationMs: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      engineCostModel: "event_sequence_execution_price_v1",
    } satisfies StrategySearchTrial;

    const report = buildReport({
      executionProfile: { baseCostConfig } as never,
      linkedBacktests: [linkedBacktest],
    }, {
      finalRecommendable: true,
      stressPassed: true,
      jitterPassed: true,
      paramsHash: eventParamsHash,
    }, {}, false, [eventTrial]);

    expect(report.candidates[0]?.engineCostModel).toBe("event_sequence_execution_price_v1");
    expect(report.candidates[0]?.costGuardK).toBeNull();
    expect(projectCustomerResearchReport(report).candidates[0]?.executionModelLabelKo)
      .toBe("패턴 이벤트 체결가 평가 그룹");
    expect(JSON.stringify(projectCustomerResearchReport(report)))
      .not.toContain("event_sequence_execution_price_v1");
    expect(report.validation.checks.savedBacktest).toBe("present");
    expect(report.candidateReviewPolicy.assessments[0]?.blockers)
      .not.toContain("saved_backtest_cost_mismatch");
  });
});
