import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { DELETE as deleteJob } from "../app/api/rextora/strategy-search/[jobId]/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { executeResearchJobDeletion } from "../src/lib/rextora/strategySearch/deletionSafety";
import { createSearchJob, getSearchJob, markSearchJobCancelled, markSearchJobRunning, requestCancelSearchJob } from "../src/lib/rextora/strategySearch/jobStore";
import { setStrategySearchApiStoreOptionsForTests } from "../src/lib/rextora/strategySearch/jobApiService";

const childMode = process.env.REXTORA_SEARCH_DELETE_CRASH_CHILD === "1";
const config = {
  searchVersion: "1",
  strategyTemplateId: "delete-crash-diagnosis",
  symbols: ["BTCUSDT"],
  timeframe: "15m",
  dataVersion: "isolated-delete-crash-v1",
  seed: 17,
  generatorType: "random" as const,
  maxIterations: 1,
  parameterRanges: [{ key: "ema_fast", min: 10, max: 10, step: 1 }],
  evaluationWindows: [{ id: "w1", label: "isolated", fromOpenTime: 1_700_000_000_000, toOpenTime: 1_700_100_000_000 }],
  passCriteria: { minTradeCount: 0, requireAllWindowsPass: true },
  costStress: { enabled: false, multipliers: [1] },
  jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
};

if (childMode) {
  test("child same-key authenticated API DELETE", async () => {
    if (process.env.REXTORA_SEARCH_DELETE_CONCURRENT_CHILD !== "1") return;
    const inputPath = process.env.REXTORA_SEARCH_DELETE_CONCURRENT_INPUT;
    const workerId = process.env.REXTORA_SEARCH_DELETE_CONCURRENT_WORKER;
    if (!inputPath || !workerId) throw new Error("Concurrent Search deletion child input is incomplete.");
    const input = JSON.parse(fs.readFileSync(inputPath, "utf8")) as {
      token: string;
      jobId: string;
      idempotencyKey: string;
      barrier: string;
    };
    const readyFile = path.join(input.barrier, `${workerId}.ready`);
    fs.writeFileSync(readyFile, "ready", "utf8");
    const releaseFile = path.join(input.barrier, "release");
    const deadline = Date.now() + 20_000;
    while (!fs.existsSync(releaseFile)) {
      if (Date.now() >= deadline) throw new Error("Concurrent Search deletion barrier timed out.");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    const response = await deleteJob(new Request(`http://localhost/api/rextora/strategy-search/${input.jobId}`, {
      method: "DELETE",
      headers: {
        Cookie: `${AUTH_SESSION_COOKIE}=${input.token}`,
        Origin: "http://localhost",
        "Idempotency-Key": input.idempotencyKey,
      },
    }), { params: Promise.resolve({ jobId: input.jobId }) });
    fs.writeFileSync(path.join(input.barrier, `${workerId}.result`), JSON.stringify({
      status: response.status,
      body: await response.json(),
    }), "utf8");
  });

  test("child exits after the job record is unlinked", () => {
    const root = process.env.REXTORA_STRATEGY_SEARCH_DIR!;
    const jobId = process.env.REXTORA_SEARCH_DELETE_CRASH_JOB!;
    const trace = process.env.REXTORA_SEARCH_DELETE_CRASH_TRACE!;
    const stage = process.env.REXTORA_SEARCH_DELETE_CRASH_STAGE ?? "job-unlink";
    if (stage === "receipt-backup") {
      const realRename = fs.renameSync.bind(fs);
      vi.spyOn(fs, "renameSync").mockImplementation((source, destination) => {
        const result = realRename(source as never, destination as never);
        if (String(destination).includes("job-deletion-receipts") && String(destination).endsWith(".bak")) {
          fs.writeFileSync(trace, JSON.stringify({ stage, canonicalExists: fs.existsSync(String(destination).slice(0, -4)) }));
          process.reallyExit(87);
        }
        return result;
      });
    } else {
    const target = path.join(root, "jobs", `${jobId}.json`);
    const realUnlink = fs.unlinkSync.bind(fs);
    vi.spyOn(fs, "unlinkSync").mockImplementation((file) => {
      const result = realUnlink(file as never);
      if (String(file) === target) {
        fs.writeFileSync(trace, JSON.stringify({ targetExists: fs.existsSync(target) }));
        process.reallyExit(86);
      }
      return result;
    });
    }
    executeResearchJobDeletion(jobId, { rootDir: root }, {
      ownerUserId: process.env.REXTORA_SEARCH_DELETE_CRASH_OWNER!,
      idempotencyKey: process.env.REXTORA_SEARCH_DELETE_CRASH_KEY!,
    });
    throw new Error("Expected process interruption before delete completion.");
  });
} else {
  const roots: string[] = [];
  let previous: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    previous = {};
    invalidateJsonStoreCache();
    setStrategySearchApiStoreOptionsForTests(null);
    while (roots.length) {
      const root = roots.pop();
      if (root) fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("recovers same-owner deletion after unlink and finalizes audit exactly once", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-delete-crash-diagnosis-"));
    roots.push(root);
    const dataRoot = path.join(root, "data");
    const searchRoot = path.join(dataRoot, "strategy-search");
    previous = {
      REXTORA_DATA_DIR: process.env.REXTORA_DATA_DIR,
      REXTORA_STRATEGY_SEARCH_DIR: process.env.REXTORA_STRATEGY_SEARCH_DIR,
      REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT,
    };
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
    process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
    invalidateJsonStoreCache();
    setStrategySearchApiStoreOptionsForTests({ rootDir: searchRoot });

    const owner = await createUser({ username: "search_delete_owner", displayName: "Search Delete Owner", role: "operator", password: "search-delete-owner-password-9f3a" });
    const token = createSession(owner.userId).token;
    const job = createSearchJob(config, { rootDir: searchRoot, ownerUserId: owner.userId });
    const residualPlanPath = path.join(searchRoot, "jobs", `${job.id}.plan.json`);
    fs.writeFileSync(residualPlanPath, JSON.stringify({ isolatedRecoveryProbe: true }));
    markSearchJobRunning(job.id, { rootDir: searchRoot });
    requestCancelSearchJob(job.id, { rootDir: searchRoot });
    markSearchJobCancelled(job.id, { rootDir: searchRoot });

    const trace = path.join(root, "child-trace.json");
    const child = spawnSync(process.execPath, [
      path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
      "run", "tests/researchDeletionCrashBoundaryDiagnosis.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child exits after the job record",
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 30_000,
      env: {
        ...process.env,
        NODE_ENV: "test",
        VITEST: "true",
        REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
        REXTORA_SEARCH_DELETE_CRASH_CHILD: "1",
        REXTORA_SEARCH_DELETE_CRASH_JOB: job.id,
        REXTORA_SEARCH_DELETE_CRASH_OWNER: owner.userId,
        REXTORA_SEARCH_DELETE_CRASH_KEY: `crash-delete:${job.id}`,
        REXTORA_SEARCH_DELETE_CRASH_TRACE: trace,
      },
    });

    expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
    expect(fs.readFileSync(trace, "utf8")).toBe(JSON.stringify({ targetExists: false }));
    const auditPath = path.join(searchRoot, "deletion-audit.jsonl");
    const events = fs.readFileSync(auditPath, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: "delete_started",
      jobId: job.id,
      ownerUserId: owner.userId,
      requestKeyHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      jobRevision: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    const receiptDirectory = path.join(searchRoot, "job-deletion-receipts");
    const receiptFiles = fs.readdirSync(receiptDirectory).filter((name) => name.endsWith(".json"));
    expect(receiptFiles).toHaveLength(1);
    const receipt = JSON.parse(fs.readFileSync(path.join(receiptDirectory, receiptFiles[0]!), "utf8")) as {
      ownerUserId: string;
      jobId: string;
      requestFingerprint: string;
      manifest: { version: number; paths: string[]; directories?: string[]; rootDir?: string };
    };
    expect(receipt).toMatchObject({
      ownerUserId: owner.userId,
      jobId: job.id,
      requestFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(receipt.manifest.paths.some((file) => file.endsWith(`${job.id}.json`))).toBe(true);
    expect(receipt.manifest.paths).toContain(residualPlanPath);
    expect(fs.existsSync(residualPlanPath)).toBe(true);
    expect(fs.readFileSync(trace, "utf8")).toBe(JSON.stringify({ targetExists: false }));

    // Simulate an intent receipt written by the previous v1 deletion format.
    const legacyFiles = [
      path.join(searchRoot, "jobs", `${job.id}.json`),
      path.join(searchRoot, "jobs", `${job.id}.plan.json`),
      path.join(searchRoot, "jobs", `${job.id}.execution.json`),
      path.join(searchRoot, "jobs", `${job.id}.generations.json`),
      path.join(searchRoot, "jobs", `${job.id}.top10.json`),
      path.join(searchRoot, "jobs", `${job.id}.top10.history.jsonl`),
      path.join(searchRoot, "jobs", `${job.id}.archive.json`),
    ];
    receipt.manifest = {
      version: 1,
      rootDir: searchRoot,
      paths: [path.join(searchRoot, "trials", job.id),
        ...legacyFiles.flatMap((file) => [file, `${file}.tmp`, `${file}.bak`])],
    };
    const durableReceiptPath = path.join(receiptDirectory, receiptFiles[0]!);
    fs.writeFileSync(durableReceiptPath, JSON.stringify({
      ...receipt,
      manifest: { ...receipt.manifest, jobId: job.id },
    }), "utf8");

    const response = await deleteJob(new Request(`http://localhost/api/rextora/strategy-search/${job.id}`, {
      method: "DELETE",
      headers: {
        Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        Origin: "http://localhost",
        "Idempotency-Key": `crash-delete:${job.id}`,
      },
    }), { params: Promise.resolve({ jobId: job.id }) });
    expect(response.status).toBe(200);
    expect(getSearchJob(job.id, { rootDir: searchRoot })).toBeNull();
    expect(receipt.manifest.paths.every((file) => !fs.existsSync(file))).toBe(true);
    const migratedReceipt = JSON.parse(fs.readFileSync(durableReceiptPath, "utf8")) as {
      manifest: { version: number; directories?: string[] };
    };
    expect(migratedReceipt.manifest.version).toBe(2);
    expect(migratedReceipt.manifest.directories).toContain(path.join(searchRoot, "jobs", `${job.id}.data-evidence`));
    const recoveredEvents = fs.readFileSync(auditPath, "utf8").trim().split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(recoveredEvents.filter((event) => event.action === "delete_started" && event.jobId === job.id)).toHaveLength(1);
    expect(recoveredEvents.filter((event) => event.action === "delete" && event.jobId === job.id)).toHaveLength(1);

    const repeated = await deleteJob(new Request(`http://localhost/api/rextora/strategy-search/${job.id}`, {
      method: "DELETE",
      headers: {
        Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        Origin: "http://localhost",
        "Idempotency-Key": `crash-delete:${job.id}`,
      },
    }), { params: Promise.resolve({ jobId: job.id }) });
    expect(repeated.status).toBe(200);
    const duplicateCheck = fs.readFileSync(auditPath, "utf8").trim().split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(duplicateCheck.filter((event) => event.action === "delete" && event.jobId === job.id)).toHaveLength(1);

    const receiptCrashJob = createSearchJob(config, { rootDir: searchRoot, ownerUserId: owner.userId });
    markSearchJobRunning(receiptCrashJob.id, { rootDir: searchRoot });
    requestCancelSearchJob(receiptCrashJob.id, { rootDir: searchRoot });
    markSearchJobCancelled(receiptCrashJob.id, { rootDir: searchRoot });
    const receiptCrashKey = `receipt-delete:${receiptCrashJob.id}`;
    const receiptCrash = spawnSync(process.execPath, [
      path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
      "run", "tests/researchDeletionCrashBoundaryDiagnosis.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child exits after the job record",
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 30_000,
      env: {
        ...process.env,
        NODE_ENV: "test",
        VITEST: "true",
        REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
        REXTORA_SEARCH_DELETE_CRASH_CHILD: "1",
        REXTORA_SEARCH_DELETE_CRASH_JOB: receiptCrashJob.id,
        REXTORA_SEARCH_DELETE_CRASH_OWNER: owner.userId,
        REXTORA_SEARCH_DELETE_CRASH_KEY: receiptCrashKey,
        REXTORA_SEARCH_DELETE_CRASH_STAGE: "receipt-backup",
        REXTORA_SEARCH_DELETE_CRASH_TRACE: trace,
        REXTORA_STRATEGY_SEARCH_DIR: searchRoot,
      },
    });
    expect(receiptCrash.status, `${receiptCrash.stdout}\n${receiptCrash.stderr}`).toBe(1);
    expect(fs.readFileSync(trace, "utf8")).toBe(JSON.stringify({ stage: "receipt-backup", canonicalExists: false }));
    const receiptCrashRetry = await deleteJob(new Request(`http://localhost/api/rextora/strategy-search/${receiptCrashJob.id}`, {
      method: "DELETE",
      headers: {
        Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        Origin: "http://localhost",
        "Idempotency-Key": receiptCrashKey,
      },
    }), { params: Promise.resolve({ jobId: receiptCrashJob.id }) });
    expect(receiptCrashRetry.status).toBe(200);
    const receiptCrashEvents = fs.readFileSync(auditPath, "utf8").trim().split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(receiptCrashEvents.filter((event) => event.action === "delete" && event.jobId === receiptCrashJob.id)).toHaveLength(1);

    const corruptReceiptJob = createSearchJob(config, { rootDir: searchRoot, ownerUserId: owner.userId });
    markSearchJobRunning(corruptReceiptJob.id, { rootDir: searchRoot });
    requestCancelSearchJob(corruptReceiptJob.id, { rootDir: searchRoot });
    markSearchJobCancelled(corruptReceiptJob.id, { rootDir: searchRoot });
    const corruptReceiptKey = `corrupt-receipt-delete:${corruptReceiptJob.id}`;
    const corruptCrash = spawnSync(process.execPath, [
      path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
      "run", "tests/researchDeletionCrashBoundaryDiagnosis.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child exits after the job record",
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 30_000,
      env: {
        ...process.env,
        NODE_ENV: "test",
        VITEST: "true",
        REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
        REXTORA_SEARCH_DELETE_CRASH_CHILD: "1",
        REXTORA_SEARCH_DELETE_CRASH_JOB: corruptReceiptJob.id,
        REXTORA_SEARCH_DELETE_CRASH_OWNER: owner.userId,
        REXTORA_SEARCH_DELETE_CRASH_KEY: corruptReceiptKey,
        REXTORA_SEARCH_DELETE_CRASH_STAGE: "receipt-backup",
        REXTORA_SEARCH_DELETE_CRASH_TRACE: trace,
        REXTORA_STRATEGY_SEARCH_DIR: searchRoot,
      },
    });
    expect(corruptCrash.status, `${corruptCrash.stdout}\n${corruptCrash.stderr}`).toBe(1);
    const receiptBackups = fs.readdirSync(receiptDirectory).filter((name) => name.endsWith(".bak"));
    expect(receiptBackups).toHaveLength(1);
    const corruptBackupPath = path.join(receiptDirectory, receiptBackups[0]!);
    const corruptBackup = JSON.parse(fs.readFileSync(corruptBackupPath, "utf8")) as Record<string, unknown>;
    corruptBackup.ownerUserId = "different-owner";
    fs.writeFileSync(corruptBackupPath, JSON.stringify(corruptBackup));
    const corruptRetry = await deleteJob(new Request(`http://localhost/api/rextora/strategy-search/${corruptReceiptJob.id}`, {
      method: "DELETE",
      headers: {
        Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        Origin: "http://localhost",
        "Idempotency-Key": corruptReceiptKey,
      },
    }), { params: Promise.resolve({ jobId: corruptReceiptJob.id }) });
    expect(corruptRetry.status).toBe(500);
    const corruptEvents = fs.readFileSync(auditPath, "utf8").trim().split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(corruptEvents.filter((event) => event.action === "delete" && event.jobId === corruptReceiptJob.id)).toHaveLength(1);

    const foreign = await createUser({ username: "search_delete_foreign", displayName: "Foreign", role: "operator", password: "search-delete-foreign-password-9f3a" });
    const foreignToken = createSession(foreign.userId).token;
    const foreignRetry = await deleteJob(new Request(`http://localhost/api/rextora/strategy-search/${job.id}`, {
      method: "DELETE",
      headers: {
        Cookie: `${AUTH_SESSION_COOKIE}=${foreignToken}`,
        Origin: "http://localhost",
        "Idempotency-Key": `crash-delete:${job.id}`,
      },
    }), { params: Promise.resolve({ jobId: job.id }) });
    expect(foreignRetry.status).toBe(404);

    const changedTarget = createSearchJob(config, { rootDir: searchRoot, ownerUserId: owner.userId });
    markSearchJobRunning(changedTarget.id, { rootDir: searchRoot });
    requestCancelSearchJob(changedTarget.id, { rootDir: searchRoot });
    markSearchJobCancelled(changedTarget.id, { rootDir: searchRoot });
    const targetConflict = await deleteJob(new Request(`http://localhost/api/rextora/strategy-search/${changedTarget.id}`, {
      method: "DELETE",
      headers: {
        Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        Origin: "http://localhost",
        "Idempotency-Key": `crash-delete:${job.id}`,
      },
    }), { params: Promise.resolve({ jobId: changedTarget.id }) });
    expect(targetConflict.status).toBe(409);
    expect(getSearchJob(changedTarget.id, { rootDir: searchRoot })).not.toBeNull();
  }, 45_000);

  test("authenticated DELETE retry completes a pending audit without duplicating deletion", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-delete-audit-retry-"));
    roots.push(root);
    const dataRoot = path.join(root, "data");
    const searchRoot = path.join(dataRoot, "strategy-search");
    previous = {
      REXTORA_DATA_DIR: process.env.REXTORA_DATA_DIR,
      REXTORA_STRATEGY_SEARCH_DIR: process.env.REXTORA_STRATEGY_SEARCH_DIR,
      REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT,
    };
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
    process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
    invalidateJsonStoreCache();
    setStrategySearchApiStoreOptionsForTests({ rootDir: searchRoot });

    const owner = await createUser({
      username: `search_delete_audit_retry_${Date.now()}`,
      displayName: "Search Delete Audit Retry",
      role: "operator",
      password: "search-delete-audit-retry-password-9f3a",
    });
    const token = createSession(owner.userId).token;
    const job = createSearchJob(config, { rootDir: searchRoot, ownerUserId: owner.userId });
    markSearchJobRunning(job.id, { rootDir: searchRoot });
    requestCancelSearchJob(job.id, { rootDir: searchRoot });
    markSearchJobCancelled(job.id, { rootDir: searchRoot });

    const key = `audit-retry:${job.id}`;
    const auditPath = path.join(searchRoot, "deletion-audit.jsonl");
    const originalAppend = fs.appendFileSync.bind(fs);
    let auditAppendCount = 0;
    const appendSpy = vi.spyOn(fs, "appendFileSync").mockImplementation((...args) => {
      const [file, data, options] = args;
      if (String(file) === auditPath && ++auditAppendCount === 2) {
        throw new Error("injected completion-audit failure");
      }
      return originalAppend(file, data, options);
    });
    const deleteRequest = () => deleteJob(new Request(
      `http://localhost/api/rextora/strategy-search/${encodeURIComponent(job.id)}`,
      {
        method: "DELETE",
        headers: {
          Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
          Origin: "http://localhost",
          "Idempotency-Key": key,
        },
      },
    ), { params: Promise.resolve({ jobId: job.id }) });

    let firstResponse: Response;
    try {
      firstResponse = await deleteRequest();
    } finally {
      appendSpy.mockRestore();
    }
    expect(firstResponse!.status).toBe(200);
    expect(await firstResponse!.json()).toMatchObject({
      data: {
        deleted: true,
        jobId: job.id,
        auditStatus: "completion_pending",
      },
    });
    expect(getSearchJob(job.id, { rootDir: searchRoot })).toBeNull();
    expect(fs.readFileSync(auditPath, "utf8").trim().split("\n").map((line) => JSON.parse(line)))
      .toMatchObject([{ action: "delete_started", ownerUserId: owner.userId, jobId: job.id }]);

    const recovered = await deleteRequest();
    expect(recovered.status).toBe(200);
    expect(await recovered.json()).toMatchObject({
      data: { deleted: true, jobId: job.id },
    });
    expect(getSearchJob(job.id, { rootDir: searchRoot })).toBeNull();
    const auditEvents = fs.readFileSync(auditPath, "utf8").trim().split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(auditEvents).toHaveLength(2);
    expect(auditEvents.filter((event) => event.action === "delete_started" && event.jobId === job.id)).toHaveLength(1);
    expect(auditEvents.filter((event) => event.action === "delete" && event.jobId === job.id)).toHaveLength(1);
    expect(auditEvents[0]?.deletionId).toBe(auditEvents[1]?.deletionId);

    const repeated = await deleteRequest();
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toMatchObject({ data: { deleted: true, jobId: job.id } });
    expect(fs.readFileSync(auditPath, "utf8").trim().split("\n")).toHaveLength(2);
    const receiptDirectory = path.join(searchRoot, "job-deletion-receipts");
    const receiptFiles = fs.readdirSync(receiptDirectory).filter((name) => name.endsWith(".json"));
    expect(receiptFiles).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(receiptDirectory, receiptFiles[0]!), "utf8"))).toMatchObject({
      ownerUserId: owner.userId,
      jobId: job.id,
      state: "completed",
    });
  });

  test("serializes concurrent same-owner same-key DELETEs across OS processes", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-delete-concurrent-"));
    roots.push(root);
    const dataRoot = path.join(root, "data");
    const searchRoot = path.join(dataRoot, "strategy-search");
    const barrier = path.join(root, "barrier");
    fs.mkdirSync(barrier, { recursive: true });
    previous = {
      REXTORA_DATA_DIR: process.env.REXTORA_DATA_DIR,
      REXTORA_STRATEGY_SEARCH_DIR: process.env.REXTORA_STRATEGY_SEARCH_DIR,
      REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT,
    };
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
    process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
    invalidateJsonStoreCache();
    setStrategySearchApiStoreOptionsForTests({ rootDir: searchRoot });

    const owner = await createUser({
      username: `search_delete_concurrent_${process.pid}`,
      displayName: "Concurrent Search Delete Owner",
      role: "operator",
      password: "search-delete-concurrent-password-9f3a",
    });
    const token = createSession(owner.userId).token;
    const target = createSearchJob(config, { rootDir: searchRoot, ownerUserId: owner.userId });
    markSearchJobRunning(target.id, { rootDir: searchRoot });
    requestCancelSearchJob(target.id, { rootDir: searchRoot });
    markSearchJobCancelled(target.id, { rootDir: searchRoot });
    const unrelated = createSearchJob(config, { rootDir: searchRoot, ownerUserId: owner.userId });
    const idempotencyKey = `concurrent-delete:${target.id}`;
    const inputPath = path.join(root, "concurrent-delete-input.json");
    fs.writeFileSync(inputPath, JSON.stringify({ token, jobId: target.id, idempotencyKey, barrier }), { mode: 0o600 });

    const output: string[] = [];
    const children = ["first", "second"].map((workerId) => spawn(
      process.execPath,
      [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run", "tests/researchDeletionCrashBoundaryDiagnosis.test.ts", "--maxWorkers=1",
        "--no-file-parallelism", "-t", "child same-key authenticated API DELETE",
      ],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_DATA_DIR: dataRoot,
          REXTORA_STRATEGY_SEARCH_DIR: searchRoot,
          REXTORA_SEARCH_DELETE_CRASH_CHILD: "1",
          REXTORA_SEARCH_DELETE_CONCURRENT_CHILD: "1",
          REXTORA_SEARCH_DELETE_CONCURRENT_INPUT: inputPath,
          REXTORA_SEARCH_DELETE_CONCURRENT_WORKER: workerId,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    ));
    for (const child of children) {
      child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
      child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
    }

    const waitFor = async (fileName: string) => {
      const file = path.join(barrier, fileName);
      const deadline = Date.now() + 30_000;
      while (!fs.existsSync(file)) {
        if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${fileName}. ${output.join("")}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };
    try {
      await Promise.all([waitFor("first.ready"), waitFor("second.ready")]);
      fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");
      const exitCodes = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      })));
      expect(exitCodes, output.join("")).toEqual([0, 0]);
      const results = ["first", "second"].map((workerId) =>
        JSON.parse(fs.readFileSync(path.join(barrier, `${workerId}.result`), "utf8")) as {
          status: number;
          body: { ok?: boolean; data?: { deleted?: boolean; jobId?: string } };
        }
      );
      expect(results).toEqual(["first", "second"].map(() => ({
        status: 200,
        body: { ok: true, data: { deleted: true, jobId: target.id }, meta: expect.any(Object) },
      })));
      expect(getSearchJob(target.id, { rootDir: searchRoot })).toBeNull();
      expect(getSearchJob(unrelated.id, { rootDir: searchRoot })).not.toBeNull();

      const auditPath = path.join(searchRoot, "deletion-audit.jsonl");
      const events = fs.readFileSync(auditPath, "utf8").trim().split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((event) => event.jobId === target.id);
      expect(events.filter((event) => event.action === "delete_started")).toHaveLength(1);
      expect(events.filter((event) => event.action === "delete")).toHaveLength(1);
      expect(new Set(events.map((event) => event.deletionId)).size).toBe(1);

      const receiptDirectory = path.join(searchRoot, "job-deletion-receipts");
      const receipts = fs.readdirSync(receiptDirectory)
        .filter((name) => name.endsWith(".json"))
        .map((name) => JSON.parse(fs.readFileSync(path.join(receiptDirectory, name), "utf8")) as {
          jobId: string;
          ownerUserId: string;
          state: string;
          deletionId: string;
          manifest: { paths: string[] };
        })
        .filter((receipt) => receipt.jobId === target.id);
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({ ownerUserId: owner.userId, state: "completed" });
      expect(receipts[0]!.deletionId).toBe(events[0]!.deletionId);
      expect(receipts[0]!.manifest.paths.every((file) => !fs.existsSync(file))).toBe(true);
    } finally {
      fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");
      for (const child of children) {
        if (child.exitCode === null) child.kill();
      }
    }
  }, 45_000);
}
