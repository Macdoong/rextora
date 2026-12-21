import { describe, expect, it } from "vitest";
import { resultsEmptyCopy } from "../components/rextora/strategySearch/v5/h27ResultsPresentation";

const base = { status: "running" as const, executionActive: true, trialsAvailable: true, finalRecommendable: null };
describe("H27-C results empty state", () => {
  it("shows activity only for a confirmed running worker", () => {
    expect(resultsEmptyCopy(base)).toMatchObject({ active: true, title: "조건을 충족한 전략을 찾고 있습니다" });
    expect(resultsEmptyCopy({ ...base, executionActive: false }).active).toBe(false);
    expect(resultsEmptyCopy({ ...base, connectionLost: true }).active).toBe(false);
    expect(resultsEmptyCopy({ ...base, trialsAvailable: false }).active).toBe(false);
  });
  it.each(["queued", "paused", "pause_requested", "interrupted", "cancelled", "cancelling", "cancel_requested", "failed", "completed"] as const)(
    "%s never implies an active worker", status => expect(resultsEmptyCopy({ ...base, status }).active).toBe(false),
  );
  it("distinguishes an explicitly empty final recommendation from an unknown count", () => {
    expect(resultsEmptyCopy({ ...base, status: "completed", finalRecommendable: 0 }).title).toContain("최종 추천 후보 없이");
    expect(resultsEmptyCopy({ ...base, status: "completed" }).title).toBe("탐색이 완료되었습니다");
  });
});
