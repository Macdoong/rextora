import { afterEach, describe, expect, it, vi } from "vitest";
import { BinanceHttpError, publicGet } from "../src/lib/rextora/binance/binanceHttpClient";

describe("Binance public market-data rate limits", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("surfaces Retry-After and never hides a 429 behind automatic retries", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ code: -1003, msg: "Too many requests" }), {
      status: 429,
      headers: { "Content-Type": "application/json", "Retry-After": "3" },
    }));
    vi.stubGlobal("fetch", fetchMock);

    let caught: unknown;
    try {
      await publicGet("/fapi/v1/aggTrades", { symbol: "BTCUSDT", fromId: 101 });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(BinanceHttpError);
    expect(caught).toMatchObject({ status: 429, code: -1003, retryAfterMs: 3_000 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("fromId=101");
  });
});
