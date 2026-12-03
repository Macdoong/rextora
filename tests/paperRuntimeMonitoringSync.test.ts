import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  state: {
    running: false,
    mode: "PAPER",
    state: "idle",
    emergencyStopped: false,
    scanInProgress: false,
    lastError: null as string | null,
  },
  executableSession: { id: "paper-runtime-session", status: "active" } as { id: string; status: string } | null,
  scanResult: { blocked: false },
  getExecutablePaperSession: vi.fn(),
  reconcilePaperAccountState: vi.fn(),
  startPaperBot: vi.fn(),
  stopPaperBot: vi.fn(),
  runSafePaperScanLoop: vi.fn(),
  synchronizePaperMonitoringAlert: vi.fn(),
  runSafeLiveEntries: vi.fn(),
  runEventSequenceLiveEntries: vi.fn(),
  dispatchLiveExecution: vi.fn(),
  scheduleInterval: vi.fn(),
  logSystemEvent: vi.fn(),
  appendAuditLog: vi.fn(),
}));

vi.mock("../src/lib/rextora/telegramOperation", () => ({
  notifyBotStarted: vi.fn(async () => undefined),
  notifyBotStopped: vi.fn(async () => undefined),
}));
vi.mock("../src/lib/rextora/storage/auditStore", () => ({ appendAuditLog: mocks.appendAuditLog }));
vi.mock("../src/lib/rextora/binance/binanceDiagnosticsService", () => ({ runBinanceDiagnostics: vi.fn() }));
vi.mock("../src/lib/rextora/systemStatusSyncService", () => ({ cacheDiagnosticsReport: vi.fn() }));
vi.mock("../src/lib/rextora/serverTpSlReadiness", () => ({ initializeServerTpSlManagerReadiness: vi.fn() }));
vi.mock("../src/lib/rextora/liveSafetyGate", () => ({ evaluateLiveSafetyGate: vi.fn() }));
vi.mock("../src/lib/rextora/liveExecutionEngine", () => ({ preflightLiveExecution: vi.fn() }));
vi.mock("../src/lib/rextora/live/liveExecutionTarget", () => ({
  dispatchLiveExecution: mocks.dispatchLiveExecution,
  liveExecutionDispatchRoute: vi.fn(),
  resolveLiveExecutionTarget: vi.fn(),
}));
vi.mock("../src/lib/rextora/live/liveEventSequenceLiveScan", () => ({
  runEventSequenceLiveEntries: mocks.runEventSequenceLiveEntries,
}));
vi.mock("../src/lib/rextora/settings/settingsService", () => ({ getRextoraSettings: vi.fn() }));
vi.mock("../src/lib/rextora/config", () => ({
  getConfig: vi.fn(() => ({ market: { scanIntervalMs: 60_000 } })),
}));
vi.mock("../src/lib/rextora/marketDataStore", () => ({
  refreshMarketData: vi.fn(async () => undefined),
  getMarketSnapshotAgeMs: vi.fn(() => 0),
  getMarketDataSource: vi.fn(() => "isolated-test"),
}));
vi.mock("../src/lib/rextora/aiRanker", () => ({
  invalidateCandidateCache: vi.fn(),
  getCandidateSnapshotAgeMs: vi.fn(() => 0),
}));
vi.mock("../src/lib/rextora/riskStateStore", () => ({
  getEffectiveRiskState: vi.fn(() => ({})),
  resetPaperRiskStateForNewSession: vi.fn(),
  resolveRiskStateFromStatus: vi.fn(async () => undefined),
}));
vi.mock("../src/lib/rextora/safety", () => ({ isRiskLimitBreached: vi.fn(() => false) }));
vi.mock("../src/lib/rextora/riskRules", () => ({ getRiskBreachKeys: vi.fn(() => []) }));
vi.mock("../src/lib/rextora/paperExecutionEngine", () => ({
  emergencyStopPaper: vi.fn(),
  getPaperBotStatus: vi.fn(),
  startPaperBot: mocks.startPaperBot,
  stopPaperBot: mocks.stopPaperBot,
}));
vi.mock("../src/lib/rextora/execution/safePaperLoop", () => ({
  runSafePaperScanLoop: mocks.runSafePaperScanLoop,
}));
vi.mock("../src/lib/rextora/execution/paperScanOutcome", () => ({
  projectPaperScanOutcome: vi.fn(() => ({ runtimeState: null, audit: null })),
}));
vi.mock("../src/lib/rextora/strategy/strategyStore", () => ({
  getPaperActiveStrategy: vi.fn(() => ({ id: "strategy-paper", name: "isolated", paramsHash: "params" })),
}));
vi.mock("../src/lib/rextora/execution/paperStrategyResolver", () => ({
  resolvePaperExecutionStrategy: vi.fn(() => ({ strategy: { id: "strategy-paper" } })),
}));
vi.mock("../src/lib/rextora/telegramAssistant", () => ({
  markRiskAlertStateNormal: vi.fn(),
  sendRiskAlertIfNeeded: vi.fn(),
}));
vi.mock("../src/lib/rextora/learningLogger", () => ({ logSystemEvent: mocks.logSystemEvent }));
vi.mock("../src/lib/rextora/scheduler", () => ({
  cancelAllScheduledTasks: vi.fn(),
  PAPER_SCAN_TASK_ID: "paper-scan",
  scheduleInterval: mocks.scheduleInterval,
}));
vi.mock("../src/lib/rextora/runtimeState", () => ({
  clearEmergencyStop: vi.fn(() => { mocks.state.emergencyStopped = false; }),
  getRuntimeState: vi.fn(() => ({ ...mocks.state })),
  markEmergencyStop: vi.fn(),
  markScanComplete: vi.fn(() => { mocks.state.scanInProgress = false; }),
  markScanStarted: vi.fn(() => { mocks.state.scanInProgress = true; }),
  setRuntimeState: vi.fn((patch: Partial<typeof mocks.state>) => {
    Object.assign(mocks.state, patch);
  }),
}));
vi.mock("../src/lib/rextora/emergencyControls", () => ({ isEmergencyActive: vi.fn(() => false) }));
vi.mock("../src/lib/rextora/paper/paperSessionStore", () => ({
  getExecutablePaperSession: mocks.getExecutablePaperSession,
  getCurrentPaperSession: vi.fn(),
  haltPaperSessionForRisk: vi.fn(),
}));
vi.mock("../src/lib/rextora/live/liveStartMutationGuard", () => ({ reserveLiveStartMutation: vi.fn() }));
vi.mock("../src/lib/rextora/strategySearch/orphanJobRecovery", () => ({ recoverOrphanSearchJobs: vi.fn() }));
vi.mock("../src/lib/rextora/paper/paperAccountReconcile", () => ({
  reconcilePaperAccountState: mocks.reconcilePaperAccountState,
}));
vi.mock("../src/lib/rextora/paper/paperMonitoringAlertRuntime", () => ({
  synchronizePaperMonitoringAlert: mocks.synchronizePaperMonitoringAlert,
}));

import { startBotRuntime } from "../src/lib/rextora/botRuntime";

describe("Paper runtime monitoring synchronization", () => {
  beforeEach(() => {
    Object.assign(mocks.state, {
      running: false,
      mode: "PAPER",
      state: "idle",
      emergencyStopped: false,
      scanInProgress: false,
      lastError: null,
    });
    mocks.executableSession = { id: "paper-runtime-session", status: "active" };
    mocks.scanResult = { blocked: false };
    mocks.getExecutablePaperSession.mockImplementation(() => mocks.executableSession);
    mocks.reconcilePaperAccountState.mockReturnValue({ applied: true });
    mocks.startPaperBot.mockResolvedValue({ ok: true, mode: "PAPER", serviceState: "paper" });
    mocks.stopPaperBot.mockResolvedValue({ ok: true, mode: "PAPER", serviceState: "paper" });
    mocks.runSafePaperScanLoop.mockImplementation(async () => mocks.scanResult);
    mocks.synchronizePaperMonitoringAlert.mockReturnValue("triggered");
    vi.clearAllMocks();
  });

  afterEach(() => {
    Object.assign(mocks.state, { running: false, scanInProgress: false, emergencyStopped: false });
  });

  it("synchronizes after a successful scan for the same active Paper session only", async () => {
    const result = await startBotRuntime();
    expect(result.ok).toBe(true);
    await vi.waitFor(() => expect(mocks.synchronizePaperMonitoringAlert)
      .toHaveBeenCalledWith("paper-runtime-session"));
    expect(mocks.runSafePaperScanLoop).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchLiveExecution).not.toHaveBeenCalled();
    expect(mocks.runEventSequenceLiveEntries).not.toHaveBeenCalled();
    expect(mocks.runSafeLiveEntries).not.toHaveBeenCalled();
    expect(mocks.appendAuditLog).not.toHaveBeenCalled();
  });

  it("does not synchronize when the Paper scan is blocked", async () => {
    mocks.scanResult = { blocked: true };
    const result = await startBotRuntime();
    expect(result.ok).toBe(true);
    await vi.waitFor(() => expect(mocks.runSafePaperScanLoop).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(mocks.synchronizePaperMonitoringAlert).not.toHaveBeenCalled();
    expect(mocks.dispatchLiveExecution).not.toHaveBeenCalled();
  });

  it("does not synchronize an obsolete scan after the active Paper session changes", async () => {
    mocks.runSafePaperScanLoop.mockImplementation(async () => {
      mocks.executableSession = { id: "replacement-paper-session", status: "active" };
      return { blocked: false };
    });
    const result = await startBotRuntime();
    expect(result.ok).toBe(true);
    await vi.waitFor(() => expect(mocks.runSafePaperScanLoop).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(mocks.synchronizePaperMonitoringAlert).not.toHaveBeenCalled();
    expect(mocks.dispatchLiveExecution).not.toHaveBeenCalled();
  });

  it.each(["paused", "stopped"] as const)(
    "does not leave the Paper runtime running if the session becomes %s during delayed startup",
    async (terminalStatus) => {
      let releaseStart: ((result: {
        ok: true;
        mode: "PAPER";
        serviceState: "paper";
        message: string;
      }) => void) | undefined;
      mocks.startPaperBot.mockImplementation(() => new Promise((resolve) => {
        releaseStart = resolve;
      }));

      const starting = startBotRuntime();
      await vi.waitFor(() => expect(mocks.startPaperBot).toHaveBeenCalledTimes(1));

      // A concurrent lifecycle operation makes the persisted session
      // non-executable while the engine's asynchronous start is still pending.
      mocks.executableSession = null;
      releaseStart?.({
        ok: true,
        mode: "PAPER",
        serviceState: "paper",
        message: "isolated mocked start returned",
      });

      const result = await starting;
      expect(result.ok).toBe(false);
      expect(result.message).toContain("세션이 시작 도중");
      expect(result.blockedReasons).toContain("PAPER_SESSION_CHANGED_DURING_START");
      expect(mocks.stopPaperBot).toHaveBeenCalledTimes(1);
      expect(mocks.state.running).toBe(false);
      expect(mocks.scheduleInterval).not.toHaveBeenCalled();
      expect(mocks.runSafePaperScanLoop).not.toHaveBeenCalled();
      expect(mocks.dispatchLiveExecution).not.toHaveBeenCalled();
      expect(mocks.runEventSequenceLiveEntries).not.toHaveBeenCalled();
    },
  );

  it("reports failed cleanup when a stale startup engine cannot be stopped", async () => {
    let releaseStart: ((result: {
      ok: true;
      mode: "PAPER";
      serviceState: "paper";
      message: string;
    }) => void) | undefined;
    mocks.startPaperBot.mockImplementation(() => new Promise((resolve) => {
      releaseStart = resolve;
    }));
    mocks.stopPaperBot.mockRejectedValueOnce(new Error("isolated cleanup failure"));

    const starting = startBotRuntime();
    await vi.waitFor(() => expect(mocks.startPaperBot).toHaveBeenCalledTimes(1));
    mocks.executableSession = null;
    releaseStart?.({
      ok: true,
      mode: "PAPER",
      serviceState: "paper",
      message: "isolated mocked start returned",
    });

    const result = await starting;
    expect(result.ok).toBe(false);
    expect(result.message).toContain("정리에도 실패했습니다");
    expect(result.blockedReasons).toEqual([
      "PAPER_SESSION_CHANGED_DURING_START",
      "PAPER_EXECUTOR_CLEANUP_FAILED",
    ]);
    expect(mocks.state.running).toBe(false);
    expect(mocks.scheduleInterval).not.toHaveBeenCalled();
    expect(mocks.runSafePaperScanLoop).not.toHaveBeenCalled();
    expect(mocks.dispatchLiveExecution).not.toHaveBeenCalled();
  });
});
