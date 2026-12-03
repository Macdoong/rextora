import crypto from "node:crypto";
import { expectedBarCount, resolveTimeframe } from "../data/timeframes";
import { isValidStrategySearchJobId } from "./searchId";

export interface WalkForwardRange {
  fromOpenTime: number;
  toOpenTime: number;
}

export interface WalkForwardFoldInput {
  id: string;
  training: WalkForwardRange;
  test: WalkForwardRange;
}

export interface WalkForwardProtocolInput {
  ownerUserId: string;
  sourceJobId: string;
  symbols: string[];
  timeframe: string;
  rankingCompatibilityGroup:
    | "safe_execution_price_v1"
    | "event_sequence_execution_price_v1"
    | "event_sequence_ledger_v0";
  dataAvailable: WalkForwardRange;
  folds: WalkForwardFoldInput[];
  createdAt: string;
  acceptance: {
    minimumTradesPerSymbolPerFold: number;
    maximumDrawdown: number;
  };
  executionBudget: {
    maxExperimentsPerFold: number;
    maxRuntimeMsPerFold: number;
  };
  maxTotalCandles?: number;
}

export interface WalkForwardProtocol {
  schemaVersion: 1;
  protocolId: string;
  ownerUserId: string;
  sourceJobId: string;
  symbols: string[];
  timeframe: string;
  rankingCompatibilityGroup: WalkForwardProtocolInput["rankingCompatibilityGroup"];
  dataAvailable: WalkForwardRange;
  createdAt: string;
  folds: Array<{
    id: string;
    training: WalkForwardRange;
    test: WalkForwardRange;
    trainingCandleCountPerSymbol: number;
    testCandleCountPerSymbol: number;
  }>;
  acceptance: {
    minimumTradesPerSymbolPerFold: number;
    maximumDrawdown: number;
    foldPolicy: "every_fold_and_symbol_must_pass";
  };
  executionBudget: {
    maxExperimentsPerFold: number;
    maxTotalExperiments: number;
    maxRuntimeMsPerFold: number;
    maxConcurrency: 1;
    maxRetries: 0;
  };
  totalScheduledCandles: number;
  recommendationEligible: false;
}

export class WalkForwardProtocolError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "WalkForwardProtocolError";
  }
}

function assertRange(
  range: WalkForwardRange,
  intervalMs: number,
  codePrefix: string,
): number {
  if (
    !range ||
    !Number.isSafeInteger(range.fromOpenTime) ||
    !Number.isSafeInteger(range.toOpenTime) ||
    range.fromOpenTime > range.toOpenTime ||
    range.fromOpenTime % intervalMs !== 0 ||
    range.toOpenTime % intervalMs !== 0
  ) {
    throw new WalkForwardProtocolError(`${codePrefix}_RANGE_INVALID`);
  }
  return expectedBarCount(range.fromOpenTime, range.toOpenTime, intervalMs);
}

function stableJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
  }
  throw new WalkForwardProtocolError("PROTOCOL_NOT_CANONICAL_JSON");
}

/**
 * Validate and freeze an expanding-window walk-forward schedule before any
 * fold search begins. This describes the protocol only; it does not claim that
 * search, data capture, or fold evaluation has run.
 */
export function createWalkForwardProtocol(
  input: WalkForwardProtocolInput,
): WalkForwardProtocol {
  if (!input.ownerUserId.trim() || !isValidStrategySearchJobId(input.sourceJobId)) {
    throw new WalkForwardProtocolError("OWNER_OR_SOURCE_JOB_MISSING");
  }
  if (![
    "safe_execution_price_v1",
    "event_sequence_execution_price_v1",
    "event_sequence_ledger_v0",
  ].includes(input.rankingCompatibilityGroup)) {
    throw new WalkForwardProtocolError("RANKING_GROUP_INVALID");
  }
  if (
    !Array.isArray(input.symbols) ||
    input.symbols.length === 0 ||
    input.symbols.some((symbol) => typeof symbol !== "string" || !symbol.trim()) ||
    new Set(input.symbols).size !== input.symbols.length
  ) {
    throw new WalkForwardProtocolError("SYMBOLS_INVALID");
  }
  if (!Array.isArray(input.folds) || input.folds.length < 2 || input.folds.length > 8) {
    throw new WalkForwardProtocolError("FOLD_COUNT_OUT_OF_RANGE");
  }
  const createdAtMs = Date.parse(input.createdAt);
  if (!Number.isFinite(createdAtMs)) {
    throw new WalkForwardProtocolError("CREATED_AT_INVALID");
  }
  if (
    !Number.isSafeInteger(input.acceptance.minimumTradesPerSymbolPerFold) ||
    input.acceptance.minimumTradesPerSymbolPerFold <= 0 ||
    !Number.isFinite(input.acceptance.maximumDrawdown) ||
    input.acceptance.maximumDrawdown < -1 ||
    input.acceptance.maximumDrawdown > 0
  ) {
    throw new WalkForwardProtocolError("ACCEPTANCE_CRITERIA_INVALID");
  }
  if (
    !Number.isSafeInteger(input.executionBudget.maxExperimentsPerFold) ||
    input.executionBudget.maxExperimentsPerFold <= 0 ||
    input.executionBudget.maxExperimentsPerFold > 50_000 ||
    !Number.isSafeInteger(input.executionBudget.maxRuntimeMsPerFold) ||
    input.executionBudget.maxRuntimeMsPerFold <= 0 ||
    input.executionBudget.maxRuntimeMsPerFold > 6 * 60 * 60 * 1_000
  ) {
    throw new WalkForwardProtocolError("EXECUTION_BUDGET_INVALID");
  }

  let intervalMs: number;
  try {
    intervalMs = resolveTimeframe(input.timeframe).intervalMs;
  } catch {
    throw new WalkForwardProtocolError("TIMEFRAME_UNSUPPORTED");
  }
  if (
    !input.dataAvailable ||
    !Number.isSafeInteger(input.dataAvailable.fromOpenTime) ||
    !Number.isSafeInteger(input.dataAvailable.toOpenTime) ||
    input.dataAvailable.fromOpenTime > input.dataAvailable.toOpenTime
  ) {
    throw new WalkForwardProtocolError("DATA_AVAILABLE_RANGE_INVALID");
  }
  const ids = new Set<string>();
  const folds: WalkForwardProtocol["folds"] = [];
  let scheduledPerSymbol = 0;
  let previousTestEnd = Number.NEGATIVE_INFINITY;
  let previousTrainingEnd = Number.NEGATIVE_INFINITY;
  let anchoredTrainingStart: number | null = null;

  for (const fold of input.folds) {
    if (typeof fold.id !== "string" || !fold.id.trim() || ids.has(fold.id)) {
      throw new WalkForwardProtocolError("FOLD_ID_INVALID_OR_DUPLICATE");
    }
    ids.add(fold.id);
    const trainingCandleCountPerSymbol = assertRange(fold.training, intervalMs, "TRAINING");
    const testCandleCountPerSymbol = assertRange(fold.test, intervalMs, "TEST");
    if (
      fold.training.fromOpenTime < input.dataAvailable.fromOpenTime ||
      fold.test.toOpenTime > input.dataAvailable.toOpenTime
    ) {
      throw new WalkForwardProtocolError("FOLD_OUTSIDE_AVAILABLE_DATA");
    }
    if (fold.training.toOpenTime >= fold.test.fromOpenTime) {
      throw new WalkForwardProtocolError("TRAINING_OVERLAPS_ITS_TEST_FOLD");
    }
    if (fold.test.fromOpenTime <= previousTestEnd) {
      throw new WalkForwardProtocolError("TEST_FOLDS_NOT_ORDERED_OR_OVERLAPPING");
    }
    if (anchoredTrainingStart == null) anchoredTrainingStart = fold.training.fromOpenTime;
    if (fold.training.fromOpenTime !== anchoredTrainingStart) {
      throw new WalkForwardProtocolError("TRAINING_WINDOW_NOT_EXPANDING");
    }
    if (fold.training.toOpenTime <= previousTrainingEnd) {
      throw new WalkForwardProtocolError("TRAINING_WINDOW_NOT_EXPANDING");
    }
    if (previousTestEnd !== Number.NEGATIVE_INFINITY && fold.training.toOpenTime < previousTestEnd) {
      throw new WalkForwardProtocolError("PRIOR_TEST_NOT_AVAILABLE_TO_NEXT_TRAIN");
    }
    previousTrainingEnd = fold.training.toOpenTime;
    previousTestEnd = fold.test.toOpenTime;
    scheduledPerSymbol += trainingCandleCountPerSymbol + testCandleCountPerSymbol;
    folds.push({
      id: fold.id,
      training: { ...fold.training },
      test: { ...fold.test },
      trainingCandleCountPerSymbol,
      testCandleCountPerSymbol,
    });
  }

  const maxTotalCandles = input.maxTotalCandles ?? 100_000;
  const totalScheduledCandles = scheduledPerSymbol * input.symbols.length;
  const maxTotalExperiments = input.executionBudget.maxExperimentsPerFold * folds.length;
  if (
    !Number.isSafeInteger(maxTotalCandles) ||
    maxTotalCandles <= 0 ||
    totalScheduledCandles > maxTotalCandles
  ) {
    throw new WalkForwardProtocolError("CANDLE_BUDGET_EXCEEDED");
  }
  if (maxTotalExperiments > 50_000) {
    throw new WalkForwardProtocolError("EXECUTION_BUDGET_EXCEEDED");
  }
  const protocolIdentity = {
    schemaVersion: 1 as const,
    ownerUserId: input.ownerUserId,
    sourceJobId: input.sourceJobId,
    symbols: [...input.symbols],
    timeframe: input.timeframe,
    rankingCompatibilityGroup: input.rankingCompatibilityGroup,
    dataAvailable: { ...input.dataAvailable },
    createdAt: new Date(createdAtMs).toISOString(),
    folds,
    acceptance: {
      minimumTradesPerSymbolPerFold: input.acceptance.minimumTradesPerSymbolPerFold,
      maximumDrawdown: input.acceptance.maximumDrawdown,
      foldPolicy: "every_fold_and_symbol_must_pass" as const,
    },
    executionBudget: {
      maxExperimentsPerFold: input.executionBudget.maxExperimentsPerFold,
      maxTotalExperiments,
      maxRuntimeMsPerFold: input.executionBudget.maxRuntimeMsPerFold,
      maxConcurrency: 1 as const,
      maxRetries: 0 as const,
    },
    totalScheduledCandles,
  };
  const protocolId = `walk_forward_${crypto.createHash("sha256").update(stableJson(protocolIdentity)).digest("hex").slice(0, 20)}`;
  return {
    ...protocolIdentity,
    protocolId,
    recommendationEligible: false,
  };
}

export function isWalkForwardProtocolIntegrityValid(
  protocol: WalkForwardProtocol,
): boolean {
  if (!protocol || protocol.recommendationEligible !== false) return false;
  const identity = Object.fromEntries(
    Object.entries(protocol).filter(
      ([key]) => key !== "protocolId" && key !== "recommendationEligible",
    ),
  );
  const expected = `walk_forward_${crypto.createHash("sha256").update(stableJson(identity)).digest("hex").slice(0, 20)}`;
  return protocol.protocolId === expected;
}
