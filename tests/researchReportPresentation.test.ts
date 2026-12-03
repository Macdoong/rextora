import { describe, expect, it } from "vitest";
import type { AgentResponse } from "../src/lib/rextora/agent/types";
import { duplicateResearchReportTurnIds } from "../src/lib/rextora/agent/researchReportPresentation";

function response(input: {
  jobId?: string;
  recommendation?: string;
  reportVersion?: string;
} = {}): AgentResponse {
  return {
    scope: input.jobId ? { jobId: input.jobId } : {},
    facts: [
      { source: "strategy_search_jobs", labelKo: "실험 퍼널", value: "10개" },
      { source: "strategy_search_jobs", labelKo: "검증 수준", value: "불충분한 증거" },
      { source: "strategy_search_jobs", labelKo: "추천 상태", value: input.recommendation ?? "추천 없음" },
      { source: "strategy_search_jobs", labelKo: "탐색 후보 #1 · 상태", value: "검토 보류" },
    ],
    researchReport: input.reportVersion ? { version: input.reportVersion } : null,
  } as unknown as AgentResponse;
}

function turn(id: string, value: AgentResponse | null) {
  return { id, response: value };
}

describe("AI Desk duplicate research report presentation", () => {
  it("hides only earlier exact copies and retains the latest report turn", () => {
    expect(duplicateResearchReportTurnIds([
      turn("first", response({ jobId: "job-a", reportVersion: "same" })),
      turn("second", response({ jobId: "job-a", reportVersion: "same" })),
      turn("third", response({ jobId: "job-a", reportVersion: "same" })),
    ])).toEqual(new Set(["first", "second"]));
  });

  it("keeps distinct report evidence and different job reports visible", () => {
    expect(duplicateResearchReportTurnIds([
      turn("first", response({ jobId: "job-a", reportVersion: "v1" })),
      turn("changed", response({ jobId: "job-a", reportVersion: "v2" })),
      turn("other-job", response({ jobId: "job-b", reportVersion: "v1" })),
    ])).toEqual(new Set());
  });

  it("does not suppress turns without a complete saved-report identity", () => {
    const incomplete = response({ jobId: "job-a" });
    incomplete.facts = incomplete.facts.filter((fact) => fact.labelKo !== "검증 수준");
    expect(duplicateResearchReportTurnIds([
      turn("no-job", response()),
      turn("incomplete", incomplete),
      turn("loading", null),
    ])).toEqual(new Set());
  });

  it("keeps changed customer facts visible even when report JSON matches", () => {
    expect(duplicateResearchReportTurnIds([
      turn("first", response({ jobId: "job-a", reportVersion: "same" })),
      turn("changed", response({ jobId: "job-a", reportVersion: "same", recommendation: "검증 대기" })),
    ])).toEqual(new Set());
  });
});
