import { performance } from "node:perf_hooks";
import { ARENA_ASSUMED_TAKER_FEE } from "../scalpArena/constants";
import { judgeSymbol } from "../scalpArena/judgment";
import {
  arenaBootstrappedCandles,
  readArenaLiveMarkets,
  retainResearchMarketFeed,
  subscribeArenaFeedStatus,
  subscribeArenaRawMarket,
} from "../scalpArena/marketHub";
import type { CandleBar } from "../scalpArena/types";
import { createCompressedEventWriter } from "./compressedWriter";
import { createDecisionCoverage, type DecisionCoverage } from "./decisionSchedule";
import { RESEARCH_SCHEMA_VERSION, eventFromWire, type ResearchEvent } from "./events";
import { createFreshnessTracker } from "./freshness";
import { diskFreeBytes } from "./historicalImport";
import { percentile, summarizeDurations } from "./latencyStats";
import { segmentOf, type ChronologicalSplit, type ResearchSegment } from "./split";
import {
  RESEARCH_DECISION_CADENCE_MS,
  canonicalFromMarket,
  createResearchCursor,
  hashCanonicalInput,
  outputFromJudgment,
  sealDecision,
  type ResearchDecisionRecord,
} from "./parity";

export interface Step12Collection {
  sampleId: string;
  directory: string;
  symbols: string[];
  startedAt: number;
  endedAt: number;
  durationMs: number;
  stopReason: string;
  events: number;
  dropped: number;
  storedBytes: number;
  originalBytes: number;
  decisionCount: number;
  duplicateDecisions: number;
  decisions: ResearchDecisionRecord[];
  eventFiles: string[];
  decisionFiles: string[];
  freshness: ReturnType<ReturnType<typeof createFreshnessTracker>["report"]>;
  diskFreeBytesBefore: number | null;
  diskFreeBytesAfter: number | null;
  latency: {
    exchangeAge: ReturnType<typeof summarizeDurations>;
    receiptToQueue: ReturnType<typeof summarizeDurations>;
    queueToWriterAccept: ReturnType<typeof summarizeDurations>;
    receiptToJudgmentSchedule: ReturnType<typeof summarizeDurations>;
    judgmentCompute: ReturnType<typeof summarizeDurations>;
    judgmentToRecord: ReturnType<typeof summarizeDurations>;
    modeledExecutionDelayMs: 0;
    signedExchangeAge: {
      samples: number;
      negative: number;
      min: number | null;
      max: number | null;
      median: number | null;
      p95: number | null;
    };
  };
  error: string | null;
  coverage: DecisionCoverage;
  plannedSplit: ChronologicalSplit | null;
  partitionFiles: Record<string, string[]>;
  outsideEvents: number;
  quality: {
    byStream: Record<string, { events: number; invalid: number; missingExchangeTime: number }>;
    connectionInterruptions: number;
    writerDropped: number;
  };
  realtimeExchangeAge: {
    samples: number;
    negative: number;
    min: number | null;
    max: number | null;
    median: number | null;
    p95: number | null;
    excludedInitializationCandles: number;
  };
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

type EventWriter = ReturnType<typeof createCompressedEventWriter>;

export async function recordStep12(input: {
  directory: string;
  symbols: string[];
  durationMs: number;
  maxStoredBytes: number;
  minFreeBytes: number;
  judgmentSourceHash: string;
  datasetId: string;
  plannedSplit?: ChronologicalSplit;
  retainDecisions?: boolean;
  signal?: AbortSignal;
  onProgress?: (snapshot: Record<string, unknown>) => void;
}): Promise<Step12Collection> {
  const startedAt = Date.now();
  const sampleId = input.datasetId;
  const diskFreeBytesBefore = diskFreeBytes(input.directory);
  const split = input.plannedSplit ?? null;
  const eventWriters: Record<string, EventWriter> = split
    ? {
        init: createCompressedEventWriter(`${input.directory}/events/init`, { maxStoredBytes: input.maxStoredBytes, reserveBytes: 8 * 1024 * 1024 }),
        development: createCompressedEventWriter(`${input.directory}/events/development`, { maxStoredBytes: input.maxStoredBytes, reserveBytes: 8 * 1024 * 1024 }),
        validation: createCompressedEventWriter(`${input.directory}/events/validation`, { maxStoredBytes: input.maxStoredBytes, reserveBytes: 8 * 1024 * 1024 }),
        holdout: createCompressedEventWriter(`${input.directory}/events/holdout`, { maxStoredBytes: input.maxStoredBytes, reserveBytes: 8 * 1024 * 1024 }),
        outside: createCompressedEventWriter(`${input.directory}/events/outside`, { maxStoredBytes: input.maxStoredBytes, reserveBytes: 1024 * 1024 }),
      }
    : { combined: createCompressedEventWriter(`${input.directory}/events`, { maxStoredBytes: input.maxStoredBytes, reserveBytes: 8 * 1024 * 1024 }) };
  const decisionWriters: Record<string, EventWriter> = split
    ? {
        development: createCompressedEventWriter(`${input.directory}/decisions/development`, { maxStoredBytes: input.maxStoredBytes, reserveBytes: 1024 * 1024 }),
        validation: createCompressedEventWriter(`${input.directory}/decisions/validation`, { maxStoredBytes: input.maxStoredBytes, reserveBytes: 1024 * 1024 }),
        holdout: createCompressedEventWriter(`${input.directory}/decisions/holdout`, { maxStoredBytes: input.maxStoredBytes, reserveBytes: 1024 * 1024 }),
        outside: createCompressedEventWriter(`${input.directory}/decisions/outside`, { maxStoredBytes: input.maxStoredBytes, reserveBytes: 1024 * 1024 }),
      }
    : { combined: createCompressedEventWriter(`${input.directory}/decisions`, { maxStoredBytes: input.maxStoredBytes, reserveBytes: 1024 * 1024 }) };
  const allWriters = [...Object.values(eventWriters), ...Object.values(decisionWriters)];
  const cursor = createResearchCursor();
  const freshness = createFreshnessTracker();
  const seenIds = new Set<string>();
  const decisions: ResearchDecisionRecord[] = [];
  const nextAt = new Map<string, number>();
  const coverage = createDecisionCoverage(RESEARCH_DECISION_CADENCE_MS);
  let sequence = 0;
  let completedDecisions = 0;
  let duplicateDecisions = 0;
  let outsideEvents = 0;
  let connectionInterruptions = 0;
  const byStream: Record<string, { events: number; invalid: number; missingExchangeTime: number }> = {};
  let excludedInitializationCandles = 0;
  let stopReason = "수집이 끝나기 전에 중단 이유가 없습니다.";
  let stopped = false;
  const ages: number[] = [];
  const signedAges: number[] = [];
  const realtimeSignedAges: number[] = [];
  let missingAges = 0;
  let negativeAges = 0;
  let realtimeNegative = 0;
  let diskChecks = 0;
  const queueDelays: number[] = [];
  const scheduleDelays: number[] = [];
  const computeDelays: number[] = [];
  const recordDelays: number[] = [];
  let missingLocal = 0;

  const stop = (reason: string) => {
    if (stopped) return;
    stopped = true;
    stopReason = reason;
    for (const writer of allWriters) writer.requestStop(reason);
  };

  const stored = () => allWriters.reduce((sum, writer) => sum + writer.stats().storedBytes, 0);
  const eventTarget = (event: ResearchEvent): EventWriter => {
    if (!split) return eventWriters.combined!;
    if (event.stream === "rest-kline" || event.stream === "historical-kline") return eventWriters.init!;
    const segment = event.receivedTimestamp == null ? null : segmentOf(split, event.receivedTimestamp);
    if (!segment) {
      outsideEvents += 1;
      return eventWriters.outside!;
    }
    return eventWriters[segment]!;
  };
  const decisionTarget = (timestamp: number): { writer: EventWriter; segment: ResearchSegment | "outside" } => {
    if (!split) return { writer: decisionWriters.combined!, segment: "development" };
    const segment = segmentOf(split, timestamp);
    if (!segment) return { writer: decisionWriters.outside!, segment: "outside" };
    return { writer: decisionWriters[segment]!, segment };
  };

  const ingest = (event: ResearchEvent, receiptMono: number | null) => {
    if (stopped) return;
    diskChecks += 1;
    if (diskChecks % 1_000 === 0) {
      const free = diskFreeBytes(input.directory);
      if (free != null && free < input.minFreeBytes) {
        stop("남은 디스크가 설정한 하한보다 작습니다.");
        return;
      }
    }
    if (stored() >= input.maxStoredBytes) {
      stop("저장 용량 한도에 도달했습니다.");
      return;
    }
    const queuedAt = performance.now();
    const accepted = eventTarget(event).enqueue(JSON.stringify(event), queuedAt);
    if (!accepted) {
      stop("시세 기록기가 멈췄습니다.");
      return;
    }
    if (receiptMono != null) queueDelays.push(queuedAt - receiptMono);
    else missingLocal += 1;
    cursor.apply(event);
    freshness.observe(event);
    const streamRow = byStream[event.stream] ?? { events: 0, invalid: 0, missingExchangeTime: 0 };
    streamRow.events += 1;
    if (event.issues.length > 0) streamRow.invalid += 1;
    if (event.exchangeTimestamp == null) streamRow.missingExchangeTime += 1;
    byStream[event.stream] = streamRow;
    const initializationCandle = event.stream === "rest-kline" || event.stream === "historical-kline";
    if (initializationCandle) excludedInitializationCandles += 1;
    if (event.exchangeTimestamp == null || event.timestampUnit !== "ms" || event.receivedTimestamp == null) missingAges += 1;
    else {
      const age = event.receivedTimestamp - event.exchangeTimestamp;
      signedAges.push(age);
      if (age < 0) negativeAges += 1;
      else ages.push(age);
      if (!initializationCandle) {
        realtimeSignedAges.push(age);
        if (age < 0) realtimeNegative += 1;
      }
    }
    if (event.stream !== "bookTicker" || !event.symbol || event.receivedTimestamp == null) return;
    coverage.noteBook(event.symbol, event.receivedTimestamp);
    const due = nextAt.get(event.symbol) ?? event.receivedTimestamp;
    if (event.receivedTimestamp < due) {
      coverage.noteNotDue();
      return;
    }
    const market = cursor.market(event.symbol, event.receivedTimestamp);
    if (!market) {
      coverage.noteSkip(event.symbol, "no-book");
      return;
    }
    const scheduledAt = performance.now();
    if (receiptMono != null) scheduleDelays.push(scheduledAt - receiptMono);
    const computeStarted = performance.now();
    const judgment = judgeSymbol(market, event.receivedTimestamp, ARENA_ASSUMED_TAKER_FEE);
    const computeMs = performance.now() - computeStarted;
    computeDelays.push(computeMs);
    const sealed = sealDecision({
      datasetId: input.datasetId,
      symbol: event.symbol,
      decisionTimestamp: event.receivedTimestamp,
      decisionSequence: completedDecisions + duplicateDecisions + 1,
      lastEventSequence: event.ingestSequence,
      judgmentSourceHash: input.judgmentSourceHash,
      market,
    }, seenIds);
    if (!sealed.ok) {
      duplicateDecisions += 1;
      coverage.noteSkip(event.symbol, "duplicate");
      return;
    }
    sealed.record.output = outputFromJudgment(market, judgment);
    sealed.record.input = canonicalFromMarket(market, event.receivedTimestamp);
    sealed.record.inputHash = hashCanonicalInput(sealed.record.input);
    if (judgment.blockedReason?.includes("오래")) coverage.noteStaleRecorded();
    const recordedAt = performance.now();
    const lineAccepted = decisionTarget(event.receivedTimestamp).writer.enqueue(JSON.stringify(sealed.record), recordedAt);
    if (!lineAccepted) {
      coverage.noteSkip(event.symbol, "writer");
      stop("결정 기록기가 멈췄습니다.");
      return;
    }
    recordDelays.push(recordedAt - computeStarted - computeMs);
    completedDecisions += 1;
    coverage.noteCompleted(event.symbol);
    if (input.retainDecisions !== false) decisions.push(sealed.record);
    nextAt.set(event.symbol, event.receivedTimestamp + RESEARCH_DECISION_CADENCE_MS);
  };

  let connectionStatus = "연결 전";
  if (input.signal?.aborted) {
    stop("운영자가 멈췄습니다.");
  }
  const releaseFeed = stopped ? () => undefined : retainResearchMarketFeed(input.symbols);
  const releaseStatus = subscribeArenaFeedStatus((status) => {
    connectionStatus = status.kind === "open" ? `${status.socket} 연결됨` : `${status.socket} 끊김`;
    if (status.kind === "close") connectionInterruptions += 1;
    const event: ResearchEvent = {
      schemaVersion: RESEARCH_SCHEMA_VERSION,
      dataset: "live-public",
      symbol: null,
      stream: "feed-status",
      exchangeTimestamp: null,
      timestampUnit: null,
      receivedTimestamp: status.at,
      ingestSequence: 0,
      exchangeUpdateId: null,
      tradeId: null,
      rawPayload: JSON.stringify(status),
      issues: [],
    };
    freshness.observe(event);
  });
  const early: Array<{ raw: string; receivedAt: number; mono: number }> = [];
  let recording = false;
  const releaseRaw = subscribeArenaRawMarket((raw, receivedAt) => {
    const mono = performance.now();
    if (!recording) {
      early.push({ raw, receivedAt, mono });
      return;
    }
    const event = eventFromWire({
      raw,
      dataset: "live-public",
      receivedTimestamp: receivedAt,
      ingestSequence: ++sequence,
    });
    ingest(event, mono);
  });

  const progress = () => {
    const elapsed = Date.now() - startedAt;
    const current = split ? segmentOf(split, Date.now()) ?? "계획 구간 밖" : "단일 기록";
    input.onProgress?.({
      elapsedMs: elapsed,
      currentPartition: current,
      events: sequence,
      recordedDecisions: completedDecisions,
      skippedDecisions: coverage.coverage().skippedNoBook + coverage.coverage().skippedDuplicate + coverage.coverage().skippedWriter,
      storedBytes: stored(),
      remainingDiskBytes: diskFreeBytes(input.directory),
      droppedEvents: allWriters.reduce((sum, writer) => sum + writer.stats().dropped, 0),
      connectionStatus,
      estimatedCompletionAt: startedAt + input.durationMs,
    });
  };
  const onAbort = () => stop("운영자가 멈췄습니다.");
  input.signal?.addEventListener("abort", onAbort);

  try {
    if (input.signal?.aborted) {
      stop("운영자가 멈췄습니다.");
    } else if (diskFreeBytesBefore != null && diskFreeBytesBefore < input.minFreeBytes) {
      stop("남은 디스크가 설정한 하한보다 작습니다.");
    } else {
      await readArenaLiveMarkets(input.symbols, { claimProduction: false });
      const seededAt = Date.now();
      for (const row of arenaBootstrappedCandles(input.symbols)) {
        for (const candle of row.candles) {
          if (candle.time > seededAt) continue;
          ingest(candleSeed(row.symbol, candle, seededAt, ++sequence), performance.now());
        }
      }
      recording = true;
      for (const item of early.splice(0)) {
        const event = eventFromWire({
          raw: item.raw,
          dataset: "live-public",
          receivedTimestamp: item.receivedAt,
          ingestSequence: ++sequence,
        });
        ingest(event, item.mono);
      }
      const deadline = input.plannedSplit ? input.plannedSplit.end : startedAt + input.durationMs;
      const remain = Math.max(0, deadline - Date.now());
      if (!stopped) await new Promise<void>((resolve) => {
        const finish = (reason: string) => {
          clearInterval(watch);
          clearTimeout(timer);
          stop(reason);
          resolve();
        };
        const timer = setTimeout(() => finish("입력한 시간 한도에 도달했습니다."), remain);
        let progressTicks = 0;
        const watch = setInterval(() => {
          progressTicks += 1;
          if (progressTicks % 10 === 0) progress();
          if (input.signal?.aborted) finish("운영자가 멈췄습니다.");
          else if (stopped) finish(stopReason);
          else if (stored() >= input.maxStoredBytes) finish("저장 용량 한도에 도달했습니다.");
        }, 500);
      });
    }
  } catch (error) {
    stop(error instanceof Error ? error.message : "수집 중 오류가 났습니다.");
  } finally {
    recording = false;
    input.signal?.removeEventListener("abort", onAbort);
    releaseRaw();
    releaseStatus();
    releaseFeed();
  }

  const eventStatsList: Array<Awaited<ReturnType<EventWriter["shutdown"]>>> = [];
  for (const writer of Object.values(eventWriters)) eventStatsList.push(await writer.shutdown());
  const decisionStatsList: Array<Awaited<ReturnType<EventWriter["shutdown"]>>> = [];
  for (const writer of Object.values(decisionWriters)) decisionStatsList.push(await writer.shutdown());
  const endedAt = Date.now();
  const note = "압축 스트림이 줄을 받은 시각입니다. 디스크에 확정 기록됐다는 뜻이 아닙니다.";
  const sum = (rows: typeof eventStatsList, key: "events" | "dropped" | "storedBytes" | "originalBytes") => rows.reduce((total, row) => total + row[key], 0);
  const realtimeSorted = [...realtimeSignedAges].sort((left, right) => left - right);
  progress();
  return {
    sampleId,
    directory: input.directory,
    symbols: input.symbols,
    startedAt,
    endedAt,
    durationMs: endedAt - startedAt,
    stopReason,
    events: sum(eventStatsList, "events"),
    dropped: sum(eventStatsList, "dropped") + sum(decisionStatsList, "dropped"),
    storedBytes: sum(eventStatsList, "storedBytes") + sum(decisionStatsList, "storedBytes"),
    originalBytes: sum(eventStatsList, "originalBytes") + sum(decisionStatsList, "originalBytes"),
    decisionCount: completedDecisions,
    duplicateDecisions,
    decisions,
    eventFiles: eventStatsList.flatMap((row) => row.files.map((file) => file.path)),
    decisionFiles: decisionStatsList.flatMap((row) => row.files.map((file) => file.path)),
    freshness: freshness.report(),
    diskFreeBytesBefore,
    diskFreeBytesAfter: diskFreeBytes(input.directory),
    latency: {
      exchangeAge: summarizeDurations({
        values: ages,
        missing: missingAges,
        negative: negativeAges,
        clockDependent: true,
        noteKo: "수신 시각에서 거래소 타임스탬프를 뺀 값입니다. 음수는 백분위수에서 빼고 따로 셉니다. 회선 지연이 아닙니다.",
      }),
      receiptToQueue: summarizeDurations({
        values: queueDelays,
        missing: missingLocal,
        clockDependent: false,
        noteKo: "로컬 수신 이후 기록 대기열에 넣기까지입니다. 단조 시계입니다.",
      }),
      queueToWriterAccept: summarizeDurations({
        values: Object.values(eventWriters).flatMap((writer) => writer.acceptSamples()),
        missing: 0,
        clockDependent: false,
        noteKo: note,
      }),
      receiptToJudgmentSchedule: summarizeDurations({
        values: scheduleDelays,
        missing: 0,
        clockDependent: false,
        noteKo: "그 호가 이벤트를 받은 뒤 판단 함수를 부르기 전까지입니다. 1초 간격을 계산 시간에 넣지 않습니다.",
      }),
      judgmentCompute: summarizeDurations({
        values: computeDelays,
        missing: 0,
        clockDependent: false,
        noteKo: "판단 함수 한 번의 실행 시간입니다.",
      }),
      judgmentToRecord: summarizeDurations({
        values: recordDelays,
        missing: 0,
        clockDependent: false,
        noteKo: "판단이 끝난 뒤 결정 기록을 대기열에 넣기까지입니다.",
      }),
      modeledExecutionDelayMs: 0,
      signedExchangeAge: (() => {
        const sorted = [...signedAges].sort((a, b) => a - b);
        return {
          samples: sorted.length,
          negative: negativeAges,
          min: sorted[0] ?? null,
          max: sorted.length ? sorted[sorted.length - 1] ?? null : null,
          median: percentile(sorted, 0.5),
          p95: percentile(sorted, 0.95),
        };
      })(),
    },
    error: sum(eventStatsList, "events") > 0 ? null : "기록된 시세 이벤트가 없습니다.",
    coverage: coverage.coverage(),
    plannedSplit: split,
    partitionFiles: Object.fromEntries([...Object.entries(eventWriters), ...Object.entries(decisionWriters)].map(([name, writer]) => [name, writer.stats().files.map((file) => file.path)])),
    outsideEvents,
    quality: {
      byStream,
      connectionInterruptions,
      writerDropped: sum(eventStatsList, "dropped") + sum(decisionStatsList, "dropped"),
    },
    realtimeExchangeAge: {
      samples: realtimeSorted.length,
      negative: realtimeNegative,
      min: realtimeSorted[0] ?? null,
      max: realtimeSorted.length ? realtimeSorted[realtimeSorted.length - 1] ?? null : null,
      median: percentile(realtimeSorted, 0.5),
      p95: percentile(realtimeSorted, 0.95),
      excludedInitializationCandles,
    },
  };
}
