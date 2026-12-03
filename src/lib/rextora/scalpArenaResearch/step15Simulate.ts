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
import { equityDrawdown, longestLosingStreak } from "./metrics";
import type { ExitPlan } from "./step15Candidates";
import type { FundingEvent } from "./step15Funding";
import { fundingForHold } from "./step15Funding";

export interface Tape {
  t: number[];
  bid: number[];
  ask: number[];
  bidQty: number[];
  askQty: number[];
}

export interface EntrySignal {
  t: number;
  side: "long" | "short";
  bid: number;
  ask: number;
  bidQty: number;
  askQty: number;
  condition: string;
}

export interface SimTrade {
  side: "long" | "short";
  net: number;
  gross: number;
  entryFee: number;
  exitFee: number;
  funding: number;
  openedAt: number;
  closedAt: number;
  reason: string;
  holdMs: number;
  condition: string;
  entryPrice: number;
  exitPrice: number;
}

export interface SimAccount {
  trades: SimTrade[];
  unexecuted: number;
  incomplete: number;
  startingEquity: number;
  endingEquity: number;
  closedNet: number;
  openUnrealized: number;
  openEntryFees: number;
  entryFees: number;
  exitFees: number;
  funding: number;
  fundingComplete: boolean;
  maxMarkDrawdown: number;
  maxRealizedDrawdown: number;
  longestLosingStreak: number;
  eligibleSeen: number;
}

const NOTIONAL = ARENA_DEFAULT_MARGIN * ARENA_DEFAULT_LEVERAGE;
const TRAIL_GAP = 0.35;

function firstAtOrAfter(tape: Tape, time: number): number {
  let low = 0;
  let high = tape.t.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((tape.t[mid] ?? 0) < time) low = mid + 1;
    else high = mid;
  }
  return low;
}

function holdLimit(exit: ExitPlan): number | null {
  if (exit === "fixed-60") return 60_000;
  if (exit === "fixed-300" || exit === "protection-300" || exit === "cost-aware-300") return 300_000;
  if (exit === "fixed-900") return 900_000;
  return null;
}

export function simulateEntries(input: {
  tape: Tape;
  signals: EntrySignal[];
  segmentEnd: number;
  exit: ExitPlan;
  feeRate?: number;
  extraSlippageBps?: number;
  delayMs?: number;
  requireDepth?: boolean;
  fundingEvents: FundingEvent[] | null;
}): SimAccount {
  const feeRate = input.feeRate ?? ARENA_ASSUMED_TAKER_FEE;
  const extra = input.extraSlippageBps ?? 0;
  const delay = input.delayMs ?? 0;
  const limit = holdLimit(input.exit);
  const protection = input.exit === "protection" || input.exit === "protection-300";
  const costAware = input.exit === "cost-aware-300";
  let cash = ARENA_STARTING_BALANCE;
  let unexecuted = 0;
  let fundingComplete = input.fundingEvents != null;
  const trades: SimTrade[] = [];
  const markEquity = [cash];
  const realizedEquity = [cash];
  let open: {
    side: "long" | "short";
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
    condition: string;
    funding: number;
    costTarget: number;
  } | null = null;

  const slip = (price: number, side: "long" | "short", role: "entry" | "exit") => {
    if (!(extra > 0)) return price;
    const worse = extra / 10_000;
    if (role === "entry") return side === "long" ? price * (1 + worse) : price * (1 - worse);
    return side === "long" ? price * (1 - worse) : price * (1 + worse);
  };

  const applyFunding = (at: number) => {
    if (!open) return;
    const due = fundingForHold({
      side: open.side,
      notional: NOTIONAL,
      openedAt: open.openedAt,
      closedAt: at,
      events: input.fundingEvents,
    });
    const delta = roundMoney(due.paid - open.funding);
    if (delta !== 0) {
      cash = roundMoney(cash - delta);
      open.funding = due.paid;
    }
    if (!due.complete) fundingComplete = false;
  };

  const mark = (index: number) => {
    const bid = input.tape.bid[index] ?? 0;
    const ask = input.tape.ask[index] ?? 0;
    if (!open) {
      markEquity.push(roundMoney(cash));
      realizedEquity.push(roundMoney(cash));
      return;
    }
    const exit = exitFill(open.side, bid, ask);
    const gross = pricePnl(open.side, open.entryPrice, exit, NOTIONAL);
    const exitFee = tradeFee(NOTIONAL, feeRate);
    markEquity.push(roundMoney(cash + ARENA_DEFAULT_MARGIN + gross - exitFee));
    realizedEquity.push(roundMoney(cash + ARENA_DEFAULT_MARGIN));
  };

  const closeAt = (index: number, reason: string) => {
    if (!open) return;
    const at = input.tape.t[index] ?? 0;
    applyFunding(at);
    const touch = exitFill(open.side, input.tape.bid[index] ?? 0, input.tape.ask[index] ?? 0);
    const exitPrice = slip(touch, open.side, "exit");
    const gross = pricePnl(open.side, open.entryPrice, exitPrice, NOTIONAL);
    const exitFee = tradeFee(NOTIONAL, feeRate);
    const net = roundMoney(gross - open.entryFee - exitFee - open.funding);
    cash = roundMoney(cash + ARENA_DEFAULT_MARGIN + gross - exitFee);
    busyUntil = at;
    trades.push({
      side: open.side,
      net,
      gross,
      entryFee: open.entryFee,
      exitFee,
      funding: open.funding,
      openedAt: open.openedAt,
      closedAt: at,
      reason,
      holdMs: at - open.openedAt,
      condition: open.condition,
      entryPrice: open.entryPrice,
      exitPrice,
    });
    open = null;
    mark(index);
  };

  let busyUntil = Number.NEGATIVE_INFINITY;
  for (const signal of input.signals) {
    if (open || signal.t < busyUntil) {
      unexecuted += 1;
      continue;
    }
    const fillAt = signal.t + delay;
    if (fillAt >= input.segmentEnd) {
      unexecuted += 1;
      continue;
    }
    const index = firstAtOrAfter(input.tape, delay === 0 ? signal.t : fillAt);
    if (index >= input.tape.t.length || (input.tape.t[index] ?? Infinity) >= input.segmentEnd) {
      unexecuted += 1;
      continue;
    }
    if (delay > 0 && (input.tape.t[index] ?? 0) < fillAt) {
      unexecuted += 1;
      continue;
    }
    const bid = delay === 0 ? signal.bid : input.tape.bid[index] ?? 0;
    const ask = delay === 0 ? signal.ask : input.tape.ask[index] ?? 0;
    const bidQty = delay === 0 ? signal.bidQty : input.tape.bidQty[index] ?? 0;
    const askQty = delay === 0 ? signal.askQty : input.tape.askQty[index] ?? 0;
    const qty = signal.side === "long" ? askQty : bidQty;
    const touch = entryFill(signal.side, bid, ask);
    if (input.requireDepth && qty * touch < NOTIONAL) {
      unexecuted += 1;
      continue;
    }
    const entryPrice = slip(touch, signal.side, "entry");
    const entryFee = tradeFee(NOTIONAL, feeRate);
    if (cash < ARENA_DEFAULT_MARGIN + entryFee) {
      unexecuted += 1;
      continue;
    }
    cash = roundMoney(cash - ARENA_DEFAULT_MARGIN - entryFee);
    const openedAt = delay === 0 ? signal.t : input.tape.t[index] ?? fillAt;
    const sl = priceForMarginReturn(entryPrice, signal.side, ARENA_DEFAULT_LEVERAGE, -ARENA_DEFAULT_SL_RETURN_PCT);
    const spreadCost = touch > 0 ? Math.abs(ask - bid) / touch : 0;
    open = {
      side: signal.side,
      entryPrice,
      entryFee,
      openedAt,
      tp: priceForMarginReturn(entryPrice, signal.side, ARENA_DEFAULT_LEVERAGE, ARENA_DEFAULT_TP_RETURN_PCT),
      sl,
      initialSl: sl,
      best: signal.side === "long" ? bid : ask,
      breakevenArmed: false,
      trailArmed: false,
      trailActive: false,
      condition: signal.condition,
      funding: 0,
      costTarget: spreadCost + feeRate * 2,
    };
    if (limit != null && !protection && !costAware) {
      const exitIndex = firstAtOrAfter(input.tape, openedAt + limit);
      if (exitIndex < input.tape.t.length && (input.tape.t[exitIndex] ?? Infinity) < input.segmentEnd) closeAt(exitIndex, "max_hold");
      continue;
    }
    let cursor = delay === 0 ? firstAtOrAfter(input.tape, openedAt + 1) : index + 1;
    while (open && cursor < input.tape.t.length && (input.tape.t[cursor] ?? Infinity) < input.segmentEnd) {
      const at = input.tape.t[cursor] ?? 0;
      if (at <= openedAt) {
        cursor += 1;
        continue;
      }
      applyFunding(at);
      const qBid = input.tape.bid[cursor] ?? 0;
      const qAsk = input.tape.ask[cursor] ?? 0;
      const exitQuote = exitFill(open.side, qBid, qAsk);
      if (limit != null && at >= openedAt + limit && !protection && !costAware) {
        closeAt(cursor, "max_hold");
        break;
      }
      if (protection || costAware) {
        const favorable = marginReturnPct(open.side, open.entryPrice, exitQuote, ARENA_DEFAULT_LEVERAGE);
        if (open.side === "long") open.best = Math.max(open.best, qBid);
        else open.best = Math.min(open.best, qAsk);
        if (protection && !open.breakevenArmed && favorable >= ARENA_DEFAULT_BREAKEVEN_PCT) {
          open.breakevenArmed = true;
          open.sl = open.entryPrice;
        }
        if (protection) {
          const activationReady = ARENA_DEFAULT_TRAIL_ACTIVATION_PCT <= 0 ? favorable > 0 : favorable >= ARENA_DEFAULT_TRAIL_ACTIVATION_PCT;
          if (!open.trailActive && activationReady) open.trailActive = true;
          if (open.trailActive) {
            const gap = TRAIL_GAP / 100;
            const trail = open.side === "long" ? open.best * (1 - gap) : open.best * (1 + gap);
            const tightens = open.side === "long" ? trail > open.initialSl : trail < open.initialSl;
            if (tightens) {
              const nextSl = open.side === "long" ? Math.max(open.sl, trail) : Math.min(open.sl, trail);
              if (nextSl !== open.sl) open.trailArmed = true;
              open.sl = nextSl;
            }
          }
        }
        const hitSl = open.side === "long" ? qBid <= open.sl : qAsk >= open.sl;
        const hitTp = protection && (open.side === "long" ? qBid >= open.tp : qAsk <= open.tp);
        const priceMove = open.entryPrice > 0
          ? open.side === "long" ? (exitQuote - open.entryPrice) / open.entryPrice : (open.entryPrice - exitQuote) / open.entryPrice
          : 0;
        if (hitSl) {
          const reason = open.trailArmed && open.trailActive ? "trail" : open.breakevenArmed && open.sl === open.entryPrice ? "breakeven" : "stop_loss";
          closeAt(cursor, reason);
          break;
        }
        if (hitTp) {
          closeAt(cursor, "take_profit");
          break;
        }
        if (costAware && priceMove >= open.costTarget) {
          closeAt(cursor, "take_profit");
          break;
        }
      }
      if (limit != null && at >= openedAt + limit) {
        closeAt(cursor, "max_hold");
        break;
      }
      if (cursor % 50 === 0) mark(cursor);
      cursor += 1;
    }
  }
  let openUnrealized = 0;
  let openEntryFees = 0;
  if (open) {
    const last = input.tape.t.length - 1;
    const at = Math.min(input.tape.t[last] ?? input.segmentEnd, input.segmentEnd - 1);
    applyFunding(at);
    const exit = exitFill(open.side, input.tape.bid[last] ?? 0, input.tape.ask[last] ?? 0);
    const gross = pricePnl(open.side, open.entryPrice, exit, NOTIONAL);
    openUnrealized = roundMoney(gross - tradeFee(NOTIONAL, feeRate) - open.funding);
    openEntryFees = open.entryFee;
    markEquity.push(roundMoney(cash + ARENA_DEFAULT_MARGIN + gross - tradeFee(NOTIONAL, feeRate)));
  }
  const closedNet = roundMoney(trades.reduce((sum, trade) => sum + trade.net, 0));
  const endingEquity = roundMoney(cash + (open ? ARENA_DEFAULT_MARGIN + openUnrealized + open.funding : 0));
  const nets = trades.map((trade) => trade.net);
  return {
    trades,
    unexecuted,
    incomplete: open ? 1 : 0,
    startingEquity: ARENA_STARTING_BALANCE,
    endingEquity,
    closedNet,
    openUnrealized,
    openEntryFees,
    entryFees: roundMoney(trades.reduce((sum, trade) => sum + trade.entryFee, 0) + openEntryFees),
    exitFees: roundMoney(trades.reduce((sum, trade) => sum + trade.exitFee, 0)),
    funding: roundMoney(trades.reduce((sum, trade) => sum + trade.funding, 0) + (open?.funding ?? 0)),
    fundingComplete,
    maxMarkDrawdown: equityDrawdown(markEquity).absolute ?? 0,
    maxRealizedDrawdown: equityDrawdown(realizedEquity).absolute ?? 0,
    longestLosingStreak: longestLosingStreak(nets) ?? 0,
    eligibleSeen: input.signals.length,
  };
}
