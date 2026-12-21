import { describe, expect, it } from "vitest";
import {
  formatActionQueuePresentation,
  formatResearchPresentationLabel,
} from "../src/lib/rextora/ui/workspacePresentationLabels";

describe("workspace internal identifier cleanup", () => {
  it("formats raw VERIFY_PATTERN and agent_draft identifiers cleanly while keeping raw ID", () => {
    const verify = formatResearchPresentationLabel({
      rawName: "VERIFY_PATTERN_CANONICAL1_BTCUSDT_15m",
      id: "job_1234",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      status: "interrupted",
      createdAt: "2026-12-16T09:30:00.000Z",
    });
    expect(verify.isDerived).toBe(true);
    expect(verify.rawIdentifier).toBe("VERIFY_PATTERN_CANONICAL1_BTCUSDT_15m");
    expect(verify.displayLabel).toContain("BTC/USDT");
    expect(verify.displayLabel).toContain("15분");
    expect(verify.displayLabel).toContain("패턴 검증 탐색 #1");
    expect(verify.displayLabel).not.toContain("VERIFY_PATTERN_CANONICAL1");

    const draft = formatResearchPresentationLabel({
      rawName: "agent_draft_ETHUSDT_1h",
      id: "job_5678",
      symbols: ["ETHUSDT"],
      timeframe: "1h",
    });
    expect(draft.isDerived).toBe(true);
    expect(draft.displayLabel).toContain("ETH/USDT");
    expect(draft.displayLabel).toContain("AI 초안 연구");
    expect(draft.displayLabel).not.toContain("agent_draft");
  });

  it("preserves user-authored strategy names and formats action queue titles without merging distinct records", () => {
    const custom = formatResearchPresentationLabel({
      rawName: "단기 변동성 돌파 전략",
      id: "job_99",
    });
    expect(custom.isDerived).toBe(false);
    expect(custom.displayLabel).toBe("단기 변동성 돌파 전략");

    const q1 = formatActionQueuePresentation({
      id: "research-interrupted-j1",
      severity: "action",
      title: "중단된 탐색: VERIFY_PATTERN_CANONICAL1_BTCUSDT_15m",
      description: "복구 여부는 전략 탐색 화면에서 확인합니다.",
      targetRoute: "/strategy-search?jobId=j1",
      source: "research",
    });
    expect(q1.displayTitle).toMatch(/^중단된 탐색:/);
    expect(q1.displayTitle).not.toContain("VERIFY_PATTERN");
    expect(q1.rawIdentifier).toBe("VERIFY_PATTERN_CANONICAL1_BTCUSDT_15m");
  });
});
