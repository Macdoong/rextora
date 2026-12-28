/**
 * Read-only tool handlers — adapters over existing stores/services.
 */

import {
  getStrategySearchBestApi,
  getStrategySearchJobApi,
  listStrategySearchJobsApi,
} from "@/src/lib/rextora/strategySearch/jobApiService";
import {
  buildResearchResultsSummary,
  parseSourceResearchJobId,
  parseSourceTrialIteration,
} from "@/src/lib/rextora/strategySearch/researchResultsSummary";
import {
  getSearchJob,
  getSearchTrial,
  listSearchTrials,
} from "@/src/lib/rextora/strategySearch/jobStore";
import { getSearchPlan } from "@/src/lib/rextora/strategySearch/searchPlan";
import { getJobExecutionProfile } from "@/src/lib/rextora/strategySearch/jobExecutionProfile";
import { listJobDataEvidenceAttempts } from "@/src/lib/rextora/strategySearch/jobDataEvidence";
import { resolveTimeframe } from "@/src/lib/rextora/data/timeframes";
import {
  formatActivityEventLineKo,
  SEARCH_ACTIVITY_FEED_LIMIT,
} from "@/src/lib/rextora/strategySearch/activityTelemetry";
import {
  buildAgentResearchReport,
  WALK_FORWARD_EVIDENCE_UNAVAILABLE_COPY,
  projectAgentWalkForwardReservation,
  projectAgentWalkForwardEvidence,
  projectAgentHeldOutValidation,
  projectAgentHeldOutCandidateSetValidation,
  summarizeWalkForwardSearchGateTrials,
} from "@/src/lib/rextora/agent/v2/research/researchReport";
import { loadHeldOutValidationArtifact } from "@/src/lib/rextora/strategySearch/heldOutValidationStore";
import type { HeldOutValidationArtifact } from "@/src/lib/rextora/strategySearch/heldOutValidationStore";
import { loadHeldOutCandidateSetArtifact } from "@/src/lib/rextora/strategySearch/heldOutCandidateSetStore";
import { isHeldOutValidationWindowPreviouslyExposed } from "@/src/lib/rextora/strategySearch/heldOutValidationService";
import { getWalkForwardProtocol } from "@/src/lib/rextora/strategySearch/walkForwardProtocolStore";
import { getWalkForwardRunState } from "@/src/lib/rextora/strategySearch/walkForwardRunStore";
import { listCandidateReviewDispositions } from "@/src/lib/rextora/strategySearch/candidateReviewStore";
import { candidateReviewToken } from "@/src/lib/rextora/strategySearch/candidateReviewIdentity";
import type { WalkForwardProtocol } from "@/src/lib/rextora/strategySearch/walkForwardProtocol";
import type { WalkForwardRunState } from "@/src/lib/rextora/strategySearch/walkForwardRunStore";
import { walkForwardChildJobId } from "@/src/lib/rextora/strategySearch/walkForwardChildJobFactory";
import { buildStrategyDisplayAlias } from "@/src/lib/rextora/results/researchDisplay";
import { buildReadableStrategyIdentity } from "@/src/lib/rextora/strategySearch/readableStrategyName";
import {
  walkForwardCandidateEvidenceRef,
  walkForwardHoldoutEvidenceRef,
} from "@/src/lib/rextora/strategySearch/walkForwardEvidenceRefs";
import {
  getStrategyById,
  listStrategies,
} from "@/src/lib/rextora/strategy/strategyStore";
import { parseStrategyExecutionProvenance } from "@/src/lib/rextora/strategy/strategyExecutionProvenance";
import { storedToDefinition } from "@/src/lib/rextora/strategy/definition/bridge";
import { computeStrategyHash } from "@/src/lib/rextora/strategy/strategyHash";
import {
  getSavedBacktest,
  listSavedBacktests,
  listSavedBacktestsForStrategy,
} from "@/src/lib/rextora/backtest/backtestStore";
import { findResearchBacktestArtifacts } from "@/src/lib/rextora/backtest/researchBacktestArtifactLookup";
import {
  getActivePaperSessionService,
  getPaperSessionById,
  listPaperSessionsService,
  readPaperBacktestBaseline,
  type PaperSession,
} from "@/src/lib/rextora/paper/paperSessionService";
import { getPaperMonitoringAlertHistory } from "@/src/lib/rextora/paper/paperMonitoringAlertStore";
import { loadPaperPositionsSnapshot } from "@/src/lib/rextora/storage/tradeStore";
import { monitorSessionPaperPositions } from "@/src/lib/rextora/paper/paperPositionMonitoring";
import { buildResearchWorkspaceSummary } from "@/src/lib/rextora/agent/researchWorkspace";
import { isDemoJobId, isDemoSearchName } from "@/src/lib/rextora/firstRun/demoIdentity";
import {
  projectLastSessionExecution,
  projectPendingSessionApprovalForOwner,
  projectSessionPendingPlan,
} from "../session/sessionApprovalProjection";
import {
  inferLifecycleStage,
  LIFECYCLE_LABEL_KO,
  LIFECYCLE_NEXT_MILESTONE_KO,
} from "@/src/lib/rextora/agent/lifecycleStage";
import { getRextoraSettings } from "@/src/lib/rextora/settings/settingsService";
import { loadSessionRecord } from "../session/sessionPersistence";
import type { ToolContext } from "./toolContext";
import type { FactItem } from "../../types";
import { readTaskLedger } from "../tasks";
import {
  readProviderUsageSummaryForResearchJob,
  unavailableProviderUsageResearchJobSummary,
} from "../providers/providerUsageLedger";
import {
  analyzeResearchGaps,
  evidenceFromResearchSummary,
  recommendNextResearch,
  validateResearchRecommendation,
} from "../research";
import { evidenceFromLinkedBacktests } from "../research/researchEvidence";
import { exportVerifiedMemory, searchVerifiedMemory } from "../memory";
import { assertAgentSearchJobAccess } from "./searchResourceAccess";
import { readSavedResearchSummary } from "../../../strategySearch/savedResearchEvidence";
import {
  canReadOwnedResource,
  canReadStoredStrategy,
} from "@/src/lib/rextora/auth/searchResourceAccess";
import { buildFollowUpResearch } from "@/src/lib/rextora/strategySearch/followUpResearch";
import { projectPaperOperationalState } from "@/src/lib/rextora/strategySearch/paperResearchBasis";
import {
  reconcileAuthoritativeLifecycle,
  recoverLifecycleFromEvents,
} from "../lifecycle/lifecycleService";
import { readAgentEventLog } from "../events/eventStore";
import { TERMINAL_TASK_STATES } from "../tasks/taskTypes";
import {
  completeAnalyzedBacktestTask,
  completeAnalyzedResearchTask,
} from "../orchestration/taskOrchestrator";
import {
  projectPaperStatus,
  readTaskEngineStatuses,
} from "../lifecycle/engineStatusReadModel";

export async function handleSearchList(input: Record<string, unknown>, ctx: ToolContext) {
  const limit = typeof input.limit === "number" ? input.limit : 50;
  const offset = typeof input.offset === "number" ? input.offset : 0;
  if (!ctx.userId) throw new Error("AGENT_ACTOR_REQUIRED");
  const jobs = listStrategySearchJobsApi({
    limit,
    offset,
    viewerUserId: ctx.userId,
    viewerRole: ctx.userRole,
  });
  return {
    count: jobs.length,
    jobs: jobs.map((j) => ({
      id: j.id,
      name: j.searchName,
      status: j.status,
      symbol: j.symbols?.[0] ?? null,
      symbols: j.symbols,
      timeframe: j.timeframe,
      createdAt: j.createdAt,
      updatedAt: j.updatedAt,
    })),
  };
}

export async function handleSearchStatus(input: Record<string, unknown>, ctx: ToolContext) {
  const jobId = String(input.jobId ?? "");
  const job = assertAgentSearchJobAccess(jobId, ctx, "read");
  return {
    jobId: job.id,
    status: job.status,
    name: job.searchName,
    symbol: job.symbols?.[0] ?? null,
    symbols: job.symbols,
    timeframe: job.timeframe,
    progressRatio: job.progressRatio ?? null,
    progress: {
      evaluatedCount: job.evaluatedCount ?? null,
      gatePassedCount: job.gatePassedCount ?? null,
      qualifiedCount: job.qualifiedCount ?? null,
      maxExperiments: job.maxExperiments ?? null,
    },
    recentActivityEvents: (job.recentActivityEvents ?? [])
      .slice(-SEARCH_ACTIVITY_FEED_LIMIT)
      .map((event) => ({ at: event.at, summaryKo: formatActivityEventLineKo(event) })),
    updatedAt: job.updatedAt,
  };
}

export async function handleSearchResult(input: Record<string, unknown>, ctx: ToolContext) {
  const jobId = String(input.jobId ?? "");
  assertAgentSearchJobAccess(jobId, ctx, "read");
  const best = getStrategySearchBestApi(jobId);
  const groupAware = best.rankingAuthority === "rankingGroups";
  return {
    jobId,
    rankingAuthority: best.rankingAuthority ?? "legacy_scalar",
    rankingGroups: best.rankingGroups ?? [],
    unknownLegacy: best.unknownLegacy ?? null,
    bestSafeCandidate:
      best.rankingGroups?.find(
        (group) => group.rankingCompatibilityGroup === "safe_execution_price_v1",
      )?.bestPassedCandidate ?? null,
    bestSafeFinalRecommendableCandidate:
      best.rankingGroups?.find(
        (group) => group.rankingCompatibilityGroup === "safe_execution_price_v1",
      )?.bestFinalRecommendableCandidate ?? null,
    bestPatternCandidate:
      best.rankingGroups?.find(
        (group) =>
          group.rankingCompatibilityGroup === "event_sequence_ledger_v0",
      )?.bestPassedCandidate ?? null,
    bestPatternFinalRecommendableCandidate:
      best.rankingGroups?.find(
        (group) =>
          group.rankingCompatibilityGroup === "event_sequence_ledger_v0",
      )?.bestFinalRecommendableCandidate ?? null,
    note: groupAware
      ? "SAFE and Pattern scores are not globally comparable. Use rankingGroups."
      : "Legacy scalar best is compatibility-only.",
    bestCandidate: groupAware ? null : (best.bestCandidate ?? null),
    bestPassedCandidate: groupAware ? null : (best.bestPassedCandidate ?? null),
    bestFinalRecommendableCandidate: groupAware
      ? null
      : (best.bestFinalRecommendableCandidate ?? null),
    bestTrial: groupAware ? null : (best.bestTrial ?? null),
    bestPassedTrial: groupAware ? null : (best.bestPassedTrial ?? null),
    gateNotes: best.gateNotes ?? [],
  };
}

export async function handleResultsList(input: Record<string, unknown>, ctx: ToolContext) {
  const jobId = String(input.jobId ?? "");
  assertAgentSearchJobAccess(jobId, ctx, "read");
  const summary = buildResearchResultsSummary(jobId);
  return {
    jobId: summary.jobId,
    status: summary.status,
    symbol: summary.symbol,
    timeframe: summary.timeframe,
    counts: summary.counts,
    top10: summary.top10,
    outcome: summary.outcome,
  };
}

export async function handleResultsDetail(input: Record<string, unknown>, ctx: ToolContext) {
  const jobId = String(input.jobId ?? "");
  assertAgentSearchJobAccess(jobId, ctx, "read");
  return buildResearchResultsSummary(jobId);
}

export async function handleStrategyList(input: Record<string, unknown>, ctx: ToolContext) {
  const limit = typeof input.limit === "number" ? input.limit : 100;
  const strategies = listStrategies()
    .filter((strategy) => ctx.userId
      ? canReadStoredStrategy({ userId: ctx.userId, role: ctx.userRole ?? undefined }, strategy)
      : strategy.locked === true)
    .slice(0, limit);
  return {
    count: strategies.length,
    strategies: strategies.map((s) => ({
      id: s.id,
      name: s.name,
      paramsHash: s.paramsHash,
      strategyHash: s.strategyHash,
      locked: s.locked,
      paperActive: s.paperActive,
      liveActive: s.liveActive,
      timeframe: s.timeframe,
    })),
  };
}

export async function handleStrategyDetail(input: Record<string, unknown>, ctx: ToolContext) {
  const strategyId = String(input.strategyId ?? "");
  const strategy = getStrategyById(strategyId);
  if (!strategy) {
    throw new Error(`STRATEGY_NOT_FOUND:${strategyId}`);
  }
  if (!ctx.userId || !canReadStoredStrategy({ userId: ctx.userId, role: ctx.userRole ?? undefined }, strategy)) {
    throw new Error("STRATEGY_ACCESS_DENIED");
  }
  return {
    id: strategy.id,
    name: strategy.name,
    paramsHash: strategy.paramsHash,
    strategyHash: strategy.strategyHash,
    locked: strategy.locked,
    paperActive: strategy.paperActive,
    liveActive: strategy.liveActive,
    liveEligible: strategy.liveEligible,
    timeframe: strategy.timeframe,
    symbols: "symbols" in strategy ? (strategy as { symbols?: string[] }).symbols ?? ["BTCUSDT"] : ["BTCUSDT"],
  };
}

export async function handleBacktestList(input: Record<string, unknown>, ctx: ToolContext) {
  const limit = typeof input.limit === "number" ? input.limit : 50;
  const strategyId =
    typeof input.strategyId === "string" ? input.strategyId : null;
  const sourceRuns = strategyId
    ? listSavedBacktestsForStrategy(strategyId, limit, { strict: true })
    : listSavedBacktests(limit, { strict: true });
  const runs = sourceRuns.filter((run) => {
    const id = run.strategyId ?? run.config?.strategyId ?? null;
    if (!id || !ctx.userId) return false;
    if (!canReadOwnedResource(
      { userId: ctx.userId, role: ctx.userRole ?? undefined },
      run,
    )) return false;
    const strategy = getStrategyById(id);
    return strategy ? canReadStoredStrategy({ userId: ctx.userId, role: ctx.userRole ?? undefined }, strategy) : false;
  });
  return {
    count: runs.length,
    runs: runs.map((r) => ({
      id: r.id,
      strategyId: r.strategyId ?? r.config?.strategyId ?? null,
      createdAt: r.createdAt,
      status: r.status ?? null,
      strategyHash: r.strategyHash ?? null,
      paramsHash: r.sourceParamsHash ?? null,
    })),
  };
}

export async function handleBacktestDetail(input: Record<string, unknown>, ctx: ToolContext) {
  const runId = String(input.runId ?? "");
  const run = getSavedBacktest(runId);
  if (!run) {
    throw new Error(`BACKTEST_NOT_FOUND:${runId}`);
  }
  const strategyId = run.strategyId ?? run.config?.strategyId;
  const strategy = strategyId ? getStrategyById(strategyId) : undefined;
  if (
    !ctx.userId ||
    !canReadOwnedResource(
      { userId: ctx.userId, role: ctx.userRole ?? undefined },
      run,
    ) ||
    !strategy ||
    !canReadStoredStrategy({ userId: ctx.userId, role: ctx.userRole ?? undefined }, strategy)
  ) {
    throw new Error("BACKTEST_ACCESS_DENIED");
  }
  if (run.status === "completed" && run.report && ctx.sessionId) {
    completeAnalyzedBacktestTask(ctx.sessionId, run.id);
  }
  return {
    id: run.id,
    createdAt: run.createdAt,
    status: run.status ?? null,
    strategyId: run.strategyId ?? run.config?.strategyId ?? null,
    strategyHash: run.strategyHash ?? null,
    paramsHash: run.sourceParamsHash ?? null,
    config: {
      strategyId: run.config?.strategyId,
      symbols: run.config?.symbols,
      timeframe: run.config?.timeframe,
    },
    reportSummary: run.report
      ? {
          totalTrades: run.report.tradeCount ?? null,
          winRate: run.report.winRate ?? null,
          totalReturn: run.report.totalReturn ?? null,
        }
      : null,
  };
}

export async function handlePaperStatus(
  _input: Record<string, unknown>,
  ctx: ToolContext,
) {
  if (!ctx.userId) throw new Error("AGENT_ACTOR_REQUIRED");
  const access = { actor: { userId: ctx.userId, role: ctx.userRole ?? undefined } };
  const active = getActivePaperSessionService(access);
  const sessions = listPaperSessionsService(access);
  return {
    activeSessionId: active?.id ?? active?.sessionId ?? null,
    activeStatus: active?.status ?? null,
    exchangeCalled: active?.exchangeCalled ?? false,
    monitoring: active
      ? paperSessionMonitoringEvidence(active, access.actor)
      : null,
    sessionCount: sessions.length,
  };
}

function paperSessionMonitoringEvidence(
  session: PaperSession,
  actor: Parameters<typeof projectPaperStatus>[1],
) {
  const projected = projectPaperStatus(session, actor);
  const hasRealizedDrawdownCoverage =
    projected.realizedMaxDrawdownPct !== null &&
    projected.realizedDrawdownTrackingStartedAt !== null;
  return {
    source: "persisted_paper_session" as const,
    mode: session.mode,
    exchangeCalled: session.exchangeCalled,
    realizedPnlUsdt: session.realizedPnl,
    unrealizedPnlAvailable: projected.unrealizedPnlAvailable,
    unrealizedPnlUsdt: projected.unrealizedPnlUsdt,
    unrealizedPnlStatus: projected.unrealizedPnlStatus,
    openPositionCount: projected.openPositionCount,
    tradeCount: projected.tradeCount,
    tradeOutcomes: projected.tradeOutcomes,
    signalCount: projected.signalCount,
    evaluationCount: projected.evaluationCount,
    rejectedEvaluationCount: projected.rejectedEvaluationCount,
    evaluationTrackingStartedAt: projected.evaluationTrackingStartedAt,
    realizedDrawdown: {
      available: hasRealizedDrawdownCoverage,
      scope: "realized_session_closes" as const,
      maxDrawdownPct: hasRealizedDrawdownCoverage
        ? projected.realizedMaxDrawdownPct
        : null,
      measuredSince: hasRealizedDrawdownCoverage
        ? projected.realizedDrawdownTrackingStartedAt
        : null,
    },
    persistedAt: projected.updatedAt,
    heartbeatAt: projected.heartbeatAt,
    heartbeatFreshness: projected.heartbeatFreshness,
    drawdownComparison: projected.drawdownComparison,
  };
}

export async function handlePaperSession(
  input: Record<string, unknown>,
  ctx: ToolContext,
) {
  if (!ctx.userId) throw new Error("AGENT_ACTOR_REQUIRED");
  const access = { actor: { userId: ctx.userId, role: ctx.userRole ?? undefined } };
  const sessionId =
    typeof input.sessionId === "string" ? input.sessionId : null;
  const session = sessionId
    ? getPaperSessionById(sessionId, access)
    : getActivePaperSessionService(access);
  if (!session) {
    return { session: null };
  }
  let monitoringAlerts: {
    status: "available" | "unavailable";
    events: ReturnType<typeof getPaperMonitoringAlertHistory>;
  } = { status: "available", events: [] };
  if (session.ownerUserId && (session.backtestRunId ?? session.backtestResultId)) {
    try {
      monitoringAlerts.events = getPaperMonitoringAlertHistory(session);
    } catch {
      monitoringAlerts = { status: "unavailable", events: [] };
    }
  }
  return {
    session: {
      id: session.id ?? session.sessionId,
      status: session.status,
      strategyId: session.strategyId,
      strategyHash: session.strategyHash,
      paramsHash: session.paramsHash,
      symbol: session.symbol,
      timeframe: session.timeframe,
      exchangeCalled: session.exchangeCalled,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      monitoring: paperSessionMonitoringEvidence(session, access.actor),
      monitoringAlerts,
    },
  };
}

/** Evidence-grounded Paper follow-up proposal; never persists or starts a job. */
export async function handlePaperFollowUpProposal(
  input: Record<string, unknown>,
  ctx: ToolContext,
) {
  if (!ctx.userId) throw new Error("AGENT_ACTOR_REQUIRED");
  const sessionId = typeof input.sessionId === "string" ? input.sessionId.trim() : "";
  if (!sessionId) throw new Error("PAPER_SESSION_REQUIRED");
  const actor = { userId: ctx.userId, role: ctx.userRole ?? undefined };
  const session = getPaperSessionById(sessionId, { actor });
  if (!session) throw new Error("PAPER_SESSION_NOT_FOUND");
  const strategy = getStrategyById(session.strategyId);
  if (!strategy || !canReadStoredStrategy(actor, strategy)) {
    throw new Error("PAPER_SESSION_ACCESS_DENIED");
  }
  const currentStrategyHash = computeStrategyHash(
    storedToDefinition(strategy),
  );
  if (session.strategyHash !== currentStrategyHash) {
    throw new Error("PAPER_STRATEGY_DEFINITION_CHANGED");
  }
  const backtestBaseline = readPaperBacktestBaseline({
    session,
    strategy,
    actor,
  });
  const snapshot = loadPaperPositionsSnapshot();
  const {
    markPriceProvenance,
    isolatedFixtureMarkNote,
    ...positionMonitoring
  } = monitorSessionPaperPositions({
    sessionId: session.id,
    strategyId: session.strategyId,
    snapshot,
  });
  const hasRealizedDrawdownCoverage =
    session.realizedMaxDrawdownPct !== null &&
    session.realizedDrawdownTrackingStartedAt !== null;
  const monitoring = {
    ...positionMonitoring,
    realizedDrawdown: {
      available: hasRealizedDrawdownCoverage,
      scope: "realized_session_closes" as const,
      maxDrawdownPct: hasRealizedDrawdownCoverage
        ? session.realizedMaxDrawdownPct
        : null,
      measuredSince: hasRealizedDrawdownCoverage
        ? session.realizedDrawdownTrackingStartedAt
        : null,
    },
  };
  const paperUnrealizedPnl = monitoring.unrealizedPnlAvailable
    ? monitoring.unrealizedPnlUsdt
    : null;
  const proposal = buildFollowUpResearch({
    source: "paper",
    strategyId: session.strategyId,
    paperSessionId: session.id,
    paperRealizedPnl: session.realizedPnl,
    paperUnrealizedPnl,
    paperTradeCount: session.tradeCount,
    paperSignalCount: session.evaluationTrackingStartedAt ? session.signalCount : null,
    paperEvaluationCount: session.evaluationTrackingStartedAt ? session.evaluationCount : null,
    paperExpectedTrades:
      backtestBaseline.status === "verified"
        ? backtestBaseline.metrics.tradeCount
        : null,
    paperExpectedMdd:
      backtestBaseline.status === "verified" &&
      backtestBaseline.metrics.mdd !== null
        ? Math.abs(backtestBaseline.metrics.mdd)
        : null,
    paperMdd:
      monitoring.realizedDrawdown.available &&
      monitoring.realizedDrawdown.maxDrawdownPct !== null
        ? monitoring.realizedDrawdown.maxDrawdownPct / 100
        : null,
    strategyName: session.strategyName,
    strategyHash: session.strategyHash,
    backtestResultId: session.backtestRunId,
    symbol: session.symbol ?? undefined,
    timeframe: session.timeframe ?? undefined,
    notes: typeof input.notes === "string" ? input.notes : undefined,
    paperOperational: projectPaperOperationalState(session),
    paperDataWarning:
      monitoring.unrealizedPnlStatus === "market_data_unavailable" ||
      monitoring.unrealizedPnlStatus === "invalid_position_mark"
        ? monitoring.unrealizedPnlStatus
        : null,
  });
  return {
    ...proposal,
    evidence: {
      source: "persisted_paper_session",
      sessionId: session.id,
      status: session.status,
      operationalState: projectPaperOperationalState(session),
      realizedPnl: session.realizedPnl,
      unrealizedPnlAvailable: monitoring.unrealizedPnlAvailable,
      unrealizedPnl: paperUnrealizedPnl,
      unrealizedPnlStatus: monitoring.unrealizedPnlStatus,
      markPriceProvenance,
      isolatedFixtureMarkNote,
      tradeCount: session.tradeCount,
      signalCount: session.evaluationTrackingStartedAt ? session.signalCount : null,
      evaluationCount: session.evaluationTrackingStartedAt ? session.evaluationCount : null,
      evaluationTrackingStartedAt: session.evaluationTrackingStartedAt ?? null,
      realizedDrawdown: monitoring.realizedDrawdown,
      strategyId: session.strategyId,
      strategyHash: session.strategyHash,
      backtestRunId: session.backtestRunId ?? session.backtestResultId,
    },
    backtestBaseline,
    execution: { jobCreated: false, jobStarted: false, exchangeCalled: false },
  };
}

export async function handleWorkspaceCurrent(
  _input: Record<string, unknown>,
  ctx: ToolContext,
) {
  if (ctx.sessionId) {
    try {
      const record = loadSessionRecord(ctx.sessionId);
      if (record) {
        const viewer = ctx.userId && ctx.userRole
          ? { userId: ctx.userId, role: ctx.userRole }
          : null;
        const verifiedWorkspace = await buildResearchWorkspaceSummary({
          context: ctx.lifecycleContext,
          entities: ctx.entityMemory,
          viewer,
        });
        const pendingPlan = ctx.userId
          ? projectSessionPendingPlan(record.pendingPlan, ctx.userId)
          : null;
        const pendingApproval = ctx.userId
          ? projectPendingSessionApprovalForOwner({
              sessionId: record.sessionId,
              ownerUserId: ctx.userId,
              candidatePlan: pendingPlan,
            })
          : null;
        return {
          source: "session",
          sessionId: record.sessionId,
          workspace: {
            ...record.workspace,
            currentRecommendation: verifiedWorkspace.plan.summaryKo,
            currentBlockers: [],
            pendingApprovals: pendingApproval ? [pendingApproval] : [],
            researchWorkspace: verifiedWorkspace,
          },
          pendingPlan,
          pendingApproval,
          missionTimeline: null,
          currentLifecycle: verifiedWorkspace.stage,
          lastExecution: ctx.userId
            ? projectLastSessionExecution(record.sessionId)
            : null,
        };
      }
    } catch {
      // fall through to research workspace
    }
  }
  const summary = await buildResearchWorkspaceSummary({
    context: ctx.lifecycleContext,
    entities: ctx.entityMemory,
    viewer: ctx.userId && ctx.userRole
      ? { userId: ctx.userId, role: ctx.userRole }
      : null,
  });
  return { source: "research", workspace: summary };
}

export async function handleLifecycleCurrent(
  _input: Record<string, unknown>,
  ctx: ToolContext,
) {
  if (ctx.sessionId) recoverLifecycleFromEvents(ctx.sessionId);
  const eventLogIntegrity = ctx.sessionId
    ? readAgentEventLog(ctx.sessionId).integrity
    : null;
  const ledger = ctx.sessionId ? readTaskLedger(ctx.sessionId) : null;
  const employeeTask = ledger
    ? [...ledger.tasks].reverse().find((task) => !TERMINAL_TASK_STATES.has(task.state))
      ?? ledger.tasks.at(-1)
      ?? null
    : null;
  if (
    ctx.sessionId && ctx.userId && employeeTask &&
    !TERMINAL_TASK_STATES.has(employeeTask.state) &&
    employeeTask.engineRefs.searchJobId
  ) {
    // The persisted task ledger is a projection, not the authority for engine
    // state. Reconcile only its exact, owner-authorized Search reference when
    // the customer asks for current lifecycle state (including after restart).
    const job = assertAgentSearchJobAccess(employeeTask.engineRefs.searchJobId, ctx, "read");
    reconcileAuthoritativeLifecycle({
      sessionId: ctx.sessionId,
      search: [{
        id: job.id,
        status: job.status,
        progress: job.checkpoint?.completedIterations ?? undefined,
        taskId: employeeTask.taskId,
      }],
    });
  }
  const currentTask = ctx.sessionId && employeeTask
    ? readTaskLedger(ctx.sessionId).tasks.find((task) => task.taskId === employeeTask.taskId) ?? employeeTask
    : employeeTask;
  const engineStatuses = currentTask && ctx.userId
    ? readTaskEngineStatuses(currentTask, {
        userId: ctx.userId,
        role: ctx.userRole ?? undefined,
      })
    : null;
  if (ctx.sessionId && currentTask && engineStatuses) {
    // The session event log is the replayable lifecycle history; Backtest and
    // Paper stores remain authoritative for current state. Project only the
    // already owner-verified engine references into that history on read.
    reconcileAuthoritativeLifecycle({
      sessionId: ctx.sessionId,
      backtests: engineStatuses.backtest
        ? [{ id: engineStatuses.backtest.id, status: engineStatuses.backtest.status }]
        : [],
      paper: engineStatuses.paper
        ? [{ id: engineStatuses.paper.id, status: engineStatuses.paper.status }]
        : [],
    });
  }
  const reconciledTask = ctx.sessionId && currentTask
    ? readTaskLedger(ctx.sessionId).tasks.find((task) => task.taskId === currentTask.taskId) ?? currentTask
    : currentTask;
  const reconciledEngineStatuses = reconciledTask && ctx.userId
    ? readTaskEngineStatuses(reconciledTask, {
        userId: ctx.userId,
        role: ctx.userRole ?? undefined,
      })
    : engineStatuses;
  const summary = await buildResearchWorkspaceSummary({
    context: ctx.lifecycleContext,
    entities: ctx.entityMemory,
    viewer: ctx.userId && ctx.userRole
      ? { userId: ctx.userId, role: ctx.userRole }
      : null,
  });
  const stage = summary.stage;
  return {
    stage,
    stageLabelKo: LIFECYCLE_LABEL_KO[stage] ?? summary.stageLabelKo,
    eventLogIntegrity,
    nextMilestoneKo:
      LIFECYCLE_NEXT_MILESTONE_KO[stage] ?? summary.nextMilestoneKo,
    pinnedObjective: ctx.entityMemory?.pinnedObjectiveKo ?? null,
    fromEntities: ctx.entityMemory?.pipelineStage ?? null,
    employeeTask: reconciledTask
      ? {
          taskId: reconciledTask.taskId,
          state: reconciledTask.state,
          engineRefs: reconciledTask.engineRefs,
          engineStatuses: reconciledEngineStatuses,
          updatedAt: reconciledTask.updatedAt,
        }
      : null,
  };
}

export async function handleSettingsCurrent() {
  const settings = getRextoraSettings();
  return {
    version: settings.version,
    updatedAt: settings.updatedAt,
    trading: {
      defaultMode: settings.trading.defaultMode,
      liveTradingEnabled: settings.trading.liveTradingEnabled,
      defaultLeverage: settings.trading.defaultLeverage,
      maxLeverage: settings.trading.maxLeverage,
    },
    ui: settings.ui,
  };
}

function verifyWalkForwardHoldoutEvidenceRefs(input: {
  jobId: string;
  ownerUserId: string;
  protocol: WalkForwardProtocol;
  run: WalkForwardRunState;
  sourceArtifact: HeldOutValidationArtifact | null;
  sourceArtifactReadFailed: boolean;
}): {
  candidates: ReadonlyMap<string, {
    name: string;
    symbols: string[];
    timeframe: string;
    paramsHash: string;
    searchSpaceId?: string;
  }>;
  results: ReadonlyMap<string, Array<{
    symbol: string;
    trades: number;
    totalReturn: number;
    mdd: number;
    profitFactor: number | null;
  }>>;
} {
  const candidates = new Map<string, {
    name: string;
    symbols: string[];
    timeframe: string;
    paramsHash: string;
    searchSpaceId?: string;
  }>();
  const results = new Map<string, Array<{
    symbol: string;
    trades: number;
    totalReturn: number;
    mdd: number;
    profitFactor: number | null;
  }>>();
  for (const [foldIndex, foldRun] of input.run.folds.entries()) {
    const holdoutRef = foldRun.holdoutEvidenceRef;
    if (
      !holdoutRef ||
      (foldRun.status !== "evaluated" && foldRun.status !== "insufficient_evidence")
    ) continue;

    try {
      const expectedSearchJobId = foldIndex === 0
        ? input.jobId
        : walkForwardChildJobId(input.protocol.protocolId, foldIndex);
      if (foldRun.searchJobId !== expectedSearchJobId) continue;

      // The access-check API intentionally returns a compact detail projection.
      // Verify provenance against the full persisted Search job configuration.
      const childJob = getSearchJob(expectedSearchJobId, { readOnly: true });
      if (
        !childJob || childJob.id !== expectedSearchJobId ||
        childJob.ownerUserId !== input.ownerUserId || childJob.status !== "completed" ||
        !childJob.finishedAt
      ) continue;

      const childProfile = getJobExecutionProfile(expectedSearchJobId);
      const reservation = childProfile?.heldOutValidationReservation;
      const protocolFold = input.protocol.folds[foldIndex];
      const expectedWindowId = reservation?.window.id ?? "";
      let intervalMs: number;
      try {
        intervalMs = resolveTimeframe(input.protocol.timeframe).intervalMs;
      } catch {
        continue;
      }
      const trainingWindows = childJob.config.evaluationWindows;
      if (
        !reservation || reservation.sourceJobId !== expectedSearchJobId ||
        !protocolFold || reservation.symbols.length !== input.protocol.symbols.length ||
        [...reservation.symbols].sort().join("|") !== [...input.protocol.symbols].sort().join("|") ||
        reservation.timeframe !== input.protocol.timeframe ||
        !expectedWindowId.trim() ||
        reservation.window.fromOpenTime !== protocolFold.test.fromOpenTime ||
        reservation.window.toOpenTime !== protocolFold.test.toOpenTime ||
        trainingWindows.length !== 1 ||
        trainingWindows[0]?.fromOpenTime !== protocolFold.training.fromOpenTime ||
        !Number.isSafeInteger(trainingWindows[0]?.toOpenTime) ||
        Math.floor(trainingWindows[0]!.toOpenTime / intervalMs) * intervalMs !== protocolFold.training.toOpenTime
      ) continue;

      const artifact = expectedSearchJobId === input.jobId
        ? input.sourceArtifactReadFailed ? null : input.sourceArtifact
        : loadHeldOutValidationArtifact(expectedSearchJobId);
      if (
        !artifact || artifact.jobId !== expectedSearchJobId ||
        artifact.ownerUserId !== input.ownerUserId ||
        artifact.reservationId !== reservation.reservationId ||
        artifact.searchCompletedAt !== childJob.finishedAt ||
        (artifact.status !== "evaluated" && artifact.status !== "insufficient_evidence") ||
        artifact.recommendationEligible !== false ||
        artifact.candidate.paramsHash !== foldRun.paramsHash
      ) continue;

      const candidate = artifact.candidate;
      const trial = getSearchTrial(expectedSearchJobId, candidate.iteration, { readOnly: true });
      if (
        !trial || trial.jobId !== expectedSearchJobId || !trial.passed ||
        trial.candidateId !== candidate.candidateId ||
        trial.iteration !== candidate.iteration || trial.paramsHash !== candidate.paramsHash ||
        trial.engineCostModel !== input.protocol.rankingCompatibilityGroup ||
        trial.rankingCompatibilityGroup !== input.protocol.rankingCompatibilityGroup ||
        !foldRun.paramsHash ||
        foldRun.candidateEvidenceRef !== walkForwardCandidateEvidenceRef({
          searchJobId: expectedSearchJobId,
          candidateId: candidate.candidateId,
          iteration: candidate.iteration,
          paramsHash: candidate.paramsHash,
          rankingCompatibilityGroup: input.protocol.rankingCompatibilityGroup,
        })
      ) continue;

      const evidenceRows = artifact.holdoutEvidence ?? [];
      const heldOutProjection = projectAgentHeldOutValidation({
        jobId: expectedSearchJobId,
        jobOwnerUserId: childJob.ownerUserId,
        searchFinishedAt: childJob.finishedAt,
        job: childJob,
        executionProfile: childProfile,
        dataEvidenceAttempts: listJobDataEvidenceAttempts(expectedSearchJobId),
        artifact,
        trials: [trial],
      });
      if (
        (heldOutProjection.status !== "evaluated" && heldOutProjection.status !== "insufficient_evidence") ||
        heldOutProjection.candidate?.iteration !== candidate.iteration ||
        heldOutProjection.holdoutEvidence.length !== evidenceRows.length
      ) continue;

      const expectedKeys = new Set(input.protocol.symbols.map((symbol) => `${expectedWindowId}|${symbol}`));
      const evidenceKeys = new Set(evidenceRows.map((row) => `${row.windowId}|${row.symbol}`));
      const expectedFromUtc = new Date(reservation.window.fromOpenTime).toISOString();
      const expectedToUtc = new Date(reservation.window.toOpenTime).toISOString();
      if (
        evidenceRows.length !== expectedKeys.size || evidenceKeys.size !== expectedKeys.size ||
        [...expectedKeys].some((key) => !evidenceKeys.has(key)) ||
        evidenceRows.some((row) =>
          row.timeframe !== input.protocol.timeframe ||
          row.requestedFromUtc !== expectedFromUtc || row.requestedToUtc !== expectedToUtc ||
          row.candleSpacingVerified !== true
        )
      ) continue;

      const evaluations = artifact.evaluation?.windows ?? [];
      const evaluationKeys = new Set(evaluations.map((row) => `${row.window.id}|${row.symbol}`));
      if (
        artifact.evaluation?.candidateId !== candidate.candidateId ||
        artifact.evaluation?.paramsHash !== candidate.paramsHash ||
        artifact.evaluation?.timeframe !== input.protocol.timeframe ||
        input.protocol.symbols.some((symbol) => !artifact.evaluation?.symbols.includes(symbol)) ||
        evaluations.length !== expectedKeys.size || evaluationKeys.size !== expectedKeys.size ||
        [...expectedKeys].some((key) => !evaluationKeys.has(key)) ||
        evaluations.some((row) =>
          row.candidateId !== candidate.candidateId || row.paramsHash !== candidate.paramsHash ||
          row.timeframe !== input.protocol.timeframe ||
          !Number.isFinite(row.metrics.trades) || !Number.isFinite(row.metrics.mdd) ||
          !Number.isFinite(row.metrics.totalReturn)
        )
      ) continue;

      const sampleSufficient = evaluations.every(
        (row) => row.metrics.trades >= input.protocol.acceptance.minimumTradesPerSymbolPerFold,
      );
      const riskCriteriaPassed = evaluations.every(
        (row) => row.metrics.mdd >= input.protocol.acceptance.maximumDrawdown,
      );
      if (
        foldRun.sampleSufficient !== sampleSufficient ||
        foldRun.riskCriteriaPassed !== riskCriteriaPassed ||
        foldRun.status !== (sampleSufficient ? "evaluated" : "insufficient_evidence") ||
        holdoutRef !== walkForwardHoldoutEvidenceRef({
          jobId: expectedSearchJobId,
          paramsHash: candidate.paramsHash,
          evidenceRows,
        })
      ) continue;

      const readableIdentity = buildReadableStrategyIdentity(
        trial.params as Record<string, unknown>,
        candidate.paramsHash,
        {
          includeSuffix: false,
          symbol: input.protocol.symbols[0],
          timeframe: input.protocol.timeframe,
          comboAware: true,
        },
      );
      candidates.set(holdoutRef, {
        name: buildStrategyDisplayAlias({
          readableName: readableIdentity.readableName,
          paramsHash: candidate.paramsHash,
        }),
        symbols: [...input.protocol.symbols],
        timeframe: input.protocol.timeframe,
        paramsHash: candidate.paramsHash,
        ...(trial.searchSpaceId ? { searchSpaceId: trial.searchSpaceId } : {}),
      });
      results.set(holdoutRef, evaluations.map((row) => ({
        symbol: row.symbol,
        trades: row.metrics.trades,
        totalReturn: row.metrics.totalReturn,
        mdd: row.metrics.mdd,
        profitFactor: Number.isFinite(row.metrics.profitFactor)
          ? row.metrics.profitFactor
          : null,
      })));
    } catch {
      // Evidence that cannot be read or linked is deliberately omitted.
    }
  }
  return { candidates, results };
}

export async function handleResearchSummary(
  input: Record<string, unknown>,
  ctx: ToolContext,
) {
  const jobId = typeof input.jobId === "string" ? input.jobId : null;
  if (jobId) {
    const job = assertAgentSearchJobAccess(jobId, ctx, "read");
    const summary = readSavedResearchSummary(jobId);
    const plan = getSearchPlan(jobId);
    const trials = listSearchTrials(jobId, { readOnly: true });
    const executionProfile = getJobExecutionProfile(jobId);
    const dataEvidenceAttempts = listJobDataEvidenceAttempts(jobId);
    let heldOutArtifact = null;
    let heldOutArtifactReadFailed = false;
    try {
      heldOutArtifact = loadHeldOutValidationArtifact(jobId);
    } catch {
      heldOutArtifactReadFailed = true;
    }
    let candidateSetArtifact = null;
    let candidateSetArtifactReadFailed = false;
    try {
      candidateSetArtifact = loadHeldOutCandidateSetArtifact(jobId);
    } catch {
      candidateSetArtifactReadFailed = true;
    }
    let heldOutWindowPreviouslyExposed = false;
    let heldOutReuseAvailabilityUnavailable = false;
    const heldOutReservation = executionProfile?.heldOutValidationReservation;
    if (
      !heldOutArtifactReadFailed && job.ownerUserId && heldOutReservation &&
      (!heldOutArtifact || !heldOutArtifact.holdoutEvidence?.length)
    ) {
      try {
        const windows = heldOutReservation.windows?.length
          ? heldOutReservation.windows
          : [heldOutReservation.window];
        heldOutWindowPreviouslyExposed = isHeldOutValidationWindowPreviouslyExposed({
          ownerUserId: job.ownerUserId,
          jobId,
          symbols: heldOutReservation.symbols,
          timeframe: heldOutReservation.timeframe,
          windows,
        });
      } catch {
        heldOutReuseAvailabilityUnavailable = true;
      }
    }
    const heldOutValidation = projectAgentHeldOutValidation({
      jobId,
      jobOwnerUserId: job.ownerUserId ?? null,
      searchFinishedAt: job.finishedAt,
      job: getSearchJob(jobId, { readOnly: true }),
      executionProfile,
      dataEvidenceAttempts,
      artifact: heldOutArtifact,
      artifactReadFailed: heldOutArtifactReadFailed,
      previouslyExposed: heldOutWindowPreviouslyExposed,
      reuseAvailabilityUnavailable: heldOutReuseAvailabilityUnavailable,
      trials,
    });
    const heldOutCandidateSetValidation = projectAgentHeldOutCandidateSetValidation({
      artifact: candidateSetArtifact,
      artifactReadFailed: candidateSetArtifactReadFailed,
      job,
      jobOwnerUserId: job.ownerUserId ?? null,
      reservationId: executionProfile?.heldOutValidationReservation?.reservationId ?? null,
      summary,
      trials,
    });
    const walkForwardOwnerId = ctx.userId ?? null;
    let walkForwardProtocol: WalkForwardProtocol | null = null;
    let walkForwardRun: WalkForwardRunState | null = null;
    let walkForwardUnavailableReasonKo: string | null = null;
    if (walkForwardOwnerId) {
      try {
        walkForwardProtocol = getWalkForwardProtocol(jobId, walkForwardOwnerId);
      } catch {
        walkForwardUnavailableReasonKo = WALK_FORWARD_EVIDENCE_UNAVAILABLE_COPY;
      }
      if (walkForwardProtocol && !walkForwardUnavailableReasonKo) {
        try {
          walkForwardRun = getWalkForwardRunState(jobId, walkForwardOwnerId);
        } catch {
          walkForwardUnavailableReasonKo = WALK_FORWARD_EVIDENCE_UNAVAILABLE_COPY;
        }
      }
    }
    const verifiedWalkForwardEvidenceByHoldoutRef =
      walkForwardOwnerId && walkForwardProtocol && walkForwardRun && !walkForwardUnavailableReasonKo
        ? verifyWalkForwardHoldoutEvidenceRefs({
            jobId,
            ownerUserId: walkForwardOwnerId,
            protocol: walkForwardProtocol,
            run: walkForwardRun,
            sourceArtifact: heldOutArtifact,
            sourceArtifactReadFailed: heldOutArtifactReadFailed,
          })
        : { candidates: new Map(), results: new Map() };
    const walkForwardSearchGateSummaryByJobId = new Map<string, NonNullable<ReturnType<typeof summarizeWalkForwardSearchGateTrials>>>();
    if (
      walkForwardOwnerId && job.ownerUserId === walkForwardOwnerId &&
      walkForwardProtocol && walkForwardRun && !walkForwardUnavailableReasonKo
    ) {
      for (const [foldIndex, fold] of walkForwardRun.folds.entries()) {
        if (!fold.searchJobId) continue;
        const expectedSearchJobId = foldIndex === 0
          ? jobId
          : walkForwardChildJobId(walkForwardProtocol.protocolId, foldIndex);
        if (fold.searchJobId !== expectedSearchJobId) continue;
        const childJob = getSearchJob(fold.searchJobId, { readOnly: true });
        if (
          !childJob || childJob.id !== fold.searchJobId ||
          childJob.ownerUserId !== walkForwardOwnerId ||
          childJob.status !== "completed"
        ) continue;
        const childTrials = listSearchTrials(childJob.id, { readOnly: true });
        const summary = summarizeWalkForwardSearchGateTrials({
          jobId: childJob.id,
          expectedTrialCount: childJob.checkpoint.completedIterations,
          trials: childTrials,
          rankingCompatibilityGroup: walkForwardProtocol.rankingCompatibilityGroup,
        });
        if (summary) walkForwardSearchGateSummaryByJobId.set(childJob.id, summary);
      }
    }
    const walkForward = projectAgentWalkForwardEvidence({
      jobId,
      ownerUserId: job.ownerUserId,
      protocol: walkForwardUnavailableReasonKo ? null : walkForwardProtocol,
      run: walkForwardUnavailableReasonKo ? null : walkForwardRun,
      verifiedHoldoutEvidenceRefs: new Set(verifiedWalkForwardEvidenceByHoldoutRef.candidates.keys()),
      verifiedCandidateByHoldoutRef: verifiedWalkForwardEvidenceByHoldoutRef.candidates,
      verifiedResultsByHoldoutRef: verifiedWalkForwardEvidenceByHoldoutRef.results,
      searchGateSummaryByJobId: walkForwardSearchGateSummaryByJobId,
    });
    const walkForwardReservation = projectAgentWalkForwardReservation({
      jobId,
      ownerUserId: job.ownerUserId,
      protocol: walkForwardUnavailableReasonKo ? null : walkForwardProtocol,
    });
    const reportBacktestScanLimit = 100;
    let ownerReviewDispositionState:
      | { status: "available"; excludedCandidateTokens: string[] }
      | { status: "unavailable"; excludedCandidateTokens: string[] }
      | undefined;
    if (ctx.userId && ctx.userId === job.ownerUserId) {
      try {
        ownerReviewDispositionState = {
          status: "available",
          excludedCandidateTokens: listCandidateReviewDispositions(ctx.userId, jobId)
            .map((disposition) => candidateReviewToken(jobId, disposition)),
        };
      } catch {
        // Owner preference read failures fail closed for report shortlist/Paper preparation.
        ownerReviewDispositionState = { status: "unavailable", excludedCandidateTokens: [] };
      }
    }
    const researchOwnerUserId = job.ownerUserId?.trim() || null;
    const sourceStrategyResearchIdentity = new Map<string, {
      iteration: number | null;
      candidateParamsHash: string | null;
    }>();
    const sourceStrategies = researchOwnerUserId && researchOwnerUserId === ctx.userId
      ? listStrategies().flatMap((strategy) => {
          if (
            strategy.ownerUserId?.trim() !== researchOwnerUserId ||
            strategy.locked ||
            !canReadStoredStrategy(
              { userId: researchOwnerUserId, role: ctx.userRole ?? undefined },
              strategy,
            )
          ) return [];
          const provenance = parseStrategyExecutionProvenance(strategy.executionProvenance);
          if (provenance.kind === "invalid") return [];
          const structured = provenance.kind === "ok";
          const sourceResearchJobId = structured
            ? provenance.value.sourceResearchJobId ?? null
            : parseSourceResearchJobId(strategy.description);
          if (sourceResearchJobId !== jobId) return [];
          sourceStrategyResearchIdentity.set(strategy.id, {
            iteration: structured
              ? provenance.value.sourceIteration ?? null
              : parseSourceTrialIteration(strategy.description),
            candidateParamsHash: structured
              ? provenance.value.candidateParamsHash ?? null
              : strategy.sourceParamsHash ?? null,
          });
          return [strategy];
        })
      : [];
    const indexedBacktestRows = listSavedBacktests(reportBacktestScanLimit);
    const researchBacktestLookup = findResearchBacktestArtifacts({
      strategyIds: sourceStrategies.map((strategy) => strategy.id),
      ownerUserId: researchOwnerUserId ?? "",
      fallbackThreshold: reportBacktestScanLimit,
      limit: reportBacktestScanLimit,
    });
    const backtestRows = researchBacktestLookup.usedTargetedLookup
      ? researchBacktestLookup.runs
      : indexedBacktestRows;
    const backtestScanLimitReached = researchBacktestLookup.usedTargetedLookup
      ? researchBacktestLookup.limitReached
      : indexedBacktestRows.length >= reportBacktestScanLimit;
    const seenLinkedRunIds = new Set<string>();
    const linkedBacktests = backtestRows.flatMap((run) => {
      const candidateRunId = run.backtestRunId ?? run.id;
      if (seenLinkedRunIds.has(candidateRunId)) return [];
      if (summary.jobId !== jobId || summary.jobId !== job.id) return [];
      const strategyId = run.strategyId ?? run.report.strategyId;
      const strategy = sourceStrategies.find((item) => item.id === strategyId);
      if (
        !researchOwnerUserId ||
        !strategy ||
        strategy.ownerUserId?.trim() !== researchOwnerUserId ||
        !run.ownerUserId ||
        run.ownerUserId !== researchOwnerUserId
      ) return [];
      if ((run.sourceType ?? "user_backtest_run") !== "user_backtest_run" || run.status !== "completed") return [];
      if (
        run.report.strategyId !== strategy.id ||
        run.config.strategyId !== strategy.id ||
        !Array.isArray(run.config.symbols) ||
        !Array.isArray(run.report.symbols) ||
        typeof run.config.timeframe !== "string" ||
        typeof run.report.timeframe !== "string" ||
        (run.backtestRunId != null && run.backtestRunId !== run.id) ||
        (run.strategyId != null && run.strategyId !== run.report.strategyId) ||
        (run.strategyHash != null && run.strategyHash !== run.report.strategyHash) ||
        (run.sourceParamsHash != null && run.report.sourceParamsHash != null &&
          run.sourceParamsHash !== run.report.sourceParamsHash)
      ) return [];
      const configSymbols = [...run.config.symbols].map((symbol) => symbol.trim().toUpperCase()).sort();
      const reportSymbols = [...run.report.symbols].map((symbol) => symbol.trim().toUpperCase()).sort();
      if (
        configSymbols.length === 0 ||
        configSymbols.length !== reportSymbols.length ||
        configSymbols.some((symbol, index) => symbol !== reportSymbols[index]) ||
        run.config.timeframe.trim().toLowerCase() !== run.report.timeframe.trim().toLowerCase()
      ) return [];
      if (run.report.dataSource !== "binance") return [];
      const sourceIdentity = sourceStrategyResearchIdentity.get(strategy.id);
      const iteration = sourceIdentity?.iteration ?? null;
      if (iteration == null) return [];
      const candidate = summary.top10.find((item) =>
        item.sourceResearchJobId === jobId && item.iteration === iteration,
      );
      if (
        !candidate ||
        strategy.sourceParamsHash !== candidate.paramsHash ||
        sourceIdentity?.candidateParamsHash !== candidate.paramsHash
      ) return [];
      const runSourceParamsHash =
        run.sourceParamsHash ?? run.report.sourceParamsHash;
      const runStrategyHash = run.strategyHash ?? run.report.strategyHash;
      if (
        !runSourceParamsHash ||
        runSourceParamsHash !== candidate.paramsHash ||
        !strategy.strategyHash ||
        !runStrategyHash ||
        run.report.strategyHash !== runStrategyHash ||
        runStrategyHash !== strategy.strategyHash
      ) return [];
      seenLinkedRunIds.add(candidateRunId);
      return [{
        runId: candidateRunId,
        strategyId,
        iteration,
        paramsHash: candidate.paramsHash,
        createdAt: run.createdAt,
        status: run.status,
        totalReturn: run.report.totalReturn ?? null,
        mdd: run.report.mdd ?? null,
        tradeCount: run.report.tradeCount ?? null,
        profitFactor: run.report.profitFactor ?? null,
        totalCostUsdt: run.report.costs?.totalCostUsdt ?? null,
        dataSource: "binance" as const,
        feeRate: run.config.feeRate ?? null,
        slippageRate: run.config.slippageRate ?? null,
        fundingRate: run.config.fundingRate ?? null,
        applyFunding: run.config.applyFunding ?? null,
        applySpread: run.config.applySpread ?? null,
        spreadRate: run.config.spreadRate ?? null,
        costGuardK: run.config.costGuardK ?? null,
        dataVersion: run.dataVersion ?? null,
        engineVersion: run.engineVersion ?? null,
        symbols: [...run.report.symbols],
        timeframe: run.report.timeframe,
        fromOpenTime: run.config.fromOpenTime,
        toOpenTime: run.config.toOpenTime,
        actualFirstCandleTime: run.report.actualFirstCandleTime ?? null,
        actualLastCandleTime: run.report.actualLastCandleTime ?? null,
      }];
    });
    const searchEvidence = evidenceFromResearchSummary(summary, job.finishedAt);
    const evidence = [
      ...searchEvidence,
      ...evidenceFromLinkedBacktests(searchEvidence, linkedBacktests),
    ];
    const gaps = analyzeResearchGaps(evidence);
    const recommendation = recommendNextResearch(evidence, {
      searchFinalized: summary.outcome.isPresentedAsCompleted,
      stateExplanationKo: summary.outcome.detailKo,
    });
    let providerUsage = null;
    if (ctx.userId && job.ownerUserId === ctx.userId) {
      try {
        providerUsage = readProviderUsageSummaryForResearchJob(ctx.userId, jobId);
      } catch {
        providerUsage = unavailableProviderUsageResearchJobSummary();
      }
    }
    const report = buildAgentResearchReport({
      job,
      plan,
      summary,
      trials,
      executionProfile,
      dataEvidenceAttempts,
      heldOutValidation,
      heldOutCandidateSetValidation,
      walkForward,
      walkForwardReservation,
      walkForwardUnavailableReasonKo,
      providerUsage,
      ...(ownerReviewDispositionState ? { ownerReviewDispositionState } : {}),
      linkedBacktests,
      backtestScanLimit: reportBacktestScanLimit,
      backtestScanLimitReached,
    });
    if (
      ctx.sessionId && ctx.userId === job.ownerUserId &&
      job.status === "completed" && summary.outcome.isPresentedAsCompleted
    ) {
      completeAnalyzedResearchTask(ctx.sessionId, job.id);
    }
    return {
      source: "results",
      summary,
      report,
      brain: {
        evidence,
        gaps,
        recommendation,
        validation: validateResearchRecommendation(recommendation, evidence),
      },
    };
  }
  const workspace = await buildResearchWorkspaceSummary({
    context: ctx.lifecycleContext,
    entities: ctx.entityMemory,
    viewer: ctx.userId && ctx.userRole
      ? { userId: ctx.userId, role: ctx.userRole }
      : null,
  });
  return { source: "workspace", summary: workspace };
}

/**
 * Read-only comparison for the pair explicitly selected on the Search Compare
 * page. It reports campaign funnel/shared ranking-group evidence only; it does
 * not turn Search qualification into independent validation or execution approval.
 */
export async function handleResearchCompareJobs(
  input: Record<string, unknown>,
  ctx: ToolContext,
) {
  const leftJobId = typeof input.leftJobId === "string" ? input.leftJobId : "";
  const rightJobId = typeof input.rightJobId === "string" ? input.rightJobId : "";
  if (!leftJobId || !rightJobId) throw new Error("RESEARCH_COMPARE_PAIR_REQUIRED");
  if (leftJobId === rightJobId) throw new Error("RESEARCH_COMPARE_PAIR_MUST_DIFFER");

  // Each client-provided ID is independently authorized before any report read.
  const leftJob = assertAgentSearchJobAccess(leftJobId, ctx, "read");
  const rightJob = assertAgentSearchJobAccess(rightJobId, ctx, "read");
  const fetchedAt = new Date().toISOString();
  const facts: FactItem[] = [];
  const leftName = leftJob.searchName?.trim() || "기준 탐색";
  const rightName = rightJob.searchName?.trim() || "비교 탐색";
  facts.push({
    labelKo: "비교 대상",
    value: `${leftName} ↔ ${rightName}`,
    source: "strategy_search_jobs",
    fetchedAt,
  });

  if (
    isDemoJobId(leftJob.id) || isDemoJobId(rightJob.id) ||
    isDemoSearchName(leftName) || isDemoSearchName(rightName)
  ) {
    facts.push({
      labelKo: "비교 근거 상태",
      value: "예시 탐색은 실제 완료 연구 근거가 아니므로 AI 직원이 실제 연구 결과로 비교하지 않습니다.",
      source: "system_status",
      fetchedAt,
    });
    return { source: "demo_boundary", facts };
  }

  if (leftJob.status !== "completed" || rightJob.status !== "completed") {
    facts.push({
      labelKo: "비교 근거 상태",
      value: "두 탐색이 모두 정상 완료된 뒤에만 저장 결과를 비교할 수 있습니다.",
      source: "strategy_search_jobs",
      fetchedAt,
    });
    return { source: "incomplete_pair", facts };
  }

  const leftSummary = buildResearchResultsSummary(leftJobId);
  const rightSummary = buildResearchResultsSummary(rightJobId);
  const leftProfile = getJobExecutionProfile(leftJobId);
  const rightProfile = getJobExecutionProfile(rightJobId);
  const canonical = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (value && typeof value === "object") {
      return `{${Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
    }
    return JSON.stringify(value) ?? "undefined";
  };
  const leftSymbols = [...leftJob.config.symbols].map((value) => value.trim().toUpperCase()).sort();
  const rightSymbols = [...rightJob.config.symbols].map((value) => value.trim().toUpperCase()).sort();
  const sameSymbols = canonical(leftSymbols) === canonical(rightSymbols);
  const sameTimeframe = leftJob.config.timeframe.trim().toLowerCase() === rightJob.config.timeframe.trim().toLowerCase();
  const windowShape = (job: typeof leftJob) => job.config.evaluationWindows
    .map((window) => ({ fromOpenTime: window.fromOpenTime, toOpenTime: window.toOpenTime }))
    .sort((a, b) => a.fromOpenTime - b.fromOpenTime || a.toOpenTime - b.toOpenTime);
  const sameWindows = canonical(windowShape(leftJob)) === canonical(windowShape(rightJob));
  const sameCostModel = Boolean(leftProfile && rightProfile) &&
    canonical(leftProfile?.baseCostConfig) === canonical(rightProfile?.baseCostConfig);
  const samePassPolicy = Boolean(leftProfile && rightProfile) &&
    canonical(leftProfile?.passPolicy) === canonical(rightProfile?.passPolicy);
  const sameDataProvenance = Boolean(leftProfile && rightProfile) &&
    leftProfile?.dataRef.source === rightProfile?.dataRef.source &&
    leftProfile?.dataRef.availableFrom === rightProfile?.dataRef.availableFrom &&
    leftProfile?.dataRef.availableTo === rightProfile?.dataRef.availableTo &&
    leftJob.config.dataVersion === rightJob.config.dataVersion;
  const sameExecutionModel = Boolean(leftProfile && rightProfile) &&
    canonical(leftProfile?.eventSequenceCostModel ?? null) ===
      canonical(rightProfile?.eventSequenceCostModel ?? null);
  const sameRankingObjective = leftSummary.rankingObjective === rightSummary.rankingObjective;
  const leftGroups = new Set((leftSummary.rankingGroups ?? []).map((group) => group.rankingCompatibilityGroup));
  const rightGroups = new Set((rightSummary.rankingGroups ?? []).map((group) => group.rankingCompatibilityGroup));
  const sharedGroups = [...leftGroups].filter((group) => rightGroups.has(group)).sort();
  const incompatible: string[] = [];
  if (!sameSymbols) incompatible.push("심볼 구성이 다릅니다");
  if (!sameTimeframe) incompatible.push("타임프레임이 다릅니다");
  if (!sameWindows) incompatible.push("분석 구간이 다릅니다");
  if (!sameCostModel) incompatible.push("체결 비용 설정이 일치하지 않거나 확인되지 않습니다");
  if (!samePassPolicy) incompatible.push("합격 기준이 다릅니다");
  if (!sameDataProvenance) incompatible.push("시장 데이터 출처 또는 사용 가능 구간이 다릅니다");
  if (!sameExecutionModel) incompatible.push("평가 엔진 비용 모델이 다릅니다");
  if (!sameRankingObjective) incompatible.push("탐색 순위 기준이 다릅니다");
  if (sharedGroups.length === 0) incompatible.push("공통 평가 그룹이 없습니다");
  const directlyComparable = incompatible.length === 0;
  facts.push({
    labelKo: "직접 비교 가능성",
    value: directlyComparable
      ? "심볼·시간봉·분석 구간·비용 설정·순위 기준이 일치합니다. 아래 값은 저장된 탐색 요약 비교이며 독립 검증이나 실행 승인을 뜻하지 않습니다."
      : `성과를 같은 조건으로 직접 비교할 수 없습니다: ${incompatible.join(" · ")}. 아래 탐색 규모·단계 수는 각 저장 결과의 설명용 비교입니다.`,
    source: "strategy_search_jobs",
    fetchedAt,
  });
  for (const [name, summary] of [[leftName, leftSummary], [rightName, rightSummary]] as const) {
    facts.push({
      labelKo: `${name} · 평가 → 조건 통과 → 최종 적격`,
      value: `${summary.counts.evaluatedStrategies}회 평가 · ${summary.counts.stageBasicQualified}개 조건 통과 · ${summary.counts.stageFinalRecommendable}개 탐색 내 최종 적격`,
      source: "strategy_search_jobs",
      fetchedAt,
    });
  }
  if (sharedGroups.length > 0) {
    for (const groupId of sharedGroups) {
      const leftGroup = leftSummary.rankingGroups?.find((group) => group.rankingCompatibilityGroup === groupId);
      const rightGroup = rightSummary.rankingGroups?.find((group) => group.rankingCompatibilityGroup === groupId);
      facts.push({
        labelKo: `공통 평가 그룹 ${groupId}`,
        value: `기준 탐색의 탐색 내 최종 적격 후보 ${leftGroup?.bestFinalRecommendableCandidate ? "있음" : "없음"} · 비교 탐색 ${rightGroup?.bestFinalRecommendableCandidate ? "있음" : "없음"}. 이는 탐색 내부 분류이며 독립 검증·Paper 준비 자격·Live 권한을 뜻하지 않습니다.`,
        source: "strategy_search_jobs",
        fetchedAt,
      });
    }
  }
  return {
    source: "persisted_search_comparison",
    directlyComparable,
    incompatibilities: incompatible,
    sharedRankingGroups: sharedGroups,
    facts,
  };
}

/** Read-only comparison of two explicit qualified candidates in one Search. */
export async function handleResearchCompareCandidates(
  input: Record<string, unknown>,
  ctx: ToolContext,
) {
  const jobId = typeof input.jobId === "string" ? input.jobId : "";
  const candidateRankA = input.candidateRankA;
  const candidateRankB = input.candidateRankB;
  if (!jobId || !Number.isSafeInteger(candidateRankA) || !Number.isSafeInteger(candidateRankB) ||
    (candidateRankA as number) < 1 || (candidateRankA as number) > 10 ||
    (candidateRankB as number) < 1 || (candidateRankB as number) > 10 ||
    candidateRankA === candidateRankB) {
    throw new Error("RESEARCH_COMPARE_CANDIDATE_PAIR_INVALID");
  }
  const job = assertAgentSearchJobAccess(jobId, ctx, "read");
  const fetchedAt = new Date().toISOString();
  const name = job.searchName?.trim() || "선택 탐색";
  if (job.status !== "completed") {
    return {
      source: "incomplete_candidate_comparison",
      facts: [{
        labelKo: "후보 비교 근거 상태",
        value: "탐색이 완료된 뒤에만 저장 후보를 비교할 수 있습니다.",
        source: "strategy_search_jobs" as const,
        fetchedAt,
      }],
    };
  }
  if (isDemoJobId(job.id) || isDemoSearchName(name)) {
    return {
      source: "demo_boundary",
      facts: [{
        labelKo: "후보 비교 근거 상태",
        value: "예시 탐색은 실제 연구 결과가 아니므로 후보 성과 비교에 사용하지 않습니다.",
        source: "system_status" as const,
        fetchedAt,
      }],
    };
  }

  const summary = buildResearchResultsSummary(jobId);
  const selected = [candidateRankA as number, candidateRankB as number].map((rank) => ({
    rank,
    card: summary.top10[rank - 1] ?? null,
  }));
  if (selected.some(({ card }) => !card?.finalRecommendable)) {
    return {
      source: "candidate_not_qualified",
      facts: [{
        labelKo: "후보 비교 근거 상태",
        value: "두 후보가 모두 같은 완료 탐색의 최종 적격 목록에 있어야 직접 비교할 수 있습니다.",
        source: "strategy_search_jobs" as const,
        fetchedAt,
      }],
    };
  }
  const symbolSet = [...new Set(job.config.symbols.map((symbol) => symbol.trim().toUpperCase()).filter(Boolean))];
  if (symbolSet.length !== 1) {
    return {
      source: "candidate_comparison_insufficient_evidence",
      recommendationEligible: false,
      facts: [{
        labelKo: "후보 비교 근거 상태",
        value: "여러 심볼을 하나의 지표로 합치지 않습니다. 심볼별 저장 결과를 Results에서 각각 확인해 주세요.",
        source: "strategy_search_jobs" as const,
        fetchedAt,
      }],
    };
  }
  const requiredWindowRows = selected.map(({ card }) => (card!.marketResults ?? [])
    .filter((row) => row.symbol.trim().toUpperCase() === symbolSet[0] && row.requiredForPass === true)
    .filter((row) => typeof row.windowId === "string" && row.windowId.length > 0));
  const windowKeys = requiredWindowRows.map((rows) => rows.map((row) => row.windowId!).sort());
  const uniqueWindowKeys = requiredWindowRows.every((rows, index) =>
    new Set(windowKeys[index]).size === rows.length,
  );
  const sameWindows = uniqueWindowKeys && windowKeys[0]!.length > 0 &&
    JSON.stringify(windowKeys[0]) === JSON.stringify(windowKeys[1]);
  const completeWindows = requiredWindowRows.every((rows) => rows.every((row) =>
    typeof row.totalReturn === "number" && Number.isFinite(row.totalReturn) &&
    typeof row.mdd === "number" && Number.isFinite(row.mdd) && row.mdd <= 0 &&
    typeof row.trades === "number" && Number.isFinite(row.trades) && row.trades > 0,
  ));
  const sameGroup = Boolean(selected[0]!.card!.rankingCompatibilityGroup) &&
    selected[0]!.card!.rankingCompatibilityGroup === selected[1]!.card!.rankingCompatibilityGroup;
  if (!sameWindows || !completeWindows || !sameGroup) {
    return {
      source: "candidate_comparison_insufficient_evidence",
      recommendationEligible: false,
      facts: [{
        labelKo: "후보 비교 근거 상태",
        value: "후보별 동일 구간의 완전한 수익률·MDD·거래 표본과 같은 평가 그룹을 확인하지 못해 직접 비교를 보류했습니다.",
        source: "strategy_search_jobs" as const,
        fetchedAt,
      }],
    };
  }
  const formatPercent = (value: number | null | undefined) =>
    typeof value === "number" && Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : "확인 불가";
  const formatCount = (value: number | null | undefined) =>
    typeof value === "number" && Number.isFinite(value) ? `${value}회` : "확인 불가";
  const facts: FactItem[] = [{
    labelKo: "비교 범위",
    value: `${name} · 동일한 탐색 평가 내 후보 ${candidateRankA}번과 ${candidateRankB}번. 아래 값은 탐색 평가 근거이며 독립 검증, 추천, Paper/Live 승인 또는 미래 성과를 뜻하지 않습니다.`,
    source: "strategy_search_jobs",
    fetchedAt,
  }];
  for (let index = 0; index < selected.length; index += 1) {
    const { rank, card } = selected[index]!;
    for (const row of requiredWindowRows[index]!) {
      facts.push({
        labelKo: `후보 ${rank} · ${row.windowLabel?.trim() || row.windowId}`,
        value: `${row.symbol} ${card!.timeframe} · 탐색 평가 수익률 ${formatPercent(row.totalReturn)} · 탐색 평가 MDD ${formatPercent(row.mdd)} · 거래 ${formatCount(row.trades)}`,
        source: "strategy_search_jobs",
        fetchedAt,
      });
    }
  }
  const rowsA = new Map(requiredWindowRows[0]!.map((row) => [row.windowId!, row]));
  const rowsB = new Map(requiredWindowRows[1]!.map((row) => [row.windowId!, row]));
  const noWorseA = [...rowsA.keys()].every((key) => rowsA.get(key)!.totalReturn! >= rowsB.get(key)!.totalReturn! &&
    Math.abs(rowsA.get(key)!.mdd!) <= Math.abs(rowsB.get(key)!.mdd!));
  const noWorseB = [...rowsB.keys()].every((key) => rowsB.get(key)!.totalReturn! >= rowsA.get(key)!.totalReturn! &&
    Math.abs(rowsB.get(key)!.mdd!) <= Math.abs(rowsA.get(key)!.mdd!));
  const strictlyBetterA = [...rowsA.keys()].some((key) => rowsA.get(key)!.totalReturn! > rowsB.get(key)!.totalReturn! ||
    Math.abs(rowsA.get(key)!.mdd!) < Math.abs(rowsB.get(key)!.mdd!));
  const strictlyBetterB = [...rowsB.keys()].some((key) => rowsB.get(key)!.totalReturn! > rowsA.get(key)!.totalReturn! ||
    Math.abs(rowsB.get(key)!.mdd!) < Math.abs(rowsA.get(key)!.mdd!));
  const dominatingRank = noWorseA && strictlyBetterA
    ? candidateRankA as number
    : noWorseB && strictlyBetterB ? candidateRankB as number : null;
  facts.push({
    labelKo: "탐색 내 비교 결과",
    value: `${dominatingRank == null
      ? "필수 평가 구간 전체에서 수익률과 MDD를 함께 봤을 때 한 후보가 다른 후보보다 모두 낫다고 확인되지 않았습니다."
      : `후보 ${dominatingRank}번은 비교한 필수 평가 구간 전체에서 다른 후보보다 수익률과 MDD 모두 열세가 없는 탐색 내 결과를 보였습니다.`} 이는 탐색 내부 비교이며 독립 검증, 우승자 선정, 추천 또는 실행 승인이 아닙니다.`,
    source: "strategy_search_jobs",
    fetchedAt,
  });
  return {
    source: "persisted_candidate_comparison",
    pairwiseDominatingCandidateRank: dominatingRank,
    recommendationEligible: false,
    facts,
  };
}

export async function handleMemoryRecall(
  input: Record<string, unknown>,
  ctx: ToolContext,
) {
  if (!ctx.sessionId) return { entries: [], reasonKo: "연결된 직원 세션이 없습니다." };
  const query = typeof input.query === "string" ? input.query.trim() : "";
  const limit = typeof input.limit === "number" ? input.limit : 10;
  return {
    entries: searchVerifiedMemory(ctx.sessionId, query, limit),
    evidenceRequired: true,
  };
}

export async function handleMemoryExport(
  _input: Record<string, unknown>,
  ctx: ToolContext,
) {
  if (!ctx.sessionId) return { version: 1, sessionId: null, records: [] };
  return exportVerifiedMemory(ctx.sessionId);
}

/** Exported for tests that want to verify lifecycle helper wiring. */
export function inferLifecycleFromFacts(facts: FactItem[]) {
  return inferLifecycleStage(facts);
}
