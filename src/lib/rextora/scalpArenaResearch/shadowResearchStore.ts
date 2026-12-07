import fs from "node:fs";
import { createReadStream, createWriteStream } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip, gzipSync, gunzipSync } from "node:zlib";
import { assertTestStoreIsNotProduction } from "../storage/testStoreGuard";
import { rextoraDataRoot } from "../storage/runtimePaths";
import type { ArenaMarketResearchSnapshot } from "../scalpArena/marketHub";
import type { RegularizedLogisticDirectionModel, ShadowCandidateScore } from "./marketShadowModels";

export type ShadowCollectorState = "running" | "interrupted" | "stopped" | "completed" | "failed" | "paused";
export type ShadowOutcomeState = "pending" | "resolved" | "unresolved";

export interface ShadowCostAssumptions {
  source: "explicit_research_assumption";
  commissionBpsPerSide: number;
  additionalSlippageBpsPerSide: number;
  latencyCostBpsRoundTrip: number;
  fundingHandling: "observed_settlements_only";
}

export interface ShadowCollectorRun {
  id: string;
  schemaVersion: 1 | 2;
  state: ShadowCollectorState;
  symbols: string[];
  samplingIntervalMs: number;
  maxSamples: number;
  retentionDays: number;
  sampleCount: number;
  startedAt: number;
  updatedAt: number;
  stoppedAt: number | null;
  ownerId: string | null;
  leaseUntil: number | null;
  costAssumptions: ShadowCostAssumptions;
  candidateDModel: RegularizedLogisticDirectionModel | null;
  statusReason: string | null;
  storageBudgetBytes?: number;
  minimumFreeBytes?: number;
  maxPendingEvaluations?: number;
}

export interface ShadowResearchSnapshotRow {
  id: string;
  runId: string;
  symbol: string;
  observedAt: number;
  featureVersion: string;
  candidateScores: ShadowCandidateScore[];
  legacyObservation: { score: number | null; direction: string | null; status: "available" | "insufficient_inputs"; reasons: string[] };
  snapshot: ArenaMarketResearchSnapshot;
}

/** One future executable market observation shared by every candidate at a timestamp. */
export interface ShadowMarketOutcomeRecord {
  id: string;
  runId: string;
  snapshotId: string;
  symbol: string;
  horizonSeconds: 5 | 15 | 30 | 60 | 120;
  entryAt: number;
  targetAt: number;
  entryBid: number;
  entryAsk: number;
  commissionBpsPerSide: number;
  additionalSlippageBpsPerSide: number;
  latencyCostBpsRoundTrip: number;
  fundingCoverageAvailableAtEntry: boolean;
  fundingSettlementsAtEntry: Array<{ fundingTime: number; fundingRate: number }>;
  state: ShadowOutcomeState;
  outcomeAt: number | null;
  exitBid: number | null;
  exitAsk: number | null;
  grossLongReturn: number | null;
  grossShortReturn: number | null;
  executionCostBps: number | null;
  fundingLongCostBps: number | null;
  fundingShortCostBps: number | null;
  netLongReturn: number | null;
  netShortReturn: number | null;
  integrity: "complete" | "unresolved";
  reason: string | null;
}

/** Compatibility projection used by the existing candidate evaluation code. */
export interface ShadowOutcomeRecord {
  id: string;
  runId: string;
  snapshotId: string;
  symbol: string;
  candidateId: ShadowCandidateScore["candidateId"] | "legacy-frozen";
  horizonSeconds: 5 | 15 | 30 | 60 | 120;
  direction: "long" | "short";
  score: number;
  entryAt: number;
  targetAt: number;
  entryBid: number;
  entryAsk: number;
  commissionBpsPerSide: number;
  additionalSlippageBpsPerSide: number;
  latencyCostBpsRoundTrip: number;
  fundingCoverageAvailableAtEntry: boolean;
  fundingSettlementsAtEntry: Array<{ fundingTime: number; fundingRate: number }>;
  state: ShadowOutcomeState;
  outcomeAt: number | null;
  grossReturn: number | null;
  executionCostBps: number | null;
  fundingCostBps: number | null;
  netReturn: number | null;
  integrity: "complete" | "unresolved";
  reason: string | null;
}

export interface ShadowDirectionLabelRecord {
  id: string;
  runId: string;
  snapshotId: string;
  symbol: string;
  horizonSeconds: 5 | 15 | 30 | 60 | 120;
  entryAt: number;
  targetAt: number;
  entryBid: number;
  entryAsk: number;
  featureVector: number[];
  costAssumptions: ShadowCostAssumptions;
  fundingCoverageAvailableAtEntry: boolean;
  fundingSettlementsAtEntry: Array<{ fundingTime: number; fundingRate: number }>;
  state: ShadowOutcomeState;
  outcomeAt: number | null;
  longNetReturn: number | null;
  shortNetReturn: number | null;
  direction: "long" | "short" | "wait" | null;
  integrity: "complete" | "unresolved";
  reason: string | null;
}

export interface ShadowResearchState {
  schemaVersion: 2;
  updatedAt: number;
  runs: ShadowCollectorRun[];
  snapshots: ShadowResearchSnapshotRow[];
  sharedOutcomes: ShadowMarketOutcomeRecord[];
  /** Candidate-level, bounded projections. They are not stored redundantly for new rows. */
  outcomes: ShadowOutcomeRecord[];
  labels: ShadowDirectionLabelRecord[];
  totalSnapshotCount: number;
  totalSharedOutcomeCount: number;
  evaluationTruncated: boolean;
}

export interface ShadowResearchOverview {
  storageMode: "sqlite-wal";
  schemaVersion: 2;
  activePartitionCount: 1;
  storagePath: string;
  storageBytes: number;
  databaseBytes: number;
  walBytes: number;
  archiveBytes: number;
  availableBytes: number | null;
  maxStorageBytes: number;
  minimumFreeBytes: number;
  runCount: number;
  snapshotCount: number;
  sharedOutcomeCount: number;
  pendingOutcomeCount: number;
  resolvedOutcomeCount: number;
  unresolvedOutcomeCount: number;
  labelCount: number;
  legacyJsonAvailable: boolean;
  legacyJsonBytes: number;
}

const MAX_RUNS = 1_000;
const MAX_SNAPSHOTS_PER_RUN = 90_000;
const MAX_LEGACY_OUTCOMES = MAX_SNAPSHOTS_PER_RUN * 4 * 5;
const MAX_LABELS_PER_RUN = MAX_SNAPSHOTS_PER_RUN;
const MAX_STATE_BYTES = 512 * 1024 * 1024;
const DEFAULT_RUN_STORAGE_BUDGET_BYTES = 64 * 1024 * 1024;
const DEFAULT_MINIMUM_FREE_BYTES = 1024 * 1024 * 1024;
const DEFAULT_MAX_PENDING_EVALUATIONS = 10_000;
const MAX_PENDING_EVALUATIONS = 50_000;
const MAX_READ_SNAPSHOTS = 5_000;
const MAX_TRAINING_LABELS = 10_000;
const ROOT = () => path.join(rextoraDataRoot(), "scalp-arena-research", "shadow");
const DB_FILE = () => path.join(ROOT(), "research-v2.sqlite");
const LEGACY_FILE = () => path.join(ROOT(), "collector-state.json");
const empty = (): ShadowResearchState => ({ schemaVersion: 2, updatedAt: Date.now(), runs: [], snapshots: [], sharedOutcomes: [], outcomes: [], labels: [], totalSnapshotCount: 0, totalSharedOutcomeCount: 0, evaluationTruncated: false });

function envBytes(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export const shadowResearchStoreLimits = Object.freeze({
  MAX_RUNS,
  MAX_SNAPSHOTS: MAX_SNAPSHOTS_PER_RUN,
  MAX_OUTCOMES: MAX_LEGACY_OUTCOMES,
  MAX_LABELS: MAX_LABELS_PER_RUN,
  MAX_STATE_BYTES,
  DEFAULT_RUN_STORAGE_BUDGET_BYTES,
  DEFAULT_MINIMUM_FREE_BYTES,
  DEFAULT_MAX_PENDING_EVALUATIONS,
  MAX_PENDING_EVALUATIONS,
  MAX_READ_SNAPSHOTS,
  MAX_TRAINING_LABELS,
});

export function shadowResearchGlobalMaxStorageBytes(): number { return envBytes("REXTORA_SHADOW_MAX_STORAGE_BYTES", MAX_STATE_BYTES); }
export function shadowResearchGlobalMinimumFreeBytes(): number { return envBytes("REXTORA_SHADOW_MIN_FREE_BYTES", DEFAULT_MINIMUM_FREE_BYTES); }

function assertSQLiteRuntime(): void {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if ((major ?? 0) < 22 || ((major ?? 0) === 22 && (minor ?? 0) < 13)) {
    throw new Error("ARENA_SHADOW_SQLITE_RUNTIME_REQUIRES_NODE_22_13_OR_NEWER");
  }
}

function encode(value: unknown): Buffer { return gzipSync(Buffer.from(JSON.stringify(value), "utf8"), { level: 1 }); }
function decode<T>(value: Uint8Array | string): T {
  const text = typeof value === "string" ? value : gunzipSync(Buffer.from(value)).toString("utf8");
  return JSON.parse(text) as T;
}

function openDb(): DatabaseSync {
  assertSQLiteRuntime();
  const file = DB_FILE();
  assertTestStoreIsNotProduction(file);
  fs.mkdirSync(ROOT(), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout=10000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA auto_vacuum=INCREMENTAL;");
    db.exec(`PRAGMA max_page_count=${Math.max(1, Math.floor(envBytes("REXTORA_SHADOW_MAX_STORAGE_BYTES", MAX_STATE_BYTES) / 4096))};`);
    initializeSchema(db);
    return db;
  } catch (error) { db.close(); throw error; }
}

function withDb<T>(work: (db: DatabaseSync) => T): T {
  const db = openDb();
  try { return work(db); } finally { db.close(); }
}

async function withDbAsync<T>(work: (db: DatabaseSync) => Promise<T>): Promise<T> {
  const db = openDb();
  try { return await work(db); } finally { db.close(); }
}

function initializeSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS store_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS collector_runs(
      id TEXT PRIMARY KEY, state TEXT NOT NULL, started_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      lease_until INTEGER, owner_id TEXT, retention_days INTEGER NOT NULL, payload TEXT NOT NULL,
      payload_bytes INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS shadow_runs_state_lease ON collector_runs(state, lease_until);
    CREATE INDEX IF NOT EXISTS shadow_runs_started ON collector_runs(started_at);
    CREATE TABLE IF NOT EXISTS snapshots(
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL, symbol TEXT NOT NULL, observed_at INTEGER NOT NULL,
      feature_version TEXT NOT NULL, day_utc TEXT NOT NULL, payload BLOB NOT NULL, raw_bytes INTEGER NOT NULL,
      stored_bytes INTEGER NOT NULL, UNIQUE(run_id, symbol, observed_at),
      FOREIGN KEY(run_id) REFERENCES collector_runs(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS shadow_snapshot_symbol_time ON snapshots(symbol, observed_at, run_id);
    CREATE INDEX IF NOT EXISTS shadow_snapshot_run_time ON snapshots(run_id, observed_at);
    CREATE INDEX IF NOT EXISTS shadow_snapshot_day_symbol_time ON snapshots(day_utc, symbol, observed_at DESC);
    CREATE TABLE IF NOT EXISTS shared_outcomes(
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL, snapshot_id TEXT NOT NULL, symbol TEXT NOT NULL,
      horizon_seconds INTEGER NOT NULL, entry_at INTEGER NOT NULL, target_at INTEGER NOT NULL,
      state TEXT NOT NULL, outcome_at INTEGER, payload BLOB NOT NULL, raw_bytes INTEGER NOT NULL,
      stored_bytes INTEGER NOT NULL, UNIQUE(run_id, snapshot_id, horizon_seconds),
      FOREIGN KEY(run_id) REFERENCES collector_runs(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS shadow_outcome_symbol_target ON shared_outcomes(symbol, target_at, state);
    CREATE INDEX IF NOT EXISTS shadow_outcome_run_state ON shared_outcomes(run_id, state, target_at);
    CREATE INDEX IF NOT EXISTS shadow_outcome_snapshot ON shared_outcomes(snapshot_id, horizon_seconds);
    CREATE TABLE IF NOT EXISTS candidate_models(
      run_id TEXT NOT NULL, candidate_id TEXT NOT NULL, model_version TEXT NOT NULL,
      model_payload BLOB NOT NULL, first_seen_at INTEGER NOT NULL,
      PRIMARY KEY(run_id, candidate_id, model_version),
      FOREIGN KEY(run_id) REFERENCES collector_runs(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS direction_labels(
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL, snapshot_id TEXT NOT NULL, symbol TEXT NOT NULL,
      horizon_seconds INTEGER NOT NULL, entry_at INTEGER NOT NULL, target_at INTEGER NOT NULL,
      state TEXT NOT NULL, payload BLOB NOT NULL, raw_bytes INTEGER NOT NULL, stored_bytes INTEGER NOT NULL,
      FOREIGN KEY(run_id) REFERENCES collector_runs(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS shadow_label_train ON direction_labels(horizon_seconds, state, entry_at);
    CREATE INDEX IF NOT EXISTS shadow_label_run_state ON direction_labels(run_id, state, target_at);
    CREATE INDEX IF NOT EXISTS shadow_label_snapshot ON direction_labels(snapshot_id, entry_at);
    CREATE TABLE IF NOT EXISTS legacy_candidate_outcomes(
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL, snapshot_id TEXT NOT NULL, symbol TEXT NOT NULL,
      horizon_seconds INTEGER NOT NULL, state TEXT NOT NULL, payload BLOB NOT NULL,
      FOREIGN KEY(run_id) REFERENCES collector_runs(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS shadow_legacy_outcome_lookup ON legacy_candidate_outcomes(snapshot_id, horizon_seconds, state);
    CREATE TABLE IF NOT EXISTS evaluation_summaries(
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL, created_at INTEGER NOT NULL,
      data_version TEXT NOT NULL, payload BLOB NOT NULL,
      FOREIGN KEY(run_id) REFERENCES collector_runs(id) ON DELETE CASCADE
    );
    INSERT OR IGNORE INTO store_meta(key,value) VALUES('schema_version','2');
    PRAGMA user_version=2;
  `);
  const schema = db.prepare("SELECT value FROM store_meta WHERE key='schema_version'").get() as { value?: string } | undefined;
  if (schema?.value !== "2") throw new Error("ARENA_SHADOW_SQLITE_SCHEMA_VERSION_UNSUPPORTED");
}

function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE;");
  try { const result = work(); db.exec("COMMIT;"); return result; }
  catch (error) { try { db.exec("ROLLBACK;"); } catch { /* transaction may already have aborted */ } throw error; }
}

function filesystemAvailableBytes(root: string): number | null {
  try { const stats = fs.statfsSync(root); return Number(stats.bavail) * Number(stats.bsize); }
  catch { return null; }
}

function directoryBytes(directory: string): number {
  let total = 0;
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { return 0; }
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) total += directoryBytes(target);
    else if (entry.isFile()) { try { total += fs.statSync(target).size; } catch { /* concurrently replaced file */ } }
  }
  return total;
}

function getDatabaseBytes(): { total: number; db: number; wal: number; shm: number; archive: number } {
  const file = DB_FILE();
  const size = (target: string) => { try { return fs.statSync(target).size; } catch { return 0; } };
  const db = size(file); const wal = size(file + "-wal"); const shm = size(file + "-shm");
  const archive = directoryBytes(path.join(ROOT(), "archives"));
  return { total: db + wal + shm + archive, db, wal, shm, archive };
}

function assertFreeSpace(root: string, minimumFreeBytes: number): void {
  const available = filesystemAvailableBytes(root);
  if (available != null && available < minimumFreeBytes) throw new Error("ARENA_SHADOW_MINIMUM_FREE_SPACE_REACHED");
}

function getRun(db: DatabaseSync, runId: string): ShadowCollectorRun | null {
  const row = db.prepare("SELECT payload FROM collector_runs WHERE id=?").get(runId) as { payload?: string } | undefined;
  return row?.payload ? JSON.parse(row.payload) as ShadowCollectorRun : null;
}

function insertRun(db: DatabaseSync, run: ShadowCollectorRun): void {
  const payload = JSON.stringify(run);
  db.prepare(`INSERT INTO collector_runs(id,state,started_at,updated_at,lease_until,owner_id,retention_days,payload,payload_bytes)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,updated_at=excluded.updated_at,
    lease_until=excluded.lease_until,owner_id=excluded.owner_id,retention_days=excluded.retention_days,payload=excluded.payload,payload_bytes=excluded.payload_bytes`)
    .run(run.id, run.state, run.startedAt, run.updatedAt, run.leaseUntil, run.ownerId, run.retentionDays, payload, Buffer.byteLength(payload));
}

function dbRuns(db: DatabaseSync): ShadowCollectorRun[] {
  return (db.prepare("SELECT payload FROM collector_runs ORDER BY started_at,id LIMIT ?").all(MAX_RUNS) as Array<{ payload: string }>)
    .map((row) => JSON.parse(row.payload) as ShadowCollectorRun);
}

function insertSnapshot(db: DatabaseSync, row: ShadowResearchSnapshotRow): number {
  const json = JSON.stringify(row); const payload = encode(row); const rawBytes = Buffer.byteLength(json); const storedBytes = payload.byteLength;
  const day = new Date(row.observedAt).toISOString().slice(0, 10);
  const result = db.prepare(`INSERT OR IGNORE INTO snapshots(id,run_id,symbol,observed_at,feature_version,day_utc,payload,raw_bytes,stored_bytes)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(row.id, row.runId, row.symbol, row.observedAt, row.featureVersion, day, payload, rawBytes, storedBytes);
  for (const candidate of row.candidateScores) {
    db.prepare(`INSERT OR IGNORE INTO candidate_models(run_id,candidate_id,model_version,model_payload,first_seen_at)
      VALUES(?,?,?,?,?)`).run(row.runId, candidate.candidateId, candidate.version, encode({ version: candidate.version }), row.observedAt);
  }
  return Number(result.changes) ? rawBytes : 0;
}

function insertSharedOutcome(db: DatabaseSync, row: ShadowMarketOutcomeRecord): number {
  const json = JSON.stringify(row); const payload = encode(row); const rawBytes = Buffer.byteLength(json); const storedBytes = payload.byteLength;
  const result = db.prepare(`INSERT OR IGNORE INTO shared_outcomes(id,run_id,snapshot_id,symbol,horizon_seconds,entry_at,target_at,state,outcome_at,payload,raw_bytes,stored_bytes)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(row.id, row.runId, row.snapshotId, row.symbol, row.horizonSeconds, row.entryAt, row.targetAt, row.state, row.outcomeAt, payload, rawBytes, storedBytes);
  return Number(result.changes) ? rawBytes : 0;
}

function insertLabel(db: DatabaseSync, row: ShadowDirectionLabelRecord): number {
  const json = JSON.stringify(row); const payload = encode(row); const rawBytes = Buffer.byteLength(json); const storedBytes = payload.byteLength;
  const result = db.prepare(`INSERT OR IGNORE INTO direction_labels(id,run_id,snapshot_id,symbol,horizon_seconds,entry_at,target_at,state,payload,raw_bytes,stored_bytes)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(row.id, row.runId, row.snapshotId, row.symbol, row.horizonSeconds, row.entryAt, row.targetAt, row.state, payload, rawBytes, storedBytes);
  return Number(result.changes) ? rawBytes : 0;
}

function updateSharedOutcome(db: DatabaseSync, row: ShadowMarketOutcomeRecord): void {
  const payload = encode(row); const rawBytes = Buffer.byteLength(JSON.stringify(row));
  db.prepare(`UPDATE shared_outcomes SET state=?,outcome_at=?,payload=?,raw_bytes=?,stored_bytes=? WHERE id=? AND state='pending'`)
    .run(row.state, row.outcomeAt, payload, rawBytes, payload.byteLength, row.id);
}

function updateLabel(db: DatabaseSync, row: ShadowDirectionLabelRecord): void {
  const payload = encode(row); const rawBytes = Buffer.byteLength(JSON.stringify(row));
  db.prepare(`UPDATE direction_labels SET state=?,payload=?,raw_bytes=?,stored_bytes=? WHERE id=? AND state='pending'`)
    .run(row.state, payload, rawBytes, payload.byteLength, row.id);
}

function usedBytesForRun(db: DatabaseSync, runId: string): number {
  const totals = db.prepare(`SELECT
    COALESCE((SELECT SUM(stored_bytes) FROM snapshots WHERE run_id=?),0) +
    COALESCE((SELECT SUM(stored_bytes) FROM shared_outcomes WHERE run_id=?),0) +
    COALESCE((SELECT SUM(stored_bytes) FROM direction_labels WHERE run_id=?),0) AS bytes`).get(runId, runId, runId) as { bytes?: number };
  return Number(totals.bytes ?? 0);
}

export function saveShadowRun(run: ShadowCollectorRun): void {
  withDb((db) => transaction(db, () => {
    const prior = getRun(db, run.id);
    if (run.state === "running" && prior?.state === "running" && (prior.leaseUntil ?? 0) > Date.now()
      && prior.ownerId != null && prior.ownerId !== run.ownerId) throw new Error("ARENA_SHADOW_RESEARCH_LEASE_LOST");
    if (!prior && dbRuns(db).length >= MAX_RUNS) throw new Error("ARENA_SHADOW_RESEARCH_RUN_LIMIT");
    insertRun(db, run);
  }));
}

export function claimShadowRun(run: ShadowCollectorRun, now = Date.now()): boolean {
  return withDb((db) => transaction(db, () => {
    const sameRun = getRun(db, run.id);
    if (sameRun?.state === "running" && (sameRun.leaseUntil ?? 0) > now && sameRun.ownerId !== run.ownerId) return false;
    const otherActive = db.prepare("SELECT id FROM collector_runs WHERE id<>? AND state='running' AND lease_until>? LIMIT 1").get(run.id, now);
    if (otherActive) return false;
    if (!sameRun && dbRuns(db).length >= MAX_RUNS) throw new Error("ARENA_SHADOW_RESEARCH_RUN_LIMIT");
    insertRun(db, run);
    return true;
  }));
}

export function saveShadowBatch(
  snapshots: ShadowResearchSnapshotRow[],
  outcomes: ShadowMarketOutcomeRecord[],
  labels: ShadowDirectionLabelRecord[] = [],
  updatedOutcomes: ShadowMarketOutcomeRecord[] = [],
  updatedLabels: ShadowDirectionLabelRecord[] = [],
): void {
  if (!snapshots.length && !outcomes.length && !labels.length && !updatedOutcomes.length && !updatedLabels.length) return;
  const allRows = [...snapshots, ...outcomes, ...labels, ...updatedOutcomes, ...updatedLabels];
  const runId = allRows[0]?.runId;
  if (!runId || allRows.some((row) => row.runId !== runId)) throw new Error("ARENA_SHADOW_BATCH_RUN_MISMATCH");
  const root = ROOT();
  withDb((db) => transaction(db, () => {
    const run = getRun(db, runId);
    if (!run) throw new Error("ARENA_SHADOW_RUN_NOT_FOUND");
    assertFreeSpace(root, run.minimumFreeBytes ?? envBytes("REXTORA_SHADOW_MIN_FREE_BYTES", DEFAULT_MINIMUM_FREE_BYTES));
    let bytes = 0;
    for (const row of snapshots) bytes += insertSnapshot(db, row);
    for (const row of outcomes) bytes += insertSharedOutcome(db, row);
    for (const row of labels) bytes += insertLabel(db, row);
    for (const row of updatedOutcomes) updateSharedOutcome(db, row);
    for (const row of updatedLabels) updateLabel(db, row);
    const budget = run.storageBudgetBytes ?? DEFAULT_RUN_STORAGE_BUDGET_BYTES;
    if (usedBytesForRun(db, runId) > budget) throw new Error("ARENA_SHADOW_STORAGE_BUDGET_REACHED");
    const pending = db.prepare(`SELECT
      (SELECT COUNT(*) FROM shared_outcomes WHERE run_id=? AND state='pending') +
      (SELECT COUNT(*) FROM direction_labels WHERE run_id=? AND state='pending') AS count`).get(runId, runId) as { count: number };
    if (pending.count > (run.maxPendingEvaluations ?? DEFAULT_MAX_PENDING_EVALUATIONS)) throw new Error("ARENA_SHADOW_PENDING_EVALUATION_LIMIT_REACHED");
    const globalBudget = envBytes("REXTORA_SHADOW_MAX_STORAGE_BYTES", MAX_STATE_BYTES);
    if (getDatabaseBytes().total > globalBudget) throw new Error("ARENA_SHADOW_GLOBAL_STORAGE_BUDGET_REACHED");
    return bytes;
  }));
}

export function updateShadowOutcomes(records: ShadowMarketOutcomeRecord[]): void {
  if (!records.length) return;
  withDb((db) => transaction(db, () => { for (const row of records) updateSharedOutcome(db, row); }));
}

export function updateShadowLabels(records: ShadowDirectionLabelRecord[]): void {
  if (!records.length) return;
  withDb((db) => transaction(db, () => { for (const row of records) updateLabel(db, row); }));
}

export function getShadowRun(runId: string): ShadowCollectorRun | null { return withDb((db) => getRun(db, runId)); }
export function listShadowRuns(): ShadowCollectorRun[] { return withDb(dbRuns); }
export function countShadowSnapshots(runId?: string): number {
  return withDb((db) => {
    const row = (runId ? db.prepare("SELECT COUNT(*) n FROM snapshots WHERE run_id=?").get(runId) : db.prepare("SELECT COUNT(*) n FROM snapshots").get()) as { n: number };
    return Number(row.n);
  });
}
export function readPendingShadowOutcomes(runId: string): ShadowMarketOutcomeRecord[] {
  return withDb((db) => (db.prepare("SELECT payload FROM shared_outcomes WHERE run_id=? AND state='pending' ORDER BY target_at").all(runId) as Array<{ payload: Uint8Array }>).map((row) => decode<ShadowMarketOutcomeRecord>(row.payload)));
}
export function readPendingShadowLabels(runId: string): ShadowDirectionLabelRecord[] {
  return withDb((db) => (db.prepare("SELECT payload FROM direction_labels WHERE run_id=? AND state='pending' ORDER BY target_at").all(runId) as Array<{ payload: Uint8Array }>).map((row) => decode<ShadowDirectionLabelRecord>(row.payload)));
}
export function readShadowTrainingLabels(limit = MAX_TRAINING_LABELS): ShadowDirectionLabelRecord[] {
  const bounded = Math.max(1, Math.min(MAX_TRAINING_LABELS, Math.floor(limit)));
  return withDb((db) => (db.prepare("SELECT payload FROM direction_labels WHERE horizon_seconds=60 ORDER BY entry_at DESC LIMIT ?").all(bounded) as Array<{ payload: Uint8Array }>).map((row) => decode<ShadowDirectionLabelRecord>(row.payload)).reverse());
}

function candidateOutcome(shared: ShadowMarketOutcomeRecord, score: {
  candidateId: ShadowOutcomeRecord["candidateId"];
  score: number | null;
  direction: "long" | "short" | "wait";
  status: "scored" | "unavailable" | "deferred";
}): ShadowOutcomeRecord | null {
  if (score.status !== "scored" || score.score == null || (score.direction !== "long" && score.direction !== "short")) return null;
  const isLong = score.direction === "long";
  return {
    id: shared.id + ":" + score.candidateId,
    runId: shared.runId, snapshotId: shared.snapshotId, symbol: shared.symbol, candidateId: score.candidateId,
    horizonSeconds: shared.horizonSeconds, direction: score.direction, score: score.score,
    entryAt: shared.entryAt, targetAt: shared.targetAt, entryBid: shared.entryBid, entryAsk: shared.entryAsk,
    commissionBpsPerSide: shared.commissionBpsPerSide, additionalSlippageBpsPerSide: shared.additionalSlippageBpsPerSide,
    latencyCostBpsRoundTrip: shared.latencyCostBpsRoundTrip, fundingCoverageAvailableAtEntry: shared.fundingCoverageAvailableAtEntry,
    fundingSettlementsAtEntry: shared.fundingSettlementsAtEntry, state: shared.state, outcomeAt: shared.outcomeAt,
    grossReturn: isLong ? shared.grossLongReturn : shared.grossShortReturn,
    executionCostBps: shared.executionCostBps,
    fundingCostBps: isLong ? shared.fundingLongCostBps : shared.fundingShortCostBps,
    netReturn: isLong ? shared.netLongReturn : shared.netShortReturn,
    integrity: shared.integrity, reason: shared.reason,
  };
}

export function readShadowResearchState(options: { maxSnapshots?: number; symbol?: string; dayUtc?: string } = {}): ShadowResearchState {
  const maxSnapshots = Math.max(1, Math.min(MAX_READ_SNAPSHOTS, Math.floor(options.maxSnapshots ?? MAX_READ_SNAPSHOTS)));
  const symbol = typeof options.symbol === "string" && options.symbol.trim() ? options.symbol.trim().toUpperCase() : null;
  const dayUtc = typeof options.dayUtc === "string" && /^\d{4}-\d{2}-\d{2}$/.test(options.dayUtc) ? options.dayUtc : null;
  if (dayUtc) {
    const parsedDay = Date.parse(`${dayUtc}T00:00:00.000Z`);
    if (!Number.isFinite(parsedDay) || new Date(parsedDay).toISOString().slice(0, 10) !== dayUtc) throw new Error("ARENA_SHADOW_INVALID_UTC_DAY");
  }
  return withDb((db) => {
    const runs = dbRuns(db);
    const filters: string[] = [];
    const params: Array<string | number> = [];
    if (symbol) { filters.push("symbol=?"); params.push(symbol); }
    if (dayUtc) { filters.push("day_utc=?"); params.push(dayUtc); }
    const where = filters.length ? " WHERE " + filters.join(" AND ") : "";
    const counts = db.prepare(`SELECT COUNT(*) snapshot_count,
      (SELECT COUNT(*) FROM shared_outcomes o WHERE o.snapshot_id IN (SELECT s.id FROM snapshots s${where})) shared_outcome_count
      FROM snapshots${where}`).get(...params, ...params) as { snapshot_count: number; shared_outcome_count: number };
    const selected = db.prepare(`SELECT id,payload FROM snapshots${where} ORDER BY observed_at DESC,id DESC LIMIT ?`).all(...params, maxSnapshots) as Array<{ id: string; payload: Uint8Array }>;
    const snapshots = selected.map((row) => decode<ShadowResearchSnapshotRow>(row.payload)).reverse();
    const ids = snapshots.map((row) => row.id);
    const sharedOutcomes: ShadowMarketOutcomeRecord[] = [];
    const oldOutcomes: ShadowOutcomeRecord[] = [];
    if (ids.length) {
      const placeholders = ids.map(() => "?").join(",");
      const sharedRows = db.prepare("SELECT payload FROM shared_outcomes WHERE snapshot_id IN (" + placeholders + ") ORDER BY entry_at,horizon_seconds").all(...ids) as Array<{ payload: Uint8Array }>;
      const legacyRows = db.prepare("SELECT payload FROM legacy_candidate_outcomes WHERE snapshot_id IN (" + placeholders + ") ORDER BY rowid").all(...ids) as Array<{ payload: Uint8Array }>;
      sharedOutcomes.push(...sharedRows.map((row) => decode<ShadowMarketOutcomeRecord>(row.payload)));
      oldOutcomes.push(...legacyRows.map((row) => decode<ShadowOutcomeRecord>(row.payload)));
    }
    const snapshotById = new Map(snapshots.map((row) => [row.id, row]));
    const outcomes = [...oldOutcomes];
    for (const shared of sharedOutcomes) {
      const snapshot = snapshotById.get(shared.snapshotId);
      if (!snapshot) continue;
      for (const score of snapshot.candidateScores) {
        const projected = candidateOutcome(shared, score);
        if (projected) outcomes.push(projected);
      }
      const legacy = snapshot.legacyObservation;
      if (legacy.status === "available" && typeof legacy.score === "number" && (legacy.direction === "long" || legacy.direction === "short")) {
        const projected = candidateOutcome(shared, {
          candidateId: "legacy-frozen", score: legacy.score, direction: legacy.direction, status: "scored",
        });
        if (projected) outcomes.push(projected);
      }
    }
    const labels = ids.length
      ? (db.prepare("SELECT payload FROM direction_labels WHERE snapshot_id IN (" + ids.map(() => "?").join(",") + ") ORDER BY entry_at DESC LIMIT ?").all(...ids, MAX_TRAINING_LABELS) as Array<{ payload: Uint8Array }>).map((row) => decode<ShadowDirectionLabelRecord>(row.payload)).reverse()
      : [];
    return {
      schemaVersion: 2, updatedAt: Date.now(), runs, snapshots, sharedOutcomes, outcomes, labels,
      totalSnapshotCount: Number(counts.snapshot_count), totalSharedOutcomeCount: Number(counts.shared_outcome_count),
      evaluationTruncated: Number(counts.snapshot_count) > snapshots.length,
    };
  });
}

export function shadowResearchStorePath(): string { return DB_FILE(); }
/** A read-only existence check; unlike withDb/openDb it never creates directories or a database. */
export function shadowResearchStoreExists(): boolean {
  try { return fs.statSync(DB_FILE()).isFile(); } catch { return false; }
}
export function shadowResearchStoreByteCount(): number { return getDatabaseBytes().total; }
export function shadowResearchStoreCapacity(): ShadowResearchOverview {
  return withDb((db) => {
    const counts = db.prepare(`SELECT (SELECT COUNT(*) FROM collector_runs) run_count,
      (SELECT COUNT(*) FROM snapshots) snapshot_count,
      (SELECT COUNT(*) FROM shared_outcomes) outcome_count,
      (SELECT COUNT(*) FROM shared_outcomes WHERE state='pending') pending_count,
      (SELECT COUNT(*) FROM shared_outcomes WHERE state='resolved') resolved_count,
      (SELECT COUNT(*) FROM shared_outcomes WHERE state='unresolved') unresolved_count,
      (SELECT COUNT(*) FROM direction_labels) label_count`).get() as Record<string, number>;
    const bytes = getDatabaseBytes();
    const legacyPath = LEGACY_FILE();
    let legacyJsonBytes = 0;
    try { legacyJsonBytes = fs.statSync(legacyPath).size; } catch { /* no legacy store */ }
    const root = ROOT();
    return {
      storageMode: "sqlite-wal", schemaVersion: 2, activePartitionCount: 1, storagePath: DB_FILE(), storageBytes: bytes.total,
      databaseBytes: bytes.db, walBytes: bytes.wal, availableBytes: filesystemAvailableBytes(root),
      archiveBytes: bytes.archive,
      maxStorageBytes: envBytes("REXTORA_SHADOW_MAX_STORAGE_BYTES", MAX_STATE_BYTES),
      minimumFreeBytes: envBytes("REXTORA_SHADOW_MIN_FREE_BYTES", DEFAULT_MINIMUM_FREE_BYTES),
      runCount: counts.run_count, snapshotCount: counts.snapshot_count, sharedOutcomeCount: counts.outcome_count,
      pendingOutcomeCount: counts.pending_count, resolvedOutcomeCount: counts.resolved_count,
      unresolvedOutcomeCount: counts.unresolved_count, labelCount: counts.label_count,
      legacyJsonAvailable: legacyJsonBytes > 0, legacyJsonBytes,
    };
  });
}

export function legacyShadowJsonAvailable(): boolean {
  try { const size = fs.statSync(LEGACY_FILE()).size; return size > 0 && size <= MAX_STATE_BYTES; } catch { return false; }
}

/** Explicit, idempotent, non-destructive copy. The source JSON is never removed or rewritten. */
export function importLegacyShadowJson(): { imported: boolean; alreadyImported: boolean; sourceBytes: number; sourceSha256: string; counts: { runs: number; snapshots: number; outcomes: number; labels: number } } {
  const file = LEGACY_FILE();
  if (!legacyShadowJsonAvailable()) return { imported: false, alreadyImported: false, sourceBytes: 0, sourceSha256: "", counts: { runs: 0, snapshots: 0, outcomes: 0, labels: 0 } };
  const original = fs.readFileSync(file);
  const sourceSha256 = createHash("sha256").update(original).digest("hex");
  const parsed = JSON.parse(original.toString("utf8")) as { schemaVersion?: number; runs?: ShadowCollectorRun[]; snapshots?: ShadowResearchSnapshotRow[]; outcomes?: ShadowOutcomeRecord[]; labels?: ShadowDirectionLabelRecord[] };
  const runs = parsed.runs; const snapshots = parsed.snapshots; const outcomes = parsed.outcomes; const labels = parsed.labels ?? [];
  if (parsed.schemaVersion !== 1 || !Array.isArray(runs) || !Array.isArray(snapshots) || !Array.isArray(outcomes) || !Array.isArray(labels)) throw new Error("ARENA_SHADOW_LEGACY_JSON_INVALID");
  const counts = { runs: runs.length, snapshots: snapshots.length, outcomes: outcomes.length, labels: labels.length };
  return withDb((db) => transaction(db, () => {
    const key = "legacy_import_sha256:" + sourceSha256;
    const prior = db.prepare("SELECT value FROM store_meta WHERE key=?").get(key);
    if (prior) return { imported: false, alreadyImported: true, sourceBytes: original.byteLength, sourceSha256, counts };
    if (snapshots.length > MAX_SNAPSHOTS_PER_RUN * MAX_RUNS || outcomes.length > MAX_LEGACY_OUTCOMES * MAX_RUNS) throw new Error("ARENA_SHADOW_LEGACY_IMPORT_ROW_LIMIT");
    for (const run of runs) insertRun(db, { ...run, schemaVersion: 1 });
    for (const row of snapshots) insertSnapshot(db, row);
    for (const row of outcomes) {
      const payload = encode(row);
      db.prepare(`INSERT OR IGNORE INTO legacy_candidate_outcomes(id,run_id,snapshot_id,symbol,horizon_seconds,state,payload)
        VALUES(?,?,?,?,?,?,?)`).run(row.id, row.runId, row.snapshotId, row.symbol, row.horizonSeconds, row.state, payload);
    }
    for (const row of labels) insertLabel(db, row);
    db.prepare("INSERT INTO store_meta(key,value) VALUES(?,?)").run(key, String(Date.now()));
    if (getDatabaseBytes().total > envBytes("REXTORA_SHADOW_MAX_STORAGE_BYTES", MAX_STATE_BYTES)) throw new Error("ARENA_SHADOW_GLOBAL_STORAGE_BUDGET_REACHED");
    return { imported: true, alreadyImported: false, sourceBytes: original.byteLength, sourceSha256, counts };
  }));
}

function expiredRunIds(db: DatabaseSync, now: number): string[] {
  const rows = db.prepare("SELECT id,updated_at,retention_days FROM collector_runs WHERE state<>'running'").all() as Array<{ id: string; updated_at: number; retention_days: number }>;
  return rows.filter((row) => row.retention_days >= 1 && row.retention_days <= 365
    && now - row.updated_at > row.retention_days * 24 * 60 * 60_000).map((row) => row.id);
}

function expiredSnapshotCount(db: DatabaseSync, ids: string[]): number {
  const count = db.prepare("SELECT COUNT(*) n FROM snapshots WHERE run_id=?");
  return ids.reduce((sum, id) => sum + Number((count.get(id) as { n: number }).n), 0);
}

/** Read-only retention preview. No records are removed unless prune is explicitly confirmed. */
export function previewExpiredShadowRuns(now = Date.now()): { eligibleRunCount: number; eligibleSnapshotCount: number } {
  return withDb((db) => transaction(db, () => {
    const ids = expiredRunIds(db, now);
    return { eligibleRunCount: ids.length, eligibleSnapshotCount: expiredSnapshotCount(db, ids) };
  }));
}

export function pruneExpiredShadowRuns(now = Date.now()): { removedRunCount: number; removedSnapshotCount: number } {
  return withDb((db) => transaction(db, () => {
    const ids = expiredRunIds(db, now);
    const removedSnapshotCount = expiredSnapshotCount(db, ids);
    for (const id of ids) db.prepare("DELETE FROM collector_runs WHERE id=?").run(id);
    return { removedRunCount: ids.length, removedSnapshotCount };
  }));
}

export interface ShadowArchiveManifest {
  format: "rextora-shadow-jsonl-gzip";
  schemaVersion: 2;
  dayUtc: string;
  compressedBytes: number;
  archiveSha256: string;
  recordsSha256: string;
  recordCounts: Record<string, number>;
}

export interface ShadowArchivePreview {
  dayUtc: string;
  snapshotCount: number;
  sharedOutcomeCount: number;
  legacyOutcomeCount: number;
  labelCount: number;
  runCount: number;
  pendingCount: number;
  existingArchive: boolean;
}

function validateArchiveDay(dayUtc: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayUtc)) throw new Error("ARENA_SHADOW_INVALID_UTC_DAY");
  const time = Date.parse(`${dayUtc}T00:00:00.000Z`);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== dayUtc) throw new Error("ARENA_SHADOW_INVALID_UTC_DAY");
}

function shadowArchivePaths(dayUtc: string): { directory: string; archive: string; manifest: string; relativeArchive: string } {
  const directory = path.join(ROOT(), "archives", dayUtc.slice(0, 4), dayUtc.slice(5, 7));
  const archive = path.join(directory, `${dayUtc}.jsonl.gz`);
  const manifest = path.join(directory, `${dayUtc}.manifest.json`);
  return { directory, archive, manifest, relativeArchive: path.relative(ROOT(), archive) };
}

function archivePreviewInDb(db: DatabaseSync, dayUtc: string): ShadowArchivePreview {
  const counts = db.prepare(`SELECT
    (SELECT COUNT(*) FROM snapshots WHERE day_utc=?) snapshot_count,
    (SELECT COUNT(*) FROM shared_outcomes WHERE snapshot_id IN (SELECT id FROM snapshots WHERE day_utc=?)) shared_count,
    (SELECT COUNT(*) FROM legacy_candidate_outcomes WHERE snapshot_id IN (SELECT id FROM snapshots WHERE day_utc=?)) legacy_count,
    (SELECT COUNT(*) FROM direction_labels WHERE snapshot_id IN (SELECT id FROM snapshots WHERE day_utc=?)) label_count,
    (SELECT COUNT(DISTINCT run_id) FROM snapshots WHERE day_utc=?) run_count,
    (SELECT COUNT(*) FROM shared_outcomes WHERE state='pending' AND snapshot_id IN (SELECT id FROM snapshots WHERE day_utc=?)) +
    (SELECT COUNT(*) FROM direction_labels WHERE state='pending' AND snapshot_id IN (SELECT id FROM snapshots WHERE day_utc=?)) pending_count`)
    .get(dayUtc, dayUtc, dayUtc, dayUtc, dayUtc, dayUtc, dayUtc) as Record<string, number>;
  const { archive, manifest } = shadowArchivePaths(dayUtc);
  return {
    dayUtc,
    snapshotCount: Number(counts.snapshot_count),
    sharedOutcomeCount: Number(counts.shared_count),
    legacyOutcomeCount: Number(counts.legacy_count),
    labelCount: Number(counts.label_count),
    runCount: Number(counts.run_count),
    pendingCount: Number(counts.pending_count),
    existingArchive: fs.existsSync(archive) || fs.existsSync(manifest),
  };
}

export function previewShadowArchiveDay(dayUtc: string): ShadowArchivePreview {
  validateArchiveDay(dayUtc);
  return withDb((db) => archivePreviewInDb(db, dayUtc));
}

function* shadowArchiveRecords(db: DatabaseSync, dayUtc: string, counts: Record<string, number>, recordsHash: ReturnType<typeof createHash>): Generator<Buffer> {
  const emit = (type: string, data: unknown): Buffer => {
    const line = Buffer.from(JSON.stringify({ type, data }) + "\n", "utf8");
    recordsHash.update(line);
    counts[type] = (counts[type] ?? 0) + 1;
    return line;
  };
  const runs = db.prepare("SELECT payload FROM collector_runs WHERE id IN (SELECT DISTINCT run_id FROM snapshots WHERE day_utc=?) ORDER BY id").all(dayUtc) as Array<{ payload: string }>;
  for (const row of runs) yield emit("run", JSON.parse(row.payload));

  const models = db.prepare(`SELECT run_id,candidate_id,model_version,model_payload FROM candidate_models
    WHERE run_id IN (SELECT DISTINCT run_id FROM snapshots WHERE day_utc=?) ORDER BY run_id,candidate_id,model_version`).all(dayUtc) as Array<{ run_id: string; candidate_id: string; model_version: string; model_payload: Uint8Array }>;
  for (const row of models) yield emit("candidate_model", { runId: row.run_id, candidateId: row.candidate_id, modelVersion: row.model_version, model: decode(row.model_payload) });

  const snapshotQuery = db.prepare("SELECT id,payload FROM snapshots WHERE day_utc=? AND id>? ORDER BY id LIMIT ?");
  let lastId = "";
  while (true) {
    const rows = snapshotQuery.all(dayUtc, lastId, 500) as Array<{ id: string; payload: Uint8Array }>;
    if (!rows.length) break;
    for (const row of rows) { lastId = row.id; yield emit("snapshot", decode<ShadowResearchSnapshotRow>(row.payload)); }
  }

  const sharedQuery = db.prepare(`SELECT id,payload FROM shared_outcomes WHERE snapshot_id IN (SELECT id FROM snapshots WHERE day_utc=?) AND id>? ORDER BY id LIMIT ?`);
  lastId = "";
  while (true) {
    const rows = sharedQuery.all(dayUtc, lastId, 500) as Array<{ id: string; payload: Uint8Array }>;
    if (!rows.length) break;
    for (const row of rows) { lastId = row.id; yield emit("shared_outcome", decode<ShadowMarketOutcomeRecord>(row.payload)); }
  }

  const legacyQuery = db.prepare(`SELECT id,payload FROM legacy_candidate_outcomes WHERE snapshot_id IN (SELECT id FROM snapshots WHERE day_utc=?) AND id>? ORDER BY id LIMIT ?`);
  lastId = "";
  while (true) {
    const rows = legacyQuery.all(dayUtc, lastId, 500) as Array<{ id: string; payload: Uint8Array }>;
    if (!rows.length) break;
    for (const row of rows) { lastId = row.id; yield emit("legacy_outcome", decode<ShadowOutcomeRecord>(row.payload)); }
  }

  const labelQuery = db.prepare(`SELECT id,payload FROM direction_labels WHERE snapshot_id IN (SELECT id FROM snapshots WHERE day_utc=?) AND id>? ORDER BY id LIMIT ?`);
  lastId = "";
  while (true) {
    const rows = labelQuery.all(dayUtc, lastId, 500) as Array<{ id: string; payload: Uint8Array }>;
    if (!rows.length) break;
    for (const row of rows) { lastId = row.id; yield emit("direction_label", decode<ShadowDirectionLabelRecord>(row.payload)); }
  }

  const summaries = db.prepare(`SELECT id,payload FROM evaluation_summaries WHERE run_id IN (SELECT DISTINCT run_id FROM snapshots WHERE day_utc=?) ORDER BY id`).all(dayUtc) as Array<{ id: string; payload: Uint8Array }>;
  for (const row of summaries) yield emit("evaluation_summary", decode(row.payload));
}

async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function verifyArchiveFiles(dayUtc: string, archive: string, manifestPath: string): Promise<{ valid: boolean; reason: string | null; manifest: ShadowArchiveManifest | null }> {
  let manifest: ShadowArchiveManifest;
  try { manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as ShadowArchiveManifest; }
  catch { return { valid: false, reason: "manifest_missing_or_invalid", manifest: null }; }
  if (manifest.format !== "rextora-shadow-jsonl-gzip" || manifest.schemaVersion !== 2 || manifest.dayUtc !== dayUtc) return { valid: false, reason: "manifest_contract_mismatch", manifest };
  let size = 0;
  try { size = fs.statSync(archive).size; } catch { return { valid: false, reason: "archive_missing", manifest }; }
  if (size !== manifest.compressedBytes || await hashFile(archive) !== manifest.archiveSha256) return { valid: false, reason: "compressed_hash_mismatch", manifest };
  const recordsHash = createHash("sha256");
  const recordCounts: Record<string, number> = {};
  let pending = Buffer.alloc(0);
  try {
    const decoded = createReadStream(archive).pipe(createGunzip());
    for await (const chunk of decoded) {
      pending = Buffer.concat([pending, chunk as Buffer]);
      let newline = pending.indexOf(10);
      while (newline >= 0) {
        const line = pending.subarray(0, newline + 1);
        recordsHash.update(line);
        const record = JSON.parse(line.toString("utf8")) as { type?: unknown };
        if (typeof record.type !== "string") throw new Error("record_type_invalid");
        recordCounts[record.type] = (recordCounts[record.type] ?? 0) + 1;
        pending = pending.subarray(newline + 1);
        newline = pending.indexOf(10);
      }
      if (pending.byteLength > 16 * 1024 * 1024) throw new Error("archive_line_exceeds_safe_limit");
    }
    if (pending.byteLength) throw new Error("archive_final_line_missing_newline");
  } catch { return { valid: false, reason: "decompression_or_record_invalid", manifest }; }
  if (recordsHash.digest("hex") !== manifest.recordsSha256) return { valid: false, reason: "record_hash_mismatch", manifest };
  const normalizedCounts = Object.fromEntries(Object.entries(recordCounts).sort(([a], [b]) => a.localeCompare(b)));
  if (JSON.stringify(normalizedCounts) !== JSON.stringify(manifest.recordCounts)) return { valid: false, reason: "record_counts_mismatch", manifest };
  return { valid: true, reason: null, manifest };
}

/** Explicit, non-destructive date archive. Streams bounded batches and refuses unresolved outcomes. */
export async function exportShadowArchiveDay(dayUtc: string): Promise<{ exported: boolean; alreadyExists: boolean; relativePath: string; manifest: ShadowArchiveManifest }> {
  validateArchiveDay(dayUtc);
  const paths = shadowArchivePaths(dayUtc);
  fs.mkdirSync(paths.directory, { recursive: true });
  const suffix = `.${process.pid}.${randomUUID()}.tmp`;
  const archiveTemp = paths.archive + suffix;
  const manifestTemp = paths.manifest + suffix;
  let result: ShadowArchiveManifest;
  try {
    result = await withDbAsync(async (db) => {
      db.exec("BEGIN;");
      try {
        const preview = archivePreviewInDb(db, dayUtc);
        if (!preview.snapshotCount) throw new Error("ARENA_SHADOW_ARCHIVE_DAY_EMPTY");
        if (preview.pendingCount) throw new Error("ARENA_SHADOW_ARCHIVE_HAS_PENDING_OUTCOMES");
        const counts: Record<string, number> = {};
        const recordsHash = createHash("sha256");
        await pipeline(Readable.from(shadowArchiveRecords(db, dayUtc, counts, recordsHash)), createGzip({ level: 9 }), createWriteStream(archiveTemp, { flags: "wx" }));
        const manifest: ShadowArchiveManifest = {
          format: "rextora-shadow-jsonl-gzip", schemaVersion: 2, dayUtc,
          compressedBytes: fs.statSync(archiveTemp).size,
          archiveSha256: await hashFile(archiveTemp),
          recordsSha256: recordsHash.digest("hex"),
          recordCounts: Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))),
        };
        fs.writeFileSync(manifestTemp, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
        db.exec("COMMIT;");
        return manifest;
      } catch (error) { try { db.exec("ROLLBACK;"); } catch { /* read transaction may already be closed */ } throw error; }
    });
    if (fs.existsSync(paths.archive) || fs.existsSync(paths.manifest)) {
      const existing = await verifyArchiveFiles(dayUtc, paths.archive, paths.manifest);
      if (existing.valid && existing.manifest?.recordsSha256 === result.recordsSha256) {
        fs.unlinkSync(archiveTemp); fs.unlinkSync(manifestTemp);
        return { exported: false, alreadyExists: true, relativePath: paths.relativeArchive, manifest: existing.manifest };
      }
      throw new Error("ARENA_SHADOW_ARCHIVE_CONFLICT_DO_NOT_OVERWRITE");
    }
    if (getDatabaseBytes().total > envBytes("REXTORA_SHADOW_MAX_STORAGE_BYTES", MAX_STATE_BYTES)) {
      throw new Error("ARENA_SHADOW_GLOBAL_STORAGE_BUDGET_REACHED");
    }
    assertFreeSpace(ROOT(), envBytes("REXTORA_SHADOW_MIN_FREE_BYTES", DEFAULT_MINIMUM_FREE_BYTES));
    let archiveLinked = false;
    try {
      fs.linkSync(archiveTemp, paths.archive);
      archiveLinked = true;
      fs.linkSync(manifestTemp, paths.manifest);
    } catch (error) {
      if (archiveLinked) { try { fs.unlinkSync(paths.archive); } catch { /* remove only this operation's partial publication */ } }
      const existing = await verifyArchiveFiles(dayUtc, paths.archive, paths.manifest);
      if (existing.valid && existing.manifest?.recordsSha256 === result.recordsSha256) {
        fs.unlinkSync(archiveTemp); fs.unlinkSync(manifestTemp);
        return { exported: false, alreadyExists: true, relativePath: paths.relativeArchive, manifest: existing.manifest };
      }
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("ARENA_SHADOW_ARCHIVE_CONFLICT_DO_NOT_OVERWRITE");
      throw error;
    }
    fs.unlinkSync(archiveTemp);
    fs.unlinkSync(manifestTemp);
    return { exported: true, alreadyExists: false, relativePath: paths.relativeArchive, manifest: result };
  } catch (error) {
    for (const file of [archiveTemp, manifestTemp]) { try { fs.unlinkSync(file); } catch { /* remove only this operation's temp files */ } }
    throw error;
  }
}

export async function verifyShadowArchiveDay(dayUtc: string): Promise<{ valid: boolean; reason: string | null; relativePath: string; manifest: ShadowArchiveManifest | null }> {
  validateArchiveDay(dayUtc);
  const paths = shadowArchivePaths(dayUtc);
  const result = await verifyArchiveFiles(dayUtc, paths.archive, paths.manifest);
  return { ...result, relativePath: paths.relativeArchive };
}

export function shadowResearchStoreRawBytesByRecord(): { snapshotRawBytes: number; snapshotCompressedBytes: number; sharedOutcomeRawBytes: number; sharedOutcomeCompressedBytes: number; labelRawBytes: number; labelCompressedBytes: number; snapshotCount: number; sharedOutcomeCount: number; labelCount: number } {
  return withDb((db) => db.prepare(`SELECT COALESCE((SELECT SUM(raw_bytes) FROM snapshots),0) snapshotRawBytes,
    COALESCE((SELECT SUM(stored_bytes) FROM snapshots),0) snapshotCompressedBytes,
    COALESCE((SELECT SUM(raw_bytes) FROM shared_outcomes),0) sharedOutcomeRawBytes,
    COALESCE((SELECT SUM(stored_bytes) FROM shared_outcomes),0) sharedOutcomeCompressedBytes,
    COALESCE((SELECT SUM(raw_bytes) FROM direction_labels),0) labelRawBytes,
    COALESCE((SELECT SUM(stored_bytes) FROM direction_labels),0) labelCompressedBytes,
    (SELECT COUNT(*) FROM snapshots) snapshotCount,
    (SELECT COUNT(*) FROM shared_outcomes) sharedOutcomeCount,
    (SELECT COUNT(*) FROM direction_labels) labelCount`).get() as {
      snapshotRawBytes: number; snapshotCompressedBytes: number; sharedOutcomeRawBytes: number; sharedOutcomeCompressedBytes: number; labelRawBytes: number; labelCompressedBytes: number;
      snapshotCount: number; sharedOutcomeCount: number; labelCount: number;
    });
}

export function __resetShadowResearchStoreForTests(): void {
  const file = DB_FILE();
  assertTestStoreIsNotProduction(file);
  for (const suffix of ["", "-wal", "-shm"]) { try { fs.unlinkSync(file + suffix); } catch { /* isolated test path only */ } }
}
