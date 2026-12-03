import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../components/rextora/strategySearch/formDefaults";
import { handleResearchSummary } from "../src/lib/rextora/agent/v2/tools/readHandlers";
import type { ToolContext } from "../src/lib/rextora/agent/v2/tools/toolContext";
import { createStrategySearchJobApi } from "../src/lib/rextora/strategySearch/jobApiService";
import {
  createWalkForwardProtocol,
  type WalkForwardProtocolInput,
} from "../src/lib/rextora/strategySearch/walkForwardProtocol";
import { saveWalkForwardProtocol } from "../src/lib/rextora/strategySearch/walkForwardProtocolStore";
import { initializeWalkForwardRun } from "../src/lib/rextora/strategySearch/walkForwardRunStore";
import { factsFromResearchReport } from "../src/lib/rextora/agent/agentDataFetcher";

const OWNER = "agent-walk-forward-owner-fixture";
const roots: string[] = [];
const originalEnv = {
  dataDir: process.env.REXTORA_DATA_DIR,
  searchDir: process.env.REXTORA_STRATEGY_SEARCH_DIR,
};

function isolatedRoots() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-wf-data-"));
  const searchDir = path.join(dataDir, "strategy-search");
  roots.push(dataDir);
  process.env.REXTORA_DATA_DIR = dataDir;
  process.env.REXTORA_STRATEGY_SEARCH_DIR = searchDir;
  return { dataDir, searchDir };
}

function sourceJobBody() {
  const body = operatorFormToCreateBody(createDefaultOperatorFormState());
  body.symbols = ["BTCUSDT"];
  body.timeframe = "15m";
  body.maxIterations = 10;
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
  body.passPolicy = {
    ...body.passPolicy,
    thresholds: { ...body.passPolicy.thresholds, minTradeCount: 10 },
  };
  body.operatorPlan = {
    ...body.operatorPlan!,
    candidateBudget: 10,
    maxExperiments: 10,
    stageBatchSize: 10,
    maxRuntimeMs: 300_000,
  };
  return body;
}

function protocolInput(sourceJobId: string): WalkForwardProtocolInput {
  const at = (day: number, bar = 0) =>
    Date.UTC(2026, 0, day, 0, 0) + bar * 15 * 60 * 1_000;
  return {
    ownerUserId: OWNER,
    sourceJobId,
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    rankingCompatibilityGroup: "safe_execution_price_v1",
    createdAt: new Date().toISOString(),
    dataAvailable: { fromOpenTime: at(1), toOpenTime: at(16, 95) },
    folds: [
      {
        id: "PRIVATE_WALK_FORWARD_FOLD_ID_1",
        training: { fromOpenTime: at(1), toOpenTime: at(7, 95) },
        test: { fromOpenTime: at(8), toOpenTime: at(9, 95) },
      },
      {
        id: "PRIVATE_WALK_FORWARD_FOLD_ID_2",
        training: { fromOpenTime: at(1), toOpenTime: at(9, 95) },
        test: { fromOpenTime: at(10), toOpenTime: at(11, 95) },
      },
    ],
    acceptance: { minimumTradesPerSymbolPerFold: 10, maximumDrawdown: -0.1 },
    executionBudget: { maxExperimentsPerFold: 10, maxRuntimeMsPerFold: 300_000 },
  };
}

function context(userId: string): ToolContext {
  return { userId, userRole: "researcher" } as ToolContext;
}

afterEach(() => {
  process.env.REXTORA_DATA_DIR = originalEnv.dataDir;
  process.env.REXTORA_STRATEGY_SEARCH_DIR = originalEnv.searchDir;
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("AI research summary Walk-Forward store integration", () => {
  it("projects an immutable reservation before execution without exposing its protocol id", async () => {
    const { searchDir } = isolatedRoots();
    const job = createStrategySearchJobApi(sourceJobBody(), {
      rootDir: searchDir,
      ownerUserId: OWNER,
    });
    const protocol = createWalkForwardProtocol(protocolInput(job.id));
    saveWalkForwardProtocol(protocol, { rootDir: searchDir });

    const result = await handleResearchSummary({ jobId: job.id }, context(OWNER)) as {
      report?: { walkForward?: unknown; walkForwardReservation?: { foldCount?: number; maxTotalExperiments?: number; recommendationEligible?: boolean; acceptance?: { minimumTradesPerSymbolPerFold?: number; maximumDrawdown?: number } } };
    };
    expect(result.report).toMatchObject({
      walkForward: null,
      walkForwardReservation: {
        foldCount: 2,
        maxTotalExperiments: 20,
        acceptance: { minimumTradesPerSymbolPerFold: 10, maximumDrawdown: -0.1 },
        recommendationEligible: false,
      },
    });
    expect(factsFromResearchReport(result.report as NonNullable<typeof result.report>).find(
      (fact) => fact.labelKo === "워크포워드 프로토콜",
    )?.value).toContain("예약됨");
    expect(JSON.stringify(result)).not.toContain(protocol.protocolId);
  });

  it("projects the real owner's persisted run and hides it from another owner", async () => {
    const { searchDir } = isolatedRoots();
    const objective = "BTCUSDT 15분봉에서 최대 낙폭 10% 이하 후보를 검증합니다.";
    const job = createStrategySearchJobApi(sourceJobBody(), {
      rootDir: searchDir,
      ownerUserId: OWNER,
      researchObjectiveKo: objective,
    });
    const protocol = createWalkForwardProtocol(protocolInput(job.id));
    saveWalkForwardProtocol(protocol, { rootDir: searchDir });
    const run = initializeWalkForwardRun(job.id, OWNER, { rootDir: searchDir });
    expect(run.status).toBe("queued");

    const result = await handleResearchSummary({ jobId: job.id }, context(OWNER));
    expect(result).toMatchObject({
      source: "results",
      report: {
        objective: { userObjectiveKo: objective },
        walkForward: {
          status: "queued",
          foldCount: 2,
          recommendationEligible: false,
        },
        validation: { status: "INSUFFICIENT_EVIDENCE" },
        recommendation: { status: "NO_RECOMMENDATION", candidateEvidenceRefs: [] },
      },
    });
    expect(JSON.stringify(result)).not.toContain("PRIVATE_WALK_FORWARD_FOLD_ID");

    await expect(
      handleResearchSummary({ jobId: job.id }, context("different-owner")),
    ).rejects.toThrow("SEARCH_JOB_ACCESS_DENIED");
  });
});
