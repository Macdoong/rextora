import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildNewSearchPlan } from "../src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { handleSearchCreate } from "../src/lib/rextora/agent/v2/tools/execHandlers";
import { handleResearchCompareCandidates } from "../src/lib/rextora/agent/v2/tools/readHandlers";
import type { ToolContext } from "../src/lib/rextora/agent/v2/tools/toolContext";
import { setStrategySearchApiStoreOptionsForTests } from "../src/lib/rextora/strategySearch/jobApiService";
import { markSearchJobCompleted, markSearchJobRunning } from "../src/lib/rextora/strategySearch/jobStore";
import * as resultsSummary from "../src/lib/rextora/strategySearch/researchResultsSummary";

describe("Agent same-Search candidate comparison", () => {
  let rootDir: string;
  const owner: ToolContext = {
    sessionId: "candidate-compare-owner",
    userId: "candidate-compare-owner",
    userRole: "operator",
    approved: false,
    approvalId: null,
    lifecycleContext: null,
    entityMemory: null,
  };
  const otherOwner: ToolContext = { ...owner, userId: "other-candidate-compare-owner" };

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-candidate-compare-"));
    setStrategySearchApiStoreOptionsForTests({ rootDir });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setStrategySearchApiStoreOptionsForTests(null);
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  async function completedJob(symbols = ["BTCUSDT"]) {
    const { draft } = buildNewSearchPlan({ symbol: symbols[0]!, timeframe: "15m" });
    draft.createBody.symbols = symbols;
    const created = await handleSearchCreate({ createBody: draft.createBody }, owner) as { jobId: string };
    markSearchJobRunning(created.jobId, { rootDir });
    markSearchJobCompleted(created.jobId, { rootDir });
    return created.jobId;
  }

  function card(jobId: string, rank: number, iteration: number, netReturn: number, maxDrawdown: number, finalRecommendable = true, symbols = ["BTCUSDT"]) {
    return {
      rank,
      iteration,
      candidateId: `candidate_${iteration}`,
      reviewToken: `review_${iteration}`,
      paramsHash: `params_${iteration}`,
      readableName: `후보 전략 ${rank}`,
      displayAlias: `후보 ${rank}`,
      strategyFamily: "trend" as const,
      symbols,
      symbol: symbols[0],
      timeframe: "15m",
      marketResults: symbols.map((symbol) => ({
        symbol,
        windowId: "training",
        windowLabel: "학습 구간",
        requestedFrom: 1,
        requestedTo: 2,
        requiredForPass: true,
        totalReturn: netReturn,
        mdd: maxDrawdown,
        trades: 40 + rank,
        profitFactor: 1.2,
        winRate: 0.55,
      })),
      sourceResearchJobId: jobId,
      netReturn,
      maxDrawdown,
      tradeCount: 40 + rank,
      profitFactor: 1.2,
      totalCost: 0.01,
      score: 1,
      rankingCompatibilityGroup: "safe_execution_price_v1",
      finalRecommendable,
    };
  }

  it("compares persisted qualified metrics once and labels the result as search-internal only", async () => {
    const jobId = await completedJob();
    const summary = vi.spyOn(resultsSummary, "buildResearchResultsSummary").mockReturnValue({
      jobId,
      top10: [card(jobId, 1, 11, 0.12, -0.1), card(jobId, 2, 12, 0.08, -0.12)],
    } as never);

    const result = await handleResearchCompareCandidates({ jobId, candidateRankA: 1, candidateRankB: 2 }, owner);
    expect(summary).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      source: "persisted_candidate_comparison",
      pairwiseDominatingCandidateRank: 1,
      recommendationEligible: false,
    });
    const facts = (result as { facts: Array<{ labelKo: string; value: string }> }).facts;
    expect(facts.find((fact) => fact.labelKo === "후보 1 · 학습 구간")?.value).toContain("12.00%");
    expect(facts.find((fact) => fact.labelKo === "후보 2 · 학습 구간")?.value).toContain("-12.00%");
    expect(facts.at(-1)?.value).toContain("우승자 선정, 추천 또는 실행 승인이 아닙니다");
    expect(facts[0]?.value).toContain("독립 검증");
  });

  it("does not compare unqualified candidates and enforces owner access", async () => {
    const jobId = await completedJob();
    vi.spyOn(resultsSummary, "buildResearchResultsSummary").mockReturnValue({
      jobId,
      top10: [card(jobId, 1, 11, 0.12, -0.1), card(jobId, 2, 12, 0.08, -0.12, false)],
    } as never);
    await expect(handleResearchCompareCandidates({ jobId, candidateRankA: 1, candidateRankB: 2 }, owner))
      .resolves.toMatchObject({ source: "candidate_not_qualified" });
    await expect(handleResearchCompareCandidates({ jobId, candidateRankA: 1, candidateRankB: 2 }, otherOwner))
      .rejects.toThrow("SEARCH_JOB_ACCESS_DENIED");
  });

  it("keeps multi-market candidates ineligible for direct pair comparison", async () => {
    const symbols = ["BTCUSDT", "ETHUSDT"];
    const jobId = await completedJob(symbols);
    const summary = vi.spyOn(resultsSummary, "buildResearchResultsSummary").mockReturnValue({
      jobId,
      top10: [
        card(jobId, 1, 11, 0.12, -0.1, false, symbols),
        card(jobId, 2, 12, 0.08, -0.12, false, symbols),
      ],
    } as never);

    const result = await handleResearchCompareCandidates({ jobId, candidateRankA: 1, candidateRankB: 2 }, owner);
    expect(result).toMatchObject({ source: "candidate_not_qualified" });
    expect(summary).toHaveBeenCalledTimes(1);
    expect((result as { facts: Array<{ value: string }> }).facts[0]?.value)
      .toContain("최종 적격 목록");
    expect((result as { facts: Array<{ value: string }> }).facts[0]?.value)
      .not.toContain("합산");
  });

  it("rejects invalid or duplicated ranks before reading results", async () => {
    const jobId = await completedJob();
    const summary = vi.spyOn(resultsSummary, "buildResearchResultsSummary");
    await expect(handleResearchCompareCandidates({ jobId, candidateRankA: 1, candidateRankB: 1 }, owner))
      .rejects.toThrow("RESEARCH_COMPARE_CANDIDATE_PAIR_INVALID");
    expect(summary).not.toHaveBeenCalled();
  });
});
