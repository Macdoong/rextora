import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ hasCredentials: vi.fn(), signedGet: vi.fn(), publicSpotGet: vi.fn(), publicGet: vi.fn() }));
vi.mock("../src/lib/rextora/env", () => ({ hasBinanceCredentials: mocks.hasCredentials, getEnv: () => ({ BINANCE_TESTNET: false }) }));
vi.mock("../src/lib/rextora/config", () => ({ getConfig: () => ({ binance: { futuresBaseUrl: "https://fapi.binance.com" } }) }));
vi.mock("../src/lib/rextora/binance/binanceHttpClient", () => ({ signedGet: mocks.signedGet, publicSpotGet: mocks.publicSpotGet, publicGet: mocks.publicGet }));

import {
  getFuturesCommissionRateReadOnly,
  getFuturesAccountBalanceReadOnly,
  getFuturesFeeBurnStatusReadOnly,
  getFuturesFundingIncomeReadOnly,
  getFuturesLeverageBracketsReadOnly,
  getFuturesUserTradesReadOnly,
  getHistoricalSpotPriceReadOnly,
  getSpotTickerPriceReadOnly,
} from "../src/lib/rextora/binance/binanceReadOnlyService";

describe("USD-M Arena accounting read-only API contracts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.hasCredentials.mockReturnValue(true);
  });

  it("loads per-fill trade history using the signed USD-M account endpoint", async () => {
    mocks.signedGet.mockResolvedValue([{ symbol: "BTCUSDT", id: 3, orderId: 44 }]);
    const result = await getFuturesUserTradesReadOnly({ symbol: "BTCUSDT", startTime: 1000, endTime: 2000, limit: 1000 });
    expect(result.ok).toBe(true);
    expect(mocks.signedGet).toHaveBeenCalledWith("/fapi/v1/userTrades", expect.objectContaining({ symbol: "BTCUSDT", startTime: 1000, endTime: 2000, limit: 1000 }));
  });

  it("rejects trade-history windows wider than Binance's seven-day limit without a request", async () => {
    const result = await getFuturesUserTradesReadOnly({ symbol: "BTCUSDT", startTime: 0, endTime: 7 * 24 * 60 * 60_000 + 1 });
    expect(result.ok).toBe(false);
    expect(mocks.signedGet).not.toHaveBeenCalled();
  });

  it("requests only funding income, never transfers or account-wide realized PnL", async () => {
    mocks.signedGet.mockResolvedValue([]);
    await getFuturesFundingIncomeReadOnly({ startTime: 1000, endTime: 2000 });
    expect(mocks.signedGet).toHaveBeenCalledWith("/fapi/v1/income", expect.objectContaining({ incomeType: "FUNDING_FEE", startTime: 1000, endTime: 2000 }));
  });

  it("reads account-specific maintenance tiers and current rate as distinct inputs", async () => {
    mocks.signedGet.mockImplementation(async (path: string) => path.endsWith("leverageBracket")
      ? { symbol: "BTCUSDT", notionalCoef: 1.5, brackets: [{ bracket: 1, notionalFloor: 0, notionalCap: 1000, maintMarginRatio: 0.005, cum: 0 }] }
      : { symbol: "BTCUSDT", makerCommissionRate: "0.0002", takerCommissionRate: "0.0004" });
    const brackets = await getFuturesLeverageBracketsReadOnly("BTCUSDT");
    const rate = await getFuturesCommissionRateReadOnly("BTCUSDT");
    expect(brackets.data?.brackets[0]?.maintMarginRatio).toBe(0.005);
    expect(brackets.data?.notionalCoef).toBe(1.5);
    expect(rate.data?.takerCommissionRate).toBe("0.0004");
    expect(mocks.signedGet.mock.calls.map(([path]) => path)).toEqual(["/fapi/v1/leverageBracket", "/fapi/v1/commissionRate"]);
  });

  it("rejects an invalid user-specific notional coefficient", async () => {
    mocks.signedGet.mockResolvedValue({ symbol: "ETHUSDT", notionalCoef: 0, brackets: [
      { bracket: 1, notionalFloor: 0, notionalCap: 1000, maintMarginRatio: 0.005, cum: 0 },
    ] });
    const result = await getFuturesLeverageBracketsReadOnly("ETHUSDT");
    expect(result.ok).toBe(false);
  });

  it("supports Binance's array response when no symbol-specific object is returned", async () => {
    mocks.signedGet.mockResolvedValue([{ symbol: "ETHUSDT", brackets: [
      { bracket: 1, notionalFloor: 0, notionalCap: 1000, maintMarginRatio: 0.005, cum: 0 },
    ] }]);
    const result = await getFuturesLeverageBracketsReadOnly("ETHUSDT");
    expect(result.ok).toBe(true);
    expect(result.data?.brackets[0]?.bracket).toBe(1);
  });

  it("reads BNB fee-burn status with GET only and briefly caches the result", async () => {
    mocks.signedGet.mockResolvedValue({ feeBurn: true });
    const first = await getFuturesFeeBurnStatusReadOnly(100);
    const second = await getFuturesFeeBurnStatusReadOnly(200);
    expect(first.data?.feeBurn).toBe(true);
    expect(second.data?.feeBurn).toBe(true);
    expect(mocks.signedGet).toHaveBeenCalledOnce();
    expect(mocks.signedGet).toHaveBeenCalledWith("/fapi/v1/feeBurn");
  });

  it("reads the Futures BNB available balance and public BNBUSDT Spot price without mutations", async () => {
    mocks.signedGet.mockResolvedValue([{ asset: "BNB", balance: "0.5", availableBalance: "0.4", crossWalletBalance: "0.5" }]);
    mocks.publicSpotGet.mockResolvedValue({ symbol: "BNBUSDT", price: "600" });
    const balance = await getFuturesAccountBalanceReadOnly();
    const price = await getSpotTickerPriceReadOnly("BNBUSDT");
    expect(balance.data?.find((row) => row.asset === "BNB")?.availableBalance).toBe("0.4");
    expect(price.data).toEqual({ symbol: "BNBUSDT", price: 600 });
    expect(mocks.signedGet).toHaveBeenCalledWith("/fapi/v3/balance");
    expect(mocks.publicSpotGet).toHaveBeenCalledWith("/api/v3/ticker/price", { symbol: "BNBUSDT" });
  });

  it("values non-USDT commissions only from a timestamp-near Spot aggregate trade", async () => {
    mocks.publicSpotGet.mockResolvedValue([
      { a: 1, p: "601", q: "1", T: 2000 },
      { a: 2, p: "600", q: "1", T: 999 },
    ]);
    const result = await getHistoricalSpotPriceReadOnly("BNB", 1000);
    expect(result.data).toEqual({ symbol: "BNBUSDT", price: 600, tradeAt: 999 });
    expect(mocks.publicSpotGet).toHaveBeenCalledWith("/api/v3/aggTrades", expect.objectContaining({ symbol: "BNBUSDT", startTime: 0, endTime: 2000 }));
  });

  it("never contacts the authenticated endpoint without credentials", async () => {
    mocks.hasCredentials.mockReturnValue(false);
    const result = await getFuturesFeeBurnStatusReadOnly(100_000_000);
    expect(result.ok).toBe(false);
    expect(mocks.signedGet).not.toHaveBeenCalled();
  });
});
