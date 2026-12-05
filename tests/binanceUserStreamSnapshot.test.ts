import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  syncPositions: vi.fn(),
  syncOpenOrders: vi.fn(),
  touchEvent: vi.fn(),
  setStreamStatus: vi.fn(),
}));

vi.mock("../src/lib/rextora/positionSyncService", () => ({ syncPositionsFromBinance: mocked.syncPositions }));
vi.mock("../src/lib/rextora/orderSyncService", () => ({ syncOpenOrders: mocked.syncOpenOrders }));
vi.mock("../src/lib/rextora/accountStateStore", () => ({
  touchUserStreamEvent: mocked.touchEvent,
  setUserStreamStatus: mocked.setStreamStatus,
}));
vi.mock("../src/lib/rextora/binance/binanceUserStreamService", () => ({
  buildUserStreamUrl: vi.fn(), closeUserDataListenKey: vi.fn(), createUserDataListenKey: vi.fn(),
  getActiveListenKey: vi.fn(() => null), keepAliveUserDataListenKey: vi.fn(),
}));
vi.mock("../src/lib/rextora/env", () => ({ hasBinanceCredentials: vi.fn(() => false) }));
vi.mock("../src/lib/rextora/config", () => ({ getConfig: vi.fn(() => ({ binance: { testnet: true } })) }));
vi.mock("../src/lib/rextora/storage/auditStore", () => ({ appendAuditLog: vi.fn() }));

import { handleAccountUpdate } from "../src/lib/rextora/binance/binanceUserStreamManager";

describe("Binance account stream snapshot handling", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocked.syncPositions.mockResolvedValue({ ok: false, count: 0, message: "unavailable" });
  });
  afterEach(() => vi.useRealTimers());

  it("refreshes a complete authoritative snapshot instead of writing placeholder mark/leverage values", async () => {
    handleAccountUpdate();
    expect(mocked.touchEvent).toHaveBeenCalledOnce();
    expect(mocked.syncPositions).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(250);
    expect(mocked.syncPositions).toHaveBeenCalledOnce();
    expect(mocked.setStreamStatus).not.toHaveBeenCalled();
  });
});
