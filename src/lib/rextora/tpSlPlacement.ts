import { getExchangeInfo, getOpenAlgoOrders } from "./binance/binanceReadOnlyService";
import { extractSymbolFilters, getSymbolInfo, normalizePrice, normalizeQuantity } from "./binance/binanceExchangeFilters";
import { placeStopLossOrder, placeTakeProfitOrder } from "./binance/binanceTradeService";
import { getRextoraSettings } from "./settings/settingsService";
import { appendAuditLog } from "./storage/auditStore";
import { noteExchangeOrderAttempt } from "./binance/exchangeOrderAttemptLedger";
import { BinanceHttpError } from "./binance/binanceHttpClient";
import type { LiveExecutionContext } from "./serverTpSlManager";
import { registerServerTpSl, clearServerTpSl } from "./serverTpSlManager";
import type { TpSlPlacementResult, TpSlPrices } from "./tpSlTypes";
import type { ArenaProtectionLegStatus } from "./scalpArena/liveSessionStore";
import type { RextoraSettings } from "./settings/settingsTypes";

export type DurableProtectionLifecycle = {
  authorize: (input: {
    symbol: string; side: "LONG" | "SHORT"; positionSide: "LONG" | "SHORT" | "BOTH";
    entryPrice: number; quantity: number; source: "percentage" | "atr"; atr: number | null;
    takeProfitPrice: number; stopLossPrice: number; pricePrecision: number;
    tpClientAlgoId: string; slClientAlgoId: string;
  }) => Promise<{ revision: number; authorizationReference: string }>;
  updateLeg: (input: { leg: "TP" | "SL"; status: ArenaProtectionLegStatus; exchangeAlgoId?: number | null; exchangeConfirmedAt?: string | null; message?: string | null; revision: number }) => Promise<void>;
  finish: (input: { status: "VERIFIED" | "UNRESOLVED"; message: string; orderIds: number[]; revision: number }) => Promise<void>;
  sessionId: string;
  actionId: string;
};

export function calculateTpSlPrices(entryPrice: number, side: "LONG" | "SHORT", atr?: number, executionSettings?: RextoraSettings): TpSlPrices {
  const settings = executionSettings ?? getRextoraSettings();
  if (settings.tpSl.useAtrBasedTpSl && atr && atr > 0) {
    const tpDistance = atr * settings.tpSl.atrTpMultiplier;
    const slDistance = atr * settings.tpSl.atrSlMultiplier;
    if (side === "LONG") {
      return {
        takeProfitPrice: entryPrice + tpDistance,
        stopLossPrice: entryPrice - slDistance,
        source: "atr"
      };
    }
    return {
      takeProfitPrice: entryPrice - tpDistance,
      stopLossPrice: entryPrice + slDistance,
      source: "atr"
    };
  }

  const tpPct = settings.tpSl.takeProfitPct / 100;
  const slPct = settings.tpSl.stopLossPct / 100;
  if (side === "LONG") {
    return {
      takeProfitPrice: entryPrice * (1 + tpPct),
      stopLossPrice: entryPrice * (1 - slPct),
      source: "percentage"
    };
  }
  return {
    takeProfitPrice: entryPrice * (1 - tpPct),
    stopLossPrice: entryPrice * (1 + slPct),
    source: "percentage"
  };
}

export async function placeServerTpSlAfterEntry(input: {
  symbol: string;
  side: "LONG" | "SHORT";
  entryPrice: number;
  quantity?: number;
  positionSide?: "LONG" | "SHORT" | "BOTH";
  atr?: number;
  context: LiveExecutionContext;
  durableLifecycle?: DurableProtectionLifecycle;
  /** Optional validated execution-owned settings; legacy callers retain shared settings behavior. */
  executionSettings?: RextoraSettings;
}): Promise<TpSlPlacementResult> {
  const settings = input.executionSettings ?? getRextoraSettings();
  const exchange = await getExchangeInfo();
  if (!exchange.ok || !exchange.data) {
    return { ok: false, symbol: input.symbol, verified: false, message: "거래소 가격·수량 규칙을 조회할 수 없어 보호 주문을 보내지 않았습니다.", failedCount: 1 };
  }
  const symbolInfo = exchange.data ? getSymbolInfo(input.symbol, exchange.data) : undefined;
  if (!symbolInfo) return { ok: false, symbol: input.symbol, verified: false, message: "해당 종목의 거래 규칙을 확인할 수 없어 보호 주문을 보내지 않았습니다.", failedCount: 1 };
  const filters = extractSymbolFilters(symbolInfo);

  const prices = calculateTpSlPrices(input.entryPrice, input.side, input.atr, settings);
  const exitSide = input.side === "LONG" ? "SELL" : "BUY";
  const tpPrice = normalizePrice(prices.takeProfitPrice, filters);
  const slPrice = normalizePrice(prices.stopLossPrice, filters);
  const clientBase = `rxt${input.context.requestId.replace(/[^A-Za-z0-9_-]/g, "").slice(-27)}`;
  const slClientAlgoId = `${clientBase}sl`;
  const tpClientAlgoId = `${clientBase}tp`;
  let revision: number | undefined;
  let tpOrderId: number | undefined;
  let slOrderId: number | undefined;
  const lifecycle = input.durableLifecycle;

  try {
    if (lifecycle) {
      const authorized = await lifecycle.authorize({
        symbol: input.symbol, side: input.side, positionSide: input.positionSide ?? "BOTH",
        entryPrice: input.entryPrice, quantity: input.quantity ?? 0, source: prices.source,
        atr: typeof input.atr === "number" && Number.isFinite(input.atr) && input.atr > 0 ? input.atr : null,
        takeProfitPrice: tpPrice, stopLossPrice: slPrice, pricePrecision: filters.pricePrecision,
        tpClientAlgoId, slClientAlgoId,
      });
      revision = authorized.revision;
      noteExchangeOrderAttempt("protection-intent-authorized", {
        event: "protection_intent_authorized", sessionId: lifecycle.sessionId,
        authorizationReference: authorized.authorizationReference, actionId: lifecycle.actionId,
        protectionRevision: revision, symbol: input.symbol, positionSide: input.positionSide ?? "BOTH",
      });
    }

    const submitLeg = async (leg: "TP" | "SL") => {
      const isTp = leg === "TP";
      const clientAlgoId = isTp ? tpClientAlgoId : slClientAlgoId;
      const orderType = isTp ? "TAKE_PROFIT_MARKET" : "STOP_MARKET";
      const stopPrice = isTp ? tpPrice : slPrice;
      const submit = isTp ? placeTakeProfitOrder : placeStopLossOrder;
      if (lifecycle && revision != null) await lifecycle.updateLeg({ leg, revision, status: "SUBMITTING" });
      noteExchangeOrderAttempt("protection-leg-submitting", {
        event: "protection_leg_submitting", sessionId: lifecycle?.sessionId,
        actionId: lifecycle?.actionId, protectionRevision: revision, symbol: input.symbol,
        positionSide: input.positionSide ?? "BOTH", leg, clientAlgoId, triggerPrice: stopPrice,
        triggerPriceType: "MARK_PRICE", status: "SUBMITTING",
      });
      try {
        const response = await submit({
          symbol: input.symbol, side: exitSide, stopPrice, positionSide: input.positionSide,
          clientAlgoId, pricePrecision: filters.pricePrecision, closePosition: true,
        }, input.context);
        const tolerance = Math.max(1e-12, 10 ** -filters.pricePrecision / 2);
        const matched = Number.isSafeInteger(response.algoId) && response.algoId > 0
          && response.clientAlgoId === clientAlgoId && response.symbol === input.symbol
          && response.orderType === orderType && response.algoStatus === "NEW"
          && response.positionSide === (input.positionSide ?? "BOTH") && response.side === exitSide
          && response.closePosition === true && Math.abs(Number(response.triggerPrice) - stopPrice) <= tolerance;
        if (!matched) {
          const message = `거래소 ${leg} 보호 주문 응답이 원 승인 파라미터와 일치하지 않습니다.`;
          if (lifecycle && revision != null) await lifecycle.updateLeg({ leg, revision, status: "UNCERTAIN", exchangeAlgoId: response.algoId > 0 ? response.algoId : null, message });
          noteExchangeOrderAttempt("protection-leg-result", { event: "protection_leg_result", sessionId: lifecycle?.sessionId, actionId: lifecycle?.actionId, protectionRevision: revision, symbol: input.symbol, positionSide: input.positionSide ?? "BOTH", leg, clientAlgoId, exchangeAlgoId: response.algoId ?? null, triggerPrice: stopPrice, triggerPriceType: "MARK_PRICE", status: "UNCERTAIN" });
          return null;
        }
        if (isTp) tpOrderId = response.algoId;
        else slOrderId = response.algoId;
        if (lifecycle && revision != null) await lifecycle.updateLeg({ leg, revision, status: "CONFIRMED", exchangeAlgoId: response.algoId, exchangeConfirmedAt: new Date().toISOString() });
        noteExchangeOrderAttempt("protection-leg-result", { event: "protection_leg_result", sessionId: lifecycle?.sessionId, actionId: lifecycle?.actionId, protectionRevision: revision, symbol: input.symbol, positionSide: input.positionSide ?? "BOTH", leg, clientAlgoId, exchangeAlgoId: response.algoId, triggerPrice: stopPrice, triggerPriceType: "MARK_PRICE", status: "CONFIRMED" });
        return response.algoId;
      } catch (error) {
        const definiteRejection = error instanceof BinanceHttpError && error.status != null && error.status >= 400 && error.status < 500 && error.status !== 408;
        const status = definiteRejection ? "REJECTED" as const : "UNCERTAIN" as const;
        const message = error instanceof Error ? error.message : `${leg} 보호 주문 제출 결과가 불확실합니다.`;
        if (lifecycle && revision != null) await lifecycle.updateLeg({ leg, revision, status, message });
        noteExchangeOrderAttempt("protection-leg-result", { event: "protection_leg_result", sessionId: lifecycle?.sessionId, actionId: lifecycle?.actionId, protectionRevision: revision, symbol: input.symbol, positionSide: input.positionSide ?? "BOTH", leg, clientAlgoId, triggerPrice: stopPrice, triggerPriceType: "MARK_PRICE", status });
        return null;
      }
    };

    // Each leg has its own durable attempt state. One failed/uncertain leg never cancels its confirmed sibling.
    await submitLeg("SL");
    await submitLeg("TP");

    const opened = await getOpenAlgoOrders(input.symbol);
    const matches = (leg: "TP" | "SL", id: number | undefined) => {
      if (!opened.ok || !opened.data) return false;
      const isTp = leg === "TP";
      return opened.data.some((order) => order.symbol === input.symbol
        && order.clientAlgoId === (isTp ? tpClientAlgoId : slClientAlgoId)
        && (id == null || order.algoId === id)
        && order.positionSide === (input.positionSide ?? "BOTH") && order.side === exitSide
        && order.orderType === (isTp ? "TAKE_PROFIT_MARKET" : "STOP_MARKET") && order.algoStatus === "NEW"
        && order.closePosition === true && Math.abs(Number(order.triggerPrice) - (isTp ? tpPrice : slPrice)) <= Math.max(1e-12, 10 ** -filters.pricePrecision / 2));
    };
    const slVerified = matches("SL", slOrderId);
    const tpVerified = matches("TP", tpOrderId);
    const verified = slVerified && tpVerified;
    if (lifecycle && revision != null && !verified) {
      if (!slVerified && slOrderId != null) await lifecycle.updateLeg({ leg: "SL", revision, status: "UNCERTAIN", exchangeAlgoId: slOrderId, message: "거래소 활성 보호 주문 목록에서 승인된 손절 주문을 확인하지 못했습니다." });
      if (!tpVerified && tpOrderId != null) await lifecycle.updateLeg({ leg: "TP", revision, status: "UNCERTAIN", exchangeAlgoId: tpOrderId, message: "거래소 활성 보호 주문 목록에서 승인된 익절 주문을 확인하지 못했습니다." });
    }
    const message = verified ? "서버 TP/SL 배치 및 거래소 활성 상태 확인 완료" : "TP/SL 보호의 일부 또는 전체 상태를 확인할 수 없습니다. 재주문하지 않고 복구 대조를 요구합니다.";
    if (lifecycle && revision != null) await lifecycle.finish({ status: verified ? "VERIFIED" : "UNRESOLVED", message, orderIds: [slOrderId, tpOrderId].filter((id): id is number => id != null), revision });
    registerServerTpSl({ symbol: input.symbol, slOrderId, tpOrderId, verified, message });
    appendAuditLog({
      type: verified ? "tpsl_placement" : "tpsl_failure", actor: "serverTpSlManager",
      message: verified ? "TP/SL placed and reconciled" : message, mode: "LIVE",
      correlationId: input.context.requestId, symbol: input.symbol,
      details: { slAlgoId: slOrderId ?? null, tpAlgoId: tpOrderId ?? null, slVerified, tpVerified, verified, protectionRevision: revision ?? null },
    });
    return { ok: verified, symbol: input.symbol, slOrderId, tpOrderId, verified, message, failedCount: verified ? 0 : 1 };
  } catch (error) {
    const message = error instanceof Error ? error.message : "TP/SL placement failed";
    if (lifecycle && revision != null) {
      await lifecycle.finish({ status: "UNRESOLVED", message, orderIds: [slOrderId, tpOrderId].filter((id): id is number => id != null), revision }).catch(() => undefined);
    }
    registerServerTpSl({ symbol: input.symbol, tpOrderId, slOrderId, verified: false, message });
    appendAuditLog({ type: "tpsl_failure", actor: "serverTpSlManager", message, mode: "LIVE", correlationId: input.context.requestId, symbol: input.symbol });
    if (settings.tpSl.fallbackCloseIfTpSlFails) appendAuditLog({ type: "tpsl_failure", actor: "serverTpSlManager", message: "fallback close triggered", mode: "LIVE", correlationId: input.context.requestId, symbol: input.symbol });
    return { ok: false, symbol: input.symbol, slOrderId, tpOrderId, verified: false, message, failedCount: 1 };
  }
}

export function simulatePaperTpSl(symbol: string): void {
  registerServerTpSl({
    symbol,
    tpOrderId: Date.now(),
    slOrderId: Date.now() + 1,
    verified: true,
    message: "PAPER TP/SL simulated"
  });
}

export function clearServerTpSlOrders(): void {
  clearServerTpSl();
}

export function normalizeLiveQuantity(symbol: string, quantity: number, exchangeInfo?: Awaited<ReturnType<typeof getExchangeInfo>>["data"]): number {
  if (!exchangeInfo) return quantity;
  const symbolInfo = getSymbolInfo(symbol, exchangeInfo);
  if (!symbolInfo) return quantity;
  return normalizeQuantity(quantity, extractSymbolFilters(symbolInfo));
}
