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

const childMode = process.env.REXTORA_PAPER_PREP_INDEX_CHILD === "1";

if (childMode) {
  test("child interrupts index replacement after the exact Paper session record is durable", () => {
    const paperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const strategyId = process.env.REXTORA_PAPER_PREP_INDEX_STRATEGY_ID;
    const ownerUserId = process.env.REXTORA_PAPER_PREP_INDEX_OWNER_ID;
    const idempotencyKey = process.env.REXTORA_PAPER_PREP_INDEX_KEY;
    if (!paperRoot || !strategyId || !ownerUserId || !idempotencyKey) {
      throw new Error("Isolated Paper index-recovery child inputs are incomplete.");
    }

    const indexPath = path.join(paperRoot, "index.json");
    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      if (String(newPath) === indexPath) {
        const durableSession = fs.readdirSync(paperRoot)
          .filter((name) => /^paper_[a-z0-9_-]+\.json$/i.test(name))
          .map((name) => JSON.parse(fs.readFileSync(path.join(paperRoot, name), "utf8")) as {
            id?: string;
            ownerUserId?: string;
            strategyId?: string;
            status?: string;
            exchangeCalled?: boolean;
          })
          .find((session) => session.strategyId === strategyId);
        if (durableSession && durableSession.ownerUserId === ownerUserId &&
            durableSession.status === "pending_approval" && durableSession.exchangeCalled === false) {
          // Terminate only the nested isolated Vitest worker after the old
          // index is moved to .bak and the new .tmp is flushed. The outer test
          // process observes the abrupt worker exit and inspects disk state.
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
  test("same-key Paper prepare repairs the durable session index after the writer process exits", () => {
    const strategyStore = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-index-process-data-"));
    const paperRoot = path.join(dataRoot, "paper-sessions");
    fs.mkdirSync(paperRoot, { recursive: true });
    const previousDataRoot = process.env.REXTORA_DATA_DIR;
    const previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const previousExplicitRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    const ownerUserId = "paper-index-process-owner";
    const existingStrategy = createStrategy({
      name: "Existing indexed Paper record",
      ownerUserId,
      strategyType: "safe_params",
    });
    const targetStrategy = createStrategy({
      name: "Target Paper record after index interruption",
      ownerUserId,
      strategyType: "safe_params",
    });
    const existingSession = preparePaperSessionService({
      strategyId: existingStrategy.id,
      ownerUserId,
      idempotencyKey: "existing-indexed-paper-session",
      requireApproval: true,
    }, {
      rootDir: paperRoot,
      manageExecutor: false,
      actor: { userId: ownerUserId, role: "operator" },
    });
    const idempotencyKey = "paper-index-process-recovery-same-request";

    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      ensureStrategyStore();

      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const child = spawnSync(process.execPath, [
        vitestBin,
        "run",
        "tests/paperPrepareIndexProcessRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child interrupts index replacement after the exact Paper session record is durable",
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
          REXTORA_PAPER_PREP_INDEX_CHILD: "1",
          REXTORA_PAPER_PREP_INDEX_STRATEGY_ID: targetStrategy.id,
          REXTORA_PAPER_PREP_INDEX_OWNER_ID: ownerUserId,
          REXTORA_PAPER_PREP_INDEX_KEY: idempotencyKey,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);

      invalidateJsonStoreCache();
      const sessionFiles = fs.readdirSync(paperRoot)
        .filter((name) => /^paper_[a-f0-9-]{36}\.json$/i.test(name));
      expect(sessionFiles).toHaveLength(2);
      const targetRecords = sessionFiles.map((name) => JSON.parse(
        fs.readFileSync(path.join(paperRoot, name), "utf8"),
      ) as {
        id: string;
        ownerUserId: string;
        strategyId: string;
        status: string;
        version: number;
        exchangeCalled: boolean;
      }).filter((session) => session.strategyId === targetStrategy.id);
      expect(targetRecords).toHaveLength(1);
      const targetSessionBeforeRetry = targetRecords[0]!;
      expect(targetSessionBeforeRetry).toMatchObject({
        ownerUserId,
        status: "pending_approval",
        exchangeCalled: false,
      });

      const indexBeforeRetry = JSON.parse(fs.readFileSync(path.join(paperRoot, "index.json"), "utf8")) as {
        sessions?: Array<{ id?: string; ownerUserId?: string | null; strategyId?: string; status?: string }>;
      };
      expect(indexBeforeRetry.sessions?.map((row) => row.id)).toEqual([existingSession.id]);
      const existingSessionBeforeRetry = getPaperSession(existingSession.id, { rootDir: paperRoot });

      const recovered = preparePaperSessionService({
        strategyId: targetStrategy.id,
        ownerUserId,
        idempotencyKey,
        requireApproval: true,
      }, {
        rootDir: paperRoot,
        manageExecutor: false,
        actor: { userId: ownerUserId, role: "operator" },
      });

      expect(recovered).toMatchObject({
        id: targetSessionBeforeRetry.id,
        sessionId: targetSessionBeforeRetry.id,
        ownerUserId,
        strategyId: targetStrategy.id,
        status: "pending_approval",
        version: targetSessionBeforeRetry.version,
        exchangeCalled: false,
      });
      expect(fs.readdirSync(paperRoot).filter((name) => /^paper_[a-f0-9-]{36}\.json$/i.test(name)))
        .toHaveLength(2);
      expect(getPaperSession(existingSession.id, { rootDir: paperRoot })).toEqual(existingSessionBeforeRetry);
      expect(listPaperSessions({ rootDir: paperRoot }).map((session) => session.id).sort())
        .toEqual([existingSession.id, targetSessionBeforeRetry.id].sort());
      expect(getPaperSession(targetSessionBeforeRetry.id, { rootDir: paperRoot })).toEqual(recovered);

      const indexAfterRetry = JSON.parse(fs.readFileSync(path.join(paperRoot, "index.json"), "utf8")) as {
        sessions?: Array<{ id?: string; ownerUserId?: string | null; strategyId?: string; status?: string; updatedAt?: string }>;
      };
      expect(indexAfterRetry.sessions).toHaveLength(2);
      expect(indexAfterRetry.sessions).toContainEqual(expect.objectContaining({
        id: existingSession.id,
        ownerUserId,
        strategyId: existingStrategy.id,
      }));
      expect(indexAfterRetry.sessions).toContainEqual(expect.objectContaining({
        id: targetSessionBeforeRetry.id,
        ownerUserId,
        strategyId: targetStrategy.id,
        status: recovered.status,
        updatedAt: recovered.updatedAt,
      }));
      expect(fs.existsSync(path.join(paperRoot, "index.json.tmp"))).toBe(false);
      expect(fs.existsSync(path.join(dataRoot, "exchange-order-attempts.jsonl"))).toBe(false);
      expect(recovered.exchangeCalled).toBe(false);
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
