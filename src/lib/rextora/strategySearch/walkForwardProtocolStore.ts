import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { strategySearchRoot } from "../storage/runtimePaths";
import { assertTestStoreIsNotProduction } from "../storage/testStoreGuard";
import { getSearchJob, type StrategySearchStoreOptions } from "./jobStore";
import { getSearchPlan } from "./searchPlan";
import { getJobExecutionProfile } from "./jobExecutionProfile";
import { assertStrategySearchJobId } from "./searchId";
import { resolveTimeframe } from "../data/timeframes";
import {
  isWalkForwardProtocolIntegrityValid,
  type WalkForwardProtocol,
} from "./walkForwardProtocol";

export class WalkForwardProtocolStoreError extends Error {
  constructor(
    readonly code:
      | "NOT_FOUND"
      | "OWNER_MISMATCH"
      | "INVALID_STATE"
      | "PROTOCOL_CONFLICT"
      | "PROTOCOL_CORRUPTED"
      | "PERSISTENCE_FAILURE",
    message: string = code,
  ) {
    super(message);
    this.name = "WalkForwardProtocolStoreError";
  }
}

function rootDir(options?: StrategySearchStoreOptions): string {
  return path.resolve(options?.rootDir ?? strategySearchRoot());
}

function protocolPath(jobId: string, options?: StrategySearchStoreOptions): string {
  assertStrategySearchJobId(jobId);
  return path.join(rootDir(options), "jobs", `${jobId}.walk-forward.json`);
}

function stableJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
  }
  throw new WalkForwardProtocolStoreError("PROTOCOL_CORRUPTED");
}

function tryFsyncDirectory(dir: string): void {
  try {
    const directoryFd = fs.openSync(dir, "r");
    try {
      fs.fsyncSync(directoryFd);
    } finally {
      fs.closeSync(directoryFd);
    }
  } catch {
    // Directory fsync is unavailable on some supported platforms.
  }
}

function readProtocol(jobId: string, options?: StrategySearchStoreOptions): WalkForwardProtocol | null {
  const target = protocolPath(jobId, options);
  if (!fs.existsSync(target)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(target, "utf8")) as WalkForwardProtocol;
    if (
      parsed.sourceJobId !== jobId ||
      !isWalkForwardProtocolIntegrityValid(parsed)
    ) {
      throw new WalkForwardProtocolStoreError("PROTOCOL_CORRUPTED");
    }
    return parsed;
  } catch (error) {
    if (error instanceof WalkForwardProtocolStoreError) throw error;
    throw new WalkForwardProtocolStoreError("PROTOCOL_CORRUPTED");
  }
}

/**
 * The protocol is immutable once reserved. A new reservation is accepted only
 * while its owner-scoped source job is still queued and has not evaluated a
 * candidate. Exact replay is idempotent even after the worker starts.
 */
export function saveWalkForwardProtocol(
  protocol: WalkForwardProtocol,
  options?: StrategySearchStoreOptions,
): WalkForwardProtocol {
  const target = protocolPath(protocol.sourceJobId, options);
  if (!isWalkForwardProtocolIntegrityValid(protocol)) {
    throw new WalkForwardProtocolStoreError("PROTOCOL_CORRUPTED");
  }
  const payload = JSON.stringify(protocol, null, 2);
  const existing = readProtocol(protocol.sourceJobId, options);
  if (existing) {
    if (
      existing.ownerUserId === protocol.ownerUserId &&
      stableJson(existing) === stableJson(protocol)
    ) return existing;
    throw new WalkForwardProtocolStoreError("PROTOCOL_CONFLICT");
  }

  const job = getSearchJob(protocol.sourceJobId, options);
  if (!job) throw new WalkForwardProtocolStoreError("NOT_FOUND");
  if (!job.ownerUserId || job.ownerUserId !== protocol.ownerUserId) {
    throw new WalkForwardProtocolStoreError("OWNER_MISMATCH");
  }
  if (
    job.status !== "queued" ||
    job.startedAt != null ||
    job.checkpoint.completedIterations !== 0
  ) {
    throw new WalkForwardProtocolStoreError("INVALID_STATE");
  }
  const firstTraining = protocol.folds[0]?.training;
  const firstTest = protocol.folds[0]?.test;
  const jobWindows = job.config.evaluationWindows;
  const sourcePlan = getSearchPlan(job.id, options);
  const sourceProfile = getJobExecutionProfile(job.id, options);
  const sourceReservation = sourceProfile?.heldOutValidationReservation;
  let normalizedTrainingEnd: number | null = null;
  try {
    const intervalMs = resolveTimeframe(job.config.timeframe).intervalMs;
    const sourceEnd = jobWindows[0]?.toOpenTime;
    if (Number.isSafeInteger(sourceEnd)) {
      normalizedTrainingEnd = Math.floor(sourceEnd! / intervalMs) * intervalMs;
    }
  } catch {
    normalizedTrainingEnd = null;
  }
  if (
    stableJson(job.config.symbols) !== stableJson(protocol.symbols) ||
    job.config.timeframe !== protocol.timeframe ||
    (job.config.maxIterations != null &&
      job.config.maxIterations < protocol.executionBudget.maxExperimentsPerFold) ||
    !sourcePlan ||
    sourcePlan.candidateBudget !== protocol.executionBudget.maxExperimentsPerFold ||
    sourcePlan.maxExperiments !== protocol.executionBudget.maxExperimentsPerFold ||
    sourcePlan.maxRuntimeMs !== protocol.executionBudget.maxRuntimeMsPerFold ||
    !sourceProfile ||
    sourceProfile.dataRef.availableFrom !== protocol.dataAvailable.fromOpenTime ||
    sourceProfile.dataRef.availableTo !== protocol.dataAvailable.toOpenTime ||
    sourceProfile.passPolicy.thresholds.minTradeCount !== protocol.acceptance.minimumTradesPerSymbolPerFold ||
    !sourceReservation ||
    sourceReservation.symbols.join("|") !== protocol.symbols.join("|") ||
    sourceReservation.timeframe !== protocol.timeframe ||
    sourceReservation.window.fromOpenTime !== firstTest?.fromOpenTime ||
    sourceReservation.window.toOpenTime !== firstTest?.toOpenTime ||
    !firstTraining ||
    jobWindows.length !== 1 ||
    jobWindows[0]?.fromOpenTime !== firstTraining.fromOpenTime ||
    normalizedTrainingEnd !== firstTraining.toOpenTime
  ) {
    throw new WalkForwardProtocolStoreError("INVALID_STATE", "protocol does not match source job inputs");
  }
  if (Date.parse(protocol.createdAt) > Date.now()) {
    throw new WalkForwardProtocolStoreError("INVALID_STATE");
  }

  const dir = path.dirname(target);
  assertTestStoreIsNotProduction(target);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmp, "wx", 0o600);
    fs.writeFileSync(fd, payload, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    try {
      fs.linkSync(tmp, target);
    } catch (error) {
      if (!error || typeof error !== "object" || !("code" in error) || error.code !== "EEXIST") {
        throw error;
      }
      const raced = readProtocol(protocol.sourceJobId, options);
      if (raced && raced.ownerUserId === protocol.ownerUserId && stableJson(raced) === stableJson(protocol)) {
        return raced;
      }
      throw new WalkForwardProtocolStoreError("PROTOCOL_CONFLICT");
    }
    tryFsyncDirectory(dir);
    const persisted = readProtocol(protocol.sourceJobId, options);
    if (!persisted || stableJson(persisted) !== stableJson(protocol)) {
      throw new WalkForwardProtocolStoreError("PERSISTENCE_FAILURE");
    }
    return persisted;
  } catch (error) {
    if (error instanceof WalkForwardProtocolStoreError) throw error;
    throw new WalkForwardProtocolStoreError("PERSISTENCE_FAILURE");
  } finally {
    if (fd != null) fs.closeSync(fd);
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // Orphan temp files are not treated as persisted protocols.
    }
  }
}

/** Cross-owner reads are indistinguishable from absent records. */
export function getWalkForwardProtocol(
  jobId: string,
  ownerUserId: string,
  options?: StrategySearchStoreOptions,
): WalkForwardProtocol | null {
  if (!ownerUserId.trim()) return null;
  const protocol = readProtocol(jobId, options);
  if (!protocol || protocol.ownerUserId !== ownerUserId) return null;
  return protocol;
}
