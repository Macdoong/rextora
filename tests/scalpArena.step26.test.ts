import { expect, it } from "vitest";
import { arenaChartPatch, arenaChartRows, arenaChartRowsWithBreaks, arenaEventDurationMs, arenaPersistentTradeMarkers, arenaPlaceTradeMarkers, arenaSafePaneSize, arenaVisualChanges } from "../components/rextora/scalpArena/arenaChartPresentation";
import { arenaVisualAnchor, arenaVisibleBandSpan } from "../components/rextora/scalpArena/arenaChartMaterial";
import { arenaOutOfRangeDirection, protectionChartLines } from "../components/rextora/scalpArena/arenaChartLevels";
import { ArenaCandleAccumulator } from "../src/lib/rextora/scalpArena/arenaCandleAggregation";
import { buildFixtureMarkets } from "../src/lib/rextora/scalpArena/fixtures";
import { accountNet } from "../src/lib/rextora/scalpArena/journal";
import { newPracticeContext } from "../src/lib/rextora/scalpArena/practice";
import { closeArena, createArenaSession, enterArena, tickArena } from "../src/lib/rextora/scalpArena/sessionEngine";
import type { ArenaSession, CandleBar } from "../src/lib/rextora/scalpArena/types";

const now = Date.UTC(2026, 11, 3);
const btc = "BTCUSDT";
const bar = (time: number, close: number): CandleBar => ({ time, open: 100.03501, high: 102.123456, low: 99.000011, close, volume: 42.99981, takerBuy: 20 });

it("preserves exact candles and volume, updates only the forming tail and appends exact native rows", () => {
  const a = bar(now, 100.00512), b = bar(now + 60_000, 101.66314), live = { ...b, close: 100.92831, volume: 57.213 };
  const c = bar(now + 120_000, 100.321);
  const before = arenaChartRows([b, a]), after = arenaChartRows([a, live, c]);
  expect(before).toEqual([[now / 1000, a], [(now + 60_000) / 1000, b]]);
  expect(arenaChartPatch(before, after)).toEqual({ type: "tail", rows: after.slice(1) });
  expect(arenaChartPatch(after, arenaChartRows([a, live, c]))).toEqual({ type: "tail", rows: [] });
  expect(arenaChartPatch(before, arenaChartRows([a, b, c])).rows).toEqual([[(now + 120_000) / 1000, c]]);
});

it("does not throw or place chart overlays before Lightweight Charts has a valid pane", () => {
  expect(arenaSafePaneSize(() => { throw new Error("pane not ready"); }, 320, 240)).toBeNull();
  expect(arenaSafePaneSize(() => undefined, 320, 240)).toBeNull();
  expect(arenaSafePaneSize(() => ({ width: 0, height: 240 }), 320, 240)).toBeNull();
  expect(arenaSafePaneSize(() => ({ width: 320, height: 240 }), 0, 240)).toBeNull();
  expect(arenaSafePaneSize(() => ({ width: 300, height: 220 }), 320, 240)).toEqual({ width: 300, height: 220 });
});

it("applies historical corrections and rolling windows as exact replacements, without smearing time or prices", () => {
  const a = bar(now, 100), b = bar(now + 60_000, 101), corrected = { ...a, close: 99.5 };
  const before = arenaChartRows([a, b]);
  const after = arenaChartRows([a, corrected, b]);
  expect(arenaChartPatch(before, after)).toEqual({ type: "replace", rows: after });
  expect(after[0]?.[1]).toBe(corrected);
  expect(arenaChartPatch(before, arenaChartRows([b])).type).toBe("replace");
  expect(arenaVisualAnchor(after, { time: now + 59_999 })).toBe(now / 1000);
  expect(arenaVisualAnchor(after, { time: now + 60_500 }, 1_000)).toBe((now + 60_000) / 1000);
  expect(arenaVisualAnchor(after, { time: now - 1 })).toBeUndefined();
  expect(arenaVisualAnchor(after, { time: now + 120_000 })).toBeUndefined();
  expect(arenaVisibleBandSpan(50, 100, 300)).toEqual({ top: 50, bottom: 100 });
  expect(arenaVisibleBandSpan(-20, 100, 300)).toBeNull();
  expect(arenaVisibleBandSpan(320, 100, 300)).toBeNull();
});

function sessionFor(side: "long" | "short"): [ArenaSession, ArenaSession] {
  const s = createArenaSession({ ownerUserId: "step26-fixture", mode: "virtual", now, symbols: [btc], practice: newPracticeContext("virtual") });
  tickArena(s, now, buildFixtureMarkets("long", [btc], now), null);
  const before = structuredClone(s);
  expect(enterArena(s, { side, actionId: side, now }).ok).toBe(true);
  s.revision++;
  return [before, s];
}

it.each(["long", "short"] as const)("uses the confirmed %s fill and never treats replay or restoration as a new event", (side) => {
  const [before, nowOpen] = sessionFor(side);
  expect(arenaVisualChanges(before, nowOpen)).toMatchObject([{ type: side, point: { kind: side, symbol: btc, time: now, price: nowOpen.positions[0]!.entryPrice } }]);
  expect(arenaVisualChanges(undefined, nowOpen)).toEqual([]);
  expect(arenaVisualChanges(nowOpen, structuredClone(nowOpen))).toEqual([]);
  expect(arenaVisualChanges(nowOpen, before)).toEqual([]);
  expect(arenaVisualChanges(before, { ...nowOpen, id: "other" })).toEqual([]);
});

it.each(["manual", "take_profit", "stop_loss", "breakeven", "trail", "max_hold"] as const)("anchors %s to the confirmed exit price", (reason) => {
  const [, s] = sessionFor("long");
  const before = structuredClone(s);
  expect(closeArena(s, { actionId: "close", now: now + 1, all: true }).ok).toBe(true);
  s.closed[0]!.reason = reason;
  s.revision++;
  const expected = { manual: "close", take_profit: "takeProfit", stop_loss: "stop", breakeven: "breakevenExit", trail: "trailExit", max_hold: "timeExit" } as const;
  expect(arenaVisualChanges(before, s)).toMatchObject([{ point: { kind: expected[reason], price: s.closed[0]!.exitPrice, time: s.closed[0]!.closedAt, tradeId: s.closed[0]!.id, realizedNetPnl: accountNet(s.closed[0]!) } }]);
});

it("separates break-even activation and trailing activation/update, and places native protection lines on exact levels", () => {
  const [, s] = sessionFor("long");
  const p = s.positions[0]!;
  const before = structuredClone(s);
  p.breakevenArmed = true; p.slPrice = p.entryPrice; s.revision++;
  expect(arenaVisualChanges(before, s)).toMatchObject([{ point: { kind: "breakeven", price: p.entryPrice } }]);
  const breakeven = structuredClone(s);
  p.trailActivationArmed = true; p.trailArmed = true; p.slPrice = 100.10129; s.revision++;
  expect(arenaVisualChanges(breakeven, s)).toMatchObject([{ point: { kind: "trail", price: p.slPrice } }]);
  const trailing = structuredClone(s);
  p.slPrice = 100.204671; s.revision++;
  expect(arenaVisualChanges(trailing, s)).toMatchObject([{ point: { kind: "trailUpdate", price: p.slPrice } }]);
  expect(protectionChartLines(p).map((level) => level.price)).toEqual([p.entryPrice, p.tpPrice, p.slPrice]);
  expect(protectionChartLines({ ...p, mark: 100.123456 }).find((level) => level.label === "청산 기준")?.price).toBe(100.123456);
});

it("distinguishes sequence loss from empty trade buckets without inventing OHLCV", () => {
  const accumulator = new ArenaCandleAccumulator();
  const event = (id: string, sequence: number, time: number, price: number) => ({
    id, sequence, symbol: btc, eventTime: time, receivedAt: time, price, quantity: 1,
    aggressor: "buy" as const, source: "binance-public" as const, generation: "market-1",
  });
  accumulator.add(event("trade-100", 100, now, 100));
  accumulator.add(event("trade-103", 103, now + 10_000, 101));
  expect(accumulator.diagnostics(5_000)).toMatchObject({ sequenceGaps: 2, emptyBuckets: 1, state: "incomplete" });
  accumulator.add(event("trade-102-late", 102, now + 9_500, 100.5));
  expect(accumulator.diagnostics(5_000)).toMatchObject({ sequenceGaps: 1, emptyBuckets: 0, state: "incomplete" });
  expect(accumulator.snapshot(5_000)).toHaveLength(3);
  expect(accumulator.snapshot(5_000).every((bar) => Number.isFinite(bar.close) && bar.volume === 1)).toBe(true);

  accumulator.reset();
  accumulator.add(event("trade-200", 200, now, 100));
  accumulator.add(event("trade-201", 201, now + 10_000, 101));
  expect(accumulator.diagnostics(5_000)).toMatchObject({ sequenceGaps: 0, emptyBuckets: 1, state: "no-trades" });
  expect(accumulator.snapshot(5_000)).toHaveLength(2);
});

it("inserts timestamp-only whitespace for visible data breaks, never synthetic candle or volume rows", () => {
  const rows = arenaChartRows([bar(now, 100), bar(now + 15_000, 101)]);
  const data = arenaChartRowsWithBreaks(rows, 5_000);
  expect(data).toEqual([
    { time: now / 1000, bar: rows[0]![1] },
    { time: (now + 5_000) / 1000 },
    { time: (now + 15_000) / 1000, bar: rows[1]![1] },
  ]);
  expect(data.filter((item) => item.bar)).toHaveLength(rows.length);
  expect(data.filter((item) => !item.bar)).toHaveLength(1);
});

it("places refined persistent trade markers on authoritative entry and exit values with distinct close reasons", () => {
  const [, open] = sessionFor("short");
  const position = open.positions[0]!;
  const openMarkers = arenaPersistentTradeMarkers({ closed: [], positions: open.positions }, btc);
  expect(openMarkers).toEqual([expect.objectContaining({
    key: `${position.id}:entry-short`, kind: "entry-short", time: position.openedAt, price: position.entryPrice, label: "숏 진입",
  })]);

  const [, closedSession] = sessionFor("long");
  closeArena(closedSession, { actionId: "close-marker", now: now + 1, all: true });
  const trade = structuredClone(closedSession.closed[0]!);
  const expected = {
    manual: "exit-manual", take_profit: "exit-take-profit", stop_loss: "exit-stop-loss",
    breakeven: "exit-breakeven", trail: "exit-trailing", max_hold: "exit-time", close_all: "exit-manual",
  } as const;
  for (const [reason, kind] of Object.entries(expected) as Array<[keyof typeof expected, typeof expected[keyof typeof expected]]>) {
    const markers = arenaPersistentTradeMarkers({ closed: [{ ...trade, reason }], positions: [] }, btc);
    expect(markers[1]).toMatchObject({ key: `${trade.id}:${kind}`, kind, time: trade.closedAt, price: trade.exitPrice, realizedNetPnl: accountNet(trade) });
  }
  // Current sessionEngine trades include entryFee inside netPnl (post-ff57f067), so accountNet must not double-deduct it.
  expect(accountNet(trade)).toBe(trade.netPnl);
  expect(arenaPersistentTradeMarkers({ closed: [trade], positions: [] }, btc)[1]?.realizedNetPnl).toBe(trade.netPnl);
  // Legacy pre-ff57f067 trades stored netPnl = gross - exitFee - funding (excluding entryFee), so accountNet deducts entryFee once.
  const legacyTrade = { ...trade, netPnl: Math.round((trade.grossPnl - trade.exitFee - trade.funding) * 1e8) / 1e8 };
  expect(accountNet(legacyTrade)).toBe(Math.round((legacyTrade.netPnl - legacyTrade.entryFee) * 1e8) / 1e8);
});

it("keeps overlapping execution markers legible and gives effects bounded event-specific durations", () => {
  const points = [
    { key: "a", x: 30, y: 60, time: now, price: 100, kind: "entry-long" as const, label: "롱 진입" },
    { key: "b", x: 30, y: 60, time: now, price: 100, kind: "exit-stop-loss" as const, label: "손절 청산" },
  ];
  const placed = arenaPlaceTradeMarkers(points);
  expect(placed.map((item) => item.offsetY)).toEqual([0, -15]);
  const firstMarkerY = (placed[0]?.y ?? 0) + (placed[0]?.offsetY ?? 0);
  const secondMarkerY = (placed[1]?.y ?? 0) + (placed[1]?.offsetY ?? 0);
  expect(Math.abs(secondMarkerY - firstMarkerY)).toBeGreaterThanOrEqual(15);
  expect(arenaEventDurationMs("long")).toBeGreaterThanOrEqual(350);
  expect(arenaEventDurationMs("long")).toBeLessThanOrEqual(700);
  expect(arenaEventDurationMs("trailUpdate")).toBeLessThan(arenaEventDurationMs("takeProfit"));
  expect(arenaOutOfRangeDirection(-1, 200)).toBe("up");
  expect(arenaOutOfRangeDirection(200, 200)).toBe("down");
  expect(arenaOutOfRangeDirection(80, 200)).toBeNull();
  expect(arenaOutOfRangeDirection(null, 200)).toBeNull();
});
