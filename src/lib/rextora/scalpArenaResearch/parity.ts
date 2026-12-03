import { ARENA_ASSUMED_TAKER_FEE, ARENA_STALE_MS } from "../scalpArena/constants";
import { assessBook } from "../scalpArena/book";
import { judgeSymbol } from "../scalpArena/judgment";
import type { CandleBar, Judgment, SymbolMarket } from "../scalpArena/types";
import { sha256Hex } from "./checksum";
import {
  emptyParsed,
  exchangeMillis,
  parseResearchPayload,
  type ParsedMarketFields,
  type ResearchEvent,
} from "./events";
import { indicatorSnapshot } from "./replay";

export const JUDGMENT_INPUT_SCHEMA_VERSION = 1 as const;
export const RESEARCH_DECISION_CADENCE_MS = 1_000;

/**
 * STEP 11 paired a live wall-clock decision with the nearest replay
 * decision for the same symbol inside 1.5 seconds. Those were not the
 * same decision, so the mismatch count is not a parity rate.
 */
export function explainStep11Pairing(report: {
  liveCount: number;
  replayCount: number;
  matched: number;
  mismatched: number;
}): {
  method: "nearest-same-symbol-within-1500ms";
  liveSchedule: string;
  replaySchedule: string;
  comparable: false;
  parityPercent: null;
  confirmedSameDecisionScoreMismatches: null;
  liveCount: number;
  replayCount: number;
  nearestNeighborMatches: number;
  nearestNeighborDifferences: number;
  scheduleGap: number;
  reasonKo: string;
} {
  return {
    method: "nearest-same-symbol-within-1500ms",
    liveSchedule: "1초 벽시계 타이머와 당시 허브 스냅샷",
    replaySchedule: "기록된 호가 이벤트의 별도 1초 간격",
    comparable: false,
    parityPercent: null,
    confirmedSameDecisionScoreMismatches: null,
    liveCount: report.liveCount,
    replayCount: report.replayCount,
    nearestNeighborMatches: report.matched,
    nearestNeighborDifferences: report.mismatched,
    scheduleGap: report.liveCount - report.replayCount,
    reasonKo: "실시간 5405건과 재생 5080건은 같은 결정 목록이 아닙니다. 1.5초 안의 가까운 결정을 짝지으면 서로 다른 시각의 점수 차이가 불일치로 들어갑니다. 저장된 예시 5건은 방향은 모두 대기이고 점수만 달랐습니다. 나머지 차이는 결정 원문이 버려져 같은 결정의 점수 불일치로 확정할 수 없습니다.",
  };
}

export function eventHasDecisionBoundary(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const row = value as { decisionId?: unknown; inputHash?: unknown; lastEventSequence?: unknown };
  return typeof row.decisionId === "string" && typeof row.inputHash === "string" && typeof row.lastEventSequence === "number";
}

export interface CanonicalJudgmentInput {
  schemaVersion: typeof JUDGMENT_INPUT_SCHEMA_VERSION;
  symbol: string;
  decisionTimestamp: number;
  feeRate: number;
  bid: number;
  ask: number;
  bidQty: number;
  askQty: number;
  last: number;
  receivedAt: number;
  bookValid: boolean;
  bookIssue: string | null;
  depthBidQty: number | null;
  depthAskQty: number | null;
  tradeBuyQty: number | null;
  tradeSellQty: number | null;
  previousTradeImbalance: number | null;
  markPrice: number | null;
  indexPrice: number | null;
  fundingRate: number | null;
  candles: CandleBar[];
}

export interface JudgmentIndicators {
  pressure: number | null;
  taker: number | null;
  ret1: number | null;
  ret5: number | null;
  vwapGap: number | null;
  spreadBps: number | null;
}

export interface RecordedJudgmentOutput {
  direction: Judgment["direction"];
  score: number | null;
  costBps: number | null;
  expectedMoveBps: number | null;
  blockedReason: string | null;
  reasonsMet: string[];
  reasonsMissing: string[];
  pressure: number | null;
  volatility: number | null;
  flow: Judgment["flow"];
  entryEligible: boolean;
  indicators: JudgmentIndicators;
}

export interface ResearchDecisionRecord {
  datasetId: string;
  symbol: string;
  decisionId: string;
  decisionTimestamp: number;
  decisionSequence: number;
  lastEventSequence: number;
  judgmentSourceHash: string;
  inputSchemaVersion: typeof JUDGMENT_INPUT_SCHEMA_VERSION;
  input: CanonicalJudgmentInput;
  inputHash: string;
  output: RecordedJudgmentOutput;
}

interface SymbolCursor {
  bid: number;
  ask: number;
  bidQty: number;
  askQty: number;
  bookUpdateId: number;
  bookReceivedAt: number;
  bookExchangeAt: number | null;
  depthBids: Array<[number, number]>;
  depthAsks: Array<[number, number]>;
  depthSeen: boolean;
  depthOk: boolean;
  trades: Array<{ at: number; buy: number; sell: number; id: number }>;
  seenTrades: number[];
  candles: Map<number, CandleBar>;
  markPrice: number | null;
  indexPrice: number | null;
  fundingRate: number | null;
}

function blankSymbol(): SymbolCursor {
  return {
    bid: 0,
    ask: 0,
    bidQty: 0,
    askQty: 0,
    bookUpdateId: 0,
    bookReceivedAt: 0,
    bookExchangeAt: null,
    depthBids: [],
    depthAsks: [],
    depthSeen: false,
    depthOk: false,
    trades: [],
    seenTrades: [],
    candles: new Map(),
    markPrice: null,
    indexPrice: null,
    fundingRate: null,
  };
}

function stableJson(value: unknown): string {
  const sort = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(sort);
    if (item && typeof item === "object") {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(item as Record<string, unknown>).sort()) {
        out[key] = sort((item as Record<string, unknown>)[key]);
      }
      return out;
    }
    return item;
  };
  return JSON.stringify(sort(value));
}

export function hashCanonicalInput(input: CanonicalJudgmentInput): string {
  return sha256Hex(Buffer.from(stableJson(input)));
}

export function canonicalFromMarket(market: SymbolMarket, decisionTimestamp: number, feeRate = ARENA_ASSUMED_TAKER_FEE): CanonicalJudgmentInput {
  return {
    schemaVersion: JUDGMENT_INPUT_SCHEMA_VERSION,
    symbol: market.symbol,
    decisionTimestamp,
    feeRate,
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
    markPrice: market.markPrice,
    indexPrice: market.indexPrice,
    fundingRate: market.fundingRate,
    candles: market.candles.map((candle) => ({ ...candle })),
  };
}

export function marketFromCanonical(input: CanonicalJudgmentInput): SymbolMarket {
  return {
    symbol: input.symbol,
    bid: input.bid,
    ask: input.ask,
    bidQty: input.bidQty,
    askQty: input.askQty,
    last: input.last,
    candles: input.candles.map((candle) => ({ ...candle })),
    fundingRate: input.fundingRate,
    markPrice: input.markPrice,
    indexPrice: input.indexPrice,
    openInterest: null,
    bookValid: input.bookValid,
    bookIssue: input.bookIssue,
    receivedAt: input.receivedAt,
    source: "binance-public",
    depthBidQty: input.depthBidQty,
    depthAskQty: input.depthAskQty,
    tradeBuyQty: input.tradeBuyQty,
    tradeSellQty: input.tradeSellQty,
    previousTradeImbalance: input.previousTradeImbalance,
  };
}

export function outputFromJudgment(market: SymbolMarket, judgment: Judgment): RecordedJudgmentOutput {
  return {
    direction: judgment.direction,
    score: judgment.score,
    costBps: judgment.costBps,
    expectedMoveBps: judgment.expectedMoveBps,
    blockedReason: judgment.blockedReason,
    reasonsMet: [...judgment.reasonsMet],
    reasonsMissing: [...judgment.reasonsMissing],
    pressure: judgment.pressure,
    volatility: judgment.volatility,
    flow: judgment.flow,
    entryEligible: judgment.direction === "long" || judgment.direction === "short",
    indicators: indicatorSnapshot(market),
  };
}

export function judgeCanonical(input: CanonicalJudgmentInput): RecordedJudgmentOutput {
  const market = marketFromCanonical(input);
  return outputFromJudgment(market, judgeSymbol(market, input.decisionTimestamp, input.feeRate));
}

function sameList(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameNumber(left: number | null, right: number | null): boolean {
  if (left == null || right == null) return left === right;
  return Object.is(left, right);
}

export function outputDifferences(left: RecordedJudgmentOutput, right: RecordedJudgmentOutput): string[] {
  const diffs: string[] = [];
  if (left.direction !== right.direction) diffs.push("direction");
  if (!sameNumber(left.score, right.score)) diffs.push("score");
  if (left.entryEligible !== right.entryEligible) diffs.push("entryEligible");
  if (left.blockedReason !== right.blockedReason) diffs.push("blockedReason");
  if (!sameList(left.reasonsMissing, right.reasonsMissing)) diffs.push("reasonsMissing");
  if (!sameList(left.reasonsMet, right.reasonsMet)) diffs.push("reasonsMet");
  if (!sameNumber(left.costBps, right.costBps)) diffs.push("costBps");
  if (!sameNumber(left.expectedMoveBps, right.expectedMoveBps)) diffs.push("expectedMoveBps");
  if (!sameNumber(left.pressure, right.pressure)) diffs.push("pressure");
  if (!sameNumber(left.volatility, right.volatility)) diffs.push("volatility");
  if (left.flow !== right.flow) diffs.push("flow");
  for (const key of ["pressure", "taker", "ret1", "ret5", "vwapGap", "spreadBps"] as const) {
    if (!sameNumber(left.indicators[key], right.indicators[key])) diffs.push(`indicator.${key}`);
  }
  return diffs;
}

function symbolState(map: Map<string, SymbolCursor>, symbol: string): SymbolCursor {
  const existing = map.get(symbol);
  if (existing) return existing;
  const created = blankSymbol();
  map.set(symbol, created);
  return created;
}

function fieldsFromRaw(event: ResearchEvent): { stream: string; fields: ParsedMarketFields; exchangeAt: number | null; updateId: number | null; tradeId: number | null } {
  if (event.stream === "rest-kline" || event.stream === "historical-kline") {
    const fields = emptyParsed();
    try {
      const body = JSON.parse(event.rawPayload) as { candle?: ParsedMarketFields["candle"] };
      if (body.candle && body.candle.close > 0) fields.candle = { ...body.candle };
    } catch {
      // A seed without a readable candle is ignored. Nothing is invented.
    }
    return {
      stream: event.stream,
      fields,
      exchangeAt: exchangeMillis(event.exchangeTimestamp, event.timestampUnit),
      updateId: null,
      tradeId: null,
    };
  }
  const parsed = parseResearchPayload(event.rawPayload);
  return {
    stream: parsed.stream === "unknown" ? event.stream : parsed.stream,
    fields: parsed.fields,
    exchangeAt: exchangeMillis(parsed.exchangeTimestamp, parsed.timestampUnit),
    updateId: parsed.exchangeUpdateId,
    tradeId: parsed.tradeId,
  };
}

function applyParsed(state: SymbolCursor, event: ResearchEvent): void {
  const parsed = fieldsFromRaw(event);
  const received = event.receivedTimestamp;
  const exchangeAt = parsed.exchangeAt;
  const fields = parsed.fields;
  if (parsed.stream === "bookTicker") {
    const updateId = parsed.updateId ?? 0;
    if (updateId > 0 && updateId <= state.bookUpdateId) return;
    if (fields.bid == null || fields.ask == null || !(fields.bid > 0) || !(fields.ask > fields.bid)) return;
    state.bookUpdateId = updateId;
    state.bid = fields.bid;
    state.ask = fields.ask;
    state.bidQty = fields.bidQty ?? 0;
    state.askQty = fields.askQty ?? 0;
    state.bookExchangeAt = exchangeAt;
    if (received != null) state.bookReceivedAt = received;
    return;
  }
  if (parsed.stream === "depth10") {
    if (fields.depthBids.length === 0 && fields.depthAsks.length === 0) return;
    state.depthBids = fields.depthBids.map((row) => [row[0], row[1]]);
    state.depthAsks = fields.depthAsks.map((row) => [row[0], row[1]]);
    state.depthSeen = true;
    const assessment = assessBook(state.depthBids, state.depthAsks);
    state.depthOk = assessment.ok;
    if (assessment.ok && state.bookReceivedAt === 0) {
      state.bid = state.depthBids[0]?.[0] ?? 0;
      state.ask = state.depthAsks[0]?.[0] ?? 0;
      state.bidQty = state.depthBids[0]?.[1] ?? 0;
      state.askQty = state.depthAsks[0]?.[1] ?? 0;
      state.bookExchangeAt = exchangeAt;
      if (received != null) state.bookReceivedAt = received;
    }
    return;
  }
  if ((parsed.stream === "kline_1m" || parsed.stream === "rest-kline" || parsed.stream === "historical-kline") && fields.candle) {
    const candle = { ...fields.candle };
    state.candles.set(candle.time, candle);
    if (state.candles.size > 180) {
      const oldest = [...state.candles.keys()].sort((a, b) => a - b).slice(0, state.candles.size - 180);
      for (const time of oldest) state.candles.delete(time);
    }
    return;
  }
  if (parsed.stream === "aggTrade" && fields.tradeQty != null && fields.tradeQty > 0) {
    const id = parsed.tradeId ?? 0;
    if (id > 0 && state.seenTrades.includes(id)) return;
    if (id > 0) {
      state.seenTrades.push(id);
      if (state.seenTrades.length > 400) state.seenTrades.splice(0, 200);
    }
    const at = exchangeAt ?? received;
    if (at == null) return;
    const buy = fields.buyerIsMaker === true ? 0 : fields.tradeQty;
    const sell = fields.buyerIsMaker === true ? fields.tradeQty : 0;
    state.trades.push({ at, buy, sell, id });
    if (received != null) {
      const cutoff = received - 8_000;
      state.trades = state.trades.filter((trade) => trade.at >= cutoff);
    }
    return;
  }
  if (parsed.stream === "markPrice") {
    state.markPrice = fields.markPrice;
    state.indexPrice = fields.indexPrice;
    state.fundingRate = fields.fundingRate;
  }
}

export function marketFromCursor(state: SymbolCursor, symbol: string, decisionTimestamp: number): SymbolMarket | null {
  if (!(state.bid > 0) || !(state.ask > state.bid)) return null;
  const fresh = decisionTimestamp - state.bookReceivedAt <= ARENA_STALE_MS;
  const top = assessBook([[state.bid, state.bidQty]], [[state.ask, state.askQty]]);
  const book = state.depthOk ? { ok: true, issue: null } : top;
  const recent = state.trades.filter((trade) => trade.at >= decisionTimestamp - 3_000);
  const prior = state.trades.filter((trade) => trade.at < decisionTimestamp - 3_000 && trade.at >= decisionTimestamp - 6_000);
  const buy = recent.reduce((sum, trade) => sum + trade.buy, 0);
  const sell = recent.reduce((sum, trade) => sum + trade.sell, 0);
  const priorBuy = prior.reduce((sum, trade) => sum + trade.buy, 0);
  const priorSell = prior.reduce((sum, trade) => sum + trade.sell, 0);
  const candles = [...state.candles.values()]
    .filter((candle) => candle.time <= decisionTimestamp)
    .sort((a, b) => a.time - b.time)
    .slice(-180)
    .map((candle) => ({ ...candle }));
  return {
    symbol,
    bid: state.bid,
    ask: state.ask,
    bidQty: state.bidQty,
    askQty: state.askQty,
    last: (state.bid + state.ask) / 2,
    candles,
    fundingRate: state.fundingRate,
    markPrice: state.markPrice,
    indexPrice: state.indexPrice,
    openInterest: null,
    bookValid: fresh && book.ok,
    bookIssue: fresh ? book.issue : "시세가 오래되어 신규 진입을 막았습니다.",
    receivedAt: state.bookReceivedAt,
    source: "binance-public",
    depthBidQty: state.depthSeen ? state.depthBids.reduce((sum, row) => sum + row[1], 0) : null,
    depthAskQty: state.depthSeen ? state.depthAsks.reduce((sum, row) => sum + row[1], 0) : null,
    tradeBuyQty: recent.length ? buy : null,
    tradeSellQty: recent.length ? sell : null,
    previousTradeImbalance: priorBuy + priorSell > 0 ? (priorBuy - priorSell) / (priorBuy + priorSell) : null,
    eventAgeMs: state.bookExchangeAt != null ? Math.max(0, decisionTimestamp - state.bookExchangeAt) : null,
  };
}

export function createResearchCursor(): {
  apply(event: ResearchEvent): void;
  market(symbol: string, decisionTimestamp: number): SymbolMarket | null;
  contiguousThrough(sequence: number): boolean;
  duplicateSequences: number;
} {
  const symbols = new Map<string, SymbolCursor>();
  const seen = new Set<number>();
  let max = 0;
  let duplicateSequences = 0;
  let gap = false;
  return {
    apply(event) {
      if (seen.has(event.ingestSequence)) {
        duplicateSequences += 1;
        return;
      }
      if (max > 0 && event.ingestSequence > max + 1) gap = true;
      seen.add(event.ingestSequence);
      max = Math.max(max, event.ingestSequence);
      if (!event.symbol) return;
      applyParsed(symbolState(symbols, event.symbol), event);
    },
    market(symbol, decisionTimestamp) {
      const state = symbols.get(symbol);
      if (!state) return null;
      return marketFromCursor(state, symbol, decisionTimestamp);
    },
    contiguousThrough(sequence) {
      if (gap || duplicateSequences > 0 || sequence < 1) return false;
      for (let index = 1; index <= sequence; index += 1) {
        if (!seen.has(index)) return false;
      }
      return true;
    },
    get duplicateSequences() {
      return duplicateSequences;
    },
  };
}

export interface DecisionDraft {
  datasetId: string;
  symbol: string;
  decisionTimestamp: number;
  decisionSequence: number;
  lastEventSequence: number;
  judgmentSourceHash: string;
  market: SymbolMarket;
}

export function sealDecision(draft: DecisionDraft, seenIds: Set<string>): { ok: true; record: ResearchDecisionRecord } | { ok: false; reason: "duplicate-decision-id" } {
  const decisionId = `${draft.datasetId}:${draft.symbol}:${draft.decisionSequence}`;
  if (seenIds.has(decisionId)) return { ok: false, reason: "duplicate-decision-id" };
  seenIds.add(decisionId);
  const input = canonicalFromMarket(draft.market, draft.decisionTimestamp);
  const output = judgeCanonical(input);
  return {
    ok: true,
    record: {
      datasetId: draft.datasetId,
      symbol: draft.symbol,
      decisionId,
      decisionTimestamp: draft.decisionTimestamp,
      decisionSequence: draft.decisionSequence,
      lastEventSequence: draft.lastEventSequence,
      judgmentSourceHash: draft.judgmentSourceHash,
      inputSchemaVersion: JUDGMENT_INPUT_SCHEMA_VERSION,
      input,
      inputHash: hashCanonicalInput(input),
      output,
    },
  };
}

export interface ReplayFailure {
  decisionId: string;
  symbol: string;
  reason: string;
  fields: string[];
  liveInputHash: string;
  replayInputHash: string | null;
  liveOutput: RecordedJudgmentOutput;
  replayOutput: RecordedJudgmentOutput | null;
}

export interface ParityComparison {
  liveDecisions: number;
  replayDecisions: number;
  matchedDecisions: number;
  missingDecisions: number;
  extraDecisions: number;
  duplicateDecisions: number;
  inputHashMismatches: number;
  scoreMismatches: number;
  directionMismatches: number;
  eligibilityMismatches: number;
  rejectionMismatches: number;
  checkAFailures: number;
  checkBFailures: number;
  unrecoverable: number;
  numericTolerance: null;
  pass: boolean;
  failures: ReplayFailure[];
}

function logIsContiguous(events: ResearchEvent[], through: number): boolean {
  const seen = new Set<number>();
  for (const event of events) {
    if (event.ingestSequence < 1 || event.ingestSequence > through) continue;
    if (seen.has(event.ingestSequence)) return false;
    seen.add(event.ingestSequence);
  }
  for (let index = 1; index <= through; index += 1) {
    if (!seen.has(index)) return false;
  }
  return true;
}

export function rebuildInputAtBoundary(
  events: ResearchEvent[],
  record: ResearchDecisionRecord,
): { ok: true; input: CanonicalJudgmentInput; output: RecordedJudgmentOutput } | { ok: false; reason: string } {
  if (!logIsContiguous(events, record.lastEventSequence)) {
    return { ok: false, reason: "이벤트 순서가 비어 있거나 중복이라 그 시점의 시세를 복원하지 않습니다." };
  }
  const cursor = createResearchCursor();
  const ordered = events
    .filter((event) => event.ingestSequence <= record.lastEventSequence)
    .sort((a, b) => a.ingestSequence - b.ingestSequence);
  for (const event of ordered) cursor.apply(event);
  const market = cursor.market(record.symbol, record.decisionTimestamp);
  if (!market) return { ok: false, reason: "그 시점까지 복원된 호가가 없습니다." };
  const input = canonicalFromMarket(market, record.decisionTimestamp, record.input.feeRate);
  return { ok: true, input, output: judgeCanonical(input) };
}

export function compareDecisionLog(events: ResearchEvent[], records: ResearchDecisionRecord[]): ParityComparison {
  const failures: ReplayFailure[] = [];
  const ids = new Set<string>();
  let duplicates = 0;
  let checkAFailures = 0;
  let checkBFailures = 0;
  let unrecoverable = 0;
  let inputHashMismatches = 0;
  let scoreMismatches = 0;
  let directionMismatches = 0;
  let eligibilityMismatches = 0;
  let rejectionMismatches = 0;
  let matched = 0;
  let replayDecisions = 0;
  const unique: ResearchDecisionRecord[] = [];
  for (const record of records) {
    if (ids.has(record.decisionId)) {
      duplicates += 1;
      failures.push({
        decisionId: record.decisionId,
        symbol: record.symbol,
        reason: "같은 결정 식별자가 두 번 있습니다.",
        fields: ["decisionId"],
        liveInputHash: record.inputHash,
        replayInputHash: null,
        liveOutput: record.output,
        replayOutput: null,
      });
      continue;
    }
    ids.add(record.decisionId);
    unique.push(record);
  }
  const pending = new Map<number, ResearchDecisionRecord[]>();
  for (const record of unique) {
    const replayed = judgeCanonical(record.input);
    const replayedHash = hashCanonicalInput(record.input);
    const checkA = outputDifferences(record.output, replayed);
    if (replayedHash !== record.inputHash || checkA.length > 0) {
      checkAFailures += 1;
      failures.push({
        decisionId: record.decisionId,
        symbol: record.symbol,
        reason: "저장한 입력으로 판단을 다시 계산해도 출력이 같지 않습니다.",
        fields: replayedHash === record.inputHash ? checkA : ["inputHash", ...checkA],
        liveInputHash: record.inputHash,
        replayInputHash: replayedHash,
        liveOutput: record.output,
        replayOutput: replayed,
      });
    }
    const group = pending.get(record.lastEventSequence) ?? [];
    group.push(record);
    pending.set(record.lastEventSequence, group);
  }
  const ordered = [...events].sort((a, b) => a.ingestSequence - b.ingestSequence);
  const cursor = createResearchCursor();
  const seen = new Set<number>();
  let expected = 1;
  let brokenAt: number | null = null;
  for (const event of ordered) {
    if (seen.has(event.ingestSequence) || event.ingestSequence !== expected) {
      brokenAt = expected;
      break;
    }
    seen.add(event.ingestSequence);
    expected += 1;
    cursor.apply(event);
    const due = pending.get(event.ingestSequence);
    if (!due) continue;
    for (const record of due) {
      if (brokenAt != null) continue;
      const market = cursor.market(record.symbol, record.decisionTimestamp);
      if (!market) {
        checkBFailures += 1;
        unrecoverable += 1;
        failures.push({
          decisionId: record.decisionId,
          symbol: record.symbol,
          reason: "그 시점까지 복원된 호가가 없습니다.",
          fields: ["reconstruction"],
          liveInputHash: record.inputHash,
          replayInputHash: null,
          liveOutput: record.output,
          replayOutput: null,
        });
        continue;
      }
      const input = canonicalFromMarket(market, record.decisionTimestamp, record.input.feeRate);
      const output = judgeCanonical(input);
      replayDecisions += 1;
      const rebuiltHash = hashCanonicalInput(input);
      const fields = outputDifferences(record.output, output);
      const hashDiff = rebuiltHash !== record.inputHash;
      if (hashDiff) inputHashMismatches += 1;
      if (fields.includes("score")) scoreMismatches += 1;
      if (fields.includes("direction")) directionMismatches += 1;
      if (fields.includes("entryEligible")) eligibilityMismatches += 1;
      if (fields.includes("blockedReason") || fields.includes("reasonsMissing") || fields.includes("reasonsMet")) rejectionMismatches += 1;
      if (hashDiff || fields.length > 0) {
        checkBFailures += 1;
        failures.push({
          decisionId: record.decisionId,
          symbol: record.symbol,
          reason: "원시를 경계까지 다시 쌓은 입력이 실시간 입력과 다릅니다.",
          fields: hashDiff ? ["inputHash", ...fields] : fields,
          liveInputHash: record.inputHash,
          replayInputHash: rebuiltHash,
          liveOutput: record.output,
          replayOutput: output,
        });
        continue;
      }
      matched += 1;
    }
  }
  if (brokenAt != null) {
    for (const [sequence, group] of pending) {
      if (sequence < brokenAt) continue;
      for (const record of group) {
        if (failures.some((failure) => failure.decisionId === record.decisionId && failure.fields.includes("reconstruction"))) continue;
        checkBFailures += 1;
        unrecoverable += 1;
        failures.push({
          decisionId: record.decisionId,
          symbol: record.symbol,
          reason: "이벤트 순서가 비어 있거나 중복이라 그 시점의 시세를 복원하지 않습니다.",
          fields: ["reconstruction"],
          liveInputHash: record.inputHash,
          replayInputHash: null,
          liveOutput: record.output,
          replayOutput: null,
        });
      }
    }
  }
  for (const [sequence, group] of pending) {
    if (brokenAt != null && sequence >= brokenAt) continue;
    if (seen.has(sequence)) continue;
    for (const record of group) {
      checkBFailures += 1;
      unrecoverable += 1;
      failures.push({
        decisionId: record.decisionId,
        symbol: record.symbol,
        reason: "결정이 가리키는 이벤트 번호가 기록에 없습니다.",
        fields: ["reconstruction"],
        liveInputHash: record.inputHash,
        replayInputHash: null,
        liveOutput: record.output,
        replayOutput: null,
      });
    }
  }
  const missing = unique.length - replayDecisions;
  const pass = duplicates === 0
    && missing === 0
    && checkAFailures === 0
    && checkBFailures === 0
    && inputHashMismatches === 0
    && scoreMismatches === 0
    && directionMismatches === 0
    && eligibilityMismatches === 0
    && rejectionMismatches === 0
    && unrecoverable === 0
    && matched === unique.length;
  return {
    liveDecisions: records.length,
    replayDecisions,
    matchedDecisions: matched,
    missingDecisions: missing,
    extraDecisions: 0,
    duplicateDecisions: duplicates,
    inputHashMismatches,
    scoreMismatches,
    directionMismatches,
    eligibilityMismatches,
    rejectionMismatches,
    checkAFailures,
    checkBFailures,
    unrecoverable,
    numericTolerance: null,
    pass,
    failures,
  };
}
