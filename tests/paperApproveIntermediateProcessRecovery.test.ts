import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { getPaperSession, listPaperSessions } from "../src/lib/rextora/paper/paperSessionStore";
import {
  approveAndStartPaperSession,
  pausePaperSessionService,
  preparePaperSessionService,
} from "../src/lib/rextora/paper/paperSessionService";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const startBotRuntimeMock = vi.hoisted(() => vi.fn(async () => ({
  ok: true,
  mode: "PAPER" as const,
  serviceState: "paper" as const,
  message: "isolated Paper runtime start accepted",
})));

vi.mock("../src/lib/rextora/botRuntime", () => ({
  startBotRuntime: startBotRuntimeMock,
}));

const childMode = process.env.REXTORA_PAPER_APPROVE_INTERMEDIATE_CHILD === "1";

if (childMode) {
  test("child exits after approval persists the intermediate ready session", async () => {
    const paperRoot = process.env.REXTORA_PAPER_APPROVE_INTERMEDIATE_ROOT;
    const sessionId = process.env.REXTORA_PAPER_APPROVE_INTERMEDIATE_SESSION_ID;
    const strategyId = process.env.REXTORA_PAPER_APPROVE_INTERMEDIATE_STRATEGY_ID;
    const ownerUserId = process.env.REXTORA_PAPER_APPROVE_INTERMEDIATE_OWNER_ID;
    const idempotencyKey = process.env.REXTORA_PAPER_APPROVE_INTERMEDIATE_KEY;
    const crashBoundary = process.env.REXTORA_PAPER_APPROVE_INTERMEDIATE_BOUNDARY;
    if (!paperRoot || !sessionId || !strategyId || !ownerUserId || !idempotencyKey ||
        (crashBoundary !== "ready" && crashBoundary !== "transitioned" &&
          crashBoundary !== "completed-receipt")) {
      throw new Error("Isolated Paper approval recovery child inputs are incomplete.");
    }

    const executorStartedMarker = process.env.REXTORA_PAPER_APPROVE_INTERMEDIATE_EXECUTOR_MARKER;
    if (crashBoundary === "completed-receipt" && !executorStartedMarker) {
      throw new Error("Isolated Paper executor marker input is incomplete.");
    }
    startBotRuntimeMock.mockImplementation(async () => {
      if (crashBoundary === "completed-receipt") {
        fs.writeFileSync(executorStartedMarker!, "mock Paper executor start returned", { flag: "wx" });
      }
      return {
        ok: true,
        mode: "PAPER" as const,
        serviceState: "paper" as const,
        message: "isolated Paper runtime start accepted",
      };
    });

    const sessionFile = path.join(paperRoot, `${sessionId}.json`);
    const lifecycleDirectory = path.join(paperRoot, "lifecycle-idempotency", "approveAndStart");
    const originalRename = fs.renameSync.bind(fs);
    vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      if (crashBoundary === "ready" && String(newPath) === sessionFile && String(oldPath).endsWith(".tmp")) {
        const candidate = JSON.parse(fs.readFileSync(String(oldPath), "utf8")) as {
          id?: string;
          ownerUserId?: string;
          strategyId?: string;
          status?: string;
          version?: number;
          exchangeCalled?: boolean;
        };
        if (candidate.id === sessionId && candidate.ownerUserId === ownerUserId &&
            candidate.strategyId === strategyId && candidate.status === "ready" &&
            candidate.exchangeCalled === false) {
          // Persist the first approval transition, then hard-exit before the
          // lifecycle operation can persist its terminal active state/receipt.
          originalRename(oldPath, newPath);
          process.reallyExit(86);
        }
      }
      if (crashBoundary === "completed-receipt" &&
          path.dirname(String(newPath)) === lifecycleDirectory && String(newPath).endsWith(".json") &&
          String(oldPath).endsWith(".tmp")) {
        const candidate = JSON.parse(fs.readFileSync(String(oldPath), "utf8")) as {
          action?: string;
          state?: string;
        };
        if (candidate.action === "approveAndStart" && candidate.state === "completed") {
          // The mock executor has returned successfully. Kill the process
          // before the completed receipt becomes canonical, leaving only its
          // fully-written temporary file beside the transitioned receipt.
          process.reallyExit(88);
        }
      }
      const result = originalRename(oldPath, newPath);
      if (crashBoundary === "transitioned" &&
          path.dirname(String(newPath)) === lifecycleDirectory && String(newPath).endsWith(".json")) {
        const candidate = JSON.parse(fs.readFileSync(String(newPath), "utf8")) as {
          action?: string;
          state?: string;
        };
        if (candidate.action === "approveAndStart" && candidate.state === "transitioned") {
          process.reallyExit(87);
        }
      }
      return result;
    });

    await approveAndStartPaperSession({ sessionId, strategyId, idempotencyKey }, {
      rootDir: paperRoot,
      manageExecutor: crashBoundary === "completed-receipt",
      actor: { userId: ownerUserId, role: "operator" },
    });
  });
} else {
  test.each(["ready", "transitioned", "completed-receipt"] as const)(
    "same-key approval recovers the exact session after process loss at %s persistence",
    async (crashBoundary) => {
    startBotRuntimeMock.mockClear();
    const strategyStore = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-approve-intermediate-"));
    const paperRoot = path.join(dataRoot, "paper-sessions");
    fs.mkdirSync(paperRoot, { recursive: true });
    const previousDataRoot = process.env.REXTORA_DATA_DIR;
    const previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const previousExplicitRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    const ownerUserId = "paper-approve-intermediate-owner";
    const idempotencyKey = `approve-after-${crashBoundary}-process-loss`;
    const executorStartedMarker = path.join(dataRoot, "mock-paper-executor-started.marker");

    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      ensureStrategyStore();
      const strategy = createStrategy({
        name: "Paper approval intermediate recovery",
        ownerUserId,
        strategyType: "safe_params",
      });
      const options = {
        rootDir: paperRoot,
        manageExecutor: true,
        actor: { userId: ownerUserId, role: "operator" as const },
      };
      const prepared = preparePaperSessionService({
        strategyId: strategy.id,
        ownerUserId,
        idempotencyKey: "prepare-before-approve-intermediate-crash",
        requireApproval: true,
      }, options);
      expect(prepared.status).toBe("pending_approval");
      const sourceVersion = prepared.version;

      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const child = spawnSync(process.execPath, [
        vitestBin,
        "run",
        "tests/paperApproveIntermediateProcessRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child exits after approval persists the intermediate ready session",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGIES_DIR: strategyStore.root,
          REXTORA_DATA_DIR: dataRoot,
          REXTORA_PAPER_SESSIONS_DIR: paperRoot,
          REXTORA_PAPER_APPROVE_INTERMEDIATE_CHILD: "1",
          REXTORA_PAPER_APPROVE_INTERMEDIATE_ROOT: paperRoot,
          REXTORA_PAPER_APPROVE_INTERMEDIATE_SESSION_ID: prepared.id,
          REXTORA_PAPER_APPROVE_INTERMEDIATE_STRATEGY_ID: strategy.id,
          REXTORA_PAPER_APPROVE_INTERMEDIATE_OWNER_ID: ownerUserId,
          REXTORA_PAPER_APPROVE_INTERMEDIATE_KEY: idempotencyKey,
          REXTORA_PAPER_APPROVE_INTERMEDIATE_BOUNDARY: crashBoundary,
          REXTORA_PAPER_APPROVE_INTERMEDIATE_EXECUTOR_MARKER: executorStartedMarker,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);

      invalidateJsonStoreCache();
      const interrupted = getPaperSession(prepared.id, options);
      expect(interrupted, `${child.stdout}\n${child.stderr}`).toMatchObject({
        id: prepared.id,
        ownerUserId,
        strategyId: strategy.id,
        status: crashBoundary === "ready" ? "ready" : "active",
        version: sourceVersion + (crashBoundary === "ready" ? 1 : 2),
        exchangeCalled: false,
      });
      expect(listPaperSessions(options).filter((session) => session.strategyId === strategy.id)).toHaveLength(1);

      const receiptDirectory = path.join(paperRoot, "lifecycle-idempotency", "approveAndStart");
      const receiptFiles = fs.readdirSync(receiptDirectory).filter((name) => name.endsWith(".json"));
      expect(receiptFiles).toHaveLength(1);
      const receiptFile = path.join(receiptDirectory, receiptFiles[0]!);
      expect(JSON.parse(fs.readFileSync(receiptFile, "utf8"))).toMatchObject({
        action: "approveAndStart",
        sessionId: prepared.id,
        sourceStatus: "pending_approval",
        sourceVersion,
        targetStatus: "active",
        expectedVersion: sourceVersion + 2,
        state: crashBoundary === "ready" ? "in_flight" : "transitioned",
        resultVersion: crashBoundary === "ready" ? null : sourceVersion + 2,
      });
      if (crashBoundary === "completed-receipt") {
        expect(fs.readFileSync(executorStartedMarker, "utf8")).toBe("mock Paper executor start returned");
        const temporaryReceipts = fs.readdirSync(receiptDirectory).filter((name) => name.endsWith(".tmp"));
        expect(temporaryReceipts).toHaveLength(1);
        expect(JSON.parse(fs.readFileSync(path.join(receiptDirectory, temporaryReceipts[0]!), "utf8"))).toMatchObject({
          action: "approveAndStart",
          sessionId: prepared.id,
          state: "completed",
          resultVersion: sourceVersion + 2,
        });
      }

      const recovered = await approveAndStartPaperSession({
        sessionId: prepared.id,
        strategyId: strategy.id,
        idempotencyKey,
      }, options);
      expect(recovered).toMatchObject({
        id: prepared.id,
        ownerUserId,
        strategyId: strategy.id,
        status: "active",
        version: sourceVersion + 2,
        exchangeCalled: false,
      });
      expect(getPaperSession(prepared.id, options)).toEqual(recovered);
      expect(startBotRuntimeMock).toHaveBeenCalledTimes(1);
      if (crashBoundary === "transitioned") {
        expect(recovered.version).toBe(interrupted!.version);
      }
      const replayed = await approveAndStartPaperSession({
        sessionId: prepared.id,
        strategyId: strategy.id,
        idempotencyKey,
      }, options);
      expect(replayed).toEqual(recovered);
      expect(startBotRuntimeMock).toHaveBeenCalledTimes(1);
      expect(listPaperSessions(options).filter((session) => session.strategyId === strategy.id)).toHaveLength(1);
      expect(JSON.parse(fs.readFileSync(receiptFile, "utf8"))).toMatchObject({
        action: "approveAndStart",
        sessionId: prepared.id,
        state: "completed",
        resultVersion: sourceVersion + 2,
      });
      expect(fs.readdirSync(receiptDirectory).filter((name) => name.endsWith(".tmp"))).toEqual([]);
      expect(fs.readdirSync(paperRoot).filter((name) => /order|exchange/i.test(name))).toEqual([]);
    } finally {
      strategyStore.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
      if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previousDataRoot;
      if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
      else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
      if (previousExplicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicitRoot;
      invalidateJsonStoreCache();
    }
    },
    40_000,
  );

  test("a delayed approval-start failure does not overwrite a concurrent pause", async () => {
    startBotRuntimeMock.mockReset();
    const strategyStore = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-approve-pause-race-"));
    const paperRoot = path.join(dataRoot, "paper-sessions");
    fs.mkdirSync(paperRoot, { recursive: true });
    const previousDataRoot = process.env.REXTORA_DATA_DIR;
    const previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const previousExplicitRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    const ownerUserId = "paper-approve-pause-race-owner";
    let resolveStartEntered!: () => void;
    let resolveStartGate!: () => void;
    const startEntered = new Promise<void>((resolve) => { resolveStartEntered = resolve; });
    const startGate = new Promise<void>((resolve) => { resolveStartGate = resolve; });

    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      ensureStrategyStore();
      const strategy = createStrategy({
        name: "Isolated approval pause race",
        ownerUserId,
        strategyType: "safe_params",
      });
      const storeOptions = {
        rootDir: paperRoot,
        manageExecutor: false,
        actor: { userId: ownerUserId, role: "operator" as const },
      };
      const prepared = preparePaperSessionService({
        strategyId: strategy.id,
        ownerUserId,
        idempotencyKey: "prepare-approval-pause-race",
        requireApproval: true,
      }, storeOptions);
      expect(prepared.status).toBe("pending_approval");

      startBotRuntimeMock.mockImplementationOnce(async () => {
        resolveStartEntered();
        await startGate;
        return {
          ok: false,
          mode: "PAPER",
          serviceState: "paper",
          message: "No executable Paper session is active.",
        };
      });

      const approvalResult = approveAndStartPaperSession({
        sessionId: prepared.id,
        strategyId: strategy.id,
        idempotencyKey: "approve-pause-race",
      }, { ...storeOptions, manageExecutor: true }).then(
        () => null,
        (error: unknown) => error,
      );
      await startEntered;

      const paused = await pausePaperSessionService({
        sessionId: prepared.id,
        strategyId: strategy.id,
        idempotencyKey: "pause-during-approval-start",
      }, storeOptions);
      expect(paused).toMatchObject({ status: "paused", exchangeCalled: false });

      resolveStartGate();
      const approvalError = await approvalResult;
      expect(approvalError).toBeInstanceOf(Error);
      expect(getPaperSession(prepared.id, storeOptions)).toMatchObject({
        id: prepared.id,
        ownerUserId,
        strategyId: strategy.id,
        status: "paused",
        exchangeCalled: false,
      });
      expect(fs.readdirSync(paperRoot).filter((name) => /order|exchange/i.test(name))).toEqual([]);
    } finally {
      resolveStartGate();
      startBotRuntimeMock.mockReset();
      startBotRuntimeMock.mockImplementation(async () => ({
        ok: true,
        mode: "PAPER",
        serviceState: "paper",
        message: "isolated Paper runtime start accepted",
      }));
      strategyStore.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
      if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previousDataRoot;
      if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
      else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
      if (previousExplicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicitRoot;
      invalidateJsonStoreCache();
    }
  });

  test("an executor-start failure still fails the unchanged activated session", async () => {
    startBotRuntimeMock.mockReset();
    const strategyStore = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-approve-start-failure-"));
    const paperRoot = path.join(dataRoot, "paper-sessions");
    fs.mkdirSync(paperRoot, { recursive: true });
    const previousDataRoot = process.env.REXTORA_DATA_DIR;
    const previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const previousExplicitRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    const ownerUserId = "paper-approve-start-failure-owner";

    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      ensureStrategyStore();
      const strategy = createStrategy({
        name: "Isolated Paper executor start failure",
        ownerUserId,
        strategyType: "safe_params",
      });
      const storeOptions = {
        rootDir: paperRoot,
        manageExecutor: false,
        actor: { userId: ownerUserId, role: "operator" as const },
      };
      const prepared = preparePaperSessionService({
        strategyId: strategy.id,
        ownerUserId,
        idempotencyKey: "prepare-executor-start-failure",
        requireApproval: true,
      }, storeOptions);
      startBotRuntimeMock.mockImplementationOnce(async () => ({
        ok: false,
        mode: "PAPER",
        serviceState: "paper",
        message: "Isolated executor startup failure.",
      }));

      await expect(approveAndStartPaperSession({
        sessionId: prepared.id,
        strategyId: strategy.id,
        idempotencyKey: "approve-executor-start-failure",
      }, { ...storeOptions, manageExecutor: true })).rejects.toThrow("Isolated executor startup failure.");

      expect(getPaperSession(prepared.id, storeOptions)).toMatchObject({
        id: prepared.id,
        ownerUserId,
        strategyId: strategy.id,
        status: "failed",
        exchangeCalled: false,
        lastError: "Isolated executor startup failure.",
      });
    } finally {
      startBotRuntimeMock.mockReset();
      startBotRuntimeMock.mockImplementation(async () => ({
        ok: true,
        mode: "PAPER",
        serviceState: "paper",
        message: "isolated Paper runtime start accepted",
      }));
      strategyStore.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
      if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previousDataRoot;
      if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
      else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
      if (previousExplicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicitRoot;
      invalidateJsonStoreCache();
    }
  });
}
