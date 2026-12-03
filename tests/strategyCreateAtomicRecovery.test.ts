import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import {
  createStrategyIdempotently,
  getStrategyById,
  listStrategies,
} from "../src/lib/rextora/strategy/strategyStore";

const childMode = process.env.REXTORA_STRATEGY_CREATE_PARTIAL_CHILD === "1";
const ownerUserId = "strategy-create-partial-owner";
const idempotencyKey = "strategy-create-partial-write-recovery";
const strategyName = "Interrupted strategy create payload";

if (childMode) {
  test("child exits after a partial strategy-record write", () => {
    const root = process.env.REXTORA_STRATEGIES_DIR;
    if (!root) throw new Error("Isolated strategy store root is required.");
    const originalWrite = fs.writeFileSync.bind(fs);
    vi.spyOn(fs, "writeFileSync").mockImplementation(((file, data, options) => {
      if (typeof file === "number" && typeof data === "string" && data.includes(strategyName)) {
        originalWrite(file, data.slice(0, Math.floor(data.length / 2)), "utf8");
        process.reallyExit(90);
      }
      return originalWrite(file as never, data as never, options as never);
    }) as typeof fs.writeFileSync);
    createStrategyIdempotently({ name: strategyName, ownerUserId }, idempotencyKey);
    throw new Error("Child did not stop during the partial record write.");
  });
} else {
  test("same owner/key recovers a partial uncommitted record without adopting it", () => {
    const storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-strategy-create-partial-"));
    const previousStore = process.env.REXTORA_STRATEGIES_DIR;
    const previousExplicit = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    const keyHash = createHash("sha256").update(JSON.stringify([ownerUserId, idempotencyKey])).digest("hex");
    const strategyId = `custom_idem_${keyHash}`;
    const strategyPath = path.join(storeRoot, `${strategyId}.json`);
    try {
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      process.env.REXTORA_STRATEGIES_DIR = storeRoot;
      const child = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/strategyCreateAtomicRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child exits after a partial strategy-record write",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGIES_DIR: storeRoot,
          REXTORA_STRATEGY_CREATE_PARTIAL_CHILD: "1",
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);
      expect(fs.existsSync(strategyPath)).toBe(false);
      const orphanTempName = fs.readdirSync(storeRoot).find((name) =>
        new RegExp(`^${strategyId}\\.json\\.\\d+\\.[a-f0-9]{16}\\.tmp$`).test(name),
      );
      expect(orphanTempName).toBeTruthy();
      const liveTempPath = path.join(storeRoot, `${strategyId}.json.${process.pid}.${"a".repeat(16)}.tmp`);
      fs.writeFileSync(liveTempPath, "keep current writer temp");
      const deadWriterPid = Number(orphanTempName!.match(/\.json\.(\d+)\./)?.[1]);
      const symlinkTargetPath = path.join(storeRoot, "untouched-symlink-target.txt");
      const symlinkTempPath = path.join(storeRoot, `${strategyId}.json.${deadWriterPid}.${"b".repeat(16)}.tmp`);
      fs.writeFileSync(symlinkTargetPath, "preserve symlink target");
      fs.symlinkSync(symlinkTargetPath, symlinkTempPath);
      const hardlinkTargetPath = path.join(storeRoot, "untouched-hardlink-target.txt");
      const hardlinkTempPath = path.join(storeRoot, `${strategyId}.json.${deadWriterPid}.${"c".repeat(16)}.tmp`);
      fs.writeFileSync(hardlinkTargetPath, "preserve hardlink target");
      fs.linkSync(hardlinkTargetPath, hardlinkTempPath);

      const recovered = createStrategyIdempotently({ name: strategyName, ownerUserId }, idempotencyKey);
      expect(recovered).toMatchObject({ id: strategyId, ownerUserId, name: strategyName });
      expect(fs.existsSync(path.join(storeRoot, orphanTempName!))).toBe(false);
      expect(fs.readFileSync(liveTempPath, "utf8")).toBe("keep current writer temp");
      expect(fs.lstatSync(symlinkTempPath).isSymbolicLink()).toBe(true);
      expect(fs.readFileSync(symlinkTargetPath, "utf8")).toBe("preserve symlink target");
      expect(fs.existsSync(hardlinkTempPath)).toBe(true);
      expect(fs.readFileSync(hardlinkTempPath, "utf8")).toBe("preserve hardlink target");
      expect(fs.readFileSync(hardlinkTargetPath, "utf8")).toBe("preserve hardlink target");
      expect(getStrategyById(strategyId)).toEqual(recovered);
      expect(listStrategies()).toEqual([recovered]);
      const index = JSON.parse(fs.readFileSync(path.join(storeRoot, "index.json"), "utf8")) as {
        strategies?: Array<{ id?: string; ownerUserId?: string | null; name?: string }>;
      };
      expect(index.strategies).toEqual([expect.objectContaining({ id: strategyId, name: strategyName })]);
      const receipt = JSON.parse(fs.readFileSync(path.join(storeRoot, ".strategy-create-idempotency", `${keyHash}.json`), "utf8")) as {
        strategyId?: string; state?: string;
      };
      expect(receipt).toEqual({ version: 1, ownerUserId, keyHash, requestHash: expect.any(String), strategyId, state: "completed" });
    } finally {
      if (previousStore == null) delete process.env.REXTORA_STRATEGIES_DIR;
      else process.env.REXTORA_STRATEGIES_DIR = previousStore;
      if (previousExplicit == null) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicit;
      fs.rmSync(storeRoot, { recursive: true, force: true });
    }
  }, 40_000);
}
