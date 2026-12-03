import {
  createStrategySearchJobApi,
  listStrategySearchJobsApi,
} from "@/src/lib/rextora/strategySearch/jobApiService";
import {
  requireAuthenticatedUser,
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

/** GET /api/rextora/strategy-search — list newest jobs (default limit 20) */
export async function GET(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;

  const start = Date.now();
  try {
    const url = new URL(request.url);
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
