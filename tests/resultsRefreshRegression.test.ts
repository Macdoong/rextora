import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  sanitizeCustomerVisibleText,
} from "../components/rextora/results/resultsCustomerCopy";
import { customerEvidenceLines } from "../components/rextora/results/resultsCustomerCopy";
import {
  shouldSetFullPageLoadOnFetch,
  shouldShowInitialSummaryLoading,
} from "../components/rextora/results/resultsSummaryLoad";

const root = process.cwd();

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

describe("results summary refresh regression", () => {
  it("shows full-page loading only when no successful summary exists", () => {
    expect(shouldShowInitialSummaryLoading(true, false)).toBe(true);
    expect(shouldShowInitialSummaryLoading(true, true)).toBe(false);
    expect(shouldShowInitialSummaryLoading(false, false)).toBe(false);
  });

  it("does not arm full-page load flag when refreshing with existing data", () => {
    expect(shouldSetFullPageLoadOnFetch(false)).toBe(true);
    expect(shouldSetFullPageLoadOnFetch(true)).toBe(false);
  });

  it("does not unmount the summary panel when a job is already selected", () => {
    const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
    expect(workbench).toContain("selectedJobId == null");
    expect(workbench).toContain("current-research-parent-loading");
  });

  it("keeps prior summary mounted during refresh in the panel source", () => {
    const panel = read("components/rextora/results/CurrentResearchResultsPanel.tsx");
    expect(panel).toContain("shouldShowInitialSummaryLoading");
    expect(panel).toContain("shouldSetFullPageLoadOnFetch");
    expect(panel).toContain("committedSummaryRef");
    expect(panel).not.toContain("scopedJobId");
    expect(panel).toContain('data-testid="results-summary-refresh-error"');
    expect(panel).toContain('data-testid="results-summary-refresh-retry"');
    expect(panel).not.toMatch(
      /setSummary\(null\)[\s\S]{0,80}refreshNonce/,
    );
  });

  it("surfaces refresh failure without replacing successful summary copy path", () => {
    const panel = read("components/rextora/results/CurrentResearchResultsPanel.tsx");
    expect(panel).toContain("onRefreshError");
    expect(panel).toContain("hasCommittedForJob");
  });
});

describe("results customer evidence suffix", () => {
  it("strips opaque discriminator suffixes from evidence lines", () => {
    const raw = "견고한 수익 구조 · O82";
    expect(sanitizeCustomerVisibleText(raw)).toBe("견고한 수익 구조");
    const lines = customerEvidenceLines([raw, "주의: 낙폭 24%"], 3);
    expect(lines.join(" ")).not.toMatch(/O82/);
  });
});

describe("results history navigation", () => {
  it("keeps distinct view vs strategy-search actions", () => {
    const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
    expect(workbench).toContain("이번 탐색으로 보기");
    expect(workbench).toContain("전략 탐색 화면");
    expect(workbench).toContain("open-strategy-search-");
    expect(workbench).not.toContain(">탐색 화면<");
  });

  it("isolates bulk management behind 일괄 관리", () => {
    const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
    expect(workbench).toContain('data-testid="history-bulk-management"');
    expect(workbench).toContain("일괄 관리");
    expect(workbench).toContain('data-testid="history-browse-toolbar"');
  });
});

describe("results explorer default open", () => {
  it("routes the candidate tab to the comparison surface", () => {
    const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
    expect(workbench).toContain('section: "results-raw-candidates"');
  });

  it("opens candidate comparison by default on explorer presentation", () => {
    const panel = read("components/rextora/results/CurrentResearchResultsPanel.tsx");
    expect(panel).toContain('className="rx-comparison"');
    expect(panel).not.toContain('className="rx-comparison"\n          open=');
    expect(panel).toContain('data-testid="results-candidate-comparison-details"');
  });
});

describe("results shell technical header", () => {
  it("hides 기술 정보 from the /results customer shell", () => {
    const bar = read("components/rextora/shell/ContextBar.tsx");
    expect(bar).toContain("hideTechnicalShell");
    expect(bar).toContain('pathname === "/results"');
    expect(bar).toContain("OPERATOR_LABEL.technicalDetail");
  });
});

describe("results library lifecycle rail", () => {
  it("renders lifecycle as a non-interactive status rail", () => {
    const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
    expect(workbench).toContain("v3-res-lifecycle-rail");
    expect(workbench).toContain("v3-res-lifecycle-dot");
    const css = read("components/rextora/v3/results.css");
    expect(css).toContain(".v3-res-lifecycle-step");
    expect(css).toContain("pointer-events: none");
  });
});

describe("results summary backtest CTA", () => {
  it("only exposes backtest prep when the card is registered", () => {
    const panel = read("components/rextora/results/CurrentResearchResultsPanel.tsx");
    expect(panel).toContain("primaryCard && isRegisteredCard(primaryCard)");
    expect(panel).not.toMatch(
      /primaryCard\.recommendable \|\| primaryCard\.finalRecommendable/,
    );
  });
});
