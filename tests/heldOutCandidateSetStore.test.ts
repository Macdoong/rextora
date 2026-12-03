import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateSyntheticCandlesForRange } from "../src/lib/rextora/data/ohlcvTypes";
import { computeParamsHash } from "../src/lib/rextora/strategy/strategyHash";
import { createStrategySearchJobId } from "../src/lib/rextora/strategySearch/searchId";
import { hashCandleInput } from "../src/lib/rextora/strategySearch/jobDataEvidence";
import {
  heldOutValidationArtifactPath,
  saveHeldOutValidationArtifact,
  type HeldOutValidationArtifact,
} from "../src/lib/rextora/strategySearch/heldOutValidationStore";
import {
  candidateSetSnapshotSha256,
  candidateSnapshotSha256,
  heldOutCandidateSetArtifactPath,
  loadHeldOutCandidateSetArtifact,
  saveHeldOutCandidateSetArtifact,
  type HeldOutCandidateSetArtifact,
} from "../src/lib/rextora/strategySearch/heldOutCandidateSetStore";
import { isHeldOutValidationWindowPreviouslyExposed } from "../src/lib/rextora/strategySearch/heldOutValidationService";

const intervalMs = 15 * 60_000;
const first = Date.UTC(2024, 0, 3);
const last = first + intervalMs;
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function makeArtifact(rootDir: string): HeldOutCandidateSetArtifact {
  const jobId = createStrategySearchJobId();
  const candidates = [1, 2].map((iteration) => {
    const params = { cost_guard_k: iteration };
    const candidate = {
      candidateId: `${jobId}_candidate_${iteration}`,
      iteration,
      paramsHash: computeParamsHash(params),
      params,
      generatorType: "random" as const,
      parentCandidateIds: [],
      createdAt: "2024-01-01T00:00:00.000Z",
    };
    return {
      candidateRank: iteration,
      rankingCompatibilityGroup: "safe_execution_price_v1" as const,
      candidate,
      candidateSnapshotSha256: candidateSnapshotSha256(candidate),
      status: "pending" as const,
    };
  });
  const candles = generateSyntheticCandlesForRange(first, last, intervalMs);
  const holdoutEvidence = [{
    attemptId: "attempt-heldout-set",
    windowId: "holdout-window",
    symbol: "BTCUSDT",
    timeframe: "15m",
    requestedFromUtc: new Date(first).toISOString(),
    requestedToUtc: new Date(last).toISOString(),
    actualFirstCandleUtc: new Date(first).toISOString(),
    actualLastCandleUtc: new Date(last).toISOString(),
    candleCount: candles.length,
    candleSha256: hashCandleInput(candles),
    candleSpacingVerified: true,
    loadStartedAt: "2024-01-04T00:00:00.000Z",
  }];
  return {
    schemaVersion: 1,
    jobId,
    ownerUserId: "candidate-set-owner",
    reservationId: "reservation-heldout-set",
    status: "data_captured",
    recommendationEligible: false,
    searchStartedAt: "2024-01-01T00:00:00.000Z",
    searchCompletedAt: "2024-01-02T00:00:00.000Z",
    candidateSetFrozenAt: "2024-01-03T00:00:00.000Z",
    candidateSetSnapshotSha256: candidateSetSnapshotSha256(candidates),
    candidates,
    trainingEvidence: [{
      attemptId: "attempt-training",
      symbol: "BTCUSDT",
      timeframe: "15m",
      actualFirstCandleUtc: "2024-01-01T00:00:00.000Z",
      actualLastCandleUtc: "2024-01-01T00:15:00.000Z",
      candleCount: 2,
      candleSha256: "a".repeat(64),
      candleSpacingVerified: true,
    }],
    holdoutEvidence,
    holdoutCandlesByKey: { "BTCUSDT|holdout-window": candles },
  };
}

describe("held-out candidate-set evidence persistence", () => {
  it("does not overwrite a future held-out validation artifact schema", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-heldout-future-schema-"));
    roots.push(rootDir);
    const jobId = createStrategySearchJobId();
    const file = heldOutValidationArtifactPath(jobId, { rootDir });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const futureBytes = JSON.stringify({
      schemaVersion: 2,
      jobId,
      ownerUserId: "future-schema-owner",
      futureMetadata: { preserve: true },
    });
    fs.writeFileSync(file, futureBytes, "utf8");

    const replacement = {
      schemaVersion: 1,
      jobId,
      ownerUserId: "future-schema-owner",
      reservationId: "reservation-future-schema",
      status: "candidate_frozen",
      recommendationEligible: false,
      searchStartedAt: "2024-01-01T00:00:00.000Z",
      searchCompletedAt: "2024-01-02T00:00:00.000Z",
      candidateFrozenAt: "2024-01-03T00:00:00.000Z",
      candidate: {
        candidateId: `${jobId}_candidate_1`,
        iteration: 1,
        paramsHash: computeParamsHash({ cost_guard_k: 1 }),
        params: { cost_guard_k: 1 },
        generatorType: "random",
        parentCandidateIds: [],
        createdAt: "2024-01-01T00:00:00.000Z",
      },
      candidateSnapshotSha256: "placeholder",
      trainingEvidence: [],
    } as unknown as HeldOutValidationArtifact;

    expect(() => saveHeldOutValidationArtifact(replacement, { rootDir }))
      .toThrow("HELD_OUT_VALIDATION_ARTIFACT_CORRUPT");
    expect(fs.readFileSync(file, "utf8")).toBe(futureBytes);
  });

  it("round-trips an exact frozen candidate set and retains non-eligibility", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-heldout-candidate-set-"));
    roots.push(rootDir);
    const artifact = makeArtifact(rootDir);

    const saved = saveHeldOutCandidateSetArtifact(artifact, { rootDir });
    const loaded = loadHeldOutCandidateSetArtifact(artifact.jobId, { rootDir });

    expect(saved).toEqual(artifact);
    expect(loaded).toEqual(artifact);
    expect(loaded?.candidates.map(({ candidate }) => candidate.paramsHash))
      .toEqual(artifact.candidates.map(({ candidate }) => candidate.paramsHash));
    expect(loaded?.recommendationEligible).toBe(false);
    const frozenIdentity = candidateSetSnapshotSha256(artifact.candidates);
    artifact.candidates[0]!.status = "insufficient_evidence";
    artifact.candidates[0]!.sampleSufficient = false;
    expect(candidateSetSnapshotSha256(artifact.candidates)).toBe(frozenIdentity);
    expect(fs.existsSync(heldOutCandidateSetArtifactPath(artifact.jobId, { rootDir }))).toBe(true);
  });

  it("rejects candidate-set artifacts whose persisted window metrics were changed", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-heldout-candidate-set-metric-corruption-"));
    roots.push(rootDir);
    const artifact = makeArtifact(rootDir);
    artifact.status = "completed";
    for (const member of artifact.candidates) {
      member.status = "evaluated";
      member.sampleSufficient = true;
      member.evaluation = {
        candidateId: member.candidate.candidateId,
        paramsHash: member.candidate.paramsHash,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        windows: [{
          window: {
            id: "holdout-window",
            label: "Held-out fixture",
            requestedFrom: first,
            requestedTo: last,
            requiredForPass: true,
          },
          symbol: "BTCUSDT",
          timeframe: "15m",
          candidateId: member.candidate.candidateId,
          paramsHash: member.candidate.paramsHash,
          metrics: {
            startingBalance: 1000,
            endingBalance: 1100,
            totalReturn: 0.1,
            mdd: -0.1,
            trades: 20,
            winRate: 0.5,
            profitFactor: 1.2,
            monthlyReturns: [],
            negativeMonths: 0,
            feeTotal: 1,
            slippageTotal: 1,
          },
          tradeCount: 20,
          processedCandleCount: 8,
          firstProcessedOpenTime: first,
          lastProcessedOpenTime: last,
          durationMs: 1,
        }],
        costConfig: { feeRate: 0.001, slippageRate: 0.001 },
        startedAt: "2024-01-04T00:00:00.000Z",
        completedAt: "2024-01-04T00:00:00.001Z",
        durationMs: 1,
      } as any;
    }
    saveHeldOutCandidateSetArtifact(artifact, { rootDir });

    const file = heldOutCandidateSetArtifactPath(artifact.jobId, { rootDir });
    const changed = JSON.parse(fs.readFileSync(file, "utf8")) as HeldOutCandidateSetArtifact;
    changed.candidates[0]!.evaluation!.windows[0]!.metrics.totalReturn = 0.9;
    fs.writeFileSync(file, JSON.stringify(changed));

    expect(() => loadHeldOutCandidateSetArtifact(artifact.jobId, { rootDir }))
      .toThrow("HELD_OUT_CANDIDATE_SET_ARTIFACT_CORRUPT");
  });

  it("counts a captured candidate-set holdout as exposed to every later single-candidate validation", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-heldout-exposure-set-"));
    roots.push(rootDir);
    const artifact = makeArtifact(rootDir);
    saveHeldOutCandidateSetArtifact(artifact, { rootDir });

    expect(isHeldOutValidationWindowPreviouslyExposed({
      ownerUserId: artifact.ownerUserId,
      jobId: createStrategySearchJobId(),
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      windows: [{ fromOpenTime: first, toOpenTime: last }],
    }, { rootDir })).toBe(true);
    expect(isHeldOutValidationWindowPreviouslyExposed({
      ownerUserId: artifact.ownerUserId,
      jobId: artifact.jobId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      windows: [{ fromOpenTime: first, toOpenTime: last }],
      excludeArtifactKind: "single_candidate",
    }, { rootDir })).toBe(true);
    expect(isHeldOutValidationWindowPreviouslyExposed({
      ownerUserId: "another-owner",
      jobId: createStrategySearchJobId(),
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      windows: [{ fromOpenTime: first, toOpenTime: last }],
    }, { rootDir })).toBe(false);
    expect(isHeldOutValidationWindowPreviouslyExposed({
      ownerUserId: artifact.ownerUserId,
      jobId: createStrategySearchJobId(),
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      windows: [{ fromOpenTime: last + intervalMs, toOpenTime: last + intervalMs * 2 }],
    }, { rootDir })).toBe(false);
  });

  it("fails closed when an exposed single-candidate artifact has no owner identity", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-heldout-missing-owner-"));
    roots.push(rootDir);
    const jobId = createStrategySearchJobId();
    const params = { cost_guard_k: 1 };
    const candidate = {
      candidateId: `${jobId}_candidate_1`,
      iteration: 1,
      paramsHash: computeParamsHash(params),
      params,
      generatorType: "random" as const,
      parentCandidateIds: [],
      createdAt: "2024-01-01T00:00:00.000Z",
    };
    const candles = generateSyntheticCandlesForRange(first, last, intervalMs);
    const artifact: HeldOutValidationArtifact = {
      schemaVersion: 1,
      jobId,
      ownerUserId: "candidate-set-owner",
      reservationId: "reservation-single-candidate",
      status: "data_captured",
      recommendationEligible: false,
      searchStartedAt: "2024-01-01T00:00:00.000Z",
      searchCompletedAt: "2024-01-02T00:00:00.000Z",
      candidateFrozenAt: "2024-01-03T00:00:00.000Z",
      candidate,
      candidateSnapshotSha256: candidateSnapshotSha256(candidate),
      trainingEvidence: [],
      holdoutEvidence: [{
        attemptId: "attempt-single-candidate",
        windowId: "holdout-window",
        symbol: "BTCUSDT",
        timeframe: "15m",
        requestedFromUtc: new Date(first).toISOString(),
        requestedToUtc: new Date(last).toISOString(),
        actualFirstCandleUtc: new Date(first).toISOString(),
        actualLastCandleUtc: new Date(last).toISOString(),
        candleCount: candles.length,
        candleSha256: hashCandleInput(candles),
        candleSpacingVerified: true,
        loadStartedAt: "2024-01-04T00:00:00.000Z",
      }],
      holdoutCandlesByKey: { "BTCUSDT|holdout-window": candles },
    };
    saveHeldOutValidationArtifact(artifact, { rootDir });
    const artifactPath = heldOutValidationArtifactPath(jobId, { rootDir });
    const intactBytes = fs.readFileSync(artifactPath, "utf8");
    expect(() => saveHeldOutValidationArtifact({
      ...artifact,
      ownerUserId: "different-owner",
    }, { rootDir })).toThrow("HELD_OUT_VALIDATION_ARTIFACT_IDENTITY_MISMATCH");
    expect(fs.readFileSync(artifactPath, "utf8")).toBe(intactBytes);
    const damaged = JSON.parse(fs.readFileSync(artifactPath, "utf8")) as Record<string, unknown>;
    delete damaged.ownerUserId;
    fs.writeFileSync(artifactPath, JSON.stringify(damaged));

    expect(() => isHeldOutValidationWindowPreviouslyExposed({
      ownerUserId: "candidate-set-owner",
      jobId: createStrategySearchJobId(),
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      windows: [{ fromOpenTime: first, toOpenTime: last }],
    }, { rootDir })).toThrow("HELD_OUT_VALIDATION_ARTIFACT_CORRUPT");
  });

  it("rejects a changed frozen-candidate-set identity", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-heldout-corrupt-set-"));
    roots.push(rootDir);
    const artifact = makeArtifact(rootDir);
    saveHeldOutCandidateSetArtifact(artifact, { rootDir });
    const file = heldOutCandidateSetArtifactPath(artifact.jobId, { rootDir });
    const changed = JSON.parse(fs.readFileSync(file, "utf8")) as HeldOutCandidateSetArtifact;
    changed.candidates[0]!.candidate.params.cost_guard_k = 999;
    fs.writeFileSync(file, JSON.stringify(changed));

    expect(() => loadHeldOutCandidateSetArtifact(artifact.jobId, { rootDir }))
      .toThrow("HELD_OUT_CANDIDATE_SET_ARTIFACT_CORRUPT");
  });

  it("rejects duplicated candidate identities in a frozen set", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-heldout-duplicate-set-"));
    roots.push(rootDir);
    const artifact = makeArtifact(rootDir);
    artifact.candidates[1] = structuredClone(artifact.candidates[0]!);
    artifact.candidateSetSnapshotSha256 = candidateSetSnapshotSha256(artifact.candidates);

    expect(() => saveHeldOutCandidateSetArtifact(artifact, { rootDir }))
      .toThrow("HELD_OUT_CANDIDATE_SET_ARTIFACT_CORRUPT");
  });

  it("rejects a completed artifact with unevaluated candidates", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-heldout-incomplete-set-"));
    roots.push(rootDir);
    const artifact = makeArtifact(rootDir);
    artifact.status = "completed";

    expect(() => saveHeldOutCandidateSetArtifact(artifact, { rootDir }))
      .toThrow("HELD_OUT_CANDIDATE_SET_ARTIFACT_CORRUPT");
    expect(fs.existsSync(heldOutCandidateSetArtifactPath(artifact.jobId, { rootDir }))).toBe(false);
  });

  it("rejects a set spanning incompatible ranking groups", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-heldout-mixed-group-set-"));
    roots.push(rootDir);
    const artifact = makeArtifact(rootDir);
    artifact.candidates[1]!.rankingCompatibilityGroup = "event_sequence_execution_price_v1";
    artifact.candidateSetSnapshotSha256 = candidateSetSnapshotSha256(artifact.candidates);

    expect(() => saveHeldOutCandidateSetArtifact(artifact, { rootDir }))
      .toThrow("HELD_OUT_CANDIDATE_SET_ARTIFACT_CORRUPT");
  });
});
