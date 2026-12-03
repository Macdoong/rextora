import type { StrategySearchTrial } from "./types";

export const SEARCH_LOOK_AHEAD_AUDIT_VERSION = "search_no_lookahead_v1" as const;

export type SearchLookAheadEvaluator = "safe_v44" | "event_sequence";

export interface SearchLookAheadAudit {
  version: typeof SEARCH_LOOK_AHEAD_AUDIT_VERSION;
  evaluator: SearchLookAheadEvaluator;
  engineCostModel: NonNullable<StrategySearchTrial["engineCostModel"]>;
}

export function createSearchLookAheadAudit(
  engineCostModel: StrategySearchTrial["engineCostModel"],
): SearchLookAheadAudit | null {
  if (!engineCostModel) return null;
  const evaluator = engineCostModel === "safe_execution_price_v1"
    ? "safe_v44"
    : engineCostModel === "event_sequence_execution_price_v1" ||
        engineCostModel === "event_sequence_ledger_v0"
      ? "event_sequence"
      : null;
  if (!evaluator) return null;
  return {
    version: SEARCH_LOOK_AHEAD_AUDIT_VERSION,
    evaluator,
    engineCostModel,
  };
}

export function hasCurrentSearchLookAheadAudit(
  audit: StrategySearchTrial["lookAheadAudit"],
  engineCostModel: StrategySearchTrial["engineCostModel"],
): boolean {
  const expected = createSearchLookAheadAudit(engineCostModel);
  return Boolean(
    expected &&
      audit &&
      audit.version === expected.version &&
      audit.evaluator === expected.evaluator &&
      audit.engineCostModel === expected.engineCostModel,
  );
}
