/**
 * Paper trading session persistence — AUTHORITATIVE commercial session ledger.
 * Writes only under data/rextora/paper-sessions/ — never touches SAFE strategy files.
 *
 * Schema version 2 expands identity + lifecycle fields. On read, v1 records migrate
 * deterministically via migratePaperSessionRecord (idempotent).
 *
 * @deprecated Direct createPaperSession({…}) that jumps to "active" is replaced by
 * preparePaperSession → approveAndStartPaperSession in paperSessionService.
 * Legacy createPaperSession remains as prepare+approve without executor start for
 * store-level tests; commercial API/UI must use paperSessionService.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  getStrategyById,
  setPaperActiveStrategy,
} from "../strategy/strategyStore";
import { isRetiredSafeFileName, isRetiredSafeId } from "../strategy/retiredSafeBaseline";
import {
  storedToDefinition,
  type StoredStrategyV1,
} from "../strategy/definition/bridge";
import { resolveStoredStrategyKind } from "../strategy/strategyTypes";
import { computeStrategyHash } from "../strategy/strategyHash";
import { parseStrategyExecutionProvenance } from "../strategy/strategyExecutionProvenance";
import { paperSessionsRootDefault } from "../storage/runtimePaths";
import { assertTestStoreIsNotProduction } from "../storage/testStoreGuard";
import type { EventSequenceCostModel } from "../strategy/eventSequenceCostModel";
import { snapshotPaperEventSequenceCostIfMissing } from "./paperEventSequenceCostModel";
import type { PaperEventSequenceCostAssumptions } from "./paperEventSequenceCostModel";
import type { PaperEventSequenceCostModelStatus } from "./paperEventSequenceCostLabels";
import { normalizePaperDrawdownDeviationAlertThresholdPct } from "./paperRiskPolicy";
import { getSavedBacktest } from "../backtest/backtestStore";
import {
  conditionBuilderPaperCostSnapshotsMatch,
  createConditionBuilderPaperCostSnapshot,
  parseConditionBuilderPaperCostSnapshot,
  type ConditionBuilderPaperCostSnapshot,
} from "./conditionBuilderPaperCostModel";

/** Canonical commercial Paper session status. */
export type PaperSessionStatus =
  | "pending_approval"
  | "ready"
  | "active"
  | "paused"
  | "risk_halted"
  | "stopped"
  | "failed";

export const PAPER_SESSION_SCHEMA_VERSION = 2 as const;

export type PaperExecutionMode = "paper";

export interface PaperSessionEvaluationCursor {
  key: string;
  candleOpenTime: number;
  passed: boolean;
  marketDataSource: "binance";
}

export interface PaperSession {
  schemaVersion: typeof PAPER_SESSION_SCHEMA_VERSION;
  /** Alias of id for commercial contract. */
  sessionId: string;
  id: string;
  /** Authenticated user who prepared this Paper session; null for legacy records. */
  ownerUserId?: string | null;
  /** Opaque service-derived binding for exact preparation replay after receipt loss. */
  preparationRequestIdentity?: { keyHash: string; requestHash: string };
  strategyId: string;
  strategyHash: string;
  /** Strategy params hash captured at session creation (never substitutes strategyHash). */
  paramsHash: string;
  /** Search candidate identity captured at promotion, when applicable. */
  sourceParamsHash: string | null;
  sourceResearchJobId: string | null;
  sourceTrialIteration: number | null;
  backtestRunId: string | null;
  /** @deprecated Prefer backtestRunId — kept for v1 read compatibility. */
  backtestResultId: string | null;
  /** @deprecated Prefer sourceResearchJobId. */
  linkedJobId: string | null;
  strategyName: string;
  displayAliasSnapshot: string | null;
  displayNameSnapshot: string | null;
  status: PaperSessionStatus;
  mode: PaperExecutionMode;
  /** Always false for Paper — no real exchange client calls. */
  exchangeCalled: false;
  symbol: string | null;
  timeframe: string | null;
  createdAt: string;
  startedAt: string | null;
  pausedAt: string | null;
  resumedAt: string | null;
  stoppedAt: string | null;
  updatedAt: string;
  heartbeatAt: string | null;
  stopReason: string | null;
  lastError: string | null;
  version: number;
  virtualBalance: number;
  realizedPnl: number;
  unrealizedPnl: number;
  tradeCount: number;
  signalCount: number;
  /** Counts are authoritative only from evaluationTrackingStartedAt onward. */
  evaluationCount?: number;
  rejectedEvaluationCount?: number;
  evaluationTrackingStartedAt?: string | null;
  evaluationCursors?: PaperSessionEvaluationCursor[];
  drawdown: number;
  /** Peak equity from realized session closes; null for legacy sessions without coverage. */
  realizedPeakEquity: number | null;
  /** Maximum peak-to-trough drawdown across realized session closes, as percent. */
  realizedMaxDrawdownPct: number | null;
  /** Start of the interval represented by the realized drawdown fields. */
  realizedDrawdownTrackingStartedAt: string | null;
  /** Session-frozen advisory Paper-vs-Backtest drawdown deviation limit (% points). */
  drawdownDeviationAlertThresholdPct?: number;
  /**
   * SAFE close IDs already applied to this session ledger.
   * Prevents double tradeCount / realizedPnl increments.
   */
  accountedCloseIds?: string[];
  /**
   * Persisted Event-Sequence cost model for Pattern Paper.
   * Absent on pre-A8.3 sessions — do not infer today's canonical default.
   */
  eventSequenceCostModel?: EventSequenceCostModel | null;
  eventSequenceCostModelStatus?: PaperEventSequenceCostModelStatus;
  eventSequenceCostAssumptions?: PaperEventSequenceCostAssumptions;
  /** Verified immutable Backtest cost contract for condition-builder Paper. */
  conditionBuilderCostSnapshot?: ConditionBuilderPaperCostSnapshot;
  /** Set when a v1 record was migrated. */
  migrationAudit?: {
    fromSchemaVersion: number;
    migratedAt: string;
    notes: string[];
  };
}

export interface PaperSessionStoreOptions {
  rootDir?: string;
}

export class PaperSessionError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = "PaperSessionError";
    this.code = code;
  }
}

export const DEFAULT_VIRTUAL_BALANCE = 10_000;

const TERMINAL: ReadonlySet<PaperSessionStatus> = new Set(["stopped", "failed"]);

/** Non-terminal sessions that own the commercial "current" slot. */
const CURRENT: ReadonlySet<PaperSessionStatus> = new Set([
  "pending_approval",
  "ready",
  "active",
  "paused",
  "risk_halted",
]);

/** Session capital displayed and used for SAFE Paper sizing. */
export function paperSessionCapitalUsdt(
  session: Pick<PaperSession, "virtualBalance" | "realizedPnl">,
): number {
  return Number((session.virtualBalance + session.realizedPnl).toFixed(8));
}

/**
 * Operator-facing runtime truth for Paper UI / read models.
 * active = executor may scan. risk_halted = halted, explicit resume required.
 */
export function paperSessionOperatorView(session: PaperSession): {
  scanning: boolean;
  resumable: boolean;
  haltReason: string | null;
  requiresOperatorAction: boolean;
  resumeRequiresOperator: true;
} {
  const haltReason =
    session.status === "risk_halted"
      ? session.lastError ?? session.stopReason ?? "리스크 한도 위반"
      : null;
  return {
    scanning: session.status === "active",
    resumable: session.status === "paused" || session.status === "risk_halted",
    haltReason,
    requiresOperatorAction:
      session.status === "paused" || session.status === "risk_halted",
    resumeRequiresOperator: true,
  };
}

function defaultRoot(): string {
  if (process.env.REXTORA_PAPER_SESSIONS_DIR) {
    return path.resolve(process.env.REXTORA_PAPER_SESSIONS_DIR);
  }
  return paperSessionsRootDefault();
}

function resolveRoot(options?: PaperSessionStoreOptions): string {
  return path.resolve(options?.rootDir ?? defaultRoot());
}

const PAPER_STORE_LOCK_TIMEOUT_MS = 15_000;
const PAPER_STORE_LOCK_POLL_MS = 20;
const PAPER_STORE_LOCK_OWNER_GRACE_MS = 250;
const PAPER_STORE_LOCK_SLEEP = new Int32Array(new SharedArrayBuffer(4));
const paperStoreLockContext = new AsyncLocalStorage<{ root: string; active: boolean }>();
const activePaperStoreLockRoots = new Set<string>();

function isPaperStoreLockOwnerAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function reclaimStalePaperRecoveryMarker(recoveryPath: string): boolean {
  let initialStat: fs.Stats;
  try {
    initialStat = fs.lstatSync(recoveryPath);
  } catch {
    return false;
  }
  if (!initialStat.isFile() || initialStat.isSymbolicLink()) return false;
  const readMarker = (): { pid: number; token: string } | null => {
    try {
      const value = JSON.parse(fs.readFileSync(recoveryPath, "utf8")) as { pid?: unknown; token?: unknown };
      if (!Number.isSafeInteger(value.pid) || Number(value.pid) <= 0 ||
          typeof value.token !== "string" || value.token.length === 0) return null;
      return { pid: Number(value.pid), token: value.token };
    } catch {
      return null;
    }
  };

  const initialMarker = readMarker();
  const markerIsStale = initialMarker
    ? !isPaperStoreLockOwnerAlive(initialMarker.pid)
    : Date.now() - initialStat.mtimeMs > PAPER_STORE_LOCK_OWNER_GRACE_MS;
  if (!markerIsStale) return false;

  let latestStat: fs.Stats;
  try {
    latestStat = fs.lstatSync(recoveryPath);
    if (!latestStat.isFile() || latestStat.isSymbolicLink() ||
        latestStat.dev !== initialStat.dev || latestStat.ino !== initialStat.ino) return false;
  } catch {
    return false;
  }
  const latestMarker = readMarker();

  if (initialMarker) {
    if (!latestMarker || latestMarker.pid !== initialMarker.pid || latestMarker.token !== initialMarker.token ||
        isPaperStoreLockOwnerAlive(initialMarker.pid)) return false;
  } else if (latestMarker || Date.now() - latestStat.mtimeMs <= PAPER_STORE_LOCK_OWNER_GRACE_MS) {
    return false;
  }

  try {
    fs.unlinkSync(recoveryPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
}

function reclaimStalePaperRecoveryTempFiles(recoveryPath: string): void {
  const directory = path.dirname(recoveryPath);
  const prefix = `${path.basename(recoveryPath)}.`;
  let names: string[];
  try {
    names = fs.readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }

  for (const name of names) {
    const match = name.startsWith(prefix)
      ? /^(\d+)\.([a-f0-9]{32})\.tmp$/.exec(name.slice(prefix.length))
      : null;
    if (!match) continue;
    const pid = Number(match[1]);
    if (!Number.isSafeInteger(pid) || pid <= 0 || isPaperStoreLockOwnerAlive(pid)) continue;

    const tempPath = path.join(directory, name);
    let initialStat: fs.Stats;
    try {
      initialStat = fs.lstatSync(tempPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (!initialStat.isFile() || initialStat.isSymbolicLink()) continue;

    let latestStat: fs.Stats;
    try {
      latestStat = fs.lstatSync(tempPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (!latestStat.isFile() || latestStat.isSymbolicLink() ||
        latestStat.dev !== initialStat.dev || latestStat.ino !== initialStat.ino ||
        isPaperStoreLockOwnerAlive(pid)) continue;

    try {
      fs.unlinkSync(tempPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

function releasePaperRecoveryMarker(recoveryPath: string, token: string): void {
  try {
    const marker = JSON.parse(fs.readFileSync(recoveryPath, "utf8")) as { pid?: unknown; token?: unknown };
    if (marker.pid === process.pid && marker.token === token) fs.unlinkSync(recoveryPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      // An ambiguous recovery marker is left for owner-aware recovery.
    }
  }
}

type PaperStoreLockHandle = {
  root: string;
  lockPath: string;
  ownerPath: string;
  token: string;
};

function tryAcquirePaperStoreLock(root: string, token: string): PaperStoreLockHandle | null {
  const lockPath = path.join(root, ".paper-session-store.lock");
  const ownerPath = path.join(lockPath, "owner.json");
  const recoveryPath = `${lockPath}.recovery`;
  try {
    fs.mkdirSync(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    let owner: { pid?: unknown; token?: unknown } | null = null;
    try {
      owner = JSON.parse(fs.readFileSync(ownerPath, "utf8")) as { pid?: unknown; token?: unknown };
    } catch {
      // A new owner may not have written its record yet.
    }
    const ownerPid = typeof owner?.pid === "number" ? owner.pid : null;
    let lockAgeMs = 0;
    try {
      lockAgeMs = Date.now() - fs.statSync(lockPath).mtimeMs;
    } catch {
      return null;
    }
    const ownerIsDead = ownerPid !== null && !isPaperStoreLockOwnerAlive(ownerPid);
    const uninitializedLongEnough = ownerPid === null && lockAgeMs > PAPER_STORE_LOCK_OWNER_GRACE_MS;
    if (!ownerIsDead && !uninitializedLongEnough) return null;

    const recoveryTempPath = `${recoveryPath}.${process.pid}.${token}.tmp`;
    let recoveryFd: number | null = null;
    let ownsRecovery = false;
    try {
      reclaimStalePaperRecoveryTempFiles(recoveryPath);
      recoveryFd = fs.openSync(recoveryTempPath, "wx", 0o600);
      fs.writeSync(recoveryFd, JSON.stringify({ pid: process.pid, token }));
      fs.fsyncSync(recoveryFd);
      fs.closeSync(recoveryFd);
      recoveryFd = null;
      try {
        fs.linkSync(recoveryTempPath, recoveryPath);
        ownsRecovery = true;
      } catch (publishError) {
        if ((publishError as NodeJS.ErrnoException).code !== "EEXIST") throw publishError;
        reclaimStalePaperRecoveryMarker(recoveryPath);
      }
      if (!ownsRecovery) return null;
      let latestOwner: { pid?: unknown; token?: unknown } | null = null;
      try {
        latestOwner = JSON.parse(fs.readFileSync(ownerPath, "utf8")) as { pid?: unknown; token?: unknown };
      } catch {
        // The recovery marker protects the uninitialized-owner branch.
      }
      const unchangedDeadOwner = ownerIsDead &&
        latestOwner?.pid === ownerPid &&
        latestOwner?.token === owner?.token &&
        !isPaperStoreLockOwnerAlive(ownerPid!);
      const stillUninitialized = uninitializedLongEnough && !latestOwner;
      if (unchangedDeadOwner || stillUninitialized) {
        fs.rmSync(lockPath, { recursive: true, force: true });
      }
    } catch (recoveryError) {
      if ((recoveryError as NodeJS.ErrnoException).code !== "EEXIST") throw recoveryError;
    } finally {
      if (recoveryFd !== null) fs.closeSync(recoveryFd);
      if (ownsRecovery) releasePaperRecoveryMarker(recoveryPath, token);
      try {
        fs.unlinkSync(recoveryTempPath);
      } catch (unlinkError) {
        if ((unlinkError as NodeJS.ErrnoException).code !== "ENOENT") throw unlinkError;
      }
    }
    return null;
  }

  const handle = { root, lockPath, ownerPath, token };
  let ownerFd: number | null = null;
  try {
    ownerFd = fs.openSync(ownerPath, "wx", 0o600);
    fs.writeSync(ownerFd, JSON.stringify({ pid: process.pid, token, acquiredAt: Date.now() }));
    fs.fsyncSync(ownerFd);
    fs.closeSync(ownerFd);
    ownerFd = null;
    let publishedOwner: { pid?: unknown; token?: unknown } | null = null;
    try {
      publishedOwner = JSON.parse(fs.readFileSync(ownerPath, "utf8")) as { pid?: unknown; token?: unknown };
    } catch {
      // The directory may have been reclaimed while this process was
      // publishing owner.json. Never enter the critical section on an
      // unverified or replaced lock path.
    }
    if (publishedOwner?.pid !== process.pid || publishedOwner.token !== token) return null;
    return handle;
  } catch (error) {
    if (ownerFd !== null) fs.closeSync(ownerFd);
    throw error;
  }
}

function releasePaperStoreLock(handle: PaperStoreLockHandle): void {
  let ownerMatches = false;
  try {
    const owner = JSON.parse(fs.readFileSync(handle.ownerPath, "utf8")) as { token?: unknown };
    ownerMatches = owner.token === handle.token;
  } catch {
    // Preserve ambiguous lock ownership for later safe recovery.
  }
  if (ownerMatches) fs.rmSync(handle.lockPath, { recursive: true, force: true });
}

function paperStoreLockContextRoot(root: string): boolean {
  const context = paperStoreLockContext.getStore();
  if (!context?.active) return false;
  if (context.root !== root) {
    throw new PaperSessionError("다른 Paper 저장소 잠금이 이미 유지 중입니다.", "PAPER_STORE_LOCKED");
  }
  return true;
}

function acquirePaperStoreLockSync(root: string): PaperStoreLockHandle {
  const token = crypto.randomBytes(16).toString("hex");
  const deadline = Date.now() + PAPER_STORE_LOCK_TIMEOUT_MS;
  while (true) {
    const handle = tryAcquirePaperStoreLock(root, token);
    if (handle) return handle;
    if (activePaperStoreLockRoots.has(root) || Date.now() >= deadline) {
      throw new PaperSessionError("Paper 저장소가 다른 쓰기 작업에서 잠겨 있습니다. 잠시 뒤 다시 시도해 주세요.", "PAPER_STORE_LOCKED");
    }
    Atomics.wait(PAPER_STORE_LOCK_SLEEP, 0, 0, PAPER_STORE_LOCK_POLL_MS);
  }
}

async function acquirePaperStoreLockAsync(root: string): Promise<PaperStoreLockHandle> {
  const token = crypto.randomBytes(16).toString("hex");
  const deadline = Date.now() + PAPER_STORE_LOCK_TIMEOUT_MS;
  while (true) {
    const handle = tryAcquirePaperStoreLock(root, token);
    if (handle) return handle;
    if (Date.now() >= deadline) {
      throw new PaperSessionError("Paper 저장소가 다른 쓰기 작업에서 잠겨 있습니다. 잠시 뒤 다시 시도해 주세요.", "PAPER_STORE_LOCKED");
    }
    await new Promise((resolve) => setTimeout(resolve, PAPER_STORE_LOCK_POLL_MS));
  }
}

/** Serialize synchronous Paper read-modify-write transactions across processes. */
export function withPaperSessionStoreWriteLock<T>(
  options: PaperSessionStoreOptions | undefined,
  work: () => T,
): T {
  const root = resolveRoot(options);
  if (paperStoreLockContextRoot(root)) return work();
  ensureDir(root);
  const lockPath = path.join(root, ".paper-session-store.lock");
  assertTestStoreIsNotProduction(lockPath);
  const handle = acquirePaperStoreLockSync(root);
  activePaperStoreLockRoots.add(root);
  const context = { root, active: true };
  try {
    return paperStoreLockContext.run(context, work);
  } finally {
    context.active = false;
    activePaperStoreLockRoots.delete(root);
    releasePaperStoreLock(handle);
  }
}

/** Keep the same cross-process lock while asynchronous Paper start work settles. */
export async function withPaperSessionStoreWriteLockAsync<T>(
  options: PaperSessionStoreOptions | undefined,
  work: () => T | Promise<T>,
): Promise<T> {
  const root = resolveRoot(options);
  if (paperStoreLockContextRoot(root)) return await work();
  ensureDir(root);
  const lockPath = path.join(root, ".paper-session-store.lock");
  assertTestStoreIsNotProduction(lockPath);
  const handle = await acquirePaperStoreLockAsync(root);
  activePaperStoreLockRoots.add(root);
  const context = { root, active: true };
  try {
    return await paperStoreLockContext.run(context, work);
  } finally {
    context.active = false;
    activePaperStoreLockRoots.delete(root);
    releasePaperStoreLock(handle);
  }
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function nowIso(): string {
  return new Date().toISOString();
}

function indexPath(root: string): string {
  return path.join(root, "index.json");
}

function sessionPath(root: string, id: string): string {
  if (!/^paper_[a-zA-Z0-9_-]+$/.test(id)) {
    throw new PaperSessionError("invalid paper session id", "INVALID_ID");
  }
  return path.join(root, `${id}.json`);
}

function writeJson(filePath: string, value: unknown): void {
  assertTestStoreIsNotProduction(filePath);
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(tmp, filePath);
}

function readJson<T>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return fallback;
  }
}

type SessionIndex = {
  version: 1;
  updatedAt: string;
  sessions: Array<{
    id: string;
    ownerUserId?: string | null;
    strategyId: string;
    status: PaperSessionStatus;
    updatedAt: string;
  }>;
};

function loadIndex(root: string): SessionIndex {
  const file = indexPath(root);
  if (!fs.existsSync(file)) {
    return {
      version: 1,
      updatedAt: nowIso(),
      sessions: [],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  } catch {
    throw new PaperSessionError(
      "corrupted Paper session index prevents a safe read or update",
      "CORRUPT_SESSION_INDEX",
    );
  }

  const corrupt = () => new PaperSessionError(
    "invalid Paper session index prevents a safe read or update",
    "CORRUPT_SESSION_INDEX",
  );
  if (
    !parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
    (parsed as Record<string, unknown>).version !== 1 ||
    typeof (parsed as Record<string, unknown>).updatedAt !== "string" ||
    !Array.isArray((parsed as Record<string, unknown>).sessions)
  ) {
    throw corrupt();
  }

  const sessions = (parsed as { sessions: unknown[] }).sessions;
  const ids = new Set<string>();
  for (const row of sessions) {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw corrupt();
    const value = row as Record<string, unknown>;
    if (
      typeof value.id !== "string" || !/^paper_[a-zA-Z0-9_-]+$/.test(value.id) ||
      ids.has(value.id) ||
      (value.ownerUserId !== undefined && value.ownerUserId !== null && typeof value.ownerUserId !== "string") ||
      typeof value.strategyId !== "string" || value.strategyId.length === 0 ||
      !["pending_approval", "ready", "active", "paused", "risk_halted", "stopped", "failed"].includes(String(value.status)) ||
      typeof value.updatedAt !== "string"
    ) {
      throw corrupt();
    }
    ids.add(value.id);
  }

  return parsed as SessionIndex;
}

function saveIndex(root: string, index: SessionIndex): void {
  writeJson(indexPath(root), { ...index, updatedAt: nowIso() });
}

function upsertIndexRow(root: string, session: PaperSession, index: SessionIndex): void {
  const row = {
    id: session.id,
    ownerUserId: session.ownerUserId ?? null,
    strategyId: session.strategyId,
    status: session.status,
    updatedAt: session.updatedAt,
  };
  const idx = index.sessions.findIndex((s) => s.id === session.id);
  if (idx >= 0) index.sessions[idx] = row;
  else index.sessions.unshift(row);
  saveIndex(root, index);
}

function assertNotRetiredSafeFileWrite(filePath: string): void {
  const base = path.basename(filePath);
  if (
    isRetiredSafeFileName(base) ||
    isRetiredSafeId(base.replace(/\.json$/i, ""))
  ) {
    throw new PaperSessionError(
      "paper session store must never write retired SAFE strategy file",
      "SAFE_WRITE_BLOCKED",
    );
  }
}

function asStatus(raw: unknown): PaperSessionStatus | null {
  if (
    raw === "pending_approval" ||
    raw === "ready" ||
    raw === "active" ||
    raw === "paused" ||
    raw === "risk_halted" ||
    raw === "stopped" ||
    raw === "failed"
  ) {
    return raw;
  }
  return null;
}

/**
 * Deterministic idempotent migration from legacy v1 (or partial) records to schema v2.
 * Never starts a migrated session. Preserves stopped/paused/active states.
 */
export function migratePaperSessionRecord(
  raw: Record<string, unknown>,
): PaperSession {
  const notes: string[] = [];
  if (raw.schemaVersion !== undefined && (
    typeof raw.schemaVersion !== "number" ||
    !Number.isSafeInteger(raw.schemaVersion) ||
    raw.schemaVersion < 0
  )) {
    throw new PaperSessionError(
      "corrupted session: invalid schema version",
      "CORRUPT_SESSION",
    );
  }
  if (typeof raw.schemaVersion === "number" && raw.schemaVersion > PAPER_SESSION_SCHEMA_VERSION) {
    throw new PaperSessionError(
      `Paper session schema ${raw.schemaVersion} is newer than supported schema ${PAPER_SESSION_SCHEMA_VERSION}; refusing a destructive downgrade.`,
      "UNSUPPORTED_SESSION_SCHEMA",
    );
  }
  const fromVersion =
    typeof raw.schemaVersion === "number" && Number.isFinite(raw.schemaVersion)
      ? Math.trunc(raw.schemaVersion)
      : 1;

  const id =
    typeof raw.id === "string" && raw.id.startsWith("paper_")
      ? raw.id
      : typeof raw.sessionId === "string" && raw.sessionId.startsWith("paper_")
        ? raw.sessionId
        : null;
  if (!id) {
    throw new PaperSessionError("corrupted session: missing id", "CORRUPT_SESSION");
  }

  const status = asStatus(raw.status);
  if (!status) {
    throw new PaperSessionError(
      `corrupted session: invalid status ${String(raw.status)}`,
      "CORRUPT_SESSION",
    );
  }

  const strategyId =
    typeof raw.strategyId === "string" && raw.strategyId.trim()
      ? raw.strategyId.trim()
      : null;
  if (!strategyId) {
    throw new PaperSessionError(
      "corrupted session: missing strategyId",
      "CORRUPT_SESSION",
    );
  }

  const strategyHash =
    typeof raw.strategyHash === "string" && raw.strategyHash.trim()
      ? raw.strategyHash
      : null;
  if (!strategyHash) {
    throw new PaperSessionError(
      "corrupted session: missing strategyHash",
      "CORRUPT_SESSION",
    );
  }

  const backtestRunId =
    (typeof raw.backtestRunId === "string" ? raw.backtestRunId : null) ??
    (typeof raw.backtestResultId === "string" ? raw.backtestResultId : null);

  const sourceResearchJobId =
    (typeof raw.sourceResearchJobId === "string"
      ? raw.sourceResearchJobId
      : null) ??
    (typeof raw.linkedJobId === "string" ? raw.linkedJobId : null);

  if (raw.backtestResultId && !raw.backtestRunId) {
    notes.push("mapped backtestResultId → backtestRunId");
  }
  if (raw.linkedJobId && !raw.sourceResearchJobId) {
    notes.push("mapped linkedJobId → sourceResearchJobId");
  }
  if (fromVersion < PAPER_SESSION_SCHEMA_VERSION) {
    notes.push(`migrated schema ${fromVersion} → ${PAPER_SESSION_SCHEMA_VERSION}`);
  }

  const createdAt =
    typeof raw.createdAt === "string"
      ? raw.createdAt
      : typeof raw.startedAt === "string"
        ? raw.startedAt
        : typeof raw.updatedAt === "string"
          ? raw.updatedAt
          : nowIso();

  const startedAt =
    typeof raw.startedAt === "string"
      ? raw.startedAt
      : status === "active" ||
          status === "paused" ||
          status === "risk_halted" ||
          status === "stopped"
        ? createdAt
        : null;

  const paramsHash =
    typeof raw.paramsHash === "string" && raw.paramsHash.trim()
      ? raw.paramsHash
      : typeof raw.sourceParamsHash === "string"
        ? raw.sourceParamsHash
        : "";

  if (!raw.paramsHash) notes.push("paramsHash derived from sourceParamsHash or empty");

  let preparationRequestIdentity: PaperSession["preparationRequestIdentity"];
  if (raw.preparationRequestIdentity !== undefined) {
    const identity = raw.preparationRequestIdentity;
    if (
      !identity || typeof identity !== "object" || Array.isArray(identity) ||
      !/^[a-f0-9]{64}$/i.test(String((identity as Record<string, unknown>).keyHash ?? "")) ||
      !/^[a-f0-9]{64}$/i.test(String((identity as Record<string, unknown>).requestHash ?? ""))
    ) {
      throw new PaperSessionError(
        "corrupted session: invalid preparation request identity",
        "CORRUPT_SESSION",
      );
    }
    preparationRequestIdentity = {
      keyHash: String((identity as Record<string, unknown>).keyHash).toLowerCase(),
      requestHash: String((identity as Record<string, unknown>).requestHash).toLowerCase(),
    };
  }

  let drawdownDeviationAlertThresholdPct: number;
  try {
    drawdownDeviationAlertThresholdPct = normalizePaperDrawdownDeviationAlertThresholdPct(
      raw.drawdownDeviationAlertThresholdPct,
    );
  } catch {
    throw new PaperSessionError(
      "corrupted session: invalid drawdown advisory threshold",
      "CORRUPT_SESSION",
    );
  }

  const session: PaperSession = {
    schemaVersion: PAPER_SESSION_SCHEMA_VERSION,
    sessionId: id,
    id,
    ownerUserId:
      typeof raw.ownerUserId === "string" && raw.ownerUserId.trim()
        ? raw.ownerUserId.trim()
        : null,
    ...(preparationRequestIdentity ? { preparationRequestIdentity } : {}),
    conditionBuilderCostSnapshot:
      parseConditionBuilderPaperCostSnapshot(raw.conditionBuilderCostSnapshot) ?? undefined,
    strategyId,
    strategyHash,
    paramsHash,
    sourceParamsHash:
      typeof raw.sourceParamsHash === "string" || raw.sourceParamsHash === null
        ? (raw.sourceParamsHash as string | null)
        : null,
    sourceResearchJobId,
    sourceTrialIteration:
      typeof raw.sourceTrialIteration === "number" &&
      Number.isFinite(raw.sourceTrialIteration)
        ? Math.trunc(raw.sourceTrialIteration)
        : null,
    backtestRunId,
    backtestResultId: backtestRunId,
    linkedJobId: sourceResearchJobId,
    strategyName:
      typeof raw.strategyName === "string" ? raw.strategyName : strategyId,
    displayAliasSnapshot:
      typeof raw.displayAliasSnapshot === "string" ||
      raw.displayAliasSnapshot === null
        ? (raw.displayAliasSnapshot as string | null)
        : null,
    displayNameSnapshot:
      typeof raw.displayNameSnapshot === "string" ||
      raw.displayNameSnapshot === null
        ? (raw.displayNameSnapshot as string | null)
        : null,
    status,
    mode: "paper",
    exchangeCalled: false,
    symbol:
      typeof raw.symbol === "string"
        ? raw.symbol.toUpperCase()
        : raw.symbol === null
          ? null
          : null,
    timeframe:
      typeof raw.timeframe === "string"
        ? raw.timeframe
        : raw.timeframe === null
          ? null
          : null,
    createdAt,
    startedAt,
    pausedAt: typeof raw.pausedAt === "string" ? raw.pausedAt : null,
    resumedAt: typeof raw.resumedAt === "string" ? raw.resumedAt : null,
    stoppedAt: typeof raw.stoppedAt === "string" ? raw.stoppedAt : null,
    updatedAt:
      typeof raw.updatedAt === "string" ? raw.updatedAt : createdAt,
    heartbeatAt:
      typeof raw.heartbeatAt === "string" ? raw.heartbeatAt : null,
    stopReason:
      typeof raw.stopReason === "string" ? raw.stopReason : null,
    lastError: typeof raw.lastError === "string" ? raw.lastError : null,
    version:
      typeof raw.version === "number" && Number.isFinite(raw.version)
        ? Math.max(1, Math.trunc(raw.version))
        : 1,
    virtualBalance:
      typeof raw.virtualBalance === "number" && Number.isFinite(raw.virtualBalance)
        ? raw.virtualBalance
        : DEFAULT_VIRTUAL_BALANCE,
    realizedPnl:
      typeof raw.realizedPnl === "number" && Number.isFinite(raw.realizedPnl)
        ? raw.realizedPnl
        : 0,
    unrealizedPnl:
      typeof raw.unrealizedPnl === "number" && Number.isFinite(raw.unrealizedPnl)
        ? raw.unrealizedPnl
        : 0,
    tradeCount:
      typeof raw.tradeCount === "number" && Number.isFinite(raw.tradeCount)
        ? Math.trunc(raw.tradeCount)
        : 0,
    signalCount:
      typeof raw.signalCount === "number" && Number.isFinite(raw.signalCount)
        ? Math.trunc(raw.signalCount)
        : 0,
    evaluationCount:
      typeof raw.evaluationCount === "number" && Number.isSafeInteger(raw.evaluationCount) && raw.evaluationCount >= 0
        ? raw.evaluationCount
        : 0,
    rejectedEvaluationCount:
      typeof raw.rejectedEvaluationCount === "number" && Number.isSafeInteger(raw.rejectedEvaluationCount) && raw.rejectedEvaluationCount >= 0
        ? raw.rejectedEvaluationCount
        : 0,
    evaluationTrackingStartedAt:
      typeof raw.evaluationTrackingStartedAt === "string"
        ? raw.evaluationTrackingStartedAt
        : null,
    evaluationCursors: Array.isArray(raw.evaluationCursors)
      ? raw.evaluationCursors.filter((cursor): cursor is PaperSessionEvaluationCursor =>
          Boolean(cursor && typeof cursor === "object" &&
            typeof (cursor as PaperSessionEvaluationCursor).key === "string" &&
            Number.isSafeInteger((cursor as PaperSessionEvaluationCursor).candleOpenTime) &&
            (cursor as PaperSessionEvaluationCursor).candleOpenTime >= 0 &&
            typeof (cursor as PaperSessionEvaluationCursor).passed === "boolean" &&
            (cursor as PaperSessionEvaluationCursor).marketDataSource === "binance"),
        )
      : [],
    drawdown:
      typeof raw.drawdown === "number" && Number.isFinite(raw.drawdown)
        ? raw.drawdown
        : 0,
    realizedPeakEquity:
      typeof raw.realizedPeakEquity === "number" &&
      Number.isFinite(raw.realizedPeakEquity) &&
      raw.realizedPeakEquity > 0
        ? raw.realizedPeakEquity
        : null,
    realizedMaxDrawdownPct:
      typeof raw.realizedMaxDrawdownPct === "number" &&
      Number.isFinite(raw.realizedMaxDrawdownPct) &&
      raw.realizedMaxDrawdownPct >= 0
        ? raw.realizedMaxDrawdownPct
        : null,
    realizedDrawdownTrackingStartedAt:
      typeof raw.realizedDrawdownTrackingStartedAt === "string"
        ? raw.realizedDrawdownTrackingStartedAt
        : null,
    drawdownDeviationAlertThresholdPct,
    accountedCloseIds: Array.isArray(raw.accountedCloseIds)
      ? raw.accountedCloseIds.filter(
          (id): id is string => typeof id === "string" && id.length > 0,
        )
      : undefined,
  };

  const persistedModel =
    raw.eventSequenceCostModel === "event_sequence_execution_price_v1" ||
    raw.eventSequenceCostModel === "event_sequence_ledger_v0"
      ? raw.eventSequenceCostModel
      : raw.eventSequenceCostModel === null
        ? null
        : undefined;
  if (persistedModel !== undefined) {
    session.eventSequenceCostModel = persistedModel;
  }
  if (
    raw.eventSequenceCostModelStatus === "not_applicable" ||
    raw.eventSequenceCostModelStatus === "canonical" ||
    raw.eventSequenceCostModelStatus === "legacy" ||
    raw.eventSequenceCostModelStatus === "unresolved"
  ) {
    session.eventSequenceCostModelStatus = raw.eventSequenceCostModelStatus;
  }
  if (
    raw.eventSequenceCostAssumptions &&
    typeof raw.eventSequenceCostAssumptions === "object"
  ) {
    const costs = raw.eventSequenceCostAssumptions as Record<string, unknown>;
    session.eventSequenceCostAssumptions = {
      feeRate:
        typeof costs.feeRate === "number" && Number.isFinite(costs.feeRate)
          ? costs.feeRate
          : 0.0004,
      slippageRate:
        typeof costs.slippageRate === "number" &&
        Number.isFinite(costs.slippageRate)
          ? costs.slippageRate
          : 0.0002,
      fundingRate:
        typeof costs.fundingRate === "number" &&
        Number.isFinite(costs.fundingRate)
          ? costs.fundingRate
          : 0.0001,
      applyFunding: costs.applyFunding === true,
      applySpread: costs.applySpread === true,
      spreadRate:
        typeof costs.spreadRate === "number" && Number.isFinite(costs.spreadRate)
          ? costs.spreadRate
          : 0.0001,
    };
  }

  if (notes.length > 0 && fromVersion < PAPER_SESSION_SCHEMA_VERSION) {
    session.migrationAudit = {
      fromSchemaVersion: fromVersion,
      migratedAt: nowIso(),
      notes,
    };
  } else if (
    raw.migrationAudit &&
    typeof raw.migrationAudit === "object" &&
    raw.migrationAudit !== null
  ) {
    session.migrationAudit = raw.migrationAudit as PaperSession["migrationAudit"];
  }

  return session;
}

function persistSession(root: string, session: PaperSession): PaperSession {
  return withPaperSessionStoreWriteLock({ rootDir: root }, () => {
    const fp = sessionPath(root, session.id);
    assertNotRetiredSafeFileWrite(fp);
    if (fs.existsSync(fp)) {
      let previous: Record<string, unknown>;
      try {
        previous = JSON.parse(fs.readFileSync(fp, "utf8")) as Record<string, unknown>;
      } catch {
        throw new PaperSessionError("corrupted session JSON prevents a safe update", "CORRUPT_SESSION");
      }
      const previousVersion = typeof previous.version === "number" && Number.isFinite(previous.version)
        ? Math.max(1, Math.trunc(previous.version))
        : 1;
      const migrationRewrite = previous.schemaVersion !== PAPER_SESSION_SCHEMA_VERSION ||
        !previous.sessionId || !previous.paramsHash;
      if (
        session.version !== previousVersion + 1 &&
        !(migrationRewrite && session.version === previousVersion)
      ) {
        throw new PaperSessionError(
          "Paper session changed during this update; the stale write was rejected.",
          "PAPER_SESSION_CONCURRENT_WRITE",
        );
      }
    }
    // Validate the existing index before writing the session record. Treating a
    // corrupt index as empty would silently orphan every other indexed session.
    const index = loadIndex(root);
    const normalized: PaperSession = {
      ...session,
      schemaVersion: PAPER_SESSION_SCHEMA_VERSION,
      sessionId: session.id,
      mode: "paper",
      exchangeCalled: false,
      backtestResultId: session.backtestRunId,
      linkedJobId: session.sourceResearchJobId,
    };
    writeJson(fp, normalized);
    upsertIndexRow(root, normalized, index);
    return normalized;
  });
}

function readSessionRaw(root: string, id: string): PaperSession | null {
  const fp = sessionPath(root, id);
  if (!fs.existsSync(fp)) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(fs.readFileSync(fp, "utf8")) as Record<string, unknown>;
  } catch {
    throw new PaperSessionError(
      `corrupted session JSON: ${id}`,
      "CORRUPT_SESSION",
    );
  }
  const migrated = migratePaperSessionRecord(parsed);
  // Persist migration when schema advanced (idempotent rewrite).
  if (
    parsed.schemaVersion !== PAPER_SESSION_SCHEMA_VERSION ||
    !parsed.sessionId ||
    !parsed.paramsHash
  ) {
    persistSession(root, migrated);
  }
  return migrated;
}

/** Repair only an exact, already-persisted session's missing or stale index row. */
export function ensurePaperSessionIndexed(
  expected: PaperSession,
  options?: PaperSessionStoreOptions,
): void {
  withPaperSessionStoreWriteLock(options, () => {
    const root = resolveRoot(options);
    const persisted = readSessionRaw(root, expected.id);
    if (
      !persisted ||
      persisted.sessionId !== expected.sessionId ||
      persisted.ownerUserId !== expected.ownerUserId ||
      persisted.strategyId !== expected.strategyId ||
      persisted.strategyHash !== expected.strategyHash ||
      persisted.paramsHash !== expected.paramsHash ||
      persisted.version !== expected.version ||
      persisted.status !== expected.status ||
      persisted.updatedAt !== expected.updatedAt
    ) {
      throw new PaperSessionError(
        "persisted Paper session changed during index recovery",
        "PAPER_SESSION_INDEX_CONFLICT",
      );
    }

    const index = loadIndex(root);
    const row = index.sessions.find((candidate) => candidate.id === persisted.id);
    if (row) {
      if (
        row.strategyId !== persisted.strategyId ||
        (row.ownerUserId ?? null) !== (persisted.ownerUserId ?? null)
      ) {
        throw new PaperSessionError(
          "Paper session index identity conflicts with the persisted session",
          "PAPER_SESSION_INDEX_CONFLICT",
        );
      }
      if (row.status === persisted.status && row.updatedAt === persisted.updatedAt) return;
    }

    upsertIndexRow(root, persisted, index);
  });
}

function bump(session: PaperSession, patch: Partial<PaperSession>): PaperSession {
  return {
    ...session,
    ...patch,
    version: session.version + 1,
    updatedAt: nowIso(),
    sessionId: session.id,
    mode: "paper",
    exchangeCalled: false,
  };
}

function resolveIdentityFromStrategy(strategyId: string): {
  strategy: StoredStrategyV1;
  strategyHash: string;
  paramsHash: string;
  sourceParamsHash: string | null;
  sourceResearchJobId: string | null;
  sourceTrialIteration: number | null;
  strategyName: string;
  displayAliasSnapshot: string | null;
  displayNameSnapshot: string | null;
  timeframe: string | null;
} {
  const strategy = getStrategyById(strategyId);
  if (!strategy) {
    throw new PaperSessionError(
      `strategy not found: ${strategyId}`,
      "STRATEGY_NOT_FOUND",
    );
  }
  const hydrated = getStrategyById(strategy.id) ?? strategy;
  const strategyHash =
    hydrated.strategyHash ??
    computeStrategyHash(storedToDefinition(hydrated as StoredStrategyV1));
  const parsedExecutionProvenance = parseStrategyExecutionProvenance(
    hydrated.executionProvenance,
  );
  if (
    hydrated.executionProvenance != null &&
    parsedExecutionProvenance.kind === "invalid"
  ) {
    throw new PaperSessionError(
      "저장된 전략의 탐색 출처를 확인할 수 없어 Paper 준비를 중단했습니다.",
      "INVALID_RESEARCH_PROVENANCE",
    );
  }
  const meta = (hydrated.definition?.metadata ?? {}) as Record<string, unknown>;
  const structuredProvenance = parsedExecutionProvenance.kind === "ok"
    ? parsedExecutionProvenance.value
    : null;
  const metadataTrial =
    typeof meta.sourceTrialIteration === "number" && Number.isSafeInteger(meta.sourceTrialIteration) && meta.sourceTrialIteration >= 0
      ? meta.sourceTrialIteration
      : typeof meta.trialIteration === "number" && Number.isSafeInteger(meta.trialIteration) && meta.trialIteration >= 0
        ? meta.trialIteration
        : null;
  const metadataJobId =
    typeof meta.sourceResearchJobId === "string" && meta.sourceResearchJobId.trim()
      ? meta.sourceResearchJobId.trim()
      : typeof meta.linkedJobId === "string" && meta.linkedJobId.trim()
        ? meta.linkedJobId.trim()
        : null;
  const jobId = structuredProvenance
    ? structuredProvenance.sourceResearchJobId?.trim() || null
    : metadataJobId;
  const trial = structuredProvenance
    ? jobId && Number.isSafeInteger(structuredProvenance.sourceIteration) && structuredProvenance.sourceIteration! >= 0
      ? structuredProvenance.sourceIteration!
      : null
    : jobId
      ? metadataTrial
      : null;

  return {
    strategy: hydrated as StoredStrategyV1,
    strategyHash,
    paramsHash: hydrated.paramsHash ?? "",
    sourceParamsHash: hydrated.sourceParamsHash ?? hydrated.paramsHash ?? null,
    sourceResearchJobId: jobId,
    sourceTrialIteration: trial,
    strategyName:
      hydrated.displayAlias ?? hydrated.displayName ?? hydrated.name,
    displayAliasSnapshot: hydrated.displayAlias ?? null,
    displayNameSnapshot: hydrated.displayName ?? null,
    timeframe:
      typeof hydrated.definition?.timeframe === "string"
        ? hydrated.definition.timeframe
        : hydrated.timeframe !== "unknown"
          ? hydrated.timeframe
          : null,
  };
}

/**
 * Final Paper execution boundary. Keep unsupported condition-builder execution
 * blocked for every activation/resume caller, not only the one-step start API.
 */
export function assertPaperStrategyExecutionSupported(
  strategyId: string,
  session?: PaperSession,
): void {
  const strategy = getStrategyById(strategyId);
  if (!strategy) {
    throw new PaperSessionError(
      "전략을 찾을 수 없어 Paper 실행을 시작할 수 없습니다.",
      "STRATEGY_NOT_FOUND",
    );
  }
  const strategyKind = resolveStoredStrategyKind(strategy);
  if (!strategyKind) {
    throw new PaperSessionError(
      "저장된 전략 유형이 지원되지 않거나 전략 정의와 일치하지 않아 Paper 실행을 차단했습니다.",
      "STRATEGY_EXECUTION_UNSUPPORTED",
    );
  }
  if (
    strategyKind === "condition_builder" &&
    strategy.definition?.eventSequence == null
  ) {
    const snapshot = parseConditionBuilderPaperCostSnapshot(
      session?.conditionBuilderCostSnapshot,
    );
    const runId = session?.backtestRunId ?? session?.backtestResultId ?? null;
    const run = runId ? getSavedBacktest(runId) : null;
    const evidenceSnapshot = run && session?.ownerUserId && strategy.strategyHash
      ? createConditionBuilderPaperCostSnapshot({
          run,
          expectedOwnerUserId: session.ownerUserId,
          expectedStrategyId: strategy.id,
          expectedStrategyHash: strategy.strategyHash,
        })
      : null;
    if (
      !session ||
      session.strategyId !== strategy.id ||
      session.strategyHash !== strategy.strategyHash ||
      session.ownerUserId !== snapshot?.ownerUserId ||
      session.backtestRunId !== snapshot?.sourceBacktestRunId ||
      !conditionBuilderPaperCostSnapshotsMatch(snapshot, evidenceSnapshot)
    ) {
      throw new PaperSessionError(
        "조건 빌더 Paper는 동일 전략의 소유자 검증된 완료 백테스트와 비용 가정이 확인되어야 시작할 수 있습니다.",
        "STRATEGY_EXECUTION_UNSUPPORTED",
      );
    }
  }
}

function stopCurrentNonTerminal(
  options?: PaperSessionStoreOptions,
  exceptId?: string,
  requestingOwnerUserId?: string | null,
): void {
  const current = getCurrentPaperSession(options);
  if (current && current.id !== exceptId && CURRENT.has(current.status)) {
    if ((current.ownerUserId ?? null) !== (requestingOwnerUserId ?? null)) {
      throw new PaperSessionError(
        "Paper execution slot is currently occupied",
        "PAPER_SLOT_OWNED",
      );
    }
    stopPaperSession(current.id, options, "replaced_by_new_session");
  }
}

export type PreparePaperSessionInput = {
  strategyId: string;
  /** Request-scoped replay key; used by the service, never persisted in the session. */
  idempotencyKey?: string;
  /** Service-assigned identity for crash-safe idempotent preparation; never accepted from the API body. */
  requestedSessionId?: string;
  /** Service-derived opaque hashes; never accepted from the API body. */
  preparationRequestIdentity?: { keyHash: string; requestHash: string };
  /** Optional approval-time identity guard for Agent/UI preparation plans. */
  expectedStrategyHash?: string | null;
  /** Server-derived authenticated owner; never accept this from request JSON. */
  ownerUserId?: string | null;
  virtualBalance?: number;
  /** Advisory Paper-vs-linked-Backtest drawdown deviation limit, in percentage points. */
  drawdownDeviationAlertThresholdPct?: number;
  backtestRunId?: string | null;
  /** @deprecated use backtestRunId */
  backtestResultId?: string | null;
  sourceResearchJobId?: string | null;
  linkedJobId?: string | null;
  sourceTrialIteration?: number | null;
  symbol?: string | null;
  timeframe?: string | null;
  /** When true, status is pending_approval; otherwise ready. */
  requireApproval?: boolean;
  /** Fail atomically instead of replacing a current session (AI approval path). */
  requireEmptySlot?: boolean;
  /** Server-derived only. Commercial callers re-resolve this from saved Backtest evidence. */
  conditionBuilderCostSnapshot?: ConditionBuilderPaperCostSnapshot | null;
};

/**
 * Prepare a Paper session without starting execution.
 * Status: pending_approval | ready.
 */
function preparePaperSessionUnlocked(
  input: PreparePaperSessionInput,
  options?: PaperSessionStoreOptions,
): PaperSession {
  let drawdownDeviationAlertThresholdPct: number;
  try {
    drawdownDeviationAlertThresholdPct = normalizePaperDrawdownDeviationAlertThresholdPct(
      input.drawdownDeviationAlertThresholdPct,
    );
  } catch {
    throw new PaperSessionError(
      "Paper 낙폭 검토 기준은 1~25%p 범위에서 0.5%p 단위로 설정해야 합니다.",
      "INVALID_PAPER_DRAWDOWN_ALERT_THRESHOLD",
    );
  }
  const strategyId = input.strategyId?.trim();
  if (!strategyId) {
    throw new PaperSessionError("strategyId required", "STRATEGY_REQUIRED");
  }

  const identity = resolveIdentityFromStrategy(strategyId);
  if (
    input.expectedStrategyHash &&
    input.expectedStrategyHash !== identity.strategyHash
  ) {
    throw new PaperSessionError(
      "전략 정의가 승인 후 변경되어 Paper 세션을 준비하지 않았습니다. 최신 전략으로 다시 검토해 주세요.",
      "STRATEGY_CHANGED_AFTER_APPROVAL",
    );
  }
  const root = resolveRoot(options);
  ensureDir(root);
  if (input.requireEmptySlot && getCurrentPaperSession(options)) {
    throw new PaperSessionError(
      "Paper execution slot is currently occupied",
      "PAPER_SLOT_OCCUPIED",
    );
  }
  const requestedSessionId = input.requestedSessionId?.trim() || null;
  if (requestedSessionId) {
    if (!/^paper_[a-f0-9-]{36}$/i.test(requestedSessionId)) {
      throw new PaperSessionError("Paper 세션 식별자가 올바르지 않습니다.", "INVALID_SESSION_ID");
    }
    if (readSessionRaw(root, requestedSessionId)) {
      throw new PaperSessionError(
        "Paper 준비 영수증에 연결된 세션 식별자가 이미 사용되어 덮어쓰기를 차단했습니다.",
        "SESSION_ID_COLLISION",
      );
    }
  }
  stopCurrentNonTerminal(options, undefined, input.ownerUserId ?? null);

  // Registry flag is policy/eligibility only — sync to this strategy for UX.
  setPaperActiveStrategy(identity.strategy.id);

  const now = nowIso();
  const backtestRunId =
    input.backtestRunId ?? input.backtestResultId ?? null;
  const sourceResearchJobId =
    input.sourceResearchJobId ??
    input.linkedJobId ??
    identity.sourceResearchJobId;
  const status: PaperSessionStatus = input.requireApproval
    ? "pending_approval"
    : "ready";

  const session: PaperSession = {
    schemaVersion: PAPER_SESSION_SCHEMA_VERSION,
    sessionId: "",
    id: requestedSessionId ?? `paper_${crypto.randomUUID()}`,
    ownerUserId: input.ownerUserId?.trim() || null,
    ...(input.preparationRequestIdentity
      ? { preparationRequestIdentity: { ...input.preparationRequestIdentity } }
      : {}),
    strategyId: identity.strategy.id,
    strategyHash: identity.strategyHash,
    paramsHash: identity.paramsHash,
    sourceParamsHash: identity.sourceParamsHash,
    sourceResearchJobId,
    sourceTrialIteration:
      input.sourceTrialIteration ?? identity.sourceTrialIteration,
    backtestRunId,
    backtestResultId: backtestRunId,
    conditionBuilderCostSnapshot:
      parseConditionBuilderPaperCostSnapshot(input.conditionBuilderCostSnapshot) ?? undefined,
    linkedJobId: sourceResearchJobId,
    strategyName: identity.strategyName,
    displayAliasSnapshot: identity.displayAliasSnapshot,
    displayNameSnapshot: identity.displayNameSnapshot,
    status,
    mode: "paper",
    exchangeCalled: false,
    symbol: input.symbol ? String(input.symbol).toUpperCase() : null,
    timeframe: input.timeframe ?? identity.timeframe,
    createdAt: now,
    startedAt: null,
    pausedAt: null,
    resumedAt: null,
    stoppedAt: null,
    updatedAt: now,
    heartbeatAt: null,
    stopReason: null,
    lastError: null,
    version: 1,
    virtualBalance:
      typeof input.virtualBalance === "number" &&
      Number.isFinite(input.virtualBalance)
        ? input.virtualBalance
        : DEFAULT_VIRTUAL_BALANCE,
    realizedPnl: 0,
    unrealizedPnl: 0,
    tradeCount: 0,
    signalCount: 0,
    evaluationCount: 0,
    rejectedEvaluationCount: 0,
    evaluationTrackingStartedAt: null,
    evaluationCursors: [],
    drawdown: 0,
    realizedPeakEquity:
      typeof input.virtualBalance === "number" &&
      Number.isFinite(input.virtualBalance) &&
      input.virtualBalance > 0
        ? input.virtualBalance
        : DEFAULT_VIRTUAL_BALANCE,
    realizedMaxDrawdownPct: 0,
    realizedDrawdownTrackingStartedAt: now,
    drawdownDeviationAlertThresholdPct,
  };
  const costSnapshot = snapshotPaperEventSequenceCostIfMissing({
    session,
    strategy: identity.strategy as StoredStrategyV1,
  });
  session.eventSequenceCostModel = costSnapshot.eventSequenceCostModel;
  session.eventSequenceCostModelStatus =
    costSnapshot.eventSequenceCostModelStatus;
  session.eventSequenceCostAssumptions =
    costSnapshot.eventSequenceCostAssumptions;
  session.sessionId = session.id;
  return persistSession(root, session);
}

export function preparePaperSession(
  input: PreparePaperSessionInput,
  options?: PaperSessionStoreOptions,
): PaperSession {
  return withPaperSessionStoreWriteLock(options, () => preparePaperSessionUnlocked(input, options));
}

/** Prove a receipt-bound Paper ID has no committed or ambiguous session write. */
export function assertPaperSessionIdUnpersisted(
  id: string,
  options?: PaperSessionStoreOptions,
): void {
  withPaperSessionStoreWriteLock(options, () => {
    const root = resolveRoot(options);
    const file = sessionPath(root, id);
    const indexFile = indexPath(root);
    if (
      fs.existsSync(file) ||
      fs.existsSync(`${file}.tmp`) ||
      fs.existsSync(`${indexFile}.tmp`)
    ) {
      throw new PaperSessionError(
        "Paper 준비 ID에 연결된 저장 중 데이터가 있어 재생성을 차단했습니다.",
        "IDEMPOTENCY_OUTCOME_UNKNOWN",
      );
    }
    if (!fs.existsSync(indexFile)) return;

    let index: unknown;
    try {
      index = JSON.parse(fs.readFileSync(indexFile, "utf8"));
    } catch {
      throw new PaperSessionError(
        "Paper 세션 인덱스를 확인할 수 없어 준비 복구를 차단했습니다.",
        "IDEMPOTENCY_OUTCOME_UNKNOWN",
      );
    }
    if (
      !index || typeof index !== "object" ||
      (index as { version?: unknown }).version !== 1 ||
      !Array.isArray((index as { sessions?: unknown }).sessions) ||
      (index as { sessions: unknown[] }).sessions.some((entry) =>
        !entry || typeof entry !== "object" ||
        typeof (entry as { id?: unknown }).id !== "string" ||
        typeof (entry as { strategyId?: unknown }).strategyId !== "string" ||
        asStatus((entry as { status?: unknown }).status) === null
      )
    ) {
      throw new PaperSessionError(
        "Paper 세션 인덱스를 검증할 수 없어 준비 복구를 차단했습니다.",
        "IDEMPOTENCY_OUTCOME_UNKNOWN",
      );
    }
    if ((index as { sessions: Array<{ id: string }> }).sessions.some((row) => row.id === id)) {
      throw new PaperSessionError(
        "Paper 준비 ID가 인덱스에 이미 존재해 덮어쓰기를 차단했습니다.",
        "IDEMPOTENCY_OUTCOME_UNKNOWN",
      );
    }
  });
}

/**
 * Complete only a fully parseable atomic temp whose identity is verified by
 * the exact durable prepare receipt. A malformed, mismatched, or indexed temp
 * remains ambiguous and must not be promoted.
 */
export function recoverExactPreparedPaperSessionTemp(
  id: string,
  matchesExpectedRequest: (session: PaperSession) => boolean,
  options?: PaperSessionStoreOptions,
): PaperSession | null {
  return withPaperSessionStoreWriteLock(options, () => {
    const root = resolveRoot(options);
    const file = sessionPath(root, id);
    const temporary = `${file}.tmp`;
    if (fs.existsSync(file) || !fs.existsSync(temporary)) return null;

    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(temporary, "utf8"));
    } catch {
      throw new PaperSessionError(
        "Paper 준비 임시 저장본을 검증할 수 없어 복구를 차단했습니다.",
        "IDEMPOTENCY_OUTCOME_UNKNOWN",
      );
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new PaperSessionError(
        "Paper 준비 임시 저장본이 유효하지 않아 복구를 차단했습니다.",
        "IDEMPOTENCY_OUTCOME_UNKNOWN",
      );
    }

    const rawRecord = raw as Record<string, unknown>;
    if (
      rawRecord.schemaVersion !== PAPER_SESSION_SCHEMA_VERSION ||
      rawRecord.id !== id || rawRecord.sessionId !== id ||
      rawRecord.mode !== "paper" || rawRecord.exchangeCalled !== false
    ) {
      throw new PaperSessionError(
        "Paper 준비 임시 저장본의 저장 형식이나 식별자가 예약된 요청과 일치하지 않습니다.",
        "IDEMPOTENCY_OUTCOME_UNKNOWN",
      );
    }

    let candidate: PaperSession;
    try {
      candidate = migratePaperSessionRecord(rawRecord);
    } catch {
      throw new PaperSessionError(
        "Paper 준비 임시 저장본의 세션 필드를 검증할 수 없어 복구를 차단했습니다.",
        "IDEMPOTENCY_OUTCOME_UNKNOWN",
      );
    }
    if (
      candidate.id !== id || candidate.sessionId !== id ||
      candidate.mode !== "paper" || candidate.exchangeCalled !== false ||
      (candidate.status !== "ready" && candidate.status !== "pending_approval") ||
      candidate.version !== 1 || candidate.startedAt !== null ||
      !matchesExpectedRequest(candidate)
    ) {
      throw new PaperSessionError(
        "Paper 준비 임시 저장본이 예약 요청과 일치하지 않아 복구를 차단했습니다.",
        "IDEMPOTENCY_OUTCOME_UNKNOWN",
      );
    }

    const index = loadIndex(root);
    if (index.sessions.some((row) => row.id === id)) {
      throw new PaperSessionError(
        "Paper 준비 임시 저장본과 세션 인덱스가 충돌해 복구를 차단했습니다.",
        "IDEMPOTENCY_OUTCOME_UNKNOWN",
      );
    }

    assertTestStoreIsNotProduction(file);
    fs.renameSync(temporary, file);
    upsertIndexRow(root, candidate, index);
    return candidate;
  });
}

/**
 * Move pending_approval → ready (human reviewed, still not executing).
 */
function markPaperSessionReadyUnlocked(
  id: string,
  options?: PaperSessionStoreOptions,
): PaperSession {
  const root = resolveRoot(options);
  const session = readSessionRaw(root, id);
  if (!session) {
    throw new PaperSessionError(`session not found: ${id}`, "NOT_FOUND");
  }
  if (session.status === "ready") return session;
  if (session.status !== "pending_approval") {
    throw new PaperSessionError(
      `cannot mark ready from status ${session.status}`,
      "INVALID_STATE",
    );
  }
  return persistSession(
    root,
    bump(session, { status: "ready", lastError: null }),
  );
}

export function markPaperSessionReady(
  id: string,
  options?: PaperSessionStoreOptions,
): PaperSession {
  return withPaperSessionStoreWriteLock(options, () => markPaperSessionReadyUnlocked(id, options));
}

/**
 * Approve and activate a prepared session (ready|pending_approval → active).
 * Does not start the bot executor — paperSessionService owns that boundary.
 */
function activatePaperSessionUnlocked(
  id: string,
  options?: PaperSessionStoreOptions,
): PaperSession {
  const root = resolveRoot(options);
  const session = readSessionRaw(root, id);
  if (!session) {
    throw new PaperSessionError(`session not found: ${id}`, "NOT_FOUND");
  }
  if (session.status === "active") {
    throw new PaperSessionError(
      "session already active",
      "DUPLICATE_START",
    );
  }
  if (session.status !== "ready" && session.status !== "pending_approval") {
    throw new PaperSessionError(
      `cannot activate from status ${session.status}`,
      "INVALID_STATE",
    );
  }
  assertPaperStrategyExecutionSupported(session.strategyId, session);
  const currentStrategy = getStrategyById(session.strategyId);
  if (!currentStrategy?.strategyHash || currentStrategy.strategyHash !== session.strategyHash) {
    throw new PaperSessionError(
      "전략 정의가 승인 후 변경되어 Paper 실행을 시작하지 않았습니다. 최신 전략으로 다시 검토해 주세요.",
      "STRATEGY_CHANGED_AFTER_APPROVAL",
    );
  }
  // Ensure no other current session remains.
  stopCurrentNonTerminal(options, session.id);
  setPaperActiveStrategy(session.strategyId);
  const now = nowIso();
  const strategy = getStrategyById(session.strategyId) as StoredStrategyV1 | null;
  const snapshotted = snapshotPaperEventSequenceCostIfMissing({
    session,
    strategy,
  });
  return persistSession(
    root,
    bump(snapshotted, {
      status: "active",
      startedAt: session.startedAt ?? now,
      heartbeatAt: now,
      lastError: null,
      stopReason: null,
    }),
  );
}

export function activatePaperSession(
  id: string,
  options?: PaperSessionStoreOptions,
): PaperSession {
  return withPaperSessionStoreWriteLock(options, () => activatePaperSessionUnlocked(id, options));
}

/**
 * @deprecated Prefer preparePaperSession + activatePaperSession via paperSessionService.
 * Legacy atomic create → active (no executor). Kept for store tests and migration.
 */
function createPaperSessionUnlocked(
  input: {
    strategyId: string;
    virtualBalance?: number;
    backtestResultId?: string | null;
    linkedJobId?: string | null;
    symbol?: string | null;
  },
  options?: PaperSessionStoreOptions,
): PaperSession {
  const prepared = preparePaperSession(
    {
      strategyId: input.strategyId,
      virtualBalance: input.virtualBalance,
      backtestResultId: input.backtestResultId,
      linkedJobId: input.linkedJobId,
      symbol: input.symbol,
      requireApproval: false,
    },
    options,
  );
  return activatePaperSession(prepared.id, options);
}

export function createPaperSession(
  input: {
    strategyId: string;
    virtualBalance?: number;
    backtestResultId?: string | null;
    linkedJobId?: string | null;
    symbol?: string | null;
  },
  options?: PaperSessionStoreOptions,
): PaperSession {
  return withPaperSessionStoreWriteLock(options, () => createPaperSessionUnlocked(input, options));
}

/** Current commercial session: pending_approval|ready|active|paused. */
export function getCurrentPaperSession(
  options?: PaperSessionStoreOptions,
): PaperSession | null {
  const root = resolveRoot(options);
  const index = loadIndex(root);
  for (const row of index.sessions) {
    if (!CURRENT.has(row.status as PaperSessionStatus)) continue;
    try {
      const session = readSessionRaw(root, row.id);
      if (session && CURRENT.has(session.status)) return session;
    } catch (err) {
      if (err instanceof PaperSessionError && err.code === "CORRUPT_SESSION") {
        continue;
      }
      throw err;
    }
  }
  return null;
}

/**
 * Execution-eligible session only (status === active).
 * Paused/ready/pending never execute.
 */
export function getExecutablePaperSession(
  options?: PaperSessionStoreOptions,
): PaperSession | null {
  const current = getCurrentPaperSession(options);
  return current?.status === "active" ? current : null;
}

/**
 * Commercial "active slot": active or paused (authoritative after restart).
 * @deprecated Name kept for callers; prefer getCurrentPaperSession / getExecutablePaperSession.
 */
export function getActivePaperSession(
  options?: PaperSessionStoreOptions,
): PaperSession | null {
  const current = getCurrentPaperSession(options);
  if (!current) return null;
  if (current.status === "active" || current.status === "paused") return current;
  // Include ready/pending for UI consumers that previously used "active=1"
  // to mean "current session" — they should migrate to getCurrentPaperSession.
  return current;
}

export function listPaperSessions(
  options?: PaperSessionStoreOptions,
): PaperSession[] {
  const root = resolveRoot(options);
  const index = loadIndex(root);
  const out: PaperSession[] = [];
  for (const row of index.sessions) {
    try {
      const session = readSessionRaw(root, row.id);
      if (session) out.push(session);
    } catch (err) {
      if (err instanceof PaperSessionError && err.code === "CORRUPT_SESSION") {
        continue;
      }
      throw err;
    }
  }
  return out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

/** Read every canonical persisted session file, including records temporarily
 * omitted from the UI index. Used only for exact idempotency reconciliation. */
export function listPersistedPaperSessions(
  options?: PaperSessionStoreOptions,
): PaperSession[] {
  return withPaperSessionStoreWriteLock(options, () => {
    const root = resolveRoot(options);
    let names: string[];
    try {
      names = fs.readdirSync(root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }

    const sessions: PaperSession[] = [];
    for (const name of names) {
      const match = /^(paper_[a-zA-Z0-9_-]+)\.json$/.exec(name);
      if (!match) continue;
      const id = match[1]!;
      const session = readSessionRaw(root, id);
      if (!session) continue;
      if (session.id !== id || session.sessionId !== id || session.mode !== "paper" || session.exchangeCalled !== false) {
        throw new PaperSessionError(
          "Paper 세션 파일과 저장된 식별자가 일치하지 않아 복구를 차단했습니다.",
          "CORRUPT_SESSION",
        );
      }
      sessions.push(session);
    }
    return sessions.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  });
}

export function getPaperSession(
  id: string,
  options?: PaperSessionStoreOptions,
): PaperSession | null {
  const root = resolveRoot(options);
  try {
    return readSessionRaw(root, id);
  } catch (err) {
    if (err instanceof PaperSessionError && ["CORRUPT_SESSION", "UNSUPPORTED_SESSION_SCHEMA"].includes(err.code)) {
      throw err;
    }
    return null;
  }
}

/** Read-only authoritative index owner lookup. Never modifies disk. */
export function getPaperSessionIndexOwner(
  id: string,
  options?: PaperSessionStoreOptions,
): string | null {
  try {
    const index = loadIndex(resolveRoot(options));
    const row = index.sessions.find((candidate) => candidate.id === id);
    const owner = typeof row?.ownerUserId === "string" ? row.ownerUserId.trim() : "";
    return owner || null;
  } catch {
    return null;
  }
}

/** Read-only map of session id -> explicit index ownerUserId. Never modifies disk. */
export function listPaperSessionIndexOwners(
  options?: PaperSessionStoreOptions,
): Map<string, string | null> {
  const out = new Map<string, string | null>();
  try {
    const index = loadIndex(resolveRoot(options));
    for (const row of index.sessions) {
      const owner = typeof row.ownerUserId === "string" ? row.ownerUserId.trim() : "";
      out.set(row.id, owner || null);
    }
  } catch {
    return out;
  }
  return out;
}

function pausePaperSessionUnlocked(
  id: string,
  options?: PaperSessionStoreOptions,
): PaperSession {
  const root = resolveRoot(options);
  const session = readSessionRaw(root, id);
  if (!session) {
    throw new PaperSessionError(`session not found: ${id}`, "NOT_FOUND");
  }
  if (TERMINAL.has(session.status)) {
    throw new PaperSessionError(
      "terminal session cannot be paused",
      "INVALID_STATE",
    );
  }
  if (session.status === "paused") {
    throw new PaperSessionError("session already paused", "DUPLICATE_PAUSE");
  }
  if (session.status !== "active") {
    throw new PaperSessionError(
      `cannot pause from status ${session.status}`,
      "INVALID_STATE",
    );
  }
  const now = nowIso();
  return persistSession(
    root,
    bump(session, { status: "paused", pausedAt: now }),
  );
}

export function pausePaperSession(
  id: string,
  options?: PaperSessionStoreOptions,
): PaperSession {
  return withPaperSessionStoreWriteLock(options, () => pausePaperSessionUnlocked(id, options));
}

/**
 * Risk / emergency halt: session is no longer executable.
 * Explicit operator resume is required. Does not start or resume the executor.
 */
function haltPaperSessionForRiskUnlocked(
  id: string,
  lastError: string,
  options?: PaperSessionStoreOptions,
): PaperSession {
  const root = resolveRoot(options);
  const session = readSessionRaw(root, id);
  if (!session) {
    throw new PaperSessionError(`session not found: ${id}`, "NOT_FOUND");
  }
  if (session.status === "risk_halted") {
    return persistSession(
      root,
      bump(session, {
        lastError: lastError || session.lastError,
        stopReason: session.stopReason ?? "risk_halt",
      }),
    );
  }
  if (TERMINAL.has(session.status)) {
    throw new PaperSessionError(
      "terminal session cannot be risk-halted",
      "INVALID_STATE",
    );
  }
  if (session.status !== "active") {
    throw new PaperSessionError(
      `cannot risk-halt from status ${session.status}`,
      "INVALID_STATE",
    );
  }
  return persistSession(
    root,
    bump(session, {
      status: "risk_halted",
      lastError,
      stopReason: "risk_halt",
    }),
  );
}

export function haltPaperSessionForRisk(
  id: string,
  lastError: string,
  options?: PaperSessionStoreOptions,
): PaperSession {
  return withPaperSessionStoreWriteLock(options, () => haltPaperSessionForRiskUnlocked(id, lastError, options));
}

function resumePaperSessionUnlocked(
  id: string,
  options?: PaperSessionStoreOptions,
): PaperSession {
  const root = resolveRoot(options);
  const session = readSessionRaw(root, id);
  if (!session) {
    throw new PaperSessionError(`session not found: ${id}`, "NOT_FOUND");
  }
  assertPaperStrategyExecutionSupported(session.strategyId, session);
  if (TERMINAL.has(session.status)) {
    throw new PaperSessionError(
      "terminal session cannot be resumed",
      "INVALID_STATE",
    );
  }
  if (session.status === "active") {
    throw new PaperSessionError("session already active", "DUPLICATE_START");
  }
  if (session.status !== "paused" && session.status !== "risk_halted") {
    throw new PaperSessionError(
      `cannot resume from status ${session.status}`,
      "INVALID_STATE",
    );
  }
  setPaperActiveStrategy(session.strategyId);
  const now = nowIso();
  const strategy = getStrategyById(session.strategyId) as StoredStrategyV1 | null;
  const snapshotted = snapshotPaperEventSequenceCostIfMissing({
    session,
    strategy,
  });
  return persistSession(
    root,
    bump(snapshotted, {
      status: "active",
      resumedAt: now,
      heartbeatAt: now,
      lastError: null,
      stopReason: null,
    }),
  );
}

export function resumePaperSession(
  id: string,
  options?: PaperSessionStoreOptions,
): PaperSession {
  return withPaperSessionStoreWriteLock(options, () => resumePaperSessionUnlocked(id, options));
}

function stopPaperSessionUnlocked(
  id: string,
  options?: PaperSessionStoreOptions,
  stopReason?: string | null,
): PaperSession {
  const root = resolveRoot(options);
  const session = readSessionRaw(root, id);
  if (!session) {
    throw new PaperSessionError(`session not found: ${id}`, "NOT_FOUND");
  }
  if (session.status === "stopped") return session;
  if (session.status === "failed") {
    throw new PaperSessionError(
      "failed session cannot transition to stopped",
      "INVALID_STATE",
    );
  }
  const now = nowIso();
  return persistSession(
    root,
    bump(session, {
      status: "stopped",
      stoppedAt: now,
      stopReason: stopReason ?? session.stopReason ?? "user_stop",
    }),
  );
}

export function stopPaperSession(
  id: string,
  options?: PaperSessionStoreOptions,
  stopReason?: string | null,
): PaperSession {
  return withPaperSessionStoreWriteLock(options, () => stopPaperSessionUnlocked(id, options, stopReason));
}

function failPaperSessionUnlocked(
  id: string,
  lastError: string,
  options?: PaperSessionStoreOptions,
): PaperSession {
  const root = resolveRoot(options);
  const session = readSessionRaw(root, id);
  if (!session) {
    throw new PaperSessionError(`session not found: ${id}`, "NOT_FOUND");
  }
  if (TERMINAL.has(session.status)) {
    throw new PaperSessionError(
      "terminal session cannot fail again",
      "INVALID_STATE",
    );
  }
  const now = nowIso();
  return persistSession(
    root,
    bump(session, {
      status: "failed",
      stoppedAt: now,
      lastError,
      stopReason: "failed",
    }),
  );
}

export function failPaperSession(
  id: string,
  lastError: string,
  options?: PaperSessionStoreOptions,
): PaperSession {
  return withPaperSessionStoreWriteLock(options, () => failPaperSessionUnlocked(id, lastError, options));
}

/**
 * Mark an executor-start failure only if the exact activated session state is
 * still current. A later operator transition (for example, pause) wins.
 */
export function failPaperSessionIfCurrentActiveVersion(
  id: string,
  lastError: string,
  expectedVersion: number,
  options?: PaperSessionStoreOptions,
): PaperSession | null {
  return withPaperSessionStoreWriteLock(options, () => {
    const session = readSessionRaw(resolveRoot(options), id);
    if (!session || session.status !== "active" || session.version !== expectedVersion) {
      return null;
    }
    return failPaperSessionUnlocked(id, lastError, options);
  });
}

function applyActivePaperSessionRealizedPnlUnlocked(
  deltaUsdt: number,
  options?: PaperSessionStoreOptions,
): PaperSession | null {
  if (!Number.isFinite(deltaUsdt)) return null;
  const session = getExecutablePaperSession(options) ?? getActivePaperSession(options);
  if (!session || session.status !== "active") return null;
  const root = resolveRoot(options);
  const realizedPnl = Number((session.realizedPnl + deltaUsdt).toFixed(8));
  const drawdown = updateRealizedDrawdown(session, realizedPnl, nowIso());
  return persistSession(
    root,
    bump(session, {
      realizedPnl,
      tradeCount: (session.tradeCount ?? 0) + 1,
      ...drawdown,
    }),
  );
}

export function applyActivePaperSessionRealizedPnl(
  deltaUsdt: number,
  options?: PaperSessionStoreOptions,
): PaperSession | null {
  return withPaperSessionStoreWriteLock(options, () => applyActivePaperSessionRealizedPnlUnlocked(deltaUsdt, options));
}

function updateRealizedDrawdown(
  session: PaperSession,
  realizedPnl: number,
  observedAt: string,
): Pick<
  PaperSession,
  | "realizedPeakEquity"
  | "realizedMaxDrawdownPct"
  | "realizedDrawdownTrackingStartedAt"
> {
  const currentEquity = session.virtualBalance + session.realizedPnl;
  const nextEquity = session.virtualBalance + realizedPnl;
  const priorPeak = session.realizedPeakEquity ?? currentEquity;
  const peak = Math.max(priorPeak, nextEquity);
  const observedDrawdownPct =
    peak > 0 ? Math.max(0, ((peak - nextEquity) / peak) * 100) : null;
  const priorMaximum = session.realizedMaxDrawdownPct;
  return {
    realizedPeakEquity: peak > 0 ? Number(peak.toFixed(8)) : null,
    realizedMaxDrawdownPct:
      observedDrawdownPct == null
        ? priorMaximum
        : Number(
            Math.max(priorMaximum ?? 0, observedDrawdownPct).toFixed(4),
          ),
    realizedDrawdownTrackingStartedAt:
      session.realizedDrawdownTrackingStartedAt ?? observedAt,
  };
}

const MAX_ACCOUNTED_CLOSE_IDS = 500;
const MAX_PAPER_EVALUATION_CURSORS = 256;

export interface PaperSessionEvaluationRecordResult {
  session: PaperSession | null;
  /** True only for the caller that atomically advanced the finalized-candle cursor. */
  recorded: boolean;
}

/** Persist one finalized-candle Paper strategy evaluation and report ownership of the write. */
export function tryRecordPaperSessionSignalEvaluation(input: {
  paperSessionId: string;
  strategyId: string;
  strategyHash: string;
  symbol: string;
  timeframe: string;
  candleOpenTime: number;
  passed: boolean;
  marketDataSource: "binance";
  options?: PaperSessionStoreOptions;
}): PaperSessionEvaluationRecordResult {
  const sessionId = input.paperSessionId.trim();
  const symbol = input.symbol.trim().toUpperCase();
  const timeframe = input.timeframe.trim();
  if (
    !sessionId || !input.strategyId.trim() || !input.strategyHash.trim() ||
    !symbol || !timeframe || input.marketDataSource !== "binance" ||
    !Number.isSafeInteger(input.candleOpenTime) ||
    input.candleOpenTime < 0 || typeof input.passed !== "boolean"
  ) {
    throw new PaperSessionError("invalid finalized Paper evaluation evidence", "PAPER_EVALUATION_INVALID");
  }
  return withPaperSessionStoreWriteLock(input.options, () => {
    const root = resolveRoot(input.options);
    const session = readSessionRaw(root, sessionId);
    if (
      !session || session.status !== "active" || session.mode !== "paper" ||
      session.strategyId !== input.strategyId || session.strategyHash !== input.strategyHash
    ) return { session: null, recorded: false };

    const cursorKey = JSON.stringify([
      session.strategyId,
      session.strategyHash,
      symbol,
      timeframe,
    ]);
    const cursors = session.evaluationCursors ?? [];
    const current = cursors.find((cursor) => cursor.key === cursorKey);
    if (current && input.candleOpenTime <= current.candleOpenTime) {
      return { session, recorded: false };
    }
    if (!current && cursors.length >= MAX_PAPER_EVALUATION_CURSORS) {
      throw new PaperSessionError(
        "Paper evaluation cursor capacity reached; evidence was not silently evicted.",
        "PAPER_EVALUATION_CAPACITY",
      );
    }

    const now = nowIso();
    const hasEvaluationCoverage = Boolean(session.evaluationTrackingStartedAt);
    const nextCursors = current
      ? cursors.map((cursor) => cursor.key === cursorKey
        ? {
            ...cursor,
            candleOpenTime: input.candleOpenTime,
            passed: input.passed,
            marketDataSource: input.marketDataSource,
          }
        : cursor)
      : [...cursors, {
          key: cursorKey,
          candleOpenTime: input.candleOpenTime,
          passed: input.passed,
          marketDataSource: input.marketDataSource,
        }];
    const persisted = persistSession(root, bump(session, {
      signalCount:
        (hasEvaluationCoverage ? session.signalCount ?? 0 : 0) +
        (input.passed ? 1 : 0),
      evaluationCount:
        (hasEvaluationCoverage ? session.evaluationCount ?? 0 : 0) + 1,
      rejectedEvaluationCount:
        (hasEvaluationCoverage ? session.rejectedEvaluationCount ?? 0 : 0) +
        (input.passed ? 0 : 1),
      evaluationTrackingStartedAt: session.evaluationTrackingStartedAt ?? now,
      evaluationCursors: nextCursors,
    }));
    return { session: persisted, recorded: true };
  });
}

/** Backward-compatible projection for readers that only need the resulting session. */
export function recordPaperSessionSignalEvaluation(input: {
  paperSessionId: string;
  strategyId: string;
  strategyHash: string;
  symbol: string;
  timeframe: string;
  candleOpenTime: number;
  passed: boolean;
  marketDataSource: "binance";
  options?: PaperSessionStoreOptions;
}): PaperSession | null {
  return tryRecordPaperSessionSignalEvaluation(input).session;
}

/**
 * Apply one SAFE Paper close to the owning session.
 * Fail closed when ownership cannot be proven or the session is not active.
 * Dedupes by closeId so the same unified result cannot increment twice.
 */
function applySafePaperSessionCloseAccountingUnlocked(input: {
  paperSessionId: string | null | undefined;
  paperStrategyId?: string | null;
  closeId: string;
  realizedNetUsdt: number;
  options?: PaperSessionStoreOptions;
}): PaperSession | null {
  const sessionId = input.paperSessionId?.trim();
  const closeId = input.closeId?.trim();
  if (!sessionId || !closeId || !Number.isFinite(input.realizedNetUsdt)) {
    return null;
  }
  const root = resolveRoot(input.options);
  const session = readSessionRaw(root, sessionId);
  if (!session) return null;
  if (session.status !== "active") return null;
  if (session.mode !== "paper") return null;
  if (
    input.paperStrategyId &&
    input.paperStrategyId.trim() &&
    session.strategyId !== input.paperStrategyId.trim()
  ) {
    return null;
  }
  const seen = session.accountedCloseIds ?? [];
  if (seen.includes(closeId)) return session;
  const accountedCloseIds = [...seen, closeId].slice(-MAX_ACCOUNTED_CLOSE_IDS);
  const realizedPnl = Number(
    (session.realizedPnl + input.realizedNetUsdt).toFixed(8),
  );
  const drawdown = updateRealizedDrawdown(session, realizedPnl, nowIso());
  return persistSession(
    root,
    bump(session, {
      realizedPnl,
      tradeCount: (session.tradeCount ?? 0) + 1,
      accountedCloseIds,
      ...drawdown,
    }),
  );
}

export function applySafePaperSessionCloseAccounting(input: {
  paperSessionId: string | null | undefined;
  paperStrategyId?: string | null;
  closeId: string;
  realizedNetUsdt: number;
  options?: PaperSessionStoreOptions;
}): PaperSession | null {
  return withPaperSessionStoreWriteLock(input.options, () => applySafePaperSessionCloseAccountingUnlocked(input));
}

function touchPaperSessionHeartbeatUnlocked(
  id: string,
  options?: PaperSessionStoreOptions,
): PaperSession | null {
  const root = resolveRoot(options);
  const session = readSessionRaw(root, id);
  if (!session || session.status !== "active") return session;
  return persistSession(
    root,
    bump(session, { heartbeatAt: nowIso() }),
  );
}

export function touchPaperSessionHeartbeat(
  id: string,
  options?: PaperSessionStoreOptions,
): PaperSession | null {
  return withPaperSessionStoreWriteLock(options, () => touchPaperSessionHeartbeatUnlocked(id, options));
}

export function assertSessionStrategyMatch(
  session: PaperSession,
  strategyId: string,
): void {
  if (session.strategyId !== strategyId.trim()) {
    throw new PaperSessionError(
      "strategyId does not match session identity",
      "WRONG_STRATEGY",
    );
  }
}

export function assertSessionIdMatch(
  session: PaperSession,
  sessionId: string,
): void {
  if (session.id !== sessionId && session.sessionId !== sessionId) {
    throw new PaperSessionError(
      "sessionId does not match",
      "WRONG_SESSION",
    );
  }
}
