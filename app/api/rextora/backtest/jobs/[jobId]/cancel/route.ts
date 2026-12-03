import { NextResponse } from "next/server";
import { requirePermission } from "@/src/lib/rextora/auth/requireUser";
import { requestBacktestJobCancellation } from "@/src/lib/rextora/backtest/backtestExecutionJobRunner";
import { BacktestExecutionJobError } from "@/src/lib/rextora/backtest/backtestExecutionJobStore";

type Context = { params: Promise<{ jobId: string }> };

/** Cancel only the authenticated owner's queued/running Backtest job. */
export async function POST(request: Request, context: Context) {
  const auth = requirePermission(request, "backtest:run");
  if (!auth.ok) return auth.response;
  const { jobId } = await context.params;
  try {
    const job = requestBacktestJobCancellation(jobId, auth.user.userId);
    return NextResponse.json({
      ok: true,
      data: { id: job.id, status: job.status, errorCode: job.errorCode },
    }, { status: job.status === "cancel_requested" ? 202 : 200 });
  } catch (error) {
    const code = error instanceof BacktestExecutionJobError ? error.code : "BACKTEST_CANCELLATION_FAILED";
    const status = code === "NOT_FOUND" ? 404 : code === "CANCELLATION_TOO_LATE" ? 409 : 400;
    return NextResponse.json({
      ok: false,
      error: error instanceof Error ? error.message : "백테스트 취소 요청을 처리하지 못했습니다.",
      code,
    }, { status });
  }
}
