import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createStrategy,
  deleteStrategy,
  ensureStrategyStore,
  getStrategyById,
  saveStrategy,
  updateStrategyDisplayMeta,
} from "../src/lib/rextora/strategy/strategyStore";
import {
  preparePaperSession,
  stopPaperSession,
} from "../src/lib/rextora/paper/paperSessionStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

describe("strategy identity while Paper owns it", () => {
  let cleanupStrategies: (() => void) | undefined;
  let paperRoot = "";
  let previousPaperRoot: string | undefined;
  let strategyId = "";

  beforeEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = installIsolatedStrategyStore().cleanup;
    ensureStrategyStore();
    previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    paperRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-identity-"));
    process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
    strategyId = createStrategy({
      name: "paper identity lock fixture",
      strategyType: "safe_params",
    }).id;
  });

  afterEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = undefined;
    fs.rmSync(paperRoot, { recursive: true, force: true });
    if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
    else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
  });

  function prepare() {
    return preparePaperSession({
      strategyId,
      requireApproval: true,
      virtualBalance: 1_000,
    }, { rootDir: paperRoot });
  }

  it("blocks canonical edits while awaiting approval without changing strategy or session identity", () => {
    const session = prepare();
    const before = getStrategyById(strategyId)!;
    const strategyFile = path.join(process.env.REXTORA_STRATEGIES_DIR!, `${strategyId}.json`);
    const beforeBytes = fs.readFileSync(strategyFile, "utf8");
    const beforeIndex = fs.readFileSync(path.join(process.env.REXTORA_STRATEGIES_DIR!, "index.json"), "utf8");

    expect(() =>
      saveStrategy(strategyId, {
        params: { ...before.params, base_bal_pct: before.params.base_bal_pct + 0.01 },
      }),
    ).toThrow("모의매매 세션이 이 전략을 사용 중이거나 승인을 기다리고 있습니다");

    expect(fs.readFileSync(strategyFile, "utf8")).toBe(beforeBytes);
    expect(fs.readFileSync(path.join(process.env.REXTORA_STRATEGIES_DIR!, "index.json"), "utf8")).toBe(beforeIndex);
    expect(getStrategyById(strategyId)?.strategyHash).toBe(session.strategyHash);
  });

  it("blocks strategy deletion until the owning Paper session is stopped", () => {
    const session = prepare();
    const before = getStrategyById(strategyId);
    expect(() => deleteStrategy(strategyId)).toThrow(
      "모의매매 세션이 이 전략을 사용 중이거나 승인을 기다리고 있습니다",
    );
    expect(getStrategyById(strategyId)?.strategyHash).toBe(before?.strategyHash);

    stopPaperSession(session.id, { rootDir: paperRoot });
    expect(() => deleteStrategy(strategyId)).not.toThrow();
    expect(getStrategyById(strategyId)).toBeUndefined();
  });

  it("allows display-only alias changes without changing the bound canonical hash", () => {
    const session = prepare();
    const beforeHash = session.strategyHash;
    updateStrategyDisplayMeta(strategyId, { displayAlias: "읽기 쉬운 이름" });
    expect(getStrategyById(strategyId)?.strategyHash).toBe(beforeHash);
    expect(getStrategyById(strategyId)?.displayAlias).toBe("읽기 쉬운 이름");
  });
});
