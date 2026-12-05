import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  evaluateLiveSafetyGate: vi.fn(),
  signedRequest: vi.fn(),
  noteExchangeOrderAttempt: vi.fn(),
}));

vi.mock("../src/lib/rextora/liveSafetyGate", () => ({ evaluateLiveSafetyGate: mocks.evaluateLiveSafetyGate }));
vi.mock("../src/lib/rextora/binance/binanceHttpClient", () => ({ signedRequest: mocks.signedRequest }));
vi.mock("../src/lib/rextora/binance/exchangeOrderAttemptLedger", () => ({ noteExchangeOrderAttempt: mocks.noteExchangeOrderAttempt }));

import { cancelAlgoOrder, changeLeverage, LiveTradeBlockedError, placeMarketOrder } from "../src/lib/rextora/binance/binanceTradeService";
import { clearServerTpSl, registerServerTpSl, type LiveExecutionContext } from "../src/lib/rextora/serverTpSlManager";

const closeContext: LiveExecutionContext = {
  mode: "LIVE",
  requestId: "isolated-close-only",
  approvedAt: "2026-01-01T00:00:00.000Z",
  liveApproved: true,
  preflightPassed: true,
  riskPassed: true,
  serverTpSlSatisfied: true,
  closeOnly: true,
};

describe("Binance close-only execution contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearServerTpSl();
    mocks.evaluateLiveSafetyGate.mockReturnValue({ passed: true, blockedReasons: [], checklist: {}, status: "LIVE_READY" });
    mocks.signedRequest.mockResolvedValue({ orderId: 7 });
  });

  it("allows a one-way reduceOnly market close", async () => {
    await expect(placeMarketOrder({ symbol: "BTCUSDT", side: "SELL", quantity: 0.1, positionSide: "BOTH", reduceOnly: true }, closeContext))
      .resolves.toMatchObject({ orderId: 7 });
    expect(mocks.signedRequest).toHaveBeenCalledOnce();
  });

  it("allows only the direction-reducing hedge-side market close", async () => {
    await expect(placeMarketOrder({ symbol: "BTCUSDT", side: "BUY", quantity: 0.1, positionSide: "SHORT" }, closeContext))
      .resolves.toMatchObject({ orderId: 7 });
    await expect(placeMarketOrder({ symbol: "BTCUSDT", side: "BUY", quantity: 0.1, positionSide: "LONG" }, closeContext))
      .rejects.toBeInstanceOf(LiveTradeBlockedError);
    expect(mocks.signedRequest).toHaveBeenCalledOnce();
  });

  it("does not authorize new exposure or exchange setting mutations", async () => {
    await expect(placeMarketOrder({ symbol: "BTCUSDT", side: "BUY", quantity: 0.1, positionSide: "BOTH" }, closeContext))
      .rejects.toBeInstanceOf(LiveTradeBlockedError);
    await expect(changeLeverage("BTCUSDT", 2, closeContext)).rejects.toBeInstanceOf(LiveTradeBlockedError);
    expect(mocks.signedRequest).not.toHaveBeenCalled();
  });

  it("allows close-only cleanup only for an exchange Algo ID tracked as Rextora protection", async () => {
    registerServerTpSl({ symbol: "BTCUSDT", tpOrderId: 10, slOrderId: 11, verified: true });
    await expect(cancelAlgoOrder({ algoId: 10 }, closeContext)).resolves.toBeDefined();
    await expect(cancelAlgoOrder({ algoId: 99 }, closeContext)).rejects.toBeInstanceOf(LiveTradeBlockedError);
    expect(mocks.signedRequest).toHaveBeenCalledOnce();
  });
});
