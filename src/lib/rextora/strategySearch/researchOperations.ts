/** Bounded, customer-safe operation observations; no strategy parameters or secrets. */
export const RESEARCH_OPERATION_LIMIT = 24;
export const RESEARCH_OPERATIONS = [
  "initializing", "loading_history", "history_loaded", "validating_coverage",
  "coverage_verified", "generating_candidate", "evaluating_candidate",
  "backtesting", "checking_financial_conditions", "checking_costs", "checking_robustness",
  "persisting_result",
] as const;
export type ResearchOperation = typeof RESEARCH_OPERATIONS[number];
export interface ResearchOperationEvent {
  sequence: number;
  at: string;
  operation: ResearchOperation;
  ordinal?: number;
  family?: string;
  candleCount?: number;
  symbol?: string;
  from?: string;
  to?: string;
}
export type ResearchOperationInput = Omit<ResearchOperationEvent, "sequence" | "at">;

export function readResearchOperations(value: unknown): ResearchOperationEvent[] {
  if (!Array.isArray(value)) return [];
  const events = new Map<number, ResearchOperationEvent>();
  for (const e of value.slice(-RESEARCH_OPERATION_LIMIT)) {
    if (!e || !Number.isSafeInteger(e.sequence) || e.sequence < 1 ||
      !RESEARCH_OPERATIONS.includes(e.operation) || typeof e.at !== "string" ||
      !Number.isFinite(Date.parse(e.at))) continue;
    const event: ResearchOperationEvent = { sequence: e.sequence, at: e.at, operation: e.operation };
    for (const key of ["ordinal", "candleCount"] as const)
      if (Number.isSafeInteger(e[key]) && e[key] >= 0) event[key] = e[key];
    for (const key of ["family", "symbol"] as const)
      if (typeof e[key] === "string") event[key] = e[key].slice(0, 100);
    for (const key of ["from", "to"] as const)
      if (typeof e[key] === "string" && Number.isFinite(Date.parse(e[key]))) event[key] = e[key];
    events.set(event.sequence, event);
  }
  return [...events.values()].sort((a,b) => a.sequence-b.sequence);
}
