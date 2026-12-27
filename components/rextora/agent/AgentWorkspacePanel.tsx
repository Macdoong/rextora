"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Layers3, ShieldAlert, Compass, Target, RefreshCw } from "lucide-react";
import type { MissionTimeline } from "@/src/lib/rextora/agent/missionTimeline";
import type { ResearchWorkspaceSummary } from "@/src/lib/rextora/agent/researchWorkspace";
import type { AgentEngineStatusSnapshot } from "@/src/lib/rextora/agent/v2/lifecycle/engineStatusReadModel";
import { MissionTimeline as MissionTimelineView } from "./MissionTimeline";
import { AgentLifecycleActivityFeed } from "./AgentLifecycleActivityFeed";
import { WalkForwardResearchStatus } from "./WalkForwardResearchStatus";
import { AgentResearchJobReport } from "./AgentResearchJobReport";
import { sanitizePrimaryUserText } from "@/src/lib/rextora/agent/v2/reasoning/userVisibleSanitizer";
import { fetchAgentSessionRaw } from "./agentSessionSync";
import {
  formatActivityEventLineKo,
  sanitizeRecentActivityEvents,
  type StrategySearchActivityEvent,
} from "@/src/lib/rextora/strategySearch/activityTelemetry";

interface SearchActivitySnapshot {
  status: string;
  updatedAt: string | null;
  events: StrategySearchActivityEvent[];
}

const SEARCH_STATUS_KO: Record<string, string> = {
  queued: "대기 중",
  running: "실행 중",
  pause_requested: "일시 정지 요청 중",
  cancel_requested: "취소 요청 중",
  cancelling: "취소 처리 중",
  paused: "일시 정지",
  completed: "완료",
  failed: "실패",
  cancelled: "취소됨",
  interrupted: "중단됨",
};

const ENGINE_STATUS_KO: Record<string, string> = {
  ...SEARCH_STATUS_KO,
  pause_requested: "일시 정지 요청 중",
  cancel_requested: "취소 요청 중",
  cancelling: "취소 처리 중",
  risk_halted: "리스크 한도로 중지됨",
  pending_approval: "승인 대기",
  ready: "시작 승인 대기",
  active: "모의매매 중",
  stopped: "중지됨",
};

interface EngineStatusEntry {
  key: string;
  label: string;
  status: string;
  detail: string | null;
  objectiveKo?: string | null;
  jobId?: string;
  href: string;
}

function engineStatusTone(status: string): string {
  if (status === "completed") return "border-emerald-500/20 bg-emerald-950/20 text-emerald-200";
  if (["failed", "risk_halted", "cancelled", "interrupted"].includes(status)) {
    return "border-rose-500/20 bg-rose-950/20 text-rose-200";
  }
  if (["pending_approval", "ready", "paused", "pause_requested", "cancel_requested", "cancelling"].includes(status)) {
    return "border-amber-500/20 bg-amber-950/20 text-amber-100";
  }
  return "border-sky-500/20 bg-sky-950/20 text-sky-100";
}

function hasRunningEngine(statuses: AgentEngineStatusSnapshot | null): boolean {
  if (!statuses) return false;
  return ["queued", "running", "pause_requested", "cancel_requested", "cancelling"]
    .includes(statuses.search?.status ?? "") ||
    statuses.backtest?.status === "running" ||
    statuses.backtest?.status === "queued" ||
    statuses.paper?.status === "active" ||
    statuses.activePaper?.status === "active";
}

function EngineStatusPanel({
  sessionId,
  fallbackSearchJobId,
  onRequestSearchResume,
  onRequestResearchReport,
  onReportPersisted,
  existingReportJobIds,
}: {
  sessionId: string;
  fallbackSearchJobId: string | null;
  onRequestSearchResume?: (prompt: string) => void;
  onRequestResearchReport?: (prompt: string) => void;
  onReportPersisted?: () => Promise<boolean>;
  existingReportJobIds: readonly string[];
}) {
  const [statuses, setStatuses] = useState<AgentEngineStatusSnapshot | null>(null);
  const [hasLoadedEngineStatus, setHasLoadedEngineStatus] = useState(false);
  const [taskSummary, setTaskSummary] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [persistedReportJobIds, setPersistedReportJobIds] = useState<string[]>([]);
  const [error, setError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(false);

  const refresh = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setRefreshing(true);
    try {
      const response = await fetchAgentSessionRaw(
        `/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId)}`,
      );
      const payload = (response.data ?? {}) as {
        ok?: boolean;
        activePaperStatus?: AgentEngineStatusSnapshot["activePaper"] | null;
        session?: {
          conversationTurns?: Array<{
            response?: {
              scope?: { jobId?: unknown } | null;
              researchReport?: unknown;
            } | null;
          }>;
          taskQueueSummary?: {
            summaryKo?: string | null;
            engineStatuses?: AgentEngineStatusSnapshot | null;
          } | null;
        };
      };
      if (!response.ok || !payload.ok) throw new Error("ENGINE_STATUS_UNAVAILABLE");
      if (mountedRef.current) {
        setPersistedReportJobIds([...new Set((payload.session?.conversationTurns ?? []).flatMap((turn) => {
          const jobId = turn.response?.scope?.jobId;
          return turn.response?.researchReport && typeof jobId === "string" && jobId.trim()
            ? [jobId]
            : [];
        }))]);
        const taskStatuses = payload.session?.taskQueueSummary?.engineStatuses ?? {};
        setStatuses({
          ...taskStatuses,
          ...(payload.activePaperStatus
            ? { activePaper: payload.activePaperStatus }
            : {}),
        });
        setHasLoadedEngineStatus(true);
        setTaskSummary(
          typeof payload.session?.taskQueueSummary?.summaryKo === "string"
            ? sanitizePrimaryUserText(payload.session.taskQueueSummary.summaryKo)
            : null,
        );
        setCheckedAt(new Date().toISOString());
        setError(false);
      }
    } catch {
      if (mountedRef.current) setError(true);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setRefreshing(false);
    }
  }, [sessionId]);

  useEffect(() => {
    mountedRef.current = true;
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => {
      window.clearTimeout(timer);
      mountedRef.current = false;
    };
  }, [refresh]);

  useEffect(() => {
    if (!hasRunningEngine(statuses)) return;
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(timer);
  }, [refresh, statuses]);

  const candidateEntries: Array<EngineStatusEntry | null> = [
    statuses?.search ? {
      key: "search",
      label: "전략 탐색",
      status: statuses.search.status,
      detail: statuses.search.progress === null ? null : `완료 반복 ${statuses.search.progress}`,
      objectiveKo: statuses.search.researchObjectiveKo ?? null,
      jobId: statuses.search.id,
      href: `/results?jobId=${encodeURIComponent(statuses.search.id)}`,
    } : null,
    statuses?.backtest ? {
      key: "backtest",
      label: "백테스트",
      status: statuses.backtest.status,
      detail: null,
      href: `/backtest?runId=${encodeURIComponent(statuses.backtest.id)}`,
    } : null,
    statuses?.paper ? {
      key: "paper",
      label: statuses.activePaper && statuses.activePaper.id !== statuses.paper.id
        ? "연결된 모의매매"
        : "모의매매",
      status: statuses.paper.status,
      detail: statuses.paper.exchangeCalled ? "거래소 호출됨" : "실주문 호출 없음",
      href: `/paper-trading?sessionId=${encodeURIComponent(statuses.paper.id)}`,
    } : null,
    statuses?.activePaper && statuses.activePaper.id !== statuses.paper?.id ? {
      key: "active-paper",
      label: "현재 모의매매",
      status: statuses.activePaper.status,
      detail: "실주문 호출 없음",
      href: `/paper-trading?sessionId=${encodeURIComponent(statuses.activePaper.id)}`,
    } : null,
  ];
  const reportJobIds = new Set([...existingReportJobIds, ...persistedReportJobIds]);
  const entries = candidateEntries.filter(
    (item): item is EngineStatusEntry => item !== null,
  );
  const searchActivityJobId = statuses?.search?.id ??
    (hasLoadedEngineStatus ? fallbackSearchJobId : null);
  const refreshAfterTerminalSearch = useCallback(() => {
    void refresh();
  }, [refresh]);

  return (
    <section
      className="rounded-lg border border-slate-800/80 bg-slate-900/45 p-2.5"
      aria-label="연결된 실행 상태"
      data-testid="agent-engine-status"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-slate-200">연결된 실행 상태</p>
          <p className="mt-1 text-[11px] text-slate-500" aria-live="polite">
            {error
              ? "최신 저장된 실행 상태를 확인할 수 없습니다. 아래 표시는 마지막 확인 기록이며, 이 상태에서는 작업 요청을 사용할 수 없습니다."
              : checkedAt
                ? `저장된 엔진 기록 · ${formatCheckedAt(checkedAt)} 확인`
                : "저장된 실행 상태를 확인하는 중입니다."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={refreshing}
          aria-label="연결된 실행 상태 새로고침"
          className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-md border border-slate-700 px-2 text-[11px] text-slate-300 transition-colors hover:border-slate-500 hover:text-white disabled:cursor-wait disabled:opacity-50"
          data-testid="agent-engine-status-refresh"
        >
          <RefreshCw className={`size-3 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
          새로고침
        </button>
      </div>
      {entries.length ? (
        <ul className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3" data-testid="agent-engine-status-list">
          {entries.map((entry) => (
            <li key={entry.key} className={`min-w-0 rounded-md border px-2.5 py-2 text-xs ${engineStatusTone(entry.status)}`}>
              <span className="block text-[10px] opacity-70">{entry.label}</span>
              <span className="mt-0.5 block break-words font-medium" data-testid={`agent-engine-status-${entry.key}`}>
                {ENGINE_STATUS_KO[entry.status] ?? "상태 확인 필요"}
              </span>
              {entry.detail ? <span className="mt-1 block text-[10px] opacity-70">{entry.detail}</span> : null}
              {entry.objectiveKo ? (
                <span
                  className="mt-1 block break-words text-[11px] leading-4 text-slate-300"
                  data-testid="agent-engine-status-search-objective"
                >
                  <span className="text-slate-500">연구 목표 · </span>
                  {sanitizePrimaryUserText(entry.objectiveKo)}
                </span>
              ) : null}
              <Link
                href={entry.href}
                className="mt-1 inline-flex min-h-7 items-center rounded text-[10px] font-medium underline decoration-current/50 underline-offset-2 hover:decoration-current focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
              >
                상세 기록 보기
              </Link>
              {!error && entry.key === "search" && entry.jobId &&
              ["queued", "running", "paused", "interrupted", "pause_requested", "cancel_requested", "cancelling"].includes(entry.status) ? (
                <Link
                  href={`/strategy-search?jobId=${encodeURIComponent(entry.jobId)}`}
                  className="ml-2 inline-flex min-h-8 items-center rounded text-xs font-medium text-sky-200 underline underline-offset-2 focus-visible:outline focus-visible:outline-2"
                  data-testid="agent-search-manage-job"
                >
                  탐색 실행 관리
                </Link>
              ) : null}
              {!error && entry.key === "search" &&
              ["paused", "interrupted"].includes(entry.status) &&
              onRequestSearchResume ? (
                <button
                  type="button"
                  onClick={() => onRequestSearchResume(
                    "현재 저장된 전략 탐색을 재개해줘. 실행 계획만 준비하고, 내가 승인하기 전까지 실행은 시작하지 마.",
                  )}
                  className="ml-2 inline-flex min-h-7 items-center rounded text-[10px] font-medium text-amber-200 underline decoration-amber-400/50 underline-offset-2 hover:text-amber-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                  data-testid="agent-search-resume-plan-request"
                >
                  재개 승인 계획 요청
                </button>
              ) : null}
              {!error && entry.key === "search" && entry.status === "completed" && onRequestResearchReport ? (
                <button
                  type="button"
                  onClick={() => onRequestResearchReport(
                    "이 탐색 결과의 실험 수와 검증 한계를 설명해줘",
                  )}
                  className="ml-2 inline-flex min-h-7 items-center rounded text-[10px] font-medium text-sky-200 underline decoration-sky-400/50 underline-offset-2 hover:text-sky-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                  data-testid="agent-search-report-request"
                >
                  보고서 대화로 질문하기
                </button>
              ) : null}
              {!error && entry.key === "search" &&
              ["completed", "failed", "cancelled", "interrupted"].includes(entry.status) &&
              entry.jobId && !reportJobIds.has(entry.jobId) ? (
                <AgentResearchJobReport
                  jobId={entry.jobId}
                  sessionId={sessionId}
                  onReportPersisted={onReportPersisted}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : !error && checkedAt && !taskSummary ? (
        <p className="mt-2 text-xs text-slate-500">연결된 엔진 정보가 없습니다.</p>
      ) : null}
      {taskSummary ? (
        <p
          className="mt-2 rounded-md border border-slate-800 bg-slate-950/50 px-2.5 py-2 text-xs text-slate-300"
          data-testid="agent-task-summary"
          aria-live="polite"
        >
          AI 작업 · {taskSummary}
        </p>
      ) : null}
      {searchActivityJobId ? (
        <div className="mt-2">
          <SearchActivityFeed
            key={searchActivityJobId}
            jobId={searchActivityJobId}
            onTerminalStatus={
              statuses?.search?.id === searchActivityJobId
                ? undefined
                : refreshAfterTerminalSearch
            }
          />
        </div>
      ) : null}
      {statuses?.activePaper || statuses?.paper ? (
        <PaperMonitoringEvidence paper={statuses.activePaper ?? statuses.paper!} />
      ) : null}
    </section>
  );
}

function formatCheckedAt(value: string | null): string {
  if (!value || !Number.isFinite(Date.parse(value))) return "확인 기록 없음";
  return new Intl.DateTimeFormat("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(value));
}

function formatPaperUsdt(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "기록 없음";
  const formatted = new Intl.NumberFormat("ko-KR", {
    maximumFractionDigits: 2,
  }).format(value);
  return `${value > 0 ? "+" : ""}${formatted} USDT`;
}

function formatPercentagePoints(value: number): string {
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%p`;
}

function formatTrackedPaperEvaluationCount(
  count: number | null,
  trackingStartedAt: string | null,
): string {
  if (!trackingStartedAt || !Number.isFinite(Date.parse(trackingStartedAt))) return "추적 전";
  return Number.isSafeInteger(count) && count! >= 0 ? `${count}회` : "기록 없음";
}

function PaperDrawdownComparison({
  paper,
}: {
  paper: NonNullable<AgentEngineStatusSnapshot["paper"]>;
}) {
  const comparison = paper.drawdownComparison;
  if (!comparison) return null;

  let message: string;
  if (comparison.baselineStatus === "not_linked") {
    message = "연결된 검증 Backtest가 없어 낙폭 편차를 계산하지 않았습니다.";
  } else if (comparison.baselineStatus === "unavailable") {
    message = "연결 Backtest의 소유권·전략 근거를 확인할 수 없어 낙폭 편차를 계산하지 않았습니다.";
  } else if (comparison.backtestMddPct === null) {
    message = "연결 Backtest의 MDD 기록이 없어 낙폭 편차를 계산하지 않았습니다.";
  } else if (comparison.differencePercentagePoints === null) {
    message = `연결 Backtest MDD ${comparison.backtestMddPct.toFixed(2)}% · 완료 거래 기준 Paper 낙폭 자료가 부족해 편차를 계산하지 않았습니다.`;
  } else if (comparison.alert) {
    message = `완료 거래 기준 Paper MDD가 연결 Backtest보다 ${formatPercentagePoints(comparison.differencePercentagePoints)} 높습니다. 검토 신호 기준 ${comparison.alertThresholdPercentagePoints.toFixed(2)}%p 초과입니다. 자동 중지 한도는 아닙니다.`;
  } else {
    message = `완료 거래 기준 Paper MDD와 연결 Backtest MDD의 차이는 ${formatPercentagePoints(comparison.differencePercentagePoints)}입니다. 검토 신호 기준은 ${comparison.alertThresholdPercentagePoints.toFixed(2)}%p 초과이며 자동 중지 한도는 아닙니다.`;
  }

  return (
    <p
      role={comparison.alert ? "alert" : "status"}
      className={`mt-2 rounded border px-2 py-1.5 text-[11px] leading-4 ${
        comparison.alert
          ? "border-amber-500/35 bg-amber-950/30 text-amber-100"
          : "border-slate-800 bg-slate-950/40 text-slate-400"
      }`}
      data-testid="agent-paper-drawdown-comparison"
    >
      {sanitizePrimaryUserText(message)}
    </p>
  );
}

function PaperMonitoringEvidence({
  paper,
}: {
  paper: NonNullable<AgentEngineStatusSnapshot["paper"]>;
}) {
  const hasDrawdown =
    paper.realizedMaxDrawdownPct !== null &&
    Number.isFinite(paper.realizedMaxDrawdownPct) &&
    paper.realizedDrawdownTrackingStartedAt !== null &&
    Number.isFinite(Date.parse(paper.realizedDrawdownTrackingStartedAt));
  const heartbeatWarning = paper.status === "active"
    ? paper.heartbeatFreshness?.state === "delayed"
      ? "모의매매 실행 확인이 지연되었습니다. 세션 상태를 확인하세요."
      : paper.heartbeatFreshness?.state === "missing"
        ? "모의매매 실행 확인 기록이 없습니다. 세션 상태를 확인하세요."
        : paper.heartbeatFreshness?.state === "invalid"
          ? "모의매매 실행 확인 기록을 검증할 수 없습니다. 세션 상태를 확인하세요."
          : null
    : null;

  return (
    <div
      className="mt-2 rounded-md border border-slate-800 bg-slate-950/50 p-2"
      data-testid="agent-paper-monitoring-evidence"
      aria-label="저장된 Paper 성과 증거"
    >
      <p className="text-[10px] font-medium text-slate-400">저장된 Paper 성과</p>
      {heartbeatWarning ? (
        <p
          role="status"
          aria-live="polite"
          data-testid="agent-paper-heartbeat-warning"
          className="mt-1 rounded border border-amber-500/30 bg-amber-950/30 px-2 py-1 text-[11px] leading-4 text-amber-200"
        >
          {heartbeatWarning}
        </p>
      ) : null}
      <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
        <div>
          <dt className="text-slate-500">실현 손익</dt>
          <dd className="text-slate-200" data-testid="agent-paper-realized-pnl">
            {formatPaperUsdt(paper.realizedPnlUsdt)}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">완료 거래</dt>
          <dd className="text-slate-200">
            {paper.tradeCount === null ? "기록 없음" : `${paper.tradeCount}회`}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">미실현 손익</dt>
          <dd className="text-slate-200" data-testid="agent-paper-unrealized-pnl">
            {paper.unrealizedPnlAvailable && paper.unrealizedPnlUsdt !== null &&
              Number.isFinite(paper.unrealizedPnlUsdt)
              ? `${formatPaperUsdt(paper.unrealizedPnlUsdt)} · 저장된 포지션 기준`
              : paper.unrealizedPnlStatus === "market_data_unavailable"
                ? "시장 가격 확인 대기 · 미실현 손익 갱신 보류"
                : paper.unrealizedPnlStatus === "invalid_position_mark"
                  ? "포지션 가격 근거를 확인할 수 없음"
                  : "저장된 포지션 자료 없음"}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">보유 포지션</dt>
          <dd className="text-slate-200" data-testid="agent-paper-open-position-count">
            {paper.openPositionCount == null ? "기록 없음" : `${paper.openPositionCount}개`}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">신호</dt>
          <dd className="text-slate-200">
            {paper.signalCount === null ? "기록 없음" : `${paper.signalCount}회`}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">확정 캔들 평가</dt>
          <dd className="text-slate-200" data-testid="agent-paper-evaluation-count">
            {formatTrackedPaperEvaluationCount(paper.evaluationCount, paper.evaluationTrackingStartedAt)}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">조건 미통과</dt>
          <dd className="text-slate-200" data-testid="agent-paper-rejected-evaluation-count">
            {formatTrackedPaperEvaluationCount(paper.rejectedEvaluationCount, paper.evaluationTrackingStartedAt)}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">실현 최대 낙폭</dt>
          <dd className="text-slate-200" data-testid="agent-paper-realized-drawdown">
            {hasDrawdown
              ? `${paper.realizedMaxDrawdownPct!.toFixed(2)}% · 완료 거래 기준`
              : "기록 부족"}
          </dd>
        </div>
        {paper.drawdownComparison?.baselineStatus === "verified" ? (
          <div>
            <dt className="text-slate-500">연결 Backtest MDD</dt>
            <dd className="text-slate-200" data-testid="agent-paper-backtest-mdd">
              {paper.drawdownComparison.backtestMddPct === null
                ? "기록 없음"
                : `${paper.drawdownComparison.backtestMddPct.toFixed(2)}%`}
              {paper.drawdownComparison.backtestFromDate && paper.drawdownComparison.backtestToDate
                ? ` · ${paper.drawdownComparison.backtestFromDate} ~ ${paper.drawdownComparison.backtestToDate}`
                : ""}
            </dd>
          </div>
        ) : null}
      </dl>
      <PaperDrawdownComparison paper={paper} />
      <p className="mt-1 text-[10px] text-slate-500">
        세션 기록 갱신 {formatCheckedAt(paper.updatedAt)}
        {" · "}
        {paper.heartbeatAt && Number.isFinite(Date.parse(paper.heartbeatAt))
          ? `마지막 실행 확인 ${formatCheckedAt(paper.heartbeatAt)}`
          : "마지막 실행 확인 기록 없음"}
        {paper.realizedDrawdownTrackingStartedAt && hasDrawdown
          ? ` · 낙폭 관측 시작 ${formatCheckedAt(paper.realizedDrawdownTrackingStartedAt)}`
          : ""}
      </p>
    </div>
  );
}

export function SearchActivityFeed({
  jobId,
  onTerminalStatus,
}: {
  jobId: string;
  onTerminalStatus?: () => void;
}) {
  const [snapshot, setSnapshot] = useState<SearchActivitySnapshot | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(false);
  const terminalStatusNotifiedRef = useRef(false);

  const refresh = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setRefreshing(true);
    try {
      const response = await fetch(
        `/api/rextora/strategy-search/${encodeURIComponent(jobId)}`,
        { cache: "no-store", credentials: "same-origin" },
      );
      const payload = (await response.json()) as {
        ok?: boolean;
        data?: {
          id?: unknown;
          status?: unknown;
          updatedAt?: unknown;
          recentActivityEvents?: unknown;
        };
      };
      if (!response.ok || !payload.ok || payload.data?.id !== jobId) {
        throw new Error("SEARCH_ACTIVITY_UNAVAILABLE");
      }
      const jobStatus = typeof payload.data.status === "string"
        ? payload.data.status
        : "unavailable";
      if (mountedRef.current) {
        setSnapshot({
          status: jobStatus,
          updatedAt:
            typeof payload.data.updatedAt === "string" ? payload.data.updatedAt : null,
          events: sanitizeRecentActivityEvents(payload.data.recentActivityEvents),
        });
        setCheckedAt(new Date().toISOString());
        setError(false);
        if (
          !terminalStatusNotifiedRef.current &&
          ["completed", "failed", "cancelled", "interrupted"].includes(jobStatus)
        ) {
          terminalStatusNotifiedRef.current = true;
          onTerminalStatus?.();
        }
      }
    } catch {
      if (mountedRef.current) setError(true);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setRefreshing(false);
    }
  }, [jobId, onTerminalStatus]);

  useEffect(() => {
    mountedRef.current = true;
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => {
      window.clearTimeout(timer);
      mountedRef.current = false;
    };
  }, [refresh]);

  useEffect(() => {
    const status = snapshot?.status;
    if (!status || ![
      "queued",
      "running",
      "pause_requested",
      "cancel_requested",
      "cancelling",
    ].includes(status)) return;
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(timer);
  }, [refresh, snapshot?.status]);

  return (
    <section
      className="rounded-lg border border-slate-800/80 bg-slate-900/45 p-2.5"
      aria-label="탐색 작업 활동"
      data-testid="agent-search-activity"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-slate-200">실제 탐색 기록</p>
          <p className="mt-1 text-[11px] text-slate-500" aria-live="polite">
            {error
              ? "이 작업을 확인할 수 없습니다. 소유 권한 또는 연결 상태를 확인하세요."
              : snapshot
                ? `${SEARCH_STATUS_KO[snapshot.status] ?? "상태 확인 필요"} · 최근 확인 ${formatCheckedAt(checkedAt)}`
                : "저장된 작업 상태를 확인하는 중입니다."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={refreshing}
          className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-md border border-slate-700 px-2 text-[11px] text-slate-300 transition-colors hover:border-slate-500 hover:text-white disabled:cursor-wait disabled:opacity-50"
          aria-label="탐색 기록 새로고침"
          data-testid="agent-search-activity-refresh"
        >
          <RefreshCw className={`size-3 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
          새로고침
        </button>
      </div>
      {snapshot?.events.length ? (
        <ol className="mt-2 space-y-1.5 border-l border-slate-700 pl-3" data-testid="agent-search-activity-events">
          {snapshot.events.slice(-5).reverse().map((event, index) => (
            <li key={`${event.at}-${event.type}-${index}`} className="relative text-xs text-slate-300">
              <span className="absolute -left-[17px] top-1.5 size-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
              <span>{sanitizePrimaryUserText(formatActivityEventLineKo(event))}</span>
              <time className="ml-2 text-[10px] text-slate-500" dateTime={event.at}>
                {formatCheckedAt(event.at)}
              </time>
            </li>
          ))}
        </ol>
      ) : snapshot ? (
        <p className="mt-2 text-xs text-slate-500">저장된 활동 이벤트가 아직 없습니다.</p>
      ) : null}
      {snapshot?.updatedAt ? (
        <p className="mt-2 text-[10px] text-slate-600">
          작업 기록 갱신 {formatCheckedAt(snapshot.updatedAt)}
        </p>
      ) : null}
    </section>
  );
}

interface AgentWorkspacePanelProps {
  timeline: MissionTimeline;
  workspace: ResearchWorkspaceSummary | null;
  sessionId?: string | null;
  fallbackSearchJobId?: string | null;
  onRequestSearchResume?: (prompt: string) => void;
  onRequestResearchReport?: (prompt: string) => void;
  onReportPersisted?: () => Promise<boolean>;
  existingReportJobIds?: readonly string[];
  compact?: boolean;
  variant?: "drawer" | "embedded" | "workspace";
  onClose?: () => void;
}

export function AgentWorkspacePanel({
  timeline,
  workspace,
  sessionId = null,
  fallbackSearchJobId = null,
  onRequestSearchResume,
  onRequestResearchReport,
  onReportPersisted,
  existingReportJobIds = [],
  compact = false,
  variant = "drawer",
  onClose,
}: AgentWorkspacePanelProps) {
  const isWorkspace = variant === "workspace";
  const [inspectorTab, setInspectorTab] = useState<"mission" | "engine" | "events">("mission");
  const searchJobId = workspace?.searchJobId ?? fallbackSearchJobId;

  return (
    <aside
      className={isWorkspace
        ? "space-y-3"
        : "space-y-3 rounded-xl border border-slate-800/80 bg-slate-950/50 p-3"}
      data-testid="agent-workspace-panel"
      aria-label="AI 워크스페이스"
    >
      <div className="flex items-center justify-between gap-2">
        <div className={isWorkspace
          ? "flex items-center gap-2 text-[13px] font-semibold text-[#f1f3f7]"
          : "flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500"}>
          <Layers3 className="size-3.5 text-emerald-400" />
          {isWorkspace ? "연구 컨텍스트 · 실행 검사" : "AI 워크스페이스"}
        </div>
        {isWorkspace && onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label="연구 컨텍스트 닫기"
            data-testid="agent-details-close"
            className="rextora-agent-panel-action"
          >
            닫기
          </button>
        ) : null}
      </div>

      {isWorkspace ? (
        <div className="rx-ins-tabs" role="tablist" aria-label="연구 컨텍스트 탭">
          {([
            ["mission", "미션·단계"],
            ["engine", "실행·모니터"],
            ["events", "근거·이벤트"],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={inspectorTab === key}
              onClick={() => setInspectorTab(key)}
              className={`rx-ins-tab ${inspectorTab === key ? "is-active" : ""}`}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}

      <div className={isWorkspace && inspectorTab !== "mission" ? "rx-report-tab-hidden" : "space-y-3"}>
        <div className={isWorkspace ? "grid gap-2" : "grid gap-2 sm:grid-cols-2"}>
          <div className={isWorkspace ? "rx-ins-section rounded-lg border border-white/[0.08] bg-[#121722] p-3" : "rounded-lg bg-slate-900/60 p-2.5"}>
            <p className={isWorkspace ? "flex items-center gap-1.5 text-[12.5px] font-medium text-[#a0a9b8]" : "flex items-center gap-1 text-[11px] text-slate-500"}>
              <Target className="size-3.5" />
              현재 미션
            </p>
            <p className={isWorkspace ? "mt-1 text-[14px] font-medium text-[#f1f3f7]" : "mt-1 text-sm text-slate-100"} data-testid="agent-workspace-mission">
              {sanitizePrimaryUserText(timeline.currentObjectiveKo)}
            </p>
          </div>
          <div className={isWorkspace ? "rx-ins-section rounded-lg border border-white/[0.08] bg-[#121722] p-3" : "rounded-lg bg-slate-900/60 p-2.5"}>
            <p className={isWorkspace ? "flex items-center gap-1.5 text-[12.5px] font-medium text-[#a0a9b8]" : "flex items-center gap-1 text-[11px] text-slate-500"}>
              <Compass className="size-3.5" />
              라이프사이클
            </p>
            <p className={isWorkspace ? "mt-1 text-[14px] font-medium text-[#f1f3f7]" : "mt-1 text-sm text-slate-100"} data-testid="agent-workspace-lifecycle">
              {sanitizePrimaryUserText(timeline.lifecycleLabelKo)}
              {workspace
                ? ` · ${sanitizePrimaryUserText(workspace.jobsKo)}`
                : ""}
            </p>
          </div>
        </div>

        <MissionTimelineView timeline={timeline} compact={compact} variant={variant} />

        <div className={isWorkspace ? "rounded-lg border border-amber-500/25 bg-amber-950/15 p-3" : "rounded-lg border border-amber-500/20 bg-amber-950/15 p-2.5"}>
          <p className={isWorkspace ? "flex items-center gap-1.5 text-[12.5px] font-semibold text-[#f4c978]" : "flex items-center gap-1 text-[11px] text-amber-200/80"}>
            <ShieldAlert className="size-3.5" />
            차단 · 대기
          </p>
          <ul className={isWorkspace ? "mt-1.5 space-y-1 text-[13px] text-[#c8ced8]" : "mt-1 space-y-1 text-xs text-slate-300"} data-testid="agent-workspace-blockers">
            {timeline.blockersKo.slice(0, 3).map((b) => (
              <li key={b}>{sanitizePrimaryUserText(b)}</li>
            ))}
          </ul>
          {timeline.nextRecommendation ? (
            <p
              className={isWorkspace ? "mt-2 text-[13.5px] font-medium text-[#6ef0c2]" : "mt-2 text-sm font-medium text-emerald-100"}
              data-testid="agent-workspace-next-action"
            >
              다음 행동 ·{" "}
              {sanitizePrimaryUserText(timeline.nextRecommendation.labelKo)}
            </p>
          ) : null}
        </div>

        {(timeline.whyRecommendedKo ||
          timeline.whyRejectedKo ||
          timeline.whyWaitingKo) && (
          <div
            className={isWorkspace ? "space-y-1.5 rounded-lg border border-white/[0.08] bg-[#121722] p-3 text-[13px] text-[#c8ced8]" : "space-y-1.5 rounded-lg bg-slate-900/50 p-2.5 text-xs text-slate-400"}
            data-testid="agent-workspace-explainability"
          >
            {timeline.whyRecommendedKo ? (
              <p>
                <span className={isWorkspace ? "text-[#a0a9b8]" : "text-slate-500"}>왜 추천 · </span>
                {sanitizePrimaryUserText(timeline.whyRecommendedKo)}
              </p>
            ) : null}
            {timeline.whyRejectedKo ? (
              <p>
                <span className={isWorkspace ? "text-[#a0a9b8]" : "text-slate-500"}>왜 거부 · </span>
                {sanitizePrimaryUserText(timeline.whyRejectedKo)}
              </p>
            ) : null}
            {timeline.whyWaitingKo ? (
              <p>
                <span className={isWorkspace ? "text-[#a0a9b8]" : "text-slate-500"}>왜 대기 · </span>
                {sanitizePrimaryUserText(timeline.whyWaitingKo)}
              </p>
            ) : null}
          </div>
        )}
      </div>

      <div className={isWorkspace && inspectorTab !== "events" ? "rx-report-tab-hidden" : "space-y-3"}>
        {sessionId ? (
          <AgentLifecycleActivityFeed
            key={`activity-feed:${sessionId}`}
            sessionId={sessionId}
            variant={variant}
          />
        ) : null}

        {workspace ? (
          <p
            role="status"
            className={`rounded-md border px-2.5 py-2 text-[13px] ${
              workspace.evidenceReadStatus === "unavailable"
                ? "border-rose-500/25 bg-rose-950/20 text-rose-200"
                : workspace.evidenceReadStatus === "partial"
                  ? "border-amber-500/25 bg-amber-950/20 text-amber-100"
                  : isWorkspace
                    ? "border-white/10 bg-[#121722] text-[#c8ced8]"
                    : "border-slate-800 bg-slate-900/40 text-slate-400"
            }`}
            data-testid="agent-workspace-evidence-status"
          >
            {sanitizePrimaryUserText(workspace.evidenceNoteKo)}
          </p>
        ) : null}
      </div>

      <div className={isWorkspace && inspectorTab !== "engine" ? "rx-report-tab-hidden" : "space-y-3"}>
        {workspace?.searchJobId ? (
          <WalkForwardResearchStatus key={`walk-forward:${workspace.searchJobId}`} jobId={workspace.searchJobId} />
        ) : null}

        {sessionId ? (
          <EngineStatusPanel
            key={`engine-status:${sessionId}`}
            sessionId={sessionId}
            fallbackSearchJobId={workspace?.searchJobId ?? fallbackSearchJobId}
            onRequestSearchResume={onRequestSearchResume}
            onRequestResearchReport={onRequestResearchReport}
            onReportPersisted={onReportPersisted}
            existingReportJobIds={existingReportJobIds}
          />
        ) : searchJobId ? (
          <SearchActivityFeed
            key={searchJobId}
            jobId={searchJobId}
          />
        ) : null}
      </div>
    </aside>
  );
}
