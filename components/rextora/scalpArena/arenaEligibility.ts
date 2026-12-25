import { assessArenaMarketFreshness } from "@/src/lib/rextora/scalpArena/marketFreshness";
import type { WatchQuote } from "@/src/lib/rextora/scalpArena/types";

/** These gates are the literals in judgment.ts. The file itself is not edited. */
export const JUDGMENT_LONG_THRESHOLD = 0.45;
export const JUDGMENT_SHORT_THRESHOLD = -0.45;

export type CheckState = "충족" | "미충족" | "확인 불가";

export interface EligibilityCheck {
  id: string;
  label: string;
  state: CheckState;
  detail: string;
}

export type EntryBlockKind = "market" | "execution" | "account" | "position";

export function entryBlockKind(reason: string | null): EntryBlockKind | null {
  if (!reason) return null;
  if (reason.includes("포지션")) return "position";
  if (reason.includes("일시 중지") || reason.includes("잔액") || reason.includes("한도")) return "account";
  if (reason.includes("처리")) return "execution";
  return "market";
}

export function entryBlockKindLabel(kind: EntryBlockKind | null): string | null {
  if (kind === "market") return "시장 관측";
  if (kind === "execution") return "체결 처리";
  if (kind === "account") return "계좌 제한";
  if (kind === "position") return "포지션 제한";
  return null;
}

function hasReason(quote: WatchQuote | undefined, needle: string, met: boolean): boolean {
  const list = met ? quote?.reasonsMet : quote?.reasonsMissing;
  return Boolean(list?.some((reason) => reason.includes(needle)));
}

function reasonState(quote: WatchQuote | undefined, metNeedle: string, missingNeedle: string): CheckState {
  if (!quote) return "확인 불가";
  if (hasReason(quote, metNeedle, true)) return "충족";
  if (hasReason(quote, missingNeedle, false)) return "미충족";
  if (quote.reasonsMet.length === 0 && quote.reasonsMissing.length === 0) return "확인 불가";
  return "확인 불가";
}

export function eligibilityChecks(input: {
  quote?: WatchQuote;
  available: number | null;
  orderMargin: number | null;
  hasPosition: boolean;
  entriesPaused: boolean;
  nowMs?: number;
  sessionActive?: boolean;
}): EligibilityCheck[] {
  const quote = input.quote;
  const score = quote?.score;
  const direction = quote?.direction;
  const isVirtual = quote?.connection === "virtual";
  const liveFreshness = quote && !isVirtual
    ? assessArenaMarketFreshness({
        updatedAt: quote.updatedAt ?? null,
        nowMs: input.nowMs ?? Date.now(),
        connection: quote.connection,
        mode: "live_paper",
        sessionActive: input.sessionActive ?? true,
      })
    : null;
  const dataState: CheckState = !quote
    ? "확인 불가"
    : quote.connection === "stale" || quote.connection === "error" || (liveFreshness && !liveFreshness.isFresh)
      ? "미충족"
      : quote.price == null
        ? "확인 불가"
        : "충족";
  const balanceState: CheckState = input.available == null || input.orderMargin == null
    ? "확인 불가"
    : input.available + 1e-8 >= input.orderMargin
      ? "충족"
      : "미충족";
  return [
    {
      id: "direction",
      label: "관측 방향",
      state: direction === "long" || direction === "short" ? "충족" : quote ? "미충족" : "확인 불가",
      detail: direction === "long" ? "상승" : direction === "short" ? "하락" : quote ? "관망" : "시세 없음",
    },
    {
      id: "score",
      label: "지표 점수",
      state: score == null ? "확인 불가" : "충족",
      detail: score == null ? "점수 없음" : score.toFixed(3),
    },
    {
      id: "long-threshold",
      label: "롱 기준",
      state: score == null ? "확인 불가" : score >= JUDGMENT_LONG_THRESHOLD ? "충족" : "미충족",
      detail: `${JUDGMENT_LONG_THRESHOLD.toFixed(2)} 이상`,
    },
    {
      id: "short-threshold",
      label: "숏 기준",
      state: score == null ? "확인 불가" : score <= JUDGMENT_SHORT_THRESHOLD ? "충족" : "미충족",
      detail: `${JUDGMENT_SHORT_THRESHOLD.toFixed(2)} 이하`,
    },
    {
      id: "data",
      label: "시세",
      state: dataState,
      detail: quote?.connection === "virtual"
        ? "가상 연습 시세"
        : liveFreshness?.isFresh
          ? "실시간 공개 시세"
          : liveFreshness
            ? liveFreshness.statusLabelKo
            : "확인 중",
    },
    {
      id: "spread",
      label: "호가 간격",
      state: !quote ? "확인 불가" : hasReason(quote, "호가 간격이 넓습니다", false) ? "미충족" : quote.costBps == null ? "확인 불가" : "충족",
      detail: hasReason(quote, "호가 간격이 넓습니다", false) ? "넓음" : quote?.costBps == null ? "확인 불가" : `비용 ${quote.costBps.toFixed(1)} bp`,
    },
    {
      id: "move",
      label: "예상 움직임 대 비용",
      state: reasonState(quote, "예상 움직임이 왕복 거래 비용보다 큽니다", "거래 비용을 빼면"),
      detail: quote?.expectedMoveBps == null ? "확인 불가" : `${quote.expectedMoveBps.toFixed(1)} bp`,
    },
    {
      id: "position",
      label: "보유 포지션",
      state: input.hasPosition ? "미충족" : "충족",
      detail: input.hasPosition ? "이미 포지션이 열려 있습니다." : "신규 진입 가능",
    },
    {
      id: "balance",
      label: "사용 가능 잔액",
      state: balanceState,
      detail: input.available == null ? "확인 불가" : `${input.available.toFixed(2)} USDT`,
    },
    {
      id: "pause",
      label: "신규 진입",
      state: input.entriesPaused ? "미충족" : "충족",
      detail: input.entriesPaused ? "일시 중지" : "허용",
    },
  ];
}
