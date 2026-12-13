import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  env: vi.fn(),
  config: vi.fn(),
  signedQuery: vi.fn(),
}));

vi.mock("../src/lib/rextora/env", () => ({ getEnv: mocks.env }));
vi.mock("../src/lib/rextora/config", () => ({ getConfig: mocks.config }));
vi.mock("../src/lib/rextora/binance/exchangeOrderAttemptLedger", () => ({ noteExchangeOrderAttempt: vi.fn() }));
vi.mock("../src/lib/rextora/binance/binanceSigner", () => ({ buildQueryString: vi.fn(), buildSignedQuery: mocks.signedQuery }));

import { BinanceHttpError, signedApiRestrictionsGet } from "../src/lib/rextora/binance/binanceHttpClient";

describe("read-only Binance API-key restrictions transport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.env.mockReturnValue({ BINANCE_API_KEY: "test-key-only", BINANCE_API_SECRET: "test-secret-only" });
    mocks.config.mockReturnValue({ binance: { testnet: false, recvWindowMs: 5000, timeoutMs: 1000, maxRetries: 0 } });
    mocks.signedQuery.mockReturnValue("timestamp=1&signature=fixture-signature");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("uses the official mainnet Wallet USER_DATA host and performs GET only", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ enableReading: true, enableFutures: true, ipRestrict: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(signedApiRestrictionsGet()).resolves.toMatchObject({ enableFutures: true });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://api.binance.com/sapi/v1/account/apiRestrictions?timestamp=1&signature=fixture-signature");
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: "GET", headers: { "X-MBX-APIKEY": "test-key-only" } });
  });

  it("refuses to send the mainnet permission request while configured for Testnet", async () => {
    mocks.config.mockReturnValue({ binance: { testnet: true, recvWindowMs: 5000, timeoutMs: 1000, maxRetries: 0 } });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(signedApiRestrictionsGet()).rejects.toBeInstanceOf(BinanceHttpError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
