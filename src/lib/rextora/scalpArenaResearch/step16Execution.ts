import {
  ARENA_DEFAULT_BREAKEVEN_PCT,
  ARENA_DEFAULT_LEVERAGE,
  ARENA_DEFAULT_MARGIN,
  ARENA_DEFAULT_SL_RETURN_PCT,
  ARENA_DEFAULT_TP_RETURN_PCT,
  ARENA_DEFAULT_TRAIL_ACTIVATION_PCT,
  ARENA_STARTING_BALANCE,
} from "../scalpArena/constants";
import { marginReturnPct, priceForMarginReturn, pricePnl, roundMoney, tradeFee } from "../scalpArena/money";
import { blockIdForDay, STEP16_COST, utcDay } from "./step16Dataset";
import type { ExitId } from "./step16Candidates";
import { endingEquity } from "./step15Account";
import { fundingForHold, type FundingEvent } from "./step15Funding";
import { conditionLabel, type EntryId, type SecondTape } from "./step16TradeFeatures";

export const NOTIONAL = ARENA_DEFAULT_MARGIN * ARENA_DEFAULT_LEVERAGE;
/** Production session default. Research reads this number and does not change the engine. */
export const REFERENCE_TRAIL_GAP_PCT = 0.35;
export const FILL_MODEL_NOTE = "체결 시각 이후의 첫 실제 체결 가격에 불리한 조정을 더한 대리 가격입니다. 호가 없는 시장가 체결을 측정한 값이 아닙니다.";

interface ExitSpec {
  holdMs: number;
  tp: boolean;
  sl: boolean;
  breakeven: boolean;
  trail: boolean;
  cost: boolean;
}

const EXITS: Record<ExitId, ExitSpec> = {
  "fixed-15": { holdMs: 15_000, tp: false, sl: false, breakeven: false, trail: false, cost: false },
  "fixed-60": { holdMs: 60_000, tp: false, sl: false, breakeven: false, trail: false, cost: false },
  "fixed-300": { holdMs: 300_000, tp: false, sl: false, breakeven: false, trail: false, cost: false },
  "fixed-900": { holdMs: 900_000, tp: false, sl: false, breakeven: false, trail: false, cost: false },
  "tp-sl-900": { holdMs: 900_000, tp: true, sl: true, breakeven: false, trail: false, cost: false },
  "breakeven-900": { holdMs: 900_000, tp: true, sl: true, breakeven: true, trail: false, cost: false },
  "trail-900": { holdMs: 900_000, tp: true, sl: true, breakeven: false, trail: true, cost: false },
  "protection-300": { holdMs: 300_000, tp: true, sl: true, breakeven: true, trail: true, cost: false },
  "cost-aware-300": { holdMs: 300_000, tp: false, sl: true, breakeven: false, trail: false, cost: true },
};

export interface QuoteTape {
  firstMs: Float64Array;
  bid: Float64Array;
  ask: Float64Array;
  bidQty: Float64Array;
  askQty: Float64Array;
}

export interface SimSummary {
  id: string;
  entry: EntryId;
  exit: ExitId;
  fillModel: "trade-proxy" | "observed-bbo";
  feeRate: number;
  adjustmentBps: number;
  delayMs: number;
  signalSeconds: number;
  entryAttempts: number;
  missedEntries: number;
  thinEntrySkips: number;
  thinExits: number;
  executed: number;
  closed: number;
  incomplete: number;
  startingEquity: number;
  endingEquity: number;
  accountProfit: number;
  closedNet: number;
  openUnrealized: number;
  openEntryFees: number;
  reservedMarginEnding: number;
  rawGross: number;
  adjustedGross: number;
  modeledExecutionCost: number;
  fees: number;
  entryFees: number;
  exitFees: number;
  funding: number;
  fundingComplete: boolean;
  expectedNetPerClosedTrade: number | null;
  accountProfitPerClosedTrade: number | null;
  winRate: number | null;
  averageWin: number | null;
  averageLoss: number | null;
  profitFactor: number | null;
  maxMarkDrawdown: number;
  maxRealizedDrawdown: number;
  longestLosingStreak: number;
  averageHoldMs: number | null;
  maxHoldMs: number | null;
  longNet: number | null;
  shortNet: number | null;
  longCount: number;
  shortCount: number;
  byDay: Record<string, number>;
  closedByDay: Record<string, number>;
  byCondition: Record<string, { trades: number; net: number }>;
  blockClosedNet: Record<"A" | "B" | "C", number>;
  datesWithTrades: string[];
  maxWinNet: number | null;
  positiveClosedSum: number;
  priceReturnSum: number;
  marginReturnSum: number;
  exitReasons: Record<string, number>;
  fills?: Array<{ decisionMs: number; side: "long" | "short"; entry: number; exit: number; net: number }>;
  accountingOk: boolean;
  notesKo: string[];
}

interface Fill {
  index: number;
  time: number;
  price: number;
  bid: number;
  ask: number;
  qty: number;
}

interface Position {
  side: "long" | "short";
  decisionMs: number;
  openedAt: number;
  rawEntry: number;
  adjEntry: number;
  entryFee: number;
  sl: number;
  initialSl: number;
  tp: number;
  best: number;
  breakevenArmed: boolean;
  trailArmed: boolean;
  trailActive: boolean;
  firstCheck: number;
  condition: string;
  day: string;
}

function nextIndex(times: Float64Array): Int32Array {
  const out = new Int32Array(times.length);
  let next = -1;
  for (let i = times.length - 1; i >= 0; i -= 1) {
    if ((times[i] ?? 0) > 0) next = i;
    out[i] = next;
  }
  return out;
}

export function adjustFill(price: number, side: "long" | "short", role: "entry" | "exit", bps: number): number {
  if (!(bps > 0)) return price;
  const bump = bps / 10_000;
  if (role === "entry") return side === "long" ? price * (1 + bump) : price * (1 - bump);
  return side === "long" ? price * (1 - bump) : price * (1 + bump);
}

function ratioOrNull(sum: number, count: number): number | null {
  if (!(count > 0)) return null;
  return sum / count;
}

export function simulateTape(input: {
  tape: SecondTape;
  carried: Float64Array;
  signal: Int8Array;
  trend: Uint8Array;
  volatility: Uint8Array;
  intensity: Uint8Array;
  entry: EntryId;
  exit: ExitId;
  feeRate?: number;
  adjustmentBps?: number;
  delayMs?: number;
  funding: FundingEvent[] | null;
  segmentEndMs: number;
  quotes?: QuoteTape | null;
  id?: string;
  collectFills?: boolean;
}): SimSummary {
  const spec = EXITS[input.exit];
  const feeRate = input.feeRate ?? STEP16_COST.verifiedTakerFeeRate;
  const usingQuotes = input.quotes != null;
  const adjustmentBps = usingQuotes ? 0 : input.adjustmentBps ?? STEP16_COST.baseAdjustmentBpsPerSide;
  const delayMs = input.delayMs ?? 0;
  const fundingComplete = input.funding != null;
  const notes = [usingQuotes
    ? "보이는 최우선 호가로 진입하고 나갔습니다. 호가에 이미 스프레드가 있으므로 2bp 조정을 다시 빼지 않았습니다."
    : FILL_MODEL_NOTE];
  if (!fundingComplete) notes.push("펀딩 파일이 없어 이 성적의 펀딩은 완전하지 않습니다.");
  const nextTrade = nextIndex(input.tape.firstMs);
  const nextQuote = input.quotes ? nextIndex(input.quotes.firstMs) : null;
  const costMove = feeRate * 2 + (input.adjustmentBps ?? STEP16_COST.baseAdjustmentBpsPerSide) / 10_000 * 2;

  let realized = 0;
  let signalSeconds = 0;
  let entryAttempts = 0;
  let missedEntries = 0;
  let thinEntrySkips = 0;
  let thinExits = 0;
  let rawGross = 0;
  let adjustedGross = 0;
  let entryFees = 0;
  let exitFees = 0;
  let fundingPaid = 0;
  let wins = 0;
  let losses = 0;
  let winSum = 0;
  let lossSum = 0;
  let positiveClosedSum = 0;
  let holdSum = 0;
  let maxHold = 0;
  let longNet = 0;
  let shortNet = 0;
  let longCount = 0;
  let shortCount = 0;
  let maxWin: number | null = null;
  let streak = 0;
  let worstStreak = 0;
  let priceReturnSum = 0;
  let marginReturnSum = 0;
  const byDay: Record<string, number> = {};
  const closedByDay: Record<string, number> = {};
  const byCondition: Record<string, { trades: number; net: number }> = {};
  const blockClosedNet: Record<"A" | "B" | "C", number> = { A: 0, B: 0, C: 0 };
  const exitReasons: Record<string, number> = {};
  const fills: SimSummary["fills"] = input.collectFills ? [] : undefined;
  const dateSet = new Set<string>();
  let peak = ARENA_STARTING_BALANCE;
  let maxDd = 0;
  let realizedPeak = ARENA_STARTING_BALANCE;
  let realizedDd = 0;
  let position: Position | null = null;

  const note = (equity: number, realizedOnly: boolean) => {
    if (equity > peak) peak = equity;
    maxDd = Math.max(maxDd, peak - equity);
    if (realizedOnly) {
      if (equity > realizedPeak) realizedPeak = equity;
      realizedDd = Math.max(realizedDd, realizedPeak - equity);
    }
  };

  const findTrade = (execAt: number): Fill | null => {
    let idx = Math.floor((execAt - input.tape.startMs) / 1000);
    if (idx < 0) idx = 0;
    if (idx >= input.tape.seconds) return null;
    const secondStart = input.tape.startMs + idx * 1000;
    const lateInSecond = execAt > secondStart && execAt - secondStart >= 500;
    if (lateInSecond && (input.tape.after500Ms[idx] ?? 0) >= execAt) {
      const time = input.tape.after500Ms[idx] ?? 0;
      if (time < input.segmentEndMs) return { index: idx, time, price: input.tape.after500Price[idx] ?? 0, bid: 0, ask: 0, qty: 0 };
    } else if (!lateInSecond && (input.tape.firstMs[idx] ?? 0) >= execAt) {
      const time = input.tape.firstMs[idx] ?? 0;
      if (time < input.segmentEndMs) return { index: idx, time, price: input.tape.firstPrice[idx] ?? 0, bid: 0, ask: 0, qty: 0 };
    }
    const later = idx + 1 < input.tape.seconds ? nextTrade[idx + 1] ?? -1 : -1;
    if (later < 0) return null;
    const time = input.tape.firstMs[later] ?? 0;
    if (time < execAt || time >= input.segmentEndMs) return null;
    return { index: later, time, price: input.tape.firstPrice[later] ?? 0, bid: 0, ask: 0, qty: 0 };
  };

  const findQuote = (execAt: number): Fill | null => {
    if (!input.quotes || !nextQuote) return null;
    let idx = Math.floor((execAt - input.tape.startMs) / 1000);
    if (idx < 0) idx = 0;
    if ((input.quotes.firstMs[idx] ?? 0) < execAt) idx += 1;
    if (idx >= input.tape.seconds) return null;
    const later = nextQuote[idx] ?? -1;
    if (later < 0) return null;
    const time = input.quotes.firstMs[later] ?? 0;
    if (time < execAt || time >= input.segmentEndMs) return null;
    return {
      index: later,
      time,
      price: 0,
      bid: input.quotes.bid[later] ?? 0,
      ask: input.quotes.ask[later] ?? 0,
      qty: 0,
    };
  };

  const touch = (bar: number): "sl" | "tp" | "cost" | null => {
    if (!position) return null;
    const low = input.tape.low[bar] ?? 0;
    const high = input.tape.high[bar] ?? 0;
    const close = input.tape.close[bar] ?? 0;
    if (!(low > 0) || !(high > 0)) return null;
    const slHit = spec.sl && (position.side === "long" ? low <= position.sl : high >= position.sl);
    const tpHit = spec.tp && (position.side === "long" ? high >= position.tp : low <= position.tp);
    if (slHit) return "sl";
    if (tpHit) return "tp";
    if (spec.cost && close > 0) {
      const move = position.side === "long"
        ? (close - position.adjEntry) / position.adjEntry
        : (position.adjEntry - close) / position.adjEntry;
      if (move >= costMove) return "cost";
    }
    return null;
  };

  const closeAt = (fill: Fill, reason: string) => {
    if (!position) return;
    const rawExit = usingQuotes ? (position.side === "long" ? fill.bid : fill.ask) : fill.price;
    if (!(rawExit > 0)) return;
    if (usingQuotes) {
      const qty = position.side === "long" ? (input.quotes?.bidQty[fill.index] ?? 0) : (input.quotes?.askQty[fill.index] ?? 0);
      if (qty * rawExit < NOTIONAL) thinExits += 1;
    }
    const adjExit = adjustFill(rawExit, position.side, "exit", adjustmentBps);
    const raw = pricePnl(position.side, position.rawEntry, rawExit, NOTIONAL);
    const adjusted = pricePnl(position.side, position.adjEntry, adjExit, NOTIONAL);
    const exitFee = tradeFee(NOTIONAL, feeRate);
    const paid = fundingForHold({
      side: position.side,
      notional: NOTIONAL,
      openedAt: position.openedAt,
      closedAt: fill.time,
      events: input.funding,
    }).paid;
    const net = roundMoney(adjusted - position.entryFee - exitFee - paid);
    realized = roundMoney(realized + net);
    rawGross = roundMoney(rawGross + raw);
    adjustedGross = roundMoney(adjustedGross + adjusted);
    entryFees = roundMoney(entryFees + position.entryFee);
    exitFees = roundMoney(exitFees + exitFee);
    fundingPaid = roundMoney(fundingPaid + paid);
    holdSum += fill.time - position.openedAt;
    maxHold = Math.max(maxHold, fill.time - position.openedAt);
    if (net > 0) {
      wins += 1;
      winSum += net;
      positiveClosedSum += net;
      maxWin = maxWin == null ? net : Math.max(maxWin, net);
      streak = 0;
    } else if (net < 0) {
      losses += 1;
      lossSum += net;
      streak += 1;
      worstStreak = Math.max(worstStreak, streak);
    } else streak = 0;
    if (position.side === "long") {
      longCount += 1;
      longNet += net;
    } else {
      shortCount += 1;
      shortNet += net;
    }
    const priceReturn = position.side === "long"
      ? (adjExit - position.adjEntry) / position.adjEntry
      : (position.adjEntry - adjExit) / position.adjEntry;
    priceReturnSum += priceReturn;
    marginReturnSum += priceReturn * ARENA_DEFAULT_LEVERAGE;
    byDay[position.day] = (byDay[position.day] ?? 0) + net;
    closedByDay[position.day] = (closedByDay[position.day] ?? 0) + net;
    dateSet.add(position.day);
    const bucket = byCondition[position.condition] ?? { trades: 0, net: 0 };
    bucket.trades += 1;
    bucket.net += net;
    byCondition[position.condition] = bucket;
    const block = blockIdForDay(position.day);
    if (block) blockClosedNet[block] += net;
    exitReasons[reason] = (exitReasons[reason] ?? 0) + 1;
    fills?.push({
      decisionMs: position.decisionMs,
      side: position.side,
      entry: position.rawEntry,
      exit: rawExit,
      net,
    });
    position = null;
  };

  let i = 0;
  let closedCount = 0;
  while (i < input.tape.seconds) {
    const now = input.tape.startMs + i * 1000;
    if (now >= input.segmentEndMs) break;
    if ((input.signal[i] ?? 0) !== 0) signalSeconds += 1;
    if (position) {
      const markRaw = i > 0 ? (input.carried[i - 1] ?? 0) : 0;
      if (markRaw > 0) {
        const markAdj = adjustFill(markRaw, position.side, "exit", adjustmentBps);
        const gross = pricePnl(position.side, position.adjEntry, markAdj, NOTIONAL);
        const equity = roundMoney(ARENA_STARTING_BALANCE + realized + gross - tradeFee(NOTIONAL, feeRate) - position.entryFee);
        note(equity, false);
      }
      const deadline = position.openedAt + spec.holdMs;
      const fixedOnly = !spec.tp && !spec.sl && !spec.cost;
      const hit = !fixedOnly && i >= position.firstCheck ? touch(i - 1) : null;
      const timeUp = fixedOnly ? now + 1000 > deadline : now >= deadline;
      if (hit || timeUp) {
        const fillAt = fixedOnly ? deadline : now;
        const fill = usingQuotes ? findQuote(fillAt) : findTrade(fillAt);
        if (!fill) break;
        const reason = hit === "sl"
          ? position.trailArmed ? "trail" : position.breakevenArmed && position.sl === position.adjEntry ? "breakeven" : "stop_loss"
          : hit === "tp" ? "take_profit" : hit === "cost" ? "cost_exit" : "max_hold";
        const before = position;
        closeAt(fill, reason);
        if (position === before) break;
        closedCount += 1;
        note(roundMoney(ARENA_STARTING_BALANCE + realized), true);
        i = Math.max(i + 1, fill.index + 1);
        continue;
      }
      if (i >= position.firstCheck) {
        const close = input.tape.close[i - 1] ?? 0;
        if (close > 0) {
          const favorable = marginReturnPct(position.side, position.adjEntry, close, ARENA_DEFAULT_LEVERAGE);
          if (spec.breakeven && !position.breakevenArmed && favorable >= ARENA_DEFAULT_BREAKEVEN_PCT) {
            position.breakevenArmed = true;
            position.sl = position.adjEntry;
          }
          if (spec.trail) {
            position.best = position.side === "long" ? Math.max(position.best, close) : Math.min(position.best, close);
            if (!position.trailActive && favorable >= ARENA_DEFAULT_TRAIL_ACTIVATION_PCT) position.trailActive = true;
            if (position.trailActive) {
              const gap = REFERENCE_TRAIL_GAP_PCT / 100;
              const trail = position.side === "long" ? position.best * (1 - gap) : position.best * (1 + gap);
              const tightens = position.side === "long" ? trail > position.initialSl : trail < position.initialSl;
              if (tightens) {
                const next = position.side === "long" ? Math.max(position.sl, trail) : Math.min(position.sl, trail);
                if (next !== position.sl) position.trailArmed = true;
                position.sl = next;
              }
            }
          }
        }
      }
    } else if ((input.signal[i] ?? 0) !== 0 && input.entry !== "wait") {
      entryAttempts += 1;
      const equityNow = ARENA_STARTING_BALANCE + realized;
      const previewFee = tradeFee(NOTIONAL, feeRate);
      if (equityNow < ARENA_DEFAULT_MARGIN + previewFee) {
        missedEntries += 1;
      } else {
        const execAt = now + delayMs;
        const fill = usingQuotes ? findQuote(execAt) : findTrade(execAt);
        const fresh = fill != null && fill.time - execAt <= STEP16_COST.entryFreshnessMs;
        if (!fill || !fresh) missedEntries += 1;
        else {
          const side: "long" | "short" = (input.signal[i] ?? 0) > 0 ? "long" : "short";
          const rawEntry = usingQuotes ? (side === "long" ? fill.ask : fill.bid) : fill.price;
          const visibleQty = usingQuotes
            ? side === "long" ? (input.quotes?.askQty[fill.index] ?? 0) : (input.quotes?.bidQty[fill.index] ?? 0)
            : Number.POSITIVE_INFINITY;
          if (!(rawEntry > 0) || visibleQty * rawEntry < NOTIONAL) {
            if (usingQuotes && rawEntry > 0) thinEntrySkips += 1;
            else missedEntries += 1;
          } else {
            const adjEntry = adjustFill(rawEntry, side, "entry", adjustmentBps);
            const entryFee = tradeFee(NOTIONAL, feeRate);
            const sl = priceForMarginReturn(adjEntry, side, ARENA_DEFAULT_LEVERAGE, -ARENA_DEFAULT_SL_RETURN_PCT);
            const tp = priceForMarginReturn(adjEntry, side, ARENA_DEFAULT_LEVERAGE, ARENA_DEFAULT_TP_RETURN_PCT);
            position = {
              side,
              decisionMs: now,
              openedAt: fill.time,
              rawEntry,
              adjEntry,
              entryFee,
              sl,
              initialSl: sl,
              tp,
              best: adjEntry,
              breakevenArmed: false,
              trailArmed: false,
              trailActive: false,
              firstCheck: fill.index + 2,
              condition: conditionLabel(input.trend[i] ?? 3, input.volatility[i] ?? 3, input.intensity[i] ?? 3),
              day: utcDay(fill.time),
            };
            if (fill.time < now) break;
            i = Math.max(i + 1, fill.index + 1);
            continue;
          }
        }
      }
    } else if (i % 60 === 0) note(roundMoney(ARENA_STARTING_BALANCE + realized), true);
    i += 1;
  }

  let openUnrealized = 0;
  let openEntryFees = 0;
  let incomplete = 0;
  let reserved = 0;
  if (position) {
    incomplete = 1;
    reserved = ARENA_DEFAULT_MARGIN;
    const markRaw = input.carried[input.carried.length - 1] ?? 0;
    const markAdj = markRaw > 0 ? adjustFill(markRaw, position.side, "exit", adjustmentBps) : 0;
    const gross = markAdj > 0 ? pricePnl(position.side, position.adjEntry, markAdj, NOTIONAL) : 0;
    const exitFee = tradeFee(NOTIONAL, feeRate);
    const paid = fundingForHold({
      side: position.side,
      notional: NOTIONAL,
      openedAt: position.openedAt,
      closedAt: input.segmentEndMs - 1,
      events: input.funding,
    }).paid;
    openUnrealized = roundMoney(gross - exitFee - paid);
    openEntryFees = position.entryFee;
    const endDay = utcDay(input.segmentEndMs - 1);
    byDay[endDay] = (byDay[endDay] ?? 0) + openUnrealized - openEntryFees;
  }
  const closedNet = roundMoney(realized);
  const ending = endingEquity({
    starting: ARENA_STARTING_BALANCE,
    closedAccountNet: closedNet,
    openUnrealized,
    openEntryFees,
  });
  note(ending, incomplete === 0);
  const closed = closedCount;
  const accountingOk = Math.abs(ending - (ARENA_STARTING_BALANCE + closedNet + openUnrealized - openEntryFees)) < 1e-6;
  return {
    id: input.id ?? `${input.entry}:${input.exit}`,
    entry: input.entry,
    exit: input.exit,
    fillModel: usingQuotes ? "observed-bbo" : "trade-proxy",
    feeRate,
    adjustmentBps,
    delayMs,
    signalSeconds,
    entryAttempts,
    missedEntries,
    thinEntrySkips,
    thinExits,
    executed: closed + incomplete,
    closed,
    incomplete,
    startingEquity: ARENA_STARTING_BALANCE,
    endingEquity: ending,
    accountProfit: roundMoney(ending - ARENA_STARTING_BALANCE),
    closedNet,
    openUnrealized,
    openEntryFees,
    reservedMarginEnding: reserved,
    rawGross,
    adjustedGross,
    modeledExecutionCost: roundMoney(rawGross - adjustedGross),
    fees: roundMoney(entryFees + exitFees + openEntryFees),
    entryFees: roundMoney(entryFees + openEntryFees),
    exitFees,
    funding: fundingPaid,
    fundingComplete,
    expectedNetPerClosedTrade: ratioOrNull(closedNet, closed),
    accountProfitPerClosedTrade: closed > 0 ? roundMoney((ending - ARENA_STARTING_BALANCE) / closed) : null,
    winRate: ratioOrNull(wins, closed),
    averageWin: ratioOrNull(winSum, wins),
    averageLoss: ratioOrNull(lossSum, losses),
    profitFactor: wins > 0 && losses > 0 ? winSum / Math.abs(lossSum) : null,
    maxMarkDrawdown: maxDd,
    maxRealizedDrawdown: realizedDd,
    longestLosingStreak: worstStreak,
    averageHoldMs: closed > 0 ? holdSum / closed : null,
    maxHoldMs: closed > 0 ? maxHold : null,
    longNet: longCount ? longNet : null,
    shortNet: shortCount ? shortNet : null,
    longCount,
    shortCount,
    byDay,
    closedByDay,
    byCondition,
    blockClosedNet,
    datesWithTrades: [...dateSet].sort(),
    maxWinNet: maxWin,
    positiveClosedSum,
    priceReturnSum,
    marginReturnSum,
    exitReasons,
    fills,
    accountingOk,
    notesKo: notes,
  };
}

export function idleSummary(id = "wait:baseline"): SimSummary {
  const prepared = {
    id,
    entry: "wait" as const,
    exit: "fixed-60" as const,
    fillModel: "trade-proxy" as const,
    feeRate: STEP16_COST.verifiedTakerFeeRate,
    adjustmentBps: STEP16_COST.baseAdjustmentBpsPerSide,
    delayMs: 0,
    signalSeconds: 0,
    entryAttempts: 0,
    missedEntries: 0,
    thinEntrySkips: 0,
    thinExits: 0,
    executed: 0,
    closed: 0,
    incomplete: 0,
    startingEquity: ARENA_STARTING_BALANCE,
    endingEquity: ARENA_STARTING_BALANCE,
    accountProfit: 0,
    closedNet: 0,
    openUnrealized: 0,
    openEntryFees: 0,
    reservedMarginEnding: 0,
    rawGross: 0,
    adjustedGross: 0,
    modeledExecutionCost: 0,
    fees: 0,
    entryFees: 0,
    exitFees: 0,
    funding: 0,
    fundingComplete: true,
    expectedNetPerClosedTrade: null,
    accountProfitPerClosedTrade: null,
    winRate: null,
    averageWin: null,
    averageLoss: null,
    profitFactor: null,
    maxMarkDrawdown: 0,
    maxRealizedDrawdown: 0,
    longestLosingStreak: 0,
    averageHoldMs: null,
    maxHoldMs: null,
    longNet: null,
    shortNet: null,
    longCount: 0,
    shortCount: 0,
    byDay: {},
    closedByDay: {},
    byCondition: {},
    blockClosedNet: { A: 0, B: 0, C: 0 },
    datesWithTrades: [],
    maxWinNet: null,
    positiveClosedSum: 0,
    priceReturnSum: 0,
    marginReturnSum: 0,
    exitReasons: {},
    accountingOk: true,
    notesKo: ["거래가 없습니다. 거래 통계는 0이 아니라 계산할 수 없음입니다."],
  };
  return prepared;
}
