/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPEN_EVENT } from "../components/rextora/agent/agentPersistence";
import { StrategyManagerPanel } from "../components/rextora/strategy/StrategyManagerPanel";
import { computeStrategyRevision, createStrategy } from "../src/lib/rextora/strategy/strategyStore";

describe("Strategy Manager AI follow-up research", () => {
  let strategy: ReturnType<typeof createStrategy>;
  let openEvent: CustomEvent | null;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    strategy = createStrategy({
      ownerUserId: "strategy-follow-up-owner",
      name: "Saved strategy follow-up fixture",
      strategyType: "safe_params",
    });
    openEvent = null;
    window.addEventListener(OPEN_EVENT, (event) => {
      openEvent = event as CustomEvent;
    }, { once: true });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function renderPanel(proposalOverrides: Record<string, unknown> = {}) {
    const requests: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      requests.push({ url, method, body });
      if (url === "/api/rextora/strategies") {
        return {
          ok: true,
          json: async () => ({ ok: true, data: [{ ...strategy, strategyRevision: computeStrategyRevision(strategy) }] }),
        } as Response;
      }
      const proposed = {
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        operatorPlan: { candidateBudget: 12, maxRuntimeMs: 60_000 },
        autoStart: false,
        researchBasis: {
          source: "strategy",
          strategyId: strategy.id,
          strategyHash: strategy.strategyHash,
          paramsHash: strategy.paramsHash,
        },
        ...proposalOverrides,
      };
      return {
        ok: true,
        json: async () => ({ ok: true, data: { suggestedCreateJobBody: proposed } }),
      } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<StrategyManagerPanel />);
    return requests;
  }

  it("opens AI Desk with the owner-bound source proposal without creating a Search job", async () => {
    const requests = renderPanel();
    await waitFor(() => expect(screen.getByTestId(`strategy-row-${strategy.id}`)).toBeTruthy());
    fireEvent.click(screen.getByTestId("strategy-follow-up"));

    await waitFor(() => expect(openEvent).not.toBeNull());
    expect(requests).toContainEqual({
      url: "/api/rextora/strategy-search/follow-up",
      method: "POST",
      body: { source: "strategy", strategyId: strategy.id },
    });
    expect((openEvent?.detail as { context?: unknown; query?: string })?.context).toEqual({
      route: "/strategies",
      strategyId: strategy.id,
    });
    expect((openEvent?.detail as { query?: string })?.query).toContain(strategy.strategyHash);
    expect((openEvent?.detail as { query?: string })?.query).toContain("승인하기 전에는 탐색을 생성하거나 시작하지 마세요");
    expect(requests.some((request) => request.url.includes("/api/rextora/strategy-search") && request.url !== "/api/rextora/strategy-search/follow-up")).toBe(false);
  });

  it("hands the selected strategy to the Backtest workspace without starting a run", async () => {
    const requests = renderPanel();
    await waitFor(() => expect(screen.getByRole("link", { name: "백테스트 실행" }).getAttribute("href"))
      .toBe(`/backtest?strategyId=${encodeURIComponent(strategy.id)}`));
    expect(requests.every((request) => request.method === "GET")).toBe(true);
  });

  it("fails closed on a stale strategy hash and does not open AI Desk", async () => {
    const requests = renderPanel({
      researchBasis: {
        source: "strategy",
        strategyId: strategy.id,
        strategyHash: "stale-hash",
        paramsHash: strategy.paramsHash,
      },
    });
    await waitFor(() => expect(screen.getByTestId(`strategy-row-${strategy.id}`)).toBeTruthy());
    fireEvent.click(screen.getByTestId("strategy-follow-up"));

    expect(await screen.findByText("저장된 전략의 후속 탐색 근거를 확인할 수 없습니다.")).toBeTruthy();
    expect(openEvent).toBeNull();
    expect(requests.every((request) => request.method !== "POST" || request.url.endsWith("/follow-up"))).toBe(true);
  });
});
