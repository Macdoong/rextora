/** A research observation is not automatically the latest backtest. Match the
 * complete persisted provenance and summary before filling a missing metric. */
export type ResearchProfitFactorEvidence = {
  jobId: string;
  iteration: number;
  candidateId: string;
  paramsHash: string;
  totalReturn: number | null;
  mdd: number | null;
  trades: number | null;
  profitFactor: number | null;
};

type Strategy = {
  description?: string | null;
  paramsHash?: string | null;
  lastBacktest?: { totalReturn?: number; mdd?: number; trades?: number; tradeCount?: number; profitFactor?: number | null } | null;
};
export function researchIdentity(strategy: Strategy) {
  const pick = (key: string) => strategy.description?.match(new RegExp(`(?:^|[\\s·])${key}=([^\\s·]+)`))?.[1];
  const jobId = pick("sourceResearchJobId"), candidateId = pick("candidateId"), paramsHash = pick("candidateParamsHash");
  const iteration = Number(pick("sourceTrialIteration"));
  return jobId && candidateId && paramsHash && paramsHash === strategy.paramsHash && Number.isSafeInteger(iteration) && iteration >= 0
    ? {jobId, candidateId, paramsHash, iteration} : null;
}
export function resolveLibraryProfitFactor(strategy: Strategy, evidence?: ResearchProfitFactorEvidence | null) {
  const saved = strategy.lastBacktest;
  if (typeof saved?.profitFactor === "number" && Number.isFinite(saved.profitFactor)) return {value:saved.profitFactor,source:"saved" as const};
  const id = researchIdentity(strategy);
  if (id && evidence && saved && evidence.jobId === id.jobId && evidence.iteration === id.iteration &&
      evidence.candidateId === id.candidateId && evidence.paramsHash === id.paramsHash &&
      evidence.totalReturn != null && saved.totalReturn === evidence.totalReturn &&
      evidence.mdd != null && saved.mdd === evidence.mdd &&
      evidence.trades != null && (saved.trades ?? saved.tradeCount) === evidence.trades &&
      typeof evidence.profitFactor === "number" && Number.isFinite(evidence.profitFactor)) {
    return {value:evidence.profitFactor,source:"research" as const};
  }
  return {value:null,source:"unavailable" as const};
}
