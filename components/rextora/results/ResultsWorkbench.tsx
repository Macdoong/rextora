"use client";

import "../research-workspaces.css";
import "./results-v6.css";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/components/rextora/auth/AuthSessionProvider";
import { fetchJsonCached, invalidateUserJsonCache, readJsonCacheSnapshot } from "@/src/lib/rextora/client/requestCache";
import { finishStorageEntry, waitForStorageEntry } from "@/src/lib/rextora/client/storageEntryPriority";
import { Badge, Button, Card, ConfirmDialog, Metric, RenameDialog, Skeleton, StatusBanner } from "@/components/ui/primitives";
import type { StatusBannerStatus } from "@/components/ui/primitives";
import { EmptyState } from "@/components/rextora/EmptyState";
import { CurrentResearchResultsPanel } from "@/components/rextora/results/CurrentResearchResultsPanel";
import type { ResearchResultCardView } from "@/components/rextora/strategySearch/types";
import { ResultsPerformanceChart } from "./ResultsPerformanceChart";
import { StorageEntryTrace, type StorageEntryMarks } from "./StorageEntryTrace";
import { researchIdentity, resolveLibraryProfitFactor, type ResearchProfitFactorEvidence } from "./libraryProfitFactor";
import { V6EmptyAnalysis, V6FinancialStats, V6TabNavigation, v6Return, v6Drawdown } from "./ResultsV6Presentation";
import { historyStatusLabelKo } from "@/components/rextora/strategySearch/formatters";
import { terminationReasonLabelKo } from "@/src/lib/rextora/strategySearch/terminationReason";
import { ResultsIcon } from "@/components/rextora/results/resultsIcons";
import { ResultsDecisionGuide } from "@/components/rextora/results/ResultsDecisionGuide";
import { buildSearchCompareHref } from "@/components/rextora/strategySearch/searchJobComparison";
import { SearchJobExportMenu } from "@/components/rextora/strategySearch/SearchJobExportMenu";
import {
  groupHistoryByDate,
  historyPassShare,
  libraryLifecycleRail,
} from "@/components/rextora/results/resultsVisualModel";
import type { StrategySearchJobStatus } from "@/components/rextora/strategySearch/types";
import {
  recommendStrategyAction,
  type StrategyRecommendation,
} from "@/src/lib/rextora/results/recommendation";
import {
  evaluateHighlightEligibility,
  metricStatusKo,
} from "@/src/lib/rextora/results/eligibility";
import { selectResultsReviewFrontier } from "@/src/lib/rextora/results/resultsReviewSelection";
import { evaluateLiveCandidateRegistration } from "@/src/lib/rextora/results/liveCandidateEligibility";
import { isTestStrategyRecord } from "@/src/lib/rextora/strategy/strategyTestFilter";
import {
  assetCountForLoadState,
  aggregateResearchProjectionCounts,
  formatAssetCount,
  type AssetCountSource,
} from "@/src/lib/rextora/researchAssetsAggregation";
import {
  filterBulkArchiveCandidates,
  filterBulkDeleteCandidates,
  selectFailedJobIds,
  selectOldJobIds,
  selectUserStoppedJobIds,
} from "@/components/rextora/results/researchHistoryBulk";
import {
  countLibraryCategories,
  filterLibraryStrategies,
  libraryCategoryOf,
  parseLibraryProvenance,
  isLibraryArchived,
  LIBRARY_CUSTOMER_FILTERS,
  LIBRARY_FILTER_BUTTONS,
  type LibraryCategory,
} from "@/components/rextora/results/libraryFilterUtils";
import {
  buildHighlightBacktestHref,
  parseCandidateIterationSearchParam,
  parseCandidateReviewTokenSearchParam,
  retainSelectedResearchJobId,
  syncResultsJobIdSearchParam,
} from "@/components/rextora/results/resultsJobUrl";
import {
  customerCandidateName,
  customerMddLabel,
  customerSearchTitle,
  dedupeCustomerParts,
  historyDeleteBlockedMessage,
  paperLifecycleNote,
  nextStoragePhase,
  type StorageViewPhase,
} from "@/components/rextora/results/resultsCustomerCopy";
import { useRelatedBacktestRuns } from "./useRelatedBacktestRuns";
import {
  authorizedArchivedResearchCount,
  storageAggregatePresentation,
} from "./storageSummaryPresentation";
import { strategyVaultPresentation } from "./strategyVaultPresentation";
import { DemoDataBadge } from "@/components/rextora/DemoDataBadge";
import { clearPaperPrepareIdempotencyKey, paperPrepareIdempotencyKey } from "@/src/lib/rextora/paper/paperActionIdempotency";
import {
  isDemoJobId,
  isDemoSearchName,
} from "@/src/lib/rextora/firstRun/demoIdentity";

function parseSourceResearchJobId(
  description: string | null | undefined,
): string | null {
  return parseLibraryProvenance(description).sourceResearchJobId;
}

type StrategyRow = {
  id: string;
  name: string;
  paramsHash: string;
  params?: Record<string, unknown>;
  strategyRevision?: string;
  paperActive?: boolean;
  liveActive?: boolean;
  liveEligible?: boolean;
  createdAt?: string;
  updatedAt?: string;
  type?: string | null;
  strategyType?: string | null;
  testData?: boolean;
  metadata?: { testData?: boolean };
  lastBacktest?: {
    totalReturn?: number;
    mdd?: number;
    tradeCount?: number;
    /** Legacy / store field used by strategyStore updates */
    trades?: number;
    winRate?: number;
    profitFactor?: number;
    passed?: boolean;
  } | null;
  sourceStatus?: string;
  description?: string;
  symbols?: string[];
  timeframe?: string;
  strategyHash?: string;
};

type PaperSessionSummary = {
  id: string;
  strategyId: string;
  status:
    | "pending_approval"
    | "ready"
    | "active"
    | "paused"
    | "stopped"
    | "failed";
};

const PAPER_REVIEW_INELIGIBLE_ERROR =
  "저장된 탐색 작업과 통과 후보를 확인할 수 없어 Paper 준비를 중단했습니다.";

type JobSummary = {
  id: string;
  searchName?: string;
  status: StrategySearchJobStatus;
  completionReason?: string | null;
  qualifiedCount?: number | null;
  uniqueEvaluatedCount?: number | null;
  registeredCount?: number | null;
  elapsedMs?: number | null;
  symbols?: string[];
  timeframe?: string | null;
  currentSearchFamily?: string | null;
  bestScore?: number | null;
  rankingGroups?: unknown[] | null;
  bestReturn?: number | null;
  createdAt?: string;
  updatedAt?: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  isArchived?: boolean;
};

type DeletionImpactPreview = {
  classification: "deletable" | "archive_only" | "protected";
  reasonsKo: string[];
  researchJobCount: number;
  trialCount: number;
  top10Count: number;
  registeredStrategyRefs: string[];
  backtestRefs: string[];
  paperRefs: string[];
  liveRefs: string[];
  bytesToRemove: number;
  protectedItems: string[];
};

type StorageSummaryView = {
  totalJobs: number | null;
  activeJobs: number | null;
  archivedJobs: number | null;
  totalTrialFiles: number | null;
  top10Files: number | null;
  totalBytes: number | null;
  inventoryComplete?: boolean;
  rawTrialRetentionPolicy: string | null;
  cache?: import("@/src/lib/rextora/strategySearch/storageSummaryCache").CachedStorageSummary["cache"];
};

type RawTrialPreview = {
  jobId: string;
  policy: string;
  retainedTrialCount: number;
  protectedTrialCount: number;
  deletableTrialCount: number;
  storageBytes: number;
  deleted?: number;
};

type Category = Exclude<
  LibraryCategory,
  "all" | "current" | "newest" | "recommended"
>;

const RESULTS_NAV_ITEMS = [
  { id: "results-section-outcome", label: "탐색 결과" },
  { id: "results-section-top10", label: "TOP 10" },
  { id: "results-section-library", label: "라이브러리" },
  { id: "results-section-history", label: "연구·저장소 관리" },
] as const;

type ResultsTabId =
  | "summary"
  | "explorer"
  | "library"
  | "history"
  | "advanced";

const RESULTS_TABS: ReadonlyArray<{
  id: ResultsTabId;
  label: string;
  section: string;
}> = [
  { id: "summary", label: "결과 요약", section: "results-section-outcome" },
  { id: "explorer", label: "후보 비교", section: "results-raw-candidates" },
  { id: "library", label: "전략 보관함", section: "results-section-library" },
  { id: "history", label: "탐색 이력", section: "results-section-history" },
  { id: "advanced", label: "저장소", section: "results-storage-summary" },
];

function sectionToTab(id: string): ResultsTabId {
  if (id === "results-section-library") return "library";
  if (id === "results-section-history") return "history";
  if (
    id === "results-section-raw-mgmt" ||
    id === "results-storage-summary"
  ) {
    return "advanced";
  }
  if (
    id === "results-section-top10" ||
    id === "results-raw-candidates" ||
    id === "results-section-rank-history"
  ) {
    return "explorer";
  }
  return "summary";
}

function formatPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${(v * 100).toFixed(2)}%`;
}

function formatMdd(v: number | null | undefined): string {
  return customerMddLabel(v);
}

function customerJobTitle(
  job: {
    searchName?: string | null;
    symbols?: string[] | null;
    timeframe?: string | null;
    currentSearchFamily?: string | null;
  },
  fallback: string,
): string {
  return customerSearchTitle({
    searchName: job.searchName,
    symbol: job.symbols?.[0],
    timeframe: job.timeframe,
    family: job.currentSearchFamily,
    fallback,
  });
}

function categoryOf(s: StrategyRow): Category {
  return libraryCategoryOf(s);
}

function tradeCountOf(s: StrategyRow): number | null {
  const bt = s.lastBacktest;
  if (!bt) return null;
  const n = bt.tradeCount ?? bt.trades;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

function strengthWeakness(s: StrategyRow): { strength: string; weakness: string } {
  const bt = s.lastBacktest;
  if (!bt) {
    return { strength: "백테스트 대기", weakness: "성과 데이터 없음" };
  }
  const trades = tradeCountOf(s) ?? 0;
  const strength =
    (bt.totalReturn ?? 0) > 0
      ? `순수익 ${formatPct(bt.totalReturn)}`
      : `거래 ${trades}건`;
  const weakness =
    Math.abs(bt.mdd ?? 0) > 0.2
      ? `최대 낙폭 ${formatMdd(bt.mdd)}`
      : trades < 10
        ? "거래 수 부족"
        : "추가 검증 권장";
  return { strength, weakness };
}

type LibraryLoadState =
  | "loading"
  | "loaded"
  | "true_empty"
  | "partial"
  | "error";

function deriveMessageStatus(msg: string | null): StatusBannerStatus {
  if (!msg) return "idle";
  const m = msg.toLowerCase();
  if (
    m.includes("실패") ||
    m.includes("오류") ||
    m.includes("못했습니다") ||
    m.includes("할 수 없습니다") ||
    m.includes("않습니다") ||
    m.includes("없습니다")
  )
    return "error";
  if (
    m.includes("등록했습니다") ||
    m.includes("저장했습니다") ||
    m.includes("삭제했습니다") ||
    m.includes("보관했습니다") ||
    m.includes("복원했습니다") ||
    m.includes("처리했습니다") ||
    m.includes("적용했습니다")
  )
    return "success";
  return "info";
}

function paperSessionForStrategy(
  session: PaperSessionSummary | null,
  strategyId: string,
): PaperSessionSummary | null {
  if (!session || session.strategyId !== strategyId) return null;
  return session;
}

function paperActionForStrategy(
  session: PaperSessionSummary | null,
  strategyId: string,
  blockedReason?: string,
): {
  label: string;
  href?: string;
  kind: "link" | "prepare" | "blocked";
  reason?: string;
} {
  // A canonical Paper refusal is authoritative for this mounted Results view.
  // Do not keep inviting an identical request based only on a saved Backtest.
  if (blockedReason) {
    return { label: "Paper 준비 보류", kind: "blocked", reason: blockedReason };
  }
  const match = paperSessionForStrategy(session, strategyId);
  if (match?.status === "pending_approval" || match?.status === "ready") {
    return {
      label: "승인 대기 · 모의매매",
      href: `/paper-trading?strategyId=${encodeURIComponent(strategyId)}&sessionId=${encodeURIComponent(match.id)}`,
      kind: "link",
    };
  }
  if (match?.status === "active" || match?.status === "paused") {
    return {
      label: "모의매매 보기",
      href: `/paper-trading?strategyId=${encodeURIComponent(strategyId)}`,
      kind: "link",
    };
  }
  if (match?.status === "stopped" || match?.status === "failed") {
    return {
      label: "모의매매 재준비",
      kind: "prepare",
    };
  }
  return {
    label: "모의매매 준비",
    kind: "prepare",
  };
}

function paperStatusLabel(
  session: PaperSessionSummary | null,
  strategy: StrategyRow,
): string | null {
  const match = paperSessionForStrategy(session, strategy.id);
  return paperLifecycleNote({
    sessionStatus: match?.status ?? null,
    paperActive: !match && strategy.paperActive === true ? true : null,
  });
}

export function ResultsWorkbench({
  isolatedDetailed = false,
  readOnlyVerification = false,
  safeReadData = false,
}: {
  isolatedDetailed?: boolean;
  readOnlyVerification?: boolean;
  /** Use bounded, recovery-free reads while keeping the normal Results actions visible. */
  safeReadData?: boolean;
} = {}) {
  const boundedReadPath = readOnlyVerification || safeReadData;
  const { user } = useAuth();
  const cacheScope = user?.userId ?? "";
  const searchParams = useSearchParams();
  const jobIdFromUrl = searchParams.get("jobId");
  const candidateIteration = parseCandidateIterationSearchParam(
    searchParams.get("candidateIteration"),
  );
  const candidateReviewToken = parseCandidateReviewTokenSearchParam(
    searchParams.get("candidateReviewToken"),
  );
  const [selectedJobIdOverride, setSelectedJobIdOverride] = useState<
    string | null | undefined
  >(undefined);
  const selectedJobIdOverrideRef = useRef<string | null | undefined>(undefined);
  const [retainedJobId, setRetainedJobId] = useState<string | null>(null);
  const [strategies, setStrategies] = useState<StrategyRow[]>([]);
  const [researchCards, setResearchCards] = useState<ResearchResultCardView[]>([]);
  const [paperSession, setPaperSession] = useState<PaperSessionSummary | null>(
    null,
  );
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const currentJobsRef = useRef<JobSummary[]>([]);
  const [readOnlyNextCursor, setReadOnlyNextCursor] = useState<string | null>(null);
  const [readOnlyPageLoading, setReadOnlyPageLoading] = useState(false);
  const [jobsLoadState, setJobsLoadState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [archivedQueryState, setArchivedQueryState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [category, setCategory] = useState<LibraryCategory>("all");
  const [librarySearch, setLibrarySearch] = useState("");
  const [libraryOrder, setLibraryOrder] = useState("default");
  const [inspectedStrategyId, setInspectedStrategyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [researchSnapshotStale, setResearchSnapshotStale] = useState(false);
  const [loading, setLoading] = useState(true);
  const [summaryRefresh, setSummaryRefresh] = useState(0);
  const [summaryRefreshing, setSummaryRefreshing] = useState(false);
  const [summaryRefreshError, setSummaryRefreshError] = useState<string | null>(
    null,
  );
  const [loadingTimedOut, setLoadingTimedOut] = useState(false);
  const [libraryLoadState, setLibraryLoadState] =
    useState<LibraryLoadState>("loading");
  const strategiesAuthoritativeRef = useRef(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [paperPreparationBlocks, setPaperPreparationBlocks] = useState<Record<string, string>>({});
  const [storageSummary, setStorageSummary] = useState<StorageSummaryView | null>(
    null,
  );
  const [storagePhase, setStoragePhase] = useState<StorageViewPhase>("idle");
  const storageFlightRef = useRef<Promise<void> | null>(null);
  const storageVisitRef = useRef<number | null>(null);
  const storageMountedRef = useRef(false);
  const storageRequestsRef = useRef(0);
  const storageTimingRef = useRef<{ visit: number; start: number; end: number; requests: number } | null>(null);
  const [storageTiming, setStorageTiming] = useState<{ startMs: number; responseMs: number; renderMs: number; requests: number; usable: boolean; trace?: StorageEntryMarks } | null>(null);
  const storageTraceEnabled = searchParams.get("storageTrace") === "1" &&
    (user?.role === "ceo" || user?.role === "admin");
  const storageTraceRef = useRef<StorageEntryMarks>({});
  useEffect(() => { storageTraceRef.current.mounted = performance.now(); }, []);
  const [historyImpact, setHistoryImpact] = useState<
    Record<string, DeletionImpactPreview | null>
  >({});
  const [historyBusyJobId, setHistoryBusyJobId] = useState<string | null>(null);
  const [historyView, setHistoryView] = useState<"default" | "archived">(
    "default",
  );
  const [historySearch, setHistorySearch] = useState("");
  const [historySort, setHistorySort] = useState<
    "newest" | "evaluated" | "qualified" | "name"
  >("newest");
  const [selectedHistoryIds, setSelectedHistoryIds] = useState<Set<string>>(
    new Set(),
  );
  const [bulkBusy, setBulkBusy] = useState(false);
  const impactsFetchedRef = useRef(new Set<string>());
  const [rawPreview, setRawPreview] = useState<RawTrialPreview | null>(null);
  const [rawBusy, setRawBusy] = useState(false);
  const HISTORY_PREVIEW_LIMIT = 8;
  const [libraryOpen, setLibraryOpen] = useState(true);
  const [resultsTab, selectTab] = useState<ResultsTabId>(() => {
    const requested = RESULTS_TABS.find(({ id }) => id === searchParams.get("tab"));
    return requested?.id ?? (candidateIteration == null && candidateReviewToken == null ? "summary" : "explorer");
  });
  function setResultsTab(tab: ResultsTabId) {
    if (tab !== "advanced") finishStorageEntry();
    selectTab(tab);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", tab);
    window.history.replaceState(null, "", url.pathname + url.search);
    window.dispatchEvent(new Event("rextora:locationchange"));
  }
  useEffect(() => {
    if (resultsTab === "advanced") {
      storageVisitRef.current = storageMountedRef.current ? performance.now() : 0;
      storageRequestsRef.current = 0;
    }
    storageMountedRef.current = true;
  }, [resultsTab]);
  const [libraryShowAll, setLibraryShowAll] = useState(false);
  const { strategyId: runsPanelStrategyId, runs: relatedRuns, busy: relatedRunsBusy,
    error: relatedRunsError, load: loadRelatedRuns, removeRun } = useRelatedBacktestRuns();
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [activeSection, setActiveSection] = useState("results-section-outcome");
  const LIBRARY_PREVIEW_LIMIT = 5;

  // ── Confirm dialog state ──────────────────────────────────────────────────
  type ConfirmState = {
    title: string;
    description: string;
    confirmLabel?: string;
    onConfirm: () => Promise<void>;
  };
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  async function runConfirmedAction(state: ConfirmState) {
    setConfirmBusy(true);
    try {
      await state.onConfirm();
    } catch {
      setMessage("요청 결과를 확인하지 못했습니다. 상태를 새로고침한 뒤 다시 확인하세요.");
    } finally {
      setConfirmBusy(false);
      setConfirmState(null);
    }
  }

  // ── Rename dialog state ───────────────────────────────────────────────────
  type RenameState = {
    id: string;
    currentValue: string;
    onConfirm: (next: string) => Promise<void>;
  };
  const [renameState, setRenameState] = useState<RenameState | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);

  async function runRenameAction(state: RenameState, next: string) {
    setRenameBusy(true);
    try {
      await state.onConfirm(next);
    } finally {
      setRenameBusy(false);
      setRenameState(null);
    }
  }

  // ── Strategy-delete 3-way choice dialog ──────────────────────────────────
  type DeleteChoiceState = {
    strategyId: string;
    reasonKo: string;
    backtestCount: number;
    paperCount: number;
  };
  const [deleteChoiceState, setDeleteChoiceState] = useState<DeleteChoiceState | null>(null);
  const [deleteChoiceBusy, setDeleteChoiceBusy] = useState(false);

  const selectedJobId = retainSelectedResearchJobId({
    override: selectedJobIdOverride,
    jobIdFromUrl,
    retainedJobId,
    jobIds: jobs.map((job) => job.id),
  });
  const selectedJob =
    selectedJobId == null
      ? null
      : jobs.find((j) => j.id === selectedJobId) ?? null;

  const selectResearchJobForView = useCallback((jobId: string) => {
    selectedJobIdOverrideRef.current = jobId;
    setSelectedJobIdOverride(jobId);
    setRetainedJobId(jobId);
    if (typeof window !== "undefined") {
      try {
        const next = syncResultsJobIdSearchParam(window.location.href, jobId);
        window.history.replaceState({}, "", next);
      } catch {
        /* ignore */
      }
    }
  }, [setSelectedJobIdOverride, setRetainedJobId]);

  const refreshSeqRef = useRef(0);
  const refreshAbortRef = useRef<AbortController | null>(null);
  const boundedReadSeqRef = useRef(0);
  const boundedReadAbortRef = useRef<AbortController | null>(null);

  const fetchOwnedJson = useCallback(<T,>(url: string, options: {signal: AbortSignal; ttlMs: number; force: boolean}) => {
    if (cacheScope) return fetchJsonCached<T>(url, {...options, scope: cacheScope});
    // No owner identity means no cache; this also keeps unauthenticated test
    // renders from accidentally sharing a process-wide response.
    return fetch(url, {signal: options.signal, cache: "no-store"}).then(async (response) => {
      if (!response.ok) throw new Error(`요청 실패 (${response.status})`);
      return await response.json() as T;
    });
  }, [cacheScope]);

  const refreshReadOnlyPage = useCallback(async (cursor: string | null = null, append = false) => {
    if (!boundedReadPath) return;
    boundedReadAbortRef.current?.abort();
    const controller = new AbortController();
    boundedReadAbortRef.current = controller;
    const requestSequence = ++boundedReadSeqRef.current;
    if (resultsTab === "advanced") {
      setLoading(false);
      setReadOnlyPageLoading(false);
      return;
    }
    setReadOnlyPageLoading(true);
    if (!append) setLoading(true);
    try {
      let nextItems: StrategyRow[] | JobSummary[] = [];
      let nextCursor: string | null = null;
      if (resultsTab === "library") {
        const params = new URLSearchParams({ readOnlyPage: "1", limit: "40" });
        if (cursor) params.set("cursor", cursor);
        const response = await fetch(`/api/rextora/strategies?${params}`, { cache: "no-store", signal: controller.signal });
        if (requestSequence !== boundedReadSeqRef.current) return;
        const payload = await response.json() as { ok?: boolean; data?: { items?: StrategyRow[]; nextCursor?: string | null } };
        if (requestSequence !== boundedReadSeqRef.current) return;
        if (!response.ok || !payload.ok || !Array.isArray(payload.data?.items)) {
          throw new Error("읽기 전용 전략 목록을 불러오지 못했습니다.");
        }
        nextItems = payload.data.items;
        nextCursor = payload.data.nextCursor ?? null;
        strategiesAuthoritativeRef.current = true;
        setStrategies((current) => append ? [...current, ...(nextItems as StrategyRow[])] : nextItems as StrategyRow[]);
        setLibraryLoadState(nextItems.length === 0 && !append ? "true_empty" : "loaded");
      } else if (jobIdFromUrl && resultsTab !== "history" && !append) {
        const params = new URLSearchParams({ readOnlyPage: "1", jobId: jobIdFromUrl });
        const response = await fetch(`/api/rextora/strategy-search?${params}`, { cache: "no-store", signal: controller.signal });
        if (requestSequence !== boundedReadSeqRef.current) return;
        const payload = await response.json() as { ok?: boolean; data?: JobSummary };
        if (requestSequence !== boundedReadSeqRef.current) return;
        if (!response.ok || !payload.ok || !payload.data || payload.data.id !== jobIdFromUrl) {
          throw new Error("선택한 탐색 기록을 읽기 전용으로 확인하지 못했습니다.");
        }
        nextItems = [payload.data];
        setJobs([payload.data]);
        currentJobsRef.current = [payload.data];
        setJobsLoadState("ready");
        setRetainedJobId(jobIdFromUrl);
      } else {
        const params = new URLSearchParams({ readOnlyPage: "1", limit: "40" });
        if (cursor) params.set("cursor", cursor);
        if (resultsTab === "history" && historyView === "archived") params.set("archivedOnly", "true");
        const response = await fetch(`/api/rextora/strategy-search?${params}`, { cache: "no-store", signal: controller.signal });
        if (requestSequence !== boundedReadSeqRef.current) return;
        const payload = await response.json() as { ok?: boolean; data?: { jobs?: JobSummary[]; nextCursor?: string | null } };
        if (requestSequence !== boundedReadSeqRef.current) return;
        if (!response.ok || !payload.ok || !Array.isArray(payload.data?.jobs)) {
          throw new Error("읽기 전용 탐색 목록을 불러오지 못했습니다.");
        }
        nextItems = payload.data.jobs;
        nextCursor = payload.data.nextCursor ?? null;
        setJobs((current) => append ? [...current, ...(nextItems as JobSummary[])] : nextItems as JobSummary[]);
        setJobsLoadState("ready");
        setArchivedQueryState("ready");
        setRetainedJobId((current) => {
          if (selectedJobIdOverrideRef.current !== undefined) return selectedJobIdOverrideRef.current;
          if (jobIdFromUrl) return jobIdFromUrl;
          const merged = append ? [...currentJobsRef.current, ...(nextItems as JobSummary[])] : nextItems as JobSummary[];
          return current && merged.some((job) => job.id === current) ? current : merged[0]?.id ?? null;
        });
        currentJobsRef.current = append ? [...currentJobsRef.current, ...(nextItems as JobSummary[])] : nextItems as JobSummary[];
      }
      setReadOnlyNextCursor(nextCursor);
      setError(null);
    } catch (cause) {
      if (controller.signal.aborted || requestSequence !== boundedReadSeqRef.current) return;
      setError(cause instanceof Error ? cause.message : "읽기 전용 조회에 실패했습니다.");
      if (!append) {
        setJobsLoadState("error");
        setLibraryLoadState("error");
      }
    } finally {
      if (requestSequence === boundedReadSeqRef.current) {
        setLoading(false);
        setLoadingTimedOut(false);
        setReadOnlyPageLoading(false);
      }
    }
  }, [
    boundedReadPath,
    historyView,
    jobIdFromUrl,
    resultsTab,
    setArchivedQueryState,
    setError,
    setJobs,
    setJobsLoadState,
    setLibraryLoadState,
    setLoading,
    setLoadingTimedOut,
    setReadOnlyNextCursor,
    setReadOnlyPageLoading,
    setRetainedJobId,
    setStrategies,
  ]);

  const refreshPrimary = useCallback(async (viewOverride?: "default" | "archived", force = false) => {
    if (boundedReadPath) {
      await refreshReadOnlyPage(null, false);
      return;
    }
    const view = viewOverride ?? historyView;
    if (view === "archived") setArchivedQueryState("loading");
    refreshAbortRef.current?.abort();
    const controller = new AbortController();
    refreshAbortRef.current = controller;
    const seq = ++refreshSeqRef.current;
    try {
      const historyQuery =
        view === "archived"
          ? "?limit=40&archivedOnly=true"
          : "?limit=40";
      // Primary shell: jobs + strategies only (storage-summary is deferred).
      // Only user-owned research lists receive a short warm cache. The current
      // Paper session remains a no-store authoritative read on every visit.
      const [sRes, jRes, pRes] = await Promise.all([
        fetchOwnedJson<{ok?: boolean; data?: StrategyRow[]}>(
          "/api/rextora/strategies",
          {ttlMs: 5_000, force, signal: controller.signal},
        ),
        fetchOwnedJson<{ok?: boolean; data?: {jobs?: JobSummary[]} | JobSummary[]}>(
          `/api/rextora/strategy-search${historyQuery}`,
          {ttlMs: 2_000, force, signal: controller.signal},
        ),
        fetch("/api/rextora/paper/session?active=1", {
          signal: controller.signal,
          cache: "no-store",
        }).then((r) => r.json()),
      ]);
      if (seq !== refreshSeqRef.current) return;
      // Never wipe existing lists on failed/partial polls (avoids empty flash).
      if (sRes?.ok && Array.isArray(sRes.data)) {
        strategiesAuthoritativeRef.current = true;
        const next = sRes.data.filter(
          (s: StrategyRow & { testData?: boolean; metadata?: { testData?: boolean } }) =>
            !isTestStrategyRecord(s as never),
        );
        setStrategies(next);
        setLibraryLoadState(next.length === 0 ? "true_empty" : "loaded");
      } else if (!strategiesAuthoritativeRef.current && !(sRes?.ok)) {
        setLibraryLoadState("error");
      }
      if (jRes?.ok) {
        const list = Array.isArray(jRes.data) ? jRes.data : jRes.data?.jobs;
        if (Array.isArray(list)) {
          const jobList: JobSummary[] = list;
          setJobs(jobList);
          if (view === "archived") setArchivedQueryState("ready");
          setRetainedJobId((current) => {
            if (selectedJobIdOverrideRef.current !== undefined) return selectedJobIdOverrideRef.current;
            if (jobIdFromUrl) return jobIdFromUrl;
            if (
              current &&
              (jobList.length === 0 || jobList.some((job) => job.id === current))
            ) {
              return current;
            }
            return jobList[0]?.id ?? null;
          });
          setJobsLoadState("ready");
        } else {
          if (view === "archived") setArchivedQueryState("error");
          setJobsLoadState((prev) => (prev === "ready" ? prev : "error"));
        }
      } else {
        if (view === "archived") setArchivedQueryState("error");
        setJobsLoadState((prev) => (prev === "ready" ? prev : "error"));
      }
      if (pRes?.ok) {
        const active = pRes.data?.active ?? null;
        if (
          active &&
          typeof active.id === "string" &&
          typeof active.strategyId === "string" &&
          typeof active.status === "string"
        ) {
          setPaperSession({
            id: active.id,
            strategyId: active.strategyId,
            status: active.status,
          });
        } else {
          setPaperSession(null);
        }
      }
      if (sRes?.ok || jRes?.ok) setError(null);
      if (sRes?.ok && jRes?.ok) setResearchSnapshotStale(false);
    } catch (e) {
      if (seq !== refreshSeqRef.current) return;
      if (view === "archived") setArchivedQueryState("error");
      if (e instanceof DOMException && e.name === "AbortError") return;
      setError(e instanceof Error ? e.message : "결과 로드 실패");
    } finally {
      if (seq === refreshSeqRef.current) {
        setLoading(false);
        setLoadingTimedOut(false);
      }
    }
  }, [
    fetchOwnedJson,
    historyView,
    jobIdFromUrl,
    setError,
    setJobs,
    setJobsLoadState,
    setLibraryLoadState,
    setLoading,
    setLoadingTimedOut,
    setPaperSession,
    setStrategies,
    setArchivedQueryState,
    boundedReadPath,
    refreshReadOnlyPage,
  ]);

  // Seed the read-only research library/history from this owner's in-memory
  // cache so route revisits keep meaningful content visible during refresh.
  // The active Paper session remains a no-store authoritative request.
  useEffect(() => {
    if (boundedReadPath) return;
    if (!cacheScope || historyView !== "default") return;
    let active = true;
    const strategySnapshot = readJsonCacheSnapshot<{ ok?: boolean; data?: StrategyRow[] }>(
      "/api/rextora/strategies",
      cacheScope,
      120_000,
    );
    const jobsSnapshot = readJsonCacheSnapshot<{
      ok?: boolean;
      data?: { jobs?: JobSummary[] } | JobSummary[];
    }>("/api/rextora/strategy-search?limit=40", cacheScope, 120_000);
    let seeded = false;
    let stale = false;
    queueMicrotask(() => {
    if (!active) return;
    if (strategySnapshot?.value.ok && Array.isArray(strategySnapshot.value.data)) {
      const list = strategySnapshot.value.data.filter(
        (strategy: StrategyRow & { testData?: boolean; metadata?: { testData?: boolean } }) =>
          !isTestStrategyRecord(strategy as never),
      );
      setStrategies(list);
      setLibraryLoadState(list.length === 0 ? "true_empty" : "loaded");
      strategiesAuthoritativeRef.current = true;
      seeded = true;
      stale ||= !strategySnapshot.fresh;
    }
    if (jobsSnapshot?.value.ok) {
      const data = jobsSnapshot.value.data;
      const list = Array.isArray(data) ? data : data?.jobs ?? [];
      if (Array.isArray(list)) {
        setJobs(list);
        setJobsLoadState("ready");
        setArchivedQueryState("idle");
        setRetainedJobId((current) => {
          if (selectedJobIdOverride !== undefined) return selectedJobIdOverride;
          if (jobIdFromUrl) return jobIdFromUrl;
          return current && list.some((job) => job.id === current) ? current : list[0]?.id ?? null;
        });
        seeded = true;
        stale ||= !jobsSnapshot.fresh;
      }
    }
    if (seeded) setResearchSnapshotStale(stale);
    });
    return () => { active = false; };
  }, [boundedReadPath, cacheScope, historyView, jobIdFromUrl, selectedJobIdOverride]);

  const refreshAfterMutation = useCallback(async (view?: "default" | "archived") => {
    if (boundedReadPath) {
      await refreshReadOnlyPage(null, false);
      return;
    }
    if (cacheScope) {
      [
        "/api/rextora/strategies",
        "/api/rextora/strategy-search?limit=40",
        "/api/rextora/strategy-search?limit=40&archivedOnly=true",
        "/api/rextora/strategy-search?limit=100",
        "/api/rextora/strategy-search?limit=100&offset=0",
      ].forEach((url) => invalidateUserJsonCache(cacheScope, url));
    }
    await refreshPrimary(view, true);
  }, [boundedReadPath, cacheScope, refreshPrimary, refreshReadOnlyPage]);

  const refreshStorageSummary = useCallback(async () => {
    if (storageFlightRef.current) return storageFlightRef.current;
    const start = performance.now();
    const visit = storageVisitRef.current ?? 0; // document navigation start for direct entry
    storageTimingRef.current = { visit, start, end: start, requests: ++storageRequestsRef.current };
    if (storageTraceEnabled) {
      const { mounted, scheduled } = storageTraceRef.current;
      storageTraceRef.current = { mounted, scheduled, request: start };
    }
    const run = (async () => {
      setStoragePhase((phase) => nextStoragePhase(phase, "start"));
      try {
        const storageParams = new URLSearchParams();
        if (boundedReadPath) storageParams.set("readOnlyPage", "1");
        if (storageTraceEnabled) storageParams.set("storageTrace", "1");
        const serializedStorageParams = storageParams.toString();
        const storageQuery = serializedStorageParams ? `?${serializedStorageParams}` : "";
        const res = await fetch("/api/rextora/strategy-search/storage-summary" + storageQuery);
        if (storageTraceEnabled) {
          storageTraceRef.current.headers = performance.now();
          const timing = res.headers.get("Server-Timing");
          storageTraceRef.current.serverTiming = timing && /^(?:(?:auth|cache|serialize);dur=\d+(?:\.\d+)?(?:, )?)+$/.test(timing) ? timing : null;
        }
        const storageRes = (await res.json()) as {
          ok?: boolean;
          data?: StorageSummaryView;
        };
        if (storageTraceEnabled) storageTraceRef.current.parsed = performance.now();
        if (storageTimingRef.current) storageTimingRef.current.end = performance.now();
        if (!res.ok || !storageRes?.ok || !storageRes.data) {
          setStoragePhase((phase) => nextStoragePhase(phase, "error"));
          return;
        }
        setStorageSummary(storageRes.data);
        setStoragePhase((phase) => nextStoragePhase(phase, "success"));
      } catch {
        setStoragePhase((phase) => nextStoragePhase(phase, "error"));
      } finally {
        finishStorageEntry();
      }
    })();
    storageFlightRef.current = run;
    try {
      await run;
    } finally {
      storageFlightRef.current = null;
    }
  }, [boundedReadPath, setStoragePhase, setStorageSummary, storageTraceEnabled]);

  useEffect(() => {
    if (storagePhase !== "success" || !storageSummary || !storageTimingRef.current) return;
    const timing = { ...storageTimingRef.current };
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        if (storageTraceEnabled) storageTraceRef.current.rendered = performance.now();
        setStorageTiming({
        startMs: timing.start - timing.visit, responseMs: timing.end - timing.visit,
        renderMs: performance.now() - timing.visit, requests: timing.requests,
        usable: storageSummary.totalJobs != null || (storageSummary.cache?.cachedDirectories ?? 0) > 0,
        trace: storageTraceEnabled ? { ...storageTraceRef.current } : undefined,
        });
      });
    });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [storagePhase, storageSummary, storageTraceEnabled]);

  // The storage tab is the explicit request for this deferred, read-only summary.
  useEffect(() => {
    if (resultsTab !== "advanced") return;
    if (user?.role !== "ceo" && user?.role !== "admin") {
      finishStorageEntry();
      return;
    }
    if (storageTraceEnabled) storageTraceRef.current.scheduled = performance.now();
    const timer = window.setTimeout(() => void refreshStorageSummary(), 0);
    return () => window.clearTimeout(timer);
  }, [resultsTab, user?.role, refreshStorageSummary, storageTraceEnabled]);

  // All mutation workflows already converge through refresh(). Invalidate the
  // short-lived owner cache there so a write cannot leave a warmed list stale.
  const refresh = refreshAfterMutation;

  useEffect(() => {
    if (boundedReadPath) {
      if (resultsTab === "advanced") {
        boundedReadAbortRef.current?.abort();
        return;
      }
      const boot = window.setTimeout(() => void refreshReadOnlyPage(null, false), 0);
      return () => {
        window.clearTimeout(boot);
        boundedReadAbortRef.current?.abort();
        boundedReadSeqRef.current += 1;
      };
    }
    let cancelled = false;
    const boot = window.setTimeout(() => {
      void waitForStorageEntry().then(() => { if (!cancelled) void refreshPrimary(); });
    }, 0);
    const t = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void refreshPrimary();
    }, 30_000);
    return () => {
      cancelled = true;
      window.clearTimeout(boot);
      clearInterval(t);
      // A fetch adapter can settle after abort. Invalidate its generation
      // before the next selected-view request is allowed to render.
      refreshSeqRef.current += 1;
      refreshAbortRef.current?.abort();
    };
  }, [boundedReadPath, refreshPrimary, refreshReadOnlyPage, resultsTab, historyView]);

  useEffect(() => {
    if (!loading) return;
    const failsafe = window.setTimeout(() => {
      setLoading(false);
      setLoadingTimedOut(true);
      setJobsLoadState((prev) => (prev === "loading" ? "error" : prev));
      setError((prev) => prev ?? "결과 로드가 지연되어 중단했습니다. 새로고침하세요.");
    }, 20_000);
    return () => window.clearTimeout(failsafe);
  }, [loading]);

  // Close "더보기" dropdown when clicking outside any open card menu.
  useEffect(() => {
    if (!openMenuId) return;
    const close = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-results-library-menu]")) return;
      setOpenMenuId(null);
    };
    document.addEventListener("click", close, { capture: true });
    return () => document.removeEventListener("click", close, { capture: true });
  }, [openMenuId]);

  // Deletion-impact is expensive — only hydrate when research history is opened.
  useEffect(() => {
    if (boundedReadPath) return;
    if ((!historyOpen && resultsTab !== "history") || jobs.length === 0) return;
    const pending = jobs
      .map((j) => j.id)
      .filter((id) => !impactsFetchedRef.current.has(id));
    if (pending.length === 0) return;
    for (const id of pending) impactsFetchedRef.current.add(id);
    void (async () => {
      const results = await Promise.all(
        pending.map(async (jobId) => {
          try {
            const res = await fetch(
              `/api/rextora/strategy-search/${encodeURIComponent(jobId)}/deletion-impact`,
            );
            const json = await res.json();
            return {
              jobId,
              impact: json.ok ? (json.data as DeletionImpactPreview) : null,
            };
          } catch {
            return { jobId, impact: null };
          }
        }),
      );
      setHistoryImpact((prev) => {
        const next = { ...prev };
        for (const { jobId, impact } of results) {
          next[jobId] = impact;
        }
        return next;
      });
    })();
  }, [jobs, historyOpen, boundedReadPath, resultsTab]);

  function switchHistoryView(view: "default" | "archived") {
    if (view === historyView) return;
    impactsFetchedRef.current.clear();
    setHistoryImpact({});
    setSelectedHistoryIds(new Set());
    setHistoryView(view);
  }

  async function loadDeletionImpact(jobId: string) {
    if (boundedReadPath || impactsFetchedRef.current.has(jobId)) return;
    impactsFetchedRef.current.add(jobId);
    try {
      const response = await fetch(
        `/api/rextora/strategy-search/${encodeURIComponent(jobId)}/deletion-impact`,
      );
      const payload = await response.json();
      setHistoryImpact((current) => ({
        ...current,
        [jobId]: response.ok && payload.ok
          ? (payload.data as DeletionImpactPreview)
          : null,
      }));
    } catch {
      setHistoryImpact((current) => ({ ...current, [jobId]: null }));
    }
  }

  const ranked = useMemo(() => {
    const withBt = strategies.filter((s) => s.lastBacktest);
    const baseEligible = withBt.filter((s) => {
      const bt = s.lastBacktest!;
      return evaluateHighlightEligibility({
        hasBacktest: true,
        totalReturn: bt.totalReturn,
        mdd: bt.mdd,
        tradeCount: tradeCountOf(s),
        passed: bt.passed ?? true,
        strategyId: s.id,
        strategyHash: s.paramsHash,
        hasCostEvidence:
          (s as StrategyRow & { lastBacktest?: { totalCost?: number | null } })
            .lastBacktest?.totalCost != null ||
          (s as StrategyRow & {
            robustness?: { stressPassed?: boolean; stressEnabled?: boolean };
          }).robustness?.stressEnabled === true ||
          (s as StrategyRow & {
            robustness?: { stressPassed?: boolean };
          }).robustness?.stressPassed != null,
      }).eligible;
    });
    // Final recommendation requires robustness/overfitting evidence.
    // Empty overfittingInput → unavailable → not recommended (no fabrication).
    const recommendEligible = withBt.filter((s) => {
      const bt = s.lastBacktest!;
      const meta = s as StrategyRow & {
        robustness?: {
          jitterPassed?: boolean;
          stressPassed?: boolean;
          jitterEnabled?: boolean;
          stressEnabled?: boolean;
        };
        lastBacktest?: { totalCost?: number | null };
      };
      const rob = meta.robustness;
      const hasCostEvidence =
        meta.lastBacktest?.totalCost != null ||
        rob?.stressEnabled === true ||
        rob?.stressPassed != null;
      return evaluateHighlightEligibility({
        hasBacktest: true,
        totalReturn: bt.totalReturn,
        mdd: bt.mdd,
        tradeCount: tradeCountOf(s),
        passed: bt.passed ?? true,
        strategyId: s.id,
        strategyHash: s.paramsHash,
        hasCostEvidence,
        overfittingInput: rob
          ? {
              jitterEnabled: rob.jitterEnabled ?? true,
              jitterPassed: rob.jitterPassed ?? null,
              stressEnabled: rob.stressEnabled ?? true,
              stressPassed: rob.stressPassed ?? null,
              tradeCount: tradeCountOf(s),
              minTradeCount: 5,
            }
          : {},
      }).eligible;
    });
    const byReturn = [...withBt].sort(
      (a, b) =>
        (b.lastBacktest?.totalReturn ?? -Infinity) -
        (a.lastBacktest?.totalReturn ?? -Infinity),
    );
    const byStability = [...baseEligible].sort((a, b) => {
      const ma = Math.abs(a.lastBacktest?.mdd ?? 1);
      const mb = Math.abs(b.lastBacktest?.mdd ?? 1);
      if (ma !== mb) return ma - mb;
      return (b.lastBacktest?.profitFactor ?? 0) - (a.lastBacktest?.profitFactor ?? 0);
    });
    const reviewSelection = selectResultsReviewFrontier(recommendEligible.map((s) => ({
      id: s.id,
      totalReturn: s.lastBacktest?.totalReturn ?? null,
      mdd: s.lastBacktest?.mdd ?? null,
    })));
    const recommendEligibleById = new Map(recommendEligible.map((strategy) => [strategy.id, strategy]));
    const reviewOptions = reviewSelection.candidateIds
      .map((id) => recommendEligibleById.get(id))
      .filter((strategy): strategy is StrategyRow => Boolean(strategy));
    const topProfit = byReturn[0] ?? null;
    const topStable = byStability[0] ?? null;
    const topRecommend = reviewSelection.selectedId
      ? recommendEligibleById.get(reviewSelection.selectedId) ?? null
      : null;
    const roleIds = [topProfit?.id, topStable?.id, topRecommend?.id].filter(
      Boolean,
    ) as string[];
    const duplicateId =
      roleIds.length >= 2 && new Set(roleIds).size < roleIds.length
        ? roleIds.find((id, i) => roleIds.indexOf(id) !== i) ?? null
        : null;
    return {
      topProfit,
      topStable,
      topRecommend,
      reviewOptionsCount: reviewOptions.length,
      eligibleCount: recommendEligible.length,
      stabilityBlockReason:
        !loading && recommendEligible.length === 0
          ? "추천 가능한 안정 전략 없음 — 비용·거래 안정성·파라미터 민감도 등 필수 근거 충족을 확인한 합격 전략이 없습니다."
          : null,
      recommendationMessage:
        reviewSelection.kind === "COMPARE_OPTIONS"
          ? `수익률·낙폭 기준으로 비교할 후보 ${reviewOptions.length}개가 남아 단일 후보를 선택하지 않았습니다.`
          : null,
      duplicateId,
    };
  }, [strategies, loading]);

  const libraryStrategies = useMemo(() => strategies, [strategies]);

  const libraryCategoryCounts = useMemo(
    () =>
      countLibraryCategories(strategies, {
        selectedJobId,
        parseSourceResearchJobId,
      }),
    [strategies, selectedJobId],
  );

  const filtered = useMemo(() => {
    const categoryFiltered = filterLibraryStrategies(libraryStrategies, category, {
      selectedJobId,
      parseSourceResearchJobId,
    });
    const query = librarySearch.trim().toLocaleLowerCase("ko-KR");
    const matches = categoryFiltered.filter((strategy) => {
      if (!query) return true;
      const display =
        (strategy as { displayAlias?: string | null; displayName?: string | null })
          .displayAlias ||
        (strategy as { displayName?: string | null }).displayName ||
        strategy.name;
      return `${display} ${strategy.name}`.toLocaleLowerCase("ko-KR").includes(query);
    });
    if (libraryOrder === "return") {
      matches.sort((a, b) => (b.lastBacktest?.totalReturn ?? -Infinity) - (a.lastBacktest?.totalReturn ?? -Infinity));
    } else if (libraryOrder === "trades") {
      matches.sort((a, b) => (tradeCountOf(b) ?? -1) - (tradeCountOf(a) ?? -1));
    }
    return matches;
  }, [libraryStrategies, category, selectedJobId, librarySearch, libraryOrder]);

  async function setPaper(id: string) {
    const row = strategies.find((s) => s.id === id);
    const provenance = parseLibraryProvenance(row?.description);
    const symbol = row?.symbols?.[0] ?? "BTCUSDT";
    const timeframe = row?.timeframe ?? "15m";
    setBusyId(id);
    try {
      // Resolve actual saved execution evidence at handoff time. Strategy
      // `lastBacktest` is only a summary and may also represent Search data;
      // the owner-filtered Backtest endpoint is authoritative for a run ID.
      const evidenceResponse = await fetch(
        `/api/rextora/backtest/run?strategyId=${encodeURIComponent(id)}&symbol=${encodeURIComponent(symbol)}`,
        { cache: "no-store", credentials: "same-origin" },
      );
      const evidencePayload = (await evidenceResponse.json()) as {
        ok?: boolean;
        data?: Array<{
          id?: string;
          status?: string;
          sourceType?: string;
          report?: { timeframe?: string };
        }>;
      };
      if (!evidenceResponse.ok || !evidencePayload.ok || !Array.isArray(evidencePayload.data)) {
        throw new Error("백테스트 근거를 확인하지 못해 Paper 준비를 중단했습니다.");
      }
      const linkedBacktest = evidencePayload.data.find(
        (run) =>
          typeof run.id === "string" &&
          run.status === "completed" &&
          run.sourceType === "user_backtest_run" &&
          run.report?.timeframe === timeframe,
      );
      const prepareIdentity = `strategy:${id}:hash:${row?.strategyHash ?? row?.paramsHash ?? "unknown"}:run:${linkedBacktest?.id ?? "none"}:symbol:${symbol}:timeframe:${timeframe}:research:${provenance.sourceResearchJobId ?? "none"}`;
      const idempotencyKey = paperPrepareIdempotencyKey(prepareIdentity);
      const res = await fetch("/api/rextora/strategies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply_paper",
          id,
          idempotencyKey,
          symbol,
          timeframe,
          backtestRunId: linkedBacktest?.id ?? null,
          sourceResearchJobId: provenance.sourceResearchJobId,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        clearPaperPrepareIdempotencyKey(prepareIdentity);
        const session = json.data?.session as PaperSessionSummary | undefined;
        if (session?.id && session.strategyId) {
          setPaperSession({
            id: session.id,
            strategyId: session.strategyId,
            status: session.status,
          });
        }
        const link = json.data?.paperApprovalDeepLink as string | undefined;
        setMessage(
          link
            ? `모의매매 승인 대기 세션을 준비했습니다. Paper 화면에서 시작을 승인하세요.`
            : "모의매매 승인 대기 세션을 준비했습니다.",
        );
      } else {
        if (json.error === PAPER_REVIEW_INELIGIBLE_ERROR) {
          setPaperPreparationBlocks((current) => ({
            ...current,
            [id]: json.error,
          }));
        }
        setMessage(json.error ?? "실패");
      }
      await refresh();
    } finally {
      setBusyId(null);
    }
  }

  function renameDisplay(id: string) {
    const s = strategies.find((x) => x.id === id);
    const current =
      (s as { displayAlias?: string | null } | undefined)?.displayAlias ||
      s?.name ||
      "";
    setRenameState({
      id,
      currentValue: current,
      onConfirm: async (trimmed) => {
        setBusyId(id);
        try {
          const beforeHash = s?.paramsHash;
          const res = await fetch("/api/rextora/strategies", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "rename_display",
              id,
              expectedStrategyRevision: s?.strategyRevision,
              displayAlias: trimmed,
              displayName: trimmed,
            }),
          });
          const json = await res.json();
          if (!json.ok) {
            setMessage(json.error ?? "이름 변경 실패");
            if (res.status === 409) await refresh();
            return;
          }
          if (beforeHash && json.data?.paramsHash !== beforeHash) {
            setMessage("오류: 이름 변경이 해시를 바꿨습니다.");
            return;
          }
          setMessage(`별칭을 "${trimmed}"(으)로 저장했습니다.`);
          await refresh();
        } finally {
          setBusyId(null);
        }
      },
    });
  }

  async function updateAutomaticAlias(
    id: string,
    action: "restore_alias" | "regenerate_auto_name",
  ) {
    const strategy = strategies.find((item) => item.id === id);
    setBusyId(id);
    try {
      const res = await fetch("/api/rextora/strategies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          id,
          ...(action === "restore_alias"
            ? { expectedStrategyRevision: strategy?.strategyRevision }
            : {}),
        }),
      });
      const json = await res.json();
      setMessage(
        json.ok
          ? action === "restore_alias"
            ? "사용자 별칭을 복원했습니다. 표시 이름은 유지됩니다."
            : "자동 이름을 다시 생성했습니다. 사용자 표시 이름은 덮어쓰지 않았습니다."
          : (json.error ?? "별칭 변경 실패"),
      );
      if (!json.ok && res.status === 409) await refresh();
      if (json.ok) await refresh();
    } finally {
      setBusyId(null);
    }
  }

  async function setLibraryArchive(id: string, archived: boolean) {
    setBusyId(id);
    try {
      const res = await fetch("/api/rextora/strategies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: archived ? "library_archive" : "library_restore",
          id,
        }),
      });
      const json = await res.json();
      setMessage(
        json.ok
          ? archived
            ? "전략을 보관함으로 옮겼습니다."
            : "전략을 보관함에서 복원했습니다."
          : (json.error ?? "보관 처리 실패"),
      );
      if (json.ok) await refresh();
    } finally {
      setBusyId(null);
    }
  }

  function deleteRelatedRun(runId: string, strategyId: string) {
    setConfirmState({
      title: "백테스트 실행 삭제",
      description: `실행 ${runId}을(를) 삭제할까요? 전략·모의·실전 기록은 유지됩니다.`,
      confirmLabel: "삭제",
      onConfirm: async () => {
        setBusyId(strategyId);
        try {
          const res = await fetch(
            `/api/rextora/backtest/run?runId=${encodeURIComponent(runId)}`,
            { method: "DELETE" },
          );
          const json = await res.json();
          setMessage(
            json.ok
              ? `실행 ${runId}을(를) 삭제했습니다.`
              : (json.error ?? "실행 삭제 실패"),
          );
          if (json.ok) {
            removeRun(runId);
            await refresh();
          }
        } finally {
          setBusyId(null);
        }
      },
    });
  }

  async function deleteStrategy(id: string) {
    const s = strategies.find((x) => x.id === id);
    if (s?.liveActive) {
      setMessage("실전 활성 전략은 삭제할 수 없습니다. 먼저 비활성화하세요.");
      return;
    }
    let impact: {
      classification?: string;
      reasonsKo?: string[];
      nextActionKo?: string;
      backtestRefs?: string[];
      paperRefs?: string[];
    } | null = null;
    try {
      const prev = await fetch("/api/rextora/strategies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "deletion_impact", id }),
      }).then((r) => r.json());
      if (prev.ok && prev.data?.strategyId === id &&
        ["deletable", "detach_then_delete", "archive_only", "absolute_protect"].includes(prev.data.classification)) {
        impact = prev.data;
      }
    } catch {
      // An unavailable impact check must never be treated as no references.
    }
    if (!impact) {
      setMessage("삭제 영향을 확인하지 못했습니다. 다시 시도하세요.");
      return;
    }
    if (impact.classification === "archive_only") {
      setMessage("이 전략은 삭제할 수 없으며 보관만 가능합니다.");
      return;
    }
    if (impact?.classification === "absolute_protect") {
      setMessage(
        `${impact.reasonsKo?.[0] ?? "삭제할 수 없습니다."} ${impact.nextActionKo ?? ""}`,
      );
      return;
    }
    const needsDetach =
      impact?.classification === "detach_then_delete" ||
      (impact?.backtestRefs?.length ?? 0) > 0 ||
      (impact?.paperRefs?.length ?? 0) > 0 ||
      Boolean(s?.paperActive);
    if (needsDetach) {
      // Show 3-way choice dialog: archive | detach-then-delete | cancel
      setDeleteChoiceState({
        strategyId: id,
        reasonKo: impact?.reasonsKo?.[0] ?? "참조가 있어 단순 삭제가 불가합니다.",
        backtestCount: impact?.backtestRefs?.length ?? 0,
        paperCount: impact?.paperRefs?.length ?? 0,
      });
      return;
    }
    const strategyLabel = s ? `${s.name} (#${id.slice(-8)})` : `#${id.slice(-8)}`;
    setConfirmState({
      title: "전략 삭제 확인",
      description: `대상 전략: ${strategyLabel}\n이 전략을 삭제하면 목록에서 제거됩니다. 연결된 백테스트·모의 기록 보호 정책은 서버에서 유지됩니다. 이 작업은 되돌릴 수 없습니다.`,
      confirmLabel: "삭제",
      onConfirm: async () => {
        setBusyId(id);
        try {
          const res = await fetch("/api/rextora/strategies", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "delete", id }),
          });
          const json = await res.json();
          setMessage(json.ok ? "삭제했습니다." : (json.error ?? "삭제 실패"));
          await refresh();
        } finally {
          setBusyId(null);
        }
      },
    });
  }

  function renderHighlight(
    title: string,
    s: StrategyRow | null,
    tone: "success" | "warning" | "default",
    emptyMessage?: string | null,
    emptyHint?: string | null,
    emptyActionLabel?: string,
    onEmptyAction?: () => void,
  ) {
    if (!s) {
      return (
        <Card title={title} data-testid={`highlight-${title}`}>
          <EmptyState
            message={
              emptyMessage ??
              (loading && !loadingTimedOut
                ? "결과를 불러오는 중입니다…"
                : "아직 해당 전략이 없습니다.")
            }
            hint={
              emptyHint ?? (loading && !loadingTimedOut
                ? "잠시만 기다려 주세요."
                : "전략 탐색을 완료하거나 백테스트를 통과한 전략을 등록하세요.")
            }
            actionLabel={emptyActionLabel}
            onAction={onEmptyAction}
          />
        </Card>
      );
    }
    const { strength, weakness } = strengthWeakness(s);
    const trades = tradeCountOf(s);
    const rec: StrategyRecommendation = recommendStrategyAction({
      totalReturn: s.lastBacktest?.totalReturn ?? null,
      mdd: s.lastBacktest?.mdd ?? null,
      tradeCount: trades,
      passed: s.lastBacktest?.passed ?? null,
      paperActive: Boolean(s.paperActive),
      liveActive: Boolean(s.liveActive),
      // Strategy summaries expose one saved Backtest, not the independent
      // robustness evidence required before an AI Paper recommendation.
      hasRobustnessEvidence: false,
    });
    const metricState = metricStatusKo({
      hasBacktest: Boolean(s.lastBacktest),
      totalReturn: s.lastBacktest?.totalReturn,
      tradeCount: trades,
      passed: s.lastBacktest?.passed ?? (trades != null ? true : null),
    });
    const isDuplicateRole =
      ranked.duplicateId != null && s.id === ranked.duplicateId;
    const paperAction = paperActionForStrategy(
      paperSession,
      s.id,
      paperPreparationBlocks[s.id],
    );
    const liveGate = evaluateLiveCandidateRegistration({
      strategyId: s.id,
      paperActive: Boolean(s.paperActive),
      liveActive: Boolean(s.liveActive),
      liveEligible: s.liveEligible,
      hasBacktest: Boolean(s.lastBacktest),
      totalReturn: s.lastBacktest?.totalReturn,
      mdd: s.lastBacktest?.mdd,
      tradeCount: trades,
      passed: s.lastBacktest?.passed,
    });
    const liveLabel = s.liveActive
      ? "실전매매 검토 대상 보기"
      : "실전매매 검토 대상 등록";
    return (
      <Card title={title} data-testid={`highlight-${title}`}>
        <div className="space-y-2">
          <div className="text-lg font-semibold text-slate-100">{s.name}</div>
          <div className="flex flex-wrap gap-2">
            <Badge>{rec.labelKo}</Badge>
            <Badge tone={metricState === "합격" ? "success" : "muted"}>
              {metricState}
            </Badge>
            {isDuplicateRole ? (
              <Badge tone="success">다중 역할</Badge>
            ) : null}
          </div>
          {isDuplicateRole ? (
            <p
              className="v3-res-evidence-copy text-xs"
              data-testid="results-duplicate-role-note"
            >
              수익률과 낙폭 기준에서 유일한 비지배 후보여서 검토 우선 대상으로
              함께 표시됩니다.
            </p>
          ) : null}
          <div className="grid grid-cols-2 gap-2">
            <Metric
              label="순수익"
              value={
                s.lastBacktest?.totalReturn == null
                  ? metricState
                  : formatPct(s.lastBacktest.totalReturn)
              }
            />
            <Metric
              label="최대 낙폭"
              value={
                s.lastBacktest?.mdd == null
                  ? metricState
                  : formatMdd(s.lastBacktest.mdd)
              }
            />
            <Metric
              label="거래 수"
              value={trades == null ? metricState : trades}
            />
          </div>
          <p className="v3-res-evidence-copy text-xs">강점: {strength}</p>
          <p className="v3-res-evidence-copy text-xs">약점: {weakness}</p>
          <p className="text-xs text-slate-400">
            권장 다음 단계: {rec.labelKo}
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <Link
              href={buildHighlightBacktestHref(s, selectedJobId)}
              data-testid="results-backtest-handoff"
            >
              <Button size="sm">새 기간으로 백테스트</Button>
            </Link>
            {paperAction.kind === "link" && paperAction.href ? (
              <Link href={paperAction.href}>
                <Button size="sm" tone="success">
                  {paperAction.label}
                </Button>
              </Link>
            ) : (
              <Button
                size="sm"
                tone="success"
                disabled={busyId === s.id || paperAction.kind === "blocked"}
                onClick={() => void setPaper(s.id)}
              >
                {paperAction.label}
              </Button>
            )}
            {paperAction.kind === "blocked" ? (
              <p className="v3-res-evidence-copy w-full text-xs" data-testid={`results-paper-block-${s.id}`}>
                {paperAction.reason}
              </p>
            ) : null}
            {s.liveActive || liveGate.allowed ? (
              <Link
                href={`/live-trading?candidate=${encodeURIComponent(s.id)}`}
              >
                <Button size="sm" variant="outline">
                  {liveLabel}
                </Button>
              </Link>
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled
                title={liveGate.reasonKo ?? undefined}
                data-testid="results-live-disabled"
              >
                {liveLabel}
              </Button>
            )}
            {!liveGate.allowed && !s.liveActive ? (
              <p className="v3-res-evidence-copy w-full text-xs">
                실전매매 검토 불가: {liveGate.reasonKo}
              </p>
            ) : null}
            <Link
              href={`/strategy-search?followUp=${encodeURIComponent(s.id)}`}
            >
              <Button size="sm" variant="outline">
                이 전략으로 재탐색
              </Button>
            </Link>
          </div>
          {rec.code === "review_backtest" && paperAction.kind === "prepare" ? (
            <p className="v3-res-evidence-copy text-xs" data-testid="results-paper-review-disclaimer">
              모의매매 준비는 세션만 생성합니다. 독립 검증이나 AI 추천을 뜻하지 않으며, 시작은 Paper 화면에서 별도 승인해야 합니다.
            </p>
          ) : null}
        </div>
      </Card>
    );
  }

  const historyJobs = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    const filtered = jobs.filter((j) => {
      if (!q) return true;
      const hay = [
        j.id,
        j.searchName,
        j.status,
        j.timeframe,
        ...(j.symbols ?? []),
        j.currentSearchFamily,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
    const sorted = [...filtered].sort((a, b) => {
      if (historySort === "name") {
        return (a.searchName || a.id).localeCompare(b.searchName || b.id, "ko");
      }
      if (historySort === "evaluated") {
        return (b.uniqueEvaluatedCount ?? 0) - (a.uniqueEvaluatedCount ?? 0);
      }
      if (historySort === "qualified") {
        return (b.qualifiedCount ?? 0) - (a.qualifiedCount ?? 0);
      }
      const ta = Date.parse(b.updatedAt || b.createdAt || "") || 0;
      const tb = Date.parse(a.updatedAt || a.createdAt || "") || 0;
      return ta - tb;
    });
    return sorted;
  }, [jobs, historySearch, historySort]);

  const storagePresentation = storageAggregatePresentation(storageSummary);
  const projectionAssetCounts = aggregateResearchProjectionCounts(jobsLoadState === "error" ? null : [], false);
  const strategyAssetCount: AssetCountSource = libraryLoadState === "loaded" || libraryLoadState === "true_empty"
    ? { state: "available", value: strategies.length, detail: researchSnapshotStale ? "이전 저장 snapshot의 전략 목록" : "저장된 전략 목록" }
    : libraryLoadState === "error"
      ? { state: "unavailable", detail: "저장된 전략 목록 조회 실패" }
      : { state: "uncounted", detail: "전략 목록 조회 중" };
  const researchAssetRows: Array<{ id: string; label: string; source: AssetCountSource }> = [
    { id: "jobs", label: "Research jobs", source: assetCountForLoadState(storageSummary?.totalJobs, storagePhase, "저장된 연구 기록 집계") },
    { id: "evaluated", label: "Evaluated candidates", source: projectionAssetCounts.evaluated },
    { id: "basic-passed", label: "Gate-passed candidates", source: projectionAssetCounts.basicPassed },
    { id: "recommendable", label: "Recommendable candidates", source: projectionAssetCounts.recommendable },
    { id: "strategies", label: "Registered strategies", source: boundedReadPath
      ? { state: "uncounted", detail: "읽기 전용 페이지 결과는 전체 전략 수가 아닙니다." }
      : strategyAssetCount },
    { id: "backtests", label: "Saved backtests", source: { state: "uncounted", detail: "현재 조회 API는 전역 백테스트 총계를 제공하지 않습니다." } },
    { id: "archived", label: "Archived research jobs", source: assetCountForLoadState(storageSummary?.archivedJobs, storagePhase, "저장된 보관 연구 기록 집계") },
    { id: "archives", label: "Archived artifacts", source: { state: "uncounted", detail: "storage-summary는 보관 작업 수만 제공하며 개별 산출물 보관 상태는 집계하지 않습니다." } },
  ];
  const archivedCountPresentation = authorizedArchivedResearchCount({
    requestedView: historyView,
    loadedView: archivedQueryState === "ready" ? "archived" : null,
    loadState: archivedQueryState === "loading"
      ? "loading"
      : archivedQueryState === "error"
        ? "error"
        : "ready",
    returnedCount: jobs.length,
    queryLimit: 40,
    hasMore: boundedReadPath ? readOnlyNextCursor !== null : undefined,
  });
  const paperCount = strategies.filter((s) => s.paperActive).length;
  const liveCount = strategies.filter((s) => s.liveActive || s.liveEligible).length;

  async function previewJobImpact(jobId: string) {
    setHistoryBusyJobId(jobId);
    try {
      const res = await fetch(
        `/api/rextora/strategy-search/${encodeURIComponent(jobId)}/deletion-impact`,
      );
      const json = await res.json();
      if (!json.ok) {
        setMessage(json.error ?? "영향 미리보기 실패");
        return;
      }
      setHistoryImpact((prev) => ({
        ...prev,
        [jobId]: json.data as DeletionImpactPreview,
      }));
    } finally {
      setHistoryBusyJobId(null);
    }
  }

  function archiveJob(jobId: string) {
    setConfirmState({
      title: "탐색 작업 보관",
      description: "이 탐색 작업을 보관할까요? 데이터는 유지되며 기본 이력 목록에서 숨겨집니다.",
      confirmLabel: "보관",
      onConfirm: async () => {
        setHistoryBusyJobId(jobId);
        try {
          const res = await fetch(
            `/api/rextora/strategy-search/${encodeURIComponent(jobId)}/archive`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ reason: "results_history_archive" }),
            },
          );
          const json = await res.json();
          setMessage(json.ok ? "탐색 작업을 보관했습니다." : (json.error ?? "보관 실패"));
          setSelectedHistoryIds((prev) => {
            const next = new Set(prev);
            next.delete(jobId);
            return next;
          });
          await refresh();
        } finally {
          setHistoryBusyJobId(null);
        }
      },
    });
  }

  async function restoreJob(jobId: string) {
    setHistoryBusyJobId(jobId);
    try {
      const res = await fetch(
        `/api/rextora/strategy-search/${encodeURIComponent(jobId)}/restore`,
        { method: "POST" },
      );
      const json = await res.json();
      setMessage(
        json.ok ? "보관된 탐색 작업을 복원했습니다." : (json.error ?? "복원 실패"),
      );
      setSelectedHistoryIds((prev) => {
        const next = new Set(prev);
        next.delete(jobId);
        return next;
      });
      await refresh();
    } finally {
      setHistoryBusyJobId(null);
    }
  }

  async function previewRawTrials(jobId: string) {
    setRawBusy(true);
    try {
      const res = await fetch(
        `/api/rextora/strategy-search/${encodeURIComponent(jobId)}/raw-trials`,
      );
      const json = await res.json();
      if (!json.ok) {
        setMessage(json.error ?? "원본 후보 미리보기 실패");
        return;
      }
      setRawPreview(json.data as RawTrialPreview);
    } finally {
      setRawBusy(false);
    }
  }

  function cleanupRawTrials(jobId: string, dryRun: boolean) {
    if (dryRun) {
      void _doCleanupRawTrials(jobId, true);
      return;
    }
    setConfirmState({
      title: "과거 탐색 데이터 정리",
      description: "보호되지 않은 과거 탐색 기록만 삭제합니다. 등록된 전략과 결과 기록은 유지됩니다. 계속할까요?",
      confirmLabel: "정리 실행",
      onConfirm: async () => {
        await _doCleanupRawTrials(jobId, false);
      },
    });
  }

  async function _doCleanupRawTrials(jobId: string, dryRun: boolean) {
    setRawBusy(true);
    try {
      const res = await fetch(
        `/api/rextora/strategy-search/${encodeURIComponent(jobId)}/raw-trials`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "cleanup", dryRun }),
        },
      );
      const json = await res.json();
      if (!json.ok) {
        setMessage(json.error ?? "원본 후보 정리 실패");
        return;
      }
      setRawPreview(json.data as RawTrialPreview);
      setMessage(
        dryRun
          ? `미리보기: 삭제 가능 ${json.data.deletableTrialCount}개 · 보호 ${json.data.protectedTrialCount}개`
          : `정리 완료: ${json.data.deleted ?? 0}개 삭제 · 보호 ${json.data.protectedTrialCount}개 유지`,
      );
      await refresh();
    } finally {
      setRawBusy(false);
    }
  }

  async function deleteJob(jobId: string) {
    let impact = historyImpact[jobId];
    if (!impact) {
      setHistoryBusyJobId(jobId);
      try {
        const res = await fetch(
          `/api/rextora/strategy-search/${encodeURIComponent(jobId)}/deletion-impact`,
        );
        const json = await res.json();
        if (!json.ok || !json.data) {
          setMessage("삭제를 확인하지 못했습니다. 다시 시도하세요.");
          return;
        }
        impact = json.data as DeletionImpactPreview;
        setHistoryImpact((prev) => ({ ...prev, [jobId]: impact! }));
      } catch {
        setMessage("삭제를 확인하지 못했습니다. 다시 시도하세요.");
        return;
      } finally {
        setHistoryBusyJobId(null);
      }
    }
    const blocked = historyDeleteBlockedMessage(impact.classification);
    if (blocked) {
      setMessage(blocked);
      return;
    }
    const jobSummary = jobs.find((j) => j.id === jobId);
    const jobLabel = jobSummary
      ? `${customerSearchTitle({
          searchName: jobSummary.searchName,
          symbol: jobSummary.symbols?.[0],
          timeframe: jobSummary.timeframe,
          fallback: "탐색 작업",
        })} (#${jobId.slice(-8)})`
      : `#${jobId.slice(-8)}`;
    setConfirmState({
      title: "탐색 작업 삭제 확인",
      description: `대상 기록: ${jobLabel}\n이 탐색과 보호되지 않은 기록을 삭제합니다. 연결된 전략은 서버에서 보호되며 자동 삭제되지 않습니다. 이 작업은 되돌릴 수 없습니다.`,
      confirmLabel: "삭제",
      onConfirm: async () => {
        setHistoryBusyJobId(jobId);
        try {
          const res = await fetch(
            `/api/rextora/strategy-search/${encodeURIComponent(jobId)}`,
            { method: "DELETE" },
          );
          const json = await res.json();
          setMessage(json.ok
            ? json.data?.auditStatus === "completion_pending"
              ? (json.data.auditWarningKo ?? "탐색은 삭제됐지만 감사 기록 확인이 필요합니다.")
              : "탐색 작업을 삭제했습니다."
            : (json.error ?? "삭제 실패"));
          if (json.ok) {
            setHistoryImpact((prev) => {
              const next = { ...prev };
              delete next[jobId];
              return next;
            });
            impactsFetchedRef.current.delete(jobId);
            setSelectedHistoryIds((prev) => {
              const next = new Set(prev);
              next.delete(jobId);
              return next;
            });
            if (typeof window !== "undefined") {
              try {
                const url = new URL(window.location.href);
                if (url.searchParams.get("jobId") === jobId) {
                  url.searchParams.delete("jobId");
                  window.history.replaceState({}, "", url.pathname + url.search);
                }
                for (const key of Object.keys(window.sessionStorage)) {
                  if (key.includes(jobId)) window.sessionStorage.removeItem(key);
                }
                for (const key of Object.keys(window.localStorage)) {
                  if (key.includes(jobId)) window.localStorage.removeItem(key);
                }
              } catch {
                /* ignore */
              }
            }
          }
          if (json.ok && selectedJobId === jobId) {
            selectedJobIdOverrideRef.current = null;
            setSelectedJobIdOverride(null);
            setRetainedJobId(null);
          }
          await refresh();
        } finally {
          setHistoryBusyJobId(null);
        }
      },
    });
  }

  const jobsById = useMemo(
    () => new Map(jobs.map((j) => [j.id, j])),
    [jobs],
  );

  function toggleHistorySelection(jobId: string) {
    setSelectedHistoryIds((prev) => {
      const next = new Set(prev);
      if (next.has(jobId)) next.delete(jobId);
      else next.add(jobId);
      return next;
    });
  }

  function bulkArchiveSelected() {
    const ids = filterBulkArchiveCandidates(
      [...selectedHistoryIds],
      jobsById,
      historyImpact,
    );
    if (ids.length === 0) {
      setMessage("보관 가능한 선택 작업이 없습니다.");
      return;
    }
    setConfirmState({
      title: "선택 작업 보관",
      description: `선택한 ${ids.length}개 탐색 작업을 보관합니다. 데이터는 유지되며 기본 이력에서 숨겨집니다.`,
      confirmLabel: "보관",
      onConfirm: async () => {
        setBulkBusy(true);
        let ok = 0;
        try {
          for (const jobId of ids) {
            const res = await fetch(
              `/api/rextora/strategy-search/${encodeURIComponent(jobId)}/archive`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ reason: "results_history_bulk_archive" }),
              },
            );
            const json = await res.json();
            if (json.ok) ok += 1;
          }
          setMessage(`${ok}/${ids.length}개 작업을 보관했습니다.`);
          setSelectedHistoryIds(new Set());
          await refresh();
        } finally {
          setBulkBusy(false);
        }
      },
    });
  }

  function bulkDeleteSelected() {
    const ids = filterBulkDeleteCandidates(
      [...selectedHistoryIds],
      jobsById,
      historyImpact,
    );
    if (ids.length === 0) {
      setMessage("삭제 가능한 선택 작업이 없습니다. 실행 중·보호·참조 작업은 제외됩니다.");
      return;
    }
    setConfirmState({
      title: "선택 작업 삭제",
      description: `선택한 탐색 ${ids.length}개를 삭제합니다. 연결된 전략과 결과 기록은 유지됩니다. 이 작업은 되돌릴 수 없습니다.`,
      confirmLabel: "삭제",
      onConfirm: async () => {
        setBulkBusy(true);
        let ok = 0;
        try {
          for (const jobId of ids) {
            const res = await fetch(
              `/api/rextora/strategy-search/${encodeURIComponent(jobId)}`,
              { method: "DELETE" },
            );
            const json = await res.json();
            if (json.ok) ok += 1;
          }
          setMessage(`${ok}/${ids.length}개 탐색 작업을 삭제했습니다.`);
          setSelectedHistoryIds(new Set());
          await refresh();
        } finally {
          setBulkBusy(false);
        }
      },
    });
  }

  function selectHistoryPreset(
    preset: "failed" | "user_stopped" | "old",
  ) {
    let ids: string[];
    if (preset === "failed") ids = selectFailedJobIds(jobs);
    else if (preset === "user_stopped") ids = selectUserStoppedJobIds(jobs);
    else ids = selectOldJobIds(jobs, 30);
    setSelectedHistoryIds(new Set(ids));
    setMessage(`${ids.length}개 작업을 선택했습니다.`);
  }

  useEffect(() => {
    if (boundedReadPath) return;
    try {
      window.localStorage.setItem(
        "rextora.results.libraryShowAll",
        libraryShowAll ? "1" : "0",
      );
    } catch {
      /* ignore */
    }
  }, [libraryShowAll, boundedReadPath]);

  useEffect(() => {
    const ids = RESULTS_NAV_ITEMS.map((n) => n.id);
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (visible[0]?.target?.id) {
          setActiveSection(visible[0].target.id);
        }
      },
      { rootMargin: "-20% 0px -55% 0px", threshold: [0.1, 0.35, 0.6] },
    );
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [selectedJobId, libraryOpen, historyOpen, loading]);

  function goToSection(id: string) {
    const nextTab = sectionToTab(id);
    setResultsTab(nextTab);
    if (id === "results-section-library" || nextTab === "library") {
      setLibraryOpen(true);
    }
    if (RESULTS_TABS.some(tab => tab.section === id)) {
      setActiveSection(id);
      return;
    }
    window.setTimeout(() => {
      const el =
        document.getElementById(id) ??
        document.getElementById("results-raw-candidates");
      el?.scrollIntoView({ behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "nearest" });
      const focusable = el?.querySelector<HTMLElement>(
        "button, a, input, select, [tabindex]:not([tabindex='-1'])",
      );
      focusable?.focus({ preventScroll: true });
      setActiveSection(id);
    }, 0);
  }

  const jobsPending = jobsLoadState === "loading";
  const librarySelection = filtered.find(item=>item.id===inspectedStrategyId) ?? filtered[0];
  const libraryEvidenceKey = useMemo(() => {
    if (!librarySelection || librarySelection.lastBacktest?.profitFactor != null) return "";
    const identity = researchIdentity(librarySelection);
    return identity ? `/api/rextora/strategy-search/${encodeURIComponent(identity.jobId)}/trials?iteration=${identity.iteration}` : "";
  }, [librarySelection]);
  const [libraryEvidence, setLibraryEvidence] = useState<{key:string;data:ResearchProfitFactorEvidence|null} | null>(null);
  useEffect(() => {
    if (boundedReadPath) return;
    if (resultsTab !== "library" || !libraryEvidenceKey) return;
    const controller = new AbortController();
    void fetch(libraryEvidenceKey,{signal:controller.signal}).then(async response => {
      const payload = await response.json();
      if (!controller.signal.aborted) setLibraryEvidence({key:libraryEvidenceKey,data:response.ok && payload.ok ? payload.data : null});
    }).catch(() => { if (!controller.signal.aborted) setLibraryEvidence({key:libraryEvidenceKey,data:null}); });
    return () => controller.abort();
  }, [boundedReadPath, resultsTab,libraryEvidenceKey]);
  const libraryProfitFactor = librarySelection ? resolveLibraryProfitFactor(librarySelection, libraryEvidence?.key === libraryEvidenceKey ? libraryEvidence.data : null) : null;
  const savedCurve = librarySelection && selectedJobId && researchCards.find(card =>
    card.sourceResearchJobId === selectedJobId &&
    card.paramsHash === librarySelection.paramsHash &&
    (card.registeredStrategyId === librarySelection.id ||
      (!card.registeredStrategyId && parseSourceResearchJobId(librarySelection.description) === selectedJobId)) &&
    (card.miniSeries?.length ?? 0) > 1
  );
  const statusJobTitle = jobsPending
    ? "탐색 목록을 불러오는 중"
    : selectedJob
      ? customerJobTitle(selectedJob, "이름 없는 작업")
      : "선택된 작업 없음";

  return (
    <div
      className={`v3-res-workbench${readOnlyVerification ? " v3-res-read-only" : ""}`}
      data-testid="results-workbench"
      data-read-only-verification={readOnlyVerification ? "true" : undefined}
    >
      {readOnlyVerification ? (
        <div className="v3-res-read-only-banner" role="status" data-testid="read-only-verification-banner">
          인증 세션을 유지한 읽기 전용 확인 경로 · 복구·수정·집계 기능은 실행하지 않습니다.
        </div>
      ) : null}
      {message ? (
        <StatusBanner status={deriveMessageStatus(message)} message={message} aria-live="polite" />
      ) : null}
      {error ? (
        <StatusBanner status="error" message={error} aria-live="assertive" />
      ) : null}
      {researchSnapshotStale ? (
        <StatusBanner status="info" message="최근 확인한 연구 목록을 표시하고 있습니다. 최신 기록을 확인 중이며 실행·변경 가능 여부는 서버 응답으로 검증됩니다." aria-live="polite" />
      ) : null}

      {selectedJobId &&
      (isDemoJobId(selectedJobId) ||
        isDemoSearchName(jobs.find((j) => j.id === selectedJobId)?.searchName) ||
        searchParams.get("demo") === "1") ? (
        <div
          className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2"
          data-testid="results-demo-banner"
        >
          <DemoDataBadge />
          <p className="text-sm text-amber-50">
            이 결과는 데모 데이터입니다. 실전 시장 성과나 실전 주문이 아닙니다.
          </p>
        </div>
      ) : null}

      <header className="rx-titlebar">
        <h1 data-testid="results-page-title">
          {resultsTab === "library"
            ? "전략 관리"
            : resultsTab === "history"
              ? "연구 자산·검증"
              : resultsTab === "explorer"
                ? "후보 비교"
                : resultsTab === "advanced"
                  ? "저장소"
                  : "탐색 결과"}
        </h1>
        <label><span className="sr-only">연구 기록</span><select value={selectedJobId ?? ""} onChange={e=>selectResearchJobForView(e.target.value)}>
          {!selectedJob && <option value={selectedJobId ?? ""} disabled>탐색 선택</option>}
          {jobs.map(job=><option key={job.id} value={job.id}>{job.searchName || job.id}</option>)}
        </select></label>
        {selectedJobId && !readOnlyVerification && <>
          <Link href={buildSearchCompareHref({left:selectedJobId})} data-testid="ss-compare-entry">탐색 비교</Link>
          <SearchJobExportMenu jobId={selectedJobId} status={selectedJob?.status}/>
        </>}
      </header>

      <V6TabNavigation tabs={RESULTS_TABS.filter(tab => tab.id !== "advanced" || user?.role === "ceo" || user?.role === "admin")}
        active={resultsTab} onSelect={goToSection}/>
      <span
        className="v3-res-sr"
        role="group"
        aria-label="추가 결과 섹션 바로가기"
      >
        {RESULTS_NAV_ITEMS.filter(
          (item) => !RESULTS_TABS.some((tab) => tab.section === item.id),
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => goToSection(item.id)}
            data-testid={`nav-${item.id}`}
          >
            {item.label}
          </button>
        ))}
      </span>

      <div className="v3-res-pane" hidden={resultsTab !== "advanced"}>
      <section
        className="rx-storage"
        data-testid="results-storage-summary"
      >
        <div className="rx-line"><h2>연구 산출물</h2>
        <button type="button" className="rx-storage-refresh" onClick={() => {
          storageVisitRef.current = performance.now();
          storageRequestsRef.current = 0;
          void refreshStorageSummary();
        }} disabled={storagePhase === "loading"}>
          저장 상태 조회
        </button></div>
        {storagePhase === "loading" && !storageSummary ? (
          <p className="v3-res-maintenance-note" data-testid="storage-summary-loading">
            저장 상태를 확인하고 있습니다.
          </p>
        ) : storagePhase === "error" && !storageSummary ? (
          <div className="v3-res-maintenance-note" data-testid="storage-summary-error">
            <p>저장 상태를 확인하지 못했습니다.</p>
            <Button
              size="sm"
              variant="outline"
              className="v3-res-touch"
              onClick={() => void refreshStorageSummary()}
              data-testid="storage-summary-retry"
            >
              다시 시도
            </Button>
          </div>
        ) : (storagePhase === "success" || storagePhase === "loading" || storagePhase === "error") && storageSummary ? (
          <div data-testid="storage-summary-ready">
            <p
              className="v3-res-maintenance-note"
              data-testid="storage-aggregate-status"
              data-state={storagePresentation.kind}
            >
              {storagePresentation.label}
              {storagePresentation.asOf && <> · 기준 {new Date(storagePresentation.asOf).toLocaleString("ko-KR")}</>}
            </p>
            {storagePhase === "loading" && <p role="status" className="rx-series-note">이전 조회 결과 · 캐시 다시 확인 중</p>}
            {storagePhase === "error" && <p role="status" className="rx-series-note">새로고침 실패 · 이전 조회 결과를 표시합니다.</p>}
            <div className="rx-profile">
              {([
                { id: "totalBytes", label: "총 사용량", metric: storagePresentation.cards.totalBytes },
                { id: "totalJobs", label: "연구 기록", metric: storagePresentation.cards.totalJobs },
                { id: "totalTrialFiles", label: "원본 평가 파일", metric: storagePresentation.cards.totalTrialFiles },
                { id: "top10Files", label: "TOP 10 파일", metric: storagePresentation.cards.top10Files },
              ]).map(({ id, label, metric }) => {
                return (
                  <div key={label} data-testid={`storage-card-${id}`}>
                    <small>{label}</small>
                    <strong>{metric.value}</strong>
                    <small>{metric.statusLabel}</small>
                  </div>
                );
              })}
            </div>
            <section className="rx-surface" data-testid="research-asset-counts">
              <h3>연구 자산 집계 상태</h3>
              <p className="v3-res-maintenance-note">전체 합계는 완전한 canonical projection 또는 저장소 집계가 확인된 항목만 표시합니다.</p>
              <div className="rx-profile">
                {researchAssetRows.map(({ id, label, source }) => (
                  <div key={id} data-testid={`research-asset-${id}`} data-state={source.state}>
                    <small>{label}</small>
                    <strong>{formatAssetCount(source)}</strong>
                    <small>{source.detail}</small>
                  </div>
                ))}
              </div>
            </section>
            {storagePresentation.partialSubtotalLabel && <p className="v3-res-maintenance-note" data-testid="storage-partial-subtotal">
              {storagePresentation.partialSubtotalLabel}
            </p>}
            {storageSummary.cache && storageTiming && <details className="v3-res-maintenance-note" data-testid="storage-cache-diagnostics">
              <summary>캐시 조회 진단</summary>
              <p>요청 시작 {storageTiming.startMs.toFixed(1)}ms · 응답 처리 {storageTiming.responseMs.toFixed(1)}ms · 화면 반영 {storageTiming.renderMs.toFixed(1)}ms</p>
              <p>조회 {storageTiming.requests}회 · 서버 캐시 읽기 {storageSummary.cache.lookupMs.toFixed(1)}ms · {storageTiming.usable ? "캐시 값 표시" : "사용 가능한 집계 없음"}</p>
            </details>}
            {storageTraceEnabled && storageTiming?.trace && <StorageEntryTrace marks={storageTiming.trace} />}
            {storageSummary.activeJobs != null && storageSummary.archivedJobs != null && <>
            <section className="rx-surface"><h3>연구 기록 구성 · 건수 기준</h3>
            <div className="rx-storage-composition" aria-label="연구 기록 상태별 건수">
              <span style={{flex: storageSummary.activeJobs}}/><span style={{flex: storageSummary.archivedJobs}}/>
            </div>
            <p className="v3-res-maintenance-note">일반 {storageSummary.activeJobs} · 보관 {storageSummary.archivedJobs} · 기록 건수 기준 · {storagePresentation.valueLabel}</p>
            </section>
            </>}
            <h3>탐색별 원본 후보</h3>
            <small>평가 수 기준 · 파일별 용량은 제공되지 않습니다.</small>
          <div className="rx-job-list">
            {jobs.map(job => <button type="button" key={job.id} onClick={() => { selectResearchJobForView(job.id); setResultsTab("summary"); }}>
              <span>{customerJobTitle(job,"이름 없는 탐색")}</span><small>{historyStatusLabelKo(job.status,{completionReason:job.completionReason ?? null})}</small>
              <span>평가 {job.uniqueEvaluatedCount ?? "미확인"} · 통과 {job.qualifiedCount ?? "미확인"}</span>
              결과 보기 →
            </button>)}
          </div>
          </div>
        ) : (
          <p className="v3-res-maintenance-note" data-testid="storage-summary-idle">
            저장 상태 확인을 기다리고 있습니다.
          </p>
        )}
        {storagePhase === "success" ? (
          <div className="mt-3">
            {!readOnlyVerification ? <div className="mt-3 flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => goToSection("results-section-history")}
                data-testid="storage-link-history"
              >
                연구 이력 관리
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => goToSection("results-section-raw-mgmt")}
                data-testid="storage-link-raw"
              >
                과거 탐색 데이터 정리
              </Button>
              <Link href="/strategy-search#ss-section-config">
                <Button size="sm" variant="outline" data-testid="storage-link-config">
                  설정 관리
                </Button>
              </Link>
            </div> : null}
          </div>
        ) : null}
      </section>
      </div>

      <div className="v3-res-pane" hidden={resultsTab !== "summary" && resultsTab !== "explorer"}>
      {readOnlyVerification || (boundedReadPath && !selectedJob) ? (
        <Card title="탐색 결과" data-testid="read-only-results-list">
          <p className="v3-res-maintenance-note">
            {readOnlyVerification
              ? "읽기 전용 확인 경로에서는 제한된 목록·저장 상태만 조회합니다. 상세 분석 요약 집계나 복구·수정은 실행하지 않습니다."
              : "현재 제한 페이지의 기록을 선택하면 저장된 상세 분석 요약만 조회합니다. 전체 결과 인덱스와 원본 평가 파일은 자동 조회하지 않습니다."}
          </p>
        </Card>
      ) : loading && jobs.length === 0 && selectedJobId == null ? (
        <Card title="이번 탐색 요약" data-testid="current-research-parent-loading">
          <div
            className="space-y-3"
            role="status"
            aria-busy="true"
            aria-label="탐색 결과 불러오는 중"
          >
            <Skeleton className="h-16 w-full rounded-xl" />
            <div className="grid gap-3 sm:grid-cols-3">
              {[1, 2, 3].map((item) => (
                <Skeleton key={item} className="h-12 w-full rounded-xl" />
              ))}
            </div>
          </div>
        </Card>
      ) : (
        <CurrentResearchResultsPanel
          isolatedDetailed={isolatedDetailed}
          loadEnabled={resultsTab !== "advanced" && resultsTab !== "history"}
          onResearchCards={setResearchCards}
          jobId={selectedJobId}
          candidateIteration={candidateIteration}
          candidateReviewToken={candidateReviewToken}
          onMessage={setMessage}
          presentation={resultsTab === "explorer" ? "explorer" : "summary"}
          onCompareCandidates={() => goToSection("results-raw-candidates")}
          refreshNonce={summaryRefresh}
          onRefreshSettled={(ok) => {
            setSummaryRefreshing(false);
            if (ok) setSummaryRefreshError(null);
          }}
          onRefreshError={setSummaryRefreshError}
          summaryRefresh={
            resultsTab === "summary"
              ? {
                  refreshing: summaryRefreshing,
                  error: summaryRefreshError,
                  onRefresh: () => {
                    setSummaryRefreshError(null);
                    setSummaryRefreshing(true);
                    setSummaryRefresh((nonce) => nonce + 1);
                    void refreshAfterMutation();
                  },
                  onRetry: () => {
                    setSummaryRefreshError(null);
                    setSummaryRefreshing(true);
                    setSummaryRefresh((nonce) => nonce + 1);
                  },
                }
              : undefined
          }
        />
      )}

      {jobsLoadState === "ready" && !selectedJobId && resultsTab === "summary" && strategies.length > 0 ? (
        <div className="grid gap-4 lg:grid-cols-3" id="results-section-top3-fallback">
          {renderHighlight("최고 수익 전략", ranked.topProfit, "success")}
          {renderHighlight(
            "최고 안정 전략",
            ranked.topStable,
            "warning",
            ranked.stabilityBlockReason,
          )}
          {renderHighlight(
            "수익률·낙폭 검토 후보",
            ranked.topRecommend,
            "default",
            ranked.recommendationMessage ?? (ranked.stabilityBlockReason
              ? "추천 가능한 안정 전략이 없습니다."
              : null),
            ranked.recommendationMessage
              ? "한 후보를 임의로 고르지 않았습니다. 결과 라이브러리에서 각 후보의 성과와 위험을 직접 비교하세요."
              : null,
            ranked.recommendationMessage ? "결과 라이브러리 보기" : undefined,
            ranked.recommendationMessage
              ? () => {
                  setResultsTab("library");
                  setLibraryOpen(true);
                  setLibraryShowAll(true);
                }
              : undefined,
          )}
        </div>
      ) : null}
      </div>

      <div className="v3-res-pane" hidden={resultsTab !== "library"}>
      <section id="results-section-library" data-testid="results-full-ranking">
        <div className="rx-library-heading">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setLibraryOpen((v) => !v)}
              data-testid="library-toggle"
              aria-expanded={libraryOpen}
            >
              {libraryOpen ? "접기" : "펼치기"}
            </Button>
        </div>
          <details className="rx-library-context"><summary>보관함 정보</summary>
          <p className="text-xs text-slate-400" data-testid="library-summary">
            등록 전략 {strategies.length}개 · 모의매매 {paperCount}개 · 실전 검토{" "}
            {liveCount}개 · 백테스트 완료 {libraryCategoryCounts.backtested}개 ·
            검토 대기 {libraryCategoryCounts.review}개 · 보관{" "}
            {libraryCategoryCounts.archive}개
          </p>
          <details className="rx-guidance"><summary>등록 전략과 모의매매 준비 안내</summary>
            <p className="mb-3 mt-2 text-xs text-slate-400" data-testid="library-paper-evidence-note">
              모의매매 준비는 승인 대기 세션을 만드는 단계입니다. 이 목록의 백테스트 요약만으로는 독립 검증이나 AI 추천 여부를 확인할 수 없으며, Paper 시작은 별도 승인이 필요합니다.
            </p>
            <p className="mb-3 mt-2 text-xs text-slate-400">이미 등록된 전략입니다. 이번 탐색의 통과 후보와는 별도입니다. 기본 {LIBRARY_PREVIEW_LIMIT}개만 미리보기합니다.</p>
          </details>
          </details>
          {!libraryOpen ? (
            <p className="mt-2 text-xs text-slate-500">
              이미 등록된 전략입니다. 이번 탐색의 통과 후보와는 별도입니다.
            </p>
          ) : (
            <>
              <div className="rx-library-tools">
              <label>
                <span className="rextora-label mb-1 block">전략 검색</span>
                <input
                  type="search"
                  className="rextora-input"
                  placeholder="표시 이름으로 검색"
                  value={librarySearch}
                  onChange={(event) => {
                    setLibrarySearch(event.target.value);
                    setLibraryShowAll(false);
                  }}
                  data-testid="library-search"
                />
              </label>
              <label>
                <span className="rextora-label mb-1 block">정렬</span>
                <select className="rextora-input" value={libraryOrder} onChange={(event) => setLibraryOrder(event.target.value)}>
                  <option value="default">기본 순서</option>
                  <option value="return">백테스트 수익률순</option>
                  <option value="trades">거래 수순</option>
                </select>
              </label>
              <output>{filtered.length.toLocaleString("ko-KR")}개 전략</output>
              </div>
              <div className="mb-3 flex flex-wrap gap-2" data-testid="library-filters">
                {LIBRARY_CUSTOMER_FILTERS.map(({ id, label }) => (
                  <Button
                    key={id}
                    size="sm"
                    className="v3-res-touch"
                    variant={category === id ? "primary" : "outline"}
                    onClick={() => setCategory(id)}
                    data-testid={`library-filter-${id}`}
                  >
                    {label} ({libraryCategoryCounts[id]})
                  </Button>
                ))}
              </div>
              <details
                className="v3-res-disclosure v3-res-disclosure-panel"
                data-testid="library-extra-filters"
              >
                <summary className="v3-res-disclosure-summary">
                  <span>다른 상태 보기</span>
                  <span className="v3-res-disclosure-hint">상태별 전략 보기</span>
                </summary>
                <div className="v3-res-disclosure-body">
                  <div className="v3-res-library-extra-filters">
                    {LIBRARY_FILTER_BUTTONS.filter(
                      (item) =>
                        !LIBRARY_CUSTOMER_FILTERS.some((primary) => primary.id === item.id),
                    ).map(({ id, label }) => (
                      <Button
                        key={id}
                        size="sm"
                        variant={category === id ? "primary" : "outline"}
                        onClick={() => setCategory(id)}
                        data-testid={`library-filter-${id}`}
                      >
                        {label} ({libraryCategoryCounts[id]})
                      </Button>
                    ))}
                  </div>
                </div>
              </details>
              {libraryLoadState === "loading" ? (
                <div className="space-y-2" aria-busy="true" aria-label="전략 라이브러리 불러오는 중">
                  {[1, 2, 3].map((i) => (
                    <Skeleton key={i} className="h-16 w-full rounded-lg" />
                  ))}
                </div>
              ) : filtered.length === 0 ? (
                <EmptyState message="표시할 전략이 없습니다." />
              ) : (
                <div className="rx-library-workspace">
                <div className="rx-master">
                  <h3>등록 전략 · {filtered.length}</h3>
                  {(libraryShowAll ? filtered : filtered.slice(0, LIBRARY_PREVIEW_LIMIT)).map(s => {
                    const vaultPresentation = strategyVaultPresentation(s);
                    return (
                      <button type="button" key={s.id} aria-pressed={librarySelection?.id===s.id} onClick={()=>setInspectedStrategyId(s.id)}>
                        <strong>
                          {vaultPresentation.testDataLabel && <Badge tone="muted">{vaultPresentation.testDataLabel}</Badge>}
                          {s.name}
                        </strong>
                        <small>{s.symbols?.join(", ")} · {s.timeframe} · {formatPct(s.lastBacktest?.totalReturn)}</small>
                        {vaultPresentation.metadataLabel && <small>{vaultPresentation.metadataLabel}</small>}
                        {s.sourceStatus === "user_copy" && <small className="rx-origin-tag">사용자 복사본</small>}
                        {s.sourceStatus === "user_created" && parseSourceResearchJobId(s.description) && <small className="rx-origin-tag">탐색 등록</small>}
                      </button>
                    );
                  })}
                  {filtered.length > LIBRARY_PREVIEW_LIMIT ? (
                    <div className="pt-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setLibraryShowAll((v) => !v)}
                        data-testid="library-show-all-toggle"
                        aria-expanded={libraryShowAll}
                      >
                        {libraryShowAll
                          ? "접기"
                          : `전체 보기 (${filtered.length})`}
                      </Button>
                    </div>
                  ) : null}
                </div>
                  {librarySelection && <section className="rx-surface">
                    <h3>개별 검증 근거</h3>
                    <p>{librarySelection.lastBacktest ? "최근 백테스트" : "백테스트 기록 없음"} · 승률 {formatPct(librarySelection.lastBacktest?.winRate)}</p>
                    <details><summary>전략 설정과 연구 출처</summary>
                      <p data-testid="library-original-name">저장된 원래 이름: {librarySelection.name}</p>
                      <p>{parseSourceResearchJobId(librarySelection.description) ?? "연구 출처 미확인"}</p>
                      <dl className="rx-facts">{Object.entries(librarySelection.params ?? {}).map(([key,value]) =>
                        <div key={key}><dt>{key}</dt><dd>{typeof value==="number" || typeof value==="boolean" ? String(value) : "—"}</dd></div>)}</dl>
                    </details>
                  </section>}
                <div className="rx-library-table" data-testid="library-compact-list">
                  {(librarySelection ? [librarySelection] : []).map((s) => {
                    const trades = tradeCountOf(s);
                    const provenance = parseLibraryProvenance(s.description);
                    const vaultPresentation = strategyVaultPresentation(s);
                    const metricState = metricStatusKo({
                      hasBacktest: Boolean(s.lastBacktest),
                      totalReturn: s.lastBacktest?.totalReturn,
                      tradeCount: trades,
                      passed:
                        s.lastBacktest?.passed ?? (trades != null ? true : null),
                    });
                    return (
                      <div
                        key={s.id}
                        className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2"
                        data-testid={`result-card-${s.id}`}
                      >
                      <div className="rx-library-row">
                        <div className="min-w-0">
                          <button type="button" className="rx-library-select" aria-pressed={(inspectedStrategyId ?? filtered[0]?.id) === s.id}
                            onClick={() => setInspectedStrategyId(s.id)}>
                          <span className="v3-res-lib-name">
                            {vaultPresentation.testDataLabel && <Badge tone="muted">{vaultPresentation.testDataLabel}</Badge>}
                            {customerCandidateName({
                              displayAlias: (s as { displayAlias?: string | null }).displayAlias,
                              displayName: (s as { displayName?: string | null }).displayName,
                              name: s.name,
                              symbol: s.symbols?.[0],
                              timeframe: s.timeframe,
                              strategyFamily: provenance.searchFamily,
                              pattern: provenance.pattern,
                            })}
                          </span></button>
                          {vaultPresentation.metadataLabel && <small className="v3-res-maintenance-note" data-testid={`library-metadata-${s.id}`}>
                            {vaultPresentation.metadataLabel}
                          </small>}
                          <div className="v3-res-lib-meta">
                            {paperStatusLabel(paperSession, s) ? (
                              <span className="v3-res-lifecycle-note" data-testid={`library-paper-note-${s.id}`}>
                                {paperStatusLabel(paperSession, s)}
                              </span>
                            ) : null}
                            <span>
                              수익{" "}
                              {s.lastBacktest?.totalReturn == null
                                ? metricState
                                : formatPct(s.lastBacktest.totalReturn)}
                            </span>
                            <span>거래 {trades ?? "없음"}</span>
                            <span>{metricState}</span>
                          </div>
                            <ol
                              className="v3-res-lifecycle-rail"
                              data-testid={`library-lifecycle-${s.id}`}
                              aria-label="전략 진행 단계"
                            >
                              {libraryLifecycleRail({
                                registered: true,
                                backtest: Boolean(s.lastBacktest),
                                paper:
                                  typeof s.paperActive === "boolean"
                                    ? s.paperActive
                                    : null,
                                liveCandidate:
                                  typeof s.liveActive === "boolean"
                                    ? s.liveActive
                                    : null,
                              }).map((stage, index) => (
                                <li
                                  key={stage.id}
                                  className="v3-res-lifecycle-step"
                                  data-state={stage.state}
                                >
                                  {index > 0 ? (
                                    <span
                                      className="v3-res-lifecycle-connector"
                                      data-state={stage.state}
                                      aria-hidden="true"
                                    />
                                  ) : null}
                                  <span className="v3-res-lifecycle-node">
                                    <span
                                      className="v3-res-lifecycle-dot"
                                      aria-hidden="true"
                                    />
                                    <span className="v3-res-lifecycle-label">
                                      {stage.label}
                                    </span>
                                  </span>
                                </li>
                              ))}
                            </ol>
                            {(() => {
                              const traits = dedupeCustomerParts([
                                provenance.searchFamily,
                                provenance.pattern,
                                provenance.leverage,
                              ]);
                              return traits.length > 0 ? (
                                <p className="v3-res-lib-traits">{traits.join(" · ")}</p>
                              ) : null;
                            })()}
                        </div>
                        <div className="v3-res-lifecycle-actions flex flex-wrap gap-2" hidden={readOnlyVerification}>
                          {s.lastBacktest ? (
                            (() => {
                              const action = paperActionForStrategy(
                                paperSession,
                                s.id,
                                paperPreparationBlocks[s.id],
                              );
                              if (action.kind === "link" && action.href) {
                                return (
                                  <Link href={action.href}>
                                    <Button size="sm" className="v3-res-touch">
                                      {action.label}
                                    </Button>
                                  </Link>
                                );
                              }
                              return (
                                <Button
                                  size="sm"
                                  className="v3-res-touch"
                                  disabled={busyId === s.id || action.kind === "blocked"}
                                  onClick={() => void setPaper(s.id)}
                                  data-testid={`library-paper-${s.id}`}
                                >
                                  {action.label}
                                </Button>
                              );
                            })()
                          ) : (
                            <Link
                              href={buildHighlightBacktestHref(s, null)}
                              data-testid="results-row-backtest-handoff"
                            >
                              <Button size="sm" className="v3-res-touch">백테스트</Button>
                            </Link>
                          )}
                          <Link
                            href={`/strategies?expert=1&strategyId=${encodeURIComponent(s.id)}`}
                            data-testid="library-open-builder-link"
                            data-strategy-id={s.id}
                          >
                            <Button size="sm" variant="outline" className="v3-res-touch">전략 빌더</Button>
                          </Link>
                          <div className="relative" data-results-library-menu>
                            <Button
                              size="sm"
                              variant="outline"
                              type="button"
                              aria-expanded={openMenuId === s.id}
                              aria-haspopup="true"
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpenMenuId(openMenuId === s.id ? null : s.id);
                              }}
                            >
                              더보기
                            </Button>
                            {openMenuId === s.id ? (
                              <div
                                className="absolute right-0 top-full z-20 mt-1 min-w-[160px] rounded-lg border border-slate-700 bg-slate-900 p-1 shadow-xl"
                                role="menu"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="w-full rounded-md px-3 py-2 text-left text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                                  disabled={
                                    busyId === s.id
                                  }
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    void renameDisplay(s.id);
                                  }}
                                  data-testid={`library-rename-${s.id}`}
                                >
                                  이름 변경
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="w-full rounded-md px-3 py-2 text-left text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                                  disabled={
                                    busyId === s.id
                                  }
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    void setLibraryArchive(
                                      s.id,
                                      !isLibraryArchived(s),
                                    );
                                  }}
                                  data-testid={`library-archive-${s.id}`}
                                >
                                  {isLibraryArchived(s) ? "복원" : "보관"}
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="w-full rounded-md px-3 py-2 text-left text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                                  disabled={busyId === s.id}
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    void loadRelatedRuns(s.id);
                                  }}
                                  data-testid={`library-related-runs-${s.id}`}
                                >
                                  {runsPanelStrategyId === s.id
                                    ? "실행 닫기"
                                    : "관련 실행 보기"}
                                </button>
                                <details hidden data-testid="library-alias-tools">
                                  <summary>이름 기록</summary>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="w-full rounded-md px-3 py-2 text-left text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                                  disabled={
                                    busyId === s.id
                                  }
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    void updateAutomaticAlias(s.id, "restore_alias");
                                  }}
                                  data-testid={`library-restore-alias-${s.id}`}
                                >
                                  별칭 복원
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="w-full rounded-md px-3 py-2 text-left text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                                  disabled={
                                    busyId === s.id
                                  }
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    void updateAutomaticAlias(s.id, "regenerate_auto_name");
                                  }}
                                  data-testid={`library-regenerate-name-${s.id}`}
                                >
                                  자동 이름 재생성
                                </button>
                                </details>
                                <div className="my-1 border-t border-slate-700/60" />
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="w-full rounded-md px-3 py-2 text-left text-sm text-rose-300 hover:bg-rose-950/50 disabled:opacity-40"
                                  disabled={
                                    busyId === s.id ||
                                    Boolean(s.paperActive) ||
                                    Boolean(s.liveActive)
                                  }
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    void deleteStrategy(s.id);
                                  }}
                                  data-testid={`library-delete-${s.id}`}
                                >
                                  전략 삭제
                                </button>
                              </div>
                            ) : null}
                          </div>
                          {s.lastBacktest && paperPreparationBlocks[s.id] ? (
                            <p className="v3-res-evidence-copy w-full text-xs" data-testid={`library-paper-block-${s.id}`}>
                              {paperPreparationBlocks[s.id]}
                            </p>
                          ) : null}
                          </div>
                        </div>
                      {runsPanelStrategyId === s.id ? (
                        <div
                          className="mt-3 rounded-lg border border-slate-800 bg-slate-950/40 p-3"
                          data-testid={`library-runs-panel-${s.id}`}
                        >
                          <p className="mb-2 text-sm font-medium text-slate-200">
                            관련 백테스트 실행
                          </p>
                          {relatedRunsBusy ? (
                            <div className="space-y-2">
                              <Skeleton className="h-8 w-full" />
                              <Skeleton className="h-8 w-full" />
                            </div>
                          ) : relatedRunsError ? (
                            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-amber-300">
                              <span>{relatedRunsError}</span>
                              <button type="button" className="underline" onClick={() => void loadRelatedRuns(s.id, true)}>다시 시도</button>
                            </div>
                          ) : relatedRuns.length === 0 ? (
                            <p className="text-sm text-slate-400">
                              저장된 실행이 없습니다.
                            </p>
                          ) : (
                            <div className="overflow-x-auto">
                              <table className="w-full min-w-[720px] text-left text-sm">
                                <thead className="text-xs text-slate-400">
                                  <tr>
                                    <th className="px-2 py-1">실행</th>
                                    <th className="px-2 py-1">기간</th>
                                    <th className="px-2 py-1">수익</th>
                                    <th className="px-2 py-1">MDD</th>
                                    <th className="px-2 py-1">거래</th>
                                    <th className="px-2 py-1">작업</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {relatedRuns.map((run) => (
                                    <tr
                                      key={run.id}
                                      className="border-t border-slate-900"
                                    >
                                      <td className="px-2 py-1 text-xs">실행</td>
                                      <td className="px-2 py-1 text-xs">
                                        {run.report?.fromDate ?? "?"} →{" "}
                                        {run.report?.toDate ?? "?"}
                                      </td>
                                      <td className="px-2 py-1">
                                        {run.report?.totalReturn == null
                                          ? "—"
                                          : formatPct(run.report.totalReturn)}
                                      </td>
                                      <td className="px-2 py-1">
                                        {run.report?.mdd == null
                                          ? "—"
                                          : formatMdd(run.report.mdd)}
                                      </td>
                                      <td className="px-2 py-1">
                                        {run.report?.tradeCount ?? "—"}
                                      </td>
                                      <td className="px-2 py-1">
                                        <div className="flex flex-wrap gap-1">
                                          <Link
                                            href={`/backtest?strategyId=${encodeURIComponent(s.id)}&runId=${encodeURIComponent(run.id)}`}
                                          >
                                            <Button size="sm" variant="outline">
                                              열기
                                            </Button>
                                          </Link>
                                          <Button
                                            size="sm"
                                            tone="muted"
                                            disabled={relatedRunsBusy || busyId === s.id}
                                            onClick={() =>
                                              void deleteRelatedRun(run.id, s.id)
                                            }
                                          >
                                            삭제
                                          </Button>
                                        </div>
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      ) : null}
                    </div>
                    );
                  })}
                </div>
                {(() => {
                  const item = librarySelection;
                  if (!item) return null;
                  return <aside className="rx-library-inspector" aria-label="선택 전략 분석">
                    <h2>{item.name}</h2>
                    <p>{[item.symbols?.join(", "), item.timeframe].filter(Boolean).join(" · ") || "시장 정보 없음"}</p>
                    <V6FinancialStats scope={item.id} metrics={[
                      ["수익률", item.lastBacktest?.totalReturn, v6Return],
                      ["최대 낙폭", item.lastBacktest?.mdd, v6Drawdown],
                      ["거래 수", tradeCountOf(item), v => v == null ? "—" : v.toLocaleString("ko-KR") + "회"],
                      ["수익 팩터", libraryProfitFactor?.value, v => v == null ? "미확인" : v.toFixed(2)],
                    ]}/>
                    <p className="rx-series-note" data-testid="library-profit-factor-source">{libraryProfitFactor?.source === "research"
                      ? "수익 팩터: 동일 후보·요약 지표와 일치하는 원본 탐색 기록"
                      : libraryProfitFactor?.source === "saved" ? "수익 팩터: 저장된 백테스트"
                      : libraryEvidenceKey && libraryEvidence?.key !== libraryEvidenceKey ? "수익 팩터 원본 확인 중"
                      : "수익 팩터 미확인 · 저장된 백테스트 또는 일치하는 원본 기록에 값이 없습니다."}</p>
                    {savedCurve ? <>
                      <small>선택 연구의 개별 성과 · 위 지표는 최근 백테스트 기준입니다.</small>
                      <ResultsPerformanceChart active={savedCurve} cards={[savedCurve]}/>
                    </> : <V6EmptyAnalysis title="성과 및 낙폭 추이"><small>최근 백테스트 요약에는 시계열이 없습니다.</small></V6EmptyAnalysis>}
                    {!readOnlyVerification ? (
                      <div className="flex flex-wrap gap-3">
                        <Link href={buildHighlightBacktestHref(item, null)}>백테스트 화면 열기</Link>
                        <Link
                          href={`/strategies?expert=1&strategyId=${encodeURIComponent(item.id)}`}
                          data-testid="library-inspector-builder-link"
                          data-strategy-id={item.id}
                        >
                          전략 빌더에서 편집
                        </Link>
                      </div>
                    ) : null}
                  </aside>;
                })()}
                </div>
              )}
            </>
          )}
      </section>
      </div>

      <div className="v3-res-pane" hidden={resultsTab !== "advanced"}>
      <section id="results-section-raw-mgmt" data-testid="results-raw-trial-mgmt">
        {!readOnlyVerification ? <details className="rx-maintain"><summary>과거 탐색 데이터 정리</summary>
          <p className="mb-3 text-sm text-slate-400">
            오래된 탐색 기록 중 보호되지 않은 항목만 삭제할 수 있습니다. 먼저 미리보기로
            삭제 대상을 확인하세요. 등록된 전략과 결과 기록은 유지됩니다.
          </p>
          {selectedJobId ? (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={rawBusy}
                  onClick={() => void previewRawTrials(selectedJobId)}
                  data-testid="raw-trial-preview"
                >
                  정리 미리보기
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={rawBusy || !rawPreview}
                  onClick={() => void cleanupRawTrials(selectedJobId, true)}
                  data-testid="raw-trial-dry-run"
                >
                  삭제 없이 다시 확인
                </Button>
                <Button
                  size="sm"
                  tone="muted"
                  disabled={
                    rawBusy ||
                    !rawPreview ||
                    (rawPreview.deletableTrialCount ?? 0) <= 0
                  }
                  onClick={() => void cleanupRawTrials(selectedJobId, false)}
                  data-testid="raw-trial-cleanup"
                >
                  정리 실행
                </Button>
              </div>
              {rawPreview ? (
                <div
                  className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4"
                  data-testid="raw-trial-preview-stats"
                >
                  <Metric label="유지" value={rawPreview.retainedTrialCount} />
                  <Metric label="보호됨" value={rawPreview.protectedTrialCount} />
                  <Metric
                    label="삭제 가능"
                    value={rawPreview.deletableTrialCount}
                  />
                </div>
              ) : (
                <p className="text-xs text-slate-500">
                  선택한 연구의 원본 평가 기록 정리 미리보기를 실행하세요.
                </p>
              )}
            </div>
          ) : (
            <EmptyState message="연구를 선택한 뒤 원본 후보를 관리하세요." />
          )}
        </details> : null}
      </section>
      </div>

      <div className="v3-res-pane" hidden={resultsTab !== "history"}>
      <section id="results-section-history" data-testid="results-research-history">
        <div className="rx-history-tools">
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant={historyView === "default" ? "primary" : "outline"}
                onClick={() => switchHistoryView("default")}
                data-testid="history-view-default"
              >
                기본 이력
              </Button>
              <Button
                size="sm"
                variant={historyView === "archived" ? "primary" : "outline"}
                onClick={() => switchHistoryView("archived")}
                data-testid="history-view-archived"
                aria-label={`보관된 탐색 이력: ${archivedCountPresentation.label}`}
              >
                보관됨 ({archivedCountPresentation.label})
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setHistoryOpen((v) => !v)}
                data-testid="history-toggle"
                aria-expanded={historyOpen}
              >
                {historyOpen ? "미리보기만" : "전체 탐색 이력 보기"}
              </Button>
            </div>
            <p
              className="v3-res-maintenance-note"
              role="status"
              data-testid="history-archived-count-status"
            >
              {archivedCountPresentation.detail}
            </p>
        </div>
          <div
            className="mb-3 flex flex-wrap gap-2"
            data-testid="history-browse-toolbar"
          >
            <input
              type="search"
              className="min-w-[12rem] flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100"
              placeholder="이력 검색 (이름·심볼·상태)"
              value={historySearch}
              onChange={(e) => setHistorySearch(e.target.value)}
              data-testid="history-search"
            />
            <select
              className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100"
              value={historySort}
              onChange={(e) =>
                setHistorySort(
                  e.target.value as "newest" | "evaluated" | "qualified" | "name",
                )
              }
              data-testid="history-sort"
            >
              <option value="newest">최신순</option>
              <option value="evaluated">평가 수</option>
              <option value="qualified">합격 수</option>
              <option value="name">이름</option>
            </select>
          </div>
          {!readOnlyVerification ? <details
            className="v3-res-disclosure v3-res-disclosure-panel v3-res-history-bulk mb-3"
            data-testid="history-bulk-management"
          >
            <summary className="v3-res-disclosure-summary">일괄 관리</summary>
            <div className="v3-res-disclosure-body">
              <div className="v3-res-bulk-layout">
                <div className="v3-res-bulk-group" data-testid="history-bulk-quick">
                  <p className="v3-res-bulk-label">빠른 선택</p>
                  <div className="v3-res-bulk-actions">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={bulkBusy}
                      onClick={() => selectHistoryPreset("failed")}
                      data-testid="select-failed-jobs"
                    >
                      실패 작업
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={bulkBusy}
                      onClick={() => selectHistoryPreset("user_stopped")}
                      data-testid="select-cancelled-jobs"
                    >
                      사용자 중지 작업
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={bulkBusy}
                      onClick={() => selectHistoryPreset("old")}
                      data-testid="select-old-jobs"
                    >
                      오래된 작업
                    </Button>
                  </div>
                </div>
                <div className="v3-res-bulk-group v3-res-bulk-group-mutate" data-testid="history-bulk-mutate">
                  <p className="v3-res-bulk-label">선택 작업</p>
                  <div className="v3-res-bulk-actions" data-testid="history-bulk-actions">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={bulkBusy || selectedHistoryIds.size === 0}
                      onClick={() => void bulkArchiveSelected()}
                      data-testid="bulk-archive"
                    >
                      선택 보관
                    </Button>
                    <Button
                      size="sm"
                      tone="muted"
                      disabled={bulkBusy || selectedHistoryIds.size === 0}
                      onClick={() => void bulkDeleteSelected()}
                      data-testid="bulk-delete"
                    >
                      선택 삭제
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          </details> : null}
          {jobsLoadState === "loading" ? (
            <div className="space-y-2" aria-busy="true" data-testid="history-loading">
              {[1, 2, 3].map((item) => (
                <Skeleton key={item} className="h-16 w-full rounded-lg" />
              ))}
            </div>
          ) : jobsLoadState === "error" && jobs.length === 0 ? (
            <div data-testid="history-load-error">
              <EmptyState message="탐색 이력을 불러오지 못했습니다." />
              <Button
                size="sm"
                variant="outline"
                className="v3-res-touch"
                onClick={() => void refreshAfterMutation()}
                data-testid="history-load-retry"
              >
                다시 시도
              </Button>
            </div>
          ) : historyJobs.length === 0 ? (
            <EmptyState
              message={
                historyView === "archived"
                  ? "보관된 탐색이 없습니다."
                  : "표시할 탐색 이력이 없습니다."
              }
              hint={
                historyView === "archived"
                  ? "기본 이력에서 작업을 보관하면 여기에 표시됩니다."
                  : "전략 탐색에서 연구를 시작하세요."
              }
            />
          ) : (
            <>
              <p className="rx-note">기간과 검증 조건이 다른 탐색은 순위로 비교하지 않습니다.</p>
              <ol className="v3-res-timeline" data-testid="history-preview">
                {groupHistoryByDate(
                  historyJobs.slice(
                    0,
                    historyOpen ? historyJobs.length : HISTORY_PREVIEW_LIMIT,
                  ),
                  (job) => job.finishedAt || job.updatedAt || job.createdAt,
                ).map((group) => (
                  <li key={group.key} className="v3-res-day">
                    <p className="sr-only">{group.label}</p>
                    <ol className="v3-res-timeline">
                {group.items.map((j) => {
                    const impact = historyImpact[j.id];
                    const busy = historyBusyJobId === j.id || bulkBusy;
                    const archiveDisabled =
                      busy ||
                      historyView === "archived" ||
                      impact?.classification === "protected";
                    const title = customerJobTitle(j, "이름 없는 탐색");
                    const when = j.finishedAt || j.updatedAt || j.createdAt;
                    const passShare = historyPassShare(
                      j.uniqueEvaluatedCount,
                      j.qualifiedCount,
                    );
                    const symbol = j.symbols?.[0]?.trim() || "";
                    const timeframe = j.timeframe?.trim() || "";
                    const market = [symbol, timeframe].filter(Boolean).join(" · ");
                    const statusLabel = historyStatusLabelKo(j.status, {
                      completionReason: j.completionReason ?? null,
                    });
                    const completionReasonLabel = terminationReasonLabelKo(
                      j.completionReason,
                    );
                    const evaluatedLabel =
                      j.uniqueEvaluatedCount != null &&
                      Number.isFinite(j.uniqueEvaluatedCount)
                        ? j.uniqueEvaluatedCount.toLocaleString("ko-KR")
                        : "미집계";
                    const qualifiedLabel =
                      j.qualifiedCount != null && Number.isFinite(j.qualifiedCount)
                        ? j.qualifiedCount.toLocaleString("ko-KR")
                        : "미집계";
                    const whenLabel = when
                      ? new Date(when).toLocaleString("ko-KR", {
                          year:"numeric",
                          month: "numeric",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                          hour12: false,
                        })
                      : "시각 없음";
                    return (
                      <li
                        key={j.id}
                        className="rx-history-record"
                        data-testid={`history-row-${j.id}`}
                      >
                        <details className="rx-surface" onToggle={(event) => {
                          if (event.currentTarget.open) void loadDeletionImpact(j.id);
                        }}>
                          <summary>
                            <span className="rx-history-identity"><time>{whenLabel}</time><strong>{title}</strong><span className="rx-history-status" data-status={j.status}>{statusLabel}</span><span className="rx-history-market">{market}</span></span>
                  <span className="rx-pass">기본 통과 {qualifiedLabel} / {evaluatedLabel}
                    {j.uniqueEvaluatedCount != null && j.uniqueEvaluatedCount > 0 && j.qualifiedCount != null &&
                      <progress value={j.qualifiedCount} max={j.uniqueEvaluatedCount} aria-label="통과 비중"/>}
                    {passShare && <span className="rx-pass-ratio">{passShare.widthPct.toFixed(1)}%</span>}
                  </span>
                          </summary>
                          <div className="rx-line">
                            {completionReasonLabel && <span data-testid={`history-reason-${j.id}`}>{completionReasonLabel}</span>}
                          <Button
                            size="sm"
                            className="v3-res-touch"
                            variant={
                              selectedJobId === j.id ? "primary" : "outline"
                            }
                            onClick={() => { selectResearchJobForView(j.id); setResultsTab("summary"); }}
                            aria-pressed={selectedJobId === j.id}
                            data-testid={`select-job-${j.id}`}
                          >
                            이번 탐색으로 보기
                          </Button>
                          </div>
                          <div
                            className="v3-res-disclosure-body v3-res-history-panel"
                            data-testid={`history-detail-${j.id}`}
                          >
                            <p className="v3-res-history-panel-title">상세 보기</p>
                            <dl className="v3-res-history-facts">
                              <div>
                                <dt>평가</dt>
                                <dd>{evaluatedLabel}</dd>
                              </div>
                              <div>
                                <dt>합격</dt>
                                <dd>{qualifiedLabel}</dd>
                              </div>
                              <div>
                                <dt>완료 상태</dt>
                                <dd>{statusLabel}</dd>
                              </div>
                              {completionReasonLabel ? (
                                <div>
                                  <dt>종료 사유</dt>
                                  <dd>{completionReasonLabel}</dd>
                                </div>
                              ) : null}
                              {historyView === "archived" ? (
                                <div>
                                  <dt>보관</dt>
                                  <dd>보관됨</dd>
                                </div>
                              ) : null}
                            </dl>
                            {selectedJobId === j.id && passShare ? (
                              <div className="v3-res-pass-share" data-testid={`history-pass-share-${j.id}`}>
                                <span>{passShare.label}</span>
                              </div>
                            ) : null}
                            {!readOnlyVerification ? <div className="v3-res-history-nav">
                              <Link
                                href={`/strategy-search?jobId=${encodeURIComponent(j.id)}`}
                                data-testid={`open-strategy-search-${j.id}`}
                              >
                                <Button size="sm" variant="outline" className="v3-res-touch">
                                  전략 탐색 화면
                                </Button>
                              </Link>
                            </div> : null}
                            {!readOnlyVerification ? <footer className="v3-res-history-footer">
                              <label className="v3-res-history-select">
                                <input
                                  type="checkbox"
                                  checked={selectedHistoryIds.has(j.id)}
                                  onChange={() => toggleHistorySelection(j.id)}
                                  data-testid={`select-history-${j.id}`}
                                />
                                일괄 관리에 선택
                              </label>
                              <div className="v3-res-history-footer-actions">
                                {historyView === "archived" ? (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={busy}
                                    onClick={() => void restoreJob(j.id)}
                                    data-testid={`restore-job-${j.id}`}
                                  >
                                    복원
                                  </Button>
                                ) : (
                                  <>
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      disabled={archiveDisabled}
                                      title={
                                        impact?.classification === "protected"
                                          ? "실행 중·보호 작업은 보관할 수 없습니다."
                                          : undefined
                                      }
                                      onClick={() => void archiveJob(j.id)}
                                      data-testid={`archive-job-${j.id}`}
                                    >
                                      보관
                                    </Button>
                                    <Button
                                      size="sm"
                                      tone="muted"
                                      disabled={busy || Boolean(historyDeleteBlockedMessage(impact?.classification))}
                                      title={historyDeleteBlockedMessage(impact?.classification) ?? undefined}
                                      onClick={() => void deleteJob(j.id)}
                                      data-testid={`delete-job-${j.id}`}
                                    >
                                      {historyDeleteBlockedMessage(impact?.classification) ? "삭제 보호" : "삭제"}
                                    </Button>
                                  </>
                                )}
                              </div>
                            </footer> : null}
                          </div>
                        </details>
                        {historyDeleteBlockedMessage(impact?.classification) ? (
                          <p
                            className="v3-res-history-note"
                            data-testid={`impact-preview-${j.id}`}
                          >
                            {historyDeleteBlockedMessage(impact?.classification)}
                          </p>
                        ) : null}
                      </li>
                    );
                  })}
                    </ol>
                  </li>
                ))}
              </ol>
              {!historyOpen && historyJobs.length > HISTORY_PREVIEW_LIMIT ? (
                <p className="mt-2 text-xs text-slate-500">
                  최근 {HISTORY_PREVIEW_LIMIT}건 미리보기 · 전체{" "}
                  {historyJobs.length}건은 「전체 탐색 이력 보기」로 확인
                </p>
              ) : null}
            </>
          )}
          {!readOnlyVerification ? <div className="mt-3 flex flex-wrap gap-2">
            <Link href="/strategy-search">
              <Button size="sm">새 탐색 시작</Button>
            </Link>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setResultsTab("advanced")}
              data-testid="results-open-maintenance"
            >
              저장 데이터 정리
            </Button>
          </div> : null}
      </section>
      </div>

      {boundedReadPath && resultsTab !== "advanced" && readOnlyNextCursor ? (
        <div className="v3-res-read-only-pagination">
          <Button
            size="sm"
            variant="outline"
            disabled={readOnlyPageLoading}
            onClick={() => void refreshReadOnlyPage(readOnlyNextCursor, true)}
            data-testid="read-only-load-more"
          >
            {readOnlyPageLoading ? "제한 목록을 불러오는 중" : "다음 제한 페이지"}
          </Button>
        </div>
      ) : null}

      {/* ── Confirm dialog (generic) ───────────────────────────────────── */}
      <ConfirmDialog
        open={confirmState !== null}
        title={confirmState?.title ?? ""}
        description={confirmState?.description ?? ""}
        confirmLabel={confirmState?.confirmLabel ?? "확인"}
        loading={confirmBusy}
        onConfirm={() => {
          if (confirmState) void runConfirmedAction(confirmState);
        }}
        onCancel={() => setConfirmState(null)}
      />

      {/* ── Rename dialog ─────────────────────────────────────────────── */}
      <RenameDialog
        open={renameState !== null}
        title="표시 이름 변경"
        description="전략 ID·파라미터 해시는 변경되지 않습니다."
        initialValue={renameState?.currentValue ?? ""}
        placeholder="표시 이름(별칭) 입력"
        loading={renameBusy}
        onConfirm={(next) => {
          if (renameState) void runRenameAction(renameState, next);
        }}
        onCancel={() => setRenameState(null)}
      />

      {/* ── Strategy delete 3-way choice dialog ───────────────────────── */}
      {deleteChoiceState && (
        <div
          className="rextora-dialog-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deleteChoiceBusy)
              setDeleteChoiceState(null);
          }}
        >
          <div
            className="rextora-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="rx-delete-choice-title"
          >
            <h3 id="rx-delete-choice-title" className="rextora-section-title mb-2 text-slate-100">
              전략 삭제 — 참조 있음
            </h3>
            <p className="rextora-body mb-1 text-slate-300">{deleteChoiceState.reasonKo}</p>
            <p className="rextora-helper mb-4 text-slate-400">
              백테스트 참조 {deleteChoiceState.backtestCount}개 · 모의매매 참조{" "}
              {deleteChoiceState.paperCount}개
            </p>
            <div className="flex flex-col gap-2">
              <Button
                variant="outline"
                disabled={deleteChoiceBusy}
                onClick={() => {
                  setDeleteChoiceState(null);
                  void setLibraryArchive(deleteChoiceState.strategyId, true);
                }}
              >
                보관 (참조 유지, 이력에서 숨김)
              </Button>
              <Button
                tone="danger"
                loading={deleteChoiceBusy}
                onClick={async () => {
                  const id = deleteChoiceState.strategyId;
                  setDeleteChoiceBusy(true);
                  try {
                    await fetch("/api/rextora/strategies", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ action: "detach_research_provenance", id }),
                    });
                    const res = await fetch("/api/rextora/strategies", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ action: "delete", id, detachRefsFirst: true }),
                    });
                    const json = await res.json();
                    setMessage(
                      json.ok ? "연결 해제 후 삭제했습니다." : (json.error ?? "삭제 실패"),
                    );
                    setDeleteChoiceState(null);
                    await refresh();
                  } finally {
                    setDeleteChoiceBusy(false);
                  }
                }}
              >
                연결 해제 후 삭제
              </Button>
              <Button
                variant="ghost"
                disabled={deleteChoiceBusy}
                onClick={() => setDeleteChoiceState(null)}
              >
                취소
              </Button>
            </div>
          </div>
        </div>
      )}
      <details><summary>결과 검토 안내</summary>
      <ResultsDecisionGuide
        activeTab={
          resultsTab === "advanced" ? "history" : resultsTab
        }
        registered={
          selectedJobId != null &&
          strategies.some(
            (strategy) =>
              parseSourceResearchJobId(strategy.description) === selectedJobId,
          )
        }
        backtested={
          selectedJobId != null &&
          strategies.some(
            (strategy) =>
              parseSourceResearchJobId(strategy.description) === selectedJobId &&
              Boolean(strategy.lastBacktest),
          )
        }
        paperActive={
          selectedJobId != null &&
          strategies.some(
            (strategy) =>
              parseSourceResearchJobId(strategy.description) === selectedJobId &&
              (strategy.paperActive === true ||
                paperSession?.strategyId === strategy.id),
          )
        }
      />
      </details>
    </div>
  );
}
