"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import type { ArenaGrade } from "@/src/lib/rextora/scalpArena/grade";
import type { ArenaView } from "@/src/lib/rextora/scalpArena/sessionEngine";
import type { ArenaGameplayMode, ArenaMode, ArenaSession, ArenaSyntheticScenario, Side } from "@/src/lib/rextora/scalpArena/types";
import { defaultArenaSettingsRecord, type ArenaSettingsRecord } from "@/src/lib/rextora/scalpArena/arenaSettings";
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
} from "@/components/rextora/scalpArena/arenaEffects";
import { arenaEventDurationMs, arenaVisualChanges, type ArenaVisualCue } from "@/components/rextora/scalpArena/arenaChartPresentation";
import { ArenaArtwork } from "@/components/rextora/scalpArena/ArenaArtwork";
import { ArenaV2Header } from "./ArenaV2Header";
import { ArenaLiveAccountReadOnly } from "./ArenaLiveAccountReadOnly";
import { ArenaAnimatedNumber } from "./ArenaAnimatedNumber";
import { ArenaV2TradeView } from "./ArenaV2TradeView";
import { ArenaV2AccessibleSheet } from "./ArenaV2AccessibleSheet";
import { arenaPresentationForViewport, arenaV2CloseBlock, loadArenaPresentationPreference, saveArenaPresentationPreference, setArenaModeInUrl, type ArenaPresentationPreference } from "./arenaV2Presentation";
import { ArenaV2SecondaryViews, type ArenaV2Page } from "./ArenaV2SecondaryViews";
import { ArenaV2Settings } from "./ArenaV2Settings";
import { ArenaV2SymbolManager } from "./ArenaV2SymbolManager";
import { ArenaPracticeSelection } from "./ArenaPracticeControls";
import { ArenaSavedStrategyPicker, type ArenaSavedSelection } from "./ArenaSavedStrategyPicker";
import { ARENA_MAX_WATCH } from "@/src/lib/rextora/scalpArena/constants";
import { arenaClockTime } from "@/components/rextora/scalpArena/arenaDisplay";
import { closeReasonLabel } from "@/components/rextora/scalpArena/arenaLabels";
import { arenaIsolationId } from "@/src/lib/rextora/scalpArena/requestScope";
import { assessArenaMarketFreshness } from "@/src/lib/rextora/scalpArena/marketFreshness";

type Payload = { view: ArenaView | null; grade: ArenaGrade | null; fixturesEnabled?: boolean; savedStrategyAvailable?: boolean; productionVirtualAvailable?: boolean; settings?: ArenaSettingsRecord };
export type ArenaHistoryItem = ArenaView & { grade: ArenaGrade };
export type ArenaV2Cue = ({ id: number } & ArenaVisualCue) | null;

function hapticPattern(pattern: number | readonly number[]): number | number[] {
  return typeof pattern === "number" ? pattern : [...pattern];
}

function isolationId(): string {
  if (typeof window === "undefined") return "";
  return new URLSearchParams(window.location.search).get("isolation") ?? "";
}

function paperGameplayStorageKey() {
  const isolation = arenaIsolationId(isolationId());
  return isolation ? `rextora-arena-next-paper-gameplay:${isolation}` : "rextora-arena-next-paper-gameplay";
}

function isIsolatedLabMode(): boolean {
  if (typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  return params.get("lab") === "1" && arenaIsolationId(params.get("isolation")).length > 0;
}

function sourceFromUrl(): ArenaMode {
  return typeof window !== "undefined" && new URLSearchParams(window.location.search).get("market") === "virtual" ? "virtual" : "live_paper";
}

function subscribeMarketSource(onChange: () => void) {
  window.addEventListener("popstate", onChange);
  window.addEventListener("arena-market-source", onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener("arena-market-source", onChange);
  };
}

const PRESENTATION_PREFERENCE_EVENT = "arena-presentation-preference-change";

function subscribePresentationPreference(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(PRESENTATION_PREFERENCE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(PRESENTATION_PREFERENCE_EVENT, onChange);
  };
}

function presentationPreferenceSnapshot(): ArenaPresentationPreference {
  return loadArenaPresentationPreference();
}

function updatePresentationPreference(value: unknown): ArenaPresentationPreference {
  const next = saveArenaPresentationPreference(value);
  window.dispatchEvent(new Event(PRESENTATION_PREFERENCE_EVENT));
  return next;
}

function formatMoney(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("ko-KR", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}

function formatWatchPrice(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("ko-KR", { maximumSignificantDigits: 5 }).format(value);
}

function useTouchChartSpace(active: boolean) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const arena = root.current;
    if (!arena) return;
    let frame = 0;
    const size = () => {
      frame = 0;
      const visual = window.visualViewport;
      const width = Math.min(arena.clientWidth || window.innerWidth, visual?.width ?? window.innerWidth);
      const height = visual?.height ?? window.innerHeight;
      const presentation = arenaPresentationForViewport(width, height);
      if (arena.dataset.presentation !== presentation) arena.dataset.presentation = presentation;
      arena.style.setProperty("--arena-viewport-height", `${Math.round(height)}px`);
      // The header and navigation remain responsive on journal, settings and
      // session pages too. Only the trading workspace needs plot measurements.
      if (!active) {
        arena.style.removeProperty("--arena-plot-area-height");
        arena.style.removeProperty("--arena-nav");
        arena.style.removeProperty("--arena-dock");
        return;
      }
      const plot = arena.querySelector<HTMLElement>(".arena-plot");
      const dock = arena.querySelector<HTMLElement>(".v2-primary-actions");
      const nav = arena.querySelector<HTMLElement>(".arena-v2-mobile-nav");
      const canvas = plot?.closest<HTMLElement>(".v2-chart-canvas");
      const credit = canvas?.querySelector<HTMLElement>(".arena-chart-credit");
      if (presentation !== "desktop" && dock && nav) {
        const setMeasuredLength = (property: string, value: number) => {
          const next = `${Math.ceil(value)}px`;
          if (arena.style.getPropertyValue(property) !== next) arena.style.setProperty(property, next);
        };
        // The layout adds the safe-area inset separately when reserving space.
        // Measure only the navigation's content track here so a device gesture
        // inset is not reserved twice on physical phones.
        const navSafeInset = Number.parseFloat(getComputedStyle(nav).paddingBottom) || 0;
        setMeasuredLength("--arena-nav", Math.max(0, nav.getBoundingClientRect().height - navSafeInset));
        setMeasuredLength("--arena-dock", dock.getBoundingClientRect().height);
      } else {
        arena.style.removeProperty("--arena-nav");
        arena.style.removeProperty("--arena-dock");
        arena.style.removeProperty("--arena-plot-area-height");
      }
      if (!plot || !canvas || !dock || getComputedStyle(dock).position !== "fixed") return;
      // The chart-card grid has already reserved a fixed canvas track between its
      // header and the gauge/position area. Use that independent track directly;
      // deriving a second remaining-height value from plot coordinates fed the
      // current plot size back into itself and collapsed short views to pixels.
      // Lightweight Charts' attribution is a sibling in the same flex host, so
      // the plot budget is the canvas track less that footer exactly once.
      const canvasHeight = canvas.getBoundingClientRect().height;
      const creditHeight = credit && getComputedStyle(credit).display !== "none"
        ? credit.getBoundingClientRect().height
        : 0;
      const plotArea = Math.max(0, Math.floor(canvasHeight - creditHeight));
      arena.style.setProperty("--arena-plot-area-height", String(plotArea) + "px");
    };
    const queue = () => { if (!frame) frame = requestAnimationFrame(size); };
    const observer = new ResizeObserver(queue);
    observer.observe(arena, { box: "border-box" });
    // Observe layout participants because the available plot is the remaining
    // space after the header, account, watchlist, gauge/position row and dock.
    arena.querySelectorAll(".v2-primary-actions,.arena-v2-header,.arena-v2-account,.arena-v2-watchlist,.v2-chart-panel,.v2-chart-canvas,.v2-chart-header,.arena-chart-credit,.v2-chart-footnote,.v2-instrument-panel,.v2-mobile-position-summary,.v2-order-panel,.arena-v2-mobile-nav")
      .forEach((node) => observer.observe(node, { box: "border-box" }));
    window.addEventListener("resize", queue);
    window.visualViewport?.addEventListener("resize", queue);
    queue();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", queue);
      window.visualViewport?.removeEventListener("resize", queue);
      if (frame) cancelAnimationFrame(frame);
      arena.style.removeProperty("--arena-plot-area-height");
      arena.style.removeProperty("--arena-viewport-height");
    };
  }, [active]);
  return root;
}

export function ArenaV2App() {
  const mode = useSyncExternalStore(subscribeMarketSource, sourceFromUrl, (): ArenaMode => "live_paper");
  const internalLabMode = useSyncExternalStore(subscribeMarketSource, isIsolatedLabMode, (): boolean => false);
  const presentationPreference = useSyncExternalStore(subscribePresentationPreference, presentationPreferenceSnapshot, (): ArenaPresentationPreference => "standard");
  const [gameplayDraft, setGameplayDraft] = useState<Partial<Record<ArenaMode, ArenaGameplayMode>>>({});
  const [savedGameplay, setSavedGameplay] = useState<ArenaGameplayMode>();
  const [gameplayError, setGameplayError] = useState<string>();
  useEffect(() => {
    let timer: number | undefined;
    try {
      const value = window.localStorage.getItem(paperGameplayStorageKey());
      if (value === "free_manual" || value === "condition_based") timer = window.setTimeout(() => setSavedGameplay(value), 0);
    } catch { /* Storage may be unavailable. */ }
    return () => { if (timer != null) window.clearTimeout(timer); };
  }, []);
  const [scenarioDraft, setScenarioDraft] = useState<ArenaSyntheticScenario | null>(null);
  const [savedMode, setSavedMode] = useState(false);
  const [savedSelection, setSavedSelection] = useState<ArenaSavedSelection | null>(null);
  const [payload, setPayload] = useState<Payload | null>(null);
  const [page, setPage] = useState<ArenaV2Page>("trade");
  const [settingsTab, setSettingsTab] = useState<"trading" | "environment">("trading");
  const [history, setHistory] = useState<ArenaHistoryItem[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [legacyTransitionRequired, setLegacyTransitionRequired] = useState<{
    mode: ArenaMode;
    sessionId: string;
    openPositionCount: number;
  } | null>(null);
  const [entryReceipt, setEntryReceipt] = useState<{ sessionId: string; positionId: string } | null>(null);
  const [endConfirm, setEndConfirm] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [focusSymbolOpen, setFocusSymbolOpen] = useState(false);
  const [liveAccountOpen, setLiveAccountOpen] = useState(false);
  const [symbolManageOpen, setSymbolManageOpen] = useState(false);
  const [cue, setCue] = useState<ArenaV2Cue>(null);
  const [payloadReadAt, setPayloadReadAt] = useState(0);
  const [freshnessNowMs, setFreshnessNowMs] = useState(() => Date.now());
  const [reduceMotion, setReduceMotion] = useState(false);
  useEffect(() => {
    const tick = window.setInterval(() => setFreshnessNowMs(Date.now()), 1_000);
    return () => window.clearInterval(tick);
  }, []);
  const actionBusy = useRef(false);
  const getBusy = useRef(false);
  const historyBusy = useRef(false);
  const historyRequestId = useRef(0);
  const actionCount = useRef(0);
  const actionNonce = useRef(globalThis.crypto.randomUUID());
  const previousView = useRef<{ mode: ArenaMode; session: ArenaSession } | null>(null);
  const cueCount = useRef(0);
  const cueQueue = useRef<ArenaVisualCue[]>([]);
  const cueTimer = useRef<number | null>(null);
  const playedCueId = useRef(0);
  const claimedChartEvents = useRef(new Set<string>());
  const claimChartEvent = useCallback((key: string) => {
    const seen = claimedChartEvents.current;
    if (seen.has(key)) return false;
    seen.add(key);
    if (seen.size > 128) seen.delete(seen.values().next().value!);
    return true;
  }, []);
  const effectSnapshot = useSyncExternalStore(subscribeEffectSettings, readEffectSettingsSnapshot, () => "");
  const effects = useMemo(() => parseEffectSettings(effectSnapshot), [effectSnapshot]);
  const fixturesEnabled = payload?.fixturesEnabled === true;

  const enqueueCues = useCallback((events: ArenaVisualCue[]) => {
    if (events.length === 0) return;
    if (events.some((event) => event.type === "trailUpdate")) cueQueue.current = cueQueue.current.filter((event) => event.type !== "trailUpdate");
    cueQueue.current.push(...events);
    if (cueTimer.current != null) return;
    const showNext = () => {
      const next = cueQueue.current.shift();
      if (!next) {
        cueTimer.current = null;
        setCue(null);
        return;
      }
      setCue({ id: ++cueCount.current, ...next });
      cueTimer.current = window.setTimeout(() => {
        setCue(null);
        cueTimer.current = window.setTimeout(showNext, 24);
      }, reduceMotion ? 48 : next.type === "trailUpdate" ? 370 : next.point ? Math.max(750, arenaEventDurationMs(next.point.kind) + 24) : 520);
    };
    showNext();
  }, [reduceMotion]);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = "REXTORA ARENA";
    return () => {
      document.title = previousTitle;
      if (cueTimer.current != null) window.clearTimeout(cueTimer.current);
      cueTimer.current = null;
      cueQueue.current.length = 0;
    };
  }, []);

  const acceptPayload = useCallback((next: Payload, selectedMode: ArenaMode) => {
    if (selectedMode !== sourceFromUrl()) return;
    setPayload((current) => {
      const merged = { ...current, ...next };
      const incoming = next.view?.session;
      const seen = current?.view?.session;
      if (seen?.mode !== selectedMode) return merged;
      if (!incoming || incoming.startedAt < seen.startedAt) return current;
      return incoming.id === seen.id && incoming.revision < seen.revision ? current : merged;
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
      const isolation = isolationId();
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
    if (!endConfirm && !mobileMoreOpen && !symbolManageOpen && !focusSymbolOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setEndConfirm(false);
        setMobileMoreOpen(false);
        setSymbolManageOpen(false);
        setFocusSymbolOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [endConfirm, focusSymbolOpen, mobileMoreOpen, symbolManageOpen]);

  useEffect(() => {
    const session = payload?.view?.session;
    if (!session) return;
    const before = previousView.current;
    previousView.current = { mode, session };
    enqueueCues(arenaVisualChanges(before?.mode === mode ? before.session : undefined, session));
  }, [enqueueCues, mode, payload]);

  useEffect(() => {
    if (!cue) return;
    if (cue.id === playedCueId.current) return;
    playedCueId.current = cue.id;
    if (effects.level === "off" || cue.type === "trailUpdate") return;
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
  const act = useCallback(async (body: Record<string, unknown>, reportFailure = false) => {
    if (body.action === "start" && mode === "virtual" && !isIsolatedLabMode()
      && !(payload?.productionVirtualAvailable && body.savedStrategy && !isolationId())) {
      setMessage("기존 가상 세션은 보존됩니다. 새 합성 세션은 격리된 내부 시험에서만 시작할 수 있습니다.");
      return false;
    }
    if (actionBusy.current) {
      if (reportFailure) throw new Error("다른 요청을 처리하고 있습니다.");
      return false;
    }
    actionBusy.current = true;
    setBusy(true);
    const pending = body.action === "enter" ? String(body.side ?? "entry") : body.action === "close" ? "close" : String(body.action ?? "action");
    setPendingAction(pending);
    unlockArenaEffects();
    pulseHaptic(effects, HAPTIC.tap, "tap");
    if (effects.sound) playCue(effects, "pending");
    const selectedMode = mode;
    try {
      const isolation = isolationId();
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
      const json = await response.json() as {
        ok?: boolean;
        data?: Partial<Payload> & {
          code?: string;
          message?: string;
          legacyMode?: ArenaMode;
          legacySessionId?: string;
          openPositionCount?: number;
          result?: { ok: boolean; message: string; positionId?: string };
        };
        error?: string;
      };
      if (!response.ok || !json.data?.view) {
        if (response.status === 409 && json.data?.code === "arena_legacy_session_requires_resolution"
          && json.data.legacyMode === "virtual" && json.data.legacySessionId) {
          setLegacyTransitionRequired({
            mode: "virtual",
            sessionId: json.data.legacySessionId,
            openPositionCount: Math.max(0, json.data.openPositionCount ?? 0),
          });
          setMessage(json.data.message ?? "기존 가상 세션을 먼저 정리하세요.");
          return false;
        }
        if (reportFailure) throw new Error(json.error ?? `요청을 완료하지 못했습니다. (HTTP ${response.status})`);
        setMessage(json.error ?? "요청을 완료하지 못했습니다.");
        return false;
      }
      acceptPayload({ view: json.data.view, grade: json.data.grade ?? null, fixturesEnabled: json.data.fixturesEnabled ?? fixturesEnabled }, selectedMode);
      if (reportFailure) {
        if (json.data.result?.ok !== true) throw new Error(json.data.result?.message ?? "서버가 저장을 확인하지 않았습니다.");
        const matches = (saved: Record<string, unknown>, requested: Record<string, unknown>) =>
          Object.entries(requested).every(([key, value]) => key === "action" || (key === "risk"
            ? Object.entries(value as Record<string, unknown>).every(([riskKey, riskValue]) => json.data!.view!.session.risk[riskKey as keyof ArenaSession["risk"]] === riskValue)
            : saved[key] === value));
        if (!matches(json.data.view.session as unknown as Record<string, unknown>, body)) throw new Error("요청한 설정 중 일부가 세션에 반영되지 않았습니다.");
      }
      if (body.action === "start" && selectedMode === "live_paper") setLegacyTransitionRequired(null);
      const fill = body.action === "enter" && json.data.result?.ok ? json.data.result.positionId : undefined;
      setEntryReceipt(fill ? { sessionId: json.data.view.session.id, positionId: fill } : null);
      setMessage(fill ? null : json.data.message ?? json.data.result?.message ?? null);
      return json.data.result?.ok !== false;
    } catch (error) {
      if (reportFailure) throw error;
      setMessage(error instanceof Error ? error.message : "요청 중 연결 오류가 발생했습니다.");
      return false;
    } finally {
      actionBusy.current = false;
      setBusy(false);
      setPendingAction(null);
    }
  }, [acceptPayload, activeSessionId, effects, fixturesEnabled, mode, payload?.productionVirtualAvailable]);

  const saveArenaDefaults = useCallback(async (body: Record<string, unknown>) => {
    const isolation = isolationId();
    const response = await fetch("/api/rextora/scalp-arena", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode, ...(isolation ? { isolation } : {}), ...body }),
    });
    const json = await response.json() as {
      data?: { settings?: ArenaSettingsRecord; settingsResult?: { ok?: boolean; message?: string } };
      error?: string;
    };
    if (!response.ok || json.data?.settingsResult?.ok !== true || !json.data.settings) {
      if (json.data?.settings) setPayload((current) => current ? { ...current, settings: json.data!.settings } : current);
      throw new Error(json.error ?? json.data?.settingsResult?.message ?? `설정 저장을 확인하지 못했습니다. (HTTP ${response.status})`);
    }
    setPayload((current) => current ? { ...current, settings: json.data!.settings } : current);
    return { ok: true, settings: json.data.settings, message: json.data.settingsResult.message };
  }, [mode]);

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
  const sessionActive = session?.status === "running";
  const quoteFreshness = assessArenaMarketFreshness({
    updatedAt: quote?.updatedAt ?? null,
    nowMs: freshnessNowMs,
    connection: quote?.connection ?? null,
    mode,
    sessionActive,
  });
  const position = view?.openPositions.find((item) => item.symbol === session?.selectedSymbol) ?? view?.openPositions[0] ?? null;
  const receiptPosition = entryReceipt && session?.id === entryReceipt.sessionId ? session.positions.find((item) => item.id === entryReceipt.positionId) : undefined;
  const receiptClose = entryReceipt && session?.id === entryReceipt.sessionId ? session.closed.find((item) => item.id === entryReceipt.positionId) : undefined;
  const receiptMessage = receiptClose ? `최근 체결 · ${receiptClose.symbol} ${closeReasonLabel(receiptClose.reason)} 청산 · ${receiptClose.exitPrice.toLocaleString("ko-KR", { maximumFractionDigits: receiptClose.exitPrice < 1 ? 6 : 2 })} · 실현 순손익 ${receiptClose.netPnl > 0 ? "+" : ""}${formatMoney(receiptClose.netPnl)} USDT`
    : receiptPosition ? `최근 체결 · ${receiptPosition.symbol} ${receiptPosition.side === "long" ? "롱" : "숏"} 진입` : null;
  const rootRef = useTouchChartSpace(page === "trade" && Boolean(session));
  const lockedModeSwitch = Boolean(view?.openPositions.length);
  const publicVirtual = mode === "virtual" && !internalLabMode && (session?.virtualMarketSource === "binance-public"
    || (!session && Boolean(payload?.productionVirtualAvailable)));
  const productionSaved = mode === "virtual" && !internalLabMode && Boolean(payload?.productionVirtualAvailable);
  const dataSource = mode === "virtual" ? publicVirtual ? "Binance 공개 시세 · 가상 자금 · 거래소 주문 없음" : "기존 가상 세션 · 실제 시장 시세가 아닙니다"
    : quoteFreshness.isFresh ? "Binance USDⓈ-M 공개 시세 · Paper 시뮬레이션 · 거래소 주문 없음"
      : quoteFreshness.state === "stopped" ? `Paper 세션 중지 · ${quoteFreshness.statusLabelKo}`
        : quoteFreshness.state === "stale" ? `시세 정체 (${quoteFreshness.ageLabelKo}) · 신규 진입 차단됨`
          : quoteFreshness.state === "disconnected" ? "공개 시세 연결 확인 필요"
            : "Binance 공개 시세 연결 대기 · Paper 시뮬레이션";
  const draft = newPracticeContext(mode, gameplayDraft[mode] ?? (mode === "live_paper" ? savedGameplay : undefined) ?? session?.practice?.gameplayMode,
    scenarioDraft ?? session?.practice?.syntheticScenario ?? undefined);
  const practiceLocked = busy || (mode === "virtual" && (session?.status === "running" || lockedModeSwitch));
  const savedChoiceRequired = mode === "virtual" && (savedMode || productionSaved) && (!payload?.savedStrategyAvailable || !savedSelection);
  const practiceSelection = <section aria-label="다음 세션 구성">
    <p>다음 세션 · {mode === "live_paper" ? "모의매매 · 바이낸스 실제 시세 · 모의 자금" : publicVirtual ? "가상 자금 · Binance 공개 시세" : "모의매매 · 가상 시세"}</p>
    {mode === "virtual" && (internalLabMode || productionSaved) && payload?.savedStrategyAvailable && session?.status !== "running" ? <ArenaSavedStrategyPicker
      isolation={isolationId()} production={productionSaved} saved={productionSaved || savedMode} selection={savedSelection} locked={practiceLocked}
      onMode={setSavedMode} onSelection={setSavedSelection} /> : null}
    {session?.status === "running" && session.savedStrategy ? <p role="status">실행 중인 저장 전략 · {session.savedStrategy.name} · {session.savedStrategy.symbol} · {session.savedStrategy.paramsHash}</p> : null}
    {!(mode === "virtual" && (savedMode || productionSaved) && session?.status !== "running") ? <ArenaPracticeSelection source={mode}
    gameplay={practiceLocked && session ? session.practice?.gameplayMode ?? "legacy" : draft.gameplayMode}
    scenario={practiceLocked && session ? session.practice?.syntheticScenario ?? "legacy" : draft.syntheticScenario ?? "legacy"}
    locked={practiceLocked}
    lockReason={lockedModeSwitch ? "열린 포지션이 있어 변경할 수 없습니다. 청산 후 세션을 종료하세요."
      : session?.status === "running" ? "새 세션을 시작할 때 변경할 수 있습니다." : undefined}
    onGameplay={(value) => { setGameplayError(undefined); setGameplayDraft((old) => ({ ...old, [mode]: value })); }} onScenario={setScenarioDraft} /> :
      <p>저장 전략의 확정 1분 봉 신호와 기존 가상 위험 한도를 사용합니다.{productionSaved ? " 거래소 주문은 전송하지 않습니다." : " 시장 시나리오는 복합 시장입니다."}</p>}
    {mode === "live_paper" ? <>
      <button className="v2-button" type="button" disabled={busy || gameplayDraft.live_paper === undefined || gameplayDraft.live_paper === savedGameplay} onClick={() => {
        try {
          window.localStorage.setItem(paperGameplayStorageKey(), draft.gameplayMode);
          setSavedGameplay(draft.gameplayMode);
          setGameplayError(undefined);
        } catch (error) { setGameplayError(error instanceof Error ? error.message : String(error)); }
      }}>다음 세션 설정 저장</button>
      <p role={gameplayError ? "alert" : "status"}>{gameplayError ? `저장 실패 · ${gameplayError}` : gameplayDraft.live_paper !== undefined && gameplayDraft.live_paper !== savedGameplay ? "저장하지 않은 변경사항" : savedGameplay ? "저장 완료 · 다음 세션부터 적용 (이 브라우저)" : ""}</p>
    </> : null}
  </section>;

  const startPractice = async () => {
    if (savedChoiceRequired) return;
    const useSaved = mode === "virtual" && payload?.savedStrategyAvailable && (savedMode || productionSaved) && savedSelection;
    if (productionSaved && !useSaved) return;
    if (await act({ action: "start", gameplayMode: useSaved ? "condition_based" : draft.gameplayMode,
      ...(useSaved ? { savedStrategy: savedSelection, ...(!productionSaved ? { syntheticScenario: "mixed" } : {}) }
        : draft.syntheticScenario ? { syntheticScenario: draft.syntheticScenario } : {}) })) setPage("trade");
  };

  const changeMode = (next: ArenaMode) => {
    const virtualSession = payload?.view?.session.mode === "virtual" ? payload.view.session : null;
    const normalLegacyTransition = !internalLabMode && (
      (mode === "live_paper" && next === "virtual" && legacyTransitionRequired?.mode === "virtual")
      || (mode === "virtual" && next === "live_paper" && virtualSession?.status === "ended" && virtualSession.positions.length === 0)
    );
    const normalVirtualTransition = !internalLabMode && Boolean(payload?.productionVirtualAvailable)
      && payload?.view?.session.status !== "running";
    if (next === mode || (!internalLabMode && !normalLegacyTransition && !normalVirtualTransition) || lockedModeSwitch || busy
      || (payload?.view?.session.status === "running" && !normalLegacyTransition)) return;
    previousView.current = null;
    historyRequestId.current += 1;
    historyBusy.current = false;
    setPayload(null);
    setLoadError(null);
    setMessage(null);
    setEntryReceipt(null);
    setLegacyTransitionRequired(null);
    setHistory([]);
    setHistoryLoaded(false);
    setPage("trade");
    const url = setArenaModeInUrl(new URL(window.location.href), next);
    window.history.replaceState(window.history.state, "", url);
    window.dispatchEvent(new Event("arena-market-source"));
  };

  const changeSymbol = async (symbol: string): Promise<boolean> => {
    if (!session || busy) return false;
    if (symbol === session.selectedSymbol) return true;
    return await act({ action: "configure", selectedSymbol: symbol });
  };

  const selectPage = (next: ArenaV2Page) => {
    if (next !== page) window.scrollTo({ top: 0, behavior: "instant" });
    setPage(next);
    if (next === "sessions" || next === "journal" || next === "analytics") void loadHistory();
  };

  const settingsPanel = page === "settings" ? (
    <ArenaV2Settings
      session={session}
      mode={mode}
      savedSettings={payload?.settings ?? defaultArenaSettingsRecord("pending")}
      settingsTab={settingsTab}
      effects={effects}
      onSettingsTab={setSettingsTab}
      onConfigure={(body) => act(body, true)}
      onSaveDefaults={saveArenaDefaults}
      onSaveEffects={writeEffectSettings}
      onOpenSymbolManager={() => setSymbolManageOpen(true)}
      busy={busy}
      practiceSelection={practiceSelection}
    />
  ) : null;
  const supportsFixtures = fixturesEnabled && mode === "virtual" && internalLabMode;
  const legacyCleanupComplete = !internalLabMode && mode === "virtual"
    && payload?.view?.session.mode === "virtual"
    && payload.view.session.status === "ended"
    && payload.view.session.positions.length === 0;
  return (
    <div
      ref={rootRef}
      className={`arena-v2-root${effects.level !== "off" && effects.motion && !reduceMotion ? " has-motion" : ""}`}
      data-testid="arena-v2"
      data-presentation-preference={presentationPreference}
      data-v2-ready={session ? "true" : "false"}
      data-mode={mode}
      data-gameplay={session?.practice?.gameplayMode ?? "condition_based"}
      data-page={page}
      data-effect-level={effects.level}
      data-open-position={position ? "true" : "false"}
      data-motion-cue={effects.level !== "off" && effects.screen ? cue?.type ?? "" : ""}
    >
      <ArenaV2Header page={page} onPage={selectPage} mode={mode} quote={quote} dataSource={dataSource}
        publicVirtual={publicVirtual}
        freshness={quoteFreshness}
        sessionState={!session ? "다음 세션" : session.status === "ended" ? "종료된 세션" : "현재 세션"}
        sessionActionLabel={session?.status === "running" ? "세션 종료" : "세션 시작"}
        sessionActionPending={busy}
        sessionActionDisabled={busy || (session?.status !== "running" && (mode === "virtual" && !internalLabMode && !productionSaved || savedChoiceRequired))}
        onSessionAction={() => session?.status === "running" ? setEndConfirm(true) : void startPractice()}
        gameplayLabel={session?.status === "running" && session.savedStrategy || !session && mode === "virtual" && savedMode ? "저장 전략 자동 매매"
          : session ? session.practice ? ARENA_GAMEPLAY_LABELS[session.practice.gameplayMode] : "기존 조건 기반" : ARENA_GAMEPLAY_LABELS[draft.gameplayMode]}
        canSwitchMode={(internalLabMode || Boolean(payload?.productionVirtualAvailable)) && !lockedModeSwitch && !busy && payload?.view?.session.status !== "running"} onMode={changeMode} onOpenSettings={() => { setSettingsTab("trading"); selectPage("settings"); }} onOpenLiveAccount={() => setLiveAccountOpen(true)} presentationPreference={presentationPreference} menuOpen={mobileMoreOpen} onOpenMenu={() => setMobileMoreOpen(true)} />
      <main className="arena-v2-main">
        {legacyTransitionRequired && mode === "live_paper" ? (
          <section className="arena-v2-error" role="alert" data-testid="arena-legacy-transition-block">
            <strong>기존 합성 포지션을 먼저 정리해야 합니다</strong>
            <p>열린 포지션 {legacyTransitionRequired.openPositionCount}개 · 원래 synthetic 시세 경로에서만 정리할 수 있습니다. 기록은 변경하거나 버리지 않습니다.</p>
            <button className="v2-button v2-button-primary" type="button" disabled={busy}
              onClick={() => changeMode("virtual")}>기존 포지션 안전 정리</button>
          </section>
        ) : null}
        {legacyCleanupComplete ? (
          <section className="arena-v2-legacy-source" role="status" data-testid="arena-legacy-transition-complete">
            <span>기존 synthetic 세션을 원래 시세 경로로 종료했습니다. 거래 기록은 보존되었습니다.</span>
            <button className="v2-button v2-button-primary" type="button" disabled={busy}
              onClick={() => changeMode("live_paper")}>Binance Paper Trading으로 돌아가기</button>
          </section>
        ) : null}
        {!session && page === "settings" ? (
          <>
            <button type="button" className="v2-button" onClick={() => selectPage("trade")}>← 세션 준비로 돌아가기</button>
            {payload?.settings ? settingsPanel : <p role="status">{loadError || "저장한 설정을 조회하고 있습니다."}</p>}
          </>
        ) : !session ? (
          <section className="arena-v2-welcome" data-testid="arena-v2-start">
            <div className="arena-v2-welcome-art"><ArenaArtwork name="brand" className="v2-welcome-crystal" /></div>
            <div className="arena-v2-welcome-copy">
              <p className="arena-v2-eyebrow">REXTORA ARENA</p>
              <h1>{mode === "virtual" ? internalLabMode ? "격리 가상 세션" : publicVirtual ? "저장 전략 가상 세션" : "기존 가상 세션" : "Paper Trading 준비"}</h1>
              <p>{mode === "virtual" ? internalLabMode ? "합성 시세와 가상 자금만 사용합니다. 저장 전략은 확정된 1분 봉으로 자동 판단하며 실제 주문은 전송하지 않습니다."
                : publicVirtual ? "Binance 공개 시세와 가상 자금만 사용합니다. 거래소 주문은 전송하지 않습니다."
                : "기존 합성 세션과 기록을 원래 시세 경로에 그대로 보존합니다. 신규 합성 세션은 일반 사용자 화면에서 시작할 수 없습니다." : "Binance USDⓈ-M 공개 선물 시세를 읽기 전용으로 사용합니다. Paper 잔고는 모의 잔고이며 Binance 계좌 잔액이 아니고, 거래소 주문은 전송하지 않습니다."}</p>
              {loadError ? <p className="arena-v2-error" role="alert">{loadError}</p> : null}
              {internalLabMode ? <div className="arena-v2-mode-picker" role="group" aria-label="내부 시험 시세 유형">
                <button type="button" aria-pressed={mode === "virtual"} onClick={() => changeMode("virtual")}>{ARENA_SOURCE_LABELS.virtual}</button>
                <button type="button" aria-pressed={mode === "live_paper"} onClick={() => changeMode("live_paper")}>Paper Trading</button>
              </div> : mode === "virtual" && !publicVirtual ? <p className="arena-v2-legacy-source" role="status"><Link href="/scalp-arena">Paper Trading으로 이동</Link> · 기존 합성 기록은 수정하거나 변환하지 않았습니다.</p> : <div className="arena-v2-mode-picker" role="group" aria-label="거래 모드">
                <button type="button" aria-pressed={mode === "live_paper"} data-testid="arena-paper-mode" disabled={mode === "live_paper"} onClick={() => changeMode("live_paper")}>Paper Trading · Binance 공개 시세</button>
                {payload?.productionVirtualAvailable ? <button type="button" aria-pressed={mode === "virtual"} disabled={mode === "virtual"} onClick={() => changeMode("virtual")}>저장 전략 · 가상 실행</button> : null}
                <button type="button" aria-pressed={liveAccountOpen} data-testid="arena-live-mode" onClick={() => setLiveAccountOpen(true)}>Live Trading · 실계좌 확인 및 별도 승인</button>
              </div>}
              {mode !== "virtual" || internalLabMode || publicVirtual ? practiceSelection : null}
              <button className="v2-button v2-button-primary v2-start-button" type="button" disabled={busy || savedChoiceRequired || (mode === "virtual" && !internalLabMode && !publicVirtual)} onClick={() => void startPractice()}>
                {busy ? "세션을 여는 중…" : mode === "virtual" ? savedMode || publicVirtual ? "저장 전략 가상 세션 시작" : "격리 가상 세션 시작" : "Paper Trading 시작"}
              </button>
              {message ? <p role="status">{message}</p> : null}
              <span className="arena-v2-safe-caption">이 화면은 실험용이며 수익성이 검증되지 않았습니다.</span>
            </div>
          </section>
      ) : (
          <>
            {productionSaved && session.status === "ended" && session.positions.length === 0 ? (
              <section className="arena-v2-legacy-source" aria-label="다음 가상 세션 준비">
                <h2>다음 저장 전략 가상 세션</h2>
                {practiceSelection}
                <button type="button" className="v2-button v2-button-primary" disabled={busy || savedChoiceRequired}
                  onClick={() => void startPractice()}>저장 전략 가상 세션 시작</button>
              </section>
            ) : null}
            <section className="arena-v2-account" aria-label="계좌 요약">
              <div className="v2-account-hero">
                <div className="v2-crystal-stage"><ArenaArtwork name="brand" /></div>
                <div className="v2-account-primary">
                <span>{mode === "live_paper" ? "모의 잔고" : "가상 잔고"}</span>
                  <strong data-testid="arena-v2-equity"><ArenaAnimatedNumber value={view?.equity} format={formatMoney} /> <small>USDT</small></strong>
                  <em>{session.notice ?? dataSource}</em>
                </div>
              </div>
              <Metric label="세션 순손익" value={view?.netPnl ?? null} unit="USDT" sign={view?.netPnl ?? null} testId="arena-v2-net" />
              <Metric label="미실현 손익" value={view?.unrealized ?? null} unit="USDT" sign={view?.unrealized ?? null} testId="arena-v2-unrealized" />
              <Metric label="완료 거래" value={String(session.closed.length)} unit="건" sign={null} />
              <div className="v2-data-health" data-connection={quoteFreshness.connectionTone} data-freshness={quoteFreshness.state} data-testid="arena-data-health">
                <span className={`v2-health-dot state-${quoteFreshness.connectionTone}`} />
                <div><strong>{quoteFreshness.statusLabelKo}</strong><small>{quote?.updatedAt ? `수신 KST ${arenaClockTime(quote.updatedAt)} · ${quoteFreshness.ageLabelKo}` : "수신 시각 없음"}</small></div>
                <button type="button" className="v2-icon-button" aria-label="현재 화면 새로고침" onClick={() => void refresh()}>↻</button>
              </div>
            </section>
            {page === "trade" && session.status === "running" && session.savedStrategy ? (
              <p className="v2-saved-strategy-identity" role="status">실행 중인 저장 전략 · {session.savedStrategy.name} · {session.savedStrategy.symbol} · {session.savedStrategy.paramsHash}</p>
            ) : null}
            {view?.fundingWarning ? <p className="v2-funding-data-warning" role="status" data-testid="arena-funding-data-warning">펀딩 데이터 제한 · {view.fundingWarning}</p> : null}
            <section className="arena-v2-watchlist" aria-label="감시 종목" data-testid="arena-v2-watchlist">
              <div className="v2-watch-caption"><span>시장 감시</span><small>{session.symbols.length}개 종목</small></div>
              <div className="v2-watch-strip">
                {session.symbols.map((symbol) => {
                  const item = session.quotes[symbol];
                  const tone = item?.changePct == null || item.changePct === 0 ? "flat" : item.changePct > 0 ? "positive" : "negative";
                  return <button key={symbol} type="button" className={`v2-watch-item${session.selectedSymbol === symbol ? " is-selected" : ""}`} aria-pressed={session.selectedSymbol === symbol} onClick={() => changeSymbol(symbol)}>
                    <strong>{symbol.replace("USDT", "")}<small>/ USDT</small></strong>
                    <span className="v2-watch-price">{formatWatchPrice(item?.price)}</span>
                    <span className={`v2-watch-change ${tone}`}>{item?.changePct == null ? "—" : `${item.changePct > 0 ? "+" : ""}${item.changePct.toFixed(2)}%`}</span>
                  </button>;
                })}
              </div>
              <button type="button" className="v2-watch-manage" onClick={() => setSymbolManageOpen(true)}>종목 관리</button>
            </section>

            {page === "trade" ? (
              <ArenaV2TradeView
                view={view!}
                grade={payload?.grade ?? null}
                busy={busy}
                pendingAction={pendingAction}
                message={message ?? receiptMessage}
                cue={cue?.point && !cue.point.key.startsWith(`${session.id}:`) ? null : cue}
                effects={effects}
                reduceMotion={reduceMotion}
                claimChartEvent={claimChartEvent}
                displayNow={freshnessNowMs || payloadReadAt || session.startedAt}
                onAct={(body) => body.action === "start" ? void startPractice() : void act(body)}
                onEnd={() => setEndConfirm(true)}
                onOpenSessions={() => selectPage("sessions")}
                onOpenSettings={() => { setSettingsTab("trading"); selectPage("settings"); }}
                onOpenSymbolSelector={() => setFocusSymbolOpen(true)}
                fixturesEnabled={supportsFixtures}
              />
            ) : page === "settings" ? (
              settingsPanel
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
            {page !== "trade" && position && view ? <button type="button" className="arena-v2-quick-close" disabled={Boolean(arenaV2CloseBlock(view, busy).closeReason)} title={arenaV2CloseBlock(view, busy).closeReason ?? undefined} onClick={() => void act({ action: "close", positionId: position.id })}>{position.symbol} 포지션 즉시 청산 <span aria-hidden="true">×</span></button> : null}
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

      {session ? <ArenaV2AccessibleSheet
        open={focusSymbolOpen}
        titleId="arena-focus-symbol-title"
        className="v2-more-backdrop"
        panelClassName="v2-more-sheet v2-focus-symbol-sheet"
        onClose={() => setFocusSymbolOpen(false)}
      >
        <div className="v2-more-grip" aria-hidden="true" />
        <header className="v2-focus-sheet-header">
          <div><span className="v2-eyebrow">WATCHED MARKETS</span><h2 id="arena-focus-symbol-title">종목 선택</h2></div>
          <button type="button" className="v2-button" onClick={() => setFocusSymbolOpen(false)}>닫기</button>
        </header>
        <p className="v2-focus-sheet-note">현재 세션의 감시 종목입니다. 선택해도 세션, 보유 포지션, 차트 간격은 유지됩니다.</p>
        <div className="v2-focus-symbol-list" role="listbox" aria-label="감시 종목" aria-activedescendant={`arena-focus-symbol-${session.selectedSymbol}`} onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[role='option']:not(:disabled)")];
          if (!options.length) return;
          event.preventDefault();
          const current = options.indexOf(document.activeElement as HTMLButtonElement);
          const offset = event.key === "ArrowDown" ? 1 : -1;
          options[(current + offset + options.length) % options.length]?.focus();
        }}>
          {session.symbols.map((symbol) => {
            const item = session.quotes[symbol];
            const itemFreshness = assessArenaMarketFreshness({
              updatedAt: item?.updatedAt ?? null,
              nowMs: freshnessNowMs,
              connection: item?.connection ?? null,
              mode,
              sessionActive,
            });
            const tone = item?.changePct == null || item.changePct === 0 ? "flat" : item.changePct > 0 ? "positive" : "negative";
            const connection = itemFreshness.statusLabelKo;
            return <button key={symbol} id={`arena-focus-symbol-${symbol}`} type="button" role="option" aria-selected={session.selectedSymbol === symbol} disabled={busy}
              className={`v2-focus-symbol-option${session.selectedSymbol === symbol ? " is-selected" : ""}`}
              onClick={async () => { if (await changeSymbol(symbol)) setFocusSymbolOpen(false); }}>
              <span className="v2-focus-symbol-identity"><strong>{symbol}</strong>{session.selectedSymbol === symbol ? <small>선택됨</small> : null}</span>
              <span className="v2-focus-symbol-quote"><b>{formatWatchPrice(item?.price)}</b><small className={tone}>{item?.changePct == null ? "변동 —" : `${item.changePct > 0 ? "+" : ""}${item.changePct.toFixed(2)}%`}</small></span>
              <span className="v2-focus-symbol-availability" data-connection={itemFreshness.connectionTone} data-freshness={itemFreshness.state}>{connection}</span>
            </button>;
          })}
        </div>
        <button type="button" className="v2-focus-manage-symbols" onClick={() => { setFocusSymbolOpen(false); setSymbolManageOpen(true); }}>감시 종목 관리 <span aria-hidden="true">›</span></button>
      </ArenaV2AccessibleSheet> : null}

      {session ? (
        <nav className="arena-v2-mobile-nav" aria-label="Arena 메뉴" data-testid="arena-v2-bottom-nav">
          <button type="button" aria-current={page === "trade" ? "page" : undefined} onClick={() => selectPage("trade")}><span>◈</span>매매</button>
          <button type="button" aria-current={page === "journal" ? "page" : undefined} onClick={() => selectPage("journal")}><span>≋</span>기록</button>
          <button type="button" aria-current={page === "analytics" ? "page" : undefined} onClick={() => selectPage("analytics")}><span>⌁</span>분석</button>
          <button type="button" aria-current={page === "sessions" || page === "settings" ? "page" : undefined} aria-haspopup="dialog" aria-expanded={mobileMoreOpen} onClick={() => setMobileMoreOpen(true)}><span>⋯</span>더보기</button>
        </nav>
      ) : null}

      <ArenaV2AccessibleSheet open={mobileMoreOpen} titleId="v2-more-title" className="v2-more-backdrop" panelClassName="v2-more-sheet" onClose={() => setMobileMoreOpen(false)}>
        <div className="v2-more-grip" aria-hidden="true" />
        <h2 id="v2-more-title">Arena 메뉴</h2>
        <nav className="v2-focus-menu-destinations" aria-label="Arena 화면 이동">
          <button type="button" aria-current={page === "trade" ? "page" : undefined} onClick={() => { setMobileMoreOpen(false); selectPage("trade"); }}>매매 <span>›</span></button>
          <button type="button" aria-current={page === "journal" ? "page" : undefined} onClick={() => { setMobileMoreOpen(false); selectPage("journal"); }}>기록 <span>›</span></button>
          <button type="button" aria-current={page === "analytics" ? "page" : undefined} onClick={() => { setMobileMoreOpen(false); selectPage("analytics"); }}>분석 <span>›</span></button>
          <button type="button" aria-current={page === "settings" ? "page" : undefined} onClick={() => { setMobileMoreOpen(false); selectPage("settings"); }}>설정 <span>›</span></button>
          <button type="button" aria-current={page === "sessions" ? "page" : undefined} onClick={() => { setMobileMoreOpen(false); selectPage("sessions"); }}>세션 관리 · 결과 <span>›</span></button>
        </nav>
        <fieldset className="v2-presentation-choice">
          <legend>매매 화면 구성</legend>
          <button type="button" aria-pressed={presentationPreference === "standard"} onClick={() => { updatePresentationPreference("standard"); setMobileMoreOpen(false); }}>표준 모드</button>
          <button type="button" aria-pressed={presentationPreference === "focus"} onClick={() => { updatePresentationPreference("focus"); setMobileMoreOpen(false); }}>집중 매매 모드</button>
          <small>집중 매매 모드는 짧은 세로 화면에서만 watchlist와 하단 메뉴를 접습니다.</small>
        </fieldset>
        <button type="button" onClick={() => { setMobileMoreOpen(false); setLiveAccountOpen(true); }}>Live Trading · 계좌 확인 <span>›</span></button>
        <Link className="v2-more-link" href="/dashboard" onClick={() => setMobileMoreOpen(false)}>운영센터로 돌아가기 <span aria-hidden="true">↗</span></Link>
        <button type="button" className="v2-more-dismiss" onClick={() => setMobileMoreOpen(false)}>닫기</button>
      </ArenaV2AccessibleSheet>

      {endConfirm ? (
        <div className="arena-v2-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setEndConfirm(false); }}>
          <section className="arena-v2-dialog" role="dialog" aria-modal="true" aria-labelledby="v2-end-title">
            <p className="arena-v2-eyebrow">SESSION CONTROL</p>
            <h2 id="v2-end-title">현재 모의 세션을 종료할까요?</h2>
            <p>세션 종료는 포지션을 자동 청산하지 않습니다. 열린 포지션이나 미확정 Paper 주문이 있으면 세션을 유지하고 먼저 해당 상태를 안전하게 정리해야 합니다. 거래 기록과 세션 결과는 종료 후에도 보관됩니다.</p>
            <div className="v2-dialog-actions">
              <button type="button" className="v2-button" onClick={() => setEndConfirm(false)}>계속 보기</button>
              <button type="button" className="v2-button v2-button-danger" disabled={busy} onClick={async () => { setEndConfirm(false); if (await act({ action: "end" })) { setPage("sessions"); void loadHistory(true); } }}>세션 종료 확인</button>
            </div>
          </section>
        </div>
      ) : null}
      {liveAccountOpen ? <ArenaLiveAccountReadOnly onClose={() => setLiveAccountOpen(false)} /> : null}
    </div>
  );
}

function Metric({ label, value, unit, sign, testId }: { label: string; value: string | number | null; unit: string; sign: number | null; testId?: string }) {
  const tone = sign == null || sign === 0 ? "flat" : sign > 0 ? "positive" : "negative";
  const display = typeof value === "number" || value == null ? <ArenaAnimatedNumber value={value} format={formatMoney} /> : value;
  return <div className={`v2-account-metric ${tone}`}>
    <span>{label}</span><strong data-testid={testId}>{display}<small> {unit}</small></strong><i aria-hidden="true" />
  </div>;
}
