// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { AgentLifecycleActivityFeed } from "../components/rextora/agent/AgentLifecycleActivityFeed";

function response(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("AI Desk persisted lifecycle event feed", () => {
  it("hydrates the retained tail and resumes polling after the last event cursor", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({
        ok: true,
        data: {
          events: [{
            eventId: "event-feed-1",
            type: "search.progress",
            occurredAt: "2026-10-27T00:00:01.000Z",
            status: "running",
            progress: 3,
          }],
          nextCursor: "event-feed-1",
          hasMore: false,
          olderAvailable: false,
          integrity: { status: "complete", unreadableRecords: 0, truncated: false },
        },
      }))
      .mockResolvedValueOnce(response({
        ok: true,
        data: {
          events: [{
            eventId: "event-feed-2",
            type: "search.completed",
            occurredAt: "2026-10-27T00:00:02.000Z",
            status: "completed",
            progress: 4,
          }],
          nextCursor: "event-feed-2",
          hasMore: false,
          olderAvailable: false,
          integrity: { status: "complete", unreadableRecords: 0, truncated: false },
        },
      }));
    vi.stubGlobal("fetch", fetchMock);

    render(<AgentLifecycleActivityFeed sessionId="agent_eventfeedowner01" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByText("탐색 진행 · 3회 평가 완료")).toBeTruthy();
    expect(fetchMock.mock.calls[0]?.[0]).toContain("sessionId=agent_eventfeedowner01");
    expect(fetchMock.mock.calls[0]?.[0]).not.toContain("afterEventId=");

    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByText("탐색 완료")).toBeTruthy();
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("afterEventId=event-feed-1");
    expect(screen.getByTestId("agent-lifecycle-event-list").textContent)
      .toContain("탐색 진행 · 3회 평가 완료");
  });

  it("discloses partial history and recovers from an expired cursor using the retained tail", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({
        ok: true,
        data: {
          events: [{ eventId: "old-event", type: "search.started", occurredAt: "2026-10-27T00:00:00.000Z" }],
          nextCursor: "old-event",
          hasMore: false,
          olderAvailable: true,
          integrity: { status: "complete", unreadableRecords: 0, truncated: false },
        },
      }))
      .mockResolvedValueOnce(response({ ok: false, error: "EVENT_CURSOR_EXPIRED", resetRequired: true }, 409))
      .mockResolvedValueOnce(response({
        ok: true,
        data: {
          events: [{ eventId: "retained-event", type: "paper.risk_halted", occurredAt: "2026-10-27T00:00:03.000Z" }],
          nextCursor: "retained-event",
          hasMore: false,
          olderAvailable: false,
          integrity: { status: "partial", unreadableRecords: 0, truncated: true },
        },
      }));
    vi.stubGlobal("fetch", fetchMock);

    render(<AgentLifecycleActivityFeed sessionId="agent_eventfeedowner02" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("이전 이벤트는 최근 목록 범위에 포함되지 않았습니다.")).toBeTruthy();

    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(screen.getByText("모의매매 위험 한도 중지")).toBeTruthy();
    expect(screen.getByText(/이벤트 이력이 일부 누락되었거나 보관 기간이 지나/)).toBeTruthy();
    expect(String(fetchMock.mock.calls[2]?.[0])).not.toContain("afterEventId=");
  });
});
