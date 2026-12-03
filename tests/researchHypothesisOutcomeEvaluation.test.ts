import { describe, expect, it } from "vitest";
import {
  evaluateSearchFamilyGatePassHypothesis,
  matchesSearchFamilyGatePassHypothesis,
  SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
  SEARCH_FAMILY_LABELS_KO,
  searchFamilyGatePassClaim,
  searchFamilyGatePassPrediction,
} from "../src/lib/rextora/agent/v2/research/hypothesisOutcomeEvaluation";

const hypothesis = {
  patternSpaceLabelKo: "오더블럭",
  hypothesisKo: searchFamilyGatePassClaim("오더블럭"),
  testablePredictionKo:
    "완료된 탐색의 저장 결과에서 오더블럭 계열의 내부 통과 후보가 한 개 이상 기록되는지 확인합니다.",
  falsificationCriteriaKo:
    "탐색이 정상 완료되고 평가 표본이 충분한데도 통과 후보가 없으면 가설을 지지하지 않습니다. 실행 실패나 표본 부족은 판정 불가로 남깁니다.",
};

function evaluate(overrides: Record<string, unknown> = {}) {
  return evaluateSearchFamilyGatePassHypothesis({
    ...hypothesis,
    jobStatus: "completed",
    jobFinished: true,
    spaceStatus: "completed",
    evidenceCoverage: "complete",
    evaluatedTrialCount: 10,
    gatePassedTrialCount: 1,
    sampleSufficient: true,
    ...overrides,
  } as Parameters<typeof evaluateSearchFamilyGatePassHypothesis>[0]);
}

describe("deterministic Search-family hypothesis outcome", () => {
  it.each(Object.entries(SEARCH_FAMILY_LABELS_KO))(
    "supports only the canonical persisted gate-count prediction for %s",
    (patternSpaceId, patternSpaceLabelKo) => {
      expect(SEARCH_FAMILY_LABELS_KO[patternSpaceId]).toBe(patternSpaceLabelKo);
      expect(matchesSearchFamilyGatePassHypothesis({
        patternSpaceLabelKo,
        hypothesisKo: searchFamilyGatePassClaim(patternSpaceLabelKo),
        testablePredictionKo: searchFamilyGatePassPrediction(patternSpaceLabelKo),
        falsificationCriteriaKo: SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
      })).toBe(true);
      expect(matchesSearchFamilyGatePassHypothesis({
        patternSpaceLabelKo,
        hypothesisKo: "이 탐색 계열의 수익률이 더 높을 것입니다.",
        testablePredictionKo: `${patternSpaceLabelKo}의 수익률이 높아지는지 확인합니다.`,
        falsificationCriteriaKo: "수익률이 낮으면 기각합니다.",
      })).toBe(false);
    },
  );

  it("does not adjudicate a mismatched claim even when prediction and criteria are canonical", () => {
    expect(evaluate({
      hypothesisKo: "오더블럭의 수익률이 기준을 넘을 것입니다.",
    })).toBeNull();
  });

  it("reports a predeclared gate-count prediction met from attributed persisted trials", () => {
    expect(evaluate()).toMatchObject({
      rule: "search_family_gate_pass_count_at_least_one_v1",
      status: "prediction_met",
      evaluatedTrialCount: 10,
      gatePassedTrialCount: 1,
    });
  });

  it("reports the exact count prediction not met only after normal completed exploration", () => {
    expect(evaluate({ gatePassedTrialCount: 0 })).toMatchObject({
      status: "prediction_not_met",
      evaluatedTrialCount: 10,
      gatePassedTrialCount: 0,
    });
  });

  it("keeps zero-pass evidence inconclusive when the planned sample budget is not met", () => {
    expect(evaluate({ gatePassedTrialCount: 0, sampleSufficient: false })).toMatchObject({
      status: "inconclusive",
      evaluatedTrialCount: 10,
      gatePassedTrialCount: 0,
    });
  });

  it("keeps an exhausted zero-pass search inconclusive instead of treating budget exhaustion as falsification", () => {
    expect(evaluate({ spaceStatus: "exhausted", gatePassedTrialCount: 0 })).toMatchObject({
      status: "inconclusive",
      evaluatedTrialCount: 10,
      gatePassedTrialCount: 0,
    });
  });

  it.each([
    ["running job", { jobStatus: "running", jobFinished: false }],
    ["failed space", { spaceStatus: "failed" }],
    ["partial trial attribution", { evidenceCoverage: "partial" }],
    ["unavailable trial attribution", { evidenceCoverage: "unavailable" }],
    ["unverified sample allocation", { sampleSufficient: null, gatePassedTrialCount: 0 }],
    ["no observed trials", { evaluatedTrialCount: 0, gatePassedTrialCount: 0 }],
    ["impossible counts", { evaluatedTrialCount: 1, gatePassedTrialCount: 2 }],
  ])("does not infer an outcome for %s", (_label, overrides) => {
    expect(evaluate(overrides)).toMatchObject({ status: "inconclusive" });
  });

  it("does not evaluate free-form or mismatched natural-language predictions", () => {
    expect(evaluate({
      testablePredictionKo: "연결 영역 평가 결과를 살핍니다.",
    })).toBeNull();
    expect(evaluate({
      falsificationCriteriaKo: "사전 기준을 충족하지 못하면 기각합니다.",
    })).toBeNull();
  });
});
