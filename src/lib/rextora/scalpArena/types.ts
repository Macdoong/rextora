import type { ArenaSavedStrategy } from "./savedStrategy";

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
  | "liquidation"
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
  /** Set by the deterministic scenario generator; never inferred from a posted price. */
  syntheticGeneration?: string;
  symbol: string;
  bid: number;
  ask: number;
  bidQty: number;
  askQty: number;
  last: number;
  candles: CandleBar[];
  fundingRate: number | null;
  markPrice: number | null;
  /** Binance mark-price event timestamp; absent when source cannot prove it. */
  markPriceAt?: number | null;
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
  /** Observed depth snapshot only; absent levels are never inferred or extrapolated. */
  bookDepth?: {
    bids: Array<[number, number]>;
    asks: Array<[number, number]>;
    receivedAt: number;
    eventAt: number;
    updateId?: number;
  };
  fundingHistoryAvailable?: boolean;
  fundingHistoryFetchedAt?: number | null;
  fundingHistoryOldestAt?: number | null;
  fundingSettlements?: Array<{ symbol: string; fundingTime: number; fundingRate: number; markPrice: number; rateType?: string }>;
}

export interface ArenaPaperFundingEvent {
  id: string;
  positionId: string;
  symbol: string;
  side: Side;
  fundingTime: number;
  fundingRate: number;
  markPrice: number;
  quantity: number;
  amount: number;
  source: "binance-settled-funding-history";
}

export type ArenaPaperOrderLifecycle = "REQUESTED" | "PENDING" | "PARTIALLY_FILLED" | "FILLED" | "CANCELED" | "REJECTED";

export interface ArenaPaperOrder {
  id: string;
  action: "entry" | "exit";
  symbol: string;
  side: "BUY" | "SELL";
  status: ArenaPaperOrderLifecycle;
  transitions: Array<{ status: ArenaPaperOrderLifecycle; at: number }>;
  requestedAt: number;
  /** Modeled execution timestamp; null only for legacy/unconfigured records. */
  modeledExecutionAt?: number | null;
  executedAt: number | null;
  /** Null means latency has not been modeled; this must not be presented as measured latency. */
  modeledLatencyMs: number | null;
  latencyAssumption: "unconfigured" | "same-snapshot" | "observed-book-at-modeled-execution-time";
  requestedQuantity: number;
  executedQuantity: number;
  remainingQuantity: number;
  fills: Array<{ price: number; quantity: number; notional: number }>;
  averagePrice: number | null;
  referenceBid: number;
  referenceAsk: number;
  referenceMidpoint: number;
  spreadCost: number | null;
  depthSlippage: number | null;
  /** Attribution only; already reflected in the execution price and never deducted a second time. */
  latencyPriceMovementCost: number | null;
  marketSnapshotAt: number;
  availableLiquidity: number;
  reason: string | null;
}

export interface ArenaPaperMarketObservation {
  symbol: string;
  bid: number;
  ask: number;
  bidQty: number;
  askQty: number;
  receivedAt: number;
  source: "binance-public";
  bookValid: boolean;
  bookIssue: string | null;
  bookDepth?: NonNullable<SymbolMarket["bookDepth"]>;
}

export interface ArenaPendingPaperOrder {
  id: string;
  actionId: string;
  action: "entry" | "exit";
  symbol: string;
  orderSide: "buy" | "sell";
  requestedAt: number;
  modeledExecutionAt: number;
  modeledLatencyMs: number;
  requestMidpoint: number;
  requestedQuantity: number;
  maxMarketAgeMs: number;
  positionId: string | null;
  positionSide: Side | null;
  closeReason: CloseReason | null;
  fillNote: string;
  /** Snapshotted entry settings ensure later setting edits do not rewrite a submitted request. */
  entrySettings: null | {
    orderMargin: number;
    leverage: number;
    tpReturnPct: number;
    slReturnPct: number;
    tpBasis: ExitBasis;
    slBasis: ExitBasis;
    breakevenTriggerPct: number;
    trailGapPct: number | null;
    trailActivationPct: number;
    maxHoldMs: number | null;
    judgment: Judgment;
    entryReasons: string[];
    entryObservation?: ArenaObservation;
    practice?: ArenaPracticeContext;
  };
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
  quantity?: number;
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
  entryExecution?: ArenaPaperOrder;
  partialCloseCount?: number;
  fundingAccrued?: number;
  appliedFundingSettlementIds?: string[];
  fundingHistoryIncomplete?: boolean;
  worstPrice?: number;
  status: "open";
  savedStrategy?: { id: string; paramsHash: string; version: string | null; strategyHash: string | null; candleTime: number };
  savedTrailingDistance?: number;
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
  quantity?: number;
  entryExecution?: ArenaPaperOrder;
  exitExecution?: ArenaPaperOrder;
  entryObservation?: ArenaObservation;
  practice?: ArenaPracticeContext;
  favorableExcursionBps?: number | null;
  adverseExcursionBps?: number | null;
  savedStrategy?: ArenaPosition["savedStrategy"];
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
  source: "assumed" | "exchange-current-assumption";
  label: string;
  observedAt?: number;
  symbol?: string;
  /** Simulated BNB payment eligibility snapshot; never charges the real account. */
  bnbDiscount?: {
    status: "eligible" | "disabled" | "insufficient-balance" | "unavailable";
    discountRate: number;
    initialBalance: number | null;
    remainingBalance: number | null;
    bnbUsdtPrice: number | null;
    observedAt: number | null;
  };
}

export interface ArenaPaperLeverageBracket {
  bracket: number;
  notionalFloor: number;
  notionalCap: number;
  maintMarginRatio: number;
  cum: number;
}

export interface EquityPoint {
  t: number;
  equity: number;
}

export interface ActionResult {
  ok: boolean;
  message: string;
  positionId?: string;
  pending?: boolean;
}

export interface ArenaSession {
  version: 1;
  id: string;
  ownerUserId: string;
  mode: ArenaMode;
  /** Immutable opt-in snapshot; absent for all existing Arena sessions. */
  savedStrategy?: ArenaSavedStrategy;
  /** Only new, explicitly authorized virtual saved-strategy sessions use public prices. */
  virtualMarketSource?: "binance-public";
  savedLastEntryCandleTime?: number;
  /** New sessions use the 200ms deterministic synthetic event path; absent means legacy v1. */
  syntheticMarketVersion?: 1 | 2;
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
  /** Optional additive ledger; older persisted sessions hydrate to an empty list. */
  paperOrders?: ArenaPaperOrder[];
  pendingPaperOrders?: ArenaPendingPaperOrder[];
  paperMarketHistory?: Record<string, ArenaPaperMarketObservation[]>;
  /** User-configured latency assumption in milliseconds; 0 preserves immediate execution. */
  paperExecutionLatencyMs?: number;
  /** A session end requested while delayed close-only Paper orders are pending. */
  endingRequestedAt?: number | null;
  /** Present on newly created Binance-public Paper sessions; old sessions retain legacy funding semantics. */
  paperExecutionVersion?: 2;
  /** Only new sessions opt into the isolated per-position estimate; legacy records are not reinterpreted. */
  paperLiquidationVersion?: 1;
  paperLeverageBrackets?: Record<string, { observedAt: number; notionalCoefficient?: number; brackets: ArenaPaperLeverageBracket[] }>;
  paperFundingEvents?: ArenaPaperFundingEvent[];
  fundingDataWarning?: string | null;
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
