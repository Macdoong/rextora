import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import strategyRuntimeIo from "@rextora/strategy-runtime-io";
import { GENERIC_SEARCH_BASELINE_PARAMS, mergeSafeParams } from "./safeV44Params";
import { computeParamsHash, computeStrategyHash } from "./strategyHash";
import {
  type SafeV44Params,
  type StoredStrategy,
  type StrategyIndexFile,
  type StrategyTimeframe
} from "./strategyTypes";
import {
  isRetiredSafeFileName,
  isRetiredSafeId,
  isRetiredSafeHash,
  NO_SELECTED_STRATEGY,
} from "./retiredSafeBaseline";
import { STRATEGY_SCHEMA_VERSION, type StrategyKind } from "./definition/types";
import { assertSafeStrategyId, StrategyValidationError, validateCanonicalDefinition } from "./definition/validator";
import { definitionToStoredPatch, storedToDefinition, type StoredStrategyV1 } from "./definition/bridge";
import type { CanonicalStrategyDefinition } from "./definition/types";
import { parseStrategyExecutionProvenance } from "./strategyExecutionProvenance";
import type { StrategyExecutionProvenance } from "./strategyExecutionProvenance";
import { isTestStrategyRecord } from "./strategyTestFilter";
import { isDemoLiveBlocked } from "../firstRun/demoIdentity";
import { hasNonterminalPaperSessionForStrategy } from "../paper/paperStrategyMutationGuard";
import { getRuntimeState } from "../runtimeState";
import { isLiveStartMutationReserved } from "../live/liveStartMutationGuard";
import { applyLibraryArchiveTag, descriptionHasLibraryArchive } from "./libraryArchive";
import { buildComboAwareStrategyName } from "../strategySearch/readableStrategyName";
import {
  ReadOnlyArrayPageError,
  readOnlyJsonArrayPage,
} from "../storage/readOnlyJsonArrayPage";
import { strategiesRootDefault } from "../storage/runtimePaths";
import {
  assertIsolatedPathSafe,
  assertIsolatedStorageConfig,
  isExplicitIsolatedRuntime,
} from "../storage/isolationGuard";

export const UNSAFE_TEST_STRATEGY_STORE =
  "UNSAFE_TEST_STRATEGY_STORE: Test strategy storage must use an isolated REXTORA_STRATEGIES_DIR.";

export const PROTECTED_STRATEGY_INTEGRITY = "PROTECTED_STRATEGY_INTEGRITY";

/** Detect Vitest / NODE_ENV=test without relying on a single flag. */
export function isStrategyStoreTestRuntime(): boolean {
  if (process.env.VITEST === "true" || process.env.VITEST === "1") return true;
  if (typeof process.env.VITEST_WORKER_ID !== "undefined") return true;
  if (process.env.NODE_ENV === "test") return true;
  return false;
}

export function productionStrategiesRoot(): string {
  return strategyRuntimeIo.productionStrategiesRoot(process.cwd());
}

export function canonicalSafeSourceDir(): string {
  return strategyRuntimeIo.canonicalSafeSourceDir(process.cwd());
}

function isPathInside(child: string, parent: string): boolean {
  return strategyRuntimeIo.isPathInside(child, parent);
}

function assertIsolatedRootNotProduction(resolvedRoot: string): void {
  if (!resolvedRoot || resolvedRoot.trim() === "") {
    throw new StrategyValidationError(UNSAFE_TEST_STRATEGY_STORE);
  }
  const root = strategyRuntimeIo.absolutePath(resolvedRoot);
  const prod = productionStrategiesRoot();
  const canonical = canonicalSafeSourceDir();
  const cwd = strategyRuntimeIo.absolutePath(process.cwd());
  const fsRoot = strategyRuntimeIo.fileSystemRoot(root);
  if (root === fsRoot || root === cwd || root === prod || root === canonical) {
    throw new StrategyValidationError(
      `${UNSAFE_TEST_STRATEGY_STORE} Isolated root collides with a protected path.`
    );
  }
  if (isPathInside(prod, root) || isPathInside(canonical, root) || isPathInside(cwd, root)) {
    throw new StrategyValidationError(
      `${UNSAFE_TEST_STRATEGY_STORE} Isolated root must not contain production paths.`
    );
  }
  if (isPathInside(root, prod) || isPathInside(root, canonical)) {
    throw new StrategyValidationError(
      `${UNSAFE_TEST_STRATEGY_STORE} Isolated root must not sit inside production paths.`
    );
  }
}

/**
 * Optional test/isolation override via REXTORA_STRATEGIES_DIR.
 * Under explicit isolated runtime (REXTORA_ISOLATED_RUNTIME=1), preflight
 * validation runs and missing override derives from REXTORA_DATA_DIR.
 * Under Vitest / NODE_ENV=test, explicit REXTORA_STRATEGIES_DIR stays mandatory.
 * When only REXTORA_DATA_DIR is set (non-test), derive strategies under
 * REXTORA_DATA_DIR instead of silently falling back to productionStrategiesRoot().
 */
const ROOT = () => {
  const override = process.env.REXTORA_STRATEGIES_DIR?.trim();
  const explicitIsolated = process.env.REXTORA_ISOLATED_RUNTIME === "1";
  const isolatedDataDir = isExplicitIsolatedRuntime();

  if (explicitIsolated) {
    const preflight = assertIsolatedStorageConfig();
    if (preflight.isolated) return preflight.strategiesDir;
    throw new StrategyValidationError(UNSAFE_TEST_STRATEGY_STORE);
  }
  if (isStrategyStoreTestRuntime()) {
    if (!override) {
      throw new StrategyValidationError(UNSAFE_TEST_STRATEGY_STORE);
    }
    const resolved = strategyRuntimeIo.absolutePath(override);
    assertIsolatedRootNotProduction(resolved);
    return assertIsolatedPathSafe(resolved, "REXTORA_STRATEGIES_DIR");
  }
  if (override) {
    const resolved = strategyRuntimeIo.absolutePath(override);
    return isolatedDataDir ? assertIsolatedPathSafe(resolved, "REXTORA_STRATEGIES_DIR") : resolved;
  }
  if (isolatedDataDir) {
    return assertIsolatedPathSafe(strategiesRootDefault(), "REXTORA_STRATEGIES_DIR");
  }
  return productionStrategiesRoot();
};

const INDEX = () => strategyRuntimeIo.resolveIndexPath(ROOT());

const STORE_LOCK_TIMEOUT_MS = 15_000;
const STORE_LOCK_POLL_MS = 20;
const STORE_LOCK_SLEEP = new Int32Array(new SharedArrayBuffer(4));
let storeWriteLockDepth = 0;
type StoreLockOwner = { pid?: unknown; token?: unknown };

type StoreLockIdentity = {
  owner: StoreLockOwner | null;
  stat: fs.Stats;
};

type StrategyCreateInput = {
  ownerUserId?: string | null;
  name: string;
  /** Editable alias — never hashed into identity. */
  displayAlias?: string | null;
  displayName?: string | null;
  description?: string;
  timeframe?: StrategyTimeframe;
  params?: Partial<SafeV44Params>;
  strategyType?: StrategyKind;
  definition?: CanonicalStrategyDefinition;
  sourceParamsHash?: string;
  strategyHash?: string;
  executionProvenance?: StrategyExecutionProvenance;
  /** Optional fixed id. Public creates only accept the reserved demo namespace. */
  id?: string;
};

type StrategyCreateIdempotencyReceipt = {
  version: 1;
  ownerUserId: string;
  keyHash: string;
  requestHash: string;
  strategyId: string;
  state: "reserved" | "completed";
};

type StrategyCopyIdempotencyReceipt = {
  version: 1;
  ownerUserId: string;
  keyHash: string;
  requestHash: string;
  strategyId: string;
  sourceStrategyId: string;
  sourceHash: string;
  strategyHash: string;
  name: string;
  createdAt: string;
  state: "reserved" | "completed";
};

export class StrategyCreateIdempotencyConflictError extends Error {
  constructor(message = "같은 요청 키가 다른 전략 생성 내용에 이미 사용되었습니다.") {
    super(message);
    this.name = "StrategyCreateIdempotencyConflictError";
  }
}

export class StrategyCreateIdempotencyOutcomeUnknownError extends Error {
  constructor() {
    super("전략은 저장되었을 수 있으나 생성 확인 기록을 검증하지 못했습니다. 같은 요청 키로 다시 시도해 주세요.");
    this.name = "StrategyCreateIdempotencyOutcomeUnknownError";
  }
}

function stableStrategyCreateValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStrategyCreateValue).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).filter((key) => record[key] !== undefined).sort()
      .map((key) => `${JSON.stringify(key)}:${stableStrategyCreateValue(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function strategyCreateDigest(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

/** Full persisted-record revision for optimistic writes; distinct from behavioral strategyHash. */
export function computeStrategyRevision(strategy: StoredStrategy): string {
  return strategyCreateDigest(stableStrategyCreateValue(strategy));
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/**
 * A process can die after flushing an atomic-write temp but before publishing
 * the canonical file. Reclaim only this target's exact generated
 * temp names, and only when their writer PID is dead and the regular file's
 * inode remains unchanged across the liveness check.
 */
function reclaimStaleStrategyTargetTemps(targetFile: string): void {
  const target = strategyRuntimeIo.absolutePath(targetFile);
  const root = strategyRuntimeIo.absolutePath(ROOT());
  if (!isPathInside(target, root) || target === root) {
    throw new StrategyValidationError("잘못된 전략 임시 파일 경로입니다.");
  }
  const directory = path.dirname(target);
  const escapedTargetName = path.basename(target).replace(/\./g, "\\.");
  const tempPattern = new RegExp(`^${escapedTargetName}\\.(\\d+)\\.([a-f0-9]{16})\\.tmp$`);
  let names: string[];
  try {
    names = fs.readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }

  for (const name of names) {
    const match = name.match(tempPattern);
    if (!match) continue;
    const writerPid = Number(match[1]);
    if (!Number.isSafeInteger(writerPid) || writerPid <= 0 || isProcessAlive(writerPid)) continue;
    const tempPath = path.join(directory, name);
    let initialStat: fs.Stats;
    try {
      initialStat = fs.lstatSync(tempPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (!initialStat.isFile() || initialStat.isSymbolicLink() || initialStat.nlink !== 1) continue;
    if (isProcessAlive(writerPid)) continue;
    let currentStat: fs.Stats;
    try {
      currentStat = fs.lstatSync(tempPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (
      currentStat.isFile() && !currentStat.isSymbolicLink() && currentStat.nlink === 1 &&
      currentStat.dev === initialStat.dev && currentStat.ino === initialStat.ino
    ) {
      fs.unlinkSync(tempPath);
    }
  }
}

/**
 * Read both the current atomic-file lock and the legacy directory lock.
 * New locks are published as hard links to a fully-written owner record, so
 * contenders can never observe a lock path without its owner identity.
 */
function readStrategyStoreLockIdentity(lockPath: string, legacyOwnerPath: string): StoreLockIdentity | null {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }

  if (stat.isSymbolicLink()) return { owner: null, stat };
  const ownerPath = stat.isDirectory() ? legacyOwnerPath : stat.isFile() ? lockPath : null;
  if (!ownerPath) return { owner: null, stat };
  try {
    return { owner: JSON.parse(fs.readFileSync(ownerPath, "utf8")) as StoreLockOwner, stat };
  } catch {
    return { owner: null, stat };
  }
}

function sameStoreLockFile(left: fs.Stats, right: fs.Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.mode === right.mode;
}

function removeStrategyStoreLockIfOwned(
  lockPath: string,
  legacyOwnerPath: string,
  expected: StoreLockIdentity,
  token: string,
): boolean {
  let current: StoreLockIdentity | null;
  try {
    current = readStrategyStoreLockIdentity(lockPath, legacyOwnerPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  if (!current || !sameStoreLockFile(expected.stat, current.stat) || current.owner?.token !== token) return false;
  if (current.stat.isDirectory() && !current.stat.isSymbolicLink()) {
    fs.rmSync(lockPath, { recursive: true, force: true });
  } else {
    fs.unlinkSync(lockPath);
  }
  return true;
}

/**
 * Serialize strategy read-modify-write transactions across Next.js processes.
 * The lock is confined to the active store. A dead owner is recoverable; an
 * ambiguous lock state fails closed rather than allowing overlapping writes.
 */
function withStrategyStoreWriteLock<T>(work: () => T): T {
  if (storeWriteLockDepth > 0) {
    storeWriteLockDepth += 1;
    try {
      return work();
    } finally {
      storeWriteLockDepth -= 1;
    }
  }

  ensureDir();
  const root = strategyRuntimeIo.absolutePath(ROOT());
  const lockPath = path.join(root, ".strategy-store.lock");
  const ownerPath = path.join(lockPath, "owner.json");
  const recoveryPath = `${lockPath}.recovery`;
  if (!isPathInside(lockPath, root) || !isPathInside(recoveryPath, root)) {
    throw new StrategyValidationError("잘못된 전략 저장소 잠금 경로입니다.");
  }
  const token = crypto.randomBytes(16).toString("hex");
  const deadline = Date.now() + STORE_LOCK_TIMEOUT_MS;
  const ownerTempPath = path.join(root, `.strategy-store-lock-owner-${process.pid}-${token}.tmp`);
  let ownerTempFd: number | null = null;
  try {
    ownerTempFd = fs.openSync(ownerTempPath, "wx", 0o600);
    fs.writeSync(ownerTempFd, JSON.stringify({ pid: process.pid, token, acquiredAt: Date.now() }));
    fs.fsyncSync(ownerTempFd);
    fs.closeSync(ownerTempFd);
    ownerTempFd = null;
  } finally {
    if (ownerTempFd !== null) fs.closeSync(ownerTempFd);
  }
  let acquired = false;

  try {
    while (!acquired) {
      try {
        // The owner record is durable before the atomic hard-link publication.
        // A process dying before this point leaves only an inert temp file.
        fs.linkSync(ownerTempPath, lockPath);
        acquired = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;

        const lockIdentity = readStrategyStoreLockIdentity(lockPath, ownerPath);
        if (!lockIdentity) {
          continue;
        }
        const owner = lockIdentity.owner;
        const ownerPid = typeof owner?.pid === "number" ? owner.pid : null;
        const ownerIsDead = ownerPid !== null && !isProcessAlive(ownerPid);
        if (ownerIsDead) {
          let recoveryFd: number | null = null;
          let ownsRecoveryMarker = false;
          try {
            recoveryFd = fs.openSync(recoveryPath, "wx", 0o600);
            ownsRecoveryMarker = true;
            fs.writeSync(recoveryFd, JSON.stringify({ pid: process.pid, token }));
            fs.closeSync(recoveryFd);
            recoveryFd = null;

            const latestIdentity = readStrategyStoreLockIdentity(lockPath, ownerPath);
            const latestOwner = latestIdentity?.owner;
            const unchangedDeadOwner = ownerIsDead &&
              latestOwner?.pid === ownerPid &&
              latestOwner?.token === owner?.token &&
              !isProcessAlive(ownerPid!);
            if (unchangedDeadOwner && latestIdentity) {
              removeStrategyStoreLockIfOwned(lockPath, ownerPath, latestIdentity, String(owner?.token));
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

        if (Date.now() >= deadline) {
          throw new StrategyValidationError(
            "전략 저장소가 다른 쓰기 작업에서 잠겨 있습니다. 잠시 후 다시 시도해 주세요.",
          );
        }
        Atomics.wait(STORE_LOCK_SLEEP, 0, 0, STORE_LOCK_POLL_MS);
      }
    }

    try {
      storeWriteLockDepth = 1;
      try {
        return work();
      } finally {
        storeWriteLockDepth = 0;
      }
    } finally {
      const lockIdentity = readStrategyStoreLockIdentity(lockPath, ownerPath);
      if (lockIdentity?.owner?.token === token) {
        removeStrategyStoreLockIfOwned(lockPath, ownerPath, lockIdentity, token);
      }
    }
  } finally {
    try {
      fs.unlinkSync(ownerTempPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

export function getStrategiesRoot(): string {
  return ROOT();
}

function ensureDir(): void {
  strategyRuntimeIo.ensureDirectory(ROOT());
}

function assertDestructiveTargetAllowed(targetFile: string): void {
  const resolved = strategyRuntimeIo.absolutePath(targetFile);
  const root = ROOT();
  if (!isPathInside(resolved, root)) {
    if (isStrategyStoreTestRuntime()) {
      throw new StrategyValidationError(
        `${UNSAFE_TEST_STRATEGY_STORE} Destructive path is outside the isolated test root.`,
      );
    }
    throw new StrategyValidationError("잘못된 전략 경로입니다.");
  }
}

function writeAtomicText(targetFile: string, contents: string): void {
  const target = strategyRuntimeIo.absolutePath(targetFile);
  const root = strategyRuntimeIo.absolutePath(ROOT());
  if (!isPathInside(target, root) || target === root) {
    throw new StrategyValidationError("잘못된 전략 저장소 파일 경로입니다.");
  }
  reclaimStaleStrategyTargetTemps(target);
  const temporary = `${target}.${process.pid}.${crypto.randomBytes(8).toString("hex")}.tmp`;
  const mode = strategyRuntimeIo.hasPath(target)
    ? fs.statSync(target).mode & 0o777
    : 0o666;
  let fd: number | null = null;
  try {
    fd = fs.openSync(temporary, "wx", mode);
    fs.writeFileSync(fd, contents, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(temporary, target);
  } catch (error) {
    if (fd !== null) fs.closeSync(fd);
    try {
      fs.unlinkSync(temporary);
    } catch (cleanupError) {
      if ((cleanupError as NodeJS.ErrnoException).code !== "ENOENT") throw cleanupError;
    }
    throw error;
  }
}

/**
 * Publish a new strategy record only after its complete payload is flushed.
 * `linkSync` is an atomic no-replace operation because the temporary file is
 * created beside the target on the same filesystem. A process loss during the
 * write can leave only an ignored `.tmp`; it cannot expose partial JSON at the
 * canonical strategy path or overwrite a colliding record.
 */
function writeNewStrategyRecord(targetFile: string, contents: string): void {
  const target = strategyRuntimeIo.absolutePath(targetFile);
  const root = strategyRuntimeIo.absolutePath(ROOT());
  if (!isPathInside(target, root) || target === root) {
    throw new StrategyValidationError("잘못된 전략 저장소 파일 경로입니다.");
  }
  const temporary = `${target}.${process.pid}.${crypto.randomBytes(8).toString("hex")}.tmp`;
  let fd: number | null = null;
  let linked = false;
  try {
    fd = fs.openSync(temporary, "wx", 0o666);
    fs.writeFileSync(fd, contents, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    try {
      fs.linkSync(temporary, target);
      linked = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new StrategyValidationError("이미 존재하는 전략 ID입니다.");
      }
      throw error;
    }
    try {
      const directoryFd = fs.openSync(path.dirname(target), "r");
      try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
    } catch {
      // Some supported filesystems do not implement directory fsync.
    }
    fs.unlinkSync(temporary);
    try {
      const directoryFd = fs.openSync(path.dirname(target), "r");
      try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
    } catch {
      // The canonical record is already complete and visible; best-effort only.
    }
  } catch (error) {
    if (fd !== null) fs.closeSync(fd);
    try {
      fs.unlinkSync(temporary);
    } catch (cleanupError) {
      if ((cleanupError as NodeJS.ErrnoException).code !== "ENOENT") throw cleanupError;
    }
    if (linked) {
      // Keep the fully written canonical record. Its owner/request receipt
      // allows an exact retry to reconcile the index and finish the operation.
      throw new StrategyValidationError("전략 파일은 게시되었지만 완료 상태를 확인하지 못했습니다.");
    }
    throw error;
  }
}

function strategyFilePath(id: string): string {
  assertSafeStrategyId(id);
  const root = strategyRuntimeIo.absolutePath(ROOT());
  const file = strategyRuntimeIo.resolveStrategyPath(root, id);
  if (!isPathInside(file, root) || file === root) {
    throw new StrategyValidationError("잘못된 전략 경로입니다.");
  }
  return file;
}

function summariesFromParams(params: SafeV44Params) {
  return {
    longConditionSummary: `EMA정배열·기울기≥${params.slope_min.toFixed(6)}·되돌림≤${params.pullback_max_dist.toFixed(4)}·RSI≤${params.rsi_max_long.toFixed(1)}·돌파/레인지 옵션`,
    shortConditionSummary: params.confirm_bear
      ? `EMA역배열·확인숏·RSI≥${params.rsi_min_short.toFixed(1)}·돌파숏`
      : "숏 비활성(confirm_bear=false)",
    stopLossSummary: `ATR × ${params.sl_atr_mult.toFixed(3)}`,
    takeProfitSummary: `ATR × ${params.tp_atr_mult.toFixed(3)}${params.use_trailing ? ` · 트레일 ATR×${params.trail_atr_mult.toFixed(3)}` : ""}`
  };
}

function retireStoreSafeArtifact(filePath: string): void {
  const resolved = strategyRuntimeIo.absolutePath(filePath);
  const root = ROOT();
  if (!isPathInside(resolved, root)) return;
  if (strategyRuntimeIo.hasPath(resolved)) {
    strategyRuntimeIo.removeFile(resolved);
  }
}

function indexStrategiesEqual(
  a: StrategyIndexFile["strategies"],
  b: StrategyIndexFile["strategies"]
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]!;
    const y = b[i]!;
    if (
      x.id !== y.id ||
      x.name !== y.name ||
      x.paramsHash !== y.paramsHash ||
      x.sourceParamsHash !== y.sourceParamsHash ||
      x.strategyHash !== y.strategyHash ||
      x.locked !== y.locked ||
      x.paperActive !== y.paperActive ||
      x.liveEligible !== y.liveEligible ||
      x.liveActive !== y.liveActive ||
      x.file !== y.file
    ) {
      return false;
    }
  }
  return true;
}

function buildIndexPayload(strategies: StoredStrategy[]): StrategyIndexFile {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    strategies: strategies.map((s) => ({
      id: s.id,
      name: s.name,
      paramsHash: s.paramsHash,
      sourceParamsHash: s.sourceParamsHash,
      strategyHash: s.strategyHash,
      locked: s.locked,
      paperActive: s.paperActive,
      liveEligible: s.liveEligible,
      liveActive: s.liveActive,
      file: `${s.id}.json`
    }))
  };
}

function assertSupportedStrategyIndexVersion(index: unknown): asserts index is StrategyIndexFile {
  if (!index || typeof index !== "object" || (index as { version?: unknown }).version !== 1) {
    const version = index && typeof index === "object"
      ? String((index as { version?: unknown }).version ?? "missing")
      : "invalid";
    throw new StrategyValidationError(`지원하지 않는 전략 인덱스 버전입니다: ${version}`);
  }
}

function writeStrategyFile(strategy: StoredStrategy): void {
  ensureDir();
  if (isRetiredSafeId(strategy.id)) {
    throw new StrategyValidationError(NO_SELECTED_STRATEGY);
  }
  const file = strategyFilePath(strategy.id);
  assertDestructiveTargetAllowed(file);
  writeAtomicText(file, JSON.stringify(strategy, null, 2));
}

/**
 * Persist a newly-created strategy without overwriting a colliding file, and
 * roll back the new file if the index mirror cannot be written. This protects
 * callers from an API failure that leaves an unindexed strategy behind.
 */
function writeNewStrategyAndIndex(
  strategy: StoredStrategy,
  strategies: StoredStrategy[],
): void {
  ensureDir();
  if (isRetiredSafeId(strategy.id)) {
    throw new StrategyValidationError(NO_SELECTED_STRATEGY);
  }
  const file = strategyFilePath(strategy.id);
  assertDestructiveTargetAllowed(file);
  const indexFile = INDEX();
  const previousIndex = strategyRuntimeIo.hasPath(indexFile)
    ? strategyRuntimeIo.readText(indexFile)
    : null;
  writeNewStrategyRecord(file, JSON.stringify(strategy, null, 2));

  try {
    writeIndex(strategies);
  } catch (error) {
    const rollbackErrors: string[] = [];
    try {
      strategyRuntimeIo.removeFile(file);
    } catch (rollbackError) {
      rollbackErrors.push(
        rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
      );
    }
    try {
      if (previousIndex === null) {
        if (strategyRuntimeIo.hasPath(indexFile)) {
          strategyRuntimeIo.removeFile(indexFile);
        }
      } else {
        writeAtomicText(indexFile, previousIndex);
      }
    } catch (rollbackError) {
      rollbackErrors.push(
        rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
      );
    }
    if (rollbackErrors.length > 0) {
      throw new StrategyValidationError(
        `전략 저장에 실패했고 복구도 완료되지 않았습니다: ${rollbackErrors.join(" · ")}`,
      );
    }
    throw error;
  }
}

function writeIndex(strategies: StoredStrategy[]): void {
  ensureDir();
  const index = buildIndexPayload(strategies);
  writeAtomicText(INDEX(), JSON.stringify(index, null, 2));
}

/** Write index only when strategy rows actually changed. */
function writeIndexIfChanged(strategies: StoredStrategy[]): void {
  const next = buildIndexPayload(strategies);
  if (strategyRuntimeIo.hasPath(INDEX())) {
    try {
      const cur = JSON.parse(strategyRuntimeIo.readText(INDEX())) as StrategyIndexFile;
      if (indexStrategiesEqual(cur.strategies ?? [], next.strategies)) {
        return;
      }
    } catch {
      /* rewrite corrupt index */
    }
  }
  writeIndex(strategies);
}

function hydrateStrategyIdentity(strategy: StoredStrategyV1): StoredStrategyV1 {
  if (strategy.strategyHash) return strategy;
  try {
    // Compute even when definition is absent (legacy safe_params rows).
    // Paper / Backtest / Library must share this same canonical hash.
    return {
      ...strategy,
      strategyHash: computeStrategyHash(storedToDefinition(strategy)),
    };
  } catch {
    return strategy;
  }
}

function readAllStrategyFiles(): StoredStrategyV1[] {
  ensureDir();
  if (!strategyRuntimeIo.hasPath(INDEX())) return [];
  try {
    const index = JSON.parse(strategyRuntimeIo.readText(INDEX())) as StrategyIndexFile;
    assertSupportedStrategyIndexVersion(index);
    const out: StoredStrategyV1[] = [];
    const seenIds = new Set<string>();
    for (const row of index.strategies) {
      try {
        assertSafeStrategyId(row.id);
      } catch {
        continue;
      }
      if (seenIds.has(row.id)) continue;
      seenIds.add(row.id);
      if (isRetiredSafeId(row.id)) {
        retireStoreSafeArtifact(strategyFilePath(row.id));
        continue;
      }
      const full = strategyFilePath(row.id);
      if (!strategyRuntimeIo.hasPath(full)) continue;
      const strategy = JSON.parse(strategyRuntimeIo.readText(full)) as StoredStrategyV1;
      if (strategy?.id !== row.id) {
        throw new StrategyValidationError("전략 파일 고유번호가 저장 경로와 일치하지 않습니다.");
      }
      out.push(
        hydrateStrategyIdentity(strategy),
      );
    }
    return out;
  } catch (error) {
    if (error instanceof StrategyValidationError) throw error;
    throw new StrategyValidationError(
      "전략 저장 파일을 읽을 수 없어 전체 목록을 안전하게 제공할 수 없습니다.",
    );
  }
}

function discoverStrategyFilesOnDisk(): StoredStrategyV1[] {
  ensureDir();
  if (!strategyRuntimeIo.hasPath(ROOT())) return [];
  const names = strategyRuntimeIo.listNames(ROOT()).filter((n) => n.endsWith(".json") && n !== "index.json");
  const out: StoredStrategyV1[] = [];
  for (const name of names) {
    const id = name.replace(/\.json$/, "");
    try {
      assertSafeStrategyId(id);
    } catch {
      continue;
    }
    if (isRetiredSafeId(id) || isRetiredSafeFileName(name)) {
      retireStoreSafeArtifact(strategyFilePath(id));
      continue;
    }
    const full = strategyFilePath(id);
    const strategy = JSON.parse(strategyRuntimeIo.readText(full)) as StoredStrategyV1;
    if (strategy?.id !== id) {
      throw new StrategyValidationError("전략 파일 고유번호가 저장 경로와 일치하지 않습니다.");
    }
    out.push(hydrateStrategyIdentity(strategy));
  }
  return out;
}

function discoverUnindexedValidStrategyFiles(
  indexedIds: ReadonlySet<string>,
): StoredStrategyV1[] {
  ensureDir();
  const names = strategyRuntimeIo.listNames(ROOT());
  const recovered: StoredStrategyV1[] = [];
  for (const name of names) {
    if (!name.endsWith(".json") || name === "index.json") continue;
    const id = name.slice(0, -".json".length);
    if (indexedIds.has(id) || isRetiredSafeFileName(name) || isRetiredSafeId(id)) continue;
    try {
      assertSafeStrategyId(id);
      const raw: unknown = JSON.parse(
        strategyRuntimeIo.readText(strategyFilePath(id)),
      );
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const record = raw as Partial<StoredStrategyV1>;
      if (
        record.id !== id ||
        typeof record.name !== "string" ||
        typeof record.paramsHash !== "string" ||
        !record.params ||
        typeof record.params !== "object" ||
        Array.isArray(record.params)
      ) {
        continue;
      }
      recovered.push(hydrateStrategyIdentity(record as StoredStrategyV1));
    } catch {
      // Do not add malformed or path-invalid files to the authoritative index.
    }
  }
  return recovered;
}

/**
 * Ensure the management store exists. An empty store is valid.
 * Retired SAFE rows are dropped and never re-injected.
 */
function ensureStrategyStoreUnlocked(): StoredStrategy[] {
  ensureDir();
  migrateRetiredSafeStore();
  let loaded = readAllStrategyFiles();
  let indexNeedsRepair = !strategyRuntimeIo.hasPath(INDEX());
  let indexedIds = new Set<string>();

  if (strategyRuntimeIo.hasPath(INDEX())) {
    try {
      const index = JSON.parse(strategyRuntimeIo.readText(INDEX())) as StrategyIndexFile;
      assertSupportedStrategyIndexVersion(index);
      const rows = Array.isArray(index.strategies) ? index.strategies : [];
      indexedIds = new Set(rows.flatMap((row) =>
        typeof row?.id === "string" ? [row.id] : [],
      ));
      if (rows.length !== indexedIds.size) indexNeedsRepair = true;
      const loadedIds = new Set(loaded.map((strategy) => strategy.id));
      if (indexedIds.size !== loadedIds.size || [...indexedIds].some((id) => !loadedIds.has(id))) {
        indexNeedsRepair = true;
      }
    } catch (error) {
      if (error instanceof StrategyValidationError) throw error;
      indexNeedsRepair = true;
    }
  }

  if (!loaded.length && strategyRuntimeIo.hasPath(INDEX())) {
    loaded = discoverStrategyFilesOnDisk();
    indexNeedsRepair = true;
  }

  if (!strategyRuntimeIo.hasPath(INDEX())) {
    loaded = discoverStrategyFilesOnDisk();
    indexNeedsRepair = true;
  }

  if (loaded.length > 0 && strategyRuntimeIo.hasPath(INDEX())) {
    const presentIds = new Set([...indexedIds, ...loaded.map((strategy) => strategy.id)]);
    const recovered = discoverUnindexedValidStrategyFiles(presentIds);
    if (recovered.length > 0) {
      loaded = [...loaded, ...recovered];
      indexNeedsRepair = true;
    }
  }

  loaded = loaded.filter((s) => !isRetiredSafeId(s.id));

  if (indexNeedsRepair) {
    writeIndexIfChanged(loaded);
  }

  return loaded;
}

export function ensureStrategyStore(): StoredStrategy[] {
  return withStrategyStoreWriteLock(ensureStrategyStoreUnlocked);
}

function migrateRetiredSafeStoreUnlocked(): void {
  ensureDir();
  if (strategyRuntimeIo.hasPath(INDEX())) {
    try {
      const index = JSON.parse(strategyRuntimeIo.readText(INDEX())) as StrategyIndexFile;
      assertSupportedStrategyIndexVersion(index);
    } catch (error) {
      if (error instanceof StrategyValidationError) throw error;
      // Preserve the pre-existing corrupt-index recovery path.
    }
  }
  const names = strategyRuntimeIo.hasPath(ROOT())
    ? strategyRuntimeIo.listNames(ROOT())
    : [];
  for (const name of names) {
    if (isRetiredSafeFileName(name)) {
      retireStoreSafeArtifact(
        strategyRuntimeIo.resolveStrategyPath(ROOT(), name.replace(/\.json$/, "")),
      );
    }
  }
  if (!strategyRuntimeIo.hasPath(INDEX())) return;
  try {
    const index = JSON.parse(strategyRuntimeIo.readText(INDEX())) as StrategyIndexFile;
    assertSupportedStrategyIndexVersion(index);
    const next = (index.strategies ?? []).filter((row) => !isRetiredSafeId(row.id));
    if (next.length !== (index.strategies ?? []).length) {
      writeAtomicText(INDEX(), JSON.stringify({ ...index, strategies: next }, null, 2));
    }
  } catch {
    /* rewrite on next ensure */
  }
}

function migrateRetiredSafeStore(): void {
  withStrategyStoreWriteLock(migrateRetiredSafeStoreUnlocked);
}

export function listStrategies(): StoredStrategy[] {
  ensureDir();
  if (!strategyRuntimeIo.hasPath(INDEX())) {
    return ensureStrategyStore();
  }
  return withStrategyStoreWriteLock(() => {
    migrateRetiredSafeStoreUnlocked();
    const strategies = readAllStrategyFiles().filter((s) => !isRetiredSafeId(s.id));
    let currentRows: StrategyIndexFile["strategies"];
    try {
      const index = JSON.parse(strategyRuntimeIo.readText(INDEX())) as StrategyIndexFile;
      assertSupportedStrategyIndexVersion(index);
      currentRows = index.strategies ?? [];
    } catch {
      // Preserve read-only malformed-index behavior; explicit store recovery owns it.
      return strategies;
    }
    const expectedRows = buildIndexPayload(strategies).strategies;
    const sameIdOrder = currentRows.length === expectedRows.length &&
      currentRows.every((row, indexPosition) => row.id === expectedRows[indexPosition]?.id);
    // Keep ordinary reads from recovering unindexed orphan files. Reconcile
    // only mirrored fields when the indexed record set itself is unchanged.
    if (sameIdOrder && !indexStrategiesEqual(currentRows, expectedRows)) {
      writeIndexIfChanged(strategies);
    }
    return strategies;
  });
}

/**
 * Read one bounded page from the existing strategy index without invoking
 * store reconciliation, migration, recovery, or writes. Cursor positions are
 * tied to the current index file identity and become stale if it changes.
 */
export function listStrategiesReadOnlyPage(input: {
  maxIndexRows: number;
  cursor?: string | null;
}): {
  items: StoredStrategyV1[];
  nextCursor: string | null;
  scanned: number;
  bytesRead: number;
  indexReadOperations: number;
  strategyFilesRead: number;
  strategyBytesRead: number;
  strategyReadOperations: number;
} {
  const MAX_ROWS_PER_PAGE = 40;
  const MAX_STRATEGY_FILE_BYTES = 1024 * 1024;
  const MAX_STRATEGY_BYTES_PER_PAGE = 8 * 1024 * 1024;
  if (!Number.isInteger(input.maxIndexRows) || input.maxIndexRows < 1 || input.maxIndexRows > MAX_ROWS_PER_PAGE) {
    throw new ReadOnlyArrayPageError("전략 페이지 크기가 허용 범위를 벗어났습니다.", 400);
  }
  const indexFile = INDEX();
  if (!strategyRuntimeIo.hasPath(indexFile)) {
    throw new ReadOnlyArrayPageError("전략 인덱스를 읽을 수 없습니다. 자동 복구는 수행하지 않았습니다.", 422);
  }
  const page = readOnlyJsonArrayPage<StrategyIndexFile["strategies"][number]>({
    filePath: indexFile,
    arrayKey: "strategies",
    cursor: input.cursor,
    maxItems: input.maxIndexRows,
    expectedVersion: 1,
  });
  const items: StoredStrategyV1[] = [];
  let strategyFilesRead = 0;
  let strategyBytesRead = 0;
  let strategyReadOperations = 0;
  for (const { value: row } of page.entries) {
    if (!row || typeof row.id !== "string") {
      throw new ReadOnlyArrayPageError("전략 인덱스 항목이 손상되었습니다.");
    }
    try {
      assertSafeStrategyId(row.id);
    } catch {
      throw new ReadOnlyArrayPageError("전략 인덱스 ID가 올바르지 않습니다.");
    }
    // Retired artifacts are excluded but deliberately left untouched.
    if (isRetiredSafeId(row.id) || isRetiredSafeFileName(`${row.id}.json`)) continue;
    const file = strategyFilePath(row.id);
    if (!strategyRuntimeIo.hasPath(file)) {
      throw new ReadOnlyArrayPageError("인덱스가 가리키는 전략 파일을 찾을 수 없습니다.");
    }
    let strategy: unknown;
    try {
      const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      try {
        const before = fs.fstatSync(fd);
        if (!before.isFile() || before.size > MAX_STRATEGY_FILE_BYTES ||
            strategyBytesRead + before.size > MAX_STRATEGY_BYTES_PER_PAGE) {
          throw new ReadOnlyArrayPageError("전략 파일 읽기 예산을 초과했습니다. 더 작은 페이지로 다시 조회하세요.", 413);
        }
        strategyFilesRead += 1;
        strategyBytesRead += before.size;
        const buffer = Buffer.alloc(before.size);
        let offset = 0;
        while (offset < buffer.length) {
          const read = fs.readSync(fd, buffer, offset, buffer.length - offset, null);
          if (read <= 0) throw new StrategyValidationError("전략 파일이 조회 중 변경되었습니다.");
          offset += read;
          strategyReadOperations += 1;
        }
        const after = fs.fstatSync(fd);
        if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
          throw new StrategyValidationError("전략 파일이 조회 중 변경되었습니다.");
        }
        strategy = JSON.parse(buffer.toString("utf8")) as unknown;
      } finally {
        fs.closeSync(fd);
      }
    } catch (error) {
      if (error instanceof ReadOnlyArrayPageError) throw error;
      if (error instanceof StrategyValidationError) throw error;
      throw new StrategyValidationError("전략 저장 파일을 읽기 전용으로 확인할 수 없습니다.");
    }
    if (!strategy || typeof strategy !== "object" || Array.isArray(strategy) ||
        (strategy as { id?: unknown }).id !== row.id) {
      throw new StrategyValidationError("전략 파일 고유번호가 인덱스와 일치하지 않습니다.");
    }
    items.push(hydrateStrategyIdentity(strategy as StoredStrategyV1));
  }
  return {
    items,
    nextCursor: page.nextCursor,
    scanned: page.entries.length,
    bytesRead: page.bytesRead,
    indexReadOperations: page.readOperations,
    strategyFilesRead,
    strategyBytesRead,
    strategyReadOperations,
  };
}

export function getStrategyById(id: string): StoredStrategyV1 | undefined {
  assertSafeStrategyId(id);
  return listStrategies().find((s) => s.id === id) as StoredStrategyV1 | undefined;
}

/** A missing index is empty only when the existing store itself is empty. */
export function isEmptyStrategyStoreReadOnly(): boolean {
  const root = ROOT();
  try {
    if (strategyRuntimeIo.hasPath(INDEX()) || !fs.lstatSync(root).isDirectory()) return false;
    const dir = fs.opendirSync(root);
    try { return dir.readSync() === null; } finally { dir.closeSync(); }
  } catch { return false; }
}

/** Bounded, read-only lookup for execution binding; never repairs the store. */
export function getStrategyByIdReadOnly(id: string): StoredStrategyV1 | undefined {
  assertSafeStrategyId(id);
  if (isRetiredSafeId(id) || isRetiredSafeFileName(`${id}.json`)) return undefined;
  let cursor: string | null = null;
  let found = false;
  for (let page = 0; page < 50; page++) {
    const rows: { entries: Array<{ value: StrategyIndexFile["strategies"][number] }>; nextCursor: string | null } = readOnlyJsonArrayPage<StrategyIndexFile["strategies"][number]>({
      filePath: INDEX(), arrayKey: "strategies", cursor, maxItems: 40, expectedVersion: 1,
    });
    if (rows.entries.some(({ value }) => value?.id === id)) { found = true; break; }
    cursor = rows.nextCursor;
    if (!cursor) return undefined;
  }
  if (!found) throw new StrategyValidationError("전략 인덱스 조회 한도를 초과했습니다.");
  const fd = fs.openSync(strategyFilePath(id), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const before = fs.fstatSync(fd);
    if (!before.isFile() || before.size > 1024 * 1024) throw new StrategyValidationError("전략 파일 크기가 올바르지 않습니다.");
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset, null);
      if (count <= 0) throw new StrategyValidationError("전략 파일이 변경되었습니다.");
      offset += count;
    }
    const after = fs.fstatSync(fd);
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw new StrategyValidationError("전략 파일이 변경되었습니다.");
    const record = JSON.parse(bytes.toString("utf8")) as StoredStrategyV1;
    if (!record || record.id !== id) throw new StrategyValidationError("전략 ID가 일치하지 않습니다.");
    return hydrateStrategyIdentity(record);
  } finally { fs.closeSync(fd); }
}

export function getPaperActiveStrategy(): StoredStrategy | null {
  const list = listStrategies();
  const active = list.filter((s) => s.paperActive && !isRetiredSafeId(s.id));
  if (active.length > 1) {
    throw new StrategyValidationError(
      "모의매매 적용 전략이 둘 이상 감지되어 안전하게 선택할 수 없습니다. 적용 대상을 확인해 주세요.",
    );
  }
  return active[0] ?? null;
}

export function getLiveActiveStrategy(): StoredStrategy | undefined {
  const active = listStrategies().filter((s) => s.liveActive);
  return active.length === 1 ? active[0] : undefined;
}

/** Register a strategy as Live-eligible without changing the active target. */
function registerLiveCandidateUnlocked(id: string): StoredStrategy {
  assertSafeStrategyId(id);
  const target = getStrategyById(id);
  if (!target) throw new StrategyValidationError("전략을 찾을 수 없습니다.");
  if (target.locked) {
    throw new StrategyValidationError("잠긴 전략은 실전 후보로 등록할 수 없습니다.");
  }
  if (isDemoLiveBlocked(target)) {
    throw new StrategyValidationError("데모 전략은 실전 거래 후보로 지정할 수 없습니다.");
  }
  if (isTestStrategyRecord(target as StoredStrategyV1 & { testData?: boolean })) {
    throw new StrategyValidationError("테스트 전략은 실전 후보로 지정할 수 없습니다.");
  }
  if (target.timeframe === "unknown") {
    throw new StrategyValidationError("적용 시간봉이 확인되지 않아 실전 후보로 지정할 수 없습니다.");
  }
  if (target.definition) {
    const v = validateCanonicalDefinition(storedToDefinition(target));
    if (!v.ok) throw new StrategyValidationError(`설정 오류: ${v.errors.join(" · ")}`);
  }
  if (isRetiredSafeId(id)) {
    throw new StrategyValidationError(NO_SELECTED_STRATEGY);
  }
  if (target.liveEligible) {
    writeIndexIfChanged(listStrategies());
    return target;
  }

  const previousIndex = strategyRuntimeIo.readText(INDEX());
  const candidate = { ...target, liveEligible: true };
  writeStrategyFile(candidate);
  try {
    // Keep the index mirror in step with the authoritative strategy file.
    writeIndexIfChanged(listStrategies());
  } catch (error) {
    const rollbackErrors: string[] = [];
    try {
      writeStrategyFile(target);
    } catch (rollbackError) {
      rollbackErrors.push(
        rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
      );
    }
    try {
      writeAtomicText(INDEX(), previousIndex);
    } catch (rollbackError) {
      rollbackErrors.push(
        rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
      );
    }
    if (rollbackErrors.length > 0) {
      throw new StrategyValidationError(
        `실전 후보 저장에 실패했고 복구도 완료되지 않았습니다: ${rollbackErrors.join(" · ")}`,
      );
    }
    throw error;
  }
  return candidate;
}

export function registerLiveCandidate(id: string): StoredStrategy {
  return withStrategyStoreWriteLock(() => registerLiveCandidateUnlocked(id));
}

function buildStrategyCopyUnlocked(
  source: StoredStrategyV1,
  copyId: string,
  cloneName: string,
  ownerUserId?: string | null,
  createdAt = new Date().toISOString(),
): StoredStrategyV1 {
  assertSafeStrategyId(copyId);
  const now = createdAt;
  const params = { ...source.params };
  let paramsHash = computeParamsHash(params);
  const summary = summariesFromParams(params);
  const sourceStrategyId = isRetiredSafeId(source.id)
    ? null
    : source.sourceStrategyId ?? source.id;
  if (isRetiredSafeHash(paramsHash)) {
    paramsHash = computeParamsHash({ ...params, clone_id: copyId } as unknown as Record<string, unknown>);
  }

  const copy: StoredStrategyV1 = {
    ...source,
    id: copyId,
    name: cloneName,
    description: `${source.name} 복사본. 편집 가능합니다.`,
    locked: false,
    sourceStatus: "user_copy",
    sourceFile: null,
    paramsHash,
    params,
    paperActive: false,
    liveActive: false,
    liveEligible: false,
    createdAt: now,
    updatedAt: now,
    ownerUserId: ownerUserId?.trim() || null,
    schemaVersion: STRATEGY_SCHEMA_VERSION,
    strategyType: (source.strategyType as StrategyKind) ?? "safe_params",
    sourceStrategyId,
    version: "1.0.0",
    definition: source.definition
      ? {
          ...source.definition,
          strategyId: copyId,
          strategyName: cloneName,
          locked: false,
          sourceStrategyId,
          paramsHash,
          createdAt: now,
          updatedAt: now
        }
      : undefined,
    ...summary
  };
  // A copy has a distinct canonical identity (source metadata and possibly
  // normalized definition fields differ). Never inherit the source hash.
  copy.strategyHash = computeStrategyHash(storedToDefinition(copy));
  return copy;
}

function copyStrategyUnlocked(
  id: string,
  newName?: string,
  ownerUserId?: string | null,
): StoredStrategyV1 {
  assertSafeStrategyId(id);
  const source = getStrategyById(id);
  if (!source) throw new StrategyValidationError("복사할 전략이 없습니다.");
  const copyId = `copy_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
  const existingNames = new Set(listStrategies().map((s) => s.name));
  let cloneName = newName ?? `${source.name} 복사본 1`;
  if (!newName) {
    let n = 1;
    while (existingNames.has(`${source.name} 복사본 ${n}`)) n += 1;
    cloneName = `${source.name} 복사본 ${n}`;
  } else if (existingNames.has(newName)) {
    let n = 2;
    while (existingNames.has(`${newName} (${n})`)) n += 1;
    cloneName = `${newName} (${n})`;
  }

  const copy = buildStrategyCopyUnlocked(source, copyId, cloneName, ownerUserId);
  const all = listStrategies();
  all.push(copy);
  writeNewStrategyAndIndex(copy, all);
  return copy;
}

export function copyStrategy(
  id: string,
  newName?: string,
  ownerUserId?: string | null,
): StoredStrategyV1 {
  return withStrategyStoreWriteLock(() => copyStrategyUnlocked(id, newName, ownerUserId));
}

function readStrategyCopyIdempotencyReceipt(file: string): StrategyCopyIdempotencyReceipt | null {
  if (!fs.existsSync(file)) return null;
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8")) as StrategyCopyIdempotencyReceipt;
    if (
      value?.version !== 1 || typeof value.ownerUserId !== "string" || !value.ownerUserId ||
      !/^[a-f0-9]{64}$/.test(value.keyHash) || !/^[a-f0-9]{64}$/.test(value.requestHash) ||
      !/^custom_idem_[a-f0-9]{64}$/.test(value.strategyId) ||
      typeof value.sourceStrategyId !== "string" ||
      !/^[a-f0-9]{64}$/.test(value.sourceHash) || !/^[a-f0-9]{64}$/.test(value.strategyHash) ||
      typeof value.name !== "string" || typeof value.createdAt !== "string" ||
      !["reserved", "completed"].includes(value.state)
    ) throw new Error("invalid strategy copy receipt");
    return value;
  } catch {
    throw new StrategyValidationError("전략 복사 재시도 기록을 확인할 수 없어 중복 생성을 차단했습니다.");
  }
}

function strategyCopyDigest(strategy: StoredStrategyV1): string {
  return strategyCreateDigest(stableStrategyCreateValue(strategy));
}

/** Copy a strategy once per authenticated owner's request key, recovering only
 * the exact reserved record after an interrupted persistence operation. */
export function copyStrategyIdempotently(
  id: string,
  newName: string | undefined,
  ownerUserIdInput: string,
  idempotencyKey: string,
): StoredStrategyV1 {
  const ownerUserId = ownerUserIdInput.trim();
  const key = idempotencyKey.trim();
  if (!ownerUserId) throw new StrategyValidationError("전략 복사 요청에는 인증된 소유자가 필요합니다.");
  if (!key || key.length > 200) throw new StrategyValidationError("전략 복사 요청 키가 유효하지 않습니다.");

  return withStrategyStoreWriteLock(() => {
    assertSafeStrategyId(id);
    const keyHash = strategyCreateDigest(stableStrategyCreateValue([ownerUserId, "copy", key]));
    const requestHash = strategyCreateDigest(stableStrategyCreateValue({ ownerUserId, sourceStrategyId: id, name: newName ?? null }));
    const strategyId = `custom_idem_${keyHash}`;
    const root = strategyRuntimeIo.absolutePath(ROOT());
    const receiptDirectory = path.join(root, ".strategy-copy-idempotency");
    const receiptFile = path.join(receiptDirectory, `${keyHash}.json`);
    if (!isPathInside(receiptFile, root)) throw new StrategyValidationError("잘못된 전략 복사 요청 기록 경로입니다.");

    let receipt = readStrategyCopyIdempotencyReceipt(receiptFile);
    if (receipt && (
      receipt.ownerUserId !== ownerUserId || receipt.keyHash !== keyHash ||
      receipt.requestHash !== requestHash || receipt.strategyId !== strategyId ||
      receipt.sourceStrategyId !== id
    )) throw new StrategyCreateIdempotencyConflictError();

    if (!receipt) {
      const source = getStrategyById(id);
      if (!source) throw new StrategyValidationError("복사할 전략이 없습니다.");
      const existingNames = new Set(listStrategies().map((strategy) => strategy.name));
      let name = newName ?? `${source.name} 복사본 1`;
      if (!newName) {
        let n = 1;
        while (existingNames.has(`${source.name} 복사본 ${n}`)) name = `${source.name} 복사본 ${++n}`;
      } else if (existingNames.has(name)) {
        let n = 2;
        while (existingNames.has(`${newName} (${n})`)) name = `${newName} (${n++})`;
      }
      const createdAt = new Date().toISOString();
      const candidate = buildStrategyCopyUnlocked(source, strategyId, name, ownerUserId, createdAt);
      receipt = {
        version: 1, ownerUserId, keyHash, requestHash, strategyId, sourceStrategyId: id,
        sourceHash: strategyCopyDigest(source), strategyHash: strategyCopyDigest(candidate),
        name, createdAt, state: "reserved",
      };
      fs.mkdirSync(receiptDirectory, { recursive: true });
      writeAtomicText(receiptFile, JSON.stringify(receipt));
    }

    const targetFile = strategyFilePath(strategyId);
    let existing = getStrategyById(strategyId);
    if (!existing && strategyRuntimeIo.hasPath(targetFile)) {
      try {
        existing = JSON.parse(strategyRuntimeIo.readText(targetFile)) as StoredStrategyV1;
      } catch {
        throw new StrategyCreateIdempotencyOutcomeUnknownError();
      }
    }
    if (existing) {
      if (strategyCopyDigest(existing) !== receipt.strategyHash || existing.ownerUserId !== ownerUserId ||
          existing.name !== receipt.name) {
        throw new StrategyCreateIdempotencyConflictError("전략 복사 예약과 저장 파일이 일치하지 않아 재시도를 중단했습니다.");
      }
      const indexed = ensureStrategyStoreUnlocked().find((strategy) => strategy.id === strategyId);
      if (!indexed || strategyCopyDigest(indexed) !== receipt.strategyHash) {
        throw new StrategyCreateIdempotencyOutcomeUnknownError();
      }
      existing = indexed;
    } else {
      if (receipt.state === "completed") throw new StrategyValidationError("완료된 전략 복사 요청의 저장 결과가 없어 재생성을 차단했습니다.");
      const source = getStrategyById(id);
      if (!source || strategyCopyDigest(source) !== receipt.sourceHash) {
        throw new StrategyCreateIdempotencyConflictError("복사 원본이 예약 이후 변경되어 안전한 재시도를 중단했습니다.");
      }
      const candidate = buildStrategyCopyUnlocked(source, strategyId, receipt.name, ownerUserId, receipt.createdAt);
      if (strategyCopyDigest(candidate) !== receipt.strategyHash) {
        throw new StrategyCreateIdempotencyConflictError("복사 원본이 예약 내용과 일치하지 않아 재시도를 중단했습니다.");
      }
      const all = listStrategies();
      all.push(candidate);
      try {
        writeNewStrategyAndIndex(candidate, all);
      } catch (error) {
        if (strategyRuntimeIo.hasPath(targetFile)) throw new StrategyCreateIdempotencyOutcomeUnknownError();
        throw error;
      }
      existing = candidate;
    }

    if (receipt.state !== "completed") {
      try {
        writeAtomicText(receiptFile, JSON.stringify({ ...receipt, state: "completed" }));
      } catch {
        throw new StrategyCreateIdempotencyOutcomeUnknownError();
      }
    }
    return existing;
  });
}

function createStrategyUnlocked(
  input: StrategyCreateInput,
  allowIdempotencyId = false,
): StoredStrategyV1 {
  const now = new Date().toISOString();
  const params = mergeSafeParams(input.params ?? {});
  const paramsHash = computeParamsHash(params);
  const requestedId = input.id?.trim();
  if (requestedId) {
    assertSafeStrategyId(requestedId);
    if (isRetiredSafeId(requestedId)) {
      throw new StrategyValidationError("폐기된 기준 전략 ID는 생성할 수 없습니다.");
    }
    const reservedDemoId = requestedId.startsWith("demo_strategy_");
    const reservedIdempotencyId = allowIdempotencyId &&
      /^custom_idem_[a-f0-9]{64}$/.test(requestedId);
    if (!reservedDemoId && !reservedIdempotencyId) {
      throw new StrategyValidationError(
        "사용자 지정 전략 ID는 허용된 예약 네임스페이스만 사용할 수 있습니다.",
      );
    }
    if (getStrategyById(requestedId)) {
      throw new StrategyValidationError("이미 존재하는 전략 ID입니다.");
    }
  }
  const id =
    requestedId ??
    (() => {
      const existingIds = new Set(listStrategies().map((strategy) => strategy.id));
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const suffix = crypto.randomBytes(6).toString("hex");
        const candidate = `custom_${Date.now().toString(36)}_${suffix}`;
        assertSafeStrategyId(candidate);
        if (existingIds.has(candidate)) continue;
        // Ordinary reads intentionally do not adopt unindexed files. Still
        // avoid generating an identity whose canonical path is occupied by
        // an interrupted or otherwise unindexed record (including a symlink).
        try {
          fs.lstatSync(strategyFilePath(candidate));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return candidate;
          throw error;
        }
      }
      throw new StrategyValidationError(
        "고유한 전략 ID를 생성하지 못했습니다. 다시 시도해 주세요.",
      );
    })();
  assertSafeStrategyId(id);
  const summary = summariesFromParams(params);
  const strategyType = input.strategyType ?? "condition_builder";
  let definition = input.definition;
  if (definition) {
    definition = { ...definition, strategyId: id, strategyName: input.name, paramsHash, locked: false };
    const v = validateCanonicalDefinition(definition);
    if (!v.ok) throw new StrategyValidationError(v.errors.join(" · "));
  }
  const strategy: StoredStrategyV1 = {
    id,
    name: input.name,
    displayAlias: input.displayAlias ?? null,
    displayName: input.displayName ?? null,
    description: input.description ?? "사용자 생성 전략",
    type: strategyType === "condition_builder" ? "조건빌더" : "사용자",
    timeframe: input.timeframe ?? "15m",
    paramsHash,
    sourceParamsHash: input.sourceParamsHash,
    params,
    locked: false,
    sourceFile: null,
    sourceStatus: "user_created",
    paperActive: false,
    liveActive: false,
    liveEligible: false,
    createdAt: now,
    updatedAt: now,
    ownerUserId: input.ownerUserId?.trim() || null,
    schemaVersion: STRATEGY_SCHEMA_VERSION,
    strategyType,
    sourceStrategyId: null,
    version: "1.0.0",
    symbols: ["BTCUSDT"],
    longEnabled: true,
    shortEnabled: true,
    definition,
    ...summary
  };
  const parsedProvenance = parseStrategyExecutionProvenance(
    input.executionProvenance,
  );
  if (parsedProvenance.kind === "ok") {
    strategy.executionProvenance = parsedProvenance.value;
    if (input.executionProvenance && typeof input.executionProvenance === "object") {
      strategy.executionProvenance = {
        ...input.executionProvenance,
        ...parsedProvenance.value,
      };
    }
  }
  const canonicalStrategyHash = computeStrategyHash(storedToDefinition(strategy));
  if (input.strategyHash !== undefined && input.strategyHash !== canonicalStrategyHash) {
    throw new StrategyValidationError(
      "strategyHash가 canonical definition과 일치하지 않습니다.",
    );
  }
  strategy.strategyHash = canonicalStrategyHash;
  const all = listStrategies();
  all.push(strategy);
  writeNewStrategyAndIndex(strategy, all);
  return strategy;
}

export function createStrategy(input: StrategyCreateInput): StoredStrategyV1 {
  return withStrategyStoreWriteLock(() => createStrategyUnlocked(input));
}

function readStrategyCreateIdempotencyReceipt(file: string): StrategyCreateIdempotencyReceipt | null {
  if (!fs.existsSync(file)) return null;
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8")) as StrategyCreateIdempotencyReceipt;
    if (
      value?.version !== 1 ||
      typeof value.ownerUserId !== "string" || !value.ownerUserId ||
      !/^[a-f0-9]{64}$/.test(value.keyHash) ||
      !/^[a-f0-9]{64}$/.test(value.requestHash) ||
      !/^custom_idem_[a-f0-9]{64}$/.test(value.strategyId) ||
      !["reserved", "completed"].includes(value.state)
    ) throw new Error("invalid strategy create receipt");
    return value;
  } catch {
    throw new StrategyValidationError(
      "전략 생성 재시도 기록을 확인할 수 없어 중복 생성을 차단했습니다.",
    );
  }
}

function strategyMatchesCreateRequest(
  strategy: StoredStrategyV1,
  input: StrategyCreateInput,
  id: string,
): boolean {
  const params = mergeSafeParams(input.params ?? {});
  const paramsHash = computeParamsHash(params);
  const expectedDefinition = input.definition
    ? {
        ...input.definition,
        strategyId: id,
        strategyName: input.name,
        paramsHash,
        locked: false,
      }
    : undefined;
  const withoutDefinitionTimestamps = (definition: CanonicalStrategyDefinition | undefined) => {
    if (!definition) return null;
    return Object.fromEntries(
      Object.entries(definition).filter(([key]) => key !== "createdAt" && key !== "updatedAt"),
    );
  };
  const checks = {
    id: strategy.id === id,
    owner: strategy.ownerUserId === (input.ownerUserId?.trim() || null),
    name: strategy.name === input.name,
    description: strategy.description === (input.description ?? "사용자 생성 전략"),
    timeframe: strategy.timeframe === (input.timeframe ?? "15m"),
    type: strategy.strategyType === (input.strategyType ?? "condition_builder"),
    paramsHash: strategy.paramsHash === paramsHash,
    params: stableStrategyCreateValue(strategy.params) === stableStrategyCreateValue(params),
    definition: stableStrategyCreateValue(withoutDefinitionTimestamps(strategy.definition)) ===
      stableStrategyCreateValue(withoutDefinitionTimestamps(expectedDefinition)),
    strategyHash: strategy.strategyHash === computeStrategyHash(storedToDefinition(strategy)),
  };
  return Object.values(checks).every(Boolean);
}

/**
 * Create a strategy once per authenticated owner's request key. A reserved
 * identity is durable before record creation, so a lost acknowledgement can
 * replay the exact record; incomplete or conflicting state fails closed.
 */
export function createStrategyIdempotently(
  input: StrategyCreateInput,
  idempotencyKey: string,
  requestFingerprintInput: unknown = input,
): StoredStrategyV1 {
  const key = idempotencyKey.trim();
  const ownerUserId = input.ownerUserId?.trim();
  if (!ownerUserId) throw new StrategyValidationError("전략 생성 요청에는 인증된 소유자가 필요합니다.");
  if (!key || key.length > 200) throw new StrategyValidationError("전략 생성 요청 키가 유효하지 않습니다.");

  return withStrategyStoreWriteLock(() => {
    const keyHash = strategyCreateDigest(stableStrategyCreateValue([ownerUserId, key]));
    const requestHash = strategyCreateDigest(stableStrategyCreateValue({ ownerUserId, request: requestFingerprintInput }));
    const strategyId = `custom_idem_${keyHash}`;
    const root = strategyRuntimeIo.absolutePath(ROOT());
    const receiptDirectory = path.join(root, ".strategy-create-idempotency");
    const receiptFile = path.join(receiptDirectory, `${keyHash}.json`);
    if (!isPathInside(receiptFile, root)) {
      throw new StrategyValidationError("잘못된 전략 생성 요청 기록 경로입니다.");
    }

    let receipt = readStrategyCreateIdempotencyReceipt(receiptFile);
    if (receipt) {
      if (
        receipt.ownerUserId !== ownerUserId ||
        receipt.keyHash !== keyHash ||
        receipt.requestHash !== requestHash ||
        receipt.strategyId !== strategyId
      ) throw new StrategyCreateIdempotencyConflictError();
    } else {
      receipt = {
        version: 1,
        ownerUserId,
        keyHash,
        requestHash,
        strategyId,
        state: "reserved",
      };
      fs.mkdirSync(receiptDirectory, { recursive: true });
      writeAtomicText(receiptFile, JSON.stringify(receipt));
    }

    const targetFile = strategyFilePath(strategyId);
    let existing = getStrategyById(strategyId);
    if (!existing && receipt.state === "reserved" && strategyRuntimeIo.hasPath(targetFile)) {
      let candidate: StoredStrategyV1;
      try {
        candidate = JSON.parse(strategyRuntimeIo.readText(targetFile)) as StoredStrategyV1;
      } catch {
        throw new StrategyCreateIdempotencyOutcomeUnknownError();
      }
      if (!strategyMatchesCreateRequest(candidate, input, strategyId)) {
        throw new StrategyCreateIdempotencyConflictError(
          "전략 생성 예약과 저장 파일이 일치하지 않아 재시도를 중단했습니다.",
        );
      }

      // A process may stop after the exact reserved strategy file is durable
      // but before its index mirror is replaced. Recover only a complete file
      // that matches the owner/request-bound reservation, then read it back
      // through the authoritative store index before completing the receipt.
      const recovered = ensureStrategyStoreUnlocked().find((strategy) => strategy.id === strategyId);
      if (!recovered || !strategyMatchesCreateRequest(recovered, input, strategyId)) {
        throw new StrategyCreateIdempotencyOutcomeUnknownError();
      }
      existing = recovered;
    }
    if (existing) {
      if (!strategyMatchesCreateRequest(existing, input, strategyId)) {
        throw new StrategyCreateIdempotencyConflictError(
          "전략 생성 재시도 기록과 저장된 전략이 일치하지 않아 요청을 중단했습니다.",
        );
      }
      if (receipt.state !== "completed") {
        try {
          writeAtomicText(receiptFile, JSON.stringify({ ...receipt, state: "completed" }));
        } catch {
          throw new StrategyCreateIdempotencyOutcomeUnknownError();
        }
      }
      return existing;
    }

    if (receipt.state === "completed") {
      throw new StrategyValidationError(
        "완료된 전략 생성 요청의 저장 결과가 없어 재생성을 차단했습니다.",
      );
    }

    if (strategyRuntimeIo.hasPath(targetFile)) {
      throw new StrategyValidationError(
        "예약된 전략 ID의 저장 상태가 모호해 중복 생성을 차단했습니다.",
      );
    }

    reclaimStaleStrategyTargetTemps(targetFile);

    let created: StoredStrategyV1;
    try {
      created = createStrategyUnlocked({ ...input, id: strategyId }, true);
    } catch (error) {
      if (strategyRuntimeIo.hasPath(targetFile)) {
        throw new StrategyCreateIdempotencyOutcomeUnknownError();
      }
      throw error;
    }
    try {
      writeAtomicText(receiptFile, JSON.stringify({ ...receipt, state: "completed" }));
    } catch {
      throw new StrategyCreateIdempotencyOutcomeUnknownError();
    }
    return created;
  });
}

/**
 * Update editable display fields only. Never changes paramsHash / identity.
 */
type StrategyDisplayMetaPatch = {
  displayAlias?: string | null;
  displayName?: string | null;
  description?: string | null;
  /** Optional UI label; does not affect paramsHash. */
  name?: string | null;
};

/** Hash a rename idempotency tuple without persisting its raw key. */
export function strategyRenameOperationFingerprint(input: {
  ownerUserId: string;
  sessionId: string;
  strategyId: string;
  idempotencyKey: string;
  name: string;
}): string {
  return crypto.createHash("sha256").update(JSON.stringify([
    "strategy.rename",
    input.ownerUserId,
    input.sessionId,
    input.strategyId,
    input.idempotencyKey,
    input.name,
  ])).digest("hex");
}

/** Hash an approved archive/restore idempotency tuple without persisting its raw key. */
export function strategyLibraryArchiveOperationFingerprint(input: {
  ownerUserId: string;
  sessionId: string;
  strategyId: string;
  idempotencyKey: string;
  archived: boolean;
}): string {
  return crypto.createHash("sha256").update(JSON.stringify([
    "strategy.library_archive",
    input.ownerUserId,
    input.sessionId,
    input.strategyId,
    input.idempotencyKey,
    input.archived,
  ])).digest("hex");
}

function displayMetaPatchAlreadyApplied(
  current: StoredStrategyV1,
  patch: StrategyDisplayMetaPatch,
): boolean {
  if (Object.keys(patch).length === 0) return false;
  if (
    patch.displayAlias !== undefined &&
    (current.displayAlias ?? null) !== patch.displayAlias
  ) return false;
  if (
    patch.displayName !== undefined &&
    (current.displayName ?? null) !== patch.displayName
  ) return false;
  if (
    patch.description !== undefined && patch.description !== null &&
    current.description !== patch.description
  ) return false;
  const requestedName =
    typeof patch.name === "string" && patch.name.trim()
      ? patch.name.trim().slice(0, 120)
      : current.name;
  return current.name === requestedName;
}

function updateStrategyDisplayMetaUnlocked(
  id: string,
  patch: StrategyDisplayMetaPatch,
  expectedStrategyRevision?: string,
  operationFingerprint?: string,
  libraryArchiveOperation?: { archived: boolean; operationFingerprint: string },
): StoredStrategyV1 {
  assertSafeStrategyId(id);
  if (isRetiredSafeId(id)) {
    throw new StrategyValidationError(NO_SELECTED_STRATEGY);
  }
  const current = getStrategyById(id);
  if (!current) throw new StrategyValidationError("전략을 찾을 수 없습니다.");
  if (
    expectedStrategyRevision !== undefined &&
    computeStrategyRevision(current) !== expectedStrategyRevision
  ) {
    if (!current.locked && displayMetaPatchAlreadyApplied(current, patch)) return current;
    throw new StrategySaveConflictError();
  }
  if (current.locked) {
    throw new StrategyValidationError("잠긴 전략의 표시 이름은 변경할 수 없습니다.");
  }
  const nextAlias =
    patch.displayAlias !== undefined
      ? patch.displayAlias
      : (current.displayAlias ?? null);
  const nextDisplayName =
    patch.displayName !== undefined
      ? patch.displayName
      : (current.displayName ?? null);
  const nextName =
    typeof patch.name === "string" && patch.name.trim()
      ? patch.name.trim().slice(0, 120)
      : current.name;
  const at = new Date().toISOString();
  const audit = [...(current.renameAudit ?? [])];
  if ((current.displayAlias ?? null) !== nextAlias) {
    audit.push({
      at,
      from: current.displayAlias ?? null,
      to: nextAlias,
      field: "displayAlias",
    });
  }
  if ((current.displayName ?? null) !== nextDisplayName) {
    audit.push({
      at,
      from: current.displayName ?? null,
      to: nextDisplayName,
      field: "displayName",
    });
  }
  if (current.name !== nextName || operationFingerprint) {
    audit.push({
      at,
      from: current.name,
      to: nextName,
      field: "name",
      ...(operationFingerprint ? { operationFingerprint } : {}),
    });
  }
  const next: StoredStrategyV1 = {
    ...current,
    displayAlias: nextAlias,
    displayName: nextDisplayName,
    description:
      patch.description != null && patch.description !== undefined
        ? patch.description
        : current.description,
    name: nextName,
    renameAudit: audit.slice(-50),
    ...(libraryArchiveOperation ? {
      libraryArchiveAudit: [
        ...(current.libraryArchiveAudit ?? []),
        { at, ...libraryArchiveOperation },
      ].slice(-50),
    } : {}),
    // Identity fields frozen
    id: current.id,
    paramsHash: current.paramsHash,
    params: current.params,
    locked: false,
    updatedAt: at,
  };
  const all = listStrategies().map((s) => (s.id === id ? next : s));
  persistUpdatedStrategyAndIndex(next, all);
  return next;
}

export function updateStrategyDisplayMeta(
  id: string,
  patch: Parameters<typeof updateStrategyDisplayMetaUnlocked>[1],
  expectedStrategyRevision?: string,
  operationFingerprint?: string,
): StoredStrategyV1 {
  return withStrategyStoreWriteLock(() =>
    updateStrategyDisplayMetaUnlocked(id, patch, expectedStrategyRevision, operationFingerprint),
  );
}

/**
 * Toggle the customer-library archive marker using the latest description
 * under the same cross-process lock as the write, avoiding stale read/modify/
 * write races with concurrent description edits.
 */
export function setStrategyLibraryArchived(
  id: string,
  archived: boolean,
  operationFingerprint?: string,
): StoredStrategyV1 {
  return withStrategyStoreWriteLock(() => {
    const current = getStrategyById(id);
    if (!current) throw new StrategyValidationError("전략을 찾을 수 없습니다.");
    if (descriptionHasLibraryArchive(current.description) === archived && !operationFingerprint) return current;
    return updateStrategyDisplayMetaUnlocked(id, {
      description: applyLibraryArchiveTag(current.description, archived),
    }, undefined, undefined, operationFingerprint ? { archived, operationFingerprint } : undefined);
  });
}

/** Derive and persist the automatic alias from one locked strategy snapshot. */
export function regenerateStrategyAutoName(id: string): StoredStrategyV1 {
  return withStrategyStoreWriteLock(() => {
    const current = getStrategyById(id);
    if (!current) throw new StrategyValidationError("전략을 찾을 수 없습니다.");
    const automaticName = buildComboAwareStrategyName({
      params: current.params as unknown as Record<string, unknown>,
      symbol: current.symbols?.[0] ?? "BTCUSDT",
      timeframe: current.timeframe,
    });
    return updateStrategyDisplayMetaUnlocked(id, { displayAlias: automaticName });
  });
}

type StrategySavePatch = {
  name?: string;
  description?: string;
  timeframe?: StoredStrategyV1["timeframe"];
  params?: SafeV44Params;
  definition?: CanonicalStrategyDefinition;
  sourceParamsHash?: string;
  symbols?: string[];
  longEnabled?: boolean;
  shortEnabled?: boolean;
};

export class StrategySaveConflictError extends Error {
  constructor() {
    super("다른 곳에서 전략이 변경되어 저장하지 않았습니다. 최신 버전을 불러와 변경 내용을 다시 적용하세요.");
    this.name = "StrategySaveConflictError";
  }
}

export class StrategyWriteOutcomeUnknownError extends Error {
  constructor() {
    super("전략 내용은 저장됐을 수 있지만 목록 반영을 확인하지 못했습니다. 새로고침해 저장 상태를 확인하세요.");
    this.name = "StrategyWriteOutcomeUnknownError";
  }
}

function persistUpdatedStrategyAndIndex(
  strategy: StoredStrategyV1,
  strategies: StoredStrategy[],
): void {
  try {
    writeStrategyFile(strategy);
    writeIndex(strategies);
  } catch (error) {
    try {
      const persisted = JSON.parse(
        strategyRuntimeIo.readText(strategyFilePath(strategy.id)),
      ) as StoredStrategyV1;
      if (computeStrategyRevision(persisted) === computeStrategyRevision(strategy)) {
        throw new StrategyWriteOutcomeUnknownError();
      }
    } catch (inspectionError) {
      if (inspectionError instanceof StrategyWriteOutcomeUnknownError) throw inspectionError;
    }
    throw error;
  }
}

const STRATEGY_SAVE_PATCH_FIELDS = new Set([
  "name",
  "description",
  "timeframe",
  "params",
  "definition",
  "sourceParamsHash",
  "symbols",
  "longEnabled",
  "shortEnabled",
]);

function assertStrategySavePatchFields(patch: StrategySavePatch): void {
  const unsupported = Object.keys(patch).filter((key) => !STRATEGY_SAVE_PATCH_FIELDS.has(key));
  if (unsupported.length) {
    throw new StrategyValidationError(
      `전략 저장에서 변경할 수 없는 필드입니다: ${unsupported.sort().join(", ")}`,
    );
  }
}

function strategySavePatchAlreadyApplied(
  current: StoredStrategyV1,
  patch: StrategySavePatch,
): boolean {
  if (Object.keys(patch).length === 0) return false;
  try {
    assertStrategySavePatchFields(patch);
    if (patch.definition) {
      const definition = {
        ...patch.definition,
        strategyId: current.id,
        locked: false,
        sourceStrategyId: current.sourceStrategyId ?? null,
      };
      const validation = validateCanonicalDefinition(definition);
      if (!validation.ok) return false;
      const candidate: StoredStrategyV1 = {
        ...current,
        ...definitionToStoredPatch(definition, current),
        id: current.id,
        locked: false,
        updatedAt: current.updatedAt,
      };
      return computeStrategyRevision(candidate) === computeStrategyRevision(current);
    }

    const params = patch.params ? mergeSafeParams(patch.params) : current.params;
    const candidate: StoredStrategyV1 = {
      ...current,
      ...(patch.name === undefined ? {} : { name: patch.name }),
      ...(patch.description === undefined ? {} : { description: patch.description }),
      ...(patch.timeframe === undefined ? {} : { timeframe: patch.timeframe }),
      ...(patch.sourceParamsHash === undefined ? {} : { sourceParamsHash: patch.sourceParamsHash }),
      ...(patch.symbols === undefined ? {} : { symbols: [...patch.symbols] }),
      ...(patch.longEnabled === undefined ? {} : { longEnabled: patch.longEnabled }),
      ...(patch.shortEnabled === undefined ? {} : { shortEnabled: patch.shortEnabled }),
      id: current.id,
      locked: false,
      params,
      paramsHash: computeParamsHash(params),
      updatedAt: current.updatedAt,
      schemaVersion: STRATEGY_SCHEMA_VERSION,
      ...summariesFromParams(params),
    };
    candidate.strategyHash = computeStrategyHash(storedToDefinition(candidate));
    return computeStrategyRevision(candidate) === computeStrategyRevision(current);
  } catch {
    return false;
  }
}

function assertLiveActiveStrategyBehaviorUnchanged(
  current: StoredStrategyV1,
  next: StoredStrategyV1,
): void {
  if (
    current.liveActive &&
    (next.strategyHash !== current.strategyHash || next.paramsHash !== current.paramsHash)
  ) {
    throw new StrategyValidationError(
      "활성 실전 전략의 실행 정의는 직접 변경할 수 없습니다. 복사본을 편집한 뒤 별도 검토·승인 절차를 진행하세요.",
    );
  }
}

function saveStrategyUnlocked(
  id: string,
  patch: StrategySavePatch,
  expectedStrategyRevision?: string,
): StoredStrategyV1 {
  assertSafeStrategyId(id);
  if (isRetiredSafeId(id)) {
    throw new StrategyValidationError(NO_SELECTED_STRATEGY);
  }
  const current = getStrategyById(id);
  if (!current) throw new StrategyValidationError("전략을 찾을 수 없습니다.");
  if (expectedStrategyRevision !== undefined && computeStrategyRevision(current) !== expectedStrategyRevision) {
    // The record may have committed while index persistence failed. A stale
    // revision is acknowledged only when applying this exact valid patch to
    // the current record produces no change; conflicting edits still fail.
    if (!current.locked && strategySavePatchAlreadyApplied(current, patch)) return current;
    throw new StrategySaveConflictError();
  }
  if (current.locked) {
    throw new StrategyValidationError("잠긴 전략은 직접 저장할 수 없습니다.");
  }
  if (
    current.definition &&
    current.definition.schemaVersion !== STRATEGY_SCHEMA_VERSION
  ) {
    throw new StrategyValidationError(
      `지원하지 않는 전략 정의 버전은 덮어쓸 수 없습니다: ${String(current.definition.schemaVersion)}`,
    );
  }
  assertStrategySavePatchFields(patch);
  let nextDef = patch.definition;
  if (nextDef) {
    nextDef = { ...nextDef, strategyId: current.id, locked: false, sourceStrategyId: current.sourceStrategyId ?? null };
    const v = validateCanonicalDefinition(nextDef);
    if (!v.ok) throw new StrategyValidationError(v.errors.join(" · "));
    const mapped = definitionToStoredPatch(nextDef, current);
    const next: StoredStrategyV1 = {
      ...current,
      ...mapped,
      id: current.id,
      locked: false,
      updatedAt: new Date().toISOString()
    };
    assertLiveActiveStrategyBehaviorUnchanged(current, next);
    if (
      next.strategyHash !== current.strategyHash ||
      next.paramsHash !== current.paramsHash
    ) {
      assertNoPaperSessionOwnsStrategyIdentity(id);
    }
    const all = listStrategies().map((s) => (s.id === id ? next : s));
    persistUpdatedStrategyAndIndex(next, all);
    return next;
  }

  const params = patch.params ? mergeSafeParams(patch.params) : current.params;
  const paramsHash = computeParamsHash(params);
  const summary = summariesFromParams(params);
  const next: StoredStrategyV1 = {
    ...current,
    ...(patch.name === undefined ? {} : { name: patch.name }),
    ...(patch.description === undefined ? {} : { description: patch.description }),
    ...(patch.timeframe === undefined ? {} : { timeframe: patch.timeframe }),
    ...(patch.sourceParamsHash === undefined ? {} : { sourceParamsHash: patch.sourceParamsHash }),
    ...(patch.symbols === undefined ? {} : { symbols: [...patch.symbols] }),
    ...(patch.longEnabled === undefined ? {} : { longEnabled: patch.longEnabled }),
    ...(patch.shortEnabled === undefined ? {} : { shortEnabled: patch.shortEnabled }),
    id: current.id,
    locked: false,
    params,
    paramsHash,
    updatedAt: new Date().toISOString(),
    schemaVersion: STRATEGY_SCHEMA_VERSION,
    ...summary
  };
  next.strategyHash = computeStrategyHash(storedToDefinition(next));
  assertLiveActiveStrategyBehaviorUnchanged(current, next);
  if (
    next.strategyHash !== current.strategyHash ||
    next.paramsHash !== current.paramsHash
  ) {
    assertNoPaperSessionOwnsStrategyIdentity(id);
  }
  const all = listStrategies().map((s) => (s.id === id ? next : s));
  persistUpdatedStrategyAndIndex(next, all);
  return next;
}

function assertNoPaperSessionOwnsStrategyIdentity(strategyId: string): void {
  try {
    if (hasNonterminalPaperSessionForStrategy(strategyId)) {
      throw new StrategyValidationError(
        "모의매매 세션이 이 전략을 사용 중이거나 승인을 기다리고 있습니다. 세션을 중지한 뒤 조건을 변경하세요.",
      );
    }
  } catch (error) {
    if (error instanceof StrategyValidationError) throw error;
    throw new StrategyValidationError(
      "모의매매 세션 상태를 확인할 수 없어 전략 변경을 차단했습니다.",
    );
  }
}

export function saveStrategy(
  id: string,
  patch: StrategySavePatch,
  expectedStrategyRevision?: string,
): StoredStrategyV1 {
  return withStrategyStoreWriteLock(() => saveStrategyUnlocked(id, patch, expectedStrategyRevision));
}

function deleteStrategyUnlocked(id: string): void {
  assertSafeStrategyId(id);
  if (isRetiredSafeId(id)) {
    retireStoreSafeArtifact(strategyFilePath(id));
    writeIndex(listStrategies().filter((s) => !isRetiredSafeId(s.id)));
    return;
  }
  const current = getStrategyById(id);
  if (!current) throw new StrategyValidationError("전략을 찾을 수 없습니다.");
  if (current.locked) {
    throw new StrategyValidationError("잠긴 전략은 삭제할 수 없습니다.");
  }
  if (current.liveActive) {
    throw new StrategyValidationError(
      "실전 활성 전략은 삭제할 수 없습니다. 먼저 별도의 승인 절차로 실전 연결을 해제하세요.",
    );
  }
  assertNoPaperSessionOwnsStrategyIdentity(id);
  const file = strategyFilePath(id);
  assertDestructiveTargetAllowed(file);
  const strategySnapshot = strategyRuntimeIo.readText(file);
  const indexFile = INDEX();
  const indexSnapshot = strategyRuntimeIo.hasPath(indexFile)
    ? strategyRuntimeIo.readText(indexFile)
    : null;
  try {
    strategyRuntimeIo.removeFile(file);
    const all = listStrategies().filter((s) => s.id !== id);
    writeIndex(all);
  } catch (error) {
    const rollbackErrors: string[] = [];
    try {
      if (!strategyRuntimeIo.hasPath(file)) writeAtomicText(file, strategySnapshot);
    } catch (rollbackError) {
      rollbackErrors.push(
        rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
      );
    }
    try {
      const currentIndex = strategyRuntimeIo.hasPath(indexFile)
        ? strategyRuntimeIo.readText(indexFile)
        : null;
      if (currentIndex !== indexSnapshot) {
        if (indexSnapshot === null) {
          if (strategyRuntimeIo.hasPath(indexFile)) strategyRuntimeIo.removeFile(indexFile);
        } else {
          writeAtomicText(indexFile, indexSnapshot);
        }
      }
    } catch (rollbackError) {
      rollbackErrors.push(
        rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
      );
    }

    if (rollbackErrors.length > 0) {
      throw new StrategyValidationError(
        `전략 삭제에 실패했고 이전 상태 복구도 완료되지 않았습니다: ${rollbackErrors.join(" · ")}`,
      );
    }
    throw error;
  }
}

export function deleteStrategy(id: string): void {
  withStrategyStoreWriteLock(() => deleteStrategyUnlocked(id));
}

function writeNonSafeStrategyFiles(all: StoredStrategy[]): void {
  for (const s of all) {
    if (isRetiredSafeId(s.id)) continue;
    writeStrategyFile(s);
  }
}

function writePaperSelectionAtomically(all: StoredStrategy[]): void {
  const writable = all.filter((strategy) => !isRetiredSafeId(strategy.id));
  const snapshots = new Map(writable.map((strategy) => {
    const file = strategyFilePath(strategy.id);
    return [file, strategyRuntimeIo.readText(file)] as const;
  }));
  const indexFile = INDEX();
  const previousIndex = strategyRuntimeIo.hasPath(indexFile)
    ? strategyRuntimeIo.readText(indexFile)
    : null;
  const persisted: string[] = [];

  try {
    for (const strategy of writable) {
      writeStrategyFile(strategy);
      persisted.push(strategyFilePath(strategy.id));
    }
    writeIndex(all);
  } catch (error) {
    const rollbackErrors: string[] = [];
    for (const file of persisted.reverse()) {
      try {
        writeAtomicText(file, snapshots.get(file)!);
      } catch (rollbackError) {
        rollbackErrors.push(
          rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
        );
      }
    }

    try {
      const currentIndex = strategyRuntimeIo.hasPath(indexFile)
        ? strategyRuntimeIo.readText(indexFile)
        : null;
      if (currentIndex !== previousIndex) {
        if (previousIndex === null) {
          if (strategyRuntimeIo.hasPath(indexFile)) strategyRuntimeIo.removeFile(indexFile);
        } else {
          writeAtomicText(indexFile, previousIndex);
        }
      }
    } catch (rollbackError) {
      rollbackErrors.push(
        rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
      );
    }

    if (rollbackErrors.length > 0) {
      throw new StrategyValidationError(
        `모의매매 대상 변경에 실패했고 이전 상태 복구도 완료되지 않았습니다: ${rollbackErrors.join(" · ")}`,
      );
    }
    throw error;
  }
}

/** Persist Live target metadata as one recoverable record/index transaction. */
function writeLiveSelectionAtomically(all: StoredStrategy[]): void {
  const writable = all.filter((strategy) => !isRetiredSafeId(strategy.id));
  const snapshots = new Map(writable.map((strategy) => {
    const file = strategyFilePath(strategy.id);
    return [file, strategyRuntimeIo.readText(file)] as const;
  }));
  const indexFile = INDEX();
  const previousIndex = strategyRuntimeIo.hasPath(indexFile)
    ? strategyRuntimeIo.readText(indexFile)
    : null;
  const persisted: string[] = [];

  try {
    for (const strategy of writable) {
      writeStrategyFile(strategy);
      persisted.push(strategyFilePath(strategy.id));
    }
    writeIndex(all);
  } catch (error) {
    const rollbackErrors: string[] = [];
    for (const file of persisted.reverse()) {
      try {
        writeAtomicText(file, snapshots.get(file)!);
      } catch (rollbackError) {
        rollbackErrors.push(
          rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
        );
      }
    }

    try {
      const currentIndex = strategyRuntimeIo.hasPath(indexFile)
        ? strategyRuntimeIo.readText(indexFile)
        : null;
      if (currentIndex !== previousIndex) {
        if (previousIndex === null) {
          if (strategyRuntimeIo.hasPath(indexFile)) strategyRuntimeIo.removeFile(indexFile);
        } else {
          writeAtomicText(indexFile, previousIndex);
        }
      }
    } catch (rollbackError) {
      rollbackErrors.push(
        rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
      );
    }

    if (rollbackErrors.length > 0) {
      throw new StrategyValidationError(
        `실전 대상 변경에 실패했고 이전 상태 복구도 완료되지 않았습니다: ${rollbackErrors.join(" · ")}`,
      );
    }
    throw error;
  }
}

function setPaperActiveStrategyUnlocked(id: string): StoredStrategy {
  assertSafeStrategyId(id);
  const target = getStrategyById(id);
  if (!target) throw new StrategyValidationError("전략을 찾을 수 없습니다.");
  if (isTestStrategyRecord(target as StoredStrategyV1 & { testData?: boolean })) {
    throw new StrategyValidationError("테스트 전략은 모의 매매에 적용할 수 없습니다.");
  }
  if (target.timeframe === "unknown") {
    throw new StrategyValidationError("적용 시간봉이 확인되지 않아 모의 매매에 적용할 수 없습니다.");
  }
  if (target.definition) {
    const v = validateCanonicalDefinition(storedToDefinition(target));
    if (!v.ok) throw new StrategyValidationError(`설정 오류: ${v.errors.join(" · ")}`);
  }
  if (isRetiredSafeId(id)) {
    throw new StrategyValidationError(NO_SELECTED_STRATEGY);
  }
  const all = listStrategies().map((s) => ({
    ...s,
    paperActive: s.id === id && !isRetiredSafeId(s.id),
  }));
  writePaperSelectionAtomically(all);
  const active = all.find((s) => s.id === id);
  if (!active) throw new StrategyValidationError("전략을 찾을 수 없습니다.");
  return active;
}

export function setPaperActiveStrategy(id: string): StoredStrategy {
  return withStrategyStoreWriteLock(() => setPaperActiveStrategyUnlocked(id));
}

function setLiveActiveStrategyUnlocked(id: string): StoredStrategy {
  const active = getLiveActiveStrategy();
  if (active?.id === id) return active;
  const runtime = getRuntimeState();
  if (isLiveStartMutationReserved()) {
    throw new StrategyValidationError(
      "실전 시작 확인 중에는 실전 대상 전략을 변경할 수 없습니다.",
    );
  }
  if (runtime.running && runtime.mode === "LIVE") {
    throw new StrategyValidationError(
      "실전 실행 중에는 실전 대상 전략을 변경할 수 없습니다.",
    );
  }

  assertSafeStrategyId(id);
  const target = getStrategyById(id);
  if (!target) throw new StrategyValidationError("전략을 찾을 수 없습니다.");
  if (isDemoLiveBlocked(target)) {
    throw new StrategyValidationError(
      "데모 전략은 실전 거래 후보로 지정할 수 없습니다.",
    );
  }
  if (isTestStrategyRecord(target as StoredStrategyV1 & { testData?: boolean })) {
    throw new StrategyValidationError("테스트 전략은 실전 후보로 지정할 수 없습니다.");
  }
  if (target.timeframe === "unknown") {
    throw new StrategyValidationError("적용 시간봉이 확인되지 않아 실전 후보로 지정할 수 없습니다.");
  }
  if (target.definition) {
    const v = validateCanonicalDefinition(storedToDefinition(target));
    if (!v.ok) throw new StrategyValidationError(`설정 오류: ${v.errors.join(" · ")}`);
  }
  if (isRetiredSafeId(id)) {
    throw new StrategyValidationError(NO_SELECTED_STRATEGY);
  }
  const all = listStrategies().map((s) => ({
    ...s,
    liveActive: s.id === id && !isRetiredSafeId(s.id),
    liveEligible: s.id === id ? true : s.liveEligible
  }));
  writeLiveSelectionAtomically(all);
  return all.find((s) => s.id === id)!;
}

export function setLiveActiveStrategy(id: string): StoredStrategy {
  return withStrategyStoreWriteLock(() => setLiveActiveStrategyUnlocked(id));
}

/** Remove confirmed test/pollution strategy files. Empty store is valid. */
function purgeTestStrategiesUnlocked(): { removed: string[]; kept: string[] } {
  ensureDir();
  migrateRetiredSafeStore();
  const all = readAllStrategyFiles();
  const removed: string[] = [];
  const kept: StoredStrategyV1[] = [];
  for (const s of all) {
    if (isRetiredSafeId(s.id)) {
      retireStoreSafeArtifact(strategyFilePath(s.id));
      removed.push(s.id);
      continue;
    }
    if (isTestStrategyRecord(s as StoredStrategyV1 & { testData?: boolean })) {
      const file = strategyFilePath(s.id);
      assertDestructiveTargetAllowed(file);
      if (strategyRuntimeIo.hasPath(file)) strategyRuntimeIo.removeFile(file);
      removed.push(s.id);
    } else {
      kept.push(s);
    }
  }
  writeIndex(kept);
  return { removed, kept: kept.map((s) => s.id) };
}

export function purgeTestStrategies(): { removed: string[]; kept: string[] } {
  return withStrategyStoreWriteLock(purgeTestStrategiesUnlocked);
}

function updateStrategyLastBacktestUnlocked(
  id: string,
  stats: { totalReturn: number; mdd: number; trades: number; winRate: number }
): void {
  if (isRetiredSafeId(id)) return;
  const current = getStrategyById(id);
  if (!current) return;
  const next: StoredStrategy = {
    ...current,
    lastBacktest: { ...stats, at: new Date().toISOString() },
    updatedAt: new Date().toISOString()
  };
  const strategyPath = strategyFilePath(id);
  const previousStrategy = strategyRuntimeIo.readText(strategyPath);
  const previousIndex = strategyRuntimeIo.readText(INDEX());
  writeStrategyFile(next);
  try {
    writeIndex(listStrategies().map((s) => (s.id === id ? next : s)));
  } catch (error) {
    const rollbackErrors: string[] = [];
    try {
      writeAtomicText(strategyPath, previousStrategy);
    } catch (rollbackError) {
      rollbackErrors.push(
        rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
      );
    }
    try {
      writeAtomicText(INDEX(), previousIndex);
    } catch (rollbackError) {
      rollbackErrors.push(
        rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
      );
    }
    if (rollbackErrors.length > 0) {
      throw new StrategyValidationError(
        `백테스트 요약 저장에 실패했고 이전 상태 복구도 완료되지 않았습니다: ${rollbackErrors.join(" · ")}`,
      );
    }
    throw error;
  }
}

export function updateStrategyLastBacktest(
  id: string,
  stats: Parameters<typeof updateStrategyLastBacktestUnlocked>[1],
): void {
  withStrategyStoreWriteLock(() => updateStrategyLastBacktestUnlocked(id, stats));
}

export function getDefaultParams(): SafeV44Params {
  return { ...GENERIC_SEARCH_BASELINE_PARAMS };
}

export function validateStrategyById(
  id: string
): { ok: true; definition: CanonicalStrategyDefinition } | { ok: false; errors: string[] } {
  const s = getStrategyById(id);
  if (!s) return { ok: false, errors: ["전략을 찾을 수 없습니다."] };
  const def = storedToDefinition(s);
  const v = validateCanonicalDefinition(def);
  if (!v.ok) return v;
  return { ok: true, definition: def };
}

export function restoreCloneFromSource(id: string): StoredStrategyV1 {
  const clone = getStrategyById(id);
  if (!clone) throw new StrategyValidationError("전략을 찾을 수 없습니다.");
  if (clone.locked || isRetiredSafeId(clone.id)) {
    throw new StrategyValidationError("잠긴 전략은 복원할 수 없습니다.");
  }
  const sourceId = clone.sourceStrategyId;
  if (!sourceId || isRetiredSafeId(sourceId)) {
    throw new StrategyValidationError("원본 전략을 찾을 수 없습니다.");
  }
  const source = getStrategyById(sourceId);
  if (!source) throw new StrategyValidationError("원본 전략을 찾을 수 없습니다.");
  return saveStrategy(id, {
    params: { ...source.params },
    name: clone.name,
    description: `${source.name}에서 복원한 복사본`
  }, computeStrategyRevision(clone));
}
