import { randomUUID } from "node:crypto";
import {
  ARENA_ASSUMED_TAKER_FEE,
  ARENA_DEFAULT_SYMBOLS,
  ARENA_FEE_LABEL,
  ARENA_MAX_WATCH,
  ARENA_MIN_WATCH,
  ARENA_STALE_MS,
} from "./constants";
import { defaultArenaTradeConfiguration, validateArenaTradeConfiguration, type ArenaTradeConfiguration } from "./arenaSettings";
import { buildFixtureMarkets } from "./fixtures";
import { excursionBps, observationFromJudgment } from "./journal";
import { judgeSymbol } from "./judgment";
import { isManualPractice } from "./practice";
import {
  entryFill,
  exitFill,
  fundingCost,
  marginReturnPct,
  priceForMarginReturn,
  priceForPriceMove,
  pricePnl,
  paperTradeFee,
  roundMoney,
  settledFundingAmount,
  tradeFee,
} from "./money";
import type {
  ActionResult,
  ArenaPaperOrder,
  ArenaPaperMarketObservation,
  ArenaPendingPaperOrder,
  ArenaPosition,
  ArenaPracticeContext,
  ArenaSession,
  ExitBasis,
  ClosedTrade,
  CloseReason,
  EquityPoint,
  Opportunity,
  RiskLimits,
  Side,
  SymbolMarket,
  WatchQuote,
} from "./types";
import { estimatePaperIsolatedLiquidation, executePaperMarketOrder, type PaperExecutionResult, type PaperLiquidationEstimate } from "./paperExecution";
import { arenaSyntheticGeneration, buildScenarioMarkets, buildVirtualMarkets } from "./virtualMarket";
import { evaluateArenaSavedStrategy, savedArenaStrategyEnabled, validArenaSavedBinding, validArenaSavedExecution, validProductionVirtualBinding, type ArenaSavedStrategy } from "./savedStrategy";
import { updateTrailingStop } from "../risk/safeV44RiskEngine";

function quoteFrom(market: SymbolMarket | undefined, now: number, feeRate: number): WatchQuote {
  if (!market) {
    return {
      symbol: "",
      price: null,
      changePct: null,
      flow: "unknown",
      pressure: null,
      volatility: null,
      costBps: null,
      connection: "error",
      readiness: "blocked",
      direction: "wait",
      reasonsMet: [],
      reasonsMissing: ["시세가 없습니다."],
      updatedAt: null,
      experimental: true,
      validated: false,
      statusLabel: "데이터 연결 끊김",
      preferenceLabel: "방향 우세 없음",
      score: null,
      expectedMoveBps: null,
    };
  }
  const judgment = judgeSymbol(market, now, feeRate);
  const first = market.candles[0]?.close ?? 0;
  const changePct = first > 0 ? ((market.last - first) / first) * 100 : null;
  const stale = now - market.receivedAt > ARENA_STALE_MS;
  const connection = market.source === "binance-public"
    ? stale || !market.bookValid
      ? "stale"
      : "live"
    : "virtual";
  const readiness = judgment.blockedReason
    ? "blocked"
    : judgment.direction === "wait"
      ? judgment.reasonsMissing.length > 2 ? "partial" : "wait"
      : "ready";
  const disconnected = connection === "stale" || Boolean(judgment.blockedReason);
  const statusLabel = disconnected
    ? "데이터 연결 끊김"
    : readiness === "ready" && judgment.direction === "long"
      ? "롱 조건 충족"
      : readiness === "ready" && judgment.direction === "short"
        ? "숏 조건 충족"
      : judgment.reasonsMissing.length > 0
        ? "조건 부족"
        : "관망 권장";
  const preferenceLabel = disconnected || judgment.score == null
    ? "방향 우세 없음"
    : judgment.score >= 0.15
      ? "상승 방향 우세"
      : judgment.score <= -0.15
        ? "하락 방향 우세"
        : "관망 권장";
  return {
    symbol: market.symbol,
    price: market.last,
    changePct,
    flow: judgment.flow,
    pressure: judgment.pressure,
    volatility: judgment.volatility,
    costBps: judgment.costBps,
    connection,
    readiness,
    direction: judgment.direction,
    reasonsMet: judgment.reasonsMet,
    reasonsMissing: judgment.reasonsMissing,
    updatedAt: market.receivedAt,
    experimental: true,
    validated: false,
    statusLabel,
    preferenceLabel,
    score: judgment.score,
    expectedMoveBps: judgment.expectedMoveBps,
  };
}

function targetPrice(entry: number, side: Side, leverage: number, percent: number, basis: ExitBasis, sign: 1 | -1): number {
  return basis === "price"
    ? priceForPriceMove(entry, side, sign * percent)
    : priceForMarginReturn(entry, side, leverage, sign * percent);
}

function equityOf(session: ArenaSession, now: number): number {
  const open = session.positions.reduce((sum, position) => {
    const market = session.markets[position.symbol];
    if (!market || incompatibleMarket(session, market)) return sum + position.margin;
    const mark = exitFill(position.side, market.bid, market.ask);
    const gross = pricePnl(position.side, position.entryPrice, mark, position.notional);
    const exitFee = tradeFee(position.notional, session.fee.rate);
    const funding = session.paperExecutionVersion === 2 ? 0 : fundingCost(
      position.side, position.notional, market.fundingRate, Math.max(0, now - position.openedAt),
    );
    return sum + position.margin + gross - exitFee - funding;
  }, 0);
  return roundMoney(session.cash + open);
}

function rememberEquity(session: ArenaSession, now: number): void {
  const equity = equityOf(session, now);
  if (equity > session.peakEquity) session.peakEquity = equity;
  const dd = session.peakEquity > 0 ? ((session.peakEquity - equity) / session.peakEquity) * 100 : 0;
  if (dd > session.maxDrawdownPct) session.maxDrawdownPct = dd;
  const last = session.equityCurve[session.equityCurve.length - 1];
  if (!last || now - last.t >= 1000) {
    session.equityCurve.push({ t: now, equity });
    if (session.equityCurve.length > 360) session.equityCurve.shift();
  }
}

function sanitizeSymbols(symbols: string[]): string[] {
  const unique: string[] = [];
  for (const raw of symbols) {
    const symbol = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (symbol.length < 6 || symbol.length > 20 || unique.includes(symbol)) continue;
    unique.push(symbol);
    if (unique.length >= ARENA_MAX_WATCH) break;
  }
  return unique.length >= ARENA_MIN_WATCH ? unique : [...ARENA_DEFAULT_SYMBOLS];
}

export function createArenaSession(input: {
  ownerUserId: string;
  mode: ArenaSession["mode"];
  now: number;
  symbols?: string[];
  practice?: ArenaPracticeContext;
  paperFeeAssumption?: ArenaSession["fee"];
  configuration?: ArenaTradeConfiguration;
  savedStrategy?: ArenaSavedStrategy;
  productionVirtual?: boolean;
}): ArenaSession {
  if (input.productionVirtual && !validProductionVirtualBinding({ ...input, virtualMarketSource: "binance-public", fixture: null })) {
    throw new Error("운영 가상 전략의 소유권과 실행 범위를 확인할 수 없습니다.");
  }
  if (!input.productionVirtual && input.savedStrategy && (input.mode !== "virtual" || !savedArenaStrategyEnabled()
    || !validArenaSavedBinding(input.savedStrategy)
    || !input.ownerUserId.startsWith(`${input.savedStrategy.ownerUserId}__`))) {
    throw new Error("격리 가상 세션의 저장 전략 바인딩을 확인할 수 없습니다.");
  }
  const configuration = input.configuration ?? defaultArenaTradeConfiguration();
  const configurationIssues = validateArenaTradeConfiguration(configuration, input.mode);
  if (configurationIssues.length) throw new Error(`ARENA_SESSION_CONFIGURATION_INVALID: ${configurationIssues.join(" ")}`);
  const symbols = sanitizeSymbols(input.symbols ?? [...ARENA_DEFAULT_SYMBOLS]);
  const startingBalance = configuration.startingBalance;
  return {
    version: 1,
    id: `arena_${input.mode}_${input.now.toString(36)}${input.productionVirtual ? `_${randomUUID()}` : ""}`,
    ownerUserId: input.ownerUserId,
    mode: input.mode,
    ...(input.savedStrategy ? { savedStrategy: structuredClone(input.savedStrategy) } : {}),
    ...(input.productionVirtual ? { virtualMarketSource: "binance-public" as const }
      : input.mode === "virtual" ? { syntheticMarketVersion: 2 as const } : {}),
    ...(input.mode === "live_paper" ? { paperExecutionVersion: 2 as const, paperLiquidationVersion: 1 as const, paperLeverageBrackets: {}, paperFundingEvents: [], fundingDataWarning: null, paperExecutionLatencyMs: configuration.paperExecutionLatencyMs, pendingPaperOrders: [], paperMarketHistory: {} } : {}),
    ...(input.practice ? { practice: { ...input.practice } } : {}),
    status: "running",
    startedAt: input.now,
    endedAt: null,
    startingBalance,
    cash: startingBalance,
    symbols,
    selectedSymbol: symbols[0] ?? "BTCUSDT",
    orderMargin: configuration.orderMargin,
    leverage: configuration.leverage,
    tpReturnPct: configuration.tpReturnPct,
    slReturnPct: configuration.slReturnPct,
    breakevenTriggerPct: configuration.breakevenTriggerPct,
    trailGapPct: configuration.trailGapPct,
    trailActivationPct: configuration.trailActivationPct,
    maxHoldMs: configuration.maxHoldMs,
    tpBasis: configuration.tpBasis,
    slBasis: configuration.slBasis,
    fixture: null,
    protectionNote: null,
    lastExplanation: null,
    risk: { ...configuration.risk },
    fee: input.mode === "live_paper" && input.paperFeeAssumption ? structuredClone(input.paperFeeAssumption) : {
      rate: ARENA_ASSUMED_TAKER_FEE,
      source: "assumed",
      label: ARENA_FEE_LABEL,
      bnbDiscount: { status: "unavailable", discountRate: 0.1, initialBalance: null, remainingBalance: null, bnbUsdtPrice: null, observedAt: null },
    },
    positions: [],
    closed: [],
    paperOrders: [],
    skips: [],
    skippedOpportunityIds: [],
    opportunities: [],
    quotes: {},
    candles: {},
    markets: {},
    actionIds: [],
    actionResults: {},
    riskBreaches: 0,
    peakEquity: startingBalance,
    maxDrawdownPct: 0,
    lastTickMs: 0,
    connectionError: null,
    virtualSeed: input.now % 1_000_000,
    equityCurve: [{ t: input.now, equity: startingBalance }],
    revision: 0,
    notice: input.productionVirtual ? "Binance 공개 시세와 가상 자금만 사용합니다. 거래소 주문은 전송하지 않습니다." : input.mode === "virtual"
      ? "가상 시장입니다. 가격은 연습용이며 거래소 시세가 아닙니다. 정해진 매매 기회는 없습니다."
      : "실시간 시세의 모의매매입니다. 주문은 거래소로 나가지 않습니다.",
    nextPositionNumber: 1,
  };
}

function applyMarkets(session: ArenaSession, markets: SymbolMarket[], now: number): void {
  session.markets = {};
  for (const market of markets) {
    if (!session.symbols.includes(market.symbol)) continue;
    session.markets[market.symbol] = market;
    session.candles[market.symbol] = market.candles.slice(-180);
    session.quotes[market.symbol] = quoteFrom(market, now, session.fee.rate);
    if (session.mode === "live_paper" && market.source === "binance-public") {
      session.paperMarketHistory ??= {};
      const history = session.paperMarketHistory[market.symbol] ??= [];
      const observation: ArenaPaperMarketObservation = {
        symbol: market.symbol,
        bid: market.bid,
        ask: market.ask,
        bidQty: market.bidQty,
        askQty: market.askQty,
        receivedAt: market.bookDepth?.receivedAt ?? market.receivedAt,
        source: "binance-public",
        bookValid: market.bookValid,
        bookIssue: market.bookIssue,
        ...(market.bookDepth ? { bookDepth: structuredClone(market.bookDepth) } : {}),
      };
      const previous = history[history.length - 1];
      if (!previous || previous.receivedAt !== observation.receivedAt || previous.bookDepth?.updateId !== observation.bookDepth?.updateId) {
        history.push(observation);
        if (history.length > 256) history.splice(0, history.length - 256);
      }
    }
  }
  for (const symbol of session.symbols) {
    if (!session.markets[symbol]) {
      session.quotes[symbol] = {
        ...quoteFrom(undefined, now, session.fee.rate),
        symbol,
        connection: "error",
        reasonsMissing: ["이 종목의 시세를 받지 못했습니다."],
        statusLabel: "데이터 연결 끊김",
        preferenceLabel: "방향 우세 없음",
      };
    }
  }
  session.opportunities = session.symbols.flatMap((symbol) => {
    const market = session.markets[symbol];
    const quote = session.quotes[symbol];
    if (!market || !quote || quote.direction === "wait" || quote.readiness !== "ready") return [];
    const id = `${symbol}:${quote.direction}:${market.candles[market.candles.length - 1]?.time ?? 0}`;
    if (session.skippedOpportunityIds.includes(id)) return [];
    const stopRisk = estimatedStopRisk(session, quote.direction, market);
    return [{
      id,
      symbol,
      direction: quote.direction,
      reasonsMet: quote.reasonsMet,
      reasonsMissing: quote.reasonsMissing,
      price: market.last,
      costBps: quote.costBps ?? 0,
      stopRiskUsdt: stopRisk,
      signaledAt: market.receivedAt,
      valid: true,
      experimental: true as const,
    }];
  });
}

function estimatedStopRisk(session: ArenaSession, side: Side, market: SymbolMarket): number {
  const entry = entryFill(side, market.bid, market.ask);
  const sl = priceForMarginReturn(entry, side, session.leverage, -session.slReturnPct);
  const notional = session.orderMargin * session.leverage;
  const gross = pricePnl(side, entry, sl, notional);
  return roundMoney(Math.abs(Math.min(0, gross)) + tradeFee(notional, session.fee.rate) * 2);
}

function paperOrderRecord(input: {
  action: "entry" | "exit";
  id: string;
  side: Side;
  symbol: string;
  result: PaperExecutionResult;
  now: number;
}): ArenaPaperOrder {
  const { action, id, side, symbol, result, now } = input;
  const transitions: ArenaPaperOrder["transitions"] = [
    { status: "REQUESTED", at: now },
    { status: "PENDING", at: now },
  ];
  if (result.status === "FILLED") transitions.push({ status: "FILLED", at: now });
  else if (result.status === "PARTIALLY_FILLED") {
    transitions.push({ status: "PARTIALLY_FILLED", at: now });
    transitions.push({ status: "CANCELED", at: now });
  } else transitions.push({ status: "REJECTED", at: now });
  return {
    id,
    action,
    symbol,
    side: side === "long" ? "BUY" : "SELL",
    status: transitions[transitions.length - 1]?.status ?? "REJECTED",
    transitions,
    requestedAt: now,
    modeledExecutionAt: result.modeledLatencyMs == null ? null : now,
    executedAt: result.executedQuantity > 0 ? now : null,
    modeledLatencyMs: result.modeledLatencyMs,
    latencyAssumption: result.latencyAssumption,
    requestedQuantity: result.requestedQuantity,
    executedQuantity: result.executedQuantity,
    remainingQuantity: result.remainingQuantity,
    fills: result.fills,
    averagePrice: result.averagePrice,
    referenceBid: result.referenceBid,
    referenceAsk: result.referenceAsk,
    referenceMidpoint: result.referenceMidpoint,
    spreadCost: result.spreadCost,
    depthSlippage: result.depthSlippage,
    latencyPriceMovementCost: result.latencyPriceMovementCost,
    marketSnapshotAt: result.snapshotAt,
    availableLiquidity: result.availableLiquidity,
    reason: result.reason,
  };
}

function appendPaperOrder(session: ArenaSession, order: ArenaPaperOrder): void {
  session.paperOrders ??= [];
  session.paperOrders.push(order);
}

function settlePaperFunding(session: ArenaSession, now: number): void {
  if (session.mode !== "live_paper" || session.paperExecutionVersion !== 2 || session.positions.length === 0) return;
  session.paperFundingEvents ??= [];
  const warnings: string[] = [];
  for (const position of session.positions) {
    const market = session.markets[position.symbol];
    if (!market || incompatibleMarket(session, market)) {
      warnings.push(`${position.symbol}: Binance 정산 데이터를 사용할 수 없음`);
      continue;
    }
    if (market.fundingHistoryAvailable !== true || market.fundingHistoryFetchedAt == null
      || now - market.fundingHistoryFetchedAt > 120_000) {
      warnings.push(`${position.symbol}: 정산 이력 조회 불가 · 금액 미추정`);
      continue;
    }
    if (market.fundingHistoryOldestAt != null && position.openedAt < market.fundingHistoryOldestAt) {
      position.fundingHistoryIncomplete = true;
      warnings.push(`${position.symbol}: 보유 시작 시각이 제공된 정산 이력보다 오래됨 · 과거 누락 가능`);
    }
    if (!market.fundingSettlements?.length) {
      warnings.push(`${position.symbol}: 확정 정산 내역이 없음 · 펀딩비 미추정`);
    }
    position.appliedFundingSettlementIds ??= [];
    for (const event of market.fundingSettlements ?? []) {
      if (event.symbol !== position.symbol || event.fundingTime < position.openedAt || event.fundingTime > now) continue;
      const id = `${position.id}:${event.symbol}:${event.fundingTime}`;
      if (position.appliedFundingSettlementIds.includes(id)) continue;
      const quantity = position.quantity ?? (position.entryPrice > 0 ? position.notional / position.entryPrice : 0);
      const amount = settledFundingAmount(position.side, quantity, event.markPrice, event.fundingRate);
      if (amount == null) {
        warnings.push(`${position.symbol}: 정산 응답 필드가 유효하지 않음 · 금액 미추정`);
        continue;
      }
      const ledgerEvent = {
        id,
        positionId: position.id,
        symbol: position.symbol,
        side: position.side,
        fundingTime: event.fundingTime,
        fundingRate: event.fundingRate,
        markPrice: event.markPrice,
        quantity,
        amount,
        source: "binance-settled-funding-history" as const,
      };
      session.cash = roundMoney(session.cash - amount);
      position.fundingAccrued = roundMoney((position.fundingAccrued ?? 0) + amount);
      position.appliedFundingSettlementIds.push(id);
      session.paperFundingEvents.push(ledgerEvent);
    }
  }
  session.fundingDataWarning = warnings.length ? [...new Set(warnings)].join(" · ") : null;
}

function rejectPaperOrder(order: ArenaPaperOrder, reason: string): ArenaPaperOrder {
  return {
    ...order,
    status: "REJECTED",
    transitions: [
      { status: "REQUESTED", at: order.requestedAt },
      { status: "PENDING", at: order.requestedAt },
      { status: "REJECTED", at: order.requestedAt },
    ],
    executedAt: null,
    executedQuantity: 0,
    remainingQuantity: order.requestedQuantity,
    fills: [],
    averagePrice: null,
    spreadCost: null,
    depthSlippage: null,
    latencyPriceMovementCost: null,
    reason,
  };
}

function pendingPaperOrderRecord(input: {
  order: ArenaPendingPaperOrder;
  market: SymbolMarket;
}): ArenaPaperOrder {
  const { order, market } = input;
  const midpoint = (market.bid + market.ask) / 2;
  return {
    id: order.id,
    action: order.action,
    symbol: order.symbol,
    side: order.orderSide === "buy" ? "BUY" : "SELL",
    status: "PENDING",
    transitions: [{ status: "REQUESTED", at: order.requestedAt }, { status: "PENDING", at: order.requestedAt }],
    requestedAt: order.requestedAt,
    modeledExecutionAt: order.modeledExecutionAt,
    executedAt: null,
    modeledLatencyMs: order.modeledLatencyMs,
    latencyAssumption: "observed-book-at-modeled-execution-time",
    requestedQuantity: order.requestedQuantity,
    executedQuantity: 0,
    remainingQuantity: order.requestedQuantity,
    fills: [],
    averagePrice: null,
    referenceBid: market.bid,
    referenceAsk: market.ask,
    referenceMidpoint: midpoint,
    spreadCost: null,
    depthSlippage: null,
    latencyPriceMovementCost: null,
    marketSnapshotAt: market.bookDepth?.receivedAt ?? market.receivedAt,
    availableLiquidity: 0,
    reason: "시뮬레이션 지연 가정에 따라 modeled execution 시각의 과거 Binance 공개 호가를 기다립니다.",
  };
}

function replacePaperOrder(session: ArenaSession, order: ArenaPaperOrder): void {
  session.paperOrders ??= [];
  const index = session.paperOrders.findIndex((item) => item.id === order.id);
  if (index >= 0) session.paperOrders[index] = order;
  else session.paperOrders.push(order);
}

function paperMarketFromObservation(session: ArenaSession, observation: ArenaPaperMarketObservation): SymbolMarket | null {
  const current = session.markets[observation.symbol];
  if (!current || current.source !== "binance-public" || observation.source !== "binance-public") return null;
  return {
    ...current,
    bid: observation.bid,
    ask: observation.ask,
    bidQty: observation.bidQty,
    askQty: observation.askQty,
    receivedAt: observation.receivedAt,
    bookValid: observation.bookValid,
    bookIssue: observation.bookIssue,
    bookDepth: observation.bookDepth ? structuredClone(observation.bookDepth) : undefined,
    source: "binance-public",
  };
}

function cancelPendingPaperOrderRecord(session: ArenaSession, order: ArenaPendingPaperOrder, now: number, reason: string): void {
  const existing = session.paperOrders?.find((item) => item.id === order.id);
  if (existing) {
    existing.status = "CANCELED";
    existing.transitions = [...existing.transitions, { status: "CANCELED", at: now }];
    existing.reason = reason;
  }
  session.pendingPaperOrders = (session.pendingPaperOrders ?? []).filter((item) => item.id !== order.id);
  session.actionResults[order.actionId] = { ok: false, pending: false, message: reason };
  if (order.action === "exit" && session.endingRequestedAt != null) {
    session.endingRequestedAt = null;
    session.protectionNote = "세션 종료용 대기 청산이 취소되었고 포지션은 열린 상태입니다. 포지션을 확인한 뒤 안전하게 다시 종료하세요.";
  }
}

function processPendingPaperOrders(session: ArenaSession, now: number): void {
  if (session.mode !== "live_paper" || !session.pendingPaperOrders?.length) return;
  for (const order of [...session.pendingPaperOrders]) {
    if (now < order.modeledExecutionAt) continue;
    const history = session.paperMarketHistory?.[order.symbol] ?? [];
    const observation = [...history].reverse().find((item) => item.receivedAt <= order.modeledExecutionAt);
    if (!observation || order.modeledExecutionAt - observation.receivedAt > order.maxMarketAgeMs || !observation.bookValid) {
      if (now - order.modeledExecutionAt > order.maxMarketAgeMs) {
        cancelPendingPaperOrderRecord(session, order, now, "모델 체결 시각에 사용할 수 있는 신선한 Binance 공개 호가 이력이 없어 주문을 취소했습니다. 미래 시세나 합성 시세를 사용하지 않았습니다.");
      }
      continue;
    }
    const market = paperMarketFromObservation(session, observation);
    if (!market || market.source !== "binance-public") {
      cancelPendingPaperOrderRecord(session, order, now, "모델 체결 시점의 Binance 공개 호가를 확인할 수 없어 주문을 취소했습니다.");
      continue;
    }
    const result = executePaperMarketOrder({
      market,
      side: order.orderSide,
      requestedQuantity: order.requestedQuantity,
      now: order.modeledExecutionAt,
      maxAgeMs: order.maxMarketAgeMs,
      modeledLatencyMs: order.modeledLatencyMs,
      requestMidpoint: order.requestMidpoint,
    });
    const exposureSide: Side = order.orderSide === "buy" ? "long" : "short";
    const recordedOrder = paperOrderRecord({ action: order.action, id: order.id, side: exposureSide, symbol: order.symbol, result, now: order.modeledExecutionAt });
    recordedOrder.requestedAt = order.requestedAt;
    recordedOrder.transitions = [
      { status: "REQUESTED", at: order.requestedAt },
      { status: "PENDING", at: order.requestedAt },
      ...recordedOrder.transitions.slice(2),
    ];
    replacePaperOrder(session, recordedOrder);
    if (result.executedQuantity <= 0 || result.averagePrice == null) {
      session.pendingPaperOrders = session.pendingPaperOrders.filter((item) => item.id !== order.id);
      session.actionResults[order.actionId] = { ok: false, message: result.reason ?? "모델 체결 시각에 관측된 호가 잔량이 없어 체결하지 않았습니다." };
      continue;
    }
    if (order.action === "exit") {
      const position = session.positions.find((item) => item.id === order.positionId);
      if (!position) {
        recordedOrder.status = "REJECTED";
        recordedOrder.executedAt = null;
        recordedOrder.executedQuantity = 0;
        recordedOrder.remainingQuantity = order.requestedQuantity;
        recordedOrder.fills = [];
        recordedOrder.averagePrice = null;
        recordedOrder.latencyPriceMovementCost = null;
        recordedOrder.transitions = [...recordedOrder.transitions.slice(0, 2), { status: "REJECTED", at: now }];
        recordedOrder.reason = "대기 중 청산 대상 포지션이 더 이상 존재하지 않아 체결을 기록하지 않았습니다.";
        session.actionResults[order.actionId] = { ok: false, message: recordedOrder.reason };
      } else {
        const fillNote = `${order.fillNote} 체결은 요청 시점이 아닌 ${order.modeledLatencyMs}ms 시뮬레이션 지연 가정의 modeled execution 시각에 관측된 호가로 계산했습니다.`;
        const closed = closePosition(session, position, result.averagePrice, order.modeledExecutionAt, order.closeReason ?? "manual", fillNote, recordedOrder);
        session.actionResults[order.actionId] = closed
          ? { ok: true, message: result.remainingQuantity > 0 ? "가상 포지션을 일부 청산했습니다. 미체결 잔량은 취소했습니다." : "대기 중이던 가상 청산을 체결했습니다." }
          : { ok: false, message: "관측 호가 체결량을 포지션 회계에 반영하지 못했습니다." };
      }
      session.pendingPaperOrders = session.pendingPaperOrders.filter((item) => item.id !== order.id);
      continue;
    }
    const settings = order.entrySettings;
    if (!settings || session.status !== "running" || session.positions.some((item) => item.symbol === order.symbol)) {
      cancelPendingPaperOrderRecord(session, order, now, "대기 주문의 세션 또는 종목 상태가 바뀌어 신규 포지션을 만들지 않았습니다.");
      continue;
    }
    const quantity = result.executedQuantity;
    const entryPrice = result.averagePrice;
    const notional = result.fills.reduce((sum, fill) => sum + fill.notional, 0);
    const margin = notional / settings.leverage;
    const entryFee = tradeFee(notional, session.fee.rate);
    const slPrice = targetPrice(entryPrice, order.positionSide ?? exposureSide, settings.leverage, settings.slReturnPct, settings.slBasis, -1);
    const tpPrice = targetPrice(entryPrice, order.positionSide ?? exposureSide, settings.leverage, settings.tpReturnPct, settings.tpBasis, 1);
    const stopLoss = Math.abs(Math.min(0, pricePnl(order.positionSide ?? exposureSide, entryPrice, slPrice, notional))) + entryFee + tradeFee(notional, session.fee.rate);
    const usedMargin = session.positions.reduce((sum, position) => sum + position.margin, 0);
    // Re-check the current risk gates at modeled fill time. The order's own
    // reservation must not count as a second pending entry.
    const currentBlock = entryBlocked(session, {
      excludePendingOrderId: order.id,
      orderMargin: margin,
      leverage: settings.leverage,
    });
    const rejection = currentBlock?.message ?? (margin > session.risk.maxMarginUsdt
      ? "모델 체결 가격 기준 증거금이 현재 허용 한도를 넘어서 체결을 반영하지 않았습니다."
      : usedMargin + margin > session.risk.maxExposureUsdt
        ? "모델 체결 가격 기준 노출이 현재 한도를 넘어 체결을 반영하지 않았습니다."
        : session.cash < margin + entryFee
          ? "모델 체결 시점 가상 잔액이 부족해 체결을 반영하지 않았습니다."
          : stopLoss > session.risk.maxLossPerTradeUsdt
            ? "모델 체결 가격 기준 손절 위험이 거래당 허용 손실을 넘어 체결을 반영하지 않았습니다."
            : null);
    if (rejection) {
      if (currentBlock?.riskBreach) session.riskBreaches += 1;
      const rejected = rejectPaperOrder(recordedOrder, rejection);
      replacePaperOrder(session, rejected);
      session.pendingPaperOrders = session.pendingPaperOrders.filter((item) => item.id !== order.id);
      session.actionResults[order.actionId] = { ok: false, message: rejection };
      continue;
    }
    const positionId = `arena_pos_${session.nextPositionNumber++}`;
    const settledEntryFee = paperTradeFee(notional, session.fee);
    const position: ArenaPosition = {
      id: positionId,
      symbol: order.symbol,
      side: order.positionSide ?? exposureSide,
      entryPrice,
      margin,
      leverage: settings.leverage,
      notional,
      quantity,
      entryFee: settledEntryFee,
      openedAt: order.modeledExecutionAt,
      tpPrice,
      slPrice,
      tpReturnPct: settings.tpReturnPct,
      slReturnPct: settings.slReturnPct,
      tpBasis: settings.tpBasis,
      slBasis: settings.slBasis,
      breakevenArmed: false,
      trailArmed: false,
      trailActivationArmed: false,
      breakevenTriggerPct: settings.breakevenTriggerPct,
      trailGapPct: settings.trailGapPct,
      trailActivationPct: settings.trailActivationPct,
      initialSlPrice: slPrice,
      bestPrice: order.positionSide === "long" ? market.bid : market.ask,
      maxHoldMs: settings.maxHoldMs,
      entryReasons: [...settings.entryReasons],
      ...(settings.entryObservation ? { entryObservation: settings.entryObservation } : {}),
      ...(settings.practice ? { practice: { ...settings.practice } } : {}),
      entryExecution: recordedOrder,
      ...(session.paperExecutionVersion === 2 ? { fundingAccrued: 0, appliedFundingSettlementIds: [] } : {}),
      worstPrice: order.positionSide === "long" ? market.bid : market.ask,
      status: "open",
    };
    session.cash = roundMoney(session.cash - margin - settledEntryFee);
    session.positions.push(position);
    session.pendingPaperOrders = session.pendingPaperOrders.filter((item) => item.id !== order.id);
    const finalEntry: ActionResult = {
      ok: true,
      message: result.remainingQuantity > 0 ? "가상 진입이 부분 체결되었고 미체결 잔량은 취소했습니다." : "지연 가정 시점의 관측 호가에서 가상 진입이 체결되었습니다.",
      positionId,
    };
    session.actionResults[order.actionId] = finalEntry;
    session.executedActionResults ??= Object.create(null) as Record<string, ActionResult>;
    session.executedActionResults[order.actionId] = finalEntry;
  }
  if (session.endingRequestedAt != null && (session.pendingPaperOrders?.length ?? 0) === 0) {
    if (session.positions.length === 0) {
      session.status = "ended";
      session.endedAt = now;
      session.endingRequestedAt = null;
      rememberEquity(session, now);
    } else {
      session.endingRequestedAt = null;
      session.protectionNote = "세션 종료 대기 청산 후에도 포지션 잔량이 남아 세션을 유지했습니다. 잔량을 확인하고 다시 종료하세요.";
    }
  }
}

function closePosition(
  session: ArenaSession,
  position: ArenaPosition,
  exitPrice: number,
  now: number,
  reason: CloseReason,
  fillNote: string,
  exitExecution?: ArenaPaperOrder,
): ClosedTrade | null {
  const market = session.markets[position.symbol];
  const totalQuantity = position.quantity ?? (position.entryPrice > 0 ? position.notional / position.entryPrice : 0);
  const executedQuantity = exitExecution?.executedQuantity ?? totalQuantity;
  if (!(executedQuantity > 0) || !(totalQuantity > 0)) return null;
  const fillPrice = exitExecution?.averagePrice ?? exitPrice;
  const fraction = Math.min(1, executedQuantity / totalQuantity);
  const closedEntryNotional = position.notional * fraction;
  const releasedMargin = position.margin * fraction;
  const entryFee = position.entryFee * fraction;
  const exitNotional = exitExecution?.fills.reduce((sum, fill) => sum + fill.notional, 0)
    ?? Math.max(0, fillPrice * executedQuantity);
  const gross = pricePnl(position.side, position.entryPrice, fillPrice, closedEntryNotional);
  const exitFee = session.mode === "live_paper" ? paperTradeFee(exitNotional, session.fee) : tradeFee(exitNotional, session.fee.rate);
  const funding = session.paperExecutionVersion === 2
    ? roundMoney((position.fundingAccrued ?? 0) * fraction)
    : fundingCost(position.side, closedEntryNotional, market?.fundingRate ?? null, Math.max(0, now - position.openedAt));
  const net = roundMoney(gross - entryFee - exitFee - funding);
  // Entry commission was already deducted at open. Only release margin and add
  // realized gross/exit costs here; the journal net value includes both fees.
  session.cash = roundMoney(session.cash + releasedMargin + gross - exitFee - (session.paperExecutionVersion === 2 ? 0 : funding));
  const closeCount = (position.partialCloseCount ?? 0) + 1;
  position.partialCloseCount = closeCount;
  const trade: ClosedTrade = {
    id: closeCount === 1 ? position.id : `${position.id}_close_${closeCount}`,
    symbol: position.symbol,
    side: position.side,
    entryPrice: position.entryPrice,
    exitPrice: fillPrice,
    margin: releasedMargin,
    leverage: position.leverage,
    entryFee,
    exitFee,
    grossPnl: gross,
    funding,
    netPnl: net,
    openedAt: position.openedAt,
    closedAt: now,
    reason,
    entryReasons: position.entryReasons,
    fillNote,
    experimental: true,
    notional: closedEntryNotional,
    quantity: executedQuantity,
    ...(position.entryExecution ? { entryExecution: position.entryExecution } : {}),
    ...(exitExecution ? { exitExecution } : {}),
    entryObservation: position.entryObservation,
    ...(position.practice ? { practice: { ...position.practice } } : {}),
    ...(position.savedStrategy ? { savedStrategy: { ...position.savedStrategy } } : {}),
    favorableExcursionBps: excursionBps(position.side, position.entryPrice, position.bestPrice),
    adverseExcursionBps: excursionBps(position.side, position.entryPrice, position.worstPrice),
  };
  session.closed.push(trade);
  const remainingQuantity = Math.max(0, totalQuantity - executedQuantity);
  if (remainingQuantity <= Math.max(1e-12, totalQuantity * 1e-10)) {
    session.positions = session.positions.filter((item) => item.id !== position.id);
  } else {
    position.quantity = remainingQuantity;
    position.notional = Math.max(0, position.notional - closedEntryNotional);
    position.margin = Math.max(0, position.margin - releasedMargin);
    position.entryFee = Math.max(0, position.entryFee - entryFee);
    if (session.paperExecutionVersion === 2) position.fundingAccrued = roundMoney((position.fundingAccrued ?? 0) - funding);
  }
  return trade;
}

function executePositionClose(
  session: ArenaSession,
  position: ArenaPosition,
  now: number,
  reason: CloseReason,
  fillNote: string,
  orderId: string,
  actionId = orderId,
): ClosedTrade | null {
  const market = session.markets[position.symbol];
  if (!market) return null;
  if (session.mode !== "live_paper") {
    return closePosition(session, position, exitFill(position.side, market.bid, market.ask), now, reason, fillNote);
  }
  const quantity = position.quantity ?? (position.entryPrice > 0 ? position.notional / position.entryPrice : 0);
  const modeledLatencyMs = session.paperExecutionLatencyMs ?? 0;
  if (modeledLatencyMs > 0) {
    const alreadyPending = (session.pendingPaperOrders ?? []).some((order) => order.action === "exit" && order.positionId === position.id);
    if (alreadyPending) return null;
    const midpoint = (market.bid + market.ask) / 2;
    const pending: ArenaPendingPaperOrder = {
      id: orderId,
      actionId,
      action: "exit",
      symbol: position.symbol,
      orderSide: position.side === "long" ? "sell" : "buy",
      requestedAt: now,
      modeledExecutionAt: now + modeledLatencyMs,
      modeledLatencyMs,
      requestMidpoint: midpoint,
      requestedQuantity: quantity,
      maxMarketAgeMs: ARENA_STALE_MS,
      positionId: position.id,
      positionSide: position.side,
      closeReason: reason,
      fillNote,
      entrySettings: null,
    };
    session.pendingPaperOrders ??= [];
    session.pendingPaperOrders.push(pending);
    replacePaperOrder(session, pendingPaperOrderRecord({ order: pending, market }));
    return null;
  }
  const result = executePaperMarketOrder({
    market,
    side: position.side === "long" ? "sell" : "buy",
    requestedQuantity: quantity,
    now,
    maxAgeMs: ARENA_STALE_MS,
    modeledLatencyMs: session.paperExecutionLatencyMs ?? 0,
    requestMidpoint: (market.bid + market.ask) / 2,
  });
  const order = paperOrderRecord({ action: "exit", id: orderId, side: position.side === "long" ? "short" : "long", symbol: position.symbol, result, now });
  appendPaperOrder(session, order);
  if (result.executedQuantity <= 0 || result.averagePrice == null) return null;
  const note = result.remainingQuantity > 0
    ? `${fillNote} 관측 잔량 부족으로 ${result.executedQuantity.toPrecision(8)}개만 체결되고 잔량은 취소되었습니다.`
    : fillNote;
  return closePosition(session, position, result.averagePrice, now, reason, note, order);
}

function liquidationEstimateFor(session: ArenaSession, position: ArenaPosition, now: number): PaperLiquidationEstimate {
  if (session.paperLiquidationVersion !== 1) {
    return { supported: false, reason: "기존 Paper 기록은 의미를 보존하기 위해 청산 추정 모델을 소급 적용하지 않습니다." };
  }
  const market = session.markets[position.symbol];
  const tierSnapshot = session.paperLeverageBrackets?.[position.symbol];
  return estimatePaperIsolatedLiquidation({
    side: position.side,
    quantity: position.quantity ?? (position.entryPrice > 0 ? position.notional / position.entryPrice : 0),
    entryPrice: position.entryPrice,
    positionMargin: position.margin,
    accumulatedCosts: position.entryFee + (position.fundingAccrued ?? 0),
    markPrice: market?.markPrice ?? null,
    markPriceAt: market?.markPriceAt ?? null,
    now,
    marginMode: "isolated",
    brackets: tierSnapshot?.brackets ?? null,
    bracketObservedAt: tierSnapshot?.observedAt ?? null,
    notionalCoefficient: tierSnapshot?.notionalCoefficient,
  });
}

function autoManage(session: ArenaSession, now: number): void {
  const interrupted: string[] = [];
  const liquidityLimited: string[] = [];
  for (const position of [...session.positions]) {
    const market = session.markets[position.symbol];
    if (!market || executableQuoteProblem(session, market, now)) {
      interrupted.push(position.symbol);
      continue;
    }
    const exitAlreadyPending = (session.pendingPaperOrders ?? []).some((order) => order.action === "exit" && order.positionId === position.id);
    if (session.mode === "live_paper" && session.paperLiquidationVersion === 1 && !exitAlreadyPending) {
      const estimate = liquidationEstimateFor(session, position, now);
      if (estimate.supported && estimate.state === "threshold_reached") {
        const trade = executePositionClose(session, position, now, "liquidation",
          `Binance Mark Price가 계정별 유지증거금 티어를 사용한 Paper 격리 청산 추정 기준에 도달했습니다. 실제 모의 청산 체결은 당시 관측 호가 잔량과 지연 설정에 따르며 Binance 청산과 동일하지 않습니다.`,
          `liquidation:${session.id}:${position.id}:${position.partialCloseCount ?? 0}`);
        if (!trade || session.positions.some((item) => item.id === position.id)) liquidityLimited.push(position.symbol);
        continue;
      }
    }
    const exitQuote = exitFill(position.side, market.bid, market.ask);
    const favorable = marginReturnPct(position.side, position.entryPrice, exitQuote, position.leverage);
    if (position.side === "long") {
      position.bestPrice = Math.max(position.bestPrice, market.bid);
      position.worstPrice = Math.min(position.worstPrice ?? market.bid, market.bid);
    } else {
      position.bestPrice = Math.min(position.bestPrice, market.ask);
      position.worstPrice = Math.max(position.worstPrice ?? market.ask, market.ask);
    }
    if (position.savedStrategy) {
      const distance = position.savedTrailingDistance ?? 0;
      const candle = market.candles.filter((c) => c.time + 60_000 <= now).at(-1);
      // A candle completed before entry must not tighten a new position's stop.
      if (distance > 0 && candle && candle.time + 60_000 > position.openedAt) {
        const next = updateTrailingStop(position.side === "long" ? "LONG" : "SHORT", candle.close, position.slPrice, distance);
        if (next !== position.slPrice) position.trailArmed = position.trailActivationArmed = true;
        position.slPrice = next;
      }
    } else if (!position.breakevenArmed && favorable >= position.breakevenTriggerPct) {
      position.breakevenArmed = true;
      position.slPrice = position.entryPrice;
    }
    const trailGap = position.trailGapPct;
    if (!position.savedStrategy && trailGap != null && trailGap > 0) {
      const activation = position.trailActivationPct;
      const profitReady = activation <= 0 ? favorable > 0 : favorable >= activation;
      if (!position.trailActivationArmed && profitReady) {
        position.trailActivationArmed = true;
      }
      if (position.trailActivationArmed) {
        const gap = trailGap / 100;
        const trail = position.side === "long"
          ? position.bestPrice * (1 - gap)
          : position.bestPrice * (1 + gap);
        const tightens = position.side === "long"
          ? trail > position.initialSlPrice
          : trail < position.initialSlPrice;
        if (tightens) {
          const nextSl = position.side === "long"
            ? Math.max(position.slPrice, trail)
            : Math.min(position.slPrice, trail);
          if (nextSl !== position.slPrice) position.trailArmed = true;
          position.slPrice = nextSl;
        }
      }
    }
    if (position.maxHoldMs != null && now - position.openedAt >= position.maxHoldMs) {
      const trade = executePositionClose(session, position, now, "max_hold", "보유 시간이 끝나 당시 관측 호가로 청산을 시도했습니다. 지정가 체결로 보지 않습니다.", `auto:${session.id}:${(session.paperOrders?.length ?? 0) + 1}`);
      if (!trade || session.positions.some((item) => item.id === position.id)) liquidityLimited.push(position.symbol);
      continue;
    }
    const hitSl = position.side === "long" ? market.bid <= position.slPrice : market.ask >= position.slPrice;
    const hitTp = position.side === "long" ? market.bid >= position.tpPrice : market.ask <= position.tpPrice;
    if (hitSl) {
      const reason: CloseReason = position.trailArmed && position.trailActivationArmed
        ? "trail"
        : position.breakevenArmed && position.slPrice === position.entryPrice
          ? "breakeven"
          : "stop_loss";
      const trade = executePositionClose(session, position, now, reason, "손절 가격에 닿은 뒤 당시 관측 호가로 청산을 시도했습니다. 손절 가격과 체결 가격은 다를 수 있습니다.", `auto:${session.id}:${(session.paperOrders?.length ?? 0) + 1}`);
      if (!trade || session.positions.some((item) => item.id === position.id)) liquidityLimited.push(position.symbol);
      continue;
    }
    if (hitTp) {
      const trade = executePositionClose(session, position, now, "take_profit", "익절 가격에 닿은 뒤 당시 관측 호가로 청산을 시도했습니다.", `auto:${session.id}:${(session.paperOrders?.length ?? 0) + 1}`);
      if (!trade || session.positions.some((item) => item.id === position.id)) liquidityLimited.push(position.symbol);
    }
  }
  session.protectionNote = [
    interrupted.length > 0 ? `${interrupted.join(", ")} 시세가 끊겨 자동 청산을 실행하지 않았습니다.` : "",
    liquidityLimited.length > 0 ? `${[...new Set(liquidityLimited)].join(", ")} 관측 호가 잔량 부족으로 자동 청산이 일부 또는 전부 미완료입니다.` : "",
  ].filter(Boolean).join(" ") || null;
}

function replay(session: ArenaSession, actionId: string): ActionResult | null {
  if (!actionId) return null;
  if (session.executedActionResults && Object.hasOwn(session.executedActionResults, actionId)) {
    return session.executedActionResults[actionId]!;
  }
  if (!session.actionIds.includes(actionId)) return null;
  return session.actionResults[actionId] ?? { ok: false, message: "같은 요청의 결과를 찾지 못했습니다." };
}

function remember(session: ArenaSession, actionId: string, result: ActionResult, execution = false): ActionResult {
  if (!actionId) return result;
  session.actionIds.push(actionId);
  session.actionResults[actionId] = result;
  if (execution && result.ok) {
    session.executedActionResults ??= Object.create(null) as Record<string, ActionResult>;
    session.executedActionResults[actionId] = result;
  }
  if (session.actionIds.length > 40) {
    const removed = session.actionIds.shift();
    if (removed) delete session.actionResults[removed];
  }
  return result;
}

type EntryBlock = { category: "session" | "account" | "position" | "technical" | "observation"; message: string; riskBreach?: boolean };
const deny = (category: EntryBlock["category"], message: string, riskBreach = false) => ({ category, message, riskBreach });

function entryBlocked(session: ArenaSession, fill?: {
  excludePendingOrderId: string;
  orderMargin: number;
  leverage: number;
}): EntryBlock | null {
  if (session.status !== "running") return deny("session", "끝난 세션에는 진입할 수 없습니다.", true);
  if (session.risk.entriesPaused) return deny("session", "신규 진입이 일시 중지되어 있습니다.", true);
  const realized = session.closed.reduce((sum, trade) => sum + trade.netPnl, 0);
  if (realized <= -session.risk.dailyLossLimitUsdt) return deny("account", "하루 손실 한도에 도달해 신규 진입을 막았습니다.", true);
  if (session.maxDrawdownPct >= session.risk.maxDrawdownPct) return deny("account", "최대 낙폭 한도에 도달해 신규 진입을 막았습니다.", true);
  const pendingEntries = (session.pendingPaperOrders ?? []).filter((order) =>
    order.action === "entry" && order.id !== fill?.excludePendingOrderId);
  if (session.positions.length + pendingEntries.length >= session.risk.maxPositions) return deny("position", "동시 보유·대기 진입 한도에 도달했습니다.", true);
  const used = session.positions.reduce((sum, position) => sum + position.margin, 0)
    + pendingEntries.reduce((sum, order) => sum + (order.entrySettings?.orderMargin ?? 0), 0);
  const orderMargin = fill?.orderMargin ?? session.orderMargin;
  const leverage = fill?.leverage ?? session.leverage;
  if (used + orderMargin > session.risk.maxExposureUsdt) return deny("account", "가상 자금 노출 한도를 넘습니다.", true);
  if (orderMargin > session.risk.maxMarginUsdt) return deny("account", "주문 금액이 허용 한도보다 큽니다.", true);
  if (leverage > session.risk.maxLeverage) return deny("account", "레버리지가 허용 한도보다 큽니다.", true);
  return null;
}

function quoteProblem(market: SymbolMarket | undefined, now: number): string | null {
  if (!market) return "선택한 종목의 시세가 없습니다.";
  if (!market.bookValid) return market.bookIssue ?? "호가를 확인할 수 없습니다.";
  if (!Number.isFinite(market.receivedAt) || now - market.receivedAt > ARENA_STALE_MS) return "시세가 오래되어 신규 진입을 막았습니다.";
  if (![market.bid, market.ask, market.last].every(Number.isFinite)
    || !(market.bid > 0) || !(market.ask > market.bid) || !(market.last > 0)) return "현재 가격이 없습니다.";
  return null;
}

function incompatibleMarket(session: ArenaSession, market: SymbolMarket): boolean {
  if (session.mode === "live_paper") return market.source !== "binance-public";
  if (session.virtualMarketSource !== undefined) return !validProductionVirtualBinding(session) || market.source !== "binance-public";
  // Fixture snapshots are produced only by isolated acceptance routes or direct engine tests.
  if (market.source === "fixture") return false;
  const scenario = session.practice?.syntheticScenario;
  return market.source !== "virtual" || (scenario
    ? market.syntheticGeneration !== arenaSyntheticGeneration(session.virtualSeed, scenario, session.startedAt, session.syntheticMarketVersion ?? 1)
    : market.syntheticGeneration !== undefined);
}

function executableQuoteProblem(session: ArenaSession, market: SymbolMarket | undefined, now: number): string | null {
  if (market && incompatibleMarket(session, market)) return "세션과 시세 경로가 일치하지 않습니다. 새 시세를 확인하세요.";
  return quoteProblem(market, now);
}

export function tickArena(
  session: ArenaSession,
  now: number,
  markets: SymbolMarket[] | null,
  connectionError: string | null,
): ArenaSession {
  const started = Date.now();
  if (session.status !== "running") return session;
  session.connectionError = connectionError;
  const nextMarkets = markets ?? (
    session.virtualMarketSource !== undefined ? null : session.mode === "virtual"
      ? session.fixture
        ? buildFixtureMarkets(session.fixture, session.symbols, now)
        : session.practice?.syntheticScenario
          ? buildScenarioMarkets(session.symbols, now, session.virtualSeed, session.practice.syntheticScenario, session.startedAt, session.syntheticMarketVersion ?? 1)
          : buildVirtualMarkets(session.symbols, now, session.virtualSeed)
      : null
  );
  if (session.mode === "virtual" && session.fixture) {
    session.notice = "시험용 가상 시세입니다. 실제 시장 데이터가 아닙니다.";
  }
  if (nextMarkets) {
    const compatible = nextMarkets.filter((market) => !incompatibleMarket(session, market));
    if (compatible.length !== nextMarkets.length) session.connectionError = "세션과 다른 시세 경로를 무시했습니다.";
    applyMarkets(session, compatible, now);
    settlePaperFunding(session, now);
  }
  else if (session.mode === "live_paper" || session.virtualMarketSource !== undefined) {
    session.markets = {};
    for (const symbol of session.symbols) {
      const quote = session.quotes[symbol];
      if (quote) {
        quote.connection = "error";
        quote.readiness = "blocked";
        quote.direction = "wait";
        quote.statusLabel = "데이터 연결 끊김";
        quote.preferenceLabel = "방향 우세 없음";
      }
    }
    session.opportunities = [];
  }
  processPendingPaperOrders(session, now);
  autoManage(session, now);
  if (session.savedStrategy && validArenaSavedExecution(session)) {
    const market = session.markets[session.savedStrategy.symbol];
    if (market && !session.positions.some((p) => p.symbol === market.symbol)) {
      const plan = evaluateArenaSavedStrategy({ binding: session.savedStrategy, market, now,
        balance: session.savedStrategy.params.mark_to_market ? equityOf(session, now)
          : session.cash + session.positions.reduce((sum, p) => sum + p.margin, 0),
        drawdown: session.peakEquity > 0 ? (equityOf(session, now) - session.peakEquity) / session.peakEquity : 0,
        feeRate: session.fee.rate, lastEntryCandleTime: session.savedLastEntryCandleTime });
      if (plan) {
        const result = enterArena(session, { side: plan.side, symbol: market.symbol, now,
          actionId: `saved:${session.savedStrategy.id}:${market.symbol}:${plan.candleTime}`, fromSavedStrategy: true });
        if (result.ok) session.savedLastEntryCandleTime = plan.candleTime;
        else session.lastExplanation = result.message;
      }
    }
  }
  rememberEquity(session, now);
  session.lastTickMs = Date.now() - started;
  return session;
}

export function assessArenaEntry(
  session: ArenaSession,
  input: { side: Side; now: number; symbol?: string; fromSavedStrategy?: boolean },
) {
  if (session.savedStrategy && !input.fromSavedStrategy) return { ok: false as const,
    ...deny("observation", "저장 전략의 확정 봉 신호로만 자동 진입합니다.") };
  const blocked = session.savedStrategy ? null : entryBlocked(session);
  if (blocked) return { ok: false as const, ...blocked };
  const symbol = (input.symbol ?? session.selectedSymbol).toUpperCase();
  const market = session.markets[symbol];
  const block = (input: EntryBlock) => ({ ok: false as const, ...input });
  const unavailable = executableQuoteProblem(session, market, input.now);
  if (unavailable || !market) return block(deny("technical", unavailable ?? "시세가 없습니다."));
  const spread = (market.ask - market.bid) / ((market.ask + market.bid) / 2) * 10_000;
  if (spread >= 12) return block(deny("technical", "호가 간격이 넓어 진입할 수 없습니다."));
  const judgment = judgeSymbol(market, input.now, session.fee.rate);
  const binding = session.savedStrategy;
  if (binding && (!validArenaSavedExecution(session) || symbol !== binding.symbol)) {
    return block(deny("session", "격리 저장 전략 설정을 확인할 수 없습니다."));
  }
  const savedPlan = binding ? evaluateArenaSavedStrategy({ binding, market, now: input.now,
    balance: binding.params.mark_to_market ? equityOf(session, input.now)
      : session.cash + session.positions.reduce((sum, p) => sum + p.margin, 0),
    drawdown: session.peakEquity > 0 ? (equityOf(session, input.now) - session.peakEquity) / session.peakEquity : 0,
    feeRate: session.fee.rate, lastEntryCandleTime: session.savedLastEntryCandleTime }) : null;
  if (binding && (!savedPlan || savedPlan.side !== input.side)) {
    return block(deny("observation", "저장 전략의 확정 봉 진입 신호가 없습니다."));
  }
  if (!binding && !isManualPractice(session) && judgment.direction !== input.side) {
    return block(deny("observation", "버튼을 누르는 사이 조건이 사라졌습니다. 진입하지 않았습니다."));
  }
  if (session.positions.some((position) => position.symbol === symbol)
    || (session.pendingPaperOrders ?? []).some((order) => order.action === "entry" && order.symbol === symbol)) {
    return block(deny("position", "같은 종목을 중복으로 보유하지 않습니다."));
  }
  const entryPrice = entryFill(input.side, market.bid, market.ask);
  const margin = savedPlan?.risk.marginAmount ?? session.orderMargin;
  const leverage = savedPlan?.risk.leverage ?? session.leverage;
  if (savedPlan) {
    const riskBlock = entryBlocked(session, { excludePendingOrderId: "", orderMargin: margin, leverage });
    if (riskBlock) return block(riskBlock);
  }
  const notional = savedPlan?.risk.positionNotional ?? roundMoney(margin * leverage);
  const entryFee = tradeFee(notional, session.fee.rate);
  const reservedPendingMargin = (session.pendingPaperOrders ?? []).filter((order) => order.action === "entry").reduce((sum, order) => sum + (order.entrySettings?.orderMargin ?? 0), 0);
  if (session.cash < reservedPendingMargin + margin + entryFee) {
    return block(deny("account", "사용할 수 있는 가상 잔액이 부족합니다."));
  }
  const slPrice = savedPlan?.risk.stopLossPrice ?? targetPrice(entryPrice, input.side, leverage, session.slReturnPct, session.slBasis, -1);
  const tpPrice = savedPlan?.risk.takeProfitPrice ?? targetPrice(entryPrice, input.side, leverage, session.tpReturnPct, session.tpBasis, 1);
  const stopLoss = Math.abs(Math.min(0, pricePnl(input.side, entryPrice, slPrice, notional))) + entryFee;
  if (stopLoss > session.risk.maxLossPerTradeUsdt) {
    return block(deny("account", "손절 시 예상 손실이 거래당 허용 손실보다 큽니다.", true));
  }
  return { ok: true as const, symbol, market, judgment, entryPrice, notional, entryFee, slPrice, tpPrice, margin, leverage, savedPlan };
}

export function enterArena(
  session: ArenaSession,
  input: { side: Side; actionId: string; now: number; symbol?: string; fromSavedStrategy?: boolean },
): ActionResult {
  if (session.savedStrategy && !input.fromSavedStrategy || input.fromSavedStrategy && !session.savedStrategy) {
    return { ok: false, message: "저장 전략 세션은 전략 신호로만 진입할 수 있습니다." };
  }
  const prior = replay(session, input.actionId);
  if (prior) return prior;
  const assessment = assessArenaEntry(session, input);
  if (!assessment.ok) {
    if (assessment.riskBreach) session.riskBreaches += 1;
    return remember(session, input.actionId, { ok: false, message: assessment.message });
  }
  const { symbol, market, judgment } = assessment;
  const configuredLatency = session.mode === "live_paper" ? session.paperExecutionLatencyMs ?? 0 : 0;
  if (session.mode === "live_paper" && configuredLatency > 0) {
    const requestedQuantity = session.orderMargin * session.leverage / market.last;
    const requestMidpoint = (market.bid + market.ask) / 2;
    if (!(requestedQuantity > 0) || !Number.isFinite(requestedQuantity) || !(requestMidpoint > 0)) {
      return remember(session, input.actionId, { ok: false, message: "대기 Paper 주문의 요청 수량 또는 기준 호가를 검증할 수 없습니다." });
    }
    const id = `${session.id}:${input.actionId || `entry-${input.now}`}`;
    const pending: ArenaPendingPaperOrder = {
      id,
      actionId: input.actionId,
      action: "entry",
      symbol,
      orderSide: input.side === "long" ? "buy" : "sell",
      requestedAt: input.now,
      modeledExecutionAt: input.now + configuredLatency,
      modeledLatencyMs: configuredLatency,
      requestMidpoint,
      requestedQuantity,
      maxMarketAgeMs: ARENA_STALE_MS,
      positionId: null,
      positionSide: input.side,
      closeReason: null,
      fillNote: "수동 진입",
      entrySettings: {
        orderMargin: session.orderMargin,
        leverage: session.leverage,
        tpReturnPct: session.tpReturnPct,
        slReturnPct: session.slReturnPct,
        tpBasis: session.tpBasis,
        slBasis: session.slBasis,
        breakevenTriggerPct: session.breakevenTriggerPct,
        trailGapPct: session.trailGapPct,
        trailActivationPct: session.trailActivationPct,
        maxHoldMs: session.maxHoldMs,
        judgment: structuredClone(judgment),
        entryReasons: isManualPractice(session) ? ["사용자가 직접 방향을 선택한 모의 진입입니다."] : [...judgment.reasonsMet],
        entryObservation: observationFromJudgment(judgment),
        ...(session.practice ? { practice: structuredClone(session.practice) } : {}),
      },
    };
    session.pendingPaperOrders ??= [];
    session.pendingPaperOrders.push(pending);
    replacePaperOrder(session, pendingPaperOrderRecord({ order: pending, market }));
    return remember(session, input.actionId, {
      ok: true,
      pending: true,
      message: `${input.side === "long" ? "가상 롱" : "가상 숏"} 주문 대기 · ${configuredLatency}ms 지연은 시뮬레이션 가정입니다. 모델 체결 시각 이전에 수신된 Binance 공개 호가만 사용합니다.`,
    });
  }
  let entryPrice = assessment.entryPrice;
  let notional = assessment.notional;
  let entryFee = assessment.entryFee;
  let margin = assessment.margin;
  let quantity = notional / entryPrice;
  let slPrice = assessment.slPrice;
  let tpPrice = assessment.tpPrice;
  let entryExecution: ArenaPaperOrder | undefined;
  if (session.mode === "live_paper") {
    const requestedQuantity = session.orderMargin * session.leverage / market.last;
    const result = executePaperMarketOrder({
      market,
      side: input.side === "long" ? "buy" : "sell",
      requestedQuantity,
      now: input.now,
      maxAgeMs: ARENA_STALE_MS,
      modeledLatencyMs: session.paperExecutionLatencyMs ?? 0,
      requestMidpoint: (market.bid + market.ask) / 2,
    });
    entryExecution = paperOrderRecord({ action: "entry", id: session.id + ":" + input.actionId, side: input.side, symbol, result, now: input.now });
    if (result.executedQuantity <= 0 || result.averagePrice == null) {
      appendPaperOrder(session, entryExecution);
      return remember(session, input.actionId, { ok: false, message: result.reason ?? "관측된 호가 잔량이 없어 진입하지 않았습니다." });
    }
    quantity = result.executedQuantity;
    entryPrice = result.averagePrice;
    notional = result.fills.reduce((sum, fill) => sum + fill.notional, 0);
    margin = notional / session.leverage;
    entryFee = tradeFee(notional, session.fee.rate);
    slPrice = targetPrice(entryPrice, input.side, session.leverage, session.slReturnPct, session.slBasis, -1);
    tpPrice = targetPrice(entryPrice, input.side, session.leverage, session.tpReturnPct, session.tpBasis, 1);
    const expectedStopLoss = Math.abs(Math.min(0, pricePnl(input.side, entryPrice, slPrice, notional))) + entryFee + tradeFee(notional, session.fee.rate);
    const usedMargin = session.positions.reduce((sum, position) => sum + position.margin, 0);
    const rejection = margin > session.risk.maxMarginUsdt
      ? "체결 가격을 반영한 증거금이 허용 한도를 넘습니다."
      : usedMargin + margin > session.risk.maxExposureUsdt
        ? "체결 가격을 반영한 노출이 허용 한도를 넘습니다."
        : session.cash < margin + entryFee
          ? "체결 가격과 수수료를 반영한 가상 잔액이 부족합니다."
          : expectedStopLoss > session.risk.maxLossPerTradeUsdt
            ? "실제 예상 체결 가격 기준 손절 위험이 거래당 허용 손실보다 큽니다."
            : null;
    if (rejection) {
      entryExecution = rejectPaperOrder(entryExecution, rejection);
      appendPaperOrder(session, entryExecution);
      return remember(session, input.actionId, { ok: false, message: rejection });
    }
    appendPaperOrder(session, entryExecution);
  }
  const id = `arena_pos_${session.nextPositionNumber}`;
  session.nextPositionNumber += 1;
  if (session.mode === "live_paper") entryFee = paperTradeFee(notional, session.fee);
  const position: ArenaPosition = {
    id,
    symbol,
    side: input.side,
    entryPrice,
    margin,
    leverage: assessment.leverage,
    notional,
    quantity,
    entryFee,
    openedAt: input.now,
    tpPrice,
    slPrice,
    tpReturnPct: assessment.savedPlan ? Math.abs(tpPrice / entryPrice - 1) * 100 : session.tpReturnPct,
    slReturnPct: assessment.savedPlan ? Math.abs(slPrice / entryPrice - 1) * 100 : session.slReturnPct,
    tpBasis: assessment.savedPlan ? "price" : session.tpBasis,
    slBasis: assessment.savedPlan ? "price" : session.slBasis,
    breakevenArmed: false,
    trailArmed: false,
    trailActivationArmed: false,
    breakevenTriggerPct: session.breakevenTriggerPct,
    trailGapPct: session.trailGapPct,
    trailActivationPct: session.trailActivationPct,
    initialSlPrice: slPrice,
    bestPrice: input.side === "long" ? market.bid : market.ask,
    maxHoldMs: assessment.savedPlan && session.savedStrategy ? session.savedStrategy.params.max_hold_bars * 60_000 : session.maxHoldMs,
    entryReasons: assessment.savedPlan ? [assessment.savedPlan.reason] : isManualPractice(session) ? ["사용자가 직접 방향을 선택한 모의 진입입니다."] : judgment.reasonsMet,
    ...(assessment.savedPlan && session.savedStrategy ? {
      savedStrategy: { id: session.savedStrategy.id, paramsHash: session.savedStrategy.paramsHash,
        version: session.savedStrategy.version, strategyHash: session.savedStrategy.strategyHash, candleTime: assessment.savedPlan.candleTime },
      savedTrailingDistance: assessment.savedPlan.risk.trailingStopDistance,
    } : { entryObservation: observationFromJudgment(judgment) }),
    ...(session.practice ? { practice: { ...session.practice } } : {}),
    ...(entryExecution ? { entryExecution } : {}),
    ...(session.paperExecutionVersion === 2 ? { fundingAccrued: 0, appliedFundingSettlementIds: [] } : {}),
    worstPrice: input.side === "long" ? market.bid : market.ask,
    status: "open",
  };
  session.cash = roundMoney(session.cash - margin - entryFee);
  session.positions.push(position);
  return remember(session, input.actionId, {
    ok: true,
    message: entryExecution?.status === "CANCELED"
      ? (input.side === "long" ? "가상 롱" : "가상 숏") + "에 부분 체결되었습니다. 남은 수량은 취소했습니다."
      : input.side === "long" ? "가상 롱에 진입했습니다." : "가상 숏에 진입했습니다.",
    positionId: id,
  }, true);
}

export function skipArena(
  session: ArenaSession,
  input: { opportunityId: string; actionId: string; now: number },
): ActionResult {
  const prior = replay(session, input.actionId);
  if (prior) return prior;
  if (isManualPractice(session)) return { ok: false, message: "자유 매매의 대기 상태는 거래나 관망 기록을 만들지 않습니다." };
  if (session.skippedOpportunityIds.includes(input.opportunityId)) {
    return remember(session, input.actionId, { ok: true, message: "이미 건너뛴 기회입니다." });
  }
  if (session.status !== "running" || !session.opportunities.some((item) => item.id === input.opportunityId)) {
    return remember(session, input.actionId, { ok: false, message: "현재 건너뛸 수 있는 기회가 없습니다." });
  }
  session.skippedOpportunityIds.push(input.opportunityId);
  session.skips.push({ opportunityId: input.opportunityId, at: input.now });
  session.opportunities = session.opportunities.filter((item) => item.id !== input.opportunityId);
  return remember(session, input.actionId, { ok: true, message: "이 기회만 건너뛰었습니다. 다른 종목 감시는 계속됩니다." });
}

export function closeArena(
  session: ArenaSession,
  input: { positionId?: string; actionId: string; now: number; all?: boolean },
): ActionResult {
  const prior = replay(session, input.actionId);
  if (prior) return prior;
  const targets = input.all
    ? [...session.positions]
    : session.positions.filter((position) => position.id === input.positionId);
  if (targets.length === 0) {
    return remember(session, input.actionId, { ok: false, message: "청산할 포지션이 없습니다." });
  }
  let closed = 0;
  let partial = 0;
  let queued = 0;
  for (const position of targets) {
    const market = session.markets[position.symbol];
    if (!market || executableQuoteProblem(session, market, input.now)) continue;
    const trade = executePositionClose(
      session,
      position,
      input.now,
      input.all ? "close_all" : "manual",
      "직접 청산은 당시 관측된 반대 호가 잔량으로 계산합니다.",
      session.id + ":" + input.actionId + ":" + closed,
      input.actionId,
    );
    if (trade) {
      closed += 1;
      if (session.positions.some((item) => item.id === position.id)) partial += 1;
    } else if ((session.pendingPaperOrders ?? []).some((order) => order.action === "exit" && order.positionId === position.id)) queued += 1;
  }
  if (closed === 0) {
    if (queued > 0) return remember(session, input.actionId, { ok: true, pending: true, message: `가상 청산 주문 ${queued}건 대기 · ${session.paperExecutionLatencyMs ?? 0}ms는 시뮬레이션 가정이며, 체결 전까지 포지션은 열린 상태로 유지됩니다.` });
    return remember(session, input.actionId, {
      ok: false,
      message: "유효한 체결 잔량이 없어 청산하지 않았습니다. 포지션은 그대로 유지됩니다.",
    });
  }
  rememberEquity(session, input.now);
  return remember(session, input.actionId, {
    ok: true,
    message: partial > 0 ? "가상 포지션을 일부 청산했습니다. 남은 수량은 열린 상태입니다." : "가상 포지션을 청산했습니다.",
  }, true);
}

/** Cancel a pending local Paper IOC request; this has no exchange-side effect. */
export function cancelPendingArenaPaperOrder(
  session: ArenaSession,
  input: { orderId: string; actionId: string; now: number },
): ActionResult {
  const prior = replay(session, input.actionId);
  if (prior) return prior;
  if (session.mode !== "live_paper") {
    return remember(session, input.actionId, { ok: false, message: "대기 주문 취소는 Binance 공개 시세 Paper 세션에서만 사용할 수 있습니다." });
  }
  const pending = (session.pendingPaperOrders ?? []).find((order) => order.id === input.orderId);
  if (!pending) {
    return remember(session, input.actionId, { ok: false, message: "취소할 대기 주문이 없거나 이미 처리되었습니다." });
  }
  cancelPendingPaperOrderRecord(session, pending, input.now, "사용자가 모델 체결 시각 전에 Paper 대기 주문을 취소했습니다. 실제 거래소 주문은 제출되지 않았습니다.");
  return remember(session, input.actionId, { ok: true, message: "Paper 대기 주문을 취소했습니다. 실제 거래소 주문은 제출되지 않았습니다." });
}

export function updateProtection(
  session: ArenaSession,
  input: {
    positionId: string;
    tpPrice?: number;
    slPrice?: number;
    tpReturnPct?: number;
    slReturnPct?: number;
    tpBasis?: ExitBasis;
    slBasis?: ExitBasis;
    breakevenTriggerPct?: number;
    trailGapPct?: number | null;
    maxHoldMs?: number | null;
  },
): ActionResult {
  const position = session.positions.find((item) => item.id === input.positionId);
  if (!position) return { ok: false, message: "포지션을 찾지 못했습니다." };
  if (position.savedStrategy) return { ok: false, message: "저장 전략 포지션의 보호 설정은 실행 스냅샷으로 고정됩니다. 포지션 청산은 가능합니다." };
  if (input.tpBasis) position.tpBasis = input.tpBasis;
  if (input.slBasis) position.slBasis = input.slBasis;
  if (input.tpReturnPct != null && input.tpReturnPct > 0) {
    position.tpReturnPct = input.tpReturnPct;
    position.tpPrice = targetPrice(position.entryPrice, position.side, position.leverage, input.tpReturnPct, position.tpBasis, 1);
  }
  if (input.slReturnPct != null && input.slReturnPct > 0) {
    position.slReturnPct = input.slReturnPct;
    position.slPrice = targetPrice(position.entryPrice, position.side, position.leverage, input.slReturnPct, position.slBasis, -1);
    position.initialSlPrice = position.slPrice;
    position.trailArmed = false;
    position.trailActivationArmed = false;
  }
  if (input.tpPrice != null && input.tpPrice > 0) position.tpPrice = input.tpPrice;
  if (input.slPrice != null && input.slPrice > 0) position.slPrice = input.slPrice;
  if (input.breakevenTriggerPct != null && input.breakevenTriggerPct >= 0) {
    position.breakevenTriggerPct = input.breakevenTriggerPct;
  }
  if (input.trailGapPct !== undefined) position.trailGapPct = input.trailGapPct;
  if (input.slPrice != null && input.slPrice > 0) position.initialSlPrice = input.slPrice;
  if (input.maxHoldMs !== undefined) position.maxHoldMs = input.maxHoldMs;
  return { ok: true, message: "익절과 손절을 반영했습니다. 증거금 수익률과 가격 움직임은 레버리지 때문에 다릅니다." };
}

export function configureArena(
  session: ArenaSession,
  patch: Partial<Pick<ArenaSession,
    "orderMargin" | "leverage" | "tpReturnPct" | "slReturnPct" | "breakevenTriggerPct" | "trailGapPct" | "trailActivationPct" | "maxHoldMs" | "selectedSymbol" | "tpBasis" | "slBasis" | "fixture" | "paperExecutionLatencyMs"
  >> & { symbols?: string[]; risk?: Partial<RiskLimits> },
): ActionResult {
  if (patch.symbols) {
    const symbols = sanitizeSymbols(patch.symbols);
    session.symbols = symbols;
    if (!symbols.includes(session.selectedSymbol)) session.selectedSymbol = symbols[0] ?? session.selectedSymbol;
  }
  if (patch.selectedSymbol && session.symbols.includes(patch.selectedSymbol)) {
    session.selectedSymbol = patch.selectedSymbol;
  }
  if (patch.orderMargin != null && patch.orderMargin > 0) session.orderMargin = patch.orderMargin;
  if (patch.leverage != null && patch.leverage >= 1) session.leverage = patch.leverage;
  if (patch.tpReturnPct != null && patch.tpReturnPct > 0) session.tpReturnPct = patch.tpReturnPct;
  if (patch.slReturnPct != null && patch.slReturnPct > 0) session.slReturnPct = patch.slReturnPct;
  if (patch.breakevenTriggerPct != null && patch.breakevenTriggerPct >= 0) {
    session.breakevenTriggerPct = patch.breakevenTriggerPct;
  }
  if (patch.trailGapPct !== undefined) session.trailGapPct = patch.trailGapPct;
  if (patch.trailActivationPct != null && patch.trailActivationPct >= 0) {
    session.trailActivationPct = patch.trailActivationPct;
  }
  if (patch.maxHoldMs !== undefined) session.maxHoldMs = patch.maxHoldMs;
  if (patch.paperExecutionLatencyMs !== undefined) {
    if (Number.isInteger(patch.paperExecutionLatencyMs) && patch.paperExecutionLatencyMs >= 0 && patch.paperExecutionLatencyMs <= 5_000) {
      session.paperExecutionLatencyMs = patch.paperExecutionLatencyMs;
    } else {
      return { ok: false, message: "시뮬레이션 체결 지연은 0–5000ms 정수 범위여야 합니다." };
    }
  }
  if (patch.tpBasis) session.tpBasis = patch.tpBasis;
  if (patch.slBasis) session.slBasis = patch.slBasis;
  if (patch.fixture !== undefined) session.fixture = patch.fixture;
  if (patch.risk) session.risk = { ...session.risk, ...patch.risk };
  return { ok: true, message: "설정을 저장했습니다." };
}

export function endArena(session: ArenaSession, now: number): ArenaSession {
  if (session.status === "ended") return session;
  if (session.positions.some((position) => executableQuoteProblem(session, session.markets[position.symbol], now))) return session;
  if (session.mode === "live_paper" && (session.paperExecutionLatencyMs ?? 0) > 0 && session.positions.length > 0) {
    session.endingRequestedAt = now;
  }
  for (const position of [...session.positions]) {
    executePositionClose(
      session,
      position,
      now,
      "close_all",
      "세션을 마치며 당시 관측 호가 잔량으로 정리를 시도했습니다.",
      "end:" + session.id + ":" + ((session.paperOrders?.length ?? 0) + 1),
    );
  }
  if (session.positions.length > 0 || (session.pendingPaperOrders?.length ?? 0) > 0) return session;
  session.status = "ended";
  session.endedAt = now;
  session.endingRequestedAt = null;
  rememberEquity(session, now);
  return session;
}

export function arenaEquity(session: ArenaSession, now: number): number {
  return equityOf(session, now);
}

export function unrealizedOf(session: ArenaSession, position: ArenaPosition, now: number): number {
  const market = session.markets[position.symbol];
  if (!market || incompatibleMarket(session, market)) return 0;
  const mark = exitFill(position.side, market.bid, market.ask);
  const gross = pricePnl(position.side, position.entryPrice, mark, position.notional);
  const exitFee = tradeFee(position.notional, session.fee.rate);
  const funding = session.paperExecutionVersion === 2
    ? (position.fundingAccrued ?? 0)
    : fundingCost(position.side, position.notional, market.fundingRate, Math.max(0, now - position.openedAt));
  return roundMoney(gross - exitFee - funding);
}

export type ArenaView = {
  session: ArenaSession;
  equity: number;
  available: number;
  usedMargin: number;
  unrealized: number;
  realized: number;
  netPnl: number;
  returnPct: number;
  openPositions: Array<ArenaPosition & { unrealized: number; mark: number | null; holdLeftMs: number | null; estimatedLiquidation: PaperLiquidationEstimate | null }>;
  opportunities: Opportunity[];
  experimental: true;
  validated: false;
  ordersSent: 0;
  paidAiCalls: 0;
  exposure: number;
  equityCurve: EquityPoint[];
  entryBlocks?: Record<Side, Pick<EntryBlock, "category" | "message"> | null>;
  closeBlocks?: Record<string, string | null>;
  fundingWarning?: string | null;
  liquidationWarnings: string[];
};

export function viewArena(session: ArenaSession, now: number): ArenaView {
  const equity = equityOf(session, now);
  const usedMargin = session.positions.reduce((sum, position) => sum + position.margin, 0);
  const unrealized = roundMoney(session.positions.reduce((sum, position) => sum + unrealizedOf(session, position, now), 0));
  const realized = roundMoney(session.closed.reduce((sum, trade) => sum + trade.netPnl, 0));
  const block = (side: Side) => {
    const assessment = assessArenaEntry(session, { side, now });
    return assessment.ok ? null : { category: assessment.category, message: assessment.message };
  };
  return {
    session,
    equity,
    available: roundMoney(session.cash),
    usedMargin: roundMoney(usedMargin),
    unrealized,
    realized,
    netPnl: roundMoney(equity - session.startingBalance),
    returnPct: session.startingBalance > 0 ? ((equity - session.startingBalance) / session.startingBalance) * 100 : 0,
    openPositions: session.positions.map((position) => {
      const market = session.markets[position.symbol];
      const estimatedLiquidation = session.mode !== "live_paper" ? null : liquidationEstimateFor(session, position, now);
      return {
        ...position,
        unrealized: unrealizedOf(session, position, now),
        mark: market && !incompatibleMarket(session, market) ? exitFill(position.side, market.bid, market.ask) : null,
        holdLeftMs: position.maxHoldMs == null ? null : Math.max(0, position.maxHoldMs - (now - position.openedAt)),
        estimatedLiquidation,
      };
    }),
    opportunities: session.opportunities,
    experimental: true,
    validated: false,
    ordersSent: 0,
    paidAiCalls: 0,
    exposure: roundMoney(session.positions.reduce((sum, position) => sum + position.notional, 0)),
    equityCurve: session.equityCurve,
    entryBlocks: { long: block("long"), short: block("short") },
    // Read-only UI projection of the same quote check used when a close is submitted.
    closeBlocks: Object.fromEntries(session.positions.map((position) => [position.id,
      executableQuoteProblem(session, session.markets[position.symbol], now)?.replace("신규 진입을", "청산을") ?? null])),
    fundingWarning: session.fundingDataWarning ?? null,
    liquidationWarnings: session.mode !== "live_paper" ? [] : session.positions.flatMap((position) => {
      const estimate = liquidationEstimateFor(session, position, now);
      return estimate.supported ? [] : [`${position.symbol}: ${estimate.reason}`];
    }),
  };
}
