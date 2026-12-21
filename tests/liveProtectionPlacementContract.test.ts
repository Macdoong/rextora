import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getExchangeInfo: vi.fn(),
  getOpenAlgoOrders: vi.fn(),
  placeStopLossOrder: vi.fn(),
  placeTakeProfitOrder: vi.fn(),
  cancelAlgoOrder: vi.fn(),
  registerServerTpSl: vi.fn(),
  clearServerTpSl: vi.fn(),
  getRextoraSettings: vi.fn(),
  appendAuditLog: vi.fn(),
  noteExchangeOrderAttempt: vi.fn(),
}));

vi.mock("../src/lib/rextora/binance/binanceReadOnlyService", () => ({
  getExchangeInfo: mocks.getExchangeInfo,
  getOpenAlgoOrders: mocks.getOpenAlgoOrders,
}));
vi.mock("../src/lib/rextora/binance/binanceTradeService", () => ({
  cancelAlgoOrder: mocks.cancelAlgoOrder,
  placeStopLossOrder: mocks.placeStopLossOrder,
  placeTakeProfitOrder: mocks.placeTakeProfitOrder,
}));
vi.mock("../src/lib/rextora/serverTpSlManager", () => ({
  registerServerTpSl: mocks.registerServerTpSl,
  clearServerTpSl: mocks.clearServerTpSl,
}));
vi.mock("../src/lib/rextora/settings/settingsService", () => ({ getRextoraSettings: mocks.getRextoraSettings }));
vi.mock("../src/lib/rextora/storage/auditStore", () => ({ appendAuditLog: mocks.appendAuditLog }));
vi.mock("../src/lib/rextora/binance/exchangeOrderAttemptLedger", () => ({ noteExchangeOrderAttempt: mocks.noteExchangeOrderAttempt }));

import { calculateTpSlPrices, placeServerTpSlAfterEntry } from "../src/lib/rextora/tpSlPlacement";
import type { LiveExecutionContext } from "../src/lib/rextora/serverTpSlManager";

const context: LiveExecutionContext = {
  mode: "LIVE",
  requestId: "isolated-protection-test",
  approvedAt: "2026-01-01T00:00:00.000Z",
  liveApproved: true,
  preflightPassed: true,
  riskPassed: true,
  serverTpSlSatisfied: true,
};

describe("existing Binance protection placement contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getRextoraSettings.mockReturnValue({
      tpSl: { useAtrBasedTpSl: false, takeProfitPct: 1, stopLossPct: 0.5, fallbackCloseIfTpSlFails: false },
    });
    mocks.getExchangeInfo.mockResolvedValue({ ok: true, data: { symbols: [{
      symbol: "BTCUSDT", status: "TRADING", pricePrecision: 1, quantityPrecision: 3,
      filters: [
        { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "1000" },
        { filterType: "PRICE_FILTER", tickSize: "0.1", minPrice: "0.1", maxPrice: "1000000" },
        { filterType: "MIN_NOTIONAL", notional: "5" },
      ],
    }] } });
    const base = `rxt${context.requestId.replace(/[^A-Za-z0-9_-]/g, "").slice(-27)}`;
    mocks.placeStopLossOrder.mockImplementation(async (input: { clientAlgoId: string }) => ({ algoId: 10, clientAlgoId: input.clientAlgoId, algoType: "CONDITIONAL", orderType: "STOP_MARKET", symbol: "BTCUSDT", side: "SELL", positionSide: "BOTH", algoStatus: "NEW", triggerPrice: "99.5", closePosition: true, workingType: "MARK_PRICE" }));
    mocks.placeTakeProfitOrder.mockImplementation(async (input: { clientAlgoId: string }) => ({ algoId: 11, clientAlgoId: input.clientAlgoId, algoType: "CONDITIONAL", orderType: "TAKE_PROFIT_MARKET", symbol: "BTCUSDT", side: "SELL", positionSide: "BOTH", algoStatus: "NEW", triggerPrice: "101", closePosition: true, workingType: "MARK_PRICE" }));
    mocks.getOpenAlgoOrders.mockResolvedValue({ ok: true, data: [
      { algoId: 10, clientAlgoId: `${base}sl`, algoType: "CONDITIONAL", orderType: "STOP_MARKET", symbol: "BTCUSDT", side: "SELL", positionSide: "BOTH", algoStatus: "NEW", triggerPrice: "99.5", closePosition: true, workingType: "MARK_PRICE" },
      { algoId: 11, clientAlgoId: `${base}tp`, algoType: "CONDITIONAL", orderType: "TAKE_PROFIT_MARKET", symbol: "BTCUSDT", side: "SELL", positionSide: "BOTH", algoStatus: "NEW", triggerPrice: "101", closePosition: true, workingType: "MARK_PRICE" },
    ] });
  });

  it("uses explicit Arena TP/SL preferences for both directions without changing shared settings", () => {
    const arenaSettings = { tpSl: { useAtrBasedTpSl: false, takeProfitPct: 2, stopLossPct: 1 } } as any;
    expect(calculateTpSlPrices(100, "LONG", undefined, arenaSettings)).toEqual({ takeProfitPrice: 102, stopLossPrice: 99, source: "percentage" });
    expect(calculateTpSlPrices(100, "SHORT", undefined, arenaSettings)).toEqual({ takeProfitPrice: 98, stopLossPrice: 101, source: "percentage" });
    expect(mocks.getRextoraSettings).not.toHaveBeenCalled();
  });

  it.each(["LONG", "SHORT"] as const)("routes owner-scoped TP/SL settings into the existing %s placement workflow", async (side) => {
    const requestContext = { ...context, requestId: `arena-effective-tpsl-${side}` };
    const base = `rxt${requestContext.requestId.replace(/[^A-Za-z0-9_-]/g, "").slice(-27)}`;
    const protectionSettings = { tpSl: { useAtrBasedTpSl: false, takeProfitPct: 2, stopLossPct: 1, fallbackCloseIfTpSlFails: false } } as any;
    const exitSide = side === "LONG" ? "SELL" : "BUY";
    const stopPrice = side === "LONG" ? 99 : 101;
    const takePrice = side === "LONG" ? 102 : 98;
    mocks.placeStopLossOrder.mockImplementation(async (input: { clientAlgoId: string; stopPrice: number }) => ({
      algoId: 20, clientAlgoId: input.clientAlgoId, algoType: "CONDITIONAL", orderType: "STOP_MARKET", symbol: "BTCUSDT", side: exitSide, positionSide: "BOTH", algoStatus: "NEW", triggerPrice: String(input.stopPrice), closePosition: true, workingType: "MARK_PRICE",
    }));
    mocks.placeTakeProfitOrder.mockImplementation(async (input: { clientAlgoId: string; stopPrice: number }) => ({
      algoId: 21, clientAlgoId: input.clientAlgoId, algoType: "CONDITIONAL", orderType: "TAKE_PROFIT_MARKET", symbol: "BTCUSDT", side: exitSide, positionSide: "BOTH", algoStatus: "NEW", triggerPrice: String(input.stopPrice), closePosition: true, workingType: "MARK_PRICE",
    }));
    mocks.getOpenAlgoOrders.mockResolvedValue({ ok: true, data: [
      { algoId: 20, clientAlgoId: `${base}sl`, algoType: "CONDITIONAL", orderType: "STOP_MARKET", symbol: "BTCUSDT", side: exitSide, positionSide: "BOTH", algoStatus: "NEW", triggerPrice: String(stopPrice), closePosition: true, workingType: "MARK_PRICE" },
      { algoId: 21, clientAlgoId: `${base}tp`, algoType: "CONDITIONAL", orderType: "TAKE_PROFIT_MARKET", symbol: "BTCUSDT", side: exitSide, positionSide: "BOTH", algoStatus: "NEW", triggerPrice: String(takePrice), closePosition: true, workingType: "MARK_PRICE" },
    ] });
    const result = await placeServerTpSlAfterEntry({ symbol: "BTCUSDT", side, entryPrice: 100, positionSide: "BOTH", context: requestContext, executionSettings: protectionSettings });
    expect(result, result.message).toMatchObject({ ok: true, verified: true, slOrderId: 20, tpOrderId: 21 });
    expect(mocks.placeStopLossOrder).toHaveBeenCalledWith(expect.objectContaining({ side: exitSide, stopPrice }), requestContext);
    expect(mocks.placeTakeProfitOrder).toHaveBeenCalledWith(expect.objectContaining({ side: exitSide, stopPrice: takePrice }), requestContext);
    expect(mocks.getRextoraSettings).not.toHaveBeenCalled();
  });

  it("uses exchange-confirmed Algo IDs and verifies the matching full-position protective pair", async () => {
    const result = await placeServerTpSlAfterEntry({ symbol: "BTCUSDT", side: "LONG", entryPrice: 100, positionSide: "BOTH", context });

    expect(result).toMatchObject({ ok: true, verified: true, slOrderId: 10, tpOrderId: 11 });
    expect(mocks.placeStopLossOrder).toHaveBeenCalledWith(expect.objectContaining({
      symbol: "BTCUSDT", side: "SELL", stopPrice: 99.5, positionSide: "BOTH", clientAlgoId: expect.stringMatching(/sl$/),
    }), context);
    expect(mocks.placeTakeProfitOrder).toHaveBeenCalledWith(expect.objectContaining({
      symbol: "BTCUSDT", side: "SELL", stopPrice: 101, positionSide: "BOTH", clientAlgoId: expect.stringMatching(/tp$/),
    }), context);
    expect(mocks.registerServerTpSl).toHaveBeenCalledWith(expect.objectContaining({ symbol: "BTCUSDT", slOrderId: 10, tpOrderId: 11, verified: true }));
  });

  it("retains a confirmed first leg when the other leg fails and records partial coverage", async () => {
    mocks.placeTakeProfitOrder.mockRejectedValue(new Error("isolated TP failure"));
    const base = `rxt${context.requestId.replace(/[^A-Za-z0-9_-]/g, "").slice(-27)}`;
    mocks.getOpenAlgoOrders.mockResolvedValue({ ok: true, data: [
      { algoId: 10, clientAlgoId: `${base}sl`, algoType: "CONDITIONAL", orderType: "STOP_MARKET", symbol: "BTCUSDT", side: "SELL", positionSide: "BOTH", algoStatus: "NEW", triggerPrice: "99.5", closePosition: true, workingType: "MARK_PRICE" },
    ] });

    const result = await placeServerTpSlAfterEntry({ symbol: "BTCUSDT", side: "LONG", entryPrice: 100, positionSide: "BOTH", context });

    expect(result).toMatchObject({ ok: false, verified: false });
    expect(result.slOrderId).toBe(10);
    expect(result.tpOrderId).toBeUndefined();
    expect(mocks.cancelAlgoOrder).not.toHaveBeenCalled();
    expect(mocks.getOpenAlgoOrders).toHaveBeenCalledWith("BTCUSDT");
  });

  it("durably authorizes exact prices before either exchange leg and persists independent transitions", async () => {
    const lifecycle = {
      sessionId: "arena-live-isolated",
      actionId: context.requestId,
      authorize: vi.fn().mockResolvedValue({ revision: 3, authorizationReference: "approved-ref" }),
      updateLeg: vi.fn().mockResolvedValue(undefined),
      finish: vi.fn().mockResolvedValue(undefined),
    };
    const stopOrder = mocks.placeStopLossOrder;
    const takeOrder = mocks.placeTakeProfitOrder;
    const result = await placeServerTpSlAfterEntry({
      symbol: "BTCUSDT", side: "LONG", entryPrice: 100, quantity: 2, positionSide: "BOTH", context, durableLifecycle: lifecycle,
    });

    expect(result).toMatchObject({ verified: true, slOrderId: 10, tpOrderId: 11 });
    expect(lifecycle.authorize).toHaveBeenCalledWith(expect.objectContaining({
      symbol: "BTCUSDT", side: "LONG", positionSide: "BOTH", entryPrice: 100, quantity: 2,
      takeProfitPrice: 101, stopLossPrice: 99.5, tpClientAlgoId: expect.stringMatching(/tp$/), slClientAlgoId: expect.stringMatching(/sl$/),
    }));
    expect(lifecycle.authorize.mock.invocationCallOrder[0]).toBeLessThan(stopOrder.mock.invocationCallOrder[0]!);
    expect(stopOrder.mock.invocationCallOrder[0]).toBeLessThan(takeOrder.mock.invocationCallOrder[0]!);
    expect(lifecycle.updateLeg.mock.calls.map(([item]) => [item.leg, item.status])).toEqual([
      ["SL", "SUBMITTING"], ["SL", "CONFIRMED"], ["TP", "SUBMITTING"], ["TP", "CONFIRMED"],
    ]);
    expect(lifecycle.finish).toHaveBeenCalledWith(expect.objectContaining({ status: "VERIFIED", revision: 3, orderIds: [10, 11] }));
  });

  it("does not submit any protection if durable intent storage fails", async () => {
    const lifecycle = {
      sessionId: "arena-live-isolated",
      actionId: context.requestId,
      authorize: vi.fn().mockRejectedValue(new Error("isolated durable write failure")),
      updateLeg: vi.fn(),
      finish: vi.fn(),
    };
    const result = await placeServerTpSlAfterEntry({
      symbol: "BTCUSDT", side: "LONG", entryPrice: 100, quantity: 2, positionSide: "BOTH", context, durableLifecycle: lifecycle,
    });
    expect(result).toMatchObject({ ok: false, verified: false });
    expect(mocks.placeStopLossOrder).not.toHaveBeenCalled();
    expect(mocks.placeTakeProfitOrder).not.toHaveBeenCalled();
    expect(lifecycle.finish).not.toHaveBeenCalled();
  });
});
