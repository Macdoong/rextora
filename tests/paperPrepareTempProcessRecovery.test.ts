import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createStrategy, ensureStrategyStore, getPaperActiveStrategy, getStrategyById } from "../src/lib/rextora/strategy/strategyStore";
import { getPaperSession, listPaperSessions } from "../src/lib/rextora/paper/paperSessionStore";
import { preparePaperSessionService } from "../src/lib/rextora/paper/paperSessionService";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const childMode = process.env.REXTORA_PAPER_PREP_TEMP_CHILD;

if (childMode === "replacement-boundary") {
  test("child exits after replacing the current Paper session and persisting the new selection", () => {
    const paperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const strategyRoot = process.env.REXTORA_STRATEGIES_DIR;
    const strategyId = process.env.REXTORA_PAPER_PREP_TEMP_STRATEGY_ID;
    const previousSessionId = process.env.REXTORA_PAPER_PREP_TEMP_PREVIOUS_SESSION_ID;
    const ownerUserId = process.env.REXTORA_PAPER_PREP_TEMP_OWNER_ID;
    const idempotencyKey = process.env.REXTORA_PAPER_PREP_TEMP_KEY;
    if (!paperRoot || !strategyRoot || !strategyId || !previousSessionId || !ownerUserId || !idempotencyKey) {
      throw new Error("Isolated Paper replacement-boundary child inputs are incomplete.");
    }

    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      const target = String(newPath);
      if (path.dirname(target) === strategyRoot && path.basename(target) === "index.json") {
        originalRename(oldPath, newPath);
        const index = JSON.parse(fs.readFileSync(target, "utf8")) as {
          strategies?: Array<{ id?: string; paperActive?: boolean }>;
        };
        const candidate = index.strategies?.find((row) => row.id === strategyId);
        const previousPath = path.join(paperRoot, `${previousSessionId}.json`);
        const previous = JSON.parse(fs.readFileSync(previousPath, "utf8")) as { status?: string };
        const sessionFiles = fs.readdirSync(paperRoot).filter((name) => /^paper_[a-f0-9-]{36}\.json$/i.test(name));
        if (candidate?.paperActive === true && previous.status === "stopped" && sessionFiles.length === 1) {
          // The old session and new strategy selection are durable, while the
          // exact receipt-reserved replacement session has not been written.
          process.reallyExit(88);
        }
        return;
      }
      return originalRename(oldPath, newPath);
    });

    preparePaperSessionService({
      strategyId,
      ownerUserId,
      idempotencyKey,
      requireApproval: true,
    }, {
      rootDir: paperRoot,
      manageExecutor: false,
      actor: { userId: ownerUserId, role: "operator" },
    });
    renameSpy.mockRestore();
  });
} else if (childMode === "writer") {
  test("child interrupts the exact reserved Paper session atomic rename", async () => {
    const paperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const strategyId = process.env.REXTORA_PAPER_PREP_TEMP_STRATEGY_ID;
    const ownerUserId = process.env.REXTORA_PAPER_PREP_TEMP_OWNER_ID;
    const idempotencyKey = process.env.REXTORA_PAPER_PREP_TEMP_KEY;
    if (!paperRoot || !strategyId || !ownerUserId || !idempotencyKey) {
      throw new Error("Isolated Paper temp-recovery child inputs are incomplete.");
    }

    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      const target = String(newPath);
      if (path.dirname(target) === paperRoot &&
          /^paper_[a-f0-9-]{36}\.json$/i.test(path.basename(target))) {
        const pending = JSON.parse(fs.readFileSync(String(oldPath), "utf8")) as {
          strategyId?: string;
          status?: string;
        };
        if (pending.strategyId === strategyId && pending.status === "pending_approval") {
          // Terminate only the nested isolated worker while the exact session
          // payload is still in .tmp and before the target JSON is committed.
          process.reallyExit(86);
        }
      }
      return originalRename(oldPath, newPath);
    });

    await preparePaperSessionService({
      strategyId,
      ownerUserId,
      idempotencyKey,
      requireApproval: true,
    }, {
      rootDir: paperRoot,
      manageExecutor: false,
      actor: { userId: ownerUserId, role: "operator" },
    });
    renameSpy.mockRestore();

    const tempFiles = fs.readdirSync(paperRoot).filter((file) => /^paper_[a-f0-9-]{36}\.json\.tmp$/i.test(file));
    if (tempFiles.length !== 1) throw new Error(`Expected one reserved session temp, got ${tempFiles.length}.`);
  });
} else if (childMode === "recovery") {
  test("child terminates after promoting a verified Paper temp but before indexing it", () => {
    const paperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const strategyId = process.env.REXTORA_PAPER_PREP_TEMP_STRATEGY_ID;
    const ownerUserId = process.env.REXTORA_PAPER_PREP_TEMP_OWNER_ID;
    const idempotencyKey = process.env.REXTORA_PAPER_PREP_TEMP_KEY;
    if (!paperRoot || !strategyId || !ownerUserId || !idempotencyKey) {
      throw new Error("Isolated Paper temp-recovery child inputs are incomplete.");
    }

    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      const source = String(oldPath);
      const target = String(newPath);
      if (path.dirname(target) === paperRoot &&
          /^paper_[a-f0-9-]{36}\.json$/i.test(path.basename(target)) &&
          source === `${target}.tmp`) {
        const pending = JSON.parse(fs.readFileSync(source, "utf8")) as {
          strategyId?: string;
          ownerUserId?: string;
          status?: string;
          exchangeCalled?: boolean;
        };
        if (pending.strategyId === strategyId && pending.ownerUserId === ownerUserId &&
            pending.status === "pending_approval" && pending.exchangeCalled === false) {
          originalRename(oldPath, newPath);
          // Model process death after the exact temp is promoted, but before
          // recoverExactPreparedPaperSessionTemp can persist its index row.
          process.reallyExit(87);
        }
      }
      return originalRename(oldPath, newPath);
    });

    preparePaperSessionService({
      strategyId,
      ownerUserId,
      idempotencyKey,
      requireApproval: true,
    }, {
      rootDir: paperRoot,
      manageExecutor: false,
      actor: { userId: ownerUserId, role: "operator" },
    });
    renameSpy.mockRestore();
  });
} else if (childMode === "completion-receipt") {
  test("child exits after the session is durable but before the completion receipt is committed", () => {
    const paperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const strategyId = process.env.REXTORA_PAPER_PREP_TEMP_STRATEGY_ID;
    const ownerUserId = process.env.REXTORA_PAPER_PREP_TEMP_OWNER_ID;
    const idempotencyKey = process.env.REXTORA_PAPER_PREP_TEMP_KEY;
    if (!paperRoot || !strategyId || !ownerUserId || !idempotencyKey) {
      throw new Error("Paper completion-receipt child inputs are incomplete.");
    }

    const receiptDir = path.join(paperRoot, "direct-prepare-idempotency");
    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      const source = String(oldPath);
      const target = String(newPath);
      if (path.dirname(target) === receiptDir && target.endsWith(".json")) {
        const pending = JSON.parse(fs.readFileSync(source, "utf8")) as {
          ownerId?: string;
          requestHash?: string;
          sessionId?: string | null;
          state?: string;
        };
        if (pending.ownerId === ownerUserId && pending.sessionId && pending.state === "completed") {
          const sessionPath = path.join(paperRoot, `${pending.sessionId}.json`);
          const session = JSON.parse(fs.readFileSync(sessionPath, "utf8")) as {
            ownerUserId?: string;
            strategyId?: string;
            status?: string;
            mode?: string;
            exchangeCalled?: boolean;
          };
          if (
            session.ownerUserId === ownerUserId && session.strategyId === strategyId &&
            session.status === "pending_approval" && session.mode === "paper" &&
            session.exchangeCalled === false
          ) {
            // The canonical in-flight receipt and complete pending session are
            // durable; terminate the isolated writer before completion receipt
            // rename so the parent must recover across a real process boundary.
            process.reallyExit(89);
          }
        }
      }
      return originalRename(oldPath, newPath);
    });

    preparePaperSessionService({
      strategyId,
      ownerUserId,
      idempotencyKey,
      requireApproval: true,
    }, {
      rootDir: paperRoot,
      manageExecutor: false,
      actor: { userId: ownerUserId, role: "operator" },
    });
    renameSpy.mockRestore();
  });
} else {
  test("same-key retry recovers a replacement prepare interrupted after old-session stop and strategy selection", () => {
    const store = installIsolatedStrategyStore();
    const paperRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-replacement-boundary-"));
    const previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const previousExplicitRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    try {
      process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      ensureStrategyStore();
      const ownerUserId = "paper-replacement-boundary-owner";
      const previousStrategy = createStrategy({
        name: "Paper session replaced at crash boundary",
        ownerUserId,
        strategyType: "safe_params",
      });
      const replacementStrategy = createStrategy({
        name: "Paper replacement crash recovery target",
        ownerUserId,
        strategyType: "safe_params",
      });
      const previousSession = preparePaperSessionService({
        strategyId: previousStrategy.id,
        ownerUserId,
        idempotencyKey: "paper-replacement-boundary-original",
        requireApproval: true,
      }, {
        rootDir: paperRoot,
        manageExecutor: false,
        actor: { userId: ownerUserId, role: "operator" },
      });
      expect(previousSession.status).toBe("pending_approval");
      expect(getPaperActiveStrategy()?.id).toBe(previousStrategy.id);

      const idempotencyKey = "paper-replacement-boundary-same-key";
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const child = spawnSync(process.execPath, [
        vitestBin,
        "run",
        "tests/paperPrepareTempProcessRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child exits after replacing the current Paper session and persisting the new selection",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGIES_DIR: store.root,
          REXTORA_PAPER_SESSIONS_DIR: paperRoot,
          REXTORA_PAPER_PREP_TEMP_CHILD: "replacement-boundary",
          REXTORA_PAPER_PREP_TEMP_STRATEGY_ID: replacementStrategy.id,
          REXTORA_PAPER_PREP_TEMP_PREVIOUS_SESSION_ID: previousSession.id,
          REXTORA_PAPER_PREP_TEMP_OWNER_ID: ownerUserId,
          REXTORA_PAPER_PREP_TEMP_KEY: idempotencyKey,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);

      const receiptDir = path.join(paperRoot, "direct-prepare-idempotency");
      const receipts = fs.readdirSync(receiptDir).filter((name) => name.endsWith(".json"));
      expect(receipts).toHaveLength(2);
      const replacementReceipt = receipts
        .map((name) => JSON.parse(fs.readFileSync(path.join(receiptDir, name), "utf8")) as {
          ownerId?: string;
          state?: string;
          sessionId?: string | null;
        })
        .find((receipt) => receipt.ownerId === ownerUserId && receipt.state === "in_flight" && receipt.sessionId);
      expect(replacementReceipt?.sessionId).toMatch(/^paper_[a-f0-9-]{36}$/i);
      const reservedSessionId = replacementReceipt!.sessionId!;
      expect(fs.existsSync(path.join(paperRoot, `${reservedSessionId}.json`))).toBe(false);
      expect(getPaperSession(previousSession.id)?.status).toBe("stopped");
      expect(listPaperSessions().map((session) => session.id)).toEqual([previousSession.id]);
      expect(getPaperActiveStrategy()?.id).toBe(replacementStrategy.id);
      expect(getStrategyById(replacementStrategy.id)?.paperActive).toBe(true);
      expect(getStrategyById(previousStrategy.id)?.paperActive).toBe(false);

      expect(() => preparePaperSessionService({
        strategyId: replacementStrategy.id,
        ownerUserId,
        idempotencyKey,
        requireApproval: false,
      }, {
        rootDir: paperRoot,
        manageExecutor: false,
        actor: { userId: ownerUserId, role: "operator" },
      })).toThrowError(expect.objectContaining({ code: "IDEMPOTENCY_KEY_CONFLICT" }));
      expect(() => preparePaperSessionService({
        strategyId: replacementStrategy.id,
        ownerUserId: "different-owner",
        idempotencyKey,
        requireApproval: true,
      }, {
        rootDir: paperRoot,
        manageExecutor: false,
        actor: { userId: "different-owner", role: "operator" },
      })).toThrowError(expect.objectContaining({ code: "STRATEGY_ACCESS_DENIED" }));
      expect(listPaperSessions().map((session) => session.id)).toEqual([previousSession.id]);

      invalidateJsonStoreCache();
      const recovered = preparePaperSessionService({
        strategyId: replacementStrategy.id,
        ownerUserId,
        idempotencyKey,
        requireApproval: true,
      }, {
        rootDir: paperRoot,
        manageExecutor: false,
        actor: { userId: ownerUserId, role: "operator" },
      });
      expect(recovered).toMatchObject({
        id: reservedSessionId,
        ownerUserId,
        strategyId: replacementStrategy.id,
        status: "pending_approval",
        mode: "paper",
        exchangeCalled: false,
      });
      expect(getPaperSession(previousSession.id)?.status).toBe("stopped");
      expect(listPaperSessions().map((session) => session.id).sort())
        .toEqual([previousSession.id, reservedSessionId].sort());
      expect(fs.readdirSync(paperRoot).filter((name) => /^paper_[a-f0-9-]{36}\.json$/i.test(name)))
        .toHaveLength(2);
      expect(getPaperActiveStrategy()?.id).toBe(replacementStrategy.id);
      expect(getStrategyById(replacementStrategy.id)?.paperActive).toBe(true);
      expect(getStrategyById(previousStrategy.id)?.paperActive).toBe(false);
      const completedReceipts = fs.readdirSync(receiptDir)
        .filter((name) => name.endsWith(".json"))
        .map((name) => JSON.parse(fs.readFileSync(path.join(receiptDir, name), "utf8")) as {
          ownerId?: string;
          state?: string;
          sessionId?: string | null;
        })
        .filter((receipt) => receipt.ownerId === ownerUserId && receipt.state === "completed");
      expect(completedReceipts).toHaveLength(2);
      expect(completedReceipts.map((receipt) => receipt.sessionId).sort())
        .toEqual([previousSession.id, reservedSessionId].sort());
    } finally {
      if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
      else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
      if (previousExplicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicitRoot;
      store.cleanup();
      fs.rmSync(paperRoot, { recursive: true, force: true });
      invalidateJsonStoreCache();
    }
  }, 30_000);

  test("same-key Paper prepare recovers the exact temp record after the writer process exits", () => {
    const store = installIsolatedStrategyStore();
    const paperRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-temp-process-recovery-"));
    const previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const previousExplicitRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    try {
      process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      ensureStrategyStore();
      const ownerUserId = "paper-temp-process-owner";
      const originalStrategy = createStrategy({
        name: "Existing Paper session before child interruption",
        ownerUserId,
        strategyType: "safe_params",
      });
      const replacementStrategy = createStrategy({
        name: "Replacement Paper strategy after child interruption",
        ownerUserId,
        strategyType: "safe_params",
      });
      const existing = preparePaperSessionService({
        strategyId: originalStrategy.id,
        ownerUserId,
        idempotencyKey: "initial-owner-paper-session",
        requireApproval: true,
      }, {
        rootDir: paperRoot,
        manageExecutor: false,
        actor: { userId: ownerUserId, role: "operator" },
      });
      const idempotencyKey = "replacement-paper-temp-child-recovery";
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const child = spawnSync(process.execPath, [
        vitestBin,
        "run",
        "tests/paperPrepareTempProcessRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child interrupts the exact reserved Paper session atomic rename",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGIES_DIR: store.root,
          REXTORA_PAPER_SESSIONS_DIR: paperRoot,
          REXTORA_PAPER_PREP_TEMP_CHILD: "writer",
          REXTORA_PAPER_PREP_TEMP_STRATEGY_ID: replacementStrategy.id,
          REXTORA_PAPER_PREP_TEMP_OWNER_ID: ownerUserId,
          REXTORA_PAPER_PREP_TEMP_KEY: idempotencyKey,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);

      const tempFiles = fs.readdirSync(paperRoot).filter((file) => /^paper_[a-f0-9-]{36}\.json\.tmp$/i.test(file));
      expect(tempFiles).toHaveLength(1);
      const recoveredId = tempFiles[0]!.slice(0, -".json.tmp".length);
      expect(fs.existsSync(path.join(paperRoot, `${recoveredId}.json`))).toBe(false);
      const interruptedRecord = JSON.parse(fs.readFileSync(path.join(paperRoot, `${recoveredId}.json.tmp`), "utf8")) as {
        id?: string;
        ownerUserId?: string;
        strategyId?: string;
        status?: string;
        exchangeCalled?: boolean;
      };
      expect(interruptedRecord).toMatchObject({
        id: recoveredId,
        ownerUserId,
        strategyId: replacementStrategy.id,
        status: "pending_approval",
        exchangeCalled: false,
      });
      expect(getPaperSession(existing.id)?.status).toBe("stopped");
      expect(listPaperSessions().map((session) => session.id)).toEqual([existing.id]);
      invalidateJsonStoreCache();
      expect(getPaperActiveStrategy()?.id).toBe(replacementStrategy.id);

      const recoveryChild = spawnSync(process.execPath, [
        vitestBin,
        "run",
        "tests/paperPrepareTempProcessRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child terminates after promoting a verified Paper temp but before indexing it",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGIES_DIR: store.root,
          REXTORA_PAPER_SESSIONS_DIR: paperRoot,
          REXTORA_PAPER_PREP_TEMP_CHILD: "recovery",
          REXTORA_PAPER_PREP_TEMP_STRATEGY_ID: replacementStrategy.id,
          REXTORA_PAPER_PREP_TEMP_OWNER_ID: ownerUserId,
          REXTORA_PAPER_PREP_TEMP_KEY: idempotencyKey,
        },
      });
      expect(recoveryChild.status, `${recoveryChild.stdout}\n${recoveryChild.stderr}`).toBe(1);
      expect(`${recoveryChild.stdout}\n${recoveryChild.stderr}`)
        .toMatch(/Worker (?:forks|threads) emitted error/);
      const promotedRecords = fs.readdirSync(paperRoot)
        .filter((file) => /^paper_[a-f0-9-]{36}\.json$/i.test(file))
        .map((file) => JSON.parse(fs.readFileSync(path.join(paperRoot, file), "utf8")) as {
          id: string;
          ownerUserId: string;
          strategyId: string;
          status: string;
          exchangeCalled: boolean;
        })
        .filter((session) => session.strategyId === replacementStrategy.id);
      expect(promotedRecords).toHaveLength(1);
      expect(promotedRecords[0]).toMatchObject({
        id: recoveredId,
        ownerUserId,
        strategyId: replacementStrategy.id,
        status: "pending_approval",
        exchangeCalled: false,
      });
      const indexBeforeRetry = JSON.parse(fs.readFileSync(path.join(paperRoot, "index.json"), "utf8")) as {
        sessions?: Array<{ id?: string; strategyId?: string }>;
      };
      expect(indexBeforeRetry.sessions?.map((row) => row.id)).toEqual([existing.id]);
      expect(fs.existsSync(path.join(paperRoot, `${recoveredId}.json.tmp`))).toBe(false);

      invalidateJsonStoreCache();

      const recovered = preparePaperSessionService({
        strategyId: replacementStrategy.id,
        ownerUserId,
        idempotencyKey,
        requireApproval: true,
      }, {
        rootDir: paperRoot,
        manageExecutor: false,
        actor: { userId: ownerUserId, role: "operator" },
      });
      expect(recovered).toMatchObject({
        id: recoveredId,
        ownerUserId,
        strategyId: replacementStrategy.id,
        status: "pending_approval",
        exchangeCalled: false,
      });
      expect(getPaperSession(existing.id)?.status).toBe("stopped");
      expect(listPaperSessions().map((session) => session.id).sort()).toEqual([existing.id, recoveredId].sort());
      expect(fs.existsSync(path.join(paperRoot, `${recoveredId}.json.tmp`))).toBe(false);
      expect(getPaperActiveStrategy()?.id).toBe(replacementStrategy.id);
    } finally {
      if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
      else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
      if (previousExplicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicitRoot;
      store.cleanup();
      fs.rmSync(paperRoot, { recursive: true, force: true });
      invalidateJsonStoreCache();
    }
  }, 30_000);

  test("same-key retry recovers a durable pending session after process loss before completion receipt", () => {
    const store = installIsolatedStrategyStore();
    const paperRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-completion-receipt-recovery-"));
    const previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const previousExplicitRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    try {
      process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      ensureStrategyStore();
      const ownerUserId = "paper-completion-receipt-owner";
      const strategy = createStrategy({
        name: "Durable pending Paper session before receipt completion",
        ownerUserId,
        strategyType: "safe_params",
      });
      const idempotencyKey = "approval-step:completion-receipt-crash";
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const child = spawnSync(process.execPath, [
        vitestBin,
        "run",
        "tests/paperPrepareTempProcessRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child exits after the session is durable but before the completion receipt is committed",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGIES_DIR: store.root,
          REXTORA_PAPER_SESSIONS_DIR: paperRoot,
          REXTORA_PAPER_PREP_TEMP_CHILD: "completion-receipt",
          REXTORA_PAPER_PREP_TEMP_STRATEGY_ID: strategy.id,
          REXTORA_PAPER_PREP_TEMP_OWNER_ID: ownerUserId,
          REXTORA_PAPER_PREP_TEMP_KEY: idempotencyKey,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);

      const sessionFiles = fs.readdirSync(paperRoot)
        .filter((file) => /^paper_[a-f0-9-]{36}\.json$/i.test(file));
      expect(sessionFiles).toHaveLength(1);
      const durableSession = JSON.parse(fs.readFileSync(path.join(paperRoot, sessionFiles[0]!), "utf8")) as {
        id: string;
        ownerUserId: string;
        strategyId: string;
        strategyHash?: string;
        paramsHash?: string;
        status: string;
        mode: string;
        exchangeCalled: boolean;
      };
      expect(durableSession).toMatchObject({
        id: sessionFiles[0]!.slice(0, -".json".length),
        ownerUserId,
        strategyId: strategy.id,
        strategyHash: strategy.strategyHash,
        paramsHash: strategy.paramsHash,
        status: "pending_approval",
        mode: "paper",
        exchangeCalled: false,
      });
      const receiptDir = path.join(paperRoot, "direct-prepare-idempotency");
      const receiptFiles = fs.readdirSync(receiptDir).filter((file) => file.endsWith(".json"));
      expect(receiptFiles).toHaveLength(1);
      const inFlightReceipt = JSON.parse(fs.readFileSync(path.join(receiptDir, receiptFiles[0]!), "utf8")) as {
        ownerId: string;
        requestHash: string;
        sessionId: string;
        state: string;
      };
      expect(inFlightReceipt).toMatchObject({
        ownerId: ownerUserId,
        sessionId: durableSession.id,
        state: "in_flight",
      });
      expect(inFlightReceipt.requestHash).toMatch(/^[a-f0-9]{64}$/);
      expect(getPaperSession(durableSession.id)).toMatchObject({ status: "pending_approval", exchangeCalled: false });
      expect(listPaperSessions().map((session) => session.id)).toEqual([durableSession.id]);

      invalidateJsonStoreCache();
      const replay = preparePaperSessionService({
        strategyId: strategy.id,
        ownerUserId,
        idempotencyKey,
        requireApproval: true,
      }, {
        rootDir: paperRoot,
        manageExecutor: false,
        actor: { userId: ownerUserId, role: "operator" },
      });
      expect(replay.id).toBe(durableSession.id);
      expect(listPaperSessions().map((session) => session.id)).toEqual([durableSession.id]);
      const completedReceipt = JSON.parse(fs.readFileSync(path.join(receiptDir, receiptFiles[0]!), "utf8")) as {
        ownerId: string;
        requestHash: string;
        sessionId: string;
        state: string;
      };
      expect(completedReceipt).toEqual({
        ...inFlightReceipt,
        state: "completed",
        completedAt: expect.any(String),
      });
      expect(getPaperSession(durableSession.id)).toMatchObject({
        status: "pending_approval",
        mode: "paper",
        exchangeCalled: false,
      });
    } finally {
      if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
      else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
      if (previousExplicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicitRoot;
      store.cleanup();
      fs.rmSync(paperRoot, { recursive: true, force: true });
      invalidateJsonStoreCache();
    }
  }, 30_000);
}
