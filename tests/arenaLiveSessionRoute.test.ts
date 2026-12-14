import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  permission: vi.fn(),
  authenticated: vi.fn(),
  manualEntry: vi.fn(),
  exit: vi.fn(),
  account: vi.fn(),
  accountBinding: vi.fn(),
  positions: vi.fn(),
  orders: vi.fn(),
  algoOrders: vi.fn(),
  userTrades: vi.fn(),
  fundingIncome: vi.fn(),
  historicalSpot: vi.fn(),
  changeLeverage: vi.fn(),
  changeMarginType: vi.fn(),
  leverageBrackets: vi.fn(),
  symbolConfiguration: vi.fn(),
  currentSymbolConfiguration: { symbol: "BTCUSDT", leverage: 2, marginType: "CROSSED" as "CROSSED" | "ISOLATED" },
  balancePercentOrderNotional: vi.fn(),
  context: vi.fn(),
  readiness: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("../src/lib/rextora/auth/requireUser", () => ({ requirePermission: mocks.permission, requireAuthenticatedUser: mocks.authenticated }));
vi.mock("../src/lib/rextora/config", () => ({ getConfig: () => ({ binance: { testnet: false } }) }));
vi.mock("../src/lib/rextora/liveSafetyGate", () => ({ evaluateLiveSafetyGate: () => ({ passed: true, blockedReasons: [] }) }));
vi.mock("../src/lib/rextora/liveExecutionEngine", () => ({ executeLiveManualEntry: mocks.manualEntry, executeLiveExit: mocks.exit, balancePercentOrderNotional: mocks.balancePercentOrderNotional }));
vi.mock("../src/lib/rextora/binance/binanceReadOnlyService", () => ({ getPositionRisk: mocks.positions, getOpenOrders: mocks.orders, getOpenAlgoOrders: mocks.algoOrders, getFuturesUserTradesReadOnly: mocks.userTrades, getFuturesFundingIncomeReadOnly: mocks.fundingIncome, getHistoricalSpotPriceReadOnly: mocks.historicalSpot, getFuturesLeverageBracketsReadOnly: mocks.leverageBrackets, getFuturesSymbolConfigurationReadOnly: mocks.symbolConfiguration }));
vi.mock("../src/lib/rextora/binance/binanceTradeService", () => ({ changeLeverage: mocks.changeLeverage, changeMarginType: mocks.changeMarginType }));
vi.mock("../src/lib/rextora/settings/settingsService", () => ({ getRextoraSettings: () => ({
  trading: { allowLiveTrading: true, liveTradingEnabled: true, maxLeverage: 5, defaultLeverage: 2, marginType: "CROSSED" },
  risk: { riskSettingsConfirmed: true, maxDailyLossPct: -5, maxTotalLossPct: -10, maxConsecutiveLosses: 3, maxPositions: 2, maxPositionSizePct: 10, maxPositionNotionalUsdt: 500, maxTradesPerDay: 10, maxTradesPerSymbolPerDay: 3 },
  execution: { positionSizeMode: "FIXED_USDT", positionSizePct: 2, fixedOrderUsdt: 100, maxConcurrentPositions: 2, defaultLeverage: 2 },
  tpSl: { serverTpSlRequired: true, takeProfitPct: 2, stopLossPct: 1, useAtrBasedTpSl: false, atrTpMultiplier: 1.5, atrSlMultiplier: 1 },
}) }));
vi.mock("../src/lib/rextora/settings/settingsValidation", () => ({ validateSettings: () => ({ ok: true }) }));
vi.mock("../src/lib/rextora/serverTpSlReadiness", () => ({ initializeServerTpSlManagerReadiness: vi.fn().mockResolvedValue({ managerReady: true, reason: "ready" }) }));
vi.mock("../src/lib/rextora/serverTpSlManager", () => ({ createLiveExecutionContext: mocks.context }));
vi.mock("../src/lib/rextora/scalpArena/liveAccount", () => ({ getArenaLiveAccountSnapshot: mocks.account, getArenaLiveAccountBindingHash: mocks.accountBinding }));
vi.mock("../src/lib/rextora/storage/auditStore", () => ({ appendAuditLog: mocks.audit }));

import { GET, POST } from "../app/api/rextora/scalp-arena/live-session/route";
import { ensureArenaLivePreferences, saveArenaLivePreferences } from "../src/lib/rextora/scalpArena/store";
import { getRextoraSettings } from "../src/lib/rextora/settings/settingsService";
import { readFundingRange, readUserTradesRange } from "../src/lib/rextora/scalpArena/liveAccountingRead";
import { endArenaLiveSession, getArenaLiveSession, markArenaLiveExecutionState, resetArenaLiveSessionStoreForTests, runArenaLiveActionOnce, setArenaLiveRuntimeIdForTests, startArenaLiveSession } from "../src/lib/rextora/scalpArena/liveSessionStore";

const ceo = { userId: "live-user-a", username: "owner", role: "ceo" };
let previousDataRoot: string | undefined;
let isolatedDataRoot = "";

function request(body: Record<string, unknown>) {
  return new Request("http://localhost/api/rextora/scalp-arena/live-session", {
    method: "POST", headers: { "content-type": "application/json", origin: "http://localhost", host: "localhost" }, body: JSON.stringify(body),
  });
}

describe("Arena manual Live session API contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    previousDataRoot = process.env.REXTORA_DATA_DIR;
    isolatedDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "arena-live-route-"));
    process.env.REXTORA_DATA_DIR = isolatedDataRoot;
    resetArenaLiveSessionStoreForTests();
    mocks.permission.mockImplementation((_request: Request, _permission: string) => ({ ok: true, user: ceo }));
    mocks.authenticated.mockReturnValue({ ok: true, user: ceo });
    mocks.account.mockReset();
    mocks.account.mockResolvedValue({ status: "connected", source: "Binance authenticated read-only", apiOrderPermission: "enabled", account: { canTrade: true, futuresAccountCanTrade: true, accountConfigurationCanTrade: true, multiAssetsMargin: false, openPositionCount: 0, openOrderCount: 0, openAlgoOrderCount: 0, availableBalance: 10_000 } });
    mocks.currentSymbolConfiguration = { symbol: "BTCUSDT", leverage: 2, marginType: "CROSSED" };
    mocks.symbolConfiguration.mockImplementation(async (symbol: string) => ({ ok: true, data: { ...mocks.currentSymbolConfiguration, symbol } }));
    mocks.accountBinding.mockReturnValue("test-account-binding");
    mocks.positions.mockReset();
    mocks.positions.mockResolvedValue({ ok: true, data: [] });
    mocks.orders.mockResolvedValue({ ok: true, data: [] });
    mocks.algoOrders.mockResolvedValue({ ok: true, data: [] });
    mocks.userTrades.mockResolvedValue({ ok: true, data: [] });
    mocks.fundingIncome.mockResolvedValue({ ok: true, data: [] });
    mocks.historicalSpot.mockResolvedValue({ ok: false, data: null });
    mocks.changeLeverage.mockResolvedValue({ symbol: "BTCUSDT", leverage: 2, maxNotionalValue: "50000" });
    mocks.changeMarginType.mockResolvedValue({ code: 200, msg: "success" });
    mocks.leverageBrackets.mockResolvedValue({ ok: true, data: { symbol: "BTCUSDT", brackets: [{ bracket: 1, initialLeverage: 100, notionalFloor: 0, notionalCap: 50_000, maintMarginRatio: 0.004, cum: 0 }] } });
    mocks.balancePercentOrderNotional.mockImplementation((percent: number, balance: number) => balance * percent / 100);
    mocks.context.mockReturnValue({ mode: "LIVE", requestId: "route-test", liveApproved: true, preflightPassed: true, riskPassed: true, serverTpSlSatisfied: true });
    mocks.manualEntry.mockResolvedValue({ ok: true, mode: "LIVE", serviceState: "live-ready", message: "fill confirmed", execution: { symbol: "BTCUSDT", direction: "LONG", clientOrderId: "rxtmtest12345", status: "FILLED", quantity: 0.01, averagePrice: 50000, protection: "verified" } });
    mocks.exit.mockResolvedValue({ ok: true, mode: "LIVE", serviceState: "live-ready", message: "closed", execution: { symbol: "BTCUSDT", direction: "LONG", positionSide: "BOTH", orderId: 1, clientOrderId: "rxtclose-test", status: "FILLED", executedQuantity: 0.01, averagePrice: 50010, remainingQuantity: 0 } });
  });

  afterEach(() => {
    if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousDataRoot;
    if (isolatedDataRoot) fs.rmSync(isolatedDataRoot, { recursive: true, force: true });
  });

  it("requires explicit owner confirmation before creating a user-owned Live session", async () => {
    const rejected = await POST(request({ action: "start", actionId: "start_req_0001", confirmLive: false }));
    expect(rejected.status).toBe(400);
    expect(getArenaLiveSession(ceo.userId)).toBeNull();
    const accepted = await POST(request({ action: "start", actionId: "start_req_0002", confirmLive: true, symbol: "BTCUSDT" }));
    expect(accepted.status, await accepted.clone().text()).toBe(200);
    expect(getArenaLiveSession(ceo.userId)).toMatchObject({ status: "active", ownerUserId: ceo.userId, authorizedBy: "owner", explicitConfirmation: true });
    expect(getArenaLiveSession("other-user")).toBeNull();
  });

  it("applies requested Arena symbol leverage only after the single activation confirmation and confirms read-back", async () => {
    const current = ensureArenaLivePreferences(ceo.userId, getRextoraSettings());
    saveArenaLivePreferences({ ownerUserId: ceo.userId, patch: { requestedLeverage: 3 }, expectedRevision: current.livePreferencesRevision ?? current.revision, current: current.livePreferences!, now: Date.now() });
    mocks.changeLeverage.mockImplementation(async (symbol: string, leverage: number) => {
      mocks.currentSymbolConfiguration = { ...mocks.currentSymbolConfiguration, symbol, leverage };
      return { symbol, leverage, maxNotionalValue: "50000" };
    });
    const response = await POST(request({ action: "start", actionId: "start_config_auto_001", confirmLive: true, symbol: "BTCUSDT" }));
    expect(response.status, await response.clone().text()).toBe(200);
    expect(mocks.changeLeverage).toHaveBeenCalledWith("BTCUSDT", 3, expect.objectContaining({ mode: "LIVE" }));
    expect(mocks.currentSymbolConfiguration).toMatchObject({ leverage: 3, marginType: "CROSSED" });
    expect(getArenaLiveSession(ceo.userId)).toMatchObject({ status: "active", authorizationScope: "new_exposure_and_close" });
  });

  it("supports restart -> exchange reconciliation -> explicit reauthorization without exchange mutations", async () => {
    const session = startArenaLiveSession({ ownerUserId: ceo.userId, authorizedBy: ceo.username, environment: "mainnet", accountBindingHash: "test-account-binding" });
    setArenaLiveRuntimeIdForTests("fixture-server-instance-after-restart");
    expect(getArenaLiveSession(ceo.userId)).toMatchObject({ status: "recovery_required", recoveryStatus: "recovery_required", authorizationScope: "close_only" });
    mocks.account.mockResolvedValue({
      status: "connected", source: "isolated authenticated read-only fixture", observedAt: new Date().toISOString(), apiOrderPermission: "enabled",
      sources: { positions: "available", openOrders: "available", protectiveOrders: "available" },
      account: { canTrade: true, multiAssetsMargin: false, openPositionCount: 0, openOrderCount: 0, openAlgoOrderCount: 0, positions: [], availableBalance: 10_000 },
    });

    const reconcileResponse = await POST(request({ action: "reconcile" }));
    expect(reconcileResponse.status, await reconcileResponse.clone().text()).toBe(200);
    expect((await reconcileResponse.json()).data.reconciliation).toMatchObject({
      verified: true, positionsVerified: true, generalOrdersVerified: true, algoOrdersVerified: true,
      openPositionCount: 0, openOrderCount: 0, openAlgoOrderCount: 0,
    });
    expect(getArenaLiveSession(ceo.userId)).toMatchObject({ id: session.id, status: "recovery_required", recoveryStatus: "verified", authorizationScope: "close_only", executionState: "idle" });
    expect(mocks.manualEntry).not.toHaveBeenCalled();
    expect(mocks.exit).not.toHaveBeenCalled();
    expect(mocks.changeLeverage).not.toHaveBeenCalled();
    expect(mocks.changeMarginType).not.toHaveBeenCalled();

    const reauthorizeResponse = await POST(request({ action: "reauthorize", actionId: "reauth_after_restart", confirmLive: true, confirmationText: "실전 거래 시작" }));
    expect(reauthorizeResponse.status, await reauthorizeResponse.clone().text()).toBe(200);
    expect(getArenaLiveSession(ceo.userId)).toMatchObject({ id: session.id, status: "active", authorizationScope: "new_exposure_and_close", recoveryStatus: "ready", authorizedBy: "owner" });
    expect(mocks.manualEntry).not.toHaveBeenCalled();
    setArenaLiveRuntimeIdForTests("fixture-server-instance-after-second-restart");
    expect(getArenaLiveSession(ceo.userId)).toMatchObject({ id: session.id, status: "recovery_required", recoveryStatus: "recovery_required", authorizationScope: "close_only" });
  });

  it("reconciles protected open positions but keeps the session close-only and refuses reauthorization", async () => {
    const session = startArenaLiveSession({ ownerUserId: ceo.userId, authorizedBy: ceo.username, environment: "mainnet", accountBindingHash: "test-account-binding" });
    await runArenaLiveActionOnce({
      ownerUserId: ceo.userId, sessionId: session.id, actionId: "filled_entry_before_restart", action: "long", symbol: "BTCUSDT",
      work: async () => ({ ok: true, execution: { symbol: "BTCUSDT", direction: "LONG", clientOrderId: "rxtm-recovered-pos", status: "FILLED", quantity: 0.01, averagePrice: 50_000, protection: "verified", protectionOrderIds: [41, 42] } }),
    });
    setArenaLiveRuntimeIdForTests("fixture-runtime-with-open-protected-position");
    getArenaLiveSession(ceo.userId);
    mocks.account.mockResolvedValue({
      status: "connected", source: "isolated authenticated read-only fixture", observedAt: new Date().toISOString(), apiOrderPermission: "enabled",
      sources: { positions: "available", openOrders: "available", protectiveOrders: "available" },
      account: { canTrade: true, multiAssetsMargin: false, openPositionCount: 1, openOrderCount: 2, openAlgoOrderCount: 2, positions: [{ symbol: "BTCUSDT", positionSide: "LONG", quantity: 0.01, entryPrice: 50_000, protection: "verified", protectionOrderIds: [41, 42] }] },
    });
    const reconciliation = await POST(request({ action: "reconcile" }));
    expect(reconciliation.status, await reconciliation.clone().text()).toBe(200);
    expect(getArenaLiveSession(ceo.userId)).toMatchObject({ status: "recovery_required", recoveryStatus: "verified", authorizationScope: "close_only", trackedPositions: [{ symbol: "BTCUSDT", positionSide: "LONG", quantity: 0.01, protection: "verified" }] });
    const reauthorize = await POST(request({ action: "reauthorize", actionId: "reauth_with_open_position", confirmLive: true, confirmationText: "실전 거래 시작" }));
    expect(reauthorize.status).toBe(409);
    expect(await reauthorize.text()).toContain("실제 포지션 1개");
    expect(getArenaLiveSession(ceo.userId)).toMatchObject({ status: "recovery_required", authorizationScope: "close_only" });
    expect(mocks.manualEntry).not.toHaveBeenCalled();
    expect(mocks.exit).not.toHaveBeenCalled();
  });

  it("does not clear recovery when a position/order source is unavailable or the snapshot is stale", async () => {
    const session = startArenaLiveSession({ ownerUserId: ceo.userId, authorizedBy: ceo.username, environment: "mainnet", accountBindingHash: "test-account-binding" });
    setArenaLiveRuntimeIdForTests("fixture-server-instance-after-restart-2");
    getArenaLiveSession(ceo.userId);
    mocks.account.mockResolvedValue({
      status: "connected", source: "incomplete read-only fixture", observedAt: new Date().toISOString(),
      sources: { positions: "available", openOrders: "available", protectiveOrders: "unavailable" },
      account: { canTrade: true, openPositionCount: 0, openOrderCount: 0, openAlgoOrderCount: 0, positions: [] },
    });
    const incomplete = await POST(request({ action: "reconcile" }));
    expect(incomplete.status).toBe(503);
    expect(getArenaLiveSession(ceo.userId)).toMatchObject({ id: session.id, status: "recovery_required", recoveryStatus: "recovery_required" });

    mocks.account.mockResolvedValue({
      status: "connected", source: "stale read-only fixture", observedAt: new Date(Date.now() - 31_000).toISOString(),
      sources: { positions: "available", openOrders: "available", protectiveOrders: "available" },
      account: { canTrade: true, openPositionCount: 0, openOrderCount: 0, openAlgoOrderCount: 0, positions: [] },
    });
    const stale = await POST(request({ action: "reconcile" }));
    expect(stale.status).toBe(503);
    expect(getArenaLiveSession(ceo.userId)).toMatchObject({ id: session.id, status: "recovery_required", recoveryStatus: "recovery_required" });
    expect(mocks.manualEntry).not.toHaveBeenCalled();
  });

  it("does not start Live when the stored isolated request conflicts with Multi-Assets account mode", async () => {
    const current = ensureArenaLivePreferences(ceo.userId, getRextoraSettings());
    saveArenaLivePreferences({ ownerUserId: ceo.userId, patch: { marginType: "ISOLATED" }, expectedRevision: current.livePreferencesRevision ?? current.revision, current: current.livePreferences! , now: Date.now() });
    mocks.account.mockResolvedValue({ status: "connected", source: "read-only fixture", apiOrderPermission: "enabled", account: { canTrade: true, futuresAccountCanTrade: true, accountConfigurationCanTrade: true, multiAssetsMargin: true, openPositionCount: 0, openOrderCount: 0, openAlgoOrderCount: 0, availableBalance: 10_000 } });
    const response = await POST(request({ action: "start", actionId: "start_mam_0001", confirmLive: true, confirmationText: "실전 거래 시작" }));
    expect(response.status).toBe(409);
    expect(await response.text()).toContain("Multi-Assets");
    expect(getArenaLiveSession(ceo.userId)).toBeNull();
  });

  it("changes a saved symbol margin mode only through explicit owner confirmation and read-back", async () => {
    await POST(request({ action: "start", actionId: "start_margin_001", confirmLive: true, confirmationText: "실전 거래 시작" }));
    mocks.positions
      .mockResolvedValueOnce({ ok: true, data: [{ symbol: "BTCUSDT", positionAmt: "0", marginType: "isolated" }] })
      .mockResolvedValueOnce({ ok: true, data: [{ symbol: "BTCUSDT", positionAmt: "0", marginType: "crossed" }] });
    const response = await POST(request({ action: "change-margin-type", actionId: "margin_change_001", symbol: "BTCUSDT", marginType: "CROSSED", confirmationText: "증거금 방식 변경 BTCUSDT CROSSED", confirmMarginTypeChange: true }));
    expect(response.status, await response.clone().text()).toBe(200);
    expect((await response.json()).data).toMatchObject({ confirmed: true, symbol: "BTCUSDT", marginType: "CROSSED" });
    expect(mocks.changeMarginType).toHaveBeenCalledOnce();
    expect(mocks.changeMarginType).toHaveBeenCalledWith("BTCUSDT", "CROSSED", expect.objectContaining({ mode: "LIVE" }));
    expect(getArenaLiveSession(ceo.userId)?.executionState).toBe("idle");
  });

  it("changes the saved Live leverage only through explicit confirmation and exchange confirmation", async () => {
    await POST(request({ action: "start", actionId: "start_leverage_001", confirmLive: true, confirmationText: "실전 거래 시작" }));
    const response = await POST(request({ action: "change-leverage", actionId: "leverage_change_001", symbol: "BTCUSDT", leverage: 2, confirmationText: "레버리지 변경 BTCUSDT 2배", confirmLeverageChange: true }));
    expect(response.status, await response.clone().text()).toBe(200);
    expect((await response.json()).data).toMatchObject({ confirmed: true, symbol: "BTCUSDT", leverage: 2 });
    expect(mocks.changeLeverage).toHaveBeenCalledOnce();
    expect(mocks.changeLeverage).toHaveBeenCalledWith("BTCUSDT", 2, expect.objectContaining({ mode: "LIVE" }));
  });

  it("allows explicit leverage configuration independently of an infeasible future order size", async () => {
    mocks.account.mockResolvedValue({ status: "connected", source: "isolated read-only fixture", apiOrderPermission: "enabled", account: {
      canTrade: true, futuresAccountCanTrade: true, accountConfigurationCanTrade: true, multiAssetsMargin: false,
      openPositionCount: 0, openOrderCount: 0, openAlgoOrderCount: 0, availableBalance: 1,
    } });
    const started = await POST(request({ action: "start", actionId: "start_smallbal_1", confirmLive: true, confirmationText: "실전 거래 시작" }));
    expect(started.status, await started.clone().text()).toBe(200);
    const response = await POST(request({ action: "change-leverage", actionId: "leverage_smallbal_1", symbol: "BTCUSDT", leverage: 2, confirmationText: "레버리지 변경 BTCUSDT 2배", confirmLeverageChange: true }));
    expect(response.status, await response.clone().text()).toBe(200);
    expect(mocks.changeLeverage).toHaveBeenCalledOnce();
    expect(mocks.balancePercentOrderNotional).not.toHaveBeenCalled();
    expect(mocks.account).toHaveBeenCalled();
  });

  it("does not retry uncertain leverage changes and blocks when an exchange algo order exists", async () => {
    await POST(request({ action: "start", actionId: "start_leverage_002", confirmLive: true, confirmationText: "실전 거래 시작" }));
    mocks.changeLeverage.mockResolvedValueOnce({ symbol: "BTCUSDT", leverage: 0, maxNotionalValue: "0" });
    const body = { action: "change-leverage", actionId: "leverage_change_002", symbol: "BTCUSDT", leverage: 2, confirmationText: "레버리지 변경 BTCUSDT 2배", confirmLeverageChange: true };
    const uncertain = await POST(request(body));
    expect(uncertain.status).toBe(409);
    expect(mocks.changeLeverage).toHaveBeenCalledOnce();
    expect(getArenaLiveSession(ceo.userId)?.executionState).toBe("pending_or_uncertain");
    const retry = await POST(request({ ...body, actionId: "leverage_change_003" }));
    expect(retry.status).toBe(409);
    expect(mocks.changeLeverage).toHaveBeenCalledOnce();

    resetArenaLiveSessionStoreForTests();
    await POST(request({ action: "start", actionId: "start_leverage_004", confirmLive: true, confirmationText: "실전 거래 시작" }));
    mocks.account.mockResolvedValueOnce({ status: "connected", source: "read-only fixture", account: { canTrade: true, openPositionCount: 0, openOrderCount: 0, openAlgoOrderCount: 1, availableBalance: 1000 } });
    const blocked = await POST(request({ ...body, actionId: "leverage_change_004" }));
    expect(blocked.status).toBe(409);
    expect(mocks.changeLeverage).toHaveBeenCalledOnce();
  });

  it("requires the exact phrase and refuses margin mutation when an account position exists", async () => {
    await POST(request({ action: "start", actionId: "start_margin_002", confirmLive: true, confirmationText: "실전 거래 시작" }));
    const phraseRejected = await POST(request({ action: "change-margin-type", actionId: "margin_change_002", symbol: "BTCUSDT", marginType: "CROSSED", confirmationText: "wrong", confirmMarginTypeChange: true }));
    expect(phraseRejected.status).toBe(400);
    mocks.account.mockResolvedValueOnce({ status: "connected", source: "read-only fixture", account: { canTrade: true, openPositionCount: 1, openOrderCount: 0, openAlgoOrderCount: 0 } });
    const blocked = await POST(request({ action: "change-margin-type", actionId: "margin_change_003", symbol: "BTCUSDT", marginType: "CROSSED", confirmationText: "증거금 방식 변경 BTCUSDT CROSSED", confirmMarginTypeChange: true }));
    expect(blocked.status).toBe(409);
    expect(mocks.changeMarginType).not.toHaveBeenCalled();
  });

  it("does not repeat an uncertain margin mutation and changes the session to recovery-required", async () => {
    await POST(request({ action: "start", actionId: "start_margin_004", confirmLive: true, confirmationText: "실전 거래 시작" }));
    mocks.positions
      .mockResolvedValueOnce({ ok: true, data: [{ symbol: "BTCUSDT", positionAmt: "0", marginType: "isolated" }] })
      .mockResolvedValueOnce({ ok: true, data: [{ symbol: "BTCUSDT", positionAmt: "0", marginType: "isolated" }] });
    const body = { action: "change-margin-type", actionId: "margin_change_004", symbol: "BTCUSDT", marginType: "CROSSED", confirmationText: "증거금 방식 변경 BTCUSDT CROSSED", confirmMarginTypeChange: true };
    const first = await POST(request(body));
    expect(first.status, await first.clone().text()).toBe(409);
    expect(mocks.changeMarginType).toHaveBeenCalledOnce();
    expect(getArenaLiveSession(ceo.userId)?.executionState).toBe("pending_or_uncertain");
    const retry = await POST(request({ ...body, actionId: "margin_change_005" }));
    expect(retry.status).toBe(409);
    expect(mocks.changeMarginType).toHaveBeenCalledOnce();
  });

  it("reconciles a delayed ended-session fill and funding read-only, then exposes the persisted owner history", async () => {
    const session = startArenaLiveSession({ ownerUserId: ceo.userId, authorizedBy: ceo.username, environment: "mainnet", accountBindingHash: "test-account-binding" });
    await runArenaLiveActionOnce({
      ownerUserId: ceo.userId, sessionId: session.id, actionId: "acct_order_ref_1", action: "long", symbol: "BTCUSDT",
      work: async () => ({ ok: true, execution: { symbol: "BTCUSDT", direction: "LONG", positionSide: "LONG", clientOrderId: "acct-order-ref", orderId: 91, status: "FILLED", quantity: 1, averagePrice: 100, protection: "verified" } }),
    });
    const fillTime = Date.parse(session.startedAt);
    endArenaLiveSession(ceo.userId);
    mocks.userTrades.mockResolvedValue({ ok: true, data: [{ symbol: "BTCUSDT", id: 71, orderId: 91, side: "BUY", positionSide: "LONG", price: "100", qty: "1", realizedPnl: "2", commission: "0.1", commissionAsset: "USDT", maker: false, buyer: true, time: fillTime }] });
    mocks.fundingIncome.mockResolvedValue({ ok: true, data: [{ symbol: "BTCUSDT", incomeType: "FUNDING_FEE", income: "-0.2", asset: "USDT", info: "funding", time: fillTime, tranId: 97, tradeId: "71" }] });

    const reconciledResponse = await POST(request({ action: "reconcile_accounting", sessionId: session.id }));
    expect(reconciledResponse.status, await reconciledResponse.clone().text()).toBe(200);
    const reconciled = await reconciledResponse.json() as { data?: { session?: { id: string; status: string; accounting?: { netPnlUsdt: number | null; fills: Array<{ commissionAsset: string }>; fundingUsdt: number | null } } } };
    expect(reconciled.data?.session).toMatchObject({ id: session.id, status: "ended", accounting: { netPnlUsdt: 1.7, fills: [{ commissionAsset: "USDT" }], fundingUsdt: -0.2 } });
    expect(mocks.userTrades).toHaveBeenCalled();
    expect(mocks.fundingIncome).toHaveBeenCalled();
    expect(mocks.manualEntry).not.toHaveBeenCalled();
    expect(mocks.exit).not.toHaveBeenCalled();

    const historyResponse = await GET(new Request("http://localhost/api/rextora/scalp-arena/live-session?history=1"));
    const history = await historyResponse.json() as { data?: { sessions?: Array<{ id: string; status: string; accounting?: { netPnlUsdt: number | null } }> } };
    expect(history.data?.sessions).toMatchObject([{ id: session.id, status: "ended", accounting: { netPnlUsdt: 1.7 } }]);
  });

  it("continues a full user-trades page by fromId and bounds records to the requested time range", async () => {
    const firstPage = Array.from({ length: 1000 }, (_, index) => ({ symbol: "BTCUSDT", id: index + 1, orderId: 999, side: "BUY", positionSide: "LONG", price: "100", qty: "1", realizedPnl: "0", commission: "0", commissionAsset: "USDT", maker: false, buyer: true, time: 150 }));
    firstPage[70] = { ...firstPage[70]!, orderId: 91 };
    mocks.userTrades.mockImplementation(async (query: { fromId?: number }) => query.fromId == null
      ? { ok: true, data: firstPage }
      : { ok: true, data: [{ ...firstPage[0]!, id: 1001, time: 201 }] });
    const result = await readUserTradesRange("BTCUSDT", 100, 200);
    expect(result.complete).toBe(true);
    expect(result.trades).toHaveLength(1000);
    expect(mocks.userTrades).toHaveBeenNthCalledWith(2, { symbol: "BTCUSDT", fromId: 1001, limit: 1000 });
    expect(result.trades.some((trade) => trade.time > 200)).toBe(false);
  });

  it("subdivides a full income window because the USD-M income endpoint no longer pages", async () => {
    const rows = (firstId: number, count: number, time: number) => Array.from({ length: count }, (_, index) => ({
      symbol: "BTCUSDT", incomeType: "FUNDING_FEE", income: "-0.01", asset: "USDT", info: "funding", time, tranId: firstId + index, tradeId: String(firstId + index),
    }));
    mocks.fundingIncome.mockImplementation(async (query: { startTime: number; endTime: number }) => query.startTime === 0 && query.endTime === 99
      ? { ok: true, data: rows(1, 1000, 25) }
      : query.endTime <= 49 ? { ok: true, data: rows(1, 500, 25) } : { ok: true, data: rows(501, 500, 75) });
    const requestBudget = { used: 0 };
    const result = await readFundingRange(0, 99, requestBudget);
    expect(result.complete).toBe(true);
    expect(requestBudget.used).toBe(3);
    expect(mocks.fundingIncome).toHaveBeenCalledTimes(3);
  });

  it("routes manual LONG through the existing adapter and deduplicates repeated action IDs", async () => {
    await POST(request({ action: "start", actionId: "start_req_1001", confirmLive: true, confirmationText: "실전 거래 시작" }));
    const body = { action: "long", actionId: "manual_req_1001", symbol: "BTCUSDT" };
    await POST(request(body));
    await POST(request(body));
    expect(mocks.manualEntry).toHaveBeenCalledTimes(1);
    expect(mocks.manualEntry).toHaveBeenCalledWith(expect.objectContaining({
      symbol: "BTCUSDT", direction: "LONG", requestId: "manual_req_1001",
      sessionIdentity: { ownerUserId: ceo.userId, sessionId: getArenaLiveSession(ceo.userId)?.id, accountBindingHash: "test-account-binding" },
      executionSettings: expect.objectContaining({
        execution: expect.objectContaining({ fixedOrderUsdt: 100, defaultLeverage: 2 }),
        tpSl: expect.objectContaining({ takeProfitPct: 2, stopLossPct: 1 }),
      }),
    }));
    expect(getArenaLiveSession(ceo.userId)?.executionState).toBe("idle");
  });

  it("locks new exposure after an uncertain order and still routes close-only through executeLiveExit", async () => {
    await POST(request({ action: "start", actionId: "start_req_2001", confirmLive: true, confirmationText: "실전 거래 시작" }));
    mocks.manualEntry.mockResolvedValueOnce({ ok: true, mode: "LIVE", serviceState: "live-ready", message: "fill confirmed", execution: { symbol: "BTCUSDT", direction: "SHORT", clientOrderId: "rxtmfilledshort1", status: "FILLED", quantity: 0.01, averagePrice: 50000, protection: "verified" } });
    await POST(request({ action: "short", actionId: "manual_req_2001", symbol: "BTCUSDT" }));
    markArenaLiveExecutionState(ceo.userId, "pending_or_uncertain", "a separate order is unresolved");
    expect(getArenaLiveSession(ceo.userId)?.executionState).toBe("pending_or_uncertain");
    const rejected = await POST(request({ action: "long", actionId: "manual_req_2002", symbol: "BTCUSDT" }));
    expect(rejected.status).toBe(409);
    const closed = await POST(request({ action: "close", actionId: "close_req_2001", symbol: "BTCUSDT", positionSide: "SHORT" }));
    expect(closed.status).toBe(200);
    expect(mocks.exit).toHaveBeenCalledWith("BTCUSDT", "SHORT", "close_req_2001");
  });

  it("rejects Arena close when there is no owned session or no tracked matching position", async () => {
    const noSession = await POST(request({ action: "close", actionId: "close_req_6001", symbol: "BTCUSDT", positionSide: "LONG" }));
    expect(noSession.status).toBe(409);
    expect(mocks.exit).not.toHaveBeenCalled();

    await POST(request({ action: "start", actionId: "start_req_6001", confirmLive: true, confirmationText: "실전 거래 시작" }));
    const untracked = await POST(request({ action: "close", actionId: "close_req_6002", symbol: "BTCUSDT", positionSide: "LONG" }));
    expect(untracked.status).toBe(409);
    expect(mocks.exit).not.toHaveBeenCalled();
  });

  it("rejects close when the configured Binance account binding is unavailable", async () => {
    await POST(request({ action: "start", actionId: "start_req_7001", confirmLive: true, confirmationText: "실전 거래 시작" }));
    await POST(request({ action: "short", actionId: "manual_req_7001", symbol: "BTCUSDT" }));
    mocks.accountBinding.mockReturnValue(null);
    const rejected = await POST(request({ action: "close", actionId: "close_req_7001", symbol: "BTCUSDT", positionSide: "SHORT" }));
    expect(rejected.status).toBe(409);
    expect(mocks.exit).not.toHaveBeenCalled();
  });

  it("rejects session ending while exchange positions or orders remain", async () => {
    await POST(request({ action: "start", actionId: "start_req_3001", confirmLive: true, confirmationText: "실전 거래 시작" }));
    mocks.positions.mockResolvedValueOnce({ ok: true, data: [{ symbol: "BTCUSDT", positionAmt: "0.01" }] });
    const blocked = await POST(request({ action: "end", actionId: "end_req_3001" }));
    expect(blocked.status, await blocked.clone().text()).toBe(409);
    expect(getArenaLiveSession(ceo.userId)?.status).toBe("active");
    const ended = await POST(request({ action: "end", actionId: "end_req_3002" }));
    expect(ended.status).toBe(200);
    expect(getArenaLiveSession(ceo.userId)).toBeNull();
  });

  it("rejects unauthorized Live entry before calling the execution adapter", async () => {
    mocks.permission.mockReturnValue({ ok: false, response: new Response("forbidden", { status: 403 }) });
    const response = await POST(request({ action: "long", actionId: "manual_req_4001", symbol: "BTCUSDT" }));
    expect(response.status).toBe(403);
    expect(mocks.manualEntry).not.toHaveBeenCalled();
  });

  it("returns only the authenticated user's active session", async () => {
    await POST(request({ action: "start", actionId: "start_req_5001", confirmLive: true, confirmationText: "실전 거래 시작" }));
    mocks.authenticated.mockReturnValue({ ok: true, user: { ...ceo, userId: "live-user-b" } });
    const response = await GET(new Request("http://localhost/api/rextora/scalp-arena/live-session"));
    expect((await response.json()).data.session).toBeNull();
  });
});
