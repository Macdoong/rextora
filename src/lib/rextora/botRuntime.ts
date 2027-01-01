import { notifyBotStarted, notifyBotStopped } from "./telegramOperation";
import { appendAuditLog } from "./storage/auditStore";
import { runBinanceDiagnostics } from "./binance/binanceDiagnosticsService";
import { cacheDiagnosticsReport } from "./systemStatusSyncService";
import { initializeServerTpSlManagerReadiness } from "./serverTpSlReadiness";
import { evaluateLiveSafetyGate } from "./liveSafetyGate";
import { preflightLiveExecution } from "./liveExecutionEngine";
import {
  dispatchLiveExecution,
  liveExecutionDispatchRoute,
  resolveLiveExecutionTarget,
} from "./live/liveExecutionTarget";
import { runEventSequenceLiveEntries } from "./live/liveEventSequenceLiveScan";
import { getRextoraSettings } from "./settings/settingsService";
import { getConfig } from "./config";
import { refreshMarketData, getMarketSnapshotAgeMs, getMarketDataSource } from "./marketDataStore";
import { invalidateCandidateCache, getCandidateSnapshotAgeMs } from "./aiRanker";
import {
  getEffectiveRiskState,
  resetPaperRiskStateForNewSession,
  resolveRiskStateFromStatus
} from "./riskStateStore";
import { isRiskLimitBreached } from "./safety";
import { getRiskBreachKeys } from "./riskRules";
import {
  emergencyStopPaper,
  getPaperBotStatus,
  startPaperBot,
  stopPaperBot
} from "./paperExecutionEngine";
import { runSafePaperScanLoop } from "./execution/safePaperLoop";
import { projectPaperScanOutcome } from "./execution/paperScanOutcome";
import { getPaperActiveStrategy } from "./strategy/strategyStore";
import { resolvePaperExecutionStrategy } from "./execution/paperStrategyResolver";
import { markRiskAlertStateNormal, sendRiskAlertIfNeeded } from "./telegramAssistant";
import { logSystemEvent } from "./learningLogger";
import {
  cancelAllScheduledTasks,
  PAPER_SCAN_TASK_ID,
  scheduleInterval,
} from "./scheduler";
import {
  clearEmergencyStop,
  getRuntimeState,
  markEmergencyStop,
  markScanComplete,
  markScanStarted,
  setRuntimeState
} from "./runtimeState";
import { isEmergencyActive } from "./emergencyControls";
import { getExecutablePaperSession } from "./paper/paperSessionStore";
import { reserveLiveStartMutation } from "./live/liveStartMutationGuard";
import type { EngineResult, TradingMode } from "./types";
import { registerRuntimeObservationReader, RUNTIME_HEARTBEAT_INTERVAL_MS } from "./runtimeObservability";
import { admitAndTrackExecution, checkNewExecutionAdmission } from "./runtimeMaintenanceGate";
import { claimBusinessExecutionIdentity } from "./runtimeBusinessDedup";

export { PAPER_SCAN_TASK_ID };
const SCAN_TASK_ID = PAPER_SCAN_TASK_ID;
const HEARTBEAT_TASK_ID = "rextora-heartbeat";

type BotRuntimeState = {
  scanLock: boolean;
  liveEntryInProgress: boolean;
  paperRuntimeEpoch: number;
};
type BotRuntimeGlobal = typeof globalThis & {
  __rextoraBotRuntimeState?: BotRuntimeState;
};

const botRuntimeGlobal = globalThis as BotRuntimeGlobal;
const botRuntimeState = (botRuntimeGlobal.__rextoraBotRuntimeState ??= {
  scanLock: false,
  liveEntryInProgress: false,
  paperRuntimeEpoch: 0,
});

registerRuntimeObservationReader("bot-runtime", () => ({
  scanLocked: botRuntimeGlobal.__rextoraBotRuntimeState?.scanLock ?? false,
  liveEntryInProgress: botRuntimeGlobal.__rextoraBotRuntimeState?.liveEntryInProgress ?? false,
}), { instanceKey: Symbol.for("rextora.owner.bot-runtime.global") });

async function runSafeLiveEntries(_maxEntries = 1): Promise<number> {
  return 0;
}

async function runExecutionScanLoop(mode: TradingMode): Promise<void> {
  const state = getRuntimeState();
  if (!state.running || state.emergencyStopped || botRuntimeState.scanLock || state.scanInProgress || state.mode !== mode) return;
  if (mode === "LIVE" && (isEmergencyActive() || botRuntimeState.liveEntryInProgress)) return;

  const scanPaperEpoch = botRuntimeState.paperRuntimeEpoch;
  const scanPaperSessionId = mode === "PAPER"
    ? getExecutablePaperSession()?.id ?? null
    : null;
  const isPaperExecutionCurrent = () => {
    if (mode !== "PAPER" || !scanPaperSessionId) return false;
    const current = getRuntimeState();
    if (
      botRuntimeState.paperRuntimeEpoch !== scanPaperEpoch ||
      !current.running ||
      current.emergencyStopped ||
      current.mode !== "PAPER"
    ) return false;
    try {
      return getExecutablePaperSession()?.id === scanPaperSessionId;
    } catch {
      return false;
    }
  };
  if (mode === "PAPER" && !isPaperExecutionCurrent()) return;

  botRuntimeState.scanLock = true;
  markScanStarted();
  const started = Date.now();

  try {
    await refreshMarketData({ force: true });
    // A Paper session can be stopped while market data is loading. Do not let
    // an obsolete scan fall back to a registry-selected strategy afterward.
    if (mode === "PAPER" && !isPaperExecutionCurrent()) return;
    invalidateCandidateCache();
    const paperStrategy = getPaperActiveStrategy();
    const strategyMeta = paperStrategy
      ? {
          name: paperStrategy.name,
          paramsHash: paperStrategy.paramsHash,
          sourceStatus: paperStrategy.sourceStatus ?? "user_created",
        }
      : { name: "none", paramsHash: "", sourceStatus: "none" };

    if (mode === "PAPER") {
      const risk = getEffectiveRiskState(mode);
      if (isRiskLimitBreached(risk)) {
        const breachFingerprint = getRiskBreachKeys(risk).sort().join("|");
        await sendRiskAlertIfNeeded("리스크 한도 위반으로 자동 중단", breachFingerprint);
        await emergencyStopPaper();
        markEmergencyStop("리스크 한도 위반");
        try {
          const { getCurrentPaperSession, haltPaperSessionForRisk } = await import(
            "./paper/paperSessionStore"
          );
          const current = getCurrentPaperSession();
          if (current?.status === "active") {
            const halted = haltPaperSessionForRisk(current.id, "리스크 한도 위반");
            const { recordPersistedPaperRiskHalt } = await import(
              "./paper/paperOperatorActivityRecovery"
            );
            recordPersistedPaperRiskHalt(halted);
          }
        } catch {
          // Session halt is best-effort after executor stop; never resume.
        }
        return;
      }
      markRiskAlertStateNormal();
      void resolveRiskStateFromStatus(risk);

      const scan = await runSafePaperScanLoop({
        maxSymbols: 40,
        maxNewEntries: 2,
        isExecutionCurrent: isPaperExecutionCurrent,
      });
      if (scanPaperSessionId && !scan.blocked && isPaperExecutionCurrent()) {
        try {
          const { synchronizePaperMonitoringAlert } = await import(
            "./paper/paperMonitoringAlertRuntime"
          );
          synchronizePaperMonitoringAlert(scanPaperSessionId);
        } catch {
          // Monitoring history is advisory and must never change Paper execution.
          logSystemEvent({
            eventType: "오류",
            message: "모의매매 검토 신호 기록을 저장하지 못했습니다.",
            mode: "PAPER",
          });
        }
      }
      const previousRuntime = getRuntimeState();
      const scanOutcome = projectPaperScanOutcome({
        scan,
        sessionId: scanPaperSessionId,
        strategy: strategyMeta,
        runtimeState: previousRuntime.state,
        runtimePaperScanBlock: previousRuntime.paperScanBlock,
      });
      if (scanOutcome.runtimeState) setRuntimeState(scanOutcome.runtimeState);
      if (scanOutcome.audit) {
        appendAuditLog({
          ...scanOutcome.audit,
          actor: "botRuntime",
          mode: "PAPER",
          correlationId: `${scanOutcome.audit.type === "candidate_block" ? "paper-scan-block" : "safe-paper"}-${Date.now()}`,
        });
      }
    } else {
      const report = await runBinanceDiagnostics().catch(() => null);
      if (report) cacheDiagnosticsReport(report);
      if (report) {
        await initializeServerTpSlManagerReadiness({ exchangeInfoValidated: true }).catch(() => undefined);
      }

      const liveTarget = resolveLiveExecutionTarget();
      const entered = await dispatchLiveExecution(liveTarget, {
        runSafe: () => runSafeLiveEntries(1),
        runEventSequence: async () => {
          if (!liveTarget.ok) return 0;
          botRuntimeState.liveEntryInProgress = true;
          try {
            const result = await runEventSequenceLiveEntries({
              strategyId: liveTarget.strategyId,
              maxEntries: 1,
            });
            return result.entered;
          } finally {
            botRuntimeState.liveEntryInProgress = false;
          }
        },
        failClosed: async (reason) => {
          appendAuditLog({
            type: "candidate_block",
            actor: "botRuntime",
            message: reason.message,
            mode: "LIVE",
            correlationId: `live-target-${Date.now()}`,
            details: { code: reason.code, fallbackToSafe: false },
          });
          return 0;
        },
      });
      appendAuditLog({
        type: "candidate_selected",
        actor: "botRuntime",
        message: `live scan entries=${entered}`,
        mode: "LIVE",
        correlationId: `live-scan-${Date.now()}`,
        details: {
          entered,
          strategyId: liveTarget.ok ? liveTarget.strategyId : null,
          executionKind: liveTarget.ok ? liveTarget.executionKind : null,
          paramsHash: liveTarget.ok ? liveTarget.paramsHash : null,
        }
      });
    }

    markScanComplete({
      durationMs: Date.now() - started,
      marketSnapshotAgeMs: getMarketSnapshotAgeMs(),
      candidateSnapshotAgeMs: getCandidateSnapshotAgeMs(),
      dataSource: getMarketDataSource()
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "scan error";
    logSystemEvent({
      eventType: "오류",
      message: `자동매매 스캔 오류: ${message}`,
      mode: mode === "LIVE" ? "LIVE" : "PAPER"
    });
    setRuntimeState({
      lastError: message,
      state: "오류",
      scanInProgress: false
    });
  } finally {
    botRuntimeState.scanLock = false;
  }
}

async function runPaperScanLoop(): Promise<void> {
  await runExecutionScanLoop("PAPER");
}

async function runLiveScanLoop(): Promise<void> {
  await runExecutionScanLoop("LIVE");
}

function startHeartbeat(): void {
  scheduleInterval(HEARTBEAT_TASK_ID, RUNTIME_HEARTBEAT_INTERVAL_MS, () => {
    if (getRuntimeState().running) {
      setRuntimeState({ lastHeartbeat: new Date().toISOString() });
    }
  });
}

export async function startBotRuntime(options?: { resetPaperRiskState?: boolean; intentKey?: string; ownerScope?: string }): Promise<EngineResult> {
  const admitted = admitAndTrackExecution("bot-runtime", "start-paper");
  if (!admitted.allowed) {
    return { ok: false, mode: "PAPER", serviceState: "paper", message: admitted.message, blockedReasons: [admitted.code] };
  }
  const intentClaim = claimBusinessExecutionIdentity({
    domain: "bot-start",
    ownerScope: options?.ownerScope ?? "paper-runtime",
    businessKey: options?.intentKey ?? "start-paper",
    releaseOnComplete: true,
  });
  if (!intentClaim.allowed) {
    admitted.finish();
    return {
      ok: false,
      mode: "PAPER",
      serviceState: "paper",
      message: "다른 봇 시작 요청이 이미 진행 중이거나 이전 시작이 중단되었습니다.",
      blockedReasons: [intentClaim.reason === "PREVIOUS_INTERRUPTED" ? "BOT_START_PREVIOUS_INTERRUPTED" : "BOT_START_ALREADY_ACTIVE"],
    };
  }
  try {
  const runtimeEpochAtStart = botRuntimeState.paperRuntimeEpoch;
  const currentRuntime = getRuntimeState();
  if (currentRuntime.running && currentRuntime.mode === "LIVE") {
    return {
      ok: false,
      mode: "PAPER",
      serviceState: "paper",
      message: "실전 실행기가 활성화되어 있어 Paper 실행기를 시작하지 않았습니다.",
      blockedReasons: ["PAPER_RUNTIME_LIVE_CONFLICT"],
    };
  }
  clearEmergencyStop();
  try {
    const { recoverOrphanSearchJobs } = await import(
      "./strategySearch/orphanJobRecovery"
    );
    recoverOrphanSearchJobs();
  } catch {
    // Non-fatal: paper bot can start even if search recovery fails.
  }

  // Executor must not create an independent Paper session. An active session
  // is required — approveAndStartPaperSession creates it before calling here.
  let paperSessionId: string | null = null;
  try {
    const { getExecutablePaperSession } = await import("./paper/paperSessionStore");
    const executableSession = getExecutablePaperSession();
    if (!executableSession) {
      return {
        ok: false,
        mode: "PAPER",
        message:
          "활성 Paper 세션이 없습니다. Paper 화면에서 승인 후 시작하세요.",
        serviceState: "paper",
        blockedReasons: ["NO_EXECUTABLE_PAPER_SESSION"],
      };
    }
    paperSessionId = executableSession.id;
    const { reconcilePaperAccountState } = await import(
      "./paper/paperAccountReconcile"
    );
    const account = reconcilePaperAccountState();
    if (!account.applied) {
      return {
        ok: false,
        mode: "PAPER",
        message:
          "활성 Paper 세션의 계정 잔액을 확인할 수 없어 시작을 차단했습니다.",
        serviceState: "paper",
        blockedReasons: ["PAPER_SESSION_ACCOUNT_UNAVAILABLE"],
      };
    }
  } catch {
    // If store cannot load, fail closed.
    return {
      ok: false,
      mode: "PAPER",
      message: "Paper 세션을 확인할 수 없습니다.",
      serviceState: "paper",
      blockedReasons: ["PAPER_SESSION_UNAVAILABLE"],
    };
  }

  let paperStrategy;
  try {
    // The persisted active session is the execution authority. Resolve its
    // canonical strategy before starting the engine; registry fallbacks and
    // UI-selected strategies must not replace the session's identity.
    paperStrategy = resolvePaperExecutionStrategy().strategy;
  } catch (error) {
    return {
      ok: false,
      mode: "PAPER",
      message: error instanceof Error ? error.message : "Paper 전략을 확인할 수 없습니다.",
      serviceState: "paper",
      blockedReasons: ["PAPER_STRATEGY_UNAVAILABLE"],
    };
  }

  if (options?.resetPaperRiskState) {
    resetPaperRiskStateForNewSession();
    markRiskAlertStateNormal();
  }

  const result = await startPaperBot(paperStrategy);
  if (!result.ok) return result;

  // A pause/stop can complete while the Paper engine is asynchronously
  // starting. Never publish a running runtime for the session that was
  // invalidated during that wait; undo the late engine start before returning.
  let stillAuthorizedSessionId: string | null = null;
  try {
    stillAuthorizedSessionId = getExecutablePaperSession()?.id ?? null;
  } catch {
    // Storage uncertainty is not permission to keep an executor running.
  }
  if (
    botRuntimeState.paperRuntimeEpoch !== runtimeEpochAtStart ||
    !paperSessionId ||
    stillAuthorizedSessionId !== paperSessionId
  ) {
    let cleanupResult: Awaited<ReturnType<typeof stopPaperBot>> | null = null;
    let cleanupFailed = false;
    try {
      cleanupResult = await stopPaperBot();
      cleanupFailed = !cleanupResult.ok;
    } catch {
      // The fail-closed result below still prevents runtime/scheduler startup.
      cleanupFailed = true;
    }
    return {
      ok: false,
      mode: "PAPER",
      serviceState: "paper",
      message: cleanupFailed
        ? "Paper 세션이 시작 도중 변경되어 실행기를 차단했으며, 실행기 정리에도 실패했습니다. 상태를 확인하세요."
        : "Paper 세션이 시작 도중 일시 중지되거나 종료되어 실행기를 차단했습니다.",
      blockedReasons: [
        "PAPER_SESSION_CHANGED_DURING_START",
        ...(cleanupFailed ? ["PAPER_EXECUTOR_CLEANUP_FAILED"] : []),
      ],
    };
  }

  botRuntimeState.paperRuntimeEpoch += 1;
  const config = getConfig();
  setRuntimeState({ running: true, mode: "PAPER", state: "감시 중", scanInProgress: false });
  scheduleInterval(SCAN_TASK_ID, config.market.scanIntervalMs, () => void runPaperScanLoop());
  startHeartbeat();
  void runPaperScanLoop();
  logSystemEvent({ eventType: "자동매매 시작", message: "모의 자동매매가 시작되었습니다.", mode: "PAPER" });
  await notifyBotStarted("PAPER");
  return result;
  } finally {
    intentClaim.finish("completed");
    admitted.finish();
  }
}

export async function startLiveBotRuntime(options?: { intentKey?: string; ownerScope?: string }): Promise<EngineResult> {
  const admitted = admitAndTrackExecution("bot-runtime", "start-live");
  if (!admitted.allowed) {
    return { ok: false, mode: "LIVE", serviceState: "live-blocked", message: admitted.message, blockedReasons: [admitted.code] };
  }
  const intentClaim = claimBusinessExecutionIdentity({
    domain: "bot-start",
    ownerScope: options?.ownerScope ?? "live-runtime",
    businessKey: options?.intentKey ?? "start-live",
    releaseOnComplete: true,
  });
  if (!intentClaim.allowed) {
    admitted.finish();
    return {
      ok: false,
      mode: "LIVE",
      serviceState: "live-blocked",
      message: "다른 실전 봇 시작 요청이 이미 진행 중이거나 이전 시작이 중단되었습니다.",
      blockedReasons: [intentClaim.reason === "PREVIOUS_INTERRUPTED" ? "BOT_START_PREVIOUS_INTERRUPTED" : "BOT_START_ALREADY_ACTIVE"],
    };
  }
  try {
  const preflight = preflightLiveExecution();
  if (!preflight.ok) {
    return preflight;
  }
  const releaseLiveStartMutation = reserveLiveStartMutation();
  if (!releaseLiveStartMutation) {
    return {
      ok: false,
      mode: "LIVE",
      serviceState: "live-blocked",
      message: "다른 실전 시작 확인 작업이 진행 중입니다.",
      blockedReasons: ["LIVE_START_CHECK_IN_PROGRESS"],
    };
  }

  try {
    const liveTarget = resolveLiveExecutionTarget();
    if (!liveTarget.ok || liveExecutionDispatchRoute(liveTarget) === "blocked") {
      return {
        ok: false,
        mode: "LIVE",
        serviceState: "live-blocked",
        message: liveTarget.ok
          ? "이 전략은 실전 실행 경로가 없습니다."
          : liveTarget.message,
        blockedReasons: [liveTarget.ok ? "UNSUPPORTED_LIVE_EXECUTION_KIND" : liveTarget.code],
      };
    }

    const report = await runBinanceDiagnostics().catch(() => null);
    if (report) cacheDiagnosticsReport(report);
    if (report) {
      await initializeServerTpSlManagerReadiness({ exchangeInfoValidated: true }).catch(() => undefined);
    }

    const gate = evaluateLiveSafetyGate({
      mode: "LIVE",
      operatorLiveStartRequested: true,
      diagnostics: report ?? undefined,
      readinessOnly: true
    });

    if (!gate.passed) {
      logSystemEvent({
        eventType: "실전 거래 차단",
        message: gate.blockedReasons[0] ?? "실전 거래 시작 조건을 통과하지 못했습니다.",
        mode: "LIVE"
      });
      return {
        ok: false,
        mode: "LIVE",
        serviceState: "live-blocked",
        message: gate.blockedReasons[0] ?? "LIVE start blocked",
        blockedReasons: gate.blockedReasons
      };
    }

    clearEmergencyStop();
    cancelAllScheduledTasks();
    botRuntimeState.scanLock = false;
    botRuntimeState.liveEntryInProgress = false;

    const settings = getRextoraSettings();
    setRuntimeState({ running: true, mode: "LIVE", state: "감시 중", scanInProgress: false });
    scheduleInterval(SCAN_TASK_ID, settings.market.scanIntervalMs, () => void runLiveScanLoop());
    startHeartbeat();
    void runLiveScanLoop();

    appendAuditLog({
      type: "live_execution_attempt",
      actor: "botRuntime",
      message: "LIVE bot started by operator",
      mode: "LIVE",
      correlationId: `live-start-${Date.now()}`
    });
    logSystemEvent({ eventType: "자동매매 시작", message: "실전 자동매매가 시작되었습니다.", mode: "LIVE" });
    await notifyBotStarted("LIVE");

    return {
      ok: true,
      mode: "LIVE",
      serviceState: "live-ready",
      message: "실전 거래 감시가 시작되었습니다. SAFE 수학 시그널만 실행됩니다."
    };
  } finally {
    releaseLiveStartMutation();
  }
  } finally {
    intentClaim.finish("completed");
    admitted.finish();
  }
}

export async function stopBotRuntime(): Promise<EngineResult> {
  cancelAllScheduledTasks();
  const mode = getRuntimeState().mode;
  if (mode === "LIVE") {
    botRuntimeState.scanLock = false;
    botRuntimeState.liveEntryInProgress = false;
  }
  const stoppedPaperEpoch = mode === "PAPER" ? ++botRuntimeState.paperRuntimeEpoch : null;
  if (mode === "PAPER") {
    // Invalidate scans immediately, before the async stop path can yield.
    // Keep an in-flight scan lock until its cancellation checks release it.
    if (!getRuntimeState().scanInProgress) botRuntimeState.scanLock = false;
    setRuntimeState({ running: false, state: "대기", scanInProgress: false });
  }
  const result =
    mode === "LIVE"
      ? { ok: true, mode: "LIVE" as const, serviceState: "live-ready" as const, message: "LIVE bot stopped" }
      : await stopPaperBot();

  if (mode !== "PAPER" || botRuntimeState.paperRuntimeEpoch === stoppedPaperEpoch) {
    setRuntimeState({ running: false, state: "대기", scanInProgress: false });
  }
  logSystemEvent({
    eventType: "자동매매 중지",
    message: mode === "LIVE" ? "실전 자동매매가 중지되었습니다." : "모의 자동매매가 중지되었습니다.",
    mode: mode === "LIVE" ? "LIVE" : "PAPER"
  });
  await notifyBotStopped();
  return result;
}

/** Paper-only stop adapter. It must never route through the Live stop branch. */
export async function stopPaperBotRuntime(): Promise<EngineResult> {
  if (getRuntimeState().mode === "LIVE") {
    return {
      ok: false,
      mode: "PAPER",
      serviceState: "paper",
      message: "실전 실행기가 활성화되어 있어 Paper 중지 요청을 적용하지 않았습니다.",
      blockedReasons: ["PAPER_RUNTIME_LIVE_CONFLICT"],
    };
  }
  return stopBotRuntime();
}

export async function restartBotRuntime(): Promise<EngineResult> {
  const mode = getRuntimeState().mode;
  const gate = checkNewExecutionAdmission("bot-runtime:restart");
  if (!gate.allowed) {
    return { ok: false, mode, serviceState: mode === "LIVE" ? "live-blocked" : "paper", message: gate.message, blockedReasons: [gate.code] };
  }
  await stopBotRuntime();
  return mode === "LIVE" ? startLiveBotRuntime() : startBotRuntime();
}

export async function emergencyStopRuntime(reason = "긴급 중지"): Promise<EngineResult> {
  cancelAllScheduledTasks();
  const mode = getRuntimeState().mode;
  if (mode === "LIVE") {
    botRuntimeState.scanLock = false;
    botRuntimeState.liveEntryInProgress = false;
  } else if (!getRuntimeState().scanInProgress) {
    botRuntimeState.scanLock = false;
  }
  markEmergencyStop(reason);
  logSystemEvent({
    eventType: "긴급 중지",
    message: reason,
    mode: getRuntimeState().mode === "LIVE" ? "LIVE" : "PAPER"
  });

  if (mode === "LIVE") {
    return { ok: true, mode: "LIVE", serviceState: "live-blocked", message: `${reason}. LIVE 신규 진입이 차단되었습니다.` };
  }

  botRuntimeState.paperRuntimeEpoch += 1;
  const result = await emergencyStopPaper();
  return { ...result, message: `${reason}. ${result.message}` };
}

export function getBotRuntimeStatus() {
  const bot = getPaperBotStatus();
  const runtime = getRuntimeState();
  return { bot, runtime };
}
