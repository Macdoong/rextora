import { beforeEach, describe, expect, it, vi } from "vitest";

const { assertAccess, buildSummary, runValidation, runCandidateSetValidation, getTrial } = vi.hoisted(() => ({
  assertAccess: vi.fn(),
  buildSummary: vi.fn(),
  runValidation: vi.fn(),
  runCandidateSetValidation: vi.fn(),
  getTrial: vi.fn(),
}));

vi.mock("../src/lib/rextora/agent/v2/tools/searchResourceAccess", () => ({
  assertAgentSearchJobAccess: assertAccess,
}));
vi.mock("../src/lib/rextora/strategySearch/researchResultsSummary", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/rextora/strategySearch/researchResultsSummary")>()),
  buildResearchResultsSummary: buildSummary,
}));
vi.mock("../src/lib/rextora/strategySearch/heldOutValidationService", () => ({
  runHeldOutValidation: runValidation,
  runHeldOutCandidateSetValidation: runCandidateSetValidation,
}));
vi.mock("../src/lib/rextora/strategySearch/jobStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/rextora/strategySearch/jobStore")>()),
  getSearchTrial: getTrial,
}));

import {
  handleResearchValidateCandidate,
  handleResearchValidateCandidateSet,
} from "../src/lib/rextora/agent/v2/tools/execHandlers";
import { getToolById } from "../src/lib/rextora/agent/v2/tools/registry";
import { createToolContext } from "../src/lib/rextora/agent/v2/tools/toolContext";

describe("approval-gated AI independent candidate validation tool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    assertAccess.mockReturnValue({ id: "search_owned", status: "completed" });
    getTrial.mockReturnValue({
      jobId: "search_owned",
      iteration: 17,
      candidateId: "candidate_private_1",
      paramsHash: "secret-params",
    });
    buildSummary.mockReturnValue({
      top10: [
        {
          candidateId: "candidate_private_1",
          iteration: 17,
          paramsHash: "secret-params",
          displayAlias: "저장 후보 A",
          symbol: "BTCUSDT",
          timeframe: "15m",
          finalRecommendable: true,
        },
      ],
    });
    runValidation.mockResolvedValue({
      status: "insufficient_evidence",
      recommendationEligible: false,
      sampleSufficient: false,
      evaluation: {
        windows: [{
          window: { label: "예약 창 1" },
          symbol: "BTCUSDT",
          timeframe: "15m",
          metrics: { trades: 2, totalReturn: -0.01, mdd: 0.03, profitFactor: 0.8 },
        }],
      },
      candidateSnapshotSha256: "secret-hash",
      candidate: { candidateId: "candidate_private_1", paramsHash: "secret-params" },
    });
    buildSummary.mockReturnValue({
      top10: [
        { candidateId: "candidate_private_1", iteration: 17, paramsHash: "secret-params", displayAlias: "저장 후보 A", symbol: "BTCUSDT", timeframe: "15m", finalRecommendable: true, rankingCompatibilityGroup: "safe_execution_price_v1" },
        { candidateId: "candidate_private_2", iteration: 21, paramsHash: "other-secret-params", displayAlias: "저장 후보 B", symbol: "BTCUSDT", timeframe: "15m", finalRecommendable: true, rankingCompatibilityGroup: "safe_execution_price_v1" },
      ],
    });
    getTrial.mockImplementation((_jobId: string, iteration: number) => iteration === 17
      ? { jobId: "search_owned", iteration: 17, candidateId: "candidate_private_1", paramsHash: "secret-params" }
      : { jobId: "search_owned", iteration: 21, candidateId: "candidate_private_2", paramsHash: "other-secret-params" });
    runCandidateSetValidation.mockResolvedValue({
      status: "completed",
      recommendationEligible: false,
      rankingCompatibilityGroup: "safe_execution_price_v1",
      candidates: [
        { rank: 1, status: "evaluated", sampleSufficient: true, evaluatedWindows: [{ windowLabel: "예약 창 1", symbol: "BTCUSDT", timeframe: "15m", tradeCount: 20, totalReturn: 0.08, mdd: -0.03, profitFactor: 1.4 }] },
        { rank: 2, status: "evaluated", sampleSufficient: true, evaluatedWindows: [{ windowLabel: "예약 창 1", symbol: "BTCUSDT", timeframe: "15m", tradeCount: 18, totalReturn: 0.05, mdd: -0.02, profitFactor: 1.2 }] },
      ],
    });
  });

  it("is registered as a write tool that requires explicit approval", () => {
    expect(getToolById("research.validate_candidate")).toMatchObject({
      category: "research",
      executionMode: "write",
      requiresApproval: true,
      capabilities: ["validate"],
    });
    expect(getToolById("research.validate_candidate_set")).toMatchObject({
      category: "research", executionMode: "write", requiresApproval: true,
      intents: ["research_candidate_set_validation_request"],
    });
  });

  it("refuses direct unapproved execution", async () => {
    const context = createToolContext({ userId: "owner", approved: false });
    await expect(handleResearchValidateCandidate({ jobId: "search_owned", candidateRank: 1 }, context))
      .rejects.toThrow("RESEARCH_VALIDATION_APPROVAL_REQUIRED");
    expect(assertAccess).not.toHaveBeenCalled();
    expect(runValidation).not.toHaveBeenCalled();
  });

  it("runs the canonical service only for the selected saved gate-qualified candidate", async () => {
    const context = createToolContext({
      userId: "owner",
      userRole: "operator",
      approved: true,
      approvalId: "approval-heldout-1",
    });
    const result = await handleResearchValidateCandidate({
      jobId: "search_owned",
      candidateRank: 1,
      expectedIteration: 17,
      expectedParamsHash: "secret-params",
    }, context);
    expect(assertAccess).toHaveBeenCalledWith("search_owned", context, "write");
    expect(runValidation).toHaveBeenCalledWith("search_owned", {
      candidateId: "candidate_private_1",
      iteration: 17,
    });
    expect(result).toMatchObject({
      jobId: "search_owned",
      candidateRank: 1,
      candidateName: "저장 후보 A",
      symbol: "BTCUSDT",
      timeframe: "15m",
      status: "insufficient_evidence",
      recommendationEligible: false,
      sampleSufficient: false,
      evaluatedWindows: [{ windowLabel: "예약 창 1", tradeCount: 2 }],
    });
    expect(JSON.stringify(result)).not.toContain("candidate_private_1");
    expect(JSON.stringify(result)).not.toContain("secret-hash");
    expect(JSON.stringify(result)).not.toContain("secret-params");
  });

  it("rejects a numbered validation if the candidate identity changed after approval", async () => {
    const context = createToolContext({
      userId: "owner",
      userRole: "operator",
      approved: true,
      approvalId: "approval-heldout-stale",
    });
    buildSummary.mockReturnValue({
      top10: [{
        candidateId: "candidate_changed",
        iteration: 29,
        paramsHash: "changed-params",
        finalRecommendable: true,
      }],
    });
    await expect(handleResearchValidateCandidate({
      jobId: "search_owned",
      candidateRank: 1,
      expectedIteration: 17,
      expectedParamsHash: "secret-params",
    }, context)).rejects.toThrow("RESEARCH_VALIDATION_CANDIDATE_CHANGED_SINCE_APPROVAL");
    expect(runValidation).not.toHaveBeenCalled();
  });

  it("requires an approval-time identity binding for a numbered candidate", async () => {
    await expect(handleResearchValidateCandidate({
      jobId: "search_owned",
      candidateRank: 1,
    }, createToolContext({
      userId: "owner", userRole: "operator", approved: true, approvalId: "approval-unbound",
    }))).rejects.toThrow("RESEARCH_VALIDATION_CANDIDATE_BINDING_REQUIRED");
    expect(runValidation).not.toHaveBeenCalled();
  });

  it("rejects non-qualified or out-of-range selections before evaluation", async () => {
    buildSummary.mockReturnValue({ top10: [{ finalRecommendable: false }] });
    await expect(handleResearchValidateCandidate({ jobId: "search_owned", candidateRank: 1 }, createToolContext({
      userId: "owner", userRole: "operator", approved: true, approvalId: "approval-heldout-2",
    }))).rejects.toThrow("NO_QUALIFIED_CANDIDATE");
    await expect(handleResearchValidateCandidate({ jobId: "search_owned", candidateRank: 11 }, createToolContext({
      userId: "owner", userRole: "operator", approved: true, approvalId: "approval-heldout-3",
    }))).rejects.toThrow("RESEARCH_VALIDATION_CANDIDATE_RANK_INVALID");
    expect(runValidation).not.toHaveBeenCalled();
  });

  it("revalidates every approved candidate binding and returns comparison-only evidence without identity leakage", async () => {
    const context = createToolContext({ userId: "owner", userRole: "operator", approved: true, approvalId: "approval-set-1" });
    const result = await handleResearchValidateCandidateSet({
      jobId: "search_owned",
      candidates: [
        { candidateRank: 1, candidateId: "candidate_private_1", iteration: 17, paramsHash: "secret-params" },
        { candidateRank: 2, candidateId: "candidate_private_2", iteration: 21, paramsHash: "other-secret-params" },
      ],
    }, context);
    expect(assertAccess).toHaveBeenCalledWith("search_owned", context, "write");
    expect(runCandidateSetValidation).toHaveBeenCalledWith("search_owned", [
      { candidateRank: 1, candidateId: "candidate_private_1", iteration: 17, paramsHash: "secret-params" },
      { candidateRank: 2, candidateId: "candidate_private_2", iteration: 21, paramsHash: "other-secret-params" },
    ]);
    expect(result).toMatchObject({
      recommendationEligible: false,
      comparisonOnly: true,
      candidates: [
        { rank: 1, name: "저장 후보 A", status: "evaluated" },
        { rank: 2, name: "저장 후보 B", status: "evaluated" },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("candidate_private_");
    expect(JSON.stringify(result)).not.toContain("secret-params");
  });

  it("rejects a candidate-set identity that changed after approval without evaluating holdout data", async () => {
    const context = createToolContext({ userId: "owner", userRole: "operator", approved: true, approvalId: "approval-set-stale" });
    await expect(handleResearchValidateCandidateSet({
      jobId: "search_owned",
      candidates: [
        { candidateRank: 1, candidateId: "candidate_private_1", iteration: 17, paramsHash: "stale-hash" },
        { candidateRank: 2, candidateId: "candidate_private_2", iteration: 21, paramsHash: "other-secret-params" },
      ],
    }, context)).rejects.toThrow("RESEARCH_VALIDATION_CANDIDATE_CHANGED_SINCE_APPROVAL");
    expect(runCandidateSetValidation).not.toHaveBeenCalled();
  });
});
