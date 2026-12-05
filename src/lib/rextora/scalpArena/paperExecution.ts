import type { SymbolMarket } from "./types";

export type PaperExecutionStatus = "FILLED" | "PARTIALLY_FILLED" | "REJECTED";
export type PaperOrderSide = "buy" | "sell";

export type PaperMaintenanceBracket = {
  bracket: number;
  notionalFloor: number;
  notionalCap: number;
  maintMarginRatio: number;
  cum: number;
};

export type PaperLiquidationEstimate =
  | { supported: true; estimatedPrice: number; markPrice: number; markPriceAt: number; bracket: number; maintenanceRate: number; maintenanceAmount: number; state: "monitoring" | "threshold_reached"; source: "binance-account-leverage-bracket-and-public-mark"; limitation: "isolated single-position estimate; not exchange liquidation parity" }
  | { supported: false; reason: string };

/**
 * Isolated single-position estimate from Binance's account-specific tier MMR/cum.
 * It intentionally rejects unknown tiers, stale mark observations, and other margin modes.
 */
export function estimatePaperIsolatedLiquidation(input: {
  side: "long" | "short";
  quantity: number;
  entryPrice: number;
  positionMargin: number;
  accumulatedCosts: number;
  markPrice: number | null;
  markPriceAt: number | null;
  now: number;
  marginMode: "isolated" | "cross" | "portfolio";
  brackets: PaperMaintenanceBracket[] | null;
  bracketObservedAt: number | null;
  notionalCoefficient?: number | null;
  maxObservationAgeMs?: number;
}): PaperLiquidationEstimate {
  if (input.marginMode !== "isolated") return { supported: false, reason: "격리 단일 포지션만 지원합니다. 교차·포트폴리오 마진은 추정하지 않습니다." };
  if (!input.brackets?.length || input.bracketObservedAt == null) return { supported: false, reason: "인증 계정의 심볼별 Binance 유지증거금 티어가 없습니다." };
  if (input.notionalCoefficient != null && (!Number.isFinite(input.notionalCoefficient) || input.notionalCoefficient <= 0)) {
    return { supported: false, reason: "계정별 notionalCoef 응답이 유효하지 않아 유지증거금 티어를 계산할 수 없습니다." };
  }
  if (input.notionalCoefficient != null && input.notionalCoefficient !== 1) {
    return { supported: false, reason: "이 계정의 Binance 유지증거금 티어에 사용자별 notionalCoef 조정이 적용되어 있습니다. 조정 산식 검증 전까지 청산가 추정은 지원하지 않습니다." };
  }
  if (input.now < input.bracketObservedAt || input.now - input.bracketObservedAt > 60 * 60_000) return { supported: false, reason: "계정별 유지증거금 티어가 오래되어 다시 확인해야 합니다." };
  if (input.markPrice == null || input.markPriceAt == null || !(input.markPrice > 0)
    || input.now < input.markPriceAt || input.now - input.markPriceAt > (input.maxObservationAgeMs ?? 5_000)) {
    return { supported: false, reason: "현재 시각의 신선한 Binance Mark Price를 확인할 수 없습니다." };
  }
  if (![input.quantity, input.entryPrice, input.positionMargin, input.accumulatedCosts].every(Number.isFinite)
    || input.quantity <= 0 || input.entryPrice <= 0 || input.positionMargin <= 0) {
    return { supported: false, reason: "체결 수량·진입가·포지션 증거금 필드가 유효하지 않습니다." };
  }
  const walletAfterCosts = input.positionMargin - input.accumulatedCosts;
  if (!(walletAfterCosts > 0)) return { supported: false, reason: "누적 비용 반영 후 격리 지갑 잔액이 유효하지 않습니다." };
  const brackets = [...input.brackets].sort((a, b) => a.notionalFloor - b.notionalFloor);
  if (brackets.some((item) => ![
    item.notionalFloor, item.notionalCap, item.maintMarginRatio, item.cum,
  ].every(Number.isFinite) || item.notionalFloor < 0 || item.notionalCap <= item.notionalFloor
    || item.maintMarginRatio < 0 || item.maintMarginRatio >= 1 || item.cum < 0)) {
    return { supported: false, reason: "Binance 유지증거금 티어 응답이 유효하지 않습니다." };
  }
  for (const bracket of brackets) {
    const numerator = input.side === "long"
      ? input.quantity * input.entryPrice - walletAfterCosts - bracket.cum
      : walletAfterCosts + input.quantity * input.entryPrice + bracket.cum;
    const denominator = input.quantity * (input.side === "long" ? 1 - bracket.maintMarginRatio : 1 + bracket.maintMarginRatio);
    const estimatedPrice = numerator / denominator;
    const triggerNotional = input.quantity * estimatedPrice;
    if (!(estimatedPrice > 0) || !Number.isFinite(estimatedPrice)
      || triggerNotional < bracket.notionalFloor || triggerNotional > bracket.notionalCap) continue;
    const thresholdReached = input.side === "long" ? input.markPrice <= estimatedPrice : input.markPrice >= estimatedPrice;
    return {
      supported: true,
      estimatedPrice,
      markPrice: input.markPrice,
      markPriceAt: input.markPriceAt,
      bracket: bracket.bracket,
      maintenanceRate: bracket.maintMarginRatio,
      maintenanceAmount: Math.max(0, triggerNotional * bracket.maintMarginRatio - bracket.cum),
      state: thresholdReached ? "threshold_reached" : "monitoring",
      source: "binance-account-leverage-bracket-and-public-mark",
      limitation: "isolated single-position estimate; not exchange liquidation parity",
    };
  }
  return { supported: false, reason: "계산된 청산 기준 명목이 계정별 어느 유지증거금 티어에도 들어맞지 않습니다." };
}

export interface PaperFill {
  price: number;
  quantity: number;
  notional: number;
}

export interface PaperExecutionResult {
  status: PaperExecutionStatus;
  requestedQuantity: number;
  executedQuantity: number;
  remainingQuantity: number;
  fills: PaperFill[];
  averagePrice: number | null;
  referenceBid: number;
  referenceAsk: number;
  referenceMidpoint: number;
  spreadCost: number | null;
  depthSlippage: number | null;
  latencyPriceMovementCost: number | null;
  modeledLatencyMs: number | null;
  latencyAssumption: "unconfigured" | "same-snapshot" | "observed-book-at-modeled-execution-time";
  snapshotAt: number;
  availableLiquidity: number;
  reason: string | null;
}

const EPSILON = 1e-12;

/**
 * Match an immediate-or-cancel paper market order against only the observed book.
 * Any unfilled remainder is canceled; unseen levels are never extrapolated.
 */
export function executePaperMarketOrder(input: {
  market: SymbolMarket;
  side: PaperOrderSide;
  requestedQuantity: number;
  now: number;
  maxAgeMs: number;
  modeledLatencyMs?: number | null;
  requestMidpoint?: number | null;
}): PaperExecutionResult {
  const { market, side, requestedQuantity, now, maxAgeMs } = input;
  const bookAt = market.bookDepth?.receivedAt ?? market.receivedAt;
  const modeledLatencyMs = input.modeledLatencyMs ?? null;
  const latencyAssumption = modeledLatencyMs == null
    ? "unconfigured" as const
    : modeledLatencyMs === 0
      ? "same-snapshot" as const
      : "observed-book-at-modeled-execution-time" as const;
  const fallback = (reason: string): PaperExecutionResult => ({
    status: "REJECTED",
    requestedQuantity,
    executedQuantity: 0,
    remainingQuantity: requestedQuantity,
    fills: [],
    averagePrice: null,
    referenceBid: market.bid,
    referenceAsk: market.ask,
    referenceMidpoint: market.bid > 0 && market.ask > 0 ? (market.bid + market.ask) / 2 : 0,
    spreadCost: null,
    depthSlippage: null,
    latencyPriceMovementCost: null,
    modeledLatencyMs,
    latencyAssumption,
    snapshotAt: bookAt,
    availableLiquidity: 0,
    reason,
  });

  if (!(requestedQuantity > 0) || !Number.isFinite(requestedQuantity)) return fallback("요청 수량이 올바르지 않습니다.");
  if (!market.bookValid || !Number.isFinite(bookAt) || now < bookAt || now - bookAt > maxAgeMs) return fallback("호가 데이터가 없거나 오래되었습니다.");
  if (!(market.bid > 0) || !(market.ask > market.bid)) return fallback("기준 매수·매도 호가가 올바르지 않습니다.");

  const depth = market.bookDepth;
  const levels = side === "buy"
    ? (depth?.asks?.length ? depth.asks : [[market.ask, market.askQty] as [number, number]])
    : (depth?.bids?.length ? depth.bids : [[market.bid, market.bidQty] as [number, number]]);
  const ordered = levels
    .filter(([price, quantity]) => Number.isFinite(price) && price > 0 && Number.isFinite(quantity) && quantity > 0)
    .slice()
    .sort((left, right) => side === "buy" ? left[0] - right[0] : right[0] - left[0]);
  const availableLiquidity = ordered.reduce((sum, [, quantity]) => sum + quantity, 0);
  if (availableLiquidity <= 0) return { ...fallback("체결 가능한 관측 호가 잔량이 없습니다."), snapshotAt: bookAt, availableLiquidity: 0 };

  let remainingQuantity = requestedQuantity;
  const fills: PaperFill[] = [];
  for (const [price, quantity] of ordered) {
    if (remainingQuantity <= EPSILON) break;
    const filled = Math.min(remainingQuantity, quantity);
    if (!(filled > 0)) continue;
    fills.push({ price, quantity: filled, notional: price * filled });
    remainingQuantity = Math.max(0, remainingQuantity - filled);
  }
  const executedQuantity = fills.reduce((sum, fill) => sum + fill.quantity, 0);
  const executedNotional = fills.reduce((sum, fill) => sum + fill.notional, 0);
  const averagePrice = executedQuantity > 0 ? executedNotional / executedQuantity : null;
  const midpoint = (market.bid + market.ask) / 2;
  const touch = side === "buy" ? market.ask : market.bid;
  const spreadCost = averagePrice == null
    ? null
    : Math.max(0, side === "buy" ? (touch - midpoint) * executedQuantity : (midpoint - touch) * executedQuantity);
  const depthSlippage = averagePrice == null
    ? null
    : Math.max(0, side === "buy" ? executedNotional - touch * executedQuantity : touch * executedQuantity - executedNotional);
  const requestMidpoint = input.requestMidpoint;
  const latencyPriceMovementCost = modeledLatencyMs != null && modeledLatencyMs > 0
    && Number.isFinite(requestMidpoint) && requestMidpoint! > 0
    ? (side === "buy" ? midpoint - requestMidpoint! : requestMidpoint! - midpoint) * executedQuantity
    : null;

  return {
    status: executedQuantity <= EPSILON ? "REJECTED" : remainingQuantity > EPSILON ? "PARTIALLY_FILLED" : "FILLED",
    requestedQuantity,
    executedQuantity,
    remainingQuantity,
    fills,
    averagePrice,
    referenceBid: market.bid,
    referenceAsk: market.ask,
    referenceMidpoint: midpoint,
    spreadCost,
    depthSlippage,
    latencyPriceMovementCost,
    modeledLatencyMs,
    latencyAssumption,
    snapshotAt: bookAt,
    availableLiquidity,
    reason: remainingQuantity > EPSILON ? "관측된 호가 잔량에서 남은 수량은 IOC 방식으로 취소했습니다." : null,
  };
}
