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

const childMode = process.env.REXTORA_PAPER_PREP_RECEIPT_CHILD === "1";

if (childMode) {
  test("child terminates after session persistence but before prepare receipt completion", () => {
    const paperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const strategyId = process.env.REXTORA_PAPER_PREP_RECEIPT_STRATEGY_ID;
    const ownerUserId = process.env.REXTORA_PAPER_PREP_RECEIPT_OWNER_ID;
    const idempotencyKey = process.env.REXTORA_PAPER_PREP_RECEIPT_KEY;
    if (!paperRoot || !strategyId || !ownerUserId || !idempotencyKey) {
      throw new Error("Isolated Paper receipt-recovery child inputs are incomplete.");
    }

    const receiptDir = path.join(paperRoot, "direct-prepare-idempotency");
    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      if (String(newPath).startsWith(`${receiptDir}${path.sep}`)) {
        const pending = JSON.parse(fs.readFileSync(String(oldPath), "utf8")) as {
          state?: string;
          sessionId?: string | null;
        };
        if (pending.state === "completed" && pending.sessionId) {
          const sessionFile = path.join(paperRoot, `${pending.sessionId}.json`);
          const session = JSON.parse(fs.readFileSync(sessionFile, "utf8")) as {
            ownerUserId?: string;
            strategyId?: string;
            status?: string;
            exchangeCalled?: boolean;
          };
          if (session.ownerUserId === ownerUserId && session.strategyId === strategyId &&
              session.status === "pending_approval" && session.exchangeCalled === false) {
            // The exact session and index are already durable; terminate only
            // this isolated writer before the completed receipt is renamed.
            process.reallyExit(86);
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
  test("same-key Paper prepare recovers the exact durable session after writer process loss", () => {
    const strategyStore = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-receipt-process-data-"));
    const paperRoot = path.join(dataRoot, "paper-sessions");
    fs.mkdirSync(paperRoot, { recursive: true });
    const previousDataRoot = process.env.REXTORA_DATA_DIR;
    const previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const previousExplicitRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    const ownerUserId = "paper-receipt-process-owner";

    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      ensureStrategyStore();
      const strategy = createStrategy({
        name: "Paper receipt process-loss recovery",
        ownerUserId,
        strategyType: "safe_params",
      });
      const idempotencyKey = "paper-session-durable-before-receipt-process-loss";
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const child = spawnSync(process.execPath, [
        vitestBin,
        "run",
        "tests/paperPrepareReceiptProcessRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child terminates after session persistence but before prepare receipt completion",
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
          REXTORA_PAPER_PREP_RECEIPT_CHILD: "1",
          REXTORA_PAPER_PREP_RECEIPT_STRATEGY_ID: strategy.id,
          REXTORA_PAPER_PREP_RECEIPT_OWNER_ID: ownerUserId,
          REXTORA_PAPER_PREP_RECEIPT_KEY: idempotencyKey,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);

      invalidateJsonStoreCache();
      const receiptDir = path.join(paperRoot, "direct-prepare-idempotency");
      const interruptedReceiptTemps = fs.readdirSync(receiptDir).filter((name) => name.endsWith(".tmp"));
      expect(interruptedReceiptTemps).toHaveLength(1);
      expect(JSON.parse(fs.readFileSync(path.join(receiptDir, interruptedReceiptTemps[0]!), "utf8")))
        .toMatchObject({ ownerId: ownerUserId, state: "completed" });
      const durableRecords = fs.readdirSync(paperRoot)
        .filter((name) => /^paper_[a-f0-9-]{36}\.json$/i.test(name))
        .map((name) => JSON.parse(fs.readFileSync(path.join(paperRoot, name), "utf8")) as {
          id: string;
          ownerUserId: string;
          strategyId: string;
          status: string;
          exchangeCalled: boolean;
        })
        .filter((session) => session.strategyId === strategy.id);
      expect(durableRecords).toHaveLength(1);
      const interruptedSession = durableRecords[0]!;
      expect(interruptedSession).toMatchObject({
        ownerUserId,
        strategyId: strategy.id,
        status: "pending_approval",
        exchangeCalled: false,
      });
      const interruptedSessionPath = path.join(paperRoot, `${interruptedSession.id}.json`);
      const canonicalSessionBytes = fs.readFileSync(interruptedSessionPath);
      fs.writeFileSync(interruptedSessionPath, JSON.stringify({
        ...interruptedSession,
        ownerUserId: "different-owner",
      }));
      invalidateJsonStoreCache();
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
      expect(listPaperSessions({ rootDir: paperRoot })).toHaveLength(1);
      expect(getPaperSession(interruptedSession.id, { rootDir: paperRoot })?.ownerUserId)
        .toBe("different-owner");
      expect(fs.readdirSync(paperRoot).filter((name) => /^paper_[a-f0-9-]{36}\.json$/i.test(name)))
        .toHaveLength(1);
      fs.writeFileSync(interruptedSessionPath, canonicalSessionBytes);
      invalidateJsonStoreCache();

      const unboundSession = { ...interruptedSession } as Record<string, unknown>;
      delete unboundSession.preparationRequestIdentity;
      fs.writeFileSync(interruptedSessionPath, JSON.stringify(unboundSession));
      invalidateJsonStoreCache();
      const unboundSessionBytes = fs.readFileSync(interruptedSessionPath);
      const pendingReceiptBytes = fs.readFileSync(path.join(receiptDir, interruptedReceiptTemps[0]!));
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
      expect(fs.readFileSync(interruptedSessionPath)).toEqual(unboundSessionBytes);
      expect(fs.readFileSync(path.join(receiptDir, interruptedReceiptTemps[0]!))).toEqual(pendingReceiptBytes);
      fs.writeFileSync(interruptedSessionPath, canonicalSessionBytes);
      invalidateJsonStoreCache();

      const interruptedIndex = JSON.parse(fs.readFileSync(path.join(paperRoot, "index.json"), "utf8")) as {
        sessions?: Array<{ id?: string; ownerUserId?: string; strategyId?: string }>;
      };
      expect(interruptedIndex.sessions?.some((row) => row.id === interruptedSession.id &&
        row.ownerUserId === ownerUserId && row.strategyId === strategy.id)).toBe(true);
      const receiptFiles = fs.readdirSync(receiptDir).filter((name) => name.endsWith(".json"));
      expect(receiptFiles).toHaveLength(1);
      const foreignTempName = `${receiptFiles[0]}.foreign.tmp`;
      const foreignTempPath = path.join(receiptDir, foreignTempName);
      const interruptedReceipt = JSON.parse(fs.readFileSync(
        path.join(receiptDir, interruptedReceiptTemps[0]!),
        "utf8",
      )) as Record<string, unknown>;
      fs.writeFileSync(foreignTempPath, JSON.stringify({ ...interruptedReceipt, ownerId: "different-owner" }));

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
        id: interruptedSession.id,
        sessionId: interruptedSession.id,
        ownerUserId,
        strategyId: strategy.id,
        status: "pending_approval",
        exchangeCalled: false,
      });
      expect(listPaperSessions({ rootDir: paperRoot }).filter((session) => session.strategyId === strategy.id))
        .toHaveLength(1);
      expect(getPaperSession(interruptedSession.id, { rootDir: paperRoot })).toEqual(recovered);
      const completedReceiptFiles = fs.readdirSync(path.join(paperRoot, "direct-prepare-idempotency"))
        .filter((name) => name.endsWith(".json"));
      expect(completedReceiptFiles).toHaveLength(1);
      expect(JSON.parse(fs.readFileSync(path.join(
        paperRoot,
        "direct-prepare-idempotency",
        completedReceiptFiles[0]!,
      ), "utf8"))).toMatchObject({
        ownerId: ownerUserId,
        state: "completed",
        sessionId: interruptedSession.id,
      });
      expect(fs.readdirSync(receiptDir).filter((name) => name.endsWith(".tmp"))).toEqual([foreignTempName]);
      expect(JSON.parse(fs.readFileSync(foreignTempPath, "utf8"))).toMatchObject({ ownerId: "different-owner" });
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
  }, 20_000);
}
