import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createStrategy,
  ensureStrategyStore,
  getPaperActiveStrategy,
  getStrategyById,
  listStrategies,
  setPaperActiveStrategy,
} from "../src/lib/rextora/strategy/strategyStore";
import { createPaperSession } from "../src/lib/rextora/paper/paperSessionStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";
import { computeStrategyHash } from "../src/lib/rextora/strategy/strategyHash";
import {
  storedToDefinition,
  type StoredStrategyV1,
} from "../src/lib/rextora/strategy/definition/bridge";

describe("paper identity consistency", () => {
  let cleanup: (() => void) | undefined;
  let paperRoot: string | undefined;
  let strategiesRoot: string | undefined;

  beforeEach(() => {
    cleanup?.();
    const isolated = installIsolatedStrategyStore();
    cleanup = isolated.cleanup;
    strategiesRoot = isolated.root;
    ensureStrategyStore();
    if (paperRoot) {
      fs.rmSync(paperRoot, { recursive: true, force: true });
    }
    paperRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-id-"));
    process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup?.();
    cleanup = undefined;
    strategiesRoot = undefined;
    if (paperRoot) {
      fs.rmSync(paperRoot, { recursive: true, force: true });
      paperRoot = undefined;
    }
    delete process.env.REXTORA_PAPER_SESSIONS_DIR;
  });

  it("hydrates strategyHash for legacy rows without definition", () => {
    const created = createStrategy({ name: "legacy_no_def", timeframe: "15m" });
    const file = path.join(strategiesRoot!, `${created.id}.json`);
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    delete raw.definition;
    delete raw.strategyHash;
    fs.writeFileSync(file, JSON.stringify(raw, null, 2));

    const loaded = getStrategyById(created.id) as StoredStrategyV1;
    expect(loaded.strategyHash).toBeTruthy();
    expect(loaded.strategyHash!.length).toBe(64);
    expect(loaded.strategyHash).not.toBe(loaded.paramsHash);
    expect(loaded.strategyHash).toBe(
      computeStrategyHash(storedToDefinition(loaded)),
    );
  });

  it("paper session identity matches library strategyHash and paramsHash", () => {
    const created = createStrategy({ name: "paper_id_match", timeframe: "15m", strategyType: "safe_params" });
    const session = createPaperSession({ strategyId: created.id });
    const lib = getStrategyById(created.id)!;
    expect(session.strategyId).toBe(lib.id);
    expect(session.strategyHash).toBe(lib.strategyHash);
    expect(session.sourceParamsHash).toBe(lib.paramsHash);
    expect(session.strategyHash).not.toBe(lib.paramsHash);
  });

  it("setPaperActiveStrategy clears other paperActive flags", () => {
    const a = createStrategy({ name: "paper_a", timeframe: "15m", strategyType: "safe_params" });
    const b = createStrategy({ name: "paper_b", timeframe: "15m", strategyType: "safe_params" });
    setPaperActiveStrategy(a.id);
    setPaperActiveStrategy(b.id);
    expect(getStrategyById(a.id)?.paperActive).toBe(false);
    expect(getStrategyById(b.id)?.paperActive).toBe(true);
  });

  it("does not persist two Paper-active strategies when a target switch write fails", () => {
    const a = createStrategy({ name: "paper_switch_a", timeframe: "15m", strategyType: "safe_params" });
    const b = createStrategy({ name: "paper_switch_b", timeframe: "15m", strategyType: "safe_params" });
    setPaperActiveStrategy(b.id);
    const indexPath = path.join(strategiesRoot!, "index.json");
    const indexBefore = fs.readFileSync(indexPath, "utf8");
    const before = [a, b].map((strategy) => {
      const record = JSON.parse(fs.readFileSync(path.join(strategiesRoot!, `${strategy.id}.json`), "utf8")) as {
        id?: string;
        ownerUserId?: string | null;
        paramsHash?: string;
        strategyHash?: string;
        paperActive?: boolean;
      };
      return {
        ...record,
        id: strategy.id,
        ownerUserId: strategy.ownerUserId,
        paramsHash: strategy.paramsHash,
        strategyHash: strategy.strategyHash,
      };
    });
    const realRename = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation(((source, target) => {
      if (String(target) === path.join(strategiesRoot!, `${b.id}.json`)) {
        throw new Error("isolated Paper target record failure");
      }
      return realRename(source as never, target as never);
    }) as typeof fs.renameSync);

    expect(() => setPaperActiveStrategy(a.id)).toThrow("isolated Paper target record failure");

    const after = [a, b].map((strategy) => JSON.parse(
      fs.readFileSync(path.join(strategiesRoot!, `${strategy.id}.json`), "utf8"),
    ) as typeof before[number]);
    expect(after.map(({ id, paperActive }) => ({ id, paperActive }))).toEqual(
      before.map(({ id, paperActive }) => ({ id, paperActive })),
    );
    expect(fs.readFileSync(indexPath, "utf8")).toBe(indexBefore);
    expect(getPaperActiveStrategy()?.id).toBe(b.id);
    expect(listStrategies().filter((strategy) => strategy.paperActive).map((strategy) => strategy.id))
      .toEqual([b.id]);
    expect(after.map(({ id, ownerUserId, paramsHash, strategyHash }) => ({
      id, ownerUserId, paramsHash, strategyHash,
    }))).toEqual(before.map(({ id, ownerUserId, paramsHash, strategyHash }) => ({
      id, ownerUserId, paramsHash, strategyHash,
    })));
  });

  it("rolls back all Paper-active records when index persistence fails", () => {
    const a = createStrategy({ name: "paper_index_switch_a", timeframe: "15m", strategyType: "safe_params" });
    const b = createStrategy({ name: "paper_index_switch_b", timeframe: "15m", strategyType: "safe_params" });
    setPaperActiveStrategy(b.id);
    const indexPath = path.join(strategiesRoot!, "index.json");
    const filesBefore = [a, b].map((strategy) => ({
      id: strategy.id,
      content: fs.readFileSync(path.join(strategiesRoot!, `${strategy.id}.json`), "utf8"),
    }));
    const indexBefore = fs.readFileSync(indexPath, "utf8");
    const realRename = fs.renameSync;
    let failedIndexWrite = false;
    vi.spyOn(fs, "renameSync").mockImplementation(((source, target) => {
      if (!failedIndexWrite && String(target) === indexPath) {
        failedIndexWrite = true;
        throw new Error("isolated Paper index failure");
      }
      return realRename(source as never, target as never);
    }) as typeof fs.renameSync);

    expect(() => setPaperActiveStrategy(a.id)).toThrow("isolated Paper index failure");

    expect(filesBefore.map(({ id, content }) => ({
      id,
      content: fs.readFileSync(path.join(strategiesRoot!, `${id}.json`), "utf8"),
    }))).toEqual(filesBefore);
    expect(fs.readFileSync(indexPath, "utf8")).toBe(indexBefore);
    expect(getPaperActiveStrategy()?.id).toBe(b.id);
    expect(listStrategies().filter((strategy) => strategy.paperActive).map((strategy) => strategy.id))
      .toEqual([b.id]);
  });

  it("surfaces incomplete Paper-target rollback without claiming the prior state was restored", () => {
    const a = createStrategy({ name: "paper_rollback_failure_a", timeframe: "15m", strategyType: "safe_params" });
    const b = createStrategy({ name: "paper_rollback_failure_b", timeframe: "15m", strategyType: "safe_params" });
    setPaperActiveStrategy(b.id);
    const indexPath = path.join(strategiesRoot!, "index.json");
    const indexBefore = fs.readFileSync(indexPath, "utf8");
    const realRename = fs.renameSync;
    let failedLaterRecordWrite = false;
    let failedRollback = false;
    vi.spyOn(fs, "renameSync").mockImplementation(((source, target) => {
      const targetPath = String(target);
      if (!failedLaterRecordWrite && targetPath === path.join(strategiesRoot!, `${b.id}.json`)) {
        failedLaterRecordWrite = true;
        throw new Error("isolated Paper target record failure");
      }
      if (failedLaterRecordWrite && !failedRollback && targetPath === path.join(strategiesRoot!, `${a.id}.json`)) {
        failedRollback = true;
        throw new Error("isolated Paper rollback failure");
      }
      return realRename(source as never, target as never);
    }) as typeof fs.renameSync);

    expect(() => setPaperActiveStrategy(a.id)).toThrow(
      /이전 상태 복구도 완료되지 않았습니다.*isolated Paper rollback failure/,
    );

    const persistedFlags = [a, b].map((strategy) => {
      const record = JSON.parse(fs.readFileSync(
        path.join(strategiesRoot!, `${strategy.id}.json`),
        "utf8",
      )) as { id?: string; paperActive?: boolean };
      return { id: record.id, paperActive: record.paperActive };
    });
    expect(failedLaterRecordWrite).toBe(true);
    expect(failedRollback).toBe(true);
    expect(persistedFlags).toEqual([
      { id: a.id, paperActive: true },
      { id: b.id, paperActive: true },
    ]);
    expect(fs.readFileSync(indexPath, "utf8")).toBe(indexBefore);
    expect(() => getPaperActiveStrategy()).toThrow(/모의매매 적용 전략이 둘 이상 감지되어 안전하게 선택할 수 없습니다/);

    const inconsistentIndex = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
      strategies?: Array<{ id?: string; paperActive?: boolean }>;
    };
    expect(inconsistentIndex.strategies?.filter((row) => row.paperActive).map((row) => row.id))
      .toEqual([a.id, b.id]);
    expect(setPaperActiveStrategy(b.id).paperActive).toBe(true);
    expect(listStrategies().filter((strategy) => strategy.paperActive).map((strategy) => strategy.id))
      .toEqual([b.id]);
    expect(getPaperActiveStrategy()?.id).toBe(b.id);
  });
});
