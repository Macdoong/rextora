import type { ArenaView } from "@/src/lib/rextora/scalpArena/sessionEngine";
import type { Side } from "@/src/lib/rextora/scalpArena/types";
import { isManualPractice } from "@/src/lib/rextora/scalpArena/practice";

/** Keeps explicit legacy-session navigation available without exposing it as a user mode picker. */
export function setArenaModeInUrl(url: URL, mode: "virtual" | "live_paper"): URL {
  url.searchParams.set("market", mode);
  return url;
}

export function arenaV2CloseBlock(view: ArenaView, busy: boolean) {
  const position = view.openPositions.find((item) => item.symbol === view.session.selectedSymbol) ?? view.openPositions[0];
  const closeReason = busy ? "요청 처리 중" : !position ? "열린 포지션 없음" : view.closeBlocks?.[position.id] ?? null;
  return { position, closeReason };
}

export function arenaV2MarginReturnPct(position: { margin: number; unrealized: number } | null | undefined): number | null {
  return position && Number.isFinite(position.margin) && position.margin > 0 && Number.isFinite(position.unrealized)
    ? (position.unrealized / position.margin) * 100
    : null;
}

/** Formats the observed score for display only; judgment and execution keep the original score. */
export function formatArenaV2Score(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const rounded = Number(value.toFixed(3));
  return Object.is(rounded, -0) ? "0.000" : rounded.toFixed(3);
}

/** Presentation-only tween between two authoritative samples; never used by the execution engine. */
export function arenaTweenNumber(from: number, to: number, progress: number): number {
  const t = Math.min(1, Math.max(0, progress));
  const eased = t * t * (3 - 2 * t);
  return from + (to - from) * eased;
}

/** Customer-facing explanation only; the API/session engine remains authoritative. */
export function arenaV2EntryBlockReason(view: ArenaView, side: Side, busy: boolean): string | null {
  const { session } = view;
  const quote = session.quotes[session.selectedSymbol];
  if (busy) return "요청을 처리하고 있습니다.";
  const authoritative = view.entryBlocks?.[side];
  if (view.entryBlocks && authoritative?.category !== "observation") return authoritative?.message ?? null;
  if (session.status !== "running") return "종료된 세션에서는 새 포지션을 열 수 없습니다.";
  if (session.risk.entriesPaused) return "신규 진입이 일시 중지되어 있습니다.";
  if (view.realized <= -session.risk.dailyLossLimitUsdt) return "하루 손실 한도에 도달했습니다.";
  if (session.maxDrawdownPct >= session.risk.maxDrawdownPct) return "최대 낙폭 한도에 도달했습니다.";
  if (view.openPositions.length >= session.risk.maxPositions) return "동시 보유 한도에 도달했습니다.";
  if (view.usedMargin + session.orderMargin > session.risk.maxExposureUsdt) return "가상 자금 노출 한도를 넘습니다.";
  if (session.orderMargin > session.risk.maxMarginUsdt) return "주문 금액이 허용 한도를 넘습니다.";
  if (session.leverage > session.risk.maxLeverage) return "레버리지가 허용 한도를 넘습니다.";
  if (view.available + 1e-8 < session.orderMargin) return "사용 가능한 가상 잔액이 부족합니다.";
  if (!quote || quote.connection === "error" || quote.connection === "stale" || quote.readiness === "blocked") {
    return quote?.reasonsMissing[0] ?? "시세를 확인할 수 없습니다.";
  }
  if (quote.direction !== side) return quote.reasonsMissing[0] ?? (side === "long" ? "상승 진입 조건이 충족되지 않았습니다." : "하락 진입 조건이 충족되지 않았습니다.");
  return null;
}

export function arenaV2SkipBlockReason(view: ArenaView, busy: boolean): string | null {
  if (isManualPractice(view.session)) return "자유 매매는 거래 기록 없이 대기할 수 있습니다.";
  if (busy) return "요청을 처리하고 있습니다.";
  if (view.session.status !== "running") return "종료된 세션에서는 관망 기록을 추가할 수 없습니다.";
  return view.opportunities.some((item) => item.symbol === view.session.selectedSymbol)
    ? null
    : "현재 종목에 관망할 수 있는 진입 조건이 없습니다.";
}
