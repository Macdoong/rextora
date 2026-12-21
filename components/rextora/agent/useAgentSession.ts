"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import { waitForStorageEntry } from "@/src/lib/rextora/client/storageEntryPriority";
import type {
  AgentLifecycleContext,
  AgentResponse,
  AgentErrorResponse,
  AgentTurn,
} from "@/src/lib/rextora/agent/types";
import type { ConversationEntityMemory } from "@/src/lib/rextora/agent/conversationContext";
import type { ProposedAction } from "@/src/lib/rextora/agent/proposedAction";
import type { ResearchWorkspaceSummary } from "@/src/lib/rextora/agent/researchWorkspace";
import type { ConversationHistoryPage } from "@/src/lib/rextora/agent/v2/session/sessionTypes";
import {
  buildMissionTimeline,
  emptyMissionTimeline,
  type MissionTimeline,
} from "@/src/lib/rextora/agent/missionTimeline";
import { analytics } from "./agentAnalytics";
import {
  type AgentSessionTurn,
  loadEntityMemory,
  persistEntityMemory,
  persistTurns,
  persistWorkspaceBundle,
} from "./agentPersistence";
import {
  applyServerRecordToCache,
  buildSessionPatch,
  ensureClientSessionId,
  fetchAgentSession,
  generateSessionId,
  hydrateStateFromRecord,
  patchAgentSessionClient,
  reconcilePendingApprovalAfterSync,
  recoverPendingAction,
  saveSessionId,
} from "./agentSessionSync";
import {
  clearAgentProviderSelection,
  readAgentProviderSelection,
  type AgentProviderSelection,
} from "./AgentModelSelector";

export type { AgentSessionTurn };
export type { AgentProviderSelection };

const SYNC_DEBOUNCE_MS = 400;
/** Client-side bound — server provider timeout is 20s; allow tool execution headroom. */
const CLIENT_REQUEST_TIMEOUT_MS = 90_000;

/** Collect current operator lifecycle context from URL + persistence keys. */
export function collectLifecycleContext(): AgentLifecycleContext {
  if (typeof window === "undefined") return {};

  const params = new URLSearchParams(window.location.search);
  const isBacktestRoute = window.location.pathname === "/backtest" ||
    window.location.pathname.startsWith("/backtest/");
  type ViewState = {
    strategyId?: string | null;
    runId?: string | null;
    symbol?: string | null;
  };
  let viewState: ViewState | null = null;
  if (isBacktestRoute) {
    try {
      const raw = sessionStorage.getItem("rextora.backtest.viewState");
      if (raw) viewState = JSON.parse(raw) as ViewState;
    } catch {
      viewState = null;
    }
  }

  let jobId: string | null = params.get("jobId");
  try {
    jobId = jobId || localStorage.getItem("rextora.strategySearch.selectedJobId");
  } catch {
    // ignore
  }

  let lastStrategy: string | null = null;
  if (isBacktestRoute) {
    try {
      lastStrategy = localStorage.getItem("rextora.lastBacktestStrategyId");
    } catch {
      // ignore
    }
  }

  return {
    route: window.location.pathname,
    strategyId:
      params.get("strategyId") ||
      (isBacktestRoute ? viewState?.strategyId : null) ||
      (isBacktestRoute ? lastStrategy : null) ||
      null,
    runId:
      params.get("runId") ||
      (isBacktestRoute && !params.get("strategyId") ? viewState?.runId : null) ||
      null,
    jobId: jobId || null,
    symbol: params.get("symbol") || (isBacktestRoute ? viewState?.symbol : null) || null,
    timeframe: params.get("timeframe") || null,
    paperSessionId: params.get("sessionId") || null,
    ...(window.location.pathname === "/strategy-search/compare"
      ? {
          compareLeftJobId: params.get("left") || null,
          compareRightJobId: params.get("right") || null,
        }
      : {}),
  };
}

export interface UseAgentSessionResult {
  turns: AgentSessionTurn[];
  conversationHistory: ConversationHistoryPage;
  loadingOlderTurns: boolean;
  olderTurnsError: boolean;
  loadOlderTurns: () => Promise<void>;
  isThinking: boolean;
  sessionHydrated: boolean;
  sessionHydrationError: boolean;
  sessionRecoveryRequired: boolean;
  sessionSwitchRecoveryRequired: boolean;
  retrySessionHydration: () => void;
  refreshConversationFromServer: () => Promise<boolean>;
  sessionPersistenceError: boolean;
  retrySessionPersistence: () => Promise<boolean>;
  activeSessionId: string | null;
  sendQuery: (
    query: string,
    contextOverride?: Partial<AgentLifecycleContext>,
    followUpContext?: { selectedBacktestRunId?: string },
    retryTurnId?: string,
  ) => Promise<void>;
  stopResponse: () => void;
  clearSession: () => void;
  switchSession: (sessionId: string) => Promise<boolean>;
  cancelPendingPlan: () => void;
  resumeWhereLeftOff: () => Promise<void>;
  entityMemory: ConversationEntityMemory | null;
  pendingProposedAction: ProposedAction | null;
  pinnedObjective: string | null;
  workspace: ResearchWorkspaceSummary | null;
  missionTimeline: MissionTimeline;
  canResume: boolean;
  providerSelection: AgentProviderSelection | null;
  setProviderSelection: (next: AgentProviderSelection | null) => void;
}

export function useAgentSession(): UseAgentSessionResult {
  // Keep the server render and the browser's first render identical. Browser
  // persistence is applied after mount by the hydration effect below.
  const [turns, setTurns] = useState<AgentSessionTurn[]>([]);
  const [conversationHistory, setConversationHistory] = useState<ConversationHistoryPage>({
    totalTurns: 0,
    hasOlder: false,
    oldestTurnId: null,
  });
  const [loadingOlderTurns, setLoadingOlderTurns] = useState(false);
  const [olderTurnsError, setOlderTurnsError] = useState(false);
  const [isThinking, setIsThinking] = useState(false);
  const [sessionHydrated, setSessionHydrated] = useState(false);
  const [sessionHydrationError, setSessionHydrationError] = useState(false);
  const [sessionRecoveryRequired, setSessionRecoveryRequired] = useState(false);
  const [sessionSwitchRecoveryRequired, setSessionSwitchRecoveryRequired] = useState(false);
  const [sessionPersistenceError, setSessionPersistenceError] = useState(false);
  const [hydrationRetryToken, setHydrationRetryToken] = useState(0);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [entityMemory, setEntityMemory] =
    useState<ConversationEntityMemory | null>(null);
  const [pendingProposedAction, setPendingProposedAction] =
    useState<ProposedAction | null>(null);
  const [pinnedObjective, setPinnedObjective] = useState<string | null>(null);
  const [workspace, setWorkspace] =
    useState<ResearchWorkspaceSummary | null>(null);
  const [missionTimeline, setMissionTimeline] = useState<MissionTimeline>(() =>
    emptyMissionTimeline(),
  );
  const [providerSelection, setProviderSelectionState] =
    useState<AgentProviderSelection | null>(null);
  const providerSelectionRef = useRef<AgentProviderSelection | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const activeTurnRef = useRef<string | null>(null);
  const openedRef = useRef(false);
  const turnsRef = useRef<AgentSessionTurn[]>([]);
  const entityRef = useRef<ConversationEntityMemory | null>(null);
  const pendingRef = useRef<ProposedAction | null>(null);
  const workspaceRef = useRef<ResearchWorkspaceSummary | null>(null);
  const missionRef = useRef<MissionTimeline>(emptyMissionTimeline());
  const persistReady = useRef(false);
  const hydratingRef = useRef(true);
  const sessionIdRef = useRef<string | null>(null);
  const persistenceSessionIdRef = useRef<string | null>(null);
  const sessionOwnerConfirmedRef = useRef(false);
  const serverUpdatedAtRef = useRef<string>(new Date(0).toISOString());
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncPromiseRef = useRef<Promise<boolean> | null>(null);
  const syncQueuedRef = useRef(false);
  const olderTurnsRequestRef = useRef(0);
  const skipNextTurnsServerSyncRef = useRef(false);

  useEffect(() => {
    persistReady.current = true;
  }, []);

  useEffect(() => {
    const existing = readAgentProviderSelection();
    if (!existing) return;
    providerSelectionRef.current = existing;
    queueMicrotask(() => {
      setProviderSelectionState(existing);
    });
  }, []);

  const setProviderSelection = useCallback(
    (next: AgentProviderSelection | null) => {
      providerSelectionRef.current = next;
      setProviderSelectionState(next);
      if (typeof window !== "undefined") {
        try {
          if (!next) sessionStorage.removeItem("rextora.agent.providerSelection");
          else
            sessionStorage.setItem(
              "rextora.agent.providerSelection",
              JSON.stringify(next),
            );
        } catch {
          /* ignore */
        }
      }
    },
    [],
  );

  const syncToServer = useCallback(async (immediate = false) => {
    const sessionId = sessionIdRef.current ?? ensureClientSessionId();
    sessionIdRef.current = sessionId;
    if (hydratingRef.current || !sessionOwnerConfirmedRef.current) return false;

    const run = async () => {
      const currentSync = syncPromiseRef.current;
      if (currentSync) {
        // A caller that needs a flush (for example before switching sessions)
        // must wait for the in-flight write and its queued latest snapshot.
        syncQueuedRef.current = true;
        return await currentSync;
      }

      const syncPromise = (async () => {
        let succeeded = true;
        try {
        do {
          syncQueuedRef.current = false;
          const updatedAt = new Date().toISOString();
          const localPending = pendingRef.current;
          const patch = buildSessionPatch({
            sessionId,
            updatedAt,
            turns: turnsRef.current,
            entityMemory: entityRef.current,
            pendingApproval: localPending,
            workspace: workspaceRef.current,
            missionTimeline: missionRef.current,
            context: collectLifecycleContext(),
          });
          const result = await patchAgentSessionClient(patch);
          if (!result?.session) {
            succeeded = false;
            continue;
          }
          const persistedTurnIds = new Set(
            result.session.conversationTurns.map((turn) => turn.id),
          );
          const submittedTurnIds = new Set((patch.conversationTurns ?? []).map((turn) => turn.id));
          const localUnpersistedTurns = turnsRef.current.filter(
            (turn) => submittedTurnIds.has(turn.id) && !persistedTurnIds.has(turn.id),
          );
          const hasUnpersistedResponse = localUnpersistedTurns.some(
            (turn) => Boolean(turn.response || turn.error),
          );
          const hydrated = hydrateStateFromRecord(result.session);
          const mergedPending = reconcilePendingApprovalAfterSync({
            submitted: localPending,
            current: pendingRef.current,
            authoritative: hydrated.pendingProposedAction,
          });
          if (mergedPending !== pendingRef.current) {
            pendingRef.current = mergedPending;
            setPendingProposedAction(mergedPending);
          }
          const currentEntityMemory = entityRef.current;
          if (
            currentEntityMemory &&
            currentEntityMemory.pendingProposedAction !== mergedPending &&
            JSON.stringify(currentEntityMemory.pendingProposedAction) !== JSON.stringify(mergedPending)
          ) {
            const reconciledEntityMemory = {
              ...currentEntityMemory,
              pendingProposedAction: mergedPending,
            };
            entityRef.current = reconciledEntityMemory;
            setEntityMemory(reconciledEntityMemory);
          }
          succeeded = result.applied || !hasUnpersistedResponse;
          sessionIdRef.current = result.session.sessionId;
          persistenceSessionIdRef.current = result.session.sessionId;
          serverUpdatedAtRef.current = result.session.updatedAt;
          if (result.conversationHistory) {
            setConversationHistory((current) => ({
              ...current,
              totalTurns: result.conversationHistory!.totalTurns,
              oldestTurnId: current.oldestTurnId ?? result.conversationHistory!.oldestTurnId,
            }));
          }
          if (!result.applied) {
            const mergedById = new Map(turnsRef.current.map((turn) => [turn.id, turn]));
            for (const turn of hydrated.turns) mergedById.set(turn.id, turn);
            for (const turn of localUnpersistedTurns) mergedById.set(turn.id, turn);
            const mergedTurns = [...mergedById.values()].sort((a, b) =>
              a.timestamp.localeCompare(b.timestamp),
            );
            // Reconcile with the server's authoritative task/plan projection,
            // unless a newer local approval changed while this write was in flight.
            const mergedPendingPlan = entityRef.current?.pendingPlan ?? null;
            pendingRef.current = mergedPending;
            turnsRef.current = mergedTurns;
            setTurns(mergedTurns);
            const mergedEntityMemory = hydrated.entityMemory
              ? {
                  ...hydrated.entityMemory,
                  pendingProposedAction: mergedPending,
                  // A conflict snapshot may predate the just-returned plan.
                  // Keep the locally reviewed plan paired with its pending action.
                  pendingPlan: mergedPendingPlan ?? hydrated.entityMemory.pendingPlan,
                }
              : hydrated.entityMemory;
            entityRef.current = mergedEntityMemory;
            setEntityMemory(mergedEntityMemory);
            setPendingProposedAction(mergedPending);
            setPinnedObjective(hydrated.pinnedObjective);
            setWorkspace(hydrated.workspace);
            if (hydrated.missionTimeline) {
              setMissionTimeline(hydrated.missionTimeline);
            }
            applyServerRecordToCache(result.session);
            // Retry from the merged local approval snapshot so a stale conflict
            // response cannot leave the visible approval unpersisted.
            syncQueuedRef.current = true;
          } else {
            applyServerRecordToCache(result.session);
          }
        } while (syncQueuedRef.current);
        setSessionPersistenceError(!succeeded);
        return succeeded;
        } catch {
          setSessionPersistenceError(true);
          return false;
        }
      })();
      syncPromiseRef.current = syncPromise;
      try {
        return await syncPromise;
      } finally {
        if (syncPromiseRef.current === syncPromise) {
          syncPromiseRef.current = null;
        }
      }
    };

    if (immediate) {
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
      return await run();
    }

    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    syncTimerRef.current = setTimeout(() => {
      void run();
    }, SYNC_DEBOUNCE_MS);
    return true;
  }, []);

  useEffect(() => {
    let cancelled = false;
    const sessionId = ensureClientSessionId();
    sessionIdRef.current = sessionId;

    void (async () => {
      // Defer the external-store hydration until after the mount effect returns.
      await Promise.resolve();
      if (cancelled) return;
      // A direct Storage visit should not compete with the large Agent snapshot.
      await waitForStorageEntry();
      if (cancelled) return;
      let fetched: Awaited<ReturnType<typeof fetchAgentSession>>;
      try {
        fetched = await fetchAgentSession(sessionId);
      } catch {
        fetched = { ok: false, status: 0 };
      }
      if (cancelled) return;

      if (!fetched.ok) {
        setSessionRecoveryRequired(fetched.recoveryRequired === true);
        setSessionHydrationError(true);
        return;
      }

      // The server returns the authenticated owner's opaque session key.
      // Browser caches are scoped to it, never to the global legacy keys.
      sessionIdRef.current = fetched.session.sessionId;
      persistenceSessionIdRef.current = fetched.session.sessionId;
      setActiveSessionId(fetched.session.sessionId);
      sessionOwnerConfirmedRef.current = true;
      const hydrated = hydrateStateFromRecord(fetched.session);
      serverUpdatedAtRef.current = fetched.session.updatedAt;
      setTurns(hydrated.turns);
      setConversationHistory(fetched.conversationHistory);
      setEntityMemory(hydrated.entityMemory);
      setPendingProposedAction(hydrated.pendingProposedAction);
      setPinnedObjective(hydrated.pinnedObjective);
      setWorkspace(hydrated.workspace);
      if (hydrated.missionTimeline) {
        setMissionTimeline(hydrated.missionTimeline);
      } else {
        setMissionTimeline(
          buildMissionTimeline({
            entities: hydrated.entityMemory,
            workspace: hydrated.workspace,
          }),
        );
      }
      applyServerRecordToCache(fetched.session);
      hydratingRef.current = false;
      setSessionHydrated(true);
    })();

    return () => {
      cancelled = true;
    };
  }, [hydrationRetryToken, syncToServer]);

  const retrySessionHydration = useCallback(() => {
    if (sessionHydrated) return;
    setSessionHydrationError(false);
    setSessionRecoveryRequired(false);
    setHydrationRetryToken((current) => current + 1);
  }, [sessionHydrated]);

  const refreshConversationFromServer = useCallback(async () => {
    const sessionId = sessionIdRef.current;
    if (!sessionId || !sessionOwnerConfirmedRef.current) return false;
    const fetched = await fetchAgentSession(sessionId);
    if (!fetched.ok || sessionIdRef.current !== sessionId) return false;

    const serverTurns = hydrateStateFromRecord(fetched.session).turns;
    const serverTurnIds = new Set(serverTurns.map((turn) => turn.id));
    const localUnpersistedTurns = turnsRef.current.filter((turn) => !serverTurnIds.has(turn.id));
    const mergedTurns = [...serverTurns, ...localUnpersistedTurns].sort((a, b) =>
      a.timestamp.localeCompare(b.timestamp),
    );
    turnsRef.current = mergedTurns;
    serverUpdatedAtRef.current = fetched.session.updatedAt;
    setConversationHistory(fetched.conversationHistory);
    skipNextTurnsServerSyncRef.current = true;
    setTurns(mergedTurns);
    return true;
  }, []);

  const retrySessionPersistence = useCallback(
    () => syncToServer(true),
    [syncToServer],
  );

  useEffect(() => {
    turnsRef.current = turns;
    if (!persistReady.current || hydratingRef.current) return;
    persistTurns(turns, persistenceSessionIdRef.current);
    if (skipNextTurnsServerSyncRef.current) {
      skipNextTurnsServerSyncRef.current = false;
      return;
    }
    void syncToServer();
  }, [turns, syncToServer]);

  useEffect(() => {
    entityRef.current = entityMemory;
    if (!persistReady.current || hydratingRef.current) return;
    persistEntityMemory(entityMemory, persistenceSessionIdRef.current);
    persistWorkspaceBundle({
      entityMemory,
      workspace: workspaceRef.current,
      missionTimeline: missionRef.current,
      lastRoute:
        typeof window !== "undefined" ? window.location.pathname : null,
      updatedAt: new Date().toISOString(),
    }, persistenceSessionIdRef.current);
    void syncToServer();
  }, [entityMemory, syncToServer]);

  useEffect(() => {
    pendingRef.current = pendingProposedAction;
    if (hydratingRef.current) return;
    void syncToServer();
  }, [pendingProposedAction, syncToServer]);

  useEffect(() => {
    workspaceRef.current = workspace;
    if (!persistReady.current || hydratingRef.current) return;
    persistWorkspaceBundle({
      entityMemory: entityRef.current,
      workspace,
      missionTimeline: missionRef.current,
      lastRoute:
        typeof window !== "undefined" ? window.location.pathname : null,
      updatedAt: new Date().toISOString(),
    }, persistenceSessionIdRef.current);
    void syncToServer();
  }, [workspace, syncToServer]);

  useEffect(() => {
    missionRef.current = missionTimeline;
    if (!persistReady.current || hydratingRef.current) return;
    persistWorkspaceBundle({
      entityMemory: entityRef.current,
      workspace: workspaceRef.current,
      missionTimeline,
      lastRoute:
        typeof window !== "undefined" ? window.location.pathname : null,
      updatedAt: new Date().toISOString(),
    }, persistenceSessionIdRef.current);
    void syncToServer();
  }, [missionTimeline, syncToServer]);

  useEffect(() => {
    if (!openedRef.current) {
      openedRef.current = true;
      analytics.agentOpened();
    }
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    };
  }, []);

  const sendQuery = useCallback(async (
    query: string,
    contextOverride?: Partial<AgentLifecycleContext>,
    followUpContext?: { selectedBacktestRunId?: string },
    retryTurnId?: string,
  ) => {
    const trimmed = query.trim();
    if (!trimmed) return;
    const retryTurn = retryTurnId
      ? turnsRef.current.find((turn) => turn.id === retryTurnId)
      : undefined;
    if (retryTurnId && (!retryTurn || !retryTurn.error || retryTurn.isLoading)) return;
    const approvalCommand = trimmed === "진행해" || trimmed === "취소해";
    if (activeTurnRef.current) {
      const inFlight = turnsRef.current.find((t) => t.id === activeTurnRef.current);
      if (inFlight?.isLoading) {
        if (!approvalCommand) return;
        abortRef.current?.abort();
        setTurns((prev) =>
          prev.map((t) =>
            t.id === inFlight.id ? { ...t, isLoading: false } : t,
          ),
        );
      }
      activeTurnRef.current = null;
      setIsThinking(false);
    }

    const id = retryTurn?.id ?? `turn-${Date.now()}`;
    const requestAttemptId = `attempt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const timestamp = retryTurn?.timestamp ?? new Date().toISOString();

    const newTurn: AgentSessionTurn = {
      ...retryTurn,
      id,
      query: trimmed,
      response: null,
      error: null,
      isLoading: true,
      timestamp,
    };

    const turnsWithRequest = retryTurn
      ? turnsRef.current.map((turn) => turn.id === id ? newTurn : turn)
      : [...turnsRef.current, newTurn];
    turnsRef.current = turnsWithRequest;
    setTurns(turnsWithRequest);
    setIsThinking(true);

    const history: AgentTurn[] = turnsRef.current
      .slice(-5)
      .flatMap<AgentTurn>((t) => {
        const msgs: AgentTurn[] = [
          { role: "user", content: t.query, timestamp: t.timestamp },
        ];
        if (t.response) {
          const content =
            t.response.conclusionKo || t.response.interpretationKo || "";
          msgs.push({
            role: "agent",
            content: content.slice(0, 280),
            timestamp: t.response.respondedAt,
          });
        }
        return msgs;
      });

    if (abortRef.current && activeTurnRef.current) {
      const supersededId = activeTurnRef.current;
      abortRef.current.abort();
      setTurns((prev) =>
        prev.map((t) =>
          t.id === supersededId ? { ...t, isLoading: false } : t,
        ),
      );
    }
    const controller = new AbortController();
    abortRef.current = controller;
    activeTurnRef.current = id;

    const context = { ...collectLifecycleContext(), ...contextOverride };
    const clientTimeout = window.setTimeout(() => {
      controller.abort();
    }, CLIENT_REQUEST_TIMEOUT_MS);

    // Prefer live ref; if a stale session sync cleared it, recover the latest
    // proposed action from the conversation so Approve still executes once.
    const recoveredPending = recoverPendingAction({
      livePending: pendingRef.current,
      turns: turnsRef.current,
      entityMemory: entityRef.current,
    });
    if (recoveredPending && !pendingRef.current) {
      pendingRef.current = recoveredPending;
      setPendingProposedAction(recoveredPending);
    }

    try {
      const res = await fetch("/api/rextora/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: trimmed,
          turnId: id,
          requestAttemptId,
          history,
          context,
          entityMemory: entityRef.current,
          pendingProposedAction: recoveredPending,
          pendingApprovals: recoveredPending ? [recoveredPending] : [],
          conversationContext: [...turnsRef.current]
            .reverse()
            .find((turn) => turn.response?.conversationContext)
            ?.response?.conversationContext,
          sessionId: sessionIdRef.current ?? ensureClientSessionId(),
          providerSelection: providerSelectionRef.current,
          ...(followUpContext?.selectedBacktestRunId
            ? { selectedBacktestRunId: followUpContext.selectedBacktestRunId }
            : {}),
        }),
        signal: controller.signal,
      });

      const raw = await res.text();
      if (!raw.trim()) {
        setTurns((prev) =>
          prev.map((t) =>
            t.id === id
              ? {
                  ...t,
                  isLoading: false,
                  error: "서버 응답이 비어 있습니다. 잠시 후 다시 시도해 주세요.",
                }
              : t,
          ),
        );
        return;
      }
      let data: AgentResponse | AgentErrorResponse;
      try {
        data = JSON.parse(raw) as AgentResponse | AgentErrorResponse;
      } catch {
        const looksHtml = raw.trimStart().startsWith("<");
        setTurns((prev) =>
          prev.map((t) =>
            t.id === id
              ? {
                  ...t,
                  isLoading: false,
                  error: looksHtml
                    ? "서버가 HTML 오류 페이지를 반환했습니다. 잠시 후 다시 시도해 주세요."
                    : "응답 형식이 올바르지 않습니다.",
                }
              : t,
          ),
        );
        return;
      }

      if ("error" in data) {
        setTurns((prev) =>
          prev.map((t) =>
            t.id === id ? { ...t, isLoading: false, error: data.messageKo } : t,
          ),
        );
      } else {
        analytics.messageSent(data.intentType, trimmed.length);

        if (data.safetyBlocked) {
          analytics.safetyBlocked(data.intentType);
        }

        if (data.interpretationSource === "llm" && data.providerMeta) {
          analytics.llmAnswerReturned(
            data.intentType,
            data.providerMeta.provider,
            data.providerMeta.latencyMs,
            data.providerMeta.cached,
          );
          if (data.providerMeta.errorKo) {
            analytics.providerError(data.providerMeta.provider, "fallback");
          }
        } else {
          analytics.localAnswerReturned(data.intentType, data.facts.length);
        }

        if (data.actions.length > 0) {
          analytics.resultExplained(data.intentType);
        }

        if (data.entityMemory) {
          const pendingPlan =
            data.intentType === "cancel_pending" || data.executionResult
              ? null
              : data.plan ?? data.entityMemory.pendingPlan;
          const nextEntityMemory = { ...data.entityMemory, pendingPlan };
          entityRef.current = nextEntityMemory;
          setEntityMemory(nextEntityMemory);
          setPinnedObjective(nextEntityMemory.pinnedObjectiveKo);
        }
        if (data.pinnedObjectiveKo) {
          setPinnedObjective(data.pinnedObjectiveKo);
        }
        if (data.workspace) {
          workspaceRef.current = data.workspace;
          setWorkspace(data.workspace);
        }
        let nextPending = pendingRef.current;
        if (data.intentType === "cancel_pending") {
          nextPending = null;
        } else if (data.executionResult) {
          nextPending = null;
        } else if (data.conversationRoute?.mode === "READ_AND_ANSWER") {
          // Server is authoritative for read turns: echo unexecuted pending or null.
          nextPending =
            data.proposedAction ??
            data.entityMemory?.pendingProposedAction ??
            null;
        } else if (data.proposedAction) {
          nextPending = data.proposedAction;
        } else if (data.entityMemory?.pendingProposedAction) {
          nextPending = data.entityMemory.pendingProposedAction;
        } else if (data.intentType === "approve_pending") {
          nextPending = null;
        }
        pendingRef.current = nextPending;
        setPendingProposedAction(nextPending);

        const timelinePendingAction =
          data.intentType === "cancel_pending" || data.executionResult
            ? null
            : nextPending;
        const timelinePendingPlan =
          data.intentType === "cancel_pending" || data.executionResult
            ? null
            : data.plan ?? data.entityMemory?.pendingPlan ?? null;
        const nextTimeline =
          data.intentType === "cancel_pending" || data.executionResult
            ? buildMissionTimeline({
                entities: data.entityMemory ?? entityRef.current,
                workspace: data.workspace ?? workspaceRef.current,
                workingState: data.conversationState ?? null,
                pendingAction: null,
                pendingPlan: null,
              })
            : (data.missionTimeline ??
              buildMissionTimeline({
                entities: data.entityMemory ?? entityRef.current,
                workspace: data.workspace ?? workspaceRef.current,
                workingState: data.conversationState ?? null,
                pendingAction: timelinePendingAction,
                pendingPlan: timelinePendingPlan,
              }));
        missionRef.current = nextTimeline;
        setMissionTimeline(nextTimeline);

        const turnsWithResponse = turnsRef.current.map((turn) =>
          turn.id === id ? { ...turn, isLoading: false, response: data } : turn,
        );
        turnsRef.current = turnsWithResponse;
        setTurns(turnsWithResponse);
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        setTurns((prev) =>
          prev.map((t) =>
            t.id === id && t.isLoading
              ? {
                  ...t,
                  isLoading: false,
                  error:
                    "응답 시간이 초과되었거나 생성이 중지되었습니다. 다시 시도해 주세요.",
                }
              : t,
          ),
        );
      } else {
      setTurns((prev) =>
        prev.map((t) =>
          t.id === id
            ? {
                ...t,
                isLoading: false,
                error:
                  "에이전트에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.",
              }
            : t,
        ),
      );
      }
    } finally {
      window.clearTimeout(clientTimeout);
      if (activeTurnRef.current === id) {
        activeTurnRef.current = null;
        abortRef.current = null;
        await syncToServer(true);
        setIsThinking(false);
      }
    }
  }, [syncToServer]);

  const cancelPendingPlan = useCallback(() => {
    void sendQuery("취소");
  }, [sendQuery]);

  const resumeWhereLeftOff = useCallback(async () => {
    const memory = entityRef.current ?? loadEntityMemory(persistenceSessionIdRef.current);
    if (memory?.pendingProposedAction) {
      await sendQuery("이어서 진행해줘. 지금 승인하면 어떤 일이 일어나?");
      return;
    }
    if (memory?.pinnedObjectiveKo || memory?.previousRecommendation) {
      await sendQuery("이어서 하자. 다음 단계는?");
      return;
    }
    await sendQuery("오늘 무엇을 해야 하지?");
  }, [sendQuery]);

  const stopResponse = useCallback(() => {
    const activeId = activeTurnRef.current;
    if (!activeId) return;
    abortRef.current?.abort();
    activeTurnRef.current = null;
    abortRef.current = null;
    setTurns((prev) =>
      prev.map((turn) =>
        turn.id === activeId
          ? {
              ...turn,
              isLoading: false,
              error:
                "응답 생성을 중지했습니다. 같은 질문을 다시 시도할 수 있습니다.",
            }
          : turn,
      ),
    );
    setIsThinking(false);
    void syncToServer(true);
  }, [syncToServer]);

  const switchSession = useCallback(async (requestedSessionId: string) => {
    if (!requestedSessionId || isThinking) return false;
    setSessionSwitchRecoveryRequired(false);
    olderTurnsRequestRef.current += 1;
    setLoadingOlderTurns(false);
    setOlderTurnsError(false);
    if (!(await syncToServer(true))) return false;
    const fetched = await fetchAgentSession(requestedSessionId);
    if (!fetched.ok) {
      setSessionSwitchRecoveryRequired(fetched.recoveryRequired === true);
      return false;
    }

    const record = fetched.session;
    const hydrated = hydrateStateFromRecord(record);
    hydratingRef.current = true;
    sessionOwnerConfirmedRef.current = true;
    sessionIdRef.current = record.sessionId;
    persistenceSessionIdRef.current = record.sessionId;
    serverUpdatedAtRef.current = record.updatedAt;
    turnsRef.current = hydrated.turns;
    entityRef.current = hydrated.entityMemory;
    pendingRef.current = hydrated.pendingProposedAction;
    workspaceRef.current = hydrated.workspace;
    const nextTimeline = hydrated.missionTimeline ?? buildMissionTimeline({
      entities: hydrated.entityMemory,
      workspace: hydrated.workspace,
    });
    missionRef.current = nextTimeline;
    saveSessionId(record.sessionId);
    setActiveSessionId(record.sessionId);
    setTurns(hydrated.turns);
    setConversationHistory(fetched.conversationHistory);
    setEntityMemory(hydrated.entityMemory);
    setPendingProposedAction(hydrated.pendingProposedAction);
    setPinnedObjective(hydrated.pinnedObjective);
    setWorkspace(hydrated.workspace);
    setMissionTimeline(nextTimeline);
    applyServerRecordToCache(record);
    hydratingRef.current = false;
    setSessionHydrated(true);
    setSessionSwitchRecoveryRequired(false);
    return true;
  }, [isThinking, syncToServer]);

  const loadOlderTurns = useCallback(async () => {
    const sessionId = sessionIdRef.current;
    const beforeTurnId = conversationHistory.oldestTurnId;
    if (!sessionId || !beforeTurnId || !conversationHistory.hasOlder || loadingOlderTurns) return;
    const requestId = ++olderTurnsRequestRef.current;
    setLoadingOlderTurns(true);
    setOlderTurnsError(false);
    try {
      const fetched = await fetchAgentSession(sessionId, beforeTurnId);
      if (requestId !== olderTurnsRequestRef.current || sessionIdRef.current !== sessionId) return;
      if (!fetched.ok) {
        setOlderTurnsError(true);
        return;
      }
      const olderTurns = hydrateStateFromRecord(fetched.session).turns;
      const existingIds = new Set(turnsRef.current.map((turn) => turn.id));
      const mergedTurns = [
        ...olderTurns.filter((turn) => !existingIds.has(turn.id)),
        ...turnsRef.current,
      ];
      turnsRef.current = mergedTurns;
      setTurns(mergedTurns);
      setConversationHistory(fetched.conversationHistory);
    } catch {
      if (requestId === olderTurnsRequestRef.current) setOlderTurnsError(true);
    } finally {
      if (requestId === olderTurnsRequestRef.current) setLoadingOlderTurns(false);
    }
  }, [conversationHistory, loadingOlderTurns]);

  const clearSession = useCallback(() => {
    if (isThinking) return;
    const newSessionId = generateSessionId();
    void switchSession(newSessionId).then((opened) => {
      if (!opened) return;
      // New conversation adopts global default — clear per-chat override.
      clearAgentProviderSelection();
      providerSelectionRef.current = null;
      setProviderSelectionState(null);
    });
  }, [isThinking, switchSession]);

  const canResume =
    turns.length > 0 ||
    Boolean(
      entityMemory?.pinnedObjectiveKo ||
        entityMemory?.pendingProposedAction ||
        entityMemory?.previousRecommendation,
    );

  return {
    turns,
    conversationHistory,
    loadingOlderTurns,
    loadOlderTurns,
    olderTurnsError,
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
    sendQuery,
    stopResponse,
    clearSession,
    switchSession,
    cancelPendingPlan,
    resumeWhereLeftOff,
    entityMemory,
    pendingProposedAction,
    pinnedObjective,
    workspace,
    missionTimeline,
    canResume,
    providerSelection,
    setProviderSelection,
  };
}
