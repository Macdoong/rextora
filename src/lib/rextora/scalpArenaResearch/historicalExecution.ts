import {
  ARENA_ASSUMED_TAKER_FEE,
  ARENA_DEFAULT_BREAKEVEN_PCT,
  ARENA_DEFAULT_LEVERAGE,
  ARENA_DEFAULT_MARGIN,
  ARENA_DEFAULT_SL_RETURN_PCT,
  ARENA_DEFAULT_TP_RETURN_PCT,
  ARENA_DEFAULT_TRAIL_ACTIVATION_PCT,
  ARENA_STARTING_BALANCE,
} from "../scalpArena/constants";
import {
  entryFill,
  exitFill,
  marginReturnPct,
  priceForMarginReturn,
  pricePnl,
  roundMoney,
  tradeFee,
} from "../scalpArena/money";
import type { CloseReason, Side } from "../scalpArena/types";
import { equityDrawdown, longestLosingStreak } from "./metrics";

export interface TapeQuote {
  t: number;
  bid: number;
  ask: number;
  bidQty: number;
  askQty: number;
}

export interface QuoteView {
  length: number;
  at(index: number): TapeQuote;
}

export interface ResearchSignal {
  t: number;
  side: Side;
  bid: number;
  ask: number;
  bidQty: number;
  askQty: number;
}

export interface SimulatedTrade {
  side: Side;
  entryPrice: number;
  exitPrice: number;
  gross: number;
  entryFee: number;
  exitFee: number;
  net: number;
  openedAt: number;
  closedAt: number;
  reason: CloseReason;
  bestLevelCoversNotional: boolean;
  topLevelQty: number;
}

export interface SimulationResult {
  trades: SimulatedTrade[];
  unexecuted: number;
  incomplete: number;
  equity: number[];
  assumptionsKo: string[];
}

const TRAIL_GAP_PCT = 0.35;

function slip(price: number, side: Side, role: "entry" | "exit", bps: number): number {
  if (!(bps > 0)) return price;
  const worse = bps / 10_000;
  if (role === "entry") return side === "long" ? price * (1 + worse) : price * (1 - worse);
  return side === "long" ? price * (1 - worse) : price * (1 + worse);
}

/**
 * Research-only fills. Production enterArena still re-checks the frozen judgment,
 * so baselines that are not that judgment use this path.
 */
export function simulateSignals(input: {
  quotes: QuoteView;
  signals: ResearchSignal[];
  segmentEnd: number;
  feeRate?: number;
  extraSlippageBps?: number;
  delayMs?: number;
}): SimulationResult {
  const feeRate = input.feeRate ?? ARENA_ASSUMED_TAKER_FEE;
  const extra = input.extraSlippageBps ?? 0;
  const delay = input.delayMs ?? 0;
  const notional = ARENA_DEFAULT_MARGIN * ARENA_DEFAULT_LEVERAGE;
  const assumptionsKo = [
    "진입은 매수면 매도호가, 매도면 매수호가입니다. 청산은 그 반대입니다.",
    "손절 가격에 닿았다고 그 가격에 체결됐다고 보지 않고, 그때 보이는 호가를 씁니다.",
    "스냅샷 사이에 호가를 만들지 않습니다.",
    extra > 0 ? "연구용 미끄러짐을 체결 가격에만 더합니다. 스프레드를 한 번 더 빼지 않습니다." : "추가 미끄러짐은 0입니다.",
    delay > 0 ? "신호 시각 이후 첫 관찰 호가까지 기다립니다." : "지연은 0입니다.",
  ];
  let cash = ARENA_STARTING_BALANCE;
  const equity = [cash];
  const trades: SimulatedTrade[] = [];
  let unexecuted = 0;
  let signalIndex = 0;
  let position: {
    side: Side;
    entryPrice: number;
    entryFee: number;
    openedAt: number;
    tp: number;
    sl: number;
    initialSl: number;
    best: number;
    breakevenArmed: boolean;
    trailArmed: boolean;
    trailActive: boolean;
    bestLevelCoversNotional: boolean;
    topLevelQty: number;
  } | null = null;
  const openSignal = (signal: ResearchSignal, quote: TapeQuote, at: number): NonNullable<typeof position> | null => {
    if (position) {
      unexecuted += 1;
      return position;
    }
    const touch = entryFill(signal.side, quote.bid, quote.ask);
    const entryPrice = slip(touch, signal.side, "entry", extra);
    const entryFee = tradeFee(notional, feeRate);
    if (cash < ARENA_DEFAULT_MARGIN + entryFee) {
      unexecuted += 1;
      return position;
    }
    const qty = signal.side === "long" ? quote.askQty : quote.bidQty;
    cash = roundMoney(cash - ARENA_DEFAULT_MARGIN - entryFee);
    const sl = priceForMarginReturn(entryPrice, signal.side, ARENA_DEFAULT_LEVERAGE, -ARENA_DEFAULT_SL_RETURN_PCT);
    return {
      side: signal.side,
      entryPrice,
      entryFee,
      openedAt: at,
      tp: priceForMarginReturn(entryPrice, signal.side, ARENA_DEFAULT_LEVERAGE, ARENA_DEFAULT_TP_RETURN_PCT),
      sl,
      initialSl: sl,
      best: signal.side === "long" ? quote.bid : quote.ask,
      breakevenArmed: false,
      trailArmed: false,
      trailActive: false,
      bestLevelCoversNotional: qty * entryPrice >= notional,
      topLevelQty: qty,
    };
  };

  function markEquity(quote: TapeQuote): void {
    if (!position) {
      equity.push(roundMoney(cash));
      return;
    }
    const mark = exitFill(position.side, quote.bid, quote.ask);
    const gross = pricePnl(position.side, position.entryPrice, mark, notional);
    const exitFee = tradeFee(notional, feeRate);
    equity.push(roundMoney(cash + positionGrossCash(gross, exitFee)));
  }

  function positionGrossCash(gross: number, exitFee: number): number {
    return ARENA_DEFAULT_MARGIN + gross - exitFee;
  }

  function close(quote: TapeQuote, reason: CloseReason): void {
    if (!position) return;
    const touch = exitFill(position.side, quote.bid, quote.ask);
    const exitPrice = slip(touch, position.side, "exit", extra);
    const gross = pricePnl(position.side, position.entryPrice, exitPrice, notional);
    const exitFee = tradeFee(notional, feeRate);
    const net = roundMoney(gross - position.entryFee - exitFee);
    cash = roundMoney(cash + ARENA_DEFAULT_MARGIN + gross - exitFee);
    trades.push({
      side: position.side,
      entryPrice: position.entryPrice,
      exitPrice,
      gross,
      entryFee: position.entryFee,
      exitFee,
      net,
      openedAt: position.openedAt,
      closedAt: quote.t,
      reason,
      bestLevelCoversNotional: position.bestLevelCoversNotional,
      topLevelQty: position.topLevelQty,
    });
    position = null;
  }

  for (let i = 0; i < input.quotes.length; i += 1) {
    const quote = input.quotes.at(i);
    if (!quote || quote.t >= input.segmentEnd) break;
    const previousT = i === 0 ? Number.NEGATIVE_INFINITY : input.quotes.at(i - 1).t;
    if (delay === 0) {
      while (signalIndex < input.signals.length && (input.signals[signalIndex]?.t ?? Infinity) < quote.t) {
        const signal = input.signals[signalIndex];
        signalIndex += 1;
        if (!signal || signal.t >= input.segmentEnd) unexecuted += 1;
        else position = openSignal(signal, { t: signal.t, bid: signal.bid, ask: signal.ask, bidQty: signal.bidQty, askQty: signal.askQty }, signal.t);
      }
    }
    if (position && quote.t > position.openedAt) {
      const exitQuote = exitFill(position.side, quote.bid, quote.ask);
      const favorable = marginReturnPct(position.side, position.entryPrice, exitQuote, ARENA_DEFAULT_LEVERAGE);
      if (position.side === "long") position.best = Math.max(position.best, quote.bid);
      else position.best = Math.min(position.best, quote.ask);
      if (!position.breakevenArmed && favorable >= ARENA_DEFAULT_BREAKEVEN_PCT) {
        position.breakevenArmed = true;
        position.sl = position.entryPrice;
      }
      const activationReady = ARENA_DEFAULT_TRAIL_ACTIVATION_PCT <= 0
        ? favorable > 0
        : favorable >= ARENA_DEFAULT_TRAIL_ACTIVATION_PCT;
      if (!position.trailActive && activationReady) position.trailActive = true;
      if (position.trailActive) {
        const gap = TRAIL_GAP_PCT / 100;
        const trail = position.side === "long" ? position.best * (1 - gap) : position.best * (1 + gap);
        const tightens = position.side === "long" ? trail > position.initialSl : trail < position.initialSl;
        if (tightens) {
          const nextSl = position.side === "long" ? Math.max(position.sl, trail) : Math.min(position.sl, trail);
          if (nextSl !== position.sl) position.trailArmed = true;
          position.sl = nextSl;
        }
      }
      const hitSl = position.side === "long" ? quote.bid <= position.sl : quote.ask >= position.sl;
      const hitTp = position.side === "long" ? quote.bid >= position.tp : quote.ask <= position.tp;
      if (hitSl) {
        const reason: CloseReason = position.trailArmed && position.trailActive
          ? "trail"
          : position.breakevenArmed && position.sl === position.entryPrice
            ? "breakeven"
            : "stop_loss";
        close(quote, reason);
      } else if (hitTp) close(quote, "take_profit");
    }
    while (signalIndex < input.signals.length) {
      const signal = input.signals[signalIndex];
      if (!signal) break;
      const fillAt = signal.t + delay;
      if (delay === 0 ? signal.t > quote.t : fillAt > quote.t) break;
      if (delay === 0 && signal.t < quote.t) break;
      signalIndex += 1;
      if (fillAt >= input.segmentEnd) {
        unexecuted += 1;
        continue;
      }
      if (delay > 0 && !(previousT < fillAt)) {
        unexecuted += 1;
        continue;
      }
      const fillQuote = delay === 0
        ? { t: signal.t, bid: signal.bid, ask: signal.ask, bidQty: signal.bidQty, askQty: signal.askQty }
        : quote;
      position = openSignal(signal, fillQuote, delay === 0 ? signal.t : quote.t);
    }
    if (i % 20 === 0) markEquity(quote);
  }
  if (delay === 0) {
    while (signalIndex < input.signals.length) {
      const signal = input.signals[signalIndex];
      signalIndex += 1;
      if (!signal || signal.t >= input.segmentEnd) unexecuted += 1;
      else position = openSignal(signal, { t: signal.t, bid: signal.bid, ask: signal.ask, bidQty: signal.bidQty, askQty: signal.askQty }, signal.t);
    }
  } else {
    while (signalIndex < input.signals.length) {
      signalIndex += 1;
      unexecuted += 1;
    }
  }
  return {
    trades,
    unexecuted,
    incomplete: position ? 1 : 0,
    equity,
    assumptionsKo,
  };
}

export function summarizeSim(input: {
  decisions: number;
  eligible: number;
  simulation: SimulationResult;
}): Record<string, number | string | null | Record<string, number>> {
  const trades = input.simulation.trades;
  const nets = trades.map((trade) => trade.net);
  const wins = nets.filter((value) => value > 0);
  const losses = nets.filter((value) => value < 0);
  const gross = trades.length ? roundMoney(trades.reduce((sum, trade) => sum + trade.gross, 0)) : null;
  const entryFees = trades.length ? roundMoney(trades.reduce((sum, trade) => sum + trade.entryFee, 0)) : null;
  const exitFees = trades.length ? roundMoney(trades.reduce((sum, trade) => sum + trade.exitFee, 0)) : null;
  const net = trades.length ? roundMoney(nets.reduce((sum, value) => sum + value, 0)) : null;
  const draw = equityDrawdown(input.simulation.equity);
  const reasons: Record<string, number> = {};
  for (const trade of trades) reasons[trade.reason] = (reasons[trade.reason] ?? 0) + 1;
  const long = trades.filter((trade) => trade.side === "long");
  const short = trades.filter((trade) => trade.side === "short");
  return {
    decisions: input.decisions,
    eligible: input.eligible,
    executed: trades.length,
    unexecuted: input.simulation.unexecuted,
    longTrades: long.length,
    shortTrades: short.length,
    gross,
    entryFees,
    exitFees,
    netAccount: net,
    expectedNetPerTrade: net == null || trades.length === 0 ? null : net / trades.length,
    winRate: trades.length ? wins.length / trades.length : null,
    averageWin: wins.length ? wins.reduce((sum, value) => sum + value, 0) / wins.length : null,
    averageLoss: losses.length ? losses.reduce((sum, value) => sum + value, 0) / losses.length : null,
    profitFactor: wins.length && losses.length
      ? wins.reduce((sum, value) => sum + value, 0) / Math.abs(losses.reduce((sum, value) => sum + value, 0))
      : null,
    maxMarkDrawdown: draw.absolute,
    maxRealizedDrawdown: draw.absolute,
    longestLosingStreak: trades.length ? longestLosingStreak(nets) : null,
    averageHoldMs: trades.length
      ? trades.reduce((sum, trade) => sum + (trade.closedAt - trade.openedAt), 0) / trades.length
      : null,
    incomplete: input.simulation.incomplete,
    thinTopLevel: trades.filter((trade) => !trade.bestLevelCoversNotional).length,
    exitReasons: reasons,
  };
}

export function quotesFromArray(rows: TapeQuote[]): QuoteView {
  return {
    length: rows.length,
    at(index: number) {
      const row = rows[index];
      if (!row) throw new Error("호가 위치가 범위를 벗어났습니다.");
      return row;
    },
  };
}

export function repriceClosed(trades: Array<{ side: Side; entryPrice: number; exitPrice: number }>, feeRate: number, extraBps: number): {
  tradeCount: number;
  net: number | null;
  sameTrades: true;
} {
  if (trades.length === 0) return { tradeCount: 0, net: null, sameTrades: true };
  const notional = ARENA_DEFAULT_MARGIN * ARENA_DEFAULT_LEVERAGE;
  let net = 0;
  for (const trade of trades) {
    const entry = slip(trade.entryPrice, trade.side, "entry", extraBps);
    const exit = slip(trade.exitPrice, trade.side, "exit", extraBps);
    const gross = pricePnl(trade.side, entry, exit, notional);
    net += gross - tradeFee(notional, feeRate) - tradeFee(notional, feeRate);
  }
  return { tradeCount: trades.length, net: roundMoney(net), sameTrades: true };
}
