import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { admitAndTrackExecution, trackMaintenanceSafeWork } from "@/src/lib/rextora/runtimeMaintenanceGate";
import { requireAuthenticatedUser, requirePermission } from "@/src/lib/rextora/auth/requireUser";
import { getConfig } from "@/src/lib/rextora/config";
import { evaluateLiveSafetyGate } from "@/src/lib/rextora/liveSafetyGate";
import { executeLiveExit, executeLiveManualEntry } from "@/src/lib/rextora/liveExecutionEngine";
import { changeLeverage, changeMarginType } from "@/src/lib/rextora/binance/binanceTradeService";
import {
  getFuturesAccountConfigurationReadOnly,
  getFuturesLeverageBracketsReadOnly,
  getFuturesSymbolConfigurationReadOnly,
  getHistoricalSpotPriceReadOnly,
  getPositionRisk,
  getOpenOrders,
  getOpenAlgoOrders,
  getOrderByClientOrderIdReadOnly,
} from "@/src/lib/rextora/binance/binanceReadOnlyService";
import { createArenaLiveAccountingSnapshot } from "@/src/lib/rextora/scalpArena/liveAccounting";
import { readFundingRange, readUserTradesRange } from "@/src/lib/rextora/scalpArena/liveAccountingRead";
import type { BinanceIncomeRecord, BinanceUserTrade } from "@/src/lib/rextora/binance/binanceTypes";
import { getRextoraSettings } from "@/src/lib/rextora/settings/settingsService";
import { applyArenaLivePreferences, arenaLivePreferencesFromSnapshot } from "@/src/lib/rextora/scalpArena/arenaSettings";
import { ensureArenaLivePreferences } from "@/src/lib/rextora/scalpArena/store";
import { validateSettings } from "@/src/lib/rextora/settings/settingsValidation";
import { initializeServerTpSlManagerReadiness } from "@/src/lib/rextora/serverTpSlReadiness";
import { createLiveExecutionContext } from "@/src/lib/rextora/serverTpSlManager";
import { isBinanceLeverageChangeConfirmed, isCurrentLeverageConfirmed, isCurrentMarginTypeConfirmed, isMarginModeSupportedByAccount, validateArenaLeverageConfiguration } from "@/src/lib/rextora/scalpArena/liveLeverageConfiguration";
import { appendAuditLog } from "@/src/lib/rextora/storage/auditStore";
import { getArenaLiveAccountBindingHash, getArenaLiveAccountSnapshot } from "@/src/lib/rextora/scalpArena/liveAccount";
import {
  ArenaLiveActionRecoveryRequiredError,
  endArenaLiveSession,
  getArenaLiveSession,
  getArenaLiveSessionById,
  listArenaLiveSessions,
  markArenaLiveExecutionState,
  publicArenaLiveSession,
  persistArenaLiveAccounting,
  reauthorizeArenaLiveSession,
  reconcileArenaLiveSession,
  runArenaLiveActionOnce,
  startArenaLiveSession,
} from "@/src/lib/rextora/scalpArena/liveSessionStore";

export const dynamic = "force-dynamic";

const ACCOUNTING_HISTORY_WINDOW_MS = 7 * 24 * 60 * 60_000;
const ACCOUNTING_RETENTION_MS = 90 * 24 * 60 * 60_000;
const ACCOUNTING_MAX_FUNDING_REQUESTS = 32;

async function fetchArenaSessionAccounting(input: {
  ownerUserId: string;
  accountBindingHash: string;
  session: NonNullable<ReturnType<typeof getArenaLiveSession>>;
}) {
  const now = Date.now();
  const sessionStart = Date.parse(input.session.startedAt);
  const sessionEnd = input.session.endedAt ? Date.parse(input.session.endedAt) : now;
  const retained = Number.isFinite(sessionStart) && sessionStart >= now - ACCOUNTING_RETENTION_MS
    && Number.isFinite(sessionEnd) && sessionEnd >= now - ACCOUNTING_RETENTION_MS;
  const start = retained ? sessionStart : now - ACCOUNTING_RETENTION_MS;
  const end = Math.min(now, sessionEnd);
  const ownedOrders = input.session.confirmedExecutionReferences.map((reference) => ({
    symbol: reference.symbol,
    exchangeOrderId: reference.exchangeOrderId,
    positionSide: reference.positionSide ?? null,
    action: reference.action,
    status: reference.status,
    confirmedAt: reference.confirmedAt,
  }));
  const symbols = [...new Set(ownedOrders.map((order) => order.symbol))];
  if (!Number.isFinite(sessionStart)) throw new Error("ARENA_LIVE_SESSION_TIMESTAMP_INVALID");
  const exchangeTrades: BinanceUserTrade[] = [];
  const fundingIncome: BinanceIncomeRecord[] = [];
  let tradesComplete = retained;
  let fundingComplete = retained;
  if (start <= end) {
    for (const symbol of symbols) {
      for (let from = start; from <= end; from += ACCOUNTING_HISTORY_WINDOW_MS) {
        const to = Math.min(end, from + ACCOUNTING_HISTORY_WINDOW_MS);
        const result = await readUserTradesRange(symbol, from, to);
        if (!result.complete) tradesComplete = false;
        exchangeTrades.push(...result.trades);
      }
    }
    const requestBudget = { used: 0 };
    for (let from = start; from <= end; from += ACCOUNTING_HISTORY_WINDOW_MS) {
      const to = Math.min(end, from + ACCOUNTING_HISTORY_WINDOW_MS);
      const result = await readFundingRange(from, to, requestBudget);
      if (!result.complete) fundingComplete = false;
      fundingIncome.push(...result.records);
    }
  } else {
    tradesComplete = false;
    fundingComplete = false;
  }
  const ownedOrderIds = new Set(ownedOrders
    .filter((item) => item.exchangeOrderId != null)
    .map((item) => `${item.symbol}:${item.exchangeOrderId}`));
  const targetFills = exchangeTrades.filter((item) => ownedOrderIds.has(`${item.symbol}:${item.orderId}`));
  const historicalQuotes: Record<string, { price: number; tradeAt: number } | null> = {};
  const conversionRequests = targetFills.filter((item) => item.commissionAsset.toUpperCase() !== "USDT");
  const requestKeys = [...new Set(conversionRequests.map((item) => `${item.commissionAsset.toUpperCase()}:${item.time}`))];
  for (const key of requestKeys.slice(0, 50)) {
    const [asset, timestamp] = key.split(":");
    if (!asset || !timestamp) continue;
    const result = await getHistoricalSpotPriceReadOnly(asset, Number(timestamp));
    historicalQuotes[key] = result.ok && result.data ? { price: result.data.price, tradeAt: result.data.tradeAt } : null;
  }
  const existing = input.session.accounting ?? null;
  const accounting = createArenaLiveAccountingSnapshot({
    accountBindingHash: input.accountBindingHash,
    sessionStartedAt: sessionStart,
    sessionEndedAt: sessionEnd,
    ownedOrders,
    existing,
    exchangeTrades: targetFills,
    fundingIncome,
    historicalQuotes,
    tradesComplete,
    fundingComplete,
    withinExchangeRetention: retained,
    reconciledAt: new Date(now).toISOString(),
  });
  return persistArenaLiveAccounting({
    ownerUserId: input.ownerUserId,
    sessionId: input.session.id,
    accountBindingHash: input.accountBindingHash,
    accounting,
  });
}

export async function GET(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  if (url.searchParams.get("history") === "1") {
    return apiJsonResponse({ sessions: listArenaLiveSessions(auth.user.userId).map(publicArenaLiveSession) }, { source: "scalp-arena-live-session-history", durationMs: 0, cached: false });
  }
  const sessionId = url.searchParams.get("sessionId");
  if (sessionId) {
    return apiJsonResponse({ session: publicArenaLiveSession(getArenaLiveSessionById(auth.user.userId, sessionId)) }, { source: "scalp-arena-live-session", durationMs: 0, cached: false });
  }
  return apiJsonResponse({ session: publicArenaLiveSession(getArenaLiveSession(auth.user.userId)) }, { source: "scalp-arena-live-session", durationMs: 0, cached: false });
}

function approvedRiskConfiguration(settings: ReturnType<typeof getRextoraSettings>, arenaPreferences?: ReturnType<typeof ensureArenaLivePreferences>["livePreferences"]): Record<string, unknown> {
  return {
    riskSettingsConfirmed: settings.risk.riskSettingsConfirmed,
    maxDailyLossPct: settings.risk.maxDailyLossPct,
    maxTotalLossPct: settings.risk.maxTotalLossPct,
    maxConsecutiveLosses: settings.risk.maxConsecutiveLosses,
    maxPositions: settings.risk.maxPositions,
    maxPositionSizePct: settings.risk.maxPositionSizePct,
    maxPositionNotionalUsdt: settings.risk.maxPositionNotionalUsdt,
    maxTradesPerDay: settings.risk.maxTradesPerDay,
    maxTradesPerSymbolPerDay: settings.risk.maxTradesPerSymbolPerDay,
    orderSizeMode: settings.execution.positionSizeMode,
    positionSizePct: settings.execution.positionSizePct,
    fixedOrderUsdt: settings.execution.fixedOrderUsdt,
    maxConcurrentPositions: settings.execution.maxConcurrentPositions,
    maxLeverage: settings.trading.maxLeverage,
    takeProfitPct: settings.tpSl.takeProfitPct,
    stopLossPct: settings.tpSl.stopLossPct,
    serverTpSlRequired: settings.tpSl.serverTpSlRequired,
    ...(arenaPreferences ? Object.fromEntries(Object.entries(arenaPreferences).map(([key, value]) => [`arenaLive_${key}`, value])) : {}),
  };
}

function arenaSessionExecutionSettings(ownerUserId: string, session: NonNullable<ReturnType<typeof getArenaLiveSession>>, global = getRextoraSettings()) {
  const snapshotPreferences = arenaLivePreferencesFromSnapshot(session.approvedRiskConfiguration);
  // Historical sessions predate the Arena settings snapshot; use the explicit owner-scoped compatibility copy, never live shared preferences directly.
  const preferences = snapshotPreferences ?? ensureArenaLivePreferences(ownerUserId, global).livePreferences;
  if (!preferences) throw new Error("Arena Live 세션 설정을 복구할 수 없어 신규 진입을 차단했습니다.");
  const effective = applyArenaLivePreferences(global, preferences);
  effective.trading.allowLiveTrading = true;
  effective.trading.liveTradingEnabled = true;
  effective.risk.riskSettingsConfirmed = true;
  return effective;
}

function actionConflict(error: unknown): Response | null {
  if (error instanceof ArenaLiveActionRecoveryRequiredError) {
    return apiErrorResponse(error.message, 0, 409);
  }
  return null;
}

export async function POST(request: Request) {
  const startedAt = Date.now();
  let body: Record<string, unknown>;
  try { body = await request.json() as Record<string, unknown>; }
  catch { return apiErrorResponse("요청 형식이 올바르지 않습니다.", Date.now() - startedAt, 400); }
  const action = body.action;
  // Reconciliation is an explicit, authenticated read-only exchange operation.
  // It records what the exchange currently reports, but never places, cancels,
  // or recovers protection orders and never grants Live authorization.
  if (action === "reconcile") {
    const auth = requireAuthenticatedUser(request);
    if (!auth.ok) return auth.response;
    const session = getArenaLiveSession(auth.user.userId);
    if (!session || session.status !== "recovery_required") {
      return apiErrorResponse("거래소 대조가 필요한 저장 Live 세션이 없습니다.", Date.now() - startedAt, 409);
    }
    const config = getConfig();
    const snapshot = await getArenaLiveAccountSnapshot();
    const binding = getArenaLiveAccountBindingHash();
    const sources = snapshot.sources;
    const observedAt = snapshot.observedAt ? Date.parse(snapshot.observedAt) : Number.NaN;
    if (snapshot.status !== "connected" || !snapshot.account
      || sources?.positions !== "available"
      || sources.openOrders !== "available"
      || sources.protectiveOrders !== "available"
      || !Number.isFinite(observedAt) || Date.now() - observedAt < -5_000 || Date.now() - observedAt > 30_000) {
      return apiErrorResponse(snapshot.message || "계좌·포지션·일반 주문·Algo 보호 주문 중 하나 이상을 확인할 수 없어 복구 대조를 완료하지 않았습니다.", Date.now() - startedAt, 503);
    }
    if (!binding || binding !== session.accountOwnership.credentialBindingHash) {
      return apiErrorResponse("현재 Binance 계정 식별자가 저장된 Live 세션과 일치하지 않아 대조 결과를 적용하지 않았습니다.", Date.now() - startedAt, 409);
    }

    // The account snapshot already requires successful authenticated reads for
    // positions, ordinary orders, and Algo orders. Pending order IDs receive
    // an additional client-ID lookup; an unavailable result remains unresolved.
    const openOrders = session.pendingOrderIdentifiers.length ? await getOpenOrders() : null;
    const pendingOrderResults = await Promise.all(session.pendingOrderIdentifiers.map(async (pending) => {
        const result = await getOrderByClientOrderIdReadOnly(pending.symbol, pending.clientOrderId);
        if (!result.ok || !result.data) return null;
        const isOpen = result.data.status === "NEW" || result.data.status === "PARTIALLY_FILLED";
        return {
          clientOrderId: result.data.clientOrderId ?? pending.clientOrderId,
          symbol: result.data.symbol,
          status: result.data.status,
          executedQuantity: Number(result.data.executedQty),
          averagePrice: Number(result.data.avgPrice),
          orderId: result.data.orderId,
          isOpen: isOpen || Boolean(openOrders?.data?.some((order) => order.clientOrderId === pending.clientOrderId)),
        };
      }));
    const reconciled = reconcileArenaLiveSession({
      ownerUserId: auth.user.userId,
      environment: config.binance.testnet ? "testnet" : "mainnet",
      accountBindingHash: binding,
      positions: snapshot.account.positions.map((position) => ({
        symbol: position.symbol,
        positionSide: position.positionSide,
        quantity: position.quantity,
        entryPrice: position.entryPrice,
        protection: position.protection === "verified" ? "verified" as const : "missing" as const,
        protectionOrderIds: position.protectionOrderIds,
      })),
      ordersAvailable: sources?.openOrders === "available"
        && sources?.protectiveOrders === "available"
        && (!session.pendingOrderIdentifiers.length || openOrders?.ok === true),
      pendingOrderResults: pendingOrderResults.filter((item): item is NonNullable<typeof item> => item != null),
    });
    if (!reconciled) return apiErrorResponse("저장 세션이 대조 중 변경되어 결과를 적용하지 않았습니다. 상태를 다시 새로고침하세요.", Date.now() - startedAt, 409);
    return apiJsonResponse({
      session: publicArenaLiveSession(reconciled),
      reconciliation: {
        verified: reconciled.recoveryStatus === "verified" && reconciled.executionState === "idle",
        positionsVerified: sources?.positions === "available",
        generalOrdersVerified: sources?.openOrders === "available",
        algoOrdersVerified: sources?.protectiveOrders === "available",
        openPositionCount: snapshot.account.openPositionCount,
        openOrderCount: snapshot.account.openOrderCount - snapshot.account.openAlgoOrderCount,
        openAlgoOrderCount: snapshot.account.openAlgoOrderCount,
        observedAt: snapshot.observedAt,
        message: reconciled.recoveryMessage,
      },
    }, { source: "scalp-arena-live-session-reconciliation", durationMs: Date.now() - startedAt, cached: false });
  }
  if (action === "reconcile_accounting") {
    const auth = requireAuthenticatedUser(request);
    if (!auth.ok) return auth.response;
    const requestedSessionId = typeof body.sessionId === "string" ? body.sessionId : null;
    const session = requestedSessionId
      ? getArenaLiveSessionById(auth.user.userId, requestedSessionId)
      : getArenaLiveSession(auth.user.userId);
    if (!session) return apiErrorResponse("정산할 활성 Live 세션이 없습니다.", Date.now() - startedAt, 409);
    if (session.accountOwnership.environment !== "mainnet" || getConfig().binance.testnet) {
      return apiErrorResponse("이 화면은 실제 Mainnet 세션 기록만 대사합니다.", Date.now() - startedAt, 409);
    }
    const binding = getArenaLiveAccountBindingHash();
    if (!binding || binding !== session.accountOwnership.credentialBindingHash) {
      return apiErrorResponse("현재 인증 계정이 저장된 Arena Live 세션과 일치하지 않아 계정 이력을 조회하지 않았습니다.", Date.now() - startedAt, 409);
    }
    try {
      const reconciled = await fetchArenaSessionAccounting({ ownerUserId: auth.user.userId, accountBindingHash: binding, session });
      return apiJsonResponse({ session: publicArenaLiveSession(reconciled) }, { source: "scalp-arena-live-accounting", durationMs: Date.now() - startedAt, cached: false });
    } catch {
      return apiErrorResponse("Binance 세션 회계 대사를 완료하지 못했습니다. 주문을 생성하거나 재전송하지 않았습니다.", Date.now() - startedAt, 503);
    }
  }
  const permission = action === "close" ? "live:emergency_stop" : "live:start";
  const auth = requirePermission(request, permission);
  if (!auth.ok) return auth.response;
  const actionId = typeof body.actionId === "string" ? body.actionId : "";
  if (!/^[A-Za-z0-9_-]{8,96}$/.test(actionId)) return apiErrorResponse("중복 실행 방지용 actionId가 필요합니다.", Date.now() - startedAt, 400);
  const ownerUserId = auth.user.userId;

  let finishLiveWork: () => void;
  if (action === "start" || action === "reauthorize" || action === "long" || action === "short" || action === "change-margin-type" || action === "change-leverage") {
    const admitted = admitAndTrackExecution(`arena-live-${String(action)}`, actionId);
    if (!admitted.allowed) return apiErrorResponse(admitted.message, Date.now() - startedAt, 503);
    finishLiveWork = admitted.finish;
  } else {
    finishLiveWork = trackMaintenanceSafeWork(`arena-live-${String(action)}`, actionId).finish;
  }
  try {
  if (action === "change-margin-type") {
    const symbol = typeof body.symbol === "string" ? body.symbol.toUpperCase() : "";
    const marginType = body.marginType === "ISOLATED" || body.marginType === "CROSSED" ? body.marginType : null;
    const confirmationText = marginType ? `증거금 방식 변경 ${symbol} ${marginType}` : "";
    if (body.confirmMarginTypeChange !== true || body.confirmationText !== confirmationText) {
      return apiErrorResponse("심볼과 증거금 방식을 포함한 별도 확인 문구가 필요합니다. 설정 저장만으로 거래소 계정을 변경하지 않습니다.", Date.now() - startedAt, 400);
    }
    if (!/^[A-Z0-9]{5,24}$/.test(symbol) || !marginType) return apiErrorResponse("유효한 심볼과 증거금 방식이 필요합니다.", Date.now() - startedAt, 400);
    const session = getArenaLiveSession(ownerUserId);
    if (!session || session.status !== "active" || session.authorizationScope !== "new_exposure_and_close"
      || session.recoveryStatus !== "ready" || session.executionState !== "idle"
      || session.trackedPositions.length > 0 || session.pendingOrderIdentifiers.length > 0) {
      return apiErrorResponse("명시적으로 승인되고 복구가 완료된 Live 세션이 필요합니다. 포지션·대기 주문·불확실 상태에서는 증거금 방식을 변경할 수 없습니다.", Date.now() - startedAt, 409);
    }
    const currentBinding = getArenaLiveAccountBindingHash();
    if (!currentBinding || currentBinding !== session.accountOwnership.credentialBindingHash) {
      return apiErrorResponse("현재 Binance 계정 식별자가 승인된 Live 세션과 일치하지 않습니다.", Date.now() - startedAt, 409);
    }
    const settings = getRextoraSettings();
    const arenaSettings = arenaSessionExecutionSettings(ownerUserId, session, settings);
    const validation = validateSettings(settings);
    if (getConfig().binance.testnet || !(settings.trading.allowLiveTrading || settings.trading.liveTradingEnabled)
      || !settings.risk.riskSettingsConfirmed || !validation.ok || marginType !== arenaSettings.trading.marginType) {
      return apiErrorResponse("Mainnet Live 허용·확인된 위험 설정·저장한 증거금 방식이 필요합니다.", Date.now() - startedAt, 409);
    }
    const snapshot = await getArenaLiveAccountSnapshot();
    if (snapshot.status !== "connected" || snapshot.account?.canTrade !== true) {
      return apiErrorResponse(snapshot.message || "인증된 Binance 계좌를 확인할 수 없습니다.", Date.now() - startedAt, 409);
    }
    if (snapshot.apiOrderPermission !== "enabled") return apiErrorResponse(snapshot.apiOrderPermission === "authentication_failed"
      ? "API Restrictions 인증/IP 확인 실패로 Futures 키 권한을 검증하지 못해 증거금 방식을 변경하지 않았습니다."
      : "Binance API Restrictions에서 Futures 키 권한을 확인하지 못해 증거금 방식을 변경하지 않았습니다.", Date.now() - startedAt, 409);
    const marginCompatibility = isMarginModeSupportedByAccount(snapshot.account.multiAssetsMargin, marginType);
    if (!marginCompatibility.supported) return apiErrorResponse(marginCompatibility.reason, Date.now() - startedAt, 409);
    if (snapshot.account.openPositionCount > 0 || snapshot.account.openOrderCount > 0 || snapshot.account.openAlgoOrderCount > 0) {
      return apiErrorResponse("실제 포지션·일반 주문·보호 주문이 남아 있어 증거금 방식을 바꾸지 않았습니다.", Date.now() - startedAt, 409);
    }
    const current = await getPositionRisk(symbol);
    if (!current.ok || !current.data) return apiErrorResponse("Binance의 현재 종목 설정을 읽을 수 없어 변경하지 않았습니다.", Date.now() - startedAt, 409);
    if (isCurrentMarginTypeConfirmed(current.data, symbol, marginType)) {
      return apiJsonResponse({ confirmed: true, unchanged: true, symbol, marginType, source: "Binance read-only positionRisk" }, { source: "scalp-arena-margin-type", durationMs: Date.now() - startedAt, cached: false });
    }
    const gate = evaluateLiveSafetyGate({ mode: "LIVE", readinessOnly: true });
    if (!gate.passed) return apiErrorResponse(gate.blockedReasons[0] ?? "Live 안전 게이트 미통과", Date.now() - startedAt, 409);
    const context = createLiveExecutionContext(undefined, { preflightPassed: true, riskPassed: true });
    if (!context) return apiErrorResponse("기존 Live 실행 컨텍스트가 준비되지 않았습니다.", Date.now() - startedAt, 409);
    context.requestId = actionId;
    try {
      const result = await runArenaLiveActionOnce({
        ownerUserId, sessionId: session.id, actionId, action: "change-margin-type", symbol,
        work: async () => {
          await changeMarginType(symbol, marginType, context);
          const readback = await getPositionRisk(symbol);
          const confirmed = readback.ok && readback.data && isCurrentMarginTypeConfirmed(readback.data, symbol, marginType);
          return confirmed
            ? { confirmed: true, symbol, marginType, source: "Binance read-only positionRisk after change" }
            : { confirmed: false, symbol, marginType, message: "변경 응답 후 읽기 전용 재조회가 일치하지 않습니다. 재전송하지 않았으며 Live 신규 노출은 차단됩니다." };
        },
      });
      if (!result.confirmed) {
        markArenaLiveExecutionState(ownerUserId, "pending_or_uncertain", result.message ?? "증거금 방식 변경 상태가 확인되지 않았습니다.");
        return apiJsonResponse({ confirmed: false, message: result.message, symbol, marginType }, { source: "scalp-arena-margin-type", durationMs: Date.now() - startedAt, cached: false, ok: false }, { status: 409 });
      }
      appendAuditLog({ type: "live_execution_attempt", actor: auth.user.username, message: "Arena Live margin type explicitly changed and exchange-confirmed", mode: "LIVE", correlationId: actionId, symbol, details: { action: "change_margin_type", ownerUserId, marginType } });
      return apiJsonResponse({ confirmed: true, symbol, marginType, source: result.source }, { source: "scalp-arena-margin-type", durationMs: Date.now() - startedAt, cached: false });
    } catch (error) {
      return actionConflict(error) ?? apiErrorResponse(error instanceof Error ? error.message : "증거금 방식 변경 결과를 확인하지 못했습니다. 재전송하지 마세요.", Date.now() - startedAt, 409);
    }
  }

  if (action === "change-leverage") {
    const symbol = typeof body.symbol === "string" ? body.symbol.toUpperCase() : "";
    const leverage = Number(body.leverage);
    const confirmationText = `레버리지 변경 ${symbol} ${leverage}배`;
    if (body.confirmLeverageChange !== true || body.confirmationText !== confirmationText) {
      return apiErrorResponse("심볼과 요청 배수를 포함한 별도 확인 문구가 필요합니다. 설정 저장만으로 거래소 레버리지를 변경하지 않습니다.", Date.now() - startedAt, 400);
    }
    if (!/^[A-Z0-9]{5,24}$/.test(symbol) || !Number.isSafeInteger(leverage)) {
      return apiErrorResponse("유효한 심볼과 정수 레버리지가 필요합니다.", Date.now() - startedAt, 400);
    }
    const session = getArenaLiveSession(ownerUserId);
    if (!session || session.status !== "active" || session.authorizationScope !== "new_exposure_and_close"
      || session.recoveryStatus !== "ready" || session.executionState !== "idle"
      || session.trackedPositions.length > 0 || session.pendingOrderIdentifiers.length > 0) {
      return apiErrorResponse("명시적으로 승인되고 복구가 완료된 Live 세션이 필요합니다. 포지션·대기 주문·불확실 상태에서는 레버리지를 변경할 수 없습니다.", Date.now() - startedAt, 409);
    }
    const currentBinding = getArenaLiveAccountBindingHash();
    if (!currentBinding || currentBinding !== session.accountOwnership.credentialBindingHash) {
      return apiErrorResponse("현재 Binance 계정 식별자가 승인된 Live 세션과 일치하지 않습니다.", Date.now() - startedAt, 409);
    }
    const settings = getRextoraSettings();
    const arenaSettings = arenaSessionExecutionSettings(ownerUserId, session, settings);
    const config = getConfig();
    const validation = validateSettings(settings);
    if (config.binance.testnet || !(settings.trading.allowLiveTrading || settings.trading.liveTradingEnabled)
      || !settings.risk.riskSettingsConfirmed || !validation.ok) {
      return apiErrorResponse("Mainnet Live 허용, 확인된 위험 설정, 유효한 전역 설정이 모두 필요합니다.", Date.now() - startedAt, 409);
    }
    const effectiveDefault = arenaSettings.execution.defaultLeverage || arenaSettings.trading.defaultLeverage;
    if (leverage !== effectiveDefault) {
      return apiErrorResponse("먼저 Arena 요청 레버리지를 저장하세요. 저장만으로 거래소 레버리지는 변경되지 않습니다.", Date.now() - startedAt, 409);
    }
    const [snapshot, bracketResult, currentResult] = await Promise.all([
      getArenaLiveAccountSnapshot(),
      getFuturesLeverageBracketsReadOnly(symbol),
      getPositionRisk(symbol),
    ]);
    if (snapshot.status !== "connected" || !snapshot.account?.canTrade) {
      return apiErrorResponse(snapshot.message || "인증된 주문 가능 Binance 계정을 확인할 수 없습니다.", Date.now() - startedAt, 409);
    }
    if (snapshot.apiOrderPermission !== "enabled") return apiErrorResponse(snapshot.apiOrderPermission === "authentication_failed"
      ? "API Restrictions 인증/IP 확인 실패로 Futures 키 권한을 검증하지 못해 레버리지를 변경하지 않았습니다."
      : "Binance API Restrictions에서 Futures 키 권한을 확인하지 못해 레버리지를 변경하지 않았습니다.", Date.now() - startedAt, 409);
    if (snapshot.account.openPositionCount !== 0 || snapshot.account.openOrderCount !== 0 || snapshot.account.openAlgoOrderCount !== 0) {
      return apiErrorResponse("계정의 실제 포지션 또는 일반·보호 주문이 남아 있어 레버리지를 바꾸지 않았습니다.", Date.now() - startedAt, 409);
    }
    if (!bracketResult.ok || !bracketResult.data || !currentResult.ok || !currentResult.data) {
      return apiErrorResponse("Binance 계정별 레버리지 브래킷과 현재 포지션 상태를 확인할 수 없습니다.", Date.now() - startedAt, 409);
    }
    // Applying an explicitly authorized symbol leverage is configuration, not
    // an entry order. Do not make it depend on a future position-size request;
    // the actual entry engine independently enforces order and risk constraints.
    const leverageValidation = validateArenaLeverageConfiguration({ symbol, leverage, configuredMax: settings.trading.maxLeverage, bracket: bracketResult.data });
    if (!leverageValidation.ok) return apiErrorResponse(leverageValidation.reason, Date.now() - startedAt, 409);
    const tpSlReadiness = await initializeServerTpSlManagerReadiness();
    if (settings.tpSl.serverTpSlRequired && !tpSlReadiness.managerReady) return apiErrorResponse(tpSlReadiness.reason, Date.now() - startedAt, 409);
    const gate = evaluateLiveSafetyGate({ mode: "LIVE", readinessOnly: true });
    if (!gate.passed) return apiErrorResponse(gate.blockedReasons[0] ?? "Live 안전 게이트 미통과", Date.now() - startedAt, 409);
    const context = createLiveExecutionContext(undefined, { preflightPassed: true, riskPassed: true });
    if (!context) return apiErrorResponse("기존 Live 실행 컨텍스트 또는 필수 보호 서비스가 준비되지 않았습니다.", Date.now() - startedAt, 409);
    context.requestId = actionId;
    try {
      const result = await runArenaLiveActionOnce({
        ownerUserId, sessionId: session.id, actionId,
        work: async () => {
          const exchangeResponse = await changeLeverage(symbol, leverage, context);
          if (isBinanceLeverageChangeConfirmed(exchangeResponse, symbol, leverage)) {
            return { ok: true, confirmed: true, symbol, leverage, source: "Binance change-leverage response" };
          }
          const readback = await getPositionRisk(symbol);
          if (readback.ok && readback.data && isCurrentLeverageConfirmed(readback.data, symbol, leverage)) {
            return { ok: true, confirmed: true, symbol, leverage, source: "Binance positionRisk read-back" };
          }
          return { ok: false, confirmed: false, symbol, leverage, execution: { status: "UNCERTAIN" }, message: "거래소 변경 응답을 검증하지 못했고 읽기 전용 재조회도 일치하지 않습니다. 재전송하지 않았으며 Live 신규 노출을 차단했습니다." };
        },
      });
      if (!result.confirmed) {
        markArenaLiveExecutionState(ownerUserId, "pending_or_uncertain", result.message ?? "레버리지 상태가 불확실합니다. 재전송하지 마세요.");
        return apiJsonResponse({ confirmed: false, message: result.message, symbol, leverage }, { source: "scalp-arena-live-leverage", durationMs: Date.now() - startedAt, cached: false, ok: false }, { status: 409 });
      }
      appendAuditLog({ type: "live_execution_attempt", actor: auth.user.username, message: "Arena Live leverage explicitly changed and exchange-confirmed", mode: "LIVE", correlationId: actionId, symbol, details: { action: "change_leverage", ownerUserId, leverage, confirmation: true } });
      return apiJsonResponse({ confirmed: true, symbol, leverage: result.leverage, source: result.source, message: "Binance가 요청 레버리지를 확인했습니다. 열린 포지션은 없으며 이후 신규 진입 설정에 적용됩니다." }, { source: "scalp-arena-live-leverage", durationMs: Date.now() - startedAt, cached: false });
    } catch (error) {
      return actionConflict(error) ?? apiErrorResponse(error instanceof Error ? error.message : "레버리지 변경 결과를 확정하지 못했습니다. 재전송하지 말고 읽기 전용 상태를 확인하세요.", Date.now() - startedAt, 409);
    }
  }

  if (action === "start" || action === "reauthorize") {
    if (body.confirmLive !== true) {
      return apiErrorResponse("실제 자금과 요청한 심볼 설정을 확인하고 Live 시작을 승인해야 합니다.", Date.now() - startedAt, 400);
    }
    const settings = getRextoraSettings();
    const config = getConfig();
    const existingRecoverySession = action === "reauthorize" ? getArenaLiveSession(ownerUserId) : null;
    if (action === "reauthorize" && (!existingRecoverySession || existingRecoverySession.status !== "recovery_required"
      || existingRecoverySession.recoveryStatus !== "verified" || existingRecoverySession.executionState !== "idle")) {
      return apiErrorResponse(existingRecoverySession?.recoveryMessage ?? "계좌와 저장된 세션 대조가 완료되지 않아 재승인을 진행하지 않았습니다.", Date.now() - startedAt, 409);
    }
    const currentArenaPreferences = ensureArenaLivePreferences(ownerUserId, settings).livePreferences;
    if (!currentArenaPreferences) return apiErrorResponse("Arena Live 설정을 읽을 수 없습니다. 설정을 다시 저장하세요.", Date.now() - startedAt, 409);
    const arenaExecutionSettings = applyArenaLivePreferences(settings, currentArenaPreferences);
    // The single checkbox on this owner-authorized session operation is the
    // Arena-specific user approval. It does not change shared settings or the
    // infrastructure master switch; the approved session snapshot scopes it.
    arenaExecutionSettings.trading.allowLiveTrading = true;
    arenaExecutionSettings.trading.liveTradingEnabled = true;
    arenaExecutionSettings.risk.riskSettingsConfirmed = true;
    const validation = validateSettings(arenaExecutionSettings);
    if (!validation.ok) return apiErrorResponse(validation.errors.map((issue) => issue.message).join(" · ") || "Arena 설정이 유효하지 않습니다.", Date.now() - startedAt, 409);
    if (config.binance.testnet) return apiErrorResponse("현재 연결은 Binance Testnet입니다. 실제 Live 계정으로 설정된 환경에서만 세션을 시작할 수 있습니다.", Date.now() - startedAt, 409);
    const snapshot = await getArenaLiveAccountSnapshot();
    if (snapshot.status !== "connected" || snapshot.account?.canTrade !== true) {
      const reason = snapshot.account?.accountConfigurationCanTrade === false
        ? "Binance accountConfig.canTrade=false입니다. 계정 capability가 거래를 허용하지 않습니다."
        : snapshot.account?.accountCapabilityContradictory
          ? "문서화된 Binance 계정 capability 응답이 일치하지 않아 세션을 시작하지 않았습니다."
          : "인증된 Binance accountConfig.canTrade를 확인할 수 없어 세션을 시작하지 않았습니다.";
      return apiErrorResponse(reason, Date.now() - startedAt, 409);
    }
    const observedAt = snapshot.observedAt ? Date.parse(snapshot.observedAt) : Number.NaN;
    const snapshotAge = Date.now() - observedAt;
    if ((snapshot.observedAt && (!Number.isFinite(observedAt) || snapshotAge < -5_000 || snapshotAge > 30_000))
      || (snapshot.sources && (snapshot.sources.positions !== "available" || snapshot.sources.openOrders !== "available"
        || snapshot.sources.protectiveOrders !== "available"))) {
      return apiErrorResponse("최신 계좌·포지션·일반 주문·Algo 보호 주문 상태를 모두 확인할 수 없어 Live 준비를 중단했습니다. 다시 새로고침하세요.", Date.now() - startedAt, 409);
    }
    if (snapshot.apiOrderPermission !== "enabled") return apiErrorResponse(snapshot.apiOrderPermission === "disabled"
      ? "Binance API Restrictions의 enableFutures=false입니다. API Management에서 Futures 권한을 확인하세요."
      : snapshot.apiOrderPermission === "authentication_failed"
        ? "API Restrictions 인증/IP 확인 실패로 Futures 키 권한을 검증하지 못해 세션을 시작하지 않았습니다."
        : "ORDER_PERMISSION_UNVERIFIED · 읽기 전용 API Restrictions로 API Futures 권한을 확인하지 못해 세션을 시작하지 않았습니다.", Date.now() - startedAt, 409);
    if (snapshot.account.openPositionCount > 0 || snapshot.account.openOrderCount > 0) {
      return apiErrorResponse(`실제 포지션 ${snapshot.account.openPositionCount}개와 일반·보호 주문 ${snapshot.account.openOrderCount}개가 모두 정리되기 전에는 신규 세션 승인 또는 복구 재승인을 할 수 없습니다.`, Date.now() - startedAt, 409);
    }
    const accountBindingHash = getArenaLiveAccountBindingHash();
    if (!accountBindingHash) return apiErrorResponse("Binance 인증 계정 식별자를 안전하게 확인할 수 없어 세션 승인을 중단했습니다.", Date.now() - startedAt, 409);
    const readiness = await initializeServerTpSlManagerReadiness();
    if (arenaExecutionSettings.tpSl.serverTpSlRequired && !readiness.managerReady) {
      return apiErrorResponse(readiness.reason, Date.now() - startedAt, 409);
    }
    const gate = evaluateLiveSafetyGate({ mode: "LIVE", readinessOnly: true, executionSettings: arenaExecutionSettings });
    if (!gate.passed) return apiErrorResponse(gate.blockedReasons[0] ?? "Live 안전 게이트 미통과", Date.now() - startedAt, 409);
    const marginCompatibility = currentArenaPreferences && snapshot.account
      ? isMarginModeSupportedByAccount(snapshot.account.multiAssetsMargin, currentArenaPreferences.marginType)
      : { supported: false, reason: "Arena 증거금 설정 또는 Binance 계정 자산 모드를 확인할 수 없습니다." };
    if (!marginCompatibility.supported) return apiErrorResponse(marginCompatibility.reason, Date.now() - startedAt, 409);
    try {
      const symbol = typeof body.symbol === "string" ? body.symbol.toUpperCase() : "BTCUSDT";
      if (!/^[A-Z0-9]{5,24}$/.test(symbol)) return apiErrorResponse("유효한 Binance USDⓈ-M 심볼을 선택하세요.", Date.now() - startedAt, 400);
      const requestedLeverage = currentArenaPreferences.requestedLeverage;
      const [brackets, currentSymbol] = await Promise.all([
        getFuturesLeverageBracketsReadOnly(symbol),
        getFuturesSymbolConfigurationReadOnly(symbol),
      ]);
      if (!brackets.ok || !brackets.data || !currentSymbol.ok || !currentSymbol.data) {
        return apiErrorResponse("요청한 종목의 현재 Binance 레버리지 한도와 적용 설정을 확인할 수 없어 Live 준비를 중단했습니다.", Date.now() - startedAt, 409);
      }
      const requestedLeverageCheck = validateArenaLeverageConfiguration({
        symbol, leverage: requestedLeverage, configuredMax: settings.trading.maxLeverage, bracket: brackets.data,
      });
      if (!requestedLeverageCheck.ok) return apiErrorResponse(requestedLeverageCheck.reason, Date.now() - startedAt, 409);
      if (snapshot.account.openPositionCount > 0 || snapshot.account.openOrderCount > 0 || snapshot.account.openAlgoOrderCount > 0) {
        return apiErrorResponse("실제 포지션·일반 주문·보호 주문이 남아 있어 심볼 설정을 변경하지 않았습니다. 기존 포지션은 안전 종료할 수 있습니다.", Date.now() - startedAt, 409);
      }
      const context = createLiveExecutionContext(undefined, { preflightPassed: true, riskPassed: true, executionSettings: arenaExecutionSettings });
      if (!context) return apiErrorResponse("기존 Live 설정 적용 경로를 준비할 수 없어 세션을 시작하지 않았습니다.", Date.now() - startedAt, 409);
      context.requestId = actionId;
      const needsLeverage = Number(currentSymbol.data.leverage) !== requestedLeverage;
      const needsMargin = String(currentSymbol.data.marginType).toUpperCase() !== currentArenaPreferences.marginType;
      if (needsLeverage || needsMargin) {
        const configured = await runArenaLiveActionOnce({
          ownerUserId, sessionId: `prepare-${ownerUserId}`, actionId, action: "prepare-symbol-configuration", symbol,
          work: async () => {
            if (needsMargin) {
              await changeMarginType(symbol, currentArenaPreferences.marginType, context);
              const marginReadback = await getFuturesSymbolConfigurationReadOnly(symbol);
              if (!marginReadback.ok || !marginReadback.data || String(marginReadback.data.marginType).toUpperCase() !== currentArenaPreferences.marginType) {
                throw new Error("증거금 방식 변경 후 거래소 read-back이 일치하지 않습니다. 재시도하지 말고 설정을 새로고침하세요.");
              }
            }
            if (needsLeverage) {
              const response = await changeLeverage(symbol, requestedLeverage, context);
              if (!isBinanceLeverageChangeConfirmed(response, symbol, requestedLeverage)) {
                const leverageReadback = await getFuturesSymbolConfigurationReadOnly(symbol);
                if (!leverageReadback.ok || !leverageReadback.data || Number(leverageReadback.data.leverage) !== requestedLeverage) {
                  throw new Error("레버리지 변경 후 거래소 read-back이 일치하지 않습니다. 재요청하지 말고 Binance 설정을 새로고침하세요.");
                }
              }
            }
            const finalReadback = await getFuturesSymbolConfigurationReadOnly(symbol);
            if (!finalReadback.ok || !finalReadback.data
              || Number(finalReadback.data.leverage) !== requestedLeverage
              || String(finalReadback.data.marginType).toUpperCase() !== currentArenaPreferences.marginType) {
              throw new Error("Binance가 요청한 레버리지와 증거금 방식을 모두 확인하지 못해 Live 세션을 시작하지 않았습니다.");
            }
            return { confirmed: true as const, symbol, leverage: requestedLeverage, marginType: currentArenaPreferences.marginType };
          },
        });
        if (!configured.confirmed) return apiErrorResponse("Binance 심볼 설정을 확인하지 못해 Live 세션을 시작하지 않았습니다.", Date.now() - startedAt, 409);
      }
      if (action === "reauthorize") {
        const existing = existingRecoverySession;
        if (!existing) return apiErrorResponse("복구 재승인할 저장된 세션이 없습니다.", Date.now() - startedAt, 409);
        if (existing.accountOwnership.credentialBindingHash !== accountBindingHash) return apiErrorResponse("Binance 계정이 저장된 Live 세션과 달라 재승인할 수 없습니다.", Date.now() - startedAt, 409);
        const session = await runArenaLiveActionOnce({
          ownerUserId, sessionId: existing.id, actionId, action: "reauthorize",
          work: async () => reauthorizeArenaLiveSession({ ownerUserId, sessionId: existing.id, authorizedBy: auth.user.username, accountBindingHash, approvedRiskConfiguration: approvedRiskConfiguration(settings, currentArenaPreferences) }),
        });
        appendAuditLog({ type: "live_execution_attempt", actor: auth.user.username, message: "Arena manual LIVE session recovery explicitly reauthorized", mode: "LIVE", correlationId: session.id, details: { action: "session_reauthorize", ownerUserId } });
        return apiJsonResponse({ session: publicArenaLiveSession(session) }, { source: "scalp-arena-live-session", durationMs: Date.now() - startedAt, cached: false });
      }
      const session = await runArenaLiveActionOnce({
        ownerUserId, sessionId: "start", actionId, action: "start",
        work: async () => startArenaLiveSession({
          ownerUserId,
          authorizedBy: auth.user.username,
          environment: "mainnet",
          accountBindingHash,
          approvedRiskConfiguration: approvedRiskConfiguration(settings, currentArenaPreferences),
        }),
      });
      appendAuditLog({ type: "live_execution_attempt", actor: auth.user.username, message: "Arena manual LIVE session explicitly authorized", mode: "LIVE", correlationId: session.id, details: { action: "session_start", ownerUserId, accountSource: snapshot.source } });
      return apiJsonResponse({ session: publicArenaLiveSession(session) }, { source: "scalp-arena-live-session", durationMs: Date.now() - startedAt, cached: false });
    } catch (error) {
      return actionConflict(error) ?? apiErrorResponse(error instanceof Error ? error.message : "Live 세션을 저장하지 못했습니다.", Date.now() - startedAt, 409);
    }
  }

  if (action === "end") {
    const session = getArenaLiveSession(ownerUserId);
    if (!session) return apiErrorResponse("종료할 활성 Live 세션이 없습니다.", Date.now() - startedAt, 409);
    const [positions, orders, algoOrders] = await Promise.all([getPositionRisk(), getOpenOrders(), getOpenAlgoOrders()]);
    if (!positions.ok || !positions.data || !orders.ok || !orders.data || !algoOrders.ok || !algoOrders.data) {
      return apiErrorResponse("실제 포지션과 미체결 주문을 확인할 수 없어 세션을 종료하지 않았습니다.", Date.now() - startedAt, 409);
    }
    const openPositionCount = positions.data.filter((position) => Math.abs(Number(position.positionAmt)) > 0).length;
    if (openPositionCount > 0 || orders.data.length > 0 || algoOrders.data.length > 0 || session.trackedPositions.length > 0 || session.executionState !== "idle") {
      return apiErrorResponse(`실제 포지션 ${openPositionCount}개, 일반 주문 ${orders.data.length}개, 보호 주문 ${algoOrders.data.length}개가 남아 있습니다. 이를 확인·정리한 뒤 세션을 종료하세요.`, Date.now() - startedAt, 409);
    }
    const ended = endArenaLiveSession(ownerUserId);
    if (ended) appendAuditLog({ type: "live_execution_attempt", actor: auth.user.username, message: "Arena manual LIVE session ended after exchange state reconciliation", mode: "LIVE", correlationId: ended.id, details: { action: "session_end", ownerUserId } });
    return apiJsonResponse({ session: publicArenaLiveSession(ended), openPositionCount, openOrderCount: 0 }, { source: "scalp-arena-live-session", durationMs: Date.now() - startedAt, cached: false });
  }

  if (action === "long" || action === "short") {
    const session = getArenaLiveSession(ownerUserId);
    if (!session) return apiErrorResponse("신규 노출을 시작하려면 이 계정의 Live 세션을 먼저 승인·시작해야 합니다.", Date.now() - startedAt, 409);
    if (session.status !== "active" || session.authorizationScope !== "new_exposure_and_close") return apiErrorResponse(session.recoveryMessage ?? "복구 대조와 Live 재승인을 마치기 전까지 신규 진입은 차단됩니다.", Date.now() - startedAt, 409);
    if (session.executionState === "pending_or_uncertain") return apiErrorResponse("이전 주문 상태가 미확정입니다. 계좌와 주문 상태를 조정하기 전까지 신규 진입을 차단합니다.", Date.now() - startedAt, 409);
    const currentBinding = getArenaLiveAccountBindingHash();
    if (!currentBinding || currentBinding !== session.accountOwnership.credentialBindingHash) {
      markArenaLiveExecutionState(ownerUserId, "pending_or_uncertain", "현재 Binance 인증 계정이 세션 승인 당시 저장된 계정 식별자와 다릅니다. 해당 계정을 대조하기 전까지 주문을 차단합니다.");
      return apiErrorResponse("Binance 인증 계정이 세션 승인 계정과 일치하지 않아 주문을 보내지 않았습니다.", Date.now() - startedAt, 409);
    }
    const symbol = typeof body.symbol === "string" ? body.symbol.toUpperCase() : "";
    if (!/^[A-Z0-9]{5,24}$/.test(symbol)) return apiErrorResponse("유효한 거래 심볼이 필요합니다.", Date.now() - startedAt, 400);
    try {
      const result = await runArenaLiveActionOnce({
        ownerUserId, sessionId: session.id, actionId, action, symbol,
        work: () => executeLiveManualEntry({
          symbol,
          direction: action === "long" ? "LONG" : "SHORT",
          requestId: actionId,
          sessionIdentity: { ownerUserId, sessionId: session.id, accountBindingHash: currentBinding },
          executionSettings: arenaSessionExecutionSettings(ownerUserId, session),
        }),
      });
      if (result.execution?.status === "UNCERTAIN" || (result.execution && result.execution.protection === "unverified")) {
        markArenaLiveExecutionState(ownerUserId, "pending_or_uncertain", result.message);
      }
      return apiJsonResponse({ result, session: publicArenaLiveSession(getArenaLiveSession(ownerUserId)) }, { source: "scalp-arena-live-session", durationMs: Date.now() - startedAt, cached: false, ok: result.ok });
    } catch (error) {
      return actionConflict(error) ?? apiErrorResponse(error instanceof Error ? error.message : "Live 진입 요청을 처리하지 못했습니다.", Date.now() - startedAt, 409);
    }
  }

  if (action === "close") {
    const symbol = typeof body.symbol === "string" ? body.symbol.toUpperCase() : "";
    const positionSide = body.positionSide === "LONG" || body.positionSide === "SHORT" ? body.positionSide : undefined;
    if (!/^[A-Z0-9]{5,24}$/.test(symbol)) return apiErrorResponse("유효한 실제 포지션 심볼이 필요합니다.", Date.now() - startedAt, 400);
    const session = getArenaLiveSession(ownerUserId);
    if (!session) return apiErrorResponse("Arena가 소유·추적하는 활성 Live 세션이 없어 이 화면에서는 포지션을 종료할 수 없습니다. 기존 계정 포지션 관리 경로를 사용하세요.", Date.now() - startedAt, 409);
    if (!positionSide) return apiErrorResponse("종료할 Arena 추적 포지션의 방향을 지정해야 합니다.", Date.now() - startedAt, 400);
    const currentAccountBindingHash = getArenaLiveAccountBindingHash();
    if (!currentAccountBindingHash || currentAccountBindingHash !== session.accountOwnership.credentialBindingHash) {
      return apiErrorResponse("현재 인증 Binance 계정이 포지션을 보유한 세션과 다를 수 있어 종료 주문을 차단했습니다. 원래 계정 연결을 복구하세요.", Date.now() - startedAt, 409);
    }
    const trackedPosition = session.trackedPositions.find((position) => position.symbol === symbol
      && (position.positionSide === positionSide || position.positionSide === "BOTH"));
    if (!trackedPosition || !(trackedPosition.quantity > 0) || !Number.isFinite(trackedPosition.quantity)) {
      return apiErrorResponse("이 심볼·방향의 포지션은 Arena 세션에서 추적되지 않아 종료 주문을 보내지 않았습니다. 외부 포지션을 자동 채택하지 않습니다.", Date.now() - startedAt, 409);
    }
    try {
      const result = await runArenaLiveActionOnce({
        ownerUserId, sessionId: session.id, actionId, action: "close", symbol,
        work: () => executeLiveExit(symbol, positionSide, actionId),
      });
      return apiJsonResponse({ result, session: publicArenaLiveSession(getArenaLiveSession(ownerUserId)) }, { source: "scalp-arena-live-session", durationMs: Date.now() - startedAt, cached: false, ok: result.ok });
    } catch (error) {
      return actionConflict(error) ?? apiErrorResponse(error instanceof Error ? error.message : "Live 종료 요청을 처리하지 못했습니다.", Date.now() - startedAt, 409);
    }
  }

  return apiErrorResponse("지원하지 않는 Live 세션 작업입니다.", Date.now() - startedAt, 400);
  } finally {
    finishLiveWork();
  }
}
