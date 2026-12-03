import { describe, expect, it } from "vitest";
import {
  evidenceFromResearchSummary,
} from "../src/lib/rextora/agent/v2/research/researchEvidence";
import { compareResearchEvidence } from "../src/lib/rextora/agent/v2/research/researchComparison";
import type { ResearchResultsSummary } from "../src/lib/rextora/strategySearch/researchResultsSummary";

function summary(): ResearchResultsSummary {
  return {
    jobId: "search-timestamp-fixture",
    top10: [{
      iteration: 3,
      paramsHash: "params-hash",
      symbol: "BTCUSDT",
      timeframe: "15m",
      patternStack: "fvg",
      netReturn: 0.1,
      maxDrawdown: -0.05,
      tradeCount: 24,
      profitFactor: 1.2,
      totalCost: 0.01,
      rankingCompatibilityGroup: "safe_execution_price_v1",
      finalRecommendable: false,
      primaryWeakness: "검토 필요",
    }],
  } as unknown as ResearchResultsSummary;
}

describe("AI research evidence source timestamps", () => {
  it("uses the persisted Search completion timestamp", () => {
    const evidence = evidenceFromResearchSummary(summary(), "2026-10-15T09:30:00.000Z");

    expect(evidence).toHaveLength(1);
    expect(evidence[0].recordedAt).toBe("2026-10-15T09:30:00.000Z");
    expect(evidence[0].configuration?.symbol).toBe("BTCUSDT");
    expect(evidence[0].metrics?.totalReturn).toBe(0.1);
  });

  it("does not invent a timestamp when the persisted source has none", () => {
    const evidence = evidenceFromResearchSummary(summary());

    expect(evidence).toHaveLength(1);
    expect(evidence[0].recordedAt).toBeNull();
  });

  it("does not project multi-market Search metrics as single-market Brain evidence", () => {
    const multiMarketSummary = {
      ...summary(),
      symbols: ["BTCUSDT", "ETHUSDT"],
      top10: summary().top10.map((card) => ({ ...card, symbols: ["BTCUSDT", "ETHUSDT"] })),
    } as unknown as ResearchResultsSummary;

    const [evidence] = evidenceFromResearchSummary(multiMarketSummary);

    expect(evidence).toMatchObject({
      kind: "top_result",
      configuration: null,
      metrics: null,
      status: "reviewed",
      rejectionReasons: ["여러 심볼에 대한 단일 통합 지표로 확인할 수 없어 단일시장 연구 근거로 투영하지 않았습니다."],
    });
  });

  it("preserves the persisted execution group and refuses a cross-group Pareto preference", () => {
    const fixture = summary();
    const baseCard = fixture.top10[0]!;
    const crossGroupSummary = {
      ...fixture,
      top10: [
        {
          ...baseCard,
          iteration: 3,
          paramsHash: "safe-candidate",
          rankingCompatibilityGroup: "safe_execution_price_v1",
          netReturn: 0.2,
          maxDrawdown: -0.1,
          finalRecommendable: true,
        },
        {
          ...baseCard,
          iteration: 4,
          paramsHash: "event-candidate",
          rankingCompatibilityGroup: "event_sequence_execution_price_v1",
          netReturn: 0.1,
          maxDrawdown: -0.2,
          finalRecommendable: true,
        },
      ],
    } as unknown as ResearchResultsSummary;
    const [safeCandidate, eventCandidate] = evidenceFromResearchSummary(crossGroupSummary);

    expect(safeCandidate?.rankingCompatibilityGroup).toBe("safe_execution_price_v1");
    expect(eventCandidate?.rankingCompatibilityGroup).toBe("event_sequence_execution_price_v1");
    expect(compareResearchEvidence(safeCandidate!, eventCandidate!).preferredEvidenceId).toBeNull();
  });
});
