import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../components/rextora/strategySearch/formDefaults";
import { createStrategySearchJobApi } from "../src/lib/rextora/strategySearch";
import {
  startWalkForwardResearchInBackground,
  waitForWalkForwardResearch,
} from "../src/lib/rextora/strategySearch/walkForwardRunner";
import {
  createWalkForwardProtocol,
  type WalkForwardProtocolInput,
} from "../src/lib/rextora/strategySearch/walkForwardProtocol";
import { saveWalkForwardProtocol } from "../src/lib/rextora/strategySearch/walkForwardProtocolStore";
import { getWalkForwardRunState } from "../src/lib/rextora/strategySearch/walkForwardRunStore";
import { resetSearchJobExecutionRegistryForTests } from "../src/lib/rextora/strategySearch/jobExecutionRegistry";

const roots: string[] = [];
const ownerUserId = "walk-forward-store-isolation-owner";

function createFixture(rootDir: string) {
  const createBody = operatorFormToCreateBody(createDefaultOperatorFormState());
  createBody.symbols = ["BTCUSDT"];
  createBody.timeframe = "15m";
  createBody.evaluationWindows = [{
    id: "fold-1-training",
    label: "첫 번째 학습 구간",
    fromOpenTime: Date.UTC(2026, 0, 1),
    toOpenTime: Date.UTC(2026, 0, 7, 23, 45),
    requiredForPass: true,
  }];
  createBody.dataRef = {
    source: "binance_historical",
    availableFrom: Date.UTC(2026, 0, 1),
    availableTo: Date.UTC(2026, 0, 16, 23, 45),
  };
  createBody.heldOutValidationWindow = {
    fromOpenTime: Date.UTC(2026, 0, 8),
    toOpenTime: Date.UTC(2026, 0, 9, 23, 45),
  };
  createBody.operatorPlan = {
    ...createBody.operatorPlan!,
    candidateBudget: 1,
    maxExperiments: 1,
    stageBatchSize: 1,
    maxRuntimeMs: 60_000,
  };

  const sourceJob = createStrategySearchJobApi(createBody, { rootDir, ownerUserId });
  const day = (value: number) => Date.UTC(2026, 0, value);
  const intervalMs = 15 * 60_000;
  const protocolInput: WalkForwardProtocolInput = {
    ownerUserId,
    sourceJobId: sourceJob.id,
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    rankingCompatibilityGroup: "safe_execution_price_v1",
    createdAt: new Date().toISOString(),
    dataAvailable: { fromOpenTime: day(1), toOpenTime: day(16) + 95 * intervalMs },
    folds: [
      {
        id: "fold-1",
        training: { fromOpenTime: day(1), toOpenTime: day(7) + 95 * intervalMs },
        test: { fromOpenTime: day(8), toOpenTime: day(9) + 95 * intervalMs },
      },
      {
        id: "fold-2",
        training: { fromOpenTime: day(1), toOpenTime: day(9) + 95 * intervalMs },
        test: { fromOpenTime: day(10), toOpenTime: day(11) + 95 * intervalMs },
      },
    ],
    acceptance: { minimumTradesPerSymbolPerFold: 10, maximumDrawdown: -0.1 },
    executionBudget: { maxExperimentsPerFold: 1, maxRuntimeMsPerFold: 60_000 },
  };
  saveWalkForwardProtocol(createWalkForwardProtocol(protocolInput), { rootDir });
  return sourceJob.id;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function waitUntil(check: () => boolean) {
  const deadline = Date.now() + 2_000;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for isolated runner callback");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

afterEach(() => {
  resetSearchJobExecutionRegistryForTests();
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("Walk-Forward runner store isolation", () => {
  it("runs equal job IDs independently in separate injected stores", async () => {
    const rootA = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-walk-forward-isolation-a-"));
    roots.push(rootA);
    const sourceJobId = createFixture(rootA);
    const rootB = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-walk-forward-isolation-b-"));
    roots.push(rootB);
    fs.cpSync(rootA, rootB, { recursive: true });

    const enteredA = deferred();
    const enteredB = deferred();
    const releaseA = deferred();
    const releaseB = deferred();
    const startA = startWalkForwardResearchInBackground(sourceJobId, ownerUserId, {
      storeOptions: { rootDir: rootA },
      startAndWaitForSearch: async () => { enteredA.resolve(); await releaseA.promise; },
    });
    expect(startA.alreadyRunning).toBe(false);
    await enteredA.promise;

    const startB = startWalkForwardResearchInBackground(sourceJobId, ownerUserId, {
      storeOptions: { rootDir: rootB },
      startAndWaitForSearch: async () => { enteredB.resolve(); await releaseB.promise; },
    });
    expect(startB.alreadyRunning).toBe(false);
    await enteredB.promise;

    expect(waitForWalkForwardResearch(sourceJobId, { rootDir: rootA })).not.toBeNull();
    expect(waitForWalkForwardResearch(sourceJobId, { rootDir: rootB })).not.toBeNull();
    expect(getWalkForwardRunState(sourceJobId, ownerUserId, { rootDir: rootA })?.folds[0]?.status).toBe("searching");
    expect(getWalkForwardRunState(sourceJobId, ownerUserId, { rootDir: rootB })?.folds[0]?.status).toBe("searching");

    releaseA.resolve();
    releaseB.resolve();
    await Promise.all([
      waitForWalkForwardResearch(sourceJobId, { rootDir: rootA }),
      waitForWalkForwardResearch(sourceJobId, { rootDir: rootB }),
    ]);
    await waitUntil(() => waitForWalkForwardResearch(sourceJobId, { rootDir: rootA }) === null &&
      waitForWalkForwardResearch(sourceJobId, { rootDir: rootB }) === null);
  });
});
