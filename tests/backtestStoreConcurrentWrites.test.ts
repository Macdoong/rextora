import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import {
  deleteSavedBacktest,
  listSavedBacktests,
  saveBacktestResult,
} from "../src/lib/rextora/backtest/backtestStore";
import { resolveChartEvidence, saveChartEvidence } from "../src/lib/rextora/backtest/chartEvidenceStore";
import type { BacktestConfig, BacktestReport } from "../src/lib/rextora/backtest/backtestTypes";

const childMode = process.env.REXTORA_BACKTEST_STORE_CHILD === "1";

function fixture(worker: number) {
  const config: BacktestConfig = {
    strategyId: "custom_concurrent_fixture",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    fromOpenTime: Date.parse("2026-01-01T00:00:00.000Z"),
    toOpenTime: Date.parse("2026-02-01T00:00:00.000Z"),
    balance: 10_000,
    feeRate: 0.0004,
    slippageRate: 0.0002,
    fundingRate: 0,
    applyFunding: false,
    applySpread: false,
    spreadRate: 0,
    costStressMultipliers: [1],
    costGuardK: 3,
  };
  const report: BacktestReport = {
    strategyName: "Isolated concurrent persistence fixture",
    strategyHash: "isolated-hash",
    strategyId: config.strategyId,
    sourceStatus: "test",
    symbol: "BTCUSDT",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    fromDate: "2026-01-01",
    toDate: "2026-02-01",
    requestedFrom: null,
    requestedTo: null,
    actualFirstCandleTime: null,
    actualLastCandleTime: null,
    candleCount: 10,
    processedCandleCount: 10,
    dataSource: "synthetic-test",
    totalReturn: worker / 10_000,
    mdd: -0.01,
    tradeCount: 1,
    winRate: 1,
    averageTrade: 0.01,
    profitFactor: 1,
    maxConsecutiveLosses: 0,
    feeImpact: 0,
    feeTotal: 0,
    slippageTotal: 0,
    fundingTotal: 0,
    spreadTotal: 0,
    costs: {
      fees: 0,
      slippage: 0,
      funding: 0,
      spread: 0,
      totalTradingCost: 0,
    },
    monthlyReturns: [],
    negativeMonths: 0,
    startingBalance: 10_000,
    endingBalance: 10_000 * (1 + worker / 10_000),
    validation: {
      paramsHashVerified: true,
      feesApplied: true,
      slippageApplied: true,
      fundingApplied: true,
      spreadApplied: true,
      noRealOrders: true,
    },
  };
  return {
    config,
    report,
    trades: Array.from({ length: 1_500 }, (_, index) => ({
      id: `${worker}-${index}`,
      side: "long",
      entryTime: index,
      exitTime: index + 1,
      entryPrice: 100,
      exitPrice: 101,
      pnl: 1,
      pnlPct: 0.01,
      fees: 0,
      slippage: 0,
      funding: 0,
    })),
    sourceType: "user_backtest_run" as const,
    strategyId: config.strategyId,
    strategyHash: report.strategyHash,
  };
}

it.skipIf(!childMode)("cross-process disposable Backtest writer", async () => {
  const root = process.env.REXTORA_BACKTEST_STORE_ROOT;
  const barrier = process.env.REXTORA_BACKTEST_STORE_BARRIER;
  const worker = Number(process.env.REXTORA_BACKTEST_STORE_WORKER);
  if (!root || !barrier || !Number.isInteger(worker)) {
    throw new Error("Backtest store worker fixture is incomplete.");
  }
  fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready");
  const deadline = Date.now() + 30_000;
  while (!fs.existsSync(path.join(barrier, "release"))) {
    if (Date.now() >= deadline) throw new Error("Backtest writer barrier timed out.");
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  saveBacktestResult(fixture(worker));
});

it.skipIf(childMode)("preserves every saved run under simultaneous cross-process writes", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-backtest-concurrency-"));
  const backtestsRoot = path.join(root, "backtests");
  const barrier = path.join(root, "barrier");
  fs.mkdirSync(backtestsRoot, { recursive: true });
  fs.mkdirSync(barrier, { recursive: true });
  const workerCount = 12;
  const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
  const children = Array.from({ length: workerCount }, (_, index) => spawn(process.execPath, [
    vitestBin,
    "run",
    "tests/backtestStoreConcurrentWrites.test.ts",
    "--maxWorkers=1",
    "--no-file-parallelism",
    "-t",
    "cross-process disposable Backtest writer",
  ], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: "test",
      VITEST: "true",
      REXTORA_BACKTEST_STORE_CHILD: "1",
      REXTORA_BACKTEST_STORE_ROOT: backtestsRoot,
      REXTORA_BACKTEST_STORE_BARRIER: barrier,
      REXTORA_BACKTEST_STORE_WORKER: String(index),
      REXTORA_BACKTESTS_DIR: backtestsRoot,
    },
    stdio: ["ignore", "pipe", "pipe"],
  }));
  const output: string[] = [];
  for (const child of children) {
    child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
  }
  try {
    const readyDeadline = Date.now() + 90_000;
    while (fs.readdirSync(barrier).filter((name) => name.endsWith(".ready")).length < workerCount) {
      if (Date.now() >= readyDeadline) throw new Error(`Backtest writers did not reach barrier. ${output.join("")}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    fs.writeFileSync(path.join(barrier, "release"), "go");
    const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolve(code ?? -1));
    })));
    expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));

    const index = JSON.parse(fs.readFileSync(path.join(backtestsRoot, "index.json"), "utf8")) as Array<{ id: string }>;
    const resultFiles = fs.readdirSync(backtestsRoot).filter((name) => /^bt_.*\.json$/.test(name));
    expect(resultFiles).toHaveLength(workerCount);
    expect(index).toHaveLength(workerCount);
    expect(new Set(index.map((row) => row.id)).size).toBe(workerCount);
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

it.skipIf(childMode)("recovers a valid index backup before saving another run", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-backtest-index-recovery-"));
  const previous = process.env.REXTORA_BACKTESTS_DIR;
  process.env.REXTORA_BACKTESTS_DIR = root;
  try {
    const original = saveBacktestResult(fixture(1));
    fs.renameSync(path.join(root, "index.json"), path.join(root, "index.json.bak"));

    const next = saveBacktestResult(fixture(2));

    expect(listSavedBacktests(10).map((run) => run.id)).toEqual([next.id, original.id]);
  } finally {
    if (previous === undefined) delete process.env.REXTORA_BACKTESTS_DIR;
    else process.env.REXTORA_BACKTESTS_DIR = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it.skipIf(childMode)("restores an interrupted index backup before listing saved runs", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-backtest-read-recovery-"));
  const previous = process.env.REXTORA_BACKTESTS_DIR;
  process.env.REXTORA_BACKTESTS_DIR = root;
  try {
    const saved = saveBacktestResult(fixture(1));
    fs.renameSync(path.join(root, "index.json"), path.join(root, "index.json.bak"));

    expect(listSavedBacktests(10).map((run) => run.id)).toEqual([saved.id]);
    expect(fs.existsSync(path.join(root, "index.json"))).toBe(true);
  } finally {
    if (previous === undefined) delete process.env.REXTORA_BACKTESTS_DIR;
    else process.env.REXTORA_BACKTESTS_DIR = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it.skipIf(childMode)("recovers a lock left by a confirmed-dead writer", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-backtest-lock-recovery-"));
  const previous = process.env.REXTORA_BACKTESTS_DIR;
  process.env.REXTORA_BACKTESTS_DIR = root;
  const lock = path.join(root, ".backtest-store.lock");
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, "owner.json"), JSON.stringify({ pid: 2_147_483_647, token: "stale" }));
  try {
    const saved = saveBacktestResult(fixture(1));
    expect(listSavedBacktests(10).map((run) => run.id)).toEqual([saved.id]);
    expect(fs.existsSync(lock)).toBe(false);
  } finally {
    if (previous === undefined) delete process.env.REXTORA_BACKTESTS_DIR;
    else process.env.REXTORA_BACKTESTS_DIR = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it.skipIf(childMode)("does not report an index-write failure as success and recovers its pending artifact", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-backtest-save-failure-"));
  const previous = process.env.REXTORA_BACKTESTS_DIR;
  process.env.REXTORA_BACKTESTS_DIR = root;
  const rename = fs.renameSync.bind(fs);
  const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (path.basename(String(from)) === "index.json.tmp") {
      throw new Error("injected isolated index replacement failure");
    }
    return rename(from, to);
  });
  try {
    expect(() => saveBacktestResult(fixture(1))).toThrow();
    expect(fs.readdirSync(root).filter((name) => /^bt_.*\.json$/.test(name))).toHaveLength(1);
    expect(fs.readdirSync(path.join(root, ".pending-saves"))).toHaveLength(1);

    renameSpy.mockRestore();
    const recovered = listSavedBacktests(10, { strict: true });
    expect(recovered).toHaveLength(1);
    expect(recovered[0]?.id).toMatch(/^bt_/);
    expect(fs.readdirSync(path.join(root, ".pending-saves"))).toHaveLength(0);
  } finally {
    renameSpy.mockRestore();
    if (previous === undefined) delete process.env.REXTORA_BACKTESTS_DIR;
    else process.env.REXTORA_BACKTESTS_DIR = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it.skipIf(childMode)("recovers an interrupted delete and reports it as pending instead of success", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-backtest-delete-failure-"));
  const previous = process.env.REXTORA_BACKTESTS_DIR;
  process.env.REXTORA_BACKTESTS_DIR = root;
  try {
    const saved = saveBacktestResult(fixture(1));
    const rename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (path.basename(String(from)) === "index.json.tmp") {
        throw new Error("injected isolated delete index replacement failure");
      }
      return rename(from, to);
    });
    const deletion = deleteSavedBacktest(saved.id);
    renameSpy.mockRestore();

    expect(deletion).toEqual({ ok: false, reason: "delete_pending_recovery" });
    expect(fs.existsSync(path.join(root, `${saved.id}.json`))).toBe(false);
    expect(fs.readdirSync(path.join(root, ".pending-deletes"))).toHaveLength(1);
    expect(listSavedBacktests(10, { strict: true })).toEqual([]);
    expect(fs.readdirSync(path.join(root, ".pending-deletes"))).toHaveLength(0);
  } finally {
    vi.restoreAllMocks();
    if (previous === undefined) delete process.env.REXTORA_BACKTESTS_DIR;
    else process.env.REXTORA_BACKTESTS_DIR = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it.skipIf(childMode)("preserves shared chart evidence when its original run is deleted", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-backtest-chart-ref-"));
  const previous = process.env.REXTORA_BACKTESTS_DIR;
  process.env.REXTORA_BACKTESTS_DIR = root;
  try {
    const original = saveBacktestResult({ ...fixture(1), hasChartEvidence: true });
    saveChartEvidence({
      runId: original.id,
      symbol: "BTCUSDT",
      timeframe: "15m",
      dataVersion: "synthetic-test",
      actualFirstCandleTime: null,
      actualLastCandleTime: null,
      processedCandleCount: 1,
      candles: [{ openTime: 1, open: 1, high: 1, low: 1, close: 1, volume: 1 }] as never,
      equityCurve: [10_000],
      chartSamplingApplied: false,
    });
    const later = saveBacktestResult(fixture(1));
    expect(later.chartEvidenceRef).toBe(original.id);

    expect(deleteSavedBacktest(original.id).ok).toBe(true);
    expect(fs.existsSync(path.join(root, `${original.id}.chart.json`))).toBe(true);
    expect(resolveChartEvidence({
      runId: later.id,
      chartEvidenceRef: later.chartEvidenceRef,
    })?.runId).toBe(original.id);
  } finally {
    if (previous === undefined) delete process.env.REXTORA_BACKTESTS_DIR;
    else process.env.REXTORA_BACKTESTS_DIR = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
