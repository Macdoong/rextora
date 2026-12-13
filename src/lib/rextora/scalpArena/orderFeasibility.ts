export type MarketOrderConstraints = {
  minQuantity: number;
  maxQuantity: number;
  quantityStep: number;
  minNotional: number;
};

export type OrderFeasibilityInput = {
  orderSizeMode: "FIXED_USDT" | "BALANCE_PERCENT";
  fixedOrderNotional: number;
  orderSizePercent: number;
  availableBalance: number | null;
  maxPositionNotional: number;
  maxPositionBalancePercent: number;
  requestedLeverage: number;
  referencePrice: number | null;
  markPrice: number | null;
  constraints: MarketOrderConstraints | null;
};

export type OrderFeasibility = {
  status: "feasible" | "blocked" | "unavailable";
  requestedNotional: number | null;
  availableBalance: number | null;
  balanceNotionalCeiling: number | null;
  effectiveMaximumNotional: number | null;
  quantityAtRequestedNotional: number | null;
  roundedRequestedNotional: number | null;
  minimumQuantity: number | null;
  minimumFeasibleNotional: number | null;
  grossInitialMarginEstimate: number | null;
  reasons: string[];
};

function isPositiveFinite(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isNonNegativeFinite(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function floorToStep(value: number, step: number, origin: number): number {
  const precision = Math.max(0, (step.toString().split(".")[1] ?? "").length);
  if (value < origin) return 0;
  return Number((origin + Math.floor((value - origin) / step + 1e-12) * step).toFixed(precision));
}

function ceilToStep(value: number, step: number, origin: number): number {
  const precision = Math.max(0, (step.toString().split(".")[1] ?? "").length);
  return Number((origin + Math.ceil((value - origin) / step - 1e-12) * step).toFixed(precision));
}

export function calculateArenaOrderFeasibility(input: OrderFeasibilityInput): OrderFeasibility {
  const reasons: string[] = [];
  const accountValid = isNonNegativeFinite(input.availableBalance);
  const referenceValid = isPositiveFinite(input.referencePrice);
  const markValid = isPositiveFinite(input.markPrice);
  const rulesValid = Boolean(input.constraints
    && isPositiveFinite(input.constraints.minQuantity)
    && isPositiveFinite(input.constraints.maxQuantity)
    && isPositiveFinite(input.constraints.quantityStep)
    && isPositiveFinite(input.constraints.minNotional)
    && input.constraints.maxQuantity >= input.constraints.minQuantity);
  if (!accountValid) reasons.push("거래소 인증 가용 잔액을 읽을 수 없습니다.");
  if (!referenceValid) reasons.push("진입 기준 시장 가격을 확인할 수 없습니다.");
  if (!markValid) reasons.push("시장가 최소 명목 검증에 필요한 Binance mark price를 확인할 수 없습니다.");
  if (!rulesValid) reasons.push("BTCUSDT 시장가 심볼 규칙을 완전하게 읽지 못했습니다.");
  if (!accountValid || !referenceValid || !markValid || !rulesValid || !input.constraints) {
    return {
      status: "unavailable", requestedNotional: null, availableBalance: input.availableBalance,
      balanceNotionalCeiling: null, effectiveMaximumNotional: null, quantityAtRequestedNotional: null,
      roundedRequestedNotional: null, minimumQuantity: null, minimumFeasibleNotional: null,
      grossInitialMarginEstimate: null, reasons,
    };
  }

  const availableBalance = input.availableBalance!;
  const referencePrice = input.referencePrice!;
  const markPrice = input.markPrice!;
  const constraints = input.constraints;
  const requestedNotional = input.orderSizeMode === "BALANCE_PERCENT"
    ? availableBalance * input.orderSizePercent / 100
    : input.fixedOrderNotional;
  const balanceNotionalCeiling = availableBalance * input.maxPositionBalancePercent / 100;
  const effectiveMaximumNotional = Math.min(input.maxPositionNotional, balanceNotionalCeiling);
  const { minQuantity, maxQuantity, quantityStep, minNotional } = constraints;
  const rawRequestedQuantity = requestedNotional / referencePrice;
  const quantityAtRequestedNotional = floorToStep(rawRequestedQuantity, quantityStep, minQuantity);
  const roundedRequestedNotional = quantityAtRequestedNotional * referencePrice;
  const minRequiredByNotional = minNotional / markPrice;
  const minimumQuantity = ceilToStep(Math.max(minQuantity, minRequiredByNotional), quantityStep, minQuantity);
  const minimumFeasibleNotional = minimumQuantity <= maxQuantity ? minimumQuantity * referencePrice : null;
  const grossInitialMarginEstimate = isPositiveFinite(input.requestedLeverage) ? requestedNotional / input.requestedLeverage : null;

  if (!Number.isFinite(requestedNotional) || requestedNotional <= 0) reasons.push("요청 주문 명목 금액이 유효하지 않습니다.");
  if (requestedNotional > effectiveMaximumNotional) reasons.push("요청 주문 명목 금액이 최대 명목 또는 잔액 비율 한도를 초과합니다.");
  if (minimumQuantity > maxQuantity) reasons.push("거래소 최소 주문 조건을 만족하는 수량이 시장가 최대 수량을 초과합니다.");
  if (minimumFeasibleNotional != null && minimumFeasibleNotional > effectiveMaximumNotional) reasons.push("거래소 최소 시장가 주문 금액이 허용된 애플리케이션 주문 한도를 초과합니다.");
  if (quantityAtRequestedNotional < minQuantity || quantityAtRequestedNotional > maxQuantity) reasons.push("주문 수량이 Binance MARKET_LOT_SIZE 범위를 벗어납니다.");
  if (quantityAtRequestedNotional * markPrice < minNotional) reasons.push("수량 단계 내림 후 시장가 최소 명목 조건을 충족하지 못합니다.");
  if (grossInitialMarginEstimate == null) reasons.push("요청 레버리지를 확인할 수 없어 예상 초기증거금을 계산할 수 없습니다.");
  else if (grossInitialMarginEstimate > availableBalance) reasons.push("요청 레버리지 기준 단순 예상 초기증거금이 가용 잔액을 초과합니다.");

  return {
    status: reasons.length ? "blocked" : "feasible", requestedNotional, availableBalance,
    balanceNotionalCeiling, effectiveMaximumNotional, quantityAtRequestedNotional, roundedRequestedNotional,
    minimumQuantity, minimumFeasibleNotional, grossInitialMarginEstimate, reasons,
  };
}
