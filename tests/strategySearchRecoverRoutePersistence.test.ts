import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { POST as recoverPost } from "../app/api/rextora/strategy-search/recover/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import {
  createSearchJob,
  getSearchJob,
  listSearchJobs,
  markSearchJobRunning,
  type StrategySearchStoreOptions,
} from "../src/lib/rextora/strategySearch/jobStore";
import { acquireJobExecutionOwnership } from "../src/lib/rextora/strategySearch/jobExecutionOwnership";
import { listRecoveryAudits } from "../src/lib/rextora/strategySearch/recoveryAudit";
import type { StrategySearchConfig } from "../src/lib/rextora/strategySearch/types";

const envKeys = [
  "REXTORA_DATA_DIR",
  "REXTORA_STRATEGY_SEARCH_DIR",
  "REXTORA_ORPHAN_AUTO_RESUME_LIMIT",
] as const;
const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
const roots: string[] = [];

afterEach(() => {
  for (const key of envKeys) {
    const previous = previousEnv[key];
    if (previous == null) delete process.env[key];
    else process.env[key] = previous;
  }
  invalidateJsonStoreCache();
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

function sampleConfig(): StrategySearchConfig {
  return {
    searchVersion: "1",
    strategyTemplateId: "template_search_base",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    dataVersion: "isolated-route-recovery-v1",
    seed: 31,
    generatorType: "random",
    maxIterations: 4,
    parameterRanges: [{ key: "ema_fast", min: 10, max: 20, step: 1 }],
    evaluationWindows: [{
      id: "fixture",
      label: "fixture",
      fromOpenTime: 1_700_000_000_000,
      toOpenTime: 1_700_100_000_000,
    }],
    passCriteria: { minTradeCount: 1, requireAllWindowsPass: true },
    costStress: { enabled: false, multipliers: [] },
    jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
  };
}

function hashTree(root: string): string {
  const files: string[] = [];
  const visit = (directory: string) => {
    for (const name of fs.readdirSync(directory).sort()) {
      const file = path.join(directory, name);
      if (fs.statSync(file).isDirectory()) visit(file);
      else files.push(`${path.relative(root, file)}:${fs.readFileSync(file).toString("hex")}`);
    }
  };
  if (fs.existsSync(root)) visit(root);
  return files.join("\n");
}

test("admin recovery POST persists the exact stale job; operator POST is read-only denied", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-recover-route-"));
  roots.push(dataRoot);
  const searchRoot = path.join(dataRoot, "strategy-search");
  process.env.REXTORA_DATA_DIR = dataRoot;
  process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
  process.env.REXTORA_ORPHAN_AUTO_RESUME_LIMIT = "0";
  invalidateJsonStoreCache();
  const store: StrategySearchStoreOptions = { rootDir: searchRoot };

  const admin = await createUser({
    username: "recover_route_admin",
    displayName: "Isolated recovery admin",
    role: "admin",
    password: "isolated-recovery-pass-8x4q",
  });
  const operator = await createUser({
    username: "recover_route_operator",
    displayName: "Isolated recovery operator",
    role: "operator",
    password: "isolated-recovery-pass-8x4q",
  });
  const adminToken = createSession(admin.userId).token;
  const operatorToken = createSession(operator.userId).token;
  const adminRequest = () => new Request("http://localhost/api/rextora/strategy-search/recover", {
    method: "POST",
    headers: { Cookie: `${AUTH_SESSION_COOKIE}=${adminToken}`, Origin: "http://localhost" },
  });
  const operatorRequest = () => new Request("http://localhost/api/rextora/strategy-search/recover", {
    method: "POST",
    headers: { Cookie: `${AUTH_SESSION_COOKIE}=${operatorToken}`, Origin: "http://localhost" },
  });

  const stale = createSearchJob(sampleConfig(), store);
  const unrelated = createSearchJob({ ...sampleConfig(), seed: 32 }, store);
  markSearchJobRunning(stale.id, store);
  acquireJobExecutionOwnership(stale.id, "isolated-dead-worker", store);
  const ownerFile = path.join(searchRoot, "owners", `${stale.id}.owner.json`);
  const owner = JSON.parse(fs.readFileSync(ownerFile, "utf8")) as { heartbeatAt: string };
  fs.writeFileSync(ownerFile, JSON.stringify({ ...owner, heartbeatAt: new Date(Date.now() - 120_000).toISOString() }));
  const unrelatedBefore = getSearchJob(unrelated.id, store);
  expect(getSearchJob(stale.id, store)?.status).toBe("running");

  const beforeDeniedRequest = hashTree(searchRoot);
  const denied = await recoverPost(operatorRequest());
  expect(denied.status).toBe(403);
  expect(hashTree(searchRoot)).toBe(beforeDeniedRequest);

  const response = await recoverPost(adminRequest());
  expect(response.status).toBe(200);
  const body = await response.json() as {
    data?: { interrupted?: string[]; resumed?: string[]; errors?: unknown[]; audits?: Array<{
      jobId: string; previousState: string | null; recoveredState: string | null; reason: string;
    }> };
  };
  expect(body.data?.interrupted).toContain(stale.id);
  expect(body.data?.resumed).not.toContain(stale.id);
  expect(body.data?.errors).toEqual([]);
  expect(body.data?.audits).toContainEqual(expect.objectContaining({
    jobId: stale.id,
    previousState: "running",
    recoveredState: "interrupted",
    reason: "process_loss_interrupted",
  }));

  invalidateJsonStoreCache();
  expect(getSearchJob(stale.id, store)).toMatchObject({ id: stale.id, ownerUserId: stale.ownerUserId, status: "interrupted" });
  expect(getSearchJob(unrelated.id, store)).toEqual(unrelatedBefore);
  expect(listSearchJobs(store).map((job) => job.id)).toEqual(expect.arrayContaining([stale.id, unrelated.id]));
  expect(listRecoveryAudits(store)).toContainEqual(expect.objectContaining({
    jobId: stale.id,
    previousState: "running",
    recoveredState: "interrupted",
    reason: "process_loss_interrupted",
  }));
});
