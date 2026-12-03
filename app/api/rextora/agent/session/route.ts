/**
 * GET /api/rextora/agent/session?sessionId=
 * PATCH /api/rextora/agent/session
 * Read/write only — no execution.
 */

import { NextResponse } from "next/server";
import {
  ensureAgentSession,
  getAgentSession,
  patchAgentSession,
} from "@/src/lib/rextora/agent/v2/session/sessionStore";
import { resolveOwnedAgentSessionId } from "@/src/lib/rextora/agent/v2/session/sessionPersistence";
import type { SessionPatchRequest } from "@/src/lib/rextora/agent/v2/session/sessionTypes";
import { readTaskLedger } from "@/src/lib/rextora/agent/v2/tasks";
import { TERMINAL_TASK_STATES } from "@/src/lib/rextora/agent/v2/tasks/taskTypes";
import {
  readActivePaperStatus,
  readTaskEngineStatuses,
} from "@/src/lib/rextora/agent/v2/lifecycle/engineStatusReadModel";
import {
  reconcileAuthoritativeLifecycle,
  recoverLifecycleFromEvents,
} from "@/src/lib/rextora/agent/v2/lifecycle/lifecycleService";
import {
  denyUnlessPermitted,
  denyUnlessAuthenticated,
  requireAuthenticatedUser,
} from "@/src/lib/rextora/auth/requireUser";
import { factsFromResearchReport } from "@/src/lib/rextora/agent/agentDataFetcher";
import { emptyEntityMemory } from "@/src/lib/rextora/agent/conversationContext";
import {
  handleResearchCompareCandidates,
  handleResearchSummary,
} from "@/src/lib/rextora/agent/v2/tools/readHandlers";
import { buildDecisionContext } from "@/src/lib/rextora/agent/decisionContext";
import { buildResearchWorkspaceSummary } from "@/src/lib/rextora/agent/researchWorkspace";
import { buildMissionTimeline } from "@/src/lib/rextora/agent/missionTimeline";
import { createToolContext } from "@/src/lib/rextora/agent/v2/tools/toolContext";
import { assertAgentSearchJobAccess } from "@/src/lib/rextora/agent/v2/tools/searchResourceAccess";
import { projectCustomerResearchReport } from "@/src/lib/rextora/agent/v2/research/researchReport";
import {
  projectConversationApprovalClaims,
  projectLastSessionExecution,
  projectSessionPendingPlan,
  projectPendingSessionApprovalForOwner,
} from "@/src/lib/rextora/agent/v2/session/sessionApprovalProjection";
import type {
  AgentSessionRecord,
  ConversationHistoryPage,
  PersistedConversationTurn,
} from "@/src/lib/rextora/agent/v2/session/sessionTypes";
import {
  historicalResearchReportTurns,
  preservePersistedResearchReportTurns,
} from "@/src/lib/rextora/agent/v2/session/workspaceMerge";
import type { RextoraRole } from "@/src/lib/rextora/auth/authTypes";

const CONVERSATION_TURN_PAGE_SIZE = 50;
const SESSION_RECOVERY_ERRORS = new Set([
  "AGENT_SESSION_INCONSISTENT_SNAPSHOT",
  "AGENT_SESSION_INCONSISTENT_TURNS",
]);

function isSessionRecoveryRequired(error: unknown): boolean {
  return error instanceof Error && SESSION_RECOVERY_ERRORS.has(error.message);
}

function conversationPage(
  turns: PersistedConversationTurn[],
  beforeTurnId: string | null = null,
): { turns: PersistedConversationTurn[]; history: ConversationHistoryPage } {
  const cursorIndex = beforeTurnId
    ? turns.findIndex((turn) => turn.id === beforeTurnId)
    : turns.length;
  if (beforeTurnId && cursorIndex < 0) throw new Error("CONVERSATION_CURSOR_NOT_FOUND");
  const end = cursorIndex;
  const start = Math.max(0, end - CONVERSATION_TURN_PAGE_SIZE);
  const page = turns.slice(start, end);
  return {
    turns: page,
    history: {
      totalTurns: turns.length,
      hasOlder: start > 0,
      oldestTurnId: page[0]?.id ?? null,
    },
  };
}

function latestConversationPage(session: AgentSessionRecord): {
  session: AgentSessionRecord;
  history: ConversationHistoryPage;
} {
  const page = conversationPage(session.conversationTurns);
  return {
    session: { ...session, conversationTurns: page.turns },
    history: page.history,
  };
}

function stripUnverifiedResearchClaims(
  turn: PersistedConversationTurn,
): PersistedConversationTurn {
  if (!turn.response) return turn;
  const response = turn.response;
  return {
    ...turn,
    response: {
      ...response,
      intentType: "research_analysis",
      conclusionKo: "연결된 저장 탐색 작업을 확인할 수 없습니다.",
      explanationKo: "작업 소유권이나 저장 증거를 확인하지 못해 이전 연구 수치와 결론을 표시하지 않습니다.",
      interpretationKo: "",
      recommendedActionKo: undefined,
      interpretationSource: "local",
      researchReport: null,
      facts: [],
      decision: null,
      actions: [],
      proposedAction: null,
      plan: null,
      workspace: null,
      researchHypotheses: [],
      executionResult: null,
      followUpSuggestions: [],
      missionTimeline: null,
      scope: { route: null, jobId: null },
    },
  };
}

function applyAuthoritativeApprovalProjection(
  session: AgentSessionRecord,
  ownerUserId: string,
): AgentSessionRecord {
  const planCandidate = session.pendingPlan ?? session.entityMemory?.pendingPlan ?? null;
  const projectedPlan = projectSessionPendingPlan(planCandidate, ownerUserId);
  const approval = projectPendingSessionApprovalForOwner({
    sessionId: session.sessionId,
    ownerUserId,
    candidatePlan: projectedPlan,
  });
  const lastTurnByApprovalId = new Map<string, number>();
  session.conversationTurns.forEach((turn, index) => {
    const response = turn.response;
    const approvalId = response?.proposedAction?.actionId ??
      response?.executionResult?.commandId?.replace(/^approval_receipt_/, "");
    if (approvalId) lastTurnByApprovalId.set(approvalId, index);
  });
  return {
    ...session,
    conversationTurns: session.conversationTurns.map((turn, index) =>
      projectConversationApprovalClaims(turn, session.sessionId, ownerUserId, {
        showExecutionReceipt: (() => {
          const approvalId = turn.response?.proposedAction?.actionId ??
            turn.response?.executionResult?.commandId?.replace(/^approval_receipt_/, "");
          return !approvalId || lastTurnByApprovalId.get(approvalId) === index;
        })(),
      }),
    ),
    pendingApproval: approval,
    workspace: {
      ...session.workspace,
      pendingApprovals: approval ? [approval] : [],
    },
    entityMemory: session.entityMemory || approval || projectedPlan
      ? {
          ...(session.entityMemory ?? emptyEntityMemory()),
          pendingProposedAction: approval,
          pendingPlan: projectedPlan,
        }
      : null,
    pendingPlan: projectedPlan,
    lastExecution: projectLastSessionExecution(session.sessionId),
  };
}

async function refreshWorkspaceProjection(
  session: AgentSessionRecord,
  actor: { userId: string; role: RextoraRole },
): Promise<AgentSessionRecord> {
  const storedWorkspace = session.workspace;
  // The current owner-authorized task is the source of mission execution
  // identity. Workspace IDs are client/session navigation context and may be
  // stale after a task switch, so they must not override linked engine refs.
  const ledger = readTaskLedger(session.sessionId);
  const currentTask = [...ledger.tasks].reverse().find((item) => !TERMINAL_TASK_STATES.has(item.state))
    ?? ledger.tasks.at(-1)
    ?? null;
  const taskEngineStatuses = currentTask
    ? readTaskEngineStatuses(currentTask, actor)
    : null;
  const verifiedWorkspace = await buildResearchWorkspaceSummary({
    context: {
      route: storedWorkspace.currentPage ?? storedWorkspace.lastRoute,
      strategyId:
        storedWorkspace.currentStrategyId ?? session.entityMemory?.strategyId,
      jobId:
        taskEngineStatuses?.search?.id ??
        storedWorkspace.currentSearchJobId ?? session.entityMemory?.jobId,
      runId:
        taskEngineStatuses?.backtest?.id ??
        storedWorkspace.currentBacktestRunId ?? session.entityMemory?.runId,
      paperSessionId:
        storedWorkspace.currentPaperSessionId ?? session.entityMemory?.paperSessionId,
      symbol: storedWorkspace.currentSymbol ?? session.entityMemory?.symbol,
      timeframe:
        storedWorkspace.currentTimeframe ?? session.entityMemory?.timeframe,
    },
    entities: session.entityMemory,
    viewer: actor,
  });
  const projected = {
    ...session,
    workspace: {
      ...storedWorkspace,
      researchWorkspace: verifiedWorkspace,
    },
  };
  return {
    ...projected,
    // Persisted timeline fields are client snapshots. Rebuild from the fresh
    // owner-scoped workspace so legacy claims cannot survive a read or write.
    missionTimeline: buildMissionTimeline({
      entities: projected.entityMemory,
      workspace: verifiedWorkspace,
      pendingAction:
        projected.pendingApproval ?? projected.entityMemory?.pendingProposedAction,
      pendingPlan:
        projected.pendingPlan ?? projected.entityMemory?.pendingPlan,
    }),
  };
}

/** Replace browser-supplied report snapshots and research facts with a fresh,
 * owner-authorized projection from the persisted Search job and evidence. */
async function canonicalizeResearchTurns(
  turns: PersistedConversationTurn[] | undefined,
  actor: { userId: string; role: RextoraRole },
  immutableStoredReports: PersistedConversationTurn[] = [],
): Promise<PersistedConversationTurn[] | undefined> {
  if (!turns) return turns;
  const storedReportsById = new Map(immutableStoredReports
    .filter((turn) => Boolean(turn.response?.researchReport))
    .map((turn) => [turn.id, turn]));
  const reportByJob = new Map<string, ReturnType<typeof handleResearchSummary>>();
  const candidateComparisonByKey = new Map<string, ReturnType<typeof handleResearchCompareCandidates>>();
  return Promise.all(turns.map(async (turn) => {
    const persistedSnapshot = storedReportsById.get(turn.id);
    if (persistedSnapshot) {
      const persistedJobId = typeof persistedSnapshot.response?.scope?.jobId === "string"
        ? persistedSnapshot.response.scope.jobId.trim()
        : "";
      if (!persistedJobId) return stripUnverifiedResearchClaims(persistedSnapshot);
      try {
        assertAgentSearchJobAccess(
          persistedJobId,
          createToolContext({
            sessionId: null,
            userId: actor.userId,
            userRole: actor.role,
          }),
          "read",
        );
        // Preserve the immutable report snapshot only while its current
        // owner-authorized Search evidence still exists. If it was deleted or
        // access is no longer valid, the stored snapshot remains on disk but
        // this customer projection must not expose stale metrics or links.
        return persistedSnapshot;
      } catch {
        return stripUnverifiedResearchClaims(persistedSnapshot);
      }
    }
    const response = turn.response;
    if (!response) return turn;
    const hasResearchClaims = response.researchReport != null ||
      (typeof response.scope?.route === "string" && response.scope.route.includes("strategy-search")) ||
      response.intentType === "research_analysis" ||
      (Array.isArray(response.facts) && response.facts.some(
        (fact) => fact?.source === "strategy_search_jobs",
      ));
    if (!hasResearchClaims) return turn;
    const jobId = typeof response.scope?.jobId === "string"
      ? response.scope.jobId.trim()
      : "";
    if (!jobId) return stripUnverifiedResearchClaims(turn);

    try {
      const isCandidateComparison = response.intentType === "compare_strategies" &&
        Array.isArray(response.facts) &&
        response.facts.some((fact) => fact?.labelKo === "비교 범위") &&
        response.facts.some((fact) => fact?.labelKo === "탐색 내 비교 결과");
      if (isCandidateComparison) {
        const candidateRanks = [...new Set(response.facts.flatMap((fact) => {
          const match = /^후보\s+(\d+)\s+·\s+/.exec(fact.labelKo);
          if (!match) return [];
          const rank = Number(match[1]);
          return Number.isSafeInteger(rank) && rank >= 1 && rank <= 10 ? [rank] : [];
        }))];
        if (candidateRanks.length !== 2) return stripUnverifiedResearchClaims(turn);
        const comparisonKey = `${jobId}:${candidateRanks.slice().sort((a, b) => a - b).join(":" )}`;
        let comparisonPromise = candidateComparisonByKey.get(comparisonKey);
        if (!comparisonPromise) {
          comparisonPromise = handleResearchCompareCandidates(
            { jobId, candidateRankA: candidateRanks[0], candidateRankB: candidateRanks[1] },
            createToolContext({
              sessionId: null,
              userId: actor.userId,
              userRole: actor.role,
            }),
          );
          candidateComparisonByKey.set(comparisonKey, comparisonPromise);
        }
        const comparison = await comparisonPromise;
        if (comparison.source !== "persisted_candidate_comparison" || !comparison.facts.length) {
          return stripUnverifiedResearchClaims(turn);
        }
        const trustedFacts = comparison.facts;
        const decision = buildDecisionContext("compare_strategies", trustedFacts);
        return {
          ...turn,
          response: {
            ...response,
            intentType: "compare_strategies",
            conclusionKo: decision.conclusionKo,
            explanationKo: decision.explanationKo,
            interpretationKo: `${decision.conclusionKo}\n\n${decision.explanationKo}`,
            interpretationSource: "local",
            decision: null,
            researchReport: null,
            facts: trustedFacts,
            actions: [],
            proposedAction: null,
            plan: null,
            workspace: null,
            researchHypotheses: [],
            scope: { ...response.scope, route: "/ai-desk", jobId },
          },
        };
      }

      let reportPromise = reportByJob.get(jobId);
      if (!reportPromise) {
        reportPromise = handleResearchSummary(
          { jobId },
          createToolContext({
            sessionId: null,
            userId: actor.userId,
            userRole: actor.role,
          }),
        );
        reportByJob.set(jobId, reportPromise);
      }
      const result = await reportPromise;
      if (result.source !== "results" || !result.report) {
        return stripUnverifiedResearchClaims(turn);
      }
      const trustedFacts = factsFromResearchReport(result.report);
      return {
        ...turn,
        response: {
          ...response,
          intentType: "research_analysis",
          conclusionKo: result.report.outcome.detailKo,
          explanationKo: [
            `저장 실험 기록 ${result.report.experiments.persistedTrialCount}개 · 평가 ${result.report.experiments.evaluatedCount ?? "확인 불가"}개 · 탐색 내부 게이트 통과 ${result.report.experiments.gatePassedCount}개`,
            result.report.recommendation.nextActionKo,
          ].filter(Boolean).join(". "),
          interpretationKo: result.report.outcome.detailKo,
          interpretationSource: "local",
          decision: null,
          researchReport: projectCustomerResearchReport(result.report),
          facts: trustedFacts,
          actions: [],
          proposedAction: null,
          plan: null,
          workspace: null,
          researchHypotheses: [],
          scope: {
            route: "/strategy-search",
            jobId,
            symbol: result.report.scope.symbols[0] ?? null,
            timeframe: result.report.scope.timeframe,
          },
        },
      };
    } catch {
      return stripUnverifiedResearchClaims(turn);
    }
  }));
}

export async function GET(req: Request) {
  const denied = await denyUnlessAuthenticated(req);
  if (denied) return denied;
  const auth = requireAuthenticatedUser(req);
  if (!auth.ok) return auth.response;

  try {
    const url = new URL(req.url);
    const sessionId = url.searchParams.get("sessionId");
    if (!sessionId) {
      return NextResponse.json(
        { ok: false, error: "sessionId required" },
        { status: 400 },
      );
    }
    const id = resolveOwnedAgentSessionId(sessionId, auth.user.userId);
    // Rebuild task projections from the integrity-checked, owner-scoped event
    // log before asking authoritative engine stores for any newer state.
    recoverLifecycleFromEvents(id);
    const loadedSession = applyAuthoritativeApprovalProjection(
      ensureAgentSession(id),
      auth.user.userId,
    );
    // Rebuild persisted research claims from the current owner-authorized Search
    // evidence on every read. This keeps older session snapshots compatible
    // with new report fields and prevents stale client projections after reload.
    const selectedPage = conversationPage(
      loadedSession.conversationTurns,
      url.searchParams.get("beforeTurnId"),
    );
    const canonicalTurns = await canonicalizeResearchTurns(
      selectedPage.turns,
      { userId: auth.user.userId, role: auth.user.role },
      historicalResearchReportTurns(loadedSession.conversationTurns),
    );
    const session = canonicalTurns
      ? { ...loadedSession, conversationTurns: canonicalTurns }
      : loadedSession;
    const ledger = readTaskLedger(id);
    let task = [...ledger.tasks].reverse().find((item) => !TERMINAL_TASK_STATES.has(item.state))
      ?? ledger.tasks.at(-1)
      ?? null;
    if (task) {
      const engineStatuses = readTaskEngineStatuses(task, {
        userId: auth.user.userId,
        role: auth.user.role,
      });
      if (!TERMINAL_TASK_STATES.has(task.state) && engineStatuses.search) {
        const { id: jobId, status, progress } = engineStatuses.search;
        // A browser/session reload may be the first observer after the server
        // watcher was lost. Reconcile only authoritative, owner-checked states
        // that have an unambiguous task-lifecycle equivalent; queued and
        // interrupted jobs retain their current task state.
        if (["running", "pause_requested", "paused", "completed", "failed", "cancelled", "interrupted"].includes(status)) {
          reconcileAuthoritativeLifecycle({
            sessionId: id,
            search: [{
              id: jobId,
              status: status === "pause_requested" ? "running" : status,
              progress: progress ?? undefined,
              taskId: task.taskId,
            }],
          });
          task = readTaskLedger(id).tasks.find((item) => item.taskId === task?.taskId) ?? task;
        }
      }
      if (
        !TERMINAL_TASK_STATES.has(task.state) && engineStatuses.backtest &&
        ["completed", "failed", "cancelled"].includes(engineStatuses.backtest.status)
      ) {
        // Backtest results are immutable, owner-checked records. Reconcile only
        // their terminal status so a lost result, failure, or cancellation
        // event cannot leave an AI task stuck in its executing state.
        reconcileAuthoritativeLifecycle({
          sessionId: id,
          backtests: [{
            id: engineStatuses.backtest.id,
            status: engineStatuses.backtest.status,
          }],
        });
        task = readTaskLedger(id).tasks.find((item) => item.taskId === task?.taskId) ?? task;
      }
      if (
        !TERMINAL_TASK_STATES.has(task.state) && engineStatuses.paper &&
        ["pending_approval", "ready", "active", "paused", "risk_halted", "stopped", "failed"].includes(engineStatuses.paper.status)
      ) {
        // Recover the task projection from the owner-authorized Paper store if
        // the process stopped after a Paper transition but before the task
        // ledger was updated. Risk halts map to a distinct needs-attention
        // state, never to an ordinary pause or a completed task.
        reconcileAuthoritativeLifecycle({
          sessionId: id,
          paper: [{ id: engineStatuses.paper.id, status: engineStatuses.paper.status }],
        });
        task = readTaskLedger(id).tasks.find((item) => item.taskId === task?.taskId) ?? task;
      }
      session.taskQueueSummary = {
        pendingCommandCount: task.state === "awaiting_approval" ? 1 : 0,
        activeJobId: engineStatuses.search?.id ?? null,
        lastCommandId: task.taskId,
        engineStatuses,
        summaryKo: task.engineRefs.searchJobId && !engineStatuses.search
          ? "연결된 탐색 기록을 확인할 수 없어 과거 결과를 표시하지 않습니다."
          : ({
          idle: "현재 진행 중인 작업이 없습니다.",
          planning: "현재 계획을 준비하고 있습니다.",
          awaiting_approval: "현재 계획이 승인을 기다리고 있습니다.",
          executing: "승인된 작업을 실행하고 있습니다.",
          monitoring: "현재 작업의 진행 상황을 확인하고 있습니다.",
          paused: "현재 작업이 일시 정지되어 있습니다.",
          needs_attention: "모의매매가 위험 한도로 중지되어 검토가 필요합니다.",
          outcome_unknown: "승인된 작업의 실행 결과를 확인하지 못해 상태 확인이 필요합니다.",
          analyzing: "완료된 결과를 분석할 준비가 됐습니다.",
          interrupted: "탐색 작업이 중단되어 재개 또는 검토가 필요합니다.",
          completed: "현재 작업이 완료됐습니다.",
          cancelled: "현재 작업이 취소됐습니다.",
          failed: "현재 작업을 완료하지 못했습니다.",
        } as const)[task.state],
      };
    } else {
      // Do not echo a stale or client-persisted queue summary when no server
      // task exists for this owner-scoped session.
      session.taskQueueSummary = {
        pendingCommandCount: 0,
        activeJobId: null,
        lastCommandId: null,
        summaryKo: "현재 진행 중인 작업이 없습니다.",
        engineStatuses: null,
      };
    }
    const sessionWithFreshWorkspace = await refreshWorkspaceProjection(session, {
      userId: auth.user.userId,
      role: auth.user.role,
    });
    return NextResponse.json({
      ok: true,
      session: sessionWithFreshWorkspace,
      conversationHistory: selectedPage.history,
      activePaperStatus: readActivePaperStatus({
        userId: auth.user.userId,
        role: auth.user.role,
      }),
      source: "server" as const,
    });
  } catch (err) {
    if (isSessionRecoveryRequired(err)) {
      return NextResponse.json({ ok: false, error: "SESSION_RECOVERY_REQUIRED" }, { status: 409 });
    }
    const message = err instanceof Error ? err.message : "SESSION_READ_FAILED";
    const status = message === "INVALID_SESSION_ID" || message === "CONVERSATION_CURSOR_NOT_FOUND" ? 400 : 500;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}

export async function PATCH(req: Request) {
  const denied = await denyUnlessPermitted(req, "agent:operate");
  if (denied) return denied;
  const auth = requireAuthenticatedUser(req);
  if (!auth.ok) return auth.response;
  try {
    const body = (await req.json()) as SessionPatchRequest;
    if (!body?.sessionId || typeof body.updatedAt !== "string") {
      return NextResponse.json(
        { ok: false, error: "sessionId and updatedAt required" },
        { status: 400 },
      );
    }
    const sessionId = resolveOwnedAgentSessionId(body.sessionId, auth.user.userId);
    const planCandidate = body.pendingPlan ?? body.entityMemory?.pendingPlan ?? null;
    const projectedPlan = projectSessionPendingPlan(planCandidate, auth.user.userId);
    const approval = projectPendingSessionApprovalForOwner({
      sessionId,
      ownerUserId: auth.user.userId,
      candidatePlan: projectedPlan,
    });
    const execution = projectLastSessionExecution(sessionId);
    const existingSession = getAgentSession(sessionId);
    const preservedTurns = preservePersistedResearchReportTurns(
      body.conversationTurns,
      existingSession?.conversationTurns ?? [],
    );
    const researchCanonicalTurns = await canonicalizeResearchTurns(
      preservedTurns,
      { userId: auth.user.userId, role: auth.user.role },
      existingSession?.conversationTurns ?? [],
    );
    const conversationTurns = researchCanonicalTurns?.map((turn) =>
      projectConversationApprovalClaims(turn, sessionId, auth.user.userId),
    );
    const result = patchAgentSession({
      ...body,
      conversationTurns,
      ...(body.pendingApproval !== undefined ? { pendingApproval: approval } : {}),
      ...(body.workspace?.pendingApprovals !== undefined
        ? { workspace: { ...body.workspace, pendingApprovals: approval ? [approval] : [] } }
        : {}),
      ...(body.entityMemory !== undefined && body.entityMemory !== null
        ? {
            entityMemory: {
              ...body.entityMemory,
              pendingProposedAction: approval,
              pendingPlan: projectSessionPendingPlan(
                body.entityMemory.pendingPlan,
                auth.user.userId,
              ),
            },
          }
        : {}),
      ...(body.pendingPlan !== undefined
        ? { pendingPlan: projectSessionPendingPlan(body.pendingPlan, auth.user.userId) }
        : {}),
      ...(body.lastExecution !== undefined ? { lastExecution: execution } : {}),
      sessionId,
    });
    const projectedSession = applyAuthoritativeApprovalProjection(
      result.session,
      auth.user.userId,
    );
    const session = await refreshWorkspaceProjection(projectedSession, {
      userId: auth.user.userId,
      role: auth.user.role,
    });
    const responsePage = latestConversationPage(session);
    return NextResponse.json({
      ...result,
      session: responsePage.session,
      conversationHistory: responsePage.history,
    });
  } catch (err) {
    if (isSessionRecoveryRequired(err)) {
      return NextResponse.json({ ok: false, error: "SESSION_RECOVERY_REQUIRED" }, { status: 409 });
    }
    const message = err instanceof Error ? err.message : "SESSION_PATCH_FAILED";
    const status = message === "INVALID_SESSION_ID" ? 400 : 500;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}
