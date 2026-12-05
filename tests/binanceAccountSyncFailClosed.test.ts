import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  hasBinanceCredentials: vi.fn(),
  getBalance: vi.fn(),
  getAccount: vi.fn(),
  getExchangeInfo: vi.fn(),
  getOpenOrders: vi.fn(),
  getPositionRisk: vi.fn(),
  getServerTime: vi.fn(),
  updateAccount: vi.fn(),
  updateOrders: vi.fn(),
  appendAuditLog: vi.fn(),
}));

vi.mock("../src/lib/rextora/env", () => ({ hasBinanceCredentials: mocked.hasBinanceCredentials }));
vi.mock("../src/lib/rextora/binance/binanceReadOnlyService", () => ({
  getFuturesAccountBalanceReadOnly: mocked.getBalance,
  getFuturesAccountInfoReadOnly: mocked.getAccount,
  getExchangeInfo: mocked.getExchangeInfo,
  getOpenOrders: mocked.getOpenOrders,
  getPositionRisk: mocked.getPositionRisk,
  getServerTime: mocked.getServerTime,
}));
vi.mock("../src/lib/rextora/accountStateStore", () => ({
  updateAccountFromBinance: mocked.updateAccount,
  updateOpenOrders: mocked.updateOrders,
}));
vi.mock("../src/lib/rextora/storage/auditStore", () => ({ appendAuditLog: mocked.appendAuditLog }));

import { syncOpenOrders } from "../src/lib/rextora/orderSyncService";
import { syncPositionsFromBinance, verifyBinanceReadiness } from "../src/lib/rextora/positionSyncService";

describe("Binance account synchronization fails closed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.hasBinanceCredentials.mockReturnValue(false);
    mocked.getBalance.mockResolvedValue({ ok: false, data: undefined, message: "unavailable" });
    mocked.getAccount.mockResolvedValue({ ok: false, data: undefined });
    mocked.getExchangeInfo.mockResolvedValue({ ok: true, data: {} });
    mocked.getOpenOrders.mockResolvedValue({ ok: false, data: undefined, message: "unavailable" });
    mocked.getPositionRisk.mockResolvedValue({ ok: false, data: undefined, message: "unavailable" });
    mocked.getServerTime.mockResolvedValue({ ok: true, data: { serverTime: Date.now() } });
  });

  it("does not represent missing credentials as zero positions or zero open orders", async () => {
    await expect(syncPositionsFromBinance()).resolves.toMatchObject({ ok: false, count: 0 });
    await expect(syncOpenOrders()).resolves.toMatchObject({ ok: false, count: 0 });
    expect(mocked.updateAccount).not.toHaveBeenCalled();
    expect(mocked.updateOrders).not.toHaveBeenCalled();
    await expect(verifyBinanceReadiness()).resolves.toMatchObject({ balanceOk: false, accountOk: false, message: "Binance readiness incomplete" });
  });

  it("leaves the current account snapshot untouched when any authoritative read is unavailable", async () => {
    mocked.hasBinanceCredentials.mockReturnValue(true);
    mocked.getBalance.mockResolvedValue({ ok: true, data: [{ asset: "USDT", balance: "100", availableBalance: "80" }] });
    mocked.getPositionRisk.mockResolvedValue({ ok: false, data: undefined, message: "position unavailable" });
    await expect(syncPositionsFromBinance()).resolves.toMatchObject({ ok: false, count: 0 });
    expect(mocked.updateAccount).not.toHaveBeenCalled();
  });

  it("only replaces the snapshot from complete authenticated balance and position data", async () => {
    mocked.hasBinanceCredentials.mockReturnValue(true);
    const positions = [{ symbol: "BTCUSDT", positionAmt: "0.01", entryPrice: "50000", markPrice: "50100", unRealizedProfit: "1", leverage: "3", positionSide: "BOTH" }];
    mocked.getBalance.mockResolvedValue({ ok: true, data: [{ asset: "USDT", balance: "100", availableBalance: "80" }] });
    mocked.getPositionRisk.mockResolvedValue({ ok: true, data: positions });
    await expect(syncPositionsFromBinance()).resolves.toMatchObject({ ok: true, count: 1 });
    expect(mocked.updateAccount).toHaveBeenCalledWith({ balanceUsdt: 100, availableBalanceUsdt: 80, positions, source: "polling" });
  });
});
