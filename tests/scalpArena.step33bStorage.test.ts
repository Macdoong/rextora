import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { evaluateShadowResearch } from "../src/lib/rextora/scalpArenaResearch/shadowEvaluation";
import {
  __resetShadowResearchStoreForTests,
  claimShadowRun,
  exportShadowArchiveDay,
  importLegacyShadowJson,
  previewExpiredShadowRuns,
  pruneExpiredShadowRuns,
  readPendingShadowOutcomes,
  readShadowResearchState,
  saveShadowBatch,
  saveShadowRun,
  shadowResearchStoreByteCount,
  shadowResearchStoreCapacity,
  shadowResearchStoreLimits,
  shadowResearchStorePath,
  shadowResearchStoreRawBytesByRecord,
  verifyShadowArchiveDay,
  type ShadowCollectorRun,
  type ShadowDirectionLabelRecord,
  type ShadowMarketOutcomeRecord,
  type ShadowResearchSnapshotRow,
} from "../src/lib/rextora/scalpArenaResearch/shadowResearchStore";

const base = 1_900_000_000_000;

function makeRun(overrides: Partial<ShadowCollectorRun> = {}): ShadowCollectorRun {
  return {
    id: "step33b-run",
    schemaVersion: 2,
    state: "running",
    symbols: ["BTCUSDT"],
    samplingIntervalMs: 1_000,
    maxSamples: 5_000,
    retentionDays: 30,
    sampleCount: 0,
    startedAt: base,
    updatedAt: base,
    stoppedAt: null,
    ownerId: "owner-a",
    leaseUntil: base + 30_000,
    costAssumptions: { source: "explicit_research_assumption", commissionBpsPerSide: 2, additionalSlippageBpsPerSide: 1, latencyCostBpsRoundTrip: 1, fundingHandling: "observed_settlements_only" },
    candidateDModel: null,
    statusReason: null,
    storageBudgetBytes: 64 * 1024 * 1024,
    minimumFreeBytes: 1024 * 1024,
    maxPendingEvaluations: 10_000,
    ...overrides,
  };
}

function snapshotRow(index: number, runId = "step33b-run", blob = "", symbol = "BTCUSDT"): ShadowResearchSnapshotRow {
  const observedAt = base + index * 1_000;
  return {
    id: runId + ":" + index + ":" + symbol,
    runId,
    symbol,
    observedAt,
    featureVersion: "arena-market-features-v1",
    candidateScores: [
      { candidateId: "A-orderflow", version: "candidate-a-orderflow-v1", score: 0.4, direction: "long", status: "scored", reason: null },
      { candidateId: "B-momentum", version: "candidate-b-momentum-v1", score: -0.3, direction: "short", status: "scored", reason: null },
      { candidateId: "C-composite", version: "candidate-c-normalized-composite-v1", score: 0, direction: "wait", status: "scored", reason: null },
      { candidateId: "D-logistic", version: "candidate-d-regularized-logistic-v1", score: null, direction: "wait", status: "deferred", reason: "not trained" },
    ],
    legacyObservation: { score: null, direction: null, status: "insufficient_inputs", reasons: [] },
    snapshot: { symbol, observedAt, bid: 100, ask: 100.1, extraFixtureBlob: blob } as unknown as ShadowResearchSnapshotRow["snapshot"],
  };
}

function marketOutcome(index: number, runId = "step33b-run", horizonSeconds: 5 | 15 | 30 | 60 | 120 = 5): ShadowMarketOutcomeRecord {
  const row = snapshotRow(index, runId);
  return {
    id: row.id + ":market-outcome:" + horizonSeconds,
    runId,
    snapshotId: row.id,
    symbol: "BTCUSDT",
    horizonSeconds,
    entryAt: row.observedAt,
    targetAt: row.observedAt + horizonSeconds * 1_000,
    entryBid: 100,
    entryAsk: 100.1,
    commissionBpsPerSide: 2,
    additionalSlippageBpsPerSide: 1,
    latencyCostBpsRoundTrip: 1,
    fundingCoverageAvailableAtEntry: true,
    fundingSettlementsAtEntry: [],
    state: "pending",
    outcomeAt: null,
    exitBid: null,
    exitAsk: null,
    grossLongReturn: null,
    grossShortReturn: null,
    executionCostBps: null,
    fundingLongCostBps: null,
    fundingShortCostBps: null,
    netLongReturn: null,
    netShortReturn: null,
    integrity: "unresolved",
    reason: null,
  };
}

function directionLabel(index: number, runId = "step33b-run"): ShadowDirectionLabelRecord {
  const row = snapshotRow(index, runId);
  return {
    id: row.id + ":direction-label:60", runId, snapshotId: row.id, symbol: row.symbol,
    horizonSeconds: 60, entryAt: row.observedAt, targetAt: row.observedAt + 60_000, entryBid: 100, entryAsk: 100.1,
    featureVector: [0.1, 0.2, 0.3],
    costAssumptions: { source: "explicit_research_assumption", commissionBpsPerSide: 2, additionalSlippageBpsPerSide: 1, latencyCostBpsRoundTrip: 1, fundingHandling: "observed_settlements_only" },
    fundingCoverageAvailableAtEntry: true, fundingSettlementsAtEntry: [], state: "pending", outcomeAt: null,
    longNetReturn: null, shortNetReturn: null, direction: null, integrity: "unresolved", reason: null,
  };
}

describe("STEP 33-B indexed SQLite shadow research storage", () => {
  let root = "";
  let previousRoot: string | undefined;
  let previousMaximum: string | undefined;
  let previousMinimum: string | undefined;

  beforeEach(() => {
    previousRoot = process.env.REXTORA_DATA_DIR;
    previousMaximum = process.env.REXTORA_SHADOW_MAX_STORAGE_BYTES;
    previousMinimum = process.env.REXTORA_SHADOW_MIN_FREE_BYTES;
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-step33b-store-"));
    process.env.REXTORA_DATA_DIR = root;
    delete process.env.REXTORA_SHADOW_MAX_STORAGE_BYTES;
    delete process.env.REXTORA_SHADOW_MIN_FREE_BYTES;
  });

  afterEach(() => {
    if (previousRoot === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousRoot;
    if (previousMaximum === undefined) delete process.env.REXTORA_SHADOW_MAX_STORAGE_BYTES;
    else process.env.REXTORA_SHADOW_MAX_STORAGE_BYTES = previousMaximum;
    if (previousMinimum === undefined) delete process.env.REXTORA_SHADOW_MIN_FREE_BYTES;
    else process.env.REXTORA_SHADOW_MIN_FREE_BYTES = previousMinimum;
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it("stores more than the old 2,000-row ceiling with indexed chronological bounded reads", () => {
    const run = makeRun({ maxSamples: 2_105, maxPendingEvaluations: 20_000, storageBudgetBytes: 64 * 1024 * 1024 });
    saveShadowRun(run);
    for (let offset = 0; offset < 2_105; offset += 250) {
      const end = Math.min(2_105, offset + 250);
      const snapshots = Array.from({ length: end - offset }, (_, index) => snapshotRow(offset + index));
      const outcomes = snapshots.flatMap((row, index) => [5, 15, 30, 60, 120].map((horizon) => marketOutcome(offset + index, run.id, horizon as 5 | 15 | 30 | 60 | 120)));
      saveShadowBatch(snapshots, outcomes);
    }
    const state = readShadowResearchState({ maxSnapshots: 5 });
    expect(state.totalSnapshotCount).toBe(2_105);
    expect(state.totalSharedOutcomeCount).toBe(2_105 * 5);
    expect(state.snapshots).toHaveLength(5);
    expect(state.snapshots.map((row) => row.observedAt)).toEqual([2_100, 2_101, 2_102, 2_103, 2_104].map((i) => base + i * 1_000));
    expect(state.evaluationTruncated).toBe(true);
    expect(state.sharedOutcomes).toHaveLength(25);
    expect(state.outcomes).toHaveLength(50);
    expect(new Set(state.outcomes.map((row) => row.id)).size).toBe(50);
    expect(shadowResearchStoreLimits.MAX_SNAPSHOTS).toBeGreaterThan(2_000);
    const sizes = shadowResearchStoreRawBytesByRecord();
    expect(sizes.snapshotCount).toBe(2_105);
    expect(sizes.sharedOutcomeCount).toBe(2_105 * 5);
    expect(shadowResearchStoreByteCount()).toBeGreaterThan(0);
    expect(shadowResearchStorePath()).toContain("research-v2.sqlite");
  });

  it("retrieves snapshots by symbol and UTC day using the indexed time partition", () => {
    const run = makeRun({ maxSamples: 10 });
    saveShadowRun(run);
    const rows = [snapshotRow(1, run.id), snapshotRow(2, run.id, "", "ETHUSDT"), snapshotRow(3, run.id)];
    saveShadowBatch(rows, []);
    const dayUtc = new Date(rows[0]!.observedAt).toISOString().slice(0, 10);

    const eth = readShadowResearchState({ symbol: "ethusdt", maxSnapshots: 10 });
    expect(eth.totalSnapshotCount).toBe(1);
    expect(eth.snapshots.map((row) => row.symbol)).toEqual(["ETHUSDT"]);
    const day = readShadowResearchState({ dayUtc, maxSnapshots: 10 });
    expect(day.totalSnapshotCount).toBe(3);
    expect(day.snapshots.map((row) => row.observedAt)).toEqual(rows.map((row) => row.observedAt));
    expect(() => readShadowResearchState({ dayUtc: "2030-99-99" })).toThrow("ARENA_SHADOW_INVALID_UTC_DAY");
  });

  it("rejects duplicate snapshots and market outcomes and survives connection restart", () => {
    const run = makeRun();
    saveShadowRun(run);
    const snapshot = snapshotRow(1);
    const outcome = marketOutcome(1);
    saveShadowBatch([snapshot], [outcome], [directionLabel(1)]);
    saveShadowBatch([snapshot], [outcome], [directionLabel(1)]);
    expect(readShadowResearchState().totalSnapshotCount).toBe(1);
    expect(readShadowResearchState().totalSharedOutcomeCount).toBe(1);
    expect(readPendingShadowOutcomes(run.id)).toHaveLength(1);
    const resolved: ShadowMarketOutcomeRecord = {
      ...outcome, state: "resolved", outcomeAt: outcome.targetAt, exitBid: 100.2, exitAsk: 100.3,
      grossLongReturn: 0.000999, grossShortReturn: -0.002996, executionCostBps: 6,
      fundingLongCostBps: 0, fundingShortCostBps: 0, netLongReturn: 0.000399, netShortReturn: -0.003596,
      integrity: "complete", reason: "resolved future quote",
    };
    saveShadowBatch([], [], [], [resolved], [{ ...directionLabel(1), state: "resolved", outcomeAt: outcome.targetAt, longNetReturn: 0.000399, shortNetReturn: -0.003596, direction: "wait", integrity: "complete" }]);
    const reopened = readShadowResearchState();
    expect(reopened.sharedOutcomes[0]).toMatchObject({ state: "resolved", netLongReturn: 0.000399 });
    expect(reopened.outcomes.map((row) => row.direction).sort()).toEqual(["long", "short"]);
    expect(readPendingShadowOutcomes(run.id)).toHaveLength(0);
    expect(shadowResearchStoreCapacity()).toMatchObject({ schemaVersion: 2, storageMode: "sqlite-wal", snapshotCount: 1, sharedOutcomeCount: 1, resolvedOutcomeCount: 1 });
  });

  it("claims a single active run across independent store calls", () => {
    const first = makeRun({ id: "lease-run", ownerId: "runtime-a" });
    const second = { ...first, ownerId: "runtime-b" };
    expect(claimShadowRun(first)).toBe(true);
    expect(claimShadowRun(second)).toBe(false);
    expect(readShadowResearchState().runs).toHaveLength(1);
  });

  it("previews retention before an explicit prune and never removes active or unexpired runs", () => {
    const now = base + 100 * 24 * 60 * 60_000;
    const expired = makeRun({ id: "expired-run", state: "completed", updatedAt: now - 31 * 24 * 60 * 60_000, leaseUntil: null, ownerId: null });
    const recent = makeRun({ id: "recent-run", state: "completed", updatedAt: now, leaseUntil: null, ownerId: null });
    const active = makeRun({ id: "active-run", state: "running", updatedAt: now - 90 * 24 * 60 * 60_000, leaseUntil: now + 30_000 });
    saveShadowRun(expired);
    saveShadowRun(recent);
    saveShadowRun(active);
    saveShadowBatch([snapshotRow(1, expired.id)], []);
    saveShadowBatch([snapshotRow(2, recent.id)], []);
    saveShadowBatch([snapshotRow(3, active.id)], []);

    expect(previewExpiredShadowRuns(now)).toEqual({ eligibleRunCount: 1, eligibleSnapshotCount: 1 });
    expect(readShadowResearchState().totalSnapshotCount).toBe(3);
    expect(pruneExpiredShadowRuns(now)).toEqual({ removedRunCount: 1, removedSnapshotCount: 1 });
    expect(readShadowResearchState().runs.map((run) => run.id).sort()).toEqual(["active-run", "recent-run"]);
    expect(readShadowResearchState().totalSnapshotCount).toBe(2);
  });

  it("archives matured date partitions with gzip and verifiable hashes without deleting the source", async () => {
    const run = makeRun({ id: "archive-run", state: "completed", leaseUntil: null, ownerId: null });
    saveShadowRun(run);
    const snapshot = snapshotRow(12, run.id);
    const pending = marketOutcome(12, run.id);
    saveShadowBatch([snapshot], [pending]);
    const dayUtc = new Date(snapshot.observedAt).toISOString().slice(0, 10);
    await expect(exportShadowArchiveDay(dayUtc)).rejects.toThrow("ARENA_SHADOW_ARCHIVE_HAS_PENDING_OUTCOMES");

    const resolved: ShadowMarketOutcomeRecord = {
      ...pending, state: "resolved", outcomeAt: pending.targetAt, exitBid: 100.2, exitAsk: 100.3,
      grossLongReturn: 0.000999, grossShortReturn: -0.002996, executionCostBps: 7,
      fundingLongCostBps: 0, fundingShortCostBps: 0, netLongReturn: 0.000299, netShortReturn: -0.003696,
      integrity: "complete", reason: null,
    };
    saveShadowBatch([], [], [directionLabel(12, run.id)], [resolved], [{
      ...directionLabel(12, run.id), state: "resolved", outcomeAt: pending.targetAt,
      longNetReturn: 0.000299, shortNetReturn: -0.003696, direction: "long", integrity: "complete", reason: null,
    }]);

    const exported = await exportShadowArchiveDay(dayUtc);
    expect(exported).toMatchObject({ exported: true, alreadyExists: false, manifest: { schemaVersion: 2, dayUtc } });
    expect(exported.manifest.recordCounts).toMatchObject({ run: 1, candidate_model: 4, snapshot: 1, shared_outcome: 1, direction_label: 1 });
    const archivePath = path.join(root, "scalp-arena-research", "shadow", exported.relativePath);
    const bytes = fs.readFileSync(archivePath);
    expect(gunzipSync(bytes).toString("utf8")).toContain("\"type\":\"snapshot\"");
    expect(await verifyShadowArchiveDay(dayUtc)).toMatchObject({ valid: true, manifest: { archiveSha256: createHash("sha256").update(bytes).digest("hex") } });
    expect(await exportShadowArchiveDay(dayUtc)).toMatchObject({ exported: false, alreadyExists: true });
    expect(readShadowResearchState().totalSnapshotCount).toBe(1);

    fs.appendFileSync(archivePath, Buffer.from("tampered"));
    expect(await verifyShadowArchiveDay(dayUtc)).toMatchObject({ valid: false, reason: "compressed_hash_mismatch" });
  });

  it("projects the frozen judgment baseline without changing the stored candidate scores", () => {
    saveShadowRun(makeRun());
    const snapshot = { ...snapshotRow(3), legacyObservation: { score: -0.2, direction: "short", status: "available" as const, reasons: [] } };
    saveShadowBatch([snapshot], [marketOutcome(3)]);
    const state = readShadowResearchState();
    expect(state.snapshots[0]?.candidateScores.map((row) => row.candidateId)).toEqual(["A-orderflow", "B-momentum", "C-composite", "D-logistic"]);
    expect(state.outcomes.map((row) => row.candidateId).sort()).toEqual(["A-orderflow", "B-momentum", "legacy-frozen"].sort());
    expect(state.outcomes.find((row) => row.candidateId === "legacy-frozen")).toMatchObject({ direction: "short", score: -0.2 });
  });

  it("counts frozen baseline signals from the captured legacy observation", () => {
    saveShadowRun(makeRun());
    const snapshot = { ...snapshotRow(4), legacyObservation: { score: -0.2, direction: "short", status: "available" as const, reasons: [] } };
    const pending = marketOutcome(4);
    saveShadowBatch([snapshot], [pending]);
    saveShadowBatch([], [], [], [{
      ...pending, state: "resolved", outcomeAt: pending.targetAt, exitBid: 99.8, exitAsk: 99.9,
      grossLongReturn: -0.002997, grossShortReturn: 0.001998, executionCostBps: 7,
      fundingLongCostBps: 0, fundingShortCostBps: 0, netLongReturn: -0.003697, netShortReturn: 0.001298,
      integrity: "complete", reason: null,
    }]);

    const state = readShadowResearchState();
    const result = evaluateShadowResearch({ snapshots: state.snapshots, outcomes: state.outcomes })
      .find((group) => group.candidateId === "legacy-frozen" && group.horizonSeconds === 5);
    expect(result).toMatchObject({
      candidateId: "legacy-frozen", eligibleSnapshots: 1, signalCount: 1, longSignals: 0,
      shortSignals: 1, resolvedCount: 1, gate: "INSUFFICIENT_EVIDENCE",
    });
  });

  it("rolls back a batch at the per-run storage budget and enforces minimum free space", () => {
    const run = makeRun({ id: "budget-run", storageBudgetBytes: 1_048_576, minimumFreeBytes: 1_048_576 });
    saveShadowRun(run);
    const huge = randomBytes(350_000).toString("hex");
    const rows = Array.from({ length: 4 }, (_, index) => snapshotRow(index, run.id, huge));
    expect(() => saveShadowBatch(rows, [])).toThrow("ARENA_SHADOW_STORAGE_BUDGET_REACHED");
    expect(readShadowResearchState().totalSnapshotCount).toBe(0);
    const highMinimum = makeRun({ id: "free-space-run", storageBudgetBytes: 10 * 1024 * 1024, minimumFreeBytes: 99_999_999_999_999 });
    saveShadowRun(highMinimum);
    expect(() => saveShadowBatch([snapshotRow(0, highMinimum.id)], [])).toThrow("ARENA_SHADOW_MINIMUM_FREE_SPACE_REACHED");
    expect(readShadowResearchState().totalSnapshotCount).toBe(0);
  });

  it("explicitly copies legacy JSON without mutating it and makes repeated import idempotent", () => {
    const directory = path.join(root, "scalp-arena-research", "shadow");
    fs.mkdirSync(directory, { recursive: true });
    const run = makeRun({ id: "legacy-run" });
    const legacyOutcome = {
      id: "legacy-outcome", runId: run.id, snapshotId: run.id + ":1:BTCUSDT", symbol: "BTCUSDT", candidateId: "A-orderflow",
      horizonSeconds: 5, direction: "long", score: 0.2, entryAt: base, targetAt: base + 5_000, entryBid: 100, entryAsk: 100.1,
      commissionBpsPerSide: 2, additionalSlippageBpsPerSide: 1, latencyCostBpsRoundTrip: 1, fundingCoverageAvailableAtEntry: true,
      fundingSettlementsAtEntry: [], state: "resolved", outcomeAt: base + 5_000, grossReturn: 0.001, executionCostBps: 6,
      fundingCostBps: 0, netReturn: 0.0004, integrity: "complete", reason: null,
    };
    const legacy = { schemaVersion: 1, updatedAt: base, runs: [run], snapshots: [snapshotRow(1, run.id)], outcomes: [legacyOutcome], labels: [] };
    const file = path.join(directory, "collector-state.json");
    const content = Buffer.from(JSON.stringify(legacy));
    fs.writeFileSync(file, content);
    const sourceHash = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    expect(importLegacyShadowJson()).toMatchObject({ imported: true, alreadyImported: false, counts: { runs: 1, snapshots: 1, outcomes: 1 } });
    expect(importLegacyShadowJson()).toMatchObject({ imported: false, alreadyImported: true });
    expect(createHash("sha256").update(fs.readFileSync(file)).digest("hex")).toBe(sourceHash);
    const imported = readShadowResearchState();
    expect(imported.snapshots).toHaveLength(1);
    expect(imported.outcomes).toMatchObject([{ id: "legacy-outcome", netReturn: 0.0004 }]);
  });
});
