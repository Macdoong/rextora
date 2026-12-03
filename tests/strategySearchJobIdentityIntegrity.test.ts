import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as getJob } from "../app/api/rextora/strategy-search/[jobId]/route";
import { GET as getRawTrials } from "../app/api/rextora/strategy-search/[jobId]/raw-trials/route";
import { GET as getResultsSummary } from "../app/api/rextora/strategy-search/[jobId]/results-summary/route";
import { POST as postCancelJob } from "../app/api/rextora/strategy-search/[jobId]/cancel/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { createSearchJob, type StrategySearchStoreOptions } from "../src/lib/rextora/strategySearch/jobStore";
import { setStrategySearchApiStoreOptionsForTests } from "../src/lib/rextora/strategySearch/jobApiService";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";

describe("Strategy Search persisted job identity integrity", () => {
  let rootDir = "";
  let store: StrategySearchStoreOptions;
  let previousDataDir: string | undefined;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-identity-integrity-"));
    previousDataDir = process.env.REXTORA_DATA_DIR;
    process.env.REXTORA_DATA_DIR = rootDir;
    invalidateJsonStoreCache();
    store = { rootDir: path.join(rootDir, "strategy-search") };
    setStrategySearchApiStoreOptionsForTests(store);
  });

  afterEach(() => {
    setStrategySearchApiStoreOptionsForTests(null);
    if (previousDataDir === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousDataDir;
    invalidateJsonStoreCache();
    if (rootDir && fs.existsSync(rootDir)) fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it("does not authorize a foreign job through a mismatched persisted id in the requested job file", async () => {
    const ownerA = await createUser({
      username: "search_identity_owner_a",
      displayName: "Search identity owner A",
      role: "operator",
      password: "search-identity-owner-a-test-pass",
    });
    const ownerB = await createUser({
      username: "search_identity_owner_b",
      displayName: "Search identity owner B",
      role: "operator",
      password: "search-identity-owner-b-test-pass",
    });
    const sessionB = createSession(ownerB.userId);
    const config = {
      searchVersion: "1",
      strategyTemplateId: "identity-integrity-fixture",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      dataVersion: "isolated-fixture-v1",
      seed: 7,
      generatorType: "random" as const,
      maxIterations: 1,
      parameterRanges: [],
      evaluationWindows: [],
      passCriteria: { minTradeCount: 0 },
      costStress: { enabled: false, multipliers: [] },
      jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
    };
    const requestedJob = createSearchJob(config, { ...store, ownerUserId: ownerA.userId });
    const foreignJob = createSearchJob(config, { ...store, ownerUserId: ownerB.userId });
    const requestedPath = path.join(store.rootDir!, "jobs", `${requestedJob.id}.json`);
    const foreignPath = path.join(store.rootDir!, "jobs", `${foreignJob.id}.json`);
    fs.writeFileSync(requestedPath, fs.readFileSync(foreignPath, "utf8"), "utf8");

    const context = { params: Promise.resolve({ jobId: requestedJob.id }) };
    const cookie = `${AUTH_SESSION_COOKIE}=${sessionB.token}`;
    const responses = await Promise.all([
      getJob(new Request(
        `http://localhost/api/rextora/strategy-search/${requestedJob.id}`,
        { headers: { Cookie: cookie } },
      ), context),
      getRawTrials(new Request(
        `http://localhost/api/rextora/strategy-search/${requestedJob.id}/raw-trials`,
        { headers: { Cookie: cookie } },
      ), context),
      getResultsSummary(new Request(
        `http://localhost/api/rextora/strategy-search/${requestedJob.id}/results-summary`,
        { headers: { Cookie: cookie } },
      ), context),
      postCancelJob(new Request(
        `http://localhost/api/rextora/strategy-search/${requestedJob.id}/cancel`,
        { method: "POST", headers: { Cookie: cookie } },
      ), context),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(404);
      const body = await response.json();
      expect(body).toMatchObject({
        ok: false,
        data: null,
        code: "JOB_NOT_FOUND",
        error: "strategy-search job not found",
      });
      expect(JSON.stringify(body)).not.toContain(foreignJob.id);
      expect(JSON.stringify(body)).not.toContain(ownerB.userId);
    }
    expect(fs.readFileSync(requestedPath, "utf8")).toBe(fs.readFileSync(foreignPath, "utf8"));
  });
});
