import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { SavedBacktestResult } from "./backtestTypes";
import { hasChartEvidence, resolveChartEvidence } from "./chartEvidenceStore";
import {
  COST_ASSUMPTIONS_VERSION,
  hasPersistedCostAssumptions,
  hasPersistedSlippageModelVersion,
} from "./costAssumptions";

import { backtestsRoot } from "../storage/runtimePaths";
import { assertTestStoreIsNotProduction } from "../storage/testStoreGuard";
import { normalizeOwnerUserId } from "../auth/searchResourceAccess";
import {
  recoverAtomicJsonFile,
  writeAtomicJsonFile,
} from "../storage/atomicJsonWrite";

export const IDENTITY_SCHEMA_LEGACY_ORIGINAL = "legacy_original" as const;
export const IDENTITY_SCHEMA_P3A52 = "p3a52" as const;
export const IDENTITY_SCHEMA_COST_ASSUMPTIONS_V1 =
  "cost_assumptions_v1" as const;

export type BacktestIdentitySchema =
  | typeof IDENTITY_SCHEMA_LEGACY_ORIGINAL
  | typeof IDENTITY_SCHEMA_P3A52
  | typeof IDENTITY_SCHEMA_COST_ASSUMPTIONS_V1;

type IdentitySource = Omit<SavedBacktestResult, "id" | "createdAt">;

function identitySymbol(result: IdentitySource): string {
  return String(
    result.report.symbol ?? result.config.symbols?.[0] ?? "",
  ).toUpperCase();
}

function identityBaseFields(result: IdentitySource) {
  return {
    strategyId: result.report.strategyId,
    paramsHash: result.report.strategyHash,
    symbol: identitySymbol(result),
    timeframe: result.report.timeframe,
    fromDate: result.report.fromDate,
    toDate: result.report.toDate,
    fromOpenTime: result.config.fromOpenTime ?? null,
    toOpenTime: result.config.toOpenTime ?? null,
    feeRate: result.config.feeRate,
    slippageRate: result.config.slippageRate,
    fundingRate: result.config.fundingRate,
    costGuardK: result.config.costGuardK,
    engineVersion: result.engineVersion ?? "rextora-backtest-1",
    dataVersion: result.dataVersion ?? result.report.dataSource ?? null,
  };
}

function identityOutcomeFields(result: IdentitySource) {
  return {
    totalReturn: result.report.totalReturn,
    mdd: result.report.mdd,
    tradeCount: result.report.tradeCount,
    endingBalance: result.report.endingBalance,
  };
}

export function resolveBacktestIdentitySchema(
  result: IdentitySource,
): BacktestIdentitySchema {
  const assumptions = result.report.costAssumptions;
  if (
    hasPersistedCostAssumptions(result.report) &&
    assumptions?.version === COST_ASSUMPTIONS_VERSION
  ) {
    return IDENTITY_SCHEMA_COST_ASSUMPTIONS_V1;
  }
  if (
    !hasPersistedCostAssumptions(result.report) &&
    !hasPersistedSlippageModelVersion(result.report)
  ) {
    return IDENTITY_SCHEMA_LEGACY_ORIGINAL;
  }
  if (
    !hasPersistedCostAssumptions(result.report) &&
    hasPersistedSlippageModelVersion(result.report)
  ) {
    return IDENTITY_SCHEMA_P3A52;
  }
  return IDENTITY_SCHEMA_COST_ASSUMPTIONS_V1;
}

export function buildLegacyOriginalBacktestIdentity(result: IdentitySource) {
  return {
    ...identityBaseFields(result),
    ...identityOutcomeFields(result),
  };
}

export function buildP3A52BacktestIdentity(result: IdentitySource) {
  return {
    ...identityBaseFields(result),
    slippageModelVersion: result.report.slippageModelVersion,
    ...identityOutcomeFields(result),
  };
}

export function buildCostAssumptionsV1BacktestIdentity(result: IdentitySource) {
  const assumptions = result.report.costAssumptions;
  const stress = (result.report.costStress ?? []).map((row) => ({
    multiplier: row.multiplier,
    feeRate: row.feeRate ?? null,
    slippageRate: row.slippageRate ?? null,
    slippageModelVersion: row.slippageModelVersion ?? null,
    fundingEnabled: row.fundingEnabled ?? null,
    fundingConfiguredRate: row.fundingConfiguredRate ?? null,
    fundingEffectiveRate: row.fundingEffectiveRate ?? null,
    spreadEnabled: row.spreadEnabled ?? null,
    spreadRate: row.spreadRate ?? null,
    costGuardK: row.costGuardK ?? null,
  }));
  return {
    ...identityBaseFields(result),
    ...identityOutcomeFields(result),
    costAssumptions: assumptions
      ? {
          version: assumptions.version,
          fee: {
            configuredRate: assumptions.fee.configuredRate,
            effectiveRate: assumptions.fee.effectiveRate,
            model: assumptions.fee.model,
            unit: assumptions.fee.unit,
            legCount: assumptions.fee.legCount,
          },
          slippage: {
            configuredRate: assumptions.slippage.configuredRate,
            effectiveRate: assumptions.slippage.effectiveRate,
            modelVersion: assumptions.slippage.modelVersion,
            unit: assumptions.slippage.unit,
            legCount: assumptions.slippage.legCount,
          },
          funding: {
            enabled: assumptions.funding.enabled,
            configuredRate: assumptions.funding.configuredRate,
            effectiveRate: assumptions.funding.effectiveRate,
            model: assumptions.funding.model,
            unit: assumptions.funding.unit,
          },
          spread: {
            enabled: assumptions.spread.enabled,
            configuredRate: assumptions.spread.configuredRate,
            effectiveRate: assumptions.spread.effectiveRate,
            model: assumptions.spread.model,
            unit: assumptions.spread.unit,
          },
          costGuard: {
            enabled: assumptions.costGuard.enabled,
            k: assumptions.costGuard.k,
            slippageEstimateModel: assumptions.costGuard.slippageEstimateModel,
          },
        }
      : null,
    primaryCostAssumptions: result.report.primaryCostAssumptions ?? null,
    costStressAssumptions: stress,
    costStressMultipliers: result.config.costStressMultipliers ?? [],
  };
}

const DIR = () => backtestsRoot();

type BacktestStoreLockOwner = { pid?: unknown; token?: unknown };
const STORE_LOCK_TIMEOUT_MS = 15_000;
const STORE_LOCK_OWNER_GRACE_MS = 250;
const STORE_LOCK_POLL_MS = 20;
const STORE_LOCK_SLEEP = new Int32Array(new SharedArrayBuffer(4));
const storeWriteLockDepth = new Map<string, number>();

function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Serialize Backtest index read-modify-write transactions across processes. */
function withBacktestStoreWriteLock<T>(work: () => T): T {
  const root = path.resolve(DIR());
  const depth = storeWriteLockDepth.get(root) ?? 0;
  if (depth > 0) {
    storeWriteLockDepth.set(root, depth + 1);
    try {
      return work();
    } finally {
      storeWriteLockDepth.set(root, depth);
    }
  }

  const lockPath = path.join(root, ".backtest-store.lock");
  const ownerPath = path.join(lockPath, "owner.json");
  const recoveryPath = `${lockPath}.recovery`;
  assertTestStoreIsNotProduction(lockPath);
  const token = crypto.randomBytes(16).toString("hex");
  const deadline = Date.now() + STORE_LOCK_TIMEOUT_MS;
  let acquired = false;

  while (!acquired) {
    try {
      fs.mkdirSync(lockPath);
      acquired = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;

      let owner: BacktestStoreLockOwner | null = null;
      try {
        owner = JSON.parse(fs.readFileSync(ownerPath, "utf8")) as BacktestStoreLockOwner;
      } catch {
        // Another process may have created the lock directory but not its owner record yet.
      }
      let lockAgeMs = 0;
      try {
        lockAgeMs = Date.now() - fs.statSync(lockPath).mtimeMs;
      } catch {
        continue;
      }
      const ownerPid = typeof owner?.pid === "number" ? owner.pid : null;
      const ownerIsDead = ownerPid !== null && !isProcessAlive(ownerPid);
      const ownerRecordMissingLongEnough = ownerPid === null && lockAgeMs > STORE_LOCK_OWNER_GRACE_MS;
      if (ownerIsDead || ownerRecordMissingLongEnough) {
        let recoveryFd: number | null = null;
        let ownsRecoveryMarker = false;
        try {
          recoveryFd = fs.openSync(recoveryPath, "wx", 0o600);
          ownsRecoveryMarker = true;
          fs.writeSync(recoveryFd, JSON.stringify({ pid: process.pid, token }));
          fs.fsyncSync(recoveryFd);
          fs.closeSync(recoveryFd);
          recoveryFd = null;

          let latestOwner: BacktestStoreLockOwner | null = null;
          try {
            latestOwner = JSON.parse(fs.readFileSync(ownerPath, "utf8")) as BacktestStoreLockOwner;
          } catch {
            // The missing-owner recovery path is serialized by the recovery marker.
          }
          const unchangedDeadOwner = ownerIsDead && latestOwner?.pid === ownerPid &&
            latestOwner?.token === owner?.token && !isProcessAlive(ownerPid!);
          const stillUninitialized = ownerRecordMissingLongEnough && !latestOwner;
          if (unchangedDeadOwner || stillUninitialized) {
            fs.rmSync(lockPath, { recursive: true, force: true });
          }
        } catch (recoveryError) {
          if ((recoveryError as NodeJS.ErrnoException).code !== "EEXIST") throw recoveryError;
        } finally {
          if (recoveryFd !== null) fs.closeSync(recoveryFd);
          if (ownsRecoveryMarker) {
            try {
              fs.unlinkSync(recoveryPath);
            } catch (unlinkError) {
              if ((unlinkError as NodeJS.ErrnoException).code !== "ENOENT") throw unlinkError;
            }
          }
        }
        continue;
      }

      if (Date.now() >= deadline) throw new Error("BACKTEST_STORE_LOCKED");
      Atomics.wait(STORE_LOCK_SLEEP, 0, 0, STORE_LOCK_POLL_MS);
    }
  }

  let ownerFd: number | null = null;
  try {
    ownerFd = fs.openSync(ownerPath, "wx", 0o600);
    fs.writeSync(ownerFd, JSON.stringify({ pid: process.pid, token, acquiredAt: Date.now() }));
    fs.fsyncSync(ownerFd);
    fs.closeSync(ownerFd);
    ownerFd = null;
    storeWriteLockDepth.set(root, 1);
    try {
      return work();
    } finally {
      storeWriteLockDepth.delete(root);
    }
  } finally {
    if (ownerFd !== null) fs.closeSync(ownerFd);
    let ownerMatches = false;
    try {
      const owner = JSON.parse(fs.readFileSync(ownerPath, "utf8")) as { token?: unknown };
      ownerMatches = owner.token === token;
    } catch {
      // Preserve ambiguous lock state for guarded recovery by the next writer.
    }
    if (ownerMatches) fs.rmSync(lockPath, { recursive: true, force: true });
  }
}

/** Run a related Backtest-store transaction under the same cross-process lock. */
export function withBacktestStoreTransaction<T>(
  work: (rootDir: string) => T,
): T {
  ensure();
  return withBacktestStoreWriteLock(() => work(path.resolve(DIR())));
}

function ensure(): void {
  const dir = DIR();
  if (!fs.existsSync(dir)) {
    assertTestStoreIsNotProduction(dir);
    fs.mkdirSync(dir, { recursive: true });
  }
}

export type IndexRow = {
  id: string;
  strategyId: string;
  createdAt: string;
  totalReturn: number;
  mdd: number;
  resultHash?: string;
  ownerUserId?: string | null;
  agentExecutionRef?: string | null;
};

export function backtestResultHash(
  result: Omit<SavedBacktestResult, "id" | "createdAt">,
): string {
  const schema = resolveBacktestIdentitySchema(result);
  const payload =
    schema === IDENTITY_SCHEMA_COST_ASSUMPTIONS_V1
      ? buildCostAssumptionsV1BacktestIdentity(result)
      : schema === IDENTITY_SCHEMA_P3A52
        ? buildP3A52BacktestIdentity(result)
        : buildLegacyOriginalBacktestIdentity(result);
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
}

function readIndex(options?: { strict?: boolean }): IndexRow[] {
  const indexPath = path.join(DIR(), "index.json");
  if (!fs.existsSync(indexPath)) return [];
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(indexPath, "utf8"));
    if (
      options?.strict &&
      (!Array.isArray(parsed) || parsed.some((row) => !row || typeof row.id !== "string"))
    ) {
      throw new Error("BACKTEST_STORE_INDEX_INVALID");
    }
    return parsed as IndexRow[];
  } catch (error) {
    if (options?.strict) {
      throw error instanceof Error && error.message === "BACKTEST_STORE_INDEX_INVALID"
        ? error
        : new Error("BACKTEST_STORE_INDEX_INVALID");
    }
    return [];
  }
}

function writeIndex(index: IndexRow[]): void {
  const indexPath = path.join(DIR(), "index.json");
  assertTestStoreIsNotProduction(indexPath);
  writeAtomicJsonFile(indexPath, JSON.stringify(index.slice(0, 200), null, 2));
}

function pendingSavesRoot(): string {
  return path.join(DIR(), ".pending-saves");
}

function writePendingSaveMarker(id: string): void {
  const markerPath = path.join(pendingSavesRoot(), `${id}.json`);
  writeAtomicJsonFile(markerPath, JSON.stringify({ version: 1, id }));
}

/** Recover a run whose artifact was atomically saved before its index update. */
function recoverPendingBacktestSaves(): void {
  const pendingRoot = pendingSavesRoot();
  if (!fs.existsSync(pendingRoot)) return;
  const indexPath = path.join(DIR(), "index.json");
  recoverAtomicJsonFile(indexPath);
  let index = readIndex({ strict: true });
  let indexChanged = false;

  for (const name of fs.readdirSync(pendingRoot).filter((entry) => entry.endsWith(".json"))) {
    const markerPath = path.join(pendingRoot, name);
    recoverAtomicJsonFile(markerPath);
    let marker: unknown;
    try {
      marker = JSON.parse(fs.readFileSync(markerPath, "utf8"));
    } catch {
      throw new Error("BACKTEST_STORE_PENDING_MARKER_INVALID");
    }
    const id = (marker as { id?: unknown } | null)?.id;
    if (
      !marker || typeof marker !== "object" ||
      (marker as { version?: unknown }).version !== 1 ||
      typeof id !== "string" || !/^bt_[A-Za-z0-9_-]+$/.test(id) ||
      name !== `${id}.json`
    ) {
      throw new Error("BACKTEST_STORE_PENDING_MARKER_INVALID");
    }

    const recordPath = path.join(DIR(), `${id}.json`);
    if (!fs.existsSync(recordPath)) {
      // The transaction never produced a run artifact, so there is no run to index.
      fs.unlinkSync(markerPath);
      continue;
    }

    let saved: SavedBacktestResult;
    try {
      saved = JSON.parse(fs.readFileSync(recordPath, "utf8")) as SavedBacktestResult;
    } catch {
      throw new Error("BACKTEST_STORE_PENDING_RECORD_INVALID");
    }
    if (
      saved.id !== id || !saved.report ||
      typeof saved.report.strategyId !== "string" ||
      !Number.isFinite(saved.report.totalReturn) || !Number.isFinite(saved.report.mdd) ||
      typeof saved.createdAt !== "string"
    ) {
      throw new Error("BACKTEST_STORE_PENDING_RECORD_INVALID");
    }

    if (!index.some((row) => row.id === id)) {
      index.unshift({
        id,
        strategyId: saved.report.strategyId,
        createdAt: saved.createdAt,
        totalReturn: saved.report.totalReturn,
        mdd: saved.report.mdd,
        resultHash: saved.resultHash,
        ownerUserId: saved.ownerUserId ?? null,
        agentExecutionRef: saved.agentExecutionRef ?? null,
      });
      indexChanged = true;
    }
    // Keep the durable marker until the index is committed below.
  }

  if (indexChanged) writeIndex(index);
  for (const name of fs.readdirSync(pendingRoot).filter((entry) => entry.endsWith(".json"))) {
    const markerPath = path.join(pendingRoot, name);
    let marker: { id?: unknown } | null = null;
    try {
      marker = JSON.parse(fs.readFileSync(markerPath, "utf8")) as { id?: unknown };
    } catch {
      throw new Error("BACKTEST_STORE_PENDING_MARKER_INVALID");
    }
    if (typeof marker?.id === "string" && index.some((row) => row.id === marker!.id)) {
      fs.unlinkSync(markerPath);
    }
  }
}

function pendingDeletesRoot(): string {
  return path.join(DIR(), ".pending-deletes");
}

function writePendingDeleteMarker(id: string): void {
  const markerPath = path.join(pendingDeletesRoot(), `${id}.json`);
  writeAtomicJsonFile(markerPath, JSON.stringify({ version: 1, id }));
}

function removeBacktestRunRecord(id: string): void {
  const resultPath = path.join(DIR(), `${id}.json`);
  if (fs.existsSync(resultPath)) fs.unlinkSync(resultPath);
}

function removeChartEvidenceIfUnreferenced(id: string, remaining: IndexRow[]): void {
  const referenced = remaining.some((row) => {
    const recordPath = path.join(DIR(), `${row.id}.json`);
    try {
      const record = JSON.parse(fs.readFileSync(recordPath, "utf8")) as SavedBacktestResult;
      return record.chartEvidenceRef === id;
    } catch {
      return false;
    }
  });
  if (referenced) return;
  const chartPath = path.join(DIR(), `${id}.chart.json`);
  if (fs.existsSync(chartPath)) {
    try {
      fs.unlinkSync(chartPath);
    } catch {
      // The run and index are authoritative; an unreferenced chart is non-fatal cleanup.
    }
  }
}

/** Finish durable delete intents before exposing a potentially stale index. */
function recoverPendingBacktestDeletes(): void {
  const pendingRoot = pendingDeletesRoot();
  if (!fs.existsSync(pendingRoot)) return;
  const indexPath = path.join(DIR(), "index.json");
  recoverAtomicJsonFile(indexPath);
  let index = readIndex({ strict: true });
  let indexChanged = false;
  const completedIds: string[] = [];

  for (const name of fs.readdirSync(pendingRoot).filter((entry) => entry.endsWith(".json"))) {
    const markerPath = path.join(pendingRoot, name);
    recoverAtomicJsonFile(markerPath);
    let marker: unknown;
    try {
      marker = JSON.parse(fs.readFileSync(markerPath, "utf8"));
    } catch {
      throw new Error("BACKTEST_STORE_PENDING_DELETE_INVALID");
    }
    const id = (marker as { id?: unknown } | null)?.id;
    if (
      !marker || typeof marker !== "object" ||
      (marker as { version?: unknown }).version !== 1 ||
      typeof id !== "string" || !/^bt_[A-Za-z0-9_-]+$/.test(id) ||
      name !== `${id}.json`
    ) {
      throw new Error("BACKTEST_STORE_PENDING_DELETE_INVALID");
    }

    removeBacktestRunRecord(id);
    completedIds.push(id);
  }

  const remainingIndex = index.filter((row) => !completedIds.includes(row.id));
  indexChanged = remainingIndex.length !== index.length;
  index = remainingIndex;
  if (indexChanged) writeIndex(index);
  for (const id of completedIds) {
    removeChartEvidenceIfUnreferenced(id, index);
    fs.unlinkSync(path.join(pendingRoot, `${id}.json`));
  }
}

function findPriorByResultHash(
  index: IndexRow[],
  resultHash: string,
): SavedBacktestResult | null {
  for (const row of index) {
    if (row.resultHash !== resultHash) continue;
    const full = path.join(DIR(), `${row.id}.json`);
    if (!fs.existsSync(full)) continue;
    try {
      return JSON.parse(fs.readFileSync(full, "utf8")) as SavedBacktestResult;
    } catch {
      continue;
    }
  }
  return null;
}

function findPriorByAgentExecutionRef(input: {
  index: IndexRow[];
  agentExecutionRef: string;
  ownerUserId: string;
  resultHash: string;
}): SavedBacktestResult | null {
  const row = input.index.find((candidate) =>
    candidate.agentExecutionRef === input.agentExecutionRef &&
    normalizeOwnerUserId(candidate.ownerUserId) === input.ownerUserId,
  );
  if (!row) return null;
  const full = path.join(DIR(), `${row.id}.json`);
  if (!fs.existsSync(full)) throw new Error("BACKTEST_EXECUTION_REF_RECORD_MISSING");
  let saved: SavedBacktestResult;
  try {
    saved = JSON.parse(fs.readFileSync(full, "utf8")) as SavedBacktestResult;
  } catch {
    throw new Error("BACKTEST_EXECUTION_REF_RECORD_INVALID");
  }
  if (
    saved.id !== row.id ||
    saved.agentExecutionRef !== input.agentExecutionRef ||
    normalizeOwnerUserId(saved.ownerUserId) !== input.ownerUserId
  ) {
    throw new Error("BACKTEST_EXECUTION_REF_IDENTITY_MISMATCH");
  }
  if (saved.resultHash !== input.resultHash) {
    throw new Error("BACKTEST_EXECUTION_REF_RESULT_CONFLICT");
  }
  return saved;
}

/**
 * Persist a user Backtest execution.
 *
 * Every call creates a unique backtestRunId / id. Identical resultHash may
 * reuse an immutable prior result artifact reference and chart sidecar ref,
 * but never reuses the execution record itself.
 */
export function saveBacktestResult(
  result: Omit<SavedBacktestResult, "id" | "createdAt">,
): SavedBacktestResult {
  ensure();
  return withBacktestStoreWriteLock(() => {
  recoverPendingBacktestSaves();
  recoverPendingBacktestDeletes();
  const resultHash = backtestResultHash(result);
  recoverAtomicJsonFile(path.join(DIR(), "index.json"));
  const index = readIndex({ strict: true });
  const agentExecutionRef = result.agentExecutionRef?.trim() ?? "";
  const ownerUserId = normalizeOwnerUserId(result.ownerUserId);
  if (agentExecutionRef) {
    if (!/^[a-f0-9]{64}$/.test(agentExecutionRef) || !ownerUserId) {
      throw new Error("BACKTEST_EXECUTION_REF_IDENTITY_INVALID");
    }
    const priorExecution = findPriorByAgentExecutionRef({
      index,
      agentExecutionRef,
      ownerUserId,
      resultHash,
    });
    if (priorExecution) return priorExecution;
  }
  const prior = findPriorByResultHash(index, resultHash);

  const now = new Date().toISOString();
  const id = `bt_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;

  const deduplicatedResult = Boolean(prior);
  const reusedResultFromRunId = prior?.id ?? null;
  const resultArtifactId =
    prior?.resultArtifactId ?? prior?.id ?? id;

  let chartEvidenceRef: string | null = null;
  let hasChart = Boolean(result.hasChartEvidence);
  if (prior) {
    const priorRef =
      prior.chartEvidenceRef && hasChartEvidence(prior.chartEvidenceRef)
        ? prior.chartEvidenceRef
        : hasChartEvidence(prior.id)
          ? prior.id
          : null;
    if (priorRef) {
      chartEvidenceRef = priorRef;
      hasChart = true;
    }
  }

  const saved: SavedBacktestResult = {
    ...result,
    id,
    backtestRunId: id,
    createdAt: now,
    strategyId: result.strategyId ?? result.report.strategyId,
    strategyHash:
      result.strategyHash ?? result.report.strategyHash ?? undefined,
    sourceType: result.sourceType ?? "user_backtest_run",
    status: result.status ?? "completed",
    requestedAt: result.requestedAt ?? now,
    startedAt: result.startedAt ?? now,
    completedAt: result.completedAt ?? now,
    engineVersion: result.engineVersion ?? "rextora-backtest-1",
    dataVersion: result.dataVersion ?? result.report.dataSource ?? null,
    errorCode: result.errorCode ?? null,
    errorDetail: result.errorDetail ?? null,
    resultHash,
    deduplicatedResult,
    reusedResultFromRunId,
    resultArtifactId,
    chartEvidenceRef,
    hasChartEvidence: hasChart || Boolean(result.hasChartEvidence),
    chartEvidenceSchemaVersion:
      result.chartEvidenceSchemaVersion ?? (hasChart ? 1 : undefined),
    ownerUserId: normalizeOwnerUserId(result.ownerUserId) ?? null,
  };

  const savedPath = path.join(DIR(), `${saved.id}.json`);
  assertTestStoreIsNotProduction(savedPath);
  writePendingSaveMarker(saved.id);
  writeAtomicJsonFile(savedPath, JSON.stringify(saved, null, 2));
  index.unshift({
    id: saved.id,
    strategyId: saved.report.strategyId,
    createdAt: saved.createdAt,
    totalReturn: saved.report.totalReturn,
    mdd: saved.report.mdd,
    resultHash,
    ownerUserId: saved.ownerUserId ?? null,
    agentExecutionRef: saved.agentExecutionRef ?? null,
  });
  writeIndex(index);
  fs.unlinkSync(path.join(pendingSavesRoot(), `${saved.id}.json`));
  return saved;
  });
}

/** List saved executions newest-first. Does not collapse by resultHash. */
export function listSavedBacktests(
  limit = 50,
  options?: { strict?: boolean },
): SavedBacktestResult[] {
  ensure();
  const read = () => {
  recoverPendingBacktestSaves();
  recoverPendingBacktestDeletes();
  const index = readIndex(options);
  const out: SavedBacktestResult[] = [];
  for (const row of index.slice(0, limit * 2)) {
    const full = path.join(DIR(), `${row.id}.json`);
    if (!fs.existsSync(full)) {
      if (options?.strict) throw new Error("BACKTEST_STORE_RECORD_MISSING");
      continue;
    }
    try {
      out.push(JSON.parse(fs.readFileSync(full, "utf8")) as SavedBacktestResult);
    } catch (error) {
      if (options?.strict) {
        throw new Error("BACKTEST_STORE_RECORD_INVALID", { cause: error });
      }
      continue;
    }
    if (out.length >= limit) break;
  }
  return out;
  };
  return withBacktestStoreWriteLock(() => {
    recoverAtomicJsonFile(path.join(DIR(), "index.json"));
    return read();
  });
}

export function getSavedBacktest(
  id: string,
  options?: { rootDir?: string },
): SavedBacktestResult | null {
  if (typeof id !== "string" || !/^bt_[A-Za-z0-9_-]+$/.test(id)) return null;
  const dir = options?.rootDir ? path.resolve(options.rootDir) : DIR();
  const full = path.join(dir, `${id}.json`);
  if (!fs.existsSync(full)) return null;
  return JSON.parse(fs.readFileSync(full, "utf8")) as SavedBacktestResult;
}

/**
 * Resolve only a completed owner-bound Agent Backtest saved under the exact
 * opaque execution reference. This read never starts or retries a run.
 */
export function findCompletedBacktestByAgentExecutionRef(input: {
  agentExecutionRef: string;
  ownerUserId: string;
}): SavedBacktestResult | null {
  const ref = input.agentExecutionRef.trim();
  const ownerUserId = normalizeOwnerUserId(input.ownerUserId);
  if (!/^[a-f0-9]{64}$/.test(ref) || !ownerUserId) return null;
  ensure();
  return withBacktestStoreWriteLock(() => {
    recoverPendingBacktestSaves();
    recoverPendingBacktestDeletes();
    recoverAtomicJsonFile(path.join(DIR(), "index.json"));
    const row = readIndex({ strict: true }).find((candidate) =>
      candidate.agentExecutionRef === ref && candidate.ownerUserId === ownerUserId,
    );
    if (!row) return null;
    const full = path.join(DIR(), `${row.id}.json`);
    if (!fs.existsSync(full)) return null;
    let saved: SavedBacktestResult;
    try {
      saved = JSON.parse(fs.readFileSync(full, "utf8")) as SavedBacktestResult;
    } catch {
      throw new Error("BACKTEST_STORE_RECORD_INVALID");
    }
    if (
      saved.id !== row.id || saved.agentExecutionRef !== ref ||
      normalizeOwnerUserId(saved.ownerUserId) !== ownerUserId ||
      saved.status !== "completed" || saved.backtestRunId !== saved.id ||
      typeof saved.report?.strategyId !== "string"
    ) return null;
    const chartRef = saved.chartEvidenceRef ?? saved.id;
    const chartEvidence = saved.hasChartEvidence
      ? resolveChartEvidence({ runId: saved.id, chartEvidenceRef: chartRef })
      : null;
    if (!chartEvidence || chartEvidence.candles.length === 0) return null;
    return saved;
  });
}

/**
 * Delete a saved Backtest Run artifact.
 * Does not touch strategies, Paper, Live, or SAFE. Chart sidecar removed when unreferenced.
 */
export function deleteSavedBacktest(id: string): {
  ok: boolean;
  reason?: string;
} {
  ensure();
  if (!id || id.includes("..") || id.includes("/") || id.includes("\\")) {
    return { ok: false, reason: "invalid_id" };
  }
  return withBacktestStoreWriteLock(() => {
  recoverPendingBacktestSaves();
  recoverPendingBacktestDeletes();
  const full = path.join(DIR(), `${id}.json`);
  assertTestStoreIsNotProduction(full);
  if (!fs.existsSync(full)) return { ok: false, reason: "not_found" };
  try {
    writePendingDeleteMarker(id);
    recoverPendingBacktestDeletes();
  } catch {
    return {
      ok: false,
      reason: fs.existsSync(path.join(pendingDeletesRoot(), `${id}.json`))
        ? "delete_pending_recovery"
        : "delete_failed",
    };
  }
  return { ok: true };
  });
}

/** Latest user Backtest Runs for a strategy (newest first). */
export function listSavedBacktestsForStrategy(
  strategyId: string,
  limit = 30,
  options?: { symbol?: string | null; strict?: boolean },
): SavedBacktestResult[] {
  const symbol = options?.symbol?.trim().toUpperCase() || null;
  return listSavedBacktests(Math.max(limit * 3, 50), { strict: options?.strict })
    .filter((r) => {
      if (
        (r.strategyId ?? r.report.strategyId) !== strategyId ||
        (r.sourceType ?? "user_backtest_run") !== "user_backtest_run"
      ) {
        return false;
      }
      if (!symbol) return true;
      const runSymbol = (
        r.report.symbol ??
        r.config.symbols?.[0] ??
        ""
      ).toUpperCase();
      return runSymbol === symbol;
    })
    .slice(0, limit);
}
