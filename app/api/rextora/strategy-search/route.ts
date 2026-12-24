import {
  createStrategySearchJobApi,
  getStrategySearchJobReadOnlyApi,
  listStrategySearchJobsReadOnlyPageApi,
  listStrategySearchJobsApi,
} from "@/src/lib/rextora/strategySearch/jobApiService";
import {
  requireAuthenticatedUser,
  requireAuthenticatedUserReadOnly,
  requirePermission,
} from "@/src/lib/rextora/auth/requireUser";
import { StrategySearchApiError } from "@/src/lib/rextora/strategySearch/jobApiService";
import {
  PaperResearchBasisError,
  resolvePaperResearchBasisForCreate,
} from "@/src/lib/rextora/strategySearch/paperResearchBasis";
import {
  BacktestResearchBasisError,
  resolveBacktestResearchBasisForCreate,
} from "@/src/lib/rextora/strategySearch/backtestResearchBasis";
import {
  StrategyResearchBasisError,
  resolveStrategyResearchBasisForCreate,
} from "@/src/lib/rextora/strategySearch/strategyResearchBasis";
import {
  strategySearchError,
  strategySearchJson,
} from "@/src/lib/rextora/strategySearch/jobApiHttp";
import { ReadOnlyArrayPageError } from "@/src/lib/rextora/storage/readOnlyJsonArrayPage";

/** GET /api/rextora/strategy-search — list newest jobs (default limit 20) */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const hasReadOnlyPage = url.searchParams.has("readOnlyPage");
  const auth = hasReadOnlyPage
    ? requireAuthenticatedUserReadOnly(request)
    : requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;

  const start = Date.now();
  try {
    const readOnlyPage = url.searchParams.get("readOnlyPage");
    if (readOnlyPage !== null) {
      if (readOnlyPage !== "1" || url.searchParams.getAll("readOnlyPage").length !== 1) {
        throw new StrategySearchApiError(
          "INVALID_REQUEST",
          "읽기 전용 페이지 옵션이 올바르지 않습니다.",
          400,
        );
      }
      const allowed = new Set(["readOnlyPage", "jobId", "limit", "cursor", "archivedOnly"]);
      if ([...url.searchParams.keys()].some((key) => !allowed.has(key))) {
        throw new StrategySearchApiError(
          "INVALID_REQUEST",
          "읽기 전용 탐색 목록 요청 값이 올바르지 않습니다.",
          400,
        );
      }
      const jobId = url.searchParams.get("jobId");
      const cursor = url.searchParams.get("cursor");
      const limitParam = url.searchParams.get("limit");
      const archivedOnlyParam = url.searchParams.get("archivedOnly");
      if (jobId != null) {
        if (cursor != null || limitParam != null || archivedOnlyParam != null || jobId.length > 256) {
          throw new StrategySearchApiError(
            "INVALID_REQUEST",
            "읽기 전용 작업 상세 요청 값이 올바르지 않습니다.",
            400,
          );
        }
        const data = getStrategySearchJobReadOnlyApi({
          jobId,
          viewerUserId: auth.user.userId,
          viewerRole: auth.user.role,
        });
        if (!data) {
          throw new StrategySearchApiError("JOB_NOT_FOUND", "strategy-search job not found", 404);
        }
        return strategySearchJson(data, Date.now() - start, { headers: { "Cache-Control": "no-store" } });
      }
      const limit = limitParam == null ? 40 : Number(limitParam);
      if (
        !Number.isInteger(limit) || limit < 1 || limit > 40 ||
        (cursor != null && (!cursor || cursor.length > 2048)) ||
        (archivedOnlyParam != null && archivedOnlyParam !== "true" && archivedOnlyParam !== "false")
      ) {
        throw new StrategySearchApiError(
          "INVALID_REQUEST",
          "읽기 전용 탐색 목록 요청 값이 올바르지 않습니다.",
          400,
        );
      }
      const data = listStrategySearchJobsReadOnlyPageApi({
        limit,
        cursor,
        archivedOnly: archivedOnlyParam === "true",
        viewerUserId: auth.user.userId,
        viewerRole: auth.user.role,
      });
      return strategySearchJson(data, Date.now() - start, { headers: { "Cache-Control": "no-store" } });
    }
    const limitParam = url.searchParams.get("limit");
    const offsetParam = url.searchParams.get("offset");
    const beforeCreatedAt = url.searchParams.get("beforeCreatedAt");
    const beforeJobId = url.searchParams.get("beforeJobId");
    if (Boolean(beforeCreatedAt) !== Boolean(beforeJobId)) {
      throw new StrategySearchApiError(
        "INVALID_REQUEST",
        "탐색 기록 페이지 기준이 올바르지 않습니다.",
        400,
      );
    }
    if (beforeCreatedAt && (!Number.isFinite(Date.parse(beforeCreatedAt)) || beforeCreatedAt.length > 64 || beforeJobId!.length > 256)) {
      throw new StrategySearchApiError(
        "INVALID_REQUEST",
        "탐색 기록 페이지 기준이 올바르지 않습니다.",
        400,
      );
    }
    const limit =
      limitParam != null && limitParam !== ""
        ? Number(limitParam)
        : undefined;
    const offset =
      offsetParam != null && offsetParam !== ""
        ? Number(offsetParam)
        : undefined;
    const includeArchived = url.searchParams.get("includeArchived") === "true";
    const archivedOnly = url.searchParams.get("archivedOnly") === "true";
    const data = listStrategySearchJobsApi({
      limit,
      offset,
      beforeCreatedAt,
      beforeJobId,
      includeArchived,
      archivedOnly,
      viewerUserId: auth.user.userId,
      viewerRole: auth.user.role,
    });
    return strategySearchJson(data, Date.now() - start);
  } catch (err) {
    if (err instanceof ReadOnlyArrayPageError) {
      return strategySearchError(
        new StrategySearchApiError("INVALID_REQUEST", err.message, err.status),
        Date.now() - start,
      );
    }
    return strategySearchError(err, Date.now() - start);
  }
}

/** POST /api/rextora/strategy-search — create job */
export async function POST(request: Request) {
  const auth = requirePermission(request, "research:run");
  if (!auth.ok) return auth.response;
  const start = Date.now();
  try {
    const idempotencyKey = request.headers.get("Idempotency-Key")?.trim() ?? "";
    if (!idempotencyKey) {
      throw new StrategySearchApiError(
        "INVALID_REQUEST",
        "탐색 생성 요청 키가 필요합니다. 다시 시도해 주세요.",
        400,
      );
    }
    const body = await request.json().catch(() => null);
    let paperResearchBasis = null;
    let backtestResearchBasis = null;
    let strategyResearchBasis = null;
    try {
      paperResearchBasis = resolvePaperResearchBasisForCreate(body, auth.user);
      backtestResearchBasis = resolveBacktestResearchBasisForCreate(body, auth.user);
      strategyResearchBasis = resolveStrategyResearchBasisForCreate(body, auth.user);
    } catch (error) {
      if (error instanceof PaperResearchBasisError) {
        throw new StrategySearchApiError("INVALID_REQUEST", error.message, error.httpStatus);
      }
      if (error instanceof BacktestResearchBasisError) {
        throw new StrategySearchApiError("INVALID_REQUEST", error.message, error.httpStatus);
      }
      if (error instanceof StrategyResearchBasisError) {
        throw new StrategySearchApiError("INVALID_REQUEST", error.message, error.httpStatus);
      }
      throw error;
    }
    const researchObjectiveKo = body && typeof body === "object" && !Array.isArray(body) &&
      typeof body.researchObjectiveKo === "string"
      ? body.researchObjectiveKo
      : null;
    const data = createStrategySearchJobApi(body, {
      ownerUserId: auth.user.userId,
      ...(paperResearchBasis ? { paperResearchBasis } : {}),
      ...(backtestResearchBasis ? { backtestResearchBasis } : {}),
      ...(strategyResearchBasis ? { strategyResearchBasis } : {}),
      ...(researchObjectiveKo ? { researchObjectiveKo } : {}),
      idempotencyKey,
    });
    return strategySearchJson(data, Date.now() - start, { status: 201 });
  } catch (err) {
    return strategySearchError(err, Date.now() - start);
  }
}
