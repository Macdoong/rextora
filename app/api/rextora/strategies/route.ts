import { NextResponse } from "next/server";
import {
  copyStrategyIdempotently,
  createStrategy,
  createStrategyIdempotently,
  StrategyCreateIdempotencyConflictError,
  StrategyCreateIdempotencyOutcomeUnknownError,
  StrategySaveConflictError,
  StrategyWriteOutcomeUnknownError,
  computeStrategyRevision,
  ensureStrategyStore,
  getStrategyById,
  listStrategies,
  listStrategiesReadOnlyPage,
  registerLiveCandidate,
  regenerateStrategyAutoName,
  restoreCloneFromSource,
  saveStrategy,
  setStrategyLibraryArchived,
  setLiveActiveStrategy,
  updateStrategyDisplayMeta,
  validateStrategyById
} from "@/src/lib/rextora/strategy/strategyStore";
import {
  deleteStrategyWithSafety,
  detachResearchProvenance,
  previewStrategyDeletion,
  StrategyDeletionAuditOutcomeError,
  StrategyDeletionNotFoundError,
  StrategyDeletionRequestConflictError,
  StrategyProvenanceDetachAuditOutcomeError,
} from "@/src/lib/rextora/strategySearch/strategyDeletionSafety";
import { isTestStrategy, listProductionStrategies } from "@/src/lib/rextora/strategy/strategyMetadata";
import { ReadOnlyArrayPageError } from "@/src/lib/rextora/storage/readOnlyJsonArrayPage";
import type { SafeV44Params, StoredStrategy, StrategyTimeframe } from "@/src/lib/rextora/strategy/strategyTypes";
import { emptyGroup, type CanonicalStrategyDefinition } from "@/src/lib/rextora/strategy/definition/types";
import { getSafeParamCatalog } from "@/src/lib/rextora/strategy/definition/safeParamCatalog";
import { StrategyValidationError } from "@/src/lib/rextora/strategy/definition/validator";
import { defaultDefinition } from "@/src/lib/rextora/strategy/definition/validator";
import { PaperSessionError } from "@/src/lib/rextora/paper/paperSessionStore";
import { preparePaperFromResults } from "@/src/lib/rextora/paper/paperSessionService";
import { roleHasPermission } from "@/src/lib/rextora/auth/permissions";
import { permissionForStrategyAction } from "@/src/lib/rextora/auth/routePermissions";
import {
  forbiddenResponse,
  originRejectedResponse,
  requireAuthenticatedUser,
  requireAuthenticatedUserReadOnly,
} from "@/src/lib/rextora/auth/requireUser";
import { isSameOriginMutation } from "@/src/lib/rextora/auth/requestSecurity";
import {
  canReadStoredStrategy,
  canWriteStoredStrategy,
} from "@/src/lib/rextora/auth/searchResourceAccess";
import { resolveServerCanonicalBacktestProfile } from "@/src/lib/rextora/backtest/canonicalBacktestProfileServer";

function koreanError(error: unknown): string {
  if (error instanceof StrategyValidationError) return error.message;
  if (error instanceof PaperSessionError) return error.message;
  if (error instanceof Error) {
    if (error.message.includes("잠긴") || error.message.includes("원본")) return error.message;
    if (error.message.includes("id required")) return "전략 고유번호가 필요합니다.";
    if (error.message.includes("unknown action")) return "알 수 없는 요청입니다.";
    return error.message;
  }
  return "요청을 처리할 수 없습니다.";
}

function withStrategyRevision<T extends StoredStrategy>(strategy: T): T & { strategyRevision: string } {
  return { ...strategy, strategyRevision: computeStrategyRevision(strategy) };
}

function withReadOnlyCanonicalProfile<T extends StoredStrategy>(strategy: T) {
  const base = withStrategyRevision(strategy);
  const canonicalBacktestProfile = resolveServerCanonicalBacktestProfile(strategy);
  return canonicalBacktestProfile ? { ...base, canonicalBacktestProfile } : base;
}

function requireExpectedStrategyRevision(value: string | undefined): string {
  const revision = value?.trim();
  if (!revision || !/^[a-f0-9]{64}$/.test(revision)) {
    throw new StrategyValidationError("저장 기준 전략 버전이 없습니다. 최신 전략을 다시 불러오세요.");
  }
  return revision;
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const hasReadOnlyPage = searchParams.has("readOnlyPage");
  const auth = hasReadOnlyPage
    ? requireAuthenticatedUserReadOnly(request)
    : requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;

  const readOnlyPage = searchParams.get("readOnlyPage");
  if (readOnlyPage !== null) {
    if (readOnlyPage !== "1" || searchParams.getAll("readOnlyPage").length !== 1) {
      return NextResponse.json({ ok: false, error: "읽기 전용 페이지 옵션이 올바르지 않습니다." }, { status: 400 });
    }
    const allowed = new Set(["readOnlyPage", "limit", "cursor"]);
    const limitValue = searchParams.get("limit");
    const limit = limitValue == null ? 40 : Number(limitValue);
    const cursor = searchParams.get("cursor");
    if (
      [...searchParams.keys()].some((key) => !allowed.has(key)) ||
      !Number.isInteger(limit) || limit < 1 || limit > 40 ||
      (cursor != null && (!cursor || cursor.length > 2048))
    ) {
      return NextResponse.json({ ok: false, error: "전략 페이지 요청 값이 올바르지 않습니다." }, { status: 400 });
    }
    try {
      const page = listStrategiesReadOnlyPage({ maxIndexRows: limit, cursor });
      const items = page.items
        .filter((strategy) => !isTestStrategy(strategy) && canReadStoredStrategy(auth.user, strategy))
        .map(withStrategyRevision);
      return NextResponse.json({
        ok: true,
        data: { items, nextCursor: page.nextCursor, scanned: page.scanned },
      }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      if (error instanceof ReadOnlyArrayPageError) {
        return NextResponse.json({ ok: false, error: error.message }, { status: error.status });
      }
      return NextResponse.json(
        { ok: false, error: koreanError(error) },
        { status: error instanceof StrategyValidationError ? 409 : 500 },
      );
    }
  }

  try {
    ensureStrategyStore();
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: koreanError(error) },
      { status: 500 },
    );
  }
  const id = searchParams.get("id");
  const catalog = searchParams.get("catalog");
  const includeTest = searchParams.get("includeTest") === "1";
  if (catalog === "safe_params") {
    return NextResponse.json({ ok: true, data: getSafeParamCatalog() });
  }
  if (id) {
    try {
      const strategy = getStrategyById(id);
      if (!strategy || !canReadStoredStrategy(auth.user, strategy)) {
        return NextResponse.json({ ok: false, error: "전략을 찾을 수 없습니다." }, { status: 404 });
      }
      return NextResponse.json({ ok: true, data: withReadOnlyCanonicalProfile(strategy) });
    } catch (error) {
      return NextResponse.json({ ok: false, error: koreanError(error) }, { status: 400 });
    }
  }
  const data = (includeTest ? listStrategies() : listProductionStrategies()).filter(
    (strategy) => canReadStoredStrategy(auth.user, strategy),
  );
  return NextResponse.json({ ok: true, data: data.map(withReadOnlyCanonicalProfile) });
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) return originRejectedResponse();
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const body = (await request.json()) as {
    action: string;
    id?: string;
    expectedStrategyRevision?: string;
    name?: string;
    description?: string;
    params?: SafeV44Params;
    patch?: Partial<{
      name: string;
      description: string;
      displayAlias: string | null;
      displayName: string | null;
      timeframe: StrategyTimeframe;
      params: SafeV44Params;
      definition: CanonicalStrategyDefinition;
      strategyType: "safe_params" | "condition_builder";
    }>;
    displayAlias?: string | null;
    displayName?: string | null;
    definition?: CanonicalStrategyDefinition;
    strategyType?: "safe_params" | "condition_builder";
    timeframe?: StrategyTimeframe;
    detachRefsFirst?: boolean;
    includeRelatedRecords?: boolean;
    idempotencyKey?: string;
    backtestRunId?: string | null;
    backtestResultId?: string | null;
    symbol?: string | null;
    sourceResearchJobId?: string | null;
    sourceTrialIteration?: number | null;
  };

  if (!roleHasPermission(auth.user.role, permissionForStrategyAction(body.action))) {
    return forbiddenResponse();
  }

  const hidden = NextResponse.json({ ok: false, error: "전략을 찾을 수 없습니다." }, { status: 404 });
  const assertReadable = (id: string) => {
    const current = getStrategyById(id);
    if (!current || !canReadStoredStrategy(auth.user, current)) return hidden;
    return null;
  };
  const assertWritable = (id: string) => {
    const current = getStrategyById(id);
    if (!current || !canWriteStoredStrategy(auth.user, current)) return hidden;
    return null;
  };

  try {
    switch (body.action) {
      case "create": {
        const def =
          body.definition ??
          (body.strategyType === "condition_builder"
            ? defaultDefinition({
                strategyId: "pending",
                strategyName: body.name ?? "새 전략",
                strategyType: "condition_builder",
                timeframe: body.timeframe ?? "15m",
                entryConditions: {
                  long: { ...emptyGroup("AND"), id: "grp_default_long_entry" },
                  short: { ...emptyGroup("AND"), id: "grp_default_short_entry" },
                },
                exitConditions: {
                  long: { ...emptyGroup("OR"), id: "grp_default_long_exit" },
                  short: { ...emptyGroup("OR"), id: "grp_default_short_exit" },
                },
              })
            : undefined);
        const createInput = {
          ownerUserId: auth.user.userId,
          name: body.name ?? "새 전략",
          description: body.description,
          params: body.params,
          strategyType: body.strategyType ?? "condition_builder",
          timeframe: body.timeframe,
          definition: def,
        } as const;
        const idempotencyKey = request.headers.get("Idempotency-Key");
        const createRequestFingerprint = {
          name: body.name ?? "새 전략",
          description: body.description,
          params: body.params,
          strategyType: body.strategyType ?? "condition_builder",
          timeframe: body.timeframe,
          definition: body.definition ?? null,
        };
        const created = idempotencyKey
          ? createStrategyIdempotently(createInput, idempotencyKey, createRequestFingerprint)
          : createStrategy(createInput);
        return NextResponse.json({
          ok: true,
          data: withStrategyRevision(created),
        });
      }
      case "copy":
      case "clone": {
        if (!body.id) throw new StrategyValidationError("전략 고유번호가 필요합니다.");
        const idempotencyKey = request.headers.get("Idempotency-Key")?.trim();
        if (!idempotencyKey) throw new StrategyValidationError("전략 복사 요청에는 재시도 보호 키가 필요합니다.");
        const blocked = assertReadable(body.id);
        if (blocked) return blocked;
        return NextResponse.json({
          ok: true,
          data: withStrategyRevision(copyStrategyIdempotently(body.id, body.name, auth.user.userId, idempotencyKey)),
        });
      }
      case "save": {
        if (!body.id) throw new StrategyValidationError("전략 고유번호가 필요합니다.");
        const blocked = assertWritable(body.id);
        if (blocked) return blocked;
        const expectedStrategyRevision = body.expectedStrategyRevision?.trim();
        if (!expectedStrategyRevision || !/^[a-f0-9]{64}$/.test(expectedStrategyRevision)) {
          throw new StrategyValidationError("저장 기준 전략 버전이 없습니다. 최신 전략을 다시 불러오세요.");
        }
        return NextResponse.json({
          ok: true,
          data: withStrategyRevision(saveStrategy(
            body.id,
            body.patch ?? { params: body.params, definition: body.definition },
            expectedStrategyRevision,
          ))
        });
      }
      case "library_archive":
      case "library_restore": {
        if (!body.id) throw new StrategyValidationError("전략 고유번호가 필요합니다.");
        const blockedArchive = assertWritable(body.id);
        if (blockedArchive) return blockedArchive;
        const archived = body.action === "library_archive";
        return NextResponse.json({
          ok: true,
          data: setStrategyLibraryArchived(body.id, archived),
        });
      }
      case "rename_display": {
        if (!body.id) throw new StrategyValidationError("전략 고유번호가 필요합니다.");
        const blocked = assertWritable(body.id);
        if (blocked) return blocked;
        const expectedStrategyRevision = requireExpectedStrategyRevision(body.expectedStrategyRevision);
        return NextResponse.json({
          ok: true,
          data: updateStrategyDisplayMeta(body.id, {
            displayAlias:
              body.displayAlias !== undefined
                ? body.displayAlias
                : body.patch?.displayAlias,
            displayName:
              body.displayName !== undefined
                ? body.displayName
                : body.patch?.displayName,
            description: body.description ?? body.patch?.description,
            name: body.name ?? body.patch?.name,
          }, expectedStrategyRevision),
        });
      }
      case "restore_alias": {
        if (!body.id) throw new StrategyValidationError("전략 고유번호가 필요합니다.");
        const blocked = assertWritable(body.id);
        if (blocked) return blocked;
        const expectedStrategyRevision = requireExpectedStrategyRevision(body.expectedStrategyRevision);
        return NextResponse.json({
          ok: true,
          data: updateStrategyDisplayMeta(body.id, { displayAlias: null }, expectedStrategyRevision),
        });
      }
      case "regenerate_auto_name": {
        if (!body.id) throw new StrategyValidationError("전략 고유번호가 필요합니다.");
        const blocked = assertWritable(body.id);
        if (blocked) return blocked;
        return NextResponse.json({
          ok: true,
          // Deliberately preserve editable displayName; regenerate alias only.
          data: regenerateStrategyAutoName(body.id),
        });
      }
      case "delete":
        if (!body.id) throw new StrategyValidationError("전략 고유번호가 필요합니다.");
        deleteStrategyWithSafety(body.id, {
          detachRefsFirst: body.detachRefsFirst === true,
          includeRelatedRecords: body.includeRelatedRecords === true,
          actor: auth.user,
          idempotencyKey: body.idempotencyKey?.trim() || request.headers.get("Idempotency-Key")?.trim(),
        });
        return NextResponse.json({ ok: true });
      case "deletion_impact":
        if (!body.id) throw new StrategyValidationError("전략 고유번호가 필요합니다.");
        {
          const blocked = assertReadable(body.id);
          if (blocked) return blocked;
        }
        return NextResponse.json({
          ok: true,
          data: previewStrategyDeletion(body.id),
        });
      case "detach_research_provenance":
        if (!body.id) throw new StrategyValidationError("전략 고유번호가 필요합니다.");
        {
          const blocked = assertWritable(body.id);
          if (blocked) return blocked;
        }
        return NextResponse.json({
          ok: true,
          data: detachResearchProvenance(body.id),
        });
      case "apply_paper":
        if (!body.id) throw new StrategyValidationError("전략 고유번호가 필요합니다.");
        {
          const idempotencyKey = body.idempotencyKey?.trim() || request.headers.get("Idempotency-Key")?.trim();
          if (!idempotencyKey) {
            throw new StrategyValidationError("Paper 준비 요청에는 재시도 보호 키가 필요합니다.");
          }
          body.idempotencyKey = idempotencyKey;
        }
        {
          const blocked = assertWritable(body.id);
          if (blocked) return blocked;
        }
        return NextResponse.json({
          ok: true,
          data: preparePaperFromResults({
            strategyId: body.id,
            idempotencyKey: body.idempotencyKey,
            backtestRunId: body.backtestRunId ?? body.backtestResultId ?? null,
            backtestResultId: body.backtestResultId ?? body.backtestRunId ?? null,
            symbol: body.symbol ?? null,
            timeframe: body.timeframe ?? null,
            sourceResearchJobId: body.sourceResearchJobId ?? null,
            sourceTrialIteration: body.sourceTrialIteration ?? null,
          }, { actor: auth.user }),
        });
      case "mark_live_candidate":
        if (!body.id) throw new StrategyValidationError("전략 고유번호가 필요합니다.");
        {
          const blocked = assertWritable(body.id);
          if (blocked) return blocked;
        }
        return NextResponse.json({ ok: true, data: registerLiveCandidate(body.id) });
      case "apply_live":
        if (!body.id) throw new StrategyValidationError("전략 고유번호가 필요합니다.");
        {
          const blocked = assertWritable(body.id);
          if (blocked) return blocked;
        }
        return NextResponse.json({ ok: true, data: setLiveActiveStrategy(body.id) });
      case "validate":
        if (!body.id) throw new StrategyValidationError("전략 고유번호가 필요합니다.");
        {
          const blocked = assertReadable(body.id);
          if (blocked) return blocked;
        }
        return NextResponse.json({ ok: true, data: validateStrategyById(body.id) });
      case "restore":
        if (!body.id) throw new StrategyValidationError("전략 고유번호가 필요합니다.");
        {
          const blocked = assertWritable(body.id);
          if (blocked) return blocked;
        }
        return NextResponse.json({ ok: true, data: restoreCloneFromSource(body.id) });
      default:
        throw new StrategyValidationError("알 수 없는 요청입니다.");
    }
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: koreanError(error) },
      {
        status: error instanceof StrategyCreateIdempotencyConflictError
          ? 409
          : error instanceof StrategySaveConflictError
            ? 409
          : error instanceof StrategyCreateIdempotencyOutcomeUnknownError
            ? 503
            : error instanceof StrategyWriteOutcomeUnknownError
              ? 503
            : error instanceof StrategyDeletionRequestConflictError
              ? 409
            : error instanceof StrategyDeletionNotFoundError
              ? 404
            : error instanceof StrategyDeletionAuditOutcomeError ||
                error instanceof StrategyProvenanceDetachAuditOutcomeError
              ? 503
            : 400,
      },
    );
  }
}
