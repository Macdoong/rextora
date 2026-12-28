import { canReadStrategySearchResource, type ResourceActor } from "../auth/searchResourceAccess";
import { getSearchJob, type StrategySearchStoreOptions } from "./jobStore";
import { isValidStrategySearchJobId } from "./searchId";
import { buildResearchResultsSummary } from "./researchResultsSummary";
import { resolveStrategySearchApiStoreOptions } from "./jobApiService";

/** A selected job must never be replaced by a different job's evidence. */
export function readOwnedResearchJob(jobId: string, viewer: ResourceActor, options?: StrategySearchStoreOptions) {
  if (!isValidStrategySearchJobId(jobId) || !viewer.userId) return null;
  const job = getSearchJob(jobId, { ...resolveStrategySearchApiStoreOptions(options), readOnly: true });
  return job && canReadStrategySearchResource(viewer, job) ? job : null;
}

export class SavedResearchUnavailableError extends Error {
  readonly code = "saved_research_unavailable";
  readonly httpStatus = 503;
  constructor() {
    super("저장된 연구 증거를 확인할 수 없습니다.");
    this.name = "SavedResearchUnavailableError";
  }
}

/** Read-only: do not regenerate or persist projections while answering a question. */
export function readSavedResearchSummary(jobId: string, options?: StrategySearchStoreOptions) {
  const store = { ...resolveStrategySearchApiStoreOptions(options), readOnly: true };
  const job = getSearchJob(jobId, store);
  if (!job) throw new SavedResearchUnavailableError();
  try {
    return buildResearchResultsSummary(jobId, store, { persistTop10: false, requireSavedEvidence: true });
  } catch (error) {
    if (error instanceof Error && error.message === "saved_research_unavailable") {
      throw new SavedResearchUnavailableError();
    }
    throw error;
  }
}
