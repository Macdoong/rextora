import { ARENA_ASSUMED_TAKER_FEE } from "../scalpArena/constants";
import { judgeSymbol } from "../scalpArena/judgment";
import type { SymbolMarket } from "../scalpArena/types";
import { costScenarios, marketableRoundTrip, researchNotional, type CostScenario } from "./execution";
import { createResearchLifecycle, type LifecycleReport } from "./lifecycle";
import { summarizePerformance, type PerformanceReport } from "./metrics";
import { createMarketCursor, indicatorSnapshot, type ReplayDecision } from "./replay";
import type { ResearchEvent } from "./events";
import { evaluationWindowAllowed, type TimeWindow } from "./split";

export const DECISION_CADENCE_MS = 1_000;
export const FIXED_HOLD_MS = 5_000;
export const HORIZONS_MS = [1_000, 3_000, 5_000, 15_000, 30_000, 60_000] as const;

interface Quote {
  t: number;
  bid: number;
  ask: number;
}

interface PricedTrade {
  symbol: string;
  side: "long" | "short";
  decisionTime: number;
  entry: Quote;
  exit: Quote;
  holdMs: number;
}

export interface HorizonReport {
  horizonMs: number;
  eligibleObservations: number;
  directionHits: number | null;
  directionChecked: number;
  grossExecutable: number | null;
  netAfterCosts: number | null;
  overlappingObservations: number;
  boundaryRejected: number;
}

export interface CostComparison {
  scenario: CostScenario;
  samePopulation: PerformanceReport | null;
  changedEligibility: { trades: number; net: number | null } | null;
  tradeCountChanged: boolean;
}

export interface DevelopmentEvaluation {
  cadenceMs: number;
  decisions: Record<string, number>;
  eligible: Record<string, number>;
  rejected: Record<string, number>;
  fixedTrades: Record<string, number>;
  unexecuted: Record<string, number>;
  fixedPerformance: Record<string, PerformanceReport>;
  horizons: Record<string, HorizonReport[]>;
  costs: Record<string, CostComparison[]>;
  lifecycle: LifecycleReport;
  boundaryRejectedTrades: number;
  frozenDecisions: ReplayDecision[];
}

function firstQuote(quotes: Quote[], target: number, end: number): Quote | null {
  let low = 0;
  let high = quotes.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((quotes[mid]?.t ?? 0) < target) low = mid + 1;
    else high = mid;
  }
  const found = quotes[low];
  if (!found || found.t >= end || found.t < target) return null;
  return found;
}

function performanceOf(trades: PricedTrade[], scenario: CostScenario, decisions: number, eligible: number): PerformanceReport {
  return summarizePerformance({
    decisions,
    eligible,
    trades: trades.map((trade) => {
      const priced = marketableRoundTrip({
        side: trade.side,
        entryBid: trade.entry.bid,
        entryAsk: trade.entry.ask,
        exitBid: trade.exit.bid,
        exitAsk: trade.exit.ask,
        scenario,
        notional: researchNotional(),
        holdMs: trade.holdMs,
      });
      return { symbol: trade.symbol, side: trade.side, gross: priced.gross, fees: priced.fees, net: priced.net, holdMs: trade.holdMs, equityMark: null };
    }),
    markEquity: null,
  });
}

function horizonReport(quotes: Map<string, Quote[]>, decisions: ReplayDecision[], segment: TimeWindow, scenario: CostScenario): HorizonReport[] {
  return HORIZONS_MS.map((horizonMs) => {
    let eligibleObservations = 0;
    let hits = 0;
    let checked = 0;
    let gross = 0;
    let net = 0;
    let priced = 0;
    let overlapping = 0;
    let boundaryRejected = 0;
    for (const decision of decisions) {
      if (!decision.entryEligible || decision.direction === "wait") continue;
      eligibleObservations += 1;
      overlapping += 1;
      const tape = quotes.get(decision.symbol) ?? [];
      const entry = firstQuote(tape, decision.decisionTimestamp, segment.end);
      const exitAt = decision.decisionTimestamp + horizonMs;
      const exit = firstQuote(tape, Math.max(exitAt, entry?.t ?? exitAt), segment.end);
      const window = entry && exit
        ? evaluationWindowAllowed({ segment, decisionTime: decision.decisionTimestamp, entryTime: entry.t, exitTime: exit.t })
        : { ok: false, reason: "구간 안에서 청산 호가를 찾지 못했습니다." };
      if (!window.ok || !entry || !exit) {
        boundaryRejected += 1;
        continue;
      }
      const entryMid = (entry.bid + entry.ask) / 2;
      const exitMid = (exit.bid + exit.ask) / 2;
      if (!(entryMid > 0)) continue;
      checked += 1;
      const move = (exitMid - entryMid) / entryMid;
      if ((decision.direction === "long" && move > 0) || (decision.direction === "short" && move < 0)) hits += 1;
      const round = marketableRoundTrip({
        side: decision.direction,
        entryBid: entry.bid,
        entryAsk: entry.ask,
        exitBid: exit.bid,
        exitAsk: exit.ask,
        scenario,
        notional: researchNotional(),
        holdMs: exit.t - entry.t,
      });
      gross += round.gross;
      net += round.net;
      priced += 1;
    }
    return {
      horizonMs,
      eligibleObservations,
      directionHits: checked ? hits : null,
      directionChecked: checked,
      grossExecutable: priced ? gross : null,
      netAfterCosts: priced ? net : null,
      overlappingObservations: overlapping,
      boundaryRejected,
    };
  });
}

function fixedTrades(quotes: Map<string, Quote[]>, decisions: ReplayDecision[], segment: TimeWindow, delayMs: number): { trades: PricedTrade[]; boundaryRejected: number } {
  const trades: PricedTrade[] = [];
  let boundaryRejected = 0;
  const busy = new Map<string, number>();
  for (const decision of decisions) {
    if (!decision.entryEligible || decision.direction === "wait") continue;
    if (decision.decisionTimestamp < (busy.get(decision.symbol) ?? Number.NEGATIVE_INFINITY)) continue;
    const tape = quotes.get(decision.symbol) ?? [];
    const entry = firstQuote(tape, decision.decisionTimestamp + delayMs, segment.end);
    if (!entry) {
      boundaryRejected += 1;
      continue;
    }
    const exit = firstQuote(tape, entry.t + FIXED_HOLD_MS, segment.end);
    if (!exit) {
      boundaryRejected += 1;
      continue;
    }
    const window = evaluationWindowAllowed({
      segment,
      decisionTime: decision.decisionTimestamp,
      entryTime: entry.t,
      exitTime: exit.t,
    });
    if (!window.ok) {
      boundaryRejected += 1;
      continue;
    }
    trades.push({
      symbol: decision.symbol,
      side: decision.direction,
      decisionTime: decision.decisionTimestamp,
      entry,
      exit,
      holdMs: exit.t - entry.t,
    });
    busy.set(decision.symbol, exit.t);
  }
  return { trades, boundaryRejected };
}

export async function evaluateDevelopmentEvents(input: {
  events: AsyncIterable<ResearchEvent>;
  segment: TimeWindow;
  symbols: string[];
}): Promise<DevelopmentEvaluation> {
  const cursor = createMarketCursor();
  const quotes = new Map<string, Quote[]>();
  const nextAt = new Map<string, number>();
  const frozen: ReplayDecision[] = [];
  const oneMinute: ReplayDecision[] = [];
  const alwaysWait: ReplayDecision[] = [];
  const lifecycle = createResearchLifecycle({
    symbols: input.symbols,
    now: input.segment.start,
    segment: input.segment,
  });
  for await (const event of input.events) {
    const view = cursor.apply(event);
    if (!view.market || view.now == null || !view.symbol) continue;
    if (view.now >= input.segment.end) break;
    if (event.stream === "bookTicker" && view.market.bookValid && view.now >= input.segment.start) {
      const tape = quotes.get(view.symbol) ?? [];
      tape.push({ t: view.now, bid: view.market.bid, ask: view.market.ask });
      quotes.set(view.symbol, tape);
      lifecycle.onMarket(view.market, view.now);
    }
    if (view.now < input.segment.start) continue;
    if (event.stream !== "bookTicker" || view.now < (nextAt.get(view.symbol) ?? Number.NEGATIVE_INFINITY)) continue;
    nextAt.set(view.symbol, view.now + DECISION_CADENCE_MS);
    const indicators = indicatorSnapshot(view.market);
    const common = {
      mode: "full-feature" as const,
      decisionTimestamp: view.now,
      symbol: view.symbol,
      indicators,
      validated: false as const,
      bookAvailable: view.market.bookValid,
      freshnessMs: view.market.eventAgeMs ?? null,
      estimatedCostBps: null as number | null,
    };
    let frozenDecision: ReplayDecision;
    if (!view.market.bookValid) {
      frozenDecision = { ...common, baseline: "frozen", direction: "wait", entryEligible: false, score: null, rejected: ["호가가 없어 기존 엔진을 호출하지 않았습니다."] };
    } else {
      const judgment = judgeSymbol(view.market, view.now, ARENA_ASSUMED_TAKER_FEE);
      frozenDecision = {
        ...common,
        baseline: "frozen",
        direction: judgment.direction,
        entryEligible: judgment.direction === "long" || judgment.direction === "short",
        score: judgment.score,
        rejected: judgment.reasonsMissing,
        estimatedCostBps: judgment.costBps,
      };
      lifecycle.onDecision(
        view.market,
        view.now,
        frozenDecision.entryEligible ? frozenDecision.direction as "long" | "short" : null,
      );
    }
    frozen.push(frozenDecision);
    const direction = indicators.ret1 == null || indicators.ret1 === 0 ? "wait" : indicators.ret1 > 0 ? "long" : "short";
    oneMinute.push({
      ...common,
      baseline: "one-minute",
      direction,
      entryEligible: direction !== "wait",
      score: null,
      rejected: indicators.ret1 == null ? ["1분 수익률이 없습니다."] : [],
    });
    alwaysWait.push({
      ...common,
      baseline: "always-wait",
      direction: "wait",
      entryEligible: false,
      score: null,
      rejected: [],
    });
  }
  const groups = { frozen, "one-minute": oneMinute, "always-wait": alwaysWait };
  const baseFee = costScenarios()[0];
  if (!baseFee) throw new Error("수수료 시나리오가 없습니다.");
  const fixedPerformance: Record<string, PerformanceReport> = {};
  const horizons: Record<string, HorizonReport[]> = {};
  const costs: Record<string, CostComparison[]> = {};
  const fixedCounts: Record<string, number> = {};
  const unexecuted: Record<string, number> = {};
  let boundaryRejectedTrades = 0;
  for (const [name, decisions] of Object.entries(groups)) {
    const eligible = decisions.filter((item) => item.entryEligible).length;
    const base = fixedTrades(quotes, decisions, input.segment, 0);
    boundaryRejectedTrades += base.boundaryRejected;
    fixedCounts[name] = base.trades.length;
    unexecuted[name] = Math.max(0, eligible - base.trades.length);
    fixedPerformance[name] = performanceOf(base.trades, baseFee, decisions.length, eligible);
    horizons[name] = horizonReport(quotes, decisions, input.segment, baseFee);
    costs[name] = costScenarios().map((scenario) => {
      const same = performanceOf(base.trades, { ...scenario, delayMs: 0 }, decisions.length, eligible);
      const delayed = fixedTrades(quotes, decisions, input.segment, scenario.delayMs);
      const changed = scenario.delayMs > 0;
      return {
        scenario,
        samePopulation: scenario.delayMs === 0 ? same : performanceOf(base.trades, { ...scenario, delayMs: 0 }, decisions.length, eligible),
        changedEligibility: changed
          ? { trades: delayed.trades.length, net: performanceOf(delayed.trades, scenario, decisions.length, eligible).net }
          : null,
        tradeCountChanged: changed && delayed.trades.length !== base.trades.length,
      };
    });
  }
  return {
    cadenceMs: DECISION_CADENCE_MS,
    decisions: Object.fromEntries(Object.entries(groups).map(([name, rows]) => [name, rows.length])),
    eligible: Object.fromEntries(Object.entries(groups).map(([name, rows]) => [name, rows.filter((item) => item.entryEligible).length])),
    rejected: Object.fromEntries(Object.entries(groups).map(([name, rows]) => [name, rows.filter((item) => !item.entryEligible).length])),
    fixedTrades: fixedCounts,
    unexecuted,
    fixedPerformance,
    horizons,
    costs,
    lifecycle: lifecycle.report(),
    boundaryRejectedTrades,
    frozenDecisions: frozen,
  };
}

export function compareFrozenDecisions(live: ReplayDecision[], replay: ReplayDecision[]): {
  liveCount: number;
  replayCount: number;
  matched: number;
  mismatched: number;
  examples: string[];
} {
  let matched = 0;
  let mismatched = 0;
  const examples: string[] = [];
  for (const item of live) {
    let best: ReplayDecision | null = null;
    let bestGap = Number.POSITIVE_INFINITY;
    for (const candidate of replay) {
      if (candidate.symbol !== item.symbol || candidate.baseline !== "frozen") continue;
      const gap = Math.abs(candidate.decisionTimestamp - item.decisionTimestamp);
      if (gap < bestGap) {
        best = candidate;
        bestGap = gap;
      }
    }
    if (!best || bestGap > 1_500) {
      mismatched += 1;
      if (examples.length < 5) examples.push(`${item.symbol} ${item.decisionTimestamp} 재생 결정이 1.5초 안에 없습니다.`);
      continue;
    }
    const same = best.direction === item.direction
      && best.entryEligible === item.entryEligible
      && best.score === item.score
      && JSON.stringify(best.rejected) === JSON.stringify(item.rejected);
    if (same) matched += 1;
    else {
      mismatched += 1;
      if (examples.length < 5) examples.push(`${item.symbol} 실시간 ${item.direction}/${item.score} 재생 ${best.direction}/${best.score}`);
    }
  }
  return { liveCount: live.length, replayCount: replay.length, matched, mismatched, examples };
}

export function decisionSignature(market: SymbolMarket, now: number): ReplayDecision {
  const judgment = judgeSymbol(market, now, ARENA_ASSUMED_TAKER_FEE);
  const indicators = indicatorSnapshot(market);
  return {
    baseline: "frozen",
    mode: "full-feature",
    decisionTimestamp: now,
    symbol: market.symbol,
    direction: judgment.direction,
    entryEligible: judgment.direction === "long" || judgment.direction === "short",
    indicators,
    score: judgment.score,
    rejected: judgment.reasonsMissing,
    estimatedCostBps: judgment.costBps,
    freshnessMs: market.eventAgeMs ?? null,
    validated: false,
    bookAvailable: market.bookValid,
  };
}
