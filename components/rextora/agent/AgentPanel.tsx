"use client";

import "../research-workspaces.css";
import "./ai-desk-v2.css";
import Link from "next/link";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { BrainCircuit, RotateCcw, Play, ChevronDown, MessagesSquare, Plus, Layers3, ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/primitives";
import {
  useAgentSession,
  type UseAgentSessionResult,
} from "./useAgentSession";
import { useSharedAgentSession } from "./AgentSessionProvider";
import { useGlobalAgentPresentation } from "./GlobalAgentPresentationContext";
import { AgentInput } from "./AgentInput";
import { AgentSuggestions } from "./AgentSuggestions";
import { AgentMessage } from "./AgentMessage";
import { AgentWorkspacePanel } from "./AgentWorkspacePanel";
import { AgentResearchJobReport } from "./AgentResearchJobReport";
import { ApprovalCenter } from "./ApprovalCenter";
import { AgentModelSelector } from "./AgentModelSelector";
import {
  AgentCoreOrb,
  AGENT_CORE_STATE_LABEL_KO,
  deriveAgentCoreState,
} from "./AgentCoreOrb";
import { fetchAgentSessions, type AgentConversationSummary } from "./agentSessionSync";
import { duplicateResearchReportTurnIds } from "@/src/lib/rextora/agent/researchReportPresentation";
import { getStrategySearchJob, listStrategySearchJobs } from "@/components/rextora/strategySearch/apiClient";
import { historyStatusLabelKo } from "@/components/rextora/strategySearch/formatters";
import { displayJobSearchTitle } from "@/components/rextora/strategySearch/jobDisplayName";
import type { StrategySearchJobSummary } from "@/components/rextora/strategySearch/types";
import { sanitizePrimaryUserText } from "@/src/lib/rextora/agent/v2/reasoning/userVisibleSanitizer";
import { isDemoJobId, isDemoSearchName } from "@/src/lib/rextora/firstRun/demoIdentity";
import {
  operatorPageContextLifecycleContext,
  useOperatorPageContext,
} from "@/components/rextora/shell/OperatorPageContext";

const MAX_CONVERSATION_FIND_PAGES_PER_CLICK = 10;

export type AgentPanelVariant =
  | "embedded"
  | "workspace"
  | "drawer"
  | "mobile-sheet";

interface AgentPanelProps {
  variant?: AgentPanelVariant;
  shared?: boolean;
  initialResearchJobId?: string | null;
}

export function AgentPanel({
  variant = "embedded",
  shared = false,
  initialResearchJobId = null,
}: AgentPanelProps) {
  if (shared) return <AgentPanelShared variant={variant} initialResearchJobId={initialResearchJobId} />;
  return <AgentPanelLocal variant={variant} initialResearchJobId={initialResearchJobId} />;
}

function AgentPanelShared({ variant, initialResearchJobId }: { variant: AgentPanelVariant; initialResearchJobId: string | null }) {
  const session = useSharedAgentSession();
  return <AgentPanelInner variant={variant} session={session} initialResearchJobId={initialResearchJobId} />;
}

function AgentPanelLocal({ variant, initialResearchJobId }: { variant: AgentPanelVariant; initialResearchJobId: string | null }) {
  const session = useAgentSession();
  return <AgentPanelInner variant={variant} session={session} initialResearchJobId={initialResearchJobId} />;
}

function isCompactVariant(variant: AgentPanelVariant): boolean {
  return variant === "drawer" || variant === "mobile-sheet";
}

function isExpandedVariant(variant: AgentPanelVariant): boolean {
  return variant === "embedded" || variant === "workspace";
}

function AgentPanelInner({
  variant,
  session,
  initialResearchJobId,
}: {
  variant: AgentPanelVariant;
  session: UseAgentSessionResult;
  initialResearchJobId: string | null;
}) {
  const {
    turns,
    conversationHistory,
    loadingOlderTurns,
    olderTurnsError,
    loadOlderTurns,
    isThinking,
    sessionHydrated,
    sessionHydrationError,
    sessionRecoveryRequired,
    sessionSwitchRecoveryRequired,
    retrySessionHydration,
    refreshConversationFromServer,
    sessionPersistenceError,
    retrySessionPersistence,
    activeSessionId,
    sendQuery: sendSessionQuery,
    stopResponse,
    clearSession,
    switchSession,
    cancelPendingPlan,
    resumeWhereLeftOff,
    pinnedObjective,
    workspace,
    pendingProposedAction,
    missionTimeline,
    canResume,
    entityMemory,
    providerSelection,
    setProviderSelection,
  } = session;
  const operatorPageContext = useOperatorPageContext();
  const sendQuery = useCallback<UseAgentSessionResult["sendQuery"]>(
    (query, contextOverride, followUpContext, retryTurnId) =>
      sendSessionQuery(
        query,
        {
          ...operatorPageContextLifecycleContext(operatorPageContext),
          ...contextOverride,
        },
        followUpContext,
        retryTurnId,
      ),
    [operatorPageContext, sendSessionQuery],
  );
  const { open: globalAgentOpen } = useGlobalAgentPresentation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const detailsPanelId = useId();
  const detailsToggleId = useId();
  const [detailsChoice, setDetailsOpen] = useState<boolean | null>(null);
  const [toolPlanExecutionAvailable, setToolPlanExecutionAvailable] = useState(false);
  const detailsOpen = detailsChoice ?? false;
  const [historyChoice, setHistoryOpen] = useState<boolean | null>(null);
  const historyOpen = historyChoice ?? false;
  const [isComposerTyping, setIsComposerTyping] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyError, setHistoryError] = useState(false);
  const [historyRecoveryRequired, setHistoryRecoveryRequired] = useState(false);
  const [historyMoreLoading, setHistoryMoreLoading] = useState(false);
  const [historyMoreError, setHistoryMoreError] = useState(false);
  const [historyMoreRecoveryRequired, setHistoryMoreRecoveryRequired] = useState(false);
  const [conversationPagination, setConversationPagination] = useState({
    hasMore: false,
    nextCursor: null as string | null,
  });
  const [conversationSwitchErrorId, setConversationSwitchErrorId] = useState<string | null>(null);
  const [switchingConversationId, setSwitchingConversationId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<AgentConversationSummary[]>([]);
  const [researchJobs, setResearchJobs] = useState<StrategySearchJobSummary[]>([]);
  const [researchJobsLoaded, setResearchJobsLoaded] = useState(false);
  const [researchJobsError, setResearchJobsError] = useState(false);
  const [researchJobsHasMore, setResearchJobsHasMore] = useState(false);
  const [researchJobsMoreLoading, setResearchJobsMoreLoading] = useState(false);
  const [researchJobsMoreError, setResearchJobsMoreError] = useState(false);
  const [requestedResearchJobState, setRequestedResearchJobState] = useState<"idle" | "loading" | "ready" | "unavailable">("idle");
  const researchJobsMoreRequestRef = useRef(false);
  const [selectedResearchJobId, setSelectedResearchJobId] = useState<string | null>(null);
  const visibleResearchJobs = useMemo(
    () => researchJobs.filter((job) => !isDemoJobId(job.id) && !isDemoSearchName(job.searchName)),
    [researchJobs],
  );
  const suppressEmbeddedForGlobal =
    variant === "embedded" && globalAgentOpen;

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = turns.length > 0 ? el.scrollHeight : 0;
  }, [turns, isThinking]);

  const isEmpty = turns.length === 0;
  const existingResearchReportJobIds = useMemo(() => [...new Set(turns.flatMap((turn) => {
    const jobId = turn.response?.scope?.jobId;
    return turn.response?.researchReport && typeof jobId === "string" && jobId.trim()
      ? [jobId]
      : [];
  }))], [turns]);
  const compactChrome = isCompactVariant(variant);
  const expandedChrome = isExpandedVariant(variant);
  const isCompactHistory = variant === "drawer" || variant === "mobile-sheet";
  const hasPendingApproval = Boolean(
    pendingProposedAction || entityMemory?.pendingPlan,
  );
  const showHistoryLoading = historyLoading || (
    variant === "workspace" && sessionHydrated && !historyLoaded
  );
  const openHistory = useCallback(async () => {
    if (isThinking || historyLoading) return;
    setHistoryOpen(true);
    setHistoryLoading(true);
    setHistoryError(false);
    setHistoryRecoveryRequired(false);
    setHistoryMoreError(false);
    setHistoryMoreRecoveryRequired(false);
    setConversationSwitchErrorId(null);
    try {
      const result = await fetchAgentSessions();
      if (!result.ok) {
        setHistoryError(true);
        setHistoryRecoveryRequired(result.recoveryRequired === true);
      } else {
        setConversations(result.sessions);
        setConversationPagination(result.pagination);
      }
    } catch {
      setHistoryError(true);
    } finally {
      setHistoryLoading(false);
      setHistoryLoaded(true);
    }
  }, [historyLoading, isThinking]);
  useEffect(() => {
    if (variant !== "workspace" || !sessionHydrated || !historyOpen || historyLoaded || historyLoading) return;
    let current = true;
    void fetchAgentSessions()
      .then((result) => {
        if (!current) return;
        if (!result.ok) {
          setHistoryError(true);
          setHistoryRecoveryRequired(result.recoveryRequired === true);
          return;
        }
        setConversations(result.sessions);
        setConversationPagination(result.pagination);
      })
      .catch(() => {
        if (current) setHistoryError(true);
      })
      .finally(() => {
        if (!current) return;
        setHistoryLoading(false);
        setHistoryLoaded(true);
      });
    return () => { current = false; };
  }, [historyLoaded, historyLoading, historyOpen, sessionHydrated, variant]);
  useEffect(() => {
    if (variant !== "workspace" || !sessionHydrated || !historyOpen || researchJobsLoaded) return;
    let active = true;
    void listStrategySearchJobs({ limit: 20 })
      .then((jobs) => {
        if (active) {
          setResearchJobs((current) => {
            const requested = initialResearchJobId
              ? current.find((job) => job.id === initialResearchJobId)
              : undefined;
            return requested && !jobs.some((job) => job.id === requested.id)
              ? [requested, ...jobs]
              : jobs;
          });
          setResearchJobsHasMore(jobs.length === 20);
        }
      })
      .catch(() => {
        if (active) setResearchJobsError(true);
      })
      .finally(() => {
        if (active) setResearchJobsLoaded(true);
      });
    return () => { active = false; };
  }, [historyOpen, initialResearchJobId, researchJobsLoaded, sessionHydrated, variant]);
  useEffect(() => {
    const jobId = initialResearchJobId?.trim();
    if (variant !== "workspace" || !sessionHydrated || !jobId) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setHistoryOpen(true);
      setRequestedResearchJobState("loading");
      void getStrategySearchJob(jobId)
        .then((job) => {
          if (!active) return;
          if (job.id !== jobId || isDemoJobId(job.id) || isDemoSearchName(job.searchName)) {
            setRequestedResearchJobState("unavailable");
            return;
          }
          setResearchJobs((current) => current.some((item) => item.id === jobId)
            ? current
            : [job, ...current]);
          setSelectedResearchJobId(jobId);
          setRequestedResearchJobState("ready");
        })
        .catch(() => {
          if (active) setRequestedResearchJobState("unavailable");
        });
    });
    return () => { active = false; };
  }, [initialResearchJobId, sessionHydrated, variant]);
  const refreshResearchJobs = async () => {
    if (researchJobsMoreRequestRef.current) return;
    setResearchJobsError(false);
    try {
      const jobs = await listStrategySearchJobs({ limit: 20 });
      setResearchJobs((current) => {
        const requested = initialResearchJobId
          ? current.find((job) => job.id === initialResearchJobId)
          : undefined;
        return requested && !jobs.some((job) => job.id === requested.id)
          ? [requested, ...jobs]
          : jobs;
      });
      setResearchJobsHasMore(jobs.length === 20);
      setResearchJobsMoreError(false);
      setSelectedResearchJobId((current) => current && jobs.some((job) =>
        job.id === current && !isDemoJobId(job.id) && !isDemoSearchName(job.searchName),
      ) ? current : null);
    } catch {
      setResearchJobsError(true);
    } finally {
      setResearchJobsLoaded(true);
    }
  };
  const loadMoreResearchJobs = async () => {
    if (!researchJobsHasMore || researchJobsMoreRequestRef.current) return;
    researchJobsMoreRequestRef.current = true;
    setResearchJobsMoreLoading(true);
    setResearchJobsMoreError(false);
    try {
      const cursorJob = researchJobs.at(-1);
      if (!cursorJob) return;
      const jobs = await listStrategySearchJobs({
        limit: 20,
        before: { createdAt: cursorJob.createdAt, id: cursorJob.id },
      });
      setResearchJobs((current) => {
        const existingIds = new Set(current.map((job) => job.id));
        return [...current, ...jobs.filter((job) => !existingIds.has(job.id))];
      });
      setResearchJobsHasMore(jobs.length === 20);
    } catch {
      setResearchJobsMoreError(true);
    } finally {
      researchJobsMoreRequestRef.current = false;
      setResearchJobsMoreLoading(false);
    }
  };
  const loadMoreConversations = async () => {
    if (!conversationPagination.hasMore || !conversationPagination.nextCursor || historyMoreLoading) return;
    setHistoryMoreLoading(true);
    setHistoryMoreError(false);
    setHistoryMoreRecoveryRequired(false);
    let nextCursor: string | null = conversationPagination.nextCursor;
    let hasMore: boolean = conversationPagination.hasMore;
    let failed = false;
    let recoveryRequired = false;
    const loadedSessions: AgentConversationSummary[] = [];
    try {
      for (
        let page = 0;
        page < MAX_CONVERSATION_FIND_PAGES_PER_CLICK && hasMore && nextCursor;
        page += 1
      ) {
        const result = await fetchAgentSessions(nextCursor);
        if (!result.ok) {
          failed = true;
          recoveryRequired = result.recoveryRequired === true;
          break;
        }
        const existing = new Set([
          ...conversations.map((conversation) => conversation.sessionId),
          ...loadedSessions.map((conversation) => conversation.sessionId),
        ]);
        loadedSessions.push(...result.sessions.filter((conversation) => !existing.has(conversation.sessionId)));
        hasMore = result.pagination.hasMore;
        nextCursor = result.pagination.nextCursor;

        if (selectedResearchJobId && loadedSessions.some((conversation) =>
          conversation.researchJobIds?.includes(selectedResearchJobId),
        )) break;
      }
      setConversations((current) => {
        const existing = new Set(current.map((conversation) => conversation.sessionId));
        return [...current, ...loadedSessions.filter((conversation) => !existing.has(conversation.sessionId))];
      });
      setConversationPagination({ hasMore: Boolean(hasMore && nextCursor), nextCursor });
      setHistoryMoreError(failed);
      setHistoryMoreRecoveryRequired(recoveryRequired);
    } catch {
      setHistoryMoreError(true);
      setHistoryMoreRecoveryRequired(false);
    } finally {
      setHistoryMoreLoading(false);
    }
  };
  const chooseConversation = async (sessionId: string) => {
    if (isThinking || switchingConversationId) return;
    setConversationSwitchErrorId(null);
    setSwitchingConversationId(sessionId);
    try {
      if (await switchSession(sessionId)) {
        setHistoryOpen(false);
      } else {
        setConversationSwitchErrorId(sessionId);
      }
    } catch {
      setConversationSwitchErrorId(sessionId);
    } finally {
      setSwitchingConversationId(null);
    }
  };
  const startNewConversation = () => {
    setHistoryOpen(false);
    setConversationSwitchErrorId(null);
    clearSession();
  };
  const visibleTurns = useMemo(
    () => (isCompactHistory && !detailsOpen ? turns.slice(-1) : turns),
    [detailsOpen, isCompactHistory, turns],
  );
  const duplicateReportTurnIds = useMemo(
    () => duplicateResearchReportTurnIds(visibleTurns),
    [visibleTurns],
  );
  const selectedResearchConversation = useMemo(
    () => selectedResearchJobId
      ? conversations.find((conversation) => conversation.researchJobIds?.includes(selectedResearchJobId)) ?? null
      : null,
    [conversations, selectedResearchJobId],
  );
  const loadOlderConversationTurns = async () => {
    const element = scrollRef.current;
    const previousHeight = element?.scrollHeight ?? 0;
    const previousTop = element?.scrollTop ?? 0;
    await loadOlderTurns();
    if (element) {
      requestAnimationFrame(() => {
        element.scrollTop = previousTop + element.scrollHeight - previousHeight;
      });
    }
  };

  const toggleHistory = () => {
    if (historyOpen) {
      setHistoryOpen(false);
    } else {
      void openHistory();
    }
  };

  const latestTurn = turns.at(-1) ?? null;
  const coreState = deriveAgentCoreState({
    sessionHydrated,
    sessionHydrationError,
    sessionPersistenceError,
    isThinking,
    isComposerTyping,
    hasPendingApproval,
    pendingAction: pendingProposedAction,
    lastResponse: latestTurn?.response ?? null,
    lastError: latestTurn?.error ?? null,
    workspace,
    lifecycleStage: latestTurn?.response?.lifecycleStage ?? workspace?.stage ?? null,
  });

  const hasReportTurn = turns.some((t) => Boolean(t.response?.researchReport));
  const contentMode = hasReportTurn
    ? "report"
    : hasPendingApproval || coreState === "executing" || coreState === "validating" || workspace?.stage === "search_running"
      ? "execution"
      : "conversation";

  const effectiveStage = latestTurn?.response?.lifecycleStage ?? workspace?.stage ?? null;
  const activePipelineNodes = useMemo(() => {
    const steps = [
      { key: "plan", title: "가설·계획", defaultSub: "목표 정의" },
      { key: "approval", title: "소유자 승인", defaultSub: "범위 확인" },
      { key: "search", title: "전략 탐색", defaultSub: "실험 평가" },
      { key: "backtest", title: "정규 백테스트", defaultSub: "후보 검증" },
      { key: "validation", title: "재무·강건성", defaultSub: "독립 검증" },
      { key: "report", title: "후보·보고서", defaultSub: "결과 검토" },
    ] as const;

    let states: Array<"done" | "active" | "pending" | "failed"> = [
      "active",
      "pending",
      "pending",
      "pending",
      "pending",
      "pending",
    ];
    if (
      hasReportTurn ||
      effectiveStage === "results_review" ||
      effectiveStage === "paper_ready" ||
      effectiveStage === "paper_active" ||
      effectiveStage === "live_review"
    ) {
      states = ["done", "done", "done", "done", "done", "active"];
    } else if (effectiveStage === "search_failed") {
      states = ["done", "done", "failed", "pending", "pending", "pending"];
    } else if (effectiveStage === "search_running" || coreState === "executing") {
      states = ["done", "done", "active", "pending", "pending", "pending"];
    } else if (coreState === "validating") {
      states = ["done", "done", "done", "done", "active", "pending"];
    } else if (hasPendingApproval || coreState === "approval") {
      states = ["done", "active", "pending", "pending", "pending", "pending"];
    } else if (effectiveStage === "backtest_review" || effectiveStage === "backtest_needed") {
      states = ["done", "done", "done", "active", "pending", "pending"];
    } else if (!isEmpty) {
      states = ["done", "pending", "pending", "pending", "pending", "pending"];
    }

    return steps.map((step, idx) => ({
      ...step,
      state: states[idx]!,
      sub:
        states[idx] === "done"
          ? "완료"
          : states[idx] === "active"
            ? "진행 중"
            : states[idx] === "failed"
              ? "중단됨"
              : step.defaultSub,
    }));
  }, [coreState, effectiveStage, hasPendingApproval, hasReportTurn, isEmpty]);

  const showV2Pipeline =
    !isEmpty &&
    (hasPendingApproval ||
      coreState === "executing" ||
      coreState === "validating" ||
      coreState === "approval" ||
      effectiveStage === "search_running" ||
      effectiveStage === "search_failed");

  const missionNodes = missionTimeline ? [
    ...missionTimeline.completed.slice(-3),
    ...missionTimeline.pendingApprovals,
    ...missionTimeline.pending,
    ...(missionTimeline.nextRecommendation ? [missionTimeline.nextRecommendation] : []),
  ] : [];

  const historyDrawerContent = historyOpen ? (
    <div
      id="rextora-agent-conversation-history"
      className="rextora-agent-conversation-history"
      role="region"
      aria-label="저장된 대화 목록"
    >
      <div className="rextora-agent-conversation-history-heading">
        <span>저장된 대화</span>
        <button type="button" onClick={() => setHistoryOpen(false)} aria-label="대화 목록 닫기">닫기</button>
      </div>
      {showHistoryLoading ? (
        <p
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="px-3 py-2 text-xs text-slate-400"
          data-testid="agent-history-loading-status"
        >
          저장된 대화를 불러오는 중입니다.
        </p>
      ) : null}
      {conversationSwitchErrorId ? (
        <div
          className="rextora-agent-conversation-history-error"
          role="alert"
          data-testid="agent-session-switch-error"
        >
          {sessionSwitchRecoveryRequired ? (
            <p>선택한 대화 기록이 서로 일치하지 않아 열지 않았습니다. 저장된 기록은 보존되어 있으며 관리자 확인이 필요합니다.</p>
          ) : (
            <>
              <p>현재 대화를 저장하거나 선택한 대화를 불러오지 못했습니다. 현재 대화는 그대로 유지됩니다.</p>
              <button
                type="button"
                onClick={() => void chooseConversation(conversationSwitchErrorId)}
                disabled={Boolean(switchingConversationId)}
              >
                다시 시도
              </button>
            </>
          )}
        </div>
      ) : null}
      {historyError ? (
        <div className="rextora-agent-conversation-history-error" role="alert">
          {historyRecoveryRequired ? (
            <p>저장된 대화 중 서로 일치하지 않는 기록이 있어 목록을 열지 않았습니다. 기록은 보존되어 있으며 관리자 확인이 필요합니다.</p>
          ) : (
            <>
              <p>대화 기록을 불러오지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.</p>
              <button type="button" onClick={() => void openHistory()} disabled={historyLoading}>
                다시 시도
              </button>
            </>
          )}
        </div>
      ) : conversations.length ? (
        <>
          {conversations.map((conversation) => (
            <button
              key={conversation.sessionId}
              type="button"
              className="rextora-agent-conversation-history-item"
              aria-current={conversation.sessionId === activeSessionId ? "true" : undefined}
              disabled={isThinking || Boolean(switchingConversationId) || conversation.sessionId === activeSessionId}
              onClick={() => void chooseConversation(conversation.sessionId)}
            >
              <span className="rextora-agent-conversation-history-title">{conversation.title}</span>
              <span className="rextora-agent-conversation-history-meta">
                {conversation.turnCount}개 메시지 · {new Date(conversation.updatedAt).toLocaleDateString("ko-KR")}
              </span>
            </button>
          ))}
          {historyMoreError ? (
            <p role="alert" className="rextora-agent-conversation-history-error">
              {historyMoreRecoveryRequired
                ? "이전 저장 대화 중 일치하지 않는 기록이 있어 목록 조회를 중단했습니다. 기록은 보존되어 있으며 관리자 확인이 필요합니다."
                : "이전 대화 목록을 불러오지 못했습니다. 다시 시도해 주세요."}
            </p>
          ) : null}
          {conversationPagination.hasMore && !historyMoreRecoveryRequired ? (
            <button
              type="button"
              className="rextora-agent-history-link"
              onClick={() => void loadMoreConversations()}
              disabled={historyMoreLoading || isThinking}
              aria-busy={historyMoreLoading}
              data-testid="agent-load-older-conversations"
            >
              {historyMoreLoading
                ? "이전 대화를 불러오는 중입니다."
                : historyMoreError
                  ? "다시 시도"
                  : "이전 대화 더 불러오기"}
            </button>
          ) : null}
        </>
      ) : <p className="rextora-agent-conversation-history-empty">저장된 대화가 없습니다.</p>}
      {variant === "workspace" ? (
        <section className="rextora-agent-research-history" aria-label="실제 탐색 기록" data-testid="agent-research-history">
          <div className="rextora-agent-conversation-history-heading">
            <span>최근 탐색</span>
            <button
              type="button"
              onClick={() => void refreshResearchJobs()}
              disabled={!researchJobsLoaded || researchJobsMoreLoading}
              aria-label="탐색 기록 새로고침"
              data-testid="agent-research-history-refresh"
            >
              새로고침
            </button>
          </div>
          {!sessionHydrated || !researchJobsLoaded ? (
            <p role="status" className="rextora-agent-conversation-history-empty" data-testid="agent-research-history-loading">
              저장된 탐색을 확인하는 중입니다.
            </p>
          ) : researchJobsError && !visibleResearchJobs.length ? (
            <div className="rextora-agent-conversation-history-error" role="alert">
              <p>탐색 기록을 불러오지 못했습니다. 연결 또는 조회 권한을 확인하세요.</p>
              <button type="button" onClick={() => void refreshResearchJobs()} data-testid="agent-research-history-retry">
                다시 시도
              </button>
            </div>
          ) : visibleResearchJobs.length ? (
            <>
              {researchJobsError ? (
                <p className="rextora-agent-conversation-history-error" role="status">
                  최근 탐색 목록을 새로고치지 못했습니다. 확인된 저장 작업은 계속 표시합니다.
                </p>
              ) : null}
              {requestedResearchJobState === "loading" ? (
                <p role="status" className="rextora-agent-conversation-history-empty" data-testid="agent-research-job-lookup-loading">
                  요청한 저장 연구 작업의 소유자 조회를 확인하는 중입니다.
                </p>
              ) : null}
              {requestedResearchJobState === "unavailable" ? (
                <p role="status" className="rextora-agent-conversation-history-empty" data-testid="agent-research-job-lookup-unavailable">
                  요청한 연구 작업을 찾을 수 없거나 현재 계정에서 조회할 수 없습니다.
                </p>
              ) : null}
              <p className="rextora-agent-conversation-history-empty">최근 탐색 {visibleResearchJobs.length}개 · 저장된 실제 작업</p>
              {visibleResearchJobs.map((job) => {
                const evaluated = job.evaluatedCount ?? job.statistics?.evaluated ?? null;
                const gatePassed = job.gatePassedCount ?? job.statistics?.passed ?? null;
                return (
                  <button
                    key={job.id}
                    type="button"
                    className="rextora-agent-conversation-history-item"
                    aria-pressed={selectedResearchJobId === job.id}
                    data-testid="agent-research-history-item"
                    data-job-id={job.id}
                    onClick={() => setSelectedResearchJobId((current) => current === job.id ? null : job.id)}
                  >
                    <span className="rextora-agent-conversation-history-title">{sanitizePrimaryUserText(displayJobSearchTitle(job))}</span>
                    <span className="rextora-agent-conversation-history-meta">
                      {historyStatusLabelKo(job.status, {
                        completionReason: job.completionReason,
                        preservedCandidateCount: job.preservedCandidateCount,
                        executionActive: job.executionActive,
                      })} · {job.symbols.join(" · ")} · {job.timeframe}
                    </span>
                    <span className="rextora-agent-conversation-history-meta">
                      평가 {evaluated ?? "확인 불가"} · 조건 통과 {gatePassed ?? "확인 불가"}
                    </span>
                  </button>
                );
              })}
              {researchJobsMoreError ? (
                <div className="rextora-agent-conversation-history-error" role="alert">
                  <p>이전 탐색 기록을 더 불러오지 못했습니다.</p>
                  <button type="button" onClick={() => void loadMoreResearchJobs()} data-testid="agent-research-history-more-retry">
                    다시 시도
                  </button>
                </div>
              ) : null}
              {researchJobsHasMore ? (
                <button
                  type="button"
                  onClick={() => void loadMoreResearchJobs()}
                  disabled={researchJobsMoreLoading}
                  aria-busy={researchJobsMoreLoading}
                  className="rextora-agent-conversation-history-item"
                  data-testid="agent-research-history-load-more"
                >
                  {researchJobsMoreLoading ? "탐색 기록을 불러오는 중…" : "이전 탐색 더 보기"}
                </button>
              ) : null}
              {selectedResearchJobId ? (
                <div className="rextora-agent-research-activity" data-testid="agent-research-history-selected">
                  <p className="rextora-agent-conversation-history-meta">선택한 탐색의 저장된 활동</p>
                  {selectedResearchConversation ? (
                    selectedResearchConversation.sessionId === activeSessionId ? (
                      <p className="rextora-agent-conversation-history-meta" role="status" data-testid="agent-research-history-conversation-current">
                        이 탐색의 대화가 현재 열려 있습니다.
                      </p>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void chooseConversation(selectedResearchConversation.sessionId)}
                        disabled={isThinking || Boolean(switchingConversationId)}
                        className="rextora-agent-history-link"
                        data-testid="agent-research-history-open-conversation"
                      >
                        이 탐색의 대화 열기 · {sanitizePrimaryUserText(selectedResearchConversation.title)}
                      </button>
                    )
                  ) : conversationPagination.hasMore ? (
                    <button
                      type="button"
                      onClick={() => void loadMoreConversations()}
                      disabled={historyMoreLoading || isThinking}
                      aria-busy={historyMoreLoading}
                      className="rextora-agent-history-link"
                      data-testid="agent-research-history-find-conversation"
                    >
                      {historyMoreLoading
                        ? "이전 대화에서 탐색을 찾는 중입니다."
                        : historyMoreError
                          ? "이전 대화에서 다시 찾기"
                          : "이전 대화에서 이 탐색 찾기"}
                    </button>
                  ) : historyLoaded ? (
                    <p className="rextora-agent-conversation-history-meta" role="status" data-testid="agent-research-history-conversation-not-found">
                      불러온 대화에서 연결된 탐색을 찾지 못했습니다.
                    </p>
                  ) : null}
                  <AgentResearchJobReport jobId={selectedResearchJobId} />
                </div>
              ) : null}
            </>
          ) : (
            requestedResearchJobState === "loading" ? (
              <p role="status" className="rextora-agent-conversation-history-empty" data-testid="agent-research-job-lookup-loading">
                요청한 저장 연구 작업의 소유자 조회를 확인하는 중입니다.
              </p>
            ) : requestedResearchJobState === "unavailable" ? (
              <p role="status" className="rextora-agent-conversation-history-empty" data-testid="agent-research-job-lookup-unavailable">
                요청한 연구 작업을 찾을 수 없거나 현재 계정에서 조회할 수 없습니다.
              </p>
            ) : (
              <p className="rextora-agent-conversation-history-empty" data-testid="agent-research-history-empty">
                저장된 탐색 작업이 없습니다.
              </p>
            )
          )}
        </section>
      ) : null}
    </div>
  ) : null;

  if (variant === "workspace") {
    const contextBadgeLeft = pinnedObjective
      ? `활성 목표: ${sanitizePrimaryUserText(pinnedObjective)}`
      : entityMemory?.symbol
        ? `기준 종목: ${sanitizePrimaryUserText(entityMemory.symbol)}`
        : "승인 후 실행 · 자동 주문 차단";
    const contextBadgeRight = AGENT_CORE_STATE_LABEL_KO[coreState];

    return (
      <section
        className={`rextora-agent-panel rextora-agent-panel--workspace${
          historyOpen ? " rextora-agent-panel--history-open" : ""
        }`}
        data-testid="dashboard-agent-workspace"
        data-agent-variant={variant}
        data-content-mode={contentMode}
        data-desk-expanded={detailsOpen ? "true" : undefined}
        data-agent-session-hydrated={sessionHydrated ? "true" : "false"}
        data-global-agent-open={globalAgentOpen ? "true" : "false"}
        aria-label="AI 트레이딩 직원"
      >
        <header className="rx-desk-bar">
          <div className="rx-desk-bar-left">
            <AgentCoreOrb state={coreState} size="compact" idPrefix="rx-desk-hdr" />
            <h1>AI Desk</h1>
            <span className="rx-orb-badge">{AGENT_CORE_STATE_LABEL_KO[coreState]}</span>
            <span className="rx-policy-pill">승인 후 실행</span>
            <AgentModelSelector
              value={providerSelection}
              onChange={setProviderSelection}
              onToolPlanExecutionAvailabilityChange={setToolPlanExecutionAvailable}
              disabled={isThinking}
            />
          </div>
          <div className="rx-desk-bar-right">
            <button
              type="button"
              onClick={toggleHistory}
              disabled={isThinking || historyLoading || !sessionHydrated}
              aria-busy={historyLoading}
              aria-expanded={historyOpen}
              aria-controls="rextora-agent-conversation-history"
              aria-label={historyLoading ? "저장된 대화 불러오는 중" : "저장된 대화 보기"}
              data-testid="agent-conversation-history"
              className="rextora-agent-panel-action"
            >
              <MessagesSquare className="size-4" aria-hidden="true" />
              <span className="rextora-agent-panel-action-label">대화 기록</span>
            </button>
            {canResume && !isEmpty ? (
              <button
                type="button"
                onClick={() => void resumeWhereLeftOff()}
                disabled={isThinking}
                aria-label="이전 작업 이어서 하기"
                data-testid="agent-resume-session"
                className="rextora-agent-panel-action"
              >
                <Play className="size-4" aria-hidden="true" />
                <span className="rextora-agent-panel-action-label">이어서</span>
              </button>
            ) : null}
            <button
              id={detailsToggleId}
              type="button"
              onClick={() => setDetailsOpen(!detailsOpen)}
              className="rextora-agent-panel-action"
              data-testid="agent-details-toggle"
              aria-expanded={detailsOpen}
              aria-controls={detailsPanelId}
            >
              <Layers3 className="size-4" aria-hidden="true" />
              <span className="rextora-agent-panel-action-label">
                {detailsOpen ? "연구 컨텍스트 닫기" : "연구 컨텍스트"}
              </span>
            </button>
            <button
              type="button"
              onClick={startNewConversation}
              disabled={!sessionHydrated || (isEmpty && !isThinking)}
              aria-label="새 대화"
              data-testid="agent-new-conversation"
              className="rextora-agent-panel-action"
            >
              <RotateCcw className="size-4" aria-hidden="true" />
              <span className="rextora-agent-panel-action-label">새 대화</span>
            </button>
            <Link
              href={entityMemory?.jobId ? `/results?jobId=${encodeURIComponent(entityMemory.jobId)}` : "/results"}
              className="rextora-agent-panel-action"
            >
              <span>연구 결과</span>
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </Link>
          </div>
        </header>

        <div className="rx-desk-stage">
          <aside className={`rx-history-drawer${historyOpen ? " is-open" : ""}`} aria-hidden={!historyOpen || undefined}>
            <div className="rx-drawer-inner">{historyDrawerContent}</div>
          </aside>

          <div
            ref={scrollRef}
            className="rx-chat-stage rextora-agent-conversation"
            aria-live="polite"
            aria-label="에이전트 대화"
            data-testid="agent-conversation-scroll"
          >
            <div className="rx-chat-scroll">
              {pinnedObjective ? (
                <p className="rextora-agent-pinned-objective" data-testid="agent-pinned-objective">
                  {pinnedObjective}
                </p>
              ) : null}

              {sessionHydrated && !sessionHydrationError && !isEmpty ? (
                <div className="rx-mission-strip" data-testid="desk-mission-nodes" aria-label="현재 연구 단계">
                  <div className="rx-mission-steps">
                    {activePipelineNodes.map((node, index) => (
                      <span key={node.key} className="inline-flex items-center gap-2">
                        <span
                          className={`rx-m-step ${node.state === "done" ? "is-done" : node.state === "active" ? "is-current" : ""}`}
                          data-status={node.state}
                        >
                          <span className="rx-m-step-dot" aria-hidden="true" />
                          <span>{node.title}</span>
                        </span>
                        {index < activePipelineNodes.length - 1 ? (
                          <span className="rx-m-step-sep" aria-hidden="true">›</span>
                        ) : null}
                      </span>
                    ))}
                  </div>
                  <div className="rx-mission-meta">
                    {entityMemory?.symbol ? (
                      <span className="rx-sym-pill">{sanitizePrimaryUserText(entityMemory.symbol)}</span>
                    ) : null}
                    {missionNodes.length > 0 && missionTimeline?.lifecycleLabelKo ? (
                      <span>{sanitizePrimaryUserText(missionTimeline.lifecycleLabelKo)}</span>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {showV2Pipeline ? (
                <section className="rx-pipeline-panel" aria-label="연구 실행 파이프라인">
                  <div className="rx-pipeline-rail-area">
                    <svg className="rx-pipeline-svg-track" viewBox="0 0 600 6" preserveAspectRatio="none" aria-hidden="true">
                      <line x1="0" y1="3" x2="600" y2="3" stroke="rgba(255,255,255,0.12)" strokeWidth="2" />
                      <line
                        x1="0"
                        y1="3"
                        x2="600"
                        y2="3"
                        stroke="#1cd898"
                        strokeWidth="2"
                        className="rx-track-flow"
                      />
                    </svg>
                    <ol className="rx-pipeline-nodes">
                      {activePipelineNodes.map((node, idx) => (
                        <li key={node.key}>
                          <div className="rx-p-node" data-state={node.state}>
                            <div className="rx-p-squircle">{idx + 1}</div>
                            <span className="rx-p-title">{node.title}</span>
                            <span className="rx-p-sub">{node.sub}</span>
                          </div>
                        </li>
                      ))}
                    </ol>
                  </div>
                </section>
              ) : null}

              {sessionHydrated && sessionPersistenceError ? (
                <div
                  className="rextora-agent-conversation-history-error"
                  role="alert"
                  data-testid="agent-session-save-error"
                >
                  <p>
                    서버에 대화 저장이 확인되지 않았습니다. 다시 저장하지 않으면 재접속 후 대화를 복구하지 못할 수 있습니다.
                  </p>
                  <button
                    type="button"
                    onClick={() => void retrySessionPersistence()}
                    disabled={isThinking}
                    data-testid="agent-session-save-retry"
                  >
                    다시 저장
                  </button>
                </div>
              ) : null}

              {!sessionHydrated ? (
                <div className="rextora-agent-empty" role={sessionHydrationError ? "alert" : "status"}>
                  <AgentCoreOrb state={coreState} size="hero" idPrefix="rx-load-hero" />
                  <p className="rextora-agent-empty-title">
                    {sessionHydrationError
                      ? sessionRecoveryRequired
                        ? "저장된 대화가 일치하지 않아 자동 복구를 중단했습니다. 기록은 보존되어 있으며 관리자 확인이 필요합니다."
                        : "저장된 대화를 확인하지 못했습니다."
                      : "저장된 대화를 불러오는 중입니다."}
                  </p>
                  {sessionHydrationError && !sessionRecoveryRequired ? (
                    <button
                      type="button"
                      onClick={retrySessionHydration}
                      className="rextora-agent-continue-cta"
                      data-testid="agent-session-hydration-retry"
                    >
                      다시 시도
                    </button>
                  ) : null}
                </div>
              ) : isEmpty ? (
                <div className="rextora-agent-empty">
                  <AgentCoreOrb state={coreState} size="hero" idPrefix="rx-empty-hero" />
                  <span className="rx-empty-kicker">✦ REXTORA RESEARCH</span>
                  <h2 className="rextora-agent-empty-title">
                    {canResume ? "멈춘 지점에서 이어서 진행할까요?" : "검증하고 싶은 가설이 있나요?"}
                  </h2>
                  <p className="rx-empty-sub">
                    가설 설계부터 소유자 승인, 전략 탐색, 정규 백테스트, 재무·강건성 검증까지 모든 근거를 투명하게 연결합니다.
                  </p>
                  {canResume ? (
                    <div className="rx-resume-strip">
                      <span>저장된 미완료 연구 작업이 있습니다.</span>
                      <button
                        type="button"
                        onClick={() => void resumeWhereLeftOff()}
                        disabled={isThinking}
                        className="rextora-agent-continue-cta"
                        data-testid="agent-continue-cta"
                      >
                        <Play className="size-4" aria-hidden="true" />
                        이어서 진행
                      </button>
                    </div>
                  ) : null}
                  <AgentSuggestions variant="command-rows" onSelect={sendQuery} disabled={isThinking} />
                </div>
              ) : (
                <div className="rextora-agent-conversation-inner space-y-6">
                  {conversationHistory.hasOlder ? (
                    <button
                      type="button"
                      className="rextora-agent-history-link"
                      onClick={() => void loadOlderConversationTurns()}
                      disabled={loadingOlderTurns || isThinking}
                      aria-busy={loadingOlderTurns}
                      aria-live="polite"
                      aria-label={olderTurnsError ? "이전 대화 기록 불러오기 재시도" : undefined}
                      data-testid="agent-load-older-turns"
                    >
                      {loadingOlderTurns
                        ? "이전 메시지를 불러오는 중입니다."
                        : olderTurnsError
                          ? "이전 메시지를 불러오지 못했습니다. 다시 시도"
                          : `이전 메시지 ${Math.max(1, conversationHistory.totalTurns - turns.length)}개 더 불러오기`}
                    </button>
                  ) : null}
                  {visibleTurns.map((turn) => (
                    <AgentMessage
                      key={turn.id}
                      query={turn.query}
                      response={turn.response}
                      error={turn.error}
                      isLoading={turn.isLoading}
                      timestamp={turn.timestamp}
                      onRetry={() => sendQuery(turn.query, undefined, undefined, turn.id)}
                      onFollowUp={(query, followUpContext) =>
                        sendQuery(query, undefined, followUpContext)
                      }
                      onCancelPlan={cancelPendingPlan}
                      hideApprovalActions={hasPendingApproval}
                      hideResearchReportSummary={duplicateReportTurnIds.has(turn.id)}
                      variant="workspace"
                    />
                  ))}
                </div>
              )}

              {hasPendingApproval ? (
                <ApprovalCenter
                  pendingAction={pendingProposedAction}
                  pendingPlan={entityMemory?.pendingPlan ?? null}
                  toolPlanExecutionAvailable={toolPlanExecutionAvailable}
                  busy={isThinking}
                  timeline={missionTimeline}
                  onCancel={cancelPendingPlan}
                  onExplain={() => void sendQuery("왜 기다리는 거야?")}
                  onApprove={() => void sendQuery("진행해")}
                />
              ) : null}
            </div>

            <div className="rextora-agent-composer">
              <AgentInput
                variant="workspace"
                onSend={sendQuery}
                onStop={stopResponse}
                onTypingChange={setIsComposerTyping}
                contextTopLeft={contextBadgeLeft}
                contextTopRight={contextBadgeRight}
                disabled={isThinking || !sessionHydrated}
                disabledReason={
                  isThinking
                    ? "저장된 데이터를 확인해 답변을 준비하고 있습니다."
                    : !sessionHydrated
                      ? "저장된 대화를 확인할 때까지 입력할 수 없습니다."
                      : undefined
                }
              />
            </div>
          </div>

          <aside className={`rx-inspector-drawer${detailsOpen ? " is-open" : ""}`} aria-hidden={!detailsOpen || undefined}>
            <div
              id={detailsPanelId}
              className="rx-inspector-inner"
              data-testid="agent-details-panel"
              role="region"
              aria-labelledby={detailsToggleId}
              tabIndex={0}
              hidden={!detailsOpen}
            >
              {detailsOpen ? (
                <AgentWorkspacePanel
                  variant="workspace"
                  timeline={missionTimeline}
                  workspace={workspace}
                  sessionId={sessionHydrated ? activeSessionId : null}
                  fallbackSearchJobId={entityMemory?.jobId ?? null}
                  existingReportJobIds={existingResearchReportJobIds}
                  onReportPersisted={refreshConversationFromServer}
                  onRequestSearchResume={(prompt) => void sendQuery(prompt)}
                  onRequestResearchReport={(prompt) => void sendQuery(prompt)}
                  onClose={() => setDetailsOpen(false)}
                  compact
                />
              ) : null}
            </div>
          </aside>
        </div>
      </section>
    );
  }

  return (
    <section
      className={`rextora-agent-panel rextora-agent-panel--${variant}${
        suppressEmbeddedForGlobal
          ? " rextora-agent-panel--global-open-suppressed"
          : ""
      }`}
      data-testid="dashboard-agent-workspace"
      data-agent-variant={variant}
      data-agent-session-hydrated={sessionHydrated ? "true" : "false"}
      data-global-agent-open={globalAgentOpen ? "true" : "false"}
      aria-hidden={suppressEmbeddedForGlobal ? true : undefined}
      aria-label="AI 트레이딩 직원"
    >
      {expandedChrome ? (
        <div className="rextora-agent-panel-header">
          <div className="rextora-agent-panel-header-main">
            <div className="rextora-agent-panel-mark">
              <BrainCircuit className="size-4 text-emerald-400" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="rextora-agent-panel-title">AI 트레이딩 직원</div>
              <div className="rextora-agent-panel-header-meta">
                <Badge tone="success">승인 후 실행</Badge>
                <AgentModelSelector
                  value={providerSelection}
                  onChange={setProviderSelection}
                  onToolPlanExecutionAvailabilityChange={setToolPlanExecutionAvailable}
                  disabled={isThinking}
                />
              </div>
            </div>
          </div>
          <div className="rextora-agent-panel-header-actions">
            <button
              type="button"
              onClick={toggleHistory}
              disabled={isThinking || historyLoading || !sessionHydrated}
              aria-busy={historyLoading}
              aria-expanded={historyOpen}
              aria-controls="rextora-agent-conversation-history"
              aria-label={historyLoading ? "저장된 대화 불러오는 중" : "저장된 대화 보기"}
              data-testid="agent-conversation-history"
              className="rextora-agent-panel-action"
            >
              <MessagesSquare className="size-4" aria-hidden="true" />
              <span className="rextora-agent-panel-action-label">대화 기록</span>
            </button>
            {canResume && !isEmpty ? (
              <button
                type="button"
                onClick={() => void resumeWhereLeftOff()}
                disabled={isThinking}
                aria-label="이전 작업 이어서 하기"
                data-testid="agent-resume-session"
                className="rextora-agent-panel-action"
              >
                <Play className="size-4" aria-hidden="true" />
                <span className="rextora-agent-panel-action-label">이어서</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={startNewConversation}
              disabled={!sessionHydrated || (isEmpty && !isThinking)}
              aria-label="새 대화"
              data-testid="agent-new-conversation"
              className="rextora-agent-panel-action"
            >
              <RotateCcw className="size-4" aria-hidden="true" />
              <span className="rextora-agent-panel-action-label">새 대화</span>
            </button>
          </div>
        </div>
      ) : null}

      {historyDrawerContent}

      <div className="rextora-agent-panel-chrome" data-testid="agent-session-chrome">
        {compactChrome ? (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={toggleHistory}
              disabled={isThinking || historyLoading || !sessionHydrated}
              aria-busy={historyLoading}
              aria-expanded={historyOpen}
              aria-controls="rextora-agent-conversation-history"
              data-testid="agent-conversation-history"
              className="rextora-agent-panel-action"
            >
              <MessagesSquare className="size-4" aria-hidden="true" />
              <span>저장된 대화</span>
            </button>
            <button
              type="button"
              onClick={startNewConversation}
              disabled={isThinking || !sessionHydrated}
              aria-label="새 대화"
              data-testid="agent-new-conversation"
              className="rextora-agent-panel-action"
            >
              <Plus className="size-4" aria-hidden="true" />
              <span>새 대화</span>
            </button>
          </div>
        ) : null}
        {compactChrome ? (
          <AgentModelSelector
            value={providerSelection}
            onChange={setProviderSelection}
            onToolPlanExecutionAvailabilityChange={setToolPlanExecutionAvailable}
            disabled={isThinking}
          />
        ) : null}
        {pinnedObjective ? (
          <p className="rextora-agent-pinned-objective" data-testid="agent-pinned-objective">
            {pinnedObjective}
          </p>
        ) : null}
        {(!compactChrome || hasPendingApproval) ? (
          <ApprovalCenter
            pendingAction={pendingProposedAction}
            pendingPlan={entityMemory?.pendingPlan ?? null}
            toolPlanExecutionAvailable={toolPlanExecutionAvailable}
            busy={isThinking}
            timeline={missionTimeline}
            onCancel={cancelPendingPlan}
            onExplain={() => void sendQuery("왜 기다리는 거야?")}
            onApprove={() => void sendQuery("진행해")}
          />
        ) : null}
        <button
          id={detailsToggleId}
          type="button"
          onClick={() => setDetailsOpen(!detailsOpen)}
          className="rextora-agent-details-toggle"
          data-testid="agent-details-toggle"
          aria-expanded={detailsOpen}
          aria-controls={detailsPanelId}
        >
          <span>{detailsOpen ? "워크스페이스 접기" : "워크스페이스 · 타임라인 · 이전 대화"}</span>
          <ChevronDown
            className={`rextora-agent-details-chevron ${detailsOpen ? "is-open" : ""}`}
            aria-hidden="true"
          />
        </button>
        <div
          id={detailsPanelId}
          className="rextora-agent-details-panel"
          data-testid="agent-details-panel"
          role="region"
          aria-labelledby={detailsToggleId}
          tabIndex={0}
          hidden={!detailsOpen}
        >
          {detailsOpen ? (
            <AgentWorkspacePanel
              timeline={missionTimeline}
              workspace={workspace}
              sessionId={sessionHydrated ? activeSessionId : null}
              fallbackSearchJobId={entityMemory?.jobId ?? null}
              existingReportJobIds={existingResearchReportJobIds}
              onReportPersisted={refreshConversationFromServer}
              onRequestSearchResume={(prompt) => void sendQuery(prompt)}
              onRequestResearchReport={(prompt) => void sendQuery(prompt)}
              compact
            />
          ) : null}
        </div>
      </div>

      <div
        ref={scrollRef}
        className="rextora-agent-conversation"
        aria-live="polite"
        aria-label="에이전트 대화"
        data-testid="agent-conversation-scroll"
      >
        {sessionHydrated && sessionPersistenceError ? (
          <div
            className="rextora-agent-conversation-history-error"
            role="alert"
            data-testid="agent-session-save-error"
          >
            <p>
              서버에 대화 저장이 확인되지 않았습니다. 다시 저장하지 않으면 재접속 후 대화를 복구하지 못할 수 있습니다.
            </p>
            <button
              type="button"
              onClick={() => void retrySessionPersistence()}
              disabled={isThinking}
              data-testid="agent-session-save-retry"
            >
              다시 저장
            </button>
          </div>
        ) : null}
        {!sessionHydrated ? (
          <div className="rextora-agent-empty" role={sessionHydrationError ? "alert" : "status"}>
            <p className="rextora-agent-empty-title">
              {sessionHydrationError
                ? sessionRecoveryRequired
                  ? "저장된 대화가 일치하지 않아 자동 복구를 중단했습니다. 기록은 보존되어 있으며 관리자 확인이 필요합니다."
                  : "저장된 대화를 확인하지 못했습니다."
                : "저장된 대화를 불러오는 중입니다."}
            </p>
            {sessionHydrationError && !sessionRecoveryRequired ? (
              <button
                type="button"
                onClick={retrySessionHydration}
                className="rextora-agent-continue-cta"
                data-testid="agent-session-hydration-retry"
              >
                다시 시도
              </button>
            ) : null}
          </div>
        ) : isEmpty ? (
          <div className="rextora-agent-empty">
            <p className="rextora-agent-empty-title">
              {canResume ? "멈춘 지점에서 이어서 진행할까요?" : "오늘 무엇을 하면 좋을까요?"}
            </p>
            {canResume ? (
              <button
                type="button"
                onClick={() => void resumeWhereLeftOff()}
                disabled={isThinking}
                className="rextora-agent-continue-cta"
                data-testid="agent-continue-cta"
              >
                <Play className="size-4" aria-hidden="true" />
                이어서 진행
              </button>
            ) : (
              <AgentSuggestions onSelect={sendQuery} disabled={isThinking} />
            )}
          </div>
        ) : (
          <div className="rextora-agent-conversation-inner">
            {conversationHistory.hasOlder && (!isCompactHistory || detailsOpen) ? (
              <button
                type="button"
                className="rextora-agent-history-link"
                onClick={() => void loadOlderConversationTurns()}
                disabled={loadingOlderTurns || isThinking}
                aria-busy={loadingOlderTurns}
                aria-live="polite"
                aria-label={olderTurnsError ? "이전 대화 기록 불러오기 재시도" : undefined}
                data-testid="agent-load-older-turns"
              >
                {loadingOlderTurns
                  ? "이전 메시지를 불러오는 중입니다."
                  : olderTurnsError
                    ? "이전 메시지를 불러오지 못했습니다. 다시 시도"
                    : `이전 메시지 ${Math.max(1, conversationHistory.totalTurns - turns.length)}개 더 불러오기`}
              </button>
            ) : null}
            {visibleTurns.map((turn) => (
              <AgentMessage
                key={turn.id}
                query={turn.query}
                response={turn.response}
                error={turn.error}
                isLoading={turn.isLoading}
                timestamp={turn.timestamp}
                onRetry={() => sendQuery(turn.query, undefined, undefined, turn.id)}
                onFollowUp={(query, followUpContext) =>
                  sendQuery(query, undefined, followUpContext)
                }
                onCancelPlan={cancelPendingPlan}
                hideApprovalActions={hasPendingApproval}
                hideResearchReportSummary={duplicateReportTurnIds.has(turn.id)}
              />
            ))}
            {isCompactHistory && turns.length > 1 && !detailsOpen ? (
              <button
                type="button"
                className="rextora-agent-history-link"
                onClick={() => setDetailsOpen(true)}
              >
                이전 대화 {turns.length - 1}개 보기
              </button>
            ) : null}
          </div>
        )}
      </div>

      <div className="rextora-agent-composer">
        <AgentInput
          onSend={sendQuery}
          onStop={stopResponse}
          disabled={isThinking || !sessionHydrated}
          disabledReason={
            isThinking
              ? "저장된 데이터를 확인해 답변을 준비하고 있습니다."
              : !sessionHydrated
                ? "저장된 대화를 확인할 때까지 입력할 수 없습니다."
                : undefined
          }
        />
      </div>
    </section>
  );
}
