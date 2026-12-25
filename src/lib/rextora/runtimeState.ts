import { getConfig } from "./config";
import { registerRuntimeObservationReader } from "./runtimeObservability";
import type { BotRunState, TradingMode } from "./types";
import type { MarketDataSource } from "./marketDataStore";

export interface RuntimeState {
  running: boolean;
  mode: TradingMode;
  state: BotRunState | "대기" | "감시 중" | "거래 차단";
  lastHeartbeat: string;
  lastScanAt?: string;
  lastScanStartedAt?: string;
  lastScanFinishedAt?: string;
  lastScanDurationMs?: number;
  scanInProgress: boolean;
  scanCount: number;
  marketSnapshotAgeMs?: number;
  candidateSnapshotAgeMs?: number;
  dataSource?: MarketDataSource;
  lastError?: string;
  paperScanBlock?: {
    sessionId: string;
    code: string;
    message: string;
  };
  emergencyStopped: boolean;
}

type RuntimeGlobal = typeof globalThis & {
  __rextoraRuntimeState?: RuntimeState;
};

// Next emits instrumentation and route handlers as separate server bundles.
// Keep their read/write model shared within the server process.
const runtimeGlobal = globalThis as RuntimeGlobal;

function initialRuntimeState(): RuntimeState {
  return {
    running: false,
    mode: getConfig().mode.bootMode,
    state: "대기",
    lastHeartbeat: new Date().toISOString(),
    scanCount: 0,
    scanInProgress: false,
    emergencyStopped: false,
  };
}

function readRuntimeState(): RuntimeState {
  runtimeGlobal.__rextoraRuntimeState ??= initialRuntimeState();
  return runtimeGlobal.__rextoraRuntimeState;
}

/** Observe the already existing process state without initializing it. */
export function peekRuntimeState(): Readonly<RuntimeState> | null {
  return runtimeGlobal.__rextoraRuntimeState ?? null;
}

registerRuntimeObservationReader("runtime-state", () => {
  const state = peekRuntimeState();
  return {
    initialized: state !== null,
    running: state?.running ?? null,
    scanInProgress: state?.scanInProgress ?? null,
    emergencyStopped: state?.emergencyStopped ?? null,
    lastHeartbeatAt: state?.lastHeartbeat ?? null,
  };
}, { instanceKey: Symbol.for("rextora.owner.runtime-state.global") });

export function getRuntimeState(): RuntimeState {
  return readRuntimeState();
}

export function setRuntimeState(partial: Partial<RuntimeState>): RuntimeState {
  const runtime = {
    ...readRuntimeState(),
    ...partial,
    lastHeartbeat: new Date().toISOString(),
  };
  runtimeGlobal.__rextoraRuntimeState = runtime;
  return runtime;
}

export function markScanStarted(): RuntimeState {
  const now = new Date().toISOString();
  const runtime = {
    ...readRuntimeState(),
    scanInProgress: true,
    lastScanStartedAt: now,
    lastHeartbeat: now,
  };
  runtimeGlobal.__rextoraRuntimeState = runtime;
  return runtime;
}

export function markScanComplete(meta?: {
  durationMs?: number;
  marketSnapshotAgeMs?: number;
  candidateSnapshotAgeMs?: number;
  dataSource?: MarketDataSource;
}): RuntimeState {
  const runtime = readRuntimeState();
  const now = new Date().toISOString();
  const next = {
    ...runtime,
    scanCount: runtime.scanCount + 1,
    lastScanAt: now,
    lastScanFinishedAt: now,
    lastScanDurationMs: meta?.durationMs,
    marketSnapshotAgeMs: meta?.marketSnapshotAgeMs,
    candidateSnapshotAgeMs: meta?.candidateSnapshotAgeMs,
    dataSource: meta?.dataSource,
    scanInProgress: false,
    lastHeartbeat: now,
  };
  runtimeGlobal.__rextoraRuntimeState = next;
  return next;
}

export function markEmergencyStop(reason?: string): RuntimeState {
  const runtime = {
    ...readRuntimeState(),
    running: false,
    state: "거래 차단" as const,
    emergencyStopped: true,
    scanInProgress: false,
    lastError: reason,
    paperScanBlock: undefined,
    lastHeartbeat: new Date().toISOString(),
  };
  runtimeGlobal.__rextoraRuntimeState = runtime;
  return runtime;
}

export function clearEmergencyStop(): RuntimeState {
  const runtime = {
    ...readRuntimeState(),
    emergencyStopped: false,
    lastError: undefined,
    paperScanBlock: undefined,
  };
  runtimeGlobal.__rextoraRuntimeState = runtime;
  return runtime;
}
