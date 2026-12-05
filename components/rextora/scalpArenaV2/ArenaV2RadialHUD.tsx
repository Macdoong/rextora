"use client";

import { UNVALIDATED_SIGNAL_NOTE } from "@/src/lib/rextora/scalpArena/researchStatus";
import type { ArenaView } from "@/src/lib/rextora/scalpArena/sessionEngine";
import { arenaClockTime } from "@/components/rextora/scalpArena/arenaDisplay";
import type { WatchQuote } from "@/src/lib/rextora/scalpArena/types";
import { eligibilityChecks, JUDGMENT_LONG_THRESHOLD, JUDGMENT_SHORT_THRESHOLD } from "@/components/rextora/scalpArena/arenaEligibility";
import { entryBlockKind, entryBlockKindLabel } from "@/components/rextora/scalpArena/arenaEligibility";
import { arenaV2EntryBlockReason, formatArenaV2Score } from "./arenaV2Presentation";
import { isManualPractice } from "@/src/lib/rextora/scalpArena/practice";
import { ArenaAnimatedNumber } from "./ArenaAnimatedNumber";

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

export function ArenaV2RadialHUD({ view, quote }: { view: ArenaView; quote?: WatchQuote }) {
  const session = view.session;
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
  });
  const keyChecks = checks.filter((item) => ["data", "direction", "long-threshold", "short-threshold", "move", "position", "balance", "pause"].includes(item.id));
  const thresholdCheck = keyChecks.find((item) => item.id === (quote?.direction === "long" ? "long-threshold" : quote?.direction === "short" ? "short-threshold" : "direction"));
  const manualLong = manual ? arenaV2EntryBlockReason(view, "long", false) : null;
  const manualShort = manual ? arenaV2EntryBlockReason(view, "short", false) : null;
  const executionReason = manual ? (manualLong && manualShort ? manualLong : null)
    : quote?.direction === "long" || quote?.direction === "short"
    ? arenaV2EntryBlockReason(view, quote.direction, false)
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
  return (
    <section className="v2-panel v2-instrument-panel" aria-labelledby="v2-instrument-title" data-testid="arena-v2-hud">
      <header className="v2-panel-heading">
        <h2 id="v2-instrument-title">시장 관측 계기</h2>
        <span className="v2-live-marker"><i />{quote?.connection === "live" ? "공개 시세" : quote?.connection === "virtual" ? "가상 시세" : quote?.connection === "stale" ? "갱신 지연" : "시세 확인"}</span>
      </header>
      <div className="v2-observation-summary">
        <span className={`v2-observation-direction ${quote?.direction ?? "wait"}`}><i />관측 방향 · {quote?.preferenceLabel ?? "확인 대기"}</span>
        <span>{quote?.updatedAt ? `수신 KST ${arenaClockTime(quote.updatedAt)}` : "수신 시각 없음"}</span>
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
      <div className="v2-gate-heading"><span>{manual ? "관측 점검 · 참고용" : "조건 점검"}</span><strong>{keyChecks.filter((item) => item.state === "충족").length} / {keyChecks.length} 충족</strong></div>
      <details className="v2-gate-disclosure" data-testid="arena-v2-gate-details">
        <summary>세부 조건 {keyChecks.length}개 보기</summary>
        <ul className="v2-gate-list" data-testid="arena-v2-gates">
          {keyChecks.map((item) => <li key={item.id} data-state={item.state}>
            <i aria-hidden="true">{item.state === "충족" ? "✓" : item.state === "미충족" ? "−" : "·"}</i>
            <span>{item.label}</span><b>{item.detail}</b>
          </li>)}
        </ul>
      </details>
      <p className="v2-unvalidated-note">{UNVALIDATED_SIGNAL_NOTE}</p>
    </section>
  );
}
