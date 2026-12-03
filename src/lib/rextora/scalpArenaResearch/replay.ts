import fs from "node:fs";
import readline from "node:readline";
import { assessBook } from "../scalpArena/book";
import { ARENA_ASSUMED_TAKER_FEE } from "../scalpArena/constants";
import { judgeSymbol } from "../scalpArena/judgment";
import type { CandleBar, SymbolMarket } from "../scalpArena/types";
import {
  emptyParsed,
  exchangeMillis,
  parseResearchPayload,
  type ParsedMarketFields,
  type ResearchDatasetKind,
  type ResearchEvent,
} from "./events";

export type ResearchMode = "full-feature" | "reduced-feature" | "synthetic";

export interface ReplayDecision {
  baseline: "frozen" | "one-minute" | "always-wait";
  mode: ResearchMode;
  decisionTimestamp: number;
  symbol: string;
  direction: "long" | "short" | "wait";
  entryEligible: boolean;
  indicators: {
    pressure: number | null;
    taker: number | null;
    ret1: number | null;
    ret5: number | null;
    vwapGap: number | null;
    spreadBps: number | null;
  };
  score: number | null;
  rejected: string[];
  estimatedCostBps: number | null;
  freshnessMs: number | null;
  validated: false;
  bookAvailable: boolean;
}

interface SymbolState {
  bid: number;
  ask: number;
  bidQty: number;
  askQty: number;
  depthBid: number | null;
  depthAsk: number | null;
  candles: Map<number, CandleBar>;
  trades: Array<{ at: number; buy: number; sell: number }>;
  markPrice: number | null;
  indexPrice: number | null;
  fundingRate: number | null;
  bookReceivedAt: number | null;
  bookExchangeAt: number | null;
}

export async function readEventFile(filePath: string): Promise<ResearchEvent[]> {
  const events: ResearchEvent[] = [];
  const stream = fs.createReadStream(filePath, { encoding: "utf8" });
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    events.push(JSON.parse(line) as ResearchEvent);
  }
  return events;
}

export function fieldsForEvent(event: ResearchEvent): ParsedMarketFields {
  if (event.stream === "historical-kline" || event.stream === "rest-kline") {
    const fields = emptyParsed();
    try {
      const body = JSON.parse(event.rawPayload) as { candle?: ParsedMarketFields["candle"] };
      const candle = body.candle ?? (body as ParsedMarketFields["candle"]);
      if (candle && candle.close > 0) fields.candle = candle;
    } catch {
      return fields;
    }
    return fields;
  }
  return parseResearchPayload(event.rawPayload).fields;
}

function blankState(): SymbolState {
  return {
    bid: 0,
    ask: 0,
    bidQty: 0,
    askQty: 0,
    depthBid: null,
    depthAsk: null,
    candles: new Map(),
    trades: [],
    markPrice: null,
    indexPrice: null,
    fundingRate: null,
    bookReceivedAt: null,
    bookExchangeAt: null,
  };
}

function applyEvent(state: SymbolState, event: ResearchEvent): void {
  const fields = fieldsForEvent(event);
  const clock = event.receivedTimestamp ?? exchangeMillis(event.exchangeTimestamp, event.timestampUnit);
  if (event.stream === "bookTicker") {
    if (fields.bid != null) state.bid = fields.bid;
    if (fields.ask != null) state.ask = fields.ask;
    if (fields.bidQty != null) state.bidQty = fields.bidQty;
    if (fields.askQty != null) state.askQty = fields.askQty;
    state.bookReceivedAt = event.receivedTimestamp ?? clock;
    state.bookExchangeAt = exchangeMillis(event.exchangeTimestamp, event.timestampUnit);
  } else if (event.stream === "depth10") {
    if (fields.depthBids.length || fields.depthAsks.length) {
      state.depthBid = fields.depthBids.reduce((sum, row) => sum + row[1], 0);
      state.depthAsk = fields.depthAsks.reduce((sum, row) => sum + row[1], 0);
    }
  } else if ((event.stream === "kline_1m" || event.stream === "historical-kline" || event.stream === "rest-kline") && fields.candle) {
    state.candles.set(fields.candle.time, fields.candle);
  } else if (event.stream === "aggTrade" && fields.tradePrice != null && fields.tradeQty != null && clock != null) {
    const buy = fields.buyerIsMaker === true ? 0 : fields.tradeQty;
    const sell = fields.buyerIsMaker === true ? fields.tradeQty : 0;
    state.trades.push({ at: clock, buy, sell });
  } else if (event.stream === "markPrice") {
    state.markPrice = fields.markPrice;
    state.indexPrice = fields.indexPrice;
    state.fundingRate = fields.fundingRate;
  }
}

export function marketAt(events: ResearchEvent[], index: number): { market: SymbolMarket | null; symbol: string | null; now: number | null } {
  const current = events[index];
  if (!current?.symbol) return { market: null, symbol: null, now: null };
  const symbol = current.symbol;
  const now = current.receivedTimestamp ?? exchangeMillis(current.exchangeTimestamp, current.timestampUnit);
  if (now == null) return { market: null, symbol, now: null };
  const state = blankState();
  for (let i = 0; i <= index; i += 1) {
    const event = events[i];
    if (!event || event.symbol !== symbol) continue;
    const eventNow = event.receivedTimestamp ?? exchangeMillis(event.exchangeTimestamp, event.timestampUnit);
    if (eventNow != null && eventNow > now) continue;
    applyEvent(state, event);
  }
  const candles = [...state.candles.values()].sort((a, b) => a.time - b.time).filter((candle) => candle.time <= now);
  const book = state.bid > 0 && state.ask > state.bid
    ? assessBook([[state.bid, state.bidQty || 0]], [[state.ask, state.askQty || 0]])
    : { ok: false, issue: "호가가 없습니다." };
  const recent = state.trades.filter((trade) => trade.at >= now - 3_000 && trade.at <= now);
  const prior = state.trades.filter((trade) => trade.at < now - 3_000 && trade.at >= now - 6_000);
  const buy = recent.reduce((sum, trade) => sum + trade.buy, 0);
  const sell = recent.reduce((sum, trade) => sum + trade.sell, 0);
  const priorBuy = prior.reduce((sum, trade) => sum + trade.buy, 0);
  const priorSell = prior.reduce((sum, trade) => sum + trade.sell, 0);
  const market: SymbolMarket = {
    symbol,
    bid: state.bid,
    ask: state.ask,
    bidQty: state.bidQty,
    askQty: state.askQty,
    last: state.bid > 0 && state.ask > state.bid ? (state.bid + state.ask) / 2 : candles[candles.length - 1]?.close ?? 0,
    candles,
    fundingRate: state.fundingRate,
    markPrice: state.markPrice,
    indexPrice: state.indexPrice,
    openInterest: null,
    bookValid: book.ok,
    bookIssue: book.issue,
    receivedAt: state.bookReceivedAt ?? now,
    source: current.dataset === "synthetic" ? "fixture" : current.dataset === "historical-official" ? "binance-public" : "binance-public",
    depthBidQty: state.depthBid,
    depthAskQty: state.depthAsk,
    tradeBuyQty: recent.length ? buy : null,
    tradeSellQty: recent.length ? sell : null,
    previousTradeImbalance: priorBuy + priorSell > 0 ? (priorBuy - priorSell) / (priorBuy + priorSell) : null,
    eventAgeMs: state.bookExchangeAt != null ? Math.max(0, now - state.bookExchangeAt) : null,
  };
  return { market, symbol, now };
}

export function indicatorSnapshot(market: SymbolMarket | null): ReplayDecision["indicators"] {
  if (!market) {
    return { pressure: null, taker: null, ret1: null, ret5: null, vwapGap: null, spreadBps: null };
  }
  const last = market.candles[market.candles.length - 1];
  const prev = market.candles[market.candles.length - 2];
  const older = market.candles[market.candles.length - 6];
  const mid = market.bid > 0 && market.ask > market.bid ? (market.bid + market.ask) / 2 : null;
  const pressure = market.depthBidQty != null && market.depthAskQty != null && market.depthBidQty + market.depthAskQty > 0
    ? (market.depthBidQty - market.depthAskQty) / (market.depthBidQty + market.depthAskQty)
    : market.bidQty + market.askQty > 0
      ? (market.bidQty - market.askQty) / (market.bidQty + market.askQty)
      : null;
  const taker = last && last.volume > 0 ? (last.takerBuy - (last.volume - last.takerBuy)) / last.volume : null;
  const ret1 = prev && last && prev.close > 0 ? (last.close - prev.close) / prev.close : null;
  const ret5 = older && last && older.close > 0 ? (last.close - older.close) / older.close : null;
  let vwapNum = 0;
  let vwapDen = 0;
  for (const candle of market.candles.slice(-20)) {
    vwapNum += ((candle.high + candle.low + candle.close) / 3) * candle.volume;
    vwapDen += candle.volume;
  }
  const vwap = vwapDen > 0 ? vwapNum / vwapDen : null;
  return {
    pressure,
    taker,
    ret1,
    ret5,
    vwapGap: vwap != null && vwap > 0 && mid != null ? (mid - vwap) / vwap : null,
    spreadBps: mid != null && mid > 0 ? ((market.ask - market.bid) / mid) * 10_000 : null,
  };
}

export function decideAt(events: ResearchEvent[], index: number, mode: ResearchMode): ReplayDecision | null {
  const viewed = marketAt(events, index);
  if (!viewed.market || !viewed.symbol || viewed.now == null) return null;
  const indicators = indicatorSnapshot(viewed.market);
  const bookAvailable = viewed.market.bookValid;
  const base = {
    mode,
    decisionTimestamp: viewed.now,
    symbol: viewed.symbol,
    indicators,
    validated: false as const,
    bookAvailable,
    freshnessMs: viewed.market.eventAgeMs ?? null,
  };
  if (mode === "full-feature" || mode === "synthetic") {
    if (!bookAvailable) {
      return {
        ...base,
        baseline: "frozen",
        direction: "wait",
        entryEligible: false,
        score: null,
        rejected: ["호가가 없어 기존 엔진을 호출하지 않았습니다."],
        estimatedCostBps: null,
      };
    }
    const judgment = judgeSymbol(viewed.market, viewed.now, ARENA_ASSUMED_TAKER_FEE);
    return {
      ...base,
      baseline: "frozen",
      direction: judgment.direction,
      entryEligible: judgment.direction === "long" || judgment.direction === "short",
      score: judgment.score,
      rejected: judgment.reasonsMissing,
      estimatedCostBps: judgment.costBps,
    };
  }
  return null;
}

export function oneMinuteDecision(events: ResearchEvent[], index: number, mode: ResearchMode): ReplayDecision | null {
  const viewed = marketAt(events, index);
  if (!viewed.market || !viewed.symbol || viewed.now == null) return null;
  const indicators = indicatorSnapshot(viewed.market);
  const ret1 = indicators.ret1;
  const direction = ret1 == null || ret1 === 0 ? "wait" : ret1 > 0 ? "long" : "short";
  return {
    baseline: "one-minute",
    mode,
    decisionTimestamp: viewed.now,
    symbol: viewed.symbol,
    direction,
    entryEligible: direction !== "wait",
    indicators,
    score: null,
    rejected: ret1 == null ? ["1분 수익률이 없습니다."] : [],
    estimatedCostBps: null,
    freshnessMs: viewed.market.eventAgeMs ?? null,
    validated: false,
    bookAvailable: viewed.market.bookValid,
  };
}

export function alwaysWaitDecision(events: ResearchEvent[], index: number, mode: ResearchMode): ReplayDecision | null {
  const viewed = marketAt(events, index);
  if (!viewed.symbol || viewed.now == null) return null;
  return {
    baseline: "always-wait",
    mode,
    decisionTimestamp: viewed.now,
    symbol: viewed.symbol,
    direction: "wait",
    entryEligible: false,
    indicators: indicatorSnapshot(viewed.market),
    score: null,
    rejected: [],
    estimatedCostBps: null,
    freshnessMs: viewed.market?.eventAgeMs ?? null,
    validated: false,
    bookAvailable: viewed.market?.bookValid ?? false,
  };
}

function clockOf(event: ResearchEvent): number | null {
  return event.receivedTimestamp ?? exchangeMillis(event.exchangeTimestamp, event.timestampUnit);
}

function marketFromState(symbol: string, state: SymbolState, now: number, dataset: ResearchEvent["dataset"]): SymbolMarket {
  const candles = [...state.candles.values()].sort((a, b) => a.time - b.time).filter((candle) => candle.time <= now);
  const book = state.bid > 0 && state.ask > state.bid
    ? assessBook([[state.bid, state.bidQty || 0]], [[state.ask, state.askQty || 0]])
    : { ok: false, issue: "호가가 없습니다." };
  const recent = state.trades.filter((trade) => trade.at >= now - 3_000 && trade.at <= now);
  const prior = state.trades.filter((trade) => trade.at < now - 3_000 && trade.at >= now - 6_000);
  const buy = recent.reduce((sum, trade) => sum + trade.buy, 0);
  const sell = recent.reduce((sum, trade) => sum + trade.sell, 0);
  const priorBuy = prior.reduce((sum, trade) => sum + trade.buy, 0);
  const priorSell = prior.reduce((sum, trade) => sum + trade.sell, 0);
  return {
    symbol,
    bid: state.bid,
    ask: state.ask,
    bidQty: state.bidQty,
    askQty: state.askQty,
    last: state.bid > 0 && state.ask > state.bid ? (state.bid + state.ask) / 2 : candles[candles.length - 1]?.close ?? 0,
    candles,
    fundingRate: state.fundingRate,
    markPrice: state.markPrice,
    indexPrice: state.indexPrice,
    openInterest: null,
    bookValid: book.ok,
    bookIssue: book.issue,
    receivedAt: state.bookReceivedAt ?? now,
    source: dataset === "synthetic" ? "fixture" : "binance-public",
    depthBidQty: state.depthBid,
    depthAskQty: state.depthAsk,
    tradeBuyQty: recent.length ? buy : null,
    tradeSellQty: recent.length ? sell : null,
    previousTradeImbalance: priorBuy + priorSell > 0 ? (priorBuy - priorSell) / (priorBuy + priorSell) : null,
    eventAgeMs: state.bookExchangeAt != null ? Math.max(0, now - state.bookExchangeAt) : null,
  };
}

export function streamDecisions(events: ResearchEvent[], mode: ResearchMode, stepMs = 1_000): ReplayDecision[] {
  const states = new Map<string, SymbolState>();
  const nextAt = new Map<string, number>();
  const decisions: ReplayDecision[] = [];
  for (const event of events) {
    if (!event.symbol) continue;
    const state = states.get(event.symbol) ?? blankState();
    applyEvent(state, event);
    states.set(event.symbol, state);
    const now = clockOf(event);
    if (now == null || now < (nextAt.get(event.symbol) ?? Number.NEGATIVE_INFINITY)) continue;
    if (event.stream !== "bookTicker" && event.stream !== "historical-kline" && event.stream !== "kline_1m" && event.stream !== "rest-kline") continue;
    const market = marketFromState(event.symbol, state, now, event.dataset);
    const indicators = indicatorSnapshot(market);
    const base = {
      mode,
      decisionTimestamp: now,
      symbol: event.symbol,
      indicators,
      validated: false as const,
      bookAvailable: market.bookValid,
      freshnessMs: market.eventAgeMs ?? null,
    };
    let decision: ReplayDecision;
    if (mode !== "reduced-feature") {
      if (!market.bookValid) {
        decision = { ...base, baseline: "frozen", direction: "wait", entryEligible: false, score: null, rejected: ["호가가 없어 기존 엔진을 호출하지 않았습니다."], estimatedCostBps: null };
      } else {
        const judgment = judgeSymbol(market, now, ARENA_ASSUMED_TAKER_FEE);
        decision = {
          ...base,
          baseline: "frozen",
          direction: judgment.direction,
          entryEligible: judgment.direction === "long" || judgment.direction === "short",
          score: judgment.score,
          rejected: judgment.reasonsMissing,
          estimatedCostBps: judgment.costBps,
        };
      }
    } else {
      const direction = indicators.ret1 == null || indicators.ret1 === 0 ? "wait" : indicators.ret1 > 0 ? "long" : "short";
      decision = {
        ...base,
        baseline: "one-minute",
        direction,
        entryEligible: direction !== "wait",
        score: null,
        rejected: indicators.ret1 == null ? ["1분 수익률이 없습니다."] : [],
        estimatedCostBps: null,
      };
    }
    decisions.push(decision);
    nextAt.set(event.symbol, now + stepMs);
  }
  return decisions;
}

export function replaySignature(events: ResearchEvent[], mode: ResearchMode): string {
  const rows: string[] = [];
  for (let index = 0; index < events.length; index += 1) {
    const decision = mode === "reduced-feature" ? oneMinuteDecision(events, index, mode) : decideAt(events, index, mode);
    if (!decision) continue;
    rows.push(`${decision.decisionTimestamp}:${decision.symbol}:${decision.direction}:${decision.entryEligible}:${decision.score}`);
  }
  return rows.join("|");
}

export function quoteVisibleAt(events: ResearchEvent[], symbol: string, target: number): { bid: number; ask: number } | null {
  let bid = 0;
  let ask = 0;
  let seen = false;
  for (const event of events) {
    if (event.symbol !== symbol || event.stream !== "bookTicker") continue;
    const clock = event.receivedTimestamp ?? exchangeMillis(event.exchangeTimestamp, event.timestampUnit);
    if (clock == null || clock > target) break;
    const fields = fieldsForEvent(event);
    if (fields.bid != null && fields.ask != null && fields.ask > fields.bid) {
      bid = fields.bid;
      ask = fields.ask;
      seen = true;
    }
  }
  return seen ? { bid, ask } : null;
}

export function futureQuote(events: ResearchEvent[], symbol: string, afterIndex: number, target: number): { bid: number; ask: number } | null {
  for (let index = afterIndex + 1; index < events.length; index += 1) {
    const event = events[index];
    if (!event || event.symbol !== symbol || event.stream !== "bookTicker") continue;
    const clock = event.receivedTimestamp ?? exchangeMillis(event.exchangeTimestamp, event.timestampUnit);
    if (clock == null) continue;
    if (clock < target) continue;
    const fields = fieldsForEvent(event);
    if (fields.bid != null && fields.ask != null && fields.ask > fields.bid) return { bid: fields.bid, ask: fields.ask };
  }
  return null;
}

export function createMarketCursor(): {
  apply(event: ResearchEvent): { symbol: string | null; now: number | null; market: SymbolMarket | null };
} {
  const states = new Map<string, SymbolState>();
  return {
    apply(event) {
      if (!event.symbol) return { symbol: null, now: null, market: null };
      const state = states.get(event.symbol) ?? blankState();
      applyEvent(state, event);
      states.set(event.symbol, state);
      const now = clockOf(event);
      if (now == null) return { symbol: event.symbol, now: null, market: null };
      return {
        symbol: event.symbol,
        now,
        market: marketFromState(event.symbol, state, now, event.dataset),
      };
    },
  };
}

export function firstExecutableQuote(
  events: ResearchEvent[],
  symbol: string,
  target: number,
  endExclusive: number | null,
): { bid: number; ask: number; at: number } | null {
  for (const event of events) {
    if (event.symbol !== symbol || event.stream !== "bookTicker") continue;
    if (event.issues.includes("invalid-price") || event.issues.includes("crossed-book")) continue;
    const clock = event.receivedTimestamp ?? exchangeMillis(event.exchangeTimestamp, event.timestampUnit);
    if (clock == null || clock < target) continue;
    if (endExclusive != null && clock >= endExclusive) return null;
    const fields = fieldsForEvent(event);
    if (fields.bid != null && fields.ask != null && fields.bid > 0 && fields.ask > fields.bid) {
      return { bid: fields.bid, ask: fields.ask, at: clock };
    }
  }
  return null;
}

export function datasetKind(events: ResearchEvent[]): ResearchDatasetKind | "mixed" | "empty" {
  const kinds = new Set(events.map((event) => event.dataset));
  if (kinds.size === 0) return "empty";
  if (kinds.size > 1) return "mixed";
  return [...kinds][0] ?? "empty";
}
