import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import {
  pausePaperSessionService,
  resumePaperSessionService,
  startPaperSessionFromStrategy,
} from "../src/lib/rextora/paper/paperSessionService";
import { getPaperSession, listPaperSessions } from "../src/lib/rextora/paper/paperSessionStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

test("concurrent same-key resume starts the isolated Paper executor once", async () => {
  const strategyStore = installIsolatedStrategyStore();
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-concurrent-resume-"));
  const paperRoot = path.join(dataRoot, "paper-sessions");
  fs.mkdirSync(paperRoot, { recursive: true });
  const keys = ["REXTORA_DATA_DIR", "REXTORA_PAPER_SESSIONS_DIR", "REXTORA_TEST_USE_EXPLICIT_STORE_ROOT"] as const;
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const ownerUserId = "paper-concurrent-resume-owner";
  const options = {
    rootDir: paperRoot,
    manageExecutor: false,
    actor: { userId: ownerUserId, role: "operator" as const },
  };
  let releaseExecutorStart: (() => void) | null = null;
  let executorStartReached: (() => void) | null = null;
  const executorStartGate = new Promise<void>((resolve) => { releaseExecutorStart = resolve; });
  const executorStartSignal = new Promise<void>((resolve) => { executorStartReached = resolve; });

  try {
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
    process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
    ensureStrategyStore();
    const strategy = createStrategy({
      name: "Concurrent same-key Paper resume fixture",
      ownerUserId,
      strategyType: "safe_params",
    });
    const active = await startPaperSessionFromStrategy({
      strategyId: strategy.id,
      idempotencyKey: "concurrent-resume-fixture-start",
    }, options);
    const paused = await pausePaperSessionService({
      sessionId: active.id,
      strategyId: strategy.id,
      idempotencyKey: "concurrent-resume-fixture-pause",
    }, options);
    expect(paused).toMatchObject({ status: "paused", version: active.version + 1, exchangeCalled: false });

    const runtime = await import("../src/lib/rextora/botRuntime");
    const start = vi.spyOn(runtime, "startBotRuntime").mockImplementation(async () => {
      executorStartReached?.();
      await executorStartGate;
      return { ok: true, mode: "PAPER", message: "isolated executor start observed" } as never;
    });
    const resumeInput = {
      sessionId: active.id,
      strategyId: strategy.id,
      idempotencyKey: "one-concurrent-resume-operation",
    };
    const managedOptions = { ...options, manageExecutor: true };
    try {
      const first = resumePaperSessionService(resumeInput, managedOptions);
      await executorStartSignal;
      const second = resumePaperSessionService(resumeInput, managedOptions);
      await Promise.resolve();
      expect(start).toHaveBeenCalledTimes(1);
      releaseExecutorStart?.();
      const [firstResult, secondResult] = await Promise.all([first, second]);

      expect(firstResult).toMatchObject({ id: active.id, ownerUserId, strategyId: strategy.id, status: "active", version: paused.version + 1, exchangeCalled: false });
      expect(secondResult).toEqual(firstResult);
      expect(getPaperSession(active.id, options)).toEqual(firstResult);
      expect(listPaperSessions(options).filter((session) => session.strategyId === strategy.id)).toEqual([firstResult]);
      expect(start).toHaveBeenCalledTimes(1);
      const receiptDirectory = path.join(paperRoot, "lifecycle-idempotency", "resume");
      const receipts = fs.readdirSync(receiptDirectory).filter((name) => name.endsWith(".json"));
      expect(receipts).toHaveLength(1);
      expect(JSON.parse(fs.readFileSync(path.join(receiptDirectory, receipts[0]!), "utf8"))).toMatchObject({
        action: "resume",
        sessionId: active.id,
        ownerHash: expect.any(String),
        requestHash: expect.any(String),
        state: "completed",
        resultVersion: paused.version + 1,
      });
      expect(fs.readdirSync(paperRoot).filter((name) => /order|exchange/i.test(name))).toEqual([]);
    } finally {
      releaseExecutorStart?.();
      start.mockRestore();
    }
  } finally {
    strategyStore.cleanup();
    fs.rmSync(dataRoot, { recursive: true, force: true });
    for (const key of keys) {
      const value = previous[key];
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
