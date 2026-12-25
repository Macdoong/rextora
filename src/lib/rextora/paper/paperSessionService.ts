/**
 * Canonical Paper Session Service — single commercial write path.
 *
 * AUTHORITATIVE: persisted PaperSession (paperSessionStore)
 * EXECUTOR: botRuntime / safePaperLoop (never owns session truth)
 * REGISTRY: paperActive is eligibility/policy only — never overrides session status
 *
 * All UI/API/Agent Paper lifecycle actions must call this service.
 */

import {
  activatePaperSession,
  assertPaperSessionIdUnpersisted,
  assertPaperStrategyExecutionSupported,
  assertSessionIdMatch,
  assertSessionStrategyMatch,
  failPaperSessionIfCurrentActiveVersion,
  haltPaperSessionForRisk,
  getCurrentPaperSession,
  getExecutablePaperSession,
  getPaperSession,
  getPaperSessionIndexOwner,
  ensurePaperSessionIndexed,
  listPaperSessions,
  listPaperSessionIndexOwners,
  listPersistedPaperSessions,
  markPaperSessionReady,
  migratePaperSessionRecord,
  pausePaperSession,
  preparePaperSession,
  recoverExactPreparedPaperSessionTemp,
  PaperSessionError,
  resumePaperSession,
  stopPaperSession,
  touchPaperSessionHeartbeat,
  withPaperSessionStoreWriteLock,
  withPaperSessionStoreWriteLockAsync,
  type PaperSession,
  type PaperSessionStoreOptions,
  type PreparePaperSessionInput,
  DEFAULT_VIRTUAL_BALANCE,
} from "./paperSessionStore";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { getStrategyById } from "../strategy/strategyStore";
import { recordPersistedPaperRiskHalt } from "./paperOperatorActivityRecovery";
import {
  resolveStoredStrategyKind,
  type StoredStrategy,
} from "../strategy/strategyTypes";
import { computeParamsHash } from "../strategy/strategyHash";
import {
  parseStrategyExecutionProvenance,
} from "../strategy/strategyExecutionProvenance";
import { getJobExecutionProfile } from "../strategySearch/jobExecutionProfile";
import { ENGINE_COST_MODEL_SAFE } from "../strategySearch/researchEvaluationIdentity";
import { getSavedBacktest } from "../backtest/backtestStore";
import { createConditionBuilderPaperCostSnapshot } from "./conditionBuilderPaperCostModel";
import { normalizePaperDrawdownDeviationAlertThresholdPct } from "./paperRiskPolicy";
import {
  canExecuteStoredStrategy,
  canReadOwnedResource,
  legacyOwnershipMarker,
  normalizeOwnerUserId,
  type ResourceActor,
} from "../auth/searchResourceAccess";
import {
  attachResolvedPaperSessionOwner,
  canActorAccessPaperSession,
  classifyPaperSessionAccess,
  resolvePaperSessionOwnership,
  type PaperSessionOwnershipStatus,
} from "./paperSessionOwnership";
import { paperSessionsRootDefault } from "../storage/runtimePaths";
import {
  getSearchJob,
  getSearchTrial,
} from "../strategySearch/jobStore";
import { buildResearchResultsSummary } from "../strategySearch/researchResultsSummary";
import { getRuntimeState } from "../runtimeState";

export {
  PaperSessionError,
  migratePaperSessionRecord,
  haltPaperSessionForRisk,
  paperSessionCapitalUsdt,
  paperSessionOperatorView,
  type PaperSession,
  type PaperSessionStatus,
  type PreparePaperSessionInput,
} from "./paperSessionStore";

export type PaperSessionServiceOptions = PaperSessionStoreOptions & {
  /** When false, do not start/stop botRuntime (unit tests). Default true. */
  manageExecutor?: boolean;
  /** Authenticated server-side actor. Never populate from client request fields. */
  actor?: ResourceActor;
};

function assertSessionOwner(
  session: PaperSession,
  options: PaperSessionServiceOptions | undefined,
  operation: "read" | "write",
): void {
  if (!options?.actor) return;
  const indexOwnerUserId = getPaperSessionIndexOwner(session.id, options);
  const accessClass = classifyPaperSessionAccess(options.actor, session, {
    indexOwnerUserId,
  });
  if (accessClass === "owner") {
    if (operation === "write") {
      const authoritativeOwner =
        normalizeOwnerUserId(session.ownerUserId) ??
        normalizeOwnerUserId(indexOwnerUserId);
      if (authoritativeOwner !== options.actor.userId) {
        throw new PaperSessionError("Paper session not found", "NOT_FOUND");
      }
    }
    return;
  }
  if (accessClass === "ownership_unverified") {
    throw new PaperSessionError(
      "기존 모의매매 기록의 소유자가 확인되지 않아 접근이 차단되었습니다.",
      "OWNERSHIP_UNVERIFIED",
    );
  }
  throw new PaperSessionError("Paper session not found", "NOT_FOUND");
}

type DirectPaperStartReceipt = {
  version: 1;
  ownerId: string | null;
  keyHash: string;
  requestHash: string;
  state: "in_flight" | "completed";
  sessionId: string | null;
  createdAt: string;
  completedAt: string | null;
};

type DirectPaperStartClaim =
  | { kind: "claimed"; file: string; receipt: DirectPaperStartReceipt }
  | { kind: "in_flight"; file?: string; receipt?: DirectPaperStartReceipt }
  | { kind: "completed"; sessionId: string; receipt: DirectPaperStartReceipt };

type PaperLifecycleAction = "approveAndStart" | "pause" | "resume" | "stop";
type PaperLifecycleReceipt = {
  version: 1;
  action: PaperLifecycleAction;
  ownerHash: string;
  keyHash: string;
  requestHash: string;
  sessionId: string;
  sourceStatus: PaperSession["status"];
  sourceVersion: number;
  targetStatus: PaperSession["status"];
  expectedVersion: number;
  state: "in_flight" | "transitioned" | "completed";
  resultVersion: number | null;
  createdAt: string;
  completedAt: string | null;
};

type PaperLifecycleTransition = {
  session: PaperSession;
  receipt: PaperLifecycleReceipt | null;
  replayed: boolean;
  completed: boolean;
};

function stablePaperStartValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stablePaperStartValue).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stablePaperStartValue(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function paperStartDigest(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function directPaperRequestKeyHash(
  operation: "prepare" | "start",
  ownerId: string | null,
  key: string,
): string {
  return paperStartDigest(stablePaperStartValue(
    operation === "start" ? [ownerId, key] : [operation, ownerId, key],
  ));
}

function paperLifecycleReceiptPath(
  options: PaperSessionServiceOptions | undefined,
  action: PaperLifecycleAction,
  keyHash: string,
): string {
  const root = path.resolve(
    options?.rootDir ?? process.env.REXTORA_PAPER_SESSIONS_DIR ?? paperSessionsRootDefault(),
  );
  return path.join(root, "lifecycle-idempotency", action, `${keyHash}.json`);
}

function readPaperLifecycleReceipt(file: string): PaperLifecycleReceipt | null {
  if (!fs.existsSync(file)) return null;
  try {
    const receipt = JSON.parse(fs.readFileSync(file, "utf8")) as PaperLifecycleReceipt;
    const validStatuses: PaperSession["status"][] = [
      "pending_approval", "ready", "active", "paused", "risk_halted", "stopped", "failed",
    ];
    const expectedTargets: Record<PaperLifecycleAction, PaperSession["status"]> = {
      approveAndStart: "active",
      pause: "paused",
      resume: "active",
      stop: "stopped",
    };
    if (
      receipt?.version !== 1 ||
      !["approveAndStart", "pause", "resume", "stop"].includes(receipt.action) ||
      !/^[a-f0-9]{64}$/.test(receipt.ownerHash) ||
      !/^[a-f0-9]{64}$/.test(receipt.keyHash) ||
      !/^[a-f0-9]{64}$/.test(receipt.requestHash) ||
      typeof receipt.sessionId !== "string" || !receipt.sessionId ||
      !validStatuses.includes(receipt.sourceStatus) ||
      !validStatuses.includes(receipt.targetStatus) ||
      receipt.targetStatus !== expectedTargets[receipt.action] ||
      !Number.isSafeInteger(receipt.sourceVersion) ||
      !Number.isSafeInteger(receipt.expectedVersion) ||
      receipt.expectedVersion <= receipt.sourceVersion ||
      !["in_flight", "transitioned", "completed"].includes(receipt.state) ||
      (receipt.resultVersion !== null &&
        (!Number.isSafeInteger(receipt.resultVersion) || receipt.resultVersion <= receipt.sourceVersion)) ||
      ((receipt.state === "in_flight") !== (receipt.resultVersion === null)) ||
      (receipt.state === "completed" && typeof receipt.completedAt !== "string")
    ) throw new Error("invalid Paper lifecycle receipt");
    return receipt;
  } catch {
    throw new PaperSessionError(
      "Paper lifecycle 멱등성 기록을 확인할 수 없어 중복 실행을 차단했습니다.",
      "IDEMPOTENCY_OUTCOME_UNKNOWN",
    );
  }
}

function writePaperLifecycleReceipt(file: string, receipt: PaperLifecycleReceipt): void {
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  let fd: number | null = null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fd = fs.openSync(temporary, "wx", 0o600);
    fs.writeFileSync(fd, JSON.stringify(receipt), "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(temporary, file);
    cleanupSupersededPaperLifecycleReceiptTemps(file, receipt);
  } catch (error) {
    if (fd !== null) fs.closeSync(fd);
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    throw error;
  }
}

/**
 * Remove only interrupted sibling writes that are fully superseded by the
 * canonical receipt just committed. Newer or identity-mismatched temps are
 * retained for explicit fail-closed inspection.
 */
function cleanupSupersededPaperLifecycleReceiptTemps(
  file: string,
  canonical: PaperLifecycleReceipt,
): void {
  const stateOrder: Record<PaperLifecycleReceipt["state"], number> = {
    in_flight: 0,
    transitioned: 1,
    completed: 2,
  };
  const directory = path.dirname(file);
  const prefix = `${path.basename(file)}.`;
  let names: string[];
  try {
    names = fs.readdirSync(directory).filter((name) => name.startsWith(prefix) && name.endsWith(".tmp"));
  } catch {
    return;
  }
  for (const name of names) {
    const candidatePath = path.join(directory, name);
    try {
      const candidate = JSON.parse(fs.readFileSync(candidatePath, "utf8")) as Partial<PaperLifecycleReceipt>;
      const sameIdentity = candidate.version === canonical.version &&
        candidate.action === canonical.action &&
        candidate.ownerHash === canonical.ownerHash &&
        candidate.keyHash === canonical.keyHash &&
        candidate.requestHash === canonical.requestHash &&
        candidate.sessionId === canonical.sessionId &&
        candidate.sourceStatus === canonical.sourceStatus &&
        candidate.sourceVersion === canonical.sourceVersion &&
        candidate.targetStatus === canonical.targetStatus &&
        candidate.expectedVersion === canonical.expectedVersion;
      if (
        sameIdentity &&
        typeof candidate.state === "string" &&
        candidate.state in stateOrder &&
        stateOrder[candidate.state as PaperLifecycleReceipt["state"]] <= stateOrder[canonical.state]
      ) {
        fs.unlinkSync(candidatePath);
      }
    } catch {
      // Corrupt or concurrently changing files are not ours to discard.
    }
  }
}

/** Persist the exact requested lifecycle transition before touching the executor. */
function applyPaperLifecycleTransition(input: {
  action: PaperLifecycleAction;
  sessionId: string;
  strategyId?: string;
  idempotencyKey?: string;
  stopReason?: string;
  options?: PaperSessionServiceOptions;
  targetStatus: PaperSession["status"];
  transition: (session: PaperSession) => PaperSession;
}): PaperLifecycleTransition {
  return withPaperSessionStoreWriteLock(input.options, () => {
    const session = getPaperSession(input.sessionId, input.options);
    if (!session) throw new PaperSessionError(`session not found: ${input.sessionId}`, "NOT_FOUND");
    assertSessionOwner(session, input.options, "write");
    assertSessionIdMatch(session, input.sessionId);
    if (input.strategyId) assertSessionStrategyMatch(session, input.strategyId);

    const key = input.idempotencyKey?.trim();
    if (!key) {
      return {
        session: input.transition(session),
        receipt: null,
        replayed: false,
        completed: false,
      };
    }

    const ownerId = input.options?.actor?.userId ?? session.ownerUserId ?? null;
    const ownerHash = paperStartDigest(ownerId ?? "anonymous");
    const keyHash = paperStartDigest(stablePaperStartValue([ownerHash, input.action, key]));
    const requestHash = paperStartDigest(stablePaperStartValue({
      ownerHash,
      action: input.action,
      sessionId: session.id,
      strategyId: input.strategyId ?? null,
      stopReason: input.action === "stop" ? input.stopReason ?? "user_stop" : null,
    }));
    const file = paperLifecycleReceiptPath(input.options, input.action, keyHash);
    let receipt = readPaperLifecycleReceipt(file);

    if (receipt) {
      if (
        receipt.action !== input.action ||
        receipt.ownerHash !== ownerHash ||
        receipt.keyHash !== keyHash ||
        receipt.requestHash !== requestHash ||
        receipt.sessionId !== session.id ||
        receipt.targetStatus !== input.targetStatus
      ) {
        throw new PaperSessionError(
          "같은 Paper lifecycle 키가 다른 요청에 연결되어 실행을 중단했습니다.",
          "IDEMPOTENCY_KEY_CONFLICT",
        );
      }
      if (receipt.state === "completed") {
        ensurePaperSessionIndexed(session, input.options);
        return { session, receipt, replayed: true, completed: true };
      }
      if (receipt.state === "transitioned") {
        if (session.status !== receipt.targetStatus || session.version !== receipt.resultVersion) {
          throw new PaperSessionError(
            "Paper lifecycle 작업 후 세션 상태가 변경되어 재실행을 안전하게 확인할 수 없습니다.",
            "IDEMPOTENCY_OUTCOME_UNKNOWN",
          );
        }
        ensurePaperSessionIndexed(session, input.options);
        return { session, receipt, replayed: true, completed: false };
      }

      if (session.status === receipt.targetStatus && session.version === receipt.expectedVersion) {
        ensurePaperSessionIndexed(session, input.options);
        receipt = {
          ...receipt,
          state: "transitioned",
          resultVersion: session.version,
        };
        writePaperLifecycleReceipt(file, receipt);
        return { session, receipt, replayed: true, completed: false };
      }
      const approveIntermediate = input.action === "approveAndStart" &&
        receipt.sourceStatus === "pending_approval" &&
        session.status === "ready" &&
        session.version === receipt.sourceVersion + 1;
      if (
        !approveIntermediate &&
        (session.status !== receipt.sourceStatus || session.version !== receipt.sourceVersion)
      ) {
        throw new PaperSessionError(
          "Paper lifecycle 작업 결과를 세션 상태와 대조할 수 없어 재실행을 차단했습니다.",
          "IDEMPOTENCY_OUTCOME_UNKNOWN",
        );
      }
    } else {
      const versionDelta = input.action === "approveAndStart" && session.status === "pending_approval" ? 2 : 1;
      receipt = {
        version: 1,
        action: input.action,
        ownerHash,
        keyHash,
        requestHash,
        sessionId: session.id,
        sourceStatus: session.status,
        sourceVersion: session.version,
        targetStatus: input.targetStatus,
        expectedVersion: session.version + versionDelta,
        state: "in_flight",
        resultVersion: null,
        createdAt: new Date().toISOString(),
        completedAt: null,
      };
      writePaperLifecycleReceipt(file, receipt);
    }

    const transitioned = input.transition(session);
    if (transitioned.status !== input.targetStatus) {
      throw new PaperSessionError("Paper lifecycle 전이가 예상한 상태와 다릅니다.", "INVALID_STATE");
    }
    receipt = receipt
      ? { ...receipt, state: "transitioned", resultVersion: transitioned.version }
      : null;
    if (receipt) writePaperLifecycleReceipt(file, receipt);
    return { session: transitioned, receipt, replayed: false, completed: false };
  });
}

function completePaperLifecycleReceipt(
  receipt: PaperLifecycleReceipt | null,
  options?: PaperSessionServiceOptions,
): void {
  if (!receipt) return;
  const file = paperLifecycleReceiptPath(options, receipt.action, receipt.keyHash);
  writePaperLifecycleReceipt(file, {
    ...receipt,
    state: "completed",
    completedAt: new Date().toISOString(),
  });
}

/**
 * Read the immutable Paper result snapshot associated with an operator's
 * idempotency key. Used only to reconcile a separately persisted activity
 * outbox after a process loss; it never starts, resumes, pauses, or stops Paper.
 */
export function readPaperLifecycleActivityOutcome(input: {
  ownerUserId: string;
  operation: "start" | "approve" | "pause" | "resume" | "stop";
  idempotencyKey: string;
  strategyId: string;
  paperSessionId?: string | null;
  requireCompleted?: boolean;
}, options?: PaperSessionServiceOptions): {
  sessionId: string;
  status: PaperSession["status"];
  version: number;
} | null {
  const ownerUserId = input.ownerUserId.trim();
  const idempotencyKey = input.idempotencyKey.trim();
  const strategyId = input.strategyId.trim();
  if (!ownerUserId || !options?.actor || options.actor.userId !== ownerUserId || !idempotencyKey || !strategyId) {
    return null;
  }
  const action: PaperLifecycleAction = input.operation === "pause" || input.operation === "resume" || input.operation === "stop"
    ? input.operation
    : "approveAndStart";
  const ownerHash = paperStartDigest(ownerUserId);
  const keyHash = paperStartDigest(stablePaperStartValue([ownerHash, action, idempotencyKey]));
  const receipt = readPaperLifecycleReceipt(paperLifecycleReceiptPath(options, action, keyHash));
  const expectedRequestHash = receipt && action === "approveAndStart"
    ? paperStartDigest(stablePaperStartValue({
        ownerHash,
        action,
        sessionId: receipt.sessionId,
        strategyId,
        stopReason: null,
      }))
    : null;
  if (!receipt || receipt.ownerHash !== ownerHash || receipt.action !== action ||
      receipt.keyHash !== keyHash || receipt.state === "in_flight" ||
      (input.requireCompleted === true && receipt.state !== "completed") ||
      (expectedRequestHash !== null && receipt.requestHash !== expectedRequestHash) ||
      receipt.resultVersion === null ||
      (input.paperSessionId && receipt.sessionId !== input.paperSessionId)) {
    return null;
  }
  const session = getPaperSession(receipt.sessionId, options);
  if (!session || session.ownerUserId !== ownerUserId || session.strategyId !== strategyId ||
      session.version < receipt.resultVersion) return null;
  try {
    assertSessionOwner(session, options, "read");
  } catch {
    return null;
  }
  return {
    sessionId: receipt.sessionId,
    status: receipt.targetStatus,
    version: receipt.resultVersion,
  };
}

function paperRequestReceiptPath(
  options: PaperSessionServiceOptions | undefined,
  operation: "prepare" | "start",
  keyHash: string,
): string {
  const root = path.resolve(
    options?.rootDir ?? process.env.REXTORA_PAPER_SESSIONS_DIR ?? paperSessionsRootDefault(),
  );
  return path.join(root, `direct-${operation}-idempotency`, `${keyHash}.json`);
}

function readDirectPaperStartReceipt(file: string): DirectPaperStartReceipt | null {
  if (!fs.existsSync(file)) return null;
  try {
    const receipt = JSON.parse(fs.readFileSync(file, "utf8")) as DirectPaperStartReceipt;
    if (
      receipt?.version !== 1 ||
      typeof receipt.keyHash !== "string" ||
      typeof receipt.requestHash !== "string" ||
      (receipt.state !== "in_flight" && receipt.state !== "completed") ||
      (receipt.sessionId !== null && typeof receipt.sessionId !== "string")
    ) throw new Error("invalid paper start receipt");
    return receipt;
  } catch {
    throw new PaperSessionError(
      "Paper 시작 멱등성 기록을 확인할 수 없어 중복 방지를 위해 요청을 중단했습니다.",
      "IDEMPOTENCY_OUTCOME_UNKNOWN",
    );
  }
}

function writeDirectPaperStartReceipt(file: string, receipt: DirectPaperStartReceipt): void {
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  let fd: number | null = null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fd = fs.openSync(temporary, "wx", 0o600);
    fs.writeFileSync(fd, JSON.stringify(receipt), "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(temporary, file);
  } catch (error) {
    if (fd !== null) fs.closeSync(fd);
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    throw error;
  }
}

/** Remove only a completed prepare/start temp that exactly matches the
 * already-persisted owner/request/session receipt. Unknown temps stay untouched. */
function removeExactCompletedDirectRequestReceiptTemps(
  file: string,
  expected: DirectPaperStartReceipt,
): void {
  if (!["direct-start-idempotency", "direct-prepare-idempotency"].includes(path.basename(path.dirname(file)))) return;
  const persisted = readDirectPaperStartReceipt(file);
  if (
    !persisted || persisted.state !== "completed" ||
    persisted.ownerId !== expected.ownerId || persisted.keyHash !== expected.keyHash ||
    persisted.requestHash !== expected.requestHash || persisted.sessionId !== expected.sessionId
  ) return;

  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.`;
  for (const name of fs.readdirSync(dir).filter((entry) => entry.startsWith(prefix) && entry.endsWith(".tmp"))) {
    const temporary = path.join(dir, name);
    try {
      const candidate = JSON.parse(fs.readFileSync(temporary, "utf8")) as DirectPaperStartReceipt;
      if (
        candidate?.version === 1 && candidate.ownerId === persisted.ownerId &&
        candidate.keyHash === persisted.keyHash && candidate.requestHash === persisted.requestHash &&
        candidate.state === "completed" && candidate.sessionId === persisted.sessionId &&
        Number.isFinite(Date.parse(candidate.completedAt ?? ""))
      ) fs.unlinkSync(temporary);
    } catch {
      // A malformed or inaccessible temp is not proven to belong to this
      // completed operation; leave it for explicit diagnostics/fail-closed handling.
    }
  }
}

function recoverUncommittedPaperPrepareReceiptTemp(input: {
  file: string;
  ownerId: string | null;
  keyHash: string;
  requestHash: string;
  operation: "prepare" | "start";
  options?: PaperSessionServiceOptions;
}): DirectPaperStartReceipt | null {
  if (input.operation !== "prepare") return null;
  const dir = path.dirname(input.file);
  if (!fs.existsSync(dir)) return null;

  const targetName = path.basename(input.file);
  const candidates = fs.readdirSync(dir).filter((name) =>
    name.startsWith(`${targetName}.`) && name.endsWith(".tmp"),
  );
  if (candidates.length === 0) return null;
  if (candidates.length !== 1) {
    throw new PaperSessionError(
      "Paper 준비 영수증 임시 저장본이 여러 개 있어 복구를 차단했습니다.",
      "IDEMPOTENCY_OUTCOME_UNKNOWN",
    );
  }

  const temporary = path.join(dir, candidates[0]!);
  let receipt: DirectPaperStartReceipt;
  try {
    receipt = JSON.parse(fs.readFileSync(temporary, "utf8")) as DirectPaperStartReceipt;
  } catch {
    throw new PaperSessionError(
      "Paper 준비 영수증 임시 저장본을 확인할 수 없어 복구를 차단했습니다.",
      "IDEMPOTENCY_OUTCOME_UNKNOWN",
    );
  }
  if (
    receipt?.version !== 1 ||
    receipt.ownerId !== input.ownerId ||
    receipt.keyHash !== input.keyHash ||
    receipt.state !== "in_flight" ||
    typeof receipt.requestHash !== "string" ||
    !/^paper_[a-f0-9-]{36}$/i.test(receipt.sessionId ?? "") ||
    !Number.isFinite(Date.parse(receipt.createdAt)) ||
    receipt.completedAt !== null
  ) {
    throw new PaperSessionError(
      "Paper 준비 영수증 임시 저장본의 요청 식별을 검증할 수 없어 복구를 차단했습니다.",
      "IDEMPOTENCY_OUTCOME_UNKNOWN",
    );
  }
  if (receipt.requestHash !== input.requestHash) {
    throw new PaperSessionError(
      "같은 Paper 시작 키에 다른 요청이 연결되어 실행을 중단했습니다.",
      "IDEMPOTENCY_KEY_CONFLICT",
    );
  }

  // The receipt is only promoted after proving its reserved ID has no session,
  // index row, or interrupted session write. Never infer identity from the temp
  // filename or create a replacement ID when this proof fails.
  assertPaperSessionIdUnpersisted(receipt.sessionId!, input.options);
  try {
    fs.renameSync(temporary, input.file);
    try {
      const dirFd = fs.openSync(dir, "r");
      try {
        fs.fsyncSync(dirFd);
      } finally {
        fs.closeSync(dirFd);
      }
    } catch {
      // Directory fsync is unavailable on some supported platforms.
    }
  } catch {
    throw new PaperSessionError(
      "Paper 준비 영수증 예약을 복구할 수 없어 중복 생성을 차단했습니다.",
      "IDEMPOTENCY_OUTCOME_UNKNOWN",
    );
  }
  return readDirectPaperStartReceipt(input.file);
}

function claimDirectPaperRequest(input: {
  operation: "prepare" | "start";
  key: string;
  ownerId: string | null;
  request: unknown;
  reservedSessionId?: string;
  onMissingPrepareReceipt?: (identity: {
    ownerId: string | null;
    keyHash: string;
    requestHash: string;
  }) => DirectPaperStartReceipt | null;
  options?: PaperSessionServiceOptions;
}): DirectPaperStartClaim {
  const keyHash = directPaperRequestKeyHash(input.operation, input.ownerId, input.key);
  const requestHash = paperStartDigest(stablePaperStartValue(
    input.operation === "start"
      ? { ownerId: input.ownerId, request: input.request }
      : { operation: input.operation, ownerId: input.ownerId, request: input.request },
  ));
  const file = paperRequestReceiptPath(input.options, input.operation, keyHash);
  const inspect = (receipt: DirectPaperStartReceipt): DirectPaperStartClaim => {
    if (receipt.ownerId !== input.ownerId || receipt.keyHash !== keyHash || receipt.requestHash !== requestHash) {
      throw new PaperSessionError(
        "같은 Paper 시작 키에 다른 요청이 연결되어 실행을 중단했습니다.",
        "IDEMPOTENCY_KEY_CONFLICT",
      );
    }
    return receipt.state === "completed" && receipt.sessionId
      ? { kind: "completed", sessionId: receipt.sessionId, receipt }
      : { kind: "in_flight", file, receipt };
  };
  return withPaperSessionStoreWriteLock(input.options, () => {
    const existing = readDirectPaperStartReceipt(file) ?? recoverUncommittedPaperPrepareReceiptTemp({
      file,
      ownerId: input.ownerId,
      keyHash,
      requestHash,
      operation: input.operation,
      options: input.options,
    });
    if (existing) return inspect(existing);

    if (input.operation === "prepare" && input.onMissingPrepareReceipt) {
      const recovered = input.onMissingPrepareReceipt({
        ownerId: input.ownerId,
        keyHash,
        requestHash,
      });
      if (recovered) {
        if (recovered.state !== "completed" || !recovered.sessionId) {
          throw new PaperSessionError(
            "저장된 Paper 세션의 요청 연결을 완료 상태로 복구할 수 없어 중복 생성을 차단했습니다.",
            "IDEMPOTENCY_OUTCOME_UNKNOWN",
          );
        }
        const recoveredClaim = inspect(recovered);
        if (recoveredClaim.kind !== "completed") {
          throw new PaperSessionError(
            "저장된 Paper 세션의 완료 상태를 검증할 수 없어 중복 생성을 차단했습니다.",
            "IDEMPOTENCY_OUTCOME_UNKNOWN",
          );
        }
        writeDirectPaperStartReceipt(file, recovered);
        return recoveredClaim;
      }
    }

    const receipt: DirectPaperStartReceipt = {
      version: 1,
      ownerId: input.ownerId,
      keyHash,
      requestHash,
      state: "in_flight",
      // A prepare receipt is recoverable from its first durable write. The
      // owner/request lock serializes the ID reservation with concurrent
      // claims; retries always read this exact identity instead of guessing.
      sessionId: input.operation === "prepare" ? input.reservedSessionId ?? null : null,
      createdAt: new Date().toISOString(),
      completedAt: null,
    };
    writeDirectPaperStartReceipt(file, receipt);
    return { kind: "claimed", file, receipt };
  });
}

function completeDirectPaperRequest(
  claim: Extract<DirectPaperStartClaim, { kind: "claimed" }>,
  sessionId: string,
): void {
  const completed: DirectPaperStartReceipt = {
    ...claim.receipt,
    state: "completed",
    sessionId,
    completedAt: new Date().toISOString(),
  };
  writeDirectPaperStartReceipt(claim.file, completed);
  removeExactCompletedDirectRequestReceiptTemps(claim.file, completed);
}

let paperExecutorStartPromise: Promise<void> | null = null;
let paperExecutorStartSessionId: string | null = null;
let paperExecutorStopPromise: Promise<void> | null = null;
let paperExecutorStopSessionId: string | null = null;

function paperExecutorOwnsSession(sessionId: string): boolean {
  const runtime = getRuntimeState();
  return runtime.running && runtime.mode === "PAPER" &&
    getExecutablePaperSession()?.id === sessionId;
}

async function startExecutorSafe(
  sessionId: string,
  options?: { resetPaperRiskState?: boolean },
): Promise<void> {
  assertPaperRuntimeNotLive();
  if (paperExecutorOwnsSession(sessionId)) return;
  if (paperExecutorStartPromise) {
    if (paperExecutorStartSessionId !== sessionId) {
      throw new PaperSessionError("Another Paper session start is in progress.", "PAPER_EXECUTOR_OPERATION_IN_PROGRESS");
    }
    return paperExecutorStartPromise;
  }
  paperExecutorStartSessionId = sessionId;
  paperExecutorStartPromise = (async () => {
    const { startBotRuntime } = await import("../botRuntime");
    const result = await startBotRuntime(options);
    if (!result.ok) {
      throw new PaperSessionError(
        result.message || "paper executor failed to start",
        result.blockedReasons?.includes("PAPER_RUNTIME_LIVE_CONFLICT")
          ? "PAPER_RUNTIME_LIVE_CONFLICT"
          : "EXECUTOR_START_FAILED",
      );
    }
  })();
  try {
    await paperExecutorStartPromise;
  } finally {
    paperExecutorStartPromise = null;
    paperExecutorStartSessionId = null;
  }
}

function assertPaperRuntimeNotLive(): void {
  const runtime = getRuntimeState();
  if (runtime.running && runtime.mode === "LIVE") {
    throw new PaperSessionError(
      "실전 실행기가 활성화되어 있어 Paper 실행기를 시작할 수 없습니다.",
      "PAPER_RUNTIME_LIVE_CONFLICT",
    );
  }
}

async function stopExecutorSafe(paperSessionId?: string): Promise<void> {
  const runtime = getRuntimeState();
  if (runtime.mode === "LIVE") return;
  const executable = getExecutablePaperSession();
  if (paperSessionId && executable && executable.id !== paperSessionId) return;
  const sessionId = paperSessionId ?? executable?.id ?? null;
  if (paperExecutorStopPromise) {
    if (paperExecutorStopSessionId !== sessionId) {
      throw new PaperSessionError("Another Paper session stop is in progress.", "PAPER_EXECUTOR_OPERATION_IN_PROGRESS");
    }
    return paperExecutorStopPromise;
  }
  paperExecutorStopSessionId = sessionId;
  paperExecutorStopPromise = (async () => {
    const { stopPaperBotRuntime } = await import("../botRuntime");
    const result = await stopPaperBotRuntime();
    if (!result.ok) {
      throw new PaperSessionError(
        result.message || "Paper executor failed to stop",
        result.blockedReasons?.includes("PAPER_RUNTIME_LIVE_CONFLICT")
          ? "PAPER_RUNTIME_LIVE_CONFLICT"
          : "EXECUTOR_STOP_FAILED",
      );
    }
  })();
  try {
    await paperExecutorStopPromise;
  } finally {
    paperExecutorStopPromise = null;
    paperExecutorStopSessionId = null;
  }
}

function shouldManageExecutor(options?: PaperSessionServiceOptions): boolean {
  return options?.manageExecutor !== false;
}

function resolvePaperDrawdownAlertThreshold(value: unknown): number {
  try {
    return normalizePaperDrawdownDeviationAlertThresholdPct(value);
  } catch {
    throw new PaperSessionError(
      "Paper 낙폭 검토 기준은 1~25%p 범위에서 0.5%p 단위로 설정해야 합니다.",
      "INVALID_PAPER_DRAWDOWN_ALERT_THRESHOLD",
    );
  }
}

export function preparePaperSessionService(
  input: PreparePaperSessionInput,
  options?: PaperSessionServiceOptions,
): PaperSession {
  if (!options?.actor) {
    const strategy = getStrategyById(input.strategyId);
    const strategyKind = strategy ? resolveStoredStrategyKind(strategy) : null;
    if (strategy && !strategyKind) {
      throw new PaperSessionError(
        "저장된 전략 유형이 지원되지 않거나 전략 정의와 일치하지 않아 Paper 준비를 차단했습니다.",
        "STRATEGY_EXECUTION_UNSUPPORTED",
      );
    }
    if (
      strategy &&
      strategyKind === "condition_builder" &&
      strategy.definition?.eventSequence == null
    ) {
      throw new PaperSessionError(
        "조건 빌더 Paper 준비에는 소유자와 완료 Backtest의 비용 근거 검증이 필요합니다.",
        "STRATEGY_EXECUTION_UNSUPPORTED",
      );
    }
    if (strategy && resolvePaperResearchLink(strategy, input).jobId) {
      throw new PaperSessionError(
        "탐색 후보를 Paper로 준비하려면 인증된 소유자 확인이 필요합니다.",
        "RESEARCH_SOURCE_NOT_VERIFIED",
      );
    }
    return preparePaperSession(input, options);
  }
  const actor = options.actor;
  const verifiedActorId = normalizeOwnerUserId(actor.userId);
  if (!verifiedActorId) {
    throw new PaperSessionError(
      "인증된 소유자 정보가 없어 Paper 세션을 생성할 수 없습니다.",
      "OWNER_REQUIRED",
    );
  }
  const strategy = getStrategyById(input.strategyId);
  if (!strategy || !canExecuteStoredStrategy(actor, strategy)) {
    throw new PaperSessionError("Strategy not found or unavailable", "STRATEGY_ACCESS_DENIED");
  }
  const strategyKind = resolveStoredStrategyKind(strategy);
  if (!strategyKind) {
    throw new PaperSessionError(
      "저장된 전략 유형이 지원되지 않거나 전략 정의와 일치하지 않아 Paper 준비를 차단했습니다.",
      "STRATEGY_EXECUTION_UNSUPPORTED",
    );
  }
  const researchLink = resolvePaperResearchLink(strategy, input);
  let researchMarket: { symbol: string; timeframe: string } | null = null;
  if (researchLink.jobId) {
    researchMarket = assertPaperResearchSource({
      jobId: researchLink.jobId,
      iteration: researchLink.iteration,
      candidateParamsHash: researchLink.candidateParamsHash,
      actor,
      requestedSymbol: input.symbol,
      requestedTimeframe: input.timeframe,
    });
  }
  const paperSymbol = researchMarket?.symbol ?? input.symbol;
  const paperTimeframe = researchMarket?.timeframe ?? input.timeframe;
  const drawdownDeviationAlertThresholdPct = resolvePaperDrawdownAlertThreshold(
    input.drawdownDeviationAlertThresholdPct,
  );
  const backtestRunId = input.backtestRunId ?? input.backtestResultId ?? null;
  let conditionBuilderCostSnapshot = null;
  if (
    strategyKind === "condition_builder" &&
    strategy.definition?.eventSequence == null
  ) {
    if (!backtestRunId) {
      throw new PaperSessionError(
        "조건 빌더 Paper 준비에는 동일 전략의 완료 Backtest가 필요합니다.",
        "STRATEGY_EXECUTION_UNSUPPORTED",
      );
    }
    const evidence = assertPaperBacktestEvidence({
      backtestRunId,
      strategy,
      actor: options.actor,
      symbol: paperSymbol,
      timeframe: paperTimeframe,
      exactSingleSymbol: Boolean(researchMarket),
      researchJobId: researchLink.jobId,
    });
    const canonicalStrategyHash = strategy.strategyHash;
    if (!canonicalStrategyHash) {
      throw new PaperSessionError(
        "조건 빌더 전략의 정식 해시를 확인할 수 없어 Paper 준비를 중단했습니다.",
        "STRATEGY_EXECUTION_UNSUPPORTED",
      );
    }
    conditionBuilderCostSnapshot = createConditionBuilderPaperCostSnapshot({
      run: evidence,
      expectedOwnerUserId: actor.userId,
      expectedStrategyId: strategy.id,
      expectedStrategyHash: canonicalStrategyHash,
    });
    if (!conditionBuilderCostSnapshot) {
      throw new PaperSessionError(
        "완료 Backtest의 조건 빌더 비용 가정이 검증되지 않아 Paper 준비를 중단했습니다.",
        "STRATEGY_EXECUTION_UNSUPPORTED",
      );
    }
  }
  if (backtestRunId) {
    assertPaperBacktestEvidence({
      backtestRunId,
      strategy,
      actor,
      symbol: paperSymbol,
      timeframe: paperTimeframe,
      exactSingleSymbol: Boolean(researchMarket),
      researchJobId: researchLink.jobId,
    });
  }
  const prepareValidatedSession = (
    requestedSessionId?: string,
    preparationRequestIdentity?: { keyHash: string; requestHash: string },
  ) => preparePaperSession(
    {
      ...input,
      ...(researchMarket ? { symbol: researchMarket.symbol, timeframe: researchMarket.timeframe } : {}),
      drawdownDeviationAlertThresholdPct,
      sourceResearchJobId: researchLink.jobId,
      linkedJobId: researchLink.jobId,
      sourceTrialIteration: researchLink.iteration,
      ownerUserId: actor.userId,
      conditionBuilderCostSnapshot,
      ...(preparationRequestIdentity ? { preparationRequestIdentity } : {}),
      ...(requestedSessionId ? { requestedSessionId } : {}),
    },
    options,
  );
  const idempotencyKey = input.idempotencyKey?.trim();
  if (!idempotencyKey) return prepareValidatedSession();

  const ownerId = actor.userId;
  const request = {
    strategyId: strategy.id,
    strategyHash: strategy.strategyHash ?? null,
    ownerId,
    virtualBalance: input.virtualBalance ?? null,
    drawdownDeviationAlertThresholdPct,
    backtestRunId,
    sourceResearchJobId: researchLink.jobId,
    sourceTrialIteration: researchLink.iteration,
    symbol: paperSymbol ?? null,
    timeframe: paperTimeframe ?? null,
    requireApproval: input.requireApproval === true,
    // Preserve legacy hashes for the default false case; the strict true guard
    // is behaviorally meaningful and must distinguish an idempotent request.
    ...(input.requireEmptySlot === true ? { requireEmptySlot: true } : {}),
  };
  const validStatuses: PaperSession["status"][] = [
    "pending_approval", "ready", "active", "paused", "risk_halted", "stopped", "failed",
  ];
  const expectedVirtualBalance =
    typeof input.virtualBalance === "number" && Number.isFinite(input.virtualBalance)
      ? input.virtualBalance
      : DEFAULT_VIRTUAL_BALANCE;
  const expectedTimeframe = paperTimeframe ?? (
    typeof strategy.definition?.timeframe === "string"
      ? strategy.definition.timeframe
      : strategy.timeframe !== "unknown"
        ? strategy.timeframe
        : null
  );
  const matchesRequest = (
    session: PaperSession | null,
    receipt: DirectPaperStartReceipt,
  ): session is PaperSession => {
    const receiptCreatedAt = Date.parse(receipt.createdAt);
    const sessionCreatedAt = session ? Date.parse(session.createdAt) : NaN;
    return Boolean(
      session &&
      session.id === receipt.sessionId &&
      session.sessionId === receipt.sessionId &&
      session.preparationRequestIdentity?.keyHash === receipt.keyHash &&
      session.preparationRequestIdentity?.requestHash === receipt.requestHash &&
      Number.isFinite(receiptCreatedAt) &&
      Number.isFinite(sessionCreatedAt) &&
      sessionCreatedAt >= receiptCreatedAt &&
      session.ownerUserId === ownerId &&
      session.strategyId === strategy.id &&
      session.strategyHash === strategy.strategyHash &&
      session.paramsHash === (strategy.paramsHash ?? "") &&
      session.virtualBalance === expectedVirtualBalance &&
      session.drawdownDeviationAlertThresholdPct === drawdownDeviationAlertThresholdPct &&
      session.backtestRunId === backtestRunId &&
      session.sourceResearchJobId === researchLink.jobId &&
      session.sourceTrialIteration === researchLink.iteration &&
      session.symbol === (paperSymbol ? String(paperSymbol).toUpperCase() : null) &&
      session.timeframe === expectedTimeframe &&
      stablePaperStartValue(session.conditionBuilderCostSnapshot ?? null) ===
        stablePaperStartValue(conditionBuilderCostSnapshot ?? null) &&
      session.mode === "paper" &&
      session.exchangeCalled === false &&
      validStatuses.includes(session.status)
    );
  };
  const expectedPreparedStatus: PaperSession["status"] = input.requireApproval
    ? "pending_approval"
    : "ready";
  const matchesExpectedPreparedSession = (
    session: PaperSession | null,
    receipt: DirectPaperStartReceipt,
  ): session is PaperSession =>
    matchesRequest(session, receipt) && session.status === expectedPreparedStatus;
  const readMatchingReservedSession = (
    sessionId: string,
    receipt: DirectPaperStartReceipt,
  ): PaperSession => {
    let existing: PaperSession | null = null;
    try {
      existing = getPaperSession(sessionId, options);
    } catch {
      existing = null;
    }
    if (!matchesExpectedPreparedSession(existing, receipt)) {
      throw new PaperSessionError(
        "예약된 Paper 세션 식별자에 요청과 다른 데이터가 있어 복구를 차단했습니다.",
        "IDEMPOTENCY_OUTCOME_UNKNOWN",
      );
    }
    assertSessionOwner(existing, options, "read");
    ensurePaperSessionIndexed(existing, options);
    return existing;
  };
  const prepareReservedSession = (
    sessionId: string,
    receipt: DirectPaperStartReceipt,
  ): PaperSession => {
    try {
      return prepareValidatedSession(sessionId, {
        keyHash: receipt.keyHash,
        requestHash: receipt.requestHash,
      });
    } catch (error) {
      // A concurrent exact-key retry may win the store lock after this receipt
      // reserves the ID but before this caller persists the session. Reuse only
      // the exact reserved record after revalidating every request-bound field.
      if (!(error instanceof PaperSessionError) || error.code !== "SESSION_ID_COLLISION") {
        throw error;
      }
      return readMatchingReservedSession(sessionId, receipt);
    }
  };
  const requestedSessionId = `paper_${crypto.randomUUID()}`;
  const claim = claimDirectPaperRequest({
    operation: "prepare",
    key: idempotencyKey,
    ownerId,
    request,
    reservedSessionId: requestedSessionId,
    onMissingPrepareReceipt: ({ ownerId: receiptOwnerId, keyHash, requestHash }) => {
      const sessions = listPersistedPaperSessions(options);
      const bound = sessions.filter((session) =>
        session.preparationRequestIdentity?.keyHash === keyHash,
      );
      if (bound.length > 1) {
        throw new PaperSessionError(
          "같은 Paper 준비 키에 연결된 저장 세션이 여러 개 있어 복구를 차단했습니다.",
          "IDEMPOTENCY_OUTCOME_UNKNOWN",
        );
      }
      const existingSession = bound[0];
      if (existingSession) {
        const identity = existingSession.preparationRequestIdentity!;
        if (identity.requestHash !== requestHash) {
          throw new PaperSessionError(
            "같은 Paper 준비 키가 다른 저장 요청에 연결되어 복구를 차단했습니다.",
            "IDEMPOTENCY_KEY_CONFLICT",
          );
        }
        const recovered: DirectPaperStartReceipt = {
          version: 1,
          ownerId: receiptOwnerId,
          keyHash,
          requestHash,
          state: "completed",
          sessionId: existingSession.id,
          createdAt: existingSession.createdAt,
          completedAt: new Date().toISOString(),
        };
        if (!matchesRequest(existingSession, recovered)) {
          throw new PaperSessionError(
            "Paper 준비 요청과 저장 세션의 소유자·전략·설정·상태가 일치하지 않아 복구를 차단했습니다.",
            "IDEMPOTENCY_OUTCOME_UNKNOWN",
          );
        }
        return recovered;
      }

      const legacyAmbiguity = sessions.some((session) =>
        session.ownerUserId === ownerId &&
        session.strategyId === strategy.id &&
        !session.preparationRequestIdentity &&
        ["pending_approval", "ready", "active", "paused", "risk_halted"].includes(session.status),
      );
      if (legacyAmbiguity) {
        throw new PaperSessionError(
          "요청 연결 정보가 없는 기존 Paper 세션이 있어 같은 전략의 새 준비를 안전하게 구분할 수 없습니다. 기존 세션을 먼저 종료한 뒤 다시 시도하세요.",
          "IDEMPOTENCY_OUTCOME_UNKNOWN",
        );
      }
      return null;
    },
    options,
  });
  if (claim.kind === "in_flight") {
    return withPaperSessionStoreWriteLock(options, () => {
      // Re-read under the Paper store lock so a concurrent original request or
      // replay cannot race the session-file absence check and create twice.
      const latest = claimDirectPaperRequest({
        operation: "prepare",
        key: idempotencyKey,
        ownerId,
        request,
        reservedSessionId: requestedSessionId,
        options,
      });
      if (latest.kind !== "in_flight" || !latest.file || !latest.receipt) {
        throw new PaperSessionError(
          "Paper 준비 결과가 동시 요청에서 변경되어 복구를 중단했습니다.",
          "IDEMPOTENCY_OUTCOME_UNKNOWN",
        );
      }
      const pendingReceipt = latest.receipt;
      let recovered: PaperSession | null = null;
      const receiptCreatedAt = Date.parse(pendingReceipt.createdAt);

      if (pendingReceipt.sessionId) {
        if (!/^paper_[a-f0-9-]{36}$/i.test(pendingReceipt.sessionId) || !Number.isFinite(receiptCreatedAt)) {
          throw new PaperSessionError(
            "Paper 준비 영수증의 예약 식별자를 검증할 수 없어 복구를 차단했습니다.",
            "IDEMPOTENCY_OUTCOME_UNKNOWN",
          );
        }
        try {
          recovered = getPaperSession(pendingReceipt.sessionId, options);
        } catch {
          recovered = null;
        }
        if (matchesExpectedPreparedSession(recovered, pendingReceipt)) {
          assertSessionOwner(recovered, options, "read");
          ensurePaperSessionIndexed(recovered, options);
          completeDirectPaperRequest({ kind: "claimed", file: latest.file, receipt: pendingReceipt }, recovered.id);
          return recovered;
        }

        const recoveredTemp = recoverExactPreparedPaperSessionTemp(
          pendingReceipt.sessionId,
          (session) => matchesExpectedPreparedSession(session, pendingReceipt),
          options,
        );
        if (recoveredTemp) {
          assertSessionOwner(recoveredTemp, options, "read");
          completeDirectPaperRequest({ kind: "claimed", file: latest.file, receipt: pendingReceipt }, recoveredTemp.id);
          return recoveredTemp;
        }

        // A bound ID plus a matching request receipt is authoritative only if
        // no session, index row, or interrupted atomic-write file exists.
        // Recreate with that exact ID under the same cross-process store lock.
        assertPaperSessionIdUnpersisted(pendingReceipt.sessionId, options);
        const prepared = prepareReservedSession(pendingReceipt.sessionId, pendingReceipt);
        completeDirectPaperRequest({ kind: "claimed", file: latest.file, receipt: pendingReceipt }, prepared.id);
        return prepared;
      }
      throw new PaperSessionError(
        "Paper 준비 결과를 확인할 수 없어 중복 생성을 차단했습니다. 세션 상태를 확인해 주세요.",
        "IDEMPOTENCY_OUTCOME_UNKNOWN",
      );
    });
  }
  if (claim.kind === "completed") {
    const existing = getPaperSession(claim.sessionId, options);
    if (
      !existing ||
      existing.ownerUserId !== ownerId ||
      existing.strategyId !== strategy.id ||
      existing.strategyHash !== strategy.strategyHash ||
      !matchesRequest(existing, claim.receipt)
    ) {
      throw new PaperSessionError(
        "Paper 준비 결과 기록과 저장된 요청 연결이 일치하지 않아 요청을 중단했습니다.",
        "IDEMPOTENCY_OUTCOME_UNKNOWN",
      );
    }
    assertSessionOwner(existing, options, "read");
    ensurePaperSessionIndexed(existing, options);
    return existing;
  }

  const prepared = prepareReservedSession(requestedSessionId, claim.receipt);
  if (!matchesRequest(prepared, claim.receipt)) {
    throw new PaperSessionError(
      "Paper 준비 결과가 예약 영수증과 일치하지 않습니다.",
      "IDEMPOTENCY_OUTCOME_UNKNOWN",
    );
  }
  completeDirectPaperRequest(claim, prepared.id);
  return prepared;
}

/**
 * Paper source links must come from the persisted strategy identity, not from
 * a caller-supplied job/trial pair. New promotions use structured execution
 * provenance; canonical definition metadata remains the compatibility source
 * for older records that predate that structured field.
 */
function resolvePaperResearchLink(
  strategy: StoredStrategy,
  input: PreparePaperSessionInput,
): { jobId: string | null; iteration: number | null; candidateParamsHash: string | null } {
  const parsed = parseStrategyExecutionProvenance(strategy.executionProvenance);
  if (strategy.executionProvenance != null && parsed.kind === "invalid") {
    throw new PaperSessionError(
      "저장된 전략의 탐색 출처를 확인할 수 없어 Paper 준비를 중단했습니다.",
      "INVALID_RESEARCH_PROVENANCE",
    );
  }

  let jobId: string | null = null;
  let iteration: number | null = null;
  let candidateParamsHash: string | null = null;
  if (parsed.kind === "ok") {
    candidateParamsHash = parsed.value.candidateParamsHash?.trim() || null;
    const strategySourceParamsHash = strategy.sourceParamsHash?.trim() || null;
    if (
      candidateParamsHash &&
      strategySourceParamsHash &&
      candidateParamsHash !== strategySourceParamsHash
    ) {
      throw new PaperSessionError(
        "저장된 전략과 탐색 후보의 매개변수 식별값이 일치하지 않아 Paper 준비를 중단했습니다.",
        "RESEARCH_PROVENANCE_MISMATCH",
      );
    }
    candidateParamsHash ??= strategySourceParamsHash;
    jobId = parsed.value.sourceResearchJobId?.trim() || null;
    const sourceIteration = parsed.value.sourceIteration;
    iteration = Number.isSafeInteger(sourceIteration) && sourceIteration! >= 0
      ? sourceIteration!
      : null;
  } else {
    const strategyWithDefinition = strategy as StoredStrategy & {
      definition?: { metadata?: unknown };
    };
    const metadata = (strategyWithDefinition.definition?.metadata ?? {}) as Record<string, unknown>;
    const metadataJobId = metadata.sourceResearchJobId ?? metadata.linkedJobId;
    jobId = typeof metadataJobId === "string" && metadataJobId.trim()
      ? metadataJobId.trim()
      : null;
    const metadataIteration = metadata.sourceTrialIteration ?? metadata.trialIteration;
    iteration = typeof metadataIteration === "number" &&
      Number.isSafeInteger(metadataIteration) && metadataIteration >= 0
      ? metadataIteration
      : null;
    candidateParamsHash = strategy.sourceParamsHash?.trim() || null;
  }

  const requestedJobId = input.sourceResearchJobId ?? input.linkedJobId ?? null;
  const requestedIteration = input.sourceTrialIteration ?? null;
  if (
    (requestedJobId != null && requestedJobId !== jobId) ||
    (requestedIteration != null && requestedIteration !== iteration)
  ) {
    throw new PaperSessionError(
      "요청한 탐색 출처가 저장된 전략의 출처와 일치하지 않아 Paper 준비를 중단했습니다.",
      "RESEARCH_PROVENANCE_MISMATCH",
    );
  }

  return { jobId, iteration, candidateParamsHash };
}

function assertPaperResearchSource(input: {
  jobId: string;
  iteration: number | null;
  candidateParamsHash: string | null;
  actor: ResourceActor;
  requestedSymbol?: string | null;
  requestedTimeframe?: string | null;
}): { symbol: string; timeframe: string } {
  const fail = () => new PaperSessionError(
    "저장된 탐색 작업과 통과 후보를 확인할 수 없어 Paper 준비를 중단했습니다.",
    "RESEARCH_SOURCE_NOT_VERIFIED",
  );
  if (
    !input.actor.userId ||
    input.iteration == null ||
    !input.candidateParamsHash
  ) throw fail();

  let job: ReturnType<typeof getSearchJob>;
  let trial: ReturnType<typeof getSearchTrial>;
  try {
    job = getSearchJob(input.jobId);
    trial = getSearchTrial(input.jobId, input.iteration);
  } catch {
    throw fail();
  }
  const configuredSymbols = Array.isArray(job?.config?.symbols)
    ? job.config.symbols.filter((value): value is string => typeof value === "string")
    : [];
  const symbol = configuredSymbols.length === 1
    ? configuredSymbols[0]!.trim().toUpperCase()
    : "";
  const timeframe = typeof job?.config?.timeframe === "string"
    ? job.config.timeframe.trim()
    : "";
  const requestedSymbol = input.requestedSymbol?.trim().toUpperCase();
  const requestedTimeframe = input.requestedTimeframe?.trim();
  if (
    !job || job.id !== input.jobId || job.ownerUserId !== input.actor.userId ||
    job.status !== "completed" || !job.finishedAt ||
    configuredSymbols.length !== 1 || !symbol || !timeframe ||
    (requestedSymbol && requestedSymbol !== symbol) ||
    (requestedTimeframe && requestedTimeframe.toLowerCase() !== timeframe.toLowerCase()) ||
    !trial || trial.jobId !== job.id || trial.iteration !== input.iteration ||
    !trial.passed || !trial.paramsHash || trial.paramsHash.startsWith("invalid_") ||
    trial.paramsHash !== input.candidateParamsHash ||
    !hasCanonicalSearchTrialParamsHash(trial)
  ) throw fail();

  let summary: ReturnType<typeof buildResearchResultsSummary>;
  try {
    summary = buildResearchResultsSummary(input.jobId);
  } catch {
    throw fail();
  }
  const recommendableCandidate = summary.top10.some((candidate) =>
    candidate.sourceResearchJobId === job.id &&
    candidate.iteration === input.iteration &&
    candidate.paramsHash === input.candidateParamsHash &&
    candidate.finalRecommendable,
  );
  if (!recommendableCandidate) throw fail();

  return { symbol, timeframe };
}

function hasCanonicalSearchTrialParamsHash(
  trial: NonNullable<ReturnType<typeof getSearchTrial>>,
): boolean {
  try {
    return computeParamsHash(trial.params) === trial.paramsHash;
  } catch {
    return false;
  }
}

function assertResearchBacktestCostParity(input: {
  backtest: NonNullable<ReturnType<typeof getSavedBacktest>>;
  strategy: StoredStrategy;
  researchJobId: string;
}): void {
  let profile: ReturnType<typeof getJobExecutionProfile>;
  try {
    profile = getJobExecutionProfile(input.researchJobId);
  } catch {
    throw new PaperSessionError(
      "탐색 비용 설정을 검증할 수 없어 연결된 Backtest를 Paper에 사용할 수 없습니다.",
      "BACKTEST_COST_UNVERIFIED",
    );
  }
  const provenance = parseStrategyExecutionProvenance(input.strategy.executionProvenance);
  if (provenance.kind === "invalid") {
    throw new PaperSessionError(
      "전략의 비용 가정을 검증할 수 없어 연결된 Backtest를 Paper에 사용할 수 없습니다.",
      "BACKTEST_COST_UNVERIFIED",
    );
  }
  const config = input.backtest.config;
  const isFiniteNonNegative = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0;
  const matchesCost = (expected: {
    feeRate: number;
    slippageRate: number;
    fundingRate: number;
    applyFunding: boolean;
    applySpread: boolean;
    spreadRate: number;
  }) => config.feeRate === expected.feeRate &&
    config.slippageRate === expected.slippageRate &&
    config.fundingRate === expected.fundingRate &&
    config.applyFunding === expected.applyFunding &&
    config.applySpread === expected.applySpread &&
    config.spreadRate === expected.spreadRate;

  const expectedCosts: Array<{
    feeRate: number;
    slippageRate: number;
    fundingRate: number;
    applyFunding: boolean;
    applySpread: boolean;
    spreadRate: number;
  }> = [];
  if (profile) {
    const cost = profile.baseCostConfig;
    if (
      !cost ||
      !isFiniteNonNegative(cost.feeRate) ||
      !isFiniteNonNegative(cost.slippageRate) ||
      !isFiniteNonNegative(cost.fundingRate) ||
      !isFiniteNonNegative(cost.spreadRate) ||
      typeof cost.applyFunding !== "boolean" ||
      typeof cost.applySpread !== "boolean"
    ) {
      throw new PaperSessionError(
        "탐색 비용 설정을 검증할 수 없어 연결된 Backtest를 Paper에 사용할 수 없습니다.",
        "BACKTEST_COST_UNVERIFIED",
      );
    }
    expectedCosts.push(cost);
  }
  if (provenance.kind === "ok" && provenance.value.costAssumptions) {
    const cost = provenance.value.costAssumptions;
    if (
      cost.version !== "cost_assumptions_v1" ||
      !isFiniteNonNegative(cost.fee?.configuredRate) ||
      !isFiniteNonNegative(cost.slippage?.configuredRate) ||
      !isFiniteNonNegative(cost.funding?.configuredRate) ||
      !isFiniteNonNegative(cost.spread?.configuredRate) ||
      typeof cost.funding?.configuredEnabled !== "boolean" ||
      typeof cost.spread?.configuredEnabled !== "boolean"
    ) {
      throw new PaperSessionError(
        "전략의 비용 가정을 검증할 수 없어 연결된 Backtest를 Paper에 사용할 수 없습니다.",
        "BACKTEST_COST_UNVERIFIED",
      );
    }
    expectedCosts.push({
      feeRate: cost.fee.configuredRate,
      slippageRate: cost.slippage.configuredRate,
      fundingRate: cost.funding.configuredRate,
      applyFunding: cost.funding.configuredEnabled,
      applySpread: cost.spread.configuredEnabled,
      spreadRate: cost.spread.configuredRate,
    });
    if (provenance.value.engineCostModel === ENGINE_COST_MODEL_SAFE) {
      if (!isFiniteNonNegative(cost.costGuard?.configuredK) || cost.costGuard.configuredK === 0) {
        throw new PaperSessionError(
          "전략의 위험 비용 기준을 검증할 수 없어 연결된 Backtest를 Paper에 사용할 수 없습니다.",
          "BACKTEST_COST_UNVERIFIED",
        );
      }
      if (config.costGuardK !== cost.costGuard.configuredK) {
        throw new PaperSessionError(
          "연결된 Backtest의 위험 비용 기준이 탐색 후보와 달라 Paper 준비를 중단했습니다.",
          "BACKTEST_COST_MISMATCH",
        );
      }
    }
  }
  if (expectedCosts.length === 0) {
    throw new PaperSessionError(
      "탐색 비용 근거가 없어 연결된 Backtest의 Paper 적합성을 검증할 수 없습니다.",
      "BACKTEST_COST_UNVERIFIED",
    );
  }
  if (expectedCosts.some((expected) => !matchesCost(expected))) {
    throw new PaperSessionError(
      "연결된 Backtest의 비용 가정이 탐색 검증 기준과 달라 Paper 준비를 중단했습니다.",
      "BACKTEST_COST_MISMATCH",
    );
  }
}

/**
 * Authenticated Paper handoffs may link only to a persisted completed user run
 * owned by the actor and produced for this exact canonical strategy identity.
 * The request may name a run, but it cannot supply its evidence or cost rates.
 */
function assertPaperBacktestEvidence(input: {
  backtestRunId: string;
  strategy: StoredStrategy;
  actor: ResourceActor;
  symbol?: string | null;
  timeframe?: string | null;
  exactSingleSymbol?: boolean;
  researchJobId?: string | null;
}): NonNullable<ReturnType<typeof getSavedBacktest>> {
  // Prevent path traversal before getSavedBacktest joins the ID to its store root.
  if (!/^bt_[a-zA-Z0-9_-]{1,120}$/.test(input.backtestRunId)) {
    throw invalidPaperBacktestEvidence();
  }
  let evidence: ReturnType<typeof getSavedBacktest>;
  try {
    evidence = getSavedBacktest(input.backtestRunId);
  } catch {
    throw invalidPaperBacktestEvidence();
  }
  const report = evidence?.report;
  const symbols = (report?.symbols ?? [report?.symbol])
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.toUpperCase());
  const configuredSymbols = (evidence?.config?.symbols ?? [])
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.toUpperCase());
  if (
    !evidence ||
    evidence.id !== input.backtestRunId ||
    evidence.status !== "completed" ||
    evidence.sourceType !== "user_backtest_run" ||
    evidence.ownerUserId !== input.actor.userId ||
    report?.dataSource !== "binance" ||
    report.validation?.noRealOrders !== true ||
    evidence.strategyId !== input.strategy.id ||
    report.strategyId !== input.strategy.id ||
    !input.strategy.strategyHash ||
    evidence.strategyHash !== input.strategy.strategyHash ||
    report.strategyHash !== input.strategy.strategyHash ||
    (input.symbol && (input.exactSingleSymbol
      ? symbols.length !== 1 || symbols[0] !== input.symbol.trim().toUpperCase() ||
        configuredSymbols.length !== 1 || configuredSymbols[0] !== input.symbol.trim().toUpperCase()
      : !symbols.includes(input.symbol.trim().toUpperCase()))) ||
    (input.timeframe && (
      report.timeframe.trim().toLowerCase() !== input.timeframe.trim().toLowerCase() ||
      (input.exactSingleSymbol && evidence.config.timeframe.trim().toLowerCase() !== input.timeframe.trim().toLowerCase())
    ))
  ) {
    throw invalidPaperBacktestEvidence();
  }
  if (input.researchJobId) {
    assertResearchBacktestCostParity({
      backtest: evidence!,
      strategy: input.strategy,
      researchJobId: input.researchJobId,
    });
  }
  return evidence;
}

export type PaperBacktestBaseline =
  | { status: "not_linked" }
  | { status: "unavailable" }
  | {
      status: "verified";
      runId: string;
      strategyHash: string;
      symbol: string;
      timeframe: string;
      fromDate: string | null;
      toDate: string | null;
      actualFirstCandleTime: string | null;
      actualLastCandleTime: string | null;
      candleCount: number | null;
      metrics: {
        totalReturn: number | null;
        mdd: number | null;
        tradeCount: number | null;
        winRate: number | null;
        profitFactor: number | null;
      };
    };

export type PaperBacktestBaselineCustomerView =
  | { status: "not_linked" | "unavailable" }
  | {
      status: "verified";
      symbol: string;
      timeframe: string;
      fromDate: string | null;
      toDate: string | null;
      actualFirstCandleTime: string | null;
      actualLastCandleTime: string | null;
      candleCount: number | null;
      metrics: {
        totalReturn: number | null;
        mdd: number | null;
        tradeCount: number | null;
        winRate: number | null;
        profitFactor: number | null;
      };
    };

function finitePaperEvidenceMetric(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Read-only projection of linked Backtest evidence after reusing the same
 * ownership, execution-source, strategy-hash, symbol, and timeframe checks
 * enforced when Paper is prepared. */
export function readPaperBacktestBaseline(input: {
  session: PaperSession;
  strategy: StoredStrategy;
  actor: ResourceActor;
}): PaperBacktestBaseline {
  if (
    !canReadOwnedResource(input.actor, input.session) ||
    input.session.strategyId !== input.strategy.id ||
    !input.session.strategyHash ||
    input.session.strategyHash !== input.strategy.strategyHash
  ) return { status: "unavailable" };

  let currentResearchLink: { jobId: string | null; iteration: number | null };
  try {
    currentResearchLink = resolvePaperResearchLink(input.strategy, {
      strategyId: input.strategy.id,
    });
  } catch {
    return { status: "unavailable" };
  }
  if (
    input.session.sourceResearchJobId !== currentResearchLink.jobId ||
    input.session.sourceTrialIteration !== currentResearchLink.iteration ||
    (input.session.sourceParamsHash ?? null) !==
      (input.strategy.sourceParamsHash ?? input.strategy.paramsHash ?? null)
  ) return { status: "unavailable" };

  const backtestRunId = input.session.backtestRunId ?? input.session.backtestResultId;
  if (!backtestRunId) return { status: "not_linked" };

  let evidence: NonNullable<ReturnType<typeof getSavedBacktest>>;
  try {
    evidence = assertPaperBacktestEvidence({
      backtestRunId,
      strategy: input.strategy,
      actor: input.actor,
      symbol: input.session.symbol,
      timeframe: input.session.timeframe,
      researchJobId: currentResearchLink.jobId,
    });
  } catch {
    return { status: "unavailable" };
  }

  const report = evidence.report;
  return {
    status: "verified",
    runId: evidence.id,
    strategyHash: evidence.strategyHash!,
    symbol: report.symbol,
    timeframe: report.timeframe,
    fromDate: report.fromDate,
    toDate: report.toDate,
    actualFirstCandleTime: report.actualFirstCandleTime,
    actualLastCandleTime: report.actualLastCandleTime,
    candleCount: finitePaperEvidenceMetric(report.candleCount),
    metrics: {
      totalReturn: finitePaperEvidenceMetric(report.totalReturn),
      mdd: finitePaperEvidenceMetric(report.mdd),
      tradeCount: finitePaperEvidenceMetric(report.tradeCount),
      winRate: finitePaperEvidenceMetric(report.winRate),
      profitFactor: finitePaperEvidenceMetric(report.profitFactor),
    },
  };
}

/** Customer-safe Paper session projection; omits run IDs and strategy hashes. */
export function projectPaperBacktestBaselineCustomerView(input: {
  session: PaperSession;
  actor: ResourceActor;
}): PaperBacktestBaselineCustomerView {
  const strategy = getStrategyById(input.session.strategyId);
  if (!strategy) return { status: "unavailable" };
  const baseline = readPaperBacktestBaseline({
    session: input.session,
    strategy,
    actor: input.actor,
  });
  if (baseline.status !== "verified") return baseline;
  const {
    runId: _runId,
    strategyHash: _strategyHash,
    ...customerView
  } = baseline;
  return customerView;
}

/** Removes service-only retry bindings before a Paper session crosses the API boundary. */
export function projectPaperSessionApiView(
  session: PaperSession,
): Omit<PaperSession, "preparationRequestIdentity"> & {
  ownershipStatus: PaperSessionOwnershipStatus;
  legacyUnspecifiedOwner: boolean;
  ownershipLabelKo: string | null;
} {
  const { preparationRequestIdentity: _internalBinding, ...apiSession } = session;
  return {
    ...apiSession,
    ownershipStatus: normalizeOwnerUserId(session.ownerUserId)
      ? "verified"
      : "ownership_unverified",
    ...legacyOwnershipMarker(session),
  };
}

export type PaperSessionAccessLookup =
  | { kind: "ok"; session: PaperSession }
  | { kind: "ownership_unverified"; session: PaperSession }
  | { kind: "not_found" };

export function inspectPaperSessionAccessById(
  id: string,
  options?: PaperSessionServiceOptions,
): PaperSessionAccessLookup {
  const session = getPaperSession(id, options);
  if (!session) return { kind: "not_found" };
  if (!options?.actor) return { kind: "ok", session };
  const indexOwnerUserId = getPaperSessionIndexOwner(session.id, options);
  const resolution = resolvePaperSessionOwnership(session, {
    indexOwnerUserId,
  });
  if (resolution.status === "ownership_unverified") {
    return { kind: "ownership_unverified", session };
  }
  if (resolution.ownerUserId !== options.actor.userId) {
    return { kind: "not_found" };
  }
  return {
    kind: "ok",
    session: attachResolvedPaperSessionOwner(session, resolution),
  };
}

export function countUnverifiedLegacyPaperSessions(
  options?: PaperSessionServiceOptions,
): number {
  const sessions = listPaperSessions(options);
  const indexOwners = listPaperSessionIndexOwners(options);
  let count = 0;
  for (const session of sessions) {
    const resolution = resolvePaperSessionOwnership(session, {
      indexOwnerUserId: indexOwners.get(session.id) ?? null,
    });
    if (resolution.status === "ownership_unverified") count += 1;
  }
  return count;
}

function invalidPaperBacktestEvidence(): PaperSessionError {
  return new PaperSessionError(
    "The saved Backtest evidence is unavailable or does not match this strategy and account.",
    "BACKTEST_EVIDENCE_INVALID",
  );
}

export function getActivePaperSessionService(
  options?: PaperSessionServiceOptions,
): PaperSession | null {
  const session = getCurrentPaperSession(options);
  if (!session) return null;
  if (!options?.actor) return session;
  const indexOwnerUserId = getPaperSessionIndexOwner(session.id, options);
  const resolution = resolvePaperSessionOwnership(session, {
    indexOwnerUserId,
  });
  if (
    resolution.status !== "verified" ||
    !canActorAccessPaperSession(options.actor, session, { indexOwnerUserId })
  ) {
    return null;
  }
  return attachResolvedPaperSessionOwner(session, resolution);
}

export function getExecutablePaperSessionService(
  options?: PaperSessionServiceOptions,
): PaperSession | null {
  return getExecutablePaperSession(options);
}

export function getPaperSessionById(
  id: string,
  options?: PaperSessionServiceOptions,
): PaperSession | null {
  const lookup = inspectPaperSessionAccessById(id, options);
  return lookup.kind === "ok" ? lookup.session : null;
}

export function listPaperSessionsService(
  options?: PaperSessionServiceOptions,
): PaperSession[] {
  const sessions = listPaperSessions(options);
  if (!options?.actor) return sessions;
  const indexOwners = listPaperSessionIndexOwners(options);
  const out: PaperSession[] = [];
  for (const session of sessions) {
    const indexOwnerUserId = indexOwners.get(session.id) ?? null;
    const resolution = resolvePaperSessionOwnership(session, {
      indexOwnerUserId,
    });
    if (
      resolution.status === "verified" &&
      resolution.ownerUserId === options.actor.userId
    ) {
      out.push(attachResolvedPaperSessionOwner(session, resolution));
    }
  }
  return out;
}

/**
 * Explicit human approval: ready|pending_approval → active, then start executor.
 */
export async function approveAndStartPaperSession(
  input: {
    sessionId: string;
    strategyId?: string;
    idempotencyKey?: string;
  },
  options?: PaperSessionServiceOptions,
): Promise<PaperSession> {
  const session = getPaperSession(input.sessionId, options);
  if (!session) {
    throw new PaperSessionError(
      `session not found: ${input.sessionId}`,
      "NOT_FOUND",
    );
  }
  assertSessionOwner(session, options, "write");
  assertSessionIdMatch(session, input.sessionId);
  if (input.strategyId) {
    assertSessionStrategyMatch(session, input.strategyId);
  }
  assertPaperStrategyExecutionSupported(session.strategyId, session);
  if (shouldManageExecutor(options)) assertPaperRuntimeNotLive();

  const operation = applyPaperLifecycleTransition({
    action: "approveAndStart",
    sessionId: session.id,
    strategyId: input.strategyId,
    idempotencyKey: input.idempotencyKey,
    options,
    targetStatus: "active",
    transition: (current) => {
      const approvedStrategy = getStrategyById(current.strategyId);
      if (!approvedStrategy?.strategyHash || approvedStrategy.strategyHash !== current.strategyHash) {
        throw new PaperSessionError(
          "전략 정의가 승인 후 변경되어 Paper 실행을 시작하지 않았습니다. 최신 전략으로 다시 검토해 주세요.",
          "STRATEGY_CHANGED_AFTER_APPROVAL",
        );
      }
      const ready = current.status === "pending_approval"
        ? markPaperSessionReady(current.id, options)
        : current;
      return activatePaperSession(ready.id, options);
    },
  });
  if (operation.completed) return operation.session;
  const activated = operation.session;

  if (shouldManageExecutor(options)) {
    try {
      if (!paperExecutorOwnsSession(activated.id)) {
        await startExecutorSafe(activated.id, { resetPaperRiskState: !operation.replayed });
      }
    } catch (err) {
      failPaperSessionIfCurrentActiveVersion(
        activated.id,
        err instanceof Error ? err.message : "executor start failed",
        activated.version,
        options,
      );
      throw err;
    }
  }

  completePaperLifecycleReceipt(operation.receipt, options);
  return getPaperSession(activated.id, options) ?? activated;
}

/**
 * Prepare + approve in one commercial start (Paper page).
 * Still requires explicit call — never auto-starts from URL alone.
 */
export async function startPaperSessionFromStrategy(
  input: PreparePaperSessionInput & {
    idempotencyKey?: string;
  },
  options?: PaperSessionServiceOptions,
): Promise<PaperSession> {
  return withPaperSessionStoreWriteLockAsync(options, async () => {
  const drawdownDeviationAlertThresholdPct = resolvePaperDrawdownAlertThreshold(
    input.drawdownDeviationAlertThresholdPct,
  );
  const requestedStrategy = getStrategyById(input.strategyId);
  if (
    !requestedStrategy ||
    requestedStrategy.strategyType !== "condition_builder" ||
    requestedStrategy.definition?.eventSequence != null
  ) assertPaperStrategyExecutionSupported(input.strategyId);

  const idempotencyKey = input.idempotencyKey?.trim();
  if (idempotencyKey) {
    const ownerId = options?.actor?.userId ?? input.ownerUserId?.trim() ?? null;
    const strategy = getStrategyById(input.strategyId);
    if (options?.actor && (!strategy || !canExecuteStoredStrategy(options.actor, strategy))) {
      throw new PaperSessionError("Strategy not found or unavailable", "STRATEGY_ACCESS_DENIED");
    }
    const backtestRunId = input.backtestRunId ?? input.backtestResultId ?? null;
    if (options?.actor && backtestRunId && strategy) {
      assertPaperBacktestEvidence({
        backtestRunId,
        strategy,
        actor: options.actor,
        symbol: input.symbol,
        timeframe: input.timeframe,
        researchJobId: resolvePaperResearchLink(strategy, input).jobId,
      });
    }

    const request = {
      strategyId: input.strategyId.trim(),
      ownerId,
      virtualBalance: input.virtualBalance ?? null,
      drawdownDeviationAlertThresholdPct,
      backtestRunId,
      sourceResearchJobId: input.sourceResearchJobId ?? input.linkedJobId ?? null,
      sourceTrialIteration: input.sourceTrialIteration ?? null,
      symbol: input.symbol ?? null,
      timeframe: input.timeframe ?? null,
      requireApproval: false,
    };
    const claim = claimDirectPaperRequest({
      operation: "start",
      key: idempotencyKey,
      ownerId,
      request,
      options,
    });
    if (claim.kind === "in_flight") {
      const preparationKeyHash = directPaperRequestKeyHash("prepare", ownerId, idempotencyKey);
      const preparationReceipt = readDirectPaperStartReceipt(
        paperRequestReceiptPath(options, "prepare", preparationKeyHash),
      );
      if (
        !claim.file ||
        !claim.receipt ||
        !preparationReceipt ||
        preparationReceipt.ownerId !== ownerId ||
        preparationReceipt.keyHash !== preparationKeyHash ||
        preparationReceipt.state !== "completed" ||
        !preparationReceipt.sessionId ||
        (claim.receipt.sessionId !== null && claim.receipt.sessionId !== preparationReceipt.sessionId)
      ) {
        throw new PaperSessionError(
          "Paper 시작 결과를 확인할 수 없어 중복 실행을 차단했습니다. 세션 상태를 확인한 뒤 새 승인으로 진행해 주세요.",
          "IDEMPOTENCY_OUTCOME_UNKNOWN",
        );
      }

      // Only reconcile the outer receipt after the exact prepared session and
      // approve/start lifecycle receipt are durably complete. This path never
      // calls the approval/start transition or touches the executor.
      const prepared = preparePaperSessionService(
        {
          ...input,
          drawdownDeviationAlertThresholdPct,
          requireApproval: false,
          ownerUserId: options?.actor?.userId ?? input.ownerUserId,
        },
        options,
      );
      if (prepared.id !== preparationReceipt.sessionId) {
        throw new PaperSessionError(
          "Paper 시작 영수증과 준비된 세션이 일치하지 않아 복구를 중단했습니다.",
          "IDEMPOTENCY_OUTCOME_UNKNOWN",
        );
      }
      const outcome = ownerId
        ? readPaperLifecycleActivityOutcome({
            ownerUserId: ownerId,
            operation: "start",
            idempotencyKey,
            strategyId: prepared.strategyId,
            paperSessionId: prepared.id,
            requireCompleted: true,
          }, options)
        : null;
      if (
        !outcome ||
        outcome.status !== "active" ||
        outcome.sessionId !== prepared.id ||
        outcome.version !== prepared.version
      ) {
        throw new PaperSessionError(
          "Paper 시작 lifecycle 완료를 검증할 수 없어 복구를 중단했습니다.",
          "IDEMPOTENCY_OUTCOME_UNKNOWN",
        );
      }
      completeDirectPaperRequest({ kind: "claimed", file: claim.file, receipt: claim.receipt }, prepared.id);
      return prepared;
    }
    if (claim.kind === "completed") {
      const existing = getPaperSession(claim.sessionId, options);
      if (
        !existing ||
        existing.id !== claim.sessionId ||
        (existing.ownerUserId ?? null) !== ownerId ||
        existing.strategyId !== input.strategyId.trim()
      ) {
        throw new PaperSessionError(
          "Paper 시작 결과 기록과 저장된 세션이 일치하지 않아 요청을 중단했습니다.",
          "IDEMPOTENCY_OUTCOME_UNKNOWN",
        );
      }
      assertSessionOwner(existing, options, "read");
      if (!options?.actor && !existing.preparationRequestIdentity) {
        // Legacy trusted callers may not have an authenticated prepare
        // receipt. The completed direct-start receipt still binds the exact
        // request to its immutable session ID, so validate that persisted
        // session directly instead of calling the non-idempotent legacy
        // prepare path (which could otherwise allocate a second session).
        const persistedStrategy = getStrategyById(input.strategyId);
        const validStatuses: PaperSession["status"][] = [
          "pending_approval", "ready", "active", "paused", "risk_halted", "stopped", "failed",
        ];
        const expectedTimeframe = input.timeframe ?? (
          typeof persistedStrategy?.definition?.timeframe === "string"
            ? persistedStrategy.definition.timeframe
            : persistedStrategy && persistedStrategy.timeframe !== "unknown"
              ? persistedStrategy.timeframe
              : null
        );
        const createdAt = Date.parse(existing.createdAt);
        const receiptCreatedAt = Date.parse(claim.receipt.createdAt);
        const matchesDirectStart = Boolean(
          persistedStrategy &&
          existing.id === claim.sessionId && existing.sessionId === claim.sessionId &&
          existing.ownerUserId === ownerId && existing.strategyId === persistedStrategy.id &&
          existing.strategyHash === persistedStrategy.strategyHash &&
          existing.paramsHash === (persistedStrategy.paramsHash ?? "") &&
          existing.virtualBalance === (input.virtualBalance ?? DEFAULT_VIRTUAL_BALANCE) &&
          existing.drawdownDeviationAlertThresholdPct === drawdownDeviationAlertThresholdPct &&
          existing.backtestRunId === (input.backtestRunId ?? input.backtestResultId ?? null) &&
          existing.sourceResearchJobId === (input.sourceResearchJobId ?? input.linkedJobId ?? null) &&
          existing.sourceTrialIteration === (input.sourceTrialIteration ?? null) &&
          existing.symbol === (input.symbol ? String(input.symbol).toUpperCase() : null) &&
          existing.timeframe === expectedTimeframe &&
          !existing.conditionBuilderCostSnapshot &&
          existing.mode === "paper" && existing.exchangeCalled === false &&
          Number.isFinite(createdAt) && Number.isFinite(receiptCreatedAt) &&
          createdAt >= receiptCreatedAt && validStatuses.includes(existing.status)
        );
        if (!matchesDirectStart) {
          throw new PaperSessionError(
            "Paper 시작 결과 기록과 저장된 세션이 일치하지 않아 요청을 중단했습니다.",
            "IDEMPOTENCY_OUTCOME_UNKNOWN",
          );
        }
        assertPaperStrategyExecutionSupported(existing.strategyId, existing);
        return existing;
      }
      // The direct-start receipt binds the original request, while the
      // canonical prepare receipt binds that request to every persisted
      // session identity/configuration field. Re-read through the prepare
      // service so a same-key replay cannot return a session whose strategy,
      // parameters, Paper mode, or request-bound settings were changed later.
      const verified = preparePaperSessionService({
        ...input,
        drawdownDeviationAlertThresholdPct,
        requireApproval: false,
        ownerUserId: options?.actor?.userId ?? input.ownerUserId,
      }, options);
      if (verified.id !== claim.sessionId) {
        throw new PaperSessionError(
          "Paper 시작 결과 기록과 준비된 세션의 요청 연결이 일치하지 않아 요청을 중단했습니다.",
          "IDEMPOTENCY_OUTCOME_UNKNOWN",
        );
      }
      assertPaperStrategyExecutionSupported(verified.strategyId, verified);
      return verified;
    }

    const prepared = preparePaperSessionService(
      {
        ...input,
        drawdownDeviationAlertThresholdPct,
        requireApproval: false,
        ownerUserId: options?.actor?.userId ?? input.ownerUserId,
      },
      options,
    );
    const started = await approveAndStartPaperSession(
      {
        sessionId: prepared.id,
        strategyId: prepared.strategyId,
        idempotencyKey,
      },
      options,
    );
    completeDirectPaperRequest(claim, started.id);
    return started;
  }

  const prepared = preparePaperSessionService(
    { ...input, drawdownDeviationAlertThresholdPct, requireApproval: false },
    options,
  );
  return approveAndStartPaperSession(
    {
      sessionId: prepared.id,
      strategyId: prepared.strategyId,
      idempotencyKey: input.idempotencyKey,
    },
    options,
  );
  });
}

export async function pausePaperSessionService(
  input: {
    sessionId: string;
    strategyId?: string;
    idempotencyKey?: string;
  },
  options?: PaperSessionServiceOptions,
): Promise<PaperSession> {
  const session = getPaperSession(input.sessionId, options);
  if (!session) {
    throw new PaperSessionError(
      `session not found: ${input.sessionId}`,
      "NOT_FOUND",
    );
  }
  assertSessionOwner(session, options, "write");
  assertSessionIdMatch(session, input.sessionId);
  if (input.strategyId) assertSessionStrategyMatch(session, input.strategyId);

  const operation = applyPaperLifecycleTransition({
    action: "pause",
    sessionId: session.id,
    strategyId: input.strategyId,
    idempotencyKey: input.idempotencyKey,
    options,
    targetStatus: "paused",
    transition: (current) => pausePaperSession(current.id, options),
  });
  if (operation.completed) return operation.session;
  const paused = operation.session;
  if (shouldManageExecutor(options)) {
    await stopExecutorSafe(session.id);
  }
  completePaperLifecycleReceipt(operation.receipt, options);
  return paused;
}

export async function resumePaperSessionService(
  input: {
    sessionId: string;
    strategyId?: string;
    idempotencyKey?: string;
  },
  options?: PaperSessionServiceOptions,
): Promise<PaperSession> {
  const session = getPaperSession(input.sessionId, options);
  if (!session) {
    throw new PaperSessionError(
      `session not found: ${input.sessionId}`,
      "NOT_FOUND",
    );
  }
  assertSessionOwner(session, options, "write");
  assertSessionIdMatch(session, input.sessionId);
  if (input.strategyId) assertSessionStrategyMatch(session, input.strategyId);
  assertPaperStrategyExecutionSupported(session.strategyId, session);
  if (shouldManageExecutor(options)) assertPaperRuntimeNotLive();

  const operation = applyPaperLifecycleTransition({
    action: "resume",
    sessionId: session.id,
    strategyId: input.strategyId,
    idempotencyKey: input.idempotencyKey,
    options,
    targetStatus: "active",
    transition: (current) => resumePaperSession(current.id, options),
  });
  if (operation.completed) return operation.session;
  const resumed = operation.session;
  if (shouldManageExecutor(options)) {
    try {
      if (!paperExecutorOwnsSession(resumed.id)) await startExecutorSafe(resumed.id);
    } catch (err) {
      // Keep session active for retry; surface error.
      throw err;
    }
  }
  completePaperLifecycleReceipt(operation.receipt, options);
  return resumed;
}

export async function stopPaperSessionService(
  input: {
    sessionId: string;
    strategyId?: string;
    stopReason?: string;
    idempotencyKey?: string;
  },
  options?: PaperSessionServiceOptions,
): Promise<PaperSession> {
  const session = getPaperSession(input.sessionId, options);
  if (!session) {
    throw new PaperSessionError(
      `session not found: ${input.sessionId}`,
      "NOT_FOUND",
    );
  }
  assertSessionOwner(session, options, "write");
  assertSessionIdMatch(session, input.sessionId);
  if (input.strategyId) assertSessionStrategyMatch(session, input.strategyId);

  const stopReason = input.stopReason ?? "user_stop";
  const operation = applyPaperLifecycleTransition({
    action: "stop",
    sessionId: session.id,
    strategyId: input.strategyId,
    idempotencyKey: input.idempotencyKey,
    stopReason,
    options,
    targetStatus: "stopped",
    transition: (current) => stopPaperSession(current.id, options, stopReason),
  });
  if (operation.completed) return operation.session;
  const stopped = operation.session;
  if (shouldManageExecutor(options)) {
    await stopExecutorSafe(session.id);
  }
  completePaperLifecycleReceipt(operation.receipt, options);
  return stopped;
}

/**
 * Official risk-halt reconciliation. Persists session status only.
 * Never starts or resumes the Paper executor.
 */
export function haltPaperSessionForRiskService(
  input: { sessionId: string; lastError: string },
  options?: PaperSessionServiceOptions,
): PaperSession {
  const halted = haltPaperSessionForRisk(input.sessionId, input.lastError, options);
  recordPersistedPaperRiskHalt(halted);
  return halted;
}

/**
 * After process restart: session disk is authoritative.
 * - active remains active so boot runtime recovery can restore the executor
 * - paused → remains paused (operator pause wins)
 * - risk_halted → remains risk_halted (no auto-resume)
 * - stopped/failed → unchanged
 * - ready/pending → unchanged (never auto-start)
 * Does not start or stop the executor. Does not create sessions.
 */
export function recoverPaperSessionsAfterRestart(
  options?: PaperSessionServiceOptions,
): {
  recovered: PaperSession[];
  safePaused: string[];
  notes: string[];
} {
  const notes: string[] = [];
  const safePaused: string[] = [];
  const recovered: PaperSession[] = [];

  for (const session of listPaperSessions(options)) {
    recovered.push(session);
    if (session.status === "active") {
      notes.push(
        `session ${session.id} remains active (runtime restore eligible)`,
      );
    } else if (session.status === "paused") {
      notes.push(`session ${session.id} remains paused`);
    } else if (session.status === "risk_halted") {
      notes.push(
        `session ${session.id} remains risk_halted (explicit resume required, no auto-start)`,
      );
    } else if (session.status === "stopped" || session.status === "failed") {
      notes.push(`session ${session.id} remains ${session.status}`);
    } else {
      notes.push(
        `session ${session.id} remains ${session.status} (no auto-start)`,
      );
    }
  }

  return { recovered, safePaused, notes };
}

/** Heartbeat from executor while scanning an active session. */
export function recordPaperHeartbeat(
  sessionId: string,
  options?: PaperSessionServiceOptions,
): PaperSession | null {
  return touchPaperSessionHeartbeat(sessionId, options);
}

/**
 * Reject URL strategy overrides when a current session already owns identity.
 */
export function resolvePaperDisplayStrategyId(input: {
  urlStrategyId?: string | null;
  registryPaperActiveId?: string | null;
}): {
  strategyId: string | null;
  source: "session" | "url" | "registry" | "none";
  blockedUrlOverride: boolean;
} {
  const current = getCurrentPaperSession();
  if (current) {
    const url = input.urlStrategyId?.trim() || null;
    const blocked = Boolean(url && url !== current.strategyId);
    return {
      strategyId: current.strategyId,
      source: "session",
      blockedUrlOverride: blocked,
    };
  }
  if (input.urlStrategyId?.trim()) {
    return {
      strategyId: input.urlStrategyId.trim(),
      source: "url",
      blockedUrlOverride: false,
    };
  }
  if (input.registryPaperActiveId?.trim()) {
    return {
      strategyId: input.registryPaperActiveId.trim(),
      source: "registry",
      blockedUrlOverride: false,
    };
  }
  return { strategyId: null, source: "none", blockedUrlOverride: false };
}

export type PreparePaperFromResultsInput = {
  strategyId: string;
  /** Stable approval/tool request identity for crash-safe prepare replay. */
  idempotencyKey?: string;
  expectedStrategyHash?: string | null;
  backtestRunId?: string | null;
  backtestResultId?: string | null;
  symbol?: string | null;
  timeframe?: string | null;
  sourceResearchJobId?: string | null;
  sourceTrialIteration?: number | null;
  /** When true, reject atomically if another nonterminal session now occupies the slot. */
  requireEmptySlot?: boolean;
};

export type PreparePaperFromResultsResult = {
  strategy: StoredStrategy;
  session: PaperSession;
  paperApprovalDeepLink: string;
};

/**
 * Commercial Results/Backtest handoff — prepare pending_approval session only.
 * Never auto-starts execution. Registry paperActive syncs inside preparePaperSession.
 */
export function preparePaperFromResults(
  input: PreparePaperFromResultsInput,
  options?: PaperSessionServiceOptions,
): PreparePaperFromResultsResult {
  const strategyId = input.strategyId?.trim();
  if (!strategyId) {
    throw new PaperSessionError("strategyId required", "STRATEGY_REQUIRED");
  }

  const session = preparePaperSessionService(
    {
      strategyId,
      idempotencyKey: input.idempotencyKey,
      expectedStrategyHash: input.expectedStrategyHash ?? null,
      backtestRunId: input.backtestRunId ?? input.backtestResultId ?? null,
      backtestResultId: input.backtestResultId ?? input.backtestRunId ?? null,
      symbol: input.symbol ?? null,
      timeframe: input.timeframe ?? null,
      sourceResearchJobId: input.sourceResearchJobId ?? null,
      sourceTrialIteration: input.sourceTrialIteration ?? null,
      requireEmptySlot: input.requireEmptySlot ?? false,
      requireApproval: true,
    },
    options,
  );

  const strategy = getStrategyById(strategyId);
  if (!strategy) {
    throw new PaperSessionError(
      `strategy not found after prepare: ${strategyId}`,
      "STRATEGY_NOT_FOUND",
    );
  }

  const paperApprovalDeepLink = `/paper-trading?strategyId=${encodeURIComponent(strategyId)}&sessionId=${encodeURIComponent(session.id)}`;

  return {
    strategy,
    session,
    paperApprovalDeepLink,
  };
}

export type PaperBotRestartGateResult = {
  ok: boolean;
  mode: "PAPER";
  message: string;
  serviceState: "paper";
  blockedReasons?: string[];
  errorCode?: string;
  sessionId?: string | null;
  sessionStatus?: string | null;
  expectedStrategyId?: string | null;
};

/**
 * Legacy /api/bot/restart gate — requires authoritative active session.
 * Does not create session truth or mutate registry flags.
 */
export async function restartPaperBotGuarded(
  input?: {
    strategyId?: string | null;
  },
  options?: PaperSessionServiceOptions,
): Promise<PaperBotRestartGateResult> {
  const current = getCurrentPaperSession(options);
  if (!current) {
    const latest = listPaperSessions(options)
      .slice()
      .sort(
        (a, b) =>
          new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
      )[0];
    if (latest?.status === "stopped") {
      return {
        ok: false,
        mode: "PAPER",
        message:
          "Paper 세션이 종료되었습니다. Results 또는 Paper 화면에서 새 세션을 준비하세요.",
        serviceState: "paper",
        blockedReasons: ["SESSION_STOPPED"],
        errorCode: "SESSION_STOPPED",
        sessionId: latest.id,
        sessionStatus: latest.status,
        expectedStrategyId: latest.strategyId,
      };
    }
    if (latest?.status === "failed") {
      return {
        ok: false,
        mode: "PAPER",
        message: "Paper 세션이 실패 상태입니다. 새 세션을 준비하세요.",
        serviceState: "paper",
        blockedReasons: ["SESSION_FAILED"],
        errorCode: "SESSION_FAILED",
        sessionId: latest.id,
        sessionStatus: latest.status,
        expectedStrategyId: latest.strategyId,
      };
    }
    return {
      ok: false,
      mode: "PAPER",
      message:
        "Paper 세션이 없습니다. Results 또는 Paper 화면에서 준비·승인 후 시작하세요.",
      serviceState: "paper",
      blockedReasons: ["NO_PAPER_SESSION"],
      errorCode: "NO_PAPER_SESSION",
      sessionId: null,
      sessionStatus: null,
    };
  }

  if (current.status !== "active") {
    const code =
      current.status === "pending_approval"
        ? "SESSION_PENDING_APPROVAL"
        : current.status === "ready"
          ? "SESSION_NOT_STARTED"
          : current.status === "paused"
            ? "SESSION_PAUSED"
            : current.status === "stopped"
              ? "SESSION_STOPPED"
              : current.status === "failed"
                ? "SESSION_FAILED"
                : "SESSION_NOT_EXECUTABLE";
    return {
      ok: false,
      mode: "PAPER",
      message: `Paper 세션이 ${current.status} 상태입니다. 재시작하려면 active 세션이 필요합니다.`,
      serviceState: "paper",
      blockedReasons: [code],
      errorCode: code,
      sessionId: current.id,
      sessionStatus: current.status,
      expectedStrategyId: current.strategyId,
    };
  }

  const requested = input?.strategyId?.trim() || null;
  if (requested && requested !== current.strategyId) {
    return {
      ok: false,
      mode: "PAPER",
      message: `요청 strategyId(${requested})가 활성 Paper 세션(${current.strategyId})과 일치하지 않습니다.`,
      serviceState: "paper",
      blockedReasons: ["STRATEGY_MISMATCH"],
      errorCode: "STRATEGY_MISMATCH",
      sessionId: current.id,
      sessionStatus: current.status,
      expectedStrategyId: current.strategyId,
    };
  }

  if (options?.manageExecutor === false) {
    return {
      ok: true,
      mode: "PAPER",
      message: `Paper executor restart validated for session ${current.id.slice(0, 12)}… (simulated only)`,
      serviceState: "paper",
      sessionId: current.id,
      sessionStatus: current.status,
      expectedStrategyId: current.strategyId,
    };
  }

  const runtime = getRuntimeState();
  if (runtime.running && runtime.mode === "LIVE") {
    return {
      ok: false,
      mode: "PAPER",
      message: "실전 실행기가 활성화되어 있어 Paper 실행기를 재시작하지 않았습니다.",
      serviceState: "paper",
      blockedReasons: ["PAPER_RUNTIME_LIVE_CONFLICT"],
      errorCode: "PAPER_RUNTIME_LIVE_CONFLICT",
      sessionId: current.id,
      sessionStatus: current.status,
      expectedStrategyId: current.strategyId,
    };
  }

  const { startBotRuntime } = await import("../botRuntime");
  await stopExecutorSafe(current.id);
  const started = await startBotRuntime();
  if (!started.ok) {
    return {
      ok: false,
      mode: "PAPER",
      message: started.message,
      serviceState: "paper",
      blockedReasons: started.blockedReasons ?? ["EXECUTOR_RESTART_FAILED"],
      errorCode: "EXECUTOR_RESTART_FAILED",
      sessionId: current.id,
      sessionStatus: current.status,
      expectedStrategyId: current.strategyId,
    };
  }

  return {
    ok: true,
    mode: "PAPER",
    message: `Paper executor restarted for session ${current.id.slice(0, 12)}… (simulated only)`,
    serviceState: "paper",
    sessionId: current.id,
    sessionStatus: current.status,
    expectedStrategyId: current.strategyId,
  };
}
