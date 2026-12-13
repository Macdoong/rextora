import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  hasBinanceCredentials: vi.fn(),
  signedGet: vi.fn(),
  signedApiRestrictionsGet: vi.fn(),
  publicGet: vi.fn(),
}));

vi.mock("../src/lib/rextora/env", () => ({ hasBinanceCredentials: mocked.hasBinanceCredentials }));
vi.mock("../src/lib/rextora/config", () => ({ getConfig: () => ({ binance: { testnet: false } }) }));
vi.mock("../src/lib/rextora/binance/binanceHttpClient", () => ({ signedGet: mocked.signedGet, signedApiRestrictionsGet: mocked.signedApiRestrictionsGet, publicGet: mocked.publicGet }));

import {
  getFuturesAccountBalanceReadOnly,
  getFuturesAccountConfigurationReadOnly,
  getFuturesAccountInfoReadOnly,
  getBinanceApiRestrictionsReadOnly,
  getFuturesSymbolConfigurationReadOnly,
  getOpenOrders,
  getPositionRisk,
} from "../src/lib/rextora/binance/binanceReadOnlyService";

describe("Binance read-only account boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.hasBinanceCredentials.mockReturnValue(false);
  });

  it("reports unavailable without credentials and never manufactures an account snapshot", async () => {
    const [balance, account, positions, orders] = await Promise.all([
      getFuturesAccountBalanceReadOnly(), getFuturesAccountInfoReadOnly(), getPositionRisk(), getOpenOrders(), getFuturesAccountConfigurationReadOnly(), getFuturesSymbolConfigurationReadOnly("BTCUSDT"),
    ]);
    for (const result of [balance, account, positions, orders]) {
      expect(result).toMatchObject({ ok: false, configured: false, serviceState: "unavailable", source: "unavailable" });
      expect(result.data).toBeUndefined();
    }
    expect(mocked.signedGet).not.toHaveBeenCalled();
  });

  it("uses current V3 account and position endpoints and no fallback on authentication failure", async () => {
    mocked.hasBinanceCredentials.mockReturnValue(true);
    mocked.signedGet.mockRejectedValue(new Error("private response redacted"));
    const results = await Promise.all([
      getFuturesAccountBalanceReadOnly(), getFuturesAccountInfoReadOnly(), getPositionRisk(), getOpenOrders(), getFuturesAccountConfigurationReadOnly(), getFuturesSymbolConfigurationReadOnly("BTCUSDT"),
    ]);
    expect(mocked.signedGet.mock.calls.map(([path]) => path).sort()).toEqual([
      "/fapi/v1/accountConfig", "/fapi/v1/openOrders", "/fapi/v1/symbolConfig", "/fapi/v3/account", "/fapi/v3/balance", "/fapi/v3/positionRisk",
    ]);
    for (const result of results) {
      expect(result).toMatchObject({ ok: false, configured: true, serviceState: "unavailable", source: "unavailable" });
      expect(result.data).toBeUndefined();
    }
  });

  it("returns only exchange-confirmed account payloads on successful signed reads", async () => {
    mocked.hasBinanceCredentials.mockReturnValue(true);
    const balance = [{ asset: "USDT", balance: "123", availableBalance: "90", crossWalletBalance: "123" }];
    mocked.signedGet.mockResolvedValue(balance);
    await expect(getFuturesAccountBalanceReadOnly()).resolves.toMatchObject({ ok: true, source: "Binance read-only", data: balance });
  });

  it("reads current symbol leverage and margin mode from symbolConfig even for a flat symbol", async () => {
    mocked.hasBinanceCredentials.mockReturnValue(true);
    mocked.signedGet.mockResolvedValue([{ symbol: "BTCUSDT", marginType: "CROSSED", isAutoAddMargin: false, leverage: 7, maxNotionalValue: "1000000" }]);
    await expect(getFuturesSymbolConfigurationReadOnly("BTCUSDT")).resolves.toMatchObject({
      ok: true,
      source: "Binance read-only",
      data: { symbol: "BTCUSDT", marginType: "CROSSED", leverage: 7, isAutoAddMargin: false },
    });
    expect(mocked.signedGet).toHaveBeenCalledWith("/fapi/v1/symbolConfig", { symbol: "BTCUSDT" });
  });

  it("distinguishes the API key Futures permission from account canTrade using read-only permission flags", async () => {
    mocked.hasBinanceCredentials.mockReturnValue(true);
    mocked.signedApiRestrictionsGet.mockResolvedValue({ enableReading: true, enableFutures: true, ipRestrict: true });
    await expect(getBinanceApiRestrictionsReadOnly()).resolves.toMatchObject({
      ok: true, source: "Binance read-only", data: { enableFutures: true, enableReading: true, ipRestrict: true },
    });
    expect(mocked.signedApiRestrictionsGet).toHaveBeenCalledOnce();
  });

  it("keeps API-key order permission unverified when the supported read-only endpoint is unavailable", async () => {
    mocked.hasBinanceCredentials.mockReturnValue(true);
    mocked.signedApiRestrictionsGet.mockRejectedValue(new Error("private details redacted"));
    await expect(getBinanceApiRestrictionsReadOnly()).resolves.toMatchObject({ ok: false, source: "unavailable" });
  });

  it("keeps malformed or missing symbol configuration unavailable instead of inventing leverage", async () => {
    mocked.hasBinanceCredentials.mockReturnValue(true);
    mocked.signedGet.mockResolvedValue([]);
    const result = await getFuturesSymbolConfigurationReadOnly("BTCUSDT");
    expect(result).toMatchObject({ ok: false, source: "unavailable" });
    expect(result).not.toHaveProperty("data");
  });
});
