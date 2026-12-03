import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { StrategySearchPersistenceError } from "../src/lib/rextora/strategySearch/jobStore";
import { getJobExecutionProfile } from "../src/lib/rextora/strategySearch/jobExecutionProfile";

const roots: string[] = [];
const jobId = "search_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function isolatedStore() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-profile-corruption-"));
  roots.push(rootDir);
  fs.mkdirSync(path.join(rootDir, "jobs"), { recursive: true });
  return { rootDir, profilePath: path.join(rootDir, "jobs", `${jobId}.execution.json`) };
}

function validProfile() {
  return {
    version: 1,
    balance: 10_000,
    baseCostConfig: {
      feeRate: 0,
      slippageRate: 0,
      fundingRate: 0,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0,
    },
    passPolicy: { thresholds: { minTradeCount: 1 } },
    scoreWeights: {
      returnWeight: 1,
      mddWeight: 0.5,
      profitFactorWeight: 0.25,
      winRateWeight: 0.25,
      tradeAdequacyWeight: 0.25,
      negativeMonthWeight: 0.1,
      consistencyWeight: 0.1,
    },
    costStressScenarios: [],
    jitterConfig: {
      enabled: false,
      sampleCount: 1,
      mutationScale: 0.1,
      seed: 1,
      minimumPassRate: 0.5,
      maximumScoreDropRatio: 0.35,
      parameterRanges: [],
    },
    dataRef: { availableFrom: 0, availableTo: 1, source: "preloaded" },
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("persisted Search execution profile corruption boundary", () => {
  it.each([
    ["missing provenance", (profile: ReturnType<typeof validProfile>) => { delete (profile as { dataRef?: unknown }).dataRef; }],
    ["invalid provenance range", (profile: ReturnType<typeof validProfile>) => { profile.dataRef.availableTo = Number.NaN; }],
    ["malformed cost settings", (profile: ReturnType<typeof validProfile>) => { (profile.baseCostConfig as { feeRate: unknown }).feeRate = "unknown"; }],
    ["malformed robustness settings", (profile: ReturnType<typeof validProfile>) => { (profile.jitterConfig as { parameterRanges?: unknown }).parameterRanges = null; }],
  ])("rejects %s as corrupted instead of returning an unsafe typed profile", (_case, corrupt) => {
    const { rootDir, profilePath } = isolatedStore();
    const profile = validProfile();
    corrupt(profile);
    fs.writeFileSync(profilePath, JSON.stringify(profile));

    try {
      getJobExecutionProfile(jobId, { rootDir });
      throw new Error("corrupt profile unexpectedly loaded");
    } catch (error) {
      expect(error).toBeInstanceOf(StrategySearchPersistenceError);
      expect(error).toMatchObject({ code: "CORRUPTED", targetPath: profilePath });
    }
  });
});
