/**
 * POST /api/rextora/agent/session/reset
 * Clears and recreates an empty session — no execution.
 */

import { NextResponse } from "next/server";
import { resetAgentSession } from "@/src/lib/rextora/agent/v2/session/sessionStore";
import { resolveOwnedAgentSessionId } from "@/src/lib/rextora/agent/v2/session/sessionPersistence";
import {
  denyUnlessPermitted,
  requireAuthenticatedUser,
} from "@/src/lib/rextora/auth/requireUser";

export async function POST(req: Request) {
  const denied = await denyUnlessPermitted(req, "agent:operate");
  if (denied) return denied;
  const auth = requireAuthenticatedUser(req);
  if (!auth.ok) return auth.response;
  try {
    const body = (await req.json()) as { sessionId?: string };
    if (!body?.sessionId) {
      return NextResponse.json(
        { ok: false, error: "sessionId required" },
        { status: 400 },
      );
    }
    const id = resolveOwnedAgentSessionId(body.sessionId, auth.user.userId);
    const session = resetAgentSession(id);
    return NextResponse.json({ ok: true, session });
  } catch (err) {
    const message = err instanceof Error ? err.message : "SESSION_RESET_FAILED";
    const status = message === "INVALID_SESSION_ID" ? 400 : 500;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}
