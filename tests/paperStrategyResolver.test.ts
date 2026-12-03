import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  copyStrategy,
  createStrategy,
  ensureStrategyStore,
  getPaperActiveStrategy,
  setLiveActiveStrategy,
  setPaperActiveStrategy,
} from "../src/lib/rextora/strategy/strategyStore";

import {
  resolveLiveDryRunExecutionStrategy,
  resolvePaperExecutionStrategy,
} from "../src/lib/rextora/execution/paperStrategyResolver";
import {
  assertPaperStrategyExecutionSupported,
  createPaperSession,
} from "../src/lib/rextora/paper/paperSessionStore";
import { preparePaperSessionService } from "../src/lib/rextora/paper/paperSessionService";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";
import { buildPatternSearchDefinition } from "../src/lib/rextora/strategySearch/patternEventSequence";
import { ORDER_BLOCK_BASE_PARAMS } from "../src/lib/rextora/strategySearch/patternSearchSpaces";
import { RETIRED_SAFE_STRATEGY_ID } from "../src/lib/rextora/strategy/retiredSafeBaseline";


describe("paperStrategyResolver", () => {
  let cleanup: (() => void) | undefined;
  let strategyRoot: string | undefined;
  let paperRoot: string | undefined;

  beforeEach(() => {
    cleanup?.();
    const isolated = installIsolatedStrategyStore();
    strategyRoot = isolated.root;
    cleanup = isolated.cleanup;
    ensureStrategyStore();
    if (paperRoot) {
      fs.rmSync(paperRoot, { recursive: true, force: true });
    }
    // Always isolate paper sessions so production active/paused sessions
    // cannot hijack resolvePaperExecutionStrategy during unit tests.
    paperRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-res-"));
    process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
  });

  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
    if (paperRoot) {
      fs.rmSync(paperRoot, { recursive: true, force: true });
      paperRoot = undefined;
    }
    delete process.env.REXTORA_PAPER_SESSIONS_DIR;
  });

  it("when non-SAFE paperActive, resolve returns that strategy id", () => {
    const copy = createStrategy({ name: "resolver_non_safe", strategyType: "safe_params" });
    setPaperActiveStrategy(copy.id);

    const resolved = resolvePaperExecutionStrategy();
    expect(resolved.strategyId).toBe(copy.id);
    expect(resolved.strategyId).not.toBe(RETIRED_SAFE_STRATEGY_ID);
    expect(resolved.isProtectedSafe).toBe(false);
    expect(resolved.paramsHash).toBe(copy.paramsHash);
    expect(resolved.strategyHash).toHaveLength(64);
    expect(resolved.name).toMatch(/resolver_non_safe|SAFE|복사/);
    expect(resolved.strategyId).toBe(copy.id);
  });

  it("active paper session identity wins over stale paperActive registry", () => {
    const sessionOwner = createStrategy({ name: "session_owner", strategyType: "safe_params" });
    const staleFlag = createStrategy({ name: "stale_paper_flag", strategyType: "safe_params" });

    createPaperSession({ strategyId: sessionOwner.id });
    // Intentionally leave registry pointing at a different strategy.
    setPaperActiveStrategy(staleFlag.id);
    expect(getPaperActiveStrategy()?.id).toBe(staleFlag.id);

    const resolved = resolvePaperExecutionStrategy();
    expect(resolved.strategyId).toBe(sessionOwner.id);
    expect(resolved.strategyId).not.toBe(staleFlag.id);
    expect(resolved.paramsHash).toBe(sessionOwner.paramsHash);
  });

  it("fails closed when an active Paper session strategy definition drifts from its frozen hash", () => {
    const sessionOwner = createStrategy({ name: "paper_hash_drift", strategyType: "safe_params" });
    const session = createPaperSession({ strategyId: sessionOwner.id });
    const strategyPath = path.join(strategyRoot!, `${sessionOwner.id}.json`);
    const record = JSON.parse(fs.readFileSync(strategyPath, "utf8")) as {
      params: Record<string, unknown>;
    };
    record.params.slope_min = Number(record.params.slope_min) + 0.01;
    fs.writeFileSync(strategyPath, JSON.stringify(record));

    expect(session.strategyHash).toBe(sessionOwner.strategyHash);
    expect(() => resolvePaperExecutionStrategy()).toThrow(/hash|definition|identity/i);
  });

  it("when no strategy is selected, paper resolve fails closed", () => {
    expect(() => resolvePaperExecutionStrategy()).toThrow(/전략이 없습니다/);
  });

  it("fails closed instead of treating an unknown stored strategy family as SAFE params", () => {
    const strategy = createStrategy({
      name: "unknown_paper_strategy_family",
      strategyType: "safe_params",
    });
    const strategyPath = path.join(strategyRoot!, `${strategy.id}.json`);
    const stored = JSON.parse(fs.readFileSync(strategyPath, "utf8")) as {
      strategyType?: string;
    };
    stored.strategyType = "future_strategy_family";
    fs.writeFileSync(strategyPath, JSON.stringify(stored));
    setPaperActiveStrategy(strategy.id);

    expect(() => resolvePaperExecutionStrategy()).toThrow(/전략 유형이 지원되지 않거나/);
    expect(() => assertPaperStrategyExecutionSupported(strategy.id))
      .toThrow(/전략 유형이 지원되지 않거나/);
    expect(() => preparePaperSessionService({ strategyId: strategy.id }))
      .toThrow(/전략 유형이 지원되지 않거나/);
    expect(fs.readdirSync(paperRoot!)).toEqual([]);
  });

  it("fails closed when the stored strategy family disagrees with its canonical definition", () => {
    const definition = buildPatternSearchDefinition({
      candidateId: "mismatched-family",
      strategyName: "mismatched family",
      timeframe: "15m",
      params: { ...ORDER_BLOCK_BASE_PARAMS, minImpulseAtrMult: 1.7 },
      family: "order_block",
    })!;
    const strategy = createStrategy({
      name: "mismatched_paper_strategy_family",
      strategyType: "condition_builder",
      definition,
    });
    const strategyPath = path.join(strategyRoot!, `${strategy.id}.json`);
    const stored = JSON.parse(fs.readFileSync(strategyPath, "utf8")) as {
      strategyType?: string;
    };
    stored.strategyType = "safe_params";
    fs.writeFileSync(strategyPath, JSON.stringify(stored));
    setPaperActiveStrategy(strategy.id);

    expect(() => resolvePaperExecutionStrategy()).toThrow(/전략 유형이 지원되지 않거나/);
    expect(() => assertPaperStrategyExecutionSupported(strategy.id))
      .toThrow(/전략 유형이 지원되지 않거나/);
  });

  it("paper and live dry-run resolve the same stored eventSequence identity", () => {
    const definition = buildPatternSearchDefinition({
      candidateId: "pending",
      strategyName: "exact event sequence",
      timeframe: "15m",
      params: { ...ORDER_BLOCK_BASE_PARAMS, minImpulseAtrMult: 1.7 },
      family: "order_block",
    })!;
    const created = createStrategy({
      name: "exact event sequence",
      strategyType: "condition_builder",
      definition,
      sourceParamsHash: "source_exact_1",
    });
    setPaperActiveStrategy(created.id);
    setLiveActiveStrategy(created.id);
    const paper = resolvePaperExecutionStrategy();
    const live = resolveLiveDryRunExecutionStrategy();
    expect(live.strategyId).toBe(paper.strategyId);
    expect(live.strategyHash).toBe(paper.strategyHash);
    expect(live.strategyHash).toBe(created.strategyHash);
    expect(live.strategyHash).not.toBe(created.paramsHash);
    expect(live.strategy.definition?.eventSequence).toEqual(
      created.definition?.eventSequence,
    );
  });
});
