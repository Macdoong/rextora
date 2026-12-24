/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResultsWorkbench } from "../components/rextora/results/ResultsWorkbench";
import { retainSelectedResearchJobId } from "../components/rextora/results/resultsJobUrl";

const searchState = { params: new URLSearchParams("") };

vi.mock("next/navigation", () => ({
  useSearchParams: () => searchState.params,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

const JOB_A = "job_refresh_fixture";
const JOB_B = "job_other";

function summaryPayload(jobId: string, detailKo: string) {
  return {
    ok: true,
    data: {
      jobId,
      searchName: detailKo,
      status: "completed",
      symbol: "BTCUSDT",
      timeframe: "15m",
      outcome: { status: "completed", labelKo: "완료", detailKo },
      counts: {
        evaluatedStrategies: 12,
        qualifiedStrategies: 4,
        recommendationEligibleStrategies: 2,
        clusteredRepresentatives: 4,
        stageBasicQualified: 4,
        stageStabilityPassed: 3,
        stageCostPassed: 3,
        stageSampleOk: 2,
        stageOverfitOk: 2,
        stageFinalRecommendable: 1,
        top10Saved: 1,
      },
      equation: "",
      liveSearchBest: {},
      finalizedBest: null,
      topProfit: null,
      topStable: null,
      topRecommend: null,
      rankingGroups: [],
      backtestRecommendations: [],
      top10: [],
      top10RankChanges: [],
      clusters: [],
      representatives: [],
      selectionSummary: {
        whyTopSelected: [],
        whyExcluded: [],
        overfittingNote: "",
        costSensitivityNote: "",
        drawdownRiskNote: "",
        tradeConfidenceNote: "",
        nextActions: [],
      },
      provenanceNote: "",
    },
  };
}

function jobList(firstId: string, secondId: string) {
  return {
    ok: true,
    data: [firstId, secondId].map((id) => ({
      id,
      searchName: id,
      status: "completed",
      completionReason:
        id === JOB_A ? "MAX_CANDIDATE_BUDGET" : "SEARCH_SPACE_EXHAUSTED",
      createdAt: "2026-10-06T00:00:00.000Z",
      qualifiedCount: 1,
      uniqueEvaluatedCount: 4,
    })),
  };
}

describe("retainSelectedResearchJobId", () => {
  it("keeps the viewed job when a refreshed list reorders", () => {
    expect(
      retainSelectedResearchJobId({
        override: undefined,
        jobIdFromUrl: null,
        retainedJobId: JOB_A,
        jobIds: [JOB_B, JOB_A],
      }),
    ).toBe(JOB_A);
  });

  it("follows an explicit job change", () => {
    expect(
      retainSelectedResearchJobId({
        override: undefined,
        jobIdFromUrl: JOB_B,
        retainedJobId: JOB_A,
        jobIds: [JOB_A, JOB_B],
      }),
    ).toBe(JOB_B);
  });
});

describe("partial Results projection messaging", () => {
  beforeEach(() => {
    searchState.params = new URLSearchParams("");
    class Observer {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() { return []; }
    }
    vi.stubGlobal("IntersectionObserver", Observer);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("does not claim a partial projection is still generating", async () => {
    searchState.params = new URLSearchParams(`jobId=${JOB_A}`);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/results-summary")) {
          return Response.json({ ok: true, data: { summary: null, resultsProjection: { status: "partial" } } });
        }
        if (url.includes("/api/rextora/strategies")) return Response.json({ ok: true, data: [] });
        if (url.includes("/api/rextora/strategy-search")) return Response.json(jobList(JOB_A, JOB_B));
        return Response.json({ ok: true, data: [] });
      }),
    );

    render(<ResultsWorkbench />);
    await waitFor(() => {
      const error = screen.getByTestId("current-research-error");
      expect(error.textContent).toContain("부분 상태");
      expect(error.textContent).toContain("완전한 요약으로 표시하지 않았습니다");
    });
    expect(screen.getByTestId("current-research-error").textContent).not.toContain("생성하는 중입니다");
  });
});

describe("results workbench manual refresh", () => {
  beforeEach(() => {
    searchState.params = new URLSearchParams("");
    window.sessionStorage.clear();
    class Observer {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    }
    vi.stubGlobal("IntersectionObserver", Observer);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows the canonical Paper refusal on the candidate card and stops identical retries", async () => {
    HTMLElement.prototype.scrollIntoView = vi.fn();
    const strategyId = "strategy_review_blocked_candidate";
    let prepareRequests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/rextora/strategies" && !init?.method) {
          return Response.json({
            ok: true,
            data: [{
              id: strategyId,
              name: "검토 보류 전략",
              paramsHash: "candidate-params",
              strategyHash: "candidate-strategy-hash",
              symbols: ["BTCUSDT"],
              timeframe: "15m",
              lastBacktest: { totalReturn: 0.1, mdd: -0.1, tradeCount: 12, passed: true },
            }],
          });
        }
        if (url.includes("/api/rextora/strategy-search")) {
          return Response.json({ ok: true, data: [] });
        }
        if (url.includes("/api/rextora/paper/session")) {
          return Response.json({ ok: true, data: { active: null } });
        }
        if (url.includes("/api/rextora/backtest/run")) {
          return Response.json({ ok: true, data: [{
            id: "completed-user-backtest",
            status: "completed",
            sourceType: "user_backtest_run",
            report: { timeframe: "15m" },
          }] });
        }
        if (url === "/api/rextora/strategies" && init?.method === "POST") {
          prepareRequests += 1;
          return Response.json({
            ok: false,
            error: "저장된 탐색 작업과 통과 후보를 확인할 수 없어 Paper 준비를 중단했습니다.",
          }, { status: 400 });
        }
        return Response.json({ ok: true, data: [] });
      }),
    );

    render(<ResultsWorkbench />);
    await waitFor(() => expect(screen.getByTestId(`result-card-${strategyId}`)).toBeTruthy());
    fireEvent.click(screen.getByTestId("nav-results-section-library"));
    const prepareButton = screen.getByTestId(`library-paper-${strategyId}`) as HTMLButtonElement;
    fireEvent.click(prepareButton);

    const refusal = await screen.findByTestId(`library-paper-block-${strategyId}`);
    expect(refusal.textContent).toBe(
      "저장된 탐색 작업과 통과 후보를 확인할 수 없어 Paper 준비를 중단했습니다.",
    );
    expect(prepareButton.disabled).toBe(true);
    fireEvent.click(prepareButton);
    expect(prepareRequests).toBe(1);
  });

  it("shows trade-off candidates without an arbitrary single Results fallback winner", async () => {
    const eligibleStrategy = (
      id: string,
      name: string,
      totalReturn: number,
      mdd: number,
      profitFactor: number,
    ) => ({
      id,
      name,
      paramsHash: `${id}-params`,
      lastBacktest: {
        totalReturn,
        mdd,
        tradeCount: 24,
        profitFactor,
        passed: true,
        totalCost: 12,
      },
      robustness: {
        jitterEnabled: true,
        jitterPassed: true,
        stressEnabled: true,
        stressPassed: true,
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/rextora/strategies")) {
          return Response.json({
            ok: true,
            data: [
              eligibleStrategy("higher-return", "높은 수익 후보", 0.2, -0.15, 2),
              eligibleStrategy("lower-drawdown", "낮은 낙폭 후보", 0.1, -0.05, 80),
            ],
          });
        }
        if (url.includes("/api/rextora/strategy-search/storage-summary")) {
          return Response.json({ ok: true, data: null });
        }
        if (url.includes("/api/rextora/strategy-search")) {
          return Response.json({ ok: true, data: [] });
        }
        if (url.includes("/api/rextora/paper/session")) {
          return Response.json({ ok: true, data: { active: null } });
        }
        return Response.json({ ok: true, data: [] });
      }),
    );

    render(<ResultsWorkbench />);

    const reviewCard = await screen.findByTestId("highlight-수익률·낙폭 검토 후보");
    expect(reviewCard.textContent).toContain("후보 2개");
    expect(reviewCard.textContent).toContain("단일 후보를 선택하지 않았습니다.");
    expect(reviewCard.textContent).not.toContain("높은 수익 후보");
    expect(reviewCard.textContent).not.toContain("낮은 낙폭 후보");

    fireEvent.click(screen.getByRole("button", { name: "결과 라이브러리 보기" }));
    await waitFor(() => expect(screen.getByTestId("library-toggle")).toBeTruthy());
  });

  it("keeps the mounted summary visible while the real refresh button is pending", async () => {
    let summaryCalls = 0;
    let jobListCalls = 0;
    let releaseSummary: ((body: ReturnType<typeof summaryPayload>) => void) | null =
      null;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/results-summary")) {
          summaryCalls += 1;
          const jobId = url.includes(JOB_B) ? JOB_B : JOB_A;
          if (summaryCalls === 1) {
            return Response.json(summaryPayload(jobId, "탐색 완료 A"));
          }
          return new Promise<Response>((resolve) => {
            releaseSummary = (body) => resolve(Response.json(body));
          });
        }
        if (url.includes("/api/rextora/strategies")) {
          return Response.json({ ok: true, data: [] });
        }
        if (url.includes("/api/rextora/strategy-search/storage-summary")) {
          return Response.json({ ok: true, data: null });
        }
        if (url.includes("/api/rextora/strategy-search")) {
          jobListCalls += 1;
          return Response.json(
            jobList(jobListCalls > 1 ? JOB_B : JOB_A, jobListCalls > 1 ? JOB_A : JOB_B),
          );
        }
        if (url.includes("/api/rextora/paper/session")) {
          return Response.json({ ok: true, data: { active: null } });
        }
        return Response.json({ ok: true, data: [] });
      }),
    );

    render(<ResultsWorkbench />);

    await waitFor(() => {
      expect(screen.getByTestId("current-research-outcome").textContent).toContain(
        "탐색 완료 A",
      );
    });

    const panel = screen.getByTestId("current-research-panel");
    panel.setAttribute("data-mounted-marker", "alive");

    fireEvent.click(screen.getByTestId("results-refresh-summary"));

    await waitFor(() => {
      expect(summaryCalls).toBeGreaterThan(1);
    });

    expect(
      document
        .querySelector('[data-testid="current-research-panel"]')
        ?.getAttribute("data-mounted-marker"),
    ).toBe("alive");
    expect(screen.queryByTestId("current-research-loading")).toBeNull();
    expect(screen.queryByTestId("current-research-parent-loading")).toBeNull();
    expect(screen.getByTestId("current-research-outcome").textContent).toContain(
      "탐색 완료 A",
    );
    expect(screen.getByTestId("results-refresh-summary").textContent).toContain(
      "새로고침 중",
    );

    releaseSummary?.(summaryPayload(JOB_A, "탐색 완료 B"));

    await waitFor(() => {
      expect(screen.getByTestId("current-research-outcome").textContent).toContain(
        "탐색 완료 B",
      );
    });
  });

  it("keeps the previous summary and shows a retry when refresh fails", async () => {
    let summaryCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/results-summary")) {
          summaryCalls += 1;
          if (summaryCalls === 1) {
            return Response.json(summaryPayload(JOB_A, "탐색 완료 A"));
          }
          return Response.json({ ok: false, error: "요약을 다시 불러오지 못했습니다." });
        }
        if (url.includes("/api/rextora/strategies")) {
          return Response.json({ ok: true, data: [] });
        }
        if (url.includes("/api/rextora/strategy-search")) {
          return Response.json(jobList(JOB_A, JOB_B));
        }
        if (url.includes("/api/rextora/paper/session")) {
          return Response.json({ ok: true, data: { active: null } });
        }
        return Response.json({ ok: true, data: [] });
      }),
    );

    render(<ResultsWorkbench />);
    await waitFor(() => {
      expect(screen.getByTestId("current-research-outcome").textContent).toContain(
        "탐색 완료 A",
      );
    });

    fireEvent.click(screen.getByTestId("results-refresh-summary"));

    await waitFor(() => {
      expect(screen.getByTestId("results-summary-refresh-error").textContent).toContain(
        "요약을 다시 불러오지 못했습니다.",
      );
    });
    expect(screen.getByTestId("current-research-outcome").textContent).toContain(
      "탐색 완료 A",
    );
    expect(screen.getByTestId("results-summary-refresh-retry")).toBeTruthy();
    expect(screen.queryByTestId("current-research-loading")).toBeNull();
  });

  it("retains the selected history job when a refresh reorders the list", async () => {
    let jobListCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/results-summary")) {
          const jobId = url.includes(JOB_B) ? JOB_B : JOB_A;
          return Response.json(summaryPayload(jobId, `요약 ${jobId}`));
        }
        if (url.includes("/api/rextora/strategies")) {
          return Response.json({ ok: true, data: [] });
        }
        if (url.includes("/api/rextora/strategy-search/storage-summary")) {
          return Response.json({ ok: true, data: null });
        }
        if (url.includes("/api/rextora/strategy-search")) {
          jobListCalls += 1;
          return Response.json(
            jobListCalls > 1
              ? jobList(JOB_B, JOB_A)
              : jobList(JOB_A, JOB_B),
          );
        }
        if (url.includes("/api/rextora/paper/session")) {
          return Response.json({ ok: true, data: { active: null } });
        }
        return Response.json({ ok: true, data: [] });
      }),
    );

    render(<ResultsWorkbench />);
    await waitFor(() => expect(screen.getByTestId(`history-row-${JOB_A}`)).toBeTruthy());
    expect(screen.getByTestId(`history-reason-${JOB_A}`).textContent).toBe(
      "실험 한도 도달",
    );
    expect(screen.getByTestId(`history-reason-${JOB_B}`).textContent).toBe(
      "탐색 범위 소진",
    );
    fireEvent.click(screen.getByTestId(`history-row-${JOB_A}`).querySelector("summary")!);
    expect(screen.getByTestId(`history-detail-${JOB_A}`).closest("details")?.open).toBe(true);
    expect(screen.getByTestId(`history-detail-${JOB_A}`).textContent).toContain(
      "종료 사유실험 한도 도달",
    );
    fireEvent.click(screen.getByTestId(`select-job-${JOB_B}`));
    await waitFor(() => {
      expect(screen.getByTestId("current-research-outcome").textContent).toContain(
        `요약 ${JOB_B}`,
      );
    });

    fireEvent.click(screen.getByTestId("results-refresh-summary"));
    await waitFor(() => expect(jobListCalls).toBeGreaterThan(1));
    expect(screen.getByTestId("current-research-outcome").textContent).toContain(
      `요약 ${JOB_B}`,
    );
    expect(screen.getByTestId(`select-job-${JOB_B}`).getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps each job's explorer preferences isolated while switching jobs", async () => {
    searchState.params = new URLSearchParams(`jobId=${JOB_A}`);
    window.sessionStorage.setItem(
      `rextora.results.explorer.${JOB_A}`,
      JSON.stringify({ search: "saved-A", filters: ["all"], sortKey: "return", pageSize: 20 }),
    );
    window.sessionStorage.setItem(
      `rextora.results.explorer.${JOB_B}`,
      JSON.stringify({ search: "saved-B", filters: ["all"], sortKey: "mdd", pageSize: 50 }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/results-summary")) {
          const jobId = url.includes(JOB_B) ? JOB_B : JOB_A;
          return Response.json(summaryPayload(jobId, `요약 ${jobId}`));
        }
        if (url.includes("/api/rextora/strategies")) {
          return Response.json({ ok: true, data: [] });
        }
        if (url.includes("/api/rextora/strategy-search/storage-summary")) {
          return Response.json({ ok: true, data: null });
        }
        if (url.includes("/api/rextora/strategy-search")) {
          return Response.json(jobList(JOB_A, JOB_B));
        }
        if (url.includes("/api/rextora/paper/session")) {
          return Response.json({ ok: true, data: { active: null } });
        }
        return Response.json({ ok: true, data: [] });
      }),
    );

    render(<ResultsWorkbench />);
    await waitFor(() => expect(screen.getByTestId("current-research-outcome").textContent).toContain(`요약 ${JOB_A}`));
    fireEvent.click(screen.getByTestId("nav-results-raw-candidates"));
    fireEvent.click(screen.getByTestId("explorer-show-all"));
    expect((screen.getByTestId("explorer-search") as HTMLInputElement).value).toBe("saved-A");
    fireEvent.change(screen.getByTestId("explorer-search"), { target: { value: "edited-A" } });

    fireEvent.click(screen.getByTestId(`select-job-${JOB_B}`));
    fireEvent.click(screen.getByTestId("nav-results-section-outcome"));
    await waitFor(() => expect(screen.getByTestId("current-research-outcome").textContent).toContain(`요약 ${JOB_B}`));
    expect(JSON.parse(window.sessionStorage.getItem(`rextora.results.explorer.${JOB_A}`) ?? "{}").search).toBe("edited-A");
    fireEvent.click(screen.getByTestId("nav-results-raw-candidates"));
    fireEvent.click(screen.getByTestId("explorer-show-all"));
    expect((screen.getByTestId("explorer-search") as HTMLInputElement).value).toBe("saved-B");

    fireEvent.click(screen.getByTestId(`select-job-${JOB_A}`));
    fireEvent.click(screen.getByTestId("nav-results-section-outcome"));
    await waitFor(() => expect(screen.getByTestId("current-research-outcome").textContent).toContain(`요약 ${JOB_A}`));
    fireEvent.click(screen.getByTestId("nav-results-raw-candidates"));
    fireEvent.click(screen.getByTestId("explorer-show-all"));
    expect((screen.getByTestId("explorer-search") as HTMLInputElement).value).toBe("edited-A");
  });

  it("does not keep job A summary when the URL selects job B", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/results-summary")) {
          if (url.includes(JOB_B)) {
            return new Promise<Response>(() => {});
          }
          return Response.json(summaryPayload(JOB_A, "탐색 완료 A"));
        }
        if (url.includes("/api/rextora/strategies")) {
          return Response.json({ ok: true, data: [] });
        }
        if (url.includes("/api/rextora/strategy-search")) {
          return Response.json(jobList(JOB_A, JOB_B));
        }
        if (url.includes("/api/rextora/paper/session")) {
          return Response.json({ ok: true, data: { active: null } });
        }
        return Response.json({ ok: true, data: [] });
      }),
    );

    const view = render(<ResultsWorkbench />);
    await waitFor(() => {
      expect(screen.getByTestId("current-research-outcome").textContent).toContain(
        "탐색 완료 A",
      );
    });

    searchState.params = new URLSearchParams(`jobId=${JOB_B}`);
    view.rerender(<ResultsWorkbench />);

    expect(screen.queryByText("탐색 완료 A")).toBeNull();
    expect(screen.queryByTestId("current-research-outcome")).toBeNull();
    await waitFor(() => {
      expect(screen.queryByText("탐색 완료 A")).toBeNull();
    });
    expect(screen.queryByTestId("current-research-outcome")).toBeNull();
  });
});
