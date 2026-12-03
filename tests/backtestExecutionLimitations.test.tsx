/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BacktestExecutionLimitations } from "@/components/rextora/backtest/operator/BacktestExecutionLimitations";

afterEach(cleanup);

describe("Backtest condition input limitations", () => {
  it("explains unavailable market inputs instead of presenting an unexplained no-signal result", () => {
    render(
      <BacktestExecutionLimitations
        limitations={[
          "거래대금 순위 조건에 필요한 동일 시점의 종목별 거래대금 순위 데이터가 없습니다.",
          "스프레드 조건에 필요한 해당 시점의 매수·매도 호가 데이터가 없습니다.",
        ]}
      />,
    );

    expect(screen.getByTestId("backtest-condition-context-warning")).toBeTruthy();
    expect(screen.getByText(/일부 전략 조건을 평가할 시장 데이터가 없습니다/)).toBeTruthy();
    expect(screen.getByText(/종목별 거래대금 순위 데이터가 없습니다/)).toBeTruthy();
    expect(screen.getByText(/매수·매도 호가 데이터가 없습니다/)).toBeTruthy();
    expect(screen.getByText(/신호를 통과시키지 않았습니다/)).toBeTruthy();
  });

  it("renders nothing when every required input was available", () => {
    const { container } = render(<BacktestExecutionLimitations limitations={[]} />);
    expect(container.firstChild).toBeNull();
  });
});
