/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArenaV2SecondaryViews } from "../components/rextora/scalpArenaV2/ArenaV2SecondaryViews";
import { createArenaSession, viewArena } from "../src/lib/rextora/scalpArena/sessionEngine";
import { newPracticeContext } from "../src/lib/rextora/scalpArena/practice";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Arena Live session journal", () => {
  it("keeps Live accounting separate and reconciles the selected owner session read-only", async () => {
    const accounting = {
      fills: [{ symbol: "BTCUSDT", positionSide: "LONG", orderId: 11, tradeId: 12, executedAt: 1_700_000_000_000, quantity: 1, price: 100, realizedPnlUsdt: 2, commissionAmount: 0.00012, commissionAsset: "BNB", maker: false, commissionUsdt: 0.072, conversion: { source: "binance-spot-aggTrades", price: 600, tradeAt: 1_700_000_000_000 } }],
      funding: [{ symbol: "BTCUSDT", transactionId: 21, tradeId: "12", time: 1_700_000_000_000, amount: -0.2, asset: "USDT", status: "attributed" as const, reason: null }],
      history: { tradesComplete: true, fundingComplete: true, withinExchangeRetention: true },
      grossRealizedPnlUsdt: 2, commissionUsdt: 0.072, fundingUsdt: -0.2, netPnlUsdt: 1.728,
      unresolvedCount: 0, unresolvedReasons: [], reconciledAt: "2026-12-04T12:01:00.000Z",
    };
    const session = { id: "owner-session-1", startedAt: "2026-12-04T12:00:00.000Z", endedAt: null, status: "active", accounting };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ data: { sessions: [session] } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ data: { session } }) });
    vi.stubGlobal("fetch", fetchMock);

    const now = 1_800_000_000_000;
    const paper = createArenaSession({ ownerUserId: "journal-paper", mode: "live_paper", now, practice: newPracticeContext("live_paper", "free_manual") });
    render(<ArenaV2SecondaryViews page="journal" view={viewArena(paper, now)} now={now} grade={null} history={[]} cue={null}
      onAct={() => undefined} onEnd={() => undefined} onStart={() => undefined} onOpenSettings={() => undefined} onRefreshHistory={() => undefined} />);

    const liveJournal = screen.getByTestId("arena-live-accounting-journal");
    fireEvent.click(liveJournal.querySelector("summary")!);
    expect(await screen.findByTestId("arena-live-accounting-session")).toBeTruthy();
    expect(liveJournal.textContent).toContain("Paper 장부와 분리");
    expect(liveJournal.textContent).toContain("수수료 결제 자산");
    expect(liveJournal.textContent).toContain("0.00012 BNB");
    expect(liveJournal.textContent).toContain("0.072 USDT 환산");
    expect(liveJournal.textContent).toContain("최종 순손익");
    expect(liveJournal.textContent).toContain("조회된 세션 이력 대사 완료");

    fireEvent.click(screen.getByRole("button", { name: "Binance 읽기 전용 기록 대사" }));
    await screen.findByText(/거래소 읽기 전용 이력을 대사했습니다/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/rextora/scalp-arena/live-session");
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({ action: "reconcile_accounting", sessionId: session.id });
  });
});
