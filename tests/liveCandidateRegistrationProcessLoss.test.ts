import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  createStrategy,
  getStrategyById,
  listStrategies,
  registerLiveCandidate,
} from "../src/lib/rextora/strategy/strategyStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const mode = process.env.REXTORA_CANDIDATE_PROCESS_MODE;
const roots: string[] = [];

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

if (mode === "crash") {
  test("child terminates after candidate eligibility record is durable before index mirror", () => {
    const root = process.env.REXTORA_STRATEGIES_DIR;
    const strategyId = process.env.REXTORA_CANDIDATE_STRATEGY_ID;
    const tracePath = process.env.REXTORA_CANDIDATE_TRACE_PATH;
    if (!root || !strategyId || !tracePath) throw new Error("Isolated candidate crash inputs are missing.");
    const recordPath = path.join(root, `${strategyId}.json`);
    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((source, target) => {
      const result = originalRename(source as never, target as never);
      if (String(target) === recordPath) {
        const dirFd = fs.openSync(root, "r");
        try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
        const record = JSON.parse(fs.readFileSync(recordPath, "utf8")) as {
          id?: string;
          liveEligible?: boolean;
          liveActive?: boolean;
          ownerUserId?: string | null;
          strategyHash?: string;
          paramsHash?: string;
        };
        fs.writeFileSync(tracePath, JSON.stringify({ ...record, directorySynced: true }));
        process.reallyExit(85);
      }
      return result;
    });
    registerLiveCandidate(strategyId);
    renameSpy.mockRestore();
    throw new Error("Child did not terminate after candidate record persistence.");
  });
} else if (mode === "recover") {
  test("fresh child reconciles candidate index state without changing active status", () => {
    const strategyId = process.env.REXTORA_CANDIDATE_STRATEGY_ID;
    const resultPath = process.env.REXTORA_CANDIDATE_RESULT_PATH;
    if (!strategyId || !resultPath) throw new Error("Isolated candidate recovery inputs are missing.");
    const strategies = listStrategies();
    const candidate = getStrategyById(strategyId);
    fs.writeFileSync(resultPath, JSON.stringify({
      candidate,
      count: strategies.length,
      index: JSON.parse(fs.readFileSync(path.join(process.env.REXTORA_STRATEGIES_DIR!, "index.json"), "utf8")),
    }));
  });
} else {
  test("candidate record/index remain consistent after actual process loss and restart", () => {
    const isolated = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-candidate-process-data-"));
    roots.push(dataRoot);
    const previousData = process.env.REXTORA_DATA_DIR;
    const previousExplicit = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
    const candidate = createStrategy({
      name: "Candidate process-loss fixture",
      ownerUserId: "candidate-process-owner",
      strategyType: "condition_builder",
    });
    const before = getStrategyById(candidate.id)!;
    const indexPath = path.join(isolated.root, "index.json");
    const beforeIndex = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
      strategies?: Array<{ id?: string; liveEligible?: boolean; liveActive?: boolean }>;
    };
    const tracePath = path.join(dataRoot, "candidate-crash-trace.json");
    const resultPath = path.join(dataRoot, "candidate-recovery-result.json");
    const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
    const runChild = (childMode: "crash" | "recover", outputPath: string) => spawnSync(process.execPath, [
      vitestBin,
      "run",
      "tests/liveCandidateRegistrationProcessLoss.test.ts",
      "--maxWorkers=1",
      "--no-file-parallelism",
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
        REXTORA_CANDIDATE_PROCESS_MODE: childMode,
        REXTORA_CANDIDATE_STRATEGY_ID: candidate.id,
        ...(childMode === "crash"
          ? { REXTORA_CANDIDATE_TRACE_PATH: outputPath }
          : { REXTORA_CANDIDATE_RESULT_PATH: outputPath }),
      },
    });

    try {
      const crash = runChild("crash", tracePath);
      expect(crash.status, `${crash.stdout}\n${crash.stderr}`).not.toBe(0);
      const crashState = JSON.parse(fs.readFileSync(tracePath, "utf8")) as {
        id: string;
        name: string;
        ownerUserId: string;
        liveEligible: boolean;
        liveActive: boolean;
        strategyHash: string;
        paramsHash: string;
        directorySynced: boolean;
      };
      expect(crashState).toMatchObject({
        id: candidate.id,
        ownerUserId: before.ownerUserId,
        liveEligible: true,
        liveActive: false,
        strategyHash: before.strategyHash,
        paramsHash: before.paramsHash,
        directorySynced: true,
      });
      const staleIndex = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
        strategies?: Array<{ id?: string; liveEligible?: boolean; liveActive?: boolean }>;
      };
      expect(staleIndex.strategies?.find((row) => row.id === candidate.id)).toMatchObject({
        liveEligible: false,
        liveActive: false,
      });

      const recovery = runChild("recover", resultPath);
      expect(recovery.status, `${recovery.stdout}\n${recovery.stderr}`).toBe(0);
      const report = JSON.parse(fs.readFileSync(resultPath, "utf8")) as {
        candidate: { id: string; ownerUserId: string; liveEligible: boolean; liveActive: boolean; strategyHash: string; paramsHash: string };
        count: number;
        index: { strategies: Array<{ id: string; liveEligible: boolean; liveActive: boolean }> };
      };
      expect(report.candidate).toMatchObject({
        id: candidate.id,
        ownerUserId: before.ownerUserId,
        liveEligible: true,
        liveActive: false,
        strategyHash: before.strategyHash,
        paramsHash: before.paramsHash,
      });
      expect(report.count).toBe(1);
      expect(report.index.strategies.filter((row) => row.id === candidate.id)).toEqual([
        expect.objectContaining({ liveEligible: true, liveActive: false }),
      ]);
      expect(listStrategies().filter((row) => row.id === candidate.id)).toHaveLength(1);
    } finally {
      isolated.cleanup();
      if (previousData === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previousData;
      if (previousExplicit === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicit;
    }
  }, 30_000);
}
