import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSearchJob, markSearchJobRunning } from "../src/lib/rextora/strategySearch/jobStore";
import { createStrategySearchJobApi } from "../src/lib/rextora/strategySearch/jobApiService";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../components/rextora/strategySearch/formDefaults";
import {
  createWalkForwardProtocol,
  type WalkForwardProtocolInput,
} from "../src/lib/rextora/strategySearch/walkForwardProtocol";
import {
  getWalkForwardProtocol,
  saveWalkForwardProtocol,
} from "../src/lib/rextora/strategySearch/walkForwardProtocolStore";
import type { StrategySearchConfig } from "../src/lib/rextora/strategySearch/types";

const roots: string[] = [];
const OWNER = "walk-forward-store-owner-fixture";

function tempRoot(): string {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-walk-forward-store-"));
  roots.push(rootDir);
  return rootDir;
}

function config(): StrategySearchConfig {
  return {
    searchVersion: "1",
    strategyTemplateId: "walk_forward_store_fixture",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    dataVersion: "fixture-v1",
    seed: 1,
    generatorType: "random",
    maxIterations: 10,
    parameterRanges: [],
    evaluationWindows: [{
      id: "fold-train-1",
      label: "fold 1 training",
      fromOpenTime: Date.UTC(2026, 0, 1),
      toOpenTime: Date.UTC(2026, 0, 7, 23, 45),
      requiredForPass: true,
    }],
    passCriteria: {
      minTradeCount: 1,
      maxMdd: -1,
      minTotalReturn: -1,
      requireAllWindowsPass: true,
    },
    costStress: { enabled: false, multipliers: [] },
    jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
  };
}

function createSourceJob(rootDir: string) {
  const body = operatorFormToCreateBody(createDefaultOperatorFormState());
  body.symbols = ["BTCUSDT"];
  body.timeframe = "15m";
  body.maxIterations = 10;
  body.passPolicy = {
    ...body.passPolicy,
    thresholds: { ...body.passPolicy.thresholds, minTradeCount: 10 },
  };
  body.evaluationWindows = [{
    id: "fold-1-training",
    label: "fold 1 training",
    fromOpenTime: Date.UTC(2026, 0, 1),
    toOpenTime: Date.UTC(2026, 0, 8) - 1,
    requiredForPass: true,
  }];
  body.dataRef = {
    source: "binance_historical",
    availableFrom: Date.UTC(2026, 0, 1),
    availableTo: Date.UTC(2026, 0, 16, 23, 45),
  };
  body.heldOutValidationWindow = {
    fromOpenTime: Date.UTC(2026, 0, 8),
    toOpenTime: Date.UTC(2026, 0, 9, 23, 45),
  };
  body.operatorPlan = {
    ...body.operatorPlan!,
    candidateBudget: 10,
    maxExperiments: 10,
    stageBatchSize: 10,
    maxRuntimeMs: 300_000,
  };
  return createStrategySearchJobApi(body, { rootDir, ownerUserId: OWNER });
}

function protocolInput(sourceJobId: string, ownerUserId = OWNER): WalkForwardProtocolInput {
  const at = (day: number, bar = 0) => Date.UTC(2026, 0, day, 0, 0) + bar * 15 * 60 * 1_000;
  return {
    ownerUserId,
    sourceJobId,
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    rankingCompatibilityGroup: "safe_execution_price_v1",
    createdAt: new Date().toISOString(),
    dataAvailable: { fromOpenTime: at(1), toOpenTime: at(16, 95) },
    folds: [
      {
        id: "fold-1",
        training: { fromOpenTime: at(1), toOpenTime: at(7, 95) },
        test: { fromOpenTime: at(8), toOpenTime: at(9, 95) },
      },
      {
        id: "fold-2",
        training: { fromOpenTime: at(1), toOpenTime: at(9, 95) },
        test: { fromOpenTime: at(10), toOpenTime: at(11, 95) },
      },
    ],
    acceptance: { minimumTradesPerSymbolPerFold: 10, maximumDrawdown: -0.1 },
    executionBudget: { maxExperimentsPerFold: 10, maxRuntimeMsPerFold: 300_000 },
  };
}

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("walk-forward protocol persistence boundary", () => {
  it("persists an immutable owner-scoped schedule before the source job starts", () => {
    const rootDir = tempRoot();
    const job = createSourceJob(rootDir);
    const protocol = createWalkForwardProtocol(protocolInput(job.id));

    expect(saveWalkForwardProtocol(protocol, { rootDir })).toEqual(protocol);
    expect(getWalkForwardProtocol(job.id, OWNER, { rootDir })).toEqual(protocol);
    expect(getWalkForwardProtocol(job.id, "different-owner", { rootDir })).toBeNull();

    const persisted = path.join(rootDir, "jobs", `${job.id}.walk-forward.json`);
    expect(JSON.parse(fs.readFileSync(persisted, "utf8"))).toEqual(protocol);
  });

  it("allows exact idempotent replay after start but rejects changed protocols", () => {
    const rootDir = tempRoot();
    const job = createSourceJob(rootDir);
    const protocol = createWalkForwardProtocol(protocolInput(job.id));
    saveWalkForwardProtocol(protocol, { rootDir });
    markSearchJobRunning(job.id, { rootDir });
    expect(saveWalkForwardProtocol(protocol, { rootDir })).toEqual(protocol);

    const changedInput = protocolInput(job.id);
    changedInput.acceptance.maximumDrawdown = -0.2;
    const changed = createWalkForwardProtocol(changedInput);
    expect(() => saveWalkForwardProtocol(changed, { rootDir })).toThrow(
      expect.objectContaining({ code: "PROTOCOL_CONFLICT" }),
    );
  });

  it("rejects a new reservation after the source search has started", () => {
    const rootDir = tempRoot();
    const job = createSourceJob(rootDir);
    markSearchJobRunning(job.id, { rootDir });
    const protocol = createWalkForwardProtocol(protocolInput(job.id));
    expect(() => saveWalkForwardProtocol(protocol, { rootDir })).toThrow(
      expect.objectContaining({ code: "INVALID_STATE" }),
    );
  });

  it("rejects a schedule whose symbols, timeframe, or first training window differ from the source job", () => {
    const rootDir = tempRoot();
    const job = createSourceJob(rootDir);

    const wrongSymbols = protocolInput(job.id);
    wrongSymbols.symbols = ["ETHUSDT"];
    expect(() => saveWalkForwardProtocol(createWalkForwardProtocol(wrongSymbols), { rootDir }))
      .toThrow(expect.objectContaining({ code: "INVALID_STATE" }));

    const hourlyConfig = { ...config(), timeframe: "1h" };
    const hourlyJob = createSearchJob(hourlyConfig, { rootDir, ownerUserId: OWNER });
    const wrongTimeframe = protocolInput(hourlyJob.id);
    expect(() => saveWalkForwardProtocol(createWalkForwardProtocol(wrongTimeframe), { rootDir }))
      .toThrow(expect.objectContaining({ code: "INVALID_STATE" }));

    const wrongWindow = protocolInput(job.id);
    wrongWindow.folds[0]!.training.toOpenTime -= 15 * 60 * 1_000;
    expect(() => saveWalkForwardProtocol(createWalkForwardProtocol(wrongWindow), { rootDir }))
      .toThrow(expect.objectContaining({ code: "INVALID_STATE" }));

    const exceedsSourceBudget = protocolInput(job.id);
    exceedsSourceBudget.executionBudget.maxExperimentsPerFold = 11;
    expect(() => saveWalkForwardProtocol(createWalkForwardProtocol(exceedsSourceBudget), { rootDir }))
      .toThrow(expect.objectContaining({ code: "INVALID_STATE" }));
  });

  it("enforces source-job ownership and rejects tampered persisted bytes", () => {
    const rootDir = tempRoot();
    const job = createSourceJob(rootDir);
    const wrongOwner = createWalkForwardProtocol(protocolInput(job.id, "other-owner"));
    expect(() => saveWalkForwardProtocol(wrongOwner, { rootDir })).toThrow(
      expect.objectContaining({ code: "OWNER_MISMATCH" }),
    );

    const valid = createWalkForwardProtocol(protocolInput(job.id));
    saveWalkForwardProtocol(valid, { rootDir });
    const target = path.join(rootDir, "jobs", `${job.id}.walk-forward.json`);
    const tampered = JSON.parse(fs.readFileSync(target, "utf8")) as Record<string, unknown>;
    tampered.recommendationEligible = true;
    fs.writeFileSync(target, JSON.stringify(tampered), "utf8");
    expect(() => getWalkForwardProtocol(job.id, OWNER, { rootDir })).toThrow(
      expect.objectContaining({ code: "PROTOCOL_CORRUPTED" }),
    );
  });

  it("returns no protocol for an absent source job", () => {
    expect(
      getWalkForwardProtocol(
        "search_11111111-1111-4111-8111-111111111111",
        OWNER,
        { rootDir: tempRoot() },
      ),
    ).toBeNull();
  });
});
