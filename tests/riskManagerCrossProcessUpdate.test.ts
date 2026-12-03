import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { getRiskStatus, updateRiskSettings } from "../src/lib/rextora/riskManager";
import { loadRiskState, recordTradeOutcome, saveRiskState } from "../src/lib/rextora/riskStateStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";

const childMode = process.env.REXTORA_RISK_MANAGER_CHILD === "1";

if (childMode) {
  it("child records a paper trade outcome", () => {
    recordTradeOutcome(-1);
  });
} else {
  it("preserves the latest trade counters when cached settings are updated", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-risk-manager-cross-process-"));
    const previousDataRoot = process.env.REXTORA_DATA_DIR;
    const previousExplicitRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    process.env.REXTORA_DATA_DIR = root;
    process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
    invalidateJsonStoreCache();

    try {
      saveRiskState({
        ...loadRiskState(),
        dailyLossPct: 0,
        totalLossPct: 0,
        dailyTrades: 0,
        consecutiveLosses: 0,
      });
      expect(getRiskStatus().dailyTrades).toBe(0);

      const child = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/riskManagerCrossProcessUpdate.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child records a paper trade outcome",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 60_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_DATA_DIR: root,
          REXTORA_RISK_MANAGER_CHILD: "1",
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0);

      const afterTrade = loadRiskState();
      expect(afterTrade).toMatchObject({ dailyTrades: 1, consecutiveLosses: 1, dailyLossPct: -1, totalLossPct: -1 });
      updateRiskSettings({ maxLeverage: 4 });

      invalidateJsonStoreCache();
      const persisted = loadRiskState();
      expect(persisted.dailyTrades).toBe(1);
      expect(persisted.consecutiveLosses).toBe(1);
      expect(persisted.dailyLossPct).toBe(-1);
      expect(persisted.totalLossPct).toBe(-1);
      expect(persisted.settings.maxLeverage).toBe(4);
    } finally {
      if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previousDataRoot;
      if (previousExplicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicitRoot;
      invalidateJsonStoreCache();
      getRiskStatus();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 90_000);
}
