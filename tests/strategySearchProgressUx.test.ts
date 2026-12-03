import { describe, expect, it } from "vitest";
import {
  completionReasonLabelKo,
  historyStatusLabelKo,
  isEarlyFinishReason,
  pipelineStageLabelKo,
  pipelineStageUiStatus,
  researchStatusLabelKo,
} from "../components/rextora/strategySearch/formatters";
import { deriveEvaluationPipelineStages } from "../components/rextora/strategySearch/SearchStatusCard";
import type { StrategySearchJobDetail } from "../components/rextora/strategySearch/types";

describe("strategy search progress / status UX labels", () => {
  it("treats qualified-target completion as early finish", () => {
    expect(isEarlyFinishReason("QUALIFIED_TARGET_REACHED")).toBe(true);
    expect(researchStatusLabelKo("completed", {
      completionReason: "QUALIFIED_TARGET_REACHED",
    })).toBe("조기 완료");
    expect(completionReasonLabelKo("QUALIFIED_TARGET_REACHED")).toBe(
      "내부 탐색 목표 도달",
    );
    expect(historyStatusLabelKo("completed", {
      completionReason: "QUALIFIED_TARGET_REACHED",
    })).toBe("조기 종료");
  });

  it("keeps full completion distinct from early finish", () => {
    expect(researchStatusLabelKo("completed", {
      completionReason: "MAX_CANDIDATE_BUDGET",
    })).toBe("완료");
    expect(historyStatusLabelKo("completed", {
      completionReason: "SEARCH_SPACE_EXHAUSTED",
    })).toBe("정상 완료");
  });

  it("history statuses stay within operator vocabulary", () => {
    expect(historyStatusLabelKo("running")).toBe("연구 중");
    expect(historyStatusLabelKo("paused")).toBe("일시정지");
    expect(historyStatusLabelKo("cancel_requested")).toBe("중지 요청 중");
    expect(historyStatusLabelKo("cancelling")).toBe("결과 정리 중");
    expect(historyStatusLabelKo("cancelled")).toBe("사용자 중지");
    expect(historyStatusLabelKo("cancelled")).toBe("사용자 중지");
    expect(historyStatusLabelKo("failed")).toBe("실패");
    expect(historyStatusLabelKo("completed")).toBe("정상 완료");
  });

  it("marks remaining pipeline stages as skipped when goal already reached", () => {
    const ui = pipelineStageUiStatus({
      stageStatus: "pending",
      jobStatus: "completed",
      completionReason: "QUALIFIED_TARGET_REACHED",
      stageIndex: 3,
      activeIndex: 0,
    });
    expect(ui).toBe("skipped");
    expect(pipelineStageLabelKo(ui, { earlyGoal: true })).toBe(
      "건너뜀 (목표 이미 달성)",
    );
  });

  it("keeps active stage running while job is researching", () => {
    expect(
      pipelineStageUiStatus({
        stageStatus: "active",
        jobStatus: "running",
        stageIndex: 1,
        activeIndex: 1,
      }),
    ).toBe("running");
  });

  it("does not present a cancelled active stage as completed", () => {
    expect(
      pipelineStageUiStatus({
        stageStatus: "active",
        jobStatus: "cancelled",
        stageIndex: 1,
        activeIndex: 1,
      }),
    ).toBe("cancelled");
    expect(pipelineStageLabelKo("cancelled")).toBe("중지됨");
    expect(
      pipelineStageUiStatus({
        stageStatus: "pending",
        jobStatus: "cancelled",
        stageIndex: 2,
        activeIndex: 1,
      }),
    ).toBe("skipped");
  });

  it("derives a conservative stopped stage from canceled Search evidence", () => {
    const beforeFirstTrial = deriveEvaluationPipelineStages({
      status: "cancelled",
      completionReason: "USER_CANCELLED",
      executionActive: false,
      completedIterations: 0,
      statistics: { evaluated: 0 },
    } as StrategySearchJobDetail);
    expect(beforeFirstTrial.map((stage) => stage.ui)).toEqual(
      beforeFirstTrial.map((_, index) => index === 0 ? "cancelled" : "skipped"),
    );

    const afterPersistedTrial = deriveEvaluationPipelineStages({
      status: "cancelled",
      completionReason: "USER_CANCELLED",
      executionActive: false,
      completedIterations: 1,
      statistics: { evaluated: 1 },
    } as StrategySearchJobDetail);
    expect(afterPersistedTrial.map((stage) => stage.ui)).toEqual(
      afterPersistedTrial.map((_, index) =>
        index < 3 ? "completed" : index === 3 ? "cancelled" : "skipped",
      ),
    );
  });
});
