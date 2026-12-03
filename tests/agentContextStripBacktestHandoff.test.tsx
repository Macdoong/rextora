// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AgentContextStrip } from "../components/rextora/agent/AgentContextStrip";
import {
  OperatorPageContextProvider,
  useSetOperatorPageContext,
} from "../components/rextora/shell/OperatorPageContext";
import { OPEN_EVENT } from "../components/rextora/agent/agentPersistence";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function BacktestContextFixture() {
  useSetOperatorPageContext({
    source: "backtest",
    strategyId: "strategy_owned_1",
    strategyLabel: "Owned strategy",
    runId: "bt_selected_saved_run",
    runLabel: "저장된 실행 결과",
    symbol: "BTCUSDT",
    timeframe: "15m",
    statusLabel: "완료",
  });
  return null;
}

describe("AI context strip Backtest follow-up handoff", () => {
  it("keeps exact-run evidence review read-only", async () => {
    const events: CustomEvent[] = [];
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        data: {
          suggestedCreateJobBody: {
            symbols: ["BTCUSDT"],
            timeframe: "15m",
            operatorPlan: { searchName: "followup_backtest" },
            dataRef: { source: "binance_historical" },
            researchBasis: { source: "backtest", backtestRunId: "bt_selected_saved_run" },
          },
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const onOpen = (event: Event) => events.push(event as CustomEvent);
    window.addEventListener(OPEN_EVENT, onOpen);
    try {
      render(
        <OperatorPageContextProvider>
          <BacktestContextFixture />
          <AgentContextStrip pageLabelKo="백테스트" />
        </OperatorPageContextProvider>,
      );
      const action = await screen.findByTestId("agent-context-strip-open");
      await waitFor(() => expect(action.textContent).toContain("백테스트 분석"));
      fireEvent.click(action);

      await waitFor(() => expect(events).toHaveLength(1));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith("/api/rextora/strategy-search/follow-up", expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          source: "backtest",
          backtestRunId: "bt_selected_saved_run",
          strategyId: "strategy_owned_1",
        }),
      }));
      expect(events[0]?.detail).toMatchObject({
        query: expect.stringContaining("함께 받은 검색안의 심볼·기간·예산 가정도 짚어줘"),
        context: {
          route: "/backtest",
          strategyId: "strategy_owned_1",
          runId: "bt_selected_saved_run",
          symbol: "BTCUSDT",
          timeframe: "15m",
        },
      });
      expect(events[0]?.detail.query).toContain('"backtestRunId":"bt_selected_saved_run"');
      expect(events[0]?.detail.query).toContain("근거와 결과를 설명해줘");
    } finally {
      window.removeEventListener(OPEN_EVENT, onOpen);
    }
  });

  it("opens an explicit exact-run follow-up plan request without creating or starting Search", async () => {
    const events: CustomEvent[] = [];
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        data: {
          suggestedCreateJobBody: {
            symbols: ["BTCUSDT"],
            timeframe: "15m",
            operatorPlan: { searchName: "followup_backtest" },
            dataRef: { source: "binance_historical" },
            researchBasis: { source: "backtest", backtestRunId: "bt_selected_saved_run" },
          },
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const onOpen = (event: Event) => events.push(event as CustomEvent);
    window.addEventListener(OPEN_EVENT, onOpen);
    try {
      render(
        <OperatorPageContextProvider>
          <BacktestContextFixture />
          <AgentContextStrip pageLabelKo="백테스트" />
        </OperatorPageContextProvider>,
      );
      fireEvent.click(await screen.findByTestId("agent-context-strip-backtest-plan"));

      await waitFor(() => expect(events).toHaveLength(1));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith("/api/rextora/strategy-search/follow-up", expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          source: "backtest",
          backtestRunId: "bt_selected_saved_run",
          strategyId: "strategy_owned_1",
        }),
      }));
      expect(events[0]?.detail).toMatchObject({
        query: expect.stringContaining("후속 탐색 계획을 준비해줘"),
        context: {
          route: "/backtest",
          strategyId: "strategy_owned_1",
          runId: "bt_selected_saved_run",
        },
      });
      expect(events[0]?.detail.query).toContain("승인 전에는 탐색을 생성하거나 시작하지 마");
      expect(events[0]?.detail.query).not.toContain('"backtestRunId":"bt_selected_saved_run"');
      expect(fetchMock.mock.calls.some(([url]) =>
        typeof url === "string" && /\/api\/rextora\/strategy-search(?:\/[^/]+\/start)?$/.test(url),
      )).toBe(false);
    } finally {
      window.removeEventListener(OPEN_EVENT, onOpen);
    }
  });
});
