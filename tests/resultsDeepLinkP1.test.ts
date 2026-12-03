import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveHighlightSourceResearchJobId } from "../components/rextora/results/libraryFilterUtils";
import {
  buildResearchCandidateEvidenceHref,
  buildHighlightBacktestHref,
  parseCandidateIterationSearchParam,
  parseCandidateReviewTokenSearchParam,
  syncResultsJobIdSearchParam,
} from "../components/rextora/results/resultsJobUrl";

const repoRoot = path.resolve(import.meta.dirname, "..");

function read(rel: string): string {
  return fs.readFileSync(path.join(repoRoot, rel), "utf8");
}

describe("results P1 deep-link regressions", () => {
  it("opens a candidate by opaque review identity, never report rank or raw iteration", () => {
    const token = `cr1_${"a".repeat(43)}`;
    expect(buildResearchCandidateEvidenceHref("job/a", token)).toBe(
      `/results?jobId=job%2Fa&candidateReviewToken=${token}`,
    );
    expect(buildResearchCandidateEvidenceHref("job-a", "invalid")).toBeNull();
    expect(parseCandidateReviewTokenSearchParam(token)).toBe(token);
    expect(parseCandidateReviewTokenSearchParam("candidate-1")).toBeNull();
    expect(parseCandidateIterationSearchParam("17")).toBe(17);
    expect(parseCandidateIterationSearchParam("0")).toBeNull();
    expect(parseCandidateIterationSearchParam("1.5")).toBeNull();
    expect(parseCandidateIterationSearchParam("-1")).toBeNull();
    expect(parseCandidateIterationSearchParam("abc")).toBeNull();

    const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
    const panel = read("components/rextora/results/CurrentResearchResultsPanel.tsx");
    expect(workbench).toContain('searchParams.get("candidateIteration")');
    expect(workbench).toContain('searchParams.get("candidateReviewToken")');
    expect(workbench).toContain('candidateIteration == null && candidateReviewToken == null ? "summary" : "explorer"');
    expect(panel).toContain("card.iteration === activeRecDetail");
    expect(panel).toContain("card.reviewToken === props.candidateReviewToken");
  });

  it("A: highlight source job uses provenance or selected job, not jobs[0]", () => {
    const desc =
      "sourceResearchJobId=job_from_desc searchFamily=volatility_breakout";
    expect(resolveHighlightSourceResearchJobId(desc, "newer_job")).toBe(
      "job_from_desc",
    );
    expect(resolveHighlightSourceResearchJobId(undefined, "older_job")).toBe(
      "older_job",
    );
    expect(resolveHighlightSourceResearchJobId(undefined, null)).toBe("");

    const href = buildHighlightBacktestHref(
      {
        id: "strat_1",
        description: undefined,
        symbols: ["ETHUSDT"],
        timeframe: "1h",
        strategyHash: "canonical_hash",
      },
      "older_job",
    );
    expect(href).toContain("sourceResearchJobId=older_job");
    expect(href).not.toContain("newer_job");
    expect(href).toContain("strategyHash=canonical_hash");
    expect(href).not.toContain("paramsHash");

    const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
    expect(workbench).not.toContain("jobs[0]?.id ?? \"\")}`");
    expect(workbench).not.toMatch(
      /sourceResearchJobId=\$\{encodeURIComponent\(jobs\[0\]/,
    );
    expect(workbench).toContain("buildHighlightBacktestHref");
  });

  it("A: does not send research paramsHash as strategyHash when strategyHash absent", () => {
    const href = buildHighlightBacktestHref(
      {
        id: "strat_2",
        description: "sourceResearchJobId=job_a",
      },
      "job_b",
    );
    expect(href).toContain("sourceResearchJobId=job_a");
    expect(href).not.toContain("strategyHash=");
  });

  it("B: history selection syncs jobId query param and preserves unrelated params", () => {
    const next = syncResultsJobIdSearchParam(
      "https://app.example/results?jobId=job_a&candidateIteration=17&candidateReviewToken=cr1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&demo=1&tab=history",
      "job_b",
    );
    expect(next).toBe("/results?jobId=job_b&demo=1&tab=history");

    const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
    expect(workbench).toContain("selectResearchJobForView");
    expect(workbench).toContain("syncResultsJobIdSearchParam");
    expect(workbench).toContain("searchParams.delete(\"jobId\")");
  });

  it("B: reload resolution still prefers URL jobId when override unset", () => {
    const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
    expect(workbench).toContain('searchParams.get("jobId")');
    expect(workbench).toContain("retainSelectedResearchJobId");
    expect(workbench).toContain("jobIdFromUrl");
  });

  it("C: candidate explorer backtest handoff unchanged", () => {
    const panel = read(
      "components/rextora/results/CurrentResearchResultsPanel.tsx",
    );
    expect(panel).toContain("Research paramsHash must not be sent as strategyHash");
    expect(panel).toContain("sourceTrialIteration");
    expect(panel).toContain("registeredStrategyId");
  });
});
