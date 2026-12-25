"use client";

import { WorkspaceOverview } from "./WorkspaceOverview";
import Link from "next/link";
import { FirstRunOnboarding } from "../firstRun/FirstRunOnboarding";
import { Suspense, useMemo, useState } from "react";
import { Skeleton } from "@/components/ui/primitives";
import { useAuth } from "@/components/rextora/auth/AuthSessionProvider";
import { authRoleLabelKo } from "@/src/lib/rextora/auth/authPresentation";
import {
  LIVE_DISABLED_LABEL,
  LIVE_ORDERS_BLOCKED_LABEL,
} from "@/src/lib/rextora/live/liveGateOperatorPresentation";
import {
  buildOperatorActionQueue,
  groupOperatorActions,
  operatorActionQueueEmptyCopy,
  type OperatorActionItem,
} from "@/src/lib/rextora/ui/operatorActionQueue";
import { buildOperatorPipeline } from "@/src/lib/rextora/ui/operatorPipeline";
import {
  OPERATOR_EMPTY,
  OPERATOR_LABEL,
  OPERATOR_STATUS,
} from "@/src/lib/rextora/ui/operatorTerminology";
import { resolveNumericMetricState } from "@/src/lib/rextora/ui/dataState";
import { V3Kpi } from "@/components/rextora/v3/V3Kpi";
import { V3PermissionGate } from "@/components/rextora/v3/V3PermissionGate";
import { requestOpenAssistant } from "@/components/rextora/agent/agentPersistence";
import { useOperatorPageContext } from "@/components/rextora/shell/OperatorPageContext";
import {
  paperSessionVisualState,
  resolveExplicitCurrentStrategy,
} from "@/src/lib/rextora/ui/operatorCurrentStrategy";
import {
  formatTodayTradingCostLine,
  hasOperatorSearchResult,
  hasRelevantPaperSession,
  normalizeOperatorQueueCopy,
  resolveOperatorRiskGaugeTone,
  shouldShowOperatorPrimaryAction,
} from "@/src/lib/rextora/ui/operatorCenterPresentation";
import { DashboardActionLink } from "./DashboardActionLink";
import { DashboardPrimaryAction } from "./DashboardPrimaryAction";
import {
  RESEARCH_RECOVERY_HREF,
  dashboardAttentionHiddenCopy,
  dashboardRecoveryViewAllLabel,
  dashboardResearchLifecycleHref,
  dashboardResearchLifecycleLabel,
} from "./dashboardResearchSelection";
import {
  formatDisplayPrice,
  formatLeverageMultiple,
} from "@/src/lib/rextora/displayFormat";
import {
  formatUsdt,
  historyStatusLabel,
  type DashPosition,
  useDashboardData,
} from "./dashboardData";
import {
  CandidateAvailability,
  CountSegments,
  FreshnessPulse,
  LimitGauge,
  OccupancyIndicator,
  PaperStateFlow,
  QueueIndicator,
  ScalarSignedBar,
  StatusDot,
  SystemNodes,
  WinRateRing,
  resolveSystemNodeTone,
} from "./OperatorCenterVisuals";
import { RiskRadialGauge, WorkspaceAtmosphere } from "./WorkspaceV3Visuals";
import {
  formatActionQueuePresentation,
  formatResearchPresentationLabel,
} from "@/src/lib/rextora/ui/workspacePresentationLabels";

type HubTab = "research" | "positions" | "risk";
type QueueFilter = "all" | "review" | "gate";

const OVERVIEW_TIMELINE_CAP = 4;
const OVERVIEW_QUEUE_CAP = 4;

function mapPipelineDataState(
  tone: "completed" | "in_progress" | "waiting" | "blocked" | "needs_review",
): "active" | "done" | "blocked" | "idle" {
  if (tone === "in_progress") return "active";
  if (tone === "completed") return "done";
  if (tone === "blocked" || tone === "needs_review") return "blocked";
  return "idle";
}

function PipelineStageSvg({ id }: { id: string }) {
  if (id === "research") {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <path d="M11 3a8 8 0 1 0 5.3 14l4.2 4.2" />
      </svg>
    );
  }
  if (id === "strategy") {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 12l2 2 4-4M12 2a10 10 0 1 0 10 10" />
      </svg>
    );
  }
  if (id === "backtest") {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 3v18h18M7 15l4-4 3 3 5-6" />
      </svg>
    );
  }
  if (id === "paper") {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 3h6v4l4 9a2 2 0 0 1-1.8 3H6.8A2 2 0 0 1 5 16l4-9V3z" />
      </svg>
    );
  }
  if (id === "approval") {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 11h14v10H5zM7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  );
}

function stageDescription(stepId: string, liveBlockReason?: string | null): string {
  if (stepId === "research") return "자연어 또는 조건 기반 전략 탐색 작업의 진행 상태를 추적합니다.";
  if (stepId === "strategy") return "탐색 및 검증을 통과한 후보 전략을 라이브러리에서 비교합니다.";
  if (stepId === "backtest") return "수수료·슬리피지·Holdout 및 Walk-Forward 검증 결과를 차트로 재현합니다.";
  if (stepId === "paper") return "승인된 전략을 Paper 세션에 배정하면 실시간 시세 기준 가상 체결을 추적합니다.";
  if (stepId === "approval") return liveBlockReason ?? "실전 진입 조건, 승인 게이트 및 위험 한도 충족 여부를 확인합니다.";
  return "소유자 명시 승인 전까지 실제 거래소 주문이 전송되지 않습니다.";
}

export function OperatorCenter() {
  const data = useDashboardData();
  const pageContext = useOperatorPageContext();
  const { user, can } = useAuth();
  const readOnly = !can("research:run") && !can("paper:operate") && !can("backtest:run");
  const roleLabel = authRoleLabelKo(user?.role);

  // V3 exact default tab state: Research active, expandAll false
  const [hubTab, setHubTab] = useState<HubTab>("research");
  const [expandAll, setExpandAll] = useState(false);
  const [selectedStageId, setSelectedStageId] = useState<string>("research");
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [showAllJobs, setShowAllJobs] = useState(false);
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("all");
  const [showAllQueue, setShowAllQueue] = useState(false);
  const [posSourceOpen, setPosSourceOpen] = useState(false);

  const pipeline = useMemo(
    () =>
      buildOperatorPipeline({
        researchLabel: dashboardResearchLifecycleLabel(data.researchSelection),
        researchHref: dashboardResearchLifecycleHref(data.researchSelection),
        completedRecent: data.completedRecent,
        paperName: data.paperName,
        paperSessionStatus: data.paperSessionStatus,
        liveAllowed: data.status?.liveAllowed,
        canStartLive: data.status?.canStartLive,
        liveBlockReason: data.status?.liveBlockReason,
        emergencyActive: data.status?.emergencyActive,
      }),
    [
      data.completedRecent,
      data.paperName,
      data.paperSessionStatus,
      data.researchSelection,
      data.status,
    ],
  );

  const actionItems = useMemo(
    () =>
      buildOperatorActionQueue({
        emergencyActive: data.status?.emergencyActive,
        liveAllowed: data.status?.liveAllowed,
        canStartLive: data.status?.canStartLive,
        liveBlockReason: data.status?.liveBlockReason,
        attentionResearch: data.visibleAttentionResearch,
        completedRecent: data.completedRecent,
        terminalResearch: data.terminalResearch,
        paperSessionStatus: data.paperSessionStatus,
      }),
    [
      data.completedRecent,
      data.terminalResearch,
      data.paperSessionStatus,
      data.status,
      data.visibleAttentionResearch,
    ],
  );

  const filteredActionItems = useMemo(() => {
    if (queueFilter === "all") return actionItems;
    if (queueFilter === "gate") {
      return actionItems.filter(
        (item) =>
          item.source === "live_gate" ||
          item.source === "risk" ||
          item.source === "approval" ||
          item.targetRoute?.startsWith("/live-trading"),
      );
    }
    return actionItems.filter(
      (item) =>
        item.source !== "live_gate" &&
        item.source !== "risk" &&
        item.source !== "approval" &&
        !item.targetRoute?.startsWith("/live-trading"),
    );
  }, [actionItems, queueFilter]);

  // Keep workspace balanced: compact bounded initial slice, prioritize critical/action/live items first
  const visibleActionItems = useMemo<OperatorActionItem[]>(() => {
    if (showAllQueue) return filteredActionItems;
    return filteredActionItems.slice(0, OVERVIEW_QUEUE_CAP);
  }, [filteredActionItems, showAllQueue]);

  const actionGroups = useMemo(
    () => groupOperatorActions(visibleActionItems),
    [visibleActionItems],
  );
  const hiddenQueueCount = Math.max(0, filteredActionItems.length - visibleActionItems.length);
  const emptyActions = operatorActionQueueEmptyCopy();

  const jobsById = useMemo(
    () => new Map(data.jobs.map((job) => [job.id, job])),
    [data.jobs],
  );
  const visibleJobs = useMemo(() => {
    if (showAllJobs) return data.jobs.slice(0, 12);
    return data.jobs.slice(0, OVERVIEW_TIMELINE_CAP);
  }, [data.jobs, showAllJobs]);
  const hiddenJobsCount = Math.max(0, data.jobs.length - visibleJobs.length);

  const currentResearch = data.researchSelection.currentResearch;
  const positions = (Array.isArray(data.status?.positions)
    ? data.status.positions
    : []) as DashPosition[];
  const samplePositions = data.status?.dataProvenance?.positions === "sample";
  const accountEquityUnavailable = data.status?.dataProvenance?.accountEquity === "unavailable";
  const tradeCount = data.status?.todayStats?.trades;
  const explicitStrategy = resolveExplicitCurrentStrategy({
    pageContextStrategyName:
      pageContext && "strategyLabel" in pageContext
        ? pageContext.strategyLabel
        : null,
    pageContextStrategyId: pageContext?.strategyId ?? null,
    paperName: data.paperName,
    paperSessionStatus: data.paperSessionStatus,
    activeStrategyName: data.status?.activeStrategy?.name,
    researchName: currentResearch?.searchName,
  });
  const strategyName = explicitStrategy?.name ?? null;
  const hasSelectedStrategy = Boolean(explicitStrategy);
  const symbolTimeframe =
    pageContext?.symbol || pageContext?.timeframe
      ? `${pageContext.symbol ?? "—"} / ${pageContext.timeframe ?? "—"}`
      : null;
  const equity = accountEquityUnavailable
    ? undefined
    : data.status?.todayStats?.accountEquity ?? data.status?.metrics?.accountEquity;
  const realized = data.status?.todayStats?.realizedPnlUsdt ?? data.status?.metrics?.todayRealizedPnlUsdt;
  const unrealized = samplePositions
    ? undefined
    : data.status?.todayStats?.unrealizedPnlAvailable === false ||
        data.status?.metrics?.todayUnrealizedPnlAvailable === false
      ? undefined
      : data.status?.todayStats?.unrealizedPnlUsdt ?? data.status?.metrics?.todayUnrealizedPnlUsdt;
  const winRate = data.status?.todayStats?.winRate ?? data.status?.metrics?.winRate;
  const pnlLabel = formatUsdt(realized);
  const currentStageId =
    pipeline.find((step) => step.tone === "in_progress")?.id ?? pipeline[0]?.id;
  const inspectedStage =
    pipeline.find((step) => step.id === selectedStageId) ?? pipeline[0];
  const activeStageCount = pipeline.filter(
    (s) => s.tone === "completed" || s.tone === "in_progress",
  ).length;
  const trackProgressWidth = Math.max(120, Math.min(1000, Math.round((activeStageCount / 6) * 1000)));

  const approvalLabel = data.status?.canStartLive
    ? OPERATOR_STATUS.completed
    : data.status?.liveBlockReason ?? OPERATOR_STATUS.waiting;
  const riskSummary = data.status?.emergencyActive
    ? OPERATOR_STATUS.emergency
    : OPERATOR_STATUS.operatingNormal;
  const liveGateLabel = data.status?.canStartLive ? "준비됨" : "차단";
  const paperState = paperSessionVisualState(data.paperSessionStatus);
  const paperSummary =
    data.paperSessionStatus ?? OPERATOR_STATUS.waiting;
  const risk = data.status?.risk;
  const showPrimaryAction = shouldShowOperatorPrimaryAction({
    hasSelectedStrategy,
    primaryAction: data.primaryAction,
  });
  const showResultsAction = hasOperatorSearchResult(
    data.completedRecent,
    data.jobs,
  );
  const showPaperAction = hasRelevantPaperSession(data.paperSessionStatus);
  const riskTone = resolveOperatorRiskGaugeTone({
    riskState: risk?.riskState,
    emergencyActive: data.status?.emergencyActive,
  });
  const riskToneForGauge: "ok" | "warn" | "bad" = riskTone;
  const queueCopy = data.status?.operations?.queueStatusLabel
    ? normalizeOperatorQueueCopy(data.status.operations.queueStatusLabel)
    : OPERATOR_STATUS.waiting;
  const todayTradingCostLine = formatTodayTradingCostLine(
    data.status?.todayStats ?? {},
  );

  const showResearchPane = expandAll || hubTab === "research";
  const showPositionsPane = expandAll || hubTab === "positions";
  const showRiskPane = expandAll || hubTab === "risk";

  const activeJobId = selectedJobId ?? data.jobs[0]?.id ?? null;

  // Compute exposure bar honestly from positions when persisted/real, or neutral idle bar
  const hasMeasurablePositions = !samplePositions && positions.length > 0;
  const exposureSummary = samplePositions
    ? "예시 포지션 표시 중 (실제 익스포저 아님)"
    : positions.length === 0
      ? "열린 포지션 없음 · 현금 대기 100%"
      : `열린 포지션 ${positions.length}건`;

  const marketNodeTone = resolveSystemNodeTone({
    kind: "market",
    lastUpdatedAt: data.status?.lastUpdatedAt,
  });
  const executionNodeTone = resolveSystemNodeTone({
    kind: "execution",
    botStatusLabel: data.status?.botStatusLabel,
  });
  const queueNodeTone = resolveSystemNodeTone({
    kind: "queue",
    queueStatusLabel: data.status?.operations?.queueStatusLabel,
  });
  const apiNodeTone = resolveSystemNodeTone({
    kind: "api",
    loadError: data.error,
    lastUpdatedAt: data.status?.lastUpdatedAt,
  });

  const nodeColor = (tone: "ok" | "warn" | "bad" | "idle") =>
    tone === "bad"
      ? "#eb6674"
      : tone === "warn"
        ? "#e9b456"
        : tone === "ok"
          ? "#1cd898"
          : "#b2bbc9";

  return (
    <div
      className="op-center rextora-dashboard v3-oc ws-v3-center"
      data-testid="lifecycle-dashboard"
      data-operator-center="true"
      data-readonly={readOnly ? "true" : "false"}
    >
      <WorkspaceAtmosphere />

      {data.status?.emergencyActive ? (
        <div className="ws-v3-emergency-bar is-visible" role="alert">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
              <path d="M12 9v4M12 17h.01" />
            </svg>
            <span>{OPERATOR_STATUS.emergency} · 신규 전략 실행·진입이 차단되었습니다.</span>
          </span>
          <Link href="/risk" className="ws-v3-btn ws-v3-btn-sm">
            상태 확인
          </Link>
        </div>
      ) : null}

      {/* Top Page Header matching REXTORA_WORKSPACE_V3.html line 859-869 */}
      <header className="ws-v3-head-row">
        <div>
          <h1>시장과 연구</h1>
          <p className="ws-v3-head-sub">
            실시간 시세 관측과 AI 전략 검증을 한 흐름으로 연결합니다.
          </p>
        </div>
        <div className="ws-v3-head-actions">
          <Link href="/results" className="ws-v3-btn ws-v3-btn-ghost">
            연구 기록
          </Link>
          <Link href="/dashboard?firstRun=1" className="ws-v3-btn ws-v3-btn-ghost">
            시작 안내
          </Link>
          <button
            type="button"
            className="ws-v3-btn ws-v3-btn-primary"
            onClick={() => requestOpenAssistant()}
          >
            AI 트레이딩 직원
          </button>
        </div>
      </header>

      {/* Primary Focal Plane: 1. AI Command Bar, 2. Terminal Split + Watchlist, 3. 5-Col Summary Strip */}
      <WorkspaceOverview data={data} />

      <Suspense fallback={null}>
        <FirstRunOnboarding />
      </Suspense>

      {/* 4. Operations Hub — Exact V3 Tab Structure ("research" default, "전체 한눈에 보기" explicit toggle) */}
      <section className="ws-v3-hub" aria-label="전략 파이프라인 및 운영 관제">
        <div className="ws-v3-hub-header">
          <div className="ws-v3-tab-bar" role="tablist" aria-label="관제 탭">
            <button
              type="button"
              role="tab"
              aria-selected={!expandAll && hubTab === "research"}
              className={`ws-v3-tab-btn${!expandAll && hubTab === "research" ? " is-active" : ""}`}
              onClick={() => {
                setHubTab("research");
                setExpandAll(false);
              }}
            >
              연구 · 파이프라인
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={!expandAll && hubTab === "positions"}
              className={`ws-v3-tab-btn${!expandAll && hubTab === "positions" ? " is-active" : ""}`}
              onClick={() => {
                setHubTab("positions");
                setExpandAll(false);
              }}
            >
              포지션 · 실행
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={!expandAll && hubTab === "risk"}
              className={`ws-v3-tab-btn${!expandAll && hubTab === "risk" ? " is-active" : ""}`}
              onClick={() => {
                setHubTab("risk");
                setExpandAll(false);
              }}
            >
              위험 · 시스템
            </button>
          </div>
          <button
            type="button"
            className={`ws-v3-inline-link${expandAll ? " is-brand" : ""}`}
            aria-pressed={expandAll}
            onClick={() => setExpandAll((v) => !v)}
          >
            {expandAll ? "탭별로 접기" : "전체 한눈에 보기"}
          </button>
        </div>

        {/* Hidden screen-reader operational status facts preserved for safety & test contracts */}
        <section
          className="sr-only"
          data-testid="dashboard-operational-panel"
          aria-label="운영 및 안전 상태 요약"
        >
          <span
            data-testid="dashboard-operational-status"
            data-status={data.error ? "error" : data.initialLoading ? "loading" : "info"}
          >
            {data.error
              ? OPERATOR_EMPTY.loadError
              : data.initialLoading
                ? OPERATOR_EMPTY.loading
                : `${riskSummary} · ${LIVE_ORDERS_BLOCKED_LABEL} · ${roleLabel}`}
          </span>
          <span data-testid="operator-mode">
            {data.status?.modeLabel?.trim() || OPERATOR_STATUS.paperMode}
          </span>
          <span data-testid="operator-system-state">{riskSummary}</span>
          <span data-testid="operator-role-mode">
            {roleLabel}
            {readOnly ? " · 조회 전용" : ""}
          </span>
          <span data-testid="operator-risk-state">{riskSummary}</span>
          <span data-testid="operator-live-state">
            {data.status?.liveAllowed ? OPERATOR_STATUS.liveReady : OPERATOR_STATUS.blocked}
          </span>
        </section>

        {/* TAB 1: Research, Connected Pipeline, Bounded Timeline & Bounded Queue */}
        {showResearchPane ? (
          <div className="ws-v3-hub-pane">
            <div className="ws-v3-pipeline-wrap">
              <div className="ws-v3-section-head" style={{ flexWrap: "wrap", rowGap: 8 }}>
                <h2>
                  전략 검증 파이프라인 ·{" "}
                  <span
                    data-testid="operator-selected-strategy"
                    title={strategyName ?? undefined}
                    style={{ color: "#d0d6e0", fontWeight: 500 }}
                  >
                    {hasSelectedStrategy ? strategyName : OPERATOR_EMPTY.strategy}
                  </span>
                </h2>
                <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                  {showResultsAction ? (
                    <DashboardActionLink href="/results" size="sm" data-testid="dash-open-results">
                      탐색 결과
                    </DashboardActionLink>
                  ) : null}
                  {showPaperAction ? (
                    <DashboardActionLink href="/paper-trading" size="sm" data-testid="dash-open-paper">
                      모의매매 확인
                    </DashboardActionLink>
                  ) : null}
                  {!hasSelectedStrategy ? (
                    <span data-testid="operator-no-strategy">
                      <DashboardActionLink
                        href="/ai-desk"
                        variant="primary"
                        size="lg"
                        className="rextora-dashboard-primary-cta"
                        data-testid="operator-start-search"
                      >
                        AI Desk에서 새 연구 시작
                      </DashboardActionLink>
                    </span>
                  ) : null}
                </div>
              </div>

              <section
                className="op-pipeline"
                aria-label="거래 파이프라인"
                data-testid="operator-pipeline"
              >
                {data.initialLoading ? (
                  <Skeleton className="h-20" />
                ) : (
                  <div className="ws-v3-pipeline-rail-area">
                    <svg
                      className="ws-v3-pipeline-svg-track"
                      viewBox="0 0 1000 6"
                      preserveAspectRatio="none"
                      aria-hidden="true"
                    >
                      <line
                        x1="0"
                        y1="3"
                        x2="1000"
                        y2="3"
                        stroke="rgba(255,255,255,0.09)"
                        strokeWidth="2"
                      />
                      <line
                        x1="0"
                        y1="3"
                        x2={trackProgressWidth}
                        y2="3"
                        stroke="#1cd898"
                        strokeWidth="2"
                        className="ws-v3-track-flow"
                      />
                    </svg>

                    <ol className="op-pipeline-track v3-oc-pipeline ws-v3-pipeline-nodes">
                      {pipeline.map((step) => {
                        const nodeState = mapPipelineDataState(step.tone);
                        const isSelected = inspectedStage?.id === step.id;
                        return (
                          <li key={step.id}>
                            <div
                              className={`ws-v3-p-node${isSelected ? " is-selected" : ""}${step.id === currentStageId ? " is-current" : ""}`}
                              data-state={nodeState}
                            >
                              <button
                                type="button"
                                aria-pressed={isSelected}
                                onClick={() => setSelectedStageId(step.id)}
                                className="ws-v3-p-trigger"
                              >
                                <span className="ws-v3-p-squircle">
                                  <PipelineStageSvg id={step.id} />
                                </span>
                                <span className="ws-v3-p-title">{step.label}</span>
                              </button>
                              <Link
                                href={step.href}
                                className="ws-v3-p-sub"
                                data-testid={step.testId}
                              >
                                {step.status}
                              </Link>
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                )}
              </section>

              {inspectedStage ? (
                <div className="ws-v3-stage-inspector">
                  <div style={{ minWidth: 0, flex: "1 1 320px" }}>
                    <div style={{ fontSize: 13.5, fontWeight: 600, color: "#f1f3f7" }}>
                      {inspectedStage.label}{" "}
                      <span style={{ color: "#98a2b3", fontWeight: 480 }}>
                        · {inspectedStage.status}
                      </span>
                    </div>
                    <div style={{ fontSize: 13.5, color: "#d0d6e0", marginTop: 2 }}>
                      {stageDescription(inspectedStage.id, data.status?.liveBlockReason)}
                    </div>
                    <div
                      className="op-strategy-grid"
                      data-testid="operator-current-strategy"
                      aria-label={OPERATOR_LABEL.currentStrategy}
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: "6px 18px",
                        marginTop: 6,
                        fontSize: 13,
                        color: "#b2bbc9",
                      }}
                    >
                      <span data-testid="dash-current-research">
                        전략{" "}
                        <strong
                          title={strategyName ?? undefined}
                          style={{ color: "#f1f3f7", fontWeight: 560 }}
                        >
                          {hasSelectedStrategy ? strategyName : "—"}
                        </strong>
                      </span>
                      <span>
                        {OPERATOR_LABEL.symbolTimeframe}{" "}
                        <strong style={{ color: "#f1f3f7", fontWeight: 560 }}>
                          {symbolTimeframe ?? OPERATOR_STATUS.unavailable}
                        </strong>
                      </span>
                      <span data-testid="dash-paper-summary">
                        모의매매{" "}
                        <strong style={{ color: "#f1f3f7", fontWeight: 560 }}>
                          {paperSummary}
                        </strong>
                      </span>
                      <span>
                        실전 승인{" "}
                        <strong style={{ color: "#f1f3f7", fontWeight: 560 }}>
                          {approvalLabel}
                        </strong>
                      </span>
                    </div>
                  </div>
                  <Link href={inspectedStage.href} className="ws-v3-btn ws-v3-btn-sm ws-v3-btn-ghost">
                    {inspectedStage.label} 열기 →
                  </Link>
                </div>
              ) : null}
            </div>

            {/* Balanced 2-Column Research Activity Timeline (Left) & Bounded Attention Queue (Right) */}
            <div className="ws-v3-split-2">
              <div style={{ minWidth: 0 }}>
                <div className="ws-v3-section-head" style={{ marginBottom: 10 }}>
                  <h2>
                    최근 탐색 활동{" "}
                    <span className="tnum" style={{ color: "#98a2b3", fontWeight: 500 }}>
                      ({data.jobs.length})
                    </span>
                  </h2>
                  <Link href="/results" className="ws-v3-inline-link is-brand">
                    연구 자산 →
                  </Link>
                </div>
                {data.researchSnapshotStale ? (
                  <p role="status" style={{ fontSize: 13, color: "#e9b456", margin: "0 0 8px" }}>
                    최근 조회한 연구 기록을 표시하고 있습니다. 현재 기록을 확인하는 중입니다.
                  </p>
                ) : null}
                {visibleJobs.length > 0 ? (
                  <>
                    <div className={`ws-v3-timeline-list${showAllJobs ? " is-scrollable" : ""}`}>
                      {visibleJobs.map((job) => {
                        const isExpanded = activeJobId === job.id;
                        const isHold =
                          job.status === "no_recommendation" ||
                          job.pipelineStageLabelKo?.includes("보류");
                        const isFailed = job.status === "failed" || job.status === "cancelled";
                        const isActive = job.executionActive || job.status === "running";
                        const tlStatus = isActive
                          ? "active"
                          : isHold
                            ? "hold"
                            : isFailed
                              ? "failed"
                              : "done";
                        const jobPresentation = formatResearchPresentationLabel({
                          rawName: job.searchName,
                          id: job.id,
                          symbols: job.symbols,
                          timeframe: job.timeframe,
                          status: job.status,
                          createdAt: job.createdAt,
                        });
                        const bestCandidatePresentation = job.currentBestName
                          ? formatResearchPresentationLabel({
                              rawName: job.currentBestName,
                              id: job.id,
                              symbols: job.symbols,
                              timeframe: job.timeframe,
                            })
                          : null;

                        return (
                          <div
                            key={job.id}
                            className={`ws-v3-tl-row${isExpanded ? " is-selected" : ""}`}
                            data-status={tlStatus}
                          >
                            <button
                              type="button"
                              onClick={() => setSelectedJobId(isExpanded ? null : job.id)}
                              className="ws-v3-tl-btn"
                            >
                              <strong
                                className="ws-v3-tl-title"
                                title={jobPresentation.rawIdentifier ?? job.id}
                              >
                                {jobPresentation.displayLabel}
                              </strong>
                              <span
                                className="tnum ws-v3-tl-status"
                                style={{
                                  color:
                                    job.status === "completed"
                                      ? "#1cd898"
                                      : isHold
                                        ? "#e9b456"
                                        : isFailed
                                          ? "#eb6674"
                                          : "#d0d6e0",
                                }}
                              >
                                {job.uniqueEvaluatedCount != null
                                  ? `${job.uniqueEvaluatedCount}개 · `
                                  : ""}
                                {historyStatusLabel(job.status)}
                              </span>
                            </button>
                            {isExpanded ? (
                              <div className="ws-v3-tl-detail">
                                <p style={{ margin: "0 0 6px" }}>
                                  {job.latestWeaknessKo ||
                                    job.pipelineStageLabelKo ||
                                    (bestCandidatePresentation
                                      ? `대표 후보: ${bestCandidatePresentation.displayLabel}`
                                      : "세부 평가 지표와 검증 근거를 확인할 수 있습니다.")}
                                </p>
                                {jobPresentation.isDerived && jobPresentation.rawIdentifier ? (
                                  <p style={{ margin: "0 0 6px", fontSize: 12, color: "#a0a9b8" }}>
                                    식별자: <code>{jobPresentation.rawIdentifier}</code>
                                  </p>
                                ) : null}
                                <Link
                                  href={`${job.status === "completed" ? "/results" : "/strategy-search"}?jobId=${encodeURIComponent(job.id)}`}
                                  className="ws-v3-inline-link is-brand"
                                >
                                  검증 상세 열기 →
                                </Link>
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                    {data.jobs.length > OVERVIEW_TIMELINE_CAP ? (
                      <div className="ws-v3-list-footer">
                        <button
                          type="button"
                          className="ws-v3-inline-link"
                          onClick={() => setShowAllJobs((v) => !v)}
                        >
                          {showAllJobs
                            ? "최근 4건만 보기"
                            : `더보기 (${hiddenJobsCount}건 더 있음)`}
                        </button>
                        <Link href="/results" className="ws-v3-inline-link is-brand">
                          전체 연구 기록 →
                        </Link>
                      </div>
                    ) : null}
                  </>
                ) : (
                  <p style={{ margin: "10px 0", fontSize: 13.5, color: "#b2bbc9" }}>
                    {data.initialLoading
                      ? "연구 기록 로딩 중"
                      : data.error
                        ? "연구 기록 확인 불가"
                        : "아직 탐색 기록이 없습니다."}{" "}
                    <Link href="/strategy-search" className="ws-v3-inline-link is-brand">
                      전략 탐색 열기
                    </Link>
                  </p>
                )}
              </div>

              <div style={{ minWidth: 0 }}>
                <div className="ws-v3-section-head" style={{ marginBottom: 10 }}>
                  <h2>
                    지금 확인할 것{" "}
                    <span className="tnum" style={{ color: "#98a2b3", fontWeight: 500 }}>
                      ({filteredActionItems.length})
                    </span>
                  </h2>
                  <div className="ws-v3-filter-pills" role="group" aria-label="확인 항목 필터">
                    <button
                      type="button"
                      className={`ws-v3-f-pill${queueFilter === "all" ? " is-active" : ""}`}
                      onClick={() => setQueueFilter("all")}
                    >
                      전체
                    </button>
                    <button
                      type="button"
                      className={`ws-v3-f-pill${queueFilter === "review" ? " is-active" : ""}`}
                      onClick={() => setQueueFilter("review")}
                    >
                      검증
                    </button>
                    <button
                      type="button"
                      className={`ws-v3-f-pill${queueFilter === "gate" ? " is-active" : ""}`}
                      onClick={() => setQueueFilter("gate")}
                    >
                      실전 게이트
                    </button>
                  </div>
                </div>

                {readOnly ? (
                  <section
                    className="op-primary-readonly"
                    data-testid="dashboard-primary-action"
                    aria-label="조회 전용"
                    style={{ marginBottom: 10 }}
                  >
                    <p style={{ margin: 0, fontSize: 13, color: "#e9b456", fontWeight: 600 }}>조회 전용</p>
                    <p style={{ margin: "2px 0", fontSize: 14, color: "#f1f3f7" }}>
                      운영 상태를 확인할 수 있습니다.
                    </p>
                    <p style={{ margin: 0, fontSize: 13, color: "#b2bbc9" }}>
                      이 권한에서는 탐색·모의·실전을 시작하지 않습니다.
                    </p>
                  </section>
                ) : showPrimaryAction ? (
                  <div style={{ marginBottom: 10 }}>
                    <V3PermissionGate allowed>
                      <DashboardPrimaryAction
                        initialLoading={data.initialLoading}
                        primaryAction={data.primaryAction}
                      />
                    </V3PermissionGate>
                  </div>
                ) : null}

                <section
                  className="op-actions"
                  data-testid="dash-review-required"
                  aria-label={OPERATOR_LABEL.actionQueue}
                >
                  {data.initialLoading ? (
                    <Skeleton className="h-24" />
                  ) : filteredActionItems.length === 0 ? (
                    <p style={{ color: "#b2bbc9", fontSize: 13.5, margin: "8px 0" }}>
                      {emptyActions.message}
                    </p>
                  ) : (
                    <>
                      <div className={`op-action-groups v3-oc-actions ws-v3-queue-scroll${showAllQueue ? " is-expanded" : ""}`}>
                        {actionGroups.map((group) => (
                          <div
                            key={group.id}
                            className={`op-action-group is-${group.id}`}
                            data-testid={`operator-action-group-${group.id}`}
                          >
                            <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
                              {group.items.map((item) => {
                                const qLabel = formatActionQueuePresentation(item, jobsById);
                                return (
                                  <li key={item.id} className="ws-v3-queue-row">
                                    <div style={{ minWidth: 0 }}>
                                      <p
                                        className="ws-v3-queue-title"
                                        title={qLabel.rawIdentifier ?? item.title}
                                      >
                                        {qLabel.displayTitle}
                                      </p>
                                      <p
                                        className="ws-v3-queue-desc"
                                        title={item.description}
                                      >
                                        {item.description}
                                      </p>
                                    </div>
                                    {item.targetRoute ? (
                                      <Link
                                        href={item.targetRoute}
                                        className="ws-v3-btn ws-v3-btn-sm ws-v3-btn-ghost"
                                        style={{ flex: "none" }}
                                      >
                                        {item.actionLabel ?? "이동"}
                                      </Link>
                                    ) : null}
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        ))}
                      </div>
                      {filteredActionItems.length > OVERVIEW_QUEUE_CAP ? (
                        <div className="ws-v3-list-footer">
                          <button
                            type="button"
                            className="ws-v3-inline-link is-brand"
                            onClick={() => setShowAllQueue((v) => !v)}
                          >
                            {showAllQueue
                              ? "상위 4건만 보기"
                              : `전체 ${filteredActionItems.length}건 보기 (${hiddenQueueCount}건 더 있음)`}
                          </button>
                          <Link href="/results" className="ws-v3-inline-link">
                            연구 자산 →
                          </Link>
                        </div>
                      ) : null}
                    </>
                  )}

                  {dashboardAttentionHiddenCopy(data.attentionHiddenCount) ? (
                    <p
                      style={{ margin: "8px 0 0", fontSize: 13, color: "#b2bbc9" }}
                      data-testid="dash-attention-hidden-count"
                    >
                      {dashboardAttentionHiddenCopy(data.attentionHiddenCount)}
                    </p>
                  ) : null}
                  {data.attentionHiddenCount > 0 ? (
                    <Link
                      href={RESEARCH_RECOVERY_HREF}
                      className="ws-v3-inline-link is-brand"
                      data-testid="dash-attention-view-all"
                      style={{ marginTop: 6 }}
                    >
                      {dashboardRecoveryViewAllLabel()}
                    </Link>
                  ) : null}
                </section>
              </div>
            </div>
          </div>
        ) : null}

        {/* TAB 2: Positions, Exposure, Borderless 6-KPI Strip & Execution Monitor */}
        {showPositionsPane ? (
          <div className="ws-v3-hub-pane">
            {/* Compact Exposure + Inline Provenance Trigger (Replaces bulky full-width yellow box) */}
            <div>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 8,
                  fontSize: 13.5,
                  color: "#d0d6e0",
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span>실행 익스포저 밸런스</span>
                  {samplePositions || accountEquityUnavailable ? (
                    <span className="ws-v3-prov-wrap">
                      <button
                        type="button"
                        className="ws-v3-prov-trigger"
                        aria-expanded={posSourceOpen}
                        onClick={() => setPosSourceOpen((v) => !v)}
                      >
                        예시·미확인 출처 ⓘ
                      </button>
                      {posSourceOpen ? (
                        <div className="ws-v3-popover-panel" style={{ top: "calc(100% + 6px)", bottom: "auto" }} role="region" aria-label="계좌 포지션 출처 안내">
                          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6, paddingBottom: 6, borderBottom: "1px solid rgba(255,255,255,0.08)" }}>
                            <strong style={{ fontSize: 13.5 }}>데이터 출처 안내</strong>
                            <button type="button" className="ws-v3-inline-link" onClick={() => setPosSourceOpen(false)}>닫기</button>
                          </div>
                          <p style={{ margin: 0, fontSize: 13, color: "#d0d6e0" }}>
                            저장된 Paper 포지션이나 확인 가능한 잔고가 없을 때 실제 계정 값으로 가장하지 않습니다.
                          </p>
                        </div>
                      ) : null}
                    </span>
                  ) : null}
                </span>
                <span className="tnum" style={{ color: "#b2bbc9" }}>{exposureSummary}</span>
              </div>
              <div className="ws-v3-exp-track">
                <div
                  className="ws-v3-exp-long"
                  style={{ width: hasMeasurablePositions ? "50%" : "0%" }}
                />
                <div
                  className="ws-v3-exp-idle"
                  style={{ width: hasMeasurablePositions ? "50%" : "100%" }}
                />
              </div>
              {samplePositions || accountEquityUnavailable ? (
                <p
                  className="ws-v3-inline-provenance"
                  data-testid="operator-data-provenance"
                  aria-label="거래 데이터 출처 안내"
                >
                  <strong style={{ color: "#e9b456", fontWeight: 600 }}>예시 또는 미확인 거래 데이터</strong>
                  <span aria-hidden="true"> · </span>
                  {samplePositions
                    ? "저장된 Paper 포지션이 없어 예시 포지션이 표시되며 실제 모의매매·연구 증거가 아닙니다. "
                    : ""}
                  {accountEquityUnavailable
                    ? "확인 가능한 Paper 세션 또는 계정 잔고가 없어 계좌 자산은 실제 값으로 표시하지 않습니다."
                    : ""}
                </p>
              ) : null}
            </div>

            <div className="v3-oc-kpis ws-v3-kpi-strip" data-testid="operator-trading">
              <V3Kpi
                label="계좌 자산"
                value={formatUsdt(equity)}
                helper={accountEquityUnavailable ? "확인 가능한 잔고 없음" : "전체 계정 기준"}
                visual={
                  <span className="v3-oc-kpi-vis sr-only" aria-hidden="true">
                    <StatusDot tone={equity == null ? "idle" : "ok"} label={equity == null ? "확인 불가" : "잔고"} />
                  </span>
                }
              />
              <V3Kpi
                label="오늘 실현 손익"
                value={pnlLabel}
                helper={todayTradingCostLine ?? "전체 계정 기준"}
                visual={
                  <span className="v3-oc-kpi-vis sr-only" aria-hidden="true">
                    {Number.isFinite(risk?.usagePct) ? (
                      <LimitGauge current={risk?.usagePct} limit={100} tone={riskTone} />
                    ) : (
                      <ScalarSignedBar value={realized} />
                    )}
                  </span>
                }
              />
              <V3Kpi
                label="미실현 손익"
                value={formatUsdt(unrealized)}
                visual={
                  <span className="v3-oc-kpi-vis sr-only" aria-hidden="true">
                    <ScalarSignedBar value={unrealized} />
                  </span>
                }
              />
              <V3Kpi
                label="오늘 거래"
                value={
                  tradeCount == null || tradeCount === 0 ? (
                    <span data-testid="operator-zero-trades" aria-label={OPERATOR_EMPTY.trades}>
                      0
                    </span>
                  ) : (
                    `${tradeCount}건`
                  )
                }
                visual={
                  <span className="v3-oc-kpi-vis sr-only" aria-hidden="true">
                    {Number.isFinite(risk?.maxDailyTrades) ? (
                      <LimitGauge current={tradeCount ?? risk?.dailyTrades} limit={risk?.maxDailyTrades} tone={riskTone} />
                    ) : (
                      <CountSegments value={tradeCount} />
                    )}
                  </span>
                }
              />
              <V3Kpi
                label="오늘 승률"
                value={tradeCount === 0 || winRate == null ? "—" : `${winRate}%`}
                visual={
                  <span className="v3-oc-kpi-vis sr-only" aria-hidden="true">
                    <WinRateRing value={winRate} tradeCount={tradeCount} />
                  </span>
                }
              />
              <V3Kpi
                label="모의매매 상태"
                value={data.paperSessionStatus ?? OPERATOR_STATUS.waiting}
                helper={paperSummary}
                visual={
                  <span className="v3-oc-kpi-vis sr-only" aria-hidden="true">
                    <PaperStateFlow state={paperState} />
                  </span>
                }
              />
            </div>

            <div className="ws-v3-split-2">
              <section data-testid="operator-current-position" aria-label="현재 포지션">
                <div className="ws-v3-section-head" style={{ marginBottom: 8 }}>
                  <h2>현재 포지션</h2>
                  {samplePositions ? (
                    <span style={{ fontSize: 13, color: "#e9b456" }}>예시 데이터</span>
                  ) : null}
                </div>
                {positions.length === 0 ? (
                  <div style={{ padding: "12px 0", color: "#b2bbc9", fontSize: 14 }}>
                    {OPERATOR_EMPTY.positions}
                  </div>
                ) : (
                  <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
                    {positions.slice(0, 4).map((row, index) => (
                      <li
                        key={`${row.symbol ?? "pos"}-${index}`}
                        style={{
                          padding: "10px 0",
                          borderBottom: "1px solid rgba(255,255,255,0.08)",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 10,
                          }}
                        >
                          <div>
                            <strong style={{ fontWeight: 620, color: "#f1f3f7" }}>
                              {row.symbol ?? "—"}
                            </strong>
                            <span style={{ fontSize: 13, color: "#b2bbc9", marginLeft: 8 }}>
                              {row.side ?? "—"} · 레버리지 {row.leverage == null ? "—" : `${row.leverage}x`}
                            </span>
                          </div>
                          <b
                            className={`tnum ${
                              row.markFresh === false
                                ? ""
                                : Number(row.unrealizedPnl) < 0
                                  ? "is-down-txt"
                                  : Number(row.unrealizedPnl) > 0
                                    ? "is-up-txt"
                                    : ""
                            }`}
                          >
                            {row.markFresh === false ? "가격 확인 대기" : formatUsdt(row.unrealizedPnl)}
                          </b>
                        </div>
                        <div
                          className="tnum"
                          style={{
                            display: "flex",
                            flexWrap: "wrap",
                            gap: "6px 14px",
                            fontSize: 13,
                            color: "#b2bbc9",
                            marginTop: 4,
                          }}
                        >
                          <span>
                            손익률{" "}
                            {row.markFresh === false || row.pnlPct == null
                              ? "확인 대기"
                              : `${row.pnlPct.toFixed(2)}%`}
                          </span>
                          <span>진입 {formatDisplayPrice(row.entryPrice)}</span>
                          <span>
                            현재{" "}
                            {row.markFresh === false ? "확인 대기" : formatDisplayPrice(row.currentPrice)}
                          </span>
                          <span>{row.protectionLabel ?? "보호 없음"}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section data-testid="operator-execution-monitor" aria-label="시장 및 실행">
                <div className="ws-v3-section-head" style={{ marginBottom: 8 }}>
                  <h2>시장 · 실행 모니터</h2>
                  <span style={{ fontSize: 13, color: "#98a2b3" }}>실시간 상태</span>
                </div>
                <div className="ws-v3-kv-grid-2 v3-oc-ops-grid">
                  <div className="ws-v3-kv-cell">
                    <span>감시 종목</span>
                    <b className="tnum">
                      {
                        resolveNumericMetricState({
                          loading: data.initialLoading,
                          error: data.error,
                          value: data.status?.operations?.watchedSymbolCount,
                        }).display
                      }
                    </b>
                    <span className="sr-only">
                      <CountSegments value={data.status?.operations?.watchedSymbolCount} />
                    </span>
                  </div>
                  <div className="ws-v3-kv-cell">
                    <span>진입 가능 후보</span>
                    <b className="tnum">
                      {
                        resolveNumericMetricState({
                          loading: data.initialLoading,
                          error: data.error,
                          value: data.status?.operations?.eligibleCandidateCount,
                        }).display
                      }
                    </b>
                    <span className="sr-only">
                      <CandidateAvailability value={data.status?.operations?.eligibleCandidateCount} />
                    </span>
                  </div>
                  <div className="ws-v3-kv-cell">
                    <span>열린 포지션</span>
                    <b className="tnum">
                      {!data.status && data.error ? (
                        "확인 불가"
                      ) : !data.status && data.initialLoading ? (
                        "조회 중"
                      ) : positions.length === 0 ? (
                        <span data-testid="operator-zero-positions" aria-label={OPERATOR_EMPTY.positions}>
                          0
                        </span>
                      ) : Number.isFinite(risk?.maxPositions) ? (
                        `${positions.length} / ${risk?.maxPositions}`
                      ) : (
                        `${positions.length}건`
                      )}
                    </b>
                    <span className="sr-only">
                      <OccupancyIndicator
                        value={data.status?.operations?.openPositionCount ?? positions.length}
                        limit={risk?.maxPositions}
                      />
                    </span>
                  </div>
                  <div className="ws-v3-kv-cell">
                    <span>실행 큐</span>
                    <b>{queueCopy}</b>
                    <span className="sr-only">
                      <QueueIndicator label={queueCopy} />
                    </span>
                  </div>
                  <div className="ws-v3-kv-cell v3-oc-metric--wide">
                    <span>마지막 갱신</span>
                    <b className="tnum">
                      {data.status?.lastUpdatedAt
                        ? new Date(data.status.lastUpdatedAt).toLocaleTimeString("ko-KR", {
                            hour: "2-digit",
                            minute: "2-digit",
                          })
                        : OPERATOR_STATUS.waiting}
                    </b>
                    <span className="sr-only">
                      <FreshnessPulse updatedAt={data.status?.lastUpdatedAt} />
                    </span>
                  </div>
                  <div className="ws-v3-kv-cell">
                    <span>실행 상태</span>
                    <b>{data.status?.botStatusLabel ?? OPERATOR_STATUS.waiting}</b>
                  </div>
                </div>
              </section>
            </div>
          </div>
        ) : null}

        {/* TAB 3: Exact V3 Radial Risk Grid, Equal 4-Col Inline System Strip & 1-Row AI Strip */}
        {showRiskPane ? (
          <div className="ws-v3-hub-pane">
            <section
              data-testid="dash-live-summary"
              aria-label="위험 및 실전 준비"
            >
              <div className="ws-v3-section-head" style={{ marginBottom: 10, flexWrap: "wrap", rowGap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <h2>위험 한도 및 실전 게이트</h2>
                  <span
                    style={{
                      fontSize: 13,
                      fontWeight: 620,
                      color: data.status?.emergencyActive ? "#eb6674" : "#1cd898",
                    }}
                  >
                    {risk?.riskState ?? riskSummary}
                  </span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 13, color: "#b2bbc9" }}>
                    실전 게이트{" "}
                    <strong style={{ color: data.status?.canStartLive ? "#1cd898" : "#eb6674" }}>
                      {liveGateLabel}
                    </strong>{" "}
                    · 승인 <strong style={{ color: "#e9b456" }}>{approvalLabel}</strong>
                  </span>
                  <Link href="/risk" className="ws-v3-inline-link">
                    위험 관리 →
                  </Link>
                  <Link href="/live-trading" className="ws-v3-inline-link is-brand" data-testid="dash-open-live">
                    실전 진입 →
                  </Link>
                </div>
              </div>

              {data.initialLoading ? (
                <Skeleton className="h-20" />
              ) : (
                <>
                  <div className="v3-oc-risk-grid ws-v3-risk-grid">
                    <RiskRadialGauge
                      label="일 손실"
                      valueText={
                        risk?.currentDailyLossPct == null
                          ? "—"
                          : `${risk.currentDailyLossPct}% / ${risk.dailyLossLimitPct ?? "—"}%`
                      }
                      current={risk?.usagePct}
                      limit={100}
                      tone={risk?.usagePct == null ? "idle" : riskToneForGauge}
                      statusLabel={
                        risk?.usagePct == null ? "미측정" : riskTone === "bad" ? "차단" : riskTone === "warn" ? "주의" : "안전"
                      }
                    />
                    <RiskRadialGauge
                      label="계좌 낙폭"
                      valueText={
                        risk?.accountDrawdownPct == null
                          ? "—"
                          : `${risk.accountDrawdownPct}% / ${risk.accountLossLimitPct ?? "—"}%`
                      }
                      current={risk?.accountDrawdownPct}
                      limit={risk?.accountLossLimitPct}
                      tone={risk?.accountDrawdownPct == null ? "idle" : riskToneForGauge}
                      statusLabel={
                        risk?.accountDrawdownPct == null ? "미측정" : riskTone === "bad" ? "주의" : "안전"
                      }
                    />
                    <RiskRadialGauge
                      label="포지션 한도"
                      valueText={`${samplePositions ? "예시" : risk?.openPositions ?? positions.length} / ${risk?.maxPositions ?? "—"}`}
                      current={samplePositions ? null : (risk?.openPositions ?? positions.length)}
                      limit={risk?.maxPositions}
                      tone={samplePositions ? "idle" : riskToneForGauge}
                      statusLabel={samplePositions ? "예시" : "안전"}
                    />
                    <RiskRadialGauge
                      label="레버리지"
                      valueText={`${formatLeverageMultiple(risk?.currentLeverage)} / ${formatLeverageMultiple(risk?.maxLeverage)}`}
                      current={risk?.currentLeverage}
                      limit={risk?.maxLeverage}
                      tone={risk?.currentLeverage == null ? "idle" : riskToneForGauge}
                      statusLabel={risk?.currentLeverage == null ? "미측정" : "한도 내"}
                    />
                    <RiskRadialGauge
                      label="연속 손실"
                      valueText={`${risk?.consecutiveLosses ?? "—"} / ${risk?.consecutiveLossLimit ?? "—"}`}
                      current={risk?.consecutiveLosses}
                      limit={risk?.consecutiveLossLimit}
                      tone={risk?.consecutiveLosses == null ? "idle" : riskToneForGauge}
                      statusLabel={risk?.consecutiveLosses == null ? "미측정" : "안전"}
                    />
                    <RiskRadialGauge
                      label="일 거래 한도"
                      valueText={`${risk?.dailyTrades ?? tradeCount ?? "—"} / ${risk?.maxDailyTrades ?? "—"}`}
                      current={risk?.dailyTrades ?? tradeCount}
                      limit={risk?.maxDailyTrades}
                      tone={(risk?.dailyTrades ?? tradeCount) == null ? "idle" : riskToneForGauge}
                      statusLabel={(risk?.dailyTrades ?? tradeCount) == null ? "미측정" : "안전"}
                    />
                  </div>

                  <div className="sr-only" aria-hidden="true">
                    <LimitGauge current={risk?.usagePct} limit={100} tone={riskTone} />
                    <LimitGauge current={risk?.accountDrawdownPct} limit={risk?.accountLossLimitPct} invert tone={riskTone} />
                    {!samplePositions ? (
                      <LimitGauge current={risk?.openPositions ?? positions.length} limit={risk?.maxPositions} tone={riskTone} />
                    ) : null}
                    <LimitGauge current={risk?.currentLeverage} limit={risk?.maxLeverage} tone={riskTone} />
                    <LimitGauge current={risk?.consecutiveLosses} limit={risk?.consecutiveLossLimit} tone={riskTone} />
                    <LimitGauge current={risk?.dailyTrades ?? tradeCount} limit={risk?.maxDailyTrades} tone={riskTone} />
                  </div>

                  <p style={{ margin: "10px 0 0", fontSize: 13, color: "#98a2b3" }}>
                    승인 조건과 현재 차단 이유를 확인하세요.
                  </p>
                </>
              )}
            </section>

            {/* Balanced 4-Column Inline System Status Strip matching REXTORA_WORKSPACE_V3.html line 1196-1202 */}
            <section className="op-health" aria-label={OPERATOR_LABEL.systemHealth}>
              <div className="ws-v3-section-head" style={{ marginBottom: 6 }}>
                <h2>{OPERATOR_LABEL.systemHealth}</h2>
                <Link href="/settings#system" className="ws-v3-inline-link">
                  시스템 설정 →
                </Link>
              </div>
              <div className="ws-v3-sys-strip">
                <div className="ws-v3-sys-cell">
                  <span>시세 피드</span>
                  <strong style={{ color: nodeColor(marketNodeTone) }}>
                    {marketNodeTone === "bad" ? "오류" : marketNodeTone === "warn" ? "주의" : marketNodeTone === "ok" ? "정상" : "대기"}
                  </strong>
                </div>
                <div className="ws-v3-sys-cell">
                  <span>실행 엔진</span>
                  <strong style={{ color: nodeColor(executionNodeTone) }}>
                    {data.status?.botStatusLabel ?? OPERATOR_STATUS.waiting}
                  </strong>
                </div>
                <div className="ws-v3-sys-cell">
                  <span>작업 큐</span>
                  <strong style={{ color: nodeColor(queueNodeTone) }}>
                    {queueNodeTone === "bad" ? "차단" : queueNodeTone === "warn" ? "대기" : queueNodeTone === "ok" ? "정상" : "대기"}
                  </strong>
                </div>
                <div className="ws-v3-sys-cell">
                  <span>API · 실전 게이트</span>
                  <strong style={{ color: data.status?.liveAllowed ? "#1cd898" : nodeColor(apiNodeTone) }}>
                    {data.status?.liveAllowed ? "실전 허용됨" : LIVE_DISABLED_LABEL}
                  </strong>
                </div>
              </div>
              <span className="sr-only" aria-hidden="true">
                <SystemNodes
                  market={marketNodeTone}
                  execution={executionNodeTone}
                  queue={queueNodeTone}
                  api={apiNodeTone}
                />
              </span>
            </section>

            {/* Compact 1-Row Bottom AI Strip matching REXTORA_WORKSPACE_V3.html line 1204-1207 */}
            <section
              className="ws-v3-bottom-ai-row"
              data-testid="dashboard-executive-briefing"
              aria-label={OPERATOR_LABEL.aiEmployee}
            >
              <div>
                <strong style={{ fontWeight: 620, color: "#f1f3f7" }}>
                  {OPERATOR_LABEL.aiEmployee}
                </strong>
                <span style={{ color: "#b2bbc9", marginLeft: 10, fontSize: 13.5 }}>
                  {readOnly
                    ? "조회 전용 권한에서는 AI 실행을 시작할 수 없습니다."
                    : data.generationHint ?? "연구 목표와 제약을 설명하고, 승인 후 실제 탐색을 시작합니다."}
                </span>
              </div>
              <button
                type="button"
                className="ws-v3-btn ws-v3-btn-sm"
                onClick={() => requestOpenAssistant()}
              >
                AI 열기
              </button>
            </section>
          </div>
        ) : null}
      </section>
    </div>
  );
}
