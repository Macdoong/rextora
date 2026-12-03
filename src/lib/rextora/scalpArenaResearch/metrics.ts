export interface ClosedObservation {
  symbol: string;
  side: "long" | "short";
  gross: number | null;
  fees: number | null;
  net: number | null;
  holdMs: number | null;
  equityMark: number | null;
}

export interface PerformanceReport {
  decisions: number;
  eligible: number;
  trades: number;
  gross: number | null;
  fees: number | null;
  net: number | null;
  expectedNetPerTrade: number | null;
  winRate: number | null;
  averageWin: number | null;
  averageLoss: number | null;
  profitFactor: number | null;
  maxDrawdown: number | null;
  drawdownBasis: "mark-to-market" | "closed-trades" | "unavailable";
  longestLosingStreak: number | null;
  averageHoldMs: number | null;
  bySymbol: Record<string, { trades: number; net: number | null }>;
  longNet: number | null;
  shortNet: number | null;
  noteKo: string;
}

export function equityDrawdown(equity: number[]): { absolute: number | null; percent: number | null } {
  if (equity.length < 2 || equity.some((value) => !Number.isFinite(value))) {
    return { absolute: null, percent: null };
  }
  let peak = equity[0] ?? 0;
  let worstAbsolute = 0;
  let worstPercent = 0;
  for (const value of equity) {
    if (value > peak) peak = value;
    const drop = value - peak;
    if (drop < worstAbsolute) worstAbsolute = drop;
    if (peak > 0) {
      const percent = drop / peak;
      if (percent < worstPercent) worstPercent = percent;
    }
  }
  return { absolute: Math.abs(worstAbsolute), percent: Math.abs(worstPercent) };
}

export function maxDrawdown(equity: number[]): number | null {
  if (equity.length < 2 || equity.some((value) => !Number.isFinite(value))) return null;
  let peak = equity[0] ?? 0;
  let worst = 0;
  for (const value of equity) {
    if (value > peak) peak = value;
    worst = Math.min(worst, value - peak);
  }
  return Math.abs(worst);
}

export function longestLosingStreak(nets: Array<number | null>): number | null {
  if (nets.some((value) => value == null)) return null;
  let streak = 0;
  let worst = 0;
  for (const value of nets) {
    if ((value ?? 0) < 0) {
      streak += 1;
      worst = Math.max(worst, streak);
    } else streak = 0;
  }
  return worst;
}

export function summarizePerformance(input: {
  decisions: number;
  eligible: number;
  trades: ClosedObservation[];
  markEquity: number[] | null;
}): PerformanceReport {
  const trades = input.trades;
  const complete = trades.filter((trade) => trade.net != null && trade.gross != null && trade.fees != null);
  const unavailable = trades.length === 0 || complete.length !== trades.length;
  const nets = complete.map((trade) => trade.net ?? 0);
  const wins = nets.filter((value) => value > 0);
  const losses = nets.filter((value) => value < 0);
  const gross = unavailable ? null : complete.reduce((sum, trade) => sum + (trade.gross ?? 0), 0);
  const fees = unavailable ? null : complete.reduce((sum, trade) => sum + (trade.fees ?? 0), 0);
  const net = unavailable ? null : nets.reduce((sum, value) => sum + value, 0);
  const profitFactor = wins.length === 0 || losses.length === 0
    ? null
    : wins.reduce((sum, value) => sum + value, 0) / Math.abs(losses.reduce((sum, value) => sum + value, 0));
  const drawdownFromMarks = input.markEquity && input.markEquity.length > 1 ? maxDrawdown(input.markEquity) : null;
  const closedEquity = net == null ? null : nets.reduce<number[]>((points, value) => {
    points.push((points[points.length - 1] ?? 0) + value);
    return points;
  }, [0]);
  return {
    decisions: input.decisions,
    eligible: input.eligible,
    trades: trades.length,
    gross,
    fees,
    net,
    expectedNetPerTrade: net == null || trades.length === 0 ? null : net / trades.length,
    winRate: unavailable || trades.length === 0 ? null : wins.length / trades.length,
    averageWin: wins.length ? wins.reduce((sum, value) => sum + value, 0) / wins.length : null,
    averageLoss: losses.length ? losses.reduce((sum, value) => sum + value, 0) / losses.length : null,
    profitFactor,
    maxDrawdown: drawdownFromMarks ?? (closedEquity ? maxDrawdown(closedEquity) : null),
    drawdownBasis: drawdownFromMarks != null ? "mark-to-market" : closedEquity ? "closed-trades" : "unavailable",
    longestLosingStreak: unavailable ? null : longestLosingStreak(nets),
    averageHoldMs: trades.length && trades.every((trade) => trade.holdMs != null)
      ? trades.reduce((sum, trade) => sum + (trade.holdMs ?? 0), 0) / trades.length
      : null,
    bySymbol: bySymbol(trades),
    longNet: sideNet(complete, "long", unavailable),
    shortNet: sideNet(complete, "short", unavailable),
    noteKo: trades.length === 0
      ? "체결이 없습니다. 손익 비율은 0이 아니라 측정 불가로 둡니다. 짧은 표본은 수익 증거가 아닙니다."
      : "이 숫자는 짧은 연구 표본입니다. 수익이 검증됐다는 뜻이 아닙니다.",
  };
}

/** Account view when a baseline never trades. Trade ratios stay unavailable. The balance does not. */
export function idleAccountReport(startingEquity: number): {
  tradeCount: 0;
  tradingFees: 0;
  tradingPnl: 0;
  accountEquity: number;
  drawdownAbsolute: 0;
  drawdownFraction: 0;
  drawdownPercentPoints: 0;
  winRate: null;
  averageTradeReturn: null;
  profitFactor: null;
  averageHoldingMs: null;
} {
  return {
    tradeCount: 0,
    tradingFees: 0,
    tradingPnl: 0,
    accountEquity: startingEquity,
    drawdownAbsolute: 0,
    drawdownFraction: 0,
    drawdownPercentPoints: 0,
    winRate: null,
    averageTradeReturn: null,
    profitFactor: null,
    averageHoldingMs: null,
  };
}

function sideNet(trades: ClosedObservation[], side: "long" | "short", unavailable: boolean): number | null {
  const rows = trades.filter((trade) => trade.side === side);
  if (unavailable || rows.length === 0) return null;
  return rows.reduce((sum, trade) => sum + (trade.net ?? 0), 0);
}

function bySymbol(trades: ClosedObservation[]): Record<string, { trades: number; net: number | null }> {
  const grouped: Record<string, ClosedObservation[]> = {};
  for (const trade of trades) {
    grouped[trade.symbol] ??= [];
    grouped[trade.symbol]?.push(trade);
  }
  return Object.fromEntries(Object.entries(grouped).map(([symbol, rows]) => {
    const complete = rows.every((row) => row.net != null);
    return [symbol, {
      trades: rows.length,
      net: complete ? rows.reduce((sum, row) => sum + (row.net ?? 0), 0) : null,
    }];
  }));
}
