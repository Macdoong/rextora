import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { listPaperSessions } from "../src/lib/rextora/paper/paperSessionStore";
import { startPaperSessionFromStrategy } from "../src/lib/rextora/paper/paperSessionService";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const childMode = process.env.REXTORA_PAPER_DIRECT_START_RECEIPT_CHILD === "1";

if (childMode) {
  test("child terminates after direct-start completion receipt fsync but before rename", async () => {
    const paperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const strategyId = process.env.REXTORA_PAPER_DIRECT_START_STRATEGY_ID;
    const ownerUserId = process.env.REXTORA_PAPER_DIRECT_START_OWNER_ID;
    const idempotencyKey = process.env.REXTORA_PAPER_DIRECT_START_KEY;
    if (!paperRoot || !strategyId || !ownerUserId || !idempotencyKey) {
      throw new Error("Isolated direct-start receipt child inputs are incomplete.");
    }

    const receiptDir = path.join(paperRoot, "direct-start-idempotency");
    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      if (String(newPath).startsWith(`${receiptDir}${path.sep}`)) {
        const pending = JSON.parse(fs.readFileSync(String(oldPath), "utf8")) as {
          state?: string;
          sessionId?: string | null;
        };
        if (pending.state === "completed" && pending.sessionId) {
          const session = listPaperSessions({ rootDir: paperRoot })
            .find((item) => item.id === pending.sessionId);
          if (session?.ownerUserId === ownerUserId && session.strategyId === strategyId &&
              session.status === "active" && session.exchangeCalled === false) {
            // The direct-start receipt payload has been written and fsynced;
            // terminate only this disposable child before its atomic rename.
            process.reallyExit(86);
          }
        }
      }
      return originalRename(oldPath, newPath);
    });

    await startPaperSessionFromStrategy({ strategyId, idempotencyKey }, {
      rootDir: paperRoot,
      manageExecutor: false,
      actor: { userId: ownerUserId, role: "operator" },
    });
    renameSpy.mockRestore();
  });
} else {
  test("same-key retry recovers exact completed Paper state after direct-start receipt process loss", async () => {
    const strategyStore = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-direct-start-process-"));
    const paperRoot = path.join(dataRoot, "paper-sessions");
    fs.mkdirSync(paperRoot, { recursive: true });
    const previousDataRoot = process.env.REXTORA_DATA_DIR;
    const previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const previousExplicitRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    const ownerUserId = "paper-direct-start-recovery-owner";
    const idempotencyKey = "direct-start-completion-receipt-process-loss";

    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      ensureStrategyStore();
      const strategy = createStrategy({
        name: "Isolated direct-start completion recovery",
        ownerUserId,
        strategyType: "safe_params",
      });
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const child = spawnSync(process.execPath, [
        vitestBin,
        "run",
        "tests/paperDirectStartReceiptProcessRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child terminates after direct-start completion receipt fsync but before rename",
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
          REXTORA_PAPER_DIRECT_START_RECEIPT_CHILD: "1",
          REXTORA_PAPER_DIRECT_START_STRATEGY_ID: strategy.id,
          REXTORA_PAPER_DIRECT_START_OWNER_ID: ownerUserId,
          REXTORA_PAPER_DIRECT_START_KEY: idempotencyKey,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);

      invalidateJsonStoreCache();
      const persistedBeforeRetry = listPaperSessions({ rootDir: paperRoot });
      expect(persistedBeforeRetry).toHaveLength(1);
      const persistedSession = persistedBeforeRetry[0]!;
      expect(persistedSession).toMatchObject({
        ownerUserId,
        strategyId: strategy.id,
        status: "active",
        mode: "paper",
        exchangeCalled: false,
      });

      const receiptDir = path.join(paperRoot, "direct-start-idempotency");
      const receiptFiles = fs.readdirSync(receiptDir);
      const canonicalName = receiptFiles.find((name) => name.endsWith(".json"));
      const tempNames = receiptFiles.filter((name) => name.endsWith(".tmp"));
      expect(canonicalName).toBeTruthy();
      expect(tempNames).toHaveLength(1);
      const interruptedReceipt = JSON.parse(fs.readFileSync(path.join(receiptDir, tempNames[0]!), "utf8")) as {
        ownerId?: string;
        requestHash?: string;
        sessionId?: string;
        state?: string;
      };
      expect(interruptedReceipt).toMatchObject({
        ownerId: ownerUserId,
        sessionId: persistedSession.id,
        state: "completed",
        requestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      const unrelatedTempName = `${canonicalName}.unrelated.tmp`;
      fs.writeFileSync(path.join(receiptDir, unrelatedTempName), JSON.stringify({
        ...interruptedReceipt,
        ownerId: "different-owner",
      }), { mode: 0o600 });

      const recovered = await startPaperSessionFromStrategy({ strategyId: strategy.id, idempotencyKey }, {
        rootDir: paperRoot,
        manageExecutor: false,
        actor: { userId: ownerUserId, role: "operator" },
      });
      expect(recovered.id).toBe(persistedSession.id);
      expect(recovered.exchangeCalled).toBe(false);
      expect(listPaperSessions({ rootDir: paperRoot })).toHaveLength(1);

      const repairedReceipt = JSON.parse(fs.readFileSync(path.join(receiptDir, canonicalName!), "utf8")) as {
        ownerId?: string;
        requestHash?: string;
        sessionId?: string;
        state?: string;
      };
      expect(repairedReceipt).toMatchObject({
        ownerId: ownerUserId,
        sessionId: persistedSession.id,
        state: "completed",
        requestHash: interruptedReceipt.requestHash,
      });
      const remainingTemps = fs.readdirSync(receiptDir).filter((name) => name.endsWith(".tmp"));
      expect(remainingTemps).toEqual([unrelatedTempName]);
      expect(JSON.parse(fs.readFileSync(path.join(receiptDir, unrelatedTempName), "utf8")))
        .toMatchObject({ ownerId: "different-owner", sessionId: persistedSession.id });
    } finally {
      if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previousDataRoot;
      if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
      else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
      if (previousExplicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicitRoot;
      invalidateJsonStoreCache();
      strategyStore.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
    }
  }, 20_000);

  test("rejects a completed direct-start receipt when the persisted strategy identity differs", async () => {
    const strategyStore = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-direct-start-binding-"));
    const paperRoot = path.join(dataRoot, "paper-sessions");
    fs.mkdirSync(paperRoot, { recursive: true });
    const previousDataRoot = process.env.REXTORA_DATA_DIR;
    const previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const previousExplicitRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    const ownerUserId = "paper-direct-start-binding-owner";
    const idempotencyKey = "direct-start-completed-strategy-binding";

    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      ensureStrategyStore();
      const strategy = createStrategy({
        name: "Isolated direct-start binding verification",
        ownerUserId,
        strategyType: "safe_params",
      });
      const options = {
        rootDir: paperRoot,
        manageExecutor: false,
        actor: { userId: ownerUserId, role: "operator" as const },
      };
      const started = await startPaperSessionFromStrategy({ strategyId: strategy.id, idempotencyKey }, options);
      expect(started).toMatchObject({
        ownerUserId,
        strategyId: strategy.id,
        strategyHash: strategy.strategyHash,
        status: "active",
        mode: "paper",
        exchangeCalled: false,
      });

      const sessionPath = path.join(paperRoot, `${started.id}.json`);
      const persistedSession = JSON.parse(fs.readFileSync(sessionPath, "utf8")) as Record<string, unknown>;
      persistedSession.strategyHash = "f".repeat(64);
      fs.writeFileSync(sessionPath, JSON.stringify(persistedSession));
      invalidateJsonStoreCache();
      const tamperedSessionBytes = fs.readFileSync(sessionPath);
      const receiptDirectory = path.join(paperRoot, "direct-start-idempotency");
      const receiptPath = fs.readdirSync(receiptDirectory)
        .filter((name) => name.endsWith(".json"))
        .map((name) => path.join(receiptDirectory, name))
        .find((file) => (JSON.parse(fs.readFileSync(file, "utf8")) as { sessionId?: string }).sessionId === started.id);
      expect(receiptPath).toBeTruthy();
      const receiptBytes = fs.readFileSync(receiptPath!);

      await expect(startPaperSessionFromStrategy({ strategyId: strategy.id, idempotencyKey }, options))
        .rejects.toMatchObject({ code: "IDEMPOTENCY_OUTCOME_UNKNOWN" });
      expect(fs.readFileSync(sessionPath)).toEqual(tamperedSessionBytes);
      expect(fs.readFileSync(receiptPath!)).toEqual(receiptBytes);
      expect(listPaperSessions({ rootDir: paperRoot })).toHaveLength(1);
    } finally {
      if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previousDataRoot;
      if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
      else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
      if (previousExplicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicitRoot;
      invalidateJsonStoreCache();
      strategyStore.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
    }
  }, 20_000);
}
