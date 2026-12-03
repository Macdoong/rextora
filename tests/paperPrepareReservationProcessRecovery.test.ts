import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { getPaperSession, listPaperSessions } from "../src/lib/rextora/paper/paperSessionStore";
import { preparePaperSessionService } from "../src/lib/rextora/paper/paperSessionService";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const childMode = process.env.REXTORA_PAPER_PREP_RESERVATION_CHILD === "1";

if (childMode) {
  test("child terminates after flushing the reservation temp but before its atomic rename", () => {
    const paperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const strategyId = process.env.REXTORA_PAPER_PREP_RESERVATION_STRATEGY_ID;
    const ownerUserId = process.env.REXTORA_PAPER_PREP_RESERVATION_OWNER_ID;
    const idempotencyKey = process.env.REXTORA_PAPER_PREP_RESERVATION_KEY;
    if (!paperRoot || !strategyId || !ownerUserId || !idempotencyKey) {
      throw new Error("Isolated Paper reservation-temp child inputs are incomplete.");
    }

    const receiptDir = path.join(paperRoot, "direct-prepare-idempotency");
    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      const target = String(newPath);
      if (path.dirname(target) === receiptDir && target.endsWith(".json")) {
        const receipt = JSON.parse(fs.readFileSync(String(oldPath), "utf8")) as {
          ownerId?: string;
          state?: string;
          sessionId?: string | null;
        };
        if (receipt.ownerId === ownerUserId && receipt.state === "in_flight" && receipt.sessionId) {
          // The receipt temp is already fsynced; leave the target absent and
          // terminate before rename, simulating loss at the atomic boundary.
          process.reallyExit(86);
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

  test("child terminates immediately after the durable prepare reservation", () => {
    const paperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const strategyId = process.env.REXTORA_PAPER_PREP_RESERVATION_STRATEGY_ID;
    const ownerUserId = process.env.REXTORA_PAPER_PREP_RESERVATION_OWNER_ID;
    const idempotencyKey = process.env.REXTORA_PAPER_PREP_RESERVATION_KEY;
    if (!paperRoot || !strategyId || !ownerUserId || !idempotencyKey) {
      throw new Error("Isolated Paper reservation child inputs are incomplete.");
    }

    const receiptDir = path.join(paperRoot, "direct-prepare-idempotency");
    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      const target = String(newPath);
      if (path.dirname(target) === receiptDir && target.endsWith(".json")) {
        const receipt = JSON.parse(fs.readFileSync(String(oldPath), "utf8")) as {
          ownerId?: string;
          state?: string;
          sessionId?: string | null;
        };
        if (receipt.ownerId === ownerUserId && receipt.state === "in_flight" && receipt.sessionId) {
          originalRename(oldPath, newPath);
          // The request identity and reserved session ID are durably committed.
          // Exit before prepareValidatedSession can create a temp or session file.
          process.reallyExit(86);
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
  test("same-key retry reuses an fsynced reservation temp after process loss before receipt rename", () => {
    const strategyStore = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-reservation-temp-recovery-"));
    const paperRoot = path.join(dataRoot, "paper-sessions");
    fs.mkdirSync(paperRoot, { recursive: true });
    const previousDataRoot = process.env.REXTORA_DATA_DIR;
    const previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const previousExplicitRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    const ownerUserId = "paper-reservation-temp-recovery-owner";
    const idempotencyKey = "paper-reservation-temp-before-rename";

    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      ensureStrategyStore();
      const strategy = createStrategy({
        name: "Paper reservation temp recovery strategy",
        ownerUserId,
        strategyType: "safe_params",
      });

      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const child = spawnSync(process.execPath, [
        vitestBin,
        "run",
        "tests/paperPrepareReservationProcessRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child terminates after flushing the reservation temp but before its atomic rename",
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
          REXTORA_PAPER_PREP_RESERVATION_CHILD: "1",
          REXTORA_PAPER_PREP_RESERVATION_STRATEGY_ID: strategy.id,
          REXTORA_PAPER_PREP_RESERVATION_OWNER_ID: ownerUserId,
          REXTORA_PAPER_PREP_RESERVATION_KEY: idempotencyKey,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);

      const receiptDir = path.join(paperRoot, "direct-prepare-idempotency");
      const receiptTemps = fs.readdirSync(receiptDir).filter((name) => name.endsWith(".tmp"));
      expect(receiptTemps).toHaveLength(1);
      const tempPath = path.join(receiptDir, receiptTemps[0]!);
      const interruptedReceipt = JSON.parse(fs.readFileSync(tempPath, "utf8")) as {
        ownerId?: string;
        state?: string;
        sessionId?: string | null;
        requestHash?: string;
      };
      expect(interruptedReceipt).toMatchObject({ ownerId: ownerUserId, state: "in_flight" });
      expect(interruptedReceipt.requestHash).toMatch(/^[a-f0-9]{64}$/);
      const reservedId = interruptedReceipt.sessionId!;
      expect(reservedId).toMatch(/^paper_[a-f0-9-]{36}$/i);
      expect(fs.existsSync(path.join(receiptDir, receiptTemps[0]!.replace(/\.\d+\.[^.]+\.tmp$/, "")))).toBe(false);
      expect(fs.existsSync(path.join(paperRoot, `${reservedId}.json`))).toBe(false);
      expect(fs.existsSync(path.join(paperRoot, `${reservedId}.json.tmp`))).toBe(false);
      expect(listPaperSessions({ rootDir: paperRoot })).toEqual([]);

      expect(() => preparePaperSessionService({
        strategyId: strategy.id,
        ownerUserId,
        idempotencyKey,
        requireApproval: false,
      }, {
        rootDir: paperRoot,
        manageExecutor: false,
        actor: { userId: ownerUserId, role: "operator" },
      })).toThrowError(expect.objectContaining({ code: "IDEMPOTENCY_KEY_CONFLICT" }));
      expect(fs.existsSync(tempPath)).toBe(true);
      expect(fs.existsSync(path.join(paperRoot, `${reservedId}.json`))).toBe(false);
      const exactReceiptBytes = fs.readFileSync(tempPath);
      fs.writeFileSync(tempPath, "{ malformed interrupted receipt");
      expect(() => preparePaperSessionService({
        strategyId: strategy.id,
        ownerUserId,
        idempotencyKey,
        requireApproval: true,
      }, {
        rootDir: paperRoot,
        manageExecutor: false,
        actor: { userId: ownerUserId, role: "operator" },
      })).toThrowError(expect.objectContaining({ code: "IDEMPOTENCY_OUTCOME_UNKNOWN" }));
      expect(fs.existsSync(tempPath)).toBe(true);
      expect(fs.existsSync(path.join(paperRoot, `${reservedId}.json`))).toBe(false);
      expect(listPaperSessions({ rootDir: paperRoot })).toEqual([]);
      fs.writeFileSync(tempPath, exactReceiptBytes);

      const recovered = preparePaperSessionService({
        strategyId: strategy.id,
        ownerUserId,
        idempotencyKey,
        requireApproval: true,
      }, {
        rootDir: paperRoot,
        manageExecutor: false,
        actor: { userId: ownerUserId, role: "operator" },
      });

      expect(recovered).toMatchObject({
        id: reservedId,
        sessionId: reservedId,
        ownerUserId,
        strategyId: strategy.id,
        status: "pending_approval",
        exchangeCalled: false,
      });
      expect(listPaperSessions({ rootDir: paperRoot }).map((session) => session.id)).toEqual([reservedId]);
      expect(fs.readdirSync(receiptDir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
      const committedReceipt = fs.readdirSync(receiptDir).filter((name) => name.endsWith(".json"));
      expect(committedReceipt).toHaveLength(1);
      expect(JSON.parse(fs.readFileSync(path.join(receiptDir, committedReceipt[0]!), "utf8"))).toMatchObject({
        ownerId: ownerUserId,
        state: "completed",
        sessionId: reservedId,
      });
      expect(fs.existsSync(path.join(paperRoot, "order-ledger.json"))).toBe(false);
    } finally {
      if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previousDataRoot;
      if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
      else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
      if (previousExplicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicitRoot;
      strategyStore.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
      invalidateJsonStoreCache();
    }
  }, 40_000);

  test("same-key retry recovers the reserved session ID after process loss before session persistence", () => {
    const strategyStore = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-reservation-process-recovery-"));
    const paperRoot = path.join(dataRoot, "paper-sessions");
    fs.mkdirSync(paperRoot, { recursive: true });
    const previousDataRoot = process.env.REXTORA_DATA_DIR;
    const previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const previousExplicitRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    const ownerUserId = "paper-reservation-recovery-owner";
    const idempotencyKey = "paper-reservation-before-session-write";

    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      ensureStrategyStore();
      const ownerStrategy = createStrategy({
        name: "Paper reservation recovery strategy",
        ownerUserId,
        strategyType: "safe_params",
      });
      const otherOwnerStrategy = createStrategy({
        name: "Other owner Paper reservation strategy",
        ownerUserId: "paper-reservation-other-owner",
        strategyType: "safe_params",
      });

      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const child = spawnSync(process.execPath, [
        vitestBin,
        "run",
        "tests/paperPrepareReservationProcessRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child terminates immediately after the durable prepare reservation",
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
          REXTORA_PAPER_PREP_RESERVATION_CHILD: "1",
          REXTORA_PAPER_PREP_RESERVATION_STRATEGY_ID: ownerStrategy.id,
          REXTORA_PAPER_PREP_RESERVATION_OWNER_ID: ownerUserId,
          REXTORA_PAPER_PREP_RESERVATION_KEY: idempotencyKey,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);

      const receiptDir = path.join(paperRoot, "direct-prepare-idempotency");
      const receiptFiles = fs.readdirSync(receiptDir).filter((name) => name.endsWith(".json"));
      expect(receiptFiles).toHaveLength(1);
      const receipt = JSON.parse(fs.readFileSync(path.join(receiptDir, receiptFiles[0]!), "utf8")) as {
        ownerId?: string;
        requestHash?: string;
        state?: string;
        sessionId?: string | null;
      };
      expect(receipt).toMatchObject({
        ownerId: ownerUserId,
        state: "in_flight",
      });
      expect(receipt.requestHash).toMatch(/^[a-f0-9]{64}$/);
      expect(receipt.sessionId).toMatch(/^paper_[a-f0-9-]{36}$/i);
      const reservedId = receipt.sessionId!;
      expect(fs.existsSync(path.join(paperRoot, `${reservedId}.json`))).toBe(false);
      expect(fs.existsSync(path.join(paperRoot, `${reservedId}.json.tmp`))).toBe(false);
      expect(listPaperSessions({ rootDir: paperRoot })).toEqual([]);

      invalidateJsonStoreCache();
      const recovered = preparePaperSessionService({
        strategyId: ownerStrategy.id,
        ownerUserId,
        idempotencyKey,
        requireApproval: true,
      }, {
        rootDir: paperRoot,
        manageExecutor: false,
        actor: { userId: ownerUserId, role: "operator" },
      });
      expect(recovered).toMatchObject({
        id: reservedId,
        sessionId: reservedId,
        ownerUserId,
        strategyId: ownerStrategy.id,
        status: "pending_approval",
        exchangeCalled: false,
      });
      expect(getPaperSession(reservedId, { rootDir: paperRoot })).toMatchObject({
        id: reservedId,
        ownerUserId,
        strategyId: ownerStrategy.id,
        status: "pending_approval",
        exchangeCalled: false,
      });
      expect(listPaperSessions({ rootDir: paperRoot }).map((session) => session.id)).toEqual([reservedId]);

      expect(() => preparePaperSessionService({
        strategyId: ownerStrategy.id,
        ownerUserId,
        idempotencyKey,
        requireApproval: false,
      }, {
        rootDir: paperRoot,
        manageExecutor: false,
        actor: { userId: ownerUserId, role: "operator" },
      })).toThrowError(expect.objectContaining({ code: "IDEMPOTENCY_KEY_CONFLICT" }));

      expect(() => preparePaperSessionService({
        strategyId: otherOwnerStrategy.id,
        ownerUserId: otherOwnerStrategy.ownerUserId,
        idempotencyKey,
        requireApproval: true,
      }, {
        rootDir: paperRoot,
        manageExecutor: false,
        actor: { userId: otherOwnerStrategy.ownerUserId, role: "operator" },
      })).toThrowError(expect.objectContaining({ code: "PAPER_SLOT_OWNED" }));
      expect(listPaperSessions({ rootDir: paperRoot }).map((session) => session.id)).toEqual([reservedId]);
      expect(getPaperSession(reservedId, { rootDir: paperRoot })?.ownerUserId).toBe(ownerUserId);

      const completedReceipt = JSON.parse(fs.readFileSync(path.join(receiptDir, receiptFiles[0]!), "utf8")) as {
        state?: string;
        sessionId?: string | null;
      };
      expect(completedReceipt).toMatchObject({ state: "completed", sessionId: reservedId });
      expect(fs.existsSync(path.join(paperRoot, "order-ledger.json"))).toBe(false);
    } finally {
      if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previousDataRoot;
      if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
      else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
      if (previousExplicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicitRoot;
      strategyStore.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
      invalidateJsonStoreCache();
    }
  }, 40_000);
}
