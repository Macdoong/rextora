import { accountNet, holdMs, tradeFees } from "./journal";
import { roundMoney } from "./money";
import type { ClosedTrade, CloseReason, Side } from "./types";

export interface PerformanceGroup {
  key: string;
  count: number;
  accountNet: number;
}

/** 손실이 없으면 손익비를 무한대로 저장하지 않습니다. 이익만 있으면 no_losses, 나눌 손실이 없으면 unavailable입니다. */
export type ProfitFactorState = "unavailable" | "no_losses" | "value";

export interface ArenaPerformance {
  startingBalance: number;
  equity: number | null;
  accountRealized: number | null;
  engineRealized: number | null;
  unrealized: number | null;
  fees: number | null;
  funding: number | null;
  completed: number;
  wins: number;
  losses: number;
  flats: number;
  winRate: number | null;
  averageWin: number | null;
  averageLoss: number | null;
  expectancy: number | null;
  profitFactor: number | null;
  profitFactorState: ProfitFactorState;
  maxDrawdownPct: number | null;
  longestWinStreak: number;
  longestLossStreak: number;
  averageHoldMs: number | null;
  bySymbol: PerformanceGroup[];
  bySide: PerformanceGroup[];
  byReason: PerformanceGroup[];
  byDay: PerformanceGroup[];
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return roundMoney(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function group(trades: ClosedTrade[], keyOf: (trade: ClosedTrade) => string): PerformanceGroup[] {
  const map = new Map<string, PerformanceGroup>();
  for (const trade of trades) {
    const key = keyOf(trade);
    const row = map.get(key) ?? { key, count: 0, accountNet: 0 };
    row.count += 1;
    row.accountNet = roundMoney(row.accountNet + accountNet(trade));
    map.set(key, row);
  }
  return [...map.values()];
}

function profitFactorOf(winSum: number, lossAbs: number): { profitFactor: number | null; profitFactorState: ProfitFactorState } {
  if (lossAbs > 0) return { profitFactor: roundMoney(winSum / lossAbs), profitFactorState: "value" };
  if (winSum > 0) return { profitFactor: null, profitFactorState: "no_losses" };
  return { profitFactor: null, profitFactorState: "unavailable" };
}

export function profitFactorText(stats: Pick<ArenaPerformance, "profitFactor" | "profitFactorState">): string {
  if (stats.profitFactorState === "no_losses") return "손실 거래 없음";
  if (stats.profitFactor == null || !Number.isFinite(stats.profitFactor)) return "계산 불가";
  return stats.profitFactor.toFixed(3);
}

function streaks(trades: ClosedTrade[]): { wins: number; losses: number } {
  const ordered = [...trades].sort((a, b) => a.closedAt - b.closedAt);
  let wins = 0;
  let losses = 0;
  let winRun = 0;
  let lossRun = 0;
  for (const trade of ordered) {
    const net = accountNet(trade);
    if (net > 0) {
      winRun += 1;
      lossRun = 0;
    } else if (net < 0) {
      lossRun += 1;
      winRun = 0;
    } else {
      winRun = 0;
      lossRun = 0;
    }
    wins = Math.max(wins, winRun);
    losses = Math.max(losses, lossRun);
  }
  return { wins, losses };
}

export function arenaPerformance(input: {
  startingBalance: number;
  equity?: number | null;
  unrealized?: number | null;
  maxDrawdownPct?: number | null;
  closed: ClosedTrade[];
}): ArenaPerformance {
  const closed = input.closed.filter((trade) => Number.isFinite(trade.netPnl) && Number.isFinite(trade.entryFee));
  const nets = closed.map(accountNet);
  const wins = nets.filter((value) => value > 0);
  const losses = nets.filter((value) => value < 0);
  const lossAbs = losses.reduce((sum, value) => sum + Math.abs(value), 0);
  const winSum = wins.reduce((sum, value) => sum + value, 0);
  const factor = profitFactorOf(winSum, lossAbs);
  const holds = closed.map(holdMs).filter((value): value is number => value != null);
  const streak = streaks(closed);
  const accountRealized = closed.length ? roundMoney(nets.reduce((sum, value) => sum + value, 0)) : null;
  return {
    startingBalance: input.startingBalance,
    equity: input.equity == null || !Number.isFinite(input.equity) ? null : input.equity,
    accountRealized,
    engineRealized: closed.length ? roundMoney(closed.reduce((sum, trade) => sum + trade.netPnl, 0)) : null,
    unrealized: input.unrealized == null || !Number.isFinite(input.unrealized) ? null : input.unrealized,
    fees: closed.length ? roundMoney(closed.reduce((sum, trade) => sum + tradeFees(trade), 0)) : null,
    funding: closed.length ? roundMoney(closed.reduce((sum, trade) => sum + trade.funding, 0)) : null,
    completed: closed.length,
    wins: wins.length,
    losses: losses.length,
    flats: nets.filter((value) => value === 0).length,
    winRate: closed.length ? wins.length / closed.length : null,
    averageWin: mean(wins),
    averageLoss: mean(losses.map((value) => Math.abs(value))),
    expectancy: closed.length ? roundMoney(nets.reduce((sum, value) => sum + value, 0) / closed.length) : null,
    profitFactor: factor.profitFactor,
    profitFactorState: factor.profitFactorState,
    maxDrawdownPct: input.maxDrawdownPct == null || !Number.isFinite(input.maxDrawdownPct) ? null : input.maxDrawdownPct,
    longestWinStreak: streak.wins,
    longestLossStreak: streak.losses,
    averageHoldMs: mean(holds),
    bySymbol: group(closed, (trade) => trade.symbol),
    bySide: group(closed, (trade) => trade.side),
    byReason: group(closed, (trade) => trade.reason),
    byDay: group(closed, (trade) => new Date(trade.closedAt).toISOString().slice(0, 10)),
  };
}

export function sideKey(side: Side): string {
  return side;
}

export function reasonKey(reason: CloseReason): string {
  return reason;
}
