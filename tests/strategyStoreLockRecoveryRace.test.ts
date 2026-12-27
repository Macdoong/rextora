import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createStrategy } from "../src/lib/rextora/strategy/strategyStore";

const childRole = process.env.REXTORA_STRATEGY_LOCK_RACE_ROLE;
const waitCell = new Int32Array(new SharedArrayBuffer(4));

function waitForPath(file: string, timeoutMs = 20_000): void {
  const deadline = Date.now() + timeoutMs;
  while (!fs.existsSync(file)) {
    if (Date.now() >= deadline) throw new Error(`Barrier timed out: ${path.basename(file)}`);
    Atomics.wait(waitCell, 0, 0, 5);
  }
}

if (
  childRole === "initializer" ||
  childRole === "recoverer" ||
  childRole === "before_publish_crash" ||
  childRole === "legacy_holder" ||
  childRole === "new_writer"
) {
  test("child lock contender", () => {
    const storeRoot = fs.realpathSync(process.env.REXTORA_STRATEGIES_DIR!);
    const barrier = process.env.REXTORA_STRATEGY_LOCK_RACE_BARRIER!;
    const lockPath = path.join(storeRoot, ".strategy-store.lock");
    const ownerPath = path.join(lockPath, "owner.json");
    const originalLink = fs.linkSync.bind(fs);
    const originalOpen = fs.openSync.bind(fs);
    const originalRead = fs.readFileSync.bind(fs);

    if (childRole === "legacy_holder") {
      fs.mkdirSync(lockPath);
      fs.writeFileSync(ownerPath, JSON.stringify({
        pid: process.pid,
        token: "legacy-directory-lock-owner",
        acquiredAt: Date.now(),
      }));
      fs.writeFileSync(path.join(barrier, "legacy_lock_published"), "1");
      waitForPath(path.join(barrier, "release_legacy_lock"));
      fs.rmSync(lockPath, { recursive: true, force: true });
      fs.writeFileSync(path.join(barrier, "legacy_lock_released"), "1");
      return;
    }

    if (childRole === "new_writer") {
      const strategy = createStrategy({ name: "New writer waited for legacy directory lock" });
      fs.writeFileSync(path.join(barrier, "new_writer_after_legacy_lock.json"), JSON.stringify({ id: strategy.id }));
      return;
    }

    if (childRole === "before_publish_crash") {
      vi.spyOn(fs, "linkSync").mockImplementation(((existingPath, newPath) => {
        if (String(newPath) === lockPath) {
          fs.writeFileSync(path.join(barrier, "owner_record_ready_before_crash"), "1");
          process.kill(process.pid, "SIGKILL");
          throw new Error("Process kill did not terminate the lock publisher.");
        }
        return originalLink(existingPath as never, newPath as never);
      }) as typeof fs.linkSync);
      createStrategy({ name: "Must not publish after owner-preparation crash" });
      throw new Error("The pre-publication crash hook did not run.");
    }

    if (childRole === "initializer") {
      let delayedFirstPublication = false;
      vi.spyOn(fs, "linkSync").mockImplementation(((existingPath, newPath) => {
        const result = originalLink(existingPath as never, newPath as never);
        if (String(newPath) === lockPath && !delayedFirstPublication) {
          delayedFirstPublication = true;
          fs.writeFileSync(path.join(barrier, "initializer_lock_published"), "1");
          waitForPath(path.join(barrier, "allow_owner_registration"));
        }
        return result;
      }) as typeof fs.linkSync);
    } else {
      let observedPublishedOwner = false;
      vi.spyOn(fs, "readFileSync").mockImplementation(((target, options) => {
        try {
          const result = originalRead(target as never, options as never);
          if (String(target) === lockPath && !observedPublishedOwner) {
            observedPublishedOwner = true;
            fs.writeFileSync(path.join(barrier, "recoverer_observed_published_owner"), "1");
          }
          return result;
        } catch (error) {
          throw error;
        }
      }) as typeof fs.readFileSync);
    }

    let interceptedRecordTemp = false;
    vi.spyOn(fs, "openSync").mockImplementation(((target, flags, mode) => {
      const file = String(target);
      if (!interceptedRecordTemp && file.startsWith(`${storeRoot}${path.sep}`) && file.endsWith(".tmp") &&
          !path.basename(file).startsWith(".strategy-store-lock-owner-")) {
        interceptedRecordTemp = true;
        fs.writeFileSync(path.join(barrier, `${childRole}_inside_critical_section`), "1");
      }
      return originalOpen(target as never, flags as never, mode as never);
    }) as typeof fs.openSync);

    const strategy = createStrategy({ name: `Lock recovery race ${childRole}` });
    fs.writeFileSync(path.join(barrier, `${childRole}_result.json`), JSON.stringify({
      id: strategy.id,
      initializerFinishedBeforeCritical: childRole === "recoverer"
        ? fs.existsSync(path.join(barrier, "initializer_result.json"))
        : undefined,
    }));
    waitForPath(path.join(barrier, "release_child_processes"));
  }, 40_000);
} else {
  const roots: string[] = [];
  let previousStoreRoot: string | undefined;
  let previousDataRoot: string | undefined;
  let previousExplicit: string | undefined;

  afterEach(() => {
    if (previousStoreRoot === undefined) delete process.env.REXTORA_STRATEGIES_DIR;
    else process.env.REXTORA_STRATEGIES_DIR = previousStoreRoot;
    if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousDataRoot;
    if (previousExplicit === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicit;
    while (roots.length) {
      const root = roots.pop();
      if (root) fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("publishes lock ownership atomically before contenders inspect the lock", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-strategy-lock-race-"));
    roots.push(root);
    const storeRoot = path.join(root, "strategies");
    const dataRoot = path.join(root, "runtime");
    const barrier = path.join(root, "barrier");
    fs.mkdirSync(storeRoot, { recursive: true });
    fs.mkdirSync(dataRoot, { recursive: true });
    fs.mkdirSync(barrier, { recursive: true });
    previousStoreRoot = process.env.REXTORA_STRATEGIES_DIR;
    previousDataRoot = process.env.REXTORA_DATA_DIR;
    previousExplicit = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    process.env.REXTORA_STRATEGIES_DIR = storeRoot;
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
    createStrategy({ name: "Disposable lock race baseline" });

    const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
    const launch = (
      role: "initializer" | "recoverer" | "before_publish_crash" | "legacy_holder" | "new_writer",
    ) => {
      const child = spawn(process.execPath, [
        vitestBin, "run", "tests/strategyStoreLockRecoveryRace.test.ts",
        "--maxWorkers=1", "--no-file-parallelism", "-t", "child lock contender",
      ], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_STRATEGIES_DIR: storeRoot,
          REXTORA_DATA_DIR: dataRoot,
          REXTORA_STRATEGY_LOCK_RACE_ROLE: role,
          REXTORA_STRATEGY_LOCK_RACE_BARRIER: barrier,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const output: string[] = [];
      child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
      child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
      const closed = new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      });
      return { child, output, closed };
    };
    const waitForParentMarker = async (name: string, workers: Array<{ child: ReturnType<typeof spawn>; output: string[] }>) => {
      const deadline = Date.now() + 30_000;
      const marker = path.join(barrier, name);
      while (!fs.existsSync(marker)) {
        if (Date.now() >= deadline) {
          for (const worker of workers) worker.child.kill();
          throw new Error(`Child barrier timed out: ${name}\n${workers.map((w) => w.output.join("")).join("\n")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    const initializer = launch("initializer");
    const workers = [initializer];
    try {
      await waitForParentMarker("initializer_lock_published", workers);
      await new Promise((resolve) => setTimeout(resolve, 350));
      const recoverer = launch("recoverer");
      workers.push(recoverer);
      await waitForParentMarker("recoverer_observed_published_owner", workers);
      fs.writeFileSync(path.join(barrier, "allow_owner_registration"), "1");
      await waitForParentMarker("initializer_result.json", workers);
      await waitForParentMarker("recoverer_inside_critical_section", workers);
      const exitPromises = workers.map(({ child }) => new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      }));
      fs.writeFileSync(path.join(barrier, "release_child_processes"), "1");
      const exits = await Promise.all(exitPromises);
      expect(exits, workers.map((w) => w.output.join("")).join("\n")).toEqual([0, 0]);

      const index = JSON.parse(fs.readFileSync(path.join(storeRoot, "index.json"), "utf8")) as {
        strategies?: Array<{ id: string; name: string }>;
      };
      const recordCount = fs.readdirSync(storeRoot).filter((name) => name.endsWith(".json") && name !== "index.json").length;
      const recovererResult = JSON.parse(fs.readFileSync(path.join(barrier, "recoverer_result.json"), "utf8")) as {
        initializerFinishedBeforeCritical?: boolean;
      };
      const result = {
        childProcesses: exits.length,
        childExits: exits,
        initializerFinishedBeforeRecovererCritical: recovererResult.initializerFinishedBeforeCritical === true,
        canonicalRecordCount: recordCount,
        indexRecordCount: index.strategies?.length ?? 0,
        indexContainsBothWriters: ["initializer", "recoverer"].every((role) =>
          index.strategies?.some((row) => row.name === `Lock recovery race ${role}`),
        ),
      };
      expect(result.initializerFinishedBeforeRecovererCritical, JSON.stringify(result)).toBe(true);
      expect(result.canonicalRecordCount, JSON.stringify(result)).toBe(3);
      expect(result.indexRecordCount, JSON.stringify(result)).toBe(3);
      expect(result.indexContainsBothWriters, JSON.stringify(result)).toBe(true);

      const beforePublishCrash = launch("before_publish_crash");
      const crashExit = new Promise<number>((resolve, reject) => {
        beforePublishCrash.child.once("error", reject);
        beforePublishCrash.child.once("close", (code) => resolve(code ?? -1));
      });
      await waitForParentMarker("owner_record_ready_before_crash", [beforePublishCrash]);
      expect(await crashExit).not.toBe(0);
      expect(fs.existsSync(path.join(storeRoot, ".strategy-store.lock"))).toBe(false);
      expect(fs.readdirSync(storeRoot).some((name) => name.startsWith(".strategy-store-lock-owner-"))).toBe(true);

      const afterCrash = createStrategy({ name: "Lock acquisition after pre-publication process loss" });
      const recoveredIndex = JSON.parse(fs.readFileSync(path.join(storeRoot, "index.json"), "utf8")) as {
        strategies?: Array<{ id: string; name: string }>;
      };
      expect(recoveredIndex.strategies?.some((row) => row.id === afterCrash.id)).toBe(true);

      const legacyHolder = launch("legacy_holder");
      workers.push(legacyHolder);
      await waitForParentMarker("legacy_lock_published", workers);
      const newWriter = launch("new_writer");
      workers.push(newWriter);
      await new Promise((resolve) => setTimeout(resolve, 350));
      expect(fs.existsSync(path.join(barrier, "new_writer_after_legacy_lock.json"))).toBe(false);
      fs.writeFileSync(path.join(barrier, "release_legacy_lock"), "1");
      await waitForParentMarker("legacy_lock_released", workers);
      await waitForParentMarker("new_writer_after_legacy_lock.json", workers);
      const compatibleResults = await Promise.all([legacyHolder.closed, newWriter.closed]);
      expect(compatibleResults, workers.map((w) => w.output.join("")).join("\n")).toEqual([0, 0]);
      const newWriterResult = JSON.parse(fs.readFileSync(
        path.join(barrier, "new_writer_after_legacy_lock.json"),
        "utf8",
      )) as { id: string };
      const finalIndex = JSON.parse(fs.readFileSync(path.join(storeRoot, "index.json"), "utf8")) as {
        strategies?: Array<{ id: string }>;
      };
      expect(finalIndex.strategies?.some((row) => row.id === newWriterResult.id)).toBe(true);
    } finally {
      if (!fs.existsSync(path.join(barrier, "release_child_processes"))) {
        fs.writeFileSync(path.join(barrier, "release_child_processes"), "1");
      }
      for (const worker of workers) worker.child.kill();
    }
  }, 90_000);
}
