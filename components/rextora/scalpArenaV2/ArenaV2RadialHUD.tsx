"use client";

import { UNVALIDATED_SIGNAL_NOTE } from "@/src/lib/rextora/scalpArena/researchStatus";
import { assessArenaMarketFreshness, type ArenaMarketFreshnessAssessment } from "@/src/lib/rextora/scalpArena/marketFreshness";
import type { ArenaView } from "@/src/lib/rextora/scalpArena/sessionEngine";
import { arenaClockTime } from "@/components/rextora/scalpArena/arenaDisplay";
import type { WatchQuote } from "@/src/lib/rextora/scalpArena/types";
import { eligibilityChecks, JUDGMENT_LONG_THRESHOLD, JUDGMENT_SHORT_THRESHOLD } from "@/components/rextora/scalpArena/arenaEligibility";
import { entryBlockKind, entryBlockKindLabel } from "@/components/rextora/scalpArena/arenaEligibility";
import { arenaGaugeIndicatorPlacement, arenaV2EntryBlockReason, formatArenaV2Score } from "./arenaV2Presentation";
import { isManualPractice } from "@/src/lib/rextora/scalpArena/practice";
import { ArenaAnimatedNumber } from "./ArenaAnimatedNumber";
import { useEffect, useRef, useState } from "react";

function point(value: number, radius: number) {
  const angle = (135 + ((Math.max(-1, Math.min(1, value)) + 1) / 2) * 270) * Math.PI / 180;
  return { x: 120 + Math.cos(angle) * radius, y: 104 + Math.sin(angle) * radius };
}

function arc(from: number, to: number, radius: number) {
  const start = point(from, radius);
  const end = point(to, radius);
  const a0 = 135 + ((from + 1) / 2) * 270;
  const a1 = 135 + ((to + 1) / 2) * 270;
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius} ${radius} 0 ${large} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

export function ArenaV2RadialHUD({
  view,
  quote,
  freshness: freshnessProp,
}: {
  view: ArenaView;
  quote?: WatchQuote;
  freshness?: ArenaMarketFreshnessAssessment;
}) {
  const session = view.session;
  const [fallbackNowMs] = useState(() => Date.now());
  const resolvedFreshness = freshnessProp ?? assessArenaMarketFreshness({
    updatedAt: quote?.updatedAt ?? null,
    nowMs: fallbackNowMs,
    connection: quote?.connection ?? null,
    mode: session.mode,
    sessionActive: session.status === "running",
  });
  const quoteStaleOrInactive = session.mode === "live_paper" && !resolvedFreshness.isFresh;
  const manual = isManualPractice(session);
  const score = quote?.score ?? null;
  const indicator = score == null ? null : point(score, 70);
  const ticks = Array.from({ length: 21 }, (_, index) => -1 + index / 10);
  const checks = eligibilityChecks({
    quote,
    available: view.available,
    orderMargin: session.orderMargin,
    hasPosition: view.openPositions.length > 0,
    entriesPaused: session.risk.entriesPaused,
    sessionActive: session.status === "running",
  });
  const keyChecks = checks.filter((item) => ["data", "direction", "long-threshold", "short-threshold", "move", "position", "balance", "pause"].includes(item.id));
  const thresholdCheck = keyChecks.find((item) => item.id === (quote?.direction === "long" ? "long-threshold" : quote?.direction === "short" ? "short-threshold" : "direction"));
  const longBlockReason = arenaV2EntryBlockReason(view, "long", false);
  const shortBlockReason = arenaV2EntryBlockReason(view, "short", false);
  const manualLong = manual ? longBlockReason : null;
  const manualShort = manual ? shortBlockReason : null;
  const executionReason = manual ? (manualLong && manualShort ? manualLong : null)
    : quote?.direction === "long" || quote?.direction === "short"
    ? quote.direction === "long" ? longBlockReason : shortBlockReason
    : quote?.reasonsMissing[0] ?? "시장 방향 조건을 아직 확인하지 못했습니다.";
  const executionKind = entryBlockKind(executionReason);
  const readiness = quote?.connection === "stale" || quote?.connection === "error"
    ? "데이터 확인 필요"
    : quote?.direction === "long" ? "상승 방향 조건 충족"
      : quote?.direction === "short" ? "하락 방향 조건 충족"
    : manual ? "관측 참고" : "관망 구간";
  const description = score == null
    ? `지표 점수 확인 불가. 숏 기준 ${JUDGMENT_SHORT_THRESHOLD.toFixed(2)}, 롱 기준 ${JUDGMENT_LONG_THRESHOLD.toFixed(2)}. 수익 확률이 아닙니다.`
    : `시장 관측 점수 ${score.toFixed(3)}. 숏 기준 ${JUDGMENT_SHORT_THRESHOLD.toFixed(2)}, 롱 기준 ${JUDGMENT_LONG_THRESHOLD.toFixed(2)}. 수익 확률이 아닙니다.`;
  const scorePosition = score == null ? null : arenaGaugeIndicatorPlacement(score);
  const metCount = keyChecks.filter((item) => item.state === "충족").length;
  const failedCount = keyChecks.filter((item) => item.state === "미충족").length;
  const unknownCount = keyChecks.filter((item) => item.state === "확인 불가").length;
  const previousScore = useRef<{ updatedAt: number; score: number } | null>(null);
  const [scoreTrend, setScoreTrend] = useState<"상승" | "하락" | "유지" | "확인 대기">("확인 대기");
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (score == null || quote?.updatedAt == null) {
        previousScore.current = null;
        setScoreTrend("확인 대기");
        return;
      }
      const previous = previousScore.current;
      if (previous && previous.updatedAt !== quote.updatedAt) {
        setScoreTrend(score > previous.score ? "상승" : score < previous.score ? "하락" : "유지");
      }
      previousScore.current = { updatedAt: quote.updatedAt, score };
    }, 0);
    return () => window.clearTimeout(timer);
  }, [quote?.updatedAt, score]);

  const reasonMet = (needle: string) => Boolean(quote?.reasonsMet.some((reason) => reason.includes(needle)));
  const reasonMissing = (needle: string) => Boolean(quote?.reasonsMissing.some((reason) => reason.includes(needle)));
  const sideObservation = (side: "long" | "short") => {
    if (!quote || score == null || quote.connection === "stale" || quote.connection === "error" || quoteStaleOrInactive) return "시세 확인 필요";
    if (quote.direction === side) return "관측 방향 조건 충족";
    const thresholdReached = side === "long" ? score >= JUDGMENT_LONG_THRESHOLD : score <= JUDGMENT_SHORT_THRESHOLD;
    return thresholdReached ? "점수 기준 충족 · 추가 조건 미충족" : "관측 기준 미충족";
  };
  const compactSideObservation = (side: "long" | "short") => {
    if (!quote || score == null || quote.connection === "stale" || quote.connection === "error" || quoteStaleOrInactive) return "시세 확인";
    if (quote.direction === side) return "방향 충족";
    const thresholdReached = side === "long" ? score >= JUDGMENT_LONG_THRESHOLD : score <= JUDGMENT_SHORT_THRESHOLD;
    return thresholdReached ? "추가 조건" : "점수 대기";
  };
  const sideObservationState = (side: "long" | "short") => !quote || score == null || quote.connection === "stale" || quote.connection === "error" || quoteStaleOrInactive
    ? "unknown"
    : quote.direction === side ? "eligible" : "blocked";
  const sideExecution = (block: string | null) => manual
    ? block ? "진입 차단" : "수동 허용"
    : block ? "진입 차단" : "조건 통과";
  const freshness = session.mode === "virtual"
    ? "가상 연습 시세"
    : resolvedFreshness.statusLabelKo;
  const liveMarkerLabel = session.mode === "virtual"
    ? "가상 시세"
    : resolvedFreshness.isFresh
      ? "공개 시세"
      : resolvedFreshness.state === "stopped"
        ? "과거 시세 · 중지"
        : resolvedFreshness.state === "stale"
          ? "시세 정체"
          : resolvedFreshness.state === "disconnected"
            ? "연결 끊김"
            : "시세 확인";
  const compactFreshnessLabel = session.mode === "virtual"
    ? "가상"
    : resolvedFreshness.isFresh
      ? "공개"
      : resolvedFreshness.state === "stopped"
        ? "과거"
        : resolvedFreshness.state === "stale"
          ? "정체"
          : resolvedFreshness.state === "disconnected"
            ? "오류"
            : "대기";
  const takerFlow = reasonMet("최근 캔들에서 매수 체결이 많습니다") ? "매수 체결 우세"
    : reasonMet("최근 캔들에서 매도 체결이 많습니다") ? "매도 체결 우세"
      : reasonMissing("어느 쪽으로도 기울지 않았습니다") ? "중립"
        : reasonMissing("최근 체결 방향이 없습니다") ? "데이터 부족" : "확인 불가";
  const vwapRelation = reasonMet("현재 가격이 평균 가격보다 위입니다") ? "평균 가격 위"
    : reasonMet("현재 가격이 평균 가격보다 아래입니다") ? "평균 가격 아래"
      : reasonMissing("평균 가격을 계산할 거래량이 없습니다") ? "데이터 부족" : "기울기 기준 미충족";
  const longerMovement = reasonMet("짧은 구간과 다섯 캔들 흐름이 같은 방향입니다") ? "짧은·5캔들 방향 일치"
    : reasonMissing("다섯 캔들 흐름이 없습니다") ? "5캔들 데이터 부족"
      : reasonMissing("시간 구간별 방향이 서로 다릅니다") ? "시간 구간 방향 불일치" : "확인 불가";
  const signalRows = [
    { label: "호가 잔량 불균형", value: quote?.pressure == null ? "확인 불가" : `${quote.pressure > 0 ? "+" : ""}${(quote.pressure * 100).toFixed(1)}%`, note: quote?.pressure == null ? "호가 잔량 없음" : quote.pressure > 0 ? "매수 잔량 우세" : quote.pressure < 0 ? "매도 잔량 우세" : "중립" },
    { label: "최근 체결 방향", value: takerFlow, note: "최근 캔들 체결 비중 조건" },
    { label: "직전 가격 흐름", value: quote?.flow === "up" ? "상승" : quote?.flow === "down" ? "하락" : quote?.flow === "flat" ? "중립" : "확인 불가", note: "실제 관측 흐름" },
    { label: "짧은·긴 구간 비교", value: longerMovement, note: "최근 캔들 조건 결과" },
    { label: "VWAP 관계", value: vwapRelation, note: "최근 거래량 가중 가격 조건" },
    { label: "수익률 변동성", value: quote?.volatility == null ? "확인 불가" : `${(quote.volatility * 10_000).toFixed(1)} bp`, note: reasonMissing("변동성이 커서 방향을 낮춰 봤습니다") ? "점수 감쇠 적용" : quote?.volatility == null ? "데이터 없음" : "감쇠 조건 미적용" },
    { label: "호가 간격 제한", value: reasonMissing("호가 간격이 넓습니다") ? "미충족" : quote?.costBps == null ? "확인 불가" : "충족", note: reasonMissing("호가 간격이 넓습니다") ? "기존 폭 제한 초과" : "기존 폭 제한 이내" },
    { label: "예상 움직임 · 왕복 비용", value: quote?.expectedMoveBps == null || quote?.costBps == null ? "확인 불가" : `${quote.expectedMoveBps.toFixed(1)} · ${quote.costBps.toFixed(1)} bp`, note: "예상 폭 · 비용 추정치" },
  ];
  return (
    <section className="v2-panel v2-instrument-panel" aria-labelledby="v2-instrument-title" data-testid="arena-v2-hud">
      <header className="v2-panel-heading">
        <h2 id="v2-instrument-title">시장 관측</h2>
        <span className="v2-live-marker"><i />{liveMarkerLabel}</span>
      </header>
      <div className="v2-observation-summary">
        <span className={`v2-observation-direction ${quote?.direction ?? "wait"}`}><i />관측 방향 · {quote?.preferenceLabel ?? "확인 대기"}</span>
        <span>{quote?.updatedAt ? `${quoteStaleOrInactive ? "과거 수신" : "수신"} KST ${arenaClockTime(quote.updatedAt)}${quoteStaleOrInactive ? ` (${resolvedFreshness.ageLabelKo})` : ""}` : "수신 시각 없음"}</span>
      </div>
      <div className="v2-mobile-observation" data-testid="arena-v2-mobile-observation">
        <div className="v2-mobile-observation-lead">
          <span className={`v2-mobile-observation-state ${quote?.direction ?? "wait"}`} data-testid="arena-v2-mobile-observation-state">
            {score == null ? "관측 입력 부족" : quote?.direction === "long" ? "롱 방향 조건" : quote?.direction === "short" ? "숏 방향 조건" : "중립 관측"}
          </span>
          <strong data-testid="arena-v2-mobile-score" data-score-raw={score ?? "unavailable"}>{formatArenaV2Score(score)}</strong>
          <span className="v2-mobile-score-trend" data-score-trend={scoreTrend} aria-label={`점수 ${scoreTrend} · 흐름 ${quote?.flow === "up" ? "상승" : quote?.flow === "down" ? "하락" : quote?.flow === "flat" ? "중립" : "확인 불가"}`}>
            <span className="v2-mobile-score-trend-full">점수 {scoreTrend} · 흐름 {quote?.flow === "up" ? "상승" : quote?.flow === "down" ? "하락" : quote?.flow === "flat" ? "중립" : "확인 불가"}</span>
            <span className="v2-mobile-score-trend-compact" aria-hidden="true">흐름 {scoreTrend === "상승" ? "↑" : scoreTrend === "하락" ? "↓" : scoreTrend === "유지" ? "→" : "·"}</span>
          </span>
        </div>
        <div className="v2-mobile-gauge-line">
          <div className="v2-mobile-gauge" role="img" aria-label={description} data-score={score ?? "unavailable"} data-testid="arena-v2-horizontal-gauge">
            <span className="v2-mobile-gauge-zone is-short" />
            <span className="v2-mobile-gauge-zone is-neutral" />
            <span className="v2-mobile-gauge-zone is-long" />
            <i className="v2-mobile-gauge-threshold is-short" aria-hidden="true" />
            <i className="v2-mobile-gauge-threshold is-long" aria-hidden="true" />
            {score != null && scorePosition ? <i className="v2-mobile-gauge-marker" data-testid="arena-v2-mobile-score-marker" data-score-raw={score} data-score-bounded={Math.max(-1, Math.min(1, score))} data-position-percent={scorePosition.percent} data-edge-offset={scorePosition.edgeOffsetPx} style={{ left: `calc(${scorePosition.percent}% + ${scorePosition.edgeOffsetPx}px)` }} /> : null}
          </div>
          <div className="v2-mobile-gauge-scale" aria-hidden="true"><span>숏 −{Math.abs(JUDGMENT_SHORT_THRESHOLD).toFixed(2)}</span><span>중립</span><span>롱 +{JUDGMENT_LONG_THRESHOLD.toFixed(2)}</span></div>
        </div>
        <div className="v2-mobile-entry-conditions" data-testid="arena-v2-side-conditions">
          <span data-side="long" data-observation={sideObservationState("long")} data-execution={longBlockReason ? "blocked" : "allowed"} aria-label={`롱 · ${sideObservation("long")} · ${sideExecution(longBlockReason)}`} title={`롱 · ${sideObservation("long")} · ${sideExecution(longBlockReason)}`}>
            <b>롱</b><small>{compactSideObservation("long")}</small><em>{manual ? longBlockReason ? "차단" : "수동" : longBlockReason ? "차단" : "허용"}</em>
          </span>
          <span data-side="short" data-observation={sideObservationState("short")} data-execution={shortBlockReason ? "blocked" : "allowed"} aria-label={`숏 · ${sideObservation("short")} · ${sideExecution(shortBlockReason)}`} title={`숏 · ${sideObservation("short")} · ${sideExecution(shortBlockReason)}`}>
            <b>숏</b><small>{compactSideObservation("short")}</small><em>{manual ? shortBlockReason ? "차단" : "수동" : shortBlockReason ? "차단" : "허용"}</em>
          </span>
        </div>
        <div className="v2-mobile-observation-meta">
          <div className="v2-mobile-gate-counts" data-testid="arena-v2-gate-counts" aria-label={`조건 충족 ${metCount}, 미충족 ${failedCount}, 미확인 ${unknownCount}`}>
            <span aria-label={`충족 ${metCount}`}>충족 <b>{metCount}</b></span><span aria-label={`미충족 ${failedCount}`}>미충족 <b>{failedCount}</b></span><span aria-label={`미확인 ${unknownCount}`}>미확인 <b>{unknownCount}</b></span>
          </div>
          {executionReason ? <span className="v2-mobile-block-reason" data-testid="arena-v2-mobile-block-reason" title={executionReason} aria-label={`진입 차단 사유: ${executionReason}`}>차단 · {executionReason}</span> : null}
          <div className="v2-mobile-freshness" data-connection={resolvedFreshness.connectionTone} data-freshness-state={resolvedFreshness.state} data-updated-at={quote?.updatedAt ?? ""} aria-label={`${freshness}${quote?.updatedAt ? ` · ${arenaClockTime(quote.updatedAt)} KST` : " · 수신 시각 없음"}`} title={`${freshness}${quote?.updatedAt ? ` · ${arenaClockTime(quote.updatedAt)} KST` : " · 수신 시각 없음"}`}>
            <i aria-hidden="true" />{compactFreshnessLabel}{quote?.updatedAt ? ` · ${arenaClockTime(quote.updatedAt)}` : ""}
          </div>
        </div>
      </div>
      <div className="v2-instrument-wrap">
        <svg className="v2-radial" viewBox="0 0 240 188" role="img" aria-label={description} data-score={score ?? "unavailable"} data-testid="arena-v2-radial">
          <defs>
            <linearGradient id="v2-gauge-spectrum" x1="0" y1="0" x2="1" y2="0"><stop stopColor="#F27E93"/><stop offset=".49" stopColor="#6E708A"/><stop offset="1" stopColor="#39D8AF"/></linearGradient>
            <linearGradient id="v2-gauge-lume" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#C5B4FF"/><stop offset="1" stopColor="#8267D6"/></linearGradient>
            <filter id="v2-gauge-glow" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="3" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
          </defs>
          <path d={arc(-1, 1, 88)} className="v2-gauge-outer" />
          <path d={arc(-1, 1, 82)} className="v2-gauge-base" />
          <path d={arc(-1, JUDGMENT_SHORT_THRESHOLD, 82)} className="v2-gauge-short-zone" />
          <path d={arc(JUDGMENT_SHORT_THRESHOLD, JUDGMENT_LONG_THRESHOLD, 82)} className="v2-gauge-neutral-zone" />
          <path d={arc(JUDGMENT_LONG_THRESHOLD, 1, 82)} className="v2-gauge-long-zone" />
          <path d={arc(-1, 1, 75)} className="v2-gauge-inner" />
          {ticks.map((value) => {
            const outer = point(value, value === JUDGMENT_SHORT_THRESHOLD || value === JUDGMENT_LONG_THRESHOLD ? 96 : 92);
            const inner = point(value, value === JUDGMENT_SHORT_THRESHOLD || value === JUDGMENT_LONG_THRESHOLD ? 81 : 86);
            return <line key={value} x1={outer.x} y1={outer.y} x2={inner.x} y2={inner.y} className={value === JUDGMENT_SHORT_THRESHOLD || value === JUDGMENT_LONG_THRESHOLD ? "v2-gauge-threshold" : "v2-gauge-tick"} />;
          })}
          <text x="37" y="43" textAnchor="middle" className="v2-gauge-svg-threshold-value">−{Math.abs(JUDGMENT_SHORT_THRESHOLD).toFixed(2)}</text>
          <text x="37" y="55" textAnchor="middle" className="v2-gauge-svg-threshold-label">숏 기준</text>
          <text x="203" y="43" textAnchor="middle" className="v2-gauge-svg-threshold-value">+{JUDGMENT_LONG_THRESHOLD.toFixed(2)}</text>
          <text x="203" y="55" textAnchor="middle" className="v2-gauge-svg-threshold-label">롱 기준</text>
          <path d="M120 20v12m-6-6h12" className="v2-gauge-axis" />
          {indicator ? <g filter="url(#v2-gauge-glow)"><circle cx={indicator.x} cy={indicator.y} r="9" className="v2-gauge-pointer-halo"/><circle cx={indicator.x} cy={indicator.y} r="4.2" className="v2-gauge-pointer" data-testid="arena-v2-score-marker" data-score-raw={score} data-score-bounded={Math.max(-1, Math.min(1, score ?? 0))} /></g> : null}
          <circle cx="120" cy="104" r="4" className="v2-gauge-pivot" />
        </svg>
        <div className="v2-instrument-value" data-testid="arena-v2-score">
          <span className="v2-instrument-status">{readiness}</span>
          <strong><ArenaAnimatedNumber value={score} format={formatArenaV2Score} durationMs={180} /></strong>
          <small>시장 관측 점수 · 수익 확률 아님</small>
        </div>
        <div className="v2-threshold-label v2-threshold-short"><b>−{Math.abs(JUDGMENT_SHORT_THRESHOLD).toFixed(2)}</b><span>숏 기준</span></div>
        <div className="v2-threshold-label v2-threshold-long"><b>+{JUDGMENT_LONG_THRESHOLD.toFixed(2)}</b><span>롱 기준</span></div>
      </div>
      <div className="v2-readiness-grid" aria-label="판정과 실행 구분">
        <div><span>{manual ? "시장 관측" : "판정 자격"}</span><strong>{manual ? "진입 제한과 별개인 참고 지표" : thresholdCheck ? `${thresholdCheck.label} · ${thresholdCheck.state}` : "방향 확인 불가"}</strong></div>
        <div><span>{manual ? "수동 진입 가능 여부" : "모의 실행"}</span><strong>{manual
          ? view.openPositions.length ? "포지션 열림" : `롱 ${manualLong ? "제한" : "가능"} · 숏 ${manualShort ? "제한" : "가능"}`
          : executionReason ? entryBlockKindLabel(executionKind) ?? "시장 조건" : "사용자 조작 시 가능"}</strong></div>
      </div>
      <div className="v2-primary-blocker" role="status" data-state={executionReason ? "blocked" : "ready"}>
        <span>{manual ? "기술·계좌·세션 제한" : executionReason ? "먼저 확인" : "실행 준비"}</span>
        <strong>{executionReason ?? (manual ? "허용된 방향을 직접 선택하거나 거래 없이 대기할 수 있습니다." : "조건을 확인한 뒤 직접 모의 조작할 수 있습니다.")}</strong>
      </div>
      <div className="v2-gate-heading"><span>{manual ? "관측 조건 · 참고용" : "진입 조건"}</span><strong>충족 {metCount} · 미충족 {failedCount} · 미확인 {unknownCount}</strong></div>
      <details className="v2-gate-disclosure" data-testid="arena-v2-gate-details">
        <summary aria-label={`진입 조건 ${keyChecks.length}개와 시장 입력 ${signalRows.length}개 상세 보기`}>조건과 시장 입력 상세 보기</summary>
        <ul className="v2-gate-list" data-testid="arena-v2-gates">
          {keyChecks.map((item) => <li key={item.id} data-state={item.state}>
            <i aria-hidden="true">{item.state === "충족" ? "✓" : item.state === "미충족" ? "−" : "·"}</i>
            <span>{item.label}</span><b>{item.detail}</b>
          </li>)}
        </ul>
        <ul className="v2-signal-breakdown" data-testid="arena-v2-signal-components" aria-label="실제 시장 관측 입력">
          {signalRows.map((item) => <li key={item.label}><span>{item.label}</span><strong>{item.value}</strong><small>{item.note}</small></li>)}
        </ul>
        <p className="v2-signal-caveat">표시된 값은 관측 입력·조건 결과입니다. 점수는 승률이 아니며, 점수 기준 충족만으로 진입 조건 또는 수익을 보장하지 않습니다.</p>
      </details>
      <p className="v2-unvalidated-note">{view.session.savedStrategy
        ? "관측 점수는 승률이나 수익 추천이 아닙니다. 자동 진입은 별도의 저장 전략 확정 봉 신호로만 판단합니다."
        : UNVALIDATED_SIGNAL_NOTE}</p>
    </section>
  );
}
