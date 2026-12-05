import type { LiveExecutionContext } from "../serverTpSlManager";
import { getServerTpSlState } from "../serverTpSlManager";

import { evaluateLiveSafetyGate } from "../liveSafetyGate";

import { noteExchangeOrderAttempt } from "./exchangeOrderAttemptLedger";
import { signedRequest } from "./binanceHttpClient";

import { toDecimalString } from "./binanceSigner";

import type { BinanceAlgoOrderResponse, BinanceOrderResponse, BinanceOrderSide, BinanceOrderType } from "./binanceTypes";



const ORDER_PATH = ["/fapi", "/v1", "/order"].join("");

const ALGO_ORDER_PATH = ["/fapi", "/v1", "/algoOrder"].join("");

const LEVERAGE_PATH = ["/fapi", "/v1", "/leverage"].join("");

const MARGIN_TYPE_PATH = ["/fapi", "/v1", "/marginType"].join("");



export class LiveTradeBlockedError extends Error {

  constructor(message: string, public readonly blockedReasons: string[]) {

    super(message);

    this.name = "LiveTradeBlockedError";

  }

}



function assertLiveContext(
  context: LiveExecutionContext | undefined,
  attemptedMutation?: string,
): LiveExecutionContext {
  const blockMutation = (message: string, blockedReasons: string[]): never => {
    if (attemptedMutation) {
      noteExchangeOrderAttempt(`blocked:${attemptedMutation}`);
    }
    throw new LiveTradeBlockedError(message, blockedReasons);
  };

  if (!context) {

    return blockMutation("LiveExecutionContext가 필요합니다.", ["LiveExecutionContext missing"]);

  }

  if (context.mode !== "LIVE") {

    return blockMutation("PAPER 모드에서는 Binance trade endpoint를 호출할 수 없습니다.", ["PAPER must NEVER call Binance trade endpoints"]);

  }

  if (!context.emergency) {

    const gate = evaluateLiveSafetyGate({
      mode: "LIVE",
      operatorLiveStartRequested: true,
      executionInProgress: true,
      ...(context.closeOnly ? { fatalOnly: true, closeOnly: true } : {}),
    });

    if (!gate.passed) {

      return blockMutation("LIVE 안전 게이트 미통과", gate.blockedReasons);

    }

    if (!context.liveApproved || !context.preflightPassed || !context.riskPassed) {

      return blockMutation("LIVE 실행 컨텍스트 검증 실패", ["live context validation failed"]);

    }

    if (!context.serverTpSlSatisfied) {

      return blockMutation("서버 TP/SL 요구사항 미충족", ["server TP/SL required"]);

    }

  }

  return context;

}



export interface PlaceOrderInput {

  symbol: string;

  side: BinanceOrderSide;

  type: BinanceOrderType;

  quantity: number;

  price?: number;

  stopPrice?: number;

  reduceOnly?: boolean;

  closePosition?: boolean;
  positionSide?: "LONG" | "SHORT" | "BOTH";
  newClientOrderId?: string;
  newOrderRespType?: "ACK" | "RESULT";

  quantityPrecision?: number;

  pricePrecision?: number;

}



export async function placeFuturesOrder(input: PlaceOrderInput, context?: LiveExecutionContext): Promise<BinanceOrderResponse> {

  assertLiveContext(context, `POST:${ORDER_PATH}`);
  if (context?.closeOnly) {
    const oneWayClose = input.positionSide === "BOTH" && input.reduceOnly === true && input.closePosition !== true;
    const hedgeClose = input.positionSide === "LONG" && input.side === "SELL" && input.reduceOnly !== true
      || input.positionSide === "SHORT" && input.side === "BUY" && input.reduceOnly !== true;
    if (input.type !== "MARKET" || !(oneWayClose || hedgeClose) || !(input.quantity > 0) || !Number.isFinite(input.quantity)) {
      throw new LiveTradeBlockedError("close-only 컨텍스트는 확인된 포지션을 줄이는 시장가 주문만 허용합니다.", ["close-only order contract failed"]);
    }
  }

  const params: Record<string, string | number | boolean> = {

    symbol: input.symbol,

    side: input.side,

    type: input.type

  };

  if (!input.closePosition) {
    params.quantity = toDecimalString(input.quantity, input.quantityPrecision ?? 3);
  }

  if (input.price !== undefined) params.price = toDecimalString(input.price, input.pricePrecision ?? 2);

  if (input.stopPrice !== undefined) params.stopPrice = toDecimalString(input.stopPrice, input.pricePrecision ?? 2);

  if (input.reduceOnly) params.reduceOnly = true;

  if (input.positionSide) params.positionSide = input.positionSide;

  if (input.newClientOrderId) params.newClientOrderId = input.newClientOrderId;

  if (input.newOrderRespType) params.newOrderRespType = input.newOrderRespType;

  if (input.closePosition) params.closePosition = true;



  return signedRequest<BinanceOrderResponse>("POST", ORDER_PATH, params);

}



export async function placeMarketOrder(input: Omit<PlaceOrderInput, "type" | "price">, context?: LiveExecutionContext): Promise<BinanceOrderResponse> {

  return placeFuturesOrder({ ...input, type: "MARKET" }, context);

}



export async function placeLimitOrder(input: PlaceOrderInput, context?: LiveExecutionContext): Promise<BinanceOrderResponse> {

  return placeFuturesOrder({ ...input, type: "LIMIT" }, context);

}



export async function cancelFuturesOrder(symbol: string, orderId: number, context?: LiveExecutionContext): Promise<BinanceOrderResponse> {

  if (context?.closeOnly) throw new LiveTradeBlockedError("close-only 컨텍스트에서는 일반 주문 취소를 허용하지 않습니다.", ["close-only cannot cancel regular orders"]);
  assertLiveContext(context, `DELETE:${ORDER_PATH}`);

  return signedRequest<BinanceOrderResponse>("DELETE", ORDER_PATH, { symbol, orderId });

}



export async function cancelAllFuturesOrders(symbol: string, context?: LiveExecutionContext): Promise<unknown> {

  if (context?.closeOnly) throw new LiveTradeBlockedError("close-only 컨텍스트에서는 전체 미체결 주문 취소를 허용하지 않습니다.", ["close-only cannot cancel all orders"]);
  assertLiveContext(context, `DELETE:${["/fapi", "/v1", "/allOpenOrders"].join("")}`);

  return signedRequest("DELETE", ["/fapi", "/v1", "/allOpenOrders"].join(""), { symbol });

}



export async function changeLeverage(symbol: string, leverage: number, context?: LiveExecutionContext): Promise<unknown> {

  if (context?.closeOnly) throw new LiveTradeBlockedError("close-only 컨텍스트에서는 레버리지를 변경할 수 없습니다.", ["close-only cannot change leverage"]);
  assertLiveContext(context, `POST:${LEVERAGE_PATH}`);

  return signedRequest("POST", LEVERAGE_PATH, { symbol, leverage: Math.floor(leverage) });

}



export async function changeMarginType(symbol: string, marginType: "ISOLATED" | "CROSSED", context?: LiveExecutionContext): Promise<unknown> {

  if (context?.closeOnly) throw new LiveTradeBlockedError("close-only 컨텍스트에서는 마진 모드를 변경할 수 없습니다.", ["close-only cannot change margin type"]);
  assertLiveContext(context, `POST:${MARGIN_TYPE_PATH}`);

  return signedRequest("POST", MARGIN_TYPE_PATH, { symbol, marginType });

}



export async function queryOrder(symbol: string, order: number | { origClientOrderId: string }, context?: LiveExecutionContext): Promise<BinanceOrderResponse> {
  assertLiveContext(context);
  const { signedGet } = await import("./binanceHttpClient");
  return signedGet<BinanceOrderResponse>(ORDER_PATH, { symbol, ...(typeof order === "number" ? { orderId: order } : order) });
}



export interface TpSlOrderInput {

  symbol: string;

  side: BinanceOrderSide;

  stopPrice: number;

  closePosition?: boolean;

  positionSide?: "LONG" | "SHORT" | "BOTH";

  clientAlgoId?: string;

  quantity?: number;

  pricePrecision?: number;

}



export async function placeStopLossOrder(input: TpSlOrderInput, context?: LiveExecutionContext): Promise<BinanceAlgoOrderResponse> {

  if (context?.closeOnly && !(context.protectionRecovery === true && context.protectionAuthorizationReference && Number.isSafeInteger(context.protectionRevision))) {
    throw new LiveTradeBlockedError("close-only 컨텍스트에서는 원 승인 의도에 따른 TP/SL 복구만 허용됩니다.", ["close-only protection authorization missing"]);
  }
  if (context?.protectionRecovery && (!context.closeOnly || !context.protectionAuthorizationReference || !Number.isSafeInteger(context.protectionRevision))) {
    throw new LiveTradeBlockedError("보호 복구 권한 참조가 유효하지 않습니다.", ["protection recovery context invalid"]);
  }
  assertLiveContext(context, `POST:${ALGO_ORDER_PATH}`);

  return signedRequest<BinanceAlgoOrderResponse>("POST", ALGO_ORDER_PATH, {

    algoType: "CONDITIONAL",

    symbol: input.symbol,

    side: input.side,

    type: "STOP_MARKET",

    triggerPrice: toDecimalString(input.stopPrice, input.pricePrecision ?? 2),

    closePosition: input.closePosition ?? true,

    positionSide: input.positionSide ?? "BOTH",

    clientAlgoId: input.clientAlgoId,

    workingType: "MARK_PRICE"

  });

}



export async function placeTakeProfitOrder(input: TpSlOrderInput, context?: LiveExecutionContext): Promise<BinanceAlgoOrderResponse> {

  if (context?.closeOnly && !(context.protectionRecovery === true && context.protectionAuthorizationReference && Number.isSafeInteger(context.protectionRevision))) {
    throw new LiveTradeBlockedError("close-only 컨텍스트에서는 원 승인 의도에 따른 TP/SL 복구만 허용됩니다.", ["close-only protection authorization missing"]);
  }
  if (context?.protectionRecovery && (!context.closeOnly || !context.protectionAuthorizationReference || !Number.isSafeInteger(context.protectionRevision))) {
    throw new LiveTradeBlockedError("보호 복구 권한 참조가 유효하지 않습니다.", ["protection recovery context invalid"]);
  }
  assertLiveContext(context, `POST:${ALGO_ORDER_PATH}`);

  return signedRequest<BinanceAlgoOrderResponse>("POST", ALGO_ORDER_PATH, {

    algoType: "CONDITIONAL",

    symbol: input.symbol,

    side: input.side,

    type: "TAKE_PROFIT_MARKET",

    triggerPrice: toDecimalString(input.stopPrice, input.pricePrecision ?? 2),

    closePosition: input.closePosition ?? true,

    positionSide: input.positionSide ?? "BOTH",

    clientAlgoId: input.clientAlgoId,

    workingType: "MARK_PRICE"

  });

}



export async function placeStopMarket(input: TpSlOrderInput, context?: LiveExecutionContext): Promise<BinanceAlgoOrderResponse> {

  return placeStopLossOrder(input, context);

}



export async function placeTakeProfitMarket(input: TpSlOrderInput, context?: LiveExecutionContext): Promise<BinanceAlgoOrderResponse> {

  return placeTakeProfitOrder(input, context);

}

export async function cancelAlgoOrder(input: { algoId?: number; clientAlgoId?: string }, context?: LiveExecutionContext): Promise<unknown> {
  if (context?.closeOnly) {
    const state = getServerTpSlState();
    const managedIds = new Set([state.tpOrderId, state.slOrderId].filter((id): id is number => typeof id === "number"));
    const managedClientId = typeof input.clientAlgoId === "string" && /^rxt[A-Za-z0-9_-]{1,32}(?:sl|tp)$/.test(input.clientAlgoId);
    if (!(input.algoId && managedIds.has(input.algoId)) && !managedClientId) {
      throw new LiveTradeBlockedError("close-only 컨텍스트에서는 Rextora가 추적하는 보호주문만 취소할 수 있습니다.", ["close-only algo cancellation is not tracked"]);
    }
  }
  assertLiveContext(context, `DELETE:${ALGO_ORDER_PATH}`);
  if (!input.algoId && !input.clientAlgoId) throw new Error("algoId or clientAlgoId is required");
  return signedRequest("DELETE", ALGO_ORDER_PATH, input);
}


