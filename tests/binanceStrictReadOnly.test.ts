import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  hasBinanceCredentials: vi.fn(),
  signedGet: vi.fn(),
  publicGet: vi.fn(),
}));

vi.mock("../src/lib/rextora/env", () => ({ hasBinanceCredentials: mocked.hasBinanceCredentials }));
vi.mock("../src/lib/rextora/binance/binanceHttpClient", () => ({ signedGet: mocked.signedGet, publicGet: mocked.publicGet }));

import {
  getFuturesAccountBalanceReadOnly,
  getFuturesAccountConfigurationReadOnly,
  getFuturesAccountInfoReadOnly,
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
      getFuturesAccountBalanceReadOnly(), getFuturesAccountInfoReadOnly(), getPositionRisk(), getOpenOrders(), getFuturesAccountConfigurationReadOnly(),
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
      getFuturesAccountBalanceReadOnly(), getFuturesAccountInfoReadOnly(), getPositionRisk(), getOpenOrders(), getFuturesAccountConfigurationReadOnly(),
    ]);
    expect(mocked.signedGet.mock.calls.map(([path]) => path).sort()).toEqual([
      "/fapi/v1/accountConfig", "/fapi/v1/openOrders", "/fapi/v3/account", "/fapi/v3/balance", "/fapi/v3/positionRisk",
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
});
