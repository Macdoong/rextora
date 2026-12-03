import crypto from "node:crypto";
import type { StrategySearchTrial } from "@/src/lib/rextora/strategySearch/types";
import type { StrategySearchJobDetail } from "@/src/lib/rextora/strategySearch/jobApiService";
import type { SearchObjectiveSettingProvenance, StrategySearchPlan } from "@/src/lib/rextora/strategySearch/searchPlan";
import { SAFETY_BUDGET_CEILING } from "@/src/lib/rextora/strategySearch/searchPlan";
import { isSearchObjectiveProvenanceCurrent } from "@/src/lib/rextora/strategySearch/searchObjectiveProvenance";
import type { StrategySearchExecutionProfile } from "@/src/lib/rextora/strategySearch/jobExecutionProfile";
import { hashCandleInput, type JobDataEvidenceAttempt } from "@/src/lib/rextora/strategySearch/jobDataEvidence";
import { expectedBarCount, resolveTimeframe } from "@/src/lib/rextora/data/timeframes";
import { computeParamsHash } from "@/src/lib/rextora/strategy/strategyHash";
import type { StrategySearchJob } from "@/src/lib/rextora/strategySearch/types";
import type { StrategySearchCandidateEvaluation } from "@/src/lib/rextora/strategySearch/types";
import { resolveEventSequenceCostModel } from "@/src/lib/rextora/strategy/eventSequenceCostModel";
import type { HeldOutValidationArtifact } from "@/src/lib/rextora/strategySearch/heldOutValidationStore";
import type { HeldOutCandidateSetArtifact } from "@/src/lib/rextora/strategySearch/heldOutCandidateSetStore";
import { HELD_OUT_WINDOW_ALREADY_EXPOSED_MESSAGE } from "@/src/lib/rextora/strategySearch/heldOutValidationService";
import type { ResearchResultsSummary, ResearchResultCard } from "@/src/lib/rextora/strategySearch/researchResultsSummary";
import { candidateReviewToken } from "@/src/lib/rextora/strategySearch/candidateReviewIdentity";
import {
  isWalkForwardProtocolIntegrityValid,
  type WalkForwardProtocol,
} from "@/src/lib/rextora/strategySearch/walkForwardProtocol";
import type { WalkForwardRunState } from "@/src/lib/rextora/strategySearch/walkForwardRunStore";
import {
  formatCustomerFailureReasonKo,
  mapCustomerFailureReasonCodes,
  type StrategySearchCustomerFailureReasonCode,
} from "@/src/lib/rextora/strategySearch/activityTelemetry";
import { buildReadableStrategyIdentity } from "@/src/lib/rextora/strategySearch/readableStrategyName";
import { hasCurrentSearchLookAheadAudit } from "@/src/lib/rextora/strategySearch/lookAheadAudit";
import {
  MARKET_REGIME_EVIDENCE_VERSION,
  MARKET_REGIME_HIGH_VOLATILITY_THRESHOLD,
  MARKET_REGIME_LOOKBACK_DAYS,
  MARKET_REGIME_TREND_THRESHOLD,
} from "@/src/lib/rextora/strategySearch/marketRegimeEvidence";
import type { MarketRegimeWindowEvidence } from "@/src/lib/rextora/strategySearch/marketRegimeEvidence";
import { matchesResearchMarketConfiguration } from "./researchEvidence";
import { evaluateCandidatePass } from "@/src/lib/rextora/strategySearch/evaluationPolicy";
import { evaluateHighlightEligibility } from "@/src/lib/rextora/results/eligibility";
import {
  buildResearchEvaluationPolicy,
  computeResearchEvaluationHash,
  ENGINE_COST_MODEL_EVENT_SEQUENCE,
  ENGINE_COST_MODEL_EVENT_SEQUENCE_V1,
  ENGINE_COST_MODEL_SAFE,
} from "@/src/lib/rextora/strategySearch/researchEvaluationIdentity";
import type { ResearchEvaluationIdentity } from "@/src/lib/rextora/strategySearch/researchEvaluationIdentity";
import {
  RISK_CONCENTRATION_EVIDENCE_VERSION,
  RISK_CONCENTRATION_MAX_MONTH_SHARE,
  RISK_CONCENTRATION_MIN_ACTIVE_MONTHS,
  RISK_CONCENTRATION_MIN_POSITIVE_MONTHS,
} from "@/src/lib/rextora/strategySearch/riskConcentrationEvidence";
import type { RiskConcentrationEvidence } from "@/src/lib/rextora/strategySearch/riskConcentrationEvidence";
import type { ProviderUsageResearchJobSummary } from "@/src/lib/rextora/agent/v2/providers/providerUsageLedger";
import {
  CANDIDATE_REVIEW_POLICY_VERSION,
  evaluateCandidateReviewPolicy,
  hasVerifiedObjectiveConstraints,
  type CandidateReviewBlocker,
} from "./candidateReviewPolicy";
import {
  evaluateResearchRecommendationPolicy,
  RESEARCH_REVIEW_PARETO_POLICY_VERSION,
} from "./researchRecommendationPolicy";
import { evaluateSearchFamilyGatePassHypothesis } from "./hypothesisOutcomeEvaluation";
import type { PaperResearchBasisSnapshot } from "@/src/lib/rextora/strategySearch/paperResearchBasis";
import type { BacktestResearchBasisSnapshot } from "@/src/lib/rextora/strategySearch/backtestResearchBasis";
import type { StrategyResearchBasisSnapshot } from "@/src/lib/rextora/strategySearch/strategyResearchBasis";
import { resolveCandidatePaperPreparation } from "./candidatePaperPlan";
import {
  getPersistedJitterGateEvidence,
  getPersistedJitterPassStatus,
  type PersistedJitterGateEvidence,
} from "@/src/lib/rextora/strategySearch/persistedJitterGate";
import { getPersistedCostStressPassStatus } from "@/src/lib/rextora/strategySearch/persistedCostStressGate";
import { isDemoJobId } from "@/src/lib/rextora/firstRun/demoIdentity";

function nonNegativeSafeTradeCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

type ParameterSensitivityEvidenceSummary = Omit<PersistedJitterGateEvidence, "passed">;

type CostStressEvidenceSummary = {
  scenarioCount: number;
  passedScenarioCount: number;
  /** Exact persisted customer-safe scenario settings; absent on historical rows. */
  scenarios?: Array<{
    scenarioLabelKo: string;
    requiredForPass: boolean;
    passed: boolean;
    feeMultiplier: number;
    slippageMultiplier: number;
    fundingMultiplier: number;
    spreadMultiplier: number;
    costGuardKMultiplier: number;
  }>;
};

function customerExecutionModelLabelKo(engineCostModel: string | null): string {
  if (engineCostModel === ENGINE_COST_MODEL_SAFE) return "보수적 체결가 평가 그룹";
  if (engineCostModel === ENGINE_COST_MODEL_EVENT_SEQUENCE_V1) return "패턴 이벤트 체결가 평가 그룹";
  if (engineCostModel === ENGINE_COST_MODEL_EVENT_SEQUENCE) return "패턴·기존 비용 산정 평가 그룹";
  return "실행·비용 평가 방식 확인 불가";
}

function customerSearchCandidateStatusKo(
  report: AgentResearchReport,
  candidate: AgentResearchReport["candidates"][number],
): string {
  if (candidate.status !== "search_gate_qualified") return "검토 필요";

  const validation = report.heldOutValidation;
  if (validation.candidate?.evidenceRef !== candidate.evidenceRef) {
    return "탐색 내부 게이트 통과";
  }

  if (validation.status === "evaluated") {
    return validation.sampleSufficient === true && validation.riskCriteriaPassed === true
      ? "독립 검증 기준 통과 · 전체 검토 전"
      : validation.sampleSufficient === false || validation.riskCriteriaPassed === false
        ? "독립 검증 평가 완료 · 기준 미충족"
        : "독립 검증 평가 완료 · 판정 확인 필요";
  }
  if (validation.status === "insufficient_evidence") {
    return "독립 검증 평가 완료 · 표본 부족";
  }
  if (validation.status === "data_captured") return "독립 검증 데이터 확보 · 평가 전";
  if (validation.status === "candidate_frozen") return "독립 검증 후보 고정 · 평가 전";
  return "독립 검증 상태 확인 불가";
}

function costStressEvidenceSummary(
  rows: readonly Record<string, unknown>[] | undefined,
): CostStressEvidenceSummary | undefined {
  if (!rows?.length || rows.some((row) => typeof row.passed !== "boolean")) return undefined;
  const scenarioEvidence = rows.map((row) => {
    const label = row.scenarioLabelKo;
    const multipliers = [
      row.feeMultiplier,
      row.slippageMultiplier,
      row.fundingMultiplier,
      row.spreadMultiplier,
      row.costGuardKMultiplier,
    ];
    if (
      typeof label !== "string" || !label.trim() ||
      typeof row.requiredForPass !== "boolean" ||
      !multipliers.every((value) => typeof value === "number" && Number.isFinite(value) && value >= 0) ||
      typeof row.costGuardKMultiplier !== "number" || row.costGuardKMultiplier <= 0
    ) return null;
    return {
      scenarioLabelKo: label,
      requiredForPass: row.requiredForPass,
      passed: row.passed as boolean,
      feeMultiplier: row.feeMultiplier as number,
      slippageMultiplier: row.slippageMultiplier as number,
      fundingMultiplier: row.fundingMultiplier as number,
      spreadMultiplier: row.spreadMultiplier as number,
      costGuardKMultiplier: row.costGuardKMultiplier as number,
    };
  });
  return {
    scenarioCount: rows.length,
    passedScenarioCount: rows.filter((row) => row.passed === true).length,
    ...(scenarioEvidence.every((scenario) => scenario !== null)
      ? { scenarios: scenarioEvidence as NonNullable<(typeof scenarioEvidence)[number]>[] }
      : {}),
  };
}

function parameterSensitivityEvidenceSummary(
  evidence: PersistedJitterGateEvidence,
): ParameterSensitivityEvidenceSummary {
  return {
    sampleCount: evidence.sampleCount,
    passedSampleCount: evidence.passedSampleCount,
    minimumPassRate: evidence.minimumPassRate,
    observedPassRate: evidence.observedPassRate,
    maximumAllowedDropRatio: evidence.maximumAllowedDropRatio,
    observedMaximumDropRatio: evidence.observedMaximumDropRatio,
    dropBasisKo: evidence.dropBasisKo,
  };
}

export const WALK_FORWARD_EVIDENCE_UNAVAILABLE_COPY =
  "저장된 워크포워드 기록을 무결하게 읽지 못했습니다.";
const COST_STRESS_FAILURE_REASON = "COST_STRESS_NOT_PASSED";
const PARAMETER_SENSITIVITY_FAILURE_REASON = "PARAMETER_JITTER_NOT_PASSED";
const CANDIDATE_REVIEW_POLICY_CRITERIA_KO = [
  "완료된 탐색에서 후보별 탐색 내부 최종 게이트, 비용 스트레스, 파라미터 민감도가 모두 통과해야 합니다.",
  "동일한 후보 파라미터 해시로 연결된 완료 저장 백테스트가 있어야 합니다.",
  "저장 백테스트의 수수료·슬리피지·펀딩·스프레드와 해당 엔진에 적용되는 비용 가드 설정이 탐색 실행과 일치해야 합니다.",
  "동일 후보의 독립 예약 구간이 시간순 분리 증거와 함께 평가되고, 기존 Search 표본 및 합격 기준을 통과해야 합니다.",
  "동일 후보·파라미터 그룹의 워크포워드 모든 구간이 무결하게 검증되고 기존 구간 기준을 통과해야 합니다.",
  "동일 후보의 시장 국면 커버리지 및 월별 손익 집중도 스크린이 기존 판정 규칙을 통과해야 합니다.",
  "룩어헤드 방지 점검과 전체 입력 캔들 스냅샷이 확인되어야 합니다.",
  "통과 후보 중 저장 수익률이 높고 MDD 크기가 작은 비지배 후보를 목록화하며, 임의 점수나 단일 승자를 만들지 않습니다.",
  "목록은 사용자 검토용이며 투자 조언, 미래 성과 보장, Paper 승인, Live 승인 또는 거래 권한이 아닙니다.",
];

const SEARCH_PATTERN_LABELS_KO: Record<string, string> = {
  order_block: "오더블럭",
  fvg: "FVG",
  trendline: "추세선",
  support_resistance: "지지·저항",
  supply_demand: "공급·수요",
};

const CANDIDATE_REVIEW_BLOCKER_LABELS_KO: Record<CandidateReviewBlocker, string> = {
  objective_missing: "저장된 사용자 연구 목표가 없습니다.",
  objective_constraints_unverified: "목표의 명시 조건이 실제 탐색 설정에 적용되었는지 확인되지 않았습니다.",
  search_incomplete: "탐색이 완료되지 않았습니다.",
  search_gate_not_passed: "탐색 내부 최종 게이트를 통과하지 못했습니다.",
  cost_stress_not_passed: "후보별 비용 스트레스 통과 증거가 없습니다.",
  parameter_jitter_not_passed: "후보별 파라미터 민감도 통과 증거가 없습니다.",
  saved_backtest_not_linked: "동일 후보의 완료 저장 백테스트를 확인하지 못했습니다.",
  saved_backtest_cost_mismatch: "저장 백테스트의 거래 비용 가정이 탐색 실행과 일치함을 확인하지 못했습니다.",
  heldout_candidate_mismatch: "독립 검증 후보와 탐색 후보의 identity가 일치하지 않습니다.",
  heldout_not_evaluated: "동일 후보의 독립 예약 구간 평가가 완료되지 않았습니다.",
  heldout_chronology_unproven: "독립 구간의 시간순 분리를 증명하지 못했습니다.",
  heldout_sample_not_sufficient: "독립 구간의 저장 표본 기준을 충족하지 못했습니다.",
  heldout_frozen_gate_not_passed: "독립 구간이 사전 고정 Search 합격 기준을 통과하지 못했습니다.",
  walk_forward_incomplete: "워크포워드 모든 구간이 완료되지 않았습니다.",
  walk_forward_integrity_unverified: "워크포워드 저장 증거 무결성을 확인하지 못했습니다.",
  walk_forward_group_mismatch: "후보 실행 그룹이 워크포워드 프로토콜과 일치하지 않습니다.",
  walk_forward_candidate_not_consistent: "모든 워크포워드 구간에서 같은 후보 파라미터 identity를 확인하지 못했습니다.",
  walk_forward_fold_not_passed: "워크포워드 구간별 기존 표본·위험 기준을 모두 통과하지 못했습니다.",
  market_regime_screen_not_passed: "동일 후보의 시장 국면 커버리지 스크린을 통과하지 못했습니다.",
  risk_concentration_screen_not_passed: "동일 후보의 월별 손익 집중도 스크린을 통과하지 못했습니다.",
  lookahead_check_unverified: "현재 실행 엔진의 룩어헤드 방지 증거를 확인하지 못했습니다.",
  input_snapshot_incomplete: "전체 입력 캔들 스냅샷 증거가 없습니다.",
  multi_market_policy_unavailable: "시장별 결과를 단일 후보 추천·검토 자격으로 결합하는 정책이 없어 후보별 독립 판정을 보류했습니다.",
};

function epochMsToIsoOrNull(value: number | null): string | null {
  if (value == null || !Number.isFinite(value) || Math.abs(value) > 8_640_000_000_000_000) return null;
  return new Date(value).toISOString();
}

function formatResearchRejectionReasonKo(code: string): string {
  if (code === COST_STRESS_FAILURE_REASON) return "비용 스트레스 기준 미통과";
  if (code === PARAMETER_SENSITIVITY_FAILURE_REASON) return "파라미터 민감도 기준 미통과";
  return formatCustomerFailureReasonKo(code as StrategySearchCustomerFailureReasonCode);
}

function hasCanonicalTrialParamsHash(trial: StrategySearchTrial): boolean {
  try {
    return typeof trial.paramsHash === "string" &&
      computeParamsHash(trial.params) === trial.paramsHash;
  } catch {
    return false;
  }
}

function hasCompleteTrialEvaluationWindows(
  job: ReportJob,
  trial: StrategySearchTrial,
): boolean {
  const expected = expectedEvidenceWindows(job);
  const rows = trial.windowResults;
  if (!expected || !Array.isArray(rows) || rows.length !== expected.size) return false;
  const seen = new Set<string>();
  for (const row of rows) {
    const key = `${row.symbol}|${row.windowId}`;
    if (!expected.has(key) || seen.has(key)) return false;
    if (![row.totalReturn, row.mdd].every(Number.isFinite) ||
        nonNegativeSafeTradeCount(row.trades) === null) return false;
    if (row.winRate != null && !Number.isFinite(row.winRate)) return false;
    if (row.profitFactor != null && !Number.isFinite(row.profitFactor)) return false;
    seen.add(key);
  }
  return seen.size === expected.size;
}

export interface LinkedResearchBacktest {
  runId: string;
  strategyId: string;
  iteration: number;
  /** Verified source candidate parameter identity; omitted from customer projections. */
  paramsHash: string;
  createdAt: string;
  status: string;
  totalReturn: number | null;
  mdd: number | null;
  tradeCount: number | null;
  profitFactor: number | null;
  totalCostUsdt: number | null;
  dataSource: "binance";
  feeRate: number | null;
  slippageRate: number | null;
  fundingRate?: number | null;
  applyFunding?: boolean | null;
  applySpread?: boolean | null;
  spreadRate?: number | null;
  costGuardK?: number | null;
  dataVersion: string | null;
  engineVersion: string | null;
  /** Actual executed market dimensions and candle bounds from the saved report. */
  symbols?: string[];
  timeframe?: string;
  /** Requested canonical Backtest range; candidate evidence must match Search windows exactly. */
  fromOpenTime?: number;
  toOpenTime?: number;
  actualFirstCandleTime?: string | null;
  actualLastCandleTime?: string | null;
}

export interface AgentHeldOutValidation {
  status:
    | "not_reserved"
    | "reserved"
    | "unavailable"
    | HeldOutValidationArtifact["status"];
  recommendationEligible: false;
  /** True only after persisted training and held-out candles pass strict chronology checks. */
  chronologicalSplitProven: boolean;
  reservation: {
    symbols: string[];
    timeframe: string;
    fromUtc: string;
    toUtc: string;
    windows: Array<{
      id: string;
      label: string;
      fromUtc: string;
      toUtc: string;
    }>;
  } | null;
  candidate: { evidenceRef: string; iteration: number; paramsHash: string } | null;
  sampleSufficient: boolean | null;
  /** Search's pre-held-out pass policy, verified against the persisted trial identity. */
  riskCriteriaPassed: boolean | null;
  minimumTradesPerSymbol: number | null;
  /** Exact per-window Search-policy failures derived from verified evaluation evidence. */
  failedCriteriaKo?: string[];
  holdoutEvidence: Array<{
    windowId: string;
    symbol: string;
    timeframe: string;
    actualFirstCandleUtc: string;
    actualLastCandleUtc: string;
    candleCount: number;
    candleSha256: string;
    candleSpacingVerified: boolean;
  }>;
  evaluatedWindows: Array<{
    windowId: string;
    windowLabel: string;
    symbol: string;
    timeframe: string;
    tradeCount: number;
    processedCandleCount: number;
    totalReturn: number;
    mdd: number;
    winRate: number;
    profitFactor: number;
  }>;
  unavailableReasonKo: string | null;
}

export interface AgentHeldOutCandidateSetValidation {
  status: HeldOutCandidateSetArtifact["status"] | "unavailable";
  recommendationEligible: false;
  winnerSelected: false;
  candidates: Array<{
    rank: number;
    name: string;
    status: HeldOutCandidateSetArtifact["candidates"][number]["status"];
    sampleSufficient: boolean | null;
    evaluatedWindows: Array<{
      windowLabel: string;
      symbol: string;
      timeframe: string;
      tradeCount: number;
      totalReturn: number | null;
      mdd: number | null;
      profitFactor: number | null;
    }>;
  }>;
  explanationKo: string;
}

export interface AgentWalkForwardEvidence {
  status: WalkForwardRunState["status"];
  foldCount: number;
  evidenceIntegrity: "verified" | "incomplete";
  rankingCompatibilityGroup: WalkForwardProtocol["rankingCompatibilityGroup"];
  /** Derived only from candidate parameter hashes whose holdout provenance was verified. */
  candidateParameterConsistency: "same_parameters" | "varied_parameters" | "not_comparable";
  folds: Array<{
    foldNumber: number;
    status: WalkForwardRunState["folds"][number]["status"];
    sampleSufficient: boolean | null;
    riskCriteriaPassed: boolean | null;
    holdoutEvidenceCaptured: boolean;
    /** Per-symbol metrics copied only from a provenance-verified held-out artifact. */
    verifiedResults?: Array<{
      symbol: string;
      trades: number;
      totalReturn: number;
      mdd: number;
      profitFactor: number | null;
    }>;
    /** Present only when every persisted child Search trial is available and owner-linked. */
    searchGateSummary?: WalkForwardSearchGateSummary;
    /** Fold-selected candidate, present only when its held-out evidence was verified. */
    candidate: {
      name: string;
      symbols: string[];
      timeframe: string;
      paramsHash: string;
      /** Family identity is verified separately from the normalized params hash. */
      searchSpaceId?: string;
    } | null;
    trainingFromUtc: string;
    trainingToUtc: string;
    testFromUtc: string;
    testToUtc: string;
  }>;
  recommendationEligible: false;
}

export interface WalkForwardSearchGateSummary {
  evaluatedCount: number;
  gatePassedCount: number;
  rejectedCount: number;
  rejectedWithoutReasonCount: number;
  rejectionReasons: Array<{ labelKo: string; count: number }>;
}

/**
 * Summarize only a complete persisted trial inventory, scoped to the protocol's
 * authoritative ranking group. Counts are trial counts (a trial can have more
 * than one distinct customer-facing rejection reason).
 */
export function summarizeWalkForwardSearchGateTrials(input: {
  jobId: string;
  expectedTrialCount: number;
  trials: StrategySearchTrial[];
  rankingCompatibilityGroup: WalkForwardProtocol["rankingCompatibilityGroup"];
}): WalkForwardSearchGateSummary | null {
  const { jobId, expectedTrialCount, trials, rankingCompatibilityGroup } = input;
  if (
    !Number.isSafeInteger(expectedTrialCount) || expectedTrialCount < 0 ||
    trials.length !== expectedTrialCount ||
    trials.some((trial) => trial.jobId !== jobId)
  ) return null;
  const groupTrials = trials.filter((trial) =>
    trial.rankingCompatibilityGroup === rankingCompatibilityGroup,
  );
  if (groupTrials.length === 0) return null;
  const rejectedTrials = groupTrials.filter((trial) => !trial.passed);
  const counts = new Map<string, number>();
  let rejectedWithoutReasonCount = 0;
  for (const trial of rejectedTrials) {
    const codes = mapCustomerFailureReasonCodes([
      ...(trial.customerFailureReasonCodes ?? []).map((code) => ({ code })),
      ...(trial.failureReasons ?? []),
    ]);
    const hasWindowEvaluation = (trial.windowResults?.length ?? 0) > 0;
    const requiredCostStressFailed = hasWindowEvaluation &&
      (trial.costStressResults ?? []).some(
        (row) => row.requiredForPass === true && row.passed === false,
      );
    const parameterSensitivityFailed = hasWindowEvaluation &&
      getPersistedJitterPassStatus(trial) === false;
    if (codes.length === 0 && !requiredCostStressFailed && !parameterSensitivityFailed) {
      rejectedWithoutReasonCount += 1;
    }
    for (const code of codes) counts.set(code, (counts.get(code) ?? 0) + 1);
    if (requiredCostStressFailed) {
      counts.set(COST_STRESS_FAILURE_REASON, (counts.get(COST_STRESS_FAILURE_REASON) ?? 0) + 1);
    }
    if (parameterSensitivityFailed) {
      counts.set(
        PARAMETER_SENSITIVITY_FAILURE_REASON,
        (counts.get(PARAMETER_SENSITIVITY_FAILURE_REASON) ?? 0) + 1,
      );
    }
  }
  return {
    evaluatedCount: groupTrials.length,
    gatePassedCount: groupTrials.filter((trial) => trial.passed).length,
    rejectedCount: rejectedTrials.length,
    rejectedWithoutReasonCount,
    rejectionReasons: [...counts.entries()]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .map(([code, count]) => ({ labelKo: formatResearchRejectionReasonKo(code), count })),
  };
}

export interface AgentWalkForwardReservation {
  foldCount: number;
  totalScheduledCandles: number;
  acceptance: {
    minimumTradesPerSymbolPerFold: number;
    maximumDrawdown: number;
  };
  maxTotalExperiments: number;
  maxRuntimeMsPerFold: number;
  maxConcurrency: 1;
  maxRetries: 0;
  recommendationEligible: false;
}

/** Project only a valid, owner-linked immutable protocol; never expose its ID. */
export function projectAgentWalkForwardReservation(input: {
  jobId: string;
  ownerUserId: string | null | undefined;
  protocol: WalkForwardProtocol | null;
}): AgentWalkForwardReservation | null {
  const { jobId, ownerUserId, protocol } = input;
  if (
    !ownerUserId?.trim() ||
    !protocol ||
    protocol.sourceJobId !== jobId ||
    protocol.ownerUserId !== ownerUserId ||
    protocol.recommendationEligible !== false ||
    !isWalkForwardProtocolIntegrityValid(protocol)
  ) return null;
  return {
    foldCount: protocol.folds.length,
    totalScheduledCandles: protocol.totalScheduledCandles,
    acceptance: {
      minimumTradesPerSymbolPerFold: protocol.acceptance.minimumTradesPerSymbolPerFold,
      maximumDrawdown: protocol.acceptance.maximumDrawdown,
    },
    maxTotalExperiments: protocol.executionBudget.maxTotalExperiments,
    maxRuntimeMsPerFold: protocol.executionBudget.maxRuntimeMsPerFold,
    maxConcurrency: protocol.executionBudget.maxConcurrency,
    maxRetries: protocol.executionBudget.maxRetries,
    recommendationEligible: false,
  };
}

/** Only expose a run linked to the exact source job, owner, and frozen protocol. */
export function projectAgentWalkForwardEvidence(input: {
  jobId: string;
  ownerUserId: string | null | undefined;
  protocol: WalkForwardProtocol | null;
  run: WalkForwardRunState | null;
  verifiedHoldoutEvidenceRefs?: ReadonlySet<string>;
  verifiedCandidateByHoldoutRef?: ReadonlyMap<string, {
    name: string;
    symbols: string[];
    timeframe: string;
    paramsHash: string;
    searchSpaceId?: string;
  }>;
  verifiedResultsByHoldoutRef?: ReadonlyMap<string, Array<{
    symbol: string;
    trades: number;
    totalReturn: number;
    mdd: number;
    profitFactor: number | null;
  }>>;
  searchGateSummaryByJobId?: ReadonlyMap<string, WalkForwardSearchGateSummary>;
}): AgentWalkForwardEvidence | null {
  const { jobId, ownerUserId, protocol, run } = input;
  if (
    !ownerUserId?.trim() ||
    !protocol ||
    !run ||
    protocol.sourceJobId !== jobId ||
    protocol.ownerUserId !== ownerUserId ||
    run.sourceJobId !== jobId ||
    run.ownerUserId !== ownerUserId ||
    run.protocolId !== protocol.protocolId ||
    run.folds.length !== protocol.folds.length ||
    run.folds.some((fold, index) =>
      !protocol.folds[index]?.id || fold.foldId !== protocol.folds[index].id,
    ) ||
    run.recommendationEligible !== false
  ) return null;

  const folds = run.folds.map((fold, index) => {
    const holdoutEvidenceCaptured = Boolean(
      fold.holdoutEvidenceRef && input.verifiedHoldoutEvidenceRefs?.has(fold.holdoutEvidenceRef),
    );
    const protocolFold = protocol.folds[index]!;
    return {
      foldNumber: index + 1,
      status: fold.status,
      sampleSufficient: fold.sampleSufficient,
      riskCriteriaPassed: fold.riskCriteriaPassed,
      holdoutEvidenceCaptured,
      ...(fold.searchJobId && input.searchGateSummaryByJobId?.has(fold.searchJobId)
        ? { searchGateSummary: input.searchGateSummaryByJobId.get(fold.searchJobId)! }
        : {}),
      candidate: holdoutEvidenceCaptured && fold.holdoutEvidenceRef
        ? input.verifiedCandidateByHoldoutRef?.get(fold.holdoutEvidenceRef) ?? null
        : null,
      ...(holdoutEvidenceCaptured && fold.holdoutEvidenceRef &&
        input.verifiedResultsByHoldoutRef?.has(fold.holdoutEvidenceRef)
        ? { verifiedResults: input.verifiedResultsByHoldoutRef.get(fold.holdoutEvidenceRef)! }
        : {}),
      trainingFromUtc: new Date(protocolFold.training.fromOpenTime).toISOString(),
      trainingToUtc: new Date(protocolFold.training.toOpenTime).toISOString(),
      testFromUtc: new Date(protocolFold.test.fromOpenTime).toISOString(),
      testToUtc: new Date(protocolFold.test.toOpenTime).toISOString(),
    };
  });
  const evidenceIntegrity = folds.some((fold) =>
    (fold.status === "evaluated" || fold.status === "insufficient_evidence") &&
    !fold.holdoutEvidenceCaptured,
  ) ? "incomplete" as const : "verified" as const;
  const candidateHashes = folds.map((fold) => fold.candidate?.paramsHash ?? null);
  const candidateParameterConsistency = candidateHashes.some((hash) => hash === null)
    ? "not_comparable" as const
    : new Set(candidateHashes).size === 1
      ? "same_parameters" as const
      : "varied_parameters" as const;

  return {
    status: run.status,
    foldCount: run.folds.length,
    evidenceIntegrity,
    rankingCompatibilityGroup: protocol.rankingCompatibilityGroup,
    candidateParameterConsistency,
    folds,
    recommendationEligible: false,
  };
}

/**
 * Link independently persisted holdout evidence to this exact owned job and
 * trial. A mismatch is exposed as unavailable, never projected as evidence.
 */
type HeldOutProjectionJob = Pick<
  StrategySearchJob,
  "id" | "ownerUserId" | "status" | "createdAt" | "startedAt" | "finishedAt" | "config"
>;

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && new Set(left).size === left.length &&
    new Set(right).size === right.length &&
    [...left].sort().every((value, index) => value === [...right].sort()[index]);
}

function exactTrainingEvidenceLinked(input: {
  job: HeldOutProjectionJob;
  attempts: JobDataEvidenceAttempt[];
  artifact: HeldOutValidationArtifact;
}): boolean {
  const { job, attempts, artifact } = input;
  const wanted = new Set(job.config.symbols.flatMap((symbol) =>
    job.config.evaluationWindows.map((window) => `${symbol}|${window.id}`),
  ));
  if (
    !wanted.size || artifact.trainingEvidence.length !== wanted.size ||
    new Set(artifact.trainingEvidence.map((row) => `${row.symbol}|${row.actualFirstCandleUtc}|${row.actualLastCandleUtc}`)).size !== wanted.size
  ) return false;

  let intervalMs: number;
  try {
    intervalMs = resolveTimeframe(job.config.timeframe).intervalMs;
  } catch {
    return false;
  }

  return attempts.some((attempt) => {
    if (
      attempt.jobId !== job.id || attempt.status !== "captured" ||
      attempt.dataVersion !== job.config.dataVersion
    ) return false;
    const seen = new Set<string>();
    for (const evidence of artifact.trainingEvidence) {
      if (
        evidence.attemptId !== attempt.attemptId || evidence.timeframe !== job.config.timeframe ||
        evidence.candleSpacingVerified !== true || !/^[a-f0-9]{64}$/i.test(evidence.candleSha256) ||
        !Number.isInteger(evidence.candleCount) || evidence.candleCount <= 0
      ) return false;
      const row = attempt.windows.find((candidate) =>
        candidate.symbol === evidence.symbol && candidate.timeframe === evidence.timeframe &&
        candidate.actualFirstCandleUtc === evidence.actualFirstCandleUtc &&
        candidate.actualLastCandleUtc === evidence.actualLastCandleUtc &&
        candidate.candleCount === evidence.candleCount &&
        candidate.candleSha256 === evidence.candleSha256,
      );
      if (!row) return false;
      const key = `${row.symbol}|${row.windowId}`;
      if (!wanted.has(key) || seen.has(key)) return false;
      const first = Date.parse(evidence.actualFirstCandleUtc);
      const last = Date.parse(evidence.actualLastCandleUtc);
      if (
        !Number.isFinite(first) || !Number.isFinite(last) || first > last ||
        first % intervalMs !== 0 || last % intervalMs !== 0 ||
        expectedBarCount(first, last, intervalMs) !== evidence.candleCount
      ) return false;
      seen.add(key);
    }
    return seen.size === wanted.size;
  });
}

function exactHoldoutEvidenceLinked(input: {
  job: HeldOutProjectionJob;
  profile: StrategySearchExecutionProfile;
  artifact: HeldOutValidationArtifact;
}): boolean {
  const reservation = input.profile.heldOutValidationReservation;
  const { job, artifact } = input;
  if (!reservation) return false;
  const windows = reservation.windows?.length ? reservation.windows : [reservation.window];
  if (
    !windows.length || new Set(windows.map((window) => window.id)).size !== windows.length ||
    !sameStringSet(reservation.symbols, job.config.symbols) ||
    reservation.timeframe !== job.config.timeframe
  ) return false;

  let intervalMs: number;
  try {
    intervalMs = resolveTimeframe(reservation.timeframe).intervalMs;
  } catch {
    return false;
  }
  const expected = new Map<string, { from: number; to: number }>();
  for (const window of windows) {
    if (
      !Number.isSafeInteger(window.fromOpenTime) || !Number.isSafeInteger(window.toOpenTime) ||
      window.fromOpenTime > window.toOpenTime ||
      window.fromOpenTime % intervalMs !== 0 || window.toOpenTime % intervalMs !== 0
    ) return false;
    for (const symbol of reservation.symbols) {
      expected.set(`${window.id}|${symbol}`, { from: window.fromOpenTime, to: window.toOpenTime });
    }
  }
  const evidence = artifact.holdoutEvidence ?? [];
  const candlesByKey = artifact.holdoutCandlesByKey;
  if (
    evidence.length !== expected.size || !candlesByKey ||
    new Set(evidence.map((row) => `${row.windowId}|${row.symbol}`)).size !== expected.size
  ) return false;
  const firstHoldoutBySymbol = new Map<string, number>();
  for (const row of evidence) {
    const key = `${row.windowId}|${row.symbol}`;
    const range = expected.get(key);
    const candles = candlesByKey[`${row.symbol}|${row.windowId}`];
    if (
      !range || row.timeframe !== reservation.timeframe || row.candleSpacingVerified !== true ||
      !row.attemptId.trim() || !Number.isFinite(Date.parse(row.loadStartedAt)) ||
      Date.parse(row.loadStartedAt) <= Date.parse(artifact.candidateFrozenAt) ||
      row.requestedFromUtc !== new Date(range.from).toISOString() ||
      row.requestedToUtc !== new Date(range.to).toISOString() ||
      row.actualFirstCandleUtc !== new Date(range.from).toISOString() ||
      row.actualLastCandleUtc !== new Date(range.to).toISOString() ||
      row.candleCount !== expectedBarCount(range.from, range.to, intervalMs) ||
      !/^[a-f0-9]{64}$/i.test(row.candleSha256) ||
      !Array.isArray(candles) || candles.length !== row.candleCount ||
      hashCandleInput(candles) !== row.candleSha256 ||
      candles.some((candle, index) =>
        !Number.isFinite(candle.open) || !Number.isFinite(candle.high) ||
        !Number.isFinite(candle.low) || !Number.isFinite(candle.close) ||
        !Number.isFinite(candle.volume) ||
        candle.openTime !== range.from + index * intervalMs
      )
    ) return false;
    const first = Date.parse(row.actualFirstCandleUtc);
    firstHoldoutBySymbol.set(row.symbol, Math.min(firstHoldoutBySymbol.get(row.symbol) ?? Infinity, first));
  }
  return artifact.trainingEvidence.every((training) => {
    const last = Date.parse(training.actualLastCandleUtc);
    const firstHoldout = firstHoldoutBySymbol.get(training.symbol);
    return firstHoldout != null && Number.isFinite(last) && last < firstHoldout;
  });
}

function exactHeldOutEvaluationLinked(input: {
  job: HeldOutProjectionJob;
  profile: StrategySearchExecutionProfile;
  artifact: HeldOutValidationArtifact;
}): boolean {
  const evaluation = input.artifact.evaluation;
  const reservation = input.profile.heldOutValidationReservation;
  if (!evaluation || !reservation) return false;
  const windows = reservation.windows?.length ? reservation.windows : [reservation.window];
  const expectedKeys = new Set(windows.flatMap((window) =>
    reservation.symbols.map((symbol) => `${window.id}|${symbol}`),
  ));
  const evidenceByKey = new Map((input.artifact.holdoutEvidence ?? []).map((row) => [
    `${row.windowId}|${row.symbol}`,
    row,
  ]));
  const rows = evaluation.windows;
  const reservedWindowById = new Map(windows.map((window) => [window.id, window]));
  const keys = new Set(rows.map((row) => `${row.window.id}|${row.symbol}`));
  if (
    evaluation.candidateId !== input.artifact.candidate.candidateId ||
    evaluation.paramsHash !== input.artifact.candidate.paramsHash ||
    evaluation.timeframe !== input.job.config.timeframe ||
    canonicalReportJson(evaluation.costConfig) !== canonicalReportJson(input.profile.baseCostConfig) ||
    !sameStringSet(evaluation.symbols, input.job.config.symbols) ||
    rows.length !== expectedKeys.size || keys.size !== expectedKeys.size ||
    [...expectedKeys].some((key) => !keys.has(key)) ||
    rows.some((row) =>
      row.candidateId !== input.artifact.candidate.candidateId ||
      row.paramsHash !== input.artifact.candidate.paramsHash ||
      row.timeframe !== input.job.config.timeframe ||
      row.tradeCount !== row.metrics.trades ||
      row.window.requestedFrom !== reservedWindowById.get(row.window.id)?.fromOpenTime ||
      row.window.requestedTo !== reservedWindowById.get(row.window.id)?.toOpenTime ||
      row.window.requiredForPass !== true ||
      row.processedCandleCount !== evidenceByKey.get(`${row.window.id}|${row.symbol}`)?.candleCount ||
      row.firstProcessedOpenTime !== Date.parse(
        evidenceByKey.get(`${row.window.id}|${row.symbol}`)?.actualFirstCandleUtc ?? "",
      ) ||
      row.lastProcessedOpenTime !== Date.parse(
        evidenceByKey.get(`${row.window.id}|${row.symbol}`)?.actualLastCandleUtc ?? "",
      ) ||
      row.window.label !== windows.find((window) => window.id === row.window.id)?.label ||
      !Number.isFinite(row.durationMs) || row.durationMs < 0 ||
      !Number.isSafeInteger(row.metrics.trades) || row.metrics.trades < 0 ||
      !Number.isFinite(row.metrics.totalReturn) ||
      !Number.isFinite(row.metrics.mdd) || !Number.isFinite(row.metrics.winRate) ||
      !Number.isFinite(row.metrics.profitFactor)
    )
  ) return false;

  const minimumTrades = input.profile.passPolicy.thresholds.minTradeCount;
  const sampleSufficient = typeof minimumTrades === "number" && minimumTrades > 0 &&
    rows.every((row) => row.metrics.trades >= minimumTrades);
  const persistedMinimum = input.artifact.minimumTradesPerSymbol ?? null;
  if (
    input.artifact.sampleSufficient !== sampleSufficient ||
    persistedMinimum !== (typeof minimumTrades === "number" ? minimumTrades : null) ||
    input.artifact.status !== (sampleSufficient ? "evaluated" : "insufficient_evidence")
  ) return false;
  const latestDataCaptureAt = Math.max(...(input.artifact.holdoutEvidence ?? []).map((row) => Date.parse(row.loadStartedAt)));
  if (
    !Number.isFinite(Date.parse(evaluation.startedAt)) ||
    !Number.isFinite(Date.parse(evaluation.completedAt)) ||
    Date.parse(evaluation.startedAt) < latestDataCaptureAt ||
    Date.parse(evaluation.completedAt) < Date.parse(evaluation.startedAt) ||
    !Number.isFinite(evaluation.durationMs) || evaluation.durationMs < 0
  ) return false;
  return true;
}

const HELD_OUT_CRITERION_LABELS_KO: Record<string, string> = {
  totalReturn: "최소 수익률",
  trades: "최소 거래 수",
  winRate: "최소 승률",
  profitFactor: "최소 수익계수",
  endingBalance: "최소 종료 잔고",
  negativeMonths: "최대 손실 월 수",
  mdd: "MDD",
  "monthlyReturns.returnPct": "월별 최소 수익률",
  "monthlyReturns.dispersion": "월별 수익률 편차",
};

function formatHeldOutCriterionValue(
  metric: string,
  value: number | string | boolean | null,
): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "확인 불가";
  if (["totalReturn", "winRate", "mdd", "monthlyReturns.returnPct", "monthlyReturns.dispersion"].includes(metric)) {
    return `${(value * 100).toFixed(2)}%`;
  }
  if (metric === "trades") return `${value}회`;
  if (metric === "negativeMonths") return `${value}개월`;
  return value.toFixed(2);
}

function heldOutCriterionFailuresKo(
  evaluation: StrategySearchCandidateEvaluation,
  policy: StrategySearchExecutionProfile["passPolicy"],
): string[] {
  try {
    const result = evaluateCandidatePass({ evaluation, policy });
    return result.issues.map((issue) => {
      const windowLabel = evaluation.windows.find((window) => window.window.id === issue.windowId)?.window.label ?? "독립 구간";
      const criterionLabel = HELD_OUT_CRITERION_LABELS_KO[issue.metric] ?? "사전 평가 기준";
      return `${windowLabel} · ${issue.symbol}: ${criterionLabel} ${formatHeldOutCriterionValue(issue.metric, issue.actual)} (기준 ${formatHeldOutCriterionValue(issue.metric, issue.expected)})`;
    });
  } catch {
    // Keep the generic fail-closed explanation if stored policy issues cannot
    // be reproduced exactly from the persisted evaluation.
    return [];
  }
}

function hasFrozenSearchPassPolicy(input: {
  job: HeldOutProjectionJob;
  profile: StrategySearchExecutionProfile;
  trial: StrategySearchTrial;
}): boolean {
  const { job, profile, trial } = input;
  const identity = trial.researchEvaluationIdentity as ResearchEvaluationIdentity | null | undefined;
  if (
    !identity ||
    typeof trial.researchEvaluationHash !== "string" ||
    !trial.engineCostModel ||
    identity.paramsHash !== trial.paramsHash ||
    identity.engineCostModel !== trial.engineCostModel ||
    computeResearchEvaluationHash(identity) !== trial.researchEvaluationHash
  ) return false;

  try {
    const expectedPolicy = buildResearchEvaluationPolicy({
      passPolicy: profile.passPolicy,
      scoreWeights: profile.scoreWeights,
      costStressScenarios: profile.costStressScenarios,
      jitterConfig: profile.jitterConfig,
    });
    const expectedWindows = job.config.evaluationWindows
      .map((window) => ({
        id: window.id,
        fromOpenTime: window.fromOpenTime,
        toOpenTime: window.toOpenTime,
        requiredForPass: window.requiredForPass !== false,
      }))
      .sort((left, right) => left.id.localeCompare(right.id) || left.fromOpenTime - right.fromOpenTime);
    return identity.timeframe === job.config.timeframe &&
      identity.dataVersion === job.config.dataVersion &&
      identity.evaluationBalance === profile.balance &&
      sameStringSet(identity.symbols, job.config.symbols) &&
      canonicalReportJson(identity.windows) === canonicalReportJson(expectedWindows) &&
      canonicalReportJson(identity.evaluationPolicy?.passPolicy) ===
        canonicalReportJson(expectedPolicy.passPolicy);
  } catch {
    return false;
  }
}

export function projectAgentHeldOutValidation(input: {
  jobId: string;
  jobOwnerUserId: string | null | undefined;
  searchFinishedAt: string | null;
  job: HeldOutProjectionJob | null;
  executionProfile: StrategySearchExecutionProfile | null;
  dataEvidenceAttempts: JobDataEvidenceAttempt[];
  artifact: HeldOutValidationArtifact | null;
  artifactReadFailed?: boolean;
  previouslyExposed?: boolean;
  reuseAvailabilityUnavailable?: boolean;
  trials: StrategySearchTrial[];
}): AgentHeldOutValidation {
  const reservationConfig = input.executionProfile?.heldOutValidationReservation ?? null;
  let reservation: AgentHeldOutValidation["reservation"] = null;
  let reservationReadFailed = false;
  if (reservationConfig) {
    try {
        const windows = reservationConfig.windows?.length
          ? reservationConfig.windows
          : [reservationConfig.window];
        reservation = {
          symbols: [...reservationConfig.symbols],
          timeframe: reservationConfig.timeframe,
          fromUtc: new Date(windows[0]!.fromOpenTime).toISOString(),
          toUtc: new Date(windows[windows.length - 1]!.toOpenTime).toISOString(),
          windows: windows.map((window) => ({
            id: window.id,
            label: window.label,
            fromUtc: new Date(window.fromOpenTime).toISOString(),
            toUtc: new Date(window.toOpenTime).toISOString(),
          })),
        };
    } catch {
      reservationReadFailed = true;
    }
  }
  const base = {
    recommendationEligible: false as const,
    chronologicalSplitProven: false,
    reservation,
    candidate: null,
    sampleSufficient: null,
    riskCriteriaPassed: null,
    minimumTradesPerSymbol: null,
    failedCriteriaKo: [],
    holdoutEvidence: [] as AgentHeldOutValidation["holdoutEvidence"],
    evaluatedWindows: [] as AgentHeldOutValidation["evaluatedWindows"],
    unavailableReasonKo: null as string | null,
  };
  if (reservationReadFailed) {
    return {
      ...base,
      status: "unavailable",
      unavailableReasonKo: "예약된 독립 검증 구간을 안전하게 확인할 수 없습니다.",
    };
  }
  if (!reservation) return { ...base, status: "not_reserved" };
  if (input.artifactReadFailed) {
    return {
      ...base,
      status: "unavailable",
      unavailableReasonKo: "저장된 독립 검증 기록을 무결하게 읽지 못했습니다.",
    };
  }
  const artifact = input.artifact;
  if (
    input.reuseAvailabilityUnavailable ||
    (input.previouslyExposed && (!artifact || !artifact.holdoutEvidence?.length))
  ) {
    return {
      ...base,
      status: "unavailable",
      unavailableReasonKo: input.reuseAvailabilityUnavailable
        ? "예약 구간의 재사용 여부를 안전하게 확인할 수 없어 독립 검증을 보류합니다."
        : HELD_OUT_WINDOW_ALREADY_EXPOSED_MESSAGE,
    };
  }
  if (!artifact) return { ...base, status: "reserved" };

  const job = input.job;
  const profile = input.executionProfile;
  if (
    !job || !profile || !reservationConfig || job.id !== input.jobId || job.ownerUserId !== input.jobOwnerUserId ||
    job.status !== "completed" || !job.startedAt || !job.finishedAt ||
    job.finishedAt !== input.searchFinishedAt || reservationConfig.sourceJobId !== job.id ||
    reservationConfig.createdAt !== job.createdAt || Date.parse(reservationConfig.createdAt) > Date.parse(job.startedAt) ||
    artifact.searchStartedAt !== job.startedAt || artifact.searchCompletedAt !== job.finishedAt ||
    !Number.isFinite(Date.parse(artifact.candidateFrozenAt)) ||
    Date.parse(artifact.candidateFrozenAt) <= Date.parse(job.finishedAt) ||
    artifact.recommendationEligible !== false || artifact.jobId !== job.id ||
    artifact.ownerUserId !== job.ownerUserId || artifact.reservationId !== reservationConfig.reservationId ||
    crypto.createHash("sha256").update(JSON.stringify(artifact.candidate)).digest("hex") !== artifact.candidateSnapshotSha256 ||
    computeParamsHash(artifact.candidate.params) !== artifact.candidate.paramsHash ||
    !exactTrainingEvidenceLinked({ job, attempts: input.dataEvidenceAttempts, artifact })
  ) {
    return {
      ...base,
      status: "unavailable",
      unavailableReasonKo: "독립 검증 기록을 현재 탐색·데이터·후보에 안전하게 연결할 수 없습니다.",
    };
  }

  const candidateTrial = input.trials.find(
    (trial) =>
      trial.jobId === job.id &&
      trial.candidateId === artifact.candidate.candidateId &&
      trial.iteration === artifact.candidate.iteration &&
      trial.paramsHash === artifact.candidate.paramsHash &&
      trial.passed &&
      computeParamsHash(trial.params) === trial.paramsHash,
  );
  if (!candidateTrial) {
    return {
      ...base,
      status: "unavailable",
      unavailableReasonKo: "독립 검증 기록을 현재 소유자·탐색·합격 후보에 안전하게 연결할 수 없습니다.",
    };
  }
  const frozenSearchPolicyVerified = hasFrozenSearchPassPolicy({
    job,
    profile,
    trial: candidateTrial,
  });
  const heldOutEngineMatchesFrozenProfile = candidateTrial.engineCostModel === "safe_execution_price_v1" ||
    candidateTrial.engineCostModel === resolveEventSequenceCostModel(profile.eventSequenceCostModel);

  if (
    artifact.status === "data_captured" ||
    artifact.status === "evaluated" || artifact.status === "insufficient_evidence"
  ) {
    if (!exactHoldoutEvidenceLinked({ job, profile, artifact })) {
      return {
        ...base,
        status: "unavailable",
        unavailableReasonKo: "예약 독립 구간의 실제 캔들 증거를 완전하게 확인할 수 없습니다.",
      };
    }
  }
  if (
    (artifact.status === "candidate_frozen" && (artifact.evaluation || artifact.holdoutEvidence?.length)) ||
    (artifact.status === "data_captured" && (
      artifact.evaluation || artifact.sampleSufficient != null || artifact.minimumTradesPerSymbol != null
    )) ||
    ((artifact.status === "evaluated" || artifact.status === "insufficient_evidence") &&
      !exactHeldOutEvaluationLinked({ job, profile, artifact }))
  ) {
    return {
      ...base,
      status: "unavailable",
      unavailableReasonKo: "독립 검증 평가와 저장된 후보·구간 설정이 일치하지 않습니다.",
    };
  }

  const evaluation: StrategySearchCandidateEvaluation | null = artifact.evaluation ?? null;
  let riskCriteriaPassed: boolean | null = null;
  let failedCriteriaKo: string[] = [];
  if (
    evaluation && frozenSearchPolicyVerified && heldOutEngineMatchesFrozenProfile &&
    (artifact.status === "evaluated" || artifact.status === "insufficient_evidence")
  ) {
    try {
      const passResult = evaluateCandidatePass({ evaluation, policy: profile.passPolicy });
      riskCriteriaPassed = passResult.passed;
      failedCriteriaKo = heldOutCriterionFailuresKo(evaluation, profile.passPolicy);
    } catch {
      riskCriteriaPassed = null;
    }
  }
  return {
    ...base,
    status: artifact.status,
    candidate: {
      evidenceRef: `trial:${input.jobId}#${artifact.candidate.iteration}`,
      iteration: artifact.candidate.iteration,
      paramsHash: artifact.candidate.paramsHash,
    },
    sampleSufficient: artifact.sampleSufficient ?? null,
    riskCriteriaPassed,
    minimumTradesPerSymbol: artifact.minimumTradesPerSymbol ?? null,
    failedCriteriaKo,
    holdoutEvidence: (artifact.holdoutEvidence ?? []).map((evidence) => ({
      windowId: evidence.windowId,
      symbol: evidence.symbol,
      timeframe: evidence.timeframe,
      actualFirstCandleUtc: evidence.actualFirstCandleUtc,
      actualLastCandleUtc: evidence.actualLastCandleUtc,
      candleCount: evidence.candleCount,
      candleSha256: evidence.candleSha256,
      candleSpacingVerified: evidence.candleSpacingVerified,
    })),
    evaluatedWindows: (evaluation?.windows ?? []).map((window) => ({
      windowId: window.window?.id ?? "heldout-validation",
      windowLabel: window.window?.label ?? "독립 검증 구간",
      symbol: window.symbol,
      timeframe: window.timeframe,
      tradeCount: window.metrics.trades,
      processedCandleCount: window.processedCandleCount,
      totalReturn: window.metrics.totalReturn,
      mdd: window.metrics.mdd,
      winRate: window.metrics.winRate,
      profitFactor: window.metrics.profitFactor,
    })),
    chronologicalSplitProven:
      artifact.status === "data_captured" ||
      artifact.status === "evaluated" ||
      artifact.status === "insufficient_evidence",
  };
}

export interface AgentResearchReport {
  schemaVersion: 1;
  reportId: string;
  source: { jobId: string; status: string; createdAt: string; finishedAt: string | null };
  /** Persisted per-job limits and observed active runtime; compute USD is intentionally unpriced. */
  execution?: {
    depthProfile: StrategySearchPlan["depthProfile"] | null;
    candidateBudget: number | null;
    maxExperiments: number | null;
    stageBatchSize: number | null;
    maxRuntimeMs: number | null;
    runtimeLimitStatus: "configured" | "not_set" | "unavailable";
    activeElapsedMs: number | null;
    computeCostUsd: null;
    computeCostStatus: "not_priced";
  };
  objective: {
    searchName: string | null;
    userObjectiveKo: string | null;
    rankingBasis: {
      labelKo: string;
      scopeKo: string;
      finalReviewKo: string;
    };
    unavailableReasonKo: string;
  };
  /** Owner-verified, point-in-time Paper source evidence for a follow-up Search. */
  paperResearchBasis: PaperResearchBasisSnapshot | null;
  /** Owner-verified, point-in-time Backtest source evidence for a follow-up Search. */
  backtestResearchBasis: BacktestResearchBasisSnapshot | null;
  /** Owner-verified source identity for a strategy-originated follow-up Search. */
  strategyResearchBasis: StrategyResearchBasisSnapshot | null;
  settingProvenance: {
    status: "partial" | "unavailable" | "mismatch";
    explicitRequirements: SearchObjectiveSettingProvenance["explicitRequirements"];
    knownDefaults: SearchObjectiveSettingProvenance["knownDefaults"];
    settingSources: SearchObjectiveSettingProvenance["settingSources"];
    unresolvedRequirements: string[];
    otherSettingsSource: "not_recorded" | "unknown";
  };
  /** Search-family linkage only; these natural-language proposals remain untested. */
  researchHypotheses: Array<{
    titleKo: string;
    hypothesisKo: string;
    rationaleKo: string;
    testablePredictionKo: string;
    falsificationCriteriaKo: string;
    assumptionsKo: string[];
    patternSpaceId?: string;
    origin?: "provider_model" | "local_fallback";
    patternSpaceLabelKo: string | null;
    searchEvaluatedCount: number | null;
    searchSpaceStatus: string;
    /** Direct saved-trial attribution; null unless every valid trial is attributable. */
    searchSpaceEvidence: {
      coverage: "complete" | "partial" | "unavailable" | "not_mapped";
      evaluatedTrialCount: number | null;
      gatePassedTrialCount: number | null;
    };
    /** Present only for an exact, deterministic Search-gate-count prediction. */
    outcomeEvaluation?: ReturnType<typeof evaluateSearchFamilyGatePassHypothesis>;
    status: "untested";
  }>;
  scope: {
    symbols: string[];
    timeframe: string;
    analysisStartUtc: string | null;
    analysisEndUtc: string | null;
    /** Exact configured Search windows, retained for candidate-to-Backtest binding. */
    evaluationWindows?: Array<{
      id: string;
      fromOpenTime: number;
      toOpenTime: number;
    }>;
    evaluationWindowIds: string[];
    dataVersion: string;
    searchVersion: string;
  };
  dataEvidence: {
    status: "captured" | "partial" | "missing";
    attempts: Array<{
      attemptId: string;
      source: JobDataEvidenceAttempt["source"];
      dataVersion: string;
      status: JobDataEvidenceAttempt["status"];
      startedAt: string;
      updatedAt: string;
      windows: JobDataEvidenceAttempt["windows"];
    }>;
  };
  outcome: ResearchResultsSummary["outcome"];
  experiments: {
    persistedTrialCount: number;
    evaluatedCount: number | null;
    gatePassedCount: number;
    unverifiedIdentityCount: number;
    incompleteEvaluationCount: number;
    rejectedTrialCount: number;
    /** Search representative cards passing internal gates; never an AI recommendation. */
    searchGateCandidateCount: number | null;
    failedTrialCountWithoutCustomerReason: number;
    rejectionReasons: Array<{ code: string; labelKo: string; count: number }>;
  };
  /** Frozen Search gate thresholds copied from the authoritative execution profile. */
  appliedSearchGateCriteria: Array<{
    labelKo: string;
    value: number;
    format: "percent" | "drawdown" | "count" | "decimal";
  }> | null;
  candidates: Array<{
    evidenceRef: string;
    /** One-based rank in the exact persisted Results Top-10 source list. */
    rank: number;
    iteration: number;
    paramsHash: string;
    name: string;
    searchSpaceLabelKo: string | null;
    /** Full configured market set; `symbol` remains the compatibility primary-market alias. */
    symbols: string[];
    symbol: string;
    timeframe: string;
    status: "search_gate_qualified" | "review_only";
    /** Exact persisted eligibility checked by the reserved validation executor. */
    reservedValidationEligible: boolean;
    metrics: {
      totalReturn: number | null;
      mdd: number | null;
      tradeCount: number | null;
      winRate: number | null;
      profitFactor: number | null;
      totalCost: number | null;
    };
    /** Exact persisted results per market/window; never aggregated across markets. */
    marketResults?: Array<{
      symbol: string;
      windowId: string;
      windowLabel: string | null;
      requestedFrom: number | null;
      requestedTo: number | null;
      requiredForPass: boolean | null;
      totalReturn: number | null;
      mdd: number | null;
      tradeCount: number | null;
      winRate: number | null;
      profitFactor: number | null;
      totalCost: number | null;
    }>;
    stressPassed: boolean | null;
    jitterPassed: boolean | null;
    /** Exact count from persisted candidate-bound cost-stress scenario rows. */
    costStressEvidence?: CostStressEvidenceSummary;
    /** Persisted, hash-verified candidate-specific Search sensitivity evidence. */
    parameterSensitivityEvidence?: ParameterSensitivityEvidenceSummary;
    /** Candidate-specific cost guard used by canonical Backtest parity checks. */
    costGuardK?: number | null;
    engineCostModel: string | null;
    reviewEligibility: boolean;
    reviewBlockers: CandidateReviewBlocker[];
    ownerReviewDisposition?: "excluded_from_review" | "unavailable";
  }>;
  /** Evaluated persisted trials that failed Search gates; never recommendation candidates. */
  rejectedTrials: Array<{
    evidenceRef: string;
    attempt: number;
    name: string;
    searchSpaceLabelKo: string | null;
    symbols: string[];
    timeframe: string;
    rejectionReasonsKo: string[];
    costStressStatus: "passed" | "failed" | "partial" | "not_recorded";
    costStressEvidence?: CostStressEvidenceSummary;
    parameterSensitivityStatus: "passed" | "failed" | "not_recorded";
    parameterSensitivityEvidence?: {
      sampleCount: number;
      passedSampleCount: number;
      minimumPassRate: number;
      observedPassRate: number;
      maximumAllowedDropRatio: number;
      observedMaximumDropRatio: number;
      dropBasisKo: string;
    };
    /** Exact persisted per-market/window metrics; never an aggregate or recommendation candidate. */
    marketResults?: Array<{
      symbol: string;
      windowId: string;
      windowLabel: string | null;
      requestedFrom: number | null;
      requestedTo: number | null;
      requiredForPass: boolean | null;
      totalReturn: number | null;
      mdd: number | null;
      tradeCount: number | null;
      winRate: number | null;
      profitFactor: number | null;
      totalCost: number | null;
    }>;
  }>;
  linkedBacktests: LinkedResearchBacktest[];
  validation: {
    status: "INSUFFICIENT_EVIDENCE" | "SUFFICIENT_FOR_USER_REVIEW";
    /** Search-summary CSCV derived from complete persisted candidate × window evidence. Diagnostic only. */
    overfittingDiagnostic?: ResearchResultsSummary["cscvEvidence"];
    checks: {
      searchCostStress: "passed" | "failed" | "partial" | "not_run";
      searchParameterJitter: "passed" | "failed" | "partial" | "not_run";
      savedBacktest: "present" | "not_found_in_bounded_scan";
      chronologicalTrainTestSplit: "passed" | "not_proven";
      untouchedOutOfSample: "present" | "not_proven";
      walkForward: "not_proven" | WalkForwardRunState["status"];
      marketRegimeCoverage: "not_proven" | "insufficient_evidence" | "passed";
      tradeSampleSufficiency: "passed" | "failed" | "not_proven";
      heldOutRiskCriteria: "passed" | "failed" | "not_proven";
      lookAheadBias: "passed" | "not_proven";
      riskConcentration: "not_proven" | "insufficient_evidence" | "failed" | "passed";
      inputDataSnapshot: "captured" | "partial" | "not_proven";
    };
    marketRegimeEvidence: {
      protocolVersion: string;
      sampleRuleKo: string;
      candidates: Array<{
        evidenceRef: string;
        name: string;
        symbols: string[];
        symbol: string;
        timeframe: string;
        evidenceStatus: "verified" | "unavailable";
        /** Configured symbol × evaluation-window pair count; null when job scope is invalid. */
        expectedWindowCount: number | null;
        /** Count of distinct individually verified pairs; not a completeness claim. */
        verifiedWindowCount: number;
        windows: Array<{
          windowId: string;
          symbol: string;
          timeframe: string;
          tradeCount: number;
          classifiedTradeCount: number;
          unclassifiedTradeCount: number;
          regimes: MarketRegimeWindowEvidence["regimes"];
        }>;
      }>;
    };
    riskConcentrationEvidence: {
      protocolVersion: string;
      ruleKo: string;
      candidates: Array<{
        evidenceRef: string;
        name: string;
        symbols: string[];
        symbol: string;
        timeframe: string;
        evidenceStatus: "verified" | "unavailable";
        /** Configured symbol × evaluation-window pair count; null when job scope is invalid. */
        expectedWindowCount: number | null;
        /** Count of distinct individually verified pairs; not a completeness claim. */
        verifiedWindowCount: number;
        windows: Array<{
          windowId: string;
          symbol: string;
          timeframe: string;
          activeMonthCount: number;
          positiveMonthCount: number;
          positiveNetPnlUsdt: number;
          largestPositiveMonthNetPnlUsdt: number;
          largestPositiveMonthShare: number | null;
          status: RiskConcentrationEvidence["status"];
        }>;
      }>;
    };
    missingEvidenceKo: string[];
  };
  heldOutValidation: AgentHeldOutValidation;
  /** Optional for historical reports; this comparison never selects a winner. */
  heldOutCandidateSetValidation?: AgentHeldOutCandidateSetValidation | null;
  walkForward: AgentWalkForwardEvidence | null;
  walkForwardReservation: AgentWalkForwardReservation | null;
  costAssumptions: StrategySearchExecutionProfile["baseCostConfig"] | null;
  providerModelUsage: ProviderUsageResearchJobSummary | null;
  recommendation: {
    status: "NO_RECOMMENDATION" | "CANDIDATE_SHORTLIST";
    policyStatus: "defined";
    policyVersion: typeof RESEARCH_REVIEW_PARETO_POLICY_VERSION;
    recommendationKind: "NO_RECOMMENDATION" | "RECOMMEND_FOR_USER_REVIEW" | "COMPARE_OPTIONS";
    recommendedEvidenceRef: string | null;
    policyExplanationKo: string;
    candidateEvidenceRefs: string[];
    /** Search-gate candidates eligible for later independent validation only. */
    validationCandidateEvidenceRefs: string[];
    rationaleKo: string[];
    nextActionKo: string;
  };
  candidateReviewPolicy: {
    version: typeof CANDIDATE_REVIEW_POLICY_VERSION;
    eligibleCandidateEvidenceRefs: string[];
    assessments: Array<{
      evidenceRef: string;
      eligibleForUserReview: boolean;
      blockers: CandidateReviewBlocker[];
    }>;
  };
  /** Owner-specific review state; does not alter evidence eligibility. */
  ownerReviewState?: "available" | "unavailable";
  limitationsKo: string[];
  evidenceRefs: string[];
  backtestScan: { limit: number; limitReached: boolean };
}

export interface AgentResearchReportCustomerView {
  /** True only for the reserved first-run synthetic fixture job. */
  isDemoFixture: boolean;
  searchName: string | null;
  objectiveKo: string | null;
  rankingBasis?: AgentResearchReport["objective"]["rankingBasis"];
  /** Optional for older persisted turns. Null means unavailable, not zero. */
  execution?: AgentResearchReport["execution"];
  paperFollowUpEvidence?: {
    paperSessionId: string;
    strategyName: string;
    symbol: string;
    timeframe: string;
    capturedAt: string;
    sessionUpdatedAt: string;
    operationalState?: PaperResearchBasisSnapshot["operationalState"];
    paperMetrics: PaperResearchBasisSnapshot["paperMetrics"];
    backtestBaseline: PaperResearchBasisSnapshot["backtestBaseline"];
  } | null;
  backtestFollowUpEvidence?: {
    backtestRunId: string;
    strategyName: string;
    symbol: string;
    timeframe: string;
    period: BacktestResearchBasisSnapshot["period"];
    completedAt: string;
    engineVersion: string;
    dataEvidence: BacktestResearchBasisSnapshot["dataEvidence"];
    metrics: BacktestResearchBasisSnapshot["metrics"];
  } | null;
  /** Descriptive source context only; internal IDs and hashes are not customer data. */
  strategyFollowUpEvidence?: {
    strategyName: string;
    strategyType: string;
  } | null;
  settingProvenance: AgentResearchReport["settingProvenance"];
  researchHypotheses?: Array<{
    titleKo: string;
    hypothesisKo: string;
    rationaleKo: string;
    testablePredictionKo: string;
    falsificationCriteriaKo: string;
    assumptionsKo: string[];
    patternSpaceLabelKo: string;
    origin?: "provider_model" | "local_fallback";
    searchEvaluatedCount: number | null;
    searchSpaceStatusKo: string;
    searchSpaceEvidence?: AgentResearchReport["researchHypotheses"][number]["searchSpaceEvidence"];
    outcomeEvaluation?: Omit<
      NonNullable<AgentResearchReport["researchHypotheses"][number]["outcomeEvaluation"]>,
      "rule"
    >;
    status: "untested";
  }>;
  scope: {
    symbols: string[];
    timeframe: string;
    analysisStartUtc: string | null;
    analysisEndUtc: string | null;
  };
  /** Customer-safe input provenance; internal attempt ids and candle hashes stay server-side. */
  dataEvidence?: {
    status: AgentResearchReport["dataEvidence"]["status"];
    sourceLabelKo: string | null;
    windows: Array<{
      symbol: string;
      timeframe: string;
      windowNumber: number;
      requestedFromUtc: string;
      requestedToUtc: string;
      actualFirstCandleUtc: string | null;
      actualLastCandleUtc: string | null;
      candleCount: number;
    }>;
  };
  outcomeKo: string;
  experiments: {
    persistedTrialCount: number;
    evaluatedCount: number | null;
    gatePassedCount: number;
    unverifiedIdentityCount: number;
    incompleteEvaluationCount: number;
    rejectedTrialCount: number;
    /** Failed persisted attempts with no allowlisted customer-facing cause. */
    unclassifiedFailureCount: number;
    rejectionReasons: Array<{ labelKo: string; count: number }>;
  };
  /** Null for historical reports whose execution profile is unavailable. */
  searchGateCriteria: Array<{
    labelKo: string;
    value: number;
    format: "percent" | "drawdown" | "count" | "decimal";
  }> | null;
  candidates: Array<{
    rank: number;
    /** Exact persisted Search detail link; raw trial identity stays out of the customer projection. */
    /** Opaque stable identity for owner-bound review actions; not an authorization token. */
    reviewToken: string;
    name: string;
    /** Full configured market set; `symbol` remains the compatibility primary-market alias. */
    symbols?: string[];
    symbol: string;
    timeframe: string;
    searchSpaceLabelKo?: string | null;
    /** Search's own gate state, separate from point-in-time independent validation. */
    searchGatePassed?: boolean;
    statusKo: string;
    /** Allowlisted customer label; internal engine identifiers are never projected. */
    executionModelLabelKo?: string;
    /** Mirrors the persisted Search finalRecommendable guard used by held-out execution. */
    reservedValidationEligible?: boolean;
    reviewEligibilityKo?: string;
    recommendationSelectionKo?: string;
    reviewBlockersKo?: string[];
    /** Exact report-bound completed Backtest and registered strategy exist; still requires two Paper approvals. */
    paperPreparationAvailable?: boolean;
    /** Customer-facing distinction from Search qualification and Paper-start authorization. */
    paperPreparationStatusKo?: string;
    paperPreparationReasonKo?: string | null;
    /** Candidate-bound checks from the Search trial; not independent validation. */
    searchChecks?: {
      costStress: "passed" | "failed" | "partial" | "not_recorded";
      parameterJitter: "passed" | "failed" | "not_recorded";
    };
    costStressEvidence?: CostStressEvidenceSummary;
    parameterSensitivityEvidence?: ParameterSensitivityEvidenceSummary;
    metrics: AgentResearchReport["candidates"][number]["metrics"];
    marketResults?: Array<{
      symbol: string;
      windowNumber: number;
      windowLabel: string | null;
      requestedFromUtc: string | null;
      requestedToUtc: string | null;
      requiredForPass: boolean | null;
      totalReturn: number | null;
      mdd: number | null;
      tradeCount: number | null;
      winRate: number | null;
      profitFactor: number | null;
      totalCost: number | null;
    }>;
  }>;
  recommendationDecision: {
    kind: AgentResearchReport["recommendation"]["recommendationKind"];
    candidateRank: number | null;
  };
  /** Optional for previously persisted conversation turns created before this projection existed. */
  rejectedTrials?: Array<{
    attempt: number;
    name: string;
    searchSpaceLabelKo?: string | null;
    symbols: string[];
    timeframe: string;
    statusKo: "탐색 내부 기준 미통과";
    rejectionReasonsKo: string[];
    searchChecks: {
      costStress: "passed" | "failed" | "partial" | "not_recorded";
      parameterSensitivity: "passed" | "failed" | "not_recorded";
    };
    costStressEvidence?: CostStressEvidenceSummary;
    parameterSensitivityEvidence?: {
      sampleCount: number;
      passedSampleCount: number;
      minimumPassRate: number;
      observedPassRate: number;
      maximumAllowedDropRatio: number;
      observedMaximumDropRatio: number;
      dropBasisKo: string;
    };
    /** Per-market/window evidence only; unavailable when saved rows are incomplete. */
    marketResults?: Array<{
      symbol: string;
      windowNumber: number;
      windowLabel: string | null;
      requestedFromUtc: string | null;
      requestedToUtc: string | null;
      requiredForPass: boolean | null;
      totalReturn: number | null;
      mdd: number | null;
      tradeCount: number | null;
      winRate: number | null;
      profitFactor: number | null;
      totalCost: number | null;
    }>;
  }>;
  linkedBacktests: Array<{
    candidateRank: number;
    /** Owner-scoped record identity used only for an explicit Paper follow-up selection. */
    backtestRunId: string;
    paperPreparationSelectable: boolean;
    paperPreparationSelectionRequired: boolean;
    /** Optional for older saved customer-view turns. */
    paperPreparationReasonKo?: string | null;
    requestedFromUtc: string | null;
    requestedToUtc: string | null;
    candidateName: string;
    symbols: string[];
    timeframe: string;
    actualFirstCandleTime: string | null;
    actualLastCandleTime: string | null;
    createdAt: string;
    statusKo: string;
    dataSourceLabel: "Binance 과거 데이터";
    totalReturn: number | null;
    mdd: number | null;
    tradeCount: number | null;
    profitFactor: number | null;
    totalCostUsdt: number | null;
    feeRate: number | null;
    slippageRate: number | null;
  }>;
  validation: {
    statusKo: string;
    checks: Array<{ labelKo: string; statusKo: string }>;
    missingEvidenceKo: string[];
    /** Optional for older persisted report turns. Never an eligibility or approval result. */
    overfittingDiagnostic?: CustomerOverfittingDiagnostic;
    marketRegimeEvidence: {
      protocolVersion: string;
      sampleRuleKo: string;
      candidates: Array<Omit<AgentResearchReport["validation"]["marketRegimeEvidence"]["candidates"][number], "evidenceRef">>;
    };
    riskConcentrationEvidence: {
      protocolVersion: string;
      ruleKo: string;
      candidates: Array<Omit<AgentResearchReport["validation"]["riskConcentrationEvidence"]["candidates"][number], "evidenceRef">>;
    };
  };
  candidateReviewPolicy?: {
    version: typeof CANDIDATE_REVIEW_POLICY_VERSION;
    eligibleCandidateCount: number;
    summaryKo: string;
    criteriaKo: string[];
  };
  ownerReviewState?: "available" | "unavailable";
  heldOutValidation: {
    statusKo: string;
    candidate: { rank: number; name: string; symbol: string; timeframe: string; searchSpaceLabelKo?: string | null } | null;
    /** Public Results rank positions for the exact persisted compatibility-group champions. */
    eligibleCandidateRanks?: number[];
    sampleSufficient: boolean | null;
    riskCriteriaPassed: boolean | null;
    minimumTradesPerSymbol: number | null;
    failedCriteriaKo?: string[];
    evaluatedWindows: AgentHeldOutValidation["evaluatedWindows"];
    capturedWindowCount: number;
  };
  /** Optional for older persisted turns; exact candidate identities stay server-side. */
  heldOutCandidateSetValidation?: AgentHeldOutCandidateSetValidation | null;
  walkForward: null | {
    statusKo: string;
    foldCount: number;
    candidateParameterConsistencyKo: string;
    folds: Array<{
      foldNumber: number;
      statusKo: string;
      sampleSufficient: boolean | null;
      riskCriteriaPassed: boolean | null;
      holdoutEvidenceCaptured: boolean;
    verifiedResults?: Array<{
      symbol: string;
      trades: number;
      totalReturn: number;
      mdd: number;
      profitFactor: number | null;
    }>;
      searchGateSummary?: WalkForwardSearchGateSummary;
      candidate: { name: string; symbols: string[]; timeframe: string } | null;
      trainingFromUtc: string;
      trainingToUtc: string;
      testFromUtc: string;
      testToUtc: string;
    }>;
  };
  walkForwardReservation: null | {
    statusKo: string;
    foldCount: number;
    totalScheduledCandles: number;
    acceptance: AgentWalkForwardReservation["acceptance"];
    maxTotalExperiments: number;
    maxRuntimeMsPerFold: number;
    recommendationEligible: false;
  };
  costAssumptions: {
    feeRate: number;
    slippageRate: number;
    fundingRate: number;
    fundingApplied: boolean;
    spreadRate: number;
    spreadApplied: boolean;
  } | null;
  providerModelUsage: {
    attributionStatus: ProviderUsageResearchJobSummary["attributionStatus"];
    requestCount: number;
    /** Optional for projections persisted before usage-coverage fields were exposed. */
    usageReportedCount?: number;
    /** Optional for projections persisted before usage-coverage fields were exposed. */
    usageUnavailableCount?: number;
    /** Per-direction coverage for token totals; absent in older persisted reports. */
    inputTokenReportedCount?: number;
    outputTokenReportedCount?: number;
    inputTokens: number;
    outputTokens: number;
    /** Optional for older persisted report projections. */
    cachedInputTokens?: number;
    /** Optional coverage count for provider-reported cache input usage. */
    cachedInputTokenReportedCount?: number;
    estimatedCostUsd: number | null;
    estimatedCostStatus: ProviderUsageResearchJobSummary["estimatedCostStatus"];
    estimateUnavailableRequestCount: number;
    estimatedPricingAsOf: string | null;
    estimatedPricingSources: string[];
    actualCostUsd: null;
  } | null;
  recommendationPolicyKo: string;
  recommendationPolicyVersion?: typeof RESEARCH_REVIEW_PARETO_POLICY_VERSION;
  nextActionKo: string;
  /** Optional for previously persisted report projections written before this field was exposed. */
  limitationsKo?: string[];
}

const PAPER_PREPARATION_BLOCK_LABELS_KO = {
  report_unavailable: "탐색 보고서 연결을 확인할 수 없어 Paper 준비를 보류합니다.",
  demo_fixture: "데모 예시 데이터는 Paper 준비 대상이 아니므로 보류합니다.",
  not_shortlisted: "사용자 검토 목록에 포함되지 않아 Paper 준비를 보류합니다.",
  review_unavailable: "개인 검토 상태를 확인할 수 없어 Paper 준비를 보류합니다.",
  review_excluded: "사용자가 검토 목록에서 제외해 Paper 준비를 보류합니다.",
  review_ineligible: "사용자 검토 기준을 충족하지 않아 Paper 준비를 보류합니다.",
  candidate_identity_incomplete: "단일 종목·타임프레임 후보 정보가 완전하지 않아 Paper 준비를 보류합니다.",
  backtest_missing: "후보와 연결된 완료 백테스트 및 저장 전략을 확인해야 Paper 준비 계획을 만들 수 있습니다.",
  backtest_ambiguous: "후보에 연결된 완료 백테스트가 여러 건입니다. 아래에서 Paper 준비 근거로 사용할 실행 하나를 선택하세요.",
  backtest_selection_invalid: "선택한 실행이 이 후보의 정확한 탐색 기간·저장 근거와 일치하지 않아 Paper 준비를 보류합니다.",
  backtest_cost_mismatch: "선택한 백테스트의 비용 가정이 탐색 검증 기준과 달라 Paper 준비를 보류합니다.",
  backtest_window_unverified: "탐색의 정확한 평가 기간을 확인할 수 없어 Paper 준비를 보류합니다.",
} as const;

type ReportJob = Pick<
  StrategySearchJobDetail,
  | "id"
  | "status"
  | "createdAt"
  | "finishedAt"
  | "analysisStartUtc"
  | "analysisEndUtc"
  | "elapsedMs"
  | "maxRuntimeMs"
  | "symbols"
  | "timeframe"
  | "config"
  | "searchVersion"
>;

type ReportSummary = Pick<
  ResearchResultsSummary,
  | "jobId"
  | "status"
  | "outcome"
  | "counts"
  | "rankingObjective"
  | "rankingObjectiveLabelKo"
  | "cscvEvidence"
  | "top10"
  | "representatives"
  | "selectionSummary"
  | "provenanceNote"
>;

export type CustomerOverfittingDiagnostic =
  | {
      status: "available";
      methodLabelKo: "CSCV · 복리 순수익 v2" | "CSCV · 복리 순수익" | "CSCV · 복리 순수익 · 이전 계산";
      candidateCount: number;
      partitionCount: number;
      splitCount: number;
      /** v2 expected weight; v1 persisted turns may contain only the legacy count. */
      belowMedianSplitWeight?: number;
      belowMedianSplitCount?: number;
      pbo: number;
      interpretationKo: string;
    }
  | { status: "unavailable"; explanationKo: string };

const CSCV_INTERPRETATION_KO =
  "가능한 시계열 반반 분할마다 선택 구간의 복리 순수익이 가장 높았던 후보를 나머지 평가 구간에 적용합니다. 동률 후보는 동일 확률로 선택한다고 보고, 평가 순위가 후보 중앙값 미만일 확률을 분할별로 평균합니다. Sharpe 기반 PBO가 아닙니다.";

function customerOverfittingDiagnostic(
  evidence: ResearchResultsSummary["cscvEvidence"] | null | undefined,
): CustomerOverfittingDiagnostic | undefined {
  // Legacy persisted report summaries predate the CSCV projection. Preserve
  // their shape rather than manufacturing an unavailable reason.
  if (!evidence) return undefined;
  if (evidence.available) {
    return {
      status: "available",
      methodLabelKo: "CSCV · 복리 순수익 v2",
      candidateCount: evidence.candidateCount,
      partitionCount: evidence.partitionCount,
      splitCount: evidence.splitCount,
      belowMedianSplitWeight: evidence.belowMedianSplitWeight,
      pbo: evidence.pbo,
      interpretationKo: CSCV_INTERPRETATION_KO,
    };
  }
  const explanationKo: Record<typeof evidence.reason, string> = {
    insufficient_candidates: "고유 후보가 2개 미만이라 계산할 수 없습니다.",
    insufficient_partitions: "균등하게 이어지는 시계열 구간이 4개 미만이거나 짝수가 아니어서 계산할 수 없습니다.",
    split_budget_exceeded: "필요한 분할 수가 계산 상한을 넘어 CSCV를 실행하지 않았습니다.",
    evaluation_budget_exceeded: "CSCV 계산 예산을 넘어 진단을 실행하지 않았습니다.",
    invalid_identity: "후보 또는 기간 식별이 유효하지 않아 진단을 보류했습니다.",
    invalid_partitions: "기간 분할이 CSCV의 시간순·동일 길이 조건을 충족하지 않아 진단을 보류했습니다.",
    misaligned_matrix: "후보별 기간 결과가 맞춰지지 않아 진단을 보류했습니다.",
    invalid_return: "유효한 기간 수익률을 확인하지 못해 진단을 보류했습니다.",
    job_not_completed: "탐색이 완료되지 않아 진단을 보류했습니다.",
    unsupported_search_protocol: "현재 탐색 프로토콜은 CSCV 진단을 지원하지 않습니다.",
    multi_symbol_job: "여러 종목 결과를 결합하는 CSCV 정책이 없어 진단을 보류했습니다.",
    missing_data_evidence: "기간별 입력 데이터 증거가 없어 진단을 보류했습니다.",
    unverified_data_coverage: "기간별 입력 데이터 전체 범위를 확인할 수 없어 진단을 보류했습니다.",
    incomplete_trial_evidence: "모든 후보의 전체 기간 결과를 확인할 수 없어 진단을 보류했습니다.",
  };
  return { status: "unavailable", explanationKo: explanationKo[evidence.reason] };
}

function hasCompleteJobInputSnapshot(input: {
  job: ReportJob;
  attempt: JobDataEvidenceAttempt;
}): boolean {
  const { job, attempt } = input;
  const windowIds = Array.isArray(job.config.evaluationWindowIds)
    ? job.config.evaluationWindowIds
    : [];
  if (
    attempt.status !== "captured" || attempt.jobId !== job.id ||
    attempt.dataVersion !== job.config.dataVersion ||
    !job.symbols.length || !windowIds.length ||
    new Set(job.symbols).size !== job.symbols.length ||
    new Set(windowIds).size !== windowIds.length ||
    windowIds.some((windowId) => typeof windowId !== "string" || !windowId)
  ) return false;

  const expectedKeys = new Set(job.symbols.flatMap((symbol) =>
    windowIds.map((windowId) => `${symbol}|${job.timeframe}|${windowId}`),
  ));
  if (attempt.windows.length !== expectedKeys.size) return false;

  const capturedKeys = new Set<string>();
  for (const window of attempt.windows) {
    const key = `${window.symbol}|${window.timeframe}|${window.windowId}`;
    const first = window.actualFirstCandleUtc ? Date.parse(window.actualFirstCandleUtc) : NaN;
    const last = window.actualLastCandleUtc ? Date.parse(window.actualLastCandleUtc) : NaN;
    if (
      !expectedKeys.has(key) || capturedKeys.has(key) ||
      !Number.isInteger(window.candleCount) || window.candleCount <= 0 ||
      !/^[a-f0-9]{64}$/i.test(window.candleSha256) ||
      !Number.isFinite(first) || !Number.isFinite(last) || first > last
    ) return false;
    capturedKeys.add(key);
  }
  return capturedKeys.size === expectedKeys.size;
}

function statusForChecks(values: Array<boolean | null | undefined>): "passed" | "failed" | "partial" | "not_run" {
  const recorded = values.filter((value): value is boolean => typeof value === "boolean");
  if (recorded.length === 0) return "not_run";
  if (recorded.length !== values.length) return "partial";
  return recorded.every(Boolean) ? "passed" : "failed";
}

const MARKET_REGIME_MIN_TRADES = 30;
const MARKET_REGIME_MIN_ENTRY_MONTHS = 3;
const MARKET_REGIME_MIN_COVERED_STATES = 2;

/** Expected evidence scope comes from the immutable Search job configuration. */
function expectedEvidenceWindows(job: ReportJob): Map<string, {
  id: string;
  fromOpenTime: number;
  toOpenTime: number;
}> | null {
  const symbols = job.symbols;
  const windows = job.config.evaluationWindows;
  if (!symbols.length || !Array.isArray(windows) || windows.length === 0) return null;
  if (new Set(symbols).size !== symbols.length) return null;
  const ids = new Set<string>();
  for (const window of windows) {
    if (
      !window || typeof window.id !== "string" || !window.id.trim() || ids.has(window.id) ||
      !Number.isSafeInteger(window.fromOpenTime) || !Number.isSafeInteger(window.toOpenTime) ||
      window.fromOpenTime >= window.toOpenTime
    ) return null;
    ids.add(window.id);
  }
  const expected = new Map<string, { id: string; fromOpenTime: number; toOpenTime: number }>();
  for (const symbol of symbols) {
    for (const window of windows) {
      expected.set(`${symbol}|${window.id}`, {
        id: window.id,
        fromOpenTime: window.fromOpenTime,
        toOpenTime: window.toOpenTime,
      });
    }
  }
  return expected;
}

function hasVerifiedMarketRegimeEvidence(input: {
  jobId: string;
  jobSymbols: string[];
  jobTimeframe: string;
  trial: StrategySearchTrial;
  evidence: MarketRegimeWindowEvidence;
  expectedWindow: { id: string; fromOpenTime: number; toOpenTime: number };
  attempts: JobDataEvidenceAttempt[];
}): boolean {
  const { jobId, jobSymbols, jobTimeframe, trial, evidence, expectedWindow, attempts } = input;
  if (!evidence || typeof evidence !== "object") return false;
  if (
    trial.jobId !== jobId ||
    evidence.version !== MARKET_REGIME_EVIDENCE_VERSION ||
    evidence.lookbackDays !== MARKET_REGIME_LOOKBACK_DAYS ||
    evidence.trendThreshold !== MARKET_REGIME_TREND_THRESHOLD ||
    evidence.highVolatilityAnnualizedThreshold !== MARKET_REGIME_HIGH_VOLATILITY_THRESHOLD ||
    evidence.asOfRule !== "last_completed_utc_day_before_entry" ||
    evidence.candidateId !== trial.candidateId ||
    evidence.paramsHash !== trial.paramsHash ||
    evidence.engineCostModel !== trial.engineCostModel ||
    !jobSymbols.includes(evidence.symbol) ||
    evidence.timeframe !== jobTimeframe ||
    evidence.windowId !== expectedWindow.id ||
    evidence.requestedFrom !== expectedWindow.fromOpenTime ||
    evidence.requestedTo !== expectedWindow.toOpenTime ||
    !Number.isSafeInteger(evidence.requestedFrom) ||
    !Number.isSafeInteger(evidence.requestedTo) ||
    evidence.requestedFrom >= evidence.requestedTo ||
    !/^[a-f0-9]{64}$/i.test(evidence.candleSha256) ||
    !Number.isSafeInteger(evidence.tradeCount) || evidence.tradeCount < 0 ||
    !Number.isSafeInteger(evidence.classifiedTradeCount) || evidence.classifiedTradeCount < 0 ||
    !Number.isSafeInteger(evidence.unclassifiedTradeCount) || evidence.unclassifiedTradeCount < 0 ||
    !Number.isSafeInteger(evidence.missingOutcomeCount) || evidence.missingOutcomeCount < 0 ||
    evidence.tradeCount !== evidence.classifiedTradeCount + evidence.unclassifiedTradeCount ||
    !Array.isArray(evidence.regimes)
  ) return false;

  const context = evidence.regimeContextEvidence;
  if (
    !context ||
    context.timeframe !== "1h" ||
    !["captured", "unavailable"].includes(context.status) ||
    (context.source !== null && !["binance_historical", "preloaded_fixture", "custom_loader"].includes(context.source)) ||
    !Number.isSafeInteger(context.candleCount) || context.candleCount < 0 ||
    !Number.isFinite(Date.parse(context.requestedFromUtc)) ||
    !Number.isFinite(Date.parse(context.requestedToUtc)) ||
    Date.parse(context.requestedFromUtc) > Date.parse(context.requestedToUtc) ||
    Date.parse(context.requestedToUtc) >= evidence.requestedFrom
  ) return false;
  if (context.status === "captured") {
    if (
      !context.source || context.candleCount <= 0 ||
      !/^[a-f0-9]{64}$/i.test(context.candleSha256 ?? "") ||
      !context.actualFirstCandleUtc || !context.actualLastCandleUtc ||
      !Number.isFinite(Date.parse(context.actualFirstCandleUtc)) ||
      !Number.isFinite(Date.parse(context.actualLastCandleUtc)) ||
      Date.parse(context.actualFirstCandleUtc) < Date.parse(context.requestedFromUtc) ||
      Date.parse(context.actualLastCandleUtc) > Date.parse(context.requestedToUtc) ||
      context.unavailableReason != null
    ) return false;
  } else if (
    context.source !== null || context.candleCount !== 0 ||
    context.candleSha256 !== null || context.actualFirstCandleUtc !== null ||
    context.actualLastCandleUtc !== null ||
    !["not_provided", "load_failed", "empty"].includes(context.unavailableReason ?? "")
  ) return false;

  const matchingCapture = attempts.some((attempt) =>
    attempt.jobId === jobId &&
    attempt.status === "captured" &&
    attempt.windows.some((window) =>
      window.symbol === evidence.symbol &&
      window.timeframe === evidence.timeframe &&
      window.windowId === evidence.windowId &&
      window.candleSha256 === evidence.candleSha256 &&
      Date.parse(window.requestedFromUtc) === evidence.requestedFrom &&
      Date.parse(window.requestedToUtc) === evidence.requestedTo &&
      JSON.stringify(window.regimeContextEvidence ?? null) === JSON.stringify(context),
    ),
  );
  if (!matchingCapture) return false;

  const keys = new Set<string>();
  let regimeTradeCount = 0;
  let regimeMissingOutcomeCount = 0;
  for (const regime of evidence.regimes) {
    if (
      !regime ||
      !["up", "flat", "down"].includes(regime.trend) ||
      !["high", "normal"].includes(regime.volatility) ||
      regime.key !== `${regime.trend}_${regime.volatility}` ||
      keys.has(regime.key) ||
      !Number.isSafeInteger(regime.tradeCount) || regime.tradeCount < 0 ||
      !Number.isSafeInteger(regime.outcomeCount) || regime.outcomeCount < 0 ||
      regime.outcomeCount > regime.tradeCount ||
      !Number.isSafeInteger(regime.entryMonthCount) || regime.entryMonthCount < 0 ||
      regime.entryMonthCount > regime.tradeCount ||
      !Number.isSafeInteger(regime.profitableTradeCount) ||
      regime.profitableTradeCount < 0 || regime.profitableTradeCount > regime.outcomeCount ||
      !Number.isFinite(regime.netPnlUsdt)
    ) return false;
    keys.add(regime.key);
    regimeTradeCount += regime.tradeCount;
    regimeMissingOutcomeCount += regime.tradeCount - regime.outcomeCount;
  }
  return regimeTradeCount === evidence.classifiedTradeCount &&
    regimeMissingOutcomeCount === evidence.missingOutcomeCount;
}

function hasAdequateMarketRegimeCoverage(evidence: Pick<
  MarketRegimeWindowEvidence,
  "unclassifiedTradeCount" | "missingOutcomeCount" | "regimes"
>): boolean {
  if (evidence.unclassifiedTradeCount > 0 || evidence.missingOutcomeCount > 0) return false;
  return evidence.regimes.filter((regime) =>
    regime.tradeCount >= MARKET_REGIME_MIN_TRADES &&
    regime.outcomeCount === regime.tradeCount &&
    regime.entryMonthCount >= MARKET_REGIME_MIN_ENTRY_MONTHS,
  ).length >= MARKET_REGIME_MIN_COVERED_STATES;
}

const RISK_CONCENTRATION_RULE_KO =
  `기준 백테스트 월별 순손익 기준: 활성 월 ${RISK_CONCENTRATION_MIN_ACTIVE_MONTHS}개월 이상·양수 월 ${RISK_CONCENTRATION_MIN_POSITIVE_MONTHS}개월 이상일 때만 판정하며, 양수 월 손익 합계 중 최대 월 비중이 ${(RISK_CONCENTRATION_MAX_MONTH_SHARE * 100).toFixed(0)}% 초과면 집중 신호로 표시합니다. 통계적 신뢰도나 추천 자격을 뜻하지 않습니다.`;

function hasVerifiedRiskConcentrationEvidence(input: {
  jobId: string;
  jobSymbols: string[];
  jobTimeframe: string;
  trial: StrategySearchTrial;
  evidence: RiskConcentrationEvidence;
  expectedWindow: { id: string; fromOpenTime: number; toOpenTime: number };
  attempts: JobDataEvidenceAttempt[];
}): boolean {
  const { jobId, jobSymbols, jobTimeframe, trial, evidence, expectedWindow, attempts } = input;
  if (!evidence || typeof evidence !== "object" || !Array.isArray(evidence.months)) return false;
  if (
    trial.jobId !== jobId ||
    evidence.version !== RISK_CONCENTRATION_EVIDENCE_VERSION ||
    evidence.source !== "canonical_backtest_monthly_returns_netPnlUsdt" ||
    evidence.candidateId !== trial.candidateId ||
    evidence.paramsHash !== trial.paramsHash ||
    evidence.engineCostModel !== trial.engineCostModel ||
    !jobSymbols.includes(evidence.symbol) || evidence.timeframe !== jobTimeframe ||
    evidence.windowId !== expectedWindow.id ||
    evidence.requestedFrom !== expectedWindow.fromOpenTime ||
    evidence.requestedTo !== expectedWindow.toOpenTime ||
    typeof evidence.windowId !== "string" || evidence.windowId.length === 0 ||
    !Number.isSafeInteger(evidence.requestedFrom) ||
    !Number.isSafeInteger(evidence.requestedTo) || evidence.requestedFrom >= evidence.requestedTo ||
    !/^[a-f0-9]{64}$/i.test(evidence.candleSha256)
  ) return false;

  const matchingCapture = attempts.some((attempt) =>
    attempt.jobId === jobId && attempt.status === "captured" &&
    attempt.windows.some((window) =>
      window.symbol === evidence.symbol &&
      window.timeframe === evidence.timeframe &&
      window.windowId === evidence.windowId &&
      window.candleSha256 === evidence.candleSha256 &&
      Date.parse(window.requestedFromUtc) === evidence.requestedFrom &&
      Date.parse(window.requestedToUtc) === evidence.requestedTo,
    ),
  );
  if (!matchingCapture) return false;

  const monthKeys = new Set<string>();
  for (const month of evidence.months) {
    const monthParts = typeof month?.month === "string" ? /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month.month) : null;
    const monthStart = monthParts
      ? Date.UTC(Number(monthParts[1]), Number(monthParts[2]) - 1, 1)
      : Number.NaN;
    const monthEnd = monthParts
      ? Date.UTC(Number(monthParts[1]), Number(monthParts[2]), 1)
      : Number.NaN;
    if (
      !month || !monthParts || monthEnd <= evidence.requestedFrom || monthStart >= evidence.requestedTo ||
      monthKeys.has(month.month) ||
      !Number.isSafeInteger(month.trades) || month.trades < 1 ||
      !Number.isFinite(month.netPnlUsdt)
    ) return false;
    monthKeys.add(month.month);
  }
  const positive = evidence.months.filter((month) => month.netPnlUsdt > 0);
  const positiveTotal = positive.reduce((sum, month) => sum + month.netPnlUsdt, 0);
  if (!Number.isFinite(positiveTotal)) return false;
  const largest = positive.reduce((value, month) => Math.max(value, month.netPnlUsdt), 0);
  const share = positiveTotal > 0 ? largest / positiveTotal : null;
  const enough = evidence.months.length >= RISK_CONCENTRATION_MIN_ACTIVE_MONTHS &&
    positive.length >= RISK_CONCENTRATION_MIN_POSITIVE_MONTHS && positiveTotal > 0;
  const expectedStatus: RiskConcentrationEvidence["status"] = !enough
    ? "insufficient_evidence"
    : share! > RISK_CONCENTRATION_MAX_MONTH_SHARE
      ? "concentrated"
      : "within_screen";
  return evidence.activeMonthCount === evidence.months.length &&
    evidence.positiveMonthCount === positive.length &&
    evidence.positiveNetPnlUsdt === Number(positiveTotal.toFixed(6)) &&
    evidence.largestPositiveMonthNetPnlUsdt === Number(largest.toFixed(6)) &&
    evidence.largestPositiveMonthShare === (share == null ? null : Number(share.toFixed(8))) &&
    evidence.status === expectedStatus;
}

function canonicalReportJson(value: unknown): string {
  const normalize = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(normalize);
    if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(record)
          .filter((key) => record[key] !== undefined)
          .sort()
          .map((key) => [key, normalize(record[key])]),
      );
    }
    return item;
  };
  return JSON.stringify(normalize(value));
}

function emptyHeldOutValidation(): AgentHeldOutValidation {
  return {
    status: "not_reserved",
    recommendationEligible: false,
    reservation: null,
    candidate: null,
    sampleSufficient: null,
    riskCriteriaPassed: null,
    minimumTradesPerSymbol: null,
    failedCriteriaKo: [],
    holdoutEvidence: [],
    evaluatedWindows: [],
    chronologicalSplitProven: false,
    unavailableReasonKo: null,
  };
}

const HELD_OUT_CANDIDATE_SET_EXPLANATION_KO =
  "이 기록은 후보별 독립 비교 근거입니다. 승자를 선택하거나 추천·Paper·Live 승인 자격을 부여하지 않습니다.";

/**
 * Project a separately persisted fixed-candidate validation set only when its
 * owner, completed Search, reserved window, and exact Search trial identities
 * still agree. Opaque IDs, parameter hashes, and candle digests stay server-side.
 */
export function projectAgentHeldOutCandidateSetValidation(input: {
  artifact: HeldOutCandidateSetArtifact | null;
  artifactReadFailed?: boolean;
  job: Pick<StrategySearchJobDetail, "id" | "status" | "finishedAt" | "symbols" | "timeframe">;
  jobOwnerUserId: string | null;
  reservationId: string | null;
  summary: Pick<ResearchResultsSummary, "jobId" | "status" | "top10">;
  trials: StrategySearchTrial[];
}): AgentHeldOutCandidateSetValidation | null {
  const unavailable = (): AgentHeldOutCandidateSetValidation => ({
    status: "unavailable",
    recommendationEligible: false,
    winnerSelected: false,
    candidates: [],
    explanationKo: "저장된 후보 집합 기록을 현재 탐색·소유자·예약 구간과 연결하지 못해 결과를 표시하지 않았습니다.",
  });
  const { artifact } = input;
  if (!artifact && !input.artifactReadFailed) return null;
  if (
    !artifact || input.artifactReadFailed || !input.jobOwnerUserId ||
    input.job.status !== "completed" || input.summary.jobId !== input.job.id ||
    input.summary.status !== input.job.status || artifact.jobId !== input.job.id ||
    artifact.ownerUserId !== input.jobOwnerUserId || artifact.reservationId !== input.reservationId ||
    artifact.searchCompletedAt !== input.job.finishedAt ||
    artifact.candidates.length < 2 || artifact.candidates.length > 10 ||
    new Set(input.job.symbols.map((symbol) => symbol.toUpperCase())).size !== input.job.symbols.length
  ) return unavailable();

  const expectedEvidenceKeys = new Set((artifact.holdoutEvidence ?? []).map((row) => `${row.windowId}|${row.symbol}`));
  const groups = new Set<string>();
  const projectedCandidates: AgentHeldOutCandidateSetValidation["candidates"] = [];
  for (const member of artifact.candidates) {
    const candidate = member.candidate;
    const summaryCandidate = input.summary.top10[member.candidateRank - 1];
    const trial = input.trials.find((row) => row.iteration === candidate.iteration);
    if (
      !summaryCandidate?.finalRecommendable || summaryCandidate.candidateId !== candidate.candidateId ||
      summaryCandidate.iteration !== candidate.iteration || summaryCandidate.paramsHash !== candidate.paramsHash ||
      summaryCandidate.rankingCompatibilityGroup !== member.rankingCompatibilityGroup ||
      !trial || trial.jobId !== input.job.id || trial.candidateId !== candidate.candidateId ||
      trial.iteration !== candidate.iteration || trial.paramsHash !== candidate.paramsHash ||
      !trial.passed || computeParamsHash(trial.params) !== candidate.paramsHash ||
      !input.job.symbols.length || !input.job.timeframe
    ) return unavailable();
    groups.add(member.rankingCompatibilityGroup);

    const evaluation = member.evaluation;
    let evaluatedWindows: AgentHeldOutCandidateSetValidation["candidates"][number]["evaluatedWindows"] = [];
    if (evaluation) {
      if (
        evaluation.candidateId !== candidate.candidateId || evaluation.paramsHash !== candidate.paramsHash ||
        evaluation.timeframe !== input.job.timeframe || !Array.isArray(evaluation.windows)
      ) return unavailable();
      const seen = new Set<string>();
      for (const row of evaluation.windows) {
        const key = `${row.window?.id ?? ""}|${row.symbol}`;
        if (
          !expectedEvidenceKeys.has(key) || seen.has(key) ||
          row.candidateId !== candidate.candidateId || row.paramsHash !== candidate.paramsHash ||
          row.timeframe !== input.job.timeframe || !input.job.symbols.includes(row.symbol) ||
          !Number.isSafeInteger(row.metrics.trades) || row.metrics.trades < 0 ||
          !Number.isFinite(row.metrics.totalReturn) || !Number.isFinite(row.metrics.mdd)
        ) return unavailable();
        seen.add(key);
        evaluatedWindows.push({
          windowLabel: row.window?.label ?? "독립 검증 구간",
          symbol: row.symbol,
          timeframe: row.timeframe,
          tradeCount: row.metrics.trades,
          totalReturn: row.metrics.totalReturn,
          mdd: row.metrics.mdd,
          profitFactor: Number.isFinite(row.metrics.profitFactor) ? row.metrics.profitFactor : null,
        });
      }
      if (seen.size !== expectedEvidenceKeys.size) return unavailable();
    }
    projectedCandidates.push({
      rank: member.candidateRank,
      name: summaryCandidate.displayAlias,
      status: member.status,
      sampleSufficient: member.sampleSufficient ?? null,
      evaluatedWindows,
    });
  }
  if (groups.size !== 1) return unavailable();
  return {
    status: artifact.status,
    recommendationEligible: false,
    winnerSelected: false,
    candidates: projectedCandidates,
    explanationKo: HELD_OUT_CANDIDATE_SET_EXPLANATION_KO,
  };
}

export function buildAgentResearchReport(input: {
  job: ReportJob;
  plan: StrategySearchPlan | null;
  summary: ReportSummary;
  trials: StrategySearchTrial[];
  executionProfile: StrategySearchExecutionProfile | null;
  linkedBacktests: LinkedResearchBacktest[];
  backtestScanLimit: number;
  backtestScanLimitReached: boolean;
  dataEvidenceAttempts?: JobDataEvidenceAttempt[];
  heldOutValidation?: AgentHeldOutValidation;
  heldOutCandidateSetValidation?: AgentHeldOutCandidateSetValidation | null;
  walkForward?: AgentWalkForwardEvidence | null;
  walkForwardReservation?: AgentWalkForwardReservation | null;
  walkForwardUnavailableReasonKo?: string | null;
  providerUsage?: ProviderUsageResearchJobSummary | null;
  ownerReviewDispositionState?: {
    status: "available" | "unavailable";
    excludedCandidateTokens: string[];
  };
}): AgentResearchReport {
  const {
    job,
    plan,
    summary,
    trials,
    executionProfile,
    linkedBacktests,
    dataEvidenceAttempts = [],
    heldOutValidation: heldOutValidationInput,
    heldOutCandidateSetValidation = null,
    walkForward = null,
    walkForwardReservation = null,
    walkForwardUnavailableReasonKo = null,
    providerUsage = null,
    ownerReviewDispositionState,
  } = input;
  const summaryIdentityValid = summary.jobId === job.id;
  const summaryStatusMatches = summary.status === job.status;
  const savedSettingProvenance = plan?.settingProvenance ?? null;
  const settingProvenanceCurrent = isSearchObjectiveProvenanceCurrent({
    provenance: savedSettingProvenance,
    objective: plan?.researchObjectiveKo,
    job: {
      symbols: job.symbols,
      timeframe: job.timeframe,
      evaluationWindows: job.config.evaluationWindows,
    },
    plan,
    executionProfile,
  });
  const settingProvenance: AgentResearchReport["settingProvenance"] =
    !savedSettingProvenance
      ? {
          status: "unavailable",
          explicitRequirements: [],
          knownDefaults: [],
          settingSources: [],
          unresolvedRequirements: [],
          otherSettingsSource: "unknown",
        }
      : settingProvenanceCurrent
        ? {
            status: "partial",
            explicitRequirements: savedSettingProvenance.explicitRequirements.map((item) => ({ ...item })),
            knownDefaults: savedSettingProvenance.knownDefaults.map((item) => ({ ...item })),
            settingSources: savedSettingProvenance.settingSources?.map((item) => ({ ...item })) ?? [],
            unresolvedRequirements: [...savedSettingProvenance.unresolvedRequirements],
            otherSettingsSource: "not_recorded",
          }
        : {
            status: "mismatch",
            explicitRequirements: [],
            knownDefaults: [],
            settingSources: [],
            unresolvedRequirements: [],
            otherSettingsSource: "unknown",
          };
  const heldOutValidation = heldOutValidationInput ?? emptyHeldOutValidation();
  const jobTrials = trials.filter((trial) =>
    trial.jobId === job.id &&
    Number.isSafeInteger(trial.iteration) &&
    trial.iteration >= 0,
  );
  const iterationCounts = new Map<number, number>();
  for (const trial of jobTrials) {
    iterationCounts.set(trial.iteration, (iterationCounts.get(trial.iteration) ?? 0) + 1);
  }
  const verifiedJobTrials = jobTrials.filter(
    (trial) => iterationCounts.get(trial.iteration) === 1,
  );
  const hasPlannedSpaces = Array.isArray(plan?.spaces);
  const plannedSpaces = hasPlannedSpaces ? plan.spaces : [];
  const searchSpaceLabelForPersistedId = (searchSpaceId: string | undefined): string | null => {
    if (!searchSpaceId) return null;
    const declaredSpace = plannedSpaces.find((space) => space.id === searchSpaceId);
    if (!declaredSpace) return null;
    return SEARCH_PATTERN_LABELS_KO[searchSpaceId] ?? declaredSpace.labelKo;
  };
  const excludedTrialCount = trials.length - verifiedJobTrials.length;
  const unverifiedIdentityCount = verifiedJobTrials.filter((trial) =>
    typeof trial.paramsHash === "string" &&
    trial.paramsHash.length > 0 &&
    !trial.paramsHash.startsWith("invalid_") &&
    !trial.paramsHash.startsWith("duplicate_exhausted_") &&
    !hasCanonicalTrialParamsHash(trial),
  ).length;
  const incompleteEvaluationCount = verifiedJobTrials.filter((trial) =>
    typeof trial.paramsHash === "string" &&
    trial.paramsHash.length > 0 &&
    !trial.paramsHash.startsWith("invalid_") &&
    !trial.paramsHash.startsWith("duplicate_exhausted_") &&
    hasCanonicalTrialParamsHash(trial) &&
    !hasCompleteTrialEvaluationWindows(job, trial),
  ).length;
  const thresholds = executionProfile?.passPolicy?.thresholds;
  const appliedSearchGateCriteria = thresholds
    ? ([
        ["minTotalReturn", "최소 누적 수익률", "percent"],
        ["maxMdd", "최대 낙폭", "drawdown"],
        ["minTradeCount", "최소 거래 수", "count"],
        ["minWinRate", "최소 승률", "percent"],
        ["minProfitFactor", "최소 수익계수", "decimal"],
        ["maxNegativeMonths", "최대 손실 월 수", "count"],
        ["minEndingBalance", "최소 종료 잔고", "decimal"],
        ["minMonthlyReturn", "최소 월간 수익률", "percent"],
        ["maxMonthlyReturnDispersion", "월간 수익률 변동 상한", "percent"],
      ] as const).flatMap(([key, labelKo, format]) => {
        const value = thresholds[key];
        return typeof value === "number" && Number.isFinite(value)
          ? [{ labelKo, value, format }]
          : [];
      })
    : null;
  const reasonCounts = new Map<string, number>();
  let failedWithoutReason = 0;
  for (const trial of verifiedJobTrials) {
    if (trial.passed) continue;
    const codes = mapCustomerFailureReasonCodes([
      ...(trial.customerFailureReasonCodes ?? []).map((code) => ({ code })),
      ...trial.failureReasons,
    ]);
    const hasWindowEvaluation = (trial.windowResults?.length ?? 0) > 0;
    const hasCustomerVisibleRobustnessFailure = hasWindowEvaluation && (
      (trial.costStressResults ?? []).some(
        (row) => row.requiredForPass === true && row.passed === false,
      ) ||
      getPersistedJitterPassStatus(trial) === false
    );
    if (codes.length === 0 && !hasCustomerVisibleRobustnessFailure) {
      failedWithoutReason += 1;
    }
    const trialReasonCodes = new Set(codes);
    if (hasWindowEvaluation && (trial.costStressResults ?? []).some(
      (row) => row.requiredForPass === true && row.passed === false,
    )) {
      trialReasonCodes.add(COST_STRESS_FAILURE_REASON);
    }
    if (hasWindowEvaluation && getPersistedJitterPassStatus(trial) === false) {
      trialReasonCodes.add(PARAMETER_SENSITIVITY_FAILURE_REASON);
    }
    for (const code of trialReasonCodes) reasonCounts.set(code, (reasonCounts.get(code) ?? 0) + 1);
  }

  const stressStates = verifiedJobTrials.map((trial) => {
    const rows = trial.costStressResults ?? [];
    return getPersistedCostStressPassStatus({
      rows,
      expectedScenarios: executionProfile?.costStressScenarios,
    });
  });
  const hasIncompleteStressEvidence = verifiedJobTrials.some((trial) =>
    (trial.costStressResults?.length ?? 0) > 0 &&
    getPersistedCostStressPassStatus({
      rows: trial.costStressResults,
      expectedScenarios: executionProfile?.costStressScenarios,
    }) === null,
  );
  const hasFailedStressEvidence = stressStates.some((state) => state === false);
  const jitterStates = verifiedJobTrials.map((trial) => {
    return getPersistedJitterPassStatus(trial);
  });
  const rejectedTrials = verifiedJobTrials.flatMap((trial) => {
    if (
      trial.passed ||
      typeof trial.paramsHash !== "string" ||
      trial.paramsHash.length === 0 ||
      trial.paramsHash.startsWith("invalid_") ||
      trial.paramsHash.startsWith("duplicate_exhausted_") ||
      (trial.windowResults?.length ?? 0) === 0
    ) return [];

    const reasons = new Set<string>(
      mapCustomerFailureReasonCodes([
        ...(trial.customerFailureReasonCodes ?? []).map((code) => ({ code })),
        ...trial.failureReasons,
      ]).map((code: StrategySearchCustomerFailureReasonCode) =>
        formatCustomerFailureReasonKo(code),
      ),
    );
    const costStressRows = trial.costStressResults ?? [];
    const costStressPassStatus = getPersistedCostStressPassStatus({
      rows: costStressRows,
      expectedScenarios: executionProfile?.costStressScenarios,
    });
    const jitterEvidence = getPersistedJitterGateEvidence(trial);
    const jitterStatus = jitterEvidence?.passed ?? null;
    const costStressStatus = costStressRows.length === 0
      ? "not_recorded" as const
      : costStressPassStatus === true
        ? "passed" as const
        : costStressPassStatus === false
          ? "failed" as const
          : "partial" as const;
    const parameterSensitivityStatus = jitterStatus == null
      ? "not_recorded" as const
      : jitterStatus
        ? "passed" as const
        : "failed" as const;
    if (costStressRows.some((row) => row.requiredForPass === true && row.passed === false)) {
      reasons.add("비용 스트레스 기준 미통과");
    }
    if (parameterSensitivityStatus === "failed") reasons.add("파라미터 민감도 기준 미통과");
    if (reasons.size === 0) {
      reasons.add("탐색 내부 합격 기준 미통과 · 구체 원인은 저장 근거에서 확인할 수 없습니다.");
    }

    const configuredWindows = job.config.evaluationWindows ?? [];
    const marketResults = job.symbols.length > 1
      ? trial.windowResults.flatMap((row) => {
          if (typeof row.symbol !== "string" || typeof row.windowId !== "string") return [];
          const window = configuredWindows.find((item) => item.id === row.windowId);
          if (!window || !job.symbols.includes(row.symbol)) return [];
          const evidence = row as Record<string, unknown>;
          const finiteMetric = (value: unknown): number | null =>
            typeof value === "number" && Number.isFinite(value) ? value : null;
          return [{
            symbol: row.symbol,
            windowId: row.windowId,
            windowLabel: window.label ?? null,
            requestedFrom: finiteMetric(window.fromOpenTime),
            requestedTo: finiteMetric(window.toOpenTime),
            requiredForPass: typeof window.requiredForPass === "boolean" ? window.requiredForPass : null,
            totalReturn: finiteMetric(evidence.totalReturn),
            mdd: finiteMetric(evidence.mdd),
            tradeCount: nonNegativeSafeTradeCount(evidence.trades),
            winRate: finiteMetric(evidence.winRate),
            profitFactor: finiteMetric(evidence.profitFactor),
            totalCost: finiteMetric(evidence.totalCost) ?? finiteMetric(evidence.totalCostUsdt),
          }];
        })
      : [];
    const expectedMarketWindowCount = job.symbols.length * configuredWindows.length;
    const marketWindowKeys = new Set(marketResults.map((result) => `${result.symbol}|${result.windowId}`));
    const completeMarketResults = job.symbols.length > 1 &&
      expectedMarketWindowCount > 0 &&
      marketResults.length === expectedMarketWindowCount &&
      marketWindowKeys.size === expectedMarketWindowCount &&
      job.symbols.every((symbol) => configuredWindows.every((window) => marketWindowKeys.has(`${symbol}|${window.id}`)))
      ? marketResults
      : null;

    const params = trial.params as Record<string, unknown>;
    const identity = buildReadableStrategyIdentity(params, trial.paramsHash, {
      comboAware: true,
      symbol: job.symbols[0] ?? "BTCUSDT",
      timeframe: job.timeframe,
    });
    return [{
      evidenceRef: `trial:${job.id}#${trial.iteration}`,
      attempt: trial.iteration + 1,
      name: identity.readableName,
      searchSpaceLabelKo: searchSpaceLabelForPersistedId(trial.searchSpaceId),
      symbols: [...job.symbols],
      timeframe: job.timeframe,
      rejectionReasonsKo: [...reasons],
      costStressStatus,
      ...(costStressEvidenceSummary(costStressRows)
        ? { costStressEvidence: costStressEvidenceSummary(costStressRows) }
        : {}),
      parameterSensitivityStatus,
      ...(jitterEvidence
        ? { parameterSensitivityEvidence: parameterSensitivityEvidenceSummary(jitterEvidence) }
        : {}),
      ...(completeMarketResults ? { marketResults: completeMarketResults } : {}),
    }];
  });
  const isMultiMarket = job.symbols.length > 1;
  const candidateCards = isMultiMarket ? summary.representatives : summary.top10;
  const candidateCardLinks = candidateCards.map((card) => {
    const identityMatchedTrial = verifiedJobTrials.find(
      (item) =>
        summary.jobId === job.id &&
        card.sourceResearchJobId === job.id &&
        item.candidateId === card.candidateId &&
        item.jobId === job.id &&
        item.iteration === card.iteration &&
        item.paramsHash === card.paramsHash,
    ) ?? null;
    const canonicalParamsHashMatches = identityMatchedTrial
      ? hasCanonicalTrialParamsHash(identityMatchedTrial)
      : false;
    const window = !isMultiMarket
      ? identityMatchedTrial?.windowResults?.[0] as Record<string, unknown> | undefined
      : undefined;
    const finiteMetric = (value: unknown): number | null =>
      typeof value === "number" && Number.isFinite(value) ? value : null;
    const configuredWindows = job.config.evaluationWindows ?? [];
    const marketResults = isMultiMarket && identityMatchedTrial
      ? (identityMatchedTrial.windowResults ?? []).flatMap((row) => {
          if (typeof row.symbol !== "string" || typeof row.windowId !== "string") return [];
          const config = configuredWindows.find((item) => item.id === row.windowId);
          if (!config || !job.symbols.includes(row.symbol)) return [];
          const evidence = row as Record<string, unknown>;
          return [{
            symbol: row.symbol,
            windowId: row.windowId,
            windowLabel: config.label ?? null,
            requestedFrom: finiteMetric(config.fromOpenTime),
            requestedTo: finiteMetric(config.toOpenTime),
            requiredForPass: typeof config.requiredForPass === "boolean" ? config.requiredForPass : null,
            totalReturn: finiteMetric(evidence.totalReturn),
            mdd: finiteMetric(evidence.mdd),
            tradeCount: nonNegativeSafeTradeCount(evidence.trades),
            winRate: finiteMetric(evidence.winRate),
            profitFactor: finiteMetric(evidence.profitFactor),
            totalCost: finiteMetric(evidence.totalCost) ?? finiteMetric(evidence.totalCostUsdt),
          }];
        })
      : [];
    const expectedMarketWindowCount = job.symbols.length * configuredWindows.length;
    const uniqueMarketWindowKeys = new Set(marketResults.map((row) => `${row.symbol}|${row.windowId}`));
    const cardMarketsMatch = !isMultiMarket || (
      Array.isArray(card.symbols) &&
      card.symbols.length === job.symbols.length &&
      job.symbols.every((symbol) => card.symbols!.includes(symbol)) &&
      card.timeframe === job.timeframe
    );
    const marketResultsComplete = !isMultiMarket || (
      cardMarketsMatch &&
      expectedMarketWindowCount > 0 &&
      marketResults.length === expectedMarketWindowCount &&
      uniqueMarketWindowKeys.size === expectedMarketWindowCount
    );
    const trialMetrics = identityMatchedTrial
      ? isMultiMarket
        ? {
            totalReturn: null,
            mdd: null,
            tradeCount: null,
            winRate: null,
            profitFactor: null,
            totalCost: null,
          }
        : {
          totalReturn: finiteMetric(window?.totalReturn),
          mdd: finiteMetric(window?.mdd),
          tradeCount: nonNegativeSafeTradeCount(window?.trades),
          winRate: finiteMetric(window?.winRate),
          profitFactor: finiteMetric(window?.profitFactor),
          totalCost:
            finiteMetric(window?.totalCost) ??
            finiteMetric(window?.totalCostUsdt),
        }
      : null;
    const trialStressRows = identityMatchedTrial?.costStressResults ?? [];
    const trialJitterRows = identityMatchedTrial?.jitterResults ?? [];
    const trialStressPassed = getPersistedCostStressPassStatus({
      rows: trialStressRows,
      expectedScenarios: executionProfile?.costStressScenarios,
    });
    const trialJitterPassed = identityMatchedTrial
      ? getPersistedJitterPassStatus(identityMatchedTrial)
      : null;
    const jitterRequired = executionProfile?.jitterConfig?.enabled !== false;
    const trialEligibility = identityMatchedTrial && trialMetrics
      ? evaluateHighlightEligibility({
          hasBacktest: trialMetrics.totalReturn != null && trialMetrics.mdd != null,
          totalReturn: trialMetrics.totalReturn,
          mdd: trialMetrics.mdd,
          tradeCount: trialMetrics.tradeCount,
          passed: identityMatchedTrial.passed,
          strategyId: identityMatchedTrial.candidateId,
          strategyHash: identityMatchedTrial.paramsHash,
          hasCostEvidence: trialStressRows.length > 0 || trialMetrics.totalCost != null,
          overfittingInput: {
            jitterEnabled: jitterRequired || trialJitterRows.length > 0,
            jitterPassed: trialJitterPassed,
            stressEnabled: trialStressRows.length > 0,
            stressPassed: trialStressPassed,
            tradeCount: trialMetrics.tradeCount,
            minTradeCount: 5,
          },
        })
      : null;
    const expectedFinalRecommendable = Boolean(
      trialEligibility?.eligible &&
      trialStressPassed === true &&
      (jitterRequired ? trialJitterPassed === true : trialJitterPassed !== false),
    );
    const finalRecommendabilityMatches =
      trialEligibility != null && card.finalRecommendable === expectedFinalRecommendable;
    const metricsMatch = Boolean(
      identityMatchedTrial &&
      trialMetrics &&
      (!card.finalRecommendable || canonicalParamsHashMatches) &&
      (isMultiMarket
        ? marketResultsComplete
        : card.netReturn === trialMetrics.totalReturn &&
          card.maxDrawdown === trialMetrics.mdd &&
          card.tradeCount === trialMetrics.tradeCount &&
          (card.winRate ?? null) === trialMetrics.winRate &&
          card.profitFactor === trialMetrics.profitFactor &&
          card.totalCost === trialMetrics.totalCost &&
          (!card.finalRecommendable || (identityMatchedTrial.passed && card.stressPassed === true))) &&
      card.jitterPassed === trialJitterPassed,
    );
    return {
      card,
      trial: metricsMatch ? identityMatchedTrial : null,
      identityMatchedTrial,
      metricsMatch,
      finalRecommendabilityMatches,
      stressPassed: trialStressPassed,
      canonicalHashMismatch: Boolean(
        card.finalRecommendable && identityMatchedTrial && !canonicalParamsHashMatches,
      ),
      trialMetrics,
      marketResults,
    };
  });
  const unlinkedSummaryCandidateCount = candidateCardLinks.filter(
    (item) => item.trial === null,
  ).length;
  const inconsistentSummaryCandidateCount = candidateCardLinks.filter(
    (item) => item.identityMatchedTrial !== null && !item.metricsMatch,
  ).length;
  const inconsistentFinalRecommendabilityCount = candidateCardLinks.filter(
    (item) => item.identityMatchedTrial !== null && !item.finalRecommendabilityMatches,
  ).length;
  const evaluatedParamsHashes = new Set(
    verifiedJobTrials.flatMap((trial) =>
      hasCanonicalTrialParamsHash(trial) &&
      hasCompleteTrialEvaluationWindows(job, trial) &&
      typeof trial.paramsHash === "string" &&
      trial.paramsHash.length > 0 &&
      !trial.paramsHash.startsWith("invalid_") &&
      !trial.paramsHash.startsWith("duplicate_exhausted_")
        ? [trial.paramsHash]
        : [],
    ),
  );
  const evaluatedCount = summaryIdentityValid &&
    unverifiedIdentityCount === 0 &&
    incompleteEvaluationCount === 0
    ? evaluatedParamsHashes.size
    : null;
  const summaryEvaluatedCountMismatch = summaryIdentityValid &&
    summary.counts.evaluatedStrategies !== evaluatedParamsHashes.size;
  const uniquePassedHashCount = new Set(
    verifiedJobTrials.flatMap((trial) =>
      trial.passed &&
      hasCanonicalTrialParamsHash(trial) &&
      hasCompleteTrialEvaluationWindows(job, trial) &&
      typeof trial.paramsHash === "string" &&
      trial.paramsHash.length > 0 &&
      !trial.paramsHash.startsWith("invalid_")
        ? [trial.paramsHash]
        : [],
    ),
  ).size;
  const summaryGateCandidateCountUntrusted =
    !summaryIdentityValid ||
    !summaryStatusMatches ||
    unverifiedIdentityCount > 0 ||
    incompleteEvaluationCount > 0 ||
    summaryEvaluatedCountMismatch ||
    candidateCardLinks.some((item) => !item.metricsMatch || item.canonicalHashMismatch) ||
    summary.counts.stageFinalRecommendable > uniquePassedHashCount;
  const searchGateCandidateCount = summaryGateCandidateCountUntrusted
    ? null
    : summary.counts.stageFinalRecommendable;
  const reportOutcome = summaryIdentityValid
    ? summaryStatusMatches
      ? summary.outcome
      : {
          id: "failed" as const,
          titleKo: "상태 재확인 필요",
          detailKo: "탐색과 결과 요약의 저장 상태가 일치하지 않아 완료 및 추천 여부를 확정할 수 없습니다. 새로고침 후 다시 확인해 주세요.",
          usable: false,
          isPresentedAsCompleted: false,
        }
    : {
        id: "failed" as const,
        titleKo: "결과 요약 연결 불가",
        detailKo: "저장된 결과 요약을 현재 탐색과 연결할 수 없습니다.",
        usable: false,
        isPresentedAsCompleted: false,
      };
  const marketRegimeCandidateSummaries = candidateCardLinks.map(({ card, trial }) => {
    const rawEvidence: unknown = trial?.marketRegimeEvidence;
    const evidenceRows = Array.isArray(rawEvidence)
      ? rawEvidence as MarketRegimeWindowEvidence[]
      : [];
    const expectedWindows = expectedEvidenceWindows(job);
    const verifiedRows = trial
      ? evidenceRows.filter((evidence) => {
          const expectedWindow = expectedWindows?.get(`${evidence.symbol}|${evidence.windowId}`);
          return Boolean(expectedWindow) && hasVerifiedMarketRegimeEvidence({
            jobId: job.id,
            jobSymbols: job.symbols,
            jobTimeframe: job.timeframe,
            trial,
            evidence,
            expectedWindow: expectedWindow!,
            attempts: dataEvidenceAttempts,
          });
        })
      : [];
    const uniqueRows = new Set(verifiedRows.map((row) => `${row.symbol}|${row.windowId}`));
    const expectedPairsComplete = expectedWindows !== null && expectedWindows.size > 0 &&
      evidenceRows.length === expectedWindows.size &&
      uniqueRows.size === expectedWindows.size &&
      [...expectedWindows.keys()].every((key) => uniqueRows.has(key));
    const evidenceStatus = trial &&
      expectedPairsComplete &&
      verifiedRows.length === evidenceRows.length
        ? "verified" as const
        : "unavailable" as const;
    return {
      evidenceRef: `trial:${job.id}#${card.iteration}`,
      name: card.displayAlias,
      symbols: [...(card.symbols ?? job.symbols)],
      symbol: card.symbol,
      timeframe: card.timeframe,
      evidenceStatus,
      expectedWindowCount: expectedWindows?.size ?? null,
      verifiedWindowCount: uniqueRows.size,
      windows: verifiedRows.map((row) => ({
        windowId: row.windowId,
        symbol: row.symbol,
        timeframe: row.timeframe,
        tradeCount: row.tradeCount,
        classifiedTradeCount: row.classifiedTradeCount,
        unclassifiedTradeCount: row.unclassifiedTradeCount,
        regimes: row.regimes,
      })),
      hasEvidenceRows: evidenceRows.length > 0,
    };
  });
  const marketRegimeEvidencePresent = marketRegimeCandidateSummaries.some(
    (candidate) => candidate.hasEvidenceRows,
  );
  const marketRegimeEvidenceFullyVerified = marketRegimeCandidateSummaries.length > 0 &&
    marketRegimeCandidateSummaries.every((candidate) => candidate.evidenceStatus === "verified");
  const marketRegimeCoverageStatus = !marketRegimeEvidencePresent || !marketRegimeEvidenceFullyVerified
    ? "not_proven" as const
    : marketRegimeCandidateSummaries.every((candidate) =>
        candidate.windows.length > 0 && candidate.windows.every((window) =>
          hasAdequateMarketRegimeCoverage({
            unclassifiedTradeCount: window.unclassifiedTradeCount,
            missingOutcomeCount: window.regimes.reduce(
              (sum, regime) => sum + regime.tradeCount - regime.outcomeCount,
              0,
            ),
            regimes: window.regimes,
          }),
        ),
      )
      ? "passed" as const
      : "insufficient_evidence" as const;
  const riskConcentrationCandidateSummaries = candidateCardLinks.map(({ card, trial }) => {
    const rawEvidence: unknown = trial?.riskConcentrationEvidence;
    const evidenceRows = Array.isArray(rawEvidence)
      ? rawEvidence as RiskConcentrationEvidence[]
      : [];
    const expectedWindows = expectedEvidenceWindows(job);
    const verifiedRows = trial
      ? evidenceRows.filter((evidence) => {
          const expectedWindow = expectedWindows?.get(`${evidence.symbol}|${evidence.windowId}`);
          return Boolean(expectedWindow) && hasVerifiedRiskConcentrationEvidence({
            jobId: job.id,
            jobSymbols: job.symbols,
            jobTimeframe: job.timeframe,
            trial,
            evidence,
            expectedWindow: expectedWindow!,
            attempts: dataEvidenceAttempts,
          });
        })
      : [];
    const uniqueRows = new Set(verifiedRows.map((row) => `${row.symbol}|${row.windowId}`));
    const expectedPairsComplete = expectedWindows !== null && expectedWindows.size > 0 &&
      evidenceRows.length === expectedWindows.size &&
      uniqueRows.size === expectedWindows.size &&
      [...expectedWindows.keys()].every((key) => uniqueRows.has(key));
    const evidenceStatus = trial && expectedPairsComplete &&
      verifiedRows.length === evidenceRows.length
        ? "verified" as const
        : "unavailable" as const;
    return {
      evidenceRef: `trial:${job.id}#${card.iteration}`,
      name: card.displayAlias,
      symbols: [...(card.symbols ?? job.symbols)],
      symbol: card.symbol,
      timeframe: card.timeframe,
      evidenceStatus,
      expectedWindowCount: expectedWindows?.size ?? null,
      verifiedWindowCount: uniqueRows.size,
      windows: verifiedRows.map((row) => ({
        windowId: row.windowId,
        symbol: row.symbol,
        timeframe: row.timeframe,
        activeMonthCount: row.activeMonthCount,
        positiveMonthCount: row.positiveMonthCount,
        positiveNetPnlUsdt: row.positiveNetPnlUsdt,
        largestPositiveMonthNetPnlUsdt: row.largestPositiveMonthNetPnlUsdt,
        largestPositiveMonthShare: row.largestPositiveMonthShare,
        status: row.status,
      })),
      hasEvidenceRows: evidenceRows.length > 0,
    };
  });
  const riskConcentrationEvidencePresent = riskConcentrationCandidateSummaries.some(
    (candidate) => candidate.hasEvidenceRows,
  );
  const riskConcentrationEvidenceFullyVerified = riskConcentrationCandidateSummaries.length > 0 &&
    riskConcentrationCandidateSummaries.every((candidate) => candidate.evidenceStatus === "verified");
  const riskConcentrationStatus = !riskConcentrationEvidencePresent || !riskConcentrationEvidenceFullyVerified
    ? "not_proven" as const
    : riskConcentrationCandidateSummaries.some((candidate) =>
        candidate.windows.some((window) => window.status === "concentrated"),
      )
      ? "failed" as const
      : riskConcentrationCandidateSummaries.some((candidate) =>
          candidate.windows.some((window) => window.status === "insufficient_evidence"),
        )
        ? "insufficient_evidence" as const
        : "passed" as const;
  const candidates = candidateCardLinks.flatMap(({
    card,
    trial,
    trialMetrics,
    marketResults,
    stressPassed,
    finalRecommendabilityMatches,
  }, index) => {
    if (!trial) return [];
    const jitterEvidence = getPersistedJitterGateEvidence(trial);
    return [{
      evidenceRef: `trial:${job.id}#${card.iteration}`,
      rank: index + 1,
      iteration: card.iteration,
      paramsHash: card.paramsHash,
      name: card.displayAlias,
      searchSpaceLabelKo: searchSpaceLabelForPersistedId(trial.searchSpaceId),
      symbols: [...(card.symbols ?? job.symbols)],
      symbol: card.symbol,
      timeframe: card.timeframe,
      // Search-gate qualification is the persisted trial result. The stricter
      // finalRecommendable flag also includes cost-stress/jitter checks and
      // must not be used to report whether the Search gate itself passed.
      status: !isMultiMarket && trial.passed ? "search_gate_qualified" as const : "review_only" as const,
      reservedValidationEligible: finalRecommendabilityMatches && card.finalRecommendable === true,
      metrics: trialMetrics!,
      ...(isMultiMarket ? { marketResults } : {}),
      stressPassed,
      jitterPassed: card.jitterPassed,
      ...(costStressEvidenceSummary(trial.costStressResults)
        ? { costStressEvidence: costStressEvidenceSummary(trial.costStressResults) }
        : {}),
      ...(jitterEvidence
        ? { parameterSensitivityEvidence: parameterSensitivityEvidenceSummary(jitterEvidence) }
        : {}),
      costGuardK: typeof (trial.params as Record<string, unknown>).cost_guard_k === "number" &&
        Number.isFinite((trial.params as Record<string, unknown>).cost_guard_k)
        ? (trial.params as Record<string, number>).cost_guard_k
        : null,
      engineCostModel: trial.engineCostModel ?? null,
    }];
  });

  const validationCandidateRefs = candidates
    .filter((candidate) => candidate.status === "search_gate_qualified")
    .map((candidate) => candidate.evidenceRef);
  const evaluatedTrials = verifiedJobTrials.filter((trial) =>
    trial.engineCostModel != null ||
    trial.score != null ||
    (trial.windowResults?.length ?? 0) > 0 ||
    (trial.costStressResults?.length ?? 0) > 0 ||
    (trial.jitterResults?.length ?? 0) > 0,
  );
  const lookAheadBiasProven = evaluatedTrials.length > 0 && evaluatedTrials.every(
    (trial) =>
      trial.jobId === job.id &&
      hasCurrentSearchLookAheadAudit(trial.lookAheadAudit, trial.engineCostModel),
  );
  const hasExactCandidateBacktests = (candidate: (typeof candidates)[number]): boolean => {
    const windows = job.config.evaluationWindows ?? [];
    if (windows.length === 0) return false;
    return windows.every((window) => linkedBacktests.some((backtest) =>
      backtest.iteration === candidate.iteration &&
      backtest.paramsHash === candidate.paramsHash &&
      backtest.status === "completed" &&
      backtest.fromOpenTime === window.fromOpenTime &&
      backtest.toOpenTime === window.toOpenTime &&
      matchesResearchMarketConfiguration({
        symbol: candidate.symbol,
        timeframe: candidate.timeframe,
      }, { symbols: backtest.symbols ?? [], timeframe: backtest.timeframe ?? "" }),
    ));
  };
  const validationChecks = {
    searchCostStress: hasFailedStressEvidence
      ? "failed"
      : statusForChecks(stressStates) === "not_run" && hasIncompleteStressEvidence
        ? "partial"
        : statusForChecks(stressStates),
    searchParameterJitter: statusForChecks(jitterStates),
    savedBacktest: candidates.some((candidate) => hasExactCandidateBacktests(candidate))
      ? "present" as const
      : "not_found_in_bounded_scan" as const,
    chronologicalTrainTestSplit: heldOutValidation.chronologicalSplitProven
      ? "passed" as const
      : "not_proven" as const,
    untouchedOutOfSample:
      heldOutValidation.status === "evaluated" ||
      heldOutValidation.status === "insufficient_evidence"
        ? "present" as const
        : "not_proven" as const,
    walkForward: !walkForward || walkForward.evidenceIntegrity === "incomplete"
      ? "not_proven" as const
      : walkForward.status,
    marketRegimeCoverage: marketRegimeCoverageStatus,
    tradeSampleSufficiency:
      heldOutValidation.sampleSufficient === true
        ? "passed" as const
        : heldOutValidation.sampleSufficient === false
          ? "failed" as const
          : "not_proven" as const,
    heldOutRiskCriteria:
      heldOutValidation.riskCriteriaPassed === true
        ? "passed" as const
        : heldOutValidation.riskCriteriaPassed === false
          ? "failed" as const
          : "not_proven" as const,
    lookAheadBias: lookAheadBiasProven ? "passed" as const : "not_proven" as const,
    riskConcentration: riskConcentrationStatus,
    inputDataSnapshot: dataEvidenceAttempts.some((attempt) =>
      hasCompleteJobInputSnapshot({ job, attempt }),
    )
      ? "captured" as const
      : dataEvidenceAttempts.some((attempt) => attempt.windows.length > 0)
        ? "partial" as const
        : "not_proven" as const,
  };
  const walkForwardRecommendationGapsKo = [
    ...(validationChecks.searchCostStress === "passed" ? [] : ["전체 실험의 비용 스트레스 결과를 확인하세요."]),
    ...(validationChecks.searchParameterJitter === "passed" ? [] : ["전체 실험의 파라미터 민감도 결과를 확인하세요."]),
    ...(validationChecks.savedBacktest === "present" ? [] : ["후보와 연결된 저장 백테스트를 확인하세요."]),
    ...(validationChecks.chronologicalTrainTestSplit === "passed" ? [] : ["시간순 학습·검증 분리를 확인하세요."]),
    ...(validationChecks.untouchedOutOfSample === "present" ? [] : ["독립된 미사용 표본 검증을 확인하세요."]),
    ...(validationChecks.walkForward === "completed" ? [] : ["워크포워드 증거 무결성과 완료 상태를 확인하세요."]),
    ...(validationChecks.marketRegimeCoverage === "passed" ? [] : ["시장 국면별 표본 범위를 확인하세요."]),
    ...(validationChecks.tradeSampleSufficiency === "passed" ? [] : ["독립 검증의 거래 표본 충분성을 확인하세요."]),
    ...(validationChecks.heldOutRiskCriteria === "passed" ? [] : ["독립 구간의 사전 고정 위험 기준 통과 여부를 확인하세요."]),
    ...(validationChecks.lookAheadBias === "passed" ? [] : ["미래 데이터 참조 방지 증거를 확인하세요."]),
    ...(validationChecks.riskConcentration === "passed" ? [] : ["월별 위험 집중도 결과를 확인하세요."]),
    ...(validationChecks.inputDataSnapshot === "captured" ? [] : ["전체 입력 캔들 스냅샷을 확인하세요."]),
    ...(candidates.some((candidate) =>
      candidate.status === "search_gate_qualified" &&
      !linkedBacktests.some((backtest) =>
        backtest.iteration === candidate.iteration &&
        backtest.paramsHash === candidate.paramsHash &&
        backtest.status === "completed" &&
        matchesResearchMarketConfiguration({
          symbol: candidate.symbol,
          timeframe: candidate.timeframe,
        }, { symbols: backtest.symbols ?? [], timeframe: backtest.timeframe ?? "" }),
      ),
    ) ? ["탐색 적격 후보마다 동일한 전략 정의의 저장 백테스트를 연결하세요."] : []),
  ];
  const completedWalkForwardReasonKo =
    walkForwardRecommendationGapsKo.length > 0
      ? `워크포워드 실행 기록은 완료됐지만 추천 적격이나 Paper/Live 승인 근거를 뜻하지 않습니다. 남은 확인 항목: ${walkForwardRecommendationGapsKo.join(" ")}`
      : "워크포워드 실행 기록과 집계 검증 항목은 확인됐지만, 현재 추천 정책에서 비교 목록에 넣을 후보를 확인하지 못했습니다. 후보별 검토 보류 사유와 저장 지표를 확인하세요. Paper/Live 승인은 별도 절차입니다.";
  const completedWalkForwardNextActionKo =
    walkForwardRecommendationGapsKo.length > 0
      ? `워크포워드 실행은 완료됐습니다. ${walkForwardRecommendationGapsKo.join(" ")} 이 확인만으로 추천 또는 Paper/Live 승인 자격이 생기지는 않습니다.`
      : "워크포워드 완료만으로 후보 비교 목록이 만들어지지는 않습니다. 후보별 검토 보류 사유와 저장 수익률·MDD를 확인하세요. Paper/Live 진행은 별도 승인 이후에만 고려하세요.";
  const dataEvidenceStatus = validationChecks.inputDataSnapshot === "captured"
    ? "captured" as const
    : dataEvidenceAttempts.length > 0
      ? "partial" as const
      : "missing" as const;

  const candidateReviewAssessments = candidates.map((candidate) => {
    const regimeEvidence = marketRegimeCandidateSummaries.find(
      (item) => item.evidenceRef === candidate.evidenceRef,
    );
    const marketRegimeScreenPassed = Boolean(
      regimeEvidence?.evidenceStatus === "verified" &&
      regimeEvidence.windows.length > 0 &&
      regimeEvidence.windows.every((window) => hasAdequateMarketRegimeCoverage({
        unclassifiedTradeCount: window.unclassifiedTradeCount,
        missingOutcomeCount: window.regimes.reduce(
          (sum, regime) => sum + regime.tradeCount - regime.outcomeCount,
          0,
        ),
        regimes: window.regimes,
      })),
    );
    const concentrationEvidence = riskConcentrationCandidateSummaries.find(
      (item) => item.evidenceRef === candidate.evidenceRef,
    );
    const riskConcentrationScreenPassed = Boolean(
      concentrationEvidence?.evidenceStatus === "verified" &&
      concentrationEvidence.windows.length > 0 &&
      concentrationEvidence.windows.every((window) => window.status === "within_screen"),
    );
    const folds = walkForward?.folds ?? [];
    const candidateTrial = verifiedJobTrials.find((trial) =>
      trial.jobId === job.id && trial.iteration === candidate.iteration &&
      trial.paramsHash === candidate.paramsHash,
    );
    const walkForwardFoldsPassed = Boolean(
      walkForward && folds.length === walkForward.foldCount && folds.length > 0 &&
      folds.every((fold) =>
        fold.status === "evaluated" && fold.sampleSufficient === true &&
        fold.riskCriteriaPassed === true && fold.holdoutEvidenceCaptured,
      ),
    );
    const walkForwardCandidateConsistent = Boolean(
      walkForward?.candidateParameterConsistency === "same_parameters" &&
      candidateTrial?.searchSpaceId &&
      folds.length > 0 && folds.every((fold) =>
        fold.candidate?.paramsHash === candidate.paramsHash &&
        fold.candidate.searchSpaceId === candidateTrial.searchSpaceId,
      ),
    );
    const heldoutCandidateMatched = Boolean(
      heldOutValidation.candidate?.evidenceRef === candidate.evidenceRef &&
      heldOutValidation.candidate.iteration === candidate.iteration &&
      heldOutValidation.candidate.paramsHash === candidate.paramsHash,
    );
    const savedBacktestLinked = hasExactCandidateBacktests(candidate);
    const expectedCostGuardK = candidateTrial?.params?.cost_guard_k;
    const costConfig = executionProfile?.baseCostConfig;
    const safeEngine = candidate.engineCostModel === ENGINE_COST_MODEL_SAFE;
    const costGuardParityAvailable = safeEngine
      ? typeof expectedCostGuardK === "number" && Number.isFinite(expectedCostGuardK)
      : candidate.engineCostModel === ENGINE_COST_MODEL_EVENT_SEQUENCE ||
        candidate.engineCostModel === ENGINE_COST_MODEL_EVENT_SEQUENCE_V1;
    const savedBacktestCostParity = (job.config.evaluationWindows ?? []).length > 0 &&
      (job.config.evaluationWindows ?? []).every((window) => linkedBacktests.some((backtest) =>
        backtest.iteration === candidate.iteration &&
        backtest.paramsHash === candidate.paramsHash &&
        backtest.status === "completed" &&
        backtest.fromOpenTime === window.fromOpenTime &&
        backtest.toOpenTime === window.toOpenTime &&
        matchesResearchMarketConfiguration({
          symbol: candidate.symbol,
          timeframe: candidate.timeframe,
        }, { symbols: backtest.symbols ?? [], timeframe: backtest.timeframe ?? "" }) &&
        costConfig != null &&
        typeof backtest.feeRate === "number" && backtest.feeRate === costConfig.feeRate &&
        typeof backtest.slippageRate === "number" && backtest.slippageRate === costConfig.slippageRate &&
        typeof backtest.fundingRate === "number" && backtest.fundingRate === costConfig.fundingRate &&
        typeof backtest.applyFunding === "boolean" && backtest.applyFunding === costConfig.applyFunding &&
        typeof backtest.applySpread === "boolean" && backtest.applySpread === costConfig.applySpread &&
        typeof backtest.spreadRate === "number" && backtest.spreadRate === costConfig.spreadRate &&
        costGuardParityAvailable &&
        (!safeEngine || (
          typeof backtest.costGuardK === "number" && backtest.costGuardK === expectedCostGuardK
        )),
      ));
    const assessment = evaluateCandidateReviewPolicy({
      objectiveRecorded: Boolean(plan?.researchObjectiveKo?.trim()),
      objectiveConstraintsVerified: hasVerifiedObjectiveConstraints({
        provenance: savedSettingProvenance,
        provenanceCurrent: settingProvenanceCurrent,
      }),
      searchCompleted: job.status === "completed" && Boolean(job.finishedAt) &&
        reportOutcome.isPresentedAsCompleted,
      searchGatePassed: candidate.status === "search_gate_qualified",
      costStressPassed: candidate.stressPassed === true,
      parameterJitterPassed: candidate.jitterPassed === true,
      savedBacktestLinked,
      savedBacktestCostParity,
      heldoutCandidateMatched,
      heldoutEvaluated:
        heldOutValidation.status === "evaluated" ||
        heldOutValidation.status === "insufficient_evidence",
      heldoutChronologyProven: heldOutValidation.chronologicalSplitProven,
      heldoutSampleSufficient: heldOutValidation.sampleSufficient === true,
      heldoutFrozenGatePassed: heldOutValidation.riskCriteriaPassed === true,
      walkForwardCompleted: walkForward?.status === "completed",
      walkForwardIntegrityVerified: walkForward?.evidenceIntegrity === "verified",
      walkForwardGroupMatches: Boolean(
        walkForward && candidate.engineCostModel === walkForward.rankingCompatibilityGroup,
      ),
      walkForwardCandidateConsistent,
      walkForwardFoldsPassed,
      marketRegimeScreenPassed,
      riskConcentrationScreenPassed,
      lookaheadCheckPassed: validationChecks.lookAheadBias === "passed",
      inputSnapshotCaptured: validationChecks.inputDataSnapshot === "captured",
    });
    const reviewAssessment = isMultiMarket
      ? {
          ...assessment,
          eligibleForUserReview: false,
          blockers: assessment.blockers.includes("multi_market_policy_unavailable")
            ? assessment.blockers
            : [...assessment.blockers, "multi_market_policy_unavailable" as const],
        }
      : assessment;
    return { evidenceRef: candidate.evidenceRef, ...reviewAssessment };
  });
  const reviewAssessmentsByEvidenceRef = new Map(
    candidateReviewAssessments.map((assessment) => [assessment.evidenceRef, assessment]),
  );
  const reviewCandidates = candidates.map((candidate) => {
    const assessment = reviewAssessmentsByEvidenceRef.get(candidate.evidenceRef);
    const candidateToken = candidateReviewToken(job.id, candidate);
    const ownerReviewDisposition = ownerReviewDispositionState?.status === "unavailable"
      ? "unavailable" as const
      : ownerReviewDispositionState?.excludedCandidateTokens.includes(candidateToken)
        ? "excluded_from_review" as const
        : undefined;
    return {
      ...candidate,
      reviewEligibility: assessment?.eligibleForUserReview === true,
      reviewBlockers: assessment?.blockers ?? [],
      ...(ownerReviewDisposition ? { ownerReviewDisposition } : {}),
    };
  });
  const recommendationPolicy = evaluateResearchRecommendationPolicy(
    reviewCandidates.filter((candidate) =>
      candidate.ownerReviewDisposition !== "excluded_from_review" &&
      candidate.ownerReviewDisposition !== "unavailable",
    ).map((candidate) => ({
      evidenceRef: candidate.evidenceRef,
      eligibleForUserReview: candidate.reviewEligibility,
      totalReturn: candidate.metrics.totalReturn,
      mdd: candidate.metrics.mdd,
    })),
  );
  const allReviewEligibleCandidatesExcluded = ownerReviewDispositionState?.status === "available" &&
    reviewCandidates.some((candidate) => candidate.reviewEligibility) &&
    reviewCandidates.filter((candidate) => candidate.reviewEligibility)
      .every((candidate) => candidate.ownerReviewDisposition === "excluded_from_review");
  const trialsRequiringSpaceAttribution = verifiedJobTrials.filter(
    (trial) =>
      !trial.paramsHash?.startsWith("invalid_") &&
      !trial.paramsHash?.startsWith("duplicate_exhausted_"),
  );
  const evaluatedTrialsForSpaceAttribution = trialsRequiringSpaceAttribution.filter(
    hasCanonicalTrialParamsHash,
  );
  const uniqueAttributedParamsHashes = new Set(
    evaluatedTrialsForSpaceAttribution.map((trial) => trial.paramsHash),
  );
  const hasUniquePersistedTrialIdentities =
    uniqueAttributedParamsHashes.size === evaluatedTrialsForSpaceAttribution.length;
  const plannedSpaceIds = new Set(plannedSpaces.map((space) => space.id));
  const searchSpaceAttributionCoverage = !hasPlannedSpaces
    ? "unavailable" as const
    : hasUniquePersistedTrialIdentities && trialsRequiringSpaceAttribution.every(
        (trial) =>
          hasCanonicalTrialParamsHash(trial) &&
          typeof trial.searchSpaceId === "string" &&
          plannedSpaceIds.has(trial.searchSpaceId),
      )
      ? "complete" as const
      : "partial" as const;

  const reportPayload: Omit<AgentResearchReport, "reportId"> = {
    schemaVersion: 1,
    source: {
      jobId: job.id,
      status: job.status,
      createdAt: job.createdAt,
      finishedAt: job.finishedAt,
    },
    execution: {
      depthProfile: plan?.depthProfile ?? null,
      candidateBudget: plan
        ? plan.initialCandidateBudget ?? plan.candidateBudget
        : null,
      maxExperiments: plan
        ? Number.isSafeInteger(plan.maxExperiments) && (plan.maxExperiments ?? 0) > 0
          ? plan.maxExperiments!
          : SAFETY_BUDGET_CEILING
        : null,
      stageBatchSize: plan?.stageBatchSize ?? null,
      maxRuntimeMs: plan ? plan.maxRuntimeMs : job.maxRuntimeMs ?? null,
      runtimeLimitStatus: !plan && job.maxRuntimeMs == null
        ? "unavailable"
        : (plan ? plan.maxRuntimeMs : job.maxRuntimeMs) == null
          ? "not_set"
          : "configured",
      activeElapsedMs: job.elapsedMs ?? null,
      computeCostUsd: null,
      computeCostStatus: "not_priced",
    },
    objective: {
      searchName: plan?.searchName ?? null,
      userObjectiveKo: plan?.researchObjectiveKo ?? null,
      rankingBasis: {
        labelKo: summary.rankingObjectiveLabelKo,
        scopeKo: summary.rankingObjective === "balanced_composite"
          ? "기본 균형 종합 순위"
          : "같은 실행 비용 모델 그룹 안에서만 적용",
        finalReviewKo: "탐색 순위는 합격 게이트나 최종 추천을 바꾸지 않습니다. 최종 추천은 독립 검증·위험·비용 증거를 별도로 검토합니다.",
      },
      unavailableReasonKo: plan?.researchObjectiveKo
        ? ""
        : "탐색 계획에 저장된 사용자 목표가 없습니다. 목표가 제공되지 않았거나 안전한 저장 기준을 충족하지 않았습니다.",
    },
    paperResearchBasis: plan?.paperResearchBasis ?? null,
    backtestResearchBasis: plan?.backtestResearchBasis ?? null,
    strategyResearchBasis: plan?.strategyResearchBasis ?? null,
    settingProvenance,
    researchHypotheses: (plan?.researchHypotheses ?? []).map((hypothesis) => {
      const space = plannedSpaces.find((item) => item.id === hypothesis.patternSpaceId);
      if (!space) {
        return {
          ...hypothesis,
          patternSpaceLabelKo: null,
          searchEvaluatedCount: null,
          searchSpaceStatus: "not_mapped",
          searchSpaceEvidence: {
            coverage: "not_mapped" as const,
            evaluatedTrialCount: null,
            gatePassedTrialCount: null,
          },
        };
      }
      const attributedTrials = evaluatedTrialsForSpaceAttribution.filter(
        (trial) => trial.searchSpaceId === space.id,
      );
      const evidenceCoverage = searchSpaceAttributionCoverage;
      const evaluatedTrialCount =
        evidenceCoverage === "complete" ? attributedTrials.length : null;
      const gatePassedTrialCount = evidenceCoverage === "complete"
        ? attributedTrials.filter((trial) => trial.passed).length
        : null;
      const budgetAllocated = space.budgetAllocated;
      const uniqueAttributedIdentityCount = new Set(
        attributedTrials.map((trial) => trial.paramsHash),
      ).size;
      const sampleSufficient = evidenceCoverage === "complete" &&
          space.status === "completed" &&
          Number.isSafeInteger(budgetAllocated) &&
          (budgetAllocated ?? 0) > 0
        ? uniqueAttributedIdentityCount >= budgetAllocated!
        : null;
      const outcomeEvaluation = evaluateSearchFamilyGatePassHypothesis({
        patternSpaceLabelKo: SEARCH_PATTERN_LABELS_KO[space.id] ?? space.labelKo,
        hypothesisKo: hypothesis.hypothesisKo,
        testablePredictionKo: hypothesis.testablePredictionKo,
        falsificationCriteriaKo: hypothesis.falsificationCriteriaKo,
        jobStatus: job.status,
        jobFinished: Boolean(job.finishedAt),
        spaceStatus: space.status,
        evidenceCoverage: evidenceCoverage,
        evaluatedTrialCount,
        gatePassedTrialCount,
        sampleSufficient,
      });
      return {
        ...hypothesis,
        patternSpaceLabelKo: SEARCH_PATTERN_LABELS_KO[space.id] ?? space.labelKo,
        searchEvaluatedCount: evidenceCoverage === "complete"
          ? uniqueAttributedIdentityCount
          : null,
        searchSpaceStatus: space.status,
        searchSpaceEvidence: {
          coverage: evidenceCoverage,
          evaluatedTrialCount,
          gatePassedTrialCount,
        },
        ...(outcomeEvaluation ? { outcomeEvaluation } : {}),
      };
    }),
    scope: {
      symbols: [...job.symbols],
      timeframe: job.timeframe,
      analysisStartUtc: job.analysisStartUtc,
      analysisEndUtc: job.analysisEndUtc,
      evaluationWindows: (job.config.evaluationWindows ?? []).map((window) => ({
        id: window.id,
        fromOpenTime: window.fromOpenTime,
        toOpenTime: window.toOpenTime,
      })),
      evaluationWindowIds: [...job.config.evaluationWindowIds],
      dataVersion: job.config.dataVersion,
      searchVersion: job.searchVersion,
    },
    dataEvidence: {
      status: dataEvidenceStatus,
      attempts: dataEvidenceAttempts.map((attempt) => ({
        attemptId: attempt.attemptId,
        source: attempt.source,
        dataVersion: attempt.dataVersion,
        status: attempt.status,
        startedAt: attempt.startedAt,
        updatedAt: attempt.updatedAt,
        windows: attempt.windows,
      })),
    },
    outcome: reportOutcome,
    experiments: {
      persistedTrialCount: verifiedJobTrials.length,
      evaluatedCount,
      gatePassedCount: uniquePassedHashCount,
      unverifiedIdentityCount,
      incompleteEvaluationCount,
      rejectedTrialCount: verifiedJobTrials.filter(
        (trial) => !trial.passed || !trial.paramsHash || trial.paramsHash.startsWith("invalid_"),
      ).length,
      searchGateCandidateCount,
      failedTrialCountWithoutCustomerReason: failedWithoutReason,
      rejectionReasons: [...reasonCounts.entries()]
        .map(([code, count]) => ({ code, labelKo: formatResearchRejectionReasonKo(code), count }))
        .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code)),
    },
    candidates: reviewCandidates,
    rejectedTrials,
    appliedSearchGateCriteria,
    linkedBacktests,
    validation: {
      status: candidateReviewAssessments.some((assessment) => assessment.eligibleForUserReview)
        ? "SUFFICIENT_FOR_USER_REVIEW"
        : "INSUFFICIENT_EVIDENCE",
      overfittingDiagnostic: summary.cscvEvidence,
      checks: validationChecks,
      marketRegimeEvidence: {
        protocolVersion: MARKET_REGIME_EVIDENCE_VERSION,
        sampleRuleKo: `후보별·국면별 거래 ${MARKET_REGIME_MIN_TRADES}회 이상 및 진입 월 ${MARKET_REGIME_MIN_ENTRY_MONTHS}개월 이상인 국면 2개 이상. 통계적 신뢰도나 수익 보장을 뜻하지 않습니다.`,
        candidates: marketRegimeCandidateSummaries.map((candidate) => ({
          evidenceRef: candidate.evidenceRef,
          name: candidate.name,
          symbols: [...candidate.symbols],
          symbol: candidate.symbol,
          timeframe: candidate.timeframe,
          evidenceStatus: candidate.evidenceStatus,
          expectedWindowCount: candidate.expectedWindowCount,
          verifiedWindowCount: candidate.verifiedWindowCount,
          windows: candidate.windows,
        })),
      },
      riskConcentrationEvidence: {
        protocolVersion: RISK_CONCENTRATION_EVIDENCE_VERSION,
        ruleKo: RISK_CONCENTRATION_RULE_KO,
        candidates: riskConcentrationCandidateSummaries.map((candidate) => ({
          evidenceRef: candidate.evidenceRef,
          name: candidate.name,
          symbols: [...candidate.symbols],
          symbol: candidate.symbol,
          timeframe: candidate.timeframe,
          evidenceStatus: candidate.evidenceStatus,
          expectedWindowCount: candidate.expectedWindowCount,
          verifiedWindowCount: candidate.verifiedWindowCount,
          windows: candidate.windows,
        })),
      },
      missingEvidenceKo: [
        ...(validationChecks.chronologicalTrainTestSplit === "not_proven"
          ? ["저장된 탐색 창만으로는 시간순 학습/검증 분리를 증명할 수 없습니다."]
          : []),
        ...(validationChecks.untouchedOutOfSample === "not_proven"
          ? ["독립된 미사용 표본(out-of-sample) 증거를 확인할 수 없습니다."]
          : []),
        ...(walkForwardUnavailableReasonKo
          ? [walkForwardUnavailableReasonKo]
          : walkForward
            ? [
                ...(walkForward.evidenceIntegrity === "incomplete"
                  ? ["완료로 기록된 워크포워드 구간 중 저장된 독립 검증 증거를 다시 확인할 수 없는 항목이 있습니다."]
                  : []),
                walkForward.status === "completed"
                  ? "워크포워드 실행 기록은 완료되었지만 추천 적격이나 Paper/Live 승인 근거를 뜻하지 않습니다."
                  : `워크포워드 실행 기록 상태: ${walkForward.status}. 완료된 독립 검증으로 간주하지 않습니다.`,
              ]
            : ["저장된 결과에서 워크포워드 검증 증거를 확인할 수 없습니다."]),
        ...(unlinkedSummaryCandidateCount > 0
          ? [`${unlinkedSummaryCandidateCount}개 결과 요약 후보를 저장 실험과 정확히 연결하지 못했습니다. 연결이 확인되지 않은 후보는 보고서에서 제외했습니다.`]
          : []),
        ...(inconsistentSummaryCandidateCount > 0
          ? [`${inconsistentSummaryCandidateCount}개 결과 요약 후보 성과 값이 저장 실험과 일치하지 않아 제외했습니다.`]
          : []),
        ...(inconsistentFinalRecommendabilityCount > 0
          ? [`${inconsistentFinalRecommendabilityCount}개 결과 요약 후보의 최종 적격 판정이 저장 실험의 지표·검증 증거와 일치하지 않아 제외했습니다.`]
          : []),
        ...(candidateCardLinks.some((item) => item.canonicalHashMismatch)
          ? ["일부 탐색 적격 후보의 파라미터 해시가 실제 저장 파라미터와 일치하지 않아 후보와 내부 게이트 수를 제외했습니다."]
          : []),
        ...(summaryEvaluatedCountMismatch
          ? ["결과 요약 평가 수가 작업과 연결된 고유 저장 실험 수와 일치하지 않아 저장 실험 기준으로 표시했습니다."]
          : []),
        ...(unverifiedIdentityCount > 0
          ? [`${unverifiedIdentityCount}개 저장 실험의 파라미터 해시가 실제 파라미터와 일치하지 않아 평가·게이트 집계에서 제외했습니다.`]
          : []),
        ...(incompleteEvaluationCount > 0
          ? [`${incompleteEvaluationCount}개 저장 실험의 심볼·평가 구간 결과가 누락·중복되었거나 유한한 지표가 아니어서 평가·게이트 집계에서 제외했습니다.`]
          : []),
        ...(summaryGateCandidateCountUntrusted
          ? ["내부 게이트 통과 대표 수를 연결된 저장 실험으로 확인할 수 없습니다."]
          : []),
        ...(!summaryIdentityValid
          ? ["결과 요약이 현재 탐색과 연결되지 않아 요약 상태와 후보 수를 사용하지 않았습니다."]
          : []),
        ...(excludedTrialCount > 0
          ? [`${excludedTrialCount}개 저장 실험의 작업 ID 또는 반복 번호가 보고서와 일치하지 않거나 중복되어 집계에서 제외했습니다.`]
          : []),
        ...(validationChecks.marketRegimeCoverage === "not_proven"
          ? ["시장 국면별 성과를 판정할 캔들 해시와 후보·창 식별이 일치하는 거래 증거를 확인할 수 없습니다."]
          : validationChecks.marketRegimeCoverage === "insufficient_evidence"
            ? [`시장 국면별 표본이 부족합니다. 국면당 거래 ${MARKET_REGIME_MIN_TRADES}회·진입 월 ${MARKET_REGIME_MIN_ENTRY_MONTHS}개월 기준을 충족하는 국면이 2개 이상 필요합니다. 이 표본 규칙은 통계적 신뢰도를 보장하지 않습니다.`]
            : []),
        ...(heldOutValidation.status === "reserved"
          ? ["예약된 독립 구간 검증은 아직 실행되지 않았습니다."]
          : heldOutValidation.status === "unavailable"
            ? [heldOutValidation.unavailableReasonKo ?? "예약된 독립 구간 검증 증거를 확인할 수 없습니다."]
            : heldOutValidation.status === "insufficient_evidence"
              ? ["예약된 독립 구간은 평가되었지만 설정된 최소 거래 표본을 충족하지 못했습니다."]
              : heldOutValidation.status === "candidate_frozen" || heldOutValidation.status === "data_captured"
                ? ["예약 구간 검증이 아직 평가 완료되지 않았습니다."]
                : []),
        ...(heldOutValidation.sampleSufficient === true
          ? []
          : ["충분한 표본 수는 예약 검증에 설정된 최소 거래 기준만 뜻하며 통계적 신뢰도나 추천 적격을 보장하지 않습니다."]),
        ...(validationChecks.lookAheadBias === "not_proven"
          ? ["모든 평가 결과에 현재 평가 엔진의 룩어헤드 편향 방지 증거가 연결되어 있지 않습니다."]
          : []),
        ...(validationChecks.heldOutRiskCriteria === "not_proven"
          ? ["독립 구간 결과를 탐색 시점에 고정된 기준과 대조할 정책 해시 증거를 확인할 수 없습니다."]
          : validationChecks.heldOutRiskCriteria === "failed"
            ? ["독립 구간 결과가 탐색 시작 전에 고정된 필수 평가 기준을 통과하지 못했습니다."]
            : []),
        ...(validationChecks.riskConcentration === "not_proven"
          ? ["후보·창·입력 데이터와 일치하는 정규 백테스트 월별 손익 집중도 증거를 확인할 수 없습니다."]
          : validationChecks.riskConcentration === "insufficient_evidence"
            ? [`위험 집중도 판정 표본이 부족합니다. ${RISK_CONCENTRATION_MIN_ACTIVE_MONTHS}개 활성 월과 ${RISK_CONCENTRATION_MIN_POSITIVE_MONTHS}개 양수 손익 월이 필요합니다.`]
            : validationChecks.riskConcentration === "failed"
              ? [`적어도 한 평가 창에서 양수 월 손익의 최대 월 비중이 ${(RISK_CONCENTRATION_MAX_MONTH_SHARE * 100).toFixed(0)}%를 초과했습니다.`]
              : []),
        ...(validationChecks.inputDataSnapshot !== "captured"
          ? ["캔들 입력 데이터의 전체 범위·해시가 완료된 실행 증거로 확인되지 않습니다."]
          : []),
        ...(validationChecks.savedBacktest === "not_found_in_bounded_scan"
          ? ["연결된 저장 백테스트를 제한된 최근 기록 범위에서 확인하지 못했습니다."]
          : []),
      ],
    },
    heldOutValidation,
    ...(heldOutCandidateSetValidation ? { heldOutCandidateSetValidation } : {}),
    walkForward,
    walkForwardReservation,
    costAssumptions: executionProfile?.baseCostConfig ?? null,
    providerModelUsage: providerUsage,
    recommendation: {
      status: recommendationPolicy.status,
      policyStatus: "defined",
      policyVersion: recommendationPolicy.version,
      recommendationKind: recommendationPolicy.recommendationKind,
      recommendedEvidenceRef: recommendationPolicy.recommendedEvidenceRef,
      policyExplanationKo: recommendationPolicy.policyExplanationKo,
      candidateEvidenceRefs: recommendationPolicy.candidateEvidenceRefs,
      validationCandidateEvidenceRefs: validationCandidateRefs,
      rationaleKo: recommendationPolicy.status === "CANDIDATE_SHORTLIST"
        ? recommendationPolicy.rationaleKo
        : [
          ...(ownerReviewDispositionState?.status === "unavailable"
            ? ["개인 검토 상태를 확인할 수 없어 후보 목록과 Paper 준비를 보류합니다. 상태를 복구한 뒤 다시 확인하세요."]
            : allReviewEligibleCandidatesExcluded
              ? ["모든 증거 검토 적격 후보가 사용자의 개인 검토 목록에서 제외되어 현재 추천 목록이 비어 있습니다."]
              : recommendationPolicy.rationaleKo),
          heldOutValidation.unavailableReasonKo
            ? heldOutValidation.unavailableReasonKo
            : walkForwardUnavailableReasonKo
            ? walkForwardUnavailableReasonKo
            : walkForward?.status === "completed"
              ? completedWalkForwardReasonKo
              : heldOutValidation.status === "evaluated" ||
                  heldOutValidation.status === "insufficient_evidence"
                ? "예약된 미사용 구간의 결과는 별도로 기록했지만, 단일 구간은 워크포워드·전략 승인 증거가 아니므로 추천을 보류합니다."
                : heldOutValidation.status === "reserved"
                  ? "독립 검증 구간이 예약되어 있으나 아직 실행되지 않아 추천을 보류합니다."
                  : walkForward
                    ? `워크포워드 실행 상태는 ${walkForward.status}이며 완료·통과를 확인할 수 없어 추천을 보류합니다.`
                    : "독립된 미사용 표본과 워크포워드 검증이 확인되지 않아 현재 추천을 보류합니다.",
          ...(validationCandidateRefs.length > 0
            ? [`${validationCandidateRefs.length}개 후보가 탐색 내부 게이트를 통과했으며, 독립 검증 대상으로만 보관합니다.`]
            : ["독립 검증 대상으로 지정할 탐색 적격 후보가 없습니다."]),
        ],
      nextActionKo: recommendationPolicy.status === "CANDIDATE_SHORTLIST"
        ? recommendationPolicy.candidateEvidenceRefs.length === 1
      ? "AI 연구 우선 검토 추천은 거래 신호가 아닙니다. 후보의 저장 실험·독립 검증·비용 가정을 직접 확인하세요. 실제 Paper 준비와 시작은 별도 사용자 승인 및 안전 검사를 거쳐야 하며 Live 권한을 부여하지 않습니다."
          : "비지배 후보들을 비교 화면에서 확인하고 직접 선택하세요. 자동 승자 선정이나 Paper/Live 권한 부여는 하지 않습니다."
        : ownerReviewDispositionState?.status === "unavailable"
          ? "개인 검토 상태 저장소를 확인한 뒤 보고서를 다시 확인하세요. 확인 전에는 후보 비교 목록과 Paper 준비를 제공하지 않습니다."
          : allReviewEligibleCandidatesExcluded
            ? "제외한 후보를 다시 검토하려면 각 후보의 검토 제외를 해제하세요. Search 순위와 저장 증거는 변경되지 않았습니다."
        : !reportOutcome.isPresentedAsCompleted
          ? "탐색 결과가 최종 상태가 아닙니다. 완료 후 독립 검증 여부를 확인하세요."
          : walkForwardUnavailableReasonKo
            ? "저장된 워크포워드 기록 무결성을 확인하고 복구한 뒤 보고서를 다시 확인하세요. 복구 전에는 추천하지 않습니다."
            : heldOutValidation.status === "unavailable" && heldOutValidation.unavailableReasonKo
              ? heldOutValidation.unavailableReasonKo
            : heldOutValidation.status === "insufficient_evidence"
              ? "예약 구간에서 거래 표본이 부족합니다. 이미 결과를 확인한 예약 구간은 파라미터 조정이나 재탐색에 재사용하지 마세요. 시간순으로 새로 분리한 미사용 기간과 추가 워크포워드 구간으로 표본을 확보한 뒤 다시 평가하세요. 그 전에는 후보 추천과 Paper 준비를 보류합니다."
              : heldOutValidation.status === "evaluated"
                ? heldOutValidation.riskCriteriaPassed === false
                  ? "예약된 미사용 구간에서 사전 고정 기준을 통과하지 못했습니다. 이 구간에 맞춰 파라미터를 조정하거나 재탐색하지 말고 현재 후보를 보류하세요. 새 후보는 새로 분리한 미사용 구간과 워크포워드로 검증해야 합니다. 추천과 Paper 준비는 보류합니다."
                  : heldOutValidation.riskCriteriaPassed === null
                    ? "예약 구간 평가는 끝났지만 사전 고정 기준과 결과를 연결하는 증거를 확인하지 못했습니다. 정책·후보·비용 증거를 확인하기 전에는 통과로 간주하거나 추천·Paper 준비를 진행하지 마세요."
                    : "예약된 미사용 구간의 사전 고정 기준은 통과했지만, 단일 구간 통과만으로 추천 자격이 생기지는 않습니다. 이 구간을 재탐색이나 파라미터 조정에 재사용하지 말고 보고서의 남은 검증 보류 사유를 확인하세요. 모든 필수 증거가 갖춰지기 전에는 추천과 Paper 준비를 보류합니다."
                : heldOutValidation.status === "reserved"
                  ? "예약된 미사용 구간 검증을 실행한 뒤 결과를 검토하세요. 검증 전에는 추천하지 마세요."
                  : walkForward?.status === "completed"
                    ? completedWalkForwardNextActionKo
                    : walkForward
                      ? "워크포워드 실행 상태를 확인하고 남은 구간을 완료하세요. 실행 완료만으로 추천 자격이 생기지는 않습니다."
                      : validationCandidateRefs.length > 0
                        ? "보관된 후보를 독립된 미사용 표본과 워크포워드 절차로 검증하기 전에는 추천하지 마세요."
                        : "추천할 후보가 없습니다. 현재 저장된 증거에서 독립 검증 대상을 확인하지 못했습니다.",
    },
    candidateReviewPolicy: {
      version: CANDIDATE_REVIEW_POLICY_VERSION,
      eligibleCandidateEvidenceRefs: candidateReviewAssessments
        .filter((assessment) => assessment.eligibleForUserReview)
        .map((assessment) => assessment.evidenceRef),
      assessments: candidateReviewAssessments,
    },
    ...(ownerReviewDispositionState ? { ownerReviewState: ownerReviewDispositionState.status } : {}),
    limitationsKo: [
      plan
        ? plan.researchObjectiveKo
          ? `탐색 이름: ${plan.searchName}. 사용자 목표는 원문을 작업 계획에서 불러왔습니다.`
          : `탐색 이름: ${plan.searchName}. 사용자 목표가 이 작업 계획에 저장되지 않았습니다.`
        : "저장된 탐색 계획을 찾지 못했습니다.",
      ...((plan?.researchHypotheses?.length ?? 0) > 0
        ? ["연결 패턴 영역의 평가 수는 Search 작업 기록이며, 자연어 가설의 예측·기각 기준을 직접 자동 검증한 결과가 아닙니다."]
        : []),
      summary.provenanceNote,
      "추천 가능 표시는 탐색 내부 게이트 결과이며 독립적인 OOS/워크포워드 승인으로 간주하지 않습니다.",
      "서로 다른 탐색 작업 간 후보를 반복 비교할 때 발생하는 선택 편향에 대한 순차 다중검정 보정은 적용되지 않았습니다.",
      ...(heldOutValidation.status === "unavailable"
        ? [heldOutValidation.unavailableReasonKo ?? "예약된 독립 검증 자료를 확인할 수 없습니다."]
        : heldOutValidation.status === "insufficient_evidence"
          ? ["예약된 독립 구간은 표본 부족으로 기록되었으며 추천 또는 Paper/Live 승인 근거가 아닙니다."]
          : heldOutValidation.status === "evaluated"
            ? ["예약된 단일 독립 구간 결과만으로 워크포워드 또는 Paper/Live 승인 자격이 성립하지 않습니다."]
            : []),
      ...(dataEvidenceStatus !== "captured"
        ? ["실제 평가 입력 캔들의 전체 스냅샷 증거가 없어 해당 탐색 입력을 완전히 재현할 수 없습니다."]
        : []),
      ...(input.backtestScanLimitReached
        ? [`저장 백테스트 조회는 최근 ${input.backtestScanLimit}개로 제한되어 연결 범위가 완전하지 않을 수 있습니다.`]
        : []),
    ],
    evidenceRefs: [
      `strategy-search:${job.id}`,
      ...dataEvidenceAttempts.map((attempt) => `search-data:${job.id}:${attempt.attemptId}`),
      ...candidates.map((candidate) => candidate.evidenceRef),
      ...(heldOutValidation.candidate
        ? [`heldout-validation:${job.id}:${heldOutValidation.candidate.iteration}`]
        : []),
      ...(walkForward ? [`walk-forward:${job.id}`] : []),
      ...linkedBacktests.map((run) => `backtest:${run.runId}`),
    ],
    backtestScan: {
      limit: input.backtestScanLimit,
      limitReached: input.backtestScanLimitReached,
    },
  };
  const reportId = `research_report_${crypto.createHash("sha256").update(canonicalReportJson(reportPayload)).digest("hex").slice(0, 20)}`;
  return { ...reportPayload, reportId };
}

function customerStatusLabel(value: string): string {
  const labels: Record<string, string> = {
    passed: "통과",
    failed: "기준 미충족",
    partial: "일부 확인",
    not_run: "미실행",
    present: "확인됨",
    not_found_in_bounded_scan: "탐색 평가 기간과 일치하는 백테스트 없음",
    not_proven: "근거 확인 안 됨",
    not_reserved: "예약되지 않음",
    reserved: "실행 대기",
    unavailable: "근거 확인 불가",
    captured: "데이터 확보",
    data_captured: "데이터 확보",
    candidate_frozen: "후보 고정",
    evaluated: "평가 완료",
    insufficient_evidence: "근거 부족",
    market_regime_sample_insufficient: "표본 부족",
    queued: "대기",
    running: "진행 중",
    completed: "완료",
    exhausted: "탐색 공간 소진",
    no_recommendation: "추천 없음",
    no_candidate: "통과 후보 없음",
    searching: "탐색 중",
    evaluating: "평가 중",
    pending: "대기",
  };
  return labels[value] ?? "확인 필요";
}

function customerSearchSpaceStatusLabel(
  spaceStatus: string,
  jobStatus: string,
): string {
  if (spaceStatus === "failed") return "평가 실패";
  if (spaceStatus === "skipped") return "탐색 건너뜀";
  if (spaceStatus !== "active") return customerStatusLabel(spaceStatus);
  if (jobStatus === "running" || jobStatus === "pause_requested") {
    return "진행 중";
  }
  if (["completed", "failed", "cancelled", "interrupted"].includes(jobStatus)) {
    return "작업 종료 시 미완료";
  }
  return "확인 필요";
}

function customerWalkForwardStatusLabel(value: string): string {
  return value === "failed" ? "워크포워드 실행 실패" : customerStatusLabel(value);
}

function customerWalkForwardFoldStatusLabel(value: string): string {
  return value === "failed" ? "검증 구간 실행 실패" : customerStatusLabel(value);
}

const VALIDATION_CHECK_LABELS: Record<keyof AgentResearchReport["validation"]["checks"], string> = {
  searchCostStress: "전체 실험 비용 스트레스",
  searchParameterJitter: "전체 실험 파라미터 민감도",
  savedBacktest: "탐색 평가 기간 일치 백테스트",
  chronologicalTrainTestSplit: "시간순 학습·검증 분리",
  untouchedOutOfSample: "독립 구간 데이터",
  walkForward: "워크포워드",
  marketRegimeCoverage: "시장 국면별 표본 범위",
  tradeSampleSufficiency: "거래 표본 충분성",
  heldOutRiskCriteria: "독립 구간 성과 기준",
  lookAheadBias: "미래 데이터 참조 점검",
  riskConcentration: "위험 집중도",
  inputDataSnapshot: "입력 데이터 스냅샷",
};

/** Customer-safe report projection. Internal IDs, hashes, and engine codes stay server-side. */
export function projectCustomerDataEvidence(
  report: Pick<AgentResearchReport, "scope" | "dataEvidence">,
): NonNullable<AgentResearchReportCustomerView["dataEvidence"]> {
  const windowIds = Array.isArray(report.scope.evaluationWindowIds)
    ? report.scope.evaluationWindowIds
    : [];
  const expectedWindowKeys = new Set(report.scope.symbols.flatMap((symbol) =>
    windowIds.map((windowId) => `${symbol}|${report.scope.timeframe}|${windowId}`),
  ));
  const evidenceAttempts = [...(report.dataEvidence?.attempts ?? [])]
    .filter((attempt) => attempt.dataVersion === report.scope.dataVersion)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const completeInputAttempt = evidenceAttempts.find((attempt) => {
    if (attempt.status !== "captured" || attempt.windows.length !== expectedWindowKeys.size || expectedWindowKeys.size === 0) return false;
    const seen = new Set<string>();
    for (const window of attempt.windows) {
      const key = `${window.symbol}|${window.timeframe}|${window.windowId}`;
      if (
        !expectedWindowKeys.has(key) || seen.has(key) ||
        !Number.isInteger(window.candleCount) || window.candleCount <= 0 ||
        !/^[a-f0-9]{64}$/i.test(window.candleSha256) ||
        !Number.isFinite(Date.parse(window.requestedFromUtc)) ||
        !Number.isFinite(Date.parse(window.requestedToUtc)) ||
        !window.actualFirstCandleUtc || !window.actualLastCandleUtc ||
        !Number.isFinite(Date.parse(window.actualFirstCandleUtc)) ||
        !Number.isFinite(Date.parse(window.actualLastCandleUtc))
      ) return false;
      seen.add(key);
    }
    return seen.size === expectedWindowKeys.size;
  });
  const selectedInputAttempt = completeInputAttempt ?? evidenceAttempts.find((attempt) =>
    attempt.windows.length > 0,
  ) ?? null;
  const sourceLabels: Record<JobDataEvidenceAttempt["source"], string> = {
    binance_historical: "Binance 과거 데이터",
    preloaded_fixture: "사전 적재 데이터",
    custom_loader: "사용자 지정 데이터 로더",
  };
  const windows = selectedInputAttempt?.windows.flatMap((window) => {
    const key = `${window.symbol}|${window.timeframe}|${window.windowId}`;
    const windowIndex = windowIds.indexOf(window.windowId);
    if (
      !expectedWindowKeys.has(key) || window.timeframe !== report.scope.timeframe ||
      windowIndex < 0 || !Number.isInteger(window.candleCount) || window.candleCount <= 0 ||
      !/^[a-f0-9]{64}$/i.test(window.candleSha256) ||
      !Number.isFinite(Date.parse(window.requestedFromUtc)) ||
      !Number.isFinite(Date.parse(window.requestedToUtc))
    ) return [];
    return [{
      symbol: window.symbol,
      timeframe: window.timeframe,
      windowNumber: windowIndex + 1,
      requestedFromUtc: window.requestedFromUtc,
      requestedToUtc: window.requestedToUtc,
      actualFirstCandleUtc: window.actualFirstCandleUtc,
      actualLastCandleUtc: window.actualLastCandleUtc,
      candleCount: window.candleCount,
    }];
  }) ?? [];
  return {
    status: completeInputAttempt
      ? "captured"
      : windows.length > 0 || report.dataEvidence?.status !== "missing"
        ? "partial"
        : "missing",
    sourceLabelKo: selectedInputAttempt ? sourceLabels[selectedInputAttempt.source] : null,
    windows,
  };
}

export function projectCustomerResearchReport(
  report: AgentResearchReport,
): AgentResearchReportCustomerView {
  const overfittingDiagnostic = customerOverfittingDiagnostic(
    report.validation.overfittingDiagnostic,
  );
  return {
    isDemoFixture: isDemoJobId(report.source.jobId),
    searchName: report.objective.searchName,
    objectiveKo: report.objective.userObjectiveKo,
    rankingBasis: { ...report.objective.rankingBasis },
    ...(report.execution ? { execution: { ...report.execution } } : {}),
    paperFollowUpEvidence: report.paperResearchBasis
      ? {
          paperSessionId: report.paperResearchBasis.paperSessionId,
          strategyName: report.paperResearchBasis.strategyName,
          symbol: report.paperResearchBasis.symbol,
          timeframe: report.paperResearchBasis.timeframe,
          capturedAt: report.paperResearchBasis.capturedAt,
          sessionUpdatedAt: report.paperResearchBasis.sessionUpdatedAt,
          ...(report.paperResearchBasis.operationalState
            ? { operationalState: { ...report.paperResearchBasis.operationalState } }
            : {}),
          paperMetrics: { ...report.paperResearchBasis.paperMetrics },
          backtestBaseline: report.paperResearchBasis.backtestBaseline.status === "verified"
            ? {
                status: "verified",
                runId: report.paperResearchBasis.backtestBaseline.runId,
                symbol: report.paperResearchBasis.backtestBaseline.symbol,
                timeframe: report.paperResearchBasis.backtestBaseline.timeframe,
                metrics: { ...report.paperResearchBasis.backtestBaseline.metrics },
              }
            : { status: report.paperResearchBasis.backtestBaseline.status },
        }
      : null,
    backtestFollowUpEvidence: report.backtestResearchBasis
      ? {
          backtestRunId: report.backtestResearchBasis.backtestRunId,
          strategyName: report.backtestResearchBasis.strategyName,
          symbol: report.backtestResearchBasis.symbol,
          timeframe: report.backtestResearchBasis.timeframe,
          period: { ...report.backtestResearchBasis.period },
          completedAt: report.backtestResearchBasis.completedAt,
          engineVersion: report.backtestResearchBasis.engineVersion,
          dataEvidence: { ...report.backtestResearchBasis.dataEvidence },
          metrics: { ...report.backtestResearchBasis.metrics },
        }
      : null,
    strategyFollowUpEvidence: report.strategyResearchBasis
      ? {
          strategyName: report.strategyResearchBasis.strategyName,
          strategyType: report.strategyResearchBasis.strategyType,
        }
      : null,
    settingProvenance: {
      ...report.settingProvenance,
      explicitRequirements: report.settingProvenance.explicitRequirements.map((item) => ({ ...item })),
      knownDefaults: report.settingProvenance.knownDefaults.map((item) => ({ ...item })),
      unresolvedRequirements: [...report.settingProvenance.unresolvedRequirements],
    },
    researchHypotheses: report.researchHypotheses.map((hypothesis) => ({
      titleKo: hypothesis.titleKo,
      hypothesisKo: hypothesis.hypothesisKo,
      rationaleKo: hypothesis.rationaleKo,
      testablePredictionKo: hypothesis.testablePredictionKo,
      falsificationCriteriaKo: hypothesis.falsificationCriteriaKo,
      assumptionsKo: [...hypothesis.assumptionsKo],
      patternSpaceLabelKo: hypothesis.patternSpaceLabelKo ?? "탐색 영역 연결 없음",
      ...(hypothesis.origin ? { origin: hypothesis.origin } : {}),
      searchEvaluatedCount: hypothesis.searchEvaluatedCount,
      searchSpaceStatusKo: hypothesis.searchSpaceStatus === "not_mapped"
        ? "탐색 영역 미연결"
        : customerSearchSpaceStatusLabel(hypothesis.searchSpaceStatus, report.source.status),
      searchSpaceEvidence: { ...hypothesis.searchSpaceEvidence },
      ...(hypothesis.outcomeEvaluation
        ? {
            outcomeEvaluation: {
              status: hypothesis.outcomeEvaluation.status,
              criteriaKo: hypothesis.outcomeEvaluation.criteriaKo,
              evaluatedTrialCount: hypothesis.outcomeEvaluation.evaluatedTrialCount,
              gatePassedTrialCount: hypothesis.outcomeEvaluation.gatePassedTrialCount,
              explanationKo: hypothesis.outcomeEvaluation.explanationKo,
              limitationKo: hypothesis.outcomeEvaluation.limitationKo,
            },
          }
        : {}),
      status: "untested",
    })),
    scope: {
      symbols: [...report.scope.symbols],
      timeframe: report.scope.timeframe,
      analysisStartUtc: report.scope.analysisStartUtc,
      analysisEndUtc: report.scope.analysisEndUtc,
    },
    dataEvidence: projectCustomerDataEvidence(report),
    outcomeKo: report.outcome.detailKo,
    experiments: {
      persistedTrialCount: report.experiments.persistedTrialCount,
      evaluatedCount: report.experiments.evaluatedCount,
      gatePassedCount: report.experiments.gatePassedCount,
      unverifiedIdentityCount: report.experiments.unverifiedIdentityCount,
      incompleteEvaluationCount: report.experiments.incompleteEvaluationCount,
      rejectedTrialCount: report.experiments.rejectedTrialCount,
      unclassifiedFailureCount: report.experiments.failedTrialCountWithoutCustomerReason,
      rejectionReasons: report.experiments.rejectionReasons.map(({ labelKo, count }) => ({ labelKo, count })),
    },
    searchGateCriteria: report.appliedSearchGateCriteria
      ? report.appliedSearchGateCriteria.map((criterion) => ({ ...criterion }))
      : null,
    candidates: report.candidates.map((candidate) => ({
      rank: candidate.rank,
      reviewToken: candidateReviewToken(report.source.jobId, candidate),
      name: candidate.name,
      symbols: [...candidate.symbols],
      symbol: candidate.symbol,
      timeframe: candidate.timeframe,
      searchSpaceLabelKo: candidate.searchSpaceLabelKo,
      searchGatePassed: candidate.status === "search_gate_qualified",
      statusKo: customerSearchCandidateStatusKo(report, candidate),
      executionModelLabelKo: customerExecutionModelLabelKo(candidate.engineCostModel),
      reservedValidationEligible: candidate.reservedValidationEligible === true,
      reviewEligibilityKo: candidate.reviewEligibility
        ? "사용자 검토 정책 통과 · 거래 권한 아님"
        : "사용자 검토 기준 미충족",
      recommendationSelectionKo: report.recommendation.candidateEvidenceRefs.includes(candidate.evidenceRef)
        ? report.recommendation.recommendationKind === "RECOMMEND_FOR_USER_REVIEW" &&
          report.recommendation.recommendedEvidenceRef === candidate.evidenceRef
          ? "AI 연구 우선 검토 추천 · 사용자 확인 필요 · 거래 권한 아님"
          : "저장 지표의 비지배 비교 목록 · 단일 추천 없음"
        : candidate.ownerReviewDisposition === "excluded_from_review"
          ? "사용자가 내 검토에서 제외"
          : candidate.ownerReviewDisposition === "unavailable"
            ? "개인 검토 상태 확인 불가 · 추천 및 Paper 준비 보류"
        : candidate.reviewEligibility
          ? "사용자 검토 기준은 통과했지만 현재 비지배 목록에는 포함되지 않음"
          : "필수 검토 근거 미충족 · 추천 목록에서 제외",
      reviewBlockersKo: candidate.reviewBlockers.map((blocker) =>
        CANDIDATE_REVIEW_BLOCKER_LABELS_KO[blocker],
      ),
      ...(() => {
        const paperPreparation = resolveCandidatePaperPreparation({
          report,
          expectedJobId: report.source.jobId,
          candidateRank: candidate.rank,
        });
        return {
          paperPreparationAvailable: paperPreparation.available,
          paperPreparationStatusKo: paperPreparation.available
            ? "Paper 준비 계획 검토 가능 · 준비와 시작은 각각 별도 승인"
            : "Paper 준비 보류",
          paperPreparationReasonKo: paperPreparation.available
            ? null
            : PAPER_PREPARATION_BLOCK_LABELS_KO[paperPreparation.block],
        };
      })(),
      searchChecks: {
        costStress: candidate.stressPassed === true
          ? "passed"
          : candidate.stressPassed === false
            ? "failed"
            : "not_recorded",
        parameterJitter: candidate.jitterPassed === true
          ? "passed"
          : candidate.jitterPassed === false
            ? "failed"
            : "not_recorded",
      },
      ...(candidate.costStressEvidence
        ? { costStressEvidence: { ...candidate.costStressEvidence } }
        : {}),
      ...(candidate.parameterSensitivityEvidence
        ? {
            parameterSensitivityEvidence: {
              sampleCount: candidate.parameterSensitivityEvidence.sampleCount,
              passedSampleCount: candidate.parameterSensitivityEvidence.passedSampleCount,
              minimumPassRate: candidate.parameterSensitivityEvidence.minimumPassRate,
              observedPassRate: candidate.parameterSensitivityEvidence.observedPassRate,
              maximumAllowedDropRatio: candidate.parameterSensitivityEvidence.maximumAllowedDropRatio,
              observedMaximumDropRatio: candidate.parameterSensitivityEvidence.observedMaximumDropRatio,
              dropBasisKo: candidate.parameterSensitivityEvidence.dropBasisKo,
            },
          }
        : {}),
      metrics: { ...candidate.metrics },
      ...(candidate.marketResults
        ? {
            marketResults: candidate.marketResults.map((result) => ({
              symbol: result.symbol,
              windowNumber: Math.max(0, report.scope.evaluationWindowIds.indexOf(result.windowId)) + 1,
              windowLabel: result.windowLabel,
              requestedFromUtc: epochMsToIsoOrNull(result.requestedFrom),
              requestedToUtc: epochMsToIsoOrNull(result.requestedTo),
              requiredForPass: result.requiredForPass,
              totalReturn: result.totalReturn,
              mdd: result.mdd,
              tradeCount: result.tradeCount,
              winRate: result.winRate,
              profitFactor: result.profitFactor,
              totalCost: result.totalCost,
            })),
          }
        : {}),
    })),
    recommendationDecision: {
      kind: report.recommendation.recommendationKind,
      candidateRank: report.recommendation.recommendedEvidenceRef
        ? report.candidates.find((candidate) =>
            candidate.evidenceRef === report.recommendation.recommendedEvidenceRef,
          )?.rank ?? null
        : null,
    },
    rejectedTrials: report.rejectedTrials.map((trial) => ({
      attempt: trial.attempt,
      name: trial.name,
      searchSpaceLabelKo: trial.searchSpaceLabelKo,
      symbols: [...trial.symbols],
      timeframe: trial.timeframe,
      statusKo: "탐색 내부 기준 미통과",
      rejectionReasonsKo: [...trial.rejectionReasonsKo],
      searchChecks: {
        costStress: trial.costStressStatus,
        parameterSensitivity: trial.parameterSensitivityStatus,
      },
      ...(trial.costStressEvidence
        ? { costStressEvidence: { ...trial.costStressEvidence } }
        : {}),
      ...(trial.parameterSensitivityEvidence
        ? { parameterSensitivityEvidence: { ...trial.parameterSensitivityEvidence } }
        : {}),
      ...(trial.marketResults
        ? {
            marketResults: trial.marketResults.map((result) => ({
              symbol: result.symbol,
              windowNumber: Math.max(0, report.scope.evaluationWindowIds.indexOf(result.windowId)) + 1,
              windowLabel: result.windowLabel,
              requestedFromUtc: epochMsToIsoOrNull(result.requestedFrom),
              requestedToUtc: epochMsToIsoOrNull(result.requestedTo),
              requiredForPass: result.requiredForPass,
              totalReturn: result.totalReturn,
              mdd: result.mdd,
              tradeCount: result.tradeCount,
              winRate: result.winRate,
              profitFactor: result.profitFactor,
              totalCost: result.totalCost,
            })),
          }
        : {}),
    })),
    ...(report.ownerReviewState ? { ownerReviewState: report.ownerReviewState } : {}),
    candidateReviewPolicy: {
      version: report.candidateReviewPolicy.version,
      eligibleCandidateCount: report.candidateReviewPolicy.eligibleCandidateEvidenceRefs.length,
      summaryKo: report.ownerReviewState === "unavailable"
        ? "개인 검토 상태를 확인할 수 없어 후보 목록과 Paper 준비를 보류합니다. 증거 기반 검토 적격성은 변경하지 않았습니다."
        : report.ownerReviewState === "available" &&
            report.candidates.some((candidate) => candidate.ownerReviewDisposition === "excluded_from_review") &&
            report.recommendation.candidateEvidenceRefs.length === 0
          ? "사용자가 검토에서 제외한 후보가 있어 현재 개인 검토 목록에 표시하지 않습니다. Search 순위와 증거 기반 적격성은 변경되지 않았습니다."
        : report.candidateReviewPolicy.eligibleCandidateEvidenceRefs.length > 0
        ? report.recommendation.recommendationKind === "RECOMMEND_FOR_USER_REVIEW"
          ? `${report.candidateReviewPolicy.eligibleCandidateEvidenceRefs.length}개 후보가 필수 증거 검토를 통과했고, 유일한 비지배 후보 1개를 AI 연구 우선 검토 대상으로 추천합니다. 사용자가 직접 확인해야 하며 거래 신호나 Paper/Live 권한이 아닙니다.`
          : `${report.candidateReviewPolicy.eligibleCandidateEvidenceRefs.length}개 후보가 필수 증거 검토를 통과했습니다. 이 중 ${report.recommendation.candidateEvidenceRefs.length}개를 수익률·낙폭 비지배 비교 선택지로 제시합니다. 단일 추천이나 실행 권한은 아닙니다.`
        : "모든 필수 검증 근거를 충족한 사용자 검토 후보가 없습니다. 후보별 보류 사유를 확인하세요.",
      criteriaKo: [...CANDIDATE_REVIEW_POLICY_CRITERIA_KO],
    },
    linkedBacktests: report.linkedBacktests.flatMap((run) => {
      const candidate = report.candidates.find((item) =>
        item.iteration === run.iteration && item.paramsHash === run.paramsHash &&
        matchesResearchMarketConfiguration({
          symbol: item.symbol,
          timeframe: item.timeframe,
        }, { symbols: run.symbols ?? [], timeframe: run.timeframe ?? "" }),
      );
      if (!candidate || run.dataSource !== "binance") return [];
      const paperPreparation = resolveCandidatePaperPreparation({
        report,
        expectedJobId: report.source.jobId,
        candidateRank: candidate.rank,
        backtestRunId: run.runId,
      });
      const candidatePreparation = resolveCandidatePaperPreparation({
        report,
        expectedJobId: report.source.jobId,
        candidateRank: candidate.rank,
      });
      return [{
        candidateRank: candidate.rank,
        backtestRunId: run.runId,
        paperPreparationSelectable: paperPreparation.available,
        paperPreparationSelectionRequired:
          !candidatePreparation.available && candidatePreparation.block === "backtest_ambiguous",
        paperPreparationReasonKo: paperPreparation.available
          ? null
          : PAPER_PREPARATION_BLOCK_LABELS_KO[paperPreparation.block],
        requestedFromUtc: epochMsToIsoOrNull(run.fromOpenTime ?? null),
        requestedToUtc: epochMsToIsoOrNull(run.toOpenTime ?? null),
        candidateName: candidate.name,
        symbols: [...(run.symbols ?? [])],
        timeframe: run.timeframe ?? "",
        actualFirstCandleTime: run.actualFirstCandleTime ?? null,
        actualLastCandleTime: run.actualLastCandleTime ?? null,
        createdAt: run.createdAt,
        statusKo: customerStatusLabel(run.status),
        dataSourceLabel: "Binance 과거 데이터" as const,
        totalReturn: run.totalReturn,
        mdd: run.mdd,
        tradeCount: run.tradeCount,
        profitFactor: run.profitFactor,
        totalCostUsdt: run.totalCostUsdt,
        feeRate: run.feeRate,
        slippageRate: run.slippageRate,
      }];
    }),
    validation: {
      statusKo: report.validation.status === "SUFFICIENT_FOR_USER_REVIEW"
        ? "사용자 검토 필수 근거 충족 · 거래 추천·권한·성과 보장 아님"
        : "근거 부족",
      ...(overfittingDiagnostic ? { overfittingDiagnostic } : {}),
      checks: Object.entries(report.validation.checks).map(([key, status]) => ({
        labelKo: VALIDATION_CHECK_LABELS[key as keyof AgentResearchReport["validation"]["checks"]] ?? "검증 항목",
        statusKo: key === "untouchedOutOfSample" && status === "present"
          ? "확보됨 · 통과 판정 아님"
          : key === "walkForward" && status === "failed"
            ? customerWalkForwardStatusLabel(status)
          : customerStatusLabel(status),
      })),
      missingEvidenceKo: [...report.validation.missingEvidenceKo],
        marketRegimeEvidence: {
          protocolVersion: report.validation.marketRegimeEvidence.protocolVersion,
          sampleRuleKo: report.validation.marketRegimeEvidence.sampleRuleKo,
          candidates: report.validation.marketRegimeEvidence.candidates.map((candidate) => ({
            name: candidate.name,
            symbols: [...candidate.symbols],
            symbol: candidate.symbol,
            timeframe: candidate.timeframe,
            evidenceStatus: candidate.evidenceStatus,
            expectedWindowCount: candidate.expectedWindowCount,
            verifiedWindowCount: candidate.verifiedWindowCount,
            windows: candidate.windows.map((window) => ({
              ...window,
              regimes: window.regimes.map((regime) => ({ ...regime })),
            })),
          })),
        },
        riskConcentrationEvidence: {
          protocolVersion: report.validation.riskConcentrationEvidence.protocolVersion,
          ruleKo: report.validation.riskConcentrationEvidence.ruleKo,
          candidates: report.validation.riskConcentrationEvidence.candidates.map((candidate) => ({
            name: candidate.name,
            symbols: [...candidate.symbols],
            symbol: candidate.symbol,
            timeframe: candidate.timeframe,
            evidenceStatus: candidate.evidenceStatus,
            expectedWindowCount: candidate.expectedWindowCount,
            verifiedWindowCount: candidate.verifiedWindowCount,
            windows: candidate.windows.map((window) => ({ ...window })),
          })),
        },
    },
    heldOutValidation: {
      statusKo: customerStatusLabel(report.heldOutValidation.status),
      eligibleCandidateRanks: report.candidates
        .filter((candidate) => report.recommendation.validationCandidateEvidenceRefs.includes(candidate.evidenceRef))
        .map((candidate) => candidate.rank),
      candidate: report.heldOutValidation.candidate
        ? (() => {
            const linkedCandidate = report.candidates.find(
              (candidate) => candidate.evidenceRef === report.heldOutValidation.candidate?.evidenceRef,
            );
            return linkedCandidate
              ? {
                  rank: linkedCandidate.rank,
                  name: linkedCandidate.name,
                  symbol: linkedCandidate.symbol,
                  timeframe: linkedCandidate.timeframe,
                  searchSpaceLabelKo: linkedCandidate.searchSpaceLabelKo,
                }
              : null;
          })()
        : null,
      sampleSufficient: report.heldOutValidation.sampleSufficient,
      riskCriteriaPassed: report.heldOutValidation.riskCriteriaPassed,
      minimumTradesPerSymbol: report.heldOutValidation.minimumTradesPerSymbol,
      failedCriteriaKo: [...(report.heldOutValidation.failedCriteriaKo ?? [])],
      evaluatedWindows: report.heldOutValidation.evaluatedWindows.map((window) => ({ ...window })),
      capturedWindowCount: report.heldOutValidation.holdoutEvidence.length,
    },
    ...(report.heldOutCandidateSetValidation
      ? {
          heldOutCandidateSetValidation: {
            status: report.heldOutCandidateSetValidation.status,
            recommendationEligible: false as const,
            winnerSelected: false as const,
            candidates: report.heldOutCandidateSetValidation.candidates.map((candidate) => ({
              rank: candidate.rank,
              name: candidate.name,
              status: candidate.status,
              sampleSufficient: candidate.sampleSufficient,
              evaluatedWindows: candidate.evaluatedWindows.map((window) => ({ ...window })),
            })),
            explanationKo: report.heldOutCandidateSetValidation.explanationKo,
          },
        }
      : {}),
    walkForward: report.walkForward
      ? {
          statusKo: customerWalkForwardStatusLabel(report.walkForward.status),
          foldCount: report.walkForward.foldCount,
          candidateParameterConsistencyKo: report.walkForward.candidateParameterConsistency === "same_parameters"
            ? "검증 연결된 모든 구간의 후보 파라미터 구성이 일치합니다."
            : report.walkForward.candidateParameterConsistency === "varied_parameters"
              ? "검증 연결된 구간에서 서로 다른 후보 파라미터 구성이 선택됐습니다."
              : "모든 구간의 후보 파라미터 구성을 비교할 증거가 부족합니다.",
          folds: report.walkForward.folds.map((fold) => ({
            foldNumber: fold.foldNumber,
            statusKo: customerWalkForwardFoldStatusLabel(fold.status),
            sampleSufficient: fold.sampleSufficient,
            riskCriteriaPassed: fold.riskCriteriaPassed,
            holdoutEvidenceCaptured: fold.holdoutEvidenceCaptured,
            ...(fold.verifiedResults ? { verifiedResults: fold.verifiedResults.map((result) => ({ ...result })) } : {}),
            ...(fold.searchGateSummary ? { searchGateSummary: { ...fold.searchGateSummary,
              rejectionReasons: fold.searchGateSummary.rejectionReasons.map((reason) => ({ ...reason })),
            } } : {}),
            candidate: fold.candidate ? {
              name: fold.candidate.name,
              symbols: [...fold.candidate.symbols],
              timeframe: fold.candidate.timeframe,
            } : null,
            trainingFromUtc: fold.trainingFromUtc,
            trainingToUtc: fold.trainingToUtc,
            testFromUtc: fold.testFromUtc,
            testToUtc: fold.testToUtc,
          })),
        }
      : null,
    walkForwardReservation: report.walkForwardReservation
      ? {
          statusKo: report.walkForward ? customerWalkForwardStatusLabel(report.walkForward.status) : "예약됨 · 시작 전",
          foldCount: report.walkForwardReservation.foldCount,
          totalScheduledCandles: report.walkForwardReservation.totalScheduledCandles,
          acceptance: { ...report.walkForwardReservation.acceptance },
          maxTotalExperiments: report.walkForwardReservation.maxTotalExperiments,
          maxRuntimeMsPerFold: report.walkForwardReservation.maxRuntimeMsPerFold,
          recommendationEligible: false,
        }
      : null,
    costAssumptions: report.costAssumptions
      ? {
          feeRate: report.costAssumptions.feeRate,
          slippageRate: report.costAssumptions.slippageRate,
          fundingRate: report.costAssumptions.fundingRate,
          fundingApplied: report.costAssumptions.applyFunding,
          spreadRate: report.costAssumptions.spreadRate,
          spreadApplied: report.costAssumptions.applySpread,
        }
      : null,
    providerModelUsage: report.providerModelUsage
      ? {
          attributionStatus: report.providerModelUsage.attributionStatus,
          requestCount: report.providerModelUsage.requestCount,
          usageReportedCount: report.providerModelUsage.usageReportedCount,
          usageUnavailableCount: report.providerModelUsage.usageUnavailableCount,
          ...(typeof report.providerModelUsage.inputTokenReportedCount === "number"
            ? { inputTokenReportedCount: report.providerModelUsage.inputTokenReportedCount }
            : {}),
          ...(typeof report.providerModelUsage.outputTokenReportedCount === "number"
            ? { outputTokenReportedCount: report.providerModelUsage.outputTokenReportedCount }
            : {}),
          inputTokens: report.providerModelUsage.inputTokens,
          outputTokens: report.providerModelUsage.outputTokens,
          ...(typeof report.providerModelUsage.cachedInputTokens === "number"
            ? { cachedInputTokens: report.providerModelUsage.cachedInputTokens }
            : {}),
          ...(typeof report.providerModelUsage.cachedInputTokenReportedCount === "number"
            ? { cachedInputTokenReportedCount: report.providerModelUsage.cachedInputTokenReportedCount }
            : {}),
          estimatedCostUsd: report.providerModelUsage.estimatedCostUsd,
          estimatedCostStatus: report.providerModelUsage.estimatedCostStatus,
          estimateUnavailableRequestCount:
            report.providerModelUsage.estimateUnavailableRequestCount,
          estimatedPricingAsOf: report.providerModelUsage.estimatedPricingAsOf,
          estimatedPricingSources: [...report.providerModelUsage.estimatedPricingSources],
          actualCostUsd: null,
        }
      : null,
    recommendationPolicyKo: report.recommendation.policyExplanationKo,
    recommendationPolicyVersion: report.recommendation.policyVersion,
    nextActionKo: report.recommendation.nextActionKo,
    limitationsKo: [...report.limitationsKo],
  };
}
