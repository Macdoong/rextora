import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  auth: vi.fn(),
  symbolConfiguration: vi.fn(),
  positionRisk: vi.fn(),
  brackets: vi.fn(),
  accountConfiguration: vi.fn(),
  apiRestrictions: vi.fn(),
  settings: vi.fn(),
}));

vi.mock("../src/lib/rextora/auth/requireUser", () => ({ requireAuthenticatedUser: mocked.auth }));
vi.mock("../src/lib/rextora/binance/binanceReadOnlyService", () => ({
  getFuturesSymbolConfigurationReadOnly: mocked.symbolConfiguration,
  getPositionRisk: mocked.positionRisk,
  getFuturesLeverageBracketsReadOnly: mocked.brackets,
  getFuturesAccountConfigurationReadOnly: mocked.accountConfiguration,
  getBinanceApiRestrictionsReadOnly: mocked.apiRestrictions,
}));
vi.mock("../src/lib/rextora/settings/settingsService", () => ({ getRextoraSettings: mocked.settings }));

import { GET } from "../app/api/rextora/scalp-arena/live-leverage/route";

describe("Arena read-only current symbol configuration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.auth.mockReturnValue({ ok: true, user: { userId: "isolated-owner" } });
    mocked.settings.mockReturnValue({ trading: { maxLeverage: 10 } });
    mocked.accountConfiguration.mockResolvedValue({ ok: true, data: { canTrade: true, dualSidePosition: false, multiAssetsMargin: true } });
    mocked.apiRestrictions.mockResolvedValue({ ok: true, data: { enableFutures: true, enableReading: true, ipRestrict: true } });
    mocked.symbolConfiguration.mockResolvedValue({
      ok: true, data: { symbol: "BTCUSDT", marginType: "ISOLATED", isAutoAddMargin: false, leverage: 6, maxNotionalValue: "250000" },
      observedAt: 1000, message: "symbol config read",
    });
    mocked.positionRisk.mockResolvedValue({ ok: true, data: [], observedAt: 1000, message: "flat" });
    mocked.brackets.mockResolvedValue({
      ok: true, data: { symbol: "BTCUSDT", brackets: [{ bracket: 1, initialLeverage: 150, notionalFloor: 0, notionalCap: 50_000, maintMarginRatio: 0.004, cum: 0 }] },
      observedAt: 1000, message: "bracket",
    });
  });

  it("returns symbol-config leverage/margin when positionRisk has no flat row", async () => {
    const response = await GET(new Request("http://localhost/api/rextora/scalp-arena/live-leverage?symbol=BTCUSDT"));
    const body = await response.json();
    expect(body.data).toMatchObject({
      ok: true,
      currentExchangeLeverage: 6,
      effectivePositionLeverage: null,
      positionRiskAvailable: true,
      currentMarginType: "ISOLATED",
      bracketOneMaximum: 150,
    });
    expect(body.data.message).toContain("보유 포지션은 없으며");
  });

  it("preserves effective leverage separately from symbol settings for an open position", async () => {
    mocked.positionRisk.mockResolvedValue({ ok: true, data: [{ symbol: "BTCUSDT", positionAmt: "0.01", leverage: "5", marginType: "crossed" }] });
    const response = await GET(new Request("http://localhost/api/rextora/scalp-arena/live-leverage?symbol=BTCUSDT"));
    const body = await response.json();
    expect(body.data).toMatchObject({ currentExchangeLeverage: 6, effectivePositionLeverage: 5, currentMarginType: "ISOLATED", bracketOneMaximum: 150 });
  });

  it("does not report requested or bracket maximum leverage as current when symbolConfig is unavailable", async () => {
    mocked.symbolConfiguration.mockResolvedValue({ ok: false, data: undefined, message: "unavailable" });
    const response = await GET(new Request("http://localhost/api/rextora/scalp-arena/live-leverage?symbol=BTCUSDT"));
    const body = await response.json();
    expect(body.data).toMatchObject({ ok: false, currentExchangeLeverage: null, currentMarginType: null, bracketOneMaximum: 150 });
  });

  it("does not describe unavailable position data as a flat position", async () => {
    mocked.positionRisk.mockResolvedValue({ ok: false, data: undefined, message: "position risk unavailable" });
    const response = await GET(new Request("http://localhost/api/rextora/scalp-arena/live-leverage?symbol=BTCUSDT"));
    const body = await response.json();
    expect(body.data).toMatchObject({ ok: true, positionRiskAvailable: false, effectivePositionLeverage: null });
    expect(body.data.message).toContain("포지션 부재로 간주하지 않았습니다");
    expect(body.data.message).not.toContain("보유 포지션은 없으며");
  });

  it("reports account-wide asset mode and API-key permission independently of symbol settings", async () => {
    mocked.symbolConfiguration.mockResolvedValue({ ok: true, data: { symbol: "BTCUSDT", marginType: "CROSSED", isAutoAddMargin: false, leverage: 20, maxNotionalValue: "250000" } });
    const response = await GET(new Request("http://localhost/api/rextora/scalp-arena/live-leverage?symbol=BTCUSDT"));
    const body = await response.json();
    expect(body.data).toMatchObject({ currentExchangeLeverage: 20, currentMarginType: "CROSSED", multiAssetsMargin: true, accountTradingCapability: true, positionMode: "one-way", apiOrderPermission: "enabled", actualOrderExecutionVerified: false });
  });
});
