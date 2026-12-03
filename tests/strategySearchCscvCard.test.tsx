/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CompletedCscvEvidence } from "../components/rextora/strategySearch/completed/CompletedCscvEvidence";

afterEach(cleanup);

describe("CompletedCscvEvidence", () => {
  it("renders only the persisted PBO evidence and its interpretation limits", () => {
    render(
      <CompletedCscvEvidence
        evidence={{
          available: true,
          method: "cscv_compounded_net_return_v2",
          candidateCount: 12,
          partitionCount: 4,
          splitCount: 6,
          belowMedianSplitWeight: 2,
          pbo: 1 / 3,
        }}
      />,
    );
    expect(screen.getByTestId("ss-cscv-pbo").textContent).toBe("33.3%");
    expect(screen.getByText("12")).toBeTruthy();
    expect(screen.getByText(/미래 손실 확률이나 승인 기준이 아닙니다/)).toBeTruthy();
  });

  it("reports insufficient evidence with a user-facing reason instead of a fabricated value", () => {
    render(
      <CompletedCscvEvidence
        evidence={{ available: false, reason: "unverified_data_coverage" }}
      />,
    );
    expect(screen.getByText(/INSUFFICIENT_EVIDENCE/)).toBeTruthy();
    expect(screen.getByText(/캔들 데이터 범위를 확인할 수 없습니다/)).toBeTruthy();
    expect(screen.queryByTestId("ss-cscv-pbo")).toBeNull();
  });

  it("explains that CSCV partitions must have valid, consistent lengths", () => {
    render(
      <CompletedCscvEvidence
        evidence={{ available: false, reason: "invalid_partitions" }}
      />,
    );
    expect(screen.getByTestId("ss-cscv-unavailable-reason").textContent)
      .toContain("구간의 길이·연속성·시간 정렬");
    expect(screen.queryByTestId("ss-cscv-pbo")).toBeNull();
  });
});
