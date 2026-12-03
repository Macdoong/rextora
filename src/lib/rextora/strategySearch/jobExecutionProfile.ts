/**
 * Persisted execution profile for Strategy Search API jobs.
 *
 * Sidecar file next to the job JSON (same store root). Does not change
 * StrategySearchCheckpoint / trial persistence format.
 *
 * Path: <root>/jobs/<jobId>.execution.json
 */

import fs from "node:fs";
import path from "node:path";
import {
  StrategySearchPersistenceError,
  type StrategySearchStoreOptions,
} from "./jobStore";
import { assertStrategySearchJobId } from "./searchId";
import type {
  StrategySearchBacktestCostConfig,
  StrategySearchCostStressScenario,
  StrategySearchJitterConfig,
  StrategySearchPassPolicy,
  StrategySearchScoreWeights,
} from "./types";
import type { StrategySearchRankingObjective } from "./rankingObjective";
import { isStrategySearchRankingObjective } from "./rankingObjective";
import { strategySearchRoot } from "../storage/runtimePaths";
import {
  EVENT_SEQUENCE_COST_MODEL_EXECUTION_PRICE_V1,
  resolveEventSequenceCostModel,
  type EventSequenceCostModel,
} from "../strategy/eventSequenceCostModel";

export const STRATEGY_SEARCH_EXECUTION_PROFILE_VERSION = 1 as const;

export const NEW_JOB_EVENT_SEQUENCE_COST_MODEL =
  EVENT_SEQUENCE_COST_MODEL_EXECUTION_PRICE_V1;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isOptionalFiniteNumber(value: unknown): boolean {
  return value === undefined || value === null || isFiniteNumber(value);
}

function isDataReference(value: unknown): value is StrategySearchDataReference {
  return isRecord(value) &&
    isFiniteNumber(value.availableFrom) &&
    isFiniteNumber(value.availableTo) &&
    value.availableFrom <= value.availableTo &&
    (value.source === "binance_historical" || value.source === "preloaded");
}

function isHoldoutWindow(value: unknown): value is StrategySearchHoldoutWindow {
  return isRecord(value) &&
    typeof value.id === "string" && value.id.trim().length > 0 &&
    typeof value.label === "string" &&
    isFiniteNumber(value.fromOpenTime) &&
    isFiniteNumber(value.toOpenTime) &&
    value.fromOpenTime <= value.toOpenTime &&
    value.requiredForPass === false;
}

function isHoldoutReservation(value: unknown): value is StrategySearchHoldoutReservation {
  if (!isRecord(value)) return false;
  return value.schemaVersion === 1 &&
    typeof value.reservationId === "string" && value.reservationId.trim().length > 0 &&
    typeof value.sourceJobId === "string" && value.sourceJobId.trim().length > 0 &&
    typeof value.createdAt === "string" && Number.isFinite(Date.parse(value.createdAt)) &&
    value.status === "reserved" &&
    Array.isArray(value.symbols) && value.symbols.length > 0 &&
    value.symbols.every((symbol) => typeof symbol === "string" && symbol.trim().length > 0) &&
    typeof value.timeframe === "string" && value.timeframe.trim().length > 0 &&
    typeof value.dataVersion === "string" && value.dataVersion.trim().length > 0 &&
    isHoldoutWindow(value.window) &&
    (value.windows === undefined ||
      (Array.isArray(value.windows) && value.windows.length > 0 && value.windows.every(isHoldoutWindow))) &&
    value.candidateFrozenAt === null;
}

function isStrategySearchExecutionProfile(value: unknown): value is StrategySearchExecutionProfile {
  if (!isRecord(value) || value.version !== STRATEGY_SEARCH_EXECUTION_PROFILE_VERSION) return false;
  if (!isFiniteNumber(value.balance) || value.balance <= 0 || !isDataReference(value.dataRef)) return false;

  const costs = value.baseCostConfig;
  if (!isRecord(costs) ||
      ![costs.feeRate, costs.slippageRate, costs.fundingRate, costs.spreadRate].every(isFiniteNumber) ||
      typeof costs.applyFunding !== "boolean" || typeof costs.applySpread !== "boolean") return false;

  const policy = value.passPolicy;
  if (!isRecord(policy) || !isRecord(policy.thresholds)) return false;
  const thresholds = policy.thresholds;
  if (!["minTotalReturn", "maxMdd", "minTradeCount", "minWinRate"].every((key) =>
    isOptionalFiniteNumber(thresholds[key]),
  )) return false;

  const weights = value.scoreWeights;
  if (!isRecord(weights) ||
      !["returnWeight", "mddWeight", "profitFactorWeight", "winRateWeight", "tradeAdequacyWeight", "negativeMonthWeight", "consistencyWeight"]
        .every((key) => isFiniteNumber(weights[key])) ||
      !isOptionalFiniteNumber(weights.tradeAdequacyReference)) return false;

  if (!Array.isArray(value.costStressScenarios) || !value.costStressScenarios.every((scenario) =>
    isRecord(scenario) &&
    typeof scenario.id === "string" && scenario.id.trim().length > 0 &&
    typeof scenario.label === "string" &&
    typeof scenario.requiredForPass === "boolean" &&
    [scenario.feeMultiplier, scenario.slippageMultiplier, scenario.fundingMultiplier,
      scenario.spreadMultiplier, scenario.costGuardKMultiplier].every(isFiniteNumber),
  )) return false;

  const jitter = value.jitterConfig;
  if (!isRecord(jitter) || typeof jitter.enabled !== "boolean" ||
      !Number.isInteger(jitter.sampleCount) || (jitter.sampleCount as number) < 0 ||
      !isFiniteNumber(jitter.mutationScale) || jitter.mutationScale < 0 ||
      !Number.isInteger(jitter.seed) ||
      !isFiniteNumber(jitter.minimumPassRate) || jitter.minimumPassRate < 0 || jitter.minimumPassRate > 1 ||
      !isFiniteNumber(jitter.maximumScoreDropRatio) || jitter.maximumScoreDropRatio < 0 ||
      !Array.isArray(jitter.parameterRanges) || !jitter.parameterRanges.every((range) =>
        isRecord(range) && typeof range.key === "string" && range.key.trim().length > 0 &&
        (range.min === null || typeof range.min === "number" || typeof range.min === "boolean") &&
        (range.max === null || typeof range.max === "number" || typeof range.max === "boolean"),
      )) return false;

  if (value.rankingObjective !== undefined && !isStrategySearchRankingObjective(value.rankingObjective)) return false;
  if (value.eventSequenceCostModel !== undefined &&
      value.eventSequenceCostModel !== EVENT_SEQUENCE_COST_MODEL_EXECUTION_PRICE_V1 &&
      value.eventSequenceCostModel !== "event_sequence_ledger_v0") return false;
  if (value.heldOutValidationReservation !== undefined &&
      !isHoldoutReservation(value.heldOutValidationReservation)) return false;
  return true;
}

/** Data reference — never raw candle arrays in API payloads. */
export interface StrategySearchDataReference {
  /** Inclusive available data range used by window planner (ms open times). */
  availableFrom: number;
  availableTo: number;
  /**
   * How candles are resolved at start time.
   * - binance_historical: fetch via historicalCandleLoader
   * - preloaded: tests / injected deps only (not accepted from public API create)
   */
  source: "binance_historical" | "preloaded";
}

export interface StrategySearchHoldoutWindow {
  id: string;
  label: string;
  fromOpenTime: number;
  toOpenTime: number;
  requiredForPass: false;
}

/** Separate, non-search window(s) reserved before a job begins. */
export interface StrategySearchHoldoutReservation {
  schemaVersion: 1;
  reservationId: string;
  sourceJobId: string;
  createdAt: string;
  status: "reserved";
  symbols: string[];
  timeframe: string;
  dataVersion: string;
  /** First window retained for readers of the original single-window contract. */
  window: StrategySearchHoldoutWindow;
  /** Ordered, disjoint windows. Absent on historical single-window profiles. */
  windows?: StrategySearchHoldoutWindow[];
  candidateFrozenAt: null;
}

export interface StrategySearchExecutionProfile {
  version: typeof STRATEGY_SEARCH_EXECUTION_PROFILE_VERSION;
  balance: number;
  baseCostConfig: StrategySearchBacktestCostConfig;
  passPolicy: StrategySearchPassPolicy;
  scoreWeights: StrategySearchScoreWeights;
  /** Absent on historical jobs: retain the balanced composite ranking. */
  rankingObjective?: StrategySearchRankingObjective;
  costStressScenarios: StrategySearchCostStressScenario[];
  jitterConfig: StrategySearchJitterConfig;
  dataRef: StrategySearchDataReference;
  /**
   * Durable Pattern Event-Sequence cost model for this job.
   * Absent on historical profiles → resolve as event_sequence_ledger_v0.
   */
  eventSequenceCostModel?: EventSequenceCostModel;
  /** Optional prospective validation window, never consumed by search ranking. */
  heldOutValidationReservation?: StrategySearchHoldoutReservation;
}

function defaultRoot(): string {
  return strategySearchRoot();
}

function resolveRoot(options?: StrategySearchStoreOptions): string {
  return path.resolve(options?.rootDir ?? defaultRoot());
}

function profilePath(root: string, jobId: string): string {
  assertStrategySearchJobId(jobId);
  return path.join(root, "jobs", `${jobId}.execution.json`);
}

function writeJsonAtomic(targetPath: string, value: unknown): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${targetPath}.tmp`;
  const payload = JSON.stringify(value, null, 2);
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeFileSync(fd, payload, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, targetPath);
}

export function saveJobExecutionProfile(
  jobId: string,
  profile: StrategySearchExecutionProfile,
  options?: StrategySearchStoreOptions,
): StrategySearchExecutionProfile {
  if (
    profile.rankingObjective !== undefined &&
    !isStrategySearchRankingObjective(profile.rankingObjective)
  ) {
    throw new StrategySearchPersistenceError(
      "CORRUPTED",
      "strategy-search execution profile has an invalid ranking objective",
    );
  }
  if (!isStrategySearchExecutionProfile(profile)) {
    throw new StrategySearchPersistenceError(
      "CORRUPTED",
      "strategy-search execution profile has an invalid persisted shape",
    );
  }
  const root = resolveRoot(options);
  const stored: StrategySearchExecutionProfile = {
    version: STRATEGY_SEARCH_EXECUTION_PROFILE_VERSION,
    balance: profile.balance,
    baseCostConfig: { ...profile.baseCostConfig },
    passPolicy: {
      thresholds: { ...profile.passPolicy.thresholds },
    },
    scoreWeights: { ...profile.scoreWeights },
    ...(profile.rankingObjective && profile.rankingObjective !== "balanced_composite"
      ? { rankingObjective: profile.rankingObjective }
      : {}),
    costStressScenarios: profile.costStressScenarios.map((s) => ({ ...s })),
    jitterConfig: {
      ...profile.jitterConfig,
      parameterRanges: profile.jitterConfig.parameterRanges.map((r) => ({
        ...r,
      })),
    },
    dataRef: { ...profile.dataRef },
    ...(profile.eventSequenceCostModel
      ? {
          eventSequenceCostModel: resolveEventSequenceCostModel(
            profile.eventSequenceCostModel,
          ),
        }
      : {}),
    ...(profile.heldOutValidationReservation
      ? {
          heldOutValidationReservation: {
            ...profile.heldOutValidationReservation,
            symbols: [...profile.heldOutValidationReservation.symbols],
            window: { ...profile.heldOutValidationReservation.window },
            ...(profile.heldOutValidationReservation.windows
              ? { windows: profile.heldOutValidationReservation.windows.map((window) => ({ ...window })) }
              : {}),
          },
        }
      : {}),
  };
  writeJsonAtomic(profilePath(root, jobId), stored);
  return stored;
}

export function getJobExecutionProfile(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchExecutionProfile | null {
  const root = resolveRoot(options);
  const fp = profilePath(root, jobId);
  if (!fs.existsSync(fp)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(fp, "utf8")) as
      | StrategySearchExecutionProfile
      | null;
    if (
      parsed &&
      parsed.rankingObjective !== undefined &&
      !isStrategySearchRankingObjective(parsed.rankingObjective)
    ) {
      throw new StrategySearchPersistenceError(
        "CORRUPTED",
        `strategy-search execution profile has an invalid ranking objective: ${jobId}`,
        fp,
      );
    }
    if (!isStrategySearchExecutionProfile(parsed)) {
      throw new StrategySearchPersistenceError(
        "CORRUPTED",
        `strategy-search execution profile corrupt or unsupported shape/version: ${jobId}`,
        fp,
      );
    }
    return parsed;
  } catch (err) {
    if (err instanceof StrategySearchPersistenceError) throw err;
    throw new StrategySearchPersistenceError(
      "CORRUPTED",
      `strategy-search execution profile unreadable: ${jobId}`,
      fp,
    );
  }
}

export function resolveProfileEventSequenceCostModel(
  profile: StrategySearchExecutionProfile | null | undefined,
): EventSequenceCostModel {
  return resolveEventSequenceCostModel(profile?.eventSequenceCostModel);
}
