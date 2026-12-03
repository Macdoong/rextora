/**
 * Research provenance markers on registered strategies.
 * Kept separate to avoid circular imports between retention / deletion modules.
 */

import { parseStrategyExecutionProvenance } from "../strategy/strategyExecutionProvenance";
import type { StoredStrategy } from "../strategy/strategyTypes";
import type { StrategySearchJob } from "./types";

export const RESEARCH_PROVENANCE_DETACH_MARKER = "researchProvenanceDetached=true";
export const RESEARCH_PROVENANCE_SNAPSHOT_PREFIX = "provenanceSnapshot=";

export function isProvenanceDetached(
  description: string | null | undefined,
): boolean {
  return (description ?? "").includes(RESEARCH_PROVENANCE_DETACH_MARKER);
}

/**
 * Resolve a strategy→Search reference only within the same ownership boundary.
 * Structured execution provenance is authoritative when present; description
 * markers are retained only for legacy strategies without structured provenance.
 */
export function strategyReferencesResearchJob(
  strategy: Pick<StoredStrategy, "ownerUserId" | "description" | "executionProvenance">,
  job: Pick<StrategySearchJob, "id" | "ownerUserId">,
): boolean {
  const strategyOwner = strategy.ownerUserId?.trim() || null;
  const jobOwner = job.ownerUserId?.trim() || null;
  if (strategyOwner !== jobOwner || isProvenanceDetached(strategy.description)) {
    return false;
  }

  const provenance = parseStrategyExecutionProvenance(strategy.executionProvenance);
  if (provenance.kind === "ok") {
    return provenance.value.sourceResearchJobId === job.id;
  }

  // Legacy and malformed records are checked by exact source token only after
  // the owner boundary above has been established.
  const escapedJobId = job.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const description = strategy.description ?? "";
  return (
    new RegExp(`(?:^|[\\s·])sourceResearchJobId=${escapedJobId}(?=$|[\\s·])`).test(description) ||
    new RegExp(`(?:^|[\\s·,;])job=${escapedJobId}(?=$|[\\s·,;.])`).test(description)
  );
}
