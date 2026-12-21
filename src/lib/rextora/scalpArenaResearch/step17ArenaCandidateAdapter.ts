import type { ArenaMarketIntegrityState, ArenaMarketResearchSnapshot, ArenaResearchHorizonSeconds } from "../scalpArena/marketHub";
import { ARENA_STALE_MS } from "../scalpArena/constants";
import { judgeSymbol } from "../scalpArena/judgment";
import type { CandleBar, SymbolMarket } from "../scalpArena/types";
import type { HistoricalBook } from "./historicalAdapter";
import { MARKET_SHADOW_CANDIDATE_VERSIONS, scoreMarketShadowCandidates } from "./marketShadowModels";
import type { Step17ExternalSignalSet } from "./step17ForwardReturns";

const RETURN_HORIZONS: readonly ArenaResearchHorizonSeconds[] = [5, 15, 30, 60, 120];
const BOOK_FEATURE_FRESH_MS = 5_000;

export interface Step17ArenaHistoricalInput {
  at: number;
  trades: readonly Step17ArenaTradeInput[];
  book: HistoricalBook | null;
  candles: readonly CandleBar[];
  /** Current 3s trade-flow imbalance minus the preceding 3s imbalance. */
  flowAcceleration3s: number | null;
}

/** Minimal historical event fields needed by the feature adapter; no IDs are synthesized. */
export interface Step17ArenaTradeInput {
  exchangeMs: number;
  price: number;
  qty: number;
  buyerIsMaker: boolean;
}

export interface Step17ArenaHistoricalSample {
  snapshot: ArenaMarketResearchSnapshot;
  legacyMarket: SymbolMarket | null;
  flowAcceleration3s: number | null;
}

export interface Step17ArenaCandidateSetResult {
  candidates: Step17ExternalSignalSet[];
  modelAvailability: Array<{
    id: string;
    version: string;
    scored: number;
    unavailable: number;
    deferred: number;
    commonReasons: Array<{ reason: string; count: number }>;
  }>;
  legacyDirectionCounts: { long: number; short: number; wait: number; unavailable: number };
}

function finite(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value);
}

function state(hasData: boolean, stale: boolean, incomplete = false): ArenaMarketIntegrityState {
  if (stale) return "stale";
  if (incomplete) return "incomplete";
  return hasData ? "complete" : "unknown";
}

function latestTradeAtOrBefore(trades: readonly Step17ArenaTradeInput[], at: number): Step17ArenaTradeInput | null {
  let low = 0;
  let high = trades.length - 1;
  let selected = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const trade = trades[middle];
    if (trade && trade.exchangeMs <= at) {
      selected = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return selected >= 0 ? trades[selected] ?? null : null;
}

function marketBookState(book: HistoricalBook | null, at: number): ArenaMarketIntegrityState {
  if (!book) return "unknown";
  if (!book.valid || book.exchangeMs <= 0) return "incomplete";
  if (at < book.exchangeMs || at - book.exchangeMs > BOOK_FEATURE_FRESH_MS) return "stale";
  return "complete";
}

/** Build the same causal feature meanings as marketHub from timestamped historical inputs. */
export function buildStep17ArenaHistoricalSample(input: Step17ArenaHistoricalInput): Step17ArenaHistoricalSample {
  const { at, trades, book } = input;
  const current = latestTradeAtOrBefore(trades, at);
  const currentFresh = current != null && at >= current.exchangeMs && at - current.exchangeMs <= ARENA_STALE_MS;
  const returns = {} as Record<ArenaResearchHorizonSeconds, number | null>;
  const returnStates = {} as Record<ArenaResearchHorizonSeconds, ArenaMarketIntegrityState>;
  for (const horizon of RETURN_HORIZONS) {
    const anchor = latestTradeAtOrBefore(trades, at - horizon * 1_000);
    const toleranceMs = Math.min(2_000, Math.max(750, horizon * 100));
    const enough = anchor != null && current != null && anchor.price > 0 && current.price > 0
      && at - horizon * 1_000 - anchor.exchangeMs <= toleranceMs;
    returns[horizon] = enough ? Math.log(current!.price / anchor!.price) : null;
    returnStates[horizon] = state(enough, enough && !currentFresh);
  }

  const recent = trades.filter((trade) => trade.exchangeMs >= at - 3_000 && trade.exchangeMs <= at);
  const previous = trades.filter((trade) => trade.exchangeMs < at - 3_000 && trade.exchangeMs >= at - 6_000);
  const buy = recent.filter((trade) => !trade.buyerIsMaker).reduce((sum, trade) => sum + trade.qty, 0);
  const sell = recent.filter((trade) => trade.buyerIsMaker).reduce((sum, trade) => sum + trade.qty, 0);
  const previousBuy = previous.filter((trade) => !trade.buyerIsMaker).reduce((sum, trade) => sum + trade.qty, 0);
  const previousSell = previous.filter((trade) => trade.buyerIsMaker).reduce((sum, trade) => sum + trade.qty, 0);
  const flowTotal = buy + sell;
  const previousFlowTotal = previousBuy + previousSell;
  const tradeFlowImbalance3s = flowTotal > 0 ? (buy - sell) / flowTotal : null;
  const previousTradeFlowImbalance3s = previousFlowTotal > 0 ? (previousBuy - previousSell) / previousFlowTotal : null;

  const bookIntegrity = marketBookState(book, at);
  const quoteIntegrity = bookIntegrity === "complete" && at - book!.exchangeMs <= ARENA_STALE_MS ? "complete"
    : bookIntegrity === "complete" ? "stale" : bookIntegrity;
  const bids = bookIntegrity === "complete" ? book!.bids : [];
  const asks = bookIntegrity === "complete" ? book!.asks : [];
  const bid = bids[0]?.[0] ?? null;
  const ask = asks[0]?.[0] ?? null;
  const bidQty = bids[0]?.[1] ?? null;
  const askQty = asks[0]?.[1] ?? null;
  const bidDepth = bids.reduce((sum, row) => sum + row[1], 0);
  const askDepth = asks.reduce((sum, row) => sum + row[1], 0);
  const depthTotal = bidDepth + askDepth;
  const midpoint = bid != null && ask != null && ask > bid ? (bid + ask) / 2 : null;
  const orderBookImbalance = depthTotal > 0 ? (bidDepth - askDepth) / depthTotal : null;
  const spreadBps = midpoint != null && bid != null && ask != null ? (ask - bid) / midpoint * 10_000 : null;
  const visibleDepthNotional = midpoint != null ? depthTotal * midpoint : null;

  const vwapPoints = trades.filter((trade) => trade.exchangeMs >= at - 60_000 && trade.exchangeMs <= at);
  const vwapQty = vwapPoints.reduce((sum, trade) => sum + trade.qty, 0);
  const vwap60s = vwapQty > 0 ? vwapPoints.reduce((sum, trade) => sum + trade.price * trade.qty, 0) / vwapQty : null;
  const vwapDeviation = vwap60s != null && midpoint != null && vwap60s > 0 ? Math.log(midpoint / vwap60s) : null;

  const perSecond = new Map<number, Step17ArenaTradeInput>();
  for (const trade of trades) {
    if (trade.exchangeMs < at - 61_000 || trade.exchangeMs > at) continue;
    perSecond.set(Math.floor(trade.exchangeMs / 1_000), trade);
  }
  const sampled = [...perSecond.entries()].sort((left, right) => left[0] - right[0]).map(([, trade]) => trade.price);
  const oneSecondReturns: number[] = [];
  for (let index = 1; index < sampled.length; index += 1) {
    const previousPrice = sampled[index - 1] ?? 0;
    const currentPrice = sampled[index] ?? 0;
    if (previousPrice > 0 && currentPrice > 0) oneSecondReturns.push(Math.log(currentPrice / previousPrice));
  }
  const realizedVolatility60s = oneSecondReturns.length >= 2
    ? Math.sqrt(oneSecondReturns.reduce((sum, value) => sum + value * value, 0))
    : null;

  const currentStale = current != null && !currentFresh;
  const tradeFlowIntegrity = state(tradeFlowImbalance3s != null && previousTradeFlowImbalance3s != null, currentStale);
  const vwapIntegrity = state(vwapDeviation != null && vwapPoints.length >= 2, currentStale);
  const snapshot: ArenaMarketResearchSnapshot = {
    symbol: "BTCUSDT",
    observedAt: at,
    bid,
    ask,
    midpoint,
    // The cached historical source has event IDs in its stream, but its provider-receipt clock is not
    // the app's local receive clock. Do not invent that field for this research-only replay.
    latestTrade: null,
    features: {
      orderBookImbalance,
      tradeFlowImbalance3s,
      previousTradeFlowImbalance3s,
      logReturns: returns,
      vwap60s,
      vwapDeviation,
      spreadBps,
      realizedVolatility60s,
      visibleDepthNotional,
      tradeCount3s: recent.length,
    },
    integrity: {
      overall: "unknown",
      quote: quoteIntegrity,
      orderBook: bookIntegrity,
      tradeFlow: tradeFlowIntegrity,
      returns: returnStates,
      vwap: vwapIntegrity,
      unresolvedGaps: [],
    },
    funding: { available: false, fetchedAt: null, oldestAt: null, settlements: [] },
    prices: [],
    latencySummaries: [],
  };
  const integrityValues = [quoteIntegrity, bookIntegrity, tradeFlowIntegrity, vwapIntegrity, ...Object.values(returnStates)];
  snapshot.integrity.overall = integrityValues.includes("incomplete") ? "incomplete"
    : integrityValues.includes("recovering") ? "recovering"
      : integrityValues.includes("stale") ? "stale"
        : integrityValues.every((value) => value === "complete") ? "complete" : "unknown";

  let legacyMarket: SymbolMarket | null = null;
  if (bookIntegrity === "complete" && quoteIntegrity === "complete" && bid != null && ask != null && bid < ask
    && bidQty != null && askQty != null && book) {
    legacyMarket = {
      symbol: "BTCUSDT",
      bid,
      ask,
      bidQty,
      askQty,
      last: midpoint ?? (bid + ask) / 2,
      candles: input.candles.filter((candle) => candle.time + 60_000 <= at).slice(-180),
      fundingRate: null,
      markPrice: null,
      indexPrice: null,
      openInterest: null,
      bookValid: true,
      bookIssue: null,
      receivedAt: book.exchangeMs,
      source: "binance-public",
      depthBidQty: bidDepth,
      depthAskQty: askDepth,
      tradeBuyQty: flowTotal > 0 ? buy : null,
      tradeSellQty: flowTotal > 0 ? sell : null,
      previousTradeImbalance: previousTradeFlowImbalance3s,
    };
  }
  return { snapshot, legacyMarket, flowAcceleration3s: input.flowAcceleration3s };
}

function blankScores(length: number): Float64Array {
  const values = new Float64Array(length);
  values.fill(Number.NaN);
  return values;
}

function feature(snapshot: ArenaMarketResearchSnapshot, horizon: ArenaResearchHorizonSeconds): number | null {
  const value = snapshot.features.logReturns[horizon];
  return snapshot.integrity.returns[horizon] === "complete" && finite(value) ? value : null;
}

function sign(value: number | null): -1 | 0 | 1 | null {
  if (!finite(value)) return null;
  return value > 0 ? 1 : value < 0 ? -1 : 0;
}

/** Scores only the declared inputs. No market or future outcome value is inferred as a neutral fill. */
export function scoreStep17ArenaHistoricalCandidates(
  rows: readonly Step17ArenaHistoricalSample[],
  legacyTakerFeeRate: number,
): Step17ArenaCandidateSetResult {
  const ids = {
    legacy: "legacy-judgment-v1",
    simpleMomentum: "baseline-log-return-60s-v1",
    simpleFlow: "baseline-trade-flow-3s-v1",
    persistentBookFlow: "hypothesis-persistent-book-flow-agreement-v1",
    filteredMomentum: "hypothesis-momentum-spread-volatility-v1",
    depthAcceleration: "hypothesis-flow-acceleration-with-depth-v1",
    vwapMomentum: "hypothesis-vwap-momentum-agreement-v1",
    abstainDisagreement: "hypothesis-abstain-on-disagreement-v1",
  } as const;
  const sets = new Map<string, Step17ExternalSignalSet>();
  const create = (id: string, version: string, family: Step17ExternalSignalSet["family"]) => {
    const candidate: Step17ExternalSignalSet = { id, version, family, scores: blankScores(rows.length) };
    sets.set(id, candidate);
    return candidate.scores as Float64Array;
  };
  const legacyScores = create(ids.legacy, "frozen-judgment.ts", "legacy");
  const simpleMomentum = create(ids.simpleMomentum, "last-trade-log-return-60s", "baseline");
  const simpleFlow = create(ids.simpleFlow, "aggressive-trade-flow-imbalance-3s", "baseline");
  const existingScores = new Map<string, Float64Array>();
  for (const [id, version] of [
    ["candidate-a-orderflow-v1", MARKET_SHADOW_CANDIDATE_VERSIONS[0]],
    ["candidate-b-momentum-v1", MARKET_SHADOW_CANDIDATE_VERSIONS[1]],
    ["candidate-c-normalized-composite-v1", MARKET_SHADOW_CANDIDATE_VERSIONS[2]],
  ] as const) existingScores.set(id, create(id, version, "existing-candidate"));
  const newScores = new Map<string, Float64Array>();
  for (const id of [ids.persistentBookFlow, ids.filteredMomentum, ids.depthAcceleration, ids.vwapMomentum, ids.abstainDisagreement]) {
    newScores.set(id, create(id, id, "new-hypothesis"));
  }

  const statusCounts = new Map<string, { id: string; version: string; scored: number; unavailable: number; deferred: number; reasons: Map<string, number> }>();
  const legacyDirectionCounts = { long: 0, short: 0, wait: 0, unavailable: 0 };
  for (let slot = 0; slot < rows.length; slot += 1) {
    const row = rows[slot]!;
    const scoreRows = scoreMarketShadowCandidates(row.snapshot);
    for (const score of scoreRows) {
      const current = statusCounts.get(score.candidateId) ?? {
        id: score.candidateId, version: score.version, scored: 0, unavailable: 0, deferred: 0, reasons: new Map<string, number>(),
      };
      current[score.status] += 1;
      if (score.reason) current.reasons.set(score.reason, (current.reasons.get(score.reason) ?? 0) + 1);
      statusCounts.set(score.candidateId, current);
      const target = existingScores.get(score.candidateId === "A-orderflow" ? MARKET_SHADOW_CANDIDATE_VERSIONS[0]
        : score.candidateId === "B-momentum" ? MARKET_SHADOW_CANDIDATE_VERSIONS[1]
          : score.candidateId === "C-composite" ? MARKET_SHADOW_CANDIDATE_VERSIONS[2] : "");
      if (score.status === "scored" && score.score != null && target) target[slot] = score.score;
    }

    const log60 = feature(row.snapshot, 60);
    if (log60 != null) simpleMomentum[slot] = log60;
    if (row.snapshot.integrity.tradeFlow === "complete" && finite(row.snapshot.features.tradeFlowImbalance3s)) {
      simpleFlow[slot] = row.snapshot.features.tradeFlowImbalance3s;
    }

    if (row.legacyMarket) {
      const judgement = judgeSymbol(row.legacyMarket, row.snapshot.observedAt, legacyTakerFeeRate);
      if (judgement.score == null || judgement.blockedReason != null) legacyDirectionCounts.unavailable += 1;
      else {
        if (judgement.direction === "long") legacyDirectionCounts.long += 1;
        else if (judgement.direction === "short") legacyDirectionCounts.short += 1;
        else legacyDirectionCounts.wait += 1;
        legacyScores[slot] = judgement.direction === "long" ? Math.abs(judgement.score)
          : judgement.direction === "short" ? -Math.abs(judgement.score) : 0;
      }
    } else legacyDirectionCounts.unavailable += 1;

    const currentBook = row.snapshot.features.orderBookImbalance;
    const currentFlow = row.snapshot.features.tradeFlowImbalance3s;
    const currentBookSign = row.snapshot.integrity.orderBook === "complete" ? sign(currentBook) : null;
    const currentFlowSign = row.snapshot.integrity.tradeFlow === "complete" ? sign(currentFlow) : null;
    if (currentBookSign != null && currentFlowSign != null) {
      const previous = rows[slot - 1];
      const previousBook = previous?.snapshot.integrity.orderBook === "complete" ? sign(previous.snapshot.features.orderBookImbalance) : null;
      const previousFlow = previous?.snapshot.integrity.tradeFlow === "complete" ? sign(previous.snapshot.features.tradeFlowImbalance3s) : null;
      if (previousBook != null && previousFlow != null) {
        newScores.get(ids.persistentBookFlow)![slot] = currentBookSign !== 0 && currentBookSign === currentFlowSign
          && currentBookSign === previousBook && currentFlowSign === previousFlow ? currentBookSign : 0;
      }
    }

    const spread = row.snapshot.features.spreadBps;
    const volatility = row.snapshot.features.realizedVolatility60s;
    if (log60 != null && row.snapshot.integrity.quote === "complete" && row.snapshot.integrity.tradeFlow === "complete"
      && finite(spread) && finite(volatility)) {
      const volBps = volatility * 10_000;
      newScores.get(ids.filteredMomentum)![slot] = spread < 12 && volBps <= 120 ? (log60 > 0 ? 1 : log60 < 0 ? -1 : 0) : 0;
    }

    const acceleration = row.flowAcceleration3s;
    if (row.snapshot.integrity.orderBook === "complete" && finite(row.snapshot.features.visibleDepthNotional)
      && row.snapshot.features.visibleDepthNotional > 0 && row.snapshot.integrity.tradeFlow === "complete" && finite(acceleration)) {
      newScores.get(ids.depthAcceleration)![slot] = acceleration > 0 ? 1 : acceleration < 0 ? -1 : 0;
    }

    const vwapSign = row.snapshot.integrity.vwap === "complete" ? sign(row.snapshot.features.vwapDeviation) : null;
    const momentumSign = row.snapshot.integrity.returns[60] === "complete" ? sign(row.snapshot.features.logReturns[60]) : null;
    if (vwapSign != null && momentumSign != null) {
      newScores.get(ids.vwapMomentum)![slot] = vwapSign !== 0 && vwapSign === momentumSign ? momentumSign : 0;
    }

    if (currentBookSign != null && currentFlowSign != null && momentumSign != null) {
      newScores.get(ids.abstainDisagreement)![slot] = currentBookSign !== 0 && currentBookSign === currentFlowSign && currentFlowSign === momentumSign
        ? momentumSign : 0;
    }
  }

  return {
    candidates: [...sets.values()],
    modelAvailability: [...statusCounts.values()].map((item) => ({
      id: item.id,
      version: item.version,
      scored: item.scored,
      unavailable: item.unavailable,
      deferred: item.deferred,
      commonReasons: [...item.reasons.entries()].sort((left, right) => right[1] - left[1]).slice(0, 3).map(([reason, count]) => ({ reason, count })),
    })),
    legacyDirectionCounts,
  };
}
