import { NextResponse } from "next/server";
import { stopExecution } from "@/src/lib/rextora/executionEngine";
import type { TradingMode } from "@/lib/types";
import { denyUnlessPermitted } from "@/src/lib/rextora/auth/requireUser";

export async function POST(request: Request) {
  const denied = await denyUnlessPermitted(request, "live:emergency_stop");
  if (denied) return denied;
  const body = await request.json().catch(() => ({}));
  const requestedMode = body.mode ?? "PAPER";
  if (requestedMode !== "PAPER" && requestedMode !== "LIVE") {
    return NextResponse.json(
      { ok: false, error: "지원하지 않는 실행 모드입니다." },
      { status: 400 },
    );
  }
  const mode = requestedMode as TradingMode;
  return NextResponse.json(await stopExecution(mode));
}
