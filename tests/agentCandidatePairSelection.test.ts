import { afterEach, describe, expect, it } from "vitest";
import { emptyEntityMemory } from "../src/lib/rextora/agent/conversationContext";
import { parseExplicitCandidatePair } from "../src/lib/rextora/agent/v2/research/candidatePairSelection";
import { routeConversationTurn } from "../src/lib/rextora/agent/v2/conversation/conversationRouter";
import { readArgumentsForConversationTool } from "../src/lib/rextora/agent/v2/conversation/readToolArguments";

describe("explicit candidate comparison selection", () => {
  it.each([
    ["후보 1번과 후보 2번 비교해줘", { candidateRankA: 1, candidateRankB: 2 }],
    ["1번 후보 vs 10번 후보", { candidateRankA: 1, candidateRankB: 10 }],
    ["compare candidate #3 and candidate #7", { candidateRankA: 3, candidateRankB: 7 }],
  ])("parses only two explicit distinct ranks: %s", (query, expected) => {
    expect(parseExplicitCandidatePair(query)).toEqual(expected);
  });

  it.each([
    "후보 비교해줘",
    "후보 1번과 후보 1번 비교해줘",
    "후보 1번과 후보 11번 비교해줘",
    "후보 1번, 후보 2번, 후보 3번 비교해줘",
  ])("does not infer an ambiguous pair from %s", (query) => {
    expect(parseExplicitCandidatePair(query)).toBeNull();
  });

  it("routes an explicitly named same-Search pair to a read-only evidence tool", () => {
    const route = routeConversationTurn({
      query: "후보 1번과 후보 2번 비교해줘",
      history: [],
      entities: { ...emptyEntityMemory(), jobId: "selected_job" },
      lifecycleStage: "results_review",
      pendingApprovals: [],
      lifecycleContext: { route: "/strategy-search", jobId: "selected_job" },
    });
    expect(route).toMatchObject({
      mode: "READ_AND_ANSWER",
      requestedReadTools: ["research.compare_candidates"],
      requestedWriteTools: [],
      requiresApproval: false,
      providerExpected: false,
    });
  });

  it("asks for exact candidate ranks instead of guessing", () => {
    const route = routeConversationTurn({
      query: "후보들을 비교해줘",
      history: [],
      entities: { ...emptyEntityMemory(), jobId: "selected_job" },
      lifecycleStage: "results_review",
      pendingApprovals: [],
      lifecycleContext: { route: "/strategy-search", jobId: "selected_job" },
    });
    expect(route).toMatchObject({
      mode: "CLARIFY_REFERENCE",
      requestedReadTools: [],
      requestedWriteTools: [],
      requiresApproval: false,
    });
    expect(route.clarificationQuestionKo).toContain("후보 번호 두 개");
  });

  it("binds ranks to the selected owner-scoped Search id", () => {
    expect(readArgumentsForConversationTool(
      "research.compare_candidates",
      emptyEntityMemory(),
      { route: "/strategy-search", jobId: "selected_job" },
      "후보 2번과 후보 5번 비교",
    )).toEqual({ jobId: "selected_job", candidateRankA: 2, candidateRankB: 5 });
    expect(readArgumentsForConversationTool(
      "research.compare_candidates",
      emptyEntityMemory(),
      { route: "/dashboard" },
      "후보 2번과 후보 5번 비교",
    )).toEqual({});
  });
});
