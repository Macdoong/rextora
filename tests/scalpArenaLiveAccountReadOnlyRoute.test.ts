import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  authenticated: vi.fn(),
  hasCredentials: vi.fn(),
  getAccount: vi.fn(),
  getBalance: vi.fn(),
  getConfiguration: vi.fn(),
  getCapability: vi.fn(),
  getOpenOrders: vi.fn(),
  getAlgoOrders: vi.fn(),
  getPositions: vi.fn(),
  getSymbolConfiguration: vi.fn(),
  getLeverageBrackets: vi.fn(),
  liveGate: vi.fn(),
  settings: vi.fn(),
  getFeeBurn: vi.fn(),
  getApiRestrictions: vi.fn(),
  initializeProtection: vi.fn(),
  readiness: vi.fn(),
  permissions: vi.fn(),
  getSession: vi.fn(),
  reconcileSession: vi.fn(),
  recoverProtection: vi.fn(),
  externalBlocked: vi.fn(),
  liveApproved: vi.fn(),
}));

vi.mock("../src/lib/rextora/auth/requireUser", () => ({ requireAuthenticatedUser: mocked.authenticated }));
vi.mock("../src/lib/rextora/env", () => ({ hasBinanceCredentials: mocked.hasCredentials, getEnv: () => ({ BINANCE_API_KEY: null, BINANCE_API_SECRET: null }) }));
vi.mock("../src/lib/rextora/binance/binanceReadOnlyService", () => ({
  getFuturesAccountInfoReadOnly: mocked.getAccount,
  getFuturesAccountBalanceReadOnly: mocked.getBalance,
  getFuturesAccountConfigurationReadOnly: mocked.getConfiguration,
  getFuturesTradingCapabilityReadOnly: mocked.getCapability,
  getOpenOrders: mocked.getOpenOrders,
  getOpenAlgoOrders: mocked.getAlgoOrders,
  getPositionRisk: mocked.getPositions,
  getFuturesSymbolConfigurationReadOnly: mocked.getSymbolConfiguration,
  getFuturesLeverageBracketsReadOnly: mocked.getLeverageBrackets,
  getFuturesFeeBurnStatusReadOnly: mocked.getFeeBurn,
  getBinanceApiRestrictionsReadOnly: mocked.getApiRestrictions,
}));
vi.mock("../src/lib/rextora/serverTpSlReadiness", () => ({
  initializeServerTpSlManagerReadiness: mocked.initializeProtection,
  getServerTpSlReadiness: mocked.readiness,
}));
vi.mock("../src/lib/rextora/auth/permissions", () => ({ roleHasPermission: mocked.permissions }));
vi.mock("../src/lib/rextora/config", () => ({ getConfig: () => ({ binance: { testnet: false }, live: { approved: mocked.liveApproved() } }) }));
vi.mock("../src/lib/rextora/storage/externalSideEffectGuard", () => ({ isExternalSideEffectBlocked: mocked.externalBlocked }));
vi.mock("../src/lib/rextora/liveSafetyGate", () => ({ evaluateLiveSafetyGate: mocked.liveGate }));
vi.mock("../src/lib/rextora/settings/settingsService", () => ({ getRextoraSettings: mocked.settings }));
vi.mock("../src/lib/rextora/settings/settingsValidation", () => ({ validateSettings: () => ({ ok: true }) }));
vi.mock("../src/lib/rextora/scalpArena/liveAccount", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/rextora/scalpArena/liveAccount")>();
  return { ...actual, getArenaLiveAccountBindingHash: () => "isolated-binding" };
});
vi.mock("../src/lib/rextora/scalpArena/liveSessionStore", () => ({
  getArenaLiveAccountBindingHash: () => "isolated-binding",
  getArenaLiveSession: mocked.getSession,
  publicArenaLiveSession: (session: unknown) => session,
  reconcileArenaLiveSession: mocked.reconcileSession,
}));
vi.mock("../src/lib/rextora/scalpArena/liveProtectionRecovery", () => ({ recoverArenaLiveProtection: mocked.recoverProtection }));
vi.mock("../src/lib/rextora/scalpArena/store", () => ({ readArenaSettings: () => ({ livePreferences: { requestedLeverage: 2, marginType: "CROSSED" } }) }));

import { GET } from "../app/api/rextora/scalp-arena/live-account/route";

describe("Arena Live account read-only route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.authenticated.mockReturnValue({ ok: true, user: { userId: "isolated-user", username: "isolated", role: "ceo" } });
    mocked.hasCredentials.mockReturnValue(false);
    mocked.permissions.mockReturnValue(true);
    mocked.liveApproved.mockReturnValue(true);
    mocked.externalBlocked.mockReturnValue(false);
    mocked.settings.mockReturnValue({
      trading: { allowLiveTrading: false, liveTradingEnabled: false, maxLeverage: 2.5 },
      risk: { riskSettingsConfirmed: false, maxPositionNotionalUsdt: 500, maxPositionSizePct: 3, maxDailyLossPct: -5, maxTotalLossPct: -10 },
      execution: { positionSizeMode: "FIXED_USDT", fixedOrderUsdt: 50, positionSizePct: 2, maxConcurrentPositions: 3 },
      tpSl: { serverTpSlRequired: true, takeProfitPct: 0.8, stopLossPct: 0.4 },
      market: { allowedSymbols: ["BTCUSDT"], excludedSymbols: [] },
    });
    mocked.liveGate.mockReturnValue({ passed: false, blockedReasons: ["not ready"] });
    mocked.getSession.mockReturnValue(null);
    mocked.readiness.mockReturnValue({ managerReady: false, reason: "not initialized" });
    mocked.initializeProtection.mockResolvedValue({ managerReady: true, reason: "ready" });
    mocked.getAlgoOrders.mockResolvedValue({ ok: true, data: [] });
    mocked.getFeeBurn.mockResolvedValue({ ok: true, data: { feeBurn: true } });
    mocked.getApiRestrictions.mockResolvedValue({ ok: true, data: { enableReading: true, enableFutures: true, ipRestrict: true } });
    mocked.getSymbolConfiguration.mockResolvedValue({ ok: false, data: undefined, message: "isolated symbol configuration unavailable" });
    mocked.getLeverageBrackets.mockResolvedValue({ ok: false, data: undefined, message: "isolated leverage bracket unavailable" });
    mocked.getCapability.mockImplementation(async () => {
      const response = await mocked.getConfiguration();
      if (!response.ok || !response.data) return response;
      const contradictory = response.data.canTrade !== true;
      return { ...response, data: {
        canTrade: response.data.canTrade && !contradictory,
        accountConfigurationCanTrade: response.data.canTrade,
        accountV2CanTrade: true,
        contradictory,
        dualSidePosition: response.data.dualSidePosition,
        multiAssetsMargin: response.data.multiAssetsMargin,
      } };
    });
  });

  function primeLiveEntryReadiness(exchangeLeverage: number, exchangeMarginType: "CROSSED" | "ISOLATED" = "CROSSED") {
    mocked.hasCredentials.mockReturnValue(true);
    mocked.settings.mockReturnValue({
      trading: { allowLiveTrading: true, liveTradingEnabled: true, maxLeverage: 2.5 },
      risk: { riskSettingsConfirmed: true, maxPositionNotionalUsdt: 500, maxPositionSizePct: 3, maxDailyLossPct: -5, maxTotalLossPct: -10 },
      execution: { positionSizeMode: "FIXED_USDT", fixedOrderUsdt: 50, positionSizePct: 2, maxConcurrentPositions: 3 },
      tpSl: { serverTpSlRequired: true, takeProfitPct: 0.8, stopLossPct: 0.4 },
      market: { allowedSymbols: ["BTCUSDT"], excludedSymbols: [] },
    });
    mocked.liveGate.mockReturnValue({ passed: true, blockedReasons: [] });
    mocked.readiness.mockReturnValue({ managerReady: true, reason: "ready" });
    mocked.getAccount.mockResolvedValue({ ok: true, data: { totalWalletBalance: "1000", totalMarginBalance: "1000", totalUnrealizedProfit: "0", availableBalance: "900" } });
    mocked.getBalance.mockResolvedValue({ ok: true, data: [{ asset: "USDT", balance: "1000", availableBalance: "900" }] });
    mocked.getPositions.mockResolvedValue({ ok: true, data: [] });
    mocked.getOpenOrders.mockResolvedValue({ ok: true, data: [] });
    mocked.getAlgoOrders.mockResolvedValue({ ok: true, data: [] });
    mocked.getConfiguration.mockResolvedValue({ ok: true, data: { canTrade: true, dualSidePosition: false, multiAssetsMargin: false } });
    mocked.getApiRestrictions.mockResolvedValue({ ok: true, data: { enableFutures: true, enableReading: true, ipRestrict: true } });
    mocked.getSymbolConfiguration.mockResolvedValue({ ok: true, data: { symbol: "BTCUSDT", marginType: exchangeMarginType, isAutoAddMargin: false, leverage: exchangeLeverage, maxNotionalValue: "250000" }, observedAt: Date.now() });
    mocked.getLeverageBrackets.mockResolvedValue({ ok: true, data: { symbol: "BTCUSDT", brackets: [{ bracket: 1, initialLeverage: 150, notionalFloor: 0, notionalCap: 50_000, maintMarginRatio: 0.004, cum: 0 }] }, observedAt: Date.now() });
    mocked.getSession.mockReturnValue({
      id: "active-isolated-session", status: "active", authorizationScope: "new_exposure_and_close", recoveryStatus: "ready", executionState: "idle",
      trackedPositions: [], pendingOrderIdentifiers: [], protectionIntents: [], accountOwnership: { credentialBindingHash: "isolated-binding" },
      startedAt: new Date().toISOString(), authorizedBy: "isolated-user", approvedRiskConfiguration: {},
    });
  }

  it("blocks new exposure from the authoritative account readiness response when leverage differs", async () => {
    primeLiveEntryReadiness(20);
    const response = await GET(new Request("http://localhost/api/rextora/scalp-arena/live-account?readOnly=true&symbol=BTCUSDT"));
    const body = await response.json();
    expect(body.data.liveSessionAuthorized).toBe(true);
    expect(body.data.newExposurePermitted).toBe(false);
    expect(body.data.configurationReadiness).toMatchObject({ requestedLeverage: 2, exchangeLeverage: 20, globalLeverageMaximum: 2.5, exchangeSymbolMaximum: 150, leverageMatches: false, marginMatches: true });
    expect(body.data.newExposureBlockReasons.join(" ")).toContain("레버리지 불일치: Arena 요청 2x · Binance 확인 20x");
  });

  it("permits new exposure readiness only after leverage and margin match all configured ceilings", async () => {
    primeLiveEntryReadiness(2);
    const response = await GET(new Request("http://localhost/api/rextora/scalp-arena/live-account?readOnly=true&symbol=BTCUSDT"));
    const body = await response.json();
    expect(body.data.configurationReadiness).toMatchObject({ leverageMatches: true, marginMatches: true, newExposurePermitted: true });
    expect(body.data.newExposurePermitted).toBe(true);
    expect(body.data.liveExecutionEnabled).toBe(true);
  });

  it("blocks new exposure for an exchange-confirmed margin mode mismatch", async () => {
    primeLiveEntryReadiness(2, "ISOLATED");
    const response = await GET(new Request("http://localhost/api/rextora/scalp-arena/live-account?readOnly=true&symbol=BTCUSDT"));
    const body = await response.json();
    expect(body.data.newExposurePermitted).toBe(false);
    expect(body.data.newExposureBlockReasons.join(" ")).toContain("증거금 방식 불일치: Arena 요청 CROSSED · Binance 확인 ISOLATED");
  });

  it("shows an explicit unavailable state and never falls back to simulated account values", async () => {
    const response = await GET(new Request("http://localhost/api/rextora/scalp-arena/live-account"));
    const body = await response.json();
    expect(body.data).toMatchObject({ status: "unavailable", source: "unavailable", liveExecutionReady: false, liveExecutionEnabled: false, liveModeSelectable: true, accountConnected: false });
    expect(body.data.capabilityBlockReasons).not.toContain("거래 설정에서 실전매매 허용을 켜야 합니다.");
    expect(body.data.capabilityBlockReasons).not.toContain("위험 한도를 검토하고 확인해야 합니다.");
    expect(JSON.stringify(body)).not.toContain("10000");
    expect(mocked.getAccount).not.toHaveBeenCalled();
    expect(mocked.getBalance).not.toHaveBeenCalled();
  });

  it("returns real account fields only from complete authenticated read responses", async () => {
    mocked.hasCredentials.mockReturnValue(true);
    mocked.getAccount.mockResolvedValue({ ok: true, data: {
      totalWalletBalance: "1000", totalMarginBalance: "1020", totalUnrealizedProfit: "20", availableBalance: "800",
    } });
    mocked.getBalance.mockResolvedValue({ ok: true, data: [{ asset: "USDT", balance: "1000", availableBalance: "800" }] });
    mocked.getPositions.mockResolvedValue({ ok: true, data: [{
      symbol: "BTCUSDT", positionAmt: "0.01", entryPrice: "50000", markPrice: "50100", unRealizedProfit: "1", leverage: "3", positionSide: "BOTH", marginType: "isolated", liquidationPrice: "30000",
    }] });
    mocked.getSymbolConfiguration.mockResolvedValue({ ok: true, data: { symbol: "BTCUSDT", marginType: "ISOLATED", isAutoAddMargin: false, leverage: 3, maxNotionalValue: "250000" } });
    mocked.getOpenOrders.mockResolvedValue({ ok: true, data: [] });
    mocked.getConfiguration.mockResolvedValue({ ok: true, data: { canTrade: true, dualSidePosition: false, multiAssetsMargin: false } });

    const response = await GET(new Request("http://localhost/api/rextora/scalp-arena/live-account"));
    const body = await response.json();
    expect(body.data).toMatchObject({
      status: "connected", liveExecutionReady: false, liveExecutionEnabled: false,
      source: "Binance authenticated read-only",
      account: { equity: 1020, availableBalance: 800, unrealizedPnl: 20, unit: "USDT", positionMode: "one-way", multiAssetsMargin: false, canTrade: true, futuresAccountV2CanTrade: true, accountConfigurationCanTrade: true, accountCapabilityContradictory: false, openPositionCount: 1, positions: [{ symbol: "BTCUSDT", leverage: 3 }] },
    });
    expect(body.data.account.positions[0].arenaTracked).toBe(false);
    expect(body.data.positionClosurePermitted).toBe(false);
    expect(body.data.capabilityBlockReasons).toContain("Arena가 이 계정 세션에서 추적하지 않는 포지션은 자동 채택하거나 Arena에서 종료하지 않습니다. 기존 포지션 관리 경로를 사용하세요.");
  });

  it("uses accountConfig as capability and fails closed on a documented account V2 contradiction", async () => {
    mocked.hasCredentials.mockReturnValue(true);
    mocked.getAccount.mockResolvedValue({ ok: true, data: { totalWalletBalance: "1000", totalMarginBalance: "1000", totalUnrealizedProfit: "0", availableBalance: "900", canTrade: true } });
    mocked.getBalance.mockResolvedValue({ ok: true, data: [{ asset: "USDT", balance: "1000", availableBalance: "900" }] });
    mocked.getPositions.mockResolvedValue({ ok: true, data: [] });
    mocked.getOpenOrders.mockResolvedValue({ ok: true, data: [] });
    mocked.getConfiguration.mockResolvedValue({ ok: true, data: { canTrade: false, dualSidePosition: false, multiAssetsMargin: true } });
    const response = await GET(new Request("http://localhost/api/rextora/scalp-arena/live-account?readOnly=true"));
    const body = await response.json();
    expect(body.data.account).toMatchObject({ canTrade: false, futuresAccountV2CanTrade: true, accountConfigurationCanTrade: false, accountCapabilityContradictory: true, multiAssetsMargin: true });
    expect(body.data.capabilityBlockReasons.some((reason: string) => reason.includes("계정 capability 응답이 서로 달라")), JSON.stringify(body.data.capabilityBlockReasons)).toBe(true);
  });

  it("labels unavailable API key permission verification and keeps Live start disabled", async () => {
    mocked.hasCredentials.mockReturnValue(true);
    mocked.getAccount.mockResolvedValue({ ok: true, data: { totalWalletBalance: "1000", totalMarginBalance: "1000", totalUnrealizedProfit: "0", availableBalance: "900", canTrade: true } });
    mocked.getBalance.mockResolvedValue({ ok: true, data: [{ asset: "USDT", balance: "1000", availableBalance: "900" }] });
    mocked.getPositions.mockResolvedValue({ ok: true, data: [] });
    mocked.getOpenOrders.mockResolvedValue({ ok: true, data: [] });
    mocked.getConfiguration.mockResolvedValue({ ok: true, data: { canTrade: true, dualSidePosition: false, multiAssetsMargin: false } });
    mocked.getApiRestrictions.mockResolvedValue({ ok: false, data: undefined });
    const response = await GET(new Request("http://localhost/api/rextora/scalp-arena/live-account?readOnly=true"));
    const body = await response.json();
    expect(body.data.apiOrderPermission).toBe("unverified");
    expect(body.data.sessionStartPermitted).toBe(false);
    expect(body.data.capabilityBlockReasons.some((reason: string) => reason.includes("ORDER_PERMISSION_UNVERIFIED"))).toBe(true);
  });

  it("labels API Restrictions authentication failure separately from permission=false and unavailable", async () => {
    mocked.hasCredentials.mockReturnValue(true);
    mocked.getAccount.mockResolvedValue({ ok: true, data: { totalWalletBalance: "1000", totalMarginBalance: "1000", totalUnrealizedProfit: "0", availableBalance: "900" } });
    mocked.getBalance.mockResolvedValue({ ok: true, data: [{ asset: "USDT", balance: "1000", availableBalance: "900" }] });
    mocked.getPositions.mockResolvedValue({ ok: true, data: [] });
    mocked.getOpenOrders.mockResolvedValue({ ok: true, data: [] });
    mocked.getConfiguration.mockResolvedValue({ ok: true, data: { canTrade: true, dualSidePosition: false, multiAssetsMargin: false } });
    mocked.getApiRestrictions.mockResolvedValue({ ok: false, failureKind: "authentication", errorCode: -2015 });
    const response = await GET(new Request("http://localhost/api/rextora/scalp-arena/live-account?readOnly=true"));
    const body = await response.json();
    expect(body.data).toMatchObject({ apiOrderPermission: "authentication_failed", apiOrderPermissionFailure: "authentication", sessionStartPermitted: false, newExposurePermitted: false });
    expect(body.data.capabilityBlockReasons.some((reason: string) => reason.includes("인증 또는 IP 확인이 실패"))).toBe(true);
  });

  it("serves a pure read-only snapshot without initializing or recovering a Live session", async () => {
    mocked.hasCredentials.mockReturnValue(true);
    mocked.getAccount.mockResolvedValue({ ok: true, data: {
      totalWalletBalance: "1000", totalMarginBalance: "1010", totalUnrealizedProfit: "10", availableBalance: "700", canTrade: true,
    } });
    mocked.getBalance.mockResolvedValue({ ok: true, data: [{ asset: "USDT", balance: "1000", availableBalance: "700", accountAlias: "isolated", crossWalletBalance: "1000" }] });
    mocked.getPositions.mockResolvedValue({ ok: true, data: [] });
    mocked.getSymbolConfiguration.mockClear();
    mocked.getOpenOrders.mockResolvedValue({ ok: true, data: [{ symbol: "ETHUSDT", orderId: 4, side: "BUY", type: "LIMIT", status: "NEW", origQty: "0.1", price: "1000" }] });
    mocked.getAlgoOrders.mockResolvedValue({ ok: true, data: [{ symbol: "BTCUSDT", algoId: 8, clientAlgoId: "rxttestsl", orderType: "STOP_MARKET", algoStatus: "NEW", positionSide: "LONG", closePosition: true, triggerPrice: "45000" }] });
    mocked.getConfiguration.mockResolvedValue({ ok: true, data: { canTrade: true, dualSidePosition: false, multiAssetsMargin: false } });
    mocked.getSession.mockReturnValue({
      id: "isolated-recovery-session", status: "recovery_required", recoveryStatus: "uncertain",
      recoveryMessage: "isolated recovery fixture", executionState: "pending_or_uncertain",
      trackedPositions: [], pendingOrderIdentifiers: [], protectionIntents: [{ recoveryStatus: "AUTHORIZED" }],
      accountOwnership: { credentialBindingHash: "isolated-binding" }, authorizationScope: "close_only",
      startedAt: "2026-12-11T00:00:00.000Z", authorizedBy: "isolated-user",
    });

    const response = await GET(new Request("http://localhost/api/rextora/scalp-arena/live-account?readOnly=true"));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.data).toMatchObject({
      readOnly: true,
      status: "connected",
      account: { usdtWalletBalance: 1000, usdtAvailableBalance: 700, openPositionCount: 0, openOrderCount: 2, openAlgoOrderCount: 1, positionMode: "one-way", futuresAccountV2CanTrade: true, accountConfigurationCanTrade: true, accountCapabilityContradictory: false },
    });
    expect(body.data.apiOrderPermission).toBe("enabled");
    expect(body.data.observedAt).toEqual(expect.any(String));
    // A connected read-only request may run the safe capability check, but it
    // must never reconcile a session or perform protection recovery.
    expect(mocked.initializeProtection).toHaveBeenCalledTimes(1);
    expect(body.data.protectionReady).toBe(true);
    expect(mocked.reconcileSession).not.toHaveBeenCalled();
    expect(mocked.recoverProtection).not.toHaveBeenCalled();
    expect(body.data.session.id).toBe("isolated-recovery-session");
    expect(body.data.sessionRecoveryRequired).toBe(true);
  });

  it("automatically reconciles a persisted restarted session on the authenticated normal refresh", async () => {
    primeLiveEntryReadiness(2);
    const persisted = {
      id: "restart-session", status: "recovery_required", recoveryStatus: "recovery_required",
      recoveryMessage: "runtime changed", executionState: "idle", trackedPositions: [], pendingOrderIdentifiers: [],
      protectionIntents: [], accountOwnership: { credentialBindingHash: "isolated-binding" }, authorizationScope: "close_only",
      startedAt: new Date().toISOString(), authorizedBy: "isolated-user", approvedRiskConfiguration: {},
    };
    mocked.getSession.mockReturnValue(persisted);
    mocked.reconcileSession.mockReturnValue({ ...persisted, recoveryStatus: "verified", recoveryMessage: "exchange state verified", lastReconciledAt: new Date().toISOString() });

    const response = await GET(new Request("http://localhost/api/rextora/scalp-arena/live-account?symbol=BTCUSDT"));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(mocked.reconcileSession).toHaveBeenCalledOnce();
    expect(mocked.reconcileSession).toHaveBeenCalledWith(expect.objectContaining({
      ownerUserId: "isolated-user", accountBindingHash: "isolated-binding", positions: [], ordersAvailable: true,
    }));
    expect(body.data.sessionRecoveryStatus).toBe("verified");
    expect(body.data.liveSessionAuthorized).toBe(false);
    expect(mocked.recoverProtection).not.toHaveBeenCalled();
  });

  it("blocks automatic Live session reconciliation when REXTORA_LIVE_APPROVED=false or external side effects are blocked", async () => {
    primeLiveEntryReadiness(2);
    const persisted = {
      id: "restart-session", status: "recovery_required", recoveryStatus: "recovery_required",
      recoveryMessage: "runtime changed", executionState: "idle", trackedPositions: [], pendingOrderIdentifiers: [],
      protectionIntents: [], accountOwnership: { credentialBindingHash: "isolated-binding" }, authorizationScope: "close_only",
      startedAt: new Date().toISOString(), authorizedBy: "isolated-user", approvedRiskConfiguration: {},
    };
    mocked.getSession.mockReturnValue(persisted);

    mocked.liveApproved.mockReturnValue(false);
    mocked.externalBlocked.mockReturnValue(false);
    await GET(new Request("http://localhost/api/rextora/scalp-arena/live-account?symbol=BTCUSDT"));
    expect(mocked.reconcileSession).not.toHaveBeenCalled();

    mocked.liveApproved.mockReturnValue(true);
    mocked.externalBlocked.mockReturnValue(true);
    await GET(new Request("http://localhost/api/rextora/scalp-arena/live-account?symbol=BTCUSDT"));
    expect(mocked.reconcileSession).not.toHaveBeenCalled();
  });

  it("distinguishes verified zero USDT values from an absent USDT row and tolerates unavailable optional BNB status", async () => {
    mocked.hasCredentials.mockReturnValue(true);
    mocked.getAccount.mockResolvedValue({ ok: true, data: {
      totalWalletBalance: "0", totalMarginBalance: "0", totalUnrealizedProfit: "0", availableBalance: "0", canTrade: true,
    } });
    mocked.getBalance.mockResolvedValue({ ok: true, data: [] });
    mocked.getPositions.mockResolvedValue({ ok: true, data: [] });
    mocked.getOpenOrders.mockResolvedValue({ ok: true, data: [] });
    mocked.getAlgoOrders.mockResolvedValue({ ok: true, data: [] });
    mocked.getConfiguration.mockResolvedValue({ ok: true, data: { canTrade: true, dualSidePosition: false, multiAssetsMargin: false } });
    mocked.getFeeBurn.mockResolvedValue({ ok: false, data: undefined });

    const response = await GET(new Request("http://localhost/api/rextora/scalp-arena/live-account?readOnly=true"));
    const body = await response.json();
    expect(body.data.status).toBe("connected");
    expect(body.data.account).toMatchObject({ equity: 0, walletBalance: 0, availableBalance: 0, unrealizedPnl: 0, usdtWalletBalance: null, usdtAvailableBalance: null, bnbFeeBurn: null });
    expect(body.data.sources).toMatchObject({ usdtBalance: "unavailable", usdtAvailableBalance: "unavailable", bnbFeeBurn: "unavailable" });
  });
});
