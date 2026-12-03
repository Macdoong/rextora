import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { OhlcvCandle } from "../data/ohlcvTypes";
import { computeParamsHash } from "../strategy/strategyHash";
import type { StrategySearchStoreOptions } from "./jobStore";
import { strategySearchRoot } from "../storage/runtimePaths";
import { assertStrategySearchJobId } from "./searchId";
import type {
  ReservedHoldoutCandleEvidence,
  TrainingCandleEvidence,
} from "./heldOutValidationReservation";
import { hashCandleInput } from "./jobDataEvidence";
import type { FrozenValidationCandidate } from "./heldOutValidationStore";
import type { StrategySearchCandidateEvaluation } from "./types";

export interface FrozenCandidateSetMember {
  candidateRank: number;
  rankingCompatibilityGroup:
    | "safe_execution_price_v1"
    | "event_sequence_execution_price_v1"
    | "event_sequence_ledger_v0";
  candidate: FrozenValidationCandidate;
  candidateSnapshotSha256: string;
  status: "pending" | "evaluated" | "insufficient_evidence";
  evaluation?: StrategySearchCandidateEvaluation;
  /** Plain digest detects persisted evaluation mutation/corruption; not a secret signature. */
  evaluationSha256?: string;
  sampleSufficient?: boolean;
}

/**
 * A separately versioned, pre-registered set of Search candidates evaluated
 * against one captured holdout. This is evidence for comparison only, never a
 * recommendation or execution authorization.
 */
export interface HeldOutCandidateSetArtifact {
  schemaVersion: 1;
  jobId: string;
  ownerUserId: string;
  reservationId: string;
  status: "candidate_set_frozen" | "data_captured" | "evaluating" | "completed";
  recommendationEligible: false;
  searchStartedAt: string;
  searchCompletedAt: string;
  candidateSetFrozenAt: string;
  candidateSetSnapshotSha256: string;
  candidates: FrozenCandidateSetMember[];
  trainingEvidence: TrainingCandleEvidence[];
  holdoutEvidence?: ReservedHoldoutCandleEvidence[];
  holdoutCandlesByKey?: Record<string, OhlcvCandle[]>;
}

const MAX_CANDIDATES = 10;

function rootDir(options?: StrategySearchStoreOptions): string {
  return path.resolve(options?.rootDir ?? strategySearchRoot());
}

export function heldOutCandidateSetArtifactPath(
  jobId: string,
  options?: StrategySearchStoreOptions,
): string {
  assertStrategySearchJobId(jobId);
  return path.join(rootDir(options), "jobs", `${jobId}.heldout-candidate-set.json`);
}

export function candidateSnapshotSha256(candidate: FrozenValidationCandidate): string {
  return crypto.createHash("sha256").update(JSON.stringify(candidate)).digest("hex");
}

export function candidateSetSnapshotSha256(candidates: readonly FrozenCandidateSetMember[]): string {
  const identities = candidates.map(({ candidateRank, rankingCompatibilityGroup, candidate, candidateSnapshotSha256: digest }) => ({
    candidateRank,
    rankingCompatibilityGroup,
    candidate,
    candidateSnapshotSha256: digest,
  }));
  return crypto.createHash("sha256").update(JSON.stringify(identities)).digest("hex");
}

export function candidateSetEvaluationSha256(
  evaluation: StrategySearchCandidateEvaluation,
): string {
  return crypto.createHash("sha256").update(JSON.stringify(evaluation)).digest("hex");
}

function validateCandidateSetArtifact(
  parsed: HeldOutCandidateSetArtifact,
  jobId: string,
): HeldOutCandidateSetArtifact {
  if (
    parsed?.schemaVersion !== 1 || parsed.jobId !== jobId ||
    !parsed.ownerUserId?.trim() || !parsed.reservationId?.trim() ||
    parsed.recommendationEligible !== false ||
    !["candidate_set_frozen", "data_captured", "evaluating", "completed"].includes(parsed.status) ||
    !Array.isArray(parsed.candidates) || parsed.candidates.length < 2 ||
    parsed.candidates.length > MAX_CANDIDATES || !Array.isArray(parsed.trainingEvidence) ||
    parsed.trainingEvidence.length === 0
  ) throw new Error("HELD_OUT_CANDIDATE_SET_ARTIFACT_CORRUPT");

  const identities = new Set<string>();
  const ranks = new Set<number>();
  const groups = new Set<string>();
  for (const member of parsed.candidates) {
    const candidate = member?.candidate;
    if (!candidate || !candidate.candidateId?.trim() ||
      !Number.isSafeInteger(candidate.iteration) || candidate.iteration < 0 ||
      typeof candidate.paramsHash !== "string" || !candidate.paramsHash.trim() ||
      computeParamsHash(candidate.params) !== candidate.paramsHash ||
      member.candidateSnapshotSha256 !== candidateSnapshotSha256(candidate)
    ) throw new Error("HELD_OUT_CANDIDATE_SET_ARTIFACT_CORRUPT");
    if (!Number.isSafeInteger(member.candidateRank) || member.candidateRank < 1 ||
      !["safe_execution_price_v1", "event_sequence_execution_price_v1", "event_sequence_ledger_v0"]
        .includes(member.rankingCompatibilityGroup)) {
      throw new Error("HELD_OUT_CANDIDATE_SET_ARTIFACT_CORRUPT");
    }
    const identity = `${candidate.candidateId}|${candidate.iteration}|${candidate.paramsHash}`;
    if (identities.has(identity) || ranks.has(member.candidateRank)) {
      throw new Error("HELD_OUT_CANDIDATE_SET_ARTIFACT_CORRUPT");
    }
    identities.add(identity);
    ranks.add(member.candidateRank);
    groups.add(member.rankingCompatibilityGroup);
    if (
      !["pending", "evaluated", "insufficient_evidence"].includes(member.status) ||
      ((member.status === "evaluated" || member.status === "insufficient_evidence") &&
        (!member.evaluation || typeof member.sampleSufficient !== "boolean")) ||
      (member.status === "evaluated" && member.sampleSufficient !== true) ||
      (member.status === "insufficient_evidence" && member.sampleSufficient !== false) ||
      (member.evaluation && (
        member.evaluation.candidateId !== candidate.candidateId ||
        member.evaluation.paramsHash !== candidate.paramsHash
      )) ||
      (member.evaluation && (
        !/^[a-f0-9]{64}$/.test(member.evaluationSha256 ?? "") ||
        member.evaluationSha256 !== candidateSetEvaluationSha256(member.evaluation)
      )) ||
      (!member.evaluation && member.evaluationSha256 !== undefined) ||
      (member.status === "pending" &&
        (member.evaluation !== undefined || member.sampleSufficient !== undefined))
    ) throw new Error("HELD_OUT_CANDIDATE_SET_ARTIFACT_CORRUPT");
  }
  if (groups.size !== 1) throw new Error("HELD_OUT_CANDIDATE_SET_ARTIFACT_CORRUPT");
  if (parsed.candidateSetSnapshotSha256 !== candidateSetSnapshotSha256(parsed.candidates)) {
    throw new Error("HELD_OUT_CANDIDATE_SET_ARTIFACT_CORRUPT");
  }
  const startedAt = Date.parse(parsed.searchStartedAt);
  const completedAt = Date.parse(parsed.searchCompletedAt);
  const frozenAt = Date.parse(parsed.candidateSetFrozenAt);
  if (!Number.isFinite(startedAt) || !Number.isFinite(completedAt) ||
    !Number.isFinite(frozenAt) || startedAt >= completedAt || completedAt >= frozenAt) {
    throw new Error("HELD_OUT_CANDIDATE_SET_ARTIFACT_CORRUPT");
  }

  const hasCapturedData = Boolean(parsed.holdoutCandlesByKey);
  if (parsed.holdoutCandlesByKey) {
    if (!Array.isArray(parsed.holdoutEvidence) || parsed.holdoutEvidence.length === 0 ||
      parsed.status === "candidate_set_frozen") {
      throw new Error("HELD_OUT_CANDIDATE_SET_ARTIFACT_CORRUPT");
    }
    for (const evidence of parsed.holdoutEvidence) {
      const candles = parsed.holdoutCandlesByKey[`${evidence.symbol}|${evidence.windowId}`];
      if (!Array.isArray(candles) || candles.length !== evidence.candleCount ||
        hashCandleInput(candles) !== evidence.candleSha256 ||
        candles[0]?.openTime !== Date.parse(evidence.actualFirstCandleUtc) ||
        candles[candles.length - 1]?.openTime !== Date.parse(evidence.actualLastCandleUtc)
      ) throw new Error("HELD_OUT_CANDIDATE_SET_ARTIFACT_CORRUPT");
    }
  } else if (parsed.status !== "candidate_set_frozen") {
    throw new Error("HELD_OUT_CANDIDATE_SET_ARTIFACT_CORRUPT");
  }
  const pendingCount = parsed.candidates.filter(({ status }) => status === "pending").length;
  if (
    (parsed.status === "candidate_set_frozen" && hasCapturedData) ||
    (parsed.status === "data_captured" && (!hasCapturedData || pendingCount !== parsed.candidates.length)) ||
    (parsed.status === "evaluating" && (!hasCapturedData || pendingCount === 0)) ||
    (parsed.status === "completed" && (!hasCapturedData || pendingCount !== 0))
  ) throw new Error("HELD_OUT_CANDIDATE_SET_ARTIFACT_CORRUPT");
  return parsed;
}

export function loadHeldOutCandidateSetArtifact(
  jobId: string,
  options?: StrategySearchStoreOptions,
): HeldOutCandidateSetArtifact | null {
  const filePath = heldOutCandidateSetArtifactPath(jobId, options);
  if (!fs.existsSync(filePath)) return null;
  const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as HeldOutCandidateSetArtifact;
  return validateCandidateSetArtifact(parsed, jobId);
}

export function saveHeldOutCandidateSetArtifact(
  artifact: HeldOutCandidateSetArtifact,
  options?: StrategySearchStoreOptions,
): HeldOutCandidateSetArtifact {
  const persistedArtifact: HeldOutCandidateSetArtifact = {
    ...artifact,
    candidates: artifact.candidates.map((member) => ({
      ...member,
      ...(member.evaluation
        ? { evaluationSha256: candidateSetEvaluationSha256(member.evaluation) }
        : {}),
    })),
  };
  for (const member of persistedArtifact.candidates) {
    if (!member.evaluation) delete member.evaluationSha256;
  }
  // Round-trip validation is shared with every reader, including the exposure guard.
  validateCandidateSetArtifact(persistedArtifact, persistedArtifact.jobId);
  const target = heldOutCandidateSetArtifactPath(persistedArtifact.jobId, options);
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const temporary = `${target}.${process.pid}.tmp`;
  const fd = fs.openSync(temporary, "w", 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(persistedArtifact), "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temporary, target);
  const loaded = loadHeldOutCandidateSetArtifact(persistedArtifact.jobId, options);
  if (!loaded) throw new Error("HELD_OUT_CANDIDATE_SET_ARTIFACT_WRITE_FAILED");
  return loaded;
}
