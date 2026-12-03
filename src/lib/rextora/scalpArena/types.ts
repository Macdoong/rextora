export type ArenaMode = "virtual" | "live_paper";
export type ArenaGameplayMode = "free_manual" | "condition_based";
export type ArenaSyntheticScenario = "mixed" | "uptrend" | "downtrend" | "range" | "expansion" | "reversal";

/** Written only when the session/entry was explicitly classified. */
export interface ArenaPracticeContext {
  marketSource: ArenaMode;
  gameplayMode: ArenaGameplayMode;
  syntheticScenario: ArenaSyntheticScenario | null;
}
export type Side = "long" | "short";
export type Direction = "long" | "short" | "wait";
export type ConnectionState = "virtual" | "live" | "stale" | "error";
export type CloseReason =
  | "manual"
  | "take_profit"
  | "stop_loss"
  | "breakeven"
  | "trail"
  | "max_hold"
  | "close_all";

export type ExitBasis = "margin" | "price";

export type ArenaFixture =
  | "long"
  | "short"
  | "stop"
  | "take_profit"
  | "breakeven"
  | "trail"
  | "breakeven_exit"
  | "short_arm"
  | "short_be_exit"
  | "trail_arm"
  | "trail_exit"
  | "short_trail_exit"
  | "overlap";

export interface CandleBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuy: number;
}

export interface SymbolMarket {
  symbol: string;
  bid: number;
  ask: number;
  bidQty: number;
  askQty: number;
  last: number;
  candles: CandleBar[];
  fundingRate: number | null;
  markPrice: number | null;
  indexPrice: number | null;
  openInterest: number | null;
  bookValid: boolean;
  bookIssue: string | null;
  receivedAt: number;
  source: "virtual" | "binance-public" | "fixture";
  depthBidQty?: number | null;
  depthAskQty?: number | null;
  tradeBuyQty?: number | null;
  tradeSellQty?: number | null;
  previousTradeImbalance?: number | null;
  eventAgeMs?: number | null;
}

export interface Judgment {
  direction: Direction;
  experimental: true;
  validated: false;
  reasonsMet: string[];
  reasonsMissing: string[];
  pressure: number | null;
  volatility: number | null;
  costBps: number | null;
  flow: "up" | "down" | "flat" | "unknown";
  expectedMoveBps: number | null;
  blockedReason: string | null;
  score: number | null;
}

export interface WatchQuote {
  symbol: string;
  price: number | null;
  changePct: number | null;
  flow: "up" | "down" | "flat" | "unknown";
  pressure: number | null;
  volatility: number | null;
  costBps: number | null;
  connection: ConnectionState;
  readiness: "ready" | "partial" | "wait" | "blocked";
  direction: Direction;
  reasonsMet: string[];
  reasonsMissing: string[];
  updatedAt: number | null;
  experimental: true;
  validated: false;
  statusLabel: string;
  preferenceLabel: string;
  /** Existing judgment score. Not a win probability. */
  score: number | null;
  expectedMoveBps: number | null;
}

export interface Opportunity {
  id: string;
  symbol: string;
  direction: "long" | "short";
  reasonsMet: string[];
  reasonsMissing: string[];
  price: number;
  costBps: number;
  stopRiskUsdt: number;
  signaledAt: number;
  valid: boolean;
  experimental: true;
}

export interface ArenaObservation {
  direction: Direction;
  score: number | null;
  pressure: number | null;
  volatility: number | null;
  costBps: number | null;
  flow: "up" | "down" | "flat" | "unknown";
  condition: string;
}

export interface ArenaPosition {
  id: string;
  symbol: string;
  side: Side;
  entryPrice: number;
  margin: number;
  leverage: number;
  notional: number;
  entryFee: number;
  openedAt: number;
  tpPrice: number;
  slPrice: number;
  tpReturnPct: number;
  slReturnPct: number;
  tpBasis: ExitBasis;
  slBasis: ExitBasis;
  breakevenArmed: boolean;
  trailArmed: boolean;
  trailActivationArmed: boolean;
  breakevenTriggerPct: number;
  trailGapPct: number | null;
  trailActivationPct: number;
  initialSlPrice: number;
  bestPrice: number;
  maxHoldMs: number | null;
  entryReasons: string[];
  entryObservation?: ArenaObservation;
  practice?: ArenaPracticeContext;
  worstPrice?: number;
  status: "open";
}

export interface ClosedTrade {
  id: string;
  symbol: string;
  side: Side;
  entryPrice: number;
  exitPrice: number;
  margin: number;
  leverage: number;
  entryFee: number;
  exitFee: number;
  grossPnl: number;
  funding: number;
  netPnl: number;
  openedAt: number;
  closedAt: number;
  reason: CloseReason;
  entryReasons: string[];
  fillNote: string;
  experimental: true;
  notional?: number;
  entryObservation?: ArenaObservation;
  practice?: ArenaPracticeContext;
  favorableExcursionBps?: number | null;
  adverseExcursionBps?: number | null;
}

export interface RiskLimits {
  maxLossPerTradeUsdt: number;
  maxMarginUsdt: number;
  maxLeverage: number;
  maxPositions: number;
  maxExposureUsdt: number;
  dailyLossLimitUsdt: number;
  maxDrawdownPct: number;
  entriesPaused: boolean;
}

export interface FeeModel {
  rate: number;
  source: "assumed";
  label: string;
}

export interface EquityPoint {
  t: number;
  equity: number;
}

export interface ActionResult {
  ok: boolean;
  message: string;
  positionId?: string;
}

export interface ArenaSession {
  version: 1;
  id: string;
  ownerUserId: string;
  mode: ArenaMode;
  practice?: ArenaPracticeContext;
  status: "running" | "ended";
  startedAt: number;
  endedAt: number | null;
  startingBalance: number;
  cash: number;
  symbols: string[];
  selectedSymbol: string;
  orderMargin: number;
  leverage: number;
  tpReturnPct: number;
  slReturnPct: number;
  breakevenTriggerPct: number;
  trailGapPct: number | null;
  trailActivationPct: number;
  maxHoldMs: number | null;
  tpBasis: ExitBasis;
  slBasis: ExitBasis;
  fixture: ArenaFixture | null;
  protectionNote: string | null;
  lastExplanation: string | null;
  risk: RiskLimits;
  fee: FeeModel;
  positions: ArenaPosition[];
  closed: ClosedTrade[];
  skips: Array<{ opportunityId: string; at: number }>;
  skippedOpportunityIds: string[];
  opportunities: Opportunity[];
  quotes: Record<string, WatchQuote>;
  candles: Record<string, CandleBar[]>;
  markets: Record<string, SymbolMarket>;
  actionIds: string[];
  actionResults: Record<string, ActionResult>;
  /** Successful fills remain replayable after the rolling response window. */
  executedActionResults?: Record<string, ActionResult>;
  riskBreaches: number;
  peakEquity: number;
  maxDrawdownPct: number;
  lastTickMs: number;
  connectionError: string | null;
  virtualSeed: number;
  equityCurve: EquityPoint[];
  notice: string | null;
  nextPositionNumber: number;
  revision: number;
}
