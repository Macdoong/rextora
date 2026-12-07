import type { ArenaSession } from "./types";

/** Session termination never closes positions or discards pending Paper work. */
export function arenaSessionEndBlockReason(session: Pick<ArenaSession, "status" | "positions" | "pendingPaperOrders">): string | null {
  if (session.status !== "running") return "진행 중인 세션이 아닙니다. 현재 세션 상태를 새로 확인하세요.";
  if (session.positions.length > 0) {
    return `열린 포지션 ${session.positions.length}개가 있어 세션 종료를 막았습니다. 각 포지션을 먼저 확인하고 즉시 청산하세요. 세션과 기록은 유지됩니다.`;
  }
  const pendingCount = session.pendingPaperOrders?.length ?? 0;
  if (pendingCount > 0) {
    return `미확정 Paper 주문 ${pendingCount}개가 있어 세션 종료를 막았습니다. 주문 상태를 확인하거나 안전하게 취소한 뒤 다시 시도하세요. 세션과 기록은 유지됩니다.`;
  }
  return null;
}
