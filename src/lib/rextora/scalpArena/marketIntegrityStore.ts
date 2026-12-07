import fs from "node:fs";
import path from "node:path";
import { withCrossProcessWriteLock } from "../storage/crossProcessWriteLock";
import { recoverAtomicJsonFile, writeAtomicJsonFile } from "../storage/atomicJsonWrite";
import { rextoraDataRoot } from "../storage/runtimePaths";

export type MarketRecoveryStatus = "pending" | "recovering" | "recovered" | "unrecoverable" | "expired" | "cancelled" | "unknown";
export type MarketIntegrityDiagnosticKind = "trade" | "duplicate" | "out_of_order" | "gap" | "recovery" | "connection" | "buffer_expired" | "buffer_overflow";

export interface PersistedMarketRecoveryJob {
  schemaVersion: 1;
  id: string;
  symbol: string;
  fromId: number;
  toId: number;
  lastContiguousId: number;
  detectedAt: number;
  feedGeneration: string;
  attempts: number;
  status: MarketRecoveryStatus;
  retryAt: number | null;
  lastError: string | null;
  updatedAt: number;
  completedAt: number | null;
}

export interface MarketIntegrityDiagnostic {
  at: number;
  kind: MarketIntegrityDiagnosticKind;
  symbol?: string;
  aggregateTradeId?: number;
  exchangeEventAt?: number | null;
  exchangeTradeAt?: number | null;
  localReceivedAt?: number;
  feedGeneration?: string;
  connection?: "open" | "close";
  socket?: "public" | "market";
  missingFromId?: number;
  missingToId?: number;
  recoveryStatus?: MarketRecoveryStatus;
  attempt?: number;
  reason?: string;
}

interface StoreState {
  schemaVersion: 1;
  updatedAt: number;
  jobs: PersistedMarketRecoveryJob[];
  diagnostics: MarketIntegrityDiagnostic[];
}

const MAX_JOBS = 10_000;
const MAX_DIAGNOSTICS = 5_000;
const DIAGNOSTIC_RETENTION_MS = 7 * 24 * 60 * 60_000;
const TERMINAL_JOB_RETENTION_MS = 30 * 24 * 60 * 60_000;

function directory(): string { return path.join(rextoraDataRoot(), "scalp-arena-research", "runtime"); }
function stateFile(): string { return path.join(directory(), "market-integrity.json"); }
function emptyState(): StoreState { return { schemaVersion: 1, updatedAt: Date.now(), jobs: [], diagnostics: [] }; }

function validJob(value: unknown): value is PersistedMarketRecoveryJob {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<PersistedMarketRecoveryJob>;
  return row.schemaVersion === 1 && typeof row.id === "string" && /^[A-Z0-9]{3,30}$/.test(row.symbol ?? "")
    && Number.isSafeInteger(row.fromId) && Number.isSafeInteger(row.toId) && Number.isSafeInteger(row.lastContiguousId)
    && (row.fromId ?? 0) > 0 && (row.toId ?? 0) >= (row.fromId ?? Infinity)
    && Number.isFinite(row.detectedAt) && typeof row.feedGeneration === "string"
    && Number.isSafeInteger(row.attempts) && ["pending", "recovering", "recovered", "unrecoverable", "expired", "cancelled", "unknown"].includes(row.status ?? "")
    && Number.isFinite(row.updatedAt);
}

function readUnlocked(): StoreState {
  const file = stateFile();
  recoverAtomicJsonFile(file);
  if (!fs.existsSync(file)) return emptyState();
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<StoreState>;
  if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.jobs) || !Array.isArray(parsed.diagnostics)
    || !parsed.jobs.every(validJob)) throw new Error("ARENA_MARKET_INTEGRITY_STORE_INVALID");
  return { schemaVersion: 1, updatedAt: Number(parsed.updatedAt) || Date.now(), jobs: parsed.jobs, diagnostics: parsed.diagnostics };
}

function writeUnlocked(next: StoreState): void {
  const dir = directory();
  fs.mkdirSync(dir, { recursive: true });
  writeAtomicJsonFile(stateFile(), JSON.stringify(next));
}

function transact<T>(work: (state: StoreState) => { next: StoreState; result: T }): T {
  const dir = directory();
  return withCrossProcessWriteLock({ root: dir, id: "arena-market-integrity", errorPrefix: "ARENA_MARKET_INTEGRITY_LOCK", work: () => {
    const { next, result } = work(readUnlocked());
    const cutoff = Date.now() - TERMINAL_JOB_RETENTION_MS;
    next.jobs = next.jobs.filter((job) => !["recovered", "unrecoverable", "expired", "cancelled"].includes(job.status) || job.updatedAt >= cutoff);
    next.updatedAt = Date.now();
    writeUnlocked(next);
    return result;
  } });
}

export function recordMarketRecoveryJob(input: Omit<PersistedMarketRecoveryJob, "id" | "schemaVersion" | "updatedAt">): PersistedMarketRecoveryJob {
  if (!/^[A-Z0-9]{3,30}$/.test(input.symbol) || !Number.isSafeInteger(input.fromId) || !Number.isSafeInteger(input.toId)
    || input.fromId <= 0 || input.toId < input.fromId || input.toId - input.fromId > 10_000) throw new Error("ARENA_MARKET_RECOVERY_JOB_INVALID");
  return transact((state) => {
    const id = `${input.symbol}:${input.fromId}-${input.toId}`;
    const prior = state.jobs.find((job) => job.id === id);
    const nextJob: PersistedMarketRecoveryJob = {
      ...prior,
      ...input,
      schemaVersion: 1,
      id,
      updatedAt: Date.now(),
      completedAt: input.status === "recovered" || input.status === "unrecoverable" || input.status === "expired" || input.status === "cancelled" ? Date.now() : null,
    };
    if (prior) state.jobs = state.jobs.map((job) => job.id === id ? nextJob : job);
    else {
      if (state.jobs.length >= MAX_JOBS) throw new Error("ARENA_MARKET_RECOVERY_QUEUE_FULL");
      state.jobs.push(nextJob);
    }
    return { next: state, result: nextJob };
  });
}

export function appendMarketIntegrityDiagnostics(records: MarketIntegrityDiagnostic[]): void {
  if (!records.length) return;
  transact((state) => {
    const cutoff = Date.now() - DIAGNOSTIC_RETENTION_MS;
    const retained = state.diagnostics.filter((row) => row.at >= cutoff);
    const signatures = new Set(retained.map((row) => JSON.stringify(row)));
    for (const record of records) {
      const signature = JSON.stringify(record);
      if (!signatures.has(signature)) {
        retained.push(record);
        signatures.add(signature);
      }
    }
    state.diagnostics = retained.slice(-MAX_DIAGNOSTICS);
    return { next: state, result: undefined };
  });
}

export function listMarketRecoveryJobs(): PersistedMarketRecoveryJob[] {
  return withCrossProcessWriteLock({ root: directory(), id: "arena-market-integrity", errorPrefix: "ARENA_MARKET_INTEGRITY_LOCK", work: () => readUnlocked().jobs.map((job) => ({ ...job })) });
}

export function readMarketIntegrityState(): Readonly<StoreState> {
  return withCrossProcessWriteLock({ root: directory(), id: "arena-market-integrity", errorPrefix: "ARENA_MARKET_INTEGRITY_LOCK", work: () => readUnlocked() });
}

export function marketIntegrityStoragePath(): string { return stateFile(); }

export function __resetMarketIntegrityStoreForTests(): void {
  // Test callers isolate REXTORA_DATA_DIR and may remove only their own state.
  const file = stateFile();
  if (fs.existsSync(file)) fs.unlinkSync(file);
  for (const suffix of [".tmp", ".bak"]) if (fs.existsSync(`${file}${suffix}`)) fs.unlinkSync(`${file}${suffix}`);
}
