/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QualifiedResultsPanel } from "../components/rextora/strategySearch/QualifiedResultsPanel";

afterEach(cleanup);

describe("registered Search candidate handoff", () => {
  it("opens the exact saved strategy in Backtest preparation without starting a run", () => {
    render(
      <QualifiedResultsPanel
        items={[{
          key: "registered-candidate",
          name: "Saved candidate",
          strategyType: "condition_builder",
          market: "BTCUSDT",
          timeframe: "15m",
          trades: 24,
          winRate: 0.58,
          totalReturn: 0.12,
          mdd: -0.08,
          sharpe: null,
          score: 0.8,
          status: "completed",
          registrationState: "registered",
          createdAt: null,
          strategyId: "strategy / exact-id",
          iteration: 7,
          jobId: "search-job-exact-id",
          finalPass: true,
          stressPass: true,
          jitterPass: true,
          params: null,
        }]}
        onRegister={vi.fn()}
      />,
    );

    const backtestLink = screen.getByRole("link", { name: "백테스트 준비" });
    expect(backtestLink.getAttribute("href")).toBe(
      "/backtest?strategyId=strategy%20%2F%20exact-id",
    );
    expect(screen.queryByRole("link", { name: "전략 열기" })).toBeNull();
    expect(screen.getByText("이미 등록됨")).toBeTruthy();
  });
});
