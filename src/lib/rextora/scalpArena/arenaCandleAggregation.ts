import type { CandleBar } from "./types";

export const ARENA_CHART_INTERVALS = [1_000, 5_000, 15_000, 30_000, 60_000] as const;
export type ArenaChartInterval = typeof ARENA_CHART_INTERVALS[number];

export const ARENA_CHART_INTERVAL_LABELS: Record<ArenaChartInterval, string> = {
  1_000: "1초",
  5_000: "5초",
  15_000: "15초",
  30_000: "30초",
  60_000: "1분",
};

export type ArenaTradeEvent = {
  id: string;
  sequence?: number;
  symbol: string;
  eventTime: number;
  receivedAt: number;
  price: number;
  quantity: number;
  aggressor: "buy" | "sell";
  source: "virtual" | "binance-public";
  generation: string;
};

export interface ArenaCandleDiagnostics {
  /** Missing aggregate-trade sequence IDs observed inside the current feed generation. */
  sequenceGaps: number;
  /** Explicit unresolved sequence intervals; aggregate ID gaps do not prove lost fills. */
  sequenceGapRanges: Array<{ from: number; to: number }>;
  /** Empty event-time buckets between observed candles; no candle is synthesized. */
  emptyBuckets: number;
  /** True when the caller observed a reconnect or generation change. */
  interrupted: boolean;
  state: "continuous" | "no-trades" | "incomplete";
}

export function arenaCandleContinuityMessage(diagnostics: ArenaCandleDiagnostics): string | null {
  if (diagnostics.state !== "incomplete") return null;
  const ranges = diagnostics.sequenceGapRanges.map(({ from, to }) => from === to ? `${from}` : `${from}–${to}`).join(", ");
  const gapLabel = diagnostics.sequenceGaps > 0
    ? `aggTrade ID ${ranges || "불연속"} (${diagnostics.sequenceGaps} ID)`
    : "aggTrade ID 범위 미확인";
  if (diagnostics.interrupted && diagnostics.sequenceGaps > 0) {
    return `체결 피드 재연결 감지 · ${gapLabel} · 복구 여부 미확정`;
  }
  if (diagnostics.interrupted) return "체결 피드 재연결 감지 · 데이터 연속성 확인 중";
  return `${gapLabel} 불연속 관측 · 실제 체결 누락 여부 미확정`;
}

type TimedTrade = ArenaTradeEvent;

type Bucket = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuy: number;
  firstEventTime: number;
  lastEventTime: number;
  firstKey: string;
  lastKey: string;
  firstSequence: number | null;
  lastSequence: number | null;
};

const keyOf = (event: TimedTrade) => event.id;

function compareEventOrder(
  a: { eventTime: number; sequence?: number | null; id: string },
  b: { eventTime: number; sequence?: number | null; id: string },
): number {
  if (a.eventTime !== b.eventTime) return a.eventTime - b.eventTime;
  if (Number.isFinite(a.sequence) && Number.isFinite(b.sequence) && a.sequence !== b.sequence) return a.sequence! - b.sequence!;
  return a.id.localeCompare(b.id);
}

/**
 * Bounded event-time candle accumulator. Duplicate IDs are ignored; late events
 * update the matching bucket and are ordered by (exchange event time, event ID).
 * Empty buckets are intentionally omitted: no price or volume is fabricated.
 */
export class ArenaCandleAccumulator {
  private readonly buckets = new Map<ArenaChartInterval, Map<number, Bucket>>();
  private readonly seen = new Set<string>();
  private readonly seenOrder: string[] = [];
  private readonly eventTimes: number[] = [];
  private readonly maxCandles: number;
  private readonly maxSeen: number;
  private readonly allowGenerationContinuity: boolean;
  private prunedThrough = Number.NEGATIVE_INFINITY;
  private generation: string | null = null;
  private symbol: string | null = null;
  private highestSequence: number | null = null;
  private sequenceGaps = 0;
  private readonly missingSequences = new Set<number>();

  constructor(options: { maxCandles?: number; maxSeen?: number; allowGenerationContinuity?: boolean } = {}) {
    this.maxCandles = Math.max(30, options.maxCandles ?? 600);
    this.maxSeen = Math.max(this.maxCandles, options.maxSeen ?? 20_000);
    this.allowGenerationContinuity = options.allowGenerationContinuity ?? false;
    for (const interval of ARENA_CHART_INTERVALS) this.buckets.set(interval, new Map());
  }

  add(event: ArenaTradeEvent): boolean {
    if (!event.id || !event.symbol || !Number.isFinite(event.eventTime) || !Number.isFinite(event.price) || !(event.price > 0)
      || !(event.quantity >= 0) || !Number.isFinite(event.quantity)) return false;
    if (this.symbol && (event.symbol !== this.symbol || (!this.allowGenerationContinuity && event.generation !== this.generation))) this.reset();
    this.symbol = event.symbol;
    this.generation = event.generation;
    const key = keyOf(event);
    if (this.seen.has(key)) return false;
    if (event.eventTime < this.prunedThrough) return false;
    if (Number.isSafeInteger(event.sequence) && event.sequence! > 0) {
      if (this.highestSequence != null && event.sequence! > this.highestSequence + 1) {
        const gapStart = this.highestSequence + 1;
        const gapEnd = event.sequence! - 1;
        this.sequenceGaps += gapEnd - gapStart + 1;
        for (let missing = Math.max(gapStart, gapEnd - this.maxSeen + 1); missing <= gapEnd; missing += 1) this.missingSequences.add(missing);
        while (this.missingSequences.size > this.maxSeen) this.missingSequences.delete(this.missingSequences.values().next().value!);
      } else if (this.highestSequence != null && event.sequence! < this.highestSequence && this.missingSequences.delete(event.sequence!)) {
        this.sequenceGaps = Math.max(0, this.sequenceGaps - 1);
      }
      this.highestSequence = Math.max(this.highestSequence ?? event.sequence!, event.sequence!);
    }
    this.seen.add(key);
    this.seenOrder.push(key);
    let at = this.eventTimes.length;
    while (at > 0 && this.eventTimes[at - 1]! > event.eventTime) at -= 1;
    this.eventTimes.splice(at, 0, event.eventTime);
    if (this.eventTimes.length > this.maxSeen) this.prunedThrough = Math.max(this.prunedThrough, this.eventTimes.shift()!);
    if (this.seenOrder.length > this.maxSeen) this.seen.delete(this.seenOrder.shift()!);

    for (const interval of ARENA_CHART_INTERVALS) {
      const time = Math.floor(event.eventTime / interval) * interval;
      const buckets = this.buckets.get(interval)!;
      const prior = buckets.get(time);
      if (!prior) {
        buckets.set(time, {
          time,
          open: event.price,
          high: event.price,
          low: event.price,
          close: event.price,
          volume: event.quantity,
          takerBuy: event.aggressor === "buy" ? event.quantity : 0,
          firstEventTime: event.eventTime,
          lastEventTime: event.eventTime,
          firstKey: key,
          lastKey: key,
          firstSequence: event.sequence ?? null,
          lastSequence: event.sequence ?? null,
        });
      } else {
        prior.high = Math.max(prior.high, event.price);
        prior.low = Math.min(prior.low, event.price);
        prior.volume += event.quantity;
        if (event.aggressor === "buy") prior.takerBuy += event.quantity;
        if (compareEventOrder(event, { eventTime: prior.firstEventTime, sequence: prior.firstSequence, id: prior.firstKey }) < 0) {
          prior.firstEventTime = event.eventTime;
          prior.firstKey = key;
          prior.firstSequence = event.sequence ?? null;
          prior.open = event.price;
        }
        if (compareEventOrder(event, { eventTime: prior.lastEventTime, sequence: prior.lastSequence, id: prior.lastKey }) > 0) {
          prior.lastEventTime = event.eventTime;
          prior.lastKey = key;
          prior.lastSequence = event.sequence ?? null;
          prior.close = event.price;
        }
      }
      while (buckets.size > this.maxCandles) buckets.delete(Math.min(...buckets.keys()));
    }
    return true;
  }

  snapshot(interval: ArenaChartInterval): CandleBar[] {
    return [...this.buckets.get(interval)!.values()]
      .sort((a, b) => a.time - b.time)
      .map(({ time, open, high, low, close, volume, takerBuy }) => ({ time, open, high, low, close, volume, takerBuy }));
  }

  diagnostics(interval: ArenaChartInterval, interrupted = false): ArenaCandleDiagnostics {
    const times = [...this.buckets.get(interval)!.keys()].sort((a, b) => a - b);
    let emptyBuckets = 0;
    for (let i = 1; i < times.length; i += 1) {
      const delta = times[i]! - times[i - 1]!;
      if (delta > interval) emptyBuckets += Math.max(0, Math.round(delta / interval) - 1);
    }
    const sequenceGaps = this.sequenceGaps;
    const sortedMissing = [...this.missingSequences].sort((a, b) => a - b);
    const sequenceGapRanges: Array<{ from: number; to: number }> = [];
    for (const sequence of sortedMissing) {
      const previous = sequenceGapRanges[sequenceGapRanges.length - 1];
      if (previous && sequence === previous.to + 1) previous.to = sequence;
      else sequenceGapRanges.push({ from: sequence, to: sequence });
    }
    return {
      sequenceGaps,
      sequenceGapRanges,
      emptyBuckets,
      interrupted,
      state: interrupted || sequenceGaps > 0 ? "incomplete" : emptyBuckets > 0 ? "no-trades" : "continuous",
    };
  }

  reset(): void {
    this.seen.clear();
    this.seenOrder.length = 0;
    this.eventTimes.length = 0;
    this.prunedThrough = Number.NEGATIVE_INFINITY;
    this.symbol = null;
    this.generation = null;
    this.highestSequence = null;
    this.sequenceGaps = 0;
    this.missingSequences.clear();
    for (const buckets of this.buckets.values()) buckets.clear();
  }
}

export function arenaIntervalFromValue(value: unknown): ArenaChartInterval {
  const interval = Number(value);
  return (ARENA_CHART_INTERVALS as readonly number[]).includes(interval) ? interval as ArenaChartInterval : 5_000;
}
