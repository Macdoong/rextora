/**
 * Paper single-source-of-truth test matrix (STEP 4).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  copyStrategy,
  createStrategy,
  ensureStrategyStore,
  getPaperActiveStrategy,
  setPaperActiveStrategy,
} from "../src/lib/rextora/strategy/strategyStore";

import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";
import {
  PaperSessionError,
  activatePaperSession,
  createPaperSession,
  getCurrentPaperSession,
  getExecutablePaperSession,
  getPaperSession,
  migratePaperSessionRecord,
  pausePaperSession,
  preparePaperSession,
  resumePaperSession,
  stopPaperSession,
} from "../src/lib/rextora/paper/paperSessionStore";
import {
  approveAndStartPaperSession,
  pausePaperSessionService,
  recoverPaperSessionsAfterRestart,
  resolvePaperDisplayStrategyId,
  resumePaperSessionService,
  startPaperSessionFromStrategy,
  stopPaperSessionService,
} from "../src/lib/rextora/paper/paperSessionService";
import { resolvePaperExecutionStrategy } from "../src/lib/rextora/execution/paperStrategyResolver";
import { handlePaperPrepare } from "../src/lib/rextora/agent/v2/tools/execHandlers";
import { createToolContext } from "../src/lib/rextora/agent/v2/tools/toolContext";
import { getRuntimeState, setRuntimeState } from "../src/lib/rextora/runtimeState";

const SAFE = path.join(process.cwd(), "data/strategies/SAFE_v44_i4060.json");

describe("paper single source of truth", () => {
  let cleanupStrategies: (() => void) | undefined;
  let rootDir: string;
  let strategyId: string;
  const opts = () => ({ rootDir, manageExecutor: false as const });

  beforeEach(() => {
    cleanupStrategies?.();
    const iso = installIsolatedStrategyStore();
    cleanupStrategies = iso.cleanup;
    ensureStrategyStore();
    const copy = copyStrategy(
      createStrategy({ name: "Paper SSOT Source", strategyType: "safe_params" }).id,
      "paper_ssot_test",
    );
    strategyId = copy.id;
    setPaperActiveStrategy(strategyId);
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-ssot-"));
    process.env.REXTORA_PAPER_SESSIONS_DIR = rootDir;
  });

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
    delete process.env.REXTORA_PAPER_SESSIONS_DIR;
    cleanupStrategies?.();
    cleanupStrategies = undefined;
  });

  it("1. canonical identity creation separates paramsHash and strategyHash", () => {
    const prepared = preparePaperSession(
      {
        strategyId,
        backtestRunId: "bt_run_1",
        sourceResearchJobId: "search_job_1",
        sourceTrialIteration: 7,
        symbol: "BTCUSDT",
      },
      opts(),
    );
    expect(prepared.status).toBe("ready");
    expect(prepared.mode).toBe("paper");
    expect(prepared.exchangeCalled).toBe(false);
    expect(prepared.strategyId).toBe(strategyId);
    expect(prepared.strategyHash).toBeTruthy();
    expect(prepared.paramsHash).toBeTruthy();
    expect(prepared.strategyHash).not.toBe(prepared.paramsHash);
    expect(prepared.backtestRunId).toBe("bt_run_1");
    expect(prepared.sourceResearchJobId).toBe("search_job_1");
    expect(prepared.sourceTrialIteration).toBe(7);
    expect(prepared.sessionId).toBe(prepared.id);
    expect(getExecutablePaperSession(opts())).toBeNull();
  });

  it("rejects an AI-style empty-slot preparation atomically without replacing the current session", async () => {
    const ownerUserId = "paper-empty-slot-owner";
    const currentStrategy = createStrategy({
      name: "Current pending Paper session",
      ownerUserId,
      strategyType: "safe_params",
    });
    const requestedStrategy = createStrategy({
      name: "Requested next Paper session",
      ownerUserId,
      strategyType: "safe_params",
    });
    const current = preparePaperSession({
      strategyId: currentStrategy.id,
      ownerUserId,
      requireApproval: true,
    }, opts());

    await expect(handlePaperPrepare(
      {
        strategyId: requestedStrategy.id,
        strategyHash: requestedStrategy.strategyHash,
      },
      createToolContext({
        sessionId: "agent-paper-test",
        userId: ownerUserId,
        userRole: "operator",
        approved: true,
        approvalId: "approved-paper-prepare",
      }),
    )).rejects.toMatchObject({ code: "PAPER_SLOT_OCCUPIED" });

    expect(getCurrentPaperSession(opts())).toMatchObject({
      id: current.id,
      strategyId: currentStrategy.id,
      status: "pending_approval",
      exchangeCalled: false,
    });
    expect(getPaperSession(current.id, opts())?.status).toBe("pending_approval");
  });

  it("2-4. pending approval does not execute; explicit approve starts", async () => {
    const pending = preparePaperSession(
      { strategyId, requireApproval: true },
      opts(),
    );
    expect(pending.status).toBe("pending_approval");
    expect(getExecutablePaperSession(opts())).toBeNull();
    expect(() => resolvePaperExecutionStrategy()).toThrow(/pending_approval|blocked/i);

    const started = await approveAndStartPaperSession(
      { sessionId: pending.id, strategyId },
      opts(),
    );
    expect(started.status).toBe("active");
    expect(started.exchangeCalled).toBe(false);
    expect(getExecutablePaperSession(opts())?.id).toBe(started.id);
    const resolved = resolvePaperExecutionStrategy();
    expect(resolved.strategyId).toBe(strategyId);
    expect(resolved.sessionId).toBe(started.id);
    expect(resolved.exchangeCalled).toBe(false);
  });

  it("5. duplicate start blocked", async () => {
    const started = await startPaperSessionFromStrategy(
      { strategyId },
      opts(),
    );
    await expect(
      approveAndStartPaperSession({ sessionId: started.id }, opts()),
    ).rejects.toMatchObject({ code: "DUPLICATE_START" });
  });

  it("6-8. pause / resume / stop", async () => {
    const started = await startPaperSessionFromStrategy(
      { strategyId },
      opts(),
    );
    const paused = await pausePaperSessionService(
      { sessionId: started.id, strategyId },
      opts(),
    );
    expect(paused.status).toBe("paused");
    expect(getExecutablePaperSession(opts())).toBeNull();

    await expect(
      pausePaperSessionService({ sessionId: paused.id }, opts()),
    ).rejects.toMatchObject({ code: "DUPLICATE_PAUSE" });

    const resumed = await resumePaperSessionService(
      { sessionId: paused.id, strategyId, idempotencyKey: "resume-first-key" },
      opts(),
    );
    expect(resumed.status).toBe("active");
    await expect(resumePaperSessionService(
      { sessionId: paused.id, strategyId, idempotencyKey: "resume-replay-with-fresh-key" },
      opts(),
    )).rejects.toMatchObject({ code: "DUPLICATE_START" });

    const stopped = await stopPaperSessionService(
      { sessionId: resumed.id, strategyId, idempotencyKey: "stop-first-key" },
      opts(),
    );
    expect(stopped.status).toBe("stopped");
    const stoppedAgain = await stopPaperSessionService(
      { sessionId: resumed.id, strategyId, idempotencyKey: "stop-replay-with-fresh-key" },
      opts(),
    );
    expect(stoppedAgain.id).toBe(stopped.id);
    expect(stoppedAgain.status).toBe("stopped");
    expect(getCurrentPaperSession(opts())).toBeNull();
  });

  it("9-10. stopped remains stopped; paused remains paused after recovery", async () => {
    const a = await startPaperSessionFromStrategy({ strategyId }, opts());
    stopPaperSession(a.id, opts(), "test_stop");
    const recoveryStopped = recoverPaperSessionsAfterRestart(opts());
    expect(getPaperSession(a.id, opts())?.status).toBe("stopped");
    expect(recoveryStopped.notes.some((n) => n.includes("stopped"))).toBe(true);

    const other = copyStrategy(
      createStrategy({ name: "Paper SSOT Paused", strategyType: "safe_params" }).id,
      "paper_ssot_paused",
    );
    const b = await startPaperSessionFromStrategy(
      { strategyId: other.id },
      opts(),
    );
    pausePaperSession(b.id, opts());
    const recoveryPaused = recoverPaperSessionsAfterRestart(opts());
    expect(getPaperSession(b.id, opts())?.status).toBe("paused");
    expect(recoveryPaused.notes.some((n) => n.includes("remains paused"))).toBe(
      true,
    );
  });

  it("11. active at restart remains active for runtime restore", async () => {
    const started = await startPaperSessionFromStrategy(
      { strategyId },
      opts(),
    );
    expect(started.status).toBe("active");
    const recovery = recoverPaperSessionsAfterRestart(opts());
    expect(recovery.safePaused).toHaveLength(0);
    expect(getPaperSession(started.id, opts())?.status).toBe("active");
    expect(getExecutablePaperSession(opts())?.id).toBe(started.id);
    expect(
      recovery.notes.some((n) => n.includes("runtime restore eligible")),
    ).toBe(true);
  });

  it("12. stale paperActive ignored when paused session owns identity", async () => {
    const other = copyStrategy(
      createStrategy({ name: "Paper SSOT Stale", strategyType: "safe_params" }).id,
      "paper_stale_flag",
    );
    const started = await startPaperSessionFromStrategy(
      { strategyId },
      opts(),
    );
    await pausePaperSessionService({ sessionId: started.id }, opts());
    setPaperActiveStrategy(other.id);
    expect(getPaperActiveStrategy().id).toBe(other.id);
    expect(getCurrentPaperSession(opts())?.strategyId).toBe(strategyId);
    expect(() => resolvePaperExecutionStrategy()).toThrow(/paused/);
  });

  it("13. conflicting URL strategyId blocked by session", async () => {
    await startPaperSessionFromStrategy({ strategyId }, opts());
    const resolved = resolvePaperDisplayStrategyId({
      urlStrategyId: "other_strategy",
      registryPaperActiveId: "registry_id",
    });
    expect(resolved.source).toBe("session");
    expect(resolved.strategyId).toBe(strategyId);
    expect(resolved.blockedUrlOverride).toBe(true);
  });

  it("14-15. wrong session/strategy mutation blocked", async () => {
    const started = await startPaperSessionFromStrategy(
      { strategyId },
      opts(),
    );
    await expect(
      pausePaperSessionService(
        { sessionId: started.id, strategyId: "wrong_id" },
        opts(),
      ),
    ).rejects.toMatchObject({ code: "WRONG_STRATEGY" });
  });

  it("16. idempotency key prevents duplicate action side effects", async () => {
    const started = await startPaperSessionFromStrategy(
      { strategyId, idempotencyKey: "idem-1" },
      opts(),
    );
    const again = await approveAndStartPaperSession(
      {
        sessionId: started.id,
        idempotencyKey: "idem-pause-1",
      },
      opts(),
    ).catch(() => null);
    // already active → duplicate; then pause with same key twice
    const paused = await pausePaperSessionService(
      { sessionId: started.id, idempotencyKey: "idem-pause-1" },
      opts(),
    );
    const paused2 = await pausePaperSessionService(
      { sessionId: started.id, idempotencyKey: "idem-pause-1" },
      opts(),
    );
    expect(paused.status).toBe("paused");
    expect(paused2.status).toBe("paused");
    expect(paused2.id).toBe(paused.id);
    expect(again).toBeNull();
  });

  it("retries the executor stop when pause persisted but the first stop failed", async () => {
    const started = await startPaperSessionFromStrategy(
      { strategyId, idempotencyKey: "pause-stop-recovery-start" },
      opts(),
    );
    const runtime = await import("../src/lib/rextora/botRuntime");
    const stop = vi.spyOn(runtime, "stopPaperBotRuntime")
      .mockRejectedValueOnce(new Error("isolated executor stop failure"))
      .mockResolvedValue({
        ok: true,
        mode: "PAPER",
        serviceState: "paper",
        message: "isolated executor stopped",
      } as never);

    try {
      await expect(pausePaperSessionService(
        { sessionId: started.id, idempotencyKey: "pause-with-stop-retry" },
        { rootDir, manageExecutor: true },
      )).rejects.toThrow("isolated executor stop failure");
      expect(getPaperSession(started.id, opts())?.status).toBe("paused");

      const replay = await pausePaperSessionService(
        { sessionId: started.id, idempotencyKey: "pause-with-stop-retry" },
        { rootDir, manageExecutor: true },
      );

      expect(replay.status).toBe("paused");
      expect(stop).toHaveBeenCalledTimes(2);
    } finally {
      stop.mockRestore();
    }
  });

  it("reconciles a persisted pause after service-process state is lost", async () => {
    const started = await startPaperSessionFromStrategy(
      { strategyId, idempotencyKey: "pause-process-loss-start" },
      opts(),
    );
    const firstRuntime = await import("../src/lib/rextora/botRuntime");
    const firstStop = vi.spyOn(firstRuntime, "stopPaperBotRuntime")
      .mockRejectedValueOnce(new Error("simulated executor stop interruption"));

    try {
      await expect(pausePaperSessionService(
        { sessionId: started.id, idempotencyKey: "pause-process-loss-replay" },
        { rootDir, manageExecutor: true },
      )).rejects.toThrow("simulated executor stop interruption");
      expect(getPaperSession(started.id, opts())?.status).toBe("paused");
    } finally {
      firstStop.mockRestore();
    }

    vi.resetModules();
    const restartedService = await import("../src/lib/rextora/paper/paperSessionService");
    const restartedRuntime = await import("../src/lib/rextora/botRuntime");
    const retryStop = vi.spyOn(restartedRuntime, "stopPaperBotRuntime").mockResolvedValue({
      ok: true,
      mode: "PAPER",
      serviceState: "paper",
      message: "isolated executor stopped after service restart",
    } as never);

    try {
      const replay = await restartedService.pausePaperSessionService(
        { sessionId: started.id, idempotencyKey: "pause-process-loss-replay" },
        { rootDir, manageExecutor: true },
      );
      expect(replay).toMatchObject({ id: started.id, status: "paused" });
      expect(retryStop).toHaveBeenCalledTimes(1);
    } finally {
      retryStop.mockRestore();
    }
  });

  it("reconciles persisted resume and stop transitions after process state is lost", async () => {
    const started = await startPaperSessionFromStrategy(
      { strategyId, idempotencyKey: "resume-stop-process-loss-start" },
      opts(),
    );
    const paused = await pausePaperSessionService({ sessionId: started.id }, opts());
    const firstRuntime = await import("../src/lib/rextora/botRuntime");
    const firstStart = vi.spyOn(firstRuntime, "startBotRuntime")
      .mockRejectedValueOnce(new Error("simulated executor start interruption"));

    try {
      await expect(resumePaperSessionService(
        { sessionId: paused.id, idempotencyKey: "resume-process-loss-replay" },
        { rootDir, manageExecutor: true },
      )).rejects.toThrow("simulated executor start interruption");
      expect(getPaperSession(started.id, opts())?.status).toBe("active");
    } finally {
      firstStart.mockRestore();
    }

    vi.resetModules();
    const restartedService = await import("../src/lib/rextora/paper/paperSessionService");
    const restartedRuntime = await import("../src/lib/rextora/botRuntime");
    const retryStart = vi.spyOn(restartedRuntime, "startBotRuntime").mockResolvedValue({
      ok: true,
      mode: "PAPER",
      serviceState: "paper",
      message: "isolated executor restarted after service restart",
    } as never);

    try {
      const resumed = await restartedService.resumePaperSessionService(
        { sessionId: started.id, idempotencyKey: "resume-process-loss-replay" },
        { rootDir, manageExecutor: true },
      );
      expect(resumed).toMatchObject({ id: started.id, status: "active" });
      expect(retryStart).toHaveBeenCalledTimes(1);
    } finally {
      retryStart.mockRestore();
    }

    const secondRuntime = await import("../src/lib/rextora/botRuntime");
    const firstStop = vi.spyOn(secondRuntime, "stopPaperBotRuntime")
      .mockRejectedValueOnce(new Error("simulated executor stop interruption"));
    try {
      await expect(restartedService.stopPaperSessionService(
        { sessionId: started.id, idempotencyKey: "stop-process-loss-replay" },
        { rootDir, manageExecutor: true },
      )).rejects.toThrow("simulated executor stop interruption");
      expect(restartedService.getPaperSessionById(started.id, { rootDir })?.status).toBe("stopped");
    } finally {
      firstStop.mockRestore();
    }

    vi.resetModules();
    const finalService = await import("../src/lib/rextora/paper/paperSessionService");
    const finalRuntime = await import("../src/lib/rextora/botRuntime");
    const retryStop = vi.spyOn(finalRuntime, "stopPaperBotRuntime").mockResolvedValue({
      ok: true,
      mode: "PAPER",
      serviceState: "paper",
      message: "isolated executor stopped after service restart",
    } as never);
    try {
      const stopped = await finalService.stopPaperSessionService(
        { sessionId: started.id, idempotencyKey: "stop-process-loss-replay" },
        { rootDir, manageExecutor: true },
      );
      expect(stopped).toMatchObject({ id: started.id, status: "stopped" });
      expect(retryStop).toHaveBeenCalledTimes(1);
    } finally {
      retryStop.mockRestore();
    }
  });

  it("rejects lifecycle idempotency-key conflicts and corrupt receipts fail closed", async () => {
    const started = await startPaperSessionFromStrategy(
      { strategyId, idempotencyKey: "lifecycle-receipt-start" },
      opts(),
    );
    const stopped = await stopPaperSessionService({
      sessionId: started.id,
      stopReason: "customer_stop",
      idempotencyKey: "lifecycle-receipt-stop",
    }, opts());
    expect(stopped.status).toBe("stopped");

    await expect(stopPaperSessionService({
      sessionId: started.id,
      stopReason: "different_reason",
      idempotencyKey: "lifecycle-receipt-stop",
    }, opts())).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_CONFLICT" });

    const receiptDirectory = path.join(rootDir, "lifecycle-idempotency", "stop");
    const [receiptName] = fs.readdirSync(receiptDirectory);
    fs.writeFileSync(path.join(receiptDirectory, receiptName), "{ invalid receipt", "utf8");
    await expect(stopPaperSessionService({
      sessionId: started.id,
      stopReason: "customer_stop",
      idempotencyKey: "lifecycle-receipt-stop",
    }, opts())).rejects.toMatchObject({ code: "IDEMPOTENCY_OUTCOME_UNKNOWN" });
  });

  it("replays a completed explicit Paper approval from its durable lifecycle receipt", async () => {
    const prepared = preparePaperSession({ strategyId, requireApproval: true }, opts());
    const approved = await approveAndStartPaperSession({
      sessionId: prepared.id,
      strategyId,
      idempotencyKey: "durable-paper-approval-replay",
    }, opts());
    expect(approved.status).toBe("active");

    vi.resetModules();
    const restartedService = await import("../src/lib/rextora/paper/paperSessionService");
    const replay = await restartedService.approveAndStartPaperSession({
      sessionId: prepared.id,
      strategyId,
      idempotencyKey: "durable-paper-approval-replay",
    }, { rootDir, manageExecutor: true });
    expect(replay).toMatchObject({ id: prepared.id, status: "active" });
  });

  it("coalesces concurrent same-key executor starts for one Paper session", async () => {
    const prepared = preparePaperSession({ strategyId, requireApproval: true }, opts());
    const runtime = await import("../src/lib/rextora/botRuntime");
    let releaseStart: (() => void) | null = null;
    const startGate = new Promise<void>((resolve) => { releaseStart = resolve; });
    const start = vi.spyOn(runtime, "startBotRuntime").mockImplementation(async () => {
      await startGate;
      return {
        ok: true,
        mode: "PAPER",
        serviceState: "paper",
        message: "isolated concurrent start",
      } as never;
    });

    try {
      const input = {
        sessionId: prepared.id,
        strategyId,
        idempotencyKey: "concurrent-durable-paper-approval",
      };
      const options = { rootDir, manageExecutor: true };
      const first = approveAndStartPaperSession(input, options);
      const second = approveAndStartPaperSession(input, options);
      await Promise.resolve();
      releaseStart?.();
      const [firstResult, secondResult] = await Promise.all([first, second]);

      expect(firstResult).toMatchObject({ id: prepared.id, status: "active" });
      expect(secondResult).toMatchObject({ id: prepared.id, status: "active" });
      expect(start).toHaveBeenCalledTimes(1);
    } finally {
      releaseStart?.();
      start.mockRestore();
    }
  });

  it("never routes Paper pause through the generic stop path while runtime is Live", async () => {
    const started = await startPaperSessionFromStrategy(
      { strategyId, idempotencyKey: "paper-pause-live-isolation-start" },
      opts(),
    );
    const priorRuntime = { ...getRuntimeState() };
    setRuntimeState({ mode: "LIVE", running: true, state: "감시 중" });
    const runtime = await import("../src/lib/rextora/botRuntime");
    const stop = vi.spyOn(runtime, "stopBotRuntime").mockResolvedValue({
      ok: true,
      mode: "LIVE",
      serviceState: "live-ready",
      message: "must not be called by Paper",
    });

    try {
      const paused = await pausePaperSessionService(
        { sessionId: started.id, idempotencyKey: "paper-pause-live-isolation" },
        { rootDir, manageExecutor: true },
      );
      expect(paused.status).toBe("paused");
      expect(stop).not.toHaveBeenCalled();
      expect(getRuntimeState()).toMatchObject({ mode: "LIVE", running: true });
    } finally {
      stop.mockRestore();
      setRuntimeState(priorRuntime);
    }
  });

  it("refuses Paper activation before mutating session state while runtime is Live", async () => {
    const prepared = preparePaperSession({ strategyId }, opts());
    const priorRuntime = { ...getRuntimeState() };
    setRuntimeState({ mode: "LIVE", running: true, state: "감시 중" });
    const runtime = await import("../src/lib/rextora/botRuntime");
    const start = vi.spyOn(runtime, "startBotRuntime").mockResolvedValue({
      ok: true,
      mode: "PAPER",
      serviceState: "paper",
      message: "must not be called by Paper while Live is active",
    });

    try {
      await expect(approveAndStartPaperSession(
        { sessionId: prepared.id, idempotencyKey: "paper-start-live-isolation" },
        { rootDir, manageExecutor: true },
      )).rejects.toMatchObject({ code: "PAPER_RUNTIME_LIVE_CONFLICT" });
      expect(getPaperSession(prepared.id, opts())?.status).toBe("ready");
      expect(start).not.toHaveBeenCalled();
      expect(getRuntimeState()).toMatchObject({ mode: "LIVE", running: true });
    } finally {
      start.mockRestore();
      setRuntimeState(priorRuntime);
    }
  });

  it("replays the same direct start request without replacing its Paper session", async () => {
    const first = await startPaperSessionFromStrategy(
      { strategyId, idempotencyKey: "idem-repeat-direct-start" },
      opts(),
    );
    const replay = await startPaperSessionFromStrategy(
      { strategyId, idempotencyKey: "idem-repeat-direct-start" },
      opts(),
    );

    expect(replay.id).toBe(first.id);
    expect(replay.status).toBe("active");
    expect(getPaperSession(first.id, opts())?.status).toBe("active");
    expect(getCurrentPaperSession(opts())?.id).toBe(first.id);

    const receiptPath = path.join(rootDir, "direct-start-idempotency");
    const receiptFile = fs.readdirSync(receiptPath).find((name) => name.endsWith(".json"));
    expect(receiptFile).toBeTruthy();
    expect(JSON.parse(fs.readFileSync(path.join(receiptPath, receiptFile!), "utf8"))).toMatchObject({
      state: "completed",
      sessionId: first.id,
    });

    const stopped = await stopPaperSessionService({ sessionId: first.id }, opts());
    const replayAfterStop = await startPaperSessionFromStrategy(
      { strategyId, idempotencyKey: "idem-repeat-direct-start" },
      opts(),
    );
    expect(stopped.status).toBe("stopped");
    expect(replayAfterStop.id).toBe(first.id);
    expect(replayAfterStop.status).toBe("stopped");
    expect(getPaperSession(first.id, opts())?.status).toBe("stopped");
  });

  it("rejects reuse of a direct-start key with changed parameters", async () => {
    const first = await startPaperSessionFromStrategy(
      { strategyId, idempotencyKey: "idem-conflicting-direct-start" },
      opts(),
    );
    await expect(startPaperSessionFromStrategy(
      { strategyId, virtualBalance: 25_000, idempotencyKey: "idem-conflicting-direct-start" },
      opts(),
    )).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_CONFLICT" });
    expect(getCurrentPaperSession(opts())?.id).toBe(first.id);
    expect(getCurrentPaperSession(opts())?.status).toBe("active");
  });

  it("fails closed when a completed direct-start receipt resolves to a session with changed strategy identity", async () => {
    const first = await startPaperSessionFromStrategy(
      { strategyId, idempotencyKey: "idem-tampered-strategy-direct-start" },
      opts(),
    );
    const otherStrategy = copyStrategy(strategyId, "paper_ssot_other_strategy");
    expect(otherStrategy.id).not.toBe(strategyId);

    const sessionFile = path.join(rootDir, `${first.id}.json`);
    const stored = JSON.parse(fs.readFileSync(sessionFile, "utf8")) as Record<string, unknown>;
    stored.strategyId = otherStrategy.id;
    fs.writeFileSync(sessionFile, JSON.stringify(stored, null, 2), "utf8");
    const tamperedSessionBytes = fs.readFileSync(sessionFile);

    const receiptDir = path.join(rootDir, "direct-start-idempotency");
    const receiptName = fs.readdirSync(receiptDir).find((name) => name.endsWith(".json"));
    expect(receiptName).toBeTruthy();
    const receiptFile = path.join(receiptDir, receiptName!);
    const receiptBeforeReplay = fs.readFileSync(receiptFile);

    await expect(startPaperSessionFromStrategy(
      { strategyId, idempotencyKey: "idem-tampered-strategy-direct-start" },
      opts(),
    )).rejects.toMatchObject({ code: "IDEMPOTENCY_OUTCOME_UNKNOWN" });

    expect(fs.readFileSync(sessionFile)).toEqual(tamperedSessionBytes);
    expect(fs.readFileSync(receiptFile)).toEqual(receiptBeforeReplay);
  });

  it("fails closed when a completed direct-start receipt resolves to a different persisted session ID", async () => {
    const first = await startPaperSessionFromStrategy(
      { strategyId, idempotencyKey: "idem-tampered-session-direct-start" },
      opts(),
    );
    const sessionFile = path.join(rootDir, `${first.id}.json`);
    const stored = JSON.parse(fs.readFileSync(sessionFile, "utf8")) as Record<string, unknown>;
    stored.id = "paper_spoofed_direct_start_session";
    fs.writeFileSync(sessionFile, JSON.stringify(stored, null, 2), "utf8");
    const tamperedSessionBytes = fs.readFileSync(sessionFile);

    const receiptDir = path.join(rootDir, "direct-start-idempotency");
    const receiptName = fs.readdirSync(receiptDir).find((name) => name.endsWith(".json"));
    expect(receiptName).toBeTruthy();
    const receiptFile = path.join(receiptDir, receiptName!);
    const receiptBeforeReplay = fs.readFileSync(receiptFile);

    await expect(startPaperSessionFromStrategy(
      { strategyId, idempotencyKey: "idem-tampered-session-direct-start" },
      opts(),
    )).rejects.toMatchObject({ code: "IDEMPOTENCY_OUTCOME_UNKNOWN" });

    expect(fs.readFileSync(sessionFile)).toEqual(tamperedSessionBytes);
    expect(fs.readFileSync(receiptFile)).toEqual(receiptBeforeReplay);
  });

  it("serializes concurrent direct starts and replays the same persisted session", async () => {
    const request = () => startPaperSessionFromStrategy(
      { strategyId, idempotencyKey: "idem-concurrent-direct-start" },
      opts(),
    );
    const results = await Promise.allSettled([request(), request()]);
    const fulfilled = results.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );

    expect(fulfilled).toHaveLength(2);
    expect(fulfilled[0]?.id).toBeTruthy();
    expect(fulfilled[1]?.id).toBe(fulfilled[0]?.id);
    expect(fulfilled.every((session) => session.status === "active")).toBe(true);
    expect(getCurrentPaperSession(opts())?.status).toBe("active");
    expect(fs.readdirSync(rootDir).filter((name) => /^paper_.*\.json$/.test(name))).toHaveLength(1);
  });

  it("fails closed for a persisted in-flight direct-start receipt", async () => {
    const first = await startPaperSessionFromStrategy(
      { strategyId, idempotencyKey: "idem-inflight-direct-start" },
      opts(),
    );
    const receiptDir = path.join(rootDir, "direct-start-idempotency");
    const receiptFile = fs.readdirSync(receiptDir).find((name) => name.endsWith(".json"));
    expect(receiptFile).toBeTruthy();
    const file = path.join(receiptDir, receiptFile!);
    const receipt = JSON.parse(fs.readFileSync(file, "utf8")) as { state: string; sessionId: string | null };
    receipt.state = "in_flight";
    receipt.sessionId = null;
    fs.writeFileSync(file, JSON.stringify(receipt));

    await expect(startPaperSessionFromStrategy(
      { strategyId, idempotencyKey: "idem-inflight-direct-start" },
      opts(),
    )).rejects.toMatchObject({ code: "IDEMPOTENCY_OUTCOME_UNKNOWN" });
    expect(getCurrentPaperSession(opts())?.id).toBe(first.id);
    expect(getCurrentPaperSession(opts())?.status).toBe("active");
  });

  it("17. exchangeCalled remains false", async () => {
    const started = await startPaperSessionFromStrategy(
      { strategyId },
      opts(),
    );
    expect(started.exchangeCalled).toBe(false);
    expect(started.mode).toBe("paper");
  });

  it("20. legacy createPaperSession still activates without executor", () => {
    const created = createPaperSession({ strategyId }, opts());
    expect(created.status).toBe("active");
    expect(getExecutablePaperSession(opts())?.id).toBe(created.id);
  });

  it("21. migration is idempotent", () => {
    const legacy = {
      id: "paper_legacy_test_001",
      strategyId,
      strategyHash: "hash_abc",
      sourceParamsHash: "params_xyz",
      strategyName: "Legacy",
      status: "stopped",
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      stoppedAt: "2026-01-01T01:00:00.000Z",
      virtualBalance: 10000,
      realizedPnl: 0,
      unrealizedPnl: 0,
      tradeCount: 0,
      signalCount: 0,
      drawdown: 0,
      backtestResultId: "bt_old",
      linkedJobId: "job_old",
    };
    const once = migratePaperSessionRecord(legacy);
    const twice = migratePaperSessionRecord(once as unknown as Record<string, unknown>);
    expect(once.schemaVersion).toBe(2);
    expect(once.backtestRunId).toBe("bt_old");
    expect(once.sourceResearchJobId).toBe("job_old");
    expect(once.status).toBe("stopped");
    expect(once.realizedPeakEquity).toBeNull();
    expect(once.realizedMaxDrawdownPct).toBeNull();
    expect(once.realizedDrawdownTrackingStartedAt).toBeNull();
    expect(twice.backtestRunId).toBe(once.backtestRunId);
    expect(twice.status).toBe("stopped");
  });

  it("22. corrupted session fails safely", () => {
    expect(() =>
      migratePaperSessionRecord({ id: "paper_x", status: "bogus" }),
    ).toThrow(PaperSessionError);
  });

  it("24. SAFE file stays retired", () => {
    expect(fs.existsSync(SAFE)).toBe(false);
  });

  it("resume then activate identity preserved", async () => {
    const started = await startPaperSessionFromStrategy(
      { strategyId, backtestRunId: "bt_keep" },
      opts(),
    );
    const hash = started.strategyHash;
    const params = started.paramsHash;
    await pausePaperSessionService({ sessionId: started.id }, opts());
    const resumed = await resumePaperSessionService(
      { sessionId: started.id },
      opts(),
    );
    expect(resumed.strategyHash).toBe(hash);
    expect(resumed.paramsHash).toBe(params);
    expect(resumed.backtestRunId).toBe("bt_keep");
    expect(resumed.strategyId).toBe(strategyId);
  });
});
