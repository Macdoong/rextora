import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

describe("results summary visual layout", () => {
  it("relocates refresh into the selected-search card and removes the standalone bar", () => {
    const panel = read("components/rextora/results/CurrentResearchResultsPanel.tsx");
    const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
    expect(panel).toContain('data-testid="results-refresh-summary"');
    expect(panel).toContain("v3-res-context-head");
    expect(panel).toContain("summaryRefresh");
    expect(workbench).not.toContain('data-testid="results-job-statusbar"');
    expect(workbench).not.toContain("요약 다시 불러오기");
  });

  it("avoids duplicate market identity in the selected-search card", () => {
    const panel = read("components/rextora/results/CurrentResearchResultsPanel.tsx");
    expect(panel).toContain("v3-res-context-identity");
    expect(panel).toContain("dedupeCustomerParts");
    expect(panel).not.toContain("customerSearchTitle");
    expect(panel).toContain("v3-res-context-status");
    expect(panel).not.toContain("v3-res-context-sub");
  });

  it("uses the real three-stage flow and decision card structure", () => {
    const panel = read("components/rextora/results/CurrentResearchResultsPanel.tsx");
    const css = read("components/rextora/v3/results.css");
    expect(panel).toContain('data-testid="results-context-counts"');
    expect(panel).toContain("v3-res-flow-track");
    expect(panel).toContain("v3-res-flow-connector");
    expect(panel).toContain("summaryPipelineNodes");
    expect(panel).not.toContain("progress");
    expect(panel).not.toContain("v3-res-flow-arrow");
    expect(panel).toContain("v3-res-decision-card");
    expect(panel).toContain("v3-res-decision-grid");
    expect(panel).toContain("v3-res-metric-tile");
    expect(panel).toContain('ResultsIcon name="chart"');
    expect(panel).toContain('ResultsIcon name="shield"');
    expect(panel).toContain("추천 이유");
    expect(panel).toContain("주의할 점");
    expect(css).toContain(".v3-res-summary-stack");
    expect(css).toContain(".v3-res-flow-stage[data-stage=\"qualified\"]");
    expect(css).toContain(".v3-res-flow-stage[data-stage=\"review\"]");
    expect(css).not.toContain("max-width: 56rem");
  });

  it("labels the Results funnel with the authoritative passed-sensitivity stage", () => {
    const panel = read("components/rextora/results/CurrentResearchResultsPanel.tsx");
    expect(panel).toContain('id: "stage-overfit", label: "민감도 통과", value: c.stageOverfitOk');
    expect(panel).not.toContain('id: "stage-overfit", label: "편중"');
    expect(panel).toContain('{ id: "overfit", label: "민감도 통과순" }');
    expect(panel).toContain('"파라미터 민감도"');
    expect(panel).toContain('card.jitterPassed == null ? "검증 대기" : card.jitterPassed ? "검증 통과" : "검증 미통과"');
    const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
    expect(workbench).toContain("비용·거래 안정성·파라미터 민감도");
    expect(workbench).not.toContain("거래 안정성·과거 데이터 편중 증거가 있는");
  });

  it("keeps legacy group, SAFE, and backtest recommendation blocks off the customer summary", () => {
    const panel = read("components/rextora/results/CurrentResearchResultsPanel.tsx");
    expect(panel).toContain("v3-res-summary-stack");
    expect(panel).toContain('data-testid="results-primary-candidate"');
    expect(panel).toContain('data-testid="results-detailed-analysis"');
    expect(panel).toContain("v3-res-decision-evidence");
    expect(panel).not.toContain("그룹별 최종 추천");
    expect(panel).not.toContain("백테스트 추천 전략");
    expect(panel).not.toContain("SAFE 최고");
    expect(panel).not.toContain("results-group-highlights");
    expect(panel).not.toContain('data-testid="backtest-recommendations"');
    expect(panel).toContain('data-testid="candidate-action-area"');
    expect(panel).toContain("전략 등록 후 백테스트");
  });

  it("keeps registered-only backtest prep on the summary next row", () => {
    const panel = read("components/rextora/results/CurrentResearchResultsPanel.tsx");
    expect(panel).toContain("primaryCard && isRegisteredCard(primaryCard)");
    expect(panel).toContain('data-testid="results-open-comparison"');
  });

  it("shows multi-market evidence per market and blocks an implicit first-market handoff", () => {
    const panel = read("components/rextora/results/CurrentResearchResultsPanel.tsx");
    expect(panel).toContain('data-testid={`candidate-market-results-${card.iteration}`}');
    expect(panel).toContain("시장·평가 구간별 백테스트 결과");
    expect(panel).toContain("통과 필수 여부");
    expect(panel).toContain('row.requiredForPass == null');
    expect(panel).toContain('"필수 아님"');
    expect(panel).toContain('"미기록"');
    expect(panel).toContain('data-testid="multi-market-review-policy"');
    expect(panel).toContain('data-testid="multi-market-handoff-blocked"');
    expect(panel).toContain("card.symbols.length > 1");
  });
});
