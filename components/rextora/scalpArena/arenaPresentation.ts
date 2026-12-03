import type { ArenaGameState } from "./arenaLabels";
import type { WatchQuote } from "@/src/lib/rextora/scalpArena/types";

export function arenaPrimaryDecision(input: {
  connectionError?: string | null;
  quote?: WatchQuote | null;
  gameKey: ArenaGameState;
}): string {
  if (input.connectionError) return "데이터 연결 끊김";
  if (input.quote?.readiness === "ready" && input.quote.direction === "long") return "롱 조건 충족";
  if (input.quote?.readiness === "ready" && input.quote.direction === "short") return "숏 조건 충족";
  if (input.quote?.direction === "long") return "상승 방향 우세";
  if (input.quote?.direction === "short") return "하락 방향 우세";
  if (input.quote?.statusLabel === "데이터 연결 끊김") return "데이터 연결 끊김";
  if (input.quote?.readiness === "wait" || input.quote?.direction === "wait") return "관망 권장";
  return "시장 감시 중";
}

/** 이미 계산된 가격 변화와 호가 압력이 반대일 때만 두 숫자를 그대로 보여 줍니다. */
export function directionalConflict(quote: WatchQuote | null | undefined): string | null {
  if (!quote || quote.changePct == null || quote.pressure == null) return null;
  const momentum = quote.changePct;
  const pressure = quote.pressure;
  const disagrees = (momentum > 0 && pressure < 0) || (momentum < 0 && pressure > 0)
    || (quote.direction === "short" && momentum > 0)
    || (quote.direction === "long" && momentum < 0);
  if (!disagrees) return null;
  const momentumText = `${momentum >= 0 ? "+" : ""}${momentum.toFixed(2)}%`;
  const pressureText = `${pressure >= 0 ? "+" : ""}${pressure.toFixed(2)}`;
  return `가격 변화 ${momentumText}, 호가 압력 ${pressureText}.`;
}

export function flowLabel(flow: WatchQuote["flow"]): string {
  if (flow === "up") return "매수 우세";
  if (flow === "down") return "매도 우세";
  if (flow === "flat") return "균형";
  return "측정 불가";
}

export function gaugePercent(value: number | null | undefined, span = 1): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  const normalized = ((value / span) + 1) / 2;
  return Math.max(0, Math.min(100, normalized * 100));
}

export function sparklinePoints(closes: number[], width = 56, height = 22): string {
  if (closes.length < 2) return "";
  const min = Math.min(...closes);
  const max = Math.max(...closes);
  const span = Math.max(max - min, 1e-9);
  return closes
    .map((close, index) => {
      const x = closes.length === 1 ? 0 : (index / (closes.length - 1)) * width;
      const y = height - ((close - min) / span) * height;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}