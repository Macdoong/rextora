import { requireSearchJobAccess } from "@/src/lib/rextora/auth/requireSearchJobAccess";
import {
  HELD_OUT_WINDOW_ALREADY_EXPOSED_MESSAGE,
  HeldOutValidationServiceError,
  getHeldOutValidationState,
  runHeldOutCandidateSetValidation,
  runHeldOutValidation,
} from "@/src/lib/rextora/strategySearch/heldOutValidationService";
import {
  strategySearchError,
  strategySearchJson,
} from "@/src/lib/rextora/strategySearch/jobApiHttp";
import { StrategySearchApiError } from "@/src/lib/rextora/strategySearch/jobApiService";

type Ctx = { params: Promise<{ jobId: string }> };

function serviceError(error: unknown): unknown {
  if (!(error instanceof HeldOutValidationServiceError)) return error;
  const status = error.code === "JOB_NOT_FOUND" ? 404
    : error.code === "HELD_OUT_DATA_INVALID" || error.code === "TRAINING_EVIDENCE_INCOMPLETE" ? 422
    : 409;
  const message = error.code === "HELD_OUT_WINDOW_ALREADY_EXPOSED"
    ? HELD_OUT_WINDOW_ALREADY_EXPOSED_MESSAGE
    : "예약된 검증을 완료하지 못했습니다. 원본 탐색 기록은 변경되지 않았습니다.";
  return new StrategySearchApiError(
    error.code === "JOB_NOT_FOUND" ? "JOB_NOT_FOUND" : "INVALID_STATE",
    message,
    status,
  );
}

/** GET /api/rextora/strategy-search/[jobId]/held-out-validation */
export async function GET(request: Request, context: Ctx) {
  const startedAt = Date.now();
  try {
    const { jobId } = await context.params;
    const access = requireSearchJobAccess(request, jobId, "read");
    if (!access.ok) return access.response;
    return strategySearchJson(getHeldOutValidationState(jobId), Date.now() - startedAt);
  } catch (error) {
    return strategySearchError(serviceError(error), Date.now() - startedAt);
  }
}

/** Explicitly evaluates a frozen candidate; it never changes search ranking/gates. */
export async function POST(request: Request, context: Ctx) {
  const startedAt = Date.now();
  try {
    const { jobId } = await context.params;
    const access = requireSearchJobAccess(request, jobId, "write", "research:run");
    if (!access.ok) return access.response;
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new StrategySearchApiError("INVALID_REQUEST", "candidate selection is required", 400);
    }
    if (
      body == null || typeof body !== "object" || Array.isArray(body)
    ) {
      throw new StrategySearchApiError("INVALID_REQUEST", "candidate selection is required", 400);
    }
    const payload = body as Record<string, unknown>;
    if (Array.isArray(payload.candidates)) {
      if (payload.candidates.length < 2 || payload.candidates.length > 10 || payload.candidates.some((entry) => {
        if (entry == null || typeof entry !== "object" || Array.isArray(entry)) return true;
        const candidate = entry as Record<string, unknown>;
        return !Number.isSafeInteger(candidate.candidateRank) || Number(candidate.candidateRank) < 1 ||
          typeof candidate.candidateId !== "string" || !candidate.candidateId.trim() ||
          !Number.isSafeInteger(candidate.iteration) || Number(candidate.iteration) < 0 ||
          typeof candidate.paramsHash !== "string" || !candidate.paramsHash.trim();
      })) {
        throw new StrategySearchApiError("INVALID_REQUEST", "2~10개의 유효한 후보 선택이 필요합니다", 400);
      }
      const result = await runHeldOutCandidateSetValidation(
        jobId,
        payload.candidates as Array<{ candidateRank: number; candidateId: string; iteration: number; paramsHash: string }>,
      );
      return strategySearchJson(result, Date.now() - startedAt);
    }
    if (
      typeof payload.candidateId !== "string" || !payload.candidateId.trim() ||
      !Number.isSafeInteger(payload.iteration) || Number(payload.iteration) < 0
    ) throw new StrategySearchApiError("INVALID_REQUEST", "candidate selection is required", 400);
    const result = await runHeldOutValidation(jobId, {
      candidateId: payload.candidateId,
      iteration: Number(payload.iteration),
    });
    return strategySearchJson(result, Date.now() - startedAt);
  } catch (error) {
    return strategySearchError(serviceError(error), Date.now() - startedAt);
  }
}
