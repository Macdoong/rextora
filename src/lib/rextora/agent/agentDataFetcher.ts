/**
 * Agent Data Fetcher — server-side only.
 * Reads real data from existing stores. Never calls HTTP APIs.
 * Never fabricates or estimates values.
 */

import type {
  AgentIntentType,
  AgentLifecycleContext,
  AgentScope,
  FactItem,
  FactSource,
} from "./types";
import type { RextoraRole } from "../auth/authTypes";
import type { AgentResearchReport } from "./v2/research/researchReport";
import { projectCustomerDataEvidence } from "./v2/research/researchReport";
import {
  canReadOwnedResource,
  canReadStoredStrategy,
  canReadStrategySearchResource,
} from "../auth/searchResourceAccess";
import { PAPER_READY_EVIDENCE_VALUE } from "./lifecycleStage";
import { formatStoredPercentage } from "@/src/lib/rextora/percentageDisplay";

export type AgentDataViewer = { userId: string; role: RextoraRole };

function canReadBacktestAsViewer(
  viewer: AgentDataViewer | null | undefined,
  run: Pick<BacktestLike, "ownerUserId">,
): boolean {
  // A missing viewer is reserved for existing trusted/internal callers. For
  // authenticated AI requests, use the same ownerless quarantine as the API.
  return !viewer?.userId || canReadOwnedResource(viewer, run);
}

export interface AgentDataFetchOptions {
  /** Preserve the storage error for workspace availability reporting. */
  propagateReadErrors?: boolean;
  /** Resolve one explicitly selected saved run; never fall back to a newer run. */
  requestedRunId?: string | null;
}

function canReadAsViewer(
  viewer: AgentDataViewer | null | undefined,
  resource: { ownerUserId?: string | null; locked?: boolean },
): boolean {
  if (!viewer?.userId) return resource.locked === true;
  const actor = { userId: viewer.userId, role: viewer.role };
  return resource.locked === undefined
    ? canReadStrategySearchResource(actor, resource)
    : canReadStoredStrategy(actor, resource);
}

const NOW = () => new Date().toISOString();

function fact(
  labelKo: string,
  value: string,
  source: FactSource,
): FactItem {
  return { labelKo, value, source, fetchedAt: NOW() };
}

function formatCountFact(labelKo: string, count: number | null | undefined): string {
  return count == null ? `${labelKo} 확인 불가` : `${labelKo} ${count}개`;
}

function walkForwardStatusLabel(status: NonNullable<AgentResearchReport["walkForward"]>["status"]): string {
  switch (status) {
    case "queued": return "대기 중";
    case "running": return "진행 중";
    case "completed": return "완료";
    case "insufficient_evidence": return "증거 부족";
    case "no_recommendation": return "추천 없음";
    case "failed": return "실패";
  }
}

function researchJobStatusLabel(status: string): string {
  switch (status) {
    case "queued": return "대기 중";
    case "running": return "진행 중";
    case "interrupted": return "중단됨";
    case "pause_requested": return "일시 정지 요청 중";
    case "paused": return "일시 정지";
    case "cancel_requested": return "취소 요청 중";
    case "cancelling": return "취소 중";
    case "cancelled": return "취소됨";
    case "completed": return "완료";
    case "failed": return "실패";
    default: return "확인 불가";
  }
}

/** Customer-safe fact projection for the Agent evidence disclosure. */
export function factsFromResearchReport(report: AgentResearchReport): FactItem[] {
  const source: FactSource = "strategy_search_jobs";
  const customerDataEvidence = projectCustomerDataEvidence(report);
  const recommendedCandidate = report.recommendation.recommendedEvidenceRef
    ? report.candidates.find((candidate) =>
        candidate.evidenceRef === report.recommendation.recommendedEvidenceRef,
      ) ?? null
    : null;
  const facts: FactItem[] = [
    fact("탐색 범위", [
      report.scope.symbols.join(", "),
      report.scope.timeframe,
      report.scope.analysisStartUtc?.slice(0, 10) ?? "기간 미기록",
      report.scope.analysisEndUtc?.slice(0, 10) ?? "기간 미기록",
    ].filter(Boolean).join(" · "), source),
    fact(
      "실험 퍼널",
      [
        formatCountFact("결과 요약 평가", report.experiments.evaluatedCount),
        formatCountFact("저장 실험 기록", report.experiments.persistedTrialCount),
        formatCountFact("탐색 내부 게이트 통과", report.experiments.gatePassedCount),
        formatCountFact("파라미터 연결 확인 불가", report.experiments.unverifiedIdentityCount),
        formatCountFact("평가 구간 결과 확인 불가", report.experiments.incompleteEvaluationCount),
        formatCountFact("내부 게이트 통과 대표", report.experiments.searchGateCandidateCount),
        formatCountFact("통과하지 못한 기록", report.experiments.rejectedTrialCount),
        formatCountFact("원인 분류 불가", report.experiments.failedTrialCountWithoutCustomerReason),
      ].join(" · "),
      source,
    ),
    fact(
      "검증 수준",
      report.validation.status === "SUFFICIENT_FOR_USER_REVIEW"
        ? "사용자 검토 필수 근거 충족 · 거래 추천·권한·성과 보장 아님"
        : report.validation.status === "INSUFFICIENT_EVIDENCE"
        ? report.heldOutValidation.status === "evaluated"
          ? report.walkForward?.status === "completed"
            ? "독립 예약 구간과 워크포워드 실행 기록이 있습니다 — 시장 국면 등 다른 검증은 미확인이고 추천 자격은 아닙니다."
            : "독립 예약 구간 결과 있음 — 워크포워드·시장 국면 검증은 미확인입니다."
          : report.heldOutValidation.status === "insufficient_evidence"
            ? "독립 예약 구간은 평가했으나 표본 부족 — 워크포워드·시장 국면 검증은 미확인입니다."
            : report.walkForward?.status === "completed"
              ? "워크포워드 실행 기록이 있습니다 — 미사용 표본·시장 국면 등 다른 검증은 미확인이고 추천 자격은 아닙니다."
              : "불충분한 증거 — 미사용 표본과 워크포워드 검증은 확인되지 않았습니다."
        : report.validation.status,
      source,
    ),
    fact(
      "워크포워드 실행",
      report.walkForward
        ? `${walkForwardStatusLabel(report.walkForward.status)} · 처리 종료 구간 ${report.walkForward.folds.filter((fold) => !["pending", "searching", "evaluating"].includes(fold.status)).length}/${report.walkForward.foldCount} · 추천 및 Paper/Live 승인 자격 아님`
        : report.walkForwardReservation
          ? `저장된 프로토콜 있음 · ${report.walkForwardReservation.foldCount}개 구간 · 실행 전 · 추천 및 Paper/Live 승인 자격 아님`
          : "예약 또는 실행 기록을 확인할 수 없습니다.",
      source,
    ),
    fact(
      "워크포워드 프로토콜",
      report.walkForwardReservation
        ? `예약됨 · ${report.walkForwardReservation.foldCount}개 검증 구간 · 최대 실험 ${report.walkForwardReservation.maxTotalExperiments}회 · 단계당 최대 ${report.walkForwardReservation.maxRuntimeMsPerFold}ms · 동시 ${report.walkForwardReservation.maxConcurrency} · 재시도 ${report.walkForwardReservation.maxRetries} · 추천 적격 아님`
        : "예약된 프로토콜 없음",
      source,
    ),
    fact(
      "예약 독립 구간",
      report.heldOutValidation.status === "not_reserved"
        ? "예약되지 않음"
        : report.heldOutValidation.status === "reserved"
          ? `${report.heldOutValidation.reservation?.windows.map((window) => `${window.fromUtc.slice(0, 10)}–${window.toUtc.slice(0, 10)}`).join(" · ") || "기간 미상"} · 실행 전`
          : report.heldOutValidation.status === "candidate_frozen"
            ? "후보 고정됨 · 데이터 평가 전"
            : report.heldOutValidation.status === "data_captured"
              ? "독립 구간 데이터 저장됨 · 평가 전"
              : report.heldOutValidation.status === "evaluated"
                ? "평가 완료 · 추천 및 Paper/Live 승인 자격 아님"
                : report.heldOutValidation.status === "insufficient_evidence"
                  ? "거래 표본 부족 · 추천 및 Paper/Live 승인 자격 아님"
                  : report.heldOutValidation.unavailableReasonKo ?? "독립 검증 기록을 확인할 수 없습니다.",
      source,
    ),
    ...(report.heldOutCandidateSetValidation
      ? [fact(
          "고정 후보 묶음 독립 비교",
          report.heldOutCandidateSetValidation.status === "unavailable"
            ? report.heldOutCandidateSetValidation.explanationKo
            : `${report.heldOutCandidateSetValidation.status === "completed" ? "완료" : "진행 중"} · 후보별 기록 ${report.heldOutCandidateSetValidation.candidates.length}개 · 승자 미선정 · 추천 및 Paper/Live 승인 자격 아님`,
          source,
        )]
      : []),
    fact(
      "입력 캔들 증거",
      customerDataEvidence.status === "captured"
        ? `실행 입력 스냅샷 ${customerDataEvidence.windows.length}개 창 기록 · ${customerDataEvidence.sourceLabelKo ?? "데이터 출처 확인 불가"}`
        : customerDataEvidence.status === "partial"
          ? `입력 캔들 스냅샷 증거가 부분 기록되었습니다 · ${customerDataEvidence.windows.length}개 창 · ${customerDataEvidence.sourceLabelKo ?? "데이터 출처 확인 불가"}`
          : "입력 캔들 스냅샷 증거가 기록되지 않았습니다.",
      source,
    ),
    fact(
      "미확인 검증 항목",
      report.validation.missingEvidenceKo.length
        ? report.validation.missingEvidenceKo.join(" · ")
        : "기록된 검증 공백이 없습니다.",
      source,
    ),
    fact(
      "추천 상태",
      report.recommendation.recommendationKind === "RECOMMEND_FOR_USER_REVIEW" && recommendedCandidate
        ? `AI 연구 우선 검토 추천 · 후보 ${recommendedCandidate.rank} · ${recommendedCandidate.name} — ${report.recommendation.rationaleKo[0]?.trim() || "필수 검증 근거와 저장 지표를 바탕으로 한 사용자 검토 제안입니다."}`
        : report.recommendation.recommendationKind === "COMPARE_OPTIONS"
          ? `단일 추천 없음 · 비지배 비교 후보 ${report.recommendation.candidateEvidenceRefs.length}개 — ${report.recommendation.rationaleKo[0]?.trim() || "수익률과 낙폭의 상충 관계를 직접 비교하세요."}`
        : report.recommendation.status === "CANDIDATE_SHORTLIST"
        ? `사용자 검토 후보 ${report.recommendation.candidateEvidenceRefs.length}개 — ${report.recommendation.rationaleKo[0]?.trim() || "저장 지표의 비지배 후보 목록입니다."}`
        : `추천 없음 — ${report.recommendation.rationaleKo[0]?.trim() || report.recommendation.nextActionKo || "현재 저장된 증거만으로 추천할 수 없습니다."}`,
      source,
    ),
    fact(
      "후보 검토",
      report.candidateReviewPolicy
        ? `정책 ${report.candidateReviewPolicy.version} · 사용자 검토 후보 ${report.candidateReviewPolicy.eligibleCandidateEvidenceRefs.length}개 · 연구 제안은 거래 신호나 Paper/Live 권한이 아님`
        : "후보 검토 정책 증거를 확인할 수 없습니다.",
      source,
    ),
    fact("추천 근거", report.recommendation.rationaleKo.join(" · "), source),
    fact("추천 정책", report.recommendation.policyExplanationKo, source),
    fact("다음 검토", report.recommendation.nextActionKo, source),
    fact("목표 기록", report.objective.userObjectiveKo ?? report.objective.unavailableReasonKo, source),
  ];

  facts.push(fact(
    "비용 민감도 점검",
    `전체 실험 비용 스트레스 ${validationCheckLabel(report.validation.checks.searchCostStress)} · 전체 실험 파라미터 민감도 ${validationCheckLabel(report.validation.checks.searchParameterJitter)}`,
    source,
  ));
  facts.push(fact(
    "설정된 비용 가정",
    report.costAssumptions
      ? [
          `수수료 ${ratePct(report.costAssumptions.feeRate)}`,
          `슬리피지 ${ratePct(report.costAssumptions.slippageRate)}`,
          `펀딩 ${report.costAssumptions.applyFunding ? "설정 활성" : "설정 비활성"} ${ratePct(report.costAssumptions.fundingRate)}`,
          `스프레드 ${report.costAssumptions.applySpread ? "설정 활성" : "설정 비활성"} ${ratePct(report.costAssumptions.spreadRate)}`,
        ].join(" · ")
      : "저장된 기본 비용 가정을 확인할 수 없습니다.",
    source,
  ));
  facts.push(fact("보고서 한계", report.limitationsKo.join(" · "), source));

  if (report.experiments.rejectionReasons.length) {
    facts.push(fact(
      "주요 탈락 사유",
      report.experiments.rejectionReasons
        .slice(0, 4)
        .map((reason) => `${reason.labelKo} ${reason.count}건`)
        .join(" · "),
      source,
    ));
  }
  const recommendedForReviewRefs = new Set(report.recommendation.candidateEvidenceRefs);
  for (const candidate of report.candidates) {
    const candidateReturn = pct(candidate.metrics.totalReturn);
    const candidateMdd = mddPct(candidate.metrics.mdd);
    const metrics = [
      candidateReturn == null ? null : `수익률 ${candidateReturn}`,
      candidateMdd == null ? null : `MDD ${candidateMdd}`,
      candidate.metrics.tradeCount == null
        || !Number.isFinite(candidate.metrics.tradeCount)
        ? null
        : `거래 ${candidate.metrics.tradeCount}회`,
      candidate.metrics.profitFactor == null
        || !Number.isFinite(candidate.metrics.profitFactor)
        ? null
        : `수익계수 ${candidate.metrics.profitFactor.toFixed(2)}`,
    ].filter((value): value is string => value !== null);
    facts.push(fact(
      `탐색 후보 #${candidate.rank} · ${candidate.name}`,
      [
        recommendedForReviewRefs.has(candidate.evidenceRef)
          ? "필수 독립 검증 통과 · 사용자 검토 목록 포함 · 거래 승인 아님"
          : candidate.status === "search_gate_qualified"
            ? candidate.reviewEligibility
              ? "탐색 내부 게이트 통과 · 독립 검증 전 · 사용자 검토 정책 통과"
              : "탐색 내부 게이트 통과 · 독립 검증 전"
            : candidate.reviewEligibility
              ? "사용자 검토 정책 통과 · 비지배 목록에는 포함되지 않음"
              : "사용자 검토 기준 미충족",
        candidate.reservedValidationEligible === true
          ? "예약 독립 검증 가능"
          : "예약 독립 검증 불가 · 최종 탐색 기준 미충족",
        `${candidate.symbol} · ${candidate.timeframe}`,
        metrics.length ? metrics.join(" · ") : "표시 가능한 저장 지표가 없습니다.",
      ].join(" · "),
      source,
    ));
  }
  for (const result of report.heldOutValidation.evaluatedWindows) {
    facts.push(fact(
      `예약 구간 결과 · ${result.windowLabel} · ${result.symbol} ${result.timeframe}`,
      `수익률 ${pct(result.totalReturn) ?? "미기록"} · MDD ${mddPct(result.mdd) ?? "미기록"} · 거래 ${result.tradeCount}회 · 수익계수 ${Number.isFinite(result.profitFactor) ? result.profitFactor.toFixed(2) : "미기록"}`,
      source,
    ));
  }
  facts.push(fact(
    "저장 백테스트",
    `${report.linkedBacktests.length}개 확인(이 연구 파생 전략 전체 연결 기준 · 백테스트 화면은 선택한 단일 전략·종목 기준) · ${Math.min(report.linkedBacktests.length, 3)}개 상세 표시 · 최근 ${report.backtestScan.limit}개 범위${report.backtestScan.limitReached ? " (조회 상한 도달)" : ""}`,
    "backtest_store",
  ));
  for (const run of report.linkedBacktests.slice(0, 3)) {
    const backtestReturn = pct(run.totalReturn);
    const backtestMdd = mddPct(run.mdd);
    const createdAt = Number.isFinite(Date.parse(run.createdAt))
      ? new Date(run.createdAt).toLocaleDateString("ko-KR")
      : "저장 날짜 미기록";
    const metrics = [
      backtestReturn == null ? null : `수익률 ${backtestReturn}`,
      backtestMdd == null ? null : `MDD ${backtestMdd}`,
      run.tradeCount == null || !Number.isFinite(run.tradeCount)
        ? null
        : `거래 ${run.tradeCount}회`,
      run.profitFactor == null || !Number.isFinite(run.profitFactor)
        ? null
        : `수익계수 ${run.profitFactor.toFixed(2)}`,
    ].filter((value): value is string => value !== null);
    facts.push(fact(
      `저장 백테스트 · 탐색 실험 #${run.iteration}`,
      [
        createdAt,
        metrics.length ? metrics.join(" · ") : "표시 가능한 저장 지표가 없습니다.",
      ].join(" · "),
      "backtest_store",
    ));
  }
  return facts;
}

function validationCheckLabel(value: "passed" | "failed" | "partial" | "not_run"): string {
  switch (value) {
    case "passed": return "통과";
    case "failed": return "미통과";
    case "partial": return "일부 실행";
    case "not_run": return "미실행";
  }
}

function ratePct(value: number): string {
  return formatStoredPercentage(value, "ratio", 4) ?? "미기록";
}

function pct(value: number | null | undefined, digits = 2): string | null {
  return formatStoredPercentage(value, "ratio", digits);
}

function mddPct(value: number | null | undefined): string | null {
  return formatStoredPercentage(value, "ratio");
}

function normalizeSymbolNeedle(symbol: string): string {
  return symbol.toUpperCase().replace(/USDT$/, "");
}

function symbolMatches(candidate: string | null | undefined, needle: string): boolean {
  if (!candidate) return false;
  const c = candidate.toUpperCase();
  const n = normalizeSymbolNeedle(needle);
  return c.includes(n);
}

type StrategyLike = {
  id: string;
  name: string;
  ownerUserId?: string | null;
  locked?: boolean;
  description?: string;
  paperActive?: boolean;
  liveEligible?: boolean;
  strategyType?: "safe_params" | "condition_builder";
  strategyHash?: string;
  timeframe?: string;
  lastBacktest?: {
    totalReturn: number;
    mdd: number;
    trades: number;
    winRate: number;
  };
  definition?: { symbols?: string[]; eventSequence?: unknown } | null;
};

function strategyMatchesSymbol(strategy: StrategyLike, needle: string): boolean {
  const n = normalizeSymbolNeedle(needle);
  const defs = strategy.definition?.symbols ?? [];
  if (defs.some((s) => symbolMatches(s, n))) return true;
  if (strategy.description && symbolMatches(strategy.description, n)) return true;
  if (symbolMatches(strategy.name, n)) return true;
  return false;
}

// ─── Lifecycle context facts ──────────────────────────────────────────────────

export function fetchLifecycleContextFacts(
  context?: AgentLifecycleContext | null,
): FactItem[] {
  if (!context) return [];
  const facts: FactItem[] = [];
  if (context.route) {
    facts.push(fact("현재 화면", context.route, "lifecycle_context"));
  }
  if (context.strategyId) {
    facts.push(fact("선택 전략 ID", context.strategyId, "lifecycle_context"));
  }
  if (context.runId) {
    facts.push(fact("선택 백테스트 실행", context.runId, "lifecycle_context"));
  }
  if (context.jobId) {
    facts.push(fact("선택 탐색 작업", context.jobId, "lifecycle_context"));
  }
  if (context.paperSessionId) {
    facts.push(fact("모의매매 세션", context.paperSessionId, "lifecycle_context"));
  }
  if (context.symbol) {
    facts.push(fact("선택 심볼", context.symbol, "lifecycle_context"));
  }
  if (context.timeframe) {
    facts.push(fact("선택 타임프레임", context.timeframe, "lifecycle_context"));
  }
  return facts;
}

export function buildScopeFromContext(
  context?: AgentLifecycleContext | null,
  extras?: Partial<AgentScope>,
): AgentScope {
  return {
    route: context?.route ?? extras?.route ?? null,
    strategyId: context?.strategyId ?? extras?.strategyId ?? null,
    runId: context?.runId ?? extras?.runId ?? null,
    jobId: context?.jobId ?? extras?.jobId ?? null,
    paperSessionId: context?.paperSessionId ?? extras?.paperSessionId ?? null,
    symbol: context?.symbol ?? extras?.symbol ?? null,
    timeframe: context?.timeframe ?? extras?.timeframe ?? null,
  };
}

// ─── Search Status ────────────────────────────────────────────────────────────

export async function fetchSearchStatusFacts(
  viewer?: AgentDataViewer | null,
  requestedJobId?: string | null,
  options?: AgentDataFetchOptions,
): Promise<FactItem[]> {
  try {
    if (!viewer?.userId) return [];
    const { listStrategySearchJobsApi } = await import(
      "@/src/lib/rextora/strategySearch/jobApiService"
    );
    const jobs = listStrategySearchJobsApi({
      limit: 20,
      viewerUserId: viewer.userId,
      viewerRole: viewer.role,
    });
    const total = jobs.length;
    const running = jobs.filter((j) => j.status === "running").length;
    const completed = jobs.filter((j) => j.status === "completed").length;
    const failed = jobs.filter((j) => j.status === "failed").length;
    const latestJob = jobs[0];

    const facts: FactItem[] = [
      fact("전체 탐색 작업", `${total}개`, "strategy_search_jobs"),
      fact("실행 중", `${running}개`, "strategy_search_jobs"),
      fact("완료됨", `${completed}개`, "strategy_search_jobs"),
    ];
    if (failed > 0) {
      facts.push(fact("실패", `${failed}개`, "strategy_search_jobs"));
    }
    if (latestJob) {
      facts.push(
        fact(
          "최근 작업 상태",
          researchJobStatusLabel(latestJob.status),
          "strategy_search_jobs",
        ),
      );
      const latestSymbols = [...new Set(
        (latestJob.symbols ?? []).filter(
          (symbol): symbol is string => typeof symbol === "string" && symbol.trim().length > 0,
        ),
      )];
      if (latestSymbols.length > 1) {
        facts.push(fact("최근 작업 시장", latestSymbols.join(" · "), "strategy_search_jobs"));
      } else if (latestSymbols.length === 1) {
        facts.push(fact("최근 작업 심볼", latestSymbols[0]!, "strategy_search_jobs"));
      }
      facts.push(fact("최근 작업 ID", latestJob.id, "strategy_search_jobs"));
    }
    let requestedJob = requestedJobId ? jobs.find((job) => job.id === requestedJobId) : null;
    if (requestedJobId && !requestedJob) {
      const { readOwnedResearchJob } = await import("@/src/lib/rextora/strategySearch/savedResearchEvidence");
      const stored = readOwnedResearchJob(requestedJobId, viewer);
      if (stored) requestedJob = { ...jobs[0], id: stored.id, status: stored.status, symbols: stored.config.symbols };
    }
    if (requestedJob) {
      const requestedSymbols = [...new Set(
        (requestedJob.symbols ?? []).filter(
          (symbol): symbol is string => typeof symbol === "string" && symbol.trim().length > 0,
        ),
      )];
      facts.push(
        fact("선택 작업 ID", requestedJob.id, "strategy_search_jobs"),
        fact(
          "선택 작업 상태",
          researchJobStatusLabel(requestedJob.status),
          "strategy_search_jobs",
        ),
        fact(
          "선택 탐색 실행 상태",
          researchJobStatusLabel(requestedJob.status),
          "strategy_search_jobs",
        ),
      );
      if (requestedSymbols.length > 1) {
        facts.push(fact("선택 작업 시장", requestedSymbols.join(" · "), "strategy_search_jobs"));
      }
    }
    // When the caller selected a job, completion evidence must belong to that
    // same job. Falling back to another historical completion can make the
    // current mission timeline claim that its active/failed Search completed.
    const latestCompletedJob = requestedJobId
      ? requestedJob?.status === "completed" ? requestedJob : null
      : jobs.find((job) => job.status === "completed");
    if (latestCompletedJob) {
      facts.push(fact("최근 완료 탐색 ID", latestCompletedJob.id, "strategy_search_jobs"));
    }
    return facts;
  } catch (error) {
    if (options?.propagateReadErrors) throw error;
    return [];
  }
}

async function fetchResearchBrainFacts(
  context?: AgentLifecycleContext | null,
  viewer?: AgentDataViewer | null,
): Promise<FactItem[]> {
  try {
    if (!viewer?.userId) return [];
    const { listStrategySearchJobsApi } = await import("@/src/lib/rextora/strategySearch/jobApiService");
    const { readOwnedResearchJob, readSavedResearchSummary } = await import("@/src/lib/rextora/strategySearch/savedResearchEvidence");
    const {
      analyzeResearchGaps,
      evidenceFromResearchSummary,
      recommendNextResearch,
    } = await import("@/src/lib/rextora/agent/v2/research");
    const jobs = listStrategySearchJobsApi({ limit: 20, viewerUserId: viewer.userId, viewerRole: viewer.role });
    const selected = context?.jobId
      ? readOwnedResearchJob(context.jobId, viewer)
      : jobs.find((item) => item.status === "completed") ?? jobs[0];
    if (context?.jobId && !selected) return [
      fact("선택 탐색 실행 상태", "확인 불가", "strategy_search_jobs"),
      fact("연구 분석", "선택한 저장 연구를 확인할 수 없습니다.", "strategy_search_jobs"),
    ];
    if (!selected) return [fact("연구 분석", "분석할 저장 탐색이 없습니다.", "strategy_search_jobs")];
    const job = selected;
    const statusFact = fact(
      "선택 탐색 실행 상태",
      context?.jobId === job.id ? researchJobStatusLabel(job.status) : "확인 불가",
      "strategy_search_jobs",
    );
    try {
      const summary = readSavedResearchSummary(job.id);
      const evidence = evidenceFromResearchSummary(summary, job.finishedAt);
      const gaps = analyzeResearchGaps(evidence);
      const recommendation = recommendNextResearch(evidence, {
        searchFinalized: summary.outcome.isPresentedAsCompleted,
        stateExplanationKo: summary.outcome.detailKo,
      });
      const gapText = gaps.map((gap) => gap.summaryKo).join(" ");
      return [
        statusFact,
        fact("연구 분석", recommendation.summaryKo, "strategy_search_jobs"),
        fact("연구 근거", evidence.length > 0
          ? `저장된 상위 결과 ${evidence.length}개와 누락 증거 ${gaps.length}개를 확인했습니다.`
          : `해당 탐색의 저장 결과를 확인했습니다. ${gapText || "비교 가능한 후보가 없습니다."}`,
        "strategy_search_jobs"),
        fact("권장 다음 작업", recommendation.kind === "backtest" ? "선택 후보 백테스트 검토" : "추가 탐색 증거 준비", "strategy_search_jobs"),
        fact(
          "증거 연결",
          recommendation.evidenceRefs.length > 0
            ? `저장된 연구 근거 ${recommendation.evidenceRefs.length}개와 연결됨`
            : "선택한 저장 탐색과 연결됨",
          "strategy_search_jobs",
        ),
      ];
    } catch {
      return [statusFact, fact("연구 분석", "저장된 연구 증거를 읽지 못했습니다.", "strategy_search_jobs")];
    }
  } catch {
    return [fact("연구 분석", "저장된 연구 증거를 읽지 못했습니다.", "strategy_search_jobs")];
  }
}

// ─── Search failure explanation ───────────────────────────────────────────────

export async function fetchSearchFailureFacts(
  context?: AgentLifecycleContext | null,
  viewer?: AgentDataViewer | null,
): Promise<FactItem[]> {
  try {
    if (!viewer?.userId) return [];
    const { listStrategySearchJobsApi, getStrategySearchJobApi } = await import("@/src/lib/rextora/strategySearch/jobApiService");
    const { listSearchTrials } = await import("@/src/lib/rextora/strategySearch/jobStore");
    const visible = listStrategySearchJobsApi({ limit: 20, viewerUserId: viewer.userId, viewerRole: viewer.role });
    let selectedId: string | null;
    if (context?.jobId) {
      const { readOwnedResearchJob } = await import("@/src/lib/rextora/strategySearch/savedResearchEvidence");
      const selected = visible.find((job) => job.id === context.jobId) ?? readOwnedResearchJob(context.jobId, viewer);
      if (!selected) return [fact("실패 탐색 작업", "선택한 저장 연구를 확인할 수 없습니다.", "strategy_search_jobs")];
      selectedId = selected.id;
    } else {
      selectedId = (visible.find((job) => job.status === "failed")
        ?? visible.find((job) => job.status === "cancelled") ?? visible[0])?.id ?? null;
    }
    const job = selectedId ? getStrategySearchJobApi(selectedId, { readOnly: true }) : null;

    if (!job) {
      return [
        fact("실패 탐색 작업", "없음", "strategy_search_jobs"),
        fact("비교 가능", "아니오", "strategy_search_jobs"),
      ];
    }

    const facts: FactItem[] = [
      fact("탐색 작업 ID", job.id, "strategy_search_jobs"),
      fact("작업 상태", job.status, "strategy_search_jobs"),
    ];

    if (job.failureMessage) {
      facts.push(fact("실패 메시지", job.failureMessage, "strategy_search_jobs"));
    } else if (job.status === "failed") {
      facts.push(
        fact("실패 메시지", "기록된 실패 메시지 없음", "strategy_search_jobs"),
      );
    } else {
      facts.push(
        fact(
          "실패 메시지",
          `현재 상태(${job.status}) — 실패 작업이 아님`,
          "strategy_search_jobs",
        ),
      );
    }

    const symbols = [...new Set(
      (job.config?.symbols ?? []).filter(
        (symbol): symbol is string => typeof symbol === "string" && symbol.trim().length > 0,
      ),
    )];
    if (symbols.length > 1) {
      facts.push(fact("시장 범위", symbols.join(" · "), "strategy_search_jobs"));
    } else if (symbols.length === 1) {
      facts.push(fact("심볼", symbols[0]!, "strategy_search_jobs"));
    }
    if (job.config?.timeframe) {
      facts.push(fact("타임프레임", job.config.timeframe, "strategy_search_jobs"));
    }

    const completedIterations = job.checkpoint?.completedIterations;
    if (typeof completedIterations === "number") {
      facts.push(
        fact("완료된 시도 수", `${completedIterations}회`, "strategy_search_jobs"),
      );
    }

    try {
      const trials = listSearchTrials(job.id, { readOnly: true });
      const rejected = trials.filter((t) => !t.passed).length;
      const passed = trials.filter((t) => t.passed).length;
      facts.push(fact("평가된 후보 수", `${trials.length}개`, "strategy_search_jobs"));
      facts.push(fact("통과 후보", `${passed}개`, "strategy_search_jobs"));
      facts.push(fact("거부 후보", `${rejected}개`, "strategy_search_jobs"));

      const topReasons = new Map<string, number>();
      for (const trial of trials) {
        for (const reason of trial.failureReasons ?? []) {
          const key = reason.code || reason.message || "unknown";
          topReasons.set(key, (topReasons.get(key) ?? 0) + 1);
        }
      }
      const ranked = [...topReasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
      if (ranked.length > 0) {
        facts.push(
          fact(
            "주요 거부 코드",
            ranked.map(([code, n]) => `${code}(${n})`).join(", "),
            "strategy_search_jobs",
          ),
        );
      }
    } catch {
      facts.push(fact("후보 평가 요약", "시험 기록 조회 불가", "strategy_search_jobs"));
    }

    return facts;
  } catch {
    return [];
  }
}

// ─── Strategy List ────────────────────────────────────────────────────────────

export async function fetchStrategyFacts(
  strategyHint?: string,
  viewer?: AgentDataViewer | null,
  options?: AgentDataFetchOptions,
): Promise<FactItem[]> {
  try {
    const { listStrategies, ensureStrategyStore } = await import(
      "@/src/lib/rextora/strategy/strategyStore"
    );
    ensureStrategyStore();
    const all = (listStrategies() as StrategyLike[]).filter((strategy) =>
      canReadAsViewer(viewer, strategy as StrategyLike & { ownerUserId?: string | null; locked?: boolean }),
    );
    const total = all.length;
    const liveCandidateCount = all.filter((s) => s.liveEligible).length;
    const paperReady = all.filter((s) => s.paperActive);

    const facts: FactItem[] = [
      fact("등록된 전략 수", `${total}개`, "strategy_store"),
      fact("실전 후보 등록 수", `${liveCandidateCount}개`, "strategy_store"),
      fact("Paper 적용 대상 등록 수", `${paperReady.length}개`, "strategy_store"),
    ];
    if (paperReady.length > 0) {
      facts.push(
        fact(
          "Paper 적용 대상으로 등록된 전략",
          paperReady
            .slice(0, 5)
            .map((strategy) => strategy.name)
            .join(", "),
          "strategy_store",
        ),
      );
    }

    if (strategyHint) {
      const needle = strategyHint.toLowerCase();
      const matched = all.find(
        (s) =>
          s.name.toLowerCase().includes(needle) ||
          s.id.toLowerCase().includes(needle),
      );
      if (matched) {
        facts.push(
          fact("매칭된 전략", matched.name, "strategy_store"),
          fact(
            "전략 상태",
            matched.liveEligible
              ? "실전 후보 등록 · Live 게이트/승인 전"
              : "실전 후보 미등록 · 검증 필요",
            "strategy_store",
          ),
        );
      }
    }

    return facts;
  } catch (error) {
    if (options?.propagateReadErrors) throw error;
    return [];
  }
}

// ─── Symbol comparison (BTC vs ETH) ───────────────────────────────────────────

type BacktestLike = {
  id?: string;
  strategyId?: string;
  strategyHash?: string;
  ownerUserId?: string | null;
  status?: string;
  report?: {
    strategyId?: string;
    strategyHash?: string;
    strategyName?: string;
    symbol?: string;
    timeframe?: string;
    totalReturn?: number;
    mdd?: number;
    tradeCount?: number;
    winRate?: number;
    profitFactor?: number;
  } | null;
};

function latestBacktestForSymbol(
  runs: BacktestLike[],
  symbol: string,
): BacktestLike | null {
  return (
    runs.find((b) => symbolMatches(b.report?.symbol, symbol)) ?? null
  );
}

function pushSymbolMetrics(
  facts: FactItem[],
  labelPrefix: string,
  run: BacktestLike | null,
): void {
  if (!run?.report) {
    facts.push(
      fact(`${labelPrefix} 최신 백테스트`, "없음", "backtest_store"),
    );
    return;
  }
  const r = run.report;
  facts.push(
    fact(
      `${labelPrefix} 최신 백테스트`,
      run.id ?? r.strategyId ?? "확인됨",
      "backtest_store",
    ),
  );
  if (r.strategyName) {
    facts.push(fact(`${labelPrefix} 전략 이름`, r.strategyName, "backtest_store"));
  }
  if (r.timeframe) {
    facts.push(fact(`${labelPrefix} 타임프레임`, r.timeframe, "backtest_store"));
  }
  const mdd = mddPct(r.mdd);
  if (mdd) facts.push(fact(`${labelPrefix} MDD`, mdd, "backtest_store"));
  if (r.winRate != null) {
    facts.push(
      fact(`${labelPrefix} 승률`, formatStoredPercentage(r.winRate, "ratio", 1)!, "backtest_store"),
    );
  }
  if (r.profitFactor != null) {
    facts.push(
      fact(`${labelPrefix} 수익계수`, r.profitFactor.toFixed(2), "backtest_store"),
    );
  }
  if (r.tradeCount != null) {
    facts.push(fact(`${labelPrefix} 거래 수`, `${r.tradeCount}회`, "backtest_store"));
  }
  const ret = pct(r.totalReturn);
  if (ret) facts.push(fact(`${labelPrefix} 수익률`, ret, "backtest_store"));
}

export async function fetchCompareFacts(
  symbolA?: string,
  symbolB?: string,
  viewer?: AgentDataViewer | null,
): Promise<FactItem[]> {
  try {
    const { listStrategies, ensureStrategyStore } = await import(
      "@/src/lib/rextora/strategy/strategyStore"
    );
    const { listSavedBacktests } = await import(
      "@/src/lib/rextora/backtest/backtestStore"
    );

    ensureStrategyStore();
    const strategies = (listStrategies() as StrategyLike[]).filter((strategy) =>
      canReadAsViewer(viewer, strategy),
    );
    const visibleStrategyIds = new Set(strategies.map((strategy) => strategy.id));
    const runs = (listSavedBacktests(100, { strict: true }) as BacktestLike[])
      .filter((run) => {
        if (!canReadBacktestAsViewer(viewer, run)) return false;
        if (!visibleStrategyIds.has(String(run.strategyId ?? run.report?.strategyId ?? ""))) {
          return false;
        }
        return true;
      })
      .slice(0, 50);

    const a = (symbolA ?? "").toUpperCase();
    const b = (symbolB ?? "").toUpperCase();

    if (!a || !b) {
      return [
        fact(
          "비교 가능",
          "아니오 — 비교할 두 심볼이 질문에 명시되지 않음",
          "backtest_store",
        ),
      ];
    }

    const strategiesA = strategies.filter((s) => strategyMatchesSymbol(s, a));
    const strategiesB = strategies.filter((s) => strategyMatchesSymbol(s, b));
    const runA = latestBacktestForSymbol(runs, a);
    const runB = latestBacktestForSymbol(runs, b);
    const paperA = strategiesA.filter((s) => s.paperActive);
    const paperB = strategiesB.filter((s) => s.paperActive);

    const facts: FactItem[] = [
      fact("비교 심볼 A", a, "backtest_store"),
      fact("비교 심볼 B", b, "backtest_store"),
      fact(`${a} 관련 전략 수`, `${strategiesA.length}개`, "strategy_store"),
      fact(`${b} 관련 전략 수`, `${strategiesB.length}개`, "strategy_store"),
      fact(
        `${a} 모의매매 가능`,
        paperA.length > 0
          ? `${paperA.length}개 (${paperA[0]!.name})`
          : "없음",
        "strategy_store",
      ),
      fact(
        `${b} 모의매매 가능`,
        paperB.length > 0
          ? `${paperB.length}개 (${paperB[0]!.name})`
          : "없음",
        "strategy_store",
      ),
    ];

    pushSymbolMetrics(facts, a, runA);
    pushSymbolMetrics(facts, b, runB);

    const canCompare = Boolean(runA?.report && runB?.report);
    facts.push(
      fact(
        "비교 가능",
        canCompare
          ? "예 — 양 심볼의 저장된 백테스트 지표 사용"
          : !runA?.report && !runB?.report
            ? `아니오 — ${a}/${b} 모두 검증된 백테스트 없음`
            : !runA?.report
              ? `아니오 — ${a} 검증 데이터 없음`
              : `아니오 — ${b} 검증 데이터 없음`,
        "backtest_store",
      ),
    );

    if (canCompare && runA?.report && runB?.report) {
      const mddA = Math.abs(runA.report.mdd ?? Number.POSITIVE_INFINITY);
      const mddB = Math.abs(runB.report.mdd ?? Number.POSITIVE_INFINITY);
      const pfA = runA.report.profitFactor ?? 0;
      const pfB = runB.report.profitFactor ?? 0;
      // Deterministic ranking hint from verified metrics only (not fabricated).
      let winner = "동등";
      if (pfA !== pfB) winner = pfA > pfB ? a : b;
      else if (mddA !== mddB) winner = mddA < mddB ? a : b;
      facts.push(fact("지표 우위 심볼", winner, "backtest_store"));
    }

    return facts;
  } catch {
    return [
      fact("비교 가능", "아니오 — 저장소 조회 실패", "backtest_store"),
    ];
  }
}

// ─── Backtest Summary ─────────────────────────────────────────────────────────

export async function fetchBacktestFacts(
  symbolHint?: string,
  viewer?: AgentDataViewer | null,
  options?: AgentDataFetchOptions,
): Promise<FactItem[]> {
  try {
    const [{ getSavedBacktest, listSavedBacktests }, { getStrategyById }] = await Promise.all([
      import(
      "@/src/lib/rextora/backtest/backtestStore"
      ),
      import("@/src/lib/rextora/strategy/strategyStore"),
    ]);
    const isVisibleRun = (run: BacktestLike | null | undefined): run is BacktestLike => {
      if (!run) return false;
      const strategyId = run.strategyId ?? run.report?.strategyId;
      if (!strategyId) return false;
      const strategy = getStrategyById(strategyId);
      if (!strategy || !canReadAsViewer(viewer, strategy)) return false;
      if (!canReadBacktestAsViewer(viewer, run)) return false;
      return true;
    };
    const requestedRunId = options?.requestedRunId?.trim() || null;
    const filtered = requestedRunId
      ? (() => {
          if (!/^bt_[A-Za-z0-9_-]{1,128}$/.test(requestedRunId)) return [];
          const selected = getSavedBacktest(requestedRunId) as BacktestLike | null;
          if (
            !selected || selected.id !== requestedRunId ||
            !isVisibleRun(selected) ||
            (symbolHint && !symbolMatches(selected.report?.symbol, symbolHint))
          ) return [];
          return [selected];
        })()
      : (listSavedBacktests(100, { strict: true }) as BacktestLike[]).filter(isVisibleRun).filter((run) =>
          !symbolHint || symbolMatches(run.report?.symbol, symbolHint),
        ).slice(0, 20);
    const latest = filtered[0];
    const latestCompleted = filtered.find(
      (run) => run.status === undefined || run.status === "completed",
    );

    if (!latest) {
      return [fact(
        requestedRunId ? "선택 백테스트" : "저장된 백테스트",
        "없음",
        "backtest_store",
      )];
    }

    const facts: FactItem[] = requestedRunId
      ? [
          fact("선택 백테스트 ID", latest.id ?? requestedRunId, "backtest_store"),
          fact(
            "선택 실행 상태",
            latest.status === undefined || latest.status === "completed"
              ? "완료"
              : latest.status === "failed"
                ? "실패"
                : latest.status === "running"
                  ? "진행 중"
                  : "확인 필요",
            "backtest_store",
          ),
        ]
      : [
          fact("최근 백테스트 수", `${filtered.length}개`, "backtest_store"),
          fact(
            "최근 실행 상태",
        latest.status === undefined || latest.status === "completed"
          ? "완료"
          : latest.status === "failed"
            ? "실패"
            : latest.status === "running"
              ? "진행 중"
              : "확인 필요",
            "backtest_store",
          ),
        ];
    if (requestedRunId && latestCompleted?.id) {
      facts.push(
        fact("선택 완료 백테스트 ID", latestCompleted.id, "backtest_store"),
      );
    } else if (!requestedRunId && latestCompleted?.id) {
      facts.push(
        fact("최근 완료 백테스트 ID", latestCompleted.id, "backtest_store"),
      );
    }
    if (!requestedRunId && latest.id) {
      facts.push(fact("최근 실행 ID", latest.id, "backtest_store"));
    }
    if (latest.strategyId || latest.report?.strategyId) {
      facts.push(
        fact(
          "전략 ID",
          String(latest.strategyId ?? latest.report?.strategyId),
          "backtest_store",
        ),
      );
    }

    if (latest.report) {
      const r = latest.report;
      if (r.symbol) facts.push(fact("심볼", r.symbol, "backtest_store"));
      if (r.timeframe) facts.push(fact("타임프레임", r.timeframe, "backtest_store"));
      if (r.totalReturn != null) {
        facts.push(
          fact(
            "총 수익률",
            formatStoredPercentage(r.totalReturn, "ratio")!,
            "backtest_store",
          ),
        );
      }
      if (r.mdd != null) {
        facts.push(
          fact("최대 낙폭(MDD)", mddPct(r.mdd)!, "backtest_store"),
        );
      }
      if (r.tradeCount != null) {
        facts.push(fact("거래 횟수", `${r.tradeCount}회`, "backtest_store"));
      }
      if (r.winRate != null) {
        facts.push(
          fact("승률", formatStoredPercentage(r.winRate, "ratio", 1)!, "backtest_store"),
        );
      }
      if (r.profitFactor != null) {
        facts.push(
          fact("수익계수", r.profitFactor.toFixed(2), "backtest_store"),
        );
      }

      // Cost fields — only when present on full report objects
      const costs = (r as { costs?: Record<string, number> }).costs;
      if (costs?.totalCostUsdt != null) {
        facts.push(
          fact(
            "총 거래 비용",
            `${costs.totalCostUsdt.toFixed(2)} USDT`,
            "backtest_store",
          ),
        );
      }
      if (costs?.totalCostPctOfInitialCapital != null) {
        facts.push(
          fact(
            "초기 자본 대비 비용",
            formatStoredPercentage(costs.totalCostPctOfInitialCapital, "ratio")!,
            "backtest_store",
          ),
        );
      }
      if (costs?.grossPnLBeforeCosts != null) {
        facts.push(
          fact(
            "비용 전 손익",
            `${costs.grossPnLBeforeCosts.toFixed(2)} USDT`,
            "backtest_store",
          ),
        );
      }
      if (costs?.netPnLAfterCosts != null) {
        facts.push(
          fact(
            "비용 후 손익",
            `${costs.netPnLAfterCosts.toFixed(2)} USDT`,
            "backtest_store",
          ),
        );
      }
    }

    return facts;
  } catch (error) {
    if (options?.propagateReadErrors) throw error;
    return [fact("저장된 백테스트", "백테스트 저장소를 읽을 수 없습니다.", "backtest_store")];
  }
}

// ─── Risk / MDD Summary ───────────────────────────────────────────────────────

export async function fetchRiskFacts(
  options?: AgentDataFetchOptions,
  viewer?: AgentDataViewer | null,
): Promise<FactItem[]> {
  try {
    const { listSavedBacktests } = await import(
      "@/src/lib/rextora/backtest/backtestStore"
    );
    let all = listSavedBacktests(viewer?.userId ? 100 : 10, { strict: true });
    if (viewer?.userId) {
      const { listStrategies, ensureStrategyStore } = await import(
        "@/src/lib/rextora/strategy/strategyStore"
      );
      ensureStrategyStore();
      const visibleStrategyIds = new Set(
        (listStrategies() as StrategyLike[])
          .filter((strategy) => canReadAsViewer(viewer, strategy))
          .map((strategy) => strategy.id),
      );
      all = all.filter((run) => {
        if (!canReadBacktestAsViewer(viewer, run)) return false;
        const strategyId = run.strategyId ?? run.report?.strategyId;
        return Boolean(strategyId && visibleStrategyIds.has(strategyId));
      }).slice(0, 10);
    }
    if (all.length === 0) {
      return [fact("백테스트 기반 리스크 데이터", "없음", "backtest_store")];
    }

    const mdds = all
      .map((b) => b.report?.mdd)
      .filter((v): v is number => v != null);
    const profitFactors = all
      .map((b) => b.report?.profitFactor)
      .filter((v): v is number => v != null);
    const returns = all
      .map((b) => b.report?.totalReturn)
      .filter((v): v is number => v != null);
    const winRates = all
      .map((b) => b.report?.winRate)
      .filter((v): v is number => v != null);

    const facts: FactItem[] = [
      fact("분석 대상 백테스트", `${all.length}개`, "backtest_store"),
    ];

    if (mdds.length > 0) {
      const avgMdd = mdds.reduce((sum, v) => sum + v, 0) / mdds.length;
      const maxMdd = Math.max(...mdds.map((v) => Math.abs(v)));
      facts.push(
        fact("평균 MDD", formatStoredPercentage(Math.abs(avgMdd), "ratio", 1)!, "backtest_store"),
        fact("최대 MDD", formatStoredPercentage(maxMdd, "ratio", 1)!, "backtest_store"),
      );
    }
    if (profitFactors.length > 0) {
      const avg = profitFactors.reduce((sum, v) => sum + v, 0) / profitFactors.length;
      facts.push(fact("평균 수익계수", avg.toFixed(2), "backtest_store"));
    }
    if (winRates.length > 0) {
      const avg = winRates.reduce((sum, v) => sum + v, 0) / winRates.length;
      facts.push(fact("평균 승률", formatStoredPercentage(avg, "ratio", 1)!, "backtest_store"));
    }
    if (returns.length > 0) {
      const avg = returns.reduce((sum, v) => sum + v, 0) / returns.length;
      facts.push(
        fact("평균 수익률", formatStoredPercentage(avg, "ratio")!, "backtest_store"),
      );
    }

    return facts;
  } catch (error) {
    if (options?.propagateReadErrors) throw error;
    return [fact("백테스트 기반 리스크 데이터", "백테스트 저장소를 읽을 수 없습니다.", "backtest_store")];
  }
}

// ─── Paper start (read-only) ──────────────────────────────────────────────────

export async function fetchPaperStartFacts(
  context?: AgentLifecycleContext | null,
  viewer?: AgentDataViewer | null,
  options?: AgentDataFetchOptions,
): Promise<FactItem[]> {
  try {
    const { listStrategies, ensureStrategyStore } = await import(
      "@/src/lib/rextora/strategy/strategyStore"
    );
    const { listSavedBacktests } = await import(
      "@/src/lib/rextora/backtest/backtestStore"
    );
    const { getActivePaperSessionService } = await import(
      "@/src/lib/rextora/paper/paperSessionService"
    );

    ensureStrategyStore();
    const strategies = (listStrategies() as StrategyLike[]).filter((strategy) =>
      canReadAsViewer(
        viewer,
        strategy as StrategyLike & { ownerUserId?: string | null; locked?: boolean },
      ),
    );
    const paperReady = strategies.filter((s) => s.paperActive);
    const globalActive = getActivePaperSessionService();
    const active =
      globalActive && canReadAsViewer(viewer, globalActive)
        ? globalActive
        : null;
    const runs = viewer?.userId
      ? (listSavedBacktests(20, { strict: true }) as BacktestLike[])
        .filter((run) => run.ownerUserId === viewer.userId)
      : [];

    const preferred =
      (context?.strategyId
        ? strategies.find((s) => s.id === context.strategyId)
        : null) ??
      paperReady[0] ??
      null;

    const facts: FactItem[] = [
      fact(
        "에이전트 Paper 실행",
        "차단 — 인간 승인 후 Paper 화면에서만 시작",
        "system_status",
      ),
      fact("Paper 적용 대상 등록 수", `${paperReady.length}개`, "strategy_store"),
    ];

    if (preferred) {
      const paperExecutionSupported =
        preferred.strategyType === "safe_params" ||
        (preferred.strategyType === "condition_builder" &&
          preferred.definition?.eventSequence != null);
      const currentStrategyHash = preferred.strategyHash ?? null;
      const related = runs.find((run) => {
        const runStrategyId = run.strategyId ?? run.report?.strategyId;
        const runStrategyHash = run.strategyHash ?? run.report?.strategyHash;
        return (
          runStrategyId === preferred.id &&
          Boolean(currentStrategyHash) &&
          runStrategyHash === currentStrategyHash &&
          (run.status === undefined || run.status === "completed") &&
          Boolean(run.id && run.report)
        );
      });
      const paperPipelineEvidenceVerified = Boolean(
        preferred.paperActive && paperExecutionSupported && related,
      );
      facts.push(
        fact("후보 전략", preferred.name, "strategy_store"),
        fact("후보 전략 ID", preferred.id, "strategy_store"),
        fact(
          "후보 Paper 자격",
          preferred.paperActive ? "가능" : "불가",
          "strategy_store",
        ),
        fact(
          "후보 Paper 실행 지원",
          paperExecutionSupported ? "지원" : "미지원",
          "system_status",
        ),
        fact(
          "Paper 후보 준비 근거",
          paperPipelineEvidenceVerified
          ? PAPER_READY_EVIDENCE_VALUE
            : "전략 자격 · 실행 지원 · 동일 전략 해시의 저장 백테스트를 모두 확인하지 못함",
          "system_status",
        ),
      );
      if (related?.report) {
        if (related.id) {
          facts.push(fact("관련 백테스트", related.id, "backtest_store"));
        }
        const mdd = mddPct(related.report.mdd);
        if (mdd) facts.push(fact("관련 백테스트 MDD", mdd, "backtest_store"));
        if (related.report.tradeCount != null) {
          facts.push(
            fact(
              "관련 백테스트 거래 수",
              `${related.report.tradeCount}회`,
              "backtest_store",
            ),
          );
        }
      } else {
        facts.push(fact("관련 백테스트", "없음", "backtest_store"));
      }
    } else {
      facts.push(fact("후보 전략", "없음", "strategy_store"));
    }

    if (active) {
      facts.push(
        fact("활성 Paper 세션", active.id, "paper_session_store"),
        fact("Paper 세션 상태", active.status, "paper_session_store"),
        fact("Paper 세션 전략", active.strategyId, "paper_session_store"),
        fact(
          "Paper strategyHash",
          active.strategyHash,
          "paper_session_store",
        ),
        fact(
          "Paper 거래소 호출",
          active.exchangeCalled === false ? "없음 (시뮬레이션)" : "이상",
          "paper_session_store",
        ),
      );
    } else {
      facts.push(fact("활성 Paper 세션", "없음", "paper_session_store"));
    }

    facts.push(
      ...fetchLifecycleContextFacts(context).slice(0, 4),
    );

    return facts;
  } catch (error) {
    if (options?.propagateReadErrors) throw error;
    return [
      fact(
        "에이전트 Paper 실행",
        "차단 — 인간 승인 후 Paper 화면에서만 시작",
        "system_status",
      ),
      fact("Paper 준비 근거", "Paper 준비 근거 확인 불가", "system_status"),
    ];
  }
}

// ─── Recommend next (lifecycle-aware, exactly one action) ─────────────────────

export async function fetchRecommendNextFacts(
  context?: AgentLifecycleContext | null,
  viewer?: AgentDataViewer | null,
): Promise<FactItem[]> {
  try {
    const firstRunFacts = await fetchFirstRunFacts(undefined, { viewer });
    const mode = firstRunFacts.find((f) => f.labelKo === "최초 실행 모드")?.value;
    if (mode === "UNAVAILABLE") return firstRunFacts;
    if (mode === "DEMO_ACTIVE") return firstRunFacts;
    if (mode === "EMPTY" || mode === "DEMO_AVAILABLE") {
      return [
        ...firstRunFacts,
        fact("권장 다음 작업", "데모로 둘러보기", "system_status"),
        fact("권장 이동 경로", "/dashboard?firstRun=demo", "system_status"),
        fact("권장 작업 키", "navigate", "system_status"),
        fact(
          "권장 사유",
          "런타임 연구 데이터가 비어 있어 대시보드에서 데모 확인 후 시작할 수 있습니다.",
          "system_status",
        ),
        fact("보조 작업", "실제 전략 탐색 시작", "system_status"),
        fact("보조 이동 경로", "/strategy-search", "system_status"),
      ];
    }

    const [searchFacts, stratFacts, btFacts, paperFacts] = await Promise.all([
      fetchSearchStatusFacts(viewer, context?.jobId),
      fetchStrategyFacts(undefined, viewer),
      fetchBacktestFacts(undefined, viewer),
      fetchPaperStartFacts(context, viewer),
    ]);

    const lifecycle = fetchLifecycleContextFacts(context);

    const running = searchFacts.find((f) => f.labelKo === "실행 중")?.value;
    const failed = searchFacts.find((f) => f.labelKo === "실패")?.value;
    const completed = searchFacts.find((f) => f.labelKo === "완료됨")?.value;
    const paperEvidence = paperFacts.find(
      (f) => f.labelKo === "Paper 후보 준비 근거",
    )?.value;
    const btCount = btFacts.find((f) => f.labelKo === "최근 백테스트 수")?.value;
    const activePaper = paperFacts.find((f) => f.labelKo === "활성 Paper 세션")?.value;
    const bestName =
      btFacts.find((f) => f.labelKo === "전략 ID")?.value ??
      stratFacts.find((f) => f.labelKo === "모의매매 전략 이름")?.value;

    const runningNum = parseInt(running ?? "0", 10) || 0;
    const failedNum = parseInt(failed ?? "0", 10) || 0;
    const completedNum = parseInt(completed ?? "0", 10) || 0;
    const btNum = parseInt(btCount ?? "0", 10) || 0;
    const hasActivePaper = Boolean(activePaper && activePaper !== "없음");

    let nextKey = "open_search";
    let nextLabel = "전략 탐색 시작";
    let nextHref = "/strategy-search";
    let nextReason = "진행 중인 연구·백테스트·모의매매가 없어 탐색부터 시작합니다.";

    if (runningNum > 0) {
      nextKey = "open_results";
      nextLabel = "탐색 진행 상태 확인";
      nextHref = "/results";
      nextReason = "탐색이 실행 중이므로 완료 후 결과를 검토하세요.";
    } else if (failedNum > 0 && completedNum === 0) {
      nextKey = "open_search";
      nextLabel = "실패 탐색 원인 확인";
      nextHref = "/strategy-search";
      nextReason = "실패 탐색이 있어 원인 확인 후 재실행이 필요합니다.";
    } else if (completedNum > 0 && btNum === 0) {
      nextKey = "view_recommendation";
      nextLabel = "탐색 결과 추천 검토";
      nextHref = "/results";
      nextReason = "완료된 탐색이 있으므로 추천 후보를 검토하세요.";
    } else if (
      paperEvidence === PAPER_READY_EVIDENCE_VALUE &&
      !hasActivePaper
    ) {
      nextKey = "open_paper";
      nextLabel = "모의매매 화면 열기";
      nextHref = "/paper-trading";
      nextReason =
        "동일 전략 정의의 저장 백테스트와 Paper 실행 지원을 확인했습니다. Paper 화면에서 최종 게이트를 확인하고 별도로 승인해야 합니다.";
    } else if (hasActivePaper) {
      nextKey = "open_paper";
      nextLabel = "모의매매 세션 점검";
      nextHref = "/paper-trading";
      nextReason = "활성 모의매매 세션이 있어 성과를 먼저 점검하세요.";
    } else if (btNum > 0) {
      nextKey = "open_backtest";
      nextLabel = "백테스트 증거 재검토";
      nextHref = "/backtest";
      nextReason = "저장된 백테스트 증거를 확인한 뒤 다음 단계를 결정하세요.";
    }

    const facts: FactItem[] = [
      fact("권장 다음 작업", nextLabel, "system_status"),
      fact("권장 이동 경로", nextHref, "system_status"),
      fact("권장 작업 키", nextKey, "system_status"),
      fact("권장 사유", nextReason, "system_status"),
      ...searchFacts.slice(0, 8),
      ...stratFacts.slice(0, 2),
      ...btFacts.slice(0, 3),
    ];

    if (bestName) {
      facts.push(fact("현재 주목 전략", bestName, "strategy_store"));
    }
    facts.push(...lifecycle.slice(0, 4));

    return facts;
  } catch {
    return [
      fact("저장 근거 조회", "확인 불가", "system_status"),
      fact("권장 다음 작업", "저장 근거 확인", "system_status"),
      fact("권장 이동 경로", "/ai-desk", "system_status"),
      fact("권장 작업 키", "evidence_unavailable", "system_status"),
      fact(
        "권장 사유",
        "저장된 연구 데이터를 조회하는 중 오류가 발생해 현재 연구 현황을 확인하지 못했습니다.",
        "system_status",
      ),
    ];
  }
}

// ─── First-run / demo (read-only — never initializes demo) ───────────────────

export async function fetchFirstRunFacts(
  intentType: AgentIntentType = "first_run_help",
  options?: AgentDataFetchOptions & { viewer?: AgentDataViewer | null },
): Promise<FactItem[]> {
  try {
    const { classifyFirstRunStatus } = await import("../firstRun/firstRunStatus");
    const { getDemoDeepLinks } = await import("../firstRun/demoFixture");
    const status = classifyFirstRunStatus(options?.viewer);
    if (status.mode === "UNAVAILABLE") {
      return [
        fact("최초 실행 모드", "UNAVAILABLE", "system_status"),
        fact("저장 근거 조회", "확인 불가", "system_status"),
        fact("권장 다음 작업", "저장 근거 확인", "system_status"),
        fact("권장 이동 경로", "/ai-desk", "system_status"),
        fact("권장 작업 키", "evidence_unavailable", "system_status"),
        fact(
          "권장 사유",
          "저장된 연구 데이터를 읽지 못해 빈 상태나 다음 단계를 판단할 수 없습니다.",
          "system_status",
        ),
      ];
    }
    const links = getDemoDeepLinks();
    const facts: FactItem[] = [
      fact("최초 실행 모드", status.mode, "system_status"),
      fact(
        "실제 탐색 작업",
        status.hasRealSearchJobs ? "있음" : "없음",
        "strategy_search_jobs",
      ),
      fact(
        "데모 탐색 작업",
        status.hasDemoSearchJobs ? "있음" : "없음",
        "strategy_search_jobs",
      ),
      fact(
        "실제 전략",
        status.hasRealStrategies ? "있음" : "없음",
        "strategy_store",
      ),
      fact(
        "데모 전략",
        status.hasDemoStrategies ? "있음" : "없음",
        "strategy_store",
      ),
      fact(
        "백테스트",
        status.hasRealBacktests
          ? "실제 있음"
          : status.hasDemoBacktests
            ? "데모만 있음"
            : "없음",
        "backtest_store",
      ),
      fact(
        "Paper 세션",
        status.hasPaperSessions ? "있음" : "없음",
        "paper_session_store",
      ),
      fact("실전 주문", "차단 · 에이전트 실행 불가", "system_status"),
      fact("데모 자동 생성", "아니오 · UI 명시 확인 필요", "system_status"),
    ];

    if (intentType === "demo_overview") {
      facts.push(
        fact(
          "권장 다음 작업",
          status.demoInitialized ? "데모 결과 검토" : "데모로 둘러보기",
          "system_status",
        ),
        fact(
          "권장 이동 경로",
          status.demoInitialized && links.results
            ? links.results
            : "/dashboard?firstRun=demo",
          "system_status",
        ),
        fact("권장 작업 키", "navigate", "system_status"),
        fact(
          "권장 사유",
          "데모는 예시이며 실전 증거가 아닙니다. 생성은 대시보드에서 확인 후에만 가능합니다.",
          "system_status",
        ),
        fact("보조 작업", "실제 전략 탐색 시작", "system_status"),
        fact("보조 이동 경로", "/strategy-search", "system_status"),
      );
    } else if (status.mode === "EMPTY" || status.mode === "DEMO_AVAILABLE") {
      facts.push(
        fact("권장 다음 작업", "데모로 둘러보기", "system_status"),
        fact("권장 이동 경로", "/dashboard?firstRun=demo", "system_status"),
        fact("권장 작업 키", "navigate", "system_status"),
        fact(
          "권장 사유",
          "런타임이 비어 있습니다. 데모로 워크플로를 확인하거나 실제 탐색을 시작하세요.",
          "system_status",
        ),
        fact("보조 작업", "실제 전략 탐색 시작", "system_status"),
        fact("보조 이동 경로", "/strategy-search", "system_status"),
      );
    } else if (status.mode === "DEMO_ACTIVE") {
      facts.push(
        fact("권장 다음 작업", "데모 결과 검토", "system_status"),
        fact(
          "권장 이동 경로",
          links.results ?? "/results",
          "system_status",
        ),
        fact("권장 작업 키", "view_results", "system_status"),
        fact(
          "권장 사유",
          "데모 데이터가 활성입니다. 실전 성과로 해석하지 마세요.",
          "system_status",
        ),
        fact("보조 작업", "실제 전략 탐색 시작", "system_status"),
        fact("보조 이동 경로", "/strategy-search", "system_status"),
      );
    } else {
      facts.push(
        fact("권장 다음 작업", "탐색 결과 검토", "system_status"),
        fact("권장 이동 경로", "/results", "system_status"),
        fact("권장 작업 키", "view_results", "system_status"),
        fact(
          "권장 사유",
          "실제 연구 데이터가 있으므로 결과를 검토하세요.",
          "system_status",
        ),
      );
    }

    return facts;
  } catch (error) {
    if (options?.propagateReadErrors) throw error;
    return [
      fact("최초 실행 모드", "확인 불가", "system_status"),
      fact("권장 다음 작업", "대시보드에서 시작 안내 확인", "system_status"),
      fact("권장 이동 경로", "/dashboard", "system_status"),
      fact("데모 자동 생성", "아니오 · UI 명시 확인 필요", "system_status"),
    ];
  }
}

// ─── Main dispatcher ──────────────────────────────────────────────────────────

export async function fetchFactsForIntent(
  intentType: AgentIntentType,
  params: Record<string, string>,
  context?: AgentLifecycleContext | null,
  viewer?: AgentDataViewer | null,
): Promise<FactItem[]> {
  switch (intentType) {
    case "search_status":
    case "search_pause_request":
    case "search_cancel_request":
    case "search_resume_request":
      return [
        ...(await fetchSearchStatusFacts(viewer, context?.jobId)),
        ...fetchLifecycleContextFacts(context).slice(0, 3),
      ];
    case "search_failure_explanation":
      return fetchSearchFailureFacts(context, viewer);
    case "explain_strategy":
      return fetchStrategyFacts(params.strategyHint, viewer);
    case "compare_strategies":
      return fetchCompareFacts(params.symbolA, params.symbolB, viewer);
    case "compare_plans":
      return [];
    case "backtest_summary":
    case "explain_rejection":
      return fetchBacktestFacts(params.symbol ?? context?.symbol ?? undefined, viewer, {
        requestedRunId: context?.route === "/backtest" ? context.runId : null,
      });
    case "risk_summary":
      return fetchRiskFacts(undefined, viewer);
    case "paper_status":
    case "paper_start_request":
    case "paper_pause_request":
    case "paper_resume_request":
    case "paper_stop_request":
      return fetchPaperStartFacts(context, viewer);
    case "strategy_rename_request":
    case "strategy_archive_request":
    case "strategy_restore_request":
    case "strategy_delete_request":
      return fetchStrategyFacts(params.strategyHint, viewer);
    case "first_run_help":
    case "demo_overview":
      return fetchFirstRunFacts(intentType, { viewer });
    case "workspace_status":
    case "recommend_next":
    case "follow_up_why":
    case "continue_session":
    case "explain_waiting":
      return fetchRecommendNextFacts(context, viewer);
    case "approve_pending":
    case "cancel_pending":
    case "explain_approval":
      return [
        fact("대기 제안", "클라이언트 세션에서 확인", "system_status"),
      ];
    case "prepare_search_plan":
      return [
        fact("탐색 계획", "초안 준비 경로", "strategy_search_jobs"),
      ];
    case "prepare_backtest_plan":
      return [
        ...(await fetchBacktestFacts(
          params.symbol ?? context?.symbol ?? undefined,
          viewer,
          { requestedRunId: context?.route === "/backtest" ? context.runId : null },
        )),
        ...(await fetchStrategyFacts(params.strategyHint, viewer)),
        ...fetchLifecycleContextFacts(context).slice(0, 4),
      ];
    case "prepare_paper_plan":
      return fetchPaperStartFacts(context, viewer);
    case "research_workspace":
      return fetchRecommendNextFacts(context, viewer);
    case "research_analysis":
      return fetchResearchBrainFacts(context, viewer);
    case "results_promote_request":
      return fetchResearchBrainFacts(context, viewer);
    case "memory_recall":
      return [];
    case "market_status":
      return [
        fact("시장 데이터", "실시간 시세 연결 필요", "market_data"),
      ];
    default:
      return [];
  }
}
