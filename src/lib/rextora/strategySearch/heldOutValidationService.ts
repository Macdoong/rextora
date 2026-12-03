import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { OhlcvCandle } from "../data/ohlcvTypes";
import { expectedBarCount, resolveTimeframe } from "../data/timeframes";
import { loadHistoricalCandles } from "../data/historicalCandleLoader";
import { computeParamsHash } from "../strategy/strategyHash";
import { strategySearchRoot } from "../storage/runtimePaths";
import { evaluateCandidateAcrossWindows } from "./backtestAdapter";
import { isEvaluationCancelledError } from "./evaluationCancellation";
import type { StrategySearchEvaluationControl } from "./searchEvaluationControl";
import { getSearchJob, getSearchTrial, type StrategySearchStoreOptions } from "./jobStore";
import { listJobDataEvidenceAttempts, hashCandleInput } from "./jobDataEvidence";
import { getJobExecutionProfile, resolveProfileEventSequenceCostModel } from "./jobExecutionProfile";
import { buildResearchResultsSummary } from "./researchResultsSummary";
import type { TrainingCandleEvidence } from "./heldOutValidationReservation";
import {
  loadHeldOutValidationArtifact,
  saveHeldOutValidationArtifact,
  type FrozenValidationCandidate,
  type HeldOutValidationArtifact,
} from "./heldOutValidationStore";
import {
  candidateSetSnapshotSha256,
  candidateSnapshotSha256 as frozenCandidateSnapshotSha256,
  loadHeldOutCandidateSetArtifact as loadCandidateSetArtifact,
  saveHeldOutCandidateSetArtifact,
  type FrozenCandidateSetMember,
  type HeldOutCandidateSetArtifact,
} from "./heldOutCandidateSetStore";

export class HeldOutValidationServiceError extends Error {
  constructor(
    readonly code:
      | "JOB_NOT_FOUND"
      | "JOB_NOT_COMPLETED"
      | "RESERVATION_NOT_FOUND"
      | "NO_QUALIFIED_CANDIDATE"
      | "CANDIDATE_EVIDENCE_MISMATCH"
      | "TRAINING_EVIDENCE_INCOMPLETE"
      | "HELD_OUT_DATA_INVALID"
      | "HELD_OUT_WINDOW_ALREADY_EXPOSED"
      | "VALIDATION_ALREADY_RUNNING"
      | "VALIDATION_ARTIFACT_MISMATCH"
      | "CANDIDATE_SET_SIZE_INVALID"
      | "CANDIDATE_SET_GROUP_MISMATCH"
      | "RUNTIME_BUDGET_EXCEEDED",
    message = code,
  ) {
    super(message);
    this.name = "HeldOutValidationServiceError";
  }
}

export const HELD_OUT_WINDOW_ALREADY_EXPOSED_MESSAGE =
  "예약된 독립 검증 구간은 같은 소유자의 이전 검증에서 이미 사용되어 재사용할 수 없습니다. 새 구간으로 다시 탐색해 주세요.";
export const HELD_OUT_CANDIDATE_SET_MAX_RUNTIME_MS = 5 * 60_000;

export interface HeldOutValidationServiceDeps {
  loadCandles?: typeof loadHistoricalCandles;
  evaluate?: typeof evaluateCandidateAcrossWindows;
  now?: () => number;
  /** Absolute fold deadline; enforced during data loading and cooperative Backtest evaluation. */
  deadlineAtMs?: number;
}

function rootDir(options?: StrategySearchStoreOptions): string {
  return path.resolve(options?.rootDir ?? strategySearchRoot());
}

function lockPath(jobId: string, options?: StrategySearchStoreOptions): string {
  return path.join(rootDir(options), "jobs", `${jobId}.heldout-validation.lock`);
}

function acquireLock(jobId: string, options?: StrategySearchStoreOptions): () => void {
  const target = lockPath(jobId, options);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const create = () => {
    const fd = fs.openSync(target, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  };
  try {
    create();
  } catch (error) {
    if (!error || typeof error !== "object" || !("code" in error) || error.code !== "EEXIST") throw error;
    let ownerPid: number | null = null;
    try {
      const parsed = JSON.parse(fs.readFileSync(target, "utf8")) as { pid?: unknown };
      if (typeof parsed.pid === "number" && Number.isInteger(parsed.pid)) ownerPid = parsed.pid;
    } catch {
      // A partially written lock is treated as live; never break an unknown owner.
    }
    if (ownerPid == null || isProcessAlive(ownerPid)) {
      throw new HeldOutValidationServiceError("VALIDATION_ALREADY_RUNNING");
    }
    fs.unlinkSync(target);
    try {
      create();
    } catch {
      throw new HeldOutValidationServiceError("VALIDATION_ALREADY_RUNNING");
    }
  }
  return () => {
    try {
      const parsed = JSON.parse(fs.readFileSync(target, "utf8")) as { pid?: unknown };
      if (parsed.pid === process.pid) fs.unlinkSync(target);
    } catch {
      // A lock cleanup failure is surfaced by the next request as a busy state.
    }
  };
}

/** Exclude deletion while this job or its owner's validation scan is active. */
export function withHeldOutValidationDeletionLock<T>(
  jobId: string,
  ownerUserId: string,
  options: StrategySearchStoreOptions | undefined,
  work: () => T,
): T {
  const releaseJob = acquireLock(jobId, options);
  let releaseOwner: (() => void) | null = null;
  try {
    const ownerLockId = `owner_${crypto.createHash("sha256").update(ownerUserId).digest("hex")}`;
    releaseOwner = acquireLock(ownerLockId, options);
    return work();
  } finally {
    releaseOwner?.();
    releaseJob();
  }
}

export function isHeldOutValidationWindowPreviouslyExposed(input: {
  ownerUserId: string;
  jobId: string;
  symbols: readonly string[];
  timeframe: string;
  windows: readonly { fromOpenTime: number; toOpenTime: number }[];
  /** Exclude only the current artifact kind; another same-job artifact still conflicts. */
  excludeArtifactKind?: "single_candidate" | "candidate_set";
}, options?: StrategySearchStoreOptions): boolean {
  const jobsDirectory = path.join(rootDir(options), "jobs");
  if (!fs.existsSync(jobsDirectory)) return false;
  const symbols = new Set(input.symbols.map((symbol) => symbol.toUpperCase()));
  const singleSuffix = ".heldout-validation.json";
  const candidateSetSuffix = ".heldout-candidate-set.json";
  for (const filename of fs.readdirSync(jobsDirectory)) {
    const isSingle = filename.endsWith(singleSuffix);
    const isCandidateSet = filename.endsWith(candidateSetSuffix);
    if (!isSingle && !isCandidateSet) continue;
    const suffix = isSingle ? singleSuffix : candidateSetSuffix;
    const otherJobId = filename.slice(0, -suffix.length);
    const isCurrentArtifact = otherJobId === input.jobId && (
      (isSingle && (input.excludeArtifactKind ?? "single_candidate") === "single_candidate") ||
      (isCandidateSet && input.excludeArtifactKind === "candidate_set")
    );
    if (isCurrentArtifact) continue;
    const artifact = isSingle
      ? loadHeldOutValidationArtifact(otherJobId, options)
      : loadCandidateSetArtifact(otherJobId, options);
    const evidenceRows = artifact?.holdoutEvidence ?? [];
    if (artifact?.ownerUserId !== input.ownerUserId || evidenceRows.length === 0) continue;
    for (const evidence of evidenceRows) {
      if (
        !symbols.has(evidence.symbol.toUpperCase()) ||
        evidence.timeframe !== input.timeframe
      ) continue;
      const exposedFrom = Date.parse(evidence.actualFirstCandleUtc);
      const exposedTo = Date.parse(evidence.actualLastCandleUtc);
      if (!Number.isFinite(exposedFrom) || !Number.isFinite(exposedTo)) {
        throw new Error("HELD_OUT_VALIDATION_ARTIFACT_CORRUPT");
      }
      if (input.windows.some((window) =>
        window.fromOpenTime <= exposedTo && window.toOpenTime >= exposedFrom,
      )) {
        return true;
      }
    }
  }
  return false;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !!error && typeof error === "object" && "code" in error && error.code === "EPERM";
  }
}

function candidateSnapshotHash(candidate: FrozenValidationCandidate): string {
  return crypto.createHash("sha256").update(JSON.stringify(candidate)).digest("hex");
}

function verifyTrainingEvidence(
  rows: TrainingCandleEvidence[],
  timeframe: string,
) {
  const interval = resolveTimeframe(timeframe).intervalMs;
  for (const row of rows) {
    if (!row.actualFirstCandleUtc || !row.actualLastCandleUtc) {
      throw new HeldOutValidationServiceError("TRAINING_EVIDENCE_INCOMPLETE");
    }
    const first = Date.parse(row.actualFirstCandleUtc);
    const last = Date.parse(row.actualLastCandleUtc);
    if (
      !Number.isFinite(first) || !Number.isFinite(last) ||
      first % interval !== 0 || last % interval !== 0 ||
      expectedBarCount(first, last, interval) !== row.candleCount ||
      !/^[a-f0-9]{64}$/i.test(row.candleSha256)
    ) {
      throw new HeldOutValidationServiceError("TRAINING_EVIDENCE_INCOMPLETE");
    }
    if (row.timeframe !== timeframe || !row.attemptId) {
      throw new HeldOutValidationServiceError("TRAINING_EVIDENCE_INCOMPLETE");
    }
  }
  return rows.map((row) => ({ ...row }));
}

function trainingEvidenceForJob(
  jobId: string,
  symbols: readonly string[],
  timeframe: string,
  windows: readonly { id: string }[],
  options?: StrategySearchStoreOptions,
) {
  const attempts = listJobDataEvidenceAttempts(jobId, options)
    .filter((attempt) => attempt.status === "captured")
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const wanted = new Set(
    symbols.flatMap((symbol) => windows.map((window) => `${symbol}|${window.id}`)),
  );
  const attempt = attempts.find((candidate) => {
    const found = new Set(candidate.windows.map((window) => `${window.symbol}|${window.windowId}`));
    return [...wanted].every((key) => found.has(key));
  });
  if (!attempt) throw new HeldOutValidationServiceError("TRAINING_EVIDENCE_INCOMPLETE");
  const rows = attempt.windows.filter((row) => wanted.has(`${row.symbol}|${row.windowId}`));
  if (rows.length !== wanted.size || rows.some((row) => row.timeframe !== timeframe)) {
    throw new HeldOutValidationServiceError("TRAINING_EVIDENCE_INCOMPLETE");
  }
  return rows.map((row): TrainingCandleEvidence => {
    if (!row.actualFirstCandleUtc || !row.actualLastCandleUtc) {
      throw new HeldOutValidationServiceError("TRAINING_EVIDENCE_INCOMPLETE");
    }
    return {
      attemptId: attempt.attemptId,
      symbol: row.symbol,
      timeframe: row.timeframe,
      actualFirstCandleUtc: row.actualFirstCandleUtc,
      actualLastCandleUtc: row.actualLastCandleUtc,
      candleCount: row.candleCount,
      candleSha256: row.candleSha256,
      candleSpacingVerified: true,
    };
  });
}

function verifyAndSortCandles(
  candles: readonly OhlcvCandle[],
  input: { from: number; to: number; intervalMs: number },
): OhlcvCandle[] {
  const sorted = [...candles].sort((a, b) => a.openTime - b.openTime);
  if (
    sorted.length !== expectedBarCount(input.from, input.to, input.intervalMs) ||
    sorted[0]?.openTime !== input.from ||
    sorted[sorted.length - 1]?.openTime !== input.to
  ) {
    throw new HeldOutValidationServiceError("HELD_OUT_DATA_INVALID");
  }
  for (let index = 0; index < sorted.length; index += 1) {
    const candle = sorted[index]!;
    if (
      !Number.isFinite(candle.open) || !Number.isFinite(candle.high) ||
      !Number.isFinite(candle.low) || !Number.isFinite(candle.close) ||
      !Number.isFinite(candle.volume) ||
      (index > 0 && candle.openTime - sorted[index - 1]!.openTime !== input.intervalMs)
    ) {
      throw new HeldOutValidationServiceError("HELD_OUT_DATA_INVALID");
    }
  }
  return sorted;
}

function freezeCandidate(
  jobId: string,
  selection: { candidateId: string; iteration: number },
  options?: StrategySearchStoreOptions,
): FrozenValidationCandidate {
  const job = getSearchJob(jobId, options);
  // Select the exact persisted reference requested by the Walk-Forward run.
  // A group's stricter final reference may point to a different trial than its
  // Search-gate champion; never substitute one candidate's params for another.
  const qualifiedChampion = job?.checkpoint.bestByCompatibilityGroup
    ?.flatMap((group) => [
      group.bestFinalRecommendableCandidate,
      group.bestPassedCandidate,
    ])
    .find((reference) =>
      reference?.candidateId === selection.candidateId &&
      reference.iteration === selection.iteration &&
      reference.passed,
    );
  if (!job || !qualifiedChampion) {
    throw new HeldOutValidationServiceError("NO_QUALIFIED_CANDIDATE");
  }
  const trial = getSearchTrial(jobId, selection.iteration, options);
  if (
    !trial || !trial.passed || trial.candidateId !== selection.candidateId ||
    trial.paramsHash !== qualifiedChampion.paramsHash ||
    computeParamsHash(trial.params) !== trial.paramsHash
  ) {
    throw new HeldOutValidationServiceError("CANDIDATE_EVIDENCE_MISMATCH");
  }
  const params = Object.fromEntries(
    Object.entries(trial.params).map(([key, value]) => {
      if (value == null) throw new HeldOutValidationServiceError("CANDIDATE_EVIDENCE_MISMATCH");
      return [key, value];
    }),
  ) as FrozenValidationCandidate["params"];
  return {
    candidateId: trial.candidateId,
    iteration: trial.iteration,
    paramsHash: trial.paramsHash,
    params,
    generatorType: trial.generatorType,
    parentCandidateIds: [...trial.parentCandidateIds],
    createdAt: trial.createdAt,
  };
}

export type HeldOutValidationCandidatePreflight =
  | { eligible: true }
  | { eligible: false; code: HeldOutValidationServiceError["code"] };

/** Read-only mirror of the frozen-candidate checks used by held-out execution. */
export function checkHeldOutValidationCandidatePreflight(
  jobId: string,
  selection: { candidateId: string; iteration: number; paramsHash: string },
  options?: StrategySearchStoreOptions,
): HeldOutValidationCandidatePreflight {
  try {
    const candidate = freezeCandidate(jobId, selection, options);
    if (candidate.paramsHash !== selection.paramsHash) {
      return { eligible: false, code: "CANDIDATE_EVIDENCE_MISMATCH" };
    }
    return { eligible: true };
  } catch (error) {
    if (error instanceof HeldOutValidationServiceError) {
      return { eligible: false, code: error.code };
    }
    throw error;
  }
}

function freezeTimestamp(searchCompletedAt: string, now: number): string {
  const completionMs = Date.parse(searchCompletedAt);
  if (!Number.isFinite(completionMs)) throw new HeldOutValidationServiceError("JOB_NOT_COMPLETED");
  return new Date(Math.max(now, completionMs + 1)).toISOString();
}

function artifactToPublicResult(artifact: HeldOutValidationArtifact) {
  return {
    schemaVersion: artifact.schemaVersion,
    jobId: artifact.jobId,
    status: artifact.status,
    recommendationEligible: false as const,
    searchStartedAt: artifact.searchStartedAt,
    searchCompletedAt: artifact.searchCompletedAt,
    candidateFrozenAt: artifact.candidateFrozenAt,
    candidate: {
      candidateId: artifact.candidate.candidateId,
      iteration: artifact.candidate.iteration,
      paramsHash: artifact.candidate.paramsHash,
    },
    candidateSnapshotSha256: artifact.candidateSnapshotSha256,
    trainingEvidence: artifact.trainingEvidence,
    holdoutEvidence: artifact.holdoutEvidence ?? [],
    sampleSufficient: artifact.sampleSufficient ?? false,
    minimumTradesPerSymbol: artifact.minimumTradesPerSymbol ?? null,
    evaluation: artifact.evaluation ?? null,
  };
}

function assertReadArtifactBinding(
  jobId: string,
  job: ReturnType<typeof getSearchJob>,
  reservation: { sourceJobId?: unknown; reservationId?: unknown; createdAt?: unknown } | null | undefined,
  artifact: {
    jobId: string;
    ownerUserId: string;
    reservationId: string;
    searchStartedAt: string;
    searchCompletedAt: string;
  } | null,
): void {
  if (!artifact) return;
  if (
    !job || !job.ownerUserId || !job.startedAt || !job.finishedAt || !reservation ||
    reservation.sourceJobId !== jobId || typeof reservation.reservationId !== "string" ||
    reservation.createdAt !== job.createdAt ||
    artifact.jobId !== jobId ||
    artifact.ownerUserId !== job.ownerUserId ||
    artifact.reservationId !== reservation.reservationId ||
    artifact.searchStartedAt !== job.startedAt ||
    artifact.searchCompletedAt !== job.finishedAt
  ) {
    throw new HeldOutValidationServiceError("VALIDATION_ARTIFACT_MISMATCH");
  }
}

export function getHeldOutValidationResult(
  jobId: string,
  options?: StrategySearchStoreOptions,
) {
  const artifact = loadHeldOutValidationArtifact(jobId, options);
  if (artifact) {
    const job = getSearchJob(jobId, options);
    const reservation = getJobExecutionProfile(jobId, options)?.heldOutValidationReservation;
    assertReadArtifactBinding(jobId, job, reservation, artifact);
  }
  return artifact ? artifactToPublicResult(artifact) : null;
}

/** Customer-safe reservation summary and any persisted validation artifact. */
export function getHeldOutValidationState(
  jobId: string,
  options?: StrategySearchStoreOptions,
) {
  const job = getSearchJob(jobId, options);
  const profile = getJobExecutionProfile(jobId, options);
  const reservation = profile?.heldOutValidationReservation;
  const resultArtifact = loadHeldOutValidationArtifact(jobId, options);
  const candidateSetArtifact = loadCandidateSetArtifact(jobId, options);
  assertReadArtifactBinding(jobId, job, reservation, resultArtifact);
  assertReadArtifactBinding(jobId, job, reservation, candidateSetArtifact);
  const result = resultArtifact ? artifactToPublicResult(resultArtifact) : null;
  const candidateSetResult = candidateSetArtifact
    ? candidateSetToPublicResult(candidateSetArtifact)
    : null;
  let unavailableReasonKo: string | null = null;
  if (job?.ownerUserId && reservation && (!result || !result.holdoutEvidence.length)) {
    try {
      const windows = reservation.windows?.length ? reservation.windows : [reservation.window];
      if (isHeldOutValidationWindowPreviouslyExposed({
        ownerUserId: job.ownerUserId,
        jobId,
        symbols: reservation.symbols,
        timeframe: reservation.timeframe,
        windows,
        excludeArtifactKind: candidateSetArtifact ? "candidate_set" : "single_candidate",
      }, options)) unavailableReasonKo = HELD_OUT_WINDOW_ALREADY_EXPOSED_MESSAGE;
    } catch {
      unavailableReasonKo = "예약 구간의 재사용 여부를 안전하게 확인할 수 없어 독립 검증을 보류합니다.";
    }
  }
  return {
    reservation: reservation
      ? {
          symbols: [...reservation.symbols],
          timeframe: reservation.timeframe,
          fromUtc: new Date((reservation.windows?.[0] ?? reservation.window).fromOpenTime).toISOString(),
          toUtc: new Date((reservation.windows?.at(-1) ?? reservation.window).toOpenTime).toISOString(),
          windows: (reservation.windows?.length ? reservation.windows : [reservation.window]).map((window) => ({
            id: window.id,
            label: window.label,
            fromUtc: new Date(window.fromOpenTime).toISOString(),
            toUtc: new Date(window.toOpenTime).toISOString(),
          })),
        }
      : null,
    result,
    candidateSetResult,
    unavailableReasonKo,
  };
}

/**
 * Explicit post-search validation. Candidate is durably frozen before the
 * reserved range is read; the canonical Backtest adapter evaluates that exact
 * persisted candle snapshot. Results never enter search ranking or gates.
 */
export async function runHeldOutValidation(
  jobId: string,
  selection: { candidateId: string; iteration: number },
  options?: StrategySearchStoreOptions,
  deps: HeldOutValidationServiceDeps = {},
) {
  const release = acquireLock(jobId, options);
  let releaseOwnerLock: (() => void) | null = null;
  const deadlineAtMs = deps.deadlineAtMs;
  const deadlineSignal = deadlineAtMs == null
    ? undefined
    : AbortSignal.timeout(Math.max(0, deadlineAtMs - Date.now()));
  const assertWithinRuntimeBudget = () => {
    if (deadlineAtMs != null && Date.now() >= deadlineAtMs) {
      throw new HeldOutValidationServiceError("RUNTIME_BUDGET_EXCEEDED");
    }
  };
  const evaluationControl: StrategySearchEvaluationControl | undefined = deadlineAtMs == null
    ? undefined
    : () => Date.now() >= deadlineAtMs ? "cancel" : "continue";
  try {
    const job = getSearchJob(jobId, options);
    const profile = getJobExecutionProfile(jobId, options);
    const reservation = profile?.heldOutValidationReservation;
    const reservationWindows = reservation?.windows?.length
      ? reservation.windows
      : reservation ? [reservation.window] : [];
    if (!job) throw new HeldOutValidationServiceError("JOB_NOT_FOUND");
    if (job.status !== "completed" || !job.startedAt || !job.finishedAt) {
      throw new HeldOutValidationServiceError("JOB_NOT_COMPLETED");
    }
    if (!profile || !reservation) throw new HeldOutValidationServiceError("RESERVATION_NOT_FOUND");
    if (!job.ownerUserId) throw new HeldOutValidationServiceError("VALIDATION_ARTIFACT_MISMATCH");
    if (
      reservation.createdAt !== job.createdAt ||
      Date.parse(reservation.createdAt) > Date.parse(job.startedAt)
    ) {
      throw new HeldOutValidationServiceError("VALIDATION_ARTIFACT_MISMATCH");
    }

    // Serialize all held-out evaluations for one owner. The exposure check and
    // persisted candle capture happen under the same lock, so concurrent jobs
    // cannot both claim the same interval before either artifact is visible.
    const ownerLockId = `owner_${crypto.createHash("sha256").update(job.ownerUserId).digest("hex")}`;
    releaseOwnerLock = acquireLock(ownerLockId, options);
    const existing = loadHeldOutValidationArtifact(jobId, options);
    if (existing) {
      if (
        existing.ownerUserId !== job.ownerUserId ||
        existing.reservationId !== reservation.reservationId ||
        existing.searchCompletedAt !== job.finishedAt ||
        existing.candidate.candidateId !== selection.candidateId ||
        existing.candidate.iteration !== selection.iteration
      ) throw new HeldOutValidationServiceError("VALIDATION_ARTIFACT_MISMATCH");
      if (existing.status === "evaluated" || existing.status === "insufficient_evidence") {
        return artifactToPublicResult(existing);
      }
    }

    if (isHeldOutValidationWindowPreviouslyExposed({
      ownerUserId: job.ownerUserId,
      jobId,
      symbols: job.config.symbols,
      timeframe: job.config.timeframe,
      windows: reservationWindows,
    }, options)) throw new HeldOutValidationServiceError("HELD_OUT_WINDOW_ALREADY_EXPOSED");

    assertWithinRuntimeBudget();

    const now = deps.now ?? Date.now;
    let artifact = existing;
    if (!artifact) {
      const candidate = freezeCandidate(jobId, selection, options);
      const trainingEvidence = verifyTrainingEvidence(
        trainingEvidenceForJob(
          jobId,
          job.config.symbols,
          job.config.timeframe,
          job.config.evaluationWindows,
          options,
        ),
        job.config.timeframe,
      );
      const candidateFrozenAt = freezeTimestamp(job.finishedAt, now());
      artifact = {
        schemaVersion: 1,
        jobId,
        ownerUserId: job.ownerUserId,
        reservationId: reservation.reservationId,
        status: "candidate_frozen",
        recommendationEligible: false,
        searchStartedAt: job.startedAt,
        searchCompletedAt: job.finishedAt,
        candidateFrozenAt,
        candidate,
        candidateSnapshotSha256: candidateSnapshotHash(candidate),
        trainingEvidence,
      };
      saveHeldOutValidationArtifact(artifact, options);
    }

    if (!artifact) throw new HeldOutValidationServiceError("VALIDATION_ARTIFACT_MISMATCH");

    if (!artifact.holdoutCandlesByKey) {
      const intervalMs = resolveTimeframe(job.config.timeframe).intervalMs;
      const loadStartedAt = new Date(Math.max(now(), Date.parse(artifact.candidateFrozenAt) + 1)).toISOString();
      const attemptId = crypto.randomUUID();
      const candlesByKey: Record<string, OhlcvCandle[]> = {};
      const evidence: NonNullable<HeldOutValidationArtifact["holdoutEvidence"]> = [];
      for (const symbol of job.config.symbols) {
        let previousActualLast = Number.NEGATIVE_INFINITY;
        for (const window of reservationWindows) {
          assertWithinRuntimeBudget();
          let loaded: Awaited<ReturnType<typeof loadHistoricalCandles>>;
          try {
            loaded = await (deps.loadCandles ?? loadHistoricalCandles)({
              symbol,
              timeframe: job.config.timeframe,
              fromOpenTime: window.fromOpenTime,
              toOpenTime: window.toOpenTime,
              ...(deadlineSignal ? { signal: deadlineSignal } : {}),
            });
          } catch (error) {
            if (deadlineSignal?.aborted || (deadlineAtMs != null && Date.now() >= deadlineAtMs)) {
              throw new HeldOutValidationServiceError("RUNTIME_BUDGET_EXCEEDED");
            }
            throw error;
          }
          assertWithinRuntimeBudget();
          const candles = verifyAndSortCandles(loaded.candles, {
            from: window.fromOpenTime,
            to: window.toOpenTime,
            intervalMs,
          });
          if (candles[0]!.openTime <= previousActualLast) {
            throw new HeldOutValidationServiceError("HELD_OUT_DATA_INVALID");
          }
          previousActualLast = candles[candles.length - 1]!.openTime;
          candlesByKey[`${symbol}|${window.id}`] = candles;
          evidence.push({
            attemptId,
            windowId: window.id,
            symbol,
            timeframe: job.config.timeframe,
            requestedFromUtc: new Date(window.fromOpenTime).toISOString(),
            requestedToUtc: new Date(window.toOpenTime).toISOString(),
            actualFirstCandleUtc: new Date(candles[0]!.openTime).toISOString(),
            actualLastCandleUtc: new Date(candles[candles.length - 1]!.openTime).toISOString(),
            candleCount: candles.length,
            candleSha256: hashCandleInput(candles),
            candleSpacingVerified: true,
            loadStartedAt,
          });
        }
      }
      const latestTrainingByKey = new Map<string, number>();
      for (const row of artifact.trainingEvidence) {
        const key = `${row.symbol}|${row.timeframe}`;
        latestTrainingByKey.set(key, Math.max(latestTrainingByKey.get(key) ?? Number.NEGATIVE_INFINITY, Date.parse(row.actualLastCandleUtc)));
      }
      for (const row of evidence) {
        const trainingLast = latestTrainingByKey.get(`${row.symbol}|${row.timeframe}`);
        if (trainingLast == null || Date.parse(row.actualFirstCandleUtc) <= trainingLast) {
          throw new HeldOutValidationServiceError("HELD_OUT_DATA_INVALID");
        }
      }
      artifact = {
        ...artifact,
        status: "data_captured",
        holdoutEvidence: evidence,
        holdoutCandlesByKey: candlesByKey,
      };
      saveHeldOutValidationArtifact(artifact, options);
    }

    const intervalMs = resolveTimeframe(job.config.timeframe).intervalMs;
    const minTrades = profile?.passPolicy.thresholds.minTradeCount;
    assertWithinRuntimeBudget();
    let evaluation: Awaited<ReturnType<typeof evaluateCandidateAcrossWindows>>;
    try {
      evaluation = await (deps.evaluate ?? evaluateCandidateAcrossWindows)({
        candidate: {
          candidateId: artifact.candidate.candidateId,
          jobId,
          iteration: artifact.candidate.iteration,
          generatorType: artifact.candidate.generatorType,
          parentCandidateIds: [...artifact.candidate.parentCandidateIds],
          params: { ...artifact.candidate.params },
          paramsHash: artifact.candidate.paramsHash,
          createdAt: artifact.candidate.createdAt,
        },
        symbols: [...job.config.symbols],
        timeframe: job.config.timeframe,
        windows: reservationWindows.map((window) => ({
          id: window.id,
          label: window.label,
          requestedFrom: window.fromOpenTime,
          requestedTo: window.toOpenTime,
          requiredForPass: true,
        })),
        balance: profile.balance,
        costConfig: { ...profile.baseCostConfig },
        preloadedCandlesByKey: artifact.holdoutCandlesByKey,
        eventSequenceCostModel: resolveProfileEventSequenceCostModel(profile),
        ...(evaluationControl ? { evaluationControl } : {}),
      });
    } catch (error) {
      if (
        deadlineAtMs != null && Date.now() >= deadlineAtMs &&
        (deadlineSignal?.aborted || isEvaluationCancelledError(error))
      ) {
        throw new HeldOutValidationServiceError("RUNTIME_BUDGET_EXCEEDED");
      }
      throw error;
    }
    assertWithinRuntimeBudget();
    const allSymbolsMeetMinimum = typeof minTrades === "number" && minTrades > 0 &&
      reservationWindows.every((reservedWindow) =>
        job.config.symbols.every((symbol) =>
          evaluation.windows.some((window) =>
            window.window.id === reservedWindow.id &&
            window.symbol === symbol &&
            window.metrics.trades >= minTrades,
          ),
        ),
      );
    artifact = {
      ...artifact,
      status: allSymbolsMeetMinimum ? "evaluated" : "insufficient_evidence",
      recommendationEligible: false,
      evaluation,
      sampleSufficient: allSymbolsMeetMinimum,
      ...(typeof minTrades === "number" ? { minimumTradesPerSymbol: minTrades } : {}),
    };
    saveHeldOutValidationArtifact(artifact, options);
    return artifactToPublicResult(artifact);
  } finally {
    releaseOwnerLock?.();
    release();
  }
}

export interface HeldOutCandidateSetSelection {
  candidateRank: number;
  candidateId: string;
  iteration: number;
  paramsHash: string;
}

function freezeQualifiedCandidateSetMember(
  jobId: string,
  selection: HeldOutCandidateSetSelection,
  summary: ReturnType<typeof buildResearchResultsSummary>,
  options?: StrategySearchStoreOptions,
): FrozenCandidateSetMember {
  const job = getSearchJob(jobId, options);
  const card = summary.top10[selection.candidateRank - 1];
  if (!card?.finalRecommendable) {
    throw new HeldOutValidationServiceError("NO_QUALIFIED_CANDIDATE");
  }
  if (
    card.iteration !== selection.iteration || card.paramsHash !== selection.paramsHash ||
    card.candidateId !== selection.candidateId
  ) throw new HeldOutValidationServiceError("CANDIDATE_EVIDENCE_MISMATCH");
  const group = card.rankingCompatibilityGroup;
  if (![
    "safe_execution_price_v1",
    "event_sequence_execution_price_v1",
    "event_sequence_ledger_v0",
  ].includes(group as string)) {
    throw new HeldOutValidationServiceError("CANDIDATE_EVIDENCE_MISMATCH");
  }
  const rankingCompatibilityGroup = group as FrozenCandidateSetMember["rankingCompatibilityGroup"];
  const trial = getSearchTrial(jobId, card.iteration, options);
  if (
    !job || !trial || trial.jobId !== jobId || trial.candidateId !== card.candidateId ||
    trial.iteration !== card.iteration || trial.paramsHash !== card.paramsHash ||
    computeParamsHash(trial.params) !== card.paramsHash || !trial.passed
  ) throw new HeldOutValidationServiceError("CANDIDATE_EVIDENCE_MISMATCH");
  const candidate: FrozenValidationCandidate = {
    candidateId: trial.candidateId,
    iteration: trial.iteration,
    paramsHash: trial.paramsHash,
    params: Object.fromEntries(Object.entries(trial.params).map(([key, value]) => {
      if (value == null) throw new HeldOutValidationServiceError("CANDIDATE_EVIDENCE_MISMATCH");
      return [key, value];
    })) as FrozenValidationCandidate["params"],
    generatorType: trial.generatorType,
    parentCandidateIds: [...trial.parentCandidateIds],
    createdAt: trial.createdAt,
  };
  return {
    candidateRank: selection.candidateRank,
    rankingCompatibilityGroup,
    candidate,
    candidateSnapshotSha256: frozenCandidateSnapshotSha256(candidate),
    status: "pending",
  };
}

function candidateSetToPublicResult(artifact: HeldOutCandidateSetArtifact) {
  return {
    jobId: artifact.jobId,
    status: artifact.status,
    recommendationEligible: false as const,
    rankingCompatibilityGroup: artifact.candidates[0]?.rankingCompatibilityGroup ?? null,
    candidates: artifact.candidates.map((member) => ({
      rank: member.candidateRank,
      status: member.status,
      sampleSufficient: member.sampleSufficient ?? null,
      evaluatedWindows: member.evaluation?.windows.map((window) => ({
        windowLabel: window.window?.label ?? "독립 검증 구간",
        symbol: window.symbol,
        timeframe: window.timeframe,
        tradeCount: window.metrics.trades,
        totalReturn: window.metrics.totalReturn,
        mdd: window.metrics.mdd,
        profitFactor: Number.isFinite(window.metrics.profitFactor)
          ? window.metrics.profitFactor
          : null,
      })) ?? [],
    })),
    holdoutEvidence: artifact.holdoutEvidence?.map((row) => ({
      symbol: row.symbol,
      timeframe: row.timeframe,
      windowId: row.windowId,
      requestedFromUtc: row.requestedFromUtc,
      requestedToUtc: row.requestedToUtc,
      actualFirstCandleUtc: row.actualFirstCandleUtc,
      actualLastCandleUtc: row.actualLastCandleUtc,
      candleCount: row.candleCount,
      candleSha256: row.candleSha256,
    })) ?? [],
  };
}

/**
 * Freeze and evaluate 2–10 already-qualified Search candidates as one set on
 * one captured holdout. A later request must use the exact same ordered set.
 * Results remain comparison evidence only and never feed Search ranking.
 */
export async function runHeldOutCandidateSetValidation(
  jobId: string,
  selections: readonly HeldOutCandidateSetSelection[],
  options?: StrategySearchStoreOptions,
  deps: HeldOutValidationServiceDeps = {},
) {
  if (selections.length < 2 || selections.length > 10) {
    throw new HeldOutValidationServiceError("CANDIDATE_SET_SIZE_INVALID");
  }
  const release = acquireLock(jobId, options);
  let releaseOwnerLock: (() => void) | null = null;
  const deadlineAtMs = deps.deadlineAtMs ?? Date.now() + HELD_OUT_CANDIDATE_SET_MAX_RUNTIME_MS;
  const deadlineSignal = deadlineAtMs == null
    ? undefined
    : AbortSignal.timeout(Math.max(0, deadlineAtMs - Date.now()));
  const assertWithinRuntimeBudget = () => {
    if (deadlineAtMs != null && Date.now() >= deadlineAtMs) {
      throw new HeldOutValidationServiceError("RUNTIME_BUDGET_EXCEEDED");
    }
  };
  const evaluationControl: StrategySearchEvaluationControl | undefined = deadlineAtMs == null
    ? undefined
    : () => Date.now() >= deadlineAtMs ? "cancel" : "continue";
  try {
    const job = getSearchJob(jobId, options);
    const profile = getJobExecutionProfile(jobId, options);
    const reservation = profile?.heldOutValidationReservation;
    const reservationWindows = reservation?.windows?.length
      ? reservation.windows
      : reservation ? [reservation.window] : [];
    if (!job) throw new HeldOutValidationServiceError("JOB_NOT_FOUND");
    if (job.status !== "completed" || !job.startedAt || !job.finishedAt) {
      throw new HeldOutValidationServiceError("JOB_NOT_COMPLETED");
    }
    if (!profile || !reservation) throw new HeldOutValidationServiceError("RESERVATION_NOT_FOUND");
    if (!job.ownerUserId || reservation.createdAt !== job.createdAt ||
      Date.parse(reservation.createdAt) > Date.parse(job.startedAt)) {
      throw new HeldOutValidationServiceError("VALIDATION_ARTIFACT_MISMATCH");
    }

    const uniqueRanks = new Set(selections.map(({ candidateRank }) => candidateRank));
    const uniqueIdentities = new Set(selections.map(({ candidateId, iteration, paramsHash }) =>
      `${candidateId}|${iteration}|${paramsHash}`,
    ));
    if (uniqueRanks.size !== selections.length || uniqueIdentities.size !== selections.length ||
      selections.some(({ candidateRank, candidateId, iteration, paramsHash }) =>
        !Number.isSafeInteger(candidateRank) || candidateRank < 1 || candidateRank > 10 ||
        !candidateId.trim() || !Number.isSafeInteger(iteration) || iteration < 0 || !paramsHash.trim(),
      )) throw new HeldOutValidationServiceError("CANDIDATE_EVIDENCE_MISMATCH");

    const summary = buildResearchResultsSummary(jobId, options);
    const members = selections
      .map((selection) => freezeQualifiedCandidateSetMember(jobId, selection, summary, options))
      .sort((left, right) => left.candidateRank - right.candidateRank);
    if (new Set(members.map((member) => member.rankingCompatibilityGroup)).size !== 1) {
      throw new HeldOutValidationServiceError("CANDIDATE_SET_GROUP_MISMATCH");
    }
    const candidateSetDigest = candidateSetSnapshotSha256(members);

    // One owner-scoped lock serializes holdout exposure across jobs and both
    // artifact generations, from the final overlap check through persistence.
    const ownerLockId = `owner_${crypto.createHash("sha256").update(job.ownerUserId).digest("hex")}`;
    releaseOwnerLock = acquireLock(ownerLockId, options);
    if (loadHeldOutValidationArtifact(jobId, options)) {
      throw new HeldOutValidationServiceError("VALIDATION_ARTIFACT_MISMATCH");
    }
    let artifact = loadCandidateSetArtifact(jobId, options);
    if (artifact) {
      if (
        artifact.ownerUserId !== job.ownerUserId ||
        artifact.reservationId !== reservation.reservationId ||
        artifact.searchCompletedAt !== job.finishedAt ||
        artifact.candidateSetSnapshotSha256 !== candidateSetDigest
      ) throw new HeldOutValidationServiceError("VALIDATION_ARTIFACT_MISMATCH");
      if (artifact.status === "completed") return candidateSetToPublicResult(artifact);
    } else {
      if (isHeldOutValidationWindowPreviouslyExposed({
        ownerUserId: job.ownerUserId,
        jobId,
        symbols: job.config.symbols,
        timeframe: job.config.timeframe,
        windows: reservationWindows,
        excludeArtifactKind: "candidate_set",
      }, options)) throw new HeldOutValidationServiceError("HELD_OUT_WINDOW_ALREADY_EXPOSED");
      const trainingEvidence = verifyTrainingEvidence(
        trainingEvidenceForJob(
          jobId,
          job.config.symbols,
          job.config.timeframe,
          job.config.evaluationWindows,
          options,
        ),
        job.config.timeframe,
      );
      const candidateSetFrozenAt = freezeTimestamp(job.finishedAt, (deps.now ?? Date.now)());
      artifact = {
        schemaVersion: 1,
        jobId,
        ownerUserId: job.ownerUserId,
        reservationId: reservation.reservationId,
        status: "candidate_set_frozen",
        recommendationEligible: false,
        searchStartedAt: job.startedAt,
        searchCompletedAt: job.finishedAt,
        candidateSetFrozenAt,
        candidateSetSnapshotSha256: candidateSetDigest,
        candidates: members,
        trainingEvidence,
      };
      saveHeldOutCandidateSetArtifact(artifact, options);
    }

    if (!artifact.holdoutCandlesByKey) {
      if (isHeldOutValidationWindowPreviouslyExposed({
        ownerUserId: job.ownerUserId,
        jobId,
        symbols: job.config.symbols,
        timeframe: job.config.timeframe,
        windows: reservationWindows,
        excludeArtifactKind: "candidate_set",
      }, options)) throw new HeldOutValidationServiceError("HELD_OUT_WINDOW_ALREADY_EXPOSED");
      const now = deps.now ?? Date.now;
      const intervalMs = resolveTimeframe(job.config.timeframe).intervalMs;
      const loadStartedAt = new Date(Math.max(now(), Date.parse(artifact.candidateSetFrozenAt) + 1)).toISOString();
      const attemptId = crypto.randomUUID();
      const candlesByKey: Record<string, OhlcvCandle[]> = {};
      const evidence: NonNullable<HeldOutCandidateSetArtifact["holdoutEvidence"]> = [];
      for (const symbol of job.config.symbols) {
        let previousActualLast = Number.NEGATIVE_INFINITY;
        for (const window of reservationWindows) {
          assertWithinRuntimeBudget();
          let loaded: Awaited<ReturnType<typeof loadHistoricalCandles>>;
          try {
            loaded = await (deps.loadCandles ?? loadHistoricalCandles)({
              symbol,
              timeframe: job.config.timeframe,
              fromOpenTime: window.fromOpenTime,
              toOpenTime: window.toOpenTime,
              ...(deadlineSignal ? { signal: deadlineSignal } : {}),
            });
          } catch (error) {
            if (deadlineSignal?.aborted || (deadlineAtMs != null && Date.now() >= deadlineAtMs)) {
              throw new HeldOutValidationServiceError("RUNTIME_BUDGET_EXCEEDED");
            }
            throw error;
          }
          assertWithinRuntimeBudget();
          const candles = verifyAndSortCandles(loaded.candles, {
            from: window.fromOpenTime,
            to: window.toOpenTime,
            intervalMs,
          });
          if (candles[0]!.openTime <= previousActualLast) {
            throw new HeldOutValidationServiceError("HELD_OUT_DATA_INVALID");
          }
          previousActualLast = candles[candles.length - 1]!.openTime;
          candlesByKey[`${symbol}|${window.id}`] = candles;
          evidence.push({
            attemptId,
            windowId: window.id,
            symbol,
            timeframe: job.config.timeframe,
            requestedFromUtc: new Date(window.fromOpenTime).toISOString(),
            requestedToUtc: new Date(window.toOpenTime).toISOString(),
            actualFirstCandleUtc: new Date(candles[0]!.openTime).toISOString(),
            actualLastCandleUtc: new Date(candles[candles.length - 1]!.openTime).toISOString(),
            candleCount: candles.length,
            candleSha256: hashCandleInput(candles),
            candleSpacingVerified: true,
            loadStartedAt,
          });
        }
      }
      const latestTrainingByKey = new Map<string, number>();
      for (const row of artifact.trainingEvidence) {
        const key = `${row.symbol}|${row.timeframe}`;
        latestTrainingByKey.set(key, Math.max(latestTrainingByKey.get(key) ?? Number.NEGATIVE_INFINITY, Date.parse(row.actualLastCandleUtc)));
      }
      for (const row of evidence) {
        const trainingLast = latestTrainingByKey.get(`${row.symbol}|${row.timeframe}`);
        if (trainingLast == null || Date.parse(row.actualFirstCandleUtc) <= trainingLast) {
          throw new HeldOutValidationServiceError("HELD_OUT_DATA_INVALID");
        }
      }
      artifact = {
        ...artifact,
        status: "data_captured",
        holdoutEvidence: evidence,
        holdoutCandlesByKey: candlesByKey,
      };
      saveHeldOutCandidateSetArtifact(artifact, options);
    }

    const minTrades = profile.passPolicy.thresholds.minTradeCount;
    const evaluate = deps.evaluate ?? evaluateCandidateAcrossWindows;
    for (const member of artifact.candidates) {
      if (member.status !== "pending") continue;
      assertWithinRuntimeBudget();
      artifact = { ...artifact, status: "evaluating" };
      saveHeldOutCandidateSetArtifact(artifact, options);
      let evaluation: Awaited<ReturnType<typeof evaluateCandidateAcrossWindows>>;
      try {
        evaluation = await evaluate({
          candidate: {
            candidateId: member.candidate.candidateId,
            jobId,
            iteration: member.candidate.iteration,
            generatorType: member.candidate.generatorType,
            parentCandidateIds: [...member.candidate.parentCandidateIds],
            params: { ...member.candidate.params },
            paramsHash: member.candidate.paramsHash,
            createdAt: member.candidate.createdAt,
          },
          symbols: [...job.config.symbols],
          timeframe: job.config.timeframe,
          windows: reservationWindows.map((window) => ({
            id: window.id,
            label: window.label,
            requestedFrom: window.fromOpenTime,
            requestedTo: window.toOpenTime,
            requiredForPass: true,
          })),
          balance: profile.balance,
          costConfig: { ...profile.baseCostConfig },
          preloadedCandlesByKey: artifact.holdoutCandlesByKey!,
          eventSequenceCostModel: resolveProfileEventSequenceCostModel(profile),
          ...(evaluationControl ? { evaluationControl } : {}),
        });
      } catch (error) {
        if (
          deadlineAtMs != null && Date.now() >= deadlineAtMs &&
          (deadlineSignal?.aborted || isEvaluationCancelledError(error))
        ) throw new HeldOutValidationServiceError("RUNTIME_BUDGET_EXCEEDED");
        throw error;
      }
      assertWithinRuntimeBudget();
      const expected = reservationWindows.length * job.config.symbols.length;
      const resultKeys = evaluation.windows.map((row) => `${row.symbol}|${row.window.id}`);
      if (resultKeys.length !== expected || new Set(resultKeys).size !== expected ||
        reservationWindows.some((window) => job.config.symbols.some((symbol) =>
          !resultKeys.includes(`${symbol}|${window.id}`),
        ))) throw new HeldOutValidationServiceError("VALIDATION_ARTIFACT_MISMATCH");
      const sampleSufficient = typeof minTrades === "number" && minTrades > 0 &&
        reservationWindows.every((reservedWindow) => job.config.symbols.every((symbol) =>
          evaluation.windows.some((window) => window.window.id === reservedWindow.id &&
            window.symbol === symbol && window.metrics.trades >= minTrades),
        ));
      const updatedMember: FrozenCandidateSetMember = {
        ...member,
        status: sampleSufficient ? "evaluated" : "insufficient_evidence",
        evaluation,
        sampleSufficient,
      };
      const updatedCandidates: FrozenCandidateSetMember[] = artifact.candidates.map((row) =>
        row.candidateSnapshotSha256 === member.candidateSnapshotSha256 ? updatedMember : row,
      );
      artifact = {
        ...artifact,
        candidates: updatedCandidates,
        status: updatedCandidates.every((row) => row.status !== "pending") ? "completed" : "evaluating",
      };
      saveHeldOutCandidateSetArtifact(artifact, options);
    }
    artifact = { ...artifact, status: "completed" };
    saveHeldOutCandidateSetArtifact(artifact, options);
    return candidateSetToPublicResult(artifact);
  } finally {
    releaseOwnerLock?.();
    release();
  }
}
