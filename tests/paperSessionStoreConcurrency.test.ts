import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import {
  activatePaperSession,
  getPaperSession,
  listPaperSessions,
  preparePaperSession,
  tryRecordPaperSessionSignalEvaluation,
  withPaperSessionStoreWriteLock,
  withPaperSessionStoreWriteLockAsync,
} from "../src/lib/rextora/paper/paperSessionStore";
import {
  preparePaperSessionService,
  startPaperSessionFromStrategy,
} from "../src/lib/rextora/paper/paperSessionService";

const childMode = process.env.REXTORA_PAPER_STORE_CHILD === "1";
const roots: string[] = [];
const previousEnv = new Map<string, string | undefined>();

function setEnv(name: string, value: string): void {
  if (!previousEnv.has(name)) previousEnv.set(name, process.env[name]);
  process.env[name] = value;
}

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
  for (const [name, value] of previousEnv) {
    if (value == null) delete process.env[name];
    else process.env[name] = value;
  }
  previousEnv.clear();
});

describe("cross-process Paper session-store writes", () => {
  if (childMode) {
    it("child Paper recovery marker crash", () => {
      const paperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
      const crashPoint = process.env.REXTORA_PAPER_RECOVERY_MARKER_CRASH_POINT;
      if (!paperRoot) throw new Error("Paper recovery-marker child root is incomplete.");
      const recoveryPath = path.join(paperRoot, ".paper-session-store.lock.recovery");
      const originalOpen = fs.openSync.bind(fs);
      const openSpy = vi.spyOn(fs, "openSync").mockImplementation(((filePath: fs.PathLike, flags: string | number, ...args: unknown[]) => {
        const fd = originalOpen(filePath, flags as never, ...(args as [number?]));
        const resolvedPath = path.resolve(String(filePath));
        if (crashPoint === "before_publish" && (
          resolvedPath === recoveryPath ||
          (resolvedPath.startsWith(`${recoveryPath}.`) && resolvedPath.endsWith(".tmp"))
        )) {
          process.reallyExit(86);
        }
        return fd;
      }) as typeof fs.openSync);
      const originalClose = fs.closeSync.bind(fs);
      const closeSpy = vi.spyOn(fs, "closeSync").mockImplementation(((fd: number) => {
        const result = originalClose(fd);
        if (crashPoint === "after_prepare") {
          const tempNamePrefix = `${path.basename(recoveryPath)}.`;
          const recoveryTemp = fs.readdirSync(paperRoot).find((name) =>
            name.startsWith(tempNamePrefix) && name.endsWith(".tmp")
          );
          if (recoveryTemp) process.reallyExit(86);
        }
        return result;
      }) as typeof fs.closeSync);
      const originalLink = fs.linkSync.bind(fs);
      const linkSpy = vi.spyOn(fs, "linkSync").mockImplementation(((source: fs.PathLike, target: fs.PathLike) => {
        const result = originalLink(source, target);
        if (crashPoint === "after_publish" && path.resolve(String(target)) === recoveryPath) {
          process.reallyExit(86);
        }
        return result;
      }) as typeof fs.linkSync);
      try {
        withPaperSessionStoreWriteLock({ rootDir: paperRoot }, () => undefined);
      } finally {
        openSpy.mockRestore();
        closeSpy.mockRestore();
        linkSpy.mockRestore();
      }
    });

    it("child Paper lock publication owner", () => {
      const paperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
      const barrier = process.env.REXTORA_PAPER_STORE_BARRIER;
      if (!paperRoot || !barrier) throw new Error("Paper lock-publication owner fixture is incomplete.");
      const ownerPath = path.join(paperRoot, ".paper-session-store.lock", "owner.json");
      const originalOpen = fs.openSync.bind(fs);
      const openSpy = vi.spyOn(fs, "openSync").mockImplementation(((filePath: fs.PathLike, flags: string | number, ...args: unknown[]) => {
        const fd = originalOpen(filePath, flags as never, ...(args as [number?]));
        if (path.resolve(String(filePath)) === ownerPath && flags === "wx") {
          fs.writeFileSync(path.join(barrier, "owner-opened"), "open", "utf8");
          const deadline = Date.now() + 15_000;
          while (!fs.existsSync(path.join(barrier, "release-owner-open"))) {
            if (Date.now() >= deadline) throw new Error("Paper owner-publication barrier timed out.");
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
          }
        }
        return fd;
      }) as typeof fs.openSync);
      try {
        withPaperSessionStoreWriteLock({ rootDir: paperRoot }, () => {
          fs.writeFileSync(path.join(barrier, "owner-entered"), "entered", "utf8");
          const deadline = Date.now() + 15_000;
          while (!fs.existsSync(path.join(barrier, "release-owner-work"))) {
            if (Date.now() >= deadline) throw new Error("Paper owner-work barrier timed out.");
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
          }
        });
      } finally {
        openSpy.mockRestore();
      }
    }, 20_000);

    it("child Paper lock publication contender", () => {
      const paperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
      const barrier = process.env.REXTORA_PAPER_STORE_BARRIER;
      if (!paperRoot || !barrier) throw new Error("Paper lock-publication contender fixture is incomplete.");
      withPaperSessionStoreWriteLock({ rootDir: paperRoot }, () => {
        fs.writeFileSync(path.join(barrier, "contender-entered"), "entered", "utf8");
        const deadline = Date.now() + 15_000;
        while (!fs.existsSync(path.join(barrier, "release-contender-work"))) {
          if (Date.now() >= deadline) throw new Error("Paper contender-work barrier timed out.");
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
        }
      });
    }, 20_000);

    it("child Paper start", async () => {
      const paperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
      const strategyId = process.env.REXTORA_PAPER_STORE_STRATEGY_ID;
      const barrier = process.env.REXTORA_PAPER_STORE_BARRIER;
      const worker = process.env.REXTORA_PAPER_STORE_WORKER;
      if (!paperRoot || !strategyId || !barrier || !worker) {
        throw new Error("Concurrent Paper writer fixture is incomplete.");
      }
      fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
      const deadline = Date.now() + 20_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("Concurrent Paper writer barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }

      try {
        const session = await startPaperSessionFromStrategy(
          { strategyId },
          { rootDir: paperRoot, manageExecutor: false },
        );
        fs.writeFileSync(
          path.join(barrier, `${worker}.result`),
          JSON.stringify({ id: session.id, status: session.status }),
          "utf8",
        );
      } catch (error) {
        fs.writeFileSync(
          path.join(barrier, `${worker}.result`),
          JSON.stringify({
            errorCode: error instanceof Error && "code" in error
              ? String((error as Error & { code?: unknown }).code)
              : "UNEXPECTED_ERROR",
            message: error instanceof Error ? error.message : String(error),
          }),
          "utf8",
        );
      }
    });

    it("child Paper direct start with idempotency key", async () => {
      const paperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
      const strategyId = process.env.REXTORA_PAPER_STORE_STRATEGY_ID;
      const barrier = process.env.REXTORA_PAPER_STORE_BARRIER;
      const worker = process.env.REXTORA_PAPER_STORE_WORKER;
      const idempotencyKey = process.env.REXTORA_PAPER_START_IDEMPOTENCY_KEY;
      const ownerUserId = process.env.REXTORA_PAPER_START_OWNER_ID;
      if (!paperRoot || !strategyId || !barrier || !worker || !idempotencyKey || !ownerUserId) {
        throw new Error("Concurrent Paper direct-start fixture is incomplete.");
      }
      fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
      const deadline = Date.now() + 20_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("Concurrent Paper direct-start barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }

      try {
        const session = await startPaperSessionFromStrategy(
          { strategyId, idempotencyKey },
          {
            rootDir: paperRoot,
            manageExecutor: false,
            actor: { userId: ownerUserId },
          },
        );
        fs.writeFileSync(
          path.join(barrier, `${worker}.result`),
          JSON.stringify({
            id: session.id,
            status: session.status,
            version: session.version,
            exchangeCalled: session.exchangeCalled,
          }),
          "utf8",
        );
      } catch (error) {
        fs.writeFileSync(
          path.join(barrier, `${worker}.result`),
          JSON.stringify({
            errorCode: error instanceof Error && "code" in error
              ? String((error as Error & { code?: unknown }).code)
              : "UNEXPECTED_ERROR",
            message: error instanceof Error ? error.message : String(error),
          }),
          "utf8",
        );
      }
    });

    it("child Paper prepare", async () => {
      const paperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
      const strategyId = process.env.REXTORA_PAPER_STORE_STRATEGY_ID;
      const barrier = process.env.REXTORA_PAPER_STORE_BARRIER;
      const worker = process.env.REXTORA_PAPER_STORE_WORKER;
      const idempotencyKey = process.env.REXTORA_PAPER_PREPARE_IDEMPOTENCY_KEY;
      const ownerUserId = process.env.REXTORA_PAPER_PREPARE_OWNER_ID;
      if (!paperRoot || !strategyId || !barrier || !worker || !idempotencyKey || !ownerUserId) {
        throw new Error("Concurrent Paper prepare fixture is incomplete.");
      }
      fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
      const deadline = Date.now() + 20_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("Concurrent Paper prepare barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }

      try {
        const session = preparePaperSessionService(
          { strategyId, idempotencyKey, virtualBalance: 1_000 },
          { rootDir: paperRoot, manageExecutor: false, actor: { userId: ownerUserId } },
        );
        fs.writeFileSync(
          path.join(barrier, `${worker}.result`),
          JSON.stringify({ id: session.id, status: session.status }),
          "utf8",
        );
      } catch (error) {
        fs.writeFileSync(
          path.join(barrier, `${worker}.result`),
          JSON.stringify({
            errorCode: error instanceof Error && "code" in error
              ? String((error as Error & { code?: unknown }).code)
              : "UNEXPECTED_ERROR",
          }),
          "utf8",
        );
      }
    });

    it("child Paper evaluation", async () => {
      const paperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
      const barrier = process.env.REXTORA_PAPER_STORE_BARRIER;
      const worker = process.env.REXTORA_PAPER_STORE_WORKER;
      const sessionId = process.env.REXTORA_PAPER_STORE_SESSION_ID;
      const strategyId = process.env.REXTORA_PAPER_STORE_STRATEGY_ID;
      const strategyHash = process.env.REXTORA_PAPER_STORE_STRATEGY_HASH;
      if (!paperRoot || !barrier || !worker || !sessionId || !strategyId || !strategyHash) {
        throw new Error("Concurrent Paper evaluation fixture is incomplete.");
      }
      fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
      const deadline = Date.now() + 20_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("Concurrent Paper evaluation barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      const result = tryRecordPaperSessionSignalEvaluation({
        paperSessionId: sessionId,
        strategyId,
        strategyHash,
        symbol: "BTCUSDT",
        timeframe: "15m",
        candleOpenTime: 1_800_000_000_000,
        passed: false,
        marketDataSource: "binance",
        options: { rootDir: paperRoot },
      });
      fs.writeFileSync(
        path.join(barrier, `${worker}.result`),
        JSON.stringify({ recorded: result.recorded, sessionAvailable: Boolean(result.session) }),
        "utf8",
      );
    });
  } else {
    it("recovers the isolated Paper store after process loss at either recovery-marker boundary", () => {
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      for (const crashPoint of ["before_publish", "after_prepare", "after_publish"] as const) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), `rextora-paper-recovery-marker-${crashPoint}-`));
        roots.push(root);
        const paperRoot = path.join(root, "paper");
        const lockPath = path.join(paperRoot, ".paper-session-store.lock");
        const recoveryPath = path.join(paperRoot, ".paper-session-store.lock.recovery");
        fs.mkdirSync(lockPath, { recursive: true });
        fs.writeFileSync(path.join(lockPath, "owner.json"), JSON.stringify({ pid: 999_999_999, token: "dead-owner-token" }), "utf8");

        const child = spawnSync(
          process.execPath,
          [vitestBin, "run", "tests/paperSessionStoreConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child Paper recovery marker crash"],
          {
            cwd: process.cwd(),
            encoding: "utf8",
            timeout: 15_000,
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
              REXTORA_PAPER_SESSIONS_DIR: paperRoot,
              REXTORA_PAPER_STORE_CHILD: "1",
              REXTORA_PAPER_RECOVERY_MARKER_CRASH_POINT: crashPoint,
            },
          },
        );
        expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
        expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);

        const liveTemp = `${recoveryPath}.${process.pid}.${"a".repeat(32)}.tmp`;
        fs.writeFileSync(liveTemp, "preserve-live-owner-temp", "utf8");
        let enteredCriticalSection = false;
        withPaperSessionStoreWriteLock({ rootDir: paperRoot }, () => {
          enteredCriticalSection = true;
        });

        expect(enteredCriticalSection).toBe(true);
        expect(fs.existsSync(lockPath)).toBe(false);
        expect(fs.existsSync(recoveryPath)).toBe(false);
        const orphanedRecoveryTemps = fs.readdirSync(paperRoot)
          .filter((name) => name.startsWith(`${path.basename(recoveryPath)}.`) && name.endsWith(".tmp"));
        expect(orphanedRecoveryTemps).toEqual([path.basename(liveTemp)]);
        expect(fs.readFileSync(liveTemp, "utf8")).toBe("preserve-live-owner-temp");
      }
    }, 25_000);

    it("does not let an unpublished lock owner and a recovered contender enter concurrently", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-lock-publication-race-"));
      roots.push(root);
      const paperRoot = path.join(root, "paper");
      const barrier = path.join(root, "barrier");
      fs.mkdirSync(paperRoot, { recursive: true });
      fs.mkdirSync(barrier, { recursive: true });
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const runChild = (mode: "owner" | "contender") => spawn(
        process.execPath,
        [vitestBin, "run", "tests/paperSessionStoreConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", `child Paper lock publication ${mode}`],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            NODE_ENV: "test",
            VITEST: "true",
            REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
            REXTORA_PAPER_SESSIONS_DIR: paperRoot,
            REXTORA_PAPER_STORE_CHILD: "1",
            REXTORA_PAPER_STORE_BARRIER: barrier,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      const waitForFile = async (fileName: string, timeoutMs: number) => {
        const target = path.join(barrier, fileName);
        const deadline = Date.now() + timeoutMs;
        while (!fs.existsSync(target)) {
          if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${fileName}. ${output.join("")}`);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };
      const output: string[] = [];
      const collect = (child: ReturnType<typeof runChild>) => {
        child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
      };
      const owner = runChild("owner");
      collect(owner);
      let contender: ReturnType<typeof runChild> | null = null;
      try {
        await waitForFile("owner-opened", 10_000);
        await new Promise((resolve) => setTimeout(resolve, 350));
        contender = runChild("contender");
        collect(contender);
        await waitForFile("contender-entered", 10_000);
        fs.writeFileSync(path.join(barrier, "release-owner-open"), "go", "utf8");
        await new Promise((resolve) => setTimeout(resolve, 350));
        const ownerEnteredWhileContenderHeld = fs.existsSync(path.join(barrier, "owner-entered"));
        fs.writeFileSync(path.join(barrier, "release-contender-work"), "go", "utf8");
        await waitForFile("owner-entered", 10_000);
        fs.writeFileSync(path.join(barrier, "release-owner-work"), "go", "utf8");
        const waitForChildClose = (child: ReturnType<typeof runChild>) => new Promise<number>((resolve, reject) => {
          if (child.exitCode !== null) {
            resolve(child.exitCode ?? -1);
            return;
          }
          const timeout = setTimeout(() => {
            reject(new Error(`Paper lock child did not close within 30s. ${output.join("")}`));
          }, 30_000);
          child.once("error", (error) => {
            clearTimeout(timeout);
            reject(error);
          });
          child.once("close", (code) => {
            clearTimeout(timeout);
            resolve(code ?? -1);
          });
        });
        const exits = await Promise.all([owner, contender].map(waitForChildClose));

        expect(ownerEnteredWhileContenderHeld).toBe(false);
        expect(exits, output.join("")).toEqual([0, 0]);
        expect(fs.existsSync(path.join(paperRoot, ".paper-session-store.lock"))).toBe(false);
        expect(fs.existsSync(path.join(paperRoot, ".paper-session-store.lock.recovery"))).toBe(false);
      } finally {
        fs.writeFileSync(path.join(barrier, "release-owner-open"), "go", "utf8");
        fs.writeFileSync(path.join(barrier, "release-owner-work"), "go", "utf8");
        fs.writeFileSync(path.join(barrier, "release-contender-work"), "go", "utf8");
        for (const child of [owner, contender].filter(Boolean)) {
          if (child!.exitCode == null) child!.kill();
        }
      }
    // This acceptance launches two nested Vitest processes. Under the full
    // serial suite, process startup/scheduling can exceed 45s even though the
    // barrier phases themselves remain individually bounded above.
    }, 90_000);

    it("holds the store lock until an async transaction settles without admitting unrelated same-process writers", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-async-lock-"));
      roots.push(root);
      fs.mkdirSync(root, { recursive: true });

      let signalEntered!: () => void;
      let releaseFirst!: () => void;
      const entered = new Promise<void>((resolve) => { signalEntered = resolve; });
      const waitForRelease = new Promise<void>((resolve) => { releaseFirst = resolve; });
      let nestedWriteCompleted = false;
      const first = withPaperSessionStoreWriteLockAsync({ rootDir: root }, async () => {
        signalEntered();
        await waitForRelease;
        withPaperSessionStoreWriteLock({ rootDir: root }, () => {
          nestedWriteCompleted = true;
        });
      });
      await entered;

      expect(() => withPaperSessionStoreWriteLock({ rootDir: root }, () => undefined))
        .toThrow(expect.objectContaining({ code: "PAPER_STORE_LOCKED" }));
      let secondEntered = false;
      const second = withPaperSessionStoreWriteLockAsync({ rootDir: root }, () => {
        secondEntered = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 40));

      expect(secondEntered).toBe(false);
      releaseFirst();
      await Promise.all([first, second]);
      expect(secondEntered).toBe(true);
      expect(nestedWriteCompleted).toBe(true);
      expect(fs.existsSync(path.join(root, ".paper-session-store.lock"))).toBe(false);
    });

    it("serializes concurrent start/replace transactions and retains every index row", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-concurrency-"));
      roots.push(root);
      const strategyRoot = path.join(root, "strategies");
      const paperRoot = path.join(root, "paper");
      const barrier = path.join(root, "barrier");
      fs.mkdirSync(strategyRoot, { recursive: true });
      fs.mkdirSync(paperRoot, { recursive: true });
      fs.mkdirSync(barrier, { recursive: true });

      setEnv("NODE_ENV", "test");
      setEnv("VITEST", "true");
      setEnv("REXTORA_TEST_USE_EXPLICIT_STORE_ROOT", "1");
      setEnv("REXTORA_STRATEGIES_DIR", strategyRoot);
      ensureStrategyStore();
      const strategy = createStrategy({
        name: "isolated concurrent Paper start fixture",
        strategyType: "safe_params",
      });

      const workerCount = 6;
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const children = Array.from({ length: workerCount }, (_, workerIndex) => {
        const worker = `worker-${workerIndex}`;
        return spawn(
          process.execPath,
          [vitestBin, "run", "tests/paperSessionStoreConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child Paper start"],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
              REXTORA_STRATEGIES_DIR: strategyRoot,
              REXTORA_PAPER_SESSIONS_DIR: paperRoot,
              REXTORA_PAPER_STORE_CHILD: "1",
              REXTORA_PAPER_STORE_STRATEGY_ID: strategy.id,
              REXTORA_PAPER_STORE_BARRIER: barrier,
              REXTORA_PAPER_STORE_WORKER: worker,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
      });

      const output: string[] = [];
      for (const child of children) {
        child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
      }
      const readyDeadline = Date.now() + 40_000;
      while (fs.readdirSync(barrier).filter((name) => name.endsWith(".ready")).length < workerCount) {
        if (Date.now() >= readyDeadline) {
          for (const child of children) child.kill();
          throw new Error(`Concurrent Paper writers failed to reach the barrier. ${output.join("")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");

      const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      })));
      expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));

      const actualRecords = fs.readdirSync(paperRoot)
        .filter((name) => /^paper_[a-zA-Z0-9_-]+\.json$/.test(name))
        .map((name) => JSON.parse(fs.readFileSync(path.join(paperRoot, name), "utf8")) as { id: string; status: string });
      const index = JSON.parse(fs.readFileSync(path.join(paperRoot, "index.json"), "utf8")) as {
        sessions: Array<{ id: string; status: string }>;
      };
      const serviceSessions = listPaperSessions({ rootDir: paperRoot });
      const results = fs.readdirSync(barrier)
        .filter((name) => name.endsWith(".result"))
        .map((name) => JSON.parse(fs.readFileSync(path.join(barrier, name), "utf8")) as { id?: string; errorCode?: string });

      expect(results).toHaveLength(workerCount);
      expect(results.filter((result) => result.errorCode), JSON.stringify(results)).toEqual([]);
      expect(actualRecords).toHaveLength(workerCount);
      expect(index.sessions.map((row) => row.id).sort()).toEqual(actualRecords.map((row) => row.id).sort());
      expect(serviceSessions).toHaveLength(workerCount);
      expect(actualRecords.filter((row) => row.status === "active")).toHaveLength(1);
      expect(actualRecords.filter((row) => row.status === "stopped")).toHaveLength(workerCount - 1);
      expect(fs.existsSync(path.join(paperRoot, ".paper-session-store.lock"))).toBe(false);
      expect(fs.existsSync(path.join(paperRoot, ".paper-session-store.lock.recovery"))).toBe(false);
    }, 90_000);

    it("deduplicates concurrent cross-process preparation requests with the same owner-bound key", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-prepare-concurrency-"));
      roots.push(root);
      const strategyRoot = path.join(root, "strategies");
      const paperRoot = path.join(root, "paper");
      const barrier = path.join(root, "barrier");
      fs.mkdirSync(strategyRoot, { recursive: true });
      fs.mkdirSync(paperRoot, { recursive: true });
      fs.mkdirSync(barrier, { recursive: true });

      setEnv("NODE_ENV", "test");
      setEnv("VITEST", "true");
      setEnv("REXTORA_TEST_USE_EXPLICIT_STORE_ROOT", "1");
      setEnv("REXTORA_STRATEGIES_DIR", strategyRoot);
      ensureStrategyStore();
      const strategy = createStrategy({
        name: "isolated concurrent Paper prepare fixture",
        ownerUserId: "concurrent-prepare-owner",
        strategyType: "safe_params",
      });

      const workerCount = 6;
      const idempotencyKey = "same-concurrent-prepare-request";
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const children = Array.from({ length: workerCount }, (_, workerIndex) => {
        const worker = `prepare-worker-${workerIndex}`;
        return spawn(
          process.execPath,
          [vitestBin, "run", "tests/paperSessionStoreConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child Paper prepare"],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
              REXTORA_STRATEGIES_DIR: strategyRoot,
              REXTORA_PAPER_SESSIONS_DIR: paperRoot,
              REXTORA_PAPER_STORE_CHILD: "1",
              REXTORA_PAPER_STORE_STRATEGY_ID: strategy.id,
              REXTORA_PAPER_STORE_BARRIER: barrier,
              REXTORA_PAPER_STORE_WORKER: worker,
              REXTORA_PAPER_PREPARE_IDEMPOTENCY_KEY: idempotencyKey,
              REXTORA_PAPER_PREPARE_OWNER_ID: "concurrent-prepare-owner",
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
      });

      const output: string[] = [];
      for (const child of children) {
        child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
      }
      const readyDeadline = Date.now() + 40_000;
      while (fs.readdirSync(barrier).filter((name) => name.endsWith(".ready")).length < workerCount) {
        if (Date.now() >= readyDeadline) {
          for (const child of children) child.kill();
          throw new Error(`Concurrent Paper prepare workers failed to reach the barrier. ${output.join("")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");

      const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      })));
      expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));

      const resultFiles = fs.readdirSync(barrier).filter((name) => name.endsWith(".result"));
      const results = resultFiles.map((name) => JSON.parse(fs.readFileSync(path.join(barrier, name), "utf8")) as {
        id?: string;
        status?: string;
        errorCode?: string;
      });
      const sessions = listPaperSessions({ rootDir: paperRoot });
      const persisted = fs.readdirSync(paperRoot)
        .filter((name) => /^paper_[a-f0-9-]+\.json$/i.test(name));

      expect(results).toHaveLength(workerCount);
      expect(results.filter((result) => result.errorCode && result.errorCode !== "IDEMPOTENCY_OUTCOME_UNKNOWN"), JSON.stringify(results))
        .toEqual([]);
      expect(sessions).toHaveLength(1);
      expect(persisted).toHaveLength(1);
      expect(sessions[0]).toMatchObject({
        status: "ready",
        ownerUserId: "concurrent-prepare-owner",
        exchangeCalled: false,
      });
      expect(new Set(results.filter((result) => result.id).map((result) => result.id)))
        .toEqual(new Set([sessions[0]!.id]));
    }, 90_000);

    it("deduplicates concurrent same-owner direct starts into one session and lifecycle receipt", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-direct-start-idempotency-"));
      roots.push(root);
      const strategyRoot = path.join(root, "strategies");
      const paperRoot = path.join(root, "paper");
      const barrier = path.join(root, "barrier");
      fs.mkdirSync(strategyRoot, { recursive: true });
      fs.mkdirSync(paperRoot, { recursive: true });
      fs.mkdirSync(barrier, { recursive: true });

      setEnv("NODE_ENV", "test");
      setEnv("VITEST", "true");
      setEnv("REXTORA_TEST_USE_EXPLICIT_STORE_ROOT", "1");
      setEnv("REXTORA_STRATEGIES_DIR", strategyRoot);
      ensureStrategyStore();
      const ownerUserId = "concurrent-direct-start-owner";
      const strategy = createStrategy({
        name: "isolated concurrent Paper direct-start fixture",
        ownerUserId,
        strategyType: "safe_params",
      });

      const paperOrdersFile = path.join(paperRoot, "orders.json");
      const orderLedgerBefore = fs.existsSync(paperOrdersFile)
        ? fs.readFileSync(paperOrdersFile)
        : null;
      const workerCount = 6;
      const idempotencyKey = "same-owner-concurrent-direct-start";
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const children = Array.from({ length: workerCount }, (_, workerIndex) => {
        const worker = `direct-start-worker-${workerIndex}`;
        return spawn(
          process.execPath,
          [vitestBin, "run", "tests/paperSessionStoreConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child Paper direct start with idempotency key"],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
              REXTORA_STRATEGIES_DIR: strategyRoot,
              REXTORA_PAPER_SESSIONS_DIR: paperRoot,
              REXTORA_PAPER_STORE_CHILD: "1",
              REXTORA_PAPER_STORE_STRATEGY_ID: strategy.id,
              REXTORA_PAPER_STORE_BARRIER: barrier,
              REXTORA_PAPER_STORE_WORKER: worker,
              REXTORA_PAPER_START_IDEMPOTENCY_KEY: idempotencyKey,
              REXTORA_PAPER_START_OWNER_ID: ownerUserId,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
      });

      const output: string[] = [];
      for (const child of children) {
        child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
      }
      const readyDeadline = Date.now() + 40_000;
      while (fs.readdirSync(barrier).filter((name) => name.endsWith(".ready")).length < workerCount) {
        if (Date.now() >= readyDeadline) {
          for (const child of children) child.kill();
          throw new Error(`Concurrent Paper direct-start workers failed to reach the barrier. ${output.join("")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");

      const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      })));
      expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));

      const results = fs.readdirSync(barrier)
        .filter((name) => name.endsWith(".result"))
        .map((name) => JSON.parse(fs.readFileSync(path.join(barrier, name), "utf8")) as {
          id?: string;
          status?: string;
          version?: number;
          exchangeCalled?: boolean;
          errorCode?: string;
        });
      const sessions = listPaperSessions({ rootDir: paperRoot });
      const sessionFiles = fs.readdirSync(paperRoot)
        .filter((name) => /^paper_[a-f0-9-]+\.json$/i.test(name));
      const index = JSON.parse(fs.readFileSync(path.join(paperRoot, "index.json"), "utf8")) as {
        sessions: Array<{ id: string }>;
      };
      const directStartReceipts = fs.readdirSync(path.join(paperRoot, "direct-start-idempotency"))
        .filter((name) => name.endsWith(".json"))
        .map((name) => JSON.parse(fs.readFileSync(path.join(paperRoot, "direct-start-idempotency", name), "utf8")) as {
          state: string;
          sessionId: string | null;
        });
      const lifecycleReceiptFiles = fs.readdirSync(path.join(paperRoot, "lifecycle-idempotency", "approveAndStart"))
        .filter((name) => name.endsWith(".json"));
      const lifecycleReceipts = lifecycleReceiptFiles
        .map((name) => JSON.parse(fs.readFileSync(path.join(paperRoot, "lifecycle-idempotency", "approveAndStart", name), "utf8")) as {
          state: string;
          sessionId: string;
          targetStatus: string;
          resultVersion: number | null;
        });

      expect(results).toHaveLength(workerCount);
      expect(results.filter((result) => result.errorCode), JSON.stringify(results)).toEqual([]);
      expect(new Set(results.map((result) => result.id)).size).toBe(1);
      expect(new Set(results.map((result) => result.status))).toEqual(new Set(["active"]));
      expect(new Set(results.map((result) => result.exchangeCalled))).toEqual(new Set([false]));
      expect(sessions).toHaveLength(1);
      expect(sessionFiles).toHaveLength(1);
      expect(index.sessions.map((row) => row.id)).toEqual([sessions[0]!.id]);
      expect(sessions[0]).toMatchObject({
        id: results[0]!.id,
        status: "active",
        ownerUserId,
        strategyId: strategy.id,
        exchangeCalled: false,
      });
      expect(new Set(results.map((result) => result.version))).toEqual(new Set([sessions[0]!.version]));
      expect(directStartReceipts).toHaveLength(1);
      expect(directStartReceipts[0]).toMatchObject({ state: "completed", sessionId: sessions[0]!.id });
      expect(lifecycleReceipts).toHaveLength(1);
      expect(lifecycleReceipts[0]).toMatchObject({
        state: "completed",
        sessionId: sessions[0]!.id,
        targetStatus: "active",
        resultVersion: sessions[0]!.version,
      });
      expect(fs.existsSync(paperOrdersFile)).toBe(orderLedgerBefore !== null);
      if (orderLedgerBefore !== null) expect(fs.readFileSync(paperOrdersFile)).toEqual(orderLedgerBefore);
      expect(fs.existsSync(path.join(paperRoot, ".paper-session-store.lock"))).toBe(false);
      expect(fs.existsSync(path.join(paperRoot, ".paper-session-store.lock.recovery"))).toBe(false);
    }, 90_000);

    it("deduplicates the same finalized-candle evaluation across processes", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-evaluation-concurrency-"));
      roots.push(root);
      const strategyRoot = path.join(root, "strategies");
      const paperRoot = path.join(root, "paper");
      const barrier = path.join(root, "barrier");
      fs.mkdirSync(strategyRoot, { recursive: true });
      fs.mkdirSync(paperRoot, { recursive: true });
      fs.mkdirSync(barrier, { recursive: true });
      setEnv("NODE_ENV", "test");
      setEnv("VITEST", "true");
      setEnv("REXTORA_TEST_USE_EXPLICIT_STORE_ROOT", "1");
      setEnv("REXTORA_STRATEGIES_DIR", strategyRoot);
      setEnv("REXTORA_PAPER_SESSIONS_DIR", paperRoot);
      ensureStrategyStore();
      const strategy = createStrategy({
        name: "concurrent Paper evaluation fixture",
        strategyType: "safe_params",
      });
      const prepared = preparePaperSession(
        { strategyId: strategy.id, symbol: "BTCUSDT", timeframe: "15m" },
        { rootDir: paperRoot },
      );
      const session = activatePaperSession(prepared.id, { rootDir: paperRoot });
      const workerCount = 6;
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const children = Array.from({ length: workerCount }, (_, workerIndex) => {
        const worker = `evaluation-${workerIndex}`;
        return spawn(
          process.execPath,
          [vitestBin, "run", "tests/paperSessionStoreConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child Paper evaluation"],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
              REXTORA_STRATEGIES_DIR: strategyRoot,
              REXTORA_PAPER_SESSIONS_DIR: paperRoot,
              REXTORA_PAPER_STORE_CHILD: "1",
              REXTORA_PAPER_STORE_SESSION_ID: session.id,
              REXTORA_PAPER_STORE_STRATEGY_ID: strategy.id,
              REXTORA_PAPER_STORE_STRATEGY_HASH: session.strategyHash,
              REXTORA_PAPER_STORE_BARRIER: barrier,
              REXTORA_PAPER_STORE_WORKER: worker,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
      });
      const output: string[] = [];
      for (const child of children) {
        child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
      }
      const readyDeadline = Date.now() + 40_000;
      while (fs.readdirSync(barrier).filter((name) => name.endsWith(".ready")).length < workerCount) {
        if (Date.now() >= readyDeadline) {
          for (const child of children) child.kill();
          throw new Error(`Concurrent Paper evaluators failed to reach the barrier. ${output.join("")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");
      const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      })));
      expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));
      const results = fs.readdirSync(barrier)
        .filter((name) => name.endsWith(".result"))
        .map((name) => JSON.parse(fs.readFileSync(path.join(barrier, name), "utf8")) as {
          recorded: boolean;
          sessionAvailable: boolean;
        });
      expect(results).toHaveLength(workerCount);
      expect(results.filter((result) => result.recorded)).toHaveLength(1);
      expect(results.every((result) => result.sessionAvailable)).toBe(true);
      expect(getPaperSession(session.id, { rootDir: paperRoot })).toMatchObject({
        evaluationCount: 1,
        rejectedEvaluationCount: 1,
        signalCount: 0,
        evaluationCursors: [{ candleOpenTime: 1_800_000_000_000, passed: false, marketDataSource: "binance" }],
      });
      expect(fs.existsSync(path.join(paperRoot, ".paper-session-store.lock"))).toBe(false);
    }, 90_000);
  }
});
