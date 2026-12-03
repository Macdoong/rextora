import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  copyStrategy,
  computeStrategyRevision,
  createStrategy,
  deleteStrategy,
  ensureStrategyStore,
  getPaperActiveStrategy,
  getStrategiesRoot,
  getStrategyById,
  listStrategies,
  saveStrategy,
  StrategySaveConflictError,
  StrategyWriteOutcomeUnknownError,
  setLiveActiveStrategy,
  setStrategyLibraryArchived,
  setPaperActiveStrategy,
  updateStrategyDisplayMeta,
  updateStrategyLastBacktest,
} from "../src/lib/rextora/strategy/strategyStore";
import { computeParamsHash } from "../src/lib/rextora/strategy/strategyHash";

import { runConfiguredBacktest } from "../src/lib/rextora/backtest/backtestRunner";
import { isTestStrategyRecord } from "../src/lib/rextora/strategy/strategyTestFilter";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";
import { RETIRED_SAFE_STRATEGY_ID } from "../src/lib/rextora/strategy/retiredSafeBaseline";


const createdIds: string[] = [];
let cleanupIsolated: (() => void) | undefined;

describe("strategyStore", () => {
  beforeEach(() => {
    cleanupIsolated?.();
    cleanupIsolated = installIsolatedStrategyStore().cleanup;
    ensureStrategyStore();
    createdIds.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const id of createdIds) {
      try {
        deleteStrategy(id);
      } catch {
        /* already gone */
      }
    }
    for (const s of listStrategies()) {
      if (isTestStrategyRecord(s as never)) {
        try {
          deleteStrategy(s.id);
        } catch {
          /* ignore */
        }
      }
    }
    cleanupIsolated?.();
    cleanupIsolated = undefined;
  });

  it("starts empty with no SAFE injection", () => {
    const list = listStrategies();
    expect(list.find((s) => s.id === RETIRED_SAFE_STRATEGY_ID)).toBeUndefined();
    expect(getPaperActiveStrategy()).toBeNull();
    expect(fs.existsSync(path.join(getStrategiesRoot(), "index.json"))).toBe(true);
  });

  it("rejects a caller-supplied strategy identity that does not match the canonical definition", () => {
    const input = { name: "Mismatched identity fixture", strategyType: "safe_params" as const };
    expect(() => createStrategy({ ...input, strategyHash: "caller-controlled-hash" })).toThrow(
      /strategyHash.*canonical|canonical.*strategyHash/i,
    );
    expect(listStrategies()).toEqual([]);
  });

  it("keeps repeated archive requests as true no-op retries", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-10-30T00:00:00.000Z"));
      const strategy = createStrategy({ name: "Archive idempotency", strategyType: "safe_params" });
      const archived = setStrategyLibraryArchived(strategy.id, true);
      vi.setSystemTime(new Date("2026-10-30T00:00:01.000Z"));
      const replayed = setStrategyLibraryArchived(strategy.id, true);
      expect(replayed).toEqual(archived);
      expect(getStrategyById(strategy.id)?.updatedAt).toBe(archived.updatedAt);
    } finally {
      vi.useRealTimers();
    }
  });

  it("generates distinct persisted IDs when strategies are created in the same millisecond", () => {
    vi.spyOn(Date, "now").mockReturnValue(1_760_000_000_000);
    try {
      const first = createStrategy({ name: "Same-millisecond A" });
      const second = createStrategy({ name: "Same-millisecond B" });

      expect(first.id).not.toBe(second.id);
      expect(getStrategyById(first.id)?.name).toBe(first.name);
      expect(getStrategyById(second.id)?.name).toBe(second.name);
      const persistedIds = listStrategies().map((strategy) => strategy.id);
      expect(persistedIds).toContain(first.id);
      expect(persistedIds).toContain(second.id);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("retries a generated ID when its random suffix collides with an existing strategy", () => {
    vi.spyOn(Date, "now").mockReturnValue(1_760_000_000_000);
    let generatedIdSuffixes = 0;
    vi.spyOn(crypto, "randomBytes").mockImplementation(((size: number) => {
      if (size === 6) {
        generatedIdSuffixes += 1;
        return Buffer.from(generatedIdSuffixes <= 2 ? "000000000001" : "000000000002", "hex");
      }
      return Buffer.alloc(size, 0x5a);
    }) as typeof crypto.randomBytes);

    const first = createStrategy({ name: "Forced generated ID collision A" });
    const second = createStrategy({ name: "Forced generated ID collision B" });

    expect(first.id).toMatch(/_000000000001$/);
    expect(second.id).toMatch(/_000000000002$/);
    expect(second.id).not.toBe(first.id);
    expect(getStrategyById(first.id)?.name).toBe(first.name);
    expect(getStrategyById(second.id)?.name).toBe(second.name);
    const indexIds = listStrategies().map((strategy) => strategy.id);
    expect(indexIds.filter((id) => id === first.id)).toHaveLength(1);
    expect(indexIds.filter((id) => id === second.id)).toHaveLength(1);
    expect(fs.existsSync(path.join(getStrategiesRoot(), `${first.id}.json`))).toBe(true);
    expect(fs.existsSync(path.join(getStrategiesRoot(), `${second.id}.json`))).toBe(true);
  });

  it("removes a newly created record when index persistence fails", () => {
    const root = getStrategiesRoot();
    const indexPath = path.join(root, "index.json");
    const indexBefore = fs.readFileSync(indexPath, "utf8");
    const filesBefore = fs.readdirSync(root).sort();
    const realRename = fs.renameSync;
    let failedIndexWrite = false;
    vi.spyOn(fs, "renameSync").mockImplementation(((source, target) => {
      if (!failedIndexWrite && String(target).endsWith(`${path.sep}index.json`)) {
        failedIndexWrite = true;
        throw new Error("isolated strategy index failure");
      }
      return realRename(source as never, target as never);
    }) as typeof fs.renameSync);

    expect(() => createStrategy({ name: "Index failure create" })).toThrow(
      "isolated strategy index failure",
    );
    expect(failedIndexWrite).toBe(true);
    expect(fs.readdirSync(root).sort()).toEqual(filesBefore);
    expect(fs.readFileSync(indexPath, "utf8")).toBe(indexBefore);
    expect(listStrategies()).toHaveLength(0);
  });

  it("restores the strategy record when deletion index persistence fails", () => {
    const created = createStrategy({
      name: "Delete rollback fixture",
      ownerUserId: "delete-rollback-owner",
    });
    createdIds.push(created.id);
    const root = getStrategiesRoot();
    const indexPath = path.join(root, "index.json");
    const strategyPath = path.join(root, `${created.id}.json`);
    const indexBefore = fs.readFileSync(indexPath, "utf8");
    const strategyBefore = fs.readFileSync(strategyPath, "utf8");
    const realRename = fs.renameSync;
    let failedIndexWrite = false;
    vi.spyOn(fs, "renameSync").mockImplementation(((source, target) => {
      if (!failedIndexWrite && String(target) === indexPath) {
        failedIndexWrite = true;
        throw new Error("isolated delete index failure");
      }
      return realRename(source as never, target as never);
    }) as typeof fs.renameSync);

    expect(() => deleteStrategy(created.id)).toThrow("isolated delete index failure");
    expect(failedIndexWrite).toBe(true);
    expect(fs.readFileSync(indexPath, "utf8")).toBe(indexBefore);
    expect(fs.readFileSync(strategyPath, "utf8")).toBe(strategyBefore);
    expect(getStrategyById(created.id)).toMatchObject({
      id: created.id,
      ownerUserId: "delete-rollback-owner",
      name: "Delete rollback fixture",
    });
  });

  it.each(["later strategy file", "index"] as const)(
    "rolls back all Live target metadata when the %s write fails",
    (failureBoundary) => {
    const replacement = createStrategy({ name: "Live target replacement fixture", ownerUserId: "live-target-rollback-owner" });
    const current = createStrategy({ name: "Live current target fixture", ownerUserId: "live-target-rollback-owner" });
    createdIds.push(replacement.id, current.id);
    setLiveActiveStrategy(current.id);

    const root = getStrategiesRoot();
    const indexPath = path.join(root, "index.json");
    const replacementPath = path.join(root, `${replacement.id}.json`);
    const currentPath = path.join(root, `${current.id}.json`);
    const indexBefore = fs.readFileSync(indexPath, "utf8");
    const replacementBefore = fs.readFileSync(replacementPath, "utf8");
    const currentBefore = fs.readFileSync(currentPath, "utf8");
    const realRename = fs.renameSync;
    let failedTargetWrite = false;
    vi.spyOn(fs, "renameSync").mockImplementation(((source, target) => {
      const targetPath = failureBoundary === "index" ? indexPath : currentPath;
      if (!failedTargetWrite && String(target) === targetPath) {
        failedTargetWrite = true;
        throw new Error("isolated Live target metadata failure");
      }
      return realRename(source as never, target as never);
    }) as typeof fs.renameSync);

    expect(() => setLiveActiveStrategy(replacement.id)).toThrow("isolated Live target metadata failure");
    expect(failedTargetWrite).toBe(true);
    expect(fs.readFileSync(indexPath, "utf8")).toBe(indexBefore);
    expect(fs.readFileSync(replacementPath, "utf8")).toBe(replacementBefore);
    expect(fs.readFileSync(currentPath, "utf8")).toBe(currentBefore);
    },
  );

  it("repairs a display-meta index mirror failure without duplicating rename audit or changing identity", () => {
    const created = createStrategy({
      name: "Display metadata recovery fixture",
      ownerUserId: "display-meta-recovery-owner",
    });
    createdIds.push(created.id);
    const root = getStrategiesRoot();
    const indexPath = path.join(root, "index.json");
    const strategyPath = path.join(root, `${created.id}.json`);
    const indexBefore = fs.readFileSync(indexPath, "utf8");
    const identityBefore = {
      id: created.id,
      ownerUserId: created.ownerUserId,
      paramsHash: created.paramsHash,
      strategyHash: created.strategyHash,
    };
    const realRename = fs.renameSync;
    let failedIndexWrite = false;
    vi.spyOn(fs, "renameSync").mockImplementation(((source, target) => {
      if (!failedIndexWrite && String(target) === indexPath) {
        failedIndexWrite = true;
        throw new Error("isolated display-meta index failure");
      }
      return realRename(source as never, target as never);
    }) as typeof fs.renameSync);

    const patch = { name: "Recovered display name", displayAlias: "Recovered display alias" };
    expect(() => updateStrategyDisplayMeta(created.id, patch))
      .toThrow(StrategyWriteOutcomeUnknownError);
    expect(failedIndexWrite).toBe(true);
    expect(fs.readFileSync(indexPath, "utf8")).toBe(indexBefore);
    const persistedRecord = JSON.parse(fs.readFileSync(strategyPath, "utf8")) as {
      displayAlias?: string;
      renameAudit?: Array<{ field?: string; from?: string | null; to?: string | null }>;
      id?: string;
      ownerUserId?: string | null;
      paramsHash?: string;
      strategyHash?: string;
    };
    expect(persistedRecord).toMatchObject({
      ...identityBefore,
      name: "Recovered display name",
      displayAlias: "Recovered display alias",
    });
    expect(persistedRecord.renameAudit).toEqual([
      expect.objectContaining({ field: "displayAlias", from: null, to: "Recovered display alias" }),
      expect.objectContaining({ field: "name", from: "Display metadata recovery fixture", to: "Recovered display name" }),
    ]);

    vi.restoreAllMocks();
    const recovered = getStrategyById(created.id);
    expect(recovered).toMatchObject({
      ...identityBefore,
      name: "Recovered display name",
      displayAlias: "Recovered display alias",
    });
    const repairedIndex = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
      strategies?: Array<Record<string, unknown>>;
    };
    expect(repairedIndex.strategies?.filter((row) => row.id === created.id)).toEqual([
      expect.objectContaining({
        id: created.id,
        name: "Recovered display name",
        paramsHash: created.paramsHash,
        strategyHash: created.strategyHash,
      }),
    ]);

    const retried = updateStrategyDisplayMeta(created.id, patch);
    expect(retried).toMatchObject({
      ...identityBefore,
      name: "Recovered display name",
      displayAlias: "Recovered display alias",
    });
    expect(retried.renameAudit).toEqual(persistedRecord.renameAudit);
    expect(getStrategyById(created.id)?.renameAudit).toEqual(persistedRecord.renameAudit);
  });

  it("replays the exact display-meta request after an uncertain commit without changing its revision again", () => {
    const created = createStrategy({
      name: "Display metadata exact retry fixture",
      ownerUserId: "display-meta-exact-retry-owner",
    });
    createdIds.push(created.id);
    const root = getStrategiesRoot();
    const indexPath = path.join(root, "index.json");
    const strategyPath = path.join(root, `${created.id}.json`);
    const expectedRevision = computeStrategyRevision(created);
    const realRename = fs.renameSync;
    let failedIndexWrite = false;
    vi.spyOn(fs, "renameSync").mockImplementation(((source, target) => {
      if (!failedIndexWrite && String(target) === indexPath) {
        failedIndexWrite = true;
        throw new Error("isolated exact-retry index failure");
      }
      return realRename(source as never, target as never);
    }) as typeof fs.renameSync);

    const patch = { displayAlias: "Recovered alias" };
    expect(() => updateStrategyDisplayMeta(created.id, patch, expectedRevision))
      .toThrow(StrategyWriteOutcomeUnknownError);
    vi.restoreAllMocks();

    const persistedBeforeRetry = fs.readFileSync(strategyPath, "utf8");
    const retried = updateStrategyDisplayMeta(created.id, patch, expectedRevision);
    expect(retried.displayAlias).toBe("Recovered alias");
    expect(retried.renameAudit).toEqual([
      expect.objectContaining({ field: "displayAlias", from: null, to: "Recovered alias" }),
    ]);
    expect(fs.readFileSync(strategyPath, "utf8")).toBe(persistedBeforeRetry);
    expect(() => updateStrategyDisplayMeta(
      created.id,
      { displayAlias: "Different stale alias" },
      expectedRevision,
    )).toThrow(StrategySaveConflictError);
  });

  it("rolls back last-Backtest metadata when the strategy index write fails", () => {
    const created = createStrategy({
      name: "Last Backtest rollback fixture",
      ownerUserId: "last-backtest-rollback-owner",
    });
    createdIds.push(created.id);
    const root = getStrategiesRoot();
    const indexPath = path.join(root, "index.json");
    const strategyPath = path.join(root, `${created.id}.json`);
    const indexBefore = fs.readFileSync(indexPath, "utf8");
    const strategyBefore = fs.readFileSync(strategyPath, "utf8");
    const realRename = fs.renameSync;
    let failedIndexWrite = false;
    vi.spyOn(fs, "renameSync").mockImplementation(((source, target) => {
      if (!failedIndexWrite && String(target) === indexPath) {
        failedIndexWrite = true;
        throw new Error("isolated last-Backtest index failure");
      }
      return realRename(source as never, target as never);
    }) as typeof fs.renameSync);

    expect(() => updateStrategyLastBacktest(created.id, {
      totalReturn: 0.12,
      mdd: -0.08,
      trades: 14,
      winRate: 0.57,
    })).toThrow("isolated last-Backtest index failure");
    expect(failedIndexWrite).toBe(true);
    expect(fs.readFileSync(indexPath, "utf8")).toBe(indexBefore);
    expect(fs.readFileSync(strategyPath, "utf8")).toBe(strategyBefore);
    expect(getStrategyById(created.id)).not.toHaveProperty("lastBacktest");
  });

  it("repairs a canonical parameter-save index failure on read and exact retry", () => {
    const created = createStrategy({
      name: "Canonical save recovery fixture",
      ownerUserId: "canonical-save-recovery-owner",
      strategyType: "safe_params",
    });
    createdIds.push(created.id);
    const root = getStrategiesRoot();
    const indexPath = path.join(root, "index.json");
    const strategyPath = path.join(root, `${created.id}.json`);
    const indexBefore = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
      strategies?: Array<Record<string, unknown>>;
    };
    const initialRow = indexBefore.strategies?.find((row) => row.id === created.id);
    expect(initialRow).toMatchObject({ paramsHash: created.paramsHash, strategyHash: created.strategyHash });
    const nextParams = { ...created.params, ema_fast: created.params.ema_fast + 1 };
    const expectedParamsHash = computeParamsHash(nextParams);
    const realRename = fs.renameSync;
    let failedIndexWrite = false;
    vi.spyOn(fs, "renameSync").mockImplementation(((source, target) => {
      if (!failedIndexWrite && String(target) === indexPath) {
        failedIndexWrite = true;
        throw new Error("isolated canonical-save index failure");
      }
      return realRename(source as never, target as never);
    }) as typeof fs.renameSync);

    expect(() => saveStrategy(created.id, { params: nextParams })).toThrow(StrategyWriteOutcomeUnknownError);
    expect(failedIndexWrite).toBe(true);
    const persistedAfterFailure = JSON.parse(fs.readFileSync(strategyPath, "utf8")) as {
      id?: string;
      ownerUserId?: string | null;
      params?: Record<string, unknown>;
      paramsHash?: string;
      strategyHash?: string;
    };
    expect(persistedAfterFailure).toMatchObject({
      id: created.id,
      ownerUserId: "canonical-save-recovery-owner",
      params: nextParams,
      paramsHash: expectedParamsHash,
    });
    expect(persistedAfterFailure.strategyHash).not.toBe(created.strategyHash);
    const indexStillOld = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
      strategies?: Array<Record<string, unknown>>;
    };
    expect(indexStillOld.strategies?.find((row) => row.id === created.id))
      .toMatchObject({ paramsHash: created.paramsHash, strategyHash: created.strategyHash });

    vi.restoreAllMocks();
    const recovered = getStrategyById(created.id);
    expect(recovered).toMatchObject({
      id: created.id,
      ownerUserId: "canonical-save-recovery-owner",
      params: nextParams,
      paramsHash: expectedParamsHash,
      strategyHash: persistedAfterFailure.strategyHash,
    });
    const indexAfterRecovery = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
      strategies?: Array<Record<string, unknown>>;
    };
    expect(indexAfterRecovery.strategies?.filter((row) => row.id === created.id)).toEqual([
      expect.objectContaining({
        id: created.id,
        paramsHash: expectedParamsHash,
        strategyHash: persistedAfterFailure.strategyHash,
      }),
    ]);

    const retried = saveStrategy(created.id, { params: nextParams });
    expect(retried).toMatchObject({
      id: created.id,
      ownerUserId: "canonical-save-recovery-owner",
      params: nextParams,
      paramsHash: expectedParamsHash,
      strategyHash: persistedAfterFailure.strategyHash,
    });
    expect(getStrategyById(created.id)?.strategyHash).toBe(persistedAfterFailure.strategyHash);
  });

  it("does not overwrite an existing strategy file missing from the index", () => {
    const orphanId = "demo_strategy_orphan_preserve";
    const orphanPath = path.join(getStrategiesRoot(), `${orphanId}.json`);
    const orphanContents = JSON.stringify({ preserved: "pre-existing record" });
    fs.writeFileSync(orphanPath, orphanContents, "utf8");

    expect(() =>
      createStrategy({ id: orphanId, name: "Must not overwrite" }),
    ).toThrow("이미 존재하는 전략 ID입니다.");
    expect(fs.readFileSync(orphanPath, "utf8")).toBe(orphanContents);
    expect(listStrategies()).toHaveLength(0);
  });

  it("reconciles a valid strategy file left outside a non-empty index after interruption", () => {
    const indexed = createStrategy({ name: "Indexed recovery fixture" });
    const orphan = createStrategy({ name: "Orphan recovery fixture" });
    createdIds.push(indexed.id, orphan.id);
    const indexPath = path.join(getStrategiesRoot(), "index.json");
    const index = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
      version: number;
      updatedAt: string;
      strategies: Array<Record<string, unknown>>;
    };
    fs.writeFileSync(
      indexPath,
      JSON.stringify({
        ...index,
        strategies: index.strategies.filter((row) => row.id !== orphan.id),
      }, null, 2),
      "utf8",
    );
    const orphanBytes = fs.readFileSync(
      path.join(getStrategiesRoot(), `${orphan.id}.json`),
      "utf8",
    );

    const recovered = ensureStrategyStore();
    const repairedIndex = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
      strategies: Array<{ id: string }>;
    };

    expect(recovered.map((strategy) => strategy.id).sort()).toEqual([indexed.id, orphan.id].sort());
    expect(repairedIndex.strategies.map((row) => row.id).sort()).toEqual([indexed.id, orphan.id].sort());
    expect(fs.readFileSync(path.join(getStrategiesRoot(), `${orphan.id}.json`), "utf8")).toBe(orphanBytes);
  });

  it("deduplicates repeated strategy IDs in a corrupted index", () => {
    const strategy = createStrategy({ name: "Duplicate index row fixture" });
    createdIds.push(strategy.id);
    const indexPath = path.join(getStrategiesRoot(), "index.json");
    const index = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
      version: number;
      updatedAt: string;
      strategies: Array<Record<string, unknown>>;
    };
    const row = index.strategies.find((candidate) => candidate.id === strategy.id)!;
    fs.writeFileSync(indexPath, JSON.stringify({
      ...index,
      strategies: [...index.strategies, { ...row }],
    }, null, 2), "utf8");

    const repaired = ensureStrategyStore();
    const repairedIndex = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
      strategies: Array<{ id: string }>;
    };
    expect(repaired.filter((candidate) => candidate.id === strategy.id)).toHaveLength(1);
    expect(repairedIndex.strategies.filter((candidate) => candidate.id === strategy.id)).toHaveLength(1);
  });

  it("fails closed when a strategy file identity disagrees with its indexed path", () => {
    const first = createStrategy({ name: "Path identity first" });
    const second = createStrategy({ name: "Path identity second" });
    createdIds.push(first.id, second.id);
    const firstPath = path.join(getStrategiesRoot(), `${first.id}.json`);
    const indexPath = path.join(getStrategiesRoot(), "index.json");
    const originalIndex = fs.readFileSync(indexPath, "utf8");
    const firstBytes = fs.readFileSync(firstPath, "utf8");
    const secondBytes = fs.readFileSync(path.join(getStrategiesRoot(), `${second.id}.json`), "utf8");
    fs.writeFileSync(firstPath, secondBytes, "utf8");

    expect(() => ensureStrategyStore()).toThrow(/전략 파일 고유번호가 저장 경로와 일치하지 않습니다/);
    expect(fs.readFileSync(indexPath, "utf8")).toBe(originalIndex);
    expect(fs.existsSync(firstPath)).toBe(true);
    expect(fs.existsSync(path.join(getStrategiesRoot(), `${second.id}.json`))).toBe(true);
    fs.writeFileSync(firstPath, firstBytes, "utf8");
  });

  it("preserves an index with an unsupported schema version instead of silently downgrading it", () => {
    const strategy = createStrategy({ name: "Future index schema fixture" });
    createdIds.push(strategy.id);
    const indexPath = path.join(getStrategiesRoot(), "index.json");
    const originalBytes = fs.readFileSync(indexPath, "utf8");
    const index = JSON.parse(fs.readFileSync(indexPath, "utf8")) as Record<string, unknown>;
    const futureIndex = {
      ...index,
      version: 2,
      futureMetadata: { migrationMarker: "preserve-me" },
    };
    const futureBytes = JSON.stringify(futureIndex, null, 2);
    fs.writeFileSync(indexPath, futureBytes, "utf8");

    try {
      expect(() => saveStrategy(strategy.id, { name: "Must not downgrade index" })).toThrow(/지원하지 않는 전략 인덱스 버전/);
      expect(fs.readFileSync(indexPath, "utf8")).toBe(futureBytes);
    } finally {
      fs.writeFileSync(indexPath, originalBytes, "utf8");
    }
  });

  it("does not expose a corrupted indexed strategy record as an empty library", () => {
    const healthy = createStrategy({ name: "Healthy record beside corrupt record" });
    const corrupted = createStrategy({ name: "Corrupted record should remain visible as an error" });
    createdIds.push(healthy.id, corrupted.id);
    const indexPath = path.join(getStrategiesRoot(), "index.json");
    const indexBefore = fs.readFileSync(indexPath, "utf8");
    const corruptedPath = path.join(getStrategiesRoot(), `${corrupted.id}.json`);
    const originalCorruptedRecord = fs.readFileSync(corruptedPath, "utf8");
    const damagedRecord = "{corrupt-json";
    fs.writeFileSync(corruptedPath, damagedRecord, "utf8");
    try {
      expect(() => listStrategies()).toThrow(/전략 저장 파일을 읽을 수 없어 전체 목록을 안전하게 제공할 수 없습니다/);
      expect(fs.readFileSync(indexPath, "utf8")).toBe(indexBefore);
      expect(fs.existsSync(path.join(getStrategiesRoot(), `${healthy.id}.json`))).toBe(true);
      expect(fs.readFileSync(corruptedPath, "utf8")).toBe(damagedRecord);
    } finally {
      fs.writeFileSync(corruptedPath, originalCorruptedRecord, "utf8");
    }
  });

  it("removes missing-record rows from the index during store repair", () => {
    const kept = createStrategy({ name: "Missing file recovery fixture kept" });
    const missing = createStrategy({ name: "Missing file recovery fixture absent" });
    createdIds.push(kept.id, missing.id);
    fs.unlinkSync(path.join(getStrategiesRoot(), `${missing.id}.json`));

    const repaired = ensureStrategyStore();
    const index = JSON.parse(fs.readFileSync(path.join(getStrategiesRoot(), "index.json"), "utf8")) as {
      strategies: Array<{ id: string }>;
    };

    expect(repaired.map((strategy) => strategy.id)).toEqual([kept.id]);
    expect(index.strategies.map((row) => row.id)).toEqual([kept.id]);
  });

  it("copy creates editable strategy with new hash", () => {
    const source = createStrategy({ name: "Persist Base" });
    createdIds.push(source.id);
    const copy = copyStrategy(source.id, "SAFE_copy_test");
    createdIds.push(copy.id);
    expect(copy.locked).toBe(false);
    expect(copy.id).not.toBe(RETIRED_SAFE_STRATEGY_ID);
    const edited = saveStrategy(copy.id, {
      params: { ...copy.params, ema_fast: copy.params.ema_fast + 1 }
    });
    expect(edited.paramsHash).not.toBe(source.paramsHash);
    expect(edited.paramsHash).toBe(computeParamsHash(edited.params));
  });

  it("retired SAFE cannot be saved as a store identity", () => {
    expect(getStrategyById(RETIRED_SAFE_STRATEGY_ID)).toBeUndefined();
    expect(() => saveStrategy(RETIRED_SAFE_STRATEGY_ID, { name: "hacked" })).toThrow();
  });

  it("can set paper active strategy without SAFE fallback", () => {
    const source = createStrategy({ name: "Paper Source" });
    createdIds.push(source.id);
    const copy = copyStrategy(source.id);
    createdIds.push(copy.id);
    const active = setPaperActiveStrategy(copy.id);
    expect(active.paperActive).toBe(true);
    const list = listStrategies();
    expect(list.find((s) => s.id === copy.id)?.paperActive).toBe(true);
    expect(list.filter((s) => s.paperActive).length).toBe(1);
    expect(getPaperActiveStrategy()?.id).toBe(copy.id);
  });
});

describe("backtestRunner", () => {
  it("runs configured backtest without live orders", async () => {
    const { cleanup } = installIsolatedStrategyStore();
    try {
      ensureStrategyStore();
      const source = createStrategy({ name: "Backtest Source" });
      const result = await runConfiguredBacktest({
        strategyId: source.id,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromOpenTime: Date.parse("2026-01-01T00:00:00.000Z"),
        toOpenTime: Date.parse("2026-01-08T00:00:00.000Z"),
        balance: 10000,
        feeRate: 0.0004,
        slippageRate: 0.0002,
        fundingRate: 0.0001,
        applyFunding: false,
        applySpread: false,
        spreadRate: 0,
        costStressMultipliers: [1, 1.5, 2],
        costGuardK: 3,
        dataMode: "synthetic-test",
      });
      expect(result.report.validation.noRealOrders).toBe(true);
      expect(result.report.costStress?.length).toBe(3);
      expect(result.report.strategyHash).toHaveLength(64);
      expect(result.report.dataSource).toBe("synthetic-test");
      expect(result.candles.length).toBe(result.report.candleCount);
    } finally {
      cleanup();
    }
  });
});
