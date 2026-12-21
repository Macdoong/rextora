import type { StrategySearchJobStatus } from "../types";

/** Presentation only: never infer a running worker or final recommendation from an empty page. */
export function resultsEmptyCopy(input: {
  status: StrategySearchJobStatus;
  executionActive: boolean;
  connectionLost?: boolean;
  trialsAvailable: boolean;
  finalRecommendable: number | null;
}) {
  if (input.connectionLost) return { title: "연구 상태를 확인할 수 없습니다", description: "연결이 복구되면 저장된 후보를 다시 확인합니다.", active: false };
  if (!input.trialsAvailable) return { title: "후보 목록을 확인하고 있습니다", description: "서버의 저장된 평가 기록을 불러오면 표시됩니다.", active: false };
  if (input.status === "running" && input.executionActive) return {
    title: "조건을 충족한 전략을 찾고 있습니다", description: "1차 조건을 충족한 전략이 발견되면 이곳에 표시됩니다.", active: true,
  };
  if (input.status === "completed") return input.finalRecommendable === 0
    ? { title: "최종 추천 후보 없이 완료되었습니다", description: "현재 계열에 표시할 1차 충족 후보가 없습니다. 최종 추천 여부는 별도로 확인하세요.", active: false }
    : { title: "탐색이 완료되었습니다", description: "현재 계열에 표시할 1차 충족 후보가 없습니다.", active: false };
  if (input.status === "pause_requested") return { title: "탐색 일시 중지 요청 중", description: "현재 계열에 표시할 1차 충족 후보가 없습니다.", active: false };
  if (input.status === "paused" || input.status === "interrupted")
    return { title: "탐색이 일시 중지되었습니다", description: "현재 계열에 표시할 1차 충족 후보가 없습니다.", active: false };
  if (input.status === "cancelling" || input.status === "cancel_requested") return { title: "탐색 중지 처리 중", description: "현재 계열에 표시할 1차 충족 후보가 없습니다.", active: false };
  if (input.status === "cancelled")
    return { title: "탐색이 취소되었습니다", description: "현재 계열에 표시할 1차 충족 후보가 없습니다.", active: false };
  if (input.status === "failed") return { title: "탐색이 실패했습니다", description: "현재 계열에 표시할 후보가 없습니다. 연구 기록에서 실패 근거를 확인하세요.", active: false };
  return { title: "표시할 후보가 없습니다", description: "현재 계열의 1차 충족 후보가 저장되면 표시됩니다.", active: false };
}
