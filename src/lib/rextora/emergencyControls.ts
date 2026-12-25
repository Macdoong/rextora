import { appendEmergencyAction } from "./localStore";
import { emergencyStopPaper } from "./paperExecutionEngine";
import { createEmergencyLiveContext, setLiveExecutionStatus } from "./serverTpSlManager";
import { cancelAllFuturesOrders } from "./binance/binanceTradeService";
import { getAccountState } from "./accountStateStore";
import { clearServerTpSlOrders } from "./tpSlPlacement";
import { notifyEmergency, notifyCloseAllPositions, notifyCancelAllOrders } from "./telegramOperation";
import { appendAuditLog } from "./storage/auditStore";
import { isExternalSideEffectBlocked } from "./storage/externalSideEffectGuard";
import { getConfig } from "./config";
import { stopBotRuntime } from "./botRuntime";
import type { EngineResult, TradingMode } from "./types";

let emergencyActive = false;

export function isEmergencyActive(): boolean {
  return emergencyActive;
}

function logEmergency(label: string, mode: TradingMode, message: string, result: "logged" | "blocked" | "simulated") {
  appendEmergencyAction({
    id: `${label}-${Date.now()}`,
    time: new Date().toISOString(),
    label,
    severity: "danger",
    requiresConfirmation: true,
    mode,
    result,
    message,
    serviceState: result === "blocked" && mode === "LIVE" ? "live-blocked" : mode === "LIVE" ? "live-ready" : "paper"
  });
  appendAuditLog({
    type: "emergency_action",
    actor: "emergencyControls",
    message,
    mode,
    correlationId: `emergency-${Date.now()}`
  });
}

function getLiveEmergencyBlockReasons(): string[] {
  const reasons: string[] = [];
  if (!getConfig().live.approved) {
    reasons.push("서버 실전 거래 승인(REXTORA_LIVE_APPROVED)이 꺼져 있습니다.");
  }
  if (isExternalSideEffectBlocked("exchange_api")) {
    reasons.push("외부 거래소 요청 차단 정책이 활성화되어 있습니다.");
  }
  return reasons;
}

export async function emergencyStopLive(mode: TradingMode = "PAPER"): Promise<EngineResult> {
  emergencyActive = true;
  setLiveExecutionStatus("LIVE_EMERGENCY_STOPPED");
  await stopBotRuntime();

  if (mode === "PAPER") {
    const result = await emergencyStopPaper();
    logEmergency("긴급 전체 중단", mode, result.message, "simulated");
    await notifyEmergency("PAPER");
    return result;
  }

  const blockReasons = getLiveEmergencyBlockReasons();
  if (blockReasons.length > 0) {
    const message = blockReasons[0] ?? "LIVE emergency action is blocked";
    logEmergency("LIVE 긴급 전체 중단 차단", mode, message, "blocked");
    return { ok: false, mode: "LIVE", serviceState: "live-blocked", message, blockedReasons: blockReasons };
  }

  const context = createEmergencyLiveContext();
  const account = getAccountState();
  for (const position of account.positions) {
    await cancelAllFuturesOrders(position.symbol, context).catch(() => undefined);
  }
  clearServerTpSlOrders();
  logEmergency("LIVE 긴급 전체 중단", mode, "LIVE emergency stop executed", "logged");
  await notifyEmergency("LIVE");
  return { ok: true, mode: "LIVE", serviceState: "live-ready", message: "LIVE emergency stop executed" };
}

export async function closeAllLivePositions(mode: TradingMode = "PAPER"): Promise<EngineResult> {
  if (mode === "PAPER") {
    const message = "PAPER close-all simulated";
    logEmergency("전체 포지션 청산", mode, message, "simulated");
    await notifyCloseAllPositions(mode);
    return { ok: true, mode, serviceState: "paper", message };
  }
  const blockReasons = getLiveEmergencyBlockReasons();
  if (blockReasons.length > 0) {
    const message = blockReasons[0] ?? "LIVE close-all is blocked";
    logEmergency("LIVE 전체 포지션 청산 차단", mode, message, "blocked");
    return { ok: false, mode: "LIVE", serviceState: "live-blocked", message, blockedReasons: blockReasons };
  }
  const context = createEmergencyLiveContext();
  const account = getAccountState();
  for (const position of account.positions) {
    await cancelAllFuturesOrders(position.symbol, context).catch(() => undefined);
  }
  const message = "LIVE close-all executed";
  logEmergency("LIVE 전체 포지션 청산", mode, message, "logged");
  await notifyCloseAllPositions("LIVE");
  return { ok: true, mode: "LIVE", serviceState: "live-ready", message };
}

export async function cancelAllLiveOrders(mode: TradingMode = "PAPER"): Promise<EngineResult> {
  if (mode === "PAPER") {
    const message = "PAPER cancel-all simulated";
    logEmergency("전체 주문 취소", mode, message, "simulated");
    await notifyCancelAllOrders(mode);
    return { ok: true, mode, serviceState: "paper", message };
  }
  const blockReasons = getLiveEmergencyBlockReasons();
  if (blockReasons.length > 0) {
    const message = blockReasons[0] ?? "LIVE cancel-all is blocked";
    logEmergency("LIVE 전체 주문 취소 차단", mode, message, "blocked");
    return { ok: false, mode: "LIVE", serviceState: "live-blocked", message, blockedReasons: blockReasons };
  }
  const context = createEmergencyLiveContext();
  const account = getAccountState();
  for (const position of account.positions) {
    await cancelAllFuturesOrders(position.symbol, context).catch(() => undefined);
  }
  clearServerTpSlOrders();
  const message = "LIVE cancel-all executed";
  logEmergency("LIVE 전체 주문 취소", mode, message, "logged");
  await notifyCancelAllOrders("LIVE");
  return { ok: true, mode: "LIVE", serviceState: "live-ready", message };
}
