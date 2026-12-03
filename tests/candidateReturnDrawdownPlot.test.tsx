/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CandidateReturnDrawdownPlot } from "../components/rextora/results/CandidateReturnDrawdownPlot";

afterEach(cleanup);

describe("CandidateReturnDrawdownPlot", () => {
  it("transitions from the empty state to populated points without changing hook order", () => {
    const view = render(<CandidateReturnDrawdownPlot rows={[]} />);
    expect(screen.getByTestId("candidate-scatter-empty")).toBeTruthy();

    view.rerender(
      <CandidateReturnDrawdownPlot
        rows={[{
          id: "candidate-1",
          netReturn: 0.12,
          maxDrawdown: 0.04,
          qualified: true,
          finalRecommendable: false,
          selected: false,
          label: "후보 1",
          tradeCount: 8,
          rank: 1,
          statusLabel: "검토 대상",
        }]}
      />,
    );

    expect(screen.getByTestId("candidate-return-drawdown-plot")).toBeTruthy();
    expect(screen.queryByTestId("candidate-scatter-empty")).toBeNull();
  });
});
