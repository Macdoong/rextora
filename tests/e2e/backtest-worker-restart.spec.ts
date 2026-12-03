import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { expect, test } from "@playwright/test";
import { defaultDefinition } from "../../src/lib/rextora/strategy/definition/validator";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

async function reserveLocalPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Unable to reserve a local worker port");
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return address.port;
}

async function waitForWorkerReady(child: ChildProcess, url: string, output: () => string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Backtest worker exited before readiness: ${output()}`);
    }
    try {
      const response = await fetch(`${url}/dashboard`, { redirect: "manual" });
      if (response.status < 500) return;
    } catch {
      // The Next process may still be binding its loopback port.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for the dedicated Backtest worker: ${output()}`);
}

async function stopWorker(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([
    once(child, "exit").then(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, 10_000)),
  ]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await once(child, "exit");
  }
}

test("dedicated Backtest worker resumes an interrupted persisted HTTP job after restart", async ({ page }) => {
  test.skip(
    process.env.REXTORA_BACKTEST_EXECUTION_MODE !== "external_worker",
    "Run with REXTORA_BACKTEST_EXECUTION_MODE=external_worker to verify a dedicated worker restart",
  );
  test.setTimeout(240_000);

  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.join(process.cwd(), "data", "rextora"));
  const origin = "http://127.0.0.1:3100";

  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const ownerUserId = ((await login.json()) as { data?: { user?: { userId?: string } } }).data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const name = "[E2E] dedicated worker restart fixture";
  const definition = defaultDefinition({ strategyId: "pending", strategyName: name, timeframe: "15m" });
  const created = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name, strategyType: "condition_builder", timeframe: "15m", definition },
    headers: { Origin: origin },
  });
  expect(created.ok()).toBe(true);
  const strategy = (await created.json() as { data?: { id?: string; strategyHash?: string } }).data;
  expect(strategy?.id).toBeTruthy();

  const intervalMs = 15 * 60_000;
  const toOpenTime = Math.floor((Date.now() - 2 * 86_400_000) / intervalMs) * intervalMs;
  const fromOpenTime = Math.floor((Date.now() - 5 * 86_400_000) / intervalMs) * intervalMs;
  const queuedResponse = await page.request.post(`${origin}/api/rextora/backtest/run`, {
    data: {
      strategyId: strategy!.id,
      strategyHash: strategy!.strategyHash,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime,
      toOpenTime,
      save: true,
      asyncJob: true,
      idempotencyKey: `worker-restart-e2e-${crypto.randomUUID()}`,
    },
    headers: { Origin: origin },
  });
  expect(queuedResponse.status()).toBe(202);
  const job = (await queuedResponse.json() as { data: { id: string; status: string } }).data;
  expect(job.status).toBe("queued");

  // Model the durable state left by an abrupt worker process loss. This exact
  // mutation is confined to Playwright's owned disposable E2E store.
  const jobFile = path.join(dataRoot, "backtests", "execution-jobs", `${job.id}.json`);
  const persisted = JSON.parse(fs.readFileSync(jobFile, "utf8")) as Record<string, unknown>;
  const deadPid = 2_000_000_000;
  try {
    process.kill(deadPid, 0);
    throw new Error("Refusing to use the selected simulated worker PID because it is alive");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
  fs.writeFileSync(jobFile, JSON.stringify({
    ...persisted,
    status: "running",
    attemptCount: 1,
    startedAt: new Date().toISOString(),
    workerPid: deadPid,
    workerHostId: os.hostname(),
    updatedAt: new Date().toISOString(),
  }, null, 2));

  const workerPort = await reserveLocalPort();
  const workerOutput: string[] = [];
  let worker: ChildProcess | null = null;
  try {
    worker = spawn(process.execPath, [path.join(process.cwd(), "scripts/start-backtest-worker.mjs")], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        REXTORA_DATA_DIR: dataRoot,
        REXTORA_BACKTEST_EXECUTION_MODE: "external_worker",
        REXTORA_BACKTEST_WORKER_PORT: String(workerPort),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    worker.stdout?.on("data", (chunk: Buffer) => workerOutput.push(chunk.toString()));
    worker.stderr?.on("data", (chunk: Buffer) => workerOutput.push(chunk.toString()));
    const workerUrl = `http://127.0.0.1:${workerPort}`;
    await waitForWorkerReady(worker, workerUrl, () => workerOutput.join(""));

    await expect.poll(async () => {
      const response = await page.request.get(`${origin}/api/rextora/backtest/run?jobId=${encodeURIComponent(job.id)}`);
      if (!response.ok()) return `HTTP_${response.status()}`;
      const body = (await response.json()) as { data?: { status?: string; attemptCount?: number } };
      return `${body.data?.status ?? "missing"}:${body.data?.attemptCount ?? "missing"}`;
    }, { timeout: 150_000, intervals: [500, 1_000, 2_000] }).toBe("completed:2");

    const finalResponse = await page.request.get(`${origin}/api/rextora/backtest/run?jobId=${encodeURIComponent(job.id)}`);
    expect(finalResponse.ok()).toBe(true);
    const finalJob = (await finalResponse.json() as { data: { status: string; savedRunId: string | null; attemptCount: number } }).data;
    expect(finalJob).toMatchObject({ status: "completed", attemptCount: 2 });
    expect(finalJob.savedRunId).toBeTruthy();

    const resultResponse = await page.request.get(`${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(finalJob.savedRunId!)}`);
    expect(resultResponse.ok()).toBe(true);
    const result = (await resultResponse.json() as { data?: { ownerUserId?: string; strategyId?: string; status?: string; hasChartEvidence?: boolean } }).data;
    expect(result).toMatchObject({ ownerUserId, strategyId: strategy!.id, status: "completed", hasChartEvidence: true });
  } finally {
    if (worker) await stopWorker(worker);
  }
});
