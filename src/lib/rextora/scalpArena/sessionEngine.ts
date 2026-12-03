import {
  ARENA_ASSUMED_TAKER_FEE,
  ARENA_DEFAULT_BREAKEVEN_PCT,
  ARENA_DEFAULT_LEVERAGE,
  ARENA_DEFAULT_MARGIN,
  ARENA_DEFAULT_SL_RETURN_PCT,
  ARENA_DEFAULT_SYMBOLS,
  ARENA_DEFAULT_TP_RETURN_PCT,
  ARENA_DEFAULT_TRAIL_ACTIVATION_PCT,
  ARENA_FEE_LABEL,
  ARENA_MAX_WATCH,
  ARENA_MIN_WATCH,
  ARENA_STARTING_BALANCE,
  ARENA_STALE_MS,
} from "./constants";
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
  roundMoney,
  tradeFee,
} from "./money";
import type {
  ActionResult,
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
import { buildScenarioMarkets, buildVirtualMarkets } from "./virtualMarket";

const DEFAULT_RISK: RiskLimits = {
  maxLossPerTradeUsdt: 25,
  maxMarginUsdt: 500,
  maxLeverage: 5,
  maxPositions: 1,
  maxExposureUsdt: 500,
  dailyLossLimitUsdt: 200,
  maxDrawdownPct: 15,
  entriesPaused: false,
};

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
    if (!market) return sum + position.margin;
    const mark = exitFill(position.side, market.bid, market.ask);
    const gross = pricePnl(position.side, position.entryPrice, mark, position.notional);
    const exitFee = tradeFee(position.notional, session.fee.rate);
    const funding = fundingCost(
      position.side,
      position.notional,
      market.fundingRate,
      Math.max(0, now - position.openedAt),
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
}): ArenaSession {
  const symbols = sanitizeSymbols(input.symbols ?? [...ARENA_DEFAULT_SYMBOLS]);
  return {
    version: 1,
    id: `arena_${input.mode}_${input.now.toString(36)}`,
    ownerUserId: input.ownerUserId,
    mode: input.mode,
    ...(input.practice ? { practice: { ...input.practice } } : {}),
    status: "running",
    startedAt: input.now,
    endedAt: null,
    startingBalance: ARENA_STARTING_BALANCE,
    cash: ARENA_STARTING_BALANCE,
    symbols,
    selectedSymbol: symbols[0] ?? "BTCUSDT",
    orderMargin: ARENA_DEFAULT_MARGIN,
    leverage: ARENA_DEFAULT_LEVERAGE,
    tpReturnPct: ARENA_DEFAULT_TP_RETURN_PCT,
    slReturnPct: ARENA_DEFAULT_SL_RETURN_PCT,
    breakevenTriggerPct: ARENA_DEFAULT_BREAKEVEN_PCT,
    trailGapPct: 0.35,
    trailActivationPct: ARENA_DEFAULT_TRAIL_ACTIVATION_PCT,
    maxHoldMs: null,
    tpBasis: "margin",
    slBasis: "margin",
    fixture: null,
    protectionNote: null,
    lastExplanation: null,
    risk: { ...DEFAULT_RISK },
    fee: {
      rate: ARENA_ASSUMED_TAKER_FEE,
      source: "assumed",
      label: ARENA_FEE_LABEL,
    },
    positions: [],
    closed: [],
    skips: [],
    skippedOpportunityIds: [],
    opportunities: [],
    quotes: {},
    candles: {},
    markets: {},
    actionIds: [],
    actionResults: {},
    riskBreaches: 0,
    peakEquity: ARENA_STARTING_BALANCE,
    maxDrawdownPct: 0,
    lastTickMs: 0,
    connectionError: null,
    virtualSeed: input.now % 1_000_000,
    equityCurve: [{ t: input.now, equity: ARENA_STARTING_BALANCE }],
    revision: 0,
    notice: input.mode === "virtual"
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

function closePosition(
  session: ArenaSession,
  position: ArenaPosition,
  exitPrice: number,
  now: number,
  reason: CloseReason,
  fillNote: string,
): ClosedTrade {
  const market = session.markets[position.symbol];
  const gross = pricePnl(position.side, position.entryPrice, exitPrice, position.notional);
  const exitFee = tradeFee(position.notional, session.fee.rate);
  const funding = fundingCost(
    position.side,
    position.notional,
    market?.fundingRate ?? null,
    Math.max(0, now - position.openedAt),
  );
  const net = roundMoney(gross - exitFee - funding);
  session.cash = roundMoney(session.cash + position.margin + net);
  const trade: ClosedTrade = {
    id: position.id,
    symbol: position.symbol,
    side: position.side,
    entryPrice: position.entryPrice,
    exitPrice,
    margin: position.margin,
    leverage: position.leverage,
    entryFee: position.entryFee,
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
    notional: position.notional,
    entryObservation: position.entryObservation,
    ...(position.practice ? { practice: { ...position.practice } } : {}),
    favorableExcursionBps: excursionBps(position.side, position.entryPrice, position.bestPrice),
    adverseExcursionBps: excursionBps(position.side, position.entryPrice, position.worstPrice),
  };
  session.closed.push(trade);
  session.positions = session.positions.filter((item) => item.id !== position.id);
  return trade;
}

function autoManage(session: ArenaSession, now: number): void {
  const interrupted: string[] = [];
  for (const position of [...session.positions]) {
    const market = session.markets[position.symbol];
    if (!market || !market.bookValid || now - market.receivedAt > ARENA_STALE_MS) {
      interrupted.push(position.symbol);
      continue;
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
    if (!position.breakevenArmed && favorable >= position.breakevenTriggerPct) {
      position.breakevenArmed = true;
      position.slPrice = position.entryPrice;
    }
    const trailGap = position.trailGapPct;
    if (trailGap != null && trailGap > 0) {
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
      closePosition(session, position, exitQuote, now, "max_hold", "보유 시간이 끝나 호가 쪽으로 청산했습니다. 지정가에 정확히 체결됐다고 보지 않습니다.");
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
      closePosition(
        session,
        position,
        exitQuote,
        now,
        reason,
        "손절 가격에 닿은 뒤 당시 호가로 청산했습니다. 손절 가격과 체결 가격은 다를 수 있습니다.",
      );
      continue;
    }
    if (hitTp) {
      closePosition(session, position, exitQuote, now, "take_profit", "익절 가격에 닿은 뒤 당시 호가로 청산했습니다.");
    }
  }
  session.protectionNote = interrupted.length > 0
    ? `${interrupted.join(", ")} 시세가 끊겨 자동 청산을 실행하지 않았습니다. 완료된 청산으로 보지 않습니다.`
    : null;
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

function entryBlocked(session: ArenaSession): EntryBlock | null {
  if (session.status !== "running") return deny("session", "끝난 세션에는 진입할 수 없습니다.", true);
  if (session.risk.entriesPaused) return deny("session", "신규 진입이 일시 중지되어 있습니다.", true);
  const realized = session.closed.reduce((sum, trade) => sum + trade.netPnl, 0);
  if (realized <= -session.risk.dailyLossLimitUsdt) return deny("account", "하루 손실 한도에 도달해 신규 진입을 막았습니다.", true);
  if (session.maxDrawdownPct >= session.risk.maxDrawdownPct) return deny("account", "최대 낙폭 한도에 도달해 신규 진입을 막았습니다.", true);
  if (session.positions.length >= session.risk.maxPositions) return deny("position", "동시 보유 한도에 도달했습니다.", true);
  const used = session.positions.reduce((sum, position) => sum + position.margin, 0);
  if (used + session.orderMargin > session.risk.maxExposureUsdt) return deny("account", "가상 자금 노출 한도를 넘습니다.", true);
  if (session.orderMargin > session.risk.maxMarginUsdt) return deny("account", "주문 금액이 허용 한도보다 큽니다.", true);
  if (session.leverage > session.risk.maxLeverage) return deny("account", "레버리지가 허용 한도보다 큽니다.", true);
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
    session.mode === "virtual"
      ? session.fixture
        ? buildFixtureMarkets(session.fixture, session.symbols, now)
        : session.practice?.syntheticScenario
          ? buildScenarioMarkets(session.symbols, now, session.virtualSeed, session.practice.syntheticScenario, session.startedAt)
          : buildVirtualMarkets(session.symbols, now, session.virtualSeed)
      : null
  );
  if (session.mode === "virtual" && session.fixture) {
    session.notice = "시험용 가상 시세입니다. 실제 시장 데이터가 아닙니다.";
  }
  if (nextMarkets) applyMarkets(session, nextMarkets, now);
  else if (session.mode === "live_paper") {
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
  autoManage(session, now);
  rememberEquity(session, now);
  session.lastTickMs = Date.now() - started;
  return session;
}

export function assessArenaEntry(
  session: ArenaSession,
  input: { side: Side; now: number; symbol?: string },
) {
  const blocked = entryBlocked(session);
  if (blocked) return { ok: false as const, ...blocked };
  const symbol = (input.symbol ?? session.selectedSymbol).toUpperCase();
  const market = session.markets[symbol];
  const block = (input: EntryBlock) => ({ ok: false as const, ...input });
  const unavailable = quoteProblem(market, input.now);
  if (unavailable || !market) return block(deny("technical", unavailable ?? "시세가 없습니다."));
  if (isManualPractice(session) && session.mode === "live_paper" && market.source !== "binance-public") {
    return block(deny("technical", "실시간 모의매매에 사용할 공개 시세가 없습니다."));
  }
  const spread = (market.ask - market.bid) / ((market.ask + market.bid) / 2) * 10_000;
  if (spread >= 12) return block(deny("technical", "호가 간격이 넓어 진입할 수 없습니다."));
  const judgment = judgeSymbol(market, input.now, session.fee.rate);
  if (!isManualPractice(session) && judgment.direction !== input.side) {
    return block(deny("observation", "버튼을 누르는 사이 조건이 사라졌습니다. 진입하지 않았습니다."));
  }
  if (session.positions.some((position) => position.symbol === symbol)) {
    return block(deny("position", "같은 종목을 중복으로 보유하지 않습니다."));
  }
  const entryPrice = entryFill(input.side, market.bid, market.ask);
  const notional = roundMoney(session.orderMargin * session.leverage);
  const entryFee = tradeFee(notional, session.fee.rate);
  if (session.cash < session.orderMargin + entryFee) {
    return block(deny("account", "사용할 수 있는 가상 잔액이 부족합니다."));
  }
  const slPrice = targetPrice(entryPrice, input.side, session.leverage, session.slReturnPct, session.slBasis, -1);
  const tpPrice = targetPrice(entryPrice, input.side, session.leverage, session.tpReturnPct, session.tpBasis, 1);
  const stopLoss = Math.abs(Math.min(0, pricePnl(input.side, entryPrice, slPrice, notional))) + entryFee;
  if (stopLoss > session.risk.maxLossPerTradeUsdt) {
    return block(deny("account", "손절 시 예상 손실이 거래당 허용 손실보다 큽니다.", true));
  }
  return { ok: true as const, symbol, market, judgment, entryPrice, notional, entryFee, slPrice, tpPrice };
}

export function enterArena(
  session: ArenaSession,
  input: { side: Side; actionId: string; now: number; symbol?: string },
): ActionResult {
  const prior = replay(session, input.actionId);
  if (prior) return prior;
  const assessment = assessArenaEntry(session, input);
  if (!assessment.ok) {
    if (assessment.riskBreach) session.riskBreaches += 1;
    return remember(session, input.actionId, { ok: false, message: assessment.message });
  }
  const { symbol, market, judgment, entryPrice, notional, entryFee, slPrice, tpPrice } = assessment;
  const id = `arena_pos_${session.nextPositionNumber}`;
  session.nextPositionNumber += 1;
  const position: ArenaPosition = {
    id,
    symbol,
    side: input.side,
    entryPrice,
    margin: session.orderMargin,
    leverage: session.leverage,
    notional,
    entryFee,
    openedAt: input.now,
    tpPrice,
    slPrice,
    tpReturnPct: session.tpReturnPct,
    slReturnPct: session.slReturnPct,
    tpBasis: session.tpBasis,
    slBasis: session.slBasis,
    breakevenArmed: false,
    trailArmed: false,
    trailActivationArmed: false,
    breakevenTriggerPct: session.breakevenTriggerPct,
    trailGapPct: session.trailGapPct,
    trailActivationPct: session.trailActivationPct,
    initialSlPrice: slPrice,
    bestPrice: input.side === "long" ? market.bid : market.ask,
    maxHoldMs: session.maxHoldMs,
    entryReasons: isManualPractice(session) ? ["사용자가 직접 방향을 선택한 모의 진입입니다."] : judgment.reasonsMet,
    entryObservation: observationFromJudgment(judgment),
    ...(session.practice ? { practice: { ...session.practice } } : {}),
    worstPrice: input.side === "long" ? market.bid : market.ask,
    status: "open",
  };
  session.cash = roundMoney(session.cash - session.orderMargin - entryFee);
  session.positions.push(position);
  return remember(session, input.actionId, {
    ok: true,
    message: input.side === "long" ? "가상 롱에 진입했습니다." : "가상 숏에 진입했습니다.",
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
  for (const position of targets) {
    const market = session.markets[position.symbol];
    if (!market || quoteProblem(market, input.now)) continue;
    closePosition(
      session,
      position,
      exitFill(position.side, market.bid, market.ask),
      input.now,
      input.all ? "close_all" : "manual",
      "직접 청산은 당시 반대 호가에 체결된 것으로 계산합니다.",
    );
    closed += 1;
  }
  if (closed === 0) {
    return remember(session, input.actionId, {
      ok: false,
      message: "시세가 오래되어 청산하지 않았습니다. 완료된 청산으로 표시하지 않습니다.",
    });
  }
  rememberEquity(session, input.now);
  return remember(session, input.actionId, { ok: true, message: "가상 포지션을 청산했습니다." }, true);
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
    "orderMargin" | "leverage" | "tpReturnPct" | "slReturnPct" | "breakevenTriggerPct" | "trailGapPct" | "trailActivationPct" | "maxHoldMs" | "selectedSymbol" | "tpBasis" | "slBasis" | "fixture"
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
  if (patch.tpBasis) session.tpBasis = patch.tpBasis;
  if (patch.slBasis) session.slBasis = patch.slBasis;
  if (patch.fixture !== undefined) session.fixture = patch.fixture;
  if (patch.risk) session.risk = { ...session.risk, ...patch.risk };
  return { ok: true, message: "설정을 저장했습니다." };
}

export function endArena(session: ArenaSession, now: number): ArenaSession {
  if (session.status === "ended") return session;
  if (session.positions.some((position) => quoteProblem(session.markets[position.symbol], now))) return session;
  for (const position of [...session.positions]) {
    const market = session.markets[position.symbol];
    if (!market || !market.bookValid) continue;
    closePosition(
      session,
      position,
      exitFill(position.side, market.bid, market.ask),
      now,
      "close_all",
      "세션을 마치며 당시 호가로 정리했습니다.",
    );
  }
  session.status = "ended";
  session.endedAt = now;
  rememberEquity(session, now);
  return session;
}

export function arenaEquity(session: ArenaSession, now: number): number {
  return equityOf(session, now);
}

export function unrealizedOf(session: ArenaSession, position: ArenaPosition, now: number): number {
  const market = session.markets[position.symbol];
  if (!market) return 0;
  const mark = exitFill(position.side, market.bid, market.ask);
  const gross = pricePnl(position.side, position.entryPrice, mark, position.notional);
  const exitFee = tradeFee(position.notional, session.fee.rate);
  const funding = fundingCost(position.side, position.notional, market.fundingRate, Math.max(0, now - position.openedAt));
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
  openPositions: Array<ArenaPosition & { unrealized: number; mark: number | null; holdLeftMs: number | null }>;
  opportunities: Opportunity[];
  experimental: true;
  validated: false;
  ordersSent: 0;
  paidAiCalls: 0;
  exposure: number;
  equityCurve: EquityPoint[];
  entryBlocks?: Record<Side, Pick<EntryBlock, "category" | "message"> | null>;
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
      return {
        ...position,
        unrealized: unrealizedOf(session, position, now),
        mark: market ? exitFill(position.side, market.bid, market.ask) : null,
        holdLeftMs: position.maxHoldMs == null ? null : Math.max(0, position.maxHoldMs - (now - position.openedAt)),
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
  };
}
