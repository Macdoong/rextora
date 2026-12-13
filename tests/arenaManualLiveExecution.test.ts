import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  gate: vi.fn(),
  acquire: vi.fn(),
  release: vi.fn(),
  context: vi.fn(),
  managerState: vi.fn(),
  registerProtection: vi.fn(),
  status: vi.fn(),
  settings: vi.fn(),
  apiRestrictions: vi.fn(),
  account: vi.fn(),
  configuration: vi.fn(),
  capability: vi.fn(),
  positionMode: vi.fn(),
  positions: vi.fn(),
  symbolConfiguration: vi.fn(),
  exchange: vi.fn(),
  markIndex: vi.fn(),
  place: vi.fn(),
  query: vi.fn(),
  placeProtection: vi.fn(),
  sync: vi.fn(),
  market: vi.fn(),
  risk: vi.fn(),
  audit: vi.fn(),
  changeLeverage: vi.fn(),
  changeMargin: vi.fn(),
  cancelOrders: vi.fn(),
}));

vi.mock("../src/lib/rextora/liveSafetyGate", () => ({ evaluateLiveSafetyGate: mocks.gate, evaluateLiveSafetyGateAsync: mocks.gate }));
vi.mock("../src/lib/rextora/serverTpSlManager", () => ({
  acquireExecutionLock: mocks.acquire,
  releaseExecutionLock: mocks.release,
  createLiveExecutionContext: mocks.context,
  getServerTpSlState: mocks.managerState,
  registerServerTpSl: mocks.registerProtection,
  setLiveExecutionStatus: mocks.status,
  validateServerTpSlRequired: vi.fn(() => ({ ok: true })),
}));
vi.mock("../src/lib/rextora/settings/settingsService", () => ({ getRextoraSettings: mocks.settings }));
vi.mock("../src/lib/rextora/config", () => ({ getConfig: () => ({ binance: { testnet: false } }) }));
vi.mock("../src/lib/rextora/riskManager", () => ({ getRiskStatus: mocks.risk }));
vi.mock("../src/lib/rextora/binance/binanceReadOnlyService", () => ({
  getFuturesAccountInfoReadOnly: mocks.account,
  getBinanceApiRestrictionsReadOnly: mocks.apiRestrictions,
  getFuturesAccountConfigurationReadOnly: mocks.configuration,
  getFuturesTradingCapabilityReadOnly: mocks.capability,
  getPositionModeReadOnly: mocks.positionMode,
  getPositionRisk: mocks.positions,
  getFuturesSymbolConfigurationReadOnly: mocks.symbolConfiguration,
  getExchangeInfo: mocks.exchange,
  getPremiumIndex: mocks.markIndex,
  getOpenAlgoOrders: vi.fn(),
}));
vi.mock("../src/lib/rextora/binance/binanceTradeService", () => ({
  placeMarketOrder: mocks.place,
  queryOrder: mocks.query,
  changeLeverage: mocks.changeLeverage,
  changeMarginType: mocks.changeMargin,
  cancelAllFuturesOrders: mocks.cancelOrders,
  cancelAlgoOrder: vi.fn(),
  placeStopLossOrder: vi.fn(),
  placeTakeProfitOrder: vi.fn(),
}));
vi.mock("../src/lib/rextora/tpSlPlacement", () => ({
  calculateTpSlPrices: vi.fn(() => ({ takeProfitPrice: 50500, stopLossPrice: 49750, source: "percentage" })),
  clearServerTpSlOrders: vi.fn(),
  normalizeLiveQuantity: (_symbol: string, quantity: number) => Math.floor(quantity * 1000) / 1000,
  placeServerTpSlAfterEntry: mocks.placeProtection,
}));
vi.mock("../src/lib/rextora/positionSyncService", () => ({ syncPositionsFromBinance: mocks.sync }));
vi.mock("../src/lib/rextora/marketDataStore", () => ({ getMarketDataSnapshot: mocks.market }));
vi.mock("../src/lib/rextora/storage/auditStore", () => ({ appendAuditLog: mocks.audit }));
vi.mock("../src/lib/rextora/learningLogger", () => ({ appendLearningEntry: vi.fn() }));
vi.mock("../src/lib/rextora/learningEngine", () => ({ recordTradeOutcome: vi.fn() }));
vi.mock("../src/lib/rextora/telegramOperation", () => ({
  notifyLiveEntrySuccess: vi.fn(), notifyLiveEntryAttempt: vi.fn(), notifyLiveOrderError: vi.fn(),
  notifyLiveTpSlFailure: vi.fn(), notifyLiveTpSlPlaced: vi.fn(),
}));
vi.mock("../src/lib/rextora/runtimeState", () => ({ markEmergencyStop: vi.fn() }));
vi.mock("../src/lib/rextora/live/liveApprovalTarget", () => ({ evaluateLiveStartApprovalGate: vi.fn() }));
vi.mock("../src/lib/rextora/strategyLiveApproval", () => ({ getStrategyLiveApprovalState: vi.fn() }));
vi.mock("../src/lib/rextora/live/liveExecutionTarget", () => ({ resolveLiveExecutionTarget: vi.fn() }));

import { executeLiveManualEntry } from "../src/lib/rextora/liveExecutionEngine";

describe("Arena manual Live entry transport contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.gate.mockResolvedValue({ passed: true, blockedReasons: [] });
    mocks.acquire.mockReturnValue(true);
    mocks.context.mockReturnValue({ mode: "LIVE", requestId: "manual-contract", approvedAt: new Date(0).toISOString(), liveApproved: true, preflightPassed: true, riskPassed: true, serverTpSlSatisfied: true });
    mocks.managerState.mockReturnValue({ active: false, failedCount: 0 });
    mocks.settings.mockReturnValue({
      trading: { allowLiveTrading: true, liveTradingEnabled: true, maxLeverage: 3, defaultLeverage: 2, marginType: "ISOLATED" },
      risk: { riskSettingsConfirmed: true, maxDailyLossPct: -5, maxTotalLossPct: -10, maxConsecutiveLosses: 3, maxTradesPerDay: 20, maxPositionNotionalUsdt: 500, maxPositionSizePct: 3, maxPositions: 3 },
      market: { allowedSymbols: ["BTCUSDT"], excludedSymbols: [] },
      execution: { positionSizeMode: "FIXED_USDT", fixedOrderUsdt: 50, defaultLeverage: 2, maxConcurrentPositions: 3, closePositionOnTpSlFailure: false },
      tpSl: { serverTpSlRequired: true, closePositionIfTpSlFails: false, fallbackCloseIfTpSlFails: false },
    });
    mocks.risk.mockReturnValue({ dailyLossPct: 0, totalLossPct: 0, consecutiveLosses: 0, dailyTrades: 0 });
    mocks.account.mockResolvedValue({ ok: true, data: { availableBalance: "10000" } });
    mocks.apiRestrictions.mockResolvedValue({ ok: true, data: { enableFutures: true, enableReading: true, ipRestrict: true } });
    mocks.configuration.mockResolvedValue({ ok: true, data: { canTrade: true, dualSidePosition: false } });
    mocks.capability.mockResolvedValue({ ok: true, data: { canTrade: true, accountConfigurationCanTrade: true, accountV2CanTrade: null, contradictory: false, dualSidePosition: false, multiAssetsMargin: false } });
    mocks.positionMode.mockResolvedValue({ ok: true, data: { dualSidePosition: false } });
    mocks.positions.mockResolvedValue({ ok: true, data: [{ symbol: "BTCUSDT", positionAmt: "0", leverage: "2", marginType: "isolated", positionSide: "BOTH" }] });
    mocks.symbolConfiguration.mockResolvedValue({ ok: true, data: { symbol: "BTCUSDT", marginType: "ISOLATED", isAutoAddMargin: false, leverage: 2, maxNotionalValue: "250000" } });
    mocks.exchange.mockResolvedValue({ ok: true, data: { symbols: [{ symbol: "BTCUSDT", status: "TRADING", pricePrecision: 2, quantityPrecision: 3, filters: [
      { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "1000" },
      { filterType: "MARKET_LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "120" },
      { filterType: "PRICE_FILTER", tickSize: "0.01" },
      { filterType: "MIN_NOTIONAL", notional: "5" },
    ] }] } });
    mocks.markIndex.mockResolvedValue({ ok: true, data: { symbol: "BTCUSDT", markPrice: "50000", time: Date.now() } });
    mocks.market.mockReturnValue({ source: "real", stale: false, coins: [{ symbol: "BTCUSDT", price: 50000 }] });
    mocks.place.mockResolvedValue({ orderId: 77, clientOrderId: "rxtmmanualcontract1", status: "FILLED", executedQty: "0.001", avgPrice: "50000" });
    mocks.query.mockRejectedValue(new Error("not found"));
    mocks.placeProtection.mockResolvedValue({ ok: true, verified: true, slOrderId: 10, tpOrderId: 11, message: "verified" });
    mocks.sync.mockResolvedValue({ ok: true });
  });

  it("sends a manual LONG through existing Binance order and verified protection services without strategy approval", async () => {
    const result = await executeLiveManualEntry({ symbol: "BTCUSDT", direction: "LONG", requestId: "manual-contract-1001" });
    expect(result).toMatchObject({ ok: true, mode: "LIVE", execution: { symbol: "BTCUSDT", direction: "LONG", orderId: 77, status: "FILLED", quantity: 0.001, averagePrice: 50000, protection: "verified" } });
    expect(mocks.place).toHaveBeenCalledWith(expect.objectContaining({ symbol: "BTCUSDT", side: "BUY", positionSide: "BOTH", newOrderRespType: "RESULT" }), expect.objectContaining({ requestId: "manual-contract-1001" }));
    expect(mocks.placeProtection).toHaveBeenCalledWith(expect.objectContaining({ symbol: "BTCUSDT", side: "LONG", entryPrice: 50000, positionSide: "BOTH", context: expect.any(Object) }));
    expect(mocks.changeLeverage).not.toHaveBeenCalled();
    expect(mocks.changeMargin).not.toHaveBeenCalled();
    expect(mocks.cancelOrders).not.toHaveBeenCalled();
  });

  it("does not submit an order when accountConfig capability explicitly denies trading", async () => {
    mocks.capability.mockResolvedValue({ ok: true, data: { canTrade: false, accountConfigurationCanTrade: false, accountV2CanTrade: false, contradictory: false, dualSidePosition: false, multiAssetsMargin: false } });
    const result = await executeLiveManualEntry({ symbol: "BTCUSDT", direction: "LONG", requestId: "manual-denied-capability" });
    expect(result.ok).toBe(false);
    expect(mocks.place).not.toHaveBeenCalled();
  });

  it("blocks Arena entry when read-only API-key Futures permission is disabled or unavailable", async () => {
    mocks.apiRestrictions.mockResolvedValueOnce({ ok: true, data: { enableFutures: false, enableReading: true, ipRestrict: true } });
    const disabled = await executeLiveManualEntry({ symbol: "BTCUSDT", direction: "LONG", requestId: "arena-api-disabled", sessionIdentity: { ownerUserId: "owner", sessionId: "session", accountBindingHash: "binding" } });
    expect(disabled.ok).toBe(false);
    expect(disabled.message).toContain("enableFutures=false");
    expect(mocks.place).not.toHaveBeenCalled();

    mocks.apiRestrictions.mockResolvedValueOnce({ ok: false, data: undefined });
    const unknown = await executeLiveManualEntry({ symbol: "BTCUSDT", direction: "SHORT", requestId: "arena-api-unknown", sessionIdentity: { ownerUserId: "owner", sessionId: "session", accountBindingHash: "binding" } });
    expect(unknown.ok).toBe(false);
    expect(unknown.message).toContain("ORDER_PERMISSION_UNVERIFIED");
    expect(mocks.place).not.toHaveBeenCalled();
  });

  it("uses symbolConfig for a flat symbol when positionRisk omits zero-position rows", async () => {
    mocks.positions.mockResolvedValue({ ok: true, data: [] });
    const result = await executeLiveManualEntry({ symbol: "BTCUSDT", direction: "LONG", requestId: "manual-flat-symbol-config" });
    expect(result.ok).toBe(true);
    expect(mocks.symbolConfiguration).toHaveBeenCalledWith("BTCUSDT");
    expect(mocks.place).toHaveBeenCalledOnce();
  });

  it("blocks entry when symbolConfig cannot confirm current exchange leverage and margin mode", async () => {
    mocks.symbolConfiguration.mockResolvedValue({ ok: false, data: undefined, message: "unavailable" });
    const result = await executeLiveManualEntry({ symbol: "BTCUSDT", direction: "LONG", requestId: "manual-missing-symbol-config" });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("레버리지");
    expect(mocks.place).not.toHaveBeenCalled();
  });

  it.each(["LONG", "SHORT"] as const)("blocks %s exposure when the authoritative Live gate rejects new entry", async (direction) => {
    mocks.gate.mockResolvedValue({ passed: false, blockedReasons: ["서버 실전 거래 승인(REXTORA_LIVE_APPROVED)이 꺼져 있습니다."] });
    const result = await executeLiveManualEntry({ symbol: "BTCUSDT", direction, requestId: `manual-server-approval-${direction}` });
    expect(result.ok).toBe(false);
    expect(result.blockedReasons).toContain("서버 실전 거래 승인(REXTORA_LIVE_APPROVED)이 꺼져 있습니다.");
    expect(mocks.place).not.toHaveBeenCalled();
  });

  it.each(["LONG", "SHORT"] as const)("passes Arena-owned order sizing, leverage and TP/SL context to the existing %s execution path", async (direction) => {
    const executionSettings = structuredClone(mocks.settings()) as any;
    executionSettings.execution.fixedOrderUsdt = 150;
    executionSettings.execution.defaultLeverage = 2;
    executionSettings.trading.defaultLeverage = 2;
    executionSettings.tpSl.takeProfitPct = 1.25;
    executionSettings.tpSl.stopLossPct = 0.75;
    executionSettings.tpSl.useAtrBasedTpSl = true;
    executionSettings.tpSl.atrTpMultiplier = 1.8;
    executionSettings.tpSl.atrSlMultiplier = 1.1;
    const result = await executeLiveManualEntry({
      symbol: "BTCUSDT", direction, requestId: `arena-context-${direction}`, executionSettings,
    });
    expect(result.ok).toBe(true);
    expect(mocks.place).toHaveBeenCalledWith(expect.objectContaining({ quantity: 0.003, side: direction === "LONG" ? "BUY" : "SELL" }), expect.any(Object));
    expect(mocks.placeProtection).toHaveBeenCalledWith(expect.objectContaining({
      side: direction, executionSettings: expect.objectContaining({
        execution: expect.objectContaining({ fixedOrderUsdt: 150, defaultLeverage: 2 }),
        tpSl: expect.objectContaining({ takeProfitPct: 1.25, stopLossPct: 0.75, useAtrBasedTpSl: true, atrTpMultiplier: 1.8, atrSlMultiplier: 1.1 }),
      }),
    }));
  });

  it("rejects over-limit manual notional before any exchange order call", async () => {
    mocks.settings.mockReturnValue({
      trading: { allowLiveTrading: true, liveTradingEnabled: true, maxLeverage: 3, defaultLeverage: 2, marginType: "ISOLATED" },
      market: { allowedSymbols: ["BTCUSDT"], excludedSymbols: [] },
      execution: { positionSizeMode: "FIXED_USDT", fixedOrderUsdt: 600, defaultLeverage: 2, maxConcurrentPositions: 3 },
      risk: { riskSettingsConfirmed: true, maxDailyLossPct: -5, maxTotalLossPct: -10, maxConsecutiveLosses: 3, maxTradesPerDay: 20, maxPositionNotionalUsdt: 500, maxPositionSizePct: 3, maxPositions: 3 },
      tpSl: { serverTpSlRequired: true, closePositionIfTpSlFails: false, fallbackCloseIfTpSlFails: false },
    });
    const result = await executeLiveManualEntry({ symbol: "BTCUSDT", direction: "SHORT", requestId: "manual-contract-1002" });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("주문 크기");
    expect(mocks.place).not.toHaveBeenCalled();
  });

  it("keeps the 3% available-balance notional cap on actual entry", async () => {
    mocks.account.mockResolvedValue({ ok: true, data: { availableBalance: "75.07324432" } });
    const result = await executeLiveManualEntry({ symbol: "BTCUSDT", direction: "LONG", requestId: "manual-balance-cap-1" });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("주문 크기");
    expect(mocks.place).not.toHaveBeenCalled();
  });

  it("rejects a step-rounded market order that falls below Binance MIN_NOTIONAL", async () => {
    mocks.market.mockReturnValue({ source: "real", stale: false, coins: [{ symbol: "BTCUSDT", price: 47_500 }] });
    mocks.exchange.mockResolvedValue({ ok: true, data: { symbols: [{ symbol: "BTCUSDT", status: "TRADING", pricePrecision: 2, quantityPrecision: 3, filters: [
      { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "1000" },
      { filterType: "MARKET_LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "120" },
      { filterType: "PRICE_FILTER", minPrice: "556.8", maxPrice: "4529764", tickSize: "0.1" },
      { filterType: "MIN_NOTIONAL", notional: "50" },
    ] }] } });
    mocks.markIndex.mockResolvedValue({ ok: true, data: { symbol: "BTCUSDT", markPrice: "47500", time: Date.now() } });
    const result = await executeLiveManualEntry({ symbol: "BTCUSDT", direction: "LONG", requestId: "manual-min-notional-1" });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("최소 명목");
    expect(mocks.place).not.toHaveBeenCalled();
  });

  it("blocks entry when the saved leverage differs from exchange state without mutating account settings", async () => {
    mocks.settings.mockReturnValue({
      trading: { allowLiveTrading: true, liveTradingEnabled: true, maxLeverage: 3, defaultLeverage: 3, marginType: "ISOLATED" },
      risk: { riskSettingsConfirmed: true, maxDailyLossPct: -5, maxTotalLossPct: -10, maxConsecutiveLosses: 3, maxTradesPerDay: 20, maxPositionNotionalUsdt: 500, maxPositionSizePct: 3, maxPositions: 3 },
      market: { allowedSymbols: ["BTCUSDT"], excludedSymbols: [] },
      execution: { positionSizeMode: "FIXED_USDT", fixedOrderUsdt: 50, defaultLeverage: 3, maxConcurrentPositions: 3 },
      tpSl: { serverTpSlRequired: true, closePositionIfTpSlFails: false, fallbackCloseIfTpSlFails: false },
    });
    const result = await executeLiveManualEntry({ symbol: "BTCUSDT", direction: "LONG", requestId: "manual-config-mismatch-1" });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("요청 레버리지");
    expect(mocks.place).not.toHaveBeenCalled();
    expect(mocks.changeLeverage).not.toHaveBeenCalled();
  });

  it("blocks entry when the saved margin mode differs from Binance state", async () => {
    mocks.settings.mockReturnValue({
      trading: { allowLiveTrading: true, liveTradingEnabled: true, maxLeverage: 3, defaultLeverage: 2, marginType: "CROSSED" },
      risk: { riskSettingsConfirmed: true, maxDailyLossPct: -5, maxTotalLossPct: -10, maxConsecutiveLosses: 3, maxTradesPerDay: 20, maxPositionNotionalUsdt: 500, maxPositionSizePct: 3, maxPositions: 3 },
      market: { allowedSymbols: ["BTCUSDT"], excludedSymbols: [] },
      execution: { positionSizeMode: "FIXED_USDT", fixedOrderUsdt: 50, defaultLeverage: 2, maxConcurrentPositions: 3 },
      tpSl: { serverTpSlRequired: true, closePositionIfTpSlFails: false, fallbackCloseIfTpSlFails: false },
    });
    const result = await executeLiveManualEntry({ symbol: "BTCUSDT", direction: "SHORT", requestId: "manual-config-mismatch-2" });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("증거금 방식");
    expect(mocks.place).not.toHaveBeenCalled();
    expect(mocks.changeMargin).not.toHaveBeenCalled();
  });

  it("queries the same client order ID after a transport timeout and does not resubmit", async () => {
    mocks.place.mockRejectedValue(new Error("timeout"));
    mocks.query.mockRejectedValue(new Error("still unavailable"));
    const result = await executeLiveManualEntry({ symbol: "BTCUSDT", direction: "SHORT", requestId: "manual-contract-1003" });
    expect(result).toMatchObject({ ok: false, execution: { status: "UNCERTAIN", direction: "SHORT" } });
    expect(mocks.query).toHaveBeenCalledWith("BTCUSDT", { origClientOrderId: expect.any(String) }, expect.any(Object));
    expect(mocks.place).toHaveBeenCalledTimes(1);
  });
});
