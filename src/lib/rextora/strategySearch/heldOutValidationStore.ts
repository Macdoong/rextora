import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { OhlcvCandle } from "../data/ohlcvTypes";
import { computeParamsHash } from "../strategy/strategyHash";
import type { StrategySearchCandidateEvaluation } from "./types";
import type { StrategySearchStoreOptions } from "./jobStore";
import { strategySearchRoot } from "../storage/runtimePaths";
import { assertStrategySearchJobId } from "./searchId";
import type { TrainingCandleEvidence, ReservedHoldoutCandleEvidence } from "./heldOutValidationReservation";
import { hashCandleInput } from "./jobDataEvidence";

export interface FrozenValidationCandidate {
  candidateId: string;
  iteration: number;
  paramsHash: string;
  params: Record<string, number | boolean | string>;
  generatorType: "random" | "local" | "genetic";
  parentCandidateIds: string[];
  createdAt: string;
}

export interface HeldOutValidationArtifact {
  schemaVersion: 1;
  jobId: string;
  ownerUserId: string;
  reservationId: string;
  status: "candidate_frozen" | "data_captured" | "evaluated" | "insufficient_evidence";
  recommendationEligible: false;
  searchStartedAt: string;
  searchCompletedAt: string;
  candidateFrozenAt: string;
  candidate: FrozenValidationCandidate;
  candidateSnapshotSha256: string;
  /** Plain digest detects persisted evaluation mutation/corruption; not a secret signature. */
  evaluationSha256?: string;
  trainingEvidence: TrainingCandleEvidence[];
  holdoutEvidence?: ReservedHoldoutCandleEvidence[];
  holdoutCandlesByKey?: Record<string, OhlcvCandle[]>;
  evaluation?: StrategySearchCandidateEvaluation;
  sampleSufficient?: boolean;
  minimumTradesPerSymbol?: number;
}

export function heldOutEvaluationSha256(
  evaluation: StrategySearchCandidateEvaluation,
): string {
  return crypto.createHash("sha256").update(JSON.stringify(evaluation)).digest("hex");
}

function rootDir(options?: StrategySearchStoreOptions): string {
  return path.resolve(options?.rootDir ?? strategySearchRoot());
}

export function heldOutValidationArtifactPath(
  jobId: string,
  options?: StrategySearchStoreOptions,
): string {
  assertStrategySearchJobId(jobId);
  return path.join(rootDir(options), "jobs", `${jobId}.heldout-validation.json`);
}

export function loadHeldOutValidationArtifact(
  jobId: string,
  options?: StrategySearchStoreOptions,
): HeldOutValidationArtifact | null {
  const filePath = heldOutValidationArtifactPath(jobId, options);
  if (!fs.existsSync(filePath)) return null;
  const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as HeldOutValidationArtifact;
  if (
    parsed?.schemaVersion !== 1 ||
    parsed.jobId !== jobId ||
    !parsed.ownerUserId?.trim() ||
    !parsed.reservationId?.trim() ||
    parsed.recommendationEligible !== false ||
    !["candidate_frozen", "data_captured", "evaluated", "insufficient_evidence"].includes(parsed.status)
  ) {
    throw new Error("HELD_OUT_VALIDATION_ARTIFACT_CORRUPT");
  }
  const candidateDigest = crypto.createHash("sha256")
    .update(JSON.stringify(parsed.candidate)).digest("hex") as string;
  if (
    candidateDigest !== parsed.candidateSnapshotSha256 ||
    computeParamsHash(parsed.candidate.params) !== parsed.candidate.paramsHash
  ) throw new Error("HELD_OUT_VALIDATION_ARTIFACT_CORRUPT");
  if (parsed.evaluation) {
    if (
      !/^[a-f0-9]{64}$/.test(parsed.evaluationSha256 ?? "") ||
      parsed.evaluationSha256 !== heldOutEvaluationSha256(parsed.evaluation)
    ) throw new Error("HELD_OUT_VALIDATION_ARTIFACT_CORRUPT");
  } else if (
    parsed.evaluationSha256 !== undefined ||
    parsed.status === "evaluated" || parsed.status === "insufficient_evidence"
  ) throw new Error("HELD_OUT_VALIDATION_ARTIFACT_CORRUPT");
  if (parsed.holdoutCandlesByKey) {
    if (!Array.isArray(parsed.holdoutEvidence) || parsed.holdoutEvidence.length === 0) {
      throw new Error("HELD_OUT_VALIDATION_ARTIFACT_CORRUPT");
    }
    for (const evidence of parsed.holdoutEvidence) {
      const candles = parsed.holdoutCandlesByKey[`${evidence.symbol}|${evidence.windowId}`];
      if (
        !Array.isArray(candles) || candles.length !== evidence.candleCount ||
        hashCandleInput(candles) !== evidence.candleSha256 ||
        candles[0]?.openTime !== Date.parse(evidence.actualFirstCandleUtc) ||
        candles[candles.length - 1]?.openTime !== Date.parse(evidence.actualLastCandleUtc)
      ) throw new Error("HELD_OUT_VALIDATION_ARTIFACT_CORRUPT");
    }
  } else if (parsed.status !== "candidate_frozen") {
    throw new Error("HELD_OUT_VALIDATION_ARTIFACT_CORRUPT");
  }
  return parsed;
}

export function saveHeldOutValidationArtifact(
  artifact: HeldOutValidationArtifact,
  options?: StrategySearchStoreOptions,
): HeldOutValidationArtifact {
  const persistedArtifact: HeldOutValidationArtifact = {
    ...artifact,
    ...(artifact.evaluation
      ? { evaluationSha256: heldOutEvaluationSha256(artifact.evaluation) }
      : {}),
  };
  if (!persistedArtifact.evaluation) delete persistedArtifact.evaluationSha256;
  const target = heldOutValidationArtifactPath(persistedArtifact.jobId, options);
  if (fs.existsSync(target)) {
    const existing = loadHeldOutValidationArtifact(persistedArtifact.jobId, options);
    if (!existing) throw new Error("HELD_OUT_VALIDATION_ARTIFACT_CORRUPT");
    if (
      existing.ownerUserId !== persistedArtifact.ownerUserId ||
      existing.reservationId !== persistedArtifact.reservationId ||
      existing.candidateSnapshotSha256 !== persistedArtifact.candidateSnapshotSha256
    ) {
      throw new Error("HELD_OUT_VALIDATION_ARTIFACT_IDENTITY_MISMATCH");
    }
  }
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const temporary = `${target}.${process.pid}.tmp`;
  const fd = fs.openSync(temporary, "w");
  try {
    fs.writeFileSync(fd, JSON.stringify(persistedArtifact), "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temporary, target);
  return persistedArtifact;
}
