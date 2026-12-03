import { assessBook } from "../scalpArena/book";
import { ARENA_ASSUMED_TAKER_FEE, ARENA_STALE_MS } from "../scalpArena/constants";
import { judgeSymbol } from "../scalpArena/judgment";
import type { CandleBar, SymbolMarket } from "../scalpArena/types";
import {
  RESEARCH_SCHEMA_VERSION,
  exchangeMillis,
  parseAggTradeCsv,
  type ResearchEvent,
} from "./events";
import type { CausalCandle, CausalTrade } from "./historicalCandleBuilder";

export const STEP14_SYMBOL = "BTCUSDT";
export const STEP14_DAY = "2026-11-01";
export const STEP14_DAY_START_MS = Date.UTC(2026, 10, 1);
export const STEP14_DAY_END_MS = Date.UTC(2026, 10, 2);
export const STEP14_MAX_NEW_BYTES = 512 * 1024 * 1024;
export const STEP14_MIN_FREE_BYTES = 20 * 1024 * 1024 * 1024;
export const HISTORICAL_DECISION_CADENCE_MS = 1_000;

/** Exchange-clock age of the latest snapshot. This is not our server receipt time. */
export const HISTORICAL_FRESHNESS_PROXY = "snapshot-exchange-age";

export interface HistoricalBook {
  exchangeMs: number;
  providerReceiptMs: number | null;
  bids: Array<[number, number]>;
  asks: Array<[number, number]>;
  valid: boolean;
  issue: string | null;
}

export function tardisBookSnapshotUrl(symbol: string, day: string): string {
  const [year, month, date] = day.split("-");
  return `https://datasets.tardis.dev/v1/binance-futures/book_snapshot_25/${year}/${month}/${date}/${symbol}.csv.gz`;
}

export function parseBookSnapshotLine(line: string, symbol: string = STEP14_SYMBOL): HistoricalBook | null {
  if (!line.trim() || line.startsWith("exchange,")) return null;
  const cells = line.split(",");
  if (cells.length < 4 + 10 * 4) {
    return { exchangeMs: 0, providerReceiptMs: null, bids: [], asks: [], valid: false, issue: "호가 스냅샷 열이 부족합니다." };
  }
  if (cells[0] !== "binance-futures" || cells[1] !== symbol) {
    return { exchangeMs: 0, providerReceiptMs: null, bids: [], asks: [], valid: false, issue: "선물 호가 종목이 아닙니다." };
  }
  const exchangeUs = Number(cells[2]);
  const receiptUs = cells[3] ? Number(cells[3]) : Number.NaN;
  const exchangeMs = exchangeMillis(exchangeUs, "us");
  if (exchangeMs == null) {
    return { exchangeMs: 0, providerReceiptMs: null, bids: [], asks: [], valid: false, issue: "호가 시각 단위를 확인할 수 없습니다." };
  }
  const bids: Array<[number, number]> = [];
  const asks: Array<[number, number]> = [];
  for (let level = 0; level < 10; level += 1) {
    const base = 4 + level * 4;
    const askPrice = Number(cells[base]);
    const askQty = Number(cells[base + 1]);
    const bidPrice = Number(cells[base + 2]);
    const bidQty = Number(cells[base + 3]);
    if (![askPrice, askQty, bidPrice, bidQty].every((value) => Number.isFinite(value))) {
      return { exchangeMs, providerReceiptMs: null, bids, asks, valid: false, issue: "호가 숫자 형식이 아닙니다." };
    }
    if (askPrice <= 0 || bidPrice <= 0 || askQty < 0 || bidQty < 0) {
      return { exchangeMs, providerReceiptMs: null, bids, asks, valid: false, issue: "호가 가격이나 수량이 올바르지 않습니다." };
    }
    asks.push([askPrice, askQty]);
    bids.push([bidPrice, bidQty]);
  }
  const receiptMs = Number.isFinite(receiptUs) ? exchangeMillis(receiptUs, "us") : null;
  const sorted = assessBook(bids, asks);
  if (receiptMs == null) {
    return { exchangeMs, providerReceiptMs: null, bids, asks, valid: false, issue: "수집 서버 수신 시각이 없어 신선한 호가로 보지 않습니다." };
  }
  return {
    exchangeMs,
    providerReceiptMs: receiptMs,
    bids,
    asks,
    valid: sorted.ok,
    issue: sorted.issue,
  };
}

export function bookSnapshotEvent(line: string, ingestSequence: number): ResearchEvent {
  const book = parseBookSnapshotLine(line);
  return {
    schemaVersion: RESEARCH_SCHEMA_VERSION,
    dataset: "historical-official",
    symbol: STEP14_SYMBOL,
    stream: "historical-book-snapshot-25",
    exchangeTimestamp: book ? Number(line.split(",")[2]) : null,
    timestampUnit: "us",
    receivedTimestamp: null,
    ingestSequence,
    exchangeUpdateId: null,
    tradeId: null,
    rawPayload: line,
    issues: book?.issue ? [book.issue] : [],
  };
}

export function aggTradeFromLine(line: string): { trade: CausalTrade | null; issues: string[] } {
  const parsed = parseAggTradeCsv(line);
  if (parsed.issues.length || parsed.tradeId == null || parsed.price == null || parsed.qty == null || parsed.exchangeTimestamp == null || parsed.buyerIsMaker == null) {
    return { trade: null, issues: parsed.issues.length ? parsed.issues : ["malformed-agg-trade"] };
  }
  const exchangeMs = exchangeMillis(parsed.exchangeTimestamp, parsed.timestampUnit);
  if (exchangeMs == null) return { trade: null, issues: ["unsupported-timestamp"] };
  return {
    trade: {
      id: parsed.tradeId,
      exchangeMs,
      price: parsed.price,
      qty: parsed.qty,
      takerBuy: !parsed.buyerIsMaker,
    },
    issues: [],
  };
}

export function aggTradeEvent(line: string, ingestSequence: number): ResearchEvent {
  const parsed = parseAggTradeCsv(line);
  return {
    schemaVersion: RESEARCH_SCHEMA_VERSION,
    dataset: "historical-official",
    symbol: STEP14_SYMBOL,
    stream: "historical-aggTrade",
    exchangeTimestamp: parsed.exchangeTimestamp,
    timestampUnit: parsed.timestampUnit,
    receivedTimestamp: null,
    ingestSequence,
    exchangeUpdateId: null,
    tradeId: parsed.tradeId,
    rawPayload: line,
    issues: parsed.issues,
  };
}

export function depthSums(book: HistoricalBook): { bid: number; ask: number } {
  return {
    bid: book.bids.reduce((sum, row) => sum + row[1], 0),
    ask: book.asks.reduce((sum, row) => sum + row[1], 0),
  };
}

/** Same prices and the same total quantity. The imbalance term becomes zero. Weights are not rescaled. */
export function withZeroBookContribution(market: SymbolMarket): SymbolMarket {
  const next: SymbolMarket = { ...market, candles: market.candles };
  if (market.depthBidQty != null && market.depthAskQty != null) {
    const sum = market.depthBidQty + market.depthAskQty;
    if (sum > 0) {
      const half = sum / 2;
      next.depthBidQty = half;
      next.depthAskQty = half;
    }
  }
  const top = market.bidQty + market.askQty;
  if (top > 0) {
    const half = top / 2;
    next.bidQty = half;
    next.askQty = half;
  }
  return next;
}

export function historicalMarket(input: {
  book: HistoricalBook;
  candles: CandleBar[];
  now: number;
  tradeBuyQty: number | null;
  tradeSellQty: number | null;
  previousTradeImbalance: number | null;
  symbol?: string;
  fundingRate?: number | null;
}): SymbolMarket {
  const bestBid = input.book.bids[0];
  const bestAsk = input.book.asks[0];
  const depth = depthSums(input.book);
  const age = input.now - input.book.exchangeMs;
  const fresh = input.book.valid && input.book.providerReceiptMs != null && age >= 0 && age <= ARENA_STALE_MS;
  return {
    symbol: input.symbol ?? STEP14_SYMBOL,
    bid: bestBid?.[0] ?? 0,
    ask: bestAsk?.[0] ?? 0,
    bidQty: bestBid?.[1] ?? 0,
    askQty: bestAsk?.[1] ?? 0,
    last: bestBid && bestAsk ? (bestBid[0] + bestAsk[0]) / 2 : 0,
    candles: input.candles,
    fundingRate: input.fundingRate ?? null,
    markPrice: null,
    indexPrice: null,
    openInterest: null,
    bookValid: fresh,
    bookIssue: fresh ? null : input.book.issue ?? (age > ARENA_STALE_MS ? "시세가 오래되어 신규 진입을 막았습니다." : "호가를 확인할 수 없습니다."),
    receivedAt: input.book.exchangeMs,
    source: "binance-public",
    depthBidQty: input.book.valid ? depth.bid : null,
    depthAskQty: input.book.valid ? depth.ask : null,
    tradeBuyQty: input.tradeBuyQty,
    tradeSellQty: input.tradeSellQty,
    previousTradeImbalance: input.previousTradeImbalance,
    eventAgeMs: age,
  };
}

export function tradeFlowAt(trades: CausalTrade[], index: number, now: number): {
  buy: number | null;
  sell: number | null;
  previous: number | null;
} {
  let buy = 0;
  let sell = 0;
  let priorBuy = 0;
  let priorSell = 0;
  let recent = 0;
  for (let i = index - 1; i >= 0; i -= 1) {
    const trade = trades[i];
    if (!trade || trade.exchangeMs < now - 6_000) break;
    const takerBuy = trade.takerBuy ? trade.qty : 0;
    const takerSell = trade.takerBuy ? 0 : trade.qty;
    if (trade.exchangeMs >= now - 3_000) {
      buy += takerBuy;
      sell += takerSell;
      recent += 1;
    } else {
      priorBuy += takerBuy;
      priorSell += takerSell;
    }
  }
  if (recent === 0) return { buy: null, sell: null, previous: null };
  const previous = priorBuy + priorSell > 0 ? (priorBuy - priorSell) / (priorBuy + priorSell) : null;
  return { buy, sell, previous };
}

export interface FrozenFeatures {
  pressure: number | null;
  taker: number | null;
  ret1: number | null;
  ret5: number | null;
  vwapGap: number | null;
}

/** Reads the five inputs. The score itself still comes from judgeSymbol. */
export function readFrozenFeatures(market: SymbolMarket): FrozenFeatures {
  const depthBid = market.depthBidQty;
  const depthAsk = market.depthAskQty;
  const pressure = depthBid != null && depthAsk != null && depthBid + depthAsk > 0
    ? (depthBid - depthAsk) / (depthBid + depthAsk)
    : market.bidQty + market.askQty > 0
      ? (market.bidQty - market.askQty) / (market.bidQty + market.askQty)
      : null;
  const last = market.candles[market.candles.length - 1];
  const prev = market.candles[market.candles.length - 2];
  const older = market.candles[market.candles.length - 6];
  const taker = last && last.volume > 0 ? (last.takerBuy - (last.volume - last.takerBuy)) / last.volume : null;
  const ret1 = prev && last && prev.close > 0 ? (last.close - prev.close) / prev.close : null;
  const ret5 = older && last && older.close > 0 ? (last.close - older.close) / older.close : null;
  let vwapNum = 0;
  let vwapDen = 0;
  for (const candle of market.candles.slice(-20)) {
    const typical = (candle.high + candle.low + candle.close) / 3;
    vwapNum += typical * candle.volume;
    vwapDen += candle.volume;
  }
  const mid = (market.bid + market.ask) / 2;
  const vwap = vwapDen > 0 ? vwapNum / vwapDen : null;
  const vwapGap = vwap != null && vwap > 0 ? (mid - vwap) / vwap : null;
  return { pressure, taker, ret1, ret5, vwapGap };
}

export function simpleReturnDirection(ret1: number | null): "long" | "short" | "wait" {
  if (ret1 == null || ret1 === 0) return "wait";
  return ret1 > 0 ? "long" : "short";
}

export function judgeFrozen(market: SymbolMarket, now: number) {
  return judgeSymbol(market, now, ARENA_ASSUMED_TAKER_FEE);
}

export function candlesReady(candles: CausalCandle[]): boolean {
  return candles.length >= 20;
}
