"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import type { ArenaGrade } from "@/src/lib/rextora/scalpArena/grade";
import type { ArenaView } from "@/src/lib/rextora/scalpArena/sessionEngine";
import type { ArenaGameplayMode, ArenaMode, ArenaSession, ArenaSyntheticScenario, Side } from "@/src/lib/rextora/scalpArena/types";
import { ARENA_GAMEPLAY_LABELS, ARENA_SOURCE_LABELS, newPracticeContext } from "@/src/lib/rextora/scalpArena/practice";
import {
  parseEffectSettings,
  pulseHaptic,
  HAPTIC,
  playCue,
  readEffectSettingsSnapshot,
  subscribeEffectSettings,
  unlockArenaEffects,
  writeEffectSettings,
  type ArenaCue,
} from "@/components/rextora/scalpArena/arenaEffects";
import { ArenaArtwork } from "@/components/rextora/scalpArena/ArenaArtwork";
import { ArenaV2Header } from "./ArenaV2Header";
import { ArenaV2TradeView } from "./ArenaV2TradeView";
import { ArenaV2MobileActions } from "./ArenaV2TradeControls";
import { ArenaV2SecondaryViews, type ArenaV2Page } from "./ArenaV2SecondaryViews";
import { ArenaV2Settings } from "./ArenaV2Settings";
import { ArenaV2SymbolManager } from "./ArenaV2SymbolManager";
import { ArenaPracticeSelection } from "./ArenaPracticeControls";
import { ARENA_MAX_WATCH } from "@/src/lib/rextora/scalpArena/constants";
import { arenaClockTime } from "@/components/rextora/scalpArena/arenaDisplay";

type Payload = { view: ArenaView | null; grade: ArenaGrade | null; fixturesEnabled?: boolean };
export type ArenaHistoryItem = ArenaView & { grade: ArenaGrade };
export type ArenaV2Cue = { id: number; type: ArenaCue } | null;

function hapticPattern(pattern: number | readonly number[]): number | number[] {
  return typeof pattern === "number" ? pattern : [...pattern];
}

function isolationId(): string {
  if (typeof window === "undefined") return "";
  return new URLSearchParams(window.location.search).get("isolation") ?? "";
}

function sourceFromUrl(): ArenaMode {
  return typeof window !== "undefined" && new URLSearchParams(window.location.search).get("market") === "live_paper" ? "live_paper" : "virtual";
}

function subscribeMarketSource(onChange: () => void) {
  window.addEventListener("popstate", onChange);
  window.addEventListener("arena-market-source", onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener("arena-market-source", onChange);
  };
}

function formatMoney(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("ko-KR", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}

export function ArenaV2App() {
  const mode = useSyncExternalStore(subscribeMarketSource, sourceFromUrl, (): ArenaMode => "virtual");
  const [gameplayDraft, setGameplayDraft] = useState<Partial<Record<ArenaMode, ArenaGameplayMode>>>({});
  const [scenarioDraft, setScenarioDraft] = useState<ArenaSyntheticScenario | null>(null);
  const [payload, setPayload] = useState<Payload | null>(null);
  const [page, setPage] = useState<ArenaV2Page>("trade");
  const [settingsTab, setSettingsTab] = useState<"trading" | "environment">("trading");
  const [history, setHistory] = useState<ArenaHistoryItem[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [endConfirm, setEndConfirm] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [symbolManageOpen, setSymbolManageOpen] = useState(false);
  const [cue, setCue] = useState<ArenaV2Cue>(null);
  const [payloadReadAt, setPayloadReadAt] = useState(0);
  const [reduceMotion, setReduceMotion] = useState(false);
  const actionBusy = useRef(false);
  const getBusy = useRef(false);
  const historyBusy = useRef(false);
  const historyRequestId = useRef(0);
  const actionCount = useRef(0);
  const actionNonce = useRef(globalThis.crypto.randomUUID());
  const previousView = useRef<{ mode: ArenaMode; session: ArenaSession } | null>(null);
  const cueCount = useRef(0);
  const cueQueue = useRef<ArenaCue[]>([]);
  const cueTimer = useRef<number | null>(null);
  const playedCueId = useRef(0);
  const effectSnapshot = useSyncExternalStore(subscribeEffectSettings, readEffectSettingsSnapshot, () => "");
  const effects = useMemo(() => parseEffectSettings(effectSnapshot), [effectSnapshot]);
  const fixturesEnabled = payload?.fixturesEnabled === true;

  const enqueueCues = useCallback((events: ArenaCue[]) => {
    if (events.length === 0) return;
    cueQueue.current.push(...events);
    if (cueTimer.current != null) return;
    const showNext = () => {
      const next = cueQueue.current.shift();
      if (!next) {
        cueTimer.current = null;
        setCue(null);
        return;
      }
      setCue({ id: ++cueCount.current, type: next });
      cueTimer.current = window.setTimeout(() => {
        setCue(null);
        cueTimer.current = window.setTimeout(showNext, 24);
      }, reduceMotion ? 48 : 520);
    };
    showNext();
  }, [reduceMotion]);

  useEffect(() => () => {
    if (cueTimer.current != null) window.clearTimeout(cueTimer.current);
    cueTimer.current = null;
    cueQueue.current.length = 0;
  }, []);

  const acceptPayload = useCallback((next: Payload, selectedMode: ArenaMode) => {
    if (selectedMode !== sourceFromUrl()) return;
    setPayload((current) => {
      const incoming = next.view?.session;
      const seen = current?.view?.session;
      if (seen?.mode !== selectedMode) return next;
      if (!incoming || incoming.startedAt < seen.startedAt) return current;
      return incoming.id === seen.id && incoming.revision < seen.revision ? current : next;
    });
    if (next.view) {
      setPayloadReadAt(Date.now());
      setLoadError(null);
    }
  }, []);

  const refresh = useCallback(async () => {
    if (getBusy.current || document.visibilityState === "hidden") return;
    getBusy.current = true;
    const selectedMode = mode;
    try {
      const isolation = selectedMode === "virtual" ? isolationId() : "";
      const suffix = isolation ? `&isolation=${encodeURIComponent(isolation)}` : "";
      const response = await fetch(`/api/rextora/scalp-arena?mode=${selectedMode}${suffix}`, { cache: "no-store" });
      const json = await response.json() as { ok?: boolean; data?: Payload; error?: string };
      if (!response.ok || !json.data) {
        if (selectedMode === sourceFromUrl()) setLoadError(json.error ?? `세션을 불러오지 못했습니다. (${response.status})`);
        return;
      }
      acceptPayload(json.data, selectedMode);
    } catch (error) {
      if (selectedMode === sourceFromUrl()) setLoadError(error instanceof Error ? error.message : "연결을 확인할 수 없습니다.");
    } finally {
      getBusy.current = false;
    }
  }, [acceptPayload, mode]);

  useEffect(() => {
    const initialRefresh = window.setTimeout(() => { void refresh(); }, 0);
    const timer = window.setInterval(() => { void refresh(); }, 1000);
    const onVisibility = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(initialRefresh);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [mode, refresh]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduceMotion(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (!endConfirm && !mobileMoreOpen && !symbolManageOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setEndConfirm(false);
        setMobileMoreOpen(false);
        setSymbolManageOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [endConfirm, mobileMoreOpen, symbolManageOpen]);

  useEffect(() => {
    const session = payload?.view?.session;
    if (!session) return;
    const before = previousView.current;
    previousView.current = { mode, session };
    if (!before || before.mode !== mode || before.session.id !== session.id) return;
    const opened = session.positions.find((item) => !before.session.positions.some((old) => old.id === item.id));
    const closed = session.closed.find((item) => !before.session.closed.some((old) => old.id === item.id && old.closedAt === item.closedAt));
    const activatedBreakeven = session.positions.find((item) => {
      const old = before.session.positions.find((candidate) => candidate.id === item.id);
      return old && !old.breakevenArmed && item.breakevenArmed;
    });
    const activatedTrail = session.positions.find((item) => {
      const old = before.session.positions.find((candidate) => candidate.id === item.id);
      return old && !old.trailActivationArmed && item.trailActivationArmed;
    });
    const events: ArenaCue[] = [];
    if (opened) events.push(opened.side);
    if (closed) events.push(closed.reason === "take_profit" ? "takeProfit" : closed.reason === "manual" || closed.reason === "close_all" ? "close" : closed.reason === "breakeven" ? "breakevenExit" : closed.reason === "trail" ? "trailExit" : "stop");
    if (activatedBreakeven) events.push("breakeven");
    if (activatedTrail) events.push("trail");
    if (session.status === "ended" && before.session.status !== "ended") events.push("end");
    enqueueCues(events);
  }, [enqueueCues, mode, payload]);

  useEffect(() => {
    if (!cue) return;
    if (cue.id === playedCueId.current) return;
    playedCueId.current = cue.id;
    if (effects.level === "off") return;
    if (effects.sound) playCue(effects, cue.type);
    const pattern = cue.type === "long" ? HAPTIC.long
      : cue.type === "short" ? HAPTIC.short
        : cue.type === "close" ? HAPTIC.close
          : cue.type === "takeProfit" ? HAPTIC.takeProfit
            : cue.type === "stop" ? HAPTIC.stop
              : cue.type === "breakeven" || cue.type === "breakevenExit" ? HAPTIC.breakeven
                : cue.type === "trail" || cue.type === "trailExit" ? HAPTIC.trail
            : cue.type === "end" ? HAPTIC.end
                    : HAPTIC.pending;
    const hapticEvent: keyof typeof HAPTIC = cue.type === "breakevenExit" ? "breakeven" : cue.type === "trailExit" ? "trail" : cue.type;
    pulseHaptic(effects, hapticPattern(pattern), hapticEvent);
  }, [cue, effects]);

  const activeSessionId = payload?.view?.session.mode === mode ? payload.view.session.id : undefined;
  const act = useCallback(async (body: Record<string, unknown>) => {
    if (actionBusy.current) return false;
    actionBusy.current = true;
    setBusy(true);
    unlockArenaEffects();
    pulseHaptic(effects, HAPTIC.tap, "tap");
    if (effects.sound) playCue(effects, "pending");
    const selectedMode = mode;
    try {
      const isolation = selectedMode === "virtual" ? isolationId() : "";
      actionCount.current += 1;
      const response = await fetch("/api/rextora/scalp-arena", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: selectedMode,
          ...(isolation ? { isolation } : {}),
          ...(activeSessionId ? { sessionId: activeSessionId } : {}),
          actionId: `${String(body.action ?? "action")}-${actionNonce.current}-${actionCount.current}`,
          ...body,
        }),
      });
      const json = await response.json() as { ok?: boolean; data?: Payload & { message?: string; result?: { ok: boolean; message: string } }; error?: string };
      if (!response.ok || !json.data?.view) {
        setMessage(json.error ?? "요청을 완료하지 못했습니다.");
        return false;
      }
      acceptPayload(json.data, selectedMode);
      setMessage(json.data.message ?? json.data.result?.message ?? null);
      return json.data.result?.ok !== false;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "요청 중 연결 오류가 발생했습니다.");
      return false;
    } finally {
      actionBusy.current = false;
      setBusy(false);
    }
  }, [acceptPayload, activeSessionId, effects, mode]);

  const loadHistory = useCallback(async (force = false) => {
    if (!force && historyLoaded) return;
    if (historyBusy.current) return;
    historyBusy.current = true;
    const requestId = ++historyRequestId.current;
    const selectedMode = mode;
    try {
      const isolation = isolationId();
      const suffix = isolation ? `&isolation=${encodeURIComponent(isolation)}` : "";
      const response = await fetch(`/api/rextora/scalp-arena?mode=${selectedMode}&history=all${suffix}`, { cache: "no-store" });
      const json = await response.json() as { data?: { history?: ArenaHistoryItem[] }; error?: string };
      if (!response.ok) throw new Error(json.error ?? "세션 기록을 불러오지 못했습니다.");
      if (requestId !== historyRequestId.current || selectedMode !== sourceFromUrl()) return;
      setHistory(json.data?.history ?? []);
      setHistoryLoaded(true);
    } catch (error) {
      if (requestId !== historyRequestId.current || selectedMode !== sourceFromUrl()) return;
      setMessage(error instanceof Error ? error.message : "세션 기록을 불러오지 못했습니다.");
    } finally {
      if (requestId === historyRequestId.current) historyBusy.current = false;
    }
  }, [historyLoaded, mode]);

  const view = payload?.view?.session.mode === mode ? payload.view : null;
  const session = view?.session ?? null;
  const quote = session?.quotes[session.selectedSymbol];
  const position = view?.openPositions.find((item) => item.symbol === session?.selectedSymbol) ?? view?.openPositions[0] ?? null;
  const lockedModeSwitch = Boolean(view?.openPositions.length);
  const dataSource = mode === "virtual" ? "가상 연습 시세 · 거래소 시세 아님"
    : quote?.connection === "live" ? "실시간 모의매매 · 거래소 주문 없음"
      : quote?.connection === "stale" || quote?.connection === "error" ? "공개 시세 연결 확인 필요"
        : "실시간 모의매매 · 연결 대기";
  const draft = newPracticeContext(mode, gameplayDraft[mode] ?? session?.practice?.gameplayMode,
    scenarioDraft ?? session?.practice?.syntheticScenario ?? undefined);
  const practiceLocked = session?.status === "running" || lockedModeSwitch || busy;
  const practiceSelection = <ArenaPracticeSelection source={mode}
    gameplay={practiceLocked && session ? session.practice?.gameplayMode ?? "legacy" : draft.gameplayMode}
    scenario={practiceLocked && session ? session.practice?.syntheticScenario ?? "legacy" : draft.syntheticScenario ?? "legacy"}
    locked={practiceLocked}
    lockReason={lockedModeSwitch ? "열린 포지션이 있어 변경할 수 없습니다. 청산 후 세션을 종료하세요."
      : session?.status === "running" ? "새 세션을 시작할 때 변경할 수 있습니다." : undefined}
    onGameplay={(value) => setGameplayDraft((old) => ({ ...old, [mode]: value }))} onScenario={setScenarioDraft} />;

  const startPractice = async () => {
    if (await act({ action: "start", gameplayMode: draft.gameplayMode,
      ...(draft.syntheticScenario ? { syntheticScenario: draft.syntheticScenario } : {}) })) setPage("trade");
  };

  const changeMode = (next: ArenaMode) => {
    if (next === mode || lockedModeSwitch || busy) return;
    previousView.current = null;
    historyRequestId.current += 1;
    historyBusy.current = false;
    setPayload(null);
    setLoadError(null);
    setMessage(null);
    setHistory([]);
    setHistoryLoaded(false);
    setPage("trade");
    const url = new URL(window.location.href);
    if (next === "virtual") url.searchParams.delete("market");
    else url.searchParams.set("market", next);
    window.history.replaceState(window.history.state, "", url);
    window.dispatchEvent(new Event("arena-market-source"));
  };

  const changeSymbol = (symbol: string) => {
    if (!session || symbol === session.selectedSymbol || busy) return;
    void act({ action: "configure", selectedSymbol: symbol });
  };

  const selectPage = (next: ArenaV2Page) => {
    setPage(next);
    if (next === "sessions" || next === "journal" || next === "analytics") void loadHistory();
  };

  const supportsFixtures = fixturesEnabled && mode === "virtual" && typeof window !== "undefined" && new URLSearchParams(window.location.search).get("lab") === "1";
  return (
    <div
      className={`arena-v2-root${effects.level !== "off" && effects.motion && !reduceMotion ? " has-motion" : ""}`}
      data-testid="arena-v2"
      data-v2-ready={session ? "true" : "false"}
      data-mode={mode}
      data-gameplay={session?.practice?.gameplayMode ?? "condition_based"}
      data-page={page}
      data-effect-level={effects.level}
      data-motion-cue={effects.level !== "off" && effects.screen ? cue?.type ?? "" : ""}
    >
      <ArenaV2Header page={page} onPage={selectPage} mode={mode} quote={quote} dataSource={dataSource}
        gameplayLabel={session ? session.practice ? ARENA_GAMEPLAY_LABELS[session.practice.gameplayMode] : "기존 조건 기반" : ARENA_GAMEPLAY_LABELS[draft.gameplayMode]}
        canSwitchMode={!lockedModeSwitch && !busy} onMode={changeMode} onOpenSettings={() => { setSettingsTab("trading"); selectPage("settings"); }} />
      <main className="arena-v2-main">
        {!session ? (
          <section className="arena-v2-welcome" data-testid="arena-v2-start">
            <div className="arena-v2-welcome-art"><ArenaArtwork name="brand" className="v2-welcome-crystal" /></div>
            <div className="arena-v2-welcome-copy">
              <p className="arena-v2-eyebrow">REXTORA ARENA</p>
              <h1>모의 시장을 준비합니다</h1>
              <p>세션 시작을 누르면 기존 Arena 모의 세션과 동일한 저장·판정·보호 엔진을 사용합니다. 실거래 주문은 전송하지 않습니다.</p>
              {loadError ? <p className="arena-v2-error" role="alert">{loadError}</p> : null}
              <div className="arena-v2-mode-picker" role="group" aria-label="모의 시세 유형">
                <button type="button" aria-pressed={mode === "virtual"} onClick={() => changeMode("virtual")}>{ARENA_SOURCE_LABELS.virtual}</button>
                <button type="button" aria-pressed={mode === "live_paper"} onClick={() => changeMode("live_paper")}>{ARENA_SOURCE_LABELS.live_paper}</button>
              </div>
              {practiceSelection}
              <button className="v2-button v2-button-primary v2-start-button" type="button" disabled={busy} onClick={() => void startPractice()}>
                {busy ? "세션을 여는 중…" : mode === "virtual" ? "가상 세션 시작" : "실시간 모의매매 시작"}
              </button>
              {message ? <p role="status">{message}</p> : null}
              <span className="arena-v2-safe-caption">이 화면은 실험용이며 수익성이 검증되지 않았습니다.</span>
            </div>
          </section>
        ) : (
          <>
            <section className="arena-v2-account" aria-label="계좌 요약">
              <div className="v2-account-hero">
                <div className="v2-crystal-stage"><ArenaArtwork name="brand" /></div>
                <div className="v2-account-primary">
                  <span>모의 계좌 평가액</span>
                  <strong data-testid="arena-v2-equity">{formatMoney(view?.equity)} <small>USDT</small></strong>
                  <em>{session.notice ?? dataSource}</em>
                </div>
              </div>
              <Metric label="세션 순손익" value={formatMoney(view?.netPnl)} unit="USDT" sign={view?.netPnl ?? null} testId="arena-v2-net" />
              <Metric label="미실현 손익" value={formatMoney(view?.unrealized)} unit="USDT" sign={view?.unrealized ?? null} testId="arena-v2-unrealized" />
              <Metric label="완료 거래" value={String(session.closed.length)} unit="건" sign={null} />
              <div className="v2-data-health">
                <span className={`v2-health-dot state-${quote?.connection ?? "wait"}`} />
                <div><strong>{quote?.connection === "live" ? "공개 시세 연결" : quote?.connection === "virtual" ? "가상 시세 준비" : quote?.connection === "stale" || quote?.connection === "error" ? "시세 확인 필요" : "시세 대기"}</strong><small>{quote?.updatedAt ? `수신 KST ${arenaClockTime(quote.updatedAt)}` : "수신 시각 없음"}</small></div>
                <button type="button" className="v2-icon-button" aria-label="현재 화면 새로고침" onClick={() => void refresh()}>↻</button>
              </div>
            </section>
            <section className="arena-v2-watchlist" aria-label="감시 종목" data-testid="arena-v2-watchlist">
              <div className="v2-watch-caption"><span>시장 감시</span><small>{session.symbols.length}개 종목</small></div>
              <div className="v2-watch-strip">
                {session.symbols.map((symbol) => {
                  const item = session.quotes[symbol];
                  const tone = item?.changePct == null || item.changePct === 0 ? "flat" : item.changePct > 0 ? "positive" : "negative";
                  return <button key={symbol} type="button" className={`v2-watch-item${session.selectedSymbol === symbol ? " is-selected" : ""}`} aria-pressed={session.selectedSymbol === symbol} onClick={() => changeSymbol(symbol)}>
                    <strong>{symbol.replace("USDT", "")}<small>/ USDT</small></strong>
                    <span className="v2-watch-price">{formatMoney(item?.price, item?.price && item.price < 1 ? 5 : 2)}</span>
                    <span className={`v2-watch-change ${tone}`}>{item?.changePct == null ? "—" : `${item.changePct > 0 ? "+" : ""}${item.changePct.toFixed(2)}%`}</span>
                  </button>;
                })}
              </div>
              <button type="button" className="v2-watch-manage" onClick={() => setSymbolManageOpen(true)}>종목 관리</button>
            </section>

            {page === "trade" && view ? <ArenaV2MobileActions view={view} busy={busy} onAct={act} /> : null}

            {page === "trade" ? (
              <ArenaV2TradeView
                view={view!}
                grade={payload?.grade ?? null}
                busy={busy}
                message={message}
                cue={cue}
                displayNow={payloadReadAt || session.startedAt}
                onAct={act}
                onEnd={() => setEndConfirm(true)}
                onOpenSettings={() => { setSettingsTab("trading"); selectPage("settings"); }}
                fixturesEnabled={supportsFixtures}
              />
            ) : page === "settings" ? (
              <ArenaV2Settings
                session={session}
                settingsTab={settingsTab}
                effects={effects}
                onSettingsTab={setSettingsTab}
                onConfigure={act}
                onSaveEffects={writeEffectSettings}
                busy={busy}
                practiceSelection={practiceSelection}
              />
            ) : (
              <ArenaV2SecondaryViews
                page={page}
                view={view!}
                now={payloadReadAt || session.startedAt}
                grade={payload?.grade ?? null}
                history={history}
                cue={cue}
                onAct={act}
                onEnd={() => setEndConfirm(true)}
                onStart={() => void startPractice()}
                onOpenSettings={(tab) => { setSettingsTab(tab); selectPage("settings"); }}
                onRefreshHistory={() => void loadHistory(true)}
              />
            )}
            {page !== "trade" && position ? <button type="button" className="arena-v2-quick-close" disabled={busy} onClick={() => void act({ action: "close", positionId: position.id })}>열린 포지션 즉시 청산 <span aria-hidden="true">×</span></button> : null}
          </>
        )}
      </main>

      {session ? <ArenaV2SymbolManager
        open={symbolManageOpen}
        symbols={session.symbols}
        lockedSymbols={view?.openPositions.map((item) => item.symbol) ?? []}
        maxSymbols={ARENA_MAX_WATCH}
        busy={busy}
        onClose={() => setSymbolManageOpen(false)}
        onAdd={async (symbol) => await act({ action: "configure", symbols: [...session.symbols, symbol] })}
        onRemove={async (symbol) => await act({ action: "configure", symbols: session.symbols.filter((item) => item !== symbol) })}
      /> : null}

      {session ? (
        <nav className="arena-v2-mobile-nav" aria-label="Arena 메뉴" data-testid="arena-v2-bottom-nav">
          <button type="button" aria-current={page === "trade" ? "page" : undefined} onClick={() => selectPage("trade")}><span>◈</span>매매</button>
          <button type="button" aria-current={page === "journal" ? "page" : undefined} onClick={() => selectPage("journal")}><span>≋</span>기록</button>
          <button type="button" aria-current={page === "analytics" ? "page" : undefined} onClick={() => selectPage("analytics")}><span>⌁</span>분석</button>
          <button type="button" aria-current={page === "sessions" || page === "settings" ? "page" : undefined} aria-haspopup="dialog" aria-expanded={mobileMoreOpen} onClick={() => setMobileMoreOpen(true)}><span>⋯</span>더보기</button>
        </nav>
      ) : null}

      {mobileMoreOpen ? (
        <div className="v2-more-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setMobileMoreOpen(false); }}>
          <section className="v2-more-sheet" role="dialog" aria-modal="true" aria-labelledby="v2-more-title">
            <div className="v2-more-grip" aria-hidden="true" />
            <h2 id="v2-more-title">Arena 메뉴</h2>
            <button type="button" onClick={() => { setMobileMoreOpen(false); selectPage("sessions"); }}>세션 및 결과 보기 <span>›</span></button>
            <button type="button" onClick={() => { setMobileMoreOpen(false); selectPage("settings"); }}>매매 · 환경 설정 <span>›</span></button>
            <Link className="v2-more-link" href="/dashboard" onClick={() => setMobileMoreOpen(false)}>운영센터로 돌아가기 <span aria-hidden="true">↗</span></Link>
            <button type="button" className="v2-more-dismiss" onClick={() => setMobileMoreOpen(false)}>닫기</button>
          </section>
        </div>
      ) : null}

      {endConfirm ? (
        <div className="arena-v2-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setEndConfirm(false); }}>
          <section className="arena-v2-dialog" role="dialog" aria-modal="true" aria-labelledby="v2-end-title">
            <p className="arena-v2-eyebrow">SESSION CONTROL</p>
            <h2 id="v2-end-title">현재 모의 세션을 종료할까요?</h2>
            <p>진행 중인 포지션은 기존 엔진의 종료 규칙에 따라 처리됩니다. 결과는 세션 기록에 보관됩니다.</p>
            <div className="v2-dialog-actions">
              <button type="button" className="v2-button" onClick={() => setEndConfirm(false)}>계속 보기</button>
              <button type="button" className="v2-button v2-button-danger" disabled={busy} onClick={async () => { setEndConfirm(false); if (await act({ action: "end" })) { setPage("sessions"); void loadHistory(true); } }}>세션 종료 확인</button>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}

function Metric({ label, value, unit, sign, testId }: { label: string; value: string; unit: string; sign: number | null; testId?: string }) {
  const tone = sign == null || sign === 0 ? "flat" : sign > 0 ? "positive" : "negative";
  return <div className={`v2-account-metric ${tone}`}>
    <span>{label}</span><strong data-testid={testId}>{value}<small> {unit}</small></strong><i aria-hidden="true" />
  </div>;
}
