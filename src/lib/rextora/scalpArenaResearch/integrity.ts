import { exchangeMillis, type ResearchEvent } from "./events";

export interface IntegrityCursor {
  observe(event: ResearchEvent): string[];
  gaps: Array<{ stream: string; from: number; to: number; ms: number }>;
  summary(): IntegritySummary;
}

export interface IntegritySummary {
  missingFields: number;
  invalidPrices: number;
  negativeQuantities: number;
  crossedBooks: number;
  duplicateTrades: number;
  outOfOrder: number;
  reversedUpdateIds: number;
  connectionGaps: number;
  staleGaps: number;
  unsupportedSchemas: number;
  malformed: number;
}

const STALE_MS = 4_000;

export function createIntegrityCursor(): IntegrityCursor {
  const trades = new Set<string>();
  const lastExchange = new Map<string, number>();
  const lastUpdate = new Map<string, number>();
  const lastReceived = new Map<string, number>();
  let lastAnyReceived: number | null = null;
  const gaps: IntegrityCursor["gaps"] = [];
  const summaryCounts: IntegritySummary = {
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
  };

  return {
    gaps,
    observe(event) {
      const extra: string[] = [];
      if (!event.symbol) {
        extra.push("missing-symbol");
        summaryCounts.missingFields += 1;
      }
      for (const issue of event.issues) countIssue(summaryCounts, issue);
      if (event.stream === "aggTrade" && event.tradeId != null && event.symbol) {
        const key = `${event.symbol}:${event.tradeId}`;
        if (trades.has(key)) {
          extra.push("duplicate-trade");
          summaryCounts.duplicateTrades += 1;
        } else trades.add(key);
      }
      const clock = exchangeMillis(event.exchangeTimestamp, event.timestampUnit);
      const streamKey = `${event.symbol ?? "?"}:${event.stream}`;
      if (clock != null) {
        const previous = lastExchange.get(streamKey);
        if (previous != null && clock < previous) {
          extra.push("out-of-order-timestamp");
          summaryCounts.outOfOrder += 1;
        }
        if (previous == null || clock >= previous) lastExchange.set(streamKey, clock);
      }
      if (event.stream === "bookTicker" && event.exchangeUpdateId != null) {
        const previous = lastUpdate.get(streamKey);
        if (previous != null && event.exchangeUpdateId < previous) {
          extra.push("reversed-update-id");
          summaryCounts.reversedUpdateIds += 1;
        }
        if (previous == null || event.exchangeUpdateId >= previous) lastUpdate.set(streamKey, event.exchangeUpdateId);
      }
      if (event.receivedTimestamp != null) {
        if (lastAnyReceived != null && event.receivedTimestamp - lastAnyReceived > STALE_MS) {
          extra.push("connection-gap");
          summaryCounts.connectionGaps += 1;
          gaps.push({ stream: "*", from: lastAnyReceived, to: event.receivedTimestamp, ms: event.receivedTimestamp - lastAnyReceived });
        }
        lastAnyReceived = event.receivedTimestamp;
        const previousStream = lastReceived.get(streamKey);
        if (previousStream != null && event.receivedTimestamp - previousStream > STALE_MS) {
          extra.push("stale-stream");
          summaryCounts.staleGaps += 1;
          gaps.push({ stream: event.stream, from: previousStream, to: event.receivedTimestamp, ms: event.receivedTimestamp - previousStream });
        }
        lastReceived.set(streamKey, event.receivedTimestamp);
      }
      return extra;
    },
    summary: () => ({ ...summaryCounts }),
  };
}

function countIssue(summary: IntegritySummary, issue: string): void {
  if (issue === "invalid-price") summary.invalidPrices += 1;
  else if (issue === "negative-quantity") summary.negativeQuantities += 1;
  else if (issue === "crossed-book") summary.crossedBooks += 1;
  else if (issue === "unsupported-schema") summary.unsupportedSchemas += 1;
  else if (issue.startsWith("malformed") || issue === "missing-candle-fields") summary.malformed += 1;
  else if (issue.startsWith("missing")) summary.missingFields += 1;
}

/** Partial depth snapshots are not a diff-depth book. Sequence rules are not applied. */
export function depthSemantics(stream: string): "partial-snapshot" | "top-of-book" | "not-a-book" {
  if (stream === "depth10") return "partial-snapshot";
  if (stream === "bookTicker") return "top-of-book";
  return "not-a-book";
}
