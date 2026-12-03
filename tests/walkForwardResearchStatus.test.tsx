// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { WalkForwardResearchStatus } from "../components/rextora/agent/WalkForwardResearchStatus";

function response(data: unknown, ok = true) {
  return { ok, json: async () => ({ ok, data }) };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AI Desk walk-forward evidence status", () => {
  it("does not show a card or fabricate validation when the job has no saved protocol", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({ protocol: null, state: null, canResume: true }));
    vi.stubGlobal("fetch", fetchMock);
    render(<WalkForwardResearchStatus jobId="search_visible" />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(screen.queryByTestId("agent-walk-forward-status")).toBeNull();
    expect(screen.queryByText(/추천/)).toBeNull();
  });

  it("shows persisted fold states and only offers an explicit authorized resume action", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({
        protocol: { protocolId: "walk_forward_0123456789abcdefabcd", folds: [{ id: "fold-1" }, { id: "fold-2" }] },
        state: {
          status: "running",
          recommendationEligible: false,
          folds: [
            { foldId: "fold-1", status: "evaluated", sampleSufficient: true, riskCriteriaPassed: true },
            { foldId: "fold-2", status: "searching", sampleSufficient: null, riskCriteriaPassed: null },
          ],
        },
        canResume: true,
      }))
      .mockResolvedValueOnce(response({ protocolId: "walk_forward_0123456789abcdefabcd", alreadyRunning: true }))
      .mockResolvedValueOnce(response({
        protocol: { protocolId: "walk_forward_0123456789abcdefabcd", folds: [{ id: "fold-1" }, { id: "fold-2" }] },
        state: {
          status: "running",
          recommendationEligible: false,
          folds: [
            { foldId: "fold-1", status: "evaluated", sampleSufficient: true, riskCriteriaPassed: true },
            { foldId: "fold-2", status: "evaluating", sampleSufficient: null, riskCriteriaPassed: null },
          ],
        },
        canResume: true,
      }));
    vi.stubGlobal("fetch", fetchMock);
    render(<WalkForwardResearchStatus jobId="search_visible" />);

    expect(await screen.findByTestId("agent-walk-forward-status")).toBeTruthy();
    expect(screen.getByText("평가 완료")).toBeTruthy();
    expect(screen.getByText("탐색 중")).toBeTruthy();
    expect(screen.getByText(/추천 자격 없음/)).toBeTruthy();
    expect(screen.queryByText(/수익률|낙폭|성공률|승률/)).toBeNull();

    fireEvent.click(screen.getByTestId("agent-walk-forward-resume"));
    expect(await screen.findByText("검증 중")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ protocolId: "walk_forward_0123456789abcdefabcd" }),
    });
  });

  it("does not expose the resume action without research permission", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response({
      protocol: { protocolId: "walk_forward_0123456789abcdefabcd", folds: [{ id: "fold-1" }] },
      state: { status: "running", recommendationEligible: false, folds: [{ foldId: "fold-1", status: "searching", sampleSufficient: null, riskCriteriaPassed: null }] },
      canResume: false,
    })));
    render(<WalkForwardResearchStatus jobId="search_visible" />);

    expect(await screen.findByTestId("agent-walk-forward-status")).toBeTruthy();
    expect(screen.queryByTestId("agent-walk-forward-resume")).toBeNull();
  });
});
