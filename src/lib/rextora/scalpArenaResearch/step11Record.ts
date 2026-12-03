import { performance } from "node:perf_hooks";
import { ARENA_ASSUMED_TAKER_FEE } from "../scalpArena/constants";
import {
  arenaBootstrappedCandles,
  readArenaLiveMarkets,
  retainResearchMarketFeed,
  snapshotArenaMarkets,
  subscribeArenaFeedStatus,
  subscribeArenaRawMarket,
} from "../scalpArena/marketHub";
import { judgeSymbol } from "../scalpArena/judgment";
import { diskFreeBytes } from "./historicalImport";
import { createCompressedEventWriter } from "./compressedWriter";
import { eventFromWire, RESEARCH_SCHEMA_VERSION, type ResearchEvent } from "./events";
import { createFreshnessTracker, type FreshnessReport } from "./freshness";
import { createIntegrityCursor, type IntegritySummary } from "./integrity";
import { summarizeDurations, type DurationSummary } from "./latencyStats";
import { indicatorSnapshot, type ReplayDecision } from "./replay";
import type { CandleBar } from "../scalpArena/types";

export const STEP11_MAX_DURATION_MS = 30 * 60 * 1000;
export const STEP11_MAX_STORED_BYTES = 3 * 1024 * 1024 * 1024;
export const STEP11_MIN_FREE_BYTES = 20 * 1024 * 1024 * 1024;
export const STEP11_FINALIZE_RESERVE_BYTES = 32 * 1024 * 1024;
export const STEP11_SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"] as const;

export interface Step11Collection {
  sampleId: string;
  directory: string;
  symbols: string[];
  startedAt: number;
  endedAt: number;
  durationMs: number;
  stopReason: string;
  events: number;
  originalBytes: number;
  storedBytes: number;
  dropped: number;
  duplicates: number;
  invalidEvents: number;
  maxQueue: number;
  files: Array<{ path: string; sha256: string; compressedBytes: number; events: number }>;
  integrity: IntegritySummary;
  freshness: FreshnessReport;
  diskFreeBytesBefore: number | null;
  diskFreeBytesAfter: number | null;
  plannedDevelopmentEnd: number;
  liveDecisions: ReplayDecision[];
  latency: {
    exchangeEventAge: DurationSummary;
    queueInsertion: DurationSummary;
    writerAcceptance: DurationSummary;
    fileWrite: DurationSummary;
    judgment: DurationSummary;
    modeledExecutionMs: number[];
  };
  error: string | null;
}

function candleSeed(symbol: string, candle: CandleBar, receivedAt: number, sequence: number): ResearchEvent {
  return {
    schemaVersion: RESEARCH_SCHEMA_VERSION,
    dataset: "live-public",
    symbol,
    stream: "rest-kline",
    exchangeTimestamp: candle.time,
    timestampUnit: "ms",
    receivedTimestamp: receivedAt,
    ingestSequence: sequence,
    exchangeUpdateId: null,
    tradeId: null,
    rawPayload: JSON.stringify({ note: "parsed-rest-candle", candle }),
    issues: ["not-wire-raw"],
  };
}

export async function recordStep11(input: {
  directory: string;
  symbols?: string[];
  durationMs?: number;
  maxStoredBytes?: number;
  minFreeBytes?: number;
}): Promise<Step11Collection> {
  const symbols = input.symbols ?? [...STEP11_SYMBOLS];
  const durationMs = input.durationMs ?? STEP11_MAX_DURATION_MS;
  const maxStoredBytes = input.maxStoredBytes ?? STEP11_MAX_STORED_BYTES;
  const minFreeBytes = input.minFreeBytes ?? STEP11_MIN_FREE_BYTES;
  const startedAt = Date.now();
  const plannedDevelopmentEnd = startedAt + Math.floor(durationMs * 0.6);
  const sampleId = new Date(startedAt).toISOString().replace(/[:.]/g, "-");
  const diskBefore = diskFreeBytes(input.directory);
  const ages: number[] = [];
  let negativeAges = 0;
  let missingAges = 0;
  const queueDelays: number[] = [];
  const judgmentDelays: number[] = [];
  let missingJudgment = 0;
  const liveDecisions: ReplayDecision[] = [];
  const lastBookReceipt = new Map<string, number>();
  if (diskBefore != null && diskBefore < minFreeBytes) {
    return emptyCollection({
      sampleId,
      directory: input.directory,
      symbols,
      startedAt,
      stopReason: "시작 전에 남은 디스크가 20GiB보다 적습니다.",
      diskBefore,
      plannedDevelopmentEnd,
    });
  }
  const writer = createCompressedEventWriter(input.directory, {
    maxStoredBytes,
    reserveBytes: STEP11_FINALIZE_RESERVE_BYTES,
  });
  const cursor = createIntegrityCursor();
  const freshness = createFreshnessTracker();
  let sequence = 0;
  let stopReason = "30분 한도에 도달";
  const releaseFeed = retainResearchMarketFeed(symbols);
  const unsubscribeStatus = subscribeArenaFeedStatus((status) => {
    sequence += 1;
    const event: ResearchEvent = {
      schemaVersion: RESEARCH_SCHEMA_VERSION,
      dataset: "live-public",
      symbol: null,
      stream: "feed-status",
      exchangeTimestamp: null,
      timestampUnit: null,
      receivedTimestamp: status.at,
      ingestSequence: sequence,
      exchangeUpdateId: null,
      tradeId: null,
      rawPayload: JSON.stringify(status),
      issues: [],
    };
    freshness.observe(event);
    writer.enqueue(JSON.stringify(event), performance.now());
  });
  const unsubscribe = subscribeArenaRawMarket((raw, receivedAt) => {
    const receiptMono = performance.now();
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
    freshness.observe(event);
    if (event.exchangeTimestamp == null || event.timestampUnit !== "ms") missingAges += 1;
    else {
      const age = receivedAt - event.exchangeTimestamp;
      if (age < 0) negativeAges += 1;
      else ages.push(age);
    }
    if (event.stream === "bookTicker" && event.symbol) lastBookReceipt.set(event.symbol, receiptMono);
    const queuedMono = performance.now();
    queueDelays.push(queuedMono - receiptMono);
    writer.enqueue(JSON.stringify(event), receiptMono);
  });
  const judgeTimer = setInterval(() => {
    if (Date.now() >= plannedDevelopmentEnd) return;
    for (const market of snapshotArenaMarkets(symbols, Date.now())) {
      const receipt = lastBookReceipt.get(market.symbol);
      if (receipt == null) {
        missingJudgment += 1;
        continue;
      }
      const judgment = judgeSymbol(market, Date.now(), ARENA_ASSUMED_TAKER_FEE);
      judgmentDelays.push(performance.now() - receipt);
      const indicators = indicatorSnapshot(market);
      liveDecisions.push({
        baseline: "frozen",
        mode: "full-feature",
        decisionTimestamp: Date.now(),
        symbol: market.symbol,
        direction: judgment.direction,
        entryEligible: judgment.direction === "long" || judgment.direction === "short",
        indicators,
        score: judgment.score,
        rejected: judgment.reasonsMissing,
        estimatedCostBps: judgment.costBps,
        freshnessMs: market.eventAgeMs ?? null,
        validated: false,
        bookAvailable: market.bookValid,
      });
    }
  }, 1_000);
  let feedError: string | null = null;
  const watchdog = setInterval(() => {
    const free = diskFreeBytes(input.directory);
    const stats = writer.stats();
    if (free != null && free < minFreeBytes) {
      stopReason = "남은 디스크가 20GiB 아래로 내려갔습니다.";
      writer.requestStop(stopReason);
    } else if (stats.storedBytes + STEP11_FINALIZE_RESERVE_BYTES >= maxStoredBytes) {
      stopReason = "새 연구 데이터 3GiB 한도에 도달했습니다.";
      writer.requestStop(stopReason);
    }
  }, 2_000);
  try {
    const live = await readArenaLiveMarkets(symbols, { claimProduction: false });
    const seededAt = Date.now();
    for (const row of arenaBootstrappedCandles(symbols)) {
      for (const candle of row.candles) {
        if (candle.time > seededAt) continue;
        sequence += 1;
        const event = candleSeed(row.symbol, candle, seededAt, sequence);
        cursor.observe(event);
        freshness.observe(event);
        writer.enqueue(JSON.stringify(event), performance.now());
      }
    }
    if (live.error && live.markets.length === 0) feedError = live.error;
    const remain = durationMs - (Date.now() - startedAt);
    const until = Date.now() + Math.max(0, remain);
    while (Date.now() < until) {
      if (writer.stats().stopped) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (!writer.stats().stopped) stopReason = "30분 한도에 도달";
    else stopReason = writer.stats().stopReason ?? stopReason;
  } catch (error) {
    feedError = error instanceof Error ? error.message : "수집 중 오류가 났습니다.";
    stopReason = feedError;
  } finally {
    clearInterval(judgeTimer);
    clearInterval(watchdog);
    unsubscribe();
    unsubscribeStatus();
    releaseFeed();
  }
  const stats = await writer.shutdown();
  const endedAt = Date.now();
  const integrity = cursor.summary();
  return {
    sampleId,
    directory: input.directory,
    symbols,
    startedAt,
    endedAt,
    durationMs: endedAt - startedAt,
    stopReason: stats.stopReason ?? stopReason,
    events: stats.events,
    originalBytes: stats.originalBytes,
    storedBytes: stats.storedBytes,
    dropped: stats.dropped,
    duplicates: integrity.duplicateTrades,
    invalidEvents: integrity.invalidPrices + integrity.negativeQuantities + integrity.crossedBooks + integrity.malformed + integrity.missingFields,
    maxQueue: stats.maxQueue,
    files: stats.files,
    integrity,
    freshness: freshness.report(),
    diskFreeBytesBefore: diskBefore,
    diskFreeBytesAfter: diskFreeBytes(input.directory),
    plannedDevelopmentEnd,
    liveDecisions,
    latency: {
      exchangeEventAge: summarizeDurations({
        values: ages,
        missing: missingAges,
        negative: negativeAges,
        clockDependent: true,
        noteKo: "거래소 시각과 로컬 수신 시각의 차이입니다. 시계 차이일 수 있어 네트워크 지연으로 부르지 않습니다.",
      }),
      queueInsertion: summarizeDurations({
        values: queueDelays,
        missing: 0,
        clockDependent: false,
        noteKo: "로컬 수신 뒤 연구 대기열에 넣기까지 걸린 시간입니다.",
      }),
      writerAcceptance: summarizeDurations({
        values: writer.acceptSamples(),
        missing: 0,
        clockDependent: false,
        noteKo: "로컬 수신 뒤 압축 기록기가 줄을 받기까지 걸린 시간입니다.",
      }),
      fileWrite: summarizeDurations({
        values: writer.flushSamples(),
        missing: 0,
        clockDependent: false,
        noteKo: "로컬 수신 뒤 압축 스트림이 그 줄을 받기까지 걸린 시간입니다. 디스크 플러시 완료와 다를 수 있습니다.",
      }),
      judgment: summarizeDurations({
        values: judgmentDelays,
        missing: missingJudgment,
        clockDependent: false,
        noteKo: "호가 수신 뒤 기존 판단 함수가 끝나기까지 걸린 시간입니다. 계획된 개발 구간에서만 측정했습니다.",
      }),
      modeledExecutionMs: [0, 500],
    },
    error: stats.events > 0 ? null : feedError,
  };
}

function emptyCollection(input: {
  sampleId: string;
  directory: string;
  symbols: string[];
  startedAt: number;
  stopReason: string;
  diskBefore: number | null;
  plannedDevelopmentEnd: number;
}): Step11Collection {
  const blank = summarizeDurations({ values: [], missing: 0, clockDependent: false, noteKo: "수집을 시작하지 않았습니다." });
  return {
    sampleId: input.sampleId,
    directory: input.directory,
    symbols: input.symbols,
    startedAt: input.startedAt,
    endedAt: input.startedAt,
    durationMs: 0,
    stopReason: input.stopReason,
    events: 0,
    originalBytes: 0,
    storedBytes: 0,
    dropped: 0,
    duplicates: 0,
    invalidEvents: 0,
    maxQueue: 0,
    files: [],
    integrity: {
      missingFields: 0,
      invalidPrices: 0,
      negativeQuantities: 0,
      crossedBooks: 0,
      duplicateTrades: 0,
      outOfOrder: 0,
      reversedUpdateIds: 0,
      connectionGaps: 0,
      staleGaps: 0,
      unsupportedSchemas: 0,
      malformed: 0,
    },
    freshness: {
      streams: [],
      connectionInterruptions: 0,
      quietAggregateTradesWhileBookContinued: 0,
      noteKo: "수집을 시작하지 않았습니다.",
    },
    diskFreeBytesBefore: input.diskBefore,
    diskFreeBytesAfter: input.diskBefore,
    plannedDevelopmentEnd: input.plannedDevelopmentEnd,
    liveDecisions: [],
    latency: {
      exchangeEventAge: { ...blank, clockDependent: true },
      queueInsertion: blank,
      writerAcceptance: blank,
      fileWrite: blank,
      judgment: blank,
      modeledExecutionMs: [0, 500],
    },
    error: input.stopReason,
  };
}
