import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveTradeBlockedError, placeFuturesOrder, queryOrder } from "../src/lib/rextora/binance/binanceTradeService";
import { readExchangeOrderAttempts } from "../src/lib/rextora/binance/exchangeOrderAttemptLedger";
import { createLiveExecutionContext } from "../src/lib/rextora/serverTpSlManager";
import { getAlgoOrderByClientAlgoIdReadOnly } from "../src/lib/rextora/binance/binanceReadOnlyService";

describe("binanceBoundary", () => {
  let dataRoot = "";
  let previousDataRoot: string | undefined;

  beforeEach(() => {
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-binance-boundary-"));
    previousDataRoot = process.env.REXTORA_DATA_DIR;
    process.env.REXTORA_DATA_DIR = dataRoot;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousDataRoot;
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  it("blocks trade without LiveExecutionContext", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(placeFuturesOrder({ symbol: "BTCUSDT", side: "BUY", type: "MARKET", quantity: 1 })).rejects.toBeInstanceOf(LiveTradeBlockedError);
    expect(readExchangeOrderAttempts().map((attempt) => attempt.source)).toEqual([
      "blocked:POST:/fapi/v1/order",
    ]);
    // Inspect the actual HTTP boundary as well as the audit ledger: a missing
    // ledger alone must not be used as proof that an order request did not escape.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks trade when gate fails", async () => {
    const context = createLiveExecutionContext("confirm");
    if (context) {
      await expect(placeFuturesOrder({ symbol: "BTCUSDT", side: "BUY", type: "MARKET", quantity: 1 }, context)).rejects.toBeInstanceOf(LiveTradeBlockedError);
      expect(readExchangeOrderAttempts().map((attempt) => attempt.source)).toEqual([
        "blocked:POST:/fapi/v1/order",
      ]);
    } else {
      expect(context).toBeNull();
    }
  });

  it("does not classify a read-only order status lookup as an order mutation", async () => {
    vi.stubEnv("BINANCE_API_KEY", "isolated-fixture-key");
    vi.stubEnv("BINANCE_API_SECRET", "isolated-fixture-secret");
    vi.stubEnv("BINANCE_FUTURES_BASE_URL", "https://mocked-binance.invalid");
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ orderId: 7 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchSpy);
    const context = createLiveExecutionContext(undefined, { emergency: true });
    expect(context).toBeTruthy();

    await expect(queryOrder("BTCUSDT", 7, context!)).resolves.toMatchObject({ orderId: 7 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(readExchangeOrderAttempts()).toEqual([]);
  });

  it("queries an existing Algo protection client ID read-only using the official USD-M endpoint", async () => {
    vi.stubEnv("BINANCE_API_KEY", "isolated-fixture-key");
    vi.stubEnv("BINANCE_API_SECRET", "isolated-fixture-secret");
    vi.stubEnv("BINANCE_FUTURES_BASE_URL", "https://mocked-binance.invalid");
    const response = {
      algoId: 7, clientAlgoId: "rxtrecover-sl", algoType: "CONDITIONAL", orderType: "STOP_MARKET",
      symbol: "BTCUSDT", side: "SELL", positionSide: "BOTH", algoStatus: "NEW", triggerPrice: "99.5",
      closePosition: true, workingType: "MARK_PRICE",
    };
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify(response), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchSpy);

    const result = await getAlgoOrderByClientAlgoIdReadOnly("BTCUSDT", "rxtrecover-sl");

    expect(result).toMatchObject({ ok: true, data: response });
    const url = new URL(String(fetchSpy.mock.calls[0]?.[0]));
    expect(url.pathname).toBe("/fapi/v1/algoOrder");
    expect(url.searchParams.get("symbol")).toBe("BTCUSDT");
    expect(url.searchParams.get("clientAlgoId")).toBe("rxtrecover-sl");
    expect(readExchangeOrderAttempts()).toEqual([]);
  });

  it("records one state-changing request at the mocked HTTP boundary", async () => {
    vi.stubEnv("BINANCE_API_KEY", "isolated-fixture-key");
    vi.stubEnv("BINANCE_API_SECRET", "isolated-fixture-secret");
    vi.stubEnv("BINANCE_FUTURES_BASE_URL", "https://mocked-binance.invalid");
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ orderId: 8 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchSpy);
    const context = createLiveExecutionContext(undefined, { emergency: true });
    expect(context).toBeTruthy();

    await expect(placeFuturesOrder({
      symbol: "BTCUSDT",
      side: "BUY",
      type: "MARKET",
      quantity: 1,
    }, context!)).resolves.toMatchObject({ orderId: 8 });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toContain("mocked-binance.invalid/fapi/v1/order");
    expect(readExchangeOrderAttempts().map((attempt) => attempt.source)).toEqual([
      "signedRequest:POST:/fapi/v1/order",
    ]);
  });
});
