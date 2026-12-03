import { spawn } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";
import zlib from "node:zlib";
import { ARENA_ASSUMED_TAKER_FEE, ARENA_DEFAULT_MARGIN, ARENA_DEFAULT_LEVERAGE } from "../scalpArena/constants";
import { judgeSymbol } from "../scalpArena/judgment";
import type { HistoricalBook } from "./historicalAdapter";
import { aggTradeFromLine, historicalMarket, parseBookSnapshotLine, tradeFlowAt } from "./historicalAdapter";
import { compareCompletedCandles, createCausalCandleBuilder, type CausalCandle, type CausalTrade } from "./historicalCandleBuilder";
import { parseKlineCsv } from "./events";
import { labelMarketCondition } from "./marketConditions";
import { JUDGMENT_INPUT_SCHEMA_VERSION } from "./parity";
import type { StrategyConfig } from "./step15Candidates";
import { featureParts, scoreFromParts, snapshotImbalanceChange } from "./step15Features";
import type { FundingEvent } from "./step15Funding";
import { simulateEntries, type EntrySignal, type SimAccount, type Tape } from "./step15Simulate";

const NOTIONAL = ARENA_DEFAULT_MARGIN * ARENA_DEFAULT_LEVERAGE;

export interface Observation {
  t: number;
  bid: number;
  ask: number;
  bidQty: number;
  askQty: number;
  pressure: number | null;
  taker: number | null;
  ret1: number | null;
  ret5: number | null;
  volatility: number | null;
  flowNow: number | null;
  flowPrev: number | null;
  vwapGap: number | null;
  spreadBps: number | null;
  depthNotional: number | null;
  direction: "long" | "short" | "wait";
  eligible: boolean;
  blocked: boolean;
  condition: string;
  imbalanceChange1s: number | null;
  grid: {
    bid: number;
    ask: number;
    bidQty: number;
    askQty: number;
    pressure: number | null;
    taker: number | null;
    ret1: number | null;
    flowNow: number | null;
    flowPrev: number | null;
    vwapGap: number | null;
    spreadBps: number | null;
    depthNotional: number | null;
    direction: "long" | "short" | "wait";
    eligible: boolean;
  } | null;
}

export function latestAtOrBefore<T extends { exchangeMs: number }>(rows: T[], boundary: number): T | null {
  let chosen: T | null = null;
  for (const row of rows) {
    if (row.exchangeMs <= boundary) chosen = row;
    else break;
  }
  return chosen;
}

function emptyTape(): Tape {
  return { t: [], bid: [], ask: [], bidQty: [], askQty: [] };
}

function pushTape(tape: Tape, t: number, bid: number, ask: number, bidQty: number, askQty: number): void {
  tape.t.push(t);
  tape.bid.push(bid);
  tape.ask.push(ask);
  tape.bidQty.push(bidQty);
  tape.askQty.push(askQty);
}

function sideOf(value: number | null, threshold: number, reverse = false): "long" | "short" | null {
  if (value == null || Math.abs(value) < threshold) return null;
  const long = value > 0;
  return (reverse ? !long : long) ? "long" : "short";
}

export function signalFor(row: Observation, config: StrategyConfig): "long" | "short" | null {
  if (config.signal === "wait") return null;
  const useGrid = config.observationMs === 500;
  const source = useGrid ? row.grid : row;
  if (!source) return null;
  if (config.signal === "frozen") return source.eligible ? source.direction === "wait" ? null : source.direction : null;
  if (config.signal === "book") return sideOf(source.pressure, 0.2);
  if (config.signal === "taker") return sideOf(source.taker, 0.15);
  if (config.signal === "accel") {
    if (source.flowNow == null || source.flowPrev == null) return null;
    return sideOf(source.flowNow - source.flowPrev, 0.08);
  }
  if (config.signal === "momentum" || config.signal === "trade-only-momentum") return sideOf(source.ret1, 0.0002);
  if (config.signal === "reversion") return sideOf(source.ret1, 0.0002, true);
  if (config.signal === "vwap-confirm") {
    if (source.vwapGap == null || source.ret1 == null) return null;
    if (Math.abs(source.vwapGap) < 0.0004 || Math.sign(source.vwapGap) !== Math.sign(source.ret1) || source.ret1 === 0) return null;
    return source.vwapGap > 0 ? "long" : "short";
  }
  if (source.pressure == null || source.taker == null || source.spreadBps == null || source.depthNotional == null) return null;
  if (Math.abs(source.pressure) < 0.2 || Math.abs(source.taker) < 0.15) return null;
  if (Math.sign(source.pressure) !== Math.sign(source.taker) || source.spreadBps >= 12 || source.depthNotional < 200) return null;
  return source.pressure > 0 ? "long" : "short";
}

function quoteOf(row: Observation, grid: boolean): { bid: number; ask: number; bidQty: number; askQty: number } | null {
  if (!grid) return row;
  return row.grid;
}

export async function buildObservations(input: {
  books: AsyncIterable<HistoricalBook>;
  trades: CausalTrade[];
  warmup: CausalCandle[];
  start: number;
  end: number;
  symbol: string;
  fundingRate: number | null;
}): Promise<{ rows: Observation[]; native: Tape; grid: Tape; bookRows: number; validBooks: number; invalidBooks: number }> {
  const builder = createCausalCandleBuilder(input.warmup);
  let cursor = 0;
  const advance = (until: number) => {
    while (cursor < input.trades.length) {
      const trade = input.trades[cursor];
      if (!trade || trade.exchangeMs > until || trade.exchangeMs >= input.end) break;
      builder.add(trade);
      cursor += 1;
    }
  };
  const rows: Observation[] = [];
  const native = emptyTape();
  const gridTape = emptyTape();
  let lastBook: HistoricalBook | null = null;
  let gridSnap: Observation["grid"] = null;
  let nextT = input.start;
  let nextBoundary = input.start;
  let bookRows = 0;
  let validBooks = 0;
  let invalidBooks = 0;
  let previousPressure: { t: number; value: number | null } | null = null;

  const freezeGrid = (boundary: number) => {
    advance(boundary);
    if (!lastBook || lastBook.exchangeMs > boundary) {
      gridSnap = null;
      return;
    }
    const candles = builder.view(boundary);
    const flow = tradeFlowAt(input.trades, cursor, boundary);
    const market = historicalMarket({
      book: lastBook,
      candles,
      now: boundary,
      tradeBuyQty: flow.buy,
      tradeSellQty: flow.sell,
      previousTradeImbalance: flow.previous,
      symbol: input.symbol,
      fundingRate: input.fundingRate,
    });
    const judgment = judgeSymbol(market, boundary, ARENA_ASSUMED_TAKER_FEE);
    const parts = featureParts(market);
    const eligible = judgment.blockedReason == null && (judgment.direction === "long" || judgment.direction === "short");
    gridSnap = {
      bid: market.bid,
      ask: market.ask,
      bidQty: market.bidQty,
      askQty: market.askQty,
      pressure: parts.pressure,
      taker: parts.taker,
      ret1: parts.ret1,
      flowNow: parts.flowNow,
      flowPrev: parts.flowPrev,
      vwapGap: parts.vwapGap,
      spreadBps: parts.spreadBps,
      depthNotional: parts.depthNotional,
      direction: eligible ? judgment.direction as "long" | "short" : "wait",
      eligible,
    };
    if (market.bookValid) pushTape(gridTape, boundary, market.bid, market.ask, market.bidQty, market.askQty);
  };

  const decide = (t: number) => {
    advance(t);
    if (!lastBook || lastBook.exchangeMs > t) return;
    const candles = builder.view(t);
    const flow = tradeFlowAt(input.trades, cursor, t);
    const market = historicalMarket({
      book: lastBook,
      candles,
      now: t,
      tradeBuyQty: flow.buy,
      tradeSellQty: flow.sell,
      previousTradeImbalance: flow.previous,
      symbol: input.symbol,
      fundingRate: input.fundingRate,
    });
    const judgment = judgeSymbol(market, t, ARENA_ASSUMED_TAKER_FEE);
    const parts = featureParts(market);
    const eligible = judgment.blockedReason == null && (judgment.direction === "long" || judgment.direction === "short");
    const condition = labelMarketCondition({
      schemaVersion: JUDGMENT_INPUT_SCHEMA_VERSION,
      symbol: input.symbol,
      decisionTimestamp: t,
      feeRate: ARENA_ASSUMED_TAKER_FEE,
      bid: market.bid,
      ask: market.ask,
      bidQty: market.bidQty,
      askQty: market.askQty,
      last: market.last,
      receivedAt: market.receivedAt,
      bookValid: market.bookValid,
      bookIssue: market.bookIssue,
      depthBidQty: market.depthBidQty ?? null,
      depthAskQty: market.depthAskQty ?? null,
      tradeBuyQty: market.tradeBuyQty ?? null,
      tradeSellQty: market.tradeSellQty ?? null,
      previousTradeImbalance: market.previousTradeImbalance ?? null,
      markPrice: null,
      indexPrice: null,
      fundingRate: input.fundingRate,
      candles,
    }, judgment.volatility);
    const change = snapshotImbalanceChange(parts.pressure, previousPressure && t - previousPressure.t <= 1_000 ? previousPressure.value : null);
    previousPressure = { t, value: parts.pressure };
    rows.push({
      t,
      bid: market.bid,
      ask: market.ask,
      bidQty: market.bidQty,
      askQty: market.askQty,
      pressure: parts.pressure,
      taker: parts.taker,
      ret1: parts.ret1,
      ret5: parts.ret5,
      volatility: parts.volatility,
      flowNow: parts.flowNow,
      flowPrev: parts.flowPrev,
      vwapGap: parts.vwapGap,
      spreadBps: parts.spreadBps,
      depthNotional: parts.depthNotional,
      direction: eligible ? judgment.direction as "long" | "short" : "wait",
      eligible,
      blocked: judgment.blockedReason != null,
      condition: `${condition.directionContext}/${condition.volatility}/${condition.spread}/${condition.liquidity}`,
      imbalanceChange1s: change,
      grid: gridSnap,
    });
  };

  for await (const book of input.books) {
    bookRows += 1;
    if (book.valid) validBooks += 1;
    else invalidBooks += 1;
    if (book.exchangeMs < input.start) {
      if (book.valid) lastBook = book;
      continue;
    }
    while (nextBoundary < book.exchangeMs && nextBoundary < input.end) {
      freezeGrid(nextBoundary);
      nextBoundary += 500;
    }
    while (nextT < book.exchangeMs && nextT < input.end) {
      decide(nextT);
      nextT += 1_000;
    }
    if (book.valid && book.exchangeMs < input.end) {
      lastBook = book;
      pushTape(native, book.exchangeMs, book.bids[0]?.[0] ?? 0, book.asks[0]?.[0] ?? 0, book.bids[0]?.[1] ?? 0, book.asks[0]?.[1] ?? 0);
    }
    if (book.exchangeMs === nextBoundary && book.exchangeMs < input.end) {
      if (book.valid) lastBook = book;
      freezeGrid(nextBoundary);
      nextBoundary += 500;
    }
  }
  while (nextBoundary < input.end) {
    freezeGrid(nextBoundary);
    nextBoundary += 500;
  }
  while (nextT < input.end) {
    decide(nextT);
    nextT += 1_000;
  }
  return { rows, native, grid: gridTape, bookRows, validBooks, invalidBooks };
}

export function runConfigs(input: {
  rows: Observation[];
  native: Tape;
  grid: Tape;
  configs: StrategyConfig[];
  segmentEnd: number;
  fundingEvents: FundingEvent[] | null;
  symbol: string;
  day: string;
  includeDelay?: boolean;
}): Array<{ config: StrategyConfig; account: SimAccount; delay: SimAccount | null; combined: SimAccount | null }> {
  const out = [];
  for (const config of input.configs) {
    const useGrid = config.observationMs === 500;
    const signals: EntrySignal[] = [];
    for (const row of input.rows) {
      const side = signalFor(row, config);
      const quote = quoteOf(row, useGrid);
      if (!side || !quote) continue;
      signals.push({ t: row.t, side, bid: quote.bid, ask: quote.ask, bidQty: quote.bidQty, askQty: quote.askQty, condition: row.condition });
    }
    const tape = useGrid ? input.grid : input.native;
    const account = simulateEntries({
      tape,
      signals,
      segmentEnd: input.segmentEnd,
      exit: config.exit,
      requireDepth: config.signal !== "frozen" && config.signal !== "wait",
      fundingEvents: input.fundingEvents,
    });
    const delay = input.includeDelay
      ? simulateEntries({ tape, signals, segmentEnd: input.segmentEnd, exit: config.exit, requireDepth: config.signal !== "frozen" && config.signal !== "wait", fundingEvents: input.fundingEvents, delayMs: 500 })
      : null;
    const combined = input.includeDelay
      ? simulateEntries({
        tape,
        signals,
        segmentEnd: input.segmentEnd,
        exit: config.exit,
        requireDepth: config.signal !== "frozen" && config.signal !== "wait",
        fundingEvents: input.fundingEvents,
        delayMs: 500,
        feeRate: ARENA_ASSUMED_TAKER_FEE * 2,
        extraSlippageBps: 2,
      })
      : null;
    out.push({ config, account, delay, combined });
  }
  return out;
}

export function fractionalHorizon(input: {
  rows: Observation[];
  tape: Tape;
  segmentEnd: number;
  horizonMs: number;
}): { observations: number; hits: number; fractionalGross: number; fractionalNet: number; usdtGross: number; usdtNet: number; missing: number; boundary: number; overlapping: number } {
  let observations = 0;
  let hits = 0;
  let fractionalGross = 0;
  let missing = 0;
  let boundary = 0;
  let overlapping = 0;
  let openUntil = Number.NEGATIVE_INFINITY;
  const fee = ARENA_ASSUMED_TAKER_FEE * 2;
  for (const row of input.rows) {
    if (!row.eligible || row.direction === "wait") continue;
    const exitAt = row.t + input.horizonMs;
    if (row.t < openUntil) overlapping += 1;
    else openUntil = exitAt;
    if (exitAt >= input.segmentEnd) {
      boundary += 1;
      continue;
    }
    let low = 0;
    let high = input.tape.t.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if ((input.tape.t[mid] ?? 0) < exitAt) low = mid + 1;
      else high = mid;
    }
    if (low >= input.tape.t.length || (input.tape.t[low] ?? Infinity) >= input.segmentEnd) {
      missing += 1;
      continue;
    }
    const entry = row.direction === "long" ? row.ask : row.bid;
    const exit = row.direction === "long" ? input.tape.bid[low] ?? 0 : input.tape.ask[low] ?? 0;
    if (!(entry > 0) || !(exit > 0)) {
      missing += 1;
      continue;
    }
    const fraction = row.direction === "long" ? (exit - entry) / entry : (entry - exit) / entry;
    observations += 1;
    if (fraction > 0) hits += 1;
    fractionalGross += fraction;
  }
  const fractionalNet = fractionalGross - observations * fee;
  return {
    observations,
    hits,
    fractionalGross,
    fractionalNet,
    usdtGross: fractionalGross * NOTIONAL,
    usdtNet: fractionalNet * NOTIONAL,
    missing,
    boundary,
    overlapping,
  };
}

export function parseIndividualTradeLine(line: string): CausalTrade | null {
  if (!line.trim() || line.startsWith("id,") || line.startsWith("trade_id")) return null;
  const cells = line.split(",");
  if (cells.length < 6) return null;
  const price = Number(cells[1]);
  const qty = Number(cells[2]);
  const stamp = Number(cells[4]);
  if (!(price > 0) || !(qty >= 0) || !(stamp > 1e11)) return null;
  const flag = cells[5]?.trim().toLowerCase();
  return {
    id: Number(cells[0]),
    exchangeMs: stamp > 1e14 ? Math.floor(stamp / 1000) : Math.floor(stamp),
    price,
    qty,
    takerBuy: flag === "false",
  };
}

export function readZipText(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("unzip", ["-p", file]);
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(`unzip exit ${code}`));
      else resolve(Buffer.concat(chunks).toString("utf8"));
    });
  });
}

export async function readZipLines(file: string, onLine: (line: string) => void): Promise<void> {
  const text = await readZipText(file);
  for (const line of text.split(/\r?\n/)) if (line.trim()) onLine(line);
}

export async function* readBooks(file: string, symbol: string): AsyncGenerator<HistoricalBook> {
  const gunzip = zlib.createGunzip();
  const source = fs.createReadStream(file).pipe(gunzip);
  const lines = readline.createInterface({ input: source, crlfDelay: Infinity });
  let failure: Error | null = null;
  gunzip.on("error", (error: Error) => {
    failure = error;
  });
  source.on("error", (error: Error) => {
    failure = error;
  });
  for await (const line of lines) {
    if (failure) throw failure;
    const book = parseBookSnapshotLine(line, symbol);
    if (book) yield book;
  }
  if (failure) throw failure;
}

export async function loadCandles(file: string, before?: number): Promise<CausalCandle[]> {
  const text = await readZipText(file);
  const rows: CausalCandle[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith("open_time,")) continue;
    const parsed = parseKlineCsv(line);
    if (!parsed.candle) continue;
    if (before != null && parsed.candle.time + 60_000 > before) continue;
    rows.push(parsed.candle);
  }
  return rows;
}

export async function loadAggTrades(file: string): Promise<{ trades: CausalTrade[]; rows: number; invalid: number; duplicateIds: number; takerBuy: number; takerSell: number }> {
  const text = await readZipText(file);
  const trades: CausalTrade[] = [];
  let rows = 0;
  let invalid = 0;
  let duplicateIds = 0;
  let takerBuy = 0;
  let takerSell = 0;
  let lastId = Number.NEGATIVE_INFINITY;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith("agg_trade_id,")) continue;
    rows += 1;
    const parsed = aggTradeFromLine(line);
    if (!parsed.trade) {
      invalid += 1;
      continue;
    }
    if (parsed.trade.id === lastId) duplicateIds += 1;
    lastId = parsed.trade.id;
    if (parsed.trade.takerBuy) takerBuy += 1;
    else takerSell += 1;
    trades.push(parsed.trade);
  }
  return { trades, rows, invalid, duplicateIds, takerBuy, takerSell };
}

export function candleReport(trades: CausalTrade[], official: CausalCandle[]) {
  return compareCompletedCandles(trades, official);
}

export function recomputeAblation(rows: Observation[]): Array<{ feature: string; eligible: number; directionChanges: number; sameEligible: number }> {
  return (["book", "taker", "ret1", "ret5", "vwap"] as const).map((feature) => {
    let eligible = 0;
    let directionChanges = 0;
    let sameEligible = 0;
    for (const row of rows) {
      if (row.blocked) continue;
      const scored = scoreRow(row, feature);
      if (scored.eligible) eligible += 1;
      if (scored.direction !== row.direction) directionChanges += 1;
      if (scored.eligible && row.eligible && scored.direction === row.direction) sameEligible += 1;
    }
    return { feature, eligible, directionChanges, sameEligible };
  });
}

function scoreRow(row: Observation, omit: "book" | "taker" | "ret1" | "ret5" | "vwap") {
  return scoreFromParts({
    pressure: row.pressure,
    taker: row.taker,
    ret1: row.ret1,
    ret5: row.ret5,
    vwapGap: row.vwapGap,
    spreadBps: row.spreadBps,
    flowNow: row.flowNow,
    flowPrev: row.flowPrev,
    volatility: row.volatility,
    topImbalance: null,
    micropriceGap: null,
    depthNotional: row.depthNotional,
  }, omit);
}
