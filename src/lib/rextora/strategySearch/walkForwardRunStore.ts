import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { strategySearchRoot } from "../storage/runtimePaths";
import { assertTestStoreIsNotProduction } from "../storage/testStoreGuard";
import { writeDurableJsonPayload } from "./durableJsonWrite";
import type { StrategySearchStoreOptions } from "./jobStore";
import { assertStrategySearchJobId } from "./searchId";
import {
  getWalkForwardProtocol,
} from "./walkForwardProtocolStore";
import type { WalkForwardProtocol } from "./walkForwardProtocol";

export type WalkForwardFoldRunStatus =
  | "pending"
  | "searching"
  | "evaluating"
  | "evaluated"
  | "insufficient_evidence"
  | "no_candidate"
  | "failed";

export type WalkForwardRunStatus =
  | "queued"
  | "running"
  | "completed"
  | "insufficient_evidence"
  | "no_recommendation"
  | "failed";

export interface WalkForwardFoldRun {
  foldId: string;
  status: WalkForwardFoldRunStatus;
  searchJobId: string | null;
  candidateEvidenceRef: string | null;
  paramsHash: string | null;
  holdoutEvidenceRef: string | null;
  sampleSufficient: boolean | null;
  riskCriteriaPassed: boolean | null;
  failureCode: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface WalkForwardRunState {
  schemaVersion: 1;
  runId: string;
  sourceJobId: string;
  protocolId: string;
  ownerUserId: string;
  status: WalkForwardRunStatus;
  currentFoldIndex: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
  folds: WalkForwardFoldRun[];
  recommendationEligible: false;
  integritySha256: string;
}

export class WalkForwardRunStoreError extends Error {
  constructor(
    readonly code:
      | "NOT_FOUND"
      | "OWNER_MISMATCH"
      | "PROTOCOL_MISSING"
      | "INVALID_TRANSITION"
      | "STALE_LOCK"
      | "RUN_ACTIVE"
      | "RUN_CORRUPTED"
      | "PERSISTENCE_FAILURE",
    message = code,
  ) {
    super(message);
    this.name = "WalkForwardRunStoreError";
  }
}

function rootDir(options?: StrategySearchStoreOptions): string {
  return path.resolve(options?.rootDir ?? strategySearchRoot());
}

function statePath(jobId: string, options?: StrategySearchStoreOptions): string {
  assertStrategySearchJobId(jobId);
  return path.join(rootDir(options), "jobs", `${jobId}.walk-forward-run.json`);
}

function lockPath(jobId: string, options?: StrategySearchStoreOptions): string {
  return `${statePath(jobId, options)}.lock`;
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
  throw new WalkForwardRunStoreError("RUN_CORRUPTED");
}

function integrityFor(state: Omit<WalkForwardRunState, "integritySha256">): string {
  return crypto.createHash("sha256").update(stableJson(state)).digest("hex");
}

function withIntegrity(
  state: Omit<WalkForwardRunState, "integritySha256">,
): WalkForwardRunState {
  return { ...state, integritySha256: integrityFor(state) };
}

function readState(jobId: string, options?: StrategySearchStoreOptions): WalkForwardRunState | null {
  const target = statePath(jobId, options);
  if (!fs.existsSync(target)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(target, "utf8")) as WalkForwardRunState;
    const { integritySha256, ...body } = parsed;
    if (
      parsed.schemaVersion !== 1 ||
      parsed.sourceJobId !== jobId ||
      parsed.recommendationEligible !== false ||
      !/^[a-f0-9]{64}$/.test(integritySha256) ||
      integrityFor(body) !== integritySha256 ||
      !Array.isArray(parsed.folds) ||
      parsed.folds.some((fold) =>
        !["pending", "searching", "evaluating", "evaluated", "insufficient_evidence", "no_candidate", "failed"].includes(fold.status),
      )
    ) {
      throw new WalkForwardRunStoreError("RUN_CORRUPTED");
    }
    return parsed;
  } catch (error) {
    if (error instanceof WalkForwardRunStoreError) throw error;
    throw new WalkForwardRunStoreError("RUN_CORRUPTED");
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !!error && typeof error === "object" && "code" in error && error.code === "EPERM";
  }
}

function withRunLock<T>(
  jobId: string,
  options: StrategySearchStoreOptions | undefined,
  fn: () => T,
): T {
  const target = lockPath(jobId, options);
  assertTestStoreIsNotProduction(target);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const token = crypto.randomUUID();
  const create = () => {
    const fd = fs.openSync(target, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token }), "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  };
  try {
    create();
  } catch (error) {
    if (!error || typeof error !== "object" || !("code" in error) || error.code !== "EEXIST") throw error;
    try {
      const lock = JSON.parse(fs.readFileSync(target, "utf8")) as { pid?: unknown };
      if (typeof lock.pid !== "number" || !Number.isInteger(lock.pid) || isProcessAlive(lock.pid)) {
        throw new WalkForwardRunStoreError("STALE_LOCK");
      }
    } catch (readError) {
      if (readError instanceof WalkForwardRunStoreError) throw readError;
      throw new WalkForwardRunStoreError("STALE_LOCK");
    }
    fs.unlinkSync(target);
    try {
      create();
    } catch {
      throw new WalkForwardRunStoreError("STALE_LOCK");
    }
  }
  try {
    return fn();
  } finally {
    try {
      const lock = JSON.parse(fs.readFileSync(target, "utf8")) as { token?: unknown };
      if (lock.token === token) fs.unlinkSync(target);
    } catch {
      // A damaged lock is kept for explicit recovery; never delete an unknown owner.
    }
  }
}

function persist(state: Omit<WalkForwardRunState, "integritySha256">, options?: StrategySearchStoreOptions): WalkForwardRunState {
  const body = Object.fromEntries(
    Object.entries(state).filter(([key]) => key !== "integritySha256"),
  ) as Omit<WalkForwardRunState, "integritySha256">;
  const value = withIntegrity(body);
  const target = statePath(value.sourceJobId, options);
  assertTestStoreIsNotProduction(target);
  try {
    writeDurableJsonPayload(target, JSON.stringify(value, null, 2));
    const readBack = readState(value.sourceJobId, options);
    if (!readBack || readBack.integritySha256 !== value.integritySha256) {
      throw new WalkForwardRunStoreError("PERSISTENCE_FAILURE");
    }
    return readBack;
  } catch (error) {
    if (error instanceof WalkForwardRunStoreError) throw error;
    throw new WalkForwardRunStoreError("PERSISTENCE_FAILURE");
  }
}

function requireOwnedProtocol(
  jobId: string,
  ownerUserId: string,
  options?: StrategySearchStoreOptions,
): WalkForwardProtocol {
  const protocol = getWalkForwardProtocol(jobId, ownerUserId, options);
  if (!protocol) throw new WalkForwardRunStoreError("PROTOCOL_MISSING");
  return protocol;
}

/** Serialize one run's setup/recovery work without holding a lock across awaits. */
export function withWalkForwardRunLock<T>(
  jobId: string,
  ownerUserId: string,
  options: StrategySearchStoreOptions | undefined,
  work: () => T,
): T {
  requireOwnedProtocol(jobId, ownerUserId, options);
  return withRunLock(jobId, options, () => {
    const state = readState(jobId, options);
    if (!state || state.ownerUserId !== ownerUserId) {
      throw new WalkForwardRunStoreError("NOT_FOUND");
    }
    return work();
  });
}

/** Serialize source-job deletion against walk-forward state transitions. */
export function withWalkForwardRunDeletionLock<T>(
  jobId: string,
  options: StrategySearchStoreOptions | undefined,
  work: () => T,
): T {
  return withRunLock(jobId, options, () => {
    const state = readState(jobId, options);
    if (state && (state.status === "queued" || state.status === "running")) {
      throw new WalkForwardRunStoreError("RUN_ACTIVE");
    }
    return work();
  });
}

function deriveOverallStatus(folds: WalkForwardFoldRun[]): WalkForwardRunStatus {
  if (folds.some((fold) => fold.status === "failed")) return "failed";
  if (folds.some((fold) => fold.status === "searching" || fold.status === "evaluating")) return "running";
  if (folds.some((fold) => fold.status === "pending")) {
    return folds.some((fold) => fold.status !== "pending") ? "running" : "queued";
  }
  if (folds.some((fold) => fold.status === "insufficient_evidence")) return "insufficient_evidence";
  if (
    folds.some((fold) => fold.status === "no_candidate") ||
    folds.some((fold) => fold.riskCriteriaPassed === false)
  ) return "no_recommendation";
  return "completed";
}

export function initializeWalkForwardRun(
  jobId: string,
  ownerUserId: string,
  options?: StrategySearchStoreOptions,
  now = new Date().toISOString(),
): WalkForwardRunState {
  return withRunLock(jobId, options, () => {
    const protocol = requireOwnedProtocol(jobId, ownerUserId, options);
    const existing = readState(jobId, options);
    if (existing) {
      if (existing.ownerUserId !== ownerUserId || existing.protocolId !== protocol.protocolId) {
        throw new WalkForwardRunStoreError("OWNER_MISMATCH");
      }
      return existing;
    }
    const state = {
      schemaVersion: 1 as const,
      runId: `${protocol.protocolId}:run-1`,
      sourceJobId: jobId,
      protocolId: protocol.protocolId,
      ownerUserId,
      status: "queued" as const,
      currentFoldIndex: 0,
      revision: 1,
      createdAt: now,
      updatedAt: now,
      folds: protocol.folds.map((fold) => ({
        foldId: fold.id,
        status: "pending" as const,
        searchJobId: null,
        candidateEvidenceRef: null,
        paramsHash: null,
        holdoutEvidenceRef: null,
        sampleSufficient: null,
        riskCriteriaPassed: null,
        failureCode: null,
        startedAt: null,
        finishedAt: null,
      })),
      recommendationEligible: false as const,
    };
    return persist(state, options);
  });
}

export function getWalkForwardRunState(
  jobId: string,
  ownerUserId: string,
  options?: StrategySearchStoreOptions,
): WalkForwardRunState | null {
  if (!ownerUserId.trim()) return null;
  const state = readState(jobId, options);
  return state?.ownerUserId === ownerUserId ? state : null;
}

export function beginWalkForwardFold(
  jobId: string,
  ownerUserId: string,
  foldIndex: number,
  searchJobId: string,
  options?: StrategySearchStoreOptions,
  now = new Date().toISOString(),
): WalkForwardRunState {
  requireOwnedProtocol(jobId, ownerUserId, options);
  assertStrategySearchJobId(searchJobId);
  return withRunLock(jobId, options, () => {
    const current = readState(jobId, options);
    if (!current || current.ownerUserId !== ownerUserId) throw new WalkForwardRunStoreError("NOT_FOUND");
    const fold = current.folds[foldIndex];
    if (!fold || foldIndex !== current.currentFoldIndex) throw new WalkForwardRunStoreError("INVALID_TRANSITION");
    if (fold.status === "searching" && fold.searchJobId === searchJobId) return current;
    if (fold.status !== "pending") throw new WalkForwardRunStoreError("INVALID_TRANSITION");
    const folds = current.folds.map((item, index) => index === foldIndex
      ? { ...item, status: "searching" as const, searchJobId, startedAt: now }
      : item);
    return persist({
      ...current,
      status: "running",
      revision: current.revision + 1,
      updatedAt: now,
      folds,
    }, options);
  });
}

export function markWalkForwardFoldEvaluating(
  jobId: string,
  ownerUserId: string,
  foldIndex: number,
  candidateEvidenceRef: string,
  paramsHash: string,
  options?: StrategySearchStoreOptions,
  now = new Date().toISOString(),
): WalkForwardRunState {
  requireOwnedProtocol(jobId, ownerUserId, options);
  return withRunLock(jobId, options, () => {
    const current = readState(jobId, options);
    const fold = current?.folds[foldIndex];
    if (!current || current.ownerUserId !== ownerUserId || !fold || foldIndex !== current.currentFoldIndex || !fold.searchJobId) {
      throw new WalkForwardRunStoreError("INVALID_TRANSITION");
    }
    if (
      fold.status === "evaluating" &&
      fold.candidateEvidenceRef === candidateEvidenceRef &&
      fold.paramsHash === paramsHash
    ) return current;
    if (fold.status !== "searching" || !candidateEvidenceRef.trim() || !paramsHash.trim()) {
      throw new WalkForwardRunStoreError("INVALID_TRANSITION");
    }
    const folds = current.folds.map((item, index) => index === foldIndex
      ? { ...item, status: "evaluating" as const, candidateEvidenceRef, paramsHash }
      : item);
    return persist({
      ...current,
      revision: current.revision + 1,
      updatedAt: now,
      folds,
    }, options);
  });
}

export function finishWalkForwardFold(
  jobId: string,
  ownerUserId: string,
  foldIndex: number,
  result: {
    status: "evaluated" | "insufficient_evidence" | "no_candidate" | "failed";
    holdoutEvidenceRef?: string | null;
    sampleSufficient?: boolean | null;
    riskCriteriaPassed?: boolean | null;
    failureCode?: string | null;
  },
  options?: StrategySearchStoreOptions,
  now = new Date().toISOString(),
): WalkForwardRunState {
  requireOwnedProtocol(jobId, ownerUserId, options);
  return withRunLock(jobId, options, () => {
    const current = readState(jobId, options);
    const fold = current?.folds[foldIndex];
    if (!current || current.ownerUserId !== ownerUserId || !fold || foldIndex !== current.currentFoldIndex) {
      throw new WalkForwardRunStoreError("INVALID_TRANSITION");
    }
    const alreadyTerminal = ["evaluated", "insufficient_evidence", "no_candidate", "failed"].includes(fold.status);
    if (alreadyTerminal) {
      const same = fold.status === result.status &&
        fold.holdoutEvidenceRef === (result.holdoutEvidenceRef ?? null) &&
        fold.sampleSufficient === (result.sampleSufficient ?? null) &&
        fold.riskCriteriaPassed === (result.riskCriteriaPassed ?? null) &&
        fold.failureCode === (result.failureCode ?? null);
      if (same) return current;
      throw new WalkForwardRunStoreError("INVALID_TRANSITION");
    }
    if (result.status === "evaluated" || result.status === "insufficient_evidence") {
      if (fold.status !== "evaluating" || !fold.candidateEvidenceRef || !fold.paramsHash || !result.holdoutEvidenceRef) {
        throw new WalkForwardRunStoreError("INVALID_TRANSITION");
      }
      if (
        typeof result.sampleSufficient !== "boolean" ||
        typeof result.riskCriteriaPassed !== "boolean" ||
        (result.status === "insufficient_evidence" && result.sampleSufficient !== false)
      ) {
        throw new WalkForwardRunStoreError("INVALID_TRANSITION");
      }
    } else if (fold.status !== "searching" && fold.status !== "evaluating") {
      throw new WalkForwardRunStoreError("INVALID_TRANSITION");
    }
    const folds = current.folds.map((item, index) => index === foldIndex
      ? {
          ...item,
          status: result.status,
          holdoutEvidenceRef: result.holdoutEvidenceRef ?? null,
          sampleSufficient: result.sampleSufficient ?? null,
          riskCriteriaPassed: result.riskCriteriaPassed ?? null,
          failureCode: result.failureCode ?? null,
          finishedAt: now,
        }
      : item);
    const nextFoldIndex = result.status === "failed" ? foldIndex : Math.min(foldIndex + 1, folds.length - 1);
    return persist({
      ...current,
      status: deriveOverallStatus(folds),
      currentFoldIndex: nextFoldIndex,
      revision: current.revision + 1,
      updatedAt: now,
      folds,
    }, options);
  });
}
