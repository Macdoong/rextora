// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import AiCandidatesPage from "../app/ai-candidates/page";

function response(data: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => data } as Response;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("stored AI research candidates", () => {
  it("keeps valid candidates when another job's summary fails and the page has a continuation", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("readOnlyPage=1")) return response({ ok: true, data: {
        jobs: [{ id: "good", status: "completed", symbols: ["BTCUSDT"], timeframe: "15m" },
          { id: "unavailable", status: "completed", symbols: ["ETHUSDT"], timeframe: "15m" }], nextCursor: "next",
      } });
      if (url.includes("unavailable")) throw new Error("isolated network failure");
      return response({ ok: true, data: { jobId: "good", resultsProjection: { status: "complete" }, top10: [{
        candidateId: "candidate-good", sourceResearchJobId: "good", readableName: "유효 후보", symbol: "BTCUSDT", timeframe: "15m",
      }] } });
    }));
    render(<AiCandidatesPage />);
    expect((await screen.findByTestId("ai-research-candidates")).textContent).toContain("유효 후보");
    expect(screen.getByRole("status").textContent).toContain("완전하지 않을 수 있습니다");
  });
  it("renders canonical candidates from owner-authenticated result projections", async () => {
    const jobId = "search_682251f1-5eba-189f-ea7c-39e3516d48f5";
    const candidate = {
      candidateId: "candidate_00001857",
      sourceResearchJobId: jobId,
      readableName: "변동성 돌파 · 공격형",
      displayAlias: "변동성 돌파 · 공격형",
      strategyFamily: "volatility_breakout",
      symbols: ["BTCUSDT"],
      symbol: "BTCUSDT",
      timeframe: "15m",
      netReturn: 1.201314,
      maxDrawdown: -0.083963,
      profitFactor: 2.9835,
      tradeCount: 73,
      recommendable: true,
      finalRecommendable: true,
      eligibilityStatus: "최종 추천 가능",
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("readOnlyPage=1")) {
        return response({ ok: true, data: { jobs: [{ id: jobId, status: "completed", searchName: "저장 연구", symbols: ["BTCUSDT"], timeframe: "15m" }], nextCursor: null } });
      }
      if (url.endsWith("/results-summary")) {
        return response({ ok: true, data: { jobId, top10: [candidate], resultsProjection: { status: "complete" } } });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<AiCandidatesPage />);
    const table = await screen.findByTestId("ai-research-candidates");
    expect(table.textContent).toContain("candidate_00001857");
    expect(table.textContent).toContain("변동성 돌파 · 공격형");
    expect(table.textContent).toContain("BTCUSDT · 15m");
    expect(table.textContent).toContain("120.13%");
    expect(table.textContent).toContain("-8.40%");
    expect(table.textContent).toContain("2.98");
    expect(table.textContent).toContain("73");
    expect(table.textContent).toContain(jobId);
    expect(table.textContent).toContain("최종 추천 가능");
    expect(fetchMock.mock.calls.every(([, init]) => (init as RequestInit | undefined)?.credentials === "same-origin")).toBe(true);
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/api/rextora/candidates"))).toBe(false);
  });

  it("shows a genuine empty state when the authenticated research list is empty", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ ok: true, data: { jobs: [], nextCursor: null } })));

    render(<AiCandidatesPage />);
    expect(await screen.findByText("저장된 연구 후보가 없습니다.")).toBeTruthy();
  });

  it("does not call unavailable projections an empty production candidate list", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("readOnlyPage=1")) {
        return response({ ok: true, data: { jobs: [{ id: "search_no_projection", status: "completed", symbols: ["BTCUSDT"], timeframe: "15m" }], nextCursor: null } });
      }
      return response({ ok: true, data: {
        jobId: "search_no_projection",
        top10: [],
        resultsProjection: { status: "unavailable" },
      } });
    }));

    render(<AiCandidatesPage />);
    expect(await screen.findByText("저장된 후보를 확인할 수 없습니다.")).toBeTruthy();
    expect(screen.queryByText("저장된 연구 후보가 없습니다.")).toBeNull();
  });

  it("marks partial projections incomplete and does not label their candidates final", async () => {
    const jobId = "search_partial_projection";
    const candidate = {
      candidateId: "candidate_partial",
      sourceResearchJobId: jobId,
      readableName: "부분 결과 후보",
      strategyFamily: "volatility_breakout",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      netReturn: 0.1,
      maxDrawdown: -0.02,
      profitFactor: 1.8,
      tradeCount: 24,
      recommendable: true,
      finalRecommendable: true,
      eligibilityStatus: "최종 추천 가능",
    };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("readOnlyPage=1")) {
        return response({ ok: true, data: { jobs: [{ id: jobId, status: "completed", symbols: ["BTCUSDT"], timeframe: "15m" }], nextCursor: null } });
      }
      return response({ ok: true, data: { jobId, top10: [candidate], resultsProjection: { status: "partial" } } });
    }));

    render(<AiCandidatesPage />);
    const table = await screen.findByTestId("ai-research-candidates");
    expect(screen.getByRole("status").textContent).toContain("완전하지 않을 수 있습니다");
    expect(table.textContent).toContain("결과 일부만 확인");
    expect(table.textContent).not.toContain("최종 추천 가능");
  });

  it("treats mismatched candidate provenance as unverified instead of an empty result", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("readOnlyPage=1")) {
        return response({ ok: true, data: { jobs: [{ id: "search_owner_job", status: "completed", symbols: ["BTCUSDT"], timeframe: "15m" }], nextCursor: null } });
      }
      return response({ ok: true, data: {
        jobId: "search_owner_job",
        top10: [{ candidateId: "candidate_foreign_job", sourceResearchJobId: "search_other_job" }],
        resultsProjection: { status: "complete" },
      } });
    }));

    render(<AiCandidatesPage />);
    expect(await screen.findByText("저장된 후보를 확인할 수 없습니다.")).toBeTruthy();
    expect(screen.queryByText("저장된 연구 후보가 없습니다.")).toBeNull();
  });

  it("keeps a loading state while the authenticated research request is pending", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));

    render(<AiCandidatesPage />);
    expect(screen.getByTestId("loading-state")).toBeTruthy();
  });

  it("shows a request error instead of an empty candidate state", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ ok: false }, false, 503)));

    render(<AiCandidatesPage />);
    expect(await screen.findByTestId("error-state")).toBeTruthy();
    expect(screen.queryByText("저장된 연구 후보가 없습니다.")).toBeNull();
  });
});
