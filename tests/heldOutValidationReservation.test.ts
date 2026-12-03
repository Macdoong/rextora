import { describe, expect, it } from "vitest";
import {
  createHeldOutValidationReservation,
  HeldOutValidationReservationError,
  type CreateHeldOutValidationReservationInput,
} from "../src/lib/rextora/strategySearch/heldOutValidationReservation";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

function fixture(): CreateHeldOutValidationReservationInput {
  return {
    ownerUserId: "owner-fixture-only",
    sourceJobId: "search_fixture_only",
    candidateId: "trial-17",
    candidateSnapshot: { params: { ema: 20, stop: 1.5 }, strategyId: "fixture-strategy" },
    searchStartedAt: "2026-10-01T00:00:00.000Z",
    searchCompletedAt: "2026-10-01T02:00:00.000Z",
    candidateFrozenAt: "2026-10-01T02:01:00.000Z",
    reservationCreatedAt: "2026-09-30T23:59:00.000Z",
    trainingEvidence: [{
      attemptId: "training-attempt",
      symbol: "BTCUSDT",
      timeframe: "15m",
      actualFirstCandleUtc: "2026-09-01T00:00:00.000Z",
      actualLastCandleUtc: "2026-09-30T23:45:00.000Z",
      candleCount: 2880,
      candleSha256: HASH_A,
      candleSpacingVerified: true,
    }],
    holdoutEvidence: [{
      attemptId: "holdout-attempt",
      windowId: "reserved-test-window",
      symbol: "BTCUSDT",
      timeframe: "15m",
      requestedFromUtc: "2026-10-01T00:00:00.000Z",
      requestedToUtc: "2026-10-31T23:45:00.000Z",
      actualFirstCandleUtc: "2026-10-01T00:00:00.000Z",
      actualLastCandleUtc: "2026-10-31T23:45:00.000Z",
      candleCount: 2976,
      candleSha256: HASH_B,
      candleSpacingVerified: true,
      loadStartedAt: "2026-10-01T02:02:00.000Z",
    }],
  };
}

function expectProtocolError(
  input: CreateHeldOutValidationReservationInput,
  code: string,
) {
  try {
    createHeldOutValidationReservation(input);
    throw new Error("EXPECTED_RESERVATION_REJECTION");
  } catch (error) {
    expect(error).toBeInstanceOf(HeldOutValidationReservationError);
    expect((error as HeldOutValidationReservationError).code).toBe(code);
  }
}

describe("post-selection held-out validation reservation boundary", () => {
  it("captures frozen candidate and disjoint, later candle evidence without making a recommendation", () => {
    const reservation = createHeldOutValidationReservation(fixture());
    expect(reservation).toMatchObject({
      status: "captured_not_evaluated",
      recommendationEligible: false,
      candidateId: "trial-17",
      trainingEvidence: [{ candleSha256: HASH_A }],
      holdoutEvidence: [{ candleSha256: HASH_B }],
    });
    expect(reservation.candidateSnapshotSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("hashes semantically identical candidate snapshots independent of object key order", () => {
    const first = fixture();
    const second = fixture();
    first.candidateSnapshot = { params: { ema: 20, stop: 1.5 }, strategyId: "fixture-strategy" };
    second.candidateSnapshot = { strategyId: "fixture-strategy", params: { stop: 1.5, ema: 20 } };
    expect(createHeldOutValidationReservation(first).candidateSnapshotSha256).toBe(
      createHeldOutValidationReservation(second).candidateSnapshotSha256,
    );
  });

  it("rejects a reservation created after search began", () => {
    const input = fixture();
    input.reservationCreatedAt = "2026-10-01T00:01:00.000Z";
    expectProtocolError(input, "HOLDOUT_NOT_RESERVED_BEFORE_SEARCH");
  });

  it("rejects candidate mutation freeze before the search is complete", () => {
    const input = fixture();
    input.candidateFrozenAt = "2026-10-01T01:59:59.000Z";
    expectProtocolError(input, "CANDIDATE_NOT_FROZEN_AFTER_SEARCH");
  });

  it("rejects holdout candle overlap with any observed training window", () => {
    const input = fixture();
    input.holdoutEvidence[0].actualFirstCandleUtc = "2026-09-30T23:45:00.000Z";
    input.holdoutEvidence[0].candleCount += 1;
    expectProtocolError(input, "HOLDOUT_OVERLAPS_TRAINING");
  });

  it("rejects holdout data access before the candidate definition was frozen", () => {
    const input = fixture();
    input.holdoutEvidence[0].loadStartedAt = input.candidateFrozenAt;
    expectProtocolError(input, "HOLDOUT_READ_BEFORE_CANDIDATE_FREEZE");
  });

  it("rejects unpaired symbols and malformed input hashes", () => {
    const unpaired = fixture();
    unpaired.holdoutEvidence[0].symbol = "ETHUSDT";
    expectProtocolError(unpaired, "HOLDOUT_WITHOUT_TRAINING_PAIR");

    const malformed = fixture();
    malformed.trainingEvidence[0].candleSha256 = "not-a-sha256";
    expectProtocolError(malformed, "TRAINING_HASH_INVALID");
  });

  it("rejects candle evidence without exact spacing/coverage verification", () => {
    const input = fixture();
    input.holdoutEvidence[0].candleSpacingVerified = false;
    expectProtocolError(input, "HOLDOUT_CANDLE_SPACING_NOT_VERIFIED");

    const incomplete = fixture();
    incomplete.holdoutEvidence[0].candleCount -= 1;
    expectProtocolError(incomplete, "HOLDOUT_RANGE_INVALID");
  });

  it("rejects non-JSON candidate snapshots rather than hashing unstable values", () => {
    const input = fixture();
    input.candidateSnapshot = { createdAt: new Date("2026-10-01T00:00:00.000Z") };
    expectProtocolError(input, "CANDIDATE_SNAPSHOT_NOT_CANONICAL_JSON");
  });
});
