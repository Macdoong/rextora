import { NextResponse } from "next/server";
import { denyUnlessPermitted } from "@/src/lib/rextora/auth/requireUser";

export async function POST(request: Request) {
  const denied = await denyUnlessPermitted(request, "backtest:run");
  if (denied) return denied;
  return NextResponse.json({
    ok: false,
    error: "백테스트는 전용 백테스트 실행 경로를 사용해야 합니다.",
  }, { status: 400 });
}
