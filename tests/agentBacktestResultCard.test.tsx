// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AgentMessage } from "../components/rextora/agent/AgentMessage";
import type { AgentResponse } from "../src/lib/rextora/agent/types";

afterEach(() => cleanup());

function response(status: string): AgentResponse {
  return {
    intentType: "backtest_summary",
    conclusionKo: "저장된 백테스트 결과를 확인했습니다.",
    explanationKo: "",
    facts: [
      { labelKo: "최근 실행 상태", value: status, source: "backtest_store", fetchedAt: "2026-10-18T00:00:00.000Z" },
      { labelKo: "심볼", value: "BTCUSDT", source: "backtest_store", fetchedAt: "2026-10-18T00:00:00.000Z" },
      { labelKo: "타임프레임", value: "15m", source: "backtest_store", fetchedAt: "2026-10-18T00:00:00.000Z" },
      { labelKo: "총 수익률", value: "12.34%", source: "backtest_store", fetchedAt: "2026-10-18T00:00:00.000Z" },
      { labelKo: "최대 낙폭(MDD)", value: "5.67%", source: "backtest_store", fetchedAt: "2026-10-18T00:00:00.000Z" },
      { labelKo: "거래 횟수", value: "24회", source: "backtest_store", fetchedAt: "2026-10-18T00:00:00.000Z" },
      { labelKo: "수익계수", value: "1.45", source: "backtest_store", fetchedAt: "2026-10-18T00:00:00.000Z" },
      { labelKo: "전략 ID", value: "internal_strategy_123", source: "backtest_store", fetchedAt: "2026-10-18T00:00:00.000Z" },
    ],
    interpretationKo: "",
    interpretationSource: "local",
    actions: [],
    scope: { runId: "saved_run_123" },
    safetyBlocked: false,
    respondedAt: "2026-10-18T00:00:00.000Z",
  } as AgentResponse;
}

describe("AI Desk saved Backtest result card", () => {
  it("renders only persisted completed-result metrics and links to the saved run", () => {
    render(<AgentMessage query="백테스트 결과 보여줘" response={response("완료")} error={null} isLoading={false} />);

    const card = screen.getByTestId("agent-backtest-result-card");
    expect(card.textContent).toContain("BTCUSDT · 15m");
    expect(card.textContent).toContain("총 수익률12.34%");
    expect(card.textContent).toContain("최대 낙폭(MDD)5.67%");
    expect(card.textContent).toContain("거래 횟수24회");
    expect(card.textContent).toContain("수익계수1.45");
    expect(card.textContent).toContain("미래 성과, 추천 또는 Paper·Live 승인 근거가 아닙니다");
    expect(screen.getByTestId("agent-backtest-result-open").getAttribute("href"))
      .toBe("/backtest?runId=saved_run_123");
    expect(card.textContent).not.toContain("internal_strategy_123");
    expect(card.textContent).not.toContain("saved_run_123");
  });

  it("does not present failed or in-progress metrics as a completed result", () => {
    for (const status of ["실패", "진행 중", "확인 필요"]) {
      const { unmount } = render(
        <AgentMessage query="백테스트 결과 보여줘" response={response(status)} error={null} isLoading={false} />,
      );
      expect(screen.queryByTestId("agent-backtest-result-card")).toBeNull();
      unmount();
    }
  });
});
