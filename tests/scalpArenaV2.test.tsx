import fs from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ARENA_CHART_THEME_DEFAULT } from "../components/rextora/scalpArena/ArenaChart";
import { arenaChartTickTime, arenaClockTime, arenaDateTime, arenaIsoTime } from "../components/rextora/scalpArena/arenaDisplay";
import { ArenaAnalyticsView } from "../components/rextora/scalpArena/ArenaAnalyticsView";
import { ArenaV2App } from "../components/rextora/scalpArenaV2/ArenaV2App";
import { ArenaV2RadialHUD } from "../components/rextora/scalpArenaV2/ArenaV2RadialHUD";
import { ArenaV2MobileActions } from "../components/rextora/scalpArenaV2/ArenaV2TradeControls";
import { ArenaV2SymbolManager, normalizeArenaV2Symbol } from "../components/rextora/scalpArenaV2/ArenaV2SymbolManager";
import { arenaV2EntryBlockReason, arenaV2MarginReturnPct, formatArenaV2Score } from "../components/rextora/scalpArenaV2/arenaV2Presentation";
import { createArenaSession, tickArena, viewArena } from "../src/lib/rextora/scalpArena/sessionEngine";

describe("Scalp Arena V2 presentation boundaries", () => {
  const now = 1_800_000_000_000;

  it("waits for an explicit user action before an Arena session is started", () => {
    const markup = renderToStaticMarkup(<ArenaV2App />);
    expect(markup).toContain('data-testid="arena-v2-start"');
    expect(markup).toContain("가상 세션 시작");
    expect(markup).not.toContain('data-testid="arena-v2-ready"');
    expect(markup).not.toMatch(/\b(?:V1|V2)\b|클래식/);
    expect(markup).toContain('href="/scalp-arena"');
  });

  it("labels the observed signal as a score rather than a win or return probability", () => {
    const session = createArenaSession({ ownerUserId: "v2-test", mode: "virtual", now });
    const view = viewArena(session, now);
    const markup = renderToStaticMarkup(<ArenaV2RadialHUD view={view} />);
    expect(markup).toContain("시장 관측 점수 · 수익 확률 아님");
    expect(markup).toContain("지표 점수 확인 불가");
    expect(markup).not.toMatch(/승률\s*[0-9]|수익 확률\s*[0-9]|적중률\s*[0-9]/);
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
    const markup = renderToStaticMarkup(<ArenaV2MobileActions view={viewArena(session, now)} busy={false} onAct={() => undefined} />);
    expect(markup).toContain("관망 · 체결 방향이 어느 쪽으로도 기울지 않았습니다.");
    expect(markup).toContain("비활성화 사유: 체결 방향이 어느 쪽으로도 기울지 않았습니다.");
    expect(markup).not.toContain("진입 가능");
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
    expect(source).toContain("formatArenaV2Score(score)");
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
    const source = fs.readFileSync("components/rextora/scalpArenaV2/ArenaV2TradeControls.tsx", "utf8");
    expect(source).toContain('aria-describedby={reason ? `v2-reason-${side}` : undefined}');
    expect(source).toContain("비활성화 사유:");
    expect(source).toContain('data-testid="arena-v2-actions" aria-busy={busy}');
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
    expect(source).toContain('fixturesEnabled && mode === "virtual" && typeof window !== "undefined"');
    expect(source).toContain('.get("lab") === "1"');
  });

  it("synchronizes live V1 trade settings through an effect without changing the draft while typing", () => {
    const source = fs.readFileSync("components/rextora/scalpArena/ArenaTradeSettings.tsx", "utf8");
    expect(source).toContain("useEffect(() => {\n    sessionRef.current = session;\n  }, [session]);");
    expect(source).not.toContain("sessionRef.current = session;\n  const [draft");
    expect(source).toContain("setDraft(fromSession(sessionRef.current))");
  });

  it("separates market observation, judgment eligibility, and execution availability while keeping every gate expandable", () => {
    const session = createArenaSession({ ownerUserId: "v2-test", mode: "virtual", now });
    const markup = renderToStaticMarkup(<ArenaV2RadialHUD view={viewArena(session, now)} />);
    expect(markup).toContain("판정 자격");
    expect(markup).toContain("모의 실행");
    expect(markup).toContain("먼저 확인");
    expect(markup).toContain('<details class="v2-gate-disclosure"');
    expect(markup).toContain("세부 조건 8개 보기");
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
    const controls = fs.readFileSync("components/rextora/scalpArenaV2/ArenaV2TradeControls.tsx", "utf8");
    const trade = fs.readFileSync("components/rextora/scalpArenaV2/ArenaV2TradeView.tsx", "utf8");
    expect(controls).toContain('className="v2-sticky-action is-skip"');
    expect(controls).toContain('className="v2-sticky-action is-close"');
    expect(trade).toContain('session.status === "ended" ? onAct({ action: "start" }) : onEnd()');
    expect(trade).toContain("session.status === \"ended\" ? \"새 모의 세션 시작\"");
  });
});
