import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { StrategySearchPersistenceError } from "../src/lib/rextora/strategySearch/jobStore";
import {
  createEmptySearchPlan,
  getSearchPlan,
  saveSearchPlan,
  STRATEGY_SEARCH_PLAN_VERSION,
} from "../src/lib/rextora/strategySearch/searchPlan";
import { createStrategySearchJobId } from "../src/lib/rextora/strategySearch/searchId";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

test("does not overwrite an unsupported future Search plan schema", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-plan-schema-"));
  roots.push(rootDir);
  const options = { rootDir };
  const jobId = createStrategySearchJobId();
  const plan = createEmptySearchPlan({
    searchName: "future schema preservation fixture",
    depthProfile: "fast",
    qualificationProfile: "balanced",
    qualifiedTarget: 1,
    candidateBudget: 1,
    stageBatchSize: 1,
    maxRuntimeMs: null,
    spaces: [{ id: "ema_core", labelKo: "EMA" }],
  });
  saveSearchPlan(jobId, plan, options);

  const planFile = path.join(rootDir, "jobs", `${jobId}.plan.json`);
  const current = JSON.parse(fs.readFileSync(planFile, "utf8")) as Record<string, unknown>;
  const futureBytes = JSON.stringify({
    ...current,
    version: STRATEGY_SEARCH_PLAN_VERSION + 1,
    futurePlanMetadata: { retained: true },
  }, null, 2);
  fs.writeFileSync(planFile, futureBytes, "utf8");

  expect(() => saveSearchPlan(jobId, plan, options)).toThrowError(
    expect.objectContaining({
      code: "CORRUPTED",
      name: "StrategySearchPersistenceError",
    }),
  );
  expect(fs.readFileSync(planFile, "utf8")).toBe(futureBytes);
});

test("future and unreadable Search plan schemas remain byte-preserved on read", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-plan-read-schema-"));
  roots.push(rootDir);
  const options = { rootDir };
  const futureJobId = createStrategySearchJobId();
  const unreadableJobId = createStrategySearchJobId();
  const jobsDir = path.join(rootDir, "jobs");
  fs.mkdirSync(jobsDir, { recursive: true });
  const futurePath = path.join(jobsDir, `${futureJobId}.plan.json`);
  const unreadablePath = path.join(jobsDir, `${unreadableJobId}.plan.json`);
  const futureBytes = JSON.stringify({
    version: STRATEGY_SEARCH_PLAN_VERSION + 1,
    futurePlanMetadata: { retained: true },
  });
  const unreadableBytes = "{not valid json";
  fs.writeFileSync(futurePath, futureBytes, "utf8");
  fs.writeFileSync(unreadablePath, unreadableBytes, "utf8");

  expect(getSearchPlan(futureJobId, options)).toBeNull();
  expect(getSearchPlan(unreadableJobId, options)).toBeNull();
  expect(fs.readFileSync(futurePath, "utf8")).toBe(futureBytes);
  expect(fs.readFileSync(unreadablePath, "utf8")).toBe(unreadableBytes);
});
