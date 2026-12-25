"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  startTransition,
  useState,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, Metric } from "@/components/ui/primitives";
import { EmptyState } from "@/components/rextora/EmptyState";
import { V3Drawer } from "@/components/rextora/v3/V3Drawer";
import type {
  ResearchResultCardView as ResearchResultCard,
  ResearchResultsSummaryView as ResearchResultsSummary,
} from "@/components/rextora/strategySearch/types";
import { CandidateReturnDrawdownPlot } from "@/components/rextora/results/CandidateReturnDrawdownPlot";
import { ResultsPerformanceChart } from "@/components/rextora/results/ResultsPerformanceChart";
import { IsolatedDetailedAnalysis } from "@/components/rextora/results/IsolatedDetailedAnalysis";
import { ResultsMetricValue } from "./ResultsMetricValue";
import { V6FinancialStats, V6QualificationFlow, V6EmptyAnalysis, v6Return, v6Drawdown } from "./ResultsV6Presentation";
import { customerCandidateName, customerCardTitle, customerEvidenceLines, customerMddLabel, customerRecommendationStatus, dedupeCustomerParts } from "@/components/rextora/results/resultsCustomerCopy";
import { historyStatusLabelKo } from "@/components/rextora/strategySearch/formatters";
import type { StrategySearchJobStatus } from "@/components/rextora/strategySearch/types";
import { ResultsIcon } from "@/components/rextora/results/resultsIcons";
import {
  shouldSetFullPageLoadOnFetch,
  shouldShowInitialSummaryLoading,
} from "@/components/rextora/results/resultsSummaryLoad";
import {
  EXPLORER_PAGE_SIZES,
  decisionShortlist,
  filterSortPaginate,
  strategyRowKey,
  type ExplorerFilterId,
  type ExplorerPageSize,
  type ExplorerSortKey,
} from "@/components/rextora/results/researchExplorerUtils";
import {
  groupScopedRankHistory,
  hasAuthoritativeRankingGroups,
} from "@/src/lib/rextora/researchRankingReadModel";

function formatPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "없음";
  return `${(v * 100).toFixed(2)}%`;
}

function formatMdd(v: number | null | undefined): string {
  return customerMddLabel(v);
}

function customerJobStatus(
  status: string | null | undefined,
  completionReason?: string | null,
): string | null {
  if (!status) return null;
  const label = historyStatusLabelKo(status as StrategySearchJobStatus, {
    completionReason: completionReason ?? null,
  });
  if (label === status && /^[a-z0-9_]+$/i.test(status)) return null;
  return label;
}

function formatCount(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "없음";
  return n.toLocaleString("ko-KR");
}

function formatWindowRange(from: number | null, to: number | null): string | null {
  if (from == null || to == null || !Number.isFinite(from) || !Number.isFinite(to)) {
    return null;
  }
  return `${new Date(from).toISOString().slice(0, 10)} – ${new Date(to).toISOString().slice(0, 10)} UTC`;
}

function MiniSeries({ values }: { values: number[] | null | undefined }) {
  if (!values || values.length < 2) {
    return <span aria-label="미니 차트 데이터 없음">—</span>;
  }
  const safe = values.filter(Number.isFinite).slice(0, 30);
  if (safe.length < 2) return <span aria-label="미니 차트 데이터 없음">—</span>;
  const min = Math.min(...safe);
  const max = Math.max(...safe);
  const span = max - min || 1;
  const points = safe
    .map(
      (value, index) =>
        `${(index / (safe.length - 1)) * 72},${22 - ((value - min) / span) * 20}`,
    )
    .join(" ");
  return (
    <svg width="72" height="24" viewBox="0 0 72 24" role="img" aria-label="실제 저장 성과 미니 차트">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

function aliasOf(card: ResearchResultCard): string {
  return customerCardTitle({
    readableName: card.readableName,
    displayAlias: card.displayAlias,
    strategyFamily: card.strategyFamily,
    pattern: card.patternStack,
    symbol: card.symbols?.length ? card.symbols.join(", ") : card.symbol,
    timeframe: card.timeframe,
    role: card.roles?.[0],
  });
}

function registrationDisplayLabel(
  card: ResearchResultCard,
  opts?: { busy?: boolean },
): string {
  if (opts?.busy) return "등록 중";
  if (card.registrationState === "등록됨" || Boolean(card.registeredStrategyId)) {
    return "등록됨";
  }
  if (card.registrationState === "중복") return "이미 등록됨";
  if (card.registrationState === "등록 실패") {
    return "등록 실패";
  }
  return "미등록";
}

function isRegisteredCard(card: ResearchResultCard): boolean {
  return (
    card.registrationState === "등록됨" ||
    card.registrationState === "중복" ||
    Boolean(card.registeredStrategyId)
  );
}

function backtestHref(card: ResearchResultCard): string {
  if (!card.registeredStrategyId) return "/backtest";
  // Pass strategyId only — workbench loads canonical strategyHash from store.
  // Research paramsHash must not be sent as strategyHash (causes mismatch).
  const qs = new URLSearchParams({
    strategyId: card.registeredStrategyId,
    symbol: card.symbol,
    timeframe: card.timeframe,
    sourceResearchJobId: card.sourceResearchJobId,
    sourceTrialIteration: String(card.iteration),
    sourceClusterId: card.clusterId,
  });
  return `/backtest?${qs.toString()}`;
}

const FILTER_OPTIONS: Array<{ id: ExplorerFilterId; label: string }> = [
  { id: "all", label: "전체" },
  { id: "top", label: "TOP 전략" },
  { id: "backtest_rec", label: "백테스트 추천" },
  { id: "recommendable", label: "추천 검토 가능" },
  { id: "final_recommendable", label: "최종 추천 가능" },
  { id: "registered", label: "등록됨" },
  { id: "unregistered", label: "미등록" },
  { id: "stability_pass", label: "거래 안정성 통과" },
  { id: "stability_fail", label: "거래 안정성 미통과" },
  { id: "cost_ready", label: "비용 계산/스트레스 완료" },
  { id: "cost_pending", label: "비용 검증 대기·없음" },
  { id: "sample_ok", label: "표본 신뢰도 충분" },
  { id: "sample_low", label: "표본 신뢰도 낮음" },
];

const PRIMARY_FILTER_IDS = new Set<ExplorerFilterId>([
  "registered",
  "unregistered",
]);

const SECONDARY_FILTER_IDS = new Set<ExplorerFilterId>([
  "stability_pass",
  "stability_fail",
  "cost_ready",
  "cost_pending",
  "sample_ok",
  "sample_low",
]);

const SORT_OPTIONS: Array<{ id: ExplorerSortKey; label: string }> = [
  { id: "score", label: "종합 점수" },
  { id: "return", label: "순수익" },
  { id: "mdd", label: "최대 낙폭" },
  { id: "trades", label: "거래 수" },
  { id: "pf", label: "손익비" },
  { id: "stability", label: "거래 안정성" },
  { id: "overfit", label: "민감도 통과순" },
  { id: "iteration", label: "생성 시각" },
];

const DISPLAY_LEGEND: Array<{
  kind: "final" | "eligible" | "review" | "hold";
  label: string;
  detail: string;
}> = [
  {
    kind: "final",
    label: "최종 추천",
    detail: "대표 우선 후보",
  },
  {
    kind: "eligible",
    label: "자격 충족",
    detail: "핵심 기준 충족",
  },
  {
    kind: "review",
    label: "검토 대상",
    detail: "비교 검토 후보",
  },
  {
    kind: "hold",
    label: "추가 검증 필요",
    detail: "일부 조건 추가 확인",
  },
];

function displayLegendMark(kind: (typeof DISPLAY_LEGEND)[number]["kind"]) {
  if (kind === "final") {
    return <ResultsIcon name="star" />;
  }
  if (kind === "hold") {
    return <ResultsIcon name="caution" />;
  }
  return <span className="v3-res-legend-glyph" aria-hidden="true" />;
}

function RowMenu(props: {
  card: ResearchResultCard;
  registered: boolean;
  busy: boolean;
  onDetail: () => void;
  onPromote?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  return (
    <div className="relative inline-flex" ref={rootRef}>
      <Button
        size="sm"
        variant="outline"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((v) => !v)}
        data-testid={`row-menu-${props.card.iteration}`}
      >
        ⋯
      </Button>
      {open ? (
        <div
          id={menuId}
          role="menu"
          className="absolute right-0 z-20 mt-1 min-w-[12rem] rounded-lg border border-slate-700 bg-slate-950 p-1 shadow-lg"
        >
          <button
            type="button"
            role="menuitem"
            className="block w-full rounded px-3 py-2 text-left text-xs text-slate-200 hover:bg-slate-800"
            onClick={() => {
              props.onDetail();
              setOpen(false);
            }}
          >
            상세 보기
          </button>
          {!props.registered && props.onPromote ? (
            <button
              type="button"
              role="menuitem"
              className="block w-full rounded px-3 py-2 text-left text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-50"
              disabled={props.busy}
              onClick={() => {
                props.onPromote?.();
                setOpen(false);
              }}
            >
              선택 등록
            </button>
          ) : null}
          <Link
            role="menuitem"
            className="block rounded px-3 py-2 text-xs text-slate-200 hover:bg-slate-800"
            href={`/strategy-search?jobId=${encodeURIComponent(props.card.sourceResearchJobId)}&followUpIteration=${props.card.iteration}`}
            onClick={() => setOpen(false)}
          >
            이 전략군으로 개선 탐색
          </Link>
          <button
            type="button"
            role="menuitem"
            className="block w-full rounded px-3 py-2 text-left text-xs text-slate-500"
            disabled
            title="보관은 라이브러리에서 지원됩니다"
          >
            보관
          </button>
          <button
            type="button"
            role="menuitem"
            className="block w-full rounded px-3 py-2 text-left text-xs text-slate-500"
            disabled
            title="제외는 라이브러리에서 지원됩니다"
          >
            제외
          </button>
        </div>
      ) : null}
    </div>
  );
}

function EvidenceList(props: {
  tone: "success" | "caution";
  items: string[];
}) {
  return (
    <ul className="v3-res-evidence-list" data-tone={props.tone}>
      {props.items.map((item) => (
        <li key={item}>
          <span className="v3-res-evidence-mark">
            <ResultsIcon name={props.tone === "success" ? "check" : "caution"} />
          </span>
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

function RowDetail(props: { card: ResearchResultCard }) {
  const { card } = props;
  const copy = {
    reasons: customerEvidenceLines(
      [card.recommendationReason, card.strongestPoint],
      3,
    ),
    cautions: customerEvidenceLines(
      [card.primaryWeakness, card.whyNotRank1],
      2,
    ),
  };
  const role = card.roles.find((item) => item && !/hash|id/i.test(item)) ?? null;
  const hasConditions =
    card.netReturn != null ||
    role ||
    card.leverageLabel ||
    card.robustnessStatus ||
    card.sampleConfidence;
  const marketResults = card.marketResults ?? [];
  return (
    <div className="v3-res-row-detail" data-testid={`row-detail-${card.iteration}`}>
      {marketResults.length > 0 ? (
        <section className="v3-res-detail-section" data-testid={`candidate-market-results-${card.iteration}`}>
          <p className="v3-res-detail-heading">시장·평가 구간별 백테스트 결과</p>
          <div className="overflow-x-auto">
            <table className="min-w-[42rem] w-full text-sm" aria-label="시장·평가 구간별 백테스트 결과">
              <thead>
                <tr className="text-left text-xs text-slate-400">
                  <th scope="col" className="px-2 py-1">시장</th>
                  <th scope="col" className="px-2 py-1">평가 구간</th>
                  <th scope="col" className="px-2 py-1">통과 필수 여부</th>
                  <th scope="col" className="px-2 py-1">순수익</th>
                  <th scope="col" className="px-2 py-1">최대 낙폭</th>
                  <th scope="col" className="px-2 py-1">거래</th>
                  <th scope="col" className="px-2 py-1">수익계수</th>
                  <th scope="col" className="px-2 py-1">승률</th>
                </tr>
              </thead>
              <tbody>
                {marketResults.map((row, index) => (
                  <tr key={`${row.symbol}:${row.windowId ?? index}`} className="border-t border-slate-800">
                    <th scope="row" data-label="시장" className="px-2 py-2 text-left font-medium">{row.symbol}</th>
                    <td data-label="평가 구간" className="px-2 py-2">
                      <span>{row.windowLabel ?? row.windowId ?? "구간 정보 없음"}</span>
                      {formatWindowRange(row.requestedFrom, row.requestedTo) ? (
                        <span className="block text-xs text-slate-400">
                          {formatWindowRange(row.requestedFrom, row.requestedTo)}
                        </span>
                      ) : null}
                    </td>
                    <td data-label="통과 필수 여부" className="px-2 py-2" data-testid={`candidate-market-required-${card.iteration}-${index}`}>
                      {row.requiredForPass == null
                        ? "미기록"
                        : row.requiredForPass
                          ? "필수"
                          : "필수 아님"}
                    </td>
                    <td data-label="순수익" className="px-2 py-2 tabular-nums">{formatPct(row.totalReturn)}</td>
                    <td data-label="최대 낙폭" className="px-2 py-2 tabular-nums">{formatMdd(row.mdd)}</td>
                    <td data-label="거래" className="px-2 py-2 tabular-nums">{formatCount(row.trades)}</td>
                    <td data-label="수익계수" className="px-2 py-2 tabular-nums">{row.profitFactor == null ? "없음" : row.profitFactor.toFixed(2)}</td>
                    <td data-label="승률" className="px-2 py-2 tabular-nums">{formatPct(row.winRate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      {copy.reasons.length > 0 ? (
        <section className="v3-res-detail-section" data-testid="candidate-detail-reasons">
          <p className="v3-res-detail-heading">추천 이유</p>
          <EvidenceList tone="success" items={copy.reasons} />
        </section>
      ) : null}
      {copy.cautions.length > 0 ? (
        <section className="v3-res-detail-section" data-testid="candidate-detail-cautions">
          <p className="v3-res-detail-heading">주의할 점</p>
          <EvidenceList tone="caution" items={copy.cautions} />
        </section>
      ) : null}
      {hasConditions ? (
        <section className="v3-res-detail-section" data-testid="candidate-detail-conditions">
          <p className="v3-res-detail-heading">핵심 조건</p>
          <dl className="v3-res-conditions">
            {card.netReturn != null ? (
              <div>
                <dt>순수익</dt>
                <dd>{formatPct(card.netReturn)}</dd>
              </div>
            ) : null}
            {role ? (
              <div>
                <dt>역할</dt>
                <dd>{role}</dd>
              </div>
            ) : null}
            {card.leverageLabel ? (
              <div>
                <dt>레버리지</dt>
                <dd>{card.leverageLabel}</dd>
              </div>
            ) : null}
            {card.robustnessStatus ? (
              <div>
                <dt>안정성</dt>
                <dd>{card.robustnessStatus}</dd>
              </div>
            ) : null}
            {card.sampleConfidence ? (
              <div>
                <dt>표본</dt>
                <dd>{card.sampleConfidence}</dd>
              </div>
            ) : null}
          </dl>
        </section>
      ) : null}
    </div>
  );
}

export function CurrentResearchResultsPanel(props: {
  jobId: string | null;
  isolatedDetailed?: boolean;
  loadEnabled?: boolean;
  candidateIteration?: number | null;
  candidateReviewToken?: string | null;
  onMessage?: (msg: string) => void;
  presentation?: "all" | "summary" | "explorer";
  onCompareCandidates?: () => void;
  refreshNonce?: number;
  onRefreshSettled?: (ok: boolean) => void;
  onResearchCards?: (cards: ResearchResultCard[]) => void;
  onRefreshError?: (message: string | null) => void;
  summaryRefresh?: {
    refreshing: boolean;
    error: string | null;
    onRefresh: () => void;
    onRetry: () => void;
  };
  exportJob?: {
    jobId: string | null;
    status?: StrategySearchJobStatus | null;
  };
}) {
  const router = useRouter();
  const [summary, setSummary] = useState<ResearchResultsSummary | null>(null);
  const [projectionStatus, setProjectionStatus] = useState<{
    status: "complete" | "partial" | "stale" | "unavailable";
    reason: string | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const committedSummaryRef = useRef<ResearchResultsSummary | null>(null);
  const hydratedJobRef = useRef<string | null | undefined>(undefined);
  const [hydratedSessionJobId, setHydratedSessionJobId] = useState<
    string | null | undefined
  >(undefined);
  const [promoting, setPromoting] = useState(false);
  const [busyIteration, setBusyIteration] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<ExplorerFilterId[]>(["all"]);
  const [showAllCandidates, setShowAllCandidates] = useState(true);
  const [sortKey, setSortKey] = useState<ExplorerSortKey>("score");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<ExplorerPageSize>(10);
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  const [pickedCandidateKey, setPickedCandidateKey] = useState<string | null>(
    null,
  );
  const [hoverCandidateKey, setHoverCandidateKey] = useState<string | null>(null);
  const [comparisonKeys, setComparisonKeys] = useState<string[]>([]);
  const [closing, setClosing] = useState(false);
  const [top10Expanded, setTop10Expanded] = useState(false);
  const [byTrades, setByTrades] = useState(false);
  const [recDetail, setRecDetail] = useState<number | null>(
    () => props.candidateIteration ?? null,
  );
  const sessionKey = props.jobId
    ? `rextora.results.explorer.${props.jobId}`
    : null;

  function applyExplorerSession(jobId: string | null) {
    setExpandedRow(null);
    setPickedCandidateKey(null);
    setComparisonKeys([]);
    setTop10Expanded(false);
    setRecDetail(null);
    setPage(1);
    if (!jobId) {
      setSearch("");
      setFilters(["all"]);
      setSortKey("score");
      setPageSize(10);
      return;
    }
    try {
      const raw = sessionStorage.getItem(`rextora.results.explorer.${jobId}`);
      if (!raw) {
        setSearch("");
        setFilters(["all"]);
        setSortKey("score");
        setPageSize(10);
        return;
      }
      const parsed = JSON.parse(raw) as {
        search?: string;
        filters?: ExplorerFilterId[];
        sortKey?: ExplorerSortKey;
        pageSize?: ExplorerPageSize;
      };
      setSearch(parsed.search ?? "");
      setFilters(parsed.filters?.length ? parsed.filters : ["all"]);
      setSortKey(parsed.sortKey ?? "score");
      setPageSize(
        EXPLORER_PAGE_SIZES.includes(parsed.pageSize as ExplorerPageSize)
          ? (parsed.pageSize as ExplorerPageSize)
          : 10,
      );
    } catch {
      setSearch("");
      setFilters(["all"]);
      setSortKey("score");
      setPageSize(10);
    }
  }

  const summaryAbortRef = useRef<AbortController | null>(null);
  const summaryJobRef = useRef<string | null>(null);
  const refreshSettledRef = useRef(props.onRefreshSettled);
  const refreshErrorRef = useRef(props.onRefreshError);

  useEffect(() => {
    refreshSettledRef.current = props.onRefreshSettled;
  }, [props.onRefreshSettled]);

  useEffect(() => {
    refreshErrorRef.current = props.onRefreshError;
  }, [props.onRefreshError]);

  useEffect(() => {
    if (hydratedJobRef.current === props.jobId) return;
    const previousJob = hydratedJobRef.current;
    hydratedJobRef.current = props.jobId;
    if (previousJob !== undefined && previousJob !== props.jobId) {
      committedSummaryRef.current = null;
      setSummary(null);
      setProjectionStatus(null);
      setError(null);
      refreshErrorRef.current?.(null);
    }
    if (props.jobId) {
      const keepVisible = committedSummaryRef.current?.jobId === props.jobId;
      if (!keepVisible) {
        setLoading(true);
      }
      startTransition(() => {
        applyExplorerSession(props.jobId);
        setHydratedSessionJobId(props.jobId);
      });
    } else {
      committedSummaryRef.current = null;
      startTransition(() => {
        setSummary(null);
        setError(null);
        setLoading(false);
        setHydratedSessionJobId(null);
      });
      refreshErrorRef.current?.(null);
    }
  }, [props.jobId, summary]);

  const load = useCallback(async () => {
    if (!props.jobId) {
      committedSummaryRef.current = null;
      setSummary(null);
      setProjectionStatus(null);
      setError(null);
      setLoading(false);
      refreshErrorRef.current?.(null);
      return;
    }
    summaryAbortRef.current?.abort();
    const controller = new AbortController();
    summaryAbortRef.current = controller;
    const requestJobId = props.jobId;
    summaryJobRef.current = requestJobId;
    const hasCommittedForJob =
      committedSummaryRef.current != null &&
      committedSummaryRef.current.jobId === requestJobId;
    if (shouldSetFullPageLoadOnFetch(hasCommittedForJob)) {
      setLoading(true);
    }
    const timeout = window.setTimeout(() => controller.abort(), 20_000);
    let ok = false;
    try {
      const res = await fetch(
        `/api/rextora/strategy-search/${encodeURIComponent(requestJobId)}/results-summary`,
        { cache: "no-store", signal: controller.signal },
      );
      const json = await res.json();
      if (summaryJobRef.current !== requestJobId) return;
      if (!json.ok) {
        throw new Error(json.error ?? "탐색 결과 요약을 불러오지 못했습니다.");
      }
      const payload = json.data as
        | (Partial<ResearchResultsSummary> & {
            summary?: ResearchResultsSummary | null;
            resultsProjection?: {
              status?: "complete" | "partial" | "stale" | "unavailable";
              reason?: string | null;
            };
          })
        | null;
      const projectedSummary = payload && "summary" in payload
        ? payload.summary ?? null
        : payload as ResearchResultsSummary | null;
      const nextProjection = payload?.resultsProjection;
      if (nextProjection?.status) {
        setProjectionStatus({
          status: nextProjection.status,
          reason: nextProjection.reason ?? null,
        });
      } else {
        setProjectionStatus(null);
      }
      if (!projectedSummary) {
        committedSummaryRef.current = null;
        setSummary(null);
        const unavailableMessage = nextProjection?.status === "partial"
          ? "저장된 상세 분석 요약이 부분 상태여서 완전한 요약으로 표시하지 않았습니다."
          : "이 탐색 기록에는 저장된 상세 분석 요약이 없습니다. 과거 데이터는 자동 조회하거나 보완하지 않았습니다.";
        setError(unavailableMessage);
        refreshErrorRef.current?.(unavailableMessage);
        return;
      }
      const nextSummary = projectedSummary as ResearchResultsSummary;
      committedSummaryRef.current = nextSummary;
      setSummary(nextSummary);
      setError(null);
      refreshErrorRef.current?.(null);
      ok = true;
    } catch (e) {
      if (summaryJobRef.current !== requestJobId) return;
      const hasCommittedForJob =
        committedSummaryRef.current != null &&
        committedSummaryRef.current.jobId === requestJobId;
      // Superseded or cleanup abort — do not wipe a loaded summary with a timeout error.
      if (e instanceof DOMException && e.name === "AbortError") {
        if (summaryAbortRef.current !== controller) return;
        const message = "결과 요약 로드가 지연되어 중단했습니다. 다시 시도하세요.";
        if (hasCommittedForJob) {
          refreshErrorRef.current?.(message);
        } else {
          setError(message);
        }
        return;
      }
      const message =
        e instanceof Error ? e.message : "탐색 결과 요약 실패";
      if (hasCommittedForJob) {
        refreshErrorRef.current?.(message);
      } else {
        setError(message);
      }
    } finally {
      window.clearTimeout(timeout);
      if (summaryAbortRef.current !== controller) return;
      setLoading(false);
      refreshSettledRef.current?.(ok);
    }
  }, [props.jobId]);

  useEffect(() => {
    if (props.loadEnabled === false) return;
    if (committedSummaryRef.current?.jobId === props.jobId) return;
    const boot = window.setTimeout(() => {
      void load();
    }, 0);
    return () => {
      window.clearTimeout(boot);
      summaryAbortRef.current?.abort();
      summaryAbortRef.current = null;
    };
  }, [load, props.loadEnabled, props.jobId]);

  useEffect(() => {
    if (!props.refreshNonce || props.loadEnabled === false) return;
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [props.refreshNonce, load, props.loadEnabled]);

  useEffect(() => {
    if (!loading || summary || props.loadEnabled === false) return;
    const failsafe = window.setTimeout(() => {
      setLoading(false);
      setError((prev) => prev ?? "결과 요약 로드가 지연되어 중단했습니다.");
    }, 22_000);
    return () => window.clearTimeout(failsafe);
  }, [loading, summary, props.loadEnabled]);

  useEffect(() => {
    if (!sessionKey || hydratedSessionJobId !== props.jobId) return;
    sessionStorage.setItem(
      sessionKey,
      JSON.stringify({ search, filters, sortKey, pageSize }),
    );
  }, [sessionKey, props.jobId, hydratedSessionJobId, search, filters, sortKey, pageSize]);

  const resolvedSummary = summary?.jobId === props.jobId ? summary : null;
  const { onResearchCards } = props;
  useEffect(() => {
    onResearchCards?.(resolvedSummary?.representatives ?? []);
  }, [resolvedSummary, onResearchCards]);

  const pageModel = useMemo(() => {
    if (!resolvedSummary) {
      return filterSortPaginate([], {
        search,
        filters,
        sortKey,
        page,
        pageSize,
      });
    }
    const universe = showAllCandidates
      ? resolvedSummary.representatives
      : decisionShortlist({
          top10: resolvedSummary.top10,
          representatives: resolvedSummary.representatives,
        });
    return filterSortPaginate(universe, {
      search: showAllCandidates ? search : "",
      filters: showAllCandidates ? filters : [],
      sortKey,
      page: showAllCandidates ? page : 1,
      pageSize: showAllCandidates ? pageSize : 10,
    });
  }, [resolvedSummary, search, filters, sortKey, page, pageSize, showAllCandidates]);

  async function promoteOne(iteration: number) {
    if (!props.jobId) return;
    setPromoting(true);
    setBusyIteration(iteration);
    try {
      const res = await fetch(
        `/api/rextora/strategy-search/${encodeURIComponent(props.jobId)}/promote`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ iteration }),
        },
      );
      const json = await res.json();
      props.onMessage?.(
        json.ok
          ? json.data?.alreadyExists
            ? "이미 등록된 전략을 사용합니다."
            : "전략 라이브러리에 등록했습니다."
          : (json.error ?? "등록 실패"),
      );
      await load();
    } finally {
      setPromoting(false);
      setBusyIteration(null);
    }
  }

  async function registerThenBacktest(iteration: number) {
    if (!props.jobId) return;
    setPromoting(true);
    setBusyIteration(iteration);
    try {
      const res = await fetch(
        `/api/rextora/strategy-search/${encodeURIComponent(props.jobId)}/promote`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "register_for_backtest",
            iteration,
          }),
        },
      );
      const json = await res.json();
      if (!json.ok) {
        props.onMessage?.(json.error ?? "등록 실패");
        return;
      }
      props.onMessage?.(
        json.data?.messageKo ??
          (json.data?.reused
            ? "이미 등록된 전략을 사용합니다."
            : "전략 라이브러리에 등록했습니다."),
      );
      await load();
      const href = json.data?.backtestHref as string | undefined;
      if (href) router.push(href);
    } finally {
      setPromoting(false);
      setBusyIteration(null);
    }
  }

  async function promoteTop() {
    if (!props.jobId) return;
    setPromoting(true);
    try {
      const res = await fetch(
        `/api/rextora/strategy-search/${encodeURIComponent(props.jobId)}/promote`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "top", limit: 10 }),
        },
      );
      const json = await res.json();
      const n = Array.isArray(json.data?.promoted)
        ? json.data.promoted.length
        : 0;
      props.onMessage?.(
        json.ok
          ? `상위 전략 ${n}개를 전략 라이브러리에 등록했습니다.`
          : (json.error ?? "일괄 등록 실패"),
      );
      await load();
    } finally {
      setPromoting(false);
    }
  }

  function toggleFilter(id: ExplorerFilterId) {
    setPage(1);
    if (id === "all") {
      setFilters(["all"]);
      return;
    }
    setFilters((prev) => {
      const withoutAll = prev.filter((f) => f !== "all");
      if (withoutAll.includes(id)) {
        const next = withoutAll.filter((f) => f !== id);
        return next.length ? next : ["all"];
      }
      return [...withoutAll, id];
    });
  }

  function resetFilters() {
    setSearch("");
    setFilters(["all"]);
    setSortKey("score");
    setPage(1);
  }

  if (!props.jobId) {
    if (props.presentation === "explorer") {
      return (
        <Card title="후보 비교" data-testid="candidate-comparison-empty">
          <p className="text-base text-slate-200">비교할 탐색 작업이 선택되지 않았습니다.</p>
          <p className="mt-1 text-sm text-slate-300">탐색 이력에서 작업을 선택하면 저장된 후보 지표를 나란히 비교할 수 있습니다.</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Link className="inline-flex min-h-11 items-center rounded-lg bg-emerald-300 px-4 font-semibold text-slate-950" href="/strategy-search">새 탐색 설정</Link>
            <Link className="inline-flex min-h-11 items-center px-2 text-sm text-emerald-200" href="/results?tab=history">탐색 이력 보기 →</Link>
          </div>
        </Card>
      );
    }
    return (
      <Card title="이번 탐색 요약" data-testid="current-research-empty">
        <p className="text-base text-slate-200">선택된 탐색 작업이 없습니다.</p>
        <p className="mt-1 text-sm text-slate-300">탐색 이력에서 작업을 선택하거나 새 탐색 조건을 설정하세요.</p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Link className="inline-flex min-h-11 items-center rounded-lg bg-emerald-300 px-4 font-semibold text-slate-950" href="/strategy-search">탐색 조건 설정</Link>
          <Link className="inline-flex min-h-11 items-center px-2 text-sm text-emerald-200" href="/strategies?expert=1">전략 직접 만들기 →</Link>
        </div>
      </Card>
    );
  }

  if (
    shouldShowInitialSummaryLoading(loading, resolvedSummary != null)
  ) {
    return (
      <Card
        title={props.presentation === "explorer" ? "후보 비교" : "이번 탐색 요약"}
        data-testid={props.presentation === "explorer" ? "candidate-comparison-loading" : "current-research-loading"}
      >
        <EmptyState message={props.presentation === "explorer" ? "비교할 후보 데이터를 불러오는 중입니다…" : "이번 탐색 결과를 불러오는 중입니다…"} />
      </Card>
    );
  }

  if (!resolvedSummary) {
    if (props.presentation === "explorer") {
      return (
        <Card title="후보 비교" data-testid="candidate-comparison-empty">
          <EmptyState
            message="이 탐색 기록에는 후보 비교에 사용할 상세 데이터가 없습니다."
            hint={error ?? "요약 정보만 남아 있거나 상세 분석 결과가 아직 저장되지 않은 기록입니다. 존재하지 않는 후보 순위나 지표는 임의로 생성하지 않습니다."}
          />
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              className="rounded-md border border-slate-600 px-3 py-1.5 text-sm text-slate-100"
              data-testid="candidate-comparison-retry"
              onClick={() => void load()}
            >
              다시 시도
            </button>
            <Link
              className="text-sm text-emerald-300 hover:underline"
              href={`/results?jobId=${encodeURIComponent(props.jobId)}&tab=summary`}
            >
              요약 탭으로 돌아가기
            </Link>
          </div>
        </Card>
      );
    }
    return (
      <Card title="이번 탐색 요약" data-testid="current-research-error">
        <EmptyState message={error ?? "요약을 표시할 수 없습니다."} />
        <div className="mt-3">
          <button
            type="button"
            className="rounded-md border border-slate-600 px-3 py-1.5 text-sm text-slate-100"
            data-testid="current-research-retry"
            onClick={() => void load()}
          >
            다시 시도
          </button>
        </div>
      </Card>
    );
  }

  const summaryForRender = resolvedSummary;

  const c = summaryForRender.counts;
  const recs = summaryForRender.backtestRecommendations;
  const top10 = summaryForRender.top10 ?? [];
  const rankChanges = summaryForRender.top10RankChanges ?? [];
  const activeFilters = filters.filter((f) => f !== "all");
  const top10Visible = top10Expanded ? top10 : top10.slice(0, 3);
  const groupAware = hasAuthoritativeRankingGroups(summaryForRender);
  const groupedRankHistory = groupAware
    ? groupScopedRankHistory({ snapshots: [] })
    : null;
  const decisionTop3 = (() => {
    if (groupAware) return [];
    const map = new Map<
      string,
      { card: ResearchResultCard; titles: string[] }
    >();
    for (const [title, card] of [
      ["최고 수익 전략", summaryForRender.topProfit],
      ["최고 안정 전략", summaryForRender.topStable],
    ] as const) {
      if (!card) continue;
      const current = map.get(card.paramsHash);
      if (current) {
        current.titles.push(title);
        current.card = {
          ...current.card,
          roles: [...new Set([...current.card.roles, ...card.roles])],
        };
      } else {
        map.set(card.paramsHash, { card, titles: [title] });
      }
    }
    return [...map.values()];
  })();

  const stageCounts = [
    { id: "stage-basic", label: "기본 조건 통과", value: c.stageBasicQualified },
    { id: "stage-stability", label: "안정성", value: c.stageStabilityPassed },
    { id: "stage-cost", label: "비용", value: c.stageCostPassed },
    { id: "stage-sample", label: "표본(보통↑)", value: c.stageSampleOk },
    { id: "stage-overfit", label: "민감도 통과", value: c.stageOverfitOk },
    { id: "stage-final", label: "최종 추천", value: c.stageFinalRecommendable },
    { id: "stage-top10", label: "TOP 10", value: c.top10Saved },
  ];
  const presentation = props.presentation ?? "all";
  const showSummary = presentation !== "explorer";
  const showExplorer = presentation !== "summary";
  const primaryCard =
    (!groupAware && decisionTop3[0]?.card) ||
    summaryForRender.topProfit ||
    recs[0] ||
    null;
  const selectedCandidate =
    pageModel.pageRows.find((card) => strategyRowKey(card) === pickedCandidateKey) ??
    pageModel.pageRows[0] ??
    null;
  const reviewTokenCard = props.candidateReviewToken
    ? [
        ...top10,
        ...recs,
        ...summaryForRender.representatives,
        ...summaryForRender.backtestRecommendations,
      ].find((card) => card.reviewToken === props.candidateReviewToken) ?? null
    : null;
  const activeRecDetail = props.candidateIteration ?? reviewTokenCard?.iteration ?? recDetail;
  const overview = groupAware ? [...summaryForRender.representatives] : [...(top10.length ? top10 : recs)];
  if (byTrades) overview.sort((a,b)=>(b.tradeCount ?? -1)-(a.tradeCount ?? -1));
  const inspected = overview.find(row=>strategyRowKey(row)===pickedCandidateKey) ?? overview[0];
  const focus = inspected ?? primaryCard ?? selectedCandidate ?? summaryForRender.representatives[0];
  function profile(card: ResearchResultCard) {
    return <V6FinancialStats scope={summaryForRender.jobId} metrics={[
        ["누적 수익률", card.netReturn, v6Return],
        ["최대 낙폭", card.maxDrawdown, v6Drawdown],
        ["거래 수", card.tradeCount, formatCount],
        ["수익 팩터", card.profitFactor, (n: number|null|undefined) => n?.toFixed(2) ?? "없음"],
      ]}/>;
  }
  const drawerCard =
    activeRecDetail != null
      ? pageModel.pageRows.find(card=>card.iteration===activeRecDetail) ??
        top10.find((card) => card.iteration === activeRecDetail) ??
        recs.find((card) => card.iteration === activeRecDetail) ??
        summaryForRender.representatives.find((card) => card.iteration === activeRecDetail) ??
        null
      : null;

  return (
    <div className="v3-res-research" data-testid="current-research-panel">
      {showSummary ? (
      <>
      <div className="v3-res-summary-stack">
      {(() => {
        const marketIdentity =
          dedupeCustomerParts([
            (summaryForRender.symbols?.length
              ? summaryForRender.symbols.join(", ")
              : summaryForRender.symbol),
            summaryForRender.timeframe,
          ]).join(" · ") || "이름 없는 탐색";
        const statusLine = summaryForRender.outcome?.detailKo;
        const refreshError =
          props.summaryRefresh?.error ??
          (error && resolvedSummary && !props.onRefreshError ? error : null);
        return (
      <section
        id="results-section-outcome"
          className="rx-status"
        data-testid="current-research-outcome"
      >
          <div className="rx-line">
            <div className="rx-outcome-heading">
              <h2>{customerJobStatus(
                summaryForRender.status,
                (summaryForRender as { completionReason?: string | null }).completionReason ??
                  (summaryForRender.outcome as { completionReason?: string | null } | undefined)?.completionReason ??
                  null,
              ) ?? "상태 미확인"} · {
                c.stageFinalRecommendable == null ? "최종 자격 미확인" :
                  c.stageFinalRecommendable > 0 ? "최종 검토 후보 발견" : "추천 보류"
              }</h2>
              <small>{marketIdentity} · 연구 결과이며 실전 승인이 아닙니다.</small>
        {projectionStatus && projectionStatus.status !== "complete" ? (
          <p className="v3-res-maintenance-note" data-testid="results-projection-status" role="status">
            {projectionStatus.status === "partial"
              ? "부분 상세 분석 요약 · 탐색 기록이 더 저장되면 갱신됩니다."
              : projectionStatus.status === "stale"
                ? "저장된 상세 결과가 현재 탐색 기록보다 오래되었습니다. 최신 값으로 확인하지 않았습니다."
                : "상세 분석 요약을 사용할 수 없습니다."}
          </p>
        ) : null}
            </div>
          {props.summaryRefresh ? (
            <button
              type="button"
              className="v3-res-refresh-btn v3-res-touch"
              onClick={props.summaryRefresh.onRefresh}
              data-testid="results-refresh-summary"
              aria-busy={props.summaryRefresh.refreshing}
            >
              <ResultsIcon name="refresh" />
              {props.summaryRefresh.refreshing ? "새로고침 중" : "새로고침"}
            </button>
          ) : null}
          <Button
            size="sm"
            className="v3-res-touch"
            onClick={() => props.onCompareCandidates?.()}
            data-testid="results-open-comparison"
          >
            후보 비교하기
          </Button>
          {primaryCard && isRegisteredCard(primaryCard) ? (
            <Link href={backtestHref(primaryCard)}>
              <Button size="sm" variant="outline" className="v3-res-touch">
                백테스트 준비
              </Button>
            </Link>
          ) : null}
          </div>
        {statusLine && <p className="rx-outcome-detail" data-testid="current-research-outcome-detail">{statusLine}</p>}
        {summaryForRender.symbols && summaryForRender.symbols.length > 1 ? (
          <p className="mt-2 rounded-lg border border-amber-700/50 bg-amber-950/20 px-3 py-2 text-sm text-amber-100" data-testid="multi-market-review-policy">
            여러 시장을 함께 탐색했습니다. 시장별 결과는 후보 상세에서 확인할 수 있지만, 현재 단일 수치 추천과 자동 백테스트 연결은 지원하지 않습니다.
          </p>
        ) : null}
        {refreshError ? (
          <p className="v3-res-refresh-error" data-testid="results-summary-refresh-error" role="status">
            {refreshError}{" "}
            {props.summaryRefresh ? (
              <button
                type="button"
                className="v3-res-link-btn"
                data-testid="results-summary-refresh-retry"
                onClick={props.summaryRefresh.onRetry}
              >
                다시 시도
              </button>
            ) : (
              <button
                type="button"
                className="v3-res-link-btn"
                data-testid="results-summary-refresh-retry"
                onClick={() => void load()}
              >
                다시 시도
              </button>
            )}
          </p>
        ) : null}
          <V6QualificationFlow stages={[["평가", c.evaluatedStrategies],["기본 통과",c.stageBasicQualified],["비용 통과",c.stageCostPassed],["민감도 통과",c.stageOverfitOk],["최종 자격",c.stageFinalRecommendable]]}/>
      </section>
        );
      })()}

        {focus ? <ResultsPerformanceChart cards={[focus]} active={focus} title={aliasOf(focus)}
          metrics={profile(focus)} onDetail={()=>setRecDetail(focus.iteration)}/> : <V6EmptyAnalysis title="저장된 후보가 없습니다"><p>{summaryForRender.outcome?.detailKo}</p></V6EmptyAnalysis>}
      {inspected && <section className="rx-overview-list" data-testid="results-overview-inspector">
        <header><h2>주요 후보 · {overview.length}</h2>
          <button type="button" onClick={props.onCompareCandidates}>전체 비교</button></header>
        <div className="rx-overview-entry rx-entry-head" aria-hidden="true">
          <span>전략</span><button type="button" onClick={()=>setByTrades(!byTrades)}>거래 수 {byTrades ? "↓" : "↕"}</button>
          <span>수익률</span><span>최대 낙폭</span><span>상태</span><span>근거</span>
        </div>
        {overview.slice(0,5).map(card => <div key={strategyRowKey(card)} className="rx-overview-entry"
          data-selected={strategyRowKey(card)===strategyRowKey(inspected)}>
          <button type="button" aria-pressed={strategyRowKey(card)===strategyRowKey(inspected)}
            onClick={()=>setPickedCandidateKey(strategyRowKey(card))}>{aliasOf(card)}</button>
          <span data-label="거래 수">{card.tradeCount ?? "—"}</span><b data-label="수익률">{formatPct(card.netReturn)}</b>
          <span data-label="최대 낙폭">{formatMdd(card.maxDrawdown)}</span><small>{customerRecommendationStatus(card).label}</small>
          <button type="button" onClick={()=>setRecDetail(card.iteration)}>상세</button>
        </div>)}
      </section>}
      <details className="rx-extended-evidence">
      <summary>대표 후보 판단 및 검증 근거</summary>
      <section id="results-section-summary" data-testid="current-research-summary">
        {primaryCard ? (
          (() => {
            const recStatus = customerRecommendationStatus(primaryCard);
            const copy = {
              reasons: customerEvidenceLines(
                [
                  primaryCard.recommendationReason,
                  primaryCard.strongestPoint,
                  summaryForRender.selectionSummary.whyTopSelected[0],
                ],
                3,
              ),
              cautions: customerEvidenceLines(
                [
                  primaryCard.primaryWeakness,
                  primaryCard.whyNotRank1,
                  summaryForRender.selectionSummary.drawdownRiskNote,
                ],
                2,
              ),
            };
            const shown = new Set([...copy.reasons, ...copy.cautions]);
            const extraEvidence = customerEvidenceLines(
              [
                primaryCard.costStatus,
                primaryCard.sampleConfidence,
                primaryCard.robustnessStatus,
                summaryForRender.selectionSummary.tradeConfidenceNote,
                summaryForRender.selectionSummary.costSensitivityNote,
                summaryForRender.selectionSummary.overfittingNote,
                summaryForRender.selectionSummary.whyExcluded[0],
              ],
              6,
            ).filter((line) => !shown.has(line));
            return (
          <article className="v3-res-decision-card" data-testid="results-primary-candidate">
            <div className="v3-res-decision-grid">
              <div className="v3-res-decision-main">
                <p className="v3-res-decision-kicker">대표 후보</p>
                <div className="v3-res-decision-title-row">
                  <h3 className="v3-res-decision-title">{aliasOf(primaryCard)}</h3>
                  <span className="v3-res-decision-badge" data-kind={recStatus.kind}>
                    {recStatus.label}
                  </span>
                </div>
                {(copy.reasons.length > 0 || copy.cautions.length > 0) ? (
                  <div className="v3-res-decision-copy" data-testid="results-why-candidate">
                    {copy.reasons.length > 0 ? (
                      <div className="v3-res-decision-block">
                        <p className="v3-res-decision-block-title">추천 이유</p>
                        <EvidenceList tone="success" items={copy.reasons.slice(0, 3)} />
                      </div>
                    ) : null}
                    {copy.cautions.length > 0 ? (
                      <div className="v3-res-decision-block">
                        <p className="v3-res-decision-block-title">주의할 점</p>
                        <EvidenceList tone="caution" items={copy.cautions.slice(0, 2)} />
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
              <div className="v3-res-decision-metrics-col" aria-label="대표 후보 핵심 지표">
                <div
                  className="v3-res-metric-tile"
                  data-metric="return"
                  data-positive={
                    primaryCard.netReturn != null && primaryCard.netReturn > 0
                      ? "yes"
                      : "no"
                  }
                >
                  <span className="v3-res-metric-tile-icon">
                    <ResultsIcon name="chart" />
                  </span>
                  <b><ResultsMetricValue value={primaryCard.netReturn} scope={summaryForRender.jobId + ":return"} format={formatPct} /></b>
                  <span>수익률</span>
                </div>
                <div className="v3-res-metric-tile" data-metric="drawdown">
                  <span className="v3-res-metric-tile-icon">
                    <ResultsIcon name="shield" />
                  </span>
                  <b><ResultsMetricValue value={primaryCard.maxDrawdown} scope={summaryForRender.jobId + ":mdd"} format={formatMdd} /></b>
                  <span>최대 낙폭</span>
                </div>
                <div className="v3-res-metric-tile" data-metric="trades">
                  <span className="v3-res-metric-tile-icon">
                    <ResultsIcon name="clock" />
                  </span>
                  <b><ResultsMetricValue value={primaryCard.tradeCount} scope={summaryForRender.jobId + ":trades"}
                    format={v => v == null ? "없음" : Math.round(v).toLocaleString("ko-KR")} /></b>
                  <span>거래</span>
                </div>
                <div className="v3-res-metric-tile">
                  <b><ResultsMetricValue value={primaryCard.profitFactor} scope={summaryForRender.jobId + ":pf"}
                    format={v => v == null ? "미확인" : v.toFixed(2)} /></b>
                  <span>수익 팩터</span>
                </div>
              </div>
            </div>
            {extraEvidence.length > 0 ? (
              <details className="v3-res-help v3-res-decision-evidence" data-testid="results-detailed-analysis">
                <summary>근거 더 보기</summary>
                <ul className="v3-res-analysis-body" data-testid="results-customer-evidence">
                  {extraEvidence.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </details>
            ) : null}
          </article>
            );
          })()
        ) : (
          <EmptyState message="표시할 대표 후보가 없습니다." />
        )}
      </section>

        <details data-testid="results-internal-analysis"><summary>검증 단계 · 일괄 등록</summary>
        <div className="v3-res-analysis-body">
          <div className="v3-res-next-row">
            <Button
              size="sm"
              variant="outline"
              className="v3-res-touch"
              disabled={promoting || c.recommendationEligibleStrategies === 0}
              onClick={() => void promoteTop()}
              data-testid="promote-top-batch"
            >
              상위 전략 일괄 등록
            </Button>
            <Link href={`/strategy-search?jobId=${encodeURIComponent(summaryForRender.jobId)}`}>
              <Button size="sm" variant="outline" className="v3-res-touch">
                탐색 화면으로
              </Button>
            </Link>
          </div>
          <div
            className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
            data-testid="current-research-stage-counts"
          >
            {stageCounts.map((s) => (
              <div key={s.id} data-testid={s.id}>
                <Metric label={s.label} value={formatCount(s.value)} />
              </div>
            ))}
          </div>
          <details className="mt-3 text-xs text-slate-500">
            <summary className="cursor-pointer select-none">집계 상세</summary>
            <div
              className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3"
              data-testid="current-research-counts"
            >
              <div data-testid="count-evaluated">
                <Metric label="평가한 전략" value={formatCount(c.evaluatedStrategies)} />
              </div>
              <div data-testid="count-qualified">
                <Metric label="합격 전략" value={formatCount(c.qualifiedStrategies)} />
              </div>
              <div data-testid="count-unique-clustered">
                <Metric
                  label="유사 전략 제거 후"
                  value={formatCount(c.clusteredRepresentatives)}
                />
              </div>
              <div data-testid="count-registered">
                <Metric
                  label="전략 라이브러리 등록"
                  value={formatCount(c.registeredStrategies)}
                />
              </div>
              <div data-testid="count-recommendable">
                <Metric
                  label="추천 검토 가능"
                  value={formatCount(c.recommendationEligibleStrategies)}
                />
              </div>
              <div data-testid="count-backtest-rec">
                <Metric
                  label="백테스트 추천"
                  value={formatCount(c.backtestRecommendedStrategies)}
                />
              </div>
            </div>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <div data-testid="finalized-best-label">
                <Metric
                  label="최종 정리 후 최고"
                  value={formatPct(summaryForRender.finalizedBest?.netReturn)}
                />
                <p className="mt-1">{summaryForRender.finalizedBest?.explanationKo}</p>
              </div>
              <div data-testid="live-best-label">
                <Metric
                  label="실시간 탐색 최고"
                  value={formatPct(summaryForRender.liveSearchBest?.netReturn)}
                />
                <p className="mt-1">{summaryForRender.liveSearchBest?.explanationKo}</p>
              </div>
            </div>
            <p className="mt-2" data-testid="current-research-qualified-note">
              합격 전략 {formatCount(c.qualifiedStrategies)}개는 이번 탐색의 통과 후보입니다.
              전략 라이브러리 등록({formatCount(c.registeredStrategies)}개)과 다릅니다.
            </p>
          </details>
          <details className="mt-3 text-xs text-slate-500">
            <summary className="cursor-pointer select-none">AI 선정 요약</summary>
            <div className="mt-2 grid gap-4 text-sm text-slate-300 md:grid-cols-3">
              <div>
                <div className="font-medium text-slate-100">추천 근거</div>
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  {summaryForRender.selectionSummary.whyTopSelected.slice(0, 3).map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
              </div>
              <div>
                <div className="font-medium text-slate-100">주의할 점</div>
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  <li>{summaryForRender.selectionSummary.tradeConfidenceNote}</li>
                  <li>{summaryForRender.selectionSummary.costSensitivityNote}</li>
                  <li>{summaryForRender.selectionSummary.drawdownRiskNote}</li>
                </ul>
              </div>
              <div>
                <div className="font-medium text-slate-100">다음 행동</div>
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  {summaryForRender.selectionSummary.nextActions.slice(0, 3).map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
              </div>
            </div>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              {summaryForRender.selectionSummary.whyExcluded.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
            <p className="mt-2">편중: {summaryForRender.selectionSummary.overfittingNote}</p>
          </details>
        </div>
        </details>
      </details>
      </div>

      </>
      ) : null}

      {showExplorer ? (
      hasAuthoritativeRankingGroups(summaryForRender) ? null : (
      <section id="results-section-top10" data-testid="results-top10">
        <details className="v3-res-secondary">
          <summary>참고 목록 · 기존 평가 형식 TOP 10</summary>
        <Card title="기존 평가 형식 · TOP 10 숏리스트 · 표시용">
          <p className="mb-3 text-xs text-slate-400" data-testid="results-top10-role">
            기존 평가 형식의 참고 목록입니다. 후보 비교의 자격과 수익을 우선하세요.
          </p>
          {top10.length === 0 ? (
            <EmptyState message="저장된 TOP 10 후보가 없습니다." />
          ) : (
            <div className="space-y-2">
              <div className="hidden overflow-x-auto md:block">
                <table className="results-top10-table w-full min-w-[52rem] text-left text-sm" data-testid="results-top10-table">
                  <thead>
                    <tr className="border-b border-slate-700 text-slate-400">
                      {["순위", "변동", "전략", "패턴 스택", "승률", "수익률", "낙폭", "Sharpe", "견고성", "레버리지", "파라미터 민감도", "신뢰도", "미니 차트", "승격 근거"].map((label) => (
                        <th key={label} scope="col" className="px-2 py-2 font-medium">{label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {top10Visible.map((card, index) => {
                      const movement = rankChanges.find(
                        (entry) => entry.strategyHash === card.paramsHash,
                      );
                      const expanded = activeRecDetail === card.iteration;
                      return (
                        <tr
                          key={strategyRowKey(card)}
                          className="border-b border-slate-800 align-top"
                          data-testid={`top10-row-${index + 1}`}
                        >
                          <td className="px-2 py-2 tabular-nums">{index + 1}</td>
                          <td className="px-2 py-2">{movement?.change ?? "—"}</td>
                          <td className="px-2 py-2">
                            <button
                              type="button"
                              className="text-left font-medium text-slate-100 hover:underline"
                              aria-expanded={expanded}
                              onClick={() =>
                                setRecDetail(expanded ? null : card.iteration)
                              }
                            >
                              {aliasOf(card)}
                            </button>
                          </td>
                          <td className="px-2 py-2">{card.patternStack || card.strategyFamily}</td>
                          <td className="px-2 py-2 tabular-nums">{formatPct(card.winRate)}</td>
                          <td className="px-2 py-2 tabular-nums">{formatPct(card.netReturn)}</td>
                          <td className="px-2 py-2 tabular-nums">{formatMdd(card.maxDrawdown)}</td>
                          <td className="px-2 py-2 tabular-nums">{card.sharpe != null ? card.sharpe.toFixed(2) : "없음"}</td>
                          <td className="px-2 py-2">{card.robustnessStatus}</td>
                          <td className="px-2 py-2">{card.leverageLabel || "—"}</td>
                          <td className="px-2 py-2">{card.jitterPassed == null ? "검증 대기" : card.jitterPassed ? "검증 통과" : "검증 미통과"}</td>
                          <td className="px-2 py-2">{card.confidence || card.sampleConfidence}</td>
                          <td className="px-2 py-2 text-sky-300"><MiniSeries values={card.miniSeries} /></td>
                          <td className="max-w-[16rem] px-2 py-2">{card.recommendationReason}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="grid gap-2 md:hidden" data-testid="results-top10-cards">
                {top10Visible.map((card, index) => (
                  <article
                    key={`mobile-${strategyRowKey(card)}`}
                    className="rounded-xl border border-slate-700/70 bg-slate-950/40 p-3"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <p className="font-semibold text-slate-100">
                        {index + 1}위 · {aliasOf(card)}
                      </p>
                      <Badge tone={card.finalRecommendable ? "success" : "muted"}>
                        {card.eligibilityStatus}
                      </Badge>
                    </div>
                    <p className="mt-1 text-sm text-slate-400">
                      {card.patternStack || card.strategyFamily}
                    </p>
                    <dl className="mt-3 grid grid-cols-3 gap-2 text-sm">
                      <div><dt className="text-xs text-slate-400">수익률</dt><dd>{formatPct(card.netReturn)}</dd></div>
                      <div><dt className="text-xs text-slate-400">최대 낙폭</dt><dd>{formatMdd(card.maxDrawdown)}</dd></div>
                      <div><dt className="text-xs text-slate-400">거래</dt><dd>{card.tradeCount ?? "없음"}</dd></div>
                    </dl>
                    <Button
                      size="sm"
                      variant="outline"
                      className="mt-3"
                      onClick={() => setRecDetail(card.iteration)}
                    >
                      상세 보기
                    </Button>
                  </article>
                ))}
              </div>
              {top10.length > 3 ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setTop10Expanded((value) => !value)}
                  data-testid="results-top10-expand"
                >
                  {top10Expanded ? "상위 3개만 보기" : `전체 ${top10.length}개 보기`}
                </Button>
              ) : null}
            </div>
          )}
        </Card>
        </details>
      </section>
      )
      ) : null}

      {showExplorer ? (
      <>

      <section id="results-raw-candidates" data-testid="results-raw-candidates">
        <div
          className="rx-comparison"
          data-testid="results-candidate-comparison-details"
        >
          <h2 className="rx-section-heading">
            후보 비교
            {showAllCandidates
              ? ` · 전체 후보 ${formatCount(c.clusteredRepresentatives)}개`
              : ` · 추천 후보 ${formatCount(pageModel.total)}개`}
          </h2>
          <div className="border-t border-slate-800 p-4" data-testid="current-research-list">
          <div className="sr-only" hidden={!showAllCandidates}>
            {summaryForRender.symbol ? <span className="v3-res-tag">{summaryForRender.symbol}</span> : null}
            {summaryForRender.timeframe ? <span className="v3-res-tag">{summaryForRender.timeframe}</span> : null}
            {summaryForRender.searchName ? (
              <span className="v3-res-tag">
                {customerCandidateName({
                  name: summaryForRender.searchName,
                  symbol: summaryForRender.symbol,
                  timeframe: summaryForRender.timeframe,
                  fallback: "탐색",
                })}
              </span>
            ) : null}
          </div>
          <div
            className="mb-3 space-y-3"
            data-testid="explorer-toolbar"
          >
            <div className="flex flex-wrap items-center gap-2" hidden={!showAllCandidates}>
              <label className="sr-only" htmlFor="explorer-search">
                전략 검색
              </label>
              <input
                id="explorer-search"
                className="min-w-[12rem] flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
                placeholder="전략 이름"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                data-testid="explorer-search"
              />
              <select
                className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-2 text-sm text-slate-100"
                value={sortKey}
                onChange={(e) => {
                  setSortKey(e.target.value as ExplorerSortKey);
                  setPage(1);
                }}
                aria-label="정렬"
                data-testid="explorer-sort"
              >
                {SORT_OPTIONS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
              <select
                className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-2 text-sm text-slate-100"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value) as ExplorerPageSize);
                  setPage(1);
                }}
                aria-label="페이지 크기"
                data-testid="explorer-page-size"
              >
                {EXPLORER_PAGE_SIZES.map((n) => (
                  <option key={n} value={n}>
                    {n}개씩
                  </option>
                ))}
              </select>
              <Button
                size="sm"
                variant="outline"
                onClick={resetFilters}
                data-testid="explorer-reset-filters"
              >
                필터 초기화
              </Button>
            </div>
            <div className="v3-res-filter-row" data-testid="explorer-filters">
              <Button
                size="sm"
                className="v3-res-touch"
                variant={showAllCandidates ? "outline" : "primary"}
                onClick={() => {
                  setShowAllCandidates(false);
                  setPage(1);
                }}
                data-testid="explorer-decision-mode"
              >
                추천 후보
              </Button>
              <Button
                size="sm"
                className="v3-res-touch"
                variant={showAllCandidates ? "primary" : "outline"}
                onClick={() => {
                  setShowAllCandidates(true);
                  setPage(1);
                }}
                data-testid="explorer-show-all"
              >
                전체 후보 보기
              </Button>
              {showAllCandidates ? FILTER_OPTIONS.filter((o) => PRIMARY_FILTER_IDS.has(o.id)).map((o) => {
                const active =
                  o.id === "all"
                    ? filters.includes("all") || filters.length === 0
                    : filters.includes(o.id);
                return (
                  <Button
                    key={o.id}
                    size="sm"
                    className="v3-res-touch"
                    variant={active ? "primary" : "outline"}
                    onClick={() => toggleFilter(o.id)}
                    aria-pressed={active}
                  >
                    {o.label}
                  </Button>
                );
              }) : null}
            </div>
            <details className="v3-res-disclosure" data-testid="explorer-extra-filters" hidden={!showAllCandidates}>
              <summary>추가 필터</summary>
              <div className="v3-res-filter-row">
                {FILTER_OPTIONS.filter((o) => SECONDARY_FILTER_IDS.has(o.id)).map((o) => {
                  const active = filters.includes(o.id);
                  return (
                    <Button
                      key={o.id}
                      size="sm"
                      variant={active ? "primary" : "outline"}
                      onClick={() => toggleFilter(o.id)}
                      aria-pressed={active}
                    >
                      {o.label}
                    </Button>
                  );
                })}
              </div>
            </details>
            {activeFilters.length > 0 ? (
              <div className="flex flex-wrap gap-1" data-testid="explorer-filter-chips">
                {activeFilters.map((f) => {
                  const label =
                    FILTER_OPTIONS.find((o) => o.id === f)?.label ?? f;
                  return (
                    <button
                      key={f}
                      type="button"
                      className="rounded-full border border-slate-600 bg-slate-900 px-2 py-0.5 text-xs text-slate-200"
                      onClick={() => toggleFilter(f)}
                    >
                      {label} ×
                    </button>
                  );
                })}
              </div>
            ) : null}
            <p
              className="text-xs text-slate-400"
              data-testid="explorer-page-summary"
            >
              총 {formatCount(pageModel.total)}개 중{" "}
              {pageModel.total === 0
                ? "0"
                : `${pageModel.startIndex + 1}–${pageModel.endIndex}`}
              개 표시
            </p>
          </div>
            <div className="rx-pair">
      <ResultsPerformanceChart title={selectedCandidate ? aliasOf(selectedCandidate) : undefined} metrics={selectedCandidate && profile(selectedCandidate)} onDetail={selectedCandidate ? ()=>setRecDetail(selectedCandidate.iteration) : undefined} cards={pageModel.pageRows}
        active={selectedCandidate} compare onSelect={setPickedCandidateKey} highlight={hoverCandidateKey} onHighlight={setHoverCandidateKey}
        selectedKeys={comparisonKeys} onSelectedKeys={setComparisonKeys} />
              <div className="rx-scatter">
                <h3>수익률과 최대 낙폭</h3>
                <p className="rx-series-note" data-testid="scatter-scope">현재 페이지 {pageModel.pageRows.length}개 / 필터 적용 후보 {pageModel.total}개 · 전체 분포가 아닙니다.</p>
      <CandidateReturnDrawdownPlot
        highlight={hoverCandidateKey} onHighlight={setHoverCandidateKey}
        rows={pageModel.pageRows.map((card, index) => ({
          id: strategyRowKey(card),
          netReturn: card.netReturn,
          maxDrawdown: card.maxDrawdown,
          qualified: card.recommendable === true,
          finalRecommendable: card.roles.includes("최종 추천"),
          tradeCount: card.tradeCount,
          selected: selectedCandidate != null && strategyRowKey(selectedCandidate) === strategyRowKey(card),
          label: aliasOf(card),
          rank: pageModel.startIndex + index + 1,
          statusLabel: customerRecommendationStatus(card).label,
        }))}
        onSelect={(id) => setPickedCandidateKey(id)}
      />
              </div>
            </div>
            <details><summary>선택 후보 분석 · 표시 기준</summary>
      {selectedCandidate ? (
        <aside className="v3-res-plot-context" data-testid="scatter-selected-context">
          <div
            key={strategyRowKey(selectedCandidate)}
            className="v3-res-plot-context-body"
          >
            <p className="v3-res-plot-context-kicker">선택한 후보</p>
            <p className="v3-res-plot-context-title">
              {(() => {
                const idx = pageModel.pageRows.findIndex(
                  (row) => strategyRowKey(row) === strategyRowKey(selectedCandidate),
                );
                const rank = idx >= 0 ? pageModel.startIndex + idx + 1 : null;
                const title = aliasOf(selectedCandidate);
                return rank != null ? `#${rank} · ${title}` : title;
              })()}
            </p>
            <span
              className="v3-res-plot-context-status"
              data-kind={customerRecommendationStatus(selectedCandidate).kind}
            >
              {customerRecommendationStatus(selectedCandidate).label}
            </span>
            <dl className="v3-res-plot-context-metrics">
              <div>
                <dt>수익률</dt>
                <dd>{formatPct(selectedCandidate.netReturn)}</dd>
              </div>
              <div>
                <dt>최대 낙폭</dt>
                <dd>{formatMdd(selectedCandidate.maxDrawdown)}</dd>
              </div>
              <div>
                <dt>거래</dt>
                <dd>{selectedCandidate.tradeCount ?? "없음"}</dd>
              </div>
            </dl>
            <div className="v3-res-plot-judgment">
              <p>현재 판단</p>
              <ul>
                <li>{customerRecommendationStatus(selectedCandidate).label}</li>
                {registrationDisplayLabel(selectedCandidate) !== "미등록" ? (
                  <li>{registrationDisplayLabel(selectedCandidate)}</li>
                ) : null}
              </ul>
            </div>
          </div>
        </aside>
      ) : null}
      <p className="v3-res-scale-note" data-testid="candidate-bar-scale">
        현재 표시 후보 내 상대 비교. 막대 길이는 이 목록의 최댓값 대비이며 합격 기준이 아닙니다.
      </p>
              <section
                className="v3-res-legend-bar"
                aria-label="표시 기준"
                data-testid="explorer-display-legend"
              >
                <ul className="v3-res-legend grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
                  {DISPLAY_LEGEND.map((item) => (
                    <li key={item.kind} data-kind={item.kind}>
                      <span className="v3-res-legend-mark" aria-hidden="true">
                        {displayLegendMark(item.kind)}
                      </span>
                      <strong>{item.label}</strong>
                      <span>{item.detail}</span>
                    </li>
                  ))}
                </ul>
              </section>
            </details>

          {pageModel.pageRows.length === 0 ? (
            <EmptyState message="표시할 대표 전략이 없습니다." />
          ) : (
            <>
              <div data-testid="explorer-table">
              <div className="v3-res-compare" data-testid="explorer-mobile-cards">
                <div className="rx-entry rx-entry-head" aria-hidden="true">
                  <span>선택</span>
                  <span>전략</span>
                  <span>수익률</span>
                  <span>최대 낙폭</span>
                  <span>거래 수</span>
                  <span>상태</span>
                  <span>근거</span>
                </div>
                {pageModel.pageRows.map((card) => {
                  const key = strategyRowKey(card);
                  const registrationLabel = registrationDisplayLabel(card, {
                    busy: busyIteration === card.iteration || promoting,
                  });
                  const selected = selectedCandidate != null && strategyRowKey(selectedCandidate) === key;
                  const detailOpen = expandedRow === key;
                  return (
                    <article
                      key={key}
                      data-linked={key === hoverCandidateKey}
                      onPointerEnter={() => setHoverCandidateKey(key)}
                      onPointerLeave={() => setHoverCandidateKey(null)}
                      className={selected ? "v3-res-compare-row is-selected" : "v3-res-compare-row"}
                      data-testid={`research-row-${card.iteration}`}
                      data-mobile-testid={`research-mobile-row-${card.iteration}`}
                    >
                      <div className="rx-entry">
                        <input type="checkbox" aria-label={`${aliasOf(card)} 비교 선택`}
                          checked={selected || comparisonKeys.includes(key)}
                          disabled={selected || (!comparisonKeys.includes(key) && comparisonKeys.filter(k => k !== (selectedCandidate && strategyRowKey(selectedCandidate))).length >= 3)}
                          onChange={e => setComparisonKeys(prev => e.target.checked ? [...prev, key] : prev.filter(k => k !== key))}/>
                        <button type="button" className="rx-entry-name" aria-pressed={selected}
                          onClick={() => { setPickedCandidateKey(key); setComparisonKeys(prev => prev.filter(k => k !== key)); }}>
                          {aliasOf(card)}
                        </button>
                        <span className="rx-entry-value"><small>수익률</small><b>{formatPct(card.netReturn)}</b></span>
                        <span className="rx-entry-value"><small>최대 낙폭</small>{formatMdd(card.maxDrawdown)}</span>
                        <span className="rx-entry-value"><small>거래 수</small>{card.tradeCount ?? "없음"}</span>
                        <span className="rx-entry-status"><small>{customerRecommendationStatus(card).label}</small><small>{registrationLabel}</small></span>
                        <button type="button" className="rx-entry-detail" onClick={() => setRecDetail(card.iteration)}>근거</button>
                      </div>
                      {detailOpen ? (
                        <div className="v3-res-inline-detail" data-testid={`research-mobile-row-${card.iteration}`}>
                          <RowDetail
                            card={card}
                          />
                        </div>
                      ) : null}
                      {selected ? (
                        <details className="v3-res-action v3-res-action-inline" data-testid="candidate-action-area">
                          <summary>후보 작업</summary>
                          <div className="v3-res-action-copy">
                            <strong>{aliasOf(card)}</strong>
                            <span>{customerRecommendationStatus(card).label}</span>
                          </div>
                          {card.symbols && card.symbols.length > 1 ? (
                            <p className="text-xs text-amber-200" data-testid="multi-market-handoff-blocked">
                              시장을 하나 선택한 뒤 해당 시장 기준으로 다시 검증해야 합니다.
                            </p>
                          ) : (
                            <>
                              {isRegisteredCard(card) ? (
                                <Link href={backtestHref(card)}>
                                  <Button size="sm" className="v3-res-touch">새 기간으로 백테스트</Button>
                                </Link>
                              ) : (
                                <Button
                                  size="sm"
                                  className="v3-res-touch"
                                  disabled={busyIteration === card.iteration || promoting}
                                  onClick={() => void registerThenBacktest(card.iteration)}
                                  data-testid="current-research-register-backtest"
                                >
                                  {busyIteration === card.iteration || promoting
                                    ? "등록 중"
                                    : "전략 등록 후 백테스트"}
                                </Button>
                              )}
                              <Button
                                size="sm"
                                variant="outline"
                                className="v3-res-touch"
                                disabled={busyIteration === card.iteration || promoting}
                                onClick={() => void promoteOne(card.iteration)}
                              >
                                전략 등록
                              </Button>
                            </>
                          )}
                          <RowMenu
                            card={card}
                            registered={isRegisteredCard(card)}
                            busy={busyIteration === card.iteration || promoting}
                            onDetail={() => setExpandedRow(detailOpen ? null : key)}
                            onPromote={card.symbols && card.symbols.length > 1
                              ? undefined
                              : () => void promoteOne(card.iteration)}
                          />
                        </details>
                      ) : null}
                    </article>
                  );
                })}
              </div>
              </div>

              <div
                className="mt-3 flex flex-wrap items-center gap-2"
                data-testid="explorer-pagination"
              >
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pageModel.page <= 1}
                  onClick={() => setPage(1)}
                  data-testid="explorer-page-first"
                >
                  처음
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pageModel.page <= 1}
                  onClick={() => setPage(pageModel.page - 1)}
                  data-testid="explorer-page-prev"
                >
                  이전
                </Button>
                <span className="text-xs text-slate-300" data-testid="explorer-page-current">
                  {pageModel.page} / {pageModel.totalPages}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pageModel.page >= pageModel.totalPages}
                  onClick={() => setPage(pageModel.page + 1)}
                  data-testid="explorer-page-next"
                >
                  다음
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pageModel.page >= pageModel.totalPages}
                  onClick={() => setPage(pageModel.totalPages)}
                  data-testid="explorer-page-last"
                >
                  마지막
                </Button>
              </div>
            </>
          )}
          </div>
        </div>
      </section>
      <section id="results-section-rank-history" data-testid="top10-rank-changes">
        {groupAware ? (
          <p
            className="v3-res-rank-note"
            data-testid="rank-history-group-unavailable"
            data-available={groupedRankHistory?.available ? "yes" : "no"}
          >
            <strong>순위 변화 기록</strong>
            <span>현재 그룹 기준의 이전 순위 기록은 아직 제공되지 않습니다.</span>
          </p>
        ) : (
          <Card title="기존 평가 형식 · TOP 10 순위 변동">
            {rankChanges.length === 0 ? (
              <EmptyState message="이번 탐색에서 TOP 10 순위 변동 기록이 없습니다." />
            ) : (
              <ul className="space-y-2 text-sm" data-testid="rank-change-list">
                {rankChanges.map((entry) => {
                  const card = top10.find((candidate) => candidate.paramsHash === entry.strategyHash);
                  return (
                    <li
                      key={`${entry.strategyHash}-${entry.currentRank ?? "x"}-${entry.previousRank ?? "y"}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 px-3 py-2"
                      data-testid={`rank-change-${entry.strategyHash.slice(0, 8)}`}
                    >
                    <span className="text-sm font-medium text-slate-200">
                      {card ? aliasOf(card) : "순위 변동 전략"}
                    </span>
                    <Badge tone={entry.change === "신규 진입" ? "success" : "info"}>
                      {entry.change}
                    </Badge>
                    <span className="text-xs text-slate-300">
                      {entry.previousRank != null ? `${entry.previousRank}위` : "—"} →{" "}
                      {entry.currentRank != null ? `${entry.currentRank}위` : "제외"}
                    </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        )}
      </section>
      </>
      ) : null}

      <V3Drawer
        open={drawerCard != null}
        className={closing ? "rx-drawer rx-exit" : "rx-drawer"}
        onClose={() => {
          if (closing) return;
          const finishClose = () => {
            setClosing(false);
            setExpandedRow(null);
            setRecDetail(null);
            if ((props.candidateIteration != null || props.candidateReviewToken != null) && typeof window !== "undefined") {
              const url = new URL(window.location.href);
              url.searchParams.delete("candidateIteration");
              url.searchParams.delete("candidateReviewToken");
              router.replace(`${url.pathname}${url.search}`, { scroll: false });
            }
          };
          if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
            finishClose();
            return;
          }
          setClosing(true);
          window.setTimeout(finishClose, 220);
        }}
        title={drawerCard ? aliasOf(drawerCard) : "후보 상세"}
        wide
      >
        {drawerCard ? (
          <><ResultsPerformanceChart metrics={profile(drawerCard)} cards={[drawerCard]} active={drawerCard}/>
          {props.isolatedDetailed && <IsolatedDetailedAnalysis key={`${drawerCard.sourceResearchJobId}:${drawerCard.iteration}:${drawerCard.candidateId}`} card={drawerCard}/>}
          <h3>개별 검증 근거</h3>
          <RowDetail card={drawerCard}/>
          <div className="rx-line">
            {drawerCard.symbols && drawerCard.symbols.length > 1 ? "시장 선택 후 검증이 필요합니다." :
              isRegisteredCard(drawerCard) ? <Link href={backtestHref(drawerCard)}>백테스트</Link> :
              <>
                <Button disabled={busyIteration != null || promoting} onClick={()=>void promoteOne(drawerCard.iteration)}>전략 등록</Button>
                <Button disabled={busyIteration != null || promoting} onClick={()=>void registerThenBacktest(drawerCard.iteration)}>등록 후 백테스트</Button>
              </>}
          </div></>
        ) : null}
      </V3Drawer>
    </div>
  );
}
