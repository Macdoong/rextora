import { NextResponse } from "next/server";
import { startExecution } from "@/src/lib/rextora/executionEngine";
import type { TradingMode } from "@/lib/types";
import { roleHasPermission } from "@/src/lib/rextora/auth/permissions";
import { permissionForBotStart } from "@/src/lib/rextora/auth/routePermissions";
import {
  forbiddenResponse,
  originRejectedResponse,
  requireAuthenticatedUser,
} from "@/src/lib/rextora/auth/requireUser";
import { isSameOriginMutation } from "@/src/lib/rextora/auth/requestSecurity";

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) return originRejectedResponse();
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => ({}));
  const requestedMode = body?.mode ?? "PAPER";
  if (requestedMode !== "PAPER" && requestedMode !== "LIVE") {
    return NextResponse.json({ ok: false, error: "지원하지 않는 실행 모드입니다." }, { status: 400 });
  }
  const mode = requestedMode as TradingMode;
  if (!roleHasPermission(auth.user.role, permissionForBotStart(mode))) {
    return forbiddenResponse();
  }

  const result = await startExecution(mode);
  if (mode === "LIVE" && !result.ok) {
    return NextResponse.json(result, { status: 403 });
  }
  return NextResponse.json(result);
}
