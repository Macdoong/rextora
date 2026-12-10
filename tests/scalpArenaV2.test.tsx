import fs from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ARENA_CHART_THEME_DEFAULT } from "../components/rextora/scalpArena/ArenaChart";
import { arenaChartTickTime, arenaClockTime, arenaDateTime, arenaIsoTime } from "../components/rextora/scalpArena/arenaDisplay";
import { ArenaAnalyticsView } from "../components/rextora/scalpArena/ArenaAnalyticsView";
import { ArenaTradeSettings } from "../components/rextora/scalpArena/ArenaTradeSettings";
import { ArenaV2App } from "../components/rextora/scalpArenaV2/ArenaV2App";
import { ArenaAnimatedNumber } from "../components/rextora/scalpArenaV2/ArenaAnimatedNumber";
import { ArenaV2RadialHUD } from "../components/rextora/scalpArenaV2/ArenaV2RadialHUD";
import { ArenaV2TradeControls } from "../components/rextora/scalpArenaV2/ArenaV2TradeControls";
import { ArenaV2TradeView } from "../components/rextora/scalpArenaV2/ArenaV2TradeView";
import { ArenaV2SecondaryViews } from "../components/rextora/scalpArenaV2/ArenaV2SecondaryViews";
import { ArenaV2SymbolManager, normalizeArenaV2Symbol } from "../components/rextora/scalpArenaV2/ArenaV2SymbolManager";
import { arenaFocusPresentationActive, arenaGaugeIndicatorPlacement, arenaPresentationForViewport, parseArenaPresentationPreference, arenaTweenNumber, arenaV2EntryBlockReason, arenaV2MarginReturnPct, formatArenaV2Score, setArenaModeInUrl } from "../components/rextora/scalpArenaV2/arenaV2Presentation";
import { closeArena, createArenaSession, enterArena, tickArena, viewArena } from "../src/lib/rextora/scalpArena/sessionEngine";
import { arenaAmbientLevel, effectsForLevel } from "../components/rextora/scalpArena/arenaEffects";
import { buildFixtureMarkets } from "../src/lib/rextora/scalpArena/fixtures";
import { newPracticeContext } from "../src/lib/rextora/scalpArena/practice";

describe("Scalp Arena V2 presentation boundaries", () => {
  const now = 1_800_000_000_000;

  it("keeps TradingView attribution in the footer instead of painting a logo over the candle pane", () => {
    const chart = fs.readFileSync("components/rextora/scalpArena/ArenaChart.tsx", "utf8");
    expect(chart).toMatch(/attributionLogo:\s*false/);
    expect(chart).toContain('href="https://www.tradingview.com/"');
    expect(chart).toContain("Lightweight Charts by TradingView");
  });

  it.each([-1, -0.766, -0.45, -0.037, 0, 0.45, 0.766, 1])("keeps the horizontal observation marker inside the track at score %s", (score) => {
    const placement = arenaGaugeIndicatorPlacement(score);
    const centerAt100pxTrack = placement.percent + placement.edgeOffsetPx;
    expect(placement.percent).toBeGreaterThanOrEqual(0);
    expect(placement.percent).toBeLessThanOrEqual(100);
    expect(centerAt100pxTrack).toBeGreaterThanOrEqual(5);
    expect(centerAt100pxTrack).toBeLessThanOrEqual(95);
  });

  it.each([
    [360, 568, "compact-portrait"], [412, 850, "compact-portrait"],
    [540, 720, "wide-portrait"], [720, 900, "wide-portrait"],
    [720, 540, "wide-landscape"], [960, 720, "wide-landscape"],
    [1366, 768, "desktop"],
  ] as const)("chooses a responsive presentation from viewport geometry: %sx%s", (width, height, expected) => {
    expect(arenaPresentationForViewport(width, height)).toBe(expected);
  });

  it("keeps standard as a safe default and scopes focus presentation to short compact trading", () => {
    expect(parseArenaPresentationPreference(null)).toBe("standard");
    expect(parseArenaPresentationPreference("invalid")).toBe("standard");
    expect(parseArenaPresentationPreference("focus")).toBe("focus");
    expect(arenaFocusPresentationActive("focus", "compact-portrait", "trade", 568)).toBe(true);
    expect(arenaFocusPresentationActive("standard", "compact-portrait", "trade", 568)).toBe(false);
    expect(arenaFocusPresentationActive("focus", "compact-portrait", "trade", 844)).toBe(false);
    expect(arenaFocusPresentationActive("focus", "wide-portrait", "trade", 616)).toBe(false);
    expect(arenaFocusPresentationActive("focus", "compact-portrait", "settings", 568)).toBe(false);
    const css = fs.readFileSync("app/scalp-arena/arena-responsive.css", "utf8");
    expect(css).toMatch(/orientation:\s*portrait\) and \(max-height:\s*660px\)/);
    expect(css).toMatch(/data-presentation="compact-portrait"\]\[data-presentation-preference="focus"\]\[data-page="trade"\].*arena-v2-watchlist/s);
    expect(css).toMatch(/data-presentation="compact-portrait"\]\[data-presentation-preference="focus"\]\[data-page="trade"\].*arena-v2-mobile-nav/s);
  });

  it.each(["long", "short"] as const)("restores %s ambient from the selected open position without an execution cue", (side) => {
    const session = createArenaSession({ ownerUserId: "ambient-test", mode: "virtual", now, practice: newPracticeContext("virtual", "free_manual") });
    const symbol = session.selectedSymbol;
    tickArena(session, now, buildFixtureMarkets(side, session.symbols, now), null);
    expect(enterArena(session, { side, actionId: "ambient-entry", now }).ok).toBe(true);
    const render = (effects = effectsForLevel("rich"), reduceMotion = false) => renderToStaticMarkup(<ArenaV2TradeView
      view={viewArena(session, now)} grade={null} busy={false} message={null} cue={null} displayNow={now}
      onAct={() => undefined} onEnd={() => undefined} onOpenSessions={() => undefined} onOpenSettings={() => undefined}
      fixturesEnabled={false} effects={effects} reduceMotion={reduceMotion} claimChartEvent={() => false}
    />);
    expect(render()).toContain(`data-testid="arena-position-ambient" data-level="rich" data-side="${side}"`);
    expect(render()).not.toContain("data-event-id=");
    expect(render(effectsForLevel("rich"), true)).toContain(`data-level="minimal" data-side="${side}"`);
    expect(render({ ...effectsForLevel("rich"), chart: false })).not.toContain('data-testid="arena-position-ambient"');
    session.selectedSymbol = session.symbols.find((entry) => entry !== symbol)!;
    expect(render()).toContain('data-testid="arena-position-ambient" data-level="rich" data-side="flat"');
    session.selectedSymbol = symbol;
    expect(closeArena(session, { all: true, actionId: "ambient-close", now }).ok).toBe(true);
    expect(render()).toContain('data-testid="arena-position-ambient" data-level="rich" data-side="flat"');
  });

  it("keeps ambient intensity gated by the independent chart and motion preferences", () => {
    for (const level of ["off", "minimal", "normal", "rich"] as const) {
      expect(arenaAmbientLevel(effectsForLevel(level), false)).toBe(level);
      expect(arenaAmbientLevel(effectsForLevel(level), true)).toBe(level === "off" ? "off" : "minimal");
    }
    expect(arenaAmbientLevel({ ...effectsForLevel("rich"), motion: false }, false)).toBe("minimal");
    expect(arenaAmbientLevel({ ...effectsForLevel("minimal"), chart: false }, false)).toBe("off");
  });

  it("exposes bounded Paper latency assumptions and clearly labeled cancellable pending orders", () => {
    const session = createArenaSession({ ownerUserId: "paper-latency-ui", mode: "live_paper", now, practice: newPracticeContext("live_paper", "free_manual") });
    session.paperExecutionLatencyMs = 750;
    session.pendingPaperOrders = [{
      id: "paper-pending-1", actionId: "paper-entry-1", action: "entry", symbol: "BTCUSDT", orderSide: "buy",
      requestedAt: now, modeledExecutionAt: now + 750, modeledLatencyMs: 750, requestMidpoint: 50_000,
      requestedQuantity: 0.01, maxMarketAgeMs: 2_000, positionId: null, positionSide: "long", closeReason: null,
      fillNote: "수동 진입", entrySettings: null,
    }];
    const settings = renderToStaticMarkup(<ArenaTradeSettings session={viewArena(session, now).session} openToken={0} onConfigure={() => undefined} />);
    expect(settings).toContain('name="paperExecutionLatencyMs"');
    expect(settings).toContain("시뮬레이션 가정");
    expect(settings).toContain("실제 거래소 지연 측정값이 아닙니다");
    const markup = renderToStaticMarkup(<ArenaV2TradeView view={viewArena(session, now)} grade={null} busy={false} message={null} cue={null} displayNow={now}
      onAct={() => undefined} onEnd={() => undefined} onOpenSessions={() => undefined} onOpenSettings={() => undefined}
      fixturesEnabled={false} effects={effectsForLevel("normal")} reduceMotion={false} claimChartEvent={() => false} />);
    expect(markup).toContain('data-testid="arena-pending-paper-orders"');
    expect(markup).toContain("750ms 가정");
    expect(markup).toContain('aria-label="BTCUSDT 대기 Paper 주문 취소"');
    expect(markup).toContain('data-testid="arena-paper-liquidation-estimate"');
    expect(markup).toContain("신선한 공개 Mark Price");
    expect(markup).not.toContain("모의 강제청산은 아직 계산·실행되지 않습니다");
  });

  it("waits for an explicit user action before an Arena session is started", () => {
    const markup = renderToStaticMarkup(<ArenaV2App />);
    expect(markup).toContain('data-testid="arena-v2-start"');
    expect(markup).toContain("Paper Trading 시작");
    expect(markup).toContain('data-testid="arena-paper-mode"');
    expect(markup).toContain('data-testid="arena-live-mode"');
    expect(markup).toContain("Live Trading · 실계좌 확인 및 별도 승인");
    expect(markup).toContain("모의매매 · 조건 기반 매매");
    expect(markup).toContain("바이낸스 실제 시세 · 모의 자금");
    expect(markup).not.toContain("가상 세션 시작");
    expect(markup).not.toContain('data-testid="arena-v2-ready"');
    expect(markup).not.toMatch(/\b(?:V1|V2)\b|클래식/);
    expect(markup).toContain('href="/scalp-arena"');
  });

  it("keeps legacy-session management reachable while normal sessions default to Binance Paper", () => {
    const url = setArenaModeInUrl(new URL("http://localhost/scalp-arena"), "virtual");
    expect(url.searchParams.get("market")).toBe("virtual");
    expect(url.searchParams.get("lab")).toBeNull();
    setArenaModeInUrl(url, "live_paper");
    expect(url.searchParams.get("market")).toBe("live_paper");
    const app = fs.readFileSync("components/rextora/scalpArenaV2/ArenaV2App.tsx", "utf8");
    expect(app).toContain("setArenaModeInUrl(new URL(window.location.href), next)");
    expect(app).toContain('get("market") === "virtual" ? "virtual" : "live_paper"');
    expect(app).toContain('mode === "virtual" && !internalLabMode');
  });

  it("keeps persisted Live exchange accounting visibly separate from the Paper journal", () => {
    const session = createArenaSession({ ownerUserId: "journal-live-scope", mode: "live_paper", now, practice: newPracticeContext("live_paper", "free_manual") });
    const markup = renderToStaticMarkup(<ArenaV2SecondaryViews page="journal" view={viewArena(session, now)} now={now} grade={null} history={[]} cue={null}
      onAct={() => undefined} onEnd={() => undefined} onStart={() => undefined} onOpenSettings={() => undefined} onRefreshHistory={() => undefined} />);
    expect(markup).toContain('data-testid="arena-live-accounting-journal"');
    expect(markup).toContain("Live 거래소 회계 · Paper 장부와 분리");
  });

  it("labels the observed signal as a score rather than a win or return probability", () => {
    const session = createArenaSession({ ownerUserId: "v2-test", mode: "virtual", now });
    const view = viewArena(session, now);
    const markup = renderToStaticMarkup(<ArenaV2RadialHUD view={view} />);
    expect(markup).toContain("시장 관측 점수 · 수익 확률 아님");
    expect(markup).toContain("지표 점수 확인 불가");
    expect(markup).not.toMatch(/승률\s*[0-9]|수익 확률\s*[0-9]|적중률\s*[0-9]/);
  });

  it("keeps a compact authoritative observation instrument and both side conditions in the mobile tree", () => {
    const session = createArenaSession({ ownerUserId: "step31-mobile-gauge", mode: "virtual", now, practice: newPracticeContext("virtual", "free_manual") });
    tickArena(session, now, buildFixtureMarkets("long", session.symbols, now), null);
    const view = viewArena(session, now);
    const quote = view.session.quotes[view.session.selectedSymbol];
    const markup = renderToStaticMarkup(<ArenaV2RadialHUD view={view} quote={quote} />);
    expect(markup).toContain('data-testid="arena-v2-horizontal-gauge"');
    expect(markup).toContain(`data-score="${quote.score}"`);
    expect(markup).toContain('data-testid="arena-v2-mobile-score-marker"');
    expect(markup).toContain('data-testid="arena-v2-side-conditions"');
    expect(markup).toContain('data-side="long"');
    expect(markup).toContain('data-side="short"');
    expect(markup).toContain("조건 충족");
    expect(markup).toContain("미충족");
    expect(markup).toContain("미확인");
    expect(markup).toContain('data-testid="arena-v2-signal-components"');
    expect(markup).toContain("호가 잔량 불균형");
    expect(markup).toContain("최근 체결 방향");
    expect(markup).toContain("VWAP 관계");
    expect(markup).toContain("수익률 변동성");
    expect(markup).toContain("예상 움직임 · 왕복 비용");
    expect(markup).not.toMatch(/승률\s*[0-9]|수익 확률\s*[0-9]|적중률\s*[0-9]/);
  });

  it("shows the mobile position, actual quantity when supplied, and conservative protection status", () => {
    const session = createArenaSession({ ownerUserId: "step31-mobile-position", mode: "virtual", now, practice: newPracticeContext("virtual", "free_manual") });
    tickArena(session, now, buildFixtureMarkets("long", session.symbols, now), null);
    expect(enterArena(session, { side: "long", actionId: "mobile-position", now }).ok).toBe(true);
    const view = viewArena(session, now);
    const markup = renderToStaticMarkup(<ArenaV2TradeView view={view} grade={null} busy={false} message={null} cue={null} displayNow={now}
      onAct={() => undefined} onEnd={() => undefined} onOpenSessions={() => undefined} onOpenSettings={() => undefined}
      fixturesEnabled={false} effects={effectsForLevel("normal")} reduceMotion={false} claimChartEvent={() => false} />);
    expect(markup).toContain('data-testid="arena-v2-mobile-position-summary"');
    expect(markup).not.toContain("수량 정보 없음");
    expect(markup).toContain("BTCUSDT");
    expect(markup).toMatch(/수량<\/small><b>[0-9.,]+ BTC<\/b>/);
    expect(markup).toContain("미실현");
    expect(markup).toContain("세션 보호 기준 설정");
    expect(markup).toContain("진입가");
    expect(markup).toContain("익절 기준");
    expect(markup).toContain("손절 기준");
  });

  it("keeps per-position unrealized PnL available in expandable details only when positions are multiple", () => {
    const session = createArenaSession({ ownerUserId: "step32-multi-position-pnl", mode: "virtual", now, practice: newPracticeContext("virtual", "free_manual") });
    tickArena(session, now, buildFixtureMarkets("long", session.symbols, now), null);
    expect(enterArena(session, { side: "long", actionId: "multi-position-pnl-entry", now }).ok).toBe(true);
    const view = viewArena(session, now);
    const render = (candidate: typeof view) => renderToStaticMarkup(<ArenaV2TradeView view={candidate} grade={null} busy={false} message={null} cue={null} displayNow={now}
      onAct={() => undefined} onEnd={() => undefined} onOpenSessions={() => undefined} onOpenSettings={() => undefined}
      fixturesEnabled={false} effects={effectsForLevel("normal")} reduceMotion={false} claimChartEvent={() => false} />);
    expect(render(view)).not.toContain('data-testid="arena-v2-position-specific-pnl"');
    const multiPositionView = { ...view, openPositions: [...view.openPositions, { ...view.openPositions[0]!, id: "second-position", symbol: "ETHUSDT", unrealized: -12.5 }] };
    const markup = render(multiPositionView);
    expect(markup).toContain('data-testid="arena-v2-position-specific-pnl"');
    expect(markup).toContain("포지션 미실현 손익");
    expect(markup).toContain(Math.abs(view.openPositions[0]!.unrealized).toFixed(2));
    expect(markup).not.toContain("12.50");
  });

  it("keeps mobile gate totals and source-backed component details expandable", () => {
    const hud = fs.readFileSync("components/rextora/scalpArenaV2/ArenaV2RadialHUD.tsx", "utf8");
    const css = fs.readFileSync("app/scalp-arena/arena-responsive.css", "utf8");
    expect(hud).toContain("keyChecks.filter((item) => item.state === \"충족\")");
    expect(hud).toContain("keyChecks.filter((item) => item.state === \"미충족\")");
    expect(hud).toContain("keyChecks.filter((item) => item.state === \"확인 불가\")");
    expect(hud).toContain("quote.direction === side");
    expect(hud).toContain("score >= JUDGMENT_LONG_THRESHOLD");
    expect(hud).toContain("score <= JUDGMENT_SHORT_THRESHOLD");
    expect(css).toContain('data-presentation="compact-portrait"');
    expect(css).toContain('data-presentation="wide-portrait"');
    expect(css).toContain('data-presentation="wide-landscape"');
    expect(css).toContain(".v2-gate-disclosure>summary");
    expect(css).toContain(".v2-mobile-position-summary");
    expect(css).toContain("grid-template-columns: repeat(5,minmax(0,1fr))");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain(".v2-mobile-gate-counts");
    expect(css).toContain(".v2-primary-blocker");
  });

  it("uses independent visible long/short ambient cycles and bounded marker geometry", () => {
    const chart = fs.readFileSync("components/rextora/scalpArena/ArenaChart.tsx", "utf8");
    const css = fs.readFileSync("app/scalp-arena-v2/arena-v2-polish.css", "utf8");
    const responsiveCss = fs.readFileSync("app/scalp-arena/arena-responsive.css", "utf8");
    expect(chart).toContain('className="arena-ambient-flow" data-direction="long"');
    expect(chart).toContain('className="arena-ambient-flow" data-direction="short"');
    expect(chart).toContain("arena-trade-marker-leader");
    expect(css).toContain("arena-holding-drift 6.2s");
    expect(css).toContain("arena-holding-second-drift 4.8s");
    expect(css).toContain("arena-holding-wave 5.6s");
    expect(css).toContain("--ambient-strength: 22%");
    expect(css).toContain("--ambient-strength: 34%");
    expect(css).toContain("opacity: .84; }");
    expect(css).toContain("pointer-events: none");
    expect(css).toContain("max-width: 18px; max-height: 18px");
    expect(css).toContain("width: var(--arena-marker-size, 14px)");
    expect(responsiveCss).toContain("width: 10px; height: 10px; border: 1px solid #fff; border-radius: 50%");
    expect(responsiveCss).not.toContain("width: 12px; height: 20px");
    expect(css).not.toContain("width: 24px; height: 24px");
    expect(css).toContain(".arena-trade-marker::after { content: none !important; }");
    expect(css).toContain("prefers-reduced-motion: reduce");
  });

  it("explains blocked entry using current session conditions", () => {
    const session = createArenaSession({ ownerUserId: "v2-test", mode: "virtual", now });
    const view = viewArena(session, now);
    expect(arenaV2EntryBlockReason(view, "long", false)).toContain("시세");
    session.risk.entriesPaused = true;
    expect(arenaV2EntryBlockReason(viewArena(session, now), "short", false)).toBe("신규 진입이 일시 중지되어 있습니다.");
    expect(arenaV2EntryBlockReason(view, "long", true)).toBe("요청을 처리하고 있습니다.");
  });

  it("shows the actual mobile restriction for a wait direction instead of implying eligibility", () => {
    const session = createArenaSession({ ownerUserId: "v2-test", mode: "virtual", now });
    tickArena(session, now, null, null);
    const quote = session.quotes[session.selectedSymbol]!;
    quote.direction = "wait";
    quote.reasonsMissing = ["체결 방향이 어느 쪽으로도 기울지 않았습니다."];
    const markup = renderToStaticMarkup(<ArenaV2TradeControls view={viewArena(session, now)} busy={false} onAct={() => undefined} />);
    expect(markup).toContain("체결 방향이 어느 쪽으로도 기울지 않았습니다.");
    expect(markup).toContain('id="arena-reason-long"');
    expect(markup).not.toContain("진입 가능");
  });

  it("shows immediate pending feedback without presenting it as a confirmed fill", () => {
    const session = createArenaSession({ ownerUserId: "v2-pending-test", mode: "virtual", now });
    tickArena(session, now, null, null);
    const markup = renderToStaticMarkup(<ArenaV2TradeControls view={viewArena(session, now)} busy pendingAction="long" onAct={() => undefined} />);
    expect(markup).toContain('data-action="long" data-pending="true" aria-busy="true"');
    expect(markup).toContain('aria-label="롱 진입 요청 처리 중"');
    expect(markup).toContain("체결 확인 중");
    expect(markup).not.toContain("체결 완료");
    const app = fs.readFileSync("components/rextora/scalpArenaV2/ArenaV2App.tsx", "utf8");
    expect(app).toContain("setPendingAction(pending)");
    expect(app).toContain("json.data.result?.ok ? json.data.result.positionId");
  });

  it("formats quote, candle, journal, and session timestamps in Seoul time while retaining UTC instants", () => {
    const instant = Date.UTC(2026, 0, 2, 3, 4, 5);
    expect(arenaClockTime(instant)).toBe("12:04:05");
    expect(arenaDateTime(instant)).toContain("12:04:05 KST");
    expect(arenaChartTickTime(instant / 1000)).toBe("12:04");
    expect(arenaIsoTime(instant)).toBe("2026-01-02T03:04:05.000Z");
  });

  it("uses the existing V1 net-unrealized-over-margin presentation for position return", () => {
    expect(arenaV2MarginReturnPct({ margin: 125, unrealized: 2.5 })).toBe(2);
    expect(arenaV2MarginReturnPct({ margin: 0, unrealized: 2.5 })).toBeNull();
    expect(arenaV2MarginReturnPct({ margin: 125, unrealized: Number.NaN })).toBeNull();
  });

  it("normalizes rounded negative zero for display without changing nonzero score precision", () => {
    expect(formatArenaV2Score(-0.0004)).toBe("0.000");
    expect(formatArenaV2Score(0.0004)).toBe("0.000");
    expect(formatArenaV2Score(-0.0006)).toBe("-0.001");
    expect(formatArenaV2Score(0.4567)).toBe("0.457");
    expect(formatArenaV2Score(null)).toBe("—");
    const source = fs.readFileSync("components/rextora/scalpArenaV2/ArenaV2RadialHUD.tsx", "utf8");
    expect(source).toContain("data-score-raw={score}");
    expect(source).toContain("format={formatArenaV2Score}");
    expect(arenaTweenNumber(100, 200, 0)).toBe(100);
    expect(arenaTweenNumber(100, 200, 0.5)).toBe(150);
    expect(arenaTweenNumber(100, 200, 1)).toBe(200);
    expect(arenaTweenNumber(100, 200, 5)).toBe(200);
    const animated = renderToStaticMarkup(<ArenaAnimatedNumber value={123.456} format={(value) => value.toFixed(2)} />);
    expect(animated).toContain('aria-label="123.46"');
    expect(animated).toContain('data-authoritative-value="123.456"');
  });

  it("preserves the existing eight-symbol watchlist cap and protects symbols with open positions", () => {
    expect(normalizeArenaV2Symbol(" link-usdt ")).toBe("LINKUSDT");
    const markup = renderToStaticMarkup(<ArenaV2SymbolManager
      open
      symbols={["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "LINKUSDT", "DOGEUSDT", "ADAUSDT"]}
      lockedSymbols={["BTCUSDT"]}
      maxSymbols={8}
      busy={false}
      onClose={() => undefined}
      onAdd={async () => true}
      onRemove={async () => true}
    />);
    expect(markup).toContain("8 / 8 종목");
    expect(markup).toMatch(/aria-label="BTCUSDT 감시 종목 제거" title="열린 포지션의 종목은 제거할 수 없습니다\." disabled=""/);
    expect(markup).toContain('aria-label="ETHUSDT 감시 종목 제거"');
    expect(markup).toContain("열린 포지션의 종목은 제거할 수 없습니다.");
  });

  it("keeps the classic chart's established default theme while allowing a separate V2 theme", () => {
    expect(ARENA_CHART_THEME_DEFAULT).toMatchObject({
      background: "#0B1320",
      textColor: "#A3ADC4",
      gridColor: "rgba(43, 53, 75, 0.9)",
      upColor: "#35D4AC",
      downColor: "#F47791",
    });
    const source = fs.readFileSync("components/rextora/scalpArenaV2/ArenaV2TradeView.tsx", "utf8");
    expect(source).toContain("theme={V2_CHART_THEME}");
    expect(source).toContain("background: \"#080F18\"");
  });

  it("keeps disabled entry reasons available to assistive technology", () => {
    const session = createArenaSession({ ownerUserId: "v2-test", mode: "virtual", now });
    const markup = renderToStaticMarkup(<ArenaV2TradeControls view={viewArena(session, now)} busy onAct={() => undefined} />);
    expect(markup).toContain('aria-describedby="arena-reason-long"');
    expect(markup).toContain('id="arena-reason-long"');
    expect(markup).toContain("요청을 처리하고 있습니다.");
    expect(markup).not.toContain("<em>요청을 처리하고 있습니다.</em>");
    expect(markup).toContain('id="arena-reason-long" class="v2-visually-hidden">요청을 처리하고 있습니다.');
    expect(markup).toContain('aria-busy="true"');
  });

  it("keeps the protection display tied to actual prices, thresholds, and explicit lifecycle states", () => {
    const source = fs.readFileSync("components/rextora/scalpArenaV2/ArenaV2TradeView.tsx", "utf8");
    expect(source).toContain('data-state={status}');
    expect(source).toContain('status: "waiting" | "active" | "triggered" | "unavailable"');
    expect(source).toContain("position.initialSlPrice");
    expect(source).toContain("position.slPrice");
    expect(source).toContain("lastClosed.exitPrice");
    expect(fs.readFileSync("components/rextora/scalpArena/arenaEffects.ts", "utf8")).toContain('"breakevenExit"');
    expect(fs.readFileSync("components/rextora/scalpArena/arenaEffects.ts", "utf8")).toContain('"trailExit"');
    expect(source).not.toContain('data-cue={cue?.type === "protect" ? "protect" : ""}');
  });

  it("uses the approved interface only on the canonical path with the existing authenticated shell", () => {
    const shell = fs.readFileSync("components/rextora/shell/AuthenticatedShell.tsx", "utf8");
    const navigation = fs.readFileSync("components/rextora/shell/navigationModel.ts", "utf8");
    const page = fs.readFileSync("app/scalp-arena/page.tsx", "utf8");
    const legacy = fs.readFileSync("app/scalp-arena-v2/route.ts", "utf8");
    const css = fs.readFileSync("app/scalp-arena-v2/arena-v2.css", "utf8");
    expect(shell).toContain('pathname === "/scalp-arena-v2"');
    expect(navigation).not.toContain("scalp-arena-v2");
    expect(navigation).toContain('href: "/scalp-arena"');
    expect(page).toContain("ArenaV2App");
    expect(legacy).toContain("resolveRequestUser(request)");
    expect(legacy).toContain("status: signedIn ? 308 : 307");
    expect(legacy).not.toContain("ArenaV2App");
    expect(css).toContain("prefers-reduced-motion:reduce");
    expect(css).toContain(".v2-chart-canvas{height:268px;min-height:268px");
    expect(css).toContain(".arena-v2-mobile-nav");
  });

  it("keeps the V1 analytics clock supplied by the existing polling boundary", () => {
    const session = createArenaSession({ ownerUserId: "v2-test", mode: "virtual", now });
    const view = viewArena(session, now);
    const markup = renderToStaticMarkup(<ArenaAnalyticsView
      view={view}
      now={now + 15_000}
      onEnd={() => undefined}
      onHistory={() => undefined}
      history={[]}
    />);
    expect(markup).toContain("경과 15초");
    const source = fs.readFileSync("components/rextora/scalpArena/ArenaAnalyticsView.tsx", "utf8");
    expect(source).toContain("Math.max(0, now - session.startedAt)");
    expect(source).not.toContain("Date.now()");
  });

  it("keeps the lab controls behind both the server fixture capability and explicit lab query", () => {
    const source = fs.readFileSync("components/rextora/scalpArenaV2/ArenaV2App.tsx", "utf8");
    expect(source).toContain('fixturesEnabled && mode === "virtual" && internalLabMode');
    expect(source).toContain('params.get("lab") === "1"');
    expect(source).toContain('arenaIsolationId(params.get("isolation"))');
  });

  it("synchronizes session and saved-default references without resetting the draft while typing", () => {
    const source = fs.readFileSync("components/rextora/scalpArena/ArenaTradeSettings.tsx", "utf8");
    expect(source).toMatch(/useEffect\(\(\) => \{\s*sessionRef\.current = session;\s*if \(initialConfiguration\) initialRef\.current = initialConfiguration;\s*\}, \[initialConfiguration, session\]\);/);
    expect(source).not.toContain("sessionRef.current = session;\n  const [draft");
    expect(source).toContain("setDraft(current ? fromSession(current) : fromConfiguration(initialRef.current))");
    expect(source).not.toContain("setDraft(fromSession(session))");
  });

  it("separates market observation, judgment eligibility, and execution availability while keeping every gate expandable", () => {
    const session = createArenaSession({ ownerUserId: "v2-test", mode: "virtual", now });
    const markup = renderToStaticMarkup(<ArenaV2RadialHUD view={viewArena(session, now)} />);
    expect(markup).toContain("판정 자격");
    expect(markup).toContain("모의 실행");
    expect(markup).toContain("먼저 확인");
    expect(markup).toContain('<details class="v2-gate-disclosure"');
    expect(markup).toContain("충족 3 · 미충족 0 · 미확인 5");
    expect(markup).toContain("조건과 시장 입력 상세 보기");
    expect(markup).not.toContain("세부 보기</summary>");
    expect(markup).toContain('data-side="long"');
    expect(markup).toContain('aria-label="롱 · 시세 확인 필요 · 진입 차단"');
    expect(markup).toContain('data-execution="blocked"');
    expect(markup.match(/class="v2-gate-list"/g)).toHaveLength(1);
    expect(markup).toContain("검증된 승률이나 수익 추천이 아닙니다");
  });

  it("keeps the judgment marker clamped to the score range without changing the judgment source", () => {
    const source = fs.readFileSync("components/rextora/scalpArenaV2/ArenaV2RadialHUD.tsx", "utf8");
    expect(source).toContain("Math.max(-1, Math.min(1, value))");
    expect(source).toContain("data-score-bounded={Math.max(-1, Math.min(1, score ?? 0))}");
    expect(source).toContain("JUDGMENT_LONG_THRESHOLD");
    expect(source).toContain("JUDGMENT_SHORT_THRESHOLD");
    const judgment = fs.readFileSync("src/lib/rextora/scalpArena/judgment.ts", "utf8");
    expect(judgment).toContain("adjusted >= 0.45");
    expect(judgment).toContain("adjusted <= -0.45");
  });

  it("keeps immediate close and skip available in the mobile action dock and exposes the existing ended-session start path", () => {
    const session = createArenaSession({ ownerUserId: "v2-test", mode: "virtual", now });
    const controls = renderToStaticMarkup(<ArenaV2TradeControls view={viewArena(session, now)} busy={false} onAct={() => undefined} />);
    const trade = fs.readFileSync("components/rextora/scalpArenaV2/ArenaV2TradeView.tsx", "utf8");
    expect(controls).toContain('data-action="skip"');
    expect(controls.match(/data-action="close"/g)).toHaveLength(1);
    expect(controls).toMatch(/data-action="close" disabled=""/);
    expect(controls).toContain("열린 포지션 없음");
    expect(trade).toContain('session.status === "ended" ? onAct({ action: "start" }) : onEnd()');
    expect(trade).toContain("session.status === \"ended\" ? \"새 세션 시작\"");
  });

  it("exposes five selectable event-time intervals and clearly labels sub-minute warm-up", () => {
    const session = createArenaSession({ ownerUserId: "v2-timeframe-test", mode: "virtual", now });
    tickArena(session, now, null, null);
    const markup = renderToStaticMarkup(<ArenaV2TradeView
      view={viewArena(session, now)} grade={null} busy={false} message={null} cue={null} displayNow={now}
      onAct={() => undefined} onEnd={() => undefined} onOpenSessions={() => undefined} onOpenSettings={() => undefined}
      fixturesEnabled={false} effects={{ level: "off", sound: false, haptic: false, motion: false, numbers: false, opportunity: false, result: false, screen: false, chart: false, particles: false, volume: .4 }}
      reduceMotion={true} claimChartEvent={() => false}
    />);
    expect(markup).toContain('aria-label="차트 캔들 간격"');
    expect(markup).toContain('<option value="1000">1초</option>');
    expect(markup).toContain('<option value="5000" selected="">5초</option>');
    expect(markup).toContain('<option value="15000">15초</option>');
    expect(markup).toContain('<option value="30000">30초</option>');
    expect(markup).toContain('<option value="60000">1분</option>');
    expect(markup).toContain("실제 체결 캔들 워밍업 · 0/5");
    expect(markup).toContain("이 이력은 Paper 세션과 분리되어 유지되며, 빈 구간은 생성하지 않습니다.");
    expect(fs.readFileSync("components/rextora/scalpArenaV2/ArenaV2TradeView.tsx", "utf8")).toContain("chartCandles.length < 5");
    expect(markup).toContain("차트 데이터 준비 중");
  });

  it("keeps session actions explicit, context-labeled, and at least 56px for reachable controls", () => {
    const trade = fs.readFileSync("components/rextora/scalpArenaV2/ArenaV2TradeView.tsx", "utf8");
    const responsive = fs.readFileSync("app/scalp-arena/arena-responsive.css", "utf8");
    const secondary = fs.readFileSync("components/rextora/scalpArenaV2/ArenaV2SecondaryViews.tsx", "utf8");
    const polish = fs.readFileSync("app/scalp-arena-v2/arena-v2-polish.css", "utf8");
    expect(trade).toContain("세션 종료");
    expect(trade).toContain("결과 보기");
    expect(trade).toContain("새 세션 시작");
    expect(responsive).toContain(".v2-end-session");
    expect(responsive).toContain("min-height: 56px");
    expect(responsive).toContain(".arena-v2-root .v2-primary-actions .v2-action { min-height: 56px");
    expect(responsive).toContain(".arena-v2-root .v2-opportunity-skip { min-height: 56px");
    expect(polish).toContain(".arena-v2-root .v2-end-session { min-height: 56px");
    expect(polish).toContain(".arena-v2-root .v2-session-controls .v2-end-session {");
    expect(polish).toContain("border: 1px solid rgba(233,195,126,.38)");
    expect(polish).toContain(".arena-v2-root .v2-session-controls .v2-end-session:focus-visible");
    expect(secondary).toContain("<summary>결과 보기</summary>");
  });

  it("keeps authoritative protection prices outside the plot and removes floating out-of-range boxes", () => {
    const session = createArenaSession({ ownerUserId: "v2-protection-strip", mode: "virtual", now, symbols: ["BTCUSDT"], practice: newPracticeContext("virtual") });
    tickArena(session, now, buildFixtureMarkets("long", ["BTCUSDT"], now), null);
    expect(enterArena(session, { side: "long", actionId: "protection-strip-entry", now }).ok).toBe(true);
    const position = session.positions[0]!;
    position.breakevenArmed = true;
    position.slPrice = position.entryPrice;
    const markup = renderToStaticMarkup(<ArenaV2TradeView
      view={viewArena(session, now)} grade={null} busy={false} message={null} cue={null} displayNow={now}
      onAct={() => undefined} onEnd={() => undefined} onOpenSessions={() => undefined} onOpenSettings={() => undefined}
      fixturesEnabled={false} effects={{ level: "off", sound: false, haptic: false, motion: false, numbers: false, opportunity: false, result: false, screen: false, chart: false, particles: false, volume: .4 }}
      reduceMotion claimChartEvent={() => false}
    />);
    const chart = fs.readFileSync("components/rextora/scalpArena/ArenaChart.tsx", "utf8");
    const trade = fs.readFileSync("components/rextora/scalpArenaV2/ArenaV2TradeView.tsx", "utf8");
    const polish = fs.readFileSync("app/scalp-arena-v2/arena-v2-polish.css", "utf8");
    expect(markup).toContain('data-testid="arena-protection-price-strip"');
    expect(markup).toContain('data-testid="arena-protection-price-take-profit"');
    expect(markup).toContain('data-testid="arena-protection-price-entry"');
    expect(markup).toContain('data-testid="arena-protection-price-executable"');
    expect(markup).toContain("본전 보호가");
    expect(markup).toContain('data-testid="arena-protection-chip-breakeven"');
    expect(chart).not.toContain("arena-chart-offscreen");
    expect(polish).not.toContain(".arena-chart-offscreen");
    expect(trade.indexOf("className=\"v2-chart-canvas\"")).toBeLessThan(trade.indexOf("<ProtectionPriceStrip"));
  });

  it("keeps event rendering separate from execution and does not recreate the chart on interval changes", () => {
    const chart = fs.readFileSync("components/rextora/scalpArena/ArenaChart.tsx", "utf8");
    const trade = fs.readFileSync("components/rextora/scalpArenaV2/ArenaV2TradeView.tsx", "utf8");
    const supervisor = fs.readFileSync("src/lib/rextora/scalpArena/supervisor.ts", "utf8");
    expect(trade).toContain("requestAnimationFrame");
    expect(trade).toContain("new EventSource(`/api/rextora/scalp-arena/stream?");
    expect(trade).toContain("accumulator.snapshot(intervalRef.current)");
    expect(chart).toContain("chart.timeScale().applyOptions({ secondsVisible: interval < 60_000 });");
    expect(chart).toContain("}, [interval, ready, rows.length]);");
    expect(chart).toContain("}, [theme]);");
    expect(supervisor).toContain("ARENA_SYNTHETIC_EVENT_INTERVAL_MS");
    expect(supervisor).toContain("now - state.lastMaintenanceAt < 1000");
  });
});
