import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  copyStrategyIdempotently,
  createStrategy,
  getStrategyById,
  listStrategies,
  StrategyCreateIdempotencyConflictError,
} from "../src/lib/rextora/strategy/strategyStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const childMode = process.env.REXTORA_STRATEGY_COPY_CRASH_CHILD_MODE;
const roots: string[] = [];

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

if (childMode === "crash") {
  test("child terminates after idempotent copy record is durable before index replacement", () => {
    const storeRoot = process.env.REXTORA_STRATEGIES_DIR;
    const sourceId = process.env.REXTORA_STRATEGY_COPY_SOURCE_ID;
    const ownerUserId = process.env.REXTORA_STRATEGY_COPY_OWNER_ID;
    const copyName = process.env.REXTORA_STRATEGY_COPY_NAME;
    const key = process.env.REXTORA_STRATEGY_COPY_KEY;
    const tracePath = process.env.REXTORA_STRATEGY_COPY_TRACE_PATH;
    if (!storeRoot || !sourceId || !ownerUserId || !copyName || !key || !tracePath) {
      throw new Error("Isolated strategy-copy crash inputs are missing.");
    }
    const originalLink = fs.linkSync.bind(fs);
    const linkSpy = vi.spyOn(fs, "linkSync").mockImplementation((source, target) => {
      const result = originalLink(source as never, target as never);
      if (
        String(target).startsWith(storeRoot + path.sep) &&
        /^custom_idem_[a-f0-9]{64}\.json$/.test(path.basename(String(target)))
      ) {
        const persisted = JSON.parse(fs.readFileSync(String(target), "utf8")) as {
          id?: string;
          name?: string;
          ownerUserId?: string | null;
          sourceStrategyId?: string | null;
        };
        if (persisted.name === copyName && persisted.ownerUserId === ownerUserId) {
          const directoryFd = fs.openSync(storeRoot, "r");
          try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
          fs.writeFileSync(tracePath, JSON.stringify({
            sourceId,
            persistedId: persisted.id,
            persistedOwnerUserId: persisted.ownerUserId,
            persistedSourceStrategyId: persisted.sourceStrategyId,
            indexContainsCopy: (JSON.parse(fs.readFileSync(path.join(storeRoot, "index.json"), "utf8")) as {
              strategies?: Array<{ id?: string }>;
            }).strategies?.some((row) => row.id === persisted.id) ?? false,
          }));
          process.reallyExit(86);
        }
      }
      return result;
    });

    copyStrategyIdempotently(sourceId, copyName, ownerUserId, key);
    linkSpy.mockRestore();
    throw new Error("Child did not terminate at the isolated copy/index boundary.");
  });
} else if (childMode === "recover") {
  test("fresh child replays the exact reserved copy and completes its receipt", () => {
    const sourceId = process.env.REXTORA_STRATEGY_COPY_SOURCE_ID;
    const ownerUserId = process.env.REXTORA_STRATEGY_COPY_OWNER_ID;
    const copyName = process.env.REXTORA_STRATEGY_COPY_NAME;
    const key = process.env.REXTORA_STRATEGY_COPY_KEY;
    const resultPath = process.env.REXTORA_STRATEGY_COPY_RESULT_PATH;
    if (!sourceId || !ownerUserId || !copyName || !key || !resultPath) {
      throw new Error("Isolated strategy-copy recovery inputs are missing.");
    }
    const recovered = copyStrategyIdempotently(sourceId, copyName, ownerUserId, key);
    fs.writeFileSync(resultPath, JSON.stringify({
      id: recovered.id,
      name: recovered.name,
      ownerUserId: recovered.ownerUserId,
      sourceStrategyId: recovered.sourceStrategyId,
      strategyHash: recovered.strategyHash,
      paramsHash: recovered.paramsHash,
    }));
  });
} else {
  test("fresh process recovers one owner-bound strategy copy after record/index process loss", () => {
    const isolated = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-strategy-copy-crash-data-"));
    roots.push(dataRoot);
    const previousData = process.env.REXTORA_DATA_DIR;
    const previousExplicit = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
    const ownerUserId = "strategy-copy-crash-owner";
    const source = createStrategy({ name: "Copy process-loss source", ownerUserId, strategyType: "condition_builder" });
    const copyName = "Copy process-loss result";
    const key = "copy-record-before-index-process-loss";
    const tracePath = path.join(dataRoot, "copy-crash-trace.json");
    const resultPath = path.join(dataRoot, "copy-recovery-result.json");
    const beforeIds = listStrategies().map((strategy) => strategy.id);
    const commonEnv = {
      ...process.env,
      NODE_ENV: "test",
      VITEST: "true",
      REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
      REXTORA_STRATEGIES_DIR: isolated.root,
      REXTORA_DATA_DIR: dataRoot,
      REXTORA_STRATEGY_COPY_SOURCE_ID: source.id,
      REXTORA_STRATEGY_COPY_OWNER_ID: ownerUserId,
      REXTORA_STRATEGY_COPY_NAME: copyName,
      REXTORA_STRATEGY_COPY_KEY: key,
    };
    const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
    const runChild = (mode: "crash" | "recover", resultFile: string) => spawnSync(process.execPath, [
      vitestBin,
      "run",
      "tests/strategyCopyProcessLossRecovery.test.ts",
      "--maxWorkers=1",
      "--no-file-parallelism",
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 30_000,
      env: {
        ...commonEnv,
        REXTORA_STRATEGY_COPY_CRASH_CHILD_MODE: mode,
        ...(mode === "crash"
          ? { REXTORA_STRATEGY_COPY_TRACE_PATH: resultFile }
          : { REXTORA_STRATEGY_COPY_RESULT_PATH: resultFile }),
      },
    });

    try {
      const crash = runChild("crash", tracePath);
      expect(crash.status, `${crash.stdout}\n${crash.stderr}`).not.toBe(0);
      expect(fs.existsSync(tracePath)).toBe(true);
      const crashEvidence = JSON.parse(fs.readFileSync(tracePath, "utf8")) as {
        sourceId: string;
        persistedId: string;
        persistedOwnerUserId: string;
        persistedSourceStrategyId: string;
        indexContainsCopy: boolean;
      };
      expect(crashEvidence).toMatchObject({
        sourceId: source.id,
        persistedOwnerUserId: ownerUserId,
        persistedSourceStrategyId: source.id,
        indexContainsCopy: false,
      });
      expect(crashEvidence.persistedId).toMatch(/^custom_idem_[a-f0-9]{64}$/);

      const indexAfterCrash = JSON.parse(fs.readFileSync(path.join(isolated.root, "index.json"), "utf8")) as {
        strategies?: Array<{ id?: string }>;
      };
      expect(indexAfterCrash.strategies?.map((row) => row.id)).toEqual(beforeIds);
      const copyReceiptPath = path.join(isolated.root, ".strategy-copy-idempotency");
      const receiptFiles = fs.readdirSync(copyReceiptPath).filter((name) => name.endsWith(".json"));
      expect(receiptFiles).toHaveLength(1);
      const reservedReceipt = JSON.parse(fs.readFileSync(path.join(copyReceiptPath, receiptFiles[0]!), "utf8")) as {
        state?: string;
        strategyId?: string;
        sourceStrategyId?: string;
        ownerUserId?: string;
      };
      expect(reservedReceipt).toMatchObject({
        state: "reserved",
        strategyId: crashEvidence.persistedId,
        sourceStrategyId: source.id,
        ownerUserId,
      });

      const freshRecovery = runChild("recover", resultPath);
      expect(freshRecovery.status, `${freshRecovery.stdout}\n${freshRecovery.stderr}`).toBe(0);
      const recoveryResult = JSON.parse(fs.readFileSync(resultPath, "utf8")) as {
        id: string;
        name: string;
        ownerUserId: string;
        sourceStrategyId: string;
        strategyHash: string;
        paramsHash: string;
      };
      expect(recoveryResult).toMatchObject({
        id: crashEvidence.persistedId,
        name: copyName,
        ownerUserId,
        sourceStrategyId: source.id,
        paramsHash: source.paramsHash,
      });
      expect(recoveryResult.strategyHash).toMatch(/^[a-f0-9]{64}$/);

      const indexedCopy = getStrategyById(crashEvidence.persistedId);
      expect(indexedCopy).toMatchObject(recoveryResult);
      expect(listStrategies().filter((strategy) => strategy.id === crashEvidence.persistedId)).toHaveLength(1);
      const completedReceipt = JSON.parse(fs.readFileSync(path.join(copyReceiptPath, receiptFiles[0]!), "utf8")) as {
        state?: string;
      };
      expect(completedReceipt.state).toBe("completed");

      const replay = copyStrategyIdempotently(source.id, copyName, ownerUserId, key);
      expect(replay.id).toBe(crashEvidence.persistedId);
      expect(listStrategies().filter((strategy) => strategy.ownerUserId === ownerUserId)).toHaveLength(2);
      expect(() => copyStrategyIdempotently(source.id, "Changed copy name", ownerUserId, key))
        .toThrow(StrategyCreateIdempotencyConflictError);
      expect(listStrategies().filter((strategy) => strategy.ownerUserId === ownerUserId)).toHaveLength(2);
    } finally {
      isolated.cleanup();
      if (previousData === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previousData;
      if (previousExplicit === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicit;
    }
  }, 30_000);
}
