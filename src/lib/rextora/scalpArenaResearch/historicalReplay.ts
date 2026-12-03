import crypto from "node:crypto";
import { ARENA_ASSUMED_TAKER_FEE, ARENA_STARTING_BALANCE } from "../scalpArena/constants";
import type { Side } from "../scalpArena/types";
import { requestStep13Access, type Step13AccessAttempt } from "./step13Access";
import { chronologicalSplit, segmentOf, type ChronologicalSplit } from "./split";
import { createResearchLifecycle } from "./lifecycle";
import { labelMarketCondition } from "./marketConditions";
import { JUDGMENT_INPUT_SCHEMA_VERSION } from "./parity";
import { idleAccountReport } from "./metrics";
import {
  HISTORICAL_DECISION_CADENCE_MS,
  HISTORICAL_FRESHNESS_PROXY,
  STEP14_DAY_END_MS,
  STEP14_DAY_START_MS,
  STEP14_SYMBOL,
  candlesReady,
  depthSums,
  historicalMarket,
  judgeFrozen,
  readFrozenFeatures,
  simpleReturnDirection,
  tradeFlowAt,
  withZeroBookContribution,
  type HistoricalBook,
} from "./historicalAdapter";
import { createCausalCandleBuilder, type CausalCandle, type CausalTrade } from "./historicalCandleBuilder";
import { quotesFromArray, simulateSignals, type QuoteView, type ResearchSignal, type TapeQuote } from "./historicalExecution";

export const STEP14_SPLIT = chronologicalSplit(STEP14_DAY_START_MS, STEP14_DAY_END_MS);

export interface DecisionRow {
  t: number;
  bookExchangeMs: number;
  providerReceiptMs: number | null;
  bid: number;
  ask: number;
  bidQty: number;
  askQty: number;
  depthBid: number;
  depthAsk: number;
  valid: boolean;
  issue: string | null;
  tradeIndex: number;
  scoreA: number | null;
  directionA: string;
  eligibleA: boolean;
  scoreB: number | null;
  directionB: string;
  eligibleB: boolean;
  directionC: string;
  eligibleC: boolean;
  pressure: number | null;
  taker: number | null;
  ret1: number | null;
  ret5: number | null;
  vwapGap: number | null;
  blocked: string | null;
}

export interface ReplayResult {
  access: Step13AccessAttempt[];
  decisions: DecisionRow[];
  quotes: QuoteView;
  lifecycleA: ReturnType<ReturnType<typeof createResearchLifecycle>["report"]>;
  lifecycleB: ReturnType<ReturnType<typeof createResearchLifecycle>["report"]>;
  tradesA: ReturnType<ReturnType<typeof createResearchLifecycle>["trades"]>;
  tradesB: ReturnType<ReturnType<typeof createResearchLifecycle>["trades"]>;
  bookStats: {
    rows: number;
    valid: number;
    invalid: number;
    crossedOrUnsorted: number;
    missingReceipt: number;
    outOfOrder: number;
    duplicateTimestamp: number;
    gapOver1s: number;
    gapOver4s: number;
    minGapMs: number | null;
    maxGapMs: number | null;
    meanGapMs: number | null;
    medianGapMs: number | null;
  };
  featureCounts: {
    decisions: number;
    allFivePresent: number;
    warmupRejected: number;
    noBook: number;
    stale: number;
  };
  conditions: Record<string, number>;
  hours: Record<string, { decisions: number; eligibleA: number }>;
  freshnessProxy: typeof HISTORICAL_FRESHNESS_PROXY;
  noteKo: string;
}

class QuoteTape implements QuoteView {
  private t: number[] = [];
  private bid: number[] = [];
  private ask: number[] = [];
  private bidQty: number[] = [];
  private askQty: number[] = [];
  length = 0;

  push(quote: TapeQuote): void {
    this.t.push(quote.t);
    this.bid.push(quote.bid);
    this.ask.push(quote.ask);
    this.bidQty.push(quote.bidQty);
    this.askQty.push(quote.askQty);
    this.length += 1;
  }

  at(index: number): TapeQuote {
    if (index < 0 || index >= this.length) throw new Error("호가 위치가 범위를 벗어났습니다.");
    return {
      t: this.t[index] ?? 0,
      bid: this.bid[index] ?? 0,
      ask: this.ask[index] ?? 0,
      bidQty: this.bidQty[index] ?? 0,
      askQty: this.askQty[index] ?? 0,
    };
  }
}

function bookFromRow(row: DecisionRow): HistoricalBook {
  return {
    exchangeMs: row.bookExchangeMs,
    providerReceiptMs: row.providerReceiptMs,
    bids: [[row.bid, row.bidQty]],
    asks: [[row.ask, row.askQty]],
    valid: row.valid,
    issue: row.issue,
  };
}

export function rescoreDecisions(input: {
  rows: DecisionRow[];
  trades: CausalTrade[];
  warmup: CausalCandle[];
  tie: "include-equal-ms" | "exclude-equal-ms";
}): Array<{ t: number; score: number | null; direction: string; eligible: boolean }> {
  const builder = createCausalCandleBuilder(input.warmup);
  let cursor = 0;
  const scored = [];
  for (const row of input.rows) {
    while (cursor < input.trades.length) {
      const trade = input.trades[cursor];
      if (!trade) break;
      const due = input.tie === "include-equal-ms" ? trade.exchangeMs <= row.t : trade.exchangeMs < row.t;
      if (!due) break;
      builder.add(trade);
      cursor += 1;
    }
    const candles = builder.view(row.t);
    const flow = tradeFlowAt(input.trades, cursor, row.t);
    const book = bookFromRow(row);
    const market = historicalMarket({
      book,
      candles,
      now: row.t,
      tradeBuyQty: flow.buy,
      tradeSellQty: flow.sell,
      previousTradeImbalance: flow.previous,
    });
    if (row.valid) {
      market.depthBidQty = row.depthBid;
      market.depthAskQty = row.depthAsk;
    }
    const judgment = judgeFrozen(market, row.t);
    const eligible = candlesReady(candles)
      && judgment.blockedReason == null
      && (judgment.direction === "long" || judgment.direction === "short");
    scored.push({
      t: row.t,
      score: judgment.score,
      direction: judgment.direction,
      eligible,
    });
  }
  return scored;
}

export function decisionHash(rows: Array<{ t: number; score: number | null; direction: string; eligible: boolean }>): string {
  const hash = crypto.createHash("sha256");
  for (const row of rows) hash.update(`${row.t}|${row.score}|${row.direction}|${row.eligible}\n`);
  return hash.digest("hex");
}

function gapPercentile(counts: number[], total: number, fraction: number): number | null {
  if (total === 0) return null;
  const target = Math.ceil(total * fraction);
  let seen = 0;
  for (let gap = 0; gap < counts.length; gap += 1) {
    seen += counts[gap] ?? 0;
    if (seen >= target) return gap;
  }
  return counts.length - 1;
}

export async function replayHistoricalBooks(input: {
  trades: CausalTrade[];
  books: AsyncIterable<HistoricalBook>;
  warmup: CausalCandle[];
  split?: ChronologicalSplit;
  untilMs?: number;
}): Promise<ReplayResult> {
  const split = input.split ?? STEP14_SPLIT;
  const access: Step13AccessAttempt[] = [];
  const development = requestStep13Access(access, "development", "evaluate");
  const validation = requestStep13Access(access, "validation", "evaluate");
  const holdout = requestStep13Access(access, "holdout", "evaluate");
  if (!development.allowed || validation.allowed || holdout.allowed) {
    throw new Error("검증 구간이나 최종 보류 구간의 평가가 허용되었습니다.");
  }
  const devEnd = input.untilMs != null ? Math.min(split.development.end, input.untilMs) : split.development.end;
  const lifecycleA = createResearchLifecycle({ symbols: [STEP14_SYMBOL], now: split.development.start, segment: { start: split.development.start, end: devEnd } });
  const lifecycleB = createResearchLifecycle({ symbols: [STEP14_SYMBOL], now: split.development.start, segment: { start: split.development.start, end: devEnd } });
  const builder = createCausalCandleBuilder(input.warmup);
  const decisions: DecisionRow[] = [];
  const tape = new QuoteTape();
  const conditions: Record<string, number> = {};
  const hours: Record<string, { decisions: number; eligibleA: number }> = {};
  let cursor = 0;
  let lastBook: HistoricalBook | null = null;
  let frozenCandles = builder.view(split.development.start);
  let nextT = split.development.start;
  let previousStamp: number | null = null;
  let rows = 0;
  let valid = 0;
  let invalid = 0;
  let crossedOrUnsorted = 0;
  let missingReceipt = 0;
  let outOfOrder = 0;
  let duplicateTimestamp = 0;
  let gapOver1s = 0;
  let gapOver4s = 0;
  let minGap = Number.POSITIVE_INFINITY;
  let maxGap = 0;
  let gapSum = 0;
  let gapCount = 0;
  const gapCounts = new Array<number>(5_001).fill(0);
  let noBook = 0;
  let stale = 0;
  let warmupRejected = 0;
  let allFive = 0;
  let flushed = false;

  function advance(until: number): void {
    while (cursor < input.trades.length) {
      const trade = input.trades[cursor];
      if (!trade || trade.exchangeMs > until || trade.exchangeMs >= devEnd) break;
      builder.add(trade);
      cursor += 1;
    }
  }

  function decide(t: number): void {
    if (segmentOf(split, t) !== "development") {
      throw new Error("개발 구간 밖에서 판단했습니다.");
    }
    const hour = new Date(t).getUTCHours().toString().padStart(2, "0");
    const hourRow = hours[hour] ?? { decisions: 0, eligibleA: 0 };
    hourRow.decisions += 1;
    hours[hour] = hourRow;
    if (!lastBook || lastBook.exchangeMs > t) {
      noBook += 1;
      return;
    }
    advance(t);
    const candles = builder.view(t);
    frozenCandles = candles;
    const flow = tradeFlowAt(input.trades, cursor, t);
    const market = historicalMarket({
      book: lastBook,
      candles,
      now: t,
      tradeBuyQty: flow.buy,
      tradeSellQty: flow.sell,
      previousTradeImbalance: flow.previous,
    });
    const ready = candlesReady(candles);
    if (!ready) warmupRejected += 1;
    const judgment = judgeFrozen(market, t);
    const ablatedMarket = withZeroBookContribution(market);
    const ablated = judgeFrozen(ablatedMarket, t);
    const features = readFrozenFeatures(market);
    if (features.pressure != null && features.taker != null && features.ret1 != null && features.ret5 != null && features.vwapGap != null) {
      allFive += 1;
    }
    if (judgment.blockedReason?.includes("오래되어")) stale += 1;
    const eligibleA = ready && judgment.blockedReason == null && (judgment.direction === "long" || judgment.direction === "short");
    const eligibleB = ready && ablated.blockedReason == null && (ablated.direction === "long" || ablated.direction === "short");
    const directionC = ready && market.bookValid ? simpleReturnDirection(features.ret1) : "wait";
    const eligibleC = directionC === "long" || directionC === "short";
    if (market.bookValid) {
      lifecycleA.onMarket(market, t);
      if (eligibleA) lifecycleA.onDecision(market, t, judgment.direction as Side);
      lifecycleB.onMarket(ablatedMarket, t);
      if (eligibleB) lifecycleB.onDecision(ablatedMarket, t, ablated.direction as Side);
    }
    if (eligibleA) hourRow.eligibleA += 1;
    const condition = labelMarketCondition({
      schemaVersion: JUDGMENT_INPUT_SCHEMA_VERSION,
      symbol: STEP14_SYMBOL,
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
      fundingRate: null,
      candles: market.candles,
    }, judgment.volatility);
    const key = `${hour}/${condition.spread}/${condition.volatility}/${condition.liquidity}/${condition.directionContext}`;
    conditions[key] = (conditions[key] ?? 0) + 1;
    const depth = lastBook.valid ? depthSums(lastBook) : { bid: 0, ask: 0 };
    decisions.push({
      t,
      bookExchangeMs: lastBook.exchangeMs,
      providerReceiptMs: lastBook.providerReceiptMs,
      bid: market.bid,
      ask: market.ask,
      bidQty: market.bidQty,
      askQty: market.askQty,
      depthBid: depth.bid,
      depthAsk: depth.ask,
      valid: lastBook.valid,
      issue: lastBook.issue,
      tradeIndex: cursor,
      scoreA: judgment.score,
      directionA: judgment.direction,
      eligibleA,
      scoreB: ablated.score,
      directionB: ablated.direction,
      eligibleB,
      directionC,
      eligibleC,
      pressure: features.pressure,
      taker: features.taker,
      ret1: features.ret1,
      ret5: features.ret5,
      vwapGap: features.vwapGap,
      blocked: judgment.blockedReason,
    });
  }

  function flush(limit: number): void {
    while (nextT < limit) {
      decide(nextT);
      nextT += HISTORICAL_DECISION_CADENCE_MS;
    }
  }

  for await (const book of input.books) {
    rows += 1;
    if (rows % 200_000 === 0) console.error(`호가 ${rows}행 처리`);
    if (!Number.isFinite(book.exchangeMs) || book.exchangeMs <= 0) {
      invalid += 1;
      continue;
    }
    if (previousStamp != null) {
      const gap = book.exchangeMs - previousStamp;
      if (gap < 0) outOfOrder += 1;
      else {
        if (gap === 0) duplicateTimestamp += 1;
        if (gap > 1_000) gapOver1s += 1;
        if (gap > 4_000) gapOver4s += 1;
        minGap = Math.min(minGap, gap);
        maxGap = Math.max(maxGap, gap);
        gapSum += gap;
        gapCount += 1;
        const bucket = Math.min(5_000, gap);
        gapCounts[bucket] = (gapCounts[bucket] ?? 0) + 1;
      }
    }
    previousStamp = book.exchangeMs;
    if (!book.valid) {
      invalid += 1;
      if (book.issue?.includes("수신 시각")) missingReceipt += 1;
      else crossedOrUnsorted += 1;
    } else valid += 1;
    if (!flushed && book.exchangeMs >= devEnd) {
      flush(devEnd);
      flushed = true;
    }
    if (book.exchangeMs >= devEnd || book.exchangeMs > split.development.end) continue;
    while (nextT < book.exchangeMs && nextT < devEnd) {
      decide(nextT);
      nextT += HISTORICAL_DECISION_CADENCE_MS;
    }
    if (!book.valid) continue;
    lastBook = book;
    tape.push({
      t: book.exchangeMs,
      bid: book.bids[0]?.[0] ?? 0,
      ask: book.asks[0]?.[0] ?? 0,
      bidQty: book.bids[0]?.[1] ?? 0,
      askQty: book.asks[0]?.[1] ?? 0,
    });
    if (lifecycleA.openCount() > 0 || lifecycleB.openCount() > 0) {
      const market = historicalMarket({
        book,
        candles: frozenCandles,
        now: book.exchangeMs,
        tradeBuyQty: null,
        tradeSellQty: null,
        previousTradeImbalance: null,
      });
      if (lifecycleA.openCount() > 0) lifecycleA.onMarket(market, book.exchangeMs);
      if (lifecycleB.openCount() > 0) lifecycleB.onMarket(withZeroBookContribution(market), book.exchangeMs);
    }
  }
  if (!flushed) flush(devEnd);

  return {
    access,
    decisions,
    quotes: tape,
    lifecycleA: lifecycleA.report(),
    lifecycleB: lifecycleB.report(),
    tradesA: lifecycleA.trades(),
    tradesB: lifecycleB.trades(),
    bookStats: {
      rows,
      valid,
      invalid,
      crossedOrUnsorted,
      missingReceipt,
      outOfOrder,
      duplicateTimestamp,
      gapOver1s,
      gapOver4s,
      minGapMs: gapCount ? minGap : null,
      maxGapMs: gapCount ? maxGap : null,
      meanGapMs: gapCount ? gapSum / gapCount : null,
      medianGapMs: gapPercentile(gapCounts, gapCount, 0.5),
    },
    featureCounts: {
      decisions: decisions.length,
      allFivePresent: allFive,
      warmupRejected,
      noBook,
      stale,
    },
    conditions,
    hours,
    freshnessProxy: HISTORICAL_FRESHNESS_PROXY,
    noteKo: "개발 구간만 판단했습니다. 호가 나이는 스냅샷의 거래소 시각과 판단 시각의 차이입니다. Tardis 수집 시각은 우리 서버 수신 시각이 아닙니다. 이 재생은 STEP 12의 실시간 일치가 아닙니다.",
  };
}

export function signalsFrom(rows: DecisionRow[], kind: "A" | "B" | "C"): ResearchSignal[] {
  const signals: ResearchSignal[] = [];
  for (const row of rows) {
    const eligible = kind === "A" ? row.eligibleA : kind === "B" ? row.eligibleB : row.eligibleC;
    const direction = kind === "A" ? row.directionA : kind === "B" ? row.directionB : row.directionC;
    if (!eligible || (direction !== "long" && direction !== "short")) continue;
    signals.push({
      t: row.t,
      side: direction,
      bid: row.bid,
      ask: row.ask,
      bidQty: row.bidQty,
      askQty: row.askQty,
    });
  }
  return signals;
}

export function horizonReport(input: {
  rows: DecisionRow[];
  quotes: QuoteView;
  segmentEnd: number;
}): Array<Record<string, number | null>> {
  const horizons = [1_000, 3_000, 5_000, 15_000, 30_000, 60_000];
  return horizons.map((horizonMs) => {
    let hits = 0;
    let checked = 0;
    let boundary = 0;
    let missing = 0;
    let overlapping = 0;
    let grossSum = 0;
    let netSum = 0;
    let longNet = 0;
    let shortNet = 0;
    let longCount = 0;
    let shortCount = 0;
    let openUntil = 0;
    const fee = ARENA_ASSUMED_TAKER_FEE;
    for (const row of input.rows) {
      if (!row.eligibleA || (row.directionA !== "long" && row.directionA !== "short")) continue;
      const exitAt = row.t + horizonMs;
      if (exitAt >= input.segmentEnd) {
        boundary += 1;
        continue;
      }
      const exit = firstQuoteAtOrAfter(input.quotes, exitAt);
      if (!exit || exit.t >= input.segmentEnd) {
        missing += 1;
        continue;
      }
      if (row.t < openUntil) overlapping += 1;
      openUntil = exit.t;
      const entry = row.directionA === "long" ? row.ask : row.bid;
      const exitPrice = row.directionA === "long" ? exit.bid : exit.ask;
      if (!(entry > 0) || !(exitPrice > 0)) {
        missing += 1;
        continue;
      }
      const gross = row.directionA === "long" ? (exitPrice - entry) / entry : (entry - exitPrice) / entry;
      const net = gross - fee * 2;
      checked += 1;
      if (gross > 0) hits += 1;
      grossSum += gross;
      netSum += net;
      if (row.directionA === "long") {
        longNet += net;
        longCount += 1;
      } else {
        shortNet += net;
        shortCount += 1;
      }
    }
    return {
      horizonMs,
      eligibleObservations: checked,
      directionHits: checked ? hits : null,
      directionalAccuracy: checked ? hits / checked : null,
      grossReturnSum: checked ? grossSum : null,
      netReturnSum: checked ? netSum : null,
      longObservations: longCount,
      shortObservations: shortCount,
      longNetReturnSum: longCount ? longNet : null,
      shortNetReturnSum: shortCount ? shortNet : null,
      overlappingObservations: overlapping,
      boundaryRejected: boundary,
      missingPrice: missing,
    };
  });
}

function firstQuoteAtOrAfter(quotes: QuoteView, at: number): TapeQuote | null {
  let low = 0;
  let high = quotes.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const quote = quotes.at(mid);
    if (quote.t >= at) {
      found = mid;
      high = mid - 1;
    } else low = mid + 1;
  }
  return found >= 0 ? quotes.at(found) : null;
}

export function orderBookContribution(rows: DecisionRow[]): {
  compared: number;
  meanScoreDelta: number | null;
  directionChanges: number;
  eligibilityChanges: number;
  onlyA: number;
  onlyB: number;
  commonDirection: number;
} {
  let delta = 0;
  let compared = 0;
  let directionChanges = 0;
  let eligibilityChanges = 0;
  let onlyA = 0;
  let onlyB = 0;
  let commonDirection = 0;
  for (const row of rows) {
    if (row.scoreA != null && row.scoreB != null) {
      delta += row.scoreA - row.scoreB;
      compared += 1;
    }
    if (row.directionA !== row.directionB) directionChanges += 1;
    if (row.eligibleA !== row.eligibleB) eligibilityChanges += 1;
    if (row.eligibleA && row.eligibleB && row.directionA === row.directionB) commonDirection += 1;
    else if (row.eligibleA && !row.eligibleB) onlyA += 1;
    else if (row.eligibleB && !row.eligibleA) onlyB += 1;
  }
  return {
    compared,
    meanScoreDelta: compared ? delta / compared : null,
    directionChanges,
    eligibilityChanges,
    onlyA,
    onlyB,
    commonDirection,
  };
}

export function alwaysWaitAccount() {
  return idleAccountReport(ARENA_STARTING_BALANCE);
}

export { quotesFromArray };
