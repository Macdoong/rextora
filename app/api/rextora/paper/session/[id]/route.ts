import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { requireAuthenticatedUser, requirePermission } from "@/src/lib/rextora/auth/requireUser";
import { admitAndTrackExecution, trackMaintenanceSafeWork } from "@/src/lib/rextora/runtimeMaintenanceGate";
import {
  PaperSessionError,
  approveAndStartPaperSession,
  getPaperSessionById,
  projectPaperBacktestBaselineCustomerView,
  projectPaperSessionApiView,
  pausePaperSessionService,
  resumePaperSessionService,
  stopPaperSessionService,
} from "@/src/lib/rextora/paper/paperSessionService";
import { getPaperMonitoringAlertHistory } from "@/src/lib/rextora/paper/paperMonitoringAlertStore";
import { canMutateOwnedResource } from "@/src/lib/rextora/auth/searchResourceAccess";
import {
  discardDefinitelyRejectedPaperActivity,
  preparePaperOperatorActivityOutbox,
  recordPaperOperatorActivityResult,
} from "@/src/lib/rextora/paper/paperOperatorActivityRecovery";

type Params = { params: Promise<{ id: string }> };

export async function GET(_request: Request, ctx: Params) {
  const auth = requireAuthenticatedUser(_request);
  if (!auth.ok) return auth.response;

  const start = Date.now();
  try {
    const { id } = await ctx.params;
    const session = getPaperSessionById(id, { actor: auth.user });
    if (!session) {
      return apiErrorResponse("session not found", Date.now() - start, 404);
    }
    let monitoringAlerts: {
      status: "available" | "unavailable";
      events: ReturnType<typeof getPaperMonitoringAlertHistory>;
    } = { status: "available", events: [] };
    if (session.ownerUserId && (session.backtestRunId ?? session.backtestResultId)) {
      try {
        monitoringAlerts.events = getPaperMonitoringAlertHistory(session);
      } catch {
        monitoringAlerts = { status: "unavailable", events: [] };
      }
    }
    return apiJsonResponse(
      {
        session: projectPaperSessionApiView(session),
        monitoringAlerts,
        backtestBaseline: projectPaperBacktestBaselineCustomerView({
          session,
          actor: auth.user,
        }),
      },
      { source: "paper-session", cached: false, durationMs: Date.now() - start },
    );
  } catch (error) {
    if (error instanceof PaperSessionError && error.code === "CORRUPT_SESSION") {
      return apiErrorResponse(error.message, Date.now() - start, 422);
    }
    return apiErrorResponse(
      error instanceof Error ? error.message : "paper session get failed",
      Date.now() - start,
    );
  }
}

export async function POST(request: Request, ctx: Params) {
  const auth = requirePermission(request, "paper:operate");
  if (!auth.ok) return auth.response;
  const access = { actor: auth.user };
  const start = Date.now();
  let activityOutbox: ReturnType<typeof preparePaperOperatorActivityOutbox> = null;
  try {
    const { id } = await ctx.params;
    const body = (await request.json().catch(() => null)) as {
      action?: string;
      strategyId?: string;
      idempotencyKey?: string;
      stopReason?: string;
      agentSessionId?: string;
    } | null;
    const action = body?.action;

    if (
      action !== "pause" &&
      action !== "resume" &&
      action !== "stop" &&
      action !== "approve"
    ) {
      return apiErrorResponse(
        "action must be pause|resume|stop|approve",
        Date.now() - start,
        400,
      );
    }

    // Preserve the owner-scoped not-found contract before reporting a missing
    // retry key; this is a read-only authorization check and performs no action.
    const currentSession = getPaperSessionById(id, access);
    if (!currentSession || !canMutateOwnedResource(auth.user, currentSession)) {
      return apiErrorResponse("session not found", Date.now() - start, 404);
    }

    const idempotencyKey = body?.idempotencyKey?.trim() ||
      request.headers.get("Idempotency-Key")?.trim();
    if (!idempotencyKey) {
      throw new PaperSessionError(
        "Paper 상태 변경 요청에는 재시도 보호 idempotency key가 필요합니다.",
        "IDEMPOTENCY_KEY_REQUIRED",
      );
    }

    activityOutbox = preparePaperOperatorActivityOutbox({
      ownerUserId: auth.user.userId,
      agentSessionId: body?.agentSessionId,
      operation: action,
      idempotencyKey,
      strategyId: body?.strategyId,
      paperSessionId: id,
    });

    let finishWork: () => void;
    if (action === "resume" || action === "approve") {
      const admitted = admitAndTrackExecution(`paper-${action}`, id);
      if (!admitted.allowed) {
        discardDefinitelyRejectedPaperActivity(activityOutbox, admitted.code);
        return apiErrorResponse(admitted.message, Date.now() - start, 503);
      }
      finishWork = admitted.finish;
    } else {
      finishWork = trackMaintenanceSafeWork(`paper-${action}`, id).finish;
    }
    let session;
    try {
      session =
      action === "pause"
        ? await pausePaperSessionService({
            sessionId: id,
            strategyId: body?.strategyId,
            idempotencyKey,
          }, access)
        : action === "resume"
          ? await resumePaperSessionService({
              sessionId: id,
              strategyId: body?.strategyId,
              idempotencyKey,
            }, access)
          : action === "approve"
            ? await approveAndStartPaperSession({
                sessionId: id,
                strategyId: body?.strategyId,
                idempotencyKey,
              }, access)
            : await stopPaperSessionService({
                sessionId: id,
                strategyId: body?.strategyId,
                stopReason: body?.stopReason,
                idempotencyKey,
              }, access);
    } finally {
      finishWork();
    }

    const activityEventStatus = recordPaperOperatorActivityResult({
      outboxRecord: activityOutbox,
      agentSessionId: body?.agentSessionId,
      ownerUserId: auth.user.userId,
      paperSession: session,
      strategyId: session.strategyId,
      operation: action,
      idempotencyKey,
    });

    return apiJsonResponse(
      { session: projectPaperSessionApiView(session), action, activityEventStatus: activityEventStatus === "failed" ? "pending" : activityEventStatus },
      { source: "paper-session", cached: false, durationMs: Date.now() - start },
    );
  } catch (error) {
    if (error instanceof PaperSessionError) {
      discardDefinitelyRejectedPaperActivity(activityOutbox, error.code);
      const status =
        error.code === "NOT_FOUND"
          ? 404
          : error.code === "INVALID_STATE" ||
              error.code === "DUPLICATE_START" ||
              error.code === "DUPLICATE_PAUSE" ||
              error.code === "IDEMPOTENCY_KEY_CONFLICT" ||
              error.code === "IDEMPOTENCY_OUTCOME_UNKNOWN" ||
              error.code === "WRONG_STRATEGY" ||
              error.code === "WRONG_SESSION"
            ? 409
            : error.code === "CORRUPT_SESSION"
              ? 422
              : 400;
      return apiErrorResponse(error.message, Date.now() - start, status);
    }
    return apiErrorResponse(
      error instanceof Error ? error.message : "paper session action failed",
      Date.now() - start,
    );
  }
}
