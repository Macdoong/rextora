import { NextResponse } from "next/server";
import { restartPaperBotGuarded } from "@/src/lib/rextora/paper/paperSessionService";
import { denyUnlessPermitted } from "@/src/lib/rextora/auth/requireUser";
import { admitAndTrackExecution } from "@/src/lib/rextora/runtimeMaintenanceGate";

/**
 * Legacy bot restart — gated by authoritative active Paper session.
 * Commercial Paper UI must use /api/rextora/paper/session lifecycle instead.
 */
export async function POST(request: Request) {
  const denied = await denyUnlessPermitted(request, "paper:operate");
  if (denied) return denied;
  const admitted = admitAndTrackExecution("api-bot-restart", "restart");
  if (!admitted.allowed) return NextResponse.json({ ok: false, code: admitted.code, message: admitted.message }, { status: 503 });
  try {
  const body = (await request.json().catch(() => ({}))) as {
    strategyId?: string | null;
  };
  const result = await restartPaperBotGuarded({
    strategyId: body.strategyId ?? null,
  });
  const status = result.ok ? 200 : 403;
  return NextResponse.json(result, { status });
  } finally {
    admitted.finish();
  }
}
