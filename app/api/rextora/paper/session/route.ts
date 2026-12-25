import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { requireAuthenticatedUser, requirePermission } from "@/src/lib/rextora/auth/requireUser";
import { admitAndTrackExecution } from "@/src/lib/rextora/runtimeMaintenanceGate";
import {
  PaperSessionError,
  countUnverifiedLegacyPaperSessions,
  getActivePaperSessionService,
  listPaperSessionsService,
  projectPaperBacktestBaselineCustomerView,
  projectPaperSessionApiView,
  preparePaperSessionService,
  startPaperSessionFromStrategy,
} from "@/src/lib/rextora/paper/paperSessionService";
import { listPaperSessionIndexOwners } from "@/src/lib/rextora/paper/paperSessionStore";
import {
  PAPER_OWNERSHIP_UNVERIFIED_MESSAGE_KO,
  canActorAccessPaperSession,
} from "@/src/lib/rextora/paper/paperSessionOwnership";
import { isMaintenanceInspector } from "@/src/lib/rextora/auth/searchResourceAccess";
import { projectPaperStatus } from "@/src/lib/rextora/agent/v2/lifecycle/engineStatusReadModel";
import { getPaperMonitoringAlertHistory } from "@/src/lib/rextora/paper/paperMonitoringAlertStore";
import {
  discardDefinitelyRejectedPaperActivity,
  preparePaperOperatorActivityOutbox,
  recordPaperOperatorActivityResult,
} from "@/src/lib/rextora/paper/paperOperatorActivityRecovery";

export async function GET(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const access = { actor: auth.user };

  const start = Date.now();
  try {
    const withBaseline = (session: ReturnType<typeof getActivePaperSessionService>) =>
      session
        ? {
            ...projectPaperSessionApiView(session),
            backtestBaseline: projectPaperBacktestBaselineCustomerView({
              session,
              actor: auth.user,
            }),
          }
        : null;
    const { searchParams } = new URL(request.url);
    if (searchParams.get("recover") === "1") {
      const recoverAuth = requirePermission(request, "paper:operate");
      if (!recoverAuth.ok) return recoverAuth.response;
      const { recoverPaperSessionsAfterRestart } = await import(
        "@/src/lib/rextora/paper/paperSessionService"
      );
      const recovery = recoverPaperSessionsAfterRestart();
      const indexOwners = listPaperSessionIndexOwners();
      const visibleSessionIds = new Set(
        listPaperSessionsService(access).map((session) => session.id),
      );
      return apiJsonResponse(
        {
          recovery: {
            ...recovery,
            recovered: recovery.recovered.filter((session) =>
              canActorAccessPaperSession(auth.user, session, {
                indexOwnerUserId: indexOwners.get(session.id) ?? null,
              }),
            ).map(projectPaperSessionApiView),
            safePaused: recovery.safePaused.filter((id) =>
              visibleSessionIds.has(id),
            ),
            notes: recovery.notes.filter((note) =>
              [...visibleSessionIds].some((id) => note.includes(id)),
            ),
          },
          active: withBaseline(getActivePaperSessionService(access)),
        },
        { source: "paper-session", cached: false, durationMs: Date.now() - start },
      );
    }
    const onlyActive = searchParams.get("active") === "1";
    if (onlyActive) {
      const activeSession = getActivePaperSessionService(access);
      let monitoringAlerts: { status: "available" | "unavailable"; events: ReturnType<typeof getPaperMonitoringAlertHistory> } = {
        status: "available",
        events: [],
      };
      if (
        activeSession?.ownerUserId &&
        (activeSession.backtestRunId ?? activeSession.backtestResultId)
      ) {
        try {
          monitoringAlerts.events = getPaperMonitoringAlertHistory(activeSession);
        } catch {
          monitoringAlerts = { status: "unavailable", events: [] };
        }
      }
      return apiJsonResponse(
        {
          active: withBaseline(activeSession),
          monitoring: activeSession ? projectPaperStatus(activeSession, auth.user) : null,
          monitoringAlerts,
        },
        { source: "paper-session", cached: false, durationMs: Date.now() - start },
      );
    }
    const unverifiedLegacyCount = isMaintenanceInspector(auth.user)
      ? countUnverifiedLegacyPaperSessions()
      : 0;
    return apiJsonResponse(
      {
        sessions: listPaperSessionsService(access).map((session) => ({
          ...projectPaperSessionApiView(session),
          backtestBaseline: projectPaperBacktestBaselineCustomerView({
            session,
            actor: auth.user,
          }),
        })),
        active: withBaseline(getActivePaperSessionService(access)),
        ownershipSummary:
          unverifiedLegacyCount > 0
            ? {
                status: "ownership_unverified" as const,
                unverifiedRecordCount: unverifiedLegacyCount,
                messageKo: PAPER_OWNERSHIP_UNVERIFIED_MESSAGE_KO,
              }
            : {
                status: "verified" as const,
                unverifiedRecordCount: 0,
                messageKo: null,
              },
      },
      { source: "paper-session", cached: false, durationMs: Date.now() - start },
    );
  } catch (error) {
    return apiErrorResponse(
      error instanceof Error ? error.message : "paper session list failed",
      Date.now() - start,
    );
  }
}

/**
 * POST body:
 * - prepare (default when approve !== true): creates ready/pending_approval — no executor
 * - approve: true → prepare + start executor (explicit commercial start)
 * - action: "prepare" | "start" for clarity
 */
export async function POST(request: Request) {
  const auth = requirePermission(request, "paper:operate");
  if (!auth.ok) return auth.response;
  const access = { actor: auth.user };
  const start = Date.now();
  let activityOutbox: ReturnType<typeof preparePaperOperatorActivityOutbox> = null;
  try {
    const body = (await request.json().catch(() => null)) as {
      strategyId?: string;
      virtualBalance?: number;
      drawdownDeviationAlertThresholdPct?: number;
      backtestResultId?: string | null;
      backtestRunId?: string | null;
      linkedJobId?: string | null;
      sourceResearchJobId?: string | null;
      sourceTrialIteration?: number | null;
      symbol?: string | null;
      timeframe?: string | null;
      requireApproval?: boolean;
      approve?: boolean;
      action?: string;
      idempotencyKey?: string;
      agentSessionId?: string;
    } | null;

    if (!body?.strategyId) {
      return apiErrorResponse("strategyId required", Date.now() - start, 400);
    }

    const idempotencyKey = body.idempotencyKey?.trim() ||
      request.headers.get("Idempotency-Key")?.trim();
    if (!idempotencyKey) {
      throw new PaperSessionError(
        "Paper 요청에는 재시도 보호 idempotency key가 필요합니다.",
        "IDEMPOTENCY_KEY_REQUIRED",
      );
    }

    const wantStart =
      body.approve === true || body.action === "start" || body.action === "approve";
    const activityOperation = wantStart ? "start" : "prepare";
    activityOutbox = preparePaperOperatorActivityOutbox({
      ownerUserId: auth.user.userId,
      agentSessionId: body.agentSessionId,
      operation: activityOperation,
      idempotencyKey,
      strategyId: body.strategyId,
    });

    const prepareInput = {
      strategyId: body.strategyId,
      idempotencyKey,
      virtualBalance: body.virtualBalance,
      drawdownDeviationAlertThresholdPct: body.drawdownDeviationAlertThresholdPct,
      backtestRunId: body.backtestRunId ?? body.backtestResultId ?? null,
      sourceResearchJobId: body.sourceResearchJobId ?? body.linkedJobId ?? null,
      sourceTrialIteration: body.sourceTrialIteration ?? null,
      symbol: body.symbol,
      timeframe: body.timeframe,
      requireApproval: body.requireApproval === true,
    };

    const admitted = admitAndTrackExecution(wantStart ? "paper-start" : "paper-prepare", idempotencyKey);
    if (!admitted.allowed) {
      discardDefinitelyRejectedPaperActivity(activityOutbox, admitted.code);
      return apiErrorResponse(admitted.message, Date.now() - start, 503);
    }
    const session = await (async () => {
      try {
        return wantStart
          ? await startPaperSessionFromStrategy({ ...prepareInput, idempotencyKey }, access)
          : preparePaperSessionService(prepareInput, access);
      } finally {
        admitted.finish();
      }
    })();

    const activityEventStatus = recordPaperOperatorActivityResult({
      outboxRecord: activityOutbox,
      agentSessionId: body.agentSessionId,
      ownerUserId: auth.user.userId,
      paperSession: session,
      strategyId: session.strategyId,
      operation: activityOperation,
      idempotencyKey,
    });

    return apiJsonResponse(
      { session: projectPaperSessionApiView(session), activityEventStatus: activityEventStatus === "failed" ? "pending" : activityEventStatus },
      { source: "paper-session", cached: false, durationMs: Date.now() - start },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof PaperSessionError) {
      discardDefinitelyRejectedPaperActivity(activityOutbox, error.code);
      const status =
        error.code === "STRATEGY_NOT_FOUND"
          ? 404
          : error.code === "PAPER_SLOT_OWNED"
            ? 409
            : error.code === "IDEMPOTENCY_KEY_CONFLICT" ||
                error.code === "IDEMPOTENCY_OUTCOME_UNKNOWN"
              ? 409
            : error.code === "STRATEGY_ACCESS_DENIED"
              ? 404
          : error.code === "STRATEGY_REQUIRED"
            ? 400
            : error.code === "DUPLICATE_START"
              ? 409
              : 400;
      return apiErrorResponse(error.message, Date.now() - start, status);
    }
    return apiErrorResponse(
      error instanceof Error ? error.message : "paper session create failed",
      Date.now() - start,
    );
  }
}
