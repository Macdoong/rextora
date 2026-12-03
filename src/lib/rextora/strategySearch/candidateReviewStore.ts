import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { recoverAtomicJsonFile, writeAtomicJsonFile } from "@/src/lib/rextora/storage/atomicJsonWrite";
import { rextoraDataRoot, strategySearchRoot } from "@/src/lib/rextora/storage/runtimePaths";
import { withAgentSessionWriteLock } from "@/src/lib/rextora/agent/v2/session/sessionPersistence";
import type { CandidateReviewIdentity } from "./candidateReviewIdentity";

export interface CandidateReviewDisposition extends CandidateReviewIdentity {
  disposition: "excluded_from_review";
  updatedAt: string;
}

interface CandidateReviewFile {
  schemaVersion: 1;
  ownerUserId: string;
  jobId: string;
  records: CandidateReviewDisposition[];
}

function reviewRoot(): string {
  const override = process.env.REXTORA_CANDIDATE_REVIEW_DIR?.trim();
  return override
    ? path.resolve(override)
    : path.join(strategySearchRoot() || path.join(rextoraDataRoot(), "strategy-search"), "candidate-reviews");
}

function key(ownerUserId: string, jobId: string): string {
  return crypto.createHash("sha256").update(`${ownerUserId}\0${jobId}`).digest("hex");
}

function filePath(ownerUserId: string, jobId: string): string {
  return path.join(reviewRoot(), `${key(ownerUserId, jobId)}.json`);
}

function isIdentity(value: unknown): value is CandidateReviewIdentity {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.candidateId === "string" && record.candidateId.length > 0 &&
    Number.isSafeInteger(record.iteration) && Number(record.iteration) >= 0 &&
    typeof record.paramsHash === "string" && record.paramsHash.length > 0;
}

function parseFile(value: unknown, ownerUserId: string, jobId: string): CandidateReviewFile {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("CANDIDATE_REVIEW_STORE_CORRUPT");
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== 1 || record.ownerUserId !== ownerUserId || record.jobId !== jobId || !Array.isArray(record.records)) {
    throw new Error("CANDIDATE_REVIEW_STORE_CORRUPT");
  }
  const records = record.records;
  if (!records.every((item) => {
    if (!isIdentity(item)) return false;
    const itemRecord = item as CandidateReviewDisposition;
    return itemRecord.disposition === "excluded_from_review" && typeof itemRecord.updatedAt === "string" && Number.isFinite(Date.parse(itemRecord.updatedAt));
  })) throw new Error("CANDIDATE_REVIEW_STORE_CORRUPT");
  return { schemaVersion: 1, ownerUserId, jobId, records: records as CandidateReviewDisposition[] };
}

function readFile(ownerUserId: string, jobId: string): CandidateReviewFile {
  const file = filePath(ownerUserId, jobId);
  recoverAtomicJsonFile(file);
  if (!fs.existsSync(file)) return { schemaVersion: 1, ownerUserId, jobId, records: [] };
  try {
    return parseFile(JSON.parse(fs.readFileSync(file, "utf8")) as unknown, ownerUserId, jobId);
  } catch (error) {
    if (error instanceof Error && error.message === "CANDIDATE_REVIEW_STORE_CORRUPT") throw error;
    throw new Error("CANDIDATE_REVIEW_STORE_READ_FAILED");
  }
}

function withReviewLock<T>(ownerUserId: string, jobId: string, work: () => T): T {
  return withAgentSessionWriteLock(`agent_candidate_review_${key(ownerUserId, jobId).slice(0, 40)}`, work, reviewRoot());
}

export function listCandidateReviewDispositions(
  ownerUserId: string,
  jobId: string,
): CandidateReviewDisposition[] {
  return withReviewLock(ownerUserId, jobId, () => readFile(ownerUserId, jobId).records.map((item) => ({ ...item })));
}

export function setCandidateReviewDisposition(input: {
  ownerUserId: string;
  jobId: string;
  identity: CandidateReviewIdentity;
  disposition: "excluded_from_review" | null;
  now?: string;
}): CandidateReviewDisposition[] {
  if (!input.ownerUserId.trim() || !input.jobId.trim() || !isIdentity(input.identity)) {
    throw new Error("CANDIDATE_REVIEW_IDENTITY_INVALID");
  }
  return withReviewLock(input.ownerUserId, input.jobId, () => {
    const current = readFile(input.ownerUserId, input.jobId);
    const matches = (item: CandidateReviewIdentity) =>
      item.candidateId === input.identity.candidateId &&
      item.iteration === input.identity.iteration &&
      item.paramsHash === input.identity.paramsHash;
    const remaining = current.records.filter((item) => !matches(item));
    if (input.disposition) {
      const updatedAt = input.now ?? new Date().toISOString();
      if (!Number.isFinite(Date.parse(updatedAt))) throw new Error("CANDIDATE_REVIEW_TIMESTAMP_INVALID");
      remaining.push({ ...input.identity, disposition: input.disposition, updatedAt });
    }
    const next: CandidateReviewFile = {
      schemaVersion: 1,
      ownerUserId: input.ownerUserId,
      jobId: input.jobId,
      records: remaining,
    };
    const file = filePath(input.ownerUserId, input.jobId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeAtomicJsonFile(file, JSON.stringify(next, null, 2));
    return next.records.map((item) => ({ ...item }));
  });
}

