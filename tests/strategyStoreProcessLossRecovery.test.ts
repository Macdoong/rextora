import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import {
  createStrategy,
  createStrategyIdempotently,
  deleteStrategy,
  ensureStrategyStore,
  getLiveActiveStrategy,
  getPaperActiveStrategy,
  getStrategyById,
  listStrategies,
  saveStrategy,
  setLiveActiveStrategy,
  setPaperActiveStrategy,
  StrategyCreateIdempotencyConflictError,
  StrategyCreateIdempotencyOutcomeUnknownError,
} from "../src/lib/rextora/strategy/strategyStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const childMode = process.env.REXTORA_STRATEGY_STORE_CRASH_CHILD === "1";
const RECOVERY_OWNER = "store-crash-owner";
const RECOVERY_KEY = "strategy-file-before-index-crash";
const RECOVERY_NAME = "Crash-boundary strategy record";

if (childMode) {
  test("child terminates after new strategy file is durable but before index replacement", () => {
    const storeRoot = process.env.REXTORA_STRATEGIES_DIR;
    if (!storeRoot) throw new Error("Isolated strategy store root is missing.");
    const indexPath = path.join(storeRoot, "index.json");
    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      if (String(newPath) === indexPath) {
        const nextIndex = JSON.parse(fs.readFileSync(String(oldPath), "utf8")) as {
          strategies?: Array<{ id?: string; name?: string }>;
        };
        const currentIndex = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
          strategies?: Array<{ id?: string }>;
        };
        const orphan = nextIndex.strategies?.find((row) =>
          row.id && !currentIndex.strategies?.some((current) => current.id === row.id),
        );
        if (orphan?.id && orphan.name === RECOVERY_NAME &&
            fs.existsSync(path.join(storeRoot, `${orphan.id}.json`))) {
          process.reallyExit(86);
        }
      }
      return originalRename(oldPath, newPath);
    });

    createStrategyIdempotently({ name: RECOVERY_NAME, ownerUserId: RECOVERY_OWNER }, RECOVERY_KEY);
    renameSpy.mockRestore();
    throw new Error("Child did not terminate at the requested strategy/index boundary.");
  });
  test("child terminates after a strategy update is durable but before index replacement", () => {
    const storeRoot = process.env.REXTORA_STRATEGIES_DIR;
    const strategyId = process.env.REXTORA_STRATEGY_STORE_UPDATE_ID;
    const updatedName = process.env.REXTORA_STRATEGY_STORE_UPDATE_NAME;
    const tracePath = process.env.REXTORA_STRATEGY_STORE_UPDATE_TRACE;
    if (!storeRoot || !strategyId || !updatedName || !tracePath) {
      throw new Error("Isolated strategy update crash inputs are missing.");
    }
    const strategyPath = path.join(storeRoot, `${strategyId}.json`);
    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((source, target) => {
      if (String(target) === strategyPath && String(source).endsWith(".tmp")) {
        const result = originalRename(source as never, target as never);
        const directoryFd = fs.openSync(path.dirname(strategyPath), "r");
        try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
        const persisted = JSON.parse(fs.readFileSync(strategyPath, "utf8")) as {
          id?: string;
          name?: string;
          ownerUserId?: string | null;
        };
        fs.writeFileSync(tracePath, JSON.stringify({
          strategyId,
          persistedId: persisted.id,
          persistedName: persisted.name,
          ownerUserId: persisted.ownerUserId,
        }));
        process.reallyExit(89);
        return result;
      }
      return originalRename(source as never, target as never);
    });

    saveStrategy(strategyId, { name: updatedName });
    renameSpy.mockRestore();
    throw new Error("Child did not terminate after the isolated strategy update record write.");
  });
  test("child terminates after an update temp is durable but before atomic rename", () => {
    const storeRoot = process.env.REXTORA_STRATEGIES_DIR;
    const strategyId = process.env.REXTORA_STRATEGY_STORE_PRE_RENAME_ID;
    const updatedName = process.env.REXTORA_STRATEGY_STORE_PRE_RENAME_NAME;
    const tracePath = process.env.REXTORA_STRATEGY_STORE_PRE_RENAME_TRACE;
    if (!storeRoot || !strategyId || !updatedName || !tracePath) {
      throw new Error("Isolated pre-rename update crash inputs are missing.");
    }
    const strategyPath = path.join(storeRoot, `${strategyId}.json`);
    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((source, target) => {
      if (String(target) === strategyPath && String(source).endsWith(".tmp")) {
        const temporary = String(source);
        const payload = JSON.parse(fs.readFileSync(temporary, "utf8")) as { id?: string; name?: string };
        fs.writeFileSync(tracePath, JSON.stringify({ tempName: path.basename(temporary), payload }));
        process.reallyExit(90);
      }
      return originalRename(source as never, target as never);
    });

    saveStrategy(strategyId, { name: updatedName });
    renameSpy.mockRestore();
    throw new Error("Child did not terminate before the strategy update atomic rename.");
  });
  test("child terminates after strategy deletion unlink but before index replacement", () => {
    const storeRoot = process.env.REXTORA_STRATEGIES_DIR;
    const strategyId = process.env.REXTORA_STRATEGY_STORE_DELETE_ID;
    const tracePath = process.env.REXTORA_STRATEGY_STORE_DELETE_TRACE;
    if (!storeRoot || !strategyId || !tracePath) throw new Error("Isolated delete crash inputs are missing.");
    const strategyPath = path.join(storeRoot, `${strategyId}.json`);
    const originalUnlink = fs.unlinkSync.bind(fs);
    const unlinkSpy = vi.spyOn(fs, "unlinkSync").mockImplementation((target) => {
      const result = originalUnlink(target as never);
      if (String(target) === strategyPath) {
        fs.writeFileSync(tracePath, JSON.stringify({ strategyId, fileExists: fs.existsSync(strategyPath) }));
        process.reallyExit(87);
      }
      return result;
    });
    deleteStrategy(strategyId);
    unlinkSpy.mockRestore();
    throw new Error("Child did not terminate after deleting the isolated strategy file.");
  });
  test("child terminates after the first Paper target record is durable", () => {
    const storeRoot = process.env.REXTORA_STRATEGIES_DIR;
    const firstRecordId = process.env.REXTORA_STRATEGY_STORE_PAPER_FIRST_RECORD_ID;
    const tracePath = process.env.REXTORA_STRATEGY_STORE_PAPER_TRACE;
    const targetId = process.env.REXTORA_STRATEGY_STORE_PAPER_TARGET_ID;
    if (!storeRoot || !firstRecordId || !tracePath || !targetId) {
      throw new Error("Isolated Paper selection crash inputs are missing.");
    }
    const recordPath = path.join(storeRoot, `${firstRecordId}.json`);
    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((source, target) => {
      if (String(target) === recordPath && String(source).endsWith(".tmp")) {
        const result = originalRename(source as never, target as never);
        const directoryFd = fs.openSync(path.dirname(recordPath), "r");
        try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
        const persisted = JSON.parse(fs.readFileSync(recordPath, "utf8")) as {
          id?: string;
          paperActive?: boolean;
        };
        fs.writeFileSync(tracePath, JSON.stringify({
          firstRecordId,
          targetId,
          persistedId: persisted.id,
          persistedPaperActive: persisted.paperActive,
        }));
        process.reallyExit(88);
        return result;
      }
      return originalRename(source as never, target as never);
    });

    setPaperActiveStrategy(targetId);
    renameSpy.mockRestore();
    throw new Error("Child did not terminate after the first Paper target record write.");
  });
  test("child terminates after the final Paper target record is durable", () => {
    const storeRoot = process.env.REXTORA_STRATEGIES_DIR;
    const finalRecordId = process.env.REXTORA_STRATEGY_STORE_PAPER_FINAL_RECORD_ID;
    const tracePath = process.env.REXTORA_STRATEGY_STORE_PAPER_FINAL_TRACE;
    const targetId = process.env.REXTORA_STRATEGY_STORE_PAPER_FINAL_TARGET_ID;
    if (!storeRoot || !finalRecordId || !tracePath || !targetId) {
      throw new Error("Isolated final Paper selection crash inputs are missing.");
    }
    const recordPath = path.join(storeRoot, `${finalRecordId}.json`);
    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((source, target) => {
      if (String(target) === recordPath && String(source).endsWith(".tmp")) {
        const result = originalRename(source as never, target as never);
        const directoryFd = fs.openSync(path.dirname(recordPath), "r");
        try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
        const persisted = JSON.parse(fs.readFileSync(recordPath, "utf8")) as {
          id?: string;
          paperActive?: boolean;
        };
        fs.writeFileSync(tracePath, JSON.stringify({
          finalRecordId,
          targetId,
          persistedId: persisted.id,
          persistedPaperActive: persisted.paperActive,
        }));
        process.reallyExit(89);
        return result;
      }
      return originalRename(source as never, target as never);
    });

    setPaperActiveStrategy(targetId);
    renameSpy.mockRestore();
    throw new Error("Child did not terminate after the final Paper target record write.");
  });
  test("child terminates after the selected Live target record is durable", () => {
    const storeRoot = process.env.REXTORA_STRATEGIES_DIR;
    const firstRecordId = process.env.REXTORA_STRATEGY_STORE_LIVE_FIRST_RECORD_ID;
    const tracePath = process.env.REXTORA_STRATEGY_STORE_LIVE_TRACE;
    const targetId = process.env.REXTORA_STRATEGY_STORE_LIVE_TARGET_ID;
    if (!storeRoot || !firstRecordId || !tracePath || !targetId) {
      throw new Error("Isolated Live target crash inputs are missing.");
    }
    const recordPath = path.join(storeRoot, `${firstRecordId}.json`);
    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((source, target) => {
      if (String(target) === recordPath && String(source).endsWith(".tmp")) {
        const result = originalRename(source as never, target as never);
        const directoryFd = fs.openSync(path.dirname(recordPath), "r");
        try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
        const persisted = JSON.parse(fs.readFileSync(recordPath, "utf8")) as {
          id?: string;
          liveActive?: boolean;
        };
        fs.writeFileSync(tracePath, JSON.stringify({
          firstRecordId,
          targetId,
          persistedId: persisted.id,
          persistedLiveActive: persisted.liveActive,
        }));
        // This mutates only the disposable store's target metadata. It never
        // activates the Live runtime or calls an exchange endpoint.
        process.reallyExit(88);
        return result;
      }
      return originalRename(source as never, target as never);
    });

    setLiveActiveStrategy(targetId);
    renameSpy.mockRestore();
    throw new Error("Child did not terminate after the first Live target record write.");
  });
  test("fresh child reports the persisted Live target after process loss", () => {
    const reportPath = process.env.REXTORA_STRATEGY_STORE_LIVE_PROBE_REPORT;
    if (!reportPath) throw new Error("Live target reload probe report path is missing.");
    const strategies = listStrategies();
    fs.writeFileSync(reportPath, JSON.stringify({
      activeId: getLiveActiveStrategy()?.id ?? null,
      strategies: strategies.map(({ id, ownerUserId, paramsHash, strategyHash, liveActive, liveEligible }) => ({
        id, ownerUserId, paramsHash, strategyHash, liveActive, liveEligible,
      })),
    }));
  });
  test("fresh child reloads the Paper target state after process loss", () => {
    const storeRoot = process.env.REXTORA_STRATEGIES_DIR;
    const reportPath = process.env.REXTORA_STRATEGY_STORE_PAPER_PROBE_REPORT;
    if (!storeRoot || !reportPath) throw new Error("Paper target reload probe inputs are missing.");
    const strategies = listStrategies();
    let active: { id: string } | null = null;
    let resolution: "unique" | "none" | "ambiguous" = "none";
    try {
      active = getPaperActiveStrategy();
      resolution = active ? "unique" : "none";
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("모의매매 적용 전략이 둘 이상 감지되어 안전하게 선택할 수 없습니다")) {
        throw error;
      }
      resolution = "ambiguous";
    }
    fs.writeFileSync(reportPath, JSON.stringify({
      resolution,
      activeId: active?.id ?? null,
      strategies: strategies.map(({ id, ownerUserId, paramsHash, strategyHash, paperActive }) => ({
        id,
        ownerUserId,
        paramsHash,
        strategyHash,
        paperActive,
      })),
    }));
  });
  test("fresh child reconciles updated strategy metadata after process loss", () => {
    const reportPath = process.env.REXTORA_STRATEGY_STORE_UPDATE_PROBE_REPORT;
    if (!reportPath) throw new Error("Strategy update reload probe report path is missing.");
    const strategies = listStrategies();
    const strategyId = process.env.REXTORA_STRATEGY_STORE_UPDATE_ID;
    const strategy = strategyId ? getStrategyById(strategyId) : undefined;
    fs.writeFileSync(reportPath, JSON.stringify({
      strategies: strategies.map(({ id, name, ownerUserId, paramsHash, strategyHash }) => ({
        id,
        name,
        ownerUserId,
        paramsHash,
        strategyHash,
      })),
      strategy: strategy ? {
        id: strategy.id,
        name: strategy.name,
        ownerUserId: strategy.ownerUserId,
        paramsHash: strategy.paramsHash,
        strategyHash: strategy.strategyHash,
      } : null,
    }));
  });
} else {
  test("same-key create retry indexes the exact durable strategy after writer process loss", () => {
    const isolated = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-strategy-store-crash-recovery-"));
    const previousDataRoot = process.env.REXTORA_DATA_DIR;
    const previousExplicitRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      const baseline = createStrategy({ name: "Existing indexed strategy", ownerUserId: "store-crash-owner" });
      const indexPath = path.join(isolated.root, "index.json");
      const indexBefore = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
        strategies?: Array<{ id?: string }>;
      };
      expect(indexBefore.strategies?.map((row) => row.id)).toEqual([baseline.id]);

      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const child = spawnSync(process.execPath, [
        vitestBin,
        "run",
        "tests/strategyStoreProcessLossRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child terminates after new strategy file is durable but before index replacement",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGY_STORE_CRASH_CHILD: "1",
          REXTORA_STRATEGIES_DIR: isolated.root,
          REXTORA_DATA_DIR: dataRoot,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);

      const indexBeforeRecovery = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
        strategies?: Array<{ id?: string }>;
      };
      expect(indexBeforeRecovery.strategies?.map((row) => row.id)).toEqual([baseline.id]);
      const unindexedRecords = fs.readdirSync(isolated.root)
        .filter((name) => name.endsWith(".json") && name !== "index.json")
        .map((name) => JSON.parse(fs.readFileSync(path.join(isolated.root, name), "utf8")) as {
          id?: string;
          name?: string;
          ownerUserId?: string;
          strategyHash?: string;
        })
        .filter((record) => record.name === RECOVERY_NAME);
      expect(unindexedRecords).toHaveLength(1);
      const orphan = unindexedRecords[0]!;
      expect(orphan).toMatchObject({ ownerUserId: RECOVERY_OWNER });
      expect(orphan.strategyHash).toMatch(/^[a-f0-9]{64}$/);
      const orphanPath = path.join(isolated.root, `${orphan.id}.json`);
      const orphanBytes = fs.readFileSync(orphanPath, "utf8");

      fs.writeFileSync(orphanPath, JSON.stringify({ ...orphan, ownerUserId: "different-owner" }));
      expect(() => createStrategyIdempotently(
        { name: RECOVERY_NAME, ownerUserId: RECOVERY_OWNER },
        RECOVERY_KEY,
      )).toThrow(StrategyCreateIdempotencyConflictError);
      const indexAfterConflict = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
        strategies?: Array<{ id?: string }>;
      };
      expect(indexAfterConflict.strategies?.map((row) => row.id)).toEqual([baseline.id]);

      fs.writeFileSync(orphanPath, "{corrupt-json");
      expect(() => createStrategyIdempotently(
        { name: RECOVERY_NAME, ownerUserId: RECOVERY_OWNER },
        RECOVERY_KEY,
      )).toThrow(StrategyCreateIdempotencyOutcomeUnknownError);
      const indexAfterCorruptRecord = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
        strategies?: Array<{ id?: string }>;
      };
      expect(indexAfterCorruptRecord.strategies?.map((row) => row.id)).toEqual([baseline.id]);
      fs.writeFileSync(orphanPath, orphanBytes);

      const recovered = createStrategyIdempotently({ name: RECOVERY_NAME, ownerUserId: RECOVERY_OWNER }, RECOVERY_KEY);
      const indexAfterRecovery = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
        strategies?: Array<{ id?: string; name?: string }>;
      };
      expect(recovered.id).toBe(orphan.id);
      expect(getStrategyById(orphan.id!)).toMatchObject({
        id: orphan.id,
        name: RECOVERY_NAME,
        ownerUserId: RECOVERY_OWNER,
        strategyHash: orphan.strategyHash,
      });
      expect(indexAfterRecovery.strategies?.filter((row) => row.id === orphan.id)).toEqual([
        expect.objectContaining({ id: orphan.id, name: RECOVERY_NAME }),
      ]);
      expect(listStrategies().filter((record) => record.id === orphan.id)).toHaveLength(1);
      expect(fs.existsSync(path.join(isolated.root, ".strategy-store.lock"))).toBe(false);
      expect(fs.existsSync(path.join(isolated.root, ".strategy-store.lock.recovery"))).toBe(false);
    } finally {
      isolated.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
      if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previousDataRoot;
      if (previousExplicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicitRoot;
    }
  });

  test("fresh process reconciles a durable strategy update after writer process loss", () => {
    const isolated = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-strategy-update-crash-recovery-"));
    const previous = {
      dataRoot: process.env.REXTORA_DATA_DIR,
      explicitRoot: process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT,
      strategyId: process.env.REXTORA_STRATEGY_STORE_UPDATE_ID,
      updatedName: process.env.REXTORA_STRATEGY_STORE_UPDATE_NAME,
      trace: process.env.REXTORA_STRATEGY_STORE_UPDATE_TRACE,
      report: process.env.REXTORA_STRATEGY_STORE_UPDATE_PROBE_REPORT,
    };
    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      const strategy = createStrategy({ name: "Before interrupted save", ownerUserId: RECOVERY_OWNER });
      const indexPath = path.join(isolated.root, "index.json");
      const strategyPath = path.join(isolated.root, `${strategy.id}.json`);
      const originalIndex = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
        strategies?: Array<{ id?: string; name?: string }>;
      };
      const originalRow = originalIndex.strategies?.find((row) => row.id === strategy.id);
      expect(originalRow?.name).toBe("Before interrupted save");
      const tracePath = path.join(dataRoot, "strategy-update-crash-trace.json");
      const reportPath = path.join(dataRoot, "strategy-update-reload-report.json");
      const updatedName = "After interrupted save";
      process.env.REXTORA_STRATEGY_STORE_UPDATE_ID = strategy.id;
      process.env.REXTORA_STRATEGY_STORE_UPDATE_NAME = updatedName;
      process.env.REXTORA_STRATEGY_STORE_UPDATE_TRACE = tracePath;
      process.env.REXTORA_STRATEGY_STORE_UPDATE_PROBE_REPORT = reportPath;

      const writer = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/strategyStoreProcessLossRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child terminates after a strategy update is durable but before index replacement",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGY_STORE_CRASH_CHILD: "1",
          REXTORA_STRATEGIES_DIR: isolated.root,
          REXTORA_DATA_DIR: dataRoot,
        },
      });
      expect(writer.status, `${writer.stdout}\n${writer.stderr}`).toBe(1);
      expect(`${writer.stdout}\n${writer.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);
      expect(JSON.parse(fs.readFileSync(tracePath, "utf8"))).toEqual({
        strategyId: strategy.id,
        persistedId: strategy.id,
        persistedName: updatedName,
        ownerUserId: RECOVERY_OWNER,
      });

      const durableRecord = JSON.parse(fs.readFileSync(strategyPath, "utf8")) as {
        id?: string;
        name?: string;
        ownerUserId?: string | null;
        paramsHash?: string;
        strategyHash?: string;
      };
      const staleIndex = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
        strategies?: Array<{ id?: string; name?: string }>;
      };
      expect(durableRecord).toMatchObject({ id: strategy.id, name: updatedName, ownerUserId: RECOVERY_OWNER });
      expect(durableRecord.paramsHash).toBe(strategy.paramsHash);
      expect(durableRecord.strategyHash).toBe(strategy.strategyHash);
      expect(staleIndex.strategies?.find((row) => row.id === strategy.id)?.name).toBe("Before interrupted save");

      const reader = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/strategyStoreProcessLossRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "fresh child reconciles updated strategy metadata after process loss",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGY_STORE_CRASH_CHILD: "1",
          REXTORA_STRATEGIES_DIR: isolated.root,
          REXTORA_DATA_DIR: dataRoot,
        },
      });
      expect(reader.status, `${reader.stdout}\n${reader.stderr}`).toBe(0);
      const report = JSON.parse(fs.readFileSync(reportPath, "utf8")) as {
        strategies?: Array<{ id?: string; name?: string; ownerUserId?: string | null; paramsHash?: string; strategyHash?: string }>;
        strategy?: { id?: string; name?: string; ownerUserId?: string | null; paramsHash?: string; strategyHash?: string } | null;
      };
      expect(report.strategies).toEqual([expect.objectContaining({
        id: strategy.id,
        name: updatedName,
        ownerUserId: RECOVERY_OWNER,
        paramsHash: strategy.paramsHash,
        strategyHash: strategy.strategyHash,
      })]);
      expect(report.strategy).toMatchObject({
        id: strategy.id,
        name: updatedName,
        ownerUserId: RECOVERY_OWNER,
        paramsHash: strategy.paramsHash,
        strategyHash: strategy.strategyHash,
      });
      const repairedIndex = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
        strategies?: Array<{ id?: string; name?: string; ownerUserId?: string | null; paramsHash?: string; strategyHash?: string }>;
      };
      expect(repairedIndex.strategies).toEqual([expect.objectContaining({
        id: strategy.id,
        name: updatedName,
        paramsHash: strategy.paramsHash,
        strategyHash: strategy.strategyHash,
      })]);
      expect(ensureStrategyStore().filter((record) => record.id === strategy.id)).toHaveLength(1);
    } finally {
      isolated.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
      if (previous.dataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previous.dataRoot;
      if (previous.explicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previous.explicitRoot;
      if (previous.strategyId === undefined) delete process.env.REXTORA_STRATEGY_STORE_UPDATE_ID;
      else process.env.REXTORA_STRATEGY_STORE_UPDATE_ID = previous.strategyId;
      if (previous.updatedName === undefined) delete process.env.REXTORA_STRATEGY_STORE_UPDATE_NAME;
      else process.env.REXTORA_STRATEGY_STORE_UPDATE_NAME = previous.updatedName;
      if (previous.trace === undefined) delete process.env.REXTORA_STRATEGY_STORE_UPDATE_TRACE;
      else process.env.REXTORA_STRATEGY_STORE_UPDATE_TRACE = previous.trace;
      if (previous.report === undefined) delete process.env.REXTORA_STRATEGY_STORE_UPDATE_PROBE_REPORT;
      else process.env.REXTORA_STRATEGY_STORE_UPDATE_PROBE_REPORT = previous.report;
    }
  }, 60_000);

  test("exact update retry removes a dead-writer temp after loss before atomic rename", () => {
    const isolated = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-strategy-update-pre-rename-recovery-"));
    const previous = {
      dataRoot: process.env.REXTORA_DATA_DIR,
      explicitRoot: process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT,
      strategyId: process.env.REXTORA_STRATEGY_STORE_PRE_RENAME_ID,
      updatedName: process.env.REXTORA_STRATEGY_STORE_PRE_RENAME_NAME,
      trace: process.env.REXTORA_STRATEGY_STORE_PRE_RENAME_TRACE,
    };
    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      const strategy = createStrategy({ name: "Before pre-rename interruption", ownerUserId: RECOVERY_OWNER });
      const tracePath = path.join(dataRoot, "pre-rename-crash-trace.json");
      const updatedName = "Replayed update after pre-rename interruption";
      process.env.REXTORA_STRATEGY_STORE_PRE_RENAME_ID = strategy.id;
      process.env.REXTORA_STRATEGY_STORE_PRE_RENAME_NAME = updatedName;
      process.env.REXTORA_STRATEGY_STORE_PRE_RENAME_TRACE = tracePath;

      const child = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/strategyStoreProcessLossRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child terminates after an update temp is durable but before atomic rename",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGY_STORE_CRASH_CHILD: "1",
          REXTORA_STRATEGIES_DIR: isolated.root,
          REXTORA_DATA_DIR: dataRoot,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);

      const trace = JSON.parse(fs.readFileSync(tracePath, "utf8")) as {
        tempName: string;
        payload: { id?: string; name?: string };
      };
      expect(trace.payload).toMatchObject({ id: strategy.id, name: updatedName });
      const strategyPath = path.join(isolated.root, `${strategy.id}.json`);
      expect(JSON.parse(fs.readFileSync(strategyPath, "utf8"))).toMatchObject({
        id: strategy.id,
        name: "Before pre-rename interruption",
      });
      expect(fs.existsSync(path.join(isolated.root, trace.tempName))).toBe(true);

      const retry = saveStrategy(strategy.id, { name: updatedName });
      expect(retry.name).toBe(updatedName);
      const matchingTemps = fs.readdirSync(isolated.root).filter((name) =>
        name.startsWith(`${strategy.id}.json.`) && name.endsWith(".tmp"),
      );
      expect(matchingTemps).toEqual([]);
      const repairedIndex = JSON.parse(fs.readFileSync(path.join(isolated.root, "index.json"), "utf8")) as {
        strategies?: Array<{ id?: string; name?: string }>;
      };
      expect(repairedIndex.strategies?.filter((row) => row.id === strategy.id)).toEqual([
        expect.objectContaining({ id: strategy.id, name: updatedName }),
      ]);
    } finally {
      isolated.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
      if (previous.dataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previous.dataRoot;
      if (previous.explicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previous.explicitRoot;
      if (previous.strategyId === undefined) delete process.env.REXTORA_STRATEGY_STORE_PRE_RENAME_ID;
      else process.env.REXTORA_STRATEGY_STORE_PRE_RENAME_ID = previous.strategyId;
      if (previous.updatedName === undefined) delete process.env.REXTORA_STRATEGY_STORE_PRE_RENAME_NAME;
      else process.env.REXTORA_STRATEGY_STORE_PRE_RENAME_NAME = previous.updatedName;
      if (previous.trace === undefined) delete process.env.REXTORA_STRATEGY_STORE_PRE_RENAME_TRACE;
      else process.env.REXTORA_STRATEGY_STORE_PRE_RENAME_TRACE = previous.trace;
    }
  }, 60_000);

  test("startup reconciliation repairs the index after strategy deletion process loss", () => {
    const isolated = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-strategy-delete-crash-recovery-"));
    const previousDataRoot = process.env.REXTORA_DATA_DIR;
    const previousExplicitRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    const previousDeleteId = process.env.REXTORA_STRATEGY_STORE_DELETE_ID;
    const previousDeleteTrace = process.env.REXTORA_STRATEGY_STORE_DELETE_TRACE;
    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      const strategy = createStrategy({ name: "Delete process-loss fixture", ownerUserId: "delete-crash-owner" });
      const indexPath = path.join(isolated.root, "index.json");
      const strategyPath = path.join(isolated.root, `${strategy.id}.json`);
      const indexBefore = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
        strategies?: Array<{ id?: string }>;
      };
      expect(indexBefore.strategies?.map((row) => row.id)).toEqual([strategy.id]);
      expect(fs.existsSync(strategyPath)).toBe(true);

      const tracePath = path.join(dataRoot, "delete-crash-trace.json");
      process.env.REXTORA_STRATEGY_STORE_DELETE_ID = strategy.id;
      process.env.REXTORA_STRATEGY_STORE_DELETE_TRACE = tracePath;
      const child = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/strategyStoreProcessLossRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child terminates after strategy deletion unlink but before index replacement",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGY_STORE_CRASH_CHILD: "1",
          REXTORA_STRATEGIES_DIR: isolated.root,
          REXTORA_DATA_DIR: dataRoot,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);
      expect(JSON.parse(fs.readFileSync(tracePath, "utf8"))).toEqual({
        strategyId: strategy.id,
        fileExists: false,
      });

      const indexBeforeRecovery = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
        strategies?: Array<{ id?: string }>;
      };
      expect(indexBeforeRecovery.strategies?.map((row) => row.id)).toEqual([strategy.id]);
      expect(fs.existsSync(strategyPath)).toBe(false);
      expect(listStrategies()).toEqual([]);
      // The next normal store initialization repairs the stale index without
      // resurrecting a record whose deletion unlink was already durable.
      expect(ensureStrategyStore()).toEqual([]);
      expect(JSON.parse(fs.readFileSync(indexPath, "utf8"))).toMatchObject({ strategies: [] });
      expect(getStrategyById(strategy.id)).toBeUndefined();
      expect(ensureStrategyStore()).toEqual([]);
    } finally {
      isolated.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
      if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previousDataRoot;
      if (previousExplicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicitRoot;
      if (previousDeleteId === undefined) delete process.env.REXTORA_STRATEGY_STORE_DELETE_ID;
      else process.env.REXTORA_STRATEGY_STORE_DELETE_ID = previousDeleteId;
      if (previousDeleteTrace === undefined) delete process.env.REXTORA_STRATEGY_STORE_DELETE_TRACE;
      else process.env.REXTORA_STRATEGY_STORE_DELETE_TRACE = previousDeleteTrace;
    }
  });

  test("Paper target selection process loss never resolves an ambiguous target", () => {
    const isolated = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-target-crash-recovery-"));
    const previous = {
      dataRoot: process.env.REXTORA_DATA_DIR,
      explicitRoot: process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT,
      firstRecordId: process.env.REXTORA_STRATEGY_STORE_PAPER_FIRST_RECORD_ID,
      trace: process.env.REXTORA_STRATEGY_STORE_PAPER_TRACE,
      targetId: process.env.REXTORA_STRATEGY_STORE_PAPER_TARGET_ID,
    };
    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      const first = createStrategy({ name: "Paper crash switch first", ownerUserId: "paper-crash-owner" });
      const second = createStrategy({ name: "Paper crash switch second", ownerUserId: "paper-crash-owner" });
      setPaperActiveStrategy(second.id);
      const orderedIds = listStrategies().map((strategy) => strategy.id);
      const firstWrittenId = orderedIds[0];
      expect(firstWrittenId).toBeTruthy();
      expect([first.id, second.id]).toContain(firstWrittenId);

      const tracePath = path.join(dataRoot, "paper-selection-crash-trace.json");
      process.env.REXTORA_STRATEGY_STORE_PAPER_FIRST_RECORD_ID = firstWrittenId!;
      process.env.REXTORA_STRATEGY_STORE_PAPER_TARGET_ID = first.id;
      process.env.REXTORA_STRATEGY_STORE_PAPER_TRACE = tracePath;
      const child = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/strategyStoreProcessLossRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child terminates after the first Paper target record is durable",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGY_STORE_CRASH_CHILD: "1",
          REXTORA_STRATEGIES_DIR: isolated.root,
          REXTORA_DATA_DIR: dataRoot,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);
      expect(JSON.parse(fs.readFileSync(tracePath, "utf8"))).toEqual({
        firstRecordId: firstWrittenId,
        targetId: first.id,
        persistedId: firstWrittenId,
        persistedPaperActive: firstWrittenId === first.id,
      });

      const recordState = [first, second].map((strategy) => {
        const persisted = JSON.parse(fs.readFileSync(
          path.join(isolated.root, `${strategy.id}.json`),
          "utf8",
        )) as { id?: string; ownerUserId?: string | null; paramsHash?: string; strategyHash?: string; paperActive?: boolean };
        return {
          id: persisted.id,
          ownerUserId: persisted.ownerUserId,
          paramsHash: persisted.paramsHash,
          strategyHash: persisted.strategyHash,
          paperActive: persisted.paperActive,
        };
      });
      const activeIds = recordState.filter((record) => record.paperActive).map((record) => record.id);
      expect(activeIds).toEqual(firstWrittenId === first.id ? [first.id, second.id] : []);
      expect(recordState).toEqual([
        expect.objectContaining({ id: first.id, ownerUserId: "paper-crash-owner", paramsHash: first.paramsHash, strategyHash: first.strategyHash }),
        expect.objectContaining({ id: second.id, ownerUserId: "paper-crash-owner", paramsHash: second.paramsHash, strategyHash: second.strategyHash }),
      ]);

      const probeReportPath = path.join(dataRoot, "paper-selection-reload-report.json");
      const probe = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/strategyStoreProcessLossRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "fresh child reloads the Paper target state after process loss",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGY_STORE_CRASH_CHILD: "1",
          REXTORA_STRATEGIES_DIR: isolated.root,
          REXTORA_DATA_DIR: dataRoot,
          REXTORA_STRATEGY_STORE_PAPER_PROBE_REPORT: probeReportPath,
        },
      });
      expect(probe.status, `${probe.stdout}\n${probe.stderr}`).toBe(0);
      const freshProcessState = JSON.parse(fs.readFileSync(probeReportPath, "utf8")) as {
        resolution: "unique" | "none" | "ambiguous";
        activeId: string | null;
        strategies: typeof recordState;
      };
      expect(freshProcessState.strategies.filter((record) => [first.id, second.id].includes(record.id))
        .map(({ id, ownerUserId, paramsHash, strategyHash, paperActive }) => ({
          id, ownerUserId, paramsHash, strategyHash, paperActive,
        }))).toEqual(recordState);
      expect(freshProcessState.resolution).toBe(activeIds.length === 2 ? "ambiguous" : "none");
      expect(freshProcessState.activeId).toBeNull();

      if (activeIds.length === 2) {
        expect(() => getPaperActiveStrategy()).toThrow(/둘 이상 감지되어 안전하게 선택할 수 없습니다/);
      } else {
        expect(activeIds).toHaveLength(0);
        expect(getPaperActiveStrategy()).toBeNull();
      }

      const listAfterRestartRead = listStrategies();
      const index = JSON.parse(fs.readFileSync(path.join(isolated.root, "index.json"), "utf8")) as {
        strategies?: Array<{ id?: string; paperActive?: boolean }>;
      };
      expect(index.strategies?.filter((row) => [first.id, second.id].includes(row.id ?? ""))
        .map((row) => ({ id: row.id, paperActive: row.paperActive })))
        .toEqual(recordState.map(({ id, paperActive }) => ({ id, paperActive })));
      expect(listAfterRestartRead.filter((strategy) => [first.id, second.id].includes(strategy.id))
        .map(({ id, paperActive }) => ({ id, paperActive })))
        .toEqual(recordState.map(({ id, paperActive }) => ({ id, paperActive })));
      expect(fs.readdirSync(dataRoot).filter((name) => name.includes("paper") || name.includes("order")).sort())
        .toEqual(["paper-selection-crash-trace.json", "paper-selection-reload-report.json"].sort());
    } finally {
      isolated.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
      if (previous.dataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previous.dataRoot;
      if (previous.explicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previous.explicitRoot;
      if (previous.firstRecordId === undefined) delete process.env.REXTORA_STRATEGY_STORE_PAPER_FIRST_RECORD_ID;
      else process.env.REXTORA_STRATEGY_STORE_PAPER_FIRST_RECORD_ID = previous.firstRecordId;
      if (previous.trace === undefined) delete process.env.REXTORA_STRATEGY_STORE_PAPER_TRACE;
      else process.env.REXTORA_STRATEGY_STORE_PAPER_TRACE = previous.trace;
      if (previous.targetId === undefined) delete process.env.REXTORA_STRATEGY_STORE_PAPER_TARGET_ID;
      else process.env.REXTORA_STRATEGY_STORE_PAPER_TARGET_ID = previous.targetId;
    }
  }, 60_000);

  test("Paper target selection recovers the exact target after the final record is durable", () => {
    const isolated = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-target-final-crash-"));
    const previous = {
      dataRoot: process.env.REXTORA_DATA_DIR,
      explicitRoot: process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT,
      finalRecordId: process.env.REXTORA_STRATEGY_STORE_PAPER_FINAL_RECORD_ID,
      trace: process.env.REXTORA_STRATEGY_STORE_PAPER_FINAL_TRACE,
      targetId: process.env.REXTORA_STRATEGY_STORE_PAPER_FINAL_TARGET_ID,
      probeReport: process.env.REXTORA_STRATEGY_STORE_PAPER_PROBE_REPORT,
    };
    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      const current = createStrategy({ name: "Paper final crash current", ownerUserId: "paper-final-crash-owner" });
      const replacement = createStrategy({ name: "Paper final crash replacement", ownerUserId: "paper-final-crash-owner" });
      setPaperActiveStrategy(current.id);
      const orderedIds = listStrategies().map((strategy) => strategy.id);
      const finalWrittenId = orderedIds.at(-1);
      expect(finalWrittenId).toBeTruthy();
      expect([current.id, replacement.id]).toContain(finalWrittenId);

      const indexPath = path.join(isolated.root, "index.json");
      const indexBefore = fs.readFileSync(indexPath, "utf8");
      const tracePath = path.join(dataRoot, "paper-final-selection-crash-trace.json");
      process.env.REXTORA_STRATEGY_STORE_PAPER_FINAL_RECORD_ID = finalWrittenId!;
      process.env.REXTORA_STRATEGY_STORE_PAPER_FINAL_TARGET_ID = replacement.id;
      process.env.REXTORA_STRATEGY_STORE_PAPER_FINAL_TRACE = tracePath;
      const child = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/strategyStoreProcessLossRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child terminates after the final Paper target record is durable",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGY_STORE_CRASH_CHILD: "1",
          REXTORA_STRATEGIES_DIR: isolated.root,
          REXTORA_DATA_DIR: dataRoot,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);
      expect(JSON.parse(fs.readFileSync(tracePath, "utf8"))).toEqual({
        finalRecordId: finalWrittenId,
        targetId: replacement.id,
        persistedId: finalWrittenId,
        persistedPaperActive: finalWrittenId === replacement.id,
      });

      const onDisk = [current, replacement].map((strategy) => JSON.parse(fs.readFileSync(
        path.join(isolated.root, `${strategy.id}.json`),
        "utf8",
      )) as { id?: string; ownerUserId?: string | null; paramsHash?: string; strategyHash?: string; paperActive?: boolean });
      expect(onDisk.map(({ id, ownerUserId, paramsHash, strategyHash, paperActive }) => ({
        id, ownerUserId, paramsHash, strategyHash, paperActive,
      }))).toEqual([
        { id: current.id, ownerUserId: "paper-final-crash-owner", paramsHash: current.paramsHash, strategyHash: current.strategyHash, paperActive: false },
        { id: replacement.id, ownerUserId: "paper-final-crash-owner", paramsHash: replacement.paramsHash, strategyHash: replacement.strategyHash, paperActive: true },
      ]);
      expect(fs.readFileSync(indexPath, "utf8")).toBe(indexBefore);

      const probeReportPath = path.join(dataRoot, "paper-final-selection-reload-report.json");
      process.env.REXTORA_STRATEGY_STORE_PAPER_PROBE_REPORT = probeReportPath;
      const probe = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/strategyStoreProcessLossRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "fresh child reloads the Paper target state after process loss",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGY_STORE_CRASH_CHILD: "1",
          REXTORA_STRATEGIES_DIR: isolated.root,
          REXTORA_DATA_DIR: dataRoot,
          REXTORA_STRATEGY_STORE_PAPER_PROBE_REPORT: probeReportPath,
        },
      });
      expect(probe.status, `${probe.stdout}\n${probe.stderr}`).toBe(0);
      const reloaded = JSON.parse(fs.readFileSync(probeReportPath, "utf8")) as {
        resolution: "unique" | "none" | "ambiguous";
        activeId: string | null;
        strategies: Array<{ id: string; ownerUserId: string; paramsHash: string; strategyHash: string; paperActive: boolean }>;
      };
      expect(reloaded.resolution).toBe("unique");
      expect(reloaded.activeId).toBe(replacement.id);
      expect(reloaded.strategies.filter(({ id }) => [current.id, replacement.id].includes(id)))
        .toEqual(onDisk.map(({ id, ownerUserId, paramsHash, strategyHash, paperActive }) => ({
          id, ownerUserId, paramsHash, strategyHash, paperActive,
        })));
      const repairedIndex = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
        strategies?: Array<{ id?: string; paperActive?: boolean }>;
      };
      expect(repairedIndex.strategies?.filter(({ id }) => [current.id, replacement.id].includes(id ?? ""))
        .map(({ id, paperActive }) => ({ id, paperActive })))
        .toEqual([{ id: current.id, paperActive: false }, { id: replacement.id, paperActive: true }]);
      expect(fs.readdirSync(dataRoot).filter((name) => name.includes("paper") || name.includes("order")).sort())
        .toEqual(["paper-final-selection-crash-trace.json", "paper-final-selection-reload-report.json"].sort());
    } finally {
      isolated.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
      if (previous.dataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previous.dataRoot;
      if (previous.explicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previous.explicitRoot;
      if (previous.finalRecordId === undefined) delete process.env.REXTORA_STRATEGY_STORE_PAPER_FINAL_RECORD_ID;
      else process.env.REXTORA_STRATEGY_STORE_PAPER_FINAL_RECORD_ID = previous.finalRecordId;
      if (previous.trace === undefined) delete process.env.REXTORA_STRATEGY_STORE_PAPER_FINAL_TRACE;
      else process.env.REXTORA_STRATEGY_STORE_PAPER_FINAL_TRACE = previous.trace;
      if (previous.targetId === undefined) delete process.env.REXTORA_STRATEGY_STORE_PAPER_FINAL_TARGET_ID;
      else process.env.REXTORA_STRATEGY_STORE_PAPER_FINAL_TARGET_ID = previous.targetId;
      if (previous.probeReport === undefined) delete process.env.REXTORA_STRATEGY_STORE_PAPER_PROBE_REPORT;
      else process.env.REXTORA_STRATEGY_STORE_PAPER_PROBE_REPORT = previous.probeReport;
    }
  }, 60_000);

  test("Live target selection process loss stays unresolved instead of choosing a partial target", () => {
    const isolated = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-live-target-crash-recovery-"));
    const previous = {
      dataRoot: process.env.REXTORA_DATA_DIR,
      explicitRoot: process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT,
      firstRecordId: process.env.REXTORA_STRATEGY_STORE_LIVE_FIRST_RECORD_ID,
      trace: process.env.REXTORA_STRATEGY_STORE_LIVE_TRACE,
      targetId: process.env.REXTORA_STRATEGY_STORE_LIVE_TARGET_ID,
      probeReport: process.env.REXTORA_STRATEGY_STORE_LIVE_PROBE_REPORT,
    };
    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      const current = createStrategy({ name: "Live crash current target", ownerUserId: "live-crash-owner" });
      const replacement = createStrategy({ name: "Live crash replacement target", ownerUserId: "live-crash-owner" });
      setLiveActiveStrategy(current.id);
      const ids = [current.id, replacement.id];
      const firstWrittenId = listStrategies()[0]?.id;
      expect(firstWrittenId).toBeTruthy();
      expect(ids).toContain(firstWrittenId);

      const tracePath = path.join(dataRoot, "live-selection-crash-trace.json");
      process.env.REXTORA_STRATEGY_STORE_LIVE_FIRST_RECORD_ID = firstWrittenId!;
      process.env.REXTORA_STRATEGY_STORE_LIVE_TARGET_ID = replacement.id;
      process.env.REXTORA_STRATEGY_STORE_LIVE_TRACE = tracePath;
      const child = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/strategyStoreProcessLossRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child terminates after the selected Live target record is durable",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGY_STORE_CRASH_CHILD: "1",
          REXTORA_STRATEGIES_DIR: isolated.root,
          REXTORA_DATA_DIR: dataRoot,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);
      expect(JSON.parse(fs.readFileSync(tracePath, "utf8"))).toEqual({
        firstRecordId: firstWrittenId,
        targetId: replacement.id,
        persistedId: firstWrittenId,
        persistedLiveActive: firstWrittenId === replacement.id,
      });

      const recordState = ids.map((id) => {
        const persisted = JSON.parse(fs.readFileSync(path.join(isolated.root, `${id}.json`), "utf8")) as {
          id?: string;
          ownerUserId?: string | null;
          paramsHash?: string;
          strategyHash?: string;
          liveActive?: boolean;
          liveEligible?: boolean;
        };
        return {
          id: persisted.id,
          ownerUserId: persisted.ownerUserId,
          paramsHash: persisted.paramsHash,
          strategyHash: persisted.strategyHash,
          liveActive: persisted.liveActive,
          liveEligible: persisted.liveEligible,
        };
      });
      const activeCount = recordState.filter((row) => row.liveActive).length;
      expect(activeCount).not.toBe(1);
      expect(recordState).toEqual([
        expect.objectContaining({ id: current.id, ownerUserId: "live-crash-owner", paramsHash: current.paramsHash, strategyHash: current.strategyHash }),
        expect.objectContaining({ id: replacement.id, ownerUserId: "live-crash-owner", paramsHash: replacement.paramsHash, strategyHash: replacement.strategyHash }),
      ]);
      expect(fs.existsSync(path.join(dataRoot, "orders.json"))).toBe(false);

      const probeReportPath = path.join(dataRoot, "live-selection-reload-report.json");
      process.env.REXTORA_STRATEGY_STORE_LIVE_PROBE_REPORT = probeReportPath;
      const probe = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/strategyStoreProcessLossRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "fresh child reports the persisted Live target after process loss",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGY_STORE_CRASH_CHILD: "1",
          REXTORA_STRATEGIES_DIR: isolated.root,
          REXTORA_DATA_DIR: dataRoot,
          REXTORA_STRATEGY_STORE_LIVE_PROBE_REPORT: probeReportPath,
        },
      });
      expect(probe.status, `${probe.stdout}\n${probe.stderr}`).toBe(0);
      const afterRestart = JSON.parse(fs.readFileSync(probeReportPath, "utf8")) as {
        activeId: string | null;
        strategies: typeof recordState;
      };
      expect(afterRestart.activeId).toBeNull();
      expect(afterRestart.strategies).toEqual(recordState);
      expect(fs.existsSync(path.join(dataRoot, "orders.json"))).toBe(false);
    } finally {
      isolated.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
      if (previous.dataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previous.dataRoot;
      if (previous.explicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previous.explicitRoot;
      if (previous.firstRecordId === undefined) delete process.env.REXTORA_STRATEGY_STORE_LIVE_FIRST_RECORD_ID;
      else process.env.REXTORA_STRATEGY_STORE_LIVE_FIRST_RECORD_ID = previous.firstRecordId;
      if (previous.trace === undefined) delete process.env.REXTORA_STRATEGY_STORE_LIVE_TRACE;
      else process.env.REXTORA_STRATEGY_STORE_LIVE_TRACE = previous.trace;
      if (previous.targetId === undefined) delete process.env.REXTORA_STRATEGY_STORE_LIVE_TARGET_ID;
      else process.env.REXTORA_STRATEGY_STORE_LIVE_TARGET_ID = previous.targetId;
      if (previous.probeReport === undefined) delete process.env.REXTORA_STRATEGY_STORE_LIVE_PROBE_REPORT;
      else process.env.REXTORA_STRATEGY_STORE_LIVE_PROBE_REPORT = previous.probeReport;
    }
  }, 60_000);

  test("Live target selection reconciles after process loss following the last durable record", () => {
    const isolated = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-live-target-final-record-crash-"));
    const previous = {
      dataRoot: process.env.REXTORA_DATA_DIR,
      explicitRoot: process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT,
      recordId: process.env.REXTORA_STRATEGY_STORE_LIVE_FIRST_RECORD_ID,
      trace: process.env.REXTORA_STRATEGY_STORE_LIVE_TRACE,
      targetId: process.env.REXTORA_STRATEGY_STORE_LIVE_TARGET_ID,
      probeReport: process.env.REXTORA_STRATEGY_STORE_LIVE_PROBE_REPORT,
    };
    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      const current = createStrategy({ name: "Live final-record current target", ownerUserId: "live-final-record-owner" });
      const replacement = createStrategy({ name: "Live final-record replacement target", ownerUserId: "live-final-record-owner" });
      setLiveActiveStrategy(current.id);
      const ids = [current.id, replacement.id];
      const orderedIds = listStrategies().map(({ id }) => id).filter((id) => ids.includes(id));
      expect(orderedIds).toHaveLength(2);
      const lastRecordId = orderedIds.at(-1)!;
      const indexPath = path.join(isolated.root, "index.json");
      const indexBefore = fs.readFileSync(indexPath, "utf8");

      const tracePath = path.join(dataRoot, "live-selection-final-record-crash-trace.json");
      process.env.REXTORA_STRATEGY_STORE_LIVE_FIRST_RECORD_ID = lastRecordId;
      process.env.REXTORA_STRATEGY_STORE_LIVE_TARGET_ID = replacement.id;
      process.env.REXTORA_STRATEGY_STORE_LIVE_TRACE = tracePath;
      const child = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/strategyStoreProcessLossRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child terminates after the selected Live target record is durable",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGY_STORE_CRASH_CHILD: "1",
          REXTORA_STRATEGIES_DIR: isolated.root,
          REXTORA_DATA_DIR: dataRoot,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);
      expect(JSON.parse(fs.readFileSync(tracePath, "utf8"))).toEqual({
        firstRecordId: lastRecordId,
        targetId: replacement.id,
        persistedId: lastRecordId,
        persistedLiveActive: lastRecordId === replacement.id,
      });

      const persistedBeforeRestart = ids.map((id) => {
        const persisted = JSON.parse(fs.readFileSync(path.join(isolated.root, `${id}.json`), "utf8")) as {
          id?: string;
          ownerUserId?: string | null;
          paramsHash?: string;
          strategyHash?: string;
          liveActive?: boolean;
          liveEligible?: boolean;
        };
        return {
          id: persisted.id,
          ownerUserId: persisted.ownerUserId,
          paramsHash: persisted.paramsHash,
          strategyHash: persisted.strategyHash,
          liveActive: persisted.liveActive,
          liveEligible: persisted.liveEligible,
        };
      });
      expect(persistedBeforeRestart).toEqual([
        expect.objectContaining({
          id: current.id,
          ownerUserId: "live-final-record-owner",
          paramsHash: current.paramsHash,
          strategyHash: current.strategyHash,
          liveActive: false,
        }),
        expect.objectContaining({
          id: replacement.id,
          ownerUserId: "live-final-record-owner",
          paramsHash: replacement.paramsHash,
          strategyHash: replacement.strategyHash,
          liveActive: true,
          liveEligible: true,
        }),
      ]);
      expect(fs.readFileSync(indexPath, "utf8")).toBe(indexBefore);
      expect(fs.existsSync(path.join(dataRoot, "orders.json"))).toBe(false);

      const probeReportPath = path.join(dataRoot, "live-selection-final-record-reload-report.json");
      process.env.REXTORA_STRATEGY_STORE_LIVE_PROBE_REPORT = probeReportPath;
      const probe = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/strategyStoreProcessLossRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "fresh child reports the persisted Live target after process loss",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGY_STORE_CRASH_CHILD: "1",
          REXTORA_STRATEGIES_DIR: isolated.root,
          REXTORA_DATA_DIR: dataRoot,
          REXTORA_STRATEGY_STORE_LIVE_PROBE_REPORT: probeReportPath,
        },
      });
      expect(probe.status, `${probe.stdout}\n${probe.stderr}`).toBe(0);
      const afterRestart = JSON.parse(fs.readFileSync(probeReportPath, "utf8")) as {
        activeId: string | null;
        strategies: typeof persistedBeforeRestart;
      };
      expect(afterRestart.activeId).toBe(replacement.id);
      expect(afterRestart.strategies.filter((row) => ids.includes(row.id ?? ""))
        .map(({ id, ownerUserId, paramsHash, strategyHash, liveActive, liveEligible }) => ({
          id, ownerUserId, paramsHash, strategyHash, liveActive, liveEligible,
        })).sort((a, b) => String(a.id).localeCompare(String(b.id))))
        .toEqual([...persistedBeforeRestart].sort((a, b) => String(a.id).localeCompare(String(b.id))));

      const repairedIndex = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
        strategies?: Array<{ id?: string; liveActive?: boolean; liveEligible?: boolean }>;
      };
      expect(repairedIndex.strategies?.filter((row) => ids.includes(row.id ?? ""))
        .map(({ id, liveActive, liveEligible }) => ({ id, liveActive, liveEligible }))
        .sort((a, b) => String(a.id).localeCompare(String(b.id))))
        .toEqual(persistedBeforeRestart
          .map(({ id, liveActive, liveEligible }) => ({ id, liveActive, liveEligible }))
          .sort((a, b) => String(a.id).localeCompare(String(b.id))));
      expect(fs.existsSync(path.join(dataRoot, "orders.json"))).toBe(false);
    } finally {
      isolated.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
      if (previous.dataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previous.dataRoot;
      if (previous.explicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previous.explicitRoot;
      if (previous.recordId === undefined) delete process.env.REXTORA_STRATEGY_STORE_LIVE_FIRST_RECORD_ID;
      else process.env.REXTORA_STRATEGY_STORE_LIVE_FIRST_RECORD_ID = previous.recordId;
      if (previous.trace === undefined) delete process.env.REXTORA_STRATEGY_STORE_LIVE_TRACE;
      else process.env.REXTORA_STRATEGY_STORE_LIVE_TRACE = previous.trace;
      if (previous.targetId === undefined) delete process.env.REXTORA_STRATEGY_STORE_LIVE_TARGET_ID;
      else process.env.REXTORA_STRATEGY_STORE_LIVE_TARGET_ID = previous.targetId;
      if (previous.probeReport === undefined) delete process.env.REXTORA_STRATEGY_STORE_LIVE_PROBE_REPORT;
      else process.env.REXTORA_STRATEGY_STORE_LIVE_PROBE_REPORT = previous.probeReport;
    }
  }, 60_000);
}
