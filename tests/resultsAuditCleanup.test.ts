import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { formatMddAbsPct } from "../components/rextora/strategySearch/formatters";
import {
  customerCandidateName,
  customerDrawdownCopy,
  customerEvidenceLines,
  customerMddLabel,
  customerRecommendationStatus,
  customerSearchTitle,
  dedupeCustomerParts,
  paperLifecycleNote,
  resultsNextAction,
} from "../components/rextora/results/resultsCustomerCopy";
import {
  decisionShortlist,
  isDecisionCandidate,
} from "../components/rextora/results/researchExplorerUtils";
import { candidateScatterModel } from "../components/rextora/results/resultsVisualModel";
import type { ResearchResultCardView } from "../components/rextora/strategySearch/types";

function read(rel: string): string {
  return fs.readFileSync(path.join(process.cwd(), rel), "utf8");
}

function card(
  patch: Partial<ResearchResultCardView> & Pick<ResearchResultCardView, "paramsHash">,
): ResearchResultCardView {
  return {
    iteration: 1,
    candidateId: "c",
    readableName: "BTCUSDT15m",
    displayAlias: "BTCUSDT15m",
    strategyFamily: "order_block",
    symbol: "BTCUSDT",
    timeframe: "15m",
    sourceResearchJobId: "job-1",
    netReturn: 0.12,
    maxDrawdown: -0.1262,
    tradeCount: 40,
    profitFactor: 1.4,
    totalCost: null,
    costStatus: "비용 계산 완료",
    sampleConfidence: "표본 충분",
    sampleConfidenceDetail: "",
    score: 1,
    stressPassed: true,
    jitterPassed: true,
    robustnessStatus: "거래 안정성 통과",
    overfittingRisk: "낮음",
    eligibilityStatus: "최종 추천 가능",
    recommendable: true,
    finalRecommendable: false,
    roles: [],
    registrationState: "미등록",
    registeredStrategyId: null,
    clusterId: "cl",
    isRepresentative: true,
    memberCount: 1,
    strongestPoint: "",
    primaryWeakness: "",
    recommendationReason: "",
    ...patch,
  };
}

describe("results audit cleanup", () => {
  it("defaults to the persisted top-10 shortlist, not the broad review gate", () => {
    const broad = card({
      paramsHash: "broad",
      recommendable: true,
      finalRecommendable: false,
      roles: [],
    });
    const ranked = card({
      paramsHash: "ranked",
      iteration: 2,
      finalRecommendable: true,
      roles: ["최종 추천"],
    });
    const list = decisionShortlist({
      top10: [ranked],
      representatives: [broad, ranked],
    });
    expect(list.map((row) => row.paramsHash)).toEqual(["ranked"]);
    expect(isDecisionCandidate(broad)).toBe(false);
    expect(isDecisionCandidate(ranked)).toBe(true);
    const stored = broad.paramsHash;
    expect(broad.paramsHash).toBe(stored);
  });

  it("falls back to final recommendation state when top10 is empty", () => {
    const review = card({ paramsHash: "review", recommendable: true });
    const final = card({
      paramsHash: "final",
      finalRecommendable: true,
      roles: ["최종 추천"],
    });
    expect(
      decisionShortlist({
        top10: [],
        representatives: [review, final],
      }).map((row) => row.paramsHash),
    ).toEqual(["final"]);
  });

  it("builds distinguishable names from family and market fields without opaque ids", () => {
    const stored = "BTCUSDT15m";
    const name = customerCandidateName({
      readableName: stored,
      strategyFamily: "order_block",
      pattern: "order_block",
      symbol: "BTCUSDT",
      timeframe: "15m",
    });
    expect(name).toBe("오더블록 · BTCUSDT · 15m");
    expect(stored).toBe("BTCUSDT15m");
    expect(name).not.toMatch(/[a-f0-9]{8,}/i);
    expect(
      customerSearchTitle({
        searchName: "BTCUSDT15분봉 탐색",
        symbol: "BTCUSDT",
        timeframe: "15m",
        family: "atr",
      }),
    ).toBe("ATR · BTCUSDT · 15m");
    expect(
      customerSearchTitle({
        searchName: "SAFE 종합",
        symbol: "BTCUSDT",
        timeframe: "15m",
        family: "full_safe",
      }),
    ).not.toMatch(/SAFE/);
  });

  it("uses 최종 추천 only for the verified final-pick role", () => {
    expect(
      customerRecommendationStatus({
        roles: ["최종 추천"],
        finalRecommendable: true,
        recommendable: true,
        eligibilityStatus: "최종 추천 가능",
      }).label,
    ).toBe("최종 추천");
    expect(
      customerRecommendationStatus({
        roles: [],
        finalRecommendable: true,
        eligibilityStatus: "최종 추천 가능",
      }).label,
    ).toBe("자격 충족");
    expect(
      customerRecommendationStatus({
        roles: [],
        recommendable: true,
        eligibilityStatus: "추천 검토 가능",
      }).label,
    ).toBe("검토 대상");
  });

  it("keeps summary evidence free of internal ranking and bulk registration copy", () => {
    const lines = customerEvidenceLines(
      [
        "순수익이 같은 탐색 안에서 가장 높습니다.",
        "SAFE 종합 그룹 최고",
        "TOP10 참고",
        "상위 전략 일괄 등록",
        "최대 낙폭이 큽니다.",
      ],
      3,
    );
    expect(lines).toEqual([
      "순수익이 같은 탐색 안에서 가장 높습니다.",
      "최대 낙폭이 큽니다.",
    ]);
    const panel = read("components/rextora/results/CurrentResearchResultsPanel.tsx");
    const visible = panel.slice(
      panel.indexOf('data-testid="results-customer-evidence"'),
      panel.indexOf('data-testid="results-internal-analysis"'),
    );
    expect(visible).not.toMatch(/SAFE|일괄 등록|TOP 10|그룹별/);
  });

  it("shows drawdown magnitude without changing the raw value", () => {
    const raw = -0.1262;
    expect(customerMddLabel(raw)).toBe("12.62%");
    expect(formatMddAbsPct(-0.2459)).toBe("24.59%");
    expect(raw).toBe(-0.1262);
    const model = candidateScatterModel([
      { id: "a", netReturn: 0.1, maxDrawdown: raw, qualified: true },
    ]);
    expect(model.points[0]?.x).toBeCloseTo(0.1262);
    expect(raw).toBe(-0.1262);
  });

  it("drops duplicate family and pattern labels and names paper state directly", () => {
    expect(dedupeCustomerParts(["order_block", "order_block", "자동"])).toEqual([
      "오더블록",
      "자동",
    ]);
    expect(dedupeCustomerParts(["오더블록", "추세선"])).toEqual(["오더블록", "추세선"]);
    expect(paperLifecycleNote({ paperActive: true })).toBe("활성 세션 없음");
    expect(paperLifecycleNote({ paperActive: false })).toBe("모의매매 미시작");
    expect(paperLifecycleNote({ sessionStatus: "active", paperActive: true })).toBe(
      "모의 진행 중",
    );
  });

  it("derives the next action from registration and backtest state", () => {
    expect(resultsNextAction({ registered: false, backtested: false })).toBe(
      "후보를 비교하고 전략을 등록하세요.",
    );
    expect(resultsNextAction({ registered: true, backtested: false })).toBe(
      "등록한 전략을 백테스트하세요.",
    );
    expect(
      resultsNextAction({ registered: true, backtested: true, paperActive: false }),
    ).toBe("백테스트가 있습니다. 모의매매는 별도로 준비합니다.");
    const guide = read("components/rextora/results/ResultsDecisionGuide.tsx");
    expect(guide).toContain("resultsNextAction");
    expect(guide).toContain('data-testid="results-next-action"');
    expect(guide).not.toContain("{aiText || next}");
  });

  it("keeps rank as the distinction and strips opaque suffixes", () => {
    const stored = "BTCUSDT15m · 변동성 돌파 · 단일 역할 · 공격형 · 자동1.0–5.0x · O82";
    const title = customerCandidateName({
      readableName: stored,
      strategyFamily: "order_block",
      pattern: "변동성 돌파",
      symbol: "BTCUSDT",
      timeframe: "15m",
    });
    expect(title).toBe("오더블록 · 변동성 돌파");
    expect(title).not.toMatch(/O82|[a-f0-9]{8,}/i);
    expect(stored).toContain("O82");
    expect(customerDrawdownCopy("낙폭 -24.59%")).toBe("낙폭 24.59%");
    expect(
      customerEvidenceLines(["최종 후보 · O82", "수익 구조 양호"], 2).join(" "),
    ).not.toMatch(/O82/);
    const panel = read("components/rextora/results/CurrentResearchResultsPanel.tsx");
    expect(panel).not.toContain("min-h-[calc(100vh-16rem)]");
    expect(panel).toContain("refreshNonce");
    expect(panel).toContain('data-testid="candidate-action-area"');
    expect(panel.split('data-testid="candidate-action-area"').length - 1).toBe(1);
    expect(panel).toContain("current-research-register-backtest");
    expect(panel).toContain("historyStatusLabelKo");
  });

  it("does not render an indefinite history classification placeholder", () => {
    const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
    expect(workbench).not.toContain("분류 확인 중");
    expect(workbench).toContain("이번 탐색으로 보기");
    expect(workbench).toContain("historyDeleteBlockedMessage");
    const panel = read("components/rextora/results/CurrentResearchResultsPanel.tsx");
    expect(panel).toContain("decisionShortlist");
    expect(panel).toContain("전체 후보 보기");
    expect(panel).toContain('data-testid="explorer-search"');
    expect(panel).toContain("sourceResearchJobId");
    expect(panel).toContain("registeredStrategyId");
    expect(panel).toContain("Research paramsHash must not be sent as strategyHash");
    expect(panel).not.toContain("strategyHash: card.paramsHash");
    expect(workbench).toContain("syncResultsJobIdSearchParam");
    expect(workbench).not.toContain('label: "고급"');
    expect(read("components/rextora/v3/results.css")).toContain(
      "prefers-reduced-motion: reduce",
    );
  });
});
