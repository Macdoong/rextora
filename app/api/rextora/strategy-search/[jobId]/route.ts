import {
  deleteStrategySearchJobApi,
  getStrategySearchJobApi,
  StrategySearchApiError,
} from "@/src/lib/rextora/strategySearch/jobApiService";
import { requireSearchJobAccess, requireSearchJobDeleteActor } from "@/src/lib/rextora/auth/requireSearchJobAccess";
import {
  strategySearchError,
  strategySearchJson,
} from "@/src/lib/rextora/strategySearch/jobApiHttp";

type Ctx = { params: Promise<{ jobId: string }> };

/** GET /api/rextora/strategy-search/[jobId] */
export async function GET(request: Request, context: Ctx) {
  const start = Date.now();
  try {
    const { jobId } = await context.params;
    const access = requireSearchJobAccess(request, jobId, "read");
    if (!access.ok) return access.response;
    const data = getStrategySearchJobApi(jobId);
    return strategySearchJson(data, Date.now() - start);
  } catch (err) {
    return strategySearchError(err, Date.now() - start);
  }
}

/** DELETE /api/rextora/strategy-search/[jobId] — terminal eligible history only */
export async function DELETE(request: Request, context: Ctx) {
  const start = Date.now();
  try {
    const { jobId } = await context.params;
    const access = requireSearchJobDeleteActor(request, jobId);
    if (!access.ok) return access.response;
    const requestedKey = request.headers.get("Idempotency-Key")?.trim() ?? "";
    if (requestedKey.length > 256) {
      throw new StrategySearchApiError("INVALID_REQUEST", "삭제 요청 키가 너무 깁니다.", 400);
    }
    const idempotencyKey = requestedKey || `manual-search-delete:${jobId}`;
    const data = deleteStrategySearchJobApi(jobId, undefined, {
      ownerUserId: access.user.userId,
      idempotencyKey,
    });
    return strategySearchJson(data, Date.now() - start);
  } catch (err) {
    return strategySearchError(err, Date.now() - start);
  }
}
