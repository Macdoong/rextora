"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { isTestResearchJob } from "@/src/lib/rextora/strategySearch/testJobFilter";
import { observeSearchTerminalJobs } from "@/src/lib/rextora/strategySearch/searchTerminalNotification";
import { fetchJsonCached, readJsonCacheSnapshot } from "@/src/lib/rextora/client/requestCache";
import { useAuth } from "@/components/rextora/auth/AuthSessionProvider";
import {
  DASHBOARD_RESEARCH_LIST_LIMIT,
  buildDashboardAttentionItems,
  buildDashboardPrimaryAction,
  selectDashboardResearch,
  shouldFetchDashboardGenerationHint,
  type DashboardPrimaryAction,
  type DashboardResearchSelection,
  type DashboardReviewItem,
} from "./dashboardResearchSelection";

export type ResearchJob = {
  id: string;
  searchName?: string;
  status: string;
  executionActive?: boolean;
  symbols?: string[];
  timeframe?: string;
  createdAt?: string | number | null;
  uniqueEvaluatedCount?: number | null;
  qualifiedCount?: number | null;
  statistics?: { passed?: number | null };
  elapsedMs?: number;
  remainingMs?: number | null;
  maxRuntimeMs?: number | null;
  generationCount?: number;
  currentBestName?: string | null;
  improvementCount?: number;
  pipelineStageLabelKo?: string | null;
  latestWeaknessKo?: string | null;
};

export type DashPosition = {
  symbol?: string;
  side?: string;
  unrealizedPnl?: number;
  markFresh?: boolean;
  pnlPct?: number;
  leverage?: number;
  entryPrice?: number;
  currentPrice?: number;
  protectionLabel?: string;
};

export type DashRecentTrade = {
  realizedUsdt?: number;
  time?: string;
};

export type DashStatus = {
  dataProvenance?: {
    accountEquity?: "paper_session" | "exchange" | "unavailable";
    positions?: "persisted_paper" | "sample" | "exchange" | "unavailable";
  };
  liveAllowed?: boolean;
  canStartLive?: boolean;
  liveBlockReason?: string | null;
  botStatusLabel?: string;
  modeLabel?: string;
  safetyLabel?: string;
  lastUpdatedAt?: string;
  activeStrategy?: { name: string; paramsHash: string } | null;
  positions?: DashPosition[];
  recentTrades?: DashRecentTrade[];
  todayStats?: {
    realizedPnlUsdt?: number;
    unrealizedPnlUsdt?: number;
    unrealizedPnlAvailable?: boolean;
    trades?: number;
    winRate?: number;
    accountEquity?: number;
    feeUsdt?: number;
    fundingUsdt?: number;
    slippageUsdt?: number;
  };
  metrics?: {
    todayRealizedPnlUsdt?: number;
    todayUnrealizedPnlUsdt?: number;
    todayUnrealizedPnlAvailable?: boolean;
    accountEquity?: number;
    winRate?: number;
  };
  operations?: {
    watchedSymbolCount?: number;
    eligibleCandidateCount?: number;
    openPositionCount?: number;
    queueStatusLabel?: string;
  };
  emergencyActive?: boolean;
  risk?: {
    dailyLossLimitPct?: number;
    currentDailyLossPct?: number;
    usagePct?: number;
    accountDrawdownPct?: number;
    accountLossLimitPct?: number;
    consecutiveLosses?: number;
    consecutiveLossLimit?: number;
    dailyTrades?: number;
    maxDailyTrades?: number;
    openPositions?: number;
    maxPositions?: number;
    currentLeverage?: number;
    maxLeverage?: number;
    riskState?: string;
  };
};

export type ReviewItem = DashboardReviewItem;

export type PrimaryAction = DashboardPrimaryAction;

export function formatMs(
  ms: number | null | undefined,
  opts?: { legacyLabel?: string },
): string {
  if (ms == null || !Number.isFinite(ms)) {
    return opts?.legacyLabel ?? "시간 정보 없음";
  }
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}시간 ${m}분`;
  if (m > 0) return `${m}분`;
  return `${s}초`;
}

export function formatUsdt(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v.toFixed(2)} USDT`;
}

export function historyStatusLabel(status: string): string {
  if (status === "completed") return "완료";
  if (status === "cancelled") return "취소";
  if (status === "failed") return "실패";
  return status;
}

export function useDashboardData() {
  const { user } = useAuth();
  const userId = user?.userId ?? "";
  const [strategyCount, setStrategyCount] = useState<number | null>(null);
  const [jobs, setJobs] = useState<ResearchJob[]>([]);
  const [researchSnapshotStale, setResearchSnapshotStale] = useState(false);
  const [status, setStatus] = useState<DashStatus | null>(null);
  const [paperName, setPaperName] = useState<string | null>(null);
  const [paperSessionStatus, setPaperSessionStatus] = useState<string | null>(
    null,
  );
  const [generationHint, setGenerationHint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const [jRes, dRes, sRes, pRes] = await Promise.all([
        fetchJsonCached<{ ok?: boolean; error?: string; data?: { jobs?: ResearchJob[] } | ResearchJob[] }>(
          `/api/rextora/strategy-search?limit=${DASHBOARD_RESEARCH_LIST_LIMIT}`,
          { ttlMs: 2_000, scope: userId },
        ),
        fetchJsonCached<{ ok?: boolean; error?: string; data?: { status?: DashStatus }; status?: DashStatus }>(
          "/api/rextora/trading/dashboard",
          { ttlMs: 0, scope: userId },
        ),
        fetchJsonCached<{ ok?: boolean; error?: string; data?: Array<{ paperActive?: boolean; name?: string }> }>(
          "/api/rextora/strategies",
          { ttlMs: 2_000, scope: userId },
        ),
        fetchJsonCached<{
          ok?: boolean;
          error?: string;
          data?: {
            active?: {
              strategyName?: string;
              strategyId?: string;
              status?: string;
              exchangeCalled?: boolean;
            } | null;
          };
        }>("/api/rextora/paper/session?active=1", { ttlMs: 0, scope: userId }),
      ]);
      if (jRes?.ok === false) throw new Error(jRes.error || "탐색 현황을 불러오지 못했습니다.");
      if (dRes?.ok === false) throw new Error(dRes.error || "대시보드 상태를 불러오지 못했습니다.");
      if (sRes?.ok === false) throw new Error(sRes.error || "전략 목록을 불러오지 못했습니다.");
      if (pRes?.ok === false) throw new Error(pRes.error || "모의매매 상태를 불러오지 못했습니다.");
      const list: ResearchJob[] = Array.isArray(jRes.data)
        ? jRes.data
        : (jRes.data?.jobs ?? []);
      const visible = Array.isArray(list)
        ? list.filter((j) => !isTestResearchJob(j))
        : [];
      setJobs(visible);
      setStrategyCount(Array.isArray(sRes.data) ? sRes.data.length : null);
      setResearchSnapshotStale(false);
      setStatus(dRes.data?.status ?? dRes.status ?? null);
      const session = pRes.data?.active ?? null;
      if (session?.status) {
        setPaperName(session.strategyName ?? session.strategyId ?? null);
        setPaperSessionStatus(session.status);
      } else {
        const active = (sRes.data ?? []).find(
          (s: { paperActive?: boolean; name?: string }) => s.paperActive,
        );
        setPaperName(active?.name ?? null);
        setPaperSessionStatus(null);
      }

      const research = selectDashboardResearch(visible);
      if (shouldFetchDashboardGenerationHint(research) && research.executingResearch?.id) {
        try {
          const g = await fetch(
            `/api/rextora/strategy-search/${encodeURIComponent(research.executingResearch.id)}/generations`,
          ).then((r) => r.json());
          const latest = g.data?.latestWeakness;
          const findings = latest?.findings as
            | Array<{ messageKo?: string }>
            | undefined;
          setGenerationHint(
            findings?.[0]?.messageKo ??
              (g.data?.generationCount
                ? `세대 ${g.data.generationCount}`
                : null),
          );
        } catch {
          setGenerationHint(null);
        }
      } else {
        setGenerationHint(null);
      }
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "대시보드 로드 실패");
    } finally {
      setInitialLoading(false);
    }
  }, [userId]);

  // Seed only read-only research summaries from the current owner's in-memory
  // cache. Account/session permissions below remain fresh server reads.
  useEffect(() => {
    if (!userId) return;
    let active = true;
    const jobsUrl = `/api/rextora/strategy-search?limit=${DASHBOARD_RESEARCH_LIST_LIMIT}`;
    const jobsSnapshot = readJsonCacheSnapshot<{
      data?: { jobs?: ResearchJob[] } | ResearchJob[];
    }>(jobsUrl, userId, 120_000);
    const strategiesSnapshot = readJsonCacheSnapshot<{
      data?: Array<{ paperActive?: boolean; name?: string }>;
    }>("/api/rextora/strategies", userId, 120_000);
    queueMicrotask(() => {
    if (!active) return;
    if (jobsSnapshot) {
      const rows = Array.isArray(jobsSnapshot.value.data)
        ? jobsSnapshot.value.data
        : jobsSnapshot.value.data?.jobs ?? [];
      if (Array.isArray(rows)) {
        setJobs(rows.filter((job) => !isTestResearchJob(job)));
        setResearchSnapshotStale(!jobsSnapshot.fresh);
      }
    }
    if (strategiesSnapshot && Array.isArray(strategiesSnapshot.value.data)) {
      setStrategyCount(strategiesSnapshot.value.data.length);
    }
    });
    return () => { active = false; };
  }, [userId]);

  useEffect(() => {
    const refreshIfVisible = () => {
      if (!document.hidden) void refresh();
    };
    const boot = window.setTimeout(refreshIfVisible, 0);
    const t = setInterval(refreshIfVisible, 8000);
    document.addEventListener("visibilitychange", refreshIfVisible);
    return () => {
      window.clearTimeout(boot);
      clearInterval(t);
      document.removeEventListener("visibilitychange", refreshIfVisible);
    };
  }, [refresh]);

  const researchSelection: DashboardResearchSelection<ResearchJob> = useMemo(
    () => selectDashboardResearch(jobs),
    [jobs],
  );
  const completedRecent = jobs.filter((j) =>
    ["completed", "cancelled", "failed"].includes(j.status),
  )[0];
  const terminalResearch = useMemo(
    () => jobs.filter((j) => j.status === "completed" || j.status === "failed"),
    [jobs],
  );

  useEffect(() => {
    observeSearchTerminalJobs(terminalResearch);
  }, [terminalResearch]);

  const reviewItems = useMemo(() => {
    const items: ReviewItem[] = [
      ...buildDashboardAttentionItems(
        researchSelection.visibleAttentionResearch,
      ),
    ];
    if (completedRecent && completedRecent.status === "completed") {
      items.push({
        what: `완료된 탐색: ${completedRecent.searchName || completedRecent.id}`,
        why: "합격 전략을 검토하고 백테스트·모의 매매로 이어갈지 결정이 필요합니다.",
        href: `/results?jobId=${encodeURIComponent(completedRecent.id)}`,
        actionLabel: "탐색 결과 확인",
      });
    }
    if (!status?.canStartLive && status?.liveBlockReason) {
      items.push({
        what: `실전 차단: ${status.liveBlockReason}`,
        why: "실전 게이트·승인·위험 조건을 충족해야 합니다.",
        href: "/live-trading",
        actionLabel: "실전 게이트 확인",
      });
    }
    if (status?.emergencyActive) {
      items.push({
        what: "긴급 정지 활성",
        why: "수동 재활성화 전까지 신규 실전 진입이 차단됩니다.",
        href: "/settings",
        actionLabel: "설정에서 확인",
      });
    }
    return items;
  }, [completedRecent, researchSelection.visibleAttentionResearch, status]);

  const primaryAction = useMemo(
    () => buildDashboardPrimaryAction(researchSelection, completedRecent),
    [researchSelection, completedRecent],
  );

  return {
    jobs,
    strategyCount,
    researchSnapshotStale,
    status,
    paperName,
    paperSessionStatus,
    generationHint,
    error,
    initialLoading,
    researchSelection,
    executingResearch: researchSelection.executingResearch,
    pendingResearch: researchSelection.pendingResearch,
    attentionResearch: researchSelection.attentionResearch,
    allAttentionResearch: researchSelection.allAttentionResearch,
    visibleAttentionResearch: researchSelection.visibleAttentionResearch,
    attentionTotal: researchSelection.attentionTotal,
    attentionHiddenCount: researchSelection.attentionHiddenCount,
    activeResearch: researchSelection.currentResearch,
    completedRecent,
    terminalResearch,
    reviewItems,
    primaryAction,
  };
}
