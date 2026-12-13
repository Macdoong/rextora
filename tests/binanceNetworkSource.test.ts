import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keyOnlyRequest, publicGet, signedGet, signedRequest } from "../src/lib/rextora/binance/binanceHttpClient";
import { getConfig } from "../src/lib/rextora/config";

describe("Binance transport network source", () => {
  let dataRoot = "";
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    if (dataRoot) fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  it("routes public, signed, user-stream, order, and cancel transports to the BINANCE_TESTNET-selected mainnet host", async () => {
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-network-mainnet-"));
    vi.stubEnv("REXTORA_DATA_DIR", dataRoot);
    vi.stubEnv("BINANCE_API_KEY", "isolated-fixture-key");
    vi.stubEnv("BINANCE_API_SECRET", "isolated-fixture-secret");
    vi.stubEnv("BINANCE_TESTNET", "false");
    vi.stubEnv("BINANCE_FUTURES_BASE_URL", "");
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    expect(getConfig().binance).toMatchObject({ testnet: false, futuresBaseUrl: "https://fapi.binance.com" });
    await publicGet("/fapi/v1/time");
    await signedGet("/fapi/v1/accountConfig");
    await keyOnlyRequest("POST", "/fapi/v1/listenKey");
    await signedRequest("POST", "/fapi/v1/order", { symbol: "BTCUSDT", side: "BUY" });
    await signedRequest("DELETE", "/fapi/v1/order", { symbol: "BTCUSDT", orderId: 1 });

    expect(fetchMock.mock.calls.map(([url, init]) => ({ host: new URL(String(url)).host, path: new URL(String(url)).pathname, method: init?.method }))).toEqual([
      { host: "fapi.binance.com", path: "/fapi/v1/time", method: "GET" },
      { host: "fapi.binance.com", path: "/fapi/v1/accountConfig", method: "GET" },
      { host: "fapi.binance.com", path: "/fapi/v1/listenKey", method: "POST" },
      { host: "fapi.binance.com", path: "/fapi/v1/order", method: "POST" },
      { host: "fapi.binance.com", path: "/fapi/v1/order", method: "DELETE" },
    ]);
  });

  it("routes the shared transport to Testnet only when BINANCE_TESTNET selects it", async () => {
    vi.stubEnv("BINANCE_API_KEY", "isolated-fixture-key");
    vi.stubEnv("BINANCE_API_SECRET", "isolated-fixture-secret");
    vi.stubEnv("BINANCE_TESTNET", "true");
    vi.stubEnv("BINANCE_FUTURES_BASE_URL", "");
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    expect(getConfig().binance).toMatchObject({ testnet: true, futuresBaseUrl: "https://testnet.binancefuture.com" });
    await signedGet("/fapi/v1/accountConfig");
    expect(new URL(String(fetchMock.mock.calls[0]?.[0])).host).toBe("testnet.binancefuture.com");
  });
});
