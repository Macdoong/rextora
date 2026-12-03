import { ARENA_STALE_MS } from "../scalpArena/constants";
import { exchangeMillis, type ResearchEvent } from "./events";

const TRACKED = ["bookTicker", "depth10", "aggTrade", "kline_1m", "markPrice"] as const;
export type TrackedStream = (typeof TRACKED)[number];

export interface StreamFreshness {
  stream: TrackedStream;
  events: number;
  lastExchangeTimestamp: number | null;
  lastReceivedTimestamp: number | null;
  quietIntervals: number;
  missingExchangeTimestamp: number;
}

export interface FreshnessReport {
  streams: StreamFreshness[];
  connectionInterruptions: number;
  quietAggregateTradesWhileBookContinued: number;
  noteKo: string;
}

export function createFreshnessTracker(): {
  observe(event: ResearchEvent): void;
  report(): FreshnessReport;
} {
  const rows = new Map<TrackedStream, StreamFreshness>(TRACKED.map((stream) => [stream, {
    stream,
    events: 0,
    lastExchangeTimestamp: null,
    lastReceivedTimestamp: null,
    quietIntervals: 0,
    missingExchangeTimestamp: 0,
  }]));
  const lastReceived = new Map<string, number>();
  let connectionInterruptions = 0;
  let quietTrades = 0;
  let lastBookReceived: number | null = null;

  return {
    observe(event) {
      if (event.stream === "feed-status") {
        try {
          const body = JSON.parse(event.rawPayload) as { kind?: string };
          if (body.kind === "close") connectionInterruptions += 1;
        } catch {
          connectionInterruptions += 1;
        }
        return;
      }
      const tracked = rows.get(event.stream as TrackedStream);
      if (!tracked) return;
      tracked.events += 1;
      const exchange = exchangeMillis(event.exchangeTimestamp, event.timestampUnit);
      if (exchange == null) tracked.missingExchangeTimestamp += 1;
      else tracked.lastExchangeTimestamp = exchange;
      if (event.receivedTimestamp != null) {
        const key = `${event.symbol ?? "?"}:${event.stream}`;
        const previous = lastReceived.get(key);
        if (previous != null && event.receivedTimestamp - previous > ARENA_STALE_MS) {
          tracked.quietIntervals += 1;
          if (event.stream === "aggTrade" && lastBookReceived != null && event.receivedTimestamp - lastBookReceived <= ARENA_STALE_MS) {
            quietTrades += 1;
          }
        }
        lastReceived.set(key, event.receivedTimestamp);
        tracked.lastReceivedTimestamp = event.receivedTimestamp;
        if (event.stream === "bookTicker") lastBookReceived = event.receivedTimestamp;
      }
    },
    report() {
      return {
        streams: TRACKED.map((stream) => rows.get(stream)!),
        connectionInterruptions,
        quietAggregateTradesWhileBookContinued: quietTrades,
        noteKo: "집계 체결이 잠잠해도 최우선 호가가 이어지면 패킷 손실로 세지 않습니다. 연결 중단은 소켓이 닫힌 횟수입니다. 기록기가 버린 수가 0이어도 거래소의 모든 이벤트를 받았다는 뜻은 아닙니다.",
      };
    },
  };
}
