import { describe, expect, it } from "vitest";
import {
  createWalkForwardProtocol,
  WalkForwardProtocolError,
  type WalkForwardProtocolInput,
} from "../src/lib/rextora/strategySearch/walkForwardProtocol";

const DAY_15M = 96;
const BAR_15M_MS = 15 * 60 * 1_000;
const at = (day: number, bar = 0) => Date.UTC(2026, 0, day, 0, 0) + bar * BAR_15M_MS;

function fixture(): WalkForwardProtocolInput {
  return {
    ownerUserId: "owner-fixture-only",
    sourceJobId: "search_11111111-1111-4111-8111-111111111111",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    rankingCompatibilityGroup: "safe_execution_price_v1",
    dataAvailable: { fromOpenTime: at(1), toOpenTime: at(16, DAY_15M - 1) },
    createdAt: "2026-01-01T00:00:00.000Z",
    acceptance: {
      minimumTradesPerSymbolPerFold: 20,
      maximumDrawdown: -0.12,
    },
    executionBudget: { maxExperimentsPerFold: 25, maxRuntimeMsPerFold: 600_000 },
    folds: [
      {
        id: "fold-1",
        training: { fromOpenTime: at(1), toOpenTime: at(7, DAY_15M - 1) },
        test: { fromOpenTime: at(8), toOpenTime: at(9, DAY_15M - 1) },
      },
      {
        id: "fold-2",
        training: { fromOpenTime: at(1), toOpenTime: at(9, DAY_15M - 1) },
        test: { fromOpenTime: at(10), toOpenTime: at(11, DAY_15M - 1) },
      },
      {
        id: "fold-3",
        training: { fromOpenTime: at(1), toOpenTime: at(11, DAY_15M - 1) },
        test: { fromOpenTime: at(12), toOpenTime: at(13, DAY_15M - 1) },
      },
    ],
  };
}

function expectProtocolError(input: WalkForwardProtocolInput, code: string) {
  try {
    createWalkForwardProtocol(input);
    throw new Error("EXPECTED_WALK_FORWARD_PROTOCOL_REJECTION");
  } catch (error) {
    expect(error).toBeInstanceOf(WalkForwardProtocolError);
    expect((error as WalkForwardProtocolError).code).toBe(code);
  }
}

describe("expanding walk-forward protocol contract", () => {
  it("records multiple expanding training folds and later disjoint test folds", () => {
    const protocol = createWalkForwardProtocol(fixture());
    expect(protocol).toMatchObject({
      schemaVersion: 1,
      ownerUserId: "owner-fixture-only",
      sourceJobId: "search_11111111-1111-4111-8111-111111111111",
      timeframe: "15m",
      rankingCompatibilityGroup: "safe_execution_price_v1",
      recommendationEligible: false,
      acceptance: {
        minimumTradesPerSymbolPerFold: 20,
        maximumDrawdown: -0.12,
        foldPolicy: "every_fold_and_symbol_must_pass",
      },
      executionBudget: {
        maxExperimentsPerFold: 25,
        maxTotalExperiments: 75,
        maxRuntimeMsPerFold: 600_000,
        maxConcurrency: 1,
        maxRetries: 0,
      },
      folds: [
        { id: "fold-1", trainingCandleCountPerSymbol: 672, testCandleCountPerSymbol: 192 },
        { id: "fold-2", trainingCandleCountPerSymbol: 864, testCandleCountPerSymbol: 192 },
        { id: "fold-3", trainingCandleCountPerSymbol: 1_056, testCandleCountPerSymbol: 192 },
      ],
    });
    expect(protocol.protocolId).toMatch(/^walk_forward_[a-f0-9]{20}$/);
    expect(protocol.totalScheduledCandles).toBe(3_168);
  });

  it("creates a deterministic identity that covers schedule and acceptance rules", () => {
    const first = createWalkForwardProtocol(fixture());
    const same = createWalkForwardProtocol(fixture());
    const changed = fixture();
    changed.acceptance.maximumDrawdown = -0.08;
    expect(first.protocolId).toBe(same.protocolId);
    expect(createWalkForwardProtocol(changed).protocolId).not.toBe(first.protocolId);
    const changedGroup = fixture();
    changedGroup.rankingCompatibilityGroup = "event_sequence_execution_price_v1";
    expect(createWalkForwardProtocol(changedGroup).protocolId).not.toBe(first.protocolId);
  });

  it("rejects unknown ranking-compatibility groups", () => {
    const input = fixture();
    input.rankingCompatibilityGroup = "unknown_legacy" as never;
    expectProtocolError(input, "RANKING_GROUP_INVALID");
  });

  it("requires at least two folds", () => {
    const input = fixture();
    input.folds = input.folds.slice(0, 1);
    expectProtocolError(input, "FOLD_COUNT_OUT_OF_RANGE");
  });

  it("rejects a fold whose training range reaches its own test range", () => {
    const input = fixture();
    input.folds[0]!.training.toOpenTime = input.folds[0]!.test.fromOpenTime;
    expectProtocolError(input, "TRAINING_OVERLAPS_ITS_TEST_FOLD");
  });

  it("rejects unordered or overlapping test periods", () => {
    const input = fixture();
    input.folds[1]!.training.toOpenTime = at(8, DAY_15M - 1);
    input.folds[1]!.test.fromOpenTime = at(9);
    expectProtocolError(input, "TEST_FOLDS_NOT_ORDERED_OR_OVERLAPPING");
  });

  it("requires expanding training ranges to start at the same point and advance", () => {
    const shifted = fixture();
    shifted.folds[1]!.training.fromOpenTime += BAR_15M_MS;
    expectProtocolError(shifted, "TRAINING_WINDOW_NOT_EXPANDING");

    const notExpanded = fixture();
    notExpanded.folds[1]!.training.toOpenTime = notExpanded.folds[0]!.training.toOpenTime;
    expectProtocolError(notExpanded, "TRAINING_WINDOW_NOT_EXPANDING");
  });

  it("requires the previous test period to be available to the next training fold", () => {
    const input = fixture();
    input.folds[1]!.training.toOpenTime = at(8, DAY_15M - 1);
    expectProtocolError(input, "PRIOR_TEST_NOT_AVAILABLE_TO_NEXT_TRAIN");
  });

  it("rejects malformed timeframe alignment and ranges outside declared data", () => {
    const offGrid = fixture();
    offGrid.folds[0]!.test.fromOpenTime += 1;
    expectProtocolError(offGrid, "TEST_RANGE_INVALID");

    const outside = fixture();
    outside.folds[2]!.test.toOpenTime = at(17);
    expectProtocolError(outside, "FOLD_OUTSIDE_AVAILABLE_DATA");
  });

  it("allows non-candle-aligned data coverage boundaries while keeping fold candles aligned", () => {
    const input = fixture();
    input.dataAvailable.toOpenTime += 999;
    const protocol = createWalkForwardProtocol(input);
    expect(protocol.dataAvailable.toOpenTime).toBe(input.dataAvailable.toOpenTime);

    const invalidFold = fixture();
    invalidFold.folds[0]!.training.toOpenTime += 999;
    expectProtocolError(invalidFold, "TRAINING_RANGE_INVALID");
  });

  it("bounds total repeated training plus test candles across symbols", () => {
    const input = fixture();
    input.symbols = ["BTCUSDT", "ETHUSDT"];
    input.maxTotalCandles = 6_000;
    expectProtocolError(input, "CANDLE_BUDGET_EXCEEDED");
  });

  it("requires explicit bounded experiment and runtime budgets", () => {
    const noExperiments = fixture();
    noExperiments.executionBudget.maxExperimentsPerFold = 0;
    expectProtocolError(noExperiments, "EXECUTION_BUDGET_INVALID");

    const noRuntime = fixture();
    noRuntime.executionBudget.maxRuntimeMsPerFold = 6 * 60 * 60 * 1_000 + 1;
    expectProtocolError(noRuntime, "EXECUTION_BUDGET_INVALID");

    const aggregateExceeded = fixture();
    aggregateExceeded.executionBudget.maxExperimentsPerFold = 20_000;
    expectProtocolError(aggregateExceeded, "EXECUTION_BUDGET_EXCEEDED");
  });

  it("requires fixed positive trade and non-positive drawdown acceptance criteria", () => {
    const noTrades = fixture();
    noTrades.acceptance.minimumTradesPerSymbolPerFold = 0;
    expectProtocolError(noTrades, "ACCEPTANCE_CRITERIA_INVALID");

    const positiveDrawdown = fixture();
    positiveDrawdown.acceptance.maximumDrawdown = 0.1;
    expectProtocolError(positiveDrawdown, "ACCEPTANCE_CRITERIA_INVALID");
  });

  it("rejects duplicate fold identities", () => {
    const input = fixture();
    input.folds[1]!.id = input.folds[0]!.id;
    expectProtocolError(input, "FOLD_ID_INVALID_OR_DUPLICATE");
  });
});
