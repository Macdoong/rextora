import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildHighlightBacktestHref,
  syncResultsJobIdSearchParam,
} from "../components/rextora/results/resultsJobUrl";
import { resolveHighlightSourceResearchJobId } from "../components/rextora/results/libraryFilterUtils";

function read(rel: string): string {
  return fs.readFileSync(path.join(process.cwd(), rel), "utf8");
}

describe("results redesign presentation contracts", () => {
  const panel = read("components/rextora/results/CurrentResearchResultsPanel.tsx");
  const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
  const css = read("components/rextora/v3/results.css");

  it("keeps job deep link, provenance, and strategyHash separation", () => {
    expect(workbench).toContain("selectResearchJobForView");
    expect(workbench).toContain("syncResultsJobIdSearchParam");
    expect(workbench).toContain('searchParams.get("jobId")');
    expect(workbench).toContain('searchParams.delete("jobId")');
    expect(workbench).toContain("buildHighlightBacktestHref");
    expect(panel).toContain("registeredStrategyId");
    expect(panel).toContain("sourceTrialIteration");
    expect(panel).toContain("sourceResearchJobId");
    expect(panel).toContain("Research paramsHash must not be sent as strategyHash");
    expect(panel).not.toContain("jobs[0]");
    const older = resolveHighlightSourceResearchJobId(undefined, "older_job");
    expect(older).toBe("older_job");
    const href = buildHighlightBacktestHref(
      { id: "s1", description: "sourceResearchJobId=older_job" },
      "newer_job",
    );
    expect(href).toContain("sourceResearchJobId=older_job");
    expect(href).not.toContain("strategyHash=");
    const next = syncResultsJobIdSearchParam(
      "https://app.example/results?jobId=A&tab=history",
      "B",
    );
    expect(next).toContain("jobId=B");
    expect(next).toContain("tab=history");
  });

  it("uses one contextual candidate action and secondary filters", () => {
    expect(panel).toContain('data-testid="candidate-action-area"');
    expect(panel).toContain("setPickedCandidateKey");
    expect(panel).toContain("전략 등록 후 백테스트");
    expect(panel).toContain("registerThenBacktest");
    expect(panel).toContain("promoteOne");
    expect(panel).toContain('data-testid="explorer-extra-filters"');
    expect(panel).toContain("추가 필터");
    expect(panel).toContain("RowDetail");
    expect(panel).toContain("후보 비교");
  });

  it("keeps responsive touch, reduced motion, and avoids fake progress", () => {
    expect(css).toContain("min-height: 44px");
    expect(css).toContain("prefers-reduced-motion: reduce");
    expect(css).toContain("padding-bottom: calc(108px + env(safe-area-inset-bottom))");
    expect(css).toContain("--rextora-fab-end-gutter");
    expect(css).toContain("animation: v3-res-enter 200ms ease");
    expect(css).not.toContain("animation: infinite");
    expect(css).toContain("animation: none");
    expect(panel).not.toContain("완료율");
    expect(panel).not.toContain("progressPercent");
    expect(workbench).not.toContain("완료율");
  });
});
