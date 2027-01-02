import { BinanceHttpError, publicGet } from "../binance/binanceHttpClient";
import {
  evaluateExternalSideEffectPolicy,
  recordActualOutboundTransportInvocation,
} from "../storage/externalSideEffectGuard";
import type { BinanceFundingRateHistory, BinanceKline, BinancePremiumIndex } from "../binance/binanceTypes";
import { assessBook } from "./book";
import { ARENA_STALE_MS } from "./constants";
import type { CandleBar, SymbolMarket } from "./types";
import { ArenaCandleAccumulator, type ArenaChartInterval, type ArenaTradeEvent } from "./arenaCandleAggregation";
import {
  appendMarketIntegrityDiagnostics,
  listMarketRecoveryJobs,
  recordMarketRecoveryJob,
  type MarketIntegrityDiagnostic,
  type PersistedMarketRecoveryJob,
} from "./marketIntegrityStore";

/**
 * Public market sockets for the arena.
 * The existing user-data socket needs a listen key and is not a price feed.
 * One /public socket and one /market socket are shared by every arena symbol.
 * Legacy unrouted fstream URLs stopped carrying market streams on 2026-04-23.
 */

interface SocketLike {
  send(data: string): void;
  close(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

interface DepthPayload {
  s?: string;
  E?: number;
  b?: Array<[string, string]>;
  a?: Array<[string, string]>;
  bids?: Array<[string, string]>;
  asks?: Array<[string, string]>;
}

interface BookPayload {
  s?: string;
  E?: number;
  u?: number;
  b?: string;
  B?: string;
  a?: string;
  A?: string;
}

interface TradePayload {
  s?: string;
  E?: number;
  T?: number;
  a?: number;
  p?: string;
  q?: string;
  m?: boolean;
}

type AggregateTradeRecovery = (symbol: string, fromId: number, limit: number, signal: AbortSignal) => Promise<TradePayload[]>;

interface KlinePayload {
  s?: string;
  k?: {
    t?: number;
    o?: string;
    h?: string;
    l?: string;
    c?: string;
    v?: string;
    V?: string;
  };
}

interface MarkPayload {
  s?: string;
  E?: number;
  p?: string;
  i?: string;
  r?: string;
}

interface SymbolState {
  bid: number;
  ask: number;
  bidQty: number;
  askQty: number;
  bookUpdateId: number;
  bookEventAt: number;
  bookReceivedAt: number;
  bookSourceAt: number | null;
  depthBid: number | null;
  depthAsk: number | null;
  depthOk: boolean;
  depthIssue: string | null;
  depthBids: Array<[number, number]>;
  depthAsks: Array<[number, number]>;
  depthEventAt: number;
  depthReceivedAt: number;
  depthUpdateId: number;
  candles: CandleBar[];
  markPrice: number | null;
  markPriceAt: number | null;
  markPriceReceivedAt: number | null;
  currentKlineEventAt: number | null;
  currentKlineReceivedAt: number | null;
  currentKlineOpenAt: number | null;
  lastTradePrice: number | null;
  lastTradeEventAt: number | null;
  lastTradeExchangeAt: number | null;
  lastTradeReceivedAt: number | null;
  tradePricePoints: Array<{ at: number; price: number; quantity: number; id: number; exchangeEventAt: number | null; receivedAt: number }>;
  indexPrice: number | null;
  fundingRate: number | null;
  fundingHistoryAvailable: boolean;
  fundingHistoryFetchedAt: number;
  fundingHistoryOldestAt: number | null;
  fundingSettlements: Array<{ symbol: string; fundingTime: number; fundingRate: number; markPrice: number; rateType?: string }>;
  trades: Array<{ at: number; buy: number; sell: number; id: number }>;
  seenTrades: number[];
  lastAggTradeId: number | null;
  lastAggTradeAt: number | null;
}

export interface LiveFeedResult {
  markets: SymbolMarket[];
  error: string | null;
  durationMs: number;
  oldestEventAgeMs: number | null;
  weightNote: string;
}

export type ArenaMarketIntegrityState = "complete" | "recovering" | "incomplete" | "stale" | "unknown";
export type ArenaResearchHorizonSeconds = 5 | 15 | 30 | 60 | 120;

export interface ArenaPriceLatencyDiagnostic {
  source: "best_bid" | "best_ask" | "midpoint" | "aggregate_trade" | "candle_close" | "mark_price";
  price: number | null;
  sourceTimestamp: number | null;
  receivedAt: number | null;
  processedAt: number;
  sourceAgeMs: number | null;
  receiveAgeMs: number | null;
  sourceToReceiveMs: number | null;
  differenceFromMid: number | null;
  differenceBpsFromMid: number | null;
  clockSkewUncertain: true;
}

export interface ArenaPriceLatencySummary {
  source: ArenaPriceLatencyDiagnostic["source"];
  sampleCount: number;
  timestampedSampleCount: number;
  medianSourceToReceiveMs: number | null;
  p95SourceToReceiveMs: number | null;
  medianAbsoluteDifferenceBpsFromMid: number | null;
  p95AbsoluteDifferenceBpsFromMid: number | null;
}

export interface ArenaMarketResearchSnapshot {
  symbol: string;
  observedAt: number;
  bid: number | null;
  ask: number | null;
  midpoint: number | null;
  latestTrade: { price: number; aggregateTradeId: number; exchangeTradeAt: number | null; exchangeEventAt: number | null; receivedAt: number } | null;
  features: {
    orderBookImbalance: number | null;
    tradeFlowImbalance3s: number | null;
    previousTradeFlowImbalance3s: number | null;
    logReturns: Record<ArenaResearchHorizonSeconds, number | null>;
    vwap60s: number | null;
    vwapDeviation: number | null;
    spreadBps: number | null;
    realizedVolatility60s: number | null;
    visibleDepthNotional: number | null;
    tradeCount3s: number;
  };
  integrity: {
    overall: ArenaMarketIntegrityState;
    quote: ArenaMarketIntegrityState;
    orderBook: ArenaMarketIntegrityState;
    tradeFlow: ArenaMarketIntegrityState;
    returns: Record<ArenaResearchHorizonSeconds, ArenaMarketIntegrityState>;
    vwap: ArenaMarketIntegrityState;
    unresolvedGaps: Array<{ fromId: number; toId: number; status: "recovering" | "unresolved" | "skipped"; detectedAt: number }>;
  };
  funding: {
    available: boolean;
    fetchedAt: number | null;
    oldestAt: number | null;
    settlements: Array<{ fundingTime: number; fundingRate: number; markPrice: number }>;
  };
  prices: ArenaPriceLatencyDiagnostic[];
  latencySummaries: ArenaPriceLatencySummary[];
}

const states = new Map<string, SymbolState>();
const publicCandleHistory = new Map<string, { generation: string; accumulator: ArenaCandleAccumulator }>();
const seeded = new Set<string>();
let listedAt = 0;
let listed = new Set<string>();
let wanted: string[] = [];
let productionWantedSymbols = new Set<string>();
const researchFeedClaims = new Map<number, Set<string>>();
const virtualFeedClaims = new Map<string, { symbols: Set<string>; touchedAt: number }>();
let nextResearchClaimId = 0;
let productionClaims = 0;
let researchClaims = 0;
let publicSocket: SocketLike | null = null;
let marketSocket: SocketLike | null = null;
let publicTimer: ReturnType<typeof setTimeout> | null = null;
let marketTimer: ReturnType<typeof setTimeout> | null = null;
let publicAttempts = 0;
let marketAttempts = 0;
let reconnectDelay = 500;
let openedPublic = 0;
let openedMarket = 0;
let appliedBookUpdates = 0;
let droppedBookUpdates = 0;
let appliedTrades = 0;
let droppedTrades = 0;
let lastError: string | null = null;
const defaultSocketFactory: (url: string) => SocketLike = (url) => new WebSocket(url) as unknown as SocketLike;
let socketFactory: (url: string) => SocketLike = defaultSocketFactory;
const rawListeners = new Set<(raw: string, receivedAt: number) => void>();
const tradeListeners = new Set<(event: ArenaTradeEvent) => void>();
export interface ArenaKlineEvent {
  symbol: string;
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  eventTime: number | null;
  receivedAt: number;
}
const klineListeners = new Set<(event: ArenaKlineEvent) => void>();
const feedStatusListeners = new Set<(event: { kind: "open" | "close"; socket: "public" | "market"; at: number }) => void>();
let marketConnectionGeneration = 0;
const MAX_RECOVERABLE_AGG_TRADE_GAP = 64;
const MAX_RECOVERY_EVENT_AGE_MS = 15_000;
const AGG_TRADE_RECOVERY_COOLDOWN_MS = 30_000;
const MAX_AGG_TRADE_RECOVERY_ATTEMPTS = 2;
const AGG_TRADE_RECOVERY_RETRY_DELAY_MS = 250;
const AGG_TRADE_RECOVERY_WEIGHT = 20;
const MAX_AGG_TRADE_RECOVERY_WEIGHT_PER_MINUTE = 100;
const aggregateRecoveryControllers = new Map<string, AbortController>();
const aggregateRecoveryLastAttempt = new Map<string, number>();
type AggregateTradeGapStatus = "recovering" | "recovered" | "unresolved" | "skipped";
type AggregateTradeGapRange = { symbol: string; fromId: number; toId: number; status: AggregateTradeGapStatus; attempts: number; detectedAt: number; updatedAt: number; reason?: string };
const aggregateRecoveryRanges = new Map<string, AggregateTradeGapRange>();
const aggregateRecoveryRequestTimes: number[] = [];
const recoveryResumeTimers = new Map<string, ReturnType<typeof setTimeout>>();
type BufferedAggregateTrade = { payload: TradePayload; receivedAt: number; generation: string };
type SymbolTradeSequence = { contiguousId: number | null; highestObservedId: number | null; generation: string; buffered: Map<number, BufferedAggregateTrade> };
const tradeSequenceBySymbol = new Map<string, SymbolTradeSequence>();
const rawTradeDiagnosticRing = new Map<string, MarketIntegrityDiagnostic[]>();
type PriceSample = { sourceToReceiveMs: number | null; absoluteDifferenceBpsFromMid: number | null };
const priceSamplesBySymbol = new Map<string, Map<ArenaPriceLatencyDiagnostic["source"], PriceSample[]>>();
const MAX_OUT_OF_ORDER_BUFFER = 128;
const OUT_OF_ORDER_BUFFER_TTL_MS = 2_500;
const MAX_PERSISTED_RECOVERY_AGE_MS = 48 * 60 * 60_000;
const MARKET_FEATURE_STALE_MS = 5_000;
const TRADE_PRICE_HISTORY_MS = 10 * 60_000;
const MAX_TRADE_PRICE_POINTS = 10_000;
const DIAGNOSTIC_FLUSH_INTERVAL_MS = 5_000;
const MAX_PRICE_DIAGNOSTIC_SAMPLES = 512;
const diagnosticFlushAtBySymbol = new Map<string, number>();
let aggregateRecoveryRequests = 0;
let aggregateRecoverySuccesses = 0;
let aggregateRecoveryFailures = 0;
let aggregateRecoveredTrades = 0;
let aggregateRecoverySkipped = 0;
const defaultAggregateTradeRecovery: AggregateTradeRecovery = (symbol, fromId, limit, signal) =>
  publicGet<TradePayload[]>("/fapi/v1/aggTrades", { symbol, fromId, limit }, signal);
let aggregateTradeRecovery: AggregateTradeRecovery = defaultAggregateTradeRecovery;

function recordPriceSample(symbol: string, source: ArenaPriceLatencyDiagnostic["source"], price: number | null, _sourceAt: number | null, receivedAt: number): void {
  if (price == null || !Number.isFinite(price) || price <= 0) return;
  const state = states.get(symbol);
  const midpoint = state && state.bid > 0 && state.ask > state.bid ? (state.bid + state.ask) / 2 : null;
  // The exchange clock is not synchronized against the local receipt clock,
  // so their delta cannot be interpreted as one-way source latency.
  const sourceToReceiveMs = null;
  const differenceBps = midpoint != null ? Math.abs(price - midpoint) / midpoint * 10_000 : null;
  const bySource = priceSamplesBySymbol.get(symbol) ?? new Map<ArenaPriceLatencyDiagnostic["source"], PriceSample[]>();
  const samples = bySource.get(source) ?? [];
  samples.push({ sourceToReceiveMs, absoluteDifferenceBpsFromMid: differenceBps });
  if (samples.length > MAX_PRICE_DIAGNOSTIC_SAMPLES) samples.splice(0, samples.length - MAX_PRICE_DIAGNOSTIC_SAMPLES);
  bySource.set(source, samples);
  priceSamplesBySymbol.set(symbol, bySource);
  while (priceSamplesBySymbol.size > 64) priceSamplesBySymbol.delete(priceSamplesBySymbol.keys().next().value!);
}

function percentile(values: number[], quantile: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(quantile * sorted.length) - 1)] ?? null;
}

function summarizePriceSamples(symbol: string): ArenaPriceLatencySummary[] {
  const bySource = priceSamplesBySymbol.get(symbol);
  if (!bySource) return [];
  return [...bySource.entries()].map(([source, samples]) => {
    const latency = samples.map((row) => row.sourceToReceiveMs).filter((value): value is number => value != null);
    const difference = samples.map((row) => row.absoluteDifferenceBpsFromMid).filter((value): value is number => value != null);
    return {
      source,
      sampleCount: samples.length,
      timestampedSampleCount: latency.length,
      medianSourceToReceiveMs: percentile(latency, 0.5),
      p95SourceToReceiveMs: percentile(latency, 0.95),
      medianAbsoluteDifferenceBpsFromMid: percentile(difference, 0.5),
      p95AbsoluteDifferenceBpsFromMid: percentile(difference, 0.95),
    };
  });
}

function persistMarketDiagnostics(records: MarketIntegrityDiagnostic[]): void {
  if (!records.length) return;
  try { appendMarketIntegrityDiagnostics(records); }
  catch (error) { lastError = `시장 무결성 진단 저장 실패: ${error instanceof Error ? error.message : "unknown"}`; }
}

function captureRawTradeDiagnostic(payload: TradePayload, receivedAt: number, kind: MarketIntegrityDiagnostic["kind"] = "trade", extra: Partial<MarketIntegrityDiagnostic> = {}): void {
  const symbol = payload.s?.toUpperCase();
  if (!symbol) return;
  const ring = rawTradeDiagnosticRing.get(symbol) ?? [];
  const row: MarketIntegrityDiagnostic = {
    at: receivedAt,
    kind,
    symbol,
    ...(Number.isSafeInteger(payload.a) ? { aggregateTradeId: payload.a } : {}),
    exchangeEventAt: Number.isSafeInteger(payload.E) ? payload.E! : null,
    exchangeTradeAt: Number.isSafeInteger(payload.T) ? payload.T! : null,
    localReceivedAt: receivedAt,
    feedGeneration: `binance-market-${marketConnectionGeneration}`,
    ...extra,
  };
  ring.push(row);
  if (ring.length > 64) ring.splice(0, ring.length - 64);
  rawTradeDiagnosticRing.set(symbol, ring);
  const lastFlushAt = diagnosticFlushAtBySymbol.get(symbol) ?? 0;
  if (kind !== "trade") {
    persistMarketDiagnostics(ring.slice(-24));
    diagnosticFlushAtBySymbol.set(symbol, receivedAt);
  } else if (receivedAt - lastFlushAt >= DIAGNOSTIC_FLUSH_INTERVAL_MS) {
    persistMarketDiagnostics(ring.slice(-24));
    diagnosticFlushAtBySymbol.set(symbol, receivedAt);
  }
}

function notifyFeed(kind: "open" | "close", socket: "public" | "market"): void {
  const at = Date.now();
  persistMarketDiagnostics([{ at, kind: "connection", connection: kind, socket, feedGeneration: `binance-market-${marketConnectionGeneration}`, reason: lastError ?? undefined }]);
  for (const listener of feedStatusListeners) {
    try {
      listener({ kind, socket, at });
    } catch {
      // A research listener cannot affect the shared feed.
    }
  }
}

export function subscribeArenaFeedStatus(
  listener: (event: { kind: "open" | "close"; socket: "public" | "market"; at: number }) => void,
): () => void {
  feedStatusListeners.add(listener);
  return () => {
    feedStatusListeners.delete(listener);
  };
}

export function arenaFeedClaims(): { production: number; research: number } {
  return { production: productionClaims, research: researchClaims };
}

/** Research tap. The listener must return immediately and must not throw into the feed. */
export function subscribeArenaRawMarket(listener: (raw: string, receivedAt: number) => void): () => void {
  rawListeners.add(listener);
  return () => {
    rawListeners.delete(listener);
  };
}

/** Real public aggregate trades from the existing shared Binance market socket. */
export function subscribeArenaTradeEvents(listener: (event: ArenaTradeEvent) => void): () => void {
  tradeListeners.add(listener);
  return () => { tradeListeners.delete(listener); };
}

/** Real public 1m kline updates from the existing shared Binance market socket. */
export function subscribeArenaKlineEvents(listener: (event: ArenaKlineEvent) => void): () => void {
  klineListeners.add(listener);
  return () => { klineListeners.delete(listener); };
}

function hardCloseSharedSockets(): void {
  wanted = [];
  for (const controller of aggregateRecoveryControllers.values()) controller.abort();
  aggregateRecoveryControllers.clear();
  for (const timer of recoveryResumeTimers.values()) clearTimeout(timer);
  recoveryResumeTimers.clear();
  if (publicSocket) publicSocket.onclose = null;
  if (marketSocket) marketSocket.onclose = null;
  publicSocket?.close();
  marketSocket?.close();
  publicSocket = null;
  marketSocket = null;
  if (publicTimer) clearTimeout(publicTimer);
  if (marketTimer) clearTimeout(marketTimer);
  publicTimer = null;
  marketTimer = null;
}

/** Close the shared sockets only when neither Arena nor research still needs them. */
export function stopArenaMarketSockets(): void {
  productionWantedSymbols = new Set();
  productionClaims = 0;
  reconcileSharedMarketSubscriptions();
}

/** Research retain. Releasing it does not close sockets an Arena session still holds. */
export function retainResearchMarketFeed(symbols: string[]): () => void {
  const claimId = ++nextResearchClaimId;
  researchFeedClaims.set(claimId, new Set(symbols.map((symbol) => symbol.toUpperCase()).filter(Boolean)));
  researchClaims = researchFeedClaims.size;
  reconcileSharedMarketSubscriptions();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    researchFeedClaims.delete(claimId);
    researchClaims = researchFeedClaims.size;
    reconcileSharedMarketSubscriptions();
  };
}

function emptyState(): SymbolState {
  return {
    bid: 0,
    ask: 0,
    bidQty: 0,
    askQty: 0,
    bookUpdateId: 0,
    bookEventAt: 0,
    bookReceivedAt: 0,
    bookSourceAt: null,
    depthBid: null,
    depthAsk: null,
    depthOk: false,
    depthIssue: null,
    depthBids: [],
    depthAsks: [],
    depthEventAt: 0,
    depthReceivedAt: 0,
    depthUpdateId: 0,
    candles: [],
    markPrice: null,
    markPriceAt: null,
    markPriceReceivedAt: null,
    currentKlineEventAt: null,
    currentKlineReceivedAt: null,
    currentKlineOpenAt: null,
    lastTradePrice: null,
    lastTradeEventAt: null,
    lastTradeExchangeAt: null,
    lastTradeReceivedAt: null,
    tradePricePoints: [],
    indexPrice: null,
    fundingRate: null,
    fundingHistoryAvailable: false,
    fundingHistoryFetchedAt: 0,
    fundingHistoryOldestAt: null,
    fundingSettlements: [],
    trades: [],
    seenTrades: [],
    lastAggTradeId: null,
    lastAggTradeAt: null,
  };
}

function stateFor(symbol: string): SymbolState {
  const key = symbol.toUpperCase();
  const current = states.get(key);
  if (current) return current;
  const created = emptyState();
  states.set(key, created);
  return created;
}

function recoveryRangeKey(symbol: string, fromId: number, toId: number): string {
  return `${symbol}:${fromId}-${toId}`;
}

function setAggregateRecoveryRange(
  symbol: string,
  fromId: number,
  toId: number,
  status: AggregateTradeGapStatus,
  attempts: number,
  reason?: string,
  retryAfterMs?: number,
): void {
  const key = recoveryRangeKey(symbol, fromId, toId);
  const prior = aggregateRecoveryRanges.get(key);
  aggregateRecoveryRanges.set(key, {
    symbol, fromId, toId, status, attempts,
    detectedAt: prior?.detectedAt ?? Date.now(),
    updatedAt: Date.now(),
    ...(reason ? { reason } : {}),
  });
  const forSymbol = [...aggregateRecoveryRanges.entries()].filter(([, range]) => range.symbol === symbol);
  while (forSymbol.length > 32) {
    const oldest = forSymbol.shift();
    if (oldest) aggregateRecoveryRanges.delete(oldest[0]);
  }
  const retryable = reason === "symbol_cooldown" || reason === "recovery_already_in_flight"
    || reason === "recovery_weight_budget_exhausted" || reason === "feed_generation_changed" || reason === "binance_rate_limited";
  const terminalUnrecoverable = reason === "recovery_attempts_exhausted" || reason === "recovery_attempts_exhausted_after_rate_limit" || reason === "gap_exceeds_bounded_query"
    || reason === "persisted_gap_exceeds_bounded_query" || reason === "buffer_expired" || reason === "stale_or_invalid_gap";
  const persistedStatus: PersistedMarketRecoveryJob["status"] = status === "recovered" ? "recovered"
    : status === "recovering" ? "recovering"
      : retryable ? "pending"
        : reason === "stale_or_invalid_gap" || reason === "persisted_recovery_expired_48h" ? "expired"
          : terminalUnrecoverable ? "unrecoverable" : "unknown";
  const sequence = tradeSequenceBySymbol.get(symbol);
  try {
    const storedJob = recordMarketRecoveryJob({
      symbol, fromId, toId, lastContiguousId: sequence?.contiguousId ?? fromId - 1,
      detectedAt: prior?.detectedAt ?? Date.now(), feedGeneration: sequence?.generation ?? `binance-market-${marketConnectionGeneration}`,
      attempts, status: persistedStatus,
      retryAt: retryable ? Date.now() + Math.max(AGG_TRADE_RECOVERY_COOLDOWN_MS, retryAfterMs ?? 0) : null,
      lastError: reason ?? null, completedAt: null,
    });
    if (storedJob.status === "pending" && wanted.includes(symbol)) schedulePersistedMarketRecoveryJob(storedJob);
  } catch (error) {
    lastError = `시장 복구 대기열 저장 실패: ${error instanceof Error ? error.message : "unknown"}`;
  }
  persistMarketDiagnostics([{
    at: Date.now(), kind: "recovery", symbol, missingFromId: fromId, missingToId: toId,
    recoveryStatus: persistedStatus, attempt: attempts, feedGeneration: sequence?.generation, reason,
  }]);
}

function advanceSequencePastUnrecoverableGap(symbol: string, toId: number, reason: string): void {
  const sequence = tradeSequenceBySymbol.get(symbol);
  if (!sequence) return;
  const floor = Math.max(sequence.contiguousId ?? 0, sequence.highestObservedId ?? 0, toId);
  sequence.contiguousId = floor;
  for (const id of sequence.buffered.keys()) if (id <= floor) sequence.buffered.delete(id);
  captureRawTradeDiagnostic({ s: symbol, a: floor }, Date.now(), "buffer_expired", {
    missingToId: toId,
    reason: `sequence_rebased_after_unrecoverable_gap:${reason}`,
  });
}

function markGapUnrecoverable(symbol: string, fromId: number, toId: number, attempts: number, reason: string): void {
  setAggregateRecoveryRange(symbol, fromId, toId, "skipped", attempts, reason);
  advanceSequencePastUnrecoverableGap(symbol, toId, reason);
}

function resolveLateArrivingGapId(symbol: string, id: number): void {
  const state = states.get(symbol);
  if (!state) return;
  for (const [key, range] of aggregateRecoveryRanges) {
    if (range.symbol !== symbol || range.status === "recovered" || id < range.fromId || id > range.toId) continue;
    let complete = true;
    for (let missing = range.fromId; missing <= range.toId; missing += 1) {
      if (!state.seenTrades.includes(missing)) { complete = false; break; }
    }
    if (!complete) continue;
    setAggregateRecoveryRange(symbol, range.fromId, range.toId, "recovered", range.attempts, "late_stream_events_completed_range");
    aggregateRecoveredTrades += range.toId - range.fromId + 1;
    aggregateRecoverySuccesses += 1;
    aggregateRecoveryRanges.set(key, { ...range, status: "recovered", updatedAt: Date.now(), reason: "late_stream_events_completed_range" });
  }
}

function reserveAggregateRecoveryWeight(now: number): boolean {
  while (aggregateRecoveryRequestTimes.length && now - aggregateRecoveryRequestTimes[0]! >= 60_000) aggregateRecoveryRequestTimes.shift();
  const currentWeight = aggregateRecoveryRequestTimes.length * AGG_TRADE_RECOVERY_WEIGHT;
  if (currentWeight + AGG_TRADE_RECOVERY_WEIGHT > MAX_AGG_TRADE_RECOVERY_WEIGHT_PER_MINUTE) return false;
  aggregateRecoveryRequestTimes.push(now);
  return true;
}

function delayUnlessAborted(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(false); return; }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(false);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function schedulePersistedMarketRecoveryJob(job: PersistedMarketRecoveryJob): void {
  if (job.status !== "pending" && job.status !== "recovering") return;
  if (!wanted.includes(job.symbol) || recoveryResumeTimers.has(job.id)) return;
  const count = job.toId - job.fromId + 1;
  if (count < 1 || count > MAX_RECOVERABLE_AGG_TRADE_GAP || Date.now() - job.detectedAt > MAX_PERSISTED_RECOVERY_AGE_MS) return;
  const delay = Math.max(0, (job.retryAt ?? Date.now()) - Date.now());
  const timer = setTimeout(() => {
    recoveryResumeTimers.delete(job.id);
    if (!wanted.includes(job.symbol)) return;
    const generation = `binance-market-${marketConnectionGeneration}`;
    stateFor(job.symbol);
    if (!tradeSequenceBySymbol.has(job.symbol)) {
      tradeSequenceBySymbol.set(job.symbol, { contiguousId: job.lastContiguousId, highestObservedId: null, generation, buffered: new Map() });
    }
    setAggregateRecoveryRange(job.symbol, job.fromId, job.toId, "recovering", job.attempts);
    void recoverAggregateTradeGap(job.symbol, job.fromId, count, job.detectedAt, generation, true, job.attempts);
  }, delay);
  timer.unref?.();
  recoveryResumeTimers.set(job.id, timer);
}

function rows(value: Array<[string, string]> | undefined): Array<[number, number]> {
  return (value ?? [])
    .map(([price, qty]) => [Number(price), Number(qty)] as [number, number])
    .filter(([price, qty]) => price > 0 && qty >= 0);
}

function applyBook(payload: BookPayload): void {
  const symbol = payload.s?.toUpperCase();
  if (!symbol || !wanted.includes(symbol)) return;
  const updateId = payload.u ?? 0;
  const state = stateFor(symbol);
  if (updateId > 0 && updateId <= state.bookUpdateId) {
    droppedBookUpdates += 1;
    return;
  }
  const bid = Number(payload.b);
  const ask = Number(payload.a);
  if (!(bid > 0) || !(ask > bid)) return;
  const receivedAt = Date.now();
  state.bookUpdateId = updateId;
  state.bid = bid;
  state.ask = ask;
  state.bidQty = Number(payload.B);
  state.askQty = Number(payload.A);
  state.bookSourceAt = Number.isSafeInteger(payload.E) && payload.E! > 0 ? payload.E! : null;
  state.bookEventAt = payload.E ?? Date.now();
  state.bookReceivedAt = receivedAt;
  recordPriceSample(symbol, "best_bid", bid, state.bookSourceAt, receivedAt);
  recordPriceSample(symbol, "best_ask", ask, state.bookSourceAt, receivedAt);
  recordPriceSample(symbol, "midpoint", (bid + ask) / 2, state.bookSourceAt, receivedAt);
  appliedBookUpdates += 1;
}

function applyDepth(payload: DepthPayload): void {
  const symbol = payload.s?.toUpperCase();
  if (!symbol || !wanted.includes(symbol)) return;
  const bids = rows(payload.b ?? payload.bids);
  const asks = rows(payload.a ?? payload.asks);
  const assessment = assessBook(bids, asks);
  const state = stateFor(symbol);
  state.depthBids = assessment.ok ? bids : [];
  state.depthAsks = assessment.ok ? asks : [];
  state.depthEventAt = payload.E ?? Date.now();
  state.depthReceivedAt = Date.now();
  state.depthUpdateId = (payload as DepthPayload & { u?: number }).u ?? state.depthUpdateId;
  state.depthBid = bids.reduce((sum, row) => sum + row[1], 0);
  state.depthAsk = asks.reduce((sum, row) => sum + row[1], 0);
  state.depthOk = assessment.ok;
  state.depthIssue = assessment.issue;
  if (assessment.ok && state.bookReceivedAt === 0) {
    state.bid = bids[0]?.[0] ?? 0;
    state.ask = asks[0]?.[0] ?? 0;
    state.bidQty = bids[0]?.[1] ?? 0;
    state.askQty = asks[0]?.[1] ?? 0;
    state.bookEventAt = payload.E ?? Date.now();
    state.bookSourceAt = Number.isSafeInteger(payload.E) && payload.E! > 0 ? payload.E! : null;
    state.bookReceivedAt = Date.now();
    recordPriceSample(symbol, "best_bid", state.bid, state.bookSourceAt, state.bookReceivedAt);
    recordPriceSample(symbol, "best_ask", state.ask, state.bookSourceAt, state.bookReceivedAt);
    recordPriceSample(symbol, "midpoint", (state.bid + state.ask) / 2, state.bookSourceAt, state.bookReceivedAt);
  }
}

function applyContiguousTrade(payload: TradePayload, recovered = false): boolean {
  const symbol = payload.s?.toUpperCase();
  if (!symbol || !wanted.includes(symbol)) return false;
  const id = payload.a ?? 0;
  const state = stateFor(symbol);
  if (id > 0 && state.seenTrades.includes(id)) {
    droppedTrades += 1;
    captureRawTradeDiagnostic(payload, Date.now(), "duplicate", { reason: "already_applied_trade_id" });
    return false;
  }
  const qty = Number(payload.q);
  const price = Number(payload.p);
  if (!(qty > 0) || !Number.isFinite(qty) || !(price > 0) || !Number.isFinite(price)) return false;
  const localReceivedAt = Date.now();
  state.seenTrades.push(id);
  if (state.seenTrades.length > 400) state.seenTrades.splice(0, 200);
  const generation = `binance-market-${marketConnectionGeneration}`;
  const tradeAt = payload.T ?? payload.E ?? Date.now();
  const buy = payload.m === true ? 0 : qty;
  const sell = payload.m === true ? qty : 0;
  appliedTrades += 1;
  // Recovered events carry exchange trade time. Only genuinely recent recovered
  // trades may enter the rolling feature window; older rows repair candles only.
  const flowAt = recovered ? tradeAt : payload.E ?? Date.now();
  if (!recovered || flowAt >= Date.now() - 6_000) state.trades.push({ at: flowAt, buy, sell, id });
  const cutoff = Date.now() - 8_000;
  state.trades = state.trades.filter((trade) => trade.at >= cutoff);
  if (id > 0) {
    if (state.lastAggTradeId == null || id >= state.lastAggTradeId) {
      state.lastAggTradeId = id;
      state.lastAggTradeAt = tradeAt;
      state.lastTradePrice = price;
      state.lastTradeEventAt = Number.isSafeInteger(payload.E) ? payload.E! : null;
      state.lastTradeExchangeAt = Number.isSafeInteger(payload.T) ? payload.T! : null;
      state.lastTradeReceivedAt = localReceivedAt;
    }
    const point = {
      at: tradeAt,
      price,
      quantity: qty,
      id,
      exchangeEventAt: Number.isSafeInteger(payload.E) ? payload.E! : null,
      receivedAt: localReceivedAt,
    };
    let index = state.tradePricePoints.length;
    while (index > 0) {
      const previous = state.tradePricePoints[index - 1]!;
      if (previous.at < point.at || (previous.at === point.at && previous.id <= id)) break;
      index -= 1;
    }
    state.tradePricePoints.splice(index, 0, point);
    recordPriceSample(symbol, "aggregate_trade", price, Number.isSafeInteger(payload.E) && payload.E! > 0 ? payload.E! : null, localReceivedAt);
    const priceCutoff = Date.now() - TRADE_PRICE_HISTORY_MS;
    while (state.tradePricePoints.length && (state.tradePricePoints[0]!.at < priceCutoff || state.tradePricePoints.length > MAX_TRADE_PRICE_POINTS)) {
      state.tradePricePoints.shift();
    }
    const event: ArenaTradeEvent = {
      id: `binance:${symbol}:${id}`,
      sequence: id,
      symbol,
      eventTime: tradeAt,
      receivedAt: Date.now(),
      price,
      quantity: qty,
      aggressor: payload.m === true ? "sell" : "buy",
      source: "binance-public",
      generation,
    };
    let history = publicCandleHistory.get(symbol);
    if (!history) {
      history = { generation: event.generation, accumulator: new ArenaCandleAccumulator({ maxCandles: 600, maxSeen: 20_000, allowGenerationContinuity: true }) };
      publicCandleHistory.set(symbol, history);
      while (publicCandleHistory.size > 32) publicCandleHistory.delete(publicCandleHistory.keys().next().value!);
    }
    history.generation = event.generation;
    history.accumulator.add(event);
    for (const listener of tradeListeners) {
      try { listener(event); } catch { /* A chart subscriber cannot interrupt public market processing. */ }
    }
    captureRawTradeDiagnostic(payload, Date.now(), "trade");
    return true;
  }
  return false;
}

function drainBufferedTrades(symbol: string, sequence: SymbolTradeSequence): void {
  while (sequence.contiguousId != null) {
    const nextId = sequence.contiguousId + 1;
    const buffered = sequence.buffered.get(nextId);
    if (buffered) {
      sequence.buffered.delete(nextId);
      if (stateFor(symbol).seenTrades.includes(nextId) || applyContiguousTrade(buffered.payload)) {
        sequence.contiguousId = nextId;
        continue;
      }
      break;
    }
    // Out-of-order events may be visible in the chart/feed before their gap
    // is repaired. Once the missing IDs arrive, advance continuity without
    // applying that already-counted event twice.
    if (stateFor(symbol).seenTrades.includes(nextId)) sequence.contiguousId = nextId;
    else break;
  }
}

function expireOutOfOrderTrades(symbol: string, sequence: SymbolTradeSequence, now: number): void {
  for (const [id, buffered] of sequence.buffered) {
    if (now - buffered.receivedAt <= OUT_OF_ORDER_BUFFER_TTL_MS) continue;
    sequence.buffered.delete(id);
    captureRawTradeDiagnostic(buffered.payload, now, "buffer_expired", { reason: "out_of_order_buffer_ttl" });
    if (sequence.contiguousId != null && id > sequence.contiguousId + 1) {
    markGapUnrecoverable(symbol, sequence.contiguousId + 1, id - 1, 0, "buffer_expired");
    }
  }
}

function ingestAggregateTrade(payload: TradePayload, recovered = false): void {
  const symbol = payload.s?.toUpperCase();
  const id = payload.a ?? 0;
  const receivedAt = Date.now();
  if (!symbol || !wanted.includes(symbol) || !Number.isSafeInteger(id) || id <= 0) return;
  const state = stateFor(symbol);
  const generation = `binance-market-${marketConnectionGeneration}`;
  let sequence = tradeSequenceBySymbol.get(symbol);
  if (!sequence) {
    sequence = { contiguousId: null, highestObservedId: null, generation, buffered: new Map() };
    tradeSequenceBySymbol.set(symbol, sequence);
  }
  if (sequence.generation !== generation) {
    if (sequence.buffered.size > 0) {
      const bufferedIds = [...sequence.buffered.keys()].sort((a, b) => a - b);
      const fromId = Math.max(1, (sequence.contiguousId ?? bufferedIds[0]! - 1) + 1);
      setAggregateRecoveryRange(symbol, fromId, bufferedIds[bufferedIds.length - 1]!, "unresolved", 0, "feed_generation_changed");
      for (const buffered of sequence.buffered.values()) captureRawTradeDiagnostic(buffered.payload, receivedAt, "buffer_expired", { reason: "feed_generation_changed" });
      sequence.buffered.clear();
    }
    sequence.contiguousId = Math.max(sequence.contiguousId ?? 0, sequence.highestObservedId ?? 0);
    sequence.generation = generation;
  }
  expireOutOfOrderTrades(symbol, sequence, receivedAt);
  if (state.seenTrades.includes(id) || sequence.buffered.has(id)) {
    droppedTrades += 1;
    captureRawTradeDiagnostic(payload, receivedAt, "duplicate", { reason: sequence.buffered.has(id) ? "already_buffered_trade_id" : "already_applied_trade_id" });
    return;
  }
  sequence.highestObservedId = Math.max(sequence.highestObservedId ?? id, id);
  if (sequence.contiguousId == null) {
    if (applyContiguousTrade(payload, recovered)) sequence.contiguousId = id;
    return;
  }
  if (id <= sequence.contiguousId) {
    const insideKnownGap = [...aggregateRecoveryRanges.values()].some((range) => range.symbol === symbol
      && range.status !== "recovered" && id >= range.fromId && id <= range.toId);
    if (insideKnownGap && applyContiguousTrade(payload, true)) {
      captureRawTradeDiagnostic(payload, receivedAt, "out_of_order", { reason: "late_event_applied_once_to_event_time_history" });
      resolveLateArrivingGapId(symbol, id);
    } else {
      droppedTrades += 1;
      captureRawTradeDiagnostic(payload, receivedAt, "out_of_order", { reason: "older_than_confirmed_contiguous_id" });
    }
    return;
  }
  if (id === sequence.contiguousId + 1) {
    if (applyContiguousTrade(payload, recovered)) sequence.contiguousId = id;
    drainBufferedTrades(symbol, sequence);
    const remaining = [...sequence.buffered.keys()].sort((a, b) => a - b);
    const firstBufferedId = remaining[0];
    if (firstBufferedId != null && firstBufferedId > sequence.contiguousId + 1) {
      const fromId = sequence.contiguousId + 1;
      const toId = firstBufferedId - 1;
      setAggregateRecoveryRange(symbol, fromId, toId, "recovering", 0);
      void recoverAggregateTradeGap(symbol, fromId, toId - fromId + 1, payload.T ?? payload.E ?? receivedAt, generation);
    }
    return;
  }
  if (sequence.buffered.size >= MAX_OUT_OF_ORDER_BUFFER) {
    captureRawTradeDiagnostic(payload, receivedAt, "buffer_overflow", { missingFromId: sequence.contiguousId + 1, missingToId: id, reason: "bounded_buffer_full_including_current_trade" });
    const fromId = sequence.contiguousId + 1;
    // Keep the latest observed event available to the chart while recovery is
    // constrained to the actually missing range.
    applyContiguousTrade(payload);
    const count = id - sequence.contiguousId - 1;
    if (count <= MAX_RECOVERABLE_AGG_TRADE_GAP) void recoverAggregateTradeGap(symbol, fromId, count, payload.T ?? payload.E ?? receivedAt, generation);
    else markGapUnrecoverable(symbol, fromId, id - 1, 0, "gap_exceeds_bounded_query");
    return;
  }
  sequence.buffered.set(id, { payload, receivedAt, generation });
  // The observed quote/candle may advance immediately, but data-quality
  // remains marked incomplete until the missing contiguous range is proved.
  applyContiguousTrade(payload);
  captureRawTradeDiagnostic(payload, receivedAt, "out_of_order", { missingFromId: sequence.contiguousId + 1, missingToId: id - 1, reason: "waiting_for_contiguous_sequence" });
  const fromId = sequence.contiguousId + 1;
  const toId = id - 1;
  const count = toId - fromId + 1;
  if (count <= 0) { drainBufferedTrades(symbol, sequence); return; }
  if (count <= MAX_RECOVERABLE_AGG_TRADE_GAP) {
    setAggregateRecoveryRange(symbol, fromId, toId, "recovering", 0);
    void recoverAggregateTradeGap(symbol, fromId, count, payload.T ?? payload.E ?? receivedAt, generation);
  } else {
    aggregateRecoverySkipped += 1;
    markGapUnrecoverable(symbol, fromId, toId, 0, "gap_exceeds_bounded_query");
  }
}

async function recoverAggregateTradeGap(symbol: string, fromId: number, count: number, tradeAt: number, generation: string, historicalResume = false, priorAttempts = 0): Promise<void> {
  const now = Date.now();
  const state = states.get(symbol);
  const allowedAge = historicalResume ? MAX_PERSISTED_RECOVERY_AGE_MS : MAX_RECOVERY_EVENT_AGE_MS;
  if (!state || generation !== `binance-market-${marketConnectionGeneration}` || !wanted.includes(symbol)
    || !Number.isSafeInteger(fromId) || fromId <= 0 || !Number.isSafeInteger(count) || count < 1 || count > MAX_RECOVERABLE_AGG_TRADE_GAP
    || now - tradeAt > allowedAge || tradeAt - now > 2_000) {
      aggregateRecoverySkipped += 1;
    markGapUnrecoverable(symbol, fromId, fromId + count - 1, 0, "stale_or_invalid_gap");
    return;
  }
  const previousAttempt = aggregateRecoveryLastAttempt.get(symbol);
  if (aggregateRecoveryControllers.has(symbol) || (previousAttempt != null && now - previousAttempt < AGG_TRADE_RECOVERY_COOLDOWN_MS)) {
    aggregateRecoverySkipped += 1;
    setAggregateRecoveryRange(symbol, fromId, fromId + count - 1, "unresolved", priorAttempts, aggregateRecoveryControllers.has(symbol) ? "recovery_already_in_flight" : "symbol_cooldown");
    return;
  }
  const controller = new AbortController();
  aggregateRecoveryControllers.set(symbol, controller);
  aggregateRecoveryLastAttempt.set(symbol, now);
  let attempts = 0;
  try {
    for (let attempt = priorAttempts + 1; attempt <= MAX_AGG_TRADE_RECOVERY_ATTEMPTS; attempt += 1) {
      if (controller.signal.aborted || generation !== `binance-market-${marketConnectionGeneration}` || !wanted.includes(symbol)) {
        aggregateRecoverySkipped += 1;
        setAggregateRecoveryRange(symbol, fromId, fromId + count - 1, "unresolved", attempts, "feed_generation_changed");
        return;
      }
      if (!reserveAggregateRecoveryWeight(Date.now())) {
        aggregateRecoverySkipped += 1;
        setAggregateRecoveryRange(symbol, fromId, fromId + count - 1, "unresolved", attempts, "recovery_weight_budget_exhausted");
        return;
      }
      attempts = attempt;
      aggregateRecoveryRequests += 1;
      setAggregateRecoveryRange(symbol, fromId, fromId + count - 1, "recovering", attempts);
      try {
        const rows = await aggregateTradeRecovery(symbol, fromId, count, controller.signal);
        if (controller.signal.aborted || generation !== `binance-market-${marketConnectionGeneration}` || !wanted.includes(symbol)) {
          aggregateRecoverySkipped += 1;
          setAggregateRecoveryRange(symbol, fromId, fromId + count - 1, "unresolved", attempts, "feed_generation_changed");
          return;
        }
        const valid = Array.isArray(rows) && rows.length === count && rows.every((row, index) => {
          const expectedId = fromId + index;
          const rowSymbol = row.s?.toUpperCase();
          return row.a === expectedId && (rowSymbol == null || rowSymbol === symbol)
            && Number.isSafeInteger(row.T) && Number.isFinite(Number(row.p)) && Number(row.p) > 0
            && Number.isFinite(Number(row.q)) && Number(row.q) > 0 && typeof row.m === "boolean";
        });
        if (valid) {
          // Apply only a complete contiguous response. Do not route repaired
          // rows through the gap detector: that would launch nested requests
          // while this range is already being recovered.
          let sequence = tradeSequenceBySymbol.get(symbol);
          if (!sequence) {
            sequence = { contiguousId: fromId - 1, highestObservedId: null, generation, buffered: new Map() };
            tradeSequenceBySymbol.set(symbol, sequence);
          }
          if (sequence.contiguousId == null && historicalResume) sequence.contiguousId = fromId - 1;
          let contiguous = true;
          for (const row of rows) {
            const id = row.a ?? 0;
            if (!stateFor(symbol).seenTrades.includes(id) && !applyContiguousTrade({ ...row, s: symbol }, true)) {
              contiguous = false;
              break;
            }
            if (id > (sequence.contiguousId ?? 0) + 1) contiguous = false;
            if (id === (sequence.contiguousId ?? 0) + 1) sequence.contiguousId = id;
            sequence.highestObservedId = Math.max(sequence.highestObservedId ?? id, id);
            drainBufferedTrades(symbol, sequence);
          }
          const fullyApplied = rows.every((row) => stateFor(symbol).seenTrades.includes(row.a ?? 0));
          if (!contiguous || !fullyApplied) {
            setAggregateRecoveryRange(symbol, fromId, fromId + count - 1, "unresolved", attempts, "recovered_rows_not_contiguous_with_current_state");
            return;
          }
          aggregateRecoverySuccesses += 1;
          aggregateRecoveredTrades += count;
          setAggregateRecoveryRange(symbol, fromId, fromId + count - 1, "recovered", attempts);
          return;
        }
      } catch (error) {
        if (controller.signal.aborted) {
          aggregateRecoverySkipped += 1;
          setAggregateRecoveryRange(symbol, fromId, fromId + count - 1, "unresolved", attempts, "recovery_canceled");
          return;
        }
        if (error instanceof BinanceHttpError && (error.status === 418 || error.status === 429)) {
          if (attempts >= MAX_AGG_TRADE_RECOVERY_ATTEMPTS) {
            markGapUnrecoverable(symbol, fromId, fromId + count - 1, attempts, "recovery_attempts_exhausted_after_rate_limit");
            return;
          }
          const retryAfterMs = Math.max(AGG_TRADE_RECOVERY_COOLDOWN_MS, error.retryAfterMs ?? 0);
          setAggregateRecoveryRange(symbol, fromId, fromId + count - 1, "unresolved", attempts, "binance_rate_limited", retryAfterMs);
          return;
        }
      }
      aggregateRecoveryFailures += 1;
      if (attempt < MAX_AGG_TRADE_RECOVERY_ATTEMPTS && await delayUnlessAborted(AGG_TRADE_RECOVERY_RETRY_DELAY_MS * attempt, controller.signal)) continue;
      break;
    }
    markGapUnrecoverable(symbol, fromId, fromId + count - 1, attempts, "recovery_attempts_exhausted");
  } finally {
    if (aggregateRecoveryControllers.get(symbol) === controller) aggregateRecoveryControllers.delete(symbol);
  }
}

function resumePersistedMarketRecoveryJobs(): void {
  let jobs: PersistedMarketRecoveryJob[];
  try { jobs = listMarketRecoveryJobs(); }
  catch (error) { lastError = `저장된 시장 복구 작업을 읽지 못했습니다: ${error instanceof Error ? error.message : "unknown"}`; return; }
  const recentBySymbol = new Map<string, PersistedMarketRecoveryJob[]>();
  for (const job of jobs) {
    if (!wanted.includes(job.symbol)) continue;
    const rows = recentBySymbol.get(job.symbol) ?? [];
    rows.push(job);
    recentBySymbol.set(job.symbol, rows);
  }
  for (const [symbol, rows] of recentBySymbol) {
    for (const job of rows.sort((a, b) => b.detectedAt - a.detectedAt).slice(0, 32)) {
      const status: AggregateTradeGapStatus = job.status === "recovered" ? "recovered"
        : job.status === "pending" || job.status === "recovering" ? "recovering"
          : job.status === "expired" || job.status === "cancelled" ? "skipped" : "unresolved";
      aggregateRecoveryRanges.set(recoveryRangeKey(symbol, job.fromId, job.toId), {
        symbol, fromId: job.fromId, toId: job.toId, status, attempts: job.attempts,
        detectedAt: job.detectedAt, updatedAt: job.updatedAt,
        ...(job.lastError ? { reason: job.lastError } : {}),
      });
    }
    const symbolRanges = [...aggregateRecoveryRanges.entries()].filter(([, range]) => range.symbol === symbol);
    while (symbolRanges.length > 32) {
      const old = symbolRanges.shift();
      if (old) aggregateRecoveryRanges.delete(old[0]);
    }
  }
  for (const job of jobs) {
    if (job.status !== "pending" && job.status !== "recovering") continue;
    const count = job.toId - job.fromId + 1;
    if (Date.now() - job.detectedAt > MAX_PERSISTED_RECOVERY_AGE_MS) {
      setAggregateRecoveryRange(job.symbol, job.fromId, job.toId, "skipped", job.attempts, "persisted_recovery_expired_48h");
      continue;
    }
    if (count < 1 || count > MAX_RECOVERABLE_AGG_TRADE_GAP) {
      markGapUnrecoverable(job.symbol, job.fromId, job.toId, job.attempts, "persisted_gap_exceeds_bounded_query");
      continue;
    }
    if (!wanted.includes(job.symbol)) continue;
    schedulePersistedMarketRecoveryJob(job);
  }
}

function applyKline(payload: KlinePayload): void {
  const symbol = payload.s?.toUpperCase();
  const kline = payload.k;
  if (!symbol || !kline || !wanted.includes(symbol)) return;
  const candle: CandleBar = {
    time: kline.t ?? 0,
    open: Number(kline.o),
    high: Number(kline.h),
    low: Number(kline.l),
    close: Number(kline.c),
    volume: Number(kline.v),
    takerBuy: Number(kline.V),
  };
  if (!(candle.close > 0)) return;
  const state = stateFor(symbol);
  state.currentKlineEventAt = Number.isSafeInteger((payload as KlinePayload & { E?: number }).E)
    ? (payload as KlinePayload & { E?: number }).E!
    : null;
  state.currentKlineReceivedAt = Date.now();
  state.currentKlineOpenAt = Number.isSafeInteger(kline.t) ? kline.t! : null;
  const index = state.candles.findIndex((item) => item.time === candle.time);
  if (index >= 0) state.candles[index] = candle;
  else state.candles.push(candle);
  state.candles = state.candles.slice(-180);
  recordPriceSample(symbol, "candle_close", candle.close, state.currentKlineEventAt, state.currentKlineReceivedAt);
  if (klineListeners.size > 0) {
    const klineEvent: ArenaKlineEvent = {
      symbol,
      openTime: candle.time,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: candle.volume,
      eventTime: state.currentKlineEventAt,
      receivedAt: state.currentKlineReceivedAt,
    };
    for (const listener of klineListeners) {
      try {
        listener(klineEvent);
      } catch {
        // A listener error must not stop the shared Binance market socket.
      }
    }
  }
}

function applyMark(payload: MarkPayload): void {
  const symbol = payload.s?.toUpperCase();
  if (!symbol || !wanted.includes(symbol)) return;
  const state = stateFor(symbol);
  const mark = Number(payload.p);
  const index = Number(payload.i);
  const funding = Number(payload.r);
  state.markPrice = Number.isFinite(mark) ? mark : null;
  state.markPriceAt = Number.isSafeInteger(payload.E) && payload.E! > 0 ? payload.E! : null;
  state.markPriceReceivedAt = Date.now();
  state.indexPrice = Number.isFinite(index) ? index : null;
  state.fundingRate = Number.isFinite(funding) ? funding : null;
  recordPriceSample(symbol, "mark_price", state.markPrice, state.markPriceAt, state.markPriceReceivedAt);
}

function handleMessage(raw: unknown): void {
  const text = typeof raw === "string" ? raw : "";
  if (!text) return;
  if (rawListeners.size > 0) {
    const receivedAt = Date.now();
    for (const listener of rawListeners) {
      try {
        listener(text, receivedAt);
      } catch {
        // A research listener must not stop the live book.
      }
    }
  }
  let parsed: { data?: Record<string, unknown> } & Record<string, unknown>;
  try {
    parsed = JSON.parse(text) as { data?: Record<string, unknown> } & Record<string, unknown>;
  } catch {
    return;
  }
  const data = (parsed.data ?? parsed) as { e?: string };
  if (data.e === "bookTicker") applyBook(data as BookPayload);
  else if (data.e === "depthUpdate") applyDepth(data as DepthPayload);
  else if (data.e === "aggTrade") ingestAggregateTrade(data as TradePayload);
  else if (data.e === "kline") applyKline(data as KlinePayload);
  else if (data.e === "markPriceUpdate") applyMark(data as MarkPayload);
}

function urls(symbols: string[]): { publicUrl: string; marketUrl: string } {
  const names = symbols.map((symbol) => symbol.toLowerCase());
  const publicStreams = names.flatMap((name) => [`${name}@bookTicker`, `${name}@depth10@500ms`]).join("/");
  const marketStreams = names.flatMap((name) => [`${name}@aggTrade`, `${name}@kline_1m`, `${name}@markPrice@1s`]).join("/");
  return {
    publicUrl: `wss://fstream.binance.com/public/stream?streams=${publicStreams}`,
    marketUrl: `wss://fstream.binance.com/market/stream?streams=${marketStreams}`,
  };
}

const labReconnectDelays = new WeakMap<SocketLike, number>();

function schedule(kind: "public" | "market", delayOverride?: number): void {
  const timer = kind === "public" ? publicTimer : marketTimer;
  if (timer || wanted.length === 0) return;
  const attempts = kind === "public" ? publicAttempts : marketAttempts;
  const delay = delayOverride ?? Math.min(15_000, reconnectDelay * 2 ** attempts);
  const next = setTimeout(() => {
    if (kind === "public") publicTimer = null;
    else marketTimer = null;
    openSocket(kind);
  }, delay);
  if (kind === "public") publicTimer = next;
  else marketTimer = next;
}

function openSocket(kind: "public" | "market"): void {
  if (wanted.length === 0) return;
  if (
    process.env.NEXT_PHASE === "phase-production-build" ||
    process.env.npm_lifecycle_event === "build"
  ) {
    return;
  }
  const current = kind === "public" ? publicSocket : marketSocket;
  if (current) return;
  if (socketFactory === defaultSocketFactory) {
    const policy = evaluateExternalSideEffectPolicy("public_market_data");
    if (!policy.allowed) {
      lastError = `${policy.code}: ${policy.messageKo}`;
      return;
    }
    recordActualOutboundTransportInvocation("public_market_data");
  }
  const pair = urls(wanted);
  const socket = socketFactory(kind === "public" ? pair.publicUrl : pair.marketUrl);
  if (kind === "public") {
    publicSocket = socket;
    openedPublic += 1;
  } else {
    marketSocket = socket;
    openedMarket += 1;
    for (const controller of aggregateRecoveryControllers.values()) controller.abort();
    aggregateRecoveryControllers.clear();
    marketConnectionGeneration += 1;
  }
  socket.onmessage = (event) => handleMessage(event.data);
  socket.onopen = () => {
    if (kind === "public") publicAttempts = 0;
    else marketAttempts = 0;
    lastError = null;
    notifyFeed("open", kind);
  };
  socket.onerror = () => {
    lastError = "바이낸스 공개 시세 소켓에 오류가 있습니다. 가짜 가격으로 바꾸지 않습니다.";
  };
  socket.onclose = () => {
    if (kind === "public" && publicSocket === socket) publicSocket = null;
    if (kind === "market" && marketSocket === socket) marketSocket = null;
    if (kind === "public") publicAttempts += 1;
    else marketAttempts += 1;
    lastError = "바이낸스 공개 시세 소켓이 끊겼습니다. 재연결을 기다립니다.";
    notifyFeed("close", kind);
    schedule(kind, labReconnectDelays.get(socket));
  };
}

function startSharedSockets(symbols: string[]): void {
  const next = [...new Set(symbols.map((symbol) => symbol.toUpperCase()))].sort();
  if (next.length === 0) {
    if (productionClaims === 0 && researchClaims === 0) hardCloseSharedSockets();
    return;
  }
  if (next.join(",") === wanted.join(",") && (publicSocket || publicTimer) && (marketSocket || marketTimer)) return;
  wanted = next;
  if (publicSocket) {
    publicSocket.onclose = null;
    publicSocket.close();
  }
  if (marketSocket) {
    marketSocket.onclose = null;
    marketSocket.close();
  }
  publicSocket = null;
  marketSocket = null;
  if (publicTimer) clearTimeout(publicTimer);
  if (marketTimer) clearTimeout(marketTimer);
  publicTimer = null;
  marketTimer = null;
  publicAttempts = 0;
  marketAttempts = 0;
  openSocket("public");
  openSocket("market");
  resumePersistedMarketRecoveryJobs();
}

function sharedClaimedSymbols(): string[] {
  return [...new Set([
    ...productionWantedSymbols,
    ...[...researchFeedClaims.values()].flatMap((claim) => [...claim]),
    ...[...virtualFeedClaims.values()].flatMap((claim) => [...claim.symbols]),
  ])].sort();
}

/** A virtual session owns a public-feed claim, not an exchange account. */
export function releaseArenaVirtualFeed(claimId: string): void {
  if (virtualFeedClaims.delete(claimId)) reconcileSharedMarketSubscriptions();
}

export function pruneArenaVirtualFeeds(active: ReadonlySet<string>, now: number): void {
  let changed = false;
  for (const [id, claim] of virtualFeedClaims) {
    // A start may be fetching its first quote before the session is persisted.
    if (!active.has(id) && now - claim.touchedAt > 60_000) {
      virtualFeedClaims.delete(id);
      changed = true;
    }
  }
  if (changed) reconcileSharedMarketSubscriptions();
}

function reconcileSharedMarketSubscriptions(): void {
  productionClaims = productionWantedSymbols.size > 0 ? 1 : 0;
  researchClaims = researchFeedClaims.size;
  const symbols = sharedClaimedSymbols();
  if (symbols.length) startSharedSockets(symbols);
  else hardCloseSharedSockets();
}

export function ensureArenaMarketSockets(symbols: string[]): void {
  const next = [...new Set(symbols.map((symbol) => symbol.toUpperCase()))].sort();
  productionWantedSymbols = new Set(next);
  reconcileSharedMarketSubscriptions();
}

async function refreshListed(): Promise<void> {
  if (Date.now() - listedAt < 5 * 60_000 && listed.size > 0) return;
  const info = await publicGet<{ symbols?: Array<{ symbol?: string; status?: string; contractType?: string; quoteAsset?: string }> }>("/fapi/v1/exchangeInfo");
  listed = new Set(
    (info.symbols ?? [])
      .filter((item) => item.status === "TRADING" && item.contractType === "PERPETUAL" && item.quoteAsset === "USDT")
      .map((item) => item.symbol ?? "")
      .filter(Boolean),
  );
  listedAt = Date.now();
}

function candlesFrom(klines: BinanceKline[]): CandleBar[] {
  return klines.map((kline) => ({
    time: kline[0],
    open: Number(kline[1]),
    high: Number(kline[2]),
    low: Number(kline[3]),
    close: Number(kline[4]),
    volume: Number(kline[5]),
    takerBuy: Number(kline[9]),
  })).filter((candle) => candle.close > 0);
}

async function bootstrap(symbols: string[]): Promise<void> {
  const missing = symbols.filter((symbol) => !seeded.has(symbol));
  if (missing.length === 0) return;
  const premiums = await publicGet<BinancePremiumIndex[]>("/fapi/v1/premiumIndex").catch(() => []);
  const bySymbol = new Map(premiums.map((item) => [item.symbol, item]));
  await Promise.all(missing.map(async (symbol) => {
    try {
      const klines = await publicGet<BinanceKline[]>("/fapi/v1/klines", { symbol, interval: "1m", limit: 60 });
      const state = stateFor(symbol);
      if (state.candles.length === 0) state.candles = candlesFrom(klines);
      const premium = bySymbol.get(symbol);
      if (premium) {
        state.markPrice = Number(premium.markPrice);
        state.indexPrice = Number(premium.indexPrice);
        state.fundingRate = Number(premium.lastFundingRate);
      }
      seeded.add(symbol);
    } catch {
      seeded.delete(symbol);
    }
  }));
}

const FUNDING_HISTORY_REFRESH_MS = 60_000;

async function refreshFundingHistory(symbols: string[], now: number): Promise<void> {
  await Promise.all(symbols.map(async (symbol) => {
    const state = stateFor(symbol);
    if (now - state.fundingHistoryFetchedAt < FUNDING_HISTORY_REFRESH_MS) return;
    state.fundingHistoryFetchedAt = now;
    try {
      const rows = await publicGet<BinanceFundingRateHistory[]>("/fapi/v1/fundingRate", { symbol, limit: 100 });
      const valid = rows.filter((row) => row.symbol === symbol && Number.isFinite(row.fundingTime)
        && Number.isFinite(Number(row.fundingRate)) && Number(row.markPrice) > 0)
        .map((row) => ({
          symbol: row.symbol,
          fundingTime: row.fundingTime,
          fundingRate: Number(row.fundingRate),
          markPrice: Number(row.markPrice),
          ...(row.rateType ? { rateType: row.rateType } : {}),
        }))
        .sort((left, right) => left.fundingTime - right.fundingTime);
      state.fundingSettlements = valid;
      state.fundingHistoryOldestAt = valid[0]?.fundingTime ?? null;
      state.fundingHistoryAvailable = true;
    } catch {
      state.fundingHistoryAvailable = false;
    }
  }));
}

function flow(state: SymbolState, now: number): { buy: number | null; sell: number | null; previous: number | null } {
  const recent = state.trades.filter((trade) => trade.at >= now - 3_000);
  const prior = state.trades.filter((trade) => trade.at < now - 3_000 && trade.at >= now - 6_000);
  if (recent.length === 0) return { buy: null, sell: null, previous: null };
  const buy = recent.reduce((sum, trade) => sum + trade.buy, 0);
  const sell = recent.reduce((sum, trade) => sum + trade.sell, 0);
  const priorBuy = prior.reduce((sum, trade) => sum + trade.buy, 0);
  const priorSell = prior.reduce((sum, trade) => sum + trade.sell, 0);
  const previous = priorBuy + priorSell > 0 ? (priorBuy - priorSell) / (priorBuy + priorSell) : null;
  return { buy, sell, previous };
}

/** Candles already fetched for the shared feed. A missing book does not drop them. */
export function arenaBootstrappedCandles(symbols: string[]): Array<{ symbol: string; candles: CandleBar[] }> {
  const rows: Array<{ symbol: string; candles: CandleBar[] }> = [];
  for (const symbol of symbols) {
    const state = states.get(symbol.toUpperCase());
    if (!state || state.candles.length === 0) continue;
    rows.push({ symbol: symbol.toUpperCase(), candles: state.candles.slice() });
  }
  return rows;
}

/** Bounded public Binance sub-minute history shared across paper sessions. */
export function snapshotArenaPublicCandles(symbol: string, interval: ArenaChartInterval): CandleBar[] {
  return publicCandleHistory.get(symbol.toUpperCase())?.accumulator.snapshot(interval) ?? [];
}

export function snapshotArenaMarkets(symbols: string[], now: number): SymbolMarket[] {
  const markets: SymbolMarket[] = [];
  for (const symbol of symbols) {
    const state = states.get(symbol);
    if (!state || !(state.bid > 0) || !(state.ask > state.bid)) continue;
    const age = now - state.bookReceivedAt;
    const fresh = age <= ARENA_STALE_MS;
    const book = state.depthOk
      ? { ok: true, issue: null }
      : assessBook([[state.bid, state.bidQty]], [[state.ask, state.askQty]]);
    const trades = flow(state, now);
    markets.push({
      symbol,
      bid: state.bid,
      ask: state.ask,
      bidQty: state.bidQty,
      askQty: state.askQty,
      last: (state.bid + state.ask) / 2,
      candles: state.candles.slice(-180),
      fundingRate: state.fundingRate,
      fundingHistoryAvailable: state.fundingHistoryAvailable,
      fundingHistoryFetchedAt: state.fundingHistoryFetchedAt || null,
      fundingHistoryOldestAt: state.fundingHistoryOldestAt,
      fundingSettlements: state.fundingSettlements.slice(),
      markPrice: state.markPrice,
      markPriceAt: state.markPriceAt,
      indexPrice: state.indexPrice,
      openInterest: null,
      bookValid: fresh && book.ok,
      bookIssue: fresh ? book.issue : "시세가 오래되어 신규 진입을 막았습니다.",
      receivedAt: state.bookReceivedAt,
      source: "binance-public",
      depthBidQty: state.depthBid,
      depthAskQty: state.depthAsk,
      ...(state.depthOk && state.depthReceivedAt > 0 ? {
        bookDepth: {
          bids: state.depthBids.map(([price, quantity]) => [price, quantity] as [number, number]),
          asks: state.depthAsks.map(([price, quantity]) => [price, quantity] as [number, number]),
          receivedAt: state.depthReceivedAt,
          eventAt: state.depthEventAt,
          ...(state.depthUpdateId > 0 ? { updateId: state.depthUpdateId } : {}),
        },
      } : {}),
      tradeBuyQty: trades.buy,
      tradeSellQty: trades.sell,
      previousTradeImbalance: trades.previous,
      eventAgeMs: state.bookEventAt > 0 ? Math.max(0, now - state.bookEventAt) : null,
    });
  }
  return markets;
}

const RESEARCH_HORIZONS: readonly ArenaResearchHorizonSeconds[] = [5, 15, 30, 60, 120];

function recoveryGapsSince(symbol: string, since: number, now = Date.now()): AggregateTradeGapRange[] {
  return [...aggregateRecoveryRanges.values()].filter((range) => range.symbol === symbol
    && range.status !== "recovered" && range.detectedAt >= since && range.detectedAt <= now).sort((a, b) => a.detectedAt - b.detectedAt);
}

function featureIntegrity(input: { hasData: boolean; receivedAt: number | null; now: number; since: number; symbol: string; tradeDependent?: boolean }): ArenaMarketIntegrityState {
  if (!input.hasData) return "unknown";
  if (input.receivedAt == null || input.now < input.receivedAt || input.now - input.receivedAt > MARKET_FEATURE_STALE_MS) return "stale";
  if (input.tradeDependent) {
    const gaps = recoveryGapsSince(input.symbol, input.since, input.now);
    if (gaps.some((gap) => gap.status === "recovering")) return "recovering";
    if (gaps.length) return "incomplete";
  }
  return "complete";
}

function priceAtOrBefore(points: SymbolState["tradePricePoints"], at: number): SymbolState["tradePricePoints"][number] | null {
  let result: SymbolState["tradePricePoints"][number] | null = null;
  for (const point of points) {
    if (point.at > at) break;
    result = point;
  }
  return result;
}

function priceDiagnostic(
  source: ArenaPriceLatencyDiagnostic["source"],
  price: number | null,
  sourceTimestamp: number | null,
  receivedAt: number | null,
  midpoint: number | null,
  now: number,
): ArenaPriceLatencyDiagnostic {
  const sourceTimeValid = sourceTimestamp != null && Number.isFinite(sourceTimestamp) && sourceTimestamp > 0;
  const receiveTimeValid = receivedAt != null && Number.isFinite(receivedAt) && receivedAt > 0;
  const validPrice = price != null && Number.isFinite(price) && price > 0 ? price : null;
  const differenceFromMid = validPrice != null && midpoint != null && midpoint > 0 ? validPrice - midpoint : null;
  return {
    source,
    price: validPrice,
    sourceTimestamp: sourceTimeValid ? sourceTimestamp : null,
    receivedAt: receiveTimeValid ? receivedAt : null,
    processedAt: now,
    // Exchange and local clocks are not synchronized here. Returning a clamped
    // zero for a future exchange timestamp would falsely imply a fresh source.
    sourceAgeMs: null,
    receiveAgeMs: receiveTimeValid ? Math.max(0, now - receivedAt!) : null,
    sourceToReceiveMs: null,
    differenceFromMid,
    differenceBpsFromMid: differenceFromMid != null && midpoint != null && midpoint > 0 ? differenceFromMid / midpoint * 10_000 : null,
    // Local/server clock offset is not independently synchronized here.
    clockSkewUncertain: true,
  };
}

/**
 * Timestamped, read-only feature view for shadow research. This never changes
 * production eligibility and never fills missing values with neutral values.
 */
export function snapshotArenaMarketResearch(symbolInput: string, now = Date.now()): ArenaMarketResearchSnapshot {
  const symbol = symbolInput.toUpperCase();
  const state = states.get(symbol);
  const bid = state && state.bid > 0 ? state.bid : null;
  const ask = state && state.ask > 0 ? state.ask : null;
  const midpoint = bid != null && ask != null && ask > bid ? (bid + ask) / 2 : null;
  const points = state?.tradePricePoints ?? [];
  const latestPoint = points.length ? points[points.length - 1]! : null;
  const flowCurrent = state ? flow(state, now) : { buy: null, sell: null, previous: null };
  const flowTotal = flowCurrent.buy != null && flowCurrent.sell != null ? flowCurrent.buy + flowCurrent.sell : 0;
  const tradeFlowImbalance3s = flowTotal > 0 ? (flowCurrent.buy! - flowCurrent.sell!) / flowTotal : null;
  const priorFlowTotal = state ? state.trades.filter((trade) => trade.at < now - 3_000 && trade.at >= now - 6_000)
    .reduce((sum, trade) => sum + trade.buy + trade.sell, 0) : 0;
  const orderBid = state?.depthOk ? state.depthBid : state?.bidQty ?? null;
  const orderAsk = state?.depthOk ? state.depthAsk : state?.askQty ?? null;
  const bookTotal = (orderBid ?? 0) + (orderAsk ?? 0);
  const orderBookImbalance = bookTotal > 0 ? ((orderBid ?? 0) - (orderAsk ?? 0)) / bookTotal : null;
  const logReturns = {} as Record<ArenaResearchHorizonSeconds, number | null>;
  const returnStates = {} as Record<ArenaResearchHorizonSeconds, ArenaMarketIntegrityState>;
  for (const seconds of RESEARCH_HORIZONS) {
    const startAt = now - seconds * 1_000;
    const anchor = priceAtOrBefore(points, startAt);
    const current = priceAtOrBefore(points, now);
    const value = anchor && current && anchor.price > 0 && current.price > 0
      ? Math.log(current.price / anchor.price)
      : null;
    const toleranceMs = Math.min(2_000, Math.max(750, seconds * 100));
    const enoughHistory = anchor != null && current != null && startAt - anchor.at <= toleranceMs;
    logReturns[seconds] = enoughHistory ? value : null;
    returnStates[seconds] = featureIntegrity({
      hasData: enoughHistory && value != null,
      receivedAt: latestPoint?.receivedAt ?? null,
      now,
      since: startAt,
      symbol,
      tradeDependent: true,
    });
  }
  const vwapPoints = points.filter((point) => point.at >= now - 60_000 && point.at <= now);
  const vwapQty = vwapPoints.reduce((sum, point) => sum + point.quantity, 0);
  const vwap60s = vwapQty > 0 ? vwapPoints.reduce((sum, point) => sum + point.price * point.quantity, 0) / vwapQty : null;
  const vwapDeviation = vwap60s != null && midpoint != null && vwap60s > 0 ? Math.log(midpoint / vwap60s) : null;
  const oneSecondPrices = new Map<number, number>();
  for (const point of points) if (point.at >= now - 61_000 && point.at <= now) oneSecondPrices.set(Math.floor(point.at / 1_000), point.price);
  const sampled = [...oneSecondPrices.entries()].sort((a, b) => a[0] - b[0]).map(([, price]) => price);
  const returns: number[] = [];
  for (let index = 1; index < sampled.length; index += 1) {
    const previous = sampled[index - 1]!;
    const current = sampled[index]!;
    if (previous > 0 && current > 0) returns.push(Math.log(current / previous));
  }
  const realizedVolatility60s = returns.length >= 2
    ? Math.sqrt(returns.reduce((sum, value) => sum + value * value, 0))
    : null;
  const spreadBps = midpoint != null && bid != null && ask != null ? (ask - bid) / midpoint * 10_000 : null;
  const visibleDepthNotional = midpoint != null && orderBid != null && orderAsk != null ? (orderBid + orderAsk) * midpoint : null;
  const orderBook = featureIntegrity({ hasData: orderBookImbalance != null, receivedAt: state?.depthOk ? state.depthReceivedAt : state?.bookReceivedAt ?? null, now, since: now - 5_000, symbol });
  const quote = featureIntegrity({ hasData: bid != null && ask != null && ask > bid, receivedAt: state?.bookReceivedAt ?? null, now, since: now - MARKET_FEATURE_STALE_MS, symbol });
  const tradeFlow = featureIntegrity({ hasData: tradeFlowImbalance3s != null && priorFlowTotal > 0, receivedAt: state?.lastTradeReceivedAt ?? null, now, since: now - 8_000, symbol, tradeDependent: true });
  const vwap = featureIntegrity({ hasData: vwapDeviation != null && vwapPoints.length >= 2, receivedAt: latestPoint?.receivedAt ?? null, now, since: now - 60_000, symbol, tradeDependent: true });
  const unresolvedGaps = recoveryGapsSince(symbol, now - 120_000, now).map((range) => ({
    fromId: range.fromId,
    toId: range.toId,
    status: range.status as "recovering" | "unresolved" | "skipped",
    detectedAt: range.detectedAt,
  }));
  const integrityStates = [quote, orderBook, tradeFlow, vwap, ...Object.values(returnStates)];
  const overall: ArenaMarketIntegrityState = integrityStates.includes("recovering") ? "recovering"
    : integrityStates.includes("incomplete") ? "incomplete"
      : integrityStates.includes("stale") ? "stale"
        : integrityStates.length > 0 && integrityStates.every((item) => item === "complete") ? "complete" : "unknown";
  const prices: ArenaPriceLatencyDiagnostic[] = [
    priceDiagnostic("best_bid", bid, state?.bookSourceAt ?? null, state?.bookReceivedAt || null, midpoint, now),
    priceDiagnostic("best_ask", ask, state?.bookSourceAt ?? null, state?.bookReceivedAt || null, midpoint, now),
    priceDiagnostic("midpoint", midpoint, state?.bookSourceAt ?? null, state?.bookReceivedAt || null, midpoint, now),
    priceDiagnostic("aggregate_trade", state?.lastTradePrice ?? null, state?.lastTradeEventAt ?? null, state?.lastTradeReceivedAt ?? null, midpoint, now),
    priceDiagnostic("candle_close", state?.candles.at(-1)?.close ?? null, state?.currentKlineEventAt ?? null, state?.currentKlineReceivedAt ?? null, midpoint, now),
    priceDiagnostic("mark_price", state?.markPrice ?? null, state?.markPriceAt ?? null, state?.markPriceReceivedAt ?? null, midpoint, now),
  ];
  return {
    symbol,
    observedAt: now,
    bid,
    ask,
    midpoint,
    latestTrade: state?.lastTradePrice != null && state.lastAggTradeId != null && state.lastTradeReceivedAt != null
      ? { price: state.lastTradePrice, aggregateTradeId: state.lastAggTradeId, exchangeTradeAt: state.lastTradeExchangeAt, exchangeEventAt: state.lastTradeEventAt, receivedAt: state.lastTradeReceivedAt }
      : null,
    features: {
      orderBookImbalance,
      tradeFlowImbalance3s,
      previousTradeFlowImbalance3s: flowCurrent.previous,
      logReturns,
      vwap60s,
      vwapDeviation,
      spreadBps,
      realizedVolatility60s,
      visibleDepthNotional,
      tradeCount3s: state?.trades.filter((trade) => trade.at >= now - 3_000).length ?? 0,
    },
    integrity: {
      overall,
      quote,
      orderBook,
      tradeFlow,
      returns: returnStates,
      vwap,
      unresolvedGaps,
    },
    funding: {
      available: state?.fundingHistoryAvailable ?? false,
      fetchedAt: state?.fundingHistoryFetchedAt || null,
      oldestAt: state?.fundingHistoryOldestAt ?? null,
      settlements: (state?.fundingSettlements ?? []).map(({ fundingTime, fundingRate, markPrice }) => ({ fundingTime, fundingRate, markPrice })),
    },
    prices,
    latencySummaries: summarizePriceSamples(symbol),
  };
}

export async function readArenaLiveMarkets(
  symbols: string[],
  options?: { claimProduction?: boolean; virtualClaimId?: string },
): Promise<LiveFeedResult> {
  const started = Date.now();
  try {
    await refreshListed();
  } catch (error) {
    return {
      markets: [],
      error: error instanceof Error ? error.message : "거래 가능 종목을 확인하지 못했습니다.",
      durationMs: Date.now() - started,
      oldestEventAgeMs: null,
      weightNote: "거래소 정보 조회에 실패해 시세를 만들지 않았습니다.",
    };
  }
  const tradable = symbols.filter((symbol) => listed.has(symbol));
  const missing = symbols.filter((symbol) => !listed.has(symbol));
  if (options?.virtualClaimId) {
    virtualFeedClaims.set(options.virtualClaimId, { symbols: new Set(tradable), touchedAt: Date.now() });
    reconcileSharedMarketSubscriptions();
  } else if (options?.claimProduction === false) {
    if (productionClaims === 0) startSharedSockets([...new Set([...sharedClaimedSymbols(), ...tradable])]);
  } else {
    ensureArenaMarketSockets(tradable);
  }
  await bootstrap(tradable).catch(() => undefined);
  await refreshFundingHistory(tradable, Date.now());
  const markets = snapshotArenaMarkets(tradable, Date.now());
  const ages = markets.map((market) => market.eventAgeMs).filter((age): age is number => age != null);
  const waiting = tradable.filter((symbol) => !markets.some((market) => market.symbol === symbol));
  const error = markets.length === 0
    ? lastError ?? "실시간 시세 소켓을 기다리는 중입니다. 가짜 가격으로 대체하지 않습니다."
    : waiting.length > 0 || missing.length > 0
      ? `아직 시세가 없는 종목: ${[...missing, ...waiting].join(", ")}`
      : lastError;
  return {
    markets,
    error,
    durationMs: Date.now() - started,
    oldestEventAgeMs: ages.length ? Math.max(...ages) : null,
    weightNote: "호가·체결·캔들·마크 가격은 공개 소켓 두 개로 받습니다. 작은 체결 ID 공백은 요청 제한 내에서 공개 aggTrades로 확인하며, 불완전 응답은 적용하지 않습니다. 주문 API는 호출하지 않습니다.",
  };
}

/** Acceptance-only socket drop. The close handler schedules the existing reconnect. */
export function dropArenaMarketSocketsForLab(): { openedPublic: number; openedMarket: number } {
  const before = { openedPublic, openedMarket };
  for (const socket of [publicSocket, marketSocket]) {
    if (!socket) continue;
    // The WebSocket close callback is asynchronous. Associate the lab delay
    // with this socket only so production reconnect settings stay untouched.
    labReconnectDelays.set(socket, 6_000);
    socket.close();
  }
  return before;
}

export function arenaMarketHubDebug(): {
  openedPublic: number;
  openedMarket: number;
  publicTimer: boolean;
  marketTimer: boolean;
  appliedBookUpdates: number;
  droppedBookUpdates: number;
  appliedTrades: number;
  droppedTrades: number;
  aggregateRecoveryRequests: number;
  aggregateRecoverySuccesses: number;
  aggregateRecoveryFailures: number;
  aggregateRecoveredTrades: number;
  aggregateRecoverySkipped: number;
  aggregateRecoveryRanges: AggregateTradeGapRange[];
  aggregateRecoveryWeightLastMinute: number;
  lastError: string | null;
} {
  return {
    openedPublic,
    openedMarket,
    publicTimer: publicTimer != null,
    marketTimer: marketTimer != null,
    appliedBookUpdates,
    droppedBookUpdates,
    appliedTrades,
    droppedTrades,
    aggregateRecoveryRequests,
    aggregateRecoverySuccesses,
    aggregateRecoveryFailures,
    aggregateRecoveredTrades,
    aggregateRecoverySkipped,
    aggregateRecoveryRanges: [...aggregateRecoveryRanges.values()].map((range) => ({ ...range })),
    aggregateRecoveryWeightLastMinute: aggregateRecoveryRequestTimes.filter((at) => Date.now() - at < 60_000).length * AGG_TRADE_RECOVERY_WEIGHT,
    lastError,
  };
}

export function __setArenaSocketFactoryForTests(factory: ((url: string) => SocketLike) | null): void {
  socketFactory = factory ?? defaultSocketFactory;
}

export function __setArenaReconnectDelayForTests(delayMs: number): void {
  reconnectDelay = delayMs;
}

export function __setAggregateTradeRecoveryForTests(recovery: AggregateTradeRecovery | null): void {
  aggregateTradeRecovery = recovery ?? defaultAggregateTradeRecovery;
}

export function __resetArenaMarketHubForTests(): void {
  for (const controller of aggregateRecoveryControllers.values()) controller.abort();
  aggregateRecoveryControllers.clear();
  aggregateRecoveryLastAttempt.clear();
  aggregateRecoveryRanges.clear();
  for (const timer of recoveryResumeTimers.values()) clearTimeout(timer);
  recoveryResumeTimers.clear();
  tradeSequenceBySymbol.clear();
  rawTradeDiagnosticRing.clear();
  priceSamplesBySymbol.clear();
  aggregateRecoveryRequestTimes.length = 0;
  publicSocket?.close();
  marketSocket?.close();
  publicSocket = null;
  marketSocket = null;
  if (publicTimer) clearTimeout(publicTimer);
  if (marketTimer) clearTimeout(marketTimer);
  publicTimer = null;
  marketTimer = null;
  states.clear();
  publicCandleHistory.clear();
  seeded.clear();
  listed = new Set();
  listedAt = 0;
  wanted = [];
  productionWantedSymbols = new Set();
  researchFeedClaims.clear();
  virtualFeedClaims.clear();
  nextResearchClaimId = 0;
  productionClaims = 0;
  researchClaims = 0;
  rawListeners.clear();
  tradeListeners.clear();
  klineListeners.clear();
  feedStatusListeners.clear();
  publicAttempts = 0;
  marketAttempts = 0;
  openedPublic = 0;
  openedMarket = 0;
  marketConnectionGeneration = 0;
  appliedBookUpdates = 0;
  droppedBookUpdates = 0;
  appliedTrades = 0;
  droppedTrades = 0;
  aggregateRecoveryRequests = 0;
  aggregateRecoverySuccesses = 0;
  aggregateRecoveryFailures = 0;
  aggregateRecoveredTrades = 0;
  aggregateRecoverySkipped = 0;
  diagnosticFlushAtBySymbol.clear();
  aggregateTradeRecovery = defaultAggregateTradeRecovery;
  lastError = null;
  reconnectDelay = 500;
}

export function __pushArenaSocketMessageForTests(raw: string): void {
  handleMessage(raw);
}

export function __priceDiagnosticForTests(
  source: ArenaPriceLatencyDiagnostic["source"],
  price: number | null,
  sourceTimestamp: number | null,
  receivedAt: number | null,
  midpoint: number | null,
  now: number,
): ArenaPriceLatencyDiagnostic {
  return priceDiagnostic(source, price, sourceTimestamp, receivedAt, midpoint, now);
}
