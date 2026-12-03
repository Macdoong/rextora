/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HeldOutValidationPanel } from "@/components/rextora/strategySearch/completed/HeldOutValidationPanel";
import type { StrategySearchJobDetail } from "@/components/rextora/strategySearch/types";

const reservation = {
  symbols: ["BTCUSDT"], timeframe: "15m",
  fromUtc: "2026-01-01T00:00:00.000Z", toUtc: "2026-01-02T00:00:00.000Z",
  windows: [{
    id: "heldout-validation",
    label: "독립 검증 구간",
    fromUtc: "2026-01-01T00:00:00.000Z",
    toUtc: "2026-01-02T00:00:00.000Z",
  }],
};

const result = {
  schemaVersion: 1,
  jobId: "search_12345678",
  status: "evaluated" as const,
  recommendationEligible: false as const,
  candidateFrozenAt: "2026-01-03T00:00:00.000Z",
  candidate: { candidateId: "candidate_a", iteration: 4, paramsHash: "hash" },
  holdoutEvidence: [],
  sampleSufficient: true,
  minimumTradesPerSymbol: 10,
  evaluation: {
    windows: [{
      window: { id: "heldout-validation", label: "독립 검증 구간" },
      symbol: "BTCUSDT", metrics: {
      totalReturn: 0.1, mdd: -0.05, trades: 12, winRate: 0.5, profitFactor: 1.5,
    } }],
  },
};

function job(overrides: Record<string, unknown> = {}) {
  return {
    id: "search_12345678",
    rankingGroups: [{
      rankingCompatibilityGroup: "safe_execution_price_v1",
      bestPassedCandidate: {
        candidateId: "candidate_a", iteration: 4, paramsHash: "hash", score: 0.5, passed: true,
      },
    }],
    ...overrides,
  } as unknown as StrategySearchJobDetail;
}

function envelope(data: unknown) {
  return new Response(JSON.stringify({ ok: true, data }), { status: 200 });
}

describe("completed held-out validation interaction", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("offers only qualified persisted champions and runs one explicit independent-validation request", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ reservation, result: null }))
      .mockResolvedValueOnce(envelope(result));
    vi.stubGlobal("fetch", fetchMock);
    render(<HeldOutValidationPanel job={job()} />);

    await screen.findByText(/2026/);
    expect(screen.getByText(/이 구간은 탐색 점수·순위·통과 판정에 포함되지 않습니다/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("ss-heldout-candidate"));
    expect(screen.getByTestId("ss-heldout-run").hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByTestId("ss-heldout-run"));

    await screen.findByTestId("ss-heldout-result");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: "POST" });
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      candidateId: "candidate_a", iteration: 4,
    });
    expect(screen.getByText(/추천 적격: 아니요/)).toBeTruthy();
    expect(screen.getByText(/수익률 10\.00%/)).toBeTruthy();
  });

  it("does not permit validation when there is no qualified champion", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(envelope({ reservation, result: null }));
    vi.stubGlobal("fetch", fetchMock);
    render(<HeldOutValidationPanel job={job({ rankingGroups: [{ bestPassedCandidate: null }] })} />);

    await screen.findByText("독립 검증 요건을 충족한 후보가 없어 실행할 수 없습니다.");
    expect(screen.getByTestId("ss-heldout-run").hasAttribute("disabled")).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("freezes an explicitly selected qualified candidate set and presents only comparison evidence", async () => {
    const candidateSetResult = {
      jobId: "search_12345678",
      status: "completed" as const,
      recommendationEligible: false as const,
      rankingCompatibilityGroup: "safe_execution_price_v1",
      candidates: [
        { rank: 1, status: "evaluated" as const, sampleSufficient: true, evaluatedWindows: [{
          windowLabel: "독립 검증 구간", symbol: "BTCUSDT", timeframe: "15m", tradeCount: 20,
          totalReturn: 0.08, mdd: -0.04, profitFactor: 1.4,
        }] },
        { rank: 2, status: "insufficient_evidence" as const, sampleSufficient: false, evaluatedWindows: [] },
      ],
      holdoutEvidence: [],
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ reservation, result: null, candidateSetResult: null }))
      .mockResolvedValueOnce(envelope(candidateSetResult));
    vi.stubGlobal("fetch", fetchMock);
    render(<HeldOutValidationPanel
      job={job()}
      candidates={[
        { candidateId: "candidate_a", iteration: 4, paramsHash: "hash_a", finalRecommendable: true },
        { candidateId: "candidate_b", iteration: 7, paramsHash: "hash_b", finalRecommendable: true },
        { candidateId: "candidate_c", iteration: 9, paramsHash: "hash_c", finalRecommendable: false },
      ]}
    />);

    const choices = await screen.findAllByTestId("ss-heldout-set-candidate");
    expect(choices).toHaveLength(2);
    fireEvent.click(choices[0]!);
    fireEvent.click(choices[1]!);
    fireEvent.click(screen.getByTestId("ss-heldout-candidate-set-run"));

    await screen.findByTestId("ss-heldout-candidate-set-result");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({ candidates: [
      { candidateRank: 1, candidateId: "candidate_a", iteration: 4, paramsHash: "hash_a" },
      { candidateRank: 2, candidateId: "candidate_b", iteration: 7, paramsHash: "hash_b" },
    ] });
    expect(screen.getByText(/추천 적격 또는 Paper\/Live 승인으로 사용되지 않습니다/)).toBeTruthy();
    expect(screen.getByText(/수익률 8\.00%/)).toBeTruthy();
    expect(screen.getByText(/Top 2 · 근거 부족/)).toBeTruthy();
  });

  it("clears a prior job's selected candidate when switching to another Search", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ reservation, result: null }))
      .mockResolvedValueOnce(envelope({ reservation, result: null }));
    vi.stubGlobal("fetch", fetchMock);
    const { rerender } = render(<HeldOutValidationPanel job={job()} />);

    const firstChoice = await screen.findByTestId("ss-heldout-candidate");
    fireEvent.click(firstChoice);
    expect(screen.getByTestId("ss-heldout-run").hasAttribute("disabled")).toBe(false);

    rerender(<HeldOutValidationPanel job={job({
      id: "search_87654321",
      rankingGroups: [{
        rankingCompatibilityGroup: "safe_execution_price_v1",
        bestPassedCandidate: {
          candidateId: "candidate_b", iteration: 2, paramsHash: "hash_b", score: 0.4, passed: true,
        },
      }],
    })} />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const secondChoice = await screen.findByTestId("ss-heldout-candidate");
    expect((secondChoice as HTMLInputElement).checked).toBe(false);
    await waitFor(() => {
      expect(screen.getByTestId("ss-heldout-run").hasAttribute("disabled")).toBe(true);
    });
  });

  it("explains and disables a reservation whose interval was exposed by a prior validation", async () => {
    const reason = "예약된 독립 검증 구간은 같은 소유자의 이전 검증에서 이미 사용되어 재사용할 수 없습니다. 새 구간으로 다시 탐색해 주세요.";
    const fetchMock = vi.fn().mockResolvedValueOnce(envelope({
      reservation,
      result: null,
      canRun: false,
      unavailableReasonKo: reason,
    }));
    vi.stubGlobal("fetch", fetchMock);
    render(<HeldOutValidationPanel job={job()} />);

    await screen.findByText(reason);
    expect(screen.getByTestId("ss-heldout-run").hasAttribute("disabled")).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("explains insufficient evidence accurately when no positive sample threshold was configured", async () => {
    const insufficient = {
      ...result,
      status: "insufficient_evidence" as const,
      sampleSufficient: false,
      minimumTradesPerSymbol: 0,
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(envelope({ reservation, result: insufficient })));
    render(<HeldOutValidationPanel job={job()} />);

    await screen.findByTestId("ss-heldout-result");
    expect(screen.getByText("독립 검증의 표본 기준이 설정되지 않아 결과를 충분한 근거로 판정하지 않습니다.")).toBeTruthy();
    expect(screen.getByText(/추천 적격: 아니요/)).toBeTruthy();
  });
});
