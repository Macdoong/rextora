import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { requireSearchJobAccess } from "@/src/lib/rextora/auth/requireSearchJobAccess";
import { denyUnlessPermitted } from "@/src/lib/rextora/auth/requireUser";
import { factsFromResearchReport } from "@/src/lib/rextora/agent/agentDataFetcher";
import { createToolContext } from "@/src/lib/rextora/agent/v2/tools/toolContext";
import { handleResearchSummary } from "@/src/lib/rextora/agent/v2/tools/readHandlers";
import { projectCustomerResearchReport } from "@/src/lib/rextora/agent/v2/research/researchReport";
import { getStrategySearchJobApi } from "@/src/lib/rextora/strategySearch/jobApiService";
import { strategySearchError, strategySearchJson } from "@/src/lib/rextora/strategySearch/jobApiHttp";
import { resolveOwnedAgentSessionId } from "@/src/lib/rextora/agent/v2/session/sessionPersistence";
import { appendAgentResearchReportTurn } from "@/src/lib/rextora/agent/v2/session/sessionStore";
import { readTaskLedger } from "@/src/lib/rextora/agent/v2/tasks/taskStore";
import type { AgentResponse } from "@/src/lib/rextora/agent/types";
import type { PersistedConversationTurn } from "@/src/lib/rextora/agent/v2/session/sessionTypes";

type Ctx = { params: Promise<{ jobId: string }> };

function buildReportResponse(
  jobId: string,
  report: NonNullable<Awaited<ReturnType<typeof handleResearchSummary>>["report"]>,
): AgentResponse {
  const conclusionKo = report.outcome.detailKo;
  const explanationKo = report.recommendation.nextActionKo;
  return {
    intentType: "research_analysis",
    conclusionKo,
    explanationKo,
    interpretationKo: [conclusionKo, explanationKo].filter(Boolean).join("\n\n"),
    interpretationSource: "local",
    facts: factsFromResearchReport(report),
    actions: [],
    safetyBlocked: false,
    respondedAt: new Date().toISOString(),
    scope: {
      route: "/strategy-search",
      jobId,
      symbol: report.scope.symbols[0] ?? null,
      timeframe: report.scope.timeframe,
    },
    researchReport: projectCustomerResearchReport(report),
  };
}

/** GET /api/rextora/strategy-search/[jobId]/research-report — saved evidence projection. */
export async function GET(request: Request, context: Ctx) {
  const startedAt = Date.now();
  try {
    const { jobId } = await context.params;
    const access = requireSearchJobAccess(request, jobId, "read");
    if (!access.ok) return access.response;

    const result = await handleResearchSummary(
      { jobId },
      createToolContext({
        userId: access.user.userId,
        userRole: access.user.role,
      }),
    );
    if (result.source !== "results" || !result.report) {
      return NextResponse.json(
        {
          ok: false,
          data: null,
          error: "저장된 탐색 보고서를 현재 확인할 수 없습니다.",
          code: "RESEARCH_REPORT_UNAVAILABLE",
        },
        { status: 404 },
      );
    }

    const report = result.report;
    const job = getStrategySearchJobApi(jobId);
    return strategySearchJson({
      jobId,
      activity: {
        status: job.status,
        executionActive: job.executionActive,
        updatedAt: job.updatedAt,
        events: job.recentActivityEvents ?? [],
      },
      response: buildReportResponse(jobId, report),
    }, Date.now() - startedAt);
  } catch (error) {
    return strategySearchError(error, Date.now() - startedAt);
  }
}

/** Persist the canonical report in the authenticated conversation; never used for execution. */
export async function POST(request: Request, context: Ctx) {
  const startedAt = Date.now();
  try {
    const denied = await denyUnlessPermitted(request, "agent:operate");
    if (denied) return denied;
    const { jobId } = await context.params;
    const access = requireSearchJobAccess(request, jobId, "read");
    if (!access.ok) return access.response;

    const body = await request.json().catch(() => null) as { sessionId?: unknown } | null;
    if (typeof body?.sessionId !== "string" || !body.sessionId.trim()) {
      return NextResponse.json({ ok: false, error: "sessionId required" }, { status: 400 });
    }
    const sessionId = resolveOwnedAgentSessionId(body.sessionId, access.user.userId);
    const job = getStrategySearchJobApi(jobId);
    if (!job || !["completed", "failed", "cancelled", "interrupted"].includes(job.status)) {
      return NextResponse.json({ ok: false, error: "completed or terminal partial Search required" }, { status: 409 });
    }
    const linkedToSession = readTaskLedger(sessionId).tasks.some(
      (task) => task.engineRefs.searchJobId === jobId,
    );
    if (!linkedToSession) {
      return NextResponse.json({ ok: false, error: "linked Search task not found" }, { status: 404 });
    }

    const result = await handleResearchSummary(
      { jobId },
      createToolContext({
        sessionId,
        userId: access.user.userId,
        userRole: access.user.role,
      }),
    );
    if (result.source !== "results" || !result.report) {
      return NextResponse.json({
        ok: false,
        error: "저장된 탐색 보고서를 현재 확인할 수 없습니다.",
        code: "RESEARCH_REPORT_UNAVAILABLE",
      }, { status: 404 });
    }

    const response = buildReportResponse(jobId, result.report);
    const reportSnapshotKey = createHash("sha256")
      .update(`${jobId}\n${JSON.stringify(result.report)}`)
      .digest("hex")
      .slice(0, 24);
    const turn: PersistedConversationTurn = {
      id: `research-report-snapshot-${reportSnapshotKey}`,
      query: job.status === "completed"
        ? "완료된 탐색의 저장 증거 보고서"
        : job.status === "cancelled"
          ? "중지된 탐색의 부분 증거 보고서"
          : job.status === "interrupted"
            ? "중단된 탐색의 부분 증거 보고서"
            : "실패한 탐색의 부분 증거 보고서",
      response,
      error: null,
      timestamp: new Date().toISOString(),
    };
    const persisted = appendAgentResearchReportTurn(sessionId, jobId, turn);
    return strategySearchJson({
      jobId,
      persisted: true,
      appended: persisted.appended,
    }, Date.now() - startedAt);
  } catch (error) {
    return strategySearchError(error, Date.now() - startedAt);
  }
}
