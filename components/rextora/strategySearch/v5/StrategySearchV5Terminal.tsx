"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { cleanStrategyDisplayName } from "../displayNames";
import {
  completionReasonLabelKo,
  researchStatusLabelKo,
} from "../formatters";
import { visibleJobLifecycleActions } from "../jobActionVisibility";
import { displayJobSearchTitle, jobSearchNameTooltip } from "../jobDisplayName";
import { SearchJobExportMenu } from "../SearchJobExportMenu";
import type {
  HeldOutValidationState,
  ResearchResultsSummaryView,
  StrategySearchActivityEvent,
  StrategySearchJobDetail,
  StrategySearchTrialRow,
  StrategySearchTrialsPage,
} from "../types";
import { formatElapsedClock } from "../visual/runningVisualModel";
import type { ResearchOperationEvent } from "../../../../src/lib/rextora/strategySearch/researchOperations";
import {
  ExecutionEngineCoreCanvas,
  ExecutionScatterCanvas,
  ExecutionThroughputCanvas,
} from "./StrategySearchV5Canvases";
import { H26_STAGES, ResearchStudioScene, resolveH26Stage } from "./ResearchStudioScene";
import type { H26Candidate } from "./h26ResearchRenderer";
import { resultsEmptyCopy } from "./h27ResultsPresentation";
import {
  reconcileTerminalCandidates,
  selectPrimaryHoldoutCandidate,
} from "./candidateIdentityReconciliation";
import {
  V5_PIPELINE_STAGES,
  classifyFamilyBucket,
  deriveAuthoritativeLifecycle,
  extractRealScatterPoints,
  extractRealThroughputSeries,
  formatDurationLabelKo,
  translateFailureReasonCodeKo,
  type ScatterPointV5,
  type V5FamilyBucket,
  type V5TerminalTabId,
} from "./v5Constants";

function countLabel(value: number | null) {
  return value == null ? "집계 미확인" : `${value.toLocaleString("ko-KR")}건`;
}

function ratioPercent(count: number | null, total: number | null) {
  return count == null || total == null || total <= 0
    ? null
    : Math.max(0, Math.min(100, Math.round((count / total) * 100)));
}


function eventToFeedRow(ev: StrategySearchActivityEvent) {
  const idx = "";
  const d = new Date(ev.at);
  const timeStr = Number.isFinite(d.getTime())
    ? d.toTimeString().slice(0, 8)
    : ev.at.slice(11, 19);

  if (ev.type === "family_started") {
    return {
      key: `${ev.at}-fs-${idx}`,
      tone: "neutral" as const,
      time: timeStr,
      title: `${ev.familyLabel} 전략군 탐색 시작`,
      desc: "선택된 파라미터 범위 내에서 후보 평가를 시작했습니다.",
      raw: `${ev.type} · ${ev.familyLabel}`,
      kind: ev.type,
    };
  }
  if (ev.type === "family_completed") {
    return {
      key: `${ev.at}-fc-${idx}`,
      tone: "neutral" as const,
      time: timeStr,
      title: `${ev.familyLabel} 전략군 탐색 완료`,
      desc: "해당 전략군의 예산/범위 평가를 마쳤습니다.",
      raw: `${ev.type} · ${ev.familyLabel}`,
      kind: ev.type,
    };
  }
  if (ev.type === "candidate_gate_passed") {
    const netPct =
      ev.metrics?.netReturn != null
        ? `${(ev.metrics.netReturn * 100).toFixed(1)}%`
        : "—";
    const mddPct =
      ev.metrics?.mdd != null ? `${(ev.metrics.mdd * 100).toFixed(1)}%` : "—";
    return {
      key: `${ev.at}-pass-${ev.evaluatedCount}-${idx}`,
      tone: "neutral" as const,
      time: timeStr,
      title: `${ev.familyLabel ?? "후보"} #${ev.evaluatedCount} · 1차 기준 통과`,
      desc: `비용 차감 후 수익률 ${netPct} · 최대 손실폭 ${mddPct} · 독립 검증과 별개`,
      raw: `${ev.type} · eval=${ev.evaluatedCount}`,
      kind: ev.type,
    };
  }
  if (ev.type === "candidate_rejected") {
    const reasons =
      ev.reasonCodes && ev.reasonCodes.length > 0
        ? ev.reasonCodes.map(translateFailureReasonCodeKo).join(", ")
        : "검증 기준 미달";
    return {
      key: `${ev.at}-rej-${ev.evaluatedCount}-${idx}`,
      tone: "warn" as const,
      time: timeStr,
      title: `${ev.familyLabel ?? "후보"} #${ev.evaluatedCount} 탈락 — ${reasons}`,
      desc:
        ev.metrics?.netReturn != null && ev.metrics?.mdd != null
          ? `순수익 ${(ev.metrics.netReturn * 100).toFixed(1)}% · MDD ${(ev.metrics.mdd * 100).toFixed(1)}%`
          : "설정된 합격 조건을 충족하지 못해 제외되었습니다.",
      raw: `${ev.type} · ${(ev.reasonCodes ?? []).join(",") || "rejected"}`,
      kind: ev.type,
    };
  }
  if (ev.type === "campaign_qualified") {
    return {
      key: `${ev.at}-qual-${idx}`,
      tone: "pass" as const,
      time: timeStr,
      title: `탐색 적격 후보 ${ev.qualifiedCount}건 확인`,
      desc: "계열별 탐색 순위에 반영되었습니다. 최종 추천 근거와 별개입니다.",
      raw: `${ev.type} · qualified=${ev.qualifiedCount}`,
      kind: ev.type,
    };
  }
  if (ev.type === "top10_refreshed") {
    return {
      key: `${ev.at}-top10-${idx}`,
      tone: "neutral" as const,
      time: timeStr,
      title: "상위 후보 TOP 10 스냅샷 갱신",
      desc: "최근 평가 기준에 따라 후보 순위를 업데이트했습니다.",
      raw: ev.type,
      kind: ev.type,
    };
  }
  return {
    key: `${ev.at}-eval-${ev.evaluatedCount}-${idx}`,
    tone: "neutral" as const,
    time: timeStr,
    title: `${ev.familyLabel ?? "후보"} #${ev.evaluatedCount} 평가`,
    desc:
      ev.metrics?.netReturn != null
        ? `순수익 ${(ev.metrics.netReturn * 100).toFixed(1)}% · MDD ${ev.metrics.mdd != null ? (ev.metrics.mdd * 100).toFixed(1) : "—"}%`
        : "백테스트 지표를 계산했습니다.",
    raw: `${ev.type} · eval=${ev.evaluatedCount}`,
    kind: ev.type,
  };
}

const OPERATION_COPY: Record<ResearchOperationEvent["operation"], [string, string]> = {
  initializing: ["연구 준비", "실행 환경과 연구 범위를 확인합니다."],
  loading_history: ["과거 시장 데이터 준비", "지정한 기간의 캔들을 불러옵니다. 완료 수는 아직 모릅니다."],
  history_loaded: ["과거 캔들 수신", "서버가 해당 구간 데이터를 확보했습니다. 범위 검증과는 별개입니다."],
  validating_coverage: ["데이터 범위 확인", "연구에 필요한 캔들이 실제로 있는지 검사합니다."],
  coverage_verified: ["데이터 범위 확인 완료", "요청한 구간의 데이터 범위 검사가 완료되었습니다."],
  generating_candidate: ["전략 조합 만들기", "선택한 전략군에서 평가할 조건 조합을 생성합니다."],
  evaluating_candidate: ["후보 전략 평가 시작", "생성한 후보를 기존 평가 엔진에 전달했습니다."],
  backtesting: ["과거 거래 재현", "해당 후보의 진입·청산과 비용을 과거 데이터에서 평가합니다."],
  checking_financial_conditions: ["수익·위험 조건 확인", "실제 평가 결과를 설정된 재무 기준과 비교합니다."],
  checking_costs: ["비용 조건 검사", "설정된 비용 시나리오를 기존 평가기에 전달합니다."],
  checking_robustness: ["조건 변화 검사", "파라미터 변경에 따른 민감도를 평가합니다."],
  persisting_result: ["결과 저장", "평가 결과를 기록합니다."],
};

export interface StrategySearchV5TerminalProps {
  connectionLost?: boolean;
  receivedAt?: string | null;
  detail: StrategySearchJobDetail | null;
  detailLoading: boolean;
  jobMissing: boolean;
  missingJobId: string | null;
  trials: StrategySearchTrialsPage | null;
  resultsSummary: ResearchResultsSummaryView | null;
  heldOutState: HeldOutValidationState | null;
  canRunResearch: boolean;
  actionPending: boolean;
  selectedScatterPointId: string | null;
  onSelectScatterPointId: (id: string | null) => void;
  onRunAction: (action: "start" | "pause" | "resume" | "cancel") => void;
  onOpenCandidateModal: (trial: StrategySearchTrialRow) => void;
  onRequestPrint: () => void;
  onOpenBuilderForNew: () => void;
  onOpenBuilderWithCurrent: () => void;
  onRunHoldout: (trial: StrategySearchTrialRow) => void;
  onSelectNewestJob: () => void;
  onRetryMissingJob: () => void;
}

export function StrategySearchV5Terminal(props: StrategySearchV5TerminalProps) {
  const {
    detail,
    detailLoading,
    connectionLost,
    receivedAt,
    jobMissing,
    missingJobId,
    trials,
    resultsSummary,
    heldOutState,
    canRunResearch,
    actionPending,
    selectedScatterPointId,
    onSelectScatterPointId,
    onRunAction,
    onOpenCandidateModal,
    onRequestPrint,
    onOpenBuilderForNew,
    onOpenBuilderWithCurrent,
    onRunHoldout,
    onSelectNewestJob,
    onRetryMissingJob,
  } = props;

  const [terminalTab, setTerminalTab] = useState<V5TerminalTabId>("candidates");
  const [scatterFamilyOverride, setScatterFamilyOverride] = useState<V5FamilyBucket | null>(null);
  const [candFamilyFilter, setCandFamilyFilter] = useState<"all" | V5FamilyBucket>("all");
  const [candSortBy, setCandSortBy] = useState<"return" | "mdd">("return");
  const [inspectedStageIdx, setInspectedStageIdx] = useState<number | null>(null);

  const feedRef = useRef<HTMLDivElement | null>(null);
  const previewTableRef = useRef<HTMLDivElement | null>(null);
  const [userScrolledFeed, setUserScrolledFeed] = useState(false);

  const lifecycle = useMemo(
    () => deriveAuthoritativeLifecycle(detail, resultsSummary),
    [detail, resultsSummary],
  );
  const displayStage = resolveH26Stage(detail?.status ?? "queued", detail?.researchOperations?.at(-1)?.operation);
  const effectiveStageIdx = inspectedStageIdx != null ? inspectedStageIdx : displayStage;

  const reconciledTrials = useMemo(
    () =>
      detail
        ? reconcileTerminalCandidates({
            jobId: detail.id,
            resultsSummary,
            liveTop10Entries: detail.liveTop10?.entries ?? null,
            trials: trials?.trials ?? null,
            jitterEnabled: detail.completedAnalysisContext?.jitterEnabled ?? null,
          })
        : [],
    [detail, resultsSummary, trials],
  );
  const scatterPoints = useMemo(
    () => extractRealScatterPoints(detail, reconciledTrials),
    [detail, reconciledTrials],
  );
  const throughputSeries = useMemo(
    () => extractRealThroughputSeries(detail),
    [detail],
  );
  const finalScatterIds = useMemo(() => new Set((resultsSummary?.top10 ?? [])
    .filter(c => c.finalRecommendable && c.paramsHash).map(c => `trial-${c.paramsHash}`)), [resultsSummary]);

  const hasSafeScatter = scatterPoints.some((p) => p.fam === "safe");
  const hasPatScatter = scatterPoints.some((p) => p.fam === "pattern_canonical");
  const scatterFamily: V5FamilyBucket =
    scatterFamilyOverride ??
    (!hasSafeScatter && hasPatScatter ? "pattern_canonical" : "safe");

  const feedRows = useMemo(() => {
    const raw = [...(detail?.recentActivityEvents ?? [])].reverse();
    return [...new Map(raw.map((ev) => {
      const row = eventToFeedRow(ev);
      return [row.key, { ...row, at: ev.at }];
    })).values()];
  }, [detail?.recentActivityEvents]);
  const operations = detail?.researchOperations ?? [];
  const operationRows = operations.map(event => ({
    key: `operation-${event.sequence}`, tone: "neutral" as const, at: event.at,
    time: new Date(event.at).toTimeString().slice(0,8), title: OPERATION_COPY[event.operation][0],
    desc: [OPERATION_COPY[event.operation][1], event.family, event.ordinal == null ? null : `후보 #${event.ordinal}`,
      event.symbol, event.candleCount == null ? null : `캔들 ${event.candleCount.toLocaleString("ko-KR")}개`,
      event.from && event.to ? `${event.from.slice(0,10)} ~ ${event.to.slice(0,10)}` : null].filter(Boolean).join(" · "),
    raw: `#${event.sequence} · ${event.operation} · ${event.at}`, kind: event.operation,
  }));
  const timelineRows = [...feedRows, ...operationRows].sort((a,b) => b.at.localeCompare(a.at)).slice(0,24);
  const latestOperation = operations.at(-1);
  const lastPass = [...(detail?.recentActivityEvents ?? [])].filter(e => e.type === "candidate_gate_passed")
    .sort((a,b) => b.at.localeCompare(a.at))[0];
  const recentDiscovery = lastPass;
  const latestRow = timelineRows[0];

  useEffect(() => {
    if (!userScrolledFeed && feedRef.current) {
      feedRef.current.scrollTop = 0;
    }
  }, [latestRow?.key, userScrolledFeed]);
  useEffect(() => {
    const box = previewTableRef.current, row = box?.querySelector<HTMLElement>('[data-selected="true"]');
    if (!box || !row) return;
    const outer = box.getBoundingClientRect(), inner = row.getBoundingClientRect();
    if (inner.top < outer.top || inner.bottom > outer.bottom) box.scrollTop += inner.top - outer.top - 40;
  }, [selectedScatterPointId, trials, scatterFamily]);

  if (jobMissing) {
    return (
      <section className="notice-strip is-danger" data-testid="ss-recovery-chooser" role="alert">
        <div>
          <strong>탐색 작업을 찾을 수 없습니다</strong>
          <span>
            선택한 탐색({missingJobId ?? "—"})이 삭제되었거나 접근할 수 없습니다. 다시 조회하거나 새 탐색을 시작하세요.
          </span>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="btn btn-neutral btn-sm" onClick={onRetryMissingJob}>
            다시 조회
          </button>
          <button type="button" className="btn btn-neutral btn-sm" onClick={onSelectNewestJob}>
            최근 탐색 선택
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={onOpenBuilderForNew}>
            새 탐색 시작
          </button>
        </div>
      </section>
    );
  }

  if (!detail) {
    return (
      <section className="notice-strip" data-testid="ss-v5-terminal-empty">
        <div>
          <strong>{detailLoading ? "탐색 상세를 불러오는 중…" : "선택된 탐색 작업이 없습니다"}</strong>
          <span>
            {detailLoading
              ? "서버에서 최신 평가 기록과 후보를 불러오고 있습니다."
              : "상단 선택기 또는 좌측 탐색 이력에서 작업을 고르거나 새 탐색 구성을 시작하세요."}
          </span>
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={onOpenBuilderForNew}>
          + 새 탐색 구성하기
        </button>
      </section>
    );
  }

  const evaluated =
    detail.evaluatedCount ??
    detail.statistics?.evaluated ??
    detail.completedIterations ??
    null;
  const gatePassed =
    detail.gatePassedCount ??
    detail.statistics?.passed ??
    null;
  const rejected =
    detail.rejectedCount ??
    detail.statistics?.failed ??
    null;
  const qualified = detail.qualifiedCount ?? null;

  const totalBudget = detail.maxExperiments ?? null;
  const hasKnownBudget = totalBudget != null && totalBudget > 0;
  const evalPct = ratioPercent(evaluated, totalBudget);
  const passPct = ratioPercent(gatePassed, evaluated);
  const rejPct = ratioPercent(rejected, evaluated);

  const elapsedClock = formatElapsedClock(detail.elapsedMs ?? detail.statistics?.elapsedMs) ?? "—";
  const remainingLabel =
    detail.remainingMs != null
      ? formatDurationLabelKo(detail.remainingMs)
      : detail.maxRuntimeMs != null
        ? `${formatDurationLabelKo(detail.maxRuntimeMs)} 한도`
        : "예산 정보 없음";

  const isRunning = detail.status === "running" && detail.executionActive && !connectionLost;
  const maxMdd = detail.completedAnalysisContext?.passThresholds.maxMdd;
  const maxMddPct = maxMdd != null && Number.isFinite(maxMdd) ? Math.abs(maxMdd * 100) : null;
  const statusLabel = researchStatusLabelKo(detail.status, {
    completionReason: detail.completionReason ?? null,
    executionActive: detail.executionActive,
    preservedCandidateCount: detail.preservedCandidateCount ?? qualified,
  });
  const reasonLabel = completionReasonLabelKo(detail.completionReason ?? null);

  const visibleActions = visibleJobLifecycleActions({
    status: detail.status,
    hasSelection: true,
    jobMissing: false,
    retryable: detail.retryable === true,
  });

  const passedTrials = reconciledTrials.filter((t) => t.passed);
  const safeTrials = passedTrials
    .filter(
      (t) =>
        classifyFamilyBucket(
          t.rankingCompatibilityGroup ?? t.strategyFamilyLabelKo,
        ) === "safe",
    )
    .sort((a, b) =>
      candSortBy === "mdd"
        ? (b.mdd ?? -9) - (a.mdd ?? -9)
        : (b.totalReturn ?? -9) - (a.totalReturn ?? -9),
    );
  const patternTrials = passedTrials
    .filter(
      (t) =>
        classifyFamilyBucket(
          t.rankingCompatibilityGroup ?? t.strategyFamilyLabelKo,
        ) === "pattern_canonical",
    )
    .sort((a, b) =>
      candSortBy === "mdd"
        ? (b.mdd ?? -9) - (a.mdd ?? -9)
        : (b.totalReturn ?? -9) - (a.totalReturn ?? -9),
    );

  // Rejection reason distribution strictly from loaded trials (honest if incomplete)
  const rejectionCounts = new Map<string, number>();
  for (const t of trials?.trials ?? []) {
    if (t.passed) continue;
    for (const code of t.failureReasonCodes ?? []) {
      rejectionCounts.set(code, (rejectionCounts.get(code) ?? 0) + 1);
    }
  }
  for (const ev of detail.recentActivityEvents ?? []) {
    if (ev.type === "candidate_rejected") {
      for (const code of ev.reasonCodes ?? []) {
        rejectionCounts.set(code, (rejectionCounts.get(code) ?? 0) + 1);
      }
    }
  }
  const rejectionList = Array.from(rejectionCounts.entries())
    .map(([code, count]) => ({
      code,
      label: translateFailureReasonCodeKo(code),
      count,
    }))
    .sort((a, b) => b.count - a.count);

  const stageObj = V5_PIPELINE_STAGES[effectiveStageIdx] ?? V5_PIPELINE_STAGES[0];
  const beamPct =
    detail.status === "completed"
      ? 100
      : Math.min(100, Math.round(((displayStage + 0.5) / 6) * 100));

  const bestCard = resultsSummary?.topRecommend ?? resultsSummary?.topProfit ?? null;
  const bestMiniSeries =
    bestCard?.miniSeries && bestCard.miniSeries.length >= 2
      ? bestCard.miniSeries
      : null;

  const cardToScene = (c: NonNullable<ResearchResultsSummaryView["topRecommend"]>): H26Candidate => ({
    id: c.paramsHash, name: c.readableName, ret: c.netReturn, mdd: c.maxDrawdown,
    pf: c.profitFactor, stress: c.stressPassed, jitter: c.jitterPassed,
  });
  const sceneCandidates = resultsSummary?.top10?.length
    ? resultsSummary.top10.slice(0, 6).map(cardToScene)
    : [...(trials?.trials ?? [])].sort((a,b) => b.iteration-a.iteration).slice(0,6).map(t => ({
        id: t.paramsHash, name: t.readableName ?? `후보 #${t.iteration}`, ret: t.totalReturn ?? null,
        mdd: t.mdd ?? null, pf: t.profitFactor ?? null, stress: t.stressPassed ?? null, jitter: t.jitterPassed ?? null,
      }));
  const recommended = resultsSummary?.topRecommend?.finalRecommendable ? cardToScene(resultsSummary.topRecommend) : null;
  const recommendedList = [...new Map([...(resultsSummary?.topRecommend ? [resultsSummary.topRecommend] : []), ...(resultsSummary?.top10 ?? [])]
    .filter(c => c.finalRecommendable).map(c => [c.paramsHash, cardToScene(c)])).values()].slice(0, 2);
  const prepPhase = latestOperation?.operation === "history_loaded" ? 1 : latestOperation?.operation === "validating_coverage" ? 2 : latestOperation?.operation === "coverage_verified" ? 3 : 0;
  const storedCardFor = (t: StrategySearchTrialRow) =>
    (resultsSummary?.top10 ?? []).find(
      (c) =>
        c.candidateId === t.candidateId &&
        c.paramsHash === t.paramsHash &&
        c.iteration === t.iteration,
    );
  const previewRows = reconciledTrials
    .filter(t => classifyFamilyBucket(t.rankingCompatibilityGroup ?? t.strategyFamilyLabelKo) === scatterFamily &&
      (t.passed || selectedScatterPointId === `trial-${t.paramsHash || t.iteration}`))
    .sort((a,b) => Number(selectedScatterPointId === `trial-${b.paramsHash || b.iteration}`) - Number(selectedScatterPointId === `trial-${a.paramsHash || a.iteration}`) ||
      Number(storedCardFor(b)?.finalRecommendable ?? false) - Number(storedCardFor(a)?.finalRecommendable ?? false) ||
      (candSortBy === "mdd" ? (b.mdd ?? -9) - (a.mdd ?? -9) : (b.totalReturn ?? -9) - (a.totalReturn ?? -9)))
    .slice(0, 30);
  const holdoutTarget = selectPrimaryHoldoutCandidate({
    reconciledTrials,
    resultsSummary,
  });
  const emptyCopy = resultsEmptyCopy({ status: detail.status, executionActive: detail.executionActive,
    connectionLost, trialsAvailable: trials != null, finalRecommendable: resultsSummary?.counts.stageFinalRecommendable ?? null });
  const renderSpark = (t: StrategySearchTrialRow) => {
    const values = storedCardFor(t)?.miniSeries;
    if (!values || values.length < 2 || !values.every(Number.isFinite)) return <span className="h26-spark-empty">—</span>;
    const low = Math.min(...values), range = Math.max(...values) - low || 1;
    const path = values.map((v,i) => `${i ? "L" : "M"}${i/(values.length-1)*66} ${22-(v-low)/range*20}`).join(" ");
    return <svg className="h26-spark" viewBox="0 0 66 24" role="img" aria-label="저장된 성과 시리즈"><path d={path} fill="none" stroke="#91e8d0" strokeWidth="1.5" /></svg>;
  };

  const handleScatterSelect = (pt: ScatterPointV5) => {
    onSelectScatterPointId(pt.id);
  };

  const renderTrialTable = (
    title: string,
    sub: string,
    rows: StrategySearchTrialRow[],
    testId: string,
  ) => (
    <section className="family-section" data-testid={testId}>
      <div className="family-section-head">
        <div>
          <h3>{title}</h3>
          <span style={{ fontSize: 13, color: "var(--ss-muted)" }}>{sub}</span>
        </div>
        <span className="tnum" style={{ fontSize: 13, color: "var(--ss-muted)" }}>
          후보 {rows.length}건
        </span>
      </div>
      <div className="data-table-wrap">
        <table className="cand-table">
          <thead>
            <tr>
              <th>전략 후보</th>
              <th>순수익률 (Net)</th>
              <th>최대 하락폭 (MDD)</th>
              <th>거래 수 / PF</th>
              <th>비용·민감도</th>
              <th>등록 상태</th>
              <th>상세</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((t) => {
              const idKey = `trial-${t.paramsHash || t.iteration}`;
              const regText =
                t.registrationState === "registered" || t.registeredStrategyId
                  ? "등록됨"
                  : t.registrationState === "duplicate"
                    ? "이미 등록"
                    : "미등록";
              const name = cleanStrategyDisplayName(
                t.readableName?.trim() || `합격 후보 #${t.iteration}`,
              );
              const color =
                classifyFamilyBucket(t.strategyFamilyLabelKo) === "safe"
                  ? "#1cd898"
                  : "#78a9ff";
              return (
                <tr
                  key={t.candidateId || idKey}
                  className={selectedScatterPointId === idKey ? "is-selected-row" : ""}
                >
                  <td>
                    <div style={{ display: "flex", alignItems: "center" }}>
                      <span className="cand-dot" style={{ background: color }} />
                      <strong>{name}</strong>
                    </div>
                  </td>
                  <td className="tnum" style={{ fontWeight: 720, color: (t.totalReturn ?? 0) >= 0 ? "var(--ss-brand)" : "var(--ss-danger-ink)" }}>
                    {t.totalReturn != null
                      ? `${t.totalReturn >= 0 ? "+" : ""}${(t.totalReturn * 100).toFixed(2)}%`
                      : "—"}
                  </td>
                  <td className="tnum">
                    {t.mdd != null ? `${(t.mdd * 100).toFixed(2)}%` : "—"}
                  </td>
                  <td className="tnum">
                    {t.trades ?? "—"}회 /{" "}
                    {t.profitFactor != null ? t.profitFactor.toFixed(2) : "—"}
                  </td>
                  <td style={{ fontSize: 12.5, color: "var(--ss-ink-2)" }}>
                    {t.stressPassed === true ? "1.5x 통과" : t.stressPassed === false ? "1.5x 미달" : "1.5x 미실행"}
                    {" · "}
                    {t.jitterPassed === true ? "민감도 통과" : t.jitterEnabled ? "민감도 점검" : "민감도 미사용"}
                  </td>
                  <td style={{ fontSize: 13, color: "var(--ss-ink-2)" }}>{regText}</td>
                  <td>
                    <button
                      type="button"
                      className="top-btn"
                      onClick={() => onOpenCandidateModal(t)}
                    >
                      근거
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );

  return (
    <section
      data-research-state={lifecycle.coreState}
      style={{ display: "flex", flexDirection: "column", gap: 8 }}
      aria-label="탐색 실행 및 후보 평가"
      data-testid="ss-v5-terminal"
    >
      {/* Top Command Row */}
      <div className="exec-top-command">
        <div className="exec-engine-id">
          <ExecutionEngineCoreCanvas
            coreState={lifecycle.coreState}
            activeStage={displayStage}
            motionActive={Boolean(isRunning)}
          />
          <div className="exec-title-col">
            <div className="exec-title-row">
              <h2 title={jobSearchNameTooltip(detail)}>{displayJobSearchTitle(detail)}</h2>
              <div className="status-inline">
                <span className={`status-dot is-${lifecycle.statusTone}`} />
                <span>
                  {statusLabel}
                  {reasonLabel && detail.status === "completed" ? ` · ${reasonLabel}` : ""}
                </span>
              </div>
            </div>
            <details className="h26-job-details"><summary>작업 정보</summary>
            <p className="exec-stage-sentence">{connectionLost ? "연결 확인 실패 · 마지막 수신 상태" : detail.status === "completed"
              ? `탐색 종료 · 1차 조건 충족 ${countLabel(gatePassed)} · 최종 추천 가능 ${countLabel(resultsSummary?.counts.stageFinalRecommendable ?? null)}`
              : isRunning && latestRow ? "실행 확인 · 아래의 서버 활동 기록을 참조하세요." : lifecycle.stageSentence}</p>
            <div className="exec-meta-line tnum">
              <span>{hasKnownBudget ? `평가 상한 ${totalBudget.toLocaleString("ko-KR")}회${evalPct == null ? "" : ` · ${evalPct}%`}` : "총 평가 예산 미확인"}</span>
              <span>
                {detail.symbols.join(", ")} · {detail.timeframe}
              </span>
              {detail.currentSearchFamily ? <span>활성: {detail.currentSearchFamily}</span> : null}
              <span>{maxMddPct == null ? "MDD 기준 미확인" : `MDD ≤ ${Number(maxMddPct.toFixed(2))}%`}</span>
              <span>실주문 차단 (연구 전용)</span>
              {detail.config.parentSearchJobId ? (
                <Link href={`/strategy-search?jobId=${encodeURIComponent(detail.config.parentSearchJobId)}`}>원본 탐색 ↗</Link>
              ) : null}
            </div>
            </details>
          </div>
        </div>

        <div className="exec-kpi-strip">
          <div className="kpi-cell">
            <span className="kpi-lbl">분석한 전략</span>
            <strong className="kpi-val tnum">
              {evaluated?.toLocaleString("ko-KR") ?? "—"}
            </strong>
            <div className="mini-track">
              {evalPct != null ? (
                <i style={{ width: `${evalPct}%`, background: "var(--ss-brand)" }} />
              ) : isRunning ? <i className="is-indeterminate" /> : null}
            </div>
            <span className="kpi-sub tnum">
              {hasKnownBudget
                ? `상한 ${totalBudget.toLocaleString("ko-KR")}회${evalPct == null ? "" : ` · ${evalPct}%`}`
                : detail.candidateBudget != null
                  ? `후보 예산 ${detail.candidateBudget.toLocaleString("ko-KR")}회 · 상한 미확인`
                  : "총 평가 예산 미확인"}
            </span>
          </div>

          <div className="kpi-cell">
            <span className="kpi-lbl">1차 조건 충족</span>
            <strong className="kpi-val tnum">
              {gatePassed?.toLocaleString("ko-KR") ?? "—"}
            </strong>
            <div className="mini-track">
              {passPct != null && <i style={{ width: `${passPct}%`, background: "#78a9ff" }} />}
            </div>
            <span className="kpi-sub tnum">
              탐색 조건 충족 · 독립 검증 아님
            </span>
          </div>

          <div className="kpi-cell">
            <span className="kpi-lbl">제외된 전략</span>
            <strong className="kpi-val is-warn tnum">
              {rejected?.toLocaleString("ko-KR") ?? "—"}
            </strong>
            <div className="mini-track">
              {rejPct != null && <i style={{ width: `${rejPct}%`, background: "var(--ss-warn)" }} />}
            </div>
            <span className="kpi-sub tnum">{rejPct != null ? `${rejPct}% 제외됨` : "—"}</span>
          </div>
          <div className="kpi-cell">
            <span className="kpi-lbl">최종 추천 가능</span>
            <strong className={`kpi-val tnum ${(resultsSummary?.counts.stageFinalRecommendable ?? 0) > 0 ? "is-mint" : ""}`}>{resultsSummary?.counts.stageFinalRecommendable?.toLocaleString("ko-KR") ?? "—"}</strong>
            <span className="kpi-sub">실제 최종 추천 근거 기준</span>
          </div>
        </div>

        <div className="exec-toolbar">
          {visibleActions.includes("start") ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!canRunResearch || actionPending}
              onClick={() => onRunAction("start")}
            >
              즉시 시작
            </button>
          ) : null}
          {visibleActions.includes("pause") ? (
            <button
              type="button"
              className="btn btn-neutral btn-sm"
              disabled={!canRunResearch || actionPending}
              onClick={() => onRunAction("pause")}
            >
              일시정지
            </button>
          ) : null}
          {visibleActions.includes("resume") ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!canRunResearch || actionPending}
              onClick={() => onRunAction("resume")}
            >
              {detail.status === "interrupted" ? "복구 후 재개" : "재개"}
            </button>
          ) : null}
          {visibleActions.includes("cancel") ? (
            <button
              type="button"
              className="btn btn-stop btn-sm"
              disabled={!canRunResearch || actionPending}
              onClick={() => onRunAction("cancel")}
            >
              중지
            </button>
          ) : null}
          {detail.status === "completed" ? (
            <Link
              href={`/results?jobId=${encodeURIComponent(detail.id)}`}
              className="btn btn-primary btn-sm"
            >
              탐색 결과 열기 ↗
            </Link>
          ) : null}
          <button
            type="button"
            className="btn btn-neutral btn-sm"
            onClick={onOpenBuilderWithCurrent}
          >
            {detail.status === "completed" ? "후속 탐색" : "새 조건 탐색"}
          </button>
          <SearchJobExportMenu jobId={detail.id} status={detail.status} />
          <button
            type="button"
            className="top-btn"
            disabled={detail.status !== "completed" && detail.status !== "cancelled"}
            onClick={onRequestPrint}
          >
            인쇄 미리보기
          </button>
        </div>
      </div>

      <section className="h06-observatory" aria-label="실시간 연구 활동">
        <div className="h06-current" data-active={Boolean(isRunning)} data-operation={latestOperation?.operation ?? "unknown"}>
          <ResearchStudioScene
            status={connectionLost ? "연결 확인 실패 · 마지막 수신 상태" : statusLabel}
            contextLabel={`${detail.symbols.join(", ")} · ${detail.timeframe}`}
            elapsed={elapsedClock}
            operationLabel={connectionLost ? "마지막 수신 상태" : detail.status === "completed" ? "결과 정리 완료" : !isRunning ? statusLabel : latestOperation ? OPERATION_COPY[latestOperation.operation][0] : undefined}
            model={{ stage: displayStage, prepPhase, active: Boolean(isRunning), operation: latestOperation?.operation,
              evaluated, passed: gatePassed, qualified: resultsSummary?.counts.stageFinalRecommendable ?? null,
              candidates: sceneCandidates, recommended, recommendedList, series: bestMiniSeries, seriesLabel: bestCard?.readableName ?? null,
              maxMddPct,
              discovery: recentDiscovery ? `${recentDiscovery.familyLabel ?? "후보"} #${recentDiscovery.evaluatedCount}` : null,
              discoveryTime: recentDiscovery?.at ?? null }}
          />
          {receivedAt && <span className="sr-only" data-testid="h06-received-at" data-received-at={receivedAt}>최근 응답 {new Date(receivedAt).toTimeString().slice(0,8)}</span>}
        </div>
        <div className="h06-timeline">
          <div className="viz-head"><h3>실시간 연구 기록</h3><small className="h26-live-label">● {isRunning ? "LIVE" : "기록"}</small></div>
          <div ref={feedRef} className="live-feed-box" data-testid="ss-v5-activity-feed"
            onScroll={e => { if (e.currentTarget.scrollTop > 18) setUserScrolledFeed(true); }}>
            {timelineRows.length === 0 ? <p>서버 기록을 기다리고 있습니다.</p> : timelineRows.map(row => (
              <div key={`${detail.id}-${row.key}`} data-event-id={row.key} data-event-at={row.at} data-event-type={row.kind}
                className={`feed-row h06-event ${row.tone === "warn" ? "is-warn" : ""}`}>
                <time className="tnum">{row.time}</time><div><strong>{row.title}</strong>
                <p>{row.desc}</p><details><summary>기술 근거</summary><code>{row.raw}</code></details></div>
              </div>
            ))}
          </div>
          <button type="button" className="feed-jump-btn" aria-pressed={!userScrolledFeed} onClick={() => {
            if (userScrolledFeed) { setUserScrolledFeed(false); if (feedRef.current) feedRef.current.scrollTop = 0; }
            else setUserScrolledFeed(true);
          }}>{userScrolledFeed ? "최신 기록 따라가기" : "자동 따라가기 중지"}</button>
        </div>
      </section>

      <details className="h26-pipeline-details">
      <summary>연구 단계 및 운영 정보</summary>
      {/* Operational Info Strip (Real Server Facts Only) */}
      <div className="exec-ops-row">
        <div className="ops-group">
          <div className="ops-pair">
            <span>경과 시간</span>
            <strong className="tnum">{elapsedClock}</strong>
          </div>
          <div className="ops-pair">
            <span>잔여/예산</span>
            <strong className="tnum">{remainingLabel}</strong>
          </div>
          <div className="ops-pair">
            <span>오류율</span>
            <strong className="tnum">
              {detail.errorRate != null ? `${(detail.errorRate * 100).toFixed(1)}%` : "—"}
            </strong>
          </div>
        </div>
        <div className="ops-pair">
          <span>현재 단계</span>
          <strong className="tnum">{displayStage + 1} / 6</strong>
          <span>({H26_STAGES[displayStage] ?? "—"})</span>
        </div>
      </div>

      {/* Authoritative 6-Stage Research Lifecycle Bar */}
      <div className="pipeline-shell">
        <div className="pipeline-row">
          {V5_PIPELINE_STAGES.map((st, idx) => {
            let cls = "";
            if (lifecycle.failedStage === idx) cls = "is-failed";
            else if (idx < displayStage || (detail.status === "completed" && idx <= 5)) cls = "is-done";
            else if (idx === displayStage) {
              cls =
                detail.status === "paused" || detail.status === "interrupted" || detail.status === "cancelled"
                  ? "is-paused"
                  : "is-active";
            }
            if (effectiveStageIdx === idx) cls += " is-inspected";
            return (
              <button
                key={st.id}
                type="button"
                className={`pipe-btn ${cls}`}
                onClick={() => setInspectedStageIdx(idx)}
              >
                <span className="pipe-node-dot tnum">{idx + 1}</span>
                <div className="pipe-txt">
                  <strong>
                    {idx + 1}. {H26_STAGES[idx]}
                  </strong>
                  <span>{st.sub}</span>
                </div>
              </button>
            );
          })}
        </div>
        <div className="pipeline-beam-track">
          <div
            className={`pipeline-beam-fill ${isRunning && lifecycle.failedStage < 0 ? "is-flowing" : ""}`}
            style={{
              width: `${beamPct}%`,
              background:
                lifecycle.failedStage >= 0
                  ? "var(--ss-danger)"
                  : detail.status === "paused" || detail.status === "interrupted"
                    ? "var(--ss-warn)"
                    : undefined,
            }}
          />
        </div>
        <div className="pipe-detail-strip">
          <span>
            <strong>{stageObj.title}</strong> — {stageObj.sub}
          </span>
          <span className="tnum" style={{ color: "var(--ss-muted)" }}>
            {effectiveStageIdx === displayStage
              ? `단계 ${effectiveStageIdx + 1} / 6`
              : `미리보기 단계 ${effectiveStageIdx + 1} / 6 · 현재 진행 ${displayStage + 1} / 6`}
          </span>
        </div>
      </div>
      </details>

      {/* Hero Split: Real Scatter (58%) + Throughput & Scroll-Locked Korean Activity Stream (42%) */}
      <div className="exec-hero-grid">
        <section className="h26-results-preview" aria-label="발견된 전략 요약">
          <div className="h27-panel-heading"><div className="viz-head">
            <div><h3>발견된 전략 <span className="is-mint">{countLabel(gatePassed)}</span></h3>
              <span className="viz-sub">{scatterFamily === "safe" ? "SAFE" : "PATTERN"} 계열 · 조회된 1차 충족 후보</span></div>
            <select className="input" aria-label="발견 전략 정렬" value={candSortBy}
              onChange={e => setCandSortBy(e.target.value as "return" | "mdd")}>
              <option value="return">순수익률순</option><option value="mdd">하락폭 적은순</option>
            </select>
          </div></div>
          <div className="h26-results-scroll" ref={previewTableRef}>
            {previewRows.length > 0 ? <table className="cand-table"><thead><tr><th>전략</th><th>수익 곡선</th><th>순수익률</th><th>MDD</th><th>PF</th><th>상태</th></tr></thead>
              <tbody>{previewRows.map(t => (
                <tr key={t.candidateId} data-selected={selectedScatterPointId === `trial-${t.paramsHash || t.iteration}`} className={selectedScatterPointId === `trial-${t.paramsHash || t.iteration}` ? "is-selected-row" : ""}>
                  <td><button className="h26-candidate-link" type="button" onClick={() => {
                    onSelectScatterPointId(`trial-${t.paramsHash || t.iteration}`); onOpenCandidateModal(t);
                  }}>{cleanStrategyDisplayName(t.readableName || `후보 #${t.iteration}`)}</button></td>
                  <td>{renderSpark(t)}</td>
                  <td className="tnum">{t.totalReturn == null ? "—" : `${(t.totalReturn * 100).toFixed(2)}%`}</td>
                  <td className="tnum">{t.mdd == null ? "—" : `${(t.mdd * 100).toFixed(2)}%`}</td>
                  <td className="tnum">{t.profitFactor?.toFixed(2) ?? "—"}</td><td className={storedCardFor(t)?.finalRecommendable ? "h26-final-status" : "h26-pass-status"}>{!t.passed ? "탈락" : storedCardFor(t)?.finalRecommendable ? "최종 통과" : "1차 충족"}</td>
                </tr>
              ))}</tbody></table> : <div className="h27-results-empty" role="status">
              <svg viewBox="0 0 40 40" width="40" height="40" fill="none" aria-hidden="true"><rect x="7" y="6" width="23" height="28" rx="4"/><path d="M12 13h12M12 18h8M23 25l4 4"/><circle cx="20" cy="22" r="4"/></svg>
              <strong>{emptyCopy.title}</strong><span>{emptyCopy.description}</span>
              {emptyCopy.active && <small><i /> 연구 진행 중</small>}
            </div>}
            {selectedScatterPointId?.startsWith("decision-") && <p className="viz-sub">실시간 평가 선택 · 저장 후보와 동일 식별자가 없어 상세 행을 연결할 수 없습니다.</p>}
          </div>
        </section>
        <div className="viz-col h27-distribution">
          <div className="h27-panel-heading"><div className="viz-head">
            <div>
              <h3>실시간 후보 분포 (하락폭 대비 순수익률)</h3>
              <span className="viz-sub">
                실제 서버 평가 이벤트 기반 · 계열별 독립 비교 (1차 통과 ≠ 독립 검증 완료)
              </span>
            </div>
            <div className="segmented" aria-label="전략군 분포 전환">
              <button
                type="button"
                className={`seg-btn ${scatterFamily === "safe" ? "is-active" : ""}`}
                onClick={() => setScatterFamilyOverride("safe")}
              >
                SAFE 계열
              </button>
              <button
                type="button"
                className={`seg-btn ${scatterFamily === "pattern_canonical" ? "is-active" : ""}`}
                onClick={() => setScatterFamilyOverride("pattern_canonical")}
              >
                PATTERN 계열
              </button>
            </div>
          </div>
          <div className="viz-legend">
            <span className="legend-item">
              <span className="legend-dot" style={{ background: scatterFamily === "safe" ? "#78a9ff" : "#b1aedf" }} />
              1차 조건 충족 (독립 검증 아님)
            </span>
            <span className="legend-item">
              <span className="legend-dot" style={{ background: "var(--ss-muted-2)" }} />
              기준 미달 탈락
            </span>
            {maxMddPct != null && <span className="legend-item">
              <span style={{ display: "inline-block", width: 14, borderTop: "1.5px dashed var(--ss-warn)" }} />
              MDD 한도 경계
            </span>}
          </div>
          </div>
          <div className="h27-plot-body">
          <ExecutionScatterCanvas
            points={scatterPoints}
            family={scatterFamily}
            maxMddPct={maxMddPct}
            selectedId={selectedScatterPointId}
            motionActive={Boolean(isRunning)}
            finalIds={finalScatterIds}
            onSelectPoint={handleScatterSelect}
          />
          {!scatterPoints.some((point) => point.fam === scatterFamily) && <div className="h27-plot-empty" data-testid="ss-v5-scatter-empty">
            {scatterFamily === "safe" ? "SAFE" : "PATTERN"} · 표시할 수익률·낙폭 쌍 없음
          </div>}
          </div>
        </div>

      </div>
      <details className="h26-throughput-details">
        <summary>누적 평가 관측 기록</summary>
        <div className="viz-col is-right">
          <div>
            <div className="viz-head" style={{ marginBottom: 5 }}>
              <div>
                <h3>누적 평가 · 관측 기록</h3>
                <span className="viz-sub tnum">
                  파랑: 분석 {countLabel(evaluated)} · 회색: 조건 충족 {countLabel(gatePassed)} · 관측 순서
                </span>
              </div>
            </div>
            <ExecutionThroughputCanvas series={throughputSeries} />
          </div>

        </div>
      </details>

      {/* Analysis Sub-Tabs */}
      <div className="sub-tabs" role="tablist" aria-label="탐색 분석 탭">
        {(
          [
            ["candidates", "후보 평가"],
            ["charts", "정량 곡선 · 분포"],
            ["validation", "재무 · 강건성 검증"],
            ["activity", "전체 타임라인"],
          ] as const
        ).map(([id, lbl]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={terminalTab === id}
            className={`sub-tab ${terminalTab === id ? "is-active" : ""}`}
            onClick={() => setTerminalTab(id)}
          >
            {lbl}
          </button>
        ))}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {terminalTab === "candidates" ? (
          detail.status === "completed" && qualified === 0 && passedTrials.length === 0 ? (
            <div style={{ display: "grid", gap: 12 }} data-testid="ss-v5-no-recommendation">
              <div className="notice-strip">
                <div>
                  <strong>NO_RECOMMENDATION — 조건 충족 후보 없음</strong>
                  <span>
                    위험·비용 기준을 모두 통과한 전략이 없어 추천 없이 정상 종료했습니다. 강제로 수익 전략을 생성하지 않습니다.
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={onOpenBuilderWithCurrent}
                >
                  새 조건으로 탐색
                </button>
              </div>
              {rejectionList.length > 0 ? (
                <div style={{ display: "grid", gap: 8 }}>
                  <strong style={{ fontSize: 15 }}>관측된 탈락 사유 분포</strong>
                  {rejectionList.map((r) => (
                    <div key={r.code} className="funnel-row">
                      <div className="funnel-top">
                        <span>{r.label}</span>
                        <strong className="tnum">{r.count}건</strong>
                      </div>
                      <div className="mini-track" style={{ height: 5 }}>
                        <i
                          style={{
                            width: `${ratioPercent(r.count, rejected) ?? 0}%`,
                            background: "var(--ss-warn)",
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : passedTrials.length === 0 ? (
            <div className="notice-strip">
              <div>
                <strong>{detail.status === "completed" ? "표시할 후보 근거 없음" : "통과 후보 대기 중"}</strong>
                <span>
                  {detail.status === "completed"
                    ? "현재 조회한 결과에 표시 가능한 후보가 없습니다. 이 목록만으로 합격 건수나 추천 여부를 판단할 수 없습니다."
                    : "1차 기준을 통과한 후보가 저장되면 SAFE 계열과 PATTERN 계열별로 분리 표시합니다."}
                </span>
              </div>
            </div>
          ) : (
            <>
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                <span style={{ fontSize: 13.5, color: "var(--ss-muted)" }}>
                  1차 통과는 표본 내 기준 적합을 의미하며, 독립 Holdout 검증 및 Paper/Live 승인과 별개입니다.
                </span>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  {(
                    [
                      ["all", "전체 (계열별 분리)"],
                      ["safe", "SAFE만"],
                      ["pattern_canonical", "PATTERN만"],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      className={`choice-pill ${candFamilyFilter === val ? "is-selected" : ""}`}
                      style={{ padding: "5px 11px", fontSize: 13 }}
                      onClick={() => setCandFamilyFilter(val)}
                    >
                      {lbl}
                    </button>
                  ))}
                  <select
                    className="input"
                    style={{ width: "auto", height: 32, fontSize: 13 }}
                    value={candSortBy}
                    onChange={(e) => setCandSortBy(e.target.value as "return" | "mdd")}
                  >
                    <option value="return">순수익률순</option>
                    <option value="mdd">하락폭 적은순</option>
                  </select>
                </div>
              </div>

              {(candFamilyFilter === "all" || candFamilyFilter === "safe") &&
                (safeTrials.length > 0 ? (
                  renderTrialTable(
                    "기술 지표 전략군 (SAFE) 독립 순위",
                    "표준 지표 모델 기준 · PATTERN 계열과 합산 비교 금지",
                    safeTrials,
                    "ranking-group-safe",
                  )
                ) : candFamilyFilter === "safe" ? (
                  <div className="notice-strip">
                    <span>SAFE 계열 통과 후보 없음</span>
                  </div>
                ) : null)}

              {(candFamilyFilter === "all" || candFamilyFilter === "pattern_canonical") &&
                (patternTrials.length > 0 ? (
                  renderTrialTable(
                    "가격 패턴 전략군 (PATTERN) 독립 순위",
                    "구조 패턴 모델 기준 · SAFE 계열과 별도 순위 산정",
                    patternTrials,
                    "ranking-group-pattern",
                  )
                ) : candFamilyFilter === "pattern_canonical" ? (
                  <div className="notice-strip">
                    <span>PATTERN 계열 통과 후보 없음</span>
                  </div>
                ) : null)}
            </>
          )
        ) : terminalTab === "charts" ? (
          <div className="charts-split">
            <div className="chart-surface">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                <h3>최상위 후보 수익 곡선</h3>
                <span style={{ fontSize: 12, color: "var(--ss-muted)" }}>
                  {bestMiniSeries ? bestCard?.readableName : "실측 미니 시리즈"}
                </span>
              </div>
              {bestMiniSeries ? (
                <svg viewBox="0 0 420 175" style={{ width: "100%", height: "auto" }}>
                  {(() => {
                    const minV = Math.min(0, ...bestMiniSeries);
                    const maxV = Math.max(0.01, ...bestMiniSeries);
                    const span = Math.max(0.01, maxV - minV);
                    const mapY = (v: number) => 150 - ((v - minV) / span) * 124;
                    const pts = bestMiniSeries
                      .map((v, i) => {
                        const x =
                          36 +
                          (bestMiniSeries.length === 1
                            ? 180
                            : (i / (bestMiniSeries.length - 1)) * 368);
                        return `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${mapY(v).toFixed(1)}`;
                      })
                      .join(" ");
                    const zeroY = mapY(0);
                    return (
                      <>
                        <line x1="36" y1={zeroY} x2="404" y2={zeroY} stroke="rgba(255,255,255,0.22)" />
                        <text x="6" y="24" fill="#1cd898" fontSize="10.5">
                          {(maxV * 100).toFixed(1)}%
                        </text>
                        <text x="6" y="156" fill="#eb6674" fontSize="10.5">
                          {(minV * 100).toFixed(1)}%
                        </text>
                        <path d={pts} stroke="#1cd898" strokeWidth="2.2" fill="none" />
                      </>
                    );
                  })()}
                </svg>
              ) : (
                <div style={{ padding: "28px 0", textAlign: "center", color: "var(--ss-muted)", fontSize: 14 }}>
                  표시할 실측 수익 곡선 데이터가 아직 없습니다. (후보 평가 완료 시 실제 결과 기준으로만 표시합니다)
                </div>
              )}
            </div>

            <div className="chart-surface">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                <h3>후보 평가 퍼널 &amp; 탈락 사유</h3>
                <span style={{ fontSize: 12, color: "var(--ss-muted)" }}>실측 카운트 기반</span>
              </div>
              <div className="funnel-row">
                <div className="funnel-top">
                  <span>전체 평가 실험</span>
                  <strong className="tnum">{countLabel(evaluated)}</strong>
                </div>
                <div className="mini-track" style={{ height: 6 }}>
                  <i style={{ width: evaluated != null && evaluated > 0 ? "100%" : "0%", background: "var(--ss-sky)" }} />
                </div>
              </div>
              <div className="funnel-row">
                <div className="funnel-top">
                  <span>1차 기준 통과 (게이트)</span>
                  <strong className="tnum" style={{ color: "var(--ss-brand)" }}>
                    {countLabel(gatePassed)}{passPct != null ? ` · ${passPct}%` : ""}
                  </strong>
                </div>
                <div className="mini-track" style={{ height: 6 }}>
                  <i
                    style={{
                      width: `${passPct ?? 0}%`,
                      background: "var(--ss-brand)",
                    }}
                  />
                </div>
              </div>
              <div className="funnel-row">
                <div className="funnel-top">
                  <span>기준 미달 탈락</span>
                  <strong className="tnum" style={{ color: "var(--ss-warn-ink)" }}>
                    {countLabel(rejected)}{rejPct != null ? ` · ${rejPct}%` : ""}
                  </strong>
                </div>
                <div className="mini-track" style={{ height: 6 }}>
                  <i
                    style={{
                      width: `${rejPct ?? 0}%`,
                      background: "var(--ss-warn)",
                    }}
                  />
                </div>
              </div>
              {rejectionList.length > 0 ? (
                <div style={{ borderTop: "1px solid var(--ss-hairline-subtle)", paddingTop: 8, display: "grid", gap: 6 }}>
                  {rejectionList.slice(0, 6).map((r) => (
                    <div key={r.code} style={{ display: "flex", justifyContent: "space-between", fontSize: 13, color: "var(--ss-ink-2)" }}>
                      <span>{r.label}</span>
                      <strong className="tnum">{r.count}건</strong>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        ) : terminalTab === "validation" ? (
          <div className="val-grid">
            <div className="val-cell">
              <div className="val-head">
                <strong>1. 분리 기간 검증 (Holdout)</strong>
                <span className={`val-status-txt ${heldOutState?.result ? "is-ok" : "is-wait"}`}>
                  {heldOutState?.result ? "실행됨" : heldOutState?.reservation ? "예약됨" : "미실행"}
                </span>
              </div>
              <div className="val-why">탐색 과정에서 제외한 별도 구간으로 표본 외 검증을 수행합니다.</div>
              <div className="val-result">
                {heldOutState?.result
                  ? heldOutState.result.sampleSufficient
                    ? `검증 완료 (${heldOutState.result.evaluation?.windows[0]?.metrics.totalReturn != null ? `${(heldOutState.result.evaluation.windows[0].metrics.totalReturn * 100).toFixed(1)}%` : "표본 충족"})`
                    : "표본 부족 (insufficient_evidence)"
                  : heldOutState?.reservation
                    ? `${heldOutState.reservation.fromUtc.slice(0, 10)} ~ ${heldOutState.reservation.toUtc.slice(0, 10)}`
                    : "독립 검증 대기 (완료 후 가능)"}
              </div>
              <button
                type="button"
                className="btn btn-neutral btn-sm"
                style={{ marginTop: "auto" }}
                disabled={!canRunResearch || detail.status !== "completed" || !holdoutTarget || !heldOutState?.reservation}
                onClick={() => {
                  if (holdoutTarget) onRunHoldout(holdoutTarget);
                }}
              >
                {heldOutState?.reservation ? "최고 후보 Holdout 검증" : "예약된 Holdout 구간 없음"}
              </button>
            </div>

            <div className="val-cell">
              <div className="val-head">
                <strong>2. 순차 검증 (Walk-Forward)</strong>
                <span className="val-status-txt is-wait">
                  {detail.status === "completed" ? "별도 프로토콜 확인" : "대기"}
                </span>
              </div>
              <div className="val-why">과거 구간을 순차 분할해 시간 이동에 따른 일관성을 점검합니다.</div>
              <div className="val-result">
                {resultsSummary?.selectionSummary.nextActions[0] ?? "상세 검증은 탐색 결과(/results)에서 확인합니다."}
              </div>
            </div>

            <div className="val-cell">
              <div className="val-head">
                <strong>3. 과적합 확률 (CSCV/PBO)</strong>
                <span className={`val-status-txt ${resultsSummary?.cscvEvidence?.available ? "is-ok" : "is-wait"}`}>
                  {resultsSummary?.cscvEvidence?.available ? "산출됨" : "미사용"}
                </span>
              </div>
              <div className="val-why">표본 내 최적 설정이 표본 밖에서 무너질 확률을 점검합니다.</div>
              <div className="val-result tnum">
                {resultsSummary?.cscvEvidence?.available
                  ? `PBO ${(resultsSummary.cscvEvidence.pbo * 100).toFixed(1)}%`
                  : "CSCV 분할 미설정 또는 산출 전"}
              </div>
            </div>

            <div className="val-cell">
              <div className="val-head">
                <strong>4. 비용 1.5x 스트레스</strong>
                <span className={`val-status-txt ${(resultsSummary?.counts.stageCostPassed ?? 0) > 0 ? "is-ok" : "is-wait"}`}>
                  {resultsSummary ? `${resultsSummary.counts.stageCostPassed}건 통과` : "대기"}
                </span>
              </div>
              <div className="val-why">편도 비용 및 1.5x 악화 비용에서도 수익성을 유지하는지 확인합니다.</div>
              <div className="val-result tnum">
                {resultsSummary
                  ? `비용 검증 통과 ${resultsSummary.counts.stageCostPassed}건`
                  : "요약 불러오는 중"}
              </div>
            </div>

            <div className="val-cell">
              <div className="val-head">
                <strong>5. 설정값 민감도 (Jitter)</strong>
                <span className={`val-status-txt ${detail.completedAnalysisContext?.jitterEnabled ? "is-ok" : "is-wait"}`}>
                  {detail.completedAnalysisContext?.jitterEnabled === false ? "미사용" : "점검 대상"}
                </span>
              </div>
              <div className="val-why">인접 파라미터 변동 시 성과가 급락하지 않는지 확인합니다.</div>
              <div className="val-result tnum">
                {passedTrials.some((t) => t.jitterPassed != null)
                  ? `민감도 통과 ${passedTrials.filter((t) => t.jitterPassed === true).length} / ${passedTrials.length}건`
                  : "민감도 결과 없음"}
              </div>
            </div>

            <div className="val-cell">
              <div className="val-head">
                <strong>6. 최종 추천 적합 수</strong>
                <span className={`val-status-txt ${(resultsSummary?.counts.stageFinalRecommendable ?? 0) > 0 ? "is-ok" : "is-wait"}`}>
                  {resultsSummary ? `${resultsSummary.counts.stageFinalRecommendable}건` : "대기"}
                </span>
              </div>
              <div className="val-why">1차 게이트, 비용, 표본 및 과적합 기준을 모두 통과한 최종 후보 수입니다.</div>
              <div className="val-result tnum">
                {resultsSummary
                  ? `최종 추천 가능 ${resultsSummary.counts.stageFinalRecommendable}건`
                  : "집계 중"}
              </div>
            </div>
          </div>
        ) : (
          <div style={{ display: "grid", gap: 4 }}>
            {feedRows.length === 0 ? (
              <div className="notice-strip">
                <span>표시할 이벤트가 없습니다.</span>
              </div>
            ) : (
              feedRows.map((row) => (
                <div key={row.key} className="stream-item">
                  <span className="tnum" style={{ fontSize: 13, color: "var(--ss-muted)" }}>
                    {row.time}
                  </span>
                  <div>
                    <strong>{row.title}</strong>
                    <div style={{ fontSize: 13.5, color: "var(--ss-muted)" }}>{row.desc}</div>
                    <details style={{ marginTop: 4, fontSize: 12, color: "var(--ss-muted-2)" }}>
                      <summary style={{ cursor: "pointer" }}>기술 이벤트 코드</summary>
                      <code>{row.raw}</code>
                    </details>
                  </div>
                  <span style={{ fontSize: 12, color: "var(--ss-ink-2)" }}>{row.kind}</span>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </section>
  );
}
