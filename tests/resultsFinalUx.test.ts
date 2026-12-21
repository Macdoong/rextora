import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { customerCandidateName } from "../components/rextora/results/resultsCustomerCopy";
import {
  candidateScatterModel,
  historyPassShare,
  libraryLifecycleRail,
  summaryPipelineNodes,
} from "../components/rextora/results/resultsVisualModel";

const root = process.cwd();

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

describe("results final visual contracts", () => {
  it("keeps internal names out of the customer title and preserves the input", () => {
    const stored = "VERIFY_PATTERN_CANONICAL1_1785";
    const input = {
      name: stored,
      strategyFamily: "오더블록",
      symbol: "ETHUSDT",
      timeframe: "4h",
    };
    expect(customerCandidateName(input)).toBe("오더블록 · ETHUSDT · 4h");
    expect(input.name).toBe(stored);
    expect(customerCandidateName({ name: stored })).toBe("전략");
  });

  it("keeps the exact stored strategy name reachable in Vault details", () => {
    const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
    expect(workbench).toContain('data-testid="library-original-name"');
    expect(workbench).toContain("저장된 원래 이름: {librarySelection.name}");
    expect(workbench).toContain("void renameDisplay(s.id)");
    expect(workbench).toContain("void setLibraryArchive(");
  });

  it("builds the summary pipeline only from provided counts", () => {
    expect(
      summaryPipelineNodes({ evaluated: 10, qualified: 2, review: null }),
    ).toEqual([
      { id: "evaluated", label: "평가", value: 10 },
      { id: "qualified", label: "합격", value: 2 },
      { id: "review", label: "검토 대상", value: null },
    ]);
  });

  it("plots only candidates that have both return and drawdown", () => {
    const model = candidateScatterModel([
      { id: "a", netReturn: 0.1, maxDrawdown: -0.1262, qualified: true },
      { id: "b", netReturn: null, maxDrawdown: -0.2, qualified: false },
      { id: "c", netReturn: 0.05, maxDrawdown: null, qualified: false },
    ]);
    expect(model.excluded).toBe(2);
    expect(model.points).toEqual([
      { id: "a", x: 0.1262, y: 0.1, qualified: true },
    ]);
  });

  it("does not infer a later lifecycle stage from an earlier one", () => {
    const rail = libraryLifecycleRail({
      registered: true,
      backtest: true,
      paper: null,
      liveCandidate: false,
    });
    expect(rail.map((stage) => stage.state)).toEqual([
      "complete",
      "current",
      "unavailable",
      "not_started",
    ]);
  });

  it("does not treat a saved Backtest summary as Paper recommendation evidence", () => {
    const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
    const recommendationStart = workbench.indexOf("recommendStrategyAction({");
    expect(recommendationStart).toBeGreaterThanOrEqual(0);
    expect(workbench.slice(recommendationStart, recommendationStart + 700)).toContain(
      "hasRobustnessEvidence: false",
    );
    expect(workbench).toContain("results-paper-review-disclaimer");
    expect(workbench).toContain("독립 검증이나 AI 추천을 뜻하지 않으며");
    expect(workbench).toContain("Paper 화면에서 별도 승인해야 합니다");
  });

  it("does not manufacture one Results fallback winner from a weighted score", () => {
    const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
    expect(workbench).toContain("selectResultsReviewFrontier(recommendEligible.map");
    expect(workbench).not.toContain("r * 2 - mdd + pf * 0.1 + 1");
    expect(workbench).toContain('"수익률·낙폭 검토 후보"');
    expect(workbench).toContain("단일 후보를 선택하지 않았습니다.");
    expect(workbench).toContain('"결과 라이브러리 보기"');
  });

  it("labels history counts as a ratio, not progress", () => {
    expect(historyPassShare(40, 10)).toEqual({
      widthPct: 25,
      label: "합격 10 / 평가 40",
    });
    expect(historyPassShare(null, 1)).toBeNull();
    const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
    expect(workbench).toContain("historyPassShare");
    expect(workbench).not.toContain("진행률");
  });

  it("gates empty results until the jobs request succeeds", () => {
    const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
    expect(workbench).toContain('data-testid="history-loading"');
    expect(workbench).toContain('data-testid="history-load-retry"');
    expect(workbench).toContain(
      'jobsLoadState === "ready" && !selectedJobId && resultsTab === "summary"',
    );
    expect(workbench).toContain("탐색 목록을 불러오는 중");
  });

  it("keeps customer visuals truthful and hides developer identifiers", () => {
    const panel = read(
      "components/rextora/results/CurrentResearchResultsPanel.tsx",
    );
    const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
    const css = read("components/rextora/v3/results.css");
    expect(panel).toContain('data-testid="candidate-bar-scale"');
    expect(panel).toContain("현재 표시 후보 내 상대 비교");
    expect(panel).toContain("CandidateReturnDrawdownPlot");
    expect(panel).toContain("V6QualificationFlow");
    expect(panel).toContain("customerMddLabel");
    expect(panel).not.toContain("막대 없이 숫자로 비교합니다");
    expect(panel).toContain(
      "Research paramsHash must not be sent as strategyHash",
    );
    expect(workbench).not.toContain('label: "고급"');
    expect(workbench).toContain("results-open-maintenance");
    expect(workbench).toContain("results-storage-summary");
    expect(workbench).toContain('data-testid="library-alias-tools"');
    expect(workbench).toContain("hidden data-testid=\"library-alias-tools\"");
    expect(panel).toContain("근거 더 보기");
    expect(panel).toContain("explorer-show-all");
    expect(panel).toContain("explorer-decision-mode");
    expect(panel).not.toContain("<summary>상세 분석</summary>");
    expect(panel).not.toContain("strategyHash: card.paramsHash");
    expect(panel).toContain("sourceResearchJobId");
    expect(panel).toContain("registeredStrategyId");
    expect(css).toContain("prefers-reduced-motion: reduce");
    expect(css).toContain("animation: none");
    expect(css).not.toContain("animation: infinite");
  });
});
