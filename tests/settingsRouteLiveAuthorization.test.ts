import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultSettings } from "../src/lib/rextora/settings/defaultSettings";

const mocks = vi.hoisted(() => ({
  current: null as null | ReturnType<typeof createDefaultSettings>,
  updated: vi.fn(),
  denied: vi.fn(),
}));

vi.mock("../src/lib/rextora/auth/requireUser", () => ({
  denyUnlessPermitted: mocks.denied,
  denyUnlessAuthenticated: mocks.denied,
}));
vi.mock("../src/lib/rextora/settings/settingsService", () => ({
  getRextoraSettings: () => mocks.current,
  updateRextoraSettings: mocks.updated,
  exportSettingsJson: vi.fn(),
  importSettingsJson: vi.fn(),
  resetRextoraSettings: vi.fn(),
}));

import { PUT } from "../app/api/rextora/settings/route";

function put(body: unknown) {
  return PUT(new Request("http://localhost/api/rextora/settings", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
}

describe("Global Live settings confirmation contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.current = createDefaultSettings();
    mocks.denied.mockResolvedValue(null);
    mocks.updated.mockImplementation((settings) => ({ ok: true, settings: { ...mocks.current, ...settings } }));
  });

  it("rejects enabling application Live permission without the deliberate confirmation phrase", async () => {
    const current = mocks.current!;
    const response = await put({
      settings: { ...current, trading: { ...current.trading, allowLiveTrading: true } },
    });
    expect(response.status).toBe(400);
    expect(mocks.updated).not.toHaveBeenCalled();
  });

  it("accepts explicitly confirmed application permission without starting a session", async () => {
    const current = mocks.current!;
    const response = await put({
      settings: { ...current, trading: { ...current.trading, allowLiveTrading: true } },
      confirmLivePermission: true,
      livePermissionConfirmationText: "실전 매매 허용",
    });
    expect(response.status).toBe(200);
    expect(mocks.updated).toHaveBeenCalledTimes(1);
    expect(mocks.updated.mock.calls[0]?.[0].trading.allowLiveTrading).toBe(true);
  });

  it("sets riskSettingsConfirmed only when the explicit risk confirmation is included", async () => {
    const current = mocks.current!;
    const settings = {
      ...current,
      risk: { ...current.risk, riskSettingsConfirmed: false },
      execution: { ...current.execution, fixedOrderUsdt: current.execution.fixedOrderUsdt + 1 },
    };
    await put({ settings });
    expect(mocks.updated.mock.calls[0]?.[0].risk.riskSettingsConfirmed).toBe(false);

    await put({ settings, confirmRiskSettings: true });
    expect(mocks.updated.mock.calls[1]?.[0].risk.riskSettingsConfirmed).toBe(true);
  });
});
