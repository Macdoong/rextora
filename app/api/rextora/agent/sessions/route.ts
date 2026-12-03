/** GET /api/rextora/agent/sessions — list the authenticated user's Agent conversations. */

import { NextResponse } from "next/server";
import { listOwnedAgentSessionsPage } from "@/src/lib/rextora/agent/v2/session/sessionPersistence";
import {
  denyUnlessAuthenticated,
  requireAuthenticatedUser,
} from "@/src/lib/rextora/auth/requireUser";

const SESSION_RECOVERY_ERRORS = new Set([
  "AGENT_SESSION_INCONSISTENT_SNAPSHOT",
  "AGENT_SESSION_INCONSISTENT_TURNS",
]);

export async function GET(req: Request) {
  const denied = await denyUnlessAuthenticated(req);
  if (denied) return denied;
  const auth = requireAuthenticatedUser(req);
  if (!auth.ok) return auth.response;

  const url = new URL(req.url);
  const rawLimit = url.searchParams.get("limit");
  const parsedLimit = rawLimit == null ? 30 : Number(rawLimit);
  const limit = Number.isFinite(parsedLimit)
    ? Math.max(1, Math.min(50, Math.floor(parsedLimit)))
    : 30;

  try {
    const page = listOwnedAgentSessionsPage(
      auth.user.userId,
      limit,
      url.searchParams.get("beforeSessionId"),
    );
    return NextResponse.json({
      ok: true,
      sessions: page.sessions,
      pagination: { hasMore: page.hasMore, nextCursor: page.nextCursor },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "AGENT_SESSION_LIST_CURSOR_NOT_FOUND") {
      return NextResponse.json({ ok: false, error: "SESSION_LIST_CURSOR_NOT_FOUND" }, { status: 400 });
    }
    if (error instanceof Error && SESSION_RECOVERY_ERRORS.has(error.message)) {
      return NextResponse.json({ ok: false, error: "SESSION_RECOVERY_REQUIRED" }, { status: 409 });
    }
    return NextResponse.json(
      { ok: false, error: "SESSION_LIST_FAILED" },
      { status: 500 },
    );
  }
}
