import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectLifecycleContext } from "../components/rextora/agent/useAgentSession";
import { operatorPageContextLifecycleContext } from "../components/rextora/shell/OperatorPageContext";

describe("Agent lifecycle context route scope", () => {
  const makeStorage = () => {
    const values = new Map<string, string>();
    return {
      clear: () => values.clear(),
      getItem: (key: string) => values.get(key) ?? null,
      removeItem: (key: string) => values.delete(key),
      setItem: (key: string, value: string) => values.set(key, String(value)),
    };
  };
  const local = makeStorage();
  const session = makeStorage();
  const location = { pathname: "/", search: "" };

  function setPath(url: string) {
    const parsed = new URL(url, "http://localhost");
    location.pathname = parsed.pathname;
    location.search = parsed.search;
  }

  beforeEach(() => {
    local.clear();
    session.clear();
    vi.stubGlobal("window", {
      location,
      localStorage: local,
      sessionStorage: session,
      history: { replaceState: (_state: unknown, _title: string, url: string) => setPath(url) },
    });
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("sessionStorage", session);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setPath("/");
  });

  it("does not leak a previous Backtest selection into the Dashboard conversation", () => {
    setPath("/dashboard?jobId=search_current");
    local.setItem("rextora.lastBacktestStrategyId", "strategy_previous");
    session.setItem("rextora.backtest.viewState", JSON.stringify({
      strategyId: "strategy_previous",
      runId: "run_previous",
      symbol: "ETHUSDT",
    }));

    expect(collectLifecycleContext()).toMatchObject({
      route: "/dashboard",
      strategyId: null,
      runId: null,
      jobId: "search_current",
      symbol: null,
    });
  });

  it("continues to use explicit and saved Backtest context on the Backtest route", () => {
    local.setItem("rextora.lastBacktestStrategyId", "strategy_saved");
    session.setItem("rextora.backtest.viewState", JSON.stringify({
      strategyId: "strategy_view",
      runId: "run_view",
      symbol: "ETHUSDT",
    }));
    setPath("/backtest");

    expect(collectLifecycleContext()).toMatchObject({
      route: "/backtest",
      strategyId: "strategy_view",
      runId: "run_view",
      symbol: "ETHUSDT",
    });

    setPath("/backtest?strategyId=strategy_explicit&runId=run_explicit");
    expect(collectLifecycleContext()).toMatchObject({
      strategyId: "strategy_explicit",
      runId: "run_explicit",
    });
  });

  it("does not attach a prior saved run to a direct strategy URL without runId", () => {
    session.setItem("rextora.backtest.viewState", JSON.stringify({
      strategyId: "strategy_previous",
      runId: "run_previous",
      symbol: "ETHUSDT",
    }));
    setPath("/backtest?strategyId=strategy_selected&symbol=BTCUSDT&timeframe=15m");

    expect(collectLifecycleContext()).toMatchObject({
      strategyId: "strategy_selected",
      runId: null,
      symbol: "BTCUSDT",
      timeframe: "15m",
    });
  });

  it("bridges the authoritative Backtest page context into subsequent AI messages", () => {
    expect(operatorPageContextLifecycleContext({
      source: "backtest",
      strategyId: "strategy_chart_authored",
      runId: "run_completed",
      symbol: "BTCUSDT",
      timeframe: "15m",
      statusLabel: "완료",
    })).toEqual({
      route: "/backtest",
      strategyId: "strategy_chart_authored",
      runId: "run_completed",
      symbol: "BTCUSDT",
      timeframe: "15m",
    });
  });

  it("keeps Paper session and research identity scoped to the Paper page", () => {
    expect(operatorPageContextLifecycleContext({
      source: "paper",
      strategyId: "strategy_paper",
      strategyLabel: "Paper strategy",
      paperSessionId: "paper_session",
      paperSessionStatus: "active",
      symbol: "ETHUSDT",
      timeframe: "1h",
      researchJobId: "research_job",
    })).toEqual({
      route: "/paper-trading",
      strategyId: "strategy_paper",
      symbol: "ETHUSDT",
      timeframe: "1h",
      paperSessionId: "paper_session",
      jobId: "research_job",
    });
  });
});
