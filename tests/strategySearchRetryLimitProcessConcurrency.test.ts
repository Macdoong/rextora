import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const childMode = process.env.REXTORA_RETRY_LIMIT_CHILD_MODE === "1";
const retryCrashChildMode = process.env.REXTORA_RETRY_CRASH_CHILD_MODE === "1";

vi.mock("../src/lib/rextora/strategySearch/jobExecutionRegistry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/rextora/strategySearch/jobExecutionRegistry")>();
  return {
    ...actual,
    isSearchJobExecutionActive: () => false,
    // This route-level concurrency test records the admitted start request but
    // deliberately does not launch a Search worker or touch market data.
    startSearchJobExecution: (jobId: string) => {
      const startsPath = process.env.REXTORA_RETRY_LIMIT_STARTS_PATH;
      if (!startsPath) throw new Error("Missing isolated worker-start ledger path.");
      fs.appendFileSync(startsPath, `${jobId}\n`, { flag: "a" });
      return { jobId, accepted: true as const, ownerId: `test-${process.pid}` };
    },
  };
});

const roots: string[] = [];

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("authenticated Search retry limit across OS processes", () => {
  if (childMode) {
    it("child submits an authenticated resume request without starting a worker", async () => {
      const root = process.env.REXTORA_RETRY_LIMIT_ROOT;
      const jobId = process.env.REXTORA_RETRY_LIMIT_JOB_ID;
      const cookie = process.env.REXTORA_RETRY_LIMIT_COOKIE;
      const resultPath = process.env.REXTORA_RETRY_LIMIT_RESULT_PATH;
      if (!root || !jobId || !cookie || !resultPath) {
        throw new Error("Missing isolated retry-limit child inputs.");
      }
      const barrierDir = process.env.REXTORA_RETRY_LIMIT_BARRIER_DIR;
      if (barrierDir) {
        const workerId = process.env.REXTORA_RETRY_LIMIT_WORKER_ID;
        if (!workerId) throw new Error("Missing isolated resume worker ID.");
        fs.writeFileSync(path.join(barrierDir, `${workerId}.ready`), "ready", "utf8");
        const releasePath = path.join(barrierDir, "release");
        const deadline = Date.now() + 20_000;
        while (!fs.existsSync(releasePath)) {
          if (Date.now() >= deadline) throw new Error("Isolated resume barrier timed out.");
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      }

      const { POST } = await import("../app/api/rextora/strategy-search/[jobId]/resume/route");
      const response = await POST(
        new Request(`http://localhost/api/rextora/strategy-search/${jobId}/resume`, {
          method: "POST",
          headers: {
            Cookie: cookie,
            Origin: "http://localhost",
          },
        }),
        { params: Promise.resolve({ jobId }) },
      );
      fs.writeFileSync(resultPath, JSON.stringify({
        status: response.status,
        body: await response.json(),
        workerStartLedger: process.env.REXTORA_RETRY_LIMIT_STARTS_PATH,
      }));
    });
    return;
  }

  if (retryCrashChildMode) {
    it("child exits after the retry is durably queued but before plan recovery or worker admission", async () => {
      const root = process.env.REXTORA_RETRY_CRASH_ROOT;
      const jobId = process.env.REXTORA_RETRY_CRASH_JOB_ID;
      const tracePath = process.env.REXTORA_RETRY_CRASH_TRACE_PATH;
      if (!root || !jobId || !tracePath) throw new Error("Missing isolated retry crash inputs.");

      const jobPath = path.join(root, "jobs", `${jobId}.json`);
      const originalRename = fs.renameSync.bind(fs);
      const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((source, target) => {
        const result = originalRename(source as never, target as never);
        if (String(target) === jobPath && String(source).startsWith(`${jobPath}.tmp.`)) {
          const persisted = JSON.parse(fs.readFileSync(jobPath, "utf8")) as {
            id?: string;
            status?: string;
            failureRetryCount?: number;
          };
          if (persisted.id === jobId && persisted.status === "queued" && persisted.failureRetryCount === 3) {
            const directoryFd = fs.openSync(path.dirname(jobPath), "r");
            try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
            fs.writeFileSync(tracePath, JSON.stringify(persisted));
            process.reallyExit(86);
          }
        }
        return result;
      });

      const { resumeStrategySearchJobApi } = await import("../src/lib/rextora/strategySearch/jobApiService");
      resumeStrategySearchJobApi(jobId, { rootDir: root });
      renameSpy.mockRestore();
      throw new Error("Child did not exit at the persisted retry/plan boundary.");
    });
    return;
  }

  it("recovers a process-lost retry as an explicitly startable queued job without consuming another retry", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-retry-crash-"));
    roots.push(root);
    const dataRoot = path.join(root, "data");
    const searchRoot = path.join(dataRoot, "strategy-search");
    const startsPath = path.join(root, "worker-starts.log");
    const tracePath = path.join(root, "persisted-retry.json");
    const previous = {
      data: process.env.REXTORA_DATA_DIR,
      search: process.env.REXTORA_STRATEGY_SEARCH_DIR,
      starts: process.env.REXTORA_RETRY_LIMIT_STARTS_PATH,
      pending: process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER,
    };
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
    process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER = "1";

    try {
      const { createStrategySearchJobApi, startStrategySearchJobApi } = await import(
        "../src/lib/rextora/strategySearch/jobApiService"
      );
      const { createDefaultOperatorFormState, operatorFormToCreateBody } = await import(
        "../components/rextora/strategySearch/formDefaults"
      );
      const { getSearchJob, markSearchJobFailed, markSearchJobRunning, resumeSearchJob } = await import(
        "../src/lib/rextora/strategySearch/jobStore"
      );
      const body = operatorFormToCreateBody(createDefaultOperatorFormState());
      const detail = createStrategySearchJobApi(body, {
        rootDir: searchRoot,
        ownerUserId: `retry-crash-owner-${process.pid}`,
      });
      const store = { rootDir: searchRoot };

      for (let retry = 0; retry < 2; retry += 1) {
        markSearchJobRunning(detail.id, store);
        markSearchJobFailed(detail.id, `simulated worker timeout retry ${retry + 1}`, store);
        expect(resumeSearchJob(detail.id, store).failureRetryCount).toBe(retry + 1);
      }
      markSearchJobRunning(detail.id, store);
      markSearchJobFailed(detail.id, "simulated worker timeout at process-loss boundary", store);
      expect(getSearchJob(detail.id, store)).toMatchObject({ status: "failed", failureRetryCount: 2 });

      const child = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/strategySearchRetryLimitProcessConcurrency.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child exits after the retry is durably queued",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_RETRY_CRASH_CHILD_MODE: "1",
          REXTORA_RETRY_CRASH_ROOT: searchRoot,
          REXTORA_RETRY_CRASH_JOB_ID: detail.id,
          REXTORA_RETRY_CRASH_TRACE_PATH: tracePath,
          REXTORA_RETRY_LIMIT_STARTS_PATH: startsPath,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);
      expect(JSON.parse(fs.readFileSync(tracePath, "utf8"))).toMatchObject({
        id: detail.id,
        status: "queued",
        failureRetryCount: 3,
      });
      expect(getSearchJob(detail.id, store)).toMatchObject({ status: "queued", failureRetryCount: 3 });
      const indexSnapshot = JSON.parse(fs.readFileSync(path.join(searchRoot, "index.json"), "utf8")) as {
        jobs: Array<{ id: string; status: string; ownerUserId?: string | null }>;
      };
      expect(indexSnapshot.jobs.find((row) => row.id === detail.id)).toMatchObject({
        id: detail.id,
        status: "failed",
        ownerUserId: `retry-crash-owner-${process.pid}`,
      });
      expect(() => createStrategySearchJobApi(body, {
        rootDir: searchRoot,
        ownerUserId: `retry-crash-owner-${process.pid}`,
      })).toThrow(/pending.*Search|Search.*pending|작업.*한도|탐색.*한도/i);

      process.env.REXTORA_RETRY_LIMIT_STARTS_PATH = startsPath;
      const restarted = startStrategySearchJobApi(detail.id, { rootDir: searchRoot });
      expect(restarted).toMatchObject({ id: detail.id, status: "queued", failureRetryCount: 3 });
      expect(fs.readFileSync(startsPath, "utf8").trim().split("\n")).toEqual([detail.id]);
      expect(getSearchJob(detail.id, store)).toMatchObject({ status: "queued", failureRetryCount: 3 });
    } finally {
      if (previous.data === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previous.data;
      if (previous.search === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_DIR;
      else process.env.REXTORA_STRATEGY_SEARCH_DIR = previous.search;
      if (previous.starts === undefined) delete process.env.REXTORA_RETRY_LIMIT_STARTS_PATH;
      else process.env.REXTORA_RETRY_LIMIT_STARTS_PATH = previous.starts;
      if (previous.pending === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER;
      else process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER = previous.pending;
    }
  }, 30_000);

  it("counts canonical pending state when a legacy index row has no owner mirror", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-retry-legacy-index-"));
    roots.push(root);
    const dataRoot = path.join(root, "data");
    const searchRoot = path.join(dataRoot, "strategy-search");
    const previous = {
      data: process.env.REXTORA_DATA_DIR,
      search: process.env.REXTORA_STRATEGY_SEARCH_DIR,
      pending: process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER,
    };
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
    process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER = "1";

    try {
      const { createStrategySearchJobApi } = await import("../src/lib/rextora/strategySearch/jobApiService");
      const { createDefaultOperatorFormState, operatorFormToCreateBody } = await import(
        "../components/rextora/strategySearch/formDefaults"
      );
      const { markSearchJobFailed, markSearchJobRunning, resumeSearchJob } = await import(
        "../src/lib/rextora/strategySearch/jobStore"
      );
      const ownerUserId = `retry-legacy-index-owner-${process.pid}`;
      const detail = createStrategySearchJobApi(
        operatorFormToCreateBody(createDefaultOperatorFormState()),
        { rootDir: searchRoot, ownerUserId },
      );
      const store = { rootDir: searchRoot };
      markSearchJobRunning(detail.id, store);
      markSearchJobFailed(detail.id, "simulated worker timeout with legacy index", store);
      resumeSearchJob(detail.id, store);

      const indexPath = path.join(searchRoot, "index.json");
      const index = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
        jobs: Array<Record<string, unknown> & { id: string }>;
      };
      const row = index.jobs.find((entry) => entry.id === detail.id);
      if (!row) throw new Error("Expected isolated Search index row is missing.");
      delete row.ownerUserId;
      row.status = "failed";
      fs.writeFileSync(indexPath, JSON.stringify(index));

      expect(() => createStrategySearchJobApi(
        operatorFormToCreateBody(createDefaultOperatorFormState()),
        { rootDir: searchRoot, ownerUserId },
      )).toThrow(/pending.*Search|Search.*pending|작업.*한도|탐색.*한도/i);
    } finally {
      if (previous.data === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previous.data;
      if (previous.search === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_DIR;
      else process.env.REXTORA_STRATEGY_SEARCH_DIR = previous.search;
      if (previous.pending === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER;
      else process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER = previous.pending;
    }
  });

  it("counts ownerless legacy jobs against the ownerless pending cap", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-retry-ownerless-index-"));
    roots.push(root);
    const searchRoot = path.join(root, "strategy-search");
    const previous = process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER;
    process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER = "1";

    try {
      const { createStrategySearchJobApi } = await import("../src/lib/rextora/strategySearch/jobApiService");
      const { createDefaultOperatorFormState, operatorFormToCreateBody } = await import(
        "../components/rextora/strategySearch/formDefaults"
      );
      const body = operatorFormToCreateBody(createDefaultOperatorFormState());
      const options = { rootDir: searchRoot, ownerUserId: null };
      const first = createStrategySearchJobApi(body, options);
      expect(first.status).toBe("queued");
      expect(() => createStrategySearchJobApi(body, options)).toThrow(/pending.*Search|Search.*pending|작업.*한도|탐색.*한도/i);
    } finally {
      if (previous === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER;
      else process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER = previous;
    }
  });

  it("admits exactly one cross-process retry at the durable limit without running Search", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-retry-process-"));
    roots.push(root);
    const dataRoot = path.join(root, "data");
    const searchRoot = path.join(dataRoot, "strategy-search");
    const startsPath = path.join(root, "worker-starts.log");
    const results = [path.join(root, "child-a.json"), path.join(root, "child-b.json")];

    const previous = {
      data: process.env.REXTORA_DATA_DIR,
      search: process.env.REXTORA_STRATEGY_SEARCH_DIR,
    };
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;

    try {
      const { createUser } = await import("../src/lib/rextora/auth/userStore");
      const { createSession } = await import("../src/lib/rextora/auth/sessionStore");
      const { AUTH_SESSION_COOKIE } = await import("../src/lib/rextora/auth/authTypes");
      const { createSearchJob, getSearchJob, markSearchJobFailed, markSearchJobRunning, resumeSearchJob } =
        await import("../src/lib/rextora/strategySearch/jobStore");
      type StrategySearchConfig = import("../src/lib/rextora/strategySearch/types").StrategySearchConfig;

      const user = await createUser({
        username: `retry_process_${process.pid}`,
        displayName: "Retry process fixture",
        role: "operator",
        password: "isolated-retry-process-test-password",
      });
      const session = createSession(user.userId);
      const config: StrategySearchConfig = {
        searchVersion: "1",
        strategyTemplateId: "retry-process-fixture",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        dataVersion: "isolated-fixture-v1",
        seed: 17,
        generatorType: "random",
        maxIterations: 1,
        parameterRanges: [{ key: "ema_fast", min: 10, max: 10, step: 1 }],
        evaluationWindows: [{
          id: "fixture",
          label: "fixture",
          fromOpenTime: 1_700_000_000_000,
          toOpenTime: 1_700_000_060_000,
        }],
        passCriteria: { minTradeCount: 0, requireAllWindowsPass: false },
        costStress: { enabled: false, multipliers: [] },
        jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
      };
      const store = { rootDir: searchRoot };
      const job = createSearchJob(config, { ...store, ownerUserId: user.userId });

      for (let retry = 0; retry < 2; retry += 1) {
        markSearchJobRunning(job.id, store);
        markSearchJobFailed(job.id, `simulated worker timeout ${retry + 1}`, store);
        expect(resumeSearchJob(job.id, store).failureRetryCount).toBe(retry + 1);
      }
      markSearchJobRunning(job.id, store);
      markSearchJobFailed(job.id, "simulated worker timeout at retry boundary", store);
      expect(getSearchJob(job.id, store)).toMatchObject({ status: "failed", failureRetryCount: 2 });

      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const childPromises = results.map((resultPath, index) => new Promise<{
        exitCode: number;
        output: string;
      }>((resolve, reject) => {
        const child = spawn(process.execPath, [
          vitestBin,
          "run",
          "tests/strategySearchRetryLimitProcessConcurrency.test.ts",
          "--maxWorkers=1",
          "--no-file-parallelism",
          "-t",
          "child submits an authenticated resume request",
        ], {
          cwd: process.cwd(),
          env: {
            ...process.env,
            NODE_ENV: "test",
            VITEST: "true",
            REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
            REXTORA_RETRY_LIMIT_CHILD_MODE: "1",
            REXTORA_RETRY_LIMIT_ROOT: searchRoot,
            REXTORA_RETRY_LIMIT_JOB_ID: job.id,
            REXTORA_RETRY_LIMIT_COOKIE: `${AUTH_SESSION_COOKIE}=${session.token}`,
            REXTORA_RETRY_LIMIT_RESULT_PATH: resultPath,
            REXTORA_RETRY_LIMIT_STARTS_PATH: startsPath,
          },
          stdio: ["ignore", "pipe", "pipe"],
        });
        const output: string[] = [];
        child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.once("error", reject);
        child.once("close", (code) => resolve({ exitCode: code ?? -1, output: output.join("") }));
      }));

      const childResults = await Promise.all(childPromises);
      expect(childResults.map((result) => result.exitCode), childResults.map((result) => result.output).join("\n"))
        .toEqual([0, 0]);
      const responses = results.map((resultPath) => JSON.parse(fs.readFileSync(resultPath, "utf8")) as {
        status: number;
        body: { ok?: boolean; data?: { status?: string; failureRetryCount?: number }; code?: string };
      });
      expect(responses.map((result) => result.status).sort(), JSON.stringify(responses)).toEqual([200, 409]);
      expect(responses.filter((result) => result.status === 200)[0]?.body.data).toMatchObject({
        status: "queued",
        failureRetryCount: 3,
      });
      expect(getSearchJob(job.id, store)).toMatchObject({ status: "queued", failureRetryCount: 3 });
      expect(fs.readFileSync(startsPath, "utf8").trim().split("\n")).toEqual([job.id]);
      expect(responses.every((result) => result.status !== 200 || result.body.ok === true)).toBe(true);
    } finally {
      if (previous.data === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previous.data;
      if (previous.search === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_DIR;
      else process.env.REXTORA_STRATEGY_SEARCH_DIR = previous.search;
    }
  }, 30_000);

  it("admits at most one authenticated cross-process resume of the same paused Search", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-paused-resume-race-"));
    roots.push(root);
    const dataRoot = path.join(root, "data");
    const searchRoot = path.join(dataRoot, "strategy-search");
    const barrierDir = path.join(root, "barrier");
    const startsPath = path.join(root, "worker-starts.log");
    const resultPaths = [path.join(root, "first.json"), path.join(root, "second.json")];
    fs.mkdirSync(barrierDir, { recursive: true });
    const previous = {
      data: process.env.REXTORA_DATA_DIR,
      search: process.env.REXTORA_STRATEGY_SEARCH_DIR,
      starts: process.env.REXTORA_RETRY_LIMIT_STARTS_PATH,
      pending: process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER,
    };
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
    process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER = "1";

    try {
      const { createUser } = await import("../src/lib/rextora/auth/userStore");
      const { createSession } = await import("../src/lib/rextora/auth/sessionStore");
      const { AUTH_SESSION_COOKIE } = await import("../src/lib/rextora/auth/authTypes");
      const { createStrategySearchJobApi } = await import("../src/lib/rextora/strategySearch/jobApiService");
      const { getSearchJob, markSearchJobRunning, markSearchJobPaused, requestPauseSearchJob } = await import(
        "../src/lib/rextora/strategySearch/jobStore"
      );
      const { getSearchPlan } = await import("../src/lib/rextora/strategySearch/searchPlan");
      const { createDefaultOperatorFormState, operatorFormToCreateBody } = await import(
        "../components/rextora/strategySearch/formDefaults"
      );
      const owner = await createUser({
        username: `paused_resume_race_${process.pid}`,
        displayName: "Paused resume race fixture",
        role: "operator",
        password: "isolated-paused-resume-race-password",
      });
      const session = createSession(owner.userId);
      const job = createStrategySearchJobApi(
        operatorFormToCreateBody(createDefaultOperatorFormState()),
        { rootDir: searchRoot, ownerUserId: owner.userId },
      );
      const store = { rootDir: searchRoot };
      markSearchJobRunning(job.id, store);
      requestPauseSearchJob(job.id, store);
      markSearchJobPaused(job.id, store);
      const planBefore = getSearchPlan(job.id, store);
      const pausedJob = getSearchJob(job.id, store);
      expect(pausedJob?.status).toBe("paused");

      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const childPromises = resultPaths.map((resultPath, index) => new Promise<{
        exitCode: number;
        output: string;
      }>((resolve, reject) => {
        const workerId = index === 0 ? "first" : "second";
        const child = spawn(process.execPath, [
          vitestBin,
          "run",
          "tests/strategySearchRetryLimitProcessConcurrency.test.ts",
          "--maxWorkers=1",
          "--no-file-parallelism",
          "-t",
          "child submits an authenticated resume request",
        ], {
          cwd: process.cwd(),
          env: {
            ...process.env,
            NODE_ENV: "test",
            VITEST: "true",
            REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
            REXTORA_RETRY_LIMIT_CHILD_MODE: "1",
            REXTORA_RETRY_LIMIT_ROOT: searchRoot,
            REXTORA_RETRY_LIMIT_JOB_ID: job.id,
            REXTORA_RETRY_LIMIT_COOKIE: `${AUTH_SESSION_COOKIE}=${session.token}`,
            REXTORA_RETRY_LIMIT_RESULT_PATH: resultPath,
            REXTORA_RETRY_LIMIT_STARTS_PATH: startsPath,
            REXTORA_RETRY_LIMIT_BARRIER_DIR: barrierDir,
            REXTORA_RETRY_LIMIT_WORKER_ID: workerId,
          },
          stdio: ["ignore", "pipe", "pipe"],
        });
        const output: string[] = [];
        child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.once("error", reject);
        child.once("close", (code) => resolve({ exitCode: code ?? -1, output: output.join("") }));
      }));

      const waitForReady = async (workerId: string) => {
        const readyPath = path.join(barrierDir, `${workerId}.ready`);
        const deadline = Date.now() + 30_000;
        while (!fs.existsSync(readyPath)) {
          if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${workerId}.ready`);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };
      await Promise.all([waitForReady("first"), waitForReady("second")]);
      fs.writeFileSync(path.join(barrierDir, "release"), "go", "utf8");
      const childResults = await Promise.all(childPromises);
      expect(childResults.map((result) => result.exitCode), childResults.map((result) => result.output).join("\n"))
        .toEqual([0, 0]);

      const responses = resultPaths.map((resultPath) => JSON.parse(fs.readFileSync(resultPath, "utf8")) as {
        status: number;
        body: { ok?: boolean; data?: { id?: string; status?: string }; code?: string };
      });
      expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
      expect(responses.filter((response) => response.status === 200)[0]?.body)
        .toMatchObject({ ok: true, data: { id: job.id } });
      const starts = fs.readFileSync(startsPath, "utf8").trim().split("\n");
      expect(starts).toEqual([job.id]);
      expect(getSearchJob(job.id, store)).toMatchObject({
        id: job.id,
        ownerUserId: owner.userId,
        status: "queued",
      });
      expect(getSearchJob(job.id, store)?.failureRetryCount).toBe(pausedJob?.failureRetryCount);
      const planAfter = getSearchPlan(job.id, store);
      expect(planAfter).toMatchObject({
        searchName: planBefore?.searchName,
        candidateBudget: planBefore?.candidateBudget,
        depthProfile: planBefore?.depthProfile,
      });
      expect(planAfter?.researchObjectiveKo).toBe(planBefore?.researchObjectiveKo);
    } finally {
      fs.writeFileSync(path.join(barrierDir, "release"), "go", "utf8");
      if (previous.data === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previous.data;
      if (previous.search === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_DIR;
      else process.env.REXTORA_STRATEGY_SEARCH_DIR = previous.search;
      if (previous.starts === undefined) delete process.env.REXTORA_RETRY_LIMIT_STARTS_PATH;
      else process.env.REXTORA_RETRY_LIMIT_STARTS_PATH = previous.starts;
      if (previous.pending === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER;
      else process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER = previous.pending;
    }
  }, 45_000);
});
