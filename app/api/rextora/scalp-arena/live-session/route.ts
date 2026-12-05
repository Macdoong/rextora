import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { requireAuthenticatedUser, requirePermission } from "@/src/lib/rextora/auth/requireUser";
import { getConfig } from "@/src/lib/rextora/config";
import { evaluateLiveSafetyGate } from "@/src/lib/rextora/liveSafetyGate";
import { executeLiveExit, executeLiveManualEntry } from "@/src/lib/rextora/liveExecutionEngine";
import {
  getFuturesAccountConfigurationReadOnly,
  getHistoricalSpotPriceReadOnly,
  getPositionRisk,
  getOpenOrders,
  getOpenAlgoOrders,
} from "@/src/lib/rextora/binance/binanceReadOnlyService";
import { createArenaLiveAccountingSnapshot } from "@/src/lib/rextora/scalpArena/liveAccounting";
import { readFundingRange, readUserTradesRange } from "@/src/lib/rextora/scalpArena/liveAccountingRead";
import type { BinanceIncomeRecord, BinanceUserTrade } from "@/src/lib/rextora/binance/binanceTypes";
import { getRextoraSettings } from "@/src/lib/rextora/settings/settingsService";
import { validateSettings } from "@/src/lib/rextora/settings/settingsValidation";
import { initializeServerTpSlManagerReadiness } from "@/src/lib/rextora/serverTpSlReadiness";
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

function approvedRiskConfiguration(settings: ReturnType<typeof getRextoraSettings>): Record<string, unknown> {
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
  };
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

  if (action === "start" || action === "reauthorize") {
    if (body.confirmationText !== "실전 거래 시작" || body.confirmLive !== true) {
      return apiErrorResponse("실전 거래 시작 문구를 확인하고 명시적으로 승인해야 합니다.", Date.now() - startedAt, 400);
    }
    const settings = getRextoraSettings();
    const config = getConfig();
    const validation = validateSettings(settings);
    if (!(settings.trading.allowLiveTrading || settings.trading.liveTradingEnabled) || !settings.risk.riskSettingsConfirmed || !validation.ok) {
      return apiErrorResponse("실전 허용과 유효한 위험 한도를 먼저 설정·확인해야 합니다.", Date.now() - startedAt, 409);
    }
    if (config.binance.testnet) return apiErrorResponse("현재 연결은 Binance Testnet입니다. 실제 Live 계정으로 설정된 환경에서만 세션을 시작할 수 있습니다.", Date.now() - startedAt, 409);
    const snapshot = await getArenaLiveAccountSnapshot();
    if (snapshot.status !== "connected" || snapshot.account?.canTrade !== true) {
      return apiErrorResponse("인증된 Binance 계좌가 주문 가능 상태인지 확인되지 않아 세션을 시작하지 않았습니다.", Date.now() - startedAt, 409);
    }
    if (snapshot.account.openPositionCount > 0 || snapshot.account.openOrderCount > 0) {
      return apiErrorResponse(`실제 포지션 ${snapshot.account.openPositionCount}개와 일반·보호 주문 ${snapshot.account.openOrderCount}개가 모두 정리되기 전에는 신규 세션 승인 또는 복구 재승인을 할 수 없습니다.`, Date.now() - startedAt, 409);
    }
    const accountBindingHash = getArenaLiveAccountBindingHash();
    if (!accountBindingHash) return apiErrorResponse("Binance 인증 계정 식별자를 안전하게 확인할 수 없어 세션 승인을 중단했습니다.", Date.now() - startedAt, 409);
    const readiness = await initializeServerTpSlManagerReadiness();
    if (settings.tpSl.serverTpSlRequired && !readiness.managerReady) {
      return apiErrorResponse(readiness.reason, Date.now() - startedAt, 409);
    }
    const gate = evaluateLiveSafetyGate({ mode: "LIVE", readinessOnly: true });
    if (!gate.passed) return apiErrorResponse(gate.blockedReasons[0] ?? "Live 안전 게이트 미통과", Date.now() - startedAt, 409);
    try {
      if (action === "reauthorize") {
        const existing = getArenaLiveSession(ownerUserId);
        if (!existing) return apiErrorResponse("복구 재승인할 저장된 세션이 없습니다.", Date.now() - startedAt, 409);
        if (existing.status !== "recovery_required" || existing.recoveryStatus !== "verified" || existing.executionState !== "idle") {
          return apiErrorResponse(existing.recoveryMessage ?? "먼저 저장 세션·주문·포지션·보호 상태를 읽기 전용으로 대조해야 합니다.", Date.now() - startedAt, 409);
        }
        const session = await runArenaLiveActionOnce({
          ownerUserId, sessionId: existing.id, actionId, action: "reauthorize",
          work: async () => reauthorizeArenaLiveSession({ ownerUserId, sessionId: existing.id, authorizedBy: auth.user.username, accountBindingHash, approvedRiskConfiguration: approvedRiskConfiguration(settings) }),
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
          approvedRiskConfiguration: approvedRiskConfiguration(settings),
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
}
