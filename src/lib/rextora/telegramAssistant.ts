import { getTelegramStatus, sendTestMessage, sendTelegramMessage } from "./telegramService";
import { telegramAlertSettingsSeed } from "./seedData";
import { readJsonStore, writeJsonStore } from "./storage/jsonStore";
import {
  buildCandidateDetectedMessage,
  buildEmergencyStopMessage,
  buildRiskBlockMessage
} from "./telegram/telegramMessages";
import { recordBlockedTelegramEvent } from "./telegramNotifier";
import { getRuntimeState } from "./runtimeState";
import type { AlertItem, TelegramAlertSettings, TradingMode } from "./types";

const ALERTS_FILE = "alerts.json";
const RISK_ALERT_STATE_FILE = "telegram-risk-alert-state.json";

type RiskAlertTransitionState = {
  blocked: boolean;
  fingerprint: string | null;
  updatedAt: string;
};

function getRiskAlertTransitionState(): RiskAlertTransitionState {
  return readJsonStore<RiskAlertTransitionState>(RISK_ALERT_STATE_FILE, {
    blocked: false,
    fingerprint: null,
    updatedAt: new Date(0).toISOString()
  });
}

export function markRiskAlertStateNormal(): void {
  const current = getRiskAlertTransitionState();
  if (!current.blocked && current.fingerprint === null) return;
  writeJsonStore<RiskAlertTransitionState>(RISK_ALERT_STATE_FILE, {
    blocked: false,
    fingerprint: null,
    updatedAt: new Date().toISOString()
  });
}

export function getAssistantStatus() {
  return getTelegramStatus();
}

export async function sendAssistantTestMessage() {
  return sendTestMessage();
}

export function getAlertSettings(): TelegramAlertSettings {
  return readJsonStore("telegram-settings.json", telegramAlertSettingsSeed);
}

export function saveAlertSettings(settings: TelegramAlertSettings): TelegramAlertSettings {
  return writeJsonStore("telegram-settings.json", settings);
}

export function getRecentAlerts(): AlertItem[] {
  // A missing runtime file means no recorded activity, not permission to show
  // seeded/mock rows as if they were delivered customer alerts.
  return readJsonStore<AlertItem[]>(ALERTS_FILE, []);
}

function appendAlert(item: AlertItem): void {
  writeJsonStore(ALERTS_FILE, [item, ...getRecentAlerts()].slice(0, 100));
}

export async function notifyCandidate(symbol: string, direction: string, score: number): Promise<void> {
  // Candidate events are recorded in the in-app alert list only; Telegram is never sent.
  recordBlockedTelegramEvent("candidate_detected");
  const text = buildCandidateDetectedMessage({
    symbol,
    direction,
    score,
    mode: getRuntimeState().mode ?? "PAPER"
  });
  appendAlert({ id: `alert-${Date.now()}`, time: new Date().toLocaleString("ko-KR"), symbol, content: text, riskLevel: "낮음", status: "mock", serviceState: "mock" });
}

export async function sendRiskAlertIfNeeded(message: string, fingerprint = message): Promise<void> {
  const current = getRiskAlertTransitionState();
  if (current.blocked && current.fingerprint === fingerprint) return;

  // Persist the transition before network I/O so a retry/restart cannot spam
  // the same risk state. A materially different fingerprint remains alertable.
  writeJsonStore<RiskAlertTransitionState>(RISK_ALERT_STATE_FILE, {
    blocked: true,
    fingerprint,
    updatedAt: new Date().toISOString()
  });
  const text = buildRiskBlockMessage(message);
  const result = await sendTelegramMessage(text);
  appendAlert({
    id: `risk-${Date.now()}`,
    time: new Date().toLocaleString("ko-KR"),
    symbol: "SYSTEM",
    content: text,
    riskLevel: "위험",
    status: result.ok ? "전송됨" : result.serviceState === "isolated-blocked" ? "실패" : "mock",
    serviceState: result.serviceState === "isolated-blocked" ? "live-blocked" : result.serviceState,
  });
}

export async function notifyEmergency(mode: TradingMode = getRuntimeState().mode ?? "PAPER"): Promise<void> {
  const text = buildEmergencyStopMessage(mode === "LIVE" ? "LIVE" : "PAPER");
  await sendTelegramMessage(text);
}
