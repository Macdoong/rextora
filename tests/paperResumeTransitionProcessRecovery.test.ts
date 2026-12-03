import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import {
  getPaperSession,
  listPaperSessions,
} from "../src/lib/rextora/paper/paperSessionStore";
import {
  pausePaperSessionService,
  resumePaperSessionService,
  startPaperSessionFromStrategy,
} from "../src/lib/rextora/paper/paperSessionService";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const childMode = process.env.REXTORA_PAPER_RESUME_CRASH_CHILD === "1";

if (childMode) {
  test("child exits after resume durably writes active but before lifecycle receipt transition", async () => {
    const paperRoot = process.env.REXTORA_PAPER_RESUME_ROOT;
    const sessionId = process.env.REXTORA_PAPER_RESUME_SESSION_ID;
    const strategyId = process.env.REXTORA_PAPER_RESUME_STRATEGY_ID;
    const ownerUserId = process.env.REXTORA_PAPER_RESUME_OWNER_ID;
    const idempotencyKey = process.env.REXTORA_PAPER_RESUME_KEY;
    if (!paperRoot || !sessionId || !strategyId || !ownerUserId || !idempotencyKey) {
      throw new Error("Isolated Paper resume recovery child inputs are incomplete.");
    }

    const sessionFile = path.join(paperRoot, `${sessionId}.json`);
    const originalRename = fs.renameSync.bind(fs);
    vi.spyOn(fs, "renameSync").mockImplementation((source, target) => {
      if (String(target) === sessionFile && String(source).endsWith(".tmp")) {
        const candidate = JSON.parse(fs.readFileSync(String(source), "utf8")) as {
          id?: string;
          ownerUserId?: string;
          strategyId?: string;
          status?: string;
          version?: number;
          exchangeCalled?: boolean;
        };
        if (candidate.id === sessionId && candidate.ownerUserId === ownerUserId &&
            candidate.strategyId === strategyId && candidate.status === "active" &&
            candidate.exchangeCalled === false) {
          originalRename(source, target);
          process.reallyExit(86);
        }
      }
      return originalRename(source as never, target as never);
    });

    await resumePaperSessionService({ sessionId, strategyId, idempotencyKey }, {
      rootDir: paperRoot,
      manageExecutor: false,
      actor: { userId: ownerUserId, role: "operator" },
    });
    throw new Error("Child did not terminate at the active-session/lifecycle-receipt boundary.");
  });
} else {
  test("same-key resume repairs the exact active session after process loss before receipt transition", async () => {
    const strategyStore = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-resume-transition-"));
    const paperRoot = path.join(dataRoot, "paper-sessions");
    fs.mkdirSync(paperRoot, { recursive: true });
    const envKeys = [
      "REXTORA_DATA_DIR",
      "REXTORA_PAPER_SESSIONS_DIR",
      "REXTORA_TEST_USE_EXPLICIT_STORE_ROOT",
    ] as const;
    const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
    const ownerUserId = "paper-resume-process-owner";
    const idempotencyKey = "resume-active-before-receipt-crash";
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
        name: "Isolated Paper resume process recovery",
        ownerUserId,
        strategyType: "safe_params",
      });
      const active = await startPaperSessionFromStrategy({
        strategyId: strategy.id,
        idempotencyKey: "start-before-resume-process-loss",
      }, options);
      expect(active.status).toBe("active");
      expect(active.exchangeCalled).toBe(false);
      const paused = await pausePaperSessionService({ sessionId: active.id }, options);
      expect(paused.status).toBe("paused");
      const sourceVersion = paused.version;

      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const child = spawnSync(process.execPath, [
        vitestBin,
        "run",
        "tests/paperResumeTransitionProcessRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child exits after resume durably writes active",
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
          REXTORA_PAPER_RESUME_CRASH_CHILD: "1",
          REXTORA_PAPER_RESUME_ROOT: paperRoot,
          REXTORA_PAPER_RESUME_SESSION_ID: active.id,
          REXTORA_PAPER_RESUME_STRATEGY_ID: strategy.id,
          REXTORA_PAPER_RESUME_OWNER_ID: ownerUserId,
          REXTORA_PAPER_RESUME_KEY: idempotencyKey,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);

      invalidateJsonStoreCache();
      const interrupted = getPaperSession(active.id, options);
      expect(interrupted).toMatchObject({
        id: active.id,
        ownerUserId,
        strategyId: strategy.id,
        status: "active",
        version: sourceVersion + 1,
        exchangeCalled: false,
      });
      expect(listPaperSessions(options).filter((session) => session.strategyId === strategy.id)).toHaveLength(1);
      const receiptDirectory = path.join(paperRoot, "lifecycle-idempotency", "resume");
      const receiptFiles = fs.readdirSync(receiptDirectory).filter((name) => name.endsWith(".json"));
      expect(receiptFiles).toHaveLength(1);
      const receiptFile = path.join(receiptDirectory, receiptFiles[0]!);
      expect(JSON.parse(fs.readFileSync(receiptFile, "utf8"))).toMatchObject({
        action: "resume",
        sessionId: active.id,
        sourceStatus: "paused",
        sourceVersion,
        targetStatus: "active",
        expectedVersion: sourceVersion + 1,
        state: "in_flight",
        resultVersion: null,
      });

      const recovered = await resumePaperSessionService({
        sessionId: active.id,
        strategyId: strategy.id,
        idempotencyKey,
      }, options);
      expect(recovered).toMatchObject({
        id: active.id,
        ownerUserId,
        strategyId: strategy.id,
        status: "active",
        version: sourceVersion + 1,
        exchangeCalled: false,
      });
      expect(getPaperSession(active.id, options)).toEqual(recovered);
      expect(listPaperSessions(options).filter((session) => session.strategyId === strategy.id)).toHaveLength(1);
      const recoveredIndex = JSON.parse(fs.readFileSync(path.join(paperRoot, "index.json"), "utf8")) as {
        sessions?: Array<{ id?: string; status?: string; updatedAt?: string }>;
      };
      expect(recoveredIndex.sessions?.find((row) => row.id === active.id)).toMatchObject({
        id: active.id,
        status: "active",
        updatedAt: recovered.updatedAt,
      });
      expect(JSON.parse(fs.readFileSync(receiptFile, "utf8"))).toMatchObject({
        action: "resume",
        sessionId: active.id,
        state: "completed",
        resultVersion: sourceVersion + 1,
      });
      expect(fs.readdirSync(paperRoot).filter((name) => /order|exchange/i.test(name))).toEqual([]);
    } finally {
      strategyStore.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
      for (const key of envKeys) {
        const value = previous[key];
        if (value == null) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }, 40_000);
}
