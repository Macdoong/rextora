// @vitest-environment jsdom
import { Fragment, createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ResearchCandidateReviewAction,
  ResearchCandidateReviewProvider,
} from "../components/rextora/agent/ResearchCandidateReviewAction";

const REVIEW_TOKEN = `cr1_${"A".repeat(43)}`;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AI Desk candidate review controls", () => {
  it("loads all dispositions once for the report and persists a reversible review-only exclusion", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: { dispositions: [] } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true,
        data: { dispositions: [{ rank: 1, reviewToken: REVIEW_TOKEN, disposition: "excluded_from_review", updatedAt: "2026-10-17T00:00:00.000Z" }] },
      }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    render(createElement(
      ResearchCandidateReviewProvider,
      { jobId: "job-1" },
      createElement(Fragment, null,
        createElement(ResearchCandidateReviewAction, { rank: 1, reviewToken: REVIEW_TOKEN }),
        createElement(ResearchCandidateReviewAction, { rank: 2, reviewToken: "b".repeat(64) }),
      ),
    ));

    await screen.findAllByRole("button", { name: "후보 1 내 검토에서 제외" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText("Search 순위·추천 자격·저장 증거는 변경되지 않습니다.")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "후보 1 내 검토에서 제외" }));
    await screen.findByText("사용자가 검토에서 제외");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ reviewToken: REVIEW_TOKEN, disposition: "excluded_from_review" }),
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "후보 1 검토 제외 취소" })).toBeTruthy());
  });

  it("shows a failed save without claiming that the decision was recorded and permits retry", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: { dispositions: [] } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: "저장 실패" }), { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true,
        data: { dispositions: [{ rank: 1, reviewToken: REVIEW_TOKEN, disposition: "excluded_from_review", updatedAt: "2026-10-17T00:00:00.000Z" }] },
      }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    render(createElement(
      ResearchCandidateReviewProvider,
      { jobId: "job-1" },
      createElement(ResearchCandidateReviewAction, { rank: 1, reviewToken: REVIEW_TOKEN }),
    ));

    fireEvent.click(await screen.findByRole("button", { name: "후보 1 내 검토에서 제외" }));
    await screen.findByRole("alert");
    expect(screen.queryByText("사용자가 검토에서 제외")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "후보 1 내 검토에서 제외" }));
    await screen.findByText("사용자가 검토에서 제외");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

