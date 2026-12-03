import { ARENA_ASSUMED_TAKER_FEE, ARENA_STARTING_BALANCE } from "../scalpArena/constants";
import { pricePnl, roundMoney, tradeFee } from "../scalpArena/money";
import { researchNotional } from "./execution";
import type { ResearchEvent } from "./events";
import { createResearchLifecycle } from "./lifecycle";
import { idleAccountReport } from "./metrics";
import { labelMarketCondition } from "./marketConditions";
import {
  compareDecisionLog,
  createResearchCursor,
  type ResearchDecisionRecord,
} from "./parity";
import type { TimeWindow } from "./split";

const HORIZONS_MS = [1_000, 3_000, 5_000, 15_000, 30_000, 60_000] as const;

interface Quote {
  t: number;
  bid: number;
  ask: number;
}

function quoteAt(quotes: Quote[], at: number): Quote | null {
  let found: Quote | null = null;
  for (const quote of quotes) {
    if (quote.t < at) continue;
    found = quote;
    break;
  }
  return found;
}

function mid(quote: Quote): number {
  return (quote.bid + quote.ask) / 2;
}

export function evaluateRecordedDevelopment(input: {
  events: ResearchEvent[];
  decisions: ResearchDecisionRecord[];
  segment: TimeWindow;
  symbols: string[];
}): {
  parity: ReturnType<typeof compareDecisionLog>;
  outsideDevelopmentDecisions: number;
  eligibleSignals: number;
  frozenLifecycle: ReturnType<ReturnType<typeof createResearchLifecycle>["report"]>;
  alwaysWait: ReturnType<typeof idleAccountReport>;
  oneMinuteObservations: number;
  horizons: Array<{
    horizonMs: number;
    eligibleObservations: number;
    directionHits: number | null;
    directionChecked: number;
    boundaryRejected: number;
    overlappingObservations: number;
  }>;
  rejectionReasons: Record<string, number>;
  conditionCounts: Record<string, number>;
  insufficientSignals: boolean;
  closedTrades: ReturnType<ReturnType<typeof createResearchLifecycle>["trades"]>;
  equityCurve: number[];
  costSensitivity: {
    assumedFee: { tradeCount: number; net: number | null; sameTrades: boolean };
    doubleFee: { tradeCount: number; net: number | null; sameTrades: boolean };
    extraSlippage2bp: { tradeCount: number; net: number | null; sameTrades: boolean };
    combinedFeeAndSlippage: { tradeCount: number; net: number | null; sameTrades: boolean };
    delay500ms: { tradeCount: null; net: null; sameTrades: false; noteKo: string };
  };
  noteKo: string;
} {
  const inside = input.decisions.filter((record) => record.decisionTimestamp >= input.segment.start && record.decisionTimestamp < input.segment.end);
  const outsideDevelopmentDecisions = input.decisions.length - inside.length;
  const parity = compareDecisionLog(input.events, inside);
  const bySequence = new Map<number, ResearchDecisionRecord[]>();
  for (const record of inside) {
    const group = bySequence.get(record.lastEventSequence) ?? [];
    group.push(record);
    bySequence.set(record.lastEventSequence, group);
  }
  const quotes = new Map<string, Quote[]>();
  const lifecycle = createResearchLifecycle({
    symbols: input.symbols,
    now: input.segment.start,
    segment: input.segment,
  });
  const cursor = createResearchCursor();
  const ordered = [...input.events].sort((left, right) => left.ingestSequence - right.ingestSequence);
  let oneMinuteObservations = 0;
  const rejectionReasons: Record<string, number> = {};
  const conditionCounts: Record<string, number> = {};
  const eligibleTimes: Array<{ symbol: string; at: number; direction: "long" | "short" }> = [];
  for (const event of ordered) {
    cursor.apply(event);
    const now = event.receivedTimestamp;
    const market = event.symbol && now != null ? cursor.market(event.symbol, now) : null;
    if (event.stream === "bookTicker" && market && now != null && now < input.segment.end) {
      const tape = quotes.get(event.symbol ?? "") ?? [];
      tape.push({ t: now, bid: market.bid, ask: market.ask });
      quotes.set(event.symbol ?? "", tape);
      if (now >= input.segment.start) lifecycle.onMarket(market, now);
    }
    const due = bySequence.get(event.ingestSequence);
    if (!due) continue;
    for (const record of due) {
      const reason = record.output.blockedReason ?? (record.output.entryEligible ? "진입 가능" : "진입 조건 미달");
      rejectionReasons[reason] = (rejectionReasons[reason] ?? 0) + 1;
      const condition = labelMarketCondition(record.input, record.output.volatility);
      const key = `${condition.spread}/${condition.volatility}/${condition.liquidity}/${condition.directionContext}`;
      conditionCounts[key] = (conditionCounts[key] ?? 0) + 1;
      if (record.output.indicators.ret1 != null && record.output.indicators.ret1 !== 0) oneMinuteObservations += 1;
      if (!record.output.entryEligible || !market) continue;
      const side = record.output.direction === "long" || record.output.direction === "short" ? record.output.direction : null;
      if (!side) continue;
      lifecycle.onDecision(market, record.decisionTimestamp, side);
      eligibleTimes.push({ symbol: record.symbol, at: record.decisionTimestamp, direction: side });
    }
  }
  const horizons = HORIZONS_MS.map((horizonMs) => {
    let directionHits = 0;
    let directionChecked = 0;
    let boundaryRejected = 0;
    let overlapping = 0;
    const openUntil = new Map<string, number>();
    for (const signal of eligibleTimes) {
      const exitAt = signal.at + horizonMs;
      if (exitAt >= input.segment.end) {
        boundaryRejected += 1;
        continue;
      }
      const entry = quoteAt(quotes.get(signal.symbol) ?? [], signal.at);
      const exit = quoteAt(quotes.get(signal.symbol) ?? [], exitAt);
      if (!entry || !exit) {
        boundaryRejected += 1;
        continue;
      }
      const busy = openUntil.get(signal.symbol) ?? 0;
      if (signal.at < busy) overlapping += 1;
      openUntil.set(signal.symbol, exit.t);
      const move = mid(exit) - mid(entry);
      directionChecked += 1;
      if ((signal.direction === "long" && move > 0) || (signal.direction === "short" && move < 0)) directionHits += 1;
    }
    return {
      horizonMs,
      eligibleObservations: directionChecked,
      directionHits: directionChecked > 0 ? directionHits : null,
      directionChecked,
      boundaryRejected,
      overlappingObservations: overlapping,
    };
  });
  const frozenLifecycle = lifecycle.report();
  const closed = lifecycle.trades();
  const notional = researchNotional();
  const reprice = (feeRate: number, extraBps: number) => {
    if (closed.length === 0) return { tradeCount: 0, net: null, sameTrades: true };
    let net = 0;
    for (const trade of closed) {
      const slip = extraBps / 10_000;
      const entry = trade.side === "long" ? trade.entryPrice * (1 + slip) : trade.entryPrice * (1 - slip);
      const exit = trade.side === "long" ? trade.exitPrice * (1 - slip) : trade.exitPrice * (1 + slip);
      const gross = pricePnl(trade.side, entry, exit, notional);
      net += gross - tradeFee(notional, feeRate) - tradeFee(notional, feeRate);
    }
    return { tradeCount: closed.length, net: roundMoney(net), sameTrades: true };
  };
  return {
    parity,
    outsideDevelopmentDecisions,
    eligibleSignals: eligibleTimes.length,
    frozenLifecycle,
    alwaysWait: idleAccountReport(ARENA_STARTING_BALANCE),
    oneMinuteObservations,
    horizons,
    rejectionReasons,
    conditionCounts,
    insufficientSignals: eligibleTimes.length < 30,
    closedTrades: closed,
    equityCurve: frozenLifecycle.markToMarketEquity,
    costSensitivity: {
      assumedFee: reprice(ARENA_ASSUMED_TAKER_FEE, 0),
      doubleFee: reprice(ARENA_ASSUMED_TAKER_FEE * 2, 0),
      extraSlippage2bp: reprice(ARENA_ASSUMED_TAKER_FEE, 2),
      combinedFeeAndSlippage: reprice(ARENA_ASSUMED_TAKER_FEE * 2, 2),
      delay500ms: {
        tradeCount: null,
        net: null,
        sameTrades: false,
        noteKo: "0.5초 지연은 청산 시점을 바꾸므로 같은 거래 목록의 수수료 비교에 넣지 않았습니다.",
      },
    },
    noteKo: "개발 구간만 계산했습니다. 겹치는 관측은 계좌 잔액 곡선이 아닙니다. 시장 상태 이름은 실험용이며 진입 규칙이 아닙니다. 신호가 적으면 성과로 쓰지 않습니다.",
  };
}
