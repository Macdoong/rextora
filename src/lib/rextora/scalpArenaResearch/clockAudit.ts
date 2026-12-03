import { ARENA_STALE_MS } from "../scalpArena/constants";
import { judgeSymbol } from "../scalpArena/judgment";
import type { SymbolMarket } from "../scalpArena/types";
import { streamCompressedLines } from "./compressedRead";
import { parseResearchPayload, type ResearchEvent } from "./events";
import { percentile } from "./latencyStats";

export const USD_M_SERVER_TIME_URL = "https://fapi.binance.com/fapi/v1/time";

export interface ClockObservation {
  localRequestStartMs: number;
  localResponseReceiptMs: number;
  exchangeServerTimeMs: number;
  roundTripMs: number;
  estimatedOffsetMs: number;
  uncertaintyMs: number;
}

export function midpointClockOffset(startMs: number, endMs: number, serverMs: number): Omit<ClockObservation, "localRequestStartMs" | "localResponseReceiptMs" | "exchangeServerTimeMs"> & {
  limitationKo: string;
} {
  const roundTripMs = endMs - startMs;
  return {
    roundTripMs,
    estimatedOffsetMs: serverMs - (startMs + roundTripMs / 2),
    uncertaintyMs: roundTripMs / 2,
    limitationKo: "중간점은 요청이 가는 시간과 응답이 오는 시간이 같다고 가정합니다. 왕복이 길수록 이 가정의 오차가 커집니다. 이 값은 측정된 네트워크 지연이 아닙니다.",
  };
}

export function preferLowRoundTrip(rows: ClockObservation[]): ClockObservation | null {
  return rows.reduce<ClockObservation | null>((best, row) => {
    if (!best || row.roundTripMs < best.roundTripMs) return row;
    return best;
  }, null);
}

export async function sampleExchangeClock(samples = 5, url = USD_M_SERVER_TIME_URL): Promise<{
  url: string;
  observations: ClockObservation[];
  preferred: ClockObservation | null;
  limitationKo: string;
}> {
  const observations: ClockObservation[] = [];
  for (let index = 0; index < samples; index += 1) {
    const localRequestStartMs = Date.now();
    const response = await fetch(url);
    const localResponseReceiptMs = Date.now();
    if (!response.ok) {
      throw new Error(`바이낸스 서버 시각 조회가 실패했습니다. HTTP ${response.status}`);
    }
    const body = await response.json() as { serverTime?: number };
    if (typeof body.serverTime !== "number") throw new Error("바이낸스 서버 시각 응답에 serverTime이 없습니다.");
    const offset = midpointClockOffset(localRequestStartMs, localResponseReceiptMs, body.serverTime);
    observations.push({
      localRequestStartMs,
      localResponseReceiptMs,
      exchangeServerTimeMs: body.serverTime,
      ...offset,
    });
  }
  return {
    url,
    observations,
    preferred: preferLowRoundTrip(observations),
    limitationKo: "운영체제 시계는 바꾸지 않았습니다. 보정한 이벤트 나이를 회선 지연으로 부르지 않습니다.",
  };
}

export interface StreamAgeReport {
  stream: string;
  samples: number;
  missing: number;
  negative: number;
  nonnegative: number;
  smallNegative: number;
  largeNegative: number;
  min: number | null;
  max: number | null;
  signedMedian: number | null;
  signedP95: number | null;
  nonnegativeMedian: number | null;
  nonnegativeP95: number | null;
  fieldUse: Record<string, number>;
}

function summarizeAges(stream: string, values: number[], missing: number, fieldUse: Record<string, number>): StreamAgeReport {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  const nonnegative = sorted.filter((value) => value >= 0);
  return {
    stream,
    samples: sorted.length,
    missing,
    negative: sorted.filter((value) => value < 0).length,
    nonnegative: nonnegative.length,
    smallNegative: sorted.filter((value) => value < 0 && value > -1_000).length,
    largeNegative: sorted.filter((value) => value <= -1_000).length,
    min: sorted[0] ?? null,
    max: sorted.length ? sorted[sorted.length - 1] ?? null : null,
    signedMedian: percentile(sorted, 0.5),
    signedP95: percentile(sorted, 0.95),
    nonnegativeMedian: percentile(nonnegative, 0.5),
    nonnegativeP95: percentile(nonnegative, 0.95),
    fieldUse,
  };
}

function fieldName(event: ResearchEvent): string {
  if (event.stream === "rest-kline" || event.stream === "historical-kline") return "candle-open";
  let body: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(event.rawPayload) as Record<string, unknown>;
    body = parsed.data && typeof parsed.data === "object" ? parsed.data as Record<string, unknown> : parsed;
  } catch {
    return "unreadable";
  }
  const kline = body.k && typeof body.k === "object" ? body.k as Record<string, unknown> : null;
  const stamp = event.exchangeTimestamp;
  const eventTime = Number(body.E);
  const tradeTime = Number(body.T);
  if (event.stream === "aggTrade") {
    if (Number.isFinite(tradeTime) && stamp === tradeTime) return "trade-time-T";
    if (Number.isFinite(eventTime) && stamp === eventTime) return "event-time-E";
  }
  if (kline && stamp != null) {
    if (Number.isFinite(eventTime) && stamp === eventTime) return "event-time-E";
    if (Number(kline.T) === stamp && Number(kline.t) !== stamp) return "candle-close";
    if (Number(kline.t) === stamp) return "candle-open";
  }
  if (Number.isFinite(eventTime) && stamp === eventTime) return "event-time-E";
  if (Number.isFinite(tradeTime) && stamp === tradeTime) return "trade-time-T";
  return stamp == null ? "missing" : "other";
}

export async function scanEventAges(filePath: string): Promise<{
  filePath: string;
  events: number;
  streams: StreamAgeReport[];
  noteKo: string;
}> {
  if (filePath.includes(`${"/"}holdout`) || filePath.includes(`${"/"}validation`)) {
    throw new Error("검증 구간과 최종 보류 구간 파일은 열지 않습니다.");
  }
  const buckets = new Map<string, { values: number[]; missing: number; fields: Record<string, number> }>();
  let events = 0;
  await streamCompressedLines(filePath, (line) => {
    const event = JSON.parse(line) as ResearchEvent;
    events += 1;
    const bucket = buckets.get(event.stream) ?? { values: [], missing: 0, fields: {} };
    buckets.set(event.stream, bucket);
    const field = fieldName(event);
    bucket.fields[field] = (bucket.fields[field] ?? 0) + 1;
    if (event.exchangeTimestamp == null || event.receivedTimestamp == null || event.timestampUnit !== "ms") {
      bucket.missing += 1;
      return;
    }
    bucket.values.push(event.receivedTimestamp - event.exchangeTimestamp);
  });
  return {
    filePath,
    events,
    streams: [...buckets.entries()].map(([stream, bucket]) => summarizeAges(stream, bucket.values, bucket.missing, bucket.fields)),
    noteKo: "나이는 로컬 수신 시각에서 기록된 거래소 타임스탬프를 뺀 값입니다. 음수를 지우지 않았습니다. 캔들 마감 시각을 메시지 시각으로 바꾸지 않았습니다.",
  };
}

export function productionFreshnessRule(): {
  thresholdMs: number;
  usesExchangeTimestamp: false;
  usesLocalReceipt: true;
  usesMonotonicClock: false;
  clampsDisplayedEventAgeAtZero: true;
  noteKo: string;
} {
  return {
    thresholdMs: ARENA_STALE_MS,
    usesExchangeTimestamp: false,
    usesLocalReceipt: true,
    usesMonotonicClock: false,
    clampsDisplayedEventAgeAtZero: true,
    noteKo: "진입 차단과 자동 보호는 호가 수신 시각과 판단 시각의 차이를 4초와 비교합니다. 거래소 이벤트 시각이 미래여도 수신 시각이 새로우면 그 이유만으로 막지 않습니다. 화면의 이벤트 나이는 음수를 0으로 자릅니다.",
  };
}

export function freshnessVerdict(market: SymbolMarket, now: number): "fresh" | "stale" | "other-block" {
  const judgment = judgeSymbol(market, now, 0.0004);
  if (judgment.blockedReason === "시세가 오래되어 신규 진입을 막았습니다.") return "stale";
  if (now - market.receivedAt <= ARENA_STALE_MS && market.bookValid) return "fresh";
  return "other-block";
}

export function chosenTimestampField(raw: string): string {
  const parsed = parseResearchPayload(raw);
  return fieldName({
    schemaVersion: 1,
    dataset: "synthetic",
    symbol: null,
    stream: parsed.stream,
    exchangeTimestamp: parsed.exchangeTimestamp,
    timestampUnit: parsed.timestampUnit,
    receivedTimestamp: null,
    ingestSequence: 0,
    exchangeUpdateId: null,
    tradeId: null,
    rawPayload: raw,
    issues: [],
  });
}
