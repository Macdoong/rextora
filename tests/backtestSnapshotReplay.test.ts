import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  runConfiguredBacktest,
  type BacktestCandleSnapshot,
} from "../src/lib/rextora/backtest/backtestRunner";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const isolated = installIsolatedStrategyStore();
let strategyId = "";
const fromOpenTime = Date.UTC(2026, 0, 1);
const intervalMs = 15 * 60 * 1000;
const toOpenTime = fromOpenTime + intervalMs * 249;

const config = () => ({
  strategyId,
  symbols: ["BTCUSDT"],
  timeframe: "15m",
  fromOpenTime,
  toOpenTime,
  balance: 10_000,
  feeRate: 0.0004,
  slippageRate: 0.0002,
  fundingRate: 0,
  applyFunding: false,
  applySpread: false,
  spreadRate: 0,
  costStressMultipliers: [1],
  costGuardK: 3,
  dataMode: "synthetic-test" as const,
});

beforeAll(() => {
  ensureStrategyStore();
  strategyId = createStrategy({ name: "snapshot-replay-fixture", timeframe: "15m" }).id;
});

afterAll(() => isolated.cleanup());

describe("canonical Backtest market input snapshots", () => {
  it("replays the exact persisted candles through the same engine without loading market data again", async () => {
    let snapshot: BacktestCandleSnapshot | null = null;
    const first = await runConfiguredBacktest(config(), {
      onCandleSnapshot: (value) => { snapshot = value; },
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot).toMatchObject({
      symbol: "BTCUSDT",
      timeframe: "15m",
      dataSource: "synthetic-test",
      intervalMs,
      requestedFrom: new Date(fromOpenTime).toISOString(),
      requestedTo: new Date(toOpenTime).toISOString(),
    });

    const checkpoint = snapshot as BacktestCandleSnapshot;
    const persistCallback = vi.fn();
    const replay = await runConfiguredBacktest(config(), {
      candleSnapshots: { BTCUSDT: checkpoint },
      onCandleSnapshot: persistCallback,
      expectedStrategyHash: first.report.strategyHash,
    });

    expect(persistCallback).not.toHaveBeenCalled();
    expect(replay.symbolResults[0]?.candles).toEqual(checkpoint.candles);
    expect(replay.report).toEqual(first.report);
    expect(replay.trades).toEqual(first.trades);
    expect(replay.equityCurve).toEqual(first.equityCurve);
  });

  it("rejects a snapshot whose requested period differs instead of silently fetching replacement data", async () => {
    let snapshot: BacktestCandleSnapshot | null = null;
    await runConfiguredBacktest(config(), {
      onCandleSnapshot: (value) => { snapshot = value; },
    });
    const checkpoint = snapshot as BacktestCandleSnapshot;
    const fetchCallback = vi.fn();

    await expect(runConfiguredBacktest({ ...config(), toOpenTime: toOpenTime - intervalMs }, {
      candleSnapshots: { BTCUSDT: checkpoint },
      onCandleSnapshot: fetchCallback,
    })).rejects.toMatchObject({ code: "BACKTEST_INPUT_SNAPSHOT_MISMATCH" });
    expect(fetchCallback).not.toHaveBeenCalled();
  });

  it("aborts when a newly loaded input cannot be durably checkpointed", async () => {
    await expect(runConfiguredBacktest(config(), {
      onCandleSnapshot: () => { throw new Error("disk unavailable"); },
    })).rejects.toThrow("Backtest candle input could not be durably checkpointed");
  });

  it("refuses replay when the canonical strategy identity changed", async () => {
    const run = await runConfiguredBacktest(config());
    await expect(runConfiguredBacktest(config(), {
      expectedStrategyHash: "0".repeat(64),
    })).rejects.toMatchObject({ code: "STRATEGY_HASH_MISMATCH" });
    expect(run.report.strategyHash).not.toBe("0".repeat(64));
  });
});
