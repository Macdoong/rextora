import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import {
  createStrategy,
  ensureStrategyStore,
  getStrategyById,
  updateStrategyLastBacktest,
} from "../src/lib/rextora/strategy/strategyStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const childMode = process.env.REXTORA_LAST_BACKTEST_CRASH_CHILD === "1";

if (childMode) {
  test("child terminates after Backtest summary record is durable but before index replacement", () => {
    const storeRoot = process.env.REXTORA_STRATEGIES_DIR;
    const strategyId = process.env.REXTORA_LAST_BACKTEST_STRATEGY_ID;
    if (!storeRoot || !strategyId) throw new Error("Isolated Backtest summary crash inputs are missing.");
    const strategyPath = path.join(storeRoot, `${strategyId}.json`);
    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((source, target) => {
      if (String(target) === strategyPath && String(source).endsWith(".tmp")) {
        const result = originalRename(source as never, target as never);
        const directoryFd = fs.openSync(path.dirname(strategyPath), "r");
        try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
        const persisted = JSON.parse(fs.readFileSync(strategyPath, "utf8")) as {
          id?: string;
          ownerUserId?: string | null;
          lastBacktest?: { totalReturn?: number; mdd?: number; trades?: number; winRate?: number };
        };
        if (persisted.id !== strategyId || !persisted.lastBacktest) {
          throw new Error("Backtest summary was not durable at the requested crash boundary.");
        }
        process.reallyExit(89);
        return result;
      }
      return originalRename(source as never, target as never);
    });

    updateStrategyLastBacktest(strategyId, {
      totalReturn: 0.12,
      mdd: -0.08,
      trades: 14,
      winRate: 0.57,
    });
    renameSpy.mockRestore();
    throw new Error("Child did not terminate after the durable Backtest summary write.");
  });
} else {
  test("startup reconciles durable last-Backtest metadata after writer process loss", () => {
    const isolated = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-last-backtest-recovery-"));
    const previousDataRoot = process.env.REXTORA_DATA_DIR;
    const previousExplicitRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      const strategy = createStrategy({
        name: "Last Backtest process-loss fixture",
        ownerUserId: "last-backtest-recovery-owner",
      });
      const indexPath = path.join(isolated.root, "index.json");
      const strategyPath = path.join(isolated.root, `${strategy.id}.json`);
      const indexBefore = fs.readFileSync(indexPath, "utf8");
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const child = spawnSync(process.execPath, [
        vitestBin,
        "run",
        "tests/strategyLastBacktestProcessRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child terminates after Backtest summary record is durable but before index replacement",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGIES_DIR: isolated.root,
          REXTORA_DATA_DIR: dataRoot,
          REXTORA_LAST_BACKTEST_CRASH_CHILD: "1",
          REXTORA_LAST_BACKTEST_STRATEGY_ID: strategy.id,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);
      expect(fs.readFileSync(indexPath, "utf8")).toBe(indexBefore);
      const durable = JSON.parse(fs.readFileSync(strategyPath, "utf8")) as {
        id?: string;
        ownerUserId?: string | null;
        strategyHash?: string;
        paramsHash?: string;
        lastBacktest?: { totalReturn?: number; mdd?: number; trades?: number; winRate?: number };
      };
      expect(durable).toMatchObject({
        id: strategy.id,
        ownerUserId: strategy.ownerUserId,
        strategyHash: strategy.strategyHash,
        paramsHash: strategy.paramsHash,
        lastBacktest: { totalReturn: 0.12, mdd: -0.08, trades: 14, winRate: 0.57 },
      });

      const reconciled = ensureStrategyStore();
      expect(reconciled.filter((row) => row.id === strategy.id)).toHaveLength(1);
      expect(getStrategyById(strategy.id)).toMatchObject({
        id: strategy.id,
        ownerUserId: strategy.ownerUserId,
        strategyHash: strategy.strategyHash,
        paramsHash: strategy.paramsHash,
        lastBacktest: { totalReturn: 0.12, mdd: -0.08, trades: 14, winRate: 0.57 },
      });
      const indexAfter = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
        strategies?: Array<{ id?: string }>;
      };
      expect(indexAfter.strategies?.filter((row) => row.id === strategy.id)).toEqual([
        expect.objectContaining({ id: strategy.id }),
      ]);
    } finally {
      isolated.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
      if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previousDataRoot;
      if (previousExplicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicitRoot;
    }
  }, 40_000);
}
