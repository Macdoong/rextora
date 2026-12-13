import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  evaluateLiveSafetyGate: vi.fn(),
  evaluateLiveSafetyGateAsync: vi.fn(),
  evaluateLiveStartApprovalGate: vi.fn(),
  getStrategyLiveApprovalState: vi.fn(),
  resolveLiveExecutionTarget: vi.fn(),
  validateServerTpSlRequired: vi.fn(),
  createLiveExecutionContext: vi.fn(),
  placeMarketOrder: vi.fn(),
  cancelAllFuturesOrders: vi.fn(),
  changeLeverage: vi.fn(),
  changeMarginType: vi.fn(),
  getMarketDataSnapshot: vi.fn(),
  getExchangeInfo: vi.fn(),
  getFuturesAccountInfoReadOnly: vi.fn(),
  getFuturesAccountConfigurationReadOnly: vi.fn(),
  getFuturesTradingCapabilityReadOnly: vi.fn(),
  getPositionModeReadOnly: vi.fn(),
  getPositionRisk: vi.fn(),
  getOpenAlgoOrders: vi.fn(),
  syncPositionsFromBinance: vi.fn(),
  cancelAlgoOrder: vi.fn(),
  queryOrder: vi.fn(),
  getServerTpSlState: vi.fn(),
  clearServerTpSlOrders: vi.fn(),
  getRextoraSettings: vi.fn(),
  appendAuditLog: vi.fn(),
}));

vi.mock("../src/lib/rextora/liveSafetyGate", () => ({
  evaluateLiveSafetyGate: mocks.evaluateLiveSafetyGate,
  evaluateLiveSafetyGateAsync: mocks.evaluateLiveSafetyGateAsync,
}));
vi.mock("../src/lib/rextora/live/liveApprovalTarget", () => ({
  evaluateLiveStartApprovalGate: mocks.evaluateLiveStartApprovalGate,
}));
vi.mock("../src/lib/rextora/strategyLiveApproval", () => ({
  getStrategyLiveApprovalState: mocks.getStrategyLiveApprovalState,
}));
vi.mock("../src/lib/rextora/live/liveExecutionTarget", () => ({
  resolveLiveExecutionTarget: mocks.resolveLiveExecutionTarget,
}));
vi.mock("../src/lib/rextora/serverTpSlManager", () => ({
  acquireExecutionLock: vi.fn(() => true),
  createLiveExecutionContext: mocks.createLiveExecutionContext,
  releaseExecutionLock: vi.fn(),
  registerServerTpSl: vi.fn(),
  getServerTpSlState: mocks.getServerTpSlState,
  setLiveExecutionStatus: vi.fn(),
  validateServerTpSlRequired: mocks.validateServerTpSlRequired,
}));
vi.mock("../src/lib/rextora/binance/binanceTradeService", () => ({
  cancelAllFuturesOrders: mocks.cancelAllFuturesOrders,
  changeLeverage: mocks.changeLeverage,
  changeMarginType: mocks.changeMarginType,
  placeMarketOrder: mocks.placeMarketOrder,
  cancelAlgoOrder: mocks.cancelAlgoOrder,
  queryOrder: mocks.queryOrder,
}));
vi.mock("../src/lib/rextora/binance/binanceReadOnlyService", () => ({
  getExchangeInfo: mocks.getExchangeInfo,
  getFuturesAccountInfoReadOnly: mocks.getFuturesAccountInfoReadOnly,
  getFuturesAccountConfigurationReadOnly: mocks.getFuturesAccountConfigurationReadOnly,
  getFuturesTradingCapabilityReadOnly: mocks.getFuturesTradingCapabilityReadOnly,
  getPositionModeReadOnly: mocks.getPositionModeReadOnly,
  getPositionRisk: mocks.getPositionRisk,
  getOpenAlgoOrders: mocks.getOpenAlgoOrders,
}));
vi.mock("../src/lib/rextora/positionSyncService", () => ({
  syncPositionsFromBinance: mocks.syncPositionsFromBinance,
}));
vi.mock("../src/lib/rextora/tpSlPlacement", () => ({
  calculateTpSlPrices: vi.fn(),
  clearServerTpSlOrders: mocks.clearServerTpSlOrders,
  normalizeLiveQuantity: vi.fn(),
  placeServerTpSlAfterEntry: vi.fn(),
}));
vi.mock("../src/lib/rextora/marketDataStore", () => ({
  getMarketDataSnapshot: mocks.getMarketDataSnapshot,
}));
vi.mock("../src/lib/rextora/settings/settingsService", () => ({
  getRextoraSettings: mocks.getRextoraSettings,
}));
vi.mock("../src/lib/rextora/storage/auditStore", () => ({
  appendAuditLog: mocks.appendAuditLog,
}));

import { balancePercentOrderNotional, executeLiveEntry, executeLiveExit } from "../src/lib/rextora/liveExecutionEngine";

describe("existing Live exit contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveLiveExecutionTarget.mockReturnValue({ ok: true, message: "target ready" });
    mocks.evaluateLiveStartApprovalGate.mockReturnValue({ ok: true, message: "approval ready" });
    mocks.getStrategyLiveApprovalState.mockReturnValue({});
    mocks.evaluateLiveSafetyGate.mockReturnValue({
      passed: true,
      blockedReasons: [],
      checklist: {},
      status: "LIVE_READY",
    });
    mocks.evaluateLiveSafetyGateAsync.mockResolvedValue({
      passed: true,
      blockedReasons: [],
      checklist: {},
      status: "LIVE_READY",
    });
    mocks.validateServerTpSlRequired.mockReturnValue({ ok: true, message: "protection ready" });
    mocks.getRextoraSettings.mockReturnValue({
      execution: { defaultLeverage: 1, positionSizeMode: "FIXED_USDT", fixedOrderUsdt: 25 },
      trading: { defaultLeverage: 1, marginType: "ISOLATED" },
    });
    mocks.getExchangeInfo.mockResolvedValue({ ok: true, data: { symbols: [] } });
    mocks.getFuturesAccountInfoReadOnly.mockResolvedValue({ ok: false, data: null, message: "unavailable" });
    mocks.createLiveExecutionContext.mockReturnValue({
      mode: "LIVE",
      requestId: "isolated-live-test",
      approvedAt: "2026-01-01T00:00:00.000Z",
      liveApproved: true,
      preflightPassed: true,
      riskPassed: true,
      serverTpSlSatisfied: true,
    });
  });

  it("does not submit an order when the authoritative account has no open position", async () => {
    mocks.getFuturesTradingCapabilityReadOnly.mockResolvedValue({ ok: true, data: { canTrade: true, accountConfigurationCanTrade: true, accountV2CanTrade: true, contradictory: false, dualSidePosition: false, multiAssetsMargin: false } });
    mocks.getPositionModeReadOnly.mockResolvedValue({ ok: true, data: { dualSidePosition: false } });
    mocks.getPositionRisk.mockResolvedValue({ ok: true, data: [] });

    const result = await executeLiveExit("BTCUSDT");

    expect(result).toMatchObject({
      ok: true,
      mode: "LIVE",
      serviceState: "live-ready",
    });
    expect(result.message).toContain("종료할 실제 포지션이 없습니다");
    expect(mocks.placeMarketOrder).not.toHaveBeenCalled();
    expect(mocks.cancelAlgoOrder).not.toHaveBeenCalled();
    expect(mocks.changeLeverage).not.toHaveBeenCalled();
    expect(mocks.changeMarginType).not.toHaveBeenCalled();
  });

  it("closes the live one-way position with reduceOnly and verifies flat state before canceling its protection", async () => {
    mocks.getFuturesTradingCapabilityReadOnly.mockResolvedValue({ ok: true, data: { canTrade: true, accountConfigurationCanTrade: true, accountV2CanTrade: true, contradictory: false, dualSidePosition: false, multiAssetsMargin: false } });
    mocks.getPositionModeReadOnly.mockResolvedValue({ ok: true, data: { dualSidePosition: false } });
    mocks.getPositionRisk
      .mockResolvedValueOnce({ ok: true, data: [{ symbol: "BTCUSDT", positionAmt: "0.25", positionSide: "BOTH" }] })
      .mockResolvedValueOnce({ ok: true, data: [{ symbol: "BTCUSDT", positionAmt: "0", positionSide: "BOTH" }] });
    mocks.placeMarketOrder.mockResolvedValue({ orderId: 42, clientOrderId: "rxtcloseisolated-live-test", symbol: "BTCUSDT", status: "FILLED", side: "SELL", type: "MARKET", origQty: "0.25", executedQty: "0.25", avgPrice: "98000", price: "0" });
    mocks.getOpenAlgoOrders.mockResolvedValueOnce({ ok: true, data: [
      { algoId: 20, clientAlgoId: "sl-old", algoType: "CONDITIONAL", orderType: "STOP_MARKET", symbol: "BTCUSDT", side: "SELL", positionSide: "BOTH", algoStatus: "NEW", triggerPrice: "89000", closePosition: true },
      { algoId: 21, clientAlgoId: "sl", algoType: "CONDITIONAL", orderType: "STOP_MARKET", symbol: "BTCUSDT", side: "SELL", positionSide: "BOTH", algoStatus: "NEW", triggerPrice: "90000", closePosition: true },
      { algoId: 22, clientAlgoId: "other", algoType: "CONDITIONAL", orderType: "STOP_MARKET", symbol: "ETHUSDT", side: "SELL", positionSide: "BOTH", algoStatus: "NEW", triggerPrice: "2000", closePosition: true },
    ] }).mockResolvedValueOnce({ ok: true, data: [] });
    mocks.syncPositionsFromBinance.mockResolvedValue({ ok: true, count: 0 });
    mocks.getServerTpSlState.mockReturnValue({ symbol: "BTCUSDT", active: true, tpOrderId: 21, slOrderId: 20 });

    const result = await executeLiveExit("BTCUSDT");

    expect(result).toMatchObject({ ok: true, serviceState: "live-ready" });
    expect(mocks.placeMarketOrder).toHaveBeenCalledWith(expect.objectContaining({
      symbol: "BTCUSDT", side: "SELL", quantity: 0.25, positionSide: "BOTH", reduceOnly: true,
      newClientOrderId: expect.any(String), newOrderRespType: "RESULT",
    }), expect.objectContaining({ mode: "LIVE" }));
    expect(mocks.cancelAlgoOrder).toHaveBeenCalledTimes(2);
    expect(mocks.cancelAlgoOrder).toHaveBeenCalledWith({ algoId: 21 }, expect.anything());
    expect(mocks.cancelAllFuturesOrders).not.toHaveBeenCalled();
    expect(mocks.clearServerTpSlOrders).toHaveBeenCalledOnce();
    expect(mocks.syncPositionsFromBinance).toHaveBeenCalledOnce();
  });

  it("uses the hedge positionSide without reduceOnly and never retries an uncertain order", async () => {
    mocks.getFuturesTradingCapabilityReadOnly.mockResolvedValue({ ok: true, data: { canTrade: true, accountConfigurationCanTrade: true, accountV2CanTrade: true, contradictory: false, dualSidePosition: true, multiAssetsMargin: false } });
    mocks.getPositionModeReadOnly.mockResolvedValue({ ok: true, data: { dualSidePosition: true } });
    mocks.getPositionRisk
      .mockResolvedValueOnce({ ok: true, data: [{ symbol: "BTCUSDT", positionAmt: "-0.1", positionSide: "SHORT" }] })
      .mockResolvedValueOnce({ ok: true, data: [{ symbol: "BTCUSDT", positionAmt: "0", positionSide: "SHORT" }] });
    mocks.placeMarketOrder.mockResolvedValue({ orderId: 43, clientOrderId: "rxtcloseisolated-live-test", symbol: "BTCUSDT", status: "FILLED", side: "BUY", type: "MARKET", origQty: "0.1", executedQty: "0.1", avgPrice: "97000", price: "0" });
    mocks.getOpenAlgoOrders.mockResolvedValueOnce({ ok: true, data: [
      { algoId: 20, clientAlgoId: "sl", algoType: "CONDITIONAL", orderType: "STOP_MARKET", symbol: "BTCUSDT", side: "BUY", positionSide: "SHORT", algoStatus: "NEW", triggerPrice: "99000", closePosition: true },
      { algoId: 21, clientAlgoId: "tp", algoType: "CONDITIONAL", orderType: "TAKE_PROFIT_MARKET", symbol: "BTCUSDT", side: "BUY", positionSide: "SHORT", algoStatus: "NEW", triggerPrice: "90000", closePosition: true },
    ] }).mockResolvedValueOnce({ ok: true, data: [] });
    mocks.syncPositionsFromBinance.mockResolvedValue({ ok: true, count: 0 });
    mocks.getServerTpSlState.mockReturnValue({ symbol: "BTCUSDT", active: true, tpOrderId: 21, slOrderId: 20 });

    const hedgeResult = await executeLiveExit("BTCUSDT", "SHORT");

    expect(hedgeResult.ok).toBe(true);
    expect(mocks.placeMarketOrder).toHaveBeenCalledWith(expect.objectContaining({
      symbol: "BTCUSDT", side: "BUY", quantity: 0.1, positionSide: "SHORT",
      newOrderRespType: "RESULT",
    }), expect.anything());
    expect(mocks.placeMarketOrder.mock.calls[0][0]).not.toHaveProperty("reduceOnly");

    vi.clearAllMocks();
    mocks.resolveLiveExecutionTarget.mockReturnValue({ ok: true, message: "target ready" });
    mocks.evaluateLiveStartApprovalGate.mockReturnValue({ ok: true, message: "approval ready" });
    mocks.evaluateLiveSafetyGate.mockReturnValue({ passed: true, blockedReasons: [], checklist: {}, status: "LIVE_READY" });
    mocks.validateServerTpSlRequired.mockReturnValue({ ok: true, message: "protection ready" });
    mocks.createLiveExecutionContext.mockReturnValue({ mode: "LIVE", requestId: "isolated-live-test", liveApproved: true, preflightPassed: true, riskPassed: true, serverTpSlSatisfied: true, approvedAt: "2026-01-01T00:00:00.000Z" });
    mocks.getFuturesTradingCapabilityReadOnly.mockResolvedValue({ ok: true, data: { canTrade: true, accountConfigurationCanTrade: true, accountV2CanTrade: true, contradictory: false, dualSidePosition: false, multiAssetsMargin: false } });
    mocks.getPositionModeReadOnly.mockResolvedValue({ ok: true, data: { dualSidePosition: false } });
    mocks.getPositionRisk.mockResolvedValue({ ok: true, data: [{ symbol: "BTCUSDT", positionAmt: "1", positionSide: "BOTH" }] });
    mocks.placeMarketOrder.mockResolvedValue({ orderId: 44, clientOrderId: "rxtcloseisolated-live-test", symbol: "BTCUSDT", status: "NEW", side: "SELL", type: "MARKET", origQty: "1", executedQty: "0", avgPrice: "0", price: "0" });
    mocks.queryOrder.mockRejectedValue(new Error("temporarily unavailable"));

    const uncertain = await executeLiveExit("BTCUSDT");
    expect(uncertain).toMatchObject({ ok: false, serviceState: "live-error" });
    expect(uncertain.message).toContain("재주문하지 않았습니다");
    expect(mocks.placeMarketOrder).toHaveBeenCalledOnce();
    expect(mocks.queryOrder).toHaveBeenCalledOnce();
  });

  it("reconciles a partial close and preserves protection for the remaining position", async () => {
    mocks.getFuturesTradingCapabilityReadOnly.mockResolvedValue({ ok: true, data: { canTrade: true, accountConfigurationCanTrade: true, accountV2CanTrade: true, contradictory: false, dualSidePosition: false, multiAssetsMargin: false } });
    mocks.getPositionModeReadOnly.mockResolvedValue({ ok: true, data: { dualSidePosition: false } });
    mocks.getPositionRisk
      .mockResolvedValueOnce({ ok: true, data: [{ symbol: "BTCUSDT", positionAmt: "0.5", positionSide: "BOTH" }] })
      .mockResolvedValueOnce({ ok: true, data: [{ symbol: "BTCUSDT", positionAmt: "0.2", positionSide: "BOTH" }] });
    mocks.placeMarketOrder.mockResolvedValue({ orderId: 45, clientOrderId: "rxtcloseisolated-live-test", symbol: "BTCUSDT", status: "PARTIALLY_FILLED", side: "SELL", type: "MARKET", origQty: "0.5", executedQty: "0.3", avgPrice: "98000", price: "0" });

    const result = await executeLiveExit("BTCUSDT");

    expect(result).toMatchObject({ ok: false, serviceState: "live-error" });
    expect(result.message).toContain("잔량 0.2");
    expect(mocks.cancelAlgoOrder).not.toHaveBeenCalled();
    expect(mocks.getOpenAlgoOrders).not.toHaveBeenCalled();
    expect(mocks.syncPositionsFromBinance).toHaveBeenCalledOnce();
  });

  it("blocks a close when the Live safety authorization is absent", async () => {
    mocks.evaluateLiveSafetyGate.mockReturnValue({
      passed: false,
      blockedReasons: ["설정에서 실전 거래 허용을 켜야 합니다."],
      checklist: {},
      status: "LIVE_BLOCKED",
    });

    const result = await executeLiveExit("BTCUSDT");

    expect(result).toMatchObject({ ok: false, serviceState: "live-blocked" });
    expect(mocks.getPositionRisk).not.toHaveBeenCalled();
    expect(mocks.placeMarketOrder).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "mock quote source",
      snapshot: { source: "mock", stale: false, updatedAt: Date.now(), coins: [{ symbol: "BTCUSDT", price: 100 }] },
    },
    {
      name: "stale real quote",
      snapshot: { source: "real", stale: true, updatedAt: 0, coins: [{ symbol: "BTCUSDT", price: 100 }] },
    },
    {
      name: "missing quote",
      snapshot: { source: "real", stale: false, updatedAt: Date.now(), coins: [] },
    },
  ])("blocks Live entry without a fresh real quote ($name)", async ({ snapshot }) => {
    mocks.getMarketDataSnapshot.mockReturnValue(snapshot);
    const candidate = {
      symbol: "BTCUSDT",
      direction: "롱",
      status: "진입 가능",
      costPassed: true,
      aiScore: 1,
    } as Parameters<typeof executeLiveEntry>[0];

    const result = await executeLiveEntry(candidate);

    expect(result).toMatchObject({ ok: false, mode: "LIVE", serviceState: "live-blocked" });
    expect(result.message).toContain("실제 최신 Binance 기준 시세");
    expect(mocks.getExchangeInfo).not.toHaveBeenCalled();
    expect(mocks.placeMarketOrder).not.toHaveBeenCalled();
    expect(mocks.changeLeverage).not.toHaveBeenCalled();
    expect(mocks.changeMarginType).not.toHaveBeenCalled();
  });

  it("sizes BALANCE_PERCENT from the authenticated available balance, never a 10,000 fallback", () => {
    expect(balancePercentOrderNotional(2, 2_500)).toBe(50);
    expect(balancePercentOrderNotional(2, 0)).toBeNull();
    expect(balancePercentOrderNotional(101, 2_500)).toBeNull();
  });

  it("blocks percentage sizing when authenticated account data is unavailable", async () => {
    mocks.getMarketDataSnapshot.mockReturnValue({
      source: "real",
      stale: false,
      updatedAt: Date.now(),
      coins: [{ symbol: "BTCUSDT", price: 100 }],
    });
    mocks.getRextoraSettings.mockReturnValue({
      execution: {
        defaultLeverage: 1,
        positionSizeMode: "BALANCE_PERCENT",
        positionSizePct: 2,
        fixedOrderUsdt: 25,
      },
      trading: { defaultLeverage: 1, marginType: "ISOLATED" },
    });
    const candidate = {
      symbol: "BTCUSDT",
      direction: "롱",
      status: "진입 가능",
      costPassed: true,
      aiScore: 1,
    } as Parameters<typeof executeLiveEntry>[0];

    const result = await executeLiveEntry(candidate);

    expect(result).toMatchObject({ ok: false, mode: "LIVE", serviceState: "live-blocked" });
    expect(result.message).toContain("주문 가능 잔액");
    expect(mocks.getFuturesAccountInfoReadOnly).toHaveBeenCalledOnce();
    expect(mocks.getExchangeInfo).not.toHaveBeenCalled();
    expect(mocks.placeMarketOrder).not.toHaveBeenCalled();
    expect(mocks.changeLeverage).not.toHaveBeenCalled();
  });
});
