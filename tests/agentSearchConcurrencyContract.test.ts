import { describe, expect, it } from "vitest";
import { buildSearchPlanDraft } from "../src/lib/rextora/agent/searchPlanDraft";

describe("AI Search concurrency contract", () => {
  it.each([
    "BTCUSDT 15분봉에서 최대 동시 실행 1개로 최대 실험 2회 탐색해 주세요.",
    "BTCUSDT 15분봉에서 동시 처리 최대 한 개로 탐색해 주세요.",
    "BTCUSDT 15m, maximum concurrency: 1, maximum experiments: 2",
  ])("accepts a one-at-a-time ceiling already guaranteed by the runner: %s", (objective) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });

    expect(draft.validationOk).toBe(true);
    expect(draft.unresolvedBudgetTerms).not.toContain("동시 실행 한도");
    expect(draft.whySettings).toContainEqual(expect.objectContaining({
      key: "concurrency",
      value: "최대 1개 · 순차 실행",
      source: "evidence",
    }));
    expect(draft.estimatedScopeKo).toContain("최대 동시 실행 1개(순차)");
  });

  it.each([
    "동시 실행 3개로 최대 실험 12회 탐색해 주세요.",
    "병렬 실험 4개, 최대 후보 20개로 탐색해 주세요.",
    "maximum concurrency: 2, maximum experiments: 8",
    "최대 동시 실행 1개와 병렬 실험 2개를 함께 요청합니다.",
  ])("continues to block unsupported parallel or conflicting concurrency requests: %s", (objective) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });

    expect(draft.unresolvedBudgetTerms).toContain("동시 실행 한도");
    expect(draft.validationOk).toBe(false);
    expect(draft.proposedAction.riskLevel).toBe("blocked");
  });
});
