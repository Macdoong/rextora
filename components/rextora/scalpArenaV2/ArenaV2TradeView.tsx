"use client";

import type { ArenaGrade } from "@/src/lib/rextora/scalpArena/grade";
import type { ArenaView } from "@/src/lib/rextora/scalpArena/sessionEngine";
import { protectionChartLines } from "@/components/rextora/scalpArena/arenaChartLevels";
import { ARENA_CHART_THEME_DEFAULT, ArenaChart, type ArenaChartMarker } from "@/components/rextora/scalpArena/ArenaChart";
import { ArenaArtwork } from "@/components/rextora/scalpArena/ArenaArtwork";
import { ArenaV2RadialHUD } from "./ArenaV2RadialHUD";
import { ArenaV2TradeControls } from "./ArenaV2TradeControls";
import type { ArenaV2Cue } from "./ArenaV2App";
import { arenaClockTime } from "@/components/rextora/scalpArena/arenaDisplay";
import { arenaV2MarginReturnPct } from "./arenaV2Presentation";

const V2_CHART_THEME = {
  ...ARENA_CHART_THEME_DEFAULT,
  background: "#080F18",
  textColor: "#91A0B6",
  gridColor: "rgba(83, 101, 127, 0.27)",
  borderColor: "#253349",
  upColor: "#45D6B0",
  downColor: "#EE788F",
  volumeUpColor: "rgba(69,214,176,.38)",
  volumeDownColor: "rgba(238,120,143,.35)",
  entryLongColor: "#45D6B0",
  entryShortColor: "#EE788F",
  exitColor: "#E9BD79",
  fontFamily: '-apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif',
};

function money(value: number | null | undefined, digits = 2) {
  if (value == null || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("ko-KR", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}

function price(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "—";
  const decimals = Math.abs(value) >= 1000 ? 2 : Math.abs(value) >= 1 ? 4 : 6;
  return new Intl.NumberFormat("ko-KR", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value);
}

function duration(ms: number) {
  const safe = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function ArenaV2TradeView({
  view,
  grade,
  busy,
  message,
  cue,
  displayNow,
  onAct,
  onEnd,
  onOpenSettings,
  fixturesEnabled,
}: {
  view: ArenaView;
  grade: ArenaGrade | null;
  busy: boolean;
  message: string | null;
  cue: ArenaV2Cue;
  displayNow: number;
  onAct: (body: Record<string, unknown>) => void;
  onEnd: () => void;
  onOpenSettings: () => void;
  fixturesEnabled: boolean;
}) {
  const session = view.session;
  const selected = session.selectedSymbol;
  const quote = session.quotes[selected];
  const position = view.openPositions.find((item) => item.symbol === selected) ?? view.openPositions[0] ?? null;
  const closedMarkers: ArenaChartMarker[] = session.closed.filter((trade) => trade.symbol === selected).flatMap((trade) => [
    { time: trade.openedAt, price: trade.entryPrice, kind: trade.side === "long" ? "entry-long" : "entry-short" },
    { time: trade.closedAt, price: trade.exitPrice, kind: "exit" },
  ]);
  const markers: ArenaChartMarker[] = [
    ...(position ? [{ time: position.openedAt, price: position.entryPrice, kind: position.side === "long" ? "entry-long" as const : "entry-short" as const }] : []),
    ...closedMarkers,
  ];
  const chartLines = protectionChartLines(position);
  const quoteTime = quote?.updatedAt ? arenaClockTime(quote.updatedAt) : "수신 대기";
  const quoteTone = quote?.changePct == null || quote.changePct === 0 ? "flat" : quote.changePct > 0 ? "positive" : "negative";
  const pnlTone = view.netPnl === 0 ? "flat" : view.netPnl > 0 ? "positive" : "negative";

  return (
    <>
      <section className="arena-v2-workspace" data-testid="arena-v2-ready">
        <article className="v2-panel v2-chart-panel" data-testid="arena-v2-chart-panel">
          <header className="v2-chart-header">
            <div className="v2-market-heading">
              <span className="v2-market-symbol-icon" aria-hidden="true">{selected.slice(0, 3)}</span>
              <div><span className="v2-eyebrow">시장 · 1분</span><h1>{selected}</h1></div>
              <span className={`v2-price-change ${quoteTone}`}>{quote?.changePct == null ? "—" : `${quote.changePct > 0 ? "+" : ""}${quote.changePct.toFixed(2)}%`}</span>
            </div>
            <div className="v2-current-price">
              <strong data-testid="arena-v2-current-price">{price(quote?.price)}</strong>
              <span>호가 중앙값 · 수신 KST <time data-testid="arena-v2-quote-time" data-time-ms={quote?.updatedAt ?? ""}>{quoteTime}</time></span>
            </div>
          </header>
          <div className="v2-chart-canvas" data-testid="arena-v2-chart">
            <ArenaChart symbol={selected} candles={session.candles[selected] ?? []} quoteUpdatedAt={quote?.updatedAt ?? null} lines={chartLines} markers={markers} theme={V2_CHART_THEME} />
          </div>
          <footer className="v2-chart-footnote">
            <span><i className="v2-source-dot" />{session.mode === "virtual" ? "가상 시세" : quote?.connection === "live" ? "공개 시세" : "공개 시세 확인 중"}</span>
            <span>헤더 가격: 호가 중앙값</span>
            <span>수익성 미검증</span>
          </footer>
          {fixturesEnabled ? <FixtureControls onAct={onAct} /> : null}
        </article>

        <ArenaV2RadialHUD view={view} quote={quote} />

        <aside className="v2-panel v2-order-panel" aria-labelledby="v2-order-title">
          <header className="v2-panel-heading v2-order-heading">
            <div><span className="v2-eyebrow">모의 조작</span><h2 id="v2-order-title">매매 설정 및 실행</h2></div>
            <button className="v2-text-action" type="button" onClick={onOpenSettings}>설정 변경 <span aria-hidden="true">↗</span></button>
          </header>
          {position ? <PositionCard position={position} now={displayNow} cue={cue} /> : <>
            <div className="v2-order-essentials">
              <DataRow label="주문 증거금" value={`${money(session.orderMargin)} USDT`} />
              <DataRow label="레버리지" value={`${session.leverage}×`} />
              <DataRow label="포지션 명목" value={`${money(session.orderMargin * session.leverage)} USDT`} highlight />
              <DataRow label="익절 · 손절" value={`${session.tpReturnPct.toFixed(2)}% · ${session.slReturnPct.toFixed(2)}%`} />
              <DataRow label="본전 보호" value={`${session.breakevenTriggerPct.toFixed(2)}%`} />
              <DataRow label="추적 보호" value={`${session.trailActivationPct.toFixed(2)}%`} />
            </div>
            <p className="v2-fee-note">{session.fee.label}</p>
          </>}
          <ArenaV2TradeControls view={view} busy={busy} onAct={onAct} />
          {message ? <p className="v2-action-message" role="status">{message}</p> : null}
          <button type="button" className="v2-end-session" disabled={busy || (session.status !== "running" && session.status !== "ended")} onClick={() => session.status === "ended" ? onAct({ action: "start" }) : onEnd()}>
            {session.status === "ended" ? "새 모의 세션 시작" : "세션 종료 및 결과 보기"} <span aria-hidden="true">→</span>
          </button>
          {grade ? <p className="v2-disclaimer">{grade.disclaimer}</p> : null}
        </aside>
      </section>

      <section className="arena-v2-position-grid" data-testid="arena-v2-position-area">
        {!position ? <PositionCard position={position} now={displayNow} cue={cue} /> : null}
        <ProtectionCard view={view} position={position} cue={cue} />
      </section>
    </>
  );
}

function DataRow({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return <div className={`v2-data-row${highlight ? " is-highlight" : ""}`}><span>{label}</span><strong>{value}</strong></div>;
}

function PositionCard({ position, now, cue }: { position: ArenaView["openPositions"][number] | null; now: number; cue: ArenaV2Cue }) {
  if (!position) return <article className="v2-panel v2-position-card is-empty" data-testid="arena-v2-position" data-cue={cue?.type ?? ""}>
    <ArenaArtwork name="empty-position" className="v2-empty-cube" />
    <div className="v2-position-empty">
      <header className="v2-panel-heading"><h2>포지션</h2></header>
      <strong>열린 포지션 없음</strong>
    </div>
  </article>;
  const sideLabel = position.side === "long" ? "롱" : "숏";
  const sideTone = position.side === "long" ? "positive" : "negative";
  const pnlTone = position.unrealized === 0 ? "flat" : position.unrealized > 0 ? "positive" : "negative";
  const marginReturn = arenaV2MarginReturnPct(position);
  const cueMatches = cue?.type === position.side;
  return <article className={`v2-panel v2-position-card is-open ${sideTone}`} data-testid="arena-v2-position" data-cue={cueMatches ? cue.type : ""}>
    <header className="v2-panel-heading">
      <div><span className="v2-eyebrow">보유 현황</span><h2>열린 포지션</h2></div>
      <span className={`v2-position-state ${sideTone}`}><i />{sideLabel} · 열림</span>
    </header>
    <div className="v2-position-lead">
      <ArenaArtwork name={position.side} className="v2-direction-art" event={cueMatches ? "confirmed" : undefined} />
      <div className="v2-position-identity"><strong>{position.symbol}</strong><span>{sideLabel} 포지션 · {position.leverage}×</span></div>
      <div className={`v2-position-pnl ${pnlTone}`}><span>미실현 순손익</span><strong>{position.unrealized > 0 ? "+" : ""}{money(position.unrealized)} <small>USDT</small></strong><em>증거금 수익률 {marginReturn == null ? "—" : `${marginReturn > 0 ? "+" : ""}${marginReturn.toFixed(2)}%`}</em></div>
    </div>
    <div className="v2-position-facts v2-position-quick-facts">
      <DataRow label="진입가" value={price(position.entryPrice)} />
      <DataRow label="증거금" value={`${money(position.margin)} USDT`} />
      <DataRow label="현재 기준가" value={price(position.mark)} />
      <DataRow label="명목 금액" value={`${money(position.notional)} USDT`} />
      <DataRow label="보유 시간" value={duration(now - position.openedAt)} />
      <DataRow label="본전 보호" value={position.breakevenArmed ? "활성" : "대기"} />
      <DataRow label="추적 보호" value={position.trailArmed ? "활성" : "대기"} />
    </div>
  </article>;
}

function ProtectionCard({ view, position, cue }: { view: ArenaView; position: ArenaView["openPositions"][number] | null; cue: ArenaV2Cue }) {
  const session = view.session;
  const selected = session.selectedSymbol;
  // A previous exit must not mask protection for a newly opened position.
  const lastClosed = position ? null : [...session.closed].filter((trade) => trade.symbol === selected).sort((left, right) => right.closedAt - left.closedAt)[0] ?? null;
  const config = position ?? session;
  const protectionCue = cue && ["takeProfit", "stop", "breakeven", "breakevenExit", "trail", "trailExit"].includes(cue.type) ? cue.type : "";
  const tpStatus = lastClosed?.reason === "take_profit" ? "triggered" : position && Number.isFinite(position.tpPrice) ? "active" : session.tpReturnPct > 0 ? "waiting" : "unavailable";
  const stopStatus = lastClosed?.reason === "stop_loss" ? "triggered" : position && Number.isFinite(position.slPrice) ? "active" : session.slReturnPct > 0 ? "waiting" : "unavailable";
  const breakevenStatus = lastClosed?.reason === "breakeven" ? "triggered" : position?.breakevenArmed ? "active" : config.breakevenTriggerPct > 0 ? "waiting" : "unavailable";
  const trailAvailable = config.trailGapPct != null && config.trailGapPct > 0;
  const trailStatus = lastClosed?.reason === "trail" ? "triggered" : position?.trailArmed || position?.trailActivationArmed ? "active" : trailAvailable ? "waiting" : "unavailable";
  const triggeredValue = lastClosed ? `직전 청산가 ${price(lastClosed.exitPrice)}` : undefined;
  const threshold = (value: number) => value > 0 ? `설정 ${value.toFixed(2)}%` : "설정 없음";
  return <article className="v2-panel v2-protection-card" data-testid="arena-v2-protection" data-cue={protectionCue}>
    <header className="v2-panel-heading"><div><span className="v2-eyebrow">위험 보호</span><h2>자동 보호 상태</h2></div><ArenaArtwork name="protection" className="v2-shield-art" /></header>
    {session.protectionNote ? <p className="v2-protection-alert" role="status">{session.protectionNote}</p> : null}
    <div className="v2-protection-states">
      <ProtectionState id="take-profit" label="익절 목표" status={tpStatus} value={threshold(config.tpReturnPct)} detail={tpStatus === "triggered" ? triggeredValue : position && tpStatus === "active" ? `활성 목표가 ${price(position.tpPrice)}` : undefined} />
      <ProtectionState id="stop-loss" label="손절 보호" status={stopStatus} value={threshold(config.slReturnPct)} detail={stopStatus === "triggered" ? triggeredValue : position && stopStatus === "active" ? `현재 보호가 ${price(position.slPrice)} · 초기 설정가 ${price(position.initialSlPrice)}` : undefined} />
      <ProtectionState id="breakeven" label="본전 보호" status={breakevenStatus} value={threshold(config.breakevenTriggerPct)} detail={breakevenStatus === "triggered" ? triggeredValue : position?.breakevenArmed ? `활성 가격 ${price(position.entryPrice)} (진입가)` : undefined} />
      <ProtectionState id="trailing" label="추적 보호" status={trailStatus} value={trailAvailable ? `설정 ${config.trailActivationPct.toFixed(2)}% · 간격 ${config.trailGapPct?.toFixed(2)}%` : "설정 없음"} detail={trailStatus === "triggered" ? triggeredValue : position?.trailArmed ? `현재 추적가 ${price(position.slPrice)}` : position?.trailActivationArmed ? "활성 감시 · 새 고점/저점 추적 중" : undefined} />
    </div>
    <p className="v2-protection-footnote">{position ? "세션 설정값과 열린 포지션의 현재 보호 가격을 구분해 표시합니다." : "세션 설정값입니다. 포지션이 열리기 전에는 활성 보호 가격이 없습니다."}</p>
  </article>;
}

function ProtectionState({ id, label, status, value, detail }: { id: string; label: string; status: "waiting" | "active" | "triggered" | "unavailable"; value: string; detail?: string }) {
  const statusLabel = status === "active" ? "활성" : status === "triggered" ? "발동" : status === "waiting" ? "대기" : "사용 불가";
  return <div className="v2-protection-state" data-testid={`arena-protection-${id}`} data-state={status}><span><i />{label}</span><strong>{value}</strong><small>{statusLabel}</small>{detail ? <em>{detail}</em> : null}</div>;
}

function FixtureControls({ onAct }: { onAct: (body: Record<string, unknown>) => void }) {
  return <details className="v2-lab-controls" data-testid="arena-v2-fixtures"><summary>격리 브라우저 확인 도구</summary><div>
    {(["long", "short", "stop", "take_profit", "breakeven", "trail", "breakeven_exit", "short_arm", "short_be_exit", "trail_arm", "trail_exit", "short_trail_exit"] as const).map((fixture) => <button type="button" key={fixture} onClick={() => onAct({ action: "fixture", fixture })}>{fixture.replaceAll("_", " ")}</button>)}
  </div><small>시험 데이터 전용 · 실제 시장 정보가 아니며 일반 운영 서버에는 표시되지 않습니다.</small></details>;
}
