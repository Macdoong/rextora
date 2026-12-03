import { getSavedBacktest } from "@/src/lib/rextora/backtest/backtestStore";
import { canReadStoredStrategy } from "@/src/lib/rextora/auth/searchResourceAccess";
import type { ResourceActor } from "@/src/lib/rextora/auth/searchResourceAccess";
import {
  getActivePaperSessionService,
  getPaperSessionById,
  projectPaperBacktestBaselineCustomerView,
  type PaperSession,
} from "@/src/lib/rextora/paper/paperSessionService";
import {
  buildPaperBacktestComparison,
  PAPER_DRAWDOWN_DEVIATION_ALERT_THRESHOLD,
} from "@/src/lib/rextora/paper/paperBacktestComparison";
import { normalizePaperDrawdownDeviationAlertThresholdPct } from "@/src/lib/rextora/paper/paperRiskPolicy";
import { getStrategyById } from "@/src/lib/rextora/strategy/strategyStore";
import {
  getStrategySearchJobApi,
  StrategySearchApiError,
} from "@/src/lib/rextora/strategySearch/jobApiService";
import { getSearchPlan, normalizeResearchObjectiveKo } from "@/src/lib/rextora/strategySearch/searchPlan";
import { canReadStrategySearchResource } from "@/src/lib/rextora/auth/searchResourceAccess";
import { getConfig } from "@/src/lib/rextora/config";
import { loadPaperPositionsSnapshot } from "@/src/lib/rextora/storage/tradeStore";
import { monitorSessionPaperPositions } from "@/src/lib/rextora/paper/paperPositionMonitoring";
import {
  classifyPaperHeartbeatFreshness,
  type PaperHeartbeatFreshness,
} from "@/src/lib/rextora/paper/paperHeartbeatFreshness";
import type { EmployeeTask } from "../tasks/taskTypes";
import { projectPaperSessionTradeOutcomes } from "@/src/lib/rextora/paper/paperSessionTradeOutcomes";

export interface AgentPaperStatus {
  id: string;
  status: string;
  updatedAt: string;
  exchangeCalled: false;
  realizedPnlUsdt: number | null;
  unrealizedPnlAvailable: boolean;
  unrealizedPnlUsdt: number | null;
  unrealizedPnlStatus?:
    | "available"
    | "position_data_unavailable"
    | "market_data_unavailable"
    | "invalid_position_mark";
  openPositionCount: number | null;
  tradeCount: number | null;
  signalCount: number | null;
  evaluationCount: number | null;
  rejectedEvaluationCount: number | null;
  evaluationTrackingStartedAt: string | null;
  realizedMaxDrawdownPct: number | null;
  realizedDrawdownTrackingStartedAt: string | null;
  heartbeatAt: string | null;
  heartbeatFreshness: PaperHeartbeatFreshness | null;
  drawdownComparison?: {
    baselineStatus: "not_linked" | "unavailable" | "verified";
    backtestMddPct: number | null;
    differencePercentagePoints: number | null;
    alertThresholdPercentagePoints: number;
    alert: boolean | null;
    backtestFromDate: string | null;
    backtestToDate: string | null;
  };
  tradeOutcomes?: ReturnType<typeof projectPaperSessionTradeOutcomes>;
}

export interface AgentEngineStatusSnapshot {
  search?: {
    id: string;
    status: string;
    progress: number | null;
    updatedAt: string;
    researchObjectiveKo?: string | null;
  };
  backtest?: { id: string; status: string; createdAt: string };
  paper?: AgentPaperStatus;
  activePaper?: AgentPaperStatus;
}

export function projectPaperStatus(
  session: PaperSession,
  actor: ResourceActor,
): AgentPaperStatus {
  const monitoredPositions = monitorSessionPaperPositions({
    sessionId: session.id,
    strategyId: session.strategyId,
    snapshot: loadPaperPositionsSnapshot(),
  });
  const positionMonitoring = {
    unrealizedPnlAvailable: monitoredPositions.unrealizedPnlAvailable,
    unrealizedPnlUsdt: monitoredPositions.unrealizedPnlUsdt,
    unrealizedPnlStatus: monitoredPositions.unrealizedPnlStatus,
    openPositionCount: monitoredPositions.openPositionCount,
  };
  const baseline = projectPaperBacktestBaselineCustomerView({ session, actor });
  const hasRealizedDrawdown =
    Number.isFinite(session.realizedMaxDrawdownPct) &&
    Boolean(session.realizedDrawdownTrackingStartedAt);
  const drawdownDeviationAlertThresholdPct = session.drawdownDeviationAlertThresholdPct ??
    PAPER_DRAWDOWN_DEVIATION_ALERT_THRESHOLD * 100;
  const backtestMddPct = baseline.status === "verified" &&
      typeof baseline.metrics.mdd === "number" && Number.isFinite(baseline.metrics.mdd)
    ? Math.abs(baseline.metrics.mdd) * 100
    : null;
  const drawdownComparison = baseline.status === "verified" &&
      backtestMddPct !== null && hasRealizedDrawdown
    ? buildPaperBacktestComparison({
        strategyId: session.strategyId,
        strategyHash: session.strategyHash,
        paperSessionId: session.id,
        backtestResultId: session.backtestRunId ?? session.backtestResultId,
        expectedMdd: baseline.metrics.mdd,
        actualMdd: session.realizedMaxDrawdownPct! / 100,
        drawdownDeviationAlertThresholdPct: normalizePaperDrawdownDeviationAlertThresholdPct(
          drawdownDeviationAlertThresholdPct,
        ),
      })
    : null;
  return {
    id: session.id,
    status: session.status,
    updatedAt: session.updatedAt,
    exchangeCalled: session.exchangeCalled,
    realizedPnlUsdt: Number.isFinite(session.realizedPnl)
      ? session.realizedPnl
      : null,
    ...positionMonitoring,
    tradeCount: Number.isFinite(session.tradeCount) ? session.tradeCount : null,
    signalCount: session.evaluationTrackingStartedAt && Number.isSafeInteger(session.signalCount)
      ? session.signalCount
      : null,
    evaluationCount: session.evaluationTrackingStartedAt && Number.isSafeInteger(session.evaluationCount)
      ? session.evaluationCount!
      : null,
    rejectedEvaluationCount:
      session.evaluationTrackingStartedAt && Number.isSafeInteger(session.rejectedEvaluationCount)
        ? session.rejectedEvaluationCount!
        : null,
    evaluationTrackingStartedAt: session.evaluationTrackingStartedAt ?? null,
    realizedMaxDrawdownPct:
      Number.isFinite(session.realizedMaxDrawdownPct) &&
      session.realizedDrawdownTrackingStartedAt
        ? session.realizedMaxDrawdownPct
        : null,
    realizedDrawdownTrackingStartedAt:
      session.realizedDrawdownTrackingStartedAt,
    tradeOutcomes: projectPaperSessionTradeOutcomes(session),
    heartbeatAt: session.heartbeatAt,
    heartbeatFreshness: session.status === "active"
      ? classifyPaperHeartbeatFreshness({
          heartbeatAt: session.heartbeatAt,
          expectedIntervalMs: getConfig().market.scanIntervalMs,
        })
      : null,
    drawdownComparison: {
      baselineStatus: baseline.status,
      backtestMddPct,
      differencePercentagePoints:
        drawdownComparison?.drawdownDifference == null
          ? null
          : drawdownComparison.drawdownDifference * 100,
      alertThresholdPercentagePoints:
        drawdownDeviationAlertThresholdPct,
      alert: drawdownComparison
        ? drawdownComparison.feedbackCodes.includes("paper_drawdown_high")
        : null,
      backtestFromDate: baseline.status === "verified" ? baseline.fromDate : null,
      backtestToDate: baseline.status === "verified" ? baseline.toDate : null,
    },
  };
}

/** Current Paper session for this actor, even when it was started outside an AI task. */
export function readActivePaperStatus(actor: ResourceActor): AgentPaperStatus | null {
  const session = getActivePaperSessionService({ actor });
  return session ? projectPaperStatus(session, actor) : null;
}

/**
 * Read authoritative statuses for the engine references already linked to one
 * task. This is a read model only; every lookup is owner-scoped and no engine
 * action is performed here.
 */
export function readTaskEngineStatuses(
  task: EmployeeTask,
  actor: ResourceActor,
): AgentEngineStatusSnapshot {
  const statuses: AgentEngineStatusSnapshot = {};

  const searchId = task.engineRefs.searchJobId;
  if (searchId) {
    try {
      const job = getStrategySearchJobApi(searchId);
      if (!canReadStrategySearchResource(actor, job)) {
        throw new Error("SEARCH_JOB_ACCESS_DENIED");
      }
      statuses.search = {
        id: job.id,
        status: job.status,
        progress: job.checkpoint?.completedIterations ?? null,
        updatedAt: job.updatedAt,
        researchObjectiveKo: normalizeResearchObjectiveKo(
          getSearchPlan(job.id)?.researchObjectiveKo,
        ),
      };
    } catch (error) {
      // A user may explicitly delete a terminal Search while its immutable
      // Agent task/report history remains. Omit only that now-missing engine
      // status so the owner can still reload their conversation; do not turn
      // permission failures or storage errors into an empty status.
      if (!(error instanceof StrategySearchApiError) || error.code !== "JOB_NOT_FOUND") {
        throw error;
      }
    }
  }

  const backtestId = task.engineRefs.backtestRunId;
  if (backtestId) {
    if (!/^bt_[a-zA-Z0-9_-]{1,120}$/.test(backtestId)) {
      throw new Error("BACKTEST_ACCESS_DENIED");
    }
    const run = getSavedBacktest(backtestId);
    const strategyId = run?.strategyId ?? run?.config?.strategyId ?? run?.report?.strategyId;
    const strategy = strategyId ? getStrategyById(strategyId) : undefined;
    if (
      !run || run.id !== backtestId || run.ownerUserId !== actor.userId || !strategy ||
      !canReadStoredStrategy(actor, strategy)
    ) {
      throw new Error("BACKTEST_ACCESS_DENIED");
    }
    statuses.backtest = {
      id: run.id,
      status: run.status ?? "completed",
      createdAt: run.createdAt,
    };
  }

  const paperId = task.engineRefs.paperSessionId;
  if (paperId) {
    const session = getPaperSessionById(paperId, { actor });
    if (!session || session.id !== paperId) {
      throw new Error("PAPER_SESSION_ACCESS_DENIED");
    }
    statuses.paper = projectPaperStatus(session, actor);
  }
  return statuses;
}
