/**
 * Customer-safe completed analysis context for Strategy Search job detail API.
 * Presentation only — no scoring/ranking/qualification changes.
 */

import type { StrategySearchJob } from "./types";
import type { StrategySearchPlan } from "./searchPlan";
import { getJobExecutionProfile } from "./jobExecutionProfile";
import { getQualificationProfile, getSearchDepthProfile } from "./operatorProfiles";
import type { StrategySearchStoreOptions } from "./jobStore";
import { terminationReasonLabelKo } from "./terminationReason";

export type CompletedAnalysisContextApi = {
  symbol: string;
  symbols: string[];
  timeframe: string;
  evaluationWindowLabel: string | null;
  evaluationStartUtc: string | null;
  evaluationEndUtc: string | null;
  evaluationWindows: Array<{
    id: string;
    label: string;
    startUtc: string | null;
    endUtc: string | null;
    requiredForPass: boolean;
  }>;
  searchApproachKo: string | null;
  completionReason: string | null;
  completionReasonLabelKo: string | null;
  passThresholds: {
    minTotalReturn: number | null;
    maxMdd: number | null;
    minTradeCount: number | null;
    minWinRate: number | null;
    minScore: number | null;
  };
  jitterEnabled: boolean | null;
};

function buildSearchApproachKo(
  job: StrategySearchJob,
  plan: StrategySearchPlan | null,
): string | null {
  const parts: string[] = [];
  if (plan?.patternSelectionMode === "automatic") {
    parts.push("자동 전략 조합 탐색");
  } else if (plan?.patternSelectionMode === "manual") {
    parts.push("선택형 패턴 탐색");
  }
  if (plan?.qualificationProfile && plan.qualificationProfile !== "custom") {
    parts.push(getQualificationProfile(plan.qualificationProfile).labelKo);
  }
  if (plan?.depthProfile) {
    parts.push(getSearchDepthProfile(plan.depthProfile).labelKo);
  }
  if (plan?.qualifiedTarget != null) {
    parts.push(`목표 적격 ${plan.qualifiedTarget}개`);
  }
  if (parts.length === 0) {
    return job.config.strategyTemplateId ?? null;
  }
  return parts.join(" · ");
}

function epochMsToIso(value: number): string | null {
  if (!Number.isFinite(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function readPassThresholds(
  job: StrategySearchJob,
  plan: StrategySearchPlan | null,
  store?: StrategySearchStoreOptions,
): CompletedAnalysisContextApi["passThresholds"] {
  try {
    const profile = getJobExecutionProfile(job.id, store);
    if (!profile) throw new Error("missing execution profile");
    const t = profile.passPolicy.thresholds;
    return {
      minTotalReturn: t.minTotalReturn ?? null,
      maxMdd: t.maxMdd ?? null,
      minTradeCount: t.minTradeCount ?? null,
      minWinRate: t.minWinRate ?? null,
      minScore: plan?.minScore ?? null,
    };
  } catch {
    const criteria = job.config.passCriteria;
    return {
      minTotalReturn: criteria?.minTotalReturn ?? null,
      maxMdd: criteria?.maxMdd ?? null,
      minTradeCount: criteria?.minTradeCount ?? null,
      minWinRate: null,
      minScore: plan?.minScore ?? null,
    };
  }
}

export function buildCompletedAnalysisContextApi(
  job: StrategySearchJob,
  plan: StrategySearchPlan | null,
  store?: StrategySearchStoreOptions,
): CompletedAnalysisContextApi | null {
  if (job.status !== "completed") return null;
  const singleWindow = job.config.evaluationWindows.length === 1
    ? job.config.evaluationWindows[0]
    : null;
  const evaluationWindows = job.config.evaluationWindows.map((candidate) => ({
    id: candidate.id,
    label: candidate.label,
    startUtc: epochMsToIso(candidate.fromOpenTime),
    endUtc: epochMsToIso(candidate.toOpenTime),
    requiredForPass: candidate.requiredForPass !== false,
  }));
  const startMs = singleWindow?.fromOpenTime;
  const endMs = singleWindow?.toOpenTime;
  return {
    symbol:
      job.config.symbols.length > 1
        ? "여러 시장"
        : job.config.symbols[0] ?? "—",
    symbols: [...job.config.symbols],
    timeframe: job.config.timeframe,
    evaluationWindowLabel: singleWindow?.label ?? null,
    evaluationStartUtc:
      startMs != null && Number.isFinite(startMs)
        ? epochMsToIso(startMs)
        : null,
    evaluationWindows,
    evaluationEndUtc:
      endMs != null && Number.isFinite(endMs)
        ? epochMsToIso(endMs)
        : null,
    searchApproachKo: buildSearchApproachKo(job, plan),
    completionReason: plan?.completionReason ?? null,
    completionReasonLabelKo: terminationReasonLabelKo(
      plan?.completionReason ?? null,
    ),
    passThresholds: readPassThresholds(job, plan, store),
    jitterEnabled: job.config.jitter?.enabled ?? null,
  };
}
