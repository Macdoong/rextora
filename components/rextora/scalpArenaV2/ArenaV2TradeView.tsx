"use client";

import "./arena-terminal.css";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { ArenaGrade } from "@/src/lib/rextora/scalpArena/grade";
import type { ArenaView } from "@/src/lib/rextora/scalpArena/sessionEngine";
import { ARENA_CHART_INTERVAL_LABELS, ARENA_CHART_INTERVALS, ArenaCandleAccumulator, arenaCandleContinuityMessage, arenaIntervalFromValue, type ArenaCandleDiagnostics, type ArenaChartInterval, type ArenaTradeEvent } from "@/src/lib/rextora/scalpArena/arenaCandleAggregation";
import type { CandleBar } from "@/src/lib/rextora/scalpArena/types";
import { protectionChartLines } from "@/components/rextora/scalpArena/arenaChartLevels";
import { ARENA_CHART_THEME_DEFAULT, ArenaChart, type ArenaOffscreenLevel } from "@/components/rextora/scalpArena/ArenaChart";
import { arenaMergeCandleHistory, arenaPersistentTradeMarkers } from "@/components/rextora/scalpArena/arenaChartPresentation";
import { ArenaArtwork } from "@/components/rextora/scalpArena/ArenaArtwork";
import { ArenaV2RadialHUD } from "./ArenaV2RadialHUD";
import { ArenaV2TradeControls } from "./ArenaV2TradeControls";
import type { ArenaV2Cue } from "./ArenaV2App";
import { arenaClockTime } from "@/components/rextora/scalpArena/arenaDisplay";
import { arenaV2MarginReturnPct } from "./arenaV2Presentation";
import { ArenaAnimatedNumber } from "./ArenaAnimatedNumber";
import { arenaAmbientLevel, type ArenaEffectSettings } from "@/components/rextora/scalpArena/arenaEffects";
import { assessArenaMarketFreshness } from "@/src/lib/rextora/scalpArena/marketFreshness";

const V2_CHART_THEME = {
  ...ARENA_CHART_THEME_DEFAULT,
  background: "#080F18",
  textColor: "#91A0B6",
  gridColor: "rgba(83, 101, 127, 0.27)",
  borderColor: "#253349",
  upColor: "#279d84",
  downColor: "#bd546d",
  volumeUpColor: "rgba(67,189,159,.40)",
  volumeDownColor: "rgba(222,104,127,.35)",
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

const CHART_INTERVAL_STORAGE_KEY = "rextora.scalpArena.chartInterval.v1";

export function ArenaV2TradeView({
  view,
  grade,
  busy,
  pendingAction = null,
  message,
  cue,
  displayNow,
  onAct,
  onEnd,
  onOpenSessions,
  onOpenSettings,
  onOpenSymbolSelector,
  fixturesEnabled,
  effects, reduceMotion, claimChartEvent,
}: {
  view: ArenaView;
  grade: ArenaGrade | null;
  busy: boolean;
  pendingAction?: string | null;
  message: string | null;
  cue: ArenaV2Cue;
  displayNow: number;
  onAct: (body: Record<string, unknown>) => void;
  onEnd: () => void;
  onOpenSessions: () => void;
  onOpenSettings: () => void;
  onOpenSymbolSelector?: () => void;
  fixturesEnabled: boolean;
  effects: ArenaEffectSettings;
  reduceMotion: boolean;
  claimChartEvent: (key: string) => boolean;
}) {
  const session = view.session;
  const selected = session.selectedSymbol;
  const [chartInterval, setChartInterval] = useState<ArenaChartInterval>(5_000);
  const streamKey = `${session.id}:${session.mode}:${selected}:${session.status}:${chartInterval}`;
  const [intervalPreferenceReady, setIntervalPreferenceReady] = useState(false);
  const [offscreenLevelsState, setOffscreenLevelsState] = useState<{ key: string; levels: ArenaOffscreenLevel[] } | null>(null);
  const [candleDiagnosticsState, setCandleDiagnosticsState] = useState<{ key: string; value: ArenaCandleDiagnostics } | null>(null);
  const offscreenLevels = offscreenLevelsState?.key === streamKey ? offscreenLevelsState.levels : [];
  type StreamState = "connecting" | "warming" | "live" | "reconnecting" | "unsupported" | "legacy";
  const [streamSnapshot, setStreamSnapshot] = useState<{ key: string; state: StreamState; candles: CandleBar[]; stats: { count: number; perSecond: number; lastAt: number } } | null>(null);
  const currentStream = streamSnapshot?.key === streamKey ? streamSnapshot : null;
  const eventCandles = currentStream?.candles ?? [];
  const streamState: StreamState = currentStream?.state ?? (session.status !== "running" || typeof EventSource === "undefined" ? "unsupported" : "connecting");
  const streamStats = currentStream?.stats ?? { count: 0, perSecond: 0, lastAt: 0 };
  const accumulatorRef = useRef(new ArenaCandleAccumulator({ allowGenerationContinuity: true }));
  const eventQueue = useRef<ArenaTradeEvent[]>([]);
  const pendingWhileHiddenRef = useRef(0);
  const frameRef = useRef(0);
  const eventTimesRef = useRef<number[]>([]);
  const intervalRef = useRef<ArenaChartInterval>(chartInterval);
  const continuityInterruptedRef = useRef(false);
  const marketGenerationRef = useRef<string | null>(null);
  const historyCandlesRef = useRef<CandleBar[]>([]);

  const updateOffscreenLevels = useCallback((next: ArenaOffscreenLevel[]) => {
    setOffscreenLevelsState((previous) => previous?.key === streamKey && JSON.stringify(previous.levels) === JSON.stringify(next)
      ? previous : { key: streamKey, levels: next });
  }, [streamKey]);

  useEffect(() => { intervalRef.current = chartInterval; }, [chartInterval]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const stored = window.localStorage.getItem(CHART_INTERVAL_STORAGE_KEY);
        if (stored != null) setChartInterval(arenaIntervalFromValue(stored));
      } catch { /* The chart remains available if browser storage is disabled. */ }
      setIntervalPreferenceReady(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!intervalPreferenceReady) return;
    try { window.localStorage.setItem(CHART_INTERVAL_STORAGE_KEY, String(chartInterval)); } catch { /* Preference is optional. */ }
  }, [chartInterval, intervalPreferenceReady]);

  useEffect(() => {
    const accumulator = accumulatorRef.current;
    accumulator.reset();
    eventQueue.current = [];
    pendingWhileHiddenRef.current = 0;
    eventTimesRef.current = [];
    marketGenerationRef.current = null;
    historyCandlesRef.current = [];
    continuityInterruptedRef.current = false;
    if (session.status !== "running" || typeof EventSource === "undefined") {
      return;
    }
    const params = new URLSearchParams({ mode: session.mode, symbol: selected, sessionId: session.id, interval: String(chartInterval) });
    const isolation = new URLSearchParams(window.location.search).get("isolation");
    if (isolation) params.set("isolation", isolation);
    const source = new EventSource(`/api/rextora/scalp-arena/stream?${params.toString()}`);
    const ready = (message: Event) => {
      try {
        const data = JSON.parse((message as MessageEvent<string>).data) as { intervalMs?: number | null };
        setStreamSnapshot((previous) => ({
          key: streamKey,
          state: session.mode === "virtual" && data.intervalMs !== 200 ? "legacy" : "warming",
          candles: previous?.key === streamKey ? previous.candles : [],
          stats: previous?.key === streamKey ? previous.stats : { count: 0, perSecond: 0, lastAt: 0 },
        }));
      } catch {
        setStreamSnapshot((previous) => ({ key: streamKey, state: "warming", candles: previous?.key === streamKey ? previous.candles : [], stats: previous?.key === streamKey ? previous.stats : { count: 0, perSecond: 0, lastAt: 0 } }));
      }
    };
    const history = (message: Event) => {
      try {
        const data = JSON.parse((message as MessageEvent<string>).data) as { candles?: CandleBar[] };
        const candles = Array.isArray(data.candles) ? data.candles.filter((bar) =>
          Number.isFinite(bar?.time) && Number.isFinite(bar?.open) && Number.isFinite(bar?.high)
          && Number.isFinite(bar?.low) && Number.isFinite(bar?.close) && Number.isFinite(bar?.volume)
          && Number.isFinite(bar?.takerBuy)) : [];
        historyCandlesRef.current = candles.slice(-600);
        setStreamSnapshot((previous) => ({
          key: streamKey,
          state: previous?.key === streamKey ? previous.state : "warming",
          candles: historyCandlesRef.current,
          stats: previous?.key === streamKey ? previous.stats : { count: 0, perSecond: 0, lastAt: 0 },
        }));
      } catch { /* A malformed history frame leaves the real-time stream available. */ }
    };
    const flushTrades = () => {
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
      const batch = eventQueue.current.splice(0);
      let added = pendingWhileHiddenRef.current;
      pendingWhileHiddenRef.current = 0;
      for (const event of batch) if (accumulator.add(event)) {
        added += 1;
        eventTimesRef.current.push(event.receivedAt);
      }
      if (added === 0) return;
      const continuity = accumulator.diagnostics(intervalRef.current);
      if (continuityInterruptedRef.current && continuity.sequenceGaps === 0) continuityInterruptedRef.current = false;
      setCandleDiagnosticsState({ key: streamKey, value: accumulator.diagnostics(intervalRef.current, continuityInterruptedRef.current) });
      const cutoff = Date.now() - 10_000;
      eventTimesRef.current = eventTimesRef.current.filter((time) => time >= cutoff);
      const times = eventTimesRef.current;
      const rate = times.length > 1 && times.at(-1)! > times[0]!
        ? Number(((times.length - 1) * 1000 / (times.at(-1)! - times[0]!)).toFixed(2)) : 0;
      const liveCandles = accumulator.snapshot(intervalRef.current);
      const candles = session.mode === "live_paper"
        ? arenaMergeCandleHistory(historyCandlesRef.current, liveCandles)
        : liveCandles;
      setStreamSnapshot((previous) => ({
        key: streamKey,
        state: "live",
        candles,
        stats: { count: (previous?.key === streamKey ? previous.stats.count : 0) + added, perSecond: rate, lastAt: times.at(-1) ?? Date.now() },
      }));
    };
    const scheduleFlush = () => {
      if (!frameRef.current) frameRef.current = requestAnimationFrame(flushTrades);
    };
    const trade = (message: Event) => {
      let incoming: ArenaTradeEvent;
      try { incoming = JSON.parse((message as MessageEvent<string>).data) as ArenaTradeEvent; } catch { return; }
      if (incoming.symbol !== selected || incoming.source !== (session.mode === "virtual" ? "virtual" : "binance-public")) return;
      if (marketGenerationRef.current && incoming.generation !== marketGenerationRef.current) {
        continuityInterruptedRef.current = true;
      }
      marketGenerationRef.current = incoming.generation;
      if (document.visibilityState === "hidden") {
        if (accumulator.add(incoming)) {
          pendingWhileHiddenRef.current += 1;
          eventTimesRef.current.push(incoming.receivedAt);
        }
        return;
      }
      eventQueue.current.push(incoming);
      scheduleFlush();
    };
    const sessionEnd = () => {
      source.close();
      setStreamSnapshot((previous) => ({ key: streamKey, state: "unsupported", candles: previous?.key === streamKey ? previous.candles : [], stats: previous?.key === streamKey ? previous.stats : { count: 0, perSecond: 0, lastAt: 0 } }));
    };
    source.addEventListener("ready", ready);
    source.addEventListener("history", history);
    source.addEventListener("trade", trade);
    source.addEventListener("session", sessionEnd);
    const visibilityChange = () => {
      if (document.visibilityState === "visible" && (pendingWhileHiddenRef.current > 0 || eventQueue.current.length > 0)) flushTrades();
    };
    document.addEventListener("visibilitychange", visibilityChange);
    source.onerror = () => {
      continuityInterruptedRef.current = true;
      setCandleDiagnosticsState({ key: streamKey, value: accumulator.diagnostics(intervalRef.current, true) });
      setStreamSnapshot((previous) => ({ key: streamKey, state: "reconnecting", candles: previous?.key === streamKey ? previous.candles : [], stats: previous?.key === streamKey ? previous.stats : { count: 0, perSecond: 0, lastAt: 0 } }));
    };
    return () => {
      source.close();
      document.removeEventListener("visibilitychange", visibilityChange);
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
      eventQueue.current = [];
      pendingWhileHiddenRef.current = 0;
    };
  }, [chartInterval, selected, session.id, session.mode, session.status, streamKey]);

  const quote = session.quotes[selected];
  const chartCandles = chartInterval === 60_000 ? session.candles[selected] ?? [] : eventCandles;
  const chartPosition = view.openPositions.find((item) => item.symbol === selected) ?? null;
  const position = chartPosition ?? view.openPositions[0] ?? null;
  const markers = useMemo(() => arenaPersistentTradeMarkers(session, selected), [session, selected]);
  const chartLines = protectionChartLines(chartPosition);
  const candleDiagnostics = chartInterval === 60_000 || candleDiagnosticsState?.key !== streamKey ? null : candleDiagnosticsState.value;
  const stopProtectionLabel = chartPosition?.trailArmed ? "추적 보호" : chartPosition?.breakevenArmed ? "본전 보호" : "손절 보호";
  const chartMotion = effects.level !== "off" && effects.chart && effects.motion && !reduceMotion;
  const quoteTime = quote?.updatedAt ? arenaClockTime(quote.updatedAt) : "수신 대기";
  const tradeFreshness = assessArenaMarketFreshness({
    updatedAt: quote?.updatedAt ?? null,
    nowMs: displayNow,
    connection: quote?.connection ?? null,
    mode: session.mode,
    sessionActive: session.status === "running",
  });
  const quoteTone = quote?.changePct == null || quote.changePct === 0 ? "flat" : quote.changePct > 0 ? "positive" : "negative";
  const executionStatus = message ?? (effects.result && cue?.point?.realizedNetPnl != null
    ? `${cue.point.closeLabel ?? "청산"} · 실현 순손익 ${cue.point.realizedNetPnl > 0 ? "+" : ""}${cue.point.realizedNetPnl.toLocaleString("ko-KR", { maximumFractionDigits: 8 })} USDT`
    : null);

  return (
    <>
      <section className="arena-v2-workspace" data-testid="arena-v2-ready">
        <article className="v2-panel v2-chart-panel" data-testid="arena-v2-chart-panel">
          <header className="v2-chart-header">
            <div className="v2-market-heading">
              <span className="v2-market-symbol-icon" aria-hidden="true">{selected.slice(0, 3)}</span>
              <div><span className="v2-eyebrow">시장 · {ARENA_CHART_INTERVAL_LABELS[chartInterval]}</span><h1>{selected}<button type="button" className="v2-chart-symbol-trigger" aria-label={`종목 선택 · 현재 ${selected}`} aria-haspopup="dialog" onClick={onOpenSymbolSelector}>⌄</button></h1></div>
              <span className={`v2-price-change ${quoteTone}`}>{quote?.changePct == null ? "—" : `${quote.changePct > 0 ? "+" : ""}${quote.changePct.toFixed(2)}%`}</span>
            </div>
            <div className="v2-current-price">
              <strong data-testid="arena-v2-current-price" data-symbol={quote?.symbol ?? "unavailable"} data-source={session.mode === "virtual" ? "virtual" : "binance-public-midpoint"}><ArenaAnimatedNumber key={selected} value={quote?.price} format={price} /></strong>
              <span className="v2-price-source" title={session.mode === "virtual" ? "연습용 가상 가격이며 거래소 시세가 아닙니다." : "현재 기준 가격은 매수·매도 호가의 중앙값이며 캔들 종가와 다를 수 있습니다."}>{session.mode === "virtual" ? "가상 기준가" : "호가 중앙값"}</span>
              <time className="v2-price-time" data-testid="arena-v2-quote-time" data-time-ms={quote?.updatedAt ?? ""} data-freshness-state={tradeFreshness.state}>{quote?.updatedAt ? `${!tradeFreshness.isFresh && session.mode === "live_paper" ? "과거 수신" : "수신"} KST ${quoteTime}${!tradeFreshness.isFresh && session.mode === "live_paper" ? ` (${tradeFreshness.ageLabelKo})` : ""}` : "수신 대기"}</time>
            </div>
            <label className="v2-chart-interval-control">
              <span>차트 간격</span>
              <select aria-label="차트 캔들 간격" data-testid="arena-chart-interval" value={chartInterval} onChange={(event) => {
                const next = arenaIntervalFromValue(event.target.value);
                intervalRef.current = next;
                setChartInterval(next);
                if (next !== 60_000) setStreamSnapshot((previous) => previous?.key === streamKey ? { ...previous, candles: accumulatorRef.current.snapshot(next) } : previous);
              }}>
                {ARENA_CHART_INTERVALS.map((interval) => <option key={interval} value={interval}>{ARENA_CHART_INTERVAL_LABELS[interval]}</option>)}
              </select>
            </label>
          </header>
          <div className="v2-chart-canvas" data-testid="arena-v2-chart">
            <ArenaChart symbol={selected} candles={chartCandles} interval={chartInterval} quoteUpdatedAt={quote?.updatedAt ?? null} quoteSource={session.mode === "virtual" ? "virtual" : "midpoint"} lines={chartLines} markers={markers} theme={V2_CHART_THEME}
              band={chartPosition ? { entry: chartPosition.entryPrice, target: chartPosition.tpPrice, stop: chartPosition.slPrice, mark: chartPosition.mark, side: chartPosition.side } : undefined}
              event={cue?.point} claimEvent={claimChartEvent} motion={chartMotion}
              executionIntensity={effects.level}
              ambient={{ sessionId: session.id, level: arenaAmbientLevel(effects, reduceMotion) }}
              numbers={chartMotion && effects.numbers} particles={chartMotion && effects.level === "rich" && effects.particles}
              onOffscreenLevels={updateOffscreenLevels} />
          </div>
          {chartPosition ? <ProtectionPriceStrip position={chartPosition} outOfRangeLevels={offscreenLevels} /> : null}
          <footer className="v2-chart-footnote">
            <span><i className="v2-source-dot" />{session.mode === "virtual" ? "가상 시세" : tradeFreshness.statusLabelKo}</span>
            {chartInterval === 60_000 ? <span>1분 OHLCV · 세션 시세 기록</span> : <span data-testid="arena-chart-stream-status" data-events-per-second={streamStats.perSecond} data-total-events={streamStats.count}>{streamState === "live" && displayNow - streamStats.lastAt < 1_500 ? `체결 이벤트 ${streamStats.perSecond.toFixed(1)}/초` : streamState === "reconnecting" ? "체결 재연결 중" : streamState === "legacy" ? "기존 세션 · 1분 캔들만 제공" : "차트 데이터 준비 중"}</span>}
            {candleDiagnostics?.state === "incomplete" ? <span role="status" data-testid="arena-candle-continuity" data-state="incomplete" title="체결 ID 간격은 ID 연속성 관찰값이며, 정확히 검증된 공개 REST 응답만 복구 데이터에 반영합니다.">{arenaCandleContinuityMessage(candleDiagnostics)}</span> : null}
            {candleDiagnostics?.state === "no-trades" ? <span role="status" data-testid="arena-candle-continuity" data-state="no-trades">체결 없는 구간 {candleDiagnostics.emptyBuckets}곳 · 빈 캔들은 생성하지 않음</span> : null}
            <span>수익성 미검증</span>
          </footer>
          {chartInterval !== 60_000 && chartCandles.length < 5 ? <p className="v2-chart-warmup" role="status" data-testid="arena-chart-warmup">실제 체결 캔들 워밍업 · {chartCandles.length}/5. 이 이력은 Paper 세션과 분리되어 유지되며, 빈 구간은 생성하지 않습니다.</p> : null}
          {fixturesEnabled ? <FixtureControls onAct={onAct} /> : null}
        </article>

        <ArenaV2RadialHUD view={view} quote={quote} freshness={tradeFreshness} />

        <MobilePositionSummary position={position} protectionNote={session.protectionNote} multiplePositions={view.openPositions.length > 1} />

        <aside className="v2-panel v2-order-panel" aria-labelledby="v2-order-title">
          <ArenaV2TradeControls view={view} busy={busy} pendingAction={pendingAction} statusMessage={executionStatus} onAct={onAct} />
          <section className="arena-order-inspector">
          <header className="v2-panel-heading v2-order-heading">
            <div><span className="v2-eyebrow">모의 조작</span><h2 id="v2-order-title">매매 설정 및 실행</h2></div>
            <button className="v2-text-action" type="button" onClick={onOpenSettings}>설정 변경 <span aria-hidden="true">↗</span></button>
          </header>
          {position ? <PositionCard position={position} now={displayNow} cue={cue} /> : <>
            <details className="v2-compact-order">
              <summary>증거금 {money(session.orderMargin)} USDT · {session.leverage}×</summary>
              <p>{session.fee.label}</p>
              <p>익절 {session.tpReturnPct.toFixed(2)}% · 손절 {session.slReturnPct.toFixed(2)}%</p>
            </details>
            <div className="v2-order-essentials">
              <DataRow label="주문 증거금" value={`${money(session.orderMargin)} USDT`} />
              <DataRow label="레버리지" value={`${session.leverage}×`} />
              <DataRow label="포지션 명목" value={`${money(session.orderMargin * session.leverage)} USDT`} highlight />
              <DataRow label="익절 · 손절" value={`${session.tpReturnPct.toFixed(2)}% · ${session.slReturnPct.toFixed(2)}%`} />
              <DataRow label="본전 보호" value={`${session.breakevenTriggerPct.toFixed(2)}%`} />
              <DataRow label="추적 보호" value={`${session.trailActivationPct.toFixed(2)}%`} />
            </div>
            <p className="v2-fee-note">{session.fee.label}{session.fee.bnbDiscount?.status === "eligible" ? " · 모의 BNB 잔액으로 할인 적용 가능" : session.fee.bnbDiscount?.status === "insufficient-balance" ? " · 모의 BNB 잔액 부족 · 기준 요율 적용" : session.fee.bnbDiscount?.status === "disabled" ? " · BNB 할인 꺼짐 · 기준 요율 적용" : " · BNB 계정 정보 미확인 · 기존 기본 가정"}</p>
          </>}
          {session.mode === "live_paper" && (session.pendingPaperOrders?.length ?? 0) > 0 ? <section className="v2-pending-paper-orders" data-testid="arena-pending-paper-orders" aria-label="Paper 대기 주문">
            <h3>대기 중인 Paper 주문</h3>
            <p>체결 전 주문입니다. 지연은 시뮬레이션 가정이며, 설정한 시각의 신선한 Binance 공개 호가가 없으면 체결하지 않습니다.</p>
            <ul>{session.pendingPaperOrders!.map((order) => <li key={order.id} data-testid="arena-pending-paper-order">
              <span><strong>{order.symbol}</strong> · {order.action === "entry" ? "진입" : "청산"} {order.orderSide === "buy" ? "매수" : "매도"} · {order.modeledLatencyMs}ms 가정 · 모델 체결 시각 {arenaClockTime(order.modeledExecutionAt)}</span>
              <button type="button" disabled={busy} aria-label={`${order.symbol} 대기 Paper 주문 취소`} onClick={() => onAct({ action: "cancel-paper-order", orderId: order.id })}>취소</button>
            </li>)}</ul>
          </section> : null}
          </section>
          <div className="v2-session-controls" aria-label="세션 관리">
            <button type="button" className="v2-end-session" disabled={busy || (session.status !== "running" && session.status !== "ended")} onClick={() => session.status === "ended" ? onAct({ action: "start" }) : onEnd()}>
              {session.status === "ended" ? "새 세션 시작" : "세션 종료"} <span aria-hidden="true">→</span>
            </button>
            <button type="button" className="v2-session-results-link" onClick={onOpenSessions}>{session.status === "ended" ? "결과 보기" : "세션 관리"} <span aria-hidden="true">↗</span></button>
          </div>
          {grade ? <p className="v2-disclaimer">{grade.disclaimer}</p> : null}
        </aside>
      </section>

      <section className="arena-v2-position-grid" data-testid="arena-v2-position-area">
        {!position ? <PositionCard position={position} now={displayNow} cue={cue} /> : null}
        <ProtectionCard view={view} position={position} cue={cue} />
      </section>
      {session.mode === "live_paper" ? <details className="v2-disclaimer" data-testid="arena-paper-liquidation-estimate">
        <summary>Paper 추정 청산 기준 · Binance 청산과 다를 수 있음</summary>
        <p>신규 Paper 세션은 계정별 Binance 유지증거금 티어와 신선한 공개 Mark Price가 모두 확인될 때만 격리 단일 포지션 기준을 추정합니다. 이는 실제 거래소 청산가나 청산 체결 보장이 아닙니다.</p>
        {view.openPositions.length ? <ul aria-label="Paper 포지션별 추정 청산 상태">{view.openPositions.map((item) => <li key={`${item.symbol}:${item.id}`}>
          <strong>{item.symbol} · {item.side === "long" ? "롱" : "숏"}</strong>{" · "}
          {item.estimatedLiquidation?.supported
            ? `추정 기준 ${price(item.estimatedLiquidation.estimatedPrice)} · Mark ${price(item.estimatedLiquidation.markPrice)} · ${item.estimatedLiquidation.state === "threshold_reached" ? "기준 도달 · 관측 호가로 Paper 청산 시도" : "기준 미도달"}`
            : `추정 불가 · ${item.estimatedLiquidation?.reason ?? "유지증거금 기준을 확인할 수 없습니다."}`}
        </li>)}</ul> : <p>열린 Paper 포지션이 없어 추정 청산 기준을 표시하지 않습니다.</p>}
        <p>교차·포트폴리오 마진, 오래된 세션에 대한 소급 모델, 검증되지 않은 tier는 지원하지 않으며 임의 유지증거금률로 대체하지 않습니다.</p>
      </details> : null}
    </>
  );
}

function ProtectionPriceStrip({ position, outOfRangeLevels }: { position: NonNullable<ArenaView["openPositions"][number]>; outOfRangeLevels: ArenaOffscreenLevel[] }) {
  const priceValue = (value: number | null | undefined) => value != null && Number.isFinite(value) ? price(value) : "—";
  const directionFor = (label: string) => outOfRangeLevels.find((item) => item.label === label)?.direction;
  const items = [
    { id: "take-profit", label: "익절 목표", chartLabel: "익절", value: priceValue(position.tpPrice), tone: "target" },
    { id: "entry", label: "진입가", chartLabel: "진입", value: priceValue(position.entryPrice), tone: "entry" },
    { id: "executable", label: "현재 청산 기준", chartLabel: "청산 기준", value: priceValue(position.mark), tone: "current" },
    { id: "stop", label: position.trailArmed ? "현재 추적 보호가" : position.breakevenArmed ? "본전 보호가" : "활성 손절가", chartLabel: position.trailArmed ? "추적 손절" : position.breakevenArmed ? "본전" : "손절", value: priceValue(position.slPrice), tone: position.trailArmed ? "trailing" : position.breakevenArmed ? "breakeven" : "stop" },
  ];
  return <section className="arena-protection-price-strip" data-testid="arena-protection-price-strip" aria-label="포지션 보호 가격">
    {items.map((item) => {
      const direction = directionFor(item.chartLabel);
      return <div className={`arena-protection-price is-${item.tone}`} key={item.id} data-out-of-range={direction ?? ""} data-testid={`arena-protection-price-${item.id}`}>
        <span>{item.label}</span><strong>{item.value}</strong>
        {direction ? <small aria-label={direction === "up" ? "현재 차트 범위 위" : "현재 차트 범위 아래"}>{direction === "up" ? "↑" : "↓"} 범위 밖</small> : null}
      </div>;
    })}
    <div className="arena-protection-state-chips">
      {position.breakevenArmed ? <span data-testid="arena-protection-chip-breakeven">본전 보호 활성</span> : null}
      {position.trailActivationArmed && !position.trailArmed ? <span data-testid="arena-protection-chip-trailing-watch">추적 감시 중</span> : null}
      {position.trailArmed ? <span data-testid="arena-protection-chip-trailing">추적 보호 활성</span> : null}
    </div>
  </section>;
}

function MobilePositionSummary({ position, protectionNote, multiplePositions }: {
  position: ArenaView["openPositions"][number] | null;
  protectionNote: string | null;
  multiplePositions: boolean;
}) {
  const quantity = position?.quantity != null && Number.isFinite(position.quantity)
    ? `${position.quantity.toLocaleString("ko-KR", { maximumFractionDigits: 8 })} ${position.symbol.replace(/USDT$/, "")}`
    : "수량 정보 없음";
  const protection = protectionNote
    ? "보호 확인 필요"
    : position && Number.isFinite(position.tpPrice) && Number.isFinite(position.slPrice)
      ? "세션 보호 기준 설정"
      : "보호 기준 확인 필요";
  if (!position) return <section className="v2-mobile-position-summary is-empty" data-testid="arena-v2-mobile-position-summary" aria-label="포지션 상태">
    <div className="v2-mobile-position-empty">
      <span className="v2-mobile-position-side is-empty">대기</span>
      <strong>포지션 없음</strong>
      <span className="v2-mobile-position-protection" data-protection="standby" aria-label="보호 상태: 대기">
        <i aria-hidden="true" />보호 대기
      </span>
    </div>
  </section>;
  return <details className="v2-mobile-position-summary" data-testid="arena-v2-mobile-position-summary">
    <summary>
      <span className="v2-mobile-position-primary">
        <span className={`v2-mobile-position-side ${position.side}`} data-side={position.side}>{position.side === "long" ? "롱" : "숏"}</span>
        <strong>{position.symbol}</strong>
      </span>
      <span className="v2-mobile-position-secondary">
        {position ? <span className="v2-mobile-position-quantity"><small>수량</small><b>{quantity}</b></span> : null}
      <span className="v2-mobile-position-protection" data-protection={protectionNote ? "attention" : "configured"} aria-label={`보호 상태: ${protection}`} title={protection}>
          <i aria-hidden="true" />{protectionNote ? "보호 필요" : position && Number.isFinite(position.tpPrice) && Number.isFinite(position.slPrice) ? "보호 설정됨" : "보호 확인"}
        </span>
      </span>
    </summary>
    {position ? <div className="v2-mobile-position-detail">
      {multiplePositions ? <span data-testid="arena-v2-position-specific-pnl">포지션 미실현 손익 <b>{position.unrealized > 0 ? "+" : ""}{money(position.unrealized)} USDT</b></span> : null}
      <span>진입가 <b>{price(position.entryPrice)}</b></span>
      <span>익절 기준 <b>{price(position.tpPrice)}</b></span>
      <span>손절 기준 <b>{price(position.slPrice)}</b></span>
      <span>본전 보호 <b>{position.breakevenArmed ? "활성" : "대기"}</b></span>
      <span>추적 보호 <b>{position.trailArmed ? "활성" : position.trailActivationArmed ? "감시 중" : "대기"}</b></span>
      {protectionNote ? <p role="status">{protectionNote}</p> : null}
    </div> : null}
  </details>;
}

function DataRow({ label, value, highlight }: { label: string; value: ReactNode; highlight?: boolean }) {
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
      <div className={`v2-position-pnl ${pnlTone}`}><span>미실현 순손익</span><strong><ArenaAnimatedNumber value={position.unrealized} format={(value) => `${value > 0 ? "+" : ""}${money(value)}`} /> <small>USDT</small></strong><em>증거금 수익률 {marginReturn == null ? "—" : `${marginReturn > 0 ? "+" : ""}${marginReturn.toFixed(2)}%`}</em></div>
    </div>
    <div className="v2-position-facts v2-position-quick-facts">
      <DataRow label="진입가" value={price(position.entryPrice)} />
      <DataRow label="증거금" value={`${money(position.margin)} USDT`} />
      <DataRow label="현재 기준가" value={<ArenaAnimatedNumber value={position.mark} format={price} />} />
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
      <ProtectionState id="take-profit" label="익절 목표" status={tpStatus} value={threshold(config.tpReturnPct)} detail={tpStatus === "triggered" ? triggeredValue : undefined} animatedPrice={position && tpStatus === "active" ? position.tpPrice : undefined} pricePrefix="활성 목표가 " />
      <ProtectionState id="stop-loss" label="손절 보호" status={stopStatus} value={threshold(config.slReturnPct)} detail={stopStatus === "triggered" ? triggeredValue : undefined} animatedPrice={position && stopStatus === "active" ? position.slPrice : undefined} pricePrefix="현재 보호가 " priceSuffix={position && stopStatus === "active" ? ` · 초기 설정가 ${price(position.initialSlPrice)}` : undefined} />
      <ProtectionState id="breakeven" label="본전 보호" status={breakevenStatus} value={threshold(config.breakevenTriggerPct)} detail={breakevenStatus === "triggered" ? triggeredValue : undefined} animatedPrice={position?.breakevenArmed ? position.entryPrice : undefined} pricePrefix="활성 가격 " priceSuffix={position?.breakevenArmed ? " (진입가)" : undefined} />
      <ProtectionState id="trailing" label="추적 보호" status={trailStatus} value={trailAvailable ? `설정 ${config.trailActivationPct.toFixed(2)}% · 간격 ${config.trailGapPct?.toFixed(2)}%` : "설정 없음"} detail={trailStatus === "triggered" ? triggeredValue : position?.trailActivationArmed && !position.trailArmed ? "활성 감시 · 새 고점/저점 추적 중" : undefined} animatedPrice={position?.trailArmed ? position.slPrice : undefined} pricePrefix="현재 추적가 " />
    </div>
    <p className="v2-protection-footnote">{position ? "세션 설정값과 열린 포지션의 현재 보호 가격을 구분해 표시합니다." : "세션 설정값입니다. 포지션이 열리기 전에는 활성 보호 가격이 없습니다."}</p>
  </article>;
}

function ProtectionState({ id, label, status, value, detail, animatedPrice, pricePrefix = "", priceSuffix = "" }: { id: string; label: string; status: "waiting" | "active" | "triggered" | "unavailable"; value: string; detail?: string; animatedPrice?: number; pricePrefix?: string; priceSuffix?: string }) {
  const statusLabel = status === "active" ? "활성" : status === "triggered" ? "발동" : status === "waiting" ? "대기" : "사용 불가";
  return <div className="v2-protection-state" data-testid={`arena-protection-${id}`} data-state={status}><span><i />{label}</span><strong>{value}</strong><small>{statusLabel}</small>{animatedPrice != null ? <em>{pricePrefix}<ArenaAnimatedNumber value={animatedPrice} format={price} durationMs={180} />{priceSuffix}</em> : detail ? <em>{detail}</em> : null}</div>;
}

function FixtureControls({ onAct }: { onAct: (body: Record<string, unknown>) => void }) {
  return <details className="v2-lab-controls" data-testid="arena-v2-fixtures"><summary>격리 브라우저 확인 도구</summary><div>
    {(["long", "short", "stop", "take_profit", "breakeven", "trail", "breakeven_exit", "short_arm", "short_be_exit", "trail_arm", "trail_exit", "short_trail_exit"] as const).map((fixture) => <button type="button" key={fixture} onClick={() => onAct({ action: "fixture", fixture })}>{fixture.replaceAll("_", " ")}</button>)}
  </div><small>시험 데이터 전용 · 실제 시장 정보가 아니며 일반 운영 서버에는 표시되지 않습니다.</small></details>;
}
