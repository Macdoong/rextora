import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { getLearningLogViewModel, getOperatorLearningLogs } from "@/src/lib/rextora/learningLogger";
import { denyUnlessAuthenticated } from "@/src/lib/rextora/auth/requireUser";

export async function GET(request: Request) {
  const denied = await denyUnlessAuthenticated(request);
  if (denied) return denied;

  const start = Date.now();
  const { searchParams } = new URL(request.url);
  const limit = Math.min(200, Math.max(1, Number(searchParams.get("limit") ?? 50)));
  const offset = Math.max(0, Number(searchParams.get("offset") ?? 0));

  try {
    const view = getLearningLogViewModel();
    if (!view.recordsAvailable) return apiErrorResponse("저장된 학습 기록을 확인할 수 없습니다.", Date.now() - start, 503);
    const allLogs = getOperatorLearningLogs(undefined, view.logs);
    const logs = allLogs.slice(offset, offset + limit);
    return apiJsonResponse(
      {
        logs,
        summary: { total: allLogs.length, recentCount: Math.min(allLogs.length, 5), lastUpdated: allLogs[0]?.time ?? null },
        coinWinRates: view.coinRates,
        signalWinRates: view.signalRates,
        pagination: { limit, offset, total: allLogs.length, hasMore: offset + limit < allLogs.length }
      },
      {
        source: "learning-log",
        cached: true,
        durationMs: Date.now() - start,
        updatedAt: logs[0]?.time ?? null
      }
    );
  } catch (error) {
    return apiErrorResponse(error instanceof Error ? error.message : "learning fetch failed", Date.now() - start);
  }
}
