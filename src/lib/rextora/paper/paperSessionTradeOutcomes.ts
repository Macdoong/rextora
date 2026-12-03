import type { PaperSession } from "./paperSessionService";
import { loadUnifiedTradeResults } from "../metrics/tradeResultStore";

export interface PaperSessionTradeOutcomes {
  available: boolean;
  reason: "verified" | "trade_count_mismatch";
  tradeCount: number | null;
  stopCount: number | null;
  targetCount: number | null;
  trailingExitCount: number | null;
  otherExitCount: number | null;
}

/**
 * Exact-session exit-reason distribution. This deliberately returns unavailable
 * when legacy trades cannot be attributed or the persisted rows disagree with
 * the authoritative session close count.
 */
export function projectPaperSessionTradeOutcomes(
  session: Pick<PaperSession, "id" | "mode" | "tradeCount">,
  trades = loadUnifiedTradeResults(),
): PaperSessionTradeOutcomes {
  if (session.mode !== "paper" || !Number.isSafeInteger(session.tradeCount) || session.tradeCount < 0) {
    return unavailable("trade_count_mismatch");
  }

  const owned = trades.filter((trade) => trade.mode === "PAPER" && trade.paperSessionId === session.id);
  if (owned.length !== session.tradeCount || new Set(owned.map((trade) => trade.id)).size !== owned.length) {
    return unavailable("trade_count_mismatch");
  }

  const counts = { stopCount: 0, targetCount: 0, trailingExitCount: 0, otherExitCount: 0 };
  for (const trade of owned) {
    const reason = trade.exitReason.trim().toLocaleLowerCase();
    if (reason.includes("트레일링") || reason.includes("trailing")) counts.trailingExitCount += 1;
    else if (reason.includes("손절") || reason.includes("stop")) counts.stopCount += 1;
    else if (reason.includes("익절") || reason.includes("target") || reason.includes("take profit")) counts.targetCount += 1;
    else counts.otherExitCount += 1;
  }

  return { available: true, reason: "verified", tradeCount: owned.length, ...counts };
}

function unavailable(reason: PaperSessionTradeOutcomes["reason"]): PaperSessionTradeOutcomes {
  return {
    available: false,
    reason,
    tradeCount: null,
    stopCount: null,
    targetCount: null,
    trailingExitCount: null,
    otherExitCount: null,
  };
}
