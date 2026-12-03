import crypto from "node:crypto";
import { expectedBarCount, resolveTimeframe } from "../data/timeframes";

export interface TrainingCandleEvidence {
  attemptId: string;
  symbol: string;
  timeframe: string;
  actualFirstCandleUtc: string;
  actualLastCandleUtc: string;
  candleCount: number;
  candleSha256: string;
  candleSpacingVerified: boolean;
}

export interface ReservedHoldoutCandleEvidence {
  attemptId: string;
  windowId: string;
  symbol: string;
  timeframe: string;
  requestedFromUtc: string;
  requestedToUtc: string;
  actualFirstCandleUtc: string;
  actualLastCandleUtc: string;
  candleCount: number;
  candleSha256: string;
  candleSpacingVerified: boolean;
  loadStartedAt: string;
}

export interface CreateHeldOutValidationReservationInput {
  ownerUserId: string;
  sourceJobId: string;
  candidateId: string;
  candidateSnapshot: unknown;
  searchStartedAt: string;
  searchCompletedAt: string;
  candidateFrozenAt: string;
  reservationCreatedAt: string;
  trainingEvidence: readonly TrainingCandleEvidence[];
  holdoutEvidence: readonly ReservedHoldoutCandleEvidence[];
}

export interface HeldOutValidationReservation {
  schemaVersion: 1;
  ownerUserId: string;
  sourceJobId: string;
  candidateId: string;
  candidateSnapshotSha256: string;
  searchStartedAt: string;
  searchCompletedAt: string;
  candidateFrozenAt: string;
  reservationCreatedAt: string;
  trainingEvidence: TrainingCandleEvidence[];
  holdoutEvidence: ReservedHoldoutCandleEvidence[];
  status: "captured_not_evaluated";
  recommendationEligible: false;
}

export class HeldOutValidationReservationError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "HeldOutValidationReservationError";
  }
}

function timestamp(value: string, code: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new HeldOutValidationReservationError(code);
  return parsed;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  throw new HeldOutValidationReservationError("CANDIDATE_SNAPSHOT_NOT_CANONICAL_JSON");
}

function assertWindowEvidence(
  evidence: TrainingCandleEvidence | ReservedHoldoutCandleEvidence,
  prefix: string,
): { first: number; last: number } {
  if (!evidence.attemptId.trim() || !evidence.symbol.trim() || !evidence.timeframe.trim()) {
    throw new HeldOutValidationReservationError(`${prefix}_IDENTITY_MISSING`);
  }
  if (!Number.isInteger(evidence.candleCount) || evidence.candleCount <= 0) {
    throw new HeldOutValidationReservationError(`${prefix}_CANDLE_COUNT_INVALID`);
  }
  if (!/^[a-f0-9]{64}$/i.test(evidence.candleSha256)) {
    throw new HeldOutValidationReservationError(`${prefix}_HASH_INVALID`);
  }
  if (evidence.candleSpacingVerified !== true) {
    throw new HeldOutValidationReservationError(`${prefix}_CANDLE_SPACING_NOT_VERIFIED`);
  }
  const first = timestamp(evidence.actualFirstCandleUtc, `${prefix}_FIRST_TIMESTAMP_INVALID`);
  const last = timestamp(evidence.actualLastCandleUtc, `${prefix}_LAST_TIMESTAMP_INVALID`);
  let intervalMs: number;
  try {
    intervalMs = resolveTimeframe(evidence.timeframe).intervalMs;
  } catch {
    throw new HeldOutValidationReservationError(`${prefix}_TIMEFRAME_UNSUPPORTED`);
  }
  if (
    first > last ||
    first % intervalMs !== 0 ||
    last % intervalMs !== 0 ||
    expectedBarCount(first, last, intervalMs) !== evidence.candleCount
  ) {
    throw new HeldOutValidationReservationError(`${prefix}_RANGE_INVALID`);
  }
  return { first, last };
}

/**
 * Validate only the provenance and temporal boundary of a reserved holdout.
 * This does not execute a backtest, establish sample sufficiency, or authorize
 * a recommendation. Holdout results must remain outside search ranking/gates.
 */
export function createHeldOutValidationReservation(
  input: CreateHeldOutValidationReservationInput,
): HeldOutValidationReservation {
  if (!input.ownerUserId.trim() || !input.sourceJobId.trim() || !input.candidateId.trim()) {
    throw new HeldOutValidationReservationError("SELECTION_IDENTITY_MISSING");
  }
  if (!input.trainingEvidence.length || !input.holdoutEvidence.length) {
    throw new HeldOutValidationReservationError("EVIDENCE_REQUIRED");
  }

  const searchStartedAt = timestamp(input.searchStartedAt, "SEARCH_START_INVALID");
  const searchCompletedAt = timestamp(input.searchCompletedAt, "SEARCH_COMPLETION_INVALID");
  const candidateFrozenAt = timestamp(input.candidateFrozenAt, "CANDIDATE_FREEZE_INVALID");
  const reservationCreatedAt = timestamp(input.reservationCreatedAt, "RESERVATION_TIME_INVALID");
  if (searchStartedAt > searchCompletedAt || candidateFrozenAt <= searchCompletedAt) {
    throw new HeldOutValidationReservationError("CANDIDATE_NOT_FROZEN_AFTER_SEARCH");
  }
  if (reservationCreatedAt >= searchStartedAt) {
    throw new HeldOutValidationReservationError("HOLDOUT_NOT_RESERVED_BEFORE_SEARCH");
  }

  const trainingByKey = new Map<string, number>();
  const trainingCopy = input.trainingEvidence.map((item) => {
    const { first, last } = assertWindowEvidence(item, "TRAINING");
    if (first > last) throw new HeldOutValidationReservationError("TRAINING_RANGE_INVALID");
    const key = `${item.symbol}\u0000${item.timeframe}`;
    trainingByKey.set(key, Math.max(trainingByKey.get(key) ?? Number.NEGATIVE_INFINITY, last));
    return { ...item };
  });

  const seenWindows = new Set<string>();
  const holdoutCopy = input.holdoutEvidence.map((item) => {
    const { first, last } = assertWindowEvidence(item, "HOLDOUT");
    const key = `${item.symbol}\u0000${item.timeframe}`;
    const trainingLast = trainingByKey.get(key);
    if (trainingLast == null) throw new HeldOutValidationReservationError("HOLDOUT_WITHOUT_TRAINING_PAIR");
    if (first <= trainingLast) throw new HeldOutValidationReservationError("HOLDOUT_OVERLAPS_TRAINING");
    const requestedFrom = timestamp(item.requestedFromUtc, "HOLDOUT_REQUEST_START_INVALID");
    const requestedTo = timestamp(item.requestedToUtc, "HOLDOUT_REQUEST_END_INVALID");
    const loadStartedAt = timestamp(item.loadStartedAt, "HOLDOUT_LOAD_TIME_INVALID");
    if (requestedFrom > requestedTo || first < requestedFrom || last > requestedTo) {
      throw new HeldOutValidationReservationError("HOLDOUT_ACTUAL_RANGE_OUTSIDE_REQUEST");
    }
    if (loadStartedAt <= candidateFrozenAt) {
      throw new HeldOutValidationReservationError("HOLDOUT_READ_BEFORE_CANDIDATE_FREEZE");
    }
    const windowKey = `${item.windowId}\u0000${key}`;
    if (!item.windowId.trim() || seenWindows.has(windowKey)) {
      throw new HeldOutValidationReservationError("HOLDOUT_WINDOW_ID_INVALID_OR_DUPLICATE");
    }
    seenWindows.add(windowKey);
    return { ...item };
  });

  const candidateSnapshotSha256 = crypto
    .createHash("sha256")
    .update(canonicalJson(input.candidateSnapshot))
    .digest("hex");
  return {
    schemaVersion: 1,
    ownerUserId: input.ownerUserId,
    sourceJobId: input.sourceJobId,
    candidateId: input.candidateId,
    candidateSnapshotSha256,
    searchStartedAt: input.searchStartedAt,
    searchCompletedAt: input.searchCompletedAt,
    candidateFrozenAt: input.candidateFrozenAt,
    reservationCreatedAt: input.reservationCreatedAt,
    trainingEvidence: trainingCopy,
    holdoutEvidence: holdoutCopy,
    status: "captured_not_evaluated",
    recommendationEligible: false,
  };
}
