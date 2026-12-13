import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  hasCredentials: vi.fn(),
  account: vi.fn(),
  accountConfiguration: vi.fn(),
  capability: vi.fn(),
  apiRestrictions: vi.fn(),
  balance: vi.fn(),
  positions: vi.fn(),
  openOrders: vi.fn(),
  serverTime: vi.fn(),
  exchangeInfo: vi.fn(),
  listenKey: vi.fn(),
  settings: vi.fn(),
  readiness: vi.fn(),
  initializeReadiness: vi.fn(),
}));

vi.mock("../src/lib/rextora/config", () => ({ getConfig: () => ({ binance: { futuresBaseUrl: "https://fapi.binance.com", testnet: false } }) }));
vi.mock("../src/lib/rextora/env", () => ({ getEnv: () => ({ BINANCE_TESTNET: false }), hasBinanceCredentials: mocked.hasCredentials }));
vi.mock("../src/lib/rextora/settings/settingsService", () => ({ getRextoraSettings: mocked.settings }));
vi.mock("../src/lib/rextora/serverTpSlReadiness", () => ({ getServerTpSlReadiness: mocked.readiness, initializeServerTpSlManagerReadiness: mocked.initializeReadiness }));
vi.mock("../src/lib/rextora/binance/binanceReadOnlyService", () => ({
  getServerTime: mocked.serverTime,
  getExchangeInfo: mocked.exchangeInfo,
  getFuturesAccountInfoReadOnly: mocked.account,
  getFuturesAccountConfigurationReadOnly: mocked.accountConfiguration,
  getFuturesTradingCapabilityReadOnly: mocked.capability,
  getBinanceApiRestrictionsReadOnly: mocked.apiRestrictions,
  getFuturesAccountBalanceReadOnly: mocked.balance,
  getPositionRisk: mocked.positions,
  getOpenOrders: mocked.openOrders,
}));
vi.mock("../src/lib/rextora/binance/binanceUserStreamService", () => ({
  createUserDataListenKey: vi.fn(async () => ({ listenKey: "isolated-test-key" })),
  closeUserDataListenKey: vi.fn(async () => undefined),
}));

import { runBinanceDiagnostics } from "../src/lib/rextora/binance/binanceDiagnosticsService";

describe("Binance readiness diagnostics distinguish account canTrade from API-key permission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.hasCredentials.mockReturnValue(true);
    mocked.account.mockResolvedValue({ ok: true, data: { totalWalletBalance: "100", availableBalance: "100" } });
    mocked.accountConfiguration.mockResolvedValue({ ok: true, data: { canTrade: true, dualSidePosition: false, multiAssetsMargin: true } });
    mocked.capability.mockResolvedValue({ ok: true, data: { canTrade: true, accountConfigurationCanTrade: true, accountV2CanTrade: true, contradictory: false } });
    mocked.apiRestrictions.mockResolvedValue({ ok: true, data: { enableFutures: true, enableReading: true, ipRestrict: true } });
    mocked.balance.mockResolvedValue({ ok: true, data: [] });
    mocked.positions.mockResolvedValue({ ok: true, data: [] });
    mocked.openOrders.mockResolvedValue({ ok: true, data: [] });
    mocked.serverTime.mockResolvedValue({ ok: true, data: { serverTime: Date.now() } });
    mocked.exchangeInfo.mockResolvedValue({ ok: true, data: {} });
    mocked.settings.mockReturnValue({ tpSl: { serverTpSlRequired: false } });
    mocked.readiness.mockReturnValue({ managerReady: true, reason: "ready" });
    mocked.initializeReadiness.mockResolvedValue(undefined);
  });

  it("reports a distinct account endpoint mismatch while keeping API Futures permission separate", async () => {
    mocked.capability.mockResolvedValue({ ok: true, data: { canTrade: false, accountConfigurationCanTrade: true, accountV2CanTrade: false, contradictory: true } });

    const report = await runBinanceDiagnostics();
    const account = report.items.find((item) => item.id === "account");
    const orderPermission = report.items.find((item) => item.id === "order_permission");

    expect(account).toMatchObject({ status: "blocked" });
    expect(account?.reason).toContain("accountConfig.canTrade=true, account V2 canTrade=false");
    expect(orderPermission).toMatchObject({ status: "normal" });
    expect(orderPermission?.reason).toContain("실제 주문 실행은 테스트하지 않았습니다");
  });

  it("uses accountConfig when V3 omits undocumented canTrade and keeps API Futures permission separate", async () => {
    const report = await runBinanceDiagnostics();
    expect(report.items.find((item) => item.id === "account")).toMatchObject({ status: "normal" });
    expect(report.items.find((item) => item.id === "account")?.reason).toContain("accountConfig 및 문서화된 account V2 canTrade=true");
    mocked.apiRestrictions.mockResolvedValue({ ok: false, source: "unavailable" });

    const withoutKeyPermission = await runBinanceDiagnostics();
    expect(withoutKeyPermission.items.find((item) => item.id === "order_permission")).toMatchObject({ status: "unknown" });
  });

  it("reports API Restrictions authentication failure separately from account capability", async () => {
    mocked.apiRestrictions.mockResolvedValue({ ok: false, failureKind: "authentication", errorCode: -2015, source: "unavailable" });
    const report = await runBinanceDiagnostics();
    expect(report.items.find((item) => item.id === "account")).toMatchObject({ status: "normal" });
    expect(report.items.find((item) => item.id === "order_permission")).toMatchObject({ status: "blocked", errorCode: -2015 });
    expect(report.items.find((item) => item.id === "order_permission")?.reason).toContain("키 Futures 권한은 미확인");
  });

  it("reports an explicit API-key Futures permission=false separately from account capability", async () => {
    mocked.apiRestrictions.mockResolvedValue({ ok: true, data: { enableReading: true, enableFutures: false, ipRestrict: true } });
    const report = await runBinanceDiagnostics();
    expect(report.items.find((item) => item.id === "account")).toMatchObject({ status: "normal" });
    expect(report.items.find((item) => item.id === "order_permission")).toMatchObject({ status: "blocked" });
    expect(report.items.find((item) => item.id === "order_permission")?.reason).toContain("enableFutures=false");
  });
});
