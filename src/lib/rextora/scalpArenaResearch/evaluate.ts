import { costScenarios, marketableRoundTrip, passiveLimitResearch, researchNotional, type CostScenario } from "./execution";
import { summarizePerformance, type ClosedObservation, type PerformanceReport } from "./metrics";
import {
  alwaysWaitDecision,
  decideAt,
  futureQuote,
  oneMinuteDecision,
  quoteVisibleAt,
  type ReplayDecision,
  type ResearchMode,
} from "./replay";
import type { ResearchEvent } from "./events";
import { exchangeMillis } from "./events";

export const RESEARCH_HORIZONS_MS = [1_000, 3_000, 5_000, 15_000, 30_000, 60_000] as const;
export const RESEARCH_EXIT_HORIZON_MS = 5_000;

export interface HorizonScore {
  horizonMs: number;
  directionHits: number | null;
  directionChecked: number;
  executableReturn: number | null;
  afterFeeReturn: number | null;
  afterExtraCostReturn: number | null;
}

export interface BaselineRun {
  baseline: ReplayDecision["baseline"];
  mode: ResearchMode;
  decisions: ReplayDecision[];
  performance: PerformanceReport;
  horizons: HorizonScore[];
  costSensitivity: Array<{ scenario: CostScenario; performance: PerformanceReport }>;
  passive: ReturnType<typeof passiveLimitResearch>;
  signalRescored: false;
}

function clockOf(event: ResearchEvent): number | null {
  return event.receivedTimestamp ?? exchangeMillis(event.exchangeTimestamp, event.timestampUnit);
}

function sampledIndexes(events: ResearchEvent[], stepMs: number): number[] {
  const indexes: number[] = [];
  let nextAt = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    const clock = event ? clockOf(event) : null;
    if (!event?.symbol || clock == null || clock < nextAt) continue;
    if (event.stream !== "bookTicker" && event.stream !== "historical-kline" && event.stream !== "kline_1m" && event.stream !== "rest-kline") continue;
    indexes.push(index);
    nextAt = clock + stepMs;
  }
  return indexes;
}

export function runBaseline(input: {
  events: ResearchEvent[];
  mode: ResearchMode;
  baseline: ReplayDecision["baseline"];
  stepMs?: number;
}): BaselineRun {
  const stepMs = input.stepMs ?? 1_000;
  const indexes = sampledIndexes(input.events, stepMs);
  const decisions: ReplayDecision[] = [];
  for (const index of indexes) {
    const decision = input.baseline === "frozen"
      ? (input.mode === "reduced-feature" ? null : decideAt(input.events, index, input.mode))
      : input.baseline === "one-minute"
        ? oneMinuteDecision(input.events, index, input.mode)
        : alwaysWaitDecision(input.events, index, input.mode);
    if (decision) decisions.push(decision);
  }
  const frozenFee = costScenarios()[0];
  if (!frozenFee) {
    throw new Error("비용 시나리오가 없습니다.");
  }
  const observations = collectTrades(input.events, decisions, frozenFee);
  const sensitivity = costScenarios().map((scenario) => ({
    scenario,
    performance: summarizePerformance({
      decisions: decisions.length,
      eligible: decisions.filter((item) => item.entryEligible).length,
      trades: collectTrades(input.events, decisions, scenario),
      markEquity: null,
    }),
  }));
  return {
    baseline: input.baseline,
    mode: input.mode,
    decisions,
    performance: sensitivity[0]?.performance ?? summarizePerformance({ decisions: 0, eligible: 0, trades: [], markEquity: null }),
    horizons: scoreHorizons(input.events, decisions, frozenFee),
    costSensitivity: sensitivity,
    passive: passiveLimitResearch(),
    signalRescored: false,
  };
}

function collectTrades(events: ResearchEvent[], decisions: ReplayDecision[], scenario: CostScenario): ClosedObservation[] {
  const trades: ClosedObservation[] = [];
  let busyUntil = Number.NEGATIVE_INFINITY;
  for (const decision of decisions) {
    if (!decision.entryEligible || decision.direction === "wait") continue;
    if (decision.decisionTimestamp < busyUntil) continue;
    const entry = quoteVisibleAt(events, decision.symbol, decision.decisionTimestamp);
    const exitAt = decision.decisionTimestamp + RESEARCH_EXIT_HORIZON_MS + scenario.delayMs;
    const exit = futureQuote(events, decision.symbol, 0, exitAt);
    if (!entry || !exit) continue;
    const result = marketableRoundTrip({
      side: decision.direction,
      entryBid: entry.bid,
      entryAsk: entry.ask,
      exitBid: exit.bid,
      exitAsk: exit.ask,
      scenario,
      notional: researchNotional(),
      knownBaseQty: null,
      holdMs: RESEARCH_EXIT_HORIZON_MS + scenario.delayMs,
    });
    trades.push({
      symbol: decision.symbol,
      side: decision.direction,
      gross: result.gross,
      fees: result.fees,
      net: result.net,
      holdMs: RESEARCH_EXIT_HORIZON_MS + scenario.delayMs,
      equityMark: null,
    });
    busyUntil = exitAt;
  }
  return trades;
}

function scoreHorizons(events: ResearchEvent[], decisions: ReplayDecision[], scenario: CostScenario): HorizonScore[] {
  return RESEARCH_HORIZONS_MS.map((horizonMs) => {
    let hits = 0;
    let checked = 0;
    let executable = 0;
    let afterFee = 0;
    let afterExtra = 0;
    let executableCount = 0;
    for (const decision of decisions) {
      if (decision.direction === "wait") continue;
      const future = futureQuote(events, decision.symbol, 0, decision.decisionTimestamp + horizonMs);
      const entry = quoteVisibleAt(events, decision.symbol, decision.decisionTimestamp);
      if (!future || !entry) continue;
      const entryMid = (entry.bid + entry.ask) / 2;
      const futureMid = (future.bid + future.ask) / 2;
      if (!(entryMid > 0)) continue;
      const midMove = (futureMid - entryMid) / entryMid;
      checked += 1;
      if ((decision.direction === "long" && midMove > 0) || (decision.direction === "short" && midMove < 0)) hits += 1;
      const result = marketableRoundTrip({
        side: decision.direction,
        entryBid: entry.bid,
        entryAsk: entry.ask,
        exitBid: future.bid,
        exitAsk: future.ask,
        scenario,
        notional: researchNotional(),
      });
      const extra = marketableRoundTrip({
        side: decision.direction,
        entryBid: entry.bid,
        entryAsk: entry.ask,
        exitBid: future.bid,
        exitAsk: future.ask,
        scenario: { ...scenario, extraSlippageBps: scenario.extraSlippageBps + 2 },
        notional: researchNotional(),
      });
      executable += result.gross;
      afterFee += result.net;
      afterExtra += extra.net;
      executableCount += 1;
    }
    return {
      horizonMs,
      directionHits: checked ? hits : null,
      directionChecked: checked,
      executableReturn: executableCount ? executable : null,
      afterFeeReturn: executableCount ? afterFee : null,
      afterExtraCostReturn: executableCount ? afterExtra : null,
    };
  });
}

export function compareBaselines(events: ResearchEvent[], mode: ResearchMode): BaselineRun[] {
  const baselines: Array<ReplayDecision["baseline"]> = mode === "reduced-feature"
    ? ["one-minute", "always-wait"]
    : ["frozen", "one-minute", "always-wait"];
  return baselines.map((baseline) => runBaseline({ events, mode, baseline }));
}
