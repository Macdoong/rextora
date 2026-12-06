"use client";

import type { ArenaView } from "@/src/lib/rextora/scalpArena/sessionEngine";
import { isManualPractice } from "@/src/lib/rextora/scalpArena/practice";
import { arenaV2CloseBlock, arenaV2EntryBlockReason, arenaV2SkipBlockReason } from "./arenaV2Presentation";

export function ArenaV2TradeControls({ view, busy, pendingAction = null, statusMessage = null, onAct }: {
  view: ArenaView;
  busy: boolean;
  pendingAction?: string | null;
  statusMessage?: string | null;
  onAct: (body: Record<string, unknown>) => void;
}) {
  const { session } = view;
  const { position, closeReason } = arenaV2CloseBlock(view, busy);
  const long = arenaV2EntryBlockReason(view, "long", busy);
  const short = arenaV2EntryBlockReason(view, "short", busy);
  const manual = isManualPractice(session);
  const opportunity = view.opportunities.find((item) => item.symbol === session.selectedSymbol);
  const skipReason = arenaV2SkipBlockReason(view, busy);
  const blocked = long && short ? long : long ? `롱: ${long}` : short ? `숏: ${short}` : null;
  return <section className="v2-actions-wrap" data-testid="arena-v2-actions" aria-label="모의 매매 조작" aria-busy={busy}>
    <div className="v2-primary-actions arena-v2-mobile-actionbar" data-testid="arena-v2-mobile-actionbar">
    <div className="v2-action-grid">
      <ActionButton name="long" label="롱 진입" icon="↗" reason={long} manual={manual} pending={pendingAction === "long"} onClick={() => onAct({ action: "enter", side: "long", symbol: session.selectedSymbol })} />
      <ActionButton name="short" label="숏 진입" icon="↘" reason={short} manual={manual} pending={pendingAction === "short"} onClick={() => onAct({ action: "enter", side: "short", symbol: session.selectedSymbol })} />
      <ActionButton name="close" label="즉시 청산" icon="×" reason={closeReason} manual={manual} pending={pendingAction === "close"} onClick={() => { if (position) onAct({ action: "close", positionId: position.id }); }} />
    </div>
    {statusMessage ? <p className="v2-action-message" role="status" data-testid="arena-v2-execution-result">{statusMessage}</p> : null}
    <div className="v2-execution-status" role="status">
      <span>{position ? `${position.symbol} ${position.side === "long" ? "롱" : "숏"} · ${closeReason ?? `미실현 순손익 ${position.unrealized > 0 ? "+" : ""}${position.unrealized.toFixed(2)} USDT`}` : closeReason}</span>
      <span>{blocked ?? "롱·숏 진입 가능"}</span>
    </div>
    </div>
    {!manual ? <button type="button" className="v2-opportunity-skip" data-action="skip" disabled={Boolean(skipReason)} title={skipReason ?? undefined} onClick={() => { if (opportunity) onAct({ action: "skip", opportunityId: opportunity.id }); }}>관망 {skipReason ? "· 현재 기회 없음" : "· 기회 건너뛰기"}</button> : null}
  </section>;
}

function ActionButton({ name, label, icon, reason, manual, pending, onClick }: { name: "long" | "short" | "close"; label: string; icon: string; reason: string | null; manual: boolean; pending: boolean; onClick: () => void }) {
  const actionHint = name === "close" ? "포지션 종료" : manual ? "수동 방향 선택" : name === "long" ? "롱 조건" : "숏 조건";
  return <button type="button" className={`v2-action v2-action-${name}`} data-action={name} data-pending={pending ? "true" : undefined} aria-busy={pending || undefined}
    disabled={Boolean(reason)} title={reason ?? undefined} aria-label={pending ? `${label} 요청 처리 중` : label} aria-describedby={reason ? `arena-reason-${name}` : undefined} onClick={onClick}>
    <span className="v2-action-mark" aria-hidden="true">{icon}</span>
    <span className="v2-action-copy"><strong>{label}</strong>{pending ? <em><span className="v2-action-pending-label" aria-live="polite">체결 확인 중…</span></em> : null}{!pending ? <span className="v2-visually-hidden">{actionHint}</span> : null}</span>
    {reason ? <span id={`arena-reason-${name}`} className="v2-visually-hidden">{reason}</span> : null}
  </button>;
}
