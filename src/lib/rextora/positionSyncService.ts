import {
  getFuturesAccountBalanceReadOnly,
  getFuturesAccountInfoReadOnly,
  getExchangeInfo,
  getOpenOrders,
  getPositionRisk,
  getServerTime
} from "./binance/binanceReadOnlyService";
import type { BinanceOrderResponse } from "./binance/binanceTypes";
import { hasBinanceCredentials } from "./env";
import { updateAccountFromBinance } from "./accountStateStore";
import { appendAuditLog } from "./storage/auditStore";

let lastSyncAt: string | null = null;
let lastError: string | null = null;

export async function syncPositionsFromBinance(): Promise<{ ok: boolean; message: string; count: number }> {
  if (!hasBinanceCredentials()) {
    lastError = "인증 정보가 없어 실제 Binance 포지션을 동기화할 수 없습니다.";
    return { ok: false, message: lastError, count: 0 };
  }

  try {
    const [balance, positions] = await Promise.all([
      getFuturesAccountBalanceReadOnly(),
      getPositionRisk()
    ]);

    if (!balance.ok || !balance.data || !positions.ok || !positions.data) {
      throw new Error("Binance 잔액 또는 포지션을 확인할 수 없어 동기화를 완료하지 않았습니다.");
    }

    const usdt = balance.data?.find((b) => b.asset === "USDT");
    if (!usdt || !Number.isFinite(Number(usdt.balance)) || !Number.isFinite(Number(usdt.availableBalance))) {
      throw new Error("Binance USDT 잔액 필드가 없어 계좌 동기화를 완료하지 않았습니다.");
    }
    updateAccountFromBinance({
      balanceUsdt: Number(usdt.balance),
      availableBalanceUsdt: Number(usdt.availableBalance),
      positions: positions.data,
      source: "polling"
    });
    lastSyncAt = new Date().toISOString();
    lastError = null;
    const active = positions.data.filter((p) => Math.abs(Number(p.positionAmt)) > 0).length;
    return { ok: true, message: "position sync ok", count: active };
  } catch (error) {
    lastError = error instanceof Error ? error.message : "position sync failed";
    appendAuditLog({
      type: "binance_error",
      actor: "positionSyncService",
      message: lastError,
      mode: "LIVE",
      correlationId: `pos-sync-${Date.now()}`
    });
    return { ok: false, message: lastError, count: 0 };
  }
}

export function getPositionSyncStatus() {
  return { lastSyncAt, lastError };
}

export async function verifyBinanceReadiness(): Promise<{
  serverTimeOk: boolean;
  exchangeInfoOk: boolean;
  balanceOk: boolean;
  accountOk: boolean;
  message: string;
}> {
  const [serverTime, exchangeInfo, balance, account] = await Promise.all([
    getServerTime(),
    getExchangeInfo(),
    getFuturesAccountBalanceReadOnly(),
    getFuturesAccountInfoReadOnly()
  ]);

  const serverTimeOk = serverTime.ok;
  const exchangeInfoOk = exchangeInfo.ok;
  const credentialsAvailable = hasBinanceCredentials();
  const balanceOk = credentialsAvailable && balance.ok;
  const accountOk = credentialsAvailable && account.ok;

  return {
    serverTimeOk,
    exchangeInfoOk,
    balanceOk,
    accountOk,
    message: serverTimeOk && exchangeInfoOk && balanceOk && accountOk ? "Binance read readiness OK" : "Binance readiness incomplete"
  };
}

export async function getOpenOrdersFromBinance(symbol?: string): Promise<BinanceOrderResponse[]> {
  const result = await getOpenOrders(symbol);
  if (!result.ok || !result.data) throw new Error(result.message);
  return result.data;
}
