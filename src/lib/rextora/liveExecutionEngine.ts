import { evaluateLiveSafetyGate, evaluateLiveSafetyGateAsync } from "./liveSafetyGate";
import {
  acquireExecutionLock,
  createLiveExecutionContext,
  releaseExecutionLock,
  getServerTpSlState,
  registerServerTpSl,
  setLiveExecutionStatus,
  validateServerTpSlRequired
} from "./serverTpSlManager";
import { getRextoraSettings } from "./settings/settingsService";
import { getBinanceApiRestrictionsReadOnly, getExchangeInfo, getFuturesTradingCapabilityReadOnly, getFuturesAccountInfoReadOnly, getFuturesSymbolConfigurationReadOnly, getOpenAlgoOrders, getPositionModeReadOnly, getPositionRisk, getPremiumIndex } from "./binance/binanceReadOnlyService";
import {
  cancelAllFuturesOrders,
  cancelAlgoOrder,
  changeLeverage,
  changeMarginType,
  placeMarketOrder,
  queryOrder
} from "./binance/binanceTradeService";
import { calculateTpSlPrices, clearServerTpSlOrders, normalizeLiveQuantity, placeServerTpSlAfterEntry, type DurableProtectionLifecycle } from "./tpSlPlacement";
import { persistArenaLiveProtectionIntent, updateArenaLiveProtectionLeg, finishArenaLiveProtectionRecovery } from "./scalpArena/liveSessionStore";
import { appendAuditLog } from "./storage/auditStore";
import { appendLearningEntry } from "./learningLogger";
import { recordTradeOutcome } from "./learningEngine";
import {
  notifyLiveEntrySuccess,
  notifyLiveEntryAttempt,
  notifyLiveOrderError,
  notifyLiveTpSlFailure,
  notifyLiveTpSlPlaced
} from "./telegramOperation";
import { syncPositionsFromBinance } from "./positionSyncService";
import { getMarketDataSnapshot } from "./marketDataStore";
import { markEmergencyStop } from "./runtimeState";
import type { AiCandidate, EngineResult } from "./types";
import { evaluateLiveStartApprovalGate } from "./live/liveApprovalTarget";
import { getStrategyLiveApprovalState } from "./strategyLiveApproval";
import { resolveLiveExecutionTarget } from "./live/liveExecutionTarget";
import { getConfig } from "./config";
import { getRiskStatus } from "./riskManager";
import { extractSymbolFilters, getSymbolInfo, validateOrderNotional } from "./binance/binanceExchangeFilters";
import type { RextoraSettings } from "./settings/settingsTypes";

export type { LiveExecutionContext } from "./serverTpSlManager";

export function balancePercentOrderNotional(
  percent: number,
  availableBalance: number,
): number | null {
  if (
    !Number.isFinite(percent) || percent <= 0 || percent > 100 ||
    !Number.isFinite(availableBalance) || availableBalance <= 0
  ) return null;
  const notional = (percent / 100) * availableBalance;
  return Number.isFinite(notional) && notional > 0 ? notional : null;
}

export function confirmedOrderFill(order: {
  status?: string;
  executedQty?: string;
  avgPrice?: string;
}): { status: "FILLED" | "PARTIALLY_FILLED"; quantity: number; averagePrice: number } | null {
  const quantity = Number(order.executedQty);
  const averagePrice = Number(order.avgPrice);
  if (!(quantity > 0) || !Number.isFinite(quantity) || !(averagePrice > 0) || !Number.isFinite(averagePrice)) return null;
  if (order.status !== "FILLED" && order.status !== "PARTIALLY_FILLED") return null;
  return { status: order.status, quantity, averagePrice };
}

export function preflightLiveExecution(): EngineResult & {
  blockedReasons: string[];
  approvalGate: ReturnType<typeof evaluateLiveStartApprovalGate>;
  executionTarget: ReturnType<typeof resolveLiveExecutionTarget>;
} {
  const executionTarget = resolveLiveExecutionTarget();
  const approvalGate = evaluateLiveStartApprovalGate(getStrategyLiveApprovalState());
  const gate = evaluateLiveSafetyGate({
    mode: "LIVE",
    operatorLiveStartRequested: true,
    fatalOnly: true
  });
  const tpSl = validateServerTpSlRequired("LIVE");
  const blockedReasons = [...gate.blockedReasons];
  if (!executionTarget.ok) blockedReasons.unshift(executionTarget.message);
  if (!approvalGate.ok) blockedReasons.unshift(approvalGate.message);
  if (!tpSl.ok) blockedReasons.push(tpSl.message);
  const ok = executionTarget.ok && approvalGate.ok && gate.passed && tpSl.ok;

  return {
    ok,
    mode: "LIVE",
    serviceState: ok ? "live-ready" : "live-blocked",
    message: ok ? "LIVE preflight passed" : "LIVE preflight blocked",
    blockedReasons: Array.from(new Set(blockedReasons)),
    approvalGate,
    executionTarget
  };
}

async function closeLivePositionAfterTpSlFailure(
  symbol: string,
  side: "LONG" | "SHORT",
  positionSide: "LONG" | "SHORT" | "BOTH",
  context: NonNullable<ReturnType<typeof createLiveExecutionContext>>
): Promise<void> {
  const exitSide = side === "LONG" ? "SELL" : "BUY";
  const result = await getPositionRisk(symbol);
  if (!result.ok || !result.data) throw new Error("보호 주문 실패 후 Binance 포지션을 조회하지 못해 긴급 정리를 확인할 수 없습니다.");
  const position = result.data.find((item) => item.positionSide === positionSide && Math.abs(Number(item.positionAmt)) > 0);
  if (!position) return;
  const quantity = Math.abs(Number(position.positionAmt));
  if (!(quantity > 0) || !Number.isFinite(quantity)) throw new Error("보호 주문 실패 후 정리 수량이 올바르지 않습니다.");
  const response = await placeMarketOrder({
    symbol,
    side: exitSide,
    quantity,
    ...(positionSide === "BOTH" ? { reduceOnly: true } : { positionSide }),
    newClientOrderId: `rxtprotectclose${context.requestId.replace(/[^A-Za-z0-9_-]/g, "").slice(-18)}`,
    newOrderRespType: "RESULT",
  }, context);
  const fill = confirmedOrderFill(response);
  if (!fill) throw new Error("보호 주문 실패 후 긴급 청산 체결을 거래소에서 확인하지 못했습니다.");
  await syncPositionsFromBinance();
  const after = await getPositionRisk(symbol);
  if (!after.ok || !after.data) throw new Error("긴급 청산 후 잔여 포지션을 거래소에서 확인하지 못했습니다.");
  if (after.data.some((item) => item.positionSide === positionSide && Math.abs(Number(item.positionAmt)) > 0)) {
    throw new Error("보호 주문 실패 후 거래소 포지션이 남아 있습니다. 자동 재주문하지 않았습니다.");
  }
}

export async function executeLiveEntry(candidate: AiCandidate): Promise<EngineResult> {
  const approvalGate = evaluateLiveStartApprovalGate(getStrategyLiveApprovalState());
  if (!approvalGate.ok) {
    return {
      ok: false,
      mode: "LIVE",
      serviceState: "live-blocked",
      message: approvalGate.message,
      blockedReasons: [approvalGate.message]
    };
  }
  const gate = await evaluateLiveSafetyGateAsync({
    mode: "LIVE",
    operatorLiveStartRequested: true,
    executionInProgress: true,
    candidate
  });

  if (!gate.passed) {
    appendAuditLog({
      type: "live_execution_attempt",
      actor: "liveExecutionEngine",
      message: "LIVE entry blocked by gate",
      mode: "LIVE",
      correlationId: `live-entry-${Date.now()}`,
      symbol: candidate.symbol,
      details: { blockedReasons: gate.blockedReasons, candidateScore: candidate.aiScore }
    });
    appendLearningEntry({
      symbol: candidate.symbol,
      direction: candidate.direction,
      entryReason: candidate.entryReason ?? candidate.signalReason ?? "live entry blocked",
      exitReason: gate.blockedReasons[0] ?? "gate blocked",
      result: "실패",
      pnlPct: 0,
      signalType: candidate.signalType,
      mode: "LIVE"
    });
    recordTradeOutcome({
      mode: "LIVE",
      symbol: candidate.symbol,
      side: candidate.direction,
      signalType: candidate.signalType,
      aiScore: candidate.aiScore,
      finalScore: candidate.finalScore ?? candidate.aiScore,
      leverage: candidate.leverage ?? 1,
      entryPrice: 0,
      result: "loss",
      exitReason: "error",
      timestamp: new Date().toISOString()
    });
    return {
      ok: false,
      mode: "LIVE",
      serviceState: "live-blocked",
      message: gate.blockedReasons[0] ?? "LIVE blocked",
      blockedReasons: gate.blockedReasons
    };
  }

  if (!acquireExecutionLock()) {
    return {
      ok: false,
      mode: "LIVE",
      serviceState: "live-blocked",
      message: "다른 LIVE 실행이 진행 중입니다.",
      blockedReasons: ["execution lock active"]
    };
  }

  setLiveExecutionStatus("LIVE_EXECUTING");
  const context = createLiveExecutionContext(undefined, { preflightPassed: true, riskPassed: true });
  if (!context) {
    releaseExecutionLock();
    setLiveExecutionStatus("LIVE_BLOCKED");
    return { ok: false, mode: "LIVE", serviceState: "live-blocked", message: "LiveExecutionContext 생성 실패", blockedReasons: gate.blockedReasons };
  }

  const positionSide = candidate.direction === "롱" ? "LONG" : "SHORT";
  const side = positionSide === "LONG" ? "BUY" : "SELL";

  try {
    const market = getMarketDataSnapshot();
    const coin = market.coins.find((item) => item.symbol === candidate.symbol);
    const entryPrice = coin?.price;
    if (
      market.source !== "real" ||
      market.stale ||
      typeof entryPrice !== "number" ||
      !Number.isFinite(entryPrice) ||
      entryPrice <= 0
    ) {
      const message = "실제 최신 Binance 기준 시세를 확인할 수 없어 Live 진입을 차단했습니다.";
      appendAuditLog({
        type: "live_execution_attempt",
        actor: "liveExecutionEngine",
        message: "LIVE entry blocked by unavailable or stale execution quote",
        mode: "LIVE",
        correlationId: context.requestId,
        symbol: candidate.symbol,
        details: { marketSource: market.source, stale: market.stale },
      });
      setLiveExecutionStatus("LIVE_BLOCKED");
      return {
        ok: false,
        mode: "LIVE",
        serviceState: "live-blocked",
        message,
        blockedReasons: [message],
      };
    }
    const settings = getRextoraSettings();
    let orderUsdt = settings.execution.fixedOrderUsdt;
    if (settings.execution.positionSizeMode === "BALANCE_PERCENT") {
      const [account, capability] = await Promise.all([getFuturesAccountInfoReadOnly(), getFuturesTradingCapabilityReadOnly()]);
      const availableBalance = Number(account.data?.availableBalance);
      const sizedNotional = balancePercentOrderNotional(
        settings.execution.positionSizePct,
        availableBalance,
      );
      if (!account.ok || !account.data || !capability.ok || capability.data?.canTrade !== true || sizedNotional == null) {
        const message = "인증된 Binance 주문 가능 잔액을 확인할 수 없어 Live 진입을 차단했습니다.";
        appendAuditLog({
          type: "live_execution_attempt",
          actor: "liveExecutionEngine",
          message: "LIVE entry blocked by unavailable account sizing data",
          mode: "LIVE",
          correlationId: context.requestId,
          symbol: candidate.symbol,
        });
        setLiveExecutionStatus("LIVE_BLOCKED");
        return {
          ok: false,
          mode: "LIVE",
          serviceState: "live-blocked",
          message,
          blockedReasons: [message],
        };
      }
      orderUsdt = sizedNotional;
    }
    if (!Number.isFinite(orderUsdt) || orderUsdt <= 0) {
      const message = "Live 주문 크기가 유효하지 않아 진입을 차단했습니다.";
      setLiveExecutionStatus("LIVE_BLOCKED");
      return { ok: false, mode: "LIVE", serviceState: "live-blocked", message, blockedReasons: [message] };
    }
    const exchange = await getExchangeInfo();
    if (!exchange.ok || !exchange.data) throw new Error("Binance 거래소 심볼 조건을 확인할 수 없어 주문을 보내지 않았습니다.");
    const positionMode = await getPositionModeReadOnly();
    if (!positionMode.ok || !positionMode.data) throw new Error("Binance 포지션 모드를 확인할 수 없어 주문을 보내지 않았습니다.");
    const leverage = candidate.leverage ?? (settings.execution.defaultLeverage || settings.trading.defaultLeverage);
    const quantity = normalizeLiveQuantity(candidate.symbol, orderUsdt / entryPrice, exchange.data);
    if (!(quantity > 0) || !Number.isFinite(quantity)) throw new Error("거래소 수량 규칙에 맞는 주문 수량을 계산하지 못했습니다.");
    const confirmedPositionSide = candidate.direction === "롱" ? "LONG" : "SHORT";
    const positionSideParameter = positionMode.data.dualSidePosition ? confirmedPositionSide : "BOTH";
    const clientOrderId = `rxtentry${context.requestId.replace(/[^A-Za-z0-9_-]/g, "").slice(-23)}`;

    await notifyLiveEntryAttempt(candidate.symbol, candidate.direction, candidate.aiScore);

    if (settings.execution.cancelOpenOrdersBeforeEntry) {
      await cancelAllFuturesOrders(candidate.symbol, context).catch(() => undefined);
    }

    await changeLeverage(candidate.symbol, leverage, context).catch(() => undefined);
    await changeMarginType(candidate.symbol, settings.trading.marginType, context).catch(() => undefined);

    let order = await placeMarketOrder({
      symbol: candidate.symbol,
      side,
      quantity,
      positionSide: positionSideParameter,
      newClientOrderId: clientOrderId,
      newOrderRespType: "RESULT",
    }, context);
    let fill = confirmedOrderFill(order);
    if (!fill) {
      try {
        order = await queryOrder(candidate.symbol, { origClientOrderId: clientOrderId }, context);
        fill = confirmedOrderFill(order);
      } catch {
        // An unknown result must not be blindly retried.
      }
    }
    if (!fill) {
      setLiveExecutionStatus("LIVE_ERROR");
      return {
        ok: false,
        mode: "LIVE",
        serviceState: "live-error",
        message: "거래소의 확정 체결 수량·평균가를 확인할 수 없습니다. 중복 방지를 위해 재주문하지 않았습니다. 주문 상태를 먼저 조정해야 합니다.",
        blockedReasons: [`orderId=${order.orderId}`, `clientOrderId=${order.clientOrderId ?? clientOrderId}`, `status=${order.status}`],
      };
    }
    const fillPrice = fill.averagePrice;
    const filledQuantity = fill.quantity;

    const tpSl = await placeServerTpSlAfterEntry({
      symbol: candidate.symbol,
      side: confirmedPositionSide,
      entryPrice: fillPrice,
      positionSide: positionSideParameter,
      context
    });

    const shouldClose =
      !tpSl.ok &&
      (settings.execution.closePositionOnTpSlFailure ||
        settings.tpSl.closePositionIfTpSlFails ||
        settings.tpSl.fallbackCloseIfTpSlFails);

    if (!tpSl.ok || !tpSl.verified) {
      registerServerTpSl({
        symbol: candidate.symbol,
        tpOrderId: tpSl.tpOrderId,
        slOrderId: tpSl.slOrderId,
        verified: false,
        message: tpSl.message
      });

      if (shouldClose) {
        await closeLivePositionAfterTpSlFailure(candidate.symbol, confirmedPositionSide, positionSideParameter, context);
        await notifyLiveTpSlFailure(candidate.symbol, tpSl.message);
        markEmergencyStop("TP/SL 배치 실패로 긴급 중단");
        setLiveExecutionStatus("LIVE_EMERGENCY_STOPPED");
        appendAuditLog({
          type: "tpsl_failure",
          actor: "liveExecutionEngine",
          message: "TP/SL failure — position closed",
          mode: "LIVE",
          correlationId: context.requestId,
          symbol: candidate.symbol,
          details: { tpSl, orderId: order.orderId }
        });
        appendLearningEntry({
          symbol: candidate.symbol,
          direction: candidate.direction,
          entryReason: candidate.entryReason ?? "live entry",
          exitReason: "TP/SL 실패 긴급 청산",
          result: "실패",
          pnlPct: 0,
          signalType: candidate.signalType,
          mode: "LIVE"
        });
        recordTradeOutcome({
          mode: "LIVE",
          symbol: candidate.symbol,
          side: candidate.direction,
          signalType: candidate.signalType,
          aiScore: candidate.aiScore,
          finalScore: candidate.finalScore ?? candidate.aiScore,
          leverage: candidate.leverage ?? leverage,
          entryPrice: fillPrice,
          result: "loss",
          exitReason: "error",
          timestamp: new Date().toISOString()
        });
        return {
          ok: false,
          mode: "LIVE",
          serviceState: "live-error",
          message: "TP/SL 실패로 포지션을 즉시 청산했습니다.",
          blockedReasons: [tpSl.message]
        };
      }

      setLiveExecutionStatus("LIVE_ERROR");
      return {
        ok: false,
        mode: "LIVE",
        serviceState: "live-error",
        message: "TP/SL 실패 — 포지션 보호 미완료",
        blockedReasons: [tpSl.message]
      };
    }

    registerServerTpSl({
      symbol: candidate.symbol,
      tpOrderId: tpSl.tpOrderId,
      slOrderId: tpSl.slOrderId,
      verified: tpSl.verified,
      message: tpSl.message
    });

    const prices = calculateTpSlPrices(fillPrice, positionSide);
    await syncPositionsFromBinance();
    await notifyLiveEntrySuccess({
      symbol: candidate.symbol,
      direction: candidate.direction,
      leverage: candidate.leverage ?? leverage,
      quantity: filledQuantity,
      entryPrice: fillPrice,
      stopLoss: prices.stopLossPrice,
      takeProfit: prices.takeProfitPrice
    });
    await notifyLiveTpSlPlaced({
      symbol: candidate.symbol,
      side: candidate.direction,
      entryPrice: fillPrice,
      quantity: filledQuantity,
      tpPrice: prices.takeProfitPrice,
      slPrice: prices.stopLossPrice,
      tpOrderId: tpSl.tpOrderId,
      slOrderId: tpSl.slOrderId
    });

    appendAuditLog({
      type: "live_execution_attempt",
      actor: "liveExecutionEngine",
      message: "LIVE entry with TP/SL verified",
      mode: "LIVE",
      correlationId: context.requestId,
      symbol: candidate.symbol,
      details: {
        orderId: order.orderId,
        clientOrderId: order.clientOrderId ?? clientOrderId,
        orderStatus: order.status,
        executedQuantity: filledQuantity,
        averagePrice: fillPrice,
        tpOrderId: tpSl.tpOrderId,
        slOrderId: tpSl.slOrderId,
        candidateScore: candidate.aiScore,
        costPassed: candidate.costPassed
      }
    });

    appendLearningEntry({
      symbol: candidate.symbol,
      direction: candidate.direction,
      entryReason: candidate.entryReason ?? candidate.signalReason ?? "live entry",
      exitReason: "open",
      result: "성공",
      pnlPct: 0,
      signalType: candidate.signalType,
      mode: "LIVE"
    });
    recordTradeOutcome({
      mode: "LIVE",
      symbol: candidate.symbol,
      side: candidate.direction,
      signalType: candidate.signalType,
      aiScore: candidate.aiScore,
      finalScore: candidate.finalScore ?? candidate.aiScore,
      leverage,
      entryPrice: fillPrice,
      result: "unknown",
      exitReason: "unknown",
      timestamp: new Date().toISOString()
    });

    setLiveExecutionStatus("LIVE_READY");
    return {
      ok: true,
      mode: "LIVE",
      serviceState: "live-ready",
      message: fill.status === "PARTIALLY_FILLED"
        ? `LIVE 부분 체결 확인 · ${filledQuantity} · orderId=${order.orderId}`
        : `LIVE 체결 확인 · ${filledQuantity} · orderId=${order.orderId}`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "LIVE entry failed";
    appendAuditLog({
      type: "live_execution_attempt",
      actor: "liveExecutionEngine",
      message,
      mode: "LIVE",
      correlationId: context.requestId,
      symbol: candidate.symbol
    });
    await notifyLiveOrderError(candidate.symbol, message);
    setLiveExecutionStatus("LIVE_ERROR");
    return { ok: false, mode: "LIVE", serviceState: "live-error", message, blockedReasons: [message] };
  } finally {
    releaseExecutionLock();
  }
}

/**
 * Arena's explicitly authorized manual entry path. It shares the existing
 * exchange adapter, execution lock, idempotent client-order reconciliation,
 * position sync, and protection service without creating or validating a
 * strategy candidate.
 */
export async function executeLiveManualEntry(input: {
  symbol: string;
  direction: "LONG" | "SHORT";
  requestId: string;
  sessionIdentity?: { ownerUserId: string; sessionId: string; accountBindingHash: string };
  /** Validated owner-scoped override. Omitted by ordinary Rextora callers. */
  executionSettings?: RextoraSettings;
}): Promise<EngineResult & { execution?: {
  symbol: string;
  direction: "LONG" | "SHORT";
  orderId?: number;
  clientOrderId: string;
  status: "FILLED" | "PARTIALLY_FILLED" | "UNCERTAIN";
  quantity?: number;
  averagePrice?: number;
  protection: "verified" | "unverified";
  protectionOrderIds?: number[];
} }> {
  const symbol = input.symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (symbol !== input.symbol.toUpperCase() || !/^[A-Z0-9]{5,24}$/.test(symbol)) {
    return { ok: false, mode: "LIVE", serviceState: "live-blocked", message: "유효하지 않은 Binance 심볼입니다.", blockedReasons: ["invalid symbol"] };
  }
  const settings = input.executionSettings ?? getRextoraSettings();
  if (!input.executionSettings && !settings.trading.allowLiveTrading && !settings.trading.liveTradingEnabled) {
    return { ok: false, mode: "LIVE", serviceState: "live-blocked", message: "실전 허용 및 확인된 위험 한도가 필요합니다.", blockedReasons: ["live settings or risk confirmation missing"] };
  }
  if (!settings.risk.riskSettingsConfirmed) {
    return { ok: false, mode: "LIVE", serviceState: "live-blocked", message: "실전 허용 및 확인된 위험 한도가 필요합니다.", blockedReasons: ["live settings or risk confirmation missing"] };
  }
  const config = getConfig();
  if (config.binance.testnet) {
    return { ok: false, mode: "LIVE", serviceState: "live-blocked", message: "현재 Binance 연결이 Testnet으로 설정되어 있어 실전 진입을 차단했습니다.", blockedReasons: ["testnet endpoint is not a Live account"] };
  }
  if (!(settings.trading.allowLiveTrading || settings.trading.liveTradingEnabled) || !settings.risk.riskSettingsConfirmed) {
    return { ok: false, mode: "LIVE", serviceState: "live-blocked", message: "실전 허용 및 확인된 위험 한도가 필요합니다.", blockedReasons: ["live settings or risk confirmation missing"] };
  }
  if (!settings.market.allowedSymbols.includes(symbol) || settings.market.excludedSymbols.includes(symbol)) {
    return { ok: false, mode: "LIVE", serviceState: "live-blocked", message: "이 종목은 현재 허용된 거래 종목 설정에 포함되지 않습니다.", blockedReasons: ["symbol not allowed by settings"] };
  }
  const liveGate = await evaluateLiveSafetyGateAsync({ mode: "LIVE", operatorLiveStartRequested: true, executionInProgress: true, executionSettings: settings });
  if (!liveGate.passed) {
    return { ok: false, mode: "LIVE", serviceState: "live-blocked", message: liveGate.blockedReasons[0] ?? "실전 안전 게이트를 통과하지 못했습니다.", blockedReasons: liveGate.blockedReasons };
  }
  const risk = getRiskStatus();
  const riskBlocks: string[] = [];
  if (risk.dailyLossPct <= settings.risk.maxDailyLossPct) riskBlocks.push("일일 손실 한도에 도달했습니다.");
  if (risk.totalLossPct <= settings.risk.maxTotalLossPct) riskBlocks.push("누적 손실 한도에 도달했습니다.");
  if (risk.consecutiveLosses >= settings.risk.maxConsecutiveLosses) riskBlocks.push("연속 손실 한도에 도달했습니다.");
  if (risk.dailyTrades >= settings.risk.maxTradesPerDay) riskBlocks.push("일일 거래 횟수 한도에 도달했습니다.");
  if (riskBlocks.length) return { ok: false, mode: "LIVE", serviceState: "live-blocked", message: riskBlocks[0]!, blockedReasons: riskBlocks };

  if (!acquireExecutionLock()) {
    return { ok: false, mode: "LIVE", serviceState: "live-blocked", message: "다른 LIVE 실행이 진행 중입니다.", blockedReasons: ["execution lock active"] };
  }
  const clientOrderId = `rxtm${input.requestId.replace(/[^A-Za-z0-9_-]/g, "").slice(-30)}`.slice(0, 36);
  setLiveExecutionStatus("LIVE_EXECUTING");
  try {
    if (input.sessionIdentity) {
      const apiRestrictions = await getBinanceApiRestrictionsReadOnly();
      if (!apiRestrictions.ok || apiRestrictions.data?.enableFutures !== true) {
        throw new Error(apiRestrictions.data?.enableFutures === false
          ? "Binance API Restrictions에서 enableFutures=false입니다. API Futures 주문 권한을 확인할 때까지 신규 진입을 차단했습니다."
          : apiRestrictions.failureKind === "authentication"
            ? "Binance API Restrictions 인증/IP 확인에 실패했습니다. API Futures 주문 권한을 검증할 수 없어 신규 진입을 차단했습니다."
          : "ORDER_PERMISSION_UNVERIFIED · API Futures 권한을 읽기 전용으로 확인하지 못해 신규 진입을 차단했습니다.");
      }
    }
    const [account, capability, positionMode, positions, exchange, symbolConfiguration, markIndex] = await Promise.all([
      getFuturesAccountInfoReadOnly(),
      getFuturesTradingCapabilityReadOnly(),
      getPositionModeReadOnly(),
      getPositionRisk(),
      getExchangeInfo(),
      getFuturesSymbolConfigurationReadOnly(symbol),
      getPremiumIndex(symbol),
    ]);
    if (!account.ok || !account.data
      || !capability.ok || !capability.data || capability.data.canTrade !== true
      || !positionMode.ok || !positionMode.data || !positions.ok || !positions.data
      || !exchange.ok || !exchange.data || !markIndex.ok || !markIndex.data
      || markIndex.data.symbol !== symbol || !Number.isFinite(Number(markIndex.data.markPrice)) || Number(markIndex.data.markPrice) <= 0
      || !Number.isSafeInteger(markIndex.data.time) || Math.abs(Date.now() - markIndex.data.time!) > 15_000) {
      throw new Error("인증된 계좌·포지션·거래 규칙을 모두 확인하지 못해 주문을 보내지 않았습니다.");
    }
    if (positionMode.data.dualSidePosition !== capability.data.dualSidePosition) {
      throw new Error("Binance 포지션 모드 응답이 일치하지 않아 주문을 보내지 않았습니다.");
    }
    const openPositions = positions.data.filter((position) => {
      const quantity = Number(position.positionAmt);
      return Number.isFinite(quantity) && Math.abs(quantity) > 0;
    });
    const maxPositions = Math.min(settings.execution.maxConcurrentPositions, settings.risk.maxPositions);
    // The existing server protection manager tracks one verified pair. Until
    // durable multi-position protection recovery exists, do not add exposure
    // beside any position (including positions not opened by Rextora).
    if (openPositions.length > 0 || openPositions.length >= maxPositions || getServerTpSlState().active) {
      throw new Error("기존 포지션 또는 보호 상태를 안전하게 관리할 수 없어 신규 노출을 차단했습니다. 기존 포지션은 먼저 확인·종료해 주세요.");
    }
    const market = getMarketDataSnapshot();
    const coin = market.coins.find((item) => item.symbol === symbol);
    const referencePrice = coin?.price;
    if (market.source !== "real" || market.stale || !Number.isFinite(referencePrice) || !(referencePrice! > 0)) {
      throw new Error("최신 Binance 공개 시세를 확인할 수 없어 주문을 보내지 않았습니다.");
    }
    const availableBalance = Number(account.data.availableBalance);
    const orderNotional = settings.execution.positionSizeMode === "BALANCE_PERCENT"
      ? balancePercentOrderNotional(settings.execution.positionSizePct, availableBalance)
      : settings.execution.fixedOrderUsdt;
    const maxNotionalByBalance = availableBalance * settings.risk.maxPositionSizePct / 100;
    if (!Number.isFinite(availableBalance) || availableBalance <= 0 || orderNotional == null || !Number.isFinite(orderNotional)
      || orderNotional <= 0 || orderNotional > settings.risk.maxPositionNotionalUsdt || orderNotional > maxNotionalByBalance) {
      throw new Error("현재 주문 크기가 확인된 잔액·포지션 규모 한도를 벗어납니다. 기존 위험 설정을 조정해 주세요.");
    }
    const exchangeSymbol = getSymbolInfo(symbol, exchange.data);
    if (!exchangeSymbol) throw new Error("Binance 거래 규칙에서 거래 가능한 종목을 확인하지 못했습니다.");
    const filters = extractSymbolFilters(exchangeSymbol, "MARKET");
    const quantity = normalizeLiveQuantity(symbol, orderNotional / referencePrice!, exchange.data);
    if (!(quantity > 0) || !validateOrderNotional(quantity, Number(markIndex.data.markPrice), filters)) {
      throw new Error("주문 수량이 Binance 최소 수량 또는 최소 명목 금액을 충족하지 않습니다.");
    }
    const actualLeverage = symbolConfiguration.ok && symbolConfiguration.data?.symbol === symbol
      ? Number(symbolConfiguration.data.leverage) : Number.NaN;
    if (!Number.isFinite(actualLeverage) || actualLeverage <= 0 || actualLeverage > settings.trading.maxLeverage) {
      throw new Error("현재 Binance 종목 레버리지를 확인할 수 없거나 설정된 최대 레버리지를 초과합니다. 레버리지 설정은 자동 변경하지 않았습니다.");
    }
    const requestedLeverage = settings.execution.defaultLeverage || settings.trading.defaultLeverage;
    if (!Number.isSafeInteger(requestedLeverage) || actualLeverage !== requestedLeverage) {
      throw new Error(`저장된 요청 레버리지 ${requestedLeverage}x와 Binance가 확인한 ${actualLeverage}x가 다릅니다. Arena 설정의 별도 명시 변경을 먼저 완료하세요. 주문은 전송하지 않았습니다.`);
    }
    const actualMarginType = symbolConfiguration.ok && symbolConfiguration.data?.symbol === symbol
      ? symbolConfiguration.data.marginType.toUpperCase() : undefined;
    if (actualMarginType !== settings.trading.marginType) {
      throw new Error(`저장된 증거금 방식 ${settings.trading.marginType}과 Binance가 확인한 ${actualMarginType ?? "알 수 없음"}이 다릅니다. Arena 설정의 별도 명시 변경을 먼저 완료하세요. 주문은 전송하지 않았습니다.`);
    }
    const context = createLiveExecutionContext(undefined, { preflightPassed: true, riskPassed: true });
    if (!context) throw new Error("LIVE 주문 컨텍스트 또는 필수 보호 서비스가 준비되지 않아 주문을 보내지 않았습니다.");
    context.requestId = input.requestId;
    const side = input.direction === "LONG" ? "BUY" : "SELL";
    const positionSide = positionMode.data.dualSidePosition ? input.direction : "BOTH";
    let order: Awaited<ReturnType<typeof placeMarketOrder>>;
    try {
      order = await placeMarketOrder({
        symbol, side, quantity, positionSide,
        newClientOrderId: clientOrderId,
        newOrderRespType: "RESULT",
      }, context);
    } catch {
      try {
        order = await queryOrder(symbol, { origClientOrderId: clientOrderId }, context);
      } catch {
        setLiveExecutionStatus("LIVE_ERROR");
        return {
          ok: false, mode: "LIVE", serviceState: "live-error",
          message: "진입 요청 결과가 불확실합니다. 같은 주문 ID를 재조회하기 전까지 신규 진입을 차단합니다.",
          blockedReasons: [`clientOrderId=${clientOrderId}`],
          execution: { symbol, direction: input.direction, clientOrderId, status: "UNCERTAIN", protection: "unverified" },
        };
      }
    }
    let fill = confirmedOrderFill(order);
    if (!fill) {
      try {
        order = await queryOrder(symbol, { origClientOrderId: clientOrderId }, context);
        fill = confirmedOrderFill(order);
      } catch {
        // The same client ID is reconciled; never submit a second entry here.
      }
    }
    if (!fill) {
      setLiveExecutionStatus("LIVE_ERROR");
      return {
        ok: false, mode: "LIVE", serviceState: "live-error",
        message: "주문 응답이 불확실합니다. 중복 방지를 위해 재주문하지 않았습니다. 계좌 포지션과 주문 상태를 확인해야 합니다.",
        blockedReasons: [`clientOrderId=${clientOrderId}`, `status=${order.status}`],
        execution: { symbol, direction: input.direction, orderId: order.orderId, clientOrderId, status: "UNCERTAIN", protection: "unverified" },
      };
    }
    const durableLifecycle: DurableProtectionLifecycle | undefined = input.sessionIdentity ? {
      sessionId: input.sessionIdentity.sessionId,
      actionId: input.requestId,
      authorize: async (protectionInput) => {
        const intent = persistArenaLiveProtectionIntent({
          ownerUserId: input.sessionIdentity!.ownerUserId,
          sessionId: input.sessionIdentity!.sessionId,
          accountBindingHash: input.sessionIdentity!.accountBindingHash,
          actionId: input.requestId,
          entryClientOrderId: order.clientOrderId ?? clientOrderId,
          symbol: protectionInput.symbol,
          direction: protectionInput.side,
          positionSide: protectionInput.positionSide,
          quantity: fill.quantity,
          entryPrice: protectionInput.entryPrice,
          source: protectionInput.source,
          atr: protectionInput.atr,
          takeProfitPrice: protectionInput.takeProfitPrice,
          stopLossPrice: protectionInput.stopLossPrice,
          takeProfitPct: settings.tpSl.takeProfitPct,
          stopLossPct: settings.tpSl.stopLossPct,
          useAtrBasedTpSl: settings.tpSl.useAtrBasedTpSl,
          atrTpMultiplier: settings.tpSl.atrTpMultiplier,
          atrSlMultiplier: settings.tpSl.atrSlMultiplier,
          pricePrecision: protectionInput.pricePrecision,
          triggerPriceType: "MARK_PRICE",
          tpClientAlgoId: protectionInput.tpClientAlgoId,
          slClientAlgoId: protectionInput.slClientAlgoId,
          tpSide: input.direction === "LONG" ? "SELL" : "BUY",
          slSide: input.direction === "LONG" ? "SELL" : "BUY",
        });
        return { revision: intent.revision, authorizationReference: intent.authorizationReference };
      },
      updateLeg: async (legUpdate) => {
        updateArenaLiveProtectionLeg({ ownerUserId: input.sessionIdentity!.ownerUserId, sessionId: input.sessionIdentity!.sessionId, actionId: input.requestId, ...legUpdate });
      },
      finish: async (recoveryUpdate) => {
        finishArenaLiveProtectionRecovery({
          ownerUserId: input.sessionIdentity!.ownerUserId,
          sessionId: input.sessionIdentity!.sessionId,
          actionId: input.requestId,
          status: recoveryUpdate.status,
          message: recoveryUpdate.message,
          orderIds: recoveryUpdate.orderIds,
          revision: recoveryUpdate.revision,
        });
      },
    } : undefined;
    const protection = await placeServerTpSlAfterEntry({
      symbol, side: input.direction, entryPrice: fill.averagePrice, quantity: fill.quantity, positionSide, context,
      executionSettings: settings,
      ...(durableLifecycle ? { durableLifecycle } : {}),
    });
    if (!protection.ok || !protection.verified) {
      registerServerTpSl({ symbol, verified: false, message: protection.message });
      if (settings.execution.closePositionOnTpSlFailure || settings.tpSl.closePositionIfTpSlFails || settings.tpSl.fallbackCloseIfTpSlFails) {
        try { await closeLivePositionAfterTpSlFailure(symbol, input.direction, positionSide, context); } catch { /* Preserve unprotected state and never retry entry. */ }
      }
      await syncPositionsFromBinance();
      setLiveExecutionStatus("LIVE_ERROR");
      return {
        ok: false, mode: "LIVE", serviceState: "live-error",
        message: "체결은 확인했지만 TP/SL 보호를 거래소에서 검증하지 못했습니다. 신규 진입을 차단했습니다.",
        blockedReasons: [protection.message],
        execution: { symbol, direction: input.direction, orderId: order.orderId, clientOrderId: order.clientOrderId ?? clientOrderId, status: fill.status, quantity: fill.quantity, averagePrice: fill.averagePrice, protection: "unverified" },
      };
    }
    await syncPositionsFromBinance();
    appendAuditLog({
      type: "live_execution_attempt", actor: "arenaManualLiveAdapter", message: "Arena manual LIVE entry confirmed",
      mode: "LIVE", correlationId: context.requestId, symbol,
      details: { orderId: order.orderId, clientOrderId: order.clientOrderId ?? clientOrderId, orderStatus: fill.status, executedQuantity: fill.quantity, averagePrice: fill.averagePrice, protectionVerified: true },
    });
    setLiveExecutionStatus("LIVE_READY");
    return {
      ok: true, mode: "LIVE", serviceState: "live-ready",
      message: `${symbol} ${input.direction === "LONG" ? "롱" : "숏"} 체결 확인 · ${fill.quantity} @ ${fill.averagePrice} · 보호 주문 확인됨`,
      execution: {
        symbol,
        direction: input.direction,
        orderId: order.orderId,
        clientOrderId: order.clientOrderId ?? clientOrderId,
        status: fill.status,
        quantity: fill.quantity,
        averagePrice: fill.averagePrice,
        protection: "verified",
        protectionOrderIds: [protection.slOrderId, protection.tpOrderId].filter((id): id is number => typeof id === "number" && Number.isFinite(id)),
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Arena 수동 Live 진입에 실패했습니다.";
    appendAuditLog({ type: "live_execution_attempt", actor: "arenaManualLiveAdapter", message, mode: "LIVE", correlationId: input.requestId, symbol });
    setLiveExecutionStatus("LIVE_ERROR");
    return { ok: false, mode: "LIVE", serviceState: "live-error", message, blockedReasons: [message] };
  } finally {
    releaseExecutionLock();
  }
}

export async function executeLiveExit(symbol: string, requestedPositionSide?: "LONG" | "SHORT", requestId?: string): Promise<EngineResult & { execution?: {
  symbol: string;
  direction: "LONG" | "SHORT";
  positionSide: "LONG" | "SHORT" | "BOTH";
  orderId: number;
  clientOrderId: string;
  status: "FILLED" | "PARTIALLY_FILLED";
  executedQuantity: number;
  averagePrice: number;
  remainingQuantity: number;
} }> {
  const normalizedSymbol = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (normalizedSymbol !== symbol.toUpperCase() || !/^[A-Z0-9]{5,24}$/.test(normalizedSymbol)) {
    return { ok: false, mode: "LIVE", serviceState: "live-blocked", message: "유효하지 않은 Binance 심볼입니다.", blockedReasons: ["invalid symbol"] };
  }
  const closeGate = evaluateLiveSafetyGate({ mode: "LIVE", operatorLiveStartRequested: true, fatalOnly: true, closeOnly: true });
  if (!closeGate.passed) {
    return { ok: false, mode: "LIVE", serviceState: "live-blocked", message: closeGate.blockedReasons[0] ?? "LIVE 종료 권한 확인 실패", blockedReasons: closeGate.blockedReasons };
  }
  if (!acquireExecutionLock()) {
    return { ok: false, mode: "LIVE", serviceState: "live-blocked", message: "다른 LIVE 실행이 진행 중입니다.", blockedReasons: ["execution lock active"] };
  }

  setLiveExecutionStatus("LIVE_EXECUTING");
  const context = createLiveExecutionContext(undefined, { preflightPassed: true, riskPassed: true, closeOnly: true });
  if (!context) {
    releaseExecutionLock();
    setLiveExecutionStatus("LIVE_BLOCKED");
    return { ok: false, mode: "LIVE", serviceState: "live-blocked", message: "LIVE 종료 실행 컨텍스트를 확인할 수 없습니다.", blockedReasons: ["live execution context unavailable"] };
  }
  if (requestId) context.requestId = requestId;

  try {
    const [capability, positionMode, risk] = await Promise.all([
      getFuturesTradingCapabilityReadOnly(),
      getPositionModeReadOnly(),
      getPositionRisk(normalizedSymbol),
    ]);
    if (!capability.ok || !capability.data || capability.data.canTrade !== true) {
      throw new Error("인증된 Binance 계정이 주문 가능 상태가 아니어서 종료 주문을 보내지 않았습니다.");
    }
    if (!positionMode.ok || !positionMode.data || !risk.ok || !risk.data) {
      throw new Error("Binance 포지션 모드 또는 실제 포지션을 확인하지 못해 종료 주문을 보내지 않았습니다.");
    }
    if (positionMode.data.dualSidePosition !== capability.data.dualSidePosition) {
      throw new Error("Binance 포지션 모드 응답이 일치하지 않아 종료 주문을 보내지 않았습니다.");
    }

    const openPositions = risk.data.filter((item) => {
      const amount = Number(item.positionAmt);
      return item.symbol === normalizedSymbol && Number.isFinite(amount) && Math.abs(amount) > 0
        && (positionMode.data!.dualSidePosition ? item.positionSide === "LONG" || item.positionSide === "SHORT" : item.positionSide === "BOTH");
    });
    const position = requestedPositionSide
      ? openPositions.find((item) => item.positionSide === requestedPositionSide)
      : openPositions.length === 1 ? openPositions[0] : undefined;
    if (!position) {
      if (openPositions.length === 0) {
        setLiveExecutionStatus("LIVE_READY");
        return { ok: true, mode: "LIVE", serviceState: "live-ready", message: `${normalizedSymbol}에 종료할 실제 포지션이 없습니다.` };
      }
      throw new Error("동일 심볼의 포지션이 여러 개이므로 LONG/SHORT 대상을 명시해야 합니다.");
    }

    const positionAmount = Number(position.positionAmt);
    const positionSide = position.positionSide as "LONG" | "SHORT" | "BOTH";
    const direction = positionSide === "BOTH" ? positionAmount > 0 ? "LONG" : "SHORT" : positionSide;
    if ((positionSide === "LONG" && positionAmount <= 0) || (positionSide === "SHORT" && positionAmount >= 0)) {
      throw new Error("Binance 포지션 방향과 수량 부호가 일치하지 않아 종료 주문을 보내지 않았습니다.");
    }
    const quantity = Math.abs(positionAmount);
    if (!(quantity > 0) || !Number.isFinite(quantity)) throw new Error("Binance 포지션 잔량이 유효하지 않습니다.");
    const clientOrderId = `rxtclose${context.requestId.replace(/[^A-Za-z0-9_-]/g, "").slice(-23)}`;
    let order: Awaited<ReturnType<typeof placeMarketOrder>>;
    try {
      order = await placeMarketOrder({
        symbol: normalizedSymbol,
        side: direction === "LONG" ? "SELL" : "BUY",
        quantity,
        ...(positionSide === "BOTH" ? { positionSide: "BOTH" as const, reduceOnly: true } : { positionSide }),
        newClientOrderId: clientOrderId,
        newOrderRespType: "RESULT",
      }, context);
    } catch (placementError) {
      try {
        order = await queryOrder(normalizedSymbol, { origClientOrderId: clientOrderId }, context);
      } catch {
        throw new Error(`Binance 종료 주문 요청 결과가 불확실합니다. 같은 clientOrderId로 재주문하지 않았습니다. clientOrderId=${clientOrderId}`);
      }
    }
    let fill = confirmedOrderFill(order);
    if (!fill) {
      try {
        order = await queryOrder(normalizedSymbol, { origClientOrderId: clientOrderId }, context);
        fill = confirmedOrderFill(order);
      } catch {
        // Preserve uncertainty. Never submit a second market order.
      }
    }
    if (!fill) {
      throw new Error(`Binance 종료 주문의 체결을 확인할 수 없습니다. 재주문하지 않았습니다. clientOrderId=${clientOrderId}`);
    }
    if (fill.quantity > quantity + Math.max(1e-10, quantity * 1e-8)) {
      throw new Error("거래소 종료 체결량이 요청한 보유 수량보다 큽니다. 포지션 재조정이 필요합니다.");
    }

    const after = await getPositionRisk(normalizedSymbol);
    if (!after.ok || !after.data) throw new Error("종료 체결은 확인했지만 Binance 잔여 포지션을 재조회하지 못했습니다. 자동 재주문하지 않았습니다.");
    const remaining = after.data.find((item) => item.symbol === normalizedSymbol && item.positionSide === positionSide);
    const remainingAmount = remaining ? Number(remaining.positionAmt) : 0;
    if (!Number.isFinite(remainingAmount) || (remainingAmount !== 0 && Math.sign(remainingAmount) !== Math.sign(positionAmount))
      || Math.abs(remainingAmount) > Math.abs(positionAmount)) {
      throw new Error("종료 후 Binance 포지션 잔량이 시작 상태와 일치하지 않습니다. 추가 주문을 보내지 않았습니다.");
    }
    const remainingQuantity = Math.abs(remainingAmount);
    if (remainingQuantity === 0) {
      const managed = getServerTpSlState();
      const algoOrders = await getOpenAlgoOrders(normalizedSymbol);
      if (!algoOrders.ok || !algoOrders.data) throw new Error("포지션은 종료됐지만 보호 주문을 확인하지 못했습니다. 세션 종료 전 수동 확인이 필요합니다.");
      const trackedIds = new Set(managed.symbol === normalizedSymbol
        ? [managed.tpOrderId, managed.slOrderId].filter((id): id is number => typeof id === "number")
        : []);
      const managedPattern = /^rxt[A-Za-z0-9_-]{1,32}(?:sl|tp)$/;
      const protectionOrders = algoOrders.data.filter((item) => item.symbol === normalizedSymbol
        && item.positionSide === positionSide && item.closePosition && item.algoStatus === "NEW"
        && (trackedIds.has(item.algoId) || (managedPattern.test(item.clientAlgoId)
          && (item.orderType === "STOP_MARKET" || item.orderType === "TAKE_PROFIT_MARKET"))));
      for (const protection of protectionOrders) {
        await cancelAlgoOrder(trackedIds.has(protection.algoId)
          ? { algoId: protection.algoId }
          : { clientAlgoId: protection.clientAlgoId }, context);
      }
      const afterCancel = await getOpenAlgoOrders(normalizedSymbol);
      if (!afterCancel.ok || !afterCancel.data || afterCancel.data.some((item) => protectionOrders.some((cancelled) => cancelled.algoId === item.algoId))) {
        throw new Error("종료 후 Rextora 보호 주문이 남아 있거나 취소 결과를 확인할 수 없습니다. 세션 종료 전 수동 확인이 필요합니다.");
      }
      if (managed.symbol === normalizedSymbol) clearServerTpSlOrders();
    }

    const sync = await syncPositionsFromBinance();
    appendAuditLog({
      type: "live_execution_attempt",
      actor: "liveExecutionEngine",
      message: remainingQuantity === 0 ? "LIVE position close confirmed" : "LIVE position partially closed",
      mode: "LIVE",
      correlationId: context.requestId,
      symbol: normalizedSymbol,
      details: {
        orderId: order.orderId,
        clientOrderId: order.clientOrderId ?? clientOrderId,
        orderStatus: fill.status,
        executedQuantity: fill.quantity,
        averagePrice: fill.averagePrice,
        remainingQuantity,
        positionSide,
        synced: sync.ok,
      },
    });
    if (!sync.ok) throw new Error("Binance 종료 후 잔액·포지션 동기화가 완료되지 않았습니다.");
    setLiveExecutionStatus("LIVE_READY");
    return {
      ok: remainingQuantity === 0,
      mode: "LIVE",
      serviceState: remainingQuantity === 0 ? "live-ready" : "live-error",
      message: remainingQuantity === 0
        ? `${normalizedSymbol} ${direction} 포지션 종료 확인 · 체결 ${fill.quantity} @ ${fill.averagePrice}`
        : `${normalizedSymbol} 부분 종료 확인 · 잔량 ${remainingQuantity} · 추가 주문은 제출하지 않았습니다.`,
      execution: {
        symbol: normalizedSymbol,
        direction,
        positionSide,
        orderId: order.orderId,
        clientOrderId: order.clientOrderId ?? clientOrderId,
        status: fill.status,
        executedQuantity: fill.quantity,
        averagePrice: fill.averagePrice,
        remainingQuantity,
      },
      ...(remainingQuantity === 0 ? {} : { blockedReasons: ["position remains after confirmed partial fill"] }),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "LIVE exit failed";
    appendAuditLog({ type: "live_execution_attempt", actor: "liveExecutionEngine", message, mode: "LIVE", correlationId: context.requestId, symbol: normalizedSymbol });
    setLiveExecutionStatus("LIVE_ERROR");
    return { ok: false, mode: "LIVE", serviceState: "live-error", message, blockedReasons: [message] };
  } finally {
    releaseExecutionLock();
  }
}

export async function executeLiveEmergencyStop(): Promise<EngineResult> {
  setLiveExecutionStatus("LIVE_EMERGENCY_STOPPED");
  markEmergencyStop("LIVE emergency stop");
  return { ok: true, mode: "LIVE", serviceState: "live-blocked", message: "LIVE emergency stop engaged" };
}
