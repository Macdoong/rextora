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
  account: vi.fn(),
  configuration: vi.fn(),
  positionMode: vi.fn(),
  positions: vi.fn(),
  exchange: vi.fn(),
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
  getFuturesAccountConfigurationReadOnly: mocks.configuration,
  getPositionModeReadOnly: mocks.positionMode,
  getPositionRisk: mocks.positions,
  getExchangeInfo: mocks.exchange,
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
      trading: { allowLiveTrading: true, liveTradingEnabled: true, maxLeverage: 3 },
      risk: { riskSettingsConfirmed: true, maxDailyLossPct: -5, maxTotalLossPct: -10, maxConsecutiveLosses: 3, maxTradesPerDay: 20, maxPositionNotionalUsdt: 500, maxPositionSizePct: 3, maxPositions: 3 },
      market: { allowedSymbols: ["BTCUSDT"], excludedSymbols: [] },
      execution: { positionSizeMode: "FIXED_USDT", fixedOrderUsdt: 50, maxConcurrentPositions: 3, closePositionOnTpSlFailure: false },
      tpSl: { serverTpSlRequired: true, closePositionIfTpSlFails: false, fallbackCloseIfTpSlFails: false },
    });
    mocks.risk.mockReturnValue({ dailyLossPct: 0, totalLossPct: 0, consecutiveLosses: 0, dailyTrades: 0 });
    mocks.account.mockResolvedValue({ ok: true, data: { canTrade: true, availableBalance: "10000" } });
    mocks.configuration.mockResolvedValue({ ok: true, data: { canTrade: true, dualSidePosition: false } });
    mocks.positionMode.mockResolvedValue({ ok: true, data: { dualSidePosition: false } });
    mocks.positions.mockResolvedValue({ ok: true, data: [{ symbol: "BTCUSDT", positionAmt: "0", leverage: "2", positionSide: "BOTH" }] });
    mocks.exchange.mockResolvedValue({ ok: true, data: { symbols: [{ symbol: "BTCUSDT", status: "TRADING", pricePrecision: 2, quantityPrecision: 3, filters: [
      { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001" },
      { filterType: "PRICE_FILTER", tickSize: "0.01" },
      { filterType: "MIN_NOTIONAL", notional: "5" },
    ] }] } });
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

  it("rejects over-limit manual notional before any exchange order call", async () => {
    mocks.settings.mockReturnValue({
      trading: { allowLiveTrading: true, liveTradingEnabled: true, maxLeverage: 3 },
      market: { allowedSymbols: ["BTCUSDT"], excludedSymbols: [] },
      execution: { positionSizeMode: "FIXED_USDT", fixedOrderUsdt: 600, maxConcurrentPositions: 3 },
      risk: { riskSettingsConfirmed: true, maxDailyLossPct: -5, maxTotalLossPct: -10, maxConsecutiveLosses: 3, maxTradesPerDay: 20, maxPositionNotionalUsdt: 500, maxPositionSizePct: 3, maxPositions: 3 },
      tpSl: { serverTpSlRequired: true, closePositionIfTpSlFails: false, fallbackCloseIfTpSlFails: false },
    });
    const result = await executeLiveManualEntry({ symbol: "BTCUSDT", direction: "SHORT", requestId: "manual-contract-1002" });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("주문 크기");
    expect(mocks.place).not.toHaveBeenCalled();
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
