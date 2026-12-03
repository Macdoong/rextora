import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createSearchJob,
  getSearchJob,
  type StrategySearchConfig,
} from "../src/lib/rextora/strategySearch";

const childMode = process.env.REXTORA_SEARCH_TELEMETRY_CHILD === "1";
const roots: string[] = [];

function config(): StrategySearchConfig {
  return {
    searchVersion: "1",
    strategyTemplateId: "template_search_base",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    dataVersion: "binance-v1",
    seed: 42,
    generatorType: "random",
    maxIterations: 1,
    parameterRanges: [
      { key: "ema_fast", min: 10, max: 40, step: 1, valueType: "integer" },
    ],
    evaluationWindows: [{
      id: "w1",
      label: "recent",
      fromOpenTime: 1_700_000_000_000,
      toOpenTime: 1_700_100_000_000,
    }],
    passCriteria: { minTradeCount: 1, requireAllWindowsPass: true },
    costStress: { enabled: false, multipliers: [1] },
    jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("cross-process Search activity append", () => {
  if (childMode) {
    it("child appender", async () => {
      const root = process.env.REXTORA_SEARCH_TELEMETRY_ROOT;
      const barrier = process.env.REXTORA_SEARCH_TELEMETRY_BARRIER;
      const jobId = process.env.REXTORA_SEARCH_TELEMETRY_JOB_ID;
      const worker = Number(process.env.REXTORA_SEARCH_TELEMETRY_WORKER);
      if (!root || !barrier || !jobId || !Number.isInteger(worker)) {
        throw new Error("Search telemetry worker fixture is incomplete.");
      }
      fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
      const deadline = Date.now() + 15_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("Search telemetry barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      const { appendPersistedSearchActivityEvents } = await import(
        "../src/lib/rextora/strategySearch/activityTelemetryStore"
      );
      appendPersistedSearchActivityEvents(jobId, [{
        type: "candidate_evaluated",
        at: new Date(1_700_000_000_000 + worker * 1_000).toISOString(),
        evaluatedCount: worker + 1,
      }], { rootDir: root });
    });
  } else {
    it("retains all distinct events written concurrently by separate processes", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-telemetry-race-"));
      roots.push(root);
      const storeRoot = path.join(root, "search");
      const barrier = path.join(root, "barrier");
      fs.mkdirSync(storeRoot, { recursive: true });
      fs.mkdirSync(barrier, { recursive: true });
      const job = createSearchJob(config(), { rootDir: storeRoot });
      const workerCount = 12;
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const children = Array.from({ length: workerCount }, (_, worker) => spawn(
        process.execPath,
        [vitestBin, "run", "tests/strategySearchTelemetryConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child appender"],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            NODE_ENV: "test",
            VITEST: "true",
            REXTORA_DATA_DIR: path.join(root, `worker-data-${worker}`),
            REXTORA_STRATEGY_SEARCH_DIR: storeRoot,
            REXTORA_SEARCH_TELEMETRY_CHILD: "1",
            REXTORA_SEARCH_TELEMETRY_ROOT: storeRoot,
            REXTORA_SEARCH_TELEMETRY_BARRIER: barrier,
            REXTORA_SEARCH_TELEMETRY_JOB_ID: job.id,
            REXTORA_SEARCH_TELEMETRY_WORKER: String(worker),
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      ));
      const output: string[] = [];
      for (const child of children) {
        child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
      }
      const readyDeadline = Date.now() + 45_000;
      while (fs.readdirSync(barrier).filter((name) => name.endsWith(".ready")).length < workerCount) {
        if (Date.now() >= readyDeadline) {
          for (const child of children) child.kill();
          throw new Error(`Search telemetry writers did not reach the barrier. ${output.join("")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");
      const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      })));
      expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));

      const events = getSearchJob(job.id, { rootDir: storeRoot })?.checkpoint.recentActivityEvents ?? [];
      expect(events).toHaveLength(workerCount);
      expect(events.filter((event) => event.type === "candidate_evaluated").map((event) =>
        event.type === "candidate_evaluated" ? event.evaluatedCount : null,
      ).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual(
        Array.from({ length: workerCount }, (_, index) => index + 1),
      );
    }, 90_000);
  }
});
