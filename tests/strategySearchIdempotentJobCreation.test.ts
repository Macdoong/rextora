import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureSearchJob, getSearchJob, listSearchJobs } from "../src/lib/rextora/strategySearch/jobStore";
import type { StrategySearchConfig } from "../src/lib/rextora/strategySearch/types";

const roots: string[] = [];
const JOB_ID = "search_11111111-1111-4111-8111-111111111111";
const OWNER = "walk-forward-idempotency-owner";

function config(seed = 3): StrategySearchConfig {
  return {
    searchVersion: "1",
    strategyTemplateId: "walk-forward-idempotency-fixture",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    dataVersion: "fixture-v1",
    seed,
    generatorType: "random",
    maxIterations: 1,
    parameterRanges: [],
    evaluationWindows: [{
      id: "fold-training",
      label: "fold training",
      fromOpenTime: Date.UTC(2026, 0, 1),
      toOpenTime: Date.UTC(2026, 0, 2),
      requiredForPass: true,
    }],
    passCriteria: {
      minTradeCount: 1,
      maxMdd: -1,
      minTotalReturn: -1,
      requireAllWindowsPass: true,
    },
    costStress: { enabled: false, multipliers: [] },
    jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
  };
}

function tempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-idempotent-job-"));
  roots.push(root);
  return root;
}

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("deterministic Strategy Search job creation", () => {
  it("replays the same owner/config without creating a duplicate", () => {
    const rootDir = tempRoot();
    const first = ensureSearchJob(JOB_ID, config(), { rootDir, ownerUserId: OWNER });
    const replay = ensureSearchJob(JOB_ID, config(), { rootDir, ownerUserId: OWNER });

    expect(replay).toEqual(first);
    expect(getSearchJob(JOB_ID, { rootDir })).toEqual(first);
    expect(listSearchJobs({ rootDir })).toHaveLength(1);
    const index = JSON.parse(fs.readFileSync(path.join(rootDir, "index.json"), "utf8")) as {
      jobs: Array<{ id: string }>;
    };
    expect(index.jobs.map((row) => row.id)).toEqual([JOB_ID]);
  });

  it("fails closed when a deterministic identity is replayed with another owner or config", () => {
    const rootDir = tempRoot();
    const original = ensureSearchJob(JOB_ID, config(), { rootDir, ownerUserId: OWNER });

    expect(() => ensureSearchJob(JOB_ID, config(), { rootDir, ownerUserId: "other-owner" }))
      .toThrow(expect.objectContaining({ code: "IDEMPOTENCY_CONFLICT" }));
    expect(() => ensureSearchJob(JOB_ID, config(9), { rootDir, ownerUserId: OWNER }))
      .toThrow(expect.objectContaining({ code: "IDEMPOTENCY_CONFLICT" }));
    expect(getSearchJob(JOB_ID, { rootDir })).toEqual(original);
    expect(listSearchJobs({ rootDir })).toHaveLength(1);
  });

  it("recovers an index lock held by a process that no longer exists", () => {
    const rootDir = tempRoot();
    const lock = path.join(rootDir, "index.json.lock");
    fs.mkdirSync(rootDir, { recursive: true });
    fs.writeFileSync(lock, JSON.stringify({ pid: 2_147_483_647, token: "dead-writer-fixture" }));

    const created = ensureSearchJob(JOB_ID, config(), { rootDir, ownerUserId: OWNER });

    expect(getSearchJob(JOB_ID, { rootDir })).toEqual(created);
    expect(fs.existsSync(lock)).toBe(false);
    expect(fs.existsSync(`${lock}.recovery`)).toBe(false);
  });
});
