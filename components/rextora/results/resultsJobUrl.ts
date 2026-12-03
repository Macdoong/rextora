import { resolveHighlightSourceResearchJobId } from "./libraryFilterUtils";
export { buildResearchCandidateEvidenceHref } from "@/src/lib/rextora/results/researchCandidateEvidenceHref";

/**
 * Job shown on Results.
 * An explicit override or ?jobId= wins.
 * Otherwise keep the job already on screen when it is still in the list,
 * including while a refresh has not returned jobs yet.
 * jobs[0] is only the initial fallback.
 */
export function retainSelectedResearchJobId(input: {
  override: string | null | undefined;
  jobIdFromUrl: string | null;
  retainedJobId: string | null;
  jobIds: readonly string[];
}): string | null {
  if (input.override !== undefined) return input.override;
  if (input.jobIdFromUrl) return input.jobIdFromUrl;
  if (
    input.retainedJobId &&
    (input.jobIds.length === 0 || input.jobIds.includes(input.retainedJobId))
  ) {
    return input.retainedJobId;
  }
  return input.jobIds[0] ?? null;
}

/** Update ?jobId= while preserving unrelated params and dropping a stale candidate detail. */
export function syncResultsJobIdSearchParam(href: string, jobId: string): string {
  const url = new URL(href);
  url.searchParams.set("jobId", jobId);
  url.searchParams.delete("candidateIteration");
  url.searchParams.delete("candidateReviewToken");
  return url.pathname + url.search;
}

export function parseCandidateReviewTokenSearchParam(value: string | null): string | null {
  return value != null && /^cr1_[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}

/** A report candidate detail is addressed by its persisted trial iteration, never by report rank. */
export function parseCandidateIterationSearchParam(value: string | null): number | null {
  if (value == null || !/^\d+$/.test(value)) return null;
  const iteration = Number(value);
  return Number.isSafeInteger(iteration) && iteration > 0 ? iteration : null;
}

export function buildHighlightBacktestHref(
  strategy: {
    id: string;
    description?: string | null;
    symbols?: string[];
    timeframe?: string;
    strategyHash?: string;
  },
  selectedJobId: string | null | undefined,
): string {
  const qs = new URLSearchParams({
    strategyId: strategy.id,
    symbol: strategy.symbols?.[0] ?? "BTCUSDT",
    timeframe: strategy.timeframe ?? "15m",
  });
  const sourceJob = resolveHighlightSourceResearchJobId(
    strategy.description,
    selectedJobId,
  );
  if (sourceJob) qs.set("sourceResearchJobId", sourceJob);
  if (strategy.strategyHash) qs.set("strategyHash", strategy.strategyHash);
  return `/backtest?${qs.toString()}`;
}
