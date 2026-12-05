import { publicGet } from "../binance/binanceHttpClient";
import type { BinanceFundingRateHistory, BinanceKline, BinancePremiumIndex } from "../binance/binanceTypes";
import { assessBook } from "./book";
import { ARENA_STALE_MS } from "./constants";
import type { CandleBar, SymbolMarket } from "./types";
import { ArenaCandleAccumulator, type ArenaChartInterval, type ArenaTradeEvent } from "./arenaCandleAggregation";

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
  indexPrice: number | null;
  fundingRate: number | null;
  fundingHistoryAvailable: boolean;
  fundingHistoryFetchedAt: number;
  fundingHistoryOldestAt: number | null;
  fundingSettlements: Array<{ symbol: string; fundingTime: number; fundingRate: number; markPrice: number; rateType?: string }>;
  trades: Array<{ at: number; buy: number; sell: number; id: number }>;
  seenTrades: number[];
}

export interface LiveFeedResult {
  markets: SymbolMarket[];
  error: string | null;
  durationMs: number;
  oldestEventAgeMs: number | null;
  weightNote: string;
}

const states = new Map<string, SymbolState>();
const publicCandleHistory = new Map<string, { generation: string; accumulator: ArenaCandleAccumulator }>();
const seeded = new Set<string>();
let listedAt = 0;
let listed = new Set<string>();
let wanted: string[] = [];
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
let socketFactory: (url: string) => SocketLike = (url) => new WebSocket(url) as unknown as SocketLike;
const rawListeners = new Set<(raw: string, receivedAt: number) => void>();
const tradeListeners = new Set<(event: ArenaTradeEvent) => void>();
const feedStatusListeners = new Set<(event: { kind: "open" | "close"; socket: "public" | "market"; at: number }) => void>();
let marketConnectionGeneration = 0;

function notifyFeed(kind: "open" | "close", socket: "public" | "market"): void {
  const at = Date.now();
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

function hardCloseSharedSockets(): void {
  wanted = [];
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
  researchClaims = 0;
  if (productionClaims > 0) return;
  hardCloseSharedSockets();
}

/** Research retain. Releasing it does not close sockets an Arena session still holds. */
export function retainResearchMarketFeed(symbols: string[]): () => void {
  researchClaims += 1;
  if (productionClaims === 0) startSharedSockets(symbols);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    researchClaims = Math.max(0, researchClaims - 1);
    if (productionClaims === 0 && researchClaims === 0) hardCloseSharedSockets();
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
    indexPrice: null,
    fundingRate: null,
    fundingHistoryAvailable: false,
    fundingHistoryFetchedAt: 0,
    fundingHistoryOldestAt: null,
    fundingSettlements: [],
    trades: [],
    seenTrades: [],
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
  state.bookUpdateId = updateId;
  state.bid = bid;
  state.ask = ask;
  state.bidQty = Number(payload.B);
  state.askQty = Number(payload.A);
  state.bookEventAt = payload.E ?? Date.now();
  state.bookReceivedAt = Date.now();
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
    state.bookReceivedAt = Date.now();
  }
}

function applyTrade(payload: TradePayload): void {
  const symbol = payload.s?.toUpperCase();
  if (!symbol || !wanted.includes(symbol)) return;
  const id = payload.a ?? 0;
  const state = stateFor(symbol);
  if (id > 0 && state.seenTrades.includes(id)) {
    droppedTrades += 1;
    return;
  }
  if (id > 0) {
    state.seenTrades.push(id);
    if (state.seenTrades.length > 400) state.seenTrades.splice(0, 200);
  }
  const qty = Number(payload.q);
  if (!(qty > 0)) return;
  const buy = payload.m === true ? 0 : qty;
  const sell = payload.m === true ? qty : 0;
  appliedTrades += 1;
  state.trades.push({ at: payload.E ?? Date.now(), buy, sell, id });
  const cutoff = Date.now() - 8_000;
  state.trades = state.trades.filter((trade) => trade.at >= cutoff);
  const price = Number(payload.p);
  if (id > 0 && price > 0 && Number.isFinite(price)) {
    const event: ArenaTradeEvent = {
      id: `binance:${symbol}:${id}`,
      sequence: id,
      symbol,
      eventTime: payload.T ?? payload.E ?? Date.now(),
      receivedAt: Date.now(),
      price,
      quantity: qty,
      aggressor: payload.m === true ? "sell" : "buy",
      source: "binance-public",
      generation: `binance-market-${marketConnectionGeneration}`,
    };
    let history = publicCandleHistory.get(symbol);
    if (!history || history.generation !== event.generation) {
      history = { generation: event.generation, accumulator: new ArenaCandleAccumulator({ maxCandles: 600, maxSeen: 20_000 }) };
      publicCandleHistory.set(symbol, history);
      while (publicCandleHistory.size > 32) publicCandleHistory.delete(publicCandleHistory.keys().next().value!);
    }
    history.accumulator.add(event);
    for (const listener of tradeListeners) {
      try { listener(event); } catch { /* A chart subscriber cannot interrupt public market processing. */ }
    }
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
  const index = state.candles.findIndex((item) => item.time === candle.time);
  if (index >= 0) state.candles[index] = candle;
  else state.candles.push(candle);
  state.candles = state.candles.slice(-180);
}

function applyMark(payload: MarkPayload): void {
  const symbol = payload.s?.toUpperCase();
  if (!symbol || !wanted.includes(symbol)) return;
  const state = stateFor(symbol);
  const mark = Number(payload.p);
  const index = Number(payload.i);
  const funding = Number(payload.r);
  state.markPrice = Number.isFinite(mark) ? mark : null;
  state.markPriceAt = Number.isSafeInteger(payload.E) ? payload.E! : null;
  state.indexPrice = Number.isFinite(index) ? index : null;
  state.fundingRate = Number.isFinite(funding) ? funding : null;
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
  else if (data.e === "aggTrade") applyTrade(data as TradePayload);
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
  const current = kind === "public" ? publicSocket : marketSocket;
  if (current) return;
  const pair = urls(wanted);
  const socket = socketFactory(kind === "public" ? pair.publicUrl : pair.marketUrl);
  if (kind === "public") {
    publicSocket = socket;
    openedPublic += 1;
  } else {
    marketSocket = socket;
    openedMarket += 1;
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
}

export function ensureArenaMarketSockets(symbols: string[]): void {
  const next = [...new Set(symbols.map((symbol) => symbol.toUpperCase()))].sort();
  productionClaims = next.length === 0 ? 0 : 1;
  if (next.length === 0) {
    if (researchClaims > 0) return;
    hardCloseSharedSockets();
    return;
  }
  startSharedSockets(next);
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

export async function readArenaLiveMarkets(
  symbols: string[],
  options?: { claimProduction?: boolean },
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
  if (options?.claimProduction === false) {
    if (productionClaims === 0) startSharedSockets(tradable);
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
    weightNote: "호가·체결·캔들·마크 가격은 공개 소켓 두 개로 받습니다. 캔들 처음 60개와 종목 목록만 REST로 읽습니다. 주문 API는 호출하지 않습니다.",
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
    lastError,
  };
}

export function __setArenaSocketFactoryForTests(factory: ((url: string) => SocketLike) | null): void {
  socketFactory = factory ?? ((url) => new WebSocket(url) as unknown as SocketLike);
}

export function __setArenaReconnectDelayForTests(delayMs: number): void {
  reconnectDelay = delayMs;
}

export function __resetArenaMarketHubForTests(): void {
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
  productionClaims = 0;
  researchClaims = 0;
  rawListeners.clear();
  tradeListeners.clear();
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
  lastError = null;
  reconnectDelay = 500;
}

export function __pushArenaSocketMessageForTests(raw: string): void {
  handleMessage(raw);
}
