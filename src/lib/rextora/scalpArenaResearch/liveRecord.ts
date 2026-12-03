import { arenaBootstrappedCandles, readArenaLiveMarkets, retainResearchMarketFeed, subscribeArenaRawMarket } from "../scalpArena/marketHub";
import type { CandleBar } from "../scalpArena/types";
import { createIntegrityCursor } from "./integrity";
import { eventFromWire, RESEARCH_SCHEMA_VERSION, type ResearchEvent } from "./events";
import { liveDir } from "./paths";
import { createBoundedWriter } from "./writer";

export const LIVE_SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"] as const;
export const LIVE_MAX_BYTES = 100 * 1024 * 1024;
export const LIVE_DURATION_MS = 120_000;

export interface LiveSampleSummary {
  sampleId: string;
  path: string;
  symbols: string[];
  durationMs: number;
  events: number;
  bytes: number;
  dropped: number;
  duplicates: number;
  gaps: number;
  maxQueue: number;
  eventsPerSecond: number | null;
  bytesPerSecond: number | null;
  meanExchangeAgeMs: number | null;
  meanIngestDelayMs: number | null;
  integrity: ReturnType<ReturnType<typeof createIntegrityCursor>["summary"]>;
  estimatedDailyBytes: number | null;
  estimateLabelKo: string;
  error: string | null;
}

export async function recordLiveSample(input: {
  root: string;
  symbols?: string[];
  durationMs?: number;
  maxBytes?: number;
  now?: number;
}): Promise<LiveSampleSummary> {
  const symbols = input.symbols ?? [...LIVE_SYMBOLS];
  const durationMs = input.durationMs ?? LIVE_DURATION_MS;
  const maxBytes = input.maxBytes ?? LIVE_MAX_BYTES;
  const sampleId = new Date(input.now ?? Date.now()).toISOString().replace(/[:.]/g, "-");
  const filePath = `${liveDir(input.root, sampleId)}/events.jsonl`;
  const writer = createBoundedWriter(filePath, maxBytes);
  const cursor = createIntegrityCursor();
  let sequence = 0;
  let ageSum = 0;
  let ageCount = 0;
  const started = Date.now();
  const releaseFeed = retainResearchMarketFeed(symbols);
  const unsubscribe = subscribeArenaRawMarket((raw, receivedAt) => {
    sequence += 1;
    const event = eventFromWire({
      raw,
      dataset: "live-public",
      receivedTimestamp: receivedAt,
      ingestSequence: sequence,
    });
    for (const extra of cursor.observe(event)) {
      if (!event.issues.includes(extra)) event.issues.push(extra);
    }
    if (event.exchangeTimestamp != null && event.timestampUnit === "ms") {
      ageSum += Math.max(0, receivedAt - event.exchangeTimestamp);
      ageCount += 1;
    }
    writer.enqueue(JSON.stringify(event));
  });
  let feedError: string | null = null;
  try {
    const live = await readArenaLiveMarkets(symbols, { claimProduction: false });
    for (const market of arenaBootstrappedCandles(symbols)) {
      for (const event of candleSeedEvents(market.symbol, market.candles, Date.now(), () => {
        sequence += 1;
        return sequence;
      })) {
        cursor.observe(event);
        writer.enqueue(JSON.stringify(event));
      }
    }
    if (live.error && live.markets.length === 0) feedError = live.error;
    const remain = durationMs - (Date.now() - started);
    if (remain > 0) await new Promise((resolve) => setTimeout(resolve, remain));
  } finally {
    unsubscribe();
    releaseFeed();
  }
  const stats = await writer.shutdown();
  const elapsed = Date.now() - started;
  const integrity = cursor.summary();
  const eventsPerSecond = elapsed > 0 ? stats.written / (elapsed / 1000) : null;
  const bytesPerSecond = elapsed > 0 ? stats.bytes / (elapsed / 1000) : null;
  return {
    sampleId,
    path: filePath,
    symbols,
    durationMs: elapsed,
    events: stats.written,
    bytes: stats.bytes,
    dropped: stats.dropped,
    duplicates: integrity.duplicateTrades,
    gaps: integrity.connectionGaps + integrity.staleGaps,
    maxQueue: stats.maxQueue,
    eventsPerSecond,
    bytesPerSecond,
    meanExchangeAgeMs: ageCount ? ageSum / ageCount : null,
    meanIngestDelayMs: ageCount ? ageSum / ageCount : null,
    integrity,
    estimatedDailyBytes: bytesPerSecond == null ? null : bytesPerSecond * 86_400,
    estimateLabelKo: "120초 표본으로 하루 용량을 곱한 추정입니다. 실제 하루 용량이 아닙니다.",
    error: stats.written > 0 ? null : feedError,
  };
}

function candleSeedEvents(symbol: string, candles: CandleBar[], receivedAt: number, nextSequence: () => number): ResearchEvent[] {
  return candles.filter((candle) => candle.time <= receivedAt).map((candle) => ({
    schemaVersion: RESEARCH_SCHEMA_VERSION,
    dataset: "live-public" as const,
    symbol,
    stream: "rest-kline",
    exchangeTimestamp: candle.time,
    timestampUnit: "ms" as const,
    receivedTimestamp: receivedAt,
    ingestSequence: nextSequence(),
    exchangeUpdateId: null,
    tradeId: null,
    rawPayload: JSON.stringify({
      note: "parsed-rest-candle",
      candle,
    }),
    issues: ["not-wire-raw"],
  }));
}
