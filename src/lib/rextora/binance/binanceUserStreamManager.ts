import { getConfig } from "../config";
import { hasBinanceCredentials } from "../env";
import { setUserStreamStatus, touchUserStreamEvent } from "../accountStateStore";
import { appendAuditLog } from "../storage/auditStore";
import { syncOpenOrders } from "../orderSyncService";
import { syncPositionsFromBinance } from "../positionSyncService";
import { requireArenaLiveSessionReconciliation } from "../scalpArena/liveSessionStore";
import {
  buildUserStreamUrl,
  closeUserDataListenKey,
  createUserDataListenKey,
  getActiveListenKey,
  keepAliveUserDataListenKey
} from "./binanceUserStreamService";

export type UserStreamStatus = {
  connected: boolean;
  listenKey: string | null;
  lastEventAt: string | null;
  lastError: string | null;
  reconnectCount: number;
  fallbackPolling: boolean;
};

let status: UserStreamStatus = {
  connected: false,
  listenKey: null,
  lastEventAt: null,
  lastError: null,
  reconnectCount: 0,
  fallbackPolling: false
};

let keepAliveTimer: ReturnType<typeof setInterval> | null = null;
let pollingTimer: ReturnType<typeof setInterval> | null = null;
let ws: WebSocket | null = null;
let accountSyncTimer: ReturnType<typeof setTimeout> | null = null;

function clearTimers(): void {
  if (keepAliveTimer) clearInterval(keepAliveTimer);
  if (pollingTimer) clearInterval(pollingTimer);
  if (accountSyncTimer) clearTimeout(accountSyncTimer);
  keepAliveTimer = null;
  pollingTimer = null;
  accountSyncTimer = null;
}

export function handleAccountUpdate(): void {
  touchUserStreamEvent();
  requireArenaLiveSessionReconciliation("Binance 계정 변경 이벤트가 수신되었습니다. REST 포지션·주문·보호 상태 대조 전까지 신규 노출을 일시 차단합니다.");
  // ACCOUNT_UPDATE does not carry the complete fields required for a current
  // position snapshot; its cross-wallet balance is not available order balance.
  // Debounce an authoritative signed GET rather than writing placeholder 0/1s.
  if (accountSyncTimer) clearTimeout(accountSyncTimer);
  accountSyncTimer = setTimeout(() => {
    accountSyncTimer = null;
    void syncPositionsFromBinance().then((result) => {
      if (!result.ok) status.lastError = result.message;
    });
  }, 250);
}

function handleOrderUpdate(event: Record<string, unknown>): void {
  touchUserStreamEvent();
  void syncOpenOrders(String(event.s ?? "")).then((result) => {
    if (!result.ok) status.lastError = result.message;
  });
}

function startKeepAlive(): void {
  if (keepAliveTimer) clearInterval(keepAliveTimer);
  keepAliveTimer = setInterval(() => {
    void keepAliveUserDataListenKey().catch((error) => {
      status.lastError = error instanceof Error ? error.message : "keepalive failed";
    });
  }, 30 * 60 * 1000);
}

function startPollingFallback(): void {
  status.fallbackPolling = true;
  if (pollingTimer) clearInterval(pollingTimer);
  pollingTimer = setInterval(() => {
    void syncOpenOrders().then((result) => {
      if (!result.ok) status.lastError = result.message;
    });
  }, 15_000);
}

export function getUserStreamStatus(): UserStreamStatus {
  return { ...status, listenKey: getActiveListenKey() };
}

export async function startUserDataStream(): Promise<UserStreamStatus> {
  if (!hasBinanceCredentials()) {
    status = { ...status, connected: false, lastError: "credentials missing" };
    return getUserStreamStatus();
  }

  try {
    const { listenKey } = await createUserDataListenKey();
    status.listenKey = listenKey;
    const config = getConfig();
    const url = buildUserStreamUrl(listenKey, config.binance.testnet);

    if (typeof WebSocket !== "undefined") {
      ws?.close();
      ws = new WebSocket(url);
      ws.onopen = () => {
        status.connected = true;
        status.lastError = null;
        setUserStreamStatus(true);
        requireArenaLiveSessionReconciliation("Binance 사용자 스트림이 연결 또는 재연결되었습니다. 최신 REST 계정 상태 대조 후 새 노출을 다시 승인해야 합니다.");
        startKeepAlive();
      };
      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(String(event.data)) as { e?: string; a?: Record<string, unknown>; o?: Record<string, unknown> };
          if (data.e === "ACCOUNT_UPDATE" && data.a) handleAccountUpdate();
          if (data.e === "ORDER_TRADE_UPDATE" && data.o) handleOrderUpdate(data.o as Record<string, unknown>);
        } catch {
          status.lastError = "invalid user stream payload";
        }
      };
      ws.onerror = () => {
        status.connected = false;
        status.lastError = "websocket error";
        setUserStreamStatus(false);
        requireArenaLiveSessionReconciliation("Binance 사용자 스트림 연결이 끊겼습니다. 실제 계정 상태를 대조하기 전까지 신규 노출을 차단합니다.");
        startPollingFallback();
      };
      ws.onclose = () => {
        status.connected = false;
        setUserStreamStatus(false);
        status.reconnectCount += 1;
        requireArenaLiveSessionReconciliation("Binance 사용자 스트림이 종료되었습니다. 실제 계정 상태를 대조하기 전까지 신규 노출을 차단합니다.");
        startPollingFallback();
      };
    } else {
      startPollingFallback();
    }

    return getUserStreamStatus();
  } catch (error) {
    status.lastError = error instanceof Error ? error.message : "user stream start failed";
    requireArenaLiveSessionReconciliation("Binance 사용자 스트림을 시작하지 못했습니다. REST 계정 대조를 완료하기 전까지 신규 노출을 차단합니다.");
    appendAuditLog({
      type: "binance_error",
      actor: "userStream",
      message: status.lastError,
      mode: "LIVE",
      correlationId: `uds-${Date.now()}`
    });
    startPollingFallback();
    return getUserStreamStatus();
  }
}

export async function stopUserDataStream(): Promise<void> {
  clearTimers();
  ws?.close();
  ws = null;
  await closeUserDataListenKey().catch(() => undefined);
  status.connected = false;
  status.fallbackPolling = false;
  setUserStreamStatus(false);
}
