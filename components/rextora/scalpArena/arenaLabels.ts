import type { CloseReason } from "@/src/lib/rextora/scalpArena/types";

/** UI용 한글 라벨. 내부 enum 값은 화면에 그대로 노출하지 않습니다. */
export function closeReasonLabel(reason: CloseReason): string {
  switch (reason) {
    case "manual":
      return "직접 청산";
    case "take_profit":
      return "익절";
    case "stop_loss":
      return "손절";
    case "breakeven":
      return "본전 보호";
    case "trail":
      return "추적 손절";
    case "max_hold":
      return "시간 만료";
    case "close_all":
      return "전체 청산";
    default:
      return "청산";
  }
}

export type ArenaGameState =
  | "ended"
  | "protection"
  | "position"
  | "submitting"
  | "opportunity"
  | "monitoring";

export function arenaGameState(input: {
  ended: boolean;
  busy: boolean;
  hasPosition: boolean;
  hasProtectionNote: boolean;
  hasOpportunity: boolean;
  ready: boolean;
  direction?: "long" | "short" | "wait" | null;
}): { key: ArenaGameState; label: string } {
  if (input.ended) return { key: "ended", label: "세션 종료" };
  if (input.busy) return { key: "submitting", label: "주문 처리 중" };
  if (input.hasPosition) return { key: "position", label: "포지션 보유 중" };
  if (input.hasProtectionNote) return { key: "protection", label: "보호 대기" };
  if (input.ready && input.direction === "long") return { key: "opportunity", label: "롱 조건 충족" };
  if (input.ready && input.direction === "short") return { key: "opportunity", label: "숏 조건 충족" };
  if (input.hasOpportunity) return { key: "opportunity", label: "매매 기회" };
  if (input.ready) return { key: "opportunity", label: "관망 권장" };
  return { key: "monitoring", label: "시장 감시 중" };
}