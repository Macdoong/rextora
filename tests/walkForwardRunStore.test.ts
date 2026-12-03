import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createStrategySearchJobApi } from "../src/lib/rextora/strategySearch/jobApiService";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../components/rextora/strategySearch/formDefaults";
import {
  createWalkForwardProtocol,
  type WalkForwardProtocolInput,
} from "../src/lib/rextora/strategySearch/walkForwardProtocol";
import { saveWalkForwardProtocol } from "../src/lib/rextora/strategySearch/walkForwardProtocolStore";
import {
  beginWalkForwardFold,
  finishWalkForwardFold,
  getWalkForwardRunState,
  initializeWalkForwardRun,
  markWalkForwardFoldEvaluating,
  withWalkForwardRunDeletionLock,
} from "../src/lib/rextora/strategySearch/walkForwardRunStore";

const roots: string[] = [];
const OWNER = "walk-forward-run-owner-fixture";

function tempRoot(): string {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-walk-forward-run-"));
  roots.push(rootDir);
  return rootDir;
}

function createSourceBody() {
  const body = operatorFormToCreateBody(createDefaultOperatorFormState());
  body.symbols = ["BTCUSDT"];
  body.timeframe = "15m";
  body.maxIterations = 10;
  body.evaluationWindows = [{
    id: "fold-1-training",
    label: "fold 1 training",
    fromOpenTime: Date.UTC(2026, 0, 1),
    toOpenTime: Date.UTC(2026, 0, 7, 23, 45),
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
  const at = (day: number, bar = 0) => Date.UTC(2026, 0, day, 0, 0) + bar * 15 * 60 * 1_000;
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

function fixture() {
  const rootDir = tempRoot();
  const job = createStrategySearchJobApi(createSourceBody(), { rootDir, ownerUserId: OWNER });
  const protocol = createWalkForwardProtocol(protocolInput(job.id));
  saveWalkForwardProtocol(protocol, { rootDir });
  const initial = initializeWalkForwardRun(job.id, OWNER, { rootDir });
  return { rootDir, job, protocol, initial };
}

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("walk-forward durable fold run state", () => {
  it("blocks source-job deletion while durable walk-forward state is queued or running", () => {
    const { rootDir, job } = fixture();
    expect(() => withWalkForwardRunDeletionLock(job.id, { rootDir }, () => "deleted"))
      .toThrow(expect.objectContaining({ code: "RUN_ACTIVE" }));

    beginWalkForwardFold(job.id, OWNER, 0, job.id, { rootDir });
    expect(() => withWalkForwardRunDeletionLock(job.id, { rootDir }, () => "deleted"))
      .toThrow(expect.objectContaining({ code: "RUN_ACTIVE" }));
    expect(getWalkForwardRunState(job.id, OWNER, { rootDir })?.status).toBe("running");
  });

  it("initializes an owner-scoped queued run with no recommendation authority", () => {
    const { rootDir, job, initial } = fixture();
    expect(initial).toMatchObject({
      sourceJobId: job.id,
      status: "queued",
      currentFoldIndex: 0,
      revision: 1,
      recommendationEligible: false,
      folds: [
        { foldId: "fold-1", status: "pending", searchJobId: null },
        { foldId: "fold-2", status: "pending", searchJobId: null },
      ],
    });
    expect(initializeWalkForwardRun(job.id, OWNER, { rootDir })).toEqual(initial);
    expect(getWalkForwardRunState(job.id, OWNER, { rootDir })).toEqual(initial);
    expect(getWalkForwardRunState(job.id, "other-owner", { rootDir })).toBeNull();
  });

  it("persists fold progress in order and completes only after every fold is evaluated", () => {
    const { rootDir, job, initial } = fixture();
    expect(() => beginWalkForwardFold(job.id, OWNER, 1, job.id, { rootDir })).toThrow(
      expect.objectContaining({ code: "INVALID_TRANSITION" }),
    );

    const first = beginWalkForwardFold(job.id, OWNER, 0, job.id, { rootDir });
    expect(first.folds[0]).toMatchObject({ status: "searching", searchJobId: job.id });
    expect(beginWalkForwardFold(job.id, OWNER, 0, job.id, { rootDir })).toEqual(first);
    const evaluating = markWalkForwardFoldEvaluating(
      job.id,
      OWNER,
      0,
      `trial:${job.id}#0`,
      "0123456789ab",
      { rootDir },
    );
    expect(evaluating.folds[0]).toMatchObject({ status: "evaluating", paramsHash: "0123456789ab" });
    expect(markWalkForwardFoldEvaluating(job.id, OWNER, 0, `trial:${job.id}#0`, "0123456789ab", { rootDir })).toEqual(evaluating);

    const firstDone = finishWalkForwardFold(job.id, OWNER, 0, {
      status: "evaluated",
      holdoutEvidenceRef: `heldout-validation:${job.id}:0`,
      sampleSufficient: true,
      riskCriteriaPassed: true,
    }, { rootDir });
    expect(firstDone.status).toBe("running");
    expect(firstDone.currentFoldIndex).toBe(1);
    expect(firstDone.folds[1]?.status).toBe("pending");
    expect(firstDone.recommendationEligible).toBe(false);
    expect(initial.revision).toBe(1);

    beginWalkForwardFold(job.id, OWNER, 1, "search_22222222-2222-4222-8222-222222222222", { rootDir });
    markWalkForwardFoldEvaluating(job.id, OWNER, 1, `trial:${job.id}#0`, "abcdef123456", { rootDir });
    const final = finishWalkForwardFold(job.id, OWNER, 1, {
      status: "evaluated",
      holdoutEvidenceRef: "heldout-validation:fold-2",
      sampleSufficient: true,
      riskCriteriaPassed: true,
    }, { rootDir });
    expect(final.status).toBe("completed");
    expect(final.currentFoldIndex).toBe(1);
    expect(final.recommendationEligible).toBe(false);
  });

  it("keeps insufficient samples distinct and never promotes a failed risk criterion", () => {
    const { rootDir, job } = fixture();
    beginWalkForwardFold(job.id, OWNER, 0, job.id, { rootDir });
    markWalkForwardFoldEvaluating(job.id, OWNER, 0, `trial:${job.id}#0`, "0123456789ab", { rootDir });
    const first = finishWalkForwardFold(job.id, OWNER, 0, {
      status: "insufficient_evidence",
      holdoutEvidenceRef: "heldout-validation:fold-1",
      sampleSufficient: false,
      riskCriteriaPassed: false,
    }, { rootDir });
    expect(first.status).toBe("running");
    beginWalkForwardFold(job.id, OWNER, 1, "search_33333333-3333-4333-8333-333333333333", { rootDir });
    markWalkForwardFoldEvaluating(job.id, OWNER, 1, `trial:${job.id}#1`, "abcdef123456", { rootDir });
    const final = finishWalkForwardFold(job.id, OWNER, 1, {
      status: "evaluated",
      holdoutEvidenceRef: "heldout-validation:fold-2",
      sampleSufficient: true,
      riskCriteriaPassed: true,
    }, { rootDir });
    expect(final.status).toBe("insufficient_evidence");
    expect(final.recommendationEligible).toBe(false);
  });

  it("records NO_RECOMMENDATION if any fold lacks a qualified candidate or fails risk criteria", () => {
    const noCandidate = fixture();
    beginWalkForwardFold(noCandidate.job.id, OWNER, 0, noCandidate.job.id, { rootDir: noCandidate.rootDir });
    const noRec = finishWalkForwardFold(noCandidate.job.id, OWNER, 0, {
      status: "no_candidate",
      failureCode: "NO_QUALIFIED_CANDIDATE",
    }, { rootDir: noCandidate.rootDir });
    expect(noRec.status).toBe("running");
    beginWalkForwardFold(noCandidate.job.id, OWNER, 1, "search_44444444-4444-4444-8444-444444444444", { rootDir: noCandidate.rootDir });
    const noRecFinal = finishWalkForwardFold(noCandidate.job.id, OWNER, 1, {
      status: "no_candidate",
      failureCode: "NO_QUALIFIED_CANDIDATE",
    }, { rootDir: noCandidate.rootDir });
    expect(noRecFinal.status).toBe("no_recommendation");

    const riskFailure = fixture();
    beginWalkForwardFold(riskFailure.job.id, OWNER, 0, riskFailure.job.id, { rootDir: riskFailure.rootDir });
    markWalkForwardFoldEvaluating(riskFailure.job.id, OWNER, 0, `trial:${riskFailure.job.id}#0`, "0123456789ab", { rootDir: riskFailure.rootDir });
    finishWalkForwardFold(riskFailure.job.id, OWNER, 0, {
      status: "evaluated",
      holdoutEvidenceRef: "heldout-validation:fold-1",
      sampleSufficient: true,
      riskCriteriaPassed: false,
    }, { rootDir: riskFailure.rootDir });
    beginWalkForwardFold(riskFailure.job.id, OWNER, 1, "search_55555555-5555-4555-8555-555555555555", { rootDir: riskFailure.rootDir });
    markWalkForwardFoldEvaluating(riskFailure.job.id, OWNER, 1, `trial:${riskFailure.job.id}#1`, "abcdef123456", { rootDir: riskFailure.rootDir });
    const riskFinal = finishWalkForwardFold(riskFailure.job.id, OWNER, 1, {
      status: "evaluated",
      holdoutEvidenceRef: "heldout-validation:fold-2",
      sampleSufficient: true,
      riskCriteriaPassed: true,
    }, { rootDir: riskFailure.rootDir });
    expect(riskFinal.status).toBe("no_recommendation");
  });

  it("detects persisted state tampering", () => {
    const { rootDir, job } = fixture();
    const file = path.join(rootDir, "jobs", `${job.id}.walk-forward-run.json`);
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    raw.recommendationEligible = true;
    fs.writeFileSync(file, JSON.stringify(raw), "utf8");
    expect(() => getWalkForwardRunState(job.id, OWNER, { rootDir })).toThrow(
      expect.objectContaining({ code: "RUN_CORRUPTED" }),
    );
  });
});
