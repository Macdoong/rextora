import type { ArenaSession, CandleBar } from "@/src/lib/rextora/scalpArena/types";
import { accountNet } from "@/src/lib/rextora/scalpArena/journal";
import type { ArenaCue } from "./arenaEffects";

export type ArenaChartRow = readonly [time: number, bar: CandleBar];
export type ArenaChartSeriesRow = { time: number; bar?: CandleBar };

export type ArenaPaneSize = { width: number; height: number };

export const ARENA_WARMUP_FIT_CANDLE_LIMIT = 12;

/** Fit the actual available bars while the sub-minute chart is warming up. */
export function arenaShouldFitWarmup(candleCount: number, userScaled: boolean): boolean {
  return Number.isInteger(candleCount) && candleCount > 0 && candleCount < ARENA_WARMUP_FIT_CANDLE_LIMIT && !userScaled;
}

/** Merge a market-hub history snapshot with only the post-subscription live delta. */
export function arenaMergeCandleHistory(history: readonly CandleBar[], live: readonly CandleBar[], maxCandles = 600): CandleBar[] {
  const byTime = new Map(history.map((bar) => [bar.time, { ...bar }]));
  for (const delta of live) {
    const prior = byTime.get(delta.time);
    byTime.set(delta.time, prior ? {
      time: delta.time,
      open: prior.open,
      high: Math.max(prior.high, delta.high),
      low: Math.min(prior.low, delta.low),
      close: delta.close,
      volume: prior.volume + delta.volume,
      takerBuy: prior.takerBuy + delta.takerBuy,
    } : { ...delta });
  }
  return [...byTime.values()].sort((left, right) => left.time - right.time).slice(-Math.max(1, maxCandles));
}

/** Lightweight Charts may not expose pane dimensions until its first layout pass. */
export function arenaSafePaneSize(
  readPaneSize: () => ArenaPaneSize | undefined,
  hostWidth: number,
  hostHeight: number,
): ArenaPaneSize | null {
  if (!Number.isFinite(hostWidth) || !Number.isFinite(hostHeight) || hostWidth <= 0 || hostHeight <= 0) return null;
  try {
    const size = readPaneSize();
    return size && Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0
      ? size
      : null;
  } catch {
    return null;
  }
}

export function arenaChartRows(candles: CandleBar[]): ArenaChartRow[] {
  const map = new Map<number, CandleBar>();
  for (const bar of candles) {
    const time = Math.floor(bar.time / 1000);
    if (time > 0 && Number.isFinite(bar.close)) map.set(time, bar);
  }
  return [...map.entries()].sort((a, b) => a[0] - b[0]);
}

/** Adds only timestamp-only whitespace at empty buckets; it never synthesizes OHLCV. */
export function arenaChartRowsWithBreaks(rows: readonly ArenaChartRow[], intervalMs: number): ArenaChartSeriesRow[] {
  const seconds = intervalMs / 1000;
  if (!Number.isFinite(seconds) || seconds <= 0) return rows.map(([time, bar]) => ({ time, bar }));
  const result: ArenaChartSeriesRow[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const [time, bar] = rows[i]!;
    const previous = rows[i - 1]?.[0];
    if (previous != null && time - previous > seconds) {
      // One empty time point makes the break visible without expanding huge outages.
      result.push({ time: previous + seconds });
    }
    result.push({ time, bar });
  }
  return result;
}

function sameRow(a: ArenaChartRow, b: ArenaChartRow) {
  const x = a[1], y = b[1];
  return a[0] === b[0] && x.open === y.open && x.high === y.high && x.low === y.low && x.close === y.close && x.volume === y.volume;
}

/** Native tail updates retain the viewport. Corrections and window changes use an exact replacement. */
export function arenaChartPatch(before: readonly ArenaChartRow[], after: readonly ArenaChartRow[]) {
  if (!before.length || after.length < before.length) return { type: "replace" as const, rows: after };
  const tail = before.length - 1;
  for (let i = 0; i < tail; i++) if (!sameRow(before[i]!, after[i]!)) return { type: "replace" as const, rows: after };
  if (before[tail]![0] !== after[tail]![0]) return { type: "replace" as const, rows: after };
  const changedTail = !sameRow(before[tail]!, after[tail]!);
  return { type: "tail" as const, rows: after.slice(tail + (changedTail ? 0 : 1)) };
}

export type ArenaChartEvent = { key: string; symbol: string; time: number; price: number; kind: "long" | "short" | "close" | "takeProfit" | "stop" | "breakeven" | "breakevenExit" | "trail" | "trailExit" | "trailUpdate" | "timeExit"; tradeId?: string; realizedNetPnl?: number; closeLabel?: string; region?: readonly number[] };
export type ArenaVisualCue = { type: ArenaCue | "trailUpdate"; point?: ArenaChartEvent };

export type ArenaTradeMarkerKind = "entry-long" | "entry-short" | "exit-manual" | "exit-take-profit" | "exit-stop-loss" | "exit-breakeven" | "exit-trailing" | "exit-time";
export type ArenaTradeMarker = { key: string; time: number; price: number; kind: ArenaTradeMarkerKind; label: string; realizedNetPnl?: number };

export function arenaTradeMarkerLabel(kind: ArenaTradeMarkerKind): string {
  switch (kind) {
    case "entry-long": return "롱 진입";
    case "entry-short": return "숏 진입";
    case "exit-manual": return "수동 청산";
    case "exit-take-profit": return "익절 청산";
    case "exit-stop-loss": return "손절 청산";
    case "exit-breakeven": return "본전 보호 청산";
    case "exit-trailing": return "추적 보호 청산";
    case "exit-time": return "보유 시간 종료";
  }
}

export function arenaPersistentTradeMarkers(session: Pick<ArenaSession, "closed" | "positions">, symbol: string): ArenaTradeMarker[] {
  const markers: ArenaTradeMarker[] = [];
  const entryMarker = (id: string, side: "long" | "short", time: number, price: number) => {
    const kind = side === "long" ? "entry-long" : "entry-short";
    markers.push({ key: `${id}:${kind}`, time, price, kind, label: arenaTradeMarkerLabel(kind) });
  };
  for (const trade of session.closed) {
    if (trade.symbol !== symbol) continue;
    entryMarker(trade.id, trade.side, trade.openedAt, trade.entryPrice);
    const kind: ArenaTradeMarkerKind = trade.reason === "take_profit" ? "exit-take-profit"
      : trade.reason === "stop_loss" ? "exit-stop-loss"
        : trade.reason === "breakeven" ? "exit-breakeven"
          : trade.reason === "trail" ? "exit-trailing"
            : trade.reason === "max_hold" ? "exit-time" : "exit-manual";
    markers.push({ key: `${trade.id}:${kind}`, time: trade.closedAt, price: trade.exitPrice, kind, label: arenaTradeMarkerLabel(kind), realizedNetPnl: accountNet(trade) });
  }
  for (const position of session.positions) {
    if (position.symbol === symbol) entryMarker(position.id, position.side, position.openedAt, position.entryPrice);
  }
  return markers.sort((left, right) => left.time - right.time || left.key.localeCompare(right.key));
}

export type ArenaMarkerPoint = { key: string; x: number; y: number; time: number; price: number; kind: ArenaTradeMarkerKind; label: string; realizedNetPnl?: number };
export type ArenaPlacedMarker = ArenaMarkerPoint & { offsetY: number };

/** Shared marker sizing keeps the plotted glyph and collision spacing in lockstep. */
export function arenaTradeMarkerSize(paneWidth: number, barSpacing: number): number {
  const safeWidth = Number.isFinite(paneWidth) && paneWidth > 0 ? paneWidth : 0;
  const safeSpacing = Number.isFinite(barSpacing) && barSpacing >= 0 ? barSpacing : 0;
  const densityAdjusted = 14 + Math.max(0, safeWidth - 360) / 160 + Math.max(0, safeSpacing - 4) / 12;
  return Math.round(Math.max(14, Math.min(18, densityAdjusted)));
}

/** Deterministic small offsets prevent markers at one execution point from stacking. */
export function arenaPlaceTradeMarkers(points: readonly ArenaMarkerPoint[], minDistance = 15, paneHeight = Infinity): ArenaPlacedMarker[] {
  const placed: ArenaPlacedMarker[] = [];
  const offsets = [0, -1, 1, -2, 2, -3, 3, -4, 4].map((step) => step * minDistance);
  for (const point of points) {
    const overlaps = placed.filter((item) => Math.abs(item.x - point.x) < minDistance);
    const offsetY = offsets.find((candidate) => point.y + candidate >= minDistance / 2
      && point.y + candidate <= paneHeight - minDistance / 2
      && !overlaps.some((item) => Math.abs(item.y + item.offsetY - (point.y + candidate)) < minDistance));
    if (offsetY === undefined) continue; // Dense clusters remain available in the journal.
    placed.push({ ...point, offsetY });
  }
  return placed;
}

export function arenaEventDurationMs(kind: ArenaChartEvent["kind"]): number {
  if (kind === "long" || kind === "short") return 700;
  if (kind === "takeProfit") return 620;
  if (kind === "stop") return 580;
  if (kind === "close" || kind === "breakevenExit" || kind === "trailExit" || kind === "timeExit") return 740;
  if (kind === "breakeven" || kind === "trail") return 480;
  return 360;
}

export function arenaVisualChanges(before: ArenaSession | undefined, after: ArenaSession): ArenaVisualCue[] {
  if (!before || before.id !== after.id || before.mode !== after.mode || before.revision >= after.revision) return [];
  const positions = new Map(before.positions.map((p) => [p.id, p]));
  const closed = new Set(before.closed.map((p) => `${p.id}:${p.closedAt}`));
  const events: ArenaVisualCue[] = [];
  const add = (type: ArenaVisualCue["type"], kind: ArenaChartEvent["kind"], id: string, symbol: string, time: number, price: number, details: Pick<ArenaChartEvent, "tradeId" | "realizedNetPnl" | "closeLabel" | "region"> = {}) => {
    if (Number.isFinite(time) && Number.isFinite(price)) events.push({ type, point: { key: `${after.id}:${id}:${kind}:${time}:${price}`, symbol, time, price, kind, ...details } });
  };
  for (const p of after.positions) {
    if (!positions.has(p.id)) add(p.side, p.side, p.id, p.symbol, p.openedAt, p.entryPrice, { region: [p.entryPrice, p.tpPrice, p.slPrice] });
  }
  for (const c of after.closed) {
    if (closed.has(`${c.id}:${c.closedAt}`)) continue;
    const type = c.reason === "take_profit" ? "takeProfit" : c.reason === "manual" || c.reason === "close_all" ? "close" : c.reason === "breakeven" ? "breakevenExit" : c.reason === "trail" ? "trailExit" : "stop";
    const old = positions.get(c.id);
    const closeLabel = c.reason === "close_all" ? "일괄 청산" : arenaTradeMarkerLabel(type === "takeProfit" ? "exit-take-profit" : type === "breakevenExit" ? "exit-breakeven" : type === "trailExit" ? "exit-trailing" : c.reason === "max_hold" ? "exit-time" : type === "stop" ? "exit-stop-loss" : "exit-manual");
    add(type, c.reason === "max_hold" ? "timeExit" : type, c.id, c.symbol, c.closedAt, c.exitPrice, { tradeId: c.id, realizedNetPnl: accountNet(c), closeLabel, region: old && [old.entryPrice, old.tpPrice, old.slPrice] });
  }
  for (const p of after.positions) {
    const old = positions.get(p.id);
    if (!old) continue;
    const time = after.markets[p.symbol]?.receivedAt ?? after.quotes[p.symbol]?.updatedAt;
    if (time == null) continue;
    if (!old.breakevenArmed && p.breakevenArmed) add("breakeven", "breakeven", p.id, p.symbol, time, p.entryPrice);
    if (!old.trailActivationArmed && p.trailActivationArmed) add("trail", "trail", p.id, p.symbol, time, p.slPrice);
    else if (p.trailArmed && p.slPrice !== old.slPrice) add("trailUpdate", "trailUpdate", p.id, p.symbol, time, p.slPrice);
  }
  if (before.status !== "ended" && after.status === "ended") events.push({ type: "end" });
  return events;
}
