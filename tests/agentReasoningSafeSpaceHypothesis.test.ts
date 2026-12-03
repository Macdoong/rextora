import { describe, expect, it } from "vitest";
import { emptyEntityMemory } from "../src/lib/rextora/agent/conversationContext";
import { buildReasoningInput } from "../src/lib/rextora/agent/v2/reasoning/reasoningEngine";
import { buildFallbackReasoning } from "../src/lib/rextora/agent/v2/reasoning/reasoningFallback";
import { validateReasoningArtifact } from "../src/lib/rextora/agent/v2/reasoning/reasoningValidator";

describe("local research hypothesis for canonical SafeV44 Search spaces", () => {
  it("binds a testable untested hypothesis to a selected SafeV44 indicator space", () => {
    const input = buildReasoningInput({
      query: "BTCUSDT 15m EMA 추세를 대상으로 제한된 과거 탐색 계획을 준비해 주세요.",
      sessionId: "safe-space-hypothesis-session",
      intentType: "prepare_search_plan",
      goal: "plan_search",
      facts: [{
        labelKo: "탐색 공간",
        value: "ema_core",
        source: "user",
        fetchedAt: "2026-11-09T00:00:00.000Z",
      }],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
    });

    const artifact = buildFallbackReasoning(input);
    const searchStep = artifact.toolPlan.find((step) => step.toolId === "search.create");
    expect(searchStep).toBeDefined();
    expect((searchStep?.arguments.createBody as { operatorPlan?: { selectedSpaceIds?: string[] } })
      .operatorPlan?.selectedSpaceIds).toEqual(["ema_core"]);
    expect(artifact.researchHypotheses).toMatchObject([{
      patternSpaceId: "ema_core",
      titleKo: expect.stringContaining("EMA 추세"),
      hypothesisKo: expect.stringContaining("EMA 추세"),
      testablePredictionKo: expect.stringContaining("EMA 추세"),
      status: "untested",
    }]);
    expect(artifact.missingInformation.join(" ")).not.toContain("검증 가능한 가설");

    const validation = validateReasoningArtifact(artifact, input);
    expect(validation.ok).toBe(true);
  });

  it("creates distinct hypotheses only for the two persisted SafeV44 spaces in the approved plan", () => {
    const input = buildReasoningInput({
      query: "BTCUSDT 15m EMA 추세와 RSI 되돌림을 제한된 과거 탐색으로 비교해 주세요.",
      sessionId: "safe-space-hypothesis-pair-session",
      intentType: "prepare_search_plan",
      goal: "plan_search",
      facts: [{
        labelKo: "탐색 공간",
        value: "ema_core + rsi_pullback",
        source: "user",
        fetchedAt: "2026-11-09T00:00:00.000Z",
      }],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
    });
    const artifact = buildFallbackReasoning(input);
    expect(artifact.researchHypotheses?.map((hypothesis) => hypothesis.patternSpaceId))
      .toEqual(["ema_core", "rsi_pullback"]);
    expect(new Set(artifact.researchHypotheses?.map((hypothesis) => hypothesis.patternSpaceId)).size)
      .toBe(2);
    expect(validateReasoningArtifact(artifact, input).ok).toBe(true);
  });
});
