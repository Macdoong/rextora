"use client";

import type { ArenaView } from "@/src/lib/rextora/scalpArena/sessionEngine";
import type { Side } from "@/src/lib/rextora/scalpArena/types";
import { isManualPractice } from "@/src/lib/rextora/scalpArena/practice";
import { arenaV2EntryBlockReason, arenaV2MarginReturnPct, arenaV2SkipBlockReason } from "./arenaV2Presentation";

export function ArenaV2TradeControls({
  view,
  busy,
  onAct,
}: {
  view: ArenaView;
  busy: boolean;
  onAct: (body: Record<string, unknown>) => void;
}) {
  const position = view.openPositions.find((item) => item.symbol === view.session.selectedSymbol) ?? view.openPositions[0];
  const manual = isManualPractice(view.session);
  const longReason = arenaV2EntryBlockReason(view, "long", busy);
  const shortReason = arenaV2EntryBlockReason(view, "short", busy);
  const skipReason = arenaV2SkipBlockReason(view, busy);
  const closeReason = busy ? "요청을 처리하고 있습니다." : !position ? "열린 포지션이 없습니다." : null;
  const quote = view.session.quotes[view.session.selectedSymbol];
  const actionStatus = busy ? "모의 조작을 처리하고 있습니다."
    : position ? `${position.symbol} 포지션이 열려 있습니다. 새 진입은 잠겨 있습니다.`
      : manual ? manualStatus(view, longReason, shortReason)
      : quote?.direction === "long" ? `상승 관측 · 숏 진입 제한: ${shortReason ?? "상승 방향 조건 불충족"}`
        : quote?.direction === "short" ? `하락 관측 · 롱 진입 제한: ${longReason ?? "하락 방향 조건 불충족"}`
          : `관망 구간 · ${quote?.reasonsMissing[0] ?? longReason ?? shortReason ?? "진입 조건을 확인할 수 없습니다."}`;
  return (
    <div className="v2-actions-wrap" data-testid="arena-v2-actions" aria-busy={busy}>
      <div className={`v2-action-grid${position ? " has-open-position" : ""}`}>
        {position ? <ActionButton side="close" disabled={Boolean(closeReason)} reason={closeReason} onClick={() => position && onAct({ action: "close", positionId: position.id })} /> : <>
          <ActionButton side="long" manual={manual} disabled={Boolean(longReason)} reason={longReason} onClick={() => onAct({ action: "enter", side: "long", symbol: view.session.selectedSymbol })} />
          <ActionButton side="short" manual={manual} disabled={Boolean(shortReason)} reason={shortReason} onClick={() => onAct({ action: "enter", side: "short", symbol: view.session.selectedSymbol })} />
          {!manual ? <ActionButton side="skip" disabled={Boolean(skipReason)} reason={skipReason} onClick={() => {
            const opportunity = view.opportunities.find((item) => item.symbol === view.session.selectedSymbol);
            if (opportunity) onAct({ action: "skip", opportunityId: opportunity.id });
          }} /> : null}
        </>}
      </div>
      <div className="v2-action-context" aria-live="polite">
        {position ? <><span className="v2-position-live-dot" /><strong>{position.symbol} 포지션 열림</strong><span>즉시 청산은 기존 모의 엔진을 호출합니다.</span></>
          : <><span className="v2-position-empty-dot" /><strong>판정과 실행 상태</strong><span>{actionStatus}</span></>}
      </div>
    </div>
  );
}

export function ArenaV2MobileActions({
  view,
  busy,
  onAct,
}: {
  view: ArenaView;
  busy: boolean;
  onAct: (body: Record<string, unknown>) => void;
}) {
  const position = view.openPositions.find((item) => item.symbol === view.session.selectedSymbol) ?? view.openPositions[0];
  const manual = isManualPractice(view.session);
  const longReason = arenaV2EntryBlockReason(view, "long", busy);
  const shortReason = arenaV2EntryBlockReason(view, "short", busy);
  const skipReason = arenaV2SkipBlockReason(view, busy);
  const closeReason = busy ? "요청을 처리하고 있습니다." : !position ? "열린 포지션이 없습니다." : null;
  const quote = view.session.quotes[view.session.selectedSymbol];
  const pnlTone = position?.unrealized === 0 ? "flat" : (position?.unrealized ?? 0) > 0 ? "positive" : "negative";
  const marginReturn = arenaV2MarginReturnPct(position);
  const visibleBlocker = manual ? manualStatus(view, longReason, shortReason) : quote?.direction === "long"
    ? longReason ? `롱 진입 제한 · ${longReason}` : shortReason ? `숏 진입 제한 · ${shortReason}` : "롱 진입 가능"
    : quote?.direction === "short"
      ? shortReason ? `숏 진입 제한 · ${shortReason}` : longReason ? `롱 진입 제한 · ${longReason}` : "숏 진입 가능"
      : `관망 · ${longReason ?? shortReason ?? quote?.reasonsMissing[0] ?? "진입 조건 확인 불가"}`;
  return <aside className="arena-v2-mobile-actionbar" aria-label="모의 매매 조작" data-testid="arena-v2-mobile-actionbar">
    {position ? <div className="v2-mobile-position-summary" aria-live="polite"><span>{position.symbol} · {position.side === "long" ? "롱" : "숏"} 포지션</span><strong className={pnlTone}>미실현 순손익 {position.unrealized > 0 ? "+" : ""}{money(position.unrealized)} USDT</strong><small>{marginReturn == null ? "증거금 수익률 —" : `증거금 수익률 ${marginReturn > 0 ? "+" : ""}${marginReturn.toFixed(2)}%`}</small></div>
      : <div className={`v2-sticky-action-grid${manual ? " is-manual" : ""}`}>
        <button className="v2-sticky-action is-long" type="button" disabled={Boolean(longReason)} title={longReason ?? undefined} aria-label={longReason ? "롱 진입. 비활성화 사유: " + longReason : "롱 진입"} onClick={() => onAct({ action: "enter", side: "long", symbol: view.session.selectedSymbol })}>롱 <b aria-hidden="true">↗</b><small>{longReason ? "진입 제한" : manual ? "수동 선택" : "상승 진입"}</small></button>
        <button className="v2-sticky-action is-short" type="button" disabled={Boolean(shortReason)} title={shortReason ?? undefined} aria-label={shortReason ? "숏 진입. 비활성화 사유: " + shortReason : "숏 진입"} onClick={() => onAct({ action: "enter", side: "short", symbol: view.session.selectedSymbol })}>숏 <b aria-hidden="true">↘</b><small>{shortReason ? "진입 제한" : manual ? "수동 선택" : "하락 진입"}</small></button>
        {!manual ? <button className="v2-sticky-action is-skip" type="button" disabled={Boolean(skipReason)} title={skipReason ?? undefined} aria-label={skipReason ? "관망. 비활성화 사유: " + skipReason : "관망"} onClick={() => {
          const opportunity = view.opportunities.find((item) => item.symbol === view.session.selectedSymbol);
          if (opportunity) onAct({ action: "skip", opportunityId: opportunity.id });
        }}>관망 <b aria-hidden="true">Ⅱ</b><small>{skipReason ? "관망 제한" : "기회를 건너뜀"}</small></button> : null}
      </div>}
    {position ? <button className="v2-sticky-action is-close" type="button" disabled={Boolean(closeReason)} title={closeReason ?? undefined} aria-label={closeReason ? "즉시 청산. 비활성화 사유: " + closeReason : "즉시 청산"} onClick={() => onAct({ action: "close", positionId: position.id })}>즉시 청산 <b aria-hidden="true">×</b></button>
      : <p className="v2-mobile-action-status" role="status">{visibleBlocker}</p>}
    {position && closeReason ? <p className="v2-mobile-action-status" role="status">{closeReason}</p> : null}
  </aside>;
}

function manualStatus(view: ArenaView, long: string | null, short: string | null) {
  if (view.session.status === "ended") return "세션 종료 · 새 진입 없음";
  if (long && short) return `진입 제한 · ${long}`;
  if (long || short) return `진입 가능 · ${long ? "숏" : "롱"} 선택 또는 대기`;
  return "진입 가능 · 롱 또는 숏을 선택하거나 대기";
}

function ActionButton({ side, disabled, reason, onClick, manual }: { side: Side | "skip" | "close"; disabled: boolean; reason: string | null; onClick: () => void; manual?: boolean }) {
  const config = side === "long" ? { label: "롱 진입", mark: "↗" }
    : side === "short" ? { label: "숏 진입", mark: "↘" }
      : side === "skip" ? { label: "관망", mark: "Ⅱ" }
        : { label: "즉시 청산", mark: "×" };
  return <button
    type="button"
    className={`v2-action v2-action-${side}`}
    data-action={side}
    disabled={disabled}
    title={reason ?? undefined}
    aria-label={reason ? `${config.label}. 비활성화 사유: ${reason}` : config.label}
    aria-describedby={reason ? `v2-reason-${side}` : undefined}
    onClick={onClick}
  >
    <span className="v2-action-mark" aria-hidden="true">{config.mark}</span>
    <span className="v2-action-copy"><strong>{config.label}</strong><em id={reason ? `v2-reason-${side}` : undefined}>{reason ?? (side === "close" ? "포지션 종료" : side === "skip" ? "조건을 건너뜀" : manual ? "수동 방향 선택" : side === "long" ? "상승 방향 조건" : "하락 방향 조건")}</em></span>
  </button>;
}

function money(value: number) {
  return new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
}
