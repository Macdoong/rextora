import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { getPaperSession, listPaperSessions } from "../src/lib/rextora/paper/paperSessionStore";
import {
  pausePaperSessionService,
  startPaperSessionFromStrategy,
} from "../src/lib/rextora/paper/paperSessionService";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const childMode = process.env.REXTORA_PAPER_LIFECYCLE_RECEIPT_TEMP_CHILD === "1";

if (childMode) {
  test("child exits before renaming a transitioned lifecycle receipt", async () => {
    const paperRoot = process.env.REXTORA_PAPER_LIFECYCLE_RECEIPT_ROOT;
    const sessionId = process.env.REXTORA_PAPER_LIFECYCLE_RECEIPT_SESSION;
    const strategyId = process.env.REXTORA_PAPER_LIFECYCLE_RECEIPT_STRATEGY;
    const ownerUserId = process.env.REXTORA_PAPER_LIFECYCLE_RECEIPT_OWNER;
    const idempotencyKey = process.env.REXTORA_PAPER_LIFECYCLE_RECEIPT_KEY;
    if (!paperRoot || !sessionId || !strategyId || !ownerUserId || !idempotencyKey) {
      throw new Error("Isolated lifecycle receipt temp recovery inputs are incomplete.");
    }

    const receiptDir = path.join(paperRoot, "lifecycle-idempotency", "pause");
    const originalRename = fs.renameSync.bind(fs);
    vi.spyOn(fs, "renameSync").mockImplementation((source, target) => {
      const targetPath = String(target);
      const sourcePath = String(source);
      if (path.dirname(targetPath) === receiptDir && targetPath.endsWith(".json") && sourcePath.endsWith(".tmp")) {
        const receipt = JSON.parse(fs.readFileSync(sourcePath, "utf8")) as {
          action?: string;
          sessionId?: string;
          state?: string;
        };
        if (receipt.action === "pause" && receipt.sessionId === sessionId && receipt.state === "transitioned") {
          process.reallyExit(86);
        }
      }
      return originalRename(source as never, target as never);
    });

    await pausePaperSessionService({ sessionId, strategyId, idempotencyKey }, {
      rootDir: paperRoot,
      manageExecutor: false,
      actor: { userId: ownerUserId, role: "operator" },
    });
    throw new Error("Child did not terminate at the transitioned-receipt rename boundary.");
  });
} else {
  test("same-key pause recovers the exact receipt after a child exits with its temp file", async () => {
    const strategyStore = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-lifecycle-receipt-temp-"));
    const paperRoot = path.join(dataRoot, "paper-sessions");
    fs.mkdirSync(paperRoot, { recursive: true });
    const envKeys = [
      "REXTORA_DATA_DIR",
      "REXTORA_PAPER_SESSIONS_DIR",
      "REXTORA_TEST_USE_EXPLICIT_STORE_ROOT",
    ] as const;
    const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
    const ownerUserId = "paper-lifecycle-receipt-temp-owner";
    const idempotencyKey = "pause-transitioned-receipt-temp-crash";
    const options = {
      rootDir: paperRoot,
      manageExecutor: false,
      actor: { userId: ownerUserId, role: "operator" as const },
    };

    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      ensureStrategyStore();
      const strategy = createStrategy({
        name: "Isolated lifecycle receipt temp recovery",
        ownerUserId,
        strategyType: "safe_params",
      });
      const active = await startPaperSessionFromStrategy({
        strategyId: strategy.id,
        idempotencyKey: "start-before-lifecycle-receipt-temp-crash",
      }, options);
      expect(active).toMatchObject({ status: "active", exchangeCalled: false, ownerUserId });

      const child = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/paperLifecycleReceiptTempRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child exits before renaming a transitioned lifecycle receipt",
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
          REXTORA_PAPER_LIFECYCLE_RECEIPT_TEMP_CHILD: "1",
          REXTORA_PAPER_LIFECYCLE_RECEIPT_ROOT: paperRoot,
          REXTORA_PAPER_LIFECYCLE_RECEIPT_SESSION: active.id,
          REXTORA_PAPER_LIFECYCLE_RECEIPT_STRATEGY: strategy.id,
          REXTORA_PAPER_LIFECYCLE_RECEIPT_OWNER: ownerUserId,
          REXTORA_PAPER_LIFECYCLE_RECEIPT_KEY: idempotencyKey,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);

      invalidateJsonStoreCache();
      expect(getPaperSession(active.id, options)).toMatchObject({
        id: active.id,
        ownerUserId,
        strategyId: strategy.id,
        status: "paused",
        exchangeCalled: false,
      });
      expect(listPaperSessions(options).filter((session) => session.strategyId === strategy.id)).toHaveLength(1);
      const receiptDir = path.join(paperRoot, "lifecycle-idempotency", "pause");
      const receiptFiles = fs.readdirSync(receiptDir);
      const committedBeforeRetry = receiptFiles.find((name) => name.endsWith(".json"));
      const tempBeforeRetry = receiptFiles.find((name) => name.endsWith(".tmp"));
      expect(committedBeforeRetry).toBeTruthy();
      expect(tempBeforeRetry).toBeTruthy();
      expect(JSON.parse(fs.readFileSync(path.join(receiptDir, committedBeforeRetry!), "utf8"))).toMatchObject({
        action: "pause",
        sessionId: active.id,
        state: "in_flight",
        resultVersion: null,
      });
      expect(JSON.parse(fs.readFileSync(path.join(receiptDir, tempBeforeRetry!), "utf8"))).toMatchObject({
        action: "pause",
        sessionId: active.id,
        state: "transitioned",
        resultVersion: active.version + 1,
      });
      const unrelatedTemp = path.join(receiptDir, `${committedBeforeRetry}.unrelated.tmp`);
      const tempReceipt = JSON.parse(fs.readFileSync(path.join(receiptDir, tempBeforeRetry!), "utf8")) as Record<string, unknown>;
      fs.writeFileSync(unrelatedTemp, JSON.stringify({ ...tempReceipt, sessionId: "different-session" }));

      const recovered = await pausePaperSessionService({
        sessionId: active.id,
        strategyId: strategy.id,
        idempotencyKey,
      }, options);
      expect(recovered).toMatchObject({ status: "paused", version: active.version + 1, exchangeCalled: false });
      expect(fs.readdirSync(receiptDir).filter((name) => name.endsWith(".json"))).toHaveLength(1);
      expect(fs.readdirSync(receiptDir).filter((name) => name.endsWith(".tmp"))).toEqual([
        path.basename(unrelatedTemp),
      ]);
      expect(JSON.parse(fs.readFileSync(unrelatedTemp, "utf8")).sessionId).toBe("different-session");
    } finally {
      strategyStore.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
      for (const key of envKeys) {
        const value = previous[key];
        if (value == null) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }, 20_000);
}
