import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { POST as rawTrialsPost } from "../app/api/rextora/strategy-search/[jobId]/raw-trials/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { DEFAULT_RAW_TRIAL_RETENTION, getRawTrialRetentionPolicy } from "../src/lib/rextora/strategySearch/rawTrialRetention";
import { createSearchJob, type StrategySearchStoreOptions } from "../src/lib/rextora/strategySearch/jobStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import type { StrategySearchConfig } from "../src/lib/rextora/strategySearch/types";

const envKeys = ["REXTORA_DATA_DIR", "REXTORA_STRATEGY_SEARCH_DIR"] as const;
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
    dataVersion: "isolated-retention-route-v1",
    seed: 17,
    generatorType: "random",
    maxIterations: 1,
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

test("global raw-trial retention policy is not writable through an operator-owned job", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-raw-retention-scope-"));
  roots.push(dataRoot);
  const searchRoot = path.join(dataRoot, "strategy-search");
  process.env.REXTORA_DATA_DIR = dataRoot;
  process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
  invalidateJsonStoreCache();
  const store: StrategySearchStoreOptions = { rootDir: searchRoot };

  const operator = await createUser({
    username: "retention_scope_operator",
    displayName: "Isolated retention operator",
    role: "operator",
    password: "isolated-retention-pass-8x4q",
  });
  const admin = await createUser({
    username: "retention_scope_admin",
    displayName: "Isolated retention admin",
    role: "admin",
    password: "isolated-retention-pass-8x4q",
  });
  const operatorToken = createSession(operator.userId).token;
  const adminToken = createSession(admin.userId).token;
  const operatorJob = createSearchJob(sampleConfig(), { ...store, ownerUserId: operator.userId });
  const adminJob = createSearchJob({ ...sampleConfig(), seed: 18 }, { ...store, ownerUserId: admin.userId });
  const request = (jobId: string, token: string) => new Request(
    `http://localhost/api/rextora/strategy-search/${encodeURIComponent(jobId)}/raw-trials`,
    {
      method: "POST",
      headers: {
        Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        Origin: "http://localhost",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "setPolicy", policy: "keep_7_days" }),
    },
  );

  expect(getRawTrialRetentionPolicy()).toBe(DEFAULT_RAW_TRIAL_RETENTION);
  const operatorResponse = await rawTrialsPost(request(operatorJob.id, operatorToken), {
    params: Promise.resolve({ jobId: operatorJob.id }),
  });
  expect(operatorResponse.status).toBe(403);
  expect(getRawTrialRetentionPolicy()).toBe(DEFAULT_RAW_TRIAL_RETENTION);

  const adminResponse = await rawTrialsPost(request(adminJob.id, adminToken), {
    params: Promise.resolve({ jobId: adminJob.id }),
  });
  expect(adminResponse.status).toBe(200);
  expect(getRawTrialRetentionPolicy()).toBe("keep_7_days");
});
