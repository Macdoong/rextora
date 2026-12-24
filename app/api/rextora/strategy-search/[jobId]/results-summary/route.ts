import {
  strategySearchError,
  strategySearchJson,
} from "@/src/lib/rextora/strategySearch/jobApiHttp";
import { StrategySearchApiError, getSearchJobForApi, resolveStrategySearchApiStoreOptions } from "@/src/lib/rextora/strategySearch/jobApiService";
import { requireSearchJobAccessReadOnly } from "@/src/lib/rextora/auth/requireSearchJobAccess";
import {
  readResearchResultsProjectionReadOnly,
  researchResultsProjectionIsStale,
  ResearchResultsProjectionReadError,
} from "@/src/lib/rextora/strategySearch/resultsProjectionStore";

type Ctx = { params: Promise<{ jobId: string }> };

/**
 * GET /api/rextora/strategy-search/[jobId]/results-summary
 * Canonical counts + clusters + bounded recommendations from persisted trials.
 */
export async function GET(request: Request, context: Ctx) {
  const start = Date.now();
  try {
    const { jobId } = await context.params;
    const access = requireSearchJobAccessReadOnly(request, jobId);
    if (!access.ok) return access.response;
    const storeOptions = resolveStrategySearchApiStoreOptions({ readOnly: true });
    try {
      const read = readResearchResultsProjectionReadOnly(jobId, storeOptions);
      if (!read) {
        return strategySearchJson({
          resultsProjection: {
            schemaVersion: 1 as const,
            status: "unavailable" as const,
            createdAt: null,
            reason: "projection_not_generated_for_this_job",
          },
          summary: null,
        }, Date.now() - start);
      }
      if (read.projection.ownerUserId !== (access.job.ownerUserId?.trim() || null)) {
        throw new StrategySearchApiError("JOB_NOT_FOUND", "strategy-search job not found", 404);
      }
      const latestJob = getSearchJobForApi(jobId, storeOptions);
      if (!latestJob || latestJob.ownerUserId?.trim() !== access.job.ownerUserId?.trim()) {
        throw new StrategySearchApiError("JOB_NOT_FOUND", "strategy-search job not found", 404);
      }
      const stale =
        researchResultsProjectionIsStale(read.projection, access.job) ||
        researchResultsProjectionIsStale(read.projection, latestJob);
      const status = stale ? "stale" : read.projection.completeness;
      const resultsProjection = {
        schemaVersion: read.projection.schemaVersion,
        status,
        createdAt: read.projection.createdAt,
        reason: stale ? "source_job_changed_after_projection" : read.projection.reason,
        bytesRead: read.bytesRead,
        readOperations: read.readOperations,
        fileCount: read.fileCount,
      } as const;
      if (!read.projection.summary || status === "unavailable") {
        return strategySearchJson({ resultsProjection, summary: null }, Date.now() - start);
      }
      return strategySearchJson(
        { ...read.projection.summary, resultsProjection },
        Date.now() - start,
      );
    } catch (err) {
      if (err instanceof ResearchResultsProjectionReadError) {
        const code = err.code === "UNSUPPORTED" ? "UNSUPPORTED_CHECKPOINT_VERSION" : "INVALID_STATE";
        throw new StrategySearchApiError(code, "저장된 Results projection을 안전하게 읽을 수 없습니다.", 422);
      }
      if (err instanceof Error && err.message.includes("not found")) {
        throw new StrategySearchApiError("JOB_NOT_FOUND", err.message, 404);
      }
      throw err;
    }
  } catch (err) {
    return strategySearchError(err, Date.now() - start);
  }
}
