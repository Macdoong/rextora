/**
 * Durable, non-secret evidence for the candle input snapshots used by a
 * Strategy Search execution attempt. Raw candle arrays are intentionally not
 * duplicated: a stable digest, bounds, count, and loader metadata identify the
 * exact normalized inputs without expanding job/trial records.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { OhlcvCandle } from "../data/ohlcvTypes";
import { strategySearchRoot } from "../storage/runtimePaths";
import { writeDurableJsonPayload } from "./durableJsonWrite";
import type { StrategySearchStoreOptions } from "./jobStore";
import { assertStrategySearchJobId } from "./searchId";

export type JobDataEvidenceSource =
  | "binance_historical"
  | "preloaded_fixture"
  | "custom_loader";

/** Hash-only provenance for the hourly warmup candles used solely for regimes. */
export interface JobDataRegimeContextEvidence {
  status: "captured" | "unavailable";
  source: JobDataEvidenceSource | null;
  timeframe: "1h";
  requestedFromUtc: string;
  requestedToUtc: string;
  actualFirstCandleUtc: string | null;
  actualLastCandleUtc: string | null;
  candleCount: number;
  candleSha256: string | null;
  unavailableReason?: "not_provided" | "load_failed" | "empty";
}

export interface JobDataWindowEvidence {
  symbol: string;
  timeframe: string;
  windowId: string;
  requestedFromUtc: string;
  requestedToUtc: string;
  actualFirstCandleUtc: string | null;
  actualLastCandleUtc: string | null;
  candleCount: number;
  candleSha256: string;
  pagesFetched: number | null;
  expectedBars: number | null;
  paginationTerminatedBy: string | null;
  /** Set only after the exact candle array passes historical coverage checks. */
  coverageVerified?: boolean;
  /** Optional for backward-compatible readers of historical evidence. */
  regimeContextEvidence?: JobDataRegimeContextEvidence;
}

export interface JobDataEvidenceAttempt {
  schemaVersion: 1;
  jobId: string;
  attemptId: string;
  source: JobDataEvidenceSource;
  dataVersion: string;
  startedAt: string;
  updatedAt: string;
  status: "loading" | "captured" | "partial" | "failed";
  windows: JobDataWindowEvidence[];
}

export class JobDataEvidenceIntegrityError extends Error {
  readonly code = "INVALID_JOB_DATA_EVIDENCE";

  constructor() {
    super("INVALID_JOB_DATA_EVIDENCE");
    this.name = "JobDataEvidenceIntegrityError";
  }
}

const ATTEMPT_ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;

function isUtcTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function isNullableUtcTimestamp(value: unknown): value is string | null {
  return value === null || isUtcTimestamp(value);
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isEvidenceSource(value: unknown): value is JobDataEvidenceSource {
  return value === "binance_historical" || value === "preloaded_fixture" || value === "custom_loader";
}

function isRegimeContextEvidence(value: unknown): value is JobDataRegimeContextEvidence {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const evidence = value as Record<string, unknown>;
  if (
    evidence.timeframe !== "1h" ||
    !isUtcTimestamp(evidence.requestedFromUtc) ||
    !isUtcTimestamp(evidence.requestedToUtc) ||
    Date.parse(evidence.requestedFromUtc) > Date.parse(evidence.requestedToUtc) ||
    !isNullableUtcTimestamp(evidence.actualFirstCandleUtc) ||
    !isNullableUtcTimestamp(evidence.actualLastCandleUtc) ||
    !isNonNegativeSafeInteger(evidence.candleCount)
  ) return false;
  if (evidence.status === "captured") {
    return isEvidenceSource(evidence.source) &&
      evidence.candleCount > 0 &&
      typeof evidence.actualFirstCandleUtc === "string" &&
      typeof evidence.actualLastCandleUtc === "string" &&
      Date.parse(evidence.actualFirstCandleUtc) <= Date.parse(evidence.actualLastCandleUtc) &&
      typeof evidence.candleSha256 === "string" && SHA256_PATTERN.test(evidence.candleSha256) &&
      evidence.unavailableReason === undefined;
  }
  if (evidence.status === "unavailable") {
    return evidence.source === null && evidence.candleCount === 0 &&
      evidence.actualFirstCandleUtc === null && evidence.actualLastCandleUtc === null &&
      evidence.candleSha256 === null &&
      (evidence.unavailableReason === undefined ||
        evidence.unavailableReason === "not_provided" ||
        evidence.unavailableReason === "load_failed" ||
        evidence.unavailableReason === "empty");
  }
  return false;
}

function isWindowEvidence(value: unknown): value is JobDataWindowEvidence {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const window = value as Record<string, unknown>;
  if (
    typeof window.symbol !== "string" || !window.symbol.trim() ||
    typeof window.timeframe !== "string" || !window.timeframe.trim() ||
    typeof window.windowId !== "string" || !window.windowId.trim() ||
    !isUtcTimestamp(window.requestedFromUtc) ||
    !isUtcTimestamp(window.requestedToUtc) ||
    Date.parse(window.requestedFromUtc) > Date.parse(window.requestedToUtc) ||
    !isNullableUtcTimestamp(window.actualFirstCandleUtc) ||
    !isNullableUtcTimestamp(window.actualLastCandleUtc) ||
    !isNonNegativeSafeInteger(window.candleCount) ||
    typeof window.candleSha256 !== "string" || !SHA256_PATTERN.test(window.candleSha256) ||
    !(window.pagesFetched === null || isNonNegativeSafeInteger(window.pagesFetched)) ||
    !(window.expectedBars === null || isNonNegativeSafeInteger(window.expectedBars)) ||
    !(window.paginationTerminatedBy === null ||
      (typeof window.paginationTerminatedBy === "string" && Boolean(window.paginationTerminatedBy.trim()))) ||
    !(window.coverageVerified === undefined || typeof window.coverageVerified === "boolean") ||
    !(window.regimeContextEvidence === undefined || isRegimeContextEvidence(window.regimeContextEvidence))
  ) return false;
  if (window.candleCount === 0) {
    return window.actualFirstCandleUtc === null && window.actualLastCandleUtc === null;
  }
  return typeof window.actualFirstCandleUtc === "string" &&
    typeof window.actualLastCandleUtc === "string" &&
    Date.parse(window.actualFirstCandleUtc) <= Date.parse(window.actualLastCandleUtc);
}

function isEvidenceAttempt(value: unknown, jobId: string, filenameAttemptId: string): value is JobDataEvidenceAttempt {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const attempt = value as Record<string, unknown>;
  if (
    attempt.schemaVersion !== 1 ||
    attempt.jobId !== jobId ||
    typeof attempt.attemptId !== "string" ||
    attempt.attemptId.toLowerCase() !== filenameAttemptId.toLowerCase() ||
    !ATTEMPT_ID_PATTERN.test(attempt.attemptId) ||
    !isEvidenceSource(attempt.source) ||
    typeof attempt.dataVersion !== "string" || !attempt.dataVersion.trim() ||
    !isUtcTimestamp(attempt.startedAt) ||
    !isUtcTimestamp(attempt.updatedAt) ||
    !(attempt.status === "loading" || attempt.status === "captured" ||
      attempt.status === "partial" || attempt.status === "failed") ||
    !Array.isArray(attempt.windows) || !attempt.windows.every(isWindowEvidence)
  ) return false;

  const windows = attempt.windows as JobDataWindowEvidence[];
  const keys = windows.map((window) => `${window.symbol}|${window.timeframe}|${window.windowId}`);
  if (new Set(keys).size !== keys.length) return false;
  if (attempt.status === "captured" && windows.length === 0) return false;
  return true;
}

function rootDir(options?: StrategySearchStoreOptions): string {
  return path.resolve(options?.rootDir ?? strategySearchRoot());
}

function attemptDir(jobId: string, options?: StrategySearchStoreOptions): string {
  assertStrategySearchJobId(jobId);
  return path.join(rootDir(options), "jobs", `${jobId}.data-evidence`);
}

function attemptPath(
  jobId: string,
  attemptId: string,
  options?: StrategySearchStoreOptions,
): string {
  if (!ATTEMPT_ID_PATTERN.test(attemptId)) {
    throw new Error("INVALID_DATA_EVIDENCE_ATTEMPT_ID");
  }
  return path.join(attemptDir(jobId, options), `${attemptId}.json`);
}

export function createJobDataEvidenceAttempt(input: {
  jobId: string;
  attemptId: string;
  source: JobDataEvidenceSource;
  dataVersion: string;
  now?: string;
}): JobDataEvidenceAttempt {
  const now = input.now ?? new Date().toISOString();
  return {
    schemaVersion: 1,
    jobId: input.jobId,
    attemptId: input.attemptId,
    source: input.source,
    dataVersion: input.dataVersion,
    startedAt: now,
    updatedAt: now,
    status: "loading",
    windows: [],
  };
}

export function saveJobDataEvidenceAttempt(
  attempt: JobDataEvidenceAttempt,
  options?: StrategySearchStoreOptions,
): JobDataEvidenceAttempt {
  if (!isEvidenceAttempt(attempt, attempt.jobId, attempt.attemptId)) {
    throw new JobDataEvidenceIntegrityError();
  }
  const target = attemptPath(attempt.jobId, attempt.attemptId, options);
  writeDurableJsonPayload(target, JSON.stringify(attempt, null, 2));
  return attempt;
}

export function listJobDataEvidenceAttempts(
  jobId: string,
  options?: StrategySearchStoreOptions,
): JobDataEvidenceAttempt[] {
  const dir = attemptDir(jobId, options);
  if (!fs.existsSync(dir)) return [];
  const attempts = fs.readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .map((file) => {
      const filenameAttemptId = file.slice(0, -".json".length);
      const filePath = path.join(dir, file);
      try {
        const stat = fs.lstatSync(filePath);
        if (!stat.isFile() || stat.isSymbolicLink() || !ATTEMPT_ID_PATTERN.test(filenameAttemptId)) {
          throw new JobDataEvidenceIntegrityError();
        }
        const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
        if (!isEvidenceAttempt(parsed, jobId, filenameAttemptId)) {
          throw new JobDataEvidenceIntegrityError();
        }
        return parsed;
      } catch {
        throw new JobDataEvidenceIntegrityError();
      }
    });
  return attempts
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

/** Exact same-job input continuity check; loader telemetry is not economic input. */
export function sameJobDataEvidenceSnapshot(
  left: JobDataEvidenceAttempt,
  right: JobDataEvidenceAttempt,
): boolean {
  if (
    left.jobId !== right.jobId || left.source !== right.source ||
    left.dataVersion !== right.dataVersion ||
    left.status !== "captured" || right.status !== "captured" ||
    left.windows.length !== right.windows.length
  ) return false;
  const signature = (attempt: JobDataEvidenceAttempt) => attempt.windows
    .map((window) => ({
      symbol: window.symbol,
      timeframe: window.timeframe,
      windowId: window.windowId,
      requestedFromUtc: window.requestedFromUtc,
      requestedToUtc: window.requestedToUtc,
      actualFirstCandleUtc: window.actualFirstCandleUtc,
      actualLastCandleUtc: window.actualLastCandleUtc,
      candleCount: window.candleCount,
      candleSha256: window.candleSha256,
      regimeContextEvidence: window.regimeContextEvidence ?? null,
    }))
    .sort((a, b) =>
      a.symbol.localeCompare(b.symbol) ||
      a.timeframe.localeCompare(b.timeframe) ||
      a.windowId.localeCompare(b.windowId),
    );
  return JSON.stringify(signature(left)) === JSON.stringify(signature(right));
}

export function hashCandleInput(candles: readonly OhlcvCandle[]): string {
  const hash = crypto.createHash("sha256");
  for (const candle of candles) {
    hash.update(JSON.stringify([
      candle.openTime,
      candle.open,
      candle.high,
      candle.low,
      candle.close,
      candle.volume,
      candle.closeTime ?? null,
    ]));
    hash.update("\n");
  }
  return hash.digest("hex");
}
