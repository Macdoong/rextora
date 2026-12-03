import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const childMode = process.env.REXTORA_PROCESS_LOSS_CHILD_MODE;
const root = process.env.REXTORA_PROCESS_LOSS_ROOT;
const resultPath = process.env.REXTORA_PROCESS_LOSS_RESULT;
const roots: string[] = [];

const config = {
  searchVersion: "1",
  strategyTemplateId: "process-loss-restart-fixture",
  symbols: ["BTCUSDT"],
  timeframe: "15m",
  dataVersion: "isolated-fixture-v1",
  seed: 7,
  generatorType: "random",
  maxIterations: 100,
  parameterRanges: [],
  evaluationWindows: [{
    id: "full",
    label: "full",
    fromOpenTime: 0,
    toOpenTime: 1,
    requiredForPass: true,
  }],
  passCriteria: {
    minTradeCount: 1,
    maxMdd: -1,
    minTotalReturn: -1,
    requireAllWindowsPass: false,
  },
  costStress: { enabled: false, multipliers: [] },
  jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
};

async function runChild(mode: "writer" | "reader", rootDir: string, outputPath: string) {
  const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
  const child = spawn(
    process.execPath,
    [
      vitestBin,
      "run",
      "tests/StrategySearchProcessLossRestart.test.ts",
      "--maxWorkers=1",
      "--no-file-parallelism",
      "-t",
      mode,
    ],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "test",
        VITEST: "true",
        REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
        REXTORA_PROCESS_LOSS_CHILD_MODE: mode,
        REXTORA_PROCESS_LOSS_ROOT: rootDir,
        REXTORA_PROCESS_LOSS_RESULT: outputPath,
        REXTORA_ORPHAN_AUTO_RESUME_LIMIT: "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const output: string[] = [];
  child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
  const exitCode = await new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code ?? -1));
  });
  expect(exitCode, output.join("")).toBe(0);
}

afterEach(() => {
  while (roots.length) {
    const disposableRoot = roots.pop();
    if (disposableRoot) fs.rmSync(disposableRoot, { recursive: true, force: true });
  }
});

describe("Strategy Search process-loss persistence across OS processes", () => {
  if (childMode === "writer") {
    it("writer persists a running job, checkpoint, plan, and execution lease before exit", async () => {
      if (!root || !resultPath) throw new Error("Process-loss writer fixture is missing.");
      const store = { rootDir: root };
      const now = Date.now();
      const staleBoundary = now - 120_000;
      const { createSearchJob, getSearchJob, markSearchJobRunning, updateSearchCheckpoint } =
        await import("../src/lib/rextora/strategySearch/jobStore");
      const { saveJobExecutionProfile } =
        await import("../src/lib/rextora/strategySearch/jobExecutionProfile");
      const { acquireJobExecutionOwnership } =
        await import("../src/lib/rextora/strategySearch/jobExecutionOwnership");
      const { createInitialRunnerPayload, buildPersistedCheckpoint } =
        await import("../src/lib/rextora/strategySearch/jobCheckpoint");
      const { createEmptySearchPlan, saveSearchPlan } =
        await import("../src/lib/rextora/strategySearch/searchPlan");

      const job = createSearchJob(config as never, store);
      saveJobExecutionProfile(job.id, {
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
          mutationScale: 0.2,
          seed: 1,
          minimumPassRate: 0,
          maximumScoreDropRatio: 1,
          parameterRanges: [],
        },
        dataRef: { availableFrom: 0, availableTo: 1, source: "preloaded" },
      }, store);
      markSearchJobRunning(job.id, store);
      saveSearchPlan(job.id, {
        ...createEmptySearchPlan({
          searchName: "isolated process-loss restart",
          depthProfile: "fast",
          qualificationProfile: "balanced",
          qualifiedTarget: 1,
          candidateBudget: 100,
          stageBatchSize: 10,
          maxRuntimeMs: 3 * 60 * 60 * 1_000,
          spaces: [{ id: "ema_core", labelKo: "EMA" }],
        }),
        campaignStartedAtMs: now - 45 * 60 * 1_000,
        elapsedMs: 0,
        expectedCompletionAtMs: now + 2 * 60 * 60 * 1_000,
      }, store);
      const payload = createInitialRunnerPayload({
        prng: { algorithm: "mulberry32", seed: 7, state: 123 },
        jobStatus: "running",
      });
      const checkpoint = buildPersistedCheckpoint({
        completedIterations: 12,
        nextIteration: 12,
        payload: { ...payload, seenHashes: Array.from({ length: 12 }, (_, i) => `hash_${i}`) },
        bestCandidate: null,
        bestPassedCandidate: null,
        updatedAt: new Date(staleBoundary).toISOString(),
      });
      updateSearchCheckpoint(job.id, checkpoint, store);
      acquireJobExecutionOwnership(job.id, `writer-${process.pid}`, store);

      // Model elapsed downtime without sleeping past the 90-second lease TTL.
      // The lease remains a real persisted child-process lease; only its
      // heartbeat timestamp is aged to the verified stale boundary.
      const ownerPath = path.join(root, "owners", `${job.id}.owner.json`);
      const owner = JSON.parse(fs.readFileSync(ownerPath, "utf8")) as {
        heartbeatAt: string;
        pid: number;
      };
      fs.writeFileSync(ownerPath, JSON.stringify({
        ...owner,
        heartbeatAt: new Date(staleBoundary).toISOString(),
      }));
      if (getSearchJob(job.id, store)?.status !== "running") {
        throw new Error("writer did not persist a running Search job");
      }
      fs.writeFileSync(resultPath, JSON.stringify({ jobId: job.id, writerPid: process.pid }));
    });
  } else if (childMode === "reader") {
    it("fresh reader recovers the dead writer as interrupted without auto-resuming", async () => {
      if (!root || !resultPath) throw new Error("Process-loss reader fixture is missing.");
      const { jobId, writerPid } = JSON.parse(fs.readFileSync(resultPath, "utf8")) as {
        jobId: string;
        writerPid: number;
      };
      const store = { rootDir: root };
      const { recoverOrphanSearchJobs } =
        await import("../src/lib/rextora/strategySearch/orphanJobRecovery");
      const { getSearchJob } =
        await import("../src/lib/rextora/strategySearch/jobStore");
      const { getSearchPlan, activeElapsedMs } =
        await import("../src/lib/rextora/strategySearch/searchPlan");
      const { getJobExecutionOwnership } =
        await import("../src/lib/rextora/strategySearch/jobExecutionOwnership");
      const { listRecoveryAudits } =
        await import("../src/lib/rextora/strategySearch/recoveryAudit");

      let recovered: ReturnType<typeof recoverOrphanSearchJobs> | null = null;
      for (let attempt = 0; attempt < 8; attempt += 1) {
        recovered = recoverOrphanSearchJobs(store, { allowAutoResume: false });
        if (recovered.interrupted.includes(jobId)) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      const job = getSearchJob(jobId, store);
      const plan = getSearchPlan(jobId, store);
      const audits = listRecoveryAudits(store);
      fs.writeFileSync(path.join(root, "reader-result.json"), JSON.stringify({
        writerPid,
        readerPid: process.pid,
        recovery: recovered,
        jobStatus: job?.status,
        checkpoint: job?.checkpoint,
        planInterruptedAtMs: plan?.interruptedAtMs ?? null,
        activeElapsedMs: plan ? activeElapsedMs(plan) : null,
        ownerPresent: getJobExecutionOwnership(jobId, store) !== null,
        recoveryAudit: audits.find((row) => row.jobId === jobId) ?? null,
      }));
    });
  } else {
    it("a fresh process recovers durable checkpoint and freezes execution after writer exit", async () => {
      const disposableRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-process-loss-"));
      roots.push(disposableRoot);
      const fixturePath = path.join(disposableRoot, "writer-fixture.json");
      await runChild("writer", disposableRoot, fixturePath);
      await runChild("reader", disposableRoot, fixturePath);

      const result = JSON.parse(fs.readFileSync(path.join(disposableRoot, "reader-result.json"), "utf8")) as {
        writerPid: number;
        readerPid: number;
        recovery: { interrupted: string[]; resumed: string[]; errors: unknown[] };
        jobStatus: string;
        checkpoint: { completedIterations: number; nextIteration: number };
        planInterruptedAtMs: number | null;
        activeElapsedMs: number | null;
        ownerPresent: boolean;
        recoveryAudit: { reason?: string; recoveredState?: string; autoResumed?: boolean } | null;
      };
      const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as { jobId: string };
      expect(result.writerPid).not.toBe(result.readerPid);
      expect(result.recovery.interrupted).toContain(fixture.jobId);
      expect(result.recovery.resumed).not.toContain(fixture.jobId);
      expect(result.recovery.errors).toEqual([]);
      expect(result.jobStatus).toBe("interrupted");
      expect(result.checkpoint).toMatchObject({ completedIterations: 12, nextIteration: 12 });
      expect(result.planInterruptedAtMs).not.toBeNull();
      expect(result.activeElapsedMs).toBeGreaterThan(40 * 60 * 1_000);
      expect(result.activeElapsedMs).toBeLessThan(50 * 60 * 1_000);
      expect(result.ownerPresent).toBe(false);
      expect(result.recoveryAudit).toMatchObject({
        reason: "process_loss_interrupted",
        recoveredState: "interrupted",
        autoResumed: false,
      });
    }, 30_000);
  }
});
