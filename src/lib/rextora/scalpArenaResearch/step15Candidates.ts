export type ExitPlan = "protection" | "fixed-60" | "fixed-300" | "fixed-900" | "protection-300" | "cost-aware-300";
export type SignalRule = "frozen" | "book" | "taker" | "accel" | "momentum" | "reversion" | "vwap-confirm" | "combo" | "trade-only-momentum" | "wait";

export interface StrategyConfig {
  id: string;
  family: string;
  signal: SignalRule;
  exit: ExitPlan;
  observationMs: null | 500;
  reasonKo: string;
  thresholds: number;
}

export const QUALIFICATION = {
  minClosedTrades: 30,
  minPositiveDates: 4,
  dateCount: 7,
  minPositiveSymbols: 3,
  symbolCount: 5,
  maxDayDrawdownUsdt: 100,
  maxAverageHoldMs: 15 * 60 * 1000,
  maxThresholds: 3,
};

const EXITS: ExitPlan[] = ["protection", "fixed-60", "fixed-300", "fixed-900", "protection-300", "cost-aware-300"];

const FAMILIES: Array<{ signal: SignalRule; family: string; reasonKo: string; thresholds: number }> = [
  { signal: "frozen", family: "A-frozen", reasonKo: "기존 다섯 특성 판단이 짧은 보유에서도 남는지 확인합니다.", thresholds: 0 },
  { signal: "book", family: "B-book", reasonKo: "상위 10단 잔량 차이가 같은 방향으로 이어지는지 확인합니다.", thresholds: 1 },
  { signal: "taker", family: "C-trade-flow", reasonKo: "이미 발생한 공격적 체결 방향이 바로 이어지는지 확인합니다.", thresholds: 1 },
  { signal: "accel", family: "D-acceleration", reasonKo: "직전 3초보다 최근 3초 체결 흐름이 커지는지 확인합니다.", thresholds: 1 },
  { signal: "momentum", family: "E-momentum", reasonKo: "직전 1분 수익률 방향이 잠시 이어지는지 확인합니다.", thresholds: 1 },
  { signal: "reversion", family: "F-reversion", reasonKo: "직전 1분 수익률의 반대 방향이 되돌아오는지 확인합니다.", thresholds: 1 },
  { signal: "vwap-confirm", family: "G-vwap", reasonKo: "평균가격 이탈과 1분 방향이 같을 때만 따라갑니다.", thresholds: 2 },
  { signal: "combo", family: "H-combo", reasonKo: "호가, 체결, 좁은 스프레드, 보이는 잔량이 함께 있을 때만 진입합니다.", thresholds: 3 },
  { signal: "trade-only-momentum", family: "I-trade-only", reasonKo: "호가 잔량을 신호에서 빼고 1분 방향만 사용합니다. 체결 가격은 호가를 씁니다.", thresholds: 1 },
];

function exitReason(exit: ExitPlan): string {
  if (exit === "protection") return "기존 익절, 손절, 본절, 추적을 그대로 둡니다.";
  if (exit === "fixed-60") return "60초 뒤에 보이는 호가로 나갑니다.";
  if (exit === "fixed-300") return "300초 뒤에 보이는 호가로 나갑니다.";
  if (exit === "fixed-900") return "900초 뒤에 보이는 호가로 나갑니다.";
  if (exit === "protection-300") return "기존 보호 규칙을 쓰되 300초가 지나면 나갑니다.";
  return "왕복 비용을 넘는 유리한 움직임이 나오거나, 기존 손절이나 300초에서 나갑니다.";
}

export function buildStrategyRegistry(): StrategyConfig[] {
  const configs: StrategyConfig[] = [];
  for (const family of FAMILIES) {
    for (const exit of EXITS) {
      configs.push({
        id: `${family.signal}:${exit}:native`,
        family: family.family,
        signal: family.signal,
        exit,
        observationMs: null,
        reasonKo: `${family.reasonKo} ${exitReason(exit)}`,
        thresholds: family.thresholds,
      });
    }
  }
  configs.push({
    id: "frozen:protection:500ms",
    family: "A-frozen-500ms",
    signal: "frozen",
    exit: "protection",
    observationMs: 500,
    reasonKo: "기존 판단을 500ms 관측 눈금의 마지막 스냅샷으로만 계산합니다. 라이브 원문 재현은 아닙니다.",
    thresholds: 0,
  });
  configs.push({
    id: "book:protection:500ms",
    family: "B-book-500ms",
    signal: "book",
    exit: "protection",
    observationMs: 500,
    reasonKo: "호가 이어가기를 500ms 눈금의 마지막 스냅샷으로만 계산합니다.",
    thresholds: 1,
  });
  configs.push({
    id: "wait",
    family: "J-wait",
    signal: "wait",
    exit: "protection",
    observationMs: null,
    reasonKo: "아무것도 사지 않는 비교 기준입니다.",
    thresholds: 0,
  });
  if (configs.length > 100) throw new Error(`전략 설정이 100개를 넘습니다: ${configs.length}`);
  const ids = new Set(configs.map((config) => config.id));
  if (ids.size !== configs.length) throw new Error("전략 식별자가 겹칩니다.");
  return configs;
}

export interface DayTrade {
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
}

export interface DayResult {
  configId: string;
  symbol: string;
  day: string;
  decisions: number;
  eligible: number;
  closedTrades: number;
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
  averageHoldMs: number | null;
  maxHoldMs: number | null;
  exitReasons: Record<string, number>;
  wins: number;
  losses: number;
  grossWin: number;
  grossLoss: number;
  trades: DayTrade[];
}

export interface AggregatedCandidate {
  config: StrategyConfig;
  startingEquity: number;
  endingEquitySum: number;
  totalAccountProfit: number;
  closedNet: number;
  openLiquidation: number;
  entryFees: number;
  exitFees: number;
  funding: number;
  fundingComplete: boolean;
  executed: number;
  eligible: number;
  expectedNetPerTrade: number | "unavailable";
  winRate: number | "unavailable";
  averageWin: number | "unavailable";
  averageLoss: number | "unavailable";
  profitFactor: number | "unavailable";
  maxMarkDrawdown: number;
  maxRealizedDrawdown: number;
  longestLosingStreak: number;
  averageHoldMs: number | "unavailable";
  maxHoldMs: number | "unavailable";
  exitReasons: Record<string, number>;
  byDate: Record<string, number>;
  bySymbol: Record<string, number>;
  byCondition: Record<string, { trades: number; net: number }>;
  positiveDates: number;
  positiveSymbols: number;
  cost: {
    baselineNet: number;
    doubleFeeNet: number | null;
    slippageNet: number | null;
    delayNet: number | null;
    combinedNet: number | null;
  };
  qualified: boolean;
  rejectReasons: string[];
}

export function aggregateCandidate(config: StrategyConfig, days: DayResult[], cost: AggregatedCandidate["cost"]): AggregatedCandidate {
  const trades = days.flatMap((day) => day.trades);
  const closedNet = days.reduce((sum, day) => sum + day.closedNet, 0);
  const openLiquidation = days.reduce((sum, day) => sum + day.openUnrealized - day.openEntryFees, 0);
  const totalAccountProfit = days.reduce((sum, day) => sum + (day.endingEquity - day.startingEquity), 0);
  const wins = trades.filter((trade) => trade.net > 0);
  const losses = trades.filter((trade) => trade.net < 0);
  const byDate: Record<string, number> = {};
  const bySymbol: Record<string, number> = {};
  const byCondition: Record<string, { trades: number; net: number }> = {};
  for (const day of days) {
    byDate[day.day] = (byDate[day.day] ?? 0) + (day.endingEquity - day.startingEquity);
    bySymbol[day.symbol] = (bySymbol[day.symbol] ?? 0) + (day.endingEquity - day.startingEquity);
  }
  for (const trade of trades) {
    const row = byCondition[trade.condition] ?? { trades: 0, net: 0 };
    row.trades += 1;
    row.net += trade.net;
    byCondition[trade.condition] = row;
  }
  const positiveDates = Object.values(byDate).filter((value) => value > 0).length;
  const positiveSymbols = Object.values(bySymbol).filter((value) => value > 0).length;
  const exitReasons: Record<string, number> = {};
  for (const day of days) {
    for (const [reason, count] of Object.entries(day.exitReasons)) exitReasons[reason] = (exitReasons[reason] ?? 0) + count;
  }
  const averageHold = trades.length ? trades.reduce((sum, trade) => sum + trade.holdMs, 0) / trades.length : null;
  const maxHold = trades.length ? Math.max(...trades.map((trade) => trade.holdMs)) : null;
  const reject: string[] = [];
  if (config.signal === "wait") reject.push("대기는 비교 기준이라 후보가 아닙니다.");
  if (!days.every((day) => day.fundingComplete)) reject.push("펀딩 입력이 없는 날이 있어 성적이 완전하지 않습니다.");
  if (!(totalAccountProfit > 0)) reject.push("개발 구간 계좌 손익이 양수가 아닙니다.");
  if (trades.length < QUALIFICATION.minClosedTrades) reject.push("청산된 거래가 30건보다 적습니다.");
  if (positiveDates < QUALIFICATION.minPositiveDates) reject.push("양수인 날짜가 4일보다 적습니다.");
  if (positiveSymbols < QUALIFICATION.minPositiveSymbols) reject.push("양수인 종목이 3개보다 적습니다.");
  if (days.some((day) => day.maxMarkDrawdown > QUALIFICATION.maxDayDrawdownUsdt)) reject.push("하루 평가 낙폭이 100 USDT를 넘습니다.");
  if (averageHold == null || averageHold > QUALIFICATION.maxAverageHoldMs) reject.push("평균 보유가 15분을 넘거나 계산할 수 없습니다.");
  if (config.thresholds > QUALIFICATION.maxThresholds) reject.push("숫자 기준이 3개를 넘습니다.");
  if (!(cost.combinedNet != null && cost.combinedNet > 0)) reject.push("수수료 두 배, 2bp, 0.5초를 함께 두면 계좌 손익이 양수가 아닙니다.");
  const winSum = wins.reduce((sum, trade) => sum + trade.net, 0);
  const lossSum = losses.reduce((sum, trade) => sum + trade.net, 0);
  return {
    config,
    startingEquity: 10_000,
    endingEquitySum: days.reduce((sum, day) => sum + day.endingEquity, 0),
    totalAccountProfit,
    closedNet,
    openLiquidation,
    entryFees: days.reduce((sum, day) => sum + day.entryFees, 0),
    exitFees: days.reduce((sum, day) => sum + day.exitFees, 0),
    funding: days.reduce((sum, day) => sum + day.funding, 0),
    fundingComplete: days.every((day) => day.fundingComplete),
    executed: trades.length,
    eligible: days.reduce((sum, day) => sum + day.eligible, 0),
    expectedNetPerTrade: trades.length ? totalAccountProfit / trades.length : "unavailable",
    winRate: trades.length ? wins.length / trades.length : "unavailable",
    averageWin: wins.length ? winSum / wins.length : "unavailable",
    averageLoss: losses.length ? lossSum / losses.length : "unavailable",
    profitFactor: wins.length && losses.length ? winSum / Math.abs(lossSum) : "unavailable",
    maxMarkDrawdown: days.reduce((max, day) => Math.max(max, day.maxMarkDrawdown), 0),
    maxRealizedDrawdown: days.reduce((max, day) => Math.max(max, day.maxRealizedDrawdown), 0),
    longestLosingStreak: days.reduce((max, day) => Math.max(max, day.longestLosingStreak), 0),
    averageHoldMs: averageHold ?? "unavailable",
    maxHoldMs: maxHold ?? "unavailable",
    exitReasons,
    byDate,
    bySymbol,
    byCondition,
    positiveDates,
    positiveSymbols,
    cost,
    qualified: reject.length === 0,
    rejectReasons: reject,
  };
}
