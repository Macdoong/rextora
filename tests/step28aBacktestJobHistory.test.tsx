// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
import { BacktestJobHistory } from "../components/rextora/backtest/BacktestJobHistory";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe("read-only backtest history", () => {
  it("shows partial and interrupted jobs without submitting or resuming", async () => {
    const fetch = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<unknown>>().mockResolvedValue({ ok: true, json: async () => ({ ok: true, data: {
      completeness: "PARTIAL", nextCursor: "cursor", observedAt: "now", items: [
        { id: "btx_fixture", status: "interrupted", strategyId: "s1", resultPresence: "NOT_LINKED", legacyMetadataIncomplete: true },
      ],
    } }) });
    vi.stubGlobal("fetch", fetch);
    render(<BacktestJobHistory />);
    expect(fetch).not.toHaveBeenCalled();
    const details = screen.getByText("백테스트 작업 이력 · 읽기 전용").parentElement as HTMLDetailsElement;
    details.open = true; fireEvent(details, new Event("toggle"));
    expect(await screen.findByText("중단")).toBeTruthy();
    expect(screen.getByText(/조회가 부분적/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "다음 페이지" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(String(fetch.mock.calls[1][0])).toContain("cursor=cursor");
    expect(fetch.mock.calls.every(([url, init]) => String(url).startsWith("/api/rextora/backtest/jobs?") && !init?.method)).toBe(true);
  });
  it("shows unavailable responses rather than claiming an empty history", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({ code: "INSPECTION_UNAVAILABLE" }) }));
    render(<BacktestJobHistory />);
    const details = screen.getByText("백테스트 작업 이력 · 읽기 전용").parentElement as HTMLDetailsElement;
    details.open = true; fireEvent(details, new Event("toggle"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText(/표시할 작업이 없습니다/)).toBeNull();
  });
});
