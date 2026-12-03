import { NextResponse } from "next/server";
import { readAgentEventPage } from "@/src/lib/rextora/agent/v2/events/eventStore";
import { resolveOwnedAgentSessionId } from "@/src/lib/rextora/agent/v2/session/sessionPersistence";
import {
  denyUnlessAuthenticated,
  requireAuthenticatedUser,
} from "@/src/lib/rextora/auth/requireUser";
import { reconcilePaperOperatorActivityOutbox } from "@/src/lib/rextora/paper/paperOperatorActivityRecovery";

export const runtime = "nodejs";

const MAX_CURSOR_LENGTH = 256;
const MAX_PAGE_SIZE = 200;
const SAFE_STATUSES = new Set([
  "queued", "running", "paused", "interrupted", "completed", "failed", "cancelled",
  "pending_approval", "ready", "active", "risk_halted", "stopped",
]);

function customerEvent(event: ReturnType<typeof readAgentEventPage>["events"][number]) {
  const status = event.payload.status;
  const progress = event.payload.progress;
  return {
    eventId: event.eventId,
    type: event.type,
    occurredAt: event.at,
    ...(typeof status === "string" && SAFE_STATUSES.has(status) ? { status } : {}),
    ...(typeof progress === "number" && Number.isSafeInteger(progress) && progress >= 0
      ? { progress } : {}),
  };
}

export async function GET(req: Request) {
  const denied = await denyUnlessAuthenticated(req);
  if (denied) return denied;
  const auth = requireAuthenticatedUser(req);
  if (!auth.ok) return auth.response;

  try {
    const url = new URL(req.url);
    const requestedSessionId = url.searchParams.get("sessionId")?.trim() ?? "";
    if (!requestedSessionId) {
      return NextResponse.json({ ok: false, error: "SESSION_ID_REQUIRED" }, { status: 400 });
    }
    const cursor = url.searchParams.get("afterEventId");
    if (cursor !== null && (!cursor.trim() || cursor.length > MAX_CURSOR_LENGTH)) {
      return NextResponse.json({ ok: false, error: "EVENT_CURSOR_INVALID" }, { status: 400 });
    }
    const rawLimit = url.searchParams.get("limit");
    const limit = rawLimit === null ? 100 : /^\d{1,3}$/.test(rawLimit) ? Number(rawLimit) : NaN;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
      return NextResponse.json({ ok: false, error: "EVENT_PAGE_LIMIT_INVALID" }, { status: 400 });
    }

    const ownerSessionId = resolveOwnedAgentSessionId(requestedSessionId, auth.user.userId);
    let activityRecoveryComplete = true;
    try {
      const recovery = reconcilePaperOperatorActivityOutbox(
        { ownerUserId: auth.user.userId, agentSessionId: ownerSessionId },
        { actor: auth.user },
      );
      activityRecoveryComplete = recovery.stillPending === 0;
    } catch {
      activityRecoveryComplete = false;
    }
    const page = readAgentEventPage(ownerSessionId, { afterEventId: cursor, limit });
    if (!page.cursorFound) {
      return NextResponse.json({
        ok: false,
        error: "EVENT_CURSOR_EXPIRED",
        resetRequired: true,
        integrity: page.integrity,
      }, { status: 409 });
    }

    return NextResponse.json({
      ok: true,
      data: {
        events: page.events.map(customerEvent),
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
        olderAvailable: page.olderAvailable,
        integrity: {
          ...page.integrity,
          status: page.integrity.status === "complete" && activityRecoveryComplete
            ? "complete"
            : "partial",
        },
      },
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const code = error instanceof Error ? error.message : "AGENT_EVENT_READ_FAILED";
    const status = code === "INVALID_SESSION_ID" ? 400 : 500;
    return NextResponse.json({ ok: false, error: status === 400 ? code : "AGENT_EVENT_READ_FAILED" }, { status });
  }
}
