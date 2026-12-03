import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  copyStrategy,
  createStrategy,
  ensureStrategyStore,
  getPaperActiveStrategy,
  setPaperActiveStrategy,
} from "../src/lib/rextora/strategy/strategyStore";

import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";
import {
  createPaperSession,
  preparePaperSession,
  getActivePaperSession,
  getPaperSession,
  listPaperSessions,
  applySafePaperSessionCloseAccounting,
  pausePaperSession,
  resumePaperSession,
  stopPaperSession,
  PaperSessionError,
} from "../src/lib/rextora/paper/paperSessionStore";
import { RETIRED_SAFE_STRATEGY_ID } from "../src/lib/rextora/strategy/retiredSafeBaseline";


describe("paperSessionStore", () => {
  let cleanupStrategies: (() => void) | undefined;
  let rootDir: string;
  let strategyId: string;

  beforeEach(() => {
    cleanupStrategies?.();
    const iso = installIsolatedStrategyStore();
    cleanupStrategies = iso.cleanup;
    ensureStrategyStore();
    const copy = copyStrategy(createStrategy({ name: "Paper Session Source", strategyType: "safe_params" }).id, "paper_session_test");
    strategyId = copy.id;
    setPaperActiveStrategy(strategyId);
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-sess-"));
  });

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
    cleanupStrategies?.();
    cleanupStrategies = undefined;
  });

  it("creates, pauses, resumes, and stops a session with isolated rootDir", () => {
    const opts = { rootDir };
    const created = createPaperSession({ strategyId }, opts);
    expect(created.status).toBe("active");
    expect(created.strategyId).toBe(strategyId);
    expect(created.strategyHash).toBeTruthy();
    expect(created.sourceParamsHash).toBe(
      getPaperActiveStrategy()?.paramsHash,
    );
    expect(getActivePaperSession(opts)?.id).toBe(created.id);

    const paused = pausePaperSession(created.id, opts);
    expect(paused.status).toBe("paused");
    expect(getActivePaperSession(opts)?.status).toBe("paused");

    const resumed = resumePaperSession(created.id, opts);
    expect(resumed.status).toBe("active");

    const stopped = stopPaperSession(created.id, opts);
    expect(stopped.status).toBe("stopped");
    expect(stopped.stoppedAt).toBeTruthy();
    expect(getActivePaperSession(opts)).toBeNull();
    expect(listPaperSessions(opts).some((s) => s.id === created.id)).toBe(true);

    // Never wrote under strategies/
    const strategiesRoot = process.env.REXTORA_STRATEGIES_DIR!;
    const safeFile = path.join(strategiesRoot, `${RETIRED_SAFE_STRATEGY_ID}.json`);
    expect(fs.existsSync(safeFile)).toBe(false);
    expect(rootDir.includes("strategies")).toBe(false);
  });

  it("snapshots the stored strategy timeframe when a Paper preparation omits one", () => {
    const opts = { rootDir };
    const strategy = copyStrategy(
      createStrategy({ name: "Paper Timeframe Source", strategyType: "safe_params" }).id,
      "paper_timeframe_test",
    );

    const prepared = preparePaperSession({
      strategyId: strategy.id,
      symbol: "BTCUSDT",
      requireApproval: true,
    }, opts);

    expect(prepared).toMatchObject({
      strategyId: strategy.id,
      symbol: "BTCUSDT",
      timeframe: strategy.timeframe,
      status: "pending_approval",
      exchangeCalled: false,
    });
  });

  it("fails closed without rewriting a future-version Paper session record", () => {
    const opts = { rootDir };
    const prepared = preparePaperSession({ strategyId, requireApproval: true }, opts);
    const sessionFile = path.join(rootDir, `${prepared.id}.json`);
    const indexFile = path.join(rootDir, "index.json");
    const current = JSON.parse(fs.readFileSync(sessionFile, "utf8")) as Record<string, unknown>;
    const futureBytes = JSON.stringify({
      ...current,
      schemaVersion: 3,
      futureSessionMetadata: { retained: true },
    }, null, 2);
    fs.writeFileSync(sessionFile, futureBytes, "utf8");
    const indexBeforeRead = fs.readFileSync(indexFile, "utf8");

    expect(() => getPaperSession(prepared.id, opts)).toThrowError(
      expect.objectContaining({ code: "UNSUPPORTED_SESSION_SCHEMA" }),
    );
    expect(() => listPaperSessions(opts)).toThrowError(
      expect.objectContaining({ code: "UNSUPPORTED_SESSION_SCHEMA" }),
    );
    expect(fs.readFileSync(sessionFile, "utf8")).toBe(futureBytes);
    expect(fs.readFileSync(indexFile, "utf8")).toBe(indexBeforeRead);
  });

  it("persists the advisory drawdown threshold in the disposable session and restores it on reload", () => {
    const opts = { rootDir };
    const prepared = preparePaperSession({
      strategyId,
      drawdownDeviationAlertThresholdPct: 3.5,
      requireApproval: true,
    }, opts);

    expect(prepared.drawdownDeviationAlertThresholdPct).toBe(3.5);
    expect(getPaperSession(prepared.id, opts)?.drawdownDeviationAlertThresholdPct).toBe(3.5);
  });

  it("rejects an invalid advisory drawdown threshold before changing session or strategy state", () => {
    const opts = { rootDir };
    expect(() => preparePaperSession({
      strategyId,
      drawdownDeviationAlertThresholdPct: 25.5,
      requireApproval: true,
    }, opts)).toThrowError(PaperSessionError);
    expect(listPaperSessions(opts)).toEqual([]);
    expect(getPaperActiveStrategy()?.id).toBe(strategyId);
  });

  it("fails closed on a corrupted session index before changing any session record", () => {
    const opts = { rootDir };
    const first = createPaperSession({ strategyId }, opts);
    const otherStrategy = copyStrategy(
      createStrategy({ name: "Paper Corrupt Index Source", strategyType: "safe_params" }).id,
      "paper_corrupt_index_test",
    );
    const second = createPaperSession({ strategyId: otherStrategy.id }, opts);
    const indexFile = path.join(rootDir, "index.json");
    const secondFile = path.join(rootDir, `${second.id}.json`);
    const indexBeforeCorruption = fs.readFileSync(indexFile, "utf8");
    const secondBeforeUpdate = fs.readFileSync(secondFile, "utf8");
    const indexRows = JSON.parse(indexBeforeCorruption).sessions;
    expect(indexRows.map((row: { id: string }) => row.id)).toEqual(
      expect.arrayContaining([first.id, second.id]),
    );

    fs.writeFileSync(indexFile, "{ truncated", "utf8");
    const corruptedIndex = fs.readFileSync(indexFile, "utf8");

    expect(() => pausePaperSession(second.id, opts)).toThrowError(
      expect.objectContaining({ code: "CORRUPT_SESSION_INDEX" }),
    );
    expect(fs.readFileSync(indexFile, "utf8")).toBe(corruptedIndex);
    expect(fs.readFileSync(secondFile, "utf8")).toBe(secondBeforeUpdate);
    expect(fs.existsSync(path.join(rootDir, `${first.id}.json`))).toBe(true);
    expect(fs.existsSync(secondFile)).toBe(true);
  });

  it("tracks realized-only peak-to-trough drawdown and deduplicates closes", () => {
    const opts = { rootDir };
    const session = createPaperSession(
      { strategyId, virtualBalance: 10_000 },
      opts,
    );
    expect(session.realizedPeakEquity).toBe(10_000);
    expect(session.realizedMaxDrawdownPct).toBe(0);

    const applyClose = (closeId: string, realizedNetUsdt: number) =>
      applySafePaperSessionCloseAccounting({
        paperSessionId: session.id,
        paperStrategyId: strategyId,
        closeId,
        realizedNetUsdt,
        options: opts,
      });

    expect(applyClose("close-loss", -1_000)).toMatchObject({
      realizedPnl: -1_000,
      realizedPeakEquity: 10_000,
      realizedMaxDrawdownPct: 10,
    });
    expect(applyClose("close-recovery", 2_000)).toMatchObject({
      realizedPnl: 1_000,
      realizedPeakEquity: 11_000,
      realizedMaxDrawdownPct: 10,
    });
    const drawdown = applyClose("close-new-loss", -2_200);
    expect(drawdown).toMatchObject({
      realizedPnl: -1_200,
      realizedPeakEquity: 11_000,
      realizedMaxDrawdownPct: 20,
    });
    expect(applyClose("close-new-loss", 2_200)).toEqual(drawdown);
    expect(getPaperSession(session.id, opts)).toMatchObject({
      realizedPnl: -1_200,
      tradeCount: 3,
      realizedPeakEquity: 11_000,
      realizedMaxDrawdownPct: 20,
    });
  });

  it("createPaperSession syncs registry paperActive to the session strategy", () => {
    const opts = { rootDir };
    const other = copyStrategy(createStrategy({ name: "Paper Other Source", strategyType: "safe_params" }).id, "paper_other");
    setPaperActiveStrategy(other.id);
    const created = createPaperSession({ strategyId }, opts);
    expect(created.strategyId).toBe(strategyId);
    expect(getPaperActiveStrategy()?.id).toBe(strategyId);
    expect(getPaperActiveStrategy()?.id).not.toBe(other.id);
  });

  it("rejects create for unknown strategy", () => {
    expect(() =>
      createPaperSession({ strategyId: "missing_strategy_xyz" }, { rootDir }),
    ).toThrow(PaperSessionError);
    try {
      createPaperSession({ strategyId: "missing_strategy_xyz" }, { rootDir });
    } catch (err) {
      expect(err).toMatchObject({ code: "STRATEGY_NOT_FOUND" });
    }
  });
});
