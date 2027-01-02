"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CandlestickChart } from "@/components/rextora/charts/CandlestickChart";
import { candlesToPoints } from "@/src/lib/rextora/charts/adapters";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Badge, Button, Card, Metric, Skeleton, StatusBanner } from "@/components/ui/primitives";
import type { StatusBannerStatus } from "@/components/ui/primitives";
import type { StoredStrategy } from "@/src/lib/rextora/strategy/strategyTypes";
import type {
  BacktestReport,
  SavedBacktestResult,
} from "@/src/lib/rextora/backtest/backtestTypes";
import type { BacktestTrade } from "@/src/lib/rextora/backtest/backtestEngine";
import { SAMPLE_MIN_TRADES } from "@/src/lib/rextora/backtest/statusThresholds";
import { BacktestAnalysisView } from "@/components/rextora/charts/BacktestAnalysisView";
import { BacktestStrategyManageDrawer } from "@/components/rextora/backtest/BacktestStrategyManageDrawer";
import { BacktestConfigReviewPanel } from "@/components/rextora/backtest/BacktestConfigReviewPanel";
import { BacktestJobHistory } from "@/components/rextora/backtest/BacktestJobHistory";
import type { OhlcvCandle } from "@/src/lib/rextora/data/ohlcvTypes";
import {
  displayParamsHashLabel,
  displayStrategyHashLabel,
  displayTimeframeLabel,
  formatShortHash,
} from "@/src/lib/rextora/displayLabels";
import { EmptyState } from "@/components/rextora/EmptyState";
import { DemoDataBadge } from "@/components/rextora/DemoDataBadge";
import {
  isDemoBacktestRecord,
  isDemoStrategyRecord,
} from "@/src/lib/rextora/firstRun/demoIdentity";
import {
  BACKTEST_PERIOD_PRESETS,
  computeDayPresetRange,
  isValidBacktestTimestamp,
  parseBacktestUtcTimestamp,
  toDateInput,
  validateExactBacktestRange,
  validateBacktestCalendarRange,
} from "@/src/lib/rextora/backtest/backtestDateRange";
import { COVERAGE_BLOCKER_TITLE_KO } from "@/src/lib/rextora/backtest/backtestDataCoverage";
import {
  conditionBuilderPaperModelOnlyBlock,
  evaluateBacktestEligibility,
  eligibilityBlocksPaperLive,
  eligibilityInputFromReport,
  resolveEligibilityCostRatio,
} from "@/src/lib/rextora/backtest/backtestEligibility";
import { computeCostRatios } from "@/src/lib/rextora/backtest/costRatios";
import {
  DEFAULT_FEE_RATE,
  DEFAULT_SLIPPAGE_RATE,
  formatDecimalRateAsPercentLabel,
  formatCostAssumptionsDisclosure,
} from "@/src/lib/rextora/backtest/costAssumptions";
import {
  formatSavedRunOptionLabel,
  backtestStatusLabelKo,
  dataVersionLabelKo,
} from "@/src/lib/rextora/backtest/savedRunLabels";
import {
  configuredBacktestSymbols,
  resolveStrategySymbolCompatibility,
} from "@/src/lib/rextora/backtest/strategySymbolCompatibility";
import type { StoredStrategyV1 } from "@/src/lib/rextora/strategy/definition/bridge";
import type { AvailableCandleDateRange } from "@/src/lib/rextora/backtest/backtestDateRange";
import { resolveEventSequenceFamilyFromStrategy } from "@/src/lib/rextora/backtest/patternOverlayAvailability";
import { fetchJsonCached, invalidateUserJsonCache, readJsonCacheSnapshot } from "@/src/lib/rextora/client/requestCache";
import { useAuth } from "@/components/rextora/auth/AuthSessionProvider";
import { useSetOperatorPageContext } from "@/components/rextora/shell/OperatorPageContext";
import { clearPaperPrepareIdempotencyKey, paperPrepareIdempotencyKey } from "@/src/lib/rextora/paper/paperActionIdempotency";
import {
  BACKTEST_OPERATOR_SECONDARY_VERDICT_POINTER,
  BACKTEST_OPERATOR_UNAVAILABLE,
  backtestOperatorChartIdentity,
  backtestOperatorCompactStatusLabel,
  backtestOperatorDeriveTradeStats,
  backtestOperatorFailurePresentation,
  backtestOperatorNetPnl,
  backtestOperatorNextAction,
  backtestOperatorPageState,
  backtestOperatorResolveResultContext,
  backtestOperatorStrategyTypeLabel,
  backtestOperatorUsableLabel,
} from "@/src/lib/rextora/backtest/backtestOperatorPresentation";
import { BacktestOperatorHeader } from "@/components/rextora/backtest/operator/BacktestOperatorHeader";
import styles from "@/components/rextora/backtest/BacktestReviewWorkbench.module.css";
import { BacktestKpiGrid } from "@/components/rextora/backtest/operator/BacktestKpiGrid";
import { BacktestFailurePanel } from "@/components/rextora/backtest/operator/BacktestFailurePanel";
import { BacktestResultState } from "@/components/rextora/backtest/operator/BacktestResultState";
import { BacktestExecutionLimitations } from "@/components/rextora/backtest/operator/BacktestExecutionLimitations";
import { executeBacktestPrimaryAction } from "@/src/lib/rextora/backtest/backtestPrimaryAction";
import {
  createBacktestIdempotencyKey,
  getBacktestJobStatus,
  isBacktestJobHandle,
  requestBacktestJobCancellation,
  submitOrResumeBacktestJob,
  waitForBacktestJob,
  type BacktestJobHandle,
  type BacktestJobRequest,
} from "@/src/lib/rextora/backtest/backtestJobClient";
import {
  buildBacktestJobRequestFromCanonicalConfig,
  resolveCanonicalBacktestConfig,
  type StoredStrategyWithCanonicalProfile,
} from "@/src/lib/rextora/backtest/canonicalBacktestConfig";

function sourceTypeLabelKo(source: string | null | undefined): string {
  if (source === "user_backtest_run") return "사용자 실행";
  if (source === "research_evaluation") return "탐색 평가";
  return source ?? "사용자 실행";
}

function customerCostSummary(report: BacktestReport | null, fallback: string): string {
  const assumptions = report?.costAssumptions;
  if (!assumptions) {
    return report?.slippageModelVersion ? "기존 비용 가정 기록" : fallback;
  }
  const fee =
    report.primaryCostAssumptions?.feeRate ?? assumptions.fee.effectiveRate;
  const slippage =
    report.primaryCostAssumptions?.slippageRate ?? assumptions.slippage.effectiveRate;
  return [
    `수수료 ${formatDecimalRateAsPercentLabel(fee)}`,
    `슬리피지 ${formatDecimalRateAsPercentLabel(slippage)}`,
    assumptions.funding.enabled ? "펀딩 적용" : "펀딩 미적용",
    assumptions.spread.enabled ? "스프레드 적용" : "스프레드 미적용",
  ].join(" · ");
}

function customerStrategyTitle(label: string, symbol: string, timeframe: string): string {
  const identityPrefix = [symbol.trim(), timeframe.trim()].filter(Boolean).join(" ");
  if (!identityPrefix || !label.toLocaleLowerCase().startsWith(identityPrefix.toLocaleLowerCase())) {
    return label;
  }
  const withoutIdentity = label.slice(identityPrefix.length).replace(/^\s*[·|–-]\s*/, "").trim();
  return withoutIdentity || label;
}

export type SavedRunHydrationState =
  | "idle"
  | "loading_strategy"
  | "loading_runs"
  | "loading_run"
  | "loaded"
  | "missing_strategy"
  | "missing_run"
  | "error"
  | "retrying";

function metricOrUnavailable(
  value: number | null | undefined,
  format: (v: number) => string,
): string {
  if (value == null || !Number.isFinite(value)) return "데이터 없음";
  return format(value);
}

type PersistedBacktestViewState = {
  strategyId?: string | null;
  symbol?: string | null;
  runId?: string | null;
  tradeId?: string | null;
  fromDate?: string | null;
  toDate?: string | null;
  activeResultTab?: string | null;
  savedAt?: number;
};

type BacktestSettingsResponse = {
  data?: {
    settings?: {
      ui?: { expertMode?: boolean };
      expertMode?: boolean;
      cost?: {
        feeRate?: number;
        takerFee?: number;
        slippageRate?: number;
      };
      market?: { allowedSymbols?: string[] };
      allowedSymbols?: string[];
    };
  };
};

type ActivePaperSessionResponse = {
  data?: {
    active?: {
      status?: string;
      strategyId?: string;
    } | null;
  };
};

const BACKTEST_VIEW_STATE_KEY = "rextora.backtest.viewState";
const BACKTEST_PENDING_JOB_KEY = "rextora.backtest.pendingJob";

function readPendingBacktestJob(): BacktestJobHandle | null {
  if (typeof window === "undefined") return null;
  try {
    const value: unknown = JSON.parse(window.sessionStorage.getItem(BACKTEST_PENDING_JOB_KEY) ?? "null");
    return isBacktestJobHandle(value) ? value : null;
  } catch {
    return null;
  }
}

function writePendingBacktestJob(handle: BacktestJobHandle): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.sessionStorage.setItem(BACKTEST_PENDING_JOB_KEY, JSON.stringify(handle));
    return true;
  } catch {
    return false;
  }
}

function clearPendingBacktestJob(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(BACKTEST_PENDING_JOB_KEY);
  } catch {
    // Ignore unavailable session storage.
  }
}

function readPersistedBacktestViewState(): PersistedBacktestViewState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(BACKTEST_VIEW_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedBacktestViewState;
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

function syncBacktestStrategyUrl(
  nextStrategyId: string,
  nextSymbol?: string | null,
  options?: {
    clearRunId?: boolean;
    runId?: string | null;
    tradeId?: string | null;
    clearTradeId?: boolean;
    fromDate?: string | null;
    toDate?: string | null;
    activeResultTab?: string | null;
  },
) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (nextStrategyId) {
    url.searchParams.set("strategyId", nextStrategyId);
  } else {
    url.searchParams.delete("strategyId");
  }
  if (nextSymbol) {
    url.searchParams.set("symbol", nextSymbol.toUpperCase());
  } else {
    url.searchParams.delete("symbol");
  }
  if (options?.clearRunId) {
    url.searchParams.delete("runId");
  } else if (options?.runId) {
    url.searchParams.set("runId", options.runId);
  }
  if (options?.clearTradeId) {
    url.searchParams.delete("tradeId");
  } else if (options?.tradeId) {
    url.searchParams.set("tradeId", options.tradeId);
  }
  const next = `${url.pathname}${url.search}${url.hash}`;
  window.history.replaceState(window.history.state, "", next);
  try {
    const prev = readPersistedBacktestViewState() ?? {};
    const nextRunId = options?.clearRunId
      ? null
      : (options?.runId ??
        url.searchParams.get("runId") ??
        prev.runId ??
        null);
    const nextTradeId = options?.clearTradeId
      ? null
      : (options?.tradeId ??
        url.searchParams.get("tradeId") ??
        prev.tradeId ??
        null);
    window.sessionStorage.setItem(
      BACKTEST_VIEW_STATE_KEY,
      JSON.stringify({
        strategyId: nextStrategyId || null,
        symbol: nextSymbol ?? null,
        runId: nextRunId,
        tradeId: nextTradeId,
        fromDate: options?.fromDate ?? prev.fromDate ?? null,
        toDate: options?.toDate ?? prev.toDate ?? null,
        activeResultTab:
          options?.activeResultTab ?? prev.activeResultTab ?? null,
        savedAt: Date.now(),
      } satisfies PersistedBacktestViewState),
    );
    invalidatePersistedBacktestViewCache();
  } catch {
    /* ignore */
  }
}

function subscribeNoop() {
  return () => undefined;
}

function utcInputFromTimestamp(value: unknown): string {
  return isValidBacktestTimestamp(value) ? new Date(value).toISOString() : "";
}

function utcInputFromQuery(value: string | null): string {
  return value && /^\d+$/.test(value) ? utcInputFromTimestamp(Number(value)) : "";
}

/** Stable snapshot cache — useSyncExternalStore requires referential stability. */
let persistedViewCacheRaw: string | null | undefined;
let persistedViewCacheValue: PersistedBacktestViewState | null = null;

function getPersistedBacktestViewSnapshot(): PersistedBacktestViewState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(BACKTEST_VIEW_STATE_KEY);
    if (raw === persistedViewCacheRaw) return persistedViewCacheValue;
    persistedViewCacheRaw = raw;
    persistedViewCacheValue = raw
      ? (JSON.parse(raw) as PersistedBacktestViewState)
      : null;
    return persistedViewCacheValue;
  } catch {
    persistedViewCacheRaw = undefined;
    persistedViewCacheValue = null;
    return null;
  }
}

function invalidatePersistedBacktestViewCache() {
  persistedViewCacheRaw = undefined;
  persistedViewCacheValue = null;
}

/**
 * Default Backtest workbench: select discovered strategy → choose period →
 * execute a persisted user Backtest Run. Expert cost/AST controls stay on
 * /backtest?expert=1.
 */
function MarketContext({symbol,interval}:{symbol:string;interval:string}) {
  const {user} = useAuth();
  const scope = user?.userId;
  const [series, setSeries] = useState<OhlcvCandle[] | null>(null);
  useEffect(()=>{
    if (!scope || !symbol) return;
    const controller = new AbortController();
    const url = `/api/rextora/charts/candles?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=120`;
    void fetchJsonCached<{data?:{symbol:string;interval:string;source:string;candles:OhlcvCandle[]}}>(url,{scope,ttlMs:2000,signal:controller.signal})
      .then(({data})=>{
        if (controller.signal.aborted) return;
        setSeries(data?.source==="binance" && data.symbol===symbol && data.interval===interval && Array.isArray(data.candles) ? data.candles : []);
      }).catch(()=>{if(!controller.signal.aborted) setSeries([]);});
    return ()=>controller.abort();
  },[scope,symbol,interval]);
  return <section data-testid="backtest-market-preview">
    <h2>{symbol} · {interval} · 최근 시세</h2>
    {series?.length ? <CandlestickChart title="시장 미리보기" candles={candlesToPoints(series)} marketOnly showVolume height={400}/> :
      <p role="status">{series===null && symbol ? "시세를 불러오는 중입니다." : "표시할 시세가 없습니다."}</p>}
  </section>;
}

export function BacktestReviewWorkbench() {
  const { user } = useAuth();
  const userId = user?.userId ?? "";
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlStrategyId = searchParams.get("strategyId");
  const urlStrategyHash = searchParams.get("strategyHash")?.trim() || null;
  const expertQuery = searchParams.get("expert") === "1";
  const urlRunId = searchParams.get("runId");
  const urlSymbol = (searchParams.get("symbol") ?? "").toUpperCase();
  const urlTradeId = searchParams.get("tradeId");
  const sessionBoot = useSyncExternalStore(
    subscribeNoop,
    getPersistedBacktestViewSnapshot,
    () => null,
  );

  // A direct strategy URL is a new selection, not a request to replay whichever
  // saved run happened to be open in this tab previously.
  const initialStrategyId = urlStrategyId || (!urlRunId ? sessionBoot?.strategyId : null) || null;
  const initialRunId = urlRunId || (!urlStrategyId ? sessionBoot?.runId : null) || null;
  // An explicit handoff must never inherit a symbol from a different strategy/run.
  const initialSymbol = urlSymbol || (urlStrategyId || urlRunId
    ? ""
    : (sessionBoot?.symbol ?? "").toUpperCase() || "BTCUSDT");
  const initialTradeId = urlTradeId || (!urlStrategyId && !urlRunId ? sessionBoot?.tradeId : null) || null;

  const today = useMemo(() => new Date(), []);
  const defaultFrom = useMemo(() => {
    const d = new Date(today.getTime() - 60 * 86400000);
    return toDateInput(d);
  }, [today]);
  const defaultTo = useMemo(() => toDateInput(today), [today]);

  const [strategies, setStrategies] = useState<StoredStrategy[]>([]);
  const [strategiesLoading, setStrategiesLoading] = useState(true);
  const [strategyId, setStrategyId] = useState(
    () => initialStrategyId || "",
  );
  const [strategyPickerQuery, setStrategyPickerQuery] = useState("");
  const [strategyPickerFamily, setStrategyPickerFamily] = useState<
    "all" | "combo" | "pattern" | "general" | "research" | "registered"
  >("all");
  const [symbol, setSymbol] = useState(() => initialSymbol);
  const [symbolQuery, setSymbolQuery] = useState("");
  const [providerSymbols, setProviderSymbols] = useState<string[]>(() =>
    configuredBacktestSymbols(),
  );
  const [symbolDataRange, setSymbolDataRange] =
    useState<AvailableCandleDateRange | null>(null);
  const [savedRunSymbolFilter, setSavedRunSymbolFilter] = useState<
    "current" | "all"
  >("current");
  const [fromDate, setFromDate] = useState(
    () => sessionBoot?.fromDate || defaultFrom,
  );
  const [toDate, setToDate] = useState(() => sessionBoot?.toDate || defaultTo);
  const [exactRange, setExactRange] = useState<{ from: string; to: string } | null>(() => {
    const from = searchParams.get("fromOpenTime");
    const to = searchParams.get("toOpenTime");
    return from !== null || to !== null
      ? { from: utcInputFromQuery(from), to: utcInputFromQuery(to) }
      : null;
  });
  const [loading, setLoading] = useState(false);
  /** Run-card feedback (validation / loading / success / error). */
  const [runFeedback, setRunFeedback] = useState("");
  const [runStatus, setRunStatus] = useState<StatusBannerStatus>("idle");
  /** Paper / Live action feedback (separate from Run card). */
  const [actionMessage, setActionMessage] = useState("");
  const [actionStatus, setActionStatus] = useState<StatusBannerStatus>("idle");
  const [report, setReport] = useState<BacktestReport | null>(null);
  const [presetBusy, setPresetBusy] = useState(false);
  const [trades, setTrades] = useState<BacktestTrade[]>([]);
  const [equityCurve, setEquityCurve] = useState<number[]>([]);
  const [candles, setCandles] = useState<OhlcvCandle[]>([]);
  const [chartSamplingApplied, setChartSamplingApplied] = useState(false);
  const [processedCandleCount, setProcessedCandleCount] = useState(0);
  const [chartReproWarning, setChartReproWarning] = useState<string | null>(
    null,
  );
  const [chartSource, setChartSource] = useState<
    "persisted" | "legacy_remote_hydrate" | "live_run" | null
  >(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [expertMode, setExpertMode] = useState(false);
  const [paperSessionStrategyId, setPaperSessionStrategyId] = useState<
    string | null
  >(null);
  const [savedRuns, setSavedRuns] = useState<SavedBacktestResult[]>([]);
  const [backtestSnapshotStale, setBacktestSnapshotStale] = useState(false);
  const [historyQuery, setHistoryQuery] = useState("");
  const runOptions = useMemo(() => savedRuns.map((run) => ({
    id: run.id,
    label: formatSavedRunOptionLabel(run, savedRuns),
  })), [savedRuns]);
  const historyMatches = runOptions.filter(({ id, label }) =>
    `${id} ${label}`.toLowerCase().includes(historyQuery.trim().toLowerCase()),
  );
  const [selectedRunId, setSelectedRunId] = useState(
    () => initialRunId || "",
  );
  const chartHydrateRunIdRef = useRef<string | null>(null);
  const appliedInitialRunRef = useRef(false);
  const [costSummary, setCostSummary] = useState<string>(
    `백테스트 기본 가정 · 수수료 ${(DEFAULT_FEE_RATE * 100).toFixed(2)}% · 슬리피지 ${(DEFAULT_SLIPPAGE_RATE * 100).toFixed(2)}%`,
  );
  const [backtestFeeRate, setBacktestFeeRate] = useState(DEFAULT_FEE_RATE);
  const [backtestSlippageRate, setBacktestSlippageRate] = useState(
    DEFAULT_SLIPPAGE_RATE,
  );
  const [runInFlight, setRunInFlight] = useState(false);
  const [activeBacktestJobId, setActiveBacktestJobId] = useState<string | null>(null);
  const [backtestCancellationPending, setBacktestCancellationPending] = useState(false);
  const runLock = useRef(false);
  const pendingJobResumeRef = useRef(false);
  const activeJobAbortRef = useRef<AbortController | null>(null);
  const [activeNavSection, setActiveNavSection] = useState("overview");
  const [strategyManageOpen, setStrategyManageOpen] = useState(false);
  const [runErrorDetail, setRunErrorDetail] = useState<string | null>(null);
  const [runErrorCode, setRunErrorCode] = useState<string | null>(null);
  const [resultRefreshing, setResultRefreshing] = useState(false);
  const [runJustCompleted, setRunJustCompleted] = useState(false);
  const [networkError, setNetworkError] = useState(false);
  const [lastDeduped, setLastDeduped] = useState(false);
  const [hydrationState, setHydrationState] = useState<SavedRunHydrationState>(
    initialStrategyId ? "loading_strategy" : "idle",
  );
  const [hydrationError, setHydrationError] = useState<string | null>(null);
  const hydratedRunIdRef = useRef<string | null>(null);
  const hydrationSeqRef = useRef(0);
  const runsLoadSeqRef = useRef(0);
  const sessionUrlSyncedRef = useRef(false);

  // When URL lacks identity, project session snapshot back into the address bar
  // (does not re-execute Backtest).
  useEffect(() => {
    if (sessionUrlSyncedRef.current) return;
    if (urlStrategyId || urlRunId) {
      sessionUrlSyncedRef.current = true;
      return;
    }
    if (!sessionBoot?.strategyId && !sessionBoot?.runId) {
      sessionUrlSyncedRef.current = true;
      return;
    }
    sessionUrlSyncedRef.current = true;
    syncBacktestStrategyUrl(sessionBoot.strategyId ?? "", sessionBoot.symbol ?? null, {
      runId: sessionBoot.runId ?? null,
      tradeId: sessionBoot.tradeId ?? null,
      fromDate: sessionBoot.fromDate ?? null,
      toDate: sessionBoot.toDate ?? null,
      activeResultTab: sessionBoot.activeResultTab ?? null,
    });
  }, [urlStrategyId, urlRunId, sessionBoot]);

  const strategy = useMemo(
    () => strategies.find((s) => s.id === strategyId) ?? null,
    [strategies, strategyId],
  );

  const canonicalConfigResolution = useMemo(
    () =>
      resolveCanonicalBacktestConfig({
        strategy: strategy as StoredStrategyWithCanonicalProfile | null,
        symbol: symbol || "BTCUSDT",
        fromDate,
        toDate,
        feeRate: backtestFeeRate,
        slippageRate: backtestSlippageRate,
        canonicalProfile:
          (strategy as StoredStrategyWithCanonicalProfile | null)
            ?.canonicalBacktestProfile ?? null,
        urlStrategyHash,
      }),
    [strategy, symbol, fromDate, toDate, backtestFeeRate, backtestSlippageRate, urlStrategyHash],
  );

  const symbolCompat = useMemo(
    () =>
      resolveStrategySymbolCompatibility(
        strategy as StoredStrategyV1 | null,
        providerSymbols,
      ),
    [strategy, providerSymbols],
  );

  const selectableSymbols = useMemo(() => {
    const q = symbolQuery.trim().toUpperCase();
    if (!q) return symbolCompat.allowedSymbols;
    return symbolCompat.allowedSymbols.filter((s) => s.includes(q));
  }, [symbolCompat.allowedSymbols, symbolQuery]);

  const selectedRun = useMemo(
    () => savedRuns.find((r) => r.id === selectedRunId) ?? null,
    [savedRuns, selectedRunId],
  );

  const loadRuns = useCallback(
    async (id: string, sym: string, filter: "current" | "all" = "current", forceFresh = false) => {
      if (!id) {
        setSavedRuns([]);
        setHydrationState("idle");
        return;
      }
      const seq = ++runsLoadSeqRef.current;
      setHydrationState((prev) =>
        prev === "loading_strategy" || prev === "idle" ? "loading_runs" : prev,
      );
      let cacheHasMatchingRuns = false;
      try {
        const qs = new URLSearchParams({ strategyId: id });
        if (filter === "all") qs.set("allSymbols", "1");
        else if (sym) qs.set("symbol", sym);
        const url = `/api/rextora/backtest/run?${qs.toString()}`;
        const snapshot = userId
          ? readJsonCacheSnapshot<{ ok?: boolean; data?: SavedBacktestResult[] }>(url, userId, 120_000)
          : null;
        if (snapshot?.value.ok && Array.isArray(snapshot.value.data)) {
          cacheHasMatchingRuns = snapshot.value.data.some((run) => run.strategyId === id);
          setSavedRuns(snapshot.value.data);
          setBacktestSnapshotStale(!snapshot.fresh);
        } else {
          setSavedRuns((previous) => previous.filter((run) => run.strategyId === id));
        }
        if (forceFresh && userId) invalidateUserJsonCache(userId, url);
        const json = userId
          ? await fetchJsonCached<{ ok?: boolean; data?: SavedBacktestResult[] }>(url, {
              scope: userId, ttlMs: 2_000, force: forceFresh,
            })
          : await fetch(url, { cache: "no-store" }).then((res) => res.json());
        if (seq !== runsLoadSeqRef.current) return;
        if (!json.ok || !Array.isArray(json.data)) throw new Error("저장된 실행 목록 응답을 검증하지 못했습니다.");
        const list = json.data as SavedBacktestResult[];
        setSavedRuns(list);
        setBacktestSnapshotStale(false);
        if (
          !appliedInitialRunRef.current &&
          initialRunId &&
          list.some((r) => r.id === initialRunId)
        ) {
          appliedInitialRunRef.current = true;
          setSelectedRunId(initialRunId);
          setHydrationState((prev) =>
            prev === "loading_runs" ? "idle" : prev,
          );
        } else if (initialRunId && !list.some((r) => r.id === initialRunId)) {
          appliedInitialRunRef.current = true;
          setSelectedRunId(initialRunId);
          setHydrationState((prev) =>
            prev === "loading_runs" ? "idle" : prev,
          );
        } else {
          setHydrationState((prev) =>
            prev === "loading_runs" ? "idle" : prev,
          );
        }
      } catch {
        if (seq !== runsLoadSeqRef.current) return;
        setSavedRuns((previous) => previous.filter((run) => run.strategyId === id));
        setHydrationState((previous) => previous === "loading_runs" && cacheHasMatchingRuns ? "idle" : "error");
        setHydrationError(cacheHasMatchingRuns
          ? "저장된 결과를 표시하고 있습니다. 최신 이력 확인은 실패했습니다."
          : "저장된 실행 목록을 불러오지 못했습니다.");
      }
    },
    [initialRunId, userId],
  );

  const loadSymbolDataRange = useCallback(
    async (sym: string, timeframe: string) => {
      try {
        const res = await fetch(
          `/api/rextora/backtest/run?dataRange=1&symbol=${encodeURIComponent(sym)}&timeframe=${encodeURIComponent(timeframe)}`,
        );
        const json = await res.json();
        if (json.ok && json.data?.fromOpenTime != null) {
          setSymbolDataRange(json.data as AvailableCandleDateRange);
          return json.data as AvailableCandleDateRange;
        }
        setSymbolDataRange(null);
        return null;
      } catch {
        setSymbolDataRange(null);
        return null;
      }
    },
    [],
  );

  function clearResultState() {
    setSelectedRunId("");
    setReport(null);
    setTrades([]);
    setEquityCurve([]);
    setCandles([]);
    setChartSamplingApplied(false);
    setProcessedCandleCount(0);
    setChartReproWarning(null);
    setChartSource(null);
    setLastDeduped(false);
    chartHydrateRunIdRef.current = null;
    hydratedRunIdRef.current = null;
    setHydrationState("idle");
    setHydrationError(null);
  }

  function prepareNewBacktest() {
    clearResultState();
    setRunFeedback("");
    setRunStatus("idle");
    setRunErrorDetail(null);
    setRunErrorCode(null);
    setNetworkError(false);
    setRunJustCompleted(false);
    setResultRefreshing(false);
    setActiveNavSection("overview");
    syncBacktestStrategyUrl(strategyId, symbol, {
      clearRunId: true,
      clearTradeId: true,
      fromDate,
      toDate,
    });
    router.replace(
      `${window.location.pathname}${window.location.search}${window.location.hash}`,
      { scroll: false },
    );
  }

  useEffect(() => {
    const timer = setTimeout(() => {
      void Promise.all([
        fetchJsonCached<BacktestSettingsResponse>("/api/rextora/settings", {
          ttlMs: 0, scope: userId,
        }).catch(() => null),
        fetchJsonCached<ActivePaperSessionResponse>(
          "/api/rextora/paper/session?active=1",
          { ttlMs: 0, scope: userId },
        ).catch(() => null),
      ]).then(([settingsJson, sessionJson]) => {
        const uiExpert = Boolean(
          settingsJson?.data?.settings?.ui?.expertMode ??
            settingsJson?.data?.settings?.expertMode,
        );
        setExpertMode(uiExpert);
        const cost = settingsJson?.data?.settings?.cost;
        const effectiveFeeRate =
          typeof cost?.feeRate === "number"
            ? cost.feeRate
            : typeof cost?.takerFee === "number"
              ? cost.takerFee
              : DEFAULT_FEE_RATE;
        const effectiveSlippageRate =
          typeof cost?.slippageRate === "number"
            ? cost.slippageRate
            : DEFAULT_SLIPPAGE_RATE;
        setBacktestFeeRate(effectiveFeeRate);
        setBacktestSlippageRate(effectiveSlippageRate);
        setCostSummary(
          `백테스트 가정 · 수수료 ${(effectiveFeeRate * 100).toFixed(2)}% · 슬리피지 ${(effectiveSlippageRate * 100).toFixed(2)}%`,
        );
        const allowed =
          settingsJson?.data?.settings?.market?.allowedSymbols ??
          settingsJson?.data?.settings?.allowedSymbols;
        setProviderSymbols(configuredBacktestSymbols(allowed));
        const session = sessionJson?.data?.active;
        setPaperSessionStrategyId(
          session && session.status === "active"
            ? String(session.strategyId ?? "")
            : null,
        );
      });
    }, 0);
    return () => clearTimeout(timer);
  }, [userId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchJsonCached<{ data?: StoredStrategy[] }>("/api/rextora/strategies", {
        ttlMs: 2_000, scope: userId,
      })
        .then((j) => {
          const list = (j.data ?? []) as StoredStrategy[];
          setStrategies(list);
          setStrategiesLoading(false);
          // Priority: URL → React state → localStorage → fallback
          setStrategyId((prev) => {
            if (initialStrategyId) {
              if (list.some((s) => s.id === initialStrategyId)) {
                setHydrationState(initialRunId ? "loading_runs" : "idle");
                return initialStrategyId;
              }
              setHydrationState("missing_strategy");
              setHydrationError("요청한 전략을 현재 목록에서 찾을 수 없습니다.");
              // Honor explicit URL identity; never silently fall back to a different strategy.
              return initialStrategyId;
            }
            // An explicit run-only URL is an identity request. Do not replace
            // it with a stale session/localStorage strategy before hydrating
            // the owner-checked saved run and deriving its strategy identity.
            if (urlRunId) {
              setHydrationState("loading_run");
              return prev;
            }
            if (prev && list.some((s) => s.id === prev)) {
              return prev;
            }
            try {
              const last = window.localStorage.getItem(
                "rextora.lastBacktestStrategyId",
              );
              if (last && list.some((s) => s.id === last)) {
                return last;
              }
            } catch {
              /* ignore */
            }
            const paper = list.find((s) => s.paperActive);
            if (paper) {
              return paper.id;
            }
            const withBt = list.find((s) => s.lastBacktest);
            if (withBt) {
              return withBt.id;
            }
            return "";
          });
        })
        .catch(() => {
          setStrategiesLoading(false);
          setRunFeedback("전략 목록을 불러오지 못했습니다.");
          setRunStatus("error");
          setHydrationState("error");
          setHydrationError("전략 목록을 불러오지 못했습니다.");
        });
    }, 0);
    return () => clearTimeout(timer);
  }, [initialStrategyId, initialRunId, urlRunId, userId]);

  useEffect(() => {
    if (!strategyId || !strategy) return;
    try {
      window.localStorage.setItem("rextora.lastBacktestStrategyId", strategyId);
    } catch {
      /* ignore */
    }
  }, [strategyId, strategy]);

  useEffect(() => {
    if (!strategyId || !strategy) return;
    if (!symbol || (!initialRunId && symbolCompat.selectorDisabled && symbol !== symbolCompat.defaultSymbol)) {
      const timer = window.setTimeout(() => setSymbol(symbolCompat.defaultSymbol), 0);
      return () => clearTimeout(timer);
    }
    syncBacktestStrategyUrl(strategyId, symbol, {
      clearRunId: !initialRunId,
      clearTradeId: !initialTradeId,
    });
    const tf =
      strategy?.timeframe && strategy.timeframe !== "unknown"
        ? strategy.timeframe
        : "15m";
    const timer = window.setTimeout(() => {
      void loadRuns(strategyId, symbol, savedRunSymbolFilter);
      void loadSymbolDataRange(symbol, tf);
    }, 0);
    return () => clearTimeout(timer);
  }, [
    strategyId,
    strategy,
    initialRunId,
    initialTradeId,
    symbol,
    symbolCompat.selectorDisabled,
    symbolCompat.defaultSymbol,
    savedRunSymbolFilter,
    strategy?.timeframe,
    loadRuns,
    loadSymbolDataRange,
  ]);

  function selectStrategy(nextId: string) {
    setStrategyId(nextId);
    clearResultState();
    syncBacktestStrategyUrl(nextId, symbol, {
      clearRunId: true,
      clearTradeId: true,
    });
    setRunFeedback("");
    setRunStatus("idle");
    setSymbolQuery("");
    const compat = resolveStrategySymbolCompatibility(
      (strategies.find((s) => s.id === nextId) as StoredStrategyV1) ?? null,
      providerSymbols,
    );
    setSymbol((prev) =>
      compat.allowedSymbols.includes(prev) ? prev : compat.defaultSymbol,
    );
  }

  function selectSymbol(nextSymbol: string) {
    const next = nextSymbol.trim().toUpperCase();
    if (!next || next === symbol) return;
    if (!symbolCompat.allowedSymbols.includes(next)) {
      setRunFeedback(
        symbolCompat.reasonKo ??
          `${next}은(는) 이 전략에서 사용할 수 없습니다.`,
      );
      setRunStatus("error");
      return;
    }
    setSymbol(next);
    setSymbolQuery("");
    clearResultState();
    setRunFeedback(`심볼 변경: ${next}`);
    setRunStatus("info");
    syncBacktestStrategyUrl(strategyId, next, { clearRunId: true });
  }

  async function applyPeriodPreset(days: number | null) {
    setExactRange(null);
    const tf =
      strategy?.timeframe && strategy.timeframe !== "unknown"
        ? strategy.timeframe
        : "15m";
    let bounds = symbolDataRange;
    if (!bounds || bounds.symbol !== symbol) {
      bounds = await loadSymbolDataRange(symbol, tf);
    }
    if (days != null) {
      const range = computeDayPresetRange(days, undefined, bounds);
      setFromDate(range.fromDate);
      setToDate(range.toDate);
      setRunFeedback(
        `기간 프리셋 적용 (${symbol}): ${range.fromDate} → ${range.toDate}`,
      );
      setRunStatus("info");
      return;
    }
    setPresetBusy(true);
    setRunFeedback("전체 기간 조회 중…");
    setRunStatus("loading");
    try {
      const range =
        bounds ??
        (await loadSymbolDataRange(symbol, tf));
      if (!range?.fromDate || !range?.toDate) {
        setRunFeedback("전체 기간을 불러오지 못했습니다.");
        setRunStatus("error");
        return;
      }
      setFromDate(String(range.fromDate));
      setToDate(String(range.toDate));
      setRunFeedback(
        `전체 기간 적용 (${symbol}): ${range.fromDate} → ${range.toDate}`,
      );
      setRunStatus("info");
    } catch (error) {
      setRunFeedback(
        error instanceof Error
          ? error.message
          : "전체 기간을 불러오지 못했습니다.",
      );
      setRunStatus("error");
    } finally {
      setPresetBusy(false);
    }
  }

  async function hydrateChartForSavedRun(runId: string) {
    chartHydrateRunIdRef.current = runId;
    try {
      const res = await fetch(
        `/api/rextora/backtest/run?runId=${encodeURIComponent(runId)}&hydrateChart=1`,
      );
      const json = await res.json();
      if (chartHydrateRunIdRef.current !== runId) return;
      if (!json.data) return;
      const nextCandles = (json.data.chartCandles ?? []) as OhlcvCandle[];
      const nextEquity = (json.data.equityCurve ?? []) as number[];
      if (Array.isArray(nextCandles) && nextCandles.length > 0) {
        setCandles(nextCandles);
      }
      if (Array.isArray(nextEquity) && nextEquity.length > 0) {
        setEquityCurve(nextEquity);
      }
      setChartSamplingApplied(Boolean(json.data.chartSamplingApplied));
      setProcessedCandleCount(
        Number(json.data.processedCandleCount) || nextCandles.length || 0,
      );
      const source =
        json.data.chartSource === "persisted"
          ? ("persisted" as const)
          : ("legacy_remote_hydrate" as const);
      setChartSource(source);
      setChartReproWarning(
        typeof json.data.reproducibilityWarningKo === "string"
          ? json.data.reproducibilityWarningKo
          : source === "legacy_remote_hydrate"
            ? "이 실행에는 저장된 차트 증거가 없어 원격 데이터로 복원했습니다. 캔들·자산곡선이 당시와 완전히 같지 않을 수 있습니다."
            : null,
      );
    } catch {
      setChartReproWarning(
        "차트 데이터를 불러오지 못했습니다. 보고서·거래 목록은 저장된 실행 기준입니다.",
      );
    }
  }

  function applySavedRun(run: SavedBacktestResult) {
    const resolvedStrategyId = run.strategyId || strategyId;
    if (resolvedStrategyId && resolvedStrategyId !== strategyId) {
      setStrategyId(resolvedStrategyId);
    }
    const runSymbol = (
      run.report.symbol ??
      run.config.symbols?.[0] ??
      symbol
    ).toUpperCase();
    if (runSymbol && runSymbol !== symbol) {
      setSymbol(runSymbol);
    }
    setSelectedRunId(run.id);
    setRunJustCompleted(false);
    setReport(run.report);
    setTrades(run.trades ?? []);
    setEquityCurve([]);
    setCandles([]);
    setChartSamplingApplied(false);
    setProcessedCandleCount(run.report.processedCandleCount ?? 0);
    setChartReproWarning(null);
    setChartSource(null);
    if (run.config.fromOpenTime) {
      setFromDate(toDateInput(new Date(run.config.fromOpenTime)));
    }
    if (run.config.toOpenTime) {
      setToDate(toDateInput(new Date(run.config.toOpenTime)));
    }
    if (isValidBacktestTimestamp(run.config.fromOpenTime) && isValidBacktestTimestamp(run.config.toOpenTime)) {
      setExactRange({ from: utcInputFromTimestamp(run.config.fromOpenTime), to: utcInputFromTimestamp(run.config.toOpenTime) });
    } else {
      setExactRange(null);
    }
    setRunFeedback(
      `저장된 백테스트를 불러왔습니다 · ${runSymbol} · ${run.report.fromDate ?? "?"} → ${run.report.toDate ?? "?"}`,
    );
    setRunStatus("info");
    syncBacktestStrategyUrl(resolvedStrategyId, runSymbol, { runId: run.id });
    hydratedRunIdRef.current = run.id;
    setHydrationState("loaded");
    void hydrateChartForSavedRun(run.id);
  }

  async function fetchAndApplyRunById(
    runId: string,
    expectedStrategyId?: string | null,
  ): Promise<SavedBacktestResult | null> {
    const seq = ++hydrationSeqRef.current;
    setHydrationState("loading_run");
    setHydrationError(null);
    try {
      const url = `/api/rextora/backtest/run?runId=${encodeURIComponent(runId)}`;
      const cached = userId
        ? readJsonCacheSnapshot<{ ok?: boolean; data?: SavedBacktestResult }>(url, userId, 120_000)
        : null;
      const cachedRun = cached?.value.ok ? cached.value.data : undefined;
      const cachedFresh = cached?.fresh === true;
      if (cachedRun && (!expectedStrategyId || !cachedRun.strategyId || cachedRun.strategyId === expectedStrategyId)) {
        setBacktestSnapshotStale(!cachedFresh);
        setSavedRuns((previous) => previous.some((run) => run.id === cachedRun.id)
          ? previous
          : [cachedRun, ...previous]);
        applySavedRun(cachedRun);
        if (cachedFresh) return cachedRun;
      }
      const json = userId
        ? await fetchJsonCached<{ ok?: boolean; data?: SavedBacktestResult; error?: string }>(url, {
            scope: userId, ttlMs: 5_000,
          })
        : await fetch(url, { cache: "no-store" }).then((res) => res.json());
      if (seq !== hydrationSeqRef.current) return null;
      if (!json.ok || !json.data) {
        setHydrationState("missing_run");
        setHydrationError(
          json.error ?? "요청한 저장 실행을 찾을 수 없습니다.",
        );
        return null;
      }
      const run = json.data as SavedBacktestResult;
      if (
        expectedStrategyId &&
        run.strategyId &&
        run.strategyId !== expectedStrategyId
      ) {
        setHydrationState("missing_run");
        setHydrationError(
          `실행 ${runId}은(는) 다른 전략(${run.strategyId})에 속합니다.`,
        );
        return null;
      }
      setSavedRuns((prev) =>
        prev.some((r) => r.id === run.id) ? prev : [run, ...prev],
      );
      setBacktestSnapshotStale(false);
      applySavedRun(run);
      return run;
    } catch (error) {
      if (seq !== hydrationSeqRef.current) return null;
      setHydrationState("error");
      setHydrationError(
        error instanceof Error
          ? error.message
          : "저장 실행을 불러오지 못했습니다.",
      );
      return null;
    }
  }

  const runOnlyHydrationStartedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!urlRunId || urlStrategyId || runOnlyHydrationStartedRef.current === urlRunId) return;
    runOnlyHydrationStartedRef.current = urlRunId;
    void fetchAndApplyRunById(urlRunId);
    // The request is intentionally one-shot for this explicit URL identity;
    // changing ordinary workbench state must not issue duplicate detail reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlRunId, urlStrategyId]);

  useEffect(() => {
    if (!selectedRunId) return;
    if (hydratedRunIdRef.current === selectedRunId && report) return;
    const run = savedRuns.find((r) => r.id === selectedRunId);
    if (run) {
      const timer = window.setTimeout(() => {
        applySavedRun(run);
      }, 0);
      return () => clearTimeout(timer);
    }
    if (
      initialRunId &&
      selectedRunId === initialRunId &&
      strategyId &&
      hydrationState !== "loading_run"
    ) {
      const timer = window.setTimeout(() => {
        void fetchAndApplyRunById(selectedRunId, strategyId);
      }, 0);
      return () => clearTimeout(timer);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- hydrate when run selection settles
  }, [selectedRunId, savedRuns, strategyId, initialRunId, report, hydrationState]);

  async function processPendingBacktestJob(initialHandle: BacktestJobHandle) {
    if (runLock.current) return;
    runLock.current = true;
    setRunInFlight(true);
    setLoading(true);
    setResultRefreshing(true);
    setNetworkError(false);
    setRunErrorCode(null);
    setRunErrorDetail(null);
    setBacktestCancellationPending(false);
    const controller = new AbortController();
    activeJobAbortRef.current = controller;
    let handle = initialHandle;
    setRunFeedback(handle.jobId ? "백테스트 작업 상태를 확인하고 있습니다." : "백테스트 작업을 등록하고 있습니다.");
    setRunStatus("loading");

    try {
      let jobId = handle.jobId;
      let terminalStatus = null as Awaited<ReturnType<typeof getBacktestJobStatus>> | null;
      if (jobId) {
        const current = await getBacktestJobStatus(jobId);
        if (current.status === "completed" || current.status === "failed" || current.status === "cancelled" ||
            (current.status === "interrupted" && current.attemptCount >= 3)) {
          terminalStatus = current;
        } else if (current.status === "cancel_requested" || current.status === "finalizing") {
          // Do not resubmit a cancellation or a job whose save boundary is closed.
          setActiveBacktestJobId(current.status === "cancel_requested" ? jobId : null);
        } else {
          // Same owner-scoped key reattaches to queued/running work and safely
          // claims it only if the prior process is verifiably gone.
          jobId = await submitOrResumeBacktestJob(handle);
        }
      } else {
        jobId = await submitOrResumeBacktestJob(handle);
      }

      handle = { ...handle, jobId, savedAt: Date.now() };
      setActiveBacktestJobId(jobId);
      writePendingBacktestJob(handle);
      const status = terminalStatus ?? await waitForBacktestJob(handle, jobId!, {
        signal: controller.signal,
        onStatus: (current) => {
          if (current.status === "queued") setRunFeedback("백테스트가 대기 중입니다.");
          else if (current.status === "interrupted") setRunFeedback("중단된 백테스트를 복구하고 있습니다.");
          else if (current.status === "running") setRunFeedback(`백테스트 실행 중입니다 · 실행 시도 ${current.attemptCount}`);
          else if (current.status === "cancel_requested") {
            setBacktestCancellationPending(true);
            setRunFeedback("백테스트 취소를 처리하고 있습니다. 저장 결과는 생성되지 않습니다.");
          } else if (current.status === "finalizing") {
            setActiveBacktestJobId(null);
            setBacktestCancellationPending(false);
            setRunFeedback("결과 저장을 확정하고 있습니다. 이 단계에서는 취소할 수 없습니다.");
          }
        },
      });

      if (status.status === "cancelled") {
        clearPendingBacktestJob();
        setActiveBacktestJobId(null);
        setBacktestCancellationPending(false);
        setRunFeedback("백테스트가 취소되었습니다. 저장 결과는 생성되지 않았습니다.");
        setRunStatus("info");
        return;
      }
      if (status.status === "failed") {
        clearPendingBacktestJob();
        setRunFeedback("백테스트를 완료하지 못했습니다. 실행 상태와 오류 코드를 확인해 주세요.");
        setRunStatus("error");
        setRunErrorCode(status.errorCode ?? "BACKTEST_EXECUTION_FAILED");
        setRunErrorDetail("저장된 백테스트 작업이 실패 상태로 종료됐습니다. 새 실행 전에 입력과 데이터 범위를 확인하세요.");
        return;
      }
      if (!status.savedRunId) {
        throw Object.assign(new Error("완료된 백테스트에 저장 결과 ID가 없습니다."), { code: "BACKTEST_RESULT_EVIDENCE_MISSING" });
      }

      if (strategyId === handle.request.strategyId) {
        const run = await fetchAndApplyRunById(status.savedRunId, handle.request.strategyId);
        if (!run) {
          throw Object.assign(new Error("완료된 백테스트 결과를 다시 불러오지 못했습니다."), { code: "BACKTEST_RESULT_RELOAD_FAILED" });
        }
        await loadRuns(handle.request.strategyId, handle.request.symbols[0] ?? symbol, savedRunSymbolFilter, true);
        setRunJustCompleted(true);
        setLastDeduped(Boolean(run.deduplicatedResult));
        setRunFeedback("백테스트가 완료되고 저장되었습니다.");
        setRunStatus("success");
      } else {
        setRunFeedback(`이전 백테스트가 완료되어 저장됐습니다 · 실행 ID ${status.savedRunId}`);
        setRunStatus("info");
      }
      clearPendingBacktestJob();
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      const code = error instanceof Error && "code" in error ? String(error.code) : null;
      const httpStatus = error instanceof Error && "status" in error ? Number(error.status) : null;
      if (code === "BACKTEST_JOB_NOT_FOUND") {
        clearPendingBacktestJob();
        setNetworkError(false);
        setRunFeedback("이 브라우저에 저장된 백테스트 작업을 찾을 수 없습니다. 새 실행을 시작할 수 있습니다.");
        setRunStatus("error");
        setRunErrorCode(code);
        setRunErrorDetail(null);
        return;
      }
      if (!initialHandle.jobId && httpStatus != null && httpStatus >= 400 && httpStatus < 500) {
        clearPendingBacktestJob();
        setNetworkError(false);
        setRunFeedback("백테스트 요청을 검증하지 못했습니다. 입력과 권한을 확인한 뒤 다시 시도해 주세요.");
        setRunStatus("error");
        setRunErrorCode(code);
        setRunErrorDetail(error instanceof Error ? error.message : null);
        return;
      }
      setNetworkError(true);
      setRunFeedback(
        code === "BACKTEST_JOB_WAIT_TIMEOUT"
          ? "백테스트는 계속 실행 중일 수 있습니다. 이 화면을 다시 열면 저장된 작업에 재연결됩니다."
          : "백테스트 상태 연결이 끊겼습니다. 같은 실행 키로 재연결할 수 있도록 요청을 보존했습니다.",
      );
      setRunStatus("error");
      setRunErrorCode(code);
      setRunErrorDetail(error instanceof Error ? error.message : "백테스트 상태를 확인하지 못했습니다.");
    } finally {
      const ownsRunLock = activeJobAbortRef.current === controller;
      if (!controller.signal.aborted && ownsRunLock) {
        setLoading(false);
        setRunInFlight(false);
        setResultRefreshing(false);
      }
      if (ownsRunLock) {
        runLock.current = false;
        activeJobAbortRef.current = null;
        setActiveBacktestJobId(null);
        setBacktestCancellationPending(false);
      }
    }
  }

  async function cancelActiveBacktestJob() {
    if (!activeBacktestJobId || backtestCancellationPending) return;
    setBacktestCancellationPending(true);
    try {
      const receipt = await requestBacktestJobCancellation(activeBacktestJobId);
      setRunFeedback(receipt.status === "cancelled"
        ? "백테스트가 취소되었습니다. 저장 결과는 생성되지 않았습니다."
        : "백테스트 취소를 처리하고 있습니다. 저장 결과는 생성되지 않습니다.");
      if (receipt.status === "cancelled") {
        clearPendingBacktestJob();
        setRunStatus("info");
      }
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : null;
      if (code === "CANCELLATION_TOO_LATE") {
        setActiveBacktestJobId(null);
        setBacktestCancellationPending(false);
        setRunFeedback("결과 저장을 확정 중이어서 취소할 수 없습니다. 완료 상태를 확인하고 있습니다.");
      } else {
        setBacktestCancellationPending(false);
        setRunFeedback("백테스트 취소 요청을 확인하지 못했습니다. 저장된 작업 상태를 다시 확인해 주세요.");
      }
      setRunStatus("info");
    }
  }

  useEffect(() => {
    const pending = readPendingBacktestJob();
    if (!pending || pendingJobResumeRef.current) return;
    pendingJobResumeRef.current = true;
    void processPendingBacktestJob(pending);
    return () => {
      activeJobAbortRef.current?.abort();
      runLock.current = false;
      pendingJobResumeRef.current = false;
    };
    // Resume the tab's exact persisted request once; the server owns job status.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [userId]);

  useEffect(() => () => activeJobAbortRef.current?.abort(), []);

  async function runUserBacktest() {
    const pending = readPendingBacktestJob();
    if (pending) {
      await processPendingBacktestJob(pending);
      return;
    }
    setRunFeedback("백테스트를 준비하고 있습니다.");
    setRunStatus("loading");
    setRunErrorDetail(null);
    setRunErrorCode(null);
    setNetworkError(false);
    setLastDeduped(false);
    if (!strategyId || !strategy) {
      setRunFeedback("전략을 선택하세요.");
      setRunStatus("error");
      return;
    }
    if (unresolvedStrategyOwner) {
      setRunFeedback("소유자 정보가 확인되지 않은 기존 전략은 실행할 수 없습니다.");
      setRunStatus("error");
      return;
    }
    if (runLock.current || runInFlight) {
      setRunFeedback("이미 백테스트가 실행 중입니다.");
      setRunStatus("error");
      return;
    }
    const timeframe =
      strategy.timeframe && strategy.timeframe !== "unknown"
        ? strategy.timeframe
        : "15m";
    const latestCandleOpenTime =
      symbolDataRange?.symbol === symbol && symbolDataRange.timeframe === timeframe
        ? symbolDataRange.toOpenTime
        : undefined;
    const validated = exactRange
      ? validateExactBacktestRange(parseBacktestUtcTimestamp(exactRange.from), parseBacktestUtcTimestamp(exactRange.to))
      : validateBacktestCalendarRange(fromDate, toDate, Date.now(), latestCandleOpenTime);
    if (!validated.ok) {
      setRunFeedback("백테스트 실행에 실패했습니다.");
      setRunStatus("error");
      setRunErrorDetail(validated.error);
      setRunErrorCode(validated.code);
      return;
    }

    if (!canonicalConfigResolution.ok) {
      setRunFeedback("정본 백테스트 실행 설정을 확인할 수 없어 실행을 차단했습니다.");
      setRunStatus("error");
      setRunErrorCode(canonicalConfigResolution.code);
      setRunErrorDetail(canonicalConfigResolution.errors.join(" · "));
      return;
    }

    try {
      const request: BacktestJobRequest = {
        ...buildBacktestJobRequestFromCanonicalConfig({
          config: canonicalConfigResolution.config,
          fromOpenTime: validated.fromOpenTime,
          toOpenTime: validated.toOpenTime,
          idempotencyKey: createBacktestIdempotencyKey(),
        }),
        // Immutable version binding: preserve handoff strategyHash when provided so the
        // server refuses silent execution if the strategy changed after handoff.
        strategyHash: urlStrategyHash || (strategy.strategyHash ?? strategy.paramsHash ?? ""),
        symbols: [symbol],
        save: true,
        asyncJob: true,
      };
      const handle: BacktestJobHandle = {
        version: 1,
        jobId: null,
        idempotencyKey: request.idempotencyKey,
        request,
        savedAt: Date.now(),
      };
      if (!writePendingBacktestJob(handle)) {
        setRunFeedback("이 브라우저에서 실행 복구 정보를 저장할 수 없어 백테스트를 시작하지 않았습니다.");
        setRunStatus("error");
        setRunErrorCode("BACKTEST_RECOVERY_STORAGE_UNAVAILABLE");
        return;
      }
      await processPendingBacktestJob(handle);
    } catch (error) {
      setRunFeedback("백테스트 실행에 실패했습니다.");
      setRunStatus("error");
      setNetworkError(true);
      setRunErrorDetail(
        error instanceof Error ? error.message : "알 수 없는 오류",
      );
    }
  }

  async function registerPaper() {
    if (!strategyId) {
      setActionMessage("모의매매에 적용할 전략을 선택하세요.");
      setActionStatus("error");
      return;
    }
    if (report) {
      const gate = evaluateBacktestEligibility(
        eligibilityInputFromReport(report, selectedRun?.status ?? "completed"),
      );
      if (
        eligibilityBlocksPaperLive(gate) &&
        !conditionBuilderPaperModelOnlyBlock(selectedStrategyExecutionType, gate)
      ) {
        setActionMessage(gate.verdictLabel);
        setActionStatus("error");
        return;
      }
    }
    setActionBusy(true);
    setActionMessage("모의매매 준비 중…");
    setActionStatus("loading");
    try {
      const prepareIdentity = `strategy:${strategyId}:hash:${strategy?.strategyHash ?? strategy?.paramsHash ?? "unknown"}:run:${selectedRunId || "latest"}:symbol:${report?.symbol ?? symbol}`;
      const idempotencyKey = paperPrepareIdempotencyKey(prepareIdentity);
      const res = await fetch("/api/rextora/strategies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply_paper",
          id: strategyId,
          idempotencyKey,
          backtestRunId: selectedRunId,
          backtestResultId: selectedRunId,
          symbol:
            report?.symbol ??
            selectedRun?.report.symbol ??
            symbol,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        clearPaperPrepareIdempotencyKey(prepareIdentity);
        const active = json.data?.session;
        if (active?.strategyId) {
          setPaperSessionStrategyId(String(active.strategyId));
        } else {
          setPaperSessionStrategyId(strategyId);
        }
      }
      if (json.ok) {
        const listRes = await fetch("/api/rextora/strategies").then((r) =>
          r.json(),
        );
        if (Array.isArray(listRes.data)) {
          setStrategies(listRes.data as StoredStrategy[]);
        }
      }
      setActionMessage(
        json.ok
          ? `모의매매 승인 대기 · ${strategy?.displayAlias || strategy?.displayName || strategy?.name || "선택 전략"} · ${report?.symbol ?? symbol}`
          : (json.error ?? "모의매매 준비 실패"),
      );
      setActionStatus(json.ok ? "success" : "error");
    } finally {
      setActionBusy(false);
    }
  }

  async function registerLiveCandidate() {
    if (!strategyId) return;
    if (report) {
      const gate = evaluateBacktestEligibility(
        eligibilityInputFromReport(report, selectedRun?.status ?? "completed"),
      );
      if (eligibilityBlocksPaperLive(gate)) {
        setActionMessage(gate.verdictLabel);
        setActionStatus("error");
        return;
      }
    }
    setActionBusy(true);
    setActionMessage("실전 단계 준비 중…");
    setActionStatus("loading");
    try {
      const res = await fetch("/api/rextora/strategies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "mark_live_candidate", id: strategyId }),
      });
      const json = await res.json();
      setActionMessage(
        json.ok
          ? `실전 단계 준비 완료 · ${strategy?.displayAlias || strategy?.displayName || strategy?.name || "선택 전략"} · ${report?.symbol ?? symbol}`
          : (json.error ?? "실전 단계 준비 실패"),
      );
      setActionStatus(json.ok ? "success" : "error");
    } finally {
      setActionBusy(false);
    }
  }

  const paperRegistered = Boolean(strategy?.paperActive);
  const paperSessionForStrategy =
    Boolean(strategyId) && paperSessionStrategyId === strategyId;
  const liveCandidate = Boolean(strategy?.liveActive || strategy?.liveEligible);

  const costRatios = useMemo(() => {
    if (!report?.costs) return null;
    return computeCostRatios({
      grossPnLBeforeCosts: report.costs.grossPnLBeforeCosts ?? 0,
      netPnLAfterCosts: report.costs.netPnLAfterCosts ?? 0,
      totalCostUsdt: report.costs.totalCostUsdt ?? 0,
      feeCostUsdt: report.costs.feeCostUsdt ?? 0,
      slippageCostUsdt: report.costs.slippageCostUsdt ?? 0,
    });
  }, [report]);

  const eligibility = useMemo(() => {
    if (!report) return null;
    return evaluateBacktestEligibility(
      eligibilityInputFromReport(report, selectedRun?.status ?? "completed"),
    );
  }, [report, selectedRun]);

  const selectedStrategyExecutionType =
    (strategy as StoredStrategyV1 | null)?.strategyType ??
    (strategy as StoredStrategyV1 | null)?.definition?.strategyType ??
    ((strategy as StoredStrategyV1 | null)?.definition?.eventSequence
      ? "condition_builder"
      : null) ??
    "safe_params";

  const unresolvedStrategyOwner = Boolean(
    strategy && strategy.locked !== true && !strategy.ownerUserId?.trim(),
  );

  const resolvedCostProfile = report
    ? formatCostAssumptionsDisclosure(report)
    : canonicalConfigResolution.ok
      ? [
          `수수료 ${formatDecimalRateAsPercentLabel(canonicalConfigResolution.config.feeRate)}`,
          `슬리피지 ${formatDecimalRateAsPercentLabel(canonicalConfigResolution.config.slippageRate)}`,
          canonicalConfigResolution.config.applySpread
            ? `스프레드 적용 ${formatDecimalRateAsPercentLabel(canonicalConfigResolution.config.spreadRate)}`
            : `스프레드 미적용 ${formatDecimalRateAsPercentLabel(canonicalConfigResolution.config.spreadRate)}`,
          canonicalConfigResolution.config.applyFunding
            ? `펀딩 적용 ${formatDecimalRateAsPercentLabel(canonicalConfigResolution.config.fundingRate)}`
            : `펀딩 미적용 ${formatDecimalRateAsPercentLabel(canonicalConfigResolution.config.fundingRate)}`,
          `비용 가드 k=${canonicalConfigResolution.config.costGuardK}`,
        ].join(" · ")
      : costSummary;
  const customerCostProfile = customerCostSummary(report, costSummary);
  const eligibilityCostRatio = report
    ? resolveEligibilityCostRatio(
        eligibilityInputFromReport(report, selectedRun?.status ?? "completed"),
      )
    : costRatios?.totalCostPctOfGrossProfit ?? null;

  const paperModelOnlyBlock = conditionBuilderPaperModelOnlyBlock(
    selectedStrategyExecutionType,
    eligibility,
  );
  const paperHandoffBlocked = eligibility
    ? eligibilityBlocksPaperLive(eligibility) && !paperModelOnlyBlock
    : false;
  const liveHandoffBlocked = eligibility
    ? eligibilityBlocksPaperLive(eligibility)
    : false;
  const mddExceededReason =
    eligibility?.reasons.find((r) => r.code === "maximum_drawdown_exceeded") ??
    null;
  const primaryBlockReason =
    mddExceededReason ?? eligibility?.reasons[0] ?? null;
  const sampleTradeCount =
    typeof report?.tradeCount === "number" && Number.isFinite(report.tradeCount)
      ? report.tradeCount
      : null;
  const sampleMetricValue =
    sampleTradeCount == null
      ? "확인 불가"
      : eligibility?.sampleAdequate
        ? `충분 · ${sampleTradeCount}건`
        : `부족 · ${sampleTradeCount}/${SAMPLE_MIN_TRADES}건`;
  // Always derive MDD % from actual drawdown — never from primary observedValue
  // (e.g. trade count would become "1500%" if multiplied by 100).
  const observedMddPct =
    report?.mdd != null
      ? Math.abs(report.mdd * 100).toFixed(2)
      : mddExceededReason?.observedValue != null
        ? Math.abs(mddExceededReason.observedValue * 100).toFixed(2)
        : null;
  const requiredMddPct =
    eligibility?.maxAllowedMddAbs != null
      ? (eligibility.maxAllowedMddAbs * 100).toFixed(2)
      : "20.00";
  const paperBlockCode = paperHandoffBlocked
    ? (primaryBlockReason?.code ?? "backtest_incomplete")
    : null;
  const liveBlockCode = liveHandoffBlocked
    ? (primaryBlockReason?.code ?? "backtest_incomplete")
    : !paperRegistered && !paperSessionForStrategy
      ? "paper_required"
      : null;
  const paperBlockedReason = paperBlockCode
    ? (primaryBlockReason?.labelKo ??
      eligibility?.verdictLabel ??
      "백테스트 자격 미충족")
    : null;
  const liveBlockedReason = liveBlockCode
    ? liveBlockCode === "paper_required"
      ? "먼저 모의매매를 진행하고 결과를 확인하세요."
      : (primaryBlockReason?.labelKo ??
        eligibility?.verdictLabel ??
        "백테스트 자격 미충족")
    : null;
  const sharedPromotionBlock =
    Boolean(paperBlockCode) &&
    Boolean(liveBlockCode) &&
    paperBlockCode === liveBlockCode;

  const workbenchSections = [
    { id: "overview", label: "개요" },
    { id: "price", label: "차트" },
    { id: "trades", label: "거래" },
    { id: "equity", label: "성과·위험" },
    { id: "validation", label: "검증" },
  ] as const;
  const additionalWorkbenchSections = [
    { id: "monthly", label: "월별 성과" },
    { id: "cost", label: "비용 분석" },
    { id: "timeline", label: "타임라인" },
    { id: "advanced", label: "상세 분석" },
    ...((expertMode || expertQuery) ? [{ id: "technical", label: "기술 정보" }] : []),
    { id: "expert", label: "전문가" },
  ] as const;

  /**
   * Workspace tabs are click-owned exclusive panels.
   * Scrolling MUST NOT mutate the selected tab (operator defect: 상세 분석 ↔ 검증 oscillation).
   */
  const selectWorkbenchSection = (id: string) => {
    setActiveNavSection(id);
    window.requestAnimationFrame(() => {
      const el = document.getElementById(`bt-${id}`);
      if (!el) return;
      el.setAttribute("data-force-expand", "1");
      el.dispatchEvent(new CustomEvent("bt-force-expand", { bubbles: true }));
      // Keep sticky nav in view; do not scroll-spy other sections.
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  };

  const costBurdenPct =
    eligibilityCostRatio != null
      ? (eligibilityCostRatio * 100).toFixed(1)
      : null;
  const costBurdenCritical =
    eligibilityCostRatio != null && eligibilityCostRatio >= 0.5;
  const analysisSectionIds = [
    "price",
    "trades",
    "monthly",
    "cost",
    "equity",
    "timeline",
    "advanced",
    "validation",
  ] as const;
  const analysisSection = analysisSectionIds.includes(
    activeNavSection as (typeof analysisSectionIds)[number],
  )
    ? (activeNavSection as (typeof analysisSectionIds)[number])
    : activeNavSection === "overview" ||
        activeNavSection === "technical" ||
        activeNavSection === "expert"
      ? activeNavSection
      : "price";

  const operatorFailure = runErrorCode
    ? backtestOperatorFailurePresentation(runErrorCode, runErrorDetail)
    : null;
  const operatorResultContext = backtestOperatorResolveResultContext({
    selectedRunId,
    runJustCompleted,
    sourceType: selectedRun?.sourceType,
  });
  const operatorUsable = backtestOperatorUsableLabel({
    eligible: eligibility?.eligible ?? null,
    failureCode: runErrorCode,
    status: selectedRun?.status ?? (report ? "completed" : null),
  });
  const operatorPageState = backtestOperatorPageState({
    strategyId,
    missingStrategy: hydrationState === "missing_strategy",
    missingRun: hydrationState === "missing_run",
    running: loading || runInFlight,
    loading:
      hydrationState === "loading_strategy" ||
      hydrationState === "loading_run" ||
      hydrationState === "loading_runs",
    report,
    failureCode: runErrorCode,
    networkError,
    historicalSelected: operatorResultContext === "saved_historical" && Boolean(report),
    eligible: eligibility?.eligible ?? null,
  });
  const operatorStats = backtestOperatorDeriveTradeStats(trades, {
    tradeCount: report?.tradeCount,
    averageTrade: report?.averageTrade,
    profitFactor: report?.profitFactor,
    maxConsecutiveLosses: report?.maxConsecutiveLosses,
    feeBurdenUsdt: report?.costs?.feeCostUsdt,
    netPnl:
      typeof backtestOperatorNetPnl(report) === "number"
        ? (backtestOperatorNetPnl(report) as number)
        : null,
  });
  const operatorNetPnl = backtestOperatorNetPnl(report);
  const operatorNextAction = backtestOperatorNextAction({
    state: operatorPageState,
    recommendedNextActionKo: eligibility?.recommendedNextActionKo,
    failure: operatorFailure,
  });
  const operatorStrategyType = backtestOperatorStrategyTypeLabel({
    strategyId: strategy?.id ?? strategyId,
    locked: strategy?.locked,
    hasEventSequence: Boolean(
      (strategy as StoredStrategyV1 | null)?.definition?.eventSequence,
    ),
    patternCombination: (() => {
      const raw = (strategy as StoredStrategyV1 | null)?.definition?.metadata
        ?.patternCombination;
      return typeof raw === "string" ? raw : null;
    })(),
  });
  const chartIdentity = backtestOperatorChartIdentity({
    selectedRunId,
    strategyHash: report?.strategyHash,
    fromDate: report?.fromDate,
    toDate: report?.toDate,
    symbol: report?.symbol,
  });
  const compactStatus = backtestOperatorCompactStatusLabel({
    failure: Boolean(operatorFailure),
    eligible: eligibility?.eligible ?? null,
  });
  const historicalReview =
    operatorResultContext === "saved_historical" && Boolean(report);
  const showRunFeedback = !(
    historicalReview && runFeedback.startsWith("저장된 백테스트를 불러왔습니다")
  );
  const runStatusMessage = showRunFeedback
    ? runFeedback
    : loading || runInFlight
      ? "백테스트 실행 중입니다."
      : "";
  const showRunStatusBanner = Boolean(
    runStatusMessage ||
      (showRunFeedback && lastDeduped && runFeedback.includes("완료되고 저장")) ||
      runFeedback === COVERAGE_BLOCKER_TITLE_KO ||
      (runErrorDetail && runFeedback !== COVERAGE_BLOCKER_TITLE_KO),
  );
  const sourceTimeframe =
    report?.timeframe && report.timeframe !== "unknown"
      ? report.timeframe
      : strategy?.timeframe && strategy.timeframe !== "unknown"
        ? strategy.timeframe
        : null;
  useSetOperatorPageContext({
    source: "backtest",
    strategyId:
      strategy?.id ??
      (hydrationState === "loading_strategy" ? strategyId || null : null),
    strategyLabel:
      (strategy as { displayAlias?: string | null; displayName?: string | null } | null)
        ?.displayAlias ||
      (strategy as { displayName?: string | null } | null)?.displayName ||
      strategy?.name ||
      null,
    runId: selectedRunId || null,
    runLabel: selectedRunId ? "저장된 실행 결과" : null,
    symbol: report?.symbol ?? symbol ?? null,
    timeframe: sourceTimeframe,
    statusLabel: "",
  });

  const primaryKpiHero = report && eligibility ? (
    <BacktestKpiGrid
      totalReturn={
        report.totalReturn == null || !Number.isFinite(report.totalReturn)
          ? BACKTEST_OPERATOR_UNAVAILABLE
          : report.totalReturn
      }
      netPnl={operatorNetPnl}
      winRate={
        report.winRate == null || !Number.isFinite(report.winRate)
          ? BACKTEST_OPERATOR_UNAVAILABLE
          : report.winRate
      }
      tradeCount={operatorStats.totalTrades}
      averageTrade={
        report.averageTrade == null || !Number.isFinite(report.averageTrade)
          ? BACKTEST_OPERATOR_UNAVAILABLE
          : report.averageTrade
      }
      profitFactor={
        report.profitFactor == null || !Number.isFinite(report.profitFactor)
          ? BACKTEST_OPERATOR_UNAVAILABLE
          : report.profitFactor
      }
      payoffRatio={operatorStats.payoffRatio}
      mdd={
        report.mdd == null || !Number.isFinite(report.mdd)
          ? BACKTEST_OPERATOR_UNAVAILABLE
          : report.mdd
      }
      maxConsecutiveLosses={operatorStats.maxConsecutiveLosses}
      stale={resultRefreshing}
    />
  ) : null;

  return (
    <div className={`${styles.workbench} v3-bt-workbench space-y-4`} data-testid="backtest-review-workbench">
      <BacktestJobHistory key={userId ?? "anonymous"} />
      {(searchParams.get("demo") === "1" ||
        (strategy && isDemoStrategyRecord(strategy)) ||
        (selectedRun && isDemoBacktestRecord(selectedRun))) ? (
        <div
          className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2"
          data-testid="backtest-demo-banner"
        >
          <DemoDataBadge />
          <p className="text-sm text-amber-50">
            데모 백테스트입니다. 예시 수치이며 실전 시장 성과가 아닙니다.
          </p>
        </div>
      ) : null}
      {backtestSnapshotStale ? (
        <StatusBanner
          status="info"
          message="저장된 과거 백테스트를 최근 확인값으로 표시하고 있습니다. 최신 저장 기록을 다시 확인 중이며, 이 값은 현재 계정·시장 상태를 나타내지 않습니다."
          aria-live="polite"
        />
      ) : null}
      {operatorFailure ? <BacktestFailurePanel failure={operatorFailure} /> : null}
      {networkError && !operatorFailure ? (
        <BacktestResultState state="network_error" nextAction={operatorNextAction} />
      ) : null}
      {urlStrategyHash &&
      strategy &&
      (strategy.strategyHash ?? strategy.paramsHash ?? "") &&
      urlStrategyHash !== (strategy.strategyHash ?? strategy.paramsHash ?? "") ? (
        <div
          className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-100"
          role="alert"
          data-testid="backtest-strategy-hash-mismatch"
        >
          전달받은 전략 버전({urlStrategyHash.slice(0, 10)})과 현재 저장된 전략 버전(
          {(strategy.strategyHash ?? strategy.paramsHash ?? "").slice(0, 10)})이 일치하지 않습니다.
          변경된 버전을 조용히 실행하지 않도록 차단됩니다. 전략을 다시 선택해 주세요.
        </div>
      ) : null}
      <BacktestOperatorHeader
        strategyLabel={
          customerStrategyTitle(
            (strategy as { displayAlias?: string | null; displayName?: string | null } | null)
              ?.displayAlias ||
              (strategy as { displayName?: string | null } | null)?.displayName ||
              strategy?.name ||
              (hydrationState === "missing_strategy"
                ? "저장된 전략 없음"
                : "전략 미선택"),
            report?.symbol ?? symbol,
            strategy?.timeframe ?? report?.timeframe ?? "",
          )
        }
        strategyType={operatorStrategyType}
        symbol={report?.symbol ?? symbol}
        timeframe={
          strategy?.timeframe
            ? displayTimeframeLabel(strategy.timeframe)
            : report?.timeframe
              ? displayTimeframeLabel(report.timeframe)
              : "—"
        }
        fromDate={report?.fromDate ?? fromDate}
        toDate={report?.toDate ?? toDate}
        validationLabel={compactStatus}
        validationTone={
          operatorFailure || eligibility?.eligible === false
            ? "danger"
            : eligibility?.eligible
              ? "success"
              : "muted"
        }
        usableLabel={operatorUsable.labelKo}
        resultContext={operatorResultContext}
        runId={selectedRunId || null}
        createdAt={
          selectedRun?.completedAt
            ? new Date(selectedRun.completedAt).toLocaleString("ko-KR")
            : selectedRun?.createdAt
              ? new Date(selectedRun.createdAt).toLocaleString("ko-KR")
              : null
        }
      />
      {primaryKpiHero}
      <section
        id="bt-run"
        className="scroll-mt-20 v3-bt-exec-region space-y-4"
        data-historical-review={historicalReview ? "true" : "false"}
      >
      <div className={styles.picker} data-testid="backtest-strategy-context">
          <label htmlFor="bt-strategy-picker">전략</label>
            <select
              className="rextora-input"
              value={strategyId}
              id="bt-strategy-picker"
              onChange={(e) => selectStrategy(e.target.value)}
              data-testid="backtest-strategy-select"
            >
              {strategiesLoading && strategies.length === 0 ? (
                <option value="">전략 목록 불러오는 중…</option>
              ) : strategies.length === 0 ? (
                <option value="">저장된 전략 없음</option>
              ) : (
                (() => {
                  const labelOf = (s: (typeof strategies)[number]) => {
                    const alias =
                      (s as { displayAlias?: string | null }).displayAlias ||
                      (s as { displayName?: string | null }).displayName ||
                      null;
                    const base = alias || s.name;
                    const tf = s.timeframe && s.timeframe !== "unknown"
                      ? ` · ${s.timeframe}`
                      : "";
                    const combo =
                      (
                        s as {
                          definition?: {
                            metadata?: { patternCombination?: string };
                          };
                        }
                      ).definition?.metadata?.patternCombination ?? "";
                    const comboBit = combo ? ` · ${combo}` : "";
                    const shortId = s.id.length > 8 ? ` · #${s.id.slice(-6)}` : "";
                    return `${base}${tf}${comboBit}${shortId}`;
                  };
                  const isPattern = (s: (typeof strategies)[number]) => {
                    const def = (
                      s as {
                        definition?: {
                          eventSequence?: { combination?: unknown } | null;
                          metadata?: { pattern?: string; searchFamily?: string };
                        };
                      }
                    ).definition;
                    return Boolean(
                      def?.eventSequence ||
                        def?.metadata?.pattern ||
                        def?.metadata?.searchFamily,
                    );
                  };
                  const isCombo = (s: (typeof strategies)[number]) =>
                    Boolean(
                      (
                        s as {
                          definition?: {
                            eventSequence?: { combination?: unknown } | null;
                          };
                        }
                      ).definition?.eventSequence?.combination,
                    );
                  const q = strategyPickerQuery.trim().toLowerCase();
                  const matchesQuery = (s: (typeof strategies)[number]) => {
                    if (!q) return true;
                    const alias =
                      (s as { displayAlias?: string | null }).displayAlias ??
                      (s as { displayName?: string | null }).displayName ??
                      "";
                    const hay = [
                      alias,
                      s.name,
                      s.id,
                      s.paramsHash,
                      s.timeframe,
                      (
                        s as {
                          definition?: {
                            metadata?: {
                              patternCombination?: string;
                              searchFamily?: string;
                            };
                          };
                        }
                      ).definition?.metadata?.patternCombination ?? "",
                      (s as { sourceResearchJobId?: string | null })
                        .sourceResearchJobId ?? "",
                      (s as { description?: string }).description ?? "",
                    ]
                      .join(" ")
                      .toLowerCase();
                    return hay.includes(q);
                  };
                  const matchesFamily = (s: (typeof strategies)[number]) => {
                    if (strategyPickerFamily === "all") return true;
                    if (strategyPickerFamily === "registered") return true;
                    if (strategyPickerFamily === "research") {
                      return Boolean(
                        (s as { sourceResearchJobId?: string | null })
                          .sourceResearchJobId ||
                          /sourceResearchJobId=/.test(s.description ?? ""),
                      );
                    }
                    if (strategyPickerFamily === "combo")
                      return isCombo(s);
                    if (strategyPickerFamily === "pattern")
                      return isPattern(s) && !isCombo(s);
                    return !isPattern(s);
                  };
                  const filtered = strategies.filter(
                    (s) => matchesQuery(s) && matchesFamily(s),
                  );
                  const groups: Array<{
                    label: string;
                    items: typeof strategies;
                  }> = [
                    {
                      label: "패턴 조합 전략",
                      items: filtered.filter((s) => isCombo(s)),
                    },
                    {
                      label: "단일 패턴 전략",
                      items: filtered.filter(
                        (s) => isPattern(s) && !isCombo(s),
                      ),
                    },
                    {
                      label: "일반 전략",
                      items: filtered.filter((s) => !isPattern(s)),
                    },
                  ];
                  return (
                    <>
                    {hydrationState === "missing_strategy" && strategyId ? (
                      <option value={strategyId} disabled>
                        저장된 전략을 찾을 수 없음
                      </option>
                    ) : null}
                    {!strategyId && <option value="" disabled>전략 선택</option>}
                    {strategy && !filtered.some((s) => s.id === strategyId) && (
                      <option value={strategyId}>현재 선택 · {labelOf(strategy)} (필터 외)</option>
                    )}
                    {filtered.length === 0 && <option disabled value="">검색 결과 없음</option>}
                    {groups.filter((g) => g.items.length > 0).map((g) => (
                      <optgroup key={g.label} label={g.label}>
                        {g.items.map((s) => (
                          <option key={s.id} value={s.id}>
                            {labelOf(s)}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                    </>
                  );
                })()
              )}
            </select>
          <span>{symbol} · {sourceTimeframe || "15m"}</span>
          <span>{fromDate} – {toDate}</span>
          <span>비용 · {resolvedCostProfile}</span>
      </div>
      <details
        key={`${selectedRunId || "none"}:${historicalReview ? "hist" : "live"}:${Boolean(report)}`}
        className="v3-bt-setup-disc"
        data-testid="backtest-setup-disclosure"
      >
        <summary className="v3-bt-setup-summary">
          <strong>전략 필터 · 시장 · 기간 설정</strong>
          <span>{customerCostProfile}</span>
        </summary>
      <Card
        className="v3-bt-exec"
        data-testid="backtest-advanced-context"
      >
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          <div className="min-w-0 text-sm text-slate-300 md:col-span-2 xl:col-span-4">
            <span className="flex flex-wrap items-center justify-between gap-2">
              <span>전략 필터</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setStrategyManageOpen(true)}
                data-testid="backtest-strategy-manage-open"
              >
                전략 관리
              </Button>
            </span>
            <div className="mt-1 flex flex-wrap gap-2">
              <input
                type="search"
                className="rextora-input min-w-[180px] flex-1"
                placeholder="별칭 · 전략명 · Research 검색"
                aria-label="백테스트 전략 검색"
                value={strategyPickerQuery}
                onChange={(e) => setStrategyPickerQuery(e.target.value)}
                data-testid="backtest-strategy-search"
              />
              <select
                className="rounded border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
                value={strategyPickerFamily}
                aria-label="전략 그룹 필터"
                onChange={(e) =>
                  setStrategyPickerFamily(
                    e.target.value as typeof strategyPickerFamily,
                  )
                }
                data-testid="backtest-strategy-family-filter"
              >
                <option value="all">전체 그룹</option>
                <option value="combo">패턴 조합</option>
                <option value="pattern">단일 패턴</option>
                <option value="general">일반</option>
                <option value="research">Research 등록</option>
                <option value="registered">등록 전략</option>
              </select>
            </div>
            {strategies.length === 0 && hydrationState !== "loading_runs" && (
              <div className="mt-3 flex flex-wrap gap-4 text-emerald-300">
                <Link href="/strategies?expert=1">전략 빌더 열기 →</Link>
                <Link href="/strategy-search">전략 탐색 열기 →</Link>
              </div>
            )}
          </div>
          <details className="text-xs text-slate-500 md:col-span-2 xl:col-span-4">
            <summary className="cursor-pointer">개발자 정보</summary>
            <div className="mt-1 space-y-1 font-mono break-all">
              <p>전략 ID: {strategy?.id ?? "—"}</p>
              <p>{displayParamsHashLabel()}: {strategy?.paramsHash ?? "—"}</p>
            {strategy?.strategyHash ? (
                <p>{displayStrategyHashLabel()}: {strategy.strategyHash}</p>
            ) : null}
            </div>
          </details>
          <Metric
            label="타임프레임"
            value={
              strategy?.timeframe
                ? displayTimeframeLabel(strategy.timeframe)
                : "—"
            }
          />
        </div>

        <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          <div data-testid="backtest-symbol-field">
            <label className="block text-sm text-slate-300">
              심볼/시장
              {symbolCompat.selectorDisabled ? (
                <select
                  className="mt-1 rextora-input opacity-70"
                  value={symbol}
                  disabled
                  data-testid="backtest-symbol-select"
                  aria-disabled="true"
                >
                  <option value={symbol}>{symbol}</option>
                </select>
              ) : (
                <>
                  <input
                    type="search"
                    className="mt-1 rextora-input"
                    placeholder="심볼 검색"
                    value={symbolQuery}
                    onChange={(e) => setSymbolQuery(e.target.value)}
                    data-testid="backtest-symbol-search"
                    aria-label="심볼 검색"
                  />
                  <select
                    className="mt-1 rextora-input"
                    value={symbol}
                    onChange={(e) => selectSymbol(e.target.value)}
                    data-testid="backtest-symbol-select"
                  >
                    {selectableSymbols.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </>
              )}
            </label>
            <p className="mt-1 text-xs rx-text-muted" data-testid="backtest-symbol-help">
              {symbolCompat.selectorDisabled
                ? (symbolCompat.reasonKo ?? `이 전략은 ${symbol} 전용입니다.`)
                : "전략 로직은 유지하고 선택한 시장 데이터로 새 백테스트를 실행합니다."}
            </p>
          </div>
          {exactRange ? <>
          <label className="text-sm text-slate-300">
            시작 UTC (밀리초)
            <input className="mt-1 rextora-input" value={exactRange.from}
              onChange={(e) => setExactRange({ ...exactRange, from: e.target.value })} data-testid="backtest-exact-from" />
          </label>
          <label className="text-sm text-slate-300">
            종료 UTC (밀리초)
            <input className="mt-1 rextora-input" value={exactRange.to}
              onChange={(e) => setExactRange({ ...exactRange, to: e.target.value })} data-testid="backtest-exact-to" />
          </label>
          </> : <><label className="text-sm text-slate-300">
            시작일
            <input
              type="date"
              className="mt-1 rextora-input"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              data-testid="backtest-from"
            />
          </label>
          <label className="text-sm text-slate-300">
            종료일
            <input
              type="date"
              className="mt-1 rextora-input"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              data-testid="backtest-to"
            />
          </label>
          </>}
          <div data-testid="backtest-cost-assumptions">
            <Metric label="비용 프로필" value={resolvedCostProfile} />
          </div>
        </div>
        <label className="mt-2 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={exactRange !== null} onChange={(e) => setExactRange(e.target.checked
            ? { from: `${fromDate}T00:00:00.000Z`, to: `${toDate}T23:59:59.999Z` } : null)} />
          UTC 시간 직접 입력
        </label>
        {exactRange && <p className="mt-1 break-all text-xs" data-testid="backtest-exact-review">기간 (UTC): {exactRange.from} ~ {exactRange.to}</p>}

        <div
          className="mt-3 flex flex-wrap gap-2"
          data-testid="backtest-date-presets"
        >
          {BACKTEST_PERIOD_PRESETS.map((preset) => (
            <Button
              key={preset.id}
              size="sm"
              variant="outline"
              disabled={presetBusy || loading || runInFlight}
              onClick={() => void applyPeriodPreset(preset.days)}
              data-testid={`backtest-preset-${preset.id}`}
            >
              {preset.label}
            </Button>
          ))}
        </div>
      </Card>
      </details>

      {strategy && !historicalReview ? (
        <BacktestConfigReviewPanel resolution={canonicalConfigResolution} />
      ) : null}

      <div className="v3-bt-run-actions">
        {unresolvedStrategyOwner ? (
          <p
            className="mb-2 text-sm rx-text-muted"
            role="alert"
            data-testid="backtest-owner-unresolved"
          >
            소유자 정보가 확인되지 않은 기존 전략은 안전을 위해 백테스트를 실행할 수 없습니다.
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            tone={historicalReview ? "muted" : "success"}
            variant={historicalReview ? "outline" : undefined}
            disabled={!strategy || unresolvedStrategyOwner || loading || runInFlight}
            aria-disabled={!canonicalConfigResolution.ok || undefined}
            onClick={() =>
              executeBacktestPrimaryAction(historicalReview, {
                returnToReady: prepareNewBacktest,
                runExplicitly: runUserBacktest,
              })
            }
            data-testid="backtest-run"
          >
            {loading || runInFlight
              ? "실행 중…"
              : historicalReview
                ? "새 백테스트 실행"
                : "백테스트 실행"}
          </Button>
          {activeBacktestJobId ? (
            <button
              type="button"
              onClick={() => void cancelActiveBacktestJob()}
              disabled={backtestCancellationPending}
              aria-disabled={backtestCancellationPending}
              className="inline-flex min-h-9 items-center rounded-lg border border-rose-700/70 px-3 py-1.5 text-sm font-medium text-rose-200 transition-colors hover:border-rose-500 hover:bg-rose-950/30 disabled:cursor-wait disabled:opacity-60"
              data-testid="backtest-cancel"
            >
              {backtestCancellationPending ? "취소 처리 중…" : "백테스트 취소"}
            </button>
          ) : null}
          {historicalReview ? (
            <span className="text-xs rx-text-muted">결과를 닫고 설정으로 돌아갑니다. 저장된 실행은 기록에 남습니다.</span>
          ) : null}
          {(expertMode || expertQuery) && (
            <Link
              href="/backtest?expert=1"
              className="inline-flex items-center rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-400"
              data-testid="backtest-expert-manual"
            >
              전문가: 수동 파라미터 백테스트
            </Link>
          )}
        </div>
        <div
          className={showRunStatusBanner ? "mt-2" : ""}
          data-testid="backtest-run-status"
        >
          {showRunStatusBanner ? (
            <StatusBanner
              status={runStatus === "idle" && (loading || runInFlight) ? "loading" : runStatus}
              message={runStatusMessage}
              aria-live="polite"
            >
              {showRunFeedback && lastDeduped && runFeedback.includes("완료되고 저장") ? (
                <p className="text-xs opacity-75" data-testid="backtest-result-reuse-note">
                  동일한 조건의 기존 계산 결과를 사용했습니다. 이번 실행 기록은 새로 저장되었습니다.
                </p>
              ) : null}
              {runFeedback === COVERAGE_BLOCKER_TITLE_KO ? (
                <div
                  className="mt-1 text-xs opacity-90"
                  data-testid="backtest-coverage-blocker"
                >
                  <p>{COVERAGE_BLOCKER_TITLE_KO}</p>
                  {runErrorDetail ? (
                    <pre className="mt-1 whitespace-pre-wrap break-all opacity-80">
                      {runErrorDetail}
                    </pre>
                  ) : null}
                </div>
              ) : null}
              {runErrorDetail && runFeedback !== COVERAGE_BLOCKER_TITLE_KO ? (
                <details className="text-xs" data-testid="backtest-run-error-detail">
                  <summary className="cursor-pointer opacity-75">기술 상세</summary>
                  <pre className="mt-1 whitespace-pre-wrap break-all opacity-80">{runErrorDetail}</pre>
                </details>
              ) : null}
            </StatusBanner>
          ) : null}
        </div>
        {/* Compatibility alias used by older tests/selectors */}
        <p className="sr-only" data-testid="backtest-message">
          {runFeedback}
        </p>
      </div>

      <details
        key={selectedRunId || "no-selected-run"}
        className="v3-bt-history-disc"
        open={!historicalReview}
        data-testid="backtest-history-disclosure"
      >
        <summary>
          저장된 실행 바꾸기
          {savedRuns.length > 0 ? ` · ${savedRuns.length}개` : ""}
        </summary>
      <Card title="저장된 백테스트" data-testid="backtest-run-history">
        <div className="mb-3 flex flex-wrap gap-2" data-testid="backtest-run-symbol-filter">
          <Button
            size="sm"
            variant={savedRunSymbolFilter === "current" ? "primary" : "outline"}
            onClick={() => setSavedRunSymbolFilter("current")}
            data-testid="backtest-run-filter-current"
          >
            현재 심볼
          </Button>
          <Button
            size="sm"
            variant={savedRunSymbolFilter === "all" ? "primary" : "outline"}
            onClick={() => setSavedRunSymbolFilter("all")}
            data-testid="backtest-run-filter-all"
          >
            전체 심볼
          </Button>
          <span className="self-center text-xs rx-text-muted">
            {savedRunSymbolFilter === "current"
              ? `현재 선택 심볼만 표시 · ${symbol}`
              : "모든 심볼 기록 표시"}
          </span>
        </div>
        {hydrationState === "missing_strategy" ? (
          <EmptyState
            message="전략을 선택하면 저장된 백테스트가 표시됩니다."
          />
        ) : hydrationState === "loading_run" || hydrationState === "loading_runs" ? (
          <div className="space-y-2" data-testid="backtest-run-loading">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        ) : savedRuns.length === 0 ? (
          <EmptyState
            message={
              hydrationState === "missing_run"
                ? "요청한 저장 실행을 찾을 수 없습니다."
                : "저장된 사용자 백테스트가 없습니다."
            }
            hint={
              hydrationState === "missing_run"
                ? "확인 가능한 저장 실행이 없습니다. 새 백테스트를 실행할 수 있습니다."
                : "기간을 선택한 뒤 ‘백테스트 실행’을 누르세요. 탐색 시 평가 결과는 별도입니다."
            }
          />
        ) : (
          <>
            {hydrationState === "missing_run" ? (
              <p
                className="mb-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-slate-800"
                role="status"
                data-testid="backtest-missing-run-notice"
              >
                요청한 실행을 찾지 못했습니다. 아래 목록에서 다른 실행을 선택하세요.
              </p>
            ) : null}
            <input type="search" className="rextora-input mb-2 w-full"
              aria-label="저장된 백테스트 검색" placeholder="종목 · 날짜 · 실행 ID 검색"
              value={historyQuery} onChange={(event) => setHistoryQuery(event.target.value)} />
            {historyQuery.trim() && (
              <p className="mb-2 text-sm text-slate-300" role="status">
                검색 결과 {historyMatches.length}개
                <button type="button" className="ml-3 text-emerald-300" onClick={() => setHistoryQuery("")}>전체 보기</button>
              </p>
            )}
            <label className="block text-sm text-slate-300">
              실행 선택
              <select
                className="mt-1 rextora-input"
                value={selectedRunId}
                onChange={(e) => {
                  const run = savedRuns.find((r) => r.id === e.target.value);
                  if (run) applySavedRun(run);
                }}
                data-testid="backtest-run-select"
              >
                <option value="">저장된 실행 선택</option>
                {selectedRun && !historyMatches.some((r) => r.id === selectedRunId) && (
                  <option value={selectedRunId}>현재 선택 · {formatSavedRunOptionLabel(selectedRun, savedRuns)} (필터 외)</option>
                )}
                {historyMatches.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        {(expertMode || expertQuery) && selectedRun ? (
          <details className="v3-bt-run-tech mt-3">
            <summary>
              실행 상세
              <span aria-hidden="true"> · </span>
              {selectedRun.completedAt
                ? new Date(selectedRun.completedAt).toLocaleString("ko-KR")
                : new Date(selectedRun.createdAt).toLocaleString("ko-KR")}
            </summary>
          <div
            className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3"
            data-testid="backtest-run-technical-detail"
          >
            <Metric label="실행 ID" value={selectedRun.id} />
            <Metric
              label="실행 일시"
              value={
                selectedRun.completedAt
                  ? new Date(selectedRun.completedAt).toLocaleString("ko-KR")
                  : new Date(selectedRun.createdAt).toLocaleString("ko-KR")
              }
            />
            <Metric
              label="실행 방식"
              value={sourceTypeLabelKo(selectedRun.sourceType)}
            />
            <Metric
              label="심볼"
              value={(
                selectedRun.report.symbol ??
                selectedRun.config.symbols?.[0] ??
                "—"
              ).toString()}
            />
            <Metric
              label="결과 재사용 여부"
              value={
                selectedRun.deduplicatedResult
                  ? "예 (기존 계산 결과 사용)"
                  : "아니오"
              }
            />
            <Metric
              label="결과 hash"
              value={selectedRun.resultHash ?? "—"}
            />
            <Metric
              label="백테스트 엔진 버전"
              value={selectedRun.engineVersion ?? "rextora-backtest-1"}
            />
            <Metric
              label="데이터 버전"
              value={dataVersionLabelKo(selectedRun.dataVersion)}
            />
            <Metric
              label="상태"
              value={backtestStatusLabelKo(selectedRun.status)}
            />
          </div>
          </details>
        ) : null}
        <div className="mt-3">
          <Button
            size="sm"
            variant="outline"
            disabled={
              hydrationState === "loading_run" ||
              (!selectedRun && !selectedRunId)
            }
            onClick={() => {
              if (selectedRun) {
                applySavedRun(selectedRun);
              } else if (selectedRunId) {
                void fetchAndApplyRunById(selectedRunId, strategyId);
              }
            }}
            data-testid="backtest-load-saved"
          >
            {hydrationState === "loading_run"
              ? "불러오는 중…"
              : "저장된 실행 불러오기"}
          </Button>
          {hydrationError ? (
            <p className="mt-2 text-xs text-rose-300" data-testid="backtest-hydration-error">
              {hydrationError}
            </p>
          ) : null}
        </div>
      </Card>
      </details>
      </section>

      {!report && !loading && !runInFlight && (
        <div className={styles.terminal}>
          <MarketContext key={symbol + sourceTimeframe} symbol={symbol} interval={sourceTimeframe || "15m"}/>
          <aside>
            <h2>실행 정보</h2>
            <p>시세 미리보기는 백테스트 결과가 아닙니다. 전략과 기간을 지정해 실행하거나 저장된 실행을 선택하세요.</p>
            <Link href="/strategies?expert=1">전략 빌더 ↗</Link>
            <Link href="/strategy-search">전략 탐색 ↗</Link>
          </aside>
        </div>
      )}
      <details className="v3-bt-disc" data-testid="backtest-error-coverage">
        <summary>오류 · 커버리지</summary>
        <div className="v3-bt-disc-body">
          {runFeedback ? <p>{runFeedback}</p> : null}
          {runErrorDetail ? (
            <pre className="mt-1 whitespace-pre-wrap break-all">{runErrorDetail}</pre>
          ) : null}
          {hydrationError ? <p>{hydrationError}</p> : null}
          {!runFeedback && !runErrorDetail && !hydrationError ? (
            <p>표시할 오류가 없습니다. 커버리지는 선택된 실행의 보고서 값을 따릅니다.</p>
          ) : null}
        </div>
      </details>

      <nav
        className="v3-bt-tabs sticky top-0 z-30 -mx-1 overflow-x-auto px-1 py-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        data-testid="analysis-section-nav"
        aria-label="백테스트 섹션"
        style={{ WebkitOverflowScrolling: "touch" }}
      >
        <div className="flex min-w-max items-center gap-1.5">
          {workbenchSections.map((s) => {
            const active = activeNavSection === s.id;
            return (
              <button
                key={s.id}
                type="button"
                className="v3-tab"
                aria-current={active ? "page" : undefined}
                data-active={active ? "true" : "false"}
                onClick={() => selectWorkbenchSection(s.id)}
                data-testid={`backtest-workspace-tab-${s.id}`}
              >
                {s.label}
              </button>
            );
          })}
          <label className="v3-bt-more-nav">
            <span className="sr-only">다른 백테스트 보기</span>
            <select
              aria-label="다른 백테스트 보기"
              value={additionalWorkbenchSections.some((s) => s.id === activeNavSection) ? activeNavSection : ""}
              onChange={(event) => {
                if (event.target.value) selectWorkbenchSection(event.target.value);
              }}
              data-testid="backtest-more-section-select"
            >
              <option value="">추가 분석</option>
              {additionalWorkbenchSections.map((section) => (
                <option key={section.id} value={section.id}>
                  {section.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </nav>

      {!strategyId && hydrationState !== "missing_strategy" ? (
        <div
          hidden={
            activeNavSection === "technical" ||
            activeNavSection === "expert" ||
            undefined
          }
        >
        <BacktestResultState state="no_strategy" nextAction={operatorNextAction} />
        </div>
      ) : loading && !report ? (
        <div className="space-y-3" data-testid="backtest-run-loading-result">
          <BacktestResultState state="running" nextAction={operatorNextAction} />
          <Card title="실행 중">
            <div className="space-y-3">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-32 w-full" />
            </div>
          </Card>
        </div>
      ) : report && eligibility ? (
        <>
          <div className={`${styles.results} ${resultRefreshing ? "bt-op-refreshing" : ""}`}>
          <div
            id="bt-overview"
            className="v3-bt-overview"
            hidden={activeNavSection !== "overview" || undefined}
            data-testid="backtest-overview"
          >
          <div className="v3-bt-overview-primary">
          <section id="bt-verdict" className="scroll-mt-20" data-testid="backtest-decision-summary">
            <Card title="판정 요약">
              <div className="mb-3 flex flex-wrap gap-2">
              <Badge tone={eligibility.eligible ? "success" : "danger"}>
                  {eligibility.eligible ? "백테스트 기준 통과" : "백테스트 기준 미통과"}
                </Badge>
              </div>
              <BacktestExecutionLimitations limitations={report.executionLimitations} />
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <Metric
                  label="백테스트 기준"
                  value={eligibility.eligible ? "통과" : "미통과"}
                  tone={eligibility.eligible ? "success" : "danger"}
                />
                <Metric
                  label="미통과 이유"
                  value={
                    !eligibility.eligible
                      ? (primaryBlockReason?.labelKo ?? eligibility.verdictLabel)
                      : "해당 없음"
                  }
                  tone={!eligibility.eligible ? "danger" : "default"}
                />
                <Metric
                  label="거래 수 신뢰도"
                  value={<span data-testid="backtest-sample-adequacy">{sampleMetricValue}</span>}
                  tone={eligibility.sampleAdequate ? "success" : "warning"}
                  help={`최소 표본 기준 ${SAMPLE_MIN_TRADES}건`}
                />
                <Metric
                  label="경제적 비용 부담"
                  value={costBurdenPct == null ? "—" : `${costBurdenPct}%`}
                  tone={
                    costBurdenCritical ? "danger" : "warning"
                  }
                  help="비용 전 총손익 대비 (별도 차감 비용 + 체결가에 반영된 슬리피지 영향) 비율"
                />
              </div>
              {!eligibility.eligible && mddExceededReason && observedMddPct != null ? (
                <p
                  className="mt-3 rounded-lg border border-rose-500/50 bg-rose-950/40 px-3 py-2 text-sm font-medium text-rose-100"
                  data-testid="backtest-mdd-fail-reason"
                >
                  최대 낙폭 {observedMddPct}%가 허용 기준 {requiredMddPct}%를
                  초과했습니다.
                </p>
              ) : !eligibility.eligible && primaryBlockReason ? (
                <p
                  className="sr-only"
                  data-testid="backtest-eligibility-fail-reason"
                >
                  {BACKTEST_OPERATOR_SECONDARY_VERDICT_POINTER}
                </p>
              ) : null}
              {costBurdenCritical && costBurdenPct != null ? (
                <p
                  className="mt-2 rounded-lg border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-sm text-amber-100"
                  data-testid="decision-cost-warning"
                >
                  별도 차감 비용과 체결가에 반영된 슬리피지 영향을 합하면 비용 전 총손익의 {costBurdenPct}%입니다.
                </p>
              ) : null}
              <p
                className="mt-3 text-sm text-slate-200"
                data-testid="backtest-decision-next-action"
              >
                다음 권장 행동: {eligibility.recommendedNextActionKo}
              </p>
            </Card>
          </section>
          </div>

          <div className="v3-bt-actions">
          <Card title="다음 행동" data-testid="backtest-review-actions">
            {sharedPromotionBlock ? (
              <div
                className="mb-3 space-y-2 rounded-lg border-2 border-rose-500/60 bg-rose-950/50 p-3"
                data-testid="backtest-handoff-block-reason"
              >
                <p className="text-base font-semibold text-rose-100">다음 단계 진행 조건 미충족</p>
                <p
                  className="text-sm leading-relaxed text-rose-50"
                  data-testid="backtest-shared-block-detail"
                >
                  {BACKTEST_OPERATOR_SECONDARY_VERDICT_POINTER}
                </p>
              </div>
            ) : (
              <>
                {paperBlockedReason ? (
                  <div
                    className="mb-2 rounded-lg border border-rose-500/50 bg-rose-950/40 p-3"
                    data-testid="backtest-paper-block-reason"
                  >
                    <p className="text-sm font-semibold text-rose-100">
                      모의매매 조건 미충족
                    </p>
                    <p className="mt-1 text-sm text-rose-50">
                      {BACKTEST_OPERATOR_SECONDARY_VERDICT_POINTER}
                    </p>
                  </div>
                ) : null}
                {liveBlockedReason && liveBlockCode !== paperBlockCode ? (
                  <div
                    className="mb-2 rounded-lg border border-rose-500/50 bg-rose-950/40 p-3"
                    data-testid="backtest-live-block-reason"
                  >
                    <p className="text-sm font-semibold text-rose-100">
                      실전 단계 이용 전 확인
                    </p>
                    <p className="mt-1 text-sm text-rose-50">
                      {BACKTEST_OPERATOR_SECONDARY_VERDICT_POINTER}
                    </p>
                  </div>
                ) : null}
              </>
            )}
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide rx-text-muted">
              주요 단계
            </p>
            {paperModelOnlyBlock ? (
              <p
                className="mb-3 rounded-lg border border-amber-500/40 bg-amber-950/25 px-3 py-2 text-sm text-amber-100"
                data-testid="backtest-condition-builder-paper-cost-contract"
              >
                조건 빌더 모의매매 준비는 저장된 Backtest 비용 가정을 별도 검증합니다. 서버가 동일 소유자·전략 해시·실행 결과를 다시 확인하며, 이 경로는 실전 자격을 부여하지 않습니다.
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {paperRegistered || paperSessionForStrategy ? (
                <Link
                  href={`/paper-trading?strategyId=${encodeURIComponent(strategyId)}&runId=${encodeURIComponent(selectedRunId || "")}&symbol=${encodeURIComponent(report?.symbol ?? symbol)}`}
                  className="inline-flex items-center rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-sm text-emerald-100"
                  data-testid="backtest-paper-action"
                >
                  {paperSessionForStrategy ? "모의매매 세션 보기" : "모의매매 보기"}
                </Link>
              ) : (
                <Button
                  tone="success"
                  disabled={
                    !strategyId ||
                    actionBusy ||
                    !selectedRunId ||
                    paperHandoffBlocked
                  }
                  onClick={() => void registerPaper()}
                  data-testid="backtest-paper-action"
                  title={paperBlockedReason ?? undefined}
                >
                  {paperHandoffBlocked ? "모의매매 조건 미충족" : "모의매매 시작"}
                </Button>
              )}
              {liveCandidate && !liveHandoffBlocked && !liveBlockedReason ? (
                <Link
                  href={`/live-trading?candidate=${encodeURIComponent(strategyId)}&runId=${encodeURIComponent(selectedRunId || "")}&symbol=${encodeURIComponent(report?.symbol ?? symbol)}`}
                  className="inline-flex items-center rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-sm text-amber-100"
                  data-testid="backtest-live-action"
                >
                  실전 단계 보기
                </Link>
              ) : (
                <Button
                  tone="warning"
                  disabled={
                    !strategyId ||
                    actionBusy ||
                    !selectedRunId ||
                    liveHandoffBlocked ||
                    Boolean(liveBlockedReason)
                  }
                  onClick={() => void registerLiveCandidate()}
                  data-testid="backtest-live-action"
                  aria-describedby={liveBlockedReason && !sharedPromotionBlock ? "backtest-live-action-help" : undefined}
                  title={liveBlockedReason ?? undefined}
                >
                  {liveHandoffBlocked || liveBlockedReason
                    ? "실전 단계 이용 전 확인"
                    : "실전 단계 준비"}
                </Button>
              )}
            </div>
            {liveBlockedReason && !sharedPromotionBlock ? (
              <p id="backtest-live-action-help" className="mt-2 text-sm rx-text-secondary">
                {liveBlockedReason.replace(/^부적격\s*-\s*/, "")}
              </p>
            ) : null}
            <p className="mb-2 mt-4 text-xs font-semibold uppercase tracking-wide rx-text-muted">
              기타
            </p>
            <div className="flex flex-wrap gap-2">
              <Link
                href="/strategy-search"
                className="inline-flex items-center rounded-lg border border-slate-600 px-3 py-1.5 text-sm text-slate-200"
                data-testid="backtest-action-research"
              >
                새 탐색 설정
              </Link>
              <Button
                size="sm"
                variant="outline"
                data-testid="backtest-download"
                onClick={() => {
                  const blob = new Blob(
                    [
                      JSON.stringify(
                        {
                          runId: selectedRunId,
                          strategyId,
                          strategyHash:
                            strategy?.strategyHash ?? strategy?.paramsHash ?? null,
                          report,
                          trades,
                        },
                        null,
                        2,
                      ),
                    ],
                    { type: "application/json" },
                  );
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = `${selectedRunId || strategyId || "backtest"}.json`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
              >
                결과 다운로드
              </Button>
            </div>
            {actionMessage ? (
              <div className="mt-3">
                <StatusBanner
                  status={actionStatus}
                  message={actionMessage}
                  data-testid="backtest-action-message"
                />
              </div>
            ) : null}
          </Card>

          </div>

          </div>

          <div
            hidden={
              activeNavSection === "technical" ||
              activeNavSection === "expert" ||
              undefined
            }
          >
          <BacktestAnalysisView
            key={chartIdentity}
            report={report}
            trades={trades}
            equityCurve={equityCurve}
            candles={candles}
            chartSamplingApplied={chartSamplingApplied}
            processedCandleCount={processedCandleCount}
            backtestRunId={selectedRunId || null}
            initialSelectedTradeId={
              selectedRunId && selectedRunId === initialRunId
                ? initialTradeId
                : null
            }
            activeSection={analysisSection}
            onSectionChange={(section) => setActiveNavSection(section)}
            onSelectedTradeChange={(tradeId) => {
              syncBacktestStrategyUrl(strategyId, symbol, {
                runId: selectedRunId || undefined,
                tradeId: tradeId || undefined,
                clearTradeId: !tradeId,
              });
            }}
            strategyType={selectedStrategyExecutionType}
            eventSequenceFamily={resolveEventSequenceFamilyFromStrategy(
              strategy as StoredStrategyV1 | null,
            )}
            allowTechnicalDetails={expertMode || expertQuery}
            eligibility={eligibility}
            chartReproWarning={chartReproWarning}
            chartSource={chartSource}
          />
          </div>
          </div>
        </>
      ) : (
        <div
          hidden={
            activeNavSection === "technical" ||
            activeNavSection === "expert" ||
            undefined
          }
        >
        <BacktestResultState
          state={operatorPageState}
          nextAction={operatorNextAction}
        />
        </div>
      )}

      <section
        id="bt-technical"
        className="v3-bt-tech scroll-mt-20"
        hidden={activeNavSection !== "technical" || !(expertMode || expertQuery) || undefined}
        data-testid="backtest-technical-panel"
      >
        <h3 className="bt-op-section-title">기술 · 개발자 공개</h3>
        {selectedRun ? (
          <details className="mt-3 rounded-lg border border-slate-200 p-3">
            <summary className="cursor-pointer text-sm font-semibold">실행 기록의 기술 정보</summary>
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <Metric label="실행 ID" value={selectedRun.id} />
            <Metric
              label="실행 일시"
              value={
                selectedRun.completedAt
                  ? new Date(selectedRun.completedAt).toLocaleString("ko-KR")
                  : new Date(selectedRun.createdAt).toLocaleString("ko-KR")
              }
            />
            <Metric
              label="실행 방식"
              value={sourceTypeLabelKo(selectedRun.sourceType)}
            />
            <Metric
              label="심볼"
              value={(
                selectedRun.report.symbol ??
                selectedRun.config.symbols?.[0] ??
                "—"
              ).toString()}
            />
            <Metric
              label="결과 재사용 여부"
              value={
                selectedRun.deduplicatedResult
                  ? "예 (기존 계산 결과 사용)"
                  : "아니오"
              }
            />
            <Metric label="결과 hash" value={selectedRun.resultHash ?? "—"} />
            <Metric
              label="백테스트 엔진 버전"
              value={selectedRun.engineVersion ?? "rextora-backtest-1"}
            />
            <Metric
              label="데이터 버전"
              value={dataVersionLabelKo(selectedRun.dataVersion)}
            />
            <Metric
              label="상태"
              value={backtestStatusLabelKo(selectedRun.status)}
            />
            <Metric
              label={displayParamsHashLabel()}
              value={strategy?.paramsHash ?? "—"}
            />
            <Metric
              label={displayStrategyHashLabel()}
              value={formatShortHash(strategy?.strategyHash)}
            />
          </div>
          </details>
        ) : (
          <p className="v3-bt-empty">선택된 저장 실행이 없습니다.</p>
        )}
      </section>

      <section
        id="bt-expert"
        className="v3-bt-expert scroll-mt-20"
        hidden={activeNavSection !== "expert" || undefined}
        data-testid="backtest-expert-panel"
      >
        {expertMode || expertQuery ? (
          <p>
            전문가 경로{" "}
            <Link href="/backtest?expert=1" data-testid="backtest-expert-tab-link">
              /backtest?expert=1
            </Link>
            에서 수동 파라미터 백테스트를 엽니다. 이 탭은 새 전문가 기능을 추가하지 않습니다.
          </p>
        ) : (
          <div className="v3-bt-expert-disabled">
            <p>
              전문가 모드는 시스템 설정에서 켠 뒤에만 사용할 수 있습니다. 스트레스·펀딩·다중 심볼·비용 오버라이드는 기존 전문가 화면에만 있습니다.
            </p>
            <Link
              href="/settings"
              className="v3-bt-settings-link"
              data-testid="backtest-expert-settings-link"
            >
              시스템 설정 열기
            </Link>
          </div>
        )}
      </section>

      <BacktestStrategyManageDrawer
        open={strategyManageOpen}
        onClose={() => setStrategyManageOpen(false)}
        selectedStrategyId={strategyId}
        onSelectStrategy={(id) => {
          setStrategyId(id);
          setStrategyManageOpen(false);
        }}
      />
    </div>
  );
}
